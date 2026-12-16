import type { SilanReasoningEffort } from "@t3tools/contracts";
import { isWellFormedUnicode } from "@t3tools/contracts/silan/domain";
import type {
  SilanModelMessage,
  SilanModelReasoningItem,
  SilanModelRequest,
  SilanModelTokenUsage,
  SilanModelToolCall,
  SilanRunActivity,
  SilanRunFailure,
  SilanRunUsage,
} from "@t3tools/contracts/silan/protocol";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as SqlError from "effect/sql/SqlError";

import { bytes, silanOutputBudget } from "../context/SilanContext.ts";
import type { SilanChannel } from "../foundation/SilanOutbox.ts";
import { resolveLightweightReasoningEffort } from "../model/OpenAIResponsesDriver.ts";
import type { SilanModelBinding } from "../model/SilanModelDriver.ts";
import { buildToolArgumentByteLimits, SILAN_MAX_MODEL_TOOL_CALLS } from "../model/OpenAIStream.ts";
import { summarizeSilanToolTarget } from "./SilanTools.ts";

export const MAX_TOOL_ROUNDS = 64;
export const MAX_ROUND_CALLS = 24;
export const READ_TOOL_CONCURRENCY = 4;
export const TOOL_TIMEOUT = Duration.seconds(30);
// delegateSubtask runs its own bounded LLM rounds, so it gets a wider envelope
// than a single host tool call.
export const SUBTASK_TOOL_TIMEOUT = Duration.seconds(90);
export const MAX_ANSWER_BYTES = 65_536;
export const RUN_TIMEOUT = Duration.minutes(5);
export const MAX_RUN_TOKENS = 1_000_000;
export const MAX_RUN_COST_USD = 1;
export const FINAL_REPLY_TIMEOUT = Duration.seconds(30);
export const FINAL_REPLY_RESERVE_MS = 15_000;
export const FINAL_REPLY_TOKENS = 4_096;
export const MAX_TRUNCATION_RECOVERIES = 2;
export const BUDGET_REPLY = "I reached this turn’s limit and couldn’t finish.";
export const BUDGET_REPLY_ZH = "本轮已达生成上限，未能完成全部步骤；你可以让我从当前进度继续。";
const MAX_MODEL_EVENTS = 16_384;
export const runtimeEncoder = new TextEncoder();

export function selectBudgetReply(input: string): string {
  return /[\u3400-\u9fff]/u.test(input) ? BUDGET_REPLY_ZH : BUDGET_REPLY;
}

export function resolveFinalizingReasoningEffort(
  model: string,
  configuredEffort?: SilanReasoningEffort | null,
): SilanReasoningEffort | null | undefined {
  const lightweight = resolveLightweightReasoningEffort(model, configuredEffort);
  if (lightweight !== undefined) return lightweight;
  return configuredEffort === undefined ? undefined : null;
}

export function computeRoundMaxTokens(options: {
  readonly finalizing: boolean;
  readonly effectiveOutputCap: number;
  readonly window: number;
  readonly estimatedInput: number | undefined;
  readonly workTokenBudget: number;
  readonly usedTokens: number;
}): number {
  const { finalizing, effectiveOutputCap, window, estimatedInput, workTokenBudget, usedTokens } =
    options;
  if (estimatedInput === undefined) return effectiveOutputCap;
  const windowSafeCap = Math.max(1_024, window - Math.ceil(estimatedInput) - 1_024);
  if (finalizing) return Math.min(effectiveOutputCap, windowSafeCap);
  const remainingRunTokens = workTokenBudget - usedTokens;
  if (remainingRunTokens <= 0) return 0;
  return Math.min(effectiveOutputCap, windowSafeCap, remainingRunTokens);
}

export function buildTruncationRecoveryMessages(
  roundVisibleText: string,
): ReadonlyArray<SilanModelMessage> {
  if (roundVisibleText.trim()) {
    return [
      { role: "assistant", content: roundVisibleText },
      {
        role: "system",
        content:
          "Your previous response hit the per-round output limit mid-reply. Continue seamlessly from the exact cut-off point without repeating any text already output.",
      },
    ];
  }
  return [
    {
      role: "system",
      content:
        "The previous round hit the per-round output limit before completing a tool call or visible reply. Continue with tools available: split large edits into smaller batches or use replaceNoteMarkdown for whole-page/section rewrites, and keep reasoning concise.",
    },
  ];
}

export type SilanWorkChannel = SilanChannel | "title";
export type ToolResult = Extract<SilanModelMessage, { role: "tool" }>;
export type CompactedResult = {
  readonly id: string;
  readonly tool: string;
  readonly argumentsDigest: string;
  readonly resultTokens: number;
  readonly summary?: string;
  // Marked when the result was still in use but had to yield so the assembled
  // context stays inside the hard budget; see compactOldest's fallback.
  readonly protected?: true;
};
export type SavedToolResult = {
  readonly reference: CompactedResult;
  readonly content: string;
  // inspectMaterial pages record their material, recallToolResult outputs record
  // the compacted id they paged, and openMemory/readMemoryEvidence record the round
  // they were opened; all three feed the in-use protection rule.
  readonly materialId: string | undefined;
  readonly recalled: string | undefined;
  readonly openedMemoryRound: number | undefined;
};
// Per-run model usage accumulates in memory and is persisted once when the run settles.
export interface RunUsage {
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  reasoningTokens: number;
  costUsd: number;
  sawCached: boolean;
  sawReasoning: boolean;
  sawCost: boolean;
  firstTextAt?: number;
  readonly startedAt: number;
}
export type RunExchange =
  | {
      readonly messages: ReadonlyArray<SilanModelMessage>;
      readonly results: ReadonlyArray<SavedToolResult>;
      readonly estimatedSize: number;
    }
  | { readonly messages: ReadonlyArray<SilanModelMessage> };

export const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const encodeArguments = Schema.encodeSync(Schema.fromJsonString(Schema.JsonObject));

export function addCallUsage(acc: RunUsage, usage: SilanModelTokenUsage | undefined) {
  acc.modelCalls += 1;
  if (usage === undefined) return;
  acc.inputTokens += usage.inputTokens;
  acc.outputTokens += usage.outputTokens;
  if (usage.cachedInputTokens !== undefined) {
    acc.cachedInputTokens += usage.cachedInputTokens;
    acc.sawCached = true;
  }
  if (usage.reasoningTokens !== undefined) {
    acc.reasoningTokens += usage.reasoningTokens;
    acc.sawReasoning = true;
  }
  if (usage.costUsd !== undefined) {
    acc.costUsd += usage.costUsd;
    acc.sawCost = true;
  }
}

export function settleUsage(acc: RunUsage, endedAt: number): SilanRunUsage {
  return {
    modelCalls: acc.modelCalls,
    inputTokens: acc.inputTokens,
    outputTokens: acc.outputTokens,
    ...(acc.sawCached ? { cachedInputTokens: acc.cachedInputTokens } : {}),
    ...(acc.sawReasoning ? { reasoningTokens: acc.reasoningTokens } : {}),
    ...(acc.sawCost ? { costUsd: acc.costUsd } : {}),
    durationMs: Math.max(0, endedAt - acc.startedAt),
    ...(acc.firstTextAt === undefined
      ? {}
      : { firstTokenMs: Math.max(0, acc.firstTextAt - acc.startedAt) }),
  };
}

export function isPrivateToolCall(call: SilanModelToolCall) {
  return (
    call.toolName === "saveMemory" &&
    (call.arguments.origin === "silanInferred" ||
      call.arguments.origin === "thirdPartyClaim" ||
      call.arguments.inferenceCategory !== undefined)
  );
}

export function summarizeCompactedToolCall(call: SilanModelToolCall): string | undefined {
  if (call.toolName === "openMemory" && Array.isArray(call.arguments.memoryIds)) {
    const ids = call.arguments.memoryIds.filter((id): id is string => typeof id === "string");
    return ids.length > 0 ? summarizeSilanToolTarget(`memoryIds: [${ids.join(", ")}]`) : undefined;
  }
  if (call.toolName === "readMemoryEvidence" && typeof call.arguments.memoryId === "string") {
    return summarizeSilanToolTarget(`memoryId: ${call.arguments.memoryId}`);
  }
  if (call.toolName === "searchMemory" && typeof call.arguments.query === "string") {
    return summarizeSilanToolTarget(`query: ${call.arguments.query}`);
  }
  return undefined;
}

export function attachActivityDuration(
  activity: SilanRunActivity | undefined,
  durationMs: number,
  textOffset?: number,
): SilanRunActivity | undefined {
  if (!activity) return undefined;
  const shouldAttachOffset =
    textOffset !== undefined && textOffset > 0 && activity.textOffset === undefined;
  const offsetProp = shouldAttachOffset ? { textOffset } : {};
  switch (activity.kind) {
    case "tool":
    case "inspection":
    case "subtask":
    case "bot":
    case "providerSetup":
    case "credentialRequest":
      return { ...activity, durationMs, ...offsetProp };
    default:
      return shouldAttachOffset ? { ...activity, textOffset } : activity;
  }
}

export const runStreamRound = Effect.fn("SilanRuntime.round")(function* (
  request: SilanModelRequest,
  binding: SilanModelBinding,
  signal: AbortSignal,
  onText: (delta: string) => Effect.Effect<void, SilanRunFailure>,
  onToolCall: Effect.Effect<void, SilanRunFailure> = Effect.void,
  onStarted: Effect.Effect<void, SilanRunFailure | SqlError.SqlError> = Effect.void,
  onReasoning: (delta: string) => Effect.Effect<void, SilanRunFailure> = () => Effect.void,
) {
  const requestedAt = yield* Clock.currentTimeMillis;
  const argLimits = buildToolArgumentByteLimits(request.tools);
  let firstOutputAt: number | undefined;
  let firstTextAt: number | undefined;
  let reasoningChars = 0;
  let eventCount = 0;
  let text = "";
  let started = false;
  let stop: string | undefined;
  let reasoning: ReadonlyArray<SilanModelReasoningItem> | undefined;
  let usage: SilanModelTokenUsage | undefined;
  let reachedOutputCap = false;
  const calls: SilanModelToolCall[] = [];
  const ids = new Set<string>();
  const indexes = new Set<number>();
  const markFirstOutput = Effect.fnUntraced(function* () {
    if (firstOutputAt !== undefined) return;
    firstOutputAt = yield* Clock.currentTimeMillis;
    yield* Effect.annotateCurrentSpan("silan.first_output_ms", firstOutputAt - requestedAt);
  });
  yield* binding.stream(request, signal).pipe(
    Stream.tapError(({ reason, status, providerMessage, toolIndex }) =>
      reason === "aborted"
        ? Effect.void
        : Effect.logWarning("Silan model request failed", {
            reason,
            status,
            providerMessage,
            toolIndex,
          }),
    ),
    Stream.mapError((error): SilanRunFailure => {
      switch (error.reason) {
        case "unconfigured":
          return "modelUnavailable";
        case "rateLimited":
          return "rateLimited";
        case "protocolError":
        case "invalidToolCallArguments":
          return "invalidResponse";
        case "modelTimeout":
          return "modelTimeout";
        case "visionUnsupported":
          return "visionUnsupported";
        default:
          return "modelFailed";
      }
    }),
    Stream.runForEach((event) =>
      Effect.gen(function* () {
        eventCount += 1;
        if (eventCount > MAX_MODEL_EVENTS) return yield* Effect.fail("modelEvents" as const);
        if (stop !== undefined || (event.type === "responseStarted" ? started : !started)) {
          return yield* Effect.fail("invalidResponse" as const);
        }
        switch (event.type) {
          case "responseStarted":
            started = true;
            yield* onStarted;
            break;
          case "reasoningDelta":
            if (!isWellFormedUnicode(event.text))
              return yield* Effect.fail("invalidResponse" as const);
            yield* markFirstOutput();
            reasoningChars += event.text.length;
            yield* onReasoning(event.text);
            break;
          case "textDelta":
            if (!isWellFormedUnicode(event.text))
              return yield* Effect.fail("invalidResponse" as const);
            yield* markFirstOutput();
            if (firstTextAt === undefined) {
              firstTextAt = yield* Clock.currentTimeMillis;
              yield* Effect.annotateCurrentSpan("silan.first_text_ms", firstTextAt - requestedAt);
            }
            yield* onText(event.text);
            text += event.text;
            break;
          case "toolCallDelta":
            yield* markFirstOutput();
            break;
          case "toolCallCompleted": {
            const { type: _type, ...call } = event;
            if (
              !request.tools?.length ||
              ids.has(call.toolCallId) ||
              indexes.has(call.index) ||
              call.toolCallId.length > 128 ||
              call.toolName.length > 128 ||
              bytes(encodeArguments(call.arguments)) > argLimits.limitFor(call.toolName) ||
              calls.length >= SILAN_MAX_MODEL_TOOL_CALLS
            )
              return yield* Effect.fail("invalidResponse" as const);
            yield* markFirstOutput();
            ids.add(call.toolCallId);
            indexes.add(call.index);
            calls.push(call);
            yield* onToolCall;
            break;
          }
          case "completed":
            stop = event.finishReason;
            reasoning = event.reasoning;
            usage = event.usage;
            reachedOutputCap =
              event.usage !== undefined &&
              event.usage.outputTokens >= (request.maxTokens ?? silanOutputBudget());
            break;
        }
      }),
    ),
    Effect.scoped,
  );
  const finishedAt = yield* Clock.currentTimeMillis;
  yield* Effect.logDebug("Silan model round completed", {
    model: request.selection.model,
    finishReason: stop ?? null,
    inputTokens: usage?.inputTokens ?? null,
    cachedInputTokens: usage?.cachedInputTokens ?? null,
    outputTokens: usage?.outputTokens ?? null,
    reasoningTokens: usage?.reasoningTokens ?? null,
    reasoningChars,
    firstOutputMs: firstOutputAt === undefined ? null : Math.max(0, firstOutputAt - requestedAt),
    firstTextMs: firstTextAt === undefined ? null : Math.max(0, firstTextAt - requestedAt),
    durationMs: Math.max(0, finishedAt - requestedAt),
  });
  if (stop === "length") return { text, calls: [], truncated: true, usage };
  if (!((stop === "stop" && calls.length === 0) || (stop === "tool_calls" && calls.length > 0))) {
    return yield* Effect.fail("invalidResponse" as const);
  }
  return {
    text,
    calls: reachedOutputCap ? [] : calls.sort((a, b) => a.index - b.index),
    truncated: reachedOutputCap,
    reasoning,
    usage,
  };
});
