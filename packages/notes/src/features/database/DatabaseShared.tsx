import {
  ArrowDown,
  ArrowUpRight,
  CalendarDays,
  Check,
  Columns3,
  FileText,
  LayoutGrid,
  LayoutList,
  Maximize2,
  MoreHorizontal,
  Pencil,
  Table2,
} from "lucide-react";
import {
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { Avatar } from "../../components/Avatar.tsx";
import { Tooltip } from "../../components/Tooltip.tsx";
import { useWorkspaceState } from "../../app/workspace-store.ts";
import { pageName } from "../../core/block-tree.ts";
import { pageTitleContent } from "../../core/title.ts";
import type {
  DatabaseProperty,
  DatabaseViewKind,
  InlineContent,
  NotePage,
} from "../../core/types.ts";
import { rectOf, type AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";
import { followHref } from "../editor/RichField.tsx";
import { offsetNearPoint, selectBetween } from "../editor/selection.ts";
import { linkedWordsAt, NameWords, TitleField } from "../editor/TitleField.tsx";
import {
  formatNumberValue,
  isCheckboxChecked,
  propertyValue,
  propertyValues,
  rowImages,
  valueText,
} from "./database-model.ts";
import { shownPropertyName } from "./database-labels.ts";
import { ImageStrip } from "./ImageProperty.tsx";
import { formatDay, OptionTag, shownText, useDayLocale } from "./properties.tsx";

export function ViewIcon({
  kind,
  size = 15,
}: {
  kind: DatabaseViewKind;
  size?: number | undefined;
}) {
  if (kind === "board") return <Columns3 size={size} />;
  if (kind === "list") return <LayoutList size={size} />;
  if (kind === "gallery") return <LayoutGrid size={size} />;
  if (kind === "calendar") return <CalendarDays size={size} />;
  return <Table2 size={size} />;
}

export const fullPage = (event: { metaKey: boolean; ctrlKey: boolean }) =>
  event.metaKey || event.ctrlKey;

export const pageOpener =
  (onOpen: (pageId: string, full?: boolean) => void) => (href: string, full: boolean) => {
    const pageId = href.replace(/^#/, "").split(":")[0];
    if (pageId) onOpen(pageId, full);
  };

export type RenameCaret = "end" | "all" | number;
export type RowPlace = "before" | "after";

export interface RowRenaming {
  renamingId: string | null;
  renameCaret: RenameCaret;
  onStartRename(pageId: string, caret?: RenameCaret): void;
  onStopRename(): void;
  onRename(row: NotePage, name: InlineContent): void;
}

export interface CardEditing {
  renamingId: string | null;
  onStartRename(pageId: string): void;
  onStopRename(): void;
  onRename(row: NotePage, name: InlineContent): void;
  onAddInline(values?: Record<string, string>): void;
}

export interface LayoutProps {
  rows: NotePage[];
  properties: DatabaseProperty[];
  bare: ReadonlySet<string>;
  peekId: string | null;
  onOpen(pageId: string, full?: boolean): void;
  onAdd(values?: Record<string, string>): void;
  readOnly: boolean;
}

export function RowChips({
  row,
  properties,
  exclude,
  limit,
}: {
  row: NotePage;
  properties: DatabaseProperty[];
  exclude?: string | undefined;
  limit: number;
}) {
  const t = useNotesT();
  const dayLocale = useDayLocale();
  const pages = useWorkspaceState((state) => state.pages);
  const chips = properties
    .filter((property) => property.id !== exclude)
    .map((property) => ({
      property,
      value: valueText(row.properties?.[property.id], property.type),
    }))
    .filter((chip) => {
      if (chip.property.type === "image") return rowImages(row, chip.property.id).length > 0;
      if (chip.property.type === "checkbox")
        return isCheckboxChecked(row.properties?.[chip.property.id]);
      if (chip.property.type === "relation") return propertyValues(row, chip.property).length > 0;
      return Boolean(chip.value);
    })
    .slice(0, limit);
  if (!chips.length) return null;
  return (
    <span className="db-chips">
      {chips.map(({ property, value }) => {
        if (property.type === "image")
          return <ImageStrip key={property.id} row={row} property={property} />;
        if (property.type === "status")
          return (
            <OptionTag key={property.id} property={property} value={propertyValue(row, property)} />
          );
        if (property.type === "select")
          return <OptionTag key={property.id} property={property} value={value} />;
        if (property.type === "multi_select") {
          return propertyValues(row, property).map((name) => (
            <OptionTag key={`${property.id}:${name}`} property={property} value={name} />
          ));
        }
        if (property.type === "checkbox") {
          return (
            <span key={property.id} className="db-chip db-chip--checked">
              <Check size={12} />
              {shownPropertyName(property, t)}
            </span>
          );
        }
        if (property.type === "number") {
          return (
            <span key={property.id} className="db-chip db-chip--number">
              {formatNumberValue(row.properties?.[property.id])}
            </span>
          );
        }
        if (property.type === "relation") {
          return propertyValues(row, property).map((targetId) => {
            const target = pages[targetId];
            return (
              <span key={`${property.id}:${targetId}`} className="db-chip db-chip--relation">
                <ArrowUpRight size={11} />
                {target ? pageName(target) || t("Untitled") : t("Missing page")}
              </span>
            );
          });
        }
        if (property.type === "person") {
          return (
            <span key={property.id} className="db-chip">
              <Avatar name={value} size={16} />
              {value}
            </span>
          );
        }
        return (
          <span key={property.id} className="db-chip">
            {property.type === "date" ? formatDay(value, dayLocale) : shownText(value)}
          </span>
        );
      })}
    </span>
  );
}

export function RowName({
  row,
  mark,
  titleClass,
  label,
  readOnly,
  renaming,
  caret,
  onOpen,
  onStopRename,
  onRename,
}: {
  row: NotePage;
  mark: ReactNode;
  titleClass: string;
  label: string;
  readOnly: boolean;
  renaming: boolean;
  caret: RenameCaret;
  onOpen(pageId: string, full?: boolean): void;
  onStopRename(): void;
  onRename(row: NotePage, name: InlineContent): void;
}) {
  const t = useNotesT();
  if (renaming && !readOnly) {
    return (
      <>
        {mark}
        <TitleField
          className={titleClass}
          content={pageTitleContent(row)}
          placeholder={t("Untitled")}
          label={label}
          historyField="title"
          focusOnMount={caret}
          onChange={(next) => onRename(row, next)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== "Escape") return;
            event.preventDefault();
            event.currentTarget.blur();
          }}
          onBlur={() => onStopRename()}
          onOpenPage={pageOpener(onOpen)}
        />
      </>
    );
  }
  return (
    <>
      {mark}
      {row.title ? (
        <span
          className={titleClass}
          onClick={(event) => {
            const href = linkedWordsAt(event.target);
            if (!href) return;
            event.stopPropagation();
            followHref(href, fullPage(event), pageOpener(onOpen));
          }}
        >
          <NameWords content={pageTitleContent(row)} />
        </span>
      ) : (
        <span className={titleClass} data-empty="" />
      )}
    </>
  );
}

export function RowPageMark({
  row,
  className,
  size,
  onOpen,
}: {
  row: NotePage;
  className: string;
  size: number;
  onOpen(pageId: string, full?: boolean): void;
}) {
  const t = useNotesT();
  return (
    <button
      type="button"
      className={`${className} db__row-mark`}
      aria-label={t("Open {name}", { name: row.title || t("Untitled") })}
      onClick={(event) => {
        event.stopPropagation();
        onOpen(row.id, fullPage(event));
      }}
    >
      {row.icon || <FileText size={size} />}
    </button>
  );
}

export const pressName = (
  event: ReactMouseEvent<HTMLElement>,
  row: NotePage,
  titleClass: string,
  readOnly: boolean,
  onStartRename: (pageId: string, caret?: RenameCaret) => void,
) => {
  if (
    readOnly ||
    event.button !== 0 ||
    (event.target as Element).closest("a, button, input, .name-link, [contenteditable='true']")
  )
    return;
  event.preventDefault();
  const cell = event.currentTarget;
  const field = () => cell.querySelector<HTMLElement>(`.${titleClass}[contenteditable='true']`);
  const words = field() ?? cell.querySelector<HTMLElement>(`.${titleClass}`);
  const anchor = words ? offsetNearPoint(words, event.clientX, event.clientY) : 0;
  const typing = field();
  if (typing) {
    typing.focus({ preventScroll: true });
    selectBetween(typing, anchor, anchor);
  } else {
    onStartRename(row.id, anchor);
  }
  const move = (moved: MouseEvent) => {
    const element = field();
    if (element)
      selectBetween(element, anchor, offsetNearPoint(element, moved.clientX, moved.clientY));
  };
  const up = (released: MouseEvent) => {
    window.removeEventListener("mousemove", move);
    window.removeEventListener("mouseup", up);
    const element = field();
    if (element && !element.contains(released.target as Node))
      element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  };
  window.addEventListener("mousemove", move);
  window.addEventListener("mouseup", up);
};

export function RowActions({
  row,
  onOpen,
}: {
  row: NotePage;
  onOpen(pageId: string, full?: boolean): void;
}) {
  const t = useNotesT();
  return (
    <span className="db__row-actions">
      <Tooltip label={t("Open")}>
        <button
          type="button"
          className="db__open"
          aria-label={t("Open {name}", { name: row.title || t("Untitled") })}
          onClick={(event) => onOpen(row.id, fullPage(event))}
        >
          <Maximize2 size={13} />
        </button>
      </Tooltip>
    </span>
  );
}

export function CardTitle({
  row,
  renaming,
  className,
  onOpen,
  onRename,
  onStopRename,
}: {
  row: NotePage;
  renaming: boolean;
  className: string;
  onOpen(pageId: string, full?: boolean): void;
  onRename(row: NotePage, name: InlineContent): void;
  onStopRename(): void;
}) {
  const t = useNotesT();
  if (renaming) {
    return (
      <TitleField
        className={`${className} card-title-input`}
        content={pageTitleContent(row)}
        placeholder={t("Untitled")}
        label={t("Name")}
        historyField="title"
        focusOnMount="all"
        onChange={(next) => onRename(row, next)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== "Escape") return;
          event.preventDefault();
          event.currentTarget.blur();
        }}
        onBlur={onStopRename}
        onOpenPage={pageOpener(onOpen)}
      />
    );
  }
  return (
    <button
      type="button"
      className={`${className} card-open`}
      onClick={(event) => {
        const href = linkedWordsAt(event.target);
        if (href) followHref(href, fullPage(event), pageOpener(onOpen));
        else onOpen(row.id, fullPage(event));
      }}
    >
      {row.icon ? <span aria-hidden="true">{row.icon}</span> : null}
      <span className="card-open__name">
        {row.title ? <NameWords content={pageTitleContent(row)} /> : t("Untitled")}
      </span>
    </button>
  );
}

export function CardRename({
  row,
  onStartRename,
}: {
  row: NotePage;
  onStartRename(pageId: string): void;
}) {
  const t = useNotesT();
  return (
    <Tooltip label={t("Rename")}>
      <button
        type="button"
        className="card-rename"
        aria-label={t("Rename {name}", { name: row.title || t("Untitled") })}
        onClick={() => onStartRename(row.id)}
      >
        <Pencil size={13} />
      </button>
    </Tooltip>
  );
}

export function useSteps(limit: number): [number, () => void] {
  const [loads, setLoads] = useState(1);
  return [limit * loads, () => setLoads((count) => count + 1)];
}

export function LoadMore({
  onMore,
  onLimit,
  style,
}: {
  onMore(): void;
  onLimit?: ((anchor: AnchorRect) => void) | undefined;
  style?: CSSProperties | undefined;
}) {
  const t = useNotesT();
  return (
    <div className="db__load-more" style={style}>
      <button type="button" className="db__load-more-button" onClick={onMore}>
        <ArrowDown size={15} />
        {t("Load more")}
      </button>
      {onLimit ? (
        <Tooltip label={t("Load limit")}>
          <button
            type="button"
            className="db__tool"
            aria-label={t("Load limit")}
            onClick={(event) => onLimit(rectOf(event.currentTarget))}
          >
            <MoreHorizontal size={16} />
          </button>
        </Tooltip>
      ) : null}
    </div>
  );
}
