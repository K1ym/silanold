import {
  type SilanRevision,
  type SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanFindNotePagesInput,
  type SilanFindNotePagesResult,
  type SilanListNoteBacklinksInput,
  SilanNoteBlockId,
  SilanNoteError,
} from "@t3tools/contracts/silan/notes";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import type { Block } from "@t3tools/notes/core/types";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { silanFtsLiteralQuery, silanFtsTerms } from "../../foundation/SilanFtsTerms.ts";
import type * as SilanStore from "../../foundation/SilanStore.ts";
import {
  extractNoteBlockBacklinkExcerpt,
  extractNoteBlockPageLinks,
  extractWikilinkCandidateTitles,
  resolveWikilinksInBlock,
} from "../noteLinks.ts";
import { buildNoteSnippet, extractNoteBlockPlainText } from "../noteSearchText.ts";
import type * as SilanWorkObjects from "../SilanWorkObjects.ts";

// A query's title and body hits are ranked together and paged in memory, so each side is capped.
const FIND_NOTES_MATCH_CAP = 200;
const decodeFind = Schema.decodeUnknownResult(SilanFindNotePagesInput, {
  onExcessProperty: "error",
});
const decodeJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

type Authorize = Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>;

export interface NoteSchemaAndFtsDeps {
  readonly sql: SqlClient.SqlClient;
  readonly store: SilanStore.SilanStore["Service"];
  readonly objects: SilanWorkObjects.SilanWorkObjects["Service"];
}

export function makeNoteSchemaAndFts(deps: NoteSchemaAndFtsDeps) {
  const { sql, store, objects } = deps;
  const scope = (owner: SilanStore.SilanOwner) =>
    sql`environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}`;
  const target = (owner: SilanStore.SilanOwner, id: SilanWorkObjectId) =>
    sql`${scope(owner)} AND object_id = ${id}`;

  const dropPageSearchIndex = Effect.fn("SilanNotes.dropPageSearchIndex")(function* (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
  ) {
    const existing = yield* sql<{ readonly position: number }>`
      SELECT position FROM silan_note_block_search WHERE ${target(owner, id)}
    `;
    if (existing.length === 0) return;
    yield* sql`
      DELETE FROM silan_note_block_fts
      WHERE rowid IN ${sql.in(existing.map((row) => row.position))}
    `;
    yield* sql`DELETE FROM silan_note_block_search WHERE ${target(owner, id)}`;
  });

  const syncBlocksSearchIndex = Effect.fn("SilanNotes.syncBlocksSearchIndex")(function* (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
    changedBlocks: ReadonlyArray<Block>,
    removedBlockIds: ReadonlyArray<string>,
  ) {
    const touchedIds = [...changedBlocks.map((block) => block.id), ...removedBlockIds];
    if (touchedIds.length === 0) return;
    const existingRows = yield* sql<{
      readonly position: number;
      readonly blockId: string;
      readonly plainText: string;
    }>`
      SELECT position, block_id AS blockId, plain_text AS plainText
      FROM silan_note_block_search
      WHERE ${target(owner, id)} AND block_id IN ${sql.in(touchedIds)}
    `;
    const existingByBlockId = new Map(existingRows.map((row) => [row.blockId, row]));
    const positionsToDeleteFromFts: number[] = [];
    const positionsToDeleteFromSearch: number[] = [];
    const toUpdate: Array<{
      readonly position: number;
      readonly blockId: string;
      readonly plainText: string;
      readonly tokens: string;
    }> = [];
    const toInsert: Array<{
      readonly blockId: string;
      readonly plainText: string;
      readonly tokens: string;
    }> = [];

    for (const removedId of removedBlockIds) {
      const existing = existingByBlockId.get(removedId);
      if (existing) {
        positionsToDeleteFromFts.push(existing.position);
        positionsToDeleteFromSearch.push(existing.position);
      }
    }

    for (const block of changedBlocks) {
      const plainText = extractNoteBlockPlainText(block);
      const tokens = plainText.length > 0 ? silanFtsTerms(plainText).join(" ") : "";
      const existing = existingByBlockId.get(block.id);
      if (tokens.length === 0) {
        if (existing) {
          positionsToDeleteFromFts.push(existing.position);
          positionsToDeleteFromSearch.push(existing.position);
        }
        continue;
      }
      if (existing) {
        if (existing.plainText === plainText) continue;
        positionsToDeleteFromFts.push(existing.position);
        toUpdate.push({ position: existing.position, blockId: block.id, plainText, tokens });
      } else {
        toInsert.push({ blockId: block.id, plainText, tokens });
      }
    }

    if (positionsToDeleteFromFts.length > 0) {
      yield* sql`
        DELETE FROM silan_note_block_fts WHERE rowid IN ${sql.in(positionsToDeleteFromFts)}
      `;
    }
    if (positionsToDeleteFromSearch.length > 0) {
      yield* sql`
        DELETE FROM silan_note_block_search WHERE position IN ${sql.in(positionsToDeleteFromSearch)}
      `;
    }
    for (const entry of toUpdate) {
      yield* sql`
        UPDATE silan_note_block_search
        SET plain_text = ${entry.plainText}
        WHERE position = ${entry.position}
      `;
      yield* sql`
        INSERT INTO silan_note_block_fts (
          rowid, tokens, environment_id, owner_scope, object_id, block_id
        ) VALUES (
          ${entry.position},
          ${entry.tokens},
          ${owner.environmentId},
          ${owner.ownerScope},
          ${id},
          ${entry.blockId}
        )
      `;
    }
    for (const entry of toInsert) {
      const [inserted] = yield* sql<{ readonly position: number }>`
        INSERT INTO silan_note_block_search (
          environment_id, owner_scope, object_id, block_id, plain_text
        ) VALUES (
          ${owner.environmentId},
          ${owner.ownerScope},
          ${id},
          ${entry.blockId},
          ${entry.plainText}
        ) RETURNING position
      `;
      if (!inserted) continue;
      yield* sql`
        INSERT INTO silan_note_block_fts (
          rowid, tokens, environment_id, owner_scope, object_id, block_id
        ) VALUES (
          ${inserted.position},
          ${entry.tokens},
          ${owner.environmentId},
          ${owner.ownerScope},
          ${id},
          ${entry.blockId}
        )
      `;
    }
  });

  const rebuildPageSearchIndex = Effect.fn("SilanNotes.rebuildPageSearchIndex")(function* (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
  ) {
    yield* dropPageSearchIndex(owner, id);
    const rows = yield* sql<{ readonly blockId: string; readonly blockJson: string }>`
      SELECT block_id AS blockId, block_json AS blockJson
      FROM silan_note_blocks
      WHERE ${target(owner, id)} AND block_json IS NOT NULL
      ORDER BY block_id ASC
    `;
    const liveBlocks: Block[] = [];
    for (const row of rows) {
      const parsed = decodeJsonOption(row.blockJson);
      if (Option.isSome(parsed)) {
        liveBlocks.push(parsed.value as Block);
      }
    }
    yield* syncBlocksSearchIndex(owner, id, liveBlocks, []);
  });

  const dropPageLinks = Effect.fn("SilanNotes.dropPageLinks")(function* (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
  ) {
    yield* sql`
      DELETE FROM silan_note_links
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND source_object_id = ${id}
    `;
  });

  const syncBlocksLinks = Effect.fn("SilanNotes.syncBlocksLinks")(function* (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
    changedBlocks: ReadonlyArray<Block>,
    removedBlockIds: ReadonlyArray<string>,
  ) {
    const touchedIds = [...changedBlocks.map((block) => block.id), ...removedBlockIds];
    if (touchedIds.length === 0) return;
    yield* sql`
      DELETE FROM silan_note_links
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND source_object_id = ${id}
        AND source_block_id IN ${sql.in(touchedIds)}
    `;
    const blockTargets: Array<{ readonly block: Block; readonly targets: readonly string[] }> = [];
    const allTargetIds = new Set<string>();
    for (const block of changedBlocks) {
      const targets = extractNoteBlockPageLinks(block, id);
      if (targets.length === 0) continue;
      blockTargets.push({ block, targets });
      for (const targetId of targets) allTargetIds.add(targetId);
    }
    if (blockTargets.length === 0) return;
    const titleRows = yield* sql<{ readonly objectId: string; readonly title: string | null }>`
      SELECT object_id AS objectId, json_extract(page_json, '$.title') AS title
      FROM silan_note_pages
      WHERE ${scope(owner)} AND object_id IN ${sql.in([...allTargetIds])}
    `;
    const titleById = new Map<string, string>();
    for (const row of titleRows) {
      if (typeof row.title === "string" && row.title.trim().length > 0) {
        titleById.set(row.objectId, row.title);
      }
    }
    for (const { block, targets } of blockTargets) {
      const excerpt = extractNoteBlockBacklinkExcerpt(block, (pageId) => titleById.get(pageId));
      for (const targetObjectId of targets) {
        yield* sql`
          INSERT OR REPLACE INTO silan_note_links (
            environment_id, owner_scope, source_object_id, source_block_id, target_object_id, excerpt
          ) VALUES (
            ${owner.environmentId},
            ${owner.ownerScope},
            ${id},
            ${block.id},
            ${targetObjectId},
            ${excerpt}
          )
        `;
      }
    }
  });

  const rebuildPageLinks = Effect.fn("SilanNotes.rebuildPageLinks")(function* (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
  ) {
    yield* dropPageLinks(owner, id);
    const rows = yield* sql<{ readonly blockJson: string }>`
      SELECT block_json AS blockJson
      FROM silan_note_blocks
      WHERE ${target(owner, id)} AND block_json IS NOT NULL
      ORDER BY block_id ASC
    `;
    const liveBlocks: Block[] = [];
    for (const row of rows) {
      const parsed = decodeJsonOption(row.blockJson);
      if (Option.isSome(parsed)) {
        liveBlocks.push(parsed.value as Block);
      }
    }
    yield* syncBlocksLinks(owner, id, liveBlocks, []);
  });

  const refreshIncomingLinkExcerpts = Effect.fn("SilanNotes.refreshIncomingLinkExcerpts")(
    function* (owner: SilanStore.SilanOwner, targetId: SilanWorkObjectId) {
      const incoming = yield* sql<{
        readonly sourceObjectId: SilanWorkObjectId;
        readonly sourceBlockId: string;
        readonly blockJson: string | null;
      }>`
        SELECT
          l.source_object_id AS sourceObjectId,
          l.source_block_id AS sourceBlockId,
          b.block_json AS blockJson
        FROM silan_note_links l
        JOIN silan_note_blocks b
          ON b.environment_id = l.environment_id
         AND b.owner_scope = l.owner_scope
         AND b.object_id = l.source_object_id
         AND b.block_id = l.source_block_id
        WHERE l.environment_id = ${owner.environmentId}
          AND l.owner_scope = ${owner.ownerScope}
          AND l.target_object_id = ${targetId}
          AND b.block_json IS NOT NULL
      `;
      if (incoming.length === 0) return;
      const bySource = new Map<SilanWorkObjectId, Block[]>();
      for (const row of incoming) {
        if (!row.blockJson) continue;
        const parsed = decodeJsonOption(row.blockJson);
        if (Option.isNone(parsed)) continue;
        const list = bySource.get(row.sourceObjectId) ?? [];
        list.push(parsed.value as Block);
        bySource.set(row.sourceObjectId, list);
      }
      for (const [sourceObjectId, blocks] of bySource) {
        yield* syncBlocksLinks(owner, sourceObjectId, blocks, []);
      }
    },
  );

  const resolveAgentWikilinksInBlocks = Effect.fn("SilanNotes.resolveAgentWikilinksInBlocks")(
    function* (
      owner: SilanStore.SilanOwner,
      sourceSpaceId: SilanSpaceId | null,
      blocks: ReadonlyArray<Block>,
    ) {
      const candidateTitles = extractWikilinkCandidateTitles(blocks);
      if (candidateTitles.length === 0) return blocks;
      const spaceFilter =
        sourceSpaceId === null
          ? sql`AND o.space_id IS NULL`
          : sql`AND (o.space_id = ${sourceSpaceId} OR o.space_id IS NULL)`;
      const matches = yield* sql<{
        readonly objectId: SilanWorkObjectId;
        readonly title: string;
        readonly spaceId: SilanSpaceId | null;
        readonly updatedAt: string;
      }>`
        SELECT
          p.object_id AS objectId,
          json_extract(p.page_json, '$.title') AS title,
          o.space_id AS spaceId,
          o.updated_at AS updatedAt
        FROM silan_note_pages p
        JOIN silan_work_objects o USING (environment_id, owner_scope, object_id)
        WHERE p.environment_id = ${owner.environmentId}
          AND p.owner_scope = ${owner.ownerScope}
          AND o.lifecycle = 'active'
          ${spaceFilter}
          AND json_extract(p.page_json, '$.title') IN ${sql.in(candidateTitles)}
        ORDER BY
          CASE WHEN o.space_id IS NOT NULL THEN 0 ELSE 1 END ASC,
          o.updated_at DESC,
          p.object_id ASC
      `;
      if (matches.length === 0) return blocks;
      const titleToPageId = new Map<string, string>();
      for (const row of matches) {
        const key = row.title.trim();
        if (key && !titleToPageId.has(key)) {
          titleToPageId.set(key, row.objectId);
        }
      }
      if (titleToPageId.size === 0) return blocks;
      return blocks.map((block) => resolveWikilinksInBlock(block, titleToPageId));
    },
  );

  const findPages = Effect.fn("SilanNotes.findPages")(function* (
    authorize: Authorize,
    input: SilanFindNotePagesInput,
  ) {
    const owner = yield* authorize;
    const decoded = decodeFind(input);
    if (Result.isFailure(decoded))
      return yield* new SilanNoteError({
        objectId: input.after ?? SilanWorkObjectId.make("notes"),
        reason: "invalidChange",
      });
    const { spaceId, query, after, limit = 16 } = decoded.success;
    const spaceFilter =
      spaceId === undefined
        ? sql``
        : spaceId === null
          ? sql`AND o.space_id IS NULL`
          : sql`AND o.space_id = ${spaceId}`;
    const trimmedQuery = query?.trim() ?? "";

    if (trimmedQuery.length === 0) {
      const rows = yield* sql<{
        readonly objectId: SilanWorkObjectId;
        readonly revision: SilanRevision;
        readonly title: string;
      }>`
        SELECT p.object_id AS objectId, o.revision, json_extract(p.page_json, '$.title') AS title
        FROM silan_note_pages p JOIN silan_work_objects o USING (environment_id, owner_scope, object_id)
        WHERE p.environment_id = ${owner.environmentId} AND p.owner_scope = ${owner.ownerScope}
          AND o.lifecycle = 'active'
          ${spaceFilter}
          AND p.object_id > ${after ?? ""}
        ORDER BY p.object_id LIMIT ${limit + 1}
      `.pipe(Effect.orDie);
      const pages = rows.slice(0, limit);
      return { pages, nextCursor: rows.length > limit ? pages.at(-1)!.objectId : null };
    }

    const titleRows = yield* sql<{
      readonly objectId: SilanWorkObjectId;
      readonly revision: SilanRevision;
      readonly title: string;
    }>`
      SELECT p.object_id AS objectId, o.revision, json_extract(p.page_json, '$.title') AS title
      FROM silan_note_pages p JOIN silan_work_objects o USING (environment_id, owner_scope, object_id)
      WHERE p.environment_id = ${owner.environmentId} AND p.owner_scope = ${owner.ownerScope}
        AND o.lifecycle = 'active'
        ${spaceFilter}
        AND instr(lower(json_extract(p.page_json, '$.title')), lower(${trimmedQuery})) > 0
      ORDER BY p.object_id ASC
      LIMIT ${FIND_NOTES_MATCH_CAP}
    `.pipe(Effect.orDie);

    const literal = silanFtsLiteralQuery(trimmedQuery);
    const bodyRows = literal
      ? yield* sql<{
          readonly objectId: SilanWorkObjectId;
          readonly revision: SilanRevision;
          readonly title: string;
          readonly blockId: SilanNoteBlockId;
          readonly plainText: string;
          readonly score: number;
        }>`
          WITH matched AS (
            SELECT
              p.object_id AS objectId,
              o.revision AS revision,
              json_extract(p.page_json, '$.title') AS title,
              s.block_id AS blockId,
              s.plain_text AS plainText,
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
            WHERE silan_note_block_fts MATCH ${literal.match}
              AND fts.environment_id = ${owner.environmentId}
              AND fts.owner_scope = ${owner.ownerScope}
              AND o.lifecycle = 'active'
              ${spaceFilter}
          ),
          ranked AS (
            SELECT
              objectId,
              revision,
              title,
              blockId,
              plainText,
              score,
              ROW_NUMBER() OVER (
                PARTITION BY objectId
                ORDER BY score ASC, position ASC
              ) AS blockRank
            FROM matched
          )
          SELECT objectId, revision, title, blockId, plainText, score
          FROM ranked
          WHERE blockRank = 1
          ORDER BY score ASC, objectId ASC
          LIMIT ${FIND_NOTES_MATCH_CAP}
        `.pipe(Effect.orDie)
      : [];

    const bodyFallbackRows =
      bodyRows.length < FIND_NOTES_MATCH_CAP
        ? yield* sql<{
            readonly objectId: SilanWorkObjectId;
            readonly revision: SilanRevision;
            readonly title: string;
            readonly blockId: SilanNoteBlockId;
            readonly plainText: string;
          }>`
            WITH matched AS (
              SELECT
                p.object_id AS objectId,
                o.revision AS revision,
                json_extract(p.page_json, '$.title') AS title,
                s.block_id AS blockId,
                s.plain_text AS plainText,
                ROW_NUMBER() OVER (PARTITION BY p.object_id ORDER BY s.position ASC) AS blockRank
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
                ${spaceFilter}
                AND instr(lower(s.plain_text), lower(${trimmedQuery})) > 0
            )
            SELECT objectId, revision, title, blockId, plainText
            FROM matched
            WHERE blockRank = 1
            ORDER BY objectId ASC
            LIMIT ${FIND_NOTES_MATCH_CAP}
          `.pipe(Effect.orDie)
        : [];

    const bodyHitByObjectId = new Map<
      SilanWorkObjectId,
      {
        readonly objectId: SilanWorkObjectId;
        readonly revision: SilanRevision;
        readonly title: string;
        readonly blockId: SilanNoteBlockId;
        readonly plainText: string;
      }
    >(bodyRows.map((row) => [row.objectId, row]));
    for (const row of bodyFallbackRows) {
      if (!bodyHitByObjectId.has(row.objectId)) {
        bodyHitByObjectId.set(row.objectId, row);
      }
    }
    const titleObjectIds = new Set(titleRows.map((row) => row.objectId));
    const combined: Array<SilanFindNotePagesResult["pages"][number]> = [
      ...titleRows.map((row) => {
        const bodyHit = bodyHitByObjectId.get(row.objectId);
        return bodyHit
          ? {
              objectId: row.objectId,
              revision: row.revision,
              title: row.title,
              match: {
                blockId: bodyHit.blockId,
                snippet: buildNoteSnippet(bodyHit.plainText, trimmedQuery),
              },
            }
          : { objectId: row.objectId, revision: row.revision, title: row.title };
      }),
      ...[...bodyHitByObjectId.values()]
        .filter((row) => !titleObjectIds.has(row.objectId))
        .map((row) => ({
          objectId: row.objectId,
          revision: row.revision,
          title: row.title,
          match: {
            blockId: row.blockId,
            snippet: buildNoteSnippet(row.plainText, trimmedQuery),
          },
        })),
    ];

    const startIndex =
      after === undefined ? 0 : combined.findIndex((page) => page.objectId === after) + 1;
    const slice = after !== undefined && startIndex === 0 ? [] : combined.slice(startIndex);
    const pages = slice.slice(0, limit);
    return {
      pages,
      nextCursor: slice.length > limit ? pages.at(-1)!.objectId : null,
    };
  }, store.readSnapshot);

  const listBacklinks = Effect.fn("SilanNotes.listBacklinks")(function* (
    caller: SilanStore.SilanCaller,
    { objectId, limit = 32 }: SilanListNoteBacklinksInput,
  ) {
    const owner = yield* store.resolveOwnerPrincipal(caller);
    const targetObject = yield* objects.read(owner, objectId);
    const targetSpaceId = targetObject.spaceId ?? null;
    const spaceIsolation =
      targetSpaceId === null
        ? sql`AND src_obj.space_id IS NULL`
        : sql`AND (src_obj.space_id = ${targetSpaceId} OR src_obj.space_id IS NULL)`;
    const rows = yield* sql<{
      readonly sourceObjectId: SilanWorkObjectId;
      readonly sourceTitle: string;
      readonly sourceSpaceId: SilanSpaceId | null;
      readonly sourceBlockId: SilanNoteBlockId;
      readonly excerpt: string;
      readonly updatedAt: string;
    }>`
      SELECT
        l.source_object_id AS sourceObjectId,
        COALESCE(json_extract(src_page.page_json, '$.title'), '') AS sourceTitle,
        src_obj.space_id AS sourceSpaceId,
        l.source_block_id AS sourceBlockId,
        l.excerpt AS excerpt,
        src_obj.updated_at AS updatedAt
      FROM silan_note_links l
      JOIN silan_work_objects src_obj
        ON src_obj.environment_id = l.environment_id
       AND src_obj.owner_scope = l.owner_scope
       AND src_obj.object_id = l.source_object_id
      JOIN silan_note_pages src_page
        ON src_page.environment_id = l.environment_id
       AND src_page.owner_scope = l.owner_scope
       AND src_page.object_id = l.source_object_id
      WHERE l.environment_id = ${owner.environmentId}
        AND l.owner_scope = ${owner.ownerScope}
        AND l.target_object_id = ${objectId}
        AND l.source_object_id <> ${objectId}
        AND src_obj.lifecycle = 'active'
        ${spaceIsolation}
      ORDER BY
        CASE WHEN src_obj.space_id IS NOT NULL THEN 0 ELSE 1 END ASC,
        src_obj.updated_at DESC,
        l.source_object_id ASC,
        l.source_block_id ASC
      LIMIT ${limit}
    `.pipe(Effect.orDie);
    return {
      backlinks: rows.map((row) => ({
        sourceObjectId: row.sourceObjectId,
        sourceTitle: row.sourceTitle,
        sourceSpaceId: row.sourceSpaceId,
        sourceBlockId: row.sourceBlockId,
        excerpt: row.excerpt,
        updatedAt: row.updatedAt,
      })),
    };
  }, store.readSnapshot);

  return {
    dropPageSearchIndex,
    syncBlocksSearchIndex,
    rebuildPageSearchIndex,
    dropPageLinks,
    syncBlocksLinks,
    rebuildPageLinks,
    refreshIncomingLinkExcerpts,
    resolveAgentWikilinksInBlocks,
    findPages,
    listBacklinks,
  };
}
