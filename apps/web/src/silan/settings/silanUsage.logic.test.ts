import type { MergedUsage } from "@t3tools/shared/usageMerge";
import { describe, expect, it } from "vite-plus/test";

import {
  aggregateSilanSevenDayUsage,
  aggregateUnifiedSilanUsage,
  enumerateLastSevenLocalDays,
} from "./silanUsage.logic";
import {
  classifyQuotaProbeError,
  computeBarHeightPx,
  formatSilanCacheHitRate,
  formatSilanCompactTokens,
  formatSilanCostUsd,
} from "./silanUsageFormat.logic";
import {
  INITIAL_SILAN_USAGE_CHART_SELECTION,
  INITIAL_USAGE_CHART_POINTER_DRAG_STATE,
  beginUsageChartPointerDrag,
  clearUsageChartClickSuppression,
  consumeUsageChartBarClick,
  endUsageChartPointerDrag,
  isUsageChartSelectionLocked,
  moveUsageChartPointerDrag,
  reduceUsageChartSelection,
  resolveUsageChartActiveBucketIndex,
} from "./usageChart/silanUsageChartInteraction.logic";

describe("silanUsage.logic", () => {
  const referenceDate = new Date(2026, 10, 24, 15, 0, 0);
  const days = enumerateLastSevenLocalDays(referenceDate);

  it("never coerces missing costUsd or cachedInputTokens to zero", () => {
    const summary = aggregateSilanSevenDayUsage(
      [
        {
          actorId: "silan-self",
          actorLabel: "Silan",
          actorSubtitle: "gpt-5.4",
          isSilanSelf: true,
          occurredAt: new Date(2026, 10, 24, 10, 0, 0).toISOString(),
          modelCalls: 2,
          inputTokens: 12_000,
          outputTokens: 3_000,
        },
      ],
      days,
    );

    expect(summary.totalRuns).toBe(1);
    expect(summary.totalTokens).toBe(15_000);
    expect(summary.totalCostUsd).toBeNull();
    expect(summary.cacheHitRate).toBeNull();
    expect(formatSilanCostUsd(summary.totalCostUsd)).toBe("–");
    expect(formatSilanCacheHitRate(summary.cacheHitRate)).toBe("–");
    expect(formatSilanCompactTokens(summary.totalTokens)).toBe("15.0K");
  });

  it("computes cache hit rate strictly over runs that report cachedInputTokens", () => {
    const summary = aggregateSilanSevenDayUsage(
      [
        {
          actorId: "silan-self",
          actorLabel: "Silan",
          actorSubtitle: "gpt-5.4",
          isSilanSelf: true,
          occurredAt: new Date(2026, 10, 23, 11, 0, 0).toISOString(),
          modelCalls: 1,
          inputTokens: 10_000,
          outputTokens: 2_000,
          cachedInputTokens: 6_000,
          costUsd: 0.25,
        },
        {
          actorId: "bot:eng",
          actorLabel: "Engineer",
          actorSubtitle: "Codex · gpt-5.4",
          isSilanSelf: false,
          occurredAt: new Date(2026, 10, 24, 12, 0, 0).toISOString(),
          modelCalls: 1,
          inputTokens: 90_000,
          outputTokens: 10_000,
          // Unreported cachedInputTokens & costUsd — must NOT dilute the 60% cache hit rate!
        },
      ],
      days,
    );

    expect(summary.totalRuns).toBe(2);
    expect(summary.pricedRunCount).toBe(1);
    expect(summary.unpricedRunCount).toBe(1);
    expect(summary.totalCostUsd).toBeCloseTo(0.25);
    expect(summary.cacheHitRate).toBeCloseTo(0.6);
    expect(formatSilanCacheHitRate(summary.cacheHitRate)).toBe("60%");
    expect(summary.actors.map((actor) => actor.actorId)).toEqual(["silan-self", "bot:eng"]);
    expect(summary.actors[1]?.costUsd).toBeNull();
    expect(computeBarHeightPx(summary.days[5]!, summary.days)).toBe(46);
  });

  it("distinguishes empty, token-only, and priced modes and folds local CLI transcripts", () => {
    const empty = aggregateUnifiedSilanUsage({
      samples: [],
      localCliUsage: null,
      includeLocalCli: true,
      period: "7d",
      referenceNow: referenceDate,
    });
    expect(empty.mode).toBe("empty");
    expect(empty.buckets).toHaveLength(7);

    const tokenOnly = aggregateUnifiedSilanUsage({
      samples: [
        {
          actorId: "silan-self",
          actorLabel: "Silan",
          actorSubtitle: "qwen3:32b",
          isSilanSelf: true,
          sourceKind: "local",
          providerLabel: "Ollama",
          model: "qwen3:32b",
          spaceId: "space-1",
          spaceTitle: "工作台",
          occurredAt: new Date(2026, 10, 24, 10, 0, 0).toISOString(),
          modelCalls: 1,
          inputTokens: 120_000,
          outputTokens: 30_000,
        },
      ],
      localCliUsage: null,
      includeLocalCli: false,
      period: "24h",
      referenceNow: referenceDate,
    });
    expect(tokenOnly.mode).toBe("token-only");
    expect(tokenOnly.totalCostUsd).toBeNull();
    expect(tokenOnly.unpricedTokens).toBe(150_000);
    expect(tokenOnly.buckets).toHaveLength(24);
    expect(tokenOnly.byModel[0]?.modelLabel).toBe("qwen3:32b");
    expect(tokenOnly.bySpace[0]?.title).toBe("工作台");

    const cliUsage: MergedUsage = {
      costUsd: 4.5,
      uncachedInputTokens: 200_000,
      cachedInputTokens: 800_000,
      cacheCreationTokens: 0,
      outputTokens: 50_000,
      reasoningTokens: 0,
      totalTokens: 1_050_000,
      records: 4,
      sessions: 2,
      providers: [
        {
          provider: "claude",
          costUsd: 4.5,
          totalTokens: 1_050_000,
          records: 4,
          sessions: 2,
          costShare: 1,
          tokenShare: 1,
        },
      ],
      models: [
        {
          model: "claude-opus-4-6",
          provider: "claude",
          costUsd: 4.5,
          totalTokens: 1_050_000,
          tokens: {
            uncachedInputTokens: 200_000,
            cachedInputTokens: 800_000,
            cacheCreationTokens: 0,
            outputTokens: 50_000,
            reasoningTokens: 0,
          },
          records: 4,
          unpricedRecords: 0,
          unpricedTokens: 0,
          costShare: 1,
          tokenShare: 1,
        },
      ],
      daily: [
        {
          day: "2026-11-24",
          costUsd: 4.5,
          totalTokens: 1_050_000,
          byProvider: new Map(),
        },
      ],
      hourly: [],
      costQuality: {
        providerReportedShare: 1,
        modelPricedShare: 0,
        unpricedShare: 0,
        cacheSavingsUsd: 2.1,
      },
      categoryCost: { input: 1, cacheRead: 1.5, cacheWrite: 0, output: 2, unsplit: 0 },
      speedCost: { standard: 4.5, fast: 0, ultrafast: 0, premium: 0 },
      duplicateSources: [],
      contributingEnvironments: [],
      contractMismatches: [],
    };

    const priced = aggregateUnifiedSilanUsage({
      samples: [
        {
          actorId: "silan-self",
          actorLabel: "Silan",
          actorSubtitle: "claude-sonnet-4-6",
          isSilanSelf: true,
          providerLabel: "Anthropic",
          model: "claude-sonnet-4-6",
          spaceId: "space-1",
          spaceTitle: "Silan 产品",
          occurredAt: new Date(2026, 10, 24, 11, 0, 0).toISOString(),
          modelCalls: 1,
          inputTokens: 100_000,
          outputTokens: 20_000,
          cachedInputTokens: 50_000,
          costUsd: 1.5,
        },
      ],
      localCliUsage: cliUsage,
      includeLocalCli: true,
      period: "7d",
      referenceNow: referenceDate,
      providerLabelForKind: () => "Claude Code",
    });

    expect(priced.mode).toBe("priced");
    expect(priced.totalCostUsd).toBeCloseTo(6.0);
    expect(priced.tokenBreakdown.cacheSavingsUsd).toBeCloseTo(2.1);
    expect(priced.byActor.map((actor) => actor.actorId)).toEqual(["silan-self", "cli:claude"]);
    expect(priced.bySpace.map((space) => space.kind)).toEqual(["space", "local-cli"]);
  });

  it("classifies raw JSON-RPC and auth quota errors cleanly", () => {
    expect(classifyQuotaProbeError("JSON-RPC -32603 internal error")).toBe("generic");
    expect(classifyQuotaProbeError("401 Unauthorized: token expired")).toBe("auth");
    expect(classifyQuotaProbeError("fetch failed: ECONNREFUSED")).toBe("network");
  });

  it("locks usage chart selection on click, ignores hover while locked, and unlocks on re-click or outside click", () => {
    const buckets = [{ key: "2026-11-22" }, { key: "2026-11-23" }, { key: "2026-11-24" }] as const;

    let state = INITIAL_SILAN_USAGE_CHART_SELECTION;
    expect(resolveUsageChartActiveBucketIndex(buckets, state)).toBe(2);
    expect(isUsageChartSelectionLocked(buckets, state)).toBe(false);

    // Hover previews only while unlocked, and leaving restores the default latest bucket.
    state = reduceUsageChartSelection(state, { type: "hover", key: "2026-11-22" });
    expect(resolveUsageChartActiveBucketIndex(buckets, state)).toBe(0);
    expect(isUsageChartSelectionLocked(buckets, state)).toBe(false);

    state = reduceUsageChartSelection(state, { type: "leave" });
    expect(resolveUsageChartActiveBucketIndex(buckets, state)).toBe(2);

    // Clicking a day locks it; subsequent hover and pointer-leave events must not override it.
    state = reduceUsageChartSelection(state, { type: "click", key: "2026-11-23" });
    expect(resolveUsageChartActiveBucketIndex(buckets, state)).toBe(1);
    expect(isUsageChartSelectionLocked(buckets, state)).toBe(true);

    const lockedState = state;
    expect(reduceUsageChartSelection(lockedState, { type: "hover", key: "2026-11-24" })).toBe(
      lockedState,
    );
    expect(reduceUsageChartSelection(lockedState, { type: "leave" })).toBe(lockedState);
    expect(resolveUsageChartActiveBucketIndex(buckets, lockedState)).toBe(1);

    // Clicking a different day switches the lock; clicking the locked day again unlocks.
    state = reduceUsageChartSelection(state, { type: "click", key: "2026-11-22" });
    expect(resolveUsageChartActiveBucketIndex(buckets, state)).toBe(0);
    expect(isUsageChartSelectionLocked(buckets, state)).toBe(true);

    state = reduceUsageChartSelection(state, { type: "click", key: "2026-11-22" });
    expect(isUsageChartSelectionLocked(buckets, state)).toBe(false);
    expect(resolveUsageChartActiveBucketIndex(buckets, state)).toBe(2);

    // Hover previews again once unlocked.
    state = reduceUsageChartSelection(state, { type: "hover", key: "2026-11-23" });
    expect(resolveUsageChartActiveBucketIndex(buckets, state)).toBe(1);

    // Clicking outside unlocks a locked day, and scrub locks onto the target day.
    state = reduceUsageChartSelection(state, { type: "scrub", key: "2026-11-22" });
    expect(isUsageChartSelectionLocked(buckets, state)).toBe(true);
    expect(resolveUsageChartActiveBucketIndex(buckets, state)).toBe(0);

    state = reduceUsageChartSelection(state, { type: "clickOutside" });
    expect(isUsageChartSelectionLocked(buckets, state)).toBe(false);
    expect(resolveUsageChartActiveBucketIndex(buckets, state)).toBe(2);

    // Stale locked keys not present in the current buckets fall back cleanly.
    const staleLocked = reduceUsageChartSelection(INITIAL_SILAN_USAGE_CHART_SELECTION, {
      type: "click",
      key: "2026-11-01",
    });
    expect(isUsageChartSelectionLocked(buckets, staleLocked)).toBe(false);
    expect(resolveUsageChartActiveBucketIndex(buckets, staleLocked)).toBe(2);
    expect(reduceUsageChartSelection(staleLocked, { type: "reset" })).toEqual(
      INITIAL_SILAN_USAGE_CHART_SELECTION,
    );
  });

  it("suppresses only the immediate click after an in-chart drag and never strands suppression after outside release or cancel", () => {
    // Drag ending inside the chart suppresses the immediate bar click once.
    let drag = beginUsageChartPointerDrag(1, "2026-11-22");
    const moved = moveUsageChartPointerDrag(drag, { pointerId: 1, targetKey: "2026-11-23" });
    expect(moved.shouldCapture).toBe(true);
    expect(moved.scrubKey).toBe("2026-11-23");
    drag = moved.state;

    const endedInside = endUsageChartPointerDrag(drag, {
      pointerId: 1,
      eventType: "pointerup",
      endedInsideChart: true,
      onBarButton: true,
    });
    expect(endedInside.clickKey).toBeNull();
    expect(endedInside.state.activeDrag).toBeNull();
    expect(endedInside.state.suppressNextClick).toBe(true);

    const firstClick = consumeUsageChartBarClick(endedInside.state);
    expect(firstClick.suppressed).toBe(true);
    expect(firstClick.state.suppressNextClick).toBe(false);

    const nextClick = consumeUsageChartBarClick(firstClick.state);
    expect(nextClick.suppressed).toBe(false);

    // Drag ending outside the chart must not leave suppressNextClick stuck true.
    let outsideDrag = beginUsageChartPointerDrag(2, "2026-11-22");
    outsideDrag = moveUsageChartPointerDrag(outsideDrag, {
      pointerId: 2,
      targetKey: "2026-11-24",
    }).state;
    const endedOutside = endUsageChartPointerDrag(outsideDrag, {
      pointerId: 2,
      eventType: "pointerup",
      endedInsideChart: false,
      onBarButton: false,
    });
    expect(endedOutside.state).toEqual(INITIAL_USAGE_CHART_POINTER_DRAG_STATE);
    expect(consumeUsageChartBarClick(endedOutside.state).suppressed).toBe(false);

    // Cancelled drags never generate a click and must clear suppression immediately.
    let cancelledDrag = beginUsageChartPointerDrag(3, "2026-11-22");
    cancelledDrag = moveUsageChartPointerDrag(cancelledDrag, {
      pointerId: 3,
      targetKey: "2026-11-23",
    }).state;
    const cancelled = endUsageChartPointerDrag(cancelledDrag, {
      pointerId: 3,
      eventType: "pointercancel",
      endedInsideChart: true,
      onBarButton: false,
    });
    expect(cancelled.state).toEqual(INITIAL_USAGE_CHART_POINTER_DRAG_STATE);

    // Any global click/pointerdown/keydown resets leftover suppression even if no bar click ran.
    const cleared = clearUsageChartClickSuppression(endedInside.state);
    expect(cleared.suppressNextClick).toBe(false);
    expect(consumeUsageChartBarClick(cleared).suppressed).toBe(false);
  });
});
