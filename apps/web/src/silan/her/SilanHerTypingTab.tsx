// @effect-diagnostics globalDate:off -- Relative timestamps and local time-range filters follow the user's calendar.
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanMemoryId } from "@t3tools/contracts/silan/domain";
import type {
  ImeAppScene,
  ImeTypingEvent,
  ImeTypingEventKind,
  ImeTypingExportFormat,
} from "@t3tools/contracts/silan/ime";
import { Link } from "@tanstack/react-router";
import { T, useGT, useLocale } from "gt-react";
import { ChevronDownIcon, SearchIcon } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";

import { SilanPaperCallout } from "../../components/silan/SilanPaper";
import { showSilanUndoToast } from "../../components/silan/silanUndoToast";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { observeResize } from "../../lib/observeResize";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { silanSettingsSearch } from "../shell/silanSearch";
import { formatShortTimestamp } from "./inProgress/silanInProgressFormat";
import { SILAN_HER_VIRTUALIZE_THRESHOLD, computeVirtualWindow } from "./silanHer.logic";
import { SilanHerTypingDeleteDialog } from "./SilanHerModals";
import {
  DEFAULT_SILAN_HER_TYPING_FILTERS,
  SILAN_HER_TYPING_QUERY_MAX_LENGTH,
  SILAN_HER_TYPING_SCENES,
  applyTypingEventOverrides,
  buildDeleteImeEventsParams,
  buildExportImeEventsParams,
  buildListImeEventsParams,
  formatTypingDeviceLabel,
  hasActiveTypingFilters,
  mergeTypingEventPages,
  openTypingDeleteConfirm,
  resolveTypingExportFilename,
  toggleTypingDeleteUnconfirmedMemories,
  type SilanHerTypingDeleteConfirmMode,
  type SilanHerTypingDeleteConfirmState,
  type SilanHerTypingFilters,
  type SilanHerTypingSceneFilter,
  type SilanHerTypingTimeRange,
} from "./silanHerTyping.logic";
import {
  deleteImeEventsRpcCommand,
  downloadTypingExportFile,
  exportImeEventsRpcCommand,
  listImeEventsRpcCommand,
  promoteImeEventRpcCommand,
  silanImeEventsQueryAtom,
} from "./silanHerTypingQueries";

export interface SilanHerTypingTabProps {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly scrollContainerRef: RefObject<HTMLDivElement | null>;
  readonly onInspectMemory: (memoryId: SilanMemoryId) => void;
  readonly onMemoryChanged: () => void;
}

export function SilanHerTypingTab({
  environmentId,
  explicitEnvironmentId,
  scrollContainerRef,
  onInspectMemory,
  onMemoryChanged,
}: SilanHerTypingTabProps) {
  const gt = useGT();
  const locale = useLocale();

  const canExport = useAtomValue(exportImeEventsRpcCommand.permissionAtom(environmentId));
  const canDelete = useAtomValue(deleteImeEventsRpcCommand.permissionAtom(environmentId));
  const canPromote = useAtomValue(promoteImeEventRpcCommand.permissionAtom(environmentId));

  const listEventsCmd = useAtomCommand(listImeEventsRpcCommand, { reportFailure: false });
  const exportEventsCmd = useAtomCommand(exportImeEventsRpcCommand, { reportFailure: false });
  const deleteEventsCmd = useAtomCommand(deleteImeEventsRpcCommand, { reportFailure: false });
  const promoteEventCmd = useAtomCommand(promoteImeEventRpcCommand, { reportFailure: false });

  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [deviceSessionId, setDeviceSessionId] = useState("all");
  const [selectedDeviceLabel, setSelectedDeviceLabel] = useState<string | null>(null);
  const [scene, setScene] = useState<SilanHerTypingSceneFilter>("all");
  const [timeRange, setTimeRange] = useState<SilanHerTypingTimeRange>("all");
  const [filterNow, setFilterNow] = useState(() => new Date());

  const [extraPages, setExtraPages] = useState<{
    readonly filterKey: string;
    readonly events: ReadonlyArray<ImeTypingEvent>;
    readonly nextCursor: number | null;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<SilanHerTypingDeleteConfirmState | null>(null);
  const [promotedOverrides, setPromotedOverrides] = useState<ReadonlyMap<string, SilanMemoryId>>(
    () => new Map(),
  );
  const [deletedIds, setDeletedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [scrollMetrics, setScrollMetrics] = useState({ scrollTop: 0, viewportHeight: 720 });
  const listContainerRef = useRef<HTMLDivElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounces server-side FTS search against the IME typing inbox
  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed.length === 0 || trimmed === debouncedQuery) return;
    const timer = window.setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [searchInput, debouncedQuery]);

  const filters: SilanHerTypingFilters = {
    query: debouncedQuery,
    deviceSessionId,
    scene,
    timeRange,
  };
  const listParams = buildListImeEventsParams(filters, filterNow);
  const filterKey = JSON.stringify(listParams);

  const eventsQuery = useEnvironmentQuery(
    silanImeEventsQueryAtom({
      environmentId,
      input: { environmentId, filterKey, params: listParams },
    }),
  );

  const activeExtraPages = extraPages?.filterKey === filterKey ? extraPages : null;
  const mergedEvents = mergeTypingEventPages(
    eventsQuery.data?.events ?? [],
    activeExtraPages?.events ?? [],
  );
  const visibleEvents = applyTypingEventOverrides(mergedEvents, {
    promotedMemoryByEventId: promotedOverrides,
    deletedEventIds: deletedIds,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks scroll viewport bounds for typing list virtualization above threshold
  useEffect(() => {
    if (visibleEvents.length <= SILAN_HER_VIRTUALIZE_THRESHOLD) return;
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
  }, [scrollContainerRef, visibleEvents.length]);

  const isFiltered = hasActiveTypingFilters(filters) || searchInput.trim().length > 0;
  const isInitialLoading = eventsQuery.isPending && eventsQuery.data === null && !isFiltered;
  const isInitialError = eventsQuery.error !== null && eventsQuery.data === null && !isFiltered;
  const isRefreshingFiltered = eventsQuery.isPending && eventsQuery.data === null && isFiltered;
  const isSearchPending = searchInput.trim() !== debouncedQuery || isRefreshingFiltered;

  const devices = eventsQuery.data?.devices ?? [];
  const rawTotalCount = eventsQuery.data?.totalCount ?? 0;
  const hiddenLoadedCount = mergedEvents.length - visibleEvents.length;
  const totalCount = Math.max(0, rawTotalCount - hiddenLoadedCount);
  const hasAnyEvents = totalCount > 0 || devices.length > 0;
  const isFirstTimeEmpty =
    !isFiltered && eventsQuery.data !== null && totalCount === 0 && visibleEvents.length === 0;
  const nextCursor = activeExtraPages
    ? activeExtraPages.nextCursor
    : (eventsQuery.data?.nextCursor ?? null);

  const virtualWindow = computeVirtualWindow({
    itemCount: visibleEvents.length,
    scrollTop: scrollMetrics.scrollTop,
    viewportHeight: scrollMetrics.viewportHeight,
  });
  const renderedRows = visibleEvents.slice(virtualWindow.start, virtualWindow.end);

  const unknownDeviceFallback = gt("Unknown device", { $context: "silan her typing device" });
  const settingsSearch = silanSettingsSearch(explicitEnvironmentId);

  const formatSceneLabel = (value: ImeAppScene): string => {
    switch (value) {
      case "chat":
        return gt("Chat", { $context: "silan her typing scene" });
      case "email":
        return gt("Email", { $context: "silan her typing scene" });
      case "note":
        return gt("Notes", { $context: "silan her typing scene" });
      case "code":
        return gt("Code", { $context: "silan her typing scene" });
      case "browser":
        return gt("Browser", { $context: "silan her typing scene" });
      case "general":
        return gt("General", { $context: "silan her typing scene" });
    }
  };

  const formatKindLabel = (kind: ImeTypingEventKind): string | null => {
    switch (kind) {
      case "committed_text":
        return null;
      case "ai_ask":
        return gt("Ask Silan", { $context: "silan her typing kind" });
      case "ai_rewrite":
        return gt("Rewrite", { $context: "silan her typing kind" });
      case "voice_polish":
        return gt("Voice polish", { $context: "silan her typing kind" });
      case "ai_completion":
        return gt("Completion", { $context: "silan her typing kind" });
    }
  };

  const formatTimeRangeLabel = (range: SilanHerTypingTimeRange): string => {
    switch (range) {
      case "all":
        return gt("All", { $context: "silan her typing time range" });
      case "today":
        return gt("Today", { $context: "silan her typing time range" });
      case "7d":
        return gt("7 days", { $context: "silan her typing time range" });
      case "30d":
        return gt("30 days", { $context: "silan her typing time range" });
    }
  };

  const timeRangeOptions: ReadonlyArray<SilanHerTypingTimeRange> = ["all", "today", "7d", "30d"];

  const deviceOptions = (() => {
    const options = devices.map((device) => ({
      id: device.deviceSessionId,
      label: formatTypingDeviceLabel(
        device.deviceLabel,
        device.deviceSessionId,
        unknownDeviceFallback,
      ),
    }));
    if (
      deviceSessionId !== "all" &&
      !options.some((option) => option.id === deviceSessionId) &&
      selectedDeviceLabel !== null
    ) {
      options.push({ id: deviceSessionId, label: selectedDeviceLabel });
    }
    return options;
  })();

  const activeFilterSummary = (() => {
    const parts: string[] = [];
    if (filters.query.trim()) {
      parts.push(`“${filters.query.trim()}”`);
    }
    if (filters.deviceSessionId !== "all") {
      const match = deviceOptions.find((option) => option.id === filters.deviceSessionId);
      parts.push(
        match?.label ??
          formatTypingDeviceLabel(null, filters.deviceSessionId, unknownDeviceFallback),
      );
    }
    if (filters.scene !== "all") {
      parts.push(formatSceneLabel(filters.scene));
    }
    if (filters.timeRange !== "all") {
      parts.push(formatTimeRangeLabel(filters.timeRange));
    }
    return parts.join(" · ");
  })();

  const handleClearFilters = () => {
    setSearchInput("");
    setDebouncedQuery("");
    setDeviceSessionId(DEFAULT_SILAN_HER_TYPING_FILTERS.deviceSessionId);
    setSelectedDeviceLabel(null);
    setScene(DEFAULT_SILAN_HER_TYPING_FILTERS.scene);
    setTimeRange(DEFAULT_SILAN_HER_TYPING_FILTERS.timeRange);
    setExtraPages(null);
    setActionError(null);
  };

  const handleLoadMore = async () => {
    if (nextCursor === null || loadingMore) return;
    setLoadingMore(true);
    setActionError(null);
    const res = await listEventsCmd({
      environmentId,
      input: buildListImeEventsParams(filters, filterNow, { before: nextCursor }),
    });
    setLoadingMore(false);
    if (res._tag === "Success") {
      setExtraPages((prev) => ({
        filterKey,
        events: [...(prev && prev.filterKey === filterKey ? prev.events : []), ...res.value.events],
        nextCursor: res.value.nextCursor,
      }));
    } else {
      setActionError(
        gt("Could not load more typing entries.", { $context: "silan her typing error" }),
      );
    }
  };

  const handlePromote = async (event: ImeTypingEvent) => {
    if (!canPromote || busyKey !== null) return;
    setBusyKey(`promote:${event.eventId}`);
    setActionError(null);
    const res = await promoteEventCmd({
      environmentId,
      input: { eventId: event.eventId },
    });
    setBusyKey(null);
    if (res._tag === "Success") {
      const memoryId = res.value.memory.id;
      setPromotedOverrides((prev) => {
        const next = new Map(prev);
        next.set(event.eventId, memoryId);
        return next;
      });
      eventsQuery.refresh();
      onMemoryChanged();
      showSilanUndoToast({
        message: res.value.alreadyPromoted
          ? gt("Already saved to Memory.", { $context: "silan her typing promote toast" })
          : gt("Saved to Memory for review.", { $context: "silan her typing promote toast" }),
      });
    } else {
      setActionError(
        gt("Could not save this typing entry to Memory.", { $context: "silan her typing error" }),
      );
    }
  };

  const handleDeleteRow = async (event: ImeTypingEvent) => {
    if (!canDelete || busyKey !== null) return;
    setBusyKey(`delete:${event.eventId}`);
    setActionError(null);
    const res = await deleteEventsCmd({
      environmentId,
      input: { eventIds: [event.eventId] },
    });
    setBusyKey(null);
    if (res._tag === "Success") {
      setDeletedIds((prev) => {
        const next = new Set(prev);
        next.add(event.eventId);
        return next;
      });
      eventsQuery.refresh();
      showSilanUndoToast({
        message: gt("Deleted typing entry.", { $context: "silan her typing delete toast" }),
      });
    } else {
      setActionError(
        gt("Could not delete this typing entry.", { $context: "silan her typing error" }),
      );
    }
  };

  const handleOpenDeleteConfirm = (mode: SilanHerTypingDeleteConfirmMode) => {
    const next = openTypingDeleteConfirm({
      mode,
      filters,
      matchingCount: totalCount,
      hasAnyEvents,
    });
    if (next !== null) {
      setDeleteConfirm(next);
    }
  };

  const handleConfirmBulkDelete = async () => {
    if (!canDelete || deleteConfirm === null || busyKey !== null) return;
    const payload = buildDeleteImeEventsParams(deleteConfirm, filters, filterNow);
    if (payload === null) {
      setDeleteConfirm(null);
      return;
    }
    const mode = deleteConfirm.mode;
    setBusyKey("delete-bulk");
    setActionError(null);
    const res = await deleteEventsCmd({
      environmentId,
      input: payload,
    });
    setBusyKey(null);
    setDeleteConfirm(null);
    if (res._tag === "Success") {
      setExtraPages(null);
      setDeletedIds((prev) => {
        const next = new Set(prev);
        for (const item of visibleEvents) {
          next.add(item.eventId);
        }
        return next;
      });
      if (mode === "all") {
        setSearchInput("");
        setDebouncedQuery("");
        setDeviceSessionId("all");
        setSelectedDeviceLabel(null);
        setScene("all");
        setTimeRange("all");
      }
      eventsQuery.refresh();
      if (res.value.deletedCandidateMemoryCount > 0) {
        onMemoryChanged();
      }
      showSilanUndoToast({
        message:
          res.value.deletedCandidateMemoryCount > 0
            ? gt("Deleted {count} typing entries and {memoryCount} candidate memories.", {
                count: res.value.deletedCount,
                memoryCount: res.value.deletedCandidateMemoryCount,
                $context: "silan her typing delete toast",
              })
            : gt("Deleted {count} typing entries.", {
                count: res.value.deletedCount,
                $context: "silan her typing delete toast",
              }),
      });
    } else {
      setActionError(
        gt("Could not delete typing entries.", { $context: "silan her typing error" }),
      );
    }
  };

  const handleExport = async (format: ImeTypingExportFormat) => {
    if (!canExport || busyKey !== null) return;
    setBusyKey("export");
    setActionError(null);
    const res = await exportEventsCmd({
      environmentId,
      input: buildExportImeEventsParams(format, filters, filterNow),
    });
    setBusyKey(null);
    if (res._tag === "Success") {
      const filename = resolveTypingExportFilename({
        serverFilename: res.value.filename,
        format,
        exportedAt: res.value.exportedAt,
      });
      downloadTypingExportFile(res.value.content, filename, res.value.mimeType);
      showSilanUndoToast({
        message: gt("Exported {filename} ({count} entries).", {
          filename,
          count: res.value.eventCount,
          $context: "silan her typing export toast",
        }),
      });
    } else {
      setActionError(gt("Could not export typing data.", { $context: "silan her typing error" }));
    }
  };

  if (isInitialLoading) {
    return (
      <div className="flex flex-col gap-3.5 py-2" aria-busy="true" data-silan-her-loading="">
        <div className="text-xs text-muted-foreground">
          <T context="silan her typing loading">Loading typing history…</T>
        </div>
        <div className="flex flex-col gap-1.75 py-2">
          <div data-silan-her-static-bar="" className="w-[74%]" />
          <div data-silan-her-static-bar="sm" className="w-[38%]" />
        </div>
        <div className="flex flex-col gap-1.75 py-2">
          <div data-silan-her-static-bar="" className="w-[88%]" />
          <div data-silan-her-static-bar="sm" className="w-[30%]" />
        </div>
        <div className="flex flex-col gap-1.75 py-2">
          <div data-silan-her-static-bar="" className="w-[62%]" />
          <div data-silan-her-static-bar="sm" className="w-[44%]" />
        </div>
      </div>
    );
  }

  if (isInitialError) {
    return (
      <div
        role="alert"
        data-silan-her-error=""
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-silan-mist px-4 py-3.5"
      >
        <div>
          <div className="text-sm font-medium text-destructive-foreground">
            <T context="silan her typing error title">Could not load typing history</T>
          </div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            <T context="silan her typing error desc">
              Check the connection to this computer and try again.
            </T>
          </div>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="compact"
          onClick={() => {
            setFilterNow(new Date());
            eventsQuery.refresh();
          }}
        >
          <T>Retry</T>
        </Button>
      </div>
    );
  }

  if (isFirstTimeEmpty) {
    return (
      <div
        data-silan-her-empty="typing-first-time"
        className="flex flex-col items-center gap-2.5 px-4 py-13 text-center"
      >
        <h2 className="text-base font-medium text-foreground">
          <T context="silan her typing empty title">No typing data synced yet</T>
        </h2>
        <p className="max-w-100 text-sm leading-5.5 text-muted-foreground">
          <T context="silan her typing empty desc">
            Open Settings → Sharing &amp; access and create a pairing link with the Silan IME preset
            to pair your keyboard.
          </T>
        </p>
        <Button
          variant="default"
          size="compact"
          render={<Link to="/settings/access" search={settingsSearch} />}
        >
          <T context="silan her typing empty cta">Open Sharing &amp; access</T>
        </Button>
      </div>
    );
  }

  const canDeleteMatching = canDelete && hasActiveTypingFilters(filters) && totalCount > 0;
  const canClearAll = canDelete && hasAnyEvents;

  return (
    <div data-silan-her-typing-tab="">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div data-silan-her-search-box="">
          <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            type="search"
            value={searchInput}
            maxLength={SILAN_HER_TYPING_QUERY_MAX_LENGTH}
            onChange={(event) => {
              const nextValue = event.target.value;
              setSearchInput(nextValue);
              if (nextValue.trim().length === 0) {
                setDebouncedQuery("");
              }
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Escape") {
                event.preventDefault();
                if (searchInput) {
                  setSearchInput("");
                  setDebouncedQuery("");
                } else {
                  event.currentTarget.blur();
                }
              }
            }}
            placeholder={gt("Search typing history…", {
              $context: "silan her typing search placeholder",
            })}
            aria-label={gt("Search typing history", {
              $context: "silan her typing search label",
            })}
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          <span className="text-2xs whitespace-nowrap text-muted-foreground tabular-nums">
            {isSearchPending
              ? gt("Searching…", { $context: "silan her search status" })
              : debouncedQuery.length > 0
                ? gt("{count, plural, one {{count} hit} other {{count} hits}}", {
                    count: totalCount,
                    $context: "silan her search status",
                  })
                : ""}
          </span>
        </div>

        {canExport ? (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  disabled={busyKey !== null || totalCount === 0}
                />
              }
            >
              <span>
                {busyKey === "export" ? (
                  <T context="silan her typing export">Exporting…</T>
                ) : (
                  <T context="silan her typing export">Export</T>
                )}
              </span>
              <ChevronDownIcon aria-hidden="true" />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={() => void handleExport("json")}>
                <T context="silan her typing export">Export as JSON (.json)</T>
              </MenuItem>
              <MenuItem onClick={() => void handleExport("markdown")}>
                <T context="silan her typing export">Export as Markdown (.md)</T>
              </MenuItem>
            </MenuPopup>
          </Menu>
        ) : null}
      </div>

      <div className="mb-5 flex flex-wrap items-center justify-between gap-x-3.5 gap-y-2">
        <div
          className="flex flex-wrap items-center gap-1"
          role="group"
          aria-label={gt("Filter by time range", { $context: "silan her typing filter bar" })}
        >
          {timeRangeOptions.map((range) => (
            <button
              key={range}
              type="button"
              data-silan-her-scope-btn=""
              aria-pressed={timeRange === range}
              onClick={() => {
                setTimeRange(range);
                setFilterNow(new Date());
                setExtraPages(null);
              }}
            >
              {formatTimeRangeLabel(range)}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <select
            data-silan-her-quiet-select=""
            aria-label={gt("Filter by device", { $context: "silan her typing filter bar" })}
            value={deviceSessionId}
            onChange={(event) => {
              const nextId = event.target.value;
              setDeviceSessionId(nextId);
              const matched = deviceOptions.find((option) => option.id === nextId);
              setSelectedDeviceLabel(matched?.label ?? null);
              setExtraPages(null);
            }}
          >
            <option value="all">
              {gt("All devices", { $context: "silan her typing device filter" })}
            </option>
            {deviceOptions.map((device) => (
              <option key={device.id} value={device.id}>
                {device.label}
              </option>
            ))}
          </select>

          <select
            data-silan-her-quiet-select=""
            aria-label={gt("Filter by scene", { $context: "silan her typing filter bar" })}
            value={scene}
            onChange={(event) => {
              setScene(event.target.value as SilanHerTypingSceneFilter);
              setExtraPages(null);
            }}
          >
            <option value="all">
              {gt("All scenes", { $context: "silan her typing scene filter" })}
            </option>
            {SILAN_HER_TYPING_SCENES.map((sceneOption) => (
              <option key={sceneOption} value={sceneOption}>
                {formatSceneLabel(sceneOption)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {actionError ? (
        <div className="mb-4">
          <SilanPaperCallout tone="danger" role="alert">
            {actionError}
          </SilanPaperCallout>
        </div>
      ) : null}

      {eventsQuery.error !== null && eventsQuery.data === null ? (
        <div
          role="alert"
          className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-silan-mist px-4 py-3"
        >
          <span className="text-xs text-destructive-foreground">
            <T context="silan her typing error title">Could not load typing history</T>
          </span>
          <Button
            type="button"
            variant="secondary"
            size="compact"
            onClick={() => eventsQuery.refresh()}
          >
            <T>Retry</T>
          </Button>
        </div>
      ) : null}

      <section className="mb-7">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2.5 border-b border-border pb-2">
          <h2 className="text-xs font-medium text-muted-foreground tabular-nums">
            {gt("Typing entries · {count}", {
              count: totalCount,
              $context: "silan her typing list heading",
            })}
          </h2>
          {canDeleteMatching || canClearAll ? (
            <div className="flex flex-wrap items-center gap-1">
              {canDeleteMatching ? (
                <Button
                  type="button"
                  variant="destructive-text"
                  size="compact"
                  disabled={busyKey !== null}
                  onClick={() => handleOpenDeleteConfirm("filtered")}
                >
                  <T context="silan her typing bulk action">Delete matching</T>
                </Button>
              ) : null}
              {canClearAll ? (
                <Button
                  type="button"
                  variant="destructive-text"
                  size="compact"
                  disabled={busyKey !== null}
                  onClick={() => handleOpenDeleteConfirm("all")}
                >
                  <T context="silan her typing bulk action">Clear all</T>
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>

        {isRefreshingFiltered ? (
          <div className="flex flex-col gap-3.5 py-2" aria-busy="true">
            <div className="flex flex-col gap-1.75 py-2">
              <div data-silan-her-static-bar="" className="w-[70%]" />
              <div data-silan-her-static-bar="sm" className="w-[34%]" />
            </div>
            <div className="flex flex-col gap-1.75 py-2">
              <div data-silan-her-static-bar="" className="w-[84%]" />
              <div data-silan-her-static-bar="sm" className="w-[28%]" />
            </div>
          </div>
        ) : visibleEvents.length === 0 ? (
          <div
            data-silan-her-empty="typing-no-match"
            className="flex flex-col items-center gap-2.5 px-4 py-13 text-center"
          >
            <p className="text-base font-medium text-foreground">
              <T context="silan her typing no-match title">No typing entries match these filters</T>
            </p>
            <p className="max-w-100 text-sm leading-5.5 text-muted-foreground">
              <T context="silan her typing no-match desc">
                Try another keyword, or broaden your device, scene, and time range filters.
              </T>
            </p>
            <Button
              type="button"
              variant="primary-text"
              size="compact"
              onClick={handleClearFilters}
            >
              <T context="silan her no-match clear">Clear filters</T>
            </Button>
          </div>
        ) : (
          <>
            <div
              ref={listContainerRef}
              role="list"
              aria-label={gt("Typing history", { $context: "silan her typing list label" })}
              data-virtualized={virtualWindow.virtualized ? "true" : undefined}
              className="flex flex-col"
            >
              {virtualWindow.topSpacerPx > 0 ? (
                <div aria-hidden="true" style={{ height: virtualWindow.topSpacerPx }} />
              ) : null}

              {renderedRows.map((event) => {
                const timeLabel = formatShortTimestamp(event.occurredAt, filterNow, locale, gt);
                const sceneLabel = formatSceneLabel(event.scene);
                const kindLabel = formatKindLabel(event.kind);
                const deviceLabel = formatTypingDeviceLabel(
                  event.deviceLabel,
                  event.deviceSessionId,
                  unknownDeviceFallback,
                );
                const isPromoted = event.digestedMemoryId !== null;
                const rowBusy =
                  busyKey === `promote:${event.eventId}` || busyKey === `delete:${event.eventId}`;

                return (
                  <div
                    key={event.eventId}
                    role="listitem"
                    data-silan-her-row=""
                    data-silan-her-typing-row-id={event.eventId}
                    className="group border-b border-border/60 last:border-b-0"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-sm leading-6 break-words whitespace-pre-wrap text-foreground">
                        {isPromoted ? (
                          <span className="me-1.5 rounded-sm bg-silan-mist px-1.5 py-0.5 text-xs font-medium text-foreground">
                            <T context="silan her typing promoted badge">Promoted</T>
                          </span>
                        ) : null}
                        {event.text}
                      </div>
                      <div className="mt-0.75 flex flex-wrap items-center gap-1.25 text-xs leading-4.5 text-muted-foreground tabular-nums">
                        <span>{timeLabel}</span>
                        <span aria-hidden="true">·</span>
                        <span>{sceneLabel}</span>
                        {event.appLabel ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-foreground/80">{event.appLabel}</span>
                          </>
                        ) : null}
                        {kindLabel ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{kindLabel}</span>
                          </>
                        ) : null}
                        <span aria-hidden="true">·</span>
                        <span>{deviceLabel}</span>
                      </div>
                    </div>

                    {canPromote || canDelete ? (
                      <div data-silan-her-row-actions="">
                        {isPromoted ? (
                          <Button
                            type="button"
                            variant="primary-text"
                            size="compact"
                            disabled={busyKey !== null}
                            onClick={() => onInspectMemory(event.digestedMemoryId!)}
                          >
                            <T context="silan her typing row action">View memory</T>
                          </Button>
                        ) : canPromote ? (
                          <Button
                            type="button"
                            variant="ghost-muted"
                            size="compact"
                            disabled={busyKey !== null}
                            onClick={() => void handlePromote(event)}
                          >
                            {busyKey === `promote:${event.eventId}` ? (
                              <T context="silan her typing row action">Saving…</T>
                            ) : (
                              <T context="silan her typing row action">Remember</T>
                            )}
                          </Button>
                        ) : null}

                        {canDelete ? (
                          <Button
                            type="button"
                            variant="destructive-text"
                            size="compact"
                            disabled={busyKey !== null || rowBusy}
                            onClick={() => void handleDeleteRow(event)}
                          >
                            {busyKey === `delete:${event.eventId}` ? (
                              <T context="silan her typing row action">Deleting…</T>
                            ) : (
                              <T context="silan her typing row action">Delete</T>
                            )}
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}

              {virtualWindow.bottomSpacerPx > 0 ? (
                <div aria-hidden="true" style={{ height: virtualWindow.bottomSpacerPx }} />
              ) : null}
            </div>

            {nextCursor !== null ? (
              <div className="mt-4 flex justify-center">
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  disabled={loadingMore}
                  onClick={() => void handleLoadMore()}
                >
                  {loadingMore ? (
                    <T context="silan her load more">Loading…</T>
                  ) : (
                    <T context="silan her load more">Load more</T>
                  )}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </section>

      <SilanHerTypingDeleteDialog
        open={deleteConfirm !== null}
        mode={deleteConfirm?.mode ?? "filtered"}
        matchingCount={deleteConfirm?.matchingCount ?? 0}
        filterSummary={activeFilterSummary}
        deleteUnconfirmedMemories={deleteConfirm?.deleteUnconfirmedMemories ?? false}
        busy={busyKey === "delete-bulk"}
        onDeleteUnconfirmedMemoriesChange={(checked) =>
          setDeleteConfirm((prev) => toggleTypingDeleteUnconfirmedMemories(prev, checked))
        }
        onOpenChange={(open) => {
          if (!open) setDeleteConfirm(null);
        }}
        onConfirm={() => void handleConfirmBulkDelete()}
      />
    </div>
  );
}
