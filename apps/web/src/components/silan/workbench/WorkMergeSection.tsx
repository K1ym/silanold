import { WorkMergeFallback } from "../WorkMergeFallback";
import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanWork,
  SilanWorkGitHandoff,
  SilanWorkMergeReceipt,
} from "@t3tools/contracts/silan/work";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { CheckIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../../lib/utils";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import { formatDayAwareTimestamp } from "../../../timestampFormat";
import { PullRequestGlyph } from "../../pullRequest/pullRequestIcons";
import { Button } from "../../ui/button";
import {
  extractWorkGitErrorReason,
  shortGitSha,
  type WorkFastForwardBlockingReason,
  type WorkFastForwardReadiness,
} from "../SilanWorkGitHandoffPanel.logic";
import { SilanLinearCommitRail } from "../viz";
import { markWorktreeReleased, useWorktreeReleased } from "./workbench.logic";

const noPermissionAtom = Atom.make(false);

function formatFastForwardBlockingHint(
  reason: WorkFastForwardBlockingReason | null,
  gt: ReturnType<typeof useGT>,
): string | null {
  switch (reason) {
    case "dirtyWorktree":
      return gt("Worktree has uncommitted changes.");
    case "collectionFailed":
      return gt("Git handoff metadata could not be collected.");
    case "behindTarget":
      return gt("Baseline is behind target branch. Rebase and re-run the gate first.");
    case "gateMissing":
      return gt("Run the gate on this commit to unlock fast-forward merge.");
    case "gateStale":
      return gt("Branch HEAD changed after the last gate run. Re-run the gate to merge.");
    case "gateFailed":
      return gt("Gate failed on this commit. Fix and re-run before merging.");
    case "highRiskUnconfirmed":
      return gt("Confirm all protected high-risk paths above to unlock merge.");
    case "permissionDenied":
      return gt("This connection cannot fast-forward merge work.");
    default:
      return null;
  }
}

export function WorkMergeSection({
  environmentId,
  work,
  gitHandoff,
  mergeReceipt,
  targetBranch,
  acknowledgedHighRiskPaths,
  mergeReadiness,
  busy,
  merging,
  canAcceptWithoutMerge,
  onAcceptWithoutMerge,
  canReturnForChanges,
  onReturnForChanges,
  onToggleHighRiskPath,
  onMergeFastForward,
}: {
  readonly environmentId: EnvironmentId;
  readonly work: SilanWork;
  readonly gitHandoff: SilanWorkGitHandoff;
  readonly mergeReceipt: SilanWorkMergeReceipt | undefined;
  readonly targetBranch: string;
  readonly acknowledgedHighRiskPaths: ReadonlySet<string>;
  readonly mergeReadiness: WorkFastForwardReadiness;
  readonly busy: boolean;
  readonly merging: boolean;
  readonly canAcceptWithoutMerge?: boolean | undefined;
  readonly onAcceptWithoutMerge?: (() => void) | undefined;
  readonly canReturnForChanges?: boolean | undefined;
  readonly onReturnForChanges?: (() => void) | undefined;
  readonly onToggleHighRiskPath: (filePath: string) => void;
  readonly onMergeFastForward: () => void;
}) {
  const gt = useGT();
  const worktreeReleased = useWorktreeReleased(work);
  const canRelease = useAtomValue(
    typeof silan.releaseWorktree?.permissionAtom === "function"
      ? silan.releaseWorktree.permissionAtom(environmentId)
      : noPermissionAtom,
  );
  const releaseWorktree = useAtomCommand(silan.releaseWorktree, {
    label: "releaseWorktree",
    reportFailure: false,
  });
  const [releasing, setReleasing] = useState(false);
  const [releaseError, setReleaseError] = useState<string | null>(null);

  const handleReleaseWorktree = async () => {
    if (releasing || worktreeReleased || !canRelease) return;
    setReleasing(true);
    setReleaseError(null);
    const outcome = await releaseWorktree({
      environmentId,
      input: { workId: work.id },
    });
    setReleasing(false);
    if (AsyncResult.isFailure(outcome)) {
      const { detail } = extractWorkGitErrorReason(squashAtomCommandFailure(outcome));
      setReleaseError(detail ?? gt("Could not release worktree directory."));
      return;
    }
    markWorktreeReleased(work.id);
  };

  const blockingHint = formatFastForwardBlockingHint(mergeReadiness.blockingReason, gt);

  return (
    <div id="sec-merge" className="flex flex-col">
      <div className="mb-3.5 flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="m-0 text-sm font-medium tracking-tight whitespace-nowrap text-foreground">
          <T>High-risk path verification & fast-forward merge</T>
        </h2>
        {gitHandoff.highRiskPaths.length > 0 ? (
          <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
            {gt("{count} protected paths", { count: gitHandoff.highRiskPaths.length })}
          </span>
        ) : (
          <span className="text-xs whitespace-nowrap text-muted-foreground">
            {gt("Target · {branch}", { branch: targetBranch })}
          </span>
        )}
      </div>

      <div className="mb-3 rounded-lg bg-silan-mist px-3 py-2">
        <SilanLinearCommitRail
          trailingDashed={!mergeReceipt && !mergeReadiness.allowed}
          ariaLabel={gt("Commit progression into {branch}", { branch: targetBranch })}
          nodes={[
            {
              id: "base",
              label: `${targetBranch} (${shortGitSha(gitHandoff.baseCommit)})`,
              status: "base",
              tone: "neutral",
            },
            ...(gitHandoff.aheadCount > 1
              ? [
                  {
                    id: "mid",
                    label: gt("{count} commits", { count: gitHandoff.aheadCount - 1 }),
                    status: "commit" as const,
                    tone: "neutral" as const,
                  },
                ]
              : []),
            {
              id: "head",
              label: shortGitSha(gitHandoff.headCommit),
              status: "head",
              tone: mergeReceipt ? "ok" : mergeReadiness.allowed ? "cobalt" : "ochre",
            },
            {
              id: "target",
              label: mergeReceipt
                ? gt("Merged into {branch}", { branch: targetBranch })
                : gt("Merge into {branch}", { branch: targetBranch }),
              status: "target",
              tone: mergeReceipt ? "ok" : mergeReadiness.allowed ? "cobalt" : "neutral",
            },
          ]}
        />
      </div>

      {mergeReceipt ? (
        <div
          data-silan-git-merge-receipt=""
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/75 bg-silan-mist px-3.5 py-3 text-xs"
        >
          <div className="flex flex-wrap items-center gap-2">
            <PullRequestGlyph.merged
              aria-hidden="true"
              className="size-3.5 shrink-0 text-silan-ok-foreground"
            />
            <span className="font-medium text-foreground">
              {gt("Merged into {branch}", { branch: mergeReceipt.targetBranch })}
            </span>
            <span data-silan-mono="" className="text-muted-foreground">
              {shortGitSha(mergeReceipt.mergedCommit)}
            </span>
            <span className="text-muted-foreground">
              · {formatDayAwareTimestamp(mergeReceipt.mergedAt, "locale")}
            </span>
          </div>

          {work.resource.kind === "projectWorktree" ? (
            worktreeReleased ? (
              <span className="text-muted-foreground">
                <T>Isolated worktree released</T>
              </span>
            ) : canRelease ? (
              <Button
                type="button"
                size="xs"
                variant="secondary"
                disabled={releasing || busy}
                onClick={() => void handleReleaseWorktree()}
              >
                {releasing ? <T>Releasing…</T> : <T>Release worktree</T>}
              </Button>
            ) : null
          ) : null}
        </div>
      ) : (
        <>
          <WorkMergeFallback work={work} />
          {gitHandoff.highRiskPaths.length > 0 ? (
            <div data-silan-git-high-risk="" className="mb-4 flex flex-col gap-2.5">
              {gitHandoff.highRiskPaths.map((filePath) => {
                const checked = acknowledgedHighRiskPaths.has(filePath);
                return (
                  <div
                    key={filePath}
                    role="checkbox"
                    tabIndex={0}
                    aria-checked={checked}
                    data-silan-high-risk-checkbox={filePath}
                    onClick={() => {
                      if (!busy) onToggleHighRiskPath(filePath);
                    }}
                    onKeyDown={(event) => {
                      if ((event.key === " " || event.key === "Enter") && !busy) {
                        event.preventDefault();
                        onToggleHighRiskPath(filePath);
                      }
                    }}
                    className={cn(
                      "flex cursor-pointer items-start gap-2.5 text-xs leading-relaxed select-none outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      checked ? "text-foreground" : "text-muted-foreground",
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "mt-0.5 inline-flex size-[15px] shrink-0 items-center justify-center rounded-sm border transition-colors duration-120 ease-(--silan-ease-out)",
                        checked
                          ? "border-foreground bg-foreground text-background"
                          : "border-border bg-background text-transparent",
                      )}
                    >
                      <CheckIcon className="size-2.5" strokeWidth={2.4} />
                    </span>
                    <span>
                      {gt("Reviewed protected path {path}", {
                        path: filePath,
                      })}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <span data-silan-git-merge-hint="" className="text-xs text-muted-foreground">
              {blockingHint ??
                gt("All checks passed. Ready for linear fast-forward into {branch}.", {
                  branch: targetBranch,
                })}
            </span>

            <div className="flex flex-wrap items-center gap-2">
              {canReturnForChanges && onReturnForChanges ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  disabled={busy}
                  onClick={onReturnForChanges}
                >
                  <T>Return for changes</T>
                </Button>
              ) : null}
              {canAcceptWithoutMerge && onAcceptWithoutMerge ? (
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  disabled={busy}
                  onClick={onAcceptWithoutMerge}
                >
                  <T>Accept (keep on branch)</T>
                </Button>
              ) : null}
              <button
                type="button"
                data-silan-ink-btn="sm"
                data-silan-merge-ff-btn=""
                disabled={!mergeReadiness.allowed}
                onClick={onMergeFastForward}
              >
                {merging
                  ? gt("Merging…")
                  : gt("Fast-forward merge {branch}", { branch: targetBranch })}
              </button>
            </div>
          </div>
        </>
      )}

      {releaseError ? (
        <p role="alert" className="mt-2 text-xs text-destructive-foreground">
          {releaseError}
        </p>
      ) : null}
    </div>
  );
}
