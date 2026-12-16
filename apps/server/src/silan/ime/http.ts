import { AuthImeAssistScope, EnvironmentHttpApi } from "@t3tools/contracts";
import { ImeAssistRequest } from "@t3tools/contracts/silan/ime";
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

const IME_ASSIST_ROUTE = "/api/ime/assist";
const MAX_IME_ASSIST_BODY_BYTES = 64 * 1024;
const NO_STORE_HEADERS = { "cache-control": "no-store" } as const;

const decodeImeAssistRequest = Schema.decodeUnknownResult(ImeAssistRequest);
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

export const layerApi = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "ime",
  Effect.fnUntraced(function* (handlers) {
    const imeAssist = yield* SilanImeAssistService;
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
      );
  }),
);

export const layerRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const imeAssist = yield* SilanImeAssistService;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    return HttpRouter.add(
      "POST",
      IME_ASSIST_ROUTE,
      handleAssist(imeAssist).pipe(Effect.provideService(EnvironmentAuth.EnvironmentAuth, auth)),
    );
  }),
);
