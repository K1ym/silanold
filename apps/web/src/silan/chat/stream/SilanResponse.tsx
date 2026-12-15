import type { SilanObjectRef } from "@t3tools/contracts/silan/domain";
import { type ChatFileAttachment, type EnvironmentId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { silanSteeringStatus } from "@t3tools/client-runtime/state/silan";
import type { SilanBotId } from "@t3tools/contracts/silan/bots";
import type { SilanCredentialSummary } from "@t3tools/contracts/silan/credentials";
import {
  type SilanCodingProviderSetupCard,
  type SilanConversation as Conversation,
  type SilanConversationId,
  type SilanConversationMessage,
  type SilanRunId,
  type SilanSpaceId,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import { type SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, PauseIcon, RotateCcwIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { silanTopicPanelRef, type SilanWorkSubtab } from "../../../rightPanelStore";
import { silanHomeSearch } from "../../shell/silanSearch";
import { rememberSilanRouteSelection } from "../../shell/silanShellState";
import { InChatBotDraftCard } from "../../bots/InChatBotDraftCard";
import { serverEnvironment } from "../../../state/server";
import { silan } from "../../../state/silan";
import ChatMarkdown from "../../../components/ChatMarkdown";
import { Button, InlineButton } from "../../../components/ui/button";
import {
  CodingProviderSetupCard,
  extractCodingProviderSetupCard,
  type CodingProviderSetupReadyItem,
} from "../../../components/silan/CodingProviderSetupCard";
import { ModelVendorIcon } from "../../../components/silan/ModelVendorIcon";
import { formatSilanComposerModelLabel } from "../../../components/silan/silanComposerPill.logic";
import {
  describeSilanRunFailure,
  filterSilanTraceCoveredCitations,
  groupSilanTurnCitations,
  runWriteReplyToNote,
  type SilanCitationActionKind,
  type SilanRunFailureAction,
  type SilanRunFailureDescription,
  type WriteReplyToNoteState,
} from "../../../components/silan/SilanConversation.logic";
import {
  SilanEntityChip,
  type SilanCitationEntity,
  type SilanEntityPauseState,
} from "../stream/SilanEntityChip";
import { SilanTurnTrace } from "../thinking/SilanTurnTrace";
import { useSilanStreamBuffer } from "../stream/useSilanStreamBuffer";
import { SilanRecoveryCard } from "../thinking/WorkApproval";
import { SILAN_CREDENTIAL_REMARK_PLUGINS } from "../credentials/remarkCredentialReferences";
import { SilanCredentialRefChip } from "../credentials/SilanCredentialRefChip";
import { emptyActiveTools, emptyLiveReasoning, emptyRunText } from "../state";
import {
  CITATION_GROUP_COLLAPSE_LIMIT,
  partitionCitationGroupEntities,
  resolveTurnCitations,
} from "./citations.logic";
import { CopyMessageButton } from "./CopyMessageButton";
import { ForkMessage } from "./ForkMessage";
import { buildInterleavedReplySegments } from "./interleavedSegments.logic";
import { resolveSilanFailureActionTarget } from "./runRecovery.logic";

export function SilanResponse({
  environmentId,
  explicitEnvironmentId,
  conversationId,
  hostRef,
  workspaceRoot,
  conversations,
  message,
  notes,
  memories,
  bots,
  anchoredWorks,
  credentials,
  conversationTitles,
  spacesById,
  fileAttachments,
  activeNoteReference,
  canPauseMemory,
  retainedPausedEntityKeys,
  getEntityPauseState,
  onOpenNotes,
  onOpenWorkInPanel,
  onWriteReplyToNote,
  onOpenEntity,
  onClearNoteReference,
  onPauseEntity,
  isLatest,
  nextMessageCreatedAt,
  busy,
  modelConfigured,
  canSubmit,
  recoveryError,
  onRecover,
  onContinueAfterProviderReady,
  onOpenModelPicker,
  followEnd,
  canFork,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly conversationId: SilanConversationId;
  readonly hostRef: ReturnType<typeof silanTopicPanelRef>;
  readonly workspaceRoot?: string | undefined;
  readonly conversations: ReadonlyArray<Conversation>;
  readonly canFork: boolean;
  readonly message: SilanConversationMessage;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly memories: ReadonlyArray<SilanMemoryEntry>;
  readonly bots: ReadonlyArray<import("@t3tools/contracts/silan/bots").SilanBotRosterEntry>;
  readonly anchoredWorks?: ReadonlyArray<SilanWork> | undefined;
  readonly credentials?: ReadonlyArray<SilanCredentialSummary> | undefined;
  readonly conversationTitles: ReadonlyMap<SilanConversationId, string>;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
  readonly fileAttachments?: ReadonlyArray<ChatFileAttachment> | undefined;
  readonly activeNoteReference: SilanObjectRef | null;
  readonly canPauseMemory: boolean;
  readonly retainedPausedEntityKeys?: ReadonlySet<string> | undefined;
  readonly getEntityPauseState?:
    | ((entity: SilanCitationEntity) => SilanEntityPauseState | undefined)
    | undefined;
  readonly onOpenNotes: (pageId?: SilanWorkObjectId, title?: string) => void;
  readonly onOpenWorkInPanel: (work: SilanWork, subtab?: SilanWorkSubtab) => void;
  readonly onWriteReplyToNote?: ((markdown: string) => Promise<boolean>) | undefined;
  readonly onOpenEntity: (entity: SilanCitationEntity) => void;
  readonly onClearNoteReference: (entity: Extract<SilanCitationEntity, { kind: "note" }>) => void;
  readonly onPauseEntity: (entity: SilanCitationEntity, action: "pause" | "resume") => void;
  readonly isLatest: boolean;
  readonly nextMessageCreatedAt?: string | undefined;
  readonly busy: boolean;
  readonly modelConfigured: boolean;
  readonly canSubmit: boolean;
  readonly recoveryError?: string | null | undefined;
  readonly onRecover: (
    runId: SilanRunId,
    action: "continue" | "continueNewTurn" | "resend",
  ) => void;
  readonly onContinueAfterProviderReady: (
    runId: SilanRunId,
    card: SilanCodingProviderSetupCard,
    readyProviders: ReadonlyArray<CodingProviderSetupReadyItem>,
  ) => void;
  readonly onOpenModelPicker?: (() => void) | undefined;
  readonly followEnd: (countAsUpdate?: boolean) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const savedDefaultModel = serverConfig?.settings.silanModel?.model.trim() ?? "";
  const run = useAtomValue(silan.runSummary(environmentId)(conversationId)(message.id));
  const text = useAtomValue(
    run ? silan.runText(environmentId)(conversationId)(run.id) : emptyRunText,
  );
  const liveReasoning = useAtomValue(
    run ? silan.runLiveReasoning(environmentId)(conversationId)(run.id) : emptyLiveReasoning,
  );
  const activeTools = useAtomValue(
    run ? silan.runActiveTools(environmentId)(conversationId)(run.id) : emptyActiveTools,
  );
  const liveTools =
    activeTools.length > 0
      ? activeTools.map((item) => ({
          id: item.toolCallId,
          tool: item.tool,
          ...(item.target === undefined ? {} : { targetLabel: item.target }),
          ...(item.textOffset === undefined ? {} : { textOffset: item.textOffset }),
          status: "running" as const,
        }))
      : undefined;
  const runActive = run?.status === "running";
  const { displayedText, isDraining } = useSilanStreamBuffer(text, runActive);
  const liveReasoningText = liveReasoning?.text ?? "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows expanded thinking output while pinned at bottom without incrementing behind counters
  useLayoutEffect(() => {
    if (!liveReasoningText) return;
    followEnd(false);
  }, [followEnd, liveReasoningText]);
  const prevDisplayedRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows a streamed reply while at bottom and only counts live streaming tokens as behind updates
  useLayoutEffect(() => {
    const prev = prevDisplayedRef.current;
    prevDisplayedRef.current = displayedText;
    if (prev === null || prev === displayedText) {
      followEnd(false);
      return;
    }
    followEnd((busy || isDraining) && isLatest);
  }, [busy, displayedText, followEnd, isDraining, isLatest]);
  const steering = silanSteeringStatus(message, run);
  if (steering === "pending") {
    return (
      <p className="text-end text-xs text-muted-foreground" role="status">
        <T>Silan will read this next.</T>
      </p>
    );
  }
  if (steering === "consumed") return null;
  if (!run) return null;
  const failure = describeSilanRunFailure(run, {
    isLatest,
    busy,
    modelConfigured,
    canSubmit,
  });
  const providerSetupCard = extractCodingProviderSetupCard(run.activity);
  const citations = resolveTurnCitations({
    message,
    run,
    replyText: text,
    notes,
    memories,
    bots,
    turnWorks: anchoredWorks,
    conversationTitles,
    spacesById,
    activeNoteReference,
    isLatest,
    nextMessageCreatedAt,
    canPauseMemory,
    retainedPausedEntityKeys,
  });
  const citationGroups = groupSilanTurnCitations(
    filterSilanTraceCoveredCitations(citations, {
      activity: run.activity,
      anchoredWorks,
    }),
  );
  const citationActionLabels: Record<SilanCitationActionKind, string> = {
    draftedBot: gt("Drafted Bot", { $context: "silan turn action label" }),
    delegatedBot: gt("Handed to", { $context: "silan turn action label" }),
    createdNote: gt("Created note", { $context: "silan turn action label" }),
    updatedNote: gt("Added to note", { $context: "silan turn action label" }),
    checkedNote: gt("Checked note", { $context: "silan turn action label" }),
    used: gt("Referenced", { $context: "silan reply citations label" }),
    mentionedBot: gt("Mentioned", { $context: "silan turn action label" }),
  };

  const interleavedPlan = buildInterleavedReplySegments({
    text: displayedText,
    activity: run.activity,
    liveReasoning,
    liveTools,
  });
  const handleSelectTopic = (targetConversationId: SilanConversationId) => {
    rememberSilanRouteSelection({
      explicitEnvironmentId,
      resolvedEnvironmentId: environmentId,
      conversationId: targetConversationId,
    });
    void navigate({
      to: "/",
      search: silanHomeSearch({
        explicitEnvironmentId,
        conversationId: targetConversationId,
      }),
    });
  };
  const resolvedModelBadge =
    run.model && savedDefaultModel && run.model !== savedDefaultModel
      ? formatSilanComposerModelLabel(run.model)
      : undefined;
  const effectiveCwd =
    workspaceRoot ??
    anchoredWorks?.find((work) => work.resource.kind === "projectWorktree")?.resource.directory;
  const resolvedFork =
    canFork && message.lifecycle === "active" ? (
      <ForkMessage
        environmentId={environmentId}
        explicitEnvironmentId={explicitEnvironmentId}
        message={message}
        includeReply
      />
    ) : undefined;
  const citationRow =
    citationGroups.length > 0 ? (
      <div
        data-silan-cite-footer=""
        className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground"
      >
        {citationGroups.map((group) => (
          <CitationGroupRow
            key={group.kind}
            label={citationActionLabels[group.kind]}
            entities={group.entities}
            onOpenEntity={onOpenEntity}
            onClearNoteReference={onClearNoteReference}
            onPauseEntity={onPauseEntity}
            getEntityPauseState={getEntityPauseState}
          />
        ))}
      </div>
    ) : null;

  return (
    <article className="group/silan-reply flex min-w-0 flex-col gap-2.5" aria-label="Silan">
      {run.materialNames.length ? (
        <p className="text-xs text-muted-foreground">
          <T>Saved text attachments</T>
          {" · "}
          {run.materialNames.join(", ")}
        </p>
      ) : null}
      {!interleavedPlan.isInterleaved ? (
        <>
          <SilanTurnTrace
            hostRef={hostRef}
            explicitEnvironmentId={explicitEnvironmentId}
            run={run}
            hasVisibleText={displayedText.length > 0}
            bufferDraining={isDraining}
            hideBudgetOutcome={run.status === "failed" && run.failure === "budgetExceeded"}
            conversationId={conversationId}
            conversations={conversations}
            messageCreatedAt={message.createdAt}
            nextMessageCreatedAt={nextMessageCreatedAt}
            combinedText={`${message.content}\n${text}`}
            notes={notes}
            memories={memories}
            bots={bots}
            anchoredWorks={anchoredWorks}
            conversationTitles={conversationTitles}
            spacesById={spacesById}
            fileAttachments={fileAttachments}
            canPauseMemory={canPauseMemory}
            retainedPausedEntityKeys={retainedPausedEntityKeys}
            getEntityPauseState={getEntityPauseState}
            onOpenNotes={onOpenNotes}
            onOpenWorkInPanel={(work) => onOpenWorkInPanel(work)}
            onOpenEntity={onOpenEntity}
            onPauseEntity={onPauseEntity}
            reasoningText={liveReasoning?.text}
            liveReasoningRound={liveReasoning?.round}
            liveTools={liveTools}
            onSelectTopic={handleSelectTopic}
          />
          {displayedText ? (
            <SilanResponseText
              text={displayedText}
              cwd={effectiveCwd}
              hostRef={hostRef}
              environmentId={environmentId}
              streaming={runActive || isDraining}
              interrupted={run.status === "interrupted"}
              credentials={credentials}
              spacesById={spacesById}
              onWriteReplyToNote={onWriteReplyToNote}
              modelId={run.model}
              modelBadge={resolvedModelBadge}
              fork={resolvedFork}
            />
          ) : null}
          {citationRow}
        </>
      ) : (
        <>
          {interleavedPlan.segments.map((segment) => {
            if (segment.kind === "trace") {
              const { usage: _runUsage, ...runWithoutUsage } = run;
              const segmentRun: SilanRunSummary = {
                ...runWithoutUsage,
                activity: segment.activity,
              };
              return (
                <SilanTurnTrace
                  key={segment.key}
                  hostRef={hostRef}
                  explicitEnvironmentId={explicitEnvironmentId}
                  run={segmentRun}
                  forceSettled={!segment.isActiveTail}
                  hasVisibleText={segment.hasVisibleTextAfter}
                  bufferDraining={segment.isActiveTail ? isDraining : false}
                  hideBudgetOutcome={run.status === "failed" && run.failure === "budgetExceeded"}
                  conversationId={conversationId}
                  conversations={conversations}
                  messageCreatedAt={message.createdAt}
                  nextMessageCreatedAt={nextMessageCreatedAt}
                  combinedText={`${message.content}\n${text}`}
                  notes={notes}
                  memories={memories}
                  bots={bots}
                  anchoredWorks={anchoredWorks}
                  conversationTitles={conversationTitles}
                  spacesById={spacesById}
                  fileAttachments={fileAttachments}
                  canPauseMemory={canPauseMemory}
                  retainedPausedEntityKeys={retainedPausedEntityKeys}
                  getEntityPauseState={getEntityPauseState}
                  onOpenNotes={onOpenNotes}
                  onOpenWorkInPanel={(work) => onOpenWorkInPanel(work)}
                  onOpenEntity={onOpenEntity}
                  onPauseEntity={onPauseEntity}
                  reasoningText={segment.liveReasoning?.text}
                  liveReasoningRound={segment.liveReasoning?.round}
                  liveTools={segment.liveTools}
                  onSelectTopic={handleSelectTopic}
                />
              );
            }
            return (
              <SilanResponseText
                key={segment.key}
                text={segment.text}
                fullText={displayedText}
                cwd={effectiveCwd}
                hostRef={hostRef}
                environmentId={environmentId}
                streaming={segment.isLast && (runActive || isDraining)}
                interrupted={segment.isLast && run.status === "interrupted"}
                showFooter={segment.isLast}
                credentials={credentials}
                spacesById={spacesById}
                onWriteReplyToNote={segment.isLast ? onWriteReplyToNote : undefined}
                modelId={segment.isLast ? run.model : undefined}
                modelBadge={segment.isLast ? resolvedModelBadge : undefined}
                fork={segment.isLast ? resolvedFork : undefined}
              />
            );
          })}
          {citationRow}
        </>
      )}
      {providerSetupCard ? (
        <CodingProviderSetupCard
          environmentId={environmentId}
          variant="chat"
          card={providerSetupCard}
          onContinue={
            isLatest && canSubmit && !busy
              ? (readyProviders) =>
                  onContinueAfterProviderReady(run.id, providerSetupCard, readyProviders)
              : undefined
          }
        />
      ) : null}
      {(() => {
        const draftByBotId = new Map<
          SilanBotId,
          {
            readonly bot: (typeof bots)[number] | null;
            readonly draft: Extract<
              NonNullable<SilanRunSummary["activity"]>[number],
              { kind: "bot"; action: "propose" }
            >["draft"];
          }
        >();
        for (const entry of run.activity ?? []) {
          if (entry.kind === "bot" && entry.action === "propose") {
            const matchedBot = bots.find((b) => b.id === entry.botId) ?? null;
            if (matchedBot && matchedBot.lifecycle === "archived") continue;
            draftByBotId.set(entry.botId, {
              bot: matchedBot,
              draft: entry.draft,
            });
          }
        }
        for (const bot of bots) {
          const matchesRun =
            bot.proposal?.sourceRunId === run.id ||
            (isLatest &&
              bot.proposal?.sourceConversationId === conversationId &&
              bot.proposal.sourceRunId === undefined);
          if (!matchesRun) continue;
          if (
            bot.lifecycle !== "proposed" &&
            !(bot.lifecycle === "active" && bot.proposal?.decision === "accepted")
          ) {
            continue;
          }
          const existing = draftByBotId.get(bot.id);
          draftByBotId.set(bot.id, {
            bot,
            draft: existing?.draft,
          });
        }
        return [...draftByBotId.entries()]
          .filter(([, item]) => item.bot !== null || item.draft !== undefined)
          .map(([botId, item]) => (
            <InChatBotDraftCard
              key={botId}
              environmentId={environmentId}
              bot={item.bot}
              draft={item.draft ?? null}
            />
          ));
      })()}
      {failure ? (
        <SilanRunFailureNotice
          failure={failure}
          explicitEnvironmentId={explicitEnvironmentId}
          busy={busy}
          canResendVision={
            failure.kind === "visionUnsupported" &&
            isLatest &&
            !busy &&
            modelConfigured &&
            canSubmit
          }
          onOpenModelPicker={onOpenModelPicker}
          onAction={(action) => {
            if (action === "retry" || action === "retryLater" || action === "continue") {
              onRecover(run.id, "continue");
            } else if (action === "continueNewTurn") {
              onRecover(run.id, "continueNewTurn");
            } else if (action === "resend") {
              onRecover(run.id, "resend");
            }
          }}
        />
      ) : null}
      {recoveryError ? (
        <p role="alert" className="text-xs text-destructive">
          {recoveryError}
        </p>
      ) : null}
    </article>
  );
}
function SilanRunFailureNotice({
  failure,
  explicitEnvironmentId,
  busy,
  canResendVision,
  onOpenModelPicker,
  onAction,
}: {
  readonly failure: SilanRunFailureDescription;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly busy: boolean;
  readonly canResendVision: boolean;
  readonly onOpenModelPicker?: (() => void) | undefined;
  readonly onAction: (action: SilanRunFailureAction) => void;
}) {
  const gt = useGT();
  const isInterrupted = failure.kind === "interrupted";
  const headline = {
    interrupted: gt("Stopped", { $context: "silan status" }),
    modelTimeout: gt("Model timed out"),
    rateLimited: gt("Rate limit or quota reached"),
    modelUnavailable: gt("Model unavailable"),
    modelFailed: gt("Model error"),
    invalidResponse: gt("Unreadable model response"),
    budgetExceeded: gt("Reached run limit"),
    accessChanged: gt("Access changed mid-reply"),
    visionUnsupported: gt("Model does not support images"),
  }[failure.kind];

  const reason = (() => {
    switch (failure.kind) {
      case "interrupted":
        return gt("Stopped by you or interrupted by a disconnect.");
      case "modelTimeout":
        return failure.waitedSeconds !== undefined
          ? gt("No response after {seconds}s. You can raise “Response timeout” in Settings.", {
              seconds: failure.waitedSeconds,
            })
          : gt("No response arrived in time. You can raise “Response timeout” in Settings.");
      case "rateLimited":
        return gt("Rate-limited or out of quota on the provider side, not a network issue.");
      case "modelUnavailable":
        return gt("The selected model is currently unavailable.");
      case "modelFailed":
        return gt("The model provider returned an error and stopped this turn.");
      case "invalidResponse":
        return gt("Response format was malformed and discarded.");
      case "budgetExceeded": {
        switch (failure.budgetLimit) {
          case "wallClock":
            return failure.wallClockMinutes !== undefined
              ? gt("Stopped halfway after hitting the time (~{minutes} min) limit.", {
                  minutes: failure.wallClockMinutes,
                })
              : gt("Stopped halfway after hitting the time limit.");
          case "tokens":
          case "output":
            return gt("Stopped halfway after hitting the token limit.");
          case "cost":
            return gt("Stopped halfway after hitting the cost limit.");
          case "toolRounds":
          case "modelEvents":
            return gt("Stopped halfway after hitting the tool-call limit.");
          case "context":
            return gt("Stopped halfway after hitting the context window limit.");
          default:
            return gt("Stopped halfway after hitting the run limit.");
        }
      }
      case "accessChanged":
        return gt("Permissions or settings changed during this reply, so this turn stopped.");
      case "visionUnsupported":
        return gt(
          "The selected model cannot read images. Switch to a vision-capable model and try again.",
        );
    }
  })();

  const actionLabels: Record<SilanRunFailureAction, string> = {
    retry: gt("Retry"),
    retryLater: gt("Retry later"),
    continue: gt("Continue"),
    continueNewTurn: gt("Keep going"),
    resend: gt("Run again with new settings"),
    settings: gt("Open settings", { $context: "silan action" }),
    changeModel: gt("Switch model"),
    raiseLimit: gt("Adjust limits"),
  };

  if (isInterrupted) {
    return (
      <div
        className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
        role="status"
      >
        <span data-silan-int-tag="">
          <PauseIcon aria-hidden="true" className="size-3 shrink-0" strokeWidth={1.8} />
          <strong className="font-medium text-foreground">
            {gt("Interrupted", { $context: "silan status" })}
          </strong>
          <span>· {gt("kept what was written")}</span>
        </span>
        {failure.actions.includes("continue") ? (
          <InlineButton tone="default" disabled={busy} onClick={() => onAction("continue")}>
            {actionLabels.continue}
          </InlineButton>
        ) : null}
      </div>
    );
  }

  const linkActions = failure.actions.filter(
    (action): action is "settings" | "changeModel" | "raiseLimit" =>
      action === "settings" || action === "changeModel" || action === "raiseLimit",
  );
  const runActions: ReadonlyArray<SilanRunFailureAction> = [
    ...failure.actions.filter(
      (action) => action !== "settings" && action !== "changeModel" && action !== "raiseLimit",
    ),
    ...(canResendVision ? (["resend"] as const) : []),
  ];

  return (
    <SilanRecoveryCard
      ariaLabel={`${gt("Failed", { $context: "silan status label" })} · ${headline}`}
      headerLead={
        <>
          <span className="font-medium text-foreground">Silan</span>
          <span aria-hidden="true" className="text-muted-foreground">
            ·
          </span>
        </>
      }
      headline={`${gt("Failed", { $context: "silan status label" })} · ${headline}`}
      reason={reason}
      leftLinks={
        linkActions.length > 0 ? (
          <>
            {linkActions.map((action) => {
              const target = resolveSilanFailureActionTarget({
                action,
                explicitEnvironmentId,
                hasInPlaceModelPicker: Boolean(onOpenModelPicker),
              });
              if (target.kind === "openModelPicker" && onOpenModelPicker) {
                return (
                  <InlineButton key={action} tone="muted" onClick={onOpenModelPicker}>
                    <span>{actionLabels[action]}</span>
                  </InlineButton>
                );
              }
              const navTarget =
                target.kind === "navigate"
                  ? target
                  : {
                      to: "/settings/silan-model" as const,
                      search: {},
                      hash: "silan-model",
                    };
              return (
                <InlineButton
                  key={action}
                  tone="muted"
                  render={
                    <Link to={navTarget.to} search={navTarget.search} hash={navTarget.hash} />
                  }
                >
                  <span>{actionLabels[action]}</span>
                  <ArrowUpRightIcon aria-hidden="true" className="size-3" />
                </InlineButton>
              );
            })}
          </>
        ) : undefined
      }
      actions={
        runActions.length > 0 ? (
          <>
            {runActions.map((action, index) => (
              <button
                key={action}
                type="button"
                data-silan-card-btn={index === runActions.length - 1 ? "primary" : "secondary"}
                disabled={busy}
                onClick={() => onAction(action)}
              >
                <RotateCcwIcon aria-hidden="true" className="size-3" />
                <span>
                  {action === "resend" && failure.kind === "visionUnsupported"
                    ? actionLabels.retry
                    : actionLabels[action]}
                </span>
              </button>
            ))}
          </>
        ) : undefined
      }
    />
  );
}
function SilanResponseText({
  text,
  fullText,
  cwd,
  hostRef,
  environmentId,
  streaming,
  interrupted = false,
  showFooter = true,
  credentials,
  spacesById,
  onWriteReplyToNote,
  modelId,
  modelBadge,
  fork,
}: {
  readonly text: string;
  readonly fullText?: string | undefined;
  readonly cwd?: string | undefined;
  readonly hostRef: ReturnType<typeof silanTopicPanelRef>;
  readonly environmentId: EnvironmentId;
  readonly streaming: boolean;
  readonly interrupted?: boolean | undefined;
  readonly showFooter?: boolean | undefined;
  readonly credentials?: ReadonlyArray<SilanCredentialSummary> | undefined;
  readonly spacesById?: ReadonlyMap<SilanSpaceId, { readonly title: string }> | undefined;
  readonly onWriteReplyToNote?: ((markdown: string) => Promise<boolean>) | undefined;
  readonly modelId?: string | undefined;
  readonly modelBadge?: string | undefined;
  readonly fork?: ReactNode;
}) {
  const gt = useGT();
  const [writeState, setWriteState] = useState<WriteReplyToNoteState>("idle");
  const isWriteDisabled = writeState === "writing" || writeState === "written";
  const replyPayload = fullText ?? text;

  return (
    <div data-silan-reply="" data-interrupted={interrupted ? "true" : undefined}>
      <ChatMarkdown
        text={text}
        cwd={cwd}
        threadRef={hostRef}
        environmentId={environmentId}
        isStreaming={streaming}
        parseRawHtml={false}
        embedMedia={false}
        headingLevelOffset={3}
        extraRemarkPlugins={SILAN_CREDENTIAL_REMARK_PLUGINS}
        renderContextReference={(reference) =>
          reference.kind === "credential" ? (
            <SilanCredentialRefChip
              slug={reference.contextId}
              credentials={credentials}
              spacesById={spacesById}
            />
          ) : (
            <span>{reference.label}</span>
          )
        }
      />
      {showFooter && onWriteReplyToNote && !streaming && replyPayload.trim().length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="xs"
            variant={writeState === "written" ? "secondary" : "default"}
            disabled={isWriteDisabled}
            aria-busy={writeState === "writing" || undefined}
            data-silan-write-to-note=""
            onClick={() => {
              void runWriteReplyToNote({
                currentState: writeState,
                markdown: replyPayload,
                write: onWriteReplyToNote,
                setState: setWriteState,
              });
            }}
          >
            {writeState === "writing"
              ? gt("Writing…", { $context: "silan side chat writing reply to note" })
              : writeState === "written"
                ? gt("Written to note", {
                    $context: "silan side chat written to note confirmation",
                  })
                : writeState === "failed"
                  ? gt("Write failed · Try again", {
                      $context: "silan side chat write reply to note failed retry",
                    })
                  : gt("Write to this note", { $context: "silan side chat write reply to note" })}
          </Button>
        </div>
      ) : null}
      {showFooter && (modelBadge || fork || replyPayload.trim().length > 0) ? (
        <div className="mt-1 flex min-h-7 items-center gap-2">
          {modelBadge ? (
            <span
              data-silan-mono=""
              className="inline-flex items-center gap-1 text-2xs text-muted-foreground/80"
            >
              {modelId ? <ModelVendorIcon modelId={modelId} className="size-3" /> : null}
              <span>{modelBadge}</span>
            </span>
          ) : null}
          {replyPayload.trim().length > 0 || fork ? (
            <div className="inline-flex items-center gap-0.5 opacity-0 transition-opacity duration-(--silan-dur-press,120ms) ease-out motion-reduce:transition-none group-hover/silan-reply:opacity-100 group-focus-within/silan-reply:opacity-100">
              {replyPayload.trim().length > 0 ? <CopyMessageButton text={replyPayload} /> : null}
              {fork}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function CitationGroupRow({
  label,
  entities,
  onOpenEntity,
  onClearNoteReference,
  onPauseEntity,
  getEntityPauseState,
}: {
  readonly label: string;
  readonly entities: ReadonlyArray<SilanCitationEntity>;
  readonly onOpenEntity: (entity: SilanCitationEntity) => void;
  readonly onClearNoteReference: (entity: Extract<SilanCitationEntity, { kind: "note" }>) => void;
  readonly onPauseEntity: (entity: SilanCitationEntity, action: "pause" | "resume") => void;
  readonly getEntityPauseState?:
    | ((entity: SilanCitationEntity) => SilanEntityPauseState | undefined)
    | undefined;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const { visible, overflowCount } = partitionCitationGroupEntities(entities, expanded);
  const canCollapse = expanded && entities.length > CITATION_GROUP_COLLAPSE_LIMIT;

  return (
    <div className="inline-flex flex-wrap items-center gap-1.5">
      <span>{label}</span>
      {visible.map((entity) => (
        <SilanEntityChip
          key={entity.key}
          entity={entity}
          onOpenEntity={onOpenEntity}
          onClearNoteReference={onClearNoteReference}
          onPauseEntity={onPauseEntity}
          pauseState={getEntityPauseState?.(entity)}
        />
      ))}
      {overflowCount > 0 ? (
        <InlineButton
          tone="muted"
          aria-expanded={false}
          aria-label={gt("Show {count} more", {
            count: overflowCount,
            $context: "silan reply citations expand",
          })}
          onClick={() => setExpanded(true)}
        >
          <span data-silan-mono="" className="tabular-nums">
            +{overflowCount}
          </span>
        </InlineButton>
      ) : canCollapse ? (
        <InlineButton tone="muted" aria-expanded={true} onClick={() => setExpanded(false)}>
          {gt("Collapse", { $context: "silan reply citations collapse" })}
        </InlineButton>
      ) : null}
    </div>
  );
}
