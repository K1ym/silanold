import { assert, expect, it } from "@effect/vitest";
import { CommandId } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanRevision,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { SilanWorkError } from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { defaultSilanPrompts } from "../context/SilanPrompts.ts";
import { SilanWorkPolicy } from "../execution/SilanWorkPolicy.ts";
import { SilanMemoryStore as UnifiedMemoryStore } from "../memory/SilanMemoryStore.ts";
import * as SilanService from "./SilanService.ts";
import { executeWorkAndBotTool } from "./tools/workAndBotTools.ts";
import { environmentId, owner, registerOwner, silanLayer } from "./SilanService.testkit.ts";

const makeMemorySecretStore = () => {
  const map = new Map<string, Uint8Array>();
  return Layer.mock(ServerSecretStore.ServerSecretStore)({
    get: (key) => Effect.sync(() => Option.fromNullishOr(map.get(key))),
    set: (key, value) =>
      Effect.sync(() => {
        map.set(key, value);
      }),
    remove: (key) =>
      Effect.sync(() => {
        map.delete(key);
      }),
  });
};

const layerWithSettings = () =>
  silanLayer.pipe(
    Layer.provideMerge(ServerSettings.layerTest({})),
    Layer.provideMerge(makeMemorySecretStore()),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );

it.effect(
  "SILAN-018: searchWorkspace searches notes, CJK conversation messages, folded active memories, and spaces",
  () =>
    Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const memoryStore = yield* UnifiedMemoryStore;
      const sql = yield* SqlClient.SqlClient;
      yield* registerOwner();

      // Create a space matching query on title/goal.
      const createdSpace = yield* service.mutateSpace(owner, {
        commandId: CommandId.make("search-space-1"),
        change: {
          action: "create",
          title: "周末采购计划",
          goal: "整理待办清单并对比羽毛球拍型号",
        },
      });
      const spaceId = createdSpace.space.id;

      // Create a conversation with CJK messages.
      const conv = yield* service.createConversation(owner, {
        commandId: CommandId.make("search-conv-1"),
        conversationId: SilanConversationId.make("conv-cjk-search"),
        spaceId,
        title: "采购讨论",
        initialMessage: { content: "先整理一下本周待办清单，还要买一副新羽毛球拍" },
      });
      assert.ok(conv.message);

      // Create a note with CJK title and body block.
      const noteId = SilanWorkObjectId.make("note-cjk-search");
      yield* service.mutateNotes(owner, {
        commandId: CommandId.make("search-note-1"),
        mutations: [
          {
            action: "create",
            objectId: noteId,
            spaceId,
            title: "运动装备笔记",
            blocks: [
              {
                action: "put",
                block: {
                  id: "blk-1",
                  parent_id: null,
                  order: 1,
                  kind: "text",
                  content: [{ text: "优先挑选碳纤维羽毛球拍，加入待办清单" }],
                },
              },
            ],
          },
        ],
      });

      // Insert active duplicate memories + superseded/retracted memories (which must be excluded).
      const ownerRecord = {
        environmentId,
        ownerScope: conv.conversation.ownerScope,
        principalId: conv.conversation.createdByPrincipalId,
      };
      const memA = yield* memoryStore.record(ownerRecord, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "userStated",
        author: { kind: "user", principalId: ownerRecord.principalId },
        status: "active",
        confirmed: true,
        body: "喜欢用尤尼克斯羽毛球拍打双打",
      });
      // Insert a second active normalized-duplicate memory in another scope so folding activates.
      const memB = yield* memoryStore.record(ownerRecord, {
        scope: { kind: "space", spaceId },
        kind: "fact",
        origin: "userStated",
        author: { kind: "user", principalId: ownerRecord.principalId },
        status: "active",
        confirmed: true,
        body: "喜欢用尤尼克斯羽毛球拍打双打。",
      });
      // Insert a retracted memory that must NEVER appear in searchWorkspace.
      const retracted = yield* memoryStore.record(ownerRecord, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "userStated",
        author: { kind: "user", principalId: ownerRecord.principalId },
        status: "active",
        confirmed: true,
        body: "不再使用的旧羽毛球拍品牌",
      });
      yield* memoryStore.retract(ownerRecord, {
        memoryId: retracted.id,
        expectedRevision: retracted.revision,
      });

      // Also verify superseded entries are excluded.
      const superseded = yield* memoryStore.record(ownerRecord, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "userStated",
        author: { kind: "user", principalId: ownerRecord.principalId },
        status: "active",
        confirmed: true,
        body: "羽毛球拍预算：300元",
      });
      yield* sql`
        UPDATE silan_memory_entries SET status = 'superseded'
        WHERE memory_id = ${superseded.id}
      `;

      const racketResult = yield* service.searchWorkspace(owner, { query: "羽毛球拍" });
      expect(racketResult.spaces.map((s) => s.spaceId)).toContain(spaceId);
      expect(racketResult.notes.map((n) => n.objectId)).toContain(noteId);
      expect(racketResult.notes[0]?.snippet).toContain("羽毛球拍");
      expect(racketResult.messages).toHaveLength(1);
      expect(racketResult.messages[0]).toMatchObject({
        conversationId: conv.conversation.id,
        spaceId,
        messageId: conv.message.id,
      });
      expect(racketResult.messages[0]?.snippet).toContain("羽毛球拍");
      // Retracted and superseded memories must be excluded; the two active duplicates fold into one hit with duplicateCount=2.
      expect(racketResult.memories).toHaveLength(1);
      expect(racketResult.memories[0]?.duplicateCount).toBe(2);
      expect([memA.id, memB.id]).toContain(racketResult.memories[0]?.memoryId);

      // Verify CJK query "待办清单" hits space, note, and conversation message.
      const todoResult = yield* service.searchWorkspace(owner, { query: "待办清单" });
      expect(todoResult.spaces.map((s) => s.spaceId)).toContain(spaceId);
      expect(todoResult.notes.map((n) => n.objectId)).toContain(noteId);
      expect(todoResult.messages.map((m) => m.messageId)).toContain(conv.message.id);

      // P2-04: non-existent CJK phrase sharing one word ("羽毛球拍") must NOT false-match via OR.
      const missResult = yield* service.searchWorkspace(owner, { query: "不存在的词羽毛球拍" });
      expect(missResult.notes).toHaveLength(0);
      expect(missResult.messages).toHaveLength(0);
      expect(missResult.memories).toHaveLength(0);
      expect(missResult.spaces).toHaveLength(0);
    }).pipe(Effect.provide(layerWithSettings())),
);

it.effect(
  "SILAN-020 + SILAN-039: exportDataPackage excludes secrets and importDataPackage supports dryRun and idempotent restore",
  () =>
    Effect.gen(function* () {
      const secretToken = "ghp_SUPER_SECRET_TOKEN_DO_NOT_EXPORT_12345";
      const { exported, spaceId, convId } = yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        yield* registerOwner();

        // Seed a secret credential that MUST NEVER appear in the exported data package.
        yield* service.createCredential(owner, {
          name: "GitHub Token",
          serviceKind: "github",
          envVarName: "GITHUB_TOKEN",
          source: { kind: "local", value: secretToken },
          usagePolicy: "askBeforeUse",
          allowedTargets: ["silanMcp"],
        });

        // Seed space, conversation, message, note, memory, and off-limits category setting.
        const space = yield* service.mutateSpace(owner, {
          commandId: CommandId.make("pkg-space-1"),
          change: { action: "create", title: "Backup Space", goal: "Verify local restore" },
        });
        const conv = yield* service.createConversation(owner, {
          commandId: CommandId.make("pkg-conv-1"),
          conversationId: SilanConversationId.make("pkg-conv"),
          spaceId: space.space.id,
          title: "Backup Chat",
          initialMessage: { content: "Remember the restore verification phrase" },
        });
        yield* service.mutateNotes(owner, {
          commandId: CommandId.make("pkg-note-1"),
          mutations: [
            {
              action: "create",
              objectId: SilanWorkObjectId.make("pkg-note"),
              spaceId: space.space.id,
              title: "Backup Note",
              blocks: [
                {
                  action: "put",
                  block: {
                    id: "pkg-blk-1",
                    parent_id: null,
                    order: 1,
                    kind: "text",
                    content: [{ text: "Restored note body text" }],
                  },
                },
              ],
            },
          ],
        });
        yield* service.mutateMemoryEntry(owner, {
          commandId: CommandId.make("pkg-mem-1"),
          change: {
            action: "record",
            scope: { kind: "global" },
            kind: "preference",
            body: "Always verify backups with dry-run first",
          },
        });
        yield* service.mutateMemoryEntry(owner, {
          commandId: CommandId.make("pkg-offlimits-1"),
          change: { action: "setOffLimitsCategories", categories: ["health", "credentials"] },
        });

        const exported = yield* service.exportDataPackage(owner);
        return { exported, spaceId: space.space.id, convId: conv.conversation.id };
      }).pipe(Effect.provide(layerWithSettings()));

      expect(exported.package.security).toEqual({
        secretsExcluded: true,
        secretsEncrypted: true,
        mainDatabaseEncrypted: false,
      });
      // Hard security redline: raw secret must NEVER appear anywhere in serialized package.
      expect(JSON.stringify(exported.package)).not.toContain(secretToken);
      expect(exported.counts.spaces).toBe(1);
      expect(exported.counts.conversations).toBe(1);
      expect(exported.counts.messages).toBe(1);
      expect(exported.counts.notePages).toBe(1);
      expect(exported.counts.noteBlocks).toBe(1);
      expect(exported.counts.memories).toBe(1);
      expect(exported.package.settings.offLimitsCategories).toEqual(["health", "credentials"]);

      // Restore into a completely fresh SQLite database.
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        yield* registerOwner();

        // 1. Dry-run previews imports without writing rows.
        const dryRunResult = yield* service.importDataPackage(owner, {
          package: exported.package,
          dryRun: true,
        });
        expect(dryRunResult.dryRun).toBe(true);
        expect(dryRunResult.applied).toBe(false);
        expect(dryRunResult.summary.spaces).toEqual({ imported: 1, skipped: 0 });
        expect(dryRunResult.summary.conversations).toEqual({ imported: 1, skipped: 0 });
        expect(dryRunResult.summary.messages).toEqual({ imported: 1, skipped: 0 });
        expect(dryRunResult.summary.notePages).toEqual({ imported: 1, skipped: 0 });
        expect(dryRunResult.summary.memories).toEqual({ imported: 1, skipped: 0 });
        const beforeApplySpaces = yield* service.listSpaces(owner, {});
        expect(beforeApplySpaces.entries).toHaveLength(0);

        // 2. Apply restore into fresh database.
        const applied = yield* service.importDataPackage(owner, {
          package: exported.package,
          dryRun: false,
        });
        expect(applied.dryRun).toBe(false);
        expect(applied.applied).toBe(true);
        expect(applied.summary.spaces).toEqual({ imported: 1, skipped: 0 });
        expect(applied.summary.messages).toEqual({ imported: 1, skipped: 0 });
        expect(applied.summary.notePages).toEqual({ imported: 1, skipped: 0 });
        expect(applied.summary.memories).toEqual({ imported: 1, skipped: 0 });
        expect(applied.summary.settingsApplied).toBe(true);

        // Restored messages, notes, memories, and spaces are immediately searchable!
        const restoredSearch = yield* service.searchWorkspace(owner, {
          query: "restore",
        });
        expect(restoredSearch.spaces.map((s) => s.spaceId)).toContain(spaceId);
        expect(restoredSearch.messages.map((m) => m.conversationId)).toContain(convId);

        // 3. Re-importing the exact same package is 100% idempotent (zero duplicates).
        const reimported = yield* service.importDataPackage(owner, {
          package: exported.package,
          dryRun: false,
        });
        expect(reimported.summary.spaces).toEqual({ imported: 0, skipped: 1 });
        expect(reimported.summary.conversations).toEqual({ imported: 0, skipped: 1 });
        expect(reimported.summary.messages).toEqual({ imported: 0, skipped: 1 });
        expect(reimported.summary.notePages).toEqual({ imported: 0, skipped: 1 });
        expect(reimported.summary.noteBlocks).toEqual({ imported: 0, skipped: 1 });
        expect(reimported.summary.memories).toEqual({ imported: 0, skipped: 1 });
      }).pipe(Effect.provide(layerWithSettings()));
    }),
);

it.effect("SILAN-045: listWork returns accurate hasMore and totalCount truncation metadata", () =>
  Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const workPolicy = yield* SilanWorkPolicy;
    const sql = yield* SqlClient.SqlClient;
    yield* registerOwner();

    const conv = yield* service.createConversation(owner, {
      commandId: CommandId.make("work-trunc-conv"),
      conversationId: SilanConversationId.make("conv-work-trunc"),
      title: "Work list truncation",
      initialMessage: { content: "Seed works" },
    });
    const ts = "2026-12-16T00:00:00.000Z";
    assert.ok(conv.message);
    const sourceRunId = "run-work-trunc-1";
    yield* sql`
        INSERT INTO silan_runs (
          run_id, environment_id, owner_scope, conversation_id, input_message_id,
          session_id, scope_context_epoch, materials_json, material_names_json,
          status, text, sequence, created_at
        ) VALUES (
          ${sourceRunId}, ${environmentId}, ${conv.conversation.ownerScope},
          ${conv.conversation.id}, ${conv.message.id}, ${owner.sessionId},
          0, '[]', '[]', 'completed', '', 1, ${ts}
        )
      `;
    const ownerRecord = {
      environmentId,
      ownerScope: conv.conversation.ownerScope,
      principalId: conv.conversation.createdByPrincipalId,
    };
    for (let i = 1; i <= 3; i += 1) {
      yield* workPolicy.propose(
        Effect.succeed(ownerRecord),
        { conversationId: conv.conversation.id, id: sourceRunId as never },
        CommandId.make(`work-trunc-cmd-${i}`),
        {
          title: `Work ${i}`,
          goal: `Goal ${i}`,
          categories: ["read"],
          budget: 1,
          expiresInMinutes: 30,
          target: "sandbox",
          askUser: true,
        },
      );
    }

    const truncated = yield* service.listWork(owner, { limit: 2 });
    expect(truncated.works).toHaveLength(2);
    expect(truncated.hasMore).toBe(true);
    expect(truncated.totalCount).toBe(3);

    const complete = yield* service.listWork(owner, { limit: 10 });
    expect(complete.works).toHaveLength(3);
    expect(complete.hasMore).toBe(false);
    expect(complete.totalCount).toBe(3);
  }).pipe(Effect.provide(layerWithSettings())),
);

it.effect(
  "SILAN-028 + SILAN-029: exposes scopeReason/expiresAt, allows scope mutation on candidates, and persists/enforces offLimitsCategories",
  () =>
    Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const memoryStore = yield* UnifiedMemoryStore;
      const settings = yield* ServerSettings.ServerSettingsService;
      yield* registerOwner();

      const space = yield* service.mutateSpace(owner, {
        commandId: CommandId.make("mem-scope-space"),
        change: { action: "create", title: "Scope Space", goal: "Test scope reasons" },
      });
      const conv = yield* service.createConversation(owner, {
        commandId: CommandId.make("mem-scope-conv"),
        conversationId: SilanConversationId.make("conv-mem-scope"),
        spaceId: space.space.id,
        title: "Scope Chat",
        initialMessage: { content: "Testing memory scopes" },
      });
      const ownerRecord = {
        environmentId,
        ownerScope: conv.conversation.ownerScope,
        principalId: conv.conversation.createdByPrincipalId,
      };

      const candidate = yield* memoryStore.record(ownerRecord, {
        scope: {
          kind: "conversation",
          conversationId: conv.conversation.id,
          spaceId: space.space.id,
        },
        kind: "fact",
        origin: "silanInferred",
        author: { kind: "silan" },
        status: "candidate",
        body: "Prefers concise bullet updates",
        expiresAt: "2027-01-01T00:00:00.000Z",
      });
      expect(candidate.scopeReason).toBe("candidate_inferred");
      expect(candidate.expiresAt).toBe("2027-01-01T00:00:00.000Z");

      // Scope mutation works cleanly on candidate memory entries too.
      const moved = yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("mem-move-scope"),
        change: {
          action: "setScope",
          memoryId: candidate.id,
          expectedRevision: candidate.revision,
          scope: { kind: "space", spaceId: space.space.id },
        },
      });
      expect(moved.entry?.scope).toEqual({ kind: "space", spaceId: space.space.id });
      expect(moved.entry?.revision).toBe(SilanRevision.make(2));

      // Persist off-limits categories and verify enforcement in automatic recording.
      yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("mem-offlimits"),
        change: {
          action: "setOffLimitsCategories",
          categories: ["health", "finance"],
        },
      });
      const listed = yield* service.listMemoryEntries(owner, { includeSuppressed: true });
      expect(listed.offLimitsCategories).toEqual(["health", "finance"]);
      expect((yield* settings.getSettings).silanMemoryOffLimitsCategories).toEqual([
        "health",
        "finance",
      ]);

      // Disabled category (health) is blocked for automatic recording.
      const healthErr = yield* memoryStore
        .record(ownerRecord, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "silanInferred",
          author: { kind: "silan" },
          body: "User was diagnosed with seasonal allergies",
          inferenceCategory: "health",
        })
        .pipe(Effect.flip);
      expect(healthErr.reason).toBe("recordingBlocked");

      // Non-blocked category succeeds.
      const ok = yield* memoryStore.record(ownerRecord, {
        scope: { kind: "global" },
        kind: "preference",
        origin: "silanInferred",
        author: { kind: "silan" },
        body: "Prefers dark mode in the evening",
      });
      expect(ok.scopeReason).toBe("candidate_inferred");
    }).pipe(Effect.provide(layerWithSettings())),
);

it.effect(
  "Muse .56 P2 #3 & SILAN-017: system prompt enforces reasoning language discipline and coding refusal points to Settings → Coding Tools",
  () =>
    Effect.gen(function* () {
      expect(defaultSilanPrompts.system.content).toContain(
        "Reply and keep any visible thinking in their language",
      );

      let responded: Record<string, unknown> | undefined;
      yield* executeWorkAndBotTool(
        {
          index: 0,
          toolCallId: "tc-propose",
          toolName: "proposeWork",
          arguments: {
            title: "Fix bug",
            goal: "Update handler",
            categories: ["read", "write"],
            budget: 1,
            expiresInMinutes: 30,
            target: "sandbox",
            askUser: true,
            acceptance: [
              { description: "Verify file", check: { kind: "fileExists", path: "a.ts" } },
            ],
          },
        },
        {
          proposeWork: () => Effect.fail(new SilanWorkError({ reason: "providerUnavailable" })),
          proposeBot: () => Effect.die("unused"),
          startWork: () => Effect.fail(new SilanWorkError({ reason: "providerUnavailable" })),
          checkWork: () => Effect.succeed([]),
          cancelWork: () => Effect.die("unused"),
          verifyWork: () => Effect.die("unused"),
          readWorkFile: () => Effect.die("unused"),
          recordJudgement: () => Effect.die("unused"),
          workGitAndValidation: {
            details: () => Effect.die("unused"),
            readDiff: () => Effect.die("unused"),
            steer: () => Effect.die("unused"),
            rework: () => Effect.die("unused"),
            gate: () => Effect.die("unused"),
            runEval: () => Effect.die("unused"),
            review: () => Effect.die("unused"),
            rebase: () => Effect.die("unused"),
            proposeMerge: () => Effect.die("unused"),
          },
        },
        (payload) => {
          responded = payload;
          return {
            redactCall: false,
            resultTokens: 1,
            response: {
              role: "tool" as const,
              toolCallId: "tc-propose",
              content: JSON.stringify(payload),
            },
            activity: undefined,
          };
        },
      );
      expect(responded?.error).toBe("providerUnavailable");
      expect(String(responded?.message ?? "")).toContain("Settings → Coding Tools");
    }),
);
