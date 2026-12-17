import {
  SilanBotId,
  SilanConversationId,
  SilanMemoryId,
  SilanRevision,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import {
  deriveSilanMemoryTier,
  type SilanMemoryDependencyRelation,
  type SilanMemoryEntry,
  type SilanMemoryScope,
  type SilanMemoryTransition,
} from "@t3tools/contracts/silan/memory";
import * as Effect from "effect/Effect";

import { silanFtsTerms } from "../../foundation/SilanFtsTerms.ts";
import { isSemanticMemoryDuplicate, memoryFactIdentity } from "../SilanMemoryGuard.ts";
import type { SilanMemoryAccessActor } from "./access.ts";
import {
  SilanMemoryStoreError,
  decodeSources,
  decomposeAuthor,
  decomposeScope,
  encodeSources,
  encodeTags,
  normalizeEvidenceQuote,
  transitionFromRow,
  type EntryRow,
  type SilanMemoryOwner,
  type SilanMemoryStoreDeps,
  type SilanSearchMemoryEntriesInput,
  type TransitionRow,
} from "./types.ts";

export function makeMemoryStoreShared({ sql }: SilanMemoryStoreDeps) {
  const columns = sql`
    e.position,
    e.environment_id AS environmentId,
    e.owner_scope AS ownerScope,
    e.memory_id AS id,
    e.lineage_id AS lineageId,
    e.revision,
    e.scope_kind AS scopeKind,
    e.space_id AS spaceId,
    e.conversation_id AS conversationId,
    e.bot_id AS botId,
    e.kind,
    e.origin,
    e.author_kind AS authorKind,
    e.author_id AS authorId,
    e.author_thread_id AS authorThreadId,
    e.status,
    e.tier,
    e.sensitivity,
    e.confirmed,
    e.pinned,
    e.summary,
    e.body,
    e.tags_json AS tagsJson,
    e.rule_key AS ruleKey,
    e.rule_value AS ruleValue,
    e.context_use AS contextUse,
    e.inference_category AS inferenceCategory,
    e.source_kind AS sourceKind,
    e.source_id AS sourceId,
    e.source_revision AS sourceRevision,
    e.source_block_id AS sourceBlockId,
    e.supporting_source_json AS supportingSourceJson,
    e.evidence_quote AS evidenceQuote,
    e.reference_kind AS referenceKind,
    e.reference_id AS referenceId,
    e.reference_revision AS referenceRevision,
    e.reference_block_id AS referenceBlockId,
    e.valid_from AS validFrom,
    e.valid_until AS validUntil,
    e.expires_at AS expiresAt,
    e.superseded_by AS supersededBy,
    e.conflict_with_id AS conflictWithId,
    e.consolidation_batch_id AS consolidationBatchId,
    e.hit_count AS hitCount,
    e.last_used_at AS lastUsedAt,
    e.created_at AS createdAt,
    e.updated_at AS updatedAt
  `;

  const scoped = (owner: SilanMemoryOwner) => sql`
    environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
  `;

  const activeSpaceGuard = (includeInactive: boolean) =>
    includeInactive
      ? sql``
      : sql`AND (e.space_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM silan_spaces sp
          WHERE sp.environment_id = e.environment_id
            AND sp.owner_scope = e.owner_scope
            AND sp.space_id = e.space_id
            AND (sp.adopted <> 1 OR sp.status <> 'active')
        ))`;

  const suppressionGuard = (
    spaceId: SilanSpaceId | null | undefined,
    conversationId: SilanConversationId | null | undefined,
  ) => sql`
    AND ((e.rule_key IS NULL AND e.inference_category IS NULL) OR NOT EXISTS (
      SELECT 1 FROM silan_memory_suppressions sup
      WHERE sup.environment_id = e.environment_id
        AND sup.owner_scope = e.owner_scope
        AND sup.rule_key = coalesce(e.rule_key, 'inference:' || e.inference_category)
        AND (
          sup.scope_kind = 'global'
          ${spaceId != null ? sql`OR (sup.scope_kind = 'space' AND sup.scope_id = ${spaceId})` : sql``}
          ${conversationId != null ? sql`OR (sup.scope_kind = 'conversation' AND sup.scope_id = ${conversationId})` : sql``}
        )
        AND (
          sup.mode = 'block'
          OR (
            e.kind = 'workingRule'
            AND e.origin = 'silanInferred'
            AND e.confirmed = 0
            AND e.source_kind = 'userMessage'
            AND EXISTS (
              SELECT 1 FROM silan_experiences exp
              JOIN silan_conversation_messages msg
                USING (environment_id, owner_scope, conversation_id, message_id)
              WHERE exp.environment_id = e.environment_id
                AND exp.owner_scope = e.owner_scope
                AND (
                  (exp.experience_id = e.source_id AND exp.revision = e.source_revision)
                  OR (
                    e.supporting_source_json IS NOT NULL
                    AND EXISTS (
                      SELECT 1 FROM json_each(e.supporting_source_json) j
                      WHERE json_extract(j.value, '$.kind') = 'userMessage'
                        AND json_extract(j.value, '$.id') = exp.experience_id
                        AND json_extract(j.value, '$.revision') = exp.revision
                    )
                  )
                )
                AND msg.sequence <= sup.evidence_cutoff_sequence
            )
          )
        )
    ))
  `;

  const conversationVisibilitySql = (
    conversationId: SilanConversationId | null | undefined,
    inherited: ReadonlySet<SilanConversationId> | ReadonlyArray<SilanConversationId> | undefined,
  ) => {
    const inheritedIds = inherited === undefined ? [] : [...inherited];
    if (conversationId == null && inheritedIds.length === 0) return sql`0`;
    const parts = [];
    if (conversationId != null) {
      parts.push(
        sql`e.conversation_id = ${conversationId}`,
        sql`EXISTS (
          SELECT 1 FROM silan_fork_memories fm
          WHERE fm.environment_id = e.environment_id
            AND fm.owner_scope = e.owner_scope
            AND fm.conversation_id = ${conversationId}
            AND fm.memory_id = e.memory_id
        )`,
      );
    }
    if (inheritedIds.length > 0) {
      parts.push(sql`e.conversation_id IN ${sql.in(inheritedIds)}`);
    }
    return sql.join(" OR ", false)(parts);
  };

  const silanScopeSql = (
    actor: Extract<SilanMemoryAccessActor, { kind: "silan" }>,
    options: {
      readonly crossSpace: boolean;
      readonly scopeFilter?: SilanSearchMemoryEntriesInput["scopeFilter"];
    },
  ) => {
    const convVisible = conversationVisibilitySql(
      actor.conversationId,
      actor.inheritedConversationIds,
    );
    if (options.crossSpace) {
      if (options.scopeFilter === "otherSpaces") {
        return sql`AND e.scope_kind IN ('space', 'botInSpace') ${
          actor.spaceId != null ? sql`AND e.space_id <> ${actor.spaceId}` : sql``
        }`;
      }
      return sql`AND (
        e.scope_kind IN ('global', 'bot', 'space', 'botInSpace')
        OR (e.scope_kind = 'conversation' AND (${convVisible}))
      )`;
    }
    if (actor.spaceId != null) {
      return sql`AND (
        e.scope_kind IN ('global', 'bot')
        OR (e.scope_kind IN ('space', 'botInSpace') AND e.space_id = ${actor.spaceId})
        OR (e.scope_kind = 'conversation' AND (${convVisible}))
      )`;
    }
    return sql`AND (
      e.scope_kind IN ('global', 'bot')
      OR (e.scope_kind = 'conversation' AND (${convVisible}))
    )`;
  };

  // Internal FTS sync helper shares the caller's span to avoid per-row tracing churn.
  const upsertFts = Effect.fnUntraced(function* (position: number, entry: SilanMemoryEntry) {
    yield* sql`DELETE FROM silan_memory_entry_fts WHERE rowid = ${position}`;
    if (entry.status !== "active" || entry.kind === "workingRule") return;
    const scopeCols = decomposeScope(entry.scope, entry.conversationId);
    const bodyText =
      entry.tags && entry.tags.length > 0 ? `${entry.body} ${entry.tags.join(" ")}` : entry.body;
    yield* sql`
      INSERT INTO silan_memory_entry_fts (
        rowid, tokens, summary_tokens, environment_id, owner_scope, memory_id,
        scope_kind, space_id, conversation_id, bot_id, kind, origin, sensitivity, updated_at
      ) VALUES (
        ${position},
        ${silanFtsTerms(bodyText).join(" ")},
        ${silanFtsTerms(entry.summary).join(" ")},
        ${entry.environmentId},
        ${entry.ownerScope},
        ${entry.id},
        ${scopeCols.scopeKind},
        ${scopeCols.spaceId},
        ${scopeCols.conversationId},
        ${scopeCols.botId},
        ${entry.kind},
        ${entry.origin},
        ${entry.sensitivity},
        ${entry.updatedAt}
      )
    `;
  }, Effect.orDie);

  const removeFts = Effect.fnUntraced(function* (position: number) {
    yield* sql`DELETE FROM silan_memory_entry_fts WHERE rowid = ${position}`;
  }, Effect.orDie);

  const activeMatches = Effect.fn("SilanMemoryStore.activeMatches")(function* (
    owner: SilanMemoryOwner,
    entry: SilanMemoryEntry,
    excludeId?: SilanMemoryId,
  ) {
    if (entry.status !== "active") return [];
    const scope = decomposeScope(entry.scope, entry.conversationId);
    const identity = memoryFactIdentity(entry.body);
    const keyed = entry.kind === "fact" || entry.kind === "preference" || entry.kind === "skill";
    const factOrPref = entry.kind === "fact" || entry.kind === "preference";
    // M142 has a scope index but no normalized text index. Fetch only bodies
    // and IDs, and hydrate matching rows alone.
    const rows = yield* sql<{ readonly id: string; readonly kind: string; readonly body: string }>`
      SELECT memory_id AS id, kind, body FROM silan_memory_entries
      WHERE ${scoped(owner)} AND status = 'active'
        AND ${factOrPref ? sql`kind IN ('fact', 'preference')` : sql`kind = ${entry.kind}`}
        AND scope_kind = ${scope.scopeKind} AND space_id IS ${scope.spaceId} AND bot_id IS ${scope.botId}
        ${entry.scope.kind === "conversation" ? sql`AND conversation_id = ${entry.scope.conversationId}` : sql``}
        AND rule_key IS ${entry.ruleKey ?? null} AND rule_value IS ${entry.ruleValue ?? null}
        AND sensitivity = ${entry.sensitivity} AND inference_category IS ${entry.inferenceCategory ?? null}
        ${excludeId ? sql`AND memory_id <> ${excludeId}` : sql``}
        AND (expires_at IS NULL OR expires_at > ${entry.validFrom})
      ORDER BY confirmed DESC, pinned DESC, position DESC
    `.pipe(Effect.orDie);
    const matches: { row: EntryRow; equivalent: boolean }[] = [];
    for (const candidate of rows) {
      const sameKind = candidate.kind === entry.kind;
      const current = memoryFactIdentity(candidate.body);
      const equivalent =
        (sameKind && current.content === identity.content) ||
        (factOrPref && isSemanticMemoryDuplicate(entry.body, candidate.body));
      if (
        !equivalent &&
        !(sameKind && keyed && identity.subject && identity.subject === current.subject)
      )
        continue;
      const row = yield* loadCurrentRow(owner, SilanMemoryId.make(candidate.id));
      if (row) matches.push({ row, equivalent });
    }
    return matches;
  });

  const countPinnedInBucket = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    scope: SilanMemoryScope,
    excludeMemoryId?: SilanMemoryId,
  ) {
    const scopeCols = decomposeScope(scope, null);
    const [row] = yield* sql<{ readonly count: number }>`
      SELECT count(*) AS count
      FROM silan_memory_entries
      WHERE ${scoped(owner)}
        AND status = 'active'
        AND pinned = 1
        AND scope_kind = ${scopeCols.scopeKind}
        AND (${scopeCols.spaceId === null ? sql`space_id IS NULL` : sql`space_id = ${scopeCols.spaceId}`})
        AND (${scopeCols.botId === null ? sql`bot_id IS NULL` : sql`bot_id = ${scopeCols.botId}`})
        ${excludeMemoryId === undefined ? sql`` : sql`AND memory_id <> ${excludeMemoryId}`}
    `.pipe(Effect.orDie);
    return row?.count ?? 0;
  });

  const insertEntryRow = Effect.fnUntraced(function* (entry: SilanMemoryEntry) {
    const scopeCols = decomposeScope(entry.scope, entry.conversationId);
    const authorCols = decomposeAuthor(entry.author);
    const tier =
      entry.tier ??
      deriveSilanMemoryTier({
        origin: entry.origin,
        authorKind: entry.author.kind,
        confirmed: entry.confirmed,
      });
    const [inserted] = yield* sql<{ readonly position: number }>`
      INSERT INTO silan_memory_entries (
        environment_id, owner_scope, memory_id, lineage_id, revision,
        scope_kind, space_id, conversation_id, bot_id,
        kind, origin, author_kind, author_id, author_thread_id,
        status, tier, sensitivity, confirmed, pinned,
        summary, body, tags_json, rule_key, rule_value, context_use, inference_category,
        source_kind, source_id, source_revision, source_block_id, supporting_source_json, evidence_quote,
        reference_kind, reference_id, reference_revision, reference_block_id,
        valid_from, valid_until, expires_at, superseded_by,
        conflict_with_id, consolidation_batch_id, hit_count, last_used_at,
        created_at, updated_at
      ) VALUES (
        ${entry.environmentId}, ${entry.ownerScope}, ${entry.id}, ${entry.lineageId}, ${entry.revision},
        ${scopeCols.scopeKind}, ${scopeCols.spaceId}, ${scopeCols.conversationId}, ${scopeCols.botId},
        ${entry.kind}, ${entry.origin}, ${authorCols.authorKind}, ${authorCols.authorId}, ${authorCols.authorThreadId},
        ${entry.status}, ${tier}, ${entry.sensitivity}, ${Number(entry.confirmed)}, ${Number(entry.pinned)},
        ${entry.summary}, ${entry.body},
        ${entry.tags && entry.tags.length > 0 ? encodeTags(entry.tags) : null},
        ${entry.ruleKey ?? null}, ${entry.ruleValue ?? null}, ${entry.contextUse ?? null},
        ${entry.inferenceCategory ?? null},
        ${entry.source?.kind ?? null}, ${entry.source?.id ?? null}, ${entry.source?.revision ?? null},
        ${entry.source?.blockId ?? null},
        ${entry.supportingSources && entry.supportingSources.length > 0 ? encodeSources(entry.supportingSources) : null},
        ${entry.evidenceQuote},
        ${entry.reference?.kind ?? null}, ${entry.reference?.id ?? null}, ${entry.reference?.revision ?? null},
        ${entry.reference?.blockId ?? null},
        ${entry.validFrom}, ${entry.validUntil}, ${entry.expiresAt}, ${entry.supersededBy},
        ${entry.conflictWithId}, ${entry.consolidationBatchId}, ${entry.hitCount}, ${entry.lastUsedAt},
        ${entry.createdAt}, ${entry.updatedAt}
      ) RETURNING position
    `.pipe(Effect.orDie);
    if (!inserted) return yield* Effect.die("Silan memory entry insert returned no position.");
    yield* upsertFts(inserted.position, entry);
    return inserted.position;
  });

  const insertEdgeRow = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    edge: {
      readonly childId: SilanMemoryId;
      readonly parentId: SilanMemoryId;
      readonly relation: SilanMemoryDependencyRelation;
      readonly createdAt: string;
    },
  ) {
    if (edge.childId === edge.parentId) return;
    yield* sql`
      INSERT OR IGNORE INTO silan_memory_edges (
        environment_id, owner_scope, child_id, parent_id, relation, created_at
      ) VALUES (
        ${owner.environmentId}, ${owner.ownerScope},
        ${edge.childId}, ${edge.parentId}, ${edge.relation}, ${edge.createdAt}
      )
    `.pipe(Effect.orDie);
  });

  // Every transitive downstream inferred row is invalidated in the same
  // transaction as the parent removal (v1.2.4 ledger behavior).
  // User-authoritative tiers (stated/claimed) are never auto-invalidated.
  const cascadeInvalidateDownstream = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    parentMemoryIds: ReadonlyArray<SilanMemoryId | string>,
    options: {
      readonly now: string;
      readonly causeMemoryId?: SilanMemoryId | undefined;
      readonly excludeIds?: ReadonlyArray<SilanMemoryId | string> | undefined;
    },
  ) {
    const seeds = [...new Set(parentMemoryIds)];
    if (seeds.length === 0) return [] as ReadonlyArray<SilanMemoryId>;
    const excluded = new Set<string>(options.excludeIds ?? []);
    const downstream = yield* sql<{ readonly memoryId: string }>`
      WITH RECURSIVE downstream(memory_id) AS (
        SELECT child_id FROM silan_memory_edges
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND parent_id IN ${sql.in(seeds)}
        UNION
        SELECT e.child_id
          FROM silan_memory_edges e
          JOIN downstream d ON e.parent_id = d.memory_id
          WHERE e.environment_id = ${owner.environmentId}
            AND e.owner_scope = ${owner.ownerScope}
      )
      SELECT DISTINCT memory_id AS memoryId FROM downstream
    `.pipe(Effect.orDie);
    const targets = downstream.filter(
      (row) => !excluded.has(row.memoryId) && !seeds.includes(row.memoryId),
    );
    const invalidated: SilanMemoryId[] = [];
    for (const { memoryId } of targets) {
      const updated = yield* sql<{
        readonly position: number;
        readonly lineageId: string;
        readonly summary: string;
      }>`
        UPDATE silan_memory_entries
        SET status = 'invalidated', pinned = 0, valid_until = ${options.now},
          revision = revision + 1, updated_at = ${options.now}
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND memory_id = ${memoryId}
          AND tier = 'inferred'
          AND status IN ('active', 'paused', 'candidate')
        RETURNING position, lineage_id AS lineageId, summary
      `.pipe(Effect.orDie);
      const row = updated[0];
      if (!row) continue;
      yield* removeFts(row.position);
      yield* sql`
        INSERT OR REPLACE INTO silan_memory_transitions (
          environment_id, owner_scope, memory_id, lineage_id,
          from_memory_id, from_summary, user_said, changed_at
        ) VALUES (
          ${owner.environmentId}, ${owner.ownerScope}, ${memoryId}, ${row.lineageId},
          ${options.causeMemoryId ?? null}, ${row.summary}, NULL, ${options.now}
        )
      `.pipe(Effect.orDie);
      invalidated.push(SilanMemoryId.make(memoryId));
    }
    return invalidated as ReadonlyArray<SilanMemoryId>;
  });

  const recordSystemTransition = (
    owner: SilanMemoryOwner,
    row: EntryRow,
    fromId: string,
    now: string,
  ) =>
    sql`
      INSERT OR IGNORE INTO silan_memory_transitions (
        environment_id, owner_scope, memory_id, lineage_id,
        from_memory_id, from_summary, user_said, changed_at
      ) VALUES (
        ${owner.environmentId}, ${owner.ownerScope}, ${row.id}, ${row.lineageId},
        ${fromId}, ${row.summary}, NULL, ${now}
      )
    `.pipe(Effect.orDie);

  const insertTransitionRow = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    transition: SilanMemoryTransition,
  ) {
    yield* sql`
      INSERT INTO silan_memory_transitions (
        environment_id, owner_scope, memory_id, lineage_id,
        from_memory_id, from_summary, user_said, changed_at
      ) VALUES (
        ${owner.environmentId}, ${owner.ownerScope}, ${transition.memoryId}, ${transition.lineageId},
        ${transition.fromMemoryId}, ${transition.fromSummary}, ${transition.userSaid}, ${transition.changedAt}
      )
    `.pipe(Effect.orDie);
  });

  const loadLatestTransitionsByLineages = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    lineageIds: ReadonlyArray<SilanMemoryId>,
  ) {
    const unique = [...new Set(lineageIds)];
    if (unique.length === 0) return new Map<SilanMemoryId, SilanMemoryTransition>();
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
        AND t.lineage_id IN ${sql.in(unique)}
      ORDER BY e.revision DESC, e.position DESC, t.changed_at DESC
    `.pipe(Effect.orDie);
    const latest = new Map<SilanMemoryId, SilanMemoryTransition>();
    for (const row of rows) {
      const key = SilanMemoryId.make(row.lineageId);
      if (!latest.has(key)) {
        latest.set(key, transitionFromRow(row));
      }
    }
    return latest;
  });

  // Index-only date lookup for L1 markers; never reads prior summary or user_said.
  const loadLatestTransitionDatesByLineages = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    lineageIds: ReadonlyArray<SilanMemoryId>,
  ) {
    const unique = [...new Set(lineageIds)];
    if (unique.length === 0) return new Map<SilanMemoryId, string>();
    const rows = yield* sql<{ readonly lineageId: string; readonly changedAt: string }>`
      SELECT lineage_id AS lineageId, max(changed_at) AS changedAt
      FROM silan_memory_transitions
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND lineage_id IN ${sql.in(unique)}
      GROUP BY lineage_id
    `.pipe(Effect.orDie);
    return new Map(rows.map((row) => [SilanMemoryId.make(row.lineageId), row.changedAt]));
  });

  const loadCurrentRow = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    memoryId: SilanMemoryId,
  ) {
    const [row] = yield* sql<EntryRow>`
      SELECT ${columns} FROM silan_memory_entries e
      WHERE e.environment_id = ${owner.environmentId} AND e.owner_scope = ${owner.ownerScope}
        AND e.memory_id = ${memoryId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row;
  });

  const requireMutableRow = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    memoryId: SilanMemoryId,
    expectedRevision: SilanRevision,
  ) {
    const row = yield* loadCurrentRow(owner, memoryId);
    if (!row) return yield* new SilanMemoryStoreError({ reason: "notFound" });
    if (row.revision !== expectedRevision || row.status === "superseded") {
      return yield* new SilanMemoryStoreError({ reason: "revisionConflict" });
    }
    return row;
  });

  const loadBotMemberSpaces = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    botId: SilanBotId,
  ) {
    const rows = yield* sql<{ readonly spaceId: string }>`
      SELECT space_id AS spaceId
      FROM silan_space_bot_memberships
      WHERE ${scoped(owner)} AND bot_id = ${botId}
    `.pipe(Effect.orDie);
    return new Set(rows.map((row) => SilanSpaceId.make(row.spaceId)));
  });

  const loadForkedMemoryIds = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    conversationId: SilanConversationId,
  ) {
    const rows = yield* sql<{ readonly memoryId: string }>`
      SELECT memory_id AS memoryId
      FROM silan_fork_memories
      WHERE ${scoped(owner)} AND conversation_id = ${conversationId}
    `.pipe(Effect.orDie);
    return new Set(rows.map((row) => SilanMemoryId.make(row.memoryId)));
  });

  const loadSpaceMemberBots = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    spaceId: SilanSpaceId,
  ) {
    const rows = yield* sql<{ readonly botId: string }>`
      SELECT bot_id AS botId
      FROM silan_space_bot_memberships
      WHERE ${scoped(owner)} AND space_id = ${spaceId}
    `.pipe(Effect.orDie);
    return rows.map((row) => SilanBotId.make(row.botId));
  });

  const enrichActor = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    actor: SilanMemoryAccessActor,
  ): Effect.fn.Return<SilanMemoryAccessActor> {
    if (actor.kind === "bot") {
      if (actor.memberSpaceIds !== undefined) return actor;
      const memberSpaceIds = yield* loadBotMemberSpaces(owner, actor.botId);
      return { ...actor, memberSpaceIds };
    }
    if (
      actor.kind === "silan" &&
      actor.conversationId != null &&
      actor.forkedMemoryIds === undefined
    ) {
      const forkedMemoryIds = yield* loadForkedMemoryIds(owner, actor.conversationId);
      return forkedMemoryIds.size > 0 ? { ...actor, forkedMemoryIds } : actor;
    }
    return actor;
  });

  const invalidateAffectedCheckpoints = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    conversationIds: ReadonlyArray<string>,
  ) {
    const unique = [...new Set(conversationIds.filter((id) => id.length > 0))];
    if (unique.length === 0) return 0;
    const deleted = yield* sql<{ readonly conversationId: string }>`
      DELETE FROM silan_context_checkpoints
      WHERE ${scoped(owner)} AND conversation_id IN ${sql.in(unique)}
      RETURNING conversation_id AS conversationId
    `.pipe(Effect.orDie);
    return deleted.length;
  });

  const deleteLineageRows = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    lineageId: SilanMemoryId,
    extraConversationIds: ReadonlyArray<string> = [],
  ) {
    const lineageRows = yield* sql<{
      readonly position: number;
      readonly memoryId: string;
      readonly conversationId: string | null;
      readonly spaceId: string | null;
      readonly sourceKind: string | null;
      readonly sourceId: string | null;
      readonly supportingSourceJson: string | null;
    }>`
      SELECT position, memory_id AS memoryId, conversation_id AS conversationId,
        space_id AS spaceId, source_kind AS sourceKind, source_id AS sourceId,
        supporting_source_json AS supportingSourceJson
      FROM silan_memory_entries
      WHERE ${scoped(owner)} AND lineage_id = ${lineageId}
    `;
    const affectedConversations = new Set<string>(extraConversationIds);
    const affectedSpaces = new Set<string>();
    const experienceIds = new Set<string>();
    for (const row of lineageRows) {
      if (row.conversationId !== null) affectedConversations.add(row.conversationId);
      if (row.spaceId !== null) affectedSpaces.add(row.spaceId);
      if (row.sourceKind === "userMessage" && row.sourceId !== null) {
        experienceIds.add(row.sourceId);
      }
      if (row.supportingSourceJson !== null) {
        for (const source of decodeSources(row.supportingSourceJson)) {
          if (source.kind === "userMessage") experienceIds.add(source.id);
        }
      }
    }
    if (lineageRows.length > 0) {
      const positions = lineageRows.map((row) => row.position);
      const memoryIds = lineageRows.map((row) => row.memoryId);
      const forkRows = yield* sql<{ readonly conversationId: string }>`
        SELECT DISTINCT conversation_id AS conversationId
        FROM silan_fork_memories
        WHERE ${scoped(owner)} AND memory_id IN ${sql.in(memoryIds)}
      `;
      for (const row of forkRows) affectedConversations.add(row.conversationId);
      if (experienceIds.size > 0) {
        const expRows = yield* sql<{ readonly conversationId: string }>`
          SELECT DISTINCT conversation_id AS conversationId
          FROM silan_experiences
          WHERE ${scoped(owner)} AND experience_id IN ${sql.in([...experienceIds])}
        `;
        for (const row of expRows) affectedConversations.add(row.conversationId);
      }
      if (affectedSpaces.size > 0) {
        const spaceConvRows = yield* sql<{ readonly conversationId: string }>`
          SELECT conversation_id AS conversationId
          FROM silan_conversations
          WHERE ${scoped(owner)} AND space_id IN ${sql.in([...affectedSpaces])}
        `;
        for (const row of spaceConvRows) affectedConversations.add(row.conversationId);
      }
      const accessConvRows = yield* sql<{ readonly conversationId: string }>`
        SELECT DISTINCT conversation_id AS conversationId
        FROM silan_memory_access_log
        WHERE ${scoped(owner)} AND memory_id IN ${sql.in(memoryIds)}
          AND conversation_id IS NOT NULL
      `;
      for (const row of accessConvRows) affectedConversations.add(row.conversationId);
      yield* sql`DELETE FROM silan_memory_entry_fts WHERE rowid IN ${sql.in(positions)}`;
      yield* sql`
        DELETE FROM silan_fork_memories
        WHERE ${scoped(owner)} AND memory_id IN ${sql.in(memoryIds)}
      `;
      yield* sql`
        DELETE FROM silan_memory_embeddings
        WHERE ${scoped(owner)} AND memory_id IN ${sql.in(memoryIds)}
      `;
      yield* sql`
        DELETE FROM silan_memory_access_log
        WHERE ${scoped(owner)} AND memory_id IN ${sql.in(memoryIds)}
      `;
      yield* sql`
        DELETE FROM silan_memory_edges
        WHERE ${scoped(owner)}
          AND (child_id IN ${sql.in(memoryIds)} OR parent_id IN ${sql.in(memoryIds)})
      `;
      yield* sql`
        DELETE FROM silan_memory_grants
        WHERE ${scoped(owner)} AND (lineage_id = ${lineageId} OR memory_id IN ${sql.in(memoryIds)})
      `;
      yield* sql`
        DELETE FROM silan_memory_temporal
        WHERE ${scoped(owner)} AND lineage_id = ${lineageId}
      `;
      yield* sql`
        DELETE FROM silan_memory_transitions
        WHERE ${scoped(owner)}
          AND (lineage_id = ${lineageId} OR from_memory_id IN ${sql.in(memoryIds)})
      `;
      yield* sql`
        UPDATE silan_memory_entries
        SET superseded_by = NULL
        WHERE ${scoped(owner)} AND lineage_id = ${lineageId}
      `;
      yield* sql`
        DELETE FROM silan_memory_entries
        WHERE ${scoped(owner)} AND lineage_id = ${lineageId}
      `;
    } else {
      const accessConvRows = yield* sql<{ readonly conversationId: string }>`
        SELECT DISTINCT conversation_id AS conversationId
        FROM silan_memory_access_log
        WHERE ${scoped(owner)} AND memory_id = ${lineageId}
          AND conversation_id IS NOT NULL
      `;
      for (const row of accessConvRows) affectedConversations.add(row.conversationId);
      yield* sql`
        DELETE FROM silan_memory_access_log
        WHERE ${scoped(owner)} AND memory_id = ${lineageId}
      `;
      yield* sql`
        DELETE FROM silan_memory_edges
        WHERE ${scoped(owner)} AND (child_id = ${lineageId} OR parent_id = ${lineageId})
      `;
      yield* sql`
        DELETE FROM silan_memory_grants
        WHERE ${scoped(owner)} AND (lineage_id = ${lineageId} OR memory_id = ${lineageId})
      `;
      yield* sql`
        DELETE FROM silan_memory_temporal
        WHERE ${scoped(owner)} AND lineage_id = ${lineageId}
      `;
      yield* sql`
        DELETE FROM silan_memory_transitions
        WHERE ${scoped(owner)}
          AND (lineage_id = ${lineageId} OR from_memory_id = ${lineageId})
      `;
    }
    yield* invalidateAffectedCheckpoints(owner, [...affectedConversations]);
    return lineageRows.length;
  }, Effect.orDie);

  const spaceExists = Effect.fnUntraced(function* (owner: SilanMemoryOwner, spaceId: string) {
    const [row] = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present FROM silan_spaces
      WHERE ${scoped(owner)} AND space_id = ${spaceId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row !== undefined;
  });

  const loadSpaceTitles = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    spaceIds: ReadonlyArray<string>,
  ) {
    const unique = [...new Set(spaceIds)];
    if (unique.length === 0) return new Map<string, string>();
    const rows = yield* sql<{ readonly spaceId: string; readonly title: string }>`
      SELECT space_id AS spaceId, title
      FROM silan_spaces
      WHERE ${scoped(owner)} AND space_id IN ${sql.in(unique)}
    `.pipe(Effect.orDie);
    return new Map(rows.map((row) => [row.spaceId, row.title]));
  });

  const readExperienceExcerpt = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    experienceId: string,
    experienceRevision: number,
  ) {
    const [row] = yield* sql<{ readonly content: string }>`
      SELECT content FROM silan_experiences
      WHERE ${scoped(owner)} AND experience_id = ${experienceId} AND revision = ${experienceRevision}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row ? normalizeEvidenceQuote(row.content.slice(0, 240)) : null;
  });

  return {
    columns,
    scoped,
    activeSpaceGuard,
    suppressionGuard,
    silanScopeSql,
    upsertFts,
    removeFts,
    activeMatches,
    countPinnedInBucket,
    insertEntryRow,
    insertEdgeRow,
    cascadeInvalidateDownstream,
    insertTransitionRow,
    recordSystemTransition,
    loadLatestTransitionsByLineages,
    loadLatestTransitionDatesByLineages,
    loadCurrentRow,
    requireMutableRow,
    enrichActor,
    loadSpaceMemberBots,
    deleteLineageRows,
    spaceExists,
    loadSpaceTitles,
    readExperienceExcerpt,
  };
}

export type SilanMemoryStoreShared = ReturnType<typeof makeMemoryStoreShared>;
