import type { SilanMemoryId } from "@t3tools/contracts/silan/domain";
import type {
  SilanMemorySuppressionMode,
  SilanMemorySuppressionScopeKind,
} from "@t3tools/contracts/silan/memory";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { silanFtsLiteralQuery } from "../../foundation/SilanFtsTerms.ts";
import {
  canAccessMemory,
  type SilanMemoryAccessActor,
  type SilanMemoryAccessOptions,
} from "./access.ts";
import {
  compareRankedMemories,
  computeCompositeMemoryScore,
  noopVectorRetrieverChannel,
  normalizeBm25Scores,
  type SilanMemoryRetrieverChannel,
} from "./scoring.ts";
import type { SilanMemoryStoreShared } from "./shared.ts";
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  MAX_SEARCH_LIMIT,
  SilanMemoryStoreError,
  decodeSuppression,
  entryFromRow,
  entrySpaceId,
  isEntryCrossSpace,
  transitionFromRow,
  type EntryRow,
  type SilanListMemoryEntriesInput,
  type SilanMemoryOwner,
  type SilanMemorySearchHit,
  type SilanMemoryStoreDeps,
  type SilanSearchMemoryEntriesInput,
  type SuppressionRow,
  type TransitionRow,
} from "./types.ts";

interface RankedEntryRow extends EntryRow {
  readonly rawBm25: number;
}

export function makeMemoryStoreQueries(
  { sql }: SilanMemoryStoreDeps,
  shared: SilanMemoryStoreShared,
  secondaryChannel: SilanMemoryRetrieverChannel = noopVectorRetrieverChannel,
) {
  const {
    columns,
    scoped,
    activeSpaceGuard,
    suppressionGuard,
    silanScopeSql,
    loadCurrentRow,
    loadLatestTransitionDatesByLineages,
    enrichActor,
    loadSpaceTitles,
  } = shared;

  const scopeFilterSql = (scopeFilter: SilanSearchMemoryEntriesInput["scopeFilter"]) => {
    switch (scopeFilter) {
      case "global":
        return sql`AND e.scope_kind = 'global'`;
      case "space":
        return sql`AND e.scope_kind IN ('space', 'botInSpace')`;
      case "conversation":
        return sql`AND e.scope_kind = 'conversation'`;
      case "bot":
        return sql`AND e.scope_kind IN ('bot', 'botInSpace')`;
      default:
        return sql``;
    }
  };

  const touchUsed = Effect.fn("SilanMemoryStore.touchUsed")(function* (
    owner: SilanMemoryOwner,
    memoryIds: ReadonlyArray<SilanMemoryId>,
    nowIso?: string,
  ) {
    const unique = [...new Set(memoryIds)];
    if (unique.length === 0) return;
    const now = nowIso ?? DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      UPDATE silan_memory_entries
      SET hit_count = hit_count + 1, last_used_at = ${now}
      WHERE ${scoped(owner)} AND memory_id IN ${sql.in(unique)}
    `.pipe(Effect.orDie);
  });

  const get = Effect.fn("SilanMemoryStore.get")(function* (
    owner: SilanMemoryOwner,
    memoryId: SilanMemoryId,
  ) {
    const row = yield* loadCurrentRow(owner, memoryId);
    return row ? entryFromRow(row) : null;
  });

  const list = Effect.fn("SilanMemoryStore.list")(function* (
    owner: SilanMemoryOwner,
    input: SilanListMemoryEntriesInput = {},
  ) {
    const limit = Math.min(Math.max(1, input.limit ?? DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);
    const statuses = input.statuses;
    const kinds = input.kinds;
    const sensitivities = input.sensitivities;
    const scopeKinds = input.scopeKinds;
    const rows = yield* sql<EntryRow>`
      SELECT ${columns} FROM silan_memory_entries e
      WHERE e.environment_id = ${owner.environmentId} AND e.owner_scope = ${owner.ownerScope}
        ${input.scopeKind === undefined ? sql`` : sql`AND e.scope_kind = ${input.scopeKind}`}
        ${scopeKinds && scopeKinds.length > 0 ? sql`AND e.scope_kind IN ${sql.in(scopeKinds)}` : sql``}
        ${input.spaceId === undefined ? sql`` : sql`AND e.space_id = ${input.spaceId}`}
        ${input.conversationId === undefined ? sql`` : sql`AND e.conversation_id = ${input.conversationId}`}
        ${input.botId === undefined ? sql`` : sql`AND e.bot_id = ${input.botId}`}
        ${
          statuses && statuses.length > 0
            ? sql`AND e.status IN ${sql.in(statuses)}`
            : input.includeSuperseded
              ? sql``
              : sql`AND e.status <> 'superseded'`
        }
        ${kinds && kinds.length > 0 ? sql`AND e.kind IN ${sql.in(kinds)}` : sql``}
        ${sensitivities && sensitivities.length > 0 ? sql`AND e.sensitivity IN ${sql.in(sensitivities)}` : sql``}
        ${input.pinned === undefined ? sql`` : sql`AND e.pinned = ${Number(input.pinned)}`}
        ${input.before === undefined ? sql`` : sql`AND e.position < ${input.before}`}
      ORDER BY e.position DESC
      LIMIT ${limit + 1}
    `.pipe(Effect.orDie);
    const page = rows.slice(0, limit);
    return {
      entries: page.map(entryFromRow),
      nextCursor: rows.length > limit ? (page.at(-1)?.position ?? null) : null,
    };
  });

  const listLineage = Effect.fn("SilanMemoryStore.listLineage")(function* (
    owner: SilanMemoryOwner,
    lineageId: SilanMemoryId,
  ) {
    const rows = yield* sql<EntryRow>`
      SELECT ${columns} FROM silan_memory_entries e
      WHERE e.environment_id = ${owner.environmentId} AND e.owner_scope = ${owner.ownerScope}
        AND e.lineage_id = ${lineageId}
      ORDER BY e.revision ASC, e.position ASC
    `.pipe(Effect.orDie);
    return rows.map(entryFromRow);
  });

  const listTransitions = Effect.fn("SilanMemoryStore.listTransitions")(function* (
    owner: SilanMemoryOwner,
    filter?: { readonly lineageId?: SilanMemoryId | undefined },
  ) {
    const rows = yield* sql<TransitionRow>`
      SELECT
        t.memory_id AS memoryId,
        t.lineage_id AS lineageId,
        t.from_memory_id AS fromMemoryId,
        t.from_summary AS fromSummary,
        t.user_said AS userSaid,
        t.changed_at AS changedAt
      FROM silan_memory_transitions t
      JOIN silan_memory_entries e
        ON e.environment_id = t.environment_id
       AND e.owner_scope = t.owner_scope
       AND e.memory_id = t.memory_id
      WHERE t.environment_id = ${owner.environmentId}
        AND t.owner_scope = ${owner.ownerScope}
        ${filter?.lineageId === undefined ? sql`` : sql`AND t.lineage_id = ${filter.lineageId}`}
      ORDER BY e.revision ASC, e.position ASC, t.changed_at ASC
    `.pipe(Effect.orDie);
    return rows.map(transitionFromRow);
  });

  const searchDetailed = Effect.fn("SilanMemoryStore.searchDetailed")(function* (
    owner: SilanMemoryOwner,
    input: SilanSearchMemoryEntriesInput,
  ): Effect.fn.Return<ReadonlyArray<SilanMemorySearchHit>> {
    const literal = silanFtsLiteralQuery(input.query);
    if (!literal) return [];
    const current = yield* DateTime.now;
    const now = input.now ?? DateTime.formatIso(current);
    const parsedNow = Date.parse(now);
    const nowMs = Number.isFinite(parsedNow) ? parsedNow : DateTime.toEpochMillis(current);
    const limit = Math.min(Math.max(1, input.limit ?? DEFAULT_PAGE_SIZE), MAX_SEARCH_LIMIT);
    const baseActor = input.actor ? yield* enrichActor(owner, input.actor) : undefined;
    const currentSpaceId =
      baseActor?.kind === "silan" || baseActor?.kind === "bot" ? (baseActor.spaceId ?? null) : null;
    const currentConversationId =
      baseActor?.kind === "silan" ? (baseActor.conversationId ?? null) : null;
    const explicitCrossSpace =
      baseActor?.kind === "silan" &&
      (input.crossSpace === true ||
        baseActor.explicitCrossSpace === true ||
        input.scopeFilter === "otherSpaces" ||
        input.scopeFilter === "allSpaces" ||
        (input.spaceId !== undefined && input.spaceId !== currentSpaceId) ||
        (input.spaceIds !== undefined && input.spaceIds.some((id) => id !== currentSpaceId)));
    const effectiveActor: SilanMemoryAccessActor | undefined =
      baseActor?.kind === "silan" && explicitCrossSpace
        ? { ...baseActor, explicitCrossSpace: true }
        : baseActor;
    const includeInactiveSpaces = input.includeInactiveSpaces === true;
    const candidateLimit = Math.min(Math.max(limit * 4, 32), MAX_PAGE_SIZE);

    const rows = yield* sql<RankedEntryRow>`
      SELECT ${columns}, bm25(silan_memory_entry_fts, 1.0, 2.0) AS rawBm25
      FROM silan_memory_entry_fts fts
      JOIN silan_memory_entries e ON e.position = fts.rowid
      WHERE silan_memory_entry_fts MATCH ${literal.match}
        AND e.environment_id = ${owner.environmentId}
        AND e.owner_scope = ${owner.ownerScope}
        AND e.status = 'active'
        AND (e.expires_at IS NULL OR e.expires_at > ${now})
        ${
          effectiveActor?.kind === "silan"
            ? sql`
                ${silanScopeSql(effectiveActor, {
                  crossSpace: explicitCrossSpace,
                  scopeFilter: input.scopeFilter,
                })}
                ${activeSpaceGuard(includeInactiveSpaces)}
                ${suppressionGuard(effectiveActor.spaceId, effectiveActor.conversationId)}
              `
            : sql``
        }
        ${scopeFilterSql(input.scopeFilter)}
        ${input.scopeKind === undefined ? sql`` : sql`AND e.scope_kind = ${input.scopeKind}`}
        ${input.scopeKinds && input.scopeKinds.length > 0 ? sql`AND e.scope_kind IN ${sql.in(input.scopeKinds)}` : sql``}
        ${input.spaceId === undefined ? sql`` : sql`AND e.space_id = ${input.spaceId}`}
        ${input.spaceIds && input.spaceIds.length > 0 ? sql`AND e.space_id IN ${sql.in(input.spaceIds)}` : sql``}
        ${input.botId === undefined ? sql`` : sql`AND e.bot_id = ${input.botId}`}
        ${input.kinds && input.kinds.length > 0 ? sql`AND e.kind IN ${sql.in(input.kinds)}` : sql``}
        ${input.sensitivities && input.sensitivities.length > 0 ? sql`AND e.sensitivity IN ${sql.in(input.sensitivities)}` : sql``}
      ORDER BY rawBm25 ASC, e.updated_at DESC, e.position DESC
      LIMIT ${candidateLimit}
    `.pipe(Effect.orDie);

    const eligible = rows
      .map((row) => ({ row, entry: entryFromRow(row) }))
      .filter(({ entry }) =>
        effectiveActor ? canAccessMemory(entry, effectiveActor, { now }).allowed : true,
      );

    // Phase 2 vector channel hook; currently noopVectorRetrieverChannel.
    const secondaryHits = yield* secondaryChannel
      .retrieve({ query: input.query, limit })
      .pipe(Effect.orElseSucceed(() => []));
    const secondaryBoost = new Map(secondaryHits.map((hit) => [hit.memoryId, hit.score]));

    const normBm25List = normalizeBm25Scores(eligible.map(({ row }) => row.rawBm25));
    const rankingContext = {
      nowMs,
      spaceId: currentSpaceId,
      conversationId: currentConversationId,
    };

    const ranked = eligible
      .map(({ row, entry }, index) => {
        const bm25Score = normBm25List[index] ?? 0;
        const vectorScore = secondaryBoost.get(entry.id) ?? 0;
        const score = computeCompositeMemoryScore(
          {
            scopeKind: row.scopeKind,
            spaceId: row.spaceId,
            conversationId: row.conversationId,
            kind: entry.kind,
            origin: entry.origin,
            confirmed: entry.confirmed,
            hitCount: entry.hitCount,
            lastUsedAt: entry.lastUsedAt,
            updatedAt: entry.updatedAt,
            normBm25: Math.max(bm25Score, vectorScore),
          },
          rankingContext,
        );
        return { entry, score, updatedAt: entry.updatedAt, position: row.position };
      })
      .toSorted(compareRankedMemories)
      .slice(0, limit);

    const spaceIdsToResolve = ranked
      .map(({ entry }) => entrySpaceId(entry.scope))
      .filter((id): id is NonNullable<typeof id> => id !== null);
    const spaceTitles = yield* loadSpaceTitles(owner, spaceIdsToResolve);
    const transitionDates = yield* loadLatestTransitionDatesByLineages(
      owner,
      ranked.map(({ entry }) => entry.lineageId),
    );

    return ranked.map(({ entry, score }) => {
      const spaceId = entrySpaceId(entry.scope);
      const changedAt = transitionDates.get(entry.lineageId);
      return {
        entry,
        score,
        crossSpace:
          effectiveActor?.kind === "silan" ? isEntryCrossSpace(entry, currentSpaceId) : false,
        spaceId,
        spaceTitle: spaceId ? (spaceTitles.get(spaceId) ?? null) : null,
        ...(changedAt !== undefined ? { changedAt } : {}),
      };
    });
  });

  const search = Effect.fn("SilanMemoryStore.search")(function* (
    owner: SilanMemoryOwner,
    input: SilanSearchMemoryEntriesInput,
  ) {
    const hits = yield* searchDetailed(owner, input);
    return hits.map((hit) => hit.entry);
  });

  const searchConsole = Effect.fn("SilanMemoryStore.searchConsole")(function* (
    owner: SilanMemoryOwner,
    input: SilanSearchMemoryEntriesInput,
  ) {
    const trimmed = input.query.trim();
    if (trimmed.length === 0) return [];
    const limit = Math.min(Math.max(1, input.limit ?? DEFAULT_PAGE_SIZE), MAX_SEARCH_LIMIT);
    const statuses = input.statuses;
    const includeActive = !statuses || statuses.length === 0 || statuses.includes("active");
    const ftsEntries = includeActive
      ? (yield* searchDetailed(owner, { ...input, limit })).map((hit) => hit.entry)
      : [];

    const seen = new Set(ftsEntries.map((entry) => entry.id));
    const results = [...ftsEntries];
    if (results.length >= limit) {
      return results.slice(0, limit);
    }

    const lowered = trimmed.toLowerCase();
    const fallbackRows = yield* sql<EntryRow>`
      SELECT ${columns} FROM silan_memory_entries e
      WHERE e.environment_id = ${owner.environmentId} AND e.owner_scope = ${owner.ownerScope}
        ${input.scopeKind === undefined ? sql`` : sql`AND e.scope_kind = ${input.scopeKind}`}
        ${input.scopeKinds && input.scopeKinds.length > 0 ? sql`AND e.scope_kind IN ${sql.in(input.scopeKinds)}` : sql``}
        ${input.spaceId === undefined ? sql`` : sql`AND e.space_id = ${input.spaceId}`}
        ${input.botId === undefined ? sql`` : sql`AND e.bot_id = ${input.botId}`}
        ${
          statuses && statuses.length > 0
            ? sql`AND e.status IN ${sql.in(statuses)}`
            : sql`AND e.status NOT IN ('superseded', 'retracted', 'invalidated')`
        }
        ${input.kinds && input.kinds.length > 0 ? sql`AND e.kind IN ${sql.in(input.kinds)}` : sql``}
        ${input.sensitivities && input.sensitivities.length > 0 ? sql`AND e.sensitivity IN ${sql.in(input.sensitivities)}` : sql``}
        AND (
          instr(lower(e.summary), ${lowered}) > 0
          OR instr(lower(e.body), ${lowered}) > 0
          OR instr(lower(coalesce(e.evidence_quote, '')), ${lowered}) > 0
        )
      ORDER BY e.updated_at DESC, e.position DESC
      LIMIT ${limit}
    `.pipe(Effect.orDie);

    for (const row of fallbackRows) {
      const entry = entryFromRow(row);
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      results.push(entry);
      if (results.length >= limit) break;
    }
    return results;
  });

  const getStats = Effect.fn("SilanMemoryStore.getStats")(function* (owner: SilanMemoryOwner) {
    const [row] = yield* sql<{
      readonly activeCount: number;
      readonly pinnedCount: number;
      readonly waitingCount: number;
    }>`
      SELECT
        coalesce(sum(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) AS activeCount,
        coalesce(sum(CASE WHEN status = 'active' AND pinned = 1 THEN 1 ELSE 0 END), 0) AS pinnedCount,
        coalesce(sum(CASE WHEN status = 'candidate' THEN 1 ELSE 0 END), 0) AS waitingCount
      FROM silan_memory_entries
      WHERE ${scoped(owner)}
    `.pipe(Effect.orDie);
    return {
      activeCount: row?.activeCount ?? 0,
      pinnedCount: row?.pinnedCount ?? 0,
      waitingCount: row?.waitingCount ?? 0,
    };
  });

  const listSuppressions = Effect.fn("SilanMemoryStore.listSuppressions")(function* (
    owner: SilanMemoryOwner,
    filter?: {
      readonly scopeKind?: SilanMemorySuppressionScopeKind | undefined;
      readonly mode?: SilanMemorySuppressionMode | undefined;
    },
  ) {
    const rows = yield* sql<SuppressionRow>`
      SELECT
        environment_id AS environmentId,
        owner_scope AS ownerScope,
        scope_kind AS scopeKind,
        scope_id AS scopeId,
        rule_key AS ruleKey,
        mode,
        evidence_cutoff_sequence AS evidenceCutoffSequence,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM silan_memory_suppressions
      WHERE ${scoped(owner)}
        ${filter?.scopeKind === undefined ? sql`` : sql`AND scope_kind = ${filter.scopeKind}`}
        ${filter?.mode === undefined ? sql`` : sql`AND mode = ${filter.mode}`}
      ORDER BY updated_at DESC, rule_key ASC
    `.pipe(Effect.orDie);
    return rows.map((row) => decodeSuppression(row));
  });

  const canAccess = Effect.fn("SilanMemoryStore.canAccess")(function* (
    owner: SilanMemoryOwner,
    memoryId: SilanMemoryId,
    actor: SilanMemoryAccessActor,
    options?: SilanMemoryAccessOptions,
  ) {
    const row = yield* loadCurrentRow(owner, memoryId);
    if (!row) return yield* new SilanMemoryStoreError({ reason: "notFound" });
    const now = options?.now ?? DateTime.formatIso(yield* DateTime.now);
    const enrichedActor = yield* enrichActor(owner, actor);
    return canAccessMemory(entryFromRow(row), enrichedActor, { ...options, now });
  });

  return {
    get,
    list,
    listLineage,
    listTransitions,
    search,
    searchDetailed,
    searchConsole,
    getStats,
    touchUsed,
    listSuppressions,
    canAccess,
  };
}
