import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_SILAN_MEMORY_CONSOLIDATION_SETTINGS,
  EnvironmentId,
  IsoDateTime,
  ProviderInstanceId,
  type SilanMemoryConsolidationSettings,
} from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanMemoryId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { SilanMemoryRestorationId, type SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import {
  type SilanModelRequest,
  type SilanModelStreamEvent,
  type SilanModelToolCall,
  type SilanStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as Silan from "../layer.ts";
import { SilanModelDriver, type SilanModelBinding } from "../model/SilanModelDriver.ts";
import { SilanRuntime } from "../runtime/SilanRuntime.ts";
import * as SilanService from "../runtime/SilanService.ts";
import { SilanMemoryConsolidator } from "./SilanMemoryConsolidator.ts";
import {
  parseConsolidationDraftJson,
  validateConsolidationDraft,
  verifyUserRetractGuard,
} from "./SilanMemoryGuard.ts";
import { SilanMemoryStore } from "./SilanMemoryStore.ts";

const environmentId = EnvironmentId.make("silan-consolidation-test");
const syntheticOwnerScope = SilanScopeId.make("owner");

const identity = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
  getEnvironmentId: Effect.succeed(environmentId),
});

const ownerSession: AuthenticatedSession = {
  sessionId: AuthSessionId.make("owner-consolidation"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};

const selection = {
  instanceId: ProviderInstanceId.make("silan-consolidation"),
  model: "test-consolidation-model",
};

const started: SilanModelStreamEvent = { type: "responseStarted", model: selection.model };

const textReply = (
  text: string,
  usage?: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly costUsd?: number;
  },
) =>
  Stream.fromIterable<SilanModelStreamEvent>([
    started,
    { type: "textDelta", text },
    {
      type: "completed",
      finishReason: "stop",
      ...(usage === undefined
        ? {}
        : {
            usage: {
              inputTokens: usage.inputTokens,
              outputTokens: usage.outputTokens,
              totalTokens: usage.inputTokens + usage.outputTokens,
              ...(usage.costUsd === undefined ? {} : { costUsd: usage.costUsd }),
            },
          }),
    },
  ]);

const toolReply = (
  toolName: string,
  args: SilanModelToolCall["arguments"],
  id = `${toolName}-call`,
) =>
  Stream.fromIterable<SilanModelStreamEvent>([
    started,
    { type: "toolCallCompleted", index: 0, toolCallId: id, toolName, arguments: args },
    { type: "completed", finishReason: "tool_calls" },
  ]);

const makeLayer = (
  stream: SilanModelBinding["stream"],
  consolidationSettings: Partial<SilanMemoryConsolidationSettings> = {},
) => {
  const modelLayer = Layer.succeed(SilanModelDriver, {
    binding: Effect.succeed({ selection, stream }),
  });
  const settingsLayer = Layer.mock(ServerSettings.ServerSettingsService)({
    getSettings: Effect.succeed({
      ...DEFAULT_SERVER_SETTINGS,
      silanMemoryConsolidation: {
        ...DEFAULT_SILAN_MEMORY_CONSOLIDATION_SETTINGS,
        ...consolidationSettings,
      },
    }),
  });
  return Silan.layerServices.pipe(
    Layer.provide(modelLayer),
    Layer.provide(settingsLayer),
    Layer.provide(Layer.merge(identity, NodeCrypto.layer)),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );
};

const registerOwner = Effect.fn("SilanConsolidationTest.registerOwner")(function* () {
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const issuedAt = yield* DateTime.now;
  yield* sessions.create({
    ...ownerSession,
    scopes: [...ownerSession.scopes],
    issuedAt,
    expiresAt: DateTime.add(issuedAt, { hours: 48 }),
    client: {
      label: null,
      ipAddress: null,
      userAgent: null,
      deviceType: "desktop",
      os: null,
      browser: null,
    },
  });
});

function makeSyntheticEntry(
  id: string,
  overrides: Partial<SilanMemoryEntry> = {},
): SilanMemoryEntry {
  const now = IsoDateTime.make("2026-12-02T00:00:00.000Z");
  return {
    id: SilanMemoryId.make(id),
    lineageId: SilanMemoryId.make(id),
    environmentId,
    ownerScope: syntheticOwnerScope,
    revision: SilanRevision.make(1),
    scope: { kind: "global" },
    conversationId: null,
    kind: "fact",
    origin: "silanInferred",
    author: { kind: "silan" },
    status: "active",
    sensitivity: "standard",
    confirmed: false,
    pinned: false,
    summary: `Summary for ${id}`,
    body: `Body for ${id}`,
    source: null,
    evidenceQuote: null,
    reference: null,
    validFrom: now,
    validUntil: null,
    expiresAt: null,
    supersededBy: null,
    conflictWithId: null,
    consolidationBatchId: null,
    hitCount: 0,
    lastUsedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

it("LLM draft validator rejects unknown ids, protected entries, disallowed delete ops, and cross-scope merges", () => {
  const spaceA = SilanSpaceId.make("space-a");
  const spaceB = SilanSpaceId.make("space-b");
  const entries = [
    makeSyntheticEntry("m-std-1", { body: "Deploy on Tuesdays" }),
    makeSyntheticEntry("m-std-2", { body: "Releases happen on Tuesday" }),
    makeSyntheticEntry("m-pinned", { pinned: true, body: "Always run migrations first" }),
    makeSyntheticEntry("m-sensitive", {
      sensitivity: "sensitive",
      inferenceCategory: "health",
      body: "Sensitive note",
    }),
    makeSyntheticEntry("m-commemorative", {
      kind: "commemorative",
      sensitivity: "commemorative",
      body: "First launch anniversary",
    }),
    makeSyntheticEntry("m-rule", {
      kind: "workingRule",
      origin: "userStated",
      ruleKey: "reply.length",
      ruleValue: "brief",
      body: "Keep replies brief",
    }),
    makeSyntheticEntry("m-space-a", { scope: { kind: "space", spaceId: spaceA }, body: "A fact" }),
    makeSyntheticEntry("m-space-b", { scope: { kind: "space", spaceId: spaceB }, body: "B fact" }),
  ];

  // Unknown ID rejected.
  const unknownResult = validateConsolidationDraft(
    {
      summary: "bad",
      operations: [{ op: "rewrite", memoryId: "m-does-not-exist", body: "Updated" }],
    },
    entries,
  );
  assert.isFalse(unknownResult.valid);
  if (!unknownResult.valid) {
    assert.isTrue(unknownResult.issues.some((issue) => issue.code === "unknownMemoryId"));
  }

  // Protected entries rejected (pinned, sensitive, commemorative, user-stated workingRule).
  for (const protectedId of ["m-pinned", "m-sensitive", "m-commemorative", "m-rule"]) {
    const res = validateConsolidationDraft(
      {
        summary: "touch protected",
        operations: [{ op: "proposeRetire", memoryId: protectedId, reason: "Outdated" }],
      },
      entries,
    );
    assert.isFalse(res.valid);
    if (!res.valid) {
      assert.isTrue(
        res.issues.some(
          (issue) => issue.code === "protectedMemory" && issue.memoryId === protectedId,
        ),
      );
    }
  }

  // Delete/retract ops are disallowed (never deletes, only proposes retire).
  const deleteResult = validateConsolidationDraft(
    {
      summary: "try delete",
      operations: [{ op: "delete", memoryId: "m-std-1" }],
    },
    entries,
  );
  assert.isFalse(deleteResult.valid);
  if (!deleteResult.valid) {
    assert.isTrue(deleteResult.issues.some((issue) => issue.code === "disallowedOp"));
  }

  // Cross-scope merge rejected.
  const crossScope = validateConsolidationDraft(
    {
      summary: "merge spaces",
      operations: [
        {
          op: "merge",
          sourceIds: ["m-space-a", "m-space-b"],
          keepId: "m-space-a",
          mergedBody: "Combined",
        },
      ],
    },
    entries,
  );
  assert.isFalse(crossScope.valid);
  if (!crossScope.valid) {
    assert.isTrue(crossScope.issues.some((issue) => issue.code === "crossScopeMerge"));
  }

  // Valid draft passes (including fenced JSON parsing).
  const parsed = parseConsolidationDraftJson(
    '```json\n{"summary":"Merge duplicates","operations":[{"op":"merge","sourceIds":["m-std-1","m-std-2"],"keepId":"m-std-1","mergedBody":"Deployments run on Tuesdays."}]}\n```',
  );
  assert.isTrue(parsed.ok);
  if (parsed.ok) {
    const valid = validateConsolidationDraft(parsed.value, entries);
    assert.isTrue(valid.valid);
    if (valid.valid) {
      assert.equal(valid.operations.length, 1);
      assert.equal(valid.operations[0]?.op, "merge");
    }
  }

  // Retract guard requires exact quote + retract intent.
  assert.isTrue(
    verifyUserRetractGuard({
      action: "retract",
      quote: "Please forget that I prefer vim",
      userEvidenceText: "Actually, Please forget that I prefer vim now.",
    }),
  );
  assert.isFalse(
    verifyUserRetractGuard({
      action: "retract",
      quote: "Summarize my notes",
      userEvidenceText: "Summarize my notes please.",
    }),
  );
});

it.effect(
  "deterministically syncs FTS5, dedupes normalized duplicates, routes conflicts to pending review, and supports atomic undo + undo conflict",
  () =>
    Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const memoryStore = yield* SilanMemoryStore;
      const consolidator = yield* SilanMemoryConsolidator;
      const sql = yield* SqlClient.SqlClient;
      yield* registerOwner();
      // Create a conversation so silan_scope_states exists for this owner.
      const initConv = yield* service.createConversation(ownerSession, {
        commandId: CommandId.make("init-conv"),
        conversationId: SilanConversationId.make("conv-det"),
      });
      const ownerRef = {
        environmentId: initConv.conversation.environmentId,
        ownerScope: initConv.conversation.ownerScope,
      };

      // Exact/normalized duplicates in global scope.
      const dupKeep = yield* memoryStore.record(ownerRef, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "userStated",
        author: { kind: "user", principalId: "owner" as never },
        body: "Use pnpm for workspace scripts.",
        confirmed: true,
        now: "2026-12-02T01:00:00.000Z",
      });
      const dupDrop = yield* memoryStore.record(ownerRef, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "silanInferred",
        author: { kind: "silan" },
        status: "paused",
        body: "  use   pnpm for workspace scripts  ",
        now: "2026-12-02T01:05:00.000Z",
      });

      // Conflicting key-value facts in global scope -> challenger goes to candidate review.
      const conflictAnchor = yield* memoryStore.record(ownerRef, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "userStated",
        author: { kind: "user", principalId: "owner" as never },
        body: "Default editor: Neovim",
        confirmed: true,
        now: "2026-12-02T01:10:00.000Z",
      });
      const conflictChallenger = yield* memoryStore.record(ownerRef, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "silanInferred",
        author: { kind: "silan" },
        status: "paused",
        body: "Default editor: Emacs",
        now: "2026-12-02T01:12:00.000Z",
      });

      // Reproduce pre-dedupe storage without invoking today's write-time conflict checks.
      yield* sql`UPDATE silan_memory_entries SET status = 'active' WHERE memory_id IN ${sql.in([dupDrop.id, conflictChallenger.id])}`;

      // Simulate missing FTS entry to verify zero-cost FTS sync repairs it.
      yield* sql`DELETE FROM silan_memory_entry_fts WHERE memory_id = ${dupKeep.id}`;
      assert.isFalse(yield* consolidator.hasFtsEntry(ownerRef, dupKeep.id));

      const result = yield* service.runMemoryConsolidation(ownerSession, {
        commandId: CommandId.make("run-det-1"),
        mode: "deterministic",
      });
      assert.equal(result.batch.status, "applied");
      assert.equal(result.batch.mode, "deterministic");
      assert.equal(result.batch.inputTokens, 0);
      assert.isTrue(yield* consolidator.hasFtsEntry(ownerRef, dupKeep.id));

      // Duplicate superseded; survivor remains active.
      const afterKeep = yield* memoryStore.get(ownerRef, dupKeep.id);
      const afterDrop = yield* memoryStore.get(ownerRef, dupDrop.id);
      assert.equal(afterKeep?.status, "active");
      assert.equal(afterDrop?.status, "superseded");
      assert.equal(afterDrop?.supersededBy, dupKeep.id);
      assert.isFalse(yield* consolidator.hasFtsEntry(ownerRef, dupDrop.id));

      // Conflict went to pending review (`candidate` + `conflictWithId`), never overwritten.
      const afterAnchor = yield* memoryStore.get(ownerRef, conflictAnchor.id);
      const afterChallenger = yield* memoryStore.get(ownerRef, conflictChallenger.id);
      assert.equal(afterAnchor?.status, "active");
      assert.equal(afterAnchor?.body, "Default editor: Neovim");
      assert.equal(afterChallenger?.status, "candidate");
      assert.equal(afterChallenger?.body, "Default editor: Emacs");
      assert.equal(afterChallenger?.conflictWithId, conflictAnchor.id);

      // Every deterministic status change leaves an auditable transition row (without polluting survivors).
      const transitionsAfter = yield* memoryStore.listTransitions(ownerRef);
      const dedupeTransition = transitionsAfter.find((t) => t.memoryId === dupDrop.id);
      assert.isDefined(dedupeTransition);
      assert.equal(dedupeTransition?.fromMemoryId, dupKeep.id);
      assert.equal(dedupeTransition?.fromSummary, dupDrop.summary);
      assert.equal(dedupeTransition?.userSaid, null);
      const conflictTransition = transitionsAfter.find((t) => t.memoryId === conflictChallenger.id);
      assert.isDefined(conflictTransition);
      assert.equal(conflictTransition?.fromMemoryId, conflictAnchor.id);
      assert.equal(conflictTransition?.userSaid, null);
      assert.isUndefined(transitionsAfter.find((t) => t.lineageId === dupKeep.lineageId));

      // Atomic undo restores both the deduped entry and the conflict candidate cleanly.
      const undone = yield* service.undoConsolidationBatch(ownerSession, {
        commandId: CommandId.make("undo-det-1"),
        batchId: result.batch.batchId,
      });
      assert.equal(undone.batch.status, "undone");
      assert.isNotNull(undone.batch.undoneAt);
      assert.equal((yield* memoryStore.get(ownerRef, dupDrop.id))?.status, "active");
      assert.equal((yield* memoryStore.get(ownerRef, dupDrop.id))?.supersededBy, null);
      assert.isTrue(yield* consolidator.hasFtsEntry(ownerRef, dupDrop.id));
      assert.equal((yield* memoryStore.get(ownerRef, conflictChallenger.id))?.status, "active");
      assert.equal((yield* memoryStore.get(ownerRef, conflictChallenger.id))?.conflictWithId, null);
      assert.equal((yield* memoryStore.listTransitions(ownerRef)).length, 0);

      // Re-run deterministic consolidation, then mutate one touched entry -> undo must fail with
      // typed undoConflict and leave the OTHER touched entry completely unchanged (no partial undo).
      const second = yield* service.runMemoryConsolidation(ownerSession, {
        commandId: CommandId.make("run-det-2"),
        mode: "deterministic",
      });
      const latestChallenger = yield* memoryStore.get(ownerRef, conflictChallenger.id);
      assert.equal(latestChallenger?.status, "candidate");
      yield* memoryStore.confirm(ownerRef, {
        memoryId: conflictChallenger.id,
        expectedRevision: latestChallenger!.revision,
      });

      const conflictUndo = yield* Effect.exit(
        service.undoConsolidationBatch(ownerSession, {
          commandId: CommandId.make("undo-det-conflict"),
          batchId: second.batch.batchId,
        }),
      );
      assert.isTrue(Exit.isFailure(conflictUndo));
      const err = Exit.findErrorOption(conflictUndo);
      assert.equal(err._tag, "Some");
      if (err._tag === "Some") {
        assert.equal(err.value._tag, "SilanMemoryConsolidationError");
        if (err.value._tag === "SilanMemoryConsolidationError") {
          assert.equal(err.value.reason, "undoConflict");
          assert.deepEqual(err.value.conflictingMemoryIds, [conflictChallenger.id]);
        }
      }
      // Verify zero partial rollback: dupDrop is still superseded and batch is still applied.
      assert.equal((yield* memoryStore.get(ownerRef, dupDrop.id))?.status, "superseded");
      const listed = yield* service.listConsolidationRuns(ownerSession, {});
      assert.equal(
        listed.batches.find((b) => b.batchId === second.batch.batchId)?.status,
        "applied",
      );
    }).pipe(Effect.provide(makeLayer(() => textReply("unused")))),
);

it.effect(
  "runs opt-in LLM consolidation reply-only (no tools), validates drafts, supports atomic undo, and enforces daily budget breaker",
  () => {
    const modelRequests: SilanModelRequest[] = [];
    let nextDraft = "";
    let nextUsage = { inputTokens: 600, outputTokens: 200, costUsd: 0.04 };

    const layer = makeLayer(
      (request) => {
        modelRequests.push(request);
        return textReply(nextDraft, nextUsage);
      },
      {
        llmEnabled: false,
        dailyMaxCalls: 3,
        dailyMaxTokens: 2_000,
        dailyMaxCostUsd: 0.06,
      },
    );

    return Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const memoryStore = yield* SilanMemoryStore;
      yield* registerOwner();
      const initConv = yield* service.createConversation(ownerSession, {
        commandId: CommandId.make("init-llm"),
        conversationId: SilanConversationId.make("conv-llm"),
      });
      const ownerRef = {
        environmentId: initConv.conversation.environmentId,
        ownerScope: initConv.conversation.ownerScope,
      };

      const m1 = yield* memoryStore.record(ownerRef, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "userStated",
        author: { kind: "user", principalId: "owner" as never },
        body: "Staging deploy requires QA sign-off.",
        confirmed: true,
      });
      const m2 = yield* memoryStore.record(ownerRef, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "silanInferred",
        author: { kind: "silan" },
        status: "active",
        body: "QA must sign off before deploying to staging.",
      });
      const m3 = yield* memoryStore.record(ownerRef, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "silanInferred",
        author: { kind: "silan" },
        status: "active",
        body: "Old Q1 sprint ended in March.",
      });
      const mPinned = yield* memoryStore.record(ownerRef, {
        scope: { kind: "global" },
        kind: "preference",
        origin: "userStated",
        author: { kind: "user", principalId: "owner" as never },
        body: "Never auto-push to main.",
        pinned: true,
        confirmed: true,
      });

      // 1. Draft touching a pinned entry must be rejected with zero mutations (still accounts tokens).
      nextDraft = JSON.stringify({
        summary: "bad draft",
        operations: [{ op: "proposeRetire", memoryId: mPinned.id, reason: "Try touching pinned" }],
      });
      nextUsage = { inputTokens: 300, outputTokens: 100, costUsd: 0.01 };
      const badExit = yield* Effect.exit(
        service.runMemoryConsolidation(ownerSession, {
          commandId: CommandId.make("llm-bad"),
          mode: "llm",
        }),
      );
      assert.isTrue(Exit.isFailure(badExit));
      const badErr = Exit.findErrorOption(badExit);
      assert.equal(badErr._tag, "Some");
      if (badErr._tag === "Some" && badErr.value._tag === "SilanMemoryConsolidationError") {
        assert.equal(badErr.value.reason, "invalidDraft");
      }
      // Verify request was reply-only (no tools passed).
      assert.equal(modelRequests.length, 1);
      assert.isUndefined(modelRequests[0]?.tools);
      assert.equal((yield* memoryStore.get(ownerRef, mPinned.id))?.status, "active");

      // 2. Valid LLM draft merges m1+m2 and proposes retiring m3 (never deletes!).
      nextDraft = JSON.stringify({
        summary: "Merged staging QA sign-off and proposed retiring Q1 note",
        operations: [
          {
            op: "merge",
            sourceIds: [m1.id, m2.id],
            keepId: m1.id,
            mergedBody: "Staging deploys require QA sign-off before release.",
            mergedSummary: "Staging deploys require QA sign-off",
          },
          {
            op: "proposeRetire",
            memoryId: m3.id,
            reason: "Q1 sprint already concluded.",
          },
        ],
      });
      nextUsage = { inputTokens: 700, outputTokens: 300, costUsd: 0.05 };

      const applied = yield* service.runMemoryConsolidation(ownerSession, {
        commandId: CommandId.make("llm-good"),
        mode: "llm",
      });
      assert.equal(applied.batch.status, "applied");
      assert.equal(applied.batch.mode, "llm");
      assert.equal(modelRequests.length, 2);
      assert.isUndefined(modelRequests[1]?.tools);
      assert.equal((yield* memoryStore.get(ownerRef, m1.id))?.status, "superseded");
      assert.equal((yield* memoryStore.get(ownerRef, m2.id))?.status, "superseded");
      const mergeOp = applied.batch.operations.find((op) => op.op === "merge");
      assert.isDefined(mergeOp);
      if (mergeOp && mergeOp.op === "merge") {
        const mergedEntry = yield* memoryStore.get(ownerRef, mergeOp.createdMemoryId);
        assert.equal(mergedEntry?.status, "active");
        assert.equal(mergedEntry?.body, "Staging deploys require QA sign-off before release.");
      }
      // m3 was NOT deleted or retracted—only proposed for review (`candidate`).
      const m3After = yield* memoryStore.get(ownerRef, m3.id);
      assert.equal(m3After?.status, "candidate");
      assert.equal(m3After?.body, "Old Q1 sprint ended in March.");

      // 3. Daily cost budget ($0.01 + $0.05 = $0.06 >= $0.06) now trips the hard breaker!
      assert.isTrue(applied.dailyUsage.budgetExceeded);
      const blockedExit = yield* Effect.exit(
        service.runMemoryConsolidation(ownerSession, {
          commandId: CommandId.make("llm-over-budget"),
          mode: "llm",
        }),
      );
      assert.isTrue(Exit.isFailure(blockedExit));
      const blockedErr = Exit.findErrorOption(blockedExit);
      assert.equal(blockedErr._tag, "Some");
      if (blockedErr._tag === "Some" && blockedErr.value._tag === "SilanMemoryConsolidationError") {
        assert.equal(blockedErr.value.reason, "budgetExceeded");
      }
      // Model was NOT called when over budget.
      assert.equal(modelRequests.length, 2);

      // 4. Undo the LLM batch atomically restores m1, m2, m3 and deletes the merged row.
      const undone = yield* service.undoConsolidationBatch(ownerSession, {
        commandId: CommandId.make("llm-undo"),
        batchId: applied.batch.batchId,
      });
      assert.equal(undone.batch.status, "undone");
      assert.equal((yield* memoryStore.get(ownerRef, m1.id))?.status, "active");
      assert.equal((yield* memoryStore.get(ownerRef, m2.id))?.status, "active");
      assert.equal((yield* memoryStore.get(ownerRef, m3.id))?.status, "active");
      if (mergeOp && mergeOp.op === "merge") {
        assert.isNull(yield* memoryStore.get(ownerRef, mergeOp.createdMemoryId));
      }

      // 5. Advancing TestClock by 24 hours resets the daily budget breaker.
      yield* TestClock.adjust("24 hours");
      nextDraft = JSON.stringify({ summary: "Nothing to change", operations: [] });
      nextUsage = { inputTokens: 200, outputTokens: 50, costUsd: 0.005 };
      const nextDay = yield* service.runMemoryConsolidation(ownerSession, {
        commandId: CommandId.make("llm-next-day"),
        mode: "llm",
      });
      assert.equal(nextDay.batch.status, "noop");
      assert.equal(modelRequests.length, 3);
      assert.isFalse(nextDay.dailyUsage.budgetExceeded);
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "triggers zero-cost idle consolidation after idle delay via SilanOutbox and yields while foreground is busy",
  () => {
    const modelCalls: SilanModelRequest[] = [];
    let holdSecondForeground = false;
    let foregroundStarted: Deferred.Deferred<void> | undefined;
    let releaseForeground: Deferred.Deferred<void> | undefined;

    const layer = makeLayer((request) => {
      modelCalls.push(request);
      if (holdSecondForeground && foregroundStarted && releaseForeground) {
        const startedLatch = foregroundStarted;
        const releaseLatch = releaseForeground;
        return Stream.unwrap(
          Effect.gen(function* () {
            yield* Deferred.succeed(startedLatch, undefined);
            yield* Deferred.await(releaseLatch);
            return textReply("Second reply done.");
          }),
        );
      }
      return textReply("First reply done.");
    });

    return Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const memoryStore = yield* SilanMemoryStore;
      yield* registerOwner();

      const conv1 = SilanConversationId.make("conv-idle-1");
      const conv2 = SilanConversationId.make("conv-idle-2");
      const created1 = yield* service.createConversation(ownerSession, {
        commandId: CommandId.make("create-idle-1"),
        conversationId: conv1,
      });
      const ownerRef = {
        environmentId: created1.conversation.environmentId,
        ownerScope: created1.conversation.ownerScope,
      };
      yield* service.createConversation(ownerSession, {
        commandId: CommandId.make("create-idle-2"),
        conversationId: conv2,
      });

      // Seed exact duplicates so idle deterministic pass has visible work to do.
      const keep = yield* memoryStore.record(ownerRef, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "userStated",
        author: { kind: "user", principalId: "owner" as never },
        body: "API rate limit is 60 req/min.",
        confirmed: true,
      });
      const dup = yield* memoryStore.record(ownerRef, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "silanInferred",
        author: { kind: "silan" },
        status: "paused",
        body: "api rate limit is 60 req/min",
      });

      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE silan_memory_entries SET status = 'active' WHERE memory_id = ${dup.id}`;

      // Run 1 finishes -> enqueues memory-consolidate:conv-idle-1 on summary channel.
      yield* service.appendUserMessage(ownerSession, {
        commandId: CommandId.make("msg-idle-1"),
        conversationId: conv1,
        expectedRevision: SilanRevision.make(1),
        content: "Hello there",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      assert.equal(modelCalls.length, 1);

      // Immediately after run (0 min elapsed): summary drains without running consolidation yet.
      yield* runtime.drain("summary");
      assert.equal((yield* memoryStore.get(ownerRef, dup.id))?.status, "active");

      // Advance TestClock past the 10-minute idle threshold, but make foreground BUSY on conv2!
      yield* TestClock.adjust("11 minutes");
      foregroundStarted = yield* Deferred.make<void>();
      releaseForeground = yield* Deferred.make<void>();
      holdSecondForeground = true;

      yield* service.appendUserMessage(ownerSession, {
        commandId: CommandId.make("msg-idle-2"),
        conversationId: conv2,
        expectedRevision: SilanRevision.make(1),
        content: "Busy foreground work",
        runRequest: { materials: [] },
      });
      const fgFiber = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
      yield* Deferred.await(foregroundStarted);

      // While foreground is executing, summary MUST yield and NOT run consolidation!
      assert.isFalse(yield* runtime.executeOne("summary"));
      assert.equal((yield* memoryStore.get(ownerRef, dup.id))?.status, "active");

      // Release foreground so it finishes cleanly.
      yield* Deferred.succeed(releaseForeground, undefined);
      yield* Fiber.join(fgFiber);
      assert.equal(modelCalls.length, 2);

      // Now foreground is idle and conv1 has been idle >= 10 minutes -> summary runs deterministic
      // consolidation with ZERO additional LLM calls (default llmEnabled: false)!
      yield* runtime.drain("summary");
      assert.equal((yield* memoryStore.get(ownerRef, keep.id))?.status, "active");
      assert.equal((yield* memoryStore.get(ownerRef, dup.id))?.status, "superseded");
      assert.equal(modelCalls.length, 2);

      const runs = yield* service.listConsolidationRuns(ownerSession, {});
      const idleBatch = runs.batches.find(
        (batch) => batch.trigger === "idle" && batch.mode === "deterministic",
      );
      assert.isDefined(idleBatch);
      assert.equal(idleBatch?.status, "applied");
      const idleTransitions = yield* memoryStore.listTransitions(ownerRef);
      const idleDupTransition = idleTransitions.find((t) => t.memoryId === dup.id);
      assert.isDefined(idleDupTransition);
      assert.equal(idleDupTransition?.fromMemoryId, keep.id);
      assert.equal(idleDupTransition?.fromSummary, dup.summary);
      assert.equal(idleDupTransition?.userSaid, null);
    }).pipe(Effect.scoped, Effect.provide(layer));
  },
);

it.effect(
  "anti-accidental-delete restores memories removed without explicit user forget intent and emits memoryRestored, while leaving explicit user forget unaffected",
  () => {
    let step = 0;
    let targetForUnauthorizedRetract = SilanMemoryId.make("placeholder-1");
    let targetForUnauthorizedDelete = SilanMemoryId.make("placeholder-del");
    let targetForAuthorizedRetract = SilanMemoryId.make("placeholder-2");
    let targetForExplicitClientForget = SilanMemoryId.make("placeholder-3");
    let tamperDuringRun: (() => Effect.Effect<void>) | undefined;

    const layer = makeLayer(() => {
      step += 1;
      if (step === 1) {
        // Run 1: user only asked to summarize (NO retract intent). Simulate an unauthorized
        // retract + delete happening mid-run without explicit user forget intent.
        return Stream.unwrap(
          Effect.gen(function* () {
            if (tamperDuringRun) yield* tamperDuringRun();
            return textReply("Here is your summary.");
          }),
        );
      }
      if (step === 2) {
        // Run 2: user explicitly says "Please forget that I like dark roast coffee."
        return toolReply(
          "saveMemory",
          {
            action: "retract",
            memoryId: targetForAuthorizedRetract,
            expectedRevision: 1,
            quote: "Please forget that I like dark roast coffee.",
          },
          "retract-explicit",
        );
      }
      return textReply("Done, I have forgotten that.");
    });

    return Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const memoryStore = yield* SilanMemoryStore;
      yield* registerOwner();

      const convId = SilanConversationId.make("conv-antidelete");
      const created = yield* service.createConversation(ownerSession, {
        commandId: CommandId.make("create-antidelete"),
        conversationId: convId,
      });
      const ownerRef = {
        environmentId: created.conversation.environmentId,
        ownerScope: created.conversation.ownerScope,
      };

      const protectedFromRetract = yield* memoryStore.record(ownerRef, {
        scope: { kind: "global" },
        kind: "preference",
        origin: "userStated",
        author: { kind: "user", principalId: "owner" as never },
        body: "Always write concise commit messages.",
        confirmed: true,
      });
      targetForUnauthorizedRetract = protectedFromRetract.id;

      const protectedFromDelete = yield* memoryStore.record(ownerRef, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "userStated",
        author: { kind: "user", principalId: "owner" as never },
        body: "Production database uses PostgreSQL 16.",
        confirmed: true,
      });
      targetForUnauthorizedDelete = protectedFromDelete.id;

      const explicitlyRetracted = yield* memoryStore.record(ownerRef, {
        scope: { kind: "global" },
        kind: "preference",
        origin: "userStated",
        author: { kind: "user", principalId: "owner" as never },
        body: "I like dark roast coffee.",
        confirmed: true,
      });
      targetForAuthorizedRetract = explicitlyRetracted.id;

      yield* service.appendUserMessage(ownerSession, {
        commandId: CommandId.make("seed-msg"),
        conversationId: convId,
        expectedRevision: SilanRevision.make(1),
        content: "Summarize my day",
        runRequest: { materials: [] },
      });

      // Also create a memory that the user explicitly forgets via client RPC during Run 1.
      const recordedClientMem = yield* service.mutateMemoryEntry(ownerSession, {
        commandId: CommandId.make("record-client-mem"),
        change: {
          action: "record",
          scope: { kind: "conversation", conversationId: convId },
          kind: "fact",
          body: "Temporary scratch reminder",
        },
      });
      targetForExplicitClientForget = recordedClientMem.entry!.id;

      // Subscribe to Silan stream events (includeMemory: true) to verify memoryRestored events.
      const eventQueue = yield* Queue.unbounded<SilanStreamEvent>();
      const subStream = service.subscribe(ownerSession, { includeMemory: true });
      const subFiber = yield* Stream.runForEach(subStream, (event) =>
        Queue.offer(eventQueue, event),
      ).pipe(Effect.forkScoped);
      const initialEvent = yield* Queue.take(eventQueue);
      assert.equal(initialEvent.type, "snapshot");

      let tampered = false;
      tamperDuringRun = () =>
        Effect.gen(function* () {
          tampered = true;
          // Unauthorized retract & unauthorized direct delete during run:
          yield* memoryStore.retract(ownerRef, {
            memoryId: targetForUnauthorizedRetract,
            expectedRevision: protectedFromRetract.revision,
          });
          yield* memoryStore.forget(ownerRef, {
            memoryId: targetForUnauthorizedDelete,
            expectedRevision: protectedFromDelete.revision,
          });
          // Explicit user forget via client RPC during the same run MUST stay deleted:
          yield* service.mutateMemoryEntry(ownerSession, {
            commandId: CommandId.make("client-forget-during-run"),
            change: {
              action: "forget",
              memoryId: targetForExplicitClientForget,
              expectedRevision: recordedClientMem.entry!.revision,
            },
          });
        }).pipe(Effect.orDie);

      // Run 1 executes and settles -> host restores both unauthorized removals, leaves client forget deleted.
      yield* runtime.drain("foreground");
      assert.isTrue(tampered);

      const restoredRetract = yield* memoryStore.get(ownerRef, targetForUnauthorizedRetract);
      assert.equal(restoredRetract?.status, "active");
      assert.equal(restoredRetract?.body, "Always write concise commit messages.");
      assert.isAbove(restoredRetract!.revision, protectedFromRetract.revision);

      const restoredDelete = yield* memoryStore.get(ownerRef, targetForUnauthorizedDelete);
      assert.equal(restoredDelete?.status, "active");
      assert.equal(restoredDelete?.body, "Production database uses PostgreSQL 16.");

      // Explicit client forget remained deleted!
      assert.isNull(yield* memoryStore.get(ownerRef, targetForExplicitClientForget));

      // Verify typed `memoryRestored` stream events were emitted for both restored memories.
      const restoredEvents: Array<Extract<SilanStreamEvent, { type: "memoryRestored" }>> = [];
      while (restoredEvents.length < 2) {
        const nextEv = yield* Queue.take(eventQueue);
        if (nextEv.type === "memoryRestored") {
          restoredEvents.push(nextEv);
        }
      }
      assert.deepEqual(
        restoredEvents
          .map((e) => [e.restoration.memoryId, e.restoration.attemptedAction])
          .toSorted(),
        [
          [targetForUnauthorizedDelete, "delete"],
          [targetForUnauthorizedRetract, "retract"],
        ].toSorted(),
      );

      // Verify restoration records are listed by silan.listConsolidationRuns and can be acknowledged.
      const listed = yield* service.listConsolidationRuns(ownerSession, {
        includeRestorations: true,
      });
      assert.equal(listed.restorations.length, 2);
      const firstRestoration = listed.restorations[0]!;
      assert.isNull(firstRestoration.acknowledgedAt);

      const acked = yield* service.acknowledgeMemoryRestoration(ownerSession, {
        restorationId: firstRestoration.restorationId,
      });
      assert.equal(acked.acknowledged, true);
      assert.isNotNull(acked.restoration?.acknowledgedAt);

      // Idempotent repeat call keeps the same acknowledged timestamp.
      const ackedAgain = yield* service.acknowledgeMemoryRestoration(ownerSession, {
        restorationId: firstRestoration.restorationId,
      });
      assert.equal(ackedAgain.acknowledged, true);
      assert.equal(ackedAgain.restoration?.acknowledgedAt, acked.restoration?.acknowledgedAt);

      // Unknown restoration id returns acknowledged: false.
      const missingAck = yield* service.acknowledgeMemoryRestoration(ownerSession, {
        restorationId: SilanMemoryRestorationId.make("missing-restoration"),
      });
      assert.deepEqual(missingAck, { acknowledged: false, restoration: null });

      // Run 2: explicit user forget in conversation IS respected and NOT restored!
      const convAfterRun1 = yield* service.getConversation(ownerSession, {
        conversationId: convId,
      });
      yield* service.appendUserMessage(ownerSession, {
        commandId: CommandId.make("explicit-forget-msg"),
        conversationId: convId,
        expectedRevision: convAfterRun1.conversation.revision,
        content: "Please forget that I like dark roast coffee.",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      const retractedAfterExplicit = yield* memoryStore.get(ownerRef, targetForAuthorizedRetract);
      assert.equal(retractedAfterExplicit?.status, "retracted");
      const listedAfterRun2 = yield* service.listConsolidationRuns(ownerSession, {
        includeRestorations: true,
      });
      assert.equal(listedAfterRun2.restorations.length, 2);

      yield* Fiber.interrupt(subFiber);
    }).pipe(Effect.scoped, Effect.provide(layer));
  },
);

it.effect(
  "anti-delete guard does O(rows changed by this run) work and never reads untouched memories row-by-row",
  () => {
    const recordedSql: string[] = [];
    const recording = { active: false };
    const tracedSqliteLayer = Layer.effect(
      SqlClient.SqlClient,
      Effect.gen(function* () {
        const inner = yield* SqlClient.SqlClient;
        return new Proxy(inner, {
          apply(target, thisArg, argArray) {
            if (recording.active && Array.isArray(argArray[0])) {
              recordedSql.push(
                (argArray[0] as ReadonlyArray<string>).join("?").replace(/\s+/g, " ").trim(),
              );
            }
            return Reflect.apply(target, thisArg, argArray);
          },
        });
      }),
    ).pipe(Layer.provide(SqlitePersistence.layerMemory));

    const modelLayer = Layer.succeed(SilanModelDriver, {
      binding: Effect.succeed({ selection, stream: () => textReply("ok") }),
    });
    const settingsLayer = Layer.mock(ServerSettings.ServerSettingsService)({
      getSettings: Effect.succeed({
        ...DEFAULT_SERVER_SETTINGS,
        silanMemoryConsolidation: DEFAULT_SILAN_MEMORY_CONSOLIDATION_SETTINGS,
      }),
    });
    const layer = Silan.layerServices.pipe(
      Layer.provide(modelLayer),
      Layer.provide(settingsLayer),
      Layer.provide(Layer.merge(identity, NodeCrypto.layer)),
      Layer.provideMerge(tracedSqliteLayer),
    );

    return Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const memoryStore = yield* SilanMemoryStore;
      const consolidator = yield* SilanMemoryConsolidator;
      const sql = yield* SqlClient.SqlClient;
      yield* registerOwner();

      const convId = SilanConversationId.make("conv-o-changed");
      const created = yield* service.createConversation(ownerSession, {
        commandId: CommandId.make("create-o-changed"),
        conversationId: convId,
      });
      const owner = {
        environmentId: created.conversation.environmentId,
        ownerScope: created.conversation.ownerScope,
        principalId: created.conversation.createdByPrincipalId,
      };

      // Verify SQLite query plans use the Migration 130 partial indexes for post-run window queries.
      const entryPlan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT memory_id
        FROM silan_memory_entries
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND status IN ('retracted', 'superseded')
          AND updated_at >= '2026-12-02T00:00:00.000Z'
      `;
      assert.isTrue(
        entryPlan.some((row) => row.detail.includes("silan_memory_entries_retracted_updated_idx")),
        `Expected partial index in query plan, got: ${entryPlan.map((r) => r.detail).join(" | ")}`,
      );
      const supPlan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT rule_key
        FROM silan_memory_suppressions
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND mode = 'block'
          AND updated_at >= '2026-12-02T00:00:00.000Z'
      `;
      assert.isTrue(
        supPlan.some((row) => row.detail.includes("silan_memory_suppressions_block_updated_idx")),
        `Expected suppression index in query plan, got: ${supPlan.map((r) => r.detail).join(" | ")}`,
      );

      const seedUntouched = (startIndex: number, count: number) =>
        Effect.forEach(
          Array.from({ length: count }, (_, idx) => startIndex + idx),
          (index) =>
            memoryStore.record(owner, {
              scope: { kind: "global" },
              kind: "fact",
              origin: "userStated",
              author: { kind: "user", principalId: owner.principalId },
              status: index % 5 === 0 ? "paused" : index % 7 === 0 ? "candidate" : "active",
              body: `Untouched background memory #${index}`,
              confirmed: index % 7 !== 0,
            }),
        );

      yield* seedUntouched(0, 30);
      const target1 = yield* memoryStore.record(owner, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "userStated",
        author: { kind: "user", principalId: owner.principalId },
        body: "Target memory one for O(changed) anti-delete check.",
        confirmed: true,
      });

      // 1. Clean run with 31 memories: 0 queries on begin, 1 indexed window query on reconcile.
      recordedSql.length = 0;
      recording.active = true;
      const cleanGuard = yield* consolidator.beginRunMemoryGuard(owner);
      assert.equal(recordedSql.length, 0);
      const cleanRestorations = yield* consolidator.reconcilePostRun(owner, {
        runId: SilanRunId.make("run-clean-o1"),
        conversationId: convId,
        guard: cleanGuard,
        authorizedRetractIds: new Set(),
      });
      cleanGuard.release();
      recording.active = false;
      assert.equal(cleanRestorations.length, 0);
      assert.equal(recordedSql.length, 1);

      // 2. Single unauthorized retract among 31 memories: only that 1 ID is captured & reconciled.
      recordedSql.length = 0;
      recording.active = true;
      const guard30 = yield* consolidator.beginRunMemoryGuard(owner);
      assert.equal(recordedSql.length, 0);
      recording.active = false;
      yield* memoryStore.retract(owner, {
        memoryId: target1.id,
        expectedRevision: target1.revision,
      });
      assert.deepEqual([...guard30.capturedBeforeRows.keys()], [target1.id]);

      recording.active = true;
      const restored30 = yield* consolidator.reconcilePostRun(owner, {
        runId: SilanRunId.make("run-tamper-30"),
        conversationId: convId,
        guard: guard30,
        authorizedRetractIds: new Set(),
      });
      guard30.release();
      recording.active = false;
      const queriesAt30 = recordedSql.length;
      assert.equal(restored30.length, 1);
      assert.equal(restored30[0]?.memoryId, target1.id);
      assert.isFalse(
        recordedSql.some((stmt) => stmt.includes("status IN ('active', 'paused', 'candidate')")),
      );

      // 3. Grow untouched memories to 70+ and repeat: query count is identical (O(1) in untouched N).
      yield* seedUntouched(30, 40);
      const target2 = yield* memoryStore.record(owner, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "userStated",
        author: { kind: "user", principalId: owner.principalId },
        body: "Target memory two for O(changed) anti-delete check.",
        confirmed: true,
      });

      recordedSql.length = 0;
      recording.active = true;
      const guard70 = yield* consolidator.beginRunMemoryGuard(owner);
      assert.equal(recordedSql.length, 0);
      recording.active = false;
      yield* memoryStore.retract(owner, {
        memoryId: target2.id,
        expectedRevision: target2.revision,
      });
      assert.deepEqual([...guard70.capturedBeforeRows.keys()], [target2.id]);

      recording.active = true;
      const restored70 = yield* consolidator.reconcilePostRun(owner, {
        runId: SilanRunId.make("run-tamper-70"),
        conversationId: convId,
        guard: guard70,
        authorizedRetractIds: new Set(),
      });
      guard70.release();
      recording.active = false;
      assert.equal(restored70.length, 1);
      assert.equal(restored70[0]?.memoryId, target2.id);
      assert.equal(recordedSql.length, queriesAt30);
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "isolates concurrent run guards by runId and propagates authorized retractions without resurrecting intentional deletions",
  () =>
    Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const consolidator = yield* SilanMemoryConsolidator;
      const memoryStore = yield* SilanMemoryStore;
      const convA = SilanConversationId.make("conv-concurrent-a");
      const convB = SilanConversationId.make("conv-concurrent-b");
      const created = yield* service.createConversation(ownerSession, {
        commandId: CommandId.make("create-concurrent-a"),
        conversationId: convA,
      });
      const owner = {
        environmentId: created.conversation.environmentId,
        ownerScope: created.conversation.ownerScope,
        principalId: created.conversation.createdByPrincipalId,
      };
      const memA = yield* memoryStore.record(owner, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "userStated",
        author: { kind: "user", principalId: owner.principalId },
        body: "Authorized deletion in Run A while Run B is concurrent.",
        confirmed: true,
      });
      const memB = yield* memoryStore.record(owner, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "userStated",
        author: { kind: "user", principalId: owner.principalId },
        body: "Authorized deletion via Run C reconcile while Run D is concurrent.",
        confirmed: true,
      });
      const memSilent = yield* memoryStore.record(owner, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "userStated",
        author: { kind: "user", principalId: owner.principalId },
        body: "Unauthorized silent deletion during concurrent runs.",
        confirmed: true,
      });

      // Scenario 1: Run A authorizes retraction of memA, Run B finishes FIRST with empty authorizedRetractIds.
      const runAId = SilanRunId.make("run-concurrent-a");
      const runBId = SilanRunId.make("run-concurrent-b");
      const guardA = yield* consolidator.beginRunMemoryGuard(owner, runAId);
      const guardB = yield* consolidator.beginRunMemoryGuard(owner, runBId);

      guardA.authorizeRetraction(memA.id);
      yield* memoryStore.retract(owner, {
        memoryId: memA.id,
        expectedRevision: memA.revision,
      });

      const restoredByB = yield* consolidator.reconcilePostRun(owner, {
        runId: runBId,
        conversationId: convB,
        guard: guardB,
        authorizedRetractIds: new Set(),
      });
      guardB.release();
      assert.equal(restoredByB.length, 0);

      const restoredByA = yield* consolidator.reconcilePostRun(owner, {
        runId: runAId,
        conversationId: convA,
        guard: guardA,
        authorizedRetractIds: new Set([memA.id]),
      });
      guardA.release();
      assert.equal(restoredByA.length, 0);
      assert.equal((yield* memoryStore.get(owner, memA.id))?.status, "retracted");

      // Scenario 2: Run C finishes FIRST passing authorizedRetractIds, Run D finishes SECOND with empty set.
      const runCId = SilanRunId.make("run-concurrent-c");
      const runDId = SilanRunId.make("run-concurrent-d");
      const guardC = yield* consolidator.beginRunMemoryGuard(owner, runCId);
      const guardD = yield* consolidator.beginRunMemoryGuard(owner, runDId);

      yield* memoryStore.retract(owner, {
        memoryId: memB.id,
        expectedRevision: memB.revision,
      });
      const restoredByC = yield* consolidator.reconcilePostRun(owner, {
        runId: runCId,
        conversationId: convA,
        guard: guardC,
        authorizedRetractIds: new Set([memB.id]),
      });
      guardC.release();
      assert.equal(restoredByC.length, 0);

      const restoredByD = yield* consolidator.reconcilePostRun(owner, {
        runId: runDId,
        conversationId: convB,
        guard: guardD,
        authorizedRetractIds: new Set(),
      });
      guardD.release();
      assert.equal(restoredByD.length, 0);
      assert.equal((yield* memoryStore.get(owner, memB.id))?.status, "retracted");

      // Scenario 3: Unauthorized silent retraction during concurrent runs is still caught and restored.
      const runEId = SilanRunId.make("run-concurrent-e");
      const runFId = SilanRunId.make("run-concurrent-f");
      const guardE = yield* consolidator.beginRunMemoryGuard(owner, runEId);
      const guardF = yield* consolidator.beginRunMemoryGuard(owner, runFId);

      yield* memoryStore.retract(owner, {
        memoryId: memSilent.id,
        expectedRevision: memSilent.revision,
      });
      const restoredByE = yield* consolidator.reconcilePostRun(owner, {
        runId: runEId,
        conversationId: convA,
        guard: guardE,
        authorizedRetractIds: new Set(),
      });
      guardE.release();
      const restoredByF = yield* consolidator.reconcilePostRun(owner, {
        runId: runFId,
        conversationId: convB,
        guard: guardF,
        authorizedRetractIds: new Set(),
      });
      guardF.release();
      assert.equal(restoredByE.length, 1);
      assert.equal(restoredByE[0]?.memoryId, memSilent.id);
      assert.equal(restoredByF.length, 0);
      assert.equal((yield* memoryStore.get(owner, memSilent.id))?.status, "active");
    }).pipe(Effect.provide(makeLayer(() => textReply('{"summary":"","operations":[]}')))),
);

it.effect(
  "only sends minimal reasoningEffort during LLM consolidation for gpt-5 family models",
  () =>
    Effect.gen(function* () {
      const seenByModel = new Map<string, SilanModelRequest["reasoningEffort"]>();
      const runWithModel = (model: string) =>
        Effect.gen(function* () {
          yield* registerOwner();
          const service = yield* SilanService.SilanService;
          const consolidator = yield* SilanMemoryConsolidator;
          const memoryStore = yield* SilanMemoryStore;
          const created = yield* service.createConversation(ownerSession, {
            commandId: CommandId.make(`create-consol-model-${model}`),
          });
          const owner = {
            environmentId: created.conversation.environmentId,
            ownerScope: created.conversation.ownerScope,
            principalId: created.conversation.createdByPrincipalId,
          };
          for (let i = 0; i < 2; i += 1) {
            yield* memoryStore.record(owner, {
              scope: { kind: "global" },
              kind: "fact",
              origin: "userStated",
              author: { kind: "user", principalId: owner.principalId },
              body: `Consolidation model check ${model} #${i}`,
              confirmed: true,
            });
          }
          yield* consolidator.runLlmConsolidation(owner, { trigger: "manual" });
        }).pipe(
          Effect.provide(
            Silan.layerServices.pipe(
              Layer.provide(
                Layer.succeed(SilanModelDriver, {
                  binding: Effect.succeed({
                    selection: { ...selection, model },
                    stream: (request: SilanModelRequest) => {
                      seenByModel.set(model, request.reasoningEffort);
                      return textReply('{"summary":"","operations":[]}');
                    },
                  }),
                }),
              ),
              Layer.provide(
                Layer.mock(ServerSettings.ServerSettingsService)({
                  getSettings: Effect.succeed({
                    ...DEFAULT_SERVER_SETTINGS,
                    silanMemoryConsolidation: {
                      ...DEFAULT_SILAN_MEMORY_CONSOLIDATION_SETTINGS,
                      llmEnabled: true,
                      dailyMaxCalls: 5,
                    },
                  }),
                }),
              ),
              Layer.provide(Layer.merge(identity, NodeCrypto.layer)),
              Layer.provideMerge(SqlitePersistence.layerMemory),
            ),
          ),
        );

      yield* runWithModel("gpt-5");
      yield* runWithModel("gpt-5.4");
      yield* runWithModel("gpt-4.1");
      yield* runWithModel("deepseek-chat");

      assert.equal(seenByModel.get("gpt-5"), "minimal");
      assert.equal(seenByModel.get("gpt-5.4"), "low");
      assert.isUndefined(seenByModel.get("gpt-4.1"));
      assert.isUndefined(seenByModel.get("deepseek-chat"));
    }),
);

it.effect(
  "folds exact-duplicate stated and claimed entries instead of reporting nothing to adjust",
  () =>
    Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const memoryStore = yield* SilanMemoryStore;
      const sql = yield* SqlClient.SqlClient;
      yield* registerOwner();
      const initConv = yield* service.createConversation(ownerSession, {
        commandId: CommandId.make("init-conv-exact-dupes"),
        conversationId: SilanConversationId.make("conv-exact-dupes"),
      });
      const ownerRef = {
        environmentId: initConv.conversation.environmentId,
        ownerScope: initConv.conversation.ownerScope,
      };
      const user = { kind: "user" as const, principalId: "owner" as never };
      const statedBody = "Keep replies brief";
      const claimedBody = "Team standup is at 10:00 every weekday";
      // Stated working rules are protected (userStatedWorkingRule); the claimed pair is
      // user-confirmed and pinned below.
      const statedKeep = yield* memoryStore.record(ownerRef, {
        scope: { kind: "global" },
        kind: "workingRule",
        origin: "userStated",
        author: user,
        ruleKey: "reply.length",
        ruleValue: "brief",
        body: statedBody,
        confirmed: true,
        now: "2026-12-03T01:00:00.000Z",
      });
      const statedDup = yield* memoryStore.record(ownerRef, {
        scope: { kind: "global" },
        kind: "workingRule",
        origin: "userStated",
        author: user,
        ruleKey: "reply.length",
        ruleValue: "brief",
        status: "paused",
        body: `${statedBody} (again)`,
        confirmed: true,
        now: "2026-12-03T01:05:00.000Z",
      });
      const claimedKeep = yield* memoryStore.record(ownerRef, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "silanInferred",
        author: { kind: "silan" },
        body: claimedBody,
        confirmed: true,
        now: "2026-12-03T01:10:00.000Z",
      });
      const claimedDup = yield* memoryStore.record(ownerRef, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "silanInferred",
        author: { kind: "silan" },
        status: "paused",
        body: `${claimedBody} (again)`,
        confirmed: true,
        now: "2026-12-03T01:15:00.000Z",
      });
      // Reproduce legacy storage: two active exact duplicates per pair.
      yield* sql`
        UPDATE silan_memory_entries
        SET status = 'active', superseded_by = NULL, valid_until = NULL
        WHERE memory_id IN ${sql.in([statedKeep.id, statedDup.id, claimedKeep.id, claimedDup.id])}
      `;
      yield* sql`UPDATE silan_memory_entries SET body = ${statedBody}, summary = ${statedBody} WHERE memory_id = ${statedDup.id}`;
      yield* sql`UPDATE silan_memory_entries SET body = ${claimedBody}, summary = ${claimedBody} WHERE memory_id = ${claimedDup.id}`;
      yield* sql`UPDATE silan_memory_entries SET pinned = 1, confirmed = 1, tier = 'claimed' WHERE memory_id IN ${sql.in([claimedKeep.id, claimedDup.id])}`;
      for (const pair of [
        [statedKeep, statedDup, "stated"],
        [claimedKeep, claimedDup, "claimed"],
      ] as const) {
        for (const entry of pair.slice(0, 2) as ReadonlyArray<SilanMemoryEntry>) {
          const loaded = yield* memoryStore.get(ownerRef, entry.id);
          assert.equal(loaded?.status, "active");
          assert.equal(loaded?.tier, pair[2]);
        }
      }

      const result = yield* service.runMemoryConsolidation(ownerSession, {
        commandId: CommandId.make("run-exact-dupes"),
        mode: "deterministic",
      });
      assert.equal(result.batch.status, "applied");
      const deduped = result.batch.operations.flatMap((op) =>
        op.op === "dedupe" ? op.supersededIds : [],
      );
      assert.sameMembers(deduped, [statedDup.id, claimedDup.id]);
      assert.include(result.batch.summary, "deduped 2");

      for (const [keep, dup, tier] of [
        [statedKeep, statedDup, "stated"],
        [claimedKeep, claimedDup, "claimed"],
      ] as const) {
        const afterKeep = yield* memoryStore.get(ownerRef, keep.id);
        const afterDup = yield* memoryStore.get(ownerRef, dup.id);
        assert.equal(afterKeep?.status, "active");
        assert.equal(afterKeep?.tier, tier);
        assert.equal(afterDup?.status, "superseded");
        assert.equal(afterDup?.supersededBy, keep.id);
        // The M141 tier guard forbids downgrades; the duplicate keeps its tier.
        assert.equal(afterDup?.tier, tier);
      }
      assert.isTrue((yield* memoryStore.get(ownerRef, claimedKeep.id))?.pinned);
      const transitions = yield* memoryStore.listTransitions(ownerRef);
      for (const [keep, dup] of [
        [statedKeep, statedDup],
        [claimedKeep, claimedDup],
      ] as const) {
        assert.isTrue(transitions.some((t) => t.memoryId === dup.id && t.fromMemoryId === keep.id));
      }

      // A second pass has nothing left to fold.
      const again = yield* service.runMemoryConsolidation(ownerSession, {
        commandId: CommandId.make("run-exact-dupes-again"),
        mode: "deterministic",
      });
      assert.equal(again.batch.operations.filter((op) => op.op === "dedupe").length, 0);
    }).pipe(Effect.provide(makeLayer(() => textReply("unused")))),
);
