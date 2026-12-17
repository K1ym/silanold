import { Trash2 } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
import { Popover } from "../../components/Popover.tsx";
import { pageName } from "../../core/block-tree.ts";
import { isWebAddress } from "../../core/inline-content.ts";
import { imeComposing } from "../../core/keyboard.ts";
import type { NotePage } from "../../core/types.ts";
import type { AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import { pageGlyph } from "./block-registry.tsx";
import { linkHref } from "./FormatToolbar.tsx";
import { mentionItems } from "./mentions.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";

/** A link being edited: the words `start`–`end` of a paragraph (or the one
 *  token of a web page's mention), where it goes and what it shows. */
export interface LinkEditState {
  blockId: string;
  start: number;
  end: number;
  anchor: AnchorRect;
  href: string;
  title: string;
}

/** At most this many pages under the address. */
const FOUND = 5;

export function LinkEditor({
  state,
  pages,
  currentPageId,
  onSave,
  onRemove,
  onClose,
}: {
  state: LinkEditState;
  pages: Record<string, NotePage>;
  currentPageId: string;
  /** Where it goes and the words it shows, as typed. */
  onSave(next: { href: string; title: string }): void;
  onRemove(): void;
  onClose(): void;
}) {
  const t = useNotesT();
  const linkedPage = state.href.startsWith("#") ? pages[state.href.slice(1)] : undefined;
  const [pageId, setPageId] = useState<string | null>(linkedPage ? linkedPage.id : null);
  const [address, setAddress] = useState(linkedPage ? pageName(linkedPage) : state.href);
  const [title, setTitle] = useState(state.title);
  const [typed, setTyped] = useState(false);
  const [active, setActive] = useState(0);
  const done = useRef(false);
  const listId = useId();

  // Pages by the name typed, once something that is not an address is.
  const found = useMemo(
    () =>
      typed && !pageId && address.trim() && !isWebAddress(address.trim())
        ? mentionItems(address, "[[", pages, currentPageId)
            .flatMap((item) => (item.kind === "page" ? [item] : []))
            .slice(0, FOUND)
        : [],
    [address, currentPageId, pageId, pages, typed],
  );

  const close = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    if (save) {
      const href = pageId ? `#${pageId}` : linkHref(address);
      if (!href) onRemove();
      else if (href !== state.href || title !== state.title) {
        const page = pageId ? pages[pageId] : undefined;
        onSave({ href, title: title.trim() || (page ? pageName(page) : href) });
      }
    }
    onClose();
  };
  const choose = (page: NotePage) => {
    setPageId(page.id);
    setAddress(pageName(page));
    // Words that only said the old address say the page's name instead.
    if (!title.trim() || title === state.href) setTitle(pageName(page));
  };
  const keys = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (imeComposing(event)) return;
    if (found.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setActive(
        (index) => (index + (event.key === "ArrowDown" ? 1 : found.length - 1)) % found.length,
      );
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (found.length) choose(found[Math.min(active, found.length - 1)]!.page);
    else close(true);
  };
  const shownPage = pageId ? pages[pageId] : undefined;

  return (
    <Popover
      open
      anchor={state.anchor}
      placement="bottom-start"
      gap={4}
      role="dialog"
      label={t("Edit link")}
      group="link"
      onDismiss={() => close(true)}
    >
      <div className="link-edit">
        <label className="link-edit__field">
          <span className="link-edit__label">{t("Page or URL")}</span>
          <span className="link-edit__input">
            {shownPage ? (
              <span className="link-edit__glyph">{pageGlyph(shownPage, 15)}</span>
            ) : null}
            <input
              autoFocus
              aria-label={t("Page or URL")}
              role="combobox"
              aria-expanded={found.length > 0}
              aria-controls={found.length ? listId : undefined}
              aria-autocomplete="list"
              aria-activedescendant={
                found.length ? `${listId}-${Math.min(active, found.length - 1)}` : undefined
              }
              value={address}
              onChange={(event) => {
                setAddress(event.target.value);
                setPageId(null);
                setTyped(true);
                setActive(0);
              }}
              onKeyDown={keys}
            />
          </span>
        </label>
        {found.length ? (
          <div className="link-edit__found" id={listId} role="listbox" aria-label={t("Pages")}>
            {found.map((item, index) => (
              <button
                type="button"
                key={item.key}
                id={`${listId}-${index}`}
                tabIndex={-1}
                role="option"
                aria-selected={index === active}
                className={`menu__item ${index === active ? "is-active" : ""}`}
                onMouseDown={(event) => event.preventDefault()}
                onPointerMove={() => setActive(index)}
                onClick={() => choose(item.page)}
              >
                <span className="menu__icon">{pageGlyph(item.page, 17)}</span>
                <span className="menu__copy">
                  <span className="menu__label">{item.name}</span>
                  {item.context ? (
                    <span className="menu__description">
                      {t("in {name}", { name: item.context })}
                    </span>
                  ) : null}
                </span>
              </button>
            ))}
          </div>
        ) : null}
        <label className="link-edit__field">
          <span className="link-edit__label">{t("Link title")}</span>
          <span className="link-edit__input">
            <input
              aria-label={t("Link title")}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              onKeyDown={keys}
            />
          </span>
        </label>
        <div className="menu__divider" role="separator" />
        <button
          type="button"
          className="menu__item link-edit__remove"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            done.current = true;
            onRemove();
            onClose();
          }}
        >
          <span className="menu__icon">
            <Trash2 size={16} />
          </span>
          <span className="menu__copy">
            <span className="menu__label">{t("Remove link")}</span>
          </span>
        </button>
      </div>
    </Popover>
  );
}
