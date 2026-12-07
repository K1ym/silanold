import { describe, expect, it } from "vite-plus/test";

import { aggregateUnifiedSilanUsage } from "../silanUsage.logic";
import {
  USAGE_SVG_PLOT_HEIGHT,
  USAGE_SVG_Y_BASE,
  USAGE_SVG_Y_TOP,
  buildSilanUsageStackedChartModel,
  computeNiceUsageChartCeiling,
  estimateTotalCacheSavingsUsd,
  formatUsageBarTooltipSummary,
} from "./silanUsageChart.logic";

const NOW = new Date(2026, 11, 7, 15, 0, 0);

describe("silanUsageChart.logic", () => {
  it("computes 7-day stacked net spend + prefix cache savings bars and single-row role shares", () => {
    const summary = aggregateUnifiedSilanUsage({
      period: "7d",
      referenceNow: NOW,
      localCliUsage: null,
      includeLocalCli: false,
      samples: [
        {
          actorId: "silan-self",
          actorLabel: "Silan",
          actorSubtitle: "Primary conversation",
          isSilanSelf: true,
          sourceKind: "silan",
          occurredAt: new Date(2026, 11, 6, 12, 0, 0).toISOString(),
          modelCalls: 8,
          inputTokens: 120_000,
          outputTokens: 18_000,
          cachedInputTokens: 96_000,
          costUsd: 1.01,
        },
        {
          actorId: "bot:astra",
          actorLabel: "Astra",
          actorSubtitle: "Coding specialist",
          isSilanSelf: false,
          sourceKind: "bot",
          occurredAt: new Date(2026, 11, 7, 10, 0, 0).toISOString(),
          modelCalls: 14,
          inputTokens: 280_000,
          outputTokens: 42_000,
          cachedInputTokens: 218_000,
          costUsd: 2.42,
        },
        {
          actorId: "cli:codex",
          actorLabel: "Codex CLI",
          actorSubtitle: "Local CLI",
          isSilanSelf: false,
          sourceKind: "cli",
          occurredAt: new Date(2026, 11, 7, 13, 0, 0).toISOString(),
          modelCalls: 6,
          inputTokens: 90_000,
          outputTokens: 12_000,
          cachedInputTokens: 70_000,
          costUsd: 0.75,
        },
      ],
    });

    const model = buildSilanUsageStackedChartModel(summary);

    expect(model.mode).toBe("priced");
    expect(model.bars).toHaveLength(7);
    expect(model.kpis.netSpendUsd).toBeCloseTo(4.18, 2);
    expect(model.kpis.averagePerBucketUsd).toBeCloseTo(4.18 / 7, 2);
    expect(model.kpis.estimatedCacheSavingsUsd).not.toBeNull();
    expect(model.kpis.estimatedCacheSavingsUsd!).toBeGreaterThan(2);
    expect(model.kpis.totalRuns).toBe(3);

    const savedSum = model.bars.reduce((acc, bar) => acc + bar.savedValue, 0);
    expect(savedSum).toBeCloseTo(model.kpis.estimatedCacheSavingsUsd!, 4);

    const todayBar = model.bars[6]!;
    expect(todayBar.netHeight).toBeGreaterThan(0);
    expect(todayBar.savedHeight).toBeGreaterThan(0);
    expect(todayBar.netY + todayBar.netHeight).toBe(USAGE_SVG_Y_BASE);
    expect(todayBar.savedY).toBeGreaterThanOrEqual(USAGE_SVG_Y_TOP);
    expect(todayBar.netHeight + todayBar.savedHeight).toBeLessThanOrEqual(USAGE_SVG_PLOT_HEIGHT);

    expect(model.roleSegments.map((seg) => seg.id)).toEqual(["silan", "companions", "localCli"]);
    expect(model.roleSegments.map((seg) => seg.sharePercent)).toEqual([24, 58, 18]);

    const tooltip = formatUsageBarTooltipSummary({
      bar: todayBar,
      mode: model.mode,
      bucketLabel: "Sun",
      labels: {
        netSpendPrefix: "Net",
        cacheSavedPrefix: "Cache saved",
        hitPrefix: "hit",
        turnsUnit: "turns",
        tokensUnit: "tokens",
        noUsage: "No usage",
      },
    });
    expect(tooltip).toContain("Sun · Net $3.17 · Cache saved $");
    expect(tooltip).toContain("2 turns");
  });

  it("preserves honest token-only mode without fabricating $0.00 when costs are unreported", () => {
    const summary = aggregateUnifiedSilanUsage({
      period: "7d",
      referenceNow: NOW,
      localCliUsage: null,
      includeLocalCli: false,
      samples: [
        {
          actorId: "local:ollama",
          actorLabel: "Local Qwen",
          actorSubtitle: "Local model",
          isSilanSelf: false,
          sourceKind: "local",
          occurredAt: new Date(2026, 11, 7, 11, 0, 0).toISOString(),
          modelCalls: 4,
          inputTokens: 50_000,
          outputTokens: 10_000,
          cachedInputTokens: 25_000,
        },
      ],
    });

    expect(estimateTotalCacheSavingsUsd(summary)).toBeNull();
    const model = buildSilanUsageStackedChartModel(summary);
    expect(model.mode).toBe("token-only");
    expect(model.kpis.netSpendUsd).toBeNull();
    expect(model.kpis.estimatedCacheSavingsUsd).toBeNull();
    expect(model.yZeroLabel).toBe("0");
    expect(model.bars[6]!.netHeight).toBeGreaterThan(0);
    expect(model.bars[6]!.savedHeight).toBeGreaterThan(0);
  });

  it("picks clean rounded Y-axis ceilings across small and large scales", () => {
    expect(computeNiceUsageChartCeiling(0, "priced")).toBe(1);
    expect(computeNiceUsageChartCeiling(2.86, "priced")).toBe(3);
    expect(computeNiceUsageChartCeiling(11.2, "priced")).toBe(12);
    expect(computeNiceUsageChartCeiling(0, "token-only")).toBe(10_000);
  });
});
