import { useAtomValue } from "@effect/atom-react";
import type { SilanCompanionAvatarInput } from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { SilanBotRosterEntry } from "@t3tools/contracts/silan/bots";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import type {
  SilanWork,
  SilanWorkExecutorOption,
  SilanWorkId,
  SilanWorkProgress,
} from "@t3tools/contracts/silan/work";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { CheckIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import { InlineButton } from "../../../components/ui/button";
import { useDeadlinePassed } from "../../../hooks/useDeadline";
import { useNowSecond } from "../../../hooks/useNowSecond";
import { useClientSettings } from "../../../hooks/useSettings";
import { cn, randomUUID } from "../../../lib/utils";
import { useEnvironmentQuery } from "../../../state/query";
import { serverEnvironment } from "../../../state/server";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import { formatDayAwareTimestamp } from "../../../timestampFormat";
import { rememberSilanRouteSelection } from "../../shell/silanShellState";
import {
  openWorkInWorkbenchFallback,
  WorkBlockedStartCard,
  WorkFailureCard,
} from "../inlineBlocks/SilanRecoveryCard";
import { SilanWorkBatchApprovalWave } from "../inlineBlocks/SilanWorkBatchApprovalWave";
import { SilanWorkMergeProposalList } from "../inlineBlocks/SilanWorkMergeProposalBlock";
import { SilanWorkWaveMatrix } from "../inlineBlocks/SilanWorkWaveMatrix";
import { SilanWorkWaveTopology } from "../inlineBlocks/SilanWorkWaveTopology";
import {
  buildApproveWorkDecisionInput,
  listWorkModels,
  mergeLiveWorkProgress,
  resolveWorkModelSelection,
  resolveWorkPostApprovalState,
  type ResolvedWorkModelSelection,
  type WorkDraftModelSelection,
  type WorkExecutorCatalogEntry,
} from "../inlineBlocks/workWaveModelOptions.logic";
import {
  classifySilanWork,
  selectDefaultExpandedWorkId,
  type WorkDecisionReceipt,
} from "./WorkApproval.logic";
import { WorkAskBlock } from "./WorkAskBlock";
import { WorkItemRow } from "./WorkItemRow";

export { SilanRecoveryCard } from "../inlineBlocks/SilanRecoveryCard";
export { WorkAskBlock } from "./WorkAskBlock";

const emptyWorks: ReadonlyArray<SilanWork> = [];
const emptyBots: ReadonlyArray<SilanBotRosterEntry> = [];
const fallbackDenyAtom = Atom.make(false);

function resolveBotDefaultCodingRunner(bot: SilanBotRosterEntry | undefined) {
  return bot?.defaultRunner.kind === "codingCli"
    ? { instanceId: bot.defaultRunner.instanceId, model: bot.defaultRunner.model }
    : undefined;
}

export function useConversationWorks(
  environmentId: EnvironmentId,
  conversationId: SilanConversationId | null,
  followEnd: (countAsUpdate?: boolean) => void,
) {
  const supported = useAtomValue(silan.workCapability(environmentId));
  const query = useEnvironmentQuery(
    supported && conversationId ? silan.workAtom(environmentId, conversationId) : null,
  );
  const works = query.data?.works ?? emptyWorks;
  const newest = works[0]?.id;
  const worksKey = conversationId ? `${environmentId}:${conversationId}` : null;
  const hydratedWorksRef = useRef<{ key: string | null; newest: SilanWorkId | undefined }>({
    key: null,
    newest: undefined,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows newly proposed or started Work without counting initial hydration as behind updates
  useLayoutEffect(() => {
    if (worksKey === null || query.data === undefined) {
      return;
    }
    const prev = hydratedWorksRef.current;
    const isInitialHydration = prev.key !== worksKey;
    hydratedWorksRef.current = { key: worksKey, newest };
    followEnd(!isInitialHydration && newest !== undefined && newest !== prev.newest);
  }, [followEnd, newest, query.data, worksKey]);
  const defaultExpandedId = selectDefaultExpandedWorkId(works);
  const [expandedOverrides, setExpandedOverrides] = useState<ReadonlyMap<SilanWorkId, boolean>>(
    () => new Map(),
  );
  const isExpanded = (id: SilanWorkId) => expandedOverrides.get(id) ?? id === defaultExpandedId;
  const toggleExpanded = (id: SilanWorkId) => {
    setExpandedOverrides((previous) => {
      const current = previous.get(id) ?? id === defaultExpandedId;
      const next = new Map(previous);
      next.set(id, !current);
      return next;
    });
  };
  return {
    works,
    error: query.error !== null,
    refresh: query.refresh,
    isExpanded,
    toggleExpanded,
  };
}

export function WorkListError({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
      <T>Could not load tasks.</T>
      <span className="text-xs">
        <InlineButton tone="default" onClick={onRetry}>
          <T>Try again</T>
        </InlineButton>
      </span>
    </div>
  );
}

export function WorkEntries({
  environmentId,
  explicitEnvironmentId,
  works,
  refresh,
  isExpanded,
  onToggleExpanded,
  onRetryFailedWork,
  onOpenWorkInPanel,
  executorOptions,
  suppressVerificationBlocks = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly works: ReadonlyArray<SilanWork>;
  readonly refresh: () => void;
  readonly isExpanded: (id: SilanWorkId) => boolean;
  readonly onToggleExpanded: (id: SilanWorkId) => void;
  readonly onRetryFailedWork?: ((work: SilanWork) => void) | undefined;
  readonly onOpenWorkInPanel?:
    | ((work: SilanWork, subtab?: "steps" | "diff" | "terminal") => void)
    | undefined;
  readonly executorOptions?:
    | ReadonlyArray<SilanWorkExecutorOption | WorkExecutorCatalogEntry>
    | undefined;
  readonly suppressVerificationBlocks?: boolean | undefined;
}) {
  const now = useNowSecond();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const botRosterResult = useAtomValue(silan.botRosterAtom(environmentId));
  const bots = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value.bots : emptyBots;

  const [draftSelections, setDraftSelections] = useState<
    ReadonlyMap<SilanWorkId, WorkDraftModelSelection>
  >(() => new Map());
  const [selectedWorkId, setSelectedWorkId] = useState<SilanWorkId | null>(null);

  if (works.length === 0) return null;

  const executors =
    executorOptions ??
    listWorkModels(serverConfig?.providers ?? [], serverConfig?.settings.silanDelegation);

  const updateDraftSelection = (workId: SilanWorkId, patch: WorkDraftModelSelection) => {
    setDraftSelections((prev) => {
      const current = prev.get(workId) ?? {};
      const next = new Map(prev);
      next.set(workId, { ...current, ...patch });
      return next;
    });
  };

  const resolveSelectionForWork = (work: SilanWork): ResolvedWorkModelSelection => {
    const assignedBot =
      work.botId !== undefined ? bots.find((entry) => entry.id === work.botId) : undefined;
    return resolveWorkModelSelection({
      work,
      executors,
      draft: draftSelections.get(work.id),
      defaultBotRunner: resolveBotDefaultCodingRunner(assignedBot),
    });
  };

  const proposedWorks = works.filter(
    (work) => work.status === "proposed" && Date.parse(work.expiresAt) > now,
  );
  const hasBatchProposals = proposedWorks.length >= 2;
  const proposedIds = hasBatchProposals ? new Set(proposedWorks.map((work) => work.id)) : null;
  const remainingWorks = proposedIds ? works.filter((work) => !proposedIds.has(work.id)) : works;

  const handleSelectWorkFromViz = (work: SilanWork) => {
    setSelectedWorkId((prev) => (prev === work.id ? null : work.id));
    openWorkInWorkbenchFallback(
      environmentId,
      work,
      work.delegation?.result?.gitHandoff || (work.delegation?.result?.files.length ?? 0) > 0
        ? "diff"
        : "steps",
      onOpenWorkInPanel,
    );
  };

  return (
    <div className="flex flex-col gap-3.5">
      <SilanWorkWaveTopology
        works={works}
        selectedWorkId={selectedWorkId}
        onSelectWork={handleSelectWorkFromViz}
      />

      {hasBatchProposals ? (
        <SilanWorkBatchApprovalWave
          environmentId={environmentId}
          works={proposedWorks}
          executors={executors}
          selectedWorkId={selectedWorkId}
          resolveSelection={resolveSelectionForWork}
          onChangeSelection={updateDraftSelection}
          onSelectWork={handleSelectWorkFromViz}
          refresh={refresh}
        />
      ) : null}

      {remainingWorks.length > 0 ? (
        <div
          className={cn(
            "flex flex-col gap-2.5",
            remainingWorks.length >= 2 &&
              "relative ps-4 before:absolute before:inset-y-2.5 before:start-1 before:w-px before:bg-border/80",
          )}
        >
          {remainingWorks.map((work) => (
            <WorkEntry
              key={work.id}
              environmentId={environmentId}
              explicitEnvironmentId={explicitEnvironmentId}
              work={work}
              bots={bots}
              executors={executors}
              modelSelection={resolveSelectionForWork(work)}
              onModelSelectionChange={(patch) => updateDraftSelection(work.id, patch)}
              highlighted={selectedWorkId === work.id}
              refresh={refresh}
              expanded={isExpanded(work.id)}
              onToggleExpanded={() => onToggleExpanded(work.id)}
              onRetryFailedWork={onRetryFailedWork}
              onOpenWorkInPanel={onOpenWorkInPanel}
            />
          ))}
        </div>
      ) : null}

      {!suppressVerificationBlocks ? (
        <>
          <SilanWorkWaveMatrix
            environmentId={environmentId}
            works={works}
            selectedWorkId={selectedWorkId}
            onSelectWork={handleSelectWorkFromViz}
            onRefresh={refresh}
          />
          <SilanWorkMergeProposalList
            environmentId={environmentId}
            works={works}
            onOpenWorkInPanel={(work) =>
              openWorkInWorkbenchFallback(environmentId, work, "diff", onOpenWorkInPanel)
            }
            onRefresh={refresh}
          />
        </>
      ) : null}
    </div>
  );
}

type WorkAction = "approve" | "revoke" | "cancel" | "accept" | "reject";

function WorkEntry({
  environmentId,
  explicitEnvironmentId,
  work,
  bots,
  executors,
  modelSelection,
  onModelSelectionChange,
  highlighted,
  refresh,
  expanded,
  onToggleExpanded,
  onRetryFailedWork,
  onOpenWorkInPanel,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly work: SilanWork;
  readonly bots: ReadonlyArray<SilanBotRosterEntry>;
  readonly executors: ReadonlyArray<SilanWorkExecutorOption | WorkExecutorCatalogEntry>;
  readonly modelSelection: ResolvedWorkModelSelection;
  readonly onModelSelectionChange: (patch: WorkDraftModelSelection) => void;
  readonly highlighted: boolean;
  readonly refresh: () => void;
  readonly expanded: boolean;
  readonly onToggleExpanded: () => void;
  readonly onRetryFailedWork?: ((work: SilanWork) => void) | undefined;
  readonly onOpenWorkInPanel?:
    | ((work: SilanWork, subtab?: "steps" | "diff" | "terminal") => void)
    | undefined;
}) {
  const canApprove = useAtomValue(silan.approveWork.permissionAtom(environmentId));
  const canRevoke = useAtomValue(silan.revokeWork.permissionAtom(environmentId));
  const canAcceptResult = useAtomValue(silan.acceptWork.permissionAtom(environmentId));
  const canRejectResult = useAtomValue(silan.rejectWork.permissionAtom(environmentId));
  const canCancel = useAtomValue(silan.cancelWork.permissionAtom(environmentId));
  const canStart = useAtomValue(
    typeof silan.startWork?.permissionAtom === "function"
      ? silan.startWork.permissionAtom(environmentId)
      : fallbackDenyAtom,
  );
  const approve = useAtomCommand(silan.approveWork, {
    label: "silan-approve-work",
    reportFailure: false,
  });
  const revoke = useAtomCommand(silan.revokeWork, {
    label: "silan-revoke-work",
    reportFailure: false,
  });
  const startWork = useAtomCommand(silan.startWork, {
    label: "silan-start-work",
    reportFailure: false,
  });
  const cancel = useAtomCommand(silan.cancelWork, {
    label: "silan-cancel-work",
    reportFailure: false,
  });
  const accept = useAtomCommand(silan.acceptWork, {
    label: "silan-accept-work",
    reportFailure: false,
  });
  const reject = useAtomCommand(silan.rejectWork, {
    label: "silan-reject-work",
    reportFailure: false,
  });

  const streamedProgress = useAtomValue(
    silan.workProgress(environmentId)(work.conversationId)(work.id),
  );
  const assignedBot =
    work.botId !== undefined ? bots.find((entry) => entry.id === work.botId) : undefined;
  const companionAvatar: SilanCompanionAvatarInput = {
    seed: assignedBot?.avatar.seed,
    title: assignedBot?.name ?? work.title,
    summary: assignedBot?.summary ?? work.goal,
    runnerInstanceId:
      work.delegation?.instanceId ?? work.approval?.selectedInstanceId ?? modelSelection.instanceId,
  };
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState(false);
  const lastCommand = useRef<{
    workId: SilanWorkId;
    revision: number;
    action: WorkAction;
    attempt?: number;
    id: CommandId;
  } | null>(null);

  const active = work.status === "proposed" || work.status === "approved";
  const expiresAt = Date.parse(work.expiresAt);
  const expired = useDeadlinePassed(active ? expiresAt : null);
  const { state, surface, decision } = classifySilanWork(work, expired);
  const postApproval = resolveWorkPostApprovalState(work, expired);
  const delegation = work.delegation;
  const progress: SilanWorkProgress | undefined = mergeLiveWorkProgress(
    delegation?.progress,
    streamedProgress,
    delegation?.attempt,
  );

  const available = {
    approve: state.approval === "proposed" && canApprove,
    revoke: (state.approval === "proposed" || state.approval === "approved") && canRevoke,
    cancel: state.running && canCancel,
    accept: state.canAccept && canAcceptResult,
    reject: state.canReject && canRejectResult,
  };

  const rememberTopicSelection = () => {
    rememberSilanRouteSelection({
      explicitEnvironmentId,
      resolvedEnvironmentId: environmentId,
      conversationId: work.conversationId,
    });
  };

  async function decide(action: WorkAction, chosenSelection?: ResolvedWorkModelSelection) {
    if (pending || !available[action]) return;
    const attemptAction = action === "cancel" || action === "accept" || action === "reject";
    const attempt = attemptAction ? delegation?.attempt : undefined;
    if (attemptAction && attempt === undefined) return;
    if (
      lastCommand.current?.workId !== work.id ||
      lastCommand.current.revision !== work.revision ||
      lastCommand.current.action !== action ||
      lastCommand.current.attempt !== attempt
    ) {
      lastCommand.current = {
        workId: work.id,
        revision: work.revision,
        action,
        ...(attempt === undefined ? {} : { attempt }),
        id: CommandId.make(randomUUID()),
      };
    }
    setPending(true);
    setFailure(false);
    const baseInput = {
      conversationId: work.conversationId,
      workId: work.id,
      expectedRevision: work.revision,
      commandId: lastCommand.current.id,
    };
    const result =
      attemptAction && attempt !== undefined
        ? await { cancel, accept, reject }[action]({
            environmentId,
            input: { ...baseInput, attempt },
          })
        : action === "approve"
          ? await approve({
              environmentId,
              input: buildApproveWorkDecisionInput({
                work,
                commandId: lastCommand.current.id,
                selection: chosenSelection ?? modelSelection,
              }),
            })
          : await revoke({ environmentId, input: baseInput });
    setFailure(result._tag === "Failure");
    refresh();
    setPending(false);
  }

  async function retryBlockedStart() {
    if (pending || !canStart || !modelSelection.instanceId || !modelSelection.model) return;
    setPending(true);
    setFailure(false);
    const result = await startWork({
      environmentId,
      input: {
        conversationId: work.conversationId,
        workId: work.id,
        expectedRevision: work.revision,
        commandId: CommandId.make(randomUUID()),
        instanceId: modelSelection.instanceId,
        model: modelSelection.model,
        ...(modelSelection.options && modelSelection.options.length > 0
          ? { options: modelSelection.options }
          : {}),
      },
    });
    setFailure(result._tag === "Failure");
    refresh();
    setPending(false);
  }

  if (postApproval?.kind === "queued_to_start") {
    return (
      <div className="min-w-0 space-y-2">
        <WorkItemRow
          environmentId={environmentId}
          work={work}
          progress={progress}
          tone="waiting"
          avatar="wait"
          companionAvatar={companionAvatar}
          actorName={assignedBot?.name}
          stateLabel={state.label}
          running={false}
          expanded={false}
          highlighted={highlighted}
          queuedToStart
          onToggleExpanded={onToggleExpanded}
          onOpenWorkInPanel={onOpenWorkInPanel}
          canStop={false}
          canUndoQueued={available.revoke && work.delegation === undefined}
          pending={pending}
          failure={failure}
          onStop={() => {}}
          onUndoQueued={() => void decide("revoke")}
        />
      </div>
    );
  }

  if (postApproval?.kind === "blocked") {
    return (
      <div className="min-w-0 space-y-2">
        <WorkBlockedStartCard
          environmentId={environmentId}
          work={work}
          blockReason={postApproval.reason}
          companionAvatar={companionAvatar}
          actorName={assignedBot?.name}
          executors={executors}
          modelSelection={modelSelection}
          onModelSelectionChange={onModelSelectionChange}
          pending={pending}
          failure={failure}
          canRetryStart={
            canStart && Boolean(modelSelection.instanceId) && Boolean(modelSelection.model)
          }
          canWithdraw={available.revoke && work.delegation === undefined}
          onRememberSelection={rememberTopicSelection}
          onOpenWorkInPanel={onOpenWorkInPanel}
          onRetryStart={() => void retryBlockedStart()}
          onWithdraw={() => void decide("revoke")}
        />
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-2">
      {surface.kind === "ask" ? (
        <WorkAskBlock
          environmentId={environmentId}
          work={work}
          askKind={surface.askKind}
          resultLabel={state.label}
          pending={pending}
          failure={failure}
          companionAvatar={companionAvatar}
          actorName={assignedBot?.name}
          executors={executors}
          modelSelection={modelSelection}
          onModelSelectionChange={onModelSelectionChange}
          onRememberSelection={rememberTopicSelection}
          onOpenWorkInPanel={onOpenWorkInPanel}
          onApproveWithSelection={
            surface.askKind === "proposal" && available.approve
              ? (sel) => void decide("approve", sel)
              : undefined
          }
          onPrimary={
            surface.askKind === "proposal"
              ? available.approve
                ? () => void decide("approve", modelSelection)
                : undefined
              : surface.canPrimary && available.accept
                ? () => void decide("accept")
                : undefined
          }
          onSecondary={
            surface.askKind === "proposal"
              ? available.revoke
                ? () => void decide("revoke")
                : undefined
              : surface.canSecondary && available.reject
                ? () => void decide("reject")
                : undefined
          }
        />
      ) : null}
      {surface.kind === "failure" ? (
        <WorkFailureCard
          environmentId={environmentId}
          work={work}
          stateLabel={state.label}
          companionAvatar={companionAvatar}
          actorName={assignedBot?.name}
          onRememberSelection={rememberTopicSelection}
          onOpenWorkInPanel={onOpenWorkInPanel}
          onRetry={onRetryFailedWork ? () => onRetryFailedWork(work) : undefined}
        />
      ) : null}
      {surface.kind === "row" ? (
        <WorkItemRow
          environmentId={environmentId}
          work={work}
          progress={progress}
          tone={surface.tone}
          avatar={surface.avatar}
          companionAvatar={companionAvatar}
          actorName={assignedBot?.name}
          stateLabel={state.label}
          running={state.running}
          expanded={expanded}
          highlighted={highlighted}
          onToggleExpanded={onToggleExpanded}
          onRememberSelection={rememberTopicSelection}
          onOpenWorkInPanel={onOpenWorkInPanel}
          canStop={available.cancel}
          pending={pending}
          failure={failure}
          onStop={() => void decide("cancel")}
        />
      ) : null}
      {decision ? (
        <WorkDecisionLine
          work={work}
          decision={decision}
          pending={pending}
          canUndo={decision.kind !== "revoked" && decision.canUndo && available.revoke}
          onUndo={() => void decide("revoke")}
        />
      ) : null}
    </div>
  );
}

function WorkDecisionLine({
  work,
  decision,
  pending,
  canUndo,
  onUndo,
}: {
  readonly work: SilanWork;
  readonly decision: WorkDecisionReceipt;
  readonly pending: boolean;
  readonly canUndo: boolean;
  readonly onUndo: () => void;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  if (decision.kind === "revoked") {
    return (
      <div className="flex items-baseline gap-2 text-sm leading-6 text-muted-foreground">
        <span>{gt("Withdrawn: “{title}”", { title: work.title })}</span>
      </div>
    );
  }
  return (
    <div className="flex items-baseline gap-2 text-sm leading-6 text-muted-foreground">
      <CheckIcon
        aria-hidden="true"
        className="relative top-0.5 size-4 shrink-0 text-silan-ok-foreground"
      />
      <span className="min-w-0 wrap-anywhere">
        {decision.kind === "silanApproved"
          ? gt("Silan approved “{title}”", { title: work.title })
          : gt("You approved “{title}”", { title: work.title })}
        {decision.kind === "silanApproved" && decision.reason ? ` · ${decision.reason}` : null}
        {decision.kind === "userApproved"
          ? ` · ${formatDayAwareTimestamp(decision.at, timestampFormat)}`
          : null}
        {canUndo ? (
          <span className="ms-2 text-xs">
            <InlineButton tone="muted" disabled={pending} onClick={onUndo}>
              <T context="silan decision">Undo</T>
            </InlineButton>
          </span>
        ) : decision.kind === "silanApproved" && decision.alreadyDone ? (
          <span className="ms-2 text-xs text-muted-foreground">
            <T>Already done</T>
          </span>
        ) : null}
      </span>
    </div>
  );
}
