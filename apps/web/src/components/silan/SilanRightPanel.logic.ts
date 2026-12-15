import type {
  SilanConversation,
  SilanConversationId,
  SilanConversationMessage,
  SilanMemoryId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";

import { isHighSignalMemoryUse } from "../../silan/chat/stream/citations.logic";
import { classifySilanWork } from "../../silan/chat/thinking/WorkApproval.logic";

export const SILAN_PINNED_TOPICS_STORAGE_KEY = "silan:pinned-topics:v1";
export const SILAN_TOPIC_DETAILS_ITEMS_STORAGE_KEY = "silan:topic-details-items:v1";

export type SilanRightPanelOpenAction = "restore" | "open-work" | "open-empty";

/**
 * Decides what opening the Silan right panel should show:
 * restore existing tabs first, else open topic-associated work, else open an empty picker
 * without injecting an unrelated note.
 */
export function resolveSilanRightPanelOpenAction(input: {
  readonly surfaceCount: number;
  readonly hasAssociatedWork: boolean;
}): SilanRightPanelOpenAction {
  if (input.surfaceCount > 0) {
    return "restore";
  }
  if (input.hasAssociatedWork) {
    return "open-work";
  }
  return "open-empty";
}

const SILAN_TOPIC_DETAILS_ITEMS = [
  "workspace",
  "deliverables",
  "understanding",
  "memoriesAndNotes",
  "bots",
  "usage",
] as const;

export type SilanTopicDetailsItem = (typeof SILAN_TOPIC_DETAILS_ITEMS)[number];

export type SilanTopicDetailsVisibility = Readonly<Record<SilanTopicDetailsItem, boolean>>;

export const DEFAULT_SILAN_TOPIC_DETAILS_VISIBILITY: SilanTopicDetailsVisibility = {
  workspace: true,
  deliverables: true,
  understanding: true,
  memoriesAndNotes: true,
  bots: true,
  usage: true,
};

export function toggleSilanTopicDetailsItem(
  current: SilanTopicDetailsVisibility,
  item: SilanTopicDetailsItem,
): SilanTopicDetailsVisibility {
  const nextValue = !current[item];
  const next = { ...current, [item]: nextValue };
  const anyVisible = SILAN_TOPIC_DETAILS_ITEMS.some((key) => next[key]);
  return anyVisible ? next : current;
}

export function togglePinnedTopicId(
  pinnedIds: ReadonlyArray<string>,
  conversationId: SilanConversationId,
): string[] {
  if (pinnedIds.includes(conversationId)) {
    return pinnedIds.filter((id) => id !== conversationId);
  }
  return [conversationId, ...pinnedIds];
}

export type SilanTopicRowStatus = "wait" | "work" | "idle";

export interface SilanTopicListSource {
  readonly conversation: SilanConversation;
  readonly projectTitle?: string | null | undefined;
  readonly messages?: ReadonlyArray<Pick<SilanConversationMessage, "content">> | undefined;
  readonly works?: ReadonlyArray<SilanWork> | undefined;
  readonly runBusy?: boolean | undefined;
}

export interface SilanTopicListEntry {
  readonly conversation: SilanConversation;
  readonly projectTitle: string | null;
  readonly status: SilanTopicRowStatus;
  readonly pinned: boolean;
}

function deriveSilanTopicRowStatus(input: {
  readonly works?: ReadonlyArray<SilanWork> | undefined;
  readonly runBusy?: boolean | undefined;
}): SilanTopicRowStatus {
  const works = input.works ?? [];
  for (const work of works) {
    const classified = classifySilanWork(work, false);
    if (classified.surface.kind === "ask" || classified.surface.kind === "failure") {
      return "wait";
    }
  }
  if (input.runBusy) return "work";
  for (const work of works) {
    if (classifySilanWork(work, false).state.running) {
      return "work";
    }
  }
  return "idle";
}

export function filterAndGroupSilanTopics(input: {
  readonly sources: ReadonlyArray<SilanTopicListSource>;
  readonly pinnedIds: ReadonlyArray<string>;
  readonly query: string;
}): {
  readonly pinned: ReadonlyArray<SilanTopicListEntry>;
  readonly recent: ReadonlyArray<SilanTopicListEntry>;
} {
  const normalizedQuery = input.query.trim().toLowerCase();
  const pinnedSet = new Set(input.pinnedIds);
  const pinned: SilanTopicListEntry[] = [];
  const recent: SilanTopicListEntry[] = [];

  const sortedSources = input.sources.toSorted((left, right) =>
    right.conversation.updatedAt.localeCompare(left.conversation.updatedAt),
  );

  for (const source of sortedSources) {
    if (normalizedQuery.length > 0) {
      const titleMatch = (source.conversation.title ?? "").toLowerCase().includes(normalizedQuery);
      const projectMatch = (source.projectTitle ?? "").toLowerCase().includes(normalizedQuery);
      const messageMatch = (source.messages ?? []).some((msg) =>
        msg.content.toLowerCase().includes(normalizedQuery),
      );
      const workMatch = (source.works ?? []).some(
        (work) =>
          work.title.toLowerCase().includes(normalizedQuery) ||
          work.goal.toLowerCase().includes(normalizedQuery),
      );
      if (!titleMatch && !projectMatch && !messageMatch && !workMatch) {
        continue;
      }
    }

    const isPinned = pinnedSet.has(source.conversation.id);
    const entry: SilanTopicListEntry = {
      conversation: source.conversation,
      projectTitle: source.projectTitle ?? null,
      status: deriveSilanTopicRowStatus({
        works: source.works,
        runBusy: source.runBusy,
      }),
      pinned: isPinned,
    };
    if (isPinned) {
      pinned.push(entry);
    } else {
      recent.push(entry);
    }
  }

  return { pinned, recent };
}

export interface SilanTopicActorUsageRow {
  readonly actorId: string;
  readonly label: string;
  readonly isSilanSelf: boolean;
  readonly runCount: number;
  readonly totalTokens: number;
  /** Null when zero runs for this actor reported `costUsd`. Never coerce undefined to 0. */
  readonly costUsd: number | null;
  readonly pricedRunCount: number;
}

export interface SilanTopicContextSummary {
  readonly usedTokens: number;
  readonly maxTokens: number | null;
  readonly remainingTokens: number | null;
  readonly usedPercentage: number | null;
  readonly remainingPercentage: number | null;
  readonly autoCompactThreshold: number | null;
  readonly updatedAt: string;
}

export interface SilanTopicUsageSummary {
  readonly totalRuns: number;
  readonly totalTokens: number;
  /** Null when zero runs in this topic reported `costUsd`. */
  readonly totalCostUsd: number | null;
  readonly pricedRunCount: number;
  readonly unpricedRunCount: number;
  /** Null when zero runs in this topic reported `cachedInputTokens` over positive input. */
  readonly cacheHitRate: number | null;
  readonly actors: ReadonlyArray<SilanTopicActorUsageRow>;
  readonly contextWindow: SilanTopicContextSummary | null;
}

export function summarizeSilanTopicUsage(input: {
  readonly silanLabel?: string | undefined;
  readonly runs: ReadonlyArray<SilanRunSummary>;
  readonly works: ReadonlyArray<SilanWork>;
  readonly botNameById: ReadonlyMap<string, string>;
}): SilanTopicUsageSummary {
  const silanLabel = input.silanLabel ?? "Silan";
  const actorMap = new Map<
    string,
    {
      readonly actorId: string;
      readonly label: string;
      readonly isSilanSelf: boolean;
      runCount: number;
      totalTokens: number;
      costUsdSum: number;
      pricedRunCount: number;
    }
  >();

  let totalRuns = 0;
  let totalTokens = 0;
  let totalCostUsdSum = 0;
  let pricedRunCount = 0;
  let cachedTokensSum = 0;
  let cachedDenominatorTokens = 0;
  let cachedSampleCount = 0;
  let latestContext: SilanTopicContextSummary | null = null;

  const recordSample = (sample: {
    readonly actorId: string;
    readonly label: string;
    readonly isSilanSelf: boolean;
    readonly tokens: number;
    readonly inputTokens?: number | undefined;
    readonly cachedInputTokens?: number | undefined;
    readonly costUsd?: number | undefined;
  }) => {
    totalRuns += 1;
    totalTokens += sample.tokens;
    let actor = actorMap.get(sample.actorId);
    if (!actor) {
      actor = {
        actorId: sample.actorId,
        label: sample.label,
        isSilanSelf: sample.isSilanSelf,
        runCount: 0,
        totalTokens: 0,
        costUsdSum: 0,
        pricedRunCount: 0,
      };
      actorMap.set(sample.actorId, actor);
    }
    actor.runCount += 1;
    actor.totalTokens += sample.tokens;
    if (sample.costUsd !== undefined && Number.isFinite(sample.costUsd)) {
      totalCostUsdSum += sample.costUsd;
      pricedRunCount += 1;
      actor.costUsdSum += sample.costUsd;
      actor.pricedRunCount += 1;
    }
    if (
      sample.cachedInputTokens !== undefined &&
      Number.isFinite(sample.cachedInputTokens) &&
      sample.inputTokens !== undefined &&
      sample.inputTokens > 0
    ) {
      cachedTokensSum += Math.min(Math.max(0, sample.cachedInputTokens), sample.inputTokens);
      cachedDenominatorTokens += sample.inputTokens;
      cachedSampleCount += 1;
    }
  };

  for (const run of input.runs) {
    if (!run.usage) continue;
    const tokens = run.usage.inputTokens + run.usage.outputTokens;
    recordSample({
      actorId: "silan:self",
      label: silanLabel,
      isSilanSelf: true,
      tokens,
      inputTokens: run.usage.inputTokens,
      cachedInputTokens: run.usage.cachedInputTokens,
      costUsd: run.usage.costUsd,
    });
    if (run.usage.inputTokens > 0) {
      latestContext = {
        usedTokens: run.usage.inputTokens + run.usage.outputTokens,
        maxTokens: null,
        remainingTokens: null,
        usedPercentage: null,
        remainingPercentage: null,
        autoCompactThreshold: null,
        updatedAt: "",
      };
    }
  }

  for (const work of input.works) {
    const delegation = work.delegation;
    if (!delegation?.usage) continue;
    const turnTokens = delegation.usage.tokens;
    const snapshot = delegation.usage.snapshot;
    const tokens =
      turnTokens && turnTokens.inputTokens !== undefined && turnTokens.outputTokens !== undefined
        ? turnTokens.inputTokens + turnTokens.outputTokens
        : (snapshot?.usedTokens ?? 0);
    const botLabel =
      (work.botId ? input.botNameById.get(work.botId) : undefined) ??
      delegation.model ??
      work.title;
    const actorId = work.botId ? `bot:${work.botId}` : `work:${delegation.instanceId}`;
    recordSample({
      actorId,
      label: botLabel,
      isSilanSelf: false,
      tokens,
      inputTokens: turnTokens?.inputTokens ?? snapshot?.inputTokens,
      cachedInputTokens: turnTokens?.cachedInputTokens ?? snapshot?.cachedInputTokens,
      costUsd: undefined,
    });
    if (snapshot && snapshot.usedTokens > 0) {
      const maxTokens =
        snapshot.maxTokens !== undefined && snapshot.maxTokens !== null && snapshot.maxTokens > 0
          ? snapshot.maxTokens
          : null;
      const usedPercentage =
        maxTokens !== null ? Math.min(100, (snapshot.usedTokens / maxTokens) * 100) : null;
      latestContext = {
        usedTokens: snapshot.usedTokens,
        maxTokens,
        remainingTokens: maxTokens !== null ? Math.max(0, maxTokens - snapshot.usedTokens) : null,
        usedPercentage,
        remainingPercentage: usedPercentage !== null ? Math.max(0, 100 - usedPercentage) : null,
        autoCompactThreshold: snapshot.autoCompactThreshold ?? null,
        updatedAt: snapshot.updatedAt,
      };
    }
  }

  const actors: SilanTopicActorUsageRow[] = [...actorMap.values()]
    .map((entry) => ({
      actorId: entry.actorId,
      label: entry.label,
      isSilanSelf: entry.isSilanSelf,
      runCount: entry.runCount,
      totalTokens: entry.totalTokens,
      costUsd: entry.pricedRunCount > 0 ? entry.costUsdSum : null,
      pricedRunCount: entry.pricedRunCount,
    }))
    .toSorted(
      (left, right) =>
        Number(right.isSilanSelf) - Number(left.isSilanSelf) ||
        (right.costUsd ?? -1) - (left.costUsd ?? -1) ||
        right.totalTokens - left.totalTokens,
    );

  return {
    totalRuns,
    totalTokens,
    totalCostUsd: pricedRunCount > 0 ? totalCostUsdSum : null,
    pricedRunCount,
    unpricedRunCount: totalRuns - pricedRunCount,
    cacheHitRate:
      cachedSampleCount > 0 && cachedDenominatorTokens > 0
        ? Math.min(1, Math.max(0, cachedTokensSum / cachedDenominatorTokens))
        : null,
    actors,
    contextWindow: latestContext,
  };
}

export interface SilanTopicMemoryItem {
  readonly id: SilanMemoryId;
  readonly text: string;
  readonly createdAt: string;
  readonly memory?: SilanMemoryEntry | undefined;
  readonly crossSpace?: true | undefined;
  readonly sourceSpaceTitle?: string | undefined;
}

/**
 * Resolves the memories shown in "This topic" from server-recorded `run.memoryUses`.
 * Legacy topics whose runs carry no `memoryUses` degrade gracefully to memories created
 * directly in this conversation without text-matching guesses.
 */
export function resolveSilanTopicMemories(input: {
  readonly runs: ReadonlyArray<Pick<SilanRunSummary, "memoryUses">>;
  readonly memories: ReadonlyArray<SilanMemoryEntry>;
  readonly conversationId: SilanConversationId;
  readonly retainedPausedMemoryIds?: ReadonlySet<SilanMemoryId> | undefined;
  readonly limit?: number | undefined;
}): ReadonlyArray<SilanTopicMemoryItem> {
  const limit = input.limit ?? 4;
  const memoriesById = new Map(input.memories.map((memory) => [memory.id, memory] as const));
  const hasServerUses = input.runs.some((run) => run.memoryUses !== undefined);
  const items: SilanTopicMemoryItem[] = [];
  const seen = new Set<SilanMemoryId>();

  if (hasServerUses) {
    for (const run of input.runs) {
      for (const use of run.memoryUses ?? []) {
        if (!isHighSignalMemoryUse(use) || use.memoryId === undefined) continue;
        if (seen.has(use.memoryId)) continue;
        const live = memoriesById.get(use.memoryId);
        if (live) {
          const retainedPaused =
            live.status === "paused" && input.retainedPausedMemoryIds?.has(live.id) === true;
          if (live.status !== "active" && !retainedPaused) continue;
        }
        const text = live?.body ?? use.quote ?? use.summary ?? "";
        if (!text) continue;
        seen.add(use.memoryId);
        items.push({
          id: use.memoryId,
          text,
          createdAt: live?.createdAt ?? use.createdAt ?? "",
          ...(live ? { memory: live } : {}),
          ...(use.crossSpace ? { crossSpace: true as const } : {}),
          ...(use.sourceSpaceTitle ? { sourceSpaceTitle: use.sourceSpaceTitle } : {}),
        });
        if (items.length >= limit) return items;
      }
    }
    return items;
  }

  for (const memory of input.memories) {
    const retainedPaused =
      memory.status === "paused" && input.retainedPausedMemoryIds?.has(memory.id) === true;
    if (memory.status !== "active" && !retainedPaused) continue;
    if (memory.conversationId !== input.conversationId) continue;
    if (seen.has(memory.id)) continue;
    seen.add(memory.id);
    items.push({
      id: memory.id,
      text: memory.body,
      createdAt: memory.createdAt,
      memory,
    });
    if (items.length >= limit) break;
  }
  return items;
}
