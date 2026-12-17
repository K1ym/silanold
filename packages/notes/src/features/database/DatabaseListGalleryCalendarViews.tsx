/* oxlint-disable react/no-array-index-key -- Preview lines are static text excerpts without persistent identities. */
// @effect-diagnostics globalDate:off -- Calendar layout uses local browser dates.
import { ChevronLeft, ChevronRight, EyeOff, FileText, PanelTop, Plus } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { MenuItem } from "../../components/Menu.tsx";
import { pagePreview } from "../../core/block-tree.ts";
import { isoDate } from "../../core/inline-content.ts";
import type { DatabaseProperty, DatabaseView as View, NotePage } from "../../core/types.ts";
import type { AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";
import { CoverImage } from "../editor/CoverImage.tsx";
import { pageCover } from "../editor/page-decoration.ts";
import {
  cardPreview,
  cardProperties,
  localeWeekStart,
  monthGrid,
  propertyValue,
  toggleCardProperty,
  type CardPreview,
} from "./database-model.ts";
import { shownPropertyName } from "./database-labels.ts";
import {
  CardRename,
  CardTitle,
  fullPage,
  LoadMore,
  pressName,
  RowActions,
  RowChips,
  RowName,
  RowPageMark,
  useSteps,
  type CardEditing,
  type LayoutProps,
  type RowRenaming,
} from "./DatabaseShared.tsx";
import { CardImage } from "./ImageProperty.tsx";
import { ISO_DAY, PropertyIcon, useDayLocale } from "./properties.tsx";

export function ListLayout({
  rows,
  properties,
  bare,
  peekId,
  renamingId,
  renameCaret,
  onStartRename,
  onStopRename,
  onOpen,
  onAddInline,
  onRename,
  readOnly,
  titleLabel,
  limit,
  onLoadLimit,
}: LayoutProps &
  RowRenaming & {
    onAddInline(): void;
    titleLabel: string;
    limit: number;
    onLoadLimit(anchor: AnchorRect): void;
  }) {
  const t = useNotesT();
  const [count, loadMore] = useSteps(limit);
  return (
    <div className="db-list">
      {(rows.length > count ? rows.slice(0, count) : rows).map((row) => (
        <div
          key={row.id}
          className={`db-list__row ${peekId === row.id ? "is-peeked" : ""}`}
          data-page-id={row.id}
        >
          <span
            className={`db-list__name ${readOnly ? "" : "is-renamable"}`}
            onMouseDown={(event) =>
              pressName(event, row, "db-list__title", readOnly, onStartRename)
            }
          >
            <RowName
              row={row}
              mark={
                bare.has(row.id) ? (
                  <span className="db-list__icon" aria-hidden="true" />
                ) : (
                  <RowPageMark row={row} className="db-list__icon" size={15} onOpen={onOpen} />
                )
              }
              titleClass="db-list__title"
              label={titleLabel}
              readOnly={readOnly}
              renaming={row.id === renamingId}
              caret={renameCaret}
              onOpen={onOpen}
              onStopRename={onStopRename}
              onRename={onRename}
            />
          </span>
          <RowChips row={row} properties={properties} limit={2} />
          {row.id === renamingId ? null : <RowActions row={row} onOpen={onOpen} />}
        </div>
      ))}
      {rows.length > count ? (
        <LoadMore onMore={loadMore} onLimit={readOnly ? undefined : onLoadLimit} />
      ) : null}
      {readOnly ? null : (
        <button type="button" className="db__add-row" onClick={onAddInline}>
          <Plus size={15} />
          {t("New page")}
        </button>
      )}
    </div>
  );
}

function CardTop({ row, preview }: { row: NotePage; preview: CardPreview }) {
  if (preview.kind === "none") return null;
  if (preview.kind === "image") return <CardImage row={row} property={preview.property} />;
  const blank = (
    <span className="db-card__glyph">{row.icon || <FileText size={22} strokeWidth={1.5} />}</span>
  );
  if (preview.kind === "cover") {
    const cover = pageCover(row);
    if (cover?.kind === "image") {
      return (
        <span className="db-card__preview db-card__preview--cover" aria-hidden="true">
          <CoverImage file={cover.file} className="db-card__cover-image" />
        </span>
      );
    }
    const background = cover?.background;
    return (
      <span
        className={`db-card__preview ${background ? "db-card__preview--cover" : "is-blank"}`}
        style={background ? { background } : undefined}
        aria-hidden="true"
      >
        {background ? null : blank}
      </span>
    );
  }
  const lines = pagePreview(row, 4);
  return (
    <span className={`db-card__preview ${lines.length ? "" : "is-blank"}`} aria-hidden="true">
      {lines.length ? lines.map((line, index) => <span key={index}>{line}</span>) : blank}
    </span>
  );
}

export function GalleryLayout({
  rows,
  properties,
  preview,
  peekId,
  onOpen,
  renamingId,
  onStartRename,
  onStopRename,
  onRename,
  onAddInline,
  readOnly,
  limit,
  onLoadLimit,
}: LayoutProps &
  CardEditing & { preview: CardPreview; limit: number; onLoadLimit(anchor: AnchorRect): void }) {
  const t = useNotesT();
  const [count, loadMore] = useSteps(limit);
  return (
    <>
      <div className={`db-gallery ${preview.kind === "none" ? "db-gallery--bare" : ""}`}>
        {(rows.length > count ? rows.slice(0, count) : rows).map((row) => {
          const renaming = row.id === renamingId;
          return (
            <div
              key={row.id}
              className={`db-card ${peekId === row.id ? "is-peeked" : ""} ${renaming ? "is-renaming" : ""}`}
              data-page-id={row.id}
            >
              <CardTop row={row} preview={preview} />
              <span className="db-card__body">
                <CardTitle
                  row={row}
                  renaming={renaming}
                  className="db-card__title"
                  onOpen={onOpen}
                  onRename={onRename}
                  onStopRename={onStopRename}
                />
                <RowChips
                  row={row}
                  properties={properties}
                  exclude={preview.kind === "image" ? preview.property.id : undefined}
                  limit={properties.length}
                />
              </span>
              {renaming || readOnly ? null : <CardRename row={row} onStartRename={onStartRename} />}
            </div>
          );
        })}
        {readOnly ? null : (
          <button type="button" className="db-card db-card--new" onClick={() => onAddInline()}>
            <Plus size={16} />
            {t("New")}
          </button>
        )}
      </div>
      {rows.length > count ? (
        <LoadMore onMore={loadMore} onLimit={readOnly ? undefined : onLoadLimit} />
      ) : null}
    </>
  );
}

export function CalendarLayout({
  rows,
  property,
  onOpen,
  onAdd,
  readOnly,
}: LayoutProps & { property: DatabaseProperty }) {
  const t = useNotesT();
  const dayLocale = useDayLocale();
  const [cursor, setCursor] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const weekStart = useMemo(() => localeWeekStart(navigator.language), []);
  const days = monthGrid(cursor.year, cursor.month, weekStart);
  const [today] = useState(() => isoDate(new Date()));

  const byDay = useMemo(() => {
    const map = new Map<string, NotePage[]>();
    for (const row of rows) {
      const value = propertyValue(row, property);
      if (!ISO_DAY.test(value)) continue;
      const key = value.slice(0, 10);
      const day = map.get(key);
      if (day) day.push(row);
      else map.set(key, [row]);
    }
    return map;
  }, [property, rows]);

  const month = new Intl.DateTimeFormat(dayLocale, { month: "long", year: "numeric" }).format(
    new Date(cursor.year, cursor.month, 1),
  );
  const weekdays = days
    .slice(0, 7)
    .map((day) => new Intl.DateTimeFormat(dayLocale, { weekday: "short" }).format(day));
  const step = (delta: number) =>
    setCursor(({ year, month: current }) => {
      const next = new Date(year, current + delta, 1);
      return { year: next.getFullYear(), month: next.getMonth() };
    });

  return (
    <div className="db-cal">
      <div className="db-cal__bar">
        <strong className="db-cal__month">{month}</strong>
        <span className="db-cal__nav">
          <button
            type="button"
            className="icon-btn icon-btn--sm"
            aria-label={t("Previous month")}
            onClick={() => step(-1)}
          >
            <ChevronLeft size={15} />
          </button>
          <button
            type="button"
            className="btn db-cal__today"
            onClick={() => {
              const now = new Date();
              setCursor({ year: now.getFullYear(), month: now.getMonth() });
            }}
          >
            {t("Today")}
          </button>
          <button
            type="button"
            className="icon-btn icon-btn--sm"
            aria-label={t("Next month")}
            onClick={() => step(1)}
          >
            <ChevronRight size={15} />
          </button>
        </span>
      </div>
      <div className="db-cal__grid" role="grid" aria-label={month}>
        {weekdays.map((weekday) => (
          <span key={weekday} className="db-cal__weekday" role="columnheader">
            {weekday}
          </span>
        ))}
        {days.map((day) => {
          const key = isoDate(day);
          const items = byDay.get(key) ?? [];
          const outside = day.getMonth() !== cursor.month;
          const label = new Intl.DateTimeFormat(dayLocale, {
            month: "long",
            day: "numeric",
          }).format(day);
          return (
            <div
              key={key}
              role="gridcell"
              aria-label={label}
              className={`db-cal__day ${outside ? "is-outside" : ""} ${key === today ? "is-today" : ""}`}
            >
              <span className="db-cal__date">{day.getDate()}</span>
              {readOnly ? null : (
                <button
                  type="button"
                  className="db-cal__add"
                  aria-label={t("New row on {date}", { date: label })}
                  onClick={() => onAdd({ [property.id]: key })}
                >
                  <Plus size={12} />
                </button>
              )}
              {items.slice(0, 3).map((row) => (
                <button
                  type="button"
                  key={row.id}
                  className="db-cal__item"
                  data-page-id={row.id}
                  onClick={(event) => onOpen(row.id, fullPage(event))}
                >
                  {row.title || t("Untitled")}
                </button>
              ))}
              {items.length > 3 ? (
                <span className="db-cal__more">
                  {t("+{count} more", { count: items.length - 3 })}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function GallerySettings({
  view,
  properties,
  onChange,
}: {
  view: View;
  properties: DatabaseProperty[];
  onChange(next: View): void;
}) {
  const t = useNotesT();
  const preview = cardPreview(view, properties);
  const shown = new Set(cardProperties(view, properties).map((property) => property.id));
  const choices: Array<{ value: string; label: string; icon: ReactNode; on: boolean }> = [
    { value: "none", label: t("None"), icon: <EyeOff size={16} />, on: preview.kind === "none" },
    {
      value: "cover",
      label: t("Page cover"),
      icon: <PanelTop size={16} />,
      on: preview.kind === "cover",
    },
    {
      value: "content",
      label: t("Page content"),
      icon: <FileText size={16} />,
      on: preview.kind === "content",
    },
    ...properties
      .filter((property) => property.type === "image")
      .map((property) => ({
        value: property.id,
        label: shownPropertyName(property, t),
        icon: <PropertyIcon property={property} />,
        on: preview.kind === "image" && preview.property.id === property.id,
      })),
  ];
  return (
    <>
      <div className="menu__section-title">{t("Card preview")}</div>
      {choices.map((choice) => (
        <MenuItem
          key={choice.value}
          icon={choice.icon}
          label={choice.label}
          selected={choice.on}
          onSelect={() => onChange({ ...view, card_preview: choice.value })}
        />
      ))}
      {properties.length ? (
        <>
          <div className="menu__section-title">{t("Properties")}</div>
          {properties.map((property) => (
            <MenuItem
              key={property.id}
              icon={<PropertyIcon property={property} />}
              label={shownPropertyName(property, t)}
              selected={shown.has(property.id)}
              onSelect={() => onChange(toggleCardProperty(view, properties, property.id))}
            />
          ))}
        </>
      ) : null}
    </>
  );
}
