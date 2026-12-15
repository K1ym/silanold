import type { SilanMemoryId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import type { SilanAgendaItem } from "@t3tools/contracts/silan/temporal";
import { T, useGT, useLocale } from "gt-react";
import { ChevronRightIcon } from "lucide-react";

import { SilanPaperCallout } from "../../../components/silan/SilanPaper";
import { Button } from "../../../components/ui/button";
import { cn } from "../../../lib/utils";
import type { SilanHerScopeFilter } from "../silanHer.logic";
import { type GroupedAgenda, type SnoozePreset } from "./silanInProgress.logic";
import { formatMonthDayWeekday } from "./silanInProgressFormat";
import { SilanInProgressCalendar } from "./SilanInProgressCalendar";
import { SilanInProgressRow } from "./SilanInProgressRow";
import "./silanInProgress.css";

export type SilanInProgressViewMode = "list" | "calendar";

export interface SilanHerInProgressTabProps {
  readonly viewMode: SilanInProgressViewMode;
  readonly scopeFilter: SilanHerScopeFilter;
  readonly spaces: ReadonlyArray<SilanSpaceEntry>;
  readonly globalLabel: string;
  readonly now: Date;
  readonly filteredItems: ReadonlyArray<SilanAgendaItem>;
  readonly grouped: GroupedAgenda;
  readonly selectedId: SilanMemoryId | null;
  readonly inlineDateEditId: SilanMemoryId | null;
  readonly showFinishedFold: boolean;
  readonly viewYear: number;
  readonly viewMonthIndex: number;
  readonly selectedDayKey: string;
  readonly isInitialLoading: boolean;
  readonly isInitialError: boolean;
  readonly actionError: string | null;
  readonly canMutate: boolean;
  readonly canExportIcs: boolean;
  readonly busy: boolean;
  readonly exportingIcs: boolean;
  readonly onChangeViewMode: (mode: SilanInProgressViewMode) => void;
  readonly onSelectScope: (scope: SilanHerScopeFilter) => void;
  readonly onExportIcs: () => void;
  readonly onRetry: () => void;
  readonly onToggleFinishedFold: () => void;
  readonly onPrevMonth: () => void;
  readonly onNextMonth: () => void;
  readonly onJumpToday: () => void;
  readonly onSelectDay: (dateKey: string) => void;
  readonly onSelectItem: (memoryId: SilanMemoryId) => void;
  readonly onComplete: (item: SilanAgendaItem) => void;
  readonly onReopen: (item: SilanAgendaItem) => void;
  readonly onSnooze: (item: SilanAgendaItem, preset: SnoozePreset) => void;
  readonly onUnsnooze: (item: SilanAgendaItem) => void;
  readonly onCancel: (item: SilanAgendaItem) => void;
  readonly onMuteReminder: (item: SilanAgendaItem) => void;
  readonly onOpenInlineDate: (memoryId: SilanMemoryId) => void;
  readonly onCloseInlineDate: () => void;
  readonly onSaveInlineDate: (item: SilanAgendaItem, dateKey: string, nextStep: string) => void;
}

export function SilanHerInProgressTab({
  viewMode,
  scopeFilter,
  spaces,
  globalLabel,
  now,
  filteredItems,
  grouped,
  selectedId,
  inlineDateEditId,
  showFinishedFold,
  viewYear,
  viewMonthIndex,
  selectedDayKey,
  isInitialLoading,
  isInitialError,
  actionError,
  canMutate,
  canExportIcs,
  busy,
  exportingIcs,
  onChangeViewMode,
  onSelectScope,
  onExportIcs,
  onRetry,
  onToggleFinishedFold,
  onPrevMonth,
  onNextMonth,
  onJumpToday,
  onSelectDay,
  onSelectItem,
  onComplete,
  onReopen,
  onSnooze,
  onUnsnooze,
  onCancel,
  onMuteReminder,
  onOpenInlineDate,
  onCloseInlineDate,
  onSaveInlineDate,
}: SilanHerInProgressTabProps) {
  const gt = useGT();
  const locale = useLocale();
  const hideSpaceLabel = scopeFilter.kind === "space";
  const activeSpaces = spaces.filter((space) => space.status === "active");

  const isSpaceActive = (spaceId: SilanSpaceId): boolean =>
    scopeFilter.kind === "space" && scopeFilter.spaceId === spaceId;

  const listGroups: ReadonlyArray<{
    readonly key: string;
    readonly title: string;
    readonly tone: "ochre" | "cobalt" | "muted";
    readonly items: ReadonlyArray<SilanAgendaItem>;
  }> = [
    {
      key: "needsAttention",
      title: gt("Needs attention", { $context: "silan temporal group heading" }),
      tone: "ochre",
      items: grouped.needsAttention,
    },
    {
      key: "today",
      title: gt("Today · {date}", {
        date: formatMonthDayWeekday(now, locale),
        $context: "silan temporal group heading",
      }),
      tone: "cobalt",
      items: grouped.today,
    },
    {
      key: "next7Days",
      title: gt("Next 7 days", { $context: "silan temporal group heading" }),
      tone: "muted",
      items: grouped.next7Days,
    },
    {
      key: "later",
      title: gt("Later", { $context: "silan temporal group heading" }),
      tone: "muted",
      items: grouped.later,
    },
    {
      key: "undated",
      title: gt("No fixed date", { $context: "silan temporal group heading" }),
      tone: "muted",
      items: grouped.undated,
    },
  ];

  const nonEmptyGroups = listGroups.filter((group) => group.items.length > 0);
  const finishedSummary =
    grouped.cancelledCount > 0
      ? gt("Done {doneCount} · Cancelled {cancelledCount}", {
          doneCount: grouped.doneCount,
          cancelledCount: grouped.cancelledCount,
          $context: "silan temporal finished fold label",
        })
      : gt("Done {doneCount}", {
          doneCount: grouped.doneCount,
          $context: "silan temporal finished fold label",
        });

  return (
    <div data-silan-in-progress-tab="">
      {/* Sub-toolbar: scope filter + List/Calendar switch + Export .ics */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-2.5">
        <div
          className="flex flex-wrap items-center gap-1"
          role="group"
          aria-label={gt("Filter by space", { $context: "silan temporal scope filter" })}
        >
          <button
            type="button"
            data-silan-her-scope-btn=""
            aria-pressed={scopeFilter.kind === "all"}
            onClick={() => onSelectScope({ kind: "all" })}
          >
            <T context="silan her scope filter">All</T>
          </button>
          <button
            type="button"
            data-silan-her-scope-btn=""
            aria-pressed={scopeFilter.kind === "global"}
            onClick={() => onSelectScope({ kind: "global" })}
          >
            {globalLabel}
          </button>
          {activeSpaces.map((space) => (
            <button
              key={space.id}
              type="button"
              data-silan-her-scope-btn=""
              aria-pressed={isSpaceActive(space.id)}
              onClick={() => onSelectScope({ kind: "space", spaceId: space.id })}
            >
              {space.title}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            data-silan-in-progress-seg=""
            role="group"
            aria-label={gt("View switch", { $context: "silan temporal view mode" })}
          >
            <button
              type="button"
              data-silan-in-progress-seg-btn=""
              aria-pressed={viewMode === "list"}
              onClick={() => onChangeViewMode("list")}
            >
              <T context="silan temporal view mode">List</T>
            </button>
            <button
              type="button"
              data-silan-in-progress-seg-btn=""
              aria-pressed={viewMode === "calendar"}
              onClick={() => onChangeViewMode("calendar")}
            >
              <T context="silan temporal view mode">Calendar</T>
            </button>
          </div>

          {canExportIcs ? (
            <Button
              type="button"
              variant="ghost-muted"
              size="compact"
              disabled={exportingIcs}
              onClick={onExportIcs}
            >
              {exportingIcs ? (
                <T context="silan temporal export">Exporting…</T>
              ) : (
                <T context="silan temporal export">Export calendar (.ics)</T>
              )}
            </Button>
          ) : null}
        </div>
      </div>

      {actionError ? (
        <div className="mb-4">
          <SilanPaperCallout tone="danger" role="alert">
            {actionError}
          </SilanPaperCallout>
        </div>
      ) : null}

      {isInitialLoading ? (
        <div
          className="flex flex-col gap-3.5 py-2"
          aria-busy="true"
          data-silan-in-progress-loading=""
        >
          <div className="text-xs text-muted-foreground">
            <T context="silan temporal loading">Loading in-progress items…</T>
          </div>
          <div className="flex flex-col gap-1.75 py-2">
            <div data-silan-her-static-bar="" className="w-[70%]" />
            <div data-silan-her-static-bar="sm" className="w-[34%]" />
          </div>
          <div className="flex flex-col gap-1.75 py-2">
            <div data-silan-her-static-bar="" className="w-[82%]" />
            <div data-silan-her-static-bar="sm" className="w-[28%]" />
          </div>
        </div>
      ) : isInitialError ? (
        <SilanPaperCallout tone="danger" role="alert" className="items-center justify-between">
          <span>
            <T context="silan temporal load error">Could not load in-progress items.</T>
          </span>
          <Button type="button" variant="secondary" size="compact" onClick={onRetry}>
            <T>Retry</T>
          </Button>
        </SilanPaperCallout>
      ) : viewMode === "calendar" ? (
        <SilanInProgressCalendar
          items={filteredItems}
          undatedItems={grouped.undated}
          now={now}
          viewYear={viewYear}
          viewMonthIndex={viewMonthIndex}
          selectedDayKey={selectedDayKey}
          selectedId={selectedId}
          inlineDateEditId={inlineDateEditId}
          hideSpaceLabel={hideSpaceLabel}
          canMutate={canMutate}
          busy={busy}
          onPrevMonth={onPrevMonth}
          onNextMonth={onNextMonth}
          onJumpToday={onJumpToday}
          onSelectDay={onSelectDay}
          onSelectItem={onSelectItem}
          onComplete={onComplete}
          onReopen={onReopen}
          onSnooze={onSnooze}
          onUnsnooze={onUnsnooze}
          onCancel={onCancel}
          onMuteReminder={onMuteReminder}
          onOpenInlineDate={onOpenInlineDate}
          onCloseInlineDate={onCloseInlineDate}
          onSaveInlineDate={onSaveInlineDate}
        />
      ) : (
        <div>
          {nonEmptyGroups.length > 0 ? (
            nonEmptyGroups.map((group) => (
              <section key={group.key} className="mb-7">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h2
                    className={cn(
                      "text-xs font-medium tabular-nums",
                      group.tone === "ochre" && "text-silan-ochre-foreground",
                      group.tone === "cobalt" && "text-primary",
                      group.tone === "muted" && "text-muted-foreground",
                    )}
                  >
                    {`${group.title} · ${group.items.length}`}
                  </h2>
                </div>
                <div className="flex flex-col gap-0.5">
                  {group.items.map((item) => (
                    <SilanInProgressRow
                      key={item.entry.id}
                      item={item}
                      now={now}
                      hideSpaceLabel={hideSpaceLabel}
                      selected={selectedId === item.entry.id}
                      inlineDateOpen={inlineDateEditId === item.entry.id}
                      canMutate={canMutate}
                      busy={busy}
                      onSelect={onSelectItem}
                      onComplete={onComplete}
                      onReopen={onReopen}
                      onSnooze={onSnooze}
                      onUnsnooze={onUnsnooze}
                      onCancel={onCancel}
                      onMuteReminder={onMuteReminder}
                      onOpenInlineDate={onOpenInlineDate}
                      onCloseInlineDate={onCloseInlineDate}
                      onSaveInlineDate={onSaveInlineDate}
                    />
                  ))}
                </div>
              </section>
            ))
          ) : (
            <div className="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted-foreground">
              {scopeFilter.kind !== "all" ? (
                <>
                  <p>
                    <T context="silan temporal filtered empty">
                      No in-progress items match this filter.
                    </T>
                  </p>
                  <Button
                    type="button"
                    variant="primary-text"
                    size="compact"
                    onClick={() => onSelectScope({ kind: "all" })}
                  >
                    <T context="silan temporal clear filter">Show all</T>
                  </Button>
                </>
              ) : (
                <p className="max-w-105 leading-5.5">
                  <T context="silan temporal empty">No in-progress items.</T>
                </p>
              )}
            </div>
          )}

          {grouped.finished.length > 0 ? (
            <section className="mb-7">
              <button
                type="button"
                data-silan-agenda-fold=""
                aria-expanded={showFinishedFold}
                onClick={onToggleFinishedFold}
              >
                <ChevronRightIcon
                  aria-hidden="true"
                  data-silan-agenda-fold-chev=""
                  className="size-3.25 shrink-0"
                  strokeWidth={1.6}
                />
                <span className="tabular-nums">{finishedSummary}</span>
              </button>
              {showFinishedFold ? (
                <div className="mt-1.5 flex flex-col gap-0.5">
                  {grouped.finished.map((item) => (
                    <SilanInProgressRow
                      key={item.entry.id}
                      item={item}
                      now={now}
                      hideSpaceLabel={hideSpaceLabel}
                      selected={selectedId === item.entry.id}
                      inlineDateOpen={inlineDateEditId === item.entry.id}
                      canMutate={canMutate}
                      busy={busy}
                      onSelect={onSelectItem}
                      onComplete={onComplete}
                      onReopen={onReopen}
                      onSnooze={onSnooze}
                      onUnsnooze={onUnsnooze}
                      onCancel={onCancel}
                      onMuteReminder={onMuteReminder}
                      onOpenInlineDate={onOpenInlineDate}
                      onCloseInlineDate={onCloseInlineDate}
                      onSaveInlineDate={onSaveInlineDate}
                    />
                  ))}
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      )}
    </div>
  );
}
