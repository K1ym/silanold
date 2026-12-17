import { useAtomValue } from "@effect/atom-react";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { SilanBotId, SilanBotRosterEntry } from "@t3tools/contracts/silan/bots";
import type { SilanConversationId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { useState } from "react";

import { PullRequestGlyph } from "../../components/pullRequest/pullRequestIcons";
import { SilanWorkGitHandoffPanel } from "../../components/silan/SilanWorkGitHandoffPanel";
import {
  isWorkResultReviewable,
  resolveWorkGateStatus,
  shortGitSha,
} from "../../components/silan/SilanWorkGitHandoffPanel.logic";
import { Button, InlineButton } from "../../components/ui/button";
import { useNowSecond } from "../../hooks/useNowSecond";
import { cn, randomUUID } from "../../lib/utils";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { WorkProgressNotice } from "../chat/stream/SilanWorkNotices";
import { formatWorkRunnerName } from "../chat/thinking/WorkApproval.logic";
import type { SilanListTruncation } from "../shell/silanListTruncation.logic";
import { SilanListTruncationNotice } from "../shell/SilanListTruncationNotice";
import {
  isAcceptedButUnmerged,
  resolveSpaceWorkRowStatus,
  type SpaceLiveWorksPartition,
} from "./silanSpaceLiveWorks.logic";
import { extractWorkSpecSnapshots } from "./silanSpaceTopology.logic";
import { SilanWorkCleanupAction } from "./SilanWorkCleanupAction";

const noPermissionAtom = Atom.make(false);

function RunningDuration({ startedAt }: { readonly startedAt: string }) {
  const now = useNowSecond();
  const startMs = Date.parse(startedAt);
  if (!Number.isFinite(startMs)) return null;
  return <span data-silan-mono="">{formatDuration(Math.max(0, now - startMs))}</span>;
}

function DiffProportionMicro({
  insertions,
  deletions,
}: {
  readonly insertions: number;
  readonly deletions: number;
}) {
  if (insertions <= 0 && deletions <= 0) return null;
  const total = Math.max(1, insertions + deletions);
  const addPct = Math.round((insertions / total) * 100);
  const delPct = Math.max(0, 100 - addPct);

  return (
    <span
      data-silan-diff-micro=""
      data-silan-mono=""
      className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap tabular-nums"
    >
      <span className="text-silan-ok-foreground">+{insertions}</span>
      <span className="text-silan-danger">−{deletions}</span>
      <span
        aria-hidden="true"
        className="inline-flex h-1 w-9 gap-px overflow-hidden rounded-xs bg-border/60"
      >
        {addPct > 0 ? (
          <span className="h-full bg-silan-ok" style={{ width: `${addPct}%` }} />
        ) : null}
        {delPct > 0 ? (
          <span className="h-full bg-silan-danger" style={{ width: `${delPct}%` }} />
        ) : null}
      </span>
    </span>
  );
}

export function SilanSpaceLiveWorksSection({
  environmentId,
  spaceId,
  partition,
  botsById,
  selectedTopologyFilterKey = null,
  focusedWorkId = null,
  onClearTopologyFilter,
  onOpenTopic,
  onOpenInboxForSpace,
  onWorksChanged,
  truncation = null,
}: {
  readonly environmentId: EnvironmentId;
  readonly spaceId: SilanSpaceId;
  readonly partition: SpaceLiveWorksPartition;
  readonly botsById: ReadonlyMap<SilanBotId, SilanBotRosterEntry>;
  readonly selectedTopologyFilterKey?: string | null;
  readonly focusedWorkId?: SilanWorkId | null;
  readonly onClearTopologyFilter?: (() => void) | undefined;
  readonly onOpenTopic: (conversationId: SilanConversationId) => void;
  readonly onOpenInboxForSpace: (spaceId: SilanSpaceId) => void;
  readonly onWorksChanged: () => void;
  readonly truncation?: SilanListTruncation | null;
}) {
  const gt = useGT();
  const [manualExpandedWorkId, setManualExpandedWorkId] = useState<SilanWorkId | null>(null);
  const [decisionBusyWorkId, setDecisionBusyWorkId] = useState<SilanWorkId | null>(null);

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

  const acceptWork = useAtomCommand(silan.acceptWork, { reportFailure: false });
  const rejectWork = useAtomCommand(silan.rejectWork, { reportFailure: false });
  const rebaseWork = useAtomCommand(silan.rebaseWork, { reportFailure: false });
  const mergeWorkFastForward = useAtomCommand(silan.mergeWorkFastForward, {
    reportFailure: false,
  });

  const expandedWorkId = manualExpandedWorkId ?? focusedWorkId;
  const totalCount =
    partition.running.length + partition.attention.length + partition.recentlyMergedOrDone.length;

  const matchesFilter = (work: SilanWork): boolean => {
    if (!selectedTopologyFilterKey) return true;
    if (selectedTopologyFilterKey === "spec-rail") {
      return extractWorkSpecSnapshots(work).length > 0;
    }
    return work.id === selectedTopologyFilterKey;
  };

  const describeActor = (work: SilanWork): string => {
    const bot = work.botId ? botsById.get(work.botId) : undefined;
    if (bot) {
      const model = work.delegation?.actualModel ?? work.delegation?.model;
      return model ? `${bot.name} · ${model}` : bot.name;
    }
    if (work.delegation) {
      const runner = formatWorkRunnerName(work.delegation.instanceId);
      return `${runner} · ${work.delegation.actualModel ?? work.delegation.model}`;
    }
    return "Silan";
  };

  const handleFallbackDecision = async (work: SilanWork, action: "accept" | "reject") => {
    if (!work.delegation || decisionBusyWorkId !== null) return;
    setDecisionBusyWorkId(work.id);
    const input = {
      conversationId: work.conversationId,
      workId: work.id,
      expectedRevision: work.revision,
      commandId: CommandId.make(randomUUID()),
      attempt: work.delegation.attempt,
    };
    if (action === "accept") {
      await acceptWork({ environmentId, input });
    } else {
      await rejectWork({ environmentId, input });
    }
    setDecisionBusyWorkId(null);
    onWorksChanged();
  };

  const handleQuickRebase = async (work: SilanWork) => {
    if (decisionBusyWorkId !== null || !canRebasePerm) return;
    setDecisionBusyWorkId(work.id);
    const outcome = await rebaseWork({
      environmentId,
      input: { workId: work.id },
    });
    setDecisionBusyWorkId(null);
    if (AsyncResult.isSuccess(outcome)) {
      onWorksChanged();
    } else {
      setManualExpandedWorkId(work.id);
    }
  };

  const handleQuickFastForward = async (work: SilanWork) => {
    const gitHandoff = work.delegation?.result?.gitHandoff;
    if (!gitHandoff || decisionBusyWorkId !== null || !canMergePerm) return;
    setDecisionBusyWorkId(work.id);
    const outcome = await mergeWorkFastForward({
      environmentId,
      input: {
        workId: work.id,
        expectedHeadCommit: gitHandoff.headCommit,
      },
    });
    setDecisionBusyWorkId(null);
    if (AsyncResult.isSuccess(outcome)) {
      onWorksChanged();
    } else {
      setManualExpandedWorkId(work.id);
    }
  };

  return (
    <section data-silan-space-live-works="" aria-label={gt("Live works")} className="space-y-1">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/75 pb-1.5">
        <div className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
          <h2 className="font-medium text-foreground">
            <T>Decisions & active branches</T>
          </h2>
          {totalCount > 0 ? <span>{totalCount}</span> : null}
          {partition.running.length > 0 ? (
            <span>· {gt("{count} running", { count: partition.running.length })}</span>
          ) : null}
          {partition.attention.length > 0 ? (
            <span className="text-silan-ochre-foreground">
              · {gt("{count} awaiting review", { count: partition.attention.length })}
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-3">
          {selectedTopologyFilterKey && onClearTopologyFilter ? (
            <InlineButton tone="muted" onClick={onClearTopologyFilter}>
              <T>Show all</T>
            </InlineButton>
          ) : null}
          {partition.attention.length > 0 ? (
            <InlineButton tone="default" onClick={() => onOpenInboxForSpace(spaceId)}>
              <span>{gt("Open in Pending")}</span>
              <ArrowUpRightIcon aria-hidden="true" className="size-3" />
            </InlineButton>
          ) : null}
        </div>
      </div>

      {totalCount === 0 ? (
        <div data-silan-space-live-works-empty="" className="py-2.5 text-xs text-muted-foreground">
          <T>No delegated tasks in this space yet.</T>
        </div>
      ) : (
        <div className="divide-y divide-border/60">
          {/* 1. Running / queued works */}
          {partition.running.map((work) => {
            const matched = matchesFilter(work);
            const highlighted = Boolean(selectedTopologyFilterKey) && matched;
            const dimmed = Boolean(selectedTopologyFilterKey) && !matched;
            const runningStep = work.delegation?.progress?.steps?.find(
              (step) => step.status === "running",
            );
            const tests = work.delegation?.progress?.tests;
            const startedAt = work.delegation?.startedAt ?? work.delegation?.requestedAt;
            const specSnap = extractWorkSpecSnapshots(work)[0];
            const queuedOnly =
              work.delegation === undefined &&
              work.approval?.autoStart?.status === "queued_to_start";

            return (
              <div
                key={work.id}
                data-silan-space-work-row="running"
                data-highlight={highlighted ? "true" : "false"}
                data-dimmed={dimmed ? "true" : "false"}
                className={cn(
                  "flex flex-wrap items-center justify-between gap-3 py-3 text-xs transition-opacity duration-(--silan-dur-press,120ms)",
                  highlighted && "-mx-2.5 rounded-lg border-transparent bg-silan-mist px-2.5",
                  dimmed && "opacity-40",
                )}
              >
                <button
                  type="button"
                  onClick={() => onOpenTopic(work.conversationId)}
                  className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-start outline-none"
                >
                  <span aria-hidden="true" data-silan-spin-ring="" className="mt-1 shrink-0" />
                  <span className="min-w-0 flex-1 space-y-0.5">
                    <span className="block truncate text-sm leading-5 font-medium text-foreground">
                      {work.title}
                    </span>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                      <span>{describeActor(work)}</span>
                      {work.delegation ? (
                        <WorkProgressNotice
                          work={work}
                          environmentId={environmentId}
                          showModel={false}
                        />
                      ) : null}
                      {queuedOnly ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            <T context="silan space work row">Queued to start</T>
                          </span>
                        </>
                      ) : null}
                      {runningStep ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="truncate text-foreground">{runningStep.text}</span>
                        </>
                      ) : null}
                      {specSnap ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span data-silan-mono="">
                            {gt("Spec {sha}", { sha: specSnap.shortFingerprint })}
                          </span>
                        </>
                      ) : null}
                      {tests && tests.total > 0 ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span data-silan-mono="" className="text-primary tabular-nums">
                            {tests.passed}/{tests.total}
                          </span>
                        </>
                      ) : null}
                    </span>
                  </span>
                </button>
                <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                  {startedAt ? <RunningDuration startedAt={startedAt} /> : null}
                  <ArrowUpRightIcon aria-hidden="true" className="size-3.5" />
                </div>
              </div>
            );
          })}

          {/* 2. Needs decision / merge / rebase / attention works */}
          {partition.attention.map((work) => {
            const matched = matchesFilter(work);
            const highlighted = Boolean(selectedTopologyFilterKey) && matched;
            const dimmed = Boolean(selectedTopologyFilterKey) && !matched;
            const gitHandoff = work.delegation?.result?.gitHandoff;
            const gateStatus = gitHandoff
              ? resolveWorkGateStatus(
                  gitHandoff,
                  work.delegation?.result?.verification?.gateReceipts,
                )
              : null;
            const reviewState = isWorkResultReviewable(work);
            const isExpanded = expandedWorkId === work.id;
            const isFailed =
              work.delegation?.status === "failed" ||
              work.delegation?.status === "needsVerification" ||
              work.delegation?.result?.status === "verificationFailed" ||
              work.delegation?.result?.status === "boundaryViolation";
            const canQuickFastForward =
              gitHandoff !== undefined &&
              work.delegation?.result?.mergeReceipt === undefined &&
              !gitHandoff.dirtyWorktree &&
              gitHandoff.highRiskPaths.length === 0 &&
              gateStatus?.kind === "passed" &&
              canMergePerm;
            const canQuickRebase =
              gitHandoff !== undefined &&
              work.delegation?.result?.mergeReceipt === undefined &&
              gateStatus?.kind === "stale" &&
              canRebasePerm;

            const statusText = (() => {
              switch (resolveSpaceWorkRowStatus(work, { isFailed, canQuickFastForward })) {
                case "acceptedPendingMerge":
                  return gt("Accepted · Pending merge");
                case "acceptedNoCommit":
                  return gt("Accepted · No commit to merge yet");
                case "awaitingApproval":
                  return gt("Awaiting approval");
                case "waitingForAnswer":
                  return gt("Waiting for answer");
                case "needsAttention":
                  return gt("Needs attention", { $context: "silan space work row" });
                case "readyToMerge":
                  return gt("Ready to fast-forward merge");
                case "awaitingAcceptance":
                  return gt("Awaiting acceptance", { $context: "silan space work row" });
              }
            })();

            return (
              <div
                key={work.id}
                data-silan-space-work-row="attention"
                data-highlight={highlighted ? "true" : "false"}
                data-dimmed={dimmed ? "true" : "false"}
                className={cn(
                  "py-3 text-xs transition-opacity duration-(--silan-dur-press,120ms)",
                  highlighted && "-mx-2.5 rounded-lg border-transparent bg-silan-mist px-2.5",
                  dimmed && "opacity-40",
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() =>
                      gitHandoff
                        ? setManualExpandedWorkId(isExpanded ? null : work.id)
                        : onOpenTopic(work.conversationId)
                    }
                    className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-start outline-none"
                  >
                    {gitHandoff ? (
                      isExpanded ? (
                        <ChevronDownIcon
                          aria-hidden="true"
                          className="mt-1 size-3.5 shrink-0 text-muted-foreground"
                        />
                      ) : (
                        <ChevronRightIcon
                          aria-hidden="true"
                          className="mt-1 size-3.5 shrink-0 text-muted-foreground"
                        />
                      )
                    ) : (
                      <span
                        aria-hidden="true"
                        className={cn(
                          "mt-1.5 size-1.5 shrink-0 rounded-full",
                          isFailed
                            ? "bg-silan-danger"
                            : canQuickFastForward
                              ? "bg-silan-ok"
                              : "bg-silan-ochre",
                        )}
                      />
                    )}
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span className="block truncate text-sm leading-5 font-medium text-foreground">
                        {work.title}
                      </span>
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                        <span>{describeActor(work)}</span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={
                            isFailed
                              ? "text-silan-danger"
                              : canQuickFastForward
                                ? "text-silan-ok-foreground"
                                : "text-silan-ochre-foreground"
                          }
                        >
                          {statusText}
                        </span>
                        {gateStatus?.kind === "passed" && !canQuickFastForward ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-silan-ok-foreground">{gt("Gate passed")}</span>
                          </>
                        ) : null}
                        {gitHandoff && gitHandoff.highRiskPaths.length > 0 ? (
                          <span className="inline-flex items-center gap-0.5 text-silan-ochre-foreground tabular-nums">
                            <ShieldAlertIcon aria-hidden="true" className="size-3" />
                            <span>
                              {gt("{count} high-risk", {
                                count: gitHandoff.highRiskPaths.length,
                              })}
                            </span>
                          </span>
                        ) : null}
                      </span>
                    </span>
                  </button>

                  <div className="flex shrink-0 flex-wrap items-center gap-2.5">
                    {gitHandoff ? (
                      <>
                        <span data-silan-mono="" className="text-xs text-muted-foreground">
                          {shortGitSha(gitHandoff.headCommit)}
                        </span>
                        <DiffProportionMicro
                          insertions={gitHandoff.diffStat.insertions}
                          deletions={gitHandoff.diffStat.deletions}
                        />
                      </>
                    ) : null}
                    {canQuickRebase ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="secondary"
                        disabled={decisionBusyWorkId !== null}
                        onClick={() => void handleQuickRebase(work)}
                      >
                        <T>Sync main into branch</T>
                      </Button>
                    ) : null}
                    {canQuickFastForward ? (
                      <button
                        type="button"
                        data-silan-ink-btn="sm"
                        disabled={decisionBusyWorkId !== null}
                        onClick={() => void handleQuickFastForward(work)}
                      >
                        <T>Fast-forward merge</T>
                      </button>
                    ) : null}
                    {gitHandoff ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => setManualExpandedWorkId(isExpanded ? null : work.id)}
                      >
                        {isExpanded ? <T>Hide review</T> : <T>Review & merge</T>}
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => onOpenTopic(work.conversationId)}
                      >
                        <T>Open topic</T>
                      </Button>
                    )}
                  </div>
                </div>

                {gitHandoff && isExpanded ? (
                  <div className="mt-3">
                    <SilanWorkGitHandoffPanel
                      environmentId={environmentId}
                      work={work}
                      compact
                      onWorkUpdated={onWorksChanged}
                      canAcceptWithoutMerge={reviewState.canAccept}
                      onAcceptWithoutMerge={() => void handleFallbackDecision(work, "accept")}
                      canReturnForChanges={reviewState.canReject}
                      onReturnForChanges={() => void handleFallbackDecision(work, "reject")}
                      externalBusy={decisionBusyWorkId === work.id}
                    />
                  </div>
                ) : null}
              </div>
            );
          })}

          {/* 3. Recently merged / completed works */}
          {partition.recentlyMergedOrDone.map((work) => {
            const matched = matchesFilter(work);
            const highlighted = Boolean(selectedTopologyFilterKey) && matched;
            const dimmed = Boolean(selectedTopologyFilterKey) && !matched;
            const mergeReceipt = work.delegation?.result?.mergeReceipt;
            const at = mergeReceipt?.mergedAt ?? work.delegation?.finishedAt ?? work.approval?.at;

            return (
              <div
                key={work.id}
                data-silan-space-work-row="done"
                data-highlight={highlighted ? "true" : "false"}
                data-dimmed={dimmed ? "true" : "false"}
                className={cn(
                  "flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs transition-opacity duration-(--silan-dur-press,120ms)",
                  highlighted && "-mx-2.5 rounded-lg bg-silan-mist px-2.5",
                  dimmed && "opacity-40",
                )}
              >
                <button
                  type="button"
                  onClick={() => onOpenTopic(work.conversationId)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-start outline-none"
                >
                  {mergeReceipt ? (
                    <PullRequestGlyph.merged
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-silan-ok-foreground"
                    />
                  ) : (
                    <CheckIcon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-silan-ok-foreground"
                    />
                  )}
                  <span className="min-w-0 truncate text-foreground">{work.title}</span>
                  {mergeReceipt ? (
                    <span data-silan-mono="" className="shrink-0 text-xs text-silan-ok-foreground">
                      {gt("Merged")} · {shortGitSha(mergeReceipt.mergedCommit)} →{" "}
                      {mergeReceipt.targetBranch}
                    </span>
                  ) : isAcceptedButUnmerged(work) ? (
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {gt("Accepted · Not in main yet")}
                    </span>
                  ) : null}
                </button>
                <SilanWorkCleanupAction
                  environmentId={environmentId}
                  work={work}
                  onCleaned={onWorksChanged}
                />
                {at ? (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {formatDayAwareTimestamp(at, "locale")}
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
      <SilanListTruncationNotice truncation={truncation} />
    </section>
  );
}
