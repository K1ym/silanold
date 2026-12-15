import { useAtomValue } from "@effect/atom-react";
import { resolveSilanSurfaceGate } from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type {
  SilanConversationId,
  SilanMemoryId,
  SilanNoteBlockId,
  SilanRevision,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_MEMORY_PINNED_LIMIT,
  type SilanMemoryConsolidationBatch,
  type SilanMemoryConsolidationBatchId,
  type SilanMemoryEntry,
  type SilanMemoryEntryChange,
  type SilanMemoryEntryKind,
  type SilanMemoryGrantItem,
  type SilanMemoryRestorationId,
  type SilanMemoryScope,
  type SilanMemorySensitivity,
  type SilanMemorySuppression,
} from "@t3tools/contracts/silan/memory";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { CircleHelpIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { formatShortSilanMonthDay } from "../../components/silan/SilanConversation.logic";
import { SilanPaper, SilanPaperCallout } from "../../components/silan/SilanPaper";
import { showSilanUndoToast } from "../../components/silan/silanUndoToast";
import { Button } from "../../components/ui/button";
import { ScrollArea } from "../../components/ui/scroll-area";
import { SidebarInset, useSidebarInsetBackground } from "../../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { observeResize } from "../../lib/observeResize";
import { cn, isMacPlatform, randomUUID } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { openSilanNote } from "../shell/silanNavigation";
import {
  rememberSilanRouteSelection,
  silanEnvironmentSelectionAtom,
} from "../shell/silanShellState";
import { SilanEmptyIllustration } from "../silanEmptyIllustration";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";
import { SilanHerAboutSection } from "./SilanHerAboutSection";
import {
  SilanHerConsolidationTab,
  formatConsolidationBatchSummary,
} from "./SilanHerConsolidationTab";
import { SilanHerDecidedWorksSection } from "./SilanHerDecidedWorksSection";
import { SilanHerDetailPanel } from "./SilanHerDetailPanel";
import { SilanHerInProgressTab } from "./inProgress/SilanHerInProgressTab";
import { SilanInProgressDetailPanel } from "./inProgress/SilanInProgressDetailPanel";
import { useSilanInProgressController } from "./inProgress/useSilanInProgressController";
import {
  SilanHerBatchBar,
  SilanHerMoveScopeDialog,
  SilanHerShortcutsDialog,
  SilanHerUndoBatchDialog,
} from "./SilanHerModals";
import {
  extractSilanConsolidationError,
  projectConsolidationBatches,
  projectMemoryRestorations,
  resolveManualConsolidationRequest,
  resolveUndoConflictMemories,
  type ProjectedConsolidationBatch,
  type UndoConflictMemoryItem,
} from "./silanHerConsolidation.logic";
import {
  SILAN_HER_VIRTUALIZE_THRESHOLD,
  buildListMemoryEntriesParams,
  buildRecordMemoryEntryChange,
  buildSearchMemoryEntriesParams,
  computeVirtualWindow,
  filterSilanHerDecidedWorks,
  isEditableEventTarget,
  matchesMemoryFocus,
  memoryEntryKey,
  parseSilanHerScopeFilter,
  projectSilanHerConsoleView,
  resolveBatchActionTargets,
  resolveSilanHerDefaultRecordScope,
  resolveSilanHerKeyAction,
  serializeSilanHerScopeFilter,
  toggleBatchSelectionId,
  type SilanHerConsoleFilters,
  type SilanHerKindFilter,
  type SilanHerScopeFilter,
  type SilanHerSearch,
  type SilanHerSensitivityFilter,
  type SilanHerStatusFilter,
  type SilanHerTab,
} from "./silanHer.logic";
import { silanHerForgetQueue, useSilanHerHiddenForgetKeys } from "./silanHerForgetQueue";
import { createSilanHerLabelFormatters } from "./silanHerLabels";
import {
  acknowledgeMemoryRestorationRpcCommand,
  listConsolidationRunsRpcCommand,
  listMemoryEntriesRpcCommand,
  mutateMemoryEntryRpcCommand,
  revokeMemoryGrantRpcCommand,
  runMemoryConsolidationRpcCommand,
  searchMemoryEntriesRpcCommand,
  silanConsolidationRunsQueryAtom,
  silanMemoryEntriesQueryAtom,
  silanOwnerWorkQueryAtom,
  undoConsolidationBatchRpcCommand,
} from "./silanHerQueries";
import "./silanHer.css";

const noCapability = Atom.make(false);
const emptyBotRosterAtom = Atom.make(AsyncResult.initial(false));

export function SilanHerPage({ search }: { readonly search: SilanHerSearch }) {
  const gt = useGT();
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const memorySupported = useAtomValue(
    environmentId === null ? noCapability : silan.memoryCapability(environmentId),
  );
  const gate = resolveSilanSurfaceGate(selection, memorySupported);
  const unavailableMessage =
    gate === "select-environment"
      ? gt("Choose a computer for Silan.")
      : gate === "connecting"
        ? gt("Connecting to Silan…")
        : gate === "no-computer"
          ? gt("No computer connected", { $context: "silan unconnected capsule" })
          : gate === "unavailable"
            ? gt("Memory is not available on this computer.")
            : null;

  return (
    <SidebarInset
      role="main"
      aria-label={gt("Memory", { $context: "silan her page main label" })}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {unavailableMessage === null && environmentId !== null ? (
        <SilanHerConnectedView
          key={environmentId}
          environmentId={environmentId}
          explicitEnvironmentId={search.environmentId}
          search={search}
        />
      ) : (
        <>
          <WorkspacePageHeader electron={isElectron}>
            <h1 className="min-w-0 truncate text-sm font-medium">
              <T context="silan her page title">Memory</T>
            </h1>
          </WorkspacePageHeader>
          <div className="flex flex-1 items-center justify-center overflow-auto scrollbar-gutter-both">
            <SilanPaper
              width="note"
              className="mx-auto flex w-full max-w-165 flex-col items-center gap-4 px-6 text-center sm:px-12 lg:px-16"
            >
              <SilanEmptyIllustration
                id={selection.status === "offline" ? "offline" : "no-memories"}
                maxWidthPx={180}
              />
              <SilanPaperCallout className="justify-center text-center text-muted-foreground">
                {unavailableMessage}
              </SilanPaperCallout>
            </SilanPaper>
          </div>
        </>
      )}
    </SidebarInset>
  );
}

function SilanHerConnectedView({
  environmentId,
  explicitEnvironmentId,
  search,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly search: SilanHerSearch;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { background: sidebarBackground } = useSidebarInsetBackground();

  const workSupported = useAtomValue(silan.workCapability(environmentId));
  const botsSupported = useAtomValue(silan.botsCapability(environmentId));
  const canMutateMemory = useAtomValue(mutateMemoryEntryRpcCommand.permissionAtom(environmentId));
  const canRevokeGrant = useAtomValue(revokeMemoryGrantRpcCommand.permissionAtom(environmentId));
  const canRevokeWork = useAtomValue(silan.revokeWork.permissionAtom(environmentId));
  const canRunConsolidation = useAtomValue(
    runMemoryConsolidationRpcCommand.permissionAtom(environmentId),
  );
  const canUndoConsolidation = useAtomValue(
    undoConsolidationBatchRpcCommand.permissionAtom(environmentId),
  );
  const canAcknowledgeRestoration = useAtomValue(
    acknowledgeMemoryRestorationRpcCommand.permissionAtom(environmentId),
  );
  const consolidationSettings = useEnvironmentSettings(
    environmentId,
    (settings) => settings.silanMemoryConsolidation,
  );
  const llmConsolidationEnabled = consolidationSettings.llmEnabled;

  // Mount conversation list so topic titles resolve and live stream updates flow.
  useEnvironmentQuery(silan.listAtom(environmentId));
  const silanEnvState = useAtomValue(silan.stateAtom(environmentId));
  const botRosterResult = useAtomValue(
    botsSupported ? silan.botRosterAtom(environmentId) : emptyBotRosterAtom,
  );
  const botRoster = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value : null;
  const worksQuery = useEnvironmentQuery(
    workSupported ? silanOwnerWorkQueryAtom({ environmentId, input: { environmentId } }) : null,
  );
  const consolidationQuery = useEnvironmentQuery(
    silanConsolidationRunsQueryAtom({ environmentId, input: { environmentId } }),
  );
  const { spaces, spacesById } = useSilanSpaces(environmentId);

  const listEntriesCmd = useAtomCommand(listMemoryEntriesRpcCommand, { reportFailure: false });
  const searchEntriesCmd = useAtomCommand(searchMemoryEntriesRpcCommand, { reportFailure: false });
  const mutateEntryCmd = useAtomCommand(mutateMemoryEntryRpcCommand, { reportFailure: false });
  const revokeGrantCmd = useAtomCommand(revokeMemoryGrantRpcCommand, { reportFailure: false });
  const revokeWork = useAtomCommand(silan.revokeWork, { reportFailure: false });
  const listConsolidationCmd = useAtomCommand(listConsolidationRunsRpcCommand, {
    reportFailure: false,
  });
  const runConsolidationCmd = useAtomCommand(runMemoryConsolidationRpcCommand, {
    reportFailure: false,
  });
  const undoConsolidationCmd = useAtomCommand(undoConsolidationBatchRpcCommand, {
    reportFailure: false,
  });
  const ackRestorationCmd = useAtomCommand(acknowledgeMemoryRestorationRpcCommand, {
    reportFailure: false,
  });

  const activeTab: SilanHerTab =
    search.tab === "inProgress" || search.tab === "upcoming"
      ? "inProgress"
      : search.tab === "tidy"
        ? "tidy"
        : search.tab === "decided" || search.tab === "done"
          ? "decided"
          : "about";
  const scopeFilter: SilanHerScopeFilter = parseSilanHerScopeFilter(search.space);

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

  const [extraBatches, setExtraBatches] = useState<{
    readonly batches: ReadonlyArray<SilanMemoryConsolidationBatch>;
    readonly nextCursor: number | null;
  } | null>(null);
  const [loadingMoreBatches, setLoadingMoreBatches] = useState(false);
  const [expandedBatchIds, setExpandedBatchIds] = useState<
    ReadonlySet<SilanMemoryConsolidationBatchId>
  >(() => new Set());
  const [undoConfirmBatch, setUndoConfirmBatch] = useState<ProjectedConsolidationBatch | null>(
    null,
  );
  const [undoConflictByBatch, setUndoConflictByBatch] = useState<
    ReadonlyMap<SilanMemoryConsolidationBatchId, ReadonlyArray<UndoConflictMemoryItem>>
  >(() => new Map());
  const [ackedRestorationIds, setAckedRestorationIds] = useState<
    ReadonlySet<SilanMemoryRestorationId>
  >(() => new Set());

  const hiddenForgetKeys = useSilanHerHiddenForgetKeys(environmentId);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const recordTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const inlineEditRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const searchSeqRef = useRef(0);

  const [scrollMetrics, setScrollMetrics] = useState<{
    readonly scrollTop: number;
    readonly viewportHeight: number;
  }>({ scrollTop: 0, viewportHeight: 720 });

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
    const combined = [...first];
    for (const entry of activeExtraPages.entries) {
      if (!seen.has(entry.id)) {
        seen.add(entry.id);
        combined.push(entry);
      }
    }
    return combined;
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
        memorySequence: silanEnvState.memorySequence,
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

  const visibleSelectedIds = new Set<SilanMemoryId>();
  for (const id of selectedIds) {
    if (view.listEntries.some((entry) => entry.id === id)) {
      visibleSelectedIds.add(id);
    }
  }

  const conversationTitles = new Map<SilanConversationId, string>();
  for (const conv of silanEnvState.conversations) {
    if (conv.title) {
      conversationTitles.set(conv.id, conv.title);
    }
  }

  const botNameById = new Map<string, string>();
  if (botRoster) {
    for (const bot of botRoster.bots) {
      botNameById.set(bot.id, bot.name);
    }
  }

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
        if (res._tag === "Success") {
          setSearchState({
            key,
            status: "done",
            entries: res.value.entries,
            error: null,
          });
        } else {
          setSearchState({
            key,
            status: "error",
            entries: [],
            error: gt("Could not search memories."),
          });
        }
      });
    }, 220);
    return () => {
      window.clearTimeout(timer);
    };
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
      if (entry.status !== "superseded" && entry.status !== "retracted") {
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
  }, [view.listEntries.length]);

  const updateUrlSearch = (patch: Partial<SilanHerSearch>) => {
    const nextTab = patch.tab ?? search.tab;
    const nextSpace = "space" in patch ? patch.space : search.space;
    const nextFocus = "focus" in patch ? patch.focus : search.focus;
    void navigate({
      to: "/her",
      replace: true,
      search: {
        ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
        ...(nextTab && nextTab !== "about" ? { tab: nextTab } : {}),
        ...(nextSpace && nextSpace !== "all" ? { space: nextSpace } : {}),
        ...(nextFocus ? { focus: nextFocus } : {}),
      },
    });
  };

  const globalLabel = gt("Global", { $context: "silan her space scope" });
  const labels = createSilanHerLabelFormatters({
    gt,
    globalLabel,
    botNameById,
    spacesById,
  });
  const {
    formatKindLabel,
    formatSensitivityLabel,
    formatScopeLabel,
    formatOriginLabel,
    formatSuppressionLabel,
  } = labels;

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

  const openTopic = (conversationId: SilanConversationId) => {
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

  const openNote = (pageId: SilanWorkObjectId, blockId?: SilanNoteBlockId) => {
    void openSilanNote(navigate, {
      environmentId,
      explicitEnvironmentId,
      pageId,
      ...(blockId === undefined ? {} : { blockId }),
    });
  };

  const refreshEntries = () => {
    setExtraPages(null);
    entriesQuery.refresh();
  };

  const runSingleMutation = async (change: SilanMemoryEntryChange) => {
    return mutateEntryCmd({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change,
      },
    });
  };

  const handleTogglePin = async (ids: ReadonlyArray<SilanMemoryId>) => {
    if (!canMutateMemory || busyKey !== null || ids.length === 0) return;
    const targets = ids
      .map((id) => view.entryById.get(id))
      .filter(
        (entry): entry is SilanMemoryEntry => entry !== undefined && entry.status === "active",
      );
    if (targets.length === 0) return;
    const shouldPin = targets.some((entry) => !entry.pinned);
    const toChange = targets.filter((entry) => entry.pinned !== shouldPin);
    if (toChange.length === 0) return;

    if (shouldPin && view.stats.pinnedCount + toChange.length > SILAN_MEMORY_PINNED_LIMIT) {
      showSilanUndoToast({
        message: gt("Always-on pinned limit ({limit}) reached. Unpin an entry first.", {
          limit: SILAN_MEMORY_PINNED_LIMIT,
          $context: "silan her pinned limit toast",
        }),
        durationMs: 4_000,
      });
      return;
    }

    setBusyKey("pin");
    setActionError(null);
    const updatedRecords: Array<{
      readonly memoryId: SilanMemoryId;
      readonly nextRevision: SilanRevision;
      readonly previousPinned: boolean;
    }> = [];
    let failed = false;
    for (const entry of toChange) {
      const res = await runSingleMutation({
        action: "setPinned",
        memoryId: entry.id,
        expectedRevision: entry.revision,
        pinned: shouldPin,
      });
      if (res._tag === "Success" && res.value.entry) {
        updatedRecords.push({
          memoryId: res.value.entry.id,
          nextRevision: res.value.entry.revision,
          previousPinned: entry.pinned,
        });
      } else {
        failed = true;
      }
    }
    setBusyKey(null);
    setSelectedIds(new Set());
    refreshEntries();

    if (updatedRecords.length > 0) {
      showSilanUndoToast({
        message: shouldPin
          ? gt("Pinned {count} to always-on", {
              count: updatedRecords.length,
              $context: "silan her undo toast",
            })
          : gt("Unpinned {count} from always-on", {
              count: updatedRecords.length,
              $context: "silan her undo toast",
            }),
        durationMs: 5_000,
        onUndo: async () => {
          for (const rec of updatedRecords) {
            await runSingleMutation({
              action: "setPinned",
              memoryId: rec.memoryId,
              expectedRevision: rec.nextRevision,
              pinned: rec.previousPinned,
            });
          }
          refreshEntries();
        },
      });
    } else if (failed) {
      setActionError(gt("Could not update pinned state."));
    }
  };

  const handleTogglePause = async (ids: ReadonlyArray<SilanMemoryId>) => {
    if (!canMutateMemory || busyKey !== null || ids.length === 0) return;
    const targets = ids
      .map((id) => view.entryById.get(id))
      .filter(
        (entry): entry is SilanMemoryEntry =>
          entry !== undefined && (entry.status === "active" || entry.status === "paused"),
      );
    if (targets.length === 0) return;
    const shouldPause = targets.some((entry) => entry.status === "active");
    const toChange = targets.filter((entry) =>
      shouldPause ? entry.status === "active" : entry.status === "paused",
    );
    if (toChange.length === 0) return;

    setBusyKey("pause");
    setActionError(null);
    const updatedRecords: Array<{
      readonly memoryId: SilanMemoryId;
      readonly nextRevision: SilanRevision;
      readonly undoAction: "pause" | "resume";
    }> = [];
    for (const entry of toChange) {
      const res = await runSingleMutation({
        action: shouldPause ? "pause" : "resume",
        memoryId: entry.id,
        expectedRevision: entry.revision,
      });
      if (res._tag === "Success" && res.value.entry) {
        updatedRecords.push({
          memoryId: res.value.entry.id,
          nextRevision: res.value.entry.revision,
          undoAction: shouldPause ? "resume" : "pause",
        });
      }
    }
    setBusyKey(null);
    setSelectedIds(new Set());
    refreshEntries();

    if (updatedRecords.length > 0) {
      showSilanUndoToast({
        message: shouldPause
          ? gt("Paused {count} memories; won't be read in the next reply", {
              count: updatedRecords.length,
              $context: "silan her undo toast",
            })
          : gt("Resumed {count} memories", {
              count: updatedRecords.length,
              $context: "silan her undo toast",
            }),
        durationMs: 5_000,
        onUndo: async () => {
          for (const rec of updatedRecords) {
            await runSingleMutation({
              action: rec.undoAction,
              memoryId: rec.memoryId,
              expectedRevision: rec.nextRevision,
            });
          }
          refreshEntries();
        },
      });
    } else {
      setActionError(gt("Could not update memory status."));
    }
  };

  const handleMoveScope = async (
    ids: ReadonlyArray<SilanMemoryId>,
    nextSpaceId: SilanSpaceId | null,
  ) => {
    if (!canMutateMemory || busyKey !== null || ids.length === 0) return;
    const nextScope: SilanMemoryScope =
      nextSpaceId === null ? { kind: "global" } : { kind: "space", spaceId: nextSpaceId };
    const targets = ids
      .map((id) => view.entryById.get(id))
      .filter(
        (entry): entry is SilanMemoryEntry =>
          entry !== undefined && (entry.status === "active" || entry.status === "paused"),
      );
    if (targets.length === 0) {
      setMoveScopeTargets(null);
      return;
    }

    setBusyKey("move");
    setActionError(null);
    const updatedRecords: Array<{
      readonly memoryId: SilanMemoryId;
      readonly nextRevision: SilanRevision;
      readonly previousScope: SilanMemoryScope;
    }> = [];
    for (const entry of targets) {
      const res = await runSingleMutation({
        action: "setScope",
        memoryId: entry.id,
        expectedRevision: entry.revision,
        scope: nextScope,
      });
      if (res._tag === "Success" && res.value.entry) {
        updatedRecords.push({
          memoryId: res.value.entry.id,
          nextRevision: res.value.entry.revision,
          previousScope: entry.scope,
        });
      }
    }
    setBusyKey(null);
    setMoveScopeTargets(null);
    setSelectedIds(new Set());
    refreshEntries();

    if (updatedRecords.length > 0) {
      const targetLabel =
        nextSpaceId === null ? globalLabel : (spacesById.get(nextSpaceId)?.title ?? globalLabel);
      showSilanUndoToast({
        message: gt("Moved {count} to “{scope}”", {
          count: updatedRecords.length,
          scope: targetLabel,
          $context: "silan her undo toast",
        }),
        durationMs: 5_000,
        onUndo: async () => {
          for (const rec of updatedRecords) {
            await runSingleMutation({
              action: "setScope",
              memoryId: rec.memoryId,
              expectedRevision: rec.nextRevision,
              scope: rec.previousScope,
            });
          }
          refreshEntries();
        },
      });
    } else {
      setActionError(gt("Could not move memory."));
    }
  };

  const handleForgetEntries = (ids: ReadonlyArray<SilanMemoryId>) => {
    if (!canMutateMemory || busyKey !== null || ids.length === 0) return;
    const targets = ids
      .map((id) => view.entryById.get(id))
      .filter((entry): entry is SilanMemoryEntry => entry !== undefined)
      .map((entry) => ({ memoryId: entry.id, revision: entry.revision }));
    if (targets.length === 0) return;
    if (editingId !== null && ids.includes(editingId)) {
      setEditingId(null);
    }
    if (detailId !== null && ids.includes(detailId)) {
      setDetailId(null);
    }
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set(prev);
      for (const id of ids) next.delete(id);
      return next;
    });
    setActionError(null);
    silanHerForgetQueue.scheduleBatch(environmentId, targets);
  };

  const handleSaveInlineEdit = async (entry: SilanMemoryEntry) => {
    const trimmed = editingBody.trim();
    if (!trimmed || !canMutateMemory || busyKey !== null) return;
    if (trimmed === entry.body) {
      setEditingId(null);
      return;
    }
    setBusyKey(entry.id);
    setActionError(null);
    const res = await runSingleMutation({
      action: "revise",
      memoryId: entry.id,
      expectedRevision: entry.revision,
      body: trimmed,
    });
    setBusyKey(null);
    if (res._tag === "Success" && res.value.entry) {
      const nextEntry = res.value.entry;
      setEditingId(null);
      if (detailId === entry.id) setDetailId(nextEntry.id);
      setFocusedId(nextEntry.id);
      refreshEntries();
      showSilanUndoToast({
        message: gt("Saved revision v{revision}", {
          revision: nextEntry.revision,
          $context: "silan her undo toast",
        }),
        durationMs: 5_000,
        onUndo: async () => {
          await runSingleMutation({
            action: "revise",
            memoryId: nextEntry.id,
            expectedRevision: nextEntry.revision,
            body: entry.body,
          });
          refreshEntries();
        },
      });
    } else {
      setActionError(gt("Could not save revision."));
    }
  };

  const handleSaveRecord = async () => {
    if (!canMutateMemory || busyKey !== null) return;
    const change = buildRecordMemoryEntryChange({
      body: recordBody,
      spaceId: recordScopeId,
      kind: recordKind,
      sensitivity: recordSensitivity,
    });
    if (!change) return;
    setBusyKey("record");
    setActionError(null);
    const res = await runSingleMutation(change);
    setBusyKey(null);
    if (res._tag === "Success") {
      setRecordOpen(false);
      setRecordBody("");
      setSearchQuery("");
      if (res.value.entry) {
        setFocusedId(res.value.entry.id);
      }
      refreshEntries();
      showSilanUndoToast({
        message: gt("Saved to memory; active from the next reply", {
          $context: "silan her record toast",
        }),
        durationMs: 4_000,
      });
    } else {
      setActionError(gt("Could not save memory."));
    }
  };

  const handleResolveCandidate = async (
    entry: SilanMemoryEntry,
    mode: "confirm" | "reject" | "block" | "keepExisting" | "replaceWithCandidate" | "keepBoth",
  ) => {
    if (!canMutateMemory || busyKey !== null) return;
    setBusyKey(entry.id);
    setActionError(null);
    const change: SilanMemoryEntryChange =
      mode === "confirm"
        ? { action: "confirm", memoryId: entry.id, expectedRevision: entry.revision }
        : mode === "reject"
          ? { action: "retract", memoryId: entry.id, expectedRevision: entry.revision }
          : mode === "block"
            ? { action: "block", memoryId: entry.id, expectedRevision: entry.revision }
            : {
                action: "resolveConflict",
                memoryId: entry.id,
                expectedRevision: entry.revision,
                resolution: mode,
              };
    const res = await runSingleMutation(change);
    setBusyKey(null);
    if (res._tag === "Failure") {
      setActionError(gt("Could not update candidate memory."));
    }
    refreshEntries();
  };

  const handleUnblockSuppression = async (item: SilanMemorySuppression) => {
    if (!canMutateMemory || busyKey !== null) return;
    const label = formatSuppressionLabel(item);
    setBusyKey(`unblock:${item.ruleKey}`);
    setActionError(null);
    const res = await runSingleMutation({
      action: "unblock",
      scopeKind: item.scopeKind,
      scopeId: item.scopeId,
      ruleKey: item.ruleKey,
    });
    setBusyKey(null);
    refreshEntries();
    if (res._tag === "Success") {
      showSilanUndoToast({
        message: gt("Unblocked “{category}”", {
          category: label,
          $context: "silan her undo toast",
        }),
        durationMs: 5_000,
        onUndo: async () => {
          await runSingleMutation({
            action: "blockSuppression",
            scopeKind: item.scopeKind,
            scopeId: item.scopeId,
            ruleKey: item.ruleKey,
          });
          refreshEntries();
        },
      });
    } else {
      setActionError(gt("Could not unblock inference category."));
    }
  };

  const handleRevokeGrant = async (grant: SilanMemoryGrantItem) => {
    if (!canRevokeGrant || busyKey !== null) return;
    setBusyKey(`grant:${grant.grantId}`);
    setActionError(null);
    const res = await revokeGrantCmd({
      environmentId,
      input: { grantId: grant.grantId },
    });
    setBusyKey(null);
    if (res._tag === "Success") {
      const botName = grant.botName ?? botNameById.get(grant.botId) ?? grant.botId;
      showSilanUndoToast({
        message: gt("Revoked read access for “{bot}” (future reads blocked)", {
          bot: botName,
          $context: "silan her revoke grant toast",
        }),
        durationMs: 4_000,
      });
    } else {
      setActionError(gt("Could not revoke Bot read access."));
    }
  };

  const handleLoadMore = async () => {
    if (nextCursor === null || loadingMore) return;
    setLoadingMore(true);
    const pageParams = buildListMemoryEntriesParams(filters, { before: nextCursor });
    const res = await listEntriesCmd({ environmentId, input: pageParams });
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

  const projectedBatches = projectConsolidationBatches({
    batches: consolidationQuery.data?.batches ?? [],
    extraBatches: extraBatches?.batches,
  });
  const restorationView = projectMemoryRestorations({
    restorations: consolidationQuery.data?.restorations ?? [],
    acknowledgedIds: ackedRestorationIds,
  });
  const dailyConsolidationUsage = consolidationQuery.data?.dailyUsage ?? null;
  const batchesNextCursor = extraBatches
    ? extraBatches.nextCursor
    : (consolidationQuery.data?.nextCursor ?? null);

  const toggleBatchExpanded = (batchId: SilanMemoryConsolidationBatchId) => {
    setExpandedBatchIds((prev) => {
      const next = new Set(prev);
      if (next.has(batchId)) next.delete(batchId);
      else next.add(batchId);
      return next;
    });
  };

  const handleRunConsolidation = async () => {
    if (!canRunConsolidation || busyKey !== null) return;
    setBusyKey("consolidate");
    setActionError(null);
    const req = resolveManualConsolidationRequest({
      llmEnabled: llmConsolidationEnabled,
      scopeFilter,
    });
    const res = await runConsolidationCmd({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        ...req,
      },
    });
    setBusyKey(null);
    if (res._tag === "Success") {
      setExtraBatches(null);
      consolidationQuery.refresh();
      refreshEntries();
      if (res.value.batch.operations.length > 0) {
        setExpandedBatchIds((prev) => new Set(prev).add(res.value.batch.batchId));
      }
      updateUrlSearch({ tab: "tidy" });
      showSilanUndoToast({
        message: !llmConsolidationEnabled
          ? gt(
              "Local check complete. Enable model organization in Settings for merges and revisions.",
              {
                $context: "silan her consolidation toast",
              },
            )
          : res.value.batch.status === "applied"
            ? gt("Organization complete. Undo anytime from Organize history.", {
                $context: "silan her consolidation toast",
              })
            : gt("Everything is already organized. No changes needed.", {
                $context: "silan her consolidation toast",
              }),
        durationMs: 4_500,
      });
      return;
    }

    const parsed = extractSilanConsolidationError(res.cause);
    if (parsed?.reason === "budgetExceeded") {
      consolidationQuery.refresh();
      updateUrlSearch({ tab: "tidy" });
      setActionError(
        dailyConsolidationUsage
          ? gt(
              "Daily model organization limit reached ({calls}/{maxCalls} calls · {tokens}/{maxTokens} tokens · ${cost}/${maxCost}). Try again tomorrow, or turn off model organization in Settings for local checks only.",
              {
                calls: dailyConsolidationUsage.calls,
                maxCalls: dailyConsolidationUsage.maxCalls,
                tokens: dailyConsolidationUsage.tokens.toLocaleString(),
                maxTokens: dailyConsolidationUsage.maxTokens.toLocaleString(),
                cost: dailyConsolidationUsage.costUsd.toFixed(3),
                maxCost: dailyConsolidationUsage.maxCostUsd.toFixed(2),
                $context: "silan her consolidation budget error",
              },
            )
          : gt(
              "Daily model organization limit reached. Try again tomorrow, or turn off model organization in Settings for local checks only.",
              { $context: "silan her consolidation budget error" },
            ),
      );
      return;
    }
    if (parsed?.reason === "modelUnavailable") {
      setActionError(
        gt("Silan model is not ready for model organization. Check Silan model in Settings.", {
          $context: "silan her consolidation error",
        }),
      );
      return;
    }
    setActionError(
      gt("Could not organize memories.", { $context: "silan her consolidation error" }),
    );
  };

  const handleConfirmUndoBatch = async () => {
    const target = undoConfirmBatch;
    if (!target || !canUndoConsolidation || busyKey !== null) return;
    setBusyKey("undo-batch");
    setActionError(null);
    const res = await undoConsolidationCmd({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        batchId: target.batch.batchId,
      },
    });
    setBusyKey(null);
    setUndoConfirmBatch(null);

    if (res._tag === "Success") {
      setUndoConflictByBatch((prev) => {
        if (!prev.has(target.batch.batchId)) return prev;
        const next = new Map(prev);
        next.delete(target.batch.batchId);
        return next;
      });
      setExtraBatches(null);
      consolidationQuery.refresh();
      refreshEntries();
      showSilanUndoToast({
        message: gt("Undid organize pass; previous memories restored.", {
          $context: "silan her consolidation toast",
        }),
        durationMs: 4_500,
      });
      return;
    }

    const parsed = extractSilanConsolidationError(res.cause);
    if (parsed?.reason === "undoConflict") {
      const conflicts = resolveUndoConflictMemories({
        conflictingMemoryIds: parsed.conflictingMemoryIds,
        entryById: view.entryById,
        operations: target.batch.operations,
      });
      setUndoConflictByBatch((prev) => new Map(prev).set(target.batch.batchId, conflicts));
      return;
    }
    if (parsed?.reason === "alreadyUndone") {
      consolidationQuery.refresh();
      setActionError(
        gt("This organize pass was already undone.", { $context: "silan her consolidation error" }),
      );
      return;
    }
    if (parsed?.reason === "notUndoable") {
      setActionError(
        gt("This organize pass did not modify any memories that can be undone.", {
          $context: "silan her consolidation error",
        }),
      );
      return;
    }
    setActionError(
      gt("Could not undo this organize pass.", { $context: "silan her consolidation error" }),
    );
  };

  const handleAcknowledgeRestoration = async (restorationId: SilanMemoryRestorationId) => {
    if (!canAcknowledgeRestoration || busyKey !== null) return;
    setBusyKey(`ack:${restorationId}`);
    setActionError(null);
    setAckedRestorationIds((prev) => new Set(prev).add(restorationId));
    const res = await ackRestorationCmd({
      environmentId,
      input: { restorationId },
    });
    setBusyKey(null);
    if (res._tag === "Success") {
      consolidationQuery.refresh();
      return;
    }
    setAckedRestorationIds((prev) => {
      const next = new Set(prev);
      next.delete(restorationId);
      return next;
    });
    setActionError(
      gt("Could not acknowledge restoration notice.", { $context: "silan her restore error" }),
    );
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

  const handleLoadMoreBatches = async () => {
    if (batchesNextCursor === null || loadingMoreBatches) return;
    setLoadingMoreBatches(true);
    const res = await listConsolidationCmd({
      environmentId,
      input: {
        before: batchesNextCursor,
        limit: 40,
        includeRestorations: false,
      },
    });
    setLoadingMoreBatches(false);
    if (res._tag === "Success") {
      setExtraBatches((prev) => ({
        batches: [...(prev?.batches ?? []), ...res.value.batches],
        nextCursor: res.value.nextCursor,
      }));
    } else {
      setActionError(
        gt("Could not load more organize history.", { $context: "silan her consolidation error" }),
      );
    }
  };

  const clearAllFilters = () => {
    setKindFilter("all");
    setSensFilter("all");
    setStatusFilter("active");
    setSearchQuery("");
    setSearchState(null);
    updateUrlSearch({ space: "all" });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds Linear-style single-key console shortcuts with IME, input, and overlay guards
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const hasOpenPopup =
        Array.from(
          document.querySelectorAll('[data-popup-open], [role="dialog"]:not([hidden])'),
        ).some(
          (el) =>
            el.closest('[data-slot="toast-viewport"], [data-slot="toast-viewport-anchored"]') ===
            null,
        ) &&
        !helpOpen &&
        moveScopeTargets === null;
      const inField = isEditableEventTarget(event.target);
      const action = resolveSilanHerKeyAction({
        key: event.key,
        keyCode: event.keyCode,
        isComposing: event.isComposing,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        inField,
        backgroundOverlayOpen: sidebarBackground || hasOpenPopup,
        helpOpen,
        moveScopeOpen: moveScopeTargets !== null,
        hasEditing: editingId !== null,
        hasRecordOpen: recordOpen,
        hasDetailOpen: detailVisible,
        activeTab,
        hasListItems: view.listEntries.length > 0,
        hasFocusedItem: resolvedFocusedId !== null,
        selectionCount: visibleSelectedIds.size,
        hasBlockedItems: suppressions.length > 0,
      });

      if (action === "ignore") return;

      switch (action) {
        case "escape-help":
          event.preventDefault();
          setHelpOpen(false);
          return;
        case "escape-move":
          event.preventDefault();
          setMoveScopeTargets(null);
          return;
        case "escape-edit":
          event.preventDefault();
          setEditingId(null);
          return;
        case "escape-record":
          event.preventDefault();
          setRecordOpen(false);
          return;
        case "escape-detail":
          event.preventDefault();
          setDetailId(null);
          return;
        case "escape-selection":
          event.preventDefault();
          setSelectedIds(new Set());
          return;
        case "escape-blur":
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
          return;
        case "escape-focus":
          event.preventDefault();
          setFocusedId(null);
          return;
        case "next": {
          event.preventDefault();
          const curIdx = resolvedFocusedId
            ? view.listEntries.findIndex((entry) => entry.id === resolvedFocusedId)
            : -1;
          const next = view.listEntries[Math.min(view.listEntries.length - 1, curIdx + 1)];
          if (next) {
            setFocusedId(next.id);
            document
              .querySelector(`[data-silan-her-row-id="${next.id}"]`)
              ?.scrollIntoView({ block: "nearest" });
          }
          return;
        }
        case "prev": {
          event.preventDefault();
          const curIdx = resolvedFocusedId
            ? view.listEntries.findIndex((entry) => entry.id === resolvedFocusedId)
            : view.listEntries.length;
          const prev = view.listEntries[Math.max(0, curIdx <= 0 ? 0 : curIdx - 1)];
          if (prev) {
            setFocusedId(prev.id);
            document
              .querySelector(`[data-silan-her-row-id="${prev.id}"]`)
              ?.scrollIntoView({ block: "nearest" });
          }
          return;
        }
        case "toggle-detail":
          if (!resolvedFocusedId) return;
          event.preventDefault();
          setDetailId((prev) => (prev === resolvedFocusedId ? null : resolvedFocusedId));
          return;
        case "toggle-select":
          if (!resolvedFocusedId) return;
          event.preventDefault();
          setSelectedIds((prev) => toggleBatchSelectionId(prev, resolvedFocusedId));
          return;
        case "pin": {
          event.preventDefault();
          const targets = resolveBatchActionTargets(visibleSelectedIds, resolvedFocusedId);
          void handleTogglePin(targets);
          return;
        }
        case "edit": {
          if (!resolvedFocusedId || !canMutateMemory) return;
          const entry = view.entryById.get(resolvedFocusedId);
          if (!entry || entry.kind === "workingRule" || entry.status === "candidate") return;
          event.preventDefault();
          setEditingId(entry.id);
          setEditingBody(entry.body);
          return;
        }
        case "move": {
          if (!canMutateMemory) return;
          event.preventDefault();
          const targets = resolveBatchActionTargets(visibleSelectedIds, resolvedFocusedId);
          if (targets.length > 0) setMoveScopeTargets(targets);
          return;
        }
        case "pause": {
          event.preventDefault();
          const targets = resolveBatchActionTargets(visibleSelectedIds, resolvedFocusedId);
          void handleTogglePause(targets);
          return;
        }
        case "forget": {
          event.preventDefault();
          const targets = resolveBatchActionTargets(visibleSelectedIds, resolvedFocusedId);
          handleForgetEntries(targets);
          return;
        }
        case "unblock": {
          const firstBlocked = suppressions[0];
          if (!firstBlocked) return;
          event.preventDefault();
          void handleUnblockSuppression(firstBlocked);
          return;
        }
        case "focus-search":
          event.preventDefault();
          searchInputRef.current?.focus();
          return;
        case "open-record":
          if (!canMutateMemory) return;
          event.preventDefault();
          setRecordScopeId(resolveSilanHerDefaultRecordScope(scopeFilter));
          setRecordOpen(true);
          setRecordFocusNonce((n) => n + 1);
          return;
        case "toggle-help":
          event.preventDefault();
          setHelpOpen((prev) => !prev);
          return;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  });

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
  const allSelectedPaused =
    selectedList.length > 0 && selectedList.every((entry) => entry.status === "paused");

  const scopeButtons: ReadonlyArray<{
    readonly filter: SilanHerScopeFilter;
    readonly key: string;
    readonly label: string;
  }> = [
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

  const isInitialLoading = entriesQuery.isPending && entriesQuery.data === null;
  const isInitialError = entriesQuery.error !== null && entriesQuery.data === null;
  const decidedWorks = filterSilanHerDecidedWorks({
    works: worksQuery.data?.works ?? [],
    scope: scopeFilter,
    searchQuery,
  });
  const inProgress = useSilanInProgressController({
    environmentId,
    activeTab,
    scopeFilter,
    spaces,
    globalLabel,
    conversationTitles,
    focus: search.focus,
    onSelectScope: (nextScope) => {
      updateUrlSearch({ space: serializeSilanHerScopeFilter(nextScope) });
    },
    onOpenTopic: openTopic,
  });

  return (
    <div
      data-silan-her-console=""
      data-silan-her-batch-active={visibleSelectedIds.size > 0 ? "true" : undefined}
    >
      <div data-silan-her-main="">
        {isElectron ? (
          <div
            aria-hidden="true"
            className={cn(
              "drag-region shrink-0",
              isMacPlatform(navigator.platform) ? "h-7 md:h-4" : "h-3",
            )}
          />
        ) : null}

        {/* Quiet 44px topbar (no bottom divider line) */}
        <WorkspacePageHeader electron={isElectron} className="justify-between">
          <span className="truncate text-sm font-medium text-foreground">
            <T context="silan her page title">Memory</T>
          </span>
          <div className="flex items-center gap-1.5">
            {canRunConsolidation ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost-muted"
                      size="compact"
                      disabled={busyKey !== null}
                      onClick={() => void handleRunConsolidation()}
                    />
                  }
                >
                  {busyKey === "consolidate" ? (
                    <T context="silan her consolidation trigger">Organizing…</T>
                  ) : (
                    <T context="silan her consolidation trigger">Organize</T>
                  )}
                </TooltipTrigger>
                <TooltipPopup>
                  {llmConsolidationEnabled
                    ? gt("Run model organization within daily limit", {
                        $context: "silan her consolidation trigger tooltip",
                      })
                    : gt("Local checks only (model organization is off in Settings)", {
                        $context: "silan her consolidation trigger tooltip",
                      })}
                </TooltipPopup>
              </Tooltip>
            ) : null}
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt("Keyboard shortcuts", { $context: "silan her shortcuts button" })}
              onClick={() => setHelpOpen(true)}
            >
              <CircleHelpIcon aria-hidden="true" />
            </Button>
          </div>
        </WorkspacePageHeader>

        <div ref={scrollContainerRef} className="min-h-0 flex-1 overflow-hidden">
          <ScrollArea className="h-full">
            <div className="px-6 pt-3 pb-24 sm:px-12 sm:pt-6 lg:px-16">
              <div className="mx-auto max-w-165">
                {/* Page Header with V11 narrow column & dual font-weight ceiling */}
                <section className="pt-2 pb-5.5">
                  <h1 className="text-lg leading-7 font-medium tracking-tight text-balance text-foreground sm:text-xl">
                    <T>Memory &amp; habits</T>
                  </h1>
                  <p className="mt-1.5 max-w-140 text-sm leading-6 text-muted-foreground">
                    <T>
                      Long-term memory, working habits, and companion notes organized by space.
                      Revisions, pauses, and removals take effect on the next reply.
                    </T>
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                    <span>
                      <span className="font-medium text-foreground">{view.stats.activeCount}</span>{" "}
                      <T context="silan her stats">active</T>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      <span className="font-medium text-foreground">
                        {`${view.stats.pinnedCount} / ${SILAN_MEMORY_PINNED_LIMIT}`}
                      </span>{" "}
                      <T context="silan her stats">always-on</T>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      <span
                        className={cn(view.stats.waitingCount > 0 && "font-medium text-foreground")}
                      >
                        {view.stats.waitingCount}
                      </span>{" "}
                      <T context="silan her stats">to review</T>
                    </span>
                  </div>
                </section>

                {/* Primary tabs (2px cobalt underline) */}
                <div className="mb-4.5 flex items-center justify-between gap-4 border-b border-border">
                  <div className="flex items-center gap-5.5 overflow-x-auto" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      data-silan-her-tab=""
                      aria-selected={activeTab === "about"}
                      onClick={() => updateUrlSearch({ tab: "about" })}
                    >
                      <T context="silan her tab">About you</T>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      data-silan-her-tab=""
                      aria-selected={activeTab === "inProgress"}
                      onClick={() => updateUrlSearch({ tab: "inProgress" })}
                    >
                      <span>
                        <T context="silan her tab">In progress</T>
                      </span>
                      {inProgress.activeCount > 0 ? (
                        <span className="text-2xs text-muted-foreground tabular-nums">
                          {inProgress.activeCount}
                        </span>
                      ) : null}
                      {inProgress.hasAttention ? (
                        <span
                          data-silan-her-tab-dot=""
                          aria-label={gt("Overdue items or due reminders", {
                            $context: "silan her in progress tab dot",
                          })}
                        />
                      ) : null}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      data-silan-her-tab=""
                      aria-selected={activeTab === "tidy"}
                      onClick={() => updateUrlSearch({ tab: "tidy" })}
                    >
                      <span>
                        <T context="silan her tab">Organize history</T>
                      </span>
                      {restorationView.hasUnacknowledged ? (
                        <span
                          data-silan-her-tab-dot=""
                          aria-label={gt("System-restored memories to review", {
                            $context: "silan her tidy tab dot",
                          })}
                        />
                      ) : null}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      data-silan-her-tab=""
                      aria-selected={activeTab === "decided"}
                      onClick={() => updateUrlSearch({ tab: "decided" })}
                    >
                      <T context="silan her tab">Decided for you</T>
                    </button>
                  </div>
                </div>

                {actionError ? (
                  <div className="mb-4">
                    <SilanPaperCallout tone="danger" role="alert">
                      {actionError}
                    </SilanPaperCallout>
                  </div>
                ) : null}

                {activeTab === "about" ? (
                  <SilanHerAboutSection
                    environmentId={environmentId}
                    isInitialLoading={isInitialLoading}
                    isInitialError={isInitialError}
                    view={view}
                    spaces={spaces}
                    spacesById={spacesById}
                    globalLabel={globalLabel}
                    labels={labels}
                    scopeFilter={scopeFilter}
                    scopeButtons={scopeButtons}
                    kindFilter={kindFilter}
                    sensFilter={sensFilter}
                    statusFilter={statusFilter}
                    searchQuery={searchQuery}
                    searching={searching}
                    isSearchActive={isSearchActive}
                    searchError={searchError}
                    recordOpen={recordOpen}
                    recordBody={recordBody}
                    recordScopeId={recordScopeId}
                    recordKind={recordKind}
                    recordSensitivity={recordSensitivity}
                    canMutateMemory={canMutateMemory}
                    canAcknowledgeRestoration={canAcknowledgeRestoration}
                    busyKey={busyKey}
                    latestUnacknowledgedRestoration={restorationView.latestUnacknowledged}
                    unacknowledgedRestorationCount={restorationView.unacknowledged.length}
                    resolvedFocusedId={resolvedFocusedId}
                    visibleSelectedIds={visibleSelectedIds}
                    editingId={editingId}
                    editingBody={editingBody}
                    virtualWindow={virtualWindow}
                    renderedRows={renderedRows}
                    nextCursor={nextCursor}
                    loadingMore={loadingMore}
                    suppressions={suppressions}
                    blockedOpen={blockedOpen}
                    searchInputRef={searchInputRef}
                    recordTextareaRef={recordTextareaRef}
                    inlineEditRef={inlineEditRef}
                    listContainerRef={listContainerRef}
                    onRetryInitial={() => entriesQuery.refresh()}
                    onRetrySearch={() => setSearchRetryNonce((n) => n + 1)}
                    onSearchQueryChange={setSearchQuery}
                    onSelectScopeKey={(key) => updateUrlSearch({ space: key })}
                    onKindFilterChange={setKindFilter}
                    onSensFilterChange={setSensFilter}
                    onStatusFilterChange={setStatusFilter}
                    onClearAllFilters={clearAllFilters}
                    onOpenRecordWithDefaultScope={(nextScopeId) => {
                      setRecordScopeId(nextScopeId);
                      setRecordOpen(true);
                      setRecordFocusNonce((n) => n + 1);
                    }}
                    onCloseRecord={() => setRecordOpen(false)}
                    onRecordBodyChange={setRecordBody}
                    onRecordScopeIdChange={setRecordScopeId}
                    onRecordKindChange={setRecordKind}
                    onRecordSensitivityChange={setRecordSensitivity}
                    onSaveRecord={() => void handleSaveRecord()}
                    onInspectRestoredMemory={handleInspectRestoredMemory}
                    onAcknowledgeRestoration={(restorationId) =>
                      void handleAcknowledgeRestoration(restorationId)
                    }
                    onResolveCandidate={(cand, mode) => void handleResolveCandidate(cand, mode)}
                    onOpenNote={openNote}
                    onFocusRow={setFocusedId}
                    onToggleDetailRow={(id) => setDetailId((prev) => (prev === id ? null : id))}
                    onOpenDetailRow={setDetailId}
                    onToggleSelectRow={setSelectedIds}
                    onStartInlineEdit={(entry) => {
                      setEditingId(entry.id);
                      setEditingBody(entry.body);
                    }}
                    onCancelInlineEdit={() => setEditingId(null)}
                    onEditingBodyChange={setEditingBody}
                    onSaveInlineEdit={(entry) => void handleSaveInlineEdit(entry)}
                    onTogglePin={(ids) => void handleTogglePin(ids)}
                    onRequestMoveScope={(ids) => setMoveScopeTargets(ids)}
                    onTogglePause={(ids) => void handleTogglePause(ids)}
                    onForgetEntries={handleForgetEntries}
                    onLoadMore={() => void handleLoadMore()}
                    onToggleBlockedOpen={() => setBlockedOpen((prev) => !prev)}
                    onUnblockSuppression={(item) => void handleUnblockSuppression(item)}
                  />
                ) : activeTab === "inProgress" ? (
                  <SilanHerInProgressTab {...inProgress.tabProps} />
                ) : activeTab === "tidy" ? (
                  <SilanHerConsolidationTab
                    explicitEnvironmentId={explicitEnvironmentId}
                    llmEnabled={llmConsolidationEnabled}
                    dailyUsage={dailyConsolidationUsage}
                    batches={projectedBatches}
                    restorations={restorationView}
                    spacesById={spacesById}
                    globalLabel={globalLabel}
                    isInitialLoading={
                      consolidationQuery.isPending && consolidationQuery.data === null
                    }
                    isInitialError={
                      consolidationQuery.error !== null && consolidationQuery.data === null
                    }
                    hasMore={batchesNextCursor !== null}
                    loadingMore={loadingMoreBatches}
                    canRun={canRunConsolidation}
                    canUndo={canUndoConsolidation}
                    canAcknowledge={canAcknowledgeRestoration}
                    busyKey={busyKey}
                    expandedBatchIds={expandedBatchIds}
                    undoConflictByBatch={undoConflictByBatch}
                    onToggleBatchExpanded={toggleBatchExpanded}
                    onRunNow={() => void handleRunConsolidation()}
                    onRequestUndo={(projected) => setUndoConfirmBatch(projected)}
                    onInspectMemory={handleInspectRestoredMemory}
                    onAcknowledgeRestoration={(restorationId) =>
                      void handleAcknowledgeRestoration(restorationId)
                    }
                    onJumpToReview={() => updateUrlSearch({ tab: "about" })}
                    onLoadMore={() => void handleLoadMoreBatches()}
                    onRetry={() => consolidationQuery.refresh()}
                  />
                ) : (
                  <SilanHerDecidedWorksSection
                    works={decidedWorks}
                    spacesById={spacesById}
                    conversationTitles={conversationTitles}
                    globalLabel={globalLabel}
                    canRevoke={canRevokeWork}
                    busyKey={busyKey}
                    onOpenTopic={openTopic}
                    onRevoke={async (work) => {
                      if (!canRevokeWork || busyKey !== null) return;
                      setBusyKey(`work:${work.id}`);
                      setActionError(null);
                      const res = await revokeWork({
                        environmentId,
                        input: {
                          conversationId: work.conversationId,
                          workId: work.id,
                          expectedRevision: work.revision,
                          commandId: CommandId.make(randomUUID()),
                        },
                      });
                      setBusyKey(null);
                      if (res._tag === "Failure") {
                        setActionError(gt("Could not undo this decision."));
                      }
                      worksQuery.refresh();
                    }}
                  />
                )}
              </div>
            </div>
          </ScrollArea>
        </div>

        {/* Floating batch action bar (current selection only) */}
        {activeTab === "about" ? (
          <SilanHerBatchBar
            count={visibleSelectedIds.size}
            allPaused={allSelectedPaused}
            canMutate={canMutateMemory}
            busy={busyKey !== null}
            onPin={() => void handleTogglePin([...visibleSelectedIds])}
            onMove={() => setMoveScopeTargets([...visibleSelectedIds])}
            onPauseToggle={() => void handleTogglePause([...visibleSelectedIds])}
            onForget={() => handleForgetEntries([...visibleSelectedIds])}
            onClear={() => setSelectedIds(new Set())}
          />
        ) : null}
      </div>

      {/* Right Provenance & Bot Grants Side Paper */}
      {activeTab === "inProgress" && inProgress.detailPanelProps !== null ? (
        <SilanInProgressDetailPanel {...inProgress.detailPanelProps} />
      ) : activeTab !== "inProgress" && detailVisible && detailEntry !== null ? (
        <SilanHerDetailPanel
          environmentId={environmentId}
          entry={detailEntry}
          scopeLabel={formatScopeLabel(detailEntry)}
          kindLabel={formatKindLabel(detailEntry.kind)}
          sensitivityLabel={formatSensitivityLabel(detailEntry.sensitivity)}
          originLabel={formatOriginLabel(detailEntry)}
          spacesById={spacesById}
          conversationTitles={conversationTitles}
          botRoster={botRoster}
          canMutate={canMutateMemory}
          canRevokeGrant={canRevokeGrant}
          busy={busyKey !== null}
          onClose={() => setDetailId(null)}
          onTogglePin={(entry) => void handleTogglePin([entry.id])}
          onStartEdit={(entry) => {
            setEditingId(entry.id);
            setEditingBody(entry.body);
          }}
          onForget={(entry) => handleForgetEntries([entry.id])}
          onRevokeGrant={handleRevokeGrant}
          onOpenTopic={openTopic}
          onOpenNote={openNote}
        />
      ) : null}

      {/* Keyboard Shortcuts Help Dialog */}
      <SilanHerShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />

      {/* Move Scope Dialog */}
      <SilanHerMoveScopeDialog
        open={moveScopeTargets !== null}
        targetCount={moveScopeTargets?.length ?? 0}
        spaces={spaces}
        globalLabel={globalLabel}
        busy={busyKey !== null}
        onOpenChange={(open) => {
          if (!open) setMoveScopeTargets(null);
        }}
        onSelectScope={(spaceId) => {
          if (moveScopeTargets) {
            void handleMoveScope(moveScopeTargets, spaceId);
          }
        }}
      />

      {/* Undo Consolidation Batch Confirm Dialog */}
      <SilanHerUndoBatchDialog
        open={undoConfirmBatch !== null}
        batchSummary={undoConfirmBatch ? formatConsolidationBatchSummary(undoConfirmBatch, gt) : ""}
        batchTimeLabel={
          undoConfirmBatch ? formatShortSilanMonthDay(undoConfirmBatch.batch.createdAt) : ""
        }
        busy={busyKey === "undo-batch"}
        onOpenChange={(open) => {
          if (!open) setUndoConfirmBatch(null);
        }}
        onConfirm={() => void handleConfirmUndoBatch()}
      />
    </div>
  );
}
