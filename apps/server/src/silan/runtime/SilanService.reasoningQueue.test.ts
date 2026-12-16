import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import { CommandId, ProviderInstanceId } from "@t3tools/contracts";
import { SilanConversationId, SilanRevision } from "@t3tools/contracts/silan/domain";
import {
  SILAN_QUEUE_MAX_ITEMS,
  isSilanRunRetryable,
  SilanModelError,
  type SilanModelRequest,
  type SilanModelStreamEvent,
  type SilanRunEvent,
} from "@t3tools/contracts/silan/protocol";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { SilanOutbox } from "../foundation/SilanOutbox.ts";
import { SilanRunStore } from "../foundation/SilanRunStore.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import { SilanRuntime } from "./SilanRuntime.ts";
import * as Silan from "../layer.ts";
import * as SilanService from "./SilanService.ts";
import { SilanNotes } from "../workspace/SilanNotes.ts";

import {
  createInput,
  identity,
  makeSilanLayer,
  memoryLayer,
  owner,
  registerOwner,
  reply,
  started,
  toolReply,
} from "./SilanService.testkit.ts";

it.effect(
  "streams throttled reasoningDelta and toolStarted transiently, persists bounded per-round reasoning, and blocks retry after mutating tools",
  () =>
    Effect.gen(function* () {
      const thoughtReady = yield* Deferred.make<void>();
      const releaseThought = yield* Deferred.make<void>();
      const toolEntered = yield* Deferred.make<void>();
      const releaseTool = yield* Deferred.make<void>();
      let roundIndex = 0;
      const driver = makeSilanLayer(() => {
        roundIndex += 1;
        if (roundIndex === 1) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            { type: "reasoningDelta", text: "First " },
            { type: "reasoningDelta", text: "thought." },
          ]).pipe(
            Stream.concat(
              Stream.fromEffect(
                Deferred.succeed(thoughtReady, undefined).pipe(
                  Effect.andThen(Deferred.await(releaseThought)),
                  Effect.as<SilanModelStreamEvent>({
                    type: "toolCallCompleted",
                    index: 0,
                    toolCallId: "call-find",
                    toolName: "findNotes",
                    arguments: { query: "Roadmap" },
                  }),
                ),
              ),
            ),
            Stream.concat(
              Stream.fromIterable<SilanModelStreamEvent>([
                { type: "completed", finishReason: "tool_calls" },
              ]),
            ),
          );
        }
        if (roundIndex === 2) {
          // Oversized reasoning triggers per-round 16 KiB cap.
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            { type: "reasoningDelta", text: "a".repeat(20_000) },
            { type: "textDelta", text: "Final answer." },
            { type: "completed", finishReason: "stop" },
          ]);
        }
        return reply("Unused");
      });

      yield* Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const notes = yield* SilanNotes;
        const origFindPages = notes.findPages;
        (notes as { findPages: typeof origFindPages }).findPages = (authorize, input) =>
          Deferred.succeed(toolEntered, undefined).pipe(
            Effect.andThen(Deferred.await(releaseTool)),
            Effect.andThen(origFindPages(authorize, input)),
          );
        const created = yield* service.createConversation(owner, {
          ...createInput,
          initialMessage: { content: "Find the roadmap.", runRequest: { materials: [] } },
        });
        const observed: SilanRunEvent[] = [];
        const sawReasoningDelta = yield* Deferred.make<void>();
        const sawToolStarted = yield* Deferred.make<void>();
        const sawCompleted = yield* Deferred.make<void>();
        const subscriber = yield* service
          .subscribeRuns(owner, { conversationId: created.conversation.id, afterSequence: 0 })
          .pipe(
            Stream.runForEach((event) =>
              Effect.gen(function* () {
                observed.push(event);
                if (event.type === "reasoningDelta") {
                  yield* Deferred.succeed(sawReasoningDelta, undefined);
                }
                if (event.type === "toolStarted") {
                  yield* Deferred.succeed(sawToolStarted, undefined);
                }
                if (event.type === "runUpdated" && event.run.status === "completed") {
                  yield* Deferred.succeed(sawCompleted, undefined);
                }
              }),
            ),
            Effect.forkChild,
          );
        const worker = yield* Effect.forkChild(runtime.executeOne("foreground"));
        yield* Deferred.await(thoughtReady);
        yield* TestClock.adjust("75 millis");
        yield* Deferred.await(sawReasoningDelta);
        yield* Deferred.succeed(releaseThought, undefined);
        yield* Deferred.await(toolEntered);
        yield* Deferred.await(sawToolStarted);
        yield* TestClock.adjust("40 millis");
        yield* Deferred.succeed(releaseTool, undefined);
        yield* Fiber.join(worker);
        yield* Deferred.await(sawCompleted);
        yield* Fiber.interrupt(subscriber);

        const reasoningDeltas = observed.filter((event) => event.type === "reasoningDelta");
        expect(reasoningDeltas).toContainEqual(
          expect.objectContaining({
            type: "reasoningDelta",
            round: 1,
            text: "First thought.",
          }),
        );
        const toolStarts = observed.filter((event) => event.type === "toolStarted");
        expect(toolStarts).toContainEqual(
          expect.objectContaining({
            type: "toolStarted",
            toolCallId: "call-find",
            tool: "findNotes",
            target: "Roadmap",
          }),
        );
        // Transient events never create sequence gaps for durable events.
        const durableSeqs = observed
          .filter(
            (event) =>
              event.type !== "snapshot" &&
              event.type !== "reasoningDelta" &&
              event.type !== "toolStarted",
          )
          .map((event) => event.sequence);
        for (let i = 1; i < durableSeqs.length; i += 1) {
          expect(durableSeqs[i]).toBeGreaterThan(durableSeqs[i - 1]!);
        }

        const detail = yield* service.getConversation(owner, {
          conversationId: created.conversation.id,
          includeRuns: true,
        });
        const activity = detail.runs?.[0]?.activity ?? [];
        const round1Reasoning = activity.find(
          (entry) => entry.kind === "reasoning" && entry.round === 1,
        );
        expect(round1Reasoning).toMatchObject({
          kind: "reasoning",
          round: 1,
          text: "First thought.",
        });
        expect(round1Reasoning?.kind === "reasoning" && round1Reasoning.truncated).toBeUndefined();
        const findNotesActivity = activity.find(
          (entry) => entry.kind === "tool" && entry.tool === "findNotes",
        );
        expect(findNotesActivity).toEqual({
          kind: "tool",
          tool: "findNotes",
          target: "Roadmap",
          durationMs: 40,
        });
        const round2Reasoning = activity.find(
          (entry) => entry.kind === "reasoning" && entry.round === 2,
        );
        expect(round2Reasoning).toMatchObject({
          kind: "reasoning",
          round: 2,
          truncated: true,
        });
        if (round2Reasoning?.kind === "reasoning") {
          expect(round2Reasoning.text.length).toBe(16_384);
        }
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "persists reasoning arriving after textDelta and measures round reasoning duration from round start",
  () =>
    Effect.gen(function* () {
      const driver = makeSilanLayer(() =>
        Stream.fromEffect(TestClock.adjust("400 millis")).pipe(
          Stream.flatMap(() =>
            Stream.fromIterable<SilanModelStreamEvent>([
              started,
              { type: "textDelta", text: "Hello!" },
              { type: "reasoningDelta", text: "Late summary from completed item." },
              {
                type: "completed",
                finishReason: "stop",
                usage: {
                  inputTokens: 100,
                  outputTokens: 20,
                  totalTokens: 120,
                  reasoningTokens: 12,
                },
              },
            ]),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const created = yield* service.createConversation(owner, {
          ...createInput,
          conversationId: SilanConversationId.make("conv-late-reasoning"),
          commandId: CommandId.make("create-late-reasoning"),
          initialMessage: { content: "Hi", runRequest: { materials: [] } },
        });
        yield* runtime.drain("foreground");
        const detail = yield* service.getConversation(owner, {
          conversationId: created.conversation.id,
          includeRuns: true,
        });
        const run = detail.runs?.[0];
        assert.ok(run);
        expect(run.text).toBe("Hello!");
        const reasoningEntry = run.activity?.find((entry) => entry.kind === "reasoning");
        expect(reasoningEntry).toMatchObject({
          kind: "reasoning",
          round: 1,
          text: "Late summary from completed item.",
          durationMs: 400,
        });
        expect(run.usage?.firstTokenMs).toBe(400);
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect("requeue allows persisted reasoning runs but rejects mutating tool runs", () =>
  Effect.gen(function* () {
    let rounds = 0;
    const driver = makeSilanLayer((request) => {
      rounds += 1;
      if (rounds === 1) {
        return Stream.fromIterable<SilanModelStreamEvent>([
          started,
          { type: "reasoningDelta", text: "Planning the check." },
          {
            type: "toolCallCompleted",
            index: 0,
            toolCallId: "check-1",
            toolName: "checkWork",
            arguments: {},
          },
          { type: "completed", finishReason: "tool_calls" },
        ]);
      }
      if (rounds === 2) {
        return Stream.fail(new SilanModelError({ reason: "modelTimeout" }));
      }
      if (rounds === 3) {
        const last = request.messages.at(-1)?.content ?? "";
        if (last.includes("Propose")) {
          return toolReply("proposeWork", {
            title: "Build report",
            goal: "Create report.txt",
            askUser: true,
            approvalReason: "Needs approval",
            categories: ["read", "write"],
            budget: 1,
            expiresInMinutes: 10,
            acceptance: [
              { description: "report exists", check: { kind: "fileExists", path: "report.txt" } },
            ],
          });
        }
        return reply("Retried cleanly.");
      }
      return Stream.fail(new SilanModelError({ reason: "modelTimeout" }));
    });
    yield* Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const runs = yield* SilanRunStore;
      // Run 1: reasoning + read-only checkWork then modelTimeout -> retryable!
      const c1 = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: { content: "Check status", runRequest: { materials: [] } },
      });
      yield* runtime.drain("foreground");
      const d1 = yield* service.getConversation(owner, {
        conversationId: c1.conversation.id,
        includeRuns: true,
      });
      const r1 = d1.runs?.[0];
      assert.ok(r1);
      expect(r1.status).toBe("failed");
      expect(isSilanRunRetryable(r1)).toBe(true);
      const requeued1 = yield* runs.requeue(
        {
          environmentId: c1.conversation.environmentId,
          ownerScope: c1.conversation.ownerScope,
          conversationId: c1.conversation.id,
        },
        r1.id,
        owner.sessionId,
        0,
      );
      expect(requeued1).toBeDefined();

      // Run 2: mutating proposeWork then modelTimeout -> NOT retryable!
      rounds = 2;
      const c2 = yield* service.createConversation(owner, {
        ...createInput,
        conversationId: SilanConversationId.make("conv-mutating-work"),
        commandId: CommandId.make("create-mutating-work"),
        initialMessage: { content: "Propose build report", runRequest: { materials: [] } },
      });
      yield* runtime.drain("foreground");
      const d2 = yield* service.getConversation(owner, {
        conversationId: c2.conversation.id,
        includeRuns: true,
      });
      const r2 = d2.runs?.[0];
      assert.ok(r2);
      expect(r2.status).toBe("failed");
      expect(isSilanRunRetryable(r2)).toBe(false);
      const requeued2 = yield* runs.requeue(
        {
          environmentId: c2.conversation.environmentId,
          ownerScope: c2.conversation.ownerScope,
          conversationId: c2.conversation.id,
        },
        r2.id,
        owner.sessionId,
        0,
      );
      expect(requeued2).toBeUndefined();
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect(
  "persists and applies per-turn model and reasoningEffort overrides (including null) across retries and surfaces actual values on SilanRunSummary",
  () =>
    Effect.gen(function* () {
      const seen: Array<{
        readonly model: string;
        readonly reasoningEffort: SilanModelRequest["reasoningEffort"];
      }> = [];
      let failFirst = true;
      const customDriver = Layer.succeed(SilanModelDriver, {
        binding: Effect.succeed({
          selection: { instanceId: ProviderInstanceId.make("silan-model"), model: "default-model" },
          reasoningEffort: "low" as const,
          stream: (request: SilanModelRequest) => {
            seen.push({
              model: request.selection.model,
              reasoningEffort: request.reasoningEffort,
            });
            if (failFirst) {
              failFirst = false;
              return Stream.fail(new SilanModelError({ reason: "modelTimeout" }));
            }
            return reply("Handled.");
          },
        }),
      });
      const layer = Silan.layerServices.pipe(
        Layer.provide(customDriver),
        Layer.provide(Layer.merge(identity, NodeCrypto.layer)),
        Layer.provide(SqlitePersistence.layerMemory),
      );

      yield* Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const runs = yield* SilanRunStore;

        // Turn 1: explicit model + high effort; fails transiently first, then requeue keeps overrides!
        const c1 = yield* service.createConversation(owner, {
          ...createInput,
          conversationId: SilanConversationId.make("conv-w18-overrides"),
          commandId: CommandId.make("cmd-w18-t1"),
          initialMessage: {
            content: "Use deep override",
            runRequest: { materials: [], model: "override-pro", reasoningEffort: "high" },
          },
        });
        yield* runtime.drain("foreground");
        const failedDetail = yield* service.getConversation(owner, {
          conversationId: c1.conversation.id,
          includeRuns: true,
        });
        const failedRun = failedDetail.runs?.[0];
        assert.ok(failedRun);
        expect(failedRun.status).toBe("failed");
        expect(failedRun.model).toBe("override-pro");
        expect(failedRun.reasoningEffort).toBe("high");
        expect(failedRun.activity).toBeUndefined();
        expect(isSilanRunRetryable(failedRun)).toBe(true);

        const requeued = yield* runs.requeue(
          {
            environmentId: c1.conversation.environmentId,
            ownerScope: c1.conversation.ownerScope,
            conversationId: c1.conversation.id,
          },
          failedRun.id,
          owner.sessionId,
          0,
        );
        assert.ok(requeued);
        const outbox = yield* SilanOutbox;
        yield* outbox.enqueue("foreground", requeued.runId, requeued.runId);
        yield* outbox.wake("foreground");
        yield* runtime.drain("foreground");

        // Turn 2: reasoningEffort: null explicitly omits upstream effort while inheriting default model.
        const t2 = yield* service.appendUserMessage(owner, {
          commandId: CommandId.make("cmd-w18-t2"),
          conversationId: c1.conversation.id,
          expectedRevision: c1.conversation.revision,
          content: "Use model default effort",
          runRequest: { materials: [], reasoningEffort: null },
        });
        yield* runtime.drain("foreground");

        // Turn 3: no overrides -> inherits default model & configured default effort ("low").
        const t3 = yield* service.appendUserMessage(owner, {
          commandId: CommandId.make("cmd-w18-t3"),
          conversationId: c1.conversation.id,
          expectedRevision: t2.conversation.revision,
          content: "Inherit defaults",
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");

        expect(seen).toEqual([
          { model: "override-pro", reasoningEffort: "high" },
          { model: "override-pro", reasoningEffort: "high" },
          { model: "default-model", reasoningEffort: null },
          { model: "default-model", reasoningEffort: undefined },
        ]);

        const final = yield* service.getConversation(owner, {
          conversationId: c1.conversation.id,
          includeRuns: true,
        });
        const byMessage = new Map((final.runs ?? []).map((r) => [r.inputMessageId, r]));
        const summaries = [c1.message!.id, t2.message.id, t3.message.id].map((id) => {
          const r = byMessage.get(id);
          return {
            status: r?.status,
            model: r?.model,
            reasoningEffort: r?.reasoningEffort,
          };
        });
        expect(summaries).toEqual([
          { status: "completed", model: "override-pro", reasoningEffort: "high" },
          { status: "completed", model: "default-model", reasoningEffort: null },
          { status: "completed", model: "default-model", reasoningEffort: "low" },
        ]);
      }).pipe(Effect.provide(layer));
    }),
);

it.effect(
  "queues user messages while Silan is replying, streams queueUpdated, and auto-dispatches in FIFO order",
  () =>
    Effect.gen(function* () {
      const firstStarted = yield* Deferred.make<void>();
      const releaseFirst = yield* Deferred.make<void>();
      const seenInputs: string[] = [];
      const driver = makeSilanLayer((request) => {
        const latest = request.messages.at(-1)?.content ?? "";
        seenInputs.push(latest);
        if (seenInputs.length === 1) {
          return Stream.concat(
            Stream.fromIterable<SilanModelStreamEvent>([
              started,
              { type: "textDelta", text: "First reply" },
            ]),
            Stream.fromEffect(
              Deferred.succeed(firstStarted, undefined).pipe(
                Effect.andThen(Deferred.await(releaseFirst)),
              ),
            ).pipe(
              Stream.flatMap(() =>
                Stream.succeed<SilanModelStreamEvent>({ type: "completed", finishReason: "stop" }),
              ),
            ),
          );
        }
        return reply(`Reply to: ${latest}`);
      });

      yield* Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;

        const created = yield* service.createConversation(owner, {
          commandId: CommandId.make("queue-fifo-create"),
          conversationId: SilanConversationId.make("conv-queue-fifo"),
        });
        const conversationId = created.conversation.id;

        const streamEvents = yield* Queue.unbounded<unknown>();
        const liveQueue: Array<{
          readonly type: string;
          readonly sequence: number;
          readonly count?: number;
        }> = [];
        const subscriber = yield* service
          .subscribe(owner, { afterSequence: created.receipt.revision, includeQueue: true })
          .pipe(
            Stream.tap((event) =>
              Effect.sync(() => {
                liveQueue.push({
                  type: event.type,
                  sequence: event.sequence,
                  ...(event.type === "queueUpdated" ? { count: event.queuedMessages.length } : {}),
                });
              }).pipe(Effect.andThen(Queue.offer(streamEvents, event))),
            ),
            Stream.runDrain,
            Effect.forkChild,
          );
        // Wait for initial snapshot marker before issuing mutations.
        yield* Queue.take(streamEvents);

        // Idle enqueue dispatches immediately without entering the queue.
        const first = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-fifo-m1"),
          conversationId,
          change: {
            action: "enqueue",
            content: "Turn 1",
            runRequest: { materials: [] },
          },
        });
        expect(first.status).toBe("dispatched");
        expect(first.queuedMessages).toEqual([]);
        expect(first.message?.content).toBe("Turn 1");
        assert.ok(first.runId);

        const drainFiber = yield* runtime.drain("foreground").pipe(Effect.forkChild);
        yield* Deferred.await(firstStarted);

        // While Turn 1 is replying, enqueue two messages: they stay in queue, not in conversation messages.
        const q1 = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-fifo-q1"),
          conversationId,
          change: {
            action: "enqueue",
            content: "Queued 1",
            runRequest: { materials: [] },
          },
        });
        expect(q1.status).toBe("queued");
        expect(q1.message).toBeUndefined();
        expect(q1.queuedMessage?.position).toBe(1);
        expect(q1.queuedMessages.map((item) => item.content)).toEqual(["Queued 1"]);

        const q2 = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-fifo-q2"),
          conversationId,
          change: {
            action: "enqueue",
            content: "Queued 2",
            runRequest: { materials: [] },
          },
        });
        expect(q2.status).toBe("queued");
        expect(q2.queuedMessage?.position).toBe(2);
        expect(q2.queuedMessages.map((item) => item.content)).toEqual(["Queued 1", "Queued 2"]);

        const midDetail = yield* service.getConversation(owner, {
          conversationId,
          includeQueue: true,
        });
        expect(midDetail.messages.map((m) => m.content)).toEqual(["Turn 1"]);
        expect(midDetail.queuedMessages?.map((item) => item.content)).toEqual([
          "Queued 1",
          "Queued 2",
        ]);
        const listed = yield* service.listQueue(owner, { conversationId });
        expect(listed.queuedMessages.map((item) => item.id)).toEqual([
          q1.queuedMessage!.id,
          q2.queuedMessage!.id,
        ]);

        // Release Turn 1: drain automatically dispatches Queued 1, then Queued 2 in FIFO order.
        yield* Deferred.succeed(releaseFirst, undefined);
        yield* Fiber.join(drainFiber);

        const finalDetail = yield* service.getConversation(owner, {
          conversationId,
          includeRuns: true,
          includeQueue: true,
        });
        expect(finalDetail.queuedMessages).toEqual([]);
        expect(finalDetail.messages.toReversed().map((m) => m.content)).toEqual([
          "Turn 1",
          "Queued 1",
          "Queued 2",
        ]);
        expect(seenInputs).toEqual(["Turn 1", "Queued 1", "Queued 2"]);
        expect(finalDetail.runs?.every((r) => r.status === "completed")).toBe(true);

        // Drain expected events (1 messageAppended + 2 queueUpdated + 2*(messageAppended+queueUpdated) = 7)
        for (let i = 0; i < 7; i += 1) {
          yield* Queue.take(streamEvents);
        }
        yield* Fiber.interrupt(subscriber);
        const nonSnapshots = liveQueue.filter((e) => e.type !== "snapshot");
        expect(nonSnapshots.map((e) => e.type)).toEqual([
          "messageAppended",
          "queueUpdated",
          "queueUpdated",
          "messageAppended",
          "queueUpdated",
          "messageAppended",
          "queueUpdated",
        ]);
        for (let i = 1; i < nonSnapshots.length; i += 1) {
          expect(nonSnapshots[i]!.sequence).toBe(nonSnapshots[i - 1]!.sequence + 1);
        }
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "sendNow interrupts active reply preserving partial text, feeds interrupted context, and keeps remaining queue intact",
  () =>
    Effect.gen(function* () {
      const firstStreamed = yield* Deferred.make<void>();
      const secondStreamed = yield* Deferred.make<void>();
      const waitForAbort = (signal: AbortSignal | undefined) =>
        Effect.callback<never, SilanModelError>((resume) => {
          if (!signal) return;
          const abort = () => resume(Effect.fail(new SilanModelError({ reason: "aborted" })));
          if (signal.aborted) {
            abort();
            return;
          }
          signal.addEventListener("abort", abort, { once: true });
          return Effect.sync(() => signal.removeEventListener("abort", abort));
        });
      const capturedRequests: SilanModelRequest[] = [];
      let callCount = 0;
      const driver = makeSilanLayer((request, signal) => {
        capturedRequests.push(request);
        callCount += 1;
        if (callCount === 1) {
          return Stream.concat(
            Stream.fromIterable<SilanModelStreamEvent>([
              started,
              { type: "textDelta", text: "已经输出的一半内容" },
            ]),
            Stream.fromEffect(
              Deferred.succeed(firstStreamed, undefined).pipe(Effect.andThen(waitForAbort(signal))),
            ),
          );
        }
        if (callCount === 2) {
          return Stream.concat(
            Stream.fromIterable<SilanModelStreamEvent>([
              started,
              { type: "textDelta", text: "紧急插队的半句" },
            ]),
            Stream.fromEffect(
              Deferred.succeed(secondStreamed, undefined).pipe(
                Effect.andThen(waitForAbort(signal)),
              ),
            ),
          );
        }
        return reply(`Done: ${request.messages.at(-1)?.content ?? ""}`);
      });

      yield* Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;

        const created = yield* service.createConversation(owner, {
          commandId: CommandId.make("queue-interrupt-create"),
          conversationId: SilanConversationId.make("conv-queue-interrupt"),
          initialMessage: {
            content: "First question",
            runRequest: { materials: [] },
          },
        });
        const conversationId = created.conversation.id;

        const drainFiber = yield* runtime.drain("foreground").pipe(Effect.forkChild);
        yield* Deferred.await(firstStreamed);

        const q1 = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-int-q1"),
          conversationId,
          change: {
            action: "enqueue",
            content: "Stay in queue",
            runRequest: { materials: [] },
          },
        });
        const q2 = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-int-q2"),
          conversationId,
          change: {
            action: "enqueue",
            content: "Jump ahead now",
            runRequest: { materials: [] },
          },
        });

        // Send q2 immediately while first reply is streaming buffered live text.
        const sentNow = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-int-sendnow"),
          conversationId,
          change: {
            action: "sendNow",
            queuedMessageId: q2.queuedMessage!.id,
          },
        });
        expect(sentNow.status).toBe("dispatched");
        expect(sentNow.message?.content).toBe("Jump ahead now");
        expect(sentNow.interruptedRun?.status).toBe("interrupted");
        expect(sentNow.interruptedRun?.text).toBe("已经输出的一半内容");
        expect(sentNow.queuedMessages.map((item) => [item.id, item.position])).toEqual([
          [q1.queuedMessage!.id, 1],
        ]);

        // Wait for q2's run to start and stream partial text, then test enqueue(mode: "interrupt").
        yield* Deferred.await(secondStreamed);
        const secondRequest = capturedRequests[1];
        assert.ok(secondRequest);
        expect(
          secondRequest.messages.some(
            (m) =>
              m.role === "assistant" &&
              typeof m.content === "string" &&
              m.content.includes("[Interrupted response]") &&
              m.content.includes("已经输出的一半内容"),
          ),
        ).toBe(true);

        const directInterrupt = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-int-direct"),
          conversationId,
          change: {
            action: "enqueue",
            mode: "interrupt",
            content: "Direct interrupt message",
            runRequest: { materials: [] },
          },
        });
        expect(directInterrupt.status).toBe("dispatched");
        expect(directInterrupt.interruptedRun?.status).toBe("interrupted");
        expect(directInterrupt.interruptedRun?.text).toBe("紧急插队的半句");
        // q1 is STILL untouched in queue while direct interrupt runs!
        expect(directInterrupt.queuedMessages.map((item) => item.content)).toEqual([
          "Stay in queue",
        ]);

        // Drain finishes directInterrupt, then auto-dispatches q1 ("Stay in queue").
        yield* Fiber.join(drainFiber);
        const finalDetail = yield* service.getConversation(owner, {
          conversationId,
          includeRuns: true,
          includeQueue: true,
        });
        expect(finalDetail.queuedMessages).toEqual([]);
        expect(finalDetail.messages.toReversed().map((m) => m.content)).toEqual([
          "First question",
          "Jump ahead now",
          "Direct interrupt message",
          "Stay in queue",
        ]);
        const byMessage = new Map((finalDetail.runs ?? []).map((r) => [r.inputMessageId, r]));
        const orderedRuns = finalDetail.messages.toReversed().map((m) => ({
          content: m.content,
          status: byMessage.get(m.id)?.status,
          text: byMessage.get(m.id)?.text,
        }));
        expect(orderedRuns).toEqual([
          { content: "First question", status: "interrupted", text: "已经输出的一半内容" },
          { content: "Jump ahead now", status: "interrupted", text: "紧急插队的半句" },
          {
            content: "Direct interrupt message",
            status: "completed",
            text: "Done: Direct interrupt message",
          },
          { content: "Stay in queue", status: "completed", text: "Done: Stay in queue" },
        ]);
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "supports edit, reorder, merge, cancel, revision conflicts, idempotent receipts, and queue capacity cap",
  () =>
    Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;

      // Create conversation with an initial queued run (not drained, so runs.active() is true).
      const created = yield* service.createConversation(owner, {
        commandId: CommandId.make("queue-ops-create"),
        conversationId: SilanConversationId.make("conv-queue-ops"),
        initialMessage: {
          content: "Active turn",
          runRequest: { materials: [] },
        },
      });
      const conversationId = created.conversation.id;

      const e1 = yield* service.mutateQueue(owner, {
        commandId: CommandId.make("queue-ops-e1"),
        conversationId,
        change: {
          action: "enqueue",
          content: "@alice 第一条补充",
          runRequest: { materials: [], model: "model-a", reasoningEffort: "low" },
        },
      });
      const e2 = yield* service.mutateQueue(owner, {
        commandId: CommandId.make("queue-ops-e2"),
        conversationId,
        change: {
          action: "enqueue",
          content: "第二条补充",
          runRequest: { materials: [] },
        },
      });
      const e3 = yield* service.mutateQueue(owner, {
        commandId: CommandId.make("queue-ops-e3"),
        conversationId,
        change: {
          action: "enqueue",
          content: "@bob 第三条补充",
          runRequest: { materials: [], model: "model-b", reasoningEffort: "high" },
        },
      });
      const id1 = e1.queuedMessage!.id;
      const id2 = e2.queuedMessage!.id;
      const id3 = e3.queuedMessage!.id;

      // Idempotent replay returns exact same result; conflicting commandId fails.
      expect(
        yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-ops-e1"),
          conversationId,
          change: {
            action: "enqueue",
            content: "@alice 第一条补充",
            runRequest: { materials: [], model: "model-a", reasoningEffort: "low" },
          },
        }),
      ).toEqual(e1);
      expect(
        (yield* service
          .mutateQueue(owner, {
            commandId: CommandId.make("queue-ops-e1"),
            conversationId,
            change: { action: "enqueue", content: "Different payload" },
          })
          .pipe(Effect.flip))._tag,
      ).toBe("SilanCommandConflictError");

      // Edit enforces expectedRevision, preserves position, bumps revision.
      expect(
        (yield* service
          .mutateQueue(owner, {
            commandId: CommandId.make("queue-ops-edit-conflict"),
            conversationId,
            change: {
              action: "edit",
              queuedMessageId: id2,
              expectedRevision: SilanRevision.make(9),
              content: "Should fail",
            },
          })
          .pipe(Effect.flip))._tag,
      ).toBe("SilanRevisionConflictError");

      const edited = yield* service.mutateQueue(owner, {
        commandId: CommandId.make("queue-ops-edit-ok"),
        conversationId,
        change: {
          action: "edit",
          queuedMessageId: id2,
          expectedRevision: SilanRevision.make(1),
          content: "第二条改写后",
        },
      });
      expect(edited.queuedMessage?.position).toBe(2);
      expect(edited.queuedMessage?.revision).toBe(2);
      expect(edited.queuedMessage?.content).toBe("第二条改写后");

      // Reorder id3 before id1 -> [id3, id1, id2], then id3 to end (null) -> [id1, id2, id3].
      const movedFront = yield* service.mutateQueue(owner, {
        commandId: CommandId.make("queue-ops-reorder-1"),
        conversationId,
        change: { action: "reorder", queuedMessageId: id3, beforeQueuedMessageId: id1 },
      });
      expect(movedFront.queuedMessages.map((item) => [item.id, item.position])).toEqual([
        [id3, 1],
        [id1, 2],
        [id2, 3],
      ]);

      const movedEnd = yield* service.mutateQueue(owner, {
        commandId: CommandId.make("queue-ops-reorder-2"),
        conversationId,
        change: { action: "reorder", queuedMessageId: id3, beforeQueuedMessageId: null },
      });
      expect(movedEnd.queuedMessages.map((item) => [item.id, item.position])).toEqual([
        [id1, 1],
        [id2, 2],
        [id3, 3],
      ]);

      // Merge [id3, id1] (out-of-order input still uses earliest queue item id1 as anchor!).
      const merged = yield* service.mutateQueue(owner, {
        commandId: CommandId.make("queue-ops-merge"),
        conversationId,
        change: { action: "merge", queuedMessageIds: [id3, id1] },
      });
      expect(merged.queuedMessage?.id).toBe(id1);
      expect(merged.queuedMessage?.position).toBe(1);
      expect(merged.queuedMessage?.revision).toBe(2);
      expect(merged.queuedMessage?.content).toBe("@alice 第一条补充\n\n@bob 第三条补充");
      expect(merged.queuedMessage?.model).toBe("model-b");
      expect(merged.queuedMessage?.reasoningEffort).toBe("high");
      expect(merged.queuedMessages.map((item) => [item.id, item.position])).toEqual([
        [id1, 1],
        [id2, 2],
      ]);

      // Cancel id2 compacts remaining queue.
      const cancelled = yield* service.mutateQueue(owner, {
        commandId: CommandId.make("queue-ops-cancel"),
        conversationId,
        change: { action: "cancel", queuedMessageId: id2 },
      });
      expect(cancelled.queuedMessages.map((item) => item.id)).toEqual([id1]);

      // Fill up to SILAN_QUEUE_MAX_ITEMS and verify queueFull on the next enqueue.
      for (let i = 2; i <= SILAN_QUEUE_MAX_ITEMS; i += 1) {
        yield* service.mutateQueue(owner, {
          commandId: CommandId.make(`queue-ops-fill-${i}`),
          conversationId,
          change: { action: "enqueue", content: `Item ${i}` },
        });
      }
      const overflow = yield* service
        .mutateQueue(owner, {
          commandId: CommandId.make("queue-ops-overflow"),
          conversationId,
          change: { action: "enqueue", content: "Too many" },
        })
        .pipe(Effect.flip);
      expect(overflow._tag).toBe("SilanQueueError");
      if (overflow._tag === "SilanQueueError") {
        expect(overflow.reason).toBe("queueFull");
      }
    }).pipe(Effect.provide(memoryLayer)),
);

it.effect(
  "does not auto-dispatch queue after stopRun or failure, persists across SQLite reopen, and resumes head on sendNow",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "silan-queue-reopen-" });
      const db = path.join(directory, "silan.sqlite");

      const firstStarted = yield* Deferred.make<void>();
      const waitForAbort = (signal: AbortSignal | undefined) =>
        Effect.callback<never, SilanModelError>((resume) => {
          if (!signal) return;
          const abort = () => resume(Effect.fail(new SilanModelError({ reason: "aborted" })));
          if (signal.aborted) {
            abort();
            return;
          }
          signal.addEventListener("abort", abort, { once: true });
          return Effect.sync(() => signal.removeEventListener("abort", abort));
        });
      let mode: "hold" | "fail" | "ok" = "hold";
      const makeDiskLayer = () =>
        makeSilanLayer((request, signal) => {
          const latest = request.messages.at(-1)?.content ?? "";
          if (mode === "hold") {
            return Stream.concat(
              Stream.fromIterable<SilanModelStreamEvent>([
                started,
                { type: "textDelta", text: "Working..." },
              ]),
              Stream.fromEffect(
                Deferred.succeed(firstStarted, undefined).pipe(
                  Effect.andThen(waitForAbort(signal)),
                ),
              ),
            );
          }
          if (mode === "fail") {
            return Stream.fail(new SilanModelError({ reason: "transportError" }));
          }
          return reply(`Resumed: ${latest}`);
        }).pipe(Layer.provide(SqlitePersistence.layerFromPath(db)));

      const conversationId = SilanConversationId.make("conv-queue-persist");
      const { q1Id, q2Id } = yield* Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;

        const created = yield* service.createConversation(owner, {
          commandId: CommandId.make("queue-reopen-create"),
          conversationId,
          initialMessage: { content: "Initial run", runRequest: { materials: [] } },
        });
        const drainFiber = yield* runtime.drain("foreground").pipe(Effect.forkChild);
        yield* Deferred.await(firstStarted);

        const q1 = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-reopen-q1"),
          conversationId,
          change: { action: "enqueue", content: "After stop 1", runRequest: { materials: [] } },
        });
        const q2 = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-reopen-q2"),
          conversationId,
          change: { action: "enqueue", content: "After stop 2", runRequest: { materials: [] } },
        });

        // Explicit stopRun must NOT auto-dispatch the queue.
        yield* service.stopRun(owner, {
          commandId: CommandId.make("queue-reopen-stop"),
          conversationId,
          runId: created.runId!,
        });
        yield* Fiber.join(drainFiber);
        const afterStop = yield* service.listQueue(owner, { conversationId });
        expect(afterStop.queuedMessages.map((item) => item.content)).toEqual([
          "After stop 1",
          "After stop 2",
        ]);
        return { q1Id: q1.queuedMessage!.id, q2Id: q2.queuedMessage!.id };
      }).pipe(Effect.provide(makeDiskLayer()));

      // Reopen SQLite from disk: queued messages survive restart intact.
      mode = "fail";
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const reopened = yield* service.getConversation(owner, {
          conversationId,
          includeQueue: true,
        });
        expect(reopened.queuedMessages?.map((item) => [item.id, item.content])).toEqual([
          [q1Id, "After stop 1"],
          [q2Id, "After stop 2"],
        ]);

        // Send head without specifying queuedMessageId; run fails -> remaining q2 must NOT auto-dispatch!
        const resumed = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-reopen-resume-1"),
          conversationId,
          change: { action: "sendNow" },
        });
        expect(resumed.status).toBe("dispatched");
        expect(resumed.message?.content).toBe("After stop 1");
        expect(resumed.queuedMessages.map((item) => item.id)).toEqual([q2Id]);
        yield* runtime.drain("foreground");

        const afterFailure = yield* service.getConversation(owner, {
          conversationId,
          includeRuns: true,
          includeQueue: true,
        });
        expect(afterFailure.queuedMessages?.map((item) => item.id)).toEqual([q2Id]);
        const failedRun = afterFailure.runs?.find((r) => r.inputMessageId === resumed.message!.id);
        expect(failedRun?.status).toBe("failed");

        // Now switch model to ok and sendNow (no id) dispatches q2 and completes cleanly.
        mode = "ok";
        const resumed2 = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-reopen-resume-2"),
          conversationId,
          change: { action: "sendNow" },
        });
        expect(resumed2.message?.content).toBe("After stop 2");
        expect(resumed2.queuedMessages).toEqual([]);
        yield* runtime.drain("foreground");
        const final = yield* service.getConversation(owner, {
          conversationId,
          includeRuns: true,
          includeQueue: true,
        });
        expect(final.queuedMessages).toEqual([]);
        const lastRun = final.runs?.find((r) => r.inputMessageId === resumed2.message!.id);
        expect(lastRun?.status).toBe("completed");
        expect(lastRun?.text).toBe("Resumed: After stop 2");
      }).pipe(Effect.provide(makeDiskLayer()));
    }).pipe(Effect.provide(NodeServices.layer)),
);
