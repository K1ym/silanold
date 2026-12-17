import { IsoDateTime } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanConversationId,
  SilanMemoryId,
  SilanMessageId,
  SilanNoteBlockId,
  SilanRevision,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type {
  SilanMemoryEntryKind,
  SilanMemoryScope,
  SilanMemoryScopeKind,
  SilanMemorySensitivity,
} from "@t3tools/contracts/silan/memory";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import type { SilanSpaceStatus } from "@t3tools/contracts/silan/spaces";
import type {
  SilanSearchWorkspaceInput,
  SilanSearchWorkspaceResult,
  SilanWorkspaceSearchMemoryHit,
  SilanWorkspaceSearchMessageHit,
  SilanWorkspaceSearchNoteHit,
  SilanWorkspaceSearchSpaceHit,
} from "@t3tools/contracts/silan/workspaceSearch";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { silanFtsTerms } from "../../foundation/SilanFtsTerms.ts";
import type * as SilanStore from "../../foundation/SilanStore.ts";
import { memoryFactIdentity } from "../../memory/SilanMemoryGuard.ts";
import { buildNoteSnippet } from "../../workspace/noteSearchText.ts";
import type { SilanServiceContext } from "./shared.ts";

const DEFAULT_LIMIT_PER_KIND = 10;
const MAX_LIMIT_PER_KIND = 50;

const quoteFtsExact = (query: string) => `"${query.replaceAll('"', '""')}"`;

// Cmd+K user queries require all segmented terms (AND) so CJK phrases never false-match on a single shared character or digit.
function buildStrictFtsAndQuery(query: string): string | undefined {
  const tokens = [...new Set(silanFtsTerms(query))].slice(0, 32);
  return tokens.length === 0 ? undefined : tokens.map(quoteFtsExact).join(" AND ");
}

function buildScope(row: {
  readonly scopeKind: SilanMemoryScopeKind;
  readonly spaceId: string | null;
  readonly conversationId: string | null;
  readonly botId: string | null;
}): SilanMemoryScope {
  switch (row.scopeKind) {
    case "global":
      return { kind: "global" };
    case "space":
      return { kind: "space", spaceId: SilanSpaceId.make(row.spaceId!) };
    case "conversation":
      return {
        kind: "conversation",
        conversationId: SilanConversationId.make(row.conversationId!),
        ...(row.spaceId !== null ? { spaceId: SilanSpaceId.make(row.spaceId) } : {}),
      };
    case "bot":
      return { kind: "bot", botId: SilanBotId.make(row.botId!) };
    case "botInSpace":
      return {
        kind: "botInSpace",
        botId: SilanBotId.make(row.botId!),
        spaceId: SilanSpaceId.make(row.spaceId!),
      };
  }
}

function normalizedMemoryFoldKey(body: string, summary: string): string {
  const canonical = memoryFactIdentity(body).content;
  if (canonical.length > 0) return canonical;
  return summary.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

export function makeWorkspaceSearch(ctx: SilanServiceContext, sql: SqlClient.SqlClient) {
  const { authorizeClient } = ctx.actions;

  const searchWorkspace = Effect.fn("SilanService.searchWorkspace")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanSearchWorkspaceInput,
  ): Effect.fn.Return<SilanSearchWorkspaceResult, SilanAccessDeniedError> {
    const owner = yield* authorizeClient(caller);
    const trimmedQuery = input.query.trim();
    const limit = Math.min(
      Math.max(1, input.limitPerKind ?? DEFAULT_LIMIT_PER_KIND),
      MAX_LIMIT_PER_KIND,
    );
    if (trimmedQuery.length === 0) {
      return { query: trimmedQuery, notes: [], messages: [], memories: [], spaces: [] };
    }
    const now = DateTime.formatIso(yield* DateTime.now);
    const strictFtsMatch = buildStrictFtsAndQuery(trimmedQuery);
    const spaceFilterNotes =
      input.spaceId === undefined
        ? sql``
        : input.spaceId === null
          ? sql`AND o.space_id IS NULL`
          : sql`AND o.space_id = ${input.spaceId}`;
    const spaceFilterConvs =
      input.spaceId === undefined
        ? sql``
        : input.spaceId === null
          ? sql`AND c.space_id IS NULL`
          : sql`AND c.space_id = ${input.spaceId}`;
    const spaceFilterMemories =
      input.spaceId === undefined
        ? sql``
        : input.spaceId === null
          ? sql`AND e.space_id IS NULL`
          : sql`AND (e.space_id = ${input.spaceId} OR e.scope_kind = 'global')`;

    // (a) Notes: title + FTS5 block bodies + CJK/substring fallback on silan_note_block_search
    const noteTitleRows = yield* sql<{
      readonly objectId: SilanWorkObjectId;
      readonly title: string;
      readonly spaceId: SilanSpaceId | null;
      readonly revision: SilanRevision;
      readonly updatedAt: string;
    }>`
      SELECT
        p.object_id AS objectId,
        COALESCE(json_extract(p.page_json, '$.title'), '') AS title,
        o.space_id AS spaceId,
        o.revision AS revision,
        o.updated_at AS updatedAt
      FROM silan_note_pages p
      JOIN silan_work_objects o USING (environment_id, owner_scope, object_id)
      WHERE p.environment_id = ${owner.environmentId}
        AND p.owner_scope = ${owner.ownerScope}
        AND o.lifecycle = 'active'
        ${spaceFilterNotes}
        AND instr(lower(COALESCE(json_extract(p.page_json, '$.title'), '')), lower(${trimmedQuery})) > 0
      ORDER BY o.updated_at DESC, p.object_id ASC
      LIMIT ${limit * 2}
    `.pipe(Effect.orDie);

    const noteBodyFtsRows = strictFtsMatch
      ? yield* sql<{
          readonly objectId: SilanWorkObjectId;
          readonly title: string;
          readonly spaceId: SilanSpaceId | null;
          readonly revision: SilanRevision;
          readonly blockId: SilanNoteBlockId;
          readonly plainText: string;
          readonly updatedAt: string;
        }>`
          WITH matched AS (
            SELECT
              p.object_id AS objectId,
              COALESCE(json_extract(p.page_json, '$.title'), '') AS title,
              o.space_id AS spaceId,
              o.revision AS revision,
              s.block_id AS blockId,
              s.plain_text AS plainText,
              o.updated_at AS updatedAt,
              s.position AS position,
              bm25(silan_note_block_fts) AS score
            FROM silan_note_block_fts fts
            JOIN silan_note_block_search s ON s.position = fts.rowid
            JOIN silan_note_pages p
              ON p.environment_id = s.environment_id
             AND p.owner_scope = s.owner_scope
             AND p.object_id = s.object_id
            JOIN silan_work_objects o
              ON o.environment_id = p.environment_id
             AND o.owner_scope = p.owner_scope
             AND o.object_id = p.object_id
            WHERE silan_note_block_fts MATCH ${strictFtsMatch}
              AND fts.environment_id = ${owner.environmentId}
              AND fts.owner_scope = ${owner.ownerScope}
              AND o.lifecycle = 'active'
              ${spaceFilterNotes}
          ),
          ranked AS (
            SELECT *, ROW_NUMBER() OVER (PARTITION BY objectId ORDER BY score ASC, position ASC) AS rn
            FROM matched
          )
          SELECT objectId, title, spaceId, revision, blockId, plainText, updatedAt
          FROM ranked
          WHERE rn = 1
          ORDER BY score ASC, updatedAt DESC
          LIMIT ${limit * 2}
        `.pipe(Effect.orDie)
      : [];

    const noteBodyFallbackRows =
      noteBodyFtsRows.length < limit
        ? yield* sql<{
            readonly objectId: SilanWorkObjectId;
            readonly title: string;
            readonly spaceId: SilanSpaceId | null;
            readonly revision: SilanRevision;
            readonly blockId: SilanNoteBlockId;
            readonly plainText: string;
            readonly updatedAt: string;
          }>`
            WITH matched AS (
              SELECT
                p.object_id AS objectId,
                COALESCE(json_extract(p.page_json, '$.title'), '') AS title,
                o.space_id AS spaceId,
                o.revision AS revision,
                s.block_id AS blockId,
                s.plain_text AS plainText,
                o.updated_at AS updatedAt,
                ROW_NUMBER() OVER (PARTITION BY p.object_id ORDER BY s.position ASC) AS rn
              FROM silan_note_block_search s
              JOIN silan_note_pages p
                ON p.environment_id = s.environment_id
               AND p.owner_scope = s.owner_scope
               AND p.object_id = s.object_id
              JOIN silan_work_objects o
                ON o.environment_id = p.environment_id
               AND o.owner_scope = p.owner_scope
               AND o.object_id = p.object_id
              WHERE s.environment_id = ${owner.environmentId}
                AND s.owner_scope = ${owner.ownerScope}
                AND o.lifecycle = 'active'
                ${spaceFilterNotes}
                AND instr(lower(s.plain_text), lower(${trimmedQuery})) > 0
            )
            SELECT objectId, title, spaceId, revision, blockId, plainText, updatedAt
            FROM matched
            WHERE rn = 1
            ORDER BY updatedAt DESC, objectId ASC
            LIMIT ${limit * 2}
          `.pipe(Effect.orDie)
        : [];

    const noteBodyByObjectId = new Map<SilanWorkObjectId, (typeof noteBodyFtsRows)[number]>();
    for (const row of [...noteBodyFtsRows, ...noteBodyFallbackRows]) {
      if (!noteBodyByObjectId.has(row.objectId)) {
        noteBodyByObjectId.set(row.objectId, row);
      }
    }
    const notes: SilanWorkspaceSearchNoteHit[] = [];
    const seenNotes = new Set<SilanWorkObjectId>();
    for (const row of noteTitleRows) {
      if (notes.length >= limit) break;
      seenNotes.add(row.objectId);
      const bodyHit = noteBodyByObjectId.get(row.objectId);
      notes.push({
        objectId: row.objectId,
        title: row.title,
        spaceId: row.spaceId,
        revision: row.revision,
        ...(bodyHit
          ? {
              blockId: bodyHit.blockId,
              snippet: buildNoteSnippet(bodyHit.plainText, trimmedQuery),
            }
          : {}),
        updatedAt: IsoDateTime.make(row.updatedAt),
      });
    }
    for (const row of noteBodyByObjectId.values()) {
      if (notes.length >= limit) break;
      if (seenNotes.has(row.objectId)) continue;
      seenNotes.add(row.objectId);
      notes.push({
        objectId: row.objectId,
        title: row.title,
        spaceId: row.spaceId,
        revision: row.revision,
        blockId: row.blockId,
        snippet: buildNoteSnippet(row.plainText, trimmedQuery),
        updatedAt: IsoDateTime.make(row.updatedAt),
      });
    }

    // (b) Conversation messages: FTS5 trigram match (3+ chars) + CJK/short substring fallback
    const messageFtsRows =
      trimmedQuery.length >= 3
        ? yield* sql<{
            readonly conversationId: SilanConversationId;
            readonly conversationTitle: string | null;
            readonly spaceId: SilanSpaceId | null;
            readonly messageId: SilanMessageId;
            readonly content: string;
            readonly createdAt: string;
          }>`
            SELECT
              m.conversation_id AS conversationId,
              c.title AS conversationTitle,
              c.space_id AS spaceId,
              m.message_id AS messageId,
              m.content AS content,
              m.created_at AS createdAt
            FROM silan_conversation_message_fts fts
            JOIN silan_conversation_messages m ON m.rowid = fts.rowid
            JOIN silan_conversations c
              ON c.environment_id = m.environment_id
             AND c.owner_scope = m.owner_scope
             AND c.conversation_id = m.conversation_id
            WHERE silan_conversation_message_fts MATCH ${quoteFtsExact(trimmedQuery)}
              AND fts.environment_id = ${owner.environmentId}
              AND fts.owner_scope = ${owner.ownerScope}
              AND m.lifecycle = 'active'
              AND c.lifecycle = 'active'
              ${spaceFilterConvs}
            ORDER BY m.created_at DESC, m.rowid DESC
            LIMIT ${limit}
          `.pipe(Effect.orElseSucceed(() => []))
        : [];

    const messageFallbackRows =
      messageFtsRows.length < limit
        ? yield* sql<{
            readonly conversationId: SilanConversationId;
            readonly conversationTitle: string | null;
            readonly spaceId: SilanSpaceId | null;
            readonly messageId: SilanMessageId;
            readonly content: string;
            readonly createdAt: string;
          }>`
            SELECT
              m.conversation_id AS conversationId,
              c.title AS conversationTitle,
              c.space_id AS spaceId,
              m.message_id AS messageId,
              m.content AS content,
              m.created_at AS createdAt
            FROM silan_conversation_messages m
            JOIN silan_conversations c
              ON c.environment_id = m.environment_id
             AND c.owner_scope = m.owner_scope
             AND c.conversation_id = m.conversation_id
            WHERE m.environment_id = ${owner.environmentId}
              AND m.owner_scope = ${owner.ownerScope}
              AND m.lifecycle = 'active'
              AND c.lifecycle = 'active'
              ${spaceFilterConvs}
              AND instr(lower(m.content), lower(${trimmedQuery})) > 0
            ORDER BY m.created_at DESC, m.rowid DESC
            LIMIT ${limit * 2}
          `.pipe(Effect.orDie)
        : [];

    const messages: SilanWorkspaceSearchMessageHit[] = [];
    const seenMessages = new Set<string>();
    for (const row of [...messageFtsRows, ...messageFallbackRows]) {
      if (messages.length >= limit) break;
      const key = `${row.conversationId}\0${row.messageId}`;
      if (seenMessages.has(key)) continue;
      seenMessages.add(key);
      messages.push({
        conversationId: row.conversationId,
        conversationTitle: row.conversationTitle,
        spaceId: row.spaceId,
        messageId: row.messageId,
        snippet: buildNoteSnippet(row.content, trimmedQuery),
        createdAt: IsoDateTime.make(row.createdAt),
      });
    }

    // (c) Active Memories: FTS5 + CJK fallback, strictly active & non-expired, folding normalized duplicates
    interface MemoryHitRow {
      readonly memoryId: string;
      readonly summary: string;
      readonly body: string;
      readonly scopeKind: SilanMemoryScopeKind;
      readonly spaceId: string | null;
      readonly conversationId: string | null;
      readonly botId: string | null;
      readonly kind: SilanMemoryEntryKind;
      readonly sensitivity: SilanMemorySensitivity;
      readonly updatedAt: string;
    }

    const memoryCandidateCap = Math.min(limit * 6, 200);
    const memoryFtsRows = strictFtsMatch
      ? yield* sql<MemoryHitRow>`
          SELECT
            e.memory_id AS memoryId,
            e.summary AS summary,
            e.body AS body,
            e.scope_kind AS scopeKind,
            e.space_id AS spaceId,
            e.conversation_id AS conversationId,
            e.bot_id AS botId,
            e.kind AS kind,
            e.sensitivity AS sensitivity,
            e.updated_at AS updatedAt
          FROM silan_memory_entry_fts fts
          JOIN silan_memory_entries e ON e.position = fts.rowid
          WHERE silan_memory_entry_fts MATCH ${strictFtsMatch}
            AND e.environment_id = ${owner.environmentId}
            AND e.owner_scope = ${owner.ownerScope}
            AND e.status = 'active'
            AND (e.expires_at IS NULL OR e.expires_at > ${now})
            ${spaceFilterMemories}
          ORDER BY bm25(silan_memory_entry_fts, 1.0, 2.0) ASC, e.updated_at DESC, e.position DESC
          LIMIT ${memoryCandidateCap}
        `.pipe(Effect.orDie)
      : [];

    const memoryFallbackRows = yield* sql<MemoryHitRow>`
      SELECT
        e.memory_id AS memoryId,
        e.summary AS summary,
        e.body AS body,
        e.scope_kind AS scopeKind,
        e.space_id AS spaceId,
        e.conversation_id AS conversationId,
        e.bot_id AS botId,
        e.kind AS kind,
        e.sensitivity AS sensitivity,
        e.updated_at AS updatedAt
      FROM silan_memory_entries e
      WHERE e.environment_id = ${owner.environmentId}
        AND e.owner_scope = ${owner.ownerScope}
        AND e.status = 'active'
        AND (e.expires_at IS NULL OR e.expires_at > ${now})
        ${spaceFilterMemories}
        AND (
          instr(lower(e.summary), lower(${trimmedQuery})) > 0
          OR instr(lower(e.body), lower(${trimmedQuery})) > 0
        )
      ORDER BY e.updated_at DESC, e.position DESC
      LIMIT ${memoryCandidateCap}
    `.pipe(Effect.orDie);

    const seenMemoryIds = new Set<string>();
    const foldedByKey = new Map<
      string,
      {
        readonly hit: Omit<SilanWorkspaceSearchMemoryHit, "duplicateCount">;
        count: number;
      }
    >();
    const foldOrder: string[] = [];
    for (const row of [...memoryFtsRows, ...memoryFallbackRows]) {
      if (seenMemoryIds.has(row.memoryId)) continue;
      seenMemoryIds.add(row.memoryId);
      const foldKey = normalizedMemoryFoldKey(row.body, row.summary);
      const existing = foldedByKey.get(foldKey);
      if (existing) {
        existing.count += 1;
      } else {
        foldedByKey.set(foldKey, {
          hit: {
            memoryId: SilanMemoryId.make(row.memoryId),
            summary: row.summary,
            body: row.body,
            scope: buildScope(row),
            kind: row.kind,
            sensitivity: row.sensitivity,
            updatedAt: IsoDateTime.make(row.updatedAt),
          },
          count: 1,
        });
        foldOrder.push(foldKey);
      }
    }
    const memories: SilanWorkspaceSearchMemoryHit[] = foldOrder.slice(0, limit).map((key) => {
      const group = foldedByKey.get(key)!;
      return {
        ...group.hit,
        duplicateCount: group.count,
      };
    });

    // (d) Spaces: name (title) and goal
    const spaceRows = yield* sql<{
      readonly spaceId: SilanSpaceId;
      readonly title: string;
      readonly goal: string;
      readonly status: SilanSpaceStatus;
      readonly updatedAt: string;
    }>`
      SELECT
        space_id AS spaceId,
        title,
        goal,
        status,
        updated_at AS updatedAt
      FROM silan_spaces
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND status IN ('active', 'paused')
        ${input.spaceId === undefined || input.spaceId === null ? sql`` : sql`AND space_id = ${input.spaceId}`}
        AND (
          instr(lower(title), lower(${trimmedQuery})) > 0
          OR instr(lower(goal), lower(${trimmedQuery})) > 0
        )
      ORDER BY updated_at DESC, position DESC
      LIMIT ${limit}
    `.pipe(Effect.orDie);

    const spaces: SilanWorkspaceSearchSpaceHit[] = spaceRows.map((row) => ({
      spaceId: row.spaceId,
      title: row.title,
      goal: row.goal,
      status: row.status,
      updatedAt: IsoDateTime.make(row.updatedAt),
    }));

    return {
      query: trimmedQuery,
      notes,
      messages,
      memories,
      spaces,
    };
  });

  return { searchWorkspace };
}
