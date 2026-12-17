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
  SilanMemorySuppression,
} from "@t3tools/contracts/silan/memory";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { T, useGT } from "gt-react";
import { CheckIcon, EllipsisIcon, SearchIcon } from "lucide-react";
import type { RefObject } from "react";

import { formatShortSilanMonthDay } from "../../components/silan/SilanConversation.logic";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { cn } from "../../lib/utils";
import {
  SilanHerCandidatesSection,
  SilanHerSuppressionsSection,
} from "./SilanHerCandidatesSection";
import { SilanHerRestoreBanner } from "./SilanHerConsolidationTab";
import {
  SILAN_HER_SEARCH_LIMIT,
  resolveSilanHerDefaultRecordScope,
  serializeSilanHerScopeFilter,
  toggleBatchSelectionId,
  type SilanHerKindFilter,
  type SilanHerScopeFilter,
  type SilanHerSensitivityFilter,
  type SilanHerStatusFilter,
  type computeVirtualWindow,
  type projectSilanHerConsoleView,
} from "./silanHer.logic";
import type { SilanHerLabelFormatters } from "./silanHerLabels";

type RecordableMemoryKind = Exclude<SilanMemoryEntryKind, "workingRule" | "skill">;

export interface SilanHerScopeButton {
  readonly filter: SilanHerScopeFilter;
  readonly key: string;
  readonly label: string;
}

export interface SilanHerAboutSectionProps {
  readonly environmentId: EnvironmentId;
  readonly isInitialLoading: boolean;
  readonly isInitialError: boolean;
  readonly view: ReturnType<typeof projectSilanHerConsoleView>;
  readonly spaces: ReadonlyArray<SilanSpaceEntry>;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
  readonly globalLabel: string;
  readonly labels: SilanHerLabelFormatters;
  readonly scopeFilter: SilanHerScopeFilter;
  readonly scopeButtons: ReadonlyArray<SilanHerScopeButton>;
  readonly kindFilter: SilanHerKindFilter;
  readonly sensFilter: SilanHerSensitivityFilter;
  readonly statusFilter: SilanHerStatusFilter;
  readonly searchQuery: string;
  readonly searching: boolean;
  readonly isSearchActive: boolean;
  /** The search page came back full: more matches exist than are listed. */
  readonly searchCapped: boolean;
  readonly searchError: string | null;
  readonly recordOpen: boolean;
  readonly recordBody: string;
  readonly recordScopeId: SilanSpaceId | null;
  readonly recordKind: RecordableMemoryKind;
  readonly recordSensitivity: SilanMemorySensitivity;
  readonly canMutateMemory: boolean;
  readonly canAcknowledgeRestoration: boolean;
  readonly busyKey: string | null;
  readonly latestUnacknowledgedRestoration: SilanMemoryRestorationRecord | null;
  readonly unacknowledgedRestorationCount: number;
  readonly resolvedFocusedId: SilanMemoryId | null;
  readonly visibleSelectedIds: ReadonlySet<SilanMemoryId>;
  readonly editingId: SilanMemoryId | null;
  readonly editingBody: string;
  readonly virtualWindow: ReturnType<typeof computeVirtualWindow>;
  readonly renderedRows: ReadonlyArray<SilanMemoryEntry>;
  readonly nextCursor: number | null;
  readonly loadingMore: boolean;
  readonly suppressions: ReadonlyArray<SilanMemorySuppression>;
  readonly blockedOpen: boolean;
  readonly searchInputRef: RefObject<HTMLInputElement | null>;
  readonly recordTextareaRef: RefObject<HTMLTextAreaElement | null>;
  readonly inlineEditRef: RefObject<HTMLTextAreaElement | null>;
  readonly listContainerRef: RefObject<HTMLDivElement | null>;
  readonly onRetryInitial: () => void;
  readonly onRetrySearch: () => void;
  readonly onSearchQueryChange: (next: string) => void;
  readonly onSelectScopeKey: (key: string) => void;
  readonly onKindFilterChange: (next: SilanHerKindFilter) => void;
  readonly onSensFilterChange: (next: SilanHerSensitivityFilter) => void;
  readonly onStatusFilterChange: (next: SilanHerStatusFilter) => void;
  readonly onClearAllFilters: () => void;
  readonly onOpenRecordWithDefaultScope: (scopeId: SilanSpaceId | null) => void;
  readonly onCloseRecord: () => void;
  readonly onRecordBodyChange: (next: string) => void;
  readonly onRecordScopeIdChange: (next: SilanSpaceId | null) => void;
  readonly onRecordKindChange: (next: RecordableMemoryKind) => void;
  readonly onRecordSensitivityChange: (next: SilanMemorySensitivity) => void;
  readonly onSaveRecord: () => void;
  readonly onInspectRestoredMemory: (memoryId: SilanMemoryId) => void;
  readonly onAcknowledgeRestoration: (restorationId: SilanMemoryRestorationId) => void;
  readonly onResolveCandidate: (
    entry: SilanMemoryEntry,
    mode: "confirm" | "reject" | "block" | "keepExisting" | "replaceWithCandidate" | "keepBoth",
  ) => void;
  readonly onOpenNote: (pageId: SilanWorkObjectId, blockId?: SilanNoteBlockId) => void;
  readonly onFocusRow: (id: SilanMemoryId) => void;
  readonly onToggleDetailRow: (id: SilanMemoryId) => void;
  readonly onOpenDetailRow: (id: SilanMemoryId) => void;
  readonly onToggleSelectRow: (
    updater: (prev: ReadonlySet<SilanMemoryId>) => ReadonlySet<SilanMemoryId>,
  ) => void;
  readonly onStartInlineEdit: (entry: SilanMemoryEntry) => void;
  readonly onCancelInlineEdit: () => void;
  readonly onEditingBodyChange: (next: string) => void;
  readonly onSaveInlineEdit: (entry: SilanMemoryEntry) => void;
  readonly onTogglePin: (ids: ReadonlyArray<SilanMemoryId>) => void;
  readonly onRequestMoveScope: (ids: ReadonlyArray<SilanMemoryId>) => void;
  readonly onTogglePause: (ids: ReadonlyArray<SilanMemoryId>) => void;
  readonly onForgetEntries: (ids: ReadonlyArray<SilanMemoryId>) => void;
  readonly onLoadMore: () => void;
  readonly onToggleBlockedOpen: () => void;
  readonly onUnblockSuppression: (item: SilanMemorySuppression) => void;
}

export function SilanHerAboutSection(props: SilanHerAboutSectionProps) {
  const gt = useGT();
  const {
    environmentId,
    isInitialLoading,
    isInitialError,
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
    canMutateMemory,
    canAcknowledgeRestoration,
    busyKey,
    latestUnacknowledgedRestoration,
    unacknowledgedRestorationCount,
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
  } = props;
  const { formatKindLabel, formatSensitivityLabel, formatScopeLabel, formatRuleLabel } = labels;

  if (isInitialLoading) {
    return (
      <div className="flex flex-col gap-3.5 py-2" aria-busy="true" data-silan-her-loading="">
        <div className="text-xs text-muted-foreground">
          <T context="silan her loading state">Loading memories…</T>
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
            <T context="silan her error title">Could not connect to local memory store</T>
          </div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            <T context="silan her error desc">
              Your latest filters were not applied. Check the local service and retry.
            </T>
          </div>
        </div>
        <Button type="button" variant="secondary" size="compact" onClick={props.onRetryInitial}>
          <T>Retry</T>
        </Button>
      </div>
    );
  }

  if (view.isFirstTimeEmpty && !recordOpen) {
    return (
      <div
        data-silan-her-empty="first-time"
        className="flex flex-col items-center gap-2.5 px-4 py-13 text-center"
      >
        <h2 className="text-base font-medium text-foreground">
          <T context="silan her empty title">Nothing recorded yet</T>
        </h2>
        <p className="max-w-100 text-sm leading-5.5 text-muted-foreground">
          <T context="silan her empty desc">
            What you ask Silan to remember, and how you like things done, shows up here. You can
            edit or forget any entry.
          </T>
        </p>
        {canMutateMemory ? (
          <Button
            type="button"
            variant="default"
            size="compact"
            onClick={() =>
              props.onOpenRecordWithDefaultScope(resolveSilanHerDefaultRecordScope(scopeFilter))
            }
          >
            <T context="silan her empty cta">Record first entry</T>
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div data-silan-her-search-box="">
          <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="search"
            value={searchQuery}
            onChange={(event) => props.onSearchQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter") {
                event.preventDefault();
                const first = view.listEntries[0];
                if (first) {
                  props.onFocusRow(first.id);
                  event.currentTarget.blur();
                }
              } else if (event.key === "Escape") {
                event.preventDefault();
                if (searchQuery) {
                  props.onSearchQueryChange("");
                } else {
                  event.currentTarget.blur();
                }
              }
            }}
            placeholder={gt("Search memories, quotes, or spaces…", {
              $context: "silan her search placeholder",
            })}
            aria-label={gt("Search memories", {
              $context: "silan her search label",
            })}
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          <span className="text-2xs whitespace-nowrap text-muted-foreground tabular-nums">
            {searching
              ? gt("Searching…", { $context: "silan her search status" })
              : isSearchActive
                ? searchCapped
                  ? gt("{count}+ hits", {
                      count: view.listEntries.length,
                      $context: "silan her search status when results were capped",
                    })
                  : gt("{count} hits", {
                      count: view.listEntries.length,
                      $context: "silan her search status",
                    })
                : ""}
          </span>
          {!searchQuery ? <span data-silan-her-kbd-hint="">/</span> : null}
        </div>
        {canMutateMemory ? (
          <Button
            type="button"
            variant="default"
            size="compact"
            aria-expanded={recordOpen}
            onClick={() => {
              if (recordOpen) {
                props.onCloseRecord();
              } else {
                props.onOpenRecordWithDefaultScope(resolveSilanHerDefaultRecordScope(scopeFilter));
              }
            }}
          >
            <T context="silan her open record bar">Record</T>
          </Button>
        ) : null}
      </div>

      {canMutateMemory ? (
        <div data-silan-her-record-drawer="" data-open={recordOpen ? "true" : "false"}>
          <div inert={!recordOpen}>
            <form
              data-silan-her-record-card=""
              onSubmit={(event) => {
                event.preventDefault();
                props.onSaveRecord();
              }}
            >
              <textarea
                ref={recordTextareaRef}
                data-silan-her-record-input=""
                value={recordBody}
                maxLength={2000}
                onChange={(event) => props.onRecordBodyChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === "Escape") {
                    event.preventDefault();
                    props.onCloseRecord();
                  } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    props.onSaveRecord();
                  }
                }}
                placeholder={gt("Write a fact, working habit, or space rule to remember…", {
                  $context: "silan her record placeholder",
                })}
                aria-label={gt("New memory", {
                  $context: "silan her record input",
                })}
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <select
                    data-silan-her-quiet-select="paper"
                    aria-label={gt("Scope", { $context: "silan her record scope" })}
                    value={recordScopeId ?? ""}
                    onChange={(event) => {
                      const val = event.target.value;
                      props.onRecordScopeIdChange(val ? (val as SilanSpaceId) : null);
                    }}
                  >
                    <option value="">{globalLabel}</option>
                    {spaces.map((space) => (
                      <option key={space.id} value={space.id}>
                        {space.title}
                      </option>
                    ))}
                  </select>
                  <select
                    data-silan-her-quiet-select="paper"
                    aria-label={gt("Category", {
                      $context: "silan her record category",
                    })}
                    value={recordKind}
                    onChange={(event) => {
                      const next = event.target.value as RecordableMemoryKind;
                      props.onRecordKindChange(next);
                      if (next === "commemorative" || next === "witness") {
                        props.onRecordSensitivityChange("commemorative");
                      }
                    }}
                  >
                    <option value="fact">{formatKindLabel("fact")}</option>
                    <option value="preference">{formatKindLabel("preference")}</option>
                    <option value="commemorative">{formatKindLabel("commemorative")}</option>
                  </select>
                  <select
                    data-silan-her-quiet-select="paper"
                    aria-label={gt("Sensitivity", {
                      $context: "silan her record sensitivity",
                    })}
                    value={recordSensitivity}
                    onChange={(event) =>
                      props.onRecordSensitivityChange(event.target.value as SilanMemorySensitivity)
                    }
                  >
                    <option value="standard">
                      {gt("Standard (space-readable)", {
                        $context: "silan her record sensitivity option",
                      })}
                    </option>
                    <option value="sensitive">
                      {gt("Sensitive (no auto-Bot grant)", {
                        $context: "silan her record sensitivity option",
                      })}
                    </option>
                    <option value="commemorative">
                      {gt("Private commemorative (no auto-Bot grant)", {
                        $context: "silan her record sensitivity option",
                      })}
                    </option>
                  </select>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="compact"
                    disabled={busyKey === "record"}
                    onClick={props.onCloseRecord}
                  >
                    <T>Cancel</T>
                  </Button>
                  <Button
                    type="submit"
                    variant="default"
                    size="compact"
                    disabled={busyKey !== null || !recordBody.trim()}
                  >
                    <T context="silan her record submit">Save to memory</T>
                  </Button>
                </div>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      <div className="mb-5 flex flex-wrap items-center justify-between gap-x-3.5 gap-y-2">
        <div
          className="flex flex-wrap items-center gap-1"
          role="group"
          aria-label={gt("Filter by scope", { $context: "silan her filter bar" })}
        >
          {scopeButtons.map((btn) => {
            const pressed = serializeSilanHerScopeFilter(scopeFilter) === btn.key;
            return (
              <button
                key={btn.key}
                type="button"
                data-silan-her-scope-btn=""
                aria-pressed={pressed}
                onClick={() => props.onSelectScopeKey(btn.key)}
              >
                {btn.label}
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <select
            data-silan-her-quiet-select=""
            aria-label={gt("Filter by category", {
              $context: "silan her filter bar",
            })}
            value={kindFilter}
            onChange={(event) => props.onKindFilterChange(event.target.value as SilanHerKindFilter)}
          >
            <option value="all">{gt("All types", { $context: "silan her kind filter" })}</option>
            <option value="fact">{formatKindLabel("fact")}</option>
            <option value="preference">{formatKindLabel("preference")}</option>
            <option value="workingRule">{formatKindLabel("workingRule")}</option>
            <option value="commemorative">{formatKindLabel("commemorative")}</option>
            <option value="skill">{formatKindLabel("skill")}</option>
          </select>
          <select
            data-silan-her-quiet-select=""
            aria-label={gt("Filter by sensitivity", {
              $context: "silan her filter bar",
            })}
            value={sensFilter}
            onChange={(event) =>
              props.onSensFilterChange(event.target.value as SilanHerSensitivityFilter)
            }
          >
            <option value="all">
              {gt("All sensitivity", { $context: "silan her sensitivity filter" })}
            </option>
            <option value="standard">{formatSensitivityLabel("standard")}</option>
            <option value="sensitive">{formatSensitivityLabel("sensitive")}</option>
            <option value="commemorative">{formatSensitivityLabel("commemorative")}</option>
          </select>
          <select
            data-silan-her-quiet-select=""
            aria-label={gt("Filter by status", {
              $context: "silan her filter bar",
            })}
            value={statusFilter}
            onChange={(event) =>
              props.onStatusFilterChange(event.target.value as SilanHerStatusFilter)
            }
          >
            <option value="active">{gt("Active", { $context: "silan her status filter" })}</option>
            <option value="paused">{gt("Paused", { $context: "silan her status filter" })}</option>
            <option value="all">
              {gt("All statuses", { $context: "silan her status filter" })}
            </option>
          </select>
        </div>
      </div>

      {latestUnacknowledgedRestoration !== null && !isSearchActive ? (
        <div className="mb-5">
          <SilanHerRestoreBanner
            restoration={latestUnacknowledgedRestoration}
            unacknowledgedCount={unacknowledgedRestorationCount}
            canAcknowledge={canAcknowledgeRestoration}
            acknowledging={busyKey === `ack:${latestUnacknowledgedRestoration.restorationId}`}
            onInspectMemory={props.onInspectRestoredMemory}
            onAcknowledge={props.onAcknowledgeRestoration}
          />
        </div>
      ) : null}

      {searchError ? (
        <div
          role="alert"
          className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-silan-mist px-4 py-3"
        >
          <span className="text-xs text-destructive-foreground">{searchError}</span>
          <Button type="button" variant="secondary" size="compact" onClick={props.onRetrySearch}>
            <T>Retry</T>
          </Button>
        </div>
      ) : null}

      <SilanHerCandidatesSection
        environmentId={environmentId}
        waitingEntries={view.waitingEntries}
        entryById={view.entryById}
        labels={labels}
        canMutateMemory={canMutateMemory}
        busyKey={busyKey}
        onResolveCandidate={props.onResolveCandidate}
        onRequestMoveScope={props.onRequestMoveScope}
        onOpenNote={props.onOpenNote}
      />

      <section className="mb-7">
        <div className="mb-2 flex items-center justify-between gap-2.5 border-b border-border pb-2">
          <h2 className="text-xs font-medium text-muted-foreground tabular-nums">
            {gt("Memories · {count}", {
              count: view.listEntries.length,
              $context: "silan her list heading",
            })}
          </h2>
          <span className="hidden text-xs text-muted-foreground sm:inline">
            <T context="silan her list hint">Select an entry for sources and access</T>
          </span>
        </div>

        {view.listEntries.length === 0 ? (
          view.isFirstTimeEmpty ? null : (
            <div
              data-silan-her-empty="no-match"
              className="flex flex-col items-center gap-2.5 px-4 py-13 text-center"
            >
              <p className="text-base font-medium text-foreground">
                <T context="silan her no-match title">No memories match these filters</T>
              </p>
              <p className="max-w-100 text-sm leading-5.5 text-muted-foreground">
                <T context="silan her no-match desc">
                  Try another keyword, or broaden your scope and sensitivity filters.
                </T>
              </p>
              <Button
                type="button"
                variant="primary-text"
                size="compact"
                onClick={props.onClearAllFilters}
              >
                <T context="silan her no-match clear">Clear filters</T>
              </Button>
            </div>
          )
        ) : (
          <>
            <div
              ref={listContainerRef}
              role="list"
              aria-label={gt("Memory list", { $context: "silan her list label" })}
              data-virtualized={virtualWindow.virtualized ? "true" : undefined}
              className="flex flex-col"
            >
              {virtualWindow.topSpacerPx > 0 ? (
                <div aria-hidden="true" style={{ height: virtualWindow.topSpacerPx }} />
              ) : null}

              {renderedRows.map((entry) => {
                if (editingId === entry.id) {
                  return (
                    <div key={entry.id} data-silan-her-inline-edit="">
                      <textarea
                        ref={inlineEditRef}
                        value={editingBody}
                        maxLength={2000}
                        rows={2}
                        onChange={(event) => props.onEditingBodyChange(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.nativeEvent.isComposing || event.keyCode === 229) {
                            return;
                          }
                          if (event.key === "Escape") {
                            event.preventDefault();
                            props.onCancelInlineEdit();
                          } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                            event.preventDefault();
                            props.onSaveInlineEdit(entry);
                          }
                        }}
                        aria-label={gt("Memory text", {
                          $context: "silan her inline edit",
                        })}
                        className="min-h-13.5 w-full resize-y border-0 bg-transparent text-sm leading-6 text-foreground focus:outline-none"
                      />
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span>
                          {gt("Saves as v{revision}; earlier version stays in history", {
                            revision: entry.revision + 1,
                            $context: "silan her inline edit hint",
                          })}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <Button
                            type="button"
                            variant="ghost-muted"
                            size="compact"
                            disabled={busyKey === entry.id}
                            onClick={props.onCancelInlineEdit}
                          >
                            <T>Cancel</T>
                          </Button>
                          <Button
                            type="button"
                            variant="default"
                            size="compact"
                            disabled={busyKey !== null || !editingBody.trim()}
                            onClick={() => props.onSaveInlineEdit(entry)}
                          >
                            <T context="silan her inline edit submit">Save revision</T>
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                }

                const isFocused = resolvedFocusedId === entry.id;
                const isSelected = visibleSelectedIds.has(entry.id);
                const isPaused = entry.status === "paused";
                const canEdit = canMutateMemory && entry.kind !== "workingRule";
                const displaySummary =
                  entry.kind === "workingRule" ? formatRuleLabel(entry) : entry.summary;

                return (
                  <div
                    key={entry.id}
                    role="listitem"
                    tabIndex={0}
                    data-silan-her-row=""
                    data-silan-her-row-id={entry.id}
                    data-focused={isFocused ? "true" : undefined}
                    data-selected={isSelected ? "true" : undefined}
                    data-paused={isPaused ? "true" : undefined}
                    className="group border-b border-border/60 last:border-b-0"
                    onClick={(event) => {
                      if ((event.target as HTMLElement).closest("button")) return;
                      props.onFocusRow(entry.id);
                      props.onToggleDetailRow(entry.id);
                    }}
                    onFocus={() => props.onFocusRow(entry.id)}
                  >
                    <button
                      type="button"
                      role="checkbox"
                      data-silan-her-check=""
                      aria-checked={isSelected}
                      aria-label={gt("Select memory", {
                        $context: "silan her row checkbox",
                      })}
                      className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 aria-checked:opacity-100"
                      onClick={(event) => {
                        event.stopPropagation();
                        props.onToggleSelectRow((prev) => toggleBatchSelectionId(prev, entry.id));
                      }}
                    >
                      {isSelected ? (
                        <CheckIcon className="size-2.5" strokeWidth={2.5} aria-hidden="true" />
                      ) : null}
                    </button>

                    <div className="min-w-0 flex-1">
                      <div
                        className={cn(
                          "text-sm leading-6 break-words text-foreground",
                          isPaused && "text-muted-foreground line-through",
                        )}
                      >
                        {entry.pinned ? (
                          <span className="me-1.5 rounded-sm bg-silan-mist px-1.5 py-0.5 text-xs font-medium text-foreground">
                            <T context="silan her pinned prefix">Always-on</T>
                          </span>
                        ) : null}
                        {displaySummary}
                      </div>
                      <div className="mt-0.75 flex flex-wrap items-center gap-1.25 text-xs leading-4.5 text-muted-foreground tabular-nums">
                        <span>{formatKindLabel(entry.kind)}</span>
                        {!view.isSingleSpaceFilter ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{formatScopeLabel(entry)}</span>
                          </>
                        ) : null}
                        {entry.sensitivity !== "standard" ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-foreground/80">
                              {formatSensitivityLabel(entry.sensitivity)}
                            </span>
                          </>
                        ) : null}
                        <span aria-hidden="true">·</span>
                        <span>{formatShortSilanMonthDay(entry.updatedAt)}</span>
                        {entry.hitCount > 0 ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              {gt("Used {count}×", {
                                count: entry.hitCount,
                                $context: "silan her row hit count",
                              })}
                            </span>
                          </>
                        ) : null}
                        {isPaused ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              <T context="silan her row status">Paused</T>
                            </span>
                          </>
                        ) : null}
                      </div>
                    </div>

                    {canMutateMemory ? (
                      <div data-silan-her-row-actions="">
                        {canEdit ? (
                          <Button
                            type="button"
                            variant="ghost-muted"
                            size="compact"
                            disabled={busyKey !== null}
                            onClick={(event) => {
                              event.stopPropagation();
                              props.onStartInlineEdit(entry);
                            }}
                          >
                            <T context="silan her row action">Revise</T>
                          </Button>
                        ) : null}

                        <Menu>
                          <MenuTrigger
                            render={
                              <Button
                                type="button"
                                variant="ghost-muted"
                                size="icon-xs"
                                aria-label={gt("More actions", {
                                  $context: "silan her row menu",
                                })}
                                onClick={(event) => event.stopPropagation()}
                              />
                            }
                          >
                            <EllipsisIcon aria-hidden="true" />
                          </MenuTrigger>
                          <MenuPopup align="end">
                            <MenuItem
                              onClick={() => {
                                props.onFocusRow(entry.id);
                                props.onOpenDetailRow(entry.id);
                              }}
                            >
                              <span className="flex-1">
                                <T context="silan her row menu">View citations & access</T>
                              </span>
                              <span className="font-mono text-2xs text-muted-foreground">↵</span>
                            </MenuItem>
                            {entry.status === "active" ? (
                              <MenuItem onClick={() => props.onTogglePin([entry.id])}>
                                <span className="flex-1">
                                  {entry.pinned ? (
                                    <T context="silan her row menu">Unpin</T>
                                  ) : (
                                    <T context="silan her row menu">Pin</T>
                                  )}
                                </span>
                                <span className="font-mono text-2xs text-muted-foreground">P</span>
                              </MenuItem>
                            ) : null}
                            <MenuItem onClick={() => props.onRequestMoveScope([entry.id])}>
                              <span className="flex-1">
                                <T context="silan her row menu">Move to space…</T>
                              </span>
                              <span className="font-mono text-2xs text-muted-foreground">M</span>
                            </MenuItem>
                            <MenuItem onClick={() => props.onTogglePause([entry.id])}>
                              <span className="flex-1">
                                {isPaused ? (
                                  <T context="silan her row menu">Resume</T>
                                ) : (
                                  <T context="silan her row menu">Pause</T>
                                )}
                              </span>
                              <span className="font-mono text-2xs text-muted-foreground">S</span>
                            </MenuItem>
                            <MenuSeparator />
                            <MenuItem
                              variant="destructive"
                              onClick={() => props.onForgetEntries([entry.id])}
                            >
                              <span className="flex-1">
                                <T context="silan her row menu">Forget</T>
                              </span>
                              <span className="font-mono text-2xs opacity-75">⌫</span>
                            </MenuItem>
                          </MenuPopup>
                        </Menu>
                      </div>
                    ) : null}
                  </div>
                );
              })}

              {virtualWindow.bottomSpacerPx > 0 ? (
                <div aria-hidden="true" style={{ height: virtualWindow.bottomSpacerPx }} />
              ) : null}
            </div>

            {searchCapped ? (
              <p
                data-silan-her-search-capped=""
                role="status"
                className="mt-4 text-center text-xs text-muted-foreground"
              >
                {gt(
                  "Showing the first {count} matches. Add a keyword or narrow the filters to see the rest.",
                  { count: SILAN_HER_SEARCH_LIMIT, $context: "silan her search capped notice" },
                )}
              </p>
            ) : null}
            {nextCursor !== null ? (
              <div className="mt-4 flex justify-center">
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  disabled={loadingMore}
                  onClick={props.onLoadMore}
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

      <SilanHerSuppressionsSection
        suppressions={suppressions}
        isSearchActive={isSearchActive}
        blockedOpen={blockedOpen}
        spacesById={spacesById}
        globalLabel={globalLabel}
        labels={labels}
        canMutateMemory={canMutateMemory}
        busyKey={busyKey}
        onToggleBlockedOpen={props.onToggleBlockedOpen}
        onUnblockSuppression={props.onUnblockSuppression}
      />
    </>
  );
}
