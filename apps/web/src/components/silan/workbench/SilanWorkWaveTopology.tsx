import type { SilanWork, SilanWorkId, SilanWorkProgress } from "@t3tools/contracts/silan/work";
import { useGT } from "gt-react";
import { useLayoutEffect, useRef, useState } from "react";

import { useNowSecond } from "../../../hooks/useNowSecond";
import { observeResize } from "../../../lib/observeResize";
import { extractWorkFileBasename } from "../../../silan/chat/thinking/WorkApproval.logic";
import {
  buildWaveTopologyLayout,
  detectWaveFileOverlap,
  formatTopologyClock,
  selectCodingWaveWorks,
  type WaveTopologyLaneLayout,
} from "../../../silan/chat/inlineBlocks/workWaveTopology.logic";

export function SilanWorkWaveTopology({
  works,
  progressByWorkId,
  selectedWorkId,
  onSelectWork,
}: {
  readonly works: ReadonlyArray<SilanWork>;
  readonly progressByWorkId?: ReadonlyMap<SilanWorkId, SilanWorkProgress | undefined> | undefined;
  readonly selectedWorkId?: SilanWorkId | null | undefined;
  readonly onSelectWork: (work: SilanWork) => void;
}) {
  const gt = useGT();
  const nowMs = useNowSecond();
  const containerRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);

  const codingWorks = selectCodingWaveWorks(works);
  const hasMultipleWorks = codingWorks.length >= 2;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures container width so SVG topology switches between desktop and compact viewBoxes
  useLayoutEffect(() => {
    const el = hasMultipleWorks ? containerRef.current : null;
    if (!el) return;
    const syncWidth = () => {
      const width = el.clientWidth;
      setCompact(width > 0 && width < 460);
    };
    syncWidth();
    return observeResize(el, syncWidth);
  }, [hasMultipleWorks]);

  if (!hasMultipleWorks) return null;

  const overlap = detectWaveFileOverlap(codingWorks, progressByWorkId);
  const layout = buildWaveTopologyLayout({
    works: codingWorks,
    progressByWorkId,
    compact,
    nowMs,
    selectedWorkId,
  });

  const renderRightMeta = (lane: WaveTopologyLaneLayout) => {
    const y = lane.y - 11;
    const fontSize = compact ? "9.8" : "10.5";
    switch (lane.phase) {
      case "proposed":
        return (
          <text
            x={layout.endX}
            y={y}
            textAnchor="end"
            fontSize="10"
            fontFamily="var(--font-silan-mono)"
            fill="var(--muted-foreground)"
          >
            {compact
              ? gt("Pending", { $context: "silan wave dag lane status" })
              : gt("Pending fork", { $context: "silan wave dag lane status" })}
          </text>
        );
      case "queued":
        return (
          <text
            x={layout.endX}
            y={y}
            textAnchor="end"
            fontSize="10"
            fontFamily="var(--font-silan-mono)"
            fill="var(--muted-foreground)"
          >
            {gt("Queued", { $context: "silan wave dag lane status" })}
          </text>
        );
      case "blocked":
        return (
          <text
            x={layout.endX}
            y={y}
            textAnchor="end"
            fontSize="10"
            fontFamily="var(--font-silan-mono)"
            fill="var(--color-silan-ochre-foreground)"
          >
            {gt("Blocked", { $context: "silan wave dag lane status" })}
          </text>
        );
      case "awaitingAcceptance":
        return (
          <text
            x={layout.endX}
            y={y}
            textAnchor="end"
            fontSize="10"
            fontFamily="var(--font-silan-mono)"
            fill="var(--color-silan-ochre-foreground)"
          >
            {gt("Awaiting acceptance", { $context: "silan wave dag lane status" })}
          </text>
        );
      case "waiting":
        return (
          <text
            x={layout.endX}
            y={y}
            textAnchor="end"
            fontSize="10"
            fontFamily="var(--font-silan-mono)"
            fill="var(--color-silan-ochre-foreground)"
          >
            {gt("Waiting on you", { $context: "silan wave dag lane status" })}
          </text>
        );
      case "running":
        return (
          <text
            x={layout.endX}
            y={y}
            textAnchor="end"
            fontSize="10"
            fontFamily="var(--font-silan-mono)"
            fill="var(--muted-foreground)"
          >
            {formatTopologyClock(lane.elapsedSeconds ?? 0)}
          </text>
        );
      case "failed":
        return (
          <text
            x={layout.endX}
            y={y}
            textAnchor="end"
            fontSize="10"
            fontFamily="var(--font-silan-mono)"
            fill="var(--color-silan-danger)"
          >
            {gt("Failed", { $context: "silan status label" })}
          </text>
        );
      case "done":
      case "merged": {
        const showSha = lane.headSha && !lane.hasReworkArc && !compact;
        const hasDiff = lane.insertions !== null && lane.deletions !== null;
        return (
          <text
            x={layout.endX}
            y={y}
            textAnchor="end"
            fontSize={fontSize}
            fontFamily="var(--font-silan-mono)"
          >
            {showSha ? (
              <tspan fill="var(--muted-foreground)">
                {hasDiff ? `${lane.headSha} · ` : lane.headSha}
              </tspan>
            ) : null}
            {hasDiff ? (
              <>
                <tspan fill="var(--color-silan-ok-foreground)">+{lane.insertions}</tspan>
                <tspan fill="var(--muted-foreground)"> </tspan>
                <tspan fill="var(--color-silan-danger)">−{lane.deletions}</tspan>
              </>
            ) : !showSha ? (
              <tspan fill="var(--color-silan-ok-foreground)">
                {gt("Done", { $context: "silan status" })}
              </tspan>
            ) : null}
          </text>
        );
      }
    }
  };

  const convMerged = layout.convergenceState === "merged";
  const convReview = layout.convergenceState === "review" || convMerged;
  const convStroke = convMerged
    ? "var(--color-silan-ok-foreground)"
    : convReview
      ? "var(--muted-foreground)"
      : "var(--border)";
  const convNodeStroke = convMerged
    ? "var(--color-silan-ok-foreground)"
    : convReview
      ? "var(--foreground)"
      : "var(--muted-foreground)";

  return (
    <section
      ref={containerRef}
      data-silan-wave-topology=""
      aria-label={gt("Parallel wave topology", { $context: "silan wave dag aria" })}
      className="rounded-xl border border-border/70 bg-silan-mist px-3.5 py-3.5 sm:px-5 sm:py-4"
    >
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2.5">
        <span className="text-sm font-medium whitespace-nowrap text-foreground tabular-nums">
          {gt("Parallel wave topology · {count} tasks", {
            count: codingWorks.length,
            $context: "silan wave dag header",
          })}
        </span>
        <span
          className={
            overlap.overlappingPaths.length > 0
              ? "text-xs whitespace-nowrap text-silan-ochre-foreground tabular-nums"
              : "text-xs whitespace-nowrap text-muted-foreground tabular-nums"
          }
        >
          {overlap.overlappingPaths.length > 0
            ? gt("Potential file overlap ({count}) · {sample}", {
                count: overlap.overlappingPaths.length,
                sample: extractWorkFileBasename(overlap.overlappingPaths[0]!),
                $context: "silan wave dag overlap warning",
              })
            : overlap.hasRecordedFiles
              ? gt("0 overlapping files · conflict-free", {
                  $context: "silan wave dag overlap status",
                })
              : gt("Isolated branches · parallel wave", {
                  $context: "silan wave dag overlap status",
                })}
        </span>
      </div>

      <div className="w-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <svg
          viewBox={`0 0 ${layout.viewBoxWidth} ${layout.viewBoxHeight}`}
          className="block h-auto w-full"
          aria-label={gt("Parallel branch fork and convergence graph", {
            $context: "silan wave dag svg aria",
          })}
        >
          {layout.lanes.map((lane) => (
            <path
              key={`fork:${lane.workId}`}
              d={lane.forkPath}
              fill="none"
              stroke="var(--muted-foreground)"
              strokeOpacity={lane.forkDashed ? 0.55 : 0.85}
              strokeWidth={1.25}
              strokeDasharray={lane.forkDashed ? "3 2.5" : undefined}
            />
          ))}

          <circle
            cx={layout.originX}
            cy={layout.centerY}
            r={4.5}
            fill="var(--background)"
            stroke="var(--foreground)"
            strokeWidth={1.5}
          />
          <text
            x={layout.originX}
            y={layout.centerY - 16}
            textAnchor="middle"
            fontSize="10.5"
            fontWeight="500"
            fill="var(--foreground)"
          >
            {layout.baseBranchLabel}
          </text>
          {layout.baseCommitShort ? (
            <text
              x={layout.originX}
              y={layout.centerY + 19}
              textAnchor="middle"
              fontSize="9.5"
              fontFamily="var(--font-silan-mono)"
              fill="var(--muted-foreground)"
            >
              {compact ? layout.baseCommitShort : `@ ${layout.baseCommitShort}`}
            </text>
          ) : null}

          {layout.lanes.map((lane) => {
            const work = codingWorks[lane.index]!;
            const laneStroke =
              lane.phase === "failed"
                ? "var(--color-silan-danger)"
                : lane.phase === "waiting" ||
                    lane.phase === "blocked" ||
                    lane.phase === "awaitingAcceptance"
                  ? "var(--color-silan-ochre)"
                  : lane.phase === "merged"
                    ? "var(--color-silan-ok-foreground)"
                    : "var(--foreground)";
            const showProgress = lane.progressX > layout.startX;
            const showHollowDot =
              lane.phase === "running" ||
              lane.phase === "waiting" ||
              lane.phase === "blocked" ||
              lane.phase === "awaitingAcceptance";
            const showSolidDot =
              lane.phase === "done" || lane.phase === "merged" || lane.phase === "failed";

            return (
              <g
                key={lane.workId}
                role="button"
                tabIndex={0}
                data-silan-wave-lane={lane.workId}
                data-selected={lane.selected ? "true" : undefined}
                aria-label={work.title}
                onClick={() => onSelectWork(work)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onSelectWork(work);
                  }
                }}
                className="group/lane cursor-pointer outline-none"
              >
                <rect
                  x={layout.startX - 6}
                  y={lane.hitRectY}
                  width={layout.spanWidth + 12}
                  height={lane.hitRectHeight}
                  rx={7}
                  fill="var(--foreground)"
                  className={
                    lane.selected
                      ? "opacity-10 transition-opacity duration-150 ease-out"
                      : "opacity-0 transition-opacity duration-150 ease-out group-hover/lane:opacity-5 group-focus-visible/lane:opacity-10"
                  }
                />
                <text
                  x={layout.startX}
                  y={lane.y - 11}
                  fontSize={compact ? "10.2" : "11.2"}
                  fontWeight="500"
                  fill="var(--foreground)"
                >
                  {lane.title}
                </text>
                {renderRightMeta(lane)}
                <line
                  x1={layout.startX}
                  y1={lane.y}
                  x2={layout.endX}
                  y2={lane.y}
                  stroke="var(--border)"
                  strokeWidth={1.25}
                />
                {showProgress ? (
                  <line
                    x1={layout.startX}
                    y1={lane.y}
                    x2={lane.progressX}
                    y2={lane.y}
                    stroke={laneStroke}
                    strokeWidth={2}
                    strokeLinecap="round"
                  />
                ) : null}
                {lane.hasReworkArc ? (
                  <>
                    <circle
                      cx={lane.reworkArcStartX}
                      cy={lane.y}
                      r={3}
                      fill="var(--background)"
                      stroke="var(--color-silan-ochre)"
                      strokeWidth={1.25}
                    />
                    <path
                      d={lane.reworkArcPath}
                      fill="none"
                      stroke="var(--color-silan-ochre)"
                      strokeWidth={1.25}
                      strokeDasharray="2.5 2"
                    />
                    <text
                      x={lane.reworkArcMidX}
                      y={lane.y + 22}
                      textAnchor="middle"
                      fontSize="9.5"
                      fontFamily="var(--font-silan-mono)"
                      fill="var(--color-silan-ochre-foreground)"
                    >
                      {lane.headSha
                        ? gt("Rework #{attempt} → {sha}", {
                            attempt: lane.attempt,
                            sha: lane.headSha,
                            $context: "silan wave dag rework label",
                          })
                        : gt("Rework #{attempt}", {
                            attempt: lane.attempt,
                            $context: "silan wave dag rework label",
                          })}
                    </text>
                  </>
                ) : null}
                {showHollowDot ? (
                  <circle
                    cx={lane.progressX}
                    cy={lane.y}
                    r={3.5}
                    fill="var(--background)"
                    stroke={laneStroke}
                    strokeWidth={1.5}
                  />
                ) : showSolidDot ? (
                  <circle cx={lane.progressX} cy={lane.y} r={3.6} fill={laneStroke} />
                ) : null}
              </g>
            );
          })}

          {layout.lanes.map((lane) => (
            <path
              key={`conv:${lane.workId}`}
              d={lane.convPath}
              fill="none"
              stroke={convStroke}
              strokeWidth={1.25}
              strokeDasharray="3 2.5"
            />
          ))}

          <circle
            cx={layout.convX}
            cy={layout.centerY}
            r={5.8}
            fill={convMerged ? "var(--color-silan-ok-foreground)" : "var(--background)"}
            stroke={convNodeStroke}
            strokeWidth={1.5}
          />
          {convMerged ? (
            <path
              d={`M ${layout.convX - 2.3} ${layout.centerY + 0.1} l 1.6 1.7 l 3.1 -3.3`}
              fill="none"
              stroke="var(--background)"
              strokeWidth={1.4}
              strokeLinecap="round"
            />
          ) : convReview ? (
            <circle cx={layout.convX} cy={layout.centerY} r={2.4} fill="var(--foreground)" />
          ) : null}

          <text
            x={layout.convLabelX}
            y={layout.centerY - 16}
            textAnchor="middle"
            fontSize="10.2"
            fontWeight="500"
            fill={convReview ? "var(--foreground)" : "var(--muted-foreground)"}
          >
            {compact
              ? gt("Review", { $context: "silan wave dag convergence label" })
              : gt("Auto-review", { $context: "silan wave dag convergence label" })}
          </text>
          <text
            x={layout.convLabelX}
            y={layout.centerY + 19}
            textAnchor="middle"
            fontSize="9.8"
            fontFamily="var(--font-silan-mono)"
            fill={convMerged ? "var(--color-silan-ok-foreground)" : "var(--muted-foreground)"}
          >
            {convMerged
              ? compact
                ? layout.targetBranchLabel
                : gt("{branch} merged", {
                    branch: layout.targetBranchLabel,
                    $context: "silan wave dag merged target",
                  })
              : `→ ${layout.targetBranchLabel}`}
          </text>
        </svg>
      </div>
    </section>
  );
}
