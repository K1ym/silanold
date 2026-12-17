/* oxlint-disable react/exhaustive-effect-dependencies -- Changing the search result count clamps the roving cursor. */
import { FileText, Files, Users } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Popover } from "../../components/Popover.tsx";
import { imeComposing } from "../../core/keyboard.ts";
import { pageName } from "../../core/block-tree.ts";
import type { AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import type { NotePage } from "../../core/types.ts";
import { useWorkspace } from "../../app/workspace-context.tsx";
import { pageAncestry } from "../../core/page-tree.ts";
import { usePages } from "../../app/workspace-store.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";
import type { NotesT } from "../../i18n/notes-i18n.ts";

// pageName's own fallback is English; the reader sees theirs.
function nameOf(page: NotePage, t: NotesT): string {
  const name = pageName(page);
  return name === "Untitled" ? t("Untitled") : name;
}

export function MoveToMenu({
  anchor,
  pages,
  count,
  placeholder,
  onMove,
  onMoveToTop,
  onClose,
}: {
  anchor: AnchorRect;
  pages: NotePage[];
  count: number;
  /** What the search asks for; by default, where the blocks should go. */
  placeholder?: string | undefined;
  onMove(pageId: string): void;
  /** Offered only where a page may go back to the top of Files: it leads
   *  the list, as Notion's Private does. */
  onMoveToTop?: (() => void) | undefined;
  onClose(): void;
}) {
  const t = useNotesT();
  const { spaceOf } = useWorkspace();
  const allPages = usePages();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  const listId = useId();

  const needle = query.trim().toLowerCase();
  const hits = useMemo(() => {
    return pages
      .map((page) => ({
        page,
        crumb: pageAncestry(allPages, page.id)
          .slice(0, -1)
          .map((item) => nameOf(item, t))
          .join(" / "),
        // Whatever moves under a shared page is shared with everyone in it.
        shared: Boolean(spaceOf(page.id)),
      }))
      .filter(
        ({ page, crumb }) =>
          !needle ||
          nameOf(page, t).toLowerCase().includes(needle) ||
          crumb.toLowerCase().includes(needle),
      )
      .toSorted((left, right) => right.page.updated_at.localeCompare(left.page.updated_at))
      .slice(0, 50);
  }, [allPages, needle, pages, spaceOf, t]);
  // Null is the top of Files, first when it is offered at all.
  const top =
    Boolean(onMoveToTop) &&
    (!needle ||
      t("Top level").toLowerCase().includes(needle) ||
      t("Files").toLowerCase().includes(needle));
  const options: Array<(typeof hits)[number] | null> = top ? [null, ...hits] : hits;
  const choose = (option: (typeof hits)[number] | null) => {
    if (option) onMove(option.page.id);
    else onMoveToTop?.();
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useEffect(() => {
    listRef.current?.querySelector(".is-active")?.scrollIntoView({ block: "nearest" });
  }, [active]);

  return (
    <Popover
      open
      anchor={anchor}
      placement="bottom-start"
      role="dialog"
      label={t("Move to")}
      onDismiss={onClose}
    >
      <div className="move-to">
        <input
          autoFocus
          className="move-to__search"
          value={query}
          placeholder={
            placeholder ?? (count > 1 ? t("Move {count} paragraphs to…", { count }) : t("Move to…"))
          }
          aria-label={t("Page to move to")}
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={
            options.length ? `${listId}-${Math.min(active, options.length - 1)}` : undefined
          }
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (imeComposing(event)) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const delta = event.key === "ArrowDown" ? 1 : -1;
              setActive((index) => (index + delta + options.length) % Math.max(1, options.length));
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (options.length) choose(options[Math.min(active, options.length - 1)]!);
            }
          }}
        />
        <div
          className="move-to__list"
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={t("Pages")}
        >
          {options.length ? (
            options.map((hit, index) => (
              <button
                key={hit?.page.id ?? "top"}
                id={`${listId}-${index}`}
                tabIndex={-1}
                type="button"
                role="option"
                aria-selected={index === active}
                className={`move-to__item ${index === active ? "is-active" : ""}`}
                onPointerMove={() => setActive(index)}
                onClick={() => choose(hit)}
              >
                <span className="move-to__icon" aria-hidden="true">
                  {hit ? hit.page.icon || <FileText size={15} /> : <Files size={15} />}
                </span>
                <span className="move-to__copy">
                  <span className="move-to__title">
                    {hit ? nameOf(hit.page, t) : t("Top level")}
                  </span>
                  {hit ? (
                    hit.crumb ? (
                      <span className="move-to__crumb">{hit.crumb}</span>
                    ) : null
                  ) : (
                    <span className="move-to__crumb">{t("Files")}</span>
                  )}
                </span>
                {hit?.shared ? (
                  <span className="move-to__shared" role="img" aria-label={t("Shared")}>
                    <Users size={13} />
                  </span>
                ) : null}
              </button>
            ))
          ) : (
            <p className="move-to__empty">{t("No pages match")}</p>
          )}
        </div>
      </div>
    </Popover>
  );
}
