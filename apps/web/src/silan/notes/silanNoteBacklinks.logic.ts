import { SilanWorkObjectId, type SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { NotePage } from "@t3tools/notes/core/types";
import type { DocumentWikiLinkCandidate } from "@t3tools/notes/editor/DocumentEditor";
import * as Schema from "effect/Schema";

import { resolveNoteEffectiveSpaceId, silanNotePageTitle } from "./silanNotes.logic";

const validWorkObjectId = Schema.is(SilanWorkObjectId);
const MAX_WIKILINK_CANDIDATES = 6;

function rankTitleMatch(titleLower: string, needle: string): number {
  if (!needle) return 0;
  if (titleLower.startsWith(needle)) return 0;
  if (titleLower.split(/[\s\-_/]+/).some((word) => word.startsWith(needle))) return 1;
  return titleLower.includes(needle) ? 2 : -1;
}

export function formatWikiLinkShortDate(
  iso: string | undefined,
  now: Date = new Date(),
): string | undefined {
  if (!iso) return undefined;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return undefined;
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
  }
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${month}/${day}`;
}

export function isWikiLinkCandidateVisibleInSpace(
  currentSpaceId: SilanSpaceId | null,
  candidateSpaceId: SilanSpaceId | null,
): boolean {
  if (currentSpaceId === null) {
    return candidateSpaceId === null;
  }
  return candidateSpaceId === currentSpaceId || candidateSpaceId === null;
}

export function resolveWikiLinkCandidates(input: {
  readonly query: string;
  readonly currentPageId: string;
  readonly currentSpaceId: SilanSpaceId | null;
  readonly pages: Readonly<Record<string, NotePage>>;
  readonly summaries: ReadonlyMap<SilanWorkObjectId, SilanNotePage>;
  readonly pendingSpaces: ReadonlyMap<SilanWorkObjectId, SilanSpaceId | null>;
  readonly untitledLabel: string;
  readonly otherSpaceLabel: string;
  readonly now?: Date | undefined;
  readonly limit?: number | undefined;
}): readonly DocumentWikiLinkCandidate[] {
  const {
    query,
    currentPageId,
    currentSpaceId,
    pages,
    summaries,
    pendingSpaces,
    untitledLabel,
    otherSpaceLabel,
    now,
    limit = MAX_WIKILINK_CANDIDATES,
  } = input;
  const needle = query.trim().toLowerCase();

  const entries: Array<{
    readonly page: NotePage;
    readonly name: string;
    readonly rank: number;
    readonly sameSpace: boolean;
    readonly updatedAt: string;
    readonly meta: string | undefined;
  }> = [];

  for (const page of Object.values(pages)) {
    if (page.archived || page.id === currentPageId) continue;
    const summary = validWorkObjectId(page.id) ? summaries.get(page.id) : undefined;
    if (summary && summary.lifecycle !== "active") continue;

    const candidateSpaceId = validWorkObjectId(page.id)
      ? resolveNoteEffectiveSpaceId({
          pageId: page.id,
          pages,
          summaries,
          pendingSpaces,
        })
      : null;

    if (!isWikiLinkCandidateVisibleInSpace(currentSpaceId, candidateSpaceId)) {
      continue;
    }

    const name = silanNotePageTitle(page, untitledLabel);
    const matchRank = rankTitleMatch(name.toLowerCase(), needle);
    if (matchRank < 0) continue;

    const sameSpace = candidateSpaceId === currentSpaceId;
    const updatedAt = summary?.updatedAt ?? page.updated_at ?? "";
    const shortDate = formatWikiLinkShortDate(updatedAt, now);
    // Same-space candidates never repeat the space name; unfiled items inside a space show "Other".
    const meta = sameSpace
      ? shortDate
      : shortDate
        ? `${otherSpaceLabel} · ${shortDate}`
        : otherSpaceLabel;

    entries.push({
      page,
      name,
      rank: matchRank,
      sameSpace,
      updatedAt,
      meta,
    });
  }

  entries.sort((left, right) => {
    if (left.rank !== right.rank) return left.rank - right.rank;
    if (left.sameSpace !== right.sameSpace) return left.sameSpace ? -1 : 1;
    const timeCmp = right.updatedAt.localeCompare(left.updatedAt);
    if (timeCmp !== 0) return timeCmp;
    return left.name.localeCompare(right.name);
  });

  return entries.slice(0, limit).map(({ page, name, meta }) => ({
    page,
    name,
    meta,
  }));
}

interface BacklinkExcerptSegment {
  readonly offset: number;
  readonly text: string;
  readonly highlight: boolean;
}

export function splitBacklinkExcerpt(
  excerpt: string,
  targetTitle: string,
): readonly BacklinkExcerptSegment[] {
  const cleanTitle = targetTitle.trim();
  if (!excerpt) return [];
  if (!cleanTitle) return [{ offset: 0, text: excerpt, highlight: false }];
  const lowerExcerpt = excerpt.toLowerCase();
  const lowerTitle = cleanTitle.toLowerCase();
  const segments: BacklinkExcerptSegment[] = [];
  let cursor = 0;
  for (;;) {
    const idx = lowerExcerpt.indexOf(lowerTitle, cursor);
    if (idx < 0) break;
    if (idx > cursor) {
      segments.push({ offset: cursor, text: excerpt.slice(cursor, idx), highlight: false });
    }
    segments.push({
      offset: idx,
      text: excerpt.slice(idx, idx + cleanTitle.length),
      highlight: true,
    });
    cursor = idx + cleanTitle.length;
  }
  if (cursor < excerpt.length) {
    segments.push({ offset: cursor, text: excerpt.slice(cursor), highlight: false });
  }
  return segments;
}
