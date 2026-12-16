import { IsoDateTime } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanConversationId,
  SilanMemoryId,
  SilanRevision,
  SilanRunId,
  SilanMessageId,
  SilanSpaceId,
  SilanWorkObjectId,
  type SilanConversationMessage,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH,
  SilanMemoryGrantId,
  SilanRunMemoryUse,
  summarizeSilanMemoryBody,
  type SilanMemoryAccessKind,
  type SilanMemoryAccessLayer,
  type SilanMemoryEntryKind,
  type SilanMemoryEntryOrigin,
  type SilanMemoryScopeKind,
} from "@t3tools/contracts/silan/memory";
import {
  SilanRunProjection,
  type SilanMaterialReference,
  type SilanRunStatus,
} from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  decodeMaterials,
  decodeMaterialReferences,
  storedActivityJson,
  decodeStoredActivity,
  encodeAnchors,
  decodeAnchors,
  type SilanRunScope,
  type SilanMaterial,
  type RunRow,
  type SilanContextTurn,
  type SilanCheckpoint,
  summaryFromRow,
  runQueries,
} from "./shared.ts";

export function makeRunHistory(sql: SqlClient.SqlClient) {
  const { columns, scoped } = runQueries(sql);
  const MAX_RUN_MEMORY_USES = 32;
  const decodeRunMemoryUse = Schema.decodeUnknownSync(SilanRunMemoryUse);

  function memoryUsePriority(use: {
    readonly layer: SilanMemoryAccessLayer;
    readonly accessKind: SilanMemoryAccessKind;
    readonly crossSpace: number;
  }): number {
    if (use.accessKind === "written") return 0;
    if (use.accessKind === "grantedToBot") return 1;
    if (use.layer === "L2" && use.crossSpace === 1) return 2;
    if (use.layer === "L2") return 3;
    if (use.crossSpace === 1) return 4;
    if (use.accessKind === "searched") return 5;
    if (use.layer === "L1") return 6;
    return 7;
  }
  const loadRunMemoryUses = Effect.fn("SilanRunStore.loadRunMemoryUses")(function* (
    scope: Pick<SilanRunScope, "environmentId" | "ownerScope">,
    runIds: ReadonlyArray<SilanRunId>,
  ) {
    const uniqueRunIds = [...new Set(runIds)];
    const result = new Map<SilanRunId, ReadonlyArray<SilanRunMemoryUse>>();
    if (uniqueRunIds.length === 0) return result;
    const rows = yield* sql<{
      readonly runId: string;
      readonly memoryId: string | null;
      readonly memoryRevision: number | null;
      readonly noteObjectId: string | null;
      readonly noteSectionId: string | null;
      readonly layer: SilanMemoryAccessLayer;
      readonly accessKind: SilanMemoryAccessKind;
      readonly botId: string | null;
      readonly grantId: string | null;
      readonly crossSpace: number;
      readonly sourceSpaceId: string | null;
      readonly createdAt: string;
      readonly entryStatus: string | null;
      readonly entrySummary: string | null;
      readonly entryBody: string | null;
      readonly entryEvidenceQuote: string | null;
      readonly entryScopeKind: SilanMemoryScopeKind | null;
      readonly entryOrigin: SilanMemoryEntryOrigin | null;
      readonly entryKind: SilanMemoryEntryKind | null;
      readonly entryConversationId: string | null;
      readonly entryCreatedAt: string | null;
      readonly sourceSpaceTitle: string | null;
    }>`
      SELECT
        l.run_id AS runId,
        l.memory_id AS memoryId,
        l.memory_revision AS memoryRevision,
        l.note_object_id AS noteObjectId,
        l.note_section_id AS noteSectionId,
        l.layer,
        l.access_kind AS accessKind,
        l.bot_id AS botId,
        l.grant_id AS grantId,
        l.cross_space AS crossSpace,
        l.source_space_id AS sourceSpaceId,
        l.created_at AS createdAt,
        e.status AS entryStatus,
        e.summary AS entrySummary,
        e.body AS entryBody,
        e.evidence_quote AS entryEvidenceQuote,
        e.scope_kind AS entryScopeKind,
        e.origin AS entryOrigin,
        e.kind AS entryKind,
        e.conversation_id AS entryConversationId,
        e.created_at AS entryCreatedAt,
        sp.title AS sourceSpaceTitle
      FROM silan_memory_access_log l
      LEFT JOIN silan_memory_entries e
        ON e.environment_id = l.environment_id
       AND e.owner_scope = l.owner_scope
       AND e.memory_id = l.memory_id
      LEFT JOIN silan_spaces sp
        ON sp.environment_id = l.environment_id
       AND sp.owner_scope = l.owner_scope
       AND sp.space_id = l.source_space_id
      WHERE l.environment_id = ${scope.environmentId}
        AND l.owner_scope = ${scope.ownerScope}
        AND l.run_id IN ${sql.in(uniqueRunIds)}
      ORDER BY l.id ASC
    `;

    const grouped = new Map<SilanRunId, Array<(typeof rows)[number]>>();
    for (const row of rows) {
      if (
        row.entryStatus === "candidate" ||
        row.entryStatus === "superseded" ||
        row.entryStatus === "retracted" ||
        row.entryStatus === "invalidated"
      )
        continue;
      const runId = SilanRunId.make(row.runId);
      const list = grouped.get(runId);
      if (list) list.push(row);
      else grouped.set(runId, [row]);
    }

    for (const [runId, runRows] of grouped) {
      const sorted = runRows.toSorted((a, b) => memoryUsePriority(a) - memoryUsePriority(b));
      const uses: SilanRunMemoryUse[] = [];
      const seen = new Set<string>();
      for (const row of sorted) {
        if (uses.length >= MAX_RUN_MEMORY_USES) break;
        const key = `${row.memoryId ?? ""}\0${row.noteObjectId ?? ""}\0${row.noteSectionId ?? ""}\0${row.layer}\0${row.accessKind}\0${row.grantId ?? ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const highSignal =
          row.layer === "L2" ||
          row.accessKind === "written" ||
          row.accessKind === "grantedToBot" ||
          row.crossSpace === 1;
        const rawQuote = highSignal ? (row.entryEvidenceQuote ?? row.entryBody) : null;
        const quote =
          rawQuote !== null && rawQuote.trim().length > 0
            ? summarizeSilanMemoryBody(rawQuote, SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH)
            : undefined;
        const summary =
          row.entrySummary !== null && row.entrySummary.trim().length > 0
            ? summarizeSilanMemoryBody(row.entrySummary)
            : undefined;
        const sourceSpaceTitle =
          row.sourceSpaceTitle !== null && row.sourceSpaceTitle.trim().length > 0
            ? summarizeSilanMemoryBody(row.sourceSpaceTitle)
            : undefined;
        uses.push(
          decodeRunMemoryUse({
            ...(row.memoryId !== null ? { memoryId: SilanMemoryId.make(row.memoryId) } : {}),
            ...(row.memoryRevision !== null
              ? { memoryRevision: SilanRevision.make(row.memoryRevision) }
              : {}),
            ...(row.noteObjectId !== null
              ? { noteObjectId: SilanWorkObjectId.make(row.noteObjectId) }
              : {}),
            ...(row.noteSectionId !== null ? { noteSectionId: row.noteSectionId } : {}),
            layer: row.layer,
            accessKind: row.accessKind,
            ...(summary !== undefined ? { summary } : {}),
            ...(quote !== undefined ? { quote } : {}),
            ...(row.entryScopeKind !== null ? { scopeKind: row.entryScopeKind } : {}),
            ...(row.entryOrigin !== null ? { origin: row.entryOrigin } : {}),
            ...(row.entryKind !== null ? { kind: row.entryKind } : {}),
            ...(row.crossSpace === 1 ? { crossSpace: true as const } : {}),
            ...(row.sourceSpaceId !== null
              ? { sourceSpaceId: SilanSpaceId.make(row.sourceSpaceId) }
              : {}),
            ...(sourceSpaceTitle !== undefined ? { sourceSpaceTitle } : {}),
            ...(row.entryConversationId !== null
              ? { sourceConversationId: SilanConversationId.make(row.entryConversationId) }
              : {}),
            ...(row.botId !== null ? { botId: SilanBotId.make(row.botId) } : {}),
            ...(row.grantId !== null ? { grantId: SilanMemoryGrantId.make(row.grantId) } : {}),
            createdAt: IsoDateTime.make(row.entryCreatedAt ?? row.createdAt),
          }),
        );
      }
      if (uses.length > 0) result.set(runId, uses);
    }
    return result;
  });

  const page = Effect.fn("SilanRunStore.page")(function* (
    scope: SilanRunScope,
    messages: ReadonlyArray<SilanConversationMessage>,
    includeMaterialReferences: boolean,
  ) {
    const first = messages.at(-1);
    const last = messages[0];
    if (!first || !last) return [];
    const references = includeMaterialReferences
      ? sql`(
      SELECT json_group_array(json_object(
        'materialId', json_extract(value, '$.materialId'),
        'name', json_extract(value, '$.name'),
        'revision', json_extract(value, '$.revision')
      )) FROM json_each(CASE WHEN json_valid(r.materials_json) THEN r.materials_json ELSE '[]' END)
      WHERE type = 'object'
    )`
      : sql`NULL`;
    const rows = yield* sql<
      RunRow & {
        readonly materialReferencesJson: string | null;
        readonly anchorOrdinal: number | null;
      }
    >`
      SELECT ${columns}, ${references} AS materialReferencesJson, NULL AS anchorOrdinal
      FROM silan_runs r
      WHERE r.environment_id = ${scope.environmentId} AND r.owner_scope = ${scope.ownerScope}
      AND r.conversation_id = ${scope.conversationId}
      AND r.input_message_id IN ${sql.in(messages.map(({ id }) => id))}
      UNION ALL
      SELECT * FROM (
        SELECT ${columns}, NULL AS materialReferencesJson, m.context_ordinal AS anchorOrdinal
        FROM silan_runs r
        JOIN silan_conversation_messages m ON m.environment_id = r.environment_id
          AND m.conversation_id = r.conversation_id AND m.message_id = r.input_message_id
        WHERE r.environment_id = ${scope.environmentId} AND r.owner_scope = ${scope.ownerScope}
          AND r.conversation_id = ${scope.conversationId} AND r.origin = 'coordinator_continuation'
          AND m.context_ordinal BETWEEN ${first.ordinal + 1} AND ${last.ordinal + 1}
        ORDER BY r.rowid DESC LIMIT 16
      )
    `;
    const memoryUsesByRun = yield* loadRunMemoryUses(
      scope,
      rows.map((row) => row.id),
    );
    return rows.map((row): SilanRunProjection => {
      const materials =
        row.materialReferencesJson === null
          ? undefined
          : decodeMaterialReferences(row.materialReferencesJson);
      const memoryUses = memoryUsesByRun.get(row.id);
      return {
        ...summaryFromRow(row),
        ...(memoryUses !== undefined && memoryUses.length > 0 ? { memoryUses } : {}),
        ...(materials?._tag === "Some" && materials.value.length > 0
          ? { materials: materials.value }
          : {}),
        sequence: row.sequence,
        text: row.text,
        ...(row.anchorOrdinal === null ? {} : { contextOrdinal: row.anchorOrdinal }),
      };
    });
  });

  const materials = Effect.fn("SilanRunStore.materials")(function* (
    id: SilanRunId,
    includeSteering = false,
  ) {
    const rows = yield* sql<{ readonly materialJson: string }>`
      SELECT materials_json AS materialJson FROM silan_runs WHERE run_id = ${id}
      ${includeSteering ? sql`OR (steering_run_id = ${id} AND status = 'completed')` : sql``}
    `;
    const snapshots: SilanMaterial[] = [];
    for (const row of rows) snapshots.push(...(yield* decodeMaterials(row.materialJson)));
    return snapshots;
  });

  // Whether findConversations granted `materialId` to this exact run.
  const materialFound = Effect.fn("SilanRunStore.materialFound")(function* (
    scope: Pick<SilanRunScope, "environmentId" | "ownerScope">,
    id: SilanRunId,
    materialId: string,
  ) {
    const [row] = yield* sql`
      SELECT 1 AS found FROM silan_runs r, json_each(r.activity_json) entry
      WHERE r.environment_id = ${scope.environmentId} AND r.owner_scope = ${scope.ownerScope}
        AND r.run_id = ${id} AND json_extract(entry.value, '$.kind') = 'found'
        AND EXISTS (
          SELECT 1 FROM json_each(json_extract(entry.value, '$.materialIds')) m
          WHERE m.value = ${materialId}
        )
    `;
    return row !== undefined;
  });

  const referenceMaterial = Effect.fn("SilanRunStore.referenceMaterial")(function* (
    scope: SilanRunScope,
    epoch: number,
    reference: SilanMaterialReference,
  ) {
    const [row] = yield* sql<{
      readonly inputMessageId: SilanMessageId;
      readonly materialJson: string;
    }>`
      SELECT r.input_message_id AS inputMessageId, r.materials_json AS materialJson
      FROM silan_runs r
      WHERE r.run_id = ${reference.runId} AND r.environment_id = ${scope.environmentId}
        AND r.owner_scope = ${scope.ownerScope} AND r.conversation_id = ${scope.conversationId}
        AND r.scope_context_epoch = ${epoch}
    `;
    if (!row) return undefined;
    const materials = yield* decodeMaterials(row.materialJson);
    const material = materials.find(
      ({ materialId, revision }) =>
        materialId === reference.materialId && revision === reference.revision,
    );
    return material ? { inputMessageId: row.inputMessageId, material } : undefined;
  });

  const forkBoundary = Effect.fn("SilanRunStore.forkBoundary")(function* (
    scope: SilanRunScope,
    messageId: SilanMessageId,
  ) {
    const [row] = yield* sql<{ readonly ordinal: number; readonly runId: SilanRunId }>`
      SELECT max(m.ordinal) AS ordinal, r.run_id AS runId FROM silan_runs AS r
      JOIN silan_conversation_messages AS m ON m.environment_id = r.environment_id
        AND m.conversation_id = r.conversation_id AND m.lifecycle = 'active'
      LEFT JOIN silan_runs AS s ON s.input_message_id = m.message_id AND s.steering_run_id = r.run_id
      WHERE r.environment_id = ${scope.environmentId} AND r.owner_scope = ${scope.ownerScope}
        AND r.conversation_id = ${scope.conversationId} AND r.input_message_id = ${messageId} AND r.text != ''
        AND (m.message_id = ${messageId} OR s.status = 'completed')
      GROUP BY r.run_id
      HAVING count(*) > 0
    `;
    return row;
  });

  const copyForkDialogue = Effect.fn("SilanRunStore.copyForkDialogue")(function* (
    scope: SilanRunScope,
    conversationId: SilanConversationId,
    ordinal: number,
    includeReply: boolean,
  ) {
    yield* sql`
      WITH source AS (
        SELECT message_id, ordinal, row_number() OVER (ORDER BY ordinal) AS fork_ordinal
        FROM silan_conversation_messages WHERE ${scoped(scope)} AND lifecycle = 'active'
          AND ordinal <= ${ordinal}
      ), replies AS (
        SELECT r.*, COALESCE((SELECT s.input_message_id FROM silan_runs AS s
          WHERE s.steering_run_id = r.run_id AND s.status = 'completed' ORDER BY s.rowid DESC LIMIT 1),
          r.input_message_id) AS after_message_id
        FROM silan_runs AS r JOIN source ON source.message_id = r.input_message_id
        WHERE r.environment_id = ${scope.environmentId} AND r.owner_scope = ${scope.ownerScope}
        AND r.conversation_id = ${scope.conversationId} AND r.steering_run_id IS NULL AND r.text != ''
      )
      INSERT INTO silan_runs (run_id, environment_id, owner_scope, conversation_id, input_message_id,
        session_id, scope_context_epoch, materials_json, material_names_json, status,
        text, sequence, created_at, truncated, context_text_offset, actor_bot_id, actor_bot_name)
      SELECT lower(hex(randomblob(16))), r.environment_id, r.owner_scope, ${conversationId},
        m.message_id, r.session_id, r.scope_context_epoch, '[]', '[]',
        CASE WHEN r.status = 'completed' THEN 'completed' ELSE 'interrupted' END,
        r.text, 0, r.created_at, r.truncated, r.context_text_offset, r.actor_bot_id, r.actor_bot_name
      FROM replies AS r JOIN source ON source.message_id = r.after_message_id
      JOIN silan_conversation_messages AS m ON m.environment_id = r.environment_id
        AND m.conversation_id = ${conversationId} AND m.ordinal = source.fork_ordinal
      WHERE (${includeReply} OR source.ordinal < ${ordinal})
    `;
  });

  const ACTION_SUMMARY_MAX_BYTES = 240;
  const utf8Encoder = new TextEncoder();
  const utf8Decoder = new TextDecoder("utf-8", { ignoreBOM: true });

  function clipUtf8(text: string, maxBytes: number): string {
    const buffer = utf8Encoder.encode(text);
    if (buffer.length <= maxBytes) return text;
    let end = Math.max(0, maxBytes - 3);
    while (end > 0 && ((buffer[end] ?? 0) & 0xc0) === 0x80) end -= 1;
    return `${utf8Decoder.decode(buffer.subarray(0, end)).trimEnd()}…`;
  }

  function summarizeTurnActions(activityJson: string): string | undefined {
    let entries: ReadonlyArray<(typeof storedActivityJson.Type)[number]>;
    try {
      entries = decodeStoredActivity(activityJson);
    } catch {
      return undefined;
    }
    const phrases: string[] = [];
    const seen = new Set<string>();
    const push = (phrase: string) => {
      const trimmed = phrase.trim();
      if (!trimmed || seen.has(trimmed)) return;
      seen.add(trimmed);
      phrases.push(trimmed);
    };
    for (const entry of entries) {
      switch (entry.kind) {
        case "bot":
          if (entry.action === "propose") push(`拟了 Bot 草案「${entry.name}」`);
          break;
        case "providerSetup":
          push("提示先准备编程执行器");
          break;
        case "credentialRequest":
          push(`请求了凭据「${entry.label}」`);
          break;
        case "note":
          if (entry.tool === "createNote") {
            push(entry.title ? `创建了笔记《${entry.title}》` : "创建了笔记");
          } else {
            push("追加了笔记");
          }
          break;
        case "title":
          push(`将话题标题设为「${entry.title}」`);
          break;
        case "matter":
          if (entry.status === "candidate") break;
          switch (entry.action) {
            case "create":
              push(`记录了事项「${entry.title}」`);
              break;
            case "confirm":
              push(`确认了事项「${entry.title}」`);
              break;
            case "complete":
              push(`完成了事项「${entry.title}」`);
              break;
            case "pause":
              push(`暂停了事项「${entry.title}」`);
              break;
            case "reopen":
              push(`重开了事项「${entry.title}」`);
              break;
            case "abandon":
              push(`放弃了事项「${entry.title}」`);
              break;
            case "revise":
              push(`更新了事项「${entry.title}」`);
              break;
          }
          break;
        case "subtask":
          if (entry.status === "completed") {
            push(entry.target ? `完成了子任务「${entry.target}」` : "完成了子任务");
          } else {
            push(entry.target ? `子任务失败「${entry.target}」` : "子任务失败");
          }
          break;
        case "tool":
          if (entry.error !== undefined || entry.mutating !== true) break;
          switch (entry.tool) {
            case "proposeWork":
              push(entry.target ? `发起了任务提案「${entry.target}」` : "发起了任务提案");
              break;
            case "startWork":
              push(entry.target ? `启动了任务「${entry.target}」` : "启动了任务");
              break;
            case "cancelWork":
              push(entry.target ? `取消了任务「${entry.target}」` : "取消了任务");
              break;
            case "verifyWork":
              push(entry.target ? `核查了任务「${entry.target}」` : "核查了任务");
              break;
            case "recordJudgement":
              push(entry.target ? `记录了任务评审结论「${entry.target}」` : "记录了任务评审结论");
              break;
            case "proposeMcpWrite":
              push(entry.target ? `提议了外部写入操作（${entry.target}）` : "提议了外部写入操作");
              break;
            default:
              push(
                entry.target
                  ? `执行了外部工具 ${entry.tool}（${entry.target}）`
                  : `执行了外部工具 ${entry.tool}`,
              );
              break;
          }
          break;
        case "reasoning":
        case "inspection":
        case "plan":
        case "budget":
        case "recovery":
        case "understanding":
        case "memory":
        case "usage":
        case "found":
        case "model":
        case "credentialContinuation":
          break;
      }
    }
    if (phrases.length === 0) return undefined;
    return clipUtf8(phrases.join("；"), ACTION_SUMMARY_MAX_BYTES);
  }

  const contextOutputs = Effect.fn("SilanRunStore.contextOutputs")(function* (
    scope: SilanRunScope,
    messageIds: ReadonlyArray<SilanMessageId>,
    forSummary = false,
    minEpoch?: number,
  ) {
    const output =
      forSummary || (minEpoch !== undefined && minEpoch > 0)
        ? sql`CAST(substr(CAST(text AS BLOB), context_text_offset + 1) AS TEXT)`
        : sql`text`;
    if (messageIds.length === 0)
      return new Map<
        SilanMessageId,
        { text: string; interrupted: boolean; truncated: boolean; actionSummary?: string }
      >();
    const rows = yield* sql<{
      readonly messageId: SilanMessageId;
      readonly text: string;
      readonly status: SilanRunStatus;
      readonly truncated: number;
      readonly activityJson: string;
    }>`
      WITH requested AS (
        SELECT COALESCE(steering_run_id, run_id) AS runId
        FROM silan_runs WHERE ${scoped(scope)} AND input_message_id IN ${sql.in(messageIds)}
      ), replies AS (
        SELECT COALESCE((
          SELECT s.input_message_id FROM silan_runs s
          WHERE s.steering_run_id = r.run_id AND s.status = 'completed' ORDER BY s.rowid DESC LIMIT 1
        ), r.input_message_id) AS messageId, ${output} AS text, status, truncated,
        activity_json AS activityJson
        FROM silan_runs r WHERE r.run_id IN (SELECT runId FROM requested)
          ${minEpoch ? sql`AND scope_context_epoch >= ${minEpoch}` : sql``}
          AND status IN ('completed', 'interrupted') AND ${output} != ''
      )
      SELECT * FROM replies WHERE messageId IN ${sql.in(messageIds)}
    `;
    return new Map(
      rows.map(({ messageId, text, status, truncated, activityJson }) => {
        const actionSummary = summarizeTurnActions(activityJson);
        return [
          messageId,
          {
            text,
            interrupted: status === "interrupted",
            truncated: truncated === 1,
            ...(actionSummary === undefined ? {} : { actionSummary }),
          },
        ];
      }),
    );
  });

  const checkpoint = Effect.fn("SilanRunStore.checkpoint")(function* (
    scope: SilanRunScope,
    epoch: number,
  ) {
    const [row] = yield* sql<{ readonly through: number; readonly anchors: string }>`
      SELECT through_ordinal AS "through", anchors_json AS anchors FROM silan_context_checkpoints
      WHERE ${scoped(scope)} AND scope_context_epoch = ${epoch}
    `;
    if (!row) return undefined;
    // Legacy checkpoints could advance over excerpts. Rebuild them from the durable dialogue.
    const decoded = yield* decodeAnchors(row.anchors).pipe(Effect.option);
    return decoded._tag === "Some"
      ? {
          through: row.through,
          anchors: decoded.value.anchors,
        }
      : undefined;
  });

  const clearScopeCheckpoints = Effect.fn("SilanRunStore.clearScopeCheckpoints")(
    (scope: Pick<SilanRunScope, "environmentId" | "ownerScope">) =>
      sql`
        DELETE FROM silan_context_checkpoints
        WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
      `.pipe(Effect.orDie),
  );

  const saveCheckpoint = Effect.fn("SilanRunStore.saveCheckpoint")(function* (
    scope: SilanRunScope,
    epoch: number,
    previous: number,
    sources: ReadonlyArray<SilanContextTurn>,
    existing: ReadonlyArray<SilanContextTurn>,
    next: SilanCheckpoint,
  ) {
    const current = yield* checkpoint(scope, epoch);
    if ((current?.through ?? 0) !== previous || next.through <= previous) return false;
    if (
      existing.length !== sources.length ||
      existing.some(
        (source, index) =>
          source.messageId !== sources[index]?.messageId ||
          source.revision !== sources[index]?.revision ||
          source.input !== sources[index]?.input ||
          source.text !== sources[index]?.text ||
          source.interrupted !== sources[index]?.interrupted ||
          source.truncated !== sources[index]?.truncated,
      )
    )
      return false;
    yield* sql`
      INSERT INTO silan_context_checkpoints (environment_id, owner_scope, conversation_id,
        scope_context_epoch, through_ordinal, anchors_json)
      VALUES (${scope.environmentId}, ${scope.ownerScope}, ${scope.conversationId}, ${epoch}, ${next.through},
        ${encodeAnchors({ version: 2, anchors: next.anchors })})
      ON CONFLICT (environment_id, owner_scope, conversation_id) DO UPDATE SET
        scope_context_epoch = excluded.scope_context_epoch, through_ordinal = excluded.through_ordinal,
        anchors_json = excluded.anchors_json
    `;
    return true;
  });

  return {
    loadRunMemoryUses,
    page,
    materials,
    materialFound,
    referenceMaterial,
    contextOutputs,
    forkBoundary,
    copyForkDialogue,
    checkpoint,
    saveCheckpoint,
    clearScopeCheckpoints,
  };
}
