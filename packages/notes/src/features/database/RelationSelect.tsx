import { ArrowUpRight, Check, FileText, Table2, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Popover } from "../../components/Popover.tsx";
import { useOptionalUi } from "../../app/ui-context.tsx";
import { useWorkspace } from "../../app/workspace-context.tsx";
import { useWorkspaceState } from "../../app/workspace-store.ts";
import { pageName } from "../../core/block-tree.ts";
import type { DatabaseProperty } from "../../core/types.ts";
import { rectOf, type AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";
import { shownPropertyName } from "./database-labels.ts";

export function RelationSelectValue({
  property,
  value,
  rowId,
  readOnly,
  onChange,
}: {
  property: DatabaseProperty;
  value: string[];
  rowId?: string | undefined;
  readOnly: boolean;
  onChange(next: string[]): void;
}) {
  const t = useNotesT();
  const untitled = t("Untitled");
  const pages = useWorkspaceState((state) => state.pages);
  const { selectPage } = useWorkspace();
  const ui = useOptionalUi();
  const cellRef = useRef<HTMLDivElement | null>(null);
  const [anchor, setAnchor] = useState<AnchorRect | null>(null);
  const [query, setQuery] = useState("");

  const candidates = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return Object.values(pages)
      .filter((page) => !page.archived && page.id !== rowId)
      .filter((page) => {
        if (!needle) return true;
        return (pageName(page) || untitled).toLocaleLowerCase().includes(needle);
      })
      .toSorted((left, right) =>
        (pageName(left) || untitled).localeCompare(pageName(right) || untitled),
      );
  }, [pages, query, rowId, untitled]);

  const toggle = (targetId: string) => {
    if (readOnly) return;
    if (value.includes(targetId)) onChange(value.filter((id) => id !== targetId));
    else onChange([...value, targetId]);
  };

  const openLinked = (targetId: string, full: boolean) => {
    if (!full && ui) {
      ui.openPeek(targetId);
      return;
    }
    selectPage(targetId);
    ui?.closePeek();
  };

  const openPicker = () => {
    if (readOnly || !cellRef.current) return;
    const rect = rectOf(cellRef.current);
    setAnchor({ ...rect, bottom: rect.top, height: 0 });
    setQuery("");
  };

  return (
    <>
      <div
        ref={cellRef}
        role={readOnly ? undefined : "button"}
        tabIndex={readOnly ? undefined : 0}
        className={`db__cell db__cell--select db__cell--multi db__cell--relation ${readOnly ? "" : "is-editable"}`}
        aria-label={shownPropertyName(property, t)}
        aria-haspopup={readOnly ? undefined : "dialog"}
        aria-expanded={readOnly ? undefined : Boolean(anchor)}
        data-history-field={`property:${property.id}`}
        onClick={(event) => {
          if ((event.target as Element).closest("button")) return;
          openPicker();
        }}
        onKeyDown={(event) => {
          if (readOnly) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openPicker();
          }
        }}
      >
        {value.length ? (
          value.map((targetId) => {
            const target = pages[targetId];
            const label = target ? pageName(target) || untitled : t("Missing page");
            return (
              <span key={targetId} className="db__relation-pill">
                <button
                  type="button"
                  className="db__relation-link"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (target) openLinked(targetId, event.metaKey || event.ctrlKey);
                  }}
                >
                  <span className="db__relation-icon" aria-hidden="true">
                    {target?.icon ? (
                      target.icon
                    ) : target?.kind === "database" ? (
                      <Table2 size={12} />
                    ) : (
                      <ArrowUpRight size={12} />
                    )}
                  </span>
                  <span className="db__relation-label">{label}</span>
                </button>
                {readOnly ? null : (
                  <button
                    type="button"
                    className="db__relation-remove"
                    aria-label={t("Remove {name}", { name: label })}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggle(targetId);
                    }}
                  >
                    <X size={11} />
                  </button>
                )}
              </span>
            );
          })
        ) : (
          <span className="db__placeholder">{readOnly ? "" : t("Empty")}</span>
        )}
      </div>

      <Popover
        open={Boolean(anchor)}
        anchor={anchor}
        placement="bottom-start"
        gap={0}
        role="dialog"
        label={shownPropertyName(property, t)}
        onDismiss={() => setAnchor(null)}
      >
        <div
          className="multi-pick"
          style={{ width: Math.min(320, Math.max(230, anchor?.width ?? 240)) }}
        >
          <div className="multi-pick__head">
            <input
              className="multi-pick__field"
              value={query}
              autoFocus
              spellCheck={false}
              aria-label={t("Search pages for {name}", { name: shownPropertyName(property, t) })}
              placeholder={t("Search pages…")}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="multi-pick__options" role="listbox" aria-multiselectable="true">
            {candidates.length ? (
              candidates.slice(0, 60).map((page) => {
                const selected = value.includes(page.id);
                const label = pageName(page) || untitled;
                return (
                  <button
                    key={page.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={`menu__item ${selected ? "is-active" : ""}`}
                    onClick={() => toggle(page.id)}
                  >
                    <span className="menu__icon">
                      {page.icon ? (
                        page.icon
                      ) : page.kind === "database" ? (
                        <Table2 size={14} />
                      ) : (
                        <FileText size={14} />
                      )}
                    </span>
                    <span className="menu__copy">
                      <span className="menu__label">{label}</span>
                    </span>
                    {selected ? (
                      <span className="menu__hint">
                        <Check size={14} />
                      </span>
                    ) : null}
                  </button>
                );
              })
            ) : (
              <div className="db-filter__empty">{t("No matching pages")}</div>
            )}
          </div>
        </div>
      </Popover>
    </>
  );
}
