import { CpuIcon, ServerIcon } from "lucide-react";
import { useId } from "react";

import { useRenderedAppearance } from "../../hooks/useTheme";
import { cn } from "../../lib/utils";
import { resolveModelVendor, type ModelVendorId } from "../../silan/modelVendor.logic";
import type { SilanModelPresetId } from "../../silan/onboarding/silanModelCard.logic";
import {
  AnthropicIcon,
  ClaudeAI,
  DeepSeekIcon,
  GeminiColorIcon,
  MetaIcon,
  MoonshotIcon,
  OllamaIcon,
  OpenAI,
  OpenRouterIcon,
  QwenIcon,
  XaiIcon,
  ZhipuIcon,
} from "../Icons";

export type ModelVendorIconId =
  | ModelVendorId
  | "minimax"
  | "bytedance"
  | "ollama"
  | "lmstudio"
  | "openrouter";

const VENDOR_THEME_COLORS: Readonly<
  Record<
    "deepseek" | "qwen" | "zhipu" | "meta" | "openrouter" | "lmstudio",
    readonly [light: string, dark: string]
  >
> = {
  deepseek: ["#4D6BFE", "#6D87FF"],
  qwen: ["#615CED", "#8580FF"],
  zhipu: ["#3859FF", "#6B84FF"],
  meta: ["#0081FB", "#3B9EFF"],
  openrouter: ["#6467F2", "#8183FF"],
  lmstudio: ["#5E4AE3", "#7C6CFF"],
};

const MISTRAL_BANDS = ["#FFD800", "#FFAF00", "#FF8205", "#FA500F", "#E10500"] as const;
const MINIMAX_STOPS = ["#F23F5D", "#FA5B49", "#FF8A3D"] as const;
const BYTEDANCE_BARS = ["#325AB4", "#3C8CFF", "#00C8D2", "#78E6DC"] as const;
const BADGE_GLYPH_WHITE = "#FFFFFF";

const EXTENDED_MODEL_FAMILY_PATTERNS: ReadonlyArray<readonly [ModelVendorIconId, RegExp]> = [
  ["minimax", /^(minimax|abab)(?:[-._0-9]|$)/],
  ["bytedance", /^(doubao|seed|bytedance)(?:[-._0-9]|$)/],
  ["ollama", /^ollama$/],
  ["lmstudio", /^(lmstudio|lm-studio)$/],
  ["openrouter", /^openrouter$/],
];

const EXTENDED_NAMESPACE_MAP: Readonly<Record<string, ModelVendorIconId>> = {
  minimax: "minimax",
  bytedance: "bytedance",
  "bytedance-seed": "bytedance",
  doubao: "bytedance",
  volcengine: "bytedance",
  ollama: "ollama",
  lmstudio: "lmstudio",
  "lm-studio": "lmstudio",
  "lmstudio-community": "lmstudio",
  openrouter: "openrouter",
};

/**
 * Resolves a model identifier to its official vendor or local-engine icon key.
 * Prefers the concrete model family (e.g. `openrouter/anthropic/claude-sonnet-4-6` -> `anthropic`)
 * and falls back to the engine/router namespace (`ollama/phi4` -> `ollama`, `openrouter/auto` -> `openrouter`).
 */
export function resolveModelVendorIcon(modelId: string): ModelVendorIconId | null {
  const normalized = modelId.trim().toLowerCase();
  if (!normalized) return null;

  const baseVendor = resolveModelVendor(normalized);
  if (baseVendor !== null) return baseVendor;

  const segments = normalized.split("/").filter((part) => part.length > 0);
  if (segments.length === 0) return null;

  const leaf = segments[segments.length - 1]!;
  const leafWithoutTag = leaf.split(":")[0] ?? leaf;
  for (const [vendor, pattern] of EXTENDED_MODEL_FAMILY_PATTERNS) {
    if (pattern.test(leafWithoutTag)) return vendor;
  }

  for (let i = segments.length - 2; i >= 0; i -= 1) {
    const mapped = EXTENDED_NAMESPACE_MAP[segments[i]!];
    if (mapped) return mapped;
  }

  return EXTENDED_NAMESPACE_MAP[leafWithoutTag] ?? null;
}

function MistralColorIcon({ className }: { readonly className?: string | undefined }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className={className}>
      <path
        d="M3.428 3.4h3.429v3.428H3.428V3.4Zm13.714 0h3.43v3.428h-3.43V3.4Z"
        fill={MISTRAL_BANDS[0]}
      />
      <path
        d="M3.428 6.828h6.858v3.429H3.428V6.828Zm10.286 0h6.858v3.429h-6.858V6.828Z"
        fill={MISTRAL_BANDS[1]}
      />
      <path d="M3.428 10.257h17.144v3.429H3.428v-3.429Z" fill={MISTRAL_BANDS[2]} />
      <path
        d="M3.428 13.686h3.429v3.429H3.428v-3.429Zm6.858 0h3.428v3.429h-3.428v-3.429Zm6.856 0h3.43v3.429h-3.43v-3.429Z"
        fill={MISTRAL_BANDS[3]}
      />
      <path
        d="M0 17.115h10.286v3.428H0v-3.428Zm13.714 0H24v3.428H13.714v-3.428Z"
        fill={MISTRAL_BANDS[4]}
      />
    </svg>
  );
}

function MiniMaxColorIcon({ className }: { readonly className?: string | undefined }) {
  const id = useId();
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className={className}>
      <defs>
        <linearGradient
          id={`${id}-mm`}
          x1="2"
          y1="4"
          x2="22"
          y2="20"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor={MINIMAX_STOPS[0]} />
          <stop offset="0.52" stopColor={MINIMAX_STOPS[1]} />
          <stop offset="1" stopColor={MINIMAX_STOPS[2]} />
        </linearGradient>
      </defs>
      <path
        d="M3.2 18.2V6.6a1.4 1.4 0 0 1 2.4-.98l3.7 3.8a1.4 1.4 0 0 0 2.02 0l3.7-3.8a1.4 1.4 0 0 1 2.4.98v11.6a1.3 1.3 0 0 1-2.6 0v-7.7l-2.3 2.36a3.1 3.1 0 0 1-4.44 0l-2.28-2.36v7.7a1.3 1.3 0 0 1-2.6 0Z"
        fill={`url(#${id}-mm)`}
      />
      <circle cx="20.1" cy="7.2" r="1.65" fill={MINIMAX_STOPS[2]} />
      <rect x="18.8" y="10.4" width="2.6" height="9.1" rx="1.3" fill={`url(#${id}-mm)`} />
    </svg>
  );
}

function ByteDanceColorIcon({ className }: { readonly className?: string | undefined }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className={className}>
      <path d="M3 7.2 6.4 6v12L3 16.8V7.2Z" fill={BYTEDANCE_BARS[0]} />
      <path d="M8.2 10.6 11.6 9.4v8.2l-3.4 1.2v-8.2Z" fill={BYTEDANCE_BARS[1]} />
      <path d="M13.4 7.6 16.8 6.4v10.2l-3.4 1.2V7.6Z" fill={BYTEDANCE_BARS[2]} />
      <path d="M18.6 4.4 22 3.2v15.4l-3.4 1.2V4.4Z" fill={BYTEDANCE_BARS[3]} />
    </svg>
  );
}

function LmStudioColorIcon({
  className,
  theme,
}: {
  readonly className?: string | undefined;
  readonly theme: "light" | "dark";
}) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className={className}>
      <rect
        x="2"
        y="3"
        width="20"
        height="18"
        rx="4"
        fill={VENDOR_THEME_COLORS.lmstudio[theme === "light" ? 0 : 1]}
      />
      <path
        d="M6.2 8.2v7.6h4.2v-1.7H8v-5.9H6.2Zm5.6 0v7.6h1.7v-4.6l1.7 2.8h.8l1.7-2.8v4.6h1.7V8.2h-1.8l-2 3.4-2-3.4h-1.8Z"
        fill={BADGE_GLYPH_WHITE}
      />
    </svg>
  );
}

export function ModelVendorIcon({
  modelId,
  vendor,
  className = "size-3.5",
}: {
  readonly modelId?: string | null | undefined;
  readonly vendor?: ModelVendorIconId | null | undefined;
  readonly className?: string | undefined;
}) {
  const theme = useRenderedAppearance();
  const resolved = vendor !== undefined ? vendor : modelId ? resolveModelVendorIcon(modelId) : null;
  const shared = cn("shrink-0", className);
  const colorIndex = theme === "light" ? 0 : 1;

  switch (resolved) {
    case "openai":
      return <OpenAI aria-hidden="true" className={cn(shared, "text-foreground/90")} />;
    case "anthropic":
      return <ClaudeAI aria-hidden="true" className={shared} />;
    case "gemini":
      return <GeminiColorIcon aria-hidden="true" className={shared} />;
    case "deepseek":
      return (
        <DeepSeekIcon
          aria-hidden="true"
          className={shared}
          style={{ color: VENDOR_THEME_COLORS.deepseek[colorIndex] }}
        />
      );
    case "qwen":
      return (
        <QwenIcon
          aria-hidden="true"
          className={shared}
          style={{ color: VENDOR_THEME_COLORS.qwen[colorIndex] }}
        />
      );
    case "mistral":
      return <MistralColorIcon className={shared} />;
    case "xai":
      return <XaiIcon aria-hidden="true" className={cn(shared, "text-foreground/90")} />;
    case "moonshot":
      return <MoonshotIcon aria-hidden="true" className={cn(shared, "text-foreground/90")} />;
    case "zhipu":
      return (
        <ZhipuIcon
          aria-hidden="true"
          className={shared}
          style={{ color: VENDOR_THEME_COLORS.zhipu[colorIndex] }}
        />
      );
    case "meta":
      return (
        <MetaIcon
          aria-hidden="true"
          className={shared}
          style={{ color: VENDOR_THEME_COLORS.meta[colorIndex] }}
        />
      );
    case "minimax":
      return <MiniMaxColorIcon className={shared} />;
    case "bytedance":
      return <ByteDanceColorIcon className={shared} />;
    case "ollama":
      return <OllamaIcon aria-hidden="true" className={cn(shared, "text-foreground/90")} />;
    case "lmstudio":
      return <LmStudioColorIcon className={shared} theme={theme} />;
    case "openrouter":
      return (
        <OpenRouterIcon
          aria-hidden="true"
          className={shared}
          style={{ color: VENDOR_THEME_COLORS.openrouter[colorIndex] }}
        />
      );
    case null:
      return (
        <CpuIcon
          aria-hidden="true"
          className={cn(shared, "text-muted-foreground")}
          strokeWidth={1.65}
        />
      );
  }
}

export function SilanPresetIcon({
  presetId,
  className = "size-3.5",
}: {
  readonly presetId: SilanModelPresetId;
  readonly className?: string | undefined;
}) {
  const theme = useRenderedAppearance();
  const shared = cn("shrink-0", className);
  const colorIndex = theme === "light" ? 0 : 1;

  switch (presetId) {
    case "openai":
      return <OpenAI aria-hidden="true" className={cn(shared, "text-foreground/90")} />;
    case "anthropic":
      return <AnthropicIcon aria-hidden="true" className={cn(shared, "text-[#d97757]")} />;
    case "gemini":
      return <GeminiColorIcon aria-hidden="true" className={shared} />;
    case "openrouter":
      return (
        <OpenRouterIcon
          aria-hidden="true"
          className={shared}
          style={{ color: VENDOR_THEME_COLORS.openrouter[colorIndex] }}
        />
      );
    case "ollama":
      return <OllamaIcon aria-hidden="true" className={cn(shared, "text-foreground/90")} />;
    case "custom":
      return <ServerIcon aria-hidden="true" className={shared} strokeWidth={1.65} />;
  }
}
