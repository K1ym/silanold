import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, IsoDateTime, ThreadId } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanConversationId,
  SilanExperienceId,
  SilanMemoryId,
  SilanMessageId,
  SilanNoteBlockId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
  isWellFormedUnicode,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_MEMORY_PINNED_LIMIT,
  SILAN_MEMORY_SUMMARY_MAX_LENGTH,
  deriveSilanMemorySensitivity,
  summarizeSilanMemoryBody,
  type SilanMemoryEntry,
} from "@t3tools/contracts/silan/memory";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { runMigrations } from "../../persistence/Migrations.ts";
import Migration0136 from "../../persistence/Migrations/136_SilanMemorySourceBlockId.ts";
import Migration0141 from "../../persistence/Migrations/141_SilanMemoryProvenanceTiers.ts";
import { SILAN_MIGRATIONS_TABLE } from "../../persistence/silanMigrations.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import {
  MEMORY_ACCESS_LOG_MAX_ROWS_PER_OWNER,
  MEMORY_ACCESS_LOG_RETENTION_DAYS,
  SilanMemoryStore,
  SilanMemoryStoreError,
  canAccessMemory,
  layer as unifiedMemoryStoreLayer,
  type SilanMemoryOwner,
} from "./SilanMemoryStore.ts";

const envId = EnvironmentId.make("local");
const ownerScope = SilanScopeId.make("owner-1");
const principalId = SilanPrincipalId.make("principal-1");
const owner: SilanMemoryOwner = { environmentId: envId, ownerScope };
const now = "2026-11-30T04:00:00.000Z";
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const storeTestLayer = unifiedMemoryStoreLayer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(NodeCrypto.layer),
);

const seedScope = (sql: SqlClient.SqlClient, target = owner) =>
  sql`
    INSERT OR IGNORE INTO silan_scope_states
      (environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at)
    VALUES
      (${target.environmentId}, ${target.ownerScope}, ${principalId}, 1, 10, ${now}, ${now})
  `;

describe("Migration 125_SilanUnifiedMemory", () => {
  it.effect("runs cleanly on an empty database and is idempotent on restart", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ silanToMigrationInclusive: 124 });
      const applied = yield* runMigrations({ silanToMigrationInclusive: 125 });
      assert.deepStrictEqual(applied, [[125, "SilanUnifiedMemory"]]);
      assert.deepStrictEqual(yield* runMigrations({ silanToMigrationInclusive: 125 }), []);

      const tables = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'table' AND name IN (
          'silan_memory_entries',
          'silan_memory_entry_fts',
          'silan_memory_suppressions',
          'silan_fork_memories',
          'silan_memory_note_index',
          'silan_memory_embeddings'
        )
        ORDER BY name
      `;
      assert.deepStrictEqual(
        tables.map((t) => t.name),
        [
          "silan_fork_memories",
          "silan_memory_embeddings",
          "silan_memory_entries",
          "silan_memory_entry_fts",
          "silan_memory_note_index",
          "silan_memory_suppressions",
        ],
      );

      const ledger = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM ${sql(SILAN_MIGRATIONS_TABLE)} WHERE migration_id = 125
      `;
      assert.deepStrictEqual(ledger, [{ migration_id: 125, name: "SilanUnifiedMemory" }]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "losslessly backfills memories, understandings, working rules, suppressions, forks, legacy refs, and note sections",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ silanToMigrationInclusive: 124 });
        yield* seedScope(sql);

        const spaceA = SilanSpaceId.make("space-a");
        const spaceB = SilanSpaceId.make("space-b");
        const convA = SilanConversationId.make("conv-a");
        const convLoose = SilanConversationId.make("conv-loose");
        const convFork = SilanConversationId.make("conv-fork");
        const botId = SilanBotId.make("bot-qa");
        const skillNoteId = SilanWorkObjectId.make("note_skill_1");
        const rulesNoteId = SilanWorkObjectId.make("note_rules_1");

        yield* sql`
          INSERT INTO silan_spaces (
            environment_id, owner_scope, space_id, author_principal_id, revision,
            title, goal, origin, status, adopted, created_at, updated_at
          ) VALUES
            (${envId}, ${ownerScope}, ${spaceA}, ${principalId}, 2, 'Billing', 'Ship billing v2', 'userStated', 'active', 1, ${now}, ${now}),
            (${envId}, ${ownerScope}, ${spaceB}, ${principalId}, 1, 'Mobile', 'Ship mobile', 'userStated', 'active', 1, ${now}, ${now})
        `;

        yield* sql`
          INSERT INTO silan_conversations (
            environment_id, conversation_id, owner_scope, created_by_principal_id, lifecycle,
            revision, message_count, created_sequence, created_at, updated_at, space_id
          ) VALUES
            (${envId}, ${convA}, ${ownerScope}, ${principalId}, 'active', 1, 2, 1, ${now}, ${now}, ${spaceA}),
            (${envId}, ${convLoose}, ${ownerScope}, ${principalId}, 'active', 1, 1, 2, ${now}, ${now}, NULL),
            (${envId}, ${convFork}, ${ownerScope}, ${principalId}, 'active', 1, 1, 3, ${now}, ${now}, ${spaceA})
        `;

        const longQuote = `Billing schema freeze: ${"never run blocking ALTER TABLE during peak traffic. ".repeat(8)}`;
        yield* sql`
          INSERT INTO silan_experiences (
            environment_id, owner_scope, experience_id, revision, conversation_id,
            message_id, message_revision, author_principal_id, occurred_at, created_at, content
          ) VALUES
            (${envId}, ${ownerScope}, 'exp-1', 1, ${convA}, 'msg-1', 1, ${principalId}, ${now}, ${now}, ${longQuote}),
            (${envId}, ${ownerScope}, 'exp-2', 1, ${convLoose}, 'msg-2', 1, ${principalId}, ${now}, ${now}, 'Please keep replies brief and bulleted.')
        `;

        // 1. Legacy silan_memories: revision chain promoted to space, dropped matter ref, object ref, manual commemorative, witness.
        yield* sql`
          INSERT INTO silan_memories (
            environment_id, owner_scope, memory_id, lineage_id, conversation_id, author_principal_id,
            revision, text, kind, origin, status, experience_id, experience_revision,
            reference_kind, reference_id, reference_revision, superseded_by, created_at, updated_at
          ) VALUES
            (${envId}, ${ownerScope}, 'mem-1', 'mem-1', ${convA}, ${principalId}, 1,
              'Avoid locking billing tables', 'practical', 'userStated', 'superseded',
              'exp-1', 1, 'space', ${spaceA}, 2, NULL, '2026-11-01T00:00:00.000Z', '2026-11-05T00:00:00.000Z'),
            (${envId}, ${ownerScope}, 'mem-2', 'mem-1', ${convA}, ${principalId}, 2,
              'Never run blocking ALTER TABLE on billing tables during peak hours', 'practical', 'userStated', 'active',
              'exp-1', 1, 'space', ${spaceA}, 2, NULL, '2026-11-05T00:00:00.000Z', '2026-11-05T00:00:00.000Z'),
            (${envId}, ${ownerScope}, 'mem-orphan-matter', 'mem-orphan-matter', ${convLoose}, ${principalId}, 1,
              'Legacy matter migration note', 'practical', 'userStated', 'active',
              'exp-2', 1, 'matter', 'dropped-matter-99', 3, NULL, '2026-11-02T00:00:00.000Z', '2026-11-02T00:00:00.000Z'),
            (${envId}, ${ownerScope}, 'mem-note-ref', 'mem-note-ref', ${convLoose}, ${principalId}, 1,
              'API design doc lives in release checklist', 'practical', 'userStated', 'active',
              'exp-2', 1, 'object', 'note_release_1', 4, NULL, '2026-11-03T00:00:00.000Z', '2026-11-03T00:00:00.000Z'),
            (${envId}, ${ownerScope}, 'mem-commemorative', 'mem-commemorative', NULL, ${principalId}, 1,
              'Launched Silan 1.0 together in Tokyo', 'commemorative', 'userStated', 'active',
              NULL, NULL, NULL, NULL, NULL, NULL, '2026-11-04T00:00:00.000Z', '2026-11-04T00:00:00.000Z'),
            (${envId}, ${ownerScope}, 'mem-witness', 'mem-witness', NULL, 'silan', 1,
              'User worked through the midnight cutover calmly', 'witness', 'silanInferred', 'candidate',
              NULL, NULL, NULL, NULL, NULL, NULL, '2026-11-04T01:00:00.000Z', '2026-11-04T01:00:00.000Z')
        `;
        yield* sql`
          UPDATE silan_memories SET superseded_by = 'mem-2'
          WHERE environment_id = ${envId} AND owner_scope = ${ownerScope} AND memory_id = 'mem-1'
        `;

        // 2. Legacy silan_understandings: 3-step revision chain, orphaned matter_id, workingRule with dual evidence, sensitive candidate, thirdPartyClaim.
        yield* sql`
          INSERT INTO silan_understandings (
            environment_id, owner_scope, understanding_id, conversation_id, author_principal_id,
            revision, text, scope, origin, status, confirmed, experience_id, experience_revision,
            superseded_by, created_at, updated_at, space_id, matter_id, rule_key, rule_value,
            inference_category, expires_at, supporting_experience_id, supporting_experience_revision,
            evidence_quote, context_use
          ) VALUES
            (${envId}, ${ownerScope}, 'u-1', ${convA}, 'silan', 1,
              'Prefers short SQL review notes', 'owner', 'silanInferred', 'superseded', 0,
              'exp-1', 1, NULL, '2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z',
              ${spaceA}, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'onRequest'),
            (${envId}, ${ownerScope}, 'u-2', ${convA}, ${principalId}, 2,
              'Prefers concise SQL review notes with rollback plan', 'owner', 'userStated', 'superseded', 1,
              'exp-1', 1, NULL, '2026-11-02T00:00:00.000Z', '2026-11-03T00:00:00.000Z',
              ${spaceA}, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'onRequest'),
            (${envId}, ${ownerScope}, 'u-3', ${convA}, ${principalId}, 3,
              'Always include rollback SQL and lock analysis in billing reviews', 'owner', 'userStated', 'active', 1,
              'exp-1', 1, NULL, '2026-11-03T00:00:00.000Z', '2026-11-03T00:00:00.000Z',
              ${spaceA}, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'onRequest'),
            (${envId}, ${ownerScope}, 'u-legacy-matter', ${convLoose}, ${principalId}, 1,
              'Keep legacy matter context handy', 'owner', 'userStated', 'active', 1,
              'exp-2', 1, NULL, '2026-11-04T00:00:00.000Z', '2026-11-04T00:00:00.000Z',
              NULL, 'dropped-matter-42', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'onRequest'),
            (${envId}, ${ownerScope}, 'u-rule', ${convLoose}, 'silan', 2,
              'reply.length = brief', 'owner', 'silanInferred', 'active', 0,
              'exp-2', 1, NULL, '2026-11-06T00:00:00.000Z', '2026-11-06T00:00:00.000Z',
              NULL, NULL, 'reply.length', 'brief', NULL, '2026-12-30T00:00:00.000Z',
              'exp-1', 1, 'keep replies brief', 'privateDefault'),
            (${envId}, ${ownerScope}, 'u-sensitive', ${convA}, 'silan', 1,
              'Recovering from knee surgery this month', 'conversation', 'silanInferred', 'candidate', 0,
              'exp-1', 1, NULL, '2026-11-07T00:00:00.000Z', '2026-11-07T00:00:00.000Z',
              NULL, NULL, NULL, NULL, 'health', NULL, NULL, NULL, NULL, 'onRequest'),
            (${envId}, ${ownerScope}, 'u-third', ${convA}, 'silan', 1,
              'Alex mentioned staging freezes on Friday', 'conversation', 'thirdPartyClaim', 'active', 0,
              'exp-1', 1, NULL, '2026-11-08T00:00:00.000Z', '2026-11-08T00:00:00.000Z',
              NULL, NULL, NULL, NULL, 'thirdParty', NULL, NULL, NULL, NULL, 'onRequest')
        `;
        yield* sql`
          UPDATE silan_understandings SET superseded_by = 'u-2'
          WHERE environment_id = ${envId} AND owner_scope = ${ownerScope} AND understanding_id = 'u-1'
        `;
        yield* sql`
          UPDATE silan_understandings SET superseded_by = 'u-3'
          WHERE environment_id = ${envId} AND owner_scope = ${ownerScope} AND understanding_id = 'u-2'
        `;

        // 3. Legacy suppressions & forks.
        yield* sql`
          INSERT INTO silan_understanding_suppressions (
            environment_id, owner_scope, scope_kind, scope_id, rule_key, mode, evidence_cutoff_sequence
          ) VALUES
            (${envId}, ${ownerScope}, 'owner', '', 'inference:health', 'block', 7),
            (${envId}, ${ownerScope}, 'conversation', ${convA}, 'reply.format', 'ignoreEarlier', 3)
        `;
        yield* sql`
          INSERT INTO silan_fork_understandings (
            environment_id, owner_scope, conversation_id, understanding_id, source_ordinal
          ) VALUES (${envId}, ${ownerScope}, ${convFork}, 'u-third', 2)
        `;

        // 4. Legacy bot skillNoteId + space rules_note_id for silan_memory_note_index backfill.
        yield* sql`
          INSERT INTO silan_work_objects (
            environment_id, owner_scope, object_id, kind, revision, lifecycle, read_only,
            created_at, updated_at, created_actor, updated_actor, has_other_actor, space_id
          ) VALUES
            (${envId}, ${ownerScope}, ${skillNoteId}, 'note', 3, 'active', 0, ${now}, ${now}, 'client', 'client', 0, NULL),
            (${envId}, ${ownerScope}, ${rulesNoteId}, 'note', 2, 'active', 0, ${now}, ${now}, 'client', 'client', 0, ${spaceA})
        `;
        yield* sql`
          INSERT INTO silan_note_pages (environment_id, owner_scope, object_id, page_json)
          VALUES
            (${envId}, ${ownerScope}, ${skillNoteId}, ${encodeJson({ title: "QA Bot Skill" })}),
            (${envId}, ${ownerScope}, ${rulesNoteId}, ${encodeJson({ title: "Billing Rules" })})
        `;
        yield* sql`
          INSERT INTO silan_note_blocks (
            environment_id, owner_scope, object_id, block_id, revision, parent_id, block_json, created_actor, updated_actor
          ) VALUES
            (${envId}, ${ownerScope}, ${skillNoteId}, 'blk_h1', 1, NULL, ${encodeJson({ id: "blk_h1", kind: "heading1", order: 1, content: [{ text: "Test Isolation" }] })}, 'client', 'client'),
            (${envId}, ${ownerScope}, ${skillNoteId}, 'blk_p1', 1, NULL, ${encodeJson({ id: "blk_p1", kind: "text", order: 2, content: [{ text: "Always use ephemeral ports in E2E runs." }] })}, 'client', 'client'),
            (${envId}, ${ownerScope}, ${skillNoteId}, 'blk_h2', 1, NULL, ${encodeJson({ id: "blk_h2", kind: "heading2", order: 3, content: [{ text: "Retries" }] })}, 'client', 'client'),
            (${envId}, ${ownerScope}, ${skillNoteId}, 'blk_p2', 1, NULL, ${encodeJson({ id: "blk_p2", kind: "text", order: 4, content: [{ text: "Fix flaky tests instead of retrying." }] })}, 'client', 'client'),
            (${envId}, ${ownerScope}, ${rulesNoteId}, 'blk_r1', 1, NULL, ${encodeJson({ id: "blk_r1", kind: "text", order: 1, content: [{ text: "No destructive migrations during business hours." }] })}, 'client', 'client')
        `;
        yield* sql`
          INSERT INTO silan_bots (
            environment_id, owner_scope, bot_id, revision, lifecycle, tenancy, category_id,
            leave_at_ms, sort_order, consecutive_failures, bot_json, created_at, updated_at, space_id
          ) VALUES (
            ${envId}, ${ownerScope}, ${botId}, 1, 'active', 'permanent', NULL,
            NULL, 1, 0, ${encodeJson({ id: botId, name: "QA", skillNoteId })}, ${now}, ${now}, NULL
          )
        `;
        yield* sql`
          INSERT INTO silan_space_governance (
            environment_id, owner_scope, space_id, revision, lead_kind, lead_bot_id, rules_note_id, updated_at
          ) VALUES (${envId}, ${ownerScope}, ${spaceA}, 1, 'silan', NULL, ${rulesNoteId}, ${now})
        `;

        // Execute Migration 125!
        const applied = yield* runMigrations({ silanToMigrationInclusive: 125 });
        assert.deepStrictEqual(applied, [[125, "SilanUnifiedMemory"]]);
        // Apply column-only migration 136 and schema-rebuild 141 so SilanMemoryStore
        // reads the 125 rows without running 133's matter cleanup.
        yield* Migration0136;
        yield* Migration0141;

        const store = yield* SilanMemoryStore;

        // Verify silan_memories revision chain & space promotion.
        const memLineage = yield* store.listLineage(owner, SilanMemoryId.make("mem-1"));
        assert.equal(memLineage.length, 2);
        assert.equal(memLineage[0]?.id, SilanMemoryId.make("mem-1"));
        assert.equal(memLineage[0]?.status, "superseded");
        assert.equal(memLineage[0]?.supersededBy, SilanMemoryId.make("mem-2"));
        assert.equal(memLineage[0]?.validUntil, "2026-11-05T00:00:00.000Z");
        assert.equal(memLineage[1]?.id, SilanMemoryId.make("mem-2"));
        assert.equal(memLineage[1]?.status, "active");
        assert.equal(memLineage[1]?.kind, "fact");
        assert.deepStrictEqual(memLineage[1]?.scope, { kind: "space", spaceId: spaceA });
        assert.isNull(memLineage[1]?.reference);
        assert.isNotNull(memLineage[1]?.evidenceQuote);
        assert.isAtMost(memLineage[1]!.evidenceQuote!.length, 240);

        // Verify orphaned legacy matter ref degrades to global without losing reference metadata.
        const orphanMatter = yield* store.get(owner, SilanMemoryId.make("mem-orphan-matter"));
        assert.deepStrictEqual(orphanMatter?.scope, { kind: "global" });
        assert.deepStrictEqual(orphanMatter?.reference, {
          kind: "matter",
          id: "dropped-matter-99",
          revision: SilanRevision.make(3),
        });

        // Verify object ref and manual commemorative / witness entries.
        const noteRef = yield* store.get(owner, SilanMemoryId.make("mem-note-ref"));
        assert.deepStrictEqual(noteRef?.reference, {
          kind: "object",
          id: "note_release_1",
          revision: SilanRevision.make(4),
        });
        const commemorative = yield* store.get(owner, SilanMemoryId.make("mem-commemorative"));
        assert.equal(commemorative?.sensitivity, "commemorative");
        assert.isNull(commemorative?.conversationId);
        assert.isNull(commemorative?.source);
        const witness = yield* store.get(owner, SilanMemoryId.make("mem-witness"));
        assert.equal(witness?.sensitivity, "commemorative");
        assert.equal(witness?.status, "candidate");
        assert.deepStrictEqual(witness?.author, { kind: "silan" });

        // Verify silan_understandings 3-step lineage merging along superseded_by.
        const understandingLineage = yield* store.listLineage(owner, SilanMemoryId.make("u:u-1"));
        assert.deepStrictEqual(
          understandingLineage.map((entry) => ({
            id: entry.id,
            revision: entry.revision,
            status: entry.status,
            supersededBy: entry.supersededBy,
            lineageId: entry.lineageId,
          })),
          [
            {
              id: SilanMemoryId.make("u:u-1"),
              revision: SilanRevision.make(1),
              status: "superseded",
              supersededBy: SilanMemoryId.make("u:u-2"),
              lineageId: SilanMemoryId.make("u:u-1"),
            },
            {
              id: SilanMemoryId.make("u:u-2"),
              revision: SilanRevision.make(2),
              status: "superseded",
              supersededBy: SilanMemoryId.make("u:u-3"),
              lineageId: SilanMemoryId.make("u:u-1"),
            },
            {
              id: SilanMemoryId.make("u:u-3"),
              revision: SilanRevision.make(3),
              status: "active",
              supersededBy: null,
              lineageId: SilanMemoryId.make("u:u-1"),
            },
          ],
        );
        assert.deepStrictEqual(understandingLineage[2]?.scope, { kind: "space", spaceId: spaceA });

        // Verify legacy understanding with dropped matter_id degrades safely.
        const legacyMatterU = yield* store.get(owner, SilanMemoryId.make("u:u-legacy-matter"));
        assert.deepStrictEqual(legacyMatterU?.scope, { kind: "global" });
        assert.deepStrictEqual(legacyMatterU?.reference, {
          kind: "matter",
          id: "dropped-matter-42",
          revision: SilanRevision.make(1),
        });

        // Verify workingRule preserves ruleKey/ruleValue/contextUse/expiresAt/supportingSources/evidenceQuote and stays out of FTS.
        const workingRule = yield* store.get(owner, SilanMemoryId.make("u:u-rule"));
        assert.equal(workingRule?.kind, "workingRule");
        assert.equal(workingRule?.ruleKey, "reply.length");
        assert.equal(workingRule?.ruleValue, "brief");
        assert.equal(workingRule?.contextUse, "privateDefault");
        assert.equal(workingRule?.expiresAt, "2026-12-30T00:00:00.000Z");
        assert.equal(workingRule?.evidenceQuote, "keep replies brief");
        assert.deepStrictEqual(workingRule?.supportingSources, [
          { kind: "userMessage", id: "exp-1", revision: SilanRevision.make(1) },
        ]);

        // Verify sensitive & thirdPartyClaim entries.
        const sensitiveU = yield* store.get(owner, SilanMemoryId.make("u:u-sensitive"));
        assert.equal(sensitiveU?.sensitivity, "sensitive");
        assert.equal(sensitiveU?.inferenceCategory, "health");
        assert.equal(sensitiveU?.status, "candidate");
        assert.deepStrictEqual(sensitiveU?.scope, {
          kind: "conversation",
          conversationId: convA,
          spaceId: spaceA,
        });
        const thirdPartyU = yield* store.get(owner, SilanMemoryId.make("u:u-third"));
        assert.equal(thirdPartyU?.sensitivity, "sensitive");
        assert.equal(thirdPartyU?.origin, "thirdPartyClaim");

        // Verify FTS backfill includes active non-workingRule entries and excludes superseded/candidate/workingRule.
        const ftsRows = yield* sql<{ readonly memory_id: string }>`
          SELECT memory_id FROM silan_memory_entry_fts ORDER BY memory_id
        `;
        assert.deepStrictEqual(
          ftsRows.map((row) => row.memory_id),
          [
            "mem-2",
            "mem-commemorative",
            "mem-note-ref",
            "mem-orphan-matter",
            "u:u-3",
            "u:u-legacy-matter",
            "u:u-third",
          ],
        );

        // Verify suppressions & fork memories backfill.
        const suppressions = yield* store.listSuppressions(owner);
        assert.deepStrictEqual(
          suppressions.map(({ scopeKind, scopeId, ruleKey, mode, evidenceCutoffSequence }) => ({
            scopeKind,
            scopeId,
            ruleKey,
            mode,
            evidenceCutoffSequence,
          })),
          [
            {
              scopeKind: "global",
              scopeId: "",
              ruleKey: "inference:health",
              mode: "block",
              evidenceCutoffSequence: 7,
            },
            {
              scopeKind: "conversation",
              scopeId: convA,
              ruleKey: "reply.format",
              mode: "ignoreEarlier",
              evidenceCutoffSequence: 3,
            },
          ],
        );

        const forkRows = yield* sql<{
          readonly conversation_id: string;
          readonly memory_id: string;
          readonly source_ordinal: number;
        }>`SELECT conversation_id, memory_id, source_ordinal FROM silan_fork_memories`;
        assert.deepStrictEqual(forkRows, [
          { conversation_id: convFork, memory_id: "u:u-third", source_ordinal: 2 },
        ]);

        // Verify silan_memory_note_index backfill for both botSkill and spaceRules notes.
        const noteIndexRows = yield* sql<{
          readonly object_id: string;
          readonly note_role: string;
          readonly section_id: string;
          readonly heading: string;
          readonly preview: string;
          readonly block_ids_json: string;
          readonly byte_length: number;
        }>`
          SELECT object_id, note_role, section_id, heading, preview, block_ids_json, byte_length
          FROM silan_memory_note_index
          ORDER BY note_role, section_id
        `;
        assert.deepStrictEqual(noteIndexRows, [
          {
            object_id: skillNoteId,
            note_role: "botSkill",
            section_id: "blk_h1",
            heading: "Test Isolation",
            preview: "Always use ephemeral ports in E2E runs.",
            block_ids_json: encodeJson(["blk_h1", "blk_p1"]),
            byte_length: new TextEncoder().encode(
              "Test Isolation\nAlways use ephemeral ports in E2E runs.",
            ).byteLength,
          },
          {
            object_id: skillNoteId,
            note_role: "botSkill",
            section_id: "blk_h2",
            heading: "Retries",
            preview: "Fix flaky tests instead of retrying.",
            block_ids_json: encodeJson(["blk_h2", "blk_p2"]),
            byte_length: new TextEncoder().encode("Retries\nFix flaky tests instead of retrying.")
              .byteLength,
          },
          {
            object_id: rulesNoteId,
            note_role: "spaceRules",
            section_id: "root",
            heading: "Billing Rules",
            preview: "No destructive migrations during business hours.",
            block_ids_json: encodeJson(["blk_r1"]),
            byte_length: new TextEncoder().encode(
              "No destructive migrations during business hours.",
            ).byteLength,
          },
        ]);
      }).pipe(
        Effect.provide(
          unifiedMemoryStoreLayer.pipe(
            Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
            Layer.provide(NodeCrypto.layer),
          ),
        ),
      ),
  );
});

describe("SilanMemoryStore operations & idempotency", () => {
  it.effect(
    "supports idempotent writes, lineage revisions, pin limits, suppressions, FTS search, and secure lineage erasure",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const store = yield* SilanMemoryStore;
        yield* seedScope(sql);

        const fixedId = SilanMemoryId.make("mem-idempotent-1");
        const spaceA = SilanSpaceId.make("space-a");
        const first = yield* store.record(owner, {
          id: fixedId,
          scope: { kind: "space", spaceId: spaceA },
          kind: "fact",
          origin: "silanInferred",
          author: { kind: "silan" },
          body: "Payments ledger uses integer cents only",
          tags: ["payments", "money"],
          now,
        });
        assert.equal(first.status, "candidate");
        assert.equal(first.confirmed, false);
        assert.equal(first.sensitivity, "standard");

        // Re-submitting identical record with same id is idempotent.
        const replay = yield* store.record(owner, {
          id: fixedId,
          scope: { kind: "space", spaceId: spaceA },
          kind: "fact",
          origin: "silanInferred",
          author: { kind: "silan" },
          body: "Payments ledger uses integer cents only",
          now,
        });
        assert.deepStrictEqual(replay, first);

        // Same id with different body fails with conflict.
        const conflictError = yield* store
          .record(owner, {
            id: fixedId,
            scope: { kind: "space", spaceId: spaceA },
            kind: "fact",
            origin: "silanInferred",
            author: { kind: "silan" },
            body: "Different content",
            now,
          })
          .pipe(Effect.flip);
        assert.instanceOf(conflictError, SilanMemoryStoreError);
        assert.equal(conflictError.reason, "conflict");

        // Candidate is not searchable until confirmed.
        assert.deepStrictEqual(yield* store.search(owner, { query: "integer cents" }), []);

        const confirmed = yield* store.confirm(owner, {
          memoryId: first.id,
          expectedRevision: first.revision,
          now: "2026-11-30T04:01:00.000Z",
        });
        assert.equal(confirmed.status, "active");
        assert.equal(confirmed.confirmed, true);
        assert.equal(confirmed.revision, 2);

        const hitsAfterConfirm = yield* store.search(owner, { query: "integer cents" });
        assert.deepStrictEqual(
          hitsAfterConfirm.map((e) => e.id),
          [confirmed.id],
        );

        // Revise creates revision 3 in the same lineage and supersedes revision 2.
        const revised = yield* store.revise(owner, {
          memoryId: confirmed.id,
          expectedRevision: confirmed.revision,
          author: { kind: "user", principalId },
          origin: "userStated",
          body: "Payments ledger stores minor currency units as BigInt",
          now: "2026-11-30T04:02:00.000Z",
        });
        assert.equal(revised.lineageId, confirmed.lineageId);
        assert.equal(revised.revision, 3);
        assert.notEqual(revised.id, confirmed.id);

        // Revising the superseded entry fails with revisionConflict.
        const staleError = yield* store
          .revise(owner, {
            memoryId: confirmed.id,
            expectedRevision: confirmed.revision,
            body: "Stale edit",
          })
          .pipe(Effect.flip);
        assert.equal(staleError.reason, "revisionConflict");

        // Old text is removed from FTS; new text is indexed.
        assert.deepStrictEqual(yield* store.search(owner, { query: "integer cents" }), []);
        assert.deepStrictEqual(
          (yield* store.search(owner, { query: "BigInt" })).map((e) => e.id),
          [revised.id],
        );

        // Pause removes from FTS; resume restores.
        const paused = yield* store.pause(owner, {
          memoryId: revised.id,
          expectedRevision: revised.revision,
        });
        assert.equal(paused.status, "paused");
        assert.deepStrictEqual(yield* store.search(owner, { query: "BigInt" }), []);

        const resumed = yield* store.resume(owner, {
          memoryId: paused.id,
          expectedRevision: paused.revision,
        });
        assert.equal(resumed.status, "active");
        assert.deepStrictEqual(
          (yield* store.search(owner, { query: "BigInt" })).map((e) => e.id),
          [resumed.id],
        );

        // Scope migration (space -> global) updates both entry and FTS.
        const moved = yield* store.setScope(owner, {
          memoryId: resumed.id,
          expectedRevision: resumed.revision,
          scope: { kind: "global" },
        });
        assert.deepStrictEqual(moved.scope, { kind: "global" });

        // Enforce SILAN_MEMORY_PINNED_LIMIT (8) per scope bucket.
        const pinnedGlobal = yield* store.setPinned(owner, {
          memoryId: moved.id,
          expectedRevision: moved.revision,
          pinned: true,
        });
        assert.equal(pinnedGlobal.pinned, true);
        for (let i = 1; i < SILAN_MEMORY_PINNED_LIMIT; i += 1) {
          yield* store.record(owner, {
            scope: { kind: "global" },
            kind: "fact",
            origin: "userStated",
            author: { kind: "user", principalId },
            body: `Pinned core fact ${i}`,
            pinned: true,
          });
        }
        const overPinError = yield* store
          .record(owner, {
            scope: { kind: "global" },
            kind: "fact",
            origin: "userStated",
            author: { kind: "user", principalId },
            body: "Pinned overflow fact",
            pinned: true,
          })
          .pipe(Effect.flip);
        assert.equal(overPinError.reason, "pinnedLimitReached");

        // Forget physically erases entire lineage + FTS + embeddings + fork references.
        yield* sql`
          INSERT INTO silan_memory_embeddings (
            environment_id, owner_scope, memory_id, model_id, dimensions, embedding, content_hash, updated_at
          ) VALUES (${envId}, ${ownerScope}, ${pinnedGlobal.id}, 'embed-v1', 2, X'0102', 'hash', ${now})
        `;
        const erased = yield* store.forget(owner, {
          memoryId: pinnedGlobal.id,
          expectedRevision: pinnedGlobal.revision,
        });
        assert.equal(erased.lineageId, confirmed.lineageId);
        assert.equal(erased.deletedCount, 2);
        assert.deepStrictEqual(yield* store.listLineage(owner, confirmed.lineageId), []);
        assert.deepStrictEqual(yield* store.search(owner, { query: "BigInt" }), []);
        const remainingEmbeddings = yield* sql`
          SELECT memory_id FROM silan_memory_embeddings WHERE memory_id = ${pinnedGlobal.id}
        `;
        assert.deepStrictEqual(remainingEmbeddings, []);

        // Idempotent suppression upsert & unblock.
        const sup1 = yield* store.upsertSuppression(owner, {
          scopeKind: "global",
          scopeId: "",
          ruleKey: "inference:finances",
          mode: "block",
          evidenceCutoffSequence: 12,
          now,
        });
        const sup2 = yield* store.upsertSuppression(owner, {
          scopeKind: "global",
          scopeId: "",
          ruleKey: "inference:finances",
          mode: "ignoreEarlier",
          evidenceCutoffSequence: 9,
          now,
        });
        assert.equal(sup1.mode, "block");
        // Block mode and higher cutoff are never downgraded by a lower-privilege upsert.
        assert.equal(sup2.mode, "block");
        assert.equal(sup2.evidenceCutoffSequence, 12);
        assert.isTrue(
          yield* store.unblockSuppression(owner, {
            scopeKind: "global",
            scopeId: "",
            ruleKey: "inference:finances",
            evidenceCutoffSequence: 15,
            now,
          }),
        );
        const [afterUnblock] = yield* store.listSuppressions(owner, { scopeKind: "global" });
        assert.equal(afterUnblock?.mode, "ignoreEarlier");
        assert.equal(afterUnblock?.evidenceCutoffSequence, 15);
      }).pipe(Effect.provide(storeTestLayer)),
  );

  it.effect(
    "proposeWorkingRule falls back to runInputId only when sourceMessageId is absent from the conversation, while rejecting historical userStated messages",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const store = yield* SilanMemoryStore;
        yield* seedScope(sql);

        const convId = SilanConversationId.make("conv-working-rule-fallback");
        const oldMsgId = SilanMessageId.make("msg-rule-old");
        const currentMsgId = SilanMessageId.make("msg-rule-current");
        const oneTimeMsgId = SilanMessageId.make("msg-rule-onetime");
        const missingMsgId = SilanMessageId.make("00000000-0000-4000-8000-000000000099");
        const fullOwner = { ...owner, principalId };

        yield* sql`
          INSERT INTO silan_conversations (
            environment_id, conversation_id, owner_scope, created_by_principal_id, lifecycle,
            revision, message_count, created_sequence, created_at, updated_at
          ) VALUES (
            ${envId}, ${convId}, ${ownerScope}, ${principalId}, 'active',
            1, 3, 1, ${now}, ${now}
          )
        `;
        yield* sql`
          INSERT INTO silan_conversation_messages (
            environment_id, owner_scope, conversation_id, message_id, author_principal_id,
            kind, ordinal, sequence, content, lifecycle, revision, created_at, updated_at
          ) VALUES
            (${envId}, ${ownerScope}, ${convId}, ${oldMsgId}, ${principalId}, 'user', 1, 1, 'Always write my status updates in bullets.', 'active', 1, ${now}, ${now}),
            (${envId}, ${ownerScope}, ${convId}, ${currentMsgId}, ${principalId}, 'user', 2, 2, 'From now on, always write my status updates in paragraphs.', 'active', 1, ${now}, ${now}),
            (${envId}, ${ownerScope}, ${convId}, ${oneTimeMsgId}, ${principalId}, 'user', 3, 3, 'Only this time, write the status update in paragraphs.', 'active', 1, ${now}, ${now})
        `;

        const capturedMessageIds: SilanMessageId[] = [];
        const captureMessage = (_scope: unknown, messageId: SilanMessageId) => {
          capturedMessageIds.push(messageId);
          return Effect.succeed({
            experienceId: SilanExperienceId.make(`exp-${messageId}`),
            experienceRevision: SilanRevision.make(1),
          });
        };

        const historicalErr = yield* store
          .proposeWorkingRule(fullOwner, {
            conversationId: convId,
            runInputId: currentMsgId,
            ruleKey: "statusDraft.format",
            ruleValue: "bullets",
            origin: "userStated",
            sourceMessageId: oldMsgId,
            quote: "Always write my status updates in bullets.",
            captureMessage,
            now,
          })
          .pipe(Effect.flip);
        assert.equal(historicalErr.reason, "invalidChange");
        assert.deepStrictEqual(capturedMessageIds, []);

        const mismatchQuoteErr = yield* store
          .proposeWorkingRule(fullOwner, {
            conversationId: convId,
            runInputId: currentMsgId,
            ruleKey: "statusDraft.format",
            ruleValue: "bullets",
            origin: "userStated",
            sourceMessageId: missingMsgId,
            quote: "Always write my status updates in bullets.",
            captureMessage,
            now,
          })
          .pipe(Effect.flip);
        assert.equal(mismatchQuoteErr.reason, "notFound");
        assert.deepStrictEqual(capturedMessageIds, []);

        const oneTimeErr = yield* store
          .proposeWorkingRule(fullOwner, {
            conversationId: convId,
            runInputId: oneTimeMsgId,
            ruleKey: "statusDraft.format",
            ruleValue: "paragraphs",
            origin: "silanInferred",
            sourceMessageId: missingMsgId,
            quote: "write the status update in paragraphs.",
            captureMessage,
            now,
          })
          .pipe(Effect.flip);
        assert.equal(oneTimeErr.reason, "invalidChange");
        assert.deepStrictEqual(capturedMessageIds, []);

        const saved = yield* store.proposeWorkingRule(fullOwner, {
          conversationId: convId,
          runInputId: currentMsgId,
          ruleKey: "statusDraft.format",
          ruleValue: "paragraphs",
          origin: "userStated",
          sourceMessageId: missingMsgId,
          quote: "From now on, always write my status updates in paragraphs.",
          captureMessage,
          now,
        });
        assert.equal(saved.reused, false);
        assert.equal(saved.entry.kind, "workingRule");
        assert.equal(saved.entry.origin, "userStated");
        assert.equal(saved.entry.ruleKey, "statusDraft.format");
        assert.equal(saved.entry.ruleValue, "paragraphs");
        assert.equal(saved.entry.source?.id, `exp-${currentMsgId}`);
        assert.deepStrictEqual(capturedMessageIds, [currentMsgId]);
      }).pipe(Effect.provide(storeTestLayer)),
  );
});

describe("canAccessMemory privacy and scope gatekeeper (D-07)", () => {
  const spaceA = SilanSpaceId.make("space-a");
  const spaceB = SilanSpaceId.make("space-b");
  const convA = SilanConversationId.make("conv-a");
  const botA = SilanBotId.make("bot-a");
  const botB = SilanBotId.make("bot-b");

  const sampleEntry = (overrides: Partial<SilanMemoryEntry> = {}): SilanMemoryEntry => ({
    id: SilanMemoryId.make("m-1"),
    lineageId: SilanMemoryId.make("m-1"),
    environmentId: envId,
    ownerScope,
    revision: SilanRevision.make(1),
    scope: { kind: "space", spaceId: spaceA },
    conversationId: convA,
    kind: "fact",
    origin: "userStated",
    author: { kind: "user", principalId },
    status: "active",
    sensitivity: "standard",
    confirmed: true,
    pinned: false,
    summary: "Standard fact",
    body: "Standard fact",
    source: null,
    evidenceQuote: null,
    reference: null,
    validFrom: IsoDateTime.make(now),
    validUntil: null,
    expiresAt: null,
    supersededBy: null,
    conflictWithId: null,
    consolidationBatchId: null,
    hitCount: 0,
    lastUsedAt: null,
    createdAt: IsoDateTime.make(now),
    updatedAt: IsoDateTime.make(now),
    ...overrides,
  });

  it("blocks sensitive and commemorative memories from automatic Bot access unless user explicitly authorizes", () => {
    const healthEntry = sampleEntry({
      id: SilanMemoryId.make("m-health"),
      kind: "preference",
      origin: "silanInferred",
      inferenceCategory: "health",
      sensitivity: "sensitive",
    });
    const thirdPartyEntry = sampleEntry({
      id: SilanMemoryId.make("m-third"),
      kind: "fact",
      origin: "thirdPartyClaim",
      sensitivity: "sensitive",
    });
    const commemorativeEntry = sampleEntry({
      id: SilanMemoryId.make("m-commem"),
      kind: "commemorative",
      sensitivity: "commemorative",
    });
    const witnessEntry = sampleEntry({
      id: SilanMemoryId.make("m-witness"),
      kind: "witness",
      sensitivity: "commemorative",
    });

    const memberBot = {
      kind: "bot" as const,
      botId: botA,
      spaceId: spaceA,
      memberSpaceIds: [spaceA],
      grantedMemoryIds: [
        healthEntry.id,
        thirdPartyEntry.id,
        commemorativeEntry.id,
        witnessEntry.id,
      ],
    };

    // Even when the bot is a space member AND holds a Silan grant, sensitive/commemorative are denied by default.
    assert.deepStrictEqual(canAccessMemory(healthEntry, memberBot), {
      allowed: false,
      reason: "sensitiveCategoryRestricted",
    });
    assert.deepStrictEqual(canAccessMemory(thirdPartyEntry, memberBot), {
      allowed: false,
      reason: "sensitiveCategoryRestricted",
    });
    assert.deepStrictEqual(canAccessMemory(commemorativeEntry, memberBot), {
      allowed: false,
      reason: "commemorativeRestricted",
    });
    assert.deepStrictEqual(canAccessMemory(witnessEntry, memberBot), {
      allowed: false,
      reason: "commemorativeRestricted",
    });

    // Auto-grant intent is equally hard-blocked for sensitive and commemorative entries.
    assert.deepStrictEqual(
      canAccessMemory(healthEntry, { kind: "bot", botId: botA, intent: "autoGrant" }),
      { allowed: false, reason: "sensitiveCategoryRestricted" },
    );
    assert.deepStrictEqual(
      canAccessMemory(commemorativeEntry, { kind: "bot", botId: botA, intent: "autoGrant" }),
      { allowed: false, reason: "commemorativeRestricted" },
    );

    // Explicit user authorization unlocks access with userOverride provenance.
    assert.deepStrictEqual(
      canAccessMemory(healthEntry, { ...memberBot, userExplicitlyAuthorized: true }),
      { allowed: true, via: "userOverride" },
    );
    assert.deepStrictEqual(
      canAccessMemory(commemorativeEntry, { ...memberBot, userExplicitlyAuthorized: true }),
      { allowed: true, via: "userOverride" },
    );
  });

  it("enforces Silan space isolation, Bot space membership, grants, temporary Bot cross-space cap, and status/expiry", () => {
    const spaceAFact = sampleEntry({
      id: SilanMemoryId.make("m-a"),
      scope: { kind: "space", spaceId: spaceA },
    });
    const spaceBFact = sampleEntry({
      id: SilanMemoryId.make("m-b"),
      scope: { kind: "space", spaceId: spaceB },
    });
    const globalFact = sampleEntry({ id: SilanMemoryId.make("m-g"), scope: { kind: "global" } });
    const botAOwn = sampleEntry({
      id: SilanMemoryId.make("m-bot"),
      scope: { kind: "bot", botId: botA },
    });
    const botAInSpace = sampleEntry({
      id: SilanMemoryId.make("m-bot-sp"),
      scope: { kind: "botInSpace", botId: botA, spaceId: spaceA },
      author: { kind: "bot", botId: botA, sourceThreadId: ThreadId.make("th-1") },
      origin: "botObserved",
    });
    const expiredFact = sampleEntry({
      id: SilanMemoryId.make("m-exp"),
      expiresAt: IsoDateTime.make("2026-11-29T00:00:00.000Z"),
    });
    const pausedFact = sampleEntry({ id: SilanMemoryId.make("m-paused"), status: "paused" });

    // Silan default isolation vs explicit cross-space retrieval.
    assert.deepStrictEqual(canAccessMemory(spaceAFact, { kind: "silan", spaceId: spaceA }), {
      allowed: true,
      via: "silanDefault",
    });
    assert.deepStrictEqual(canAccessMemory(spaceBFact, { kind: "silan", spaceId: spaceA }), {
      allowed: false,
      reason: "crossSpaceRestricted",
    });
    assert.deepStrictEqual(
      canAccessMemory(spaceBFact, { kind: "silan", spaceId: spaceA, explicitCrossSpace: true }),
      { allowed: true, via: "silanCrossSpace" },
    );

    // Bot space membership grants space(A) automatically; leaving revokes immediately.
    assert.deepStrictEqual(
      canAccessMemory(spaceAFact, {
        kind: "bot",
        botId: botA,
        spaceId: spaceA,
        memberSpaceIds: [spaceA],
      }),
      { allowed: true, via: "spaceMembership" },
    );
    assert.deepStrictEqual(
      canAccessMemory(spaceAFact, {
        kind: "bot",
        botId: botA,
        spaceId: spaceA,
        memberSpaceIds: [],
      }),
      { allowed: false, reason: "notSpaceMember" },
    );

    // Bot global requires explicit grant; own bot memory allowed only to self.
    assert.deepStrictEqual(canAccessMemory(globalFact, { kind: "bot", botId: botA }), {
      allowed: false,
      reason: "grantRequired",
    });
    assert.deepStrictEqual(
      canAccessMemory(globalFact, { kind: "bot", botId: botA, grantedMemoryIds: [globalFact.id] }),
      { allowed: true, via: "explicitGrant" },
    );
    assert.deepStrictEqual(canAccessMemory(botAOwn, { kind: "bot", botId: botA }), {
      allowed: true,
      via: "botOwn",
    });
    assert.deepStrictEqual(canAccessMemory(botAOwn, { kind: "bot", botId: botB }), {
      allowed: false,
      reason: "scopeRestricted",
    });
    assert.deepStrictEqual(
      canAccessMemory(botAInSpace, {
        kind: "bot",
        botId: botA,
        spaceId: spaceA,
        memberSpaceIds: [spaceA],
      }),
      { allowed: true, via: "botOwn" },
    );
    assert.deepStrictEqual(
      canAccessMemory(botAInSpace, {
        kind: "bot",
        botId: botA,
        spaceId: spaceA,
        memberSpaceIds: [],
      }),
      { allowed: false, reason: "notSpaceMember" },
    );

    // Temporary space bot can never read or be auto-granted another space's memory.
    assert.deepStrictEqual(
      canAccessMemory(spaceBFact, {
        kind: "bot",
        botId: botA,
        tenancy: "temporary",
        homeSpaceId: spaceA,
        grantedMemoryIds: [spaceBFact.id],
      }),
      { allowed: false, reason: "temporaryBotCrossSpaceRestricted" },
    );

    // Inactive & expired entries are denied to both Silan and Bot, while owner can inspect them.
    assert.deepStrictEqual(
      canAccessMemory(expiredFact, { kind: "silan", spaceId: spaceA }, { now }),
      { allowed: false, reason: "expired" },
    );
    assert.deepStrictEqual(
      canAccessMemory(pausedFact, { kind: "bot", botId: botA, memberSpaceIds: [spaceA] }),
      { allowed: false, reason: "inactiveStatus" },
    );
    assert.deepStrictEqual(canAccessMemory(pausedFact, { kind: "user" }), {
      allowed: true,
      via: "owner",
    });
  });

  it.effect(
    "reads live space bot memberships in SilanMemoryStore.canAccess and filters search results",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const store = yield* SilanMemoryStore;
        yield* seedScope(sql);

        yield* sql`
        INSERT INTO silan_spaces (
          environment_id, owner_scope, space_id, author_principal_id, revision,
          title, goal, origin, status, adopted, created_at, updated_at
        ) VALUES (${envId}, ${ownerScope}, ${spaceA}, ${principalId}, 1, 'Billing', 'Goal', 'userStated', 'active', 1, ${now}, ${now})
      `;
        yield* sql`
        INSERT INTO silan_bots (
          environment_id, owner_scope, bot_id, revision, lifecycle, tenancy, category_id,
          leave_at_ms, sort_order, consecutive_failures, bot_json, created_at, updated_at, space_id
        ) VALUES (${envId}, ${ownerScope}, ${botA}, 1, 'active', 'permanent', NULL, NULL, 1, 0, '{}', ${now}, ${now}, NULL)
      `;
        yield* sql`
        INSERT INTO silan_space_bot_memberships (
          environment_id, owner_scope, space_id, bot_id, revision, role, membership_json, created_at, updated_at
        ) VALUES (${envId}, ${ownerScope}, ${spaceA}, ${botA}, 1, 'member', '{}', ${now}, ${now})
      `;

        const safeFact = yield* store.record(owner, {
          scope: { kind: "space", spaceId: spaceA },
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          body: "Billing aurora cluster uses zero-downtime migration",
        });
        const sensitiveFact = yield* store.record(owner, {
          scope: { kind: "space", spaceId: spaceA },
          kind: "preference",
          origin: "userStated",
          author: { kind: "user", principalId },
          inferenceCategory: "finances",
          body: "Billing aurora personal salary note",
        });

        assert.deepStrictEqual(
          yield* store.canAccess(owner, safeFact.id, { kind: "bot", botId: botA, spaceId: spaceA }),
          { allowed: true, via: "spaceMembership" },
        );
        assert.deepStrictEqual(
          yield* store.canAccess(owner, sensitiveFact.id, {
            kind: "bot",
            botId: botA,
            spaceId: spaceA,
          }),
          { allowed: false, reason: "sensitiveCategoryRestricted" },
        );

        const botHits = yield* store.search(owner, {
          query: "Billing aurora",
          actor: { kind: "bot", botId: botA, spaceId: spaceA },
        });
        assert.deepStrictEqual(
          botHits.map((e) => e.id),
          [safeFact.id],
        );

        // Removing the bot from space membership immediately revokes access.
        yield* sql`
        DELETE FROM silan_space_bot_memberships
        WHERE environment_id = ${envId} AND owner_scope = ${ownerScope}
          AND space_id = ${spaceA} AND bot_id = ${botA}
      `;
        assert.deepStrictEqual(
          yield* store.canAccess(owner, safeFact.id, { kind: "bot", botId: botA, spaceId: spaceA }),
          { allowed: false, reason: "notSpaceMember" },
        );
      }).pipe(Effect.provide(storeTestLayer)),
  );

  it.effect(
    "ranks FTS5 matches by composite BM25, half-life decay, scope boost, hit count, and confirmation",
    () =>
      Effect.gen(function* () {
        const store = yield* SilanMemoryStore;
        const sql = yield* SqlClient.SqlClient;
        yield* seedScope(sql);

        const spaceA = SilanSpaceId.make("space-score-a");
        const convA = SilanConversationId.make("conv-score-a");
        yield* sql`
          INSERT INTO silan_spaces (
            environment_id, owner_scope, space_id, author_principal_id, revision,
            title, goal, origin, status, adopted, created_at, updated_at
          ) VALUES (
            ${envId}, ${ownerScope}, ${spaceA}, ${principalId}, 1,
            'Settlement', 'Goal', 'userStated', 'active', 1, ${now}, ${now}
          )
        `;
        yield* sql`
          INSERT INTO silan_conversations (
            environment_id, conversation_id, owner_scope, created_by_principal_id, lifecycle,
            revision, message_count, created_sequence, created_at, updated_at, space_id
          ) VALUES (
            ${envId}, ${convA}, ${ownerScope}, ${principalId}, 'active',
            1, 0, 1, ${now}, ${now}, ${spaceA}
          )
        `;

        const nowIso = "2026-11-30T12:00:00.000Z";
        const ninetyDaysAgo = "2026-09-01T12:00:00.000Z";

        const oldConv = yield* store.record(owner, {
          scope: { kind: "conversation", conversationId: convA, spaceId: spaceA },
          kind: "fact",
          origin: "silanInferred",
          status: "active",
          confirmed: false,
          author: { kind: "silan" },
          body: "Settlement ledger shard uses cobalt queue",
          now: ninetyDaysAgo,
        });
        const oldCommemorative = yield* store.record(owner, {
          scope: { kind: "global" },
          kind: "commemorative",
          origin: "userStated",
          author: { kind: "user", principalId },
          body: "Settlement ledger shard uses cobalt queue",
          now: ninetyDaysAgo,
        });
        const freshSpace = yield* store.record(owner, {
          scope: { kind: "space", spaceId: spaceA },
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          body: "Settlement ledger shard uses cobalt queue",
          now: nowIso,
        });
        const freshGlobal = yield* store.record(owner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          body: "Settlement ledger shard uses cobalt queue",
          now: nowIso,
        });
        // Boost freshSpace hit count so it clearly outranks freshGlobal, and commemorative
        // beats 90-day-old conversation fact because commemorative does not decay.
        yield* store.touchUsed(owner, [freshSpace.id], nowIso);
        yield* store.touchUsed(owner, [freshSpace.id], nowIso);

        const hits = yield* store.searchDetailed(owner, {
          query: "cobalt queue settlement",
          actor: { kind: "silan", spaceId: spaceA, conversationId: convA },
          now: nowIso,
        });
        const ids = hits.map((hit) => hit.entry.id);
        assert.equal(ids[0], freshSpace.id);
        assert.isBelow(ids.indexOf(freshSpace.id), ids.indexOf(freshGlobal.id));
        assert.isBelow(ids.indexOf(oldCommemorative.id), ids.indexOf(oldConv.id));
      }).pipe(Effect.provide(storeTestLayer)),
  );

  it.effect(
    "enforces strict space isolation by default and annotates explicit cross-space search, openMemory, and evidence",
    () =>
      Effect.gen(function* () {
        const store = yield* SilanMemoryStore;
        const sql = yield* SqlClient.SqlClient;
        yield* seedScope(sql);

        const spaceA = SilanSpaceId.make("space-iso-a");
        const spaceB = SilanSpaceId.make("space-iso-b");
        const convA = SilanConversationId.make("conv-iso-a");
        const convB = SilanConversationId.make("conv-iso-b");
        yield* sql`
          INSERT INTO silan_spaces (
            environment_id, owner_scope, space_id, author_principal_id, revision,
            title, goal, origin, status, adopted, created_at, updated_at
          ) VALUES
            (${envId}, ${ownerScope}, ${spaceA}, ${principalId}, 1, 'Alpha Space', 'Alpha goal', 'userStated', 'active', 1, ${now}, ${now}),
            (${envId}, ${ownerScope}, ${spaceB}, ${principalId}, 1, 'Beta Space', 'Beta goal', 'userStated', 'active', 1, ${now}, ${now})
        `;
        yield* sql`
          INSERT INTO silan_conversations (
            environment_id, conversation_id, owner_scope, created_by_principal_id, lifecycle,
            revision, message_count, created_sequence, created_at, updated_at, space_id
          ) VALUES
            (${envId}, ${convA}, ${ownerScope}, ${principalId}, 'active', 1, 0, 1, ${now}, ${now}, ${spaceA}),
            (${envId}, ${convB}, ${ownerScope}, ${principalId}, 'active', 1, 0, 2, ${now}, ${now}, ${spaceB})
        `;

        const memA = yield* store.record(owner, {
          scope: { kind: "space", spaceId: spaceA },
          conversationId: convA,
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          body: "Alpha gateway timeout is 12 seconds for obsidian webhook",
          evidenceQuote: "Alpha gateway timeout is 12 seconds",
          now,
        });
        const memB = yield* store.record(owner, {
          scope: { kind: "space", spaceId: spaceB },
          conversationId: convB,
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          body: "Beta gateway timeout is 45 seconds for obsidian webhook",
          evidenceQuote: "Beta gateway timeout is 45 seconds",
          now,
        });

        const actorA = { kind: "silan" as const, spaceId: spaceA, conversationId: convA };
        const defaultHits = yield* store.searchDetailed(owner, {
          query: "obsidian webhook timeout",
          actor: actorA,
          now,
        });
        assert.deepStrictEqual(
          defaultHits.map((hit) => hit.entry.id),
          [memA.id],
        );
        assert.equal(defaultHits[0]?.crossSpace, false);
        assert.equal(defaultHits[0]?.spaceTitle, "Alpha Space");

        // Opening Space B memory without approval is denied.
        const deniedOpen = yield* store.getMany(owner, {
          memoryIds: [memB.id],
          actor: actorA,
          now,
        });
        assert.deepStrictEqual(deniedOpen.entries, []);
        assert.deepStrictEqual(deniedOpen.denied, [
          { memoryId: memB.id, reason: "crossSpaceRestricted" },
        ]);

        // Explicit cross-space search returns Space B annotated with source spaceTitle.
        const crossHits = yield* store.searchDetailed(owner, {
          query: "obsidian webhook timeout",
          actor: { ...actorA, explicitCrossSpace: true },
          scopeFilter: "otherSpaces",
          crossSpace: true,
          now,
        });
        assert.deepStrictEqual(
          crossHits.map((hit) => ({
            id: hit.entry.id,
            crossSpace: hit.crossSpace,
            spaceId: hit.spaceId,
            spaceTitle: hit.spaceTitle,
          })),
          [
            {
              id: memB.id,
              crossSpace: true,
              spaceId: spaceB,
              spaceTitle: "Beta Space",
            },
          ],
        );

        // Once approved via cross-space search, getMany and readEvidence succeed with attribution.
        const approved = new Set([memB.id]);
        const opened = yield* store.getMany(owner, {
          memoryIds: [memB.id],
          actor: actorA,
          approvedCrossSpaceIds: approved,
          now,
        });
        assert.equal(opened.entries.length, 1);
        assert.equal(opened.entries[0]?.crossSpace, true);
        assert.equal(opened.entries[0]?.spaceTitle, "Beta Space");

        const evidence = yield* store.readEvidence(owner, {
          memoryId: memB.id,
          actor: actorA,
          approvedCrossSpaceIds: approved,
          now,
        });
        assert.equal(evidence.status, "ok");
        if (evidence.status === "ok") {
          assert.equal(evidence.result.crossSpace, true);
          assert.equal(evidence.result.spaceTitle, "Beta Space");
          assert.equal(evidence.result.evidenceQuote, "Beta gateway timeout is 45 seconds");
        }
      }).pipe(Effect.provide(storeTestLayer)),
  );

  it.effect(
    "loads L0/L1 disclosure context with note sections and invalidates only affected checkpoints on forget",
    () =>
      Effect.gen(function* () {
        const store = yield* SilanMemoryStore;
        const sql = yield* SqlClient.SqlClient;
        yield* seedScope(sql);

        const spaceA = SilanSpaceId.make("space-disc-a");
        const botA = SilanBotId.make("bot-disc-a");
        const conv1 = SilanConversationId.make("conv-disc-1");
        const conv2 = SilanConversationId.make("conv-disc-2");
        const noteRulesId = SilanWorkObjectId.make("note-disc-rules");
        const noteSkillId = SilanWorkObjectId.make("note-disc-skill");

        yield* sql`
          INSERT INTO silan_spaces (
            environment_id, owner_scope, space_id, author_principal_id, revision,
            title, goal, origin, status, adopted, created_at, updated_at
          ) VALUES (
            ${envId}, ${ownerScope}, ${spaceA}, ${principalId}, 1,
            'Payments', 'Release', 'userStated', 'active', 1, ${now}, ${now}
          )
        `;
        yield* sql`
          INSERT INTO silan_bots (
            environment_id, owner_scope, bot_id, revision, lifecycle, tenancy, category_id,
            leave_at_ms, sort_order, consecutive_failures, bot_json, created_at, updated_at, space_id
          ) VALUES (${envId}, ${ownerScope}, ${botA}, 1, 'active', 'permanent', NULL, NULL, 1, 0, '{}', ${now}, ${now}, NULL)
        `;
        yield* sql`
          INSERT INTO silan_space_bot_memberships (
            environment_id, owner_scope, space_id, bot_id, revision, role, membership_json, created_at, updated_at
          ) VALUES (${envId}, ${ownerScope}, ${spaceA}, ${botA}, 1, 'member', '{}', ${now}, ${now})
        `;
        yield* sql`
          INSERT INTO silan_conversations (
            environment_id, conversation_id, owner_scope, created_by_principal_id, lifecycle,
            revision, message_count, created_sequence, created_at, updated_at, space_id
          ) VALUES
            (${envId}, ${conv1}, ${ownerScope}, ${principalId}, 'active', 1, 0, 1, ${now}, ${now}, ${spaceA}),
            (${envId}, ${conv2}, ${ownerScope}, ${principalId}, 'active', 1, 0, 2, ${now}, ${now}, NULL)
        `;
        yield* sql`
          INSERT INTO silan_memory_note_index (
            environment_id, owner_scope, object_id, note_role, bot_id, space_id,
            note_revision, section_id, heading, preview, block_ids_json, byte_length, updated_at
          ) VALUES
            (${envId}, ${ownerScope}, ${noteRulesId}, 'spaceRules', NULL, ${spaceA}, 2, 's-1', 'Migration Guardrails', 'Never lock orders table', '["b1","b2"]', 920, ${now}),
            (${envId}, ${ownerScope}, ${noteSkillId}, 'botSkill', ${botA}, NULL, 1, 's-2', 'Sandbox Harness', 'Use isolated SQLite DB', '["b3"]', 540, ${now})
        `;

        const pinned = yield* store.record(owner, {
          scope: { kind: "space", spaceId: spaceA },
          conversationId: conv1,
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          pinned: true,
          body: "Always run settlement dry-run before schema cutover",
          now,
        });
        const catalogMem = yield* store.record(owner, {
          scope: { kind: "space", spaceId: spaceA },
          conversationId: conv1,
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          body: "Ledger export batch size is 500 rows",
          now,
        });
        yield* store.record(owner, {
          scope: { kind: "botInSpace", botId: botA, spaceId: spaceA },
          kind: "skill",
          origin: "botObserved",
          status: "active",
          author: { kind: "bot", botId: botA },
          body: "E2E fixture uses isolated port allocation",
          now,
        });

        const snapshot = yield* store.loadDisclosureContext(owner, {
          spaceId: spaceA,
          conversationId: conv1,
          query: "ledger export",
          now,
        });
        assert.deepStrictEqual(
          snapshot.pinned.map((entry) => entry.id),
          [pinned.id],
        );
        assert.include(
          snapshot.catalog.map((entry) => entry.id),
          catalogMem.id,
        );
        assert.deepStrictEqual(
          snapshot.noteSections.map((section) => section.heading),
          ["Migration Guardrails", "Sandbox Harness"],
        );
        assert.deepStrictEqual(snapshot.botMemoryCounts, [{ botId: botA, count: 1 }]);

        // Insert checkpoints for both conv1 (spaceA) and unrelated conv2 (no space).
        yield* sql`
          INSERT INTO silan_context_checkpoints (
            environment_id, owner_scope, conversation_id, scope_context_epoch, through_ordinal, anchors_json
          ) VALUES
            (${envId}, ${ownerScope}, ${conv1}, 1, 2, '{"version":2,"anchors":[]}'),
            (${envId}, ${ownerScope}, ${conv2}, 1, 2, '{"version":2,"anchors":[]}')
        `;
        yield* store.forget(owner, { memoryId: catalogMem.id });
        const remainingCheckpoints = yield* sql<{ readonly conversationId: string }>`
          SELECT conversation_id AS conversationId FROM silan_context_checkpoints
          WHERE environment_id = ${envId} AND owner_scope = ${ownerScope}
        `;
        assert.deepStrictEqual(remainingCheckpoints, [{ conversationId: conv2 }]);
      }).pipe(Effect.provide(storeTestLayer)),
  );

  it.effect(
    "supports console search (including paused and workingRule), stats, scopeKinds, detailed access log with excludeL0, and detailed grants",
    () =>
      Effect.gen(function* () {
        const store = yield* SilanMemoryStore;
        const sql = yield* SqlClient.SqlClient;
        yield* seedScope(sql);

        const spaceA = SilanSpaceId.make("space-console-a");
        const spaceB = SilanSpaceId.make("space-console-b");
        const botA = SilanBotId.make("bot-console-a");
        const convA = SilanConversationId.make("conv-console-a");

        yield* sql`
          INSERT INTO silan_spaces (
            environment_id, owner_scope, space_id, author_principal_id, revision,
            title, goal, origin, status, adopted, created_at, updated_at
          ) VALUES
            (${envId}, ${ownerScope}, ${spaceA}, ${principalId}, 1, 'Silan Dev', 'Build', 'userStated', 'active', 1, ${now}, ${now}),
            (${envId}, ${ownerScope}, ${spaceB}, ${principalId}, 1, 'Billing', 'Ledger', 'userStated', 'active', 1, ${now}, ${now})
        `;
        yield* sql`
          INSERT INTO silan_bots (
            environment_id, owner_scope, bot_id, revision, lifecycle, tenancy, category_id,
            leave_at_ms, sort_order, consecutive_failures, bot_json, created_at, updated_at, space_id
          ) VALUES (
            ${envId}, ${ownerScope}, ${botA}, 1, 'active', 'permanent', NULL, NULL, 1, 0,
            '{"name":"Arch Reviewer"}', ${now}, ${now}, NULL
          )
        `;
        yield* sql`
          INSERT INTO silan_conversations (
            environment_id, conversation_id, owner_scope, created_by_principal_id, title, lifecycle,
            revision, message_count, created_sequence, created_at, updated_at, space_id
          ) VALUES (
            ${envId}, ${convA}, ${ownerScope}, ${principalId}, 'Ledger Migration Review', 'active',
            1, 0, 1, ${now}, ${now}, ${spaceB}
          )
        `;

        const pinnedFact = yield* store.record(owner, {
          scope: { kind: "space", spaceId: spaceA },
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          pinned: true,
          body: "Never run locking ALTER on billing_ledger during peak traffic",
          now,
        });
        const pausedFact = yield* store.record(owner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          status: "paused",
          body: "Freeze desktop auto-updater until notarization lands",
          now,
        });
        const botSkill = yield* store.record(owner, {
          scope: { kind: "botInSpace", botId: botA, spaceId: spaceA },
          kind: "skill",
          origin: "botObserved",
          author: { kind: "bot", botId: botA },
          status: "active",
          body: "Browser tests must use await using render",
          now,
        });
        yield* store.record(owner, {
          scope: { kind: "global" },
          kind: "preference",
          origin: "silanInferred",
          author: { kind: "silan" },
          status: "candidate",
          inferenceCategory: "health",
          body: "Avoid late-night releases on Wednesdays",
          now,
        });

        const stats = yield* store.getStats(owner);
        assert.deepStrictEqual(stats, { activeCount: 2, pinnedCount: 1, waitingCount: 1 });

        const botList = yield* store.list(owner, { scopeKinds: ["bot", "botInSpace"] });
        assert.deepStrictEqual(
          botList.entries.map((entry) => entry.id),
          [botSkill.id],
        );

        const pausedHits = yield* store.searchConsole(owner, {
          query: "notarization",
          statuses: ["paused"],
        });
        assert.deepStrictEqual(
          pausedHits.map((entry) => entry.id),
          [pausedFact.id],
        );

        yield* store.recordAccesses(owner, [
          {
            actorKind: "silan",
            conversationId: convA,
            memoryId: pinnedFact.id,
            memoryRevision: pinnedFact.revision,
            layer: "L0",
            accessKind: "injected",
            createdAt: now,
          },
          {
            actorKind: "silan",
            conversationId: convA,
            memoryId: pinnedFact.id,
            memoryRevision: pinnedFact.revision,
            layer: "L2",
            accessKind: "opened",
            crossSpace: true,
            sourceSpaceId: spaceA,
            targetSpaceId: spaceB,
            createdAt: now,
          },
        ]);

        const log = yield* store.listAccessLogDetailed(owner, {
          memoryId: pinnedFact.id,
          excludeL0: true,
        });
        assert.equal(log.entries.length, 1);
        assert.equal(log.entries[0]?.layer, "L2");
        assert.equal(log.entries[0]?.crossSpace, true);
        assert.equal(log.entries[0]?.conversationTitle, "Ledger Migration Review");
        assert.equal(log.entries[0]?.sourceSpaceTitle, "Silan Dev");
        assert.equal(log.entries[0]?.targetSpaceTitle, "Billing");

        const grantRes = yield* store.grantMemoriesToBot(owner, {
          botId: botA,
          memoryIds: [pinnedFact.id],
          grantScope: "standing",
          grantedBy: "silan",
          reason: "Enforce lock-free migration guardrails",
          now,
        });
        assert.equal(grantRes.granted.length, 1);

        const detailedGrants = yield* store.listMemoryGrantsDetailed(owner, {
          memoryId: pinnedFact.id,
        });
        assert.equal(detailedGrants.length, 1);
        assert.equal(detailedGrants[0]?.botName, "Arch Reviewer");
        assert.equal(detailedGrants[0]?.reason, "Enforce lock-free migration guardrails");
      }).pipe(Effect.provide(storeTestLayer)),
  );

  it.effect(
    "prunes memory access logs by 90-day retention and per-owner cap (strictest of both) with multi-owner isolation and preserves recent citations",
    () =>
      Effect.gen(function* () {
        assert.equal(MEMORY_ACCESS_LOG_RETENTION_DAYS, 90);
        assert.equal(MEMORY_ACCESS_LOG_MAX_ROWS_PER_OWNER, 50_000);

        const sql = yield* SqlClient.SqlClient;
        const store = yield* SilanMemoryStore;
        const ownerB: SilanMemoryOwner = {
          environmentId: envId,
          ownerScope: SilanScopeId.make("owner-2"),
        };
        const ownerOtherEnv: SilanMemoryOwner = {
          environmentId: EnvironmentId.make("remote-env"),
          ownerScope,
        };
        yield* seedScope(sql, owner);
        yield* seedScope(sql, ownerB);
        yield* seedScope(sql, ownerOtherEnv);

        const DAY_MS = 24 * 60 * 60 * 1000;
        const nowMs = Date.parse("2026-12-04T00:00:00.000Z");
        yield* TestClock.setTime(nowMs);
        const isoAt = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

        const memA = SilanMemoryId.make("mem-ret-a");
        const memB = SilanMemoryId.make("mem-ret-b");
        const memC = SilanMemoryId.make("mem-ret-c");

        // 1. Exact 90-day boundary check: now - 90d - 1ms is pruned; exact now - 90d and recent are kept.
        const expiredBoundaryAt = isoAt(nowMs - 90 * DAY_MS - 1);
        const exactBoundaryAt = isoAt(nowMs - 90 * DAY_MS);
        const recentAt = isoAt(nowMs - DAY_MS);
        yield* store.recordAccesses(owner, [
          {
            actorKind: "silan",
            memoryId: memA,
            layer: "L1",
            accessKind: "searched",
            createdAt: expiredBoundaryAt,
          },
          {
            actorKind: "silan",
            memoryId: memA,
            layer: "L2",
            accessKind: "opened",
            createdAt: exactBoundaryAt,
          },
          {
            actorKind: "silan",
            memoryId: memA,
            layer: "L2",
            accessKind: "written",
            createdAt: recentAt,
          },
        ]);

        const firstPrune = yield* store.pruneAccessLog();
        assert.equal(firstPrune.deletedByAge, 1);
        assert.equal(firstPrune.deletedByCap, 0);
        assert.equal(firstPrune.totalDeleted, 1);
        assert.equal(firstPrune.cutoffIso, exactBoundaryAt);

        const afterAgePrune = yield* store.listAccessLog(owner, { memoryId: memA });
        assert.deepStrictEqual(
          afterAgePrune.map((entry) => entry.createdAt),
          [IsoDateTime.make(recentAt), IsoDateTime.make(exactBoundaryAt)],
        );
        const recentDetailed = yield* store.listAccessLogDetailed(owner, {
          memoryId: memA,
          excludeL0: true,
        });
        assert.equal(recentDetailed.entries.length, 2);
        assert.equal(recentDetailed.entries[0]?.createdAt, IsoDateTime.make(recentAt));

        // 2. Cap + age combined across multiple owners and environments.
        // Owner A currently has 2 recent rows; add 3 expired + 5 recent (two sharing a timestamp).
        const tiedTs = isoAt(nowMs - 2 * DAY_MS);
        for (let i = 0; i < 3; i += 1) {
          yield* store.recordAccesses(owner, [
            {
              actorKind: "silan",
              memoryId: SilanMemoryId.make(`mem-a-old-${i}`),
              layer: "L1",
              accessKind: "searched",
              createdAt: isoAt(nowMs - (91 + i) * DAY_MS),
            },
          ]);
        }
        for (const [idx, ts] of [
          [1, isoAt(nowMs - 10 * DAY_MS)],
          [2, tiedTs],
          [3, tiedTs],
          [4, isoAt(nowMs - 3600 * 1000)],
          [5, isoAt(nowMs - 1000)],
        ] as const) {
          yield* store.recordAccesses(owner, [
            {
              actorKind: "silan",
              memoryId: SilanMemoryId.make(`mem-a-new-${idx}`),
              layer: "L2",
              accessKind: "opened",
              createdAt: ts,
            },
          ]);
        }

        // Owner B: 1 expired + 3 recent (under cap 5 -> untouched by cap).
        yield* store.recordAccesses(ownerB, [
          {
            actorKind: "silan",
            memoryId: SilanMemoryId.make("mem-b-old"),
            layer: "L1",
            accessKind: "searched",
            createdAt: isoAt(nowMs - 120 * DAY_MS),
          },
          {
            actorKind: "silan",
            memoryId: memB,
            layer: "L1",
            accessKind: "searched",
            createdAt: isoAt(nowMs - 5 * DAY_MS),
          },
          {
            actorKind: "silan",
            memoryId: memB,
            layer: "L2",
            accessKind: "opened",
            createdAt: isoAt(nowMs - 2 * DAY_MS),
          },
          {
            actorKind: "silan",
            memoryId: memB,
            layer: "L2",
            accessKind: "written",
            createdAt: isoAt(nowMs - 1000),
          },
        ]);

        // Same ownerScope in a different environment: 6 recent rows (trimmed to 5 independently).
        for (let i = 0; i < 6; i += 1) {
          yield* store.recordAccesses(ownerOtherEnv, [
            {
              actorKind: "silan",
              memoryId: i === 5 ? memC : SilanMemoryId.make(`mem-c-${i}`),
              layer: "L2",
              accessKind: "opened",
              createdAt: isoAt(nowMs - (6 - i) * DAY_MS),
            },
          ]);
        }

        const combinedPrune = yield* store.pruneAccessLog({ maxRowsPerOwner: 5 });
        assert.equal(combinedPrune.deletedByAge, 4);
        assert.equal(combinedPrune.deletedByCap, 3);
        assert.equal(combinedPrune.totalDeleted, 7);

        const ownerALogs = yield* store.listAccessLog(owner);
        assert.equal(ownerALogs.length, 5);
        assert.deepStrictEqual(
          ownerALogs.map((entry) => entry.memoryId),
          [
            SilanMemoryId.make("mem-a-new-5"),
            SilanMemoryId.make("mem-a-new-4"),
            SilanMemoryId.make("mem-a-new-3"),
            SilanMemoryId.make("mem-a-new-2"),
            memA,
          ],
        );

        const ownerBLogs = yield* store.listAccessLog(ownerB);
        assert.equal(ownerBLogs.length, 3);
        assert.isTrue(ownerBLogs.every((entry) => entry.memoryId === memB));

        const ownerOtherEnvLogs = yield* store.listAccessLog(ownerOtherEnv);
        assert.equal(ownerOtherEnvLogs.length, 5);
        assert.isFalse(
          ownerOtherEnvLogs.some((entry) => entry.memoryId === SilanMemoryId.make("mem-c-0")),
        );
        assert.isTrue(ownerOtherEnvLogs.some((entry) => entry.memoryId === memC));

        // 3. Age stricter than cap: 2 recent + 6 expired with cap 5 -> age deletes all 6, leaving 2.
        const ownerAgeStricter: SilanMemoryOwner = {
          environmentId: envId,
          ownerScope: SilanScopeId.make("owner-age-stricter"),
        };
        yield* seedScope(sql, ownerAgeStricter);
        for (let i = 0; i < 6; i += 1) {
          yield* store.recordAccesses(ownerAgeStricter, [
            {
              actorKind: "silan",
              memoryId: SilanMemoryId.make(`mem-as-old-${i}`),
              layer: "L1",
              accessKind: "searched",
              createdAt: isoAt(nowMs - (95 + i) * DAY_MS),
            },
          ]);
        }
        for (let i = 0; i < 2; i += 1) {
          yield* store.recordAccesses(ownerAgeStricter, [
            {
              actorKind: "silan",
              memoryId: SilanMemoryId.make(`mem-as-new-${i}`),
              layer: "L2",
              accessKind: "opened",
              createdAt: isoAt(nowMs - (i + 1) * DAY_MS),
            },
          ]);
        }
        const ageWins = yield* store.pruneAccessLog({ maxRowsPerOwner: 5 });
        assert.equal(ageWins.deletedByAge, 6);
        assert.equal(ageWins.deletedByCap, 0);
        assert.equal((yield* store.listAccessLog(ownerAgeStricter)).length, 2);
      }).pipe(Effect.provide(storeTestLayer)),
  );

  it.effect(
    "registers a daily access-log retention sweep on Scheduler without touching ScheduledTaskService",
    () => {
      const registered: Array<{ readonly name: string; readonly run: Effect.Effect<void> }> = [];
      const schedulerSpy = Layer.succeed(Scheduler.Scheduler, {
        register: <E, R>(name: string, runDueWork: Effect.Effect<void, E, R>) =>
          Effect.gen(function* () {
            const context = yield* Effect.context<R>();
            registered.push({
              name,
              run: runDueWork.pipe(Effect.provideContext(context), Effect.ignore),
            });
          }),
      });
      const scheduledLayer = unifiedMemoryStoreLayer.pipe(
        Layer.provide(schedulerSpy),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provide(NodeCrypto.layer),
      );

      return Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const store = yield* SilanMemoryStore;
        yield* seedScope(sql, owner);

        const job = registered.find((entry) => entry.name === "silan-memory-access-log-retention");
        assert.isDefined(job);

        const DAY_MS = 24 * 60 * 60 * 1000;
        const HOUR_MS = 60 * 60 * 1000;
        const t0 = Date.parse("2026-12-04T00:00:00.000Z");
        yield* TestClock.setTime(t0);
        const isoAt = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

        yield* store.recordAccesses(owner, [
          {
            actorKind: "silan",
            memoryId: SilanMemoryId.make("mem-sched-expired"),
            layer: "L1",
            accessKind: "searched",
            createdAt: isoAt(t0 - 91 * DAY_MS),
          },
          {
            actorKind: "silan",
            memoryId: SilanMemoryId.make("mem-sched-soon"),
            layer: "L2",
            accessKind: "opened",
            createdAt: isoAt(t0 - 90 * DAY_MS + 12 * HOUR_MS),
          },
          {
            actorKind: "silan",
            memoryId: SilanMemoryId.make("mem-sched-fresh"),
            layer: "L2",
            accessKind: "written",
            createdAt: isoAt(t0 - HOUR_MS),
          },
        ]);

        // Initial run prunes the already-expired row.
        yield* job!.run;
        assert.deepStrictEqual(
          (yield* store.listAccessLog(owner)).map((entry) => entry.memoryId),
          [SilanMemoryId.make("mem-sched-fresh"), SilanMemoryId.make("mem-sched-soon")],
        );

        // 18h later (< 24h cadence): second row is now >90d old, but daily gate skips until 24h elapse.
        yield* TestClock.setTime(t0 + 18 * HOUR_MS);
        yield* job!.run;
        assert.equal((yield* store.listAccessLog(owner)).length, 2);

        // 24h after initial run: daily gate opens and prunes the newly expired row.
        yield* TestClock.setTime(t0 + 24 * HOUR_MS);
        yield* job!.run;
        assert.deepStrictEqual(
          (yield* store.listAccessLog(owner)).map((entry) => entry.memoryId),
          [SilanMemoryId.make("mem-sched-fresh")],
        );
      }).pipe(Effect.provide(scheduledLayer));
    },
  );

  it.effect(
    "tracks memory transitions on revise and retract-then-record, leaves userSaid null for non-conversation edits, truncates to 240 chars, exposes latest in getMany only, and cascades on forget",
    () =>
      Effect.gen(function* () {
        const store = yield* SilanMemoryStore;
        const sql = yield* SqlClient.SqlClient;
        yield* seedScope(sql);

        const t1 = "2026-12-01T10:00:00.000Z";
        const t2 = "2026-12-02T10:00:00.000Z";
        const t3 = "2026-12-03T10:00:00.000Z";
        const t4 = "2026-12-04T10:00:00.000Z";
        const actor = { kind: "silan" as const, spaceId: null, conversationId: null };

        // 1. Ordinary new memory does not write a transition.
        const v1 = yield* store.record(owner, {
          scope: { kind: "global" },
          kind: "preference",
          origin: "userStated",
          author: { kind: "user", principalId },
          pinned: true,
          summary: "我不吃辣",
          body: "我不吃辣",
          evidenceQuote: "我不吃辣",
          now: t1,
        });
        assert.deepStrictEqual(yield* store.listTransitions(owner), []);
        const openedV1 = yield* store.getMany(owner, { memoryIds: [v1.id], actor, now: t1 });
        assert.isUndefined(openedV1.entries[0]?.latestTransition);

        // 2. Non-conversation/manual revise (no transitionUserSaid) leaves userSaid null even if evidenceQuote exists.
        const v2 = yield* store.revise(owner, {
          memoryId: v1.id,
          expectedRevision: v1.revision,
          summary: "偶尔能吃微辣",
          body: "偶尔能吃一点微辣",
          now: t2,
        });
        const transitionsAfterV2 = yield* store.listTransitions(owner, { lineageId: v1.lineageId });
        assert.deepStrictEqual(transitionsAfterV2, [
          {
            memoryId: v2.id,
            lineageId: v1.lineageId,
            fromMemoryId: v1.id,
            fromSummary: "我不吃辣",
            userSaid: null,
            changedAt: t2,
          },
        ]);

        // 3. Second revise with server-captured user message trims and caps at 240 chars; getMany surfaces only the latest.
        const longPrefix = "  最近开始能吃点辣了，在四川待了半年。";
        const longMessage = `${longPrefix}${"补充说明".repeat(80)}  `;
        const v3 = yield* store.revise(owner, {
          memoryId: v2.id,
          expectedRevision: v2.revision,
          summary: "最近开始能吃点辣了",
          body: "最近开始能吃点辣了，在四川待了半年",
          evidenceQuote: "最近开始能吃点辣了",
          transitionUserSaid: longMessage,
          now: t3,
        });
        const transitionsAfterV3 = yield* store.listTransitions(owner, { lineageId: v1.lineageId });
        assert.equal(transitionsAfterV3.length, 2);
        const latestV3 = transitionsAfterV3[1]!;
        assert.equal(latestV3.memoryId, v3.id);
        assert.equal(latestV3.fromMemoryId, v2.id);
        assert.equal(latestV3.fromSummary, "偶尔能吃微辣");
        assert.equal(latestV3.changedAt, t3);
        assert.isNotNull(latestV3.userSaid);
        assert.isAtMost(latestV3.userSaid!.length, 240);
        assert.isTrue(latestV3.userSaid!.startsWith("最近开始能吃点辣了，在四川待了半年。"));

        const openedV3 = yield* store.getMany(owner, { memoryIds: [v3.id], actor, now: t3 });
        assert.deepStrictEqual(openedV3.entries[0]?.latestTransition, latestV3);

        // 4. L0/L1 disclosure and searchDetailed omit prior summary/userSaid, exposing only a changedAt marker for transitioned lineages.
        const unchanged = yield* store.record(owner, {
          scope: { kind: "global" },
          kind: "preference",
          origin: "userStated",
          author: { kind: "user", principalId },
          summary: "习惯用机械键盘",
          body: "习惯用静音红轴机械键盘",
          now: t1,
        });
        const disclosure = yield* store.loadDisclosureContext(owner, { query: "吃辣", now: t3 });
        assert.equal(disclosure.pinned.length, 1);
        assert.isFalse(Object.hasOwn(disclosure.pinned[0]!, "latestTransition"));
        assert.isFalse(disclosure.catalogChangedAt.has(unchanged.lineageId));
        const searchHits = yield* store.searchDetailed(owner, { query: "吃辣", actor, now: t3 });
        assert.equal(searchHits.length, 1);
        assert.isFalse(Object.hasOwn(searchHits[0]!, "latestTransition"));
        assert.isFalse(Object.hasOwn(searchHits[0]!.entry, "latestTransition"));
        assert.equal(searchHits[0]!.changedAt, t3);
        const unchangedHits = yield* store.searchDetailed(owner, {
          query: "机械键盘",
          actor,
          now: t3,
        });
        assert.equal(unchangedHits.length, 1);
        assert.isFalse(Object.hasOwn(unchangedHits[0]!, "changedAt"));

        // 5. Retract + record with replacesMemoryId records userSaid from current turn; active target is rejected.
        const drinkOld = yield* store.record(owner, {
          scope: { kind: "global" },
          kind: "preference",
          origin: "userStated",
          author: { kind: "user", principalId },
          summary: "只喝美式",
          body: "早上只喝冰美式",
          now: t1,
        });
        const invalidReplace = yield* Effect.exit(
          store.record(owner, {
            scope: { kind: "global" },
            kind: "preference",
            origin: "userStated",
            author: { kind: "user", principalId },
            body: "改喝热拿铁",
            replacesMemoryId: drinkOld.id,
            now: t2,
          }),
        );
        assert.isTrue(Exit.isFailure(invalidReplace));

        yield* store.retract(owner, {
          memoryId: drinkOld.id,
          expectedRevision: drinkOld.revision,
          now: t3,
        });
        const drinkNew = yield* store.record(owner, {
          scope: { kind: "global" },
          kind: "preference",
          origin: "userStated",
          author: { kind: "user", principalId },
          summary: "改喝热拿铁",
          body: "最近胃不太舒服，改喝热拿铁",
          replacesMemoryId: drinkOld.id,
          transitionUserSaid: "最近胃不太舒服，把只喝美式撤掉，改喝热拿铁。",
          now: t4,
        });
        const openedDrink = yield* store.getMany(owner, {
          memoryIds: [drinkNew.id],
          actor,
          now: t4,
        });
        assert.deepStrictEqual(openedDrink.entries[0]?.latestTransition, {
          memoryId: drinkNew.id,
          lineageId: drinkNew.lineageId,
          fromMemoryId: drinkOld.id,
          fromSummary: "只喝美式",
          userSaid: "最近胃不太舒服，把只喝美式撤掉，改喝热拿铁。",
          changedAt: t4,
        });

        // 6. Forget deletes all transitions in the lineage (and references to a forgotten predecessor) in the same transaction.
        yield* store.forget(owner, { memoryId: v3.id, expectedRevision: v3.revision });
        assert.deepStrictEqual(
          yield* store.listTransitions(owner, { lineageId: v1.lineageId }),
          [],
        );
        const remainingForV1 = yield* sql`
          SELECT memory_id FROM silan_memory_transitions WHERE lineage_id = ${v1.lineageId}
        `;
        assert.deepStrictEqual(remainingForV1, []);

        // Forgetting the retracted predecessor also wipes the transition referencing it.
        yield* store.forget(owner, { memoryId: drinkOld.id });
        assert.deepStrictEqual(
          yield* store.listTransitions(owner, { lineageId: drinkNew.lineageId }),
          [],
        );
      }).pipe(Effect.provide(storeTestLayer)),
  );

  it.effect(
    "readEvidence resolves note block plain text when source.blockId is set and falls back to ordered page body or title",
    () =>
      Effect.gen(function* () {
        const store = yield* SilanMemoryStore;
        const sql = yield* SqlClient.SqlClient;
        yield* seedScope(sql);

        const noteId = SilanWorkObjectId.make("note-evidence-1");
        const emptyNoteId = SilanWorkObjectId.make("note-evidence-empty");
        const blockA = SilanNoteBlockId.make("blk-a");
        const blockB = SilanNoteBlockId.make("blk-b");
        const deletedBlock = SilanNoteBlockId.make("blk-deleted");

        yield* sql`
          INSERT INTO silan_work_objects (
            environment_id, owner_scope, object_id, kind, revision, lifecycle, read_only,
            created_at, updated_at, created_actor, updated_actor, has_other_actor, space_id
          ) VALUES
            (${envId}, ${ownerScope}, ${noteId}, 'note', 2, 'active', 0, ${now}, ${now}, 'client', 'client', 0, NULL),
            (${envId}, ${ownerScope}, ${emptyNoteId}, 'note', 1, 'active', 0, ${now}, ${now}, 'client', 'client', 0, NULL)
        `;
        yield* sql`
          INSERT INTO silan_note_pages (environment_id, owner_scope, object_id, page_json) VALUES
            (${envId}, ${ownerScope}, ${noteId}, ${JSON.stringify({ id: noteId, title: "部署规范", kind: "document", icon: "" })}),
            (${envId}, ${ownerScope}, ${emptyNoteId}, ${JSON.stringify({ id: emptyNoteId, title: "空白规范标题", kind: "document", icon: "" })})
        `;
        yield* sql`
          INSERT INTO silan_note_blocks (
            environment_id, owner_scope, object_id, block_id, revision, parent_id, block_json, created_actor, updated_actor
          ) VALUES
            (${envId}, ${ownerScope}, ${noteId}, ${blockA}, 2, NULL,
              ${JSON.stringify({ id: blockA, kind: "text", order: 1, content: [{ text: "第一段：灰度必须先跑烟测。" }] })},
              'client', 'client'),
            (${envId}, ${ownerScope}, ${noteId}, ${blockB}, 2, NULL,
              ${JSON.stringify({ id: blockB, kind: "text", order: 2, content: [{ text: "第二段：回滚窗口固定在周五下午前。" }] })},
              'client', 'client')
        `;

        const actor = { kind: "silan" as const, spaceId: null };

        // 1. Specific blockId resolves that block's plain text (never raw page_json) and retains blockId.
        const blockMem = yield* store.record(owner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          body: "回滚窗口固定在周五下午前",
          confirmed: true,
          source: { kind: "note", id: noteId, revision: SilanRevision.make(2), blockId: blockB },
          now,
        });
        const blockEv = yield* store.readEvidence(owner, { memoryId: blockMem.id, actor, now });
        assert.equal(blockEv.status, "ok");
        if (blockEv.status === "ok") {
          assert.deepStrictEqual(blockEv.result.sources, [
            {
              kind: "note",
              id: noteId,
              revision: SilanRevision.make(2),
              blockId: blockB,
              excerpt: "第二段：回滚窗口固定在周五下午前。",
            },
          ]);
        }

        // 2. Missing/deleted blockId falls back to ordered page body plain text without JSON braces.
        const pageMem = yield* store.record(owner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          body: "部署规范总览",
          confirmed: true,
          source: {
            kind: "note",
            id: noteId,
            revision: SilanRevision.make(2),
            blockId: deletedBlock,
          },
          now,
        });
        const pageEv = yield* store.readEvidence(owner, { memoryId: pageMem.id, actor, now });
        assert.equal(pageEv.status, "ok");
        if (pageEv.status === "ok") {
          assert.equal(pageEv.result.sources.length, 1);
          assert.equal(pageEv.result.sources[0]?.kind, "note");
          assert.isUndefined(pageEv.result.sources[0]?.blockId);
          assert.include(pageEv.result.sources[0]?.excerpt ?? "", "第一段：灰度必须先跑烟测。");
          assert.include(
            pageEv.result.sources[0]?.excerpt ?? "",
            "第二段：回滚窗口固定在周五下午前。",
          );
          assert.notInclude(pageEv.result.sources[0]?.excerpt ?? "", '"page_json"');
          assert.notInclude(pageEv.result.sources[0]?.excerpt ?? "", '"kind":"document"');
        }

        // 3. Empty page body falls back to page title rather than raw JSON.
        const emptyMem = yield* store.record(owner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          body: "空白规范",
          confirmed: true,
          source: { kind: "note", id: emptyNoteId, revision: SilanRevision.make(1) },
          now,
        });
        const emptyEv = yield* store.readEvidence(owner, { memoryId: emptyMem.id, actor, now });
        assert.equal(emptyEv.status, "ok");
        if (emptyEv.status === "ok") {
          assert.equal(emptyEv.result.sources[0]?.excerpt, "空白规范标题");
        }
      }).pipe(Effect.provide(storeTestLayer)),
  );
});

describe("Memory contract helpers", () => {
  it("derives sensitivity and truncates Unicode summaries without lone surrogates", () => {
    assert.equal(deriveSilanMemorySensitivity({ kind: "commemorative" }), "commemorative");
    assert.equal(deriveSilanMemorySensitivity({ kind: "witness" }), "commemorative");
    assert.equal(
      deriveSilanMemorySensitivity({ kind: "preference", inferenceCategory: "health" }),
      "sensitive",
    );
    assert.equal(
      deriveSilanMemorySensitivity({ kind: "fact", origin: "thirdPartyClaim" }),
      "sensitive",
    );
    assert.equal(deriveSilanMemorySensitivity({ kind: "fact", origin: "userStated" }), "standard");

    const emojiText = `${"🎉".repeat(50)} trailing text`;
    const summary = summarizeSilanMemoryBody(emojiText);
    assert.isAtMost(summary.length, SILAN_MEMORY_SUMMARY_MAX_LENGTH);
    assert.isTrue(isWellFormedUnicode(summary));
  });
});
