import { T, useGT } from "gt-react";

import { cn } from "../../lib/utils";
import type { SpaceCommandMetrics, SpaceWaveSegmentState } from "./silanSpaceTopology.logic";

function waveSegmentBackground(state: SpaceWaveSegmentState): string {
  switch (state) {
    case "merged":
      return "bg-foreground";
    case "merged-moss":
      return "bg-silan-ok";
    case "running":
      return "bg-primary";
    case "rebase":
      return "bg-silan-ochre";
    case "idle":
      return "bg-border/60";
  }
}

function throughputBarFill(tone: "silver" | "slate" | "ink"): string {
  switch (tone) {
    case "ink":
      return "var(--foreground)";
    case "slate":
      return "var(--muted-foreground)";
    case "silver":
      return "color-mix(in srgb, var(--foreground) 18%, transparent)";
  }
}

const WAVE_SEGMENT_SLOTS = [
  "wave-0",
  "wave-1",
  "wave-2",
  "wave-3",
  "wave-4",
  "wave-5",
  "wave-6",
  "wave-7",
] as const;

export function SilanSpaceCommandMetrics({ metrics }: { readonly metrics: SpaceCommandMetrics }) {
  const gt = useGT();
  const { wave, posture, throughput } = metrics;

  const waveFootnoteParts: string[] = [];
  if (wave.completedCount > 0) {
    waveFootnoteParts.push(
      gt("{count} merged", {
        count: wave.completedCount,
        $context: "silan space kpi wave footnote",
      }),
    );
  }
  if (wave.readyToMergeCount > 0) {
    waveFootnoteParts.push(
      gt("{count} ready", {
        count: wave.readyToMergeCount,
        $context: "silan space kpi wave footnote",
      }),
    );
  }
  if (wave.runningCount > 0) {
    waveFootnoteParts.push(
      gt("{count} running", {
        count: wave.runningCount,
        $context: "silan space kpi wave footnote",
      }),
    );
  }
  if (wave.needsRebaseCount > 0) {
    waveFootnoteParts.push(
      gt("{count} needs rebase", {
        count: wave.needsRebaseCount,
        $context: "silan space kpi wave footnote",
      }),
    );
  }
  const waveFootnote =
    waveFootnoteParts.length > 0
      ? waveFootnoteParts.join(" · ")
      : gt("Ready for next wave", { $context: "silan space kpi wave empty" });

  return (
    <section
      data-silan-space-command-metrics=""
      aria-label={gt("Space command metrics")}
      className="grid grid-cols-1 gap-4 border-y border-border/65 py-5 min-[560px]:grid-cols-3 min-[560px]:gap-0"
    >
      {/* KPI 1: Active wave convergence */}
      <div className="flex min-w-0 flex-col justify-between gap-2.5 min-[560px]:pe-5">
        <div className="truncate text-xs text-muted-foreground">
          <T context="silan space kpi label">Active wave convergence</T>
        </div>
        <div className="flex flex-wrap items-baseline justify-between gap-x-2.5 gap-y-1">
          <div
            data-silan-display=""
            className="text-2xl leading-7.5 font-medium tracking-tight whitespace-nowrap text-foreground tabular-nums"
          >
            {wave.completedCount} / {wave.totalCount}
          </div>
          <span className="truncate text-xs text-muted-foreground tabular-nums">
            {waveFootnote}
          </span>
        </div>
        <div
          role="img"
          aria-label={gt("Wave convergence progress: {completed} of {total}", {
            completed: wave.completedCount,
            total: wave.totalCount,
          })}
          className="grid grid-cols-8 gap-1"
        >
          {WAVE_SEGMENT_SLOTS.map((slotKey, index) => {
            const segment = wave.segments[index] ?? "idle";
            return (
              <span
                key={slotKey}
                data-wave-segment={segment}
                className={cn(
                  "h-[5px] rounded-xs transition-colors duration-(--silan-dur-drawer,160ms) ease-(--silan-ease-out) motion-reduce:transition-none",
                  waveSegmentBackground(segment),
                )}
              />
            );
          })}
        </div>
      </div>

      {/* KPI 2: Execution & verification posture */}
      <div className="flex min-w-0 flex-col justify-between gap-2.5 border-t border-border/65 pt-4 min-[560px]:border-x min-[560px]:border-t-0 min-[560px]:px-5 min-[560px]:pt-0">
        <div className="truncate text-xs text-muted-foreground">
          <T context="silan space kpi label">Execution & verification posture</T>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <div
            data-silan-display=""
            className="text-2xl leading-7.5 font-medium tracking-tight whitespace-nowrap text-foreground tabular-nums"
          >
            {gt("{running} active · {pending} pending", {
              running: posture.runningCount,
              pending: posture.pendingConfirmationCount,
              $context: "silan space kpi posture headline",
            })}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                posture.runningCount > 0 ? "bg-primary" : "bg-border",
              )}
            />
            <span>
              {gt("Running {count}", {
                count: posture.runningCount,
                $context: "silan space kpi posture slot",
              })}
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                posture.pendingConfirmationCount > 0 ? "bg-silan-ok" : "bg-border",
              )}
            />
            <span>
              {gt("Pending {count}", {
                count: posture.pendingConfirmationCount,
                $context: "silan space kpi posture slot",
              })}
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                posture.needsRebaseOrIssueCount > 0 ? "bg-silan-ochre" : "bg-border",
              )}
            />
            <span>
              {gt("Needs rebase {count}", {
                count: posture.needsRebaseOrIssueCount,
                $context: "silan space kpi posture slot",
              })}
            </span>
          </span>
        </div>
      </div>

      {/* KPI 3: 7-day delivery throughput */}
      <div className="flex min-w-0 flex-col justify-between gap-2.5 border-t border-border/65 pt-4 min-[560px]:border-t-0 min-[560px]:ps-5 min-[560px]:pt-0">
        <div className="truncate text-xs text-muted-foreground">
          <T context="silan space kpi label">7-day delivery throughput</T>
        </div>
        <div className="flex items-end justify-between gap-2.5">
          <div className="min-w-0">
            <div
              data-silan-display=""
              className="text-2xl leading-7.5 font-medium tracking-tight whitespace-nowrap text-foreground tabular-nums"
            >
              <span>{throughput.total7d}</span>
              <span className="ms-1 text-xs font-normal text-muted-foreground">
                <T context="silan space kpi throughput unit">deliveries</T>
              </span>
            </div>
            <div className="mt-1.5 truncate text-xs text-silan-ok-foreground tabular-nums">
              {throughput.gateFirstPassPercent !== null
                ? gt("Gate pass rate {rate}%", { rate: throughput.gateFirstPassPercent })
                : gt("Last 7 days completed", {
                    $context: "silan space kpi throughput fallback",
                  })}
            </div>
          </div>

          <svg
            width="72"
            height="26"
            viewBox="0 0 72 26"
            fill="none"
            role="img"
            aria-label={gt("7-day delivery micro chart")}
            className="shrink-0"
          >
            {throughput.bars.map((bar) => (
              <rect
                key={bar.index}
                x={bar.x}
                y={bar.y}
                width={bar.width}
                height={bar.height}
                rx="1.8"
                fill={throughputBarFill(bar.tone)}
              />
            ))}
          </svg>
        </div>
      </div>
    </section>
  );
}
