import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanConversationId,
  SilanPrincipalId,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { deriveSilanMemoryTier } from "@t3tools/contracts/silan/memory";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../../persistence/Migrations.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import {
  SilanMemoryStore,
  layer as unifiedMemoryStoreLayer,
  type SilanMemoryOwner,
} from "./SilanMemoryStore.ts";

const envId = EnvironmentId.make("local");
const ownerScope = SilanScopeId.make("owner-1");
const principalId = SilanPrincipalId.make("principal-1");
const owner: SilanMemoryOwner = { environmentId: envId, ownerScope };
const now = "2026-11-30T04:00:00.000Z";

const storeTestLayer = unifiedMemoryStoreLayer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(NodeCrypto.layer),
);

const exitCauseText = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "";

const seedScope = (sql: SqlClient.SqlClient) =>
  sql`
    INSERT OR IGNORE INTO silan_scope_states
      (environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at)
    VALUES
      (${envId}, ${ownerScope}, ${principalId}, 1, 10, ${now}, ${now})
  `;

// Pre-141 shape: no tier column exists yet.
const insertRawEntry140 = (
  sql: SqlClient.SqlClient,
  row: {
    readonly memoryId: string;
    readonly origin: string;
    readonly authorKind: string;
    readonly authorId?: string | undefined;
    readonly status?: string | undefined;
    readonly confirmed?: number | undefined;
    readonly supersededBy?: string | undefined;
  },
) => sql`
    INSERT INTO silan_memory_entries (
      environment_id, owner_scope, memory_id, lineage_id, revision,
      scope_kind, kind, origin, author_kind, author_id, status, confirmed,
      summary, body, valid_from, created_at, updated_at, superseded_by
    ) VALUES (
      ${envId}, ${ownerScope}, ${row.memoryId}, ${row.memoryId}, 1,
      'global', 'fact', ${row.origin}, ${row.authorKind}, ${row.authorId ?? null},
      ${row.status ?? "active"}, ${row.confirmed ?? 0},
      ${`summary-${row.memoryId}`}, ${`body-${row.memoryId}`},
      ${now}, ${now}, ${now}, ${row.supersededBy ?? null}
    )
  `;

const insertRawEntry = (
  sql: SqlClient.SqlClient,
  row: {
    readonly memoryId: string;
    readonly origin: string;
    readonly authorKind: string;
    readonly authorId?: string | undefined;
    readonly status?: string | undefined;
    readonly confirmed?: number | undefined;
    readonly tier?: string | undefined;
    readonly supersededBy?: string | undefined;
  },
) => sql`
    INSERT INTO silan_memory_entries (
      environment_id, owner_scope, memory_id, lineage_id, revision,
      scope_kind, kind, origin, author_kind, author_id, status, confirmed, tier,
      summary, body, valid_from, created_at, updated_at, superseded_by
    ) VALUES (
      ${envId}, ${ownerScope}, ${row.memoryId}, ${row.memoryId}, 1,
      'global', 'fact', ${row.origin}, ${row.authorKind}, ${row.authorId ?? null},
      ${row.status ?? "active"}, ${row.confirmed ?? 0},
      ${row.tier ?? deriveSilanMemoryTier({ origin: row.origin as never, authorKind: row.authorKind as never, confirmed: row.confirmed === 1 })},
      ${`summary-${row.memoryId}`}, ${`body-${row.memoryId}`},
      ${now}, ${now}, ${now}, ${row.supersededBy ?? null}
    )
  `;

describe("Migration 141_SilanMemoryProvenanceTiers", () => {
  it.effect("backfills tier for every origin and rebuilds provenance edges on 140 → 141", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ silanToMigrationInclusive: 140 });
      yield* seedScope(sql);

      yield* insertRawEntry140(sql, {
        memoryId: "b-user",
        origin: "userStated",
        authorKind: "user",
        authorId: principalId,
        confirmed: 1,
      });
      yield* insertRawEntry140(sql, {
        memoryId: "b-claimed",
        origin: "silanInferred",
        authorKind: "silan",
        confirmed: 1,
      });
      yield* insertRawEntry140(sql, {
        memoryId: "b-inferred",
        origin: "silanInferred",
        authorKind: "silan",
      });
      yield* insertRawEntry140(sql, {
        memoryId: "b-third",
        origin: "thirdPartyClaim",
        authorKind: "silan",
      });
      yield* insertRawEntry140(sql, {
        memoryId: "b-bot",
        origin: "botObserved",
        authorKind: "bot",
        authorId: "bot-1",
      });
      yield* insertRawEntry140(sql, {
        memoryId: "b-cons",
        origin: "consolidated",
        authorKind: "system",
      });
      // A userStated row that is not user-authored cannot become stated.
      yield* insertRawEntry140(sql, {
        memoryId: "b-legacy-stated",
        origin: "userStated",
        authorKind: "system",
      });
      yield* insertRawEntry140(sql, {
        memoryId: "b-new",
        origin: "silanInferred",
        authorKind: "silan",
      });
      yield* insertRawEntry140(sql, {
        memoryId: "b-old",
        origin: "silanInferred",
        authorKind: "silan",
        status: "superseded",
        supersededBy: "b-new",
      });
      yield* sql`
        INSERT INTO silan_memory_transitions (
          environment_id, owner_scope, memory_id, lineage_id,
          from_memory_id, from_summary, user_said, changed_at
        ) VALUES (
          ${envId}, ${ownerScope}, 'b-cons', 'b-cons', 'b-user', 'from', NULL, ${now}
        )
      `;

      const applied = yield* runMigrations({ silanToMigrationInclusive: 141 });
      assert.deepStrictEqual(applied, [[141, "SilanMemoryProvenanceTiers"]]);
      assert.deepStrictEqual(yield* runMigrations({ silanToMigrationInclusive: 141 }), []);

      const rows = yield* sql<{ readonly memoryId: string; readonly tier: string }>`
        SELECT memory_id AS memoryId, tier FROM silan_memory_entries ORDER BY memory_id
      `;
      assert.deepStrictEqual(rows, [
        { memoryId: "b-bot", tier: "inferred" },
        { memoryId: "b-claimed", tier: "claimed" },
        { memoryId: "b-cons", tier: "inferred" },
        { memoryId: "b-inferred", tier: "inferred" },
        { memoryId: "b-legacy-stated", tier: "inferred" },
        { memoryId: "b-new", tier: "inferred" },
        { memoryId: "b-old", tier: "inferred" },
        { memoryId: "b-third", tier: "inferred" },
        { memoryId: "b-user", tier: "stated" },
      ]);

      const edges = yield* sql<{
        readonly childId: string;
        readonly parentId: string;
        readonly relation: string;
      }>`
        SELECT child_id AS childId, parent_id AS parentId, relation
        FROM silan_memory_edges ORDER BY child_id, parent_id
      `;
      assert.deepStrictEqual(edges, [
        { childId: "b-cons", parentId: "b-user", relation: "derivedFrom" },
        { childId: "b-new", parentId: "b-old", relation: "derivedFrom" },
      ]);

      // superseded_by self-FK and transition rows survive the rebuild.
      const [superseded] = yield* sql<{ readonly supersededBy: string | null }>`
        SELECT superseded_by AS supersededBy FROM silan_memory_entries WHERE memory_id = 'b-old'
      `;
      assert.equal(superseded?.supersededBy, "b-new");
      const transitions = yield* sql`
        SELECT memory_id FROM silan_memory_transitions WHERE memory_id = 'b-cons'
      `;
      assert.equal(transitions.length, 1);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("rejects tier-laundering writes at the CHECK and trigger level", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedScope(sql);

      const failures = [
        // Machine origins can never claim user-authoritative tiers.
        yield* Effect.exit(
          insertRawEntry(sql, {
            memoryId: "t-bad-claimed",
            origin: "silanInferred",
            authorKind: "silan",
            tier: "claimed",
          }),
        ),
        yield* Effect.exit(
          insertRawEntry(sql, {
            memoryId: "t-bad-stated",
            origin: "botObserved",
            authorKind: "bot",
            authorId: "bot-1",
            tier: "stated",
          }),
        ),
        // A userStated user-authored row is always stated — never laundered down.
        yield* Effect.exit(
          insertRawEntry(sql, {
            memoryId: "t-bad-inferred",
            origin: "userStated",
            authorKind: "user",
            authorId: principalId,
            tier: "inferred",
          }),
        ),
      ];
      for (const exit of failures) {
        assert.isTrue(Exit.isFailure(exit));
        assert.match(exitCauseText(exit), /silan_memory_tier/);
      }

      // Confirmed rows still insert; inference rows stay inferred by default.
      yield* insertRawEntry(sql, {
        memoryId: "t-stated",
        origin: "userStated",
        authorKind: "user",
        authorId: principalId,
        confirmed: 1,
      });
      yield* insertRawEntry(sql, {
        memoryId: "t-claimed",
        origin: "thirdPartyClaim",
        authorKind: "silan",
        confirmed: 1,
      });

      // No update may downgrade a stated/claimed row back to inferred: the
      // stated row is caught by the required-tier guard, the claimed row by
      // the downgrade guard.
      const statedExit = yield* Effect.exit(sql`
        UPDATE silan_memory_entries
        SET tier = 'inferred', confirmed = 0
        WHERE memory_id = 't-stated'
      `);
      assert.isTrue(Exit.isFailure(statedExit));
      assert.match(exitCauseText(statedExit), /silan_memory_tier_stated_required/);
      const claimedExit = yield* Effect.exit(sql`
        UPDATE silan_memory_entries
        SET tier = 'inferred', confirmed = 0
        WHERE memory_id = 't-claimed'
      `);
      assert.isTrue(Exit.isFailure(claimedExit));
      assert.match(exitCauseText(claimedExit), /silan_memory_tier_downgrade_forbidden/);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});

describe("provenance tiers and cascade invalidation", () => {
  it.effect(
    "retracting a stated root invalidates every transitive inferred descendant in one transaction",
    () =>
      Effect.gen(function* () {
        const store = yield* SilanMemoryStore;
        const sql = yield* SqlClient.SqlClient;
        yield* seedScope(sql);

        const memA = yield* store.record(owner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          body: "F1 deploys freeze every Friday in December",
          now,
        });
        assert.equal(memA.tier, "stated");

        const memB = yield* store.record(owner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "silanInferred",
          author: { kind: "silan" },
          body: "F1 freeze applies on 12-11",
          parentMemoryIds: [memA.id],
          now,
        });
        assert.equal(memB.tier, "inferred");
        const memC = yield* store.record(owner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "consolidated",
          author: { kind: "system" },
          body: "F1 freeze applies on 12-11 (consolidated)",
          parentMemoryIds: [memB.id],
          parentRelation: "consolidatedFrom",
          now,
        });
        const memD = yield* store.record(owner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "botObserved",
          author: { kind: "bot", botId: SilanBotId.make("bot-1") },
          body: "Reminder drafted for the 12-11 freeze",
          parentMemoryIds: [memC.id],
          now,
        });

        // A user-confirmed sibling derived from the same root stays alive.
        const memE = yield* store.record(owner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "silanInferred",
          author: { kind: "silan" },
          body: "User confirmed freeze notes also cover staging",
          parentMemoryIds: [memA.id],
          now,
        });
        const claimedE = yield* store.confirm(owner, {
          memoryId: memE.id,
          expectedRevision: memE.revision,
          now,
        });
        assert.equal(claimedE.tier, "claimed");
        assert.isTrue(claimedE.confirmed);

        yield* store.retract(owner, {
          memoryId: memA.id,
          expectedRevision: memA.revision,
          now,
        });

        const statuses = yield* sql<{
          readonly memoryId: string;
          readonly status: string;
          readonly tier: string;
        }>`
          SELECT memory_id AS memoryId, status, tier
          FROM silan_memory_entries
          WHERE memory_id IN ${sql.in([memA.id, memB.id, memC.id, memD.id, memE.id])}
          ORDER BY memory_id
        `;
        const byId = new Map(statuses.map((row) => [row.memoryId, row]));
        assert.equal(byId.get(memA.id)?.status, "retracted");
        for (const id of [memB.id, memC.id, memD.id]) {
          assert.equal(byId.get(id)?.status, "invalidated");
          assert.equal(byId.get(id)?.tier, "inferred");
        }
        assert.equal(byId.get(memE.id)?.status, "active");
        assert.equal(byId.get(memE.id)?.tier, "claimed");

        // Invalidated rows leave FTS and produce audit transitions.
        const ftsRows = yield* sql<{ readonly memoryId: string }>`
          SELECT memory_id AS memoryId FROM silan_memory_entry_fts
          WHERE memory_id IN ${sql.in([memB.id, memC.id, memD.id])}
        `;
        assert.deepStrictEqual(ftsRows, []);
        const cascaded = yield* sql<{ readonly memoryId: string }>`
          SELECT memory_id AS memoryId FROM silan_memory_transitions
          WHERE from_memory_id = ${memA.id}
          ORDER BY memory_id
        `;
        assert.deepStrictEqual(
          cascaded.map((row) => row.memoryId),
          [memB.id, memC.id, memD.id].sort(),
        );
      }).pipe(Effect.provide(storeTestLayer)),
  );

  it.effect("a correction supersedes its target and invalidates what was inferred from it", () =>
    Effect.gen(function* () {
      const store = yield* SilanMemoryStore;
      const sql = yield* SqlClient.SqlClient;
      yield* seedScope(sql);

      const memA = yield* store.record(owner, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "userStated",
        author: { kind: "user", principalId },
        body: "Review freeze starts on 12-11",
        now,
      });
      const memB = yield* store.record(owner, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "silanInferred",
        author: { kind: "silan" },
        body: "Deploys are blocked on 12-11",
        parentMemoryIds: [memA.id],
        now,
      });

      const revised = yield* store.revise(owner, {
        memoryId: memA.id,
        expectedRevision: memA.revision,
        body: "Review freeze starts on 12-18",
        now,
      });
      assert.equal(revised.tier, "stated");
      assert.equal(revised.status, "active");
      assert.equal(revised.lineageId, memA.lineageId);

      const after = yield* sql<{ readonly memoryId: string; readonly status: string }>`
          SELECT memory_id AS memoryId, status FROM silan_memory_entries
          WHERE memory_id IN ${sql.in([memA.id, memB.id, revised.id])}
        `;
      const byId = new Map(after.map((row) => [row.memoryId, row.status]));
      assert.equal(byId.get(memA.id), "superseded");
      assert.equal(byId.get(memB.id), "invalidated");
      assert.equal(byId.get(revised.id), "active");

      // The successor keeps a derivedFrom edge to the revision it replaced.
      const edges = yield* sql<{ readonly childId: string; readonly parentId: string }>`
          SELECT child_id AS childId, parent_id AS parentId
          FROM silan_memory_edges
          WHERE child_id = ${revised.id}
        `;
      assert.deepStrictEqual(edges, [{ childId: revised.id, parentId: memA.id }]);
    }).pipe(Effect.provide(storeTestLayer)),
  );

  it.effect("forget hard-deletes the lineage and invalidates downstream inferences first", () =>
    Effect.gen(function* () {
      const store = yield* SilanMemoryStore;
      const sql = yield* SqlClient.SqlClient;
      yield* seedScope(sql);

      const memA = yield* store.record(owner, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "userStated",
        author: { kind: "user", principalId },
        body: "The old deploy window is Sunday nights",
        now,
      });
      const memB = yield* store.record(owner, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "silanInferred",
        author: { kind: "silan" },
        body: "Avoid Sunday deploys",
        parentMemoryIds: [memA.id],
        now,
      });

      yield* store.forget(owner, {
        memoryId: memA.id,
        expectedRevision: memA.revision,
      });

      assert.isNull(yield* store.get(owner, memA.id));
      const [memBRow] = yield* sql<{ readonly status: string }>`
          SELECT status FROM silan_memory_entries WHERE memory_id = ${memB.id}
        `;
      assert.equal(memBRow?.status, "invalidated");
      const edgeRows = yield* sql`
          SELECT child_id FROM silan_memory_edges
          WHERE child_id = ${memB.id} OR parent_id = ${memA.id}
        `;
      assert.deepStrictEqual(edgeRows, []);
    }).pipe(Effect.provide(storeTestLayer)),
  );

  it.effect(
    "unpinned spoken corrections stay in the conversation instead of escalating to global",
    () =>
      Effect.gen(function* () {
        const store = yield* SilanMemoryStore;
        const sql = yield* SqlClient.SqlClient;
        yield* seedScope(sql);
        const convId = SilanConversationId.make("conv-correct");
        const spaceId = SilanSpaceId.make("space-correct");
        yield* sql`
          INSERT INTO silan_spaces (
            environment_id, owner_scope, space_id, author_principal_id, revision,
            title, goal, origin, status, adopted, created_at, updated_at
          ) VALUES
            (${envId}, ${ownerScope}, ${spaceId}, ${principalId}, 1, 'Ops', 'ops', 'userStated', 'active', 1, ${now}, ${now})
        `;

        const memA = yield* store.record(owner, {
          scope: { kind: "space", spaceId },
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          body: "Ops freeze window is Fridays",
          now,
        });
        yield* store.retract(owner, {
          memoryId: memA.id,
          expectedRevision: memA.revision,
          now,
        });

        const correction = yield* store.record(owner, {
          scope: { kind: "global" },
          conversationId: convId,
          kind: "fact",
          origin: "silanInferred",
          author: { kind: "silan" },
          body: "Ops freeze window moved to Thursdays",
          replacesMemoryId: memA.id,
          now,
        });
        assert.deepStrictEqual(correction.scope, {
          kind: "conversation",
          conversationId: convId,
          spaceId,
        });
        assert.equal(correction.tier, "inferred");
        assert.isFalse(correction.confirmed);

        // Explicitly scoped corrections keep their requested scope.
        const spaceScoped = yield* store.record(owner, {
          scope: { kind: "space", spaceId },
          conversationId: convId,
          kind: "fact",
          origin: "silanInferred",
          author: { kind: "silan" },
          body: "Ops freeze window now Saturdays",
          replacesMemoryId: memA.id,
          now,
        });
        assert.deepStrictEqual(spaceScoped.scope, { kind: "space", spaceId });
      }).pipe(Effect.provide(storeTestLayer)),
  );
});
