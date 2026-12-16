import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  IsoDateTime,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { SilanConversationId, SilanMemoryId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import {
  type SilanModelRequest,
  type SilanModelStreamEvent,
  type SilanModelToolCall,
} from "@t3tools/contracts/silan/protocol";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { estimateSilanInput } from "../context/SilanContext.ts";
import * as Silan from "../layer.ts";
import { SilanMemoryStore } from "../memory/SilanMemoryStore.ts";
import { SilanMemoryTemporal } from "../memory/SilanMemoryTemporal.ts";
import { SilanModelDriver, type SilanModelBinding } from "../model/SilanModelDriver.ts";
import { SilanRuntime } from "./SilanRuntime.ts";
import * as SilanService from "./SilanService.ts";
import { SILAN_TOOLS, selectSilanTools } from "./SilanTools.ts";

const environmentId = EnvironmentId.make("silan-disclosure-test");
const identity = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
  getEnvironmentId: Effect.succeed(environmentId),
});
const owner: AuthenticatedSession = {
  sessionId: AuthSessionId.make("owner-disclosure"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};
const selection = {
  instanceId: ProviderInstanceId.make("silan-disclosure"),
  model: "test-model",
};
const started: SilanModelStreamEvent = { type: "responseStarted", model: selection.model };
const completed: SilanModelStreamEvent = { type: "completed", finishReason: "stop" };
const reply = (text: string) =>
  Stream.fromIterable<SilanModelStreamEvent>([started, { type: "textDelta", text }, completed]);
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

const makeTestLayer = (stream: SilanModelBinding["stream"], contextWindowTokens?: number) => {
  const modelLayer = Layer.succeed(SilanModelDriver, {
    binding: Effect.succeed({
      selection,
      stream,
      ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }),
    }),
  });
  return Silan.layerServices.pipe(
    Layer.provide(modelLayer),
    Layer.provide(Layer.merge(identity, NodeCrypto.layer)),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );
};

const registerOwner = Effect.fn("SilanDisclosureTest.registerOwner")(function* () {
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const issuedAt = yield* DateTime.now;
  yield* sessions.create({
    ...owner,
    scopes: [...owner.scopes],
    issuedAt,
    expiresAt: DateTime.add(issuedAt, { hours: 2 }),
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

it.effect(
  "runs L0->L1->L2 memory disclosure, enforces Space isolation + crossSpace reason, and supports saveMemory into current Space",
  () => {
    const userMessage =
      "Check our rollout checklist and also check Space B zebra notes. Remember that Payments requires two reviewers, and I have a mild headache today.";
    let memAId = SilanMemoryId.make("mem-a-placeholder");
    let memBId = SilanMemoryId.make("mem-b-placeholder");
    let spaceAId = SilanSpaceId.make("space-a-placeholder");
    let spaceBId = SilanSpaceId.make("space-b-placeholder");

    const requests: SilanModelRequest[] = [];
    const observedTools: Array<Record<string, unknown> | undefined> = [];
    const driver = makeTestLayer((request) => {
      requests.push(request);
      const step = requests.length - 1;
      const lastTool = request.messages.findLast((message) => message.role === "tool");
      observedTools.push(
        lastTool ? (JSON.parse(lastTool.content) as Record<string, unknown>) : undefined,
      );

      switch (step) {
        case 0:
          return toolReply("openMemory", { memoryIds: [memAId] }, "open-a");
        case 1:
          return toolReply("readMemoryEvidence", { memoryId: memAId }, "evidence-a");
        case 2:
          // Cross-space search without reason must be refused.
          return toolReply(
            "searchMemory",
            { query: "zebra", crossSpace: true },
            "search-cross-no-reason",
          );
        case 3:
          return toolReply(
            "searchMemory",
            {
              query: "zebra",
              scope: "otherSpaces",
              crossSpace: true,
              reason: "User explicitly asked about Space B zebra notes",
            },
            "search-cross-ok",
          );
        case 4:
          return toolReply("openMemory", { memoryIds: [memBId] }, "open-b");
        case 5:
          // Writing to another space must be refused.
          return toolReply(
            "saveMemory",
            {
              action: "record",
              kind: "fact",
              scope: "space",
              spaceId: spaceBId,
              quote: "Payments requires two reviewers",
              text: "Payments requires two reviewers before deploy",
            },
            "save-cross-space",
          );
        case 6:
          // Hallucinated quote must be refused.
          return toolReply(
            "saveMemory",
            {
              action: "record",
              kind: "fact",
              scope: "space",
              spaceId: spaceAId,
              quote: "this quote does not exist in user message",
              text: "Hallucinated rule",
            },
            "save-bad-quote",
          );
        case 7:
          // Valid save into active spaceA succeeds and refreshes L1 on the next round.
          return toolReply(
            "saveMemory",
            {
              action: "record",
              kind: "fact",
              scope: "space",
              spaceId: spaceAId,
              quote: "Payments requires two reviewers",
              text: "Payments requires two reviewers before production release",
              summary: "Payments requires two reviewers",
            },
            "save-space-a",
          );
        case 8:
          return reply("Saved the reviewer rule.");
        case 9:
          // Sensitive inference saves privately as candidate and is redacted.
          return toolReply(
            "saveMemory",
            {
              action: "record",
              kind: "fact",
              scope: "global",
              origin: "silanInferred",
              inferenceCategory: "health",
              quote: "I have a mild headache today",
              text: "User mentioned a mild headache today",
            },
            "save-private",
          );
        case 10:
          return reply(
            "Checked the rollout checklist, noted the reviewer rule, and reviewed Space B.",
          );
        default:
          return reply("Done.");
      }
    });

    return Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const memoryStore = yield* SilanMemoryStore;
      const sql = yield* SqlClient.SqlClient;

      const spaceA = yield* service.mutateSpace(owner, {
        commandId: CommandId.make("create-space-a"),
        change: {
          action: "create",
          spaceId: SilanSpaceId.make("space-disc-a"),
          title: "Payments",
          goal: "Safe settlement rollout",
        },
      });
      const spaceB = yield* service.mutateSpace(owner, {
        commandId: CommandId.make("create-space-b"),
        change: {
          action: "create",
          spaceId: SilanSpaceId.make("space-disc-b"),
          title: "Space B",
          goal: "Archive project",
        },
      });
      spaceAId = spaceA.space.id;
      spaceBId = spaceB.space.id;

      const ownerRow = yield* sql<{ readonly ownerScope: string }>`
        SELECT owner_scope AS ownerScope FROM silan_spaces WHERE space_id = ${spaceAId} LIMIT 1
      `;
      const memOwner = {
        environmentId,
        ownerScope: ownerRow[0]!.ownerScope as typeof spaceA.space.ownerScope,
      };
      const now = "2026-11-30T08:00:00.000Z";

      const pinned = yield* memoryStore.record(memOwner, {
        scope: { kind: "space", spaceId: spaceAId },
        kind: "fact",
        origin: "userStated",
        author: { kind: "silan" },
        pinned: true,
        body: "Never run locking ALTER on settlement_ledger during peak traffic",
        now,
      });
      const memA = yield* memoryStore.record(memOwner, {
        scope: { kind: "space", spaceId: spaceAId },
        kind: "fact",
        origin: "userStated",
        author: { kind: "silan" },
        summary: "Rollout checklist uses small canary batch",
        body: "Always start rollout with a canary batch of 5 percent and verify error budgets for 20 minutes before full cutover.",
        evidenceQuote: "Keep rollout canary batch of 5 percent",
        now,
      });
      const memB = yield* memoryStore.record(memOwner, {
        scope: { kind: "space", spaceId: spaceBId },
        kind: "fact",
        origin: "userStated",
        author: { kind: "silan" },
        summary: "Zebra archive storage policy",
        body: "The zebra archive lives in cold storage bucket eu-west-cold.",
        now,
      });
      memAId = memA.id;
      memBId = memB.id;

      yield* service.createConversation(owner, {
        commandId: CommandId.make("conv-space-a"),
        conversationId: SilanConversationId.make("conv-disc-a"),
        title: "Rollout review",
        spaceId: spaceAId,
        initialMessage: {
          content: userMessage,
          runRequest: { materials: [] },
        },
      });
      yield* runtime.drain("foreground");

      const { conversation } = yield* service.getConversation(owner, {
        conversationId: SilanConversationId.make("conv-disc-a"),
      });
      yield* service.appendUserMessage(owner, {
        commandId: CommandId.make("private-candidate"),
        conversationId: conversation.id,
        expectedRevision: conversation.revision,
        content: "I have a mild headache today",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      assert.equal(requests.length, 11);

      // Verify every step's tool response payload.
      const step1Entries = observedTools[1]?.entries as ReadonlyArray<Record<string, unknown>>;
      assert.equal(step1Entries.length, 1);
      assert.include(String(step1Entries[0]?.body), "canary batch of 5 percent");
      assert.equal(step1Entries[0]?.hasEvidence, true);
      assert.equal(observedTools[2]?.evidenceQuote, "Keep rollout canary batch of 5 percent");
      assert.equal(observedTools[3]?.error, "crossSpaceReasonRequired");
      const step4Entries = observedTools[4]?.entries as ReadonlyArray<Record<string, unknown>>;
      assert.equal(observedTools[4]?.crossSpace, true);
      assert.equal(step4Entries.length, 1);
      assert.equal(step4Entries[0]?.id, memBId);
      assert.equal(step4Entries[0]?.spaceTitle, "Space B");
      assert.equal(step4Entries[0]?.crossSpace, true);
      const step5Entries = observedTools[5]?.entries as ReadonlyArray<Record<string, unknown>>;
      assert.equal(step5Entries.length, 1);
      assert.equal(step5Entries[0]?.crossSpace, true);
      assert.equal(step5Entries[0]?.spaceTitle, "Space B");
      assert.include(String(step5Entries[0]?.body), "zebra archive lives in cold storage");
      assert.equal(observedTools[6]?.error, "crossSpaceWriteForbidden");
      assert.equal(observedTools[7]?.error, "invalidArguments");
      assert.equal(observedTools[8]?.status, "active");
      assert.equal(observedTools[8]?.scope, "space");
      assert.equal(observedTools[8]?.spaceId, spaceAId);
      assert.equal(observedTools[10]?.saved, true);

      // Step 0 dynamic context: L0 has pinned + spaceCard, L1 has compact summary (not full body),
      // and Space B is strictly isolated.
      const readDynamic = (messages: ReadonlyArray<{ role: string; content: string | null }>) => {
        const parts = messages
          .slice(1)
          .filter((msg) => msg.role === "system" && typeof msg.content === "string")
          .map((msg) => msg.content as string);
        const merged: Record<string, unknown> = {};
        for (const part of parts) {
          Object.assign(merged, JSON.parse(part) as Record<string, unknown>);
        }
        return { text: parts.join("\n"), data: merged };
      };
      const step0 = readDynamic(requests[0]!.messages);
      const step0Dynamic = step0.data as {
        memoryL0?: {
          pinned?: ReadonlyArray<{ id: string; text: string }>;
          spaceCard?: { title: string };
        };
        memoryL1?: { entries?: ReadonlyArray<string>; hint?: string };
      };
      assert.deepStrictEqual(
        step0Dynamic.memoryL0?.pinned?.map((item) => item.id),
        [pinned.id],
      );
      assert.equal(step0Dynamic.memoryL0?.spaceCard?.title, "Payments");
      assert.equal(step0Dynamic.memoryL1?.entries?.length, 1);
      assert.include(step0Dynamic.memoryL1?.entries?.[0] ?? "", memA.id);
      assert.include(
        step0Dynamic.memoryL1?.entries?.[0] ?? "",
        "Rollout checklist uses small canary batch",
      );
      assert.notInclude(step0.text, "20 minutes before full cutover");
      assert.notInclude(step0.text, "zebra");
      assert.notInclude(step0.text, memB.id);

      // Step 0 progressive tool mounting (CD-08): core + memory/notes groups are mounted,
      // while unreferenced work/credential tools stay deferred behind discoverSilanTools.
      const step0ToolNames = requests[0]!.tools?.map((tool) => tool.name) ?? [];
      assert.includeMembers(step0ToolNames, [
        "discoverSilanTools",
        "searchMemory",
        "openMemory",
        "readMemoryEvidence",
        "saveMemory",
        "proposeWork",
        "findNotes",
        "readNote",
        "createNote",
      ]);
      for (const pruned of [
        "requestCredential",
        "recallToolResult",
        "inspectMaterial",
        "listCredentials",
        "startWork",
        "checkWork",
        "cancelWork",
        "verifyWork",
        "readWorkFile",
        "recordJudgement",
        "appendToNote",
        "replaceNoteMarkdown",
        "updateNote",
        "moveNote",
        "setNoteLifecycle",
        "updateNoteBlocks",
        "deleteNoteBlocks",
        "moveNoteBlocks",
        "listMatters",
        "changeMatter",
        "listUnderstanding",
        "changeUnderstanding",
        "changeMemory",
      ]) {
        assert.notInclude(step0ToolNames, pruned);
      }

      // Step 8 (after saveMemory active into spaceA): new memory immediately appears in L1.
      const step8Content = readDynamic(requests[8]!.messages).text;
      assert.include(step8Content, "Payments requires two reviewers");

      // Step 10 (after private candidate save): redacted from echoed call and never in L1.
      const step10Serialized = JSON.stringify(requests[10]!.messages);
      assert.notInclude(step10Serialized, "User mentioned a mild headache today");
      const allEntries = yield* memoryStore.list(memOwner, { statuses: ["candidate"] });
      assert.equal(allEntries.entries.length, 1);
      assert.equal(allEntries.entries[0]?.sensitivity, "sensitive");
      assert.equal(allEntries.entries[0]?.inferenceCategory, "health");
    }).pipe(Effect.provide(driver));
  },
);

it.effect(
  "protects newly opened L2 memory results from premature compactOldest and attaches summary for recallToolResult",
  () => {
    let memLargeIds: SilanMemoryId[] = [];
    const requests: SilanModelRequest[] = [];
    const driver = makeTestLayer((request) => {
      requests.push(request);
      const step = requests.length - 1;
      switch (step) {
        case 0:
          // Unprotected earlier searchMemory call (large result)
          return toolReply("searchMemory", { query: "alpha", limit: 20 }, "search-0");
        case 1:
          // Open L2 memories (protected for 2 rounds)
          return toolReply("openMemory", { memoryIds: memLargeIds }, "open-1");
        case 2:
          // Another large searchMemory call that pushes exchange over silanExchangeBudget(20_480) = 4,096
          return toolReply("searchMemory", { query: "alpha", limit: 20 }, "search-2");
        case 3:
          // One more searchMemory call to force compaction when search-0 is already compacted
          return toolReply("searchMemory", { query: "alpha", limit: 20 }, "search-3");
        default:
          return reply("Finished reading memories.");
      }
    }, 20_480);

    return Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const memoryStore = yield* SilanMemoryStore;
      const sql = yield* SqlClient.SqlClient;

      const conv = yield* service.createConversation(owner, {
        commandId: CommandId.make("conv-compact"),
        conversationId: SilanConversationId.make("conv-disc-compact"),
        title: "Compaction check",
        initialMessage: {
          content: "Inspect the alpha memories in detail.",
          runRequest: { materials: [] },
        },
      });
      const memOwner = { environmentId, ownerScope: conv.conversation.ownerScope };
      const now = "2026-11-30T08:00:00.000Z";

      // Seed 18 alpha memories so searchMemory returns ~1,800+ tokens per call,
      // and 4 sizable memories for openMemory.
      for (let i = 0; i < 18; i += 1) {
        yield* memoryStore.record(memOwner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "userStated",
          author: { kind: "silan" },
          summary: `Alpha architecture detail #${i}: shard routing and quorum failover policy verified across clusters`,
          body: `Alpha architecture detail #${i}: ${"detailed routing spec ".repeat(12)}`,
          now,
        });
      }
      const createdLarge: SilanMemoryId[] = [];
      for (let i = 0; i < 4; i += 1) {
        const entry = yield* memoryStore.record(memOwner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "userStated",
          author: { kind: "silan" },
          summary: `Large alpha runbook section ${i}`,
          body: `LARGE_RUNBOOK_MARKER_${i} ${"alpha step verification checklist payload ".repeat(35)}`,
          now,
        });
        createdLarge.push(entry.id);
      }
      memLargeIds = createdLarge;

      // Ensure our test memories exist before running foreground.
      yield* runtime.drain("foreground");

      assert.isAtLeast(requests.length, 4);
      // Step 0 has no compacted results yet -> recallToolResult is pruned.
      assert.notInclude(requests[0]!.tools?.map((tool) => tool.name) ?? [], "recallToolResult");

      // Find the first request where compaction happened.
      const compactedReq = requests.find((req) =>
        req.messages.some(
          (msg) => msg.role === "system" && msg.content.includes("compactedToolResults"),
        ),
      );
      assert.ok(compactedReq, "Expected exchange compaction at 20_480 window");
      // As soon as compaction occurs, recallToolResult is dynamically injected into request.tools.
      assert.include(compactedReq!.tools?.map((tool) => tool.name) ?? [], "recallToolResult");

      const ledgerMsg = compactedReq!.messages.find(
        (msg) => msg.role === "system" && msg.content.includes("compactedToolResults"),
      );
      const ledger = JSON.parse(ledgerMsg!.content as string) as {
        compactedToolResults: ReadonlyArray<{
          id: string;
          tool: string;
          summary?: string;
        }>;
      };
      // Unprotected searchMemory (r0.0) compacted BEFORE protected openMemory (r1.0)!
      assert.equal(ledger.compactedToolResults[0]?.tool, "searchMemory");
      assert.include(ledger.compactedToolResults[0]?.summary ?? "", "query: alpha");
      // openMemory's body is still preserved in context on the first compacted round!
      assert.include(JSON.stringify(compactedReq!.messages), "LARGE_RUNBOOK_MARKER");

      // Confirm sql is accessible and zero orphan errors occurred.
      const rows = yield* sql<{ readonly count: number }>`
        SELECT count(*) AS count FROM silan_memory_entries
      `;
      assert.isAbove(rows[0]?.count ?? 0, 14);
    }).pipe(Effect.provide(driver));
  },
);

it("prunes unreachable tools dynamically and achieves substantial per-round token savings", () => {
  const fullTools = SILAN_TOOLS;
  const minimalTools = selectSilanTools({
    hasMaterials: false,
    hasCompactedResults: false,
    hasConversationWork: false,
    hasEditableNote: false,
    hasVisibleCredentials: false,
  });
  const withAllActive = selectSilanTools({
    hasMaterials: true,
    hasCompactedResults: true,
    hasConversationWork: true,
    hasEditableNote: true,
    hasVisibleCredentials: true,
  });

  assert.equal(withAllActive.length, fullTools.length);
  assert.isBelow(minimalTools.length, fullTools.length - 12);
  assert.notInclude(
    minimalTools.map((t) => t.name),
    "listCredentials",
  );
  assert.include(
    minimalTools.map((t) => t.name),
    "requestCredential",
  );

  const fullToolTokens = estimateSilanInput([], fullTools);
  const minimalToolTokens = estimateSilanInput([], minimalTools);
  const savedFromPruning = fullToolTokens - minimalToolTokens;
  // Conditional pruning alone saves > 1,000 tokens per round even on top of removing
  // the 5 legacy memory/matter tools (which removed ~1,300+ more tokens).
  assert.isAbove(savedFromPruning, 1_000);

  // Toggling each condition restores only its corresponding tool group.
  const withMaterials = selectSilanTools({
    hasMaterials: true,
    hasCompactedResults: false,
    hasConversationWork: false,
    hasEditableNote: false,
    hasVisibleCredentials: false,
  }).map((t) => t.name);
  assert.include(withMaterials, "inspectMaterial");
  assert.notInclude(withMaterials, "recallToolResult");
  assert.notInclude(withMaterials, "listCredentials");

  const withCredentials = selectSilanTools({
    hasMaterials: false,
    hasCompactedResults: false,
    hasConversationWork: false,
    hasEditableNote: false,
    hasVisibleCredentials: true,
  }).map((t) => t.name);
  assert.include(withCredentials, "listCredentials");
  assert.include(withCredentials, "requestCredential");
  assert.notInclude(withCredentials, "inspectMaterial");

  const withWork = selectSilanTools({
    hasMaterials: false,
    hasCompactedResults: false,
    hasConversationWork: true,
    hasEditableNote: false,
    hasVisibleCredentials: false,
  }).map((t) => t.name);
  assert.includeMembers(withWork, [
    "proposeWork",
    "startWork",
    "checkWork",
    "cancelWork",
    "verifyWork",
    "readWorkFile",
    "recordJudgement",
  ]);

  const withNotes = selectSilanTools({
    hasMaterials: false,
    hasCompactedResults: false,
    hasConversationWork: false,
    hasEditableNote: true,
    hasVisibleCredentials: false,
  }).map((t) => t.name);
  assert.includeMembers(withNotes, [
    "appendToNote",
    "replaceNoteMarkdown",
    "updateNote",
    "moveNote",
    "setNoteLifecycle",
    "updateNoteBlocks",
    "deleteNoteBlocks",
    "moveNoteBlocks",
  ]);
});

it.effect(
  "recognizes colloquial Chinese and English saveMemory retract phrasings while keeping exact-quote and intent guards",
  () =>
    Effect.gen(function* () {
      const retractCases = [
        { user: "彩排日期又没定了，之前那条删了吧。", quote: "之前那条删了吧", ok: true },
        { user: "把那条记忆删掉吧。", quote: "把那条记忆删掉吧", ok: true },
        { user: "这条去掉。", quote: "这条去掉", ok: true },
        { user: "刚才那个车位号，忘掉它。", quote: "忘掉它", ok: true },
        { user: "之前记的不要了。", quote: "不要了", ok: true },
        {
          user: "Please remove that rehearsal note.",
          quote: "remove that rehearsal note",
          ok: true,
        },
        { user: "Delete that entry.", quote: "Delete that entry", ok: true },
        { user: "Forget my parking spot.", quote: "Forget my parking spot", ok: true },
        { user: "彩排改到周五了。", quote: "之前那条删了吧", ok: false },
        { user: "彩排改到周五了。", quote: "彩排改到周五了", ok: false },
        { user: "我忘了说，彩排在三楼。", quote: "我忘了说", ok: false },
      ] as const;

      let activeCase: (typeof retractCases)[number] = retractCases[0];
      let targetMemoryId = SilanMemoryId.make("mem-retract-placeholder");
      const toolResponses: Array<Record<string, unknown> | undefined> = [];
      let calledInTurn = false;
      const driver = makeTestLayer((request) => {
        if (!calledInTurn) {
          calledInTurn = true;
          return toolReply(
            "saveMemory",
            {
              action: "retract",
              memoryId: targetMemoryId,
              expectedRevision: 1,
              quote: activeCase.quote,
            },
            `retract-${activeCase.quote}`,
          );
        }
        const toolMsg = request.messages.findLast((msg) => msg.role === "tool");
        toolResponses.push(
          toolMsg ? (JSON.parse(toolMsg.content) as Record<string, unknown>) : undefined,
        );
        return reply("Handled.");
      });

      yield* Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const memoryStore = yield* SilanMemoryStore;

        const created = yield* service.createConversation(owner, {
          commandId: CommandId.make("conv-retract-phrases"),
          conversationId: SilanConversationId.make("conv-retract-phrases"),
          title: "Retract check",
        });
        const memOwner = { environmentId, ownerScope: created.conversation.ownerScope };
        let revision = created.conversation.revision;

        for (const [index, testCase] of retractCases.entries()) {
          activeCase = testCase;
          calledInTurn = false;
          const entry = yield* memoryStore.record(memOwner, {
            scope: { kind: "conversation", conversationId: created.conversation.id },
            conversationId: created.conversation.id,
            kind: "fact",
            origin: "userStated",
            author: { kind: "silan" },
            summary: `Rehearsal fact ${index}`,
            body: `Rehearsal fact ${index}`,
            now: "2026-12-01T08:00:00.000Z",
          });
          targetMemoryId = entry.id;
          const appended = yield* service.appendUserMessage(owner, {
            conversationId: created.conversation.id,
            commandId: CommandId.make(`retract-msg-${index}`),
            expectedRevision: revision,
            content: testCase.user,
            runRequest: { materials: [] },
          });
          revision = appended.conversation.revision;
          yield* runtime.drain("foreground");
          const response = toolResponses[index];
          if (testCase.ok) {
            assert.equal(
              response?.status,
              "retracted",
              `Expected retract to succeed for ${testCase.user}`,
            );
          } else {
            assert.equal(
              response?.error,
              "invalidArguments",
              `Expected retract to reject ${testCase.user} with quote ${testCase.quote}`,
            );
          }
        }
      }).pipe(Effect.provide(driver));
    }),
);

it.effect(
  "records deduplicated L0/L1/L2 and cross-space memory accesses atomically on run commit, exposes memoryUses, and deletes access logs on forget",
  () =>
    Effect.gen(function* () {
      let step = 0;
      let spaceAMemId = SilanMemoryId.make("mem-audit-space-a");
      let spaceBMemId = SilanMemoryId.make("mem-audit-space-b");
      let pinnedMemId = SilanMemoryId.make("mem-audit-pinned");
      let ruleMemId = SilanMemoryId.make("mem-audit-rule");
      let savedMemId: SilanMemoryId | undefined;

      const driver = makeTestLayer((request) => {
        step += 1;
        if (step === 1) {
          return toolReply("openMemory", { memoryIds: [spaceAMemId] }, "open-a-1");
        }
        if (step === 2) {
          // Open the same memory a second time to verify per-run deduplication.
          return toolReply("openMemory", { memoryIds: [spaceAMemId] }, "open-a-2");
        }
        if (step === 3) {
          return toolReply(
            "searchMemory",
            {
              query: "billing error code",
              scope: "otherSpaces",
              reason: "User asked to compare with Billing Space error codes.",
            },
            "search-b",
          );
        }
        if (step === 4) {
          return toolReply("openMemory", { memoryIds: [spaceBMemId] }, "open-b");
        }
        if (step === 5) {
          return toolReply(
            "saveMemory",
            {
              action: "record",
              kind: "fact",
              scope: "space",
              text: "Checkout retries use exponential backoff with jitter.",
              quote: "Remember checkout retries use exponential backoff with jitter",
            },
            "save-active",
          );
        }
        if (step === 6) {
          const toolMsg = request.messages.findLast((msg) => msg.role === "tool");
          const parsed = toolMsg ? (JSON.parse(toolMsg.content) as { memoryId?: string }) : {};
          if (parsed.memoryId) savedMemId = SilanMemoryId.make(parsed.memoryId);
          // Sensitive candidate write must stay private and not surface in run memoryUses.
          return toolReply(
            "saveMemory",
            {
              action: "record",
              kind: "fact",
              scope: "global",
              origin: "silanInferred",
              inferenceCategory: "health",
              text: "User had a mild headache today.",
              quote: "I have a slight headache",
            },
            "save-private-candidate",
          );
        }
        return reply("Done checking both spaces.");
      });

      yield* Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const memoryStore = yield* SilanMemoryStore;
        const sql = yield* SqlClient.SqlClient;

        const spaceA = yield* service.mutateSpace(owner, {
          commandId: CommandId.make("audit-space-a"),
          change: { action: "create", title: "Checkout", goal: "Maintain checkout flow" },
        });
        const spaceB = yield* service.mutateSpace(owner, {
          commandId: CommandId.make("audit-space-b"),
          change: { action: "create", title: "Billing", goal: "Manage billing error codes" },
        });
        const created = yield* service.createConversation(owner, {
          commandId: CommandId.make("audit-conv-a"),
          conversationId: SilanConversationId.make("audit-conv-a"),
          spaceId: spaceA.space.id,
          title: "Checkout & Billing audit",
        });
        const memOwner = { environmentId, ownerScope: created.conversation.ownerScope };

        const pinnedEntry = yield* memoryStore.record(memOwner, {
          scope: { kind: "global" },
          kind: "preference",
          origin: "userStated",
          author: { kind: "silan" },
          pinned: true,
          summary: "Lead with conclusion first",
          body: "Always lead with the conclusion before listing alternatives.",
          now: "2026-12-01T08:00:00.000Z",
        });
        pinnedMemId = pinnedEntry.id;

        const ruleEntry = yield* memoryStore.record(memOwner, {
          scope: { kind: "global" },
          kind: "workingRule",
          origin: "userStated",
          author: { kind: "silan" },
          ruleKey: "reply.length",
          ruleValue: "brief",
          contextUse: "privateDefault",
          summary: "Keep replies brief",
          body: "Keep replies brief by default.",
          now: "2026-12-01T08:00:00.000Z",
        });
        ruleMemId = ruleEntry.id;

        const spaceAEntry = yield* memoryStore.record(memOwner, {
          scope: { kind: "space", spaceId: spaceA.space.id },
          kind: "fact",
          origin: "userStated",
          author: { kind: "silan" },
          summary: "Checkout latency budget is 150ms p99",
          body: "Checkout latency budget is strictly 150ms p99 in production.",
          evidenceQuote: "Checkout latency budget is 150ms p99",
          now: "2026-12-01T08:00:00.000Z",
        });
        spaceAMemId = spaceAEntry.id;

        const spaceBEntry = yield* memoryStore.record(memOwner, {
          scope: { kind: "space", spaceId: spaceB.space.id },
          kind: "fact",
          origin: "userStated",
          author: { kind: "silan" },
          summary: "Billing error code E4092 means duplicate invoice",
          body: "Billing error code E4092 indicates a duplicate invoice idempotency hit.",
          evidenceQuote: "Billing error code E4092 means duplicate invoice",
          now: "2026-12-01T08:00:00.000Z",
        });
        spaceBMemId = spaceBEntry.id;

        const appended = yield* service.appendUserMessage(owner, {
          conversationId: created.conversation.id,
          commandId: CommandId.make("audit-turn-1"),
          expectedRevision: created.conversation.revision,
          content:
            "Compare checkout latency with Billing error codes. Remember checkout retries use exponential backoff with jitter. I have a slight headache.",
          runRequest: { materials: [] },
        });
        assert.isDefined(appended.runId);

        yield* runtime.drain("foreground");

        const logs = yield* memoryStore.listAccessLog(memOwner, { runId: appended.runId! });
        const l0Pinned = logs.filter(
          (row) =>
            row.memoryId === pinnedMemId && row.layer === "L0" && row.accessKind === "injected",
        );
        const l0Rule = logs.filter(
          (row) =>
            row.memoryId === ruleMemId && row.layer === "L0" && row.accessKind === "injected",
        );
        const l1SpaceA = logs.filter(
          (row) =>
            row.memoryId === spaceAMemId && row.layer === "L1" && row.accessKind === "injected",
        );
        const l2SpaceA = logs.filter(
          (row) =>
            row.memoryId === spaceAMemId && row.layer === "L2" && row.accessKind === "opened",
        );
        const crossSpaceSearch = logs.filter(
          (row) =>
            row.memoryId === spaceBMemId &&
            row.layer === "L1" &&
            row.accessKind === "searched" &&
            row.crossSpace === true,
        );
        const crossSpaceOpen = logs.filter(
          (row) =>
            row.memoryId === spaceBMemId &&
            row.layer === "L2" &&
            row.accessKind === "opened" &&
            row.crossSpace === true,
        );
        assert.isDefined(savedMemId);
        const writtenLog = logs.filter(
          (row) =>
            row.memoryId === savedMemId && row.layer === "L2" && row.accessKind === "written",
        );

        // Deduplicated across all 7 iterations & duplicate openMemory calls.
        assert.equal(l0Pinned.length, 1);
        assert.equal(l0Rule.length, 1);
        assert.equal(l1SpaceA.length, 1);
        assert.equal(l2SpaceA.length, 1);
        assert.equal(crossSpaceSearch.length, 1);
        assert.equal(crossSpaceOpen.length, 1);
        assert.equal(crossSpaceOpen[0]?.sourceSpaceId, spaceB.space.id);
        assert.equal(crossSpaceOpen[0]?.targetSpaceId, spaceA.space.id);
        assert.equal(writtenLog.length, 1);

        // Hydrated run summary via getConversation carries light memoryUses with cross-space title
        // and excludes private candidate memories.
        const conversationView = yield* service.getConversation(owner, {
          conversationId: created.conversation.id,
          includeRuns: true,
        });
        const runSummary = conversationView.runs?.find((r) => r.id === appended.runId);
        assert.isDefined(runSummary?.memoryUses);
        const crossSpaceUse = runSummary!.memoryUses!.find(
          (use) => use.memoryId === spaceBMemId && use.layer === "L2",
        );
        assert.equal(crossSpaceUse?.crossSpace, true);
        assert.equal(crossSpaceUse?.sourceSpaceId, spaceB.space.id);
        assert.equal(crossSpaceUse?.sourceSpaceTitle, "Billing");
        assert.isTrue(
          runSummary!.memoryUses!.some(
            (use) => use.memoryId === savedMemId && use.accessKind === "written",
          ),
        );
        assert.isFalse(
          runSummary!.memoryUses!.some((use) => use.summary?.includes("headache")),
          "Private candidate inference must never surface in run memoryUses",
        );

        // Streamed terminal runUpdated event also carried memoryUses.
        const runEvents = yield* service
          .subscribeRuns(owner, { conversationId: created.conversation.id, afterSequence: 0 })
          .pipe(
            Stream.takeUntil(
              (event) =>
                event.type === "runUpdated" &&
                event.run.id === appended.runId &&
                event.run.status === "completed",
            ),
            Stream.runCollect,
          );
        const settledEvent = [...runEvents].findLast(
          (event) =>
            event.type === "runUpdated" &&
            event.run.id === appended.runId &&
            event.run.status === "completed",
        );
        assert.isDefined(settledEvent);
        if (settledEvent && settledEvent.type === "runUpdated") {
          assert.isTrue(
            (settledEvent.run.memoryUses ?? []).some(
              (use) => use.memoryId === spaceBMemId && use.crossSpace === true,
            ),
          );
        }

        // Forget must purge matching access-log rows and remove them from subsequent page reads.
        yield* memoryStore.forget(memOwner, { memoryId: spaceBMemId });
        const logsAfterForget = yield* memoryStore.listAccessLog(memOwner, {
          memoryId: spaceBMemId,
        });
        assert.equal(logsAfterForget.length, 0);
        const viewAfterForget = yield* service.getConversation(owner, {
          conversationId: created.conversation.id,
          includeRuns: true,
        });
        const runAfterForget = viewAfterForget.runs?.find((r) => r.id === appended.runId);
        assert.isFalse(
          (runAfterForget?.memoryUses ?? []).some((use) => use.memoryId === spaceBMemId),
        );

        // Verify transaction atomicity: aborting the terminal silan_runs settle UPDATE rolls back
        // the access-log inserts performed in the same commitTerminal transaction.
        step = 100; // Next turn immediately returns a plain reply with L0/L1 memory injection.
        const turn2 = yield* service.appendUserMessage(owner, {
          conversationId: created.conversation.id,
          commandId: CommandId.make("audit-turn-rollback"),
          expectedRevision: appended.conversation.revision,
          content: "Check checkout latency again",
          runRequest: { materials: [] },
        });
        assert.isDefined(turn2.runId);
        const escapedRunId = String(turn2.runId!).replaceAll("'", "''");
        yield* sql.unsafe(`
          CREATE TEMP TRIGGER abort_settle_for_audit_test
          BEFORE UPDATE OF status ON silan_runs
          WHEN NEW.run_id = '${escapedRunId}' AND NEW.status = 'completed'
          BEGIN
            SELECT RAISE(ABORT, 'simulated terminal commit failure');
          END
        `);
        const drainExit = yield* Effect.exit(runtime.drain("foreground"));
        assert.isTrue(Exit.isFailure(drainExit));
        const rolledBackLogs = yield* memoryStore.listAccessLog(memOwner, {
          runId: turn2.runId!,
        });
        assert.equal(
          rolledBackLogs.length,
          0,
          "Access-log writes must roll back with the terminal commit transaction",
        );
      }).pipe(Effect.provide(driver));
    }),
);

it.effect(
  "injects listUpcoming results into turnContextMessage with Space isolation, compact fields, and intact userEvidence for proposeWorkingRule",
  () => {
    const requests: SilanModelRequest[] = [];
    const driver = makeTestLayer((request) => {
      requests.push(request);
      if (requests.length === 1) {
        const userIdx = request.messages.findIndex((message) => message.role === "user");
        const parsed = JSON.parse(request.messages[userIdx - 1]?.content ?? "{}") as {
          userEvidence?: { current?: string };
        };
        return toolReply(
          "proposeWorkingRule",
          {
            ruleKey: "statusDraft.format",
            ruleValue: "paragraphs",
            origin: "userStated",
            sourceMessageId: parsed.userEvidence?.current ?? "",
            quote: "From now on, always write my status updates in paragraphs.",
          },
          "propose-rule-with-upcoming",
        );
      }
      return reply("Got it.");
    });

    return Effect.gen(function* () {
      const nowIso = "2026-12-03T10:00:00.000Z";
      yield* TestClock.setTime(Date.parse(nowIso));
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const memoryStore = yield* SilanMemoryStore;
      const memoryTemporal = yield* SilanMemoryTemporal;
      const sql = yield* SqlClient.SqlClient;

      const spaceA = yield* service.mutateSpace(owner, {
        commandId: CommandId.make("upcoming-space-a"),
        change: {
          action: "create",
          spaceId: SilanSpaceId.make("space-upcoming-a"),
          title: "Alpha",
          goal: "Ship alpha",
        },
      });
      const spaceB = yield* service.mutateSpace(owner, {
        commandId: CommandId.make("upcoming-space-b"),
        change: {
          action: "create",
          spaceId: SilanSpaceId.make("space-upcoming-b"),
          title: "Beta",
          goal: "Ship beta",
        },
      });
      const ownerRow = yield* sql<{ readonly ownerScope: string }>`
        SELECT owner_scope AS ownerScope FROM silan_spaces WHERE space_id = ${spaceA.space.id} LIMIT 1
      `;
      const memOwner = {
        environmentId,
        ownerScope: ownerRow[0]!.ownerScope as typeof spaceA.space.ownerScope,
      };

      const globalOverdue = yield* memoryStore.record(memOwner, {
        scope: { kind: "global" },
        kind: "fact",
        origin: "userStated",
        author: { kind: "silan" },
        summary: "交差旅报销",
        body: "周一前把差旅报销提交财务",
        now: nowIso,
      });
      yield* memoryTemporal.setTemporal(memOwner, {
        memoryId: globalOverdue.id,
        temporal: {
          timeStatus: "in_progress",
          dueAt: IsoDateTime.make("2026-12-02T10:00:00.000Z"),
          timezone: "UTC",
          nextStep: "核对酒店发票",
        },
        now: nowIso,
      });

      const spaceASoon = yield* memoryStore.record(memOwner, {
        scope: { kind: "space", spaceId: spaceA.space.id },
        kind: "fact",
        origin: "userStated",
        author: { kind: "silan" },
        summary: "周四下午牙医复诊",
        body: "周四下午两点口腔科复诊",
        now: nowIso,
      });
      yield* memoryTemporal.setTemporal(memOwner, {
        memoryId: spaceASoon.id,
        temporal: {
          timeStatus: "todo",
          startAt: IsoDateTime.make("2026-12-04T06:00:00.000Z"),
          timezone: "UTC",
        },
        now: nowIso,
      });

      const spaceBPrivate = yield* memoryStore.record(memOwner, {
        scope: { kind: "space", spaceId: spaceB.space.id },
        kind: "fact",
        origin: "userStated",
        author: { kind: "silan" },
        summary: "Beta private deadline",
        body: "Beta only milestone",
        now: nowIso,
      });
      yield* memoryTemporal.setTemporal(memOwner, {
        memoryId: spaceBPrivate.id,
        temporal: {
          timeStatus: "todo",
          dueAt: IsoDateTime.make("2026-12-04T06:00:00.000Z"),
          timezone: "UTC",
        },
        now: nowIso,
      });

      const created = yield* service.createConversation(owner, {
        commandId: CommandId.make("upcoming-conv"),
        spaceId: spaceA.space.id,
      });
      const userText =
        "From now on, always write my status updates in paragraphs. 周四下午约了客户开会";
      yield* service.appendUserMessage(owner, {
        conversationId: created.conversation.id,
        commandId: CommandId.make("upcoming-turn-1"),
        expectedRevision: created.conversation.revision,
        content: userText,
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");

      assert.equal(requests.length, 2);
      const messages = requests[0]!.messages;
      const stableMessage = messages[1];
      const userIdx = messages.findIndex(
        (message) => message.role === "user" && message.content === userText,
      );
      assert.isAbove(userIdx, 1);
      assert.isFalse((stableMessage?.content ?? "").includes('"upcoming"'));
      assert.isFalse((stableMessage?.content ?? "").includes('"upcomingGuidance"'));
      const turnContextMsg = messages[userIdx - 1];
      assert.equal(turnContextMsg?.role, "system");
      const parsedTurn = JSON.parse(turnContextMsg?.content ?? "{}") as {
        upcoming?: ReadonlyArray<Record<string, unknown>>;
        upcomingGuidance?: string;
        userEvidence?: { current?: string };
      };
      assert.isString(parsedTurn.userEvidence?.current);
      assert.include(parsedTurn.upcomingGuidance ?? "", "overlaps");
      assert.deepStrictEqual(parsedTurn.upcoming, [
        {
          id: globalOverdue.id,
          summary: "交差旅报销",
          due: "2026-12-02T10:00:00.000Z",
          timeStatus: "in_progress",
          overdue: true,
          nextStep: "核对酒店发票",
        },
        {
          id: spaceASoon.id,
          summary: "周四下午牙医复诊",
          start: "2026-12-04T06:00:00.000Z",
          timeStatus: "todo",
          overdue: false,
        },
      ]);
      assert.isFalse((turnContextMsg?.content ?? "").includes("Beta private deadline"));
      const proposeToolMsg = requests[1]!.messages.findLast((message) => message.role === "tool");
      assert.equal(proposeToolMsg?.content, '{"saved":true}');
    }).pipe(Effect.provide(driver));
  },
);

it.effect(
  "records server-captured userSaid on revise, marks only changed entries in L1, and returns latestTransition in openMemory",
  () => {
    const requests: SilanModelRequest[] = [];
    const observedTools: Array<Record<string, unknown> | undefined> = [];
    let originalId = SilanMemoryId.make("mem-spicy-placeholder");
    let revisedId = SilanMemoryId.make("mem-spicy-v2-placeholder");
    const reviseMsg = "最近开始能吃点辣了，在四川待了半年。";
    const askMsg = "我口味变了吗？";

    const driver = makeTestLayer((request) => {
      requests.push(request);
      const lastTool = request.messages.findLast((message) => message.role === "tool");
      const parsedTool = lastTool
        ? (JSON.parse(lastTool.content) as Record<string, unknown>)
        : undefined;
      observedTools.push(parsedTool);
      const lastUser = request.messages.findLast((message) => message.role === "user");

      if (lastUser?.content === reviseMsg) {
        if (parsedTool === undefined) {
          // Even when the model quotes only the new state, the server captures the full turn message as userSaid.
          return toolReply(
            "saveMemory",
            {
              action: "revise",
              memoryId: originalId,
              expectedRevision: 1,
              quote: "最近开始能吃点辣了",
              summary: "最近开始能吃点辣了",
              text: "最近开始能吃点辣了",
            },
            "revise-ok",
          );
        }
        if (typeof parsedTool.memoryId === "string") {
          revisedId = SilanMemoryId.make(parsedTool.memoryId);
        }
        return reply("记住了，你现在开始能吃点辣了。");
      }

      if (lastUser?.content === askMsg) {
        if (parsedTool === undefined) {
          return toolReply("openMemory", { memoryIds: [revisedId] }, "open-spicy");
        }
        return reply("变了，以前你不吃辣，后来在四川待了半年最近开始能吃点辣了。");
      }
      return reply("ok");
    });

    return Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const memoryStore = yield* SilanMemoryStore;

      const conv1 = yield* service.createConversation(owner, {
        commandId: CommandId.make("trans-conv-1"),
      });
      const memOwner = { environmentId, ownerScope: conv1.conversation.ownerScope };
      const initial = yield* memoryStore.record(memOwner, {
        scope: { kind: "global" },
        kind: "preference",
        origin: "userStated",
        author: { kind: "silan" },
        summary: "我不吃辣",
        body: "我不吃辣",
        evidenceQuote: "我不吃辣",
        now: "2026-12-01T00:00:00.000Z",
      });
      const unchanged = yield* memoryStore.record(memOwner, {
        scope: { kind: "global" },
        kind: "preference",
        origin: "userStated",
        author: { kind: "user", principalId: conv1.conversation.createdByPrincipalId },
        summary: "习惯用机械键盘写代码",
        body: "习惯用静音红轴机械键盘写代码",
        now: "2026-12-01T00:00:00.000Z",
      });
      originalId = initial.id;

      yield* service.appendUserMessage(owner, {
        conversationId: conv1.conversation.id,
        commandId: CommandId.make("trans-turn-revise"),
        expectedRevision: conv1.conversation.revision,
        content: reviseMsg,
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");

      assert.equal(observedTools[1]?.memoryId, revisedId);

      // Start a fresh conversation and ask whether taste changed.
      const conv2 = yield* service.createConversation(owner, {
        commandId: CommandId.make("trans-conv-2"),
      });
      const beforeAskRequestIndex = requests.length;
      yield* service.appendUserMessage(owner, {
        conversationId: conv2.conversation.id,
        commandId: CommandId.make("trans-turn-ask"),
        expectedRevision: conv2.conversation.revision,
        content: askMsg,
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");

      // L0 and L1 system messages must NOT carry latestTransition or the old superseded summary/userSaid.
      // L1 marks only transitioned entries with `| changed` and leaves un-transitioned entries verbatim.
      const askRequest = requests[beforeAskRequestIndex]!;
      const systemMessages = askRequest.messages
        .filter((message) => message.role === "system")
        .slice(1)
        .map((message) => message.content)
        .join("\n");
      assert.include(systemMessages, revisedId);
      assert.isFalse(systemMessages.includes("latestTransition"));
      assert.isFalse(systemMessages.includes("在四川待了半年"));
      assert.isFalse(systemMessages.includes("我不吃辣"));
      const turnSystemMsg = askRequest.messages
        .filter((message) => message.role === "system")
        .slice(1)
        .map((message) => JSON.parse(message.content) as { memoryL1?: { entries?: string[] } })
        .find((payload) => payload.memoryL1?.entries !== undefined);
      const l1Entries = turnSystemMsg?.memoryL1?.entries ?? [];
      assert.include(
        l1Entries,
        `[${unchanged.id} | global | preference | 12-01] 习惯用机械键盘写代码`,
      );
      const revisedL1Line = l1Entries.find((line) => line.startsWith(`[${revisedId} |`));
      assert.isDefined(revisedL1Line);
      assert.include(revisedL1Line!, "| changed] 最近开始能吃点辣了");

      // L2 openMemory tool result carries latestTransition with from, server-captured userSaid, and changedAt.
      const openResult = observedTools.at(-1) as {
        entries?: ReadonlyArray<{
          readonly id: string;
          readonly latestTransition?: {
            readonly from: string;
            readonly userSaid?: string;
            readonly changedAt: string;
          };
        }>;
      };
      assert.equal(openResult.entries?.length, 1);
      assert.equal(openResult.entries?.[0]?.id, revisedId);
      assert.equal(openResult.entries?.[0]?.latestTransition?.from, "我不吃辣");
      assert.equal(openResult.entries?.[0]?.latestTransition?.userSaid, reviseMsg);
      assert.isString(openResult.entries?.[0]?.latestTransition?.changedAt);

      // Non-conversation UI/manual revise via SilanService leaves userSaid null.
      const manual = yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("trans-manual-revise"),
        change: {
          action: "revise",
          memoryId: unchanged.id,
          expectedRevision: unchanged.revision,
          body: "改用矮轴机械键盘写代码",
        },
      });
      const manualTransitions = yield* memoryStore.listTransitions(memOwner, {
        lineageId: unchanged.lineageId,
      });
      assert.equal(manualTransitions.length, 1);
      assert.equal(manualTransitions[0]?.memoryId, manual.entry?.id);
      assert.equal(manualTransitions[0]?.fromSummary, "习惯用机械键盘写代码");
      assert.isNull(manualTransitions[0]?.userSaid);
    }).pipe(Effect.provide(driver));
  },
);
