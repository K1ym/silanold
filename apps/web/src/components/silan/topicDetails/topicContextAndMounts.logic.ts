import type { SilanSpaceMountId } from "@t3tools/contracts/silan/domain";
import type { SilanSpaceMount } from "@t3tools/contracts/silan/spaces";

const CONTEXT_COMPRESSION_THRESHOLD_PERCENT = 75;

export interface TopicMountSelectorOption {
  readonly mountId: SilanSpaceMountId;
  readonly title: string;
  readonly workspaceRoot: string | null;
  readonly isDefault: boolean;
  readonly isSelected: boolean;
  readonly missing: boolean;
}

export interface TopicContextWindowBreakdown {
  readonly contextWindowLimit: number;
  readonly totalUsedTokens: number;
  readonly remainingTokens: number;
  readonly usagePercent: number;
  readonly compressionThresholdPercent: number;
  readonly compressionThresholdTokens: number;
  readonly isAboveCompressionThreshold: boolean;
  readonly systemAndMemoryTokens: number;
  readonly ledgerAnchorTokens: number;
  readonly historyAndPatchesTokens: number;
  readonly systemWidthPercent: number;
  readonly anchorWidthPercent: number;
  readonly historyWidthPercent: number;
}

function extractPathBasename(workspaceRoot: string): string {
  const trimmed = workspaceRoot.trim().replace(/[\\/]+$/u, "");
  if (!trimmed) return workspaceRoot;
  const parts = trimmed.split(/[\\/]/u);
  return parts[parts.length - 1] || trimmed;
}

export function buildTopicMountSelectorOptions(
  mounts: ReadonlyArray<SilanSpaceMount> | undefined,
  activeMountId: SilanSpaceMountId | null | undefined,
): ReadonlyArray<TopicMountSelectorOption> {
  if (!mounts || mounts.length <= 1) return [];
  const fallbackSelectedId =
    activeMountId && mounts.some((mount) => mount.id === activeMountId)
      ? activeMountId
      : (mounts.find((mount) => mount.isDefault)?.id ?? mounts[0]!.id);

  return mounts.map((mount) => {
    const title =
      mount.label?.trim() ||
      mount.repoTitle?.trim() ||
      extractPathBasename(mount.workspaceRoot ?? "") ||
      String(mount.id);
    return {
      mountId: mount.id,
      title,
      workspaceRoot: mount.workspaceRoot,
      isDefault: mount.isDefault,
      isSelected: mount.id === fallbackSelectedId,
      missing: mount.missing,
    };
  });
}

export function inferModelContextWindowTokens(
  configuredContextWindow: number | null | undefined,
  modelId: string | null | undefined,
): number {
  if (
    typeof configuredContextWindow === "number" &&
    Number.isFinite(configuredContextWindow) &&
    configuredContextWindow >= 4_096
  ) {
    return Math.round(configuredContextWindow);
  }
  const lower = (modelId ?? "").trim().toLowerCase();
  if (/gemini-[234]|1m/.test(lower)) return 1_000_000;
  if (/gpt-6|gpt-5|claude-opus-5|claude-sonnet-5|400k/.test(lower)) return 400_000;
  if (/claude|o3|o4|200k/.test(lower)) return 200_000;
  return 128_000;
}

function estimateTextTokenCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.max(1, Math.ceil(trimmed.length / 3.2));
}

export function formatContextTokenCount(tokens: number): string {
  const safe = Math.max(0, Math.round(tokens));
  if (safe >= 1_000_000) {
    const millions = safe / 1_000_000;
    return `${Number.isInteger(millions) ? millions.toFixed(0) : millions.toFixed(1)}M`;
  }
  if (safe >= 1_000) {
    const thousands = safe / 1_000;
    return `${thousands >= 100 && Number.isInteger(Math.round(thousands)) ? Math.round(thousands) : thousands.toFixed(1)}k`;
  }
  return String(safe);
}

export function buildTopicContextWindowBreakdown(input: {
  readonly configuredContextWindow?: number | null | undefined;
  readonly modelId?: string | null | undefined;
  readonly observedInputTokens?: number | null | undefined;
  readonly messageTexts: ReadonlyArray<string>;
  readonly memoryTexts: ReadonlyArray<string>;
  readonly ledgerTexts: ReadonlyArray<string>;
  readonly hasBoundSpace: boolean;
}): TopicContextWindowBreakdown {
  const limit = inferModelContextWindowTokens(input.configuredContextWindow, input.modelId);

  const rawMemoryTokens = input.memoryTexts.reduce(
    (sum, item) => sum + estimateTextTokenCount(item),
    0,
  );
  const systemBaseTokens = 1_600;
  const systemAndMemoryTokens = Math.min(
    Math.round(limit * 0.25),
    systemBaseTokens + rawMemoryTokens,
  );

  const rawLedgerTokens = input.ledgerTexts.reduce(
    (sum, item) => sum + estimateTextTokenCount(item),
    0,
  );
  const ledgerBaseTokens = input.hasBoundSpace || rawLedgerTokens > 0 ? 640 : 240;
  const ledgerAnchorTokens = Math.min(Math.round(limit * 0.2), ledgerBaseTokens + rawLedgerTokens);

  const estimatedHistoryTokens = input.messageTexts.reduce(
    (sum, item) => sum + estimateTextTokenCount(item),
    0,
  );
  const observed =
    typeof input.observedInputTokens === "number" &&
    Number.isFinite(input.observedInputTokens) &&
    input.observedInputTokens > 0
      ? Math.round(input.observedInputTokens)
      : null;

  const unclampedHistory =
    observed !== null
      ? Math.max(
          estimatedHistoryTokens,
          Math.max(0, observed - systemAndMemoryTokens - ledgerAnchorTokens),
        )
      : estimatedHistoryTokens;

  const maxAvailableForHistory = Math.max(0, limit - systemAndMemoryTokens - ledgerAnchorTokens);
  const historyAndPatchesTokens = Math.min(maxAvailableForHistory, unclampedHistory);

  const totalUsedTokens = Math.min(
    limit,
    systemAndMemoryTokens + ledgerAnchorTokens + historyAndPatchesTokens,
  );
  const remainingTokens = Math.max(0, limit - totalUsedTokens);
  const usagePercent = Number(((totalUsedTokens / limit) * 100).toFixed(1));
  const compressionThresholdTokens = Math.round(
    limit * (CONTEXT_COMPRESSION_THRESHOLD_PERCENT / 100),
  );

  const toPct = (value: number) => Number(((value / limit) * 100).toFixed(2));

  return {
    contextWindowLimit: limit,
    totalUsedTokens,
    remainingTokens,
    usagePercent,
    compressionThresholdPercent: CONTEXT_COMPRESSION_THRESHOLD_PERCENT,
    compressionThresholdTokens,
    isAboveCompressionThreshold: usagePercent >= CONTEXT_COMPRESSION_THRESHOLD_PERCENT,
    systemAndMemoryTokens,
    ledgerAnchorTokens,
    historyAndPatchesTokens,
    systemWidthPercent: toPct(systemAndMemoryTokens),
    anchorWidthPercent: toPct(ledgerAnchorTokens),
    historyWidthPercent: toPct(historyAndPatchesTokens),
  };
}
