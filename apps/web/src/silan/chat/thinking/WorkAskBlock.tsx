import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import type { SilanCompanionAvatarInput } from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanDelegationAskRule } from "@t3tools/contracts/silan/delegation";
import type {
  SilanWork,
  SilanWorkExecutorOption,
  SilanWorkPendingReason,
} from "@t3tools/contracts/silan/work";
import { T, useGT, useMessages } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon, FileTextIcon } from "lucide-react";
import { useState } from "react";

import { PierreEntryIcon } from "../../../components/chat/PierreEntryIcon";
import { InlineButton } from "../../../components/ui/button";
import { useClientSettings } from "../../../hooks/useSettings";
import { useRenderedAppearance } from "../../../hooks/useTheme";
import { cn } from "../../../lib/utils";
import { silanTopicPanelRef, useRightPanelStore } from "../../../rightPanelStore";
import { serverEnvironment } from "../../../state/server";
import { formatDayAwareTimestamp } from "../../../timestampFormat";
import { SilanCompanionAvatar } from "../../silanAvatars";
import {
  hasWorkCredentialBindings,
  SilanWorkCredentialBindings,
} from "../credentials/SilanWorkCredentialBindings";
import { WorkInlineModelSelector } from "../inlineBlocks/WorkInlineModelSelector";
import {
  listWorkModels,
  resolveWorkModelSelection,
  type ResolvedWorkModelSelection,
  type WorkDraftModelSelection,
  type WorkExecutorCatalogEntry,
} from "../inlineBlocks/workWaveModelOptions.logic";
import {
  extractWorkFileBasename,
  formatWorkRunnerName,
  workAskKeyboardAction,
} from "./WorkApproval.logic";
import { isServerMcpWriteReason, resolveSilanWorkDisplayTitle } from "./silanWorkTitle.logic";

export interface WorkAskPagerProps {
  readonly index: number;
  readonly total: number;
  readonly onPrevious: () => void;
  readonly onNext: () => void;
  readonly bodyRef?: React.RefObject<HTMLDivElement | null>;
  readonly measuredHeight?: number | null;
}

function formatAskRule(rule: SilanDelegationAskRule, gt: ReturnType<typeof useGT>): string {
  switch (rule.kind) {
    case "action":
      return {
        send: gt("sending outside"),
        pay: gt("spending money"),
        deleteOutsideWorkdir: gt("deleting files outside the workspace"),
      }[rule.action];
    case "executor":
      return formatWorkRunnerName(rule.instanceId);
    case "path":
      return rule.glob;
    case "mcp":
      return rule.tool ? `${rule.server}/${rule.tool}` : rule.server;
    case "unknown":
      return rule.rawKind;
  }
}

function formatSinglePendingReason(
  reason: SilanWorkPendingReason,
  work: SilanWork,
  scope: NonNullable<SilanWork["approval"]>["scope"] | undefined,
  gt: ReturnType<typeof useGT>,
): string {
  switch (reason) {
    case "approvalMode":
      return gt("You set “Ask me every time”");
    case "userRequested":
      return approvalReasonText(work, gt) ?? gt("You asked to check with you first");
    case "askBefore":
      return work.approval?.matchedAskRule
        ? gt("Matched an “Ask me first” rule: {rule}", {
            rule: formatAskRule(work.approval.matchedAskRule, gt),
          })
        : gt("Matched an “Ask me first” rule");
    case "attemptsExceeded":
      return gt("Exceeds the {count}-attempt limit", {
        count: scope?.maxAttempts ?? work.budget,
      });
    case "minutesExceeded":
      return gt("Exceeds the {count}-minute limit", {
        count: scope?.maxMinutes ?? 60,
      });
    case "concurrencyLimit":
      return gt("{count} tasks already running", {
        count: scope?.maxConcurrent ?? 1,
      });
    case "noEnabledExecutors":
      return gt("No runners enabled. Enable one in Settings.");
    case "mcpWrite":
      return gt("Uses a tool to write");
    case "credentialUse":
      return gt("Uses saved credentials");
  }
}

function approvalReasonText(work: SilanWork, gt: ReturnType<typeof useGT>): string | null {
  const reason = work.approval?.reason?.trim();
  if (!reason) return null;
  return isServerMcpWriteReason(reason)
    ? gt("This can change data in another app or send messages for you.")
    : reason;
}

export function formatPendingReasons(work: SilanWork, gt: ReturnType<typeof useGT>): string {
  const reasons = work.approval?.pendingReasons ?? [];
  const scope = work.approval?.scope;
  const parts: string[] = [];
  for (const reason of reasons) {
    parts.push(formatSinglePendingReason(reason, work, scope, gt));
  }
  if (parts.length > 0) return parts.join(" · ");
  const reasonText = approvalReasonText(work, gt);
  if (reasonText) return reasonText;
  return work.categories.includes("write") ? gt("Writes files") : gt("Reads files");
}

function formatBoundaryFact(work: SilanWork, gt: ReturnType<typeof useGT>): string {
  const boundary = work.approval?.boundary;
  if (boundary?.writes.length) {
    return gt("It may have touched files outside the workspace: {paths}", {
      paths: boundary.writes.join(", "),
    });
  }
  return boundary?.summary ?? gt("It may have touched files outside the workspace.");
}

export function formatWorkFailureReason(
  work: SilanWork,
  stateLabel: string,
  gt: ReturnType<typeof useGT>,
): string {
  if (stateLabel === "needsVerification") {
    return gt("The outcome could not be confirmed. Silan stopped here without retrying.");
  }
  if (stateLabel === "expired") {
    return gt("Expired before running.");
  }
  if (stateLabel === "cancelled") {
    return gt("Stopped before finishing.");
  }
  if (stateLabel === "userRejected") {
    return gt("You rejected this result.");
  }
  if (stateLabel === "verificationFailed") {
    const failed = work.delegation?.result?.verification?.criteria.find(
      (criterion) => criterion.status === "fail",
    );
    if (failed) {
      return gt("Verification check did not pass: {criterion}", {
        criterion: failed.description,
      });
    }
    return gt("Acceptance checks did not pass.");
  }
  const latestEvent = work.delegation?.events.at(-1)?.text?.trim();
  return latestEvent || gt("Stopped after an execution error.");
}

export function WorkCriteria({ work }: { readonly work: SilanWork }) {
  const gt = useGT();
  const result = work.delegation?.result;
  if (!work.acceptance?.length) return null;
  const occurrences = new Map<string, number>();
  const stateLabels = {
    pass: gt("Pass"),
    fail: gt("Fail"),
    needsJudgement: gt("Needs judgement"),
  };
  const checkLabels = {
    fileExists: gt("File exists"),
    csvColumns: gt("Expected columns"),
    csvRowCount: gt("Expected rows"),
    textContains: gt("Expected text"),
    jsonParses: gt("Valid JSON"),
  };
  const reasons = {
    checkMismatch: gt("Check did not match"),
    fileNotRecorded: gt("File was not recorded"),
    resultChanged: gt("File changed after execution"),
    fileTooLarge: gt("File exceeds the verification limit"),
    invalidText: gt("Invalid UTF-8"),
    invalidCsv: gt("Invalid CSV"),
    invalidJson: gt("Invalid JSON"),
  };
  return (
    <section className="space-y-1">
      <h4 className="text-xs font-medium text-muted-foreground">
        <T>Acceptance criteria</T>
      </h4>
      <ol className="space-y-1">
        {work.acceptance.map(({ description, check }, index) => {
          const identity = JSON.stringify([description, check]);
          const occurrence = (occurrences.get(identity) ?? 0) + 1;
          occurrences.set(identity, occurrence);
          const outcome = result?.verification?.criteria[index];
          const evidence =
            outcome?.status === "pass" || outcome?.status === "fail" ? outcome.evidence : undefined;
          const path = evidence?.path ?? check?.path;
          const state = outcome?.status ?? (result && !check ? "needsJudgement" : undefined);
          const expected =
            check?.kind === "csvColumns"
              ? check.columns.join(", ")
              : check?.kind === "textContains"
                ? check.text
                : check?.kind === "csvRowCount"
                  ? [
                      ...(check.min === undefined ? [] : [`≥${check.min}`]),
                      ...(check.max === undefined ? [] : [`≤${check.max}`]),
                    ].join(" ")
                  : undefined;
          return (
            <li key={`${identity}-${occurrence}`} className="text-xs wrap-anywhere">
              <div className="flex flex-wrap gap-x-2">
                <span className="text-foreground">{description}</span>
                {state ? (
                  <span
                    className={
                      state === "fail" ? "text-destructive-foreground" : "text-muted-foreground"
                    }
                  >
                    {stateLabels[state]}
                  </span>
                ) : null}
              </div>
              {path ||
              check ||
              evidence?.rowCount !== undefined ||
              evidence?.columns ||
              evidence?.quote ||
              (outcome?.status === "fail" && outcome.reason) ? (
                <div className="flex flex-wrap gap-x-2 text-muted-foreground">
                  {path ? <code>{path}</code> : null}
                  {check ? (
                    <span>
                      {checkLabels[check.kind]} {expected}
                    </span>
                  ) : null}
                  {evidence?.rowCount !== undefined ? (
                    <span>
                      {gt("Rows")} {evidence.rowCount}
                    </span>
                  ) : null}
                  {evidence?.columns ? <span>{evidence.columns.join(", ")}</span> : null}
                  {evidence?.quote ? <q className="whitespace-pre-wrap">{evidence.quote}</q> : null}
                  {outcome?.status === "fail" && outcome.reason ? (
                    <span>{reasons[outcome.reason]}</span>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function WorkAskBlock({
  environmentId,
  work,
  askKind,
  resultLabel,
  pending,
  failure,
  onPrimary,
  onSecondary,
  companionAvatar,
  actorName,
  pager,
  onOpenWorkInPanel,
  executors: explicitExecutors,
  modelSelection: controlledSelection,
  onModelSelectionChange,
  onApproveWithSelection,
}: {
  readonly environmentId: EnvironmentId;
  readonly work: SilanWork;
  readonly askKind: "proposal" | "review" | "boundary";
  readonly resultLabel: string;
  readonly pending: boolean;
  readonly failure: boolean;
  readonly onPrimary: (() => void) | undefined;
  readonly onSecondary: (() => void) | undefined;
  readonly companionAvatar?: SilanCompanionAvatarInput | undefined;
  readonly actorName?: string | undefined;
  readonly pager?: WorkAskPagerProps | undefined;
  readonly onRememberSelection?: (() => void) | undefined;
  readonly onOpenWorkInPanel?:
    | ((work: SilanWork, subtab?: "steps" | "diff" | "terminal") => void)
    | undefined;
  readonly executors?:
    | ReadonlyArray<SilanWorkExecutorOption | WorkExecutorCatalogEntry>
    | undefined;
  readonly modelSelection?: ResolvedWorkModelSelection | undefined;
  readonly onModelSelectionChange?: ((patch: WorkDraftModelSelection) => void) | undefined;
  readonly onApproveWithSelection?: ((selection: ResolvedWorkModelSelection) => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const displayTitle = resolveSilanWorkDisplayTitle(work, m);
  const resolvedTheme = useRenderedAppearance();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const [inspectOpen, setInspectOpen] = useState(false);
  const [focusScope, setFocusScope] = useState<"none" | "card" | "child">("none");
  const [localDraft, setLocalDraft] = useState<WorkDraftModelSelection>({});
  const hasCredentialData = hasWorkCredentialBindings(work);

  const executors =
    explicitExecutors ??
    listWorkModels(serverConfig?.providers ?? [], serverConfig?.settings.silanDelegation);
  const effectiveSelection =
    controlledSelection ??
    resolveWorkModelSelection({
      work,
      executors,
      draft: localDraft,
    });
  const handleModelChange = (patch: WorkDraftModelSelection) => {
    if (onModelSelectionChange) {
      onModelSelectionChange(patch);
    } else {
      setLocalDraft((prev) => ({ ...prev, ...patch }));
    }
  };

  const canRunPrimary = onApproveWithSelection !== undefined || onPrimary !== undefined;
  const triggerPrimary = () => {
    if (askKind === "proposal" && onApproveWithSelection) {
      onApproveWithSelection(effectiveSelection);
      return;
    }
    onPrimary?.();
  };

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
        title: displayTitle,
        subtab,
      });
  };

  const recordedAt = work.approval?.boundary?.at ?? work.approval?.at ?? work.expiresAt;
  const formattedTime = formatDayAwareTimestamp(recordedAt, timestampFormat);
  const waitingFact =
    askKind === "boundary"
      ? formatBoundaryFact(work, gt)
      : askKind === "review"
        ? resultLabel === "verified"
          ? gt("All acceptance checks passed")
          : gt("Some acceptance checks did not pass")
        : formatPendingReasons(work, gt);

  const primaryLabel = askKind === "proposal" ? gt("Allow") : gt("Accept");
  const secondaryLabel = askKind === "proposal" ? gt("No") : gt("Reject");
  const needsSettingsLink =
    askKind === "proposal" && work.approval?.pendingReasons?.includes("noEnabledExecutors");

  const avatarInput: SilanCompanionAvatarInput = companionAvatar ?? {
    title: actorName ?? work.title,
    summary: work.goal,
    runnerInstanceId:
      effectiveSelection.instanceId ??
      work.delegation?.instanceId ??
      work.approval?.selectedInstanceId,
  };

  const filePaths =
    work.delegation?.result?.files.map(({ path }) => path) ??
    work.approval?.boundary?.writes ??
    work.inputs.map(({ name }) => name);
  const fileCount = filePaths.length;
  const insetPrimary =
    fileCount > 0
      ? filePaths.map(extractWorkFileBasename).slice(0, 3).join(", ")
      : work.mcpOperation
        ? work.mcpOperation.label
        : waitingFact;
  const insetSecondary = fileCount > 0 || work.mcpOperation ? waitingFact : null;

  const inspectLabel = inspectOpen
    ? gt("Hide details")
    : fileCount > 0
      ? gt("Inspect {count, plural, one {# file} other {# files}}", {
          count: fileCount,
          $context: "silan approval inspect files",
        })
      : gt("Inspect");

  const showModelSelector = askKind === "proposal" && work.executor.kind === "t3Provider";

  return (
    <article
      data-silan-ask=""
      data-silan-card="ask"
      tabIndex={0}
      aria-label={`${gt("Needs approval")} · ${displayTitle}`}
      className="outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      onFocus={(event) => {
        setFocusScope(event.target === event.currentTarget ? "card" : "child");
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocusScope("none");
        }
      }}
      onKeyDown={(event) => {
        const target = event.target;
        const onInteractiveChild =
          target !== event.currentTarget &&
          target instanceof HTMLElement &&
          target.closest("button, a, input, textarea, select, [role='button']") !== null;
        const action = workAskKeyboardAction({
          key: event.key,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
          isComposing: event.nativeEvent.isComposing,
          onInteractiveChild,
          canPrimary: canRunPrimary && !pending,
          canSecondary: onSecondary !== undefined && !pending,
        });
        if (action === "primary") {
          event.preventDefault();
          triggerPrimary();
        } else if (action === "secondary") {
          event.preventDefault();
          event.stopPropagation();
          onSecondary?.();
        }
      }}
    >
      <div data-silan-card-bar="ask" className="flex items-center gap-1.5 px-3.5 py-1 text-xs">
        <SilanCompanionAvatar avatar={avatarInput} state="wait" diameterPx={18} />
        <span className="min-w-0 truncate font-medium text-foreground">{actorName ?? "Silan"}</span>
        <span data-silan-card-dot="" aria-hidden="true" className="ms-1" />
        <span className="shrink-0 text-muted-foreground">{gt("Needs approval")}</span>
        {pager ? (
          <span
            data-silan-mono=""
            className="ms-auto inline-flex items-center gap-1 text-xs text-muted-foreground"
          >
            <button
              type="button"
              aria-label={gt("Previous pending item")}
              className="inline-grid size-4.5 cursor-pointer place-items-center rounded-sm text-muted-foreground outline-none hover:bg-silan-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              onClick={pager.onPrevious}
            >
              <ChevronLeftIcon className="size-3" />
            </button>
            <span>
              {pager.index + 1} / {pager.total}
            </span>
            <button
              type="button"
              aria-label={gt("Next pending item")}
              className="inline-grid size-4.5 cursor-pointer place-items-center rounded-sm text-muted-foreground outline-none hover:bg-silan-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              onClick={pager.onNext}
            >
              <ChevronRightIcon className="size-3" />
            </button>
          </span>
        ) : (
          <span data-silan-mono="" className="ms-auto shrink-0 text-xs text-muted-foreground">
            {formattedTime}
          </span>
        )}
      </div>

      <div
        style={pager?.measuredHeight != null ? { height: `${pager.measuredHeight}px` } : undefined}
        className={cn(
          pager?.measuredHeight != null &&
            "overflow-hidden transition-[height] duration-150 ease-out motion-reduce:transition-none",
        )}
      >
        <div ref={pager?.bodyRef} className="px-3.5 py-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1 text-sm leading-5.5 font-medium text-foreground wrap-anywhere">
              {displayTitle}
            </div>
            {showModelSelector ? (
              <WorkInlineModelSelector
                executors={executors}
                selection={effectiveSelection}
                disabled={pending}
                onChange={handleModelChange}
              />
            ) : null}
          </div>
          {insetPrimary && (fileCount > 0 || Boolean(work.mcpOperation) || !hasCredentialData) ? (
            <div
              data-silan-card-inset=""
              className="mt-2.5 flex items-center gap-2 px-2.5 py-1.5 text-xs text-muted-foreground"
            >
              {fileCount > 0 ? (
                <PierreEntryIcon
                  pathValue={filePaths[0]!}
                  kind="file"
                  theme={resolvedTheme}
                  className="size-3.5 shrink-0"
                />
              ) : (
                <FileTextIcon
                  aria-hidden="true"
                  className="size-3 shrink-0 text-muted-foreground"
                />
              )}
              <span
                data-silan-mono={fileCount > 0 || Boolean(work.mcpOperation) ? "" : undefined}
                className="min-w-0 truncate text-foreground"
              >
                {insetPrimary}
              </span>
              {insetSecondary ? (
                <span className="ms-auto max-w-44 shrink-0 truncate text-muted-foreground">
                  {insetSecondary}
                </span>
              ) : null}
            </div>
          ) : null}
          {hasCredentialData ? (
            <SilanWorkCredentialBindings
              environmentId={environmentId}
              work={work}
              actorName={actorName}
            />
          ) : null}
          <div
            className="silan-collapse-row"
            data-collapsed={inspectOpen ? undefined : "true"}
            aria-hidden={!inspectOpen}
            inert={!inspectOpen}
          >
            <div>
              <div className="mt-3 space-y-2 border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
                {work.goal !== work.title ? (
                  <p className="text-xs leading-5 text-foreground whitespace-pre-wrap wrap-anywhere">
                    {work.goal}
                  </p>
                ) : null}
                {work.mcpOperation ? (
                  <div className="space-y-1">
                    <p className="text-foreground">
                      <T>External tool write</T>
                      {" · "}
                      {work.mcpOperation.label}
                    </p>
                    <pre className="rounded-md bg-silan-mist p-2 font-mono text-xs whitespace-pre-wrap wrap-anywhere">
                      {JSON.stringify(work.mcpOperation.arguments, null, 2)}
                    </pre>
                  </div>
                ) : null}
                {work.inputs.length > 0 ? (
                  <p className="wrap-anywhere">
                    <T>Read-only inputs</T>
                    {" · "}
                    {work.inputs.map(({ name }) => name).join(", ")}
                  </p>
                ) : null}
                <WorkCriteria work={work} />
                {work.delegation?.result?.files.length ? (
                  <ul className="space-y-1 font-mono text-xs text-foreground">
                    {work.delegation.result.files.map(({ path }) => (
                      <li key={path} className="flex items-center gap-1.5 wrap-anywhere">
                        <PierreEntryIcon
                          pathValue={path}
                          kind="file"
                          theme={resolvedTheme}
                          className="size-3.5 shrink-0"
                        />
                        <span>{path}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </div>
          </div>
          {failure ? (
            <p role="alert" className="mt-2 text-xs text-destructive-foreground">
              <T>Could not update this task. Try again.</T>
            </p>
          ) : null}
        </div>
      </div>

      <div
        data-silan-card-foot=""
        className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-1.5"
      >
        <span className="inline-flex flex-wrap items-center gap-3 text-xs">
          <InlineButton
            tone="muted"
            aria-expanded={inspectOpen}
            onClick={() => setInspectOpen((open) => !open)}
          >
            {inspectLabel}
          </InlineButton>
          {work.delegation?.threadId || fileCount > 0 || Boolean(onOpenWorkInPanel) ? (
            <InlineButton
              tone="default"
              onClick={() => openInWorkbench(fileCount > 0 ? "diff" : "steps")}
            >
              {fileCount > 0 ? <T>View diff in panel</T> : <T>Open in panel</T>}
            </InlineButton>
          ) : null}
          {needsSettingsLink ? (
            <InlineButton tone="default" render={<Link to="/settings/providers" />}>
              <T context="silan action">Open settings</T>
            </InlineButton>
          ) : null}
        </span>
        {canRunPrimary || onSecondary ? (
          <div className="ms-auto inline-flex items-center gap-2">
            {onSecondary ? (
              <button
                type="button"
                data-silan-card-btn="secondary"
                disabled={pending}
                onClick={onSecondary}
              >
                <span>{secondaryLabel}</span>
              </button>
            ) : null}
            {canRunPrimary ? (
              <button
                type="button"
                data-silan-card-btn="primary"
                disabled={pending}
                onClick={triggerPrimary}
              >
                <span>{primaryLabel}</span>
                {focusScope === "card" ? (
                  <kbd data-silan-card-kcap="" aria-hidden="true">
                    ⏎
                  </kbd>
                ) : null}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}
