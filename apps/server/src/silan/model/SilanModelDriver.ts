import {
  ProviderInstanceId,
  type SilanReasoningEffort,
  textGeneratorForSelection,
} from "@t3tools/contracts";
import {
  estimateSilanModelCostUsd,
  lookupSilanModelCatalog,
  SilanModelError,
  type SilanModelRequest,
  type SilanModelSelection,
  type SilanModelStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import {
  SecretResolver as SecretResolverLayer,
  ServerSettings,
  SettingsSecretValue,
  SettingsSecrets,
} from "../ports/HostPort.ts";
import { SILAN_DEFAULT_WINDOW } from "../context/SilanContext.ts";
import * as AnthropicMessagesDriver from "./AnthropicMessagesDriver.ts";
import { isOfficialAnthropicBaseUrl, shouldUseAnthropicProtocol } from "./AnthropicWire.ts";
import { SILAN_FIRST_OUTPUT_TIMEOUT_MS } from "./OpenAIStream.ts";
import { createProxyAwareFetch } from "./ModelNetworkProxy.ts";
import * as OpenAICompatibleDriver from "./OpenAICompatibleDriver.ts";
import * as OpenAIResponsesDriver from "./OpenAIResponsesDriver.ts";

// OpenAI and Anthropic function names exclude periods. Keep dotted names in Silan journals.
const wireTool = (name: string) =>
  name === "space.create"
    ? "space_create"
    : name === "space.updateProgress"
      ? "space_updateProgress"
      : name;
const restoreTool = (event: SilanModelStreamEvent): SilanModelStreamEvent =>
  "toolName" in event &&
  (event.toolName === "space_create" || event.toolName === "space_updateProgress")
    ? { ...event, toolName: event.toolName.replace("_", ".") }
    : event;

export interface SilanModelWindowSettings {
  readonly defaultModel?: string | undefined;
  readonly contextWindowTokens?: number | undefined;
  readonly maxOutputTokens?: number | undefined;
  readonly modelContextWindows?: Readonly<Record<string, number>> | undefined;
}

interface ManifestClaudeAdapterWindow {
  readonly fixedContextWindowTokens?: number | undefined;
  readonly contextWindowTokens?: Readonly<Record<string, number>> | undefined;
}

interface ManifestOptionDescriptor {
  readonly id: string;
  readonly options?:
    | ReadonlyArray<{
        readonly id: string;
        readonly isDefault?: boolean | undefined;
      }>
    | undefined;
}

interface ManifestProfileEntry {
  readonly capabilities?:
    | {
        readonly optionDescriptors?: ReadonlyArray<ManifestOptionDescriptor> | undefined;
      }
    | undefined;
  readonly adapter?:
    | {
        readonly claudeCode?: ManifestClaudeAdapterWindow | undefined;
      }
    | undefined;
}

export interface SilanModelWindowCatalogEntry {
  readonly slug: string;
  readonly aliases?: ReadonlyArray<string> | undefined;
  readonly profile?: string | undefined;
  readonly contextWindowTokens?: number | undefined;
  readonly adapter?:
    | {
        readonly claudeCode?: ManifestClaudeAdapterWindow | undefined;
      }
    | undefined;
}

export interface SilanModelWindowCatalog {
  readonly providers?:
    | Readonly<
        Record<
          string,
          {
            readonly profiles?: Readonly<Record<string, ManifestProfileEntry>> | undefined;
            readonly models?: ReadonlyArray<SilanModelWindowCatalogEntry> | undefined;
          }
        >
      >
    | undefined;
  readonly models?: Readonly<Record<string, number>> | undefined;
}

export interface SilanResolvedModelWindow {
  readonly contextWindowTokens: number;
  readonly maxOutputTokens?: number | undefined;
  readonly source: "explicit" | "catalog" | "prefix" | "default";
}

// Mirrors apps/server/src/provider/model-manifest.json without importing across the execution boundary.
const BUILTIN_CATALOG_WINDOWS: Readonly<Record<string, number>> = {
  "claude-opus-5-5": 1_000_000,
  opus: 1_000_000,
  "opus-5.5": 1_000_000,
  "claude-opus-5.5": 1_000_000,
  "claude-sonnet-5-5": 1_000_000,
  sonnet: 1_000_000,
  "sonnet-5.5": 1_000_000,
  "claude-sonnet-5.5": 1_000_000,
  "claude-fable-5-2": 1_000_000,
  fable: 1_000_000,
  "fable-5.2": 1_000_000,
  "claude-fable-5.2": 1_000_000,
  "claude-fable-5-1": 1_000_000,
  "fable-5.1": 1_000_000,
  "claude-fable-5.1": 1_000_000,
  "claude-fable-5": 1_000_000,
  "claude-opus-5": 1_000_000,
  "opus-5": 1_000_000,
  "claude-opus-5.0": 1_000_000,
  "claude-opus-5-0": 1_000_000,
  "claude-opus-4-8": 1_000_000,
  "opus-4.8": 1_000_000,
  "claude-opus-4.8": 1_000_000,
  "claude-opus-4-7": 1_000_000,
  "opus-4.7": 1_000_000,
  "claude-opus-4.7": 1_000_000,
  "claude-opus-4-6": 1_000_000,
  "opus-4.6": 1_000_000,
  "claude-opus-4.6": 1_000_000,
  "claude-opus-4-6-20251117": 1_000_000,
  "claude-opus-4-5": 200_000,
  "claude-sonnet-5": 1_000_000,
  "sonnet-5": 1_000_000,
  "claude-sonnet-5.0": 1_000_000,
  "claude-sonnet-5-0": 1_000_000,
  "claude-sonnet-4-6": 200_000,
  "sonnet-4.6": 200_000,
  "claude-sonnet-4.6": 200_000,
  "claude-sonnet-4-6-20251117": 200_000,
  "claude-haiku-5-5": 1_000_000,
  haiku: 1_000_000,
  "haiku-5.5": 1_000_000,
  "claude-haiku-5.5": 1_000_000,
  "claude-haiku-4-5": 200_000,
  "haiku-4.5": 200_000,
  "claude-haiku-4.5": 200_000,
  "claude-haiku-4-5-20251001": 200_000,
};

const BUILTIN_CLAUDE_EXPANDABLE_SLUGS = new Set([
  "claude-opus-4-6",
  "opus-4.6",
  "claude-opus-4.6",
  "claude-opus-4-6-20251117",
  "claude-sonnet-4-6",
  "sonnet-4.6",
  "claude-sonnet-4.6",
  "claude-sonnet-4-6-20251117",
]);

const MODEL_PREFIX_WINDOWS: ReadonlyArray<readonly [prefix: string, tokens: number]> = [
  ["claude-opus-5", 1_000_000],
  ["claude-sonnet-5", 1_000_000],
  ["claude-haiku-5", 1_000_000],
  ["claude-fable-5", 1_000_000],
  ["claude-opus-4-8", 1_000_000],
  ["claude-opus-4.8", 1_000_000],
  ["claude-opus-4-7", 1_000_000],
  ["claude-opus-4.7", 1_000_000],
  ["claude-opus-4-6", 1_000_000],
  ["claude-opus-4.6", 1_000_000],
  ["claude-sonnet-4", 200_000],
  ["claude-opus-4", 200_000],
  ["claude-haiku-4", 200_000],
  ["claude-3", 200_000],
  ["gpt-6", 400_000],
  ["gpt-5", 400_000],
  ["gpt-4.1", 1_000_000],
  ["gpt-4-1", 1_000_000],
  ["gpt-4o", 128_000],
  ["chatgpt-4o", 128_000],
  ["gpt-4-turbo", 128_000],
  ["gpt-4-32k", 32_768],
  ["gpt-4", 8_192],
  ["o1-mini", 128_000],
  ["o1-preview", 128_000],
  ["o4", 200_000],
  ["o3", 200_000],
  ["o1", 200_000],
  ["gemini-1.5-pro", 2_000_000],
  ["gemini-4", 1_000_000],
  ["gemini-3", 1_000_000],
  ["gemini-2.5", 1_000_000],
  ["gemini-2.0", 1_000_000],
  ["gemini-2", 1_000_000],
  ["gemini-1.5-flash", 1_000_000],
  ["gemini-pro-agent", 1_000_000],
  ["deepseek-v2", 64_000],
  ["deepseek-coder-v2", 64_000],
  ["deepseek-r1", 128_000],
  ["deepseek-v3", 128_000],
  ["deepseek-chat", 128_000],
  ["deepseek-reasoner", 128_000],
  ["deepseek-coder", 128_000],
  ["deepseek", 64_000],
  ["qwen-long", 1_000_000],
  ["qwen3", 128_000],
  ["qwen-3", 128_000],
  ["qwen2.5", 128_000],
  ["qwen-2.5", 128_000],
  ["qwen-plus", 128_000],
  ["qwen-turbo", 128_000],
  ["qwen-max", 32_000],
  ["qwen2", 32_000],
  ["qwen-2", 32_000],
  ["qwen", 32_000],
  ["qwq", 32_000],
  ["grok-4", 256_000],
  ["grok-3", 128_000],
  ["grok-2", 128_000],
  ["kimi-k2", 128_000],
  ["moonshot-v1-128k", 128_000],
  ["moonshot-v1-32k", 32_000],
  ["moonshot-v1-8k", 8_192],
  ["glm-5", 128_000],
  ["glm-4", 128_000],
  ["minimax", 128_000],
  ["llama-4", 128_000],
  ["llama-3.3", 128_000],
  ["llama-3.2", 128_000],
  ["llama-3.1", 128_000],
  ["meta-llama-3.1", 128_000],
  ["mistral-large", 128_000],
  ["codestral", 128_000],
  ["devstral", 128_000],
];

const CONTEXT_SUFFIX_PATTERN = /(?:\[(1m|200k)\]|:(1m|200k))$/i;

function validPositiveTokens(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : undefined;
}

function parseModelCandidates(model: string): {
  readonly candidates: ReadonlyArray<string>;
  readonly contextOption: "1m" | "200k" | undefined;
} {
  const lowered = model.trim().toLowerCase();
  const suffixMatch = CONTEXT_SUFFIX_PATTERN.exec(lowered);
  const rawOption = (suffixMatch?.[1] ?? suffixMatch?.[2])?.toLowerCase();
  const contextOption = rawOption === "1m" || rawOption === "200k" ? rawOption : undefined;
  const base = suffixMatch ? lowered.slice(0, suffixMatch.index) : lowered;
  const candidates: string[] = [];
  if (lowered.length > 0) candidates.push(lowered);
  if (base.length > 0 && base !== lowered) candidates.push(base);
  const slashIndex = base.lastIndexOf("/");
  if (slashIndex >= 0 && slashIndex < base.length - 1) {
    const bare = base.slice(slashIndex + 1);
    if (!candidates.includes(bare)) candidates.push(bare);
  }
  return { candidates, contextOption };
}

function matchesPrefix(candidate: string, prefix: string): boolean {
  if (candidate === prefix) return true;
  if (!candidate.startsWith(prefix)) return false;
  const boundary = candidate[prefix.length];
  return (
    boundary === "-" || boundary === "." || boundary === "_" || boundary === ":" || boundary === "["
  );
}

function resolveFromManifestAdapter(
  adapter: ManifestClaudeAdapterWindow | undefined,
  profile: ManifestProfileEntry | undefined,
  contextOption: "1m" | "200k" | undefined,
): number | undefined {
  const effective = adapter ?? profile?.adapter?.claudeCode;
  if (!effective) return undefined;
  if (contextOption && effective.contextWindowTokens) {
    const requested = validPositiveTokens(effective.contextWindowTokens[contextOption]);
    if (requested !== undefined) return requested;
  }
  const fixed = validPositiveTokens(effective.fixedContextWindowTokens);
  if (fixed !== undefined) return fixed;
  if (effective.contextWindowTokens) {
    const descriptor = profile?.capabilities?.optionDescriptors?.find(
      (item) => item.id === "contextWindow",
    );
    const defaultOptionId =
      descriptor?.options?.find((opt) => opt.isDefault)?.id ?? descriptor?.options?.[0]?.id;
    if (defaultOptionId) {
      const selected = validPositiveTokens(effective.contextWindowTokens[defaultOptionId]);
      if (selected !== undefined) return selected;
    }
    for (const value of Object.values(effective.contextWindowTokens)) {
      const parsed = validPositiveTokens(value);
      if (parsed !== undefined) return parsed;
    }
  }
  return undefined;
}

function lookupCatalog(
  catalog: SilanModelWindowCatalog | Readonly<Record<string, number>> | undefined,
  candidates: ReadonlyArray<string>,
  contextOption: "1m" | "200k" | undefined,
): number | undefined {
  if (!catalog) return undefined;
  const structured =
    "providers" in catalog || "models" in catalog
      ? (catalog as SilanModelWindowCatalog)
      : undefined;
  const flatModels = structured ? structured.models : (catalog as Readonly<Record<string, number>>);
  if (flatModels) {
    const loweredEntries = new Map<string, number>();
    for (const [key, value] of Object.entries(flatModels)) {
      const parsed = validPositiveTokens(value);
      if (parsed !== undefined) loweredEntries.set(key.trim().toLowerCase(), parsed);
    }
    for (const candidate of candidates) {
      const hit = loweredEntries.get(candidate);
      if (hit !== undefined) return hit;
    }
  }
  if (structured?.providers) {
    const candidateSet = new Set(candidates);
    for (const provider of Object.values(structured.providers)) {
      for (const entry of provider.models ?? []) {
        const names = [entry.slug, ...(entry.aliases ?? [])].map((name) =>
          name.trim().toLowerCase(),
        );
        if (!names.some((name) => candidateSet.has(name))) continue;
        const direct = validPositiveTokens(entry.contextWindowTokens);
        if (direct !== undefined) return direct;
        const profile = entry.profile ? provider.profiles?.[entry.profile] : undefined;
        const fromAdapter = resolveFromManifestAdapter(
          entry.adapter?.claudeCode,
          profile,
          contextOption,
        );
        if (fromAdapter !== undefined) return fromAdapter;
      }
    }
  }
  return undefined;
}

export function resolveSilanModelWindow(
  model: string,
  settings?: SilanModelWindowSettings,
  catalog?: SilanModelWindowCatalog | Readonly<Record<string, number>>,
): SilanResolvedModelWindow {
  const trimmedModel = model.trim();
  const officialCatalogMatch = lookupSilanModelCatalog(trimmedModel);
  const explicitMaxOutput = validPositiveTokens(settings?.maxOutputTokens);
  const maxOutputTokens = explicitMaxOutput ?? officialCatalogMatch?.entry.maxOutputTokens;
  const maxOutputProp = maxOutputTokens === undefined ? {} : { maxOutputTokens };
  const isDefaultModel =
    settings?.defaultModel === undefined || settings.defaultModel.trim() === trimmedModel;

  const perModelWindows = settings?.modelContextWindows;
  if (perModelWindows && Object.hasOwn(perModelWindows, trimmedModel)) {
    const explicitPerModel = validPositiveTokens(perModelWindows[trimmedModel]);
    if (explicitPerModel !== undefined) {
      return {
        contextWindowTokens: explicitPerModel,
        ...maxOutputProp,
        source: "explicit",
      };
    }
  }
  if (isDefaultModel) {
    const explicitDefault = validPositiveTokens(settings?.contextWindowTokens);
    if (explicitDefault !== undefined) {
      return {
        contextWindowTokens: explicitDefault,
        ...maxOutputProp,
        source: "explicit",
      };
    }
  }

  const { candidates, contextOption } = parseModelCandidates(trimmedModel);
  const catalogHit = lookupCatalog(catalog, candidates, contextOption);
  if (catalogHit !== undefined) {
    return {
      contextWindowTokens: catalogHit,
      ...maxOutputProp,
      source: "catalog",
    };
  }

  if (officialCatalogMatch !== undefined) {
    return {
      contextWindowTokens: officialCatalogMatch.contextWindowTokens,
      ...maxOutputProp,
      source: "catalog",
    };
  }

  for (const candidate of candidates) {
    if (Object.hasOwn(BUILTIN_CATALOG_WINDOWS, candidate)) {
      if (contextOption && BUILTIN_CLAUDE_EXPANDABLE_SLUGS.has(candidate)) {
        return {
          contextWindowTokens: contextOption === "1m" ? 1_000_000 : 200_000,
          ...maxOutputProp,
          source: "catalog",
        };
      }
      const tokens = BUILTIN_CATALOG_WINDOWS[candidate];
      if (tokens !== undefined) {
        return {
          contextWindowTokens: tokens,
          ...maxOutputProp,
          source: "catalog",
        };
      }
    }
  }

  for (const candidate of candidates) {
    if (contextOption === "1m" && candidate.startsWith("claude-")) {
      return {
        contextWindowTokens: 1_000_000,
        ...maxOutputProp,
        source: "prefix",
      };
    }
    for (const [prefix, tokens] of MODEL_PREFIX_WINDOWS) {
      if (matchesPrefix(candidate, prefix)) {
        return {
          contextWindowTokens: tokens,
          ...maxOutputProp,
          source: "prefix",
        };
      }
    }
  }

  return {
    contextWindowTokens: SILAN_DEFAULT_WINDOW,
    ...maxOutputProp,
    source: "default",
  };
}

export interface SilanModelBinding {
  readonly selection: SilanModelSelection;
  readonly reasoningEffort?: SilanReasoningEffort;
  readonly contextWindowTokens?: number;
  readonly maxOutputTokens?: number;
  readonly modelContextWindows?: Readonly<Record<string, number>>;
  readonly resolveContextWindow?: (model: string) => SilanResolvedModelWindow;
  readonly firstOutputTimeoutMs?: number;
  readonly stream: (
    request: SilanModelRequest,
    signal?: AbortSignal,
  ) => Stream.Stream<SilanModelStreamEvent, SilanModelError>;
}

export class SilanModelDriver extends Context.Service<
  SilanModelDriver,
  {
    readonly binding: Effect.Effect<SilanModelBinding, SilanModelError>;
    readonly bindConnection?: (
      instanceId: ProviderInstanceId,
    ) => Effect.Effect<SilanModelBinding, SilanModelError>;
  }
>()("t3/silan/model/SilanModelDriver") {}

const withCatalogCostUsd =
  (requestedModel: string) =>
  <E, R>(
    stream: Stream.Stream<SilanModelStreamEvent, E, R>,
  ): Stream.Stream<SilanModelStreamEvent, E, R> =>
    Stream.suspend(() => {
      let servedModel = requestedModel;
      return stream.pipe(
        Stream.map((event) => {
          if (event.type === "responseStarted") {
            servedModel = event.model;
            return event;
          }
          if (
            event.type !== "completed" ||
            event.usage === undefined ||
            event.usage.costUsd !== undefined
          ) {
            return event;
          }
          const costUsd =
            estimateSilanModelCostUsd(requestedModel, event.usage) ??
            estimateSilanModelCostUsd(servedModel, event.usage);
          return costUsd === undefined ? event : { ...event, usage: { ...event.usage, costUsd } };
        }),
      );
    });

const silanInstanceId = ProviderInstanceId.make("silan-model");

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const secrets = yield* SecretResolver.SecretResolver;
  const http = yield* HttpClient.HttpClient;

  const binding = Effect.fn("SilanModelDriver.bind")(function* (instanceId?: ProviderInstanceId) {
    const unconfigured = new SilanModelError({ reason: "unconfigured" });
    const explicit = settings.getSettingsWithoutTextGenerationFallback;
    if (!explicit) return yield* unconfigured;
    const current = yield* explicit.pipe(Effect.mapError(() => unconfigured));
    const configured =
      instanceId === undefined || instanceId === silanInstanceId ? current.silanModel : undefined;
    const legacySelection = current.textGenerationModelSelection;
    const generator =
      configured ?? textGeneratorForSelection(current, instanceId ?? legacySelection.instanceId);
    if (
      !generator ||
      ("kind" in generator &&
        ((generator.kind !== "openaiCompatible" && generator.kind !== "anthropic") ||
          !generator.enabled))
    ) {
      return yield* unconfigured;
    }
    const apiKey = yield* SettingsSecretValue.requireSettingsSecret(secrets, generator.apiKey).pipe(
      Effect.mapError(() => unconfigured),
    );
    if (apiKey === SettingsSecrets.SECRET_REDACTED) return yield* unconfigured;

    const selection = configured
      ? { instanceId: silanInstanceId, model: configured.model }
      : { instanceId: instanceId ?? legacySelection.instanceId, model: legacySelection.model };
    const windows = "modelContextWindows" in generator ? generator.modelContextWindows : undefined;
    const windowSettings: SilanModelWindowSettings = {
      defaultModel: selection.model,
      contextWindowTokens: configured?.contextWindowTokens,
      maxOutputTokens: configured?.maxOutputTokens,
      modelContextWindows: windows,
    };
    const resolvedWindow = resolveSilanModelWindow(selection.model, windowSettings);
    const contextWindowTokens = resolvedWindow.contextWindowTokens;
    const maxOutputTokens = resolvedWindow.maxOutputTokens;
    const resolveContextWindow = (effectiveModel: string) =>
      resolveSilanModelWindow(effectiveModel, windowSettings);
    const firstOutputTimeoutMs =
      (configured?.firstOutputTimeoutSeconds ?? SILAN_FIRST_OUTPUT_TIMEOUT_MS / 1000) * 1000;
    const useAnthropic = configured
      ? shouldUseAnthropicProtocol(configured.protocol, generator.baseUrl)
      : ("kind" in generator && generator.kind === "anthropic") ||
        isOfficialAnthropicBaseUrl(generator.baseUrl);
    const stream: SilanModelBinding["stream"] = (request, signal) => {
      const effectiveModel = request.selection.model || selection.model;
      const input: SilanModelRequest = {
        ...request,
        ...(request.tools
          ? { tools: request.tools.map((tool) => ({ ...tool, name: wireTool(tool.name) })) }
          : {}),
        messages: request.messages.map((message) =>
          message.role === "assistant" && message.toolCalls
            ? {
                ...message,
                toolCalls: message.toolCalls.map((call) => ({
                  ...call,
                  toolName: wireTool(call.toolName),
                })),
              }
            : message,
        ),
        selection: {
          instanceId: selection.instanceId,
          model: effectiveModel,
        },
      };
      const connection = {
        baseUrl: generator.baseUrl,
        apiKey,
        reasoningEffort: configured?.reasoningEffort,
        firstOutputTimeoutMs,
      };
      const proxySettings = {
        networkProxyUrl: current.networkProxyUrl,
        networkNoProxy: current.networkNoProxy,
      };
      const acquire = Effect.gen(function* () {
        const baseFetch = yield* FetchHttpClient.Fetch;
        const proxiedFetch = createProxyAwareFetch(baseFetch, proxySettings);
        return yield* (
          useAnthropic
            ? AnthropicMessagesDriver.connect(connection, input, signal)
            : configured?.protocol === "responses"
              ? OpenAIResponsesDriver.connect(connection, input, signal)
              : OpenAICompatibleDriver.connect(connection, input, signal)
        ).pipe(
          Effect.map(Stream.map(restoreTool)),
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.provideService(FetchHttpClient.Fetch, proxiedFetch),
        );
      });
      if (signal === undefined) {
        return Stream.unwrap(acquire).pipe(withCatalogCostUsd(effectiveModel));
      }

      const aborted = new SilanModelError({ reason: "aborted" });
      const awaitAbort = Effect.callback<never, SilanModelError>((resume) => {
        const onAbort = () => resume(Effect.fail(aborted));
        if (signal.aborted) return onAbort();
        signal.addEventListener("abort", onAbort, { once: true });
        return Effect.sync(() => signal.removeEventListener("abort", onAbort));
      });
      return Stream.unwrap(
        Effect.suspend(() =>
          signal.aborted
            ? Effect.fail(aborted)
            : Effect.raceFirst(acquire, awaitAbort).pipe(
                Effect.map(Stream.interruptWhen(awaitAbort)),
              ),
        ),
      ).pipe(
        Stream.mapError((error) => (signal.aborted ? aborted : error)),
        Stream.mapEffect((event) =>
          signal.aborted ? Effect.fail(aborted) : Effect.succeed(event),
        ),
        withCatalogCostUsd(effectiveModel),
      );
    };
    return {
      selection,
      ...(configured?.reasoningEffort === undefined
        ? {}
        : { reasoningEffort: configured.reasoningEffort }),
      contextWindowTokens,
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
      ...(windows === undefined ? {} : { modelContextWindows: windows }),
      resolveContextWindow,
      firstOutputTimeoutMs,
      stream,
    } satisfies SilanModelBinding;
  });

  return SilanModelDriver.of({ binding: binding(), bindConnection: binding });
});

export const layer = Layer.effect(SilanModelDriver, make).pipe(
  Layer.provide([SecretResolverLayer.layer, FetchHttpClient.layer]),
);
