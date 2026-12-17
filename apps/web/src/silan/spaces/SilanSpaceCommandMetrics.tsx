import { T, useGT } from "gt-react";

import {
  SilanAreaSpark,
  SilanProportionalStrip,
  type SilanProportionalSegmentInput,
} from "../../components/silan/viz";
import { cn } from "../../lib/utils";
import type { SpaceCommandMetrics } from "./silanSpaceTopology.logic";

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
  if (wave.acceptedPendingCount > 0) {
    waveFootnoteParts.push(
      gt("{count} accepted · pending merge", { count: wave.acceptedPendingCount }),
    );
  }
  if (wave.awaitingAcceptanceCount > 0) {
    waveFootnoteParts.push(
      gt("{count} awaiting acceptance", {
        count: wave.awaitingAcceptanceCount,
        $context: "silan space kpi wave footnote",
      }),
    );
  }
  if (wave.awaitingDecisionCount > 0) {
    waveFootnoteParts.push(
      gt("{count} waiting for you", {
        count: wave.awaitingDecisionCount,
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
      gt("{count} behind main", {
        count: wave.needsRebaseCount,
        $context: "silan space kpi wave footnote",
      }),
    );
  }
  // "All caught up" is only true when nothing is outstanding, not merely when nothing merged.
  const waveFootnote =
    waveFootnoteParts.length > 0
      ? waveFootnoteParts.join(" · ")
      : wave.totalCount === 0
        ? gt("No tasks yet", { $context: "silan space kpi wave empty" })
        : gt("All caught up", { $context: "silan space kpi wave empty" });

  const remainingIdle = Math.max(
    0,
    wave.totalCount -
      wave.completedCount -
      wave.acceptedPendingCount -
      wave.awaitingAcceptanceCount -
      wave.readyToMergeCount -
      wave.runningCount -
      wave.needsRebaseCount,
  );

  const waveSegments: SilanProportionalSegmentInput[] = [
    ...(wave.completedCount > 0
      ? [
          {
            id: "merged",
            label: gt("Merged", { $context: "silan space progress segment" }),
            weight: wave.completedCount,
            tone: "neutral" as const,
          },
        ]
      : []),
    ...(wave.acceptedPendingCount > 0
      ? [
          {
            id: "accepted",
            label: gt("Accepted · Pending merge"),
            weight: wave.acceptedPendingCount,
            tone: "subtle" as const,
          },
        ]
      : []),
    ...(wave.awaitingAcceptanceCount > 0
      ? [
          {
            id: "awaitingAcceptance",
            label: gt("Awaiting acceptance", { $context: "silan space progress segment" }),
            weight: wave.awaitingAcceptanceCount,
            tone: "subtle" as const,
          },
        ]
      : []),
    ...(wave.readyToMergeCount > 0
      ? [
          {
            id: "ready",
            label: gt("Ready to merge", { $context: "silan space progress segment" }),
            weight: wave.readyToMergeCount,
            tone: "ok" as const,
          },
        ]
      : []),
    ...(wave.runningCount > 0
      ? [
          {
            id: "running",
            label: gt("In progress", { $context: "silan space progress segment" }),
            weight: wave.runningCount,
            tone: "cobalt" as const,
          },
        ]
      : []),
    ...(wave.needsRebaseCount > 0
      ? [
          {
            id: "rebase",
            label: gt("Needs sync with main", { $context: "silan space progress segment" }),
            weight: wave.needsRebaseCount,
            tone: "ochre" as const,
          },
        ]
      : []),
    ...(remainingIdle > 0 || wave.totalCount === 0
      ? [
          {
            id: "idle",
            label: gt("Pending", { $context: "silan space progress segment" }),
            weight: Math.max(1, remainingIdle),
            tone: "subtle" as const,
          },
        ]
      : []),
  ];

  return (
    <section
      data-silan-space-command-metrics=""
      aria-label={gt("Space progress summary")}
      className="grid grid-cols-1 gap-4 border-y border-border/65 py-5 min-[560px]:grid-cols-3 min-[560px]:gap-0"
    >
      <div className="flex min-w-0 flex-col justify-between gap-2.5 min-[560px]:pe-5">
        <div className="truncate text-xs text-muted-foreground">
          <T context="silan space kpi label">Current tasks</T>
        </div>
        <div className="flex flex-wrap items-baseline justify-between gap-x-2.5 gap-y-1">
          <div
            data-silan-display=""
            className="text-2xl leading-7.5 font-medium tracking-tight whitespace-nowrap text-foreground tabular-nums"
          >
            {wave.completedCount} / {wave.totalCount}
          </div>
          <span className="text-xs text-muted-foreground tabular-nums">{waveFootnote}</span>
        </div>
        <SilanProportionalStrip
          segments={waveSegments}
          height="compact"
          ariaLabel={gt("Task progress: {completed} of {total}", {
            completed: wave.completedCount,
            total: wave.totalCount,
          })}
        />
      </div>

      <div className="flex min-w-0 flex-col justify-between gap-2.5 border-t border-border/65 pt-4 min-[560px]:border-x min-[560px]:border-t-0 min-[560px]:px-5 min-[560px]:pt-0">
        <div className="truncate text-xs text-muted-foreground">
          <T context="silan space kpi label">Running & waiting</T>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <div
            data-silan-display=""
            className="text-2xl leading-7.5 font-medium tracking-tight whitespace-nowrap text-foreground tabular-nums"
          >
            {gt("{running} active · {pending} waiting", {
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
              {gt("Active {count}", {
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
              {gt("Waiting {count}", {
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
              {gt("Behind main {count}", {
                count: posture.needsRebaseOrIssueCount,
                $context: "silan space kpi posture slot",
              })}
            </span>
          </span>
        </div>
      </div>

      <div className="flex min-w-0 flex-col justify-between gap-2.5 border-t border-border/65 pt-4 min-[560px]:border-t-0 min-[560px]:ps-5 min-[560px]:pt-0">
        <div className="truncate text-xs text-muted-foreground">
          <T context="silan space kpi label">Merged in 7 days</T>
        </div>
        <div className="flex items-end justify-between gap-2.5">
          <div className="min-w-0">
            <div
              data-silan-display=""
              className="text-2xl leading-7.5 font-medium tracking-tight whitespace-nowrap text-foreground tabular-nums"
            >
              <span>{throughput.total7d}</span>
              <span className="ms-1 text-xs font-normal text-muted-foreground">
                <T context="silan space kpi throughput unit">times</T>
              </span>
            </div>
            <div className="mt-1.5 truncate text-xs text-silan-ok-foreground tabular-nums">
              {throughput.gateFirstPassPercent !== null
                ? gt("Passed on first check {rate}%", { rate: throughput.gateFirstPassPercent })
                : gt("Last 7 days completed", {
                    $context: "silan space kpi throughput fallback",
                  })}
            </div>
          </div>

          <SilanAreaSpark
            values={throughput.dailyCounts}
            width={92}
            height={30}
            ariaLabel={gt("7-day merge trend")}
          />
        </div>
      </div>
    </section>
  );
}
