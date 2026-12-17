import { ChevronRight, GripVertical } from "lucide-react";
import type { CSSProperties, DragEvent, ReactNode } from "react";
import { Tooltip } from "../../components/Tooltip.tsx";
import { rectOf, type AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import { PageIcon } from "./block-registry.tsx";
import { useNotesT } from "../../i18n/NotesLocale.tsx";

export function PageFrame({
  pageId,
  name,
  title,
  mark,
  headKind = "text",
  depth,
  level = 0,
  shift = 0,
  readOnly,
  locked = false,
  menuOpen,
  dragging,
  references,
  onMenu,
  onDragStart,
  onDragEnd,
  onReferences,
  onToggle,
  folded = false,
  dropEdge = null,
  backlinks,
  children,
}: {
  pageId: string;
  /** What the block is called: its name, or its first line. */
  name: string;
  /** Its name, when it has one of its own: drawn as its first line. */
  title?: ReactNode;
  /** Its icon, when it has one of its own; a page's glyph otherwise. */
  mark?: ReactNode;
  /** What its first line is (a heading, a title…), so the mark sits level
   *  with it. */
  headKind?: string | undefined;
  /** The list depth of the paragraphs it holds: theirs is counted from it. */
  depth: number;
  /** How many blocks hold it: with its depth, how far in from the page's
   *  column it stands, so its handle stands in the column every line's does. */
  level?: number | undefined;
  /** How many list steps in it stands in the block holding it. */
  shift?: number | undefined;
  readOnly: boolean;
  /** Kept read only in this page (a block shown here from another). */
  locked?: boolean | undefined;
  menuOpen: boolean;
  dragging: boolean;
  /** How many links it has from outside the page it is in. */
  references: number;
  onMenu(anchor: AnchorRect): void;
  onDragStart(event: DragEvent<HTMLButtonElement>): void;
  onDragEnd(): void;
  onReferences(anchor: AnchorRect): void;
  /** The mark pressed: fold the page back onto its row, or the group to its
   *  name, or unfold the group — for everyone. */
  onToggle?: ((pageId: string) => void) | undefined;
  /** A group folded to its name: its mark's triangle points at it. */
  folded?: boolean | undefined;
  /** Where blocks being carried would land beside it, marked. */
  dropEdge?: "above" | "below" | "inside" | null | undefined;
  /** A group's backlinks: the pages that link to it, by name, at its left. */
  backlinks?: ReactNode;
  children: ReactNode;
}) {
  const t = useNotesT();
  const hint = [locked ? t("Read only here") : null, readOnly ? null : t("drag to move")]
    .filter(Boolean)
    .join(" · ");
  const menu = (event: { preventDefault(): void; currentTarget: Element }) => {
    event.preventDefault();
    onMenu(rectOf(event.currentTarget));
  };
  return (
    <div
      className={[
        "page-frame",
        folded ? "is-folded" : "",
        menuOpen ? "is-menu-open" : "",
        dragging ? "is-dragging" : "",
        locked ? "is-locked" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      data-frame-of={pageId}
      data-drop={dropEdge ?? undefined}
      data-head-kind={headKind}
      style={
        { "--depth-base": depth, "--frame-level": level, "--frame-shift": shift } as CSSProperties
      }
    >
      <Tooltip
        label={readOnly ? t("Open menu") : t("Drag to move")}
        {...(readOnly ? {} : { hint: t("Click to open menu") })}
      >
        <button
          type="button"
          className="page-frame__handle"
          contentEditable={false}
          tabIndex={-1}
          aria-label={t("Options for {name}", { name })}
          aria-haspopup="menu"
          draggable={!readOnly}
          onDragStart={readOnly ? undefined : onDragStart}
          onDragEnd={readOnly ? undefined : onDragEnd}
          onClick={menu}
          onContextMenu={menu}
        >
          <GripVertical size={14} />
        </button>
      </Tooltip>
      {/* Opening it as a page of its own is its name's to do. */}
      <Tooltip
        label={folded ? t("Unfold") : t("Fold")}
        {...(hint ? { hint: hint.charAt(0).toUpperCase() + hint.slice(1) } : {})}
      >
        <button
          type="button"
          className="page-frame__mark"
          contentEditable={false}
          aria-label={folded ? t("Unfold {name}", { name }) : t("Fold {name}", { name })}
          aria-expanded={!folded}
          aria-haspopup="menu"
          draggable={!readOnly}
          onDragStart={readOnly ? undefined : onDragStart}
          onDragEnd={readOnly ? undefined : onDragEnd}
          onClick={() => onToggle?.(pageId)}
          onContextMenu={menu}
        >
          <span className="page-frame__mark-icon" aria-hidden="true">
            {mark ?? <PageIcon size={16} />}
          </span>
          <ChevronRight className="page-frame__mark-twist" size={16} aria-hidden="true" />
        </button>
      </Tooltip>
      {references ? (
        <button
          type="button"
          className="page-frame__refs"
          contentEditable={false}
          aria-label={
            references === 1
              ? t("1 backlink to this block")
              : t("{count} backlinks to this block", { count: references })
          }
          onClick={(event) => onReferences(rectOf(event.currentTarget))}
        >
          {references > 99 ? "99+" : references}
        </button>
      ) : null}
      {backlinks}
      {title ? (
        <div className="page-frame__title" contentEditable={false}>
          {title}
        </div>
      ) : null}
      {children}
    </div>
  );
}
