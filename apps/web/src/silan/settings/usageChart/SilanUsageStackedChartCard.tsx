import { T, useGT, useLocale } from "gt-react";
import { InfoIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { cn } from "../../../lib/utils";
import {
  INITIAL_SILAN_USAGE_CHART_SELECTION,
  INITIAL_USAGE_CHART_POINTER_DRAG_STATE,
  beginUsageChartPointerDrag,
  clearUsageChartClickSuppression,
  consumeUsageChartBarClick,
  endUsageChartPointerDrag,
  formatSilanCacheHitRate,
  formatSilanCompactTokens,
  formatSilanCostUsd,
  isUsageChartSelectionLocked,
  moveUsageChartPointerDrag,
  reduceUsageChartSelection,
  resolveUsageChartActiveBucketIndex,
  type SilanUnifiedUsageSummary,
  type SilanUsagePeriod,
  type UsageChartPointerDragState,
} from "../silanUsage.logic";
import {
  USAGE_SVG_PLOT_LEFT,
  USAGE_SVG_PLOT_RIGHT,
  USAGE_SVG_VIEWBOX_HEIGHT,
  USAGE_SVG_VIEWBOX_WIDTH,
  USAGE_SVG_Y_BASE,
  USAGE_SVG_Y_MID,
  USAGE_SVG_Y_TOP,
  buildSilanUsageStackedChartModel,
  formatUsageBarTooltipSummary,
  type SilanUsageRoleSegmentId,
  type SilanUsageStackedBarGeometry,
} from "./silanUsageChart.logic";

function parseLocalDayKey(dayKey: string): Date {
  const [year, month, day] = dayKey.split("-").map(Number);
  return new Date(year ?? 2026, (month ?? 1) - 1, day ?? 1);
}

const ROLE_SWATCH_CLASSES: Record<SilanUsageRoleSegmentId, string> = {
  silan: "bg-foreground",
  companions: "bg-muted-foreground",
  localCli: "bg-muted-foreground/35",
};

export function SilanUsageStackedChartCard({
  summary,
  period,
  periodLabel,
  isLoading,
}: {
  readonly summary: SilanUnifiedUsageSummary;
  readonly period: SilanUsagePeriod;
  readonly periodLabel: string;
  readonly isLoading: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const rawPatternId = useId();
  const hatchPatternId = `silan-cache-hatch-${rawPatternId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const [chartSelection, setChartSelection] = useState(INITIAL_SILAN_USAGE_CHART_SELECTION);
  const [isPointerInside, setIsPointerInside] = useState(false);

  const chartModel = buildSilanUsageStackedChartModel(summary);
  const activeBucketIndex = resolveUsageChartActiveBucketIndex(summary.buckets, chartSelection);
  const isSelectionLocked = isUsageChartSelectionLocked(summary.buckets, chartSelection);
  const hasExplicitHoverOrLock =
    isPointerInside || chartSelection.hoveredKey !== null || chartSelection.lockedKey !== null;

  const activeBar =
    chartModel.bars[activeBucketIndex] ?? chartModel.bars[chartModel.bars.length - 1] ?? null;

  const stageRef = useRef<HTMLDivElement>(null);
  const pointerDragRef = useRef<UsageChartPointerDragState>(INITIAL_USAGE_CHART_POINTER_DRAG_STATE);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- unlock pinned chart bucket and clear pointer drag suppression on outside pointer/click/key events
  useEffect(() => {
    const onGlobalPointerDown = (event: globalThis.PointerEvent) => {
      pointerDragRef.current = clearUsageChartClickSuppression(pointerDragRef.current);
      const target = event.target as Node | null;
      if (target && stageRef.current?.contains(target)) return;
      setChartSelection((current) => reduceUsageChartSelection(current, { type: "clickOutside" }));
    };
    const onGlobalPointerEnd = (event: globalThis.PointerEvent) => {
      const eventType = event.type === "pointercancel" ? "pointercancel" : "pointerup";
      const ended = endUsageChartPointerDrag(pointerDragRef.current, {
        pointerId: event.pointerId,
        eventType,
        endedInsideChart: false,
        onBarButton: false,
      });
      pointerDragRef.current =
        eventType === "pointercancel" ? clearUsageChartClickSuppression(ended.state) : ended.state;
    };
    const onGlobalResetSuppression = () => {
      pointerDragRef.current = clearUsageChartClickSuppression(pointerDragRef.current);
    };
    window.addEventListener("pointerdown", onGlobalPointerDown);
    window.addEventListener("pointerup", onGlobalPointerEnd);
    window.addEventListener("pointercancel", onGlobalPointerEnd);
    window.addEventListener("click", onGlobalResetSuppression);
    window.addEventListener("keydown", onGlobalResetSuppression);
    return () => {
      window.removeEventListener("pointerdown", onGlobalPointerDown);
      window.removeEventListener("pointerup", onGlobalPointerEnd);
      window.removeEventListener("pointercancel", onGlobalPointerEnd);
      window.removeEventListener("click", onGlobalResetSuppression);
      window.removeEventListener("keydown", onGlobalResetSuppression);
    };
  }, []);

  const bucketKeyFromClientX = (clientX: number): string | null => {
    const container = stageRef.current;
    if (!container || chartModel.bars.length === 0) return null;
    const bounds = container.getBoundingClientRect();
    if (bounds.width <= 0) return null;
    const svgX = ((clientX - bounds.left) / bounds.width) * USAGE_SVG_VIEWBOX_WIDTH;
    const plotWidth = USAGE_SVG_PLOT_RIGHT - USAGE_SVG_PLOT_LEFT;
    const ratio = Math.min(0.999, Math.max(0, (svgX - USAGE_SVG_PLOT_LEFT) / plotWidth));
    const nextIndex = Math.floor(ratio * chartModel.bars.length);
    return chartModel.bars[nextIndex]?.key ?? null;
  };

  const handleStagePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    setIsPointerInside(true);
    pointerDragRef.current = beginUsageChartPointerDrag(
      event.pointerId,
      bucketKeyFromClientX(event.clientX),
    );
  };

  const handleStagePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    setIsPointerInside(true);
    if (pointerDragRef.current.activeDrag !== null) {
      const moved = moveUsageChartPointerDrag(pointerDragRef.current, {
        pointerId: event.pointerId,
        targetKey: bucketKeyFromClientX(event.clientX),
      });
      pointerDragRef.current = moved.state;
      if (moved.shouldCapture) {
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Synthetic pointer events in tests may not carry a capturable pointerId.
        }
      }
      if (moved.scrubKey !== null) {
        setChartSelection((current) =>
          reduceUsageChartSelection(current, { type: "scrub", key: moved.scrubKey! }),
        );
      }
      return;
    }
    if (event.pointerType !== "mouse" || isSelectionLocked) return;
    const targetKey = bucketKeyFromClientX(event.clientX);
    if (targetKey) {
      setChartSelection((current) =>
        reduceUsageChartSelection(current, { type: "hover", key: targetKey }),
      );
    }
  };

  const handleStagePointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    const container = stageRef.current;
    const bounds = container?.getBoundingClientRect();
    const endedInsideChart =
      bounds === undefined ||
      bounds.width <= 0 ||
      (event.clientX >= bounds.left &&
        event.clientX <= bounds.right &&
        event.clientY >= bounds.top &&
        event.clientY <= bounds.bottom);
    const ended = endUsageChartPointerDrag(pointerDragRef.current, {
      pointerId: event.pointerId,
      eventType: event.type === "pointercancel" ? "pointercancel" : "pointerup",
      endedInsideChart,
      onBarButton:
        event.target instanceof Element && event.target.closest("[data-silan-day-button]") !== null,
    });
    pointerDragRef.current = ended.state;
    if (ended.clickKey !== null) {
      setChartSelection((current) =>
        reduceUsageChartSelection(current, { type: "click", key: ended.clickKey! }),
      );
    }
  };

  const handleStagePointerLeave = () => {
    setIsPointerInside(false);
    if (pointerDragRef.current.activeDrag !== null) return;
    setChartSelection((current) => reduceUsageChartSelection(current, { type: "leave" }));
  };

  const handleBarClick = (bucketKey: string) => {
    const result = consumeUsageChartBarClick(pointerDragRef.current);
    pointerDragRef.current = result.state;
    if (result.suppressed) return;
    setChartSelection((current) =>
      reduceUsageChartSelection(current, { type: "click", key: bucketKey }),
    );
  };

  const handleBarKeyDown = (event: KeyboardEvent<SVGGElement>, index: number) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      const prev = Math.max(0, index - 1);
      const target = chartModel.bars[prev];
      if (target) {
        setChartSelection((current) =>
          reduceUsageChartSelection(current, { type: "scrub", key: target.key }),
        );
      }
      stageRef.current
        ?.querySelectorAll<SVGGElement>("[data-silan-day-button]")
        .item(prev)
        ?.focus();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      const next = Math.min(chartModel.bars.length - 1, index + 1);
      const target = chartModel.bars[next];
      if (target) {
        setChartSelection((current) =>
          reduceUsageChartSelection(current, { type: "scrub", key: target.key }),
        );
      }
      stageRef.current
        ?.querySelectorAll<SVGGElement>("[data-silan-day-button]")
        .item(next)
        ?.focus();
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const target = chartModel.bars[index];
      if (target) handleBarClick(target.key);
    } else if (event.key === "Escape" && isSelectionLocked) {
      event.preventDefault();
      setChartSelection((current) => reduceUsageChartSelection(current, { type: "clickOutside" }));
    }
  };

  const weekdayFormatter = new Intl.DateTimeFormat(locale, { weekday: "short" });
  const shortMonthDayFormatter = new Intl.DateTimeFormat(locale, {
    month: "numeric",
    day: "numeric",
  });
  const fullMonthDayFormatter = new Intl.DateTimeFormat(locale, {
    month: "numeric",
    day: "numeric",
    weekday: "short",
  });

  const formatBucketFullLabel = (bar: SilanUsageStackedBarGeometry): string => {
    if (bar.kind === "hour") {
      const hour = bar.hour ?? 0;
      const start = `${String(hour).padStart(2, "0")}:00`;
      const end = `${String((hour + 1) % 24).padStart(2, "0")}:00`;
      return `${shortMonthDayFormatter.format(parseLocalDayKey(bar.dayKey))} ${start}–${end}`;
    }
    return fullMonthDayFormatter.format(parseLocalDayKey(bar.dayKey));
  };

  const formatBucketAxisTick = (bar: SilanUsageStackedBarGeometry, index: number): string => {
    const isLast = index === chartModel.bars.length - 1;
    if (bar.kind === "hour") {
      if (isLast) return gt("Now", { $context: "silan usage chart axis now" });
      if (index % 4 === 0) return `${String(bar.hour ?? 0).padStart(2, "0")}:00`;
      return "";
    }
    if (period === "30d") {
      if (isLast) return gt("Today");
      if (index === 0 || index % 7 === 0) {
        return shortMonthDayFormatter.format(parseLocalDayKey(bar.dayKey));
      }
      return "";
    }
    return isLast ? gt("Today") : weekdayFormatter.format(parseLocalDayKey(bar.dayKey));
  };

  const roleLabelFor = (role: SilanUsageRoleSegmentId): string => {
    if (role === "silan") return gt("Silan primary");
    if (role === "companions") return gt("Coding companions");
    return gt("Local CLI");
  };

  const tooltipText =
    activeBar !== null
      ? formatUsageBarTooltipSummary({
          bar: activeBar,
          mode: chartModel.mode,
          bucketLabel: formatBucketFullLabel(activeBar),
          labels: {
            netSpendPrefix: gt("Net spend"),
            cacheSavedPrefix: gt("Cache saved"),
            hitPrefix: gt("hit", { $context: "prefix cache hit rate short prefix" }),
            turnsUnit: gt("turns", { $context: "model invocation turns count" }),
            tokensUnit: gt("tokens", { $context: "token count unit" }),
            noUsage: gt("No recorded usage"),
          },
        })
      : "";

  const { kpis } = chartModel;

  return (
    <section className="space-y-4" aria-label={gt("Usage and prefix cache overview")}>
      {isLoading && summary.totalRuns === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>Loading recent conversations, Bot runs, and local CLI usage…</T>
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-5 border-b border-border/60 pb-5 sm:grid-cols-3">
        {chartModel.mode === "token-only" ? (
          <>
            <div className="min-w-0">
              <div className="text-xs text-muted-foreground whitespace-nowrap">
                {gt("{period} token usage", { period: periodLabel })}
              </div>
              <div className="mt-1.5 flex flex-wrap items-baseline gap-2">
                <span
                  data-silan-settings-display=""
                  className="text-2xl leading-7 font-medium tracking-tight text-foreground tabular-nums whitespace-nowrap"
                >
                  {formatSilanCompactTokens(kpis.totalTokens)}
                </span>
                <span className="text-xs text-muted-foreground whitespace-nowrap">
                  <T>Cost unreported</T>
                </span>
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-xs text-muted-foreground whitespace-nowrap">
                <T>Prefix cache hit rate</T>
              </div>
              <div className="mt-1.5 flex flex-wrap items-baseline gap-2">
                <span
                  data-silan-settings-display=""
                  className="text-2xl leading-7 font-medium tracking-tight text-foreground tabular-nums whitespace-nowrap"
                >
                  {formatSilanCacheHitRate(kpis.cacheHitRate)}
                </span>
                {kpis.cachedInputTokens > 0 ? (
                  <span className="text-xs text-silan-ok tabular-nums whitespace-nowrap">
                    {gt("({tokens} cached)", {
                      tokens: formatSilanCompactTokens(kpis.cachedInputTokens),
                    })}
                  </span>
                ) : null}
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-xs text-muted-foreground whitespace-nowrap">
                <T>Total turns</T>
              </div>
              <div className="mt-1.5 flex flex-wrap items-baseline gap-2">
                <span
                  data-silan-settings-display=""
                  className="text-2xl leading-7 font-medium tracking-tight text-foreground tabular-nums whitespace-nowrap"
                >
                  {kpis.totalRuns}
                </span>
                <span className="text-xs text-muted-foreground whitespace-nowrap">
                  <T context="model invocation turns label">turns</T>
                </span>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="min-w-0">
              <div className="text-xs text-muted-foreground whitespace-nowrap">
                {gt("{period} net spend", { period: periodLabel })}
              </div>
              <div className="mt-1.5 flex flex-wrap items-baseline gap-2">
                <span
                  data-silan-settings-display=""
                  className="text-2xl leading-7 font-medium tracking-tight text-foreground tabular-nums whitespace-nowrap"
                >
                  {formatSilanCostUsd(kpis.netSpendUsd ?? 0)}
                </span>
                {kpis.averagePerBucketUsd !== null ? (
                  <span className="text-xs text-muted-foreground tabular-nums whitespace-nowrap">
                    {period === "24h"
                      ? gt("Avg {cost}/hr", { cost: formatSilanCostUsd(kpis.averagePerBucketUsd) })
                      : gt("Daily avg {cost}", {
                          cost: formatSilanCostUsd(kpis.averagePerBucketUsd),
                        })}
                  </span>
                ) : null}
              </div>
              {kpis.unpricedTokens > 0 ? (
                <div className="mt-0.5 text-2xs text-muted-foreground tabular-nums">
                  {gt("{tokens} Token unpriced", {
                    tokens: formatSilanCompactTokens(kpis.unpricedTokens),
                  })}
                </div>
              ) : null}
            </div>

            <div className="min-w-0">
              <div className="text-xs text-muted-foreground whitespace-nowrap">
                <T>Prefix cache savings</T>
              </div>
              <div className="mt-1.5 flex flex-wrap items-baseline gap-2">
                <span
                  data-silan-settings-display=""
                  className="text-2xl leading-7 font-medium tracking-tight text-foreground tabular-nums whitespace-nowrap"
                >
                  {kpis.estimatedCacheSavingsUsd !== null
                    ? formatSilanCostUsd(kpis.estimatedCacheSavingsUsd)
                    : formatSilanCacheHitRate(kpis.cacheHitRate)}
                </span>
                {kpis.cacheHitRate !== null ? (
                  <span
                    className={cn(
                      "text-xs tabular-nums whitespace-nowrap",
                      kpis.cacheHitRate > 0 ? "text-silan-ok" : "text-muted-foreground",
                    )}
                  >
                    {gt("({rate} hit)", { rate: formatSilanCacheHitRate(kpis.cacheHitRate) })}
                  </span>
                ) : null}
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-xs text-muted-foreground whitespace-nowrap">
                <T>Total turns</T>
              </div>
              <div className="mt-1.5 flex flex-wrap items-baseline gap-2">
                <span
                  data-silan-settings-display=""
                  className="text-2xl leading-7 font-medium tracking-tight text-foreground tabular-nums whitespace-nowrap"
                >
                  {kpis.totalRuns}
                </span>
                <span className="text-xs text-muted-foreground tabular-nums whitespace-nowrap">
                  {kpis.totalTokens > 0
                    ? gt("{tokens} tokens", {
                        tokens: formatSilanCompactTokens(kpis.totalTokens),
                      })
                    : gt("turns", { $context: "model invocation turns label" })}
                </span>
              </div>
            </div>
          </>
        )}
      </div>

      {summary.mode === "token-only" ? (
        <div className="flex items-start gap-2.5 rounded-lg bg-silan-mist px-3.5 py-2.5 text-xs text-foreground">
          <InfoIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <p className="leading-relaxed">
            <strong className="font-medium">
              <T>Unreported costs show token usage only.</T>
            </strong>{" "}
            <span className="text-muted-foreground">
              <T>
                Local models and custom endpoints without rate cards never fabricate $0.00. Add
                reference prices below to estimate spend.
              </T>
            </span>
          </p>
        </div>
      ) : null}

      <div className="rounded-xl bg-silan-mist p-4 sm:px-5 sm:py-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2.5">
          <span className="text-xs font-medium text-foreground">
            {chartModel.mode === "token-only"
              ? gt("{period} tokens & prefix cache hits", { period: periodLabel })
              : gt("{period} spend & prefix cache savings", { period: periodLabel })}
          </span>
          <div className="flex flex-wrap items-center gap-3.5 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span className="size-2 shrink-0 rounded-xs bg-foreground" />
              <span>
                {chartModel.mode === "token-only" ? (
                  <T>Uncached & output</T>
                ) : (
                  <T>Actual net spend</T>
                )}
              </span>
            </span>
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span className="size-2 shrink-0 rounded-xs border border-border bg-silan-rail-on" />
              <span>
                {chartModel.mode === "token-only" ? (
                  <T>Cached input</T>
                ) : (
                  <T>Prefix cache savings</T>
                )}
              </span>
            </span>
          </div>
        </div>

        <div
          ref={stageRef}
          role="group"
          aria-label={gt("Usage trend chart")}
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerEnd}
          onPointerCancel={handleStagePointerEnd}
          onPointerLeave={handleStagePointerLeave}
          className="relative w-full pt-1 select-none"
        >
          {activeBar !== null ? (
            <div
              data-silan-usage-float-tip=""
              data-visible={hasExplicitHoverOrLock ? "true" : "false"}
              style={{ left: `${activeBar.tooltipLeftPercent}%` }}
              className={cn(
                "pointer-events-none absolute -top-1.5 z-10 -translate-x-1/2 rounded-lg border border-border/80 bg-(--silan-paper) px-2.5 py-1 text-2xs leading-4 text-foreground whitespace-nowrap tabular-nums shadow-sm transition-[opacity,transform] duration-150 ease-drawer",
                hasExplicitHoverOrLock ? "translate-y-0 opacity-100" : "translate-y-1 opacity-0",
              )}
            >
              {tooltipText}
            </div>
          ) : null}

          <svg
            viewBox={`0 0 ${USAGE_SVG_VIEWBOX_WIDTH} ${USAGE_SVG_VIEWBOX_HEIGHT}`}
            fill="none"
            role="img"
            aria-label={gt("Stacked bar chart of net spend and prefix cache savings")}
            className="block h-40 w-full overflow-visible"
          >
            <defs>
              <pattern
                id={hatchPatternId}
                width="6"
                height="6"
                patternTransform="rotate(45 0 0)"
                patternUnits="userSpaceOnUse"
              >
                <line
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="6"
                  className="stroke-foreground/12"
                  strokeWidth="1.5"
                />
              </pattern>
            </defs>

            <text
              x="44"
              y={USAGE_SVG_Y_TOP + 4}
              textAnchor="end"
              className="fill-muted-foreground/80 font-mono text-3xs tabular-nums"
            >
              {chartModel.yTopLabel}
            </text>
            <line
              x1="50"
              y1={USAGE_SVG_Y_TOP}
              x2={USAGE_SVG_PLOT_RIGHT}
              y2={USAGE_SVG_Y_TOP}
              className="stroke-border"
              strokeWidth="1"
              strokeDasharray="3 3"
            />

            <text
              x="44"
              y={USAGE_SVG_Y_MID + 4}
              textAnchor="end"
              className="fill-muted-foreground/80 font-mono text-3xs tabular-nums"
            >
              {chartModel.yMidLabel}
            </text>
            <line
              x1="50"
              y1={USAGE_SVG_Y_MID}
              x2={USAGE_SVG_PLOT_RIGHT}
              y2={USAGE_SVG_Y_MID}
              className="stroke-border"
              strokeWidth="1"
              strokeDasharray="3 3"
            />

            <text
              x="44"
              y={USAGE_SVG_Y_BASE + 4}
              textAnchor="end"
              className="fill-muted-foreground/80 font-mono text-3xs tabular-nums"
            >
              {chartModel.yZeroLabel}
            </text>
            <line
              x1="50"
              y1={USAGE_SVG_Y_BASE}
              x2={USAGE_SVG_PLOT_RIGHT}
              y2={USAGE_SVG_Y_BASE}
              className="stroke-border"
              strokeWidth="1"
            />

            {chartModel.bars.map((bar, index) => {
              const isSelected = index === activeBucketIndex;
              const tickLabel = formatBucketAxisTick(bar, index);
              return (
                <g
                  key={bar.key}
                  role="button"
                  tabIndex={0}
                  data-silan-day-button=""
                  data-active={isSelected ? "true" : undefined}
                  aria-pressed={isSelected}
                  aria-label={`${bar.key}: ${
                    bar.costUsd !== null
                      ? formatSilanCostUsd(bar.costUsd)
                      : `${formatSilanCompactTokens(bar.totalTokens)} tok`
                  }`}
                  onMouseEnter={() => {
                    setIsPointerInside(true);
                    if (!isSelectionLocked) {
                      setChartSelection((current) =>
                        reduceUsageChartSelection(current, { type: "hover", key: bar.key }),
                      );
                    }
                  }}
                  onFocus={() => {
                    setIsPointerInside(true);
                    setChartSelection((current) =>
                      reduceUsageChartSelection(current, { type: "hover", key: bar.key }),
                    );
                  }}
                  onBlur={() => setIsPointerInside(false)}
                  onKeyDown={(event) => handleBarKeyDown(event, index)}
                  onClick={() => handleBarClick(bar.key)}
                  className="cursor-pointer outline-none"
                >
                  <rect
                    x={bar.hoverBandX}
                    y="8"
                    width={bar.hoverBandWidth}
                    height="146"
                    rx="6"
                    className={cn(
                      "transition-colors duration-150",
                      isSelected && hasExplicitHoverOrLock
                        ? "fill-foreground/5"
                        : "fill-transparent hover:fill-foreground/4",
                    )}
                  />
                  {bar.savedHeight > 0 ? (
                    <>
                      <rect
                        x={bar.barX}
                        y={bar.savedY}
                        width={bar.barWidth}
                        height={bar.savedHeight}
                        rx="3"
                        className="fill-silan-rail-on"
                      />
                      <rect
                        x={bar.barX}
                        y={bar.savedY}
                        width={bar.barWidth}
                        height={bar.savedHeight}
                        rx="3"
                        fill={`url(#${hatchPatternId})`}
                      />
                    </>
                  ) : null}
                  {bar.netHeight > 0 ? (
                    <rect
                      data-silan-usage-bar=""
                      x={bar.barX}
                      y={bar.netY}
                      width={bar.barWidth}
                      height={bar.netHeight}
                      rx="2.5"
                      className="fill-foreground"
                    />
                  ) : null}
                  {tickLabel ? (
                    <text
                      x={bar.centerX}
                      y="148"
                      textAnchor="middle"
                      className={cn(
                        "text-2xs tabular-nums",
                        isSelected && hasExplicitHoverOrLock
                          ? "fill-foreground font-medium"
                          : "fill-muted-foreground",
                      )}
                    >
                      {tickLabel}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </svg>
        </div>

        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
          <span>{tooltipText}</span>
        </div>

        {chartModel.roleSegments.length > 0 ? (
          <div className="mt-3.5 border-t border-border/60 pt-3">
            <div
              role="img"
              aria-label={gt("Role allocation proportion bar")}
              className="flex h-1.5 w-full gap-0.5 overflow-hidden rounded-full bg-silan-rail"
            >
              {chartModel.roleSegments.map((segment) => (
                <span
                  key={segment.id}
                  style={{ width: `${Math.max(1.5, segment.widthPercent)}%` }}
                  className={cn(
                    "h-full rounded-xs transition-[width] duration-200 ease-drawer",
                    ROLE_SWATCH_CLASSES[segment.id],
                  )}
                />
              ))}
            </div>

            <div className="mt-2.5 flex items-center gap-3 overflow-x-auto text-xs text-muted-foreground whitespace-nowrap [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {chartModel.roleSegments.map((segment, index) => (
                <span key={segment.id} className="inline-flex shrink-0 items-center gap-3">
                  {index > 0 ? (
                    <span className="text-muted-foreground/50 select-none">·</span>
                  ) : null}
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                    <span
                      className={cn("size-2 shrink-0 rounded-xs", ROLE_SWATCH_CLASSES[segment.id])}
                    />
                    <span className="tabular-nums whitespace-nowrap">
                      {roleLabelFor(segment.id)} {segment.sharePercent}%{" "}
                      {segment.costUsd !== null
                        ? `(${formatSilanCostUsd(segment.costUsd)})`
                        : `(${formatSilanCompactTokens(segment.totalTokens)})`}
                    </span>
                  </span>
                </span>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
