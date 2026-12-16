import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthAccessTokenType,
  AuthEnvironmentBootstrapTokenType,
  AuthImeAssistScope,
  AuthImeMemoryWriteScope,
  AuthOrchestrationReadScope,
  AuthTokenExchangeGrantType,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentHttpApi,
  ProviderInstanceId,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import {
  SilanModelError,
  type SilanModelStreamEvent,
} from "@t3tools/contracts/silan/modelProtocol";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Stream from "effect/Stream";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import { makeDpopKey } from "../../auth/dpop.testkit.ts";
import * as AuthHttp from "../../auth/http.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ProjectCloneTracker from "../../project/ProjectCloneTracker.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProjectHttp from "../../project/http.ts";
import * as ServerRuntimeStartup from "../../serverRuntimeStartup.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { SilanMemoryStore } from "../memory/SilanMemoryStore.ts";
import { SilanModelDriver, type SilanModelBinding } from "../model/SilanModelDriver.ts";
import * as SilanImeAssistService from "./SilanImeAssistService.ts";
import * as SilanImeHttp from "./http.ts";

const DEV_TOKEN = "reusable-dev-auth-token-that-is-long-enough";

class ImeTestApi extends HttpApi.make("environment")
  .add(EnvironmentHttpApi.groups.auth)
  .add(EnvironmentHttpApi.groups.projects)
  .add(EnvironmentHttpApi.groups.ime) {}

const layerUnusedProjectServices = Layer.mergeAll(
  Layer.succeed(ProjectService.ProjectService, {
    snapshot: Effect.die("Not reached when scope check fails."),
  } as unknown as ProjectService.ProjectService["Service"]),
  Layer.succeed(ServerRuntimeStartup.ServerRuntimeStartup, {
    enqueueCommand: () => Effect.die("Not reached when scope check fails."),
  } as unknown as ServerRuntimeStartup.ServerRuntimeStartup["Service"]),
  Layer.succeed(
    ProjectCloneTracker.ProjectCloneTracker,
    {} as unknown as ProjectCloneTracker.ProjectCloneTracker["Service"],
  ),
);

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const postJson = (path: string, body: unknown, headers?: Readonly<Record<string, string>>) =>
  new Request(`http://127.0.0.1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: encodeJson(body),
  });

function parseSseFrames(
  raw: string,
): ReadonlyArray<{ readonly event: string; readonly data: unknown }> {
  const frames: Array<{ readonly event: string; readonly data: unknown }> = [];
  for (const block of raw.split("\n\n")) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let event = "";
    let dataRaw = "";
    for (const line of trimmed.split("\n")) {
      if (line.startsWith("event:")) event = line.slice("event:".length).trim();
      if (line.startsWith("data:")) dataRaw += line.slice("data:".length).trim();
    }
    if (event.length > 0 && dataRaw.length > 0) {
      frames.push({ event, data: JSON.parse(dataRaw) });
    }
  }
  return frames;
}

function makeTestRoutes(options?: {
  readonly binding?: Effect.Effect<SilanModelBinding, SilanModelError>;
  readonly imeAssistLayer?: Layer.Layer<SilanImeAssistService.SilanImeAssistService>;
}) {
  const layerConfig = Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return {
        ...config,
        mode: "web",
        devUrl: new URL("http://127.0.0.1:5173"),
        devAuthToken: Redacted.make(DEV_TOKEN),
      } satisfies ServerConfig.ServerConfig["Service"];
    }),
  ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-ime-http-test-" })));

  const layerIdentity = ServerEnvironment.layerIdentity.pipe(Layer.provide(layerConfig));
  const layerServerEnvironment = Layer.effect(
    ServerEnvironment.ServerEnvironment,
    Effect.gen(function* () {
      const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
      const environmentId = yield* identity.getEnvironmentId;
      return ServerEnvironment.ServerEnvironment.of({
        getEnvironmentId: Effect.succeed(environmentId),
        getDescriptor: Effect.succeed({
          environmentId,
          label: "Test Silan Host",
          platform: { os: "linux", arch: "x64" },
          serverVersion: "1.2.4",
          orchestrationProtocolVersion: 2,
          capabilities: { repositoryIdentity: true },
        }),
      });
    }),
  ).pipe(Layer.provide(layerIdentity));

  const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provide(SqlitePersistence.layerMemory),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(layerIdentity),
    Layer.provide(layerConfig),
  );

  const defaultBinding: SilanModelBinding = {
    selection: {
      instanceId: ProviderInstanceId.make("user-provider"),
      model: "user-configured-model",
    },
    stream: () =>
      Stream.fromIterable<SilanModelStreamEvent>([
        { type: "textDelta", text: "你好" },
        { type: "textDelta", text: "世界" },
        {
          type: "completed",
          finishReason: "stop",
          usage: { inputTokens: 42, outputTokens: 8, totalTokens: 50, cachedInputTokens: 10 },
        },
      ]),
  };

  const layerImeAssist =
    options?.imeAssistLayer ??
    SilanImeAssistService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(
            SilanModelDriver,
            SilanModelDriver.of({
              binding: options?.binding ?? Effect.succeed(defaultBinding),
            }),
          ),
          Layer.succeed(SilanMemoryStore, {
            searchDetailed: () => Effect.succeed([]),
            list: () => Effect.succeed({ entries: [], nextCursor: null }),
          } as unknown as SilanMemoryStore["Service"]),
          layerServerEnvironment,
          Layer.succeed(ServerSettings.ServerSettingsService, {
            getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
          } as unknown as ServerSettings.ServerSettingsService["Service"]),
        ),
      ),
    );

  const layerApiRoutes = HttpApiBuilder.layer(ImeTestApi).pipe(
    Layer.provide(AuthHttp.layer),
    Layer.provide(ProjectHttp.layer.pipe(Layer.provide(layerUnusedProjectServices))),
    Layer.provide(SilanImeHttp.layerApi),
    Layer.provide(AuthHttp.layerAuthenticatedAuth),
  );

  return Layer.mergeAll(layerApiRoutes, SilanImeHttp.layerRoutes).pipe(
    Layer.provide(layerImeAssist),
    Layer.provideMerge(layerEnvironmentAuth),
    Layer.provide(layerConfig),
    Layer.provideMerge(
      HttpPlatform.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        Layer.provideMerge(Etag.layerWeak),
      ),
    ),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
}

async function issueDpopSession(
  environment: {
    readonly handler: (
      request: Request,
      context: Context.Context<SecureRandom.SecureRandom | ServerSecretStore.ServerSecretStore>,
    ) => Promise<Response>;
  },
  requestContext: Context.Context<SecureRandom.SecureRandom | ServerSecretStore.ServerSecretStore>,
  scopes: ReadonlyArray<AuthEnvironmentScope>,
  iat: number,
) {
  const devResponse = await environment.handler(
    postJson("/api/auth/browser-session", { credential: DEV_TOKEN }),
    requestContext,
  );
  expect(devResponse.status).toBe(200);
  const devCookie =
    devResponse.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith("t3_dev_session_"))
      ?.split(";", 1)[0] ?? "";

  const pairingResponse = await environment.handler(
    postJson(
      "/api/auth/pairing-token",
      { label: "Silan IME", scopes: [...scopes] },
      { cookie: devCookie },
    ),
    requestContext,
  );
  expect(pairingResponse.status).toBe(200);
  const pairing = (await pairingResponse.json()) as { credential: string };

  const key = makeDpopKey();
  const tokenUrl = "http://127.0.0.1/oauth/token";
  const exchangedResponse = await environment.handler(
    new Request(tokenUrl, {
      method: "POST",
      headers: {
        host: "127.0.0.1",
        dpop: key.sign({ method: "POST", url: tokenUrl, token: "", iat }),
      },
      body: new URLSearchParams({
        grant_type: AuthTokenExchangeGrantType,
        subject_token: pairing.credential,
        subject_token_type: AuthEnvironmentBootstrapTokenType,
        requested_token_type: AuthAccessTokenType,
        client_label: "Silan IME · Test Device",
      }),
    }),
    requestContext,
  );
  expect(exchangedResponse.status).toBe(200);
  const exchanged = (await exchangedResponse.json()) as { access_token: string };

  const headers = (method: string, path: string) => ({
    host: "127.0.0.1",
    authorization: `DPoP ${exchanged.access_token}`,
    dpop: key.sign({
      method,
      url: `http://127.0.0.1${path}`,
      token: exchanged.access_token,
      iat,
    }),
  });

  return { token: exchanged.access_token, headers };
}

// The web handler runs on its own runtime, so DPoP proofs need wall-clock time.
it.live(
  "enforces ime:assist scope, isolates IME tokens, streams assist SSE, and revokes token on disconnect",
  () =>
    Effect.gen(function* () {
      const random = yield* SecureRandom.SecureRandom;
      const unusedSecretStore = ServerSecretStore.ServerSecretStore.of({
        get: () => Effect.succeedNone,
        set: () => Effect.void,
        create: () => Effect.void,
        getOrCreateRandom: () => Effect.die("Not used by these routes."),
        remove: () => Effect.void,
      });
      const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
        Context.add(ServerSecretStore.ServerSecretStore, unusedSecretStore),
      );
      const iat = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);
      const layerRoutes = makeTestRoutes();

      return yield* Effect.acquireUseRelease(
        Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
        (environment) =>
          Effect.promise(async () => {
            const imeSession = await issueDpopSession(
              environment,
              requestContext,
              [AuthImeAssistScope],
              iat,
            );
            const memoryOnlySession = await issueDpopSession(
              environment,
              requestContext,
              [AuthImeMemoryWriteScope],
              iat,
            );
            const readOnlySession = await issueDpopSession(
              environment,
              requestContext,
              [AuthOrchestrationReadScope],
              iat,
            );

            // 1. Tokens without ime:assist get 403 on all IME endpoints.
            for (const session of [memoryOnlySession, readOnlySession]) {
              const healthDenied = await environment.handler(
                new Request("http://127.0.0.1/api/ime/health", {
                  headers: session.headers("GET", "/api/ime/health"),
                }),
                requestContext,
              );
              expect(healthDenied.status).toBe(403);
              expect(await healthDenied.json()).toMatchObject({
                code: "insufficient_scope",
                requiredPermission: AuthImeAssistScope,
              });

              const assistDenied = await environment.handler(
                postJson(
                  "/api/ime/assist",
                  {
                    clientRequestId: "req-denied",
                    task: "rewrite",
                    context: { scene: "chat" },
                    payload: { selectedText: "hi", action: "polish" },
                  },
                  session.headers("POST", "/api/ime/assist"),
                ),
                requestContext,
              );
              expect(assistDenied.status).toBe(403);
              expect(await assistDenied.json()).toMatchObject({
                code: "insufficient_scope",
                requiredPermission: AuthImeAssistScope,
              });

              const disconnectDenied = await environment.handler(
                new Request("http://127.0.0.1/api/ime/disconnect", {
                  method: "POST",
                  headers: session.headers("POST", "/api/ime/disconnect"),
                }),
                requestContext,
              );
              expect(disconnectDenied.status).toBe(403);
              expect(await disconnectDenied.json()).toMatchObject({
                code: "insufficient_scope",
                requiredPermission: AuthImeAssistScope,
              });
            }

            // 2. An ime:assist-only token cannot call non-IME endpoints.
            const projectsDenied = await environment.handler(
              new Request("http://127.0.0.1/api/projects", {
                headers: imeSession.headers("GET", "/api/projects"),
              }),
              requestContext,
            );
            expect(projectsDenied.status).toBe(403);
            expect(await projectsDenied.json()).toMatchObject({
              code: "insufficient_scope",
            });

            // 3. GET /api/ime/health succeeds with DPoP-bound ime:assist token.
            const healthResponse = await environment.handler(
              new Request("http://127.0.0.1/api/ime/health", {
                headers: imeSession.headers("GET", "/api/ime/health"),
              }),
              requestContext,
            );
            expect(healthResponse.status).toBe(200);
            expect(await healthResponse.json()).toMatchObject({
              environmentName: "Test Silan Host",
              serverVersion: "1.2.4",
              modelConfigured: true,
              memoryAvailable: true,
              serverAsrAvailable: false,
              grantedScopes: [AuthImeAssistScope],
            });

            // 4. POST /api/ime/assist streams SSE events and rejects malformed payloads with 400.
            const invalidResponse = await environment.handler(
              postJson(
                "/api/ime/assist",
                { task: "unknown_task" },
                imeSession.headers("POST", "/api/ime/assist"),
              ),
              requestContext,
            );
            expect(invalidResponse.status).toBe(400);
            expect(await invalidResponse.json()).toMatchObject({
              code: "invalid_request",
              reason: "invalid_payload",
            });

            const assistResponse = await environment.handler(
              postJson(
                "/api/ime/assist",
                {
                  clientRequestId: "req-1",
                  task: "ask_silan",
                  context: {
                    scene: "chat",
                    textBeforeCursor: "",
                    textAfterCursor: "",
                    localeHint: "zh-CN",
                    appName: "微信",
                  },
                  payload: {
                    instruction: "打个招呼",
                    selectedText: null,
                    quotedClipboard: null,
                    previousDraft: null,
                    makeShorter: false,
                  },
                },
                {
                  ...imeSession.headers("POST", "/api/ime/assist"),
                  accept: "text/event-stream",
                },
              ),
              requestContext,
            );
            expect(assistResponse.status).toBe(200);
            expect(assistResponse.headers.get("content-type")).toContain("text/event-stream");
            const sseText = await assistResponse.text();
            expect(parseSseFrames(sseText)).toEqual([
              { event: "delta", data: { text: "你好" } },
              { event: "delta", data: { text: "世界" } },
              {
                event: "done",
                data: {
                  citations: [],
                  usage: { promptTokens: 42, completionTokens: 8, cachedPromptTokens: 10 },
                },
              },
            ]);

            // 5. POST /api/ime/disconnect revokes the current session immediately.
            const disconnectResponse = await environment.handler(
              new Request("http://127.0.0.1/api/ime/disconnect", {
                method: "POST",
                headers: imeSession.headers("POST", "/api/ime/disconnect"),
              }),
              requestContext,
            );
            expect(disconnectResponse.status).toBe(200);
            expect(await disconnectResponse.json()).toEqual({ revoked: true });

            // 6. Reusing the revoked token immediately gets 401 with DPoP challenge.
            const healthAfterDisconnect = await environment.handler(
              new Request("http://127.0.0.1/api/ime/health", {
                headers: imeSession.headers("GET", "/api/ime/health"),
              }),
              requestContext,
            );
            expect(healthAfterDisconnect.status).toBe(401);
            expect(healthAfterDisconnect.headers.get("www-authenticate")).toBe("DPoP");
            expect(await healthAfterDisconnect.json()).toMatchObject({ code: "auth_invalid" });

            const assistAfterDisconnect = await environment.handler(
              postJson(
                "/api/ime/assist",
                {
                  clientRequestId: "req-after-revoke",
                  task: "rewrite",
                  context: { scene: "chat" },
                  payload: { selectedText: "hi", action: "polish" },
                },
                imeSession.headers("POST", "/api/ime/assist"),
              ),
              requestContext,
            );
            expect(assistAfterDisconnect.status).toBe(401);
            expect(assistAfterDisconnect.headers.get("www-authenticate")).toBe("DPoP");
            expect(await assistAfterDisconnect.json()).toMatchObject({ code: "auth_invalid" });
          }),
        (environment) => Effect.promise(() => environment.dispose()),
      );
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.live(
  "returns 503 model_unconfigured and propagates SSE reader cancel to model abort signal",
  () =>
    Effect.gen(function* () {
      const random = yield* SecureRandom.SecureRandom;
      const unusedSecretStore = ServerSecretStore.ServerSecretStore.of({
        get: () => Effect.succeedNone,
        set: () => Effect.void,
        create: () => Effect.void,
        getOrCreateRandom: () => Effect.die("Not used by these routes."),
        remove: () => Effect.void,
      });
      const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
        Context.add(ServerSecretStore.ServerSecretStore, unusedSecretStore),
      );
      const iat = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);

      // 1. model_unconfigured -> 503 JSON; rate_limited -> 429 JSON + Retry-After
      const unconfiguredRoutes = makeTestRoutes({
        binding: Effect.fail(new SilanModelError({ reason: "unconfigured" })),
      });
      yield* Effect.acquireUseRelease(
        Effect.sync(() => HttpRouter.toWebHandler(unconfiguredRoutes, { disableLogger: true })),
        (environment) =>
          Effect.promise(async () => {
            const session = await issueDpopSession(
              environment,
              requestContext,
              [AuthImeAssistScope],
              iat,
            );
            const response = await environment.handler(
              postJson(
                "/api/ime/assist",
                {
                  clientRequestId: "req-unconfigured",
                  task: "voice_polish",
                  context: { scene: "chat" },
                  payload: { rawTranscript: "测试一下" },
                },
                session.headers("POST", "/api/ime/assist"),
              ),
              requestContext,
            );
            expect(response.status).toBe(503);
            expect(await response.json()).toMatchObject({
              code: "model_unconfigured",
              retryable: false,
            });
          }),
        (environment) => Effect.promise(() => environment.dispose()),
      );

      const rateLimitedRoutes = makeTestRoutes({
        imeAssistLayer: Layer.succeed(SilanImeAssistService.SilanImeAssistService, {
          health: () => Effect.die("Not used"),
          assist: () =>
            Effect.fail(
              new SilanImeAssistService.SilanImeRateLimitedError({ retryAfterSeconds: 12 }),
            ),
        }),
      });
      yield* Effect.acquireUseRelease(
        Effect.sync(() => HttpRouter.toWebHandler(rateLimitedRoutes, { disableLogger: true })),
        (environment) =>
          Effect.promise(async () => {
            const session = await issueDpopSession(
              environment,
              requestContext,
              [AuthImeAssistScope],
              iat,
            );
            const response = await environment.handler(
              postJson(
                "/api/ime/assist",
                {
                  clientRequestId: "req-rate-limited",
                  task: "rewrite",
                  context: { scene: "chat" },
                  payload: { selectedText: "hi", action: "polish" },
                },
                session.headers("POST", "/api/ime/assist"),
              ),
              requestContext,
            );
            expect(response.status).toBe(429);
            expect(response.headers.get("retry-after")).toBe("12");
            expect(await response.json()).toMatchObject({
              code: "rate_limited",
              retryable: true,
              retryAfterSeconds: 12,
            });
          }),
        (environment) => Effect.promise(() => environment.dispose()),
      );

      // 2. Cancelling the SSE response reader aborts the model driver AbortSignal.
      const driverAborted = yield* Deferred.make<boolean>();
      const abortRoutes = makeTestRoutes({
        binding: Effect.succeed({
          selection: {
            instanceId: ProviderInstanceId.make("p1"),
            model: "m1",
          },
          stream: (_request, signal) => {
            if (signal !== undefined) {
              const recordAbort = () => {
                Deferred.doneUnsafe(driverAborted, Effect.succeed(true));
              };
              if (signal.aborted) {
                recordAbort();
              } else {
                signal.addEventListener("abort", recordAbort, { once: true });
              }
            }
            return Stream.concat(
              Stream.succeed<SilanModelStreamEvent>({ type: "textDelta", text: "first" }),
              Stream.fromEffect(Effect.never),
            );
          },
        }),
      });

      yield* Effect.acquireUseRelease(
        Effect.sync(() => HttpRouter.toWebHandler(abortRoutes, { disableLogger: true })),
        (environment) =>
          Effect.promise(async () => {
            const session = await issueDpopSession(
              environment,
              requestContext,
              [AuthImeAssistScope],
              iat,
            );
            const response = await environment.handler(
              postJson(
                "/api/ime/assist",
                {
                  clientRequestId: "req-cancel",
                  task: "ask_silan",
                  context: { scene: "chat" },
                  payload: { instruction: "写长一点" },
                },
                session.headers("POST", "/api/ime/assist"),
              ),
              requestContext,
            );
            expect(response.status).toBe(200);
            const reader = response.body!.getReader();
            const firstChunk = await reader.read();
            expect(firstChunk.done).toBe(false);
            await reader.cancel();
          }),
        (environment) => Effect.promise(() => environment.dispose()),
      );

      expect(yield* Deferred.await(driverAborted)).toBe(true);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
