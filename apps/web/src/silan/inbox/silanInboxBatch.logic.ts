import type { SilanInboxActionMutation, SilanInboxCard } from "./silanInbox.types";

/** How far an approved task can reach; deletions never join a batch. */
export type SilanInboxBatchRisk = "sandbox" | "branch" | "folder";

export type SilanInboxBatchApproveMutation = Extract<
  SilanInboxActionMutation,
  { readonly kind: "workDecision" }
>;

export interface SilanInboxBatchCandidate {
  readonly cardKey: string;
  readonly groupKey: string;
  readonly risk: SilanInboxBatchRisk;
  readonly mutation: SilanInboxBatchApproveMutation;
}

export interface SilanInboxBatchGroup {
  readonly groupKey: string;
  readonly risk: SilanInboxBatchRisk;
  readonly sourceName: string | null;
  readonly spaceTitle: string | null;
  readonly cardKeys: ReadonlyArray<string>;
}

function riskForCard(card: SilanInboxCard): SilanInboxBatchRisk {
  switch (card.work?.resource.kind) {
    case "mountedFolder":
      return "folder";
    case "projectWorktree":
      return "branch";
    default:
      return "sandbox";
  }
}

/**
 * A pending task approval that can be allowed together with others from the same source
 * (the same Bot or Silan, in the same space) at the same risk tier. Delete requests and
 * anything that is not a plain "Allow" stay one at a time.
 */
export function silanInboxBatchCandidate(card: SilanInboxCard): SilanInboxBatchCandidate | null {
  if (card.category !== "approve" || card.work?.status !== "proposed") return null;
  const allow = card.actions.find((action) => action.labelKind === "allow");
  if (!allow || allow.mutation.kind !== "workDecision" || allow.mutation.action !== "approve") {
    return null;
  }
  const risk = riskForCard(card);
  const source = card.actor.kind === "bot" ? `bot:${card.actor.botId}` : "silan";
  return {
    cardKey: card.key,
    groupKey: `${source}|${card.space?.spaceId ?? "none"}|${risk}`,
    risk,
    mutation: allow.mutation,
  };
}

/** Groups of two or more cards that may be allowed together, in list order. */
export function groupSilanInboxBatches(
  cards: ReadonlyArray<SilanInboxCard>,
): ReadonlyArray<SilanInboxBatchGroup> {
  const groups = new Map<string, { group: SilanInboxBatchGroup; keys: string[] }>();
  for (const card of cards) {
    const candidate = silanInboxBatchCandidate(card);
    if (!candidate) continue;
    const existing = groups.get(candidate.groupKey);
    if (existing) {
      existing.keys.push(card.key);
      continue;
    }
    const keys = [card.key];
    groups.set(candidate.groupKey, {
      keys,
      group: {
        groupKey: candidate.groupKey,
        risk: candidate.risk,
        sourceName: card.actor.kind === "bot" ? card.actor.name : null,
        spaceTitle: card.space?.title ?? null,
        cardKeys: keys,
      },
    });
  }
  return [...groups.values()]
    .filter((entry) => entry.keys.length > 1)
    .map((entry) => ({ ...entry.group, cardKeys: [...entry.keys] }));
}

/** Keeps only selections that are still visible and share the group of the first visible one. */
export function normalizeSilanInboxBatchSelection(
  selected: ReadonlyArray<string>,
  groups: ReadonlyArray<SilanInboxBatchGroup>,
): { readonly group: SilanInboxBatchGroup | null; readonly cardKeys: ReadonlyArray<string> } {
  let group: SilanInboxBatchGroup | undefined;
  for (const key of selected) {
    group = groups.find((entry) => entry.cardKeys.includes(key));
    if (group) break;
  }
  if (!group) return { group: null, cardKeys: [] };
  return { group, cardKeys: selected.filter((key) => group.cardKeys.includes(key)) };
}

export function toggleSilanInboxBatchSelection(
  selected: ReadonlyArray<string>,
  cardKey: string,
  groups: ReadonlyArray<SilanInboxBatchGroup>,
): ReadonlyArray<string> {
  if (selected.includes(cardKey)) return selected.filter((key) => key !== cardKey);
  const current = normalizeSilanInboxBatchSelection(selected, groups);
  const target = groups.find((entry) => entry.cardKeys.includes(cardKey));
  if (!target) return current.cardKeys;
  // Picking a card from another source or risk tier starts a new selection.
  return current.group?.groupKey === target.groupKey ? [...current.cardKeys, cardKey] : [cardKey];
}
