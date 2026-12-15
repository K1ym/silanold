import type {
  SilanSidebarBotRow,
  SilanSidebarGroupRow,
  SilanSidebarHelpingItem,
  SilanSidebarRingState,
} from "@t3tools/client-runtime/state/silan";
import type {
  SilanConversation,
  SilanConversationId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { NotePage } from "@t3tools/notes/core/types";

import { SILAN_NOTE_PINNED_PROP } from "../notes/silanNotes.logic";

export const MAX_SIDEBAR_SPACE_NOTES = 4;

interface PartitionedSilanSidebarCompanions {
  readonly spaceGroupsBySpaceId: ReadonlyMap<string, ReadonlyArray<SilanSidebarGroupRow>>;
  readonly standaloneGroups: ReadonlyArray<SilanSidebarGroupRow>;
  readonly temporaryBots: ReadonlyArray<SilanSidebarBotRow>;
}

export function partitionSilanSidebarCompanions(input: {
  readonly helpingItems: ReadonlyArray<SilanSidebarHelpingItem>;
  readonly groupSpaceIdById: ReadonlyMap<string, string | null>;
  readonly visibleSpaceIds: ReadonlySet<string>;
}): PartitionedSilanSidebarCompanions {
  const spaceGroupsBySpaceId = new Map<string, SilanSidebarGroupRow[]>();
  const standaloneGroups: SilanSidebarGroupRow[] = [];
  const temporaryBots: SilanSidebarBotRow[] = [];

  for (const item of input.helpingItems) {
    if (item.kind === "temporaryBot") {
      temporaryBots.push(item.bot);
      continue;
    }
    const boundSpaceId = input.groupSpaceIdById.get(item.group.id) ?? null;
    if (boundSpaceId !== null && input.visibleSpaceIds.has(boundSpaceId)) {
      const existing = spaceGroupsBySpaceId.get(boundSpaceId);
      if (existing) existing.push(item.group);
      else spaceGroupsBySpaceId.set(boundSpaceId, [item.group]);
    } else {
      standaloneGroups.push(item.group);
    }
  }

  return {
    spaceGroupsBySpaceId,
    standaloneGroups,
    temporaryBots,
  };
}

export interface SilanSidebarNoteRow {
  readonly id: SilanWorkObjectId;
  readonly title: string;
  readonly kind: "document" | "database";
  readonly icon: string | null;
  readonly spaceId: SilanSpaceId | null;
  readonly pinned: boolean;
  readonly isRootInSpace: boolean;
  readonly rowOrder: number | null;
  readonly updatedAt: string;
}

export interface SilanSidebarSpaceNotesBucket {
  readonly notes: ReadonlyArray<SilanSidebarNoteRow>;
  readonly totalCount: number;
  readonly overflowCount: number;
}

function readSummaryPinned(summary: SilanNotePage | undefined): boolean {
  if (!summary?.fields) return false;
  if (summary.fields.favorite === true) return true;
  const props = summary.fields.properties;
  return props !== null && props !== undefined && props[SILAN_NOTE_PINNED_PROP] === "true";
}

function readPagePinned(page: NotePage | undefined): boolean {
  if (!page) return false;
  return page.properties?.[SILAN_NOTE_PINNED_PROP] === "true";
}

function compareSidebarNotes(left: SilanSidebarNoteRow, right: SilanSidebarNoteRow): number {
  if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
  if (left.isRootInSpace !== right.isRootInSpace) return left.isRootInSpace ? -1 : 1;
  if (left.rowOrder !== null && right.rowOrder !== null && left.rowOrder !== right.rowOrder) {
    return left.rowOrder - right.rowOrder;
  }
  if (left.rowOrder !== null && right.rowOrder === null) return -1;
  if (left.rowOrder === null && right.rowOrder !== null) return 1;
  const timeCmp = right.updatedAt.localeCompare(left.updatedAt);
  if (timeCmp !== 0) return timeCmp;
  return left.id.localeCompare(right.id);
}

export function deriveSilanSidebarNotes(input: {
  readonly pages?: Readonly<Record<string, NotePage>> | undefined;
  readonly summaries?: ReadonlyMap<SilanWorkObjectId, SilanNotePage> | undefined;
  readonly pendingSpaces?: ReadonlyMap<SilanWorkObjectId, SilanSpaceId | null> | undefined;
  readonly maxNotesPerSpace?: number | undefined;
}): {
  readonly pinnedNotes: ReadonlyArray<SilanSidebarNoteRow>;
  readonly bySpaceId: ReadonlyMap<string, SilanSidebarSpaceNotesBucket>;
} {
  const pages = input.pages ?? {};
  const summaries = input.summaries;
  const pendingSpaces = input.pendingSpaces;
  const limit = Math.max(1, input.maxNotesPerSpace ?? MAX_SIDEBAR_SPACE_NOTES);

  const candidateIds = new Set<string>(Object.keys(pages));
  if (summaries) {
    for (const id of summaries.keys()) {
      candidateIds.add(id);
    }
  }

  const isActiveId = (rawId: string): boolean => {
    const page = pages[rawId];
    const summary = summaries?.get(rawId as SilanWorkObjectId);
    if (page?.archived) return false;
    if (summary && summary.lifecycle !== "active") return false;
    return page !== undefined || summary !== undefined;
  };

  const parentOf = (rawId: string): string | null => {
    const page = pages[rawId];
    const summary = summaries?.get(rawId as SilanWorkObjectId);
    return page?.parent_id ?? summary?.fields?.parent_id ?? null;
  };

  const resolveRootId = (rawId: string): SilanWorkObjectId => {
    const visited = new Set<string>([rawId]);
    let current = rawId;
    while (true) {
      const parentId = parentOf(current);
      if (!parentId || visited.has(parentId) || !isActiveId(parentId)) {
        return current as SilanWorkObjectId;
      }
      visited.add(parentId);
      current = parentId;
    }
  };

  const resolveSpaceOf = (rawId: string): SilanSpaceId | null => {
    const rootId = resolveRootId(rawId);
    if (pendingSpaces?.has(rootId)) {
      return pendingSpaces.get(rootId) ?? null;
    }
    return summaries?.get(rootId)?.spaceId ?? null;
  };

  const activeNotes: SilanSidebarNoteRow[] = [];
  for (const rawId of candidateIds) {
    if (!isActiveId(rawId)) continue;
    const id = rawId as SilanWorkObjectId;
    const page = pages[rawId];
    const summary = summaries?.get(id);
    const spaceId = resolveSpaceOf(rawId);
    const parentId = parentOf(rawId);
    const parentInSameSpace =
      parentId !== null && isActiveId(parentId) && resolveSpaceOf(parentId) === spaceId;
    const rawKind = page?.kind ?? summary?.fields?.kind;
    const rawIcon =
      (typeof page?.icon === "string" ? page.icon : summary?.fields?.icon)?.trim() ?? "";
    const rowOrder =
      typeof page?.row_order === "number"
        ? page.row_order
        : typeof summary?.fields?.row_order === "number"
          ? summary.fields.row_order
          : null;

    activeNotes.push({
      id,
      title: (page?.title ?? summary?.title ?? "").trim(),
      kind: rawKind === "database" ? "database" : "document",
      icon: rawIcon.length > 0 ? rawIcon : null,
      spaceId,
      pinned: readPagePinned(page) || readSummaryPinned(summary),
      isRootInSpace: !parentInSameSpace,
      rowOrder,
      updatedAt: page?.updated_at ?? summary?.updatedAt ?? "",
    });
  }

  activeNotes.sort(compareSidebarNotes);

  const pinnedNotes = activeNotes.filter((note) => note.pinned);
  const grouped = new Map<string, SilanSidebarNoteRow[]>();
  for (const note of activeNotes) {
    if (note.spaceId === null) continue;
    const bucket = grouped.get(note.spaceId);
    if (bucket) bucket.push(note);
    else grouped.set(note.spaceId, [note]);
  }

  const bySpaceId = new Map<string, SilanSidebarSpaceNotesBucket>();
  for (const [spaceId, bucket] of grouped) {
    bySpaceId.set(spaceId, {
      notes: bucket.slice(0, limit),
      totalCount: bucket.length,
      overflowCount: Math.max(0, bucket.length - limit),
    });
  }

  return { pinnedNotes, bySpaceId };
}

export type SilanSidebarPinnedItem =
  | {
      readonly key: string;
      readonly kind: "topic";
      readonly conversationId: SilanConversationId;
      readonly title: string | null;
      readonly busy: boolean;
      readonly updatedAt: string;
    }
  | {
      readonly key: string;
      readonly kind: "note";
      readonly note: SilanSidebarNoteRow;
    }
  | {
      readonly key: string;
      readonly kind: "bot";
      readonly bot: SilanSidebarBotRow;
    };

export function collectSilanSidebarPinnedItems(input: {
  readonly conversations: ReadonlyArray<SilanConversation>;
  readonly pinnedTopicIds: ReadonlyArray<string>;
  readonly busyConversationIds: ReadonlySet<SilanConversationId>;
  readonly groupConversationIds?: ReadonlySet<SilanConversationId> | undefined;
  readonly pinnedNotes: ReadonlyArray<SilanSidebarNoteRow>;
  readonly bots: ReadonlyArray<SilanSidebarBotRow>;
}): ReadonlyArray<SilanSidebarPinnedItem> {
  const items: SilanSidebarPinnedItem[] = [];
  const groupConvs = input.groupConversationIds ?? new Set<SilanConversationId>();
  const convById = new Map<string, SilanConversation>();
  for (const conv of input.conversations) {
    if (conv.lifecycle === "active" && !groupConvs.has(conv.id)) {
      convById.set(conv.id, conv);
    }
  }

  const seenTopics = new Set<string>();
  for (const rawId of input.pinnedTopicIds) {
    if (seenTopics.has(rawId)) continue;
    const conv = convById.get(rawId);
    if (!conv) continue;
    seenTopics.add(rawId);
    items.push({
      key: `topic:${conv.id}`,
      kind: "topic",
      conversationId: conv.id,
      title: conv.title,
      busy: input.busyConversationIds.has(conv.id),
      updatedAt: conv.lastMessageAt ?? conv.updatedAt,
    });
  }

  for (const note of input.pinnedNotes) {
    items.push({
      key: `note:${note.id}`,
      kind: "note",
      note,
    });
  }

  const seenBots = new Set<string>();
  for (const bot of input.bots) {
    if (!bot.pinned || seenBots.has(bot.id)) continue;
    seenBots.add(bot.id);
    items.push({
      key: `bot:${bot.id}`,
      kind: "bot",
      bot,
    });
  }

  return items;
}

export type SilanSidebarCompanionEntry =
  | { readonly key: string; readonly kind: "group"; readonly group: SilanSidebarGroupRow }
  | { readonly key: string; readonly kind: "bot"; readonly bot: SilanSidebarBotRow };

const COMPANION_RING_URGENCY: Readonly<Record<SilanSidebarRingState, number>> = {
  wait: 4,
  err: 3,
  work: 2,
  think: 1,
  idle: 0,
};

function companionEntryPriority(entry: SilanSidebarCompanionEntry): number {
  if (entry.kind === "group") {
    const ringScore = COMPANION_RING_URGENCY[entry.group.ringState];
    const runningBonus = entry.group.runningBotIds.length > 0 ? 2 : 0;
    return Math.max(ringScore, runningBonus) * 10 + 1;
  }
  const ringScore = COMPANION_RING_URGENCY[entry.bot.ringState];
  const busyScore = entry.bot.isBusy ? 2 : 0;
  const urgency = Math.max(ringScore, busyScore);
  if (urgency > 0) return urgency * 10 + 2;
  if (entry.bot.pinned) return 5;
  return entry.bot.tenancy === "temporary" ? 3 : 2;
}

export function mergeSilanSidebarCompanions(input: {
  readonly standaloneGroups: ReadonlyArray<SilanSidebarGroupRow>;
  readonly temporaryBots: ReadonlyArray<SilanSidebarBotRow>;
  readonly categoryBots: ReadonlyArray<SilanSidebarBotRow>;
}): ReadonlyArray<SilanSidebarCompanionEntry> {
  const entries: SilanSidebarCompanionEntry[] = [];
  const seenGroupIds = new Set<string>();
  for (const group of input.standaloneGroups) {
    if (seenGroupIds.has(group.id)) continue;
    seenGroupIds.add(group.id);
    entries.push({ key: `group:${group.id}`, kind: "group", group });
  }

  const seenBotIds = new Set<string>();
  for (const bot of [...input.temporaryBots, ...input.categoryBots]) {
    if (seenBotIds.has(bot.id)) continue;
    seenBotIds.add(bot.id);
    entries.push({ key: `bot:${bot.id}`, kind: "bot", bot });
  }

  return entries.toSorted(
    (left, right) => companionEntryPriority(right) - companionEntryPriority(left),
  );
}
