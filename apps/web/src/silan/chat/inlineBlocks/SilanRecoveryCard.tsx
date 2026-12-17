import { Link } from "@tanstack/react-router";
import type { SilanCompanionAvatarInput } from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanWork, SilanWorkExecutorOption } from "@t3tools/contracts/silan/work";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, RotateCcwIcon } from "lucide-react";
import type { ReactNode } from "react";

import { ProviderInstanceIcon } from "../../../components/chat/ProviderInstanceIcon";
import { InlineButton } from "../../../components/ui/button";
import { useClientSettings } from "../../../hooks/useSettings";
import { silanTopicPanelRef, useRightPanelStore } from "../../../rightPanelStore";
import { formatDayAwareTimestamp } from "../../../timestampFormat";
import { SilanCompanionAvatar } from "../../silanAvatars";
import {
  formatWorkRunnerName,
  resolveWorkProviderDriverKind,
} from "../thinking/WorkApproval.logic";
import { formatWorkFailureReason } from "../thinking/WorkAskBlock";
import { isSilanNetworkErrorText, scrubSilanLocalAddresses } from "../stream/silanErrorText.logic";
import { WorkInlineModelSelector } from "./WorkInlineModelSelector";
import type {
  ResolvedWorkModelSelection,
  WorkDraftModelSelection,
  WorkExecutorCatalogEntry,
} from "./workWaveModelOptions.logic";

export function openWorkInWorkbenchFallback(
  environmentId: EnvironmentId,
  work: SilanWork,
  subtab: "steps" | "diff" | "terminal" = "steps",
  onOpenWorkInPanel?:
    | ((work: SilanWork, subtab?: "steps" | "diff" | "terminal") => void)
    | undefined,
) {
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
      title: work.title,
      subtab,
    });
}

export function SilanRecoveryCard({
  ariaLabel,
  headerLead,
  headline,
  timestampLabel,
  reason,
  errorDetail,
  leftLinks,
  actions,
}: {
  readonly ariaLabel: string;
  readonly headerLead?: ReactNode;
  readonly headline: string;
  readonly timestampLabel?: string | undefined;
  readonly reason: string;
  readonly errorDetail?: string | null | undefined;
  readonly leftLinks?: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <article data-silan-card="err" aria-label={ariaLabel} role="status" className="min-w-0">
      <div data-silan-card-bar="err" className="flex items-center gap-1.5 px-3.5 py-1 text-xs">
        {headerLead}
        <span data-silan-card-dot="" aria-hidden="true" />
        <span className="shrink-0 font-medium text-foreground">{headline}</span>
        {timestampLabel ? (
          <span data-silan-mono="" className="ms-auto shrink-0 text-xs text-muted-foreground">
            {timestampLabel}
          </span>
        ) : null}
      </div>
      <div className="px-3.5 py-3">
        <p className="text-sm leading-5.5 font-medium text-foreground wrap-anywhere">{reason}</p>
        {errorDetail ? (
          <div
            data-silan-card-inset=""
            className="mt-2.5 flex items-center gap-2 px-2.5 py-1.5 text-xs text-muted-foreground"
          >
            <span data-silan-mono="" className="min-w-0 truncate">
              {errorDetail}
            </span>
          </div>
        ) : null}
      </div>
      {leftLinks || actions ? (
        <div
          data-silan-card-foot=""
          className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-1.5"
        >
          <span className="inline-flex flex-wrap items-center gap-3 text-xs">{leftLinks}</span>
          {actions ? <div className="ms-auto inline-flex items-center gap-2">{actions}</div> : null}
        </div>
      ) : null}
    </article>
  );
}

function formatBlockedStartReason(reason: string | null, gt: ReturnType<typeof useGT>): string {
  switch (reason) {
    case "providerUnavailable":
      return gt(
        "Selected runner is unavailable or signed out. Switch runner or sign in to start.",
        {
          $context: "silan work blocked reason",
        },
      );
    case "invalidModelOptions":
      return gt("Selected model or thinking level is not supported by this runner.", {
        $context: "silan work blocked reason",
      });
    case "credentialDenied":
    case "credentialMissing":
      return gt("Required credential authorization is missing before this task can start.", {
        $context: "silan work blocked reason",
      });
    case "sandboxUnavailable":
    case "mountMissing":
      return gt("Mounted workspace directory is unavailable on this computer.", {
        $context: "silan work blocked reason",
      });
    default:
      return gt("Approved, but automatic startup was blocked. Check the runner and retry.", {
        $context: "silan work blocked reason",
      });
  }
}

export function WorkBlockedStartCard({
  environmentId,
  work,
  blockReason,
  companionAvatar,
  actorName,
  executors,
  modelSelection,
  onModelSelectionChange,
  pending,
  failure,
  canRetryStart,
  canWithdraw,
  onRememberSelection,
  onOpenWorkInPanel,
  onRetryStart,
  onWithdraw,
}: {
  readonly environmentId: EnvironmentId;
  readonly work: SilanWork;
  readonly blockReason: string | null;
  readonly companionAvatar: SilanCompanionAvatarInput;
  readonly actorName?: string | undefined;
  readonly executors: ReadonlyArray<SilanWorkExecutorOption | WorkExecutorCatalogEntry>;
  readonly modelSelection: ResolvedWorkModelSelection;
  readonly onModelSelectionChange: (patch: WorkDraftModelSelection) => void;
  readonly pending: boolean;
  readonly failure: boolean;
  readonly canRetryStart: boolean;
  readonly canWithdraw: boolean;
  readonly onRememberSelection: () => void;
  readonly onOpenWorkInPanel?:
    | ((work: SilanWork, subtab?: "steps" | "diff" | "terminal") => void)
    | undefined;
  readonly onRetryStart: () => void;
  readonly onWithdraw: () => void;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const recordedAt = work.approval?.at ?? work.expiresAt;
  const timeLabel = formatDayAwareTimestamp(recordedAt, timestampFormat);

  return (
    <SilanRecoveryCard
      ariaLabel={`${gt("Startup blocked", { $context: "silan work blocked headline" })} · ${work.title}`}
      headerLead={
        <>
          <SilanCompanionAvatar avatar={companionAvatar} state="err" diameterPx={18} />
          <span className="min-w-0 truncate font-medium text-foreground">
            {actorName ?? work.title}
          </span>
          <span aria-hidden="true" className="text-muted-foreground">
            ·
          </span>
        </>
      }
      headline={gt("Startup blocked", { $context: "silan work blocked headline" })}
      timestampLabel={timeLabel}
      reason={formatBlockedStartReason(blockReason, gt)}
      errorDetail={failure ? gt("Could not start this task. Try again.") : work.title}
      leftLinks={
        <>
          <InlineButton
            tone="muted"
            onClick={() =>
              openWorkInWorkbenchFallback(environmentId, work, "steps", onOpenWorkInPanel)
            }
          >
            <T>Open in panel</T>
          </InlineButton>
          {canWithdraw ? (
            <InlineButton tone="muted" disabled={pending} onClick={onWithdraw}>
              <T context="silan decision">Undo</T>
            </InlineButton>
          ) : null}
          <InlineButton
            tone="muted"
            onClick={onRememberSelection}
            render={<Link to="/settings/providers" search={{ environmentId }} />}
          >
            <span>{gt("Sign in or check runner")}</span>
            <ArrowUpRightIcon aria-hidden="true" className="size-3" />
          </InlineButton>
        </>
      }
      actions={
        <>
          {work.executor.kind === "t3Provider" ? (
            <WorkInlineModelSelector
              executors={executors}
              selection={modelSelection}
              disabled={pending}
              onChange={onModelSelectionChange}
            />
          ) : null}
          {canRetryStart ? (
            <button
              type="button"
              data-silan-card-btn="primary"
              disabled={pending}
              onClick={onRetryStart}
            >
              <RotateCcwIcon aria-hidden="true" className="size-3" />
              <span>{gt("Retry")}</span>
            </button>
          ) : null}
        </>
      }
    />
  );
}

export function WorkFailureCard({
  environmentId,
  work,
  stateLabel,
  companionAvatar,
  actorName,
  onRememberSelection,
  onOpenWorkInPanel,
  onRetry,
}: {
  readonly environmentId: EnvironmentId;
  readonly work: SilanWork;
  readonly stateLabel: string;
  readonly companionAvatar: SilanCompanionAvatarInput;
  readonly actorName?: string | undefined;
  readonly onRememberSelection: () => void;
  readonly onOpenWorkInPanel?:
    | ((work: SilanWork, subtab?: "steps" | "diff" | "terminal") => void)
    | undefined;
  readonly onRetry?: (() => void) | undefined;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const delegation = work.delegation;
  const recordedAt = delegation?.finishedAt ?? delegation?.requestedAt ?? work.expiresAt;
  const timeLabel = formatDayAwareTimestamp(recordedAt, timestampFormat);
  const runnerName = delegation ? formatWorkRunnerName(delegation.instanceId) : null;
  const driverKind = delegation ? resolveWorkProviderDriverKind(delegation.instanceId) : null;
  const fallbackReason = formatWorkFailureReason(work, stateLabel, gt);
  const rawEvent = delegation?.events.at(-1)?.text?.trim();
  const failedCriterion = delegation?.result?.verification?.criteria.find(
    (criterion) => criterion.status === "fail",
  );
  // A dropped connection is not a sign-in problem: say so, and keep Retry as the only action.
  const networkFailure = isSilanNetworkErrorText(rawEvent);
  const reason = networkFailure
    ? gt(
        "The connection dropped before this task finished. Nothing was lost. Check your network, then retry.",
      )
    : rawEvent
      ? work.title
      : fallbackReason;
  const rawDetail = networkFailure
    ? work.title
    : rawEvent
      ? rawEvent
      : failedCriterion
        ? `${failedCriterion.path}${failedCriterion.reason ? ` · ${failedCriterion.reason}` : ""}`
        : work.title !== reason
          ? work.title
          : null;
  const errorDetail = rawDetail
    ? scrubSilanLocalAddresses(rawDetail, gt("this computer", { $context: "silan local address" }))
    : null;

  return (
    <SilanRecoveryCard
      ariaLabel={`${gt("Failed", { $context: "silan status label" })} · ${work.title}`}
      headerLead={
        <>
          <SilanCompanionAvatar avatar={companionAvatar} state="err" diameterPx={18} />
          <span className="min-w-0 truncate font-medium text-foreground">
            {actorName ?? work.title}
          </span>
          {runnerName ? (
            <>
              <span aria-hidden="true" className="text-muted-foreground">
                ·
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 text-foreground">
                {driverKind ? (
                  <ProviderInstanceIcon
                    driverKind={driverKind}
                    displayName={runnerName}
                    badgeContent="none"
                    size="compact"
                    iconClassName="size-3"
                  />
                ) : null}
                <span>{runnerName}</span>
              </span>
            </>
          ) : null}
          <span aria-hidden="true" className="text-muted-foreground">
            ·
          </span>
        </>
      }
      headline={gt("Failed", { $context: "silan status label" })}
      timestampLabel={timeLabel}
      reason={reason}
      errorDetail={errorDetail}
      leftLinks={
        <InlineButton
          tone="muted"
          onClick={() =>
            openWorkInWorkbenchFallback(environmentId, work, "terminal", onOpenWorkInPanel)
          }
        >
          <T>Open in panel</T>
        </InlineButton>
      }
      actions={
        <>
          {onRetry ? (
            <button
              type="button"
              data-silan-card-btn={networkFailure ? "primary" : "secondary"}
              onClick={onRetry}
            >
              <RotateCcwIcon aria-hidden="true" className="size-3" />
              <span>{gt("Retry")}</span>
            </button>
          ) : null}
          {networkFailure ? null : (
            <Link
              to="/settings/providers"
              search={{ environmentId }}
              data-silan-card-btn={onRetry ? "primary" : "secondary"}
              onClick={onRememberSelection}
            >
              <span>{gt("Sign in or check runner")}</span>
              <ArrowUpRightIcon aria-hidden="true" className="size-3" />
            </Link>
          )}
        </>
      }
    />
  );
}
