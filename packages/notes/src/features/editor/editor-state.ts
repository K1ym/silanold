import type { Dispatch, DragEvent, RefObject, SetStateAction } from "react";
import type { CreatePageOptions } from "../../app/workspace-context.tsx";
import type { ToastTone } from "../../components/Toast.tsx";
import type { Block, InlineContent, BlockTree, NotePage } from "../../core/types.ts";
import type { ToggleableMark } from "../../core/inline-content.ts";
import type { HistoryFocus, HistoryInput } from "../../core/workspace-history.ts";
import type { AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import type { NotesT } from "../../i18n/notes-i18n.ts";
import type { PlatformClient } from "../../platform/client.ts";
import type { WorkspaceDocument } from "../../platform/workspace-document.ts";
import type { NotesAiCommand } from "./ai-writeback.ts";
import type { CopiedBlocks } from "./block-clipboard.ts";
import type { ShowInPlace } from "./composite.ts";
import type { EditorTransaction } from "./editor-commands.ts";
import type { FormatState } from "./FormatToolbar.tsx";
import type { MentionTrigger, TypingResume } from "./inline-markdown.ts";
import type { Rendered } from "./layout.ts";
import type { MentionItem } from "./mentions.ts";
import type { BlockTextRange, PendingTextSelection } from "./selection.ts";
import type { Command } from "./slash-commands.ts";

/* What the editor and the pieces it is made of share: where the caret goes
   next, what a menu typed in the words is doing, what a page shown in
   another page asks of it. */

/** Where the caret goes once a change is drawn. `force` redraws the block
 *  even though it holds the caret. */
export type PendingFocus = {
  id: string;
  start: number;
  end?: number | undefined;
  force?: boolean | undefined;
};

/** Where a page is shown or folded in a page: on its row (`row`: the row's
 *  id, or a page drawn in place, whose row the drawing stands in for), or
 *  through a link in a line of words (`line`, the link at `at`). */
export type ShownRef = { row: string } | { line: string; at: number };

/** What a block shown in another page asks of that page's editor, whose
 *  paragraph is the place it stands in there. */
export interface MountHandle {
  /** Read only in that page. */
  locked: boolean;
  /** Whoever is reading may change that page: lock it, put it away, move it. */
  canChange: boolean;
  /** The block is the whole line there, so the line moves with it. */
  movable: boolean;
  /** It can be taken off that page alone (a sub-page's own row cannot: the
   *  row is where the page lives). */
  removable: boolean;
  toggleLock(): void;
  showAsLink(): void;
  removeHere(): void;
  /** Its page to the trash, and its place in that page with it, in one step. */
  trash(): void;
  /** "Move to", for its line there: picked from `anchor`. */
  moveTo(anchor: AnchorRect): void;
  dragStart(event: DragEvent<HTMLButtonElement>): void;
  dragEnd(): void;
  /** Enter on its empty last line: a new line in that page, after it. */
  stepOut(): void;
  /** The caret going on past its first or last line, into that page. */
  caretOut(direction: -1 | 1, x: number): boolean;
}

/** A page shown in place in another by a link: the page being read, and the
 *  pages already shown around this one — never shown again inside it. */
export interface EmbedOptions {
  topPageId: string;
  shownPages: readonly string[];
  mount?: MountHandle | undefined;
}

/** "/" typed in the words: where, and what follows it. */
export type SlashState = { blockId: string; from: number; query: string; anchor: AnchorRect };
/** "@" or "[[" typed in the words. */
export type MentionState = SlashState & { trigger: MentionTrigger };
/** Where something dragged over the page would land. */
export type DropState = { id: string; edge: "above" | "below" | "inside" };

/** What the editor's parts — typing, keys, the keys of selected blocks,
 *  pictures and files — read of it and do through it: built once a render
 *  (DocumentEditor), each part taking what it needs. */
export interface Editor {
  page: NotePage;
  pages: Record<string, NotePage>;
  pagesRef: RefObject<Record<string, NotePage>>;
  tree: BlockTree;
  rows: readonly Rendered[];
  /** The list items this reader has folded (folds.ts). */
  foldedLines: ReadonlySet<string>;
  embed: EmbedOptions | undefined;
  readOnly: boolean;
  platform: PlatformClient | null;
  workspace: WorkspaceDocument | null;
  blocksRef: RefObject<HTMLDivElement | null>;
  caretX: RefObject<number>;
  slash: SlashState | null;
  setSlash: Dispatch<SetStateAction<SlashState | null>>;
  slashIndex: number;
  setSlashIndex: Dispatch<SetStateAction<number>>;
  slashDismissed: RefObject<{ blockId: string; from: number } | null>;
  commands: readonly Command[];
  /** What the slash menu finds for a query, in the reader's language. */
  slashCommandsFor(query: string): Command[];
  /** An AI slash command chosen on `block`, its trigger already taken out
   *  (`stripped`): the host's AI takes it from here. */
  requestAi(block: Block, stripped: InlineContent, command: NotesAiCommand, caret: number): void;
  mention: MentionState | null;
  setMention: Dispatch<SetStateAction<MentionState | null>>;
  mentionIndex: number;
  setMentionIndex: Dispatch<SetStateAction<number>>;
  mentionDismissed: RefObject<{ blockId: string; from: number } | null>;
  mentionOptions: readonly MentionItem[];
  setFormat: Dispatch<SetStateAction<FormatState | null>>;
  resume: RefObject<(TypingResume & { blockId: string }) | null>;
  pendingTextSelection: RefObject<PendingTextSelection | null>;
  blockSelection: { anchor: string; focus: string } | null;
  setBlockSelection: Dispatch<SetStateAction<{ anchor: string; focus: string } | null>>;
  selectedIds: readonly string[];
  setBlockMenu: Dispatch<SetStateAction<{ ids: string[]; anchor: AnchorRect } | null>>;
  showInPlace: ShowInPlace;
  ownerOf(blockId: string): string;
  titleOf(pageId: string): string;
  anchorFor(blockId: string): AnchorRect | null;
  createPage(
    parentId?: string | null,
    kind?: NotePage["kind"],
    options?: CreatePageOptions,
  ): string | null;
  createLinkedPage?: ((title: string) => string | null) | undefined;
  checkpointHistory(focus?: HistoryFocus | null): void;
  annotateHistory(input: HistoryInput): void;
  write(
    change: EditorTransaction,
    options?: { cut?: readonly string[] | undefined; record?: boolean | undefined },
  ): void;
  execute(
    change: EditorTransaction | null,
    focus?: PendingFocus,
    options?: { cut?: readonly string[] | undefined },
  ): void;
  /** A command on selected blocks, which keeps them selected. */
  executeOnBlocks(
    transaction: EditorTransaction | null,
    options?: { cut?: readonly string[] | undefined },
  ): void;
  runReplace(
    transaction: EditorTransaction | null,
    options?: { cut?: readonly string[] | undefined },
  ): boolean;
  replaceSelection(insert?: InlineContent): EditorTransaction | null;
  selectBlocks(anchor: string, focus?: string): void;
  deleteSelected(ids: readonly string[], options?: { cut?: boolean | undefined }): void;
  duplicateSelected(ids: readonly string[], options?: { select?: boolean | undefined }): void;
  openMoveTo(ids: readonly string[]): void;
  closeMenus(): void;
  applyMarkToBlocks(
    ranges: BlockTextRange[],
    mark: ToggleableMark | "link" | "color",
    value: boolean | string | undefined,
  ): void;
  openLink(): void;
  pastedBlocks(data: DataTransfer): { incoming: CopiedBlocks | null; fragment: BlockTree } | null;
  adoptCutPages(incoming: CopiedBlocks | null, fragment: BlockTree, at: string | null): void;
  /** A YouTube or X link pasted onto a line of its own: offer its card, as
   *  Notion's paste menu offers an embed. */
  offerCard(blockId: string, href: string): void;
  /** The language a new code block starts in — the last one set, as in
   *  Notion: whoever writes Python writes it block after block — and
   *  setting it, the member's preference (`code_language`). */
  lastCodeLanguage: string;
  rememberCodeLanguage(language: string): void;
  toast(message: string, tone?: ToastTone): void;
  /** The reader's language, for what the editor's parts say. */
  t: NotesT;
}

/** Keys that move the caret without typing. */
export const CARET_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

/** What someone who may only read a page is told when they reach for
 *  something that would change it for everyone: folding a block, showing a
 *  sub-page here. */
export const VIEW_ONLY = "You can view this page, but not change what it shows";
