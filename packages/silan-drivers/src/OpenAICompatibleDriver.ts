import * as Effect from "effect/Effect";
import type * as Sse from "effect/encoding/Sse";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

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
  type DriverStreamEvent,
  type DriverTokenUsage,
  type ModelDriverClient,
} from "./ModelTypes.ts";
import {
  createThoughtTagSplitter,
  extractDeltaReasoning,
  toOpenAIChatMessages,
} from "./OpenAIWire.ts";

export { toOpenAIChatMessages } from "./OpenAIWire.ts";

const MAX_FRAME_BYTES = 32_768;
const MAX_FRAME_BYTES_CAP = 512 * 1024;
const utf8 = new TextEncoder();

const ToolCallDelta = Schema.Struct({
  index: NonNegativeInt,
  id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  type: Schema.optionalKey(Schema.Literal("function")),
  extra_content: Schema.optionalKey(Schema.Unknown),
  function: Schema.optionalKey(
    Schema.Struct({
      name: Schema.optionalKey(Schema.NullOr(Schema.String)),
      arguments: Schema.optionalKey(Schema.String),
    }),
  ),
});

const ChatChunk = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.optionalKey(TrimmedNonEmptyString),
    model: Schema.optionalKey(TrimmedNonEmptyString),
    choices: Schema.Array(
      Schema.Struct({
        index: Schema.optionalKey(NonNegativeInt),
        delta: Schema.optionalKey(
          Schema.Struct({
            content: Schema.optionalKey(Schema.NullOr(Schema.String)),
            reasoning_content: Schema.optionalKey(Schema.NullOr(Schema.String)),
            reasoning: Schema.optionalKey(Schema.NullOr(Schema.String)),
            thinking: Schema.optionalKey(Schema.NullOr(Schema.String)),
            thought: Schema.optionalKey(Schema.NullOr(Schema.String)),
            reasoning_details: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Unknown))),
            tool_calls: Schema.optionalKey(Schema.Array(ToolCallDelta)),
          }),
        ),
        finish_reason: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
      }),
    ).check(Schema.isMaxLength(1)),
    usage: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({
          prompt_tokens: NonNegativeInt,
          completion_tokens: NonNegativeInt,
          total_tokens: NonNegativeInt,
          prompt_tokens_details: Schema.optionalKey(
            Schema.NullOr(
              Schema.Struct({
                cached_tokens: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
              }),
            ),
          ),
          completion_tokens_details: Schema.optionalKey(
            Schema.NullOr(
              Schema.Struct({
                reasoning_tokens: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
              }),
            ),
          ),
          cost: Schema.optionalKey(Schema.Unknown),
        }),
      ),
    ),
  }),
);

const decodeChunk = Schema.decodeUnknownResult(ChatChunk);
const decodeArguments = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.JsonObject));
const isJsonObject = Schema.is(Schema.JsonObject);

interface PendingToolCall {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly fragments: string[];
  bytes: number;
  extraContent?: Schema.JsonObject;
}

function readEvents(
  response: HttpClientResponse.HttpClientResponse,
  requestedModel: string,
  apiKey: string | undefined,
  firstOutput: FirstOutputWindow,
  hasImages: boolean,
  maxArgumentBytes: (toolName: string) => number,
  maxFrameBytes: number,
): Stream.Stream<DriverStreamEvent, DriverModelError> {
  let done = false;
  let servedModel: string | undefined;
  let responseId: string | undefined;
  let finishReason: string | undefined;
  let usage: DriverTokenUsage | undefined;
  const calls = new Map<number, PendingToolCall>();
  const callIds = new Set<string>();
  const thoughts = createThoughtTagSplitter();

  // Per-frame SSE decoding shares the enclosing OpenAICompatibleDriver.connect span.
  const readFrame = Effect.fnUntraced(function* (frame: Sse.Event) {
    const events: DriverStreamEvent[] = [];
    if (frame.data === "[DONE]") {
      done = true;
      return events;
    }
    if (utf8.encode(frame.data).byteLength > maxFrameBytes) {
      return yield* new DriverModelError({ reason: "protocolError" });
    }
    const decoded = decodeChunk(frame.data);
    if (frame.event === "error" || Result.isFailure(decoded)) {
      const providerMessage = providerErrorMessage(frame.data, apiKey);
      return yield* new DriverModelError({
        reason:
          hasImages && isVisionUnsupportedError(undefined, providerMessage)
            ? "visionUnsupported"
            : "protocolError",
        ...(providerMessage === undefined ? {} : { providerMessage }),
      });
    }
    const chunk = decoded.success;
    if (servedModel === undefined) servedModel = chunk.model ?? requestedModel;
    if (responseId === undefined && chunk.id !== undefined) responseId = chunk.id;

    if (chunk.usage != null) {
      const cached = chunk.usage.prompt_tokens_details?.cached_tokens;
      const reasoning = chunk.usage.completion_tokens_details?.reasoning_tokens;
      usage = {
        inputTokens: chunk.usage.prompt_tokens,
        outputTokens: chunk.usage.completion_tokens,
        totalTokens: chunk.usage.total_tokens,
        ...(typeof cached === "number" ? { cachedInputTokens: cached } : {}),
        ...(typeof reasoning === "number" ? { reasoningTokens: reasoning } : {}),
        ...reportedCost(chunk.usage),
      };
    }

    const choice = chunk.choices[0];
    if (choice === undefined) return events;
    if (finishReason !== undefined) {
      if (
        choice.finish_reason != null ||
        choice.delta?.content ||
        extractDeltaReasoning(choice.delta) ||
        choice.delta?.tool_calls?.length
      ) {
        return yield* new DriverModelError({ reason: "protocolError" });
      }
      return events;
    }
    finishReason = choice.finish_reason ?? undefined;

    const reasoning = extractDeltaReasoning(choice.delta);
    if (reasoning) {
      thoughts.enterBody(events);
      events.push({ type: "reasoning-delta", text: reasoning });
    }
    const text = choice.delta?.content;
    if (text) thoughts.push(text, events);
    if (finishReason !== undefined) thoughts.flush(events);

    for (const delta of choice.delta?.tool_calls ?? []) {
      const { index } = delta;
      const id = delta.id?.trim() || undefined;
      const name = delta.function?.name?.trim() || undefined;
      let call = calls.get(index);
      if (call === undefined) {
        if (
          id === undefined ||
          name === undefined ||
          id.length > 128 ||
          name.length > 128 ||
          callIds.has(id) ||
          calls.size >= MAX_MODEL_TOOL_CALLS
        ) {
          return yield* new DriverModelError({ reason: "protocolError", toolIndex: index });
        }
        call = { toolCallId: id, toolName: name, fragments: [], bytes: 0 };
        calls.set(index, call);
        callIds.add(id);
      } else if (
        (id !== undefined && id !== call.toolCallId) ||
        (name !== undefined && name !== call.toolName)
      ) {
        return yield* new DriverModelError({ reason: "protocolError", toolIndex: index });
      }

      const argumentsDelta = delta.function?.arguments ?? "";
      call.bytes += utf8.encode(argumentsDelta).byteLength;
      if (call.bytes > maxArgumentBytes(call.toolName)) {
        return yield* new DriverModelError({
          reason: "invalidToolCallArguments",
          toolIndex: index,
        });
      }
      if (argumentsDelta !== "") call.fragments.push(argumentsDelta);
      if (isJsonObject(delta.extra_content)) call.extraContent = delta.extra_content;
    }
    return events;
  });

  const finish = Effect.gen(function* () {
    const events: DriverStreamEvent[] = [];
    thoughts.flush(events);
    for (const [index, call] of finishReason === "length"
      ? []
      : [...calls].sort(([a], [b]) => a - b)) {
      const args = decodeArguments(call.fragments.join(""));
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
        ...(call.extraContent === undefined ? {} : { extraContent: call.extraContent }),
      });
    }
    if (finishReason === undefined) {
      return yield* new DriverModelError({ reason: done ? "protocolError" : "prematureEof" });
    }
    if (usage !== undefined) {
      events.push({ type: "usage", usage });
    }
    events.push({
      type: "finish",
      finishReason,
      model: servedModel ?? requestedModel,
      ...(responseId === undefined ? {} : { responseId }),
      ...(usage === undefined ? {} : { usage }),
    });
    return events;
  });

  return readSse(response, maxFrameBytes, firstOutput).pipe(
    Stream.takeUntil((frame) => frame.data === "[DONE]"),
    Stream.mapEffect(readFrame),
    Stream.concat(Stream.fromEffect(finish)),
    Stream.flattenIterable,
    firstOutputBound(firstOutput),
    Stream.mapError(
      (error) =>
        new DriverModelError({
          reason: error.reason,
          status: response.status,
          ...(error.toolIndex === undefined ? {} : { toolIndex: error.toolIndex }),
          ...(error.providerMessage === undefined
            ? {}
            : { providerMessage: error.providerMessage }),
          ...(error.cause === undefined ? {} : { cause: error.cause }),
        }),
    ),
  );
}

function normalizeOpenAIBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  return /\/chat\/completions$/i.test(trimmed)
    ? trimmed.slice(0, -"/chat/completions".length)
    : trimmed;
}

export const connect = Effect.fn("SilanDrivers.OpenAICompatibleDriver.connect")(function* (
  connection: DriverConnection,
  input: DriverModelRequest,
  signal?: AbortSignal,
) {
  const requestedEffort: DriverReasoningEffort | undefined =
    input.reasoningEffort === null || input.reasoningEffort === "none"
      ? undefined
      : (input.reasoningEffort ??
        (connection.reasoningEffort === "none" ? undefined : connection.reasoningEffort));
  const endpointUrl = `${normalizeOpenAIBaseUrl(connection.baseUrl)}/chat/completions`;
  const timeoutMs =
    input.firstOutputTimeoutMs ??
    connection.firstOutputTimeoutMs ??
    DEFAULT_FIRST_OUTPUT_TIMEOUT_MS;
  const chatMessages = toOpenAIChatMessages(input.messages);
  const hasImages = input.messages.some(
    (message) => message.role === "user" && (message.images?.length ?? 0) > 0,
  );

  const makeRequest = (includeUsageOption: boolean, effort: DriverReasoningEffort | undefined) =>
    HttpClientRequest.post(endpointUrl).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        model: input.model,
        messages: chatMessages,
        stream: true,
        ...(includeUsageOption ? { stream_options: { include_usage: true } } : {}),
        ...(input.tools?.length
          ? { tools: input.tools.map((tool) => ({ type: "function", function: tool })) }
          : {}),
        ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
        ...(input.maxTokens === undefined ? {} : { max_tokens: input.maxTokens }),
        ...(effort === undefined ? {} : { reasoning_effort: effort }),
      }),
    );

  const isUnsupportedParamError = (error: DriverModelError) =>
    error.reason !== "visionUnsupported" && (error.status === 400 || error.status === 422);

  const opened = yield* openModelStream(
    makeRequest(true, requestedEffort),
    connection.apiKey,
    signal,
    timeoutMs,
    { hasImages },
  ).pipe(
    Effect.catchIf(isUnsupportedParamError, () =>
      openModelStream(makeRequest(false, undefined), connection.apiKey, signal, timeoutMs, {
        hasImages,
      }),
    ),
  );

  const argLimits = buildToolArgumentByteLimits(input.tools);
  const maxFrameBytes = Math.min(
    MAX_FRAME_BYTES_CAP,
    Math.max(MAX_FRAME_BYTES, argLimits.maxLimit * 2 + 16_384),
  );
  return readEvents(
    opened.response,
    input.model,
    connection.apiKey,
    opened.firstOutput,
    hasImages,
    argLimits.limitFor,
    maxFrameBytes,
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
    completeText: Effect.fn("SilanDrivers.OpenAICompatibleDriver.completeText")(function* (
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
