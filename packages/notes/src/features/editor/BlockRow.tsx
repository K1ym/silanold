import { Check, ChevronDown, ChevronRight, Copy, GripVertical, Plus } from "lucide-react";
import {
  memo,
  type CSSProperties,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import type { AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import { rectOf } from "../../hooks/useAnchoredPosition.ts";
import { Tooltip } from "../../components/Tooltip.tsx";
import { useNotesT } from "../../i18n/NotesLocale.tsx";
import { inlinePlainText } from "../../core/inline-content.ts";
import type { DescribeMention } from "../../core/inline-content.ts";
import type { Block, InlineContent } from "../../core/types.ts";
import { blockDefinition } from "./block-registry.tsx";
import { CODE_LANGUAGES, codeLanguage } from "../../core/code-languages.ts";
import { InlineEditor } from "./InlineEditor.tsx";
import { FileBlock, type MediaActions, type UploadState } from "./MediaBlocks.tsx";
import { SimpleTable, type TableActions } from "./SimpleTable.tsx";

/** A numbered line's number by depth — 1., a., i. and round again — as
 *  Notion's and Google Docs' lists count. */
export function numberFor(value: number, depth: number): string {
  if (depth % 3 === 1) return `${String.fromCharCode(96 + ((value - 1) % 26) + 1)}.`;
  if (depth % 3 === 2) return `${romanize(value)}.`;
  return `${value}.`;
}

function romanize(value: number): string {
  const table: Array<[number, string]> = [
    [10, "x"],
    [9, "ix"],
    [5, "v"],
    [4, "iv"],
    [1, "i"],
  ];
  let remaining = value;
  let result = "";
  for (const [amount, symbol] of table) {
    while (remaining >= amount) {
      result += symbol;
      remaining -= amount;
    }
  }
  return result || "i";
}

export interface BlockRowProps {
  block: Block;
  depth: number;
  index: number;
  /** A list item holding lines, and whether this reader has folded it. */
  foldable?: boolean | undefined;
  folded?: boolean | undefined;
  /** Blocks whose first line this is: their marks stand before it, and the
   *  "+" before them. */
  lineMarks?: number | undefined;
  /** How many blocks hold this line: with its list depth, how far in from
   *  the page's column its words are, so its "+" and handle stand in the one
   *  column before every line's. */
  frames?: number | undefined;
  readOnly: boolean;
  selected: boolean;
  lonely: boolean;
  dragging: boolean;
  dropEdge: "above" | "below" | "inside" | null;
  /** An upload this session is making for the block, if any. */
  upload?: UploadState | undefined;
  /** The fraction sent of the upload in flight, if it reports any. */
  uploadProgress?: number | undefined;
  slot?: ReactNode;
  /** Drawn under the paragraph: the blocks its links show in this page. */
  after?: ReactNode;
  /** Drawn instead of the paragraph: a line that is nothing but a shown link
   *  to a block is that block, here as much as in the page it was made in. */
  replace?: ReactNode;
  /** The pages that link to this paragraph itself, by name, drawn at its
   *  left (BlockBacklinks `BacklinkNames`). */
  backlinks?: ReactNode;
  /** A line that is nothing but a link, folded: drawn as the row of what it
   *  links — its mark and count at the start of the line — the link's name
   *  after them. */
  linkLine?: LinkLine | undefined;
  actions: BlockActions;
}

/** What a line that is nothing but a link shows of what it links. */
export interface LinkLine {
  /** The page or block linked. */
  target: string;
  label: string;
  mark: ReactNode;
  /** Its links from outside where it lives. */
  count: number;
  /** It cannot be shown here: gone, out of reach, on screen already. */
  still: boolean;
}

/** What a row can ask its editor to do. The editor hands every row the same
 *  object for its whole life, so a row is rendered again only when its own
 *  block (or how it is shown) changes — not on every keystroke elsewhere. */
export interface BlockActions extends MediaActions, TableActions {
  /** The margin's "+": a new line below the row (`above`: before it), the
   *  slash menu open on it. */
  add(block: Block, anchor: AnchorRect, above: boolean): void;
  dragOver(block: Block, event: DragEvent<HTMLDivElement>): void;
  drop(event: DragEvent<HTMLDivElement>): void;
  toggleCheck(block: Block): void;
  /** A list item's chevron: what it holds folded away, or shown again. */
  toggleFold(block: Block): void;
  /** A line that is nothing but a link: show what it links here, by its
   *  mark… */
  toggleLink(block: Block): void;
  /** …or open its menu (right-click). */
  openLinkMenu(block: Block, anchor: AnchorRect): void;
  /** A page's line, by its mark: what links to the page… */
  openBacklinks(pageId: string, anchor: AnchorRect): void;
  /** …and pressing it, to carry the line as it moves (carry.ts). */
  rowPress(block: Block, event: PointerEvent<HTMLButtonElement>): void;
  /** A table's handle pressed (or right-clicked): the table selected, and
   *  its paragraph menu open, as ⌘/ opens it. */
  openBlockMenu(block: Block, anchor: AnchorRect): void;
  /** A page's name pressed: beside the page, in the side peek — or, `full`
   *  (⌘-click), full-page. */
  openLinkedPage(pageId: string, full: boolean): void;
  setLanguage(block: Block, language: string): void;
  copyCode(block: Block): void;
  pickIcon(block: Block, anchor: AnchorRect): void;
  change(
    block: Block,
    content: InlineContent,
    text: string,
    element: HTMLElement,
    composing: boolean,
  ): void;
  describeMention: DescribeMention;
  keyDown(block: Block, event: KeyboardEvent<HTMLElement>): void;
  beforeInput(block: Block, event: InputEvent): void;
  paste(block: Block, event: ClipboardEvent<HTMLElement>): void;
}

function RowMark({
  label,
  mark,
  count,
  still,
  disabled = false,
  readOnly,
  onShow,
  onCount,
  onMenu,
}: {
  label: string;
  mark: ReactNode;
  count: number;
  still: boolean;
  disabled?: boolean | undefined;
  readOnly: boolean;
  onShow(): void;
  onCount(anchor: AnchorRect): void;
  onMenu(anchor: AnchorRect): void;
}) {
  const t = useNotesT();
  return (
    <span className="block__page-mark">
      <Tooltip
        label={t("Show here")}
        hint={readOnly ? t("Right-click for more") : t("Drag to move · right-click for more")}
      >
        <button
          type="button"
          className={`block__page-toggle ${still ? "is-static" : ""}`}
          aria-label={t("Show {name} here", { name: label })}
          aria-expanded={false}
          aria-haspopup="menu"
          disabled={disabled}
          // A press that moves carries the link it marks (pictures.ts).
          onClick={() => {
            if (!still) onShow();
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            onMenu(rectOf(event.currentTarget));
          }}
        >
          <span className="block__page-icon">{mark}</span>
          <ChevronRight className="block__page-twist" size={16} aria-hidden="true" />
        </button>
      </Tooltip>
      {count ? (
        <button
          type="button"
          className="block__page-refs"
          aria-label={
            count === 1
              ? t("1 backlink to {name}", { name: label })
              : t("{count} backlinks to {name}", { count, name: label })
          }
          onClick={(event) => onCount(rectOf(event.currentTarget))}
        >
          {count > 99 ? "99+" : count}
        </button>
      ) : null}
    </span>
  );
}

export const BlockRow = memo(function BlockRow(props: BlockRowProps) {
  const {
    block,
    depth,
    index,
    foldable = false,
    folded = false,
    lineMarks = 0,
    frames = 0,
    readOnly,
    linkLine,
    actions,
  } = props;
  const t = useNotesT();
  const definition = blockDefinition(block.kind);
  const done = block.kind === "todo" && block.checked === true;
  // Emptiness is a fact about the model, never about the DOM: a
  // contenteditable that has been typed into and cleared keeps a stray <br>.
  const empty = !inlinePlainText(block.content);
  // A line waiting for words; a file's empty caption, a divider or a table is not one.
  const blank = empty && definition.editable && block.kind !== "file";

  const editable = (
    <InlineEditor
      block={block}
      readOnly={readOnly}
      describe={actions.describeMention}
      onChange={(content, text, element, composing) =>
        actions.change(block, content, text, element, composing)
      }
      onKeyDown={(event) => actions.keyDown(block, event)}
      onBeforeInput={(event) => actions.beforeInput(block, event)}
      onPaste={(event) => actions.paste(block, event)}
    />
  );

  return (
    <div
      className={[
        "block",
        `block--${block.kind}`,
        props.selected ? "is-selected" : "",
        props.lonely ? "is-lonely" : "",
        props.dragging ? "is-dragging" : "",
        empty ? "is-empty" : "",
        done ? "is-done" : "",
        linkLine ? "is-link-line" : "",
        folded ? "is-folded" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      data-block-id={block.id}
      data-color={block.color}
      data-drop={props.dropEdge ?? undefined}
      style={
        { "--block-depth": depth, "--line-marks": lineMarks, "--frames": frames } as CSSProperties
      }
      onDragOver={(event) => actions.dragOver(block, event)}
      onDrop={actions.drop}
    >
      {props.replace ?? (
        <div className="block__content">
          {readOnly || lineMarks > 0 || !blank ? null : (
            <Tooltip label={t("Click to add below")} hint={t("Alt-click to add above")}>
              <button
                type="button"
                className="block__add"
                contentEditable={false}
                // The keyboard's way in is "/"; a stop on every line would
                // make tabbing through a page a crawl.
                tabIndex={-1}
                aria-label={t("Add below")}
                // The caret stays where it was until the new line takes it.
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => actions.add(block, rectOf(event.currentTarget), event.altKey)}
              >
                <Plus size={16} />
              </button>
            </Tooltip>
          )}
          {/* Linked to from other pages, as a paragraph — not its page: who
            links here, at its left. */}
          {props.backlinks}
          {foldable ? (
            <button
              type="button"
              className="block__fold"
              contentEditable={false}
              tabIndex={-1}
              aria-label={folded ? t("Unfold") : t("Fold")}
              aria-expanded={!folded}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => actions.toggleFold(block)}
            >
              <ChevronDown size={14} />
            </button>
          ) : null}
          {block.kind === "todo" ? (
            <span className="block__marker">
              <button
                type="button"
                className={`checkbox ${block.checked ? "is-checked" : ""}`}
                aria-label={block.checked ? t("Mark as not done") : t("Mark as done")}
                aria-pressed={Boolean(block.checked)}
                disabled={readOnly}
                onClick={() => actions.toggleCheck(block)}
              >
                {block.checked ? <Check size={12} strokeWidth={3} /> : null}
              </button>
            </span>
          ) : null}

          {/* A disc, a ring, a square, and round again by depth, as Notion and
            Google Docs cycle theirs: nesting reads without colour or rules. */}
          {block.kind === "bullet" ? (
            <span
              className="block__marker block__marker--bullet"
              data-level={depth % 3}
              aria-hidden="true"
            />
          ) : null}
          {block.kind === "numbered" ? (
            <span className="block__marker block__marker--numbered" aria-hidden="true">
              {numberFor(index, depth)}
            </span>
          ) : null}
          {block.kind === "callout" ? (
            <button
              type="button"
              className="block__callout-icon"
              aria-label={t("Change callout icon")}
              disabled={readOnly}
              onClick={(event) => actions.pickIcon(block, rectOf(event.currentTarget))}
            >
              {block.icon || "💡"}
            </button>
          ) : null}

          {block.kind === "divider" ? <hr className="block__rule" /> : null}

          {/* A line that is nothing but a link: the mark of what it links, at
            the start of the line, as a sub-page's row has it; its words stay
            words. */}
          {linkLine ? (
            <RowMark
              label={linkLine.label}
              mark={linkLine.mark}
              count={linkLine.count}
              still={linkLine.still || readOnly}
              readOnly={readOnly}
              onShow={() => actions.toggleLink(block)}
              onCount={(anchor) => actions.openBacklinks(linkLine.target, anchor)}
              onMenu={(anchor) => actions.openLinkMenu(block, anchor)}
            />
          ) : null}

          {!readOnly && lineMarks === 0 ? (
            <Tooltip label={t("Drag to move")} hint={t("Click or ⌘/ to open menu")}>
              <button
                type="button"
                className="block__handle"
                contentEditable={false}
                tabIndex={-1}
                aria-label={block.kind === "table" ? t("Table options") : t("Line options")}
                aria-haspopup="menu"
                onPointerDown={(event) => actions.rowPress(block, event)}
                onClick={(event) => actions.openBlockMenu(block, rectOf(event.currentTarget))}
                onContextMenu={(event) => {
                  event.preventDefault();
                  actions.openBlockMenu(block, rectOf(event.currentTarget));
                }}
              >
                <GripVertical size={14} />
              </button>
            </Tooltip>
          ) : null}

          {block.kind === "table" ? (
            <SimpleTable block={block} readOnly={readOnly} actions={actions} />
          ) : block.kind === "file" ? (
            <div className="block__media">
              <FileBlock
                block={block}
                readOnly={readOnly}
                upload={props.upload}
                progress={props.uploadProgress}
                actions={actions}
              />
              {block.file ? editable : null}
            </div>
          ) : block.kind === "code" ? (
            <div className="block__code">
              <div className="block__code-bar" contentEditable={false}>
                <select
                  className="block__code-lang"
                  aria-label={t("Code language")}
                  value={codeLanguage(block.language).id}
                  disabled={readOnly}
                  onChange={(event) => actions.setLanguage(block, event.target.value)}
                >
                  {CODE_LANGUAGES.map((language) => (
                    <option key={language.id} value={language.id}>
                      {t(language.label)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={t("Copy code")}
                  onClick={() => actions.copyCode(block)}
                >
                  <Copy size={14} />
                </button>
              </div>
              {editable}
            </div>
          ) : definition.editable ? (
            editable
          ) : null}

          {props.slot}
        </div>
      )}
      {props.after}
    </div>
  );
});
