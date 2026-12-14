import * as Effect from "effect/Effect";
import type * as Sse from "effect/encoding/Sse";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  ANTHROPIC_INTERLEAVED_THINKING_BETA,
  ANTHROPIC_VERSION,
  buildAnthropicRequestPayload,
  buildAnthropicTools,
  isInterleavedThinkingModel,
  normalizeAnthropicBaseUrl,
  resolveAnthropicThinkingConfig,
} from "./AnthropicWire.ts";
import {
  DEFAULT_FIRST_OUTPUT_TIMEOUT_MS,
  MAX_MODEL_TOOL_CALLS,
  type FirstOutputWindow,
  buildToolArgumentByteLimits,
  firstOutputBound,
  isVisionUnsupportedError,
  openModelStream,
  providerErrorMessage,
  readSse,
  reportedCost,
} from "./ModelSseStream.ts";
import {
  DriverModelError,
  NonNegativeInt,
  TrimmedNonEmptyString,
  type DriverConnection,
  type DriverModelRequest,
  type DriverReasoningEffort,
  type DriverReasoningItem,
  type DriverStreamEvent,
  type DriverTokenUsage,
  type ModelDriverClient,
} from "./ModelTypes.ts";

const MAX_FRAME_BYTES = 512 * 1024;
const utf8 = new TextEncoder();

const AnthropicUsagePatch = Schema.Struct({
  input_tokens: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
  output_tokens: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
  cache_creation_input_tokens: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
  cache_read_input_tokens: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
  cost: Schema.optionalKey(Schema.Unknown),
});

const AnthropicEventSchema = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.optionalKey(Schema.String),
    index: Schema.optionalKey(Schema.Unknown),
    message: Schema.optionalKey(
      Schema.Struct({
        id: Schema.optionalKey(TrimmedNonEmptyString),
        model: Schema.optionalKey(TrimmedNonEmptyString),
        usage: Schema.optionalKey(Schema.NullOr(AnthropicUsagePatch)),
      }),
    ),
    content_block: Schema.optionalKey(Schema.Unknown),
    delta: Schema.optionalKey(Schema.Unknown),
    usage: Schema.optionalKey(Schema.NullOr(AnthropicUsagePatch)),
    error: Schema.optionalKey(
      Schema.Struct({
        type: Schema.optionalKey(Schema.String),
        message: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
);
const decodeEvent = Schema.decodeUnknownResult(AnthropicEventSchema);

const BlockStartSchema = Schema.Struct({
  type: Schema.String,
  text: Schema.optionalKey(Schema.String),
  thinking: Schema.optionalKey(Schema.String),
  signature: Schema.optionalKey(Schema.String),
  data: Schema.optionalKey(Schema.String),
  id: Schema.optionalKey(TrimmedNonEmptyString),
  name: Schema.optionalKey(TrimmedNonEmptyString),
  input: Schema.optionalKey(Schema.Unknown),
});
const decodeBlockStart = Schema.decodeUnknownResult(BlockStartSchema);

const BlockDeltaSchema = Schema.Struct({
  type: Schema.String,
  text: Schema.optionalKey(Schema.String),
  thinking: Schema.optionalKey(Schema.String),
  signature: Schema.optionalKey(Schema.String),
  partial_json: Schema.optionalKey(Schema.String),
});
const decodeBlockDelta = Schema.decodeUnknownResult(BlockDeltaSchema);

const MessageDeltaSchema = Schema.Struct({
  stop_reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const decodeMessageDelta = Schema.decodeUnknownResult(MessageDeltaSchema);

const decodeArguments = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.JsonObject));
const isIndex = Schema.is(NonNegativeInt);
const isJsonObject = Schema.is(Schema.JsonObject);

interface PendingThinkingBlock {
  readonly kind: "thinking";
  thinking: string;
  signature: string;
}

interface PendingRedactedThinkingBlock {
  readonly kind: "redacted_thinking";
  readonly data: string;
}

interface PendingToolCall {
  readonly kind: "tool_use";
  readonly toolCallId: string;
  readonly toolName: string;
  readonly fragments: string[];
  readonly initialInput?: Schema.JsonObject;
  bytes: number;
}

type PendingBlock = PendingThinkingBlock | PendingRedactedThinkingBlock | PendingToolCall;

function anthropicErrorReason(errorType: string | undefined): DriverModelError["reason"] {
  switch (errorType) {
    case "authentication_error":
    case "permission_error":
      return "authenticationFailed";
    case "not_found_error":
      return "modelNotFound";
    case "rate_limit_error":
    case "overloaded_error":
      return "rateLimited";
    case "api_error":
      return "transportError";
    default:
      return "protocolError";
  }
}

function readEvents(
  response: HttpClientResponse.HttpClientResponse,
  requestedModel: string,
  apiKey: string | undefined,
  firstOutput: FirstOutputWindow,
  hasImages: boolean,
  maxArgumentBytes: (toolName: string) => number,
): Stream.Stream<DriverStreamEvent, DriverModelError> {
  let completed = false;
  let servedModel = requestedModel;
  let responseId: string | undefined;
  let stopReason: string | undefined;
  let seenUsage = false;
  let baseInputTokens = 0;
  let cacheCreationInputTokens = 0;
  let cacheReadInputTokens: number | undefined;
  let outputTokens = 0;
  let upstreamCost: { readonly costUsd?: number } = {};

  const blocks = new Map<number, PendingBlock>();
  const toolCallIds = new Set<string>();
  const toolCalls = new Map<number, PendingToolCall>();
  const reasoning = new Map<number, DriverReasoningItem>();
  const invalid = new DriverModelError({ reason: "protocolError" });

  const applyUsage = (
    patch:
      | {
          readonly input_tokens?: number | null | undefined;
          readonly output_tokens?: number | null | undefined;
          readonly cache_creation_input_tokens?: number | null | undefined;
          readonly cache_read_input_tokens?: number | null | undefined;
          readonly cost?: unknown;
        }
      | null
      | undefined,
  ) => {
    if (!patch) return;
    seenUsage = true;
    if (typeof patch.input_tokens === "number") baseInputTokens = patch.input_tokens;
    if (typeof patch.cache_creation_input_tokens === "number") {
      cacheCreationInputTokens = patch.cache_creation_input_tokens;
    }
    if (typeof patch.cache_read_input_tokens === "number") {
      cacheReadInputTokens = patch.cache_read_input_tokens;
    }
    if (typeof patch.output_tokens === "number") outputTokens = patch.output_tokens;
    const cost = reportedCost(patch);
    if (cost.costUsd !== undefined) upstreamCost = cost;
  };

  // Per-frame SSE decoding shares the enclosing AnthropicMessagesDriver.connect span.
  const readFrame = Effect.fnUntraced(function* (frame: Sse.Event) {
    if (utf8.encode(frame.data).byteLength > MAX_FRAME_BYTES) return yield* invalid;
    const decoded = decodeEvent(frame.data);
    if (Result.isFailure(decoded)) {
      const providerMessage = providerErrorMessage(frame.data, apiKey);
      return yield* new DriverModelError({
        reason:
          hasImages && isVisionUnsupportedError(undefined, providerMessage)
            ? "visionUnsupported"
            : "protocolError",
        ...(providerMessage === undefined ? {} : { providerMessage }),
      });
    }
    const event = decoded.success;
    const type = event.type ?? frame.event;
    if (type === "ping") return [] as DriverStreamEvent[];

    if (type === "error" || frame.event === "error") {
      const providerMessage =
        typeof event.error?.message === "string"
          ? providerErrorMessage(event.error.message, apiKey, true)
          : providerErrorMessage(frame.data, apiKey);
      return yield* new DriverModelError({
        reason:
          hasImages && isVisionUnsupportedError(undefined, providerMessage)
            ? "visionUnsupported"
            : anthropicErrorReason(event.error?.type),
        ...(providerMessage === undefined ? {} : { providerMessage }),
      });
    }

    const events: DriverStreamEvent[] = [];

    switch (type) {
      case "message_start": {
        if (!event.message) return yield* invalid;
        applyUsage(event.message.usage);
        if (event.message.model !== undefined) servedModel = event.message.model;
        if (event.message.id !== undefined) responseId = event.message.id;
        break;
      }
      case "content_block_start": {
        if (!isIndex(event.index)) return yield* invalid;
        const blockResult = decodeBlockStart(event.content_block);
        if (Result.isFailure(blockResult)) return yield* invalid;
        const block = blockResult.success;
        if (block.type === "text") {
          if (block.text && block.text.length > 0) {
            events.push({ type: "text-delta", text: block.text });
          }
          break;
        }
        if (block.type === "thinking") {
          const initialThinking = block.thinking ?? "";
          blocks.set(event.index, {
            kind: "thinking",
            thinking: initialThinking,
            signature: block.signature ?? "",
          });
          if (initialThinking.length > 0) {
            events.push({ type: "reasoning-delta", text: initialThinking });
          }
          break;
        }
        if (block.type === "redacted_thinking") {
          if (!block.data || block.data.length === 0) return yield* invalid;
          blocks.set(event.index, { kind: "redacted_thinking", data: block.data });
          break;
        }
        if (block.type === "tool_use") {
          if (
            block.id === undefined ||
            block.name === undefined ||
            block.id.length > 128 ||
            block.name.length > 128 ||
            toolCallIds.has(block.id) ||
            toolCalls.size >= MAX_MODEL_TOOL_CALLS
          ) {
            return yield* new DriverModelError({ reason: "protocolError", toolIndex: event.index });
          }
          const pending: PendingToolCall = {
            kind: "tool_use",
            toolCallId: block.id,
            toolName: block.name,
            fragments: [],
            ...(isJsonObject(block.input) ? { initialInput: block.input } : {}),
            bytes: 0,
          };
          toolCallIds.add(block.id);
          toolCalls.set(event.index, pending);
          blocks.set(event.index, pending);
        }
        break;
      }
      case "content_block_delta": {
        if (!isIndex(event.index)) return yield* invalid;
        const deltaResult = decodeBlockDelta(event.delta);
        if (Result.isFailure(deltaResult)) return yield* invalid;
        const delta = deltaResult.success;
        switch (delta.type) {
          case "text_delta":
            if (typeof delta.text !== "string") return yield* invalid;
            if (delta.text.length > 0) events.push({ type: "text-delta", text: delta.text });
            break;
          case "thinking_delta": {
            if (typeof delta.thinking !== "string") return yield* invalid;
            const block = blocks.get(event.index);
            if (block?.kind === "thinking") block.thinking += delta.thinking;
            if (delta.thinking.length > 0) {
              events.push({ type: "reasoning-delta", text: delta.thinking });
            }
            break;
          }
          case "signature_delta": {
            if (typeof delta.signature !== "string") return yield* invalid;
            const block = blocks.get(event.index);
            if (block?.kind === "thinking") block.signature += delta.signature;
            break;
          }
          case "input_json_delta": {
            if (typeof delta.partial_json !== "string") return yield* invalid;
            const call = toolCalls.get(event.index);
            if (!call) {
              return yield* new DriverModelError({
                reason: "protocolError",
                toolIndex: event.index,
              });
            }
            call.bytes += utf8.encode(delta.partial_json).byteLength;
            if (call.bytes > maxArgumentBytes(call.toolName)) {
              return yield* new DriverModelError({
                reason: "invalidToolCallArguments",
                toolIndex: event.index,
              });
            }
            if (delta.partial_json.length > 0) call.fragments.push(delta.partial_json);
            break;
          }
        }
        break;
      }
      case "content_block_stop": {
        if (!isIndex(event.index)) return yield* invalid;
        const block = blocks.get(event.index);
        if (block?.kind === "thinking" && block.signature.length > 0) {
          reasoning.set(event.index, {
            index: event.index,
            item: {
              type: "thinking",
              thinking: block.thinking,
              signature: block.signature,
            },
          });
        } else if (block?.kind === "redacted_thinking") {
          reasoning.set(event.index, {
            index: event.index,
            item: {
              type: "redacted_thinking",
              data: block.data,
            },
          });
        }
        break;
      }
      case "message_delta": {
        const messageDelta = decodeMessageDelta(event.delta);
        if (Result.isFailure(messageDelta)) return yield* invalid;
        if (messageDelta.success.stop_reason != null) {
          stopReason = messageDelta.success.stop_reason;
        }
        applyUsage(event.usage);
        break;
      }
      case "message_stop": {
        if (stopReason === undefined) return yield* invalid;
        const truncated = stopReason === "max_tokens";
        if (!truncated) {
          for (const [index, call] of [...toolCalls].sort(([a], [b]) => a - b)) {
            const raw = call.fragments.join("");
            const args =
              raw === "" && call.initialInput !== undefined
                ? Result.succeed(call.initialInput)
                : raw === ""
                  ? Result.succeed({} as Schema.JsonObject)
                  : decodeArguments(raw);
            if (Result.isFailure(args)) {
              return yield* new DriverModelError({
                reason: "invalidToolCallArguments",
                toolIndex: index,
              });
            }
            events.push({
              type: "tool-call",
              index,
              toolCallId: call.toolCallId,
              toolName: call.toolName,
              arguments: args.success,
            });
          }
        }

        let usage: DriverTokenUsage | undefined;
        if (seenUsage) {
          const inputTokens =
            baseInputTokens + cacheCreationInputTokens + (cacheReadInputTokens ?? 0);
          usage = {
            inputTokens,
            outputTokens,
            totalTokens: inputTokens + outputTokens,
            ...(cacheReadInputTokens === undefined
              ? {}
              : { cachedInputTokens: cacheReadInputTokens }),
            ...(upstreamCost.costUsd === undefined ? {} : { costUsd: upstreamCost.costUsd }),
          };
          events.push({ type: "usage", usage });
        }

        const reasoningItems = [...reasoning.values()].sort((a, b) => a.index - b.index);
        completed = true;
        events.push({
          type: "finish",
          finishReason: truncated ? "length" : toolCalls.size > 0 ? "tool_calls" : "stop",
          model: servedModel,
          ...(responseId === undefined ? {} : { responseId }),
          ...(usage === undefined ? {} : { usage }),
          ...(truncated || reasoningItems.length === 0 ? {} : { reasoning: reasoningItems }),
        });
        break;
      }
    }
    return events;
  });

  return readSse(response, MAX_FRAME_BYTES, firstOutput).pipe(
    Stream.mapEffect(readFrame),
    Stream.takeUntil(() => completed),
    Stream.flattenIterable,
    Stream.concat(
      Stream.fromEffect(
        Effect.suspend(() =>
          completed ? Effect.void : Effect.fail(new DriverModelError({ reason: "prematureEof" })),
        ),
      ).pipe(Stream.drain),
    ),
    firstOutputBound(firstOutput),
  );
}

export const connect = Effect.fn("SilanDrivers.AnthropicMessagesDriver.connect")(function* (
  connection: DriverConnection,
  input: DriverModelRequest,
  signal?: AbortSignal,
) {
  const requestedEffort: DriverReasoningEffort | undefined =
    input.reasoningEffort === null
      ? undefined
      : (input.reasoningEffort ?? connection.reasoningEffort);
  const normalizedBaseUrl = normalizeAnthropicBaseUrl(connection.baseUrl);
  const endpointUrl = `${normalizedBaseUrl}/messages`;
  const timeoutMs =
    input.firstOutputTimeoutMs ??
    connection.firstOutputTimeoutMs ??
    DEFAULT_FIRST_OUTPUT_TIMEOUT_MS;
  const wirePayload = buildAnthropicRequestPayload(input.messages);
  const wireTools = buildAnthropicTools(input.tools);
  const hasImages = input.messages.some(
    (message) => message.role === "user" && (message.images?.length ?? 0) > 0,
  );

  const makeRequest = (disableThinking: boolean) => {
    const { maxTokens, thinking } = resolveAnthropicThinkingConfig({
      requestedMaxTokens: input.maxTokens,
      effort: requestedEffort,
      disableThinking,
    });
    const includeInterleavedBeta =
      thinking !== undefined &&
      (wireTools?.length ?? 0) > 0 &&
      isInterleavedThinkingModel(input.model);

    let request = HttpClientRequest.post(endpointUrl).pipe(
      HttpClientRequest.setHeader("anthropic-version", ANTHROPIC_VERSION),
      HttpClientRequest.bodyJsonUnsafe({
        model: input.model,
        max_tokens: maxTokens,
        stream: true,
        ...wirePayload,
        ...(wireTools ? { tools: wireTools } : {}),
        ...(thinking !== undefined ? { thinking } : {}),
        ...(thinking === undefined && input.temperature !== undefined
          ? { temperature: input.temperature }
          : {}),
      }),
    );
    const trimmedKey = (connection.apiKey ?? "").trim();
    if (trimmedKey !== "") {
      request = HttpClientRequest.setHeader(request, "x-api-key", trimmedKey);
    }
    if (includeInterleavedBeta) {
      request = HttpClientRequest.setHeader(
        request,
        "anthropic-beta",
        ANTHROPIC_INTERLEAVED_THINKING_BETA,
      );
    }
    return { request, sentThinking: thinking !== undefined };
  };

  const openWithThinkingFlag = (disableThinking: boolean) => {
    const built = makeRequest(disableThinking);
    return openModelStream(built.request, connection.apiKey, signal, timeoutMs, {
      hasImages,
      authMode: "none",
    }).pipe(Effect.map((opened) => ({ ...opened, sentThinking: built.sentThinking })));
  };

  const isUnsupportedParamError = (error: DriverModelError) =>
    error.reason !== "visionUnsupported" && (error.status === 400 || error.status === 422);

  const initialWillSendThinking =
    resolveAnthropicThinkingConfig({
      requestedMaxTokens: input.maxTokens,
      effort: requestedEffort,
    }).thinking !== undefined;

  const opened = yield* openWithThinkingFlag(false).pipe(
    Effect.catchIf(
      (error) => initialWillSendThinking && isUnsupportedParamError(error),
      () => openWithThinkingFlag(true),
    ),
  );

  const argLimits = buildToolArgumentByteLimits(input.tools);
  return readEvents(
    opened.response,
    input.model,
    connection.apiKey,
    opened.firstOutput,
    hasImages,
    argLimits.limitFor,
  );
});

export function stream(
  connection: DriverConnection,
  input: DriverModelRequest,
  signal?: AbortSignal,
): Stream.Stream<DriverStreamEvent, DriverModelError, HttpClient.HttpClient> {
  return Stream.unwrap(connect(connection, input, signal));
}

export function makeClient(connection: DriverConnection): ModelDriverClient<HttpClient.HttpClient> {
  return {
    stream: (request, signal) => stream(connection, request, signal),
    completeText: Effect.fn("SilanDrivers.AnthropicMessagesDriver.completeText")(function* (
      request: DriverModelRequest,
      signal?: AbortSignal,
    ) {
      return yield* stream(connection, request, signal).pipe(
        Stream.runFold(
          () => "",
          (acc, event) => (event.type === "text-delta" ? acc + event.text : acc),
        ),
      );
    }),
  };
}
