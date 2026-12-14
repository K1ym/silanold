import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
} from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import { authenticateMediaRequest } from "../../auth/http.ts";
import { requestUrl } from "../../requestUrl.ts";
import { SilanDeskService } from "./SilanDeskService.ts";
import {
  SilanDeskLegacyImportError,
  SilanDeskPersistenceError,
  SilanDeskValidationError,
  decodeDeskCanvasRequest,
  decodeDeskImportLegacyRequest,
  decodeDeskMemoryRequest,
  decodeDeskPulseRequest,
  decodeDeskTurnRequest,
} from "./SilanDeskTypes.ts";

const DESK_ROUTE_PREFIX = "/api/silan/desk";
const MAX_DESK_JSON_BODY_BYTES = 256 * 1024;
const NO_STORE_HEADERS = { "cache-control": "no-store" } as const;
const encodeJsonString = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

type DeskServiceShape = SilanDeskService["Service"];

const deskRouteCatch = {
  EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
  EnvironmentInternalError: HttpServerRespondable.toResponse,
  EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
  SilanDeskValidationError: (error: SilanDeskValidationError) =>
    Effect.succeed(
      HttpServerResponse.jsonUnsafe(
        { error: "validation_error", field: error.field, message: error.message },
        { status: 400, headers: NO_STORE_HEADERS },
      ),
    ),
  SilanDeskLegacyImportError: (error: SilanDeskLegacyImportError) =>
    Effect.succeed(
      HttpServerResponse.jsonUnsafe(
        { error: "legacy_import_error", reason: error.reason, message: error.message },
        {
          status: error.reason === "file_not_found" ? 404 : 400,
          headers: NO_STORE_HEADERS,
        },
      ),
    ),
  SilanDeskPersistenceError: (error: SilanDeskPersistenceError) =>
    Effect.logError("silan desk persistence error", {
      operation: error.operation,
      cause: error.cause,
    }).pipe(
      Effect.as(
        HttpServerResponse.jsonUnsafe(
          { error: "persistence_error", operation: error.operation },
          { status: 500, headers: NO_STORE_HEADERS },
        ),
      ),
    ),
} as const;

const readJsonBody = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const contentLength = Number(request.headers["content-length"] ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_DESK_JSON_BODY_BYTES) {
    return yield* new SilanDeskValidationError({ field: "body_too_large" });
  }
  return yield* request.json.pipe(
    Effect.provideService(
      HttpIncomingMessage.MaxBodySize,
      ByteSize.bytes(MAX_DESK_JSON_BODY_BYTES),
    ),
    Effect.mapError(() => new SilanDeskValidationError({ field: "json_body" })),
  );
});

const handleBootstrap = Effect.fn("SilanDeskHttp.bootstrap")(function* (desk: DeskServiceShape) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = requestUrl(request);
  if (Option.isNone(url)) {
    return HttpServerResponse.jsonUnsafe(
      { error: "invalid_url" },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }
  yield* authenticateMediaRequest(AuthOrchestrationReadScope);
  const topicId = url.value.searchParams.get("topicId") ?? undefined;
  const payload = yield* desk.bootstrap(topicId !== undefined ? { topicId } : undefined);
  return HttpServerResponse.jsonUnsafe(payload, { status: 200, headers: NO_STORE_HEADERS });
}, Effect.catchTags(deskRouteCatch));

const handleTurn = Effect.fn("SilanDeskHttp.turn")(function* (desk: DeskServiceShape) {
  yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
  const rawBody = yield* readJsonBody;
  const decoded = decodeDeskTurnRequest(rawBody);
  if (Result.isFailure(decoded)) {
    return yield* new SilanDeskValidationError({ field: "turn_payload" });
  }
  const sseEvents = yield* desk.prepareTurnStream(decoded.success);
  const encodedBody = sseEvents.pipe(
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
}, Effect.catchTags(deskRouteCatch));

const handleCanvas = Effect.fn("SilanDeskHttp.canvas")(function* (desk: DeskServiceShape) {
  yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
  const rawBody = yield* readJsonBody;
  const decoded = decodeDeskCanvasRequest(rawBody);
  if (Result.isFailure(decoded)) {
    return yield* new SilanDeskValidationError({ field: "canvas_payload" });
  }
  const result = yield* desk.updateCanvas(decoded.success);
  return HttpServerResponse.jsonUnsafe(result, { status: 200, headers: NO_STORE_HEADERS });
}, Effect.catchTags(deskRouteCatch));

const handlePulse = Effect.fn("SilanDeskHttp.pulse")(function* (desk: DeskServiceShape) {
  yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
  const rawBody = yield* readJsonBody;
  const decoded = decodeDeskPulseRequest(rawBody);
  if (Result.isFailure(decoded)) {
    return yield* new SilanDeskValidationError({ field: "pulse_payload" });
  }
  const result = yield* desk.pulse(decoded.success);
  return HttpServerResponse.jsonUnsafe(result, { status: 200, headers: NO_STORE_HEADERS });
}, Effect.catchTags(deskRouteCatch));

const handleMemory = Effect.fn("SilanDeskHttp.memory")(function* (desk: DeskServiceShape) {
  yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
  const rawBody = yield* readJsonBody;
  const decoded = decodeDeskMemoryRequest(rawBody);
  if (Result.isFailure(decoded)) {
    return yield* new SilanDeskValidationError({ field: "memory_payload" });
  }
  const result = yield* desk.mutateMemory(decoded.success);
  return HttpServerResponse.jsonUnsafe(result, { status: 200, headers: NO_STORE_HEADERS });
}, Effect.catchTags(deskRouteCatch));

const handleImportLegacy = Effect.fn("SilanDeskHttp.importLegacy")(function* (
  desk: DeskServiceShape,
) {
  yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
  const rawBody = yield* readJsonBody;
  const decoded = decodeDeskImportLegacyRequest(rawBody);
  if (Result.isFailure(decoded)) {
    return yield* new SilanDeskValidationError({ field: "import_legacy_payload" });
  }
  const result = yield* desk.importLegacy(decoded.success);
  return HttpServerResponse.jsonUnsafe(result, { status: 200, headers: NO_STORE_HEADERS });
}, Effect.catchTags(deskRouteCatch));

export const layerRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const desk = yield* SilanDeskService;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const provideAuth = <A, E>(
      route: Effect.Effect<
        A,
        E,
        HttpServerRequest.HttpServerRequest | EnvironmentAuth.EnvironmentAuth
      >,
    ) => route.pipe(Effect.provideService(EnvironmentAuth.EnvironmentAuth, auth));

    return Layer.mergeAll(
      HttpRouter.add("GET", `${DESK_ROUTE_PREFIX}/bootstrap`, provideAuth(handleBootstrap(desk))),
      HttpRouter.add("POST", `${DESK_ROUTE_PREFIX}/turn`, provideAuth(handleTurn(desk))),
      HttpRouter.add("POST", `${DESK_ROUTE_PREFIX}/canvas`, provideAuth(handleCanvas(desk))),
      HttpRouter.add("POST", `${DESK_ROUTE_PREFIX}/pulse`, provideAuth(handlePulse(desk))),
      HttpRouter.add("POST", `${DESK_ROUTE_PREFIX}/memory`, provideAuth(handleMemory(desk))),
      HttpRouter.add(
        "POST",
        `${DESK_ROUTE_PREFIX}/import-legacy`,
        provideAuth(handleImportLegacy(desk)),
      ),
    );
  }),
);
