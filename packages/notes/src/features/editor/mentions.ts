// @effect-diagnostics globalDate:off -- Notes uses synchronous JavaScript calendar and timestamp operations.
import { blocksInOrder, groupLabel, pageName } from "../../core/block-tree.ts";
import { cardLabel } from "../../core/embeds.ts";
import { publishedName } from "../../core/publish.ts";
import {
  dateLabel,
  inlineReadableText,
  isoDate,
  linkLabel,
  type DescribeMention,
} from "../../core/inline-content.ts";
import { derivedFromPages } from "../../core/page-changes.ts";
import type { Block, BlockTree, NotePage } from "../../core/types.ts";
import type { FoundLine } from "../../platform/workspace-document.ts";
import type { NotesT } from "../../i18n/notes-i18n.ts";

/** Mention labels follow the referenced page or block as it changes. Date labels can be relative to the reader's day. */

/** The longest a block's or a line's words read in a link to it, or in the
 *  menu. */
const PARAGRAPH_LABEL = 80;

/** A paragraph's words on one line, shortened to `limit`. */
function excerpt(text: string, limit = PARAGRAPH_LABEL): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line;
}

/** What a link to a paragraph reads: a group as it goes by (its name, or
 *  its first line), a line by its words, a file by its caption or else its
 *  file's name. */
function paragraphText(tree: BlockTree, block: Block, describe: DescribeMention): string {
  if (block.kind === "group") return groupLabel(tree, block, describe);
  const words = inlineReadableText(block.content, describe);
  return words.trim() ? words : block.kind === "file" ? (block.file?.name ?? "") : "";
}

/** Mark a mentioned page as here when it is already shown inside the current document. */
export function mentionDescriber(
  pages: () => Record<string, NotePage>,
  now: () => Date = () => new Date(),
  here: readonly string[] = [],
  options?: { readonly missingLabel?: string | undefined; readonly t?: NotesT | undefined },
): DescribeMention {
  const t = options?.t ?? ((text: string) => text);
  // A page with neither a title nor words goes by the core's English fallback.
  const named = (name: string) => (name === "Untitled" ? t("Untitled") : name);
  const describe: DescribeMention = (mention) => {
    if (mention.kind === "date") return { label: t(dateLabel(mention.date, now())) };
    if (mention.kind === "image") return { label: mention.file.name };
    if (mention.kind === "card") return { label: cardLabel(mention.embed) };
    if (mention.kind === "link") return { label: linkLabel(mention) };
    const page = pages()[mention.page_id];
    if (!page) {
      // Out of reach — but a published page keeps the names of the pages it
      // links to (spec/notes-publish), which read as named and closed.
      const published = publishedName(pages(), mention.page_id);
      if (!published) return { label: options?.missingLabel ?? t("No access"), state: "missing" };
      return {
        label: published.name,
        ...(published.icon ? { icon: published.icon } : {}),
        ...(published.database ? { glyph: "database" as const } : {}),
        state: "private",
      };
    }
    // Links inside an unnamed page's first line, or a paragraph linked to,
    // read as the titles they link to — but never by a first line again,
    // which could go round forever: an unnamed one reads "…".
    const inner: DescribeMention = (link) =>
      link.kind === "page" ? { label: pages()[link.page_id]?.title || "…" } : describe(link);
    // A paragraph reads as its words; one gone, or not read here yet, as
    // its page.
    if (mention.block_id) {
      const paragraph = page.block_tree.by_id[mention.block_id];
      const words = paragraph ? excerpt(paragraphText(page.block_tree, paragraph, inner)) : "";
      return {
        label: words || named(pageName(page, inner)),
        ...(page.archived ? { state: "trashed" as const } : {}),
      };
    }
    const state = page.archived
      ? ("trashed" as const)
      : here.includes(page.id)
        ? ("here" as const)
        : undefined;
    return {
      label: named(pageName(page, inner)),
      ...(page.icon ? { icon: page.icon } : {}),
      ...(page.kind === "database" ? { glyph: "database" as const } : {}),
      ...(state ? { state } : {}),
    };
  };
  return describe;
}

/** How mentions read once they leave Notes — copied as HTML or Markdown:
 *  a page as its name (a paragraph of it too), a date written out. */
export function readableDescriber(titleOf: (pageId: string) => string): DescribeMention {
  return (mention) => ({
    label:
      mention.kind === "page"
        ? titleOf(mention.page_id) || "Untitled"
        : mention.kind === "image"
          ? mention.file.name
          : mention.kind === "card"
            ? mention.embed.url
            : mention.kind === "link"
              ? linkLabel(mention)
              : dateLabel(mention.date),
  });
}

export type MentionItem =
  | {
      key: string;
      kind: "page";
      page: NotePage;
      name: string;
      context: string;
      meta?: string | undefined;
    }
  | { key: string; kind: "block"; page: NotePage; blockId: string; text: string; context: string }
  | { key: string; kind: "date"; date: string; label: string }
  | { key: string; kind: "new"; title: string };

/** At most this many pages, and blocks: the menu has to fit a small
 *  window. */
const PAGE_LIMIT = 8;
const BLOCK_LIMIT = 6;

function rank(title: string, needle: string): number {
  if (!needle) return 0;
  if (title.startsWith(needle)) return 0;
  if (title.split(/[\s\-_/]+/).some((word) => word.startsWith(needle))) return 1;
  return title.includes(needle) ? 2 : -1;
}

/** The double bracket query offers groups. The @ query includes dates. */
export function mentionItems(
  query: string,
  trigger: "@" | "[[",
  pages: Record<string, NotePage>,
  currentPageId: string,
  now: Date = new Date(),
  found: readonly FoundLine[] = [],
): MentionItem[] {
  const needle = query.trim().toLowerCase();
  const pageItems = Object.values(pages)
    .filter((page) => !page.archived && page.id !== currentPageId)
    .map((page) => {
      const name = pageName(page);
      return { page, name, rank: rank(name.toLowerCase(), needle) };
    })
    .filter((entry) => entry.rank >= 0)
    .toSorted(
      (left, right) =>
        left.rank - right.rank ||
        (right.page.updated_at ?? "").localeCompare(left.page.updated_at ?? ""),
    )
    .slice(0, PAGE_LIMIT)
    .map(({ page, name }): MentionItem => {
      const parent = page.parent_id ? pages[page.parent_id] : undefined;
      return {
        key: `page:${page.id}`,
        kind: "page",
        page,
        name,
        context: parent ? pageName(parent) : "",
      };
    });
  const dates: MentionItem[] =
    trigger === "@"
      ? [0, 1, -1]
          .map((days) => {
            const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
            const date = isoDate(day);
            return {
              key: `date:${date}`,
              kind: "date" as const,
              date,
              label: dateLabel(date, now),
            };
          })
          .filter((item, index) =>
            needle ? item.label.toLowerCase().startsWith(needle) : index === 0,
          )
      : [];
  const blocks = trigger === "[[" && needle ? blockItems(needle, pages, currentPageId, found) : [];
  const created: MentionItem[] = needle ? [{ key: "new", kind: "new", title: query.trim() }] : [];
  return [...pageItems, ...blocks, ...dates, ...created];
}

/** Rank group matches by closeness, then by the current page and most recently edited pages. */
function blockItems(
  needle: string,
  pages: Record<string, NotePage>,
  currentPageId: string,
  found: readonly FoundLine[],
): MentionItem[] {
  const describe = mentionDescriber(() => pages);
  const blocks: Array<{ page: NotePage; blockId: string; text: string }> = [];
  for (const page of Object.values(pages)) {
    if (page.archived || page.body_unread) continue;
    for (const block of Object.values(page.block_tree.by_id)) {
      if (block.kind !== "group") continue;
      const text = groupLabel(page.block_tree, block, describe);
      if (text.trim()) blocks.push({ page, blockId: block.id, text });
    }
  }
  const seen = new Set(blocks.map((block) => block.blockId));
  for (const line of found) {
    const page = pages[line.pageId];
    // A page whose lines are read is read as it is now, above.
    if (
      line.kind !== "group" ||
      !page ||
      page.archived ||
      !page.body_unread ||
      seen.has(line.blockId)
    )
      continue;
    seen.add(line.blockId);
    blocks.push({ page, blockId: line.blockId, text: line.text });
  }
  return (
    blocks
      .map((block) => ({ ...block, rank: rank(block.text.toLowerCase(), needle) }))
      .filter((block) => block.rank >= 0)
      // Of those that match alike, the closest — the shortest — first.
      .toSorted(
        (left, right) =>
          left.rank - right.rank ||
          left.text.length - right.text.length ||
          Number(right.page.id === currentPageId) - Number(left.page.id === currentPageId) ||
          (right.page.updated_at ?? "").localeCompare(left.page.updated_at ?? ""),
      )
      .slice(0, BLOCK_LIMIT)
      .map((block): MentionItem => ({
        key: `block:${block.blockId}`,
        kind: "block",
        page: block.page,
        blockId: block.blockId,
        text: excerpt(block.text),
        context: pageName(block.page),
      }))
  );
}

/** A paragraph that links a page — or, `blockId`, a block of it. */
interface LinkFrom {
  paragraphId: string;
  blockId?: string;
}

interface Links {
  /** Each page linked to — by a mention, or a page's own row — with the
   *  paragraphs that link it, in reading order. */
  targets: ReadonlyMap<string, readonly LinkFrom[]>;
}

/* A body is never changed once written (a write makes a new one), so what it
   links to is worked out once per body — a keystroke re-reads only the page
   it was typed in. */
const linksByTree = new WeakMap<BlockTree, Links>();

function linksIn(tree: BlockTree): Links {
  const known = linksByTree.get(tree);
  if (known) return known;
  const targets = new Map<string, LinkFrom[]>();
  const link = (target: string, paragraphId: string, blockId?: string) => {
    const from = targets.get(target) ?? [];
    if (!from.some((item) => item.paragraphId === paragraphId && item.blockId === blockId))
      from.push({ paragraphId, ...(blockId ? { blockId } : {}) });
    targets.set(target, from);
  };
  // In reading order, so a page's links list the way their page reads.
  for (const block of blocksInOrder(tree)) {
    for (const run of block.content) {
      if (run.mention?.kind === "page") link(run.mention.page_id, block.id, run.mention.block_id);
    }
  }
  const links = { targets };
  linksByTree.set(tree, links);
  return links;
}

/** The pages a body links to, each once. */
export function linkedPages(tree: BlockTree): string[] {
  return [...linksIn(tree).targets.keys()];
}

/** The pages a body links to a paragraph of, each once. */
export function pagesOfLinkedParagraphs(tree: BlockTree): string[] {
  const pages = new Set<string>();
  for (const block of Object.values(tree.by_id)) {
    for (const run of block.content)
      if (run.mention?.kind === "page" && run.mention.block_id) pages.add(run.mention.page_id);
  }
  return [...pages];
}

/** Backlinks exclude the page's own parent because its link is the row where the page lives. */

/** Where a page lives: in the page it was made in (none, at the top). */
export function homeOf(pages: Record<string, NotePage>, id: string): string | null {
  return pages[id]?.parent_id ?? null;
}

/** The links to a page from outside `home`, where it lives — and never from
 *  the page itself. A link to a block of the page is the block's, not the
 *  page's (`blockLinksTo`). */
export function outsideLinks(
  references: ReadonlyMap<string, readonly BlockReference[]>,
  id: string,
  home: string | null,
): BlockReference[] {
  return (references.get(id) ?? []).filter(
    (reference) => !reference.blockId && reference.pageId !== home && reference.pageId !== id,
  );
}

/** The links to a block — a group, or a paragraph — of page `pageId`, from
 *  every other page: its backlinks, marked at its left. */
export function blockLinksTo(
  references: ReadonlyMap<string, readonly BlockReference[]>,
  pageId: string,
  blockId: string,
): BlockReference[] {
  return (references.get(pageId) ?? []).filter(
    (reference) => reference.blockId === blockId && reference.pageId !== pageId,
  );
}

/** The pages that link to a page from outside where it lives: by a mention,
 *  or a link-to-page row — each once, by name. */
export function backlinksTo(pages: Record<string, NotePage>, target: NotePage): NotePage[] {
  const from = new Set(
    outsideLinks(referenceIndex(pages), target.id, target.parent_id ?? null).map(
      (reference) => reference.pageId,
    ),
  );
  return [...from].map((id) => pages[id]).filter((page): page is NotePage => Boolean(page));
}

/** One link to a page: the page it is on and the paragraph that holds it (a
 *  page's own row counts, as the place it stands) — and, for a link to a
 *  block of the page, that block: a backlink of the block, not the page. */
export interface BlockReference {
  pageId: string;
  paragraphId: string;
  blockId?: string;
}

/* What each page is called, kept for as long as the page is unchanged: the
   index below sorts every page by name, and an unnamed page's name is its
   first line, found by reading its body. */
const names = new WeakMap<NotePage, string>();
function nameOf(page: NotePage): string {
  let name = names.get(page);
  if (name === undefined) {
    name = pageName(page);
    names.set(page, name);
  }
  return name;
}

/** Whether two bodies link to the same pages from the same paragraphs. */
function sameLinks(left: BlockTree, right: BlockTree): boolean {
  if (left === right) return true;
  const before = linksIn(left).targets;
  const after = linksIn(right).targets;
  if (before.size !== after.size) return false;
  for (const [target, from] of before) {
    const now = after.get(target);
    if (
      !now ||
      now.length !== from.length ||
      now.some(
        (item, index) =>
          item.paragraphId !== from[index]?.paragraphId || item.blockId !== from[index]?.blockId,
      )
    )
      return false;
  }
  return true;
}

/** The backlink index is shared per page map. Unrelated page edits retain the cached links. */
export const referenceIndex = derivedFromPages(
  buildReferenceIndex,
  (index, before, after, changed) =>
    changed.every((id) => {
      const was = before[id];
      const now = after[id];
      return (
        was !== undefined &&
        now !== undefined &&
        Boolean(was.archived) === Boolean(now.archived) &&
        Boolean(was.block_tree) === Boolean(now.block_tree) &&
        nameOf(was) === nameOf(now) &&
        (!now.block_tree || sameLinks(was.block_tree, now.block_tree))
      );
    })
      ? index
      : null,
);

function buildReferenceIndex(
  pages: Record<string, NotePage>,
): ReadonlyMap<string, readonly BlockReference[]> {
  const index = new Map<string, BlockReference[]>();
  const sources = Object.values(pages)
    .filter((page) => !page.archived && page.block_tree)
    .toSorted(
      (left, right) =>
        nameOf(left).localeCompare(nameOf(right)) ||
        (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
    );
  for (const page of sources) {
    for (const [target, from] of linksIn(page.block_tree).targets) {
      const references = index.get(target) ?? [];
      references.push(...from.map((item) => ({ pageId: page.id, ...item })));
      index.set(target, references);
    }
  }
  return index;
}

/** The page a pasted link points at, when it is a link to a page of this
 *  workspace — "Copy link" on a page. */
export function pageFromLink(
  text: string,
  pages: Record<string, NotePage>,
  here: { origin: string; pathname: string },
): string | null {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  if (url.origin !== here.origin || url.pathname !== here.pathname) return null;
  return linkedPageId(url.hash, pages);
}

/** The page a link's fragment names: "#page". Anything after a colon is
 *  not the page's. */
export function linkedPageId(hash: string, pages: Record<string, NotePage>): string | null {
  const id = hash.replace(/^#/, "").split(":")[0];
  return id && pages[id] ? id : null;
}
