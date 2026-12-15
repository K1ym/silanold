import { type EnvironmentId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { silanBotRunnerInstanceId, type SilanBotId } from "@t3tools/contracts/silan/bots";
import {
  type SilanConversationId,
  type SilanMessageId,
  type SilanRunId,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { PanelRightIcon, SquareMenuIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { isElectron } from "../../env";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import {
  selectThreadPanelOpen,
  selectThreadRightPanelState,
  silanTopicPanelRef,
  type SilanWorkSubtab,
  useRightPanelStore,
} from "../../rightPanelStore";
import { navigateToSilanCompanion } from "../../silan/shell/silanCompanionNavigation";
import { resolveEffectiveBotRunner } from "../../silan/bots/botState.logic";
import {
  rememberSilanRouteSelection,
  setSilanActivePanel,
  silanActivePanelAtom,
  silanEnvironmentSelectionAtom,
} from "../../silan/shell/silanShellState";
import { SilanCompanionAvatar } from "../../silan/silanAvatars";
import { useSilanSpacesState } from "../../silan/spaces";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { createChatCanvasStore, resolveChatCanvasModel } from "../../components/chat/canvasStore";
import { PopoverCreateHandle, PopoverTrigger } from "../../components/ui/popover";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { SidebarInset } from "../../components/ui/sidebar";
import { Toggle } from "../../components/ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import {
  buildSilanConversationSelectNav,
  type SilanSearch,
} from "../../components/silan/SilanConversation.logic";
import {
  resolveSilanRightPanelOpenAction,
  SILAN_PINNED_TOPICS_STORAGE_KEY,
  togglePinnedTopicId,
} from "../../components/silan/SilanRightPanel.logic";
import { SilanRightPanelHost } from "../../components/silan/SilanRightPanelHost";
import { type TopicBotSummary } from "../../components/silan/SilanTopicDetailsCard";
import { SilanTopicsPopover } from "../../components/silan/SilanTopicsPopover";
import { resolveSilanConversationMount } from "../spaces/silanSpaces.logic";
import { projectSilanArtifacts } from "./stream/silanArtifactCard.logic";
import { classifySilanWork, type WorkAvatarState } from "./thinking/WorkApproval.logic";
import {
  emptyNotes,
  emptyNotesListInput,
  emptyWorksQuery,
  noCapability,
  noRoster,
  noSilanState,
  panelAvailable,
  PinnedTopicIdsSchema,
  topicCandidateMemoryParams,
} from "./state";
import { SilanEnvironmentView } from "./SilanEnvironmentView";
import { SilanForkOriginRow } from "./SilanForkOriginRow";
import { SilanStatus } from "./SilanStatus";
import { SilanTopicTitle } from "./SilanTopicTitle";

export function SilanConversation({
  search,
  workspace,
}: {
  readonly search: SilanSearch;
  readonly workspace?: ReactNode;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const router = useRouter();
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const { environments } = useEnvironments();
  const id = selection.status === "select-environment" ? null : selection.environmentId;
  const selectedEnvironmentKnown = environments.some(
    (environment) => environment.environmentId === id,
  );
  const select = (
    environmentId: EnvironmentId,
    conversationId?: SilanConversationId,
    options?: {
      readonly replace?: boolean;
      readonly pinEnvironment?: boolean;
      readonly focusMessageId?: SilanMessageId;
      readonly focusRunId?: SilanRunId;
    },
  ) => {
    const nav = buildSilanConversationSelectNav({
      currentExplicitEnvironmentId: search.environmentId,
      targetEnvironmentId: environmentId,
      conversationId,
      focusMessageId: options?.focusMessageId,
      focusRunId: options?.focusRunId,
      replace: options?.replace,
      pinEnvironment: options?.pinEnvironment ?? selection.status === "select-environment",
    });
    rememberSilanRouteSelection({
      explicitEnvironmentId: nav.rememberedExplicitEnvironmentId,
      resolvedEnvironmentId: environmentId,
      conversationId,
    });
    return navigate({
      to: nav.to,
      search: nav.search,
      ...(nav.replace ? { replace: true } : {}),
    });
  };

  const [canvasStore] = useState(() => createChatCanvasStore());
  const [topicDetailsPopoverHandle] = useState(() => PopoverCreateHandle());
  const topicDetailsAnchorRef = useRef<HTMLElement | null>(null);
  const [pinnedTopicIds, setPinnedTopicIds] = useLocalStorage(
    SILAN_PINNED_TOPICS_STORAGE_KEY,
    [],
    PinnedTopicIdsSchema,
  );
  const notesSupported = useAtomValue(id === null ? noCapability : silan.notesCapability(id));
  const notePanelState = useRightPanelStore((state) =>
    id === null ? null : (state.silanNotesByEnvironment[id] ?? null),
  );
  const noteReference = notePanelState?.reference ?? null;

  const hostRef = id !== null ? silanTopicPanelRef(id, search.conversationId ?? null) : null;
  const rightPanelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, hostRef),
  );
  const topicDetailsInlineOpen = useRightPanelStore((state) =>
    hostRef
      ? selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, hostRef, "inline")
      : false,
  );
  const topicDetailsPopoverOpen = useRightPanelStore((state) =>
    hostRef
      ? selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, hostRef, "popover")
      : false,
  );
  const canvasDetailsCardMode = useStore(
    canvasStore,
    (s) =>
      resolveChatCanvasModel({
        measurements: s.measurements,
        detailsCardMeasurement: s.detailsCardMeasurement,
        threadRef: search.conversationId ? hostRef : null,
        preview: null,
        detailsCardInlineOpen: topicDetailsInlineOpen,
      }).detailsCardMode,
  );
  const detailsCardMode = rightPanelState.isOpen ? "popover" : canvasDetailsCardMode;
  const topicDetailsOpen =
    detailsCardMode === "inline" ? topicDetailsInlineOpen : topicDetailsPopoverOpen;
  const [topicsPopoverOpen, setTopicsPopoverOpen] = useState(false);
  const [prevTopicDetailsOpen, setPrevTopicDetailsOpen] = useState(topicDetailsOpen);
  if (prevTopicDetailsOpen !== topicDetailsOpen) {
    setPrevTopicDetailsOpen(topicDetailsOpen);
    if (topicDetailsOpen && topicsPopoverOpen) {
      setTopicsPopoverOpen(false);
    }
  }

  const { spaces: envSpaces, mountableProjects } = useSilanSpacesState(id);
  const workSupported = useAtomValue(id === null ? noCapability : silan.workCapability(id));
  const topicWorksResult = useAtomValue(
    id !== null && workSupported && search.conversationId
      ? silan.workAtom(id, search.conversationId)
      : emptyWorksQuery,
  );
  const topicWorks = AsyncResult.isSuccess(topicWorksResult) ? topicWorksResult.value.works : [];
  const botRosterResult = useAtomValue(id === null ? noRoster : silan.botRosterAtom(id));
  const botRoster = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value : null;
  const silanEnvState = useAtomValue(id === null ? noSilanState : silan.stateAtom(id));
  const listQuery = useEnvironmentQuery(
    id !== null && selection.status === "ready" ? silan.listAtom(id) : null,
  );
  const topNotesQuery = useEnvironmentQuery(
    id !== null && selection.status === "ready" && notesSupported
      ? silan.notes.list({ environmentId: id, input: emptyNotesListInput })
      : null,
  );
  const loadMoreConversations = useAtomCommand(silan.loadMoreConversations);
  const topNotes = topNotesQuery.data?.pages ?? emptyNotes;
  const defaultNotePageId = notePanelState?.pageId ?? topNotes[0]?.id ?? null;

  const openNoteInPanel = useStableCallback((pageId?: SilanWorkObjectId, title?: string) => {
    if (!hostRef || !id) return;
    const targetPageId = pageId ?? defaultNotePageId;
    if (targetPageId) {
      const resolvedTitle =
        title ?? topNotes.find((item) => item.id === targetPageId)?.title?.trim();
      useRightPanelStore.getState().openSilanNote(hostRef, {
        pageId: targetPageId,
        ...(resolvedTitle ? { title: resolvedTitle } : {}),
      });
      return;
    }
    void navigate({
      to: "/notes",
      search: { environmentId: id },
    });
  });

  const openWorkInPanel = useStableCallback((work: SilanWork, subtab?: SilanWorkSubtab) => {
    if (!hostRef) return;
    const bot = work.botId
      ? botRoster?.bots.find((candidate) => candidate.id === work.botId)
      : undefined;
    useRightPanelStore.getState().openSilanWork(hostRef, {
      workKey: work.id,
      workId: work.id,
      conversationId: work.conversationId,
      threadId: work.delegation?.threadId,
      botId: work.botId,
      avatarSeed: bot?.avatar.seed,
      title: work.title,
      ...(subtab ? { subtab } : {}),
    });
  });

  const handleToggleRightPanel = useStableCallback(() => {
    if (!hostRef) return;
    const store = useRightPanelStore.getState();
    if (rightPanelState.isOpen) {
      store.setMaximized(hostRef, false);
      store.close(hostRef);
      return;
    }
    const action = resolveSilanRightPanelOpenAction({
      surfaceCount: rightPanelState.surfaces.length,
      hasAssociatedWork: topicWorks.length > 0,
    });
    if (action === "open-work" && topicWorks[0]) {
      openWorkInPanel(topicWorks[0]);
      return;
    }
    store.show(hostRef);
  });

  const currentConversation = search.conversationId
    ? (silanEnvState?.details.get(search.conversationId)?.conversation ??
      silanEnvState?.conversations.find((c) => c.id === search.conversationId) ??
      null)
    : null;
  const forkSourceId = currentConversation?.forkedFrom?.conversationId ?? null;
  const cachedForkSourceConversation = forkSourceId
    ? (silanEnvState?.details.get(forkSourceId)?.conversation ??
      silanEnvState?.conversations.find((c) => c.id === forkSourceId) ??
      null)
    : null;
  const envSpacesById = new Map(envSpaces.map((sp) => [sp.id, sp] as const));
  const effectiveSpaceId = currentConversation?.spaceId ?? search.spaceId ?? null;
  const currentSpace = effectiveSpaceId
    ? (envSpaces.find((sp) => sp.id === effectiveSpaceId) ?? null)
    : null;

  const inferredProjectId = (() => {
    for (const work of topicWorks) {
      if (work.projectId) return work.projectId;
      if (work.resource.kind === "projectWorktree") return work.resource.projectId;
    }
    const activeMount = resolveSilanConversationMount(
      currentSpace?.mounts,
      currentConversation?.mountId ?? null,
    );
    if (activeMount) return activeMount.projectId;
    return null;
  })();
  const selectedProject = (() => {
    if (inferredProjectId === null) return null;
    for (const space of envSpaces) {
      const mount = space.mounts.find((m) => m.projectId === inferredProjectId);
      if (mount && mount.workspaceRoot !== null) {
        return {
          id: mount.projectId,
          title: mount.label ?? mount.repoTitle ?? mount.workspaceRoot,
          workspaceRoot: mount.workspaceRoot,
        };
      }
    }
    const mountable = mountableProjects.find((p) => p.projectId === inferredProjectId);
    if (mountable) {
      return {
        id: mountable.projectId,
        title: mountable.title,
        workspaceRoot: mountable.workspaceRoot,
      };
    }
    return null;
  })();

  const activeGroup =
    botRoster && search.conversationId
      ? (botRoster.groups.find(
          (group) => group.conversationId === search.conversationId && group.lifecycle === "active",
        ) ?? null)
      : null;

  const topicBots: ReadonlyArray<TopicBotSummary> = (() => {
    if (!botRoster || !search.conversationId) return [];
    const seen = new Set<SilanBotId>();
    const items: TopicBotSummary[] = [];
    for (const work of topicWorks) {
      if (!work.botId || seen.has(work.botId)) continue;
      const entry = botRoster.bots.find((bot) => bot.id === work.botId);
      if (!entry) continue;
      seen.add(entry.id);
      const classified = classifySilanWork(work, false);
      const state: WorkAvatarState =
        classified.surface.kind === "ask"
          ? "wait"
          : classified.surface.kind === "failure"
            ? "err"
            : classified.surface.kind === "row"
              ? classified.surface.avatar
              : "idle";
      const effective = resolveEffectiveBotRunner({
        bot: entry,
        runnerOverrides: botRoster.runnerOverrides,
        groupId: activeGroup?.id ?? null,
        conversationId: search.conversationId,
      });
      items.push({
        botId: entry.id,
        name: entry.name,
        headline: entry.activity.headline ?? work.title,
        state,
        avatar: {
          seed: entry.avatar.seed,
          title: entry.name,
          summary: entry.summary,
          runnerInstanceId: silanBotRunnerInstanceId(effective.runner),
        },
      });
    }
    for (const assignment of botRoster.threadAssignments) {
      if (assignment.conversationId !== search.conversationId || seen.has(assignment.botId)) {
        continue;
      }
      const entry = botRoster.bots.find((bot) => bot.id === assignment.botId);
      if (!entry) continue;
      seen.add(entry.id);
      const state: WorkAvatarState =
        entry.activity.state === "needsYou"
          ? "wait"
          : entry.activity.state === "working" || entry.activity.state === "thinking"
            ? "work"
            : entry.activity.state === "failed"
              ? "err"
              : "idle";
      const effective = resolveEffectiveBotRunner({
        bot: entry,
        runnerOverrides: botRoster.runnerOverrides,
        groupId: activeGroup?.id ?? null,
        conversationId: search.conversationId,
      });
      items.push({
        botId: entry.id,
        name: entry.name,
        headline: assignment.headline ?? entry.activity.headline ?? entry.summary,
        state,
        avatar: {
          seed: entry.avatar.seed,
          title: entry.name,
          summary: entry.summary,
          runnerInstanceId: silanBotRunnerInstanceId(effective.runner),
        },
      });
    }
    for (const override of botRoster.runnerOverrides ?? []) {
      const matchesConversation =
        override.scope.kind === "conversation" &&
        override.scope.conversationId === search.conversationId;
      const matchesGroup =
        activeGroup !== null &&
        override.scope.kind === "group" &&
        override.scope.groupId === activeGroup.id;
      if ((!matchesConversation && !matchesGroup) || seen.has(override.botId)) continue;
      const entry = botRoster.bots.find((bot) => bot.id === override.botId);
      if (!entry) continue;
      seen.add(entry.id);
      items.push({
        botId: entry.id,
        name: entry.name,
        headline: entry.activity.headline ?? entry.summary,
        state:
          entry.activity.state === "needsYou"
            ? "wait"
            : entry.activity.state === "working" || entry.activity.state === "thinking"
              ? "work"
              : entry.activity.state === "failed"
                ? "err"
                : "idle",
        avatar: {
          seed: entry.avatar.seed,
          title: entry.name,
          summary: entry.summary,
          runnerInstanceId: silanBotRunnerInstanceId(override.runner),
        },
      });
    }
    return items.slice(0, 4);
  })();

  const panel = useAtomValue(silanActivePanelAtom);
  const canViewMemory = useAtomValue(id === null ? noCapability : silan.memoryCapability(id));
  const canViewUnderstanding = useAtomValue(
    id === null ? noCapability : silan.understandingCapability(id),
  );
  const candidateMemoriesQuery = useEnvironmentQuery(
    id !== null && selection.status === "ready" && canViewMemory && search.conversationId
      ? silan.memoryEntriesAtom(id, topicCandidateMemoryParams(search.conversationId))
      : null,
  );
  const topicNeedsReview =
    (candidateMemoriesQuery.data?.entries.length ?? 0) > 0 ||
    projectSilanArtifacts(topicWorks).some((artifact) => artifact.mergeState === "ready");

  const isTopicPinned = search.conversationId
    ? pinnedTopicIds.includes(search.conversationId)
    : false;

  const togglePinTopic = (conversationId: SilanConversationId) => {
    setPinnedTopicIds((prev) => togglePinnedTopicId(prev, conversationId));
  };

  const topicToggleButton = (
    <Toggle
      variant="ghost"
      size="sm"
      pressed={topicDetailsOpen}
      onClick={() => {
        if (topicsPopoverOpen) setTopicsPopoverOpen(false);
      }}
      onPressedChange={
        detailsCardMode === "popover"
          ? undefined
          : () => {
              setTopicsPopoverOpen(false);
              if (hostRef) useRightPanelStore.getState().toggleThreadPanel(hostRef, "inline");
            }
      }
      aria-label={gt("This topic")}
      data-testid="silan-topic-details-trigger"
      data-attention={topicNeedsReview ? "" : undefined}
    >
      <SquareMenuIcon className="size-4" />
      {topicNeedsReview ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute end-1 top-1 size-[5.5px] rounded-full bg-silan-ochre ring-2 ring-background"
        />
      ) : null}
    </Toggle>
  );

  return (
    <>
      <SidebarInset
        aria-label="Silan"
        role="main"
        className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
      >
        <WorkspacePageHeader
          ref={topicDetailsAnchorRef}
          electron={isElectron}
          className="border-b border-border"
        >
          <SilanTopicTitle
            environmentId={id}
            explicitEnvironmentId={search.environmentId}
            conversationId={search.conversationId}
            draftSpaceId={search.spaceId ?? null}
            pinned={isTopicPinned}
            onTogglePin={
              search.conversationId ? () => togglePinTopic(search.conversationId!) : undefined
            }
            onStartGroup={() => {
              if (id !== null) {
                rememberSilanRouteSelection({
                  explicitEnvironmentId: search.environmentId,
                  resolvedEnvironmentId: id,
                  conversationId: search.conversationId,
                });
              }
              navigateToSilanCompanion(
                router,
                { kind: "botHub", flow: "group" },
                search.environmentId,
              );
            }}
          />
          {selection.status === "select-environment" && environments.length > 0 ? (
            <div className="[-webkit-app-region:no-drag] flex min-w-0 items-center gap-1">
              <Select
                items={environments.map((environment) => ({
                  value: environment.environmentId,
                  label: environment.label,
                }))}
                value={selectedEnvironmentKnown ? id : null}
                onValueChange={(value) => {
                  if (value !== null) {
                    setSilanActivePanel(null);
                    void select(value);
                  }
                }}
              >
                <SelectTrigger size="sm" variant="ghost" aria-label={gt("Computer")}>
                  <SelectValue placeholder={gt("Switch computer")} />
                </SelectTrigger>
                <SelectPopup>
                  {environments.map((environment) => (
                    <SelectItem key={environment.environmentId} value={environment.environmentId}>
                      {environment.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : null}
          {id !== null && panelAvailable(selection.status) ? (
            <div className="[-webkit-app-region:no-drag] ms-auto flex shrink-0 items-center gap-1">
              {topicBots.length > 0 ? (
                <div className="me-1.5 inline-flex items-center">
                  {topicBots.map((bot, idx) => (
                    <Tooltip key={bot.botId}>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            aria-label={`${bot.name} · ${bot.headline}`}
                            data-silan-cutout="canvas"
                            className={cn(
                              "inline-flex cursor-pointer rounded-full focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring outline-none",
                              idx > 0 && "-ms-1.5",
                            )}
                            onClick={() => {
                              rememberSilanRouteSelection({
                                explicitEnvironmentId: search.environmentId,
                                resolvedEnvironmentId: id,
                                conversationId: search.conversationId,
                              });
                              navigateToSilanCompanion(
                                router,
                                { kind: "bot", botId: bot.botId },
                                search.environmentId,
                              );
                            }}
                          >
                            <SilanCompanionAvatar
                              avatar={bot.avatar}
                              state={bot.state}
                              diameterPx={20}
                            />
                          </button>
                        }
                      />
                      <TooltipPopup side="bottom">
                        {bot.name} · {bot.headline}
                      </TooltipPopup>
                    </Tooltip>
                  ))}
                </div>
              ) : null}
              {selection.status === "ready" && search.conversationId ? (
                <Tooltip>
                  <TooltipTrigger render={<span className="inline-flex" />}>
                    {detailsCardMode === "popover" ? (
                      <PopoverTrigger
                        handle={topicDetailsPopoverHandle}
                        render={topicToggleButton}
                      />
                    ) : (
                      topicToggleButton
                    )}
                  </TooltipTrigger>
                  <TooltipPopup side="bottom">{gt("This topic")}</TooltipPopup>
                </Tooltip>
              ) : null}
              {selection.status === "ready" ? (
                <SilanTopicsPopover
                  open={topicsPopoverOpen}
                  onOpenChange={(nextOpen) => {
                    setTopicsPopoverOpen(nextOpen);
                    if (nextOpen && hostRef) {
                      const store = useRightPanelStore.getState();
                      store.setThreadPanelOpen(hostRef, "inline", false);
                      store.setThreadPanelOpen(hostRef, "popover", false);
                    }
                  }}
                  environmentId={id}
                  activeConversationId={search.conversationId ?? null}
                  conversations={silanEnvState?.conversations ?? []}
                  pinnedIds={pinnedTopicIds}
                  onTogglePin={togglePinTopic}
                  hasMore={Boolean(silanEnvState?.conversationCursor)}
                  loading={
                    silanEnvState?.conversationCursor === undefined && listQuery.error === null
                  }
                  error={listQuery.error !== null}
                  onRetry={listQuery.refresh}
                  onLoadMore={() => {
                    void loadMoreConversations({ environmentId: id, input: undefined });
                  }}
                  onSelectTopic={(conversationId) => {
                    void select(id, conversationId);
                  }}
                  onNewTopic={() => {
                    void select(id);
                  }}
                />
              ) : null}
              <Tooltip>
                <TooltipTrigger render={<span className="inline-flex" />}>
                  <Toggle
                    variant="ghost"
                    size="sm"
                    pressed={rightPanelState.isOpen}
                    onPressedChange={handleToggleRightPanel}
                    aria-label={gt("Toggle right panel")}
                    data-right-panel-toggle=""
                  >
                    <PanelRightIcon className="size-4" />
                  </Toggle>
                </TooltipTrigger>
                <TooltipPopup side="bottom">{gt("Toggle right panel")}</TooltipPopup>
              </Tooltip>
            </div>
          ) : null}
        </WorkspacePageHeader>
        {id !== null && currentConversation?.forkedFrom ? (
          <SilanForkOriginRow
            conversation={currentConversation}
            cachedSourceConversation={cachedForkSourceConversation}
            spacesById={envSpacesById}
            onNavigateToOrigin={(origin) => {
              void select(id, origin.conversationId, {
                ...(origin.messageId === undefined ? {} : { focusMessageId: origin.messageId }),
                ...(origin.runId === undefined ? {} : { focusRunId: origin.runId }),
              });
            }}
          />
        ) : null}
        <div data-panel-animations="true" className="flex min-h-0 flex-1 overflow-hidden">
          {selection.status === "select-environment" ||
          selection.environmentId === null ||
          !hostRef ? (
            <SilanStatus status={selection.status === "ready" ? "loading" : selection.status} />
          ) : (
            <SilanEnvironmentView
              key={JSON.stringify([selection.environmentId, search.conversationId, search.spaceId])}
              selection={selection}
              environmentId={selection.environmentId}
              explicitEnvironmentId={search.environmentId}
              conversationId={search.conversationId ?? null}
              focusMessageId={search.focusMessageId}
              focusRunId={search.focusRunId}
              draftSpaceId={search.spaceId ?? null}
              hostRef={hostRef}
              canvasStore={canvasStore}
              topicDetailsAnchorRef={topicDetailsAnchorRef}
              topicDetailsPopoverHandle={topicDetailsPopoverHandle}
              detailsCardMode={detailsCardMode}
              forceDetailsPopover={rightPanelState.isOpen}
              select={select}
              memorySupported={canViewMemory}
              understandingSupported={canViewUnderstanding}
              notesSupported={notesSupported}
              noteReference={notesSupported ? noteReference : null}
              pinnedNoteId={notePanelState?.pageId ?? null}
              onOpenNotes={openNoteInPanel}
              onOpenWorkInPanel={openWorkInPanel}
              topicBots={topicBots}
              allBots={botRoster?.bots ?? []}
              runnerOverrides={botRoster?.runnerOverrides}
              activeGroup={activeGroup}
              workspaceRoot={selectedProject?.workspaceRoot}
            />
          )}
          {panel === null && !rightPanelState.isOpen ? workspace : null}
        </div>
      </SidebarInset>
      {selection.status !== "select-environment" && selection.environmentId !== null && hostRef ? (
        <SilanRightPanelHost
          hostRef={hostRef}
          environmentId={selection.environmentId}
          project={selectedProject}
          onAddSilanWork={topicWorks.length > 0 ? () => openWorkInPanel(topicWorks[0]!) : () => {}}
          silanWorkAvailable={topicWorks.length > 0}
          onAddSilanNote={notesSupported ? () => openNoteInPanel() : undefined}
          silanNoteAvailable={notesSupported}
          defaultNotePageId={defaultNotePageId}
        />
      ) : null}
    </>
  );
}
