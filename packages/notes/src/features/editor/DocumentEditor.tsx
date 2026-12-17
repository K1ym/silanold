/* oxlint-disable react/exhaustive-effect-dependencies, react/immutability, react/memo-dependencies, react/no-unstable-nested-components, react/preserve-manual-memoization, react/refs, react/set-state-in-effect -- The imperative editor coordinates native selection, composition, and drag state through refs and stable row handlers. */
// @effect-diagnostics globalDate:off -- Browser editor events use native dates and timers.
import { ArrowUpRight, ImageIcon, Images, RefreshCw, Smile, X } from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type ComponentProps,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Popover } from "../../components/Popover.tsx";
import { pointRect, rectOf, type AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import { useWorkspace } from "../../app/workspace-context.tsx";
import { useUi } from "../../app/ui-context.tsx";
import { useNotesT } from "../../i18n/NotesLocale.tsx";
import { createId } from "../../core/ids.ts";
import { pageTitleContent, titleFields } from "../../core/title.ts";
import {
  blockOrderBetween,
  blocksInOrder,
  createBlock,
  descendantsOf,
  lineLink,
  pageLine,
  withLineLink,
  orderedBlocks,
  pageFirstLine,
  isFrame,
  isGallery,
  groupLabel,
  pageName,
} from "../../core/block-tree.ts";
import { normalizeStoredFile } from "../../core/files.ts";
import {
  applyTableWrites,
  normalizeSimpleTable,
  TABLE_BYTE_BUDGET,
  tableBytes,
  tableFromCells,
  type TableWrite,
} from "../../core/simple-table.ts";
import type { FoundLine, WorkspaceMutation } from "../../platform/workspace-document.ts";
import { trashWrites } from "../../app/page-rows.ts";
import { readGrid } from "./table-clipboard.ts";
import {
  databaseFromList,
  databaseFromTable,
  isList,
  listRefusal,
  type ConversionIds,
} from "../database/convert.ts";
import { markFresh } from "../database/fresh.ts";
import {
  inlineFromText,
  inlinePlainText,
  inlineReadableText,
  applyMarkToRange,
  hostOf,
  mentionAt,
  mountedLink,
  replaceRange,
  insertToken,
  tokenSpan,
  sliceInlineContent,
  soleLink,
  updateMentionAt,
  mentionFromAttributes,
  type ShownLink,
  type ToggleableMark,
} from "../../core/inline-content.ts";
import type {
  Block,
  BlockKind,
  BlockMutation,
  BlockTree,
  Embed,
  InlineContent,
  NotePage,
  StoredFile,
} from "../../core/types.ts";
import { imeComposing } from "../../core/keyboard.ts";
import {
  CardOffer,
  LinkHoverCard,
  useLinkHover,
  type CardOfferState,
  type HoveredLink,
} from "./LinkHoverCard.tsx";
import { LinkEditor, type LinkEditState } from "./LinkEditor.tsx";
import { readLinkCard } from "./embed-details.ts";
import { readBlocks, textToBlocks, writeBlocks, type CopiedBlocks } from "./block-clipboard.ts";
import { editableHtml } from "./block-html.ts";
import {
  blockDefinition,
  DatabaseIcon,
  GroupIcon,
  PageIcon,
  pageGlyph,
} from "./block-registry.tsx";
import {
  copyPicture,
  downloadFile,
  isImageType,
  notShown,
  refuseFiles,
  showFile,
  stageFile,
  type StagedFile,
} from "./file-store.ts";
import { CoverImage, settleCover, useHomedCovers } from "./CoverImage.tsx";
import { ImageViewer, type UploadState } from "./MediaBlocks.tsx";
import {
  cardShape,
  GalleryCard,
  GalleryGrid,
  galleryMedia,
  GroupCard,
  isVideoType,
  type GalleryActions,
} from "./GalleryBlock.tsx";
import { Modal } from "../../components/Modal.tsx";
import { codeLanguage } from "../../core/code-languages.ts";
import { BlockMenu, type BlockMenuFooter } from "./BlockMenu.tsx";
import { BlockRow, type BlockActions, type LinkLine } from "./BlockRow.tsx";
import {
  appendFragment,
  applyEditorTransaction,
  colorBlocks,
  convertBlock,
  convertBlocks,
  deleteAcrossBlocks,
  deleteBlocks,
  documentOrder,
  embedLink,
  embedToLink,
  extractFragment,
  insertBlockAfter,
  insertFirstChild,
  insertBlockBefore,
  lineIsOnlyLink,
  moveBlocks,
  groupFromBlocks,
  groupToPage,
  pageSpan,
  reidentify,
  selectionFragment,
  topLevelBlocks,
  ungroup,
  setGroupLayout,
  moveIntoGallery,
  updateBlockContent,
  updateBlockFields,
  withoutEmptyPages,
  type EditorTransaction,
} from "./editor-commands.ts";
import { cardFromUrl, cardLabel, cardSource, embedFromUrl } from "../../core/embeds.ts";
import { CardMenu, CardTokens } from "./cards.tsx";
import { FormatToolbar, type FormatState } from "./FormatToolbar.tsx";
import { MARKS } from "./marks.ts";
import { TitleField } from "./TitleField.tsx";
import { layout, type Item, type Rendered } from "./layout.ts";
import { PageFrame } from "./PageFrame.tsx";
import { PageMenu, PageNameEditor } from "./PageMenu.tsx";
import { HISTORY_REPLAY_EVENT, SELECT_BLOCK_EVENT } from "./history-cursor.ts";
import { MoveToMenu } from "./MoveToMenu.tsx";
import type { TypingResume } from "./inline-markdown.ts";
import { MentionMenu, type NarrowedMentionLabels } from "./MentionMenu.tsx";
import { PageContents, type ContentsEntry } from "./PageContents.tsx";
import { useReadingFolds } from "./folds.ts";
import { LAND_EVENT, requestLanding, takeLanding } from "./landing.ts";
import {
  backlinksTo,
  homeOf,
  linkedPageId,
  linkedPages,
  mentionDescriber,
  mentionItems,
  outsideLinks,
  blockLinksTo,
  pagesOfLinkedParagraphs,
  referenceIndex,
  type BlockReference,
} from "./mentions.ts";
import { repaintMentions } from "./mention-paint.ts";
import { BacklinkNames, BlockBacklinks } from "./BlockBacklinks.tsx";
import { composeTree, duplicateSelection, routeTransaction, storedFragment } from "./composite.ts";
import { coverId, pageCover, pageFont, randomCoverId, randomEmoji } from "./page-decoration.ts";

import {
  caretOnLastLine,
  caretPointFromViewport,
  caretPointNear,
  rowNear,
  editableWithin,
  nodeOffsets,
  focusAtEnd,
  focusRange,
  placeCaretNear,
  rowsWithin,
  selectBetweenPoints,
  cutsAcross,
  selectedBlockRanges,
  selectionOffsets,
  selectRanges,
  type BlockTextRange,
  type DomCaretPoint,
  type PendingTextSelection,
} from "./selection.ts";
import { slashCommands } from "./slash-commands.ts";
import {
  planRewrite,
  rewriteStillApplied,
  type NotesAiCommand,
  type RewriteTarget,
} from "./ai-writeback.ts";
import { SlashMenu } from "./SlashMenu.tsx";
import { InlineDatabase } from "../database/InlineDatabase.tsx";
import { linkedParagraphId, useCopyPageLink } from "../../hooks/useCopyPageLink.ts";
import { usePages, useWorkspaceStore } from "../../app/workspace-store.ts";
import { useMedia, type Landing } from "./useMedia.ts";
import { useFormatToolbar } from "./useFormatToolbar.ts";
import { useCodeEdges } from "./useCodeEdges.ts";
import { useMarquee } from "./useMarquee.ts";
import { usePictures } from "./pictures.ts";
import { carry } from "./carry.ts";
import { PictureMenu } from "./PictureMenu.tsx";
import {
  galleryLandingAt,
  hideMarker,
  landingAt,
  sameSpot,
  showMarker,
  type Spot,
} from "./drop-spot.ts";
import {
  VIEW_ONLY,
  type DropState,
  type Editor,
  type EmbedOptions,
  type MentionState,
  type MountHandle,
  type PendingFocus,
  type ShownRef,
  type SlashState,
} from "./editor-state.ts";
import { blockKeys } from "./useBlockKeys.tsx";
import { useSelectedBlockKeys } from "./useSelectedBlockKeys.tsx";
import { blockTyping } from "./useBlockTyping.tsx";
import { spaceOfPage } from "../../core/page-tree.ts";
import { followHref } from "./RichField.tsx";
import { RemoteCarets } from "./RemoteCarets.tsx";
import { personName } from "../../components/ProfileAvatar.tsx";
import { QueryMark } from "./QueryMark.tsx";
import { PagePreviewCard } from "./PagePreviewCard.tsx";

/** How long `[[` waits for typing to pause before asking Terminus for
 *  paragraphs, and how many it asks for. */
const LINE_SEARCH_WAIT_MS = 150;
const LINES_FOUND = 50;
/** How many of the pages those lines are in are read, to offer the blocks
 *  in them. */
const FOUND_PAGES_READ = 8;

/** Each heading's level in the page's contents. */
const HEADING_LEVELS: Partial<Record<string, 1 | 2 | 3>> = {
  heading1: 1,
  heading2: 2,
  heading3: 3,
};

/* The icon and cover pickers are loaded the first time one opens. */
const IconPicker = lazy(() =>
  import("./IconPicker.tsx").then((module) => ({ default: module.IconPicker })),
);

/** Where the one link of a line that is nothing but a link sits among its
 *  characters. */
function soleLinkOffset(content: InlineContent): number {
  const at = content.findIndex((run) => run.mention);
  return content.slice(0, Math.max(0, at)).reduce((sum, run) => sum + run.text.length, 0);
}

type PageMenuOpen =
  | { from: "block"; id: string; anchor: AnchorRect }
  | { from: "group"; id: string; anchor: AnchorRect }
  | { from: "frame"; anchor: AnchorRect }
  | { from: "link"; blockId: string; anchor: AnchorRect }
  | { from: "database"; key: string; pageId: string; anchor: AnchorRect; mount: MountHandle };

/** The picker open: a page's icon (this page's, or one shown here), a
 *  group's, this page's cover, or a callout's emoji. */
type PickerOpen =
  | { kind: "icon"; pageId: string; anchor: AnchorRect }
  | { kind: "group"; blockId: string; anchor: AnchorRect }
  | { kind: "cover"; anchor: AnchorRect }
  | { kind: "callout"; blockId: string; anchor: AnchorRect };

type PageMenuProps = ComponentProps<typeof PageMenu>;

/** What a row does, by name: each forwarded to the editor's handlers as
 *  they were drawn last (all but those with an answer of their own). */
const ROW_ACTIONS: Record<
  Exclude<keyof BlockActions, "describeMention" | "showFile" | "writeTable">,
  true
> = {
  add: true,
  dragOver: true,
  drop: true,
  toggleCheck: true,
  toggleFold: true,
  openBacklinks: true,
  toggleLink: true,
  openLinkMenu: true,
  rowPress: true,
  openBlockMenu: true,
  openLinkedPage: true,
  setLanguage: true,
  copyCode: true,
  change: true,
  keyDown: true,
  beforeInput: true,
  paste: true,
  pickIcon: true,
  pickFile: true,
  downloadFile: true,
  retryUpload: true,
  leaveTable: true,
  selectTable: true,
};

/** Where files go at a gallery's end: after its last card — or into the
 *  empty line a new gallery holds. */
function galleryEnd(tree: BlockTree, galleryId: string | null): Landing | null {
  const last = orderedBlocks(tree, galleryId).at(-1);
  if (!last) return null;
  const empty = last.kind === "text" && !inlinePlainText(last.content);
  return { kind: "line", blockId: last.id, edge: empty ? "fill" : "after" };
}

function dropEdge(
  target: Block,
  bounds: DOMRect,
  x: number,
  y: number,
): "above" | "below" | "inside" {
  const past = y > bounds.top + bounds.height / 2;
  const nested =
    past &&
    blockDefinition(target.kind).canHaveChildren &&
    !isFrame(target.kind) &&
    x > bounds.left + 48;
  return nested ? "inside" : past ? "below" : "above";
}

/** A function for each of `names` calling `latest`'s of that name: the same
 *  functions however often `latest` is drawn again, so a row is drawn again
 *  only when it changes. */
function forwarded<T>(latest: RefObject<T | null>, names: Partial<Record<keyof T, true>>): T {
  return Object.fromEntries(
    Object.keys(names).map((name) => [
      name,
      (...args: unknown[]) =>
        (latest.current?.[name as keyof T] as ((...given: unknown[]) => unknown) | undefined)?.(
          ...args,
        ),
    ]),
  ) as T;
}

export type { FormatState } from "./FormatToolbar.tsx";

/** What writing a confirmed rewrite came to. `applied` carries the one-press
 *  way back; the others wrote nothing. */
export type DocumentRewriteResult =
  | { readonly status: "applied"; readonly undo: () => "undone" | "changed" }
  | { readonly status: "changed" | "missing" | "empty" | "duplicate" };

export interface DocumentSelectionToolbarActions {
  applyMark(mark: ToggleableMark | "link" | "color", value: boolean | string | undefined): void;
  openLink(): void;
  turnInto(kind: BlockKind): void;
  replaceSelection(replacementText: string): void;
  /** Writes a rewrite over what the toolbar stands on — the selection, or the
   *  line an AI slash command came from — only while it still reads as
   *  `expected`, and once per `key`. The toolbar stays up to offer Undo. */
  applyRewrite(input: {
    readonly key: string;
    readonly text: string;
    readonly expected: string;
  }): DocumentRewriteResult;
  restoreSelection(): void;
  close(): void;
}

export interface DocumentWikiLinkCandidate {
  readonly page: NotePage;
  readonly name: string;
  readonly meta?: string | undefined;
}

export interface DocumentWikiLinkOptions {
  readonly narrowed?: boolean | undefined;
  readonly resolveCandidates?:
    | ((query: string) => readonly DocumentWikiLinkCandidate[])
    | undefined;
  readonly createLinkedPage?: ((title: string) => string | null) | undefined;
  readonly onOpenLinkedPage?:
    | ((pageId: string, options: { readonly split: boolean }) => void)
    | undefined;
  readonly onClickMissingLink?:
    | ((info: {
        readonly pageId: string;
        readonly label: string;
        readonly state: "trashed" | "missing";
      }) => void)
    | undefined;
  readonly labels?:
    | (NarrowedMentionLabels & {
        readonly missingFallbackLabel?: string | undefined;
      })
    | undefined;
}

export function DocumentEditor({
  page,
  readOnly = false,
  historical = false,
  properties,
  footer,
  embed,
  contents = false,
  onUseSelection,
  useSelectionLabel,
  renderSelectionToolbar,
  wikiLinks,
}: {
  page: NotePage;
  readOnly?: boolean | undefined;
  historical?: boolean | undefined;
  /** Drawn between the title and the first block — where Notion lists a
   *  database page's properties, so its name, its status and its body read as
   *  one page rather than a form above a document. */
  properties?: ReactNode;
  /** Drawn directly below the blocks inside the reading column, sharing the same x=0 left axis. */
  footer?: ReactNode;
  /** Set when the editor is a page shown in place in another page by a link:
   *  the page being read, and the pages already shown around this one — never
   *  shown again inside it. */
  embed?: EmbedOptions | undefined;
  /** The page's contents at its right edge, as Notion's: for the page open
   *  in the window, or published. */
  contents?: boolean | undefined;
  onUseSelection?: ((pageId: string, blockIds: readonly string[]) => void) | undefined;
  useSelectionLabel?: string | undefined;
  renderSelectionToolbar?:
    | ((state: FormatState, actions: DocumentSelectionToolbarActions) => ReactNode)
    | undefined;
  wikiLinks?: DocumentWikiLinkOptions | undefined;
}) {
  const {
    annotateHistory,
    applyBlockMutations,
    archivePage,
    checkpointHistory,
    checkpointPage,
    commitWrites,
    createPage,
    document: workspace,
    duplicatePage,
    platform,
    preferences,
    setPreference,
    movePage,
    selectPage,
    updatePage,
    canEdit,
    canMovePage,
    canTrashPage,
    spaces,
    rosters,
  } = useWorkspace();
  const { toast, openPeek } = useUi();
  const t = useNotesT();
  /** A page's name as shown: pageName's English fallback in the reader's language. */
  const nameShown = (...args: Parameters<typeof pageName>) => {
    const name = pageName(...args);
    return name === "Untitled" ? t("Untitled") : name;
  };
  /* Mentions read the workspace as it is at the moment they are drawn: a
     title changed anywhere is redrawn in every mention of that page. What
     happens on a press reads it as it is then (`store.getState()`). */
  const store = useWorkspaceStore();
  const pages = usePages();
  /* A page this one links to that the workspace does not hold — a row — is
     read while this page is open, so its mention says its name. */
  const unread = useMemo(
    () =>
      linkedPages(page.block_tree)
        .filter((id) => !pages[id])
        .sort()
        .join(","),
    [page.block_tree, pages],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hold the referenced pages open while the view needs their content.
  useEffect(() => {
    if (!workspace || !unread) return undefined;
    const readings = unread.split(",").map((id) => workspace.openPage(id));
    return () => readings.forEach((reading) => reading.release());
  }, [unread, workspace]);
  /* A page this one links to a paragraph of has its paragraphs read while
     this page is open, so the link reads as that paragraph's words as they
     are now. */
  const paragraphsOf = useMemo(
    () =>
      pagesOfLinkedParagraphs(page.block_tree)
        .filter((id) => pages[id]?.body_unread)
        .sort()
        .join(","),
    [page.block_tree, pages],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hold the referenced pages open while the view needs their content.
  useEffect(() => {
    if (!workspace || !paragraphsOf) return undefined;
    const readings = paragraphsOf.split(",").map((id) => workspace.openBody(id));
    return () => readings.forEach((reading) => reading.release());
  }, [paragraphsOf, workspace]);
  /* Its paragraphs, and those of every page shown in place in it, are read
     while it is open — nothing is drawn to write in before they are — and
     so are the paragraphs that link to it, its backlinks. */
  const shownInPlace = useMemo(() => {
    const ids = new Set<string>([page.id]);
    for (const holder of [
      page,
      ...Object.values(pages).filter((other) => other.parent_id === page.id),
    ]) {
      for (const block of Object.values(holder.block_tree.by_id)) {
        const link = lineLink(block);
        if (link?.expanded && !link.locked && pages[link.page_id]?.parent_id === holder.id)
          ids.add(link.page_id);
      }
    }
    return [...ids].sort().join(",");
  }, [page, pages]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hold the referenced pages open while the view needs their content.
  useEffect(() => {
    if (!workspace || historical) return undefined;
    // Each with its history: a page drawn here may be dissolved into it.
    const shown = shownInPlace.split(",");
    const readings = [
      ...shown.map((id) => workspace.openBody(id)),
      ...shown.map((id) => workspace.openHistory(id)),
      workspace.openLinksTo(page.id),
    ];
    return () => readings.forEach((reading) => reading.release());
  }, [historical, page.id, shownInPlace, workspace]);
  const showInPlace = useCallback(
    (_row: Block, target: NotePage) => readOnly || canEdit(target.id),
    [canEdit, readOnly],
  );
  const composite = useMemo(
    () => composeTree(pages, page, showInPlace),
    [page, pages, showInPlace],
  );
  const tree = composite.tree;
  /** The tree as it is now, for what finishes after this render. */
  const treeNow = useRef(tree);
  treeNow.current = tree;
  /** The page holding a line drawn here: the block it is written in, or this
   *  page. */
  const ownerOf = useCallback(
    (blockId: string): string => composite.owner.get(blockId) ?? page.id,
    [composite, page.id],
  );

  /* Blocks selected as blocks, Notion's blue selection: every block, in
     reading order, from the one it started on to the one it reached. */
  const [blockSelection, setBlockSelection] = useState<{ anchor: string; focus: string } | null>(
    null,
  );
  const [slash, setSlash] = useState<SlashState | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [mention, setMention] = useState<MentionState | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [backlinksOpen, setBacklinksOpen] = useState(false);
  /* Uploads this session is making, by block — for the veil over a picture
     on its way, and a way to try again when one fails. */
  const [blockMenu, setBlockMenu] = useState<{ ids: string[]; anchor: AnchorRect } | null>(null);
  /* The page menu, open from a page's mark wherever it is drawn here, and
     the box that names a page — a block being a page, it names the page
     (`id`), as a sub-page's row does. */
  const [pageMenu, setPageMenu] = useState<PageMenuOpen | null>(null);
  /** The page, or the group (`group`), being named. */
  const [naming, setNaming] = useState<{
    id: string;
    anchor: AnchorRect;
    group?: boolean | undefined;
  } | null>(null);
  const [backlinksFor, setBacklinksFor] = useState<{ id: string; anchor: AnchorRect } | null>(null);
  // A YouTube or X link just pasted onto a line of its own, its card offered.
  const [cardOffer, setCardOffer] = useState<CardOfferState | null>(null);
  const [moveTo, setMoveTo] = useState<{ ids: string[]; anchor: AnchorRect } | null>(null);
  const [format, setFormat] = useState<FormatState | null>(null);
  const [dragIds, setDragIds] = useState<string[] | null>(null);
  const [drop, setDrop] = useState<DropState | null>(null);
  const [picker, setPicker] = useState<PickerOpen | null>(null);
  /* A gallery's pictures and videos looked through in the viewer, from the
     one pressed; and a block inside a gallery, opened as a gallery of its
     own beside the page. */
  const [browsing, setBrowsing] = useState<{ files: StoredFile[]; index: number } | null>(null);
  const [peekGroup, setPeekGroup] = useState<string | null>(null);

  const pendingFocus = useRef<PendingFocus | null>(null);
  /* A slash the writer has waved away — with Escape, or by typing on past a
     query nothing answers to — stays away until they type another. */
  const slashDismissed = useRef<{ blockId: string; from: number } | null>(null);
  const mentionDismissed = useRef<{ blockId: string; from: number } | null>(null);
  /** Set when inline Markdown collapses: what is typed next, right there,
   *  carries on without the new mark (see `resumeTyping`). */
  const resume = useRef<(TypingResume & { blockId: string }) | null>(null);
  const pendingTextSelection = useRef<PendingTextSelection | null>(null);
  const blocksRef = useRef<HTMLDivElement | null>(null);
  /* The blocks as an element, for what attaches to them — cards drawn,
     pictures painted and sized, others' carets: they are drawn only once
     the page's paragraphs are read, after the editor itself is. */
  const [blocksElement, setBlocksElement] = useState<HTMLDivElement | null>(null);
  const holdBlocks = useCallback((element: HTMLDivElement | null) => {
    blocksRef.current = element;
    setBlocksElement(element);
  }, []);
  /* A drag from a press in the page: across words from `start`, until it
     reaches a line with none, and from then on across whole lines, from
     `from` to the line it last reached (`blocks`). */
  const pointerSelection = useRef<{
    start: DomCaretPoint | null;
    from: string;
    crossed: boolean;
    blocks: string | null;
    /** The line last reached, and whether a line with no words is between it and the first. */
    reach?: { over: string; wordless: boolean } | undefined;
    /** The press is the editor's, not the browser's (`ownPress`). */
    owned?: boolean | undefined;
  } | null>(null);
  /* True from a press in the text until its release. The format toolbar waits
     for the release, as Notion's does — shown mid-drag it jumps about under the
     pointer and covers the very lines being selected. */
  const pointerDown = useRef(false);
  const titleRef = useRef<HTMLElement | null>(null);
  const articleRef = useRef<HTMLElement | null>(null);
  const caretX = useRef(0);

  const { folded: foldedLines, fold, unfold } = useReadingFolds(page.id);
  // A page that is a gallery — a gallery turned into a page stays one —
  // draws its own paragraphs as cards.
  const pageGallery = page.kind === "document" && page.layout === "gallery";
  const { rows, items } = useMemo(
    () => layout(tree, { folded: foldedLines, gallery: pageGallery }),
    [foldedLines, pageGallery, tree],
  );
  /** What a gallery's grid, by its id, holds its cards under: the gallery
   *  block — or the page's top, for the page that is one. Undefined for
   *  anything else. */
  const galleryParent = useCallback(
    (id: string): string | null | undefined =>
      id === page.id
        ? pageGallery
          ? null
          : undefined
        : isGallery(tree.by_id[id])
          ? id
          : undefined,
    [page.id, pageGallery, tree],
  );
  const selectedIds = useMemo(() => {
    if (!blockSelection) return [] as string[];
    const from = rows.findIndex((row) => row.block.id === blockSelection.anchor);
    const to = rows.findIndex((row) => row.block.id === blockSelection.focus);
    if (from < 0 || to < 0) return [] as string[];
    return rows.slice(Math.min(from, to), Math.max(from, to) + 1).map((row) => row.block.id);
  }, [blockSelection, rows]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const useSelection =
    onUseSelection && useSelectionLabel ? (
      <button
        type="button"
        className="icon-btn notes-use-selection"
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => {
          const ids = selectedIds.length
            ? selectedIds
            : [
                ...(blocksRef.current?.querySelectorAll<HTMLElement>(
                  "[data-block-id]:focus-within",
                ) ?? []),
              ]
                .map((row) => row.dataset.blockId!)
                .slice(-1);
          onUseSelection(
            page.id,
            ids.filter((id) => ownerOf(id) === page.id),
          );
        }}
      >
        {useSelectionLabel}
      </button>
    ) : null;

  /* Everything a drag carries: the dragged blocks and all that is inside them. */
  const dragging = useMemo(
    () =>
      new Set(
        (dragIds ?? []).flatMap((id) => [id, ...descendantsOf(tree, id).map((block) => block.id)]),
      ),
    [dragIds, tree],
  );
  /* AI slash commands are offered where the host can run them: its toolbar
     over selected words is the one that takes the request and its result. */
  const aiCommands = Boolean(renderSelectionToolbar) && !readOnly && !historical;
  const slashCommandsFor = useCallback(
    (query: string) => slashCommands(query, { t, ai: aiCommands }),
    [aiCommands, t],
  );
  const commands = useMemo(
    () => (slash ? slashCommandsFor(slash.query) : []),
    [slash, slashCommandsFor],
  );
  /* Rewrites already written, by key: a second press of Replace, or a
     re-render handing the same result back, never writes it twice. */
  const appliedRewrites = useRef(new Set<string>());

  const pagesRef = useRef(pages);
  /* The page being read: the one this editor shows, or — shown in place —
     the page around it. */
  const here = embed?.topPageId ?? page.id;
  /* Pages on screen already, whole: the page being read, pages shown in it,
     this one and the blocks drawn in it. What is in them is never shown a
     second time inside this editor. */
  const shownKey = [...(embed?.shownPages ?? []), ...composite.sources.keys()].join(" ");
  const shownPages = useMemo(() => shownKey.split(" ").filter(Boolean), [shownKey]);
  const missingMentionLabel = wikiLinks?.labels?.missingFallbackLabel;
  const describeMention = useMemo(
    () =>
      mentionDescriber(
        () => pagesRef.current,
        undefined,
        shownPages,
        missingMentionLabel ? { missingLabel: missingMentionLabel } : undefined,
      ),
    [missingMentionLabel, shownPages],
  );
  /* The headings the page's contents list: those drawn here, in reading
     order, by their words as they read. */
  const headings = useMemo<ContentsEntry[]>(
    () =>
      contents
        ? rows.flatMap(({ block }) => {
            const level = HEADING_LEVELS[block.kind];
            const text = level
              ? inlineReadableText(block.content, describeMention).replace(/\s+/g, " ").trim()
              : "";
            return level && text ? [{ id: block.id, level, text }] : [];
          })
        : [],
    [contents, describeMention, rows],
  );
  const narrowedWikiLinks = Boolean(wikiLinks?.narrowed);
  const lineQuery = !narrowedWikiLinks && mention?.trigger === "[[" ? mention.query.trim() : "";
  const searchWords = lineQuery.split(/\s+/);
  const lineSearch = searchWords.length > 1 ? searchWords.slice(0, -1).join(" ") : lineQuery;
  const [foundLines, setFoundLines] = useState<FoundLine[]>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Schedule and cancel browser work with the current view.
  useEffect(() => {
    if (!workspace || !lineSearch) return undefined;
    let current = true;
    const timer = window.setTimeout(() => {
      void workspace.searchLines(lineSearch, LINES_FOUND).then(
        (lines) => {
          if (current) setFoundLines(lines);
        },
        () => undefined,
      );
    }, LINE_SEARCH_WAIT_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [lineSearch, workspace]);
  // A menu closed lets go of what was found for it.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the browser interaction in sync with the active editor view.
  useEffect(() => {
    if (!lineQuery) setFoundLines([]);
  }, [lineQuery]);
  /* The pages Terminus found lines in have their lines read while the menu
     is open, so the blocks in them — an unnamed one by its first line — are
     offered as they are. */
  const foundPages = useMemo(
    () =>
      [...new Set(foundLines.map((line) => line.pageId))]
        .filter((id) => id !== page.id)
        .slice(0, FOUND_PAGES_READ)
        .sort()
        .join(","),
    [foundLines, page.id],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hold the referenced pages open while the view needs their content.
  useEffect(() => {
    if (!workspace || !foundPages) return undefined;
    const readings = foundPages.split(",").map((id) => workspace.openBody(id));
    return () => readings.forEach((reading) => reading.release());
  }, [foundPages, workspace]);
  const mentionOptions = useMemo(() => {
    if (!mention) return [];
    if (narrowedWikiLinks && mention.trigger === "[[") {
      const candidates = wikiLinks?.resolveCandidates
        ? wikiLinks.resolveCandidates(mention.query).map((entry) => ({
            key: `page:${entry.page.id}`,
            kind: "page" as const,
            page: entry.page,
            name: entry.name,
            context: "",
            meta: entry.meta,
          }))
        : mentionItems(mention.query, "[[", pages, page.id).filter((item) => item.kind === "page");
      const trimmed = mention.query.trim();
      const hasExactMatch =
        trimmed.length > 0 &&
        candidates.some((item) => item.name.trim().toLowerCase() === trimmed.toLowerCase());
      return trimmed.length > 0 && !hasExactMatch
        ? [...candidates, { key: "new", kind: "new" as const, title: trimmed }]
        : candidates;
    }
    return mentionItems(mention.query, mention.trigger, pages, page.id, undefined, foundLines);
  }, [foundLines, mention, narrowedWikiLinks, page.id, pages, wikiLinks]);
  const backlinks = useMemo(() => backlinksTo(pages, page), [page, pages]);
  /* Every link to every page and block, across the workspace. */
  const references = useMemo(() => referenceIndex(pages), [pages]);
  const lonely = rows.length === 1 && rows[0]!.block.kind === "text";

  /* The one place the editor writes to the DOM under a live caret: after a
     transaction that changed the focused block's own content. */
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useLayoutEffect(() => {
    const textSelection = pendingTextSelection.current;
    if (textSelection) {
      pendingTextSelection.current = null;
      for (const blockId of textSelection.forceIds) {
        const element = editableWithin(blocksRef.current, blockId);
        const block = tree.by_id[blockId];
        if (element && block) element.innerHTML = editableHtml(block, describeMention);
      }
      selectRanges(blocksRef.current, textSelection.ranges);
      return;
    }
    const focus = pendingFocus.current;
    if (!focus) return;
    pendingFocus.current = null;
    const element = editableWithin(blocksRef.current, focus.id);
    if (!element) return;
    const forced = tree.by_id[focus.id];
    if (focus.force && forced) element.innerHTML = editableHtml(forced, describeMention);
    focusRange(element, focus.start, focus.end ?? focus.start);
  }, [describeMention, tree]);

  /* A page renamed, a page trashed, a new day: every mention on screen is
     brought up to date by attribute, never by rewriting the text it sits in. */
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useLayoutEffect(() => {
    pagesRef.current = pages;
    if (blocksRef.current) repaintMentions(blocksRef.current, describeMention);
  }, [describeMention, pages]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the browser interaction in sync with the active editor view.
  useEffect(() => {
    setBlockSelection(null);
    setSlash(null);
    setMention(null);
    setBacklinksOpen(false);
    setFormat(null);
  }, [page.id]);

  /* A collapse holds only what is typed on from where it left the caret. A
     press anywhere lets go (and an arrow key, below), so coming back to the
     end of the word later carries its mark on, as it does everywhere else. */
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to native editor events for the lifetime of the view.
  useEffect(() => {
    const letGo = () => {
      resume.current = null;
    };
    document.addEventListener("pointerdown", letGo, true);
    return () => document.removeEventListener("pointerdown", letGo, true);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restore browser focus after applying the editor transaction.
  useEffect(() => {
    if (readOnly || embed || page.title) return;
    if (typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches) return;
    if (titleRef.current?.closest('[data-silan-paper-mode="panel"]')) return;
    const blocks = Object.values(page.block_tree.by_id);
    if (blocks.length > 1 || blocks.some((block) => inlinePlainText(block.content))) return;
    titleRef.current?.focus();
    // Only when the page identity or the dialog above it changes — never on
    // every keystroke.
  }, [page.id, readOnly]);

  const write = useCallback(
    (
      change: EditorTransaction,
      options: {
        cut?: readonly string[] | undefined;
        record?: boolean | undefined;
        /** Writes that go with the change, in the same step — pages it makes. */
        extra?: readonly WorkspaceMutation[] | undefined;
      } = {},
    ): EditorTransaction | null => {
      if (!platform) return null;
      const live = workspace?.state.pages ?? pages;
      const current = composeTree(live, live[page.id] ?? page, showInPlace);
      const transaction = withoutEmptyPages(current.tree, change, () => createId("block"));
      commitWrites(
        [
          ...(options.extra ?? []),
          ...routeTransaction(current, live, transaction, {
            author: platform.bootstrap.user.displayName,
            now: new Date().toISOString(),
            newId: () => createId("block"),
            cut: options.cut,
          }),
        ],
        options.record ?? true,
      );
      return transaction;
    },
    [commitWrites, page, pages, platform, showInPlace, workspace],
  );

  const execute = useCallback(
    (
      change: EditorTransaction | null,
      focus?: PendingFocus,
      options: { cut?: readonly string[] | undefined } = {},
    ) => {
      if (!change) return;
      if (focus) pendingFocus.current = focus;
      else if (change.focus)
        pendingFocus.current = { id: change.focus.id, start: change.focus.offset };
      write(change, options);
    },
    [write],
  );

  const closeMenus = useCallback(() => {
    setSlash(null);
    setMention(null);
    setBlockMenu(null);
    setFormat(null);
  }, []);

  const { updateFormat, applyMark, applyMarkToBlocks, openLink } = useFormatToolbar({
    readOnly,
    tree,
    blocksRef,
    pointerDown,
    pendingTextSelection,
    selectedLines: selectedIds,
    format,
    setFormat,
    execute,
  });

  const titleOf = useCallback(
    (pageId: string) => {
      const target = store.getState().pages[pageId];
      return target ? pageName(target) : "";
    },
    [store],
  );

  /* A YouTube or X link pasted onto a line of its own: its card is offered
     under the line once the line is drawn, as Notion's paste menu offers an
     embed; the link stays unless the card is taken. */
  const offerCard = useCallback(
    (blockId: string, href: string) => {
      const embed = embedFromUrl(href);
      if (!embed || readOnly) return;
      requestAnimationFrame(() => {
        const line = editableWithin(blocksRef.current, blockId);
        if (line) setCardOffer({ blockId, href, embed, anchor: rectOf(line), index: 0 });
      });
    },
    [readOnly],
  );

  /** The card taken: the line that is nothing but its link holds the card in
   *  the link's place, and the caret goes on below it — into the empty line
   *  there, or a new one — as after Notion's embed. */
  const takeCardOffer = useCallback(
    (offer: CardOfferState) => {
      const block = tree.by_id[offer.blockId];
      if (!block || !lineIsOnlyLink(block, offer.href)) return;
      const change = embedLink(tree, offer.blockId, offer.href, offer.embed);
      if (!change) return;
      if (orderedBlocks(tree, block.id).length) {
        execute(change);
        return;
      }
      const siblings = orderedBlocks(tree, block.parent_id);
      const next = siblings[siblings.findIndex((item) => item.id === block.id) + 1];
      const reuse = Boolean(
        next &&
        next.kind === "text" &&
        !inlinePlainText(next.content).trim() &&
        !orderedBlocks(tree, next.id).length,
      );
      const lineId = reuse && next ? next.id : createId("block");
      const mutations = [...change.mutations];
      if (!reuse) {
        mutations.push({
          action: "put",
          block: createBlock(lineId, "text", {
            parent_id: block.parent_id,
            order: blockOrderBetween(tree, block.parent_id, block.id, next?.id),
          }),
        });
      }
      execute({ mutations }, { id: lineId, start: 0, force: true });
    },
    [execute, tree],
  );

  /* The offer answers the keys while the caret stays in the line: ↑ ↓
     choose, Enter takes, Escape keeps the link — and so does typing on. */
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useEffect(() => {
    if (!cardOffer) return;
    const onKey = (event: KeyboardEvent) => {
      if (imeComposing(event)) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        setCardOffer((current) => current && { ...current, index: current.index === 0 ? 1 : 0 });
        return;
      }
      if (event.key === "Enter" || event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setCardOffer(null);
        if (event.key === "Enter" && cardOffer.index === 0) takeCardOffer(cardOffer);
        return;
      }
      if (!["Shift", "Meta", "Control", "Alt", "CapsLock"].includes(event.key)) setCardOffer(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [cardOffer, takeCardOffer]);

  // An offer for a line that is gone, or no longer the link, goes too.
  const offeredLine = cardOffer ? tree.by_id[cardOffer.blockId] : undefined;
  const offerStands = Boolean(
    cardOffer && offeredLine && lineIsOnlyLink(offeredLine, cardOffer.href),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Update the view when its asynchronous resource settles.
  useEffect(() => {
    if (cardOffer && !offerStands) setCardOffer(null);
  }, [cardOffer, offerStands]);

  /* Notion's link card: a web link rested on shows where it goes, to copy,
     edit or — a YouTube video, a post on X — show as its card. */
  const linkHover = useLinkHover();
  const copyHoveredLink = (link: HoveredLink) => {
    linkHover.close();
    void navigator.clipboard
      .writeText(link.href)
      .then(() => toast(t("Link copied"), "success"))
      .catch(() => toast(t("Could not copy that link"), "error"));
  };
  /** Where a hovered link's words (or its mention's one character) lie in
   *  its paragraph. */
  const spanOf = (link: HoveredLink): { start: number; end: number } | null => {
    const editable = link.element.closest<HTMLElement>(".block__editable");
    return link.element.isConnected && editable ? nodeOffsets(editable, link.element) : null;
  };
  /** Edit: Notion's link editor under it — where it goes, the words it
   *  shows, Remove link. */
  const [linkEdit, setLinkEdit] = useState<LinkEditState | null>(null);
  const editHoveredLink = (link: HoveredLink) => {
    linkHover.close();
    const span = spanOf(link);
    if (!span) return;
    const title = link.mention
      ? (link.element.dataset.title ?? "")
      : (link.element.textContent ?? "");
    setLinkEdit({ blockId: link.blockId, ...span, anchor: link.anchor, href: link.href, title });
  };
  /** The web page's mention at `start`, when the edited link is one. */
  const linkMentionAt = (content: InlineContent, edit: LinkEditState) => {
    const mention = edit.end === edit.start + 1 ? mentionAt(content, edit.start) : undefined;
    return mention?.kind === "link" ? mention : undefined;
  };
  /** The editor's words kept: the words made to say the title and go where
   *  it says — or, for a mention, the mention made to, a page's becoming a
   *  mention of that page. */
  const saveLink = (edit: LinkEditState, next: { href: string; title: string }) => {
    const block = treeNow.current.by_id[edit.blockId];
    if (!block) return;
    const mention = linkMentionAt(block.content, edit);
    let content: InlineContent;
    if (!mention)
      content = replaceRange(block.content, edit.start, edit.end, next.title, { link: next.href });
    else if (next.href.startsWith("#")) {
      // `#page`, or `#page:paragraph` — a paragraph's link.
      const [pageId, paragraph] = next.href.slice(1).split(":");
      if (!pageId) return;
      content = updateMentionAt(block.content, edit.start, () => ({
        kind: "page",
        page_id: pageId,
        ...(paragraph ? { block_id: paragraph } : {}),
      }));
    } else {
      content = updateMentionAt(block.content, edit.start, () => ({
        kind: "link",
        url: next.href,
        ...(next.title && next.title !== next.href ? { title: next.title } : {}),
        ...(mention.site && next.href === mention.url ? { site: mention.site } : {}),
      }));
    }
    execute(updateBlockContent(treeNow.current, edit.blockId, content));
  };
  /** Remove link: the words stay, linking nowhere; a mention becomes its
   *  title. */
  const removeLink = (edit: LinkEditState) => {
    const block = treeNow.current.by_id[edit.blockId];
    if (!block) return;
    const mention = linkMentionAt(block.content, edit);
    execute(
      updateBlockContent(
        treeNow.current,
        edit.blockId,
        mention
          ? replaceRange(block.content, edit.start, edit.end, edit.title || hostOf(mention.url))
          : applyMarkToRange(block.content, edit.start, edit.end, "link", undefined),
      ),
    );
  };
  /** Mention: words that link become a mention of the page — by their words
   *  until its card says its title and site, which it then keeps. */
  const mentionHoveredLink = (link: HoveredLink) => {
    linkHover.close();
    const span = spanOf(link);
    const block = tree.by_id[link.blockId];
    if (!span || !block) return;
    const words = (link.element.textContent ?? "").trim();
    const title = words && words !== link.href ? words : undefined;
    const placed = insertToken(block.content, span.start, span.end, {
      kind: "link",
      url: link.href,
      ...(title ? { title } : {}),
    });
    execute(updateBlockContent(tree, link.blockId, placed.content));
    void readLinkCard(link.href).then((card) => {
      const latest = treeNow.current.by_id[link.blockId];
      const at = latest
        ? latest.content.findIndex(
            (run) =>
              run.mention?.kind === "link" && run.mention.url === link.href && !run.mention.site,
          )
        : -1;
      if (!latest || at < 0 || !card || (!card.title && !card.site)) return;
      const offset = inlinePlainText(latest.content.slice(0, at)).length;
      execute(
        updateBlockContent(
          treeNow.current,
          link.blockId,
          updateMentionAt(latest.content, offset, (mention) =>
            mention.kind === "link"
              ? {
                  ...mention,
                  ...(!mention.title && card.title ? { title: card.title } : {}),
                  ...(card.site ? { site: card.site } : {}),
                }
              : mention,
          ),
        ),
      );
    });
  };
  /** Turn into card: a web page's mention becomes its card among the words,
   *  standing as a picture does — a page's showing its title and site at
   *  once, the rest as its card is read. */
  const cardHoveredMention = (link: HoveredLink) => {
    linkHover.close();
    const span = spanOf(link);
    const block = tree.by_id[link.blockId];
    const embed = cardFromUrl(link.href);
    if (!span || !block || !embed) return;
    const { title, site } = link.element.dataset;
    const shown =
      embed.provider === "page"
        ? { ...embed, ...(title ? { title } : {}), ...(site ? { site } : {}) }
        : embed;
    execute(
      updateBlockContent(
        tree,
        link.blockId,
        updateMentionAt(block.content, span.start, () => ({ kind: "card", embed: shown })),
      ),
    );
  };
  /** Turn into link: a web page's mention becomes its title, linking to it. */
  const unmentionHoveredLink = (link: HoveredLink) => {
    linkHover.close();
    const span = spanOf(link);
    const block = tree.by_id[link.blockId];
    if (!span || !block) return;
    const label = link.element.dataset.label || hostOf(link.href);
    execute(
      updateBlockContent(
        tree,
        link.blockId,
        replaceRange(block.content, span.start, span.end, label, { link: link.href }),
      ),
    );
  };
  const embedHoveredLink = (link: HoveredLink, embed: Embed) => {
    linkHover.close();
    execute(embedLink(tree, link.blockId, link.href, embed));
  };

  /* Text selected across blocks is copied AS blocks — each keeps its kind —
     so pasting it back makes the same headings and lists, not plain lines. */
  const copyTextSelection = useCallback(
    (data: DataTransfer, cut: boolean): boolean => {
      const ranges = blocksRef.current ? selectedBlockRanges(blocksRef.current) : [];
      if (ranges.length === 1) {
        // Words from one block are the browser's to copy — unless a mention is
        // among them, whose title the browser cannot see: it would copy the
        // token's invisible character. Those go as a line of blocks, which pastes
        // back in among the words, mention and all, and reads as titles outside.
        const range = ranges[0]!;
        const words = sliceInlineContent(
          tree.by_id[range.blockId]?.content ?? [],
          range.start,
          range.end,
        );
        if (!words.some((run) => run.mention)) return false;
        const lineId = createId("block");
        writeBlocks(
          data,
          {
            tree: { by_id: { [lineId]: createBlock(lineId, "text", { content: words }) } },
            cut,
            source: page.id,
          },
          titleOf,
        );
        return true;
      }
      if (ranges.length < 2) return false;
      writeBlocks(data, { tree: selectionFragment(tree, ranges), cut, source: page.id }, titleOf);
      return true;
    },
    [page.id, titleOf, tree],
  );

  const onCopySelection = useCallback(
    (event: ClipboardEvent<HTMLDivElement>) => {
      if (copyTextSelection(event.clipboardData, false)) event.preventDefault();
    },
    [copyTextSelection],
  );

  /** Selects blocks as blocks. The caret lets go — typing must not reach a
   *  block — and any text selection goes, since it would read as theirs. */
  const selectBlocks = useCallback((anchor: string, focus: string = anchor) => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && blocksRef.current?.contains(active)) active.blur();
    window.getSelection()?.removeAllRanges();
    setSlash(null);
    setFormat(null);
    setBlockSelection({ anchor, focus });
  }, []);

  /* Native dragging cannot cross independent contenteditable roots. Preserve
     the browser's ordinary selection within one block, then bridge the range
     ourselves as soon as the pointer enters another block. */
  const beginPointerSelection = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      // Shift+click selects blocks (below), rather than starting a text drag;
      // touch swipes belong to native vertical scrolling (`touch-pan-y`).
      if (event.pointerType === "touch" || event.button !== 0 || event.shiftKey) return;
      const root = blocksRef.current;
      const target = event.target as Element | null;
      const row = target?.closest<HTMLElement>("[data-block-id]");
      // A block shown in place has its own editor, and its own selection; a
      // press on selected blocks drags them, or is a click into one.
      if (
        !root ||
        !row ||
        row.closest(".blocks") !== root ||
        selectedSet.has(row.dataset.blockId ?? "")
      )
        return;
      const editable = target?.closest(".block__editable");
      // A line with no words of its own — a divider — is selected whole: by a
      // press anywhere on its line, released there, or from the first move onto
      // another line. A page's row is moved by its name.
      const whole =
        !editable && row.classList.contains("block--divider") && !target?.closest("button");
      if (!editable && !whole) return;
      pointerDown.current = true;
      // Block handles stay out of the way while text is being selected; shown,
      // the hovered block's handle chases the pointer down the page.
      root.classList.add("is-selecting");
      const start = editable ? caretPointFromViewport(root, event.clientX, event.clientY) : null;
      const before = window.getSelection();
      if (start && before && !before.isCollapsed) before.collapse(start.node, start.offset);
      if (start || whole)
        pointerSelection.current = {
          start,
          from: start?.blockId ?? row.dataset.blockId ?? "",
          crossed: false,
          blocks: null,
        };
    },
    [selectedSet],
  );

  const ownPress = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const drag = pointerSelection.current;
    if (!cutsAcross || !drag?.start || event.button !== 0 || event.detail > 1) return;
    event.preventDefault();
    window.getSelection()?.collapse(drag.start.node, drag.start.offset);
    editableWithin(blocksRef.current, drag.start.blockId)?.focus({ preventScroll: true });
    drag.owned = true;
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useEffect(() => {
    let frame = 0;
    const onMove = (event: MouseEvent) => {
      const drag = pointerSelection.current;
      const root = blocksRef.current;
      if (!drag || !root) return;
      if (!(event.buttons & 1)) return;
      const row = rowNear(root, event.clientY);
      const over = row?.dataset.blockId;
      // A picture's or a file's caption is words, but the line is the picture.
      const wordless = (line: HTMLElement) =>
        !editableWithin(root, line.dataset.blockId ?? "") ||
        Boolean(line.querySelector(":scope > .block__content > .block__media"));
      /* Such a line anywhere between the two — passed over too fast for a
         move to land on it — makes the selection lines as well. Asked again
         only once the pointer is over another line. */
      if (over && over !== drag.from && drag.reach?.over !== over) {
        const rows = rowsWithin(root);
        const from = rows.findIndex((line) => line.dataset.blockId === drag.from);
        const to = rows.findIndex((line) => line.dataset.blockId === over);
        const low = Math.min(from, to);
        const high = Math.max(from, to);
        drag.reach = { over, wordless: low >= 0 && rows.slice(low, high + 1).some(wordless) };
      }
      if (!drag.start || drag.blocks || (over && over !== drag.from && drag.reach?.wordless)) {
        if (!over || (!drag.blocks && over === drag.from)) return;
        event.preventDefault();
        root.classList.add("is-selecting-lines");
        if (!window.getSelection()?.isCollapsed) window.getSelection()?.removeAllRanges();
        if (over !== drag.blocks) {
          drag.blocks = over;
          selectBlocks(drag.from, over);
        }
        return;
      }
      const end = caretPointNear(root, event.clientX, event.clientY);
      if (!end) return;
      // Within the first line the drag is the browser's, unless the press is
      // the editor's.
      if (!drag.crossed && end.blockId === drag.start.blockId) {
        if (drag.owned) selectBetweenPoints(drag.start, end);
        return;
      }
      drag.crossed = true;
      event.preventDefault();
      selectBetweenPoints(drag.start, end);
    };
    const finish = (event: Event) => {
      const drag = pointerSelection.current;
      if (!pointerDown.current && !drag) return;
      // A press on a divider, released on it, selects it, as Notion's does.
      if (
        event.type === "pointerup" &&
        drag &&
        !drag.start &&
        !drag.blocks &&
        (event.target as Element | null)?.closest?.<HTMLElement>("[data-block-id]")?.dataset
          .blockId === drag.from
      ) {
        selectBlocks(drag.from);
      }
      pointerDown.current = false;
      pointerSelection.current = null;
      blocksRef.current?.classList.remove("is-selecting", "is-selecting-lines");
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => updateFormat.current());
    };
    document.addEventListener("mousemove", onMove, { passive: false });
    document.addEventListener("pointerup", finish);
    document.addEventListener("pointercancel", finish);
    window.addEventListener("blur", finish);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("pointerup", finish);
      document.removeEventListener("pointercancel", finish);
      window.removeEventListener("blur", finish);
    };
  }, [selectBlocks, updateFormat]);

  /* A selection is never picked up and dragged as text: the editor has no text
     drop target, so the translucent copy that follows the pointer would land
     nowhere. Block handles and database cards drag as before. */
  const blockTextDrags = useCallback((event: DragEvent<HTMLDivElement>) => {
    if ((event.target as Element | null)?.closest?.(".block__editable")) event.preventDefault();
  }, []);

  const replaceSelection = useCallback(
    (insert: InlineContent = []): EditorTransaction | null => {
      const root = blocksRef.current;
      const ranges = root ? selectedBlockRanges(root) : [];
      if (ranges.length < 2) return null;
      return deleteAcrossBlocks(
        tree,
        ranges,
        insert,
        (block: Block) => blockDefinition(block.kind).canHaveChildren,
      );
    },
    [tree],
  );

  const runReplace = useCallback(
    (
      transaction: EditorTransaction | null,
      options: { cut?: readonly string[] | undefined } = {},
    ): boolean => {
      if (!transaction?.focus) return false;
      setFormat(null);
      execute(
        transaction,
        { id: transaction.focus.id, start: transaction.focus.offset, force: true },
        options,
      );
      return true;
    },
    [execute],
  );

  const onCutSelection = useCallback(
    (event: ClipboardEvent<HTMLDivElement>) => {
      const ranges = blocksRef.current ? selectedBlockRanges(blocksRef.current) : [];
      const single = ranges.length === 1 ? tree.by_id[ranges[0]!.blockId] : undefined;
      if (single && copyTextSelection(event.clipboardData, true)) {
        event.preventDefault();
        execute(
          updateBlockContent(
            tree,
            single.id,
            replaceRange(single.content, ranges[0]!.start, ranges[0]!.end, ""),
          ),
          {
            id: single.id,
            start: ranges[0]!.start,
            force: true,
          },
        );
        return;
      }
      const transaction = replaceSelection();
      if (!transaction || !copyTextSelection(event.clipboardData, true)) return;
      event.preventDefault();
      // What the words were in goes with them: a page's row among them keeps
      // its page, to be pasted.
      runReplace(transaction, { cut: Object.keys(selectionFragment(tree, ranges).by_id) });
    },
    [copyTextSelection, execute, replaceSelection, runReplace, tree],
  );

  /* ── Blocks selected as blocks ──────────────────────────────────────── */

  const anchorFor = useCallback((blockId: string): AnchorRect | null => {
    const row = blocksRef.current?.querySelector<HTMLElement>(
      `[data-block-id="${CSS.escape(blockId)}"] > :is(.block__content, .mount, .db-frame)`,
    );
    return row ? rectOf(row) : null;
  }, []);

  /** Deletes blocks — a page's block taking its page to the trash, unless the
   *  blocks are being cut. The block before them is selected next, as Notion
   *  does, so the keyboard stays in blocks. */
  const deleteSelected = useCallback(
    (ids: readonly string[], options: { cut?: boolean | undefined } = {}) => {
      const tops = topLevelBlocks(tree, ids);
      if (!tops.length) return;
      const chosen = new Set(ids);
      const first = rows.findIndex((row) => chosen.has(row.block.id));
      const gone = new Set(ids);
      const after = rows
        .slice(first + 1)
        .find(
          (row) => !gone.has(row.block.id) && !tops.some((top) => row.block.parent_id === top.id),
        );
      const fallback = rows[first - 1]?.block.id ?? after?.block.id ?? null;
      execute(
        deleteBlocks(tree, ids, createId("block")),
        undefined,
        options.cut ? { cut: ids } : {},
      );
      setBlockSelection(fallback ? { anchor: fallback, focus: fallback } : null);
    },
    [execute, rows, tree],
  );

  /** Whether blocks can become a database: one table, or lines of a list
   *  standing side by side. */
  const databaseReady = useCallback(
    (blockIds: readonly string[]): boolean => {
      const tops = topLevelBlocks(tree, blockIds);
      return !readOnly && ((tops.length === 1 && tops[0]!.kind === "table") || isList(tops));
    },
    [readOnly, tree],
  );

  /* A list's lines — or a table — turned into a database drawn right where
     they stood (features/database/convert.ts has the rules). One step of
     undo: the pages it makes and the lines it takes go in one write. */
  const convertToDatabase = useCallback(
    (blockIds: readonly string[]) => {
      if (readOnly || !platform || !databaseReady(blockIds)) return;
      const tops = topLevelBlocks(tree, blockIds);
      const table = tops[0]!.kind === "table" ? tops[0] : undefined;
      const span = pageSpan(
        tree,
        tops.map((top) => top.id),
      );
      if (!span || span.blocks.length !== tops.length) {
        toast(t("Only lines that stand together can become a database."), "error");
        return;
      }
      const refusal = table ? null : listRefusal(tree, tops);
      if (refusal) {
        toast(refusal, "error");
        return;
      }
      const holder = ownerOf(tops[0]!.id);
      const stamp = { now: new Date().toISOString(), author: platform.bootstrap.user.displayName };
      const ids: ConversionIds = {
        page: (kind) => createId(kind),
        block: () => createId("block"),
        property: () => createId("property"),
        view: () => createId("view"),
        column: () => createId("col"),
        row: () => createId("row"),
      };
      const made = table
        ? databaseFromTable(table, holder, ids, stamp)
        : databaseFromList(tree, tops, holder, ids, stamp, describeMention);
      const database = made[0];
      if (!database) return;
      const rowId = createId("block");
      const mutations: BlockMutation[] = [
        ...tops
          .flatMap((top) => [top, ...descendantsOf(tree, top.id)])
          .map((block) => ({ action: "delete" as const, blockId: block.id })),
        {
          action: "put",
          block: pageLine(rowId, database.id, {
            parent_id: tops[0]!.parent_id,
            order: tops[0]!.order,
            expanded: true,
          }),
        },
      ];
      // A database shown here takes no caret: a line follows it when it would
      // otherwise end its run.
      const placed = applyEditorTransaction(tree, { mutations });
      if (orderedBlocks(placed, tops[0]!.parent_id).at(-1)?.id === rowId) {
        const trailing = insertBlockAfter(placed, rowId, createId("block"));
        if (trailing) mutations.push(...trailing.mutations);
      }
      setBlockSelection(null);
      setBlockMenu(null);
      setFormat(null);
      markFresh(database.id);
      write(
        { mutations },
        {
          extra: made.map((made): WorkspaceMutation => ({
            type: "set",
            path: ["pages", made.id],
            value: made,
          })),
        },
      );
    },
    [databaseReady, describeMention, ownerOf, platform, readOnly, toast, tree, write],
  );

  /* A block is duplicated as the page it is — everything in it, the blocks
     and pages inside it too — right after it, under the same name. Lines are
     copied in place; a link among them links the same page. */
  const duplicateSelected = useCallback(
    (ids: readonly string[], options: { select?: boolean | undefined } = {}) => {
      const { transaction, copies } = duplicateSelection(composite, ids, {
        duplicatePage,
        newId: () => createId("block"),
      });
      if (transaction) execute(transaction);
      if (options.select === false) return;
      const [first, last] = [copies[0], copies.at(-1)];
      if (first && last) setBlockSelection({ anchor: first, focus: last });
    },
    [composite, duplicatePage, execute],
  );

  const openMoveTo = useCallback(
    (ids: readonly string[]) => {
      const anchor = ids[0] ? anchorFor(ids[0]) : null;
      if (anchor) setMoveTo({ ids: [...ids], anchor });
    },
    [anchorFor],
  );

  const movingPages = useCallback(
    (ids: readonly string[]): string[] => {
      const pages = store.getState().pages;
      return topLevelBlocks(tree, ids).flatMap((block) => {
        if (composite.rows.has(block.id)) return [block.id];
        const link = lineLink(block);
        return link?.expanded && pages[link.page_id]?.parent_id === ownerOf(block.id)
          ? [link.page_id]
          : [];
      });
    },
    [composite, ownerOf, store, tree],
  );

  const moveTargets = useCallback(
    (ids: readonly string[]) => {
      const pages = store.getState().pages;
      const moving = movingPages(ids);
      const carried = new Set(moving);
      const reachable = (candidate: NotePage) => {
        const seen = new Set<string>();
        let cursor: NotePage | undefined = candidate;
        while (cursor && !seen.has(cursor.id)) {
          if (cursor.archived || carried.has(cursor.id)) return false;
          seen.add(cursor.id);
          cursor = cursor.parent_id ? pages[cursor.parent_id] : undefined;
        }
        return true;
      };
      const here = spaceOfPage(pages, page.id);
      const role = here ? spaces[here]?.role : undefined;
      const fullAccess = !here || role === "owner" || role === "admin";
      return Object.values(pages).filter(
        (candidate) =>
          candidate.kind === "document" &&
          !composite.sources.has(candidate.id) &&
          reachable(candidate) &&
          canEdit(candidate.id) &&
          (fullAccess || spaceOfPage(pages, candidate.id) === here) &&
          moving.every((pageId) => canMovePage(pageId, candidate.id)),
      );
    },
    [canEdit, canMovePage, composite, movingPages, page.id, spaces, store],
  );

  /** "Move to": the blocks leave for the end of another page. A block goes
   *  as the page it is, whole, and a database that lives here with its
   *  line; a link goes as a link. */
  const moveToPage = useCallback(
    (ids: readonly string[], targetId: string) => {
      const pages = store.getState().pages;
      const target = pages[targetId];
      const tops = topLevelBlocks(tree, ids);
      if (!target || !tops.length) return;
      const blocks = new Set(
        tops.filter((block) => composite.rows.has(block.id)).map((block) => block.id),
      );
      // A block goes as the page it is, its line with it.
      for (const pageId of movingPages(ids)) movePage(pageId, targetId);
      const lines = tops.filter((block) => !blocks.has(block.id)).map((block) => block.id);
      if (lines.length) {
        const fragment = storedFragment(composite, extractFragment(tree, lines));
        execute(deleteBlocks(tree, lines, createId("block")), undefined, { cut: lines });
        const append = () => {
          const latest = (workspace?.state.pages ?? pages)[targetId] ?? target;
          applyBlockMutations(targetId, appendFragment(latest.block_tree, fragment));
        };
        // To the end of a body not yet read, once it is.
        const reading = target.body_unread ? workspace?.openBody(targetId) : undefined;
        if (reading) void reading.ready.then(append).finally(() => reading.release());
        else append();
      }
      setBlockSelection(null);
      toast(t("Moved to {name}", { name: nameShown(target) }), "success");
    },
    [applyBlockMutations, composite, execute, movePage, movingPages, store, toast, tree, workspace],
  );

  /* Pasting a block that was CUT moves its page to where it is pasted: what
     is shown in place is the page. A link, cut or copied, is a link. */
  const adoptCutPages = useCallback(
    (incoming: CopiedBlocks | null, fragment: BlockTree, at: string | null) => {
      if (!incoming?.cut) return;
      const pages = store.getState().pages;
      const holder = at ? ownerOf(at) : page.id;
      for (const block of Object.values(fragment.by_id)) {
        const link = lineLink(block);
        const moved = link?.expanded ? pages[link.page_id] : undefined;
        if (moved && !moved.archived && moved.parent_id !== holder) movePage(moved.id, holder);
      }
    },
    [movePage, ownerOf, page.id, store],
  );

  /** What a paste brings, as blocks: blocks copied from Notes, or text of
   *  more than one line. Null for one line of text, which is typed in. A
   *  block that was cut keeps its id, so the paste moves that very page. */
  const pastedBlocks = useCallback(
    (data: DataTransfer): { incoming: CopiedBlocks | null; fragment: BlockTree } | null => {
      const incoming = readBlocks(data);
      // A grid — a spreadsheet's cells, a web page's table, a Markdown table —
      // comes in as a simple table.
      const grid = incoming ? null : readGrid(data, false);
      const tableId = createId("block");
      const table = grid
        ? {
            by_id: {
              [tableId]: createBlock(tableId, "table", {
                table: tableFromCells(
                  grid.rows,
                  (kind) => createId(kind === "column" ? "col" : "row"),
                  { headerRow: grid.header },
                ),
              }),
            },
          }
        : null;
      const blocks =
        incoming?.tree ??
        table ??
        textToBlocks(data.getData("text/plain"), () => createId("block"));
      const pages = store.getState().pages;
      const keep = (block: Block) =>
        Boolean(
          incoming?.cut &&
          block.kind === "page" &&
          pages[block.id] &&
          !composite.sources.has(block.id),
        );
      return blocks
        ? { incoming, fragment: reidentify(blocks, () => createId("block"), keep) }
        : null;
    },
    [composite, store],
  );

  /** A command on selected blocks keeps them selected: none of these puts a
   *  caret anywhere. */
  const executeOnBlocks = useCallback(
    (
      transaction: EditorTransaction | null,
      options: { cut?: readonly string[] | undefined } = {},
    ) => {
      execute(transaction ? { ...transaction, focus: undefined } : null, undefined, options);
    },
    [execute],
  );

  /* An AI slash command: the trigger goes, and the toolbar opens over the
     line with the request — its words, or the note's when it is empty, the
     result then filling it. */
  const requestAi = (
    block: Block,
    stripped: InlineContent,
    command: NotesAiCommand,
    caret: number,
  ) => {
    execute(updateBlockContent(tree, block.id, stripped), {
      id: block.id,
      start: caret,
      force: true,
    });
    const words = inlinePlainText(stripped);
    const scope = words.trim() ? "block" : "note";
    const source =
      scope === "block"
        ? words
        : documentOrder(tree)
            .filter((line) => line.id !== block.id)
            .map((line) => inlinePlainText(line.content).trim())
            .filter(Boolean)
            .join("\n");
    const anchor = anchorFor(block.id);
    if (!source.trim()) {
      toast(t("Write something first, then ask AI to work on it."), "info");
      return;
    }
    if (!anchor) return;
    setFormat({
      anchor,
      blockId: block.id,
      kind: block.kind,
      ranges: [{ blockId: block.id, start: 0, end: scope === "block" ? words.length : 0 }],
      marks: Object.fromEntries(MARKS.map(({ mark }) => [mark, false])) as Record<
        ToggleableMark,
        boolean
      >,
      text: scope === "block" ? words : "",
      ai: { id: createId("ai"), command, scope, blockId: block.id, source },
    });
  };

  const lastCodeLanguage = codeLanguage(preferences.code_language).id;
  const rememberCodeLanguage = (language: string) =>
    setPreference("code_language", codeLanguage(language).id);

  /* The editor as its parts read it — typing, keys, selected blocks' keys,
     pictures and files — and act through it. */
  const editor: Editor = {
    page,
    pages,
    pagesRef,
    tree,
    rows,
    foldedLines,
    embed,
    readOnly,
    platform,
    workspace,
    blocksRef,
    caretX,
    slash,
    setSlash,
    slashIndex,
    setSlashIndex,
    slashDismissed,
    commands,
    mention,
    setMention,
    mentionIndex,
    setMentionIndex,
    mentionDismissed,
    mentionOptions,
    setFormat,
    resume,
    pendingTextSelection,
    blockSelection,
    setBlockSelection,
    selectedIds,
    setBlockMenu,
    showInPlace,
    ownerOf,
    titleOf,
    anchorFor,
    createPage,
    createLinkedPage: wikiLinks?.createLinkedPage,
    checkpointHistory,
    annotateHistory,
    write,
    execute,
    executeOnBlocks,
    runReplace,
    replaceSelection,
    selectBlocks,
    deleteSelected,
    duplicateSelected,
    openMoveTo,
    closeMenus,
    applyMarkToBlocks,
    openLink,
    pastedBlocks,
    adoptCutPages,
    offerCard,
    lastCodeLanguage,
    rememberCodeLanguage,
    toast,
    slashCommandsFor,
    requestAi,
    t,
  };
  const {
    uploads,
    pictureUploads,
    progress: uploadProgress,
    retries,
    viewing,
    setViewing,
    fileInput,
    pickTarget,
    placeFiles,
    pickFile,
    pickFiles,
  } = useMedia(editor);
  const typing = blockTyping({ ...editor, placeFiles, pickFiles });
  const { onBlockChange, chooseMention, onBlockPaste, nextEditable, runCommand } = typing;
  const { stepAcrossCode } = useCodeEdges(blocksElement, resume);
  const { onBlockKeyDown, onBlockBeforeInput } = blockKeys({
    ...editor,
    ...typing,
    stepAcrossCode,
    unfold,
  });
  useSelectedBlockKeys({ ...editor, placeFiles });

  const followLink = useCallback(
    (pageId: string, full = false) => {
      if (!pagesRef.current[pageId]) return;
      if (full) selectPage(pageId);
      else openPeek(pageId);
    },
    [openPeek, selectPage],
  );

  const setShown = useCallback(
    (ref: ShownRef, shown: boolean) => {
      if (readOnly) {
        toast(t(VIEW_ONLY), "info");
        return;
      }
      if ("line" in ref) {
        const line = tree.by_id[ref.line];
        // Put away, a link forgets it was read only here: shown again, it reads first.
        if (line)
          execute(
            updateBlockContent(
              tree,
              line.id,
              updateMentionAt(line.content, ref.at, (mention) =>
                mention.kind === "page"
                  ? { kind: "page", page_id: mention.page_id, ...(shown ? { expanded: true } : {}) }
                  : mention,
              ),
            ),
          );
        return;
      }
      const fold = (link: ShownLink): ShownLink =>
        shown ? { ...link, expanded: true } : { kind: "page", page_id: link.page_id };
      const drawn = tree.by_id[ref.row];
      if (drawn && lineLink(drawn)) {
        execute(updateBlockContent(tree, drawn.id, withLineLink(drawn, fold).content));
        return;
      }
      // A page drawn in place: the drawing stands where its line is, so the
      // line is written in the page that holds it.
      const live = workspace?.state.pages ?? pages;
      const holder = composite.owner.get(ref.row);
      const rowId = composite.rows.get(ref.row);
      const row = holder && rowId ? live[holder]?.block_tree.by_id[rowId] : undefined;
      if (!platform || !holder || !row || Boolean(lineLink(row)?.expanded) === shown) return;
      const next: Block = withLineLink(row, fold);
      commitWrites([
        { type: "set", path: ["pages", holder, "block_tree", "by_id", row.id], value: next },
        { type: "set", path: ["pages", holder, "updated_at"], value: new Date().toISOString() },
        {
          type: "set",
          path: ["pages", holder, "updated_by"],
          value: platform.bootstrap.user.displayName,
        },
      ]);
    },
    [commitWrites, composite, execute, pages, platform, readOnly, toast, tree, workspace],
  );

  /** Read only here, or not, for a page shown here: on its row, or through
   *  a link. Everyone reads it so, so only someone who may change the page
   *  locks it. */
  const setLocked = useCallback(
    (ref: ShownRef, locked: boolean) => {
      if (readOnly) {
        toast(t(VIEW_ONLY), "info");
        return;
      }
      if ("line" in ref) {
        const line = tree.by_id[ref.line];
        if (line)
          execute(
            updateBlockContent(
              tree,
              line.id,
              updateMentionAt(line.content, ref.at, (mention) =>
                mention.kind === "page" ? { ...mention, locked } : mention,
              ),
            ),
          );
        return;
      }
      const drawn = tree.by_id[ref.row];
      if (drawn && lineLink(drawn)) {
        execute(
          updateBlockContent(
            tree,
            drawn.id,
            withLineLink(drawn, (link) => ({ ...link, locked })).content,
          ),
        );
      }
    },
    [execute, readOnly, toast, tree],
  );

  /** A link's place among its paragraph's words, from its token. */
  const linkAt = useCallback(
    (token: HTMLElement): { block: Block; offset: number } | null => {
      const editable = token.closest<HTMLElement>(".block__editable");
      const blockId = editable?.closest<HTMLElement>("[data-block-id]")?.dataset.blockId;
      const block = blockId ? tree.by_id[blockId] : undefined;
      if (!editable || !block) return null;
      const range = document.createRange();
      range.selectNodeContents(editable);
      range.setEndBefore(token);
      return { block, offset: range.toString().length };
    },
    [tree],
  );

  /* A card's own menu, from its ··· or a right-click: where it stands among
     its line's words, for turning it back into its link or deleting it. */
  const [cardMenu, setCardMenu] = useState<{
    blockId: string;
    offset: number;
    embed: Embed;
    anchor: AnchorRect;
  } | null>(null);
  const openCardMenu = useCallback(
    (token: HTMLElement, embed: Embed, anchor: AnchorRect) => {
      const link = linkAt(token);
      if (link) setCardMenu({ blockId: link.block.id, offset: link.offset, embed, anchor });
    },
    [linkAt],
  );

  /* A card's details, read from its provider, written into its mention as
     bookkeeping — never a step of undo — unless the card has moved on
     meanwhile: gone, pointed elsewhere, read already. */
  const settleCard = useCallback(
    (blockId: string, found: Embed) => {
      const live = workspace?.state.pages;
      if (!live) return;
      const current = composeTree(live, live[page.id] ?? page, showInPlace).tree.by_id[blockId];
      if (!current) return;
      let at = 0;
      for (const run of current.content) {
        const mention = run.mention;
        if (mention?.kind === "card" && mention.embed.url === found.url && !mention.embed.read) {
          const content = updateMentionAt(current.content, at, () => ({
            ...mention,
            embed: found,
          }));
          write(
            { mutations: [{ action: "put", block: { ...current, content } }] },
            { record: false },
          );
          return;
        }
        at += run.text.length;
      }
    },
    [page, showInPlace, workspace, write],
  );

  /* A picture's own menu, at the pointer that right-clicked it: its bytes
     copied or saved. A card's, there, is its own. */
  const [pictureMenu, setPictureMenu] = useState<{ file: StoredFile; anchor: AnchorRect } | null>(
    null,
  );
  const openPictureMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const token = (event.target as Element | null)?.closest<HTMLElement>(
        '.mention:is([data-mention="image"], [data-mention="card"])',
      );
      // A block shown in place has an editor of its own, which answers for it.
      if (!token || token.closest(".blocks") !== event.currentTarget) return;
      const mention = mentionFromAttributes(
        (name) => token.getAttribute(`data-${name}`) ?? undefined,
      );
      if (mention?.kind === "card") {
        event.preventDefault();
        openCardMenu(token, mention.embed, pointRect(event.clientX, event.clientY));
        return;
      }
      if (mention?.kind !== "image") return;
      event.preventDefault();
      setPictureMenu({ file: mention.file, anchor: pointRect(event.clientX, event.clientY) });
    },
    [openCardMenu],
  );

  /* Pictures among the words: painted in, and sized by their sides. */
  usePictures({
    root: blocksElement,
    readOnly,
    uploads: pictureUploads,
    progress: uploadProgress,
    show: (file) => (platform ? showFile(platform.files, file, "page") : notShown()),
    resize: (token, picture, width) => {
      const link = linkAt(token);
      if (link)
        execute(
          updateBlockContent(
            tree,
            link.block.id,
            updateMentionAt(link.block.content, link.offset, () => ({ ...picture, width })),
          ),
        );
    },
    move: (token, picture, to) => {
      const from = linkAt(token);
      const target = tree.by_id[to.blockId];
      if (!from || !target) return;
      const span = tokenSpan(from.block.content, from.offset);
      const without = replaceRange(from.block.content, from.offset, from.offset + span, "");
      const emptied =
        !inlinePlainText(without).trim() && !orderedBlocks(tree, from.block.id).length;
      const leave = () =>
        emptied && from.block.id !== target.id
          ? deleteBlocks(tree, [from.block.id], createId("block"))
          : updateBlockContent(tree, from.block.id, without);
      if (to.kind === "words") {
        if (target.kind === "code" || target.kind === "file") return;
        if (from.block.id === target.id) {
          if (to.offset >= from.offset && to.offset <= from.offset + span) return;
          const at = to.offset > from.offset ? to.offset - span : to.offset;
          const placed = insertToken(without, at, at, picture);
          execute(updateBlockContent(tree, target.id, placed.content), {
            id: target.id,
            start: placed.caret,
            force: true,
          });
          return;
        }
        const placed = insertToken(target.content, to.offset, to.offset, picture);
        const removed = leave();
        const added = updateBlockContent(tree, target.id, placed.content);
        if (removed && added)
          execute(
            { mutations: [...removed.mutations, ...added.mutations] },
            { id: target.id, start: placed.caret, force: true },
          );
        return;
      }
      // Already alone on its line, beside itself: nowhere new.
      if (emptied && from.block.id === target.id) return;
      const id = createId("block");
      const inserted = to.inside
        ? insertFirstChild(tree, target.id, id)
        : (to.edge === "before" ? insertBlockBefore : insertBlockAfter)(tree, target.id, id);
      const removed = leave();
      if (!inserted || !removed) return;
      const line = insertToken([], 0, 0, picture).content;
      const mutations = inserted.mutations.map((mutation) =>
        mutation.action === "put" && mutation.block.id === id
          ? { ...mutation, block: { ...mutation.block, content: line } }
          : mutation,
      );
      execute({ mutations: [...removed.mutations, ...mutations] }, { id, start: 1, force: true });
    },
  });

  /** A link's triangle pressed: its page shown under its line, or put away. */
  const toggleShownAt = useCallback(
    (token: HTMLElement): boolean => {
      const link = linkAt(token);
      if (!link) return false;
      const mention = mentionAt(link.block.content, link.offset);
      setShown(
        { line: link.block.id, at: link.offset },
        !(mention?.kind === "page" && mention.expanded),
      );
      return true;
    },
    [linkAt, setShown],
  );

  /** Takes a page shown here off this page — and only this page. A line
   *  that was nothing but the page goes with it; words around it stay. */
  const removeMount = useCallback(
    (block: Block, offset: number, extra?: readonly WorkspaceMutation[]) => {
      const words = replaceRange(block.content, offset, offset + 1, "");
      const change = inlinePlainText(words).trim()
        ? updateBlockContent(tree, block.id, words)
        : deleteBlocks(tree, [block.id], createId("block"));
      if (change) write(change, { extra });
    },
    [tree, write],
  );

  /** The links to a page from outside where it lives — the one count, the
   *  same wherever it is drawn: on its mark, in its backlinks, in the page
   *  list. */
  const linksOf = useCallback(
    (id: string): BlockReference[] =>
      outsideLinks(references, id, pages[id] ? homeOf(pages, id) : ownerOf(id)),
    [ownerOf, pages, references],
  );

  /** The links other pages have to a block of this page — a group, or a
   *  paragraph — at its left. */
  const blockLinksOf = useCallback(
    (id: string): BlockReference[] =>
      tree.by_id[id] ? blockLinksTo(references, ownerOf(id), id) : [],
    [ownerOf, references, tree],
  );
  /** Who links to a block of this page, drawn at its left: every page by
   *  name, one to a line, to go to. */
  const backlinkNames = (id: string): ReactNode => {
    const linking = blockLinksOf(id);
    return linking.length ? (
      <BacklinkNames
        references={linking}
        pages={pages}
        describe={describeMention}
        onOpen={openParagraph}
      />
    ) : undefined;
  };

  /** What a page drawn here is called: as it is everywhere it is listed. */
  const nameOf = useCallback(
    (id: string) => (pages[id] ? nameShown(pages[id], describeMention) : t("Untitled")),
    [describeMention, pages, t],
  );

  /** A group folded to its name, or unfolded: for everyone, as a sub-page
   *  folds onto its row. */
  const foldGroup = (node: Block, folded: boolean) => {
    if (readOnly) return;
    execute(updateBlockFields(tree, node.id, { folded: folded || undefined }));
  };

  /** What a group goes by: its name, or its first line with words. */
  const groupName = (node: Block): string => {
    if (node.name) return node.name;
    for (const line of blocksInOrder(tree, node.id)) {
      const words = inlineReadableText(line.content, describeMention).trim();
      if (words) return words;
    }
    return t("Group");
  };

  /** Where a block drawn here is shown in other pages: each paragraph whose
   *  link to it is shown. */
  const mountsOf = useCallback(
    (pageId: string): BlockReference[] =>
      (references.get(pageId) ?? []).filter((reference) => {
        if (reference.pageId === ownerOf(pageId)) return false;
        const paragraph = pages[reference.pageId]?.block_tree.by_id[reference.paragraphId];
        return Boolean(
          paragraph?.content.some(
            (run) =>
              run.mention?.kind === "page" &&
              run.mention.page_id === pageId &&
              run.mention.expanded,
          ),
        );
      }),
    [ownerOf, pages, references],
  );

  /** Takes a block drawn here off this page while another page shows it: it
   *  goes to live there, standing on its own row where it was shown, so no
   *  page loses it — and every link to it still finds it. */
  const rehomeBlock = useCallback(
    (blockId: string) => {
      const mount = mountsOf(blockId)[0];
      const target = mount ? pages[mount.pageId] : undefined;
      const paragraph = mount ? target?.block_tree.by_id[mount.paragraphId] : undefined;
      if (!mount || !target || !paragraph) return;
      const shownLink = mountedLink(paragraph.content);
      const whole = shownLink?.kind === "page" && shownLink.page_id === blockId;
      const siblings = orderedBlocks(target.block_tree, paragraph.parent_id);
      const next = siblings[siblings.findIndex((block) => block.id === paragraph.id) + 1];
      const row = pageLine(createId("block"), blockId, {
        expanded: true,
        parent_id: paragraph.parent_id,
        order: whole
          ? paragraph.order
          : blockOrderBetween(target.block_tree, paragraph.parent_id, paragraph.id, next?.id),
      });
      const offset = paragraph.content.findIndex(
        (run) => run.mention?.kind === "page" && run.mention.page_id === blockId,
      );
      const at = paragraph.content
        .slice(0, Math.max(0, offset))
        .reduce((sum, run) => sum + run.text.length, 0);
      // The line that stood for it there was the block; words around its link
      // stay, the link folded to a plain link to the block below it.
      const mutations: BlockMutation[] = whole
        ? [
            { action: "delete", blockId: paragraph.id },
            { action: "put", block: row },
          ]
        : [
            {
              action: "put",
              block: {
                ...paragraph,
                content: updateMentionAt(paragraph.content, at, (mention) =>
                  mention.kind === "page" ? { kind: "page", page_id: mention.page_id } : mention,
                ),
              },
            },
            { action: "put", block: row },
          ];
      execute(deleteBlocks(tree, [blockId], createId("block")), undefined, { cut: [blockId] });
      movePage(blockId, target.id);
      applyBlockMutations(target.id, mutations);
      toast(
        t("Removed from this page. it stays in {name}", { name: nameShown(target) }),
        "success",
      );
    },
    [applyBlockMutations, execute, mountsOf, movePage, pages, toast, tree],
  );

  /** Opens a page on one of its paragraphs — where a backlink was written:
   *  landed on here, when it is on screen here, or beside the page, in the
   *  side peek, landed on there. */
  const openParagraph = useCallback(
    (reference: BlockReference) => {
      // On screen here: the page being read, or a block drawn in it.
      const onScreen =
        reference.pageId === here || (!embed && composite.sources.has(reference.pageId));
      requestLanding(onScreen ? here : reference.pageId, reference.paragraphId);
      if (!onScreen) openPeek(reference.pageId);
      // Heard by the page where it lands, when it is open already — the side
      // peek on that page too.
      window.dispatchEvent(new Event(LAND_EVENT));
    },
    [composite, embed, here, openPeek],
  );

  /* A mention opens what it names, the way a link does — beside the page, in
     the side peek. */
  const openMentionedPage = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (event.button !== 0 || event.shiftKey) return;
      const anchor = (event.target as Element | null)?.closest<HTMLAnchorElement>(
        ".block__editable a[href]",
      );
      if (anchor && anchor.closest(".blocks") === event.currentTarget) {
        if (window.getSelection()?.isCollapsed === false) return;
        event.preventDefault();
        followHref(
          anchor.getAttribute("href") ?? "",
          event.metaKey || event.ctrlKey,
          (href, full) => {
            const target = linkedPageId(href, pagesRef.current);
            if (!target) return;
            // A link to a paragraph lands on it: here, when its page is this one.
            const paragraph = linkedParagraphId(href);
            if (paragraph && target === here) {
              openParagraph({ pageId: target, paragraphId: paragraph });
              return;
            }
            if (paragraph) requestLanding(target, paragraph);
            followLink(target, full);
          },
        );
        return;
      }
      const token = (event.target as Element | null)?.closest<HTMLElement>(
        ".mention[data-mention]",
      );
      // A block shown in place has an editor of its own, which answers for it.
      if (!token || token.closest(".blocks") !== event.currentTarget) return;
      const pageId = token.dataset.page;
      const kind = token.dataset.mention;
      // A web page's mention opens the page, as its words would.
      if (kind === "link") {
        event.preventDefault();
        followHref(token.dataset.href ?? "", true);
        return;
      }
      // A picture opens to be looked at — or, when its upload failed, tries
      // it again.
      if (kind === "image") {
        const mention = mentionFromAttributes(
          (name) => token.getAttribute(`data-${name}`) ?? undefined,
        );
        if (mention?.kind !== "image") return;
        if (token.dataset.upload === "failed") retries.current.get(mention.file.path)?.();
        else setViewing(mention.file);
        return;
      }
      // A link to a paragraph lands on it: here, when its page is on screen
      // here; ⌘-click opens its page full, landed on it.
      const paragraph = token.dataset.block;
      if (kind === "page" && pageId && paragraph && pagesRef.current[pageId]) {
        event.preventDefault();
        if (event.metaKey || event.ctrlKey) {
          requestLanding(pageId, paragraph);
          followLink(pageId, true);
        } else {
          openParagraph({ pageId, paragraphId: paragraph });
        }
        return;
      }
      if (kind === "page" && narrowedWikiLinks) {
        const state = token.dataset.state;
        if (state === "trashed" || state === "missing") {
          event.preventDefault();
          wikiLinks?.onClickMissingLink?.({
            pageId: pageId ?? "",
            label: token.dataset.label ?? "",
            state,
          });
          return;
        }
        const targetPage = pageId ? pagesRef.current[pageId] : undefined;
        if (!pageId || !targetPage || targetPage.archived) {
          event.preventDefault();
          return;
        }
        event.preventDefault();
        if (wikiLinks?.onOpenLinkedPage) {
          wikiLinks.onOpenLinkedPage(pageId, { split: event.metaKey || event.ctrlKey });
        } else {
          selectPage(pageId);
        }
        return;
      }
      // The mark before a link to a page shows it here, or folds it; the words
      // take you to it.
      if (kind === "page") {
        const bounds = token.getBoundingClientRect();
        const triangle = parseFloat(getComputedStyle(token).fontSize) * 1.15;
        // A line that is nothing but the link has its row's mark before it;
        // its name, all of it, opens what it names.
        if (
          !readOnly &&
          !token.dataset.state &&
          !token.closest(".is-link-line") &&
          event.clientX - bounds.left <= triangle
        ) {
          event.preventDefault();
          if (toggleShownAt(token)) return;
        }
      }
      if (!pageId || !pagesRef.current[pageId]) return;
      event.preventDefault();
      followLink(pageId, event.metaKey || event.ctrlKey);
    },
    [
      followLink,
      here,
      narrowedWikiLinks,
      openParagraph,
      readOnly,
      retries,
      selectPage,
      setViewing,
      toggleShownAt,
      wikiLinks,
    ],
  );

  /* Shift+click selects blocks: from the selected ones, or from the block that
     has the caret, to the one clicked. */
  const onBlocksMouseDown = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!event.shiftKey || event.button !== 0 || readOnly) return;
      const target = event.target as Element;
      if (target.closest(".blocks") !== event.currentTarget) return;
      const clicked = target.closest<HTMLElement>("[data-block-id]")?.dataset.blockId;
      if (!clicked || target.closest(".page-frame__mark, .page-frame__refs")) return;
      const caretRow = document.activeElement?.closest<HTMLElement>(".blocks [data-block-id]");
      const from =
        blockSelection?.anchor ??
        (caretRow && blocksRef.current?.contains(caretRow) ? caretRow.dataset.blockId : undefined);
      // Shift+click inside the block with the caret is the browser's: it grows
      // the text selection.
      if (!from || (from === clicked && !blockSelection)) return;
      event.preventDefault();
      selectBlocks(from, clicked);
    },
    [blockSelection, readOnly, selectBlocks],
  );

  const clearBlockSelection = useCallback(() => setBlockSelection(null), []);
  const { marquee, marqueeStart, marqueeDragged, beginMarquee } = useMarquee({
    readOnly,
    articleRef,
    blocksRef,
    selectBlocks,
    clearSelection: clearBlockSelection,
  });

  /* Asked to land on a paragraph or a block — a backlink, "Open in" a block's
     page — the page scrolls to it and it flashes, the way Notion lands you on
     one. A block folded away is its row there, so that is where it lands. */
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the browser interaction in sync with the active editor view.
  useEffect(() => {
    // A page whose lines are still being read draws none yet: what lands on
    // it waits until they are drawn, rather than being taken and lost.
    if (embed || page.body_unread) return;
    const drawnAs = (id: string): string | null => {
      if (tree.by_id[id]) return id;
      const row = Object.values(tree.by_id).find((block) => lineLink(block)?.page_id === id);
      return row?.id ?? null;
    };
    const land = () => {
      const asked = takeLanding(page.id, (id) => drawnAs(id) !== null);
      const blockId = asked ? drawnAs(asked) : null;
      if (!blockId) return;
      // A line inside items this reader folded opens them to be seen.
      const holders: string[] = [];
      for (
        let at = tree.by_id[blockId]?.parent_id;
        at && !holders.includes(at);
        at = tree.by_id[at]?.parent_id
      )
        holders.push(at);
      for (const id of holders) unfold(ownerOf(id), [id]);
      window.requestAnimationFrame(() =>
        window.requestAnimationFrame(() => {
          const container = blocksRef.current;
          const row =
            rowsWithin(container).find((item) => item.dataset.blockId === blockId) ??
            container?.querySelector<HTMLElement>(`[data-frame-of="${CSS.escape(blockId)}"]`);
          if (!row) return;
          row.scrollIntoView({
            block: row.offsetHeight > window.innerHeight / 2 ? "start" : "center",
          });
          // A timer, not animationend: with reduced motion the flash is a
          // steady tint that never animates, and it still has to go.
          row.classList.add("is-flash");
          window.setTimeout(() => row.classList.remove("is-flash"), 1800);
        }),
      );
    };
    land();
    window.addEventListener(LAND_EVENT, land);
    return () => window.removeEventListener(LAND_EVENT, land);
  }, [embed, page.body_unread, page.id, tree]);

  /* Undo and redo close the menus opened on the text as it was: a slash menu
     left open over text that undo took away would strip the wrong letters. */
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to native editor events for the lifetime of the view.
  useEffect(() => {
    window.addEventListener(HISTORY_REPLAY_EVENT, closeMenus);
    return () => window.removeEventListener(HISTORY_REPLAY_EVENT, closeMenus);
  }, [closeMenus]);

  /* Undo puts a block selection back the way it puts a caret back. */
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to native editor events for the lifetime of the view.
  useEffect(() => {
    const root = blocksRef.current;
    if (!root || readOnly) return;
    const onSelect = (event: Event) => {
      const ids =
        event instanceof CustomEvent && Array.isArray(event.detail)
          ? event.detail.filter((id): id is string => typeof id === "string")
          : [];
      const last = ids.at(-1);
      if (ids[0] && last) setBlockSelection({ anchor: ids[0], focus: last });
    };
    root.addEventListener(SELECT_BLOCK_EVENT, onSelect);
    return () => root.removeEventListener(SELECT_BLOCK_EVENT, onSelect);
  }, [readOnly]);

  /* ── Blocks: paragraphs grouped by hand ────────────────────────────── */

  /** Draws the eye to a block for a moment, once it is drawn. */
  const flashFrame = useCallback((id: string) => {
    window.requestAnimationFrame(() =>
      window.requestAnimationFrame(() => {
        const frame = blocksRef.current?.querySelector<HTMLElement>(
          `[data-frame-of="${CSS.escape(id)}"]`,
        );
        if (!frame) return;
        frame.classList.add("is-flash");
        window.setTimeout(() => frame.classList.remove("is-flash"), 1800);
      }),
    );
  }, []);

  /** Gathers the paragraphs `ids` touch into a group and says which it is —
   *  the one they already are, when they are exactly one. Text that was
   *  selected across them stays selected. */
  const makeBlock = useCallback(
    (ids: readonly string[], ranges?: BlockTextRange[]): string | null => {
      const result = groupFromBlocks(tree, ids, createId("block"));
      if (!result) return null;
      if (result.transaction) {
        if (ranges?.length) pendingTextSelection.current = { ranges, forceIds: [] };
        execute(result.transaction);
      }
      flashFrame(result.groupId);
      return result.groupId;
    },
    [execute, flashFrame, tree],
  );

  const copyPageLink = useCopyPageLink();

  /** What the block menu's foot says of the paragraphs: how many words, and,
   *  for one, when it was last written and by whom. */
  const blockMenuFooter = (ids: readonly string[]): BlockMenuFooter => {
    const words = ids.reduce(
      (sum, id) =>
        sum + (inlinePlainText(tree.by_id[id]?.content ?? []).match(/\S+/g)?.length ?? 0),
      0,
    );
    const stamp = ids.length === 1 ? workspace?.blockStamp(ownerOf(ids[0]!), ids[0]!) : null;
    if (!stamp) return { words };
    const me = platform?.bootstrap.user;
    const member = Object.values(rosters)
      .flatMap((space) => space.members)
      .find((one) => one.id === stamp.by);
    const by =
      stamp.by && me?.id === stamp.by ? me.displayName : member ? personName(member) : null;
    return { words, edited: { at: stamp.at, by } };
  };

  /** A block's grip picks the whole block up; the block itself is what the
   *  pointer carries. */
  const startFrameDrag = useCallback((id: string, event: DragEvent<HTMLButtonElement>) => {
    // A card is carried as itself, a block in the page as its frame.
    const frame = event.currentTarget.closest<HTMLElement>(".gallery__card, .page-frame");
    if (frame) event.dataTransfer.setDragImage(frame, 12, 12);
    event.dataTransfer.effectAllowed = "move";
    setBlockSelection(null);
    setDragIds([id]);
  }, []);

  const endDrag = useCallback(() => {
    setDragIds(null);
    setDrop(null);
  }, []);

  /* ── Drag and drop ──────────────────────────────────────────────────── */

  const blockMove = useRef<{
    x: number;
    y: number;
    pointerId: number;
    pointerType: string;
    ready: boolean;
    holdTimer?: number | undefined;
    ids?: string[] | undefined;
  } | null>(null);
  const clearBlockMove = () => {
    if (blockMove.current?.holdTimer !== undefined) {
      window.clearTimeout(blockMove.current.holdTimer);
    }
    blockMove.current = null;
  };
  const beginBlockMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = event.target as Element | null;
    const row = target?.closest<HTMLElement>("[data-block-id]");
    const id = row?.dataset.blockId ?? "";
    if (
      readOnly ||
      event.button !== 0 ||
      event.shiftKey ||
      !row ||
      row.closest(".blocks") !== blocksRef.current
    )
      return;
    if (target?.closest(".block__handle") || !selectedSet.has(id)) return;
    clearBlockMove();
    const isTouch = event.pointerType === "touch";
    const gesture: NonNullable<typeof blockMove.current> = {
      x: event.clientX,
      y: event.clientY,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      ready: !isTouch,
    };
    if (isTouch) {
      gesture.holdTimer = window.setTimeout(() => {
        if (blockMove.current === gesture) {
          gesture.ready = true;
        }
      }, 260);
    }
    blockMove.current = gesture;
  };
  const pressRow = (block: Block, event: ReactPointerEvent<HTMLButtonElement>) => {
    if (readOnly || event.button !== 0) return;
    clearBlockMove();
    const selected = moveContext.current.selectedIds;
    const ids = selected.includes(block.id) && selected.length > 1 ? [...selected] : [block.id];
    blockMove.current = {
      x: event.clientX,
      y: event.clientY,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      ready: true,
      ids,
    };
  };
  const moveContext = useRef({
    tree,
    selectedIds,
    blockSelection,
    executeOnBlocks,
    selectBlocks,
    galleryParent: (_id: string): string | null | undefined => undefined,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useLayoutEffect(() => {
    moveContext.current = {
      tree,
      selectedIds,
      blockSelection,
      executeOnBlocks,
      selectBlocks,
      galleryParent,
    };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const gesture = blockMove.current;
      const root = blocksRef.current;
      if (!gesture || !root || event.pointerId !== gesture.pointerId) return;
      const isTouch = gesture.pointerType === "touch";
      if (!isTouch && !(event.buttons & 1)) return;
      const distance = Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y);
      if (!gesture.ready) {
        if (distance > 8) clearBlockMove();
        return;
      }
      if (distance < (isTouch ? 6 : 4)) return;
      clearBlockMove();
      if (event.cancelable) event.preventDefault();
      const {
        tree: current,
        selectedIds,
        blockSelection: selection,
        selectBlocks: select,
      } = moveContext.current;
      const ids = gesture.ids ?? [...selectedIds];
      // What moves is selected, and keeps the keys: a press in a block's
      // words put a caret there.
      if (selection && !gesture.ids) select(selection.anchor, selection.focus);
      const carried = new Set(
        ids.flatMap((id) => [id, ...descendantsOf(current, id).map((block) => block.id)]),
      );
      const rows = rowsWithin(root).filter((row) => carried.has(row.dataset.blockId ?? ""));
      const first = rows[0]?.querySelector<HTMLElement>(
        ":scope > :is(.block__content, .mount, .db-frame, .gallery__open)",
      );
      if (!first) return;
      carry(
        {
          root,
          grab: { x: gesture.x, y: gesture.y },
          carried: rows,
          width: Math.min(first.getBoundingClientRect().width, 420),
          draw: (copy) => {
            copy.classList.add("carry-copy--lines");
            const shown = first.cloneNode(true) as HTMLElement;
            shown
              .querySelectorAll("[contenteditable]")
              .forEach((node) => node.removeAttribute("contenteditable"));
            copy.append(shown);
            const more = ids.length - 1;
            if (more > 0) {
              const count = copy.ownerDocument.createElement("span");
              count.className = "carry-copy__count";
              count.textContent = `+${more}`;
              copy.append(count);
            }
          },
          spotAt: (x, y) => {
            // Over a gallery: the gap between two of its cards, as a grid
            // takes them (drop-spot.ts).
            const inGallery = galleryLandingAt(root, x, y);
            if (inGallery !== undefined)
              return inGallery && !carried.has(inGallery.blockId) ? inGallery : null;
            const row = rowNear(root, y, (candidate) => "carried" in candidate.dataset);
            const target = row
              ? moveContext.current.tree.by_id[row.dataset.blockId ?? ""]
              : undefined;
            if (!row || !target || carried.has(target.id)) return null;
            const edge = dropEdge(target, row.getBoundingClientRect(), x, y);
            return {
              kind: "line",
              blockId: target.id,
              edge: edge === "above" ? "before" : "after",
              ...(edge === "inside" ? { inside: true } : {}),
            };
          },
          land: (spot) => {
            if (spot.kind !== "line") return;
            const { tree: now, executeOnBlocks: run } = moveContext.current;
            const into = spot.inside ? moveContext.current.galleryParent(spot.blockId) : undefined;
            if (into !== undefined) {
              run(moveIntoGallery(now, ids, into));
              return;
            }
            run(
              moveBlocks(now, ids, {
                id: spot.blockId,
                edge: spot.edge === "before" ? "above" : spot.inside ? "inside" : "below",
              }),
            );
          },
        },
        event,
      );
    };
    const finish = () => {
      clearBlockMove();
    };
    document.addEventListener("pointermove", onMove, { passive: false });
    document.addEventListener("pointerup", finish);
    document.addEventListener("pointercancel", finish);
    window.addEventListener("blur", finish);
    return () => {
      clearBlockMove();
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", finish);
      document.removeEventListener("pointercancel", finish);
      window.removeEventListener("blur", finish);
    };
  }, []);

  /* Files from the desktop land as a carried picture does (drop-spot.ts):
     pictures among the words or on a line of their own, any other file on a
     line of its own — where they would land marked as they move. */
  const fileSpot = useRef<Spot | null>(null);
  const overFiles = useCallback(
    (event: DragEvent<HTMLElement>) => {
      const root = blocksRef.current;
      if (readOnly || !root || !event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      const items = [...event.dataTransfer.items].filter((item) => item.kind === "file");
      const pictures = items.length > 0 && items.every((item) => isImageType(item.type));
      const spot = landingAt(root, event.clientX, event.clientY, pictures);
      if (sameSpot(spot, fileSpot.current)) return;
      fileSpot.current = spot;
      showMarker(root, spot);
    },
    [readOnly],
  );
  const leaveFiles = useCallback(() => {
    fileSpot.current = null;
    if (blocksRef.current) hideMarker(blocksRef.current);
  }, []);

  const onDragOver = useCallback(
    (target: Block, event: DragEvent<HTMLDivElement>) => {
      if (!dragIds) {
        overFiles(event);
        return;
      }
      if (dragging.has(target.id)) return;
      event.preventDefault();
      const bounds = event.currentTarget.getBoundingClientRect();
      // A gallery's card takes what lands before or after it across its row.
      const card = event.currentTarget.classList.contains("gallery__card");
      setDrop({
        id: target.id,
        edge: card
          ? event.clientX < bounds.left + bounds.width / 2
            ? "above"
            : "below"
          : dropEdge(target, bounds, event.clientX, event.clientY),
      });
    },
    [dragIds, dragging, overFiles],
  );

  /* A block carried over a gallery, between its cards or into one with
     none: where the grid takes it (drop-spot.ts). */
  const overGallery = useCallback(
    (event: DragEvent<HTMLElement>) => {
      const root = blocksRef.current;
      if (!dragIds) {
        overFiles(event);
        return;
      }
      const spot = root ? galleryLandingAt(root, event.clientX, event.clientY) : null;
      if (!spot || dragging.has(spot.blockId)) return;
      event.preventDefault();
      setDrop({
        id: spot.blockId,
        edge: spot.inside ? "inside" : spot.edge === "before" ? "above" : "below",
      });
    },
    [dragIds, dragging, overFiles],
  );

  const onGapDragOver = useCallback(
    (event: DragEvent<HTMLElement>) => {
      if (!dragIds || event.defaultPrevented || !blocksRef.current) return;
      // The page's items as drawn — lines, and frames around theirs — from the
      // top: the one the pointer is in is gone into, else the nearest takes it
      // above or below, a frame as a whole.
      const itemsOf = (container: Element) =>
        [...container.children].filter(
          (child): child is HTMLElement =>
            child instanceof HTMLElement &&
            (child.matches(".block[data-block-id]") || child.matches(".page-frame[data-frame-of]")),
        );
      const idOf = (item: HTMLElement) => item.dataset.blockId ?? item.dataset.frameOf!;
      let items = itemsOf(blocksRef.current);
      for (;;) {
        const inside = items.find((item) => {
          const bounds = item.getBoundingClientRect();
          return event.clientY >= bounds.top && event.clientY <= bounds.bottom;
        });
        if (!inside?.matches(".page-frame")) break;
        items = itemsOf(inside);
      }
      let near: { id: string; edge: "above" | "below"; distance: number } | null = null;
      for (const item of items) {
        if (dragging.has(idOf(item))) continue;
        const bounds = item.getBoundingClientRect();
        const edge = event.clientY < bounds.top + bounds.height / 2 ? "above" : "below";
        const distance =
          event.clientY < bounds.top
            ? bounds.top - event.clientY
            : Math.max(0, event.clientY - bounds.bottom);
        if (!near || distance < near.distance) near = { id: idOf(item), edge, distance };
      }
      if (!near) return;
      event.preventDefault();
      if (drop?.id !== near.id || drop.edge !== near.edge)
        setDrop({ id: near.id, edge: near.edge });
    },
    [dragIds, dragging, drop],
  );

  /* A drag carries the selected blocks when it starts on one of them, all
     together; otherwise the one block whose handle was taken. */
  const onDrop = useCallback(
    (event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      const moving = dragIds;
      const target = drop;
      setDragIds(null);
      setDrop(null);
      if (!moving) {
        const files = [...event.dataTransfer.files];
        const spot = fileSpot.current;
        leaveFiles();
        if (!spot || !files.length) return;
        // Into a gallery with no card yet: where its "+" puts them.
        const parent =
          spot.kind === "line" && spot.inside ? galleryParent(spot.blockId) : undefined;
        const into = parent !== undefined ? galleryEnd(tree, parent) : null;
        void placeFiles(
          files,
          into ??
            (spot.kind === "words"
              ? { kind: "words", blockId: spot.blockId, start: spot.offset, end: spot.offset }
              : {
                  kind: "line",
                  blockId: spot.blockId,
                  edge: spot.edge,
                  ...(spot.inside ? { inside: true } : {}),
                }),
        );
        return;
      }
      if (!target) return;
      const parent = target.edge === "inside" ? galleryParent(target.id) : undefined;
      executeOnBlocks(
        parent !== undefined
          ? moveIntoGallery(tree, moving, parent)
          : moveBlocks(tree, moving, target),
      );
    },
    [dragIds, drop, executeOnBlocks, galleryParent, leaveFiles, placeFiles, tree],
  );

  /* ── What rows ask of the editor ───────────────────────────────────── */

  const writeTable = useCallback(
    (block: Block, writes: readonly TableWrite[]): boolean => {
      if (readOnly || !platform || !writes.length) return false;
      const live = workspace?.state.pages ?? pages;
      const owner = ownerOf(block.id);
      const stored = live[owner]?.block_tree.by_id[block.id];
      if (stored?.kind !== "table") return false;
      const before = stored.table ?? normalizeSimpleTable(undefined);
      const size = tableBytes(applyTableWrites(before, writes));
      if (size > TABLE_BYTE_BUDGET && size > tableBytes(before)) {
        toast(t("This table is full. turn it into a database to keep adding to it."), "error");
        return false;
      }
      const base = ["pages", owner, "block_tree", "by_id", block.id, "table"];
      const mutations: WorkspaceMutation[] = writes.map((item): WorkspaceMutation => {
        if (item.kind === "row") {
          return item.row
            ? { type: "set", path: [...base, "rows", item.rowId], value: item.row }
            : { type: "delete", path: [...base, "rows", item.rowId] };
        }
        if (item.kind === "columns")
          return { type: "set", path: [...base, "columns"], value: item.columns };
        return item.on
          ? { type: "set", path: [...base, item.which], value: true }
          : { type: "delete", path: [...base, item.which] };
      });
      commitWrites([
        ...mutations,
        { type: "set", path: ["pages", owner, "updated_at"], value: new Date().toISOString() },
        {
          type: "set",
          path: ["pages", owner, "updated_by"],
          value: platform.bootstrap.user.displayName,
        },
      ]);
      return true;
    },
    [commitWrites, ownerOf, pages, platform, readOnly, toast, workspace],
  );

  const rowHandlers = useRef<Omit<BlockActions, "describeMention"> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useLayoutEffect(() => {
    rowHandlers.current = {
      /* Notion's "+": an empty line takes the menu itself; any other gets a
         new line. below, or above with Alt. holding the "/" that opens it,
         so what is typed next narrows the menu as it would after a "/". */
      add: (block, anchor, above) => {
        const opened: InlineContent = [{ text: "/" }];
        let id = block.id;
        if (block.kind === "text" && !inlinePlainText(block.content)) {
          execute(updateBlockContent(tree, block.id, opened), { id, start: 1, force: true });
        } else {
          id = createId("block");
          const inserted = (above ? insertBlockBefore : insertBlockAfter)(tree, block.id, id);
          if (!inserted) return;
          execute(
            {
              ...inserted,
              mutations: inserted.mutations.map((mutation) =>
                mutation.action === "put" && mutation.block.id === id
                  ? { ...mutation, block: { ...mutation.block, content: opened } }
                  : mutation,
              ),
            },
            { id, start: 1, force: true },
          );
        }
        setSlash({ blockId: id, from: 0, query: "", anchor });
        setSlashIndex(0);
        // The menu hangs under the line it opened on — as after a typed "/" —
        // so what is typed into it is seen; placed once that line is drawn.
        requestAnimationFrame(() => {
          const line = editableWithin(blocksRef.current, id);
          if (line)
            setSlash((current) =>
              current?.blockId === id ? { ...current, anchor: rectOf(line) } : current,
            );
        });
      },
      dragOver: onDragOver,
      drop: onDrop,
      toggleCheck: (block) =>
        execute(updateBlockFields(tree, block.id, { checked: !block.checked })),
      // A caret in what folds away comes up to the line that folds.
      toggleFold: (block) => {
        const folding = !foldedLines.has(block.id);
        const caretIn =
          document.activeElement?.closest<HTMLElement>("[data-block-id]")?.dataset.blockId;
        if (folding) fold(ownerOf(block.id), block.id);
        else unfold(ownerOf(block.id), [block.id]);
        if (
          folding &&
          caretIn &&
          descendantsOf(tree, block.id).some((line) => line.id === caretIn)
        ) {
          const line = editableWithin(blocksRef.current, block.id);
          if (line) focusAtEnd(line);
        }
      },
      openBacklinks: (pageId, anchor) => setBacklinksFor({ id: pageId, anchor }),
      toggleLink: (block) =>
        setShown(
          { line: block.id, at: soleLinkOffset(block.content) },
          !soleLink(block.content)?.expanded,
        ),
      openLinkMenu: (block, anchor) => setPageMenu({ from: "link", blockId: block.id, anchor }),
      rowPress: pressRow,
      // A line's handle pressed: its menu — or, the line being one of
      // several selected, theirs, as Notion's ⋮⋮ does.
      openBlockMenu: (block, anchor) => {
        if (selectedSet.has(block.id) && selectedIds.length > 1) {
          setBlockMenu({ ids: [...selectedIds], anchor });
          return;
        }
        selectBlocks(block.id);
        setBlockMenu({ ids: [block.id], anchor });
      },
      openLinkedPage: (pageId, full) => followLink(pageId, full),
      setLanguage: (block, language) => {
        rememberCodeLanguage(language);
        execute(updateBlockFields(tree, block.id, { language }));
      },
      copyCode: (block) => {
        void navigator.clipboard
          .writeText(inlinePlainText(block.content))
          .then(() => toast(t("Code copied"), "success"))
          .catch(() => toast(t("Could not copy that code"), "error"));
      },
      change: onBlockChange,
      keyDown: onBlockKeyDown,
      beforeInput: onBlockBeforeInput,
      paste: onBlockPaste,
      pickIcon: (block, anchor) => setPicker({ kind: "callout", blockId: block.id, anchor }),
      showFile: (file, which) => (platform ? showFile(platform.files, file, which) : notShown()),
      pickFile,
      downloadFile: (block) => {
        const file = normalizeStoredFile(block.file);
        if (!file || !platform) return;
        void downloadFile(platform.files, file).catch(() =>
          toast(t("Could not download that file"), "error"),
        );
      },
      retryUpload: (block) => retries.current.get(block.id)?.(),
      writeTable,
      /* Out of a table's first row upward, or its last downward: the line
         there takes the caret — past the table's end with nothing after it,
         a new one. */
      leaveTable: (block, direction, x) => {
        caretX.current = x;
        const next = nextEditable(block.id, direction);
        if (next) {
          placeCaretNear(next, x, direction === 1 ? "top" : "bottom");
          return;
        }
        if (direction === 1 && !readOnly) {
          const id = createId("block");
          execute(insertBlockAfter(tree, block.id, id), { id, start: 0, force: true });
          return;
        }
        embed?.mount?.caretOut(direction, x);
      },
      selectTable: (block) => selectBlocks(block.id),
      /* A card's words, read from its provider once and kept on the card as
         bookkeeping — never a step of undo — unless the card has moved on
         meanwhile: deleted, undone, pointed elsewhere, read already. */
    };
  });
  const actions = useMemo<BlockActions>(
    () => ({
      ...forwarded(rowHandlers, ROW_ACTIONS),
      showFile: (file, which) => rowHandlers.current?.showFile(file, which) ?? notShown(),
      writeTable: (block, writes) => rowHandlers.current?.writeTable(block, writes) ?? false,
      describeMention,
    }),
    [describeMention],
  );

  const galleryHandlers = useRef<Pick<
    GalleryActions,
    "openCard" | "openGroup" | "retryUpload"
  > | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useLayoutEffect(() => {
    galleryHandlers.current = {
      openCard: (block) => {
        const shape = cardShape(block, describeMention);
        if (shape.kind === "picture" || (shape.kind === "file" && isVideoType(shape.file.type))) {
          const media = galleryMedia(tree, block.parent_id, describeMention);
          const index = Math.max(
            0,
            media.findIndex((item) => item.blockId === block.id),
          );
          setBrowsing({
            files: media.length ? media.map((item) => item.file) : [shape.file],
            index: media.length ? index : 0,
          });
        } else if (shape.kind === "file") {
          actions.downloadFile(block);
        } else if (shape.kind === "web") {
          window.open(shape.url, "_blank", "noopener,noreferrer");
        } else if (shape.kind === "page") {
          followLink(shape.pageId);
        } else if (!readOnly) {
          selectBlocks(block.id);
        }
      },
      openGroup: (group) => setPeekGroup(group.id),
      // A picture waits to be tried again by its file, a file by its line.
      retryUpload: (block) => {
        const shape = cardShape(block, describeMention);
        const key = shape.kind === "picture" && block.kind !== "file" ? shape.file.path : block.id;
        retries.current.get(key)?.();
      },
    };
  });
  const galleryActions = useMemo<GalleryActions>(
    () => ({
      ...forwarded(galleryHandlers, { openCard: true, openGroup: true, retryUpload: true }),
      showFile: actions.showFile,
      rowPress: actions.rowPress,
      openBlockMenu: actions.openBlockMenu,
      dragOver: actions.dragOver,
      drop: actions.drop,
      describeMention,
    }),
    [actions, describeMention],
  );

  /* ── Page head ──────────────────────────────────────────────────────── */

  const cover = useMemo(() => pageCover(page), [page.cover, page.cover_image]);
  const titleContent = useMemo(() => pageTitleContent(page), [page.title, page.title_content]);
  const icon = page.icon;
  const font = pageFont(page);
  const uploadCover = useCallback(
    async (source: File) => {
      if (!platform || readOnly) return;
      if (!isImageType(source.type)) {
        toast(t("A cover is a picture. PNG, JPEG, GIF or WebP."), "error");
        return;
      }
      const refusal = refuseFiles(platform.files, [source]);
      if (refusal) {
        toast(refusal, "error");
        return;
      }
      const pageId = page.id;
      const before = { cover: page.cover, cover_image: page.cover_image };
      let staged: StagedFile;
      try {
        staged = await stageFile(platform.files, source, {
          pageId,
          owner: platform.bootstrap.user.id,
          space: spaceOfPage(pages, pageId),
        });
      } catch {
        toast(t("Could not read that picture"), "error");
        return;
      }
      updatePage(pageId, { cover_image: staged.file, cover: undefined });
      try {
        const stored = await staged.transfer();
        if (stored.preview)
          settleCover({ document: workspace, commitWrites }, pageId, staged.file.path, stored);
      } catch {
        const current = workspace?.state.pages[pageId];
        if (current && normalizeStoredFile(current.cover_image)?.path === staged.file.path) {
          commitWrites(
            (["cover", "cover_image"] as const).map((key) =>
              before[key] === undefined
                ? { type: "delete" as const, path: ["pages", pageId, key] }
                : { type: "set" as const, path: ["pages", pageId, key], value: before[key] },
            ),
            false,
          );
        }
        toast(t("Could not upload that picture"), "error");
      }
    },
    [
      commitWrites,
      page.cover,
      page.cover_image,
      page.id,
      pages,
      platform,
      readOnly,
      toast,
      updatePage,
      workspace,
    ],
  );

  // A cover uploaded before the page was shared moves to where its readers
  // can reach it — the page's own editor sees to it, never a page shown here.
  useHomedCovers(embed || readOnly ? [] : [page], spaceOfPage(pages, page.id));

  // What the words here are set in: this page's font — or, shown inside
  // another page, that page's, which sets the font for everything it shows.
  // A page that holds the default is set in its reader's own (Settings).
  const chosen = embed ? pageFont(pages[embed.topPageId] ?? page) : font;
  const setIn = chosen === "default" ? preferences.font : chosen;
  // The Chinese families are large, so each waits for a page that needs it:
  // Serif's Ming for words set in Serif, Kai for Chinese in an italic run.

  const appendBlock = useCallback(() => {
    if (readOnly) return;
    const last = rows.at(-1);
    if (!last) return;
    if (last.block.kind === "text" && !inlinePlainText(last.block.content)) {
      const element = editableWithin(blocksRef.current, last.block.id);
      if (element) focusAtEnd(element);
      return;
    }
    const end = orderedBlocks(tree).at(-1) ?? last.block;
    execute(insertBlockAfter(tree, end.id, createId("block")));
  }, [execute, readOnly, rows, tree]);

  const mountHandle = (
    row: Block,
    options: {
      locked: boolean;
      whole: boolean;
      removable: boolean;
      toggleLock(): void;
      showAsLink(): void;
      removeHere(): void;
      trash(): void;
    },
  ): MountHandle => ({
    locked: options.locked,
    canChange: !readOnly,
    movable: !readOnly && options.whole,
    removable: options.removable,
    toggleLock: options.toggleLock,
    showAsLink: options.showAsLink,
    removeHere: options.removeHere,
    trash: options.trash,
    moveTo: (anchor) => setMoveTo({ ids: [row.id], anchor }),
    dragStart: (event) => {
      const element = rowsWithin(blocksRef.current).find((item) => item.dataset.blockId === row.id);
      if (element) event.dataTransfer.setDragImage(element, 12, 12);
      event.dataTransfer.effectAllowed = "move";
      setBlockSelection(null);
      setDragIds([row.id]);
    },
    dragEnd: endDrag,
    stepOut: () => execute(insertBlockAfter(tree, row.id, createId("block"))),
    caretOut: (direction, x) => {
      const next = nextEditable(row.id, direction);
      if (!next) return false;
      placeCaretNear(next, x, direction === 1 ? "top" : "bottom");
      return true;
    },
  });

  const mountFrame = (key: string, content: ReactNode) => (
    <div
      key={key}
      className="mount"
      // Its own editor answers for everything inside; nothing reaches this one.
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onCopy={(event) => event.stopPropagation()}
      onCut={(event) => event.stopPropagation()}
      onDragStart={(event) => event.stopPropagation()}
      onDragOver={(event) => event.stopPropagation()}
      onDrop={(event) => event.stopPropagation()}
    >
      {content}
    </div>
  );

  const renderDatabase = (key: string, target: NotePage, handle: MountHandle): ReactNode => (
    <div key={key} className="db-frame">
      <PageFrame
        pageId={target.id}
        name={nameShown(target)}
        depth={0}
        readOnly={!handle.movable}
        locked={handle.locked}
        menuOpen={pageMenu?.from === "database" && pageMenu.key === key}
        dragging={false}
        references={linksOf(target.id).length}
        onMenu={(anchor) =>
          setPageMenu({ from: "database", key, pageId: target.id, anchor, mount: handle })
        }
        onDragStart={handle.dragStart}
        onDragEnd={handle.dragEnd}
        onReferences={(anchor) => setBacklinksFor({ id: target.id, anchor })}
        mark={
          target.icon ? (
            <span className="page-frame__mark-emoji">{target.icon}</span>
          ) : (
            <DatabaseIcon size={16} />
          )
        }
        headKind="database"
        onToggle={handle.showAsLink}
      >
        <InlineDatabase
          databaseId={target.id}
          readOnly={historical || handle.locked || !canEdit(target.id)}
          historical={historical}
        />
      </PageFrame>
    </div>
  );

  const renderPage = (key: string, target: NotePage, handle: MountHandle): ReactNode => {
    if (target.id === here) return null;
    // A database is drawn as the database it is, never as a page's words.
    if (target.kind === "database") return renderDatabase(key, target, handle);
    if (shownPages.includes(target.id))
      return (
        <p key={key} className="mount-note" role="note">
          {t("This page is shown above.")}
        </p>
      );
    return mountFrame(
      key,
      <DocumentEditor
        page={target}
        readOnly={historical || handle.locked || !canEdit(target.id)}
        historical={historical}
        embed={{ topPageId: here, shownPages, mount: handle }}
      />,
    );
  };

  const renderMount = (block: Block, link: ShownLink, at: number, whole: boolean): ReactNode => {
    const handle = mountHandle(block, {
      locked: Boolean(link.locked),
      whole,
      removable: true,
      toggleLock: () => setLocked({ line: block.id, at }, !link.locked),
      showAsLink: () => setShown({ line: block.id, at }, false),
      removeHere: () => removeMount(block, at),
      trash: () => removeMount(block, at, trashWrites(link.page_id)),
    });
    const target = pages[link.page_id];
    return target && !target.archived ? renderPage(`${link.page_id}:${at}`, target, handle) : null;
  };

  /* A paragraph that is nothing but a shown link IS the page or block, in its
     place. One with words around its links keeps its line, and each thing it
     shows follows under it. */
  const renderMounts = (block: Block): { replace?: ReactNode; after?: ReactNode } => {
    if (!block.content.some((run) => run.mention?.kind === "page" && run.mention.expanded))
      return {};
    const whole = mountedLink(block.content);
    if (whole) {
      const at = block.content.findIndex((run) => run.mention);
      const offset = block.content.slice(0, at).reduce((sum, run) => sum + run.text.length, 0);
      const drawn = renderMount(block, whole, offset, true);
      if (drawn) return { replace: drawn };
    }
    const mounts: ReactNode[] = [];
    let offset = 0;
    for (const run of block.content) {
      const at = offset;
      offset += run.text.length;
      if (run.mention?.kind !== "page" || !run.mention.expanded) continue;
      const drawn = renderMount(block, run.mention, at, false);
      if (drawn) mounts.push(drawn);
    }
    return mounts.length ? { after: <div className="mounts">{mounts}</div> } : {};
  };

  const linkLineOf = (block: Block): LinkLine | undefined => {
    if (block.kind !== "text") return undefined;
    const link = soleLink(block.content);
    if (!link || link.expanded) return undefined;
    const view = mentionDescriber(() => pages, undefined, shownPages)(link);
    const target = link.page_id;
    return {
      target,
      label: view.label,
      mark:
        view.icon ||
        (view.glyph === "database" ? <DatabaseIcon size={16} /> : <PageIcon size={16} />),
      count: view.state === "missing" || view.state === "private" ? 0 : linksOf(target).length,
      still: Boolean(view.state),
    };
  };

  const renderRow = (row: Rendered, lineMarks: number, frames: number) => (
    <BlockRow
      key={row.block.id}
      {...renderMounts(row.block)}
      block={row.block}
      depth={row.depth}
      index={row.index}
      foldable={row.foldable}
      folded={row.folded}
      lineMarks={lineMarks}
      frames={frames}
      readOnly={readOnly}
      selected={selectedSet.has(row.block.id)}
      lonely={lonely}
      backlinks={backlinkNames(row.block.id)}
      linkLine={linkLineOf(row.block)}
      dragging={dragging.has(row.block.id)}
      dropEdge={drop?.id === row.block.id ? drop.edge : null}
      upload={uploads[row.block.id]}
      uploadProgress={uploadProgress[row.block.id]}
      slot={
        slash?.blockId === row.block.id ? (
          <Popover
            open
            anchor={slash.anchor}
            placement="bottom-start"
            keepFocus
            onDismiss={() => setSlash(null)}
            closeOnScroll={false}
          >
            <SlashMenu
              commands={commands}
              activeIndex={slashIndex}
              query={slash.query}
              onSelect={(command) => runCommand(row.block, command)}
            />
          </Popover>
        ) : mention?.blockId === row.block.id ? (
          <Popover
            open
            anchor={mention.anchor}
            placement="bottom-start"
            keepFocus
            onDismiss={() => setMention(null)}
            closeOnScroll={false}
          >
            <MentionMenu
              trigger={mention.trigger}
              items={mentionOptions}
              activeIndex={mentionIndex}
              onSelect={(item) => chooseMention(row.block, item)}
              narrowed={narrowedWikiLinks && mention.trigger === "[["}
              query={mention.query}
              onHoverIndex={setMentionIndex}
              labels={wikiLinks?.labels}
            />
          </Popover>
        ) : undefined
      }
      actions={actions}
    />
  );

  const headKindOf = (list: Item[]): string => {
    const first = list[0];
    if (!first) return "text";
    if (first.kind === "frame") return first.node.name ? "title" : headKindOf(first.items);
    const { block } = first.row;
    // A line that is nothing but a link: a row's height.
    if (linkLineOf(block)) return "row";
    return block.kind;
  };

  const renderItems = (list: Item[], opening = 0, base = 0, level = 0): ReactNode[] =>
    list.map((item, index) => {
      const marks = index === 0 ? opening : 0;
      if (item.kind === "row") return renderRow(item.row, marks, level);
      const { node } = item;
      const group = node.kind === "group";
      if (isGallery(node)) return renderGallery(item, level, base);
      return (
        <PageFrame
          key={node.id}
          pageId={node.id}
          name={group ? groupName(node) : nameOf(node.id)}
          depth={item.depth}
          level={level}
          shift={item.depth - base}
          readOnly={readOnly}
          menuOpen={
            pageMenu?.from === (group ? "group" : "block") &&
            "id" in pageMenu &&
            pageMenu.id === node.id
          }
          dragging={dragging.has(node.id)}
          references={group ? 0 : linksOf(node.id).length}
          backlinks={group ? backlinkNames(node.id) : undefined}
          onMenu={(anchor) => setPageMenu({ from: group ? "group" : "block", id: node.id, anchor })}
          onDragStart={(event) => startFrameDrag(node.id, event)}
          onDragEnd={endDrag}
          onReferences={(anchor) => setBacklinksFor({ id: node.id, anchor })}
          mark={
            node.icon ? (
              <span className="page-frame__mark-emoji">{node.icon}</span>
            ) : group ? (
              <GroupIcon size={16} />
            ) : undefined
          }
          // Named, its name is its first line — a page's opens it, as a page
          // shown in another has its title over its words.
          title={
            !node.name ? undefined : group ? (
              <span className="page-frame__title-label">{node.name}</span>
            ) : (
              <button
                type="button"
                className="page-frame__title-open"
                onClick={(event) => {
                  if (!event.shiftKey) followLink(node.id, event.metaKey || event.ctrlKey);
                }}
              >
                <span className="page-frame__title-label">{node.name}</span>
              </button>
            )
          }
          headKind={node.name ? "title" : headKindOf(item.items)}
          folded={item.folded}
          dropEdge={drop?.id === node.id ? drop.edge : null}
          onToggle={
            group ? () => foldGroup(node, !item.folded) : (id) => setShown({ row: id }, false)
          }
        >
          {renderItems(item.items, node.name ? 0 : marks + 1, item.depth, level + 1)}
        </PageFrame>
      );
    });

  /* A gallery: the group's frame — its mark, handle and menu, its name on
     a line of its own, named or not — around a grid of cards, one for each
     paragraph it holds. Folded, it is that line alone. */
  const pictureUpload = (block: Block): UploadState | undefined => {
    if (block.kind === "file") return uploads[block.id];
    const picture = block.content.find((run) => run.mention?.kind === "image")?.mention;
    return picture?.kind === "image" ? pictureUploads[picture.file.path] : undefined;
  };
  /** The "+" at a gallery's end: files picked go after its last card. */
  const addToGallery = (galleryId: string) => {
    const parent = galleryParent(galleryId);
    const landing = parent === undefined ? null : galleryEnd(tree, parent);
    if (landing) pickFiles(landing);
  };
  /** A gallery's cards: a paragraph's, or a block's inside it. */
  const galleryCards = (list: Item[]): ReactNode[] =>
    list.map((card) =>
      card.kind === "row" ? (
        <GalleryCard
          key={card.row.block.id}
          block={card.row.block}
          readOnly={readOnly}
          selected={selectedSet.has(card.row.block.id)}
          dragging={dragging.has(card.row.block.id)}
          dropEdge={drop?.id === card.row.block.id ? drop.edge : null}
          upload={pictureUpload(card.row.block)}
          actions={galleryActions}
        />
      ) : (
        <GroupCard
          key={card.node.id}
          tree={tree}
          group={card.node}
          readOnly={readOnly}
          dragging={dragging.has(card.node.id)}
          dropEdge={drop?.id === card.node.id ? drop.edge : null}
          actions={galleryActions}
          onMenu={(anchor) =>
            setPageMenu({
              from: card.node.kind === "group" ? "group" : "block",
              id: card.node.id,
              anchor,
            })
          }
          onDragStart={(event) => startFrameDrag(card.node.id, event)}
          onDragEnd={endDrag}
          onDragOver={(event) => actions.dragOver(card.node, event)}
          onDrop={actions.drop}
        />
      ),
    );
  /** The grid of a gallery, by its id — a block's, or this page's — with
   *  its "+", taking files and blocks carried over it. */
  const galleryGrid = (galleryId: string, list: Item[]): ReactNode => (
    <GalleryGrid
      galleryId={galleryId}
      onAdd={readOnly ? undefined : () => addToGallery(galleryId)}
      // Between its cards, over it: what a card would take.
      onDragOver={(event) => {
        if (!(event.target as Element).closest(".gallery__card")) overGallery(event);
      }}
      onDrop={(event) => {
        if (!(event.target as Element).closest(".gallery__card")) onDrop(event);
      }}
    >
      {galleryCards(list)}
    </GalleryGrid>
  );
  const renderGallery = (
    item: Extract<Item, { kind: "frame" }>,
    level: number,
    base: number,
  ): ReactNode => {
    const { node } = item;
    // A group, or a page shown in place that is a gallery: each has the menu
    // and mark it has as a list.
    const group = node.kind === "group";
    const label = group ? node.name : nameOf(node.id);
    return (
      <PageFrame
        key={node.id}
        pageId={node.id}
        name={group ? groupName(node) : nameOf(node.id)}
        depth={item.depth}
        level={level}
        shift={item.depth - base}
        readOnly={readOnly}
        menuOpen={
          pageMenu?.from === (group ? "group" : "block") &&
          "id" in pageMenu &&
          pageMenu.id === node.id
        }
        dragging={dragging.has(node.id)}
        references={group ? 0 : linksOf(node.id).length}
        backlinks={group ? backlinkNames(node.id) : undefined}
        onMenu={(anchor) => setPageMenu({ from: group ? "group" : "block", id: node.id, anchor })}
        onDragStart={(event) => startFrameDrag(node.id, event)}
        onDragEnd={endDrag}
        onReferences={(anchor) => setBacklinksFor({ id: node.id, anchor })}
        mark={
          node.icon ? (
            <span className="page-frame__mark-emoji">{node.icon}</span>
          ) : (
            <Images size={16} />
          )
        }
        title={
          group ? (
            <span className={`page-frame__title-label${label ? "" : " is-unnamed"}`}>
              {label || t("Gallery")}
            </span>
          ) : (
            <button
              type="button"
              className="page-frame__title-open"
              onClick={(event) => {
                if (!event.shiftKey) followLink(node.id, event.metaKey || event.ctrlKey);
              }}
            >
              <span className="page-frame__title-label">{label}</span>
            </button>
          )
        }
        headKind="title"
        folded={item.folded}
        dropEdge={drop?.id === node.id ? drop.edge : null}
        onToggle={
          group ? () => foldGroup(node, !item.folded) : (id) => setShown({ row: id }, false)
        }
      >
        {item.folded ? null : galleryGrid(node.id, item.items)}
      </PageFrame>
    );
  };

  // A block opened from a gallery goes by what its card says.
  const peekName =
    peekGroup && tree.by_id[peekGroup]
      ? groupLabel(tree, tree.by_id[peekGroup], describeMention) || t("Group")
      : "";

  const blocksContainer = (
    <div
      ref={holdBlocks}
      className={`blocks${readOnly ? " is-read-only" : ""}`}
      onPointerDown={(event) => {
        beginBlockMove(event);
        beginPointerSelection(event);
      }}
      onMouseDownCapture={(event) => {
        onBlocksMouseDown(event);
        ownPress(event);
      }}
      onCopy={onCopySelection}
      onCut={onCutSelection}
      onClick={openMentionedPage}
      onContextMenu={openPictureMenu}
      onPointerOver={linkHover.onPointerOver}
      onPointerOut={linkHover.onPointerOut}
      onDragLeave={(event) => {
        // Files dragged out of the page again close where they would land.
        if (!dragIds && !event.currentTarget.contains(event.relatedTarget as Node | null))
          leaveFiles();
      }}
      onDragStart={blockTextDrags}
    >
      {/* Shown in another page untitled, its first line is its frame's. */}
      {pageGallery ? galleryGrid(page.id, items) : renderItems(items, embed && !page.title ? 1 : 0)}
      {historical ? null : <RemoteCarets root={blocksElement} />}
      {slash ? (
        <QueryMark
          root={blocksElement}
          blockId={slash.blockId}
          from={slash.from}
          length={slash.query.length + 1}
        />
      ) : null}
    </div>
  );

  /** How a page shown here is shown — locked, folded, taken off this page —
   *  for whoever may change the page around it. */
  const shownActions = (mount: MountHandle): Partial<PageMenuProps> =>
    mount.canChange
      ? {
          locked: mount.locked,
          onLock: mount.toggleLock,
          onFold: mount.showAsLink,
          ...(mount.removable ? { onRemoveHere: mount.removeHere } : {}),
        }
      : {};

  /** What may be done with a page drawn here by its block (`blockId`: the
   *  page itself, or its row): share, name and mark the page; move, copy or
   *  delete the block. */
  const blockActions = (
    pageId: string,
    blockId: string,
    anchor: AnchorRect,
  ): Partial<PageMenuProps> => ({
    onRename: () => setNaming({ id: pageId, anchor }),
    onIcon: () => setPicker({ kind: "icon", pageId, anchor }),
    // A shared page stays where it is shared (`canMovePage`).
    ...(pages[pageId]?.share_space_id
      ? {}
      : { onMoveTo: () => setMoveTo({ ids: [blockId], anchor }) }),
    onDuplicate: () => duplicateSelected([blockId], { select: false }),
    onDelete: () => execute(deleteBlocks(tree, [blockId], createId("block"))),
  });

  /** The page menu's page, its name and what may be done with it, by what it
   *  was opened from — null once that is gone. */
  const pageMenuOf = (
    open: PageMenuOpen,
  ):
    | (Partial<PageMenuProps> & { pageId: string; name: string; group?: boolean | undefined })
    | null => {
    switch (open.from) {
      case "block": {
        // A sub-page shown in place: its menu is a page's, for it drawn here.
        const { id, anchor } = open;
        if (!tree.by_id[id]) return null;
        return {
          pageId: id,
          name: nameOf(id),
          ...(readOnly
            ? {}
            : {
                ...blockActions(id, id, anchor),
                onFold: () => setShown({ row: id }, false),
                ...(pages[id]?.layout === "gallery"
                  ? { onShowAsList: () => updatePage(id, { layout: undefined }) }
                  : { onShowAsGallery: () => updatePage(id, { layout: "gallery" }) }),
                onUngroup: () => execute(ungroup(tree, id)),
                // Shown elsewhere too, it can leave this page and live there.
                ...(mountsOf(id).length ? { onRemoveHere: () => rehomeBlock(id) } : {}),
              }),
        };
      }
      case "group": {
        // A group is a block of this page: named, marked, moved and copied
        // as its lines are — and made a page of its own when it should be one.
        const { id, anchor } = open;
        const node = tree.by_id[id];
        if (node?.kind !== "group") return null;
        return {
          pageId: id,
          name: groupName(node),
          group: true,
          ...(readOnly
            ? {}
            : {
                onRename: () => setNaming({ id, anchor, group: true }),
                onIcon: () => setPicker({ kind: "group", blockId: id, anchor }),
                onMoveTo: () => setMoveTo({ ids: [id], anchor }),
                onDuplicate: () => duplicateSelected([id], { select: false }),
                ...(node.folded
                  ? { onUnfold: () => foldGroup(node, false) }
                  : { onFold: () => foldGroup(node, true) }),
                ...(isGallery(node)
                  ? { onShowAsList: () => execute(setGroupLayout(tree, id, "list")) }
                  : { onShowAsGallery: () => execute(setGroupLayout(tree, id, "gallery")) }),
                onTurnIntoPage: () => {
                  const pageId = createId("page");
                  execute(groupToPage(tree, id, pageId));
                  flashFrame(pageId);
                },
                onUngroup: () => execute(ungroup(tree, id)),
                onDelete: () => execute(deleteBlocks(tree, [id], createId("block"))),
              }),
        };
      }
      case "frame": {
        // Shown here from where it lives, it has the menu it has there —
        // both pages are its parents — with how it is shown here in place of
        // what only the page it lives in can do.
        if (!embed?.mount) return null;
        const { anchor } = open;
        return {
          pageId: page.id,
          name: nameShown(page, describeMention),
          ...(readOnly
            ? {}
            : {
                onRename: () => setNaming({ id: page.id, anchor }),
                onIcon: () => setPicker({ kind: "icon", pageId: page.id, anchor }),
                ...(canTrashPage(page.id)
                  ? {
                      onDelete: () => {
                        archivePage(page.id);
                        toast(t("Moved to trash"), "success");
                      },
                    }
                  : {}),
              }),
          ...shownActions(embed.mount),
        };
      }
      case "link": {
        // A line that is nothing but a link: what it links — to open, copy,
        // count or show here — and taking the line off this page.
        const line = tree.by_id[open.blockId];
        const link = line ? soleLink(line.content) : null;
        if (!line || link?.kind !== "page") return null;
        const at = soleLinkOffset(line.content);
        const view = mentionDescriber(() => pages, undefined, shownPages)(link);
        return {
          pageId: link.page_id,
          name: view.label,
          ...(view.state === "missing" || view.state === "private"
            ? { references: 0, onOpen: undefined }
            : {}),
          onShow: readOnly || view.state ? undefined : () => setShown({ line: line.id, at }, true),
          onRemoveHere: readOnly ? undefined : () => removeMount(line, at),
          // A page that lives here, on its own line, is a block folded into
          // its line: its menu is the block's too.
          ...(readOnly ||
          !canEdit(link.page_id) ||
          pages[link.page_id]?.parent_id !== ownerOf(line.id)
            ? {}
            : blockActions(link.page_id, line.id, open.anchor)),
        };
      }
      case "database": {
        // Its line goes to the end of another page, and the database with it
        // when it lives here; a shared one stays where it is shared. To the
        // trash, its line here goes with it.
        const target = pages[open.pageId];
        if (!target) return null;
        const { mount, anchor } = open;
        return {
          pageId: target.id,
          name: nameShown(target),
          ...shownActions(mount),
          ...(mount.movable && !target.share_space_id
            ? { onMoveTo: () => mount.moveTo(anchor) }
            : {}),
          ...(mount.canChange && canTrashPage(target.id)
            ? {
                onDelete: () => {
                  mount.trash();
                  toast(t("Moved to trash"), "success");
                },
              }
            : {}),
        };
      }
    }
  };

  /** What the picker picks for, and where the choice goes — each closing
   *  it; null once that is gone. */
  const pickerOf = (
    open: PickerOpen,
  ): Omit<ComponentProps<typeof IconPicker>, "anchor" | "onClose"> | null => {
    const close = () => setPicker(null);
    if (open.kind === "cover") {
      return {
        tab: "cover",
        current: cover?.kind === "gradient" ? cover.id : cover ? "upload" : undefined,
        onPick: (value) => {
          updatePage(page.id, { cover: coverId(value), cover_image: undefined });
          close();
        },
        onUpload: (file) => {
          close();
          void uploadCover(file);
        },
        onRemove: () => {
          updatePage(page.id, { cover: undefined, cover_image: undefined });
          close();
        },
      };
    }
    if (open.kind === "group") {
      const block = tree.by_id[open.blockId];
      if (!block) return null;
      return {
        tab: "emoji",
        current: block.icon || undefined,
        onPick: (icon) => {
          execute(updateBlockFields(tree, block.id, { icon }));
          close();
        },
        onRemove: () => {
          execute(updateBlockFields(tree, block.id, { icon: undefined }));
          close();
        },
      };
    }
    if (open.kind === "callout") {
      const block = tree.by_id[open.blockId];
      if (!block) return null;
      return {
        tab: "emoji",
        label: t("Callout icon"),
        current: block.icon || "💡",
        onPick: (icon) => {
          execute(updateBlockFields(tree, block.id, { icon }));
          close();
        },
        onRemove: () => {
          execute(updateBlockFields(tree, block.id, { icon: undefined }));
          close();
        },
      };
    }
    const target = pages[open.pageId];
    if (!target) return null;
    return {
      tab: "emoji",
      current: target.icon || undefined,
      onPick: (icon) => {
        updatePage(target.id, { icon });
        close();
      },
      onRemove: () => {
        updatePage(target.id, { icon: "" });
        close();
      },
    };
  };

  const overlays = (
    <>
      {linkHover.hovered?.pageId ? (
        narrowedWikiLinks ? null : (
          <PagePreviewCard
            link={linkHover.hovered}
            pageId={linkHover.hovered.pageId}
            onKeep={linkHover.keep}
            onRelease={linkHover.release}
            onClose={linkHover.close}
            onOpen={(pageId, full) => followLink(pageId, full)}
          />
        )
      ) : linkHover.hovered ? (
        <LinkHoverCard
          link={linkHover.hovered}
          readOnly={readOnly}
          onKeep={linkHover.keep}
          onRelease={linkHover.release}
          onClose={linkHover.close}
          onCopy={copyHoveredLink}
          onEdit={editHoveredLink}
          onEmbed={embedHoveredLink}
          onMention={mentionHoveredLink}
          onUnmention={unmentionHoveredLink}
          onCard={cardHoveredMention}
        />
      ) : null}
      {linkEdit ? (
        <LinkEditor
          state={linkEdit}
          pages={pages}
          currentPageId={page.id}
          onSave={(next) => saveLink(linkEdit, next)}
          onRemove={() => removeLink(linkEdit)}
          onClose={() => setLinkEdit(null)}
        />
      ) : null}
      {cardOffer && offerStands ? (
        <CardOffer
          offer={cardOffer}
          onTake={() => {
            setCardOffer(null);
            takeCardOffer(cardOffer);
          }}
          onKeepLink={() => setCardOffer(null)}
          onPoint={(index) => setCardOffer((current) => current && { ...current, index })}
        />
      ) : null}
      {blockMenu ? (
        <BlockMenu
          anchor={blockMenu.anchor}
          blocks={blockMenu.ids
            .map((blockId) => tree.by_id[blockId])
            .filter((block): block is Block => Boolean(block))}
          onClose={() => setBlockMenu(null)}
          onDelete={() => deleteSelected(blockMenu.ids)}
          onDuplicate={() => duplicateSelected(blockMenu.ids)}
          onTurnInto={(kind: BlockKind) =>
            executeOnBlocks(convertBlocks(tree, blockMenu.ids, kind))
          }
          onTurnIntoDatabase={
            databaseReady(blockMenu.ids) ? () => convertToDatabase(blockMenu.ids) : undefined
          }
          onTableHeader={(block, which) => {
            const on = !normalizeSimpleTable(block.table)[which];
            writeTable(block, [{ kind: "header", which, on }]);
          }}
          onColor={(color) => executeOnBlocks(colorBlocks(tree, blockMenu.ids, color))}
          onMoveTo={() => openMoveTo(blockMenu.ids)}
          onMakeBlock={() => {
            makeBlock(blockMenu.ids);
            setBlockSelection(null);
          }}
          onReplace={() => {
            const block = tree.by_id[blockMenu.ids[0]!];
            if (block) pickFile(block);
          }}
          onDownload={() => {
            const block = tree.by_id[blockMenu.ids[0]!];
            if (block) actions.downloadFile(block);
          }}
          onCopyLink={
            blockMenu.ids.length === 1
              ? () => copyPageLink(ownerOf(blockMenu.ids[0]!), blockMenu.ids[0])
              : undefined
          }
          footer={blockMenuFooter(blockMenu.ids)}
        />
      ) : null}

      {pageMenu
        ? (() => {
            const menu = pageMenuOf(pageMenu);
            if (!menu) return null;
            const { pageId, group, ...shown } = menu;
            // A group is no page: nothing to open, link to or count links to.
            return (
              <PageMenu
                anchor={pageMenu.anchor}
                onClose={() => setPageMenu(null)}
                {...(group
                  ? {}
                  : {
                      references: linksOf(pageId).length,
                      onOpen: () => followLink(pageId),
                      onCopyLink: () => copyPageLink(pageId),
                      onBacklinks: () => setBacklinksFor({ id: pageId, anchor: pageMenu.anchor }),
                    })}
                {...shown}
              />
            );
          })()
        : null}

      {backlinksFor && (tree.by_id[backlinksFor.id] || pages[backlinksFor.id]) ? (
        <BlockBacklinks
          anchor={backlinksFor.anchor}
          name={nameOf(backlinksFor.id)}
          references={linksOf(backlinksFor.id)}
          pages={pages}
          describe={describeMention}
          onOpen={openParagraph}
          onClose={() => setBacklinksFor(null)}
        />
      ) : null}

      {naming?.group && tree.by_id[naming.id] ? (
        <PageNameEditor
          anchor={naming.anchor}
          name={tree.by_id[naming.id]!.name}
          firstLine={groupName({ ...tree.by_id[naming.id]!, name: "" })}
          onSave={(name) => execute(updateBlockFields(tree, naming.id, { name }))}
          onClose={() => setNaming(null)}
        />
      ) : null}
      {naming && !naming.group && pages[naming.id] ? (
        <PageNameEditor
          anchor={naming.anchor}
          name={pages[naming.id]!.title || undefined}
          firstLine={pageFirstLine(pages[naming.id]!, describeMention) || t("Untitled")}
          onSave={(name) => updatePage(naming.id, { title: name ?? "" })}
          onClose={() => setNaming(null)}
        />
      ) : null}

      {moveTo ? (
        <MoveToMenu
          anchor={moveTo.anchor}
          pages={moveTargets(moveTo.ids)}
          count={topLevelBlocks(tree, moveTo.ids).length}
          onMove={(targetId) => {
            setMoveTo(null);
            moveToPage(moveTo.ids, targetId);
          }}
          onClose={() => setMoveTo(null)}
        />
      ) : null}

      {format && !readOnly ? (
        renderSelectionToolbar && !format.linkRequested ? (
          renderSelectionToolbar(format, {
            applyMark,
            openLink,
            turnInto: (kind) => {
              if (format.ranges.length === 1) {
                execute(convertBlock(tree, format.blockId, kind));
              } else {
                executeOnBlocks(
                  convertBlocks(
                    tree,
                    format.ranges.map((range) => range.blockId),
                    kind,
                  ),
                );
              }
            },
            replaceSelection: (replacementText) => {
              if (format.ranges.length === 1) {
                const range = format.ranges[0]!;
                const targetBlock = tree.by_id[range.blockId];
                if (targetBlock) {
                  execute(
                    updateBlockContent(
                      tree,
                      targetBlock.id,
                      replaceRange(targetBlock.content, range.start, range.end, replacementText),
                    ),
                  );
                }
              } else if (format.ranges.length > 1) {
                execute(
                  deleteAcrossBlocks(
                    tree,
                    format.ranges,
                    inlineFromText(replacementText),
                    (item) => blockDefinition(item.kind).canHaveChildren,
                  ),
                );
              }
              setFormat(null);
            },
            applyRewrite: ({ key, text, expected }) => {
              if (appliedRewrites.current.has(key)) return { status: "duplicate" };
              const target: RewriteTarget = format.ai
                ? {
                    ranges: [{ blockId: format.ai.blockId, start: 0, end: expected.length }],
                    expected,
                    wholeBlock: true,
                  }
                : { ranges: format.ranges, expected };
              const plan = planRewrite(tree, target, text, {
                newId: () => createId("block"),
                canHaveChildren: (item) => blockDefinition(item.kind).canHaveChildren,
              });
              if (plan.status !== "ready") return { status: plan.status };
              appliedRewrites.current.add(key);
              // No caret move: focus stays in the toolbar, which offers Undo.
              execute(plan.transaction);
              return {
                status: "applied",
                undo: () => {
                  if (!rewriteStillApplied(treeNow.current, plan.applied)) return "changed";
                  appliedRewrites.current.delete(key);
                  execute(plan.undo);
                  return "undone";
                },
              };
            },
            restoreSelection: () => {
              setFormat(null);
              if (!format.lines) selectRanges(blocksRef.current, format.ranges);
            },
            close: () => setFormat(null),
          })
        ) : (
          <FormatToolbar
            state={format}
            onToggleMark={(mark) => applyMark(mark, !format.marks[mark])}
            onTurnInto={(kind) => execute(convertBlock(tree, format.blockId, kind))}
            onTurnIntoAll={(kind) =>
              executeOnBlocks(
                convertBlocks(
                  tree,
                  format.ranges.map((range) => range.blockId),
                  kind,
                ),
              )
            }
            onTurnIntoDatabase={
              databaseReady(format.ranges.map((range) => range.blockId))
                ? () => convertToDatabase(format.ranges.map((range) => range.blockId))
                : undefined
            }
            onMakeBlock={() =>
              format.lines
                ? makeBlock(selectedIds)
                : makeBlock(
                    format.ranges.map((range) => range.blockId),
                    format.ranges,
                  )
            }
            onSetLink={(href) => applyMark("link", href)}
            onColor={(color) => applyMark("color", color)}
            onClose={() => setFormat(null)}
            onReturn={() => {
              if (!format.lines) selectRanges(blocksRef.current, format.ranges);
            }}
          />
        )
      ) : null}

      <input
        ref={fileInput}
        type="file"
        hidden
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = "";
          const target = pickTarget.current;
          pickTarget.current = null;
          if (target && files.length) void placeFiles(files, target);
        }}
      />

      <CardTokens
        root={blocksElement}
        readOnly={readOnly}
        onRead={settleCard}
        onMenu={openCardMenu}
      />
      {cardMenu ? (
        <CardMenu
          anchor={cardMenu.anchor}
          embed={cardMenu.embed}
          readOnly={readOnly}
          onCopyLink={() => {
            void navigator.clipboard
              .writeText(cardMenu.embed.url)
              .then(() => toast(t("Link copied"), "success"))
              .catch(() => toast(t("Could not copy that link"), "error"));
          }}
          onTurnIntoLink={() => {
            const change = embedToLink(tree, cardMenu.blockId, cardMenu.offset);
            if (change)
              execute(change, {
                id: cardMenu.blockId,
                start: change.focus?.offset ?? 0,
                force: true,
              });
          }}
          onTurnIntoMention={() => {
            // The card's page by its name: its title and site as the card has
            // them, the caret after it to write on, as Turn into link leaves it.
            const block = tree.by_id[cardMenu.blockId];
            if (!block) return;
            const { embed } = cardMenu;
            const label = cardLabel(embed);
            const title =
              embed.provider === "page" ? embed.title : label !== embed.url ? label : undefined;
            const site = embed.provider === "page" ? embed.site : cardSource(embed);
            execute(
              updateBlockContent(
                tree,
                block.id,
                updateMentionAt(block.content, cardMenu.offset, () => ({
                  kind: "link",
                  url: embed.url,
                  ...(title ? { title } : {}),
                  ...(site ? { site } : {}),
                })),
              ),
              { id: block.id, start: cardMenu.offset + 1, force: true },
            );
          }}
          onDelete={() => {
            const block = tree.by_id[cardMenu.blockId];
            if (!block) return;
            const span = tokenSpan(block.content, cardMenu.offset);
            execute(
              updateBlockContent(
                tree,
                block.id,
                replaceRange(block.content, cardMenu.offset, cardMenu.offset + span, ""),
              ),
              { id: block.id, start: cardMenu.offset, force: true },
            );
          }}
          onClose={() => setCardMenu(null)}
        />
      ) : null}

      {pictureMenu ? (
        <PictureMenu
          anchor={pictureMenu.anchor}
          onCopy={() => {
            if (platform)
              void copyPicture(platform.files, pictureMenu.file).catch(() =>
                toast(t("Could not copy that picture"), "error"),
              );
          }}
          onDownload={() => {
            if (platform)
              void downloadFile(platform.files, pictureMenu.file).catch(() =>
                toast(t("Could not download that file"), "error"),
              );
          }}
          onClose={() => setPictureMenu(null)}
        />
      ) : null}

      {viewing ? (
        <ImageViewer
          file={viewing}
          actions={actions}
          onDownload={() => {
            if (platform)
              void downloadFile(platform.files, viewing).catch(() =>
                toast(t("Could not download that file"), "error"),
              );
          }}
          onClose={() => setViewing(null)}
        />
      ) : null}

      {browsing ? (
        <ImageViewer
          file={browsing.files[browsing.index]!}
          actions={actions}
          browse={{
            index: browsing.index,
            count: browsing.files.length,
            onStep: (delta) =>
              setBrowsing((open) =>
                open
                  ? {
                      ...open,
                      index: Math.min(open.files.length - 1, Math.max(0, open.index + delta)),
                    }
                  : open,
              ),
          }}
          onDownload={() => {
            const file = browsing.files[browsing.index];
            if (platform && file)
              void downloadFile(platform.files, file).catch(() =>
                toast(t("Could not download that file"), "error"),
              );
          }}
          onClose={() => setBrowsing(null)}
        />
      ) : null}

      {peekGroup && tree.by_id[peekGroup] ? (
        <Modal open label={peekName} className="gallery-peek" onClose={() => setPeekGroup(null)}>
          <header className="gallery-peek__bar">
            <span className="gallery-peek__name">{peekName}</span>
            <button
              type="button"
              className="icon-btn"
              aria-label={t("Close")}
              onClick={() => setPeekGroup(null)}
            >
              <X size={16} />
            </button>
          </header>
          <div className="gallery-peek__body">
            <GalleryGrid>
              {orderedBlocks(tree, peekGroup).map((child) =>
                isFrame(child.kind) ? (
                  <GroupCard
                    key={child.id}
                    tree={tree}
                    group={child}
                    readOnly
                    dragging={false}
                    dropEdge={null}
                    actions={galleryActions}
                    onMenu={() => {}}
                    onDragStart={() => {}}
                    onDragEnd={() => {}}
                  />
                ) : (
                  <GalleryCard
                    key={child.id}
                    block={child}
                    readOnly
                    selected={false}
                    dragging={false}
                    dropEdge={null}
                    actions={galleryActions}
                  />
                ),
              )}
            </GalleryGrid>
          </div>
        </Modal>
      ) : null}

      {picker
        ? (() => {
            const chosen = pickerOf(picker);
            return chosen ? (
              <Suspense fallback={null}>
                <IconPicker anchor={picker.anchor} onClose={() => setPicker(null)} {...chosen} />
              </Suspense>
            ) : null;
          })()
        : null}
    </>
  );

  if (embed) {
    const mount = embed.mount;
    return (
      <div className="mount-doc" data-page-id={page.id}>
        <PageFrame
          pageId={page.id}
          name={nameShown(page)}
          depth={0}
          readOnly={!mount?.movable}
          locked={mount?.locked}
          menuOpen={pageMenu?.from === "frame"}
          dragging={false}
          references={linksOf(page.id).length}
          onMenu={(anchor) => setPageMenu({ from: "frame", anchor })}
          onDragStart={(event) => mount?.dragStart(event)}
          onDragEnd={() => mount?.dragEnd()}
          onReferences={(anchor) => setBacklinksFor({ id: page.id, anchor })}
          // Its mark is the page's icon, where a block's is: pressed, the
          // page folds back into its row or link.
          mark={
            page.icon ? (
              <span className="page-frame__mark-emoji">{page.icon}</span>
            ) : (
              <PageIcon size={16} />
            )
          }
          headKind={page.title ? "page-title" : headKindOf(items)}
          onToggle={() => mount?.showAsLink()}
        >
          {/* Named, its title over its words, and the title opens it; unnamed
              — a block made from paragraphs — it is drawn as a block is, its
              first line its head. */}
          {page.title ? (
            <div className="mount-title">
              <button
                type="button"
                className="mount-title__open"
                onClick={(event) => followLink(page.id, event.metaKey || event.ctrlKey)}
              >
                <span className="mount-title__label">{page.title}</span>
              </button>
            </div>
          ) : null}
          {page.body_unread ? null : blocksContainer}
        </PageFrame>
        {overlays}
      </div>
    );
  }

  return (
    <article
      ref={articleRef}
      className={`doc ${cover ? "doc--covered" : ""} ${icon ? "doc--iconed" : ""} ${page.full_width ? "doc--full" : ""} ${setIn === "default" ? "" : `doc--font-${setIn}`}`}
      data-page-id={page.id}
      onPointerDown={beginMarquee}
      // A box selection must not start a text selection, nor take the caret.
      onMouseDown={(event) => {
        if (marqueeStart.current) event.preventDefault();
      }}
      onDragOver={onGapDragOver}
      onDrop={(event) => {
        if (dragIds && !event.defaultPrevented) onDrop(event);
      }}
    >
      {cover ? (
        <div
          className={`doc__cover ${cover.kind === "image" ? "doc__cover--image" : ""}`}
          style={cover.kind === "gradient" ? { background: cover.background } : undefined}
        >
          {cover.kind === "image" ? (
            <CoverImage file={cover.file} className="doc__cover-image" />
          ) : null}
          {/* Read-only covers keep no controls: in history `page` is the OLD
              version, and a shuffle would have written all of it back. */}
          {readOnly ? null : (
            <div className="doc__cover-actions">
              <button
                type="button"
                className="btn"
                onClick={(event) =>
                  setPicker({ kind: "cover", anchor: rectOf(event.currentTarget) })
                }
              >
                {t("Change cover")}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  updatePage(page.id, {
                    cover: randomCoverId(cover.kind === "gradient" ? cover.id : undefined),
                    cover_image: undefined,
                  })
                }
              >
                <RefreshCw size={13} />
                {t("Shuffle")}
              </button>
              <button
                type="button"
                className="btn"
                aria-label={t("Remove cover")}
                onClick={() => updatePage(page.id, { cover: undefined, cover_image: undefined })}
              >
                <X size={14} />
              </button>
            </div>
          )}
        </div>
      ) : null}

      {contents ? <PageContents entries={headings} blocksRef={blocksRef} /> : null}
      <div className="doc__inner">
        <div className="doc__head">
          {readOnly ? null : (
            <div className="doc__decorate">
              {icon ? null : (
                <button
                  type="button"
                  className="btn"
                  onClick={() => updatePage(page.id, { icon: randomEmoji() })}
                >
                  <Smile size={15} />
                  {t("Add icon")}
                </button>
              )}
              {cover ? null : (
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    updatePage(page.id, { cover: randomCoverId(), cover_image: undefined })
                  }
                >
                  <ImageIcon size={15} />
                  {t("Add cover")}
                </button>
              )}
            </div>
          )}

          {icon ? (
            <button
              type="button"
              className="doc__icon"
              aria-label={t("Change page icon")}
              disabled={readOnly}
              onClick={(event) =>
                setPicker({ kind: "icon", pageId: page.id, anchor: rectOf(event.currentTarget) })
              }
            >
              {icon}
            </button>
          ) : null}

          {useSelection}
          {/* Unnamed — a block made from paragraphs is, until it is named —
              a page shows the first line it goes by, greyed, to be named
              over. */}
          <TitleField
            elementRef={(element) => {
              titleRef.current = element;
            }}
            className="doc__title"
            label={t("Page title")}
            historyField="title"
            content={titleContent}
            readOnly={readOnly}
            placeholder={pageFirstLine(page, describeMention) || t("Untitled")}
            onChange={(next) => updatePage(page.id, titleFields(next))}
            onBlur={() => checkpointPage(page.id, "Renamed page")}
            onOpenPage={(href, full) => {
              const target = linkedPageId(href, pagesRef.current);
              if (target) followLink(target, full);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== "ArrowDown") return;
              // A name on two lines is gone down within first.
              if (event.key === "ArrowDown" && !caretOnLastLine(event.currentTarget)) return;
              event.preventDefault();
              const top = rows[0]?.block;
              // Enter at the end of the name opens an empty first line, as
              // Notion's; one already there is gone into.
              const offsets = event.key === "Enter" ? selectionOffsets(event.currentTarget) : null;
              const atEnd =
                !!offsets &&
                offsets.start === offsets.end &&
                offsets.end === inlinePlainText(titleContent).length;
              if (
                atEnd &&
                top &&
                !readOnly &&
                !(top.kind === "text" && !inlinePlainText(top.content))
              ) {
                execute(insertBlockBefore(tree, top.id, createId("block")));
                return;
              }
              // The first line that takes words: past a folded block or a sub-page's row.
              const first = top
                ? (editableWithin(blocksRef.current, top.id) ?? nextEditable(top.id, 1))
                : null;
              if (first) focusRange(first, 0);
            }}
          />

          {/* Notion's backlinks: the pages that link here from outside,
              under the title, folded to a count until asked for. */}
          {!narrowedWikiLinks && backlinks.length ? (
            <div className="doc__backlinks">
              <button
                type="button"
                className="doc__backlinks-toggle"
                aria-expanded={backlinksOpen}
                onClick={() => setBacklinksOpen((open) => !open)}
              >
                <ArrowUpRight size={15} />
                {backlinks.length} backlink{backlinks.length === 1 ? "" : "s"}
              </button>
              {backlinksOpen ? (
                <ul className="doc__backlinks-list">
                  {backlinks.map((source) => (
                    <li key={source.id}>
                      <button
                        type="button"
                        className="doc__backlink"
                        onClick={(event) => followLink(source.id, event.metaKey || event.ctrlKey)}
                      >
                        <span className="doc__backlink-icon">{pageGlyph(source, 15)}</span>
                        <span className="doc__backlink-title">
                          {nameShown(source, describeMention)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>

        {properties}

        {page.body_unread ? null : blocksContainer}

        {page.body_unread ? null : footer}

        <div
          className="doc__pad"
          aria-hidden="true"
          onDragOver={(event) => {
            // Files dropped below the last block go at the end of the page.
            if (!dragIds) overFiles(event);
          }}
          onDrop={(event) => {
            if (!dragIds) onDrop(event);
          }}
          onClick={() => {
            // The end of a box selection is not a click on the page's foot.
            if (marqueeDragged.current) marqueeDragged.current = false;
            else appendBlock();
          }}
        />
      </div>

      {marquee ? (
        <div
          className="marquee"
          style={{
            left: marquee.left,
            top: marquee.top,
            width: marquee.width,
            height: marquee.height,
          }}
          aria-hidden="true"
        />
      ) : null}

      {overlays}
    </article>
  );
}
