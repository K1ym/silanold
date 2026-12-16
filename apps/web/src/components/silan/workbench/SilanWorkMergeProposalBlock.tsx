import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { CheckIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import { extractWorkGitErrorReason, shortGitSha } from "../SilanWorkGitHandoffPanel.logic";
import { InlineButton } from "../../ui/button";
import { observeResize } from "../../../lib/observeResize";
import { cn } from "../../../lib/utils";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import {
  buildLinearMergeCommitChain,
  extractMergeProposalEntries,
  type WorkMergeProposalEntry,
} from "../../../silan/chat/inlineBlocks/workWaveMatrix.logic";

const fallbackDenyAtom = Atom.make(false);

export function SilanWorkMergeProposalList({
  environmentId,
  works,
  onOpenWorkInPanel,
  onRefresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly works: ReadonlyArray<SilanWork>;
  readonly onOpenWorkInPanel: (work: SilanWork) => void;
  readonly onRefresh: () => void;
}) {
  const entries = extractMergeProposalEntries(works);
  if (entries.length === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      {entries.map((entry) => (
        <SilanWorkMergeProposalBlock
          key={`${entry.work.id}:${entry.headCommit}`}
          environmentId={environmentId}
          entry={entry}
          onOpenWorkInPanel={onOpenWorkInPanel}
          onRefresh={onRefresh}
        />
      ))}
    </div>
  );
}

function SilanWorkMergeProposalBlock({
  environmentId,
  entry,
  onOpenWorkInPanel,
  onRefresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry: WorkMergeProposalEntry;
  readonly onOpenWorkInPanel: (work: SilanWork) => void;
  readonly onRefresh: () => void;
}) {
  const gt = useGT();
  const containerRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const [highRiskChecked, setHighRiskChecked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const canMerge = useAtomValue(
    typeof silan.mergeWorkFastForward?.permissionAtom === "function"
      ? silan.mergeWorkFastForward.permissionAtom(environmentId)
      : fallbackDenyAtom,
  );
  const mergeFastForward = useAtomCommand(silan.mergeWorkFastForward, {
    label: "silan-merge-work-fast-forward",
    reportFailure: false,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures merge block container width so the linear SVG commit axis adapts to narrow columns
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const syncWidth = () => {
      const width = el.clientWidth;
      setCompact(width > 0 && width < 440);
    };
    syncWidth();
    return observeResize(el, syncWidth);
  }, []);

  const chain = buildLinearMergeCommitChain({
    entry,
    compact,
    baseLabel: compact
      ? gt("Base", { $context: "silan linear merge commit base" })
      : gt("{branch} base", {
          branch: entry.targetBranch,
          $context: "silan linear merge commit base",
        }),
    midCommitsLabel: gt("{count} commits", {
      count: Math.max(1, entry.aheadCount - 1),
      $context: "silan linear merge intermediate commits",
    }),
  });

  const needsRiskAck = entry.highRiskPaths.length > 0 && !entry.isMerged;
  const lineColor = entry.isMerged ? "var(--color-silan-ok-foreground)" : "var(--foreground)";
  const buttonDisabled =
    entry.isMerged ||
    submitting ||
    !canMerge ||
    entry.behindTarget ||
    (needsRiskAck && !highRiskChecked);

  const handleConfirmMerge = async () => {
    if (buttonDisabled) return;
    setSubmitting(true);
    setErrorMessage(null);
    const result = await mergeFastForward({
      environmentId,
      input: {
        workId: entry.work.id,
        expectedHeadCommit: entry.headCommit,
        targetBranch: entry.targetBranch,
        ...(entry.highRiskPaths.length > 0 && highRiskChecked
          ? { acknowledgeHighRiskPaths: true }
          : {}),
      },
    });
    setSubmitting(false);
    if (result._tag === "Failure") {
      const parsed = extractWorkGitErrorReason(squashAtomCommandFailure(result));
      if (parsed.reason === "notFastForward" || parsed.reason === "targetMoved") {
        setErrorMessage(
          gt("Local {branch} moved ahead. Rebase this branch in the workbench before merging.", {
            branch: entry.targetBranch,
            $context: "silan linear merge error",
          }),
        );
      } else if (parsed.reason === "gateRequired") {
        setErrorMessage(
          gt("A passing gate check on the latest commit is required before fast-forward merge.", {
            $context: "silan linear merge error",
          }),
        );
      } else {
        setErrorMessage(
          parsed.detail ??
            gt("Could not fast-forward merge into {branch}. Open the workbench to inspect.", {
              branch: entry.targetBranch,
              $context: "silan linear merge error",
            }),
        );
      }
      return;
    }
    onRefresh();
  };

  return (
    <section
      ref={containerRef}
      role="region"
      data-silan-merge-proposal={entry.work.id}
      aria-label={gt("Fast-forward merge confirmation", {
        $context: "silan linear merge block aria",
      })}
      className="rounded-xl border border-border/70 bg-silan-mist px-3.5 py-3.5 sm:px-5 sm:py-4"
    >
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2.5">
        <span className="text-sm font-medium whitespace-nowrap text-foreground">
          {entry.isMerged
            ? gt("Merged into local {branch}", {
                branch: entry.targetBranch,
                $context: "silan linear merge block title",
              })
            : gt("Linear fast-forward into local {branch}", {
                branch: entry.targetBranch,
                $context: "silan linear merge block title",
              })}
        </span>
        <span
          className={cn(
            "text-xs whitespace-nowrap tabular-nums",
            entry.behindTarget
              ? "text-silan-ochre-foreground"
              : entry.isMerged
                ? "text-silan-ok-foreground"
                : "text-muted-foreground",
          )}
        >
          {entry.isMerged
            ? gt("{branch} advanced to {sha}", {
                branch: entry.targetBranch,
                sha: shortGitSha(entry.mergedCommit ?? entry.headCommit),
                $context: "silan linear merge status meta",
              })
            : entry.behindTarget
              ? gt("Target branch moved ahead · rebase needed", {
                  $context: "silan linear merge status meta",
                })
              : gt("Linear commit chain · ready to fast-forward", {
                  $context: "silan linear merge status meta",
                })}
        </span>
      </div>

      <div className="my-2.5 w-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <svg
          viewBox={`0 0 ${chain.viewBoxWidth} ${chain.viewBoxHeight}`}
          className="block h-auto w-full"
          aria-label={gt("Linear commit evolution axis", {
            $context: "silan linear merge svg aria",
          })}
        >
          {chain.segments.map((seg) => (
            <line
              key={`seg:${seg.x1}:${seg.x2}`}
              x1={seg.x1}
              y1={chain.cy}
              x2={seg.x2}
              y2={chain.cy}
              stroke={lineColor}
              strokeWidth={1.5}
            />
          ))}
          {chain.nodes.map((node) => (
            <g key={node.key}>
              <text
                x={node.cx}
                y={13}
                textAnchor="middle"
                fontSize={compact ? "9.5" : "10.5"}
                fontWeight={node.kind === "head" ? "500" : "400"}
                fontFamily="var(--font-silan-mono)"
                fill={
                  node.kind === "head" && entry.isMerged
                    ? "var(--color-silan-ok-foreground)"
                    : "var(--foreground)"
                }
              >
                {node.topLabel}
              </text>
              {node.kind === "base" ? (
                <circle
                  cx={node.cx}
                  cy={chain.cy}
                  r={4.8}
                  fill="var(--background)"
                  stroke={lineColor}
                  strokeWidth={1.5}
                />
              ) : node.kind === "head" ? (
                <>
                  <circle
                    cx={node.cx}
                    cy={chain.cy}
                    r={6.8}
                    fill="var(--background)"
                    stroke={lineColor}
                    strokeWidth={1.4}
                  />
                  <circle cx={node.cx} cy={chain.cy} r={3.2} fill={lineColor} />
                </>
              ) : (
                <circle cx={node.cx} cy={chain.cy} r={4.5} fill={lineColor} />
              )}
              <text
                x={node.cx}
                y={53}
                textAnchor="middle"
                fontSize={compact ? "9.5" : "10.5"}
                fontFamily="var(--font-silan-mono)"
                fill="var(--muted-foreground)"
              >
                {node.subLabel}
              </text>
            </g>
          ))}
        </svg>
      </div>

      {needsRiskAck ? (
        <div
          role="checkbox"
          tabIndex={0}
          aria-checked={highRiskChecked}
          data-silan-high-risk-checkbox=""
          onClick={() => setHighRiskChecked((prev) => !prev)}
          onKeyDown={(event) => {
            if (event.key === " " || event.key === "Enter") {
              event.preventDefault();
              setHighRiskChecked((prev) => !prev);
            }
          }}
          className="flex cursor-pointer items-start gap-2.25 border-t border-border/70 pt-3 text-xs leading-5 text-foreground select-none outline-none focus-visible:underline"
        >
          <span
            aria-hidden="true"
            className={cn(
              "mt-0.5 inline-flex size-3.75 shrink-0 items-center justify-center rounded-sm border transition-colors",
              highRiskChecked
                ? "border-foreground bg-foreground text-background"
                : "border-border bg-background text-transparent",
            )}
          >
            <CheckIcon className="size-2.5" strokeWidth={2.4} />
          </span>
          <span className="min-w-0 wrap-anywhere">
            {gt("Reviewed high-risk path changes:", {
              $context: "silan linear merge high risk checkbox",
            })}{" "}
            {entry.highRiskPaths.map((riskPath, idx) => (
              <span key={riskPath}>
                {idx > 0 ? ", " : null}
                <code data-silan-mono="" className="rounded bg-background px-1 py-0.5 text-2xs">
                  {riskPath}
                </code>
              </span>
            ))}
          </span>
        </div>
      ) : null}

      {errorMessage ? (
        <p role="alert" className="mt-2.5 text-xs text-destructive-foreground">
          {errorMessage}
        </p>
      ) : null}

      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3">
        <span className="inline-flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          <span>
            {gt("Advances local {branch} only without pushing to remote", {
              branch: entry.targetBranch,
              $context: "silan linear merge footer note",
            })}
          </span>
          {!entry.isMerged && entry.work.delegation?.result?.status === "userAccepted"
            ? gt("Accepted · Pending merge")
            : null}
          <InlineButton tone="default" onClick={() => onOpenWorkInPanel(entry.work)}>
            <T context="silan linear merge inspect action">View diff in panel</T>
          </InlineButton>
        </span>
        <button
          type="button"
          data-silan-ink-btn="sm"
          disabled={buttonDisabled}
          onClick={() => void handleConfirmMerge()}
        >
          {entry.isMerged
            ? gt("Merged into {branch}", {
                branch: entry.targetBranch,
                $context: "silan linear merge button",
              })
            : submitting
              ? gt("Merging…", { $context: "silan linear merge button" })
              : gt("Confirm fast-forward merge", { $context: "silan linear merge button" })}
        </button>
      </div>
    </section>
  );
}
