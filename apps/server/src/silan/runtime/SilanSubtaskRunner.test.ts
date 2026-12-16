import { assert, expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { ProviderInstanceId } from "@t3tools/contracts";
import type {
  SilanModelRequest,
  SilanModelStreamEvent,
  SilanModelToolCall,
} from "@t3tools/contracts/silan/protocol";

import type { SilanModelBinding } from "../model/SilanModelDriver.ts";
import { createSubtaskRunner } from "./SilanSubtaskRunner.ts";
import {
  resolveFinalizingReasoningEffort,
  SUBTASK_TOOL_TIMEOUT,
  TOOL_TIMEOUT,
  type RunUsage,
} from "./SilanStreamRound.ts";

const reply = (text: string): Stream.Stream<SilanModelStreamEvent> =>
  Stream.fromIterable<SilanModelStreamEvent>([
    { type: "responseStarted", model: "subtask-model" },
    { type: "textDelta", text },
    { type: "completed", finishReason: "stop" },
  ]);

const subtaskCall = (task: string): SilanModelToolCall => ({
  index: 0,
  toolCallId: "call-subtask",
  toolName: "delegateSubtask",
  arguments: { task, materials: ["The inventory lists three sealed boxes."] },
});

const freshUsage = (): RunUsage => ({
  modelCalls: 0,
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  reasoningTokens: 0,
  costUsd: 0,
  sawCached: false,
  sawReasoning: false,
  sawCost: false,
  startedAt: 0,
});

const runSubtask = (
  model: string,
  requestedReasoningEffort: SilanModelRequest["reasoningEffort"],
  requests: SilanModelRequest[],
) => {
  const binding: SilanModelBinding = {
    selection: { instanceId: ProviderInstanceId.make("silan-test"), model },
    stream: (request) => {
      requests.push(request);
      return reply("There are three boxes.");
    },
  };
  const runner = createSubtaskRunner({
    binding,
    effectiveSelection: binding.selection,
    requestedReasoningEffort,
    signal: new AbortController().signal,
    usage: freshUsage(),
    window: 128_000,
    workTokenBudget: 1_000_000,
    getUsedTokens: () => 0,
    addUsedTokens: () => {},
    getUsedCostUsd: () => 0,
    addUsedCostUsd: () => {},
  });
  return runner(subtaskCall("How many boxes are in the inventory?"));
};

it("widens the tool budget for delegated subtasks beyond the single-call envelope", () => {
  assert.isTrue(Duration.isGreaterThan(SUBTASK_TOOL_TIMEOUT, TOOL_TIMEOUT));
  assert.strictEqual(Duration.toMillis(SUBTASK_TOOL_TIMEOUT), 90_000);
});

it.effect.each([
  // Deep-thinking helper model: the turn's effort must be stripped, not inherited.
  { model: "gemini-4-hydrogen", effort: "high" as const, expected: null },
  { model: "gemini-4-hydrogen", effort: undefined, expected: undefined },
  // gpt-5 family caps at minimal, o/gpt-5.x family at low, whatever the turn asked.
  { model: "gpt-5", effort: "high" as const, expected: "minimal" },
  { model: "gpt-5.4", effort: "xhigh" as const, expected: "low" },
  { model: "o3", effort: "high" as const, expected: "low" },
])(
  "delegateSubtask on $model with turn effort $effort runs child rounds at lightweight effort",
  ({ model, effort, expected }) =>
    Effect.gen(function* () {
      const requests: SilanModelRequest[] = [];
      const outcome = yield* runSubtask(model, effort, requests);

      assert.isNotEmpty(requests);
      for (const request of requests) {
        expect(request.reasoningEffort).toBe(expected);
        expect(request.reasoningEffort).toBe(resolveFinalizingReasoningEffort(model, effort));
      }
      expect(outcome.activity).toMatchObject({ kind: "subtask", status: "completed" });
      const body = JSON.parse(outcome.response.content) as { summary?: string };
      expect(body.summary).toBe("There are three boxes.");
    }),
);
