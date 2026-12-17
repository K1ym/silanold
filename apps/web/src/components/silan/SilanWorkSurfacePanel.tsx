import type { EnvironmentId, ResolvedKeybindingsConfig, ScopedThreadRef } from "@t3tools/contracts";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { T, useGT, useMessages } from "gt-react";
import { ArrowUpIcon, ChevronDownIcon, ChevronRightIcon, Columns2Icon } from "lucide-react";
import { useRef, useState } from "react";

import type { DraftId } from "../../composerDraftStore";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import {
  type SilanWorkSubtab,
  type SilanWorkSurface,
  useRightPanelStore,
} from "../../rightPanelStore";
import { resolveSilanWorkDisplayTitle } from "../../silan/chat/thinking/silanWorkTitle.logic";
import { SilanCompanionAvatar } from "../../silan/silanAvatars";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { Button, InlineButton } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { shortGitSha } from "./SilanWorkGitHandoffPanel.logic";
import { SILAN_RIGHT_PANEL_SIDE_PEEK_MEDIA_QUERY } from "./silanRightPanelLayout.logic";
import { useSilanWorkWorkbenchController } from "./workbench/useSilanWorkWorkbenchController";
import { WorkBlindReviewSection } from "./workbench/WorkBlindReviewSection";
import { WorkCodeDiffSection } from "./workbench/WorkCodeDiffSection";
import { WorkMergeHeadline } from "./workbench/WorkMergeHeadline";
import { resolveWorkMergeHeadline } from "./workbench/workMergeHeadline.logic";
import { WorkMergeSection } from "./workbench/WorkMergeSection";
import { WorkPipelineStepper } from "./workbench/WorkPipelineStepper";
import { WorkTerminalSection } from "./workbench/WorkTerminalSection";
import { WorkTraceSection } from "./workbench/WorkTraceSection";
import { WorkValidationCharts } from "./workbench/WorkValidationCharts";
import { WorkWaveOverviewSection } from "./workbench/WorkWaveOverviewSection";
import {
  resolveWorkFollowUpAction,
  toggleSilanWideReviewMode,
  useSilanWideReviewMode,
} from "./workbench/workbench.logic";

export default function SilanWorkSurfacePanel({
  hostRef,
  environmentId,
  surface,
}: {
  readonly hostRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly surface: SilanWorkSurface;
  readonly visible?: boolean | undefined;
  readonly keybindings?: ResolvedKeybindingsConfig | undefined;
  readonly composerDraftTarget?: ScopedThreadRef | DraftId | undefined;
  readonly workspaceMutationId?: string | null | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const [showDetails, setShowDetails] = useState(false);
  const isSidePeek = useMediaQuery(SILAN_RIGHT_PANEL_SIDE_PEEK_MEDIA_QUERY);
  const wideReview = useSilanWideReviewMode(hostRef);
  const scrollRootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const ctrl = useSilanWorkWorkbenchController({ hostRef, environmentId, surface });
  const conversationId = (surface.conversationId as SilanConversationId | undefined) ?? null;
  const conversationWorksQuery = useEnvironmentQuery(
    conversationId ? silan.workAtom(environmentId, conversationId) : null,
  );
  const conversationWorks = conversationWorksQuery.data?.works ?? [];
  const openSiblingWork = (work: SilanWork, subtab?: SilanWorkSubtab) => {
    useRightPanelStore.getState().openSilanWork(hostRef, {
      workKey: work.id,
      workId: work.id,
      conversationId: work.conversationId,
      threadId: work.delegation?.threadId,
      botId: work.botId,
      title: work.title,
      ...(subtab ? { subtab } : {}),
    });
  };

  const {
    effectiveWork,
    delegation,
    progress,
    gitHandoff,
    mergeReceipt,
    running,
    activeTab,
    selectTab,
    behindTarget,
    gateStatus,
    blindReviewStatus,
    evalStatus,
    mergeReadiness,
    gitBusy,
    pendingGitOp,
    reviewState,
    terminalLocation,
  } = ctrl;

  const title = effectiveWork
    ? resolveSilanWorkDisplayTitle(effectiveWork, m)
    : (surface.title ?? gt("Task", { $context: "silan right panel tab" }));
  const branchName =
    gitHandoff?.branch ??
    (effectiveWork?.resource.kind === "projectWorktree" ? effectiveWork.resource.branch : null);
  const targetBranch = mergeReceipt?.targetBranch ?? effectiveWork?.baseRef ?? "main";
  const modelLabel =
    delegation?.actualModel ??
    delegation?.confirmedSelection?.model ??
    delegation?.model ??
    ctrl.actorName;

  const mergeHeadline = resolveWorkMergeHeadline({
    work: effectiveWork ?? null,
    gitHandoff,
    mergeReceipt,
    targetBranch,
    targetHeadCommit: ctrl.diffState?.targetHeadCommit,
    running,
    mergeAllowed: mergeReadiness.allowed,
    behindTarget,
    canAccept: reviewState.canAccept,
  });
  const refreshMergeStatus = () => {
    conversationWorksQuery.refresh();
    void ctrl.loadFullDiff();
  };

  const reviewDotTone = mergeReceipt
    ? "bg-silan-ok"
    : gateStatus.kind === "failed" || blindReviewStatus.kind === "changesRequested"
      ? "bg-silan-danger"
      : behindTarget ||
          gateStatus.kind === "stale" ||
          blindReviewStatus.kind === "needsDecision" ||
          (gitHandoff && !mergeReadiness.allowed)
        ? "bg-silan-ochre"
        : gitHandoff
          ? "bg-silan-ok"
          : null;

  return (
    <div
      ref={scrollRootRef}
      data-testid="silan-work-surface"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
    >
      <header className="shrink-0 px-6 pt-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <SilanCompanionAvatar
              avatar={ctrl.companionAvatar}
              state={ctrl.avatarState}
              diameterPx={22}
            />
            <h1 className="m-0 truncate text-lg leading-snug font-medium tracking-tight text-foreground">
              {title}
            </h1>
          </div>

          {!isSidePeek ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    size="xs"
                    variant={wideReview ? "secondary" : "ghost-muted"}
                    aria-pressed={wideReview}
                    data-testid="silan-wide-review-toggle"
                    onClick={() => toggleSilanWideReviewMode(hostRef)}
                  >
                    <Columns2Icon aria-hidden="true" className="size-3.5" />
                    <span>{wideReview ? gt("Standard split") : gt("Wide review")}</span>
                  </Button>
                }
              />
              <TooltipPopup side="bottom">
                {wideReview
                  ? gt("Return to standard split width")
                  : gt("Expand right workbench to 820px wide review paper")}
              </TooltipPopup>
            </Tooltip>
          ) : null}
        </div>

        <WorkMergeHeadline
          headline={mergeHeadline}
          busy={gitBusy}
          merging={pendingGitOp === "merge"}
          onMerge={() => void ctrl.handleMergeFastForward()}
          onRefresh={refreshMergeStatus}
          onSyncMain={ctrl.canRebase ? () => void ctrl.handleRebase() : undefined}
        />

        <div className="mt-2">
          <InlineButton
            tone="muted"
            aria-expanded={showDetails}
            data-silan-merge-details-toggle=""
            onClick={() => setShowDetails((open) => !open)}
          >
            {showDetails ? (
              <ChevronDownIcon aria-hidden="true" className="size-3" />
            ) : (
              <ChevronRightIcon aria-hidden="true" className="size-3" />
            )}
            <span>{showDetails ? gt("Hide detailed steps") : gt("Show detailed steps")}</span>
          </InlineButton>
        </div>

        {showDetails ? (
          <div data-silan-merge-details="">
            <div
              data-silan-mono=""
              className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground tabular-nums"
            >
              <span>{modelLabel}</span>
              {branchName ? (
                <>
                  <span className="text-muted-foreground/60">·</span>
                  <span>{branchName}</span>
                </>
              ) : null}
              {gitHandoff ? (
                <>
                  <span className="text-muted-foreground/60">·</span>
                  <span>
                    {shortGitSha(gitHandoff.baseCommit)}..{shortGitSha(gitHandoff.headCommit)}
                  </span>
                  <span className="text-muted-foreground/60">·</span>
                  <span>
                    <span className="text-silan-ok-foreground">
                      +{gitHandoff.diffStat.insertions}
                    </span>{" "}
                    <span className="text-destructive-foreground">
                      −{gitHandoff.diffStat.deletions}
                    </span>
                  </span>
                </>
              ) : null}
              {ctrl.durationLabel ? (
                <>
                  <span className="text-muted-foreground/60">·</span>
                  <span>{ctrl.durationLabel}</span>
                </>
              ) : null}
            </div>

            <WorkPipelineStepper
              steps={ctrl.pipelineSteps}
              behindTarget={!mergeReceipt && behindTarget}
              targetBranch={targetBranch}
              targetHeadCommit={ctrl.diffState?.targetHeadCommit}
              staleGateCommit={
                !mergeReceipt && gateStatus.kind === "stale"
                  ? gateStatus.latestReceipt.headCommit
                  : null
              }
              canRebase={ctrl.canRebase}
              rebasing={pendingGitOp === "rebase"}
              busy={gitBusy}
              onSelectStep={(step) => ctrl.handlePipelineStepClick(step, scrollRootRef.current)}
              onRebase={() => void ctrl.handleRebase()}
            />
          </div>
        ) : null}
      </header>

      <nav
        role="tablist"
        aria-label={gt("Engineering workbench views")}
        className="mt-4 flex shrink-0 items-center gap-5 overflow-x-auto border-b border-border/70 px-6 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "review"}
          data-silan-subtab=""
          data-active={activeTab === "review" ? "" : undefined}
          onClick={() => selectTab("review")}
          className="inline-flex cursor-pointer items-center gap-1.5 py-2.5 text-xs whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span>{gt("Review & merge")}</span>
          {reviewDotTone ? (
            <span aria-hidden="true" className={cn("size-1.5 rounded-full", reviewDotTone)} />
          ) : null}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "diff"}
          data-silan-subtab=""
          data-active={activeTab === "diff" ? "" : undefined}
          onClick={() => selectTab("diff")}
          className="inline-flex cursor-pointer items-center gap-1.5 py-2.5 text-xs whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span>{gt("Code changes")}</span>
          <span className="text-2xs text-muted-foreground/80 tabular-nums">{ctrl.fileCount}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "trace"}
          data-silan-subtab=""
          data-active={activeTab === "trace" ? "" : undefined}
          onClick={() => selectTab("trace")}
          className="inline-flex cursor-pointer items-center gap-1.5 py-2.5 text-xs whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span>{gt("Trace", { $context: "silan work workbench tab" })}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "terminal"}
          data-silan-subtab=""
          data-active={activeTab === "terminal" ? "" : undefined}
          onClick={() => selectTab("terminal")}
          className="inline-flex cursor-pointer items-center gap-1.5 py-2.5 text-xs whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span>{gt("Terminal")}</span>
        </button>
      </nav>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <ScrollArea>
          {activeTab === "review" ? (
            <div className="flex flex-col px-6 py-5">
              {conversationWorks.length > 1 ? (
                <>
                  <WorkWaveOverviewSection
                    environmentId={environmentId}
                    works={conversationWorks}
                    refresh={conversationWorksQuery.refresh}
                    onOpenWorkInPanel={openSiblingWork}
                  />
                  <div className="my-6 h-px bg-border/70" />
                </>
              ) : null}
              {effectiveWork && gitHandoff ? (
                <>
                  <WorkBlindReviewSection
                    environmentId={environmentId}
                    work={effectiveWork}
                    gitHandoff={gitHandoff}
                    blindReviewStatus={blindReviewStatus}
                    settings={ctrl.serverSettings}
                    keyboardShortcutsActive={activeTab === "review"}
                    externalBusy={gitBusy}
                    onWorkUpdated={ctrl.setLocalWork}
                    onJumpToDiff={ctrl.handleJumpToDiff}
                    onRequestRework={(opts) =>
                      void ctrl.dispatchReworkWithContext({
                        ...opts,
                        onFocusFallbackInput: () => inputRef.current?.focus(),
                      })
                    }
                  />

                  <div className="my-6 h-px bg-border/70" />

                  <WorkValidationCharts
                    environmentId={environmentId}
                    work={effectiveWork}
                    gitHandoff={gitHandoff}
                    gateStatus={gateStatus}
                    evalStatus={evalStatus}
                    eligibleCredentials={ctrl.eligibleCredentials}
                    externalBusy={gitBusy}
                    onWorkUpdated={ctrl.setLocalWork}
                    onRequestRework={(opts) =>
                      void ctrl.dispatchReworkWithContext({
                        ...opts,
                        onFocusFallbackInput: () => inputRef.current?.focus(),
                      })
                    }
                  />

                  <div className="my-6 h-px bg-border/70" />

                  <WorkMergeSection
                    environmentId={environmentId}
                    work={effectiveWork}
                    gitHandoff={gitHandoff}
                    mergeReceipt={mergeReceipt}
                    targetBranch={targetBranch}
                    acknowledgedHighRiskPaths={ctrl.acknowledgedHighRiskSet}
                    mergeReadiness={mergeReadiness}
                    busy={gitBusy}
                    merging={pendingGitOp === "merge"}
                    canAcceptWithoutMerge={reviewState.canAccept}
                    onAcceptWithoutMerge={() => void ctrl.handleFallbackWorkDecision("accept")}
                    canReturnForChanges={reviewState.canReject}
                    onReturnForChanges={() => void ctrl.handleFallbackWorkDecision("reject")}
                    onToggleHighRiskPath={ctrl.toggleHighRiskPath}
                    onMergeFastForward={() => void ctrl.handleMergeFastForward()}
                  />

                  {ctrl.gitFeedbackError ? (
                    <p role="alert" className="mt-3 text-xs text-destructive-foreground">
                      {ctrl.gitFeedbackError}
                    </p>
                  ) : null}
                  {ctrl.gitFeedbackNotice ? (
                    <p className="mt-3 text-xs text-muted-foreground">{ctrl.gitFeedbackNotice}</p>
                  ) : null}
                </>
              ) : (
                <div className="flex flex-col gap-3 text-xs text-muted-foreground">
                  <p className="m-0">
                    {running ? (
                      <T>
                        Task is currently executing. Blind review, gate waterfall, and fast-forward
                        merge unlock once branch commits are collected.
                      </T>
                    ) : (
                      <T>No branch commit handoff recorded for this task yet.</T>
                    )}
                  </p>
                  {(reviewState.canAccept || reviewState.canReject) && effectiveWork ? (
                    <div className="flex items-center gap-2 pt-1">
                      {reviewState.canReject ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost-muted"
                          disabled={gitBusy}
                          onClick={() => void ctrl.handleFallbackWorkDecision("reject")}
                        >
                          <T>Return for changes</T>
                        </Button>
                      ) : null}
                      {reviewState.canAccept ? (
                        <button
                          type="button"
                          data-silan-ink-btn="sm"
                          disabled={gitBusy}
                          onClick={() => void ctrl.handleFallbackWorkDecision("accept")}
                        >
                          <T>Accept result</T>
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          ) : activeTab === "diff" ? (
            <WorkCodeDiffSection
              gitHandoff={gitHandoff}
              fallbackFiles={ctrl.changedFiles}
              diffState={ctrl.diffState}
              fileDiffState={ctrl.fileDiffState}
              activeFilePath={ctrl.activeFilePath}
              focusLine={ctrl.focusLine}
              canReadDiff={ctrl.canReadDiff}
              keyboardShortcutsActive={activeTab === "diff"}
              onSelectFile={(filePath) => void ctrl.handleSelectDiffFile(filePath)}
              onLoadMoreFullDiff={() => void ctrl.loadFullDiff(ctrl.diffState?.nextCursor)}
            />
          ) : activeTab === "trace" ? (
            <WorkTraceSection
              work={effectiveWork ?? null}
              progress={progress}
              running={running}
              nowMs={ctrl.now}
              workspaceRoot={terminalLocation?.workspaceRoot}
              onJumpToDiff={(filePath) => ctrl.handleJumpToDiff(filePath)}
            />
          ) : (
            <WorkTerminalSection
              work={effectiveWork ?? null}
              progress={progress}
              gateStatus={gateStatus}
              terminalLocation={terminalLocation}
              canOpenTerminalTab={Boolean(terminalLocation && ctrl.canOperateTerminal)}
              onOpenTerminalTab={ctrl.handleOpenWorktreeTerminalTab}
              onQuoteErrorToComposer={(quoted) => {
                ctrl.setComposerText(quoted);
                inputRef.current?.focus();
              }}
            />
          )}
        </ScrollArea>
      </div>

      {effectiveWork?.delegation && !mergeReceipt && ctrl.canSendInCurrentMode ? (
        <footer className="shrink-0 border-t border-border/55 bg-background px-6 pt-3.5 pb-4">
          {ctrl.followUpError ? (
            <p role="alert" className="mb-2 text-xs text-destructive-foreground">
              {ctrl.followUpError}
            </p>
          ) : null}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void ctrl.handleSubmitComposer();
            }}
            className="flex min-h-[42px] items-center gap-2 rounded-full border border-border/75 bg-silan-mist py-1 ps-4 pe-1.5 transition-colors duration-120 ease-(--silan-ease-out) focus-within:border-foreground/35 focus-within:bg-background"
          >
            <input
              ref={inputRef}
              type="text"
              data-testid="silan-work-composer-input"
              value={ctrl.composerText}
              disabled={ctrl.sendingFollowUp}
              onChange={(event) => ctrl.setComposerText(event.target.value)}
              placeholder={
                running
                  ? gt("Steer running task on this branch…")
                  : gt("Continue editing on this branch…")
              }
              aria-label={
                running
                  ? gt("Steer running task on this branch…")
                  : gt("Continue editing on this branch…")
              }
              className="min-w-0 flex-1 border-0 bg-transparent text-xs text-foreground placeholder:text-muted-foreground/80 outline-none"
            />
            <button
              type="submit"
              data-testid="silan-work-composer-send"
              disabled={
                ctrl.sendingFollowUp ||
                resolveWorkFollowUpAction(effectiveWork, ctrl.composerText).kind === "unavailable"
              }
              aria-label={running ? gt("Steer task") : gt("Send rework to branch")}
              className="inline-flex size-[30px] shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-foreground text-background transition-[opacity,transform] duration-120 ease-(--silan-ease-out) active:scale-94 disabled:cursor-default disabled:opacity-32"
            >
              <ArrowUpIcon aria-hidden="true" className="size-3.5" strokeWidth={1.8} />
            </button>
          </form>
        </footer>
      ) : null}
    </div>
  );
}
