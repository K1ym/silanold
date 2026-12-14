// @effect-diagnostics globalDate:off -- Inbox local today bounds follow the user's device calendar.
import type { SilanNowThreadInput } from "@t3tools/client-runtime/state/silan";
import type { ThreadId } from "@t3tools/contracts";
import type {
  SilanBotDecision,
  SilanBotGroup,
  SilanBotGroupId,
  SilanBotId,
  SilanBotRosterEntry,
  SilanBotThreadAssignment,
} from "@t3tools/contracts/silan/bots";
import type { SilanCredentialRequestRecord } from "@t3tools/contracts/silan/credentials";
import type {
  SilanConversation,
  SilanConversationId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import type { SilanWork, SilanWorkId, SilanWorkProgress } from "@t3tools/contracts/silan/work";

import { workAskKeyboardAction } from "../chat/thinking/WorkApproval.logic";
import {
  CATEGORY_URGENCY_RANK,
  parseSilanInboxSpaceFilter,
  validateSilanInboxSearch as validateBaseSilanInboxSearch,
  type SilanInboxActionMutation,
  type SilanInboxCard,
  type SilanInboxCardButton,
  type SilanInboxCategory,
  type SilanInboxProjectedView,
  type SilanInboxSearch as BaseSilanInboxSearch,
  type SilanInboxSourceLink,
  type SilanInboxSpaceBadge,
  type SilanInboxSpaceChip,
  type SilanInboxSpaceFilter,
  type SilanInboxStats,
} from "./silanInbox.types";
import {
  buildSpaceLookupMaps,
  projectBotDecisionCards,
  projectBotProposalCards,
  projectCredentialRequestCards,
  projectThreadCards,
  type InboxProjectionLookup,
} from "./silanInboxProjectors.logic";
import { projectWorkCards } from "./silanInboxWorkProjector.logic";

export interface SilanInboxSearch extends BaseSilanInboxSearch {
  readonly legacy?: "1";
}

export function validateSilanInboxSearch(search: Record<string, unknown>): SilanInboxSearch {
  const base = validateBaseSilanInboxSearch(search);
  return search.legacy === "1" || search.legacy === 1 ? { ...base, legacy: "1" } : base;
}

export {
  parseSilanInboxSpaceFilter,
  type SilanInboxActionMutation,
  type SilanInboxCard,
  type SilanInboxCardButton,
  type SilanInboxCategory,
  type SilanInboxProjectedView,
  type SilanInboxSourceLink,
  type SilanInboxSpaceBadge,
  type SilanInboxSpaceChip,
  type SilanInboxSpaceFilter,
  type SilanInboxStats,
};

function localDayBounds(now: Date): { readonly startMs: number; readonly endMs: number } {
  const startMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const endMs = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  return { startMs, endMs };
}

function matchesSpaceFilter(card: SilanInboxCard, filter: SilanInboxSpaceFilter): boolean {
  if (filter.kind === "all") return true;
  if (filter.kind === "other") return card.space === null;
  return card.space?.spaceId === filter.spaceId;
}

function computeStats(cards: ReadonlyArray<SilanInboxCard>): SilanInboxStats {
  let urgentApprovalCount = 0;
  let proposalAndAskCount = 0;
  let acceptanceCount = 0;
  for (const card of cards) {
    if (card.category === "approve" || card.category === "credential") urgentApprovalCount += 1;
    else if (card.category === "propose" || card.category === "ask") proposalAndAskCount += 1;
    else if (card.category === "accept") acceptanceCount += 1;
  }
  return {
    totalCount: cards.length,
    urgentApprovalCount,
    proposalAndAskCount,
    acceptanceCount,
  };
}

export function projectSilanInboxView(input: {
  readonly now: Date;
  readonly bots?: ReadonlyArray<SilanBotRosterEntry> | undefined;
  readonly botDecisions?: ReadonlyArray<SilanBotDecision> | undefined;
  readonly threadAssignments?: ReadonlyArray<SilanBotThreadAssignment> | undefined;
  readonly groups?: ReadonlyArray<SilanBotGroup> | undefined;
  readonly works?: ReadonlyArray<SilanWork> | undefined;
  readonly workProgressById?: ReadonlyMap<SilanWorkId, SilanWorkProgress> | undefined;
  readonly credentialRequests?: ReadonlyArray<SilanCredentialRequestRecord> | undefined;
  readonly threads?: ReadonlyArray<SilanNowThreadInput> | undefined;
  readonly delegatedUnderParentKeys?: ReadonlySet<string> | undefined;
  readonly spaces?: ReadonlyArray<SilanSpaceEntry> | undefined;
  readonly conversations?:
    | ReadonlyArray<Pick<SilanConversation, "id" | "title" | "spaceId">>
    | undefined;
  readonly notes?: ReadonlyArray<Pick<SilanNotePage, "id" | "title" | "spaceId">> | undefined;
  readonly memoryEntries?: ReadonlyArray<Pick<SilanMemoryEntry, "status">> | undefined;
  readonly waitingMemoryCount?: number | undefined;
  readonly spaceFilter: SilanInboxSpaceFilter;
}): SilanInboxProjectedView {
  const nowMs = input.now.getTime();
  const nowIso = input.now.toISOString();
  const { startMs, endMs } = localDayBounds(input.now);

  const spaces = input.spaces ?? [];
  const { spacesById, spaceByProjectId } = buildSpaceLookupMaps(spaces);

  const botsById = new Map<SilanBotId, SilanBotRosterEntry>();
  for (const bot of input.bots ?? []) botsById.set(bot.id, bot);

  const assignmentsByThreadId = new Map<ThreadId, SilanBotThreadAssignment>();
  for (const assignment of input.threadAssignments ?? []) {
    assignmentsByThreadId.set(assignment.threadId, assignment);
  }

  const groupsById = new Map<SilanBotGroupId, SilanBotGroup>();
  for (const group of input.groups ?? []) groupsById.set(group.id, group);

  const conversationsById = new Map<
    SilanConversationId,
    Pick<SilanConversation, "id" | "title" | "spaceId">
  >();
  for (const conv of input.conversations ?? []) conversationsById.set(conv.id, conv);

  const worksById = new Map<SilanWorkId, SilanWork>();
  for (const work of input.works ?? []) {
    if (!worksById.has(work.id)) worksById.set(work.id, work);
  }

  const resolveSpaceBadge: InboxProjectionLookup["resolveSpaceBadge"] = (candidates, sealState) => {
    const direct = candidates.spaceId ? spacesById.get(candidates.spaceId) : undefined;
    if (direct) return { spaceId: direct.id, title: direct.title, sealState };
    const convSpaceId = candidates.conversationId
      ? conversationsById.get(candidates.conversationId)?.spaceId
      : undefined;
    const fromConv = convSpaceId ? spacesById.get(convSpaceId) : undefined;
    if (fromConv) return { spaceId: fromConv.id, title: fromConv.title, sealState };
    const fromProject = candidates.projectId
      ? spaceByProjectId.get(candidates.projectId)
      : undefined;
    if (fromProject) return { spaceId: fromProject.id, title: fromProject.title, sealState };
    return null;
  };

  const lookup: InboxProjectionLookup = {
    nowMs,
    nowIso,
    startMs,
    endMs,
    botsById,
    assignmentsByThreadId,
    groupsById,
    conversationsById,
    worksById,
    notes: input.notes ?? [],
    resolveSpaceBadge,
  };

  const coveredWorkIds = new Set<SilanWorkId>();
  const coveredThreadIds = new Set<ThreadId>();

  const credentialCards = projectCredentialRequestCards(
    input.credentialRequests ?? [],
    lookup,
    coveredWorkIds,
    coveredThreadIds,
  );
  const botDecisionCards = projectBotDecisionCards(
    input.botDecisions ?? [],
    lookup,
    coveredWorkIds,
    coveredThreadIds,
  );
  const botProposalCards = projectBotProposalCards(input.bots ?? [], lookup);
  const workProjection = projectWorkCards(
    worksById,
    input.workProgressById,
    lookup,
    coveredWorkIds,
    coveredThreadIds,
  );
  const threadProjection = projectThreadCards(
    input.threads ?? [],
    input.delegatedUnderParentKeys,
    lookup,
    coveredThreadIds,
  );

  const allCards: SilanInboxCard[] = [
    ...credentialCards,
    ...botDecisionCards,
    ...botProposalCards,
    ...workProjection.cards,
    ...threadProjection.cards,
  ];
  const completedTodayCount =
    workProjection.completedTodayCount + threadProjection.completedTodayCount;

  // Sort by urgency rank (`credential`/`approve` > `propose` > `ask` > `accept`), then newest first.
  allCards.sort((left, right) => {
    const rankDiff = CATEGORY_URGENCY_RANK[left.category] - CATEGORY_URGENCY_RANK[right.category];
    if (rankDiff !== 0) return rankDiff;
    return right.recordedAtMs - left.recordedAtMs;
  });

  const countBySpaceId = new Map<SilanSpaceId, number>();
  let otherCount = 0;
  for (const card of allCards) {
    if (card.space) {
      countBySpaceId.set(card.space.spaceId, (countBySpaceId.get(card.space.spaceId) ?? 0) + 1);
    } else {
      otherCount += 1;
    }
  }

  const spaceChips: SilanInboxSpaceChip[] = [
    {
      id: "all",
      filterValue: "all",
      kind: "all",
      spaceId: null,
      title: null,
      count: allCards.length,
    },
    ...spaces
      .filter((space) => space.status === "active" || (countBySpaceId.get(space.id) ?? 0) > 0)
      .map((space) => ({
        id: `space:${space.id}`,
        filterValue: space.id,
        kind: "space" as const,
        spaceId: space.id,
        title: space.title,
        count: countBySpaceId.get(space.id) ?? 0,
      })),
    {
      id: "other",
      filterValue: "other",
      kind: "other",
      spaceId: null,
      title: null,
      count: otherCount,
    },
  ];

  const effectiveFilter: SilanInboxSpaceFilter =
    input.spaceFilter.kind === "space" && !spacesById.has(input.spaceFilter.spaceId)
      ? { kind: "all" }
      : input.spaceFilter;

  const visibleCards = allCards.filter((card) => matchesSpaceFilter(card, effectiveFilter));
  const stats = computeStats(visibleCards);
  const topUrgentCard = visibleCards.find((card) => card.urgent) ?? null;

  const activeSpaceTitle =
    effectiveFilter.kind === "space"
      ? (spacesById.get(effectiveFilter.spaceId)?.title ?? null)
      : null;

  const candidateGuessCount =
    input.waitingMemoryCount ??
    (input.memoryEntries ?? []).filter((entry) => entry.status === "candidate").length;

  return {
    allCards,
    visibleCards,
    stats,
    totalUnfilteredCount: allCards.length,
    activeSpaceTitle,
    topUrgentCard,
    spaceChips,
    completedTodayCount,
    candidateGuessCount,
  };
}

export function countSilanRemotePendingItems(input: {
  readonly now: Date;
  readonly bots?: ReadonlyArray<SilanBotRosterEntry> | undefined;
  readonly botDecisions?: ReadonlyArray<SilanBotDecision> | undefined;
  readonly works?: ReadonlyArray<SilanWork> | undefined;
  readonly credentialRequests?: ReadonlyArray<SilanCredentialRequestRecord> | undefined;
}): number {
  return projectSilanInboxView({
    now: input.now,
    bots: input.bots,
    botDecisions: input.botDecisions,
    works: input.works,
    credentialRequests: input.credentialRequests,
    spaceFilter: { kind: "all" },
  }).totalUnfilteredCount;
}

export type SilanInboxKeyboardAction =
  | "selectNext"
  | "selectPrev"
  | "clearSelection"
  | "togglePreview"
  | "primary"
  | "reject"
  | "snooze"
  | "undo"
  | null;

export function resolveSilanInboxCardShortcutButtons(card: Pick<SilanInboxCard, "actions">): {
  readonly primary: SilanInboxCardButton | null;
  readonly reject: SilanInboxCardButton | null;
} {
  const primary =
    card.actions.find((btn) => btn.shortcutHint === "enter") ??
    card.actions.find((btn) => btn.tone === "primary") ??
    null;
  const reject = card.actions.find((btn) => btn.shortcutHint === "reject") ?? null;
  return { primary, reject };
}

export function stepSilanInboxSelection(
  cardKeys: ReadonlyArray<string>,
  currentKey: string | null,
  direction: "next" | "prev",
): string | null {
  if (cardKeys.length === 0) return null;
  const currentIndex = currentKey === null ? -1 : cardKeys.indexOf(currentKey);
  if (currentIndex === -1) {
    return direction === "next" ? (cardKeys[0] ?? null) : (cardKeys.at(-1) ?? null);
  }
  const nextIndex =
    direction === "next"
      ? Math.min(cardKeys.length - 1, currentIndex + 1)
      : Math.max(0, currentIndex - 1);
  return cardKeys[nextIndex] ?? null;
}

export function resolveSilanInboxKeyboardAction(input: {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly isComposing: boolean;
  readonly defaultPrevented: boolean;
  readonly onTextInput: boolean;
  readonly onInteractiveChild: boolean;
  readonly hasSelectedCard: boolean;
  readonly canPrimary: boolean;
  readonly canReject: boolean;
  readonly canUndo?: boolean | undefined;
  readonly cardCount: number;
}): SilanInboxKeyboardAction {
  if (input.defaultPrevented || input.onTextInput || input.isComposing) {
    return null;
  }

  if (
    (input.metaKey || input.ctrlKey) &&
    !input.altKey &&
    !input.shiftKey &&
    input.key.toLowerCase() === "z"
  ) {
    return input.canUndo ? "undo" : null;
  }

  if (
    input.onInteractiveChild ||
    input.metaKey ||
    input.ctrlKey ||
    input.altKey ||
    input.shiftKey
  ) {
    return null;
  }

  if (input.key === "Escape") {
    return input.hasSelectedCard ? "clearSelection" : null;
  }

  const lowerKey = input.key.toLowerCase();
  if (lowerKey === "j" || input.key === "ArrowDown") {
    return input.cardCount > 0 ? "selectNext" : null;
  }
  if (lowerKey === "k" || input.key === "ArrowUp") {
    return input.cardCount > 0 ? "selectPrev" : null;
  }

  if (!input.hasSelectedCard) {
    return null;
  }

  if (input.key === " ") {
    return "togglePreview";
  }

  if (input.key === "1") {
    return input.canPrimary ? "primary" : null;
  }

  if (input.key === "Enter") {
    return workAskKeyboardAction({
      ...input,
      canPrimary: input.canPrimary,
      canSecondary: false,
    }) === "primary"
      ? "primary"
      : null;
  }

  if (input.key === "2" || lowerKey === "d" || input.key === "Backspace") {
    return input.canReject ? "reject" : null;
  }

  if (lowerKey === "h") {
    return "snooze";
  }

  return null;
}
