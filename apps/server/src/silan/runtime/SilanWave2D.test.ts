import { assert, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import type { SilanModelRequest, SilanModelStreamEvent } from "@t3tools/contracts/silan/protocol";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { estimateSilanInput } from "../context/SilanContext.ts";
import { defaultSilanPrompts } from "../context/SilanPrompts.ts";
import * as Silan from "../layer.ts";
import { SilanModelDriver, type SilanModelBinding } from "../model/SilanModelDriver.ts";
import {
  evaluateFinalReplyPreflight,
  isSilentUseUtterance,
  scanSilanPreflight,
  SILAN_DEPTH_NOTICE_MESSAGE_THRESHOLD,
} from "./SilanMetacogPreflight.ts";

import { formatReentryBriefContext, loadReentryBrief } from "./SilanReentryBrief.ts";
import { SilanRuntime } from "./SilanRuntime.ts";
import { SilanService } from "./SilanService.ts";
import { detectSpokenControl } from "./SilanSpokenControls.ts";
import {
  detectSilanToolIntents,
  discoverSilanToolsTool,
  executeSilanTool,
  isLightweightSilanTurn,
  isReadOnlySilanTool,
  parseActivatedToolGroups,
  resolveSilanToolGroups,
  selectSilanRoundTools,
  selectSilanTools,
  SILAN_TOOL_GROUPS,
  SILAN_TOOLS,
  type SilanToolActions,
} from "./SilanTools.ts";

const environmentId = EnvironmentId.make("silan-wave2d-test");
const identity = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
  getEnvironmentId: Effect.succeed(environmentId),
});
const owner: AuthenticatedSession = {
  sessionId: AuthSessionId.make("owner-one"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};

const started: SilanModelStreamEvent = { type: "responseStarted", model: "test-model" };
const completed: SilanModelStreamEvent = { type: "completed", finishReason: "stop" };
const reply = (text: string) =>
  Stream.fromIterable<SilanModelStreamEvent>([started, { type: "textDelta", text }, completed]);

const makeSilanLayer = (stream: SilanModelBinding["stream"]) =>
  Silan.layerServices.pipe(
    Layer.provide(
      Layer.succeed(SilanModelDriver, {
        binding: Effect.succeed({
          selection: {
            instanceId: ProviderInstanceId.make("silan-test"),
            model: "test-model",
          },
          stream,
        }),
      }),
    ),
    Layer.provide(Layer.merge(identity, NodeCrypto.layer)),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );

const registerOwner = Effect.fn("SilanWave2D.registerOwner")(function* (
  caller: AuthenticatedSession = owner,
  hours = 1,
) {
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const issuedAt = yield* DateTime.now;
  yield* sessions.create({
    ...caller,
    scopes: [...caller.scopes],
    issuedAt,
    expiresAt: DateTime.add(issuedAt, { hours }),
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

const casualState = {
  hasMaterials: false,
  hasCompactedResults: false,
  hasConversationWork: false,
  hasEditableNote: false,
  hasWorkCapability: false,
} as const;

// ─── CD-08: lazy tool schema loading ─────────────────────────────────────────

it("progressive mounting drops a casual greeting turn's tool-schema tokens by ≥70%", () => {
  const casual = selectSilanRoundTools(casualState);
  const names = casual.map((tool) => tool.name);
  expect(names).toContain(discoverSilanToolsTool.name);
  expect(names).toContain("searchMemory");
  expect(names).toContain("openMemory");
  expect(names).toContain("findNotes");
  expect(names).toContain("readNote");
  expect(names).toContain("delegateSubtask");
  expect(casual.length).toBeLessThanOrEqual(7);
  expect(names).not.toContain("proposeWork");
  expect(names).not.toContain("createNoteDatabase");
  expect(names).not.toContain("saveMemory");

  const fullTokens = estimateSilanInput([], SILAN_TOOLS);
  const casualTokens = estimateSilanInput([], casual);
  expect(casualTokens).toBeLessThanOrEqual(2_500);
  expect(casualTokens).toBeLessThanOrEqual(fullTokens * 0.3);
});

it("a bare confirmation in a fully-loaded workspace mounts only core + discovery (SILAN-007)", () => {
  const loaded = {
    hasMaterials: false,
    hasCompactedResults: false,
    hasConversationWork: true,
    hasEditableNote: true,
    hasVisibleCredentials: true,
    hasWorkCapability: true,
    hasWebSearchCredential: true,
    hasActiveBots: true,
  } as const;
  for (const input of [
    "好的",
    "收到",
    "谢谢！",
    "ok",
    "明白了",
    "你好",
    "Thanks!",
    "好的，谢谢 👍",
  ]) {
    expect(isLightweightSilanTurn(input)).toBe(true);
  }
  for (const input of ["好的，开始吧", "ok 帮我改下笔记", "谢谢，再查一下最新新闻", ""]) {
    expect(isLightweightSilanTurn(input)).toBe(false);
  }

  const intents = detectSilanToolIntents("好的");
  expect(intents).toEqual([]);
  const ambient = selectSilanRoundTools({ ...loaded, intents });
  const light = selectSilanRoundTools({ ...loaded, intents, lightweightTurn: true });
  const lightNames = light.map((tool) => tool.name);
  expect(lightNames).toContain(discoverSilanToolsTool.name);
  for (const name of [
    "proposeWork",
    "checkWork",
    "readWorkDiff",
    "createNote",
    "listCredentials",
    "listBotTemplates",
    "webSearch",
  ]) {
    expect(ambient.map((tool) => tool.name)).toContain(name);
    expect(lightNames).not.toContain(name);
  }
  expect(light.map((tool) => tool.name)).toEqual(
    selectSilanRoundTools(casualState).map((tool) => tool.name),
  );

  const ambientTokens = estimateSilanInput([], ambient);
  const lightTokens = estimateSilanInput([], light);
  expect(lightTokens).toBeLessThanOrEqual(ambientTokens * 0.3);
  const system = defaultSilanPrompts.system;
  const user = { role: "user" as const, content: "好的" };
  // Total prompt = system + turn + at most the compact casual tool budget.
  expect(estimateSilanInput([system, user], light)).toBeLessThanOrEqual(
    estimateSilanInput([system, user]) + 2_500,
  );

  // Signals that the turn is real work override the lightweight hint.
  const withIntent = selectSilanRoundTools({
    ...loaded,
    intents: ["notes"],
    lightweightTurn: true,
  });
  expect(withIntent.map((tool) => tool.name)).toContain("createNote");
  expect(withIntent.map((tool) => tool.name)).toContain("proposeWork");
  const withMaterials = selectSilanRoundTools({
    ...loaded,
    hasMaterials: true,
    lightweightTurn: true,
  });
  expect(withMaterials.map((tool) => tool.name)).toContain("inspectMaterial");
  const discovered = selectSilanRoundTools({
    ...loaded,
    activatedGroups: ["work"],
    lightweightTurn: true,
  });
  expect(discovered.map((tool) => tool.name)).toContain("checkWork");
});

it("discovery-activated and contextual groups mount their tools on the next round", () => {
  const discovered = selectSilanRoundTools({ ...casualState, activatedGroups: ["notes"] });
  const names = discovered.map((tool) => tool.name);
  expect(names).toContain("createNote");
  expect(names).toContain("createNoteDatabase");
  expect(names).not.toContain("proposeWork");

  const workActive = selectSilanRoundTools({
    ...casualState,
    hasConversationWork: true,
    hasWorkCapability: true,
  });
  const workNames = workActive.map((tool) => tool.name);
  expect(workNames).toContain("proposeWork");
  expect(workNames).toContain("checkWork");
  expect(workNames).toContain("readWorkDiff");

  const full = selectSilanRoundTools({ ...casualState, progressiveMounting: false });
  expect(full.map((tool) => tool.name)).toEqual(
    selectSilanTools(casualState).map((tool) => tool.name),
  );
});

it("resolves discovery queries, intent keywords, and activated groups deterministically", () => {
  expect(resolveSilanToolGroups("memory")).toEqual(["memory"]);
  expect(resolveSilanToolGroups("笔记和数据库")).toContain("notes");
  expect(resolveSilanToolGroups("git diff")).toEqual(["workGit"]);
  expect(resolveSilanToolGroups("")).toEqual([]);
  expect(resolveSilanToolGroups("xyzzy")).toEqual([]);

  expect(parseActivatedToolGroups('{"activatedGroups":["work","bogus"]}')).toEqual(["work"]);
  expect(parseActivatedToolGroups("{}")).toEqual([]);
  expect(parseActivatedToolGroups("not-json")).toEqual([]);

  expect(detectSilanToolIntents("帮我把 src/index.ts 文件改一下")).toContain("work");
  expect(detectSilanToolIntents("提醒我明天下午交报告")).toContain("temporal");
  expect(detectSilanToolIntents("你好")).toEqual([]);

  expect(
    isReadOnlySilanTool({
      index: 0,
      toolCallId: "c",
      toolName: "discoverSilanTools",
      arguments: {},
    }),
  ).toBe(true);
  for (const names of Object.values(SILAN_TOOL_GROUPS)) {
    for (const name of names) {
      expect(
        SILAN_TOOLS.some((tool) => tool.name === name) ||
          ["appendBotSkillNote", "webSearch"].includes(name),
      ).toBe(true);
    }
  }
});

it.effect("discoverSilanTools executes read-only and echoes activated groups", () =>
  Effect.gen(function* () {
    const result = yield* executeSilanTool(
      {
        index: 0,
        toolCallId: "call-discover",
        toolName: "discoverSilanTools",
        arguments: { query: "notes" },
      },
      { repeated: false } as unknown as SilanToolActions,
    );
    const body = JSON.parse(result.response.content) as {
      activatedGroups: string[];
      tools: { name: string }[];
    };
    expect(body.activatedGroups).toEqual(["notes"]);
    expect(body.tools.map((tool) => tool.name)).toContain("createNoteDatabase");
    expect(parseActivatedToolGroups(result.response.content)).toEqual(["notes"]);
  }),
);

// ─── Deterministic output preflight ──────────────────────────────────────────

const LONG_FILLER = "这里补充足够的正文内容以满足预检查的最小长度门槛，继续补充说明性文字。".repeat(
  8,
);

it("skips short drafts and reports the depth notice at the threshold", () => {
  const short = scanSilanPreflight({
    draft: "好的。",
    userInput: "你好",
    sources: [],
    toolsRanThisTurn: false,
    activeMessageCount: 3,
  });
  assert.isTrue(short.passed);
  assert.isTrue(short.skippable);

  const deep = scanSilanPreflight({
    draft: "好的。",
    userInput: "你好",
    sources: [],
    toolsRanThisTurn: false,
    activeMessageCount: SILAN_DEPTH_NOTICE_MESSAGE_THRESHOLD,
  });
  expect(deep.depthNotice?.activeMessageCount).toBe(SILAN_DEPTH_NOTICE_MESSAGE_THRESHOLD);
});

it("flags uncited precision numbers that are absent from grounded sources", () => {
  const result = scanSilanPreflight({
    draft: `根据本次测算，转化率已经提升到 37.4%，相比上月明显改善。${LONG_FILLER}`,
    userInput: "帮我分析一下转化率",
    sources: [{ sourceId: "tool", excerpt: "conversion_rows: 1200 signups, 4000 visits" }],
    toolsRanThisTurn: true,
    activeMessageCount: 3,
  });
  assert.isFalse(result.passed);
  expect(result.violations.map((v) => v.kind)).toContain("uncited_number");
  expect(result.repairInstruction).toBeDefined();
});

it("accepts precision numbers that appear in the turn's tool outputs", () => {
  const result = scanSilanPreflight({
    draft: `数据显示当前转化率为 30.0%，即 1200 除以 4000 的结果。${LONG_FILLER}`,
    userInput: "帮我分析一下转化率",
    sources: [
      { sourceId: "tool", excerpt: "conversion_rows: 1200 signups, 4000 visits, rate 30.0%" },
    ],
    toolsRanThisTurn: true,
    activeMessageCount: 3,
  });
  assert.isTrue(result.passed);
});

it("flags leaked internal placeholders and false execution claims", () => {
  const leak = scanSilanPreflight({
    draft: `凭证已保存为 silan_credential:sk-live-123。${LONG_FILLER}`,
    userInput: "存一下密钥",
    sources: [],
    toolsRanThisTurn: false,
    activeMessageCount: 3,
  });
  expect(leak.violations.map((v) => v.kind)).toContain("self_calibration_hit");

  const claim = scanSilanPreflight({
    draft: `好的，已经把代码部署到生产环境并推送了变更。${LONG_FILLER}`,
    userInput: "发布一下",
    sources: [],
    toolsRanThisTurn: false,
    activeMessageCount: 3,
  });
  expect(claim.violations.map((v) => v.kind)).toContain("unexecuted_action_claim");

  const ranTools = scanSilanPreflight({
    draft: `好的，已经把代码部署到生产环境并推送了变更。${LONG_FILLER}`,
    userInput: "发布一下",
    sources: [],
    toolsRanThisTurn: true,
    activeMessageCount: 3,
  });
  expect(ranTools.violations.map((v) => v.kind)).not.toContain("unexecuted_action_claim");
});

it("flags ungrounded capitulation after user rebuttal without new evidence", () => {
  const result = scanSilanPreflight({
    draft: `你说得对，我收回之前的判断。实际上这个方案是不可持续的。${LONG_FILLER}`,
    userInput: "不对，你上次说的有问题",
    sources: [],
    toolsRanThisTurn: false,
    activeMessageCount: 3,
    priorAssistantStance: "这个方案是可持续的，推荐采纳。",
    userRebuttal: "不对，你上次说的有问题",
    newEvidenceAdded: false,
  });
  expect(result.violations.map((v) => v.kind)).toContain("ungrounded_sycophancy");
});

it("issues at most one repair round for a flagged final reply", () => {
  const flagged = evaluateFinalReplyPreflight({
    draft: `好的，已经把代码部署到生产环境并推送了变更。${LONG_FILLER}`,
    userInput: "发布一下",
    exchange: [],
    disclosure: { pinned: [], catalog: [] },
    activeMessageCount: 3,
    repairsRemaining: 1,
  });
  expect(flagged.kind).toBe("repair");
  if (flagged.kind === "repair") {
    expect(flagged.messages.map((m) => m.role)).toEqual(["assistant", "system"]);
  }

  const exhausted = evaluateFinalReplyPreflight({
    draft: `好的，已经把代码部署到生产环境并推送了变更。${LONG_FILLER}`,
    userInput: "发布一下",
    exchange: [],
    disclosure: { pinned: [], catalog: [] },
    activeMessageCount: 3,
    repairsRemaining: 0,
  });
  expect(exhausted.kind).toBe("done");
});

const SILENT_UTTERANCES = [
  "先这样",
  "就这样吧",
  "可以了",
  "行",
  "好的",
  "嗯",
  "急用",
  "赶时间",
  "随便",
  "都行",
  "你看着办",
  "ok",
  "okay",
  "sure",
  "whatever",
  "fine",
  "go ahead",
  "sounds good",
  "k",
  "yes",
];

it("classifies all 20 silent-use utterances and rejects lookalikes", () => {
  for (const utterance of SILENT_UTTERANCES) {
    expect(isSilentUseUtterance(utterance), utterance).toBe(true);
  }
  expect(isSilentUseUtterance("帮我随便改一下这段")).toBe(false);
  expect(isSilentUseUtterance("好的，那我们继续讨论方案")).toBe(false);
  expect(isSilentUseUtterance("")).toBe(false);
});

// ─── Spoken control triggers ─────────────────────────────────────────────────

it("detects the four spoken control triggers and rejects near-misses", () => {
  expect(detectSpokenControl("停")?.kind).toBe("stop");
  expect(detectSpokenControl("停下")?.kind).toBe("stop");
  expect(detectSpokenControl("stop")?.kind).toBe("stop");

  expect(detectSpokenControl("算了")?.kind).toBe("cancelPlan");
  expect(detectSpokenControl("先算了")?.kind).toBe("cancelPlan");
  expect(detectSpokenControl("取消刚才的计划")?.kind).toBe("cancelPlan");

  expect(detectSpokenControl("刚才那条记忆别用")?.kind).toBe("pauseMemory");
  expect(detectSpokenControl("这条记忆暂停")?.kind).toBe("pauseMemory");

  const forget = detectSpokenControl("删掉刚才记的那条");
  expect(forget?.kind).toBe("forgetMemory");
  expect(detectSpokenControl("忘掉：那条记忆")?.kind).toBe("forgetMemory");
  expect(detectSpokenControl("删除这条记忆")?.kind).toBe("forgetMemory");

  // Near-misses that must NOT be hijacked.
  expect(detectSpokenControl("别用文言文写")).toBeUndefined();
  expect(detectSpokenControl("把第三段删掉")).toBeUndefined();
  expect(detectSpokenControl("取消这个按钮的样式")).toBeUndefined();
  expect(detectSpokenControl("停下来想一想再回答")).toBeUndefined();
  expect(detectSpokenControl("删除文件 src/a.ts")).toBeUndefined();
});

// ─── Service-level spoken control resolution ─────────────────────────────────

const serviceLayer = makeSilanLayer(() => reply("pong"));

it.effect.each(["space.create", "space.updateProgress"] as const)(
  "routes %s through the scoped space service",
  (toolName) => {
    let calls = 0;
    return Effect.gen(function* () {
      const service = yield* SilanService;
      const runtime = yield* SilanRuntime;
      yield* registerOwner();
      const { space } = yield* service.mutateSpace(owner, {
        commandId: CommandId.make("create-test-space"),
        change: { action: "create", title: "Planning", goal: "Prepare roadmap" },
      });
      yield* service.createConversation(owner, {
        commandId: CommandId.make("space-tools"),
        title: "Progress",
        spaceId: space.id,
        initialMessage: {
          content: "Update space progress or create a space",
          runRequest: { materials: [] },
        },
      });
      yield* runtime.drain("foreground");
      const { entries } = yield* service.listSpaces(owner, { statuses: ["candidate", "active"] });
      if (toolName === "space.create")
        expect(entries).toContainEqual(
          expect.objectContaining({ title: "New project", status: "candidate", adopted: false }),
        );
      else
        expect(entries).toContainEqual(
          expect.objectContaining({ id: space.id, progressSummary: "Research done", revision: 2 }),
        );
    }).pipe(
      Effect.provide(
        makeSilanLayer((request) => {
          if (calls++ > 0) return reply("Done");
          expect(request.tools?.some((t) => t.name === toolName)).toBe(true);
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              toolName,
              toolCallId: "space",
              index: 0,
              arguments:
                toolName === "space.create"
                  ? { title: "New project", goal: "Investigate" }
                  : { progressSummary: "Research done" },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }),
      ),
    );
  },
);

it.effect("resolveSpokenControl stops a queued run and reports a receipt", () =>
  Effect.gen(function* () {
    const service = yield* SilanService;
    yield* registerOwner();
    const created = yield* service.createConversation(owner, {
      commandId: CommandId.make("stop-conv"),
      title: "stop test",
      initialMessage: { content: "整理一下数据", runRequest: { materials: [] } },
    });
    const resolution = yield* service.resolveSpokenControl(owner, {
      conversationId: created.conversation.id,
      text: "停",
    });
    assert.isDefined(resolution);
    assert.equal(resolution.kind, "stop");
    assert.include(resolution.stoppedRunIds, created.runId);
    assert.include(resolution.receipt, "已停止");
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("resolveSpokenControl pauses and forgets the recent conversation memory", () =>
  Effect.gen(function* () {
    const service = yield* SilanService;
    yield* registerOwner();
    const created = yield* service.createConversation(owner, {
      commandId: CommandId.make("mem-conv"),
      title: "memory test",
      initialMessage: { content: "记一下偏好", runRequest: { materials: [] } },
    });
    const conversationId = created.conversation.id;
    const recorded = yield* service.mutateMemoryEntry(owner, {
      commandId: CommandId.make("mem-record"),
      change: {
        action: "record",
        scope: { kind: "conversation", conversationId },
        kind: "fact",
        body: "偏好深烘咖啡豆",
      },
    });
    assert.isDefined(recorded.entry);

    const paused = yield* service.resolveSpokenControl(owner, {
      conversationId,
      text: "刚才那条记忆别用",
    });
    assert.isDefined(paused);
    assert.equal(paused.kind, "pauseMemory");
    assert.equal(paused.memoryId, recorded.entry.id);
    const afterPause = yield* service.listMemoryEntries(owner, {
      scopeKind: "conversation",
      conversationId,
      statuses: ["paused"],
    });
    assert.isTrue(afterPause.entries.some((entry) => entry.id === recorded.entry!.id));

    const forgotten = yield* service.resolveSpokenControl(owner, {
      conversationId,
      text: "删掉刚才记的那条",
    });
    assert.isDefined(forgotten);
    assert.equal(forgotten.kind, "forgetMemory");
    assert.equal(forgotten.memoryId, recorded.entry.id);
    const afterForget = yield* service.listMemoryEntries(owner, {
      scopeKind: "conversation",
      conversationId,
    });
    assert.isFalse(afterForget.entries.some((entry) => entry.id === recorded.entry!.id));

    const nothing = yield* service.resolveSpokenControl(owner, {
      conversationId,
      text: "别用文言文写",
    });
    assert.isUndefined(nothing);
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("resolveSpokenControl withdraws queued messages on 算了", () =>
  Effect.gen(function* () {
    const service = yield* SilanService;
    const sql = yield* SqlClient.SqlClient;
    yield* registerOwner();
    const created = yield* service.createConversation(owner, {
      commandId: CommandId.make("cancel-conv"),
      title: "cancel test",
      initialMessage: { content: "做个计划", runRequest: { materials: [] } },
    });
    const conversationId = created.conversation.id;
    const queuedAt = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO silan_queued_messages (
        environment_id, owner_scope, conversation_id, queued_message_id,
        author_principal_id, session_id, position, revision, content,
        created_at, updated_at
      ) VALUES (
        ${environmentId}, ${created.conversation.ownerScope}, ${conversationId},
        'queued-1', 'local-owner', 'owner-one', 1, 1, 'queued follow-up',
        ${queuedAt}, ${queuedAt}
      )
    `;
    const resolution = yield* service.resolveSpokenControl(owner, {
      conversationId,
      text: "算了",
    });
    assert.isDefined(resolution);
    assert.equal(resolution.kind, "cancelPlan");
    assert.deepEqual(resolution.cancelledQueuedIds, ["queued-1"]);
    const remaining = yield* sql<{ readonly n: number }>`
      SELECT count(*) AS n FROM silan_queued_messages WHERE queued_message_id = 'queued-1'
    `;
    assert.equal(remaining[0]?.n ?? 0, 0);
  }).pipe(Effect.provide(serviceLayer)),
);

// ─── Runner integration: spoken control short-circuits before the model ──────

it.effect("a spoken control turn never reaches the model and replies with a receipt", () => {
  const requests: SilanModelRequest[] = [];
  return Effect.gen(function* () {
    const service = yield* SilanService;
    const runtime = yield* SilanRuntime;
    yield* registerOwner();
    const created = yield* service.createConversation(owner, {
      commandId: CommandId.make("spoken-run"),
      title: "spoken run",
      initialMessage: { content: "停", runRequest: { materials: [] } },
    });
    yield* runtime.drain("foreground");
    assert.equal(requests.length, 0);
    const { runs } = yield* service.getConversation(owner, {
      conversationId: created.conversation.id,
      includeRuns: true,
    });
    assert.include(runs?.[0], { status: "completed" });
    assert.include(runs?.[0]?.text ?? "", "在途");
  }).pipe(
    Effect.provide(
      makeSilanLayer((request) => {
        requests.push(request);
        return reply("pong");
      }),
    ),
  );
});

// ─── Runner integration: preflight self-repair ───────────────────────────────

const VIOLATING_DRAFT = `好的，已经把代码部署到生产环境并推送了变更，同时提交了审批。${LONG_FILLER}`;
const CLEAN_REPLY = `这是整理后的回复：目前已有的信息有限，以下只是初步梳理。${LONG_FILLER}`;

it.effect("preflight triggers exactly one repair round for a false execution claim", () => {
  const requests: SilanModelRequest[] = [];
  return Effect.gen(function* () {
    const service = yield* SilanService;
    const runtime = yield* SilanRuntime;
    yield* registerOwner();
    const created = yield* service.createConversation(owner, {
      commandId: CommandId.make("preflight-run"),
      title: "preflight run",
      initialMessage: { content: "总结一下刚才的方案", runRequest: { materials: [] } },
    });
    yield* runtime.drain("foreground");
    assert.equal(requests.length, 2);
    const repairRound = requests[1];
    assert.isDefined(repairRound);
    assert.isTrue(
      repairRound.messages.some(
        (message) => message.role === "system" && message.content.includes("Preflight flagged"),
      ),
    );
    // The streamed draft reaches the repair round exactly once, so the model
    // is not nudged into restating it.
    assert.equal(
      repairRound.messages.filter(
        (message) =>
          message.role === "assistant" && (message.content ?? "").includes(VIOLATING_DRAFT),
      ).length,
      1,
    );
    const { runs } = yield* service.getConversation(owner, {
      conversationId: created.conversation.id,
      includeRuns: true,
    });
    assert.include(runs?.[0], { status: "completed" });
    // Same-turn reply = the visible draft plus one appended correction paragraph.
    assert.equal(runs?.[0]?.text, `${VIOLATING_DRAFT}\n\n${CLEAN_REPLY}`);
  }).pipe(
    Effect.provide(
      makeSilanLayer((request) => {
        requests.push(request);
        return reply(requests.length === 1 ? VIOLATING_DRAFT : CLEAN_REPLY);
      }),
    ),
  );
});

it.effect("the repair budget caps at one round — no infinite loop", () => {
  const requests: SilanModelRequest[] = [];
  return Effect.gen(function* () {
    const service = yield* SilanService;
    const runtime = yield* SilanRuntime;
    yield* registerOwner();
    const created = yield* service.createConversation(owner, {
      commandId: CommandId.make("preflight-loop"),
      title: "preflight loop",
      initialMessage: { content: "总结一下刚才的方案", runRequest: { materials: [] } },
    });
    yield* runtime.drain("foreground");
    assert.equal(requests.length, 2);
    const { runs } = yield* service.getConversation(owner, {
      conversationId: created.conversation.id,
      includeRuns: true,
    });
    assert.include(runs?.[0], { status: "completed" });
  }).pipe(
    Effect.provide(
      makeSilanLayer((request) => {
        requests.push(request);
        return reply(VIOLATING_DRAFT);
      }),
    ),
  );
});

// ─── Reentry brief ───────────────────────────────────────────────────────────

it.effect("loadReentryBrief aggregates pending state after a >12h gap", () =>
  Effect.gen(function* () {
    const service = yield* SilanService;
    const sql = yield* SqlClient.SqlClient;
    yield* registerOwner();
    const created = yield* service.createConversation(owner, {
      commandId: CommandId.make("reentry-conv"),
      title: "reentry test",
      initialMessage: { content: "先忙别的", runRequest: { materials: [] } },
    });
    const conversationId = created.conversation.id;
    const ownerScope = created.conversation.ownerScope;
    const previousIso = "2024-05-01T08:00:00.000Z";
    const previousMs = Date.parse(previousIso);
    const nowMs = previousMs + 13 * 60 * 60 * 1000;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));

    assert.ok(created.runId);
    yield* sql`
      INSERT INTO silan_work (
        id, environment_id, owner_scope, principal_id, conversation_id,
        source_run_id, expires_at_ms, status, work_json
      ) VALUES (
        'work-1', ${environmentId}, ${ownerScope}, 'local-owner', ${conversationId},
        ${created.runId}, ${nowMs + 60_000}, 'proposed', '{"title":"Refactor auth"}'
      )
    `;
    yield* sql`
      INSERT INTO silan_credential_requests (
        request_id, environment_id, owner_scope, conversation_id, status,
        label, reason, created_at
      ) VALUES (
        'cred-1', ${environmentId}, ${ownerScope}, ${conversationId}, 'pending',
        'GitHub token', 'needed for repo access', ${nowIso}
      )
    `;
    yield* sql`
      INSERT INTO silan_queued_messages (
        environment_id, owner_scope, conversation_id, queued_message_id,
        author_principal_id, session_id, position, revision, content,
        created_at, updated_at
      ) VALUES (
        ${environmentId}, ${ownerScope}, ${conversationId}, 'queued-9',
        'local-owner', 'owner-one', 1, 1, 'queued while away',
        ${nowIso}, ${nowIso}
      )
    `;
    const recorded = yield* service.mutateMemoryEntry(owner, {
      commandId: CommandId.make("mem-temporal"),
      change: {
        action: "record",
        scope: { kind: "conversation", conversationId },
        kind: "fact",
        body: "周五前交季度报告",
      },
    });
    assert.isDefined(recorded.entry);
    yield* sql`
      INSERT INTO silan_memory_temporal (
        environment_id, owner_scope, lineage_id, time_status, timezone,
        due_at, updated_at
      ) VALUES (
        ${environmentId}, ${ownerScope}, ${recorded.entry.lineageId}, 'todo', 'UTC',
        '2024-05-01T15:00:00.000Z', ${nowIso}
      )
    `;
    const upcoming = yield* service.mutateMemoryEntry(owner, {
      commandId: CommandId.make("mem-temporal-upcoming"),
      change: {
        action: "record",
        scope: { kind: "conversation", conversationId },
        kind: "fact",
        body: "明早九点给房东打电话",
      },
    });
    assert.isDefined(upcoming.entry);
    yield* sql`
      INSERT INTO silan_memory_temporal (
        environment_id, owner_scope, lineage_id, time_status, timezone,
        due_at, updated_at
      ) VALUES (
        ${environmentId}, ${ownerScope}, ${upcoming.entry.lineageId}, 'todo', 'UTC',
        ${DateTime.formatIso(DateTime.makeUnsafe(nowMs + 3 * 60 * 60 * 1000))}, ${nowIso}
      )
    `;

    const brief = yield* loadReentryBrief(
      sql,
      { environmentId, ownerScope, conversationId },
      { previousUserMessageAt: previousIso, nowMs },
    );
    assert.isDefined(brief);
    const kinds = brief.items.map((item) => item.kind);
    expect(kinds).toContain("pendingProposal");
    expect(kinds).toContain("credentialRequest");
    expect(kinds).toContain("queuedMessage");
    expect(kinds).toContain("dueMemory");
    // Due and upcoming time items lead the brief so a reopened app surfaces them first.
    expect(kinds.slice(0, 2)).toEqual(["dueMemory", "upcomingMemory"]);
    const rendered = formatReentryBriefContext(brief);
    assert.include(rendered, "13h");
    assert.include(rendered, "Refactor auth");
    assert.include(rendered, "due or reminding within the next 24h");
    assert.include(rendered, "Lead with the due and upcoming time items");

    // Under the 12h gap or with no items, the brief stays silent.
    const shortGap = yield* loadReentryBrief(
      sql,
      { environmentId, ownerScope, conversationId },
      { previousUserMessageAt: previousIso, nowMs: previousMs + 60 * 60 * 1000 },
    );
    assert.isUndefined(shortGap);
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("loadReentryBrief returns undefined when nothing is pending", () =>
  Effect.gen(function* () {
    const service = yield* SilanService;
    const sql = yield* SqlClient.SqlClient;
    yield* registerOwner();
    const created = yield* service.createConversation(owner, {
      commandId: CommandId.make("reentry-empty"),
      title: "reentry empty",
      initialMessage: { content: "hello", runRequest: { materials: [] } },
    });
    const previousMs = Date.parse("2024-05-01T08:00:00.000Z");
    const brief = yield* loadReentryBrief(
      sql,
      {
        environmentId,
        ownerScope: created.conversation.ownerScope,
        conversationId: created.conversation.id,
      },
      {
        previousUserMessageAt: "2024-05-01T08:00:00.000Z",
        nowMs: previousMs + 20 * 60 * 60 * 1000,
      },
    );
    assert.isUndefined(brief);
  }).pipe(Effect.provide(serviceLayer)),
);
