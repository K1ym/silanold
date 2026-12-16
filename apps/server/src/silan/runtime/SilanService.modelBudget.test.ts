import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CommandId } from "@t3tools/contracts";
import { SilanRevision } from "@t3tools/contracts/silan/domain";
import {
  isSilanRunRetryable,
  SilanModelError,
  type SilanModelRequest,
  type SilanModelToolCall,
  type SilanModelStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as ServerConfig from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as SilanPrompts from "../context/SilanPrompts.ts";
import { selectSilanRoundTools } from "./SilanTools.ts";
import { SilanRunStore } from "../foundation/SilanRunStore.ts";
import { estimateSilanInput } from "../context/SilanContext.ts";
import { SilanRuntime } from "./SilanRuntime.ts";
import * as SilanStore from "../foundation/SilanStore.ts";
import * as SilanService from "./SilanService.ts";
import { FINAL_REPLY_TOKENS, MAX_TRUNCATION_RECOVERIES } from "./SilanStreamRound.ts";

import {
  appendInput,
  binding,
  completed,
  createInput,
  dynamicContextText,
  generatingInput,
  makeSilanLayer,
  otherOwner,
  owner,
  registerOwner,
  reply,
  started,
  toolReply,
} from "./SilanService.testkit.ts";

it.effect.each(["timeout", "epoch", "truncated"] as const)(
  "keeps foreground progress independent of summary work under %s",
  (scenario) =>
    Effect.gen(function* () {
      const summaryStarted = yield* Deferred.make<void>();
      const finishSummary = yield* Deferred.make<void>();
      const correction = "Correction: meet in the east hall.";
      let foregroundRequests = 0;
      let summarizedId = "";
      const driver = makeSilanLayer(
        (request) => {
          if (request.tools) {
            foregroundRequests += 1;
            if (foregroundRequests >= 2) {
              assert.isTrue(request.messages.some(({ content }) => content?.includes(correction)));
            }
            return reply("Here is my response.");
          }
          assert.include(request.messages[1]?.content, summarizedId);
          assert.isUndefined(request.reasoningEffort);
          assert.isAtLeast(request.maxTokens ?? 0, 512 + 1);
          const summary = JSON.stringify({
            anchors: [
              {
                kind: "openQuestion",
                text: "Confirm the meeting time",
                messageIds: [summarizedId],
              },
            ],
          });
          return Stream.fromEffect(Deferred.succeed(summaryStarted, undefined)).pipe(
            Stream.flatMap(() =>
              scenario === "truncated"
                ? Stream.fromIterable<SilanModelStreamEvent>([
                    started,
                    { type: "textDelta", text: summary.slice(0, 40) },
                    { type: "completed", finishReason: "length" },
                  ])
                : Stream.fromEffect(Deferred.await(finishSummary)).pipe(
                    Stream.flatMap(() => reply(summary)),
                  ),
            ),
          );
        },
        true,
        2 *
          Math.ceil(
            estimateSilanInput(
              [SilanPrompts.defaultSilanPrompts.system],
              selectSilanRoundTools({
                hasMaterials: true,
                hasCompactedResults: false,
                hasConversationWork: false,
                hasEditableNote: false,
                hasWorkCapability: true,
              }),
            ),
          ) +
          2_000,
      );
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const store = yield* SilanStore.SilanStore;
        const runs = yield* SilanRunStore;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        const first = yield* service.createConversation(owner, {
          ...createInput,
          initialMessage: { content: "Meet in the west hall." },
        });
        assert.ok(first.message);
        const scope = { ...first.conversation, conversationId: first.conversation.id };
        const recorded =
          scenario === "epoch"
            ? (yield* service.mutateMemoryEntry(owner, {
                commandId: CommandId.make("record meeting"),
                change: {
                  action: "record",
                  scope: { kind: "conversation", conversationId: scope.conversationId },
                  kind: "preference",
                  body: first.message.content,
                },
              })).entry
            : undefined;
        const baseEpoch = yield* store.readScopeContextEpoch(owner);
        const checkpoint = {
          through: 1,
          anchors: [
            {
              kind: "decision" as const,
              text: first.message.content,
              sources: [{ messageId: first.message.id, revision: first.message.revision }],
            },
          ],
        };
        const source = yield* store.recentContextTurns(scope, {
          after: 0,
          before: 2,
          limit: 1,
          forSummary: true,
        });
        assert.isTrue(yield* store.saveContextCheckpoint(scope, baseEpoch, 0, source, checkpoint));
        const second = yield* service.appendUserMessage(owner, {
          ...appendInput,
          content: "A".repeat(3_200),
        });
        summarizedId = second.message.id;
        const corrected = yield* service.appendUserMessage(owner, {
          ...appendInput,
          expectedRevision: second.conversation.revision,
          commandId: CommandId.make("east hall correction"),
          content: "中".repeat(900) + correction,
        });
        const generate = (revision: SilanRevision, command: string) =>
          service.appendUserMessage(owner, {
            ...generatingInput,
            expectedRevision: revision,
            commandId: CommandId.make(command),
          });
        const third = yield* generate(corrected.conversation.revision, "trigger summary");
        assert.isTrue(yield* runtime.executeOne("foreground"));
        assert.ok(third.runId);
        assert.include(yield* runs.get(third.runId), { status: "completed", failure: null });
        const summarizing = yield* runtime.executeOne("summary").pipe(Effect.forkScoped);
        yield* Deferred.await(summaryStarted);
        const fourth = yield* generate(third.conversation.revision, "while summary is blocked");
        assert.isTrue(yield* runtime.executeOne("foreground"));
        assert.ok(fourth.runId);
        assert.include(yield* runs.get(fourth.runId), { status: "completed", failure: null });

        if (scenario === "timeout") yield* TestClock.adjust("300 seconds");
        else if (scenario === "epoch") {
          assert.ok(recorded);
          yield* service.mutateMemoryEntry(owner, {
            commandId: CommandId.make("retract meeting"),
            change: {
              action: "retract",
              memoryId: recorded.id,
              expectedRevision: recorded.revision,
            },
          });
          assert.equal(yield* store.readScopeContextEpoch(owner), baseEpoch + 1);
          yield* Deferred.succeed(finishSummary, undefined);
        }
        assert.isTrue(yield* Fiber.join(summarizing));
        assert.isFalse(yield* runtime.executeOne("summary"));
        assert.deepEqual(yield* runs.checkpoint(scope, baseEpoch), checkpoint);
        if (scenario === "epoch") {
          assert.isUndefined(yield* runs.checkpoint(scope, baseEpoch + 1));
          summarizedId = first.message.id;
        }
        const next = yield* generate(fourth.conversation.revision, "after discarded summary");
        assert.isTrue(yield* runtime.executeOne("foreground"));
        assert.ok(next.runId);
        assert.equal((yield* runs.get(next.runId))?.status, "completed");
        if (scenario === "epoch") {
          assert.isTrue(yield* runtime.executeOne("summary"));
          assert.equal(
            (yield* runs.checkpoint(scope, baseEpoch + 1))?.anchors[0]?.sources[0]?.messageId,
            summarizedId,
          );
        }
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect.each(["length", "usage", "budget", "malformed"] as const)(
  "retains partial text on a %s model response",
  (failure) =>
    Effect.gen(function* () {
      let requests = 0;
      const capped = failure === "length" || failure === "usage";
      let requestedOutput: number | undefined;
      const driver = makeSilanLayer((request) =>
        Stream.suspend(() => {
          requests += 1;
          if (!request.tools) {
            assert.equal(failure, "budget");
            assert.equal(request.maxTokens, FINAL_REPLY_TOKENS);
            assert.equal(request.messages.at(-1)?.content, "Partial answer");
            return reply(" I couldn’t finish.");
          }
          if (request.messages.at(-1)?.content === "What is my name?") {
            assert.isTrue(request.messages.some(({ content }) => content === "My name is Rosa."));
            assert.equal(
              request.messages.find(
                ({ role, content }) =>
                  role === "assistant" && content?.startsWith("Partial answer"),
              )?.content,
              capped
                ? "Partial answer-1-2\n[Response truncated at the output limit]"
                : failure === "budget"
                  ? "Partial answer I couldn’t finish."
                  : undefined,
            );
            return reply("Rosa.");
          }
          requestedOutput = request.maxTokens;
          const chunk = capped && requests > 1 ? `-${requests - 1}` : "Partial answer";
          const outputTokens = request.maxTokens ?? 32_768;
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            { type: "textDelta", text: chunk },
            ...(capped
              ? [
                  ...(failure === "length"
                    ? [
                        {
                          type: "toolCallCompleted" as const,
                          index: 0,
                          toolCallId: "would-write",
                          toolName: "updatePlan",
                          arguments: { steps: [{ step: "Never run", status: "pending" }] },
                        },
                      ]
                    : []),
                  {
                    type: "completed" as const,
                    finishReason: failure === "length" ? "length" : "stop",
                    usage: { inputTokens: 10, outputTokens, totalTokens: 10 + outputTokens },
                  },
                ]
              : failure === "budget"
                ? [{ type: "textDelta" as const, text: "x".repeat(66_000) }, completed]
                : [
                    {
                      type: "toolCallCompleted" as const,
                      index: 0,
                      toolCallId: "a",
                      toolName: "inspectMaterial",
                      arguments: { materialId: "unavailable" },
                    },
                    completed,
                  ]),
          ]);
        }),
      );
      yield* Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* service.createConversation(owner, createInput);
        yield* service.appendUserMessage(owner, {
          ...generatingInput,
          content: "My name is Rosa.",
        });
        yield* runtime.drain("foreground");
        const detail = yield* service.getConversation(owner, {
          conversationId: createInput.conversationId,
          includeRuns: true,
        });
        assert.equal(
          detail.runs?.[0]?.text,
          failure === "budget"
            ? "Partial answer I couldn’t finish."
            : capped
              ? "Partial answer-1-2"
              : "Partial answer",
        );
        if (capped) {
          assert.include(detail.runs?.[0], { status: "completed", failure: null, truncated: true });
          assert.equal(requestedOutput, 32_768);
          assert.isUndefined(detail.runs?.[0]?.activity);
        } else if (failure === "budget") {
          assert.include(detail.runs?.[0], {
            status: "completed",
            failure: null,
            budgetLimited: true,
          });
          const runStore = yield* SilanRunStore;
          const events = yield* runStore.replay(
            { ...detail.conversation, conversationId: detail.conversation.id },
            0,
          );
          assert.deepEqual(
            events.flatMap((event) => (event.type === "textDelta" ? [event.text] : [])),
            ["Partial answer", " I couldn’t finish."],
          );
        } else {
          assert.include(detail.runs?.[0], {
            status: "failed",
            failure: "invalidResponse",
          });
        }
        assert.equal(
          requests,
          failure === "budget" ? 2 : capped ? MAX_TRUNCATION_RECOVERIES + 1 : 1,
        );
        const next = yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("ask again"),
          expectedRevision: detail.conversation.revision,
          content: "What is my name?",
        });
        yield* runtime.drain("foreground");
        const runs = yield* SilanRunStore;
        assert.ok(next.runId);
        assert.equal((yield* runs.get(next.runId))?.text, "Rosa.");
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect.each(["no write", "committed title"] as const)(
  "handles retry of a transient failed response with %s",
  (priorAction) => {
    let requests = 0;
    const firstResponse = [
      started,
      { type: "textDelta", text: "One " },
    ] satisfies SilanModelStreamEvent[];
    const driver = makeSilanLayer((request) => {
      requests += 1;
      if (priorAction === "no write") {
        return requests === 1 ? Stream.fromIterable(firstResponse) : reply("two.");
      }
      return request.messages.some(({ role }) => role === "tool")
        ? Stream.fromIterable(firstResponse)
        : Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              toolCallId: "rename-before-failure",
              toolName: "setConversationTitle",
              index: 0,
              arguments: { title: "Renamed before failure", expectedRevision: 2 },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
    });
    return Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* registerOwner();
      yield* service.createConversation(owner, createInput);
      const accepted = yield* service.appendUserMessage(owner, generatingInput);
      yield* runtime.drain("foreground");
      assert.ok(accepted.runId);
      const before = yield* service.getConversation(owner, {
        conversationId: accepted.conversation.id,
        includeRuns: true,
      });
      assert.include(before.runs?.[0], {
        status: "failed",
        failure: "invalidResponse",
        text: "One ",
      });
      const retryCommand = service.appendUserMessage(owner, {
        conversationId: accepted.conversation.id,
        commandId: CommandId.make("retry failed response"),
        expectedRevision: before.conversation.revision,
        continueFromRunId: accepted.runId,
      });
      if (priorAction === "committed title") {
        assert.equal(before.conversation.title, "Renamed before failure");
        assert.include(yield* retryCommand.pipe(Effect.flip), {
          _tag: "SilanRunRequestError",
          reason: "invalidContinuation",
        });
        return;
      }
      const retry = yield* retryCommand;
      assert.notEqual(retry.runId, accepted.runId);
      assert.equal(retry.message?.id, accepted.message?.id);
      yield* runtime.drain("foreground");
      const after = yield* service.getConversation(owner, {
        conversationId: accepted.conversation.id,
        includeRuns: true,
      });
      assert.equal(after.conversation.messageCount, before.conversation.messageCount);
      assert.include(after.runs?.[0], { status: "completed", failure: null, text: "One two." });
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  },
);

it.effect("reports a model first-output timeout as a retryable modelTimeout failure", () => {
  let requests = 0;
  const driver = makeSilanLayer(() => {
    requests += 1;
    return requests === 1
      ? Stream.fail(new SilanModelError({ reason: "modelTimeout" }))
      : reply("Back online.");
  });
  return Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    yield* service.createConversation(owner, createInput);
    const accepted = yield* service.appendUserMessage(owner, generatingInput);
    yield* runtime.drain("foreground");
    const before = yield* service.getConversation(owner, {
      conversationId: accepted.conversation.id,
      includeRuns: true,
    });
    assert.include(before.runs?.[0], { status: "failed", failure: "modelTimeout" });
    assert.ok(accepted.runId);
    const retry = yield* service.appendUserMessage(owner, {
      conversationId: accepted.conversation.id,
      commandId: CommandId.make("retry timed out response"),
      expectedRevision: before.conversation.revision,
      continueFromRunId: accepted.runId,
    });
    yield* runtime.drain("foreground");
    assert.notEqual(retry.runId, accepted.runId);
    const after = yield* service.getConversation(owner, {
      conversationId: accepted.conversation.id,
      includeRuns: true,
    });
    assert.include(after.runs?.[0], {
      status: "completed",
      failure: null,
      text: "Back online.",
    });
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});

it.effect.each([
  { name: "modelTimeout", failure: "modelTimeout", tool: undefined, retryable: true },
  { name: "a rate limit", failure: "rateLimited", tool: undefined, retryable: true },
  { name: "a plan activity", failure: "invalidResponse", tool: "updatePlan", retryable: true },
  { name: "a note write", failure: "invalidResponse", tool: "createNote", retryable: false },
] as const)(
  "requeue agrees with isSilanRunRetryable for a run failed by %s",
  ({ failure, tool, retryable }) => {
    let requests = 0;
    const driver = makeSilanLayer(() => {
      requests += 1;
      if (requests === 1) {
        if (failure === "modelTimeout" || failure === "rateLimited")
          return Stream.fail(new SilanModelError({ reason: failure }));
        return tool === "updatePlan"
          ? toolReply("updatePlan", { steps: [{ step: "Check work", status: "done" }] })
          : toolReply("createNote", { title: "A durable note" });
      }
      if (requests === 2 && failure === "invalidResponse") {
        // No completed event, so the run fails as invalidResponse after the
        // tool activity committed.
        return Stream.fromIterable<SilanModelStreamEvent>([
          started,
          { type: "textDelta", text: "One " },
        ]);
      }
      return reply("two.");
    });
    return Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* service.createConversation(owner, createInput);
      const accepted = yield* service.appendUserMessage(owner, generatingInput);
      yield* runtime.drain("foreground");
      const before = yield* service.getConversation(owner, {
        conversationId: accepted.conversation.id,
        includeRuns: true,
      });
      const failedRun = before.runs?.[0];
      assert.ok(failedRun);
      assert.include(failedRun, { status: "failed", failure });
      if (tool) {
        assert.isTrue(
          (failedRun.activity ?? []).some(
            (entry) => entry.kind === (tool === "updatePlan" ? "plan" : "note"),
          ),
        );
      }
      assert.equal(isSilanRunRetryable(failedRun), retryable);
      assert.ok(accepted.runId);
      const retryCommand = service.appendUserMessage(owner, {
        conversationId: accepted.conversation.id,
        commandId: CommandId.make("retry failed response"),
        expectedRevision: before.conversation.revision,
        continueFromRunId: accepted.runId,
      });
      if (!retryable) {
        assert.include(yield* retryCommand.pipe(Effect.flip), {
          _tag: "SilanRunRequestError",
          reason: "invalidContinuation",
        });
        return;
      }
      const retry = yield* retryCommand;
      assert.notEqual(retry.runId, accepted.runId);
      yield* runtime.drain("foreground");
      const after = yield* service.getConversation(owner, {
        conversationId: accepted.conversation.id,
        includeRuns: true,
      });
      assert.include(after.runs?.[0], { status: "completed", failure: null });
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  },
);

it.effect.each([
  { firstOutputTimeoutMs: undefined, expectedMs: 375_000 },
  { firstOutputTimeoutMs: 900_000, expectedMs: 1_200_000 },
] as const)(
  "records the derived wall-clock budget when firstOutputTimeoutMs is %s",
  ({ firstOutputTimeoutMs, expectedMs }) => {
    const driver = makeSilanLayer(
      () => reply("Done."),
      true,
      undefined,
      binding.selection.model,
      undefined,
      firstOutputTimeoutMs,
    );
    return Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* service.createConversation(owner, createInput);
      const accepted = yield* service.appendUserMessage(owner, generatingInput);
      yield* runtime.drain("foreground");
      const after = yield* service.getConversation(owner, {
        conversationId: accepted.conversation.id,
        includeRuns: true,
      });
      assert.equal(after.runs?.[0]?.status, "completed");
      assert.equal(after.runs?.[0]?.usage?.wallClockBudgetMs, expectedMs);
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  },
);

it.effect("keeps usage on a failed run and merges the retry into one entry", () => {
  let requests = 0;
  const driver = makeSilanLayer((request) => {
    requests += 1;
    // Aggregated usage is a run summary field, never part of model context.
    assert.notInclude(JSON.stringify(request.messages), '"kind":"usage"');
    if (requests === 1) {
      return Stream.fromIterable<SilanModelStreamEvent>([
        started,
        {
          type: "toolCallCompleted",
          index: 0,
          toolCallId: "lookup",
          toolName: "searchMemory",
          arguments: { query: "plan" },
        },
        {
          type: "completed",
          finishReason: "tool_calls",
          usage: {
            inputTokens: 10,
            outputTokens: 5,
            totalTokens: 15,
            cachedInputTokens: 4,
            reasoningTokens: 4,
          },
        },
      ]);
    }
    if (requests === 2) {
      // Ends without a completed event, so the run fails as invalidResponse.
      return Stream.fromIterable<SilanModelStreamEvent>([
        started,
        { type: "textDelta", text: "One " },
      ]);
    }
    return reply("two.");
  });
  return Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const sql = yield* SqlClient.SqlClient;
    yield* registerOwner();
    yield* service.createConversation(owner, createInput);
    const accepted = yield* service.appendUserMessage(owner, generatingInput);
    yield* runtime.drain("foreground");
    assert.ok(accepted.runId);
    const before = yield* service.getConversation(owner, {
      conversationId: accepted.conversation.id,
      includeRuns: true,
    });
    assert.include(before.runs?.[0], { status: "failed", failure: "invalidResponse" });
    assert.include(before.runs?.[0]?.usage, {
      modelCalls: 1,
      inputTokens: 10,
      outputTokens: 5,
      cachedInputTokens: 4,
      reasoningTokens: 4,
    });
    const retry = yield* service.appendUserMessage(owner, {
      conversationId: accepted.conversation.id,
      commandId: CommandId.make("retry failed response"),
      expectedRevision: before.conversation.revision,
      continueFromRunId: accepted.runId,
    });
    assert.notEqual(retry.runId, accepted.runId);
    yield* runtime.drain("foreground");
    const after = yield* service.getConversation(owner, {
      conversationId: accepted.conversation.id,
      includeRuns: true,
    });
    assert.include(after.runs?.[0], { status: "completed", failure: null, text: "One two." });
    assert.include(after.runs?.[0]?.usage, {
      modelCalls: 2,
      inputTokens: 10,
      outputTokens: 5,
      cachedInputTokens: 4,
      reasoningTokens: 4,
    });
    const entries = yield* sql<{ count: number }>`
      SELECT count(*) AS count FROM silan_runs r, json_each(r.activity_json)
      WHERE r.run_id = ${retry.runId} AND json_extract(value, '$.kind') = 'usage'
    `;
    assert.equal(entries[0]?.count, 1);
    assert.equal(requests, 3);
  }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
});

it.effect("reconciles a failed terminal commit without repeating the model request", () => {
  let requests = 0;
  const driver = makeSilanLayer(() => {
    requests += 1;
    return reply("Saved once.");
  });
  return Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const runs = yield* SilanRunStore;
    const sql = yield* SqlClient.SqlClient;
    yield* registerOwner();
    yield* service.createConversation(owner, createInput);
    const accepted = yield* service.appendUserMessage(owner, generatingInput);
    assert.ok(accepted.runId);
    yield* sql`
      CREATE TEMP TRIGGER reject_silan_terminal BEFORE UPDATE OF status ON silan_runs
      WHEN NEW.status = 'completed'
      BEGIN SELECT RAISE(ABORT, 'test terminal failure'); END
    `;
    assert.isTrue(Exit.isFailure(yield* Effect.exit(runtime.executeOne("foreground"))));
    assert.include(yield* runs.get(accepted.runId), { status: "running", text: "" });
    const partial = yield* service.getConversation(owner, {
      conversationId: accepted.conversation.id,
      includeRuns: true,
    });
    assert.equal(partial.runs?.[0]?.text, "Saved once.");
    yield* sql`DROP TRIGGER reject_silan_terminal`;
    assert.isTrue(yield* runtime.executeOne("foreground"));
    assert.isFalse(yield* runtime.executeOne("foreground"));
    const run = yield* runs.get(accepted.runId);
    assert.equal(run?.status, "completed");
    assert.equal(run?.text, "Saved once.");
    assert.equal(run?.sequence, 4);
    assert.equal(requests, 1);
    assert.ok(
      (yield* service.appendUserMessage(owner, {
        ...generatingInput,
        expectedRevision: accepted.conversation.revision,
        commandId: CommandId.make("following run"),
      })).runId,
    );
  }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
});

it.effect("accepts a 2,000-character Chinese message with the default context window", () => {
  const content = "请继续整理会议中的记录和决定。".repeat(143);
  const requests: SilanModelRequest[] = [];
  const driver = makeSilanLayer((request) => {
    requests.push(request);
    return reply("收到。");
  });
  return Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    yield* registerOwner();
    const accepted = yield* service.createConversation(owner, {
      ...createInput,
      initialMessage: { content, runRequest: { materials: [] } },
    });
    assert.ok(accepted.runId);
    yield* runtime.drain("foreground");
    assert.equal(requests[0]?.messages.at(-1)?.content, content);
    const runs = yield* SilanRunStore;
    assert.include(yield* runs.get(accepted.runId), { status: "completed", text: "收到。" });
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});

it.effect.each([20_480, 128_000])(
  "bounds a 32 KiB inspection by the configured context window (%s)",
  (window) => {
    const pageSize = 2_048;
    const text = '"x'.repeat(16_384);
    const offsets: number[] = [];
    let requests = 0;
    let compactedPages = false;
    let recallId: string | undefined;
    const driver = makeSilanLayer(
      (request) => {
        requests += 1;
        assert.isAtMost(
          estimateSilanInput(request.messages, request.tools) + (request.maxTokens ?? 0),
          window,
        );
        const materialId =
          /"materialId":"([^"]+)"/u.exec(dynamicContextText(request.messages))?.[1] ?? "";
        assert.notEqual(materialId, "");
        const pages = request.messages.flatMap((message) =>
          message.role === "tool" ? [JSON.parse(message.content)] : [],
        );
        const compacted = request.messages
          .filter(
            ({ role, content }) => role === "system" && content?.includes('"compactedToolResults"'),
          )
          .flatMap(({ content }) => JSON.parse(content ?? "{}").compactedToolResults);
        if (compacted.length > 0) {
          compactedPages = true;
          assert.match(compacted[0].argumentsDigest, /^[a-f0-9]{16}$/u);
          assert.equal(compacted[0].tool, "inspectMaterial");
          assert.isAbove(compacted[0].resultTokens, 1_000);
          assert.isString(compacted[0].id);
        }
        if (recallId) {
          assert.include(pages.at(-1)?.text, '"x');
          return reply("Read all the pages.");
        }
        const lastPage = pages.at(-1);
        if (lastPage?.nextOffset === null) {
          if (!compactedPages) return reply("Read all the pages.");
          recallId = compacted[0].id;
          return toolReply("recallToolResult", { id: recallId! });
        }
        const offset = lastPage?.nextOffset ?? 0;
        offsets.push(offset);
        assert.equal(offset, (requests - 1) * pageSize);
        return Stream.make<ReadonlyArray<SilanModelStreamEvent>>(
          started,
          {
            type: "toolCallCompleted",
            index: 0,
            toolName: "inspectMaterial",
            toolCallId: `inspect-${requests}`,
            arguments: { materialId, offset, limit: pageSize },
          },
          { type: "completed", finishReason: "tool_calls" },
        );
      },
      true,
      window,
    );
    return Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const runs = yield* SilanRunStore;
      yield* service.createConversation(owner, createInput);
      const accepted = yield* service.appendUserMessage(owner, {
        ...generatingInput,
        content: "Inspect the material.",
        runRequest: { materials: [{ name: "material.txt", text }] },
      });
      assert.ok(accepted.runId);
      yield* runtime.drain("foreground");
      const run = yield* runs.get(accepted.runId);
      assert.include(run, { status: "completed", failure: null, text: "Read all the pages." });
      assert.equal(requests, 18);
      assert.isTrue(compactedPages);
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  },
);

it.effect("keeps in-use material pages through compaction and recalls each result once", () => {
  const pageSize = 2_048;
  const window = 20_480;
  const text = "ab".repeat(8_192);
  const plan: ReadonlyArray<readonly [string, SilanModelToolCall["arguments"]]> = [
    ["inspectMaterial", { offset: 0, limit: pageSize }],
    ["inspectMaterial", { offset: 2_048, limit: pageSize }],
    ["inspectMaterial", { offset: 4_096, limit: pageSize }],
    ["searchMemory", { query: "unrelated" }],
    ["inspectMaterial", { offset: 6_144, limit: pageSize }],
    ["inspectMaterial", { offset: 8_192, limit: pageSize }],
    ["inspectMaterial", { offset: 10_240, limit: pageSize }],
    ["inspectMaterial", { offset: 12_288, limit: pageSize }],
    ["inspectMaterial", { offset: 14_336, limit: pageSize }],
    ["recallToolResult", { id: "r0.0", offset: 0 }],
    ["recallToolResult", { id: "r0.0", offset: 512 }],
    ["recallToolResult", { id: "r0.0", offset: 1_024 }],
    ["recallToolResult", { id: "r0.0", offset: 1_536 }],
    ["recallToolResult", { id: "r0.0", offset: 2_048 }],
    ["recallToolResult", { id: "r0.0" }],
    ["recallToolResult", { id: "r8.0" }],
  ];
  let requests = 0;
  const compacted: { id: string; tool: string }[] = [];
  const results: Record<string, unknown>[] = [];
  const driver = makeSilanLayer(
    (request) => {
      requests += 1;
      assert.isAtMost(
        estimateSilanInput(request.messages, request.tools) + (request.maxTokens ?? 0),
        window,
      );
      const materialId =
        /"materialId":"([^"]+)"/u.exec(dynamicContextText(request.messages))?.[1] ?? "";
      assert.notEqual(materialId, "");
      const last = request.messages.at(-1);
      if (last?.role === "tool") results.push(JSON.parse(last.content));
      for (const entry of request.messages
        .filter(
          ({ role, content }) => role === "system" && content?.includes('"compactedToolResults"'),
        )
        .flatMap(({ content }) => JSON.parse(content ?? "{}").compactedToolResults)) {
        if (!compacted.some((seen) => seen.id === entry.id)) compacted.push(entry);
      }
      const step = plan[requests - 1];
      if (step === undefined) return reply("Cleaned the rows.");
      const [toolName, args] = step;
      return toolReply(toolName, toolName === "inspectMaterial" ? { ...args, materialId } : args);
    },
    true,
    window,
  );
  return Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const runs = yield* SilanRunStore;
    yield* service.createConversation(owner, createInput);
    const accepted = yield* service.appendUserMessage(owner, {
      ...generatingInput,
      content: "Inspect the material.",
      runRequest: { materials: [{ name: "material.txt", text }] },
    });
    assert.ok(accepted.runId);
    yield* runtime.drain("foreground");
    const run = yield* runs.get(accepted.runId);
    assert.include(run, { status: "completed", failure: null, text: "Cleaned the rows." });
    assert.equal(requests, plan.length + 1);
    // The mid-paging searchMemory result is compactable, so it leaves before
    // any page of the material still being read; after that the pages yield in
    // read order once only protected results remain.
    assert.deepEqual(
      compacted.slice(0, 2).map(({ id, tool }) => [id, tool]),
      [
        ["r3.0", "searchMemory"],
        ["r0.0", "inspectMaterial"],
      ],
    );
    const pageOrder = compacted
      .filter(({ tool }) => tool === "inspectMaterial")
      .map(({ id }) => Number(id.slice(1, id.indexOf("."))));
    assert.deepEqual(
      pageOrder,
      [...pageOrder].sort((a, b) => a - b),
    );
    // Each compacted result is recalled exactly once; a second recall and a
    // recall of a result still in context answer with short status results.
    assert.equal(results[14]?.status, "alreadyRecalled");
    assert.equal(results[15]?.status, "inContext");
    assert.notProperty(results[15] ?? {}, "text");
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});

it.effect("inspects only explicit file snapshots and same-conversation revision references", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const scratch = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "silan-materials-" }),
    );
    const directory = path.join(scratch, "workspace");
    yield* fs.makeDirectory(directory);
    const document = path.join(directory, "plan.txt");
    yield* fs.writeFileString(document, "Original east hall.");
    yield* fs.writeFileString(path.join(directory, ".env"), "secret");
    yield* fs.writeFileString(path.join(scratch, "outside.txt"), "outside");
    yield* fs.symlink(path.join(scratch, "outside.txt"), path.join(directory, "escape.txt"));
    yield* fs.symlink(scratch, path.join(directory, "parent"));
    let requestCount = 0;
    const driver = makeSilanLayer((request) => {
      requestCount += 1;
      const result = request.messages.find(({ role }) => role === "tool");
      if (result) {
        assert.include(result.content, "Original east hall.");
        assert.notInclude(result.content, directory);
        return reply("East hall.");
      }
      const materialId =
        /"materialId":"([^"]+)"/u.exec(dynamicContextText(request.messages))?.[1] ?? "";
      assert.notEqual(materialId, "");
      return Stream.fromIterable<SilanModelStreamEvent>([
        started,
        {
          type: "toolCallCompleted",
          index: 0,
          toolName: "inspectMaterial",
          toolCallId: "read",
          arguments: { materialId, limit: 512 },
        },
        { type: "completed", finishReason: "tool_calls" },
      ]);
    });
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const store = yield* SilanStore.SilanStore;
      const config = yield* ServerConfig.ServerConfig;
      yield* registerOwner();
      yield* service.createConversation(owner, createInput);
      yield* fs.writeFileString(path.join(config.stateDir, "internal.txt"), "internal");
      yield* fs.writeFileString(path.join(directory, "big.txt"), "中".repeat(12_000));
      for (const file of [
        { directory, relativePath: "../outside.txt" },
        { directory, relativePath: document },
        { directory, relativePath: "escape.txt" },
        { directory, relativePath: "parent/outside.txt" },
        { directory: path.join(directory, "parent"), relativePath: "outside.txt" },
        { directory, relativePath: ".env" },
        { directory, relativePath: "missing.txt" },
        { directory, relativePath: "big.txt" },
        { directory: "//host/share", relativePath: "plan.txt" },
        { directory: config.stateDir, relativePath: "internal.txt" },
      ]) {
        const request = { materials: [], workspaceFiles: [file] };
        const rejected = yield* service
          .appendUserMessage(owner, {
            ...generatingInput,
            runRequest: request,
          })
          .pipe(Effect.flip);
        assert.equal(rejected._tag, "SilanRunRequestError");
        if (rejected._tag === "SilanRunRequestError")
          assert.equal(rejected.reason, "invalidMaterials");
      }
      const request = { materials: [], workspaceFiles: [{ directory, relativePath: "plan.txt" }] };
      const input = { ...generatingInput, runRequest: request };
      const accepted = yield* service.appendUserMessage(owner, input);
      assert.ok(accepted.runId);
      yield* fs.remove(document);
      assert.deepEqual(yield* service.appendUserMessage(owner, input), accepted);
      yield* runtime.drain("foreground");
      const detail = yield* service.getConversation(owner, {
        conversationId: accepted.conversation.id,
        includeRuns: true,
        includeMaterialReferences: true,
      });
      const run = detail.runs?.find(({ id }) => id === accepted.runId);
      assert.equal(run?.text, "East hall.");
      assert.ok(run?.materials?.[0]);
      const { materialId, revision } = run.materials[0];
      const ref = { runId: accepted.runId, materialId, revision };
      const referenceRequest = { materials: [], materialReferences: [ref] };
      const next = {
        ...generatingInput,
        commandId: CommandId.make("reference prior snapshot"),
        expectedRevision: accepted.conversation.revision,
        runRequest: referenceRequest,
      };
      const other = yield* service.createConversation(owner, {
        commandId: CommandId.make("other"),
      });
      for (const invalid of [
        {
          ...next,
          conversationId: other.conversation.id,
          expectedRevision: other.conversation.revision,
        },
        {
          ...next,
          runRequest: { materials: [], materialReferences: [{ ...ref, revision: revision + 1 }] },
        },
      ]) {
        const rejected = yield* service.appendUserMessage(owner, invalid).pipe(Effect.flip);
        assert.equal(rejected._tag, "SilanRunRequestError");
        if (rejected._tag === "SilanRunRequestError")
          assert.equal(rejected.reason, "invalidMaterials");
      }
      const referenced = yield* service.appendUserMessage(owner, next);
      assert.ok(referenced.runId);
      yield* runtime.drain("foreground");
      assert.equal(requestCount, 4);
      yield* store.bumpScopeContextEpoch(owner);
      const rejected = yield* service
        .appendUserMessage(owner, {
          ...next,
          commandId: CommandId.make("reference revoked snapshot"),
          expectedRevision: referenced.conversation.revision,
        })
        .pipe(Effect.flip);
      assert.equal(rejected._tag, "SilanRunRequestError");
      if (rejected._tag === "SilanRunRequestError")
        assert.equal(rejected.reason, "invalidMaterials");
    }).pipe(
      Effect.provide(
        driver.pipe(
          Layer.provide(SqlitePersistence.layerMemory),
          Layer.provideMerge(ServerConfig.layerTest(directory, path.join(scratch, "state"))),
        ),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("recalls active owner context across conversations without a lexical match", () => {
  const requests: SilanModelRequest[] = [];
  const driver = makeSilanLayer((request) => {
    requests.push(request);
    return reply("Of course.");
  });
  return Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    yield* registerOwner();
    const created = yield* service.createConversation(owner, createInput);
    assert.ok(created.message);
    for (const [scopeKind, body] of [
      ["global", "Keep answers concise"],
      ["conversation", "Local context only"],
    ] as const) {
      yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make(body),
        change: {
          action: "record",
          scope:
            scopeKind === "global"
              ? { kind: "global" }
              : { kind: "conversation", conversationId: created.conversation.id },
          kind: "preference",
          body,
        },
      });
    }
    yield* registerOwner(otherOwner);
    yield* service.createConversation(otherOwner, {
      commandId: CommandId.make("follow up without terms"),
      initialMessage: { content: "Continue that thing.", runRequest: { materials: [] } },
    });
    const runtime = yield* SilanRuntime;
    yield* runtime.drain("foreground");
    const context = dynamicContextText(requests[0]?.messages);
    assert.include(context, "Keep answers concise");
    assert.notInclude(context, "Local context only");
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});
