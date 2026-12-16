import { EnvironmentId, IsoDateTime, ThreadId } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanConversationId,
  SilanMemoryId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanMemoryAccessLogEntry,
  SilanMemoryAccessLogItem,
  SilanMemoryGrantId,
  type SilanMemoryAccessActorKind,
  type SilanMemoryAccessKind,
  type SilanMemoryAccessLayer,
} from "@t3tools/contracts/silan/memory";
import { SilanWorkId } from "@t3tools/contracts/silan/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { SilanMemoryStoreShared } from "./shared.ts";
import type { SilanMemoryOwner, SilanMemoryStoreDeps } from "./types.ts";

const decodeAccessLogEntry = Schema.decodeUnknownSync(SilanMemoryAccessLogEntry);
const decodeAccessLogItem = Schema.decodeUnknownSync(SilanMemoryAccessLogItem);

const DEFAULT_ACCESS_LOG_LIMIT = 100;
const MAX_ACCESS_LOG_LIMIT = 500;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const MEMORY_ACCESS_LOG_RETENTION_DAYS = 90;
export const MEMORY_ACCESS_LOG_MAX_ROWS_PER_OWNER = 50_000;
export const MEMORY_ACCESS_LOG_PRUNE_INTERVAL_MS = MS_PER_DAY;

export interface SilanPruneMemoryAccessLogOptions {
  readonly retentionDays?: number | undefined;
  readonly maxRowsPerOwner?: number | undefined;
  readonly now?: DateTime.Utc | undefined;
}

export interface SilanPruneMemoryAccessLogResult {
  readonly deletedByAge: number;
  readonly deletedByCap: number;
  readonly totalDeleted: number;
  readonly cutoffIso: string;
}

export interface SilanMemoryAccessLogInput {
  readonly actorKind: SilanMemoryAccessActorKind;
  readonly botId?: SilanBotId | null | undefined;
  readonly conversationId?: SilanConversationId | null | undefined;
  readonly runId?: SilanRunId | null | undefined;
  readonly workId?: SilanWorkId | null | undefined;
  readonly threadId?: ThreadId | null | undefined;
  readonly memoryId?: SilanMemoryId | null | undefined;
  readonly memoryRevision?: SilanRevision | null | undefined;
  readonly noteObjectId?: SilanWorkObjectId | null | undefined;
  readonly noteSectionId?: string | null | undefined;
  readonly layer: SilanMemoryAccessLayer;
  readonly accessKind: SilanMemoryAccessKind;
  readonly grantId?: SilanMemoryGrantId | null | undefined;
  readonly crossSpace?: boolean | undefined;
  readonly sourceSpaceId?: SilanSpaceId | null | undefined;
  readonly targetSpaceId?: SilanSpaceId | null | undefined;
  readonly createdAt?: string | undefined;
}

export interface SilanListMemoryAccessLogInput {
  readonly runId?: SilanRunId | undefined;
  readonly conversationId?: SilanConversationId | undefined;
  readonly memoryId?: SilanMemoryId | undefined;
  readonly botId?: SilanBotId | undefined;
  readonly workId?: SilanWorkId | undefined;
  readonly threadId?: ThreadId | undefined;
  readonly excludeL0?: boolean | undefined;
  readonly before?: number | undefined;
  readonly limit?: number | undefined;
}

interface AccessLogRow {
  readonly id: number;
  readonly environmentId: string;
  readonly ownerScope: string;
  readonly actorKind: SilanMemoryAccessActorKind;
  readonly botId: string | null;
  readonly conversationId: string | null;
  readonly runId: string | null;
  readonly workId: string | null;
  readonly threadId: string | null;
  readonly memoryId: string | null;
  readonly memoryRevision: number | null;
  readonly noteObjectId: string | null;
  readonly noteSectionId: string | null;
  readonly layer: SilanMemoryAccessLayer;
  readonly accessKind: SilanMemoryAccessKind;
  readonly grantId: string | null;
  readonly crossSpace: number;
  readonly sourceSpaceId: string | null;
  readonly targetSpaceId: string | null;
  readonly createdAt: string;
}

function dedupeMemoryAccessInputs(
  entries: ReadonlyArray<SilanMemoryAccessLogInput>,
): ReadonlyArray<SilanMemoryAccessLogInput> {
  const deduped = new Map<string, SilanMemoryAccessLogInput>();
  for (const entry of entries) {
    if (entry.memoryId == null && entry.noteObjectId == null) continue;
    if (entry.actorKind === "bot" && entry.botId == null) continue;
    const key = [
      entry.actorKind,
      entry.botId ?? "",
      entry.runId ?? "",
      entry.workId ?? "",
      entry.threadId ?? "",
      entry.memoryId ?? "",
      entry.noteObjectId ?? "",
      entry.noteSectionId ?? "",
      entry.layer,
      entry.accessKind,
      entry.grantId ?? "",
    ].join("\0");
    const existing = deduped.get(key);
    if (!existing) {
      deduped.set(key, entry);
      continue;
    }
    deduped.set(key, {
      ...existing,
      memoryRevision: entry.memoryRevision ?? existing.memoryRevision,
      crossSpace: existing.crossSpace === true || entry.crossSpace === true,
      sourceSpaceId: entry.sourceSpaceId ?? existing.sourceSpaceId,
      targetSpaceId: entry.targetSpaceId ?? existing.targetSpaceId,
      conversationId: entry.conversationId ?? existing.conversationId,
      createdAt: entry.createdAt ?? existing.createdAt,
    });
  }
  return [...deduped.values()];
}

function entryFromAccessRow(row: AccessLogRow): SilanMemoryAccessLogEntry {
  return decodeAccessLogEntry({
    id: row.id,
    environmentId: EnvironmentId.make(row.environmentId),
    ownerScope: SilanScopeId.make(row.ownerScope),
    actorKind: row.actorKind,
    botId: row.botId === null ? null : SilanBotId.make(row.botId),
    conversationId:
      row.conversationId === null ? null : SilanConversationId.make(row.conversationId),
    runId: row.runId === null ? null : SilanRunId.make(row.runId),
    workId: row.workId === null ? null : SilanWorkId.make(row.workId),
    threadId: row.threadId === null ? null : ThreadId.make(row.threadId),
    memoryId: row.memoryId === null ? null : SilanMemoryId.make(row.memoryId),
    memoryRevision: row.memoryRevision === null ? null : SilanRevision.make(row.memoryRevision),
    noteObjectId: row.noteObjectId === null ? null : SilanWorkObjectId.make(row.noteObjectId),
    noteSectionId: row.noteSectionId,
    layer: row.layer,
    accessKind: row.accessKind,
    grantId: row.grantId === null ? null : SilanMemoryGrantId.make(row.grantId),
    crossSpace: row.crossSpace === 1,
    sourceSpaceId: row.sourceSpaceId === null ? null : SilanSpaceId.make(row.sourceSpaceId),
    targetSpaceId: row.targetSpaceId === null ? null : SilanSpaceId.make(row.targetSpaceId),
    createdAt: IsoDateTime.make(row.createdAt),
  });
}

export function makeMemoryStoreAudit(
  { sql }: SilanMemoryStoreDeps,
  shared: SilanMemoryStoreShared,
) {
  const { scoped } = shared;

  const recordAccesses = Effect.fn("SilanMemoryStore.recordAccesses")(function* (
    owner: SilanMemoryOwner,
    entries: ReadonlyArray<SilanMemoryAccessLogInput>,
  ) {
    const unique = dedupeMemoryAccessInputs(entries);
    if (unique.length === 0) return 0;
    const defaultNow = DateTime.formatIso(yield* DateTime.now);
    for (const entry of unique) {
      yield* sql`
        INSERT INTO silan_memory_access_log (
          environment_id, owner_scope, actor_kind, bot_id, conversation_id, run_id,
          work_id, thread_id, memory_id, memory_revision, note_object_id, note_section_id,
          layer, access_kind, grant_id, cross_space, source_space_id, target_space_id, created_at
        ) VALUES (
          ${owner.environmentId}, ${owner.ownerScope}, ${entry.actorKind}, ${entry.botId ?? null},
          ${entry.conversationId ?? null}, ${entry.runId ?? null},
          ${entry.workId ?? null}, ${entry.threadId ?? null},
          ${entry.memoryId ?? null}, ${entry.memoryRevision ?? null},
          ${entry.noteObjectId ?? null}, ${entry.noteSectionId ?? null},
          ${entry.layer}, ${entry.accessKind}, ${entry.grantId ?? null},
          ${entry.crossSpace === true ? 1 : 0},
          ${entry.sourceSpaceId ?? null}, ${entry.targetSpaceId ?? null},
          ${entry.createdAt ?? defaultNow}
        )
      `.pipe(Effect.orDie);
    }
    return unique.length;
  });

  const listAccessLog = Effect.fn("SilanMemoryStore.listAccessLog")(function* (
    owner: SilanMemoryOwner,
    filter: SilanListMemoryAccessLogInput = {},
  ) {
    const limit = Math.min(
      Math.max(1, filter.limit ?? DEFAULT_ACCESS_LOG_LIMIT),
      MAX_ACCESS_LOG_LIMIT,
    );
    const rows = yield* sql<AccessLogRow>`
      SELECT
        id,
        environment_id AS environmentId,
        owner_scope AS ownerScope,
        actor_kind AS actorKind,
        bot_id AS botId,
        conversation_id AS conversationId,
        run_id AS runId,
        work_id AS workId,
        thread_id AS threadId,
        memory_id AS memoryId,
        memory_revision AS memoryRevision,
        note_object_id AS noteObjectId,
        note_section_id AS noteSectionId,
        layer,
        access_kind AS accessKind,
        grant_id AS grantId,
        cross_space AS crossSpace,
        source_space_id AS sourceSpaceId,
        target_space_id AS targetSpaceId,
        created_at AS createdAt
      FROM silan_memory_access_log
      WHERE ${scoped(owner)}
        ${filter.runId === undefined ? sql`` : sql`AND run_id = ${filter.runId}`}
        ${filter.conversationId === undefined ? sql`` : sql`AND conversation_id = ${filter.conversationId}`}
        ${filter.memoryId === undefined ? sql`` : sql`AND memory_id = ${filter.memoryId}`}
        ${filter.botId === undefined ? sql`` : sql`AND bot_id = ${filter.botId}`}
        ${filter.workId === undefined ? sql`` : sql`AND work_id = ${filter.workId}`}
        ${filter.threadId === undefined ? sql`` : sql`AND thread_id = ${filter.threadId}`}
        ${filter.excludeL0 === true ? sql`AND layer <> 'L0'` : sql``}
        ${filter.before === undefined ? sql`` : sql`AND id < ${filter.before}`}
      ORDER BY id DESC
      LIMIT ${limit}
    `.pipe(Effect.orDie);
    return rows.map(entryFromAccessRow);
  });

  const listAccessLogDetailed = Effect.fn("SilanMemoryStore.listAccessLogDetailed")(function* (
    owner: SilanMemoryOwner,
    filter: SilanListMemoryAccessLogInput = {},
  ) {
    const limit = Math.min(Math.max(1, filter.limit ?? 30), 100);
    const rows = yield* sql<
      AccessLogRow & {
        readonly conversationTitle: string | null;
        readonly sourceSpaceTitle: string | null;
        readonly targetSpaceTitle: string | null;
        readonly botName: string | null;
        readonly memorySummary: string | null;
        readonly memoryScopeKind: string | null;
      }
    >`
      SELECT
        l.id,
        l.environment_id AS environmentId,
        l.owner_scope AS ownerScope,
        l.actor_kind AS actorKind,
        l.bot_id AS botId,
        l.conversation_id AS conversationId,
        l.run_id AS runId,
        l.work_id AS workId,
        l.thread_id AS threadId,
        l.memory_id AS memoryId,
        l.memory_revision AS memoryRevision,
        l.note_object_id AS noteObjectId,
        l.note_section_id AS noteSectionId,
        l.layer,
        l.access_kind AS accessKind,
        l.grant_id AS grantId,
        l.cross_space AS crossSpace,
        l.source_space_id AS sourceSpaceId,
        l.target_space_id AS targetSpaceId,
        l.created_at AS createdAt,
        c.title AS conversationTitle,
        sp_src.title AS sourceSpaceTitle,
        sp_tgt.title AS targetSpaceTitle,
        json_extract(b.bot_json, '$.name') AS botName,
        e.summary AS memorySummary,
        e.scope_kind AS memoryScopeKind
      FROM silan_memory_access_log l
      LEFT JOIN silan_conversations c
        ON c.environment_id = l.environment_id
       AND c.owner_scope = l.owner_scope
       AND c.conversation_id = l.conversation_id
      LEFT JOIN silan_spaces sp_src
        ON sp_src.environment_id = l.environment_id
       AND sp_src.owner_scope = l.owner_scope
       AND sp_src.space_id = l.source_space_id
      LEFT JOIN silan_spaces sp_tgt
        ON sp_tgt.environment_id = l.environment_id
       AND sp_tgt.owner_scope = l.owner_scope
       AND sp_tgt.space_id = l.target_space_id
      LEFT JOIN silan_bots b
        ON b.environment_id = l.environment_id
       AND b.owner_scope = l.owner_scope
       AND b.bot_id = l.bot_id
      LEFT JOIN silan_memory_entries e
        ON e.environment_id = l.environment_id
       AND e.owner_scope = l.owner_scope
       AND e.memory_id = l.memory_id
      WHERE l.environment_id = ${owner.environmentId} AND l.owner_scope = ${owner.ownerScope}
        ${filter.runId === undefined ? sql`` : sql`AND l.run_id = ${filter.runId}`}
        ${filter.conversationId === undefined ? sql`` : sql`AND l.conversation_id = ${filter.conversationId}`}
        ${filter.memoryId === undefined ? sql`` : sql`AND l.memory_id = ${filter.memoryId}`}
        ${filter.botId === undefined ? sql`` : sql`AND l.bot_id = ${filter.botId}`}
        ${filter.workId === undefined ? sql`` : sql`AND l.work_id = ${filter.workId}`}
        ${filter.threadId === undefined ? sql`` : sql`AND l.thread_id = ${filter.threadId}`}
        ${filter.excludeL0 === true ? sql`AND l.layer <> 'L0'` : sql``}
        ${filter.before === undefined ? sql`` : sql`AND l.id < ${filter.before}`}
      ORDER BY l.id DESC
      LIMIT ${limit + 1}
    `.pipe(Effect.orDie);
    const page = rows.slice(0, limit);
    return {
      entries: page.map((row) =>
        decodeAccessLogItem({
          ...entryFromAccessRow(row),
          conversationTitle: row.conversationTitle,
          sourceSpaceTitle: row.sourceSpaceTitle,
          targetSpaceTitle: row.targetSpaceTitle,
          botName: row.botName,
          memorySummary: row.memorySummary,
          memoryScopeKind: row.memoryScopeKind,
        }),
      ),
      nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
    };
  });

  const pruneAccessLog = Effect.fn("SilanMemoryStore.pruneAccessLog")(function* (
    options: SilanPruneMemoryAccessLogOptions = {},
  ): Effect.fn.Return<SilanPruneMemoryAccessLogResult> {
    const retentionDays = Math.max(
      1,
      Math.floor(options.retentionDays ?? MEMORY_ACCESS_LOG_RETENTION_DAYS),
    );
    const maxRowsPerOwner = Math.max(
      0,
      Math.floor(options.maxRowsPerOwner ?? MEMORY_ACCESS_LOG_MAX_ROWS_PER_OWNER),
    );
    const now = options.now ?? (yield* DateTime.now);
    const cutoffIso = DateTime.formatIso(
      DateTime.makeUnsafe(DateTime.toEpochMillis(now) - retentionDays * MS_PER_DAY),
    );

    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            DELETE FROM silan_memory_access_log
            WHERE created_at < ${cutoffIso}
          `;
          const [ageDeletedRow] = yield* sql<{ readonly count: number }>`
            SELECT changes() AS count
          `;
          const deletedByAge = ageDeletedRow?.count ?? 0;

          const overflowingOwners = yield* sql<{
            readonly environmentId: string;
            readonly ownerScope: string;
          }>`
            SELECT environment_id AS environmentId, owner_scope AS ownerScope
            FROM silan_memory_access_log
            GROUP BY environment_id, owner_scope
            HAVING COUNT(*) > ${maxRowsPerOwner}
          `;

          let deletedByCap = 0;
          for (const owner of overflowingOwners) {
            if (maxRowsPerOwner === 0) {
              yield* sql`
                DELETE FROM silan_memory_access_log
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
              `;
            } else {
              yield* sql`
                DELETE FROM silan_memory_access_log
                WHERE id IN (
                  SELECT id FROM silan_memory_access_log
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                  ORDER BY created_at DESC, id DESC
                  LIMIT -1 OFFSET ${maxRowsPerOwner}
                )
              `;
            }
            const [capDeletedRow] = yield* sql<{ readonly count: number }>`
              SELECT changes() AS count
            `;
            deletedByCap += capDeletedRow?.count ?? 0;
          }

          return {
            deletedByAge,
            deletedByCap,
            totalDeleted: deletedByAge + deletedByCap,
            cutoffIso,
          };
        }),
      )
      .pipe(Effect.orDie);
  });

  return {
    recordAccesses,
    listAccessLog,
    listAccessLogDetailed,
    pruneAccessLog,
  };
}
