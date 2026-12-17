import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  resolveSilanNowFeaturedBotId,
  resolveSilanSidebarBots,
  resolveSilanSidebarProjects,
  type SilanSidebarGroupRow,
  type SilanSidebarProjectChild,
} from "@t3tools/client-runtime/state/silan";
import type { SilanNotesEditor } from "@t3tools/client-runtime/state/silanNotes";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanBotId } from "@t3tools/contracts/silan/bots";
import {
  SilanWorkObjectId,
  type SilanConversation,
  type SilanConversationId,
} from "@t3tools/contracts/silan/domain";
import type { NotePage } from "@t3tools/notes/core/types";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { useGT, useLocale } from "gt-react";
import { useContext, useEffect, useState, useSyncExternalStore } from "react";

import {
  selectSetAsideSpaces,
  summarizeQuietSetAsideSpaces,
} from "../../components/settings/archivedItems.logic";
import { validateSilanNotesSearch } from "../../components/silan/SilanConversation.logic";
import { SILAN_PINNED_TOPICS_STORAGE_KEY } from "../../components/silan/SilanRightPanel.logic";
import { useSidebar } from "../../components/ui/sidebar";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import {
  selectThreadRightPanelState,
  silanTopicPanelRef,
  useRightPanelStore,
} from "../../rightPanelStore";
import { startNewSilanTopic } from "../../shortcuts/silanShortcutNavigation";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { resolveSilanForkSidebarHint } from "../chat/forkOrigin.logic";
import { SilanCreateSpaceDialog, useSilanSpacesState } from "../spaces";
import {
  partitionSilanSidebarSpacesAndTopics,
  resolveSilanSeedSpaceInitialTitle,
} from "../spaces/silanSpaces.logic";
import {
  navigateToSilanCompanion,
  parseActiveSilanCompanionRoute,
  parseActiveSilanSpaceId,
} from "./silanCompanionNavigation";
import { openSilanNote } from "./silanNavigation";
import {
  collectSilanSidebarPinnedItems,
  deriveSilanSidebarNotes,
  mergeSilanSidebarCompanions,
  partitionSilanSidebarCompanions,
} from "./silanSidebarSections.logic";
import {
  rememberSilanRouteSelection,
  setSilanActivePanel,
  useSilanShellEnvironmentState,
} from "./silanShellState";
import { SidebarBotsAndGroupsSection } from "./SidebarBotsAndGroupsSection";
import { SidebarSpacesSection } from "./SidebarSpacesSection";
import { useSidebarActions } from "./useSidebarActions";

const PinnedTopicIdsSchema = Schema.Array(Schema.String);
const validNoteObjectId = Schema.is(SilanWorkObjectId);
const noopSubscribe = () => () => undefined;

const EMPTY_NOTES_WORKSPACE: {
  readonly pages: Readonly<Record<string, NotePage>>;
} = {
  pages: {},
};

const EMPTY_NOTES_SNAPSHOT: Pick<
  ReturnType<SilanNotesEditor["getSnapshot"]>,
  "summaries" | "pendingSpaces"
> = {
  summaries: new Map(),
  pendingSpaces: new Map(),
};

const emptyConversationsStateAtom = Atom.make<{
  readonly conversations: ReadonlyArray<SilanConversation>;
  readonly details: ReadonlyMap<
    SilanConversationId,
    {
      readonly conversation: SilanConversation | null;
      readonly messages: ReadonlyArray<{ readonly content: string }>;
    }
  >;
}>({ conversations: [], details: new Map() });

const emptyBusyConversationsSetAtom = Atom.make<ReadonlySet<SilanConversationId>>(
  new Set<SilanConversationId>(),
);

const sidebarBusyConversationsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlySet<SilanConversationId> => {
    const conversations = get(silan.stateAtom(environmentId)).conversations;
    const busy = new Set<SilanConversationId>();
    for (const conversation of conversations) {
      if (get(silan.runBusy(environmentId)(conversation.id))) {
        busy.add(conversation.id);
      }
    }
    return busy;
  }),
);

export function SilanSidebarList() {
  const gt = useGT();
  const locale = useLocale();
  const isChinese = locale.toLowerCase().startsWith("zh");
  const navigate = useNavigate();
  const router = useRouter();
  const location = useLocation();
  const registry = useContext(RegistryContext);
  const { isMobile, setOpenMobile } = useSidebar();
  const {
    now,
    pathname,
    onSilanRoute,
    explicitEnvironmentId,
    environmentId,
    activeConversationId,
    selection,
    offline,
    projects,
    envThreads,
    works,
    botRoster,
    botRosterLoading,
    delegatedUnderParentKeys,
    nowState,
  } = useSilanShellEnvironmentState();
  const activeWorkThreadId = useRightPanelStore((state) => {
    if (!onSilanRoute || environmentId === null) return null;
    const panel = selectThreadRightPanelState(
      state.byThreadKey,
      silanTopicPanelRef(environmentId, activeConversationId ?? null),
    );
    if (!panel.isOpen) return null;
    const active = panel.surfaces.find((surface) => surface.id === panel.activeSurfaceId);
    return active?.kind === "silan-work" ? (active.threadId ?? null) : null;
  });

  const closeMobile = () => {
    if (isMobile) setOpenMobile(false);
  };

  const {
    canMutateSpace,
    canMutateBot,
    canMutateGroup,
    canStopBot,
    pendingSpaceRestoreKeys,
    collapsedSpaceRestoreKeys,
    retainedSetAsideSpaces,
    pendingActionKey,
    handleBotMutation,
    handleRestoreSetAsideSpace,
    handleStopGroupTasks,
    handleArchiveGroup,
  } = useSidebarActions({
    environmentId,
    explicitEnvironmentId,
    closeMobile,
  });

  const [toggledSpaceIds, setToggledSpaceIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const [pinnedCollapsed, setPinnedCollapsed] = useState(false);
  const [setAsideExpanded, setSetAsideExpanded] = useState(false);
  const [createSpaceOpen, setCreateSpaceOpen] = useState(false);
  const [createSpaceSeedConvId, setCreateSpaceSeedConvId] = useState<SilanConversationId | null>(
    null,
  );
  const [otherTopicsCollapsed, setOtherTopicsCollapsed] = useState(false);
  const [showAllOtherTopics, setShowAllOtherTopics] = useState(false);
  const [companionsCollapsed, setCompanionsCollapsed] = useState(false);
  const [showAllCompanions, setShowAllCompanions] = useState(false);
  const [pinnedTopicIds, setPinnedTopicIds] = useLocalStorage(
    SILAN_PINNED_TOPICS_STORAGE_KEY,
    [],
    PinnedTopicIdsSchema,
  );

  const {
    entries: spaceEntries,
    spaces,
    mountableProjects,
    mountSharingMap,
    createSpace,
    assignConversationToSpace,
    setSpaceStatus,
    updateSpaceMeta,
    isPending: spacesPending,
  } = useSilanSpacesState(environmentId);

  const envReady = environmentId !== null && selection.status === "ready";
  useEnvironmentQuery(envReady ? silan.listAtom(environmentId) : null);
  const silanConvState = useAtomValue(
    envReady ? silan.stateAtom(environmentId) : emptyConversationsStateAtom,
  );
  const busyConversationIds = useAtomValue(
    envReady ? sidebarBusyConversationsAtom(environmentId) : emptyBusyConversationsSetAtom,
  );

  const notesEditor =
    envReady && typeof silan.notes?.editor === "function"
      ? silan.notes.editor(registry, environmentId)
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads active note summaries from the external SilanNotesEditor store so pinned and space notes appear across routes
  useEffect(() => {
    if (!notesEditor || !envReady) return;
    void notesEditor.list(null, "active");
  }, [envReady, notesEditor]);

  const notesWorkspace = useSyncExternalStore(
    notesEditor ? notesEditor.subscribe : noopSubscribe,
    notesEditor ? notesEditor.getState : () => EMPTY_NOTES_WORKSPACE,
    notesEditor ? notesEditor.getState : () => EMPTY_NOTES_WORKSPACE,
  );
  const notesSnapshot = useSyncExternalStore(
    notesEditor ? notesEditor.subscribe : noopSubscribe,
    notesEditor ? notesEditor.getSnapshot : () => EMPTY_NOTES_SNAPSHOT,
    notesEditor ? notesEditor.getSnapshot : () => EMPTY_NOTES_SNAPSHOT,
  );

  const isNotesRoute = pathname === "/notes" || pathname.startsWith("/notes/");
  const urlNotePageId = isNotesRoute
    ? validateSilanNotesSearch(location.search as Record<string, unknown>).pageId
    : undefined;
  const panelNotePageId = useRightPanelStore((store) =>
    environmentId ? store.silanNotesByEnvironment[environmentId]?.pageId : undefined,
  );
  const activeNotePageId =
    urlNotePageId && validNoteObjectId(urlNotePageId)
      ? urlNotePageId
      : panelNotePageId && validNoteObjectId(panelNotePageId)
        ? panelNotePageId
        : null;

  const rememberCurrentSelection = () => {
    if (onSilanRoute || isNotesRoute) {
      rememberSilanRouteSelection({
        explicitEnvironmentId,
        resolvedEnvironmentId: environmentId,
        conversationId: activeConversationId,
      });
    }
  };

  const projectRows = resolveSilanSidebarProjects({
    now,
    offline,
    projects,
    threads: envThreads,
    works,
    ...(botRoster
      ? {
          bots: botRoster.bots,
          botDecisions: botRoster.pendingDecisions,
          projectGovernance: botRoster.projectGovernance,
          threadAssignments: botRoster.threadAssignments,
        }
      : {}),
    delegatedUnderParentKeys,
  });

  const { activeSpaces, settledSpaces, otherTopics } = partitionSilanSidebarSpacesAndTopics({
    spaces,
    conversations: silanConvState.conversations,
    pinnedTopicIds,
    busyConversationIds,
    projectRows,
    ...(botRoster ? { bots: botRoster.bots, groups: botRoster.groups } : {}),
  });

  const conversationById = new Map<SilanConversationId, SilanConversation>(
    silanConvState.conversations.map((conv) => [conv.id, conv] as const),
  );
  const formatForkSidebarTooltip = (conv: SilanConversation): string | undefined => {
    const sourceId = conv.forkedFrom?.conversationId;
    const cachedSource = sourceId
      ? (silanConvState.details.get(sourceId)?.conversation ??
        conversationById.get(sourceId) ??
        null)
      : null;
    const hint = resolveSilanForkSidebarHint(conv, cachedSource);
    if (!hint) return undefined;
    switch (hint.kind) {
      case "deleted":
        return gt("Forked from · Original topic deleted", {
          $context: "silan sidebar fork tooltip deleted",
        });
      case "inaccessible":
        return gt("Forked from · Original topic unavailable", {
          $context: "silan sidebar fork tooltip inaccessible",
        });
      case "title":
        return gt("Forked from · {title}", {
          title: hint.title ?? gt("Untitled topic"),
          $context: "silan sidebar fork tooltip",
        });
      case "fallback":
        return gt("Forked from · Original topic", {
          $context: "silan sidebar fork tooltip fallback",
        });
    }
  };

  const botSections = resolveSilanSidebarBots({
    offline,
    ...(botRoster
      ? {
          bots: botRoster.bots,
          categories: botRoster.categories,
          groups: botRoster.groups,
          pendingDecisions: botRoster.pendingDecisions,
        }
      : {}),
    projects,
    helpingOutCollapsed: false,
    searchQuery: "",
  });

  const activeCompanion = parseActiveSilanCompanionRoute(pathname);
  const activeSpaceId = parseActiveSilanSpaceId(pathname);
  const featuredNowBotId = resolveSilanNowFeaturedBotId(nowState);

  const toggleSpaceExpand = (spaceId: string) => {
    setToggledSpaceIds((prev) => {
      const next = new Set(prev);
      if (next.has(spaceId)) next.delete(spaceId);
      else next.add(spaceId);
      return next;
    });
  };

  const togglePinTopic = (conversationId: SilanConversationId) => {
    setPinnedTopicIds((prev) =>
      prev.includes(conversationId)
        ? prev.filter((id) => id !== conversationId)
        : [conversationId, ...prev],
    );
  };

  const goToSpace = (spaceId: string, dialog?: "mount" | "edit") => {
    rememberCurrentSelection();
    closeMobile();
    void navigate({
      to: "/spaces/$spaceId",
      params: { spaceId },
      search: {
        ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
        ...(dialog === undefined ? {} : { dialog }),
      },
    });
  };

  const handleOpenNote = (pageId: SilanWorkObjectId) => {
    if (environmentId === null) return;
    rememberCurrentSelection();
    closeMobile();
    setSilanActivePanel(null);
    void openSilanNote(navigate, {
      environmentId,
      explicitEnvironmentId,
      pageId,
    });
  };

  const startLooseTopic = () => {
    closeMobile();
    startNewSilanTopic(router);
  };

  const openTopicConversation = (conversationId: SilanConversationId) => {
    closeMobile();
    setSilanActivePanel(null);
    rememberSilanRouteSelection({
      explicitEnvironmentId,
      resolvedEnvironmentId: environmentId,
      conversationId,
    });
    void navigate({
      to: "/silan",
      search: {
        ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
        conversationId,
      },
    });
  };

  const handleChildJump = (child: SilanSidebarProjectChild) => {
    rememberCurrentSelection();
    closeMobile();
    if (child.jump.kind === "thread") {
      if (environmentId === null) return;
      const conversationId = child.jump.conversationId ?? activeConversationId;
      if (conversationId !== undefined) {
        rememberSilanRouteSelection({
          explicitEnvironmentId,
          resolvedEnvironmentId: environmentId,
          conversationId,
        });
      }
      useRightPanelStore
        .getState()
        .openSilanWork(silanTopicPanelRef(environmentId, conversationId ?? null), {
          workKey: `thread:${child.jump.threadId}`,
          threadId: child.jump.threadId,
          conversationId,
          title: child.title,
        });
      void navigate({
        to: "/silan",
        search: {
          ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
          ...(conversationId === undefined ? {} : { conversationId }),
        },
      });
      return;
    }
    if (child.jump.kind === "conversation") {
      setSilanActivePanel(null);
      rememberSilanRouteSelection({
        explicitEnvironmentId,
        resolvedEnvironmentId: environmentId,
        conversationId: child.jump.conversationId,
      });
      void navigate({
        to: "/silan",
        search: {
          ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
          conversationId: child.jump.conversationId,
        },
      });
      return;
    }
    navigateToSilanCompanion(
      router,
      { kind: "bot", botId: child.jump.botId },
      explicitEnvironmentId,
    );
  };

  const goToBotHub = (flow: "create" | "draft" | "group", withBotId?: SilanBotId) => {
    rememberCurrentSelection();
    closeMobile();
    navigateToSilanCompanion(
      router,
      {
        kind: "botHub",
        flow,
        ...(withBotId === undefined ? {} : { withBotId }),
      },
      explicitEnvironmentId,
    );
  };

  const goToBot = (botId: SilanBotId, dialog?: "keep" | "rename" | "assign") => {
    rememberCurrentSelection();
    closeMobile();
    navigateToSilanCompanion(
      router,
      {
        kind: "bot",
        botId,
        ...(dialog === undefined ? {} : { dialog }),
      },
      explicitEnvironmentId,
    );
  };

  const goToGroup = (
    groupId: SilanSidebarGroupRow["id"],
    options?: {
      readonly panel?: "manage";
      readonly dialog?: "dissolve" | "addMember" | "rename" | "transferLead";
    },
  ) => {
    rememberCurrentSelection();
    closeMobile();
    navigateToSilanCompanion(
      router,
      {
        kind: "group",
        groupId,
        ...(options?.panel === undefined ? {} : { panel: options.panel }),
        ...(options?.dialog === undefined ? {} : { dialog: options.dialog }),
      },
      explicitEnvironmentId,
    );
  };

  const sidebarPinLabel = gt("Pin", { $context: "silan sidebar pin" });
  const sidebarUnpinLabel = gt("Unpin", { $context: "silan sidebar pin" });
  const groupMetaById = new Map(
    (botRoster?.groups ?? []).map((grp) => [
      grp.id,
      {
        spaceId: grp.spaceId ?? null,
        participantCount: grp.members.length + (grp.lead.kind === "silan" ? 1 : 0),
      },
    ]),
  );
  const groupBadgeWord = gt("Group", { $context: "silan group breadcrumb" });

  const visibleSpaceRows = [...activeSpaces, ...settledSpaces];
  const spacesLoading = spacesPending || selection.status === "loading";
  const liveSetAsideSpaces =
    environmentId === null
      ? []
      : selectSetAsideSpaces([
          {
            environmentId,
            environmentLabel: "",
            entries: spaceEntries,
          },
        ]);
  const displayedSetAsideSpaces = (() => {
    const liveKeys = new Set(liveSetAsideSpaces.map((row) => row.key));
    const retained = [...retainedSetAsideSpaces.values()].filter((row) => !liveKeys.has(row.key));
    return [...liveSetAsideSpaces, ...retained].toSorted(
      (left, right) =>
        right.space.updatedAt.localeCompare(left.space.updatedAt) ||
        right.space.id.localeCompare(left.space.id),
    );
  })();
  const setAsideSummary = summarizeQuietSetAsideSpaces({
    spaceKeys: displayedSetAsideSpaces.map((row) => row.key),
    collapsedKeys: collapsedSpaceRestoreKeys,
    retainedCount: retainedSetAsideSpaces.size,
  });

  const validVisibleSpaceIds = new Set<string>(visibleSpaceRows.map((s) => s.id));
  const groupSpaceIdById = new Map<string, string | null>(
    (botRoster?.groups ?? []).map((grp) => [grp.id, grp.spaceId ?? null]),
  );
  const { spaceGroupsBySpaceId, standaloneGroups, temporaryBots } = partitionSilanSidebarCompanions(
    {
      helpingItems: botSections.helpingOut?.items ?? [],
      groupSpaceIdById,
      visibleSpaceIds: validVisibleSpaceIds,
    },
  );

  const categoryBots = botSections.categories.flatMap((c) => c.bots);
  const allSidebarBots = [...temporaryBots, ...categoryBots];
  const waitingBotCount = allSidebarBots.filter(
    (b) => b.ringState === "wait" || b.ringState === "err",
  ).length;
  const companionEntries = mergeSilanSidebarCompanions({
    standaloneGroups,
    temporaryBots,
    categoryBots,
  });

  const { pinnedNotes, bySpaceId: spaceNotesBySpaceId } = deriveSilanSidebarNotes({
    pages: notesWorkspace.pages,
    summaries: notesSnapshot.summaries,
    pendingSpaces: notesSnapshot.pendingSpaces,
  });

  const groupConversationIds = new Set<SilanConversationId>(
    (botRoster?.groups ?? []).flatMap((grp) => (grp.conversationId ? [grp.conversationId] : [])),
  );
  const pinnedItems = collectSilanSidebarPinnedItems({
    conversations: silanConvState.conversations,
    pinnedTopicIds,
    busyConversationIds,
    groupConversationIds,
    pinnedNotes,
    bots: allSidebarBots,
  });
  const pinnedTopicIdSet = new Set(pinnedTopicIds);

  const defaultTopicLimit = isMobile ? 3 : 6;
  const shownOtherTopics = showAllOtherTopics
    ? otherTopics
    : otherTopics.slice(0, defaultTopicLimit);

  return (
    <div data-silan-sidebar-list="" className={cn("flex flex-col", offline && "opacity-45")}>
      <SidebarSpacesSection
        activeWorkThreadId={activeWorkThreadId}
        onSilanRoute={onSilanRoute}
        isNotesRoute={isNotesRoute}
        isMobile={isMobile}
        isChinese={isChinese}
        activeSpaceId={activeSpaceId}
        activeConversationId={activeConversationId}
        activeNotePageId={activeNotePageId}
        activeCompanion={activeCompanion}
        pinnedItems={pinnedItems}
        pinnedCollapsed={pinnedCollapsed}
        pinnedTopicIdSet={pinnedTopicIdSet}
        visibleSpaceRows={visibleSpaceRows}
        spacesLoading={spacesLoading}
        spaceGroupsBySpaceId={spaceGroupsBySpaceId}
        spaceNotesBySpaceId={spaceNotesBySpaceId}
        groupMetaById={groupMetaById}
        toggledSpaceIds={toggledSpaceIds}
        conversationById={conversationById}
        conversationDetails={silanConvState.details}
        formatForkSidebarTooltip={formatForkSidebarTooltip}
        setAsideSummary={setAsideSummary}
        setAsideExpanded={setAsideExpanded}
        displayedSetAsideSpaces={displayedSetAsideSpaces}
        collapsedSpaceRestoreKeys={collapsedSpaceRestoreKeys}
        pendingSpaceRestoreKeys={pendingSpaceRestoreKeys}
        canMutateSpace={canMutateSpace}
        otherTopics={otherTopics}
        shownOtherTopics={shownOtherTopics}
        defaultTopicLimit={defaultTopicLimit}
        otherTopicsCollapsed={otherTopicsCollapsed}
        showAllOtherTopics={showAllOtherTopics}
        sidebarPinLabel={sidebarPinLabel}
        sidebarUnpinLabel={sidebarUnpinLabel}
        groupBadgeWord={groupBadgeWord}
        onTogglePinnedCollapsed={() => setPinnedCollapsed((prev) => !prev)}
        onTogglePinTopic={togglePinTopic}
        onOpenNote={handleOpenNote}
        onGoToBot={(botId) => goToBot(botId)}
        onOpenNewSpace={(seedConvId) => {
          setCreateSpaceSeedConvId(seedConvId);
          setCreateSpaceOpen(true);
        }}
        onToggleSpaceExpand={toggleSpaceExpand}
        onGoToSpace={goToSpace}
        onGoToGroup={(groupId) => goToGroup(groupId)}
        onUpdateSpaceMeta={updateSpaceMeta}
        onSetSpaceStatus={setSpaceStatus}
        onChildJump={handleChildJump}
        onToggleSetAsideExpanded={() => setSetAsideExpanded((prev) => !prev)}
        onRestoreSetAsideSpace={handleRestoreSetAsideSpace}
        onToggleOtherTopicsCollapsed={() => setOtherTopicsCollapsed((prev) => !prev)}
        onToggleShowAllOtherTopics={() => setShowAllOtherTopics((prev) => !prev)}
        onStartLooseTopic={startLooseTopic}
        onOpenTopicConversation={openTopicConversation}
        onAssignConversationToSpace={assignConversationToSpace}
      />

      {createSpaceOpen ? (
        <SilanCreateSpaceDialog
          open={createSpaceOpen}
          onOpenChange={(open) => {
            setCreateSpaceOpen(open);
            if (!open) setCreateSpaceSeedConvId(null);
          }}
          initialTitle={resolveSilanSeedSpaceInitialTitle(
            silanConvState.conversations,
            createSpaceSeedConvId,
          )}
          mountableProjects={mountableProjects}
          mountSharingMap={mountSharingMap}
          onSubmit={async (values) => {
            const result = await createSpace({
              title: values.title,
              goal: values.goal,
              mountProjectIds: values.mountProjectIds,
              localMounts: values.localMounts,
              ...(createSpaceSeedConvId ? { conversationIds: [createSpaceSeedConvId] } : {}),
            });
            if (!result.ok) return result;
            goToSpace(result.spaceId);
            return { ok: true };
          }}
        />
      ) : null}

      <SidebarBotsAndGroupsSection
        activeCompanion={activeCompanion}
        featuredNowBotId={featuredNowBotId}
        botRosterLoading={botRosterLoading}
        companionEntries={companionEntries}
        waitingBotCount={waitingBotCount}
        groupMetaById={groupMetaById}
        companionsCollapsed={companionsCollapsed}
        showAllCompanions={showAllCompanions}
        pendingActionKey={pendingActionKey}
        canMutateBot={canMutateBot}
        canMutateGroup={canMutateGroup}
        canStopBot={canStopBot}
        sidebarPinLabel={sidebarPinLabel}
        sidebarUnpinLabel={sidebarUnpinLabel}
        groupBadgeWord={groupBadgeWord}
        onToggleCompanionsCollapsed={() => setCompanionsCollapsed((prev) => !prev)}
        onToggleShowAllCompanions={() => setShowAllCompanions((prev) => !prev)}
        onGoToBotHub={goToBotHub}
        onGoToBot={goToBot}
        onGoToGroup={goToGroup}
        onBotMutation={handleBotMutation}
        onStopGroupTasks={handleStopGroupTasks}
        onArchiveGroup={handleArchiveGroup}
      />
    </div>
  );
}
