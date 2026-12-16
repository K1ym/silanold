import type { SilanObjectRef } from "@t3tools/contracts/silan/domain";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { resolveSilanClientTimeZone } from "@t3tools/client-runtime/operations/silan";
import { hasSilanErrorTag, isSilanAccessDenied } from "@t3tools/client-runtime/state/silan";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  SilanCredentialRequestRecord,
  SilanCredentialSummary,
  SilanListCredentialsResult,
} from "@t3tools/contracts/silan/credentials";
import type {
  SilanCodingProviderSetupCard,
  SilanConversation as Conversation,
  SilanConversationId,
  SilanConversationMessage,
  SilanMessageId,
  SilanRunId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { useRouter } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { useContext, useState, type CSSProperties, type UIEvent } from "react";
import { isElectron } from "../../../env";
import { useNowSecond } from "../../../hooks/useNowSecond";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { useClientSettings } from "../../../hooks/useSettings";
import { randomUUID } from "../../../lib/utils";
import { workspaceAreaProps } from "../../../lib/workspaceFocus";
import {
  silanTopicPanelRef,
  type SilanWorkSubtab,
  useRightPanelStore,
} from "../../../rightPanelStore";
import { navigateToSilanCompanion } from "../../shell/silanCompanionNavigation";
import { isInternalGroupSeedMessage } from "../../bots/botState.logic";
import { focusSilanComposer, rememberSilanRouteSelection } from "../../shell/silanShellState";
import { SilanSpaceProposalSlot } from "../../spaces";
import { useSilanSpaces } from "../../spaces/silanSpacesQuery";
import { serverEnvironment } from "../../../state/server";
import { silan, silanDrafts } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Button } from "../../../components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "../../../components/ui/empty";
import { type CodingProviderSetupReadyItem } from "../../../components/silan/CodingProviderSetupCard";
import { resetOnceComposerOverrides } from "../../../components/silan/silanComposerPill.logic";
import { useSilanQueueStore } from "../../../components/silan/silanQueueStore";
import { formatSilanRecoveryFailureMessage } from "../../../components/silan/SilanConversation.logic";
import {
  composerOverrideScopeKey,
  updateComposerOverrideState,
} from "../composer/composerOverridesStore";
import {
  buildConversationTitlesMap,
  buildTimelineRecoverRunDecision,
  collectPriorFileAttachments,
  countTimelineWaitingAndRunning,
  formatProviderReadyNames,
  isCoordinatorContinuationTurn,
  resolveTimelineWavePlacement,
} from "../inlineBlocks/silanTimelineOrchestration.logic";
import {
  useSilanTimelineEntityPauseController,
  useSilanTimelineScrollController,
} from "../inlineBlocks/useSilanTimelineControllers";
import { type SilanCitationEntity } from "../stream/SilanEntityChip";
import { useConversationWorks, WorkEntries, WorkListError } from "../thinking/WorkApproval";
import { emptyRuns, noBusy } from "../state";
import type { SilanOptimisticUserMessage } from "../types";
import {
  SilanOptimisticMessageRow,
  SilanTimelineJumpPill,
  SilanTimelineLoadMore,
  SilanTimelineMessageRow,
} from "./SilanTimelineMessageRow";
import { startsNewDay } from "./citations.logic";
import {
  buildTimelineVirtualItems,
  useSilanTimelineVirtualizer,
} from "./silanTimelineVirtual.logic";
import { SilanCredentialRequestCard } from "../credentials/SilanCredentialRequestCard";
import { partitionConversationCredentialRequests } from "../credentials/silanChatCredentials.logic";

const emptyCredentialRequestsAtom = Atom.make<ReadonlyArray<SilanCredentialRequestRecord>>([]);
const noCredentialListPermissionAtom = Atom.make(false);
const emptyCredentialsResultAtom = Atom.make(AsyncResult.initial<SilanListCredentialsResult>());
const emptyCredentialsList: ReadonlyArray<SilanCredentialSummary> = [];

export function SilanTimeline({
  environmentId,
  explicitEnvironmentId,
  conversationId,
  hostRef,
  detailsCardMode: _detailsCardMode,
  conversation,
  conversations,
  messages,
  focusMessageId,
  focusRunId,
  focusPending = false,
  focusNotFound = false,
  optimisticMessage,
  notes,
  memories,
  understandingSupported: _understandingSupported,
  noteReference,
  onOpenNotes,
  onOpenWorkInPanel,
  onWriteReplyToNote,
  onOpenModelPicker,
  modelConfigured,
  canSave,
  detailFailure,
  detailError,
  retry,
  onConflict,
  onDenied,
  pending,
  more,
  editingMessageId,
  onEditingMessageIdChange,
  workspaceRoot,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly conversationId: SilanConversationId | null;
  readonly hostRef: ReturnType<typeof silanTopicPanelRef>;
  readonly detailsCardMode?: "inline" | "popover" | undefined;
  readonly conversation: Conversation | null;
  readonly conversations: ReadonlyArray<Conversation>;
  readonly messages: ReadonlyArray<SilanConversationMessage>;
  readonly focusMessageId?: SilanMessageId | undefined;
  readonly focusRunId?: SilanRunId | undefined;
  readonly focusPending?: boolean | undefined;
  readonly focusNotFound?: boolean | undefined;
  readonly optimisticMessage?: SilanOptimisticUserMessage | null | undefined;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly memories: ReadonlyArray<SilanMemoryEntry>;
  readonly understandingSupported: boolean;
  readonly noteReference: SilanObjectRef | null;
  readonly onOpenNotes: (pageId?: SilanWorkObjectId, title?: string) => void;
  readonly onOpenWorkInPanel: (work: SilanWork, subtab?: SilanWorkSubtab) => void;
  readonly onWriteReplyToNote?: ((markdown: string) => Promise<boolean>) | undefined;
  readonly onOpenModelPicker?: (() => void) | undefined;
  readonly modelConfigured: boolean;
  readonly canSave: boolean;
  readonly detailFailure: unknown;
  readonly detailError: boolean;
  readonly retry: () => void;
  readonly onConflict: () => void;
  readonly onDenied: () => void;
  readonly pending: boolean;
  readonly more: {
    readonly environmentId: EnvironmentId;
    readonly conversationId: SilanConversationId;
  } | null;
  readonly editingMessageId?: SilanMessageId | null | undefined;
  readonly onEditingMessageIdChange?: ((messageId: SilanMessageId | null) => void) | undefined;
  readonly workspaceRoot?: string | undefined;
}) {
  const gt = useGT();
  const router = useRouter();
  const registry = useContext(RegistryContext);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const visibleOptimisticMessage =
    optimisticMessage && messages.length <= optimisticMessage.baseMessageCount
      ? optimisticMessage
      : null;
  const newest = visibleOptimisticMessage?.commandId ?? messages.at(-1)?.id;
  const canFork = useAtomValue(silan.canFork(environmentId));
  const canAppend = useAtomValue(silan.appendUserMessage.permissionAtom(environmentId));
  const canEditLastMessagePerm = useAtomValue(
    typeof silan.editAndResendLastMessage?.permissionAtom === "function"
      ? silan.editAndResendLastMessage.permissionAtom(environmentId)
      : noCredentialListPermissionAtom,
  );
  const canMutateMemory = useAtomValue(silan.mutateMemoryEntry.permissionAtom(environmentId));
  const { spacesById } = useSilanSpaces(environmentId);
  const botRosterResult = useAtomValue(silan.botRosterAtom(environmentId));
  const bots = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value.bots : [];
  const nowMs = useNowSecond();
  const credentialRequests = useAtomValue(
    conversationId && typeof silan.conversationCredentialRequestsAtom === "function"
      ? silan.conversationCredentialRequestsAtom(environmentId, conversationId)
      : emptyCredentialRequestsAtom,
  );
  const canListCredentials = useAtomValue(
    typeof silan.listCredentials?.permissionAtom === "function"
      ? silan.listCredentials.permissionAtom(environmentId)
      : noCredentialListPermissionAtom,
  );
  const credentialsResult = useAtomValue(
    canListCredentials && typeof silan.credentialsAtom === "function"
      ? silan.credentialsAtom(environmentId)
      : emptyCredentialsResultAtom,
  );
  const credentials = AsyncResult.isSuccess(credentialsResult)
    ? credentialsResult.value.credentials
    : emptyCredentialsList;
  const [dismissedPostSendIds, setDismissedPostSendIds] = useState<ReadonlySet<SilanMessageId>>(
    () => new Set(),
  );

  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const runs = useAtomValue(conversationId ? silan.runs(environmentId)(conversationId) : emptyRuns);
  const runBusy = useAtomValue(
    conversationId ? silan.runBusy(environmentId)(conversationId) : noBusy,
  );
  const appendUserMessage = useAtomCommand(silan.appendUserMessage, { reportFailure: false });
  const [recoveringRunId, setRecoveringRunId] = useState<SilanRunId | null>(null);
  const [recoveryError, setRecoveryError] = useState<{
    readonly runId: SilanRunId;
    readonly message: string;
  } | null>(null);

  const hasFocusMessage =
    focusMessageId !== undefined && messages.some((message) => message.id === focusMessageId);

  const {
    viewport,
    contentRef,
    behind,
    scrolledUp,
    behindNewCount,
    focusKey,
    arrivedFocusKey,
    followEnd,
    clearPendingRestore,
    handleViewportScroll,
    jumpToLatest,
  } = useSilanTimelineScrollController({
    environmentId,
    conversationId,
    messagesCount: messages.length,
    newest,
    newestCredentialRequestId: credentialRequests[0]?.id,
    focusMessageId,
    focusRunId,
    hasFocusMessage,
    focusPending,
    focusNotFound,
    pending,
  });

  const { retainedPausedEntityKeys, getEntityPauseState, handlePauseEntity } =
    useSilanTimelineEntityPauseController({
      environmentId,
      canMutateMemory,
      onDenied,
    });

  const {
    works,
    error: worksError,
    refresh: refreshWorks,
    isExpanded,
    toggleExpanded,
  } = useConversationWorks(environmentId, conversationId, followEnd);

  const visibleMessages = messages.filter(
    (message) => !isInternalGroupSeedMessage(message.content),
  );
  const wavePlacement = resolveTimelineWavePlacement(works, visibleMessages, runs);
  const partitionedCredentialRequests = partitionConversationCredentialRequests(
    credentialRequests,
    runs,
  );
  const botNameById = new Map(bots.map((bot) => [bot.id, bot.name] as const));

  const { waitingOnYouCount, runningUpdatesCount } = countTimelineWaitingAndRunning({
    works,
    credentialRequests,
    nowMs,
    behindNewCount,
  });
  const conversationTitles = buildConversationTitlesMap(conversations, conversation);

  const handleOpenEntity = (entity: SilanCitationEntity) => {
    if (entity.kind === "memory") {
      rememberSilanRouteSelection({
        explicitEnvironmentId,
        resolvedEnvironmentId: environmentId,
        conversationId: conversationId ?? undefined,
      });
      void router.navigate({
        to: "/her",
        search: {
          ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
          focus: `memory:${entity.memoryId}`,
        },
      });
      return;
    }
    if (entity.kind === "note") {
      onOpenNotes(entity.objectId, entity.label || undefined);
      return;
    }
    rememberSilanRouteSelection({
      explicitEnvironmentId,
      resolvedEnvironmentId: environmentId,
      conversationId: conversationId ?? undefined,
    });
    navigateToSilanCompanion(router, { kind: "bot", botId: entity.botId }, explicitEnvironmentId);
  };

  const handleClearNoteReference = () => {
    useRightPanelStore.getState().updateSilanNotesPanel(environmentId, { reference: null });
  };

  const handleRetryFailedWork = (work: SilanWork) => {
    const prompt = gt("Retry “{title}”", { title: work.title });
    silanDrafts.setText(registry, environmentId, conversationId, prompt);
    focusSilanComposer();
  };

  const reportRunMutationFailure = (runId: SilanRunId, rawFailure: unknown) => {
    if (isSilanAccessDenied(rawFailure)) {
      onDenied();
    } else {
      if (hasSilanErrorTag(rawFailure, "SilanRevisionConflictError")) onConflict();
      setRecoveryError({
        runId,
        message: formatSilanRecoveryFailureMessage(rawFailure, gt),
      });
    }
  };

  async function recoverRun(
    runId: SilanRunId,
    action: "continue" | "continueNewTurn" | "resend",
    sourceMessage: SilanConversationMessage,
  ) {
    if (!conversation || !canSave || !canAppend || recoveringRunId !== null) return;
    setRecoveringRunId(runId);
    setRecoveryError(null);
    const scopeKey = composerOverrideScopeKey(environmentId, conversation.id);
    const { effectiveAction, appendInput } = buildTimelineRecoverRunDecision({
      conversationId: conversation.id,
      conversationRevision: conversation.revision,
      runId,
      action,
      sourceMessage,
      runSummary: runs.get(sourceMessage.id),
      scopeKey,
      serverConfig,
      commandIdRaw: randomUUID(),
      surface: isElectron ? "desktop" : "web",
      timeZone: resolveSilanClientTimeZone(),
      continueFallbackText: gt("Continue from where you stopped."),
    });
    const result = await appendUserMessage({ environmentId, input: appendInput });
    setRecoveringRunId(null);
    if (result._tag === "Success") {
      if (effectiveAction !== "continue") {
        updateComposerOverrideState(scopeKey, resetOnceComposerOverrides);
      }
      return;
    }
    reportRunMutationFailure(runId, squashAtomCommandFailure(result));
  }

  async function continueAfterCodingProviderReady(
    runId: SilanRunId,
    card: SilanCodingProviderSetupCard,
    readyProviders: ReadonlyArray<CodingProviderSetupReadyItem>,
  ) {
    if (!conversation || !canSave || !canAppend || recoveringRunId !== null) return;
    setRecoveringRunId(runId);
    setRecoveryError(null);
    const timeZone = resolveSilanClientTimeZone();
    const names = formatProviderReadyNames(card, readyProviders);
    const content = card.requestedBotName
      ? gt("Coding tool is ready ({names}). Please continue creating “{name}”.", {
          names,
          name: card.requestedBotName,
        })
      : gt("Coding tool is ready ({names}). Please continue.", { names });
    const result = await appendUserMessage({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        conversationId: conversation.id,
        expectedRevision: conversation.revision,
        content,
        clientMetadata: {
          surface: isElectron ? "desktop" : "web",
          ...(timeZone === undefined ? {} : { timeZone }),
        },
        runRequest: { materials: [] },
      },
    });
    setRecoveringRunId(null);
    if (result._tag === "Failure") {
      reportRunMutationFailure(runId, squashAtomCommandFailure(result));
    }
  }

  // Inline cards answer through the conversation's normal send path; the stable callback reads
  // the latest revision when a card's undo window ends.
  const sendInlineReply = useStableCallback(async (content: string): Promise<boolean> => {
    if (!conversation || !canSave || !canAppend) return false;
    const timeZone = resolveSilanClientTimeZone();
    const result = await appendUserMessage({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        conversationId: conversation.id,
        expectedRevision: conversation.revision,
        content,
        clientMetadata: {
          surface: isElectron ? "desktop" : "web",
          ...(timeZone === undefined ? {} : { timeZone }),
        },
        runRequest: { materials: [] },
      },
    });
    if (result._tag === "Success") return true;
    const failure = squashAtomCommandFailure(result);
    if (isSilanAccessDenied(failure)) onDenied();
    else if (hasSilanErrorTag(failure, "SilanRevisionConflictError")) onConflict();
    return false;
  });

  const timelineQueueScopeKey = conversationId ? `conv:${environmentId}:${conversationId}` : null;
  const lastLandedContent = useSilanQueueStore((s) =>
    timelineQueueScopeKey ? (s.lastLandedContentByScope[timelineQueueScopeKey] ?? null) : null,
  );
  const virtualItems = buildTimelineVirtualItems({
    messages: visibleMessages,
    getRowEstimate: (message, index) => {
      const run = runs.get(message.id);
      return {
        contentLength: message.content.length,
        attachmentCount: message.attachments?.length ?? 0,
        anchoredWorkCount: wavePlacement.anchoredByMessageId.get(message.id)?.length ?? 0,
        anchoredCredentialRequestCount:
          partitionedCredentialRequests.byMessageId.get(message.id)?.length ?? 0,
        hasReplyRun: run !== undefined,
        replyOutputTokens: run?.usage?.outputTokens,
        activityCount: run?.activity?.length ?? 0,
        startsNewDay: startsNewDay(visibleMessages[index - 1]?.createdAt, message.createdAt),
        isContinuationTurn: isCoordinatorContinuationTurn(message, run),
      };
    },
  });
  const findMessageIndex = (targetId: SilanMessageId | null | undefined) => {
    if (virtualItems.length === 0 || !targetId) return null;
    const idx = visibleMessages.findIndex((m) => m.id === targetId);
    return idx >= 0 ? idx : null;
  };
  const {
    virtualWindow,
    registerRow: registerVirtualRow,
    onViewportScroll,
  } = useSilanTimelineVirtualizer({
    scopeKey: conversationId,
    viewport,
    items: virtualItems,
    scrolledUp,
    focusIndex: findMessageIndex(focusMessageId),
    editingIndex: findMessageIndex(editingMessageId),
  });
  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    handleViewportScroll(event);
    onViewportScroll(event.currentTarget);
  };

  const renderMessageRow = (message: SilanConversationMessage, index: number) => {
    const isLatest = index === visibleMessages.length - 1;
    const availableFileAttachments = collectPriorFileAttachments(visibleMessages, index);
    const isFocusMessage = focusMessageId !== undefined && message.id === focusMessageId;
    const messageRun = runs.get(message.id);
    const messageRunId = messageRun?.id;
    const isArrived = isFocusMessage && focusKey !== null && arrivedFocusKey === focusKey;
    return (
      <SilanTimelineMessageRow
        key={message.id}
        environmentId={environmentId}
        explicitEnvironmentId={explicitEnvironmentId}
        conversationId={conversationId}
        hostRef={hostRef}
        conversations={conversations}
        message={message}
        runActorBot={messageRun?.actorBot}
        runModel={messageRun?.model}
        workspaceRoot={workspaceRoot}
        isContinuationTurn={isCoordinatorContinuationTurn(message, messageRun)}
        continuationReturnedCount={wavePlacement.continuationReturnedCountByMessageId.get(
          message.id,
        )}
        continuationReviewWorks={wavePlacement.continuationReviewWorksByMessageId.get(message.id)}
        suppressVerificationBlocks={wavePlacement.suppressVerificationByMessageId.has(message.id)}
        previousMessageCreatedAt={visibleMessages[index - 1]?.createdAt}
        nextMessageCreatedAt={visibleMessages[index + 1]?.createdAt}
        isLatest={isLatest}
        availableFileAttachments={availableFileAttachments}
        notes={notes}
        memories={memories}
        bots={bots}
        botNameById={botNameById}
        anchoredWorks={wavePlacement.anchoredByMessageId.get(message.id)}
        anchoredCredentialRequests={partitionedCredentialRequests.byMessageId.get(message.id)}
        credentials={credentials}
        conversationTitles={conversationTitles}
        spacesById={spacesById}
        activeNoteReference={noteReference}
        timestampFormat={timestampFormat}
        lastLandedContent={lastLandedContent}
        isDismissedPostSendSecret={dismissedPostSendIds.has(message.id)}
        onDismissPostSendSecret={(messageId) =>
          setDismissedPostSendIds((prev) => new Set(prev).add(messageId))
        }
        isFocusMessage={isFocusMessage}
        focusRunId={focusRunId}
        messageRunId={messageRunId}
        isArrived={isArrived}
        canFork={canFork}
        canMutateMemory={canMutateMemory}
        retainedPausedEntityKeys={retainedPausedEntityKeys}
        getEntityPauseState={getEntityPauseState}
        onOpenNotes={onOpenNotes}
        onOpenWorkInPanel={onOpenWorkInPanel}
        onWriteReplyToNote={onWriteReplyToNote}
        onSendInlineReply={sendInlineReply}
        onOpenEntity={handleOpenEntity}
        onClearNoteReference={handleClearNoteReference}
        onPauseEntity={(entity, action) => void handlePauseEntity(entity, action)}
        busy={runBusy || recoveringRunId !== null}
        modelConfigured={modelConfigured}
        canSubmit={canSave && canAppend}
        recoveryError={
          recoveryError && messageRunId === recoveryError.runId ? recoveryError.message : null
        }
        onRecover={(runId, action, sourceMessage) => void recoverRun(runId, action, sourceMessage)}
        onContinueAfterProviderReady={(runId, card, readyProviders) =>
          void continueAfterCodingProviderReady(runId, card, readyProviders)
        }
        onOpenModelPicker={onOpenModelPicker}
        conversationRevision={conversation?.revision}
        canEditLastMessage={Boolean(
          canSave && canEditLastMessagePerm && conversation?.lifecycle === "active",
        )}
        isEditing={editingMessageId === message.id && isLatest && !runBusy}
        onStartEdit={() => onEditingMessageIdChange?.(message.id)}
        onCancelEdit={() => onEditingMessageIdChange?.(null)}
        onConflict={onConflict}
        onDenied={onDenied}
        followEnd={followEnd}
        refreshWorks={refreshWorks}
        isWorkExpanded={isExpanded}
        onToggleWorkExpanded={toggleExpanded}
        onRetryFailedWork={handleRetryFailedWork}
      />
    );
  };

  return (
    <div
      {...workspaceAreaProps("conversation", 1, gt("Conversation"))}
      className="relative flex min-h-0 flex-1 flex-col"
    >
      <div
        tabIndex={-1}
        data-workspace-focus-default=""
        data-silan-conversation-environment={environmentId}
        data-silan-conversation-viewport={conversationId ?? ""}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-gutter-both scroll-pt-6 outline-none sm:scroll-pt-8"
        ref={viewport}
        onWheel={clearPendingRestore}
        onTouchMove={clearPendingRestore}
        onScroll={handleScroll}
      >
        <div
          ref={contentRef}
          style={
            {
              paddingInlineStart:
                "calc(var(--silan-stage-px, 1rem) + var(--chat-lane-inset-start, 0px))",
              paddingInlineEnd:
                "calc(var(--silan-stage-px, 1rem) + var(--chat-lane-inset-end, 0px))",
            } as CSSProperties
          }
          className="min-h-full pt-6 pb-6 sm:pt-8 sm:pb-8"
        >
          <div className="mx-auto flex min-h-full w-full max-w-(--silan-stage-max-w) flex-col gap-6">
            {more ? (
              <SilanTimelineLoadMore
                command="messages"
                target={{ environmentId: more.environmentId, input: more.conversationId }}
                onDenied={onDenied}
              />
            ) : null}
            {detailError ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>
                    {hasSilanErrorTag(detailFailure, "SilanConversationNotFoundError")
                      ? gt("This conversation could not be found.")
                      : gt("Could not load this conversation.")}
                  </EmptyTitle>
                  <Button size="sm" variant="outline" onClick={retry}>
                    <T>Try again</T>
                  </Button>
                </EmptyHeader>
              </Empty>
            ) : pending ? (
              <p className="text-sm text-muted-foreground" role="status">
                <T>Loading conversation…</T>
              </p>
            ) : null}
            {virtualWindow?.isVirtualized
              ? virtualWindow.segments.map((segment) =>
                  segment.kind === "spacer" ? (
                    <div
                      key={segment.key}
                      aria-hidden="true"
                      data-silan-virtual-spacer=""
                      style={{ height: segment.heightPx }}
                      className="shrink-0"
                    />
                  ) : (
                    visibleMessages.slice(segment.start, segment.end + 1).map((message, offset) => {
                      const index = segment.start + offset;
                      return (
                        <div key={message.id} ref={(node) => registerVirtualRow(message.id, node)}>
                          {renderMessageRow(message, index)}
                        </div>
                      );
                    })
                  ),
                )
              : visibleMessages.map((message, index) => renderMessageRow(message, index))}
            {visibleOptimisticMessage ? (
              <SilanOptimisticMessageRow
                key={`optimistic:${visibleOptimisticMessage.commandId}`}
                environmentId={environmentId}
                optimisticMessage={visibleOptimisticMessage}
                lastLandedContent={lastLandedContent}
                credentials={credentials}
                spacesById={spacesById}
              />
            ) : null}
            {conversationId ? (
              <>
                {partitionedCredentialRequests.trailing.map((request) => (
                  <SilanCredentialRequestCard
                    key={request.id}
                    environmentId={environmentId}
                    request={request}
                    credentials={credentials}
                    spacesById={spacesById}
                    botName={
                      request.origin?.kind === "botThread" && request.origin.botId
                        ? botNameById.get(request.origin.botId)
                        : undefined
                    }
                  />
                ))}
                <WorkEntries
                  environmentId={environmentId}
                  explicitEnvironmentId={explicitEnvironmentId}
                  works={wavePlacement.trailing}
                  refresh={refreshWorks}
                  isExpanded={isExpanded}
                  onToggleExpanded={toggleExpanded}
                  onRetryFailedWork={handleRetryFailedWork}
                  onOpenWorkInPanel={onOpenWorkInPanel}
                />
                {worksError ? <WorkListError onRetry={refreshWorks} /> : null}
                <SilanSpaceProposalSlot
                  environmentId={environmentId}
                  explicitEnvironmentId={explicitEnvironmentId}
                  conversationId={conversationId}
                  conversationSpaceId={conversation?.spaceId ?? null}
                  conversationTitle={conversation?.title ?? null}
                  notes={notes}
                />
              </>
            ) : null}
          </div>
        </div>
      </div>
      {behind || (scrolledUp && (waitingOnYouCount > 0 || runningUpdatesCount > 0)) ? (
        <SilanTimelineJumpPill
          waitingOnYouCount={waitingOnYouCount}
          runningUpdatesCount={runningUpdatesCount}
          onJumpToLatest={jumpToLatest}
        />
      ) : null}
    </div>
  );
}
