import type { SilanSpaceId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import { pageAncestry } from "@t3tools/notes/core/page-tree";
import type { NotePage } from "@t3tools/notes/core/types";

import {
  isNotePinned,
  SILAN_NOTE_PINNED_PROP,
  silanNotePageTitle,
  type SilanNotesSpaceFilter,
} from "./silanNotes.logic";

export const SILAN_NOTES_INDEX_VIEWS = [
  "all",
  "pinned",
  "databases",
  "unassigned",
  "archived",
  "trashed",
] as const;
export type SilanNotesIndexView = (typeof SILAN_NOTES_INDEX_VIEWS)[number];

export interface SilanNotesIndexRow {
  readonly id: SilanWorkObjectId;
  readonly title: string;
  readonly parentTitle: string | null;
  readonly icon: string | null;
  readonly kind: "document" | "database";
  readonly pinned: boolean;
  readonly readOnly: boolean;
  readonly spaceId: SilanSpaceId | null;
  readonly subpageCount: number;
  readonly updatedAt: string;
  readonly lifecycle: SilanNotePage["lifecycle"];
}

export interface SilanNotesIndexSections {
  readonly pinned: readonly SilanNotesIndexRow[];
  readonly recent: readonly SilanNotesIndexRow[];
}

function summarySpaceId(summary: Pick<SilanNotePage, "spaceId"> | undefined): SilanSpaceId | null {
  return summary?.spaceId ?? null;
}

/** Builds the flat root-note rows for the standalone `/notes` index. A page is a
 *  row only when it has no active parent note; children surface as the parent's
 *  `subpageCount` badge instead. */
export function buildSilanNotesIndexRows(input: {
  readonly summaries: ReadonlyMap<SilanWorkObjectId, SilanNotePage>;
  readonly pages: Readonly<Record<string, NotePage>>;
  readonly pendingSpaces?: ReadonlyMap<SilanWorkObjectId, SilanSpaceId | null>;
  readonly untitledLabel: string;
}): readonly SilanNotesIndexRow[] {
  const activePages: Record<string, NotePage> = {};
  for (const [id, page] of Object.entries(input.pages)) {
    if (page && !page.archived) activePages[id] = page;
  }

  const activeIds = new Set<string>();
  const childCountByParent = new Map<string, number>();
  for (const summary of input.summaries.values()) {
    if (summary.lifecycle !== "active") continue;
    activeIds.add(summary.id);
  }
  for (const summary of input.summaries.values()) {
    if (summary.lifecycle !== "active") continue;
    const page = input.pages[summary.id];
    const parentId = page?.parent_id ?? summary.fields?.parent_id ?? null;
    if (parentId !== null && activeIds.has(parentId)) {
      childCountByParent.set(parentId, (childCountByParent.get(parentId) ?? 0) + 1);
    }
  }

  const resolveTitle = (id: string): string | null => {
    const targetPage = input.pages[id];
    if (targetPage) return silanNotePageTitle(targetPage, input.untitledLabel);
    const targetSummary = input.summaries.get(id as SilanWorkObjectId);
    if (targetSummary) return targetSummary.title.trim() || input.untitledLabel;
    return null;
  };

  const rows: SilanNotesIndexRow[] = [];
  for (const summary of input.summaries.values()) {
    const page = input.pages[summary.id];
    const parentId = page?.parent_id ?? summary.fields?.parent_id ?? null;
    const isFoldedActiveChild =
      summary.lifecycle === "active" && parentId !== null && activeIds.has(parentId);
    if (isFoldedActiveChild) continue;

    const parentTitle = parentId !== null ? resolveTitle(parentId) : null;

    const rootSpaceId = (() => {
      if (summary.lifecycle === "active") {
        const trail = pageAncestry(activePages, summary.id);
        const rootId = (trail[0]?.id ?? summary.id) as SilanWorkObjectId;
        if (input.pendingSpaces?.has(rootId)) {
          return input.pendingSpaces.get(rootId) ?? null;
        }
        return summarySpaceId(input.summaries.get(rootId));
      }
      if (input.pendingSpaces?.has(summary.id)) {
        return input.pendingSpaces.get(summary.id) ?? null;
      }
      return summarySpaceId(summary);
    })();

    const pinned =
      page !== undefined
        ? isNotePinned(page)
        : summary.fields?.properties?.[SILAN_NOTE_PINNED_PROP] === "true";
    const kind: "document" | "database" =
      (page?.kind ?? summary.fields?.kind) === "database" ? "database" : "document";
    const icon = page?.icon.trim() || summary.fields?.icon?.trim() || null;
    const title = page
      ? silanNotePageTitle(page, input.untitledLabel)
      : summary.title.trim() || input.untitledLabel;

    rows.push({
      id: summary.id,
      title,
      parentTitle,
      icon,
      kind,
      pinned,
      readOnly: summary.readOnly,
      spaceId: rootSpaceId,
      subpageCount: childCountByParent.get(summary.id) ?? 0,
      updatedAt: page?.updated_at ?? summary.updatedAt,
      lifecycle: summary.lifecycle,
    });
  }

  return rows.toSorted((left, right) => {
    const timeCmp = right.updatedAt.localeCompare(left.updatedAt);
    if (timeCmp !== 0) return timeCmp;
    return left.id.localeCompare(right.id);
  });
}

function matchesIndexView(row: SilanNotesIndexRow, view: SilanNotesIndexView): boolean {
  switch (view) {
    case "all":
      return row.lifecycle === "active";
    case "pinned":
      return row.lifecycle === "active" && row.pinned;
    case "databases":
      return row.lifecycle === "active" && row.kind === "database";
    case "unassigned":
      return row.lifecycle === "active" && row.spaceId === null;
    case "archived":
      return row.lifecycle === "archived";
    case "trashed":
      return row.lifecycle === "trashed";
  }
}

function matchesSpaceFilter(row: SilanNotesIndexRow, filter: SilanNotesSpaceFilter): boolean {
  if (filter.kind === "space") return row.spaceId === filter.spaceId;
  if (filter.kind === "other") return row.spaceId === null;
  return true;
}

/** Falls back to "all" when the persisted space filter points at a deleted space. */
export function resolveSilanNotesIndexSpaceFilter(
  spaceFilter: SilanNotesSpaceFilter,
  knownSpaceIds: ReadonlySet<SilanSpaceId>,
): SilanNotesSpaceFilter {
  if (spaceFilter.kind === "space" && !knownSpaceIds.has(spaceFilter.spaceId)) {
    return { kind: "all" };
  }
  return spaceFilter;
}

export function partitionSilanNotesIndexRows(input: {
  readonly rows: readonly SilanNotesIndexRow[];
  readonly view: SilanNotesIndexView;
  readonly spaceFilter: SilanNotesSpaceFilter;
}): {
  readonly counts: Readonly<Record<SilanNotesIndexView, number>>;
  readonly sections: SilanNotesIndexSections;
  readonly visible: readonly SilanNotesIndexRow[];
} {
  const scoped = input.rows.filter((row) => matchesSpaceFilter(row, input.spaceFilter));
  const counts = Object.fromEntries(
    SILAN_NOTES_INDEX_VIEWS.map((view) => [
      view,
      scoped.filter((row) => matchesIndexView(row, view)).length,
    ]),
  ) as Record<SilanNotesIndexView, number>;
  const visible = scoped.filter((row) => matchesIndexView(row, input.view));
  const pinned = input.view === "all" ? visible.filter((row) => row.pinned) : [];
  const recent = input.view === "all" ? visible.filter((row) => !row.pinned) : visible;
  return { counts, sections: { pinned, recent }, visible };
}

/** Compact `updatedAt` for index rows: today -> HH:mm, yesterday -> localized
 *  label, anything older -> numeric month/day. */
export function formatSilanNotesIndexTimestamp(
  isoDate: string,
  nowIso: string,
  locale: string,
  yesterdayLabel: string,
): string {
  const date = new Date(isoDate);
  const now = new Date(nowIso);
  if (Number.isNaN(date.getTime())) return "";
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return new Intl.DateTimeFormat(locale, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
  }
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  if (isYesterday) return yesterdayLabel;
  return new Intl.DateTimeFormat(locale, {
    month: "numeric",
    day: "numeric",
  }).format(date);
}
