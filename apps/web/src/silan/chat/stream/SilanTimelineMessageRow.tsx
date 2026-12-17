import type { ChatFileAttachment, EnvironmentId } from "@t3tools/contracts";
import type { SilanBotId, SilanBotRosterEntry } from "@t3tools/contracts/silan/bots";
import type {
  SilanCredentialRequestRecord,
  SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import type {
  SilanActorBot,
  SilanCodingProviderSetupCard,
  SilanConversation as Conversation,
  SilanConversationId,
  SilanConversationMessage,
  SilanMessageId,
  SilanObjectRef,
  SilanRevision,
  SilanRunId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanSpace } from "@t3tools/contracts/silan/spaces";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { isSilanAccessDenied } from "@t3tools/client-runtime/state/silan";
import { detectHighConfidenceSecrets } from "@t3tools/shared/secretDetector";
import { T, useGT } from "gt-react";
import { ArrowDownIcon, GitForkIcon, PencilIcon } from "lucide-react";
import { useState } from "react";
import type { TimestampFormat } from "@t3tools/contracts/settings";

import type { silanTopicPanelRef, SilanWorkSubtab } from "../../../rightPanelStore";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import { formatDayAwareTimestamp } from "../../../timestampFormat";
import { Button } from "../../../components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../../components/ui/tooltip";
import { ProviderInstanceIcon } from "../../../components/chat/ProviderInstanceIcon";
import { ModelVendorIcon } from "../../../components/silan/ModelVendorIcon";
import type { CodingProviderSetupReadyItem } from "../../../components/silan/CodingProviderSetupCard";
import { SilanMessageAttachments } from "../../../components/silan/SilanComposerPillControls";
import { SilanContinuationDivider } from "../inlineBlocks/SilanContinuationDivider";
import type { SilanCitationEntity, SilanEntityPauseState } from "./SilanEntityChip";
import { WorkEntries } from "../thinking/WorkApproval";
import {
  formatWorkRunnerName,
  resolveWorkProviderDriverKind,
} from "../thinking/WorkApproval.logic";
import type { SilanOptimisticUserMessage } from "../types";
import { startsNewDay } from "./citations.logic";
import { CopyMessageButton } from "./CopyMessageButton";
import { ForkMessage } from "./ForkMessage";
import { SilanArtifactCards } from "./SilanArtifactCard";
import { SilanEditLastMessageForm } from "./SilanEditLastMessage";
import { SilanBotAvatar } from "../../bots/SilanBotAvatar";
import { SilanResponse } from "./SilanResponse";
import { SilanUserBubble } from "./SilanUserBubble";
import { SilanUserMessageText } from "../credentials/SilanCredentialRefChip";
import { SilanCredentialRequestCard } from "../credentials/SilanCredentialRequestCard";
import { SilanPostSendSecretNotice } from "../credentials/SilanPostSendSecretNotice";

export interface SilanTimelineMessageRowProps {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly conversationId: SilanConversationId | null;
  readonly hostRef: ReturnType<typeof silanTopicPanelRef>;
  readonly conversations: ReadonlyArray<Conversation>;
  readonly message: SilanConversationMessage;
  readonly runActorBot?: SilanActorBot | undefined;
  readonly runModel?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly isContinuationTurn?: boolean | undefined;
  readonly continuationReturnedCount?: number | undefined;
  readonly continuationReviewWorks?: ReadonlyArray<SilanWork> | undefined;
  readonly suppressVerificationBlocks?: boolean | undefined;
  readonly previousMessageCreatedAt?: string | undefined;
  readonly nextMessageCreatedAt?: string | undefined;
  readonly isLatest: boolean;
  readonly availableFileAttachments: ReadonlyArray<ChatFileAttachment>;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly memories: ReadonlyArray<SilanMemoryEntry>;
  readonly bots: ReadonlyArray<SilanBotRosterEntry>;
  readonly botNameById: ReadonlyMap<SilanBotId, string>;
  readonly anchoredWorks?: ReadonlyArray<SilanWork> | undefined;
  readonly anchoredCredentialRequests?: ReadonlyArray<SilanCredentialRequestRecord> | undefined;
  readonly credentials: ReadonlyArray<SilanCredentialSummary>;
  readonly conversationTitles: ReadonlyMap<SilanConversationId, string>;
  readonly spacesById: ReadonlyMap<SilanSpaceId, SilanSpace>;
  readonly activeNoteReference: SilanObjectRef | null;
  readonly timestampFormat: TimestampFormat;
  readonly lastLandedContent: string | null;
  readonly isDismissedPostSendSecret: boolean;
  readonly onDismissPostSendSecret: (messageId: SilanMessageId) => void;
  readonly isFocusMessage: boolean;
  readonly focusRunId?: SilanRunId | undefined;
  readonly messageRunId?: SilanRunId | undefined;
  readonly isArrived: boolean;
  readonly canFork: boolean;
  readonly canMutateMemory: boolean;
  readonly retainedPausedEntityKeys?: ReadonlySet<string> | undefined;
  readonly getEntityPauseState: (entity: SilanCitationEntity) => SilanEntityPauseState | undefined;
  readonly onOpenNotes: (pageId?: SilanWorkObjectId, title?: string) => void;
  readonly onOpenWorkInPanel: (work: SilanWork, subtab?: SilanWorkSubtab) => void;
  readonly onWriteReplyToNote?: ((markdown: string) => Promise<boolean>) | undefined;
  readonly onSendInlineReply?: ((text: string) => Promise<boolean>) | undefined;
  readonly onOpenEntity: (entity: SilanCitationEntity) => void;
  readonly onClearNoteReference: () => void;
  readonly onPauseEntity: (entity: SilanCitationEntity, action: "pause" | "resume") => void;
  readonly busy: boolean;
  readonly modelConfigured: boolean;
  readonly canSubmit: boolean;
  readonly recoveryError: string | null;
  readonly onRecover: (
    runId: SilanRunId,
    action: "continue" | "continueNewTurn" | "resend",
    sourceMessage: SilanConversationMessage,
  ) => void;
  readonly onContinueAfterProviderReady: (
    runId: SilanRunId,
    card: SilanCodingProviderSetupCard,
    readyProviders: ReadonlyArray<CodingProviderSetupReadyItem>,
  ) => void;
  readonly onOpenModelPicker?: (() => void) | undefined;
  readonly followEnd: (countAsUpdate?: boolean) => void;
  readonly refreshWorks: () => void;
  readonly isWorkExpanded: (workId: SilanWork["id"]) => boolean;
  readonly onToggleWorkExpanded: (workId: SilanWork["id"]) => void;
  readonly onRetryFailedWork: (work: SilanWork) => void;
  readonly conversationRevision?: SilanRevision | undefined;
  readonly canEditLastMessage?: boolean | undefined;
  readonly isEditing?: boolean | undefined;
  readonly onStartEdit?: (() => void) | undefined;
  readonly onCancelEdit?: (() => void) | undefined;
  readonly onConflict?: (() => void) | undefined;
  readonly onDenied?: (() => void) | undefined;
}

export function SilanTimelineMessageRow({
  environmentId,
  explicitEnvironmentId,
  conversationId,
  hostRef,
  conversations,
  message,
  runActorBot,
  runModel,
  workspaceRoot,
  isContinuationTurn = false,
  continuationReturnedCount,
  continuationReviewWorks,
  suppressVerificationBlocks = false,
  previousMessageCreatedAt,
  nextMessageCreatedAt,
  isLatest,
  availableFileAttachments,
  notes,
  memories,
  bots,
  botNameById,
  anchoredWorks,
  anchoredCredentialRequests,
  credentials,
  conversationTitles,
  spacesById,
  activeNoteReference,
  timestampFormat,
  lastLandedContent,
  isDismissedPostSendSecret,
  onDismissPostSendSecret,
  isFocusMessage,
  focusRunId,
  messageRunId,
  isArrived,
  canFork,
  canMutateMemory,
  retainedPausedEntityKeys,
  getEntityPauseState,
  onOpenNotes,
  onOpenWorkInPanel,
  onWriteReplyToNote,
  onSendInlineReply,
  onOpenEntity,
  onClearNoteReference,
  onPauseEntity,
  busy,
  modelConfigured,
  canSubmit,
  recoveryError,
  onRecover,
  onContinueAfterProviderReady,
  onOpenModelPicker,
  followEnd,
  refreshWorks,
  isWorkExpanded,
  onToggleWorkExpanded,
  onRetryFailedWork,
  conversationRevision,
  canEditLastMessage,
  isEditing,
  onStartEdit,
  onCancelEdit,
  onConflict,
  onDenied,
}: SilanTimelineMessageRowProps) {
  const gt = useGT();
  const continuationTurn = isContinuationTurn || message.origin === "coordinator_continuation";
  const detectedPostSendSecrets =
    !continuationTurn && message.content.trim().length > 0 && !isDismissedPostSendSecret
      ? detectHighConfidenceSecrets(message.content)
      : [];
  const anchorOnReply =
    isFocusMessage &&
    (continuationTurn ||
      (focusRunId !== undefined && conversationId !== null && messageRunId !== undefined));
  const anchorOnUser = isFocusMessage && !anchorOnReply && !continuationTurn;
  const forkAnchorCaption = (
    <div className="silan-fork-anchor-caption-wrap" aria-hidden={!isArrived}>
      <div>
        <div className="silan-fork-anchor-caption">
          <GitForkIcon aria-hidden="true" strokeWidth={1.5} className="size-3 shrink-0" />
          <span>{gt("Forked here", { $context: "silan fork anchor arrival caption" })}</span>
        </div>
      </div>
    </div>
  );
  const canShowEditButton = Boolean(
    !continuationTurn &&
    isLatest &&
    !busy &&
    canEditLastMessage &&
    conversationId &&
    conversationRevision !== undefined &&
    message.lifecycle === "active" &&
    onStartEdit,
  );
  const userArticle = continuationTurn ? (
    <SilanContinuationDivider returnedCount={continuationReturnedCount} />
  ) : isEditing && conversationId && conversationRevision !== undefined && onCancelEdit ? (
    <article className="flex items-start justify-end" aria-label={gt("Edit last message")}>
      <SilanEditLastMessageForm
        environmentId={environmentId}
        conversationId={conversationId}
        expectedRevision={conversationRevision}
        message={message}
        onCancel={onCancelEdit}
        onSuccess={onCancelEdit}
        onConflict={onConflict}
        onDenied={onDenied}
      />
    </article>
  ) : (
    <article
      className="group/timeline-row flex items-center justify-end gap-2"
      aria-label={gt("You")}
    >
      {message.content.trim().length > 0 ||
      canShowEditButton ||
      (conversationId && canFork && message.lifecycle === "active") ? (
        <span className="inline-flex items-center gap-0.5 opacity-0 transition-opacity duration-(--silan-dur-press,120ms) ease-out motion-reduce:transition-none group-hover/timeline-row:opacity-100 group-focus-within/timeline-row:opacity-100">
          {canShowEditButton ? (
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              data-testid="silan-edit-last-message-btn"
              aria-label={gt("Edit message", { $context: "silan user message action" })}
              onClick={onStartEdit}
            >
              <PencilIcon aria-hidden="true" strokeWidth={1.5} className="size-3.5" />
            </Button>
          ) : null}
          {message.content.trim().length > 0 ? <CopyMessageButton text={message.content} /> : null}
          {conversationId && canFork && message.lifecycle === "active" ? (
            <ForkMessage
              environmentId={environmentId}
              explicitEnvironmentId={explicitEnvironmentId}
              message={message}
            />
          ) : null}
        </span>
      ) : null}
      <div data-silan-user-column="" className="flex flex-col items-end gap-1.5">
        {message.attachments && message.attachments.length > 0 ? (
          <SilanMessageAttachments
            environmentId={environmentId}
            attachments={message.attachments}
          />
        ) : null}
        {message.content.trim().length > 0 ? (
          <SilanUserBubble
            data-silan-cloud-landed={
              isLatest && lastLandedContent === message.content ? "true" : undefined
            }
          >
            <SilanUserMessageText
              text={message.content}
              credentials={credentials}
              spacesById={spacesById}
            />
          </SilanUserBubble>
        ) : null}
        {detectedPostSendSecrets.length > 0 ? (
          <SilanPostSendSecretNotice
            matches={detectedPostSendSecrets}
            target={
              conversationId
                ? {
                    environmentId,
                    conversationId,
                    messageId: message.id,
                    spaceId:
                      conversations.find((item) => item.id === conversationId)?.spaceId ?? null,
                  }
                : undefined
            }
            onDismiss={() => onDismissPostSendSecret(message.id)}
          />
        ) : null}
      </div>
    </article>
  );
  const actorBotRosterEntry = runActorBot
    ? bots.find((candidate) => candidate.id === runActorBot.botId)
    : undefined;
  const actorCodingRunner =
    actorBotRosterEntry?.defaultRunner.kind === "codingCli"
      ? actorBotRosterEntry.defaultRunner
      : undefined;
  const actorDriverKind = actorCodingRunner
    ? resolveWorkProviderDriverKind(actorCodingRunner.instanceId)
    : null;
  const actorRunnerName = actorCodingRunner
    ? formatWorkRunnerName(actorCodingRunner.instanceId)
    : null;
  const actorVendorModelId =
    runModel ??
    actorCodingRunner?.model ??
    (actorBotRosterEntry?.defaultRunner.kind === "silanModel"
      ? actorBotRosterEntry.defaultRunner.model
      : undefined);
  const responseNode = conversationId ? (
    <div className="flex flex-col gap-1.5">
      {runActorBot ? (
        <div
          data-testid="silan-reply-actor-bot"
          className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
        >
          <SilanBotAvatar seed={actorBotRosterEntry?.avatar.seed ?? runActorBot.botId} size={18} />
          <span className="truncate text-foreground">{runActorBot.name}</span>
          {actorDriverKind && actorRunnerName ? (
            <ProviderInstanceIcon
              driverKind={actorDriverKind}
              displayName={actorRunnerName}
              badgeContent="none"
              size="compact"
              iconClassName="size-3"
            />
          ) : actorVendorModelId ? (
            <ModelVendorIcon modelId={actorVendorModelId} className="size-3" />
          ) : null}
        </div>
      ) : null}
      <SilanResponse
        environmentId={environmentId}
        explicitEnvironmentId={explicitEnvironmentId}
        conversationId={conversationId}
        hostRef={hostRef}
        workspaceRoot={workspaceRoot}
        conversations={conversations}
        message={message}
        notes={notes}
        memories={memories}
        bots={bots}
        anchoredWorks={anchoredWorks}
        credentials={credentials}
        conversationTitles={conversationTitles}
        spacesById={spacesById}
        fileAttachments={availableFileAttachments}
        activeNoteReference={activeNoteReference}
        canPauseMemory={canMutateMemory}
        retainedPausedEntityKeys={retainedPausedEntityKeys}
        getEntityPauseState={getEntityPauseState}
        onOpenNotes={onOpenNotes}
        onOpenWorkInPanel={onOpenWorkInPanel}
        onWriteReplyToNote={onWriteReplyToNote}
        onOpenEntity={onOpenEntity}
        onClearNoteReference={onClearNoteReference}
        onPauseEntity={onPauseEntity}
        isLatest={isLatest}
        nextMessageCreatedAt={nextMessageCreatedAt}
        busy={busy}
        modelConfigured={modelConfigured}
        canSubmit={canSubmit}
        recoveryError={recoveryError}
        onRecover={(runId, action) => onRecover(runId, action, message)}
        onContinueAfterProviderReady={onContinueAfterProviderReady}
        onOpenModelPicker={onOpenModelPicker}
        followEnd={followEnd}
        canFork={canFork}
        onSendInlineReply={onSendInlineReply}
      />
    </div>
  ) : null;

  return (
    <div
      data-silan-message-id={message.id}
      data-silan-continuation-turn={continuationTurn ? "true" : undefined}
      className="flex flex-col gap-6"
    >
      {startsNewDay(previousMessageCreatedAt, message.createdAt) ? (
        <p className="text-center text-xs text-muted-foreground">
          {formatDayAwareTimestamp(message.createdAt, timestampFormat)}
        </p>
      ) : null}
      {anchorOnUser ? (
        <div
          className="silan-fork-anchor-target"
          data-silan-fork-anchor="true"
          data-arrived={isArrived ? "true" : "false"}
        >
          {forkAnchorCaption}
          {userArticle}
        </div>
      ) : (
        userArticle
      )}
      {anchorOnReply && responseNode ? (
        <div
          className="silan-fork-anchor-target"
          data-silan-fork-anchor="true"
          data-silan-run-id={messageRunId}
          data-arrived={isArrived ? "true" : "false"}
        >
          {forkAnchorCaption}
          {responseNode}
        </div>
      ) : (
        responseNode
      )}
      {continuationReviewWorks && continuationReviewWorks.length > 0 ? (
        <SilanArtifactCards
          works={continuationReviewWorks}
          onOpenWorkInPanel={(work) => onOpenWorkInPanel(work, "diff")}
        />
      ) : null}
      {anchoredCredentialRequests?.map((request) => (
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
      {anchoredWorks ? (
        <WorkEntries
          environmentId={environmentId}
          explicitEnvironmentId={explicitEnvironmentId}
          works={anchoredWorks}
          refresh={refreshWorks}
          isExpanded={isWorkExpanded}
          onToggleExpanded={onToggleWorkExpanded}
          onRetryFailedWork={onRetryFailedWork}
          onOpenWorkInPanel={onOpenWorkInPanel}
          suppressVerificationBlocks={suppressVerificationBlocks}
        />
      ) : null}
    </div>
  );
}

export function SilanOptimisticMessageRow({
  environmentId,
  optimisticMessage,
  lastLandedContent,
  credentials,
  spacesById,
}: {
  readonly environmentId: EnvironmentId;
  readonly optimisticMessage: SilanOptimisticUserMessage;
  readonly lastLandedContent: string | null;
  readonly credentials: ReadonlyArray<SilanCredentialSummary>;
  readonly spacesById: ReadonlyMap<SilanSpaceId, SilanSpace>;
}) {
  const gt = useGT();
  return (
    <div data-silan-optimistic-message="" className="flex flex-col gap-6">
      <article
        className="group/timeline-row flex items-center justify-end gap-2"
        aria-label={gt("You")}
      >
        <div data-silan-user-column="" className="flex flex-col items-end gap-1.5">
          {optimisticMessage.attachments && optimisticMessage.attachments.length > 0 ? (
            <SilanMessageAttachments
              environmentId={environmentId}
              attachments={optimisticMessage.attachments}
            />
          ) : null}
          {optimisticMessage.content.trim().length > 0 ? (
            <SilanUserBubble
              data-silan-cloud-landed={
                lastLandedContent === optimisticMessage.content ? "true" : undefined
              }
            >
              <SilanUserMessageText
                text={optimisticMessage.content}
                credentials={credentials}
                spacesById={spacesById}
              />
            </SilanUserBubble>
          ) : null}
        </div>
      </article>
    </div>
  );
}

export function SilanTimelineLoadMore(
  props:
    | {
        readonly onDenied: () => void;
        readonly command: "conversations";
        readonly target: { readonly environmentId: EnvironmentId; readonly input: undefined };
      }
    | {
        readonly onDenied: () => void;
        readonly command: "messages";
        readonly target: {
          readonly environmentId: EnvironmentId;
          readonly input: SilanConversationId;
        };
      },
) {
  const loadConversations = useAtomCommand(silan.loadMoreConversations);
  const loadMessages = useAtomCommand(silan.loadMoreMessages);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div className="flex flex-col items-center gap-2">
      {failed ? (
        <p role="status" className="text-sm text-muted-foreground">
          <T>Could not load more.</T>
        </p>
      ) : null}
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={async () => {
          setPending(true);
          const result = await (props.command === "conversations"
            ? loadConversations(props.target)
            : loadMessages(props.target));
          if (result._tag === "Failure" && isSilanAccessDenied(squashAtomCommandFailure(result))) {
            props.onDenied();
          } else {
            setFailed(result._tag === "Failure");
          }
          setPending(false);
        }}
      >
        {props.command === "conversations" ? <T>More conversations</T> : <T>Older messages</T>}
      </Button>
    </div>
  );
}

export function SilanTimelineJumpPill({
  waitingOnYouCount,
  runningUpdatesCount,
  onJumpToLatest,
}: {
  readonly waitingOnYouCount: number;
  readonly runningUpdatesCount: number;
  readonly onJumpToLatest: () => void;
}) {
  const gt = useGT();
  const explanation = [
    waitingOnYouCount > 0
      ? gt("Waiting on you: approvals, sign-ins, or reviews in this topic that need your answer.")
      : null,
    runningUpdatesCount > 0
      ? gt(
          "New updates: tasks still running in this topic, plus messages that arrived below where you are reading.",
        )
      : null,
  ]
    .filter((line): line is string => line !== null)
    .join(" ");
  const button = (
    <Button
      size="sm"
      variant="outline"
      onClick={onJumpToLatest}
      data-silan-jump-pill=""
      aria-description={explanation || undefined}
    >
      <ArrowDownIcon />
      {waitingOnYouCount > 0 && runningUpdatesCount > 0 ? (
        <span>
          {gt("{waiting} waiting on you · {updates} new updates", {
            waiting: waitingOnYouCount,
            updates: runningUpdatesCount,
          })}
        </span>
      ) : waitingOnYouCount > 0 ? (
        <span>
          {gt("{count, plural, one {# waiting on you} other {# waiting on you}}", {
            count: waitingOnYouCount,
          })}
        </span>
      ) : runningUpdatesCount > 0 ? (
        <span>
          {gt("{count, plural, one {# new update} other {# new updates}}", {
            count: runningUpdatesCount,
          })}
        </span>
      ) : (
        <T>Jump to latest</T>
      )}
    </Button>
  );
  return (
    <div className="chat-scroll-to-bottom pointer-events-none absolute bottom-2 flex justify-center">
      <span className="pointer-events-auto">
        {explanation ? (
          <Tooltip>
            <TooltipTrigger render={button} />
            <TooltipPopup side="top">
              {explanation} {gt("Click to jump to the latest.")}
            </TooltipPopup>
          </Tooltip>
        ) : (
          button
        )}
      </span>
    </div>
  );
}
