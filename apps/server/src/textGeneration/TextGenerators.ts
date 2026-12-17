import {
  type ListSilanModelsInput,
  type ListSilanModelsResult,
  type ListTextGeneratorModelsInput,
  type ListTextGeneratorModelsResult,
  ProviderInstanceId,
  type SilanModelProbeErrorCode,
  TextGenerationError,
  type TextGeneratorConfig,
  TextGeneratorError,
  type TextGeneratorModel,
  textGeneratorForSelection,
} from "@t3tools/contracts";
import {
  listSilanCatalogModelsByVendor,
  type SilanModelError,
} from "@t3tools/contracts/silan/protocol";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient } from "effect/http";

import * as SecretResolverLayer from "../secrets/SecretResolver.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import * as ServerSettings from "../serverSettings.ts";
import { SECRET_REDACTED } from "../settingsSecrets.ts";
import * as AnthropicMessagesDriver from "../silan/model/AnthropicMessagesDriver.ts";
import { shouldUseAnthropicProtocol } from "../silan/model/AnthropicWire.ts";
import * as OpenAICompatibleDriver from "../silan/model/OpenAICompatibleDriver.ts";
import * as OpenAIResponsesDriver from "../silan/model/OpenAIResponsesDriver.ts";
import {
  TEXT_GENERATOR_DRIVERS,
  type TextGeneratorConnection,
  TextGeneratorRequestError,
} from "./textGeneratorDrivers.ts";

/** Text generators configured in settings: model APIs that generate text but cannot run agents. */
export class TextGenerators extends Context.Service<
  TextGenerators,
  {
    /** The runner for a text generator id, or undefined when the id names no text generator. */
    readonly runner: (
      id: ProviderInstanceId,
    ) => Effect.Effect<TextGenerationOperations.Runner | undefined>;
    readonly listModels: (
      input: ListTextGeneratorModelsInput,
    ) => Effect.Effect<ListTextGeneratorModelsResult, TextGeneratorError>;
    readonly listSilanModels: (
      input: ListSilanModelsInput,
    ) => Effect.Effect<ListSilanModelsResult, TextGeneratorError>;
  }
>()("t3/textGeneration/TextGenerators") {}

interface CachedModels {
  readonly config: TextGeneratorConfig;
  readonly models: ReadonlyArray<TextGeneratorModel>;
}

const SILAN_PROBE_INSTANCE_ID = ProviderInstanceId.make("silan-model");
const SILAN_PROBE_TIMEOUT_MS = 25_000;

const normalizeBaseUrl = (baseUrl: string) => baseUrl.trim().replace(/\/+$/, "");

const hostLabel = (baseUrl: string) => {
  try {
    return new URL(baseUrl).host;
  } catch {
    return "The model API";
  }
};

const classifySilanProbeError = (
  listedByEndpoint: boolean,
  error: SilanModelError,
): SilanModelProbeErrorCode => {
  if (!listedByEndpoint) return "model_not_found";
  switch (error.reason) {
    case "modelNotFound":
      return "model_not_found";
    case "authenticationFailed":
      return "auth_failed";
    case "rateLimited":
      return "rate_limited";
    case "network_unreachable":
    case "modelTimeout":
      return "network_unreachable";
    case "transportError":
      return error.status !== undefined ? "provider_error" : "network_unreachable";
    default:
      return "provider_error";
  }
};

const describeSilanProbeError = (label: string, model: string, error: SilanModelError): string => {
  const detail = error.providerMessage?.trim().slice(0, 300);
  const suffix = detail ? `: ${detail}` : ".";
  switch (error.reason) {
    case "authenticationFailed":
      return `${label} rejected the API key${suffix}`;
    case "modelNotFound":
      return `${label} couldn't find model ${model}${suffix}`;
    case "rateLimited":
      return `${label} is rate-limiting requests${suffix}`;
    case "network_unreachable":
      return `${label} is unreachable (network offline or connection refused)${suffix}`;
    case "modelTimeout":
      return `${label} took too long to respond.`;
    default:
      return `${label} failed the model probe${suffix}`;
  }
};

/** The generator's name for messages: its label, else the host it reaches. */
const generatorLabel = (config: TextGeneratorConfig) => config.label || hostLabel(config.baseUrl);

/** @public */
export const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const secrets = yield* SecretResolver.SecretResolver;
  const http = yield* HttpClient.HttpClient;
  const modelCache = yield* Ref.make(new Map<ProviderInstanceId, CachedModels>());
  // Settings already drop saved generators under an allow-list; this stops unsaved ones too.
  const allowListed =
    settingsService.managedPolicy?.limits?.providers?.allowedDrivers !== undefined;

  const readConfig = Effect.fn("TextGenerators.readConfig")(function* (id: ProviderInstanceId) {
    const settings = yield* settingsService.getSettings.pipe(
      Effect.mapError(
        () =>
          new TextGeneratorRequestError({ detail: "Couldn't read this environment's settings." }),
      ),
    );
    return textGeneratorForSelection(settings, id);
  });

  const connect = Effect.fn("TextGenerators.connect")(function* (config: TextGeneratorConfig) {
    const label = generatorLabel(config);
    const apiKey = yield* requireSettingsSecret(secrets, config.apiKey).pipe(
      Effect.mapError((cause) => new TextGeneratorRequestError({ detail: cause.message, cause })),
    );
    return { baseUrl: config.baseUrl, apiKey, label } satisfies TextGeneratorConnection;
  });

  const runnerFor =
    (config: TextGeneratorConfig): TextGenerationOperations.Runner =>
    (request) => {
      const driver = TEXT_GENERATOR_DRIVERS[config.kind];
      const label = generatorLabel(config);
      return connect(config).pipe(
        Effect.flatMap((connection) =>
          driver.generate(connection, request.modelSelection.model, request.prompt),
        ),
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.mapError(
          (error) =>
            new TextGenerationError({
              operation: request.operation,
              detail: error.detail,
              cause: error,
            }),
        ),
        Effect.flatMap((text) => TextGenerationOperations.decodeJsonReply(request, label, text)),
      );
    };

  const runner = Effect.fn("TextGenerators.runner")(function* (id: ProviderInstanceId) {
    const config = yield* readConfig(id).pipe(Effect.orElseSucceed(() => undefined));
    if (config === undefined) return undefined;
    const label = generatorLabel(config);
    if (!config.enabled) {
      return ((request) =>
        Effect.fail(
          new TextGenerationError({
            operation: request.operation,
            detail: `${label} is off. Turn it on in Settings → Coding Tools.`,
          }),
        )) satisfies TextGenerationOperations.Runner;
    }
    return TextGenerationOperations.withoutInvestigation(label, runnerFor(config));
  });

  const listModels = Effect.fn("TextGenerators.listModels")(
    function* (input: ListTextGeneratorModelsInput) {
      if (allowListed) {
        return yield* new TextGeneratorRequestError({
          detail: "Your organization's provider policy turns off text generators.",
        });
      }
      const saved = yield* readConfig(input.id);
      const config =
        input.config === undefined
          ? saved
          : input.config.apiKey === SECRET_REDACTED
            ? // The saved key goes only to the endpoint it was saved for.
              {
                ...input.config,
                apiKey: saved?.baseUrl === input.config.baseUrl ? saved.apiKey : "",
              }
            : input.config;
      if (config === undefined) {
        return yield* new TextGeneratorRequestError({
          detail: "That text generator no longer exists.",
        });
      }
      // Checking unsaved settings, or testing, must reach the API rather than trust the cache.
      const fresh = input.config !== undefined || input.test === true;
      const cached = (yield* Ref.get(modelCache)).get(input.id);
      // Keyed on the whole config so a changed URL or key never serves another API's list.
      if (
        !fresh &&
        input.refresh !== true &&
        cached !== undefined &&
        Equal.equals(cached.config, config)
      ) {
        return { models: cached.models };
      }
      const connection = yield* connect(config);
      const driver = TEXT_GENERATOR_DRIVERS[config.kind];
      const models = yield* driver
        .listModels(connection)
        .pipe(Effect.provideService(HttpClient.HttpClient, http));
      if (input.test === true) {
        // An explicit test sends one tiny request: some APIs list models without checking the key.
        const model =
          input.model ??
          (models.find((candidate) => /haiku|mini|flash|nano/i.test(candidate.id)) ?? models[0])
            ?.id;
        if (model === undefined) {
          return yield* new TextGeneratorRequestError({
            detail: `${connection.label} lists no models to test with.`,
          });
        }
        yield* driver
          .generate(connection, model, "Reply with OK.")
          .pipe(Effect.provideService(HttpClient.HttpClient, http));
        return { models, testedModel: model };
      }
      yield* Ref.update(modelCache, (current) =>
        new Map(current).set(input.id, { config, models }),
      );
      return { models };
    },
    Effect.mapError(
      (error) =>
        new TextGeneratorError({
          detail: error.detail,
          ...(error.code !== undefined ? { code: error.code } : {}),
        }),
    ),
  );

  const listSilanModels = Effect.fn("TextGenerators.listSilanModels")(
    function* (input: ListSilanModelsInput) {
      if (allowListed) {
        return yield* new TextGeneratorRequestError({
          detail: "Your organization's provider policy turns off custom Silan model endpoints.",
        });
      }
      const readSettings =
        settingsService.getSettingsWithoutTextGenerationFallback ?? settingsService.getSettings;
      const settings = yield* readSettings.pipe(
        Effect.mapError(
          () =>
            new TextGeneratorRequestError({ detail: "Couldn't read this environment's settings." }),
        ),
      );
      const saved = settings.silanModel;
      const rawKey =
        input.apiKey === null || input.apiKey === ""
          ? ""
          : input.apiKey === undefined || input.apiKey === SECRET_REDACTED
            ? saved !== null && normalizeBaseUrl(saved.baseUrl) === normalizeBaseUrl(input.baseUrl)
              ? saved.apiKey
              : ""
            : input.apiKey;
      const apiKey =
        rawKey === ""
          ? ""
          : yield* requireSettingsSecret(secrets, rawKey).pipe(
              Effect.mapError(
                (cause) => new TextGeneratorRequestError({ detail: cause.message, cause }),
              ),
            );
      const label = hostLabel(input.baseUrl);
      const connection: TextGeneratorConnection = { baseUrl: input.baseUrl, apiKey, label };
      const useAnthropic = shouldUseAnthropicProtocol(input.protocol, input.baseUrl);
      const models = yield* (
        useAnthropic
          ? TEXT_GENERATOR_DRIVERS.anthropic.listModels(connection).pipe(
              Effect.catchIf(
                (error) => error.status === 404 || error.status === 405 || error.status === 501,
                () => Effect.succeed(listSilanCatalogModelsByVendor("anthropic")),
              ),
            )
          : TEXT_GENERATOR_DRIVERS.openaiCompatible.listModels(connection)
      ).pipe(Effect.provideService(HttpClient.HttpClient, http));

      if (input.testModel !== undefined) {
        const probeConnection = {
          baseUrl: input.baseUrl,
          apiKey,
          firstOutputTimeoutMs: SILAN_PROBE_TIMEOUT_MS,
        };
        const probeRequest = {
          selection: { instanceId: SILAN_PROBE_INSTANCE_ID, model: input.testModel },
          messages: [{ role: "user" as const, content: "Reply with OK." }],
          maxTokens: 32,
        };
        // A failed probe for a model the endpoint never listed is almost always a typo or a
        // retired id; say so plainly instead of surfacing the provider's raw 400/404 text.
        const listedByEndpoint =
          models.length === 0 || models.some((model) => model.id === input.testModel);
        const streamEffect = useAnthropic
          ? AnthropicMessagesDriver.connect(probeConnection, probeRequest)
          : input.protocol === "responses"
            ? OpenAIResponsesDriver.connect(probeConnection, probeRequest)
            : OpenAICompatibleDriver.connect(probeConnection, probeRequest);
        yield* streamEffect.pipe(
          Effect.flatMap(Stream.runDrain),
          Effect.scoped,
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.mapError(
            (error) =>
              new TextGeneratorRequestError({
                detail: listedByEndpoint
                  ? describeSilanProbeError(label, input.testModel!, error)
                  : `${label} doesn't offer model ${input.testModel!}. Pick one from its model list or check the spelling.`,
                code: classifySilanProbeError(listedByEndpoint, error),
                cause: error,
              }),
          ),
        );
        return { models, testedModel: input.testModel };
      }

      return { models };
    },
    Effect.mapError(
      (error) =>
        new TextGeneratorError({
          detail: error.detail,
          ...(error.code !== undefined ? { code: error.code } : {}),
        }),
    ),
  );

  return TextGenerators.of({ runner, listModels, listSilanModels });
});

export const layer = Layer.effect(TextGenerators, make).pipe(
  Layer.provide([SecretResolverLayer.layer, FetchHttpClient.layer]),
);
