import { WorkMergeFallback } from "./WorkMergeFallback";
import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanCredentialId } from "@t3tools/contracts/silan/credentials";
import { SILAN_WORK_DIFF_DEFAULT_MAX_BYTES, type SilanWork } from "@t3tools/contracts/silan/work";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { useState, type FormEvent } from "react";

import { cn } from "../../lib/utils";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Button } from "../ui/button";
import {
  SilanWorkGitDiffPreviewSection,
  SilanWorkGitGateSection,
  type DiffPreviewState,
} from "./SilanWorkGitHandoffDiffAndGate";
import {
  evaluateWorkFastForwardMergeReadiness,
  extractWorkGitErrorReason,
  isWorkBehindTarget,
  parseGateTargetPaths,
  resolveWorkGateStatus,
  selectEligibleWorkGateCredentials,
  shortGitSha,
  type WorkFastForwardBlockingReason,
} from "./SilanWorkGitHandoffPanel.logic";
import { markWorktreeReleased, useWorktreeReleased } from "./workbench/workbench.logic";

const noPermissionAtom = Atom.make(false);
const emptyCredentialsAtom = Atom.make(
  AsyncResult.initial<{ readonly credentials: readonly [] }, never>(),
);

export function formatWorkGitFailure(failure: unknown, gt: ReturnType<typeof useGT>): string {
  const { reason, detail } = extractWorkGitErrorReason(failure);
  switch (reason) {
    case "accessDenied":
      return gt("This connection does not have permission for this Git action.");
    case "needsRebase":
      return gt("The target branch moved forward. Rebase onto target and re-run the gate first.");
    case "rebaseConflict":
      return gt("Rebase hit merge conflicts and rolled back cleanly.");
    case "dirtyWorktree":
      return gt("The worktree or target repository has uncommitted changes.");
    case "gateReceiptRequired":
      return gt("A passing gate receipt for this exact commit is required before merging.");
    case "highRiskPathConfirmationRequired":
      return gt("Confirm every protected high-risk path before fast-forward merging.");
    case "headCommitMismatch":
      return gt("The branch HEAD changed. Refresh and review the latest commit.");
    case "gitHandoffUnavailable":
      return gt("Git handoff metadata is unavailable for this task.");
    case "mergeFailed":
      return detail ?? gt("Local fast-forward merge could not be completed.");
    default:
      return detail ?? gt("Could not complete this Git action. Try again.");
  }
}

function formatBlockingHint(
  reason: WorkFastForwardBlockingReason | null,
  gt: ReturnType<typeof useGT>,
): string | null {
  switch (reason) {
    case "dirtyWorktree":
      return gt("Worktree has uncommitted changes.");
    case "collectionFailed":
      return gt("Git handoff collection failed.");
    case "behindTarget":
      return gt("Baseline is behind target branch. Rebase before merging.");
    case "gateMissing":
      return gt("Run the host gate on this commit to unlock fast-forward merge.");
    case "gateStale":
      return gt("Branch commit changed after the last gate run. Re-run the gate to merge.");
    case "gateFailed":
      return gt("Host gate failed on this commit. Fix and re-run before merging.");
    case "highRiskUnconfirmed":
      return gt("Confirm all protected high-risk paths above to unlock merge.");
    case "permissionDenied":
      return gt("This connection cannot fast-forward merge work.");
    default:
      return null;
  }
}

export function SilanWorkGitHandoffPanel({
  environmentId,
  work,
  compact = false,
  onWorkUpdated,
  canAcceptWithoutMerge = false,
  onAcceptWithoutMerge,
  canReturnForChanges = false,
  onReturnForChanges,
  externalBusy = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly work: SilanWork;
  readonly compact?: boolean | undefined;
  readonly onWorkUpdated?: ((updated: SilanWork) => void) | undefined;
  readonly canAcceptWithoutMerge?: boolean | undefined;
  readonly onAcceptWithoutMerge?: (() => void) | undefined;
  readonly canReturnForChanges?: boolean | undefined;
  readonly onReturnForChanges?: (() => void) | undefined;
  readonly externalBusy?: boolean | undefined;
}) {
  const gt = useGT();
  const [localWork, setLocalWork] = useState<SilanWork | null>(null);
  const effectiveWork =
    localWork && localWork.id === work.id && localWork.revision >= work.revision ? localWork : work;

  const gitHandoff = effectiveWork.delegation?.result?.gitHandoff;
  const gateReceipts = effectiveWork.delegation?.result?.verification?.gateReceipts;
  const mergeReceipt = effectiveWork.delegation?.result?.mergeReceipt;
  const worktreeReleased = useWorktreeReleased(effectiveWork);

  const canReadDiff = useAtomValue(
    typeof silan.readWorkDiff?.permissionAtom === "function"
      ? silan.readWorkDiff.permissionAtom(environmentId)
      : noPermissionAtom,
  );
  const canRunGate = useAtomValue(
    typeof silan.runWorkGate?.permissionAtom === "function"
      ? silan.runWorkGate.permissionAtom(environmentId)
      : noPermissionAtom,
  );
  const canRebase = useAtomValue(
    typeof silan.rebaseWork?.permissionAtom === "function"
      ? silan.rebaseWork.permissionAtom(environmentId)
      : noPermissionAtom,
  );
  const canMerge = useAtomValue(
    typeof silan.mergeWorkFastForward?.permissionAtom === "function"
      ? silan.mergeWorkFastForward.permissionAtom(environmentId)
      : noPermissionAtom,
  );
  const canReleaseWorktree = useAtomValue(
    typeof silan.releaseWorktree?.permissionAtom === "function"
      ? silan.releaseWorktree.permissionAtom(environmentId)
      : noPermissionAtom,
  );

  const credentialsResult = useAtomValue(
    typeof silan.credentialsAtom === "function"
      ? silan.credentialsAtom(environmentId)
      : emptyCredentialsAtom,
  );
  const eligibleCredentials = AsyncResult.isSuccess(credentialsResult)
    ? selectEligibleWorkGateCredentials(
        credentialsResult.value.credentials,
        effectiveWork.spaceId ?? null,
      )
    : [];

  const readWorkDiff = useAtomCommand(silan.readWorkDiff, {
    label: "readWorkDiff",
    reportFailure: false,
  });
  const runWorkGate = useAtomCommand(silan.runWorkGate, {
    label: "runWorkGate",
    reportFailure: false,
  });
  const rebaseWork = useAtomCommand(silan.rebaseWork, {
    label: "rebaseWork",
    reportFailure: false,
  });
  const mergeWorkFastForward = useAtomCommand(silan.mergeWorkFastForward, {
    label: "mergeWorkFastForward",
    reportFailure: false,
  });
  const releaseWorktree = useAtomCommand(
    silan.releaseWorktree ?? ({ label: "releaseWorktree" } as never),
    {
      label: "releaseWorktree",
      reportFailure: false,
    },
  );

  const [diffOpen, setDiffOpen] = useState(false);
  const [diffState, setDiffState] = useState<DiffPreviewState | null>(null);
  const [gateLogExpanded, setGateLogExpanded] = useState(false);
  const [gateFormOpen, setGateFormOpen] = useState(false);
  const [gateScriptPath, setGateScriptPath] = useState("");
  const [gateKind, setGateKind] = useState("hostGate");
  const [gateTargetsRaw, setGateTargetsRaw] = useState("");
  const [selectedCredentialIds, setSelectedCredentialIds] = useState<
    ReadonlyArray<SilanCredentialId>
  >([]);
  const [lastGateDurationMs, setLastGateDurationMs] = useState<number | null>(null);

  const [confirmedHighRiskByHead, setConfirmedHighRiskByHead] = useState<{
    readonly headCommit: string;
    readonly paths: ReadonlyArray<string>;
  }>({ headCommit: "", paths: [] });

  const [pendingAction, setPendingAction] = useState<
    "gate" | "rebase" | "merge" | "release" | null
  >(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [rebaseConflicts, setRebaseConflicts] = useState<ReadonlyArray<string>>([]);

  if (!gitHandoff) return null;

  const behindTarget = isWorkBehindTarget(gitHandoff, diffState);
  const gateStatus = resolveWorkGateStatus(gitHandoff, gateReceipts);
  const acknowledgedHighRiskSet = new Set(
    confirmedHighRiskByHead.headCommit === gitHandoff.headCommit
      ? confirmedHighRiskByHead.paths
      : [],
  );
  const highRiskSet = new Set(gitHandoff.highRiskPaths);
  const busy = externalBusy || pendingAction !== null;

  const mergeReadiness = evaluateWorkFastForwardMergeReadiness({
    gitHandoff,
    mergeReceipt,
    gateStatus,
    acknowledgedHighRiskPaths: acknowledgedHighRiskSet,
    hasMergePermission: canMerge,
    busy,
    behindTarget,
  });
  const blockingHint = formatBlockingHint(mergeReadiness.blockingReason, gt);

  const toggleHighRiskPath = (filePath: string) => {
    const base =
      confirmedHighRiskByHead.headCommit === gitHandoff.headCommit
        ? confirmedHighRiskByHead.paths
        : [];
    const next = base.includes(filePath)
      ? base.filter((entry) => entry !== filePath)
      : [...base, filePath];
    setConfirmedHighRiskByHead({ headCommit: gitHandoff.headCommit, paths: next });
  };

  const toggleGateCredential = (credentialId: SilanCredentialId) => {
    setSelectedCredentialIds((prev) =>
      prev.includes(credentialId)
        ? prev.filter((id) => id !== credentialId)
        : prev.length < 8
          ? [...prev, credentialId]
          : prev,
    );
  };

  const loadDiffPage = async (options: {
    readonly pathPrefix: string | null;
    readonly cursor?: string | null;
    readonly append?: boolean;
  }) => {
    if (!canReadDiff) return;
    setDiffOpen(true);
    setDiffState((prev) => ({
      pathPrefix: options.pathPrefix,
      diffText: options.append && prev ? prev.diffText : "",
      loadedBytes: options.append && prev ? prev.loadedBytes : 0,
      totalBytes: options.append && prev ? prev.totalBytes : 0,
      nextCursor: options.append && prev ? prev.nextCursor : null,
      truncated: options.append && prev ? prev.truncated : false,
      loading: true,
      error: null,
      behindTarget: prev?.behindTarget,
      targetHeadCommit: prev?.targetHeadCommit,
    }));

    const outcome = await readWorkDiff({
      environmentId,
      input: {
        workId: effectiveWork.id,
        baseCommit: gitHandoff.baseCommit,
        headCommit: gitHandoff.headCommit,
        ...(options.pathPrefix ? { pathPrefix: options.pathPrefix } : {}),
        ...(options.cursor ? { cursor: options.cursor } : {}),
        maxBytes: SILAN_WORK_DIFF_DEFAULT_MAX_BYTES,
      },
    });
    if (AsyncResult.isFailure(outcome)) {
      const failure = squashAtomCommandFailure(outcome);
      setDiffState((prev) => ({
        pathPrefix: options.pathPrefix,
        diffText: prev?.diffText ?? "",
        loadedBytes: prev?.loadedBytes ?? 0,
        totalBytes: prev?.totalBytes ?? 0,
        nextCursor: prev?.nextCursor ?? null,
        truncated: prev?.truncated ?? false,
        loading: false,
        error: formatWorkGitFailure(failure, gt),
      }));
      return;
    }

    const page = outcome.value;
    setDiffState((prev) => ({
      pathPrefix: options.pathPrefix,
      diffText: options.append && prev ? `${prev.diffText}${page.diff}` : page.diff,
      loadedBytes: page.byteOffset + page.byteLength,
      totalBytes: page.totalBytes,
      nextCursor: page.nextCursor,
      truncated: page.truncated,
      loading: false,
      error: null,
      behindTarget: page.behindTarget,
      targetHeadCommit: page.targetHeadCommit,
    }));
  };

  const handleToggleDiff = () => {
    if (diffOpen) {
      setDiffOpen(false);
      return;
    }
    if (diffState && !diffState.error && diffState.pathPrefix === null) {
      setDiffOpen(true);
      return;
    }
    void loadDiffPage({ pathPrefix: null });
  };

  const handleRunGate = async (event?: FormEvent) => {
    event?.preventDefault();
    const trimmedScript = event ? gateScriptPath.trim() : "";
    if (busy || !canRunGate) return;
    setPendingAction("gate");
    setActionError(null);
    setActionNotice(null);
    setRebaseConflicts([]);

    const outcome = await runWorkGate({
      environmentId,
      input: {
        workId: effectiveWork.id,
        headCommit: gitHandoff.headCommit,
        kind: trimmedScript ? gateKind.trim() || "hostGate" : "explicit-gate",
        ...(trimmedScript ? { scriptPath: trimmedScript } : {}),
        targetPaths: trimmedScript ? parseGateTargetPaths(gateTargetsRaw) : [],
        ...(trimmedScript && selectedCredentialIds.length > 0
          ? { credentialIds: [...selectedCredentialIds] }
          : {}),
      },
    });
    setPendingAction(null);
    if (AsyncResult.isFailure(outcome)) {
      setActionError(formatWorkGitFailure(squashAtomCommandFailure(outcome), gt));
      return;
    }
    setLastGateDurationMs(outcome.value.durationMs);
    setLocalWork(outcome.value.work);
    onWorkUpdated?.(outcome.value.work);
    setGateFormOpen(false);
    setActionNotice(
      outcome.value.receipt.allPassed
        ? gt("Host gate passed on {sha}.", {
            sha: shortGitSha(outcome.value.receipt.headCommit),
          })
        : gt("Host gate failed with exit code {code}.", {
            code: outcome.value.receipt.exitCode,
          }),
    );
  };

  const handleRebase = async () => {
    if (busy || !canRebase) return;
    setPendingAction("rebase");
    setActionError(null);
    setActionNotice(null);
    setRebaseConflicts([]);

    const outcome = await rebaseWork({
      environmentId,
      input: { workId: effectiveWork.id },
    });
    setPendingAction(null);
    if (AsyncResult.isFailure(outcome)) {
      setActionError(formatWorkGitFailure(squashAtomCommandFailure(outcome), gt));
      return;
    }
    setLocalWork(outcome.value.work);
    onWorkUpdated?.(outcome.value.work);
    if (outcome.value.status === "conflict") {
      setRebaseConflicts(outcome.value.conflictFiles);
      setActionError(
        outcome.value.abortedCleanly
          ? gt(
              "Rebase onto {branch} hit conflicts and was aborted cleanly. Resolve conflicts in the branch before retrying.",
              { branch: outcome.value.targetBranch },
            )
          : gt("Rebase onto {branch} hit conflicts.", { branch: outcome.value.targetBranch }),
      );
      return;
    }
    setDiffState(null);
    setActionNotice(
      gt("Rebased onto {branch} at {sha}. Re-run the host gate on the new commit before merging.", {
        branch: outcome.value.targetBranch,
        sha: shortGitSha(outcome.value.headCommit),
      }),
    );
  };

  const handleMergeFastForward = async () => {
    if (!mergeReadiness.allowed) return;
    setPendingAction("merge");
    setActionError(null);
    setActionNotice(null);
    setRebaseConflicts([]);

    const outcome = await mergeWorkFastForward({
      environmentId,
      input: {
        workId: effectiveWork.id,
        expectedHeadCommit: gitHandoff.headCommit,
        ...(gitHandoff.highRiskPaths.length > 0 ? { acknowledgeHighRiskPaths: true } : {}),
      },
    });
    setPendingAction(null);
    if (AsyncResult.isFailure(outcome)) {
      setActionError(formatWorkGitFailure(squashAtomCommandFailure(outcome), gt));
      return;
    }
    if (outcome.value?.work) {
      setLocalWork(outcome.value.work);
      onWorkUpdated?.(outcome.value.work);
    }
    setActionNotice(
      gt("Fast-forward merged {sha} into {branch}.", {
        sha: shortGitSha(outcome.value?.mergedCommit ?? gitHandoff.headCommit),
        branch: outcome.value?.targetBranch ?? effectiveWork.baseRef ?? "main",
      }),
    );
  };

  const handleReleaseWorktree = async () => {
    if (busy || !canReleaseWorktree || worktreeReleased) return;
    setPendingAction("release");
    setActionError(null);
    const outcome = await releaseWorktree({
      environmentId,
      input: { workId: effectiveWork.id },
    });
    setPendingAction(null);
    if (AsyncResult.isFailure(outcome)) {
      setActionError(formatWorkGitFailure(squashAtomCommandFailure(outcome), gt));
      return;
    }
    markWorktreeReleased(effectiveWork.id);
  };

  return (
    <section
      data-silan-git-handoff-panel=""
      className={cn(
        "flex flex-col gap-3 rounded-xl border border-border/75 bg-silan-mist text-xs",
        compact ? "p-3" : "p-3.5",
      )}
    >
      <div
        data-silan-mono=""
        className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums"
      >
        <span className="font-medium text-foreground">
          {gitHandoff.branch ?? gt("Detached HEAD")}
        </span>
        <span>·</span>
        <span>
          {shortGitSha(gitHandoff.baseCommit)}..{shortGitSha(gitHandoff.headCommit)}
        </span>
        <span>·</span>
        <span>
          {gt("{count, plural, one {# file} other {# files}}", {
            count: gitHandoff.diffStat.filesChanged,
          })}
        </span>
        <span className="text-silan-ok-foreground">+{gitHandoff.diffStat.insertions}</span>
        <span className="text-destructive-foreground">−{gitHandoff.diffStat.deletions}</span>
        {gitHandoff.dirtyWorktree ? (
          <>
            <span>·</span>
            <span className="text-silan-ochre-foreground">
              {gt("Dirty worktree ({count})", { count: gitHandoff.uncommittedCount })}
            </span>
          </>
        ) : null}
      </div>

      {!mergeReceipt && behindTarget ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
          <span className="inline-flex items-center gap-1.5 text-foreground">
            <i className="inline-block size-1.5 shrink-0 rounded-full bg-silan-ochre" />
            <span>
              <T>Baseline is behind the target branch. Rebase before merging.</T>
            </span>
          </span>
          {canRebase ? (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={busy}
              onClick={() => void handleRebase()}
            >
              <RefreshCwIcon className="size-3" aria-hidden="true" />
              <span>
                {pendingAction === "rebase" ? gt("Rebasing…") : gt("Sync main into branch")}
              </span>
            </Button>
          ) : null}
        </div>
      ) : null}

      {mergeReceipt ? (
        <div
          data-silan-git-merge-receipt=""
          className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs"
        >
          <div className="flex flex-wrap items-center gap-2">
            <PullRequestGlyph.merged
              aria-hidden="true"
              className="size-3.5 shrink-0 text-silan-ok-foreground"
            />
            <span className="font-medium text-foreground">
              {gt("Merged into {branch}", { branch: mergeReceipt.targetBranch })}
            </span>
            <span data-silan-mono="" className="text-2xs text-muted-foreground">
              {shortGitSha(mergeReceipt.mergedCommit)}
            </span>
            <span className="text-2xs text-muted-foreground">
              · {formatDayAwareTimestamp(mergeReceipt.mergedAt, "locale")}
            </span>
          </div>
          {effectiveWork.resource.kind === "projectWorktree" ? (
            worktreeReleased ? (
              <span className="text-2xs text-muted-foreground">
                <T>Worktree released</T>
              </span>
            ) : canReleaseWorktree ? (
              <Button
                type="button"
                size="xs"
                variant="secondary"
                disabled={busy}
                onClick={() => void handleReleaseWorktree()}
              >
                {pendingAction === "release" ? <T>Releasing…</T> : <T>Release worktree</T>}
              </Button>
            ) : null
          ) : null}
        </div>
      ) : null}

      <SilanWorkGitDiffPreviewSection
        changedEntries={gitHandoff.changedEntries}
        highRiskSet={highRiskSet}
        compact={compact}
        canReadDiff={canReadDiff}
        diffOpen={diffOpen}
        diffState={diffState}
        onToggleDiff={handleToggleDiff}
        onLoadDiffPage={(options) => void loadDiffPage(options)}
      />

      <SilanWorkGitGateSection
        gateStatus={gateStatus}
        lastGateDurationMs={lastGateDurationMs}
        isMerged={Boolean(mergeReceipt)}
        canRunGate={canRunGate}
        busy={busy}
        runningGate={pendingAction === "gate"}
        gateLogExpanded={gateLogExpanded}
        onToggleGateLog={() => setGateLogExpanded((prev) => !prev)}
        gateFormOpen={gateFormOpen}
        onRunDefault={() => void handleRunGate()}
        onToggleGateForm={() => setGateFormOpen((prev) => !prev)}
        gateScriptPath={gateScriptPath}
        onChangeGateScriptPath={setGateScriptPath}
        gateKind={gateKind}
        onChangeGateKind={setGateKind}
        gateTargetsRaw={gateTargetsRaw}
        onChangeGateTargetsRaw={setGateTargetsRaw}
        eligibleCredentials={eligibleCredentials}
        selectedCredentialIds={selectedCredentialIds}
        onToggleCredential={toggleGateCredential}
        onSubmitGate={(event) => void handleRunGate(event)}
      />

      {!mergeReceipt && gitHandoff.highRiskPaths.length > 0 ? (
        <div data-silan-git-high-risk="" className="space-y-2 border-t border-border/60 pt-2.5">
          <div className="flex items-center gap-1.5 font-medium text-foreground">
            <i className="inline-block size-1.5 shrink-0 rounded-full bg-silan-ochre" />
            <span>
              <T>Protected high-risk paths require manual review before merging</T>
            </span>
          </div>
          <div className="space-y-1.5">
            {gitHandoff.highRiskPaths.map((filePath) => {
              const checked = acknowledgedHighRiskSet.has(filePath);
              return (
                <label
                  key={filePath}
                  className="flex cursor-pointer items-center gap-2 text-xs text-foreground"
                >
                  <input
                    type="checkbox"
                    data-silan-high-risk-checkbox={filePath}
                    checked={checked}
                    disabled={busy}
                    onChange={() => toggleHighRiskPath(filePath)}
                  />
                  <span data-silan-mono="" className="wrap-anywhere">
                    {filePath}
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      ) : null}

      {actionError ? (
        <div role="alert" className="space-y-1 text-xs text-destructive-foreground">
          <p>{actionError}</p>
          {rebaseConflicts.length > 0 ? (
            <ul className="list-disc ps-4">
              {rebaseConflicts.map((file) => (
                <li key={file} data-silan-mono="" className="text-2xs">
                  {file}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {actionNotice ? <p className="text-xs text-muted-foreground">{actionNotice}</p> : null}

      {!mergeReceipt ? (
        <div className="space-y-1.5 border-t border-border/60 pt-2.5">
          <WorkMergeFallback work={effectiveWork} />
          {blockingHint ? (
            <p data-silan-git-merge-hint="" className="text-2xs text-muted-foreground">
              {blockingHint}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {canRebase && !behindTarget ? (
              <Button
                type="button"
                size="xs"
                variant="secondary"
                disabled={busy}
                onClick={() => void handleRebase()}
              >
                <RefreshCwIcon className="size-3" aria-hidden="true" />
                <span>
                  {pendingAction === "rebase" ? gt("Rebasing…") : gt("Sync main into branch")}
                </span>
              </Button>
            ) : null}

            <div className="ms-auto flex flex-wrap items-center gap-2">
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
                onClick={() => void handleMergeFastForward()}
              >
                {pendingAction === "merge" ? gt("Merging…") : gt("Accept & fast-forward merge")}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
