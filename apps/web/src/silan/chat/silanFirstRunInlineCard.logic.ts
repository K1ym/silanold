import { SilanModelSettingsWrite } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  SILAN_MODEL_PRESETS,
  SILAN_SAVED_MODELS_MAX,
  type SilanModelPreset,
  type SilanModelPresetId,
} from "../onboarding/silanModelCard.logic";

export type LocalEngineLabel = "Ollama" | "LM Studio";

export interface LocalEngineEndpoint {
  readonly engineLabel: LocalEngineLabel;
  readonly baseUrl: string;
  readonly modelsUrl: string;
}

export interface DetectedLocalEngine {
  readonly engineLabel: LocalEngineLabel;
  readonly baseUrl: string;
  readonly modelId: string;
  readonly models: ReadonlyArray<string>;
}

export const LOCAL_ENGINE_PROBE_TIMEOUT_MS = 1_500;

const LOCAL_ENGINE_ENDPOINTS: ReadonlyArray<LocalEngineEndpoint> = [
  {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- upstream product name
    engineLabel: "Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    modelsUrl: "http://127.0.0.1:11434/v1/models",
  },
  {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- upstream product name
    engineLabel: "LM Studio",
    baseUrl: "http://127.0.0.1:1234/v1",
    modelsUrl: "http://127.0.0.1:1234/v1/models",
  },
];

const INLINE_FIRST_RUN_PRESET_ORDER: ReadonlyArray<SilanModelPresetId> = [
  "openai",
  "anthropic",
  "gemini",
  "openrouter",
  "ollama",
  "custom",
];

export const INLINE_FIRST_RUN_PRESETS: ReadonlyArray<SilanModelPreset> =
  INLINE_FIRST_RUN_PRESET_ORDER.map((id) =>
    SILAN_MODEL_PRESETS.find((preset) => preset.id === id),
  ).filter((preset): preset is SilanModelPreset => preset !== undefined);

const NON_CHAT_LOCAL_MODEL_PATTERN =
  /(embed|\bbge[-_/:]|nomic-embed|mxbai-embed|all-minilm|rerank|whisper|tts|moderation|dall-e|audio-only)/i;

const decodeModelWrite = Schema.decodeUnknownOption(SilanModelSettingsWrite);

export function isEmbeddingOrNonChatModelId(modelId: string): boolean {
  const trimmed = modelId.trim();
  if (!trimmed) return true;
  return NON_CHAT_LOCAL_MODEL_PATTERN.test(trimmed);
}

export function parseOpenAiCompatibleModelsPayload(payload: unknown): ReadonlyArray<string> {
  if (!payload || typeof payload !== "object" || !("data" in payload)) {
    return [];
  }
  const { data } = payload as { readonly data?: unknown };
  if (!Array.isArray(data)) return [];
  const models: string[] = [];
  const seen = new Set<string>();
  for (const item of data) {
    if (!item || typeof item !== "object" || !("id" in item)) continue;
    const rawId = (item as { readonly id?: unknown }).id;
    if (typeof rawId !== "string") continue;
    const trimmed = rawId.trim();
    if (!trimmed || seen.has(trimmed) || isEmbeddingOrNonChatModelId(trimmed)) continue;
    seen.add(trimmed);
    models.push(trimmed);
  }
  return models;
}

export function isLoopbackBrowserLocation(
  location: { readonly protocol: string; readonly hostname: string } | null | undefined,
  isElectronApp: boolean,
): boolean {
  if (isElectronApp) return true;
  if (!location) return false;
  const host = location.hostname.trim().toLowerCase();
  return (
    location.protocol === "file:" ||
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host === "::1"
  );
}

export function shouldProbeLocalEngines(input: {
  readonly modelConfigured: boolean;
  readonly isLocalEnvironment: boolean;
  readonly isLoopbackOrigin?: boolean | undefined;
}): boolean {
  if (input.modelConfigured || !input.isLocalEnvironment) return false;
  return input.isLoopbackOrigin ?? true;
}

export async function probeLocalOpenAiEngines(options?: {
  readonly fetchFn?: typeof fetch | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
  readonly endpoints?: ReadonlyArray<LocalEngineEndpoint> | undefined;
}): Promise<ReadonlyArray<DetectedLocalEngine>> {
  const fetchFn = options?.fetchFn ?? globalThis.fetch;
  if (typeof fetchFn !== "function" || options?.signal?.aborted) {
    return [];
  }

  const endpoints = options?.endpoints ?? LOCAL_ENGINE_ENDPOINTS;
  const timeoutMs = options?.timeoutMs ?? LOCAL_ENGINE_PROBE_TIMEOUT_MS;
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  options?.signal?.addEventListener("abort", onParentAbort, { once: true });
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const probed = await Promise.all(
      endpoints.map(async (endpoint): Promise<DetectedLocalEngine | null> => {
        try {
          const response = await fetchFn(endpoint.modelsUrl, {
            method: "GET",
            headers: { Accept: "application/json" },
            signal: controller.signal,
          });
          if (!response.ok) return null;
          const payload: unknown = await response.json();
          const models = parseOpenAiCompatibleModelsPayload(payload);
          const topModel = models[0];
          if (!topModel) return null;
          return {
            engineLabel: endpoint.engineLabel,
            baseUrl: endpoint.baseUrl,
            modelId: topModel,
            models,
          };
        } catch {
          return null;
        }
      }),
    );
    return probed.filter((entry): entry is DetectedLocalEngine => entry !== null);
  } finally {
    globalThis.clearTimeout(timer);
    options?.signal?.removeEventListener("abort", onParentAbort);
  }
}

export function buildLocalEngineModelWrite(
  engine: DetectedLocalEngine,
): SilanModelSettingsWrite | null {
  const cappedModels = engine.models.slice(0, SILAN_SAVED_MODELS_MAX);
  const decoded = decodeModelWrite({
    protocol: "chatCompletions",
    baseUrl: engine.baseUrl,
    model: engine.modelId,
    ...(cappedModels.length > 1 ? { models: cappedModels } : {}),
    apiKey: null,
  });
  return Option.isSome(decoded) ? decoded.value : null;
}

export function resolveFirstRunCardMode(input: {
  readonly detectedEngines: ReadonlyArray<DetectedLocalEngine>;
  readonly keyFormForcedOpen: boolean;
}): "local-engine" | "key-form" {
  return input.detectedEngines.length > 0 && !input.keyFormForcedOpen ? "local-engine" : "key-form";
}
