/* oxlint-disable react/no-array-index-key -- Repeated preview lines retain their order in the card. */
import { Popover } from "../../components/Popover.tsx";
import { useWorkspaceState } from "../../app/workspace-store.ts";
import { pageName, pagePreview } from "../../core/block-tree.ts";
import { pageAncestry } from "../../core/page-tree.ts";
import type { NotePage } from "../../core/types.ts";
import { pageGlyph } from "./block-registry.tsx";
import type { HoveredLink } from "./LinkHoverCard.tsx";
import { useNotesT } from "../../i18n/NotesLocale.tsx";

/** A page's card, as Notion shows one over a link to a page rested on: its
 *  icon and name, where it lives, and its first lines — pressed, the page
 *  opens, as the link does. A page this window does not hold shows nothing. */
export function PagePreviewCard({
  link,
  pageId,
  onKeep,
  onRelease,
  onClose,
  onOpen,
}: {
  link: HoveredLink;
  pageId: string;
  onKeep(): void;
  onRelease(): void;
  onClose(): void;
  onOpen(pageId: string, full: boolean): void;
}) {
  const t = useNotesT();
  const pages = useWorkspaceState((state) => state.pages);
  const page = pages[pageId];
  if (!page) return null;
  // pageName's own fallback is English; the reader sees theirs.
  const nameOf = (item: NotePage) => {
    const name = pageName(item);
    return name === "Untitled" ? t("Untitled") : name;
  };
  const trail = pageAncestry(pages, pageId)
    .slice(0, -1)
    .map((item) => nameOf(item))
    .join(" / ");
  // A mention or a picture is a mark among the words, not words: a line left
  // with nothing to read is not shown.
  const lines = pagePreview(page, 8)
    .map((line) =>
      line
        .replace(/\u2063/g, "")
        .replace(/^[\s.,;:|·—–-]+/, "")
        .trim(),
    )
    .filter((line) => /[\p{L}\p{N}]/u.test(line))
    .slice(0, 4);
  return (
    <Popover
      open
      anchor={link.anchor}
      placement="bottom-start"
      gap={4}
      role="dialog"
      label={t("Page")}
      group="link"
      keepFocus
      onDismiss={onClose}
    >
      <button
        type="button"
        className="page-card"
        onPointerEnter={onKeep}
        onPointerLeave={onRelease}
        onClick={(event) => {
          onClose();
          onOpen(pageId, event.metaKey || event.ctrlKey);
        }}
      >
        <span className="page-card__head">
          <span className="page-card__icon" aria-hidden="true">
            {pageGlyph(page, 18)}
          </span>
          <span className="page-card__title">{nameOf(page)}</span>
        </span>
        {trail ? <span className="page-card__trail">{trail}</span> : null}
        {lines.length ? (
          <span className="page-card__lines">
            {lines.map((line, index) => (
              <span key={index} className="page-card__line">
                {line}
              </span>
            ))}
          </span>
        ) : null}
      </button>
    </Popover>
  );
}
