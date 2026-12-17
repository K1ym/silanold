import type { SilanSpaceId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import { inlinePlainText } from "@t3tools/notes/core/inline-content";
import { orderedBlocks, pageName } from "@t3tools/notes/core/block-tree";
import { pageAncestry } from "@t3tools/notes/core/page-tree";
import type { NotePage, PropertyValue } from "@t3tools/notes/core/types";

export const SILAN_NOTE_PINNED_PROP = "silan_pinned";

/** `pageName` falls back to the English word "Untitled"; show the reader's own word instead. */
export function silanNotePageTitle(
  page: Parameters<typeof pageName>[0],
  untitledLabel: string,
): string {
  const name = pageName(page).trim();
  return name && name !== "Untitled" ? name : untitledLabel;
}

export type SilanNotesSpaceFilter =
  | { readonly kind: "all" }
  | { readonly kind: "space"; readonly spaceId: SilanSpaceId }
  | { readonly kind: "other" };

export interface SilanNotesSpaceDescriptor {
  readonly id: SilanSpaceId;
  readonly title: string;
  readonly monogram: string;
}

export interface SilanNotesSearchHit {
  readonly id: SilanWorkObjectId;
  readonly title: string;
  readonly matchStart: number;
  readonly matchEnd: number;
  readonly pathLabel: string;
  readonly spaceId: SilanSpaceId | null;
}

export interface SilanNoteTocEntry {
  readonly id: string;
  readonly level: 0 | 1 | 2 | 3;
  readonly text: string;
}

export function isNotePinned(page: Pick<NotePage, "properties"> | undefined): boolean {
  const raw = page?.properties?.[SILAN_NOTE_PINNED_PROP];
  return raw === "true";
}

export function withNotePropertyPatch(
  current: Record<string, PropertyValue> | undefined,
  updates: Record<string, string | null>,
): Record<string, PropertyValue> {
  const next: Record<string, PropertyValue> = { ...current };
  for (const [key, value] of Object.entries(updates)) {
    if (value === null || value === "") {
      delete next[key];
    } else {
      next[key] = value;
    }
  }
  return next;
}

export function resolveNoteEffectiveSpaceId(input: {
  readonly pageId: string;
  readonly pages: Readonly<Record<string, NotePage>>;
  readonly summaries?: ReadonlyMap<SilanWorkObjectId, Pick<SilanNotePage, "spaceId">>;
  readonly pendingSpaces?: ReadonlyMap<SilanWorkObjectId, SilanSpaceId | null>;
}): SilanSpaceId | null {
  const activePages: Record<string, NotePage> = {};
  for (const [id, page] of Object.entries(input.pages)) {
    if (page && !page.archived) activePages[id] = page;
  }
  const trail = pageAncestry(activePages, input.pageId);
  const rootId = (trail[0]?.id ?? input.pageId) as SilanWorkObjectId;
  if (input.pendingSpaces?.has(rootId)) {
    return input.pendingSpaces.get(rootId) ?? null;
  }
  return input.summaries?.get(rootId)?.spaceId ?? null;
}

/**
 * Formats a note's breadcrumb trail (`Space | Other / Ancestor / ...`).
 */
export function buildNoteBreadcrumbSegments(input: {
  readonly pages: Readonly<Record<string, NotePage>>;
  readonly summaries?: ReadonlyMap<SilanWorkObjectId, Pick<SilanNotePage, "spaceId">>;
  readonly pendingSpaces?: ReadonlyMap<SilanWorkObjectId, SilanSpaceId | null>;
  readonly spacesById?: ReadonlyMap<SilanSpaceId, SilanNotesSpaceDescriptor>;
  readonly pageId: string;
  readonly otherLabel: string;
  readonly untitledLabel: string;
}): {
  readonly space: SilanNotesSpaceDescriptor | null;
  readonly prefix: ReadonlyArray<{
    readonly id: string | null;
    readonly spaceId?: SilanSpaceId;
    readonly label: string;
    readonly monogram?: string;
  }>;
  readonly currentTitle: string;
} {
  const activePages: Record<string, NotePage> = {};
  for (const [id, item] of Object.entries(input.pages)) {
    if (item && !item.archived) activePages[id] = item;
  }
  const page = input.pages[input.pageId];
  if (!page) {
    return { space: null, prefix: [], currentTitle: input.untitledLabel };
  }
  const trail = pageAncestry(activePages, input.pageId);
  const effectiveSpaceId = resolveNoteEffectiveSpaceId({
    pageId: input.pageId,
    pages: input.pages,
    ...(input.summaries ? { summaries: input.summaries } : {}),
    ...(input.pendingSpaces ? { pendingSpaces: input.pendingSpaces } : {}),
  });
  const space =
    effectiveSpaceId !== null ? (input.spacesById?.get(effectiveSpaceId) ?? null) : null;

  const prefix: Array<{
    readonly id: string | null;
    readonly spaceId?: SilanSpaceId;
    readonly label: string;
    readonly monogram?: string;
  }> = [
    space
      ? { id: null, spaceId: space.id, label: space.title, monogram: space.monogram }
      : { id: null, label: input.otherLabel },
  ];
  for (const ancestor of trail.slice(0, -1)) {
    prefix.push({
      id: ancestor.id,
      label: silanNotePageTitle(ancestor, input.untitledLabel),
    });
  }
  return {
    space,
    prefix,
    currentTitle: silanNotePageTitle(page, input.untitledLabel),
  };
}

export function searchSilanNotePages(input: {
  readonly pages: Readonly<Record<string, NotePage>>;
  readonly summaries?: ReadonlyMap<SilanWorkObjectId, Pick<SilanNotePage, "spaceId">>;
  readonly pendingSpaces?: ReadonlyMap<SilanWorkObjectId, SilanSpaceId | null>;
  readonly spacesById?: ReadonlyMap<SilanSpaceId, SilanNotesSpaceDescriptor>;
  readonly query: string;
  readonly otherLabel: string;
  readonly untitledLabel: string;
}): readonly SilanNotesSearchHit[] {
  const trimmed = input.query.trim();
  if (!trimmed) return [];
  const needle = trimmed.toLowerCase();
  const hits: Array<SilanNotesSearchHit & { readonly rank: number; readonly updatedAt: string }> =
    [];

  for (const page of Object.values(input.pages)) {
    if (!page || page.archived) continue;
    const title = silanNotePageTitle(page, input.untitledLabel);
    const lower = title.toLowerCase();
    const index = lower.indexOf(needle);
    if (index < 0) continue;
    const { prefix, space } = buildNoteBreadcrumbSegments({
      pages: input.pages,
      ...(input.summaries ? { summaries: input.summaries } : {}),
      ...(input.pendingSpaces ? { pendingSpaces: input.pendingSpaces } : {}),
      ...(input.spacesById ? { spacesById: input.spacesById } : {}),
      pageId: page.id,
      otherLabel: input.otherLabel,
      untitledLabel: input.untitledLabel,
    });
    hits.push({
      id: page.id as SilanWorkObjectId,
      title,
      matchStart: index,
      matchEnd: index + trimmed.length,
      pathLabel: prefix.map((item) => item.label).join(" / "),
      spaceId: space?.id ?? null,
      rank: index === 0 ? 0 : 1,
      updatedAt: page.updated_at,
    });
  }

  return hits
    .toSorted((left, right) =>
      left.rank !== right.rank
        ? left.rank - right.rank
        : right.updatedAt.localeCompare(left.updatedAt),
    )
    .map(({ rank: _rank, updatedAt: _updatedAt, ...hit }) => hit);
}

type SilanNotesSearchKeyAction =
  | { readonly kind: "noop" }
  | { readonly kind: "move"; readonly nextIndex: number }
  | { readonly kind: "open"; readonly pageId: SilanWorkObjectId }
  | { readonly kind: "create"; readonly title: string }
  | { readonly kind: "clear" };

export function resolveSilanNotesSearchKeyAction(input: {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly isComposing: boolean;
  readonly query: string;
  readonly hits: ReadonlyArray<Pick<SilanNotesSearchHit, "id">>;
  readonly activeIndex: number;
  readonly canWrite: boolean;
}): SilanNotesSearchKeyAction {
  if (input.isComposing) return { kind: "noop" };
  if (input.key === "Escape") {
    return input.query.length > 0 ? { kind: "clear" } : { kind: "noop" };
  }
  const trimmed = input.query.trim();
  if (!trimmed) return { kind: "noop" };

  if (input.key === "ArrowDown" || input.key === "ArrowUp") {
    const count = input.hits.length;
    if (count === 0) return { kind: "noop" };
    const current = Math.max(0, Math.min(input.activeIndex, count - 1));
    const delta = input.key === "ArrowDown" ? 1 : -1;
    return { kind: "move", nextIndex: (current + delta + count) % count };
  }

  if (input.key === "Enter") {
    if (input.metaKey || input.ctrlKey) {
      return input.canWrite ? { kind: "create", title: trimmed } : { kind: "noop" };
    }
    if (input.hits.length === 0) return { kind: "noop" };
    const current = Math.max(0, Math.min(input.activeIndex, input.hits.length - 1));
    return { kind: "open", pageId: input.hits[current]!.id };
  }

  return { kind: "noop" };
}

export function resolveNewNoteTargetSpaceId(input: {
  readonly spaceFilter: SilanNotesSpaceFilter;
  readonly knownSpaceIds?: ReadonlySet<SilanSpaceId>;
  readonly explicitSpaceId?: SilanSpaceId | null | undefined;
}): SilanSpaceId | null {
  if (input.explicitSpaceId !== undefined) {
    if (input.explicitSpaceId === null) return null;
    if (input.knownSpaceIds && !input.knownSpaceIds.has(input.explicitSpaceId)) {
      return null;
    }
    return input.explicitSpaceId;
  }
  if (input.spaceFilter.kind === "space") {
    if (input.knownSpaceIds && !input.knownSpaceIds.has(input.spaceFilter.spaceId)) {
      return null;
    }
    return input.spaceFilter.spaceId;
  }
  return null;
}

export function extractNoteTocEntries(
  page: NotePage,
  untitledLabel: string,
): readonly SilanNoteTocEntry[] {
  const title = silanNotePageTitle(page, untitledLabel);
  const headings: SilanNoteTocEntry[] = [];

  const walk = (parentId: string | null) => {
    for (const block of orderedBlocks(page.block_tree, parentId)) {
      if (block.kind === "heading1" || block.kind === "heading2" || block.kind === "heading3") {
        const text = inlinePlainText(block.content).trim();
        if (text) {
          headings.push({
            id: block.id,
            level: block.kind === "heading1" ? 1 : block.kind === "heading2" ? 2 : 3,
            text,
          });
        }
      }
      walk(block.id);
    }
  };
  walk(null);

  if (headings.length === 0) return [];
  return [{ id: "__title__", level: 0, text: title }, ...headings];
}

export type SilanNotesUrlSyncAction =
  | { readonly kind: "noop" }
  | { readonly kind: "sync-store"; readonly pageId: SilanWorkObjectId };

/** Syncs the store from `/notes?pageId=` (deep link, Back/Forward); bare `/notes`
 *  stays on the index; store diffs from in-flight navigation are ignored. */
export function resolveSilanNotesUrlSync(input: {
  readonly urlPageId: SilanWorkObjectId | undefined;
  readonly storePageId: SilanWorkObjectId | null;
  readonly lastSyncedUrlPageId: SilanWorkObjectId | undefined;
  readonly hasSyncedOnce: boolean;
}): SilanNotesUrlSyncAction {
  const urlChanged = !input.hasSyncedOnce || input.urlPageId !== input.lastSyncedUrlPageId;
  if (input.urlPageId === undefined) return { kind: "noop" };
  if (urlChanged && input.urlPageId !== input.storePageId) {
    return { kind: "sync-store", pageId: input.urlPageId };
  }
  return { kind: "noop" };
}

// Write/review helpers live in silanNotesEditing.logic; re-exported here so
// existing imports from this module keep working.
export {
  computeInPlaceWritebackBlockChanges,
  resolveSilanNoteAuthorship,
} from "./silanNotesEditing.logic";
export type { SilanNoteBlockAuthorRecord } from "./silanNotesEditing.logic";
