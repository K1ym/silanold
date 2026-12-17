import { CalendarDays, Group, Plus } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { useCaretListbox } from "../../hooks/useCaretListbox.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";
import { dateLabel } from "../../core/inline-content.ts";
import { pageGlyph } from "./block-registry.tsx";
import type { MentionItem } from "./mentions.ts";

export interface NarrowedMentionLabels {
  readonly menuAriaLabel: string;
  readonly emptyHint: string;
  readonly createLabel: (title: string) => string;
  readonly createMeta: string;
}

function renderHighlightedTitle(title: string, query: string): ReactNode {
  const needle = query.trim();
  if (!needle) return title;
  const idx = title.toLowerCase().indexOf(needle.toLowerCase());
  if (idx < 0) return title;
  return (
    <>
      {title.slice(0, idx)}
      <span className="mention-menu__match">{title.slice(idx, idx + needle.length)}</span>
      {title.slice(idx + needle.length)}
    </>
  );
}

/** The menu `@` and `[[` open: pages to mention (and, for `[[`, blocks), dates,
 *  and a new page by the name typed. The keyboard stays in the text — the editor moves the active
 *  row — so typing on keeps narrowing it, as in Notion. */
export function MentionMenu({
  trigger,
  items,
  activeIndex,
  onSelect,
  narrowed = false,
  query = "",
  onHoverIndex,
  labels,
}: {
  trigger: "@" | "[[";
  items: readonly MentionItem[];
  activeIndex: number;
  onSelect(item: MentionItem): void;
  narrowed?: boolean | undefined;
  query?: string | undefined;
  onHoverIndex?: ((index: number) => void) | undefined;
  labels?: NarrowedMentionLabels | undefined;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const listId = useId();
  const t = useNotesT();
  // A page with neither a title nor words goes by the core's English fallback.
  const named = (name: string) => (name === "Untitled" ? t("Untitled") : name);
  useCaretListbox(listId, items[activeIndex] ? `${listId}-${activeIndex}` : undefined);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-mention-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  if (narrowed) {
    const pageItems = items.filter(
      (item): item is Extract<MentionItem, { kind: "page" }> => item.kind === "page",
    );
    const createItem = items.find(
      (item): item is Extract<MentionItem, { kind: "new" }> => item.kind === "new",
    );
    const menuLabel = labels?.menuAriaLabel ?? t("Link to a page");
    const emptyHint = labels?.emptyHint ?? t("Type a note title to link");

    return (
      <div
        ref={listRef}
        className="menu slash mention-menu mention-menu--narrowed"
        data-testid="silan-wikilink-menu"
        id={listId}
        role="listbox"
        aria-label={menuLabel}
      >
        <div className="mention-menu__list">
          {pageItems.map((item) => {
            const index = items.indexOf(item);
            const isSelected = index === activeIndex;
            return (
              <button
                type="button"
                key={item.key}
                id={`${listId}-${index}`}
                tabIndex={-1}
                role="option"
                aria-selected={isSelected}
                data-selected={isSelected ? "true" : "false"}
                data-mention-index={index}
                className={`mention-menu__row ${isSelected ? "is-active" : ""}`}
                onMouseMove={() => {
                  if (index !== activeIndex) onHoverIndex?.(index);
                }}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onSelect(item)}
              >
                <span className="mention-menu__title">
                  {renderHighlightedTitle(named(item.name), query)}
                </span>
                {item.meta ? <span className="mention-menu__meta">{item.meta}</span> : null}
              </button>
            );
          })}
          {pageItems.length === 0 && !createItem ? (
            <div className="mention-menu__empty">{emptyHint}</div>
          ) : null}
          {createItem ? (
            <>
              {pageItems.length > 0 ? (
                <div className="mention-menu__divider" role="separator" />
              ) : null}
              {(() => {
                const index = items.indexOf(createItem);
                const isSelected = index === activeIndex;
                return (
                  <button
                    type="button"
                    key={createItem.key}
                    id={`${listId}-${index}`}
                    tabIndex={-1}
                    role="option"
                    aria-selected={isSelected}
                    data-selected={isSelected ? "true" : "false"}
                    data-mention-index={index}
                    data-wikilink-create=""
                    className={`mention-menu__row mention-menu__row--create ${isSelected ? "is-active" : ""}`}
                    onMouseMove={() => {
                      if (index !== activeIndex) onHoverIndex?.(index);
                    }}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => onSelect(createItem)}
                  >
                    <span className="mention-menu__title">
                      {labels
                        ? labels.createLabel(createItem.title)
                        : t("New “{title}”", { title: createItem.title })}
                    </span>
                    {labels?.createMeta ? (
                      <span className="mention-menu__meta">{labels.createMeta}</span>
                    ) : null}
                  </button>
                );
              })()}
            </>
          ) : null}
        </div>
      </div>
    );
  }

  if (!items.length) {
    return (
      <div className="menu slash mention-menu" id={listId}>
        <div className="slash__empty">{t("No pages found")}</div>
      </div>
    );
  }
  const sections = [
    { title: "Pages", items: items.filter((item) => item.kind === "page") },
    { title: "Blocks", items: items.filter((item) => item.kind === "block") },
    { title: "Date", items: items.filter((item) => item.kind === "date") },
    { title: "", items: items.filter((item) => item.kind === "new") },
  ].filter((section) => section.items.length);

  return (
    <div
      ref={listRef}
      className="menu slash mention-menu"
      id={listId}
      role="listbox"
      aria-label={trigger === "[[" ? t("Link to a page") : t("Mention")}
    >
      {sections.map((section) => (
        <div className="menu__section" key={section.title || "new"}>
          {section.title ? <div className="menu__section-title">{t(section.title)}</div> : null}
          {section.items.map((item) => {
            const index = items.indexOf(item);
            return (
              <button
                type="button"
                key={item.key}
                id={`${listId}-${index}`}
                tabIndex={-1}
                role="option"
                aria-selected={index === activeIndex}
                data-mention-index={index}
                className={`menu__item ${index === activeIndex ? "is-active" : ""}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onSelect(item)}
              >
                {item.kind === "page" ? (
                  <>
                    <span className="menu__icon">{pageGlyph(item.page, 16)}</span>
                    <span className="menu__copy">
                      <span className="menu__label">{named(item.name)}</span>
                      {item.context ? (
                        <span className="menu__description">
                          {t("in {name}", { name: named(item.context) })}
                        </span>
                      ) : null}
                    </span>
                  </>
                ) : item.kind === "block" ? (
                  <>
                    <span className="menu__icon">
                      <Group size={16} />
                    </span>
                    <span className="menu__copy">
                      <span className="menu__label">{item.text}</span>
                      <span className="menu__description">
                        {t("in {name}", { name: named(item.context) })}
                      </span>
                    </span>
                  </>
                ) : item.kind === "date" ? (
                  <>
                    <span className="menu__icon">
                      <CalendarDays size={16} />
                    </span>
                    <span className="menu__copy">
                      <span className="menu__label">{t(item.label)}</span>
                      <span className="menu__description">{dateLabel(item.date)}</span>
                    </span>
                  </>
                ) : (
                  <>
                    <span className="menu__icon">
                      <Plus size={16} />
                    </span>
                    <span className="menu__copy">
                      <span className="menu__label">
                        {t("New page “{title}”", { title: item.title })}
                      </span>
                      <span className="menu__description">{t("Inside this page")}</span>
                    </span>
                  </>
                )}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
