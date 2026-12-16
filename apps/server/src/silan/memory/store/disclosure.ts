import {
  SilanBotId,
  SilanConversationId,
  SilanMemoryId,
  SilanSpaceId,
  SilanWorkObjectId,
  workingRuleParts,
  type SilanWorkingDefault,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_MEMORY_PINNED_LIMIT,
  summarizeSilanMemoryBody,
  type SilanMemoryAccessDenialReason,
  type SilanMemoryEntry,
  type SilanMemorySource,
  type SilanMemoryTransition,
} from "@t3tools/contracts/silan/memory";
import type { SilanMemoryTemporalFacet } from "@t3tools/contracts/silan/temporal";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { extractNoteBlockPlainText } from "../../workspace/noteSearchText.ts";
import { canAccessMemory, type SilanMemoryAccessActor } from "./access.ts";
import { compareRankedMemories, computeCompositeMemoryScore } from "./scoring.ts";
import type { SilanMemoryStoreShared } from "./shared.ts";
import {
  decodeBlockIds,
  entryFromRow,
  entrySpaceId,
  isEntryCrossSpace,
  type EntryRow,
  type NoteIndexRow,
  type SilanMemoryDisclosureNoteSection,
  type SilanMemoryDisclosureSnapshot,
  type SilanMemoryEvidenceRecord,
  type SilanMemoryEvidenceResult,
  type SilanMemoryOwner,
  type SilanMemorySearchHit,
  type SilanMemoryStoreDeps,
  type SilanSearchMemoryEntriesInput,
} from "./types.ts";

const WORKING_RULES_L0_LIMIT = 12;
const EVIDENCE_EXCERPT_MAX_CHARS = 800;

function extractStoredNoteBlockText(blockJson: string): string {
  try {
    return extractNoteBlockPlainText(JSON.parse(blockJson));
  } catch {
    return "";
  }
}

function extractNotePageTitle(pageJson: string): string {
  try {
    const parsed = JSON.parse(pageJson) as { title?: unknown; title_content?: unknown };
    if (typeof parsed.title === "string" && parsed.title.trim().length > 0) {
      return parsed.title.trim();
    }
    const fromRuns = extractNoteBlockPlainText({ content: parsed.title_content });
    if (fromRuns.length > 0) return fromRuns;
  } catch {
    // Ignore malformed page JSON rather than exposing raw JSON metadata.
  }
  return "";
}

function extractOrderedNoteBodyText(
  rows: ReadonlyArray<{
    readonly blockId: string;
    readonly parentId: string | null;
    readonly blockJson: string;
  }>,
): string {
  interface ParsedEvidenceBlock {
    readonly blockId: string;
    readonly parentId: string | null;
    readonly order: number;
    readonly text: string;
  }
  const blocks: ParsedEvidenceBlock[] = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.blockJson) as { order?: unknown };
      const order =
        typeof parsed.order === "number" && Number.isFinite(parsed.order) ? parsed.order : 0;
      blocks.push({
        blockId: row.blockId,
        parentId: row.parentId,
        order,
        text: extractNoteBlockPlainText(parsed),
      });
    } catch {
      // Skip malformed blocks.
    }
  }
  const knownIds = new Set(blocks.map((block) => block.blockId));
  const byParent = new Map<string | null, ParsedEvidenceBlock[]>();
  for (const block of blocks) {
    const key = block.parentId !== null && knownIds.has(block.parentId) ? block.parentId : null;
    const list = byParent.get(key);
    if (list) list.push(block);
    else byParent.set(key, [block]);
  }
  for (const siblings of byParent.values()) {
    siblings.sort((a, b) => a.order - b.order || a.blockId.localeCompare(b.blockId));
  }
  const lines: string[] = [];
  const visited = new Set<string>();
  const walk = (parentId: string | null) => {
    for (const block of byParent.get(parentId) ?? []) {
      if (visited.has(block.blockId)) continue;
      visited.add(block.blockId);
      if (block.text.length > 0) lines.push(block.text);
      walk(block.blockId);
    }
  };
  walk(null);
  for (const block of blocks) {
    if (!visited.has(block.blockId) && block.text.length > 0) lines.push(block.text);
  }
  return lines.join("\n").trim();
}

export interface SilanMemoryDisclosureQueryInput {
  readonly spaceId?: SilanSpaceId | null | undefined;
  readonly conversationId?: SilanConversationId | null | undefined;
  readonly query?: string | undefined;
  readonly memberBotIds?: ReadonlyArray<SilanBotId> | undefined;
  readonly now?: string | undefined;
}

export interface SilanOpenMemoriesInput {
  readonly memoryIds: ReadonlyArray<SilanMemoryId>;
  readonly actor: SilanMemoryAccessActor;
  readonly approvedCrossSpaceIds?: ReadonlySet<SilanMemoryId> | undefined;
  readonly explicitCrossSpace?: boolean | undefined;
  readonly now?: string | undefined;
}

export interface SilanOpenedMemoryItem {
  readonly entry: SilanMemoryEntry;
  readonly temporal?: SilanMemoryTemporalFacet | undefined;
  readonly latestTransition?: SilanMemoryTransition | undefined;
  readonly crossSpace: boolean;
  readonly spaceTitle: string | null;
}

export interface SilanOpenMemoriesResult {
  readonly entries: ReadonlyArray<SilanOpenedMemoryItem>;
  readonly notFound: ReadonlyArray<SilanMemoryId>;
  readonly denied: ReadonlyArray<{
    readonly memoryId: SilanMemoryId;
    readonly reason: SilanMemoryAccessDenialReason;
  }>;
}

export interface SilanReadMemoryEvidenceInput {
  readonly memoryId: SilanMemoryId;
  readonly actor: SilanMemoryAccessActor;
  readonly approvedCrossSpaceIds?: ReadonlySet<SilanMemoryId> | undefined;
  readonly explicitCrossSpace?: boolean | undefined;
  readonly now?: string | undefined;
}

export type SilanReadMemoryEvidenceOutcome =
  | { readonly status: "ok"; readonly result: SilanMemoryEvidenceResult }
  | { readonly status: "notFound" }
  | { readonly status: "denied"; readonly reason: SilanMemoryAccessDenialReason };

interface DisclosureSearchDeps {
  readonly searchDetailed: (
    owner: SilanMemoryOwner,
    input: SilanSearchMemoryEntriesInput,
  ) => Effect.Effect<ReadonlyArray<SilanMemorySearchHit>>;
  readonly touchUsed: (
    owner: SilanMemoryOwner,
    memoryIds: ReadonlyArray<SilanMemoryId>,
    nowIso?: string,
  ) => Effect.Effect<void>;
}

export function makeMemoryStoreDisclosure(
  { sql }: SilanMemoryStoreDeps,
  shared: SilanMemoryStoreShared,
  queries: DisclosureSearchDeps,
) {
  const {
    columns,
    scoped,
    activeSpaceGuard,
    suppressionGuard,
    silanScopeSql,
    loadCurrentRow,
    loadLatestTransitionsByLineages,
    loadLatestTransitionDatesByLineages,
    enrichActor,
    loadSpaceMemberBots,
    loadSpaceTitles,
  } = shared;

  const getMany = Effect.fn("SilanMemoryStore.getMany")(function* (
    owner: SilanMemoryOwner,
    input: SilanOpenMemoriesInput,
  ): Effect.fn.Return<SilanOpenMemoriesResult> {
    const requested = [...new Set(input.memoryIds)].slice(0, 8);
    if (requested.length === 0) return { entries: [], notFound: [], denied: [] };
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    const enrichedActor = yield* enrichActor(owner, input.actor);
    const currentSpaceId =
      enrichedActor.kind === "silan" || enrichedActor.kind === "bot"
        ? (enrichedActor.spaceId ?? null)
        : null;
    const rows = yield* sql<EntryRow>`
      SELECT ${columns} FROM silan_memory_entries e
      WHERE e.environment_id = ${owner.environmentId}
        AND e.owner_scope = ${owner.ownerScope}
        AND e.memory_id IN ${sql.in(requested)}
    `.pipe(Effect.orDie);
    const byId = new Map(rows.map((row) => [SilanMemoryId.make(row.id), entryFromRow(row)]));
    const allowedEntries: SilanMemoryEntry[] = [];
    const notFound: SilanMemoryId[] = [];
    const denied: Array<{
      readonly memoryId: SilanMemoryId;
      readonly reason: SilanMemoryAccessDenialReason;
    }> = [];

    for (const id of requested) {
      const entry = byId.get(id);
      if (!entry) {
        notFound.push(id);
        continue;
      }
      const actorForEntry: SilanMemoryAccessActor =
        enrichedActor.kind === "silan" &&
        (input.explicitCrossSpace === true || input.approvedCrossSpaceIds?.has(id) === true)
          ? { ...enrichedActor, explicitCrossSpace: true }
          : enrichedActor;
      const decision = canAccessMemory(entry, actorForEntry, { now });
      if (!decision.allowed) {
        denied.push({ memoryId: id, reason: decision.reason });
        continue;
      }
      allowedEntries.push(entry);
    }

    if (allowedEntries.length > 0) {
      yield* queries.touchUsed(
        owner,
        allowedEntries.map((entry) => entry.id),
        now,
      );
    }
    const spaceIds = allowedEntries
      .map((entry) => entrySpaceId(entry.scope))
      .filter((id): id is SilanSpaceId => id !== null);
    const spaceTitles = yield* loadSpaceTitles(owner, spaceIds);
    const latestTransitions = yield* loadLatestTransitionsByLineages(
      owner,
      allowedEntries.map((entry) => entry.lineageId),
    );

    return {
      entries: allowedEntries.map((entry) => {
        const spaceId = entrySpaceId(entry.scope);
        const latestTransition = latestTransitions.get(entry.lineageId);
        return {
          entry,
          ...(latestTransition ? { latestTransition } : {}),
          crossSpace:
            enrichedActor.kind === "silan" ? isEntryCrossSpace(entry, currentSpaceId) : false,
          spaceTitle: spaceId ? (spaceTitles.get(spaceId) ?? null) : null,
        };
      }),
      notFound,
      denied,
    };
  });

  // Internal evidence loader shares the caller's span to avoid per-source tracing churn.
  const loadSourceEvidence = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    source: SilanMemorySource,
  ) {
    if (source.kind === "userMessage") {
      const [row] = yield* sql<{
        readonly conversationId: string;
        readonly messageId: string;
        readonly occurredAt: string;
        readonly content: string;
      }>`
          SELECT conversation_id AS conversationId, message_id AS messageId,
            occurred_at AS occurredAt, content
          FROM silan_experiences
          WHERE ${scoped(owner)} AND experience_id = ${source.id} AND revision = ${source.revision}
          LIMIT 1
        `;
      if (!row) return null;
      return {
        kind: "userMessage",
        id: source.id,
        revision: source.revision,
        conversationId: SilanConversationId.make(row.conversationId),
        messageId: row.messageId,
        occurredAt: row.occurredAt,
        excerpt: summarizeSilanMemoryBody(row.content, EVIDENCE_EXCERPT_MAX_CHARS),
      } satisfies SilanMemoryEvidenceRecord;
    }
    if (source.kind === "workResult") {
      const [row] = yield* sql<{
        readonly workId: string;
        readonly attempt: number;
        readonly conversationId: string;
        readonly occurredAt: string;
        readonly resultJson: string;
      }>`
          SELECT work_id AS workId, attempt, conversation_id AS conversationId,
            occurred_at AS occurredAt, result_json AS resultJson
          FROM silan_work_experiences
          WHERE ${scoped(owner)} AND experience_id = ${source.id}
          LIMIT 1
        `;
      if (!row) return null;
      return {
        kind: "workResult",
        id: source.id,
        revision: source.revision,
        conversationId: SilanConversationId.make(row.conversationId),
        workId: row.workId,
        attempt: row.attempt,
        occurredAt: row.occurredAt,
        excerpt: summarizeSilanMemoryBody(row.resultJson, EVIDENCE_EXCERPT_MAX_CHARS),
      } satisfies SilanMemoryEvidenceRecord;
    }
    if (source.kind === "workVerification") {
      const [row] = yield* sql<{
        readonly workId: string;
        readonly attempt: number;
        readonly conversationId: string;
        readonly occurredAt: string;
        readonly verificationJson: string;
      }>`
          SELECT work_id AS workId, attempt, conversation_id AS conversationId,
            occurred_at AS occurredAt, verification_json AS verificationJson
          FROM silan_work_verification_experiences
          WHERE ${scoped(owner)} AND experience_id = ${source.id}
          LIMIT 1
        `;
      if (!row) return null;
      return {
        kind: "workVerification",
        id: source.id,
        revision: source.revision,
        conversationId: SilanConversationId.make(row.conversationId),
        workId: row.workId,
        attempt: row.attempt,
        occurredAt: row.occurredAt,
        excerpt: summarizeSilanMemoryBody(row.verificationJson, EVIDENCE_EXCERPT_MAX_CHARS),
      } satisfies SilanMemoryEvidenceRecord;
    }
    if (source.kind === "imeEvent") {
      const [row] = yield* sql<{
        readonly occurredAt: string;
        readonly text: string;
      }>`
          SELECT occurred_at AS occurredAt, text
          FROM silan_ime_typing_events
          WHERE ${scoped(owner)} AND event_id = ${source.id}
          LIMIT 1
        `;
      if (!row) return null;
      return {
        kind: "imeEvent",
        id: source.id,
        revision: source.revision,
        occurredAt: row.occurredAt,
        excerpt: summarizeSilanMemoryBody(row.text, EVIDENCE_EXCERPT_MAX_CHARS),
      } satisfies SilanMemoryEvidenceRecord;
    }
    const [noteRow] = yield* sql<{ readonly pageJson: string }>`
        SELECT page_json AS pageJson FROM silan_note_pages
        WHERE ${scoped(owner)} AND object_id = ${source.id}
        LIMIT 1
      `;
    if (!noteRow) return null;

    if (source.blockId !== undefined) {
      const [blockRow] = yield* sql<{ readonly blockJson: string | null }>`
          SELECT block_json AS blockJson FROM silan_note_blocks
          WHERE ${scoped(owner)} AND object_id = ${source.id}
            AND block_id = ${source.blockId} AND block_json IS NOT NULL
          LIMIT 1
        `;
      if (blockRow?.blockJson) {
        const blockText = extractStoredNoteBlockText(blockRow.blockJson);
        if (blockText.length > 0) {
          return {
            kind: "note",
            id: source.id,
            revision: source.revision,
            blockId: source.blockId,
            excerpt: summarizeSilanMemoryBody(blockText, EVIDENCE_EXCERPT_MAX_CHARS),
          } satisfies SilanMemoryEvidenceRecord;
        }
      }
    }

    const blockRows = yield* sql<{
      readonly blockId: string;
      readonly parentId: string | null;
      readonly blockJson: string;
    }>`
        SELECT block_id AS blockId, parent_id AS parentId, block_json AS blockJson
        FROM silan_note_blocks
        WHERE ${scoped(owner)} AND object_id = ${source.id}
          AND block_json IS NOT NULL
      `;
    const bodyText = extractOrderedNoteBodyText(blockRows);
    const fallbackText = bodyText.length > 0 ? bodyText : extractNotePageTitle(noteRow.pageJson);
    return {
      kind: "note",
      id: source.id,
      revision: source.revision,
      excerpt: summarizeSilanMemoryBody(fallbackText, EVIDENCE_EXCERPT_MAX_CHARS),
    } satisfies SilanMemoryEvidenceRecord;
  }, Effect.orDie);

  const readEvidence = Effect.fn("SilanMemoryStore.readEvidence")(function* (
    owner: SilanMemoryOwner,
    input: SilanReadMemoryEvidenceInput,
  ): Effect.fn.Return<SilanReadMemoryEvidenceOutcome> {
    const row = yield* loadCurrentRow(owner, input.memoryId);
    if (!row) return { status: "notFound" };
    const entry = entryFromRow(row);
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    const enrichedActor = yield* enrichActor(owner, input.actor);
    const actorForEntry: SilanMemoryAccessActor =
      enrichedActor.kind === "silan" &&
      (input.explicitCrossSpace === true || input.approvedCrossSpaceIds?.has(entry.id) === true)
        ? { ...enrichedActor, explicitCrossSpace: true }
        : enrichedActor;
    const decision = canAccessMemory(entry, actorForEntry, { now });
    if (!decision.allowed) return { status: "denied", reason: decision.reason };

    yield* queries.touchUsed(owner, [entry.id], now);
    const allSources = [
      ...(entry.source ? [entry.source] : []),
      ...(entry.supportingSources ?? []),
    ];
    const sources: SilanMemoryEvidenceRecord[] = [];
    for (const source of allSources) {
      const loaded = yield* loadSourceEvidence(owner, source);
      if (loaded) sources.push(loaded);
    }
    const currentSpaceId =
      enrichedActor.kind === "silan" || enrichedActor.kind === "bot"
        ? (enrichedActor.spaceId ?? null)
        : null;
    const spaceId = entrySpaceId(entry.scope);
    const spaceTitles = spaceId ? yield* loadSpaceTitles(owner, [spaceId]) : new Map();

    return {
      status: "ok",
      result: {
        memoryId: entry.id,
        revision: entry.revision,
        scope: entry.scope,
        crossSpace:
          enrichedActor.kind === "silan" ? isEntryCrossSpace(entry, currentSpaceId) : false,
        spaceTitle: spaceId ? (spaceTitles.get(spaceId) ?? null) : null,
        evidenceQuote: entry.evidenceQuote,
        sources,
      },
    };
  });

  const loadDisclosureContext = Effect.fn("SilanMemoryStore.loadDisclosureContext")(function* (
    owner: SilanMemoryOwner,
    input: SilanMemoryDisclosureQueryInput,
  ): Effect.fn.Return<SilanMemoryDisclosureSnapshot> {
    const [presence] = yield* sql<{ readonly hasEntries: number; readonly hasNotes: number }>`
      SELECT
        EXISTS (
          SELECT 1 FROM silan_memory_entries e
          WHERE e.environment_id = ${owner.environmentId}
            AND e.owner_scope = ${owner.ownerScope}
            AND e.status = 'active'
        ) AS hasEntries,
        EXISTS (
          SELECT 1 FROM silan_memory_note_index ni
          WHERE ni.environment_id = ${owner.environmentId}
            AND ni.owner_scope = ${owner.ownerScope}
        ) AS hasNotes
    `.pipe(Effect.orDie);
    if (!presence || (presence.hasEntries === 0 && presence.hasNotes === 0)) {
      return {
        pinned: [],
        workingDefaults: [],
        workingRuleEntries: [],
        catalog: [],
        catalogChangedAt: new Map(),
        totalCatalogCount: 0,
        noteSections: [],
        botMemoryCounts: [],
      };
    }

    const current = yield* DateTime.now;
    const now = input.now ?? DateTime.formatIso(current);
    const parsedNow = Date.parse(now);
    const nowMs = Number.isFinite(parsedNow) ? parsedNow : DateTime.toEpochMillis(current);
    const spaceId = input.spaceId ?? null;
    const conversationId = input.conversationId ?? null;
    const memberBots =
      presence.hasNotes === 0
        ? []
        : input.memberBotIds !== undefined
          ? [...input.memberBotIds]
          : spaceId !== null
            ? yield* loadSpaceMemberBots(owner, spaceId)
            : [];
    const baseActor: Extract<SilanMemoryAccessActor, { kind: "silan" }> = {
      kind: "silan",
      spaceId,
      conversationId,
      ...(input.memberBotIds !== undefined ? { memberBotIds: input.memberBotIds } : {}),
    };
    const enriched = presence.hasEntries === 0 ? baseActor : yield* enrichActor(owner, baseActor);
    const actor = enriched.kind === "silan" ? enriched : baseActor;
    const scopeClause = silanScopeSql(actor, { crossSpace: false });
    const spaceGuard = activeSpaceGuard(false);
    const suppressGuard = suppressionGuard(spaceId, conversationId);

    const pinnedRows =
      presence.hasEntries === 0
        ? []
        : yield* sql<EntryRow>`
            SELECT ${columns} FROM silan_memory_entries e
            WHERE e.environment_id = ${owner.environmentId}
              AND e.owner_scope = ${owner.ownerScope}
              AND e.status = 'active'
              AND e.pinned = 1
              AND e.kind <> 'workingRule'
              AND (e.expires_at IS NULL OR e.expires_at > ${now})
              ${scopeClause}
              ${spaceGuard}
              ${suppressGuard}
            ORDER BY (e.scope_kind = 'space') DESC, e.updated_at DESC, e.position DESC
            LIMIT ${SILAN_MEMORY_PINNED_LIMIT}
          `.pipe(Effect.orDie);
    const pinned = pinnedRows
      .map(entryFromRow)
      .filter((entry) => canAccessMemory(entry, actor, { now }).allowed);
    const pinnedIds = new Set(pinned.map((entry) => entry.id));

    const ruleRows =
      presence.hasEntries === 0
        ? []
        : yield* sql<EntryRow>`
            SELECT ${columns} FROM silan_memory_entries e
            WHERE e.environment_id = ${owner.environmentId}
              AND e.owner_scope = ${owner.ownerScope}
              AND e.status = 'active'
              AND e.kind = 'workingRule'
              AND e.rule_key IS NOT NULL
              AND e.rule_value IS NOT NULL
              AND (e.scope_kind = 'conversation' OR e.context_use = 'privateDefault')
              AND (e.expires_at IS NULL OR e.expires_at > ${now})
              AND (
                e.source_kind IS NULL
                OR e.source_kind <> 'userMessage'
                OR EXISTS (
                  SELECT 1 FROM silan_experiences exp
                  JOIN silan_conversation_messages msg
                    ON msg.environment_id = exp.environment_id
                   AND msg.owner_scope = exp.owner_scope
                   AND msg.conversation_id = exp.conversation_id
                   AND msg.message_id = exp.message_id
                   AND msg.revision = exp.message_revision
                   AND msg.lifecycle = 'active'
                  WHERE exp.environment_id = e.environment_id
                    AND exp.owner_scope = e.owner_scope
                    AND exp.experience_id = e.source_id
                    AND exp.revision = e.source_revision
                )
              )
              AND (
                e.supporting_source_json IS NULL
                OR NOT EXISTS (
                  SELECT 1 FROM json_each(e.supporting_source_json) j
                  WHERE json_extract(j.value, '$.kind') = 'userMessage'
                    AND NOT EXISTS (
                      SELECT 1 FROM silan_experiences exp
                      JOIN silan_conversation_messages msg
                        ON msg.environment_id = exp.environment_id
                       AND msg.owner_scope = exp.owner_scope
                       AND msg.conversation_id = exp.conversation_id
                       AND msg.message_id = exp.message_id
                       AND msg.revision = exp.message_revision
                       AND msg.lifecycle = 'active'
                      WHERE exp.environment_id = e.environment_id
                        AND exp.owner_scope = e.owner_scope
                        AND exp.experience_id = json_extract(j.value, '$.id')
                        AND exp.revision = json_extract(j.value, '$.revision')
                    )
                )
              )
              ${scopeClause}
              ${spaceGuard}
              ${suppressGuard}
            ORDER BY (e.origin = 'userStated') DESC, e.confirmed DESC, (e.scope_kind = 'conversation') DESC, e.position DESC
            LIMIT ${WORKING_RULES_L0_LIMIT * 2}
          `.pipe(Effect.orDie);
    const workingDefaults: SilanWorkingDefault[] = [];
    const workingRuleEntries: SilanMemoryEntry[] = [];
    const seenRuleKeys = new Set<string>();
    for (const row of ruleRows) {
      const entry = entryFromRow(row);
      if (!canAccessMemory(entry, actor, { now }).allowed) continue;
      if (!entry.ruleKey || !entry.ruleValue || seenRuleKeys.has(entry.ruleKey)) continue;
      seenRuleKeys.add(entry.ruleKey);
      const { artifact, dimension } = workingRuleParts(entry.ruleKey);
      workingRuleEntries.push(entry);
      workingDefaults.push({
        artifact,
        dimension,
        value: entry.ruleValue,
        basis: entry.origin === "userStated" || entry.confirmed ? "stated" : "inferred",
      });
      if (workingDefaults.length >= WORKING_RULES_L0_LIMIT) break;
    }

    const [countRow] =
      presence.hasEntries === 0
        ? [{ total: 0 }]
        : yield* sql<{ readonly total: number }>`
            SELECT count(*) AS total
            FROM silan_memory_entries e
            WHERE e.environment_id = ${owner.environmentId}
              AND e.owner_scope = ${owner.ownerScope}
              AND e.status = 'active'
              AND e.pinned = 0
              AND e.kind <> 'workingRule'
              AND (e.expires_at IS NULL OR e.expires_at > ${now})
              ${scopeClause}
              ${spaceGuard}
              ${suppressGuard}
          `.pipe(Effect.orDie);

    const rankingContext = {
      nowMs,
      spaceId,
      conversationId,
    };
    const candidatesById = new Map<
      SilanMemoryId,
      {
        readonly entry: SilanMemoryEntry;
        readonly score: number;
        readonly updatedAt: string;
        readonly position: number;
      }
    >();
    const mergeCandidate = (entry: SilanMemoryEntry, score: number, position: number) => {
      if (pinnedIds.has(entry.id) || entry.kind === "workingRule") return;
      const existing = candidatesById.get(entry.id);
      if (!existing || score > existing.score) {
        candidatesById.set(entry.id, { entry, score, updatedAt: entry.updatedAt, position });
      }
    };

    const totalNonPinned = countRow?.total ?? 0;
    if (totalNonPinned > 0 && input.query && input.query.trim().length > 0) {
      const ftsHits = yield* queries.searchDetailed(owner, {
        query: input.query,
        actor,
        limit: 32,
        now,
      });
      for (let i = 0; i < ftsHits.length; i += 1) {
        const hit = ftsHits[i]!;
        mergeCandidate(hit.entry, hit.score, 10_000 - i);
      }
    }

    const recentRows =
      totalNonPinned === 0
        ? []
        : yield* sql<EntryRow>`
            SELECT ${columns} FROM silan_memory_entries e
            WHERE e.environment_id = ${owner.environmentId}
              AND e.owner_scope = ${owner.ownerScope}
              AND e.status = 'active'
              AND e.pinned = 0
              AND e.kind <> 'workingRule'
              AND (e.expires_at IS NULL OR e.expires_at > ${now})
              ${scopeClause}
              ${spaceGuard}
              ${suppressGuard}
            ORDER BY (e.scope_kind = 'conversation') DESC, (e.scope_kind = 'space') DESC,
              e.hit_count DESC, e.updated_at DESC, e.position DESC
            LIMIT 48
          `.pipe(Effect.orDie);
    for (const row of recentRows) {
      const entry = entryFromRow(row);
      if (!canAccessMemory(entry, actor, { now }).allowed) continue;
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
          normBm25: 0,
        },
        rankingContext,
      );
      mergeCandidate(entry, score, row.position);
    }

    const catalog = [...candidatesById.values()]
      .toSorted(compareRankedMemories)
      .map((item) => item.entry);
    const catalogChangedAt = yield* loadLatestTransitionDatesByLineages(
      owner,
      catalog.map((entry) => entry.lineageId),
    );

    const noteFilters = [];
    if (spaceId !== null) {
      noteFilters.push(sql`(ni.note_role = 'spaceRules' AND ni.space_id = ${spaceId})`);
    }
    if (memberBots.length > 0) {
      noteFilters.push(sql`(ni.note_role = 'botSkill' AND ni.bot_id IN ${sql.in(memberBots)})`);
    }
    const noteRows =
      presence.hasNotes === 0 || noteFilters.length === 0
        ? []
        : yield* sql<NoteIndexRow>`
            SELECT ni.object_id AS objectId, ni.note_role AS noteRole, ni.bot_id AS botId,
              ni.space_id AS spaceId, ni.note_revision AS noteRevision, ni.section_id AS sectionId,
              ni.heading, ni.preview, ni.block_ids_json AS blockIdsJson, ni.byte_length AS byteLength
            FROM silan_memory_note_index ni
            WHERE ni.environment_id = ${owner.environmentId}
              AND ni.owner_scope = ${owner.ownerScope}
              AND (${sql.join(" OR ", false)(noteFilters)})
              AND NOT EXISTS (
                SELECT 1 FROM silan_work_objects o
                WHERE o.environment_id = ni.environment_id
                  AND o.owner_scope = ni.owner_scope
                  AND o.object_id = ni.object_id
                  AND o.lifecycle <> 'active'
              )
            ORDER BY (ni.note_role = 'spaceRules') DESC, ni.object_id ASC, ni.section_id ASC
            LIMIT 32
          `.pipe(Effect.orDie);
    const noteSections: SilanMemoryDisclosureNoteSection[] = noteRows.map((row) => ({
      role: row.noteRole,
      objectId: SilanWorkObjectId.make(row.objectId),
      botId: row.botId === null ? null : SilanBotId.make(row.botId),
      spaceId: row.spaceId === null ? null : SilanSpaceId.make(row.spaceId),
      noteRevision: row.noteRevision,
      sectionId: row.sectionId,
      heading: row.heading,
      preview: row.preview,
      blockIds: decodeBlockIds(row.blockIdsJson),
      byteLength: row.byteLength,
    }));

    const botCountRows =
      presence.hasEntries === 0
        ? []
        : yield* sql<{ readonly botId: string; readonly count: number }>`
            SELECT e.bot_id AS botId, count(*) AS count
            FROM silan_memory_entries e
            WHERE e.environment_id = ${owner.environmentId}
              AND e.owner_scope = ${owner.ownerScope}
              AND e.status = 'active'
              AND e.bot_id IS NOT NULL
              AND (e.expires_at IS NULL OR e.expires_at > ${now})
              AND (
                e.scope_kind = 'bot'
                ${spaceId !== null ? sql`OR (e.scope_kind = 'botInSpace' AND e.space_id = ${spaceId})` : sql``}
              )
              ${spaceGuard}
            GROUP BY e.bot_id
            ORDER BY count DESC, e.bot_id ASC
            LIMIT 12
          `.pipe(Effect.orDie);

    return {
      pinned,
      workingDefaults,
      workingRuleEntries,
      catalog,
      catalogChangedAt,
      totalCatalogCount: Math.max(catalog.length, countRow?.total ?? 0),
      noteSections,
      botMemoryCounts: botCountRows.map((row) => ({
        botId: SilanBotId.make(row.botId),
        count: row.count,
      })),
    };
  });

  return {
    getMany,
    readEvidence,
    loadDisclosureContext,
  };
}
