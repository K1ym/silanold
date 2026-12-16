import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanMemoryId,
  SilanNoteBlockId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type {
  SilanMemoryEntry,
  SilanMemoryEntryKind,
  SilanMemoryRestorationId,
  SilanMemoryRestorationRecord,
  SilanMemorySensitivity,
} from "@t3tools/contracts/silan/memory";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { useGT } from "gt-react";
import { useEffect, useRef, useState, type RefObject } from "react";

import { observeResize } from "../../lib/observeResize";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import type { SilanHerAboutSectionProps, SilanHerScopeButton } from "./SilanHerAboutSection";
import {
  SILAN_HER_VIRTUALIZE_THRESHOLD,
  buildListMemoryEntriesParams,
  buildSearchMemoryEntriesParams,
  computeVirtualWindow,
  isSilanHerSearchCapped,
  matchesMemoryFocus,
  memoryEntryKey,
  parseSilanHerScopeFilter,
  projectSilanHerConsoleView,
  type SilanHerConsoleFilters,
  type SilanHerKindFilter,
  type SilanHerScopeFilter,
  type SilanHerSearch,
  type SilanHerSensitivityFilter,
  type SilanHerStatusFilter,
  type SilanHerTab,
} from "./silanHer.logic";
import { silanHerForgetQueue, useSilanHerHiddenForgetKeys } from "./silanHerForgetQueue";
import type { SilanHerLabelFormatters } from "./silanHerLabels";
import {
  listMemoryEntriesRpcCommand,
  searchMemoryEntriesRpcCommand,
  silanMemoryEntriesQueryAtom,
} from "./silanHerQueries";
import { useSilanHerKeyboardShortcuts } from "./useSilanHerKeyboardShortcuts";
import { useSilanHerMemoryMutations } from "./useSilanHerMemoryMutations";

export function useSilanHerMemoryController({
  environmentId,
  search,
  activeTab,
  scopeFilter,
  memorySequence,
  sidebarBackground,
  scrollContainerRef,
  spaces,
  spacesById,
  botNameById,
  globalLabel,
  labels,
  updateUrlSearch,
}: {
  readonly environmentId: EnvironmentId;
  readonly search: SilanHerSearch;
  readonly activeTab: SilanHerTab;
  readonly scopeFilter: SilanHerScopeFilter;
  readonly memorySequence: number | undefined;
  readonly sidebarBackground: boolean;
  readonly scrollContainerRef: RefObject<HTMLDivElement | null>;
  readonly spaces: ReadonlyArray<SilanSpaceEntry>;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
  readonly botNameById: ReadonlyMap<string, string>;
  readonly globalLabel: string;
  readonly labels: SilanHerLabelFormatters;
  readonly updateUrlSearch: (patch: Partial<SilanHerSearch>) => void;
}) {
  const gt = useGT();
  const listEntriesCmd = useAtomCommand(listMemoryEntriesRpcCommand, { reportFailure: false });
  const searchEntriesCmd = useAtomCommand(searchMemoryEntriesRpcCommand, { reportFailure: false });

  const [kindFilter, setKindFilter] = useState<SilanHerKindFilter>("all");
  const [sensFilter, setSensFilter] = useState<SilanHerSensitivityFilter>("all");
  const [statusFilter, setStatusFilter] = useState<SilanHerStatusFilter>("active");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchState, setSearchState] = useState<{
    readonly key: string;
    readonly status: "done" | "error";
    readonly entries: ReadonlyArray<SilanMemoryEntry>;
    readonly error: string | null;
  } | null>(null);
  const [searchRetryNonce, setSearchRetryNonce] = useState(0);
  const [extraPages, setExtraPages] = useState<{
    readonly filterKey: string;
    readonly entries: ReadonlyArray<SilanMemoryEntry>;
    readonly nextCursor: number | null;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const [recordOpen, setRecordOpen] = useState(false);
  const [recordBody, setRecordBody] = useState("");
  const [recordScopeId, setRecordScopeId] = useState<SilanSpaceId | null>(null);
  const [recordKind, setRecordKind] =
    useState<Exclude<SilanMemoryEntryKind, "workingRule" | "skill">>("fact");
  const [recordSensitivity, setRecordSensitivity] = useState<SilanMemorySensitivity>("standard");
  const [recordFocusNonce, setRecordFocusNonce] = useState(0);

  const [focusedId, setFocusedId] = useState<SilanMemoryId | null>(null);
  const [detailId, setDetailId] = useState<SilanMemoryId | null>(null);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<SilanMemoryId>>(() => new Set());
  const [editingId, setEditingId] = useState<SilanMemoryId | null>(null);
  const [editingBody, setEditingBody] = useState("");
  const [blockedOpen, setBlockedOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [moveScopeTargets, setMoveScopeTargets] = useState<ReadonlyArray<SilanMemoryId> | null>(
    null,
  );
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const hiddenForgetKeys = useSilanHerHiddenForgetKeys(environmentId);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const recordTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const inlineEditRef = useRef<HTMLTextAreaElement | null>(null);
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const searchSeqRef = useRef(0);
  const [scrollMetrics, setScrollMetrics] = useState({ scrollTop: 0, viewportHeight: 720 });

  const filters: SilanHerConsoleFilters = {
    scope: scopeFilter,
    kind: kindFilter,
    sensitivity: sensFilter,
    status: statusFilter,
  };
  const listParams = buildListMemoryEntriesParams(filters);
  const filterKey = JSON.stringify(listParams);
  const entriesQuery = useEnvironmentQuery(
    silanMemoryEntriesQueryAtom({
      environmentId,
      input: { environmentId, filterKey, params: listParams },
    }),
  );

  const activeExtraPages = extraPages?.filterKey === filterKey ? extraPages : null;
  const mergedListEntries: ReadonlyArray<SilanMemoryEntry> = (() => {
    const first = entriesQuery.data?.entries ?? [];
    if (!activeExtraPages || activeExtraPages.entries.length === 0) return first;
    const seen = new Set(first.map((entry) => entry.id));
    return [...first, ...activeExtraPages.entries.filter((entry) => !seen.has(entry.id))];
  })();

  const trimmedSearch = searchQuery.trim();
  const isSearchActive = trimmedSearch.length > 0;
  const searchParams = isSearchActive
    ? buildSearchMemoryEntriesParams(trimmedSearch, filters)
    : null;
  const searchRequestKey = searchParams
    ? JSON.stringify({
        environmentId,
        params: searchParams,
        memorySequence,
        retry: searchRetryNonce,
      })
    : null;
  const currentSearchState =
    searchRequestKey !== null && searchState?.key === searchRequestKey ? searchState : null;
  const searching = searchRequestKey !== null && currentSearchState === null;
  const searchResults =
    searchRequestKey === null
      ? null
      : currentSearchState?.status === "done"
        ? currentSearchState.entries
        : searchState?.status === "done"
          ? searchState.entries
          : null;
  const searchError = currentSearchState?.status === "error" ? currentSearchState.error : null;
  const searchCapped = isSearchActive && isSilanHerSearchCapped(searchResults?.length ?? null);

  const activeEntries = isSearchActive ? (searchResults ?? mergedListEntries) : mergedListEntries;
  const nextCursor = isSearchActive
    ? null
    : activeExtraPages
      ? activeExtraPages.nextCursor
      : (entriesQuery.data?.nextCursor ?? null);
  const suppressions = entriesQuery.data?.suppressions ?? [];

  const view = projectSilanHerConsoleView({
    entries: activeEntries,
    suppressions,
    serverStats: entriesQuery.data?.stats,
    filters,
    searchQuery,
    focus: search.focus,
    hiddenKeys: hiddenForgetKeys,
  });

  const resolvedFocusedId =
    focusedId && view.listEntries.some((entry) => entry.id === focusedId)
      ? focusedId
      : search.focus
        ? (view.listEntries.find((entry) => matchesMemoryFocus(search.focus, entry.id))?.id ??
          view.listEntries[0]?.id ??
          null)
        : null;

  const detailEntry = detailId !== null ? (view.entryById.get(detailId) ?? null) : null;
  const detailVisible =
    detailEntry !== null && !hiddenForgetKeys.has(memoryEntryKey(detailEntry.id));
  const visibleSelectedIds = new Set<SilanMemoryId>(
    [...selectedIds].filter((id) => view.listEntries.some((entry) => entry.id === id)),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounces server-side full-text memory search against the active filter set
  useEffect(() => {
    if (searchRequestKey === null) {
      searchSeqRef.current += 1;
      return;
    }
    const input = buildSearchMemoryEntriesParams(trimmedSearch, {
      scope: parseSilanHerScopeFilter(search.space),
      kind: kindFilter,
      sensitivity: sensFilter,
      status: statusFilter,
    });
    if (!input) {
      searchSeqRef.current += 1;
      return;
    }
    const seq = ++searchSeqRef.current;
    const key = searchRequestKey;
    const timer = window.setTimeout(() => {
      void searchEntriesCmd({ environmentId, input }).then((res) => {
        if (searchSeqRef.current !== seq) return;
        setSearchState(
          res._tag === "Success"
            ? { key, status: "done", entries: res.value.entries, error: null }
            : { key, status: "error", entries: [], error: gt("Could not search memories.") },
        );
      });
    }, 220);
    return () => window.clearTimeout(timer);
  }, [
    environmentId,
    trimmedSearch,
    search.space,
    kindFilter,
    sensFilter,
    statusFilter,
    searchRequestKey,
    searchEntriesCmd,
    gt,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prunes committed forget keys once refreshed query data omits them
  useEffect(() => {
    if (entriesQuery.data === null) return;
    const presentKeys = new Set<string>();
    for (const entry of mergedListEntries) {
      if (
        entry.status !== "superseded" &&
        entry.status !== "retracted" &&
        entry.status !== "invalidated"
      ) {
        presentKeys.add(memoryEntryKey(entry.id));
      }
    }
    silanHerForgetQueue.pruneRemoved(environmentId, presentKeys);
  }, [environmentId, entriesQuery.data, mergedListEntries]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses record textarea after opening the remember drawer
  useEffect(() => {
    if (!recordOpen || recordFocusNonce === 0) return;
    recordTextareaRef.current?.focus();
  }, [recordOpen, recordFocusNonce]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses inline editor textarea when entering edit mode
  useEffect(() => {
    if (editingId === null) return;
    const area = inlineEditRef.current;
    if (!area) return;
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
  }, [editingId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks scroll viewport bounds for list virtualization when entries exceed threshold
  useEffect(() => {
    if (view.listEntries.length <= SILAN_HER_VIRTUALIZE_THRESHOLD) return;
    const scrollEl = scrollContainerRef.current?.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    );
    if (!scrollEl) return;
    const updateMetrics = () => {
      const listTop = listContainerRef.current?.offsetTop ?? 0;
      setScrollMetrics({
        scrollTop: Math.max(0, scrollEl.scrollTop - listTop),
        viewportHeight: scrollEl.clientHeight || 720,
      });
    };
    updateMetrics();
    scrollEl.addEventListener("scroll", updateMetrics, { passive: true });
    const stopObserving = observeResize(scrollEl, updateMetrics);
    return () => {
      scrollEl.removeEventListener("scroll", updateMetrics);
      stopObserving();
    };
  }, [scrollContainerRef, view.listEntries.length]);

  const deepLinkedFocusId =
    search.focus && activeTab === "about"
      ? (view.listEntries.find((entry) => matchesMemoryFocus(search.focus, entry.id))?.id ?? null)
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls deep-linked ?focus=memory:<id> row into view once rendered
  useEffect(() => {
    if (!deepLinkedFocusId) return;
    document
      .querySelector(`[data-silan-her-row-id="${deepLinkedFocusId}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [deepLinkedFocusId]);

  const refreshEntries = () => {
    setExtraPages(null);
    entriesQuery.refresh();
  };

  const mutations = useSilanHerMemoryMutations({
    environmentId,
    entryById: view.entryById,
    pinnedCount: view.stats.pinnedCount,
    spacesById,
    botNameById,
    globalLabel,
    labels,
    busyKey,
    setBusyKey,
    setActionError,
    editingId,
    editingBody,
    setEditingId,
    detailId,
    setDetailId,
    setFocusedId,
    setSelectedIds,
    setMoveScopeTargets,
    recordBody,
    recordScopeId,
    recordKind,
    recordSensitivity,
    setRecordOpen,
    setRecordBody,
    setSearchQuery,
    refreshEntries,
  });

  const handleLoadMore = async () => {
    if (nextCursor === null || loadingMore) return;
    setLoadingMore(true);
    const res = await listEntriesCmd({
      environmentId,
      input: buildListMemoryEntriesParams(filters, { before: nextCursor }),
    });
    setLoadingMore(false);
    if (res._tag === "Success") {
      setExtraPages((prev) => ({
        filterKey,
        entries: [
          ...(prev && prev.filterKey === filterKey ? prev.entries : []),
          ...res.value.entries,
        ],
        nextCursor: res.value.nextCursor,
      }));
    } else {
      setActionError(gt("Could not load more memories."));
    }
  };

  const handleInspectRestoredMemory = (memoryId: SilanMemoryId) => {
    setFocusedId(memoryId);
    setDetailId(memoryId);
    const notInCurrentEntries = !view.entryById.has(memoryId);
    if (notInCurrentEntries) {
      setKindFilter("all");
      setSensFilter("all");
      setStatusFilter("all");
      setSearchQuery("");
      setSearchState(null);
    }
    if (activeTab !== "about" || notInCurrentEntries) {
      updateUrlSearch({
        tab: "about",
        ...(notInCurrentEntries ? { space: "all" } : {}),
        focus: memoryEntryKey(memoryId),
      });
    }
  };

  const openRecordWithDefaultScope = (nextScopeId: SilanSpaceId | null) => {
    setRecordScopeId(nextScopeId);
    setRecordOpen(true);
    setRecordFocusNonce((n) => n + 1);
  };

  const focusedIndex = resolvedFocusedId
    ? view.listEntries.findIndex((entry) => entry.id === resolvedFocusedId)
    : -1;
  const editingIndex = editingId
    ? view.listEntries.findIndex((entry) => entry.id === editingId)
    : -1;
  const virtualWindow = computeVirtualWindow({
    itemCount: view.listEntries.length,
    scrollTop: scrollMetrics.scrollTop,
    viewportHeight: scrollMetrics.viewportHeight,
    pinnedIndex: editingIndex >= 0 ? editingIndex : focusedIndex >= 0 ? focusedIndex : undefined,
  });
  const renderedRows = view.listEntries.slice(virtualWindow.start, virtualWindow.end);
  const selectedList = [...visibleSelectedIds]
    .map((id) => view.entryById.get(id))
    .filter((entry): entry is SilanMemoryEntry => entry !== undefined);

  const scopeButtons: ReadonlyArray<SilanHerScopeButton> = [
    {
      filter: { kind: "all" },
      key: "all",
      label: gt("All", { $context: "silan her scope strip" }),
    },
    { filter: { kind: "global" }, key: "global", label: globalLabel },
    ...spaces.map((space) => ({
      filter: { kind: "space", spaceId: space.id } as const,
      key: space.id,
      label: space.title,
    })),
    {
      filter: { kind: "conversation" },
      key: "conversation",
      label: gt("Topic temporary", { $context: "silan her scope strip" }),
    },
    {
      filter: { kind: "bot" },
      key: "bot",
      label: gt("Bot experience", { $context: "silan her scope strip" }),
    },
  ];

  const buildAboutSectionProps = (input: {
    readonly canAcknowledgeRestoration: boolean;
    readonly latestUnacknowledgedRestoration: SilanMemoryRestorationRecord | null;
    readonly unacknowledgedRestorationCount: number;
    readonly onAcknowledgeRestoration: (id: SilanMemoryRestorationId) => void;
    readonly onOpenNote: (pageId: SilanWorkObjectId, blockId?: SilanNoteBlockId) => void;
  }): SilanHerAboutSectionProps => ({
    environmentId,
    isInitialLoading: entriesQuery.isPending && entriesQuery.data === null,
    isInitialError: entriesQuery.error !== null && entriesQuery.data === null,
    view,
    spaces,
    spacesById,
    globalLabel,
    labels,
    scopeFilter,
    scopeButtons,
    kindFilter,
    sensFilter,
    statusFilter,
    searchQuery,
    searching,
    isSearchActive,
    searchCapped,
    searchError,
    recordOpen,
    recordBody,
    recordScopeId,
    recordKind,
    recordSensitivity,
    canMutateMemory: mutations.canMutateMemory,
    canAcknowledgeRestoration: input.canAcknowledgeRestoration,
    busyKey,
    latestUnacknowledgedRestoration: input.latestUnacknowledgedRestoration,
    unacknowledgedRestorationCount: input.unacknowledgedRestorationCount,
    resolvedFocusedId,
    visibleSelectedIds,
    editingId,
    editingBody,
    virtualWindow,
    renderedRows,
    nextCursor,
    loadingMore,
    suppressions,
    blockedOpen,
    searchInputRef,
    recordTextareaRef,
    inlineEditRef,
    listContainerRef,
    onRetryInitial: () => entriesQuery.refresh(),
    onRetrySearch: () => setSearchRetryNonce((n) => n + 1),
    onSearchQueryChange: setSearchQuery,
    onSelectScopeKey: (key) => updateUrlSearch({ space: key }),
    onKindFilterChange: setKindFilter,
    onSensFilterChange: setSensFilter,
    onStatusFilterChange: setStatusFilter,
    onClearAllFilters: () => {
      setKindFilter("all");
      setSensFilter("all");
      setStatusFilter("active");
      setSearchQuery("");
      setSearchState(null);
      updateUrlSearch({ space: "all" });
    },
    onOpenRecordWithDefaultScope: openRecordWithDefaultScope,
    onCloseRecord: () => setRecordOpen(false),
    onRecordBodyChange: setRecordBody,
    onRecordScopeIdChange: setRecordScopeId,
    onRecordKindChange: setRecordKind,
    onRecordSensitivityChange: setRecordSensitivity,
    onSaveRecord: () => void mutations.handleSaveRecord(),
    onInspectRestoredMemory: handleInspectRestoredMemory,
    onAcknowledgeRestoration: input.onAcknowledgeRestoration,
    onResolveCandidate: (cand, mode) => void mutations.handleResolveCandidate(cand, mode),
    onOpenNote: input.onOpenNote,
    onFocusRow: setFocusedId,
    onToggleDetailRow: (id) => setDetailId((prev) => (prev === id ? null : id)),
    onOpenDetailRow: setDetailId,
    onToggleSelectRow: setSelectedIds,
    onStartInlineEdit: (entry) => {
      setEditingId(entry.id);
      setEditingBody(entry.body);
    },
    onCancelInlineEdit: () => setEditingId(null),
    onEditingBodyChange: setEditingBody,
    onSaveInlineEdit: (entry) => void mutations.handleSaveInlineEdit(entry),
    onTogglePin: (ids) => void mutations.handleTogglePin(ids),
    onRequestMoveScope: setMoveScopeTargets,
    onTogglePause: (ids) => void mutations.handleTogglePause(ids),
    onForgetEntries: mutations.handleForgetEntries,
    onLoadMore: () => void handleLoadMore(),
    onToggleBlockedOpen: () => setBlockedOpen((prev) => !prev),
    onUnblockSuppression: (item) => void mutations.handleUnblockSuppression(item),
  });

  useSilanHerKeyboardShortcuts({
    sidebarBackground,
    helpOpen,
    moveScopeTargets,
    editingId,
    recordOpen,
    detailVisible,
    activeTab,
    scopeFilter,
    listEntries: view.listEntries,
    entryById: view.entryById,
    resolvedFocusedId,
    visibleSelectedIds,
    suppressions,
    canMutateMemory: mutations.canMutateMemory,
    searchInputRef,
    setHelpOpen,
    setMoveScopeTargets,
    setEditingId,
    setEditingBody,
    setRecordOpen,
    setDetailId,
    setSelectedIds,
    setFocusedId,
    openRecordWithDefaultScope,
    onTogglePin: (ids) => void mutations.handleTogglePin(ids),
    onTogglePause: (ids) => void mutations.handleTogglePause(ids),
    onForgetEntries: mutations.handleForgetEntries,
    onUnblockSuppression: (item) => void mutations.handleUnblockSuppression(item),
  });

  return {
    view,
    searchQuery,
    visibleSelectedIds,
    allSelectedPaused:
      selectedList.length > 0 && selectedList.every((entry) => entry.status === "paused"),
    canMutateMemory: mutations.canMutateMemory,
    canRevokeGrant: mutations.canRevokeGrant,
    detailEntry: detailVisible ? detailEntry : null,
    setDetailId,
    setSelectedIds,
    setEditingId,
    setEditingBody,
    helpOpen,
    setHelpOpen,
    moveScopeTargets,
    setMoveScopeTargets,
    busyKey,
    setBusyKey,
    actionError,
    setActionError,
    refreshEntries,
    handleTogglePin: mutations.handleTogglePin,
    handleTogglePause: mutations.handleTogglePause,
    handleForgetEntries: mutations.handleForgetEntries,
    handleRevokeGrant: mutations.handleRevokeGrant,
    handleMoveScope: mutations.handleMoveScope,
    handleInspectRestoredMemory,
    buildAboutSectionProps,
  };
}
