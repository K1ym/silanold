import { Plus } from "lucide-react";
import { useMemo, useState, type DragEvent } from "react";
import { pagePreview } from "../../core/block-tree.ts";
import type { DatabaseProperty, NotePage } from "../../core/types.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";
import { shownPropertyName, shownStatusName } from "./database-labels.ts";
import { propertyOptions, propertyValue } from "./database-model.ts";
import {
  CardRename,
  CardTitle,
  LoadMore,
  RowChips,
  type CardEditing,
  type LayoutProps,
} from "./DatabaseShared.tsx";
import { OptionTag } from "./properties.tsx";

export function BoardLayout({
  rows,
  properties,
  property,
  onOpen,
  onMove,
  renamingId,
  onStartRename,
  onStopRename,
  onRename,
  onAddInline,
  readOnly,
  limit,
}: LayoutProps &
  CardEditing & {
    property: DatabaseProperty;
    onMove(row: NotePage, value: string): void;
    limit: number;
  }) {
  const t = useNotesT();
  const [dragRowId, setDragRowId] = useState<string | null>(null);
  const [dropColumn, setDropColumn] = useState<string | null>(null);
  const [loads, setLoads] = useState<Readonly<Record<string, number>>>({});
  const options = propertyOptions(property);
  const byColumn = useMemo(() => {
    const groups = new Map<string, NotePage[]>();
    for (const row of rows) {
      const value = propertyValue(row, property);
      const group = groups.get(value);
      if (group) group.push(row);
      else groups.set(value, [row]);
    }
    return groups;
  }, [property, rows]);
  const unset = property.type === "select" ? (byColumn.get("") ?? []) : [];
  const columns = unset.length ? ["", ...options] : options;

  const onDrop = (value: string) => (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDropColumn(null);
    const row = rows.find((item) => item.id === dragRowId);
    setDragRowId(null);
    if (row) onMove(row, value);
  };

  return (
    <div className="board scroller">
      {columns.map((value) => {
        const items = byColumn.get(value) ?? [];
        const count = limit * (loads[value] ?? 1);
        const label = value
          ? property.type === "status"
            ? shownStatusName(value, t)
            : value
          : t("No {name}", { name: shownPropertyName(property, t) });
        return (
          <section
            key={value || "none"}
            className={`board__column ${dropColumn === value ? "is-drop-target" : ""}`}
            aria-label={label}
            onDragOver={(event) => {
              if (!dragRowId) return;
              event.preventDefault();
              setDropColumn(value);
            }}
            onDragLeave={() => setDropColumn((current) => (current === value ? null : current))}
            onDrop={onDrop(value)}
          >
            <header className="board__column-head">
              {value ? (
                <OptionTag property={property} value={value} />
              ) : (
                <span className="tag">{label}</span>
              )}
              <span className="board__count">{items.length}</span>
              {readOnly ? null : (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={t("New row in {name}", { name: label })}
                  onClick={() => onAddInline(value ? { [property.id]: value } : undefined)}
                >
                  <Plus size={15} />
                </button>
              )}
            </header>
            {(items.length > count ? items.slice(0, count) : items).map((row) => {
              const preview = pagePreview(row, 1)[0];
              const renaming = row.id === renamingId;
              return (
                <div
                  key={row.id}
                  className={`board__card ${dragRowId === row.id ? "is-dragging" : ""} ${renaming ? "is-renaming" : ""}`}
                  data-page-id={row.id}
                  draggable={!renaming && !readOnly}
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/x-notes-row", row.id);
                    setDragRowId(row.id);
                  }}
                  onDragEnd={() => {
                    setDragRowId(null);
                    setDropColumn(null);
                  }}
                >
                  <CardTitle
                    row={row}
                    renaming={renaming}
                    className="board__card-title"
                    onOpen={onOpen}
                    onRename={onRename}
                    onStopRename={onStopRename}
                  />
                  <RowChips row={row} properties={properties} exclude={property.id} limit={3} />
                  {preview ? <p>{preview}</p> : null}
                  {renaming || readOnly ? null : (
                    <CardRename row={row} onStartRename={onStartRename} />
                  )}
                </div>
              );
            })}
            {items.length > count ? (
              <LoadMore
                onMore={() =>
                  setLoads((current) => ({ ...current, [value]: (current[value] ?? 1) + 1 }))
                }
              />
            ) : null}
            {readOnly ? null : (
              <button
                type="button"
                className="board__add"
                onClick={() => onAddInline(value ? { [property.id]: value } : undefined)}
              >
                <Plus size={14} />
                {t("New")}
              </button>
            )}
          </section>
        );
      })}
    </div>
  );
}
