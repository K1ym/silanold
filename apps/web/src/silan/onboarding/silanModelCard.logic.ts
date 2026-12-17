import {
  lookupSilanModelCatalog,
  ProviderDriverKind,
  SILAN_FIRST_OUTPUT_TIMEOUT_DEFAULT_SECONDS,
  SILAN_FIRST_OUTPUT_TIMEOUT_MAX_SECONDS,
  SILAN_FIRST_OUTPUT_TIMEOUT_MIN_SECONDS,
  SilanModelSettingsWrite,
  silanRunWallClockBudgetMs,
  type ServerSettings,
  type SilanModelProtocol,
  type SilanReasoningEffort,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

export type SilanModelPresetId =
  | "openai"
  | "gemini"
  | "anthropic"
  | "openrouter"
  | "ollama"
  | "custom";

export interface SilanModelPreset {
  readonly id: SilanModelPresetId;
  readonly label: string;
  readonly translatedLabel?: boolean;
  readonly baseUrl: string;
  readonly suggestedModel: string;
  readonly driverKind: ProviderDriverKind | null;
}

export const SILAN_MODEL_PRESETS: ReadonlyArray<SilanModelPreset> = [
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    suggestedModel: "gpt-6.2-sol",
    driverKind: ProviderDriverKind.make("openai"),
  },
  {
    id: "gemini",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- upstream product name
    label: "Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    suggestedModel: "gemini-4-neon",
    driverKind: null,
  },
  {
    id: "anthropic",
    label: "Anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    suggestedModel: "claude-sonnet-4-5",
    driverKind: ProviderDriverKind.make("anthropic"),
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    suggestedModel: "openai/gpt-6.2-sol",
    driverKind: ProviderDriverKind.make("openrouter"),
  },
  {
    id: "ollama",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- upstream product name
    label: "Ollama",
    baseUrl: "http://localhost:11434/v1",
    suggestedModel: "qwen3:8b",
    driverKind: ProviderDriverKind.make("ollama"),
  },
  {
    id: "custom",
    label: msg("Custom"),
    translatedLabel: true,
    baseUrl: "",
    suggestedModel: "",
    driverKind: null,
  },
];

export const SILAN_PROTOCOL_OPTIONS: ReadonlyArray<{
  readonly value: SilanModelProtocol;
  readonly label: string;
  readonly summaryLabel: string;
}> = [
  {
    value: "chatCompletions",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- upstream protocol name
    label: "Chat Completions",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- upstream protocol name
    summaryLabel: "Chat Completions",
  },
  {
    value: "responses",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- upstream protocol name
    label: "Responses",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- upstream protocol name
    summaryLabel: "Responses",
  },
  {
    value: "anthropicMessages",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- upstream protocol name
    label: "Anthropic Messages (/v1/messages)",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- upstream protocol name
    summaryLabel: "Anthropic Messages",
  },
];

export function formatSilanProtocolLabel(protocol: SilanModelProtocol): string {
  return (
    SILAN_PROTOCOL_OPTIONS.find((option) => option.value === protocol)?.summaryLabel ??
    // oxlint-disable-next-line t3code/no-untranslated-copy -- upstream protocol name
    "Chat Completions"
  );
}

export const SILAN_SAVED_MODELS_MAX = 64;

export interface SilanModelDraft {
  readonly preset: SilanModelPresetId;
  readonly protocol: SilanModelProtocol;
  readonly baseUrl: string;
  readonly model: string;
  readonly models: ReadonlyArray<string>;
  readonly keyDraft: string;
  readonly clearKey: boolean;
  readonly contextWindow: string;
  readonly maxOutput: string;
  readonly effort: SilanReasoningEffort | "default";
  readonly firstOutputTimeoutSeconds: number;
}

export type SilanModelValidationError =
  | "invalidBaseUrl"
  | "missingModel"
  | "missingApiKey"
  | "invalidTokenLimits"
  | "invalidTimeout";

export type SilanModelDraftResolution =
  | { readonly kind: "empty" }
  | { readonly kind: "invalid"; readonly error: SilanModelValidationError }
  | { readonly kind: "valid"; readonly value: SilanModelSettingsWrite };

const decodeModelWrite = Schema.decodeUnknownOption(SilanModelSettingsWrite);

function normalizeBaseUrlForMatch(url: string): string {
  return url.trim().replace(/\/+$/, "").toLowerCase();
}

export function detectSilanModelPreset(baseUrl: string): SilanModelPresetId {
  const normalized = normalizeBaseUrlForMatch(baseUrl);
  if (normalized === "https://api.anthropic.com") return "anthropic";
  for (const preset of SILAN_MODEL_PRESETS) {
    if (preset.id === "custom") continue;
    if (normalizeBaseUrlForMatch(preset.baseUrl) === normalized) {
      return preset.id;
    }
  }
  return "custom";
}

export function requiresSilanApiKey(baseUrl: string): boolean {
  const matched = detectSilanModelPreset(baseUrl);
  return (
    matched === "openai" ||
    matched === "gemini" ||
    matched === "anthropic" ||
    matched === "openrouter"
  );
}

function normalizeSilanSavedModels(models: ReadonlyArray<string>): ReadonlyArray<string> {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of models) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= SILAN_SAVED_MODELS_MAX) break;
  }
  return result;
}

export function canReuseSavedSilanApiKey(
  savedModel: ServerSettings["silanModel"],
  draftBaseUrl: string,
  clearKey: boolean,
): boolean {
  if (savedModel === null || savedModel.apiKey === "" || clearKey) return false;
  return normalizeBaseUrlForMatch(savedModel.baseUrl) === normalizeBaseUrlForMatch(draftBaseUrl);
}

export function createInitialSilanModelDraft(saved: ServerSettings["silanModel"]): SilanModelDraft {
  const defaultPreset = SILAN_MODEL_PRESETS[0]!;
  const baseUrl = saved?.baseUrl ?? defaultPreset.baseUrl;
  const savedModels = saved?.models?.length
    ? normalizeSilanSavedModels(saved.models)
    : saved?.model
      ? [saved.model]
      : [];
  return {
    preset: saved === null ? "openai" : detectSilanModelPreset(baseUrl),
    protocol: saved?.protocol ?? "chatCompletions",
    baseUrl,
    model: saved?.model ?? defaultPreset.suggestedModel,
    models: savedModels,
    keyDraft: "",
    clearKey: false,
    contextWindow: saved?.contextWindowTokens?.toString() ?? "",
    maxOutput: saved?.maxOutputTokens?.toString() ?? "",
    effort: saved?.reasoningEffort ?? "default",
    firstOutputTimeoutSeconds:
      saved?.firstOutputTimeoutSeconds ?? SILAN_FIRST_OUTPUT_TIMEOUT_DEFAULT_SECONDS,
  };
}

export function applySilanModelPreset(
  draft: SilanModelDraft,
  presetId: SilanModelPresetId,
): SilanModelDraft {
  const preset = SILAN_MODEL_PRESETS.find((candidate) => candidate.id === presetId);
  if (!preset) return draft;
  const previousPreset = SILAN_MODEL_PRESETS.find((candidate) => candidate.id === draft.preset);
  const modelWasSuggested =
    draft.model.trim() === "" ||
    (previousPreset !== undefined &&
      previousPreset.suggestedModel !== "" &&
      draft.model.trim() === previousPreset.suggestedModel);
  const nextProtocol: SilanModelProtocol =
    presetId === "anthropic"
      ? "anthropicMessages"
      : presetId === "custom"
        ? draft.protocol
        : presetId === "openai"
          ? draft.protocol === "anthropicMessages"
            ? "chatCompletions"
            : draft.protocol
          : "chatCompletions";
  return {
    ...draft,
    preset: presetId,
    baseUrl: presetId === "custom" ? draft.baseUrl : preset.baseUrl,
    protocol: nextProtocol,
    models: [],
    ...(modelWasSuggested ? { model: preset.suggestedModel } : {}),
  };
}

function isValidHttpBaseUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function parseOptionalPositiveInt(raw: string, min: number): number | "empty" | "invalid" {
  const trimmed = raw.trim();
  if (trimmed === "") return "empty";
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < min) return "invalid";
  return parsed;
}

/**
 * Validates the model draft. In onboarding, leaving a blank unconfigured form untouched
 * resolves to `{ kind: "empty" }` so "Done" can still act as an exit door without trapping
 * users who do not have an API key yet.
 */
export function resolveSilanModelDraft(
  draft: SilanModelDraft,
  options: {
    readonly savedModel: ServerSettings["silanModel"];
    readonly allowEmptyExit: boolean;
  },
): SilanModelDraftResolution {
  const baseUrl = draft.baseUrl.trim();
  const model = draft.model.trim();
  const key = draft.keyDraft.trim();
  const matchedPresetId = detectSilanModelPreset(baseUrl);
  const matchedPreset = SILAN_MODEL_PRESETS.find((candidate) => candidate.id === matchedPresetId);

  if (options.allowEmptyExit && options.savedModel === null && key === "") {
    if (baseUrl === "" && model === "") {
      return { kind: "empty" };
    }
    if (
      matchedPreset !== undefined &&
      requiresSilanApiKey(baseUrl) &&
      (model === "" || model === matchedPreset.suggestedModel)
    ) {
      return { kind: "empty" };
    }
  }

  if (!isValidHttpBaseUrl(baseUrl)) {
    return { kind: "invalid", error: "invalidBaseUrl" };
  }
  if (model === "") {
    return { kind: "invalid", error: "missingModel" };
  }

  const hasStoredKey =
    options.savedModel !== null && options.savedModel.apiKey !== "" && !draft.clearKey;
  if (requiresSilanApiKey(baseUrl) && key === "" && !hasStoredKey) {
    return { kind: "invalid", error: "missingApiKey" };
  }

  const contextWindow = parseOptionalPositiveInt(draft.contextWindow, 4);
  const maxOutput = parseOptionalPositiveInt(draft.maxOutput, 1);
  if (contextWindow === "invalid" || maxOutput === "invalid") {
    return { kind: "invalid", error: "invalidTokenLimits" };
  }

  const timeout = draft.firstOutputTimeoutSeconds;
  if (
    !Number.isInteger(timeout) ||
    timeout < SILAN_FIRST_OUTPUT_TIMEOUT_MIN_SECONDS ||
    timeout > SILAN_FIRST_OUTPUT_TIMEOUT_MAX_SECONDS
  ) {
    return { kind: "invalid", error: "invalidTimeout" };
  }

  const normalizedModels =
    draft.models.length > 0
      ? normalizeSilanSavedModels(
          draft.models.includes(model) ? draft.models : [model, ...draft.models],
        )
      : [];
  const preservedFavorites = options.savedModel?.favoriteModels?.length
    ? normalizeSilanSavedModels(options.savedModel.favoriteModels)
    : [];

  const decoded = decodeModelWrite({
    protocol: draft.protocol,
    baseUrl,
    model,
    ...(normalizedModels.length > 1 ? { models: normalizedModels } : {}),
    ...(preservedFavorites.length > 0 ? { favoriteModels: preservedFavorites } : {}),
    ...(contextWindow === "empty" ? {} : { contextWindowTokens: contextWindow }),
    ...(maxOutput === "empty" ? {} : { maxOutputTokens: maxOutput }),
    ...(draft.effort !== "default" ? { reasoningEffort: draft.effort } : {}),
    ...(timeout === SILAN_FIRST_OUTPUT_TIMEOUT_DEFAULT_SECONDS
      ? {}
      : { firstOutputTimeoutSeconds: timeout }),
    ...(draft.clearKey ? { apiKey: null } : key ? { apiKey: key } : {}),
  });

  if (Option.isNone(decoded)) {
    return { kind: "invalid", error: "invalidBaseUrl" };
  }

  return { kind: "valid", value: decoded.value };
}

export interface SilanModelSummaryDisplay {
  readonly driverKind: ProviderDriverKind | null;
  readonly providerLabel: string;
  readonly model: string;
}

export function formatSilanModelSummary(
  draft: Pick<SilanModelDraft, "preset" | "baseUrl" | "model">,
  resolve: MessageResolver,
): SilanModelSummaryDisplay | null {
  const model = draft.model.trim();
  if (!model) return null;
  const matchedId =
    draft.preset === "custom" ? detectSilanModelPreset(draft.baseUrl) : draft.preset;
  const preset = SILAN_MODEL_PRESETS.find((candidate) => candidate.id === matchedId);
  if (preset && preset.id !== "custom") {
    return {
      driverKind: preset.driverKind,
      providerLabel: preset.label,
      model,
    };
  }
  let hostLabel = resolve(msg("Custom"));
  try {
    const host = new URL(draft.baseUrl.trim()).host;
    if (host) hostLabel = host;
  } catch {
    // Keep "Custom" when custom URL is incomplete.
  }
  return {
    driverKind: null,
    providerLabel: hostLabel,
    model,
  };
}

export function formatModelTestSeconds(durationMs: number): string {
  const seconds = Math.max(0.1, durationMs / 1_000);
  return seconds >= 10 ? String(Math.round(seconds)) : seconds.toFixed(1);
}

/** Strips any echoed secret key from error text before rendering in UI. */
export function sanitizeModelTestError(rawError: string, apiKey: string): string {
  const trimmedKey = apiKey.trim();
  const redacted = trimmedKey.length >= 4 ? rawError.replaceAll(trimmedKey, "••••") : rawError;
  return redacted.trim();
}

export function silanRunBudgetMinutes(firstOutputTimeoutSeconds: number): number {
  return Math.round(silanRunWallClockBudgetMs(firstOutputTimeoutSeconds) / 60_000);
}

export interface SilanModelCapabilities {
  readonly vision: boolean;
  readonly thinking: boolean;
}

/** Resolves capability tags from the official model catalog, falling back to heuristics for unknown IDs. */
export function inferSilanModelCapabilities(modelId: string): SilanModelCapabilities {
  const catalogMatch = lookupSilanModelCatalog(modelId);
  if (catalogMatch !== undefined) {
    return {
      vision: catalogMatch.entry.supportsVision,
      thinking: catalogMatch.entry.supportsReasoning,
    };
  }
  const normalized = modelId.trim().toLowerCase();
  const vision =
    /(gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5|gpt-6|o3|o4-mini|claude-3|claude-4|claude-5|claude-sonnet|claude-opus|claude-fable|claude-haiku-[45]|gemini-1\.5|gemini-2|gemini-3|gemini-4|qwen2\.5-vl|qwen3-vl|grok-4|llama-4|pixtral|llava|vision)/.test(
      normalized,
    ) && !/embedding|whisper|tts|moderation|audio-only/.test(normalized);
  const thinking =
    /(^|[/-])(o1|o3|o4)(-|$)|gpt-5|gpt-6|gemini-2\.5|gemini-3|gemini-4|claude-3\.7|claude-4|claude-5|claude-sonnet-[45]|claude-opus-[45]|claude-haiku-5|claude-fable|deepseek-r1|deepseek-reasoner|qwq|qwen3|grok-3-mini|grok-4|thinking|reasoner/.test(
      normalized,
    );
  return { vision, thinking };
}

/** Merges fetched models with already-selected and default models, putting selected ones first. */
export function buildSilanModelPickerList(options: {
  readonly fetchedModels: ReadonlyArray<string>;
  readonly selectedModels: ReadonlyArray<string>;
  readonly defaultModel: string;
  /** Pinned above everything else, in order (at most {@link SILAN_RECOMMENDED_MODELS_MAX}). */
  readonly recommendedModels?: ReadonlyArray<string>;
}): ReadonlyArray<string> {
  const selectedSet = new Set(
    options.selectedModels.map((id) => id.trim()).filter((id) => id.length > 0),
  );
  const defaultId = options.defaultModel.trim();
  const ordered: string[] = [];
  const seen = new Set<string>();

  const push = (id: string) => {
    const trimmed = id.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    ordered.push(trimmed);
  };

  for (const id of (options.recommendedModels ?? []).slice(0, SILAN_RECOMMENDED_MODELS_MAX)) {
    push(id);
  }
  if (defaultId && selectedSet.has(defaultId)) {
    push(defaultId);
  }
  for (const id of options.selectedModels) push(id);
  for (const id of options.fetchedModels) push(id);
  if (defaultId) push(defaultId);

  return ordered;
}

export function toggleSelectedSilanModel(
  selectedModels: ReadonlyArray<string>,
  modelId: string,
  currentDefault: string,
): { readonly selectedModels: ReadonlyArray<string>; readonly defaultModel: string } {
  const trimmed = modelId.trim();
  if (!trimmed) return { selectedModels, defaultModel: currentDefault };
  const exists = selectedModels.includes(trimmed);
  if (exists) {
    const next = selectedModels.filter((id) => id !== trimmed);
    const nextDefault = currentDefault.trim() === trimmed ? (next[0] ?? "") : currentDefault;
    return { selectedModels: next, defaultModel: nextDefault };
  }
  const next = normalizeSilanSavedModels([...selectedModels, trimmed]);
  const nextDefault = currentDefault.trim() ? currentDefault : trimmed;
  return { selectedModels: next, defaultModel: nextDefault };
}

export function selectAllSilanModels(
  candidateModels: ReadonlyArray<string>,
  currentDefault: string,
): { readonly selectedModels: ReadonlyArray<string>; readonly defaultModel: string } {
  const trimmedDefault = currentDefault.trim();
  const capped = normalizeSilanSavedModels(candidateModels);
  const next =
    trimmedDefault &&
    !capped.includes(trimmedDefault) &&
    candidateModels.some((id) => id.trim() === trimmedDefault)
      ? [trimmedDefault, ...capped.slice(0, SILAN_SAVED_MODELS_MAX - 1)]
      : capped;
  const nextDefault =
    trimmedDefault && next.includes(trimmedDefault) ? trimmedDefault : (next[0] ?? "");
  return { selectedModels: next, defaultModel: nextDefault };
}

export function setDefaultSilanModel(
  selectedModels: ReadonlyArray<string>,
  modelId: string,
): { readonly selectedModels: ReadonlyArray<string>; readonly defaultModel: string } {
  const trimmed = modelId.trim();
  if (!trimmed) return { selectedModels, defaultModel: "" };
  const next = selectedModels.includes(trimmed)
    ? normalizeSilanSavedModels(selectedModels)
    : normalizeSilanSavedModels([trimmed, ...selectedModels]);
  return { selectedModels: next, defaultModel: trimmed };
}

const NON_CHAT_MODEL_PATTERN =
  /(embedding|whisper|tts|moderation|dall-e|audio|realtime|transcribe|rerank|babbage|davinci|sora|imagen|veo)/i;

const SILAN_RECOMMENDED_MODELS_MAX = 3;

// Curated well-rounded chat models, best first. Matched against an endpoint's own list,
// so only models the endpoint actually offers are ever recommended.
const SILAN_RECOMMENDED_CHAT_MODEL_IDS: ReadonlyArray<string> = [
  "claude-sonnet-5-5",
  "gpt-6.2-sol",
  "gemini-4-neon",
  "claude-opus-5-5",
  "gpt-5.4",
  "gemini-3-pro",
  "deepseek-chat",
  "qwen3",
  "grok-4",
  "claude-haiku-5-5",
];

const bareModelId = (id: string) => id.slice(id.lastIndexOf("/") + 1).toLowerCase();

// Unlike saved selections, fetched lists are not capped: an endpoint may list 250+ models.
const uniqueTrimmedModels = (models: ReadonlyArray<string>) => [
  ...new Set(models.map((id) => id.trim()).filter((id) => id.length > 0)),
];

/**
 * Up to three chat models the endpoint really lists, to pin above a long `/models` list:
 * the preset's suggestion first, then curated picks (vendor-prefixed ids like
 * `openai/gpt-6.2-sol` match too).
 */
export function recommendSilanChatModels(
  fetchedModels: ReadonlyArray<string>,
  presetId: SilanModelPresetId,
): ReadonlyArray<string> {
  const chatModels = uniqueTrimmedModels(fetchedModels).filter(
    (id) => !NON_CHAT_MODEL_PATTERN.test(id),
  );
  const picks: string[] = [];
  const add = (id: string | undefined) => {
    if (id && !picks.includes(id) && picks.length < SILAN_RECOMMENDED_MODELS_MAX) picks.push(id);
  };
  const preset = SILAN_MODEL_PRESETS.find((candidate) => candidate.id === presetId);
  if (preset?.suggestedModel) add(chatModels.find((id) => id === preset.suggestedModel));
  for (const wanted of SILAN_RECOMMENDED_CHAT_MODEL_IDS) {
    add(
      chatModels.find((id) => id === wanted) ?? chatModels.find((id) => bareModelId(id) === wanted),
    );
  }
  return picks;
}

/**
 * Picks a default chat model after fetching `/models`: keeps an existing listed model, else the
 * top recommendation, else the only chat model. Never falls back to an arbitrary first entry of a
 * long list; returns "" so the user chooses.
 */
export function pickAutoDefaultSilanModel(
  fetchedModels: ReadonlyArray<string>,
  presetId: SilanModelPresetId,
  currentModel: string,
): string {
  const cleaned = uniqueTrimmedModels(fetchedModels);
  if (cleaned.length === 0) return currentModel.trim();
  const trimmedCurrent = currentModel.trim();
  if (trimmedCurrent && cleaned.includes(trimmedCurrent)) {
    return trimmedCurrent;
  }
  const recommended = recommendSilanChatModels(cleaned, presetId)[0];
  if (recommended) return recommended;
  const chatModels = cleaned.filter((id) => !NON_CHAT_MODEL_PATTERN.test(id));
  return chatModels.length === 1 ? chatModels[0]! : "";
}

/** Formats a base URL concisely as host + optional path (e.g. `api.openai.com/v1` or `api.anecumen.com`). */
/** Official endpoints read as their provider; a custom address is kept as quiet secondary text. */
export function resolveSilanModelEndpointDisplay(baseUrl: string): {
  readonly providerLabel: string | null;
  readonly host: string | null;
} {
  const presetId = detectSilanModelPreset(baseUrl);
  const preset = SILAN_MODEL_PRESETS.find(
    (candidate) => candidate.id === presetId && candidate.id !== "custom",
  );
  if (preset) return { providerLabel: preset.label, host: null };
  return { providerLabel: null, host: formatEndpointDisplay(baseUrl, false) || null };
}

export function formatEndpointDisplay(baseUrl: string, includePath = false): string {
  const trimmed = baseUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (!includePath) return parsed.host || trimmed;
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    return cleanPath && cleanPath !== "/" ? `${parsed.host}${cleanPath}` : parsed.host;
  } catch {
    return trimmed.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  }
}
