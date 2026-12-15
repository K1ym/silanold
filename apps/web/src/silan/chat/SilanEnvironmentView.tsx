import type { SilanObjectRef } from "@t3tools/contracts/silan/domain";
import { type EnvironmentId } from "@t3tools/contracts";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { hasSilanErrorTag, isSilanAccessDenied } from "@t3tools/client-runtime/state/silan";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { SilanBotRunnerOverride } from "@t3tools/contracts/silan/bots";
import {
  type SilanConversation as Conversation,
  type SilanConversationId,
  type SilanMessageId,
  type SilanRunId,
  type SilanSpaceId,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { silanTopicPanelRef, type SilanWorkSubtab } from "../../rightPanelStore";
import { type SilanPanel } from "../../silan/shell/silanShellState";
import { useEnvironmentQuery } from "../../state/query";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { useSilanBotWorkspace } from "../../silan/bots/botOperations";
import { CreateBotDialog } from "../../silan/bots/BotFlows";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { type ChatCanvasStore } from "../../components/chat/canvasStore";
import { ChatCanvas } from "../../components/chat/ChatCanvas";
import { Button } from "../../components/ui/button";
import { PopoverCreateHandle } from "../../components/ui/popover";
import { SilanCodingToolsHintStrip } from "../../components/silan/SilanCodingToolsHintStrip";
import { type SilanComposerPopoverKind } from "../../components/silan/SilanComposerPillControls";
import {
  SilanTopicDetailsCard,
  type TopicBotSummary,
} from "../../components/silan/SilanTopicDetailsCard";
import { UnderstandingPanel } from "../../components/silan/UnderstandingPanel";
import {
  emptyMessages,
  emptyMemories,
  emptyNotes,
  emptyNotesListInput,
  emptyRunStream,
} from "./state";
import type { EnvironmentSelection, SilanOptimisticUserMessage } from "./types";
import { SilanStatus } from "./SilanStatus";
import { SilanComposer } from "./composer/SilanComposer";
import { SilanTimeline } from "./stream/SilanTimeline";

export function SilanEnvironmentView({
  selection,
  environmentId,
  explicitEnvironmentId,
  conversationId,
  focusMessageId,
  focusRunId,
  draftSpaceId,
  hostRef,
  canvasStore,
  topicDetailsAnchorRef,
  topicDetailsPopoverHandle,
  detailsCardMode,
  forceDetailsPopover,
  select,
  panel,
  closePanel,
  memorySupported,
  understandingSupported,
  notesSupported,
  noteReference,
  pinnedNoteId,
  onOpenNotes,
  onOpenWorkInPanel,
  topicBots,
  allBots,
  runnerOverrides,
  activeGroup,
  workspaceRoot,
  embeddedInPanel = false,
  onWriteReplyToNote,
}: {
  readonly selection: EnvironmentSelection;
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly conversationId: SilanConversationId | null;
  readonly focusMessageId?: SilanMessageId | undefined;
  readonly focusRunId?: SilanRunId | undefined;
  readonly draftSpaceId: SilanSpaceId | null;
  readonly hostRef: ReturnType<typeof silanTopicPanelRef>;
  readonly canvasStore: ChatCanvasStore;
  readonly topicDetailsAnchorRef: React.RefObject<Element | null>;
  readonly topicDetailsPopoverHandle: ReturnType<typeof PopoverCreateHandle>;
  readonly detailsCardMode: "inline" | "popover";
  readonly forceDetailsPopover: boolean;
  readonly select: (
    id: EnvironmentId,
    conversationId?: SilanConversationId,
    options?: { readonly replace?: boolean; readonly pinEnvironment?: boolean },
  ) => Promise<void>;
  readonly panel: SilanPanel | null;
  readonly closePanel: () => void;
  readonly memorySupported: boolean;
  readonly understandingSupported: boolean;
  readonly notesSupported: boolean;
  readonly noteReference: SilanObjectRef | null;
  readonly pinnedNoteId: SilanWorkObjectId | null;
  readonly onOpenNotes: (pageId?: SilanWorkObjectId, title?: string) => void;
  readonly onOpenWorkInPanel: (work: SilanWork, subtab?: SilanWorkSubtab) => void;
  readonly topicBots: ReadonlyArray<TopicBotSummary>;
  readonly allBots: ReadonlyArray<import("@t3tools/contracts/silan/bots").SilanBotRosterEntry>;
  readonly runnerOverrides?: ReadonlyArray<SilanBotRunnerOverride> | undefined;
  readonly activeGroup: import("@t3tools/contracts/silan/bots").SilanBotGroup | null;
  readonly workspaceRoot?: string | undefined;
  readonly embeddedInPanel?: boolean | undefined;
  readonly onWriteReplyToNote?: ((markdown: string) => Promise<boolean>) | undefined;
}) {
  const [composerOverlayElement, setComposerOverlayElement] = useState<HTMLDivElement | null>(null);
  const streamAtom = silan.streamErrorAtom(environmentId);
  const streamError = useAtomValue(streamAtom);
  const retryStream = useAtomRefresh(streamAtom);
  const runStreamAtom = conversationId
    ? silan.runStreamError(environmentId)(conversationId)
    : emptyRunStream;
  const runError = useAtomValue(runStreamAtom);
  const retryRunStream = useAtomRefresh(runStreamAtom);
  const status =
    selection.status === "ready" &&
    (streamError === "access-denied" || runError === "access-denied")
      ? "access-denied"
      : selection.status;
  const state = useAtomValue(silan.stateAtom(environmentId));
  const list = useEnvironmentQuery(status === "ready" ? silan.listAtom(environmentId) : null);
  const detail = useEnvironmentQuery(
    status === "ready" && conversationId ? silan.detailAtom(environmentId, conversationId) : null,
  );
  const notesQuery = useEnvironmentQuery(
    status === "ready" && notesSupported
      ? silan.notes.list({ environmentId, input: emptyNotesListInput })
      : null,
  );
  const memoriesQuery = useEnvironmentQuery(
    status === "ready" && memorySupported
      ? silan.memoryEntriesAtom(environmentId, { statuses: ["active", "paused"], limit: 100 })
      : null,
  );
  const workSupported = useAtomValue(silan.workCapability(environmentId));
  const worksQuery = useEnvironmentQuery(
    status === "ready" && workSupported && conversationId
      ? silan.workAtom(environmentId, conversationId)
      : null,
  );
  const active = conversationId ? state.details.get(conversationId) : undefined;
  const loadAroundMessage = useAtomCommand(silan.loadAroundMessage, { reportFailure: false });
  const focusRequestKey =
    status === "ready" && conversationId && focusMessageId
      ? `${environmentId}:${conversationId}:${focusMessageId}`
      : null;
  const focusPresentInMessages =
    focusMessageId !== undefined &&
    (active?.messages.some((message) => message.id === focusMessageId) ?? false);
  const [aroundLookup, setAroundLookup] = useState<{
    readonly key: string;
    readonly state: "done" | "notFound";
  } | null>(null);
  const aroundRequestedKeyRef = useRef<string | null>(null);
  const currentAroundState =
    focusRequestKey !== null && aroundLookup?.key === focusRequestKey ? aroundLookup.state : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches deep-history page around a focused fork-point message when it falls outside the initial page
  useEffect(() => {
    if (
      focusRequestKey === null ||
      !conversationId ||
      !focusMessageId ||
      focusPresentInMessages ||
      active?.cursor === undefined ||
      active.cursor === null ||
      currentAroundState !== null ||
      aroundRequestedKeyRef.current === focusRequestKey
    ) {
      return;
    }
    let cancelled = false;
    aroundRequestedKeyRef.current = focusRequestKey;
    void loadAroundMessage({
      environmentId,
      input: {
        conversationId,
        aroundMessageId: focusMessageId,
      },
    }).then((result) => {
      if (cancelled) return;
      if (result._tag === "Failure") {
        const failure = squashAtomCommandFailure(result);
        const notFound =
          hasSilanErrorTag(failure, "SilanValidationError") &&
          typeof failure === "object" &&
          failure !== null &&
          "reason" in failure &&
          failure.reason === "messageNotFound";
        setAroundLookup({
          key: focusRequestKey,
          state: notFound ? "notFound" : "done",
        });
        return;
      }
      setAroundLookup({ key: focusRequestKey, state: "done" });
    });
    return () => {
      cancelled = true;
    };
  }, [
    active?.cursor,
    conversationId,
    currentAroundState,
    environmentId,
    focusMessageId,
    focusPresentInMessages,
    focusRequestKey,
    loadAroundMessage,
  ]);
  const focusPending =
    focusRequestKey !== null &&
    !focusPresentInMessages &&
    detail.error === null &&
    (active?.cursor === undefined ||
      (active.cursor !== null &&
        currentAroundState !== "done" &&
        currentAroundState !== "notFound"));
  const focusNotFound =
    focusRequestKey !== null &&
    !focusPresentInMessages &&
    (currentAroundState === "notFound" ||
      (active?.cursor === null && !detail.isPending) ||
      currentAroundState === "done");
  const session = useAtomValue(silan.sessionAtom(environmentId));
  const [deniedSession, setDeniedSession] = useState<typeof session | undefined>(undefined);
  const [optimisticMessage, setOptimisticMessage] = useState<SilanOptimisticUserMessage | null>(
    null,
  );
  const [draftBotDialogOpen, setDraftBotDialogOpen] = useState(false);
  const [composerPopover, setComposerPopover] = useState<SilanComposerPopoverKind>(null);
  const [editingMessageState, setEditingMessageState] = useState<{
    readonly conversationId: SilanConversationId | null;
    readonly messageId: SilanMessageId;
  } | null>(null);
  const editingMessageId =
    editingMessageState !== null && editingMessageState.conversationId === conversationId
      ? editingMessageState.messageId
      : null;
  const setEditingMessageId = (nextId: SilanMessageId | null) =>
    setEditingMessageState(nextId === null ? null : { conversationId, messageId: nextId });
  const requestDenied = deniedSession !== undefined && deniedSession === session;
  const onDenied = () => setDeniedSession(session);
  if (
    status === "access-denied" ||
    requestDenied ||
    isSilanAccessDenied(list.failure) ||
    isSilanAccessDenied(detail.failure)
  ) {
    return <SilanStatus status="access-denied" />;
  }
  const activeOptimisticMessage =
    optimisticMessage &&
    optimisticMessage.environmentId === environmentId &&
    optimisticMessage.conversationId === conversationId
      ? optimisticMessage
      : null;
  const newTopic = status === "ready" && conversationId === null;
  const showNewTopicStage = !embeddedInPanel && newTopic && activeOptimisticMessage === null;
  const canSaveMessage =
    status === "ready" &&
    state.afterSequence !== undefined &&
    (conversationId === null ||
      (active?.cursor !== undefined &&
        !detail.isPending &&
        active.conversation?.lifecycle === "active"));
  const modelReady = selection.status === "ready" && selection.modelConfigured;
  const notes = notesQuery.data?.pages ?? emptyNotes;
  const memories = memoriesQuery.data?.entries ?? emptyMemories;
  const topicWorks = worksQuery.data?.works ?? [];

  return (
    <div
      data-silan-chat-pane={embeddedInPanel ? "side" : "main"}
      className="flex min-h-0 min-w-0 flex-1 overflow-hidden"
    >
      <ChatCanvas
        store={canvasStore}
        threadRef={conversationId ? hostRef : null}
        preview={null}
        composerOverlayElement={composerOverlayElement}
      >
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {status !== "ready" ? (
            <div
              {...(status === "offline" ? {} : workspaceAreaProps("home", 1, "Silan"))}
              className="flex min-h-0 flex-1 flex-col"
            >
              <SilanStatus
                status={status}
                environmentId={environmentId}
                onSelectEnvironment={(nextId) => {
                  void select(nextId, undefined, { pinEnvironment: true });
                }}
              />
            </div>
          ) : showNewTopicStage ? null : (
            <SilanTimeline
              key={conversationId ?? "draft"}
              environmentId={environmentId}
              explicitEnvironmentId={explicitEnvironmentId}
              conversationId={conversationId}
              hostRef={hostRef}
              detailsCardMode={detailsCardMode}
              conversation={active?.conversation ?? null}
              conversations={state.conversations}
              messages={active?.messages ?? emptyMessages}
              focusMessageId={focusMessageId}
              focusRunId={focusRunId}
              focusPending={focusPending}
              focusNotFound={focusNotFound}
              optimisticMessage={activeOptimisticMessage}
              notes={notes}
              memories={memories}
              understandingSupported={understandingSupported}
              noteReference={noteReference}
              onOpenNotes={onOpenNotes}
              onOpenWorkInPanel={onOpenWorkInPanel}
              onWriteReplyToNote={onWriteReplyToNote}
              onOpenModelPicker={modelReady ? () => setComposerPopover("model") : undefined}
              modelConfigured={modelReady}
              canSave={canSaveMessage}
              detailFailure={detail.failure}
              detailError={detail.error !== null}
              retry={detail.refresh}
              onConflict={detail.refresh}
              onDenied={onDenied}
              pending={
                conversationId !== null && active?.cursor === undefined && detail.error === null
              }
              more={
                conversationId !== null && active?.cursor ? { environmentId, conversationId } : null
              }
              editingMessageId={editingMessageId}
              onEditingMessageIdChange={setEditingMessageId}
              workspaceRoot={workspaceRoot}
            />
          )}
          {status === "ready" || status === "offline" ? (
            <div
              {...workspaceAreaProps("composer", 2)}
              ref={setComposerOverlayElement}
              data-workspace-focus-default={showNewTopicStage ? "" : undefined}
              style={
                {
                  paddingInlineStart:
                    "calc(var(--silan-stage-px, 1rem) + var(--chat-lane-inset-start, 0px))",
                  paddingInlineEnd:
                    "calc(var(--silan-stage-px, 1rem) + var(--chat-lane-inset-end, 0px))",
                } as CSSProperties
              }
              className={cn(
                "scrollbar-gutter-both outline-none",
                showNewTopicStage
                  ? "flex min-h-0 flex-1 flex-col justify-center overflow-y-auto py-8 pb-12"
                  : "shrink-0 pb-4 sm:pb-6",
              )}
            >
              <div className="mx-auto w-full max-w-(--silan-stage-max-w)">
                {showNewTopicStage ? <NewTopicHeader compact={forceDetailsPopover} /> : null}
                {(streamError === "failed" || runError === "failed") && status === "ready" ? (
                  <div
                    className="mb-2 flex items-center justify-between gap-2 text-sm text-muted-foreground"
                    role="status"
                  >
                    <T>Could not sync Silan.</T>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        if (streamError === "failed") retryStream();
                        if (runError === "failed") retryRunStream();
                      }}
                    >
                      <T>Try again</T>
                    </Button>
                  </div>
                ) : null}
                {status === "ready" &&
                selection.status === "ready" &&
                !selection.modelConfigured ? (
                  <div
                    role="status"
                    data-silan-unconfigured-banner=""
                    className="mb-3.5 flex w-full items-center justify-between gap-3 rounded-xl bg-silan-ochre-surface px-3.5 py-2.5 text-xs leading-5 text-silan-ochre-foreground ring-1 ring-inset ring-silan-ochre/40"
                  >
                    <span className="inline-flex min-w-0 items-center gap-2">
                      <TriangleAlertIcon
                        aria-hidden="true"
                        className="size-3.5 shrink-0 text-silan-ochre"
                      />
                      <span className="min-w-0">
                        <T context="silan unconfigured model banner">No model configured</T>
                      </span>
                    </span>
                    <Link
                      to="/settings/silan-model"
                      search={{ machine: environmentId }}
                      className="inline-flex h-7 shrink-0 items-center justify-center rounded-lg bg-silan-action px-2.75 text-xs font-medium whitespace-nowrap text-silan-action-foreground transition-colors hover:bg-silan-action-hover focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <T context="silan unconfigured model banner">Set up</T>
                    </Link>
                  </div>
                ) : null}
                <SilanComposer
                  environmentId={environmentId}
                  explicitEnvironmentId={explicitEnvironmentId}
                  conversationId={conversationId}
                  draftSpaceId={draftSpaceId}
                  conversation={active?.conversation ?? null}
                  messageCount={active?.messages.length ?? 0}
                  onOptimisticMessageChange={setOptimisticMessage}
                  modelConfigured={modelReady}
                  noteReference={noteReference}
                  notes={notes}
                  memories={memories}
                  onOpenNotes={onOpenNotes}
                  onNewTopic={() => void select(environmentId)}
                  onDraftBot={() => setDraftBotDialogOpen(true)}
                  canSave={canSaveMessage}
                  onCreated={(id) => select(environmentId, id, { replace: true })}
                  onConflict={detail.refresh}
                  onDenied={onDenied}
                  pinEnvironment={() =>
                    explicitEnvironmentId === environmentId
                      ? Promise.resolve()
                      : select(environmentId, conversationId ?? undefined, {
                          replace: true,
                          pinEnvironment: true,
                        })
                  }
                  placeholderOverride={embeddedInPanel ? "" : undefined}
                  maxWidthClass="max-w-none"
                  openPopover={composerPopover}
                  onOpenPopoverChange={setComposerPopover}
                  onRequestEditLastMessage={() => {
                    if (!canSaveMessage || !conversationId) return;
                    const lastActive = active?.messages.at(-1);
                    if (lastActive && lastActive.lifecycle === "active") {
                      setEditingMessageId(lastActive.id);
                    }
                  }}
                />
                {showNewTopicStage &&
                status === "ready" &&
                selection.status === "ready" &&
                selection.modelConfigured ? (
                  <SilanCodingToolsHintStrip environmentId={environmentId} />
                ) : null}
              </div>
            </div>
          ) : null}
        </div>

        {!embeddedInPanel && status === "ready" && conversationId ? (
          <SilanTopicDetailsCard
            hostRef={hostRef}
            anchor={topicDetailsAnchorRef}
            handle={topicDetailsPopoverHandle}
            forcePopover={forceDetailsPopover}
            environmentId={environmentId}
            explicitEnvironmentId={explicitEnvironmentId}
            conversationId={conversationId}
            conversationSpaceId={active?.conversation?.spaceId ?? null}
            conversationMountId={active?.conversation?.mountId ?? null}
            conversationTitle={active?.conversation?.title ?? null}
            editable={active?.conversation?.lifecycle === "active"}
            messages={active?.messages ?? emptyMessages}
            works={topicWorks}
            notes={notes}
            memories={memories}
            pinnedNoteId={pinnedNoteId}
            topicBots={topicBots}
            allBots={allBots}
            runnerOverrides={runnerOverrides}
            activeGroup={activeGroup}
            understandingSupported={understandingSupported}
            onOpenNoteInPanel={(pageId, title) => onOpenNotes(pageId, title)}
            onOpenWorkInPanel={(work) => onOpenWorkInPanel(work)}
          />
        ) : null}
      </ChatCanvas>

      {status === "ready" &&
      panel === "understanding" &&
      conversationId &&
      understandingSupported ? (
        <UnderstandingPanel
          environmentId={environmentId}
          conversationId={conversationId}
          conversationSpaceId={active?.conversation?.spaceId ?? null}
          editable={active?.conversation?.lifecycle === "active"}
          onClose={closePanel}
        />
      ) : null}
      {status === "ready" && draftBotDialogOpen ? (
        <SilanChatDraftBotDialog
          environmentId={environmentId}
          activeConversation={active?.conversation ?? null}
          initialSpaceId={active?.conversation?.spaceId ?? draftSpaceId ?? null}
          onClose={() => setDraftBotDialogOpen(false)}
        />
      ) : null}
    </div>
  );
}

function SilanChatDraftBotDialog({
  environmentId,
  activeConversation,
  initialSpaceId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly activeConversation: Conversation | null;
  readonly initialSpaceId: SilanSpaceId | null;
  readonly onClose: () => void;
}) {
  const workspace = useSilanBotWorkspace(environmentId);
  const rawProviders = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const providerEntries = deriveProviderInstanceEntries(rawProviders ?? []);
  return (
    <CreateBotDialog
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      environmentId={environmentId}
      categories={workspace.roster?.categories ?? []}
      providerEntries={providerEntries}
      initialTab="silan"
      initialSpaceId={initialSpaceId}
      activeConversation={activeConversation}
    />
  );
}
// Mirrors assets/silan/symbol/silan-quarter.svg (viewBox -1 -1 1 1) so fill tracks the active theme cobalt token.
const SILAN_QUARTER_MARK_PATH =
  "M-0.4261 -0.5864C-0.4315 -0.6224 -0.4329 -0.6576 -0.4295 -0.6913C-0.4235 -0.7518 -0.4017 -0.8073 -0.3641 -0.8536C-0.3265 -0.8998 -0.2732 -0.9369 -0.2098 -0.9619C-0.1688 -0.9782 -0.1236 -0.9893 -0.0769 -0.9952C-0.0554 -0.9794 -0.0288 -0.97 0 -0.97L0 -0.2C-0.1105 -0.2 -0.2 -0.1105 -0.2 0L-0.9623 0C-0.9717 -0.0305 -0.9776 -0.0634 -0.9797 -0.0977C-0.9824 -0.1418 -0.9791 -0.1882 -0.9703 -0.2344C-0.9375 -0.258 -0.9162 -0.2964 -0.9162 -0.3399C-0.9162 -0.3542 -0.9185 -0.3679 -0.9227 -0.3807C-0.9027 -0.4233 -0.8781 -0.4628 -0.85 -0.4968C-0.8066 -0.5493 -0.7549 -0.5886 -0.6993 -0.61C-0.6436 -0.6315 -0.5842 -0.6351 -0.5248 -0.6222C-0.4917 -0.615 -0.4586 -0.6027 -0.4261 -0.5864Z";

function NewTopicHeader({ compact = false }: { readonly compact?: boolean }) {
  const gt = useGT();
  const [now] = useState(() => new Date());
  const hour = now.getHours();
  const period: "morning" | "afternoon" | "evening" =
    hour >= 5 && hour < 12 ? "morning" : hour >= 12 && hour < 18 ? "afternoon" : "evening";

  const greeting =
    period === "morning"
      ? gt("Good morning", { $context: "silan empty stage greeting" })
      : period === "afternoon"
        ? gt("Good afternoon", { $context: "silan empty stage greeting" })
        : gt("Good evening", { $context: "silan empty stage greeting" });

  return (
    <div data-silan-nt-header="" data-compact={compact ? "true" : undefined}>
      <div data-silan-nt-lockup="">
        <svg viewBox="-1 -1 1 1" aria-hidden="true" data-silan-nt-mark="">
          <path d={SILAN_QUARTER_MARK_PATH} fill="currentColor" />
        </svg>
        <h1 data-silan-nt-greeting="" className="text-foreground">
          {greeting}
        </h1>
      </div>
    </div>
  );
}
