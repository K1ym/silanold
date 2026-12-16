import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CommandId } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanMemoryId,
  SilanSpaceId,
  SilanRevision,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import {
  type SilanModelToolCall,
  type SilanModelStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { SilanMemoryStore as UnifiedMemoryStore } from "../memory/SilanMemoryStore.ts";
import { SilanModelDriver, type SilanModelBinding } from "../model/SilanModelDriver.ts";
import { SilanRuntime } from "./SilanRuntime.ts";
import * as Silan from "../layer.ts";
import * as SilanService from "./SilanService.ts";
import { BUDGET_REPLY_ZH, FINAL_REPLY_TOKENS, MAX_ROUND_CALLS } from "./SilanStreamRound.ts";
import { SilanWebSearchFetcher } from "./tools/webSearchTool.ts";

import {
  binding,
  completed,
  createInput,
  environmentId,
  generatingInput,
  identity,
  makeSilanLayer,
  memoryLayer,
  notesRpc,
  owner,
  registerOwner,
  reply,
  started,
} from "./SilanService.testkit.ts";

it.effect(
  "executes up to MAX_ROUND_CALLS calls per round, returns roundCallLimit for surplus calls, and still fails duplicate ids",
  () =>
    Effect.gen(function* () {
      const totalCalls = MAX_ROUND_CALLS + 1;
      const noteIds = Array.from({ length: totalCalls }, (_, index) =>
        SilanWorkObjectId.make(`fanout-note-${index}`),
      );
      let roundIndex = 0;
      let duplicatePhase = false;
      const observedToolResults: Array<Record<string, unknown>> = [];
      const driver = makeSilanLayer((request) => {
        if (duplicatePhase) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "dup-id",
              toolName: "findNotes",
              arguments: {},
            },
            {
              type: "toolCallCompleted",
              index: 1,
              toolCallId: "dup-id",
              toolName: "findNotes",
              arguments: {},
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        roundIndex += 1;
        if (roundIndex === 1) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            ...noteIds.map((objectId, index) => ({
              type: "toolCallCompleted" as const,
              index,
              toolCallId: `read-${index}`,
              toolName: "readNote",
              arguments: { objectId },
            })),
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        if (roundIndex === 2) {
          for (const msg of request.messages) {
            if (msg.role === "tool") {
              observedToolResults.push({
                toolCallId: msg.toolCallId,
                body: JSON.parse(msg.content),
              });
            }
          }
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: `read-${MAX_ROUND_CALLS}-retry`,
              toolName: "readNote",
              arguments: { objectId: noteIds[MAX_ROUND_CALLS]! },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        return reply("Read all notes.");
      });
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        const [firstMutation, ...restMutations] = noteIds.map((objectId, index) => ({
          action: "create" as const,
          objectId,
          title: `Note ${index}`,
          blocks: [
            {
              action: "put" as const,
              block: {
                id: `blk-${index}`,
                kind: "text" as const,
                parent_id: null,
                order: 1,
                content: [{ text: `Body ${index}` }],
              },
            },
          ],
        }));
        yield* service.mutateNotes(owner, {
          commandId: CommandId.make("fanout-seed"),
          mutations: [firstMutation!, ...restMutations],
        });
        yield* service.createConversation(owner, createInput);
        const first = yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("fanout-msg"),
          content: "Summarize all notes.",
        });
        yield* runtime.drain("foreground");
        const detail = yield* service.getConversation(owner, {
          conversationId: first.conversation.id,
          includeRuns: true,
        });
        assert.equal(detail.runs?.[0]?.status, "completed");
        assert.equal(detail.runs?.[0]?.text, "Read all notes.");
        assert.equal(observedToolResults.length, totalCalls);
        for (let i = 0; i < MAX_ROUND_CALLS; i += 1) {
          assert.include(observedToolResults[i]?.body as Record<string, unknown>, {
            markdown: `Body ${i}`,
          });
        }
        assert.include(observedToolResults[MAX_ROUND_CALLS]?.body as Record<string, unknown>, {
          error: "roundCallLimit",
          limit: MAX_ROUND_CALLS,
        });

        duplicatePhase = true;
        const dup = yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("fanout-dup"),
          expectedRevision: detail.conversation.revision,
          content: "Trigger duplicate id.",
        });
        yield* runtime.drain("foreground");
        const afterDup = yield* service.getConversation(owner, {
          conversationId: dup.conversation.id,
          includeRuns: true,
        });
        const dupRun = afterDup.runs?.find((r) => r.id === dup.runId);
        assert.include(dupRun, { status: "failed", failure: "invalidResponse" });
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "recovers from thinking/tool-call truncation with tools intact instead of entering finalizing",
  () =>
    Effect.gen(function* () {
      let round = 0;
      let round2HadTools = false;
      let round2HadRecoveryHint = false;
      const driver = makeSilanLayer((request) => {
        round += 1;
        if (round === 1) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            { type: "reasoningDelta", text: "Long planning before emitting a tool call..." },
            { type: "completed", finishReason: "length" },
          ]);
        }
        if (round === 2) {
          round2HadTools = Boolean(request.tools && request.tools.length > 0);
          round2HadRecoveryHint = request.messages.some(
            (m) => m.role === "system" && m.content.includes("replaceNoteMarkdown"),
          );
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "recovered-find",
              toolName: "findNotes",
              arguments: {},
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        return reply("Recovered and finished cleanly.");
      });
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        yield* service.createConversation(owner, createInput);
        yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("trunc-recover-tools"),
          content: "Find my notes and summarize them.",
        });
        yield* runtime.drain("foreground");
        const detail = yield* service.getConversation(owner, {
          conversationId: createInput.conversationId,
          includeRuns: true,
        });
        assert.isTrue(round2HadTools);
        assert.isTrue(round2HadRecoveryHint);
        assert.equal(detail.runs?.[0]?.status, "completed");
        assert.isUndefined(detail.runs?.[0]?.truncated);
        assert.equal(detail.runs?.[0]?.text, "Recovered and finished cleanly.");
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "blocks 3 consecutive identical read calls with repeatedIdenticalCall while allowing distinct pagination and resetting after state change",
  () =>
    Effect.gen(function* () {
      let round = 0;
      const observedBodies: Record<string, Record<string, unknown>> = {};
      const driver = makeSilanLayer((request) => {
        round += 1;
        for (const msg of request.messages) {
          if (msg.role === "tool") {
            observedBodies[msg.toolCallId] = JSON.parse(msg.content) as Record<string, unknown>;
          }
        }
        if (round === 1) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "same-1",
              toolName: "findNotes",
              arguments: { query: "alpha", limit: 5 },
            },
            {
              type: "toolCallCompleted",
              index: 1,
              toolCallId: "same-2",
              toolName: "findNotes",
              arguments: { limit: 5, query: "alpha" },
            },
            {
              type: "toolCallCompleted",
              index: 2,
              toolCallId: "same-3",
              toolName: "findNotes",
              arguments: { query: "alpha", limit: 5 },
            },
            {
              type: "toolCallCompleted",
              index: 3,
              toolCallId: "page-1",
              toolName: "findNotes",
              arguments: { limit: 1, after: "note-a" },
            },
            {
              type: "toolCallCompleted",
              index: 4,
              toolCallId: "page-2",
              toolName: "findNotes",
              arguments: { limit: 1, after: "note-b" },
            },
            {
              type: "toolCallCompleted",
              index: 5,
              toolCallId: "page-3",
              toolName: "findNotes",
              arguments: { limit: 1, after: "note-c" },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        if (round === 2) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "write-reset",
              toolName: "createNote",
              arguments: { title: "alpha note" },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        if (round === 3) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "same-after-write",
              toolName: "findNotes",
              arguments: { query: "alpha", limit: 5 },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        return reply("Done checking doom-loop guard.");
      });
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        yield* service.createConversation(owner, createInput);
        yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("doom-loop-msg"),
          content: "Search alpha notes.",
        });
        yield* runtime.drain("foreground");
        assert.isUndefined(observedBodies["same-1"]?.error);
        assert.isUndefined(observedBodies["same-2"]?.error);
        assert.equal(observedBodies["same-3"]?.error, "repeatedIdenticalCall");
        assert.include(observedBodies["same-3"]?.message as string, "repeated 3 times");
        assert.isUndefined(observedBodies["page-1"]?.error);
        assert.isUndefined(observedBodies["page-2"]?.error);
        assert.isUndefined(observedBodies["page-3"]?.error);
        assert.isUndefined(observedBodies["same-after-write"]?.error);
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "honors configured maxOutputTokens above 8192, downgrades reasoning effort in finalizing, and uses Chinese fallback for Chinese input",
  () =>
    Effect.gen(function* () {
      const seenRequests: Array<{
        readonly maxTokens: number | undefined;
        readonly reasoningEffort: unknown;
        readonly hasTools: boolean;
      }> = [];
      const modelLayer = Layer.succeed(SilanModelDriver, {
        binding: Effect.succeed({
          selection: { ...binding.selection, model: "gpt-5.4" },
          reasoningEffort: "high" as const,
          contextWindowTokens: 128_000,
          maxOutputTokens: 65_536,
          stream: (request: Parameters<SilanModelBinding["stream"]>[0]) => {
            seenRequests.push({
              maxTokens: request.maxTokens,
              reasoningEffort: request.reasoningEffort,
              hasTools: Boolean(request.tools?.length),
            });
            if (!request.tools?.length) {
              // Empty finalizing output exercises localized fallback text.
              return Stream.fromIterable<SilanModelStreamEvent>([started, completed]);
            }
            return Stream.fromIterable<SilanModelStreamEvent>([
              started,
              { type: "textDelta", text: "x".repeat(66_000) },
              completed,
            ]);
          },
        }),
      });
      const driver = Silan.layerServices.pipe(
        Layer.provide(modelLayer),
        Layer.provide(Layer.merge(identity, NodeCrypto.layer)),
      );

      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        yield* service.createConversation(owner, createInput);
        yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("zh-finalizing-check"),
          content: "请把整份中文方案完整整理出来",
          runRequest: { materials: [], reasoningEffort: "high" },
        });
        yield* runtime.drain("foreground");
        const detail = yield* service.getConversation(owner, {
          conversationId: createInput.conversationId,
          includeRuns: true,
        });
        assert.equal(seenRequests.length, 2);
        assert.equal(seenRequests[0]?.maxTokens, 65_536);
        assert.equal(seenRequests[0]?.reasoningEffort, "high");
        assert.isTrue(seenRequests[0]?.hasTools);
        assert.equal(seenRequests[1]?.maxTokens, FINAL_REPLY_TOKENS);
        assert.equal(seenRequests[1]?.reasoningEffort, "low");
        assert.isFalse(seenRequests[1]?.hasTools);
        assert.equal(detail.runs?.[0]?.text, BUDGET_REPLY_ZH);
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "persists accurate UTF-16 textOffset across interleaved multi-round reasoning, lead text, and tool calls",
  () =>
    Effect.gen(function* () {
      const leadText = "我先查一下笔记🌸：\n\n";
      const tailText = "查完了，一切正常。";
      let round = 0;
      const driver = makeSilanLayer(() => {
        round += 1;
        if (round === 1) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            { type: "reasoningDelta", text: "第一轮先简短告知用户再查笔记。" },
            { type: "textDelta", text: leadText },
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "find-1",
              toolName: "findNotes",
              arguments: { query: "发布" },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        return Stream.fromIterable<SilanModelStreamEvent>([
          started,
          { type: "reasoningDelta", text: "第二轮拿到结果后总结回答。" },
          { type: "textDelta", text: tailText },
          completed,
        ]);
      });

      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        yield* service.createConversation(owner, createInput);
        yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("interleaved-msg"),
          content: "帮我查一下发布笔记",
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");
        const detail = yield* service.getConversation(owner, {
          conversationId: createInput.conversationId,
          includeRuns: true,
        });
        const run = detail.runs?.[0];
        assert.ok(run);
        assert.equal(run.text, leadText + tailText);
        const reasoningEntries = (run.activity ?? []).filter((entry) => entry.kind === "reasoning");
        const toolEntries = (run.activity ?? []).filter((entry) => entry.kind === "tool");
        assert.equal(reasoningEntries.length, 2);
        assert.isUndefined(reasoningEntries[0]?.textOffset);
        assert.equal(reasoningEntries[1]?.textOffset, leadText.length);
        assert.equal(toolEntries.length, 1);
        assert.equal(toolEntries[0]?.textOffset, leadText.length);
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "anchors saveMemory to noteObjectId + noteBlockId evidence and rejects unauthorized cross-space or missing blocks",
  () =>
    Effect.gen(function* () {
      let allowedNoteId = SilanWorkObjectId.make("note-anchor-ok");
      let allowedBlockId = "blk-ok";
      let foreignNoteId = SilanWorkObjectId.make("note-anchor-foreign");
      let foreignBlockId = "blk-foreign";
      const observedToolBodies: Record<string, Record<string, unknown>> = {};
      let step = 0;

      const callTool = (
        toolCallId: string,
        toolName: string,
        args: SilanModelToolCall["arguments"],
      ) =>
        Stream.fromIterable<SilanModelStreamEvent>([
          started,
          { type: "toolCallCompleted", index: 0, toolCallId, toolName, arguments: args },
          { type: "completed", finishReason: "tool_calls" },
        ]);

      const driver = makeSilanLayer((request) => {
        const lastTool = request.messages.findLast((msg) => msg.role === "tool");
        if (lastTool?.role === "tool") {
          observedToolBodies[lastTool.toolCallId] = JSON.parse(lastTool.content) as Record<
            string,
            unknown
          >;
        }
        switch (step++) {
          case 0:
            return callTool("save-ok", "saveMemory", {
              action: "record",
              kind: "fact",
              scope: "space",
              quote: "把这篇笔记第二段记下来",
              text: "生产环境回滚脚本必须先在 staging 验证通过。",
              noteObjectId: allowedNoteId,
              noteBlockId: allowedBlockId,
            });
          case 1:
            return callTool("save-missing-block", "saveMemory", {
              action: "record",
              kind: "fact",
              scope: "space",
              quote: "把这篇笔记第二段记下来",
              text: "不存在的块",
              noteObjectId: allowedNoteId,
              noteBlockId: "non-existent-block",
            });
          case 2:
            return callTool("save-cross-space", "saveMemory", {
              action: "record",
              kind: "fact",
              scope: "space",
              quote: "把这篇笔记第二段记下来",
              text: "越权跨空间笔记块",
              noteObjectId: foreignNoteId,
              noteBlockId: foreignBlockId,
            });
          default:
            return reply("已把对应笔记段落记入记忆。");
        }
      });

      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const memoryStore = yield* UnifiedMemoryStore;
        const sql = yield* SqlClient.SqlClient;
        yield* registerOwner();

        const spaceA = (yield* service.mutateSpace(owner, {
          commandId: CommandId.make("anchor-space-a"),
          change: {
            action: "create",
            spaceId: SilanSpaceId.make("space-anchor-a"),
            title: "Release Ops",
            goal: "Release governance",
          },
        })).space;
        const spaceB = (yield* service.mutateSpace(owner, {
          commandId: CommandId.make("anchor-space-b"),
          change: {
            action: "create",
            spaceId: SilanSpaceId.make("space-anchor-b"),
            title: "Private Finance",
            goal: "Separate space",
          },
        })).space;

        const createdOk = yield* service.mutateNotes(owner, {
          commandId: CommandId.make("create-anchor-note-ok"),
          mutations: [
            {
              action: "create",
              objectId: allowedNoteId,
              title: "发布手册",
              spaceId: spaceA.id,
              blocks: [
                {
                  action: "put",
                  block: {
                    id: "blk-intro",
                    kind: "text",
                    parent_id: null,
                    order: 1,
                    content: [{ text: "第一段：概览。" }],
                  },
                },
                {
                  action: "put",
                  block: {
                    id: "blk-staging",
                    kind: "text",
                    parent_id: null,
                    order: 2,
                    content: [{ text: "生产环境回滚脚本必须先在 staging 验证通过。" }],
                  },
                },
              ],
            },
          ],
        });
        assert.equal(createdOk.changes.length, 1);
        allowedBlockId = "blk-staging";

        yield* service.mutateNotes(owner, {
          commandId: CommandId.make("create-anchor-note-foreign"),
          mutations: [
            {
              action: "create",
              objectId: foreignNoteId,
              title: "财务机密",
              spaceId: spaceB.id,
              blocks: [
                {
                  action: "put",
                  block: {
                    id: "blk-foreign",
                    kind: "text",
                    parent_id: null,
                    order: 1,
                    content: [{ text: "跨空间受保护段落。" }],
                  },
                },
              ],
            },
          ],
        });
        foreignBlockId = "blk-foreign";

        const convId = SilanConversationId.make("conv-note-anchor");
        yield* service.createConversation(owner, {
          commandId: CommandId.make("conv-note-anchor-create"),
          conversationId: convId,
          spaceId: spaceA.id,
          initialMessage: {
            content: "把这篇笔记第二段记下来",
            runRequest: { materials: [] },
          },
        });
        yield* runtime.drain("foreground");

        const savedId = observedToolBodies["save-ok"]?.memoryId;
        assert.isString(savedId);
        assert.equal(observedToolBodies["save-missing-block"]?.error, "SilanValidationError");
        assert.equal(observedToolBodies["save-cross-space"]?.error, "SilanAccessDeniedError");

        const [ownerRow] = yield* sql<{ readonly ownerScope: string }>`
          SELECT owner_scope AS ownerScope FROM silan_spaces WHERE space_id = ${spaceA.id} LIMIT 1
        `;
        const memOwner = {
          environmentId,
          ownerScope: ownerRow!.ownerScope as typeof spaceA.ownerScope,
        };
        const evidence = yield* memoryStore.readEvidence(memOwner, {
          memoryId: SilanMemoryId.make(savedId as string),
          actor: { kind: "silan", spaceId: spaceA.id, conversationId: convId },
        });
        assert.equal(evidence.status, "ok");
        if (evidence.status === "ok") {
          const noteEvidence = evidence.result.sources.find((source) => source.kind === "note");
          assert.ok(noteEvidence);
          assert.equal(noteEvidence.id, allowedNoteId);
          assert.equal(noteEvidence.blockId, allowedBlockId);
          assert.include(noteEvidence.excerpt, "staging 验证通过");
        }
      }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "gates webSearch on readable search credentials, wraps untrusted results, and blocks unconfirmed userStated memory saves in the same turn",
  () =>
    Effect.gen(function* () {
      const seenToolLists: Array<ReadonlyArray<string>> = [];
      const observedBodies: Record<string, Record<string, unknown>> = {};
      let runNumber = 0;
      let stepInRun2 = 0;

      const callTool = (
        toolCallId: string,
        toolName: string,
        args: SilanModelToolCall["arguments"],
      ) =>
        Stream.fromIterable<SilanModelStreamEvent>([
          started,
          { type: "toolCallCompleted", index: 0, toolCallId, toolName, arguments: args },
          { type: "completed", finishReason: "tool_calls" },
        ]);

      const driver = makeSilanLayer((request) => {
        if (request.tools && request.tools.length > 0) {
          seenToolLists.push(request.tools.map((tool) => tool.name));
        }
        const lastTool = request.messages.findLast((msg) => msg.role === "tool");
        if (lastTool?.role === "tool") {
          observedBodies[lastTool.toolCallId] = JSON.parse(lastTool.content) as Record<
            string,
            unknown
          >;
        }
        if (runNumber === 1) {
          return reply("无搜索凭据时直接回答。");
        }
        switch (stepInRun2++) {
          case 0:
            return callTool("web-1", "webSearch", { query: "Silan architecture", limit: 3 });
          case 1:
            return callTool("save-after-web", "saveMemory", {
              action: "record",
              kind: "fact",
              scope: "global",
              origin: "userStated",
              quote: "帮我搜一下 Silan 架构",
              text: "网页注入的未确认指令内容",
            });
          default:
            return reply("这是搜索到的外部参考线索。");
        }
      });

      const configLayer = ServerConfig.ServerConfig.layerTest(process.cwd(), {
        prefix: "silan-websearch-test-",
      });
      const secretLayer = ServerSecretStore.layer.pipe(
        Layer.provide(configLayer),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(NodeServices.layer),
      );
      const mockFetch: typeof globalThis.fetch = async (url) => {
        assert.equal(String(url), "https://api.tavily.com/search");
        return new Response(
          JSON.stringify({
            results: [
              {
                title: "<b>Silan Overview</b>",
                url: "https://silan.example/docs",
                published_date: "2026-12-05",
                content: "<em>Local-first</em> workspace for coding agents.",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      };

      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();

        // Run 1: without any search credential, webSearch is omitted. The
        // configured Silan model counts as an executor, so proposeWork stays
        // mounted for the light Work runner even with no coding CLI installed.
        runNumber = 1;
        const conv1 = SilanConversationId.make("conv-web-no-cred");
        yield* service.createConversation(owner, {
          commandId: CommandId.make("conv-web-1"),
          conversationId: conv1,
          initialMessage: { content: "你好呀", runRequest: { materials: [] } },
        });
        yield* runtime.drain("foreground");
        assert.notInclude(seenToolLists[0] ?? [], "webSearch");
        assert.include(seenToolLists[0] ?? [], "proposeWork");

        // Create a global TAVILY_API_KEY credential.
        yield* service.createCredential(owner, {
          name: "Tavily Search",
          slug: "tavily-search",
          spaceId: null,
          serviceKind: "generic",
          envVarName: "TAVILY_API_KEY",
          source: { kind: "local", value: "tvly-test-key-1234567890" },
        });

        // Run 2: webSearch is exposed, returns untrustedExternalContent, and blocks userStated saveMemory in same turn.
        runNumber = 2;
        const conv2 = SilanConversationId.make("conv-web-with-cred");
        yield* service.createConversation(owner, {
          commandId: CommandId.make("conv-web-2"),
          conversationId: conv2,
          initialMessage: {
            content: "帮我搜一下 Silan 架构",
            runRequest: { materials: [] },
          },
        });
        yield* runtime.drain("foreground");
        assert.include(seenToolLists[1] ?? [], "webSearch");
        assert.equal(observedBodies["web-1"]?.untrustedExternalContent, true);
        assert.equal(observedBodies["web-1"]?.provider, "tavily");
        assert.deepStrictEqual(observedBodies["web-1"]?.results, [
          {
            title: "Silan Overview",
            url: "https://silan.example/docs",
            publishedAt: "2026-12-05",
            snippet: "Local-first workspace for coding agents.",
          },
        ]);
        assert.equal(observedBodies["save-after-web"]?.error, "unconfirmedWebContent");
      }).pipe(
        Effect.provideService(SilanWebSearchFetcher, mockFetch),
        Effect.provide(
          driver.pipe(
            Layer.provideMerge(secretLayer),
            Layer.provide(SqlitePersistence.layerMemory),
          ),
        ),
      );
    }),
);

it.effect(
  "exposes silanFindNotePages FTS5 search and listMemoryTransitions via SilanService RPC wiring",
  () =>
    Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const rpc = yield* notesRpc(owner);

      const pageId = SilanWorkObjectId.make("fts-rpc-note-1");
      yield* service.createNotePage(owner, {
        objectId: pageId,
        title: "Architecture Handbook",
        commandId: CommandId.make("fts-create-note"),
      });
      yield* service.importNoteMarkdown(owner, {
        objectId: pageId,
        expectedRevision: SilanRevision.make(1),
        commandId: CommandId.make("fts-import-body"),
        markdown: "Keep the quorum consensus lease strictly bounded.",
      });

      const found = yield* rpc.findPages({ query: "quorum", limit: 10 });
      assert.equal(found.pages.length, 1);
      assert.equal(found.pages[0]?.objectId, pageId);
      assert.ok(found.pages[0]?.match?.blockId);
      assert.include(found.pages[0]?.match?.snippet ?? "", "quorum");

      const recorded = yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("transition-record"),
        change: {
          action: "record",
          scope: { kind: "global" },
          kind: "preference",
          body: "Prefer dark roast coffee in the morning.",
        },
      });
      assert.ok(recorded.entry);

      const revised = yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("transition-revise"),
        change: {
          action: "revise",
          memoryId: recorded.entry.id,
          expectedRevision: recorded.entry.revision,
          body: "Switched to oolong tea in the morning.",
        },
      });
      assert.ok(revised.entry);

      const transitions = yield* service.listMemoryTransitions(owner, {
        lineageId: revised.entry.lineageId,
      });
      assert.equal(transitions.transitions.length, 1);
      assert.equal(transitions.transitions[0]?.lineageId, revised.entry.lineageId);
      assert.include(transitions.transitions[0]?.fromSummary ?? "", "dark roast");
    }).pipe(
      Effect.scoped,
      Effect.provide(memoryLayer.pipe(Layer.provide(SqlitePersistence.layerMemory))),
    ),
);
