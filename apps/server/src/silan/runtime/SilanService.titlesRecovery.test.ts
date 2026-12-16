import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import { CommandId } from "@t3tools/contracts";
import { SilanRevision } from "@t3tools/contracts/silan/domain";
import {
  SilanModelError,
  type SilanModelRequest,
  type SilanModelStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { SilanOutbox } from "../foundation/SilanOutbox.ts";
import { SilanRunStore } from "../foundation/SilanRunStore.ts";
import { SilanRuntime } from "./SilanRuntime.ts";
import * as SilanStore from "../foundation/SilanStore.ts";
import * as SilanService from "./SilanService.ts";
import { SilanRunControl } from "./SilanRunControl.ts";

import {
  appendInput,
  createInput,
  dynamicContextJson,
  dynamicContextText,
  generatingInput,
  makeSilanLayer,
  memoryLayer,
  otherOwner,
  owner,
  registerOwner,
  reply,
  started,
  toolReply,
} from "./SilanService.testkit.ts";

it.effect(
  "commits one title receipt, streams the revision, and rejects stale or reused commands",
  () =>
    Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      yield* registerOwner();
      yield* registerOwner(otherOwner);
      const { conversation } = yield* service.createConversation(owner, createInput);
      const ready = yield* Deferred.make<void>();
      const subscription = yield* service.subscribe(otherOwner, { afterSequence: 1 }).pipe(
        Stream.tap((event) =>
          event.type === "snapshot" ? Deferred.succeed(ready, undefined) : Effect.void,
        ),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped,
      );
      const title = {
        commandId: CommandId.make("rename"),
        conversationId: conversation.id,
        expectedRevision: conversation.revision,
        title: "A verified title",
      };
      yield* Deferred.await(ready);
      yield* service.setConversationTitle(owner, title);
      const observed = yield* service.getConversation(otherOwner, {
        conversationId: conversation.id,
      });
      assert.equal(observed.conversation.title, title.title);
      assert.equal(observed.conversation.revision, 2);
      assert.equal(observed.sequence, 2);
      const [, event] = yield* Fiber.join(subscription);
      assert.include(event, { type: "conversationUpdated", sequence: 2 });
      assert.deepEqual(
        event?.type === "conversationUpdated" && event.conversation,
        observed.conversation,
      );
      const replay = yield* service.setConversationTitle(otherOwner, title);
      assert.deepEqual(replay.conversation, observed.conversation);
      assert.equal(replay.receipt.operation, "setConversationTitle");
      const conflict = yield* service
        .setConversationTitle(owner, {
          ...title,
          commandId: CommandId.make("stale rename"),
          title: "Stale",
        })
        .pipe(Effect.flip);
      assert.include(conflict, {
        _tag: "SilanRevisionConflictError",
        expectedRevision: SilanRevision.make(1),
        actualRevision: SilanRevision.make(2),
      });
      const reused = yield* service
        .setConversationTitle(owner, {
          ...title,
          title: "Different request",
        })
        .pipe(Effect.flip);
      assert.equal(reused._tag, "SilanCommandConflictError");
      assert.deepEqual(
        yield* service.getConversation(otherOwner, { conversationId: conversation.id }),
        observed,
      );
    }).pipe(Effect.provide(memoryLayer)),
);

it.effect("lets Silan rename a generated title and protects titles set by the owner", () =>
  Effect.gen(function* () {
    const requests: SilanModelRequest[] = [];
    const driver = makeSilanLayer((request) => {
      requests.push(request);
      if (request.messages.some(({ role }) => role === "tool")) return reply("Done.");
      const revision = (dynamicContextJson(request.messages).conversation as { revision: number })
        .revision;
      if (requests.length > 1) {
        return Stream.make<ReadonlyArray<SilanModelStreamEvent>>(
          started,
          {
            type: "toolCallCompleted",
            toolCallId: "another-title",
            toolName: "setConversationTitle",
            index: 0,
            arguments: { title: "Another title by Silan", expectedRevision: revision },
          },
          { type: "completed", finishReason: "tool_calls" },
        );
      }
      return Stream.make<ReadonlyArray<SilanModelStreamEvent>>(
        started,
        {
          type: "toolCallCompleted",
          toolCallId: "rename",
          toolName: "setConversationTitle",
          index: 0,
          arguments: { title: "Renamed by Silan", expectedRevision: 2 },
        },
        {
          type: "toolCallCompleted",
          toolCallId: "stale",
          toolName: "setConversationTitle",
          index: 1,
          arguments: { title: "Stale title", expectedRevision: 2 },
        },
        { type: "completed", finishReason: "tool_calls" },
      );
    });
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* registerOwner();
      yield* service.createConversation(owner, createInput);
      const accepted = yield* service.appendUserMessage(owner, {
        ...appendInput,
        content: "Rename this conversation to Renamed by Silan.",
        runRequest: { materials: [] },
      });
      assert.isTrue(yield* runtime.executeOne("foreground"));
      const observed = yield* service.getConversation(owner, {
        conversationId: accepted.conversation.id,
        includeRuns: true,
      });
      assert.equal(observed.conversation.title, "Renamed by Silan");
      assert.equal(observed.conversation.revision, 3);
      assert.equal(observed.runs?.[0]?.status, "completed");
      assert.deepEqual(observed.runs?.[0]?.activity, [
        { kind: "title", title: "Renamed by Silan" },
        {
          kind: "tool",
          tool: "setConversationTitle",
          error: "SilanRevisionConflictError",
          durationMs: 0,
        },
      ]);
      const [first, second] = requests;
      assert.ok(first && second);
      assert.deepEqual(first.tools, second.tools);
      assert.deepEqual(first.messages[0], second.messages[0]);
      assert.deepEqual(dynamicContextJson(first.messages).conversation, {
        conversationId: accepted.conversation.id,
        title: createInput.title,
        revision: 2,
      });
      assert.deepEqual(dynamicContextJson(second.messages).conversation, {
        conversationId: accepted.conversation.id,
        title: "Renamed by Silan",
        revision: 3,
      });
      assert.deepEqual(
        second.messages.flatMap((message) =>
          message.role === "tool" ? [JSON.parse(message.content)] : [],
        ),
        [
          { title: "Renamed by Silan", revision: 3 },
          { error: "SilanRevisionConflictError", expectedRevision: 2, actualRevision: 3 },
        ],
      );
      const renameAgain = yield* service.appendUserMessage(owner, {
        ...generatingInput,
        commandId: CommandId.make("rename generated title"),
        expectedRevision: observed.conversation.revision,
      });
      assert.isTrue(yield* runtime.executeOne("foreground"));
      const retitled = yield* service.getConversation(owner, {
        conversationId: renameAgain.conversation.id,
      });
      assert.equal(retitled.conversation.title, "Another title by Silan");
      const custom = yield* service.setConversationTitle(owner, {
        commandId: CommandId.make("custom title"),
        conversationId: retitled.conversation.id,
        expectedRevision: retitled.conversation.revision,
        title: "My title",
      });
      const protectedRun = yield* service.appendUserMessage(owner, {
        ...generatingInput,
        commandId: CommandId.make("attempt to replace custom title"),
        expectedRevision: custom.conversation.revision,
      });
      assert.isTrue(yield* runtime.executeOne("foreground"));
      const preserved = yield* service.getConversation(owner, {
        conversationId: protectedRun.conversation.id,
      });
      assert.equal(preserved.conversation.title, "My title");
      assert.equal(preserved.conversation.revision, protectedRun.conversation.revision);
      assert.deepEqual(
        requests
          .at(-1)
          ?.messages.flatMap((message) =>
            message.role === "tool" ? [JSON.parse(message.content)] : [],
          ),
        [{ error: "customTitle" }],
      );
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect(
  "auto-titles an untitled topic after the first reply without overwriting existing or custom titles",
  () =>
    Effect.gen(function* () {
      const titleRequests: SilanModelRequest[] = [];
      let titleInFlight: Deferred.Deferred<void> | undefined;
      let finishTitle: Deferred.Deferred<void> | undefined;
      let nextTitleReply = '{"title":"构建巡检 Bot","needsRefinement":false}';
      const driver = makeSilanLayer((request) => {
        if (!request.tools?.length) {
          titleRequests.push(request);
          const startedGate = titleInFlight;
          const releaseGate = finishTitle;
          const payload = nextTitleReply;
          if (startedGate && releaseGate) {
            return Stream.unwrap(
              Deferred.succeed(startedGate, undefined).pipe(
                Effect.andThen(Deferred.await(releaseGate)),
                Effect.as(reply(payload)),
              ),
            );
          }
          return reply(payload);
        }
        return reply("好的，我来起草构建巡检 Bot。");
      });
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();

        const created = yield* service.createConversation(owner, {
          commandId: CommandId.make("auto-title-create"),
          initialMessage: {
            content: "请帮我起草一张 Silan Bot 提案，负责每天早上巡检构建失败。",
            runRequest: {
              materials: [],
              model: "topic-fast-model",
              reasoningEffort: "high",
            },
          },
        });
        assert.isNull(created.conversation.title);

        const ready = yield* Deferred.make<void>();
        const updates = yield* service.subscribe(owner, {}).pipe(
          Stream.tap((event) =>
            event.type === "snapshot" ? Deferred.succeed(ready, undefined) : Effect.void,
          ),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* Deferred.await(ready);

        assert.isTrue(yield* runtime.executeOne("foreground"));
        assert.isTrue(yield* runtime.executeOne("title"));

        const titled = yield* service.getConversation(owner, {
          conversationId: created.conversation.id,
          includeRuns: true,
        });
        assert.equal(titled.conversation.title, "构建巡检 Bot");
        assert.deepEqual(titled.runs?.[0]?.activity, [{ kind: "title", title: "构建巡检 Bot" }]);
        const [, updatedEvent] = yield* Fiber.join(updates);
        assert.include(updatedEvent, { type: "conversationUpdated" });
        assert.equal(
          updatedEvent?.type === "conversationUpdated" ? updatedEvent.conversation.title : null,
          "构建巡检 Bot",
        );
        assert.lengthOf(titleRequests, 1);
        assert.equal(titleRequests[0]?.selection.model, "topic-fast-model");
        assert.equal(titleRequests[0]?.reasoningEffort, "minimal");
        assert.include(titleRequests[0]?.messages[0]?.content ?? "", "Conversation:\nUSER:");

        // Already-titled conversation does not trigger auto-title.
        const preset = yield* service.createConversation(owner, {
          commandId: CommandId.make("auto-title-preset"),
          title: "已有标题",
          initialMessage: { content: "你好", runRequest: { materials: [] } },
        });
        assert.isTrue(yield* runtime.executeOne("foreground"));
        assert.isFalse(yield* runtime.executeOne("title"));
        const presetObserved = yield* service.getConversation(owner, {
          conversationId: preset.conversation.id,
        });
        assert.equal(presetObserved.conversation.title, "已有标题");
        assert.lengthOf(titleRequests, 1);

        // User manual rename racing with an in-flight auto-title is never overwritten.
        titleInFlight = yield* Deferred.make<void>();
        finishTitle = yield* Deferred.make<void>();
        nextTitleReply = '{"title":"自动标题不应覆盖","needsRefinement":false}';
        const raced = yield* service.createConversation(owner, {
          commandId: CommandId.make("auto-title-race"),
          initialMessage: { content: "帮我整理东京行程", runRequest: { materials: [] } },
        });
        assert.isTrue(yield* runtime.executeOne("foreground"));
        const titleFiber = yield* runtime.executeOne("title").pipe(Effect.forkScoped);
        yield* Deferred.await(titleInFlight);
        yield* service.setConversationTitle(owner, {
          commandId: CommandId.make("user-manual-rename-race"),
          conversationId: raced.conversation.id,
          expectedRevision: raced.conversation.revision,
          title: "用户手动命名",
        });
        yield* Deferred.succeed(finishTitle, undefined);
        assert.isTrue(yield* Fiber.join(titleFiber));
        const racedObserved = yield* service.getConversation(owner, {
          conversationId: raced.conversation.id,
          includeRuns: true,
        });
        assert.equal(racedObserved.conversation.title, "用户手动命名");
        assert.isUndefined(racedObserved.runs?.[0]?.activity);
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect("silently drops failed auto-title attempts without affecting the conversation", () =>
  Effect.gen(function* () {
    const driver = makeSilanLayer((request) =>
      request.tools?.length
        ? reply("First reply.")
        : Stream.fail(new SilanModelError({ reason: "transportError" })),
    );
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* registerOwner();
      const created = yield* service.createConversation(owner, {
        commandId: CommandId.make("auto-title-fail"),
        initialMessage: { content: "帮我查个问题", runRequest: { materials: [] } },
      });
      assert.isTrue(yield* runtime.executeOne("foreground"));
      assert.isTrue(yield* runtime.executeOne("title"));

      const afterFirst = yield* service.getConversation(owner, {
        conversationId: created.conversation.id,
        includeRuns: true,
      });
      assert.isNull(afterFirst.conversation.title);
      assert.equal(afterFirst.runs?.[0]?.status, "completed");
      assert.equal(afterFirst.runs?.[0]?.text, "First reply.");
      assert.isUndefined(afterFirst.runs?.[0]?.activity);

      yield* service.appendUserMessage(owner, {
        commandId: CommandId.make("auto-title-fail-followup"),
        conversationId: created.conversation.id,
        expectedRevision: afterFirst.conversation.revision,
        content: "继续说说细节",
        runRequest: { materials: [] },
      });
      assert.isTrue(yield* runtime.executeOne("foreground"));
      assert.isFalse(yield* runtime.executeOne("title"));
      const afterSecond = yield* service.getConversation(owner, {
        conversationId: created.conversation.id,
        includeRuns: true,
      });
      assert.isNull(afterSecond.conversation.title);
      assert.equal(afterSecond.runs?.[1]?.status, "completed");
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect(
  "drains queued work on restart and continues interrupted work from the saved partial reply",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "silan-runs-reopen-" });
      const db = path.join(directory, "silan.sqlite");
      const requests: SilanModelRequest[] = [];
      const storage = (model: string) =>
        makeSilanLayer(
          (request) => {
            requests.push(request);
            return reply("Done");
          },
          true,
          undefined,
          model,
        ).pipe(Layer.provide(SqlitePersistence.layerFromPath(db)));
      const { job, queued } = yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const outbox = yield* SilanOutbox;
        const runs = yield* SilanRunStore;
        yield* registerOwner();
        yield* service.createConversation(owner, createInput);
        yield* registerOwner(otherOwner);
        const first = yield* service.appendUserMessage(owner, generatingInput);
        const queued = yield* service.createConversation(owner, {
          commandId: CommandId.make("queued retry"),
          initialMessage: { content: "A separate conversation", runRequest: { materials: [] } },
        });
        const job = yield* outbox.transaction(
          Effect.gen(function* () {
            const job = yield* outbox.claim("foreground");
            assert.ok(job);
            assert.equal(job.runId, first.runId);
            assert.isTrue(yield* runs.start(job.runId, job.lease));
            assert.isTrue(yield* runs.append(job.runId, job.lease, "Kept partial text"));
            const run = yield* runs.get(job.runId);
            assert.ok(run);
            assert.equal(yield* runs.reserveTextSequence(run, 8), 3);
            return job;
          }),
        );
        return { job, queued };
      }).pipe(Effect.provide(storage("before-restart")));

      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const runs = yield* SilanRunStore;
        const outbox = yield* SilanOutbox;
        const store = yield* SilanStore.SilanStore;
        yield* runtime.recover;
        yield* runtime.recover;
        assert.isFalse(yield* outbox.owns(job));
        assert.isFalse(yield* runs.append(job.runId, job.lease, "Late"));
        assert.isFalse(yield* runs.settle(job.runId, job.lease, "completed", null));
        const reopened = yield* service.getConversation(otherOwner, {
          conversationId: createInput.conversationId,
          includeRuns: true,
        });
        assert.equal(reopened.runs?.[0]?.text, "Kept partial text");
        assert.equal(reopened.runs?.[0]?.status, "interrupted");
        assert.equal(reopened.runSequence, 12);
        const [resumed] = yield* service
          .subscribeRuns(otherOwner, {
            conversationId: createInput.conversationId,
            afterSequence: 5,
          })
          .pipe(Stream.take(1), Stream.runCollect);
        assert.include(resumed, { type: "snapshot", sequence: 12, reset: true });
        const queuedRunId = queued.runId;
        assert.ok(queuedRunId);
        yield* runtime.drain("foreground");
        assert.include(yield* runs.get(queuedRunId), { status: "completed", text: "Done" });
        assert.lengthOf(requests, 1);
        assert.equal(requests[0]?.selection.model, "after-restart");
        const reset = yield* service
          .subscribeRuns(otherOwner, {
            conversationId: createInput.conversationId,
            afterSequence: 90,
          })
          .pipe(Stream.take(1), Stream.runCollect);
        assert.equal(reset[0]?.type, "snapshot");
        assert.isTrue(reset[0]?.type === "snapshot" && reset[0].reset);
        const request = {
          conversationId: createInput.conversationId,
          commandId: CommandId.make("continue after restart"),
          expectedRevision: reopened.conversation.revision,
          continueFromRunId: job.runId,
        };
        const crossConversation = yield* service
          .appendUserMessage(otherOwner, { ...request, continueFromRunId: queuedRunId })
          .pipe(Effect.flip);
        assert.equal(crossConversation._tag, "SilanRunRequestError");
        yield* outbox.enqueue("summary", request.conversationId, job.runId);
        yield* store.bumpScopeContextEpoch(owner);
        const continuation = yield* service.appendUserMessage(otherOwner, request);
        assert.ok(continuation.runId);
        assert.notEqual(continuation.runId, job.runId);
        assert.equal(continuation.message.id, reopened.runs?.[0]?.inputMessageId);
        assert.isUndefined(yield* runs.get(job.runId));
        assert.equal(continuation.conversation.messageCount, reopened.conversation.messageCount);
        assert.deepEqual(yield* service.appendUserMessage(otherOwner, request), continuation);
        assert.isFalse(yield* runtime.executeOne("summary"));
        const queuedEvents = yield* runs.replay(
          { ...reopened.conversation, conversationId: request.conversationId },
          reopened.runSequence ?? 0,
        );
        assert.deepEqual(
          queuedEvents.map(
            (event) => event.type === "runUpdated" && [event.run.id, event.run.status],
          ),
          [[continuation.runId, "queued"]],
        );
        assert.isTrue(yield* runtime.executeOne("foreground"));
        const run = yield* runs.get(continuation.runId);
        assert.equal(run?.status, "completed");
        assert.equal(run?.text, "Kept partial textDone");
        assert.equal(requests[1]?.selection.model, "after-restart");
        const messages = requests[1]?.messages ?? [];
        assert.deepEqual(messages.slice(-2), [
          { role: "user", content: generatingInput.content },
          { role: "assistant", content: "Kept partial text" },
        ]);
        assert.include(dynamicContextText(messages), "plan.md");
        assert.include(dynamicContextText(messages), '"continuingPartialReply":true');
        assert.isFalse(yield* runtime.executeOne("foreground"));
      }).pipe(Effect.provide(storage("after-restart")));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each(["intent", "executing", "committed", "result", "worker shutdown"] as const)(
  "recovers a Notes write interrupted at %s and continues without a duplicate write",
  (boundary) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "silan-action-restart-" });
      const db = SqlitePersistence.layerFromPath(path.join(directory, "silan.sqlite"));
      const parked = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const late = yield* Deferred.make<string | undefined>();
      const args = { title: "A durable note" };
      const committed =
        boundary === "committed" || boundary === "result" || boundary === "worker shutdown";
      const recoveredResults: unknown[] = [];
      const storage = (before: boolean) =>
        makeSilanLayer(
          (request) => {
            const last = request.messages.at(-1);
            if (last?.role !== "tool") return toolReply("createNote", args);
            if (before && boundary === "result") {
              return Stream.unwrap(
                Deferred.succeed(parked, undefined).pipe(
                  Effect.andThen(Deferred.await(release)),
                  Effect.as(reply("Old result")),
                ),
              );
            }
            if (!before) {
              recoveredResults.push(JSON.parse(last.content));
              if (committed && recoveredResults.length < 3) return toolReply("createNote", args);
            }
            return reply("Done");
          },
          true,
          undefined,
          undefined,
          before
            ? (service) => ({
                ...service,
                createRunNote: (job, run, input) => {
                  const write = service.createRunNote(job, run, input);
                  if (boundary === "executing") {
                    return Deferred.succeed(parked, undefined).pipe(
                      Effect.andThen(Deferred.await(release)),
                      Effect.andThen(write),
                      Effect.tapError((error) => Deferred.succeed(late, error._tag)),
                    );
                  }
                  return committed && boundary !== "result"
                    ? write.pipe(
                        Effect.tap(() =>
                          Deferred.succeed(parked, undefined).pipe(Effect.andThen(Effect.never)),
                        ),
                      )
                    : write;
                },
              })
            : undefined,
        ).pipe(Layer.provideMerge(db));

      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const outbox = yield* SilanOutbox;
        const runs = yield* SilanRunStore;
        yield* registerOwner();
        yield* service.createConversation(owner, createInput);
        const { runId } = yield* service.appendUserMessage(owner, generatingInput);
        assert.ok(runId);
        if (boundary === "intent") {
          const control = yield* SilanRunControl;
          const job = yield* outbox.claim("foreground");
          assert.ok(job);
          assert.isTrue(yield* runs.start(job.runId, job.lease));
          const run = yield* runs.get(runId);
          assert.ok(run);
          yield* control.prepareAction(job, run, {
            commandId: CommandId.make("recorded-only"),
            tool: "createNote",
            arguments: args,
            target: [args.title],
            expectedRevision: null,
          });
        } else {
          const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
          yield* Deferred.await(parked);
          if (boundary === "worker shutdown") {
            yield* Fiber.interrupt(worker);
            assert.equal((yield* runs.get(runId))?.status, "interrupted");
          }
        }

        yield* Effect.gen(function* () {
          const runtime = yield* SilanRuntime;
          const service = yield* SilanService.SilanService;
          const sql = yield* SqlClient.SqlClient;
          expect(yield* sql`SELECT state FROM silan_action_journal`).toEqual([
            { state: committed ? "committed" : boundary === "intent" ? "pending" : "executing" },
          ]);
          yield* runtime.recover;
          const read = () =>
            service.getConversation(owner, {
              conversationId: createInput.conversationId,
              includeRuns: true,
            });
          const interrupted = yield* read();
          yield* runtime.recover;
          assert.equal((yield* read()).runSequence, interrupted.runSequence);
          const recovered = { committed: Number(committed), retried: 0, unknown: 0 };
          expect(interrupted.runs?.[0]).toMatchObject({
            status: "interrupted",
            recovered,
            activity: expect.arrayContaining([{ kind: "recovery", recovered }]),
          });
          expect(yield* sql`SELECT state FROM silan_action_journal`).toEqual([
            { state: committed ? "committed" : "notStarted" },
          ]);
          if (boundary === "result") yield* Deferred.succeed(release, undefined);
          assert.isFalse(yield* runtime.executeOne("foreground"));
          const request = {
            commandId: CommandId.make("continue the interrupted note"),
            conversationId: createInput.conversationId,
            expectedRevision: interrupted.conversation.revision,
            continueFromRunId: runId,
          };
          const continued = yield* service.appendUserMessage(owner, request);
          assert.deepEqual(yield* service.appendUserMessage(owner, request), continued);
          assert.isTrue(yield* runtime.executeOne("foreground"));
          expect(recoveredResults).toMatchObject(
            committed
              ? [{ recovery: "committed" }, { recovery: "committed" }, { recovery: "committed" }]
              : [{ revision: 1 }],
          );
          if (boundary === "executing") {
            yield* Deferred.succeed(release, undefined);
            assert.equal(yield* Deferred.await(late), "SilanAccessDeniedError");
          }
          expect((yield* read()).runs?.[0]).toMatchObject({
            status: "completed",
            recovered: { ...recovered, retried: Number(!committed) },
          });
          expect(
            yield* sql`SELECT count(*) AS count FROM silan_command_receipts WHERE operation = 'mutateNotes'`,
          ).toEqual([{ count: 1 }]);
        }).pipe(Effect.provide(storage(false), { local: true }));
      }).pipe(Effect.provide(storage(true)), Effect.scoped);
    }).pipe(Effect.provide(NodeServices.layer)),
);
