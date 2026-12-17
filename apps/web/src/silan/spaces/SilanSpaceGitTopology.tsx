import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanWork, SilanWorkId, SilanWorkProgress } from "@t3tools/contracts/silan/work";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useId, useState } from "react";

import { buildMetroBranchPath } from "../../components/silan/viz";
import { Button, InlineButton } from "../../components/ui/button";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  buildSpaceGitTopology,
  type SpaceTopologyLane,
  type SpaceTopologyMountInput,
} from "./silanSpaceTopology.logic";

const noPermissionAtom = Atom.make(false);
const noProgressAtom = Atom.make<
  { readonly attempt: number; readonly progress: SilanWorkProgress } | undefined
>(undefined);

function useLiveWorkProgressMap(
  environmentId: EnvironmentId,
  works: ReadonlyArray<SilanWork>,
): ReadonlyMap<SilanWorkId, SilanWorkProgress> {
  const tracked = works
    .filter(
      (work) => work.delegation?.status === "starting" || work.delegation?.status === "running",
    )
    .slice(0, 4);

  const getAtom = (index: number) => {
    const target = tracked[index];
    if (!target || typeof silan.workProgress !== "function") return noProgressAtom;
    return silan.workProgress(environmentId)(target.conversationId)(target.id);
  };

  const p0 = useAtomValue(getAtom(0));
  const p1 = useAtomValue(getAtom(1));
  const p2 = useAtomValue(getAtom(2));
  const p3 = useAtomValue(getAtom(3));

  const map = new Map<SilanWorkId, SilanWorkProgress>();
  const entries = [p0, p1, p2, p3];
  for (let i = 0; i < tracked.length; i += 1) {
    const work = tracked[i];
    const entry = entries[i];
    if (work && entry?.progress) {
      map.set(work.id, entry.progress);
    }
  }
  return map;
}

function formatLaneCaption(lane: SpaceTopologyLane, gt: ReturnType<typeof useGT>): string {
  const diffPart =
    lane.insertions > 0 || lane.deletions > 0 ? `+${lane.insertions} −${lane.deletions}` : null;

  switch (lane.kind) {
    case "merged":
      return lane.mergedShortSha
        ? gt("Merged into {branch} @ {sha}", {
            branch: lane.targetBranch,
            sha: lane.mergedShortSha,
          })
        : gt("Merged into {branch}", { branch: lane.targetBranch });
    case "readyToMerge":
      return [
        diffPart,
        gt("Gate passed", { $context: "silan space topology lane" }),
        gt("Ready to merge", { $context: "silan space topology lane" }),
      ]
        .filter(Boolean)
        .join(" · ");
    case "running":
      return [
        gt("In progress", { $context: "silan space topology lane" }),
        lane.progressSummary,
        lane.attempt !== null ? `#${lane.attempt}` : null,
        diffPart,
      ]
        .filter(Boolean)
        .join(" · ");
    case "needsRebase":
      return [
        gt("Behind {branch}", {
          branch: lane.targetBranch,
          $context: "silan space topology lane",
        }),
        diffPart,
        lane.canRebase ? gt("Ready to rebase", { $context: "silan space topology lane" }) : null,
      ]
        .filter(Boolean)
        .join(" · ");
  }
}

export function SilanSpaceGitTopology({
  environmentId,
  mounts,
  works,
  runningValidationWorkIds,
  nowMs,
  selectedFilterKey,
  onSelectFilterKey,
  onReviewWork,
  onWorksChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly mounts: ReadonlyArray<SpaceTopologyMountInput>;
  readonly works: ReadonlyArray<SilanWork>;
  readonly runningValidationWorkIds?: ReadonlySet<SilanWorkId>;
  readonly nowMs: number;
  readonly selectedFilterKey: string | null;
  readonly onSelectFilterKey: (nextKey: string | null) => void;
  readonly onReviewWork: (workId: SilanWorkId) => void;
  readonly onWorksChanged: () => void;
}) {
  const gt = useGT();
  const markerId = useId();
  const liveProgressMap = useLiveWorkProgressMap(environmentId, works);

  const canRebasePerm = useAtomValue(
    typeof silan.rebaseWork?.permissionAtom === "function"
      ? silan.rebaseWork.permissionAtom(environmentId)
      : noPermissionAtom,
  );
  const canMergePerm = useAtomValue(
    typeof silan.mergeWorkFastForward?.permissionAtom === "function"
      ? silan.mergeWorkFastForward.permissionAtom(environmentId)
      : noPermissionAtom,
  );

  const rebaseWork = useAtomCommand(silan.rebaseWork, { reportFailure: false });
  const mergeWorkFastForward = useAtomCommand(silan.mergeWorkFastForward, {
    reportFailure: false,
  });

  const [busyWorkId, setBusyWorkId] = useState<SilanWorkId | null>(null);
  const [showDiagram, setShowDiagram] = useState(false);
  const [feedback, setFeedback] = useState<{
    readonly tone: "ok" | "err";
    readonly text: string;
  } | null>(null);

  const topology = buildSpaceGitTopology({
    mounts,
    works,
    workProgressById: liveProgressMap,
    ...(runningValidationWorkIds ? { runningValidationWorkIds } : {}),
    nowMs,
  });

  if (!topology) return null;

  const selectedLane =
    selectedFilterKey !== null
      ? (topology.lanes.find((lane) => lane.filterKey === selectedFilterKey) ?? null)
      : null;
  const actionableLane =
    selectedLane ??
    topology.lanes.find((lane) => lane.canFastForwardMerge || lane.canRebase) ??
    null;
  const actionableWork = actionableLane
    ? (works.find((work) => work.id === actionableLane.workId) ?? null)
    : null;

  const handleToggleFilter = (key: string) => {
    setFeedback(null);
    onSelectFilterKey(selectedFilterKey === key ? null : key);
  };

  const handleRebase = async (lane: SpaceTopologyLane) => {
    if (busyWorkId !== null || !canRebasePerm) return;
    setBusyWorkId(lane.workId);
    setFeedback(null);
    const outcome = await rebaseWork({
      environmentId,
      input: { workId: lane.workId },
    });
    setBusyWorkId(null);
    if (AsyncResult.isFailure(outcome)) {
      const err = squashAtomCommandFailure(outcome);
      setFeedback({
        tone: "err",
        text:
          err instanceof Error && err.message.trim()
            ? err.message.trim()
            : gt("Could not rebase this branch. Open review to inspect conflicts."),
      });
      return;
    }
    onWorksChanged();
    if (outcome.value.status === "conflict") {
      setFeedback({
        tone: "err",
        text: gt("Rebase onto {branch} paused on conflicts and aborted cleanly.", {
          branch: outcome.value.targetBranch,
        }),
      });
      return;
    }
    setFeedback({
      tone: "ok",
      text: gt("Rebased {branch} onto {target}.", {
        branch: lane.workTitle,
        target: outcome.value.targetBranch,
      }),
    });
  };

  const handleFastForwardMerge = async (lane: SpaceTopologyLane, work: SilanWork) => {
    const gitHandoff = work.delegation?.result?.gitHandoff;
    if (!gitHandoff || busyWorkId !== null || !canMergePerm) return;
    setBusyWorkId(lane.workId);
    setFeedback(null);
    const outcome = await mergeWorkFastForward({
      environmentId,
      input: {
        workId: work.id,
        expectedHeadCommit: gitHandoff.headCommit,
      },
    });
    setBusyWorkId(null);
    if (AsyncResult.isFailure(outcome)) {
      const err = squashAtomCommandFailure(outcome);
      setFeedback({
        tone: "err",
        text:
          err instanceof Error && err.message.trim()
            ? err.message.trim()
            : gt("Could not fast-forward merge this branch. Open review to re-check gate status."),
      });
      return;
    }
    onWorksChanged();
    setFeedback({
      tone: "ok",
      text: gt("Fast-forward merged {branch} into {target}.", {
        branch: lane.workTitle,
        target: outcome.value.targetBranch,
      }),
    });
  };

  return (
    <section
      data-silan-space-git-topology=""
      aria-label={gt("Dual-mount and active branch topology")}
      className="border-b border-border/60 pb-4"
    >
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2">
          <InlineButton
            tone="muted"
            aria-expanded={showDiagram}
            data-silan-topology-toggle=""
            onClick={() => setShowDiagram((open) => !open)}
          >
            {showDiagram ? (
              <ChevronDownIcon aria-hidden="true" className="size-3" />
            ) : (
              <ChevronRightIcon aria-hidden="true" className="size-3" />
            )}
            <span>{showDiagram ? gt("Hide branch details") : gt("Show branch details")}</span>
          </InlineButton>
          {selectedFilterKey !== null ? (
            <InlineButton
              tone="muted"
              data-silan-topology-clear-filter=""
              onClick={() => onSelectFilterKey(null)}
            >
              <T>Clear filter</T>
            </InlineButton>
          ) : null}
        </div>

        {showDiagram ? (
          <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-silan-ok" />
              <T context="silan topology legend">Ready to merge</T>
            </span>
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-primary" />
              <T context="silan topology legend">In progress</T>
            </span>
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-silan-ochre" />
              <T context="silan topology legend">Needs rebase</T>
            </span>
            {topology.secondaryRail ? (
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-muted-foreground/60" />
                <T context="silan topology legend">Read-only snapshot</T>
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      {showDiagram ? (
        <div className="w-full overflow-x-auto">
          <svg
            viewBox={`0 0 ${topology.viewBoxWidth} ${topology.viewBoxHeight}`}
            fill="none"
            role="img"
            aria-label={gt("{primary} active branch topology", {
              primary: topology.primaryTitle,
            })}
            className="block h-auto w-full min-w-[540px]"
          >
            <defs>
              <marker
                id={markerId}
                viewBox="0 0 8 8"
                refX="6.2"
                refY="4"
                markerWidth="5.5"
                markerHeight="5.5"
                orient="auto"
              >
                <path
                  d="M1.2 1.5L6.5 4L1.2 6.5"
                  stroke="var(--muted-foreground)"
                  strokeWidth="1.3"
                  fill="none"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </marker>
            </defs>

            {/* Left Primary Mount Title */}
            <text
              x="2"
              y={topology.trunkY - 4}
              fill="var(--foreground)"
              fontSize="12"
              fontWeight="500"
            >
              {topology.primaryTitle.slice(0, 12)}
            </text>
            <text x="2" y={topology.trunkY + 11} fill="var(--muted-foreground)" fontSize="10">
              {`${gt("Primary", { $context: "silan topology mount role" })} · ${topology.primaryBranch}`}
            </text>

            {/* Primary Trunk */}
            <line
              x1={topology.trunkStartX}
              y1={topology.trunkY}
              x2={topology.trunkSolidEndX}
              y2={topology.trunkY}
              stroke="var(--foreground)"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
            <line
              x1={topology.trunkSolidEndX}
              y1={topology.trunkY}
              x2={634}
              y2={topology.trunkY}
              stroke="var(--border)"
              strokeWidth="1"
              strokeDasharray="3 3"
            />

            {/* Trunk Commit Anchors */}
            {topology.anchors.map((anchor) => (
              <g key={anchor.sha}>
                <circle
                  cx={anchor.x}
                  cy={topology.trunkY}
                  r={anchor.isHead ? 3.8 : 3.2}
                  fill="var(--foreground)"
                />
                <text
                  x={anchor.x}
                  y={anchor.isHead ? topology.trunkY + 15 : topology.trunkY - 12}
                  textAnchor="middle"
                  fill={anchor.isHead ? "var(--foreground)" : "var(--muted-foreground)"}
                  fontSize="10"
                  fontFamily="var(--font-mono, monospace)"
                >
                  {anchor.shortSha}
                </text>
              </g>
            ))}

            {/* Branch Lanes */}
            {topology.lanes.map((lane) => {
              const selected = selectedFilterKey === lane.filterKey;
              const caption = formatLaneCaption(lane, gt);
              const labelX = lane.nodeX + 14;
              const captionX = Math.min(
                462,
                labelX + Math.max(82, lane.branchLabel.length * 6.6 + 12),
              );

              return (
                <g
                  key={lane.workId}
                  role="button"
                  tabIndex={0}
                  data-silan-topology-lane={lane.branchLabel}
                  data-selected={selected ? "true" : "false"}
                  aria-pressed={selected}
                  onClick={() => handleToggleFilter(lane.filterKey)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      handleToggleFilter(lane.filterKey);
                    }
                  }}
                  className="cursor-pointer outline-none"
                >
                  <rect
                    x={lane.nodeX - 8}
                    y={lane.y - 12}
                    width={Math.max(180, 634 - (lane.nodeX - 8))}
                    height="23"
                    rx="6"
                    fill={
                      selected
                        ? "color-mix(in srgb, var(--foreground) 10%, transparent)"
                        : "transparent"
                    }
                  />

                  {lane.kind === "merged" ? (
                    <>
                      <circle
                        cx={lane.returnX ?? 306}
                        cy={topology.trunkY}
                        r="4.2"
                        fill="var(--color-silan-ok)"
                      />
                      <text
                        x={labelX}
                        y={lane.y + 3.5}
                        fill="var(--color-silan-ok-foreground)"
                        fontSize="11"
                        fontFamily="var(--font-mono, monospace)"
                      >
                        {`${lane.branchLabel} · ${caption}`}
                      </text>
                    </>
                  ) : lane.kind === "readyToMerge" ? (
                    <>
                      <path
                        d={buildMetroBranchPath(lane.baseX, topology.trunkY, lane.nodeX, lane.y)}
                        stroke="var(--color-silan-ok)"
                        strokeWidth="1.25"
                        fill="none"
                      />
                      {lane.returnX !== null ? (
                        <circle
                          cx={lane.returnX}
                          cy={topology.trunkY}
                          r="2.8"
                          fill="var(--color-silan-mist)"
                          stroke="var(--color-silan-ok)"
                          strokeWidth="1.25"
                        />
                      ) : null}
                      <circle cx={lane.nodeX} cy={lane.y} r="3.6" fill="var(--color-silan-ok)" />
                      <text
                        x={labelX}
                        y={lane.y + 3.5}
                        fill="var(--foreground)"
                        fontSize="11"
                        fontFamily="var(--font-mono, monospace)"
                      >
                        {lane.branchLabel}
                      </text>
                      <text
                        x={captionX}
                        y={lane.y + 3.5}
                        fill="var(--color-silan-ok-foreground)"
                        fontSize="11"
                      >
                        {caption}
                      </text>
                    </>
                  ) : lane.kind === "running" ? (
                    <>
                      <path
                        d={buildMetroBranchPath(lane.baseX, topology.trunkY, lane.nodeX, lane.y)}
                        stroke="var(--foreground)"
                        strokeWidth="1.25"
                        fill="none"
                      />
                      <circle
                        cx={lane.nodeX}
                        cy={lane.y}
                        r="6.4"
                        className="text-primary/15"
                        fill="currentColor"
                        stroke="var(--primary)"
                        strokeWidth="1.15"
                      />
                      <circle cx={lane.nodeX} cy={lane.y} r="2.9" fill="var(--primary)" />
                      <text
                        x={labelX}
                        y={lane.y + 3.5}
                        fill="var(--foreground)"
                        fontSize="11"
                        fontFamily="var(--font-mono, monospace)"
                      >
                        {lane.branchLabel}
                      </text>
                      <text
                        x={captionX}
                        y={lane.y + 3.5}
                        fill="var(--muted-foreground)"
                        fontSize="11"
                      >
                        {caption}
                      </text>
                    </>
                  ) : (
                    <>
                      <path
                        d={buildMetroBranchPath(lane.baseX, topology.trunkY, lane.nodeX, lane.y)}
                        stroke="var(--color-silan-ochre)"
                        strokeWidth="1.25"
                        strokeDasharray="4 3"
                        fill="none"
                      />
                      <circle
                        cx={lane.nodeX}
                        cy={lane.y}
                        r="3.5"
                        fill="var(--color-silan-mist)"
                        stroke="var(--color-silan-ochre)"
                        strokeWidth="1.5"
                      />
                      <text
                        x={labelX}
                        y={lane.y + 3.5}
                        fill="var(--foreground)"
                        fontSize="11"
                        fontFamily="var(--font-mono, monospace)"
                      >
                        {lane.branchLabel}
                      </text>
                      <text
                        x={captionX}
                        y={lane.y + 3.5}
                        fill="var(--color-silan-ochre-foreground)"
                        fontSize="11"
                      >
                        {caption}
                      </text>
                    </>
                  )}
                </g>
              );
            })}

            {/* Secondary Spec / Auxiliary Mount Sub-Rail + Vertical SHA-256 Read-Only Snapshot Arrow */}
            {topology.secondaryRail ? (
              <g
                role="button"
                tabIndex={0}
                data-silan-topology-secondary-rail=""
                data-selected={
                  selectedFilterKey === topology.secondaryRail.filterKey ? "true" : "false"
                }
                onClick={() => handleToggleFilter(topology.secondaryRail!.filterKey)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    handleToggleFilter(topology.secondaryRail!.filterKey);
                  }
                }}
                className="cursor-pointer outline-none"
              >
                <text
                  x="2"
                  y={topology.secondaryRail.y - 4}
                  fill="var(--muted-foreground)"
                  fontSize="11.5"
                  fontWeight="500"
                >
                  {topology.secondaryRail.title.slice(0, 12)}
                </text>
                <text
                  x="2"
                  y={topology.secondaryRail.y + 11}
                  fill="var(--muted-foreground)"
                  fontSize="10"
                >
                  {`${gt("Spec mount", { $context: "silan topology mount role" })} · ${topology.secondaryRail.branchLabel}`}
                </text>

                <line
                  x1={topology.trunkStartX}
                  y1={topology.secondaryRail.y}
                  x2={topology.secondaryRail.endX}
                  y2={topology.secondaryRail.y}
                  stroke="var(--muted-foreground)"
                  strokeWidth="1"
                />
                <circle
                  cx={142}
                  cy={topology.secondaryRail.y}
                  r="2.4"
                  fill="var(--muted-foreground)"
                />
                <circle
                  cx={topology.secondaryRail.endX}
                  cy={topology.secondaryRail.y}
                  r="3.2"
                  fill="var(--muted-foreground)"
                />
                {topology.secondaryRail.headShortSha ? (
                  <text
                    x={topology.secondaryRail.endX - 10}
                    y={topology.secondaryRail.y - 8}
                    textAnchor="end"
                    fill="var(--muted-foreground)"
                    fontSize="10"
                    fontFamily="var(--font-mono, monospace)"
                  >
                    {topology.secondaryRail.headShortSha}
                  </text>
                ) : null}

                <line
                  x1={topology.secondaryRail.arrowX}
                  y1={topology.secondaryRail.y - 6}
                  x2={topology.secondaryRail.arrowX}
                  y2={topology.secondaryRail.arrowTargetY}
                  stroke="var(--muted-foreground)"
                  strokeWidth="1.1"
                  strokeDasharray="2.5 2.5"
                  markerEnd={`url(#${markerId})`}
                />
                <text
                  x={topology.secondaryRail.endX + 14}
                  y={topology.secondaryRail.y + 3.5}
                  fill="var(--muted-foreground)"
                  fontSize="11"
                >
                  {topology.secondaryRail.snapshot
                    ? gt("Read-only spec snapshot · SHA-256 {sha}", {
                        sha: topology.secondaryRail.snapshot.shortFingerprint,
                      })
                    : gt("Read-only auxiliary mount")}
                </text>
              </g>
            ) : null}
          </svg>
        </div>
      ) : null}

      {/* Inline Single-Click Git Action Bar (flat inside --mist, zero nested box) */}
      {actionableLane && actionableWork ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs">
          <div className="min-w-0 truncate font-medium text-foreground">
            {actionableLane.workTitle}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {actionableLane.canRebase && canRebasePerm ? (
              <Button
                type="button"
                size="xs"
                variant="secondary"
                data-silan-topology-rebase-btn=""
                disabled={busyWorkId !== null}
                onClick={() => void handleRebase(actionableLane)}
              >
                <T>Sync main into branch</T>
              </Button>
            ) : null}
            {actionableLane.canFastForwardMerge && canMergePerm ? (
              <button
                type="button"
                data-silan-ink-btn="sm"
                data-silan-topology-merge-btn=""
                disabled={busyWorkId !== null}
                onClick={() => void handleFastForwardMerge(actionableLane, actionableWork)}
              >
                <T>Fast-forward merge</T>
              </button>
            ) : null}
            <InlineButton tone="muted" onClick={() => onReviewWork(actionableLane.workId)}>
              <T>Review</T>
            </InlineButton>
          </div>
        </div>
      ) : null}

      {feedback ? (
        <p
          role="status"
          aria-live="polite"
          className={
            feedback.tone === "err"
              ? "mt-2 text-xs text-silan-danger"
              : "mt-2 text-xs text-silan-ok-foreground"
          }
        >
          {feedback.text}
        </p>
      ) : null}
    </section>
  );
}
