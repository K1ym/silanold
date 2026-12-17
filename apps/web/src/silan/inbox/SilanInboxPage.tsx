import { useAtomValue } from "@effect/atom-react";
import {
  resolveSilanSurfaceGate,
  selectPendingSilanCredentialRequests,
} from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type {
  SilanCredentialRequestRecord,
  SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { PanelRightIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { SilanPaper } from "../../components/silan/SilanPaper";
import { SilanRightPanelHost } from "../../components/silan/SilanRightPanelHost";
import { ScrollArea } from "../../components/ui/scroll-area";
import { SidebarInset } from "../../components/ui/sidebar";
import { Toggle } from "../../components/ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import {
  selectThreadRightPanelState,
  silanInboxPanelRef,
  useRightPanelStore,
} from "../../rightPanelStore";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { useSilanBotWorkspace } from "../bots/botOperations";
import { silanMemoryEntriesQueryAtom, silanOwnerWorkQueryAtom } from "../her/silanHerQueries";
import { openSilanNote } from "../shell/silanNavigation";
import {
  rememberSilanRouteSelection,
  silanEnvironmentSelectionAtom,
  useMinuteNow,
} from "../shell/silanShellState";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";
import { SilanInboxBatchBar } from "./SilanInboxBatchBar";
import { SilanInboxCardItem } from "./SilanInboxCardItem";
import { SilanInboxCalmEmptyState, SilanInboxFooterStrip } from "./SilanInboxEmptyAndFooter";
import {
  parseSilanInboxSpaceFilter,
  projectSilanInboxView,
  resolveSilanInboxCardShortcutButtons,
  resolveSilanInboxKeyboardAction,
  stepSilanInboxSelection,
  type SilanInboxCard,
  type SilanInboxCategory,
  type SilanInboxSearch,
  type SilanInboxSourceLink,
} from "./silanInbox.logic";
import { formatInboxKindLabel } from "./silanInboxLabels";
import { useSilanInboxActions } from "./useSilanInboxActions";
import { useSilanInboxBatch } from "./useSilanInboxBatch";
import "./silanInbox.css";

const noCapability = Atom.make(false);
const emptyCredentialRequestsAtom = Atom.make<ReadonlyArray<SilanCredentialRequestRecord>>([]);
const emptyCredentialsAtom = Atom.make(
  AsyncResult.initial<{ readonly credentials: ReadonlyArray<SilanCredentialSummary> }, never>(),
);

export function SilanInboxPage({ search }: { readonly search: SilanInboxSearch }) {
  const gt = useGT();
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const workSupported = useAtomValue(
    environmentId === null ? noCapability : silan.workCapability(environmentId),
  );
  const gate = resolveSilanSurfaceGate(selection, workSupported);
  const unavailableMessage =
    gate === "select-environment"
      ? gt("Choose a computer for Silan.")
      : gate === "connecting"
        ? gt("Connecting to Silan…")
        : gate === "no-computer"
          ? gt("No computer connected", { $context: "silan unconnected capsule" })
          : gate === "unavailable"
            ? gt("Pending items are not available on this computer.")
            : null;
  if (unavailableMessage !== null || environmentId === null) {
    const inboxTitle = gt("Pending", { $context: "silan inbox page title" });
    return (
      <SidebarInset
        role="main"
        aria-label={gt("Pending", { $context: "silan inbox page main label" })}
        className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
      >
        <WorkspacePageHeader electron={isElectron}>
          <h1 className="min-w-0 truncate text-sm font-medium">{inboxTitle}</h1>
        </WorkspacePageHeader>
        <div className="flex flex-1 items-center justify-center overflow-auto scrollbar-gutter-both">
          <SilanPaper
            width="note"
            className="mx-auto flex w-full max-w-165 flex-col items-center gap-3 px-6 text-center sm:px-12 lg:px-16"
          >
            <p className="text-sm text-muted-foreground">{unavailableMessage}</p>
          </SilanPaper>
        </div>
      </SidebarInset>
    );
  }

  return (
    <SilanInboxConnectedView
      key={environmentId}
      environmentId={environmentId}
      explicitEnvironmentId={search.environmentId}
      search={search}
    />
  );
}

function SilanInboxConnectedView({
  environmentId,
  explicitEnvironmentId,
  search,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly search: SilanInboxSearch;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const timestampFormat = useEnvironmentSettings(environmentId, (s) => s.timestampFormat);
  const { environments } = useEnvironments();
  const now = useMinuteNow();

  const memorySupported = useAtomValue(silan.memoryCapability(environmentId));
  const notesSupported = useAtomValue(silan.notesCapability(environmentId));
  const spacesSupported = useAtomValue(
    typeof silan.spacesCapability === "function"
      ? silan.spacesCapability(environmentId)
      : noCapability,
  );

  useEnvironmentQuery(silan.listAtom(environmentId));
  const silanEnvState = useAtomValue(silan.stateAtom(environmentId));
  const environmentWorks = useAtomValue(silan.environmentWorksAtom(environmentId));
  const syncedPendingCredentialRequests = useAtomValue(
    typeof silan.pendingCredentialRequestsAtom === "function"
      ? silan.pendingCredentialRequestsAtom(environmentId)
      : emptyCredentialRequestsAtom,
  );
  const credentialsResult = useAtomValue(
    typeof silan.credentialsAtom === "function"
      ? silan.credentialsAtom(environmentId)
      : emptyCredentialsAtom,
  );
  const credentials = AsyncResult.isSuccess(credentialsResult)
    ? credentialsResult.value.credentials
    : [];

  const mountableProjectsQuery = useEnvironmentQuery(
    spacesSupported && typeof silan.mountableProjectsAtom === "function"
      ? silan.mountableProjectsAtom(environmentId, null)
      : null,
  );
  const ownerWorksQuery = useEnvironmentQuery(
    silanOwnerWorkQueryAtom({ environmentId, input: { environmentId } }),
  );
  const memoryEntriesQuery = useEnvironmentQuery(
    memorySupported
      ? silanMemoryEntriesQueryAtom({
          environmentId,
          input: {
            environmentId,
            filterKey: "inbox:waiting",
            params: { statuses: ["candidate"], limit: 1 },
          },
        })
      : null,
  );
  const notesQuery = useEnvironmentQuery(
    notesSupported
      ? silan.notes.list({ environmentId, input: { lifecycle: "active", limit: 200 } })
      : null,
  );

  const botWorkspace = useSilanBotWorkspace(environmentId);
  const { spaces, spacesById } = useSilanSpaces(environmentId);

  const [activePanelProjectId, setActivePanelProjectId] = useState<ProjectId | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const cardElementsRef = useRef<Map<string, HTMLElement>>(new Map());

  const hostRef = silanInboxPanelRef(environmentId);
  const rightPanelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, hostRef),
  );

  const mergedWorks = (() => {
    const fromOwner = ownerWorksQuery.data?.works ?? [];
    if (fromOwner.length === 0) return environmentWorks;
    if (environmentWorks.length === 0) return fromOwner;
    const seen = new Set(fromOwner.map((work) => work.id));
    return [...fromOwner, ...environmentWorks.filter((work) => !seen.has(work.id))];
  })();

  const pendingCredentialRequests =
    syncedPendingCredentialRequests.length > 0
      ? syncedPendingCredentialRequests
      : silanEnvState.credentialRequests !== undefined
        ? selectPendingSilanCredentialRequests(silanEnvState)
        : [];

  const mountableProjects = mountableProjectsQuery.data?.projects ?? [];
  const resolvePanelProject = (projectId: ProjectId | null) => {
    if (projectId !== null) {
      const fromMountable = mountableProjects.find((p) => p.projectId === projectId);
      if (fromMountable) {
        return {
          id: fromMountable.projectId,
          title: fromMountable.title,
          workspaceRoot: fromMountable.workspaceRoot,
        };
      }
      for (const space of spaces) {
        const mount = space.mounts.find((m) => m.projectId === projectId);
        if (mount?.workspaceRoot) {
          return {
            id: mount.projectId,
            title: mount.label ?? mount.repoTitle ?? mount.projectId,
            workspaceRoot: mount.workspaceRoot,
          };
        }
      }
    }
    const firstMountable = mountableProjects[0];
    if (firstMountable) {
      return {
        id: firstMountable.projectId,
        title: firstMountable.title,
        workspaceRoot: firstMountable.workspaceRoot,
      };
    }
    for (const space of spaces) {
      const firstMount = space.mounts.find((m) => Boolean(m.workspaceRoot));
      if (firstMount?.workspaceRoot) {
        return {
          id: firstMount.projectId,
          title: firstMount.label ?? firstMount.repoTitle ?? firstMount.projectId,
          workspaceRoot: firstMount.workspaceRoot,
        };
      }
    }
    return null;
  };
  const panelProject = resolvePanelProject(activePanelProjectId);

  const spaceFilter = parseSilanInboxSpaceFilter(search.space);
  const roster = botWorkspace.roster;

  const view = projectSilanInboxView({
    now,
    bots: roster?.bots,
    botDecisions: roster?.pendingDecisions,
    threadAssignments: roster?.threadAssignments,
    groups: roster?.groups,
    works: mergedWorks,
    credentialRequests: pendingCredentialRequests,
    spaces,
    conversations: silanEnvState.conversations,
    notes: notesQuery.data?.pages,
    memoryEntries: memoryEntriesQuery.data?.entries,
    waitingMemoryCount: memoryEntriesQuery.data?.stats?.waitingCount,
    spaceFilter,
  });

  const openConversation = (conversationId: SilanConversationId) => {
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

  const batch = useSilanInboxBatch({
    environmentId,
    cards: view.visibleCards,
    onRefreshWorks: () => ownerWorksQuery.refresh(),
  });

  const {
    displayedCards,
    busyCardKey,
    selectedCardKey,
    setSelectedCardKey,
    focusCardByKey,
    previewOpenByKey,
    toggleCardPreview,
    returnNotesByKey,
    setReturnNoteForCard,
    snoozedCardKeys,
    clearSnoozedCards,
    handleSnoozeCard,
    undoState,
    handleUndoLastAction,
    actionError,
    executeMutation,
  } = useSilanInboxActions({
    environmentId,
    explicitEnvironmentId,
    visibleCards: view.visibleCards.filter((card) => !batch.hiddenKeys.has(card.key)),
    cardElementsRef,
    onNavigate: (args) => void navigate(args as never),
    onOpenConversation: openConversation,
    onRefreshWorks: () => ownerWorksQuery.refresh(),
  });

  const remoteEnvironments = environments
    .filter((env) => env.environmentId !== environmentId)
    .map((env) => ({ environmentId: env.environmentId, label: env.label }));

  const setSpaceFilter = (nextSpace: string) => {
    void navigate({
      to: "/inbox",
      replace: true,
      search: {
        ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
        ...(nextSpace && nextSpace !== "all" ? { space: nextSpace } : {}),
      },
    });
  };

  const selectedCard =
    selectedCardKey === null
      ? null
      : (displayedCards.find((card) => card.key === selectedCardKey) ?? null);
  const selectedShortcuts = selectedCard
    ? resolveSilanInboxCardShortcutButtons(selectedCard)
    : { primary: null, reject: null };

  const listenKeyboard = displayedCards.length > 0 || undoState !== null;
  const handleInboxKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (rightPanelState.isOpen && event.key === "Escape") return;
    const targetNode = event.target instanceof Node ? event.target : null;
    const target =
      targetNode instanceof HTMLElement
        ? targetNode
        : targetNode !== null
          ? targetNode.parentElement
          : null;
    const mainElement = mainRef.current;
    if (
      target !== null &&
      target !== document.body &&
      target !== document.documentElement &&
      (!mainElement || !mainElement.contains(target))
    ) {
      return;
    }
    const onTextInput = Boolean(
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable ||
        target.closest(
          "[contenteditable='true'], [contenteditable=''], [role='dialog'], [role='menu'], [role='listbox']",
        )),
    );
    const onInteractiveChild = Boolean(
      target?.closest(
        "button, a[href], [role='button'], [role='link'], [role='tab'], [role='menuitem'], [role='checkbox'], [role='radio'], [role='switch'], summary",
      ),
    );
    const action = resolveSilanInboxKeyboardAction({
      key: event.key,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
      isComposing: event.isComposing,
      defaultPrevented: event.defaultPrevented,
      onTextInput,
      onInteractiveChild,
      hasSelectedCard: selectedCard !== null,
      canPrimary:
        busyCardKey === null &&
        selectedShortcuts.primary !== null &&
        !selectedCard?.work?.delegation?.result?.gitHandoff,
      canReject: busyCardKey === null && selectedShortcuts.reject !== null,
      canUndo: undoState !== null,
      cardCount: displayedCards.length,
    });
    if (action === null) return;

    if (action === "undo") {
      event.preventDefault();
      void handleUndoLastAction();
      return;
    }
    if (action === "selectNext" || action === "selectPrev") {
      event.preventDefault();
      const nextKey = stepSilanInboxSelection(
        displayedCards.map((card) => card.key),
        selectedCard?.key ?? null,
        action === "selectNext" ? "next" : "prev",
      );
      focusCardByKey(nextKey);
      return;
    }
    if (action === "clearSelection") {
      event.preventDefault();
      const previousKey = selectedCard?.key ?? null;
      setSelectedCardKey(null);
      if (previousKey !== null) {
        const element = cardElementsRef.current.get(previousKey);
        if (element && document.activeElement === element) element.blur();
      }
      return;
    }
    if (action === "togglePreview" && selectedCard) {
      event.preventDefault();
      toggleCardPreview(selectedCard.key);
      return;
    }
    if (action === "snooze" && selectedCard) {
      event.preventDefault();
      handleSnoozeCard(selectedCard.key, selectedCard.title);
      return;
    }
    if (action === "primary" && selectedCard && selectedShortcuts.primary) {
      event.preventDefault();
      void executeMutation(
        selectedCard.key,
        selectedShortcuts.primary.mutation,
        returnNotesByKey[selectedCard.key],
      );
      return;
    }
    if (action === "reject" && selectedCard && selectedShortcuts.reject) {
      event.preventDefault();
      void executeMutation(
        selectedCard.key,
        selectedShortcuts.reject.mutation,
        returnNotesByKey[selectedCard.key],
      );
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Attaches window keydown listener for J/K/Space/1/2/H/Cmd+Z single-key inbox triage
  useEffect(() => {
    if (!listenKeyboard) return;
    window.addEventListener("keydown", handleInboxKeyDown);
    return () => window.removeEventListener("keydown", handleInboxKeyDown);
  }, [listenKeyboard]);

  const handleOpenSourceLink = (sourceLink: SilanInboxSourceLink) => {
    const envSearch =
      explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId };
    switch (sourceLink.kind) {
      case "conversation":
        openConversation(sourceLink.conversationId);
        return;
      case "note":
        void openSilanNote(navigate, {
          environmentId,
          explicitEnvironmentId,
          pageId: sourceLink.pageId,
        });
        return;
      case "group":
        void navigate({
          to: "/groups/$groupId",
          params: { groupId: sourceLink.groupId },
          search: envSearch,
        });
        return;
      case "bot":
        void navigate({
          to: "/bots/$botId",
          params: { botId: sourceLink.botId },
          search: envSearch,
        });
        return;
      case "space":
        void navigate({
          to: "/spaces/$spaceId",
          params: { spaceId: sourceLink.spaceId },
          search: envSearch,
        });
        return;
      case "workDiff":
        if (sourceLink.projectId) setActivePanelProjectId(sourceLink.projectId);
        useRightPanelStore.getState().openSilanWork(hostRef, {
          workKey: `work:${sourceLink.workId}`,
          workId: sourceLink.workId,
          conversationId: sourceLink.conversationId,
          ...(sourceLink.threadId ? { threadId: sourceLink.threadId } : {}),
          ...(sourceLink.botId ? { botId: sourceLink.botId } : {}),
          ...(sourceLink.avatarSeed ? { avatarSeed: sourceLink.avatarSeed } : {}),
          title: sourceLink.title,
          subtab: "diff",
        });
        return;
    }
  };

  const workDiffSource = displayedCards.find(
    (card) => card.sourceLink?.kind === "workDiff",
  )?.sourceLink;

  return (
    <>
      <SidebarInset
        ref={mainRef}
        role="main"
        aria-label={gt("Pending", { $context: "silan inbox page main label" })}
        className="relative h-dvh min-h-0 overflow-hidden overscroll-y-none"
      >
        <WorkspacePageHeader
          electron={isElectron}
          className="justify-between border-b border-border min-[960px]:hidden"
        >
          <span className="min-w-0 truncate text-sm font-medium text-foreground">
            {gt("Pending", { $context: "silan inbox page title" })}
          </span>
        </WorkspacePageHeader>

        <ScrollArea className="min-h-0 flex-1">
          <div className="flex min-h-full flex-col px-6 py-6 sm:px-12 sm:pt-8 sm:pb-10 lg:px-16">
            <div data-silan-inb-lane="" className="mx-auto min-h-full w-full max-w-165 flex-1">
              {rightPanelState.isOpen ? (
                <div className="flex justify-end">
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Toggle
                          size="sm"
                          variant="ghost"
                          pressed={rightPanelState.isOpen}
                          onPressedChange={() =>
                            useRightPanelStore.getState().toggleVisibility(hostRef)
                          }
                          aria-label={gt("Toggle side panel")}
                        >
                          <PanelRightIcon className="size-4" />
                        </Toggle>
                      }
                    />
                    <TooltipPopup side="bottom">{gt("Toggle side panel")}</TooltipPopup>
                  </Tooltip>
                </div>
              ) : null}

              {view.totalUnfilteredCount === 0 ? (
                <SilanInboxCalmEmptyState
                  completedTodayCount={view.completedTodayCount}
                  onOpenCompletedToday={() =>
                    void navigate({
                      to: "/her",
                      search: {
                        ...(explicitEnvironmentId === undefined
                          ? {}
                          : { environmentId: explicitEnvironmentId }),
                        tab: "done",
                      },
                    })
                  }
                  onOpenDecidedForYou={() =>
                    void navigate({
                      to: "/her",
                      search: {
                        ...(explicitEnvironmentId === undefined
                          ? {}
                          : { environmentId: explicitEnvironmentId }),
                        tab: "decided",
                      },
                    })
                  }
                />
              ) : (
                <>
                  <header className="flex flex-wrap items-baseline justify-between gap-3 border-b border-border/65 pb-4">
                    <h1 data-silan-inb-h1="">
                      {view.activeSpaceTitle
                        ? gt("{space} · {count} pending", {
                            space: view.activeSpaceTitle,
                            count: displayedCards.length,
                          })
                        : gt("{count, plural, one {# pending item} other {# pending items}}", {
                            count: displayedCards.length,
                          })}
                    </h1>
                    <div
                      data-silan-inbox-kbd-legend=""
                      className="hidden text-xs whitespace-nowrap text-muted-foreground min-[600px]:block"
                    >
                      <T context="silan inbox keybinding legend">
                        J/K move · Space preview · 1 approve · 2 return · H later
                      </T>
                    </div>
                  </header>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <div
                      role="tablist"
                      aria-label={gt("Filter by space")}
                      data-silan-inb-spf-track=""
                    >
                      {view.spaceChips.map((chip) => {
                        const active =
                          (chip.kind === "all" && spaceFilter.kind === "all") ||
                          (chip.kind === "other" && spaceFilter.kind === "other") ||
                          (chip.kind === "space" &&
                            spaceFilter.kind === "space" &&
                            spaceFilter.spaceId === chip.spaceId);
                        const label =
                          chip.kind === "all"
                            ? gt("All", { $context: "silan inbox space filter" })
                            : chip.kind === "other"
                              ? gt("Other", { $context: "silan inbox space filter" })
                              : (chip.title ?? "");

                        return (
                          <button
                            key={chip.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            data-silan-inb-spf-chip=""
                            data-active={active ? "" : undefined}
                            className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
                            onClick={() => setSpaceFilter(chip.filterValue)}
                          >
                            <span className="max-w-44 truncate">{label}</span>
                            <span data-silan-mono="" className="text-2xs opacity-75 tabular-nums">
                              {chip.count}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {snoozedCardKeys.size > 0 ? (
                      <button
                        type="button"
                        data-silan-inb-txt-btn="muted"
                        onClick={clearSnoozedCards}
                      >
                        {gt("Show {count} deferred", { count: snoozedCardKeys.size })}
                      </button>
                    ) : null}
                  </div>

                  {actionError ? (
                    <p role="alert" className="text-xs text-destructive">
                      {actionError}
                    </p>
                  ) : null}

                  <SilanInboxBatchBar
                    group={batch.selection.group}
                    selectedCount={batch.selection.cardKeys.length}
                    busy={batch.busy}
                    feedback={batch.feedback}
                    onApprove={() => void batch.approveSelected()}
                    onSelectAll={batch.selectWholeGroup}
                    onClear={batch.clear}
                    onUndo={() => void batch.undo()}
                    onDismissFeedback={batch.dismissFeedback}
                  />

                  {displayedCards.length === 0 ? (
                    <div className="py-11 text-center text-sm text-muted-foreground">
                      <p>
                        {snoozedCardKeys.size > 0
                          ? gt("Remaining items are deferred for later.")
                          : gt("No items waiting in this space.")}
                      </p>
                      <button
                        type="button"
                        data-silan-inb-txt-btn=""
                        className="mt-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
                        onClick={() => {
                          if (snoozedCardKeys.size > 0) clearSnoozedCards();
                          else setSpaceFilter("all");
                        }}
                      >
                        {snoozedCardKeys.size > 0
                          ? gt("Restore deferred items")
                          : gt("Show all spaces")}
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-col" data-testid="silan-inbox-list">
                      {(() => {
                        const groups: Array<{
                          readonly category: SilanInboxCategory;
                          readonly cards: SilanInboxCard[];
                        }> = [];
                        for (const card of displayedCards) {
                          const last = groups.at(-1);
                          if (last && last.category === card.category) {
                            last.cards.push(card);
                          } else {
                            groups.push({ category: card.category, cards: [card] });
                          }
                        }
                        const showGroupHeaders = groups.length > 1;
                        return groups.map((group) => (
                          <section key={group.category} data-silan-inb-group={group.category}>
                            {showGroupHeaders ? (
                              <div data-silan-inb-group-hd="">
                                <span>{formatInboxKindLabel(group.category, gt)}</span>
                                <span aria-hidden="true">·</span>
                                <span>{group.cards.length}</span>
                              </div>
                            ) : null}
                            {group.cards.map((card) => (
                              <SilanInboxCardItem
                                key={card.key}
                                environmentId={environmentId}
                                card={card}
                                busy={busyCardKey === card.key}
                                isSelected={selectedCard?.key === card.key}
                                isPreviewOpen={previewOpenByKey[card.key]}
                                returnNote={returnNotesByKey[card.key] ?? ""}
                                nowMs={now.getTime()}
                                timestampFormat={timestampFormat}
                                credentials={credentials}
                                spacesById={spacesById}
                                onRegisterNode={(node) => {
                                  if (node) cardElementsRef.current.set(card.key, node);
                                  else cardElementsRef.current.delete(card.key);
                                }}
                                onSelect={() => setSelectedCardKey(card.key)}
                                onTogglePreview={() => toggleCardPreview(card.key)}
                                onChangeReturnNote={(next) => setReturnNoteForCard(card.key, next)}
                                onOpenSourceLink={handleOpenSourceLink}
                                onOpenTopicById={openConversation}
                                onExecuteMutation={(cardKey, mutation, note) =>
                                  void executeMutation(cardKey, mutation, note)
                                }
                                onWorkUpdated={() => ownerWorksQuery.refresh()}
                                batchSelect={
                                  batch.batchableKeys.has(card.key)
                                    ? {
                                        checked: batch.selection.cardKeys.includes(card.key),
                                        onToggle: () => batch.toggle(card.key),
                                      }
                                    : undefined
                                }
                              />
                            ))}
                          </section>
                        ));
                      })()}
                    </div>
                  )}
                </>
              )}

              <SilanInboxFooterStrip
                remoteEnvironments={remoteEnvironments}
                now={now}
                candidateGuessCount={view.candidateGuessCount}
                onSwitchEnvironment={(targetId) => {
                  rememberSilanRouteSelection({
                    explicitEnvironmentId: targetId,
                    resolvedEnvironmentId: targetId,
                    conversationId: undefined,
                  });
                  void navigate({
                    to: "/inbox",
                    search: { environmentId: targetId },
                  });
                }}
                onOpenMemory={() =>
                  void navigate({
                    to: "/her",
                    search:
                      explicitEnvironmentId === undefined
                        ? {}
                        : { environmentId: explicitEnvironmentId },
                  })
                }
              />
            </div>
          </div>
        </ScrollArea>

        {undoState ? (
          <div role="status" aria-live="polite" data-silan-inbox-undo-capsule="">
            <span>{undoState.message}</span>
            <button
              type="button"
              data-silan-inbox-undo-btn=""
              onClick={() => void handleUndoLastAction()}
              className="cursor-pointer border-0 bg-transparent px-1 py-0.5 text-xs font-medium text-inherit underline underline-offset-3"
            >
              {gt("Undo (⌘Z · {seconds}s)", { seconds: undoState.remainingSec })}
            </button>
          </div>
        ) : null}
      </SidebarInset>

      <SilanRightPanelHost
        hostRef={hostRef}
        environmentId={environmentId}
        project={panelProject}
        onAddSilanWork={
          workDiffSource && workDiffSource.kind === "workDiff"
            ? () => handleOpenSourceLink(workDiffSource)
            : () => {}
        }
        silanWorkAvailable={Boolean(workDiffSource)}
      />
    </>
  );
}
