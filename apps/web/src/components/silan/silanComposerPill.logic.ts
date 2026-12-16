import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  isProviderSendTurnSupportedImageMimeType,
  type ChatAttachment,
  type ServerSettings,
  type SilanModelSettingsWrite,
  type SilanReasoningEffort,
} from "@t3tools/contracts";
import type { ClientSettings } from "@t3tools/contracts/settings";

import { isMacPlatform } from "../../lib/utils";

import {
  SILAN_SAVED_MODELS_MAX,
  inferSilanModelCapabilities,
  type SilanModelCapabilities,
} from "../../silan/onboarding/silanModelCard.logic";

export type SilanComposerOverrideScope = "topic" | "once";

export type SilanComposerEffortValue = "default" | SilanReasoningEffort;

export type SilanThinkingSupportKind = "none" | "binary" | "levels" | "generic";

export interface SilanModelThinkingSpec {
  readonly kind: SilanThinkingSupportKind;
  readonly levels: ReadonlyArray<SilanReasoningEffort>;
  readonly isUnrecognized: boolean;
}

export interface SilanComposerModelChoice {
  readonly id: string;
  readonly label: string;
  readonly capabilities: SilanModelCapabilities;
  readonly isDefault: boolean;
}

export interface SilanComposerOverrideState {
  readonly topicModel: string | null;
  readonly onceModel: string | null;
  readonly topicEffort: SilanComposerEffortValue;
  readonly onceEffort: SilanComposerEffortValue | null;
}

export const INITIAL_SILAN_COMPOSER_OVERRIDE_STATE: SilanComposerOverrideState = {
  topicModel: null,
  onceModel: null,
  topicEffort: "default",
  onceEffort: null,
};

/** Matches server-side W-20 limits in `SilanAttachments.ts`. */
export const SILAN_IMAGE_MAX_SINGLE_BYTES = 5 * 1024 * 1024;
export const SILAN_IMAGE_MAX_TOTAL_BYTES = 12 * 1024 * 1024;
export const SILAN_IMAGE_MAX_COUNT = 8;
export const SILAN_FILE_MAX_BYTES = PROVIDER_SEND_TURN_MAX_FILE_BYTES;

/** Viewport height threshold splitting 4 visible model rows (<780px) vs 5 rows (>=780px). */
const SILAN_COMPOSER_SHORT_VIEWPORT_HEIGHT = 780;
const SILAN_RECENT_MODELS_MAX = 24;
const SILAN_RECENT_MODELS_STORAGE_PREFIX = "silan:composer:recent-models:";

export type SilanComposerAttachmentKind = "image" | "document";

export type SilanComposerAttachmentStatus = "ready" | "uploading" | "failed" | "oversize";

export type SilanComposerAttachmentErrorReason =
  | "uploadFailed"
  | "totalImageLimit"
  | "imageCountLimit"
  | "unsupportedImageType"
  | "offline";

export interface SilanComposerAttachmentItem {
  readonly id: string;
  readonly kind: SilanComposerAttachmentKind;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly extension: string;
  readonly status: SilanComposerAttachmentStatus;
  readonly progressPercent?: number;
  readonly previewUrl?: string;
  readonly maxBytes?: number;
  readonly errorReason?: SilanComposerAttachmentErrorReason;
  readonly attachmentId?: string;
  readonly chatAttachment?: ChatAttachment;
  readonly materialIndex?: number;
  readonly file?: File;
}

/**
 * Reports whether the composer should expand from the 54px single-line pill into its 2-tier card
 * (multiline text, attachments, mentions, pending banner, or header/footer notices).
 */
export function isSilanComposerExpanded(input: {
  readonly text: string;
  readonly hasAttachments: boolean;
  readonly hasMentions?: boolean;
  readonly hasPending?: boolean;
  readonly hasHeaderContent?: boolean;
  readonly hasFooterNotice?: boolean;
}): boolean {
  return (
    input.text.includes("\n") ||
    input.hasAttachments ||
    Boolean(input.hasMentions) ||
    Boolean(input.hasPending) ||
    Boolean(input.hasHeaderContent) ||
    Boolean(input.hasFooterNotice)
  );
}

const MODEL_BRAND_TOKENS: Readonly<Record<string, string>> = {
  gpt: "GPT",
  deepseek: "DeepSeek",
  openai: "OpenAI",
  chatgpt: "ChatGPT",
  glm: "GLM",
  qwq: "QwQ",
  vl: "VL",
  ai: "AI",
  xl: "XL",
  it: "IT",
  hd: "HD",
  fp8: "FP8",
  bf16: "BF16",
};

const HYPHENATED_BRAND_PREFIXES = new Set(["GPT", "GLM"]);

function formatModelSlugToken(token: string): string {
  const mapped = MODEL_BRAND_TOKENS[token];
  if (mapped !== undefined) return mapped;
  if (/^o\d+$/.test(token) || /^\d+o$/.test(token) || /^\d+(?:\.\d+)*$/.test(token)) {
    return token;
  }
  if (/^\d+(?:\.\d+)?[bmk]$/.test(token)) {
    return `${token.slice(0, -1)}${token.slice(-1).toUpperCase()}`;
  }
  if (/^[rvkz]\d+(?:\.\d+)?$/.test(token)) {
    return `${token.slice(0, 1).toUpperCase()}${token.slice(1)}`;
  }
  return `${token.slice(0, 1).toUpperCase()}${token.slice(1)}`;
}

/** Humanizes raw hyphen/slash model slugs while leaving already-formatted labels untouched. */
export function formatSilanModelDisplayLabel(idOrLabel: string): string {
  const trimmed = idOrLabel.trim();
  if (!trimmed) return "";
  if (/\s/.test(trimmed)) return trimmed;

  const slashIndex = trimmed.lastIndexOf("/");
  const base =
    slashIndex >= 0 && slashIndex < trimmed.length - 1 ? trimmed.slice(slashIndex + 1) : trimmed;
  if (/[A-Z]/.test(base)) return base;

  const withoutDate = base.replace(/[-_](?:(?:19|20)\d{6}|(?:19|20)\d{2}-\d{2}-\d{2})$/, "");
  const rawTokens = (withoutDate || base).split(/[-_:]+/).filter((token) => token.length > 0);
  if (rawTokens.length === 0) return base;

  const mergedTokens: string[] = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    const current = rawTokens[i]!;
    const next = rawTokens[i + 1];
    if (
      next !== undefined &&
      ((/^(?:0|[1-9]\d?)$/.test(current) && /^(?:0|[1-9]\d?)$/.test(next)) ||
        (/^v\d$/.test(current) && /^\d$/.test(next)))
    ) {
      mergedTokens.push(`${current}.${next}`);
      i += 1;
    } else {
      mergedTokens.push(current);
    }
  }

  const formatted = mergedTokens.map(formatModelSlugToken);
  let output = "";
  for (let i = 0; i < formatted.length; i += 1) {
    const part = formatted[i]!;
    if (i === 0) {
      output = part;
      continue;
    }
    const prev = formatted[i - 1]!;
    const joiner = HYPHENATED_BRAND_PREFIXES.has(prev) && /^\d/.test(part) ? "-" : " ";
    output += `${joiner}${part}`;
  }
  return output;
}

/** Formats raw model ids concisely for the composer pill while keeping vendor names clear. */
export function formatSilanComposerModelLabel(modelId: string, explicitLabel?: string): string {
  const trimmedId = modelId.trim();
  const trimmedLabel = explicitLabel?.trim() ?? "";
  if (trimmedLabel && trimmedLabel !== trimmedId) {
    return formatSilanModelDisplayLabel(trimmedLabel);
  }
  return formatSilanModelDisplayLabel(trimmedId);
}

/**
 * Builds the composer model menu from `silanModel.models` plus the active default `silanModel.model`.
 */
export function buildSilanComposerModelChoices(
  savedModel: ServerSettings["silanModel"],
): ReadonlyArray<SilanComposerModelChoice> {
  const defaultId = savedModel?.model.trim() ?? "";
  const seen = new Set<string>();
  const choices: SilanComposerModelChoice[] = [];

  const push = (rawId: string) => {
    const id = rawId.trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    choices.push({
      id,
      label: formatSilanComposerModelLabel(id),
      capabilities: inferSilanModelCapabilities(id),
      isDefault: id === defaultId,
    });
  };

  if (defaultId) push(defaultId);
  for (const modelId of savedModel?.models ?? []) push(modelId);
  return choices;
}

const KNOWN_NON_THINKING_MODEL_PATTERN =
  /(^|[/-])(gpt-4o|gpt-4\.1|gpt-4\.5|gpt-4-turbo|gpt-4($|[-.])|gpt-3\.5|claude-3([.-]5)?-(sonnet|haiku|opus)|claude-haiku-4|claude-2|gemini-1\.[05]|gemini-2\.0-flash(?!-thinking)|deepseek-chat|deepseek-v3(?![.-][12])|deepseek-coder|llama-[234]|mistral-(small|medium|large)|codestral|command-r|phi-[34]|qwen2(\.5)?|gemma-[23])/;

const KNOWN_BINARY_THINKING_MODEL_PATTERN =
  /(deepseek-v3[.-][12]|deepseek-r1-toggle|glm-4\.[56]|glm-z1|kimi-k2-thinking)/;

/** Classifies model thinking support; unrecognized aliases expose generic 3-tier override while staying silent on default. */
export function resolveSilanModelThinking(modelId: string): SilanModelThinkingSpec {
  const normalized = modelId.trim().toLowerCase();
  if (!normalized) {
    return { kind: "none", levels: [], isUnrecognized: false };
  }
  if (KNOWN_BINARY_THINKING_MODEL_PATTERN.test(normalized)) {
    return { kind: "binary", levels: ["none", "high"], isUnrecognized: false };
  }
  if (
    /gpt-6|gemini-4|claude-5|claude-sonnet-5|claude-opus-5|claude-haiku-5|claude-fable/.test(
      normalized,
    )
  ) {
    return {
      kind: "levels",
      levels: ["low", "medium", "high", "xhigh"],
      isUnrecognized: false,
    };
  }
  if (/gpt-5/.test(normalized)) {
    return {
      kind: "levels",
      levels: ["none", "low", "medium", "high", "xhigh"],
      isUnrecognized: false,
    };
  }
  if (/(^|[/-])(o1|o3|o4)(-|$)/.test(normalized)) {
    return { kind: "levels", levels: ["low", "medium", "high"], isUnrecognized: false };
  }
  if (/gemini-2\.5|gemini-3|claude-3\.7|claude-4|claude-sonnet-4|claude-opus-4/.test(normalized)) {
    return { kind: "levels", levels: ["none", "low", "medium", "high"], isUnrecognized: false };
  }
  if (/grok-3-mini|grok-4|deepseek-r1|deepseek-reasoner|qwq|qwen3/.test(normalized)) {
    return { kind: "levels", levels: ["low", "medium", "high"], isUnrecognized: false };
  }
  if (KNOWN_NON_THINKING_MODEL_PATTERN.test(normalized)) {
    return { kind: "none", levels: [], isUnrecognized: false };
  }
  return { kind: "generic", levels: ["low", "medium", "high"], isUnrecognized: true };
}

/** Effort levels exposed in the composer depth rail for a model. */
export function supportedSilanEffortLevels(modelId: string): ReadonlyArray<SilanReasoningEffort> {
  return resolveSilanModelThinking(modelId).levels;
}

/** Computes per-turn overrides; sends `reasoningEffort: null` on default for non-thinking or unrecognized models when global effort is set. */
export function buildSilanRunRequestOverrides(input: {
  readonly selection: ReturnType<typeof resolveEffectiveComposerSelection>;
  readonly savedModel: ServerSettings["silanModel"];
}): {
  readonly model?: string;
  readonly reasoningEffort?: SilanReasoningEffort | null;
} {
  const defaultModelId = input.savedModel?.model.trim() ?? "";
  const activeModelId = input.selection.activeModelId.trim();
  const model =
    activeModelId !== "" && activeModelId !== defaultModelId ? activeModelId : undefined;

  let reasoningEffort: SilanReasoningEffort | null | undefined;
  if (input.selection.activeEffort !== "default") {
    reasoningEffort = input.selection.activeEffort;
  } else if (input.savedModel?.reasoningEffort !== undefined) {
    const supported = input.selection.supportedEfforts;
    if (
      input.selection.thinking.isUnrecognized ||
      supported.length === 0 ||
      !supported.includes(input.savedModel.reasoningEffort)
    ) {
      reasoningEffort = null;
    }
  }

  return {
    ...(model !== undefined ? { model } : {}),
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
  };
}

export function resolveEffectiveComposerSelection(input: {
  readonly state: SilanComposerOverrideState;
  readonly savedModel: ServerSettings["silanModel"];
  readonly choices: ReadonlyArray<SilanComposerModelChoice>;
}): {
  readonly activeModelId: string;
  readonly activeModelLabel: string;
  readonly modelIsOnce: boolean;
  readonly capabilities: SilanModelCapabilities;
  readonly thinking: SilanModelThinkingSpec;
  readonly supportedEfforts: ReadonlyArray<SilanReasoningEffort>;
  readonly activeEffort: SilanComposerEffortValue;
  readonly effortIsOnce: boolean;
  readonly defaultEffort: SilanReasoningEffort | null;
} {
  const availableIds = new Set(input.choices.map((choice) => choice.id));
  const fallbackModelId = input.savedModel?.model.trim() || input.choices[0]?.id || "";
  const onceValid = input.state.onceModel !== null && availableIds.has(input.state.onceModel);
  const topicValid = input.state.topicModel !== null && availableIds.has(input.state.topicModel);

  const activeModelId = onceValid
    ? input.state.onceModel!
    : topicValid
      ? input.state.topicModel!
      : fallbackModelId;
  const matchedChoice = input.choices.find((choice) => choice.id === activeModelId);
  const capabilities = matchedChoice?.capabilities ?? inferSilanModelCapabilities(activeModelId);
  const thinking = resolveSilanModelThinking(activeModelId);
  const supportedEfforts = thinking.levels;
  const supportedSet = new Set<string>(supportedEfforts);

  const rawEffort: SilanComposerEffortValue =
    input.state.onceEffort !== null ? input.state.onceEffort : input.state.topicEffort;
  const activeEffort: SilanComposerEffortValue =
    rawEffort === "default" || supportedSet.has(rawEffort) ? rawEffort : "default";

  return {
    activeModelId,
    activeModelLabel: matchedChoice?.label ?? formatSilanComposerModelLabel(activeModelId),
    modelIsOnce: onceValid,
    capabilities,
    thinking,
    supportedEfforts,
    activeEffort,
    effortIsOnce: input.state.onceEffort !== null && activeEffort === input.state.onceEffort,
    defaultEffort: input.savedModel?.reasoningEffort ?? null,
  };
}

export function applyComposerModelSelection(
  state: SilanComposerOverrideState,
  modelId: string,
  scope: SilanComposerOverrideScope,
): SilanComposerOverrideState {
  if (scope === "once") {
    return { ...state, onceModel: modelId };
  }
  return { ...state, topicModel: modelId, onceModel: null };
}

export function applyNonVisionFallbackModelSelection(
  state: SilanComposerOverrideState,
  modelId: string,
): SilanComposerOverrideState {
  return applyComposerModelSelection(state, modelId, "once");
}

export function applyComposerEffortSelection(
  state: SilanComposerOverrideState,
  effort: SilanComposerEffortValue,
  scope: SilanComposerOverrideScope,
): SilanComposerOverrideState {
  if (scope === "once") {
    return { ...state, onceEffort: effort };
  }
  return { ...state, topicEffort: effort, onceEffort: null };
}

export function resetOnceComposerOverrides(
  state: SilanComposerOverrideState,
): SilanComposerOverrideState {
  if (state.onceModel === null && state.onceEffort === null) return state;
  return { ...state, onceModel: null, onceEffort: null };
}

export function composerVisibleModelLimit(viewportHeight: number): number {
  return viewportHeight < SILAN_COMPOSER_SHORT_VIEWPORT_HEIGHT ? 4 : 5;
}

export function resolveModelPickerActiveIndex(input: {
  readonly items: ReadonlyArray<Pick<SilanComposerModelChoice, "id">>;
  readonly activeId: string | null;
  readonly selectedModelId: string;
  readonly isSearching: boolean;
}): number {
  if (input.items.length === 0) return -1;
  if (input.activeId !== null) {
    const matched = input.items.findIndex((item) => item.id === input.activeId);
    if (matched >= 0) return matched;
  }
  if (!input.isSearching) {
    const selectedIdx = input.items.findIndex((item) => item.id === input.selectedModelId);
    if (selectedIdx >= 0) return selectedIdx;
  }
  return 0;
}

export function stepModelPickerIndex(
  currentIndex: number,
  count: number,
  key: string,
): number | null {
  if (count <= 0) return null;
  if (key === "ArrowDown") {
    return currentIndex < 0 ? 0 : (currentIndex + 1) % count;
  }
  if (key === "ArrowUp") {
    return currentIndex < 0 ? count - 1 : (currentIndex - 1 + count) % count;
  }
  return null;
}

/**
 * Orders composer model choices with favorites first, then MRU, then remaining configured order.
 * Empty query caps to `maxVisible` (4 on short viewports, 5 on tall viewports); non-empty query
 * searches across every configured model without capping.
 */
export function orderSilanComposerModels(input: {
  readonly choices: ReadonlyArray<SilanComposerModelChoice>;
  readonly favoriteIds: ReadonlyArray<string>;
  readonly recentIds: ReadonlyArray<string>;
  readonly activeModelId?: string;
  readonly query: string;
  readonly maxVisible: number;
}): {
  readonly items: ReadonlyArray<SilanComposerModelChoice>;
  readonly totalCount: number;
  readonly isSearching: boolean;
} {
  const trimmedQuery = input.query.trim().toLowerCase();
  const isSearching = trimmedQuery.length > 0;

  const favoriteRank = new Map<string, number>();
  for (const rawId of input.favoriteIds) {
    const id = rawId.trim();
    if (id && !favoriteRank.has(id)) favoriteRank.set(id, favoriteRank.size);
  }
  const recentRank = new Map<string, number>();
  for (const rawId of input.recentIds) {
    const id = rawId.trim();
    if (id && !recentRank.has(id)) recentRank.set(id, recentRank.size);
  }
  const originalIndex = new Map<string, number>();
  input.choices.forEach((choice, idx) => originalIndex.set(choice.id, idx));

  const filtered = isSearching
    ? input.choices.filter(
        (choice) =>
          choice.id.toLowerCase().includes(trimmedQuery) ||
          choice.label.toLowerCase().includes(trimmedQuery),
      )
    : [...input.choices];

  const sorted = [...filtered].sort((a, b) => {
    const aFav = favoriteRank.get(a.id);
    const bFav = favoriteRank.get(b.id);
    if (aFav !== undefined && bFav !== undefined) return aFav - bFav;
    if (aFav !== undefined) return -1;
    if (bFav !== undefined) return 1;

    const aRec = recentRank.get(a.id);
    const bRec = recentRank.get(b.id);
    if (aRec !== undefined && bRec !== undefined) return aRec - bRec;
    if (aRec !== undefined) return -1;
    if (bRec !== undefined) return 1;

    return (originalIndex.get(a.id) ?? 0) - (originalIndex.get(b.id) ?? 0);
  });

  if (isSearching || sorted.length <= input.maxVisible) {
    return { items: sorted, totalCount: sorted.length, isSearching };
  }

  const sliced = sorted.slice(0, Math.max(1, input.maxVisible));
  const activeId = input.activeModelId?.trim();
  if (activeId && !sliced.some((item) => item.id === activeId)) {
    const activeChoice = sorted.find((item) => item.id === activeId);
    if (activeChoice) {
      sliced[sliced.length - 1] = activeChoice;
    }
  }
  return { items: sliced, totalCount: sorted.length, isSearching };
}

export function toggleFavoriteSilanModel(
  currentFavorites: ReadonlyArray<string>,
  modelId: string,
): ReadonlyArray<string> {
  const trimmed = modelId.trim();
  if (!trimmed) return currentFavorites;
  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const raw of currentFavorites) {
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    cleaned.push(id);
  }
  if (seen.has(trimmed)) {
    return cleaned.filter((id) => id !== trimmed);
  }
  return [...cleaned, trimmed].slice(0, SILAN_SAVED_MODELS_MAX);
}

/**
 * Builds a `SilanModelSettingsWrite` payload updating only `favoriteModels` while omitting
 * `apiKey` so the server retains the stored secret untouched.
 */
export function buildSilanModelSettingsWriteWithFavorites(
  savedModel: ServerSettings["silanModel"],
  nextFavorites: ReadonlyArray<string>,
): SilanModelSettingsWrite | null {
  if (!savedModel) return null;
  const cleanedFavorites = nextFavorites
    .map((id) => id.trim())
    .filter((id, idx, arr) => id.length > 0 && arr.indexOf(id) === idx)
    .slice(0, SILAN_SAVED_MODELS_MAX);
  return {
    protocol: savedModel.protocol,
    baseUrl: savedModel.baseUrl,
    model: savedModel.model,
    ...(savedModel.models && savedModel.models.length > 0 ? { models: savedModel.models } : {}),
    ...(cleanedFavorites.length > 0 ? { favoriteModels: cleanedFavorites } : {}),
    ...(savedModel.contextWindowTokens !== undefined
      ? { contextWindowTokens: savedModel.contextWindowTokens }
      : {}),
    ...(savedModel.maxOutputTokens !== undefined
      ? { maxOutputTokens: savedModel.maxOutputTokens }
      : {}),
    ...(savedModel.reasoningEffort !== undefined
      ? { reasoningEffort: savedModel.reasoningEffort }
      : {}),
    ...(savedModel.firstOutputTimeoutSeconds !== undefined
      ? { firstOutputTimeoutSeconds: savedModel.firstOutputTimeoutSeconds }
      : {}),
  };
}

export function readRecentSilanModels(environmentId: string): ReadonlyArray<string> {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(
      `${SILAN_RECENT_MODELS_STORAGE_PREFIX}${environmentId}`,
    );
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .slice(0, SILAN_RECENT_MODELS_MAX);
  } catch {
    return [];
  }
}

export function recordRecentSilanModel(
  environmentId: string,
  modelId: string,
): ReadonlyArray<string> {
  const trimmed = modelId.trim();
  const prev = readRecentSilanModels(environmentId);
  if (!trimmed) return prev;
  const next = [trimmed, ...prev.filter((id) => id !== trimmed)].slice(0, SILAN_RECENT_MODELS_MAX);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(
        `${SILAN_RECENT_MODELS_STORAGE_PREFIX}${environmentId}`,
        JSON.stringify(next),
      );
    } catch {
      // Ignore storage quota or private-mode errors.
    }
  }
  return next;
}

/** Returns `-1` for `"default"`, otherwise the 0-based stop index in `levels`. */
export function resolveEffortRailIndex(
  levels: ReadonlyArray<SilanReasoningEffort>,
  activeEffort: SilanComposerEffortValue,
): number {
  if (activeEffort === "default") return -1;
  return levels.indexOf(activeEffort);
}

/** Returns `null` for `"default"`, otherwise normalized `0..1` position along the rail. */
export function resolveEffortRailRatio(
  levels: ReadonlyArray<SilanReasoningEffort>,
  activeEffort: SilanComposerEffortValue,
): number | null {
  const idx = resolveEffortRailIndex(levels, activeEffort);
  if (idx < 0 || levels.length === 0) return null;
  if (levels.length === 1) return 1;
  return idx / (levels.length - 1);
}

/** Snaps a normalized pointer ratio (`0..1`) to the nearest discrete effort stop. */
export function snapRatioToEffortLevel(
  levels: ReadonlyArray<SilanReasoningEffort>,
  ratio: number,
): SilanReasoningEffort | null {
  if (levels.length === 0) return null;
  if (levels.length === 1) return levels[0]!;
  const clamped = Math.max(0, Math.min(1, ratio));
  const idx = Math.round(clamped * (levels.length - 1));
  return levels[idx] ?? null;
}

/** Maps slider keys (`Arrow*`, `Home`, `End`, `Backspace`, `Delete`) to the next effort value. */
export function stepEffortRailByKey(
  levels: ReadonlyArray<SilanReasoningEffort>,
  activeEffort: SilanComposerEffortValue,
  key: string,
): SilanComposerEffortValue | null {
  if (levels.length === 0) return null;
  const idx = resolveEffortRailIndex(levels, activeEffort);
  if (key === "Backspace" || key === "Delete") {
    return "default";
  }
  if (key === "Home") {
    return levels[0]!;
  }
  if (key === "End") {
    return levels[levels.length - 1]!;
  }
  if (key === "ArrowLeft" || key === "ArrowDown") {
    return levels[idx <= 0 ? 0 : idx - 1]!;
  }
  if (key === "ArrowRight" || key === "ArrowUp") {
    return levels[idx < 0 ? 0 : Math.min(levels.length - 1, idx + 1)]!;
  }
  return null;
}

/**
 * Conservative pre-send vision check: returns `true` only for known text-only model families.
 * Uncertain/custom model names return `false` so the server's `visionUnsupported` recovery handles them.
 */
export function isKnownNonVisionSilanModel(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase();
  if (!normalized) return false;
  if (inferSilanModelCapabilities(normalized).vision) return false;
  return /(deepseek-(chat|r1|reasoner|coder|v3)|qwen3|qwen2\.5|qwq|o1-mini|o3-mini|gpt-3\.5|llama-3|codestral|mistral-small|command-r|phi-[34])/.test(
    normalized,
  );
}

export function findFallbackVisionModel(
  choices: ReadonlyArray<SilanComposerModelChoice>,
  currentModelId: string,
): SilanComposerModelChoice | null {
  return (
    choices.find((choice) => choice.id !== currentModelId && choice.capabilities.vision) ?? null
  );
}

const IMAGE_EXTENSION_MIME_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

export function extractFileExtensionBadge(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0 || dot >= fileName.length - 1) return "FILE";
  return fileName
    .slice(dot + 1)
    .toUpperCase()
    .slice(0, 4);
}

function resolveAttachmentMimeType(file: Pick<File, "name" | "type">): string {
  const explicit = file.type.trim().toLowerCase();
  if (explicit) return explicit;
  const ext = extractFileExtensionBadge(file.name).toLowerCase();
  return IMAGE_EXTENSION_MIME_TYPES[ext] ?? "application/octet-stream";
}

function isImageFile(file: Pick<File, "name" | "type">): boolean {
  if (file.type.startsWith("image/")) return true;
  const ext = extractFileExtensionBadge(file.name).toLowerCase();
  return ext in IMAGE_EXTENSION_MIME_TYPES;
}

export function classifySilanAttachmentFile(file: Pick<File, "name" | "type" | "size">): {
  readonly kind: SilanComposerAttachmentKind;
  readonly mimeType: string;
  readonly extension: string;
  readonly maxBytes: number;
  readonly oversize: boolean;
  readonly supportedImageMime: boolean;
} {
  const extension = extractFileExtensionBadge(file.name);
  const mimeType = resolveAttachmentMimeType(file);
  if (isImageFile(file)) {
    return {
      kind: "image",
      mimeType,
      extension,
      maxBytes: SILAN_IMAGE_MAX_SINGLE_BYTES,
      oversize: file.size > SILAN_IMAGE_MAX_SINGLE_BYTES,
      supportedImageMime: isProviderSendTurnSupportedImageMimeType(mimeType),
    };
  }
  return {
    kind: "document",
    mimeType,
    extension,
    maxBytes: SILAN_FILE_MAX_BYTES,
    oversize: file.size > SILAN_FILE_MAX_BYTES,
    supportedImageMime: true,
  };
}

export function hasBlockingComposerAttachments(
  items: ReadonlyArray<Pick<SilanComposerAttachmentItem, "status">>,
): boolean {
  return items.some(
    (item) => item.status === "uploading" || item.status === "failed" || item.status === "oversize",
  );
}

export function formatComposerFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    const mb = bytes / (1024 * 1024);
    return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    const kb = bytes / 1024;
    return `${kb >= 10 ? Math.round(kb) : kb.toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

export function shouldSubmitSilanComposerKeyDown(input: {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly isComposing: boolean;
  readonly keyCode: number;
  readonly sendShortcut: ClientSettings["sendShortcut"];
  readonly text: string;
  readonly platform?: string;
}): boolean {
  if (input.key !== "Enter" || input.isComposing || input.keyCode === 229 || input.altKey) {
    return false;
  }
  const mac = isMacPlatform(input.platform ?? "");
  const modPressed = mac ? input.metaKey && !input.ctrlKey : input.ctrlKey && !input.metaKey;
  if (input.sendShortcut === "mod-enter") {
    return modPressed && !input.shiftKey;
  }
  if (input.sendShortcut === "mod-enter-multiline") {
    if (input.text.includes("\n")) return modPressed && !input.shiftKey;
    return !input.shiftKey && (modPressed || (!input.metaKey && !input.ctrlKey));
  }
  return !input.shiftKey && !input.metaKey && !input.ctrlKey;
}
