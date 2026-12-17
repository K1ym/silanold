import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { SilanConversationId, SilanMemoryId } from "@t3tools/contracts/silan/domain";
import {
  type SilanModelRequest,
  type SilanModelStreamEvent,
  type SilanModelToolCall,
} from "@t3tools/contracts/silan/protocol";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as Silan from "../layer.ts";
import { SilanMemoryStore } from "../memory/SilanMemoryStore.ts";
import { SilanModelDriver, type SilanModelBinding } from "../model/SilanModelDriver.ts";
import { SilanHooks } from "./SilanHooks.ts";
import { SilanRuntime } from "./SilanRuntime.ts";
import * as SilanService from "./SilanService.ts";

const environmentId = EnvironmentId.make("silan-amnesia-test");
const identity = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
  getEnvironmentId: Effect.succeed(environmentId),
});
const owner: AuthenticatedSession = {
  sessionId: AuthSessionId.make("owner-amnesia"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};
const selection = {
  instanceId: ProviderInstanceId.make("silan-amnesia"),
  model: "test-model",
};
const started: SilanModelStreamEvent = { type: "responseStarted", model: selection.model };
const completed: SilanModelStreamEvent = { type: "completed", finishReason: "stop" };
const reply = (text: string) =>
  Stream.fromIterable<SilanModelStreamEvent>([started, { type: "textDelta", text }, completed]);
const makeTestLayer = (stream: SilanModelBinding["stream"]) => {
  const modelLayer = Layer.succeed(SilanModelDriver, {
    binding: Effect.succeed({
      selection,
      stream,
    }),
  });
  return Silan.layerServices.pipe(
    Layer.provide(modelLayer),
    Layer.provide(Layer.merge(identity, NodeCrypto.layer)),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );
};

const registerOwner = Effect.fn("SilanAmnesiaTest.registerOwner")(function* () {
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
const conversationId = SilanConversationId.make("memory-turn");
const create = Effect.fn("AmnesiaTest.create")(function* () {
  yield* registerOwner();
  const service = yield* SilanService.SilanService;
  const runtime = yield* SilanRuntime;
  const { conversation } = yield* service.createConversation(owner, {
    conversationId,
    commandId: CommandId.make("create"),
    title: "Planning",
  });
  const send = Effect.fn("AmnesiaTest.send")(function* (content: string) {
    const current = yield* service.getConversation(owner, { conversationId });
    yield* service.appendUserMessage(owner, {
      commandId: CommandId.make(`send-${current.conversation.revision}`),
      conversationId,
      expectedRevision: current.conversation.revision,
      content,
      runRequest: { materials: [] },
    });
    yield* runtime.drain("foreground");
    const { runs } = yield* service.getConversation(owner, { conversationId, includeRuns: true });
    assert.isTrue(runs?.every((run) => run.status === "completed"));
  });
  return { send, service, scope: { environmentId, ownerScope: conversation.ownerScope } };
});

type Call = readonly [string, SilanModelToolCall["arguments"]];
const batch = (...calls: Call[]) =>
  Stream.fromIterable<SilanModelStreamEvent>([
    started,
    ...calls.map(([toolName, args], index) => ({
      type: "toolCallCompleted" as const,
      index,
      toolCallId: `${toolName}-${index}`,
      toolName,
      arguments: args,
    })),
    { type: "completed", finishReason: "tool_calls" },
  ]);
const save = (text: string): Call => [
  "saveMemory",
  { action: "record", kind: "fact", text, quote: text },
];
const tools = (request: SilanModelRequest) =>
  request.messages.filter((message) => message.role === "tool");

it.effect("keeps the save receipt and executes every requested note across eleven turns", () => {
  let turn = 0;
  const requests: SilanModelRequest[] = [];
  const receipts: string[][] = [];
  const noteTurns = [1, 4, 7, 10];
  const layer = makeTestLayer((request) => {
    requests.push(request);
    if (!noteTurns.includes(turn)) return reply("Understood.");
    const results = tools(request);
    if (!results.length && request.tools) {
      return batch(save(`Budget: ${turn}00`), ["createNote", { title: `Plan ${turn}` }]);
    }
    receipts.push(results.map((result) => result.toolCallId));
    return reply("Saved the budget and made the note.");
  });
  return Effect.gen(function* () {
    const { send, service } = yield* create();
    for (turn = 1; turn <= 11; turn++) {
      yield* send(
        noteTurns.includes(turn)
          ? `Remember Budget: ${turn}00 and create note Plan ${turn}.`
          : `Discuss option ${turn}.`,
      );
    }
    assert.equal(requests.length, 15);
    assert.deepEqual(
      receipts,
      noteTurns.map(() => ["saveMemory-0", "createNote-1"]),
    );
    const sql = yield* SqlClient.SqlClient;
    const notes = yield* sql`SELECT object_id FROM silan_note_pages`;
    assert.lengthOf(notes, noteTurns.length);
    const { entries } = yield* service.listMemoryEntries(owner, { statuses: ["active"] });
    assert.deepEqual(
      entries.map((e) => e.body),
      ["Budget: 1000"],
    );
  }).pipe(Effect.provide(layer));
});

it.effect.each(["revise", "retract", "external"] as const)(
  "handles %s after opening memory",
  (action) => {
    const memoryId = SilanMemoryId.make("saved-budget");
    const requests: SilanModelRequest[] = [];
    const quote = action === "retract" ? "Forget this budget" : "Budget: 200";
    const layer = makeTestLayer((request) => {
      requests.push(request);
      if (requests.length === 1) return batch(["openMemory", { memoryIds: [memoryId] }]);
      if (requests.length === 2 && action !== "external") {
        return batch(
          [
            "saveMemory",
            {
              action,
              memoryId,
              expectedRevision: 1,
              quote,
              ...(action === "revise" ? { text: quote } : {}),
            },
          ],
          ["createNote", { title: "Plan" }],
        );
      }
      return reply("Done.");
    });
    return Effect.gen(function* () {
      const { send, scope, service } = yield* create();
      const memory = yield* SilanMemoryStore;
      const entry = yield* memory.record(scope, {
        id: memoryId,
        scope: { kind: "global" },
        kind: "fact",
        origin: "userStated",
        author: { kind: "silan" },
        body: "Budget: 100",
      });
      if (action === "external") {
        const hooks = yield* SilanHooks;
        yield* hooks.register("turnEnd", "external-pause", (event) =>
          event.phase === "turnEnd" && event.turn === 1
            ? service
                .mutateMemoryEntry(owner, {
                  commandId: CommandId.make("pause"),
                  change: {
                    action: "pause",
                    memoryId,
                    expectedRevision: entry.revision,
                  },
                })
                .pipe(Effect.asVoid, Effect.orDie)
            : Effect.void,
        );
      }
      yield* send(`${quote}. Check the saved budget first.`);
      const results = tools(requests.at(-1)!);
      if (action === "revise") {
        assert.deepEqual(
          results.map((result) => result.toolCallId),
          ["openMemory-0", "saveMemory-0", "createNote-1"],
        );
        assert.include(results[1]!.content, '"status":"active"');
      } else {
        assert.deepEqual(
          results.map((result) => result.toolCallId),
          action === "external" ? [] : ["saveMemory-0"],
        );
        assert.equal(
          (yield* memory.get(scope, memoryId))?.status,
          action === "external" ? "paused" : "retracted",
        );
      }
    }).pipe(Effect.provide(layer));
  },
);

it.effect.each(["saveMemory", "findNotes", "checkWork"] as const)(
  "finishes with tools disabled when %s repeats",
  (tool) => {
    const requests: SilanModelRequest[] = [];
    const layer = makeTestLayer((request) => {
      requests.push(request);
      if (!request.tools || requests.length > 10) return reply("Finished.");
      return tool === "saveMemory"
        ? batch(save(`Item ${requests.length}`))
        : batch([tool, tool === "findNotes" ? { query: "travel" } : {}]);
    });
    return Effect.gen(function* () {
      const { send, service } = yield* create();
      yield* send("Item 1, Item 2, Item 3, Item 4, Item 5, Item 6, Item 7, Item 8, Item 9");
      assert.equal(requests.length, tool === "saveMemory" ? 10 : 5);
      const last = requests.at(-1)!;
      assert.isUndefined(last.tools);
      const result = JSON.parse(tools(last).at(-1)!.content);
      assert.equal(result.retryable, false);
      assert.equal(
        result.error,
        tool === "saveMemory" ? "memoryWriteLimit" : "repeatedIdenticalCall",
      );
      if (tool === "saveMemory")
        assert.lengthOf((yield* service.listMemoryEntries(owner, {})).entries, 8);
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "saves all 5 distinct self-intro facts in one turn, routes third-party facts to candidate queue, and deduplicates CJK sub-facts",
  () => {
    let round = 0;
    const turnToolOutputs: Array<Array<Record<string, unknown>>> = [];
    const layer = makeTestLayer((request) => {
      round += 1;
      const prevTools = tools(request);
      if (prevTools.length > 0) {
        turnToolOutputs.push(
          prevTools.map((entry) => JSON.parse(entry.content) as Record<string, unknown>),
        );
      }
      const userPrompt =
        [...request.messages].reverse().find((m) => m.role === "user")?.content ?? "";
      if (userPrompt.includes("叫阿明")) {
        if (prevTools.length === 0) {
          return batch(
            [
              "saveMemory",
              { action: "record", kind: "fact", text: "姓名：阿明", quote: "我叫阿明" },
            ],
            ["saveMemory", { action: "record", kind: "fact", text: "坐标：杭州", quote: "在杭州" }],
            [
              "saveMemory",
              { action: "record", kind: "fact", text: "职业：独立开发者", quote: "做独立开发者" },
            ],
            [
              "saveMemory",
              {
                action: "record",
                kind: "preference",
                text: "喜欢喝无糖美式",
                quote: "喜欢喝无糖美式",
              },
            ],
            [
              "saveMemory",
              {
                action: "record",
                kind: "fact",
                text: "每周三羽毛球，周五常加班",
                quote: "每周三羽毛球，周五常加班",
              },
            ],
          );
        }
        return reply("都记住啦，阿明！");
      }
      if (userPrompt.includes("小雨爱吃辣")) {
        if (prevTools.length === 0) {
          return batch(
            [
              "saveMemory",
              {
                action: "record",
                kind: "fact",
                text: "小雨爱吃辣",
                origin: "userStated",
                quote: "小雨爱吃辣",
              },
            ],
            [
              "saveMemory",
              {
                action: "record",
                kind: "fact",
                text: "我每周三打羽毛球",
                origin: "userStated",
                quote: "我每周三打羽毛球",
              },
            ],
          );
        }
        return reply("好的，小雨的偏好我先记入待确认，周三羽毛球已经记着啦。");
      }
      return reply("收到。");
    });
    return Effect.gen(function* () {
      const { send, service } = yield* create();
      // Turn 1: 5-fact self-introduction saves ALL 5 distinct facts cleanly.
      yield* send("你好，我叫阿明，在杭州做独立开发者，喜欢喝无糖美式，每周三羽毛球，周五常加班。");
      const afterIntro = yield* service.listMemoryEntries(owner, {});
      assert.lengthOf(afterIntro.entries, 5);
      assert.equal(round, 2);

      // Turn 2: third-party fact lands cleanly in candidate queue (no error),
      // while "我每周三打羽毛球" deduplicates against "日程习惯：每周三羽毛球，周五常加班".
      yield* send("对了，小雨爱吃辣，我每周三打羽毛球。");
      const activeAfter = yield* service.listMemoryEntries(owner, { statuses: ["active"] });
      const candidatesAfter = yield* service.listMemoryEntries(owner, { statuses: ["candidate"] });
      assert.lengthOf(activeAfter.entries, 5);
      assert.lengthOf(candidatesAfter.entries, 1);
      assert.equal(candidatesAfter.entries[0]?.body, "小雨爱吃辣");
      assert.equal(candidatesAfter.entries[0]?.origin, "thirdPartyClaim");
      assert.equal(candidatesAfter.entries[0]?.inferenceCategory, "thirdParty");
      const secondTurnResults = turnToolOutputs.at(-1) ?? [];
      assert.lengthOf(secondTurnResults, 2);
      assert.equal(secondTurnResults[0]?.saved, true);
      assert.isUndefined(secondTurnResults[0]?.error);
      assert.equal(secondTurnResults[1]?.status, "active");
      assert.isUndefined(secondTurnResults[1]?.error);
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "persists an inspectable and reversible conversation recording opt-out through the memory RPC",
  () => {
    const requests: SilanModelRequest[] = [];
    const layer = makeTestLayer((request) => {
      requests.push(request);
      return tools(request).length ? reply("Done.") : batch(save("Budget: 400"));
    });
    return Effect.gen(function* () {
      const { send, service } = yield* create();
      for (const blocked of [true, false]) {
        yield* service.mutateMemoryEntry(owner, {
          commandId: CommandId.make(`recording-${blocked}`),
          change: {
            action: "setRecordingBlocked",
            target: { kind: "conversation", conversationId },
            blocked,
          },
        });
        yield* send("Remember Budget: 400");
        const panel = yield* service.listMemoryEntries(owner, { includeSuppressed: true });
        assert.equal(
          panel.suppressions?.some((s) => s.ruleKey === "no-memory"),
          blocked,
        );
        assert.lengthOf(panel.entries, blocked ? 0 : 1);
        if (blocked) assert.include(tools(requests.at(-1)!)[0]!.content, '"retryable":false');
      }
    }).pipe(Effect.provide(layer));
  },
);

it.effect("excludes superseded memories from hydrated run memoryUses citations", () => {
  let turn = 0;
  let oldMemoryId = "";
  const layer = makeTestLayer((request) => {
    const toolReplies = tools(request);
    if (toolReplies.length > 0) return reply("Noted.");
    turn += 1;
    if (turn === 1) return batch(save("团团：三岁"));
    return batch(save("团团：四岁"));
  });
  return Effect.gen(function* () {
    const { send, service } = yield* create();
    yield* send("记住团团：三岁");
    const initial = yield* service.listMemoryEntries(owner, { statuses: ["active"] });
    assert.lengthOf(initial.entries, 1);
    oldMemoryId = initial.entries[0]!.id;

    yield* send("纠正一下，团团：四岁");
    const active = yield* service.listMemoryEntries(owner, { statuses: ["active"] });
    const superseded = yield* service.listMemoryEntries(owner, { statuses: ["superseded"] });
    assert.lengthOf(active.entries, 1);
    assert.lengthOf(superseded.entries, 1);
    assert.equal(superseded.entries[0]!.id, oldMemoryId);

    const { runs } = yield* service.getConversation(owner, {
      conversationId,
      includeRuns: true,
    });
    const allCitedIds = (runs ?? []).flatMap((run) =>
      (run.memoryUses ?? []).flatMap((use) => (use.memoryId ? [use.memoryId] : [])),
    );
    assert.notInclude(allCitedIds, oldMemoryId);
    assert.include(allCitedIds, active.entries[0]!.id);
  }).pipe(Effect.provide(layer));
});
