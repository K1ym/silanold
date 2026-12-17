import type { SilanCompanionAvatarInput } from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanWork, SilanWorkProgress } from "@t3tools/contracts/silan/work";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { T, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  ChevronRightIcon,
  CircleIcon,
  GitBranchIcon,
  PanelRightIcon,
  SquareIcon,
} from "lucide-react";

import { PierreEntryIcon } from "../../../components/chat/PierreEntryIcon";
import { ProviderInstanceIcon } from "../../../components/chat/ProviderInstanceIcon";
import { PullRequestGlyph } from "../../../components/pullRequest/pullRequestIcons";
import { ModelVendorIcon } from "../../../components/silan/ModelVendorIcon";
import {
  resolveWorkGateStatus,
  shortGitSha,
} from "../../../components/silan/SilanWorkGitHandoffPanel.logic";
import { InlineButton } from "../../../components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../../components/ui/tooltip";
import { useNowSecond } from "../../../hooks/useNowSecond";
import { useRenderedAppearance } from "../../../hooks/useTheme";
import { cn } from "../../../lib/utils";
import { silanTopicPanelRef, useRightPanelStore } from "../../../rightPanelStore";
import { SilanCompanionAvatar } from "../../silanAvatars";
import { SilanMicroDiffBar } from "../inlineBlocks/SilanMicroDiffBar";
import { resolveWorkDiffCounts } from "../inlineBlocks/workWaveMatrix.logic";
import {
  extractWorkFileBasename,
  formatWorkRunnerName,
  resolveWorkProviderDriverKind,
  splitWorkStepCommand,
  type WorkAvatarState,
  type WorkRowTone,
} from "./WorkApproval.logic";
import { resolveSilanWorkDisplayTitle } from "./silanWorkTitle.logic";
import { WorkCriteria } from "./WorkAskBlock";

const emptyFiles: ReadonlyArray<string> = [];

function RunningTime({ start }: { readonly start: number }) {
  const now = useNowSecond();
  return <>{formatDuration(Math.max(0, now - start))}</>;
}

function WorkProgressSteps({
  steps,
  stepsBefore,
  stepsAfter,
  tests,
}: {
  readonly steps: NonNullable<SilanWorkProgress["steps"]>;
  readonly stepsBefore: number | undefined;
  readonly stepsAfter: number | undefined;
  readonly tests: SilanWorkProgress["tests"];
}) {
  const gt = useGT();
  const occurrences = new Map<string, number>();
  return (
    <div className="flex flex-col gap-1 text-xs leading-5">
      {stepsBefore ? (
        <p className="text-xs text-muted-foreground">
          {gt("{count, plural, one {# earlier step} other {# earlier steps}}", {
            count: stepsBefore,
          })}
        </p>
      ) : null}
      {steps.map((step) => {
        const identity = `${step.status}:${step.text}`;
        const occurrence = (occurrences.get(identity) ?? 0) + 1;
        occurrences.set(identity, occurrence);
        const { label, command } = splitWorkStepCommand(step.text);
        return (
          <div
            key={`${identity}:${occurrence}`}
            className={cn(
              "flex min-h-6 flex-wrap items-center gap-1.5 wrap-anywhere",
              step.status === "running" ? "font-medium text-foreground" : "text-muted-foreground",
            )}
          >
            {step.status === "completed" ? (
              <CheckIcon
                aria-hidden="true"
                className="size-3.5 shrink-0 text-silan-ok-foreground"
              />
            ) : step.status === "running" ? (
              <span aria-hidden="true" data-silan-spin-ring="" className="shrink-0" />
            ) : (
              <CircleIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground/60" />
            )}
            <span>{label}</span>
            {command ? (
              <code
                data-silan-mono=""
                className="rounded-sm bg-silan-mist px-1.5 py-0.5 text-xs font-normal text-muted-foreground"
              >
                {command}
              </code>
            ) : null}
            {step.status === "running" && tests && tests.total > 0 ? (
              <span data-silan-mono="" className="text-xs text-primary tabular-nums">
                {tests.passed} / {tests.total}
              </span>
            ) : null}
          </div>
        );
      })}
      {stepsAfter ? (
        <p className="text-xs text-muted-foreground">
          {gt("{count, plural, one {# more step} other {# more steps}}", {
            count: stepsAfter,
          })}
        </p>
      ) : null}
    </div>
  );
}

function resolveLiveTelemetrySummary(
  progress: SilanWorkProgress | undefined,
  running: boolean,
  gt: ReturnType<typeof useGT>,
): {
  readonly setupLine: string | null;
  readonly setupFailed: boolean;
  readonly activityLine: string | null;
  readonly thoughtLine: string | null;
} {
  const setup = progress?.setupStatus;
  let setupLine: string | null = null;
  const setupFailed = setup?.phase === "failed";
  if (setup && (setup.phase === "preparing" || setup.phase === "running")) {
    setupLine =
      setup.summary?.trim() ||
      gt("Preparing isolated workspace…", { $context: "silan work setup status" });
  } else if (setupFailed) {
    setupLine =
      setup.summary?.trim() ||
      gt("Workspace setup failed", { $context: "silan work setup status" });
  }

  const active = running ? progress?.activeActivity : undefined;
  const activityLine = active
    ? active.detail
      ? `${active.label} · ${active.detail}`
      : active.label
    : null;

  const thoughtLine = progress?.latestThoughtSummary?.trim() || null;

  return { setupLine, setupFailed, activityLine, thoughtLine };
}

export function WorkItemRow({
  environmentId,
  work,
  progress,
  tone,
  avatar,
  companionAvatar,
  actorName,
  stateLabel,
  running,
  expanded,
  highlighted = false,
  queuedToStart = false,
  onToggleExpanded,
  onOpenWorkInPanel,
  canStop,
  canUndoQueued = false,
  pending,
  failure,
  onStop,
  onUndoQueued,
}: {
  readonly environmentId: EnvironmentId;
  readonly work: SilanWork;
  readonly progress: SilanWorkProgress | undefined;
  readonly tone: WorkRowTone;
  readonly avatar: WorkAvatarState;
  readonly companionAvatar: SilanCompanionAvatarInput;
  readonly actorName?: string | undefined;
  readonly stateLabel: string;
  readonly running: boolean;
  readonly expanded: boolean;
  readonly highlighted?: boolean | undefined;
  readonly queuedToStart?: boolean | undefined;
  readonly onToggleExpanded: () => void;
  readonly onRememberSelection?: (() => void) | undefined;
  readonly onOpenWorkInPanel?:
    | ((work: SilanWork, subtab?: "steps" | "diff" | "terminal") => void)
    | undefined;
  readonly canStop: boolean;
  readonly canUndoQueued?: boolean | undefined;
  readonly pending: boolean;
  readonly failure: boolean;
  readonly onStop: () => void;
  readonly onUndoQueued?: (() => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const workTitle = resolveSilanWorkDisplayTitle(work, messages);
  const resolvedTheme = useRenderedAppearance();
  const delegation = work.delegation;
  const start = delegation ? Date.parse(delegation.startedAt ?? delegation.requestedAt) : null;
  const changedFiles =
    delegation?.result?.files.map(({ path }) => path) ?? progress?.files ?? emptyFiles;
  const criteria = delegation?.result?.verification?.criteria;
  const passedCriteria = criteria?.filter(({ status }) => status === "pass").length ?? 0;
  const tests = progress?.tests;
  const gitHandoff = delegation?.result?.gitHandoff;
  const mergeReceipt = delegation?.result?.mergeReceipt;
  const gateStatus = gitHandoff
    ? resolveWorkGateStatus(gitHandoff, delegation?.result?.verification?.gateReceipts)
    : null;
  const runnerInstanceId = delegation?.instanceId ?? work.approval?.selectedInstanceId;
  const runnerName = runnerInstanceId ? formatWorkRunnerName(runnerInstanceId) : null;
  const driverKind = runnerInstanceId ? resolveWorkProviderDriverKind(runnerInstanceId) : null;
  const selectedModel =
    delegation?.actualModel ?? delegation?.model ?? work.approval?.selectedModel ?? null;

  const diffCounts = resolveWorkDiffCounts(work, progress);
  const showDiffMicroBar =
    diffCounts.hasLineCounts && (diffCounts.insertions > 0 || diffCounts.deletions > 0);
  const telemetry = resolveLiveTelemetrySummary(progress, running, gt);

  const openInWorkbench = (subtab: "steps" | "diff" | "terminal") => {
    if (onOpenWorkInPanel) {
      onOpenWorkInPanel(work, subtab);
      return;
    }
    useRightPanelStore
      .getState()
      .openSilanWork(silanTopicPanelRef(environmentId, work.conversationId), {
        workKey: work.id,
        workId: work.id,
        conversationId: work.conversationId,
        threadId: work.delegation?.threadId,
        botId: work.botId,
        title: workTitle,
        subtab,
      });
  };

  if (queuedToStart) {
    return (
      <article
        data-silan-trace="queued"
        data-silan-work-queued={work.id}
        data-highlighted={highlighted ? "true" : undefined}
        className={cn(
          "flex min-w-0 flex-col gap-1 rounded-lg px-2 py-1.5 transition-colors",
          highlighted && "bg-silan-row",
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex min-w-0 items-center gap-2">
            <SilanCompanionAvatar avatar={companionAvatar} state="wait" diameterPx={20} />
            <span className="min-w-0 truncate text-sm font-medium text-foreground">
              {actorName ? `${actorName} · ${workTitle}` : workTitle}
            </span>
          </div>
          {runnerName || selectedModel ? (
            <span className="inline-flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground">
              {driverKind && runnerName ? (
                <ProviderInstanceIcon
                  driverKind={driverKind}
                  displayName={runnerName}
                  badgeContent="none"
                  size="compact"
                  iconClassName="size-3"
                />
              ) : selectedModel ? (
                <ModelVendorIcon modelId={selectedModel} className="size-3" />
              ) : null}
              <span>{[runnerName, selectedModel].filter(Boolean).join(" · ")}</span>
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 ps-7 text-xs text-muted-foreground">
          <span>
            {gt("Approved · Waiting for a free concurrency slot to start", {
              $context: "silan work queued status",
            })}
          </span>
          <span className="inline-flex items-center gap-3 whitespace-nowrap">
            <InlineButton tone="muted" onClick={() => openInWorkbench("steps")}>
              <T>Open in panel</T>
            </InlineButton>
            {canUndoQueued && onUndoQueued ? (
              <InlineButton tone="muted" disabled={pending} onClick={onUndoQueued}>
                <T context="silan decision">Undo</T>
              </InlineButton>
            ) : null}
          </span>
        </div>
      </article>
    );
  }

  const gitBadgeNode = mergeReceipt ? (
    <span
      data-silan-mono=""
      data-silan-work-git-badge="merged"
      className="inline-flex shrink-0 items-center gap-1 text-xs whitespace-nowrap text-silan-ok-foreground"
    >
      <PullRequestGlyph.merged aria-hidden="true" className="size-3 shrink-0" />
      <span>{shortGitSha(mergeReceipt.mergedCommit)}</span>
    </span>
  ) : gitHandoff ? (
    <span
      data-silan-mono=""
      data-silan-work-git-badge={gateStatus?.kind ?? "handoff"}
      className={cn(
        "inline-flex max-w-44 shrink-0 items-center gap-1 text-xs whitespace-nowrap",
        gateStatus?.kind === "passed"
          ? "text-silan-ok-foreground"
          : gateStatus?.kind === "failed"
            ? "text-destructive-foreground"
            : gateStatus?.kind === "stale"
              ? "text-silan-ochre-foreground"
              : "text-muted-foreground",
      )}
    >
      <GitBranchIcon aria-hidden="true" className="size-3 shrink-0" />
      <span className="truncate">{shortGitSha(gitHandoff.headCommit)}</span>
    </span>
  ) : null;

  const diffStatNode = showDiffMicroBar ? (
    <span
      data-silan-mono=""
      className="inline-flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap tabular-nums"
    >
      <SilanMicroDiffBar insertions={diffCounts.insertions} deletions={diffCounts.deletions} />
      <span className="text-silan-ok-foreground">+{diffCounts.insertions}</span>
      <span className="text-silan-danger">−{diffCounts.deletions}</span>
    </span>
  ) : null;

  const hasExpandableDetails = Boolean(
    progress?.steps?.length ||
    telemetry.setupLine ||
    telemetry.activityLine ||
    telemetry.thoughtLine ||
    changedFiles.length > 0 ||
    gitHandoff ||
    work.acceptance?.length ||
    delegation?.threadId ||
    canStop ||
    stateLabel === "cancelled",
  );

  const displayTitle = actorName ? `${actorName} · ${workTitle}` : workTitle;
  const durationNode =
    running && start !== null && Number.isFinite(start) ? (
      <RunningTime start={start} />
    ) : !running && start !== null && delegation?.finishedAt && Number.isFinite(start) ? (
      <span>{formatDuration(Math.max(0, Date.parse(delegation.finishedAt) - start))}</span>
    ) : null;

  const collapsedSubLine =
    telemetry.setupLine ?? telemetry.activityLine ?? (running ? telemetry.thoughtLine : null);

  if (!expanded) {
    const inlineFiles = showDiffMicroBar ? emptyFiles : changedFiles.slice(0, 2);
    const remainingFiles = showDiffMicroBar
      ? 0
      : Math.max(0, changedFiles.length - inlineFiles.length);
    return (
      <article
        data-silan-trace="collapsed"
        data-highlighted={highlighted ? "true" : undefined}
        className="min-w-0"
      >
        <div
          role={hasExpandableDetails ? "button" : undefined}
          tabIndex={hasExpandableDetails ? 0 : undefined}
          aria-expanded={hasExpandableDetails ? false : undefined}
          className={cn(
            "group/trace -ms-1 flex max-w-full min-w-0 flex-col gap-0.5 rounded-lg px-2 py-1.5 text-xs transition-colors",
            highlighted && "bg-silan-row",
            hasExpandableDetails &&
              "cursor-pointer outline-none hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          )}
          onClick={hasExpandableDetails ? onToggleExpanded : undefined}
          onKeyDown={
            hasExpandableDetails
              ? (event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onToggleExpanded();
                  }
                }
              : undefined
          }
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="shrink-0">
              <SilanCompanionAvatar avatar={companionAvatar} state={avatar} diameterPx={20} />
            </span>
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-sm font-medium",
                running ? "text-foreground" : "text-foreground/85",
              )}
            >
              {displayTitle}
            </span>
            {driverKind && runnerName ? (
              <ProviderInstanceIcon
                driverKind={driverKind}
                displayName={runnerName}
                badgeContent="none"
                size="compact"
                iconClassName="size-3.5"
              />
            ) : selectedModel ? (
              <ModelVendorIcon modelId={selectedModel} className="size-3.5" />
            ) : null}
            {inlineFiles.map((filePath) => (
              <span
                key={filePath}
                data-silan-fchip=""
                data-silan-mono=""
                className="inline-flex h-5.5 max-w-40 shrink-0 items-center gap-1.25 rounded-md px-2 text-xs text-foreground"
              >
                <PierreEntryIcon
                  pathValue={filePath}
                  kind="file"
                  theme={resolvedTheme}
                  className="size-3.5 shrink-0"
                />
                <span className="truncate">{extractWorkFileBasename(filePath)}</span>
              </span>
            ))}
            {remainingFiles > 0 ? (
              <span data-silan-mono="" className="shrink-0 text-xs text-muted-foreground">
                +{remainingFiles}
              </span>
            ) : null}
            {gitBadgeNode}
            {diffStatNode}
            {tone === "done" && tests && tests.total > 0 ? (
              <span
                data-silan-mono=""
                className={cn(
                  "shrink-0 text-xs tabular-nums",
                  tests.failed === 0 ? "text-silan-ok-foreground" : "text-muted-foreground",
                )}
              >
                {tests.passed}/{tests.total}
              </span>
            ) : tone === "done" && criteria && criteria.length > 0 ? (
              <span
                data-silan-mono=""
                className="shrink-0 text-xs text-muted-foreground tabular-nums"
              >
                {passedCriteria}/{criteria.length}
              </span>
            ) : stateLabel === "cancelled" ? (
              <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
                {gt("Stopped", { $context: "silan status" })}
              </span>
            ) : null}
            {durationNode ? (
              <span
                data-silan-mono=""
                className="shrink-0 text-xs text-muted-foreground tabular-nums"
              >
                {durationNode}
              </span>
            ) : null}
            {hasExpandableDetails ? (
              <ChevronRightIcon
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/trace:opacity-100 group-focus-visible/trace:opacity-100 rtl:rotate-180"
              />
            ) : null}
          </div>
          {collapsedSubLine ? (
            <div
              className={cn(
                "truncate ps-7 text-xs",
                telemetry.setupFailed ? "text-silan-ochre-foreground" : "text-muted-foreground",
              )}
            >
              {collapsedSubLine}
            </div>
          ) : null}
        </div>
      </article>
    );
  }

  return (
    <article
      data-silan-trace="expanded"
      data-highlighted={highlighted ? "true" : undefined}
      className="flex min-w-0 flex-col gap-1.5"
    >
      <div className="flex min-h-7 flex-wrap items-center gap-2">
        <button
          type="button"
          aria-expanded={true}
          onClick={onToggleExpanded}
          className="-ms-1 inline-flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-1 py-0.5 text-start outline-none hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <SilanCompanionAvatar avatar={companionAvatar} state={avatar} diameterPx={22} />
          <span className="min-w-0 truncate text-sm font-medium text-foreground">
            {displayTitle}
          </span>
        </button>
        {runnerName || selectedModel || durationNode ? (
          <span className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground">
            {runnerName || selectedModel ? (
              <span className="inline-flex items-center gap-1">
                {driverKind && runnerName ? (
                  <ProviderInstanceIcon
                    driverKind={driverKind}
                    displayName={runnerName}
                    badgeContent="none"
                    size="compact"
                    iconClassName="size-3"
                  />
                ) : selectedModel ? (
                  <ModelVendorIcon modelId={selectedModel} className="size-3" />
                ) : null}
                <span>{runnerName ?? selectedModel}</span>
              </span>
            ) : null}
            {(runnerName || selectedModel) && durationNode ? (
              <span aria-hidden="true">·</span>
            ) : null}
            {durationNode ? <span data-silan-mono="">{durationNode}</span> : null}
          </span>
        ) : null}
        {gitBadgeNode}
        {diffStatNode}
        <div className="ms-auto inline-flex items-center gap-1.5">
          <button
            type="button"
            data-silan-pill-btn=""
            onClick={() =>
              openInWorkbench(changedFiles.length > 0 || Boolean(gitHandoff) ? "diff" : "steps")
            }
            className="inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <PanelRightIcon aria-hidden="true" className="size-3" />
            <span>
              {changedFiles.length > 0 || Boolean(gitHandoff)
                ? gt("View diff in panel")
                : gt("Open in panel")}
            </span>
          </button>
          {canStop ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt("Stop", { $context: "silan work" })}
                    disabled={pending}
                    onClick={onStop}
                    className="inline-grid size-6 cursor-pointer place-items-center rounded-md bg-silan-mist text-muted-foreground outline-none hover:bg-silan-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50"
                  />
                }
              >
                <SquareIcon aria-hidden="true" className="size-3 fill-current" />
              </TooltipTrigger>
              <TooltipPopup>{gt("Stop", { $context: "silan work" })}</TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
      </div>

      <div className="grid grid-rows-[1fr] transition-[grid-template-rows] duration-150 ease-out motion-reduce:transition-none">
        <div className="overflow-hidden">
          <div className="grid grid-cols-[22px_minmax(0,1fr)] gap-2">
            <span aria-hidden="true" className="mx-auto h-full w-px bg-border" />
            <div className="flex min-w-0 flex-col gap-1.5 pb-0.5">
              {telemetry.setupLine ? (
                <p
                  data-silan-work-setup-status=""
                  className={cn(
                    "text-xs leading-5",
                    telemetry.setupFailed ? "text-silan-ochre-foreground" : "text-muted-foreground",
                  )}
                >
                  {telemetry.setupLine}
                </p>
              ) : null}

              {telemetry.activityLine ? (
                <div
                  data-silan-work-active-activity=""
                  className="flex min-h-5 items-center gap-1.5 text-xs font-medium text-foreground wrap-anywhere"
                >
                  <span aria-hidden="true" data-silan-spin-ring="" className="shrink-0" />
                  <span>{telemetry.activityLine}</span>
                </div>
              ) : null}

              {telemetry.thoughtLine ? (
                <p
                  data-silan-work-thought-summary=""
                  className="text-xs leading-5 text-muted-foreground wrap-anywhere"
                >
                  {telemetry.thoughtLine}
                </p>
              ) : null}

              {progress?.steps?.length ? (
                <WorkProgressSteps
                  steps={progress.steps}
                  stepsBefore={progress.stepsBefore}
                  stepsAfter={progress.stepsAfter}
                  tests={tests}
                />
              ) : !telemetry.activityLine &&
                delegation?.events.at(-1)?.text &&
                tone !== "failed" ? (
                <p className="text-xs leading-5 text-muted-foreground whitespace-pre-wrap wrap-anywhere">
                  {delegation.events.at(-1)?.text}
                </p>
              ) : null}

              {!progress?.steps?.some((step) => step.status === "running") &&
              tests &&
              tests.total > 0 ? (
                <p data-silan-mono="" className="text-xs text-muted-foreground tabular-nums">
                  {gt("Tests {passed}/{total} passed", {
                    passed: tests.passed,
                    total: tests.total,
                  })}
                </p>
              ) : null}

              {changedFiles.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  {changedFiles.map((filePath) => (
                    <Tooltip key={filePath}>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            data-silan-fchip=""
                            data-silan-mono=""
                            onClick={() => openInWorkbench("diff")}
                            className="inline-flex h-6 max-w-60 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                          />
                        }
                      >
                        <PierreEntryIcon
                          pathValue={filePath}
                          kind="file"
                          theme={resolvedTheme}
                          className="size-3.5 shrink-0"
                        />
                        <span className="truncate">{extractWorkFileBasename(filePath)}</span>
                      </TooltipTrigger>
                      <TooltipPopup>{filePath}</TooltipPopup>
                    </Tooltip>
                  ))}
                  {delegation?.result?.filesTruncated || progress?.filesTruncated ? (
                    <span className="text-xs text-muted-foreground">
                      <T>Some changed files are omitted.</T>
                    </span>
                  ) : null}
                </div>
              ) : null}

              {progress?.filesOutside ? (
                <p className="text-xs text-silan-ochre-foreground">
                  {gt(
                    "{count, plural, one {# file outside the workspace} other {# files outside the workspace}}",
                    { count: progress.filesOutside },
                  )}
                </p>
              ) : null}

              <WorkCriteria work={work} />

              {failure ? (
                <p role="alert" className="text-xs text-destructive-foreground">
                  <T>Could not update this task. Try again.</T>
                </p>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </article>
  );
}
