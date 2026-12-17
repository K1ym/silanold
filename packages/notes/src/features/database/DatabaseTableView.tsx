/* oxlint-disable react/refs -- Table drag, resize, and selection handlers coordinate directly with native DOM geometry. */
// @effect-diagnostics globalTimers:off -- Table column drag suppresses the trailing click event with a macrotask.
import { Check, GripVertical, Minus, Plus, Trash2 } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Tooltip } from "../../components/Tooltip.tsx";
import type {
  DatabaseView as View,
  NotePage,
  OptionColor,
  PropertyValue,
} from "../../core/types.ts";
import { pointRect, rectOf, type AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";
import { shownPropertyName } from "./database-labels.ts";
import {
  clampColumnWidth,
  COLUMN_WIDTH,
  columnWidth,
  columnWraps,
  loadLimit,
  TITLE_COLUMN,
} from "./database-model.ts";
import {
  LoadMore,
  pressName,
  RowActions,
  RowName,
  RowPageMark,
  useSteps,
  type LayoutProps,
  type RowPlace,
  type RowRenaming,
} from "./DatabaseShared.tsx";
import { PropertyEditor, PropertyIcon, TitleIcon } from "./properties.tsx";
import { useTableKeys } from "./useTableKeys.ts";

const TITLE_DEFAULT_WIDTH = "max(168px, min(440px, 48cqi))";

const placeOver = (event: DragEvent<HTMLElement>): RowPlace => {
  const box = event.currentTarget.getBoundingClientRect();
  return event.clientY < box.top + box.height / 2 ? "before" : "after";
};

function PickBox({
  label,
  checked,
  onPick,
}: {
  label: string;
  checked: boolean | "mixed";
  onPick(range: boolean): void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      className={`checkbox db__pick ${checked ? "is-checked" : ""}`}
      onClick={(event) => onPick(event.shiftKey)}
    >
      {checked === "mixed" ? <Minus /> : <Check />}
    </button>
  );
}

function RowGutter({
  name,
  picked,
  onPick,
  onDragStart,
  onDragEnd,
  onMenu,
}: {
  name: string;
  picked: boolean;
  onPick(range: boolean): void;
  onDragStart(event: DragEvent<HTMLElement>): void;
  onDragEnd(): void;
  onMenu(anchor: AnchorRect): void;
}) {
  const t = useNotesT();
  return (
    <div className="db__gutter-tools">
      <span
        role="button"
        tabIndex={0}
        className="db__grip"
        aria-label={t("Move {name}", { name })}
        aria-haspopup="menu"
        draggable
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onClick={(event) => onMenu(rectOf(event.currentTarget))}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          onMenu(rectOf(event.currentTarget));
        }}
      >
        <GripVertical size={14} />
      </span>
      <PickBox label={t("Select {name}", { name })} checked={picked} onPick={onPick} />
    </div>
  );
}

function ColumnHead({
  icon,
  label,
  open,
  readOnly,
  onMenu,
  onPress,
}: {
  icon: ReactNode;
  label: string;
  open: boolean;
  readOnly: boolean;
  onMenu(anchor: AnchorRect): void;
  onPress?: ((event: ReactPointerEvent<HTMLElement>) => void) | undefined;
}) {
  const content = (
    <>
      {icon}
      <span className="db__th-name">{label}</span>
    </>
  );
  if (readOnly) return <div className="db__th">{content}</div>;
  return (
    <button
      type="button"
      className={`db__th ${open ? "is-open" : ""}`}
      aria-haspopup="menu"
      aria-expanded={open}
      onPointerDown={onPress}
      onClick={(event) => onMenu(rectOf(event.currentTarget))}
    >
      {content}
    </button>
  );
}

function ColumnResize({
  column,
  active,
  onStart,
}: {
  column: string;
  active: boolean;
  onStart(column: string, event: ReactPointerEvent<HTMLElement>): void;
}) {
  return (
    <span
      className={`db__resize ${active ? "is-active" : ""}`}
      aria-hidden="true"
      data-resize={column}
      onPointerDown={(event) => onStart(column, event)}
    />
  );
}

export function TableLayout({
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
  onSetProperty,
  onAddOption,
  onRecolorOption,
  onAddProperty,
  readOnly,
  minimal,
  view,
  titleLabel,
  titleIcon,
  menuColumn,
  onColumnMenu,
  onResize,
  onMoveColumn,
  onLoadLimit,
  onMoveRows,
  onDeleteRows,
  onRowMenu,
}: LayoutProps &
  RowRenaming & {
    onAddInline(): void;
    onSetProperty(row: NotePage, propertyId: string, value: PropertyValue): void;
    onAddOption(propertyId: string, name: string): void;
    onRecolorOption(propertyId: string, name: string, color: OptionColor): void;
    onAddProperty(anchor: AnchorRect): void;
    minimal: boolean;
    view: View;
    titleLabel: string;
    titleIcon: string | undefined;
    menuColumn: string | null;
    onColumnMenu(column: string, anchor: AnchorRect): void;
    onResize(column: string, width: number): void;
    onMoveColumn(column: string, slot: number): void;
    onLoadLimit(anchor: AnchorRect): void;
    onMoveRows(ids: string[], targetId: string, place: RowPlace, anchor: AnchorRect): void;
    onDeleteRows(ids: string[]): void;
    onRowMenu(rowId: string, anchor: AnchorRect): void;
  }) {
  const t = useNotesT();
  const [count, loadMore] = useSteps(loadLimit(view));
  const shown = rows.length > count ? rows.slice(0, count) : rows;
  const gutter = !readOnly;
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const lastPicked = useRef<string | null>(null);
  const selected = useMemo(
    () => shown.filter((row) => picked.has(row.id)).map((row) => row.id),
    [picked, shown],
  );
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const [dragging, setDragging] = useState<readonly string[] | null>(null);
  const draggingRef = useRef<readonly string[] | null>(null);
  const [drop, setDrop] = useState<{ id: string; place: RowPlace } | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const cellKeys = useTableKeys({
    wrapRef,
    rows: shown,
    properties,
    readOnly,
    onStartRename,
    onSetProperty,
  });

  const pick = useCallback(
    (rowId: string, range: boolean) => {
      const from =
        range && lastPicked.current ? shown.findIndex((row) => row.id === lastPicked.current) : -1;
      const to = shown.findIndex((row) => row.id === rowId);
      setPicked((current) => {
        const next = new Set(current);
        if (from >= 0 && to >= 0) {
          for (const row of shown.slice(Math.min(from, to), Math.max(from, to) + 1))
            next.add(row.id);
        } else if (next.has(rowId)) {
          next.delete(rowId);
        } else {
          next.add(rowId);
        }
        return next;
      });
      lastPicked.current = rowId;
    },
    [shown],
  );

  const anyPicked = selected.length > 0;
  const deleteRef = useRef<() => void>(() => {});
  deleteRef.current = () => {
    onDeleteRows(selected);
    setPicked(new Set());
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize global keyboard and pointer dismiss handlers for picked rows.
  useEffect(() => {
    if (!anyPicked) return;
    const key = (event: KeyboardEvent) => {
      const target = event.target as Element | null;
      if (target?.closest("input, textarea, [contenteditable='true']")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        setPicked(new Set());
      } else if (event.key === "Backspace" || event.key === "Delete") {
        event.preventDefault();
        deleteRef.current();
      }
    };
    const away = (event: PointerEvent) => {
      const target = event.target as Node;
      if (wrapRef.current?.contains(target) || barRef.current?.contains(target)) return;
      setPicked(new Set());
    };
    window.addEventListener("keydown", key);
    window.addEventListener("pointerdown", away, true);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("pointerdown", away, true);
    };
  }, [anyPicked]);

  const startDrag = useCallback(
    (event: DragEvent<HTMLElement>, rowId: string) => {
      const ids = selectedSet.has(rowId) ? selected : [rowId];
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/x-notes-row", rowId);
      const line = event.currentTarget.closest("tr");
      if (line) {
        const box = line.getBoundingClientRect();
        event.dataTransfer.setDragImage(line, event.clientX - box.left, event.clientY - box.top);
      }
      draggingRef.current = ids;
      setDragging(ids);
    },
    [selected, selectedSet],
  );
  const endDrag = useCallback(() => {
    draggingRef.current = null;
    setDragging(null);
    setDrop(null);
  }, []);
  const overRow = useCallback((event: DragEvent<HTMLTableRowElement>, rowId: string) => {
    const ids = draggingRef.current;
    if (!ids) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const place = placeOver(event);
    setDrop((current) => {
      if (ids.includes(rowId)) return null;
      return current?.id === rowId && current.place === place ? current : { id: rowId, place };
    });
  }, []);
  const dropOnRow = useCallback(
    (event: DragEvent<HTMLTableRowElement>, rowId: string) => {
      const ids = draggingRef.current;
      if (!ids) return;
      event.preventDefault();
      const place = placeOver(event);
      endDrag();
      if (!ids.includes(rowId))
        onMoveRows([...ids], rowId, place, pointRect(event.clientX, event.clientY));
    },
    [endDrag, onMoveRows],
  );

  const [resizing, setResizing] = useState<{ column: string; width: number } | null>(null);
  const endResize = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clean up active column resize listeners on unmount.
  useEffect(() => () => endResize.current?.(), []);
  const widthOf = (column: string) =>
    resizing?.column === column ? resizing.width : columnWidth(view, column);
  const titleWidth = widthOf(TITLE_COLUMN);
  const title = titleWidth === undefined ? TITLE_DEFAULT_WIDTH : `${titleWidth}px`;
  const widths = properties.map((property) => widthOf(property.id) ?? COLUMN_WIDTH.property);
  const fixed = widths.reduce((sum, width) => sum + width, minimal ? 0 : COLUMN_WIDTH.addProperty);
  const tableWidth = `calc(${title} + ${fixed}px)`;
  const gutterWidth = gutter ? `calc(${tableWidth} + var(--db-gutter))` : tableWidth;
  const namesWrap = columnWraps(view, TITLE_COLUMN);
  const oneLine = properties
    .filter((property) => !columnWraps(view, property.id))
    .map((property) => property.id)
    .join("\n");

  const startResize = (column: string, event: ReactPointerEvent<HTMLElement>) => {
    const handle = event.currentTarget;
    const head = handle.closest("th");
    if (event.button !== 0 || !head || readOnly) return;
    event.preventDefault();
    const pointer = event.pointerId;
    const startX = event.clientX;
    const from = columnWidth(view, column) ?? head.getBoundingClientRect().width;
    let width = clampColumnWidth(from);
    const move = (moved: PointerEvent) => {
      width = clampColumnWidth(from + moved.clientX - startX);
      setResizing({ column, width });
    };
    const finish = (keep: boolean) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", escape, true);
      if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
      document.documentElement.classList.remove("is-resizing-column");
      endResize.current = null;
      setResizing(null);
      if (keep && width !== Math.round(from)) onResize(column, width);
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    const escape = (key: KeyboardEvent) => {
      if (key.key !== "Escape") return;
      key.preventDefault();
      key.stopPropagation();
      finish(false);
    };
    handle.setPointerCapture(pointer);
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape, true);
    document.documentElement.classList.add("is-resizing-column");
    endResize.current = cancel;
    setResizing({ column, width });
  };

  const [moving, setMoving] = useState<{
    column: string;
    dx: number;
    slot: number;
    line: { left: number; height: number } | null;
  } | null>(null);
  const endMove = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clean up active column drag listeners on unmount.
  useEffect(() => () => endMove.current?.(), []);
  const startMove = (column: string, event: ReactPointerEvent<HTMLElement>) => {
    const wrap = wrapRef.current;
    if (event.button !== 0 || readOnly || !wrap) return;
    const startX = event.clientX;
    const from = properties.findIndex((property) => property.id === column);
    let slot = from;
    let dragged = false;
    const heads = () =>
      [...wrap.querySelectorAll<HTMLElement>("thead th[data-column]")].filter(
        (head) => head.dataset.column !== TITLE_COLUMN,
      );
    const move = (moved: PointerEvent) => {
      const dx = moved.clientX - startX;
      if (!dragged && Math.abs(dx) < 4) return;
      if (!dragged) document.documentElement.classList.add("is-moving-column");
      dragged = true;
      const boxes = heads().map((head) => head.getBoundingClientRect());
      slot = boxes.filter((box) => box.left + box.width / 2 < moved.clientX).length;
      const still = slot === from || slot === from + 1;
      const edge = slot < boxes.length ? boxes[slot]!.left : boxes[boxes.length - 1]!.right;
      const table = wrap.querySelector("table");
      const line =
        still || !table
          ? null
          : {
              left: edge - wrap.getBoundingClientRect().left + wrap.scrollLeft,
              height: table.offsetHeight,
            };
      setMoving({ column, dx, slot, line });
    };
    const finish = (keep: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", escape, true);
      document.documentElement.classList.remove("is-moving-column");
      endMove.current = null;
      setMoving(null);
      if (!dragged) return;
      const swallow = (click: MouseEvent) => click.stopPropagation();
      window.addEventListener("click", swallow, true);
      setTimeout(() => window.removeEventListener("click", swallow, true));
      if (keep && slot !== from && slot !== from + 1) onMoveColumn(column, slot);
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    const escape = (key: KeyboardEvent) => {
      if (key.key !== "Escape") return;
      key.preventDefault();
      key.stopPropagation();
      finish(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape, true);
    endMove.current = cancel;
  };

  const body = useMemo(() => {
    const keptToOneLine = new Set(oneLine.split("\n"));
    return (
      <tbody>
        {shown.map((row) => (
          <tr
            key={row.id}
            className={
              [
                peekId === row.id ? "is-peeked" : "",
                selectedSet.has(row.id) ? "is-selected" : "",
                dragging?.includes(row.id) ? "is-dragging" : "",
                drop?.id === row.id ? `is-drop-${drop.place}` : "",
              ]
                .join(" ")
                .trim() || undefined
            }
            data-page-id={row.id}
            onDragOver={gutter ? (event) => overRow(event, row.id) : undefined}
            onDrop={gutter ? (event) => dropOnRow(event, row.id) : undefined}
          >
            {gutter ? (
              <td className="db__gutter">
                <RowGutter
                  name={row.title || t("Untitled")}
                  picked={selectedSet.has(row.id)}
                  onPick={(range) => pick(row.id, range)}
                  onDragStart={(event) => startDrag(event, row.id)}
                  onDragEnd={endDrag}
                  onMenu={(anchor) => onRowMenu(row.id, anchor)}
                />
              </td>
            ) : null}
            <td
              data-cell={TITLE_COLUMN}
              className={`db__name ${readOnly ? "" : "is-renamable"}`}
              onMouseDown={(event) =>
                pressName(event, row, "db__row-title", readOnly, onStartRename)
              }
            >
              <div className={`db__row-name ${namesWrap ? "is-wrapped" : ""}`}>
                <RowName
                  row={row}
                  mark={
                    minimal ? null : bare.has(row.id) ? (
                      <span className="db__row-icon" aria-hidden="true" />
                    ) : (
                      <RowPageMark row={row} className="db__row-icon" size={14} onOpen={onOpen} />
                    )
                  }
                  titleClass="db__row-title"
                  label={titleLabel}
                  readOnly={readOnly}
                  renaming={row.id === renamingId}
                  caret={renameCaret}
                  onOpen={onOpen}
                  onStopRename={onStopRename}
                  onRename={onRename}
                />
                {row.id === renamingId ? null : <RowActions row={row} onOpen={onOpen} />}
              </div>
            </td>
            {properties.map((property) => (
              <td key={property.id} data-cell={property.id}>
                <PropertyEditor
                  property={property}
                  value={row.properties?.[property.id]}
                  row={row}
                  readOnly={readOnly}
                  wrap={!keptToOneLine.has(property.id)}
                  cell
                  onChange={(next) => onSetProperty(row, property.id, next)}
                  onCreateOption={(name) => onAddOption(property.id, name)}
                  onRecolorOption={(name, color) => onRecolorOption(property.id, name, color)}
                />
              </td>
            ))}
            {minimal ? null : <td />}
          </tr>
        ))}
      </tbody>
    );
  }, [
    bare,
    dragging,
    drop,
    dropOnRow,
    endDrag,
    gutter,
    minimal,
    namesWrap,
    onAddOption,
    onOpen,
    onRecolorOption,
    oneLine,
    onRename,
    onRowMenu,
    onSetProperty,
    onStartRename,
    onStopRename,
    overRow,
    peekId,
    pick,
    properties,
    readOnly,
    renameCaret,
    renamingId,
    selectedSet,
    shown,
    startDrag,
    t,
    titleLabel,
  ]);

  const allPicked = anyPicked && selected.length === shown.length;

  return (
    <>
      {anyPicked ? (
        <div className="db__selection-anchor">
          <div ref={barRef} className="db__selection" role="toolbar" aria-label={t("Picked rows")}>
            <span className="db__selection-count">
              {t("{count} selected", { count: selected.length })}
            </span>
            <Tooltip label={t("Delete")}>
              <button
                type="button"
                className="db__tool"
                aria-label={t("Delete")}
                onClick={() => deleteRef.current()}
              >
                <Trash2 size={15} />
              </button>
            </Tooltip>
          </div>
        </div>
      ) : null}
      <div
        ref={wrapRef}
        className={`db__table-wrap scroller ${gutter ? "has-gutter" : ""} ${anyPicked ? "has-picked" : ""}`}
        tabIndex={-1}
        onKeyDown={cellKeys.onKeyDown}
        onKeyDownCapture={cellKeys.onKeyDownCapture}
        onBlur={cellKeys.onBlur}
      >
        <table className="db__table" style={{ width: gutterWidth }}>
          <colgroup>
            {gutter ? <col className="db__gutter-col" /> : null}
            <col style={{ width: title }} />
            {properties.map((property, index) => (
              <col key={property.id} style={{ width: widths[index] }} />
            ))}
            {minimal ? null : <col />}
          </colgroup>
          <thead>
            <tr>
              {gutter ? (
                <th className="db__gutter">
                  <div className="db__gutter-tools">
                    <PickBox
                      label={t("Select all")}
                      checked={allPicked ? true : anyPicked ? "mixed" : false}
                      onPick={() =>
                        setPicked(allPicked ? new Set() : new Set(shown.map((row) => row.id)))
                      }
                    />
                  </div>
                </th>
              ) : null}
              <th className="db__name" data-column={TITLE_COLUMN}>
                <ColumnHead
                  icon={minimal ? null : <TitleIcon icon={titleIcon} />}
                  label={titleLabel}
                  open={menuColumn === TITLE_COLUMN}
                  readOnly={readOnly}
                  onMenu={(anchor) => onColumnMenu(TITLE_COLUMN, anchor)}
                />
                {readOnly ? null : (
                  <ColumnResize
                    column={TITLE_COLUMN}
                    active={resizing?.column === TITLE_COLUMN}
                    onStart={startResize}
                  />
                )}
              </th>
              {properties.map((property) => (
                <th
                  key={property.id}
                  data-column={property.id}
                  className={moving?.column === property.id ? "is-moving" : undefined}
                  style={
                    moving?.column === property.id
                      ? { transform: `translateX(${moving.dx}px)` }
                      : undefined
                  }
                >
                  <ColumnHead
                    icon={minimal ? null : <PropertyIcon property={property} />}
                    label={shownPropertyName(property, t)}
                    open={menuColumn === property.id}
                    readOnly={readOnly}
                    onMenu={(anchor) => onColumnMenu(property.id, anchor)}
                    onPress={(event) => startMove(property.id, event)}
                  />
                  {readOnly ? null : (
                    <ColumnResize
                      column={property.id}
                      active={resizing?.column === property.id}
                      onStart={startResize}
                    />
                  )}
                </th>
              ))}
              {minimal ? null : (
                <th className="db__add-property">
                  <Tooltip label={t("Add property")}>
                    <button
                      type="button"
                      aria-label={t("Add property")}
                      onClick={(event) => onAddProperty(rectOf(event.currentTarget))}
                    >
                      <Plus size={15} />
                    </button>
                  </Tooltip>
                </th>
              )}
            </tr>
          </thead>
          {body}
        </table>
        {moving?.line != null ? (
          <div className="db__column-drop" style={moving.line} aria-hidden="true" />
        ) : null}
        {shown.length < rows.length ? (
          <LoadMore
            style={{ width: tableWidth }}
            onMore={loadMore}
            onLimit={readOnly ? undefined : onLoadLimit}
          />
        ) : null}
        {readOnly ? null : (
          <button
            type="button"
            className="db__add-row"
            style={{ width: tableWidth }}
            onClick={onAddInline}
          >
            <Plus size={15} />
            {t("New page")}
          </button>
        )}
      </div>
    </>
  );
}
