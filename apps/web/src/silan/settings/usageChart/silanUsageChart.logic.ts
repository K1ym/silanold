import type {
  SilanActorUsageSummary,
  SilanUnifiedUsageSummary,
  SilanUsageMode,
  SilanUsagePeriod,
  SilanUsageTimeBucket,
} from "../silanUsage.logic";
import {
  formatSilanCacheHitRate,
  formatSilanCompactTokens,
  formatSilanCostUsd,
} from "../silanUsageFormat.logic";

export const USAGE_SVG_VIEWBOX_WIDTH = 640;
export const USAGE_SVG_VIEWBOX_HEIGHT = 160;
export const USAGE_SVG_PLOT_LEFT = 54;
export const USAGE_SVG_PLOT_RIGHT = 628;
export const USAGE_SVG_Y_TOP = 18;
export const USAGE_SVG_Y_MID = 73;
export const USAGE_SVG_Y_BASE = 128;
export const USAGE_SVG_PLOT_HEIGHT = USAGE_SVG_Y_BASE - USAGE_SVG_Y_TOP;

export type SilanUsageRoleSegmentId = "silan" | "companions" | "localCli";

export interface SilanUsageChartKpiModel {
  readonly mode: SilanUsageMode;
  readonly netSpendUsd: number | null;
  readonly averagePerBucketUsd: number | null;
  readonly estimatedCacheSavingsUsd: number | null;
  readonly cacheHitRate: number | null;
  readonly totalRuns: number;
  readonly totalTokens: number;
  readonly cachedInputTokens: number;
  readonly unpricedTokens: number;
}

export interface SilanUsageStackedBarGeometry {
  readonly key: string;
  readonly dayKey: string;
  readonly kind: "hour" | "day";
  readonly hour?: number | undefined;
  readonly index: number;
  readonly centerX: number;
  readonly barX: number;
  readonly barWidth: number;
  readonly hoverBandX: number;
  readonly hoverBandWidth: number;
  readonly tooltipLeftPercent: number;
  readonly netValue: number;
  readonly savedValue: number;
  readonly totalValue: number;
  readonly netY: number;
  readonly netHeight: number;
  readonly savedY: number;
  readonly savedHeight: number;
  readonly runCount: number;
  readonly totalTokens: number;
  readonly costUsd: number | null;
  readonly cacheHitRate: number | null;
}

export interface SilanUsageRoleAllocationSegment {
  readonly id: SilanUsageRoleSegmentId;
  readonly costUsd: number | null;
  readonly totalTokens: number;
  readonly runCount: number;
  readonly sharePercent: number;
  readonly widthPercent: number;
}

export interface SilanUsageStackedChartModel {
  readonly mode: SilanUsageMode;
  readonly period: SilanUsagePeriod;
  readonly kpis: SilanUsageChartKpiModel;
  readonly ceilingValue: number;
  readonly yTopLabel: string;
  readonly yMidLabel: string;
  readonly yZeroLabel: string;
  readonly bars: ReadonlyArray<SilanUsageStackedBarGeometry>;
  readonly roleSegments: ReadonlyArray<SilanUsageRoleAllocationSegment>;
}

const NICE_MULTIPLIERS = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10] as const;

export function computeNiceUsageChartCeiling(maxValue: number, mode: SilanUsageMode): number {
  if (!Number.isFinite(maxValue) || maxValue <= 0) {
    return mode === "token-only" ? 10_000 : 1;
  }
  if (mode !== "token-only" && maxValue < 0.04) {
    return 0.04;
  }
  const exponent = Math.floor(Math.log10(maxValue));
  const magnitude = 10 ** exponent;
  const normalized = maxValue / magnitude;
  for (const multiplier of NICE_MULTIPLIERS) {
    if (multiplier >= normalized * 1.04) {
      return Number((multiplier * magnitude).toPrecision(6));
    }
  }
  return Number((10 * magnitude).toPrecision(6));
}

export function estimateTotalCacheSavingsUsd(summary: SilanUnifiedUsageSummary): number | null {
  if (summary.mode !== "priced") return null;
  if (
    summary.tokenBreakdown.cacheSavingsUsd !== null &&
    Number.isFinite(summary.tokenBreakdown.cacheSavingsUsd)
  ) {
    return Math.max(0, summary.tokenBreakdown.cacheSavingsUsd);
  }
  const totalCost = summary.totalCostUsd;
  if (totalCost === null || !Number.isFinite(totalCost) || totalCost <= 0) {
    return summary.cacheHitRate !== null ? 0 : null;
  }
  const { cachedInputTokens, uncachedInputTokens, outputTokens } = summary.tokenBreakdown;
  if (cachedInputTokens > 0) {
    const effectiveUnits = uncachedInputTokens + 0.1 * cachedInputTokens + 4 * outputTokens;
    if (effectiveUnits > 0) {
      return Math.max(0, 0.9 * cachedInputTokens * (totalCost / effectiveUnits));
    }
  }
  if (summary.cacheHitRate !== null && summary.cacheHitRate > 0) {
    const hit = Math.min(0.96, Math.max(0, summary.cacheHitRate));
    return Math.max(0, totalCost * ((0.9 * hit) / Math.max(0.08, 1 - 0.9 * hit)));
  }
  return summary.cacheHitRate !== null ? 0 : null;
}

function classifyRoleSegment(actor: SilanActorUsageSummary): SilanUsageRoleSegmentId {
  if (actor.isSilanSelf || actor.sourceKind === "silan") return "silan";
  if (actor.sourceKind === "bot") return "companions";
  return "localCli";
}

function buildUsageRoleAllocationSegments(
  summary: SilanUnifiedUsageSummary,
): ReadonlyArray<SilanUsageRoleAllocationSegment> {
  const accumulators: Record<
    SilanUsageRoleSegmentId,
    { costUsd: number; hasCost: boolean; totalTokens: number; runCount: number }
  > = {
    silan: { costUsd: 0, hasCost: false, totalTokens: 0, runCount: 0 },
    companions: { costUsd: 0, hasCost: false, totalTokens: 0, runCount: 0 },
    localCli: { costUsd: 0, hasCost: false, totalTokens: 0, runCount: 0 },
  };

  for (const actor of summary.byActor) {
    const role = classifyRoleSegment(actor);
    const bucket = accumulators[role];
    bucket.totalTokens += Math.max(0, actor.totalTokens);
    bucket.runCount += Math.max(0, actor.runCount);
    if (actor.costUsd !== null && Number.isFinite(actor.costUsd)) {
      bucket.costUsd += Math.max(0, actor.costUsd);
      bucket.hasCost = true;
    }
  }

  const usePricedBasis =
    summary.mode === "priced" && summary.totalCostUsd !== null && summary.totalCostUsd > 0;
  const ids: ReadonlyArray<SilanUsageRoleSegmentId> = ["silan", "companions", "localCli"];
  const rawValues = ids.map((id) =>
    usePricedBasis ? accumulators[id].costUsd : accumulators[id].totalTokens,
  );
  const totalBasis = rawValues.reduce((acc, value) => acc + value, 0);

  return ids
    .map((id, idx) => {
      const entry = accumulators[id];
      const value = rawValues[idx] ?? 0;
      const exactPct = totalBasis > 0 ? (value / totalBasis) * 100 : 0;
      return {
        id,
        costUsd:
          summary.mode === "priced"
            ? entry.hasCost
              ? entry.costUsd
              : entry.runCount > 0
                ? 0
                : null
            : null,
        totalTokens: entry.totalTokens,
        runCount: entry.runCount,
        sharePercent: Math.round(exactPct),
        widthPercent: Number(exactPct.toFixed(2)),
      };
    })
    .filter(
      (segment) => segment.runCount > 0 || segment.totalTokens > 0 || (segment.costUsd ?? 0) > 0,
    );
}

function formatAxisTickValue(value: number, mode: SilanUsageMode): string {
  if (mode === "token-only") {
    return value <= 0 ? "0" : formatSilanCompactTokens(Math.round(value));
  }
  if (value <= 0) return "$0.00";
  if (value < 0.1) return `$${value.toFixed(3)}`;
  return `$${value.toFixed(2)}`;
}

function resolveBarDimensions(bucketCount: number): {
  readonly barWidth: number;
  readonly slotWidth: number;
  readonly firstCenterX: number;
} {
  const plotWidth = USAGE_SVG_PLOT_RIGHT - USAGE_SVG_PLOT_LEFT;
  const safeCount = Math.max(1, bucketCount);
  const slotWidth = plotWidth / safeCount;
  const barWidth =
    safeCount <= 7
      ? 28
      : safeCount <= 14
        ? 18
        : safeCount <= 24
          ? 13
          : Math.max(8, Math.floor(slotWidth * 0.62));
  const firstCenterX = USAGE_SVG_PLOT_LEFT + slotWidth / 2;
  return { barWidth, slotWidth, firstCenterX };
}

function computeBucketValues(
  buckets: ReadonlyArray<SilanUsageTimeBucket>,
  mode: SilanUsageMode,
  totalEstimatedSavingsUsd: number | null,
): ReadonlyArray<{ readonly netValue: number; readonly savedValue: number }> {
  if (mode === "token-only") {
    return buckets.map((bucket) => {
      const total = Math.max(0, bucket.totalTokens);
      const hit = bucket.cacheHitRate !== null ? Math.min(1, Math.max(0, bucket.cacheHitRate)) : 0;
      const savedTokens = Math.round(total * hit * 0.8);
      const netTokens = Math.max(0, total - savedTokens);
      return { netValue: netTokens, savedValue: savedTokens };
    });
  }

  const netValues = buckets.map((bucket) => Math.max(0, bucket.costUsd ?? 0));
  const targetSavings = Math.max(0, totalEstimatedSavingsUsd ?? 0);
  if (targetSavings <= 0) {
    return netValues.map((netValue) => ({ netValue, savedValue: 0 }));
  }

  const rawWeights = buckets.map((bucket, index) => {
    const net = netValues[index] ?? 0;
    const hit = bucket.cacheHitRate;
    if (hit !== null && hit > 0 && net > 0) {
      const clampedHit = Math.min(0.96, Math.max(0, hit));
      return net * ((0.9 * clampedHit) / Math.max(0.08, 1 - 0.9 * clampedHit));
    }
    return 0;
  });
  const weightSum = rawWeights.reduce((acc, weight) => acc + weight, 0);
  const netSum = netValues.reduce((acc, value) => acc + value, 0);

  return buckets.map((_, index) => {
    const netValue = netValues[index] ?? 0;
    const savedValue =
      weightSum > 0
        ? targetSavings * ((rawWeights[index] ?? 0) / weightSum)
        : netSum > 0
          ? targetSavings * (netValue / netSum)
          : 0;
    return { netValue, savedValue };
  });
}

export function buildSilanUsageStackedChartModel(
  summary: SilanUnifiedUsageSummary,
): SilanUsageStackedChartModel {
  const estimatedCacheSavingsUsd = estimateTotalCacheSavingsUsd(summary);
  const bucketCount = Math.max(1, summary.buckets.length);
  const averagePerBucketUsd =
    summary.mode === "priced" && summary.totalCostUsd !== null
      ? summary.totalCostUsd / bucketCount
      : null;

  const kpis: SilanUsageChartKpiModel = {
    mode: summary.mode,
    netSpendUsd: summary.mode === "priced" ? (summary.totalCostUsd ?? 0) : null,
    averagePerBucketUsd,
    estimatedCacheSavingsUsd,
    cacheHitRate: summary.cacheHitRate,
    totalRuns: summary.totalRuns,
    totalTokens: summary.totalTokens,
    cachedInputTokens: summary.tokenBreakdown.cachedInputTokens,
    unpricedTokens: summary.unpricedTokens,
  };

  const bucketValues = computeBucketValues(summary.buckets, summary.mode, estimatedCacheSavingsUsd);
  const maxStackedTotal = bucketValues.reduce(
    (max, item) => Math.max(max, item.netValue + item.savedValue),
    0,
  );
  const ceilingValue = computeNiceUsageChartCeiling(maxStackedTotal, summary.mode);
  const { barWidth, slotWidth, firstCenterX } = resolveBarDimensions(summary.buckets.length);

  const bars: SilanUsageStackedBarGeometry[] = summary.buckets.map((bucket, index) => {
    const values = bucketValues[index] ?? { netValue: 0, savedValue: 0 };
    const totalValue = values.netValue + values.savedValue;
    const centerX = Number((firstCenterX + index * slotWidth).toFixed(2));
    const barX = Number((centerX - barWidth / 2).toFixed(2));
    const hoverBandWidth = Number(
      Math.max(barWidth + 6, Math.min(60, slotWidth * 0.92)).toFixed(2),
    );
    const hoverBandX = Number((centerX - hoverBandWidth / 2).toFixed(2));

    const rawNetH =
      values.netValue > 0
        ? Math.max(2, Math.round((values.netValue / ceilingValue) * USAGE_SVG_PLOT_HEIGHT))
        : 0;
    const netHeight = Math.min(USAGE_SVG_PLOT_HEIGHT, rawNetH);
    const netY = USAGE_SVG_Y_BASE - netHeight;

    const gapPx = netHeight > 0 && values.savedValue > 0 ? 1.5 : 0;
    const rawSavedH =
      values.savedValue > 0
        ? Math.max(2, Math.round((values.savedValue / ceilingValue) * USAGE_SVG_PLOT_HEIGHT))
        : 0;
    const availableAbove = Math.max(0, netY - gapPx - USAGE_SVG_Y_TOP);
    const savedHeight = values.savedValue > 0 ? Math.min(availableAbove, rawSavedH) : 0;
    const savedY = Number((netY - gapPx - savedHeight).toFixed(2));

    const rawPctLeft = (centerX / USAGE_SVG_VIEWBOX_WIDTH) * 100;
    const tooltipLeftPercent = Number(Math.min(78, Math.max(22, rawPctLeft)).toFixed(2));

    return {
      key: bucket.key,
      dayKey: bucket.dayKey,
      kind: bucket.kind,
      ...(bucket.hour !== undefined ? { hour: bucket.hour } : {}),
      index,
      centerX,
      barX,
      barWidth,
      hoverBandX,
      hoverBandWidth,
      tooltipLeftPercent,
      netValue: values.netValue,
      savedValue: values.savedValue,
      totalValue,
      netY,
      netHeight,
      savedY,
      savedHeight,
      runCount: bucket.runCount,
      totalTokens: bucket.totalTokens,
      costUsd: bucket.costUsd,
      cacheHitRate: bucket.cacheHitRate,
    };
  });

  return {
    mode: summary.mode,
    period: summary.period,
    kpis,
    ceilingValue,
    yTopLabel: formatAxisTickValue(ceilingValue, summary.mode),
    yMidLabel: formatAxisTickValue(ceilingValue / 2, summary.mode),
    yZeroLabel: formatAxisTickValue(0, summary.mode),
    bars,
    roleSegments: buildUsageRoleAllocationSegments(summary),
  };
}

export function formatUsageBarTooltipSummary(input: {
  readonly bar: SilanUsageStackedBarGeometry;
  readonly mode: SilanUsageMode;
  readonly bucketLabel: string;
  readonly labels: {
    readonly netSpendPrefix: string;
    readonly cacheSavedPrefix: string;
    readonly hitPrefix: string;
    readonly turnsUnit: string;
    readonly tokensUnit: string;
    readonly noUsage: string;
  };
}): string {
  const { bar, mode, bucketLabel, labels } = input;
  if (bar.runCount === 0 && bar.totalTokens === 0 && (bar.costUsd ?? 0) === 0) {
    return `${bucketLabel} · ${labels.noUsage}`;
  }
  if (mode === "token-only") {
    const hitSuffix =
      bar.cacheHitRate !== null
        ? ` (${labels.hitPrefix} ${formatSilanCacheHitRate(bar.cacheHitRate)})`
        : "";
    return `${bucketLabel} · ${formatSilanCompactTokens(bar.totalTokens)} ${labels.tokensUnit}${hitSuffix} · ${bar.runCount} ${labels.turnsUnit}`;
  }
  const netText = `${labels.netSpendPrefix} ${formatSilanCostUsd(bar.netValue)}`;
  const hitRateText =
    bar.cacheHitRate !== null
      ? ` (${labels.hitPrefix} ${formatSilanCacheHitRate(bar.cacheHitRate)})`
      : "";
  const savedText =
    bar.savedValue > 0 || bar.cacheHitRate !== null
      ? ` · ${labels.cacheSavedPrefix} ${formatSilanCostUsd(bar.savedValue)}${hitRateText}`
      : "";
  return `${bucketLabel} · ${netText}${savedText} · ${bar.runCount} ${labels.turnsUnit}`;
}
