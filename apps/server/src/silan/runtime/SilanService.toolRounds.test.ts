import { assert, expect, it } from "@effect/vitest";
import { CommandId } from "@t3tools/contracts";
import { type SilanModelStreamEvent } from "@t3tools/contracts/silan/protocol";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { SilanRunStore } from "../foundation/SilanRunStore.ts";
import { SilanRuntime } from "./SilanRuntime.ts";
import * as SilanService from "./SilanService.ts";
import { SilanHooks } from "./SilanHooks.ts";

import {
  awaitToolMilestone,
  completed,
  createInput,
  generatingInput,
  makeSilanLayer,
  owner,
  registerOwner,
  reply,
  started,
  toolReply,
} from "./SilanService.testkit.ts";

it.effect.each([20, 64, 65])("finishes a run after %s requested tool rounds", (rounds) => {
  let calls = 0;
  let finalRequests = 0;
  const driver = makeSilanLayer(
    (request) => {
      if (!request.tools) {
        finalRequests += 1;
        assert.include(request.messages[0]?.content, "Say plainly what you could not finish");
        assert.equal(request.messages.at(-1)?.role, "tool");
        if (rounds === 65) return toolReply("searchMemory", { query: "saved" });
        return reply("I reached the limit before I could finish.");
      }
      if (calls === rounds) return reply("I finished checking.");
      calls += 1;
      return toolReply("searchMemory", { query: `check-${calls}` });
    },
    true,
    rounds === 20 ? 2_000_000 : undefined,
  );
  return Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const { conversation } = yield* service.createConversation(owner, {
      ...createInput,
      initialMessage: { content: "Check the saved understanding.", runRequest: { materials: [] } },
    });
    yield* runtime.drain("foreground");
    const { runs } = yield* service.getConversation(owner, {
      conversationId: conversation.id,
      includeRuns: true,
    });
    const limited = rounds >= 64;
    assert.equal(calls, Math.min(rounds, 64));
    assert.equal(finalRequests, Number(limited));
    assert.include(runs?.[0], { status: "completed", failure: null });
    assert.equal(runs?.[0]?.budgetLimited, limited ? true : undefined);
    assert.equal(
      runs?.[0]?.activity?.some((entry) => entry.kind === "budget" && entry.limit === "toolRounds"),
      limited,
    );
    assert.equal(
      runs?.[0]?.text,
      rounds === 65
        ? "I reached this turn’s limit and couldn’t finish."
        : limited
          ? "I reached the limit before I could finish."
          : "I finished checking.",
    );
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});

it.effect("overlaps reads and returns results in call order before executing writes serially", () =>
  Effect.gen(function* () {
    const firstRead = yield* Deferred.make<void>();
    const secondRead = yield* Deferred.make<void>();
    const firstWrite = yield* Deferred.make<void>();
    const secondWrite = yield* Deferred.make<void>();
    const releaseFirstWrite = yield* Deferred.make<void>();
    const order: string[] = [];
    const calls = [
      { toolName: "findNotes", arguments: { query: "first" } },
      { toolName: "findNotes", arguments: { query: "second" } },
      { toolName: "setConversationTitle", arguments: { title: "First", expectedRevision: 2 } },
      { toolName: "setConversationTitle", arguments: { title: "Second", expectedRevision: 3 } },
    ] as const;
    let requested = false;
    const driver = makeSilanLayer(
      (request) => {
        if (!requested) {
          requested = true;
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            ...[1, 0, 3, 2].map((index): SilanModelStreamEvent => ({
              type: "toolCallCompleted",
              index,
              toolCallId: String(index),
              ...calls[index]!,
            })),
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        assert.deepEqual(
          request.messages.flatMap((message) =>
            message.role === "tool" ? [message.toolCallId] : [],
          ),
          ["0", "1", "2", "3"],
        );
        return reply("Finished.");
      },
      true,
      undefined,
      undefined,
      (service) => ({
        ...service,
        findRunNotePages: (job, run, input) =>
          Effect.gen(function* () {
            if (input.query === "first") {
              yield* Deferred.succeed(firstRead, undefined);
              yield* Deferred.await(secondRead);
            }
            const found = yield* service.findRunNotePages(job, run, input);
            if (input.query === "second") yield* Deferred.succeed(secondRead, undefined);
            return found;
          }),
        setRunConversationTitle: (job, run, input) =>
          Effect.gen(function* () {
            order.push(input.title);
            if (input.title === "First") {
              yield* Deferred.succeed(firstWrite, undefined);
              yield* Deferred.await(releaseFirstWrite);
            } else {
              yield* Deferred.succeed(secondWrite, undefined);
            }
            return yield* service.setRunConversationTitle(job, run, input);
          }),
      }),
    );
    yield* Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const { runId } = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: {
          content: "Look up the notes and rename this conversation.",
          runRequest: { materials: [] },
        },
      });
      assert.ok(runId);
      const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
      yield* awaitToolMilestone(firstRead, worker, "first read");
      yield* awaitToolMilestone(firstWrite, worker, "first write");
      assert.isFalse(yield* Deferred.isDone(secondWrite));
      yield* Deferred.succeed(releaseFirstWrite, undefined);
      yield* Fiber.join(worker);
      assert.deepEqual(order, ["First", "Second"]);
      const runs = yield* SilanRunStore;
      assert.include(yield* runs.get(runId), { status: "completed", text: "Finished." });
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect.each(["timeout", "stop"] as const)("interrupts in-flight reads on %s", (scenario) =>
  Effect.gen(function* () {
    const reading = yield* Deferred.make<void>();
    const interrupted = yield* Deferred.make<void>();
    let requests = 0;
    const driver = makeSilanLayer(
      (request) => {
        if (++requests === 1) return toolReply("findNotes", { query: "stalled" });
        assert.include(request.messages.at(-1)?.content, "toolTimeout");
        return reply("The read timed out.");
      },
      true,
      undefined,
      undefined,
      (service) => ({
        ...service,
        findRunNotePages: () =>
          Deferred.succeed(reading, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
          ),
      }),
    );
    yield* Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const { conversation, runId } = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: { content: "Find stalled notes.", runRequest: { materials: [] } },
      });
      assert.ok(runId);
      const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
      yield* awaitToolMilestone(reading, worker, "read started");
      if (scenario === "stop") {
        yield* service.stopRun(owner, {
          conversationId: conversation.id,
          runId,
          commandId: CommandId.make("stop tool"),
        });
      } else {
        yield* TestClock.adjust("30 seconds");
      }
      yield* Deferred.await(interrupted);
      yield* Fiber.join(worker);
      const { runs } = yield* service.getConversation(owner, {
        conversationId: conversation.id,
        includeRuns: true,
      });
      if (scenario === "stop") {
        assert.equal(requests, 1);
        assert.equal(runs?.[0]?.status, "interrupted");
      } else {
        assert.equal(requests, 2);
        assert.include(runs?.[0], { status: "completed", text: "The read timed out." });
        assert.deepEqual(runs?.[0]?.activity, [
          { kind: "tool", tool: "findNotes", error: "toolTimeout", durationMs: 30_000 },
        ]);
      }
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect("publishes and replaces the run checklist on a plan revision", () =>
  Effect.gen(function* () {
    const revising = yield* Deferred.make<void>();
    const revise = yield* Deferred.make<void>();
    const initial = [
      { step: "Inspect the note", status: "in_progress" },
      { step: "Summarize", status: "pending" },
    ] as const;
    const revised = [
      { step: "Inspect the note", status: "done" },
      { step: "Draft the recap", status: "in_progress" },
    ] as const;
    let requests = 0;
    const driver = makeSilanLayer((request) => {
      switch (++requests) {
        case 1:
          return toolReply("updatePlan", { steps: initial });
        case 2:
          assert.include(request.messages.at(-1)?.content, '"updated":true');
          return Stream.fromEffect(
            Deferred.succeed(revising, undefined).pipe(Effect.andThen(Deferred.await(revise))),
          ).pipe(Stream.flatMap(() => toolReply("updatePlan", { steps: revised })));
        default:
          return reply("Plan revised.");
      }
    });
    yield* Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const { conversation } = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: {
          content: "Inspect the note, then summarize it.",
          runRequest: { materials: [] },
        },
      });
      const readRun = service.getConversation(owner, {
        conversationId: conversation.id,
        includeRuns: true,
      });
      const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
      yield* awaitToolMilestone(revising, worker, "plan revision");
      assert.deepEqual((yield* readRun).runs?.[0]?.activity, [{ kind: "plan", steps: initial }]);
      yield* Deferred.succeed(revise, undefined);
      yield* Fiber.join(worker);
      assert.deepEqual((yield* readRun).runs?.[0]?.activity, [{ kind: "plan", steps: revised }]);
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect.each(["tokens", "cost"] as const)(
  "finalizes when reported usage reaches the %s budget",
  (limit) => {
    const driver = makeSilanLayer((request) => {
      // Run usage is persisted on the run summary, never fed back into model messages.
      assert.notInclude(JSON.stringify(request.messages), '"kind":"usage"');
      return request.tools
        ? Stream.make<ReadonlyArray<SilanModelStreamEvent>>(
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "must-not-run",
              toolName: "searchMemory",
              arguments: { query: "saved" },
            },
            {
              type: "completed",
              finishReason: "tool_calls",
              usage: {
                inputTokens: limit === "tokens" ? 1_000_000 : 10,
                outputTokens: 10,
                totalTokens: limit === "tokens" ? 1_000_010 : 20,
                ...(limit === "cost" ? { costUsd: 1 } : {}),
              },
            },
          )
        : Stream.drain(Stream.fromEffect(TestClock.adjust(300))).pipe(
            Stream.concat(
              Stream.fromIterable<SilanModelStreamEvent>([
                started,
                { type: "textDelta", text: "I reached the limit before checking." },
              ]),
            ),
            Stream.concat(Stream.drain(Stream.fromEffect(TestClock.adjust(100)))),
            Stream.concat(Stream.fromIterable<SilanModelStreamEvent>([completed])),
          );
    });
    return Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const { conversation } = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: {
          content: "Check the saved understanding.",
          runRequest: { materials: [] },
        },
      });
      yield* runtime.drain("foreground");
      const { runs } = yield* service.getConversation(owner, {
        conversationId: conversation.id,
        includeRuns: true,
      });
      assert.include(runs?.[0], {
        status: "completed",
        budgetLimited: true,
        text: "I reached the limit before checking.",
      });
      assert.deepEqual(runs?.[0]?.activity, [{ kind: "budget", limit }]);
      assert.include(runs?.[0]?.usage, {
        modelCalls: 2,
        inputTokens: limit === "tokens" ? 1_000_000 : 10,
        outputTokens: 10,
        durationMs: 400,
        firstTokenMs: 300,
        ...(limit === "cost" ? { costUsd: 1 } : {}),
      });
      assert.isUndefined(runs?.[0]?.usage?.cachedInputTokens);
      if (limit === "tokens") assert.isUndefined(runs?.[0]?.usage?.costUsd);
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  },
);

it.effect("lets Silan recheck status and counts only identical writes in the current run", () => {
  const title = { expectedRevision: 1, title: "First title" };
  const statusCalls = [["checkWork", {}]] as const;
  const nonWriteCalls = [
    ["findNotes", { query: "Birch", limit: 1 }],
    ["recallToolResult", { id: "r999.0" }],
    ["updatePlan", { steps: [{ step: "Check Work", status: "done" }] }],
  ] as const;
  const calls = [
    ...statusCalls.flatMap((call) => [call, call, call]),
    ...nonWriteCalls.flatMap((call) => [call, call]),
    ["setConversationTitle", title],
    ["setConversationTitle", { expectedRevision: 1, title: "Second title" }],
    ["setConversationTitle", { title: title.title, expectedRevision: 1 }],
    ["setConversationTitle", title],
  ] as const;
  let requests = 0;
  const driver = makeSilanLayer((request) => {
    const step = requests++;
    const last = request.messages.at(-1);
    const previousTool = calls[step - 1]?.[0];
    if (previousTool === "checkWork") assert.equal(last?.content, '{"works":[]}');
    if (previousTool === "findNotes") assert.include(last?.content, '"pages":[]');
    if (previousTool === "recallToolResult")
      assert.include(last?.content, '"error":"toolResultNotFound"');
    if (previousTool === "updatePlan") assert.include(last?.content, '"updated":true');
    if (step === calls.length) {
      expect(JSON.parse(last?.content ?? "{}")).toEqual({
        error: "repeatedToolCall",
        retryable: false,
        message: "Do not retry this call. Finish your reply using completed results.",
      });
      return reply("Finished the checks.");
    }
    if (step === calls.length + 1) return toolReply("setConversationTitle", title);
    if (step === calls.length + 2) {
      assert.include(last?.content, '"error":"SilanRevisionConflictError"');
      return reply("The title has already changed.");
    }
    const [toolName, args] = calls[step]!;
    return toolReply(toolName, args);
  });
  return Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const { conversation } = yield* service.createConversation(owner, {
      ...createInput,
      initialMessage: {
        content: "Check the Work and rename this conversation.",
        runRequest: { materials: [] },
      },
    });
    yield* runtime.drain("foreground");
    const { runs } = yield* service.getConversation(owner, {
      conversationId: conversation.id,
      includeRuns: true,
    });
    assert.include(runs?.[0], { status: "completed", text: "Finished the checks." });
    expect(
      runs?.[0]?.activity?.filter(
        (entry) => entry.kind === "tool" && entry.error === "repeatedToolCall",
      ),
    ).toEqual([
      { kind: "tool", tool: "setConversationTitle", error: "repeatedToolCall", durationMs: 0 },
    ]);
    const current = yield* service.getConversation(owner, { conversationId: conversation.id });
    const next = yield* service.appendUserMessage(owner, {
      ...generatingInput,
      conversationId: conversation.id,
      expectedRevision: current.conversation.revision,
      content: "Try the title again.",
    });
    yield* runtime.drain("foreground");
    const detail = yield* service.getConversation(owner, {
      conversationId: conversation.id,
      includeRuns: true,
    });
    assert.include(
      detail.runs?.find(({ id }) => id === next.runId),
      {
        status: "completed",
        text: "The title has already changed.",
      },
    );
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});

it.effect("uses the last request for a worded reply when a model round hits the run deadline", () =>
  Effect.gen(function* () {
    const startedRound = yield* Deferred.make<void>();
    const driver = makeSilanLayer((request) =>
      request.tools
        ? Stream.fromEffect(Deferred.succeed(startedRound, undefined)).pipe(
            Stream.flatMap(() => Stream.never),
          )
        : reply("I ran out of time before I could finish."),
    );
    yield* Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const { conversation } = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: {
          content: "Check the saved understanding.",
          runRequest: { materials: [] },
        },
      });
      const running = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
      yield* Deferred.await(startedRound);
      yield* TestClock.adjust("370 seconds");
      yield* Fiber.join(running);
      const { runs } = yield* service.getConversation(owner, {
        conversationId: conversation.id,
        includeRuns: true,
      });
      assert.include(runs?.[0], {
        status: "completed",
        failure: null,
        budgetLimited: true,
        text: "I ran out of time before I could finish.",
      });
      assert.deepEqual(runs?.[0]?.activity, [{ kind: "budget", limit: "wallClock" }]);
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect(
  "runs a bounded subtask using only its supplied excerpts and charges usage to the parent",
  () => {
    let requests = 0;
    const driver = makeSilanLayer((request) => {
      requests += 1;
      if (requests === 1) {
        assert.ok(request.tools?.some(({ name }) => name === "delegateSubtask"));
        return toolReply("delegateSubtask", {
          task: "Summarize the excerpt",
          materials: ["The inventory contains three boxes."],
        });
      }
      if (requests === 2) {
        assert.deepEqual(
          request.tools?.map(({ name }) => name),
          ["inspectSubtaskMaterial"],
        );
        const context = JSON.stringify(request.messages);
        assert.include(context, "Summarize the excerpt");
        assert.notInclude(context, "Private parent context");
        return toolReply("inspectSubtaskMaterial", { index: 0 });
      }
      if (requests === 3) {
        assert.include(request.messages.at(-1)?.content, "The inventory contains three boxes.");
        const blockedTools = ["saveMemory", "proposeWorkingRule", "startWork", "delegateSubtask"];
        return Stream.fromIterable<SilanModelStreamEvent>([
          started,
          ...blockedTools.map((toolName, index) => ({
            type: "toolCallCompleted" as const,
            toolName,
            index,
            toolCallId: toolName,
            arguments: {},
          })),
          { type: "completed", finishReason: "tool_calls" },
        ]);
      }
      if (requests === 4) {
        assert.include(request.messages.at(-1)?.content, "toolUnavailable");
        return Stream.fromIterable<SilanModelStreamEvent>([
          started,
          { type: "textDelta", text: "There are three boxes." },
          {
            type: "completed",
            finishReason: "stop",
            usage: { inputTokens: 800, outputTokens: 10, totalTokens: 810, costUsd: 1 },
          },
        ]);
      }
      assert.isUndefined(request.tools);
      assert.include(request.messages.at(-1)?.content, "There are three boxes.");
      assert.include(request.messages.at(-1)?.content, "The inventory contains three boxes.");
      return reply("I found three boxes.");
    });
    return Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const hooks = yield* SilanHooks;
      const phases: string[] = [];
      for (const phase of ["preTool", "postTool", "turnEnd", "runEnd"] as const) {
        yield* hooks.register(phase, "record lifecycle", () =>
          Effect.sync(() => void phases.push(phase)),
        );
      }
      const { conversation } = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: { content: "Private parent context", runRequest: { materials: [] } },
      });
      yield* runtime.drain("foreground");
      assert.deepEqual(phases, ["preTool", "postTool", "turnEnd", "turnEnd", "runEnd"]);
      const { runs } = yield* service.getConversation(owner, {
        conversationId: conversation.id,
        includeRuns: true,
      });
      assert.include(runs?.[0], { text: "I found three boxes.", budgetLimited: true });
      assert.includeDeepMembers(
        [...(runs?.[0]?.activity ?? [])],
        [
          { kind: "subtask", status: "completed", target: "Summarize the excerpt", durationMs: 0 },
          { kind: "budget", limit: "cost" },
        ],
      );
      // Five model calls ran (parent rounds plus the delegated subtask); only the
      // subtask's final call reported usage, and it all lands on the parent run.
      assert.include(runs?.[0]?.usage, {
        modelCalls: 5,
        inputTokens: 800,
        outputTokens: 10,
        costUsd: 1,
      });
      assert.isUndefined(runs?.[0]?.usage?.cachedInputTokens);
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  },
);
