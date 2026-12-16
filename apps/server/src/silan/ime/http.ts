import * as NodeZlib from "node:zlib";

import {
  AuthImeAssistScope,
  AuthImeMemoryWriteScope,
  EnvironmentHttpApi,
} from "@t3tools/contracts";
import {
  IME_TYPING_EVENT_BATCH_MAX,
  IME_TYPING_EVENTS_MAX_BODY_BYTES,
  ImeAssistRequest,
  ImeIngestEventsRequest,
} from "@t3tools/contracts/silan/ime";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
} from "effect/http";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { AuthHttp, EnvironmentAuth } from "../ports/HostPort.ts";
import {
  SilanImeAssistService,
  type SilanImeModelUnconfiguredError,
  type SilanImeRateLimitedError,
} from "./SilanImeAssistService.ts";
import { SilanImeTypingStore, type SilanImeTypingRateLimitedError } from "./SilanImeTypingStore.ts";

const IME_ASSIST_ROUTE = "/api/ime/assist";
const IME_EVENTS_ROUTE = "/api/ime/events";
const MAX_IME_ASSIST_BODY_BYTES = 64 * 1024;
const NO_STORE_HEADERS = { "cache-control": "no-store" } as const;

const decodeImeAssistRequest = Schema.decodeUnknownResult(ImeAssistRequest);
const decodeImeIngestEventsRequest = Schema.decodeUnknownResult(ImeIngestEventsRequest);
const decodeJsonUnknown = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.Unknown));
const encodeJsonString = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

class ImeAssistInvalidBodyError extends Schema.TaggedError<ImeAssistInvalidBodyError>()(
  "ImeAssistInvalidBodyError",
  {
    reason: Schema.Literals(["body_too_large", "invalid_json", "invalid_payload"]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "body_too_large":
        return "IME assist request body exceeds the size limit.";
      case "invalid_json":
        return "IME assist request body must be valid JSON.";
      case "invalid_payload":
        return "IME assist request payload is invalid.";
    }
  }
}

class ImeEventsInvalidBodyError extends Schema.TaggedError<ImeEventsInvalidBodyError>()(
  "ImeEventsInvalidBodyError",
  {
    reason: Schema.Literals([
      "body_too_large",
      "unsupported_encoding",
      "invalid_encoding",
      "invalid_json",
      "batch_too_large",
      "invalid_payload",
    ]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "body_too_large":
        return "IME typing events request body exceeds the size limit.";
      case "unsupported_encoding":
        return "IME typing events request uses an unsupported content-encoding.";
      case "invalid_encoding":
        return "IME typing events gzip request body could not be decompressed.";
      case "invalid_json":
        return "IME typing events request body must be valid JSON.";
      case "batch_too_large":
        return `IME typing events batch cannot exceed ${IME_TYPING_EVENT_BATCH_MAX} events.`;
      case "invalid_payload":
        return "IME typing events request payload is invalid.";
    }
  }
}

const readAssistRequest = Effect.fnUntraced(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const contentLength = Number(request.headers["content-length"] ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_IME_ASSIST_BODY_BYTES) {
    return yield* new ImeAssistInvalidBodyError({ reason: "body_too_large" });
  }
  const rawBody = yield* request.json.pipe(
    Effect.provideService(
      HttpIncomingMessage.MaxBodySize,
      ByteSize.bytes(MAX_IME_ASSIST_BODY_BYTES),
    ),
    Effect.mapError(() => new ImeAssistInvalidBodyError({ reason: "invalid_json" })),
  );
  const decoded = decodeImeAssistRequest(rawBody);
  if (Result.isFailure(decoded)) {
    return yield* new ImeAssistInvalidBodyError({ reason: "invalid_payload" });
  }
  return decoded.success;
});

const gunzipBounded = (compressed: Uint8Array) =>
  Effect.callback<Buffer, ImeEventsInvalidBodyError>((resume) => {
    NodeZlib.gunzip(
      compressed,
      { maxOutputLength: IME_TYPING_EVENTS_MAX_BODY_BYTES },
      (error, decoded) => {
        if (error !== null) {
          const code = "code" in error ? error.code : undefined;
          resume(
            Effect.fail(
              new ImeEventsInvalidBodyError({
                reason: code === "ERR_BUFFER_TOO_LARGE" ? "body_too_large" : "invalid_encoding",
              }),
            ),
          );
          return;
        }
        resume(Effect.succeed(decoded));
      },
    );
  });

const readEventsRequest = Effect.fnUntraced(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const contentLength = Number(request.headers["content-length"] ?? "0");
  if (Number.isFinite(contentLength) && contentLength > IME_TYPING_EVENTS_MAX_BODY_BYTES) {
    return yield* new ImeEventsInvalidBodyError({ reason: "body_too_large" });
  }
  const rawBuffer = yield* request.arrayBuffer.pipe(
    Effect.provideService(
      HttpIncomingMessage.MaxBodySize,
      ByteSize.bytes(IME_TYPING_EVENTS_MAX_BODY_BYTES),
    ),
    Effect.mapError(() => new ImeEventsInvalidBodyError({ reason: "body_too_large" })),
  );
  if (rawBuffer.byteLength > IME_TYPING_EVENTS_MAX_BODY_BYTES) {
    return yield* new ImeEventsInvalidBodyError({ reason: "body_too_large" });
  }

  const rawBytes = new Uint8Array(rawBuffer);
  const encoding = (request.headers["content-encoding"] ?? "").trim().toLowerCase();
  let jsonBytes: Uint8Array;
  if (encoding === "" || encoding === "identity") {
    jsonBytes = rawBytes;
  } else if (encoding === "gzip" || encoding === "x-gzip") {
    jsonBytes = yield* gunzipBounded(rawBytes);
  } else {
    return yield* new ImeEventsInvalidBodyError({ reason: "unsupported_encoding" });
  }

  const parsedResult = decodeJsonUnknown(new TextDecoder().decode(jsonBytes));
  if (Result.isFailure(parsedResult)) {
    return yield* new ImeEventsInvalidBodyError({ reason: "invalid_json" });
  }
  const parsed = parsedResult.success;

  if (
    typeof parsed === "object" &&
    parsed !== null &&
    "events" in parsed &&
    Array.isArray(parsed.events) &&
    parsed.events.length > IME_TYPING_EVENT_BATCH_MAX
  ) {
    return yield* new ImeEventsInvalidBodyError({ reason: "batch_too_large" });
  }

  const decoded = decodeImeIngestEventsRequest(parsed);
  if (Result.isFailure(decoded)) {
    return yield* new ImeEventsInvalidBodyError({ reason: "invalid_payload" });
  }
  return decoded.success;
});

function extractRequestAbortSignal(
  request: HttpServerRequest.HttpServerRequest,
): AbortSignal | undefined {
  const source = request.source;
  if (
    typeof source === "object" &&
    source !== null &&
    "signal" in source &&
    source.signal instanceof AbortSignal
  ) {
    return source.signal;
  }
  return undefined;
}

const assistRouteCatch = {
  EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
  EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
  EnvironmentInternalError: HttpServerRespondable.toResponse,
  ImeAssistInvalidBodyError: (error: ImeAssistInvalidBodyError) =>
    Effect.succeed(
      HttpServerResponse.jsonUnsafe(
        {
          code: "invalid_request",
          reason: error.reason,
          retryable: false,
          message: error.message,
        },
        { status: 400, headers: NO_STORE_HEADERS },
      ),
    ),
  SilanImeModelUnconfiguredError: (error: SilanImeModelUnconfiguredError) =>
    Effect.succeed(
      HttpServerResponse.jsonUnsafe(
        {
          code: "model_unconfigured",
          retryable: false,
          message: error.message,
        },
        { status: 503, headers: NO_STORE_HEADERS },
      ),
    ),
  SilanImeRateLimitedError: (error: SilanImeRateLimitedError) =>
    Effect.succeed(
      HttpServerResponse.jsonUnsafe(
        {
          code: "rate_limited",
          retryable: true,
          retryAfterSeconds: error.retryAfterSeconds,
          message: error.message,
        },
        {
          status: 429,
          headers: {
            ...NO_STORE_HEADERS,
            "retry-after": String(error.retryAfterSeconds),
          },
        },
      ),
    ),
} as const;

const eventsRouteCatch = {
  EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
  EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
  EnvironmentInternalError: HttpServerRespondable.toResponse,
  ImeEventsInvalidBodyError: (error: ImeEventsInvalidBodyError) =>
    Effect.succeed(
      HttpServerResponse.jsonUnsafe(
        {
          code: "invalid_request",
          reason: error.reason,
          retryable: false,
          message: error.message,
        },
        { status: 400, headers: NO_STORE_HEADERS },
      ),
    ),
  SilanImeTypingRateLimitedError: (error: SilanImeTypingRateLimitedError) =>
    Effect.succeed(
      HttpServerResponse.jsonUnsafe(
        {
          code: "rate_limited",
          retryable: true,
          retryAfterSeconds: error.retryAfterSeconds,
          message: error.message,
        },
        {
          status: 429,
          headers: {
            ...NO_STORE_HEADERS,
            "retry-after": String(error.retryAfterSeconds),
          },
        },
      ),
    ),
} as const;

const handleAssist = Effect.fn("environment.ime.assist")(function* (
  imeAssist: SilanImeAssistService["Service"],
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const session = yield* AuthHttp.authenticateScopedHttpRequest(AuthImeAssistScope);
  const payload = yield* readAssistRequest();
  const signal = extractRequestAbortSignal(request);
  const events = yield* imeAssist.assist({
    sessionId: session.sessionId,
    request: payload,
    signal,
  });
  const encodedBody = events.pipe(
    Stream.map((frame) => `event: ${frame.event}\ndata: ${encodeJsonString(frame.data)}\n\n`),
    Stream.encodeText,
  );
  return HttpServerResponse.stream(encodedBody, {
    status: 200,
    contentType: "text/event-stream; charset=utf-8",
    headers: {
      "cache-control": "no-store, no-transform",
      "x-accel-buffering": "no",
    },
  });
}, Effect.catchTags(assistRouteCatch));

const handleIngestEvents = Effect.fn("environment.ime.ingestEvents")(function* (
  imeTyping: SilanImeTypingStore["Service"],
) {
  const session = yield* AuthHttp.authenticateScopedHttpRequest(AuthImeMemoryWriteScope);
  const payload = yield* readEventsRequest();
  const result = yield* imeTyping.ingestBatch({
    sessionId: session.sessionId,
    events: payload.events,
  });
  return HttpServerResponse.jsonUnsafe(result, {
    status: 200,
    headers: NO_STORE_HEADERS,
  });
}, Effect.catchTags(eventsRouteCatch));

export const layerApi = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "ime",
  Effect.fnUntraced(function* (handlers) {
    const imeAssist = yield* SilanImeAssistService;
    const imeTyping = yield* SilanImeTypingStore;
    const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;

    return handlers
      .handle(
        "health",
        Effect.fn("environment.ime.health")(function* (args) {
          yield* AuthHttp.annotateEnvironmentRequest(args.endpoint.name);
          const session = yield* AuthHttp.requireEnvironmentScope(AuthImeAssistScope);
          return yield* imeAssist.health({ grantedScopes: [...session.scopes] });
        }),
      )
      .handle(
        "disconnect",
        Effect.fn("environment.ime.disconnect")(
          function* (args) {
            yield* AuthHttp.annotateEnvironmentRequest(args.endpoint.name);
            const session = yield* AuthHttp.requireEnvironmentScope(AuthImeAssistScope);
            const revoked = yield* serverAuth.revokeSession(session.sessionId);
            return { revoked };
          },
          Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
            AuthHttp.failEnvironmentInternal("client_session_revoke_failed", error),
          ),
        ),
      )
      .handle(
        "deleteEvents",
        Effect.fn("environment.ime.deleteEvents")(function* (args) {
          yield* AuthHttp.annotateEnvironmentRequest(args.endpoint.name);
          const session = yield* AuthHttp.requireEnvironmentScope(AuthImeMemoryWriteScope);
          return yield* imeTyping.deleteForDeviceSession({
            sessionId: session.sessionId,
            range: args.query.range,
          });
        }),
      );
  }),
);

export const layerRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const imeAssist = yield* SilanImeAssistService;
    const imeTyping = yield* SilanImeTypingStore;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    return Layer.mergeAll(
      HttpRouter.add(
        "POST",
        IME_ASSIST_ROUTE,
        handleAssist(imeAssist).pipe(Effect.provideService(EnvironmentAuth.EnvironmentAuth, auth)),
      ),
      HttpRouter.add(
        "POST",
        IME_EVENTS_ROUTE,
        handleIngestEvents(imeTyping).pipe(
          Effect.provideService(EnvironmentAuth.EnvironmentAuth, auth),
        ),
      ),
    );
  }),
);
