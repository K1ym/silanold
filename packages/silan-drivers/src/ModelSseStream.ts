import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Sse from "effect/encoding/Sse";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  DriverModelError,
  isDriverModelError,
  type DriverStreamEvent,
  type DriverToolDefinition,
} from "./ModelTypes.ts";

export const DEFAULT_FIRST_OUTPUT_TIMEOUT_MS = 60_000;
export const MAX_MODEL_TOOL_CALLS = 32;

const DEFAULT_TOOL_ARGUMENT_BYTES = 2_048;
const MAX_TOOL_ARGUMENT_BYTES_CAP = 131_072;
const TOOL_ARGUMENT_JSON_OVERHEAD_BYTES = 1_024;
const MAX_UTF8_BYTES_PER_CHAR = 4;
const IDLE_TIMEOUT = "2 minutes";
const MAX_ERROR_BODY_BYTES = 16_384;
const MAX_ERROR_MESSAGE_LENGTH = 512;

function schemaMaxStringChars(schema: unknown, depth = 0): number {
  if (depth > 8 || typeof schema !== "object" || schema === null || Array.isArray(schema)) {
    return 0;
  }
  const node = schema as Record<string, unknown>;
  if (node.type === "string") {
    return typeof node.maxLength === "number" &&
      Number.isFinite(node.maxLength) &&
      node.maxLength > 0
      ? node.maxLength
      : 0;
  }
  if (node.type === "array") {
    if (typeof node.maxItems === "number" && Number.isFinite(node.maxItems) && node.maxItems > 0) {
      return Math.min(
        MAX_TOOL_ARGUMENT_BYTES_CAP,
        node.maxItems * schemaMaxStringChars(node.items, depth + 1),
      );
    }
    return 0;
  }
  if (node.type === "object" && typeof node.properties === "object" && node.properties !== null) {
    let total = 0;
    for (const property of Object.values(node.properties as Record<string, unknown>)) {
      total += schemaMaxStringChars(property, depth + 1);
      if (total >= MAX_TOOL_ARGUMENT_BYTES_CAP) return MAX_TOOL_ARGUMENT_BYTES_CAP;
    }
    return total;
  }
  const branches = Array.isArray(node.anyOf)
    ? node.anyOf
    : Array.isArray(node.oneOf)
      ? node.oneOf
      : undefined;
  if (branches) {
    let maxBranch = 0;
    for (const branch of branches) {
      maxBranch = Math.max(maxBranch, schemaMaxStringChars(branch, depth + 1));
    }
    return maxBranch;
  }
  return 0;
}

export function buildToolArgumentByteLimits(
  tools: ReadonlyArray<DriverToolDefinition> | undefined,
): {
  readonly limitFor: (toolName: string) => number;
  readonly maxLimit: number;
} {
  const byName = new Map<string, number>();
  let maxLimit = DEFAULT_TOOL_ARGUMENT_BYTES;
  for (const tool of tools ?? []) {
    const chars = schemaMaxStringChars(tool.parameters);
    const derived =
      chars > 0
        ? Math.min(
            MAX_TOOL_ARGUMENT_BYTES_CAP,
            Math.max(
              DEFAULT_TOOL_ARGUMENT_BYTES,
              chars * MAX_UTF8_BYTES_PER_CHAR + TOOL_ARGUMENT_JSON_OVERHEAD_BYTES,
            ),
          )
        : DEFAULT_TOOL_ARGUMENT_BYTES;
    byName.set(tool.name, derived);
    if (derived > maxLimit) maxLimit = derived;
  }
  return {
    limitFor: (toolName: string) => byName.get(toolName) ?? DEFAULT_TOOL_ARGUMENT_BYTES,
    maxLimit,
  };
}

const ErrorBodySchema = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.Struct({
      type: Schema.optionalKey(Schema.String),
      message: Schema.optionalKey(Schema.String),
      code: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String])),
      status: Schema.optionalKey(Schema.String),
    }),
  }),
);
const decodeError = Schema.decodeUnknownResult(ErrorBodySchema);

export function providerErrorMessage(
  body: string,
  apiKey: string | undefined,
  plainText = false,
): string | undefined {
  const decoded = decodeError(body);
  const message =
    Result.isSuccess(decoded) && decoded.success.error.message !== undefined
      ? decoded.success.error.message
      : plainText
        ? body
        : "";
  const key = (apiKey ?? "").trim();
  const redacted = key === "" ? message : message.replaceAll(key, "[redacted]");
  return (
    redacted
      .replace(/[\s\p{Cc}]+/gu, " ")
      .trim()
      .slice(0, MAX_ERROR_MESSAGE_LENGTH) || undefined
  );
}

const RATE_LIMIT_PATTERN =
  /quota|rate.?limit|usage.?limit|high.?demand|resource.?exhausted|overloaded/i;

function isRateLimitErrorBody(body: string): boolean {
  const decoded = decodeError(body);
  if (Result.isFailure(decoded)) return false;
  const { type, code, status, message } = decoded.success.error;
  if (code === 429 || code === "429") return true;
  return [type, code, status, message].some(
    (value) => typeof value === "string" && RATE_LIMIT_PATTERN.test(value),
  );
}

const QUOTA_PATTERN = /quota|insufficient\s+(balance|credits?|funds?)|余额|额度/i;

function isQuotaErrorBody(body: string): boolean {
  const decoded = decodeError(body);
  if (Result.isFailure(decoded)) return false;
  const { message } = decoded.success.error;
  return typeof message === "string" && QUOTA_PATTERN.test(message);
}

const VISION_UNSUPPORTED_PATTERN =
  /image_url|input_image|(?:does not|doesn't|not|no endpoints?[^.]*)\s+support\s+(?:image|vision|multimodal)|(?:image|vision|multimodal)[^.]*(?:not supported|unsupported)|unsupported\s+(?:content|media|input)\s+type|content\s+must\s+be\s+(?:a\s+)?string|expected\s+a?\s*string/i;

export function isVisionUnsupportedError(
  status: number | undefined,
  providerMessage: string | undefined,
): boolean {
  if (!providerMessage) return false;
  if (
    status !== undefined &&
    status !== 200 &&
    status !== 400 &&
    status !== 404 &&
    status !== 415 &&
    status !== 422
  ) {
    return false;
  }
  return VISION_UNSUPPORTED_PATTERN.test(providerMessage);
}

const readError = Effect.fn("SilanDrivers.readSseError")(function* (
  response: HttpClientResponse.HttpClientResponse,
  apiKey: string | undefined,
) {
  let bytes = 0;
  const body = yield* response.stream.pipe(
    Stream.takeUntil((chunk) => (bytes += chunk.byteLength) > MAX_ERROR_BODY_BYTES, {
      excludeLast: true,
    }),
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (acc, chunk) => acc + chunk,
    ),
    Effect.orElseSucceed(() => ""),
    Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.succeed("") }),
  );
  if (bytes > MAX_ERROR_BODY_BYTES) return undefined;
  const mediaType = response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
  return {
    providerMessage: providerErrorMessage(body, apiKey, mediaType === "text/plain"),
    rateLimited: isRateLimitErrorBody(body),
    quotaExceeded: isQuotaErrorBody(body),
  };
});

function statusReason(status: number, quotaExceeded: boolean): DriverModelError["reason"] {
  switch (status) {
    case 401:
    case 403:
      return quotaExceeded ? "rateLimited" : "authenticationFailed";
    case 404:
      return "modelNotFound";
    case 429:
    case 529:
      return "rateLimited";
    default:
      return "transportError";
  }
}

export function reportedCost(usage: { readonly cost?: unknown }): { readonly costUsd?: number } {
  const { cost } = usage;
  return typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? { costUsd: cost } : {};
}

const TRANSIENT_GATEWAY_STATUSES: ReadonlySet<number> = new Set([
  408, 502, 503, 504, 520, 521, 522, 523, 524,
]);
const MAX_TRANSIENT_OPEN_RETRIES = 2;

export interface FirstOutputWindow {
  readonly deadline: number;
  seen: boolean;
}

export const openModelStream = Effect.fn("SilanDrivers.openModelStream")(function* (
  initialRequest: HttpClientRequest.HttpClientRequest,
  apiKey: string | undefined,
  signal?: AbortSignal,
  firstOutputTimeoutMs = DEFAULT_FIRST_OUTPUT_TIMEOUT_MS,
  options?: { readonly hasImages?: boolean; readonly authMode?: "bearer" | "none" },
) {
  const http = yield* HttpClient.HttpClient;
  const maybeFetch = yield* Effect.serviceOption(FetchHttpClient.Fetch);
  let request = HttpClientRequest.accept(initialRequest, "text/event-stream");
  const trimmedKey = (apiKey ?? "").trim();
  if (options?.authMode !== "none" && trimmedKey !== "") {
    request = HttpClientRequest.bearerToken(request, trimmedKey);
  }

  for (let attempt = 0; ; attempt += 1) {
    const attemptStartedAt = yield* Clock.currentTimeMillis;
    const baseExecute = HttpClient.withScope(http)
      .execute(request)
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      );
    const withAbort =
      signal !== undefined && Option.isSome(maybeFetch)
        ? baseExecute.pipe(
            Effect.provideService(FetchHttpClient.Fetch, (url, init) =>
              maybeFetch.value(url, {
                ...init,
                signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal,
              }),
            ),
          )
        : baseExecute;

    const responseResult = yield* withAbort.pipe(
      Effect.mapError(
        (cause) =>
          new DriverModelError({
            reason: signal?.aborted ? "aborted" : "transportError",
            cause,
          }),
      ),
      Effect.timeoutOrElse({
        duration: firstOutputTimeoutMs,
        orElse: () => Effect.fail(new DriverModelError({ reason: "modelTimeout" })),
      }),
      Effect.result,
    );

    if (Result.isFailure(responseResult)) {
      if (
        responseResult.failure.reason === "transportError" &&
        attempt < MAX_TRANSIENT_OPEN_RETRIES &&
        !signal?.aborted
      ) {
        yield* Effect.yieldNow;
        continue;
      }
      return yield* responseResult.failure;
    }

    const response = responseResult.success;
    const success = response.status >= 200 && response.status < 300;
    const contentType = response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
    if (!success || contentType !== "text/event-stream") {
      const error = yield* readError(response, apiKey);
      if (
        !success &&
        TRANSIENT_GATEWAY_STATUSES.has(response.status) &&
        attempt < MAX_TRANSIENT_OPEN_RETRIES &&
        !signal?.aborted
      ) {
        yield* Effect.yieldNow;
        continue;
      }
      const reason =
        options?.hasImages === true &&
        isVisionUnsupportedError(response.status, error?.providerMessage)
          ? "visionUnsupported"
          : success
            ? error?.rateLimited === true
              ? "rateLimited"
              : "protocolError"
            : statusReason(response.status, error?.quotaExceeded === true);
      return yield* new DriverModelError({
        reason,
        status: response.status,
        ...(error?.providerMessage === undefined ? {} : { providerMessage: error.providerMessage }),
      });
    }

    return {
      response,
      firstOutput: { deadline: attemptStartedAt + firstOutputTimeoutMs, seen: false },
    };
  }
});

export function readSse(
  response: HttpClientResponse.HttpClientResponse,
  maxFrameBytes: number,
  firstOutput: FirstOutputWindow,
): Stream.Stream<Sse.Event, DriverModelError> {
  return Stream.unwrap(
    Effect.map(
      Stream.toPull(
        response.stream.pipe(
          Stream.mapError((cause) => new DriverModelError({ reason: "transportError", cause })),
        ),
      ),
      (pull) =>
        Stream.fromPull(
          Effect.succeed(
            Effect.suspend(() =>
              firstOutput.seen
                ? pull.pipe(
                    Effect.timeoutOrElse({
                      duration: IDLE_TIMEOUT,
                      orElse: () => Effect.fail(new DriverModelError({ reason: "transportError" })),
                    }),
                  )
                : Effect.gen(function* () {
                    const remaining = firstOutput.deadline - (yield* Clock.currentTimeMillis);
                    return yield* pull.pipe(
                      Effect.timeoutOrElse({
                        duration: Math.max(0, remaining),
                        orElse: () => Effect.fail(new DriverModelError({ reason: "modelTimeout" })),
                      }),
                    );
                  }),
            ),
          ),
        ),
    ),
  ).pipe(
    Stream.decodeText({ encoding: "utf-8" }),
    Stream.pipeThroughChannel(Sse.decode({ maxEventSize: maxFrameBytes })),
    Stream.mapError((error) =>
      isDriverModelError(error) ? error : new DriverModelError({ reason: "protocolError" }),
    ),
  );
}

function isOutputEvent(event: DriverStreamEvent): boolean {
  return (
    event.type === "text-delta" || event.type === "reasoning-delta" || event.type === "tool-call"
  );
}

export const firstOutputBound =
  (window: FirstOutputWindow) =>
  <R>(
    stream: Stream.Stream<DriverStreamEvent, DriverModelError, R>,
  ): Stream.Stream<DriverStreamEvent, DriverModelError, R> =>
    Stream.unwrap(
      Effect.map(Stream.toPull(stream), (pull) =>
        Stream.fromPull(
          Effect.succeed(
            Effect.suspend(() =>
              window.seen
                ? pull
                : Effect.gen(function* () {
                    const remaining = window.deadline - (yield* Clock.currentTimeMillis);
                    const chunk = yield* pull.pipe(
                      Effect.timeoutOrElse({
                        duration: Math.max(0, remaining),
                        orElse: () => Effect.fail(new DriverModelError({ reason: "modelTimeout" })),
                      }),
                    );
                    if (Arr.some(chunk, isOutputEvent)) window.seen = true;
                    return chunk;
                  }),
            ),
          ),
        ),
      ),
    );
