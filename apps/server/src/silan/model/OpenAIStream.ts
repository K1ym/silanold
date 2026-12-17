import { SILAN_FIRST_OUTPUT_TIMEOUT_DEFAULT_SECONDS } from "@t3tools/contracts";
import {
  SilanModelError,
  type SilanModelStreamEvent,
  type SilanModelToolDefinition,
} from "@t3tools/contracts/silan/protocol";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Sse from "effect/encoding/Sse";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

/** Default wall-clock budget for the first output event after a request is issued. */
export const SILAN_FIRST_OUTPUT_TIMEOUT_MS = SILAN_FIRST_OUTPUT_TIMEOUT_DEFAULT_SECONDS * 1_000;
/** Transport ceiling for tool calls in one model round; the runtime executes up to its own cap and rejects surplus calls as tool errors. */
export const SILAN_MAX_MODEL_TOOL_CALLS = 32;
const DEFAULT_TOOL_ARGUMENT_BYTES = 2_048;
const MAX_TOOL_ARGUMENT_BYTES_CAP = 131_072;
const TOOL_ARGUMENT_JSON_OVERHEAD_BYTES = 1_024;
const MAX_UTF8_BYTES_PER_CHAR = 4;
const IDLE_TIMEOUT = "2 minutes";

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
  tools: ReadonlyArray<SilanModelToolDefinition> | undefined,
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
const MAX_ERROR_BODY_BYTES = 16_384;
const MAX_ERROR_MESSAGE_LENGTH = 512;

const decodeError = Schema.decodeUnknownResult(
  Schema.fromJsonString(
    Schema.Struct({
      error: Schema.Struct({
        type: Schema.optionalKey(Schema.String),
        message: Schema.optionalKey(Schema.String),
        code: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String])),
        status: Schema.optionalKey(Schema.String),
      }),
    }),
  ),
);

export function providerErrorMessage(body: string, apiKey: string, plainText = false) {
  const decoded = decodeError(body);
  const message =
    Result.isSuccess(decoded) && decoded.success.error.message !== undefined
      ? decoded.success.error.message
      : plainText
        ? body
        : "";
  const key = apiKey.trim();
  const redacted = key === "" ? message : message.replaceAll(key, "[redacted]");
  return (
    redacted
      .replace(/[\s\p{Cc}]+/gu, " ")
      .trim()
      .slice(0, MAX_ERROR_MESSAGE_LENGTH) || undefined
  );
}

// Some OpenAI-compatible endpoints send quota and rate-limit rejections as
// HTTP 200 with a JSON error body instead of a 429 or an SSE stream.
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

// Some OpenAI-compatible gateways reject exhausted quota with 401 or 403
// instead of 429. Only the error message may override the status, and only
// when it names quota or an empty balance — RATE_LIMIT_PATTERN's broader
// matches ("rate limit", "high demand") would misfire on real auth failures.
const QUOTA_PATTERN = /quota|insufficient\s+(balance|credits?|funds?)|余额|额度/i;

function isQuotaErrorBody(body: string): boolean {
  const decoded = decodeError(body);
  if (Result.isFailure(decoded)) return false;
  const { message } = decoded.success.error;
  return typeof message === "string" && QUOTA_PATTERN.test(message);
}

// Vision-incapable models reject multimodal image payloads with 400/422 (or 404 on OpenRouter's
// "No endpoints found that support image input") or an SSE error naming image_url / input_image /
// vision support / string-only content. Only checked when the request actually carries images.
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

const readError = Effect.fn("SilanOpenAI.readError")(function* (
  response: HttpClientResponse.HttpClientResponse,
  apiKey: string,
) {
  let bytes = 0;
  const body = yield* response.stream.pipe(
    Stream.takeUntil((chunk) => (bytes += chunk.byteLength) > MAX_ERROR_BODY_BYTES, {
      excludeLast: true,
    }),
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (body, chunk) => body + chunk,
    ),
    Effect.orElseSucceed(() => ""),
    Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.succeed("") }),
  );
  if (bytes > MAX_ERROR_BODY_BYTES) return;
  const mediaType = response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
  return {
    providerMessage: providerErrorMessage(body, apiKey, mediaType === "text/plain"),
    rawBody: body,
    rateLimited: isRateLimitErrorBody(body),
    quotaExceeded: isQuotaErrorBody(body),
  };
});

const HARD_UNREACHABLE_CODE_RE =
  /\b(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|UND_ERR_CONNECT_TIMEOUT)\b/i;
const HARD_UNREACHABLE_MSG_RE =
  /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|UND_ERR_CONNECT_TIMEOUT|connection refused|getaddrinfo|no such host|network is unreachable|host is unreachable|connect timeout/i;
const SOFT_NETWORK_MSG_RE =
  /fetch failed|ECONNRESET|ETIMEDOUT|EPIPE|socket hang up|ERR_SOCKET_CLOSED|unable to connect|network error/i;
const PROXY_UNREACHABLE_BODY_RE =
  /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|connection refused|no such host|dial tcp|network is unreachable|host is unreachable/i;
const PROXY_HARD_UNREACHABLE_BODY_RE = /ECONNREFUSED|ENOTFOUND|connection refused|no such host/i;

function classifyTransportFailure(error: unknown): {
  readonly kind: "hardUnreachable" | "softNetwork" | "other";
  readonly detail?: string | undefined;
} {
  const tokens: string[] = [];
  let cursor: unknown = error;
  for (let depth = 0; depth < 6 && cursor !== null && cursor !== undefined; depth += 1) {
    if (typeof cursor === "string") {
      tokens.push(cursor);
      break;
    }
    if (typeof cursor !== "object") break;
    const record = cursor as Record<string, unknown>;
    if (typeof record.code === "string" && record.code.trim()) tokens.push(record.code.trim());
    if (typeof record.message === "string" && record.message.trim()) {
      tokens.push(record.message.trim());
    }
    if (
      record.reason !== undefined &&
      record.reason !== cursor &&
      typeof record.reason === "object" &&
      record.reason !== null
    ) {
      const reason = record.reason as Record<string, unknown>;
      if (typeof reason.code === "string" && reason.code.trim()) tokens.push(reason.code.trim());
      if (typeof reason.message === "string" && reason.message.trim()) {
        tokens.push(reason.message.trim());
      }
      cursor = reason.cause ?? record.cause;
      continue;
    }
    cursor = record.cause;
  }
  const combined = tokens.join(" | ");
  const detail =
    combined
      .replace(/[\s\p{Cc}]+/gu, " ")
      .trim()
      .slice(0, MAX_ERROR_MESSAGE_LENGTH) || undefined;
  if (HARD_UNREACHABLE_CODE_RE.test(combined) || HARD_UNREACHABLE_MSG_RE.test(combined)) {
    return { kind: "hardUnreachable", detail };
  }
  if (SOFT_NETWORK_MSG_RE.test(combined)) {
    return { kind: "softNetwork", detail };
  }
  return { kind: "other", detail };
}

const statusReason = (status: number, quotaExceeded: boolean): SilanModelError["reason"] => {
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
};

export function reportedCost(usage: { readonly cost?: unknown }) {
  const { cost } = usage;
  return typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? { costUsd: cost } : {};
}

const TRANSIENT_GATEWAY_STATUSES: ReadonlySet<number> = new Set([
  408, 502, 503, 504, 520, 521, 522, 523, 524,
]);
const MAX_TRANSIENT_OPEN_RETRIES = 2;
const MAX_SOFT_NETWORK_OPEN_RETRIES = 1;
/** Total retry budget for pre-header open attempts so offline/unreachable endpoints fail in <= 8-10s (NEW-05). */
export const SILAN_MAX_OPEN_RETRY_BUDGET_MS = 8_000;

export const openModelStream = Effect.fn("SilanOpenAI.openModelStream")(function* (
  request: HttpClientRequest.HttpClientRequest,
  apiKey: string,
  signal?: AbortSignal,
  firstOutputTimeoutMs = SILAN_FIRST_OUTPUT_TIMEOUT_MS,
  options?: { readonly hasImages?: boolean; readonly authMode?: "bearer" | "none" },
) {
  const http = yield* HttpClient.HttpClient;
  const fetch = yield* FetchHttpClient.Fetch;
  request = HttpClientRequest.accept(request, "text/event-stream");
  if (options?.authMode !== "none" && apiKey.trim() !== "") {
    request = HttpClientRequest.bearerToken(request, apiKey);
  }

  const openStartedAt = yield* Clock.currentTimeMillis;

  for (let attempt = 0; ; attempt += 1) {
    const attemptStartedAt = yield* Clock.currentTimeMillis;
    const responseResult = yield* HttpClient.withScope(http)
      .execute(request)
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        // The caller's signal can fire while the stream consumer is between pulls.
        Effect.provideService(
          FetchHttpClient.Fetch,
          signal === undefined
            ? fetch
            : (url, init) =>
                fetch(url, {
                  ...init,
                  signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal,
                }),
        ),
        Effect.mapError((cause) => {
          if (signal?.aborted) {
            return {
              error: new SilanModelError({ reason: "aborted" }),
              transportKind: "other" as const,
            };
          }
          const classified = classifyTransportFailure(cause);
          return {
            error: new SilanModelError({
              reason:
                classified.kind === "hardUnreachable" || classified.kind === "softNetwork"
                  ? "network_unreachable"
                  : "transportError",
              ...(classified.detail === undefined ? {} : { providerMessage: classified.detail }),
            }),
            transportKind: classified.kind,
          };
        }),
        Effect.timeoutOrElse({
          duration: firstOutputTimeoutMs,
          orElse: () =>
            Effect.fail({
              error: new SilanModelError({ reason: "modelTimeout" }),
              transportKind: "other" as const,
            }),
        }),
        Effect.result,
      );
    if (Result.isFailure(responseResult)) {
      const { error, transportKind } = responseResult.failure;
      const elapsedMs = (yield* Clock.currentTimeMillis) - openStartedAt;
      const withinBudget = elapsedMs < SILAN_MAX_OPEN_RETRY_BUDGET_MS;
      const maxRetries =
        transportKind === "hardUnreachable"
          ? 0
          : transportKind === "softNetwork"
            ? MAX_SOFT_NETWORK_OPEN_RETRIES
            : MAX_TRANSIENT_OPEN_RETRIES;
      if (
        (error.reason === "transportError" || error.reason === "network_unreachable") &&
        attempt < maxRetries &&
        withinBudget &&
        !signal?.aborted
      ) {
        yield* Effect.logWarning("Silan model stream open failed before headers; retrying", {
          attempt: attempt + 1,
          reason: error.reason,
        });
        yield* Effect.yieldNow;
        continue;
      }
      return yield* error;
    }

    const response = responseResult.success;
    const success = response.status >= 200 && response.status < 300;
    if (
      !success ||
      response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "text/event-stream"
    ) {
      const error = yield* readError(response, apiKey);
      const elapsedMs = (yield* Clock.currentTimeMillis) - openStartedAt;
      const withinBudget = elapsedMs < SILAN_MAX_OPEN_RETRY_BUDGET_MS;
      const proxyErrorBody = `${error?.providerMessage ?? ""} ${error?.rawBody ?? ""}`;
      const isProxyUnreachable =
        !success &&
        (response.status === 502 || response.status === 503) &&
        PROXY_UNREACHABLE_BODY_RE.test(proxyErrorBody);
      const isHardProxyUnreachable =
        isProxyUnreachable && PROXY_HARD_UNREACHABLE_BODY_RE.test(proxyErrorBody);
      const maxStatusRetries = isHardProxyUnreachable
        ? 0
        : isProxyUnreachable
          ? MAX_SOFT_NETWORK_OPEN_RETRIES
          : MAX_TRANSIENT_OPEN_RETRIES;
      if (
        !success &&
        TRANSIENT_GATEWAY_STATUSES.has(response.status) &&
        attempt < maxStatusRetries &&
        withinBudget &&
        !signal?.aborted
      ) {
        yield* Effect.logWarning("Silan model gateway returned transient status; retrying", {
          status: response.status,
          attempt: attempt + 1,
        });
        yield* Effect.yieldNow;
        continue;
      }
      const reason =
        options?.hasImages === true &&
        isVisionUnsupportedError(response.status, error?.providerMessage)
          ? "visionUnsupported"
          : isProxyUnreachable
            ? "network_unreachable"
            : success
              ? error?.rateLimited === true
                ? "rateLimited"
                : "protocolError"
              : statusReason(response.status, error?.quotaExceeded === true);
      return yield* new SilanModelError({
        reason,
        status: response.status,
        ...(error?.providerMessage === undefined ? {} : { providerMessage: error.providerMessage }),
      });
    }

    return {
      response,
      // Shared between readSse and firstOutputBound: the byte-level idle timeout
      // arms only after the driver emits the first real output event.
      firstOutput: { deadline: attemptStartedAt + firstOutputTimeoutMs, seen: false },
    };
  }
});

export interface FirstOutputWindow {
  readonly deadline: number;
  seen: boolean;
}

// Until the first output event every gap is bounded by the request's
// first-output deadline — metadata frames and keepalives do not extend it.
// Once the driver emits output (`firstOutputBound` flips `seen`), raw byte
// gaps — including keepalive comments — get the shared IDLE_TIMEOUT instead.
export const readSse = (
  response: HttpClientResponse.HttpClientResponse,
  maxFrameBytes: number,
  firstOutput: FirstOutputWindow,
) =>
  Stream.unwrap(
    Effect.map(
      Stream.toPull(
        response.stream.pipe(
          Stream.mapError(() => new SilanModelError({ reason: "transportError" })),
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
                      orElse: () => Effect.fail(new SilanModelError({ reason: "transportError" })),
                    }),
                  )
                : Effect.gen(function* () {
                    const remaining = firstOutput.deadline - (yield* Clock.currentTimeMillis);
                    return yield* pull.pipe(
                      Effect.timeoutOrElse({
                        duration: Math.max(0, remaining),
                        orElse: () => Effect.fail(new SilanModelError({ reason: "modelTimeout" })),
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
      error._tag === "SilanModelError" ? error : new SilanModelError({ reason: "protocolError" }),
    ),
  );

const isOutput = (event: SilanModelStreamEvent) =>
  event.type === "textDelta" ||
  event.type === "reasoningDelta" ||
  event.type === "toolCallDelta" ||
  event.type === "toolCallCompleted";

// Bounds every gap before the first output event by the request's deadline:
// metadata frames (responseStarted, response.created, reasoning items, empty
// deltas) do not count as output and never arm the idle timeout.
export const firstOutputBound =
  (window: FirstOutputWindow) =>
  <R>(stream: Stream.Stream<SilanModelStreamEvent, SilanModelError, R>) =>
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
                        orElse: () => Effect.fail(new SilanModelError({ reason: "modelTimeout" })),
                      }),
                    );
                    if (Arr.some(chunk, isOutput)) window.seen = true;
                    return chunk;
                  }),
            ),
          ),
        ),
      ),
    );
