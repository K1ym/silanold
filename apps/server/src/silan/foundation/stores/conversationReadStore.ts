import { type ChatAttachment } from "@t3tools/contracts";
import {
  type SilanBotId,
  type SilanConversationId,
  type SilanConversationMessage,
  type SilanMessageId,
  type SilanPinnedNoteReference,
  type SilanRunId,
  isWellFormedUnicode,
} from "@t3tools/contracts/silan/domain";
import {
  type SilanGetConversationInput,
  type SilanGetConversationResult,
  type SilanListConversationsInput,
  type SilanListConversationsResult,
  type SilanListMessagesInput,
  type SilanListMessagesResult,
  type SilanReadError,
  SilanValidationError,
} from "@t3tools/contracts/silan/protocol";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { listQueuedRows, toSilanQueuedMessage } from "../SilanQueue.ts";
import type {
  SilanCheckpoint,
  SilanContextTurn,
  SilanMaterial,
  SilanRunScope,
} from "../SilanRunStore.ts";
import {
  CURSOR_ISO_UTC_PATTERN,
  decodeAttachments,
  decodeClientMetadata,
  decodeConversationRow,
  decodeMessageRow,
  decodeRunMaterials,
  type ConversationRow,
  type MessageRow,
  type SilanCaller,
  type SilanFindConversationsInput,
  type SilanFindConversationsResult,
  type SilanFoundConversation,
  type SilanOwner,
  type SilanSharedStore,
  type SilanStoreDeps,
} from "./shared.ts";

export interface SilanConversationReadStore {
  readonly readMessageEvidence: (
    scope: SilanRunScope,
    messageId: SilanMessageId,
  ) => Effect.Effect<
    | (Pick<
        SilanConversationMessage,
        "authorPrincipalId" | "createdAt" | "revision" | "content"
      > & { readonly sequence: number; readonly ordinal: number })
    | undefined
  >;
  readonly readRunInput: (
    scope: SilanRunScope,
    messageId: SilanMessageId,
  ) => Effect.Effect<
    | {
        readonly ordinal: number;
        readonly input: string;
        readonly attachments?: ReadonlyArray<ChatAttachment>;
        readonly noteReference?: SilanPinnedNoteReference;
        readonly botMentions?: ReadonlyArray<SilanBotId>;
        readonly timeZone?: string;
        readonly uiLocale?: string;
        readonly previousUserMessageAt?: string;
      }
    | undefined
  >;
  readonly recentContextTurns: (
    scope: SilanRunScope,
    options: {
      readonly after: number;
      readonly before: number;
      readonly limit: number;
      readonly forSummary?: boolean;
      readonly minEpoch?: number;
    },
  ) => Effect.Effect<ReadonlyArray<SilanContextTurn>>;
  readonly saveContextCheckpoint: (
    scope: SilanRunScope,
    epoch: number,
    previous: number,
    sources: ReadonlyArray<SilanContextTurn>,
    next: SilanCheckpoint,
    minEpoch?: number,
  ) => Effect.Effect<boolean>;
  readonly getConversation: (
    caller: SilanCaller,
    input: SilanGetConversationInput,
  ) => Effect.Effect<SilanGetConversationResult, SilanReadError>;
  readonly listConversations: (
    caller: SilanCaller,
    input: SilanListConversationsInput,
  ) => Effect.Effect<SilanListConversationsResult, SilanReadError>;
  readonly listMessages: (
    caller: SilanCaller,
    input: SilanListMessagesInput,
  ) => Effect.Effect<SilanListMessagesResult, SilanReadError>;
  readonly findConversations: (
    owner: SilanOwner,
    input: SilanFindConversationsInput,
  ) => Effect.Effect<SilanFindConversationsResult>;
  readonly inspectFoundMaterial: (
    owner: SilanOwner,
    runId: SilanRunId,
    materialId: string,
  ) => Effect.Effect<
    | {
        readonly material: SilanMaterial;
        readonly fromConversationId: SilanConversationId;
      }
    | undefined
  >;
}

export function makeConversationReadStore(deps: SilanStoreDeps, shared: SilanSharedStore) {
  const { sql, runs } = deps;

  const readMessageEvidence = Effect.fn("SilanStore.readMessageEvidence")(function* (
    scope: SilanRunScope,
    messageId: SilanMessageId,
  ) {
    const [row] = yield* sql<
      Pick<SilanConversationMessage, "authorPrincipalId" | "createdAt" | "revision" | "content"> & {
        readonly sequence: number;
        readonly ordinal: number;
      }
    >`
      SELECT author_principal_id AS authorPrincipalId, created_at AS createdAt, revision, content, sequence, ordinal
      FROM silan_conversation_messages
      WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
        AND conversation_id = ${scope.conversationId} AND message_id = ${messageId}
        AND lifecycle = 'active' AND origin = 'user'
    `.pipe(Effect.orDie);
    return row;
  });

  const readRunInput = Effect.fn("SilanStore.readRunInput")(function* (
    scope: SilanRunScope,
    messageId: SilanMessageId,
  ) {
    const [row] = yield* sql<{
      ordinal: number;
      input: string;
      attachmentsJson: string | null;
      clientMetadataJson: string | null;
      previousUserMessageAt: string | null;
    }>`
      SELECT coalesce(m.context_ordinal, m.ordinal) AS ordinal, m.content AS input, m.attachments_json AS attachmentsJson,
        m.client_metadata_json AS clientMetadataJson,
        (
          SELECT prev.created_at FROM silan_conversation_messages prev
          WHERE prev.environment_id = m.environment_id AND prev.owner_scope = m.owner_scope
            AND prev.conversation_id = m.conversation_id AND prev.lifecycle = 'active' AND prev.origin = 'user'
            AND prev.ordinal < coalesce(m.context_ordinal, m.ordinal)
          ORDER BY prev.ordinal DESC LIMIT 1
        ) AS previousUserMessageAt
      FROM silan_conversation_messages m
      WHERE m.environment_id = ${scope.environmentId} AND m.owner_scope = ${scope.ownerScope}
        AND m.conversation_id = ${scope.conversationId} AND m.message_id = ${messageId}
        AND (m.lifecycle = 'active' OR m.origin = 'coordinator_continuation')
    `;
    if (!row) return undefined;
    const metadata = row.clientMetadataJson
      ? decodeClientMetadata(row.clientMetadataJson)
      : undefined;
    const attachments = row.attachmentsJson ? decodeAttachments(row.attachmentsJson) : undefined;
    return {
      ordinal: row.ordinal,
      input: row.input,
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
      ...(metadata?.noteReference ? { noteReference: metadata.noteReference } : {}),
      ...(metadata?.botMentions && metadata.botMentions.length > 0
        ? { botMentions: metadata.botMentions }
        : {}),
      ...(metadata?.timeZone ? { timeZone: metadata.timeZone } : {}),
      ...(metadata?.uiLocale ? { uiLocale: metadata.uiLocale } : {}),
      ...(row.previousUserMessageAt ? { previousUserMessageAt: row.previousUserMessageAt } : {}),
    };
  });

  const recentContextTurns = Effect.fn("SilanStore.recentContextTurns")(function* (
    scope: SilanRunScope,
    options: {
      readonly after: number;
      readonly before: number;
      readonly limit: number;
      readonly forSummary?: boolean;
      readonly minEpoch?: number;
    },
  ) {
    const messages = yield* sql<
      Omit<SilanContextTurn, "text" | "attachments" | "images"> & {
        readonly attachmentsJson: string | null;
      }
    >`
      SELECT message_id AS messageId, ordinal, revision, content AS input,
        attachments_json AS attachmentsJson
      FROM silan_conversation_messages
      WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
        AND conversation_id = ${scope.conversationId} AND lifecycle = 'active' AND origin = 'user'
        AND ordinal > ${options.after} AND ordinal < ${options.before}
      ORDER BY ordinal ${options.forSummary ? sql`ASC` : sql`DESC`} LIMIT ${options.limit}
    `;
    const outputs = yield* runs.contextOutputs(
      scope,
      messages.map(({ messageId }) => messageId),
      options.forSummary,
      options.minEpoch,
    );
    return messages.map(({ attachmentsJson, ...message }): SilanContextTurn => {
      const attachments = attachmentsJson ? decodeAttachments(attachmentsJson) : undefined;
      return {
        ...message,
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
        ...(outputs.get(message.messageId) ?? { text: null }),
      };
    });
  });

  const saveContextCheckpoint = Effect.fn("SilanStore.saveContextCheckpoint")(function* (
    scope: SilanRunScope,
    epoch: number,
    previous: number,
    sources: ReadonlyArray<SilanContextTurn>,
    next: SilanCheckpoint,
    minEpoch?: number,
  ) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        if ((yield* shared.readEpoch(scope)) !== epoch) return false;
        const existing = yield* recentContextTurns(scope, {
          after: previous,
          before: next.through + 1,
          limit: sources.length + 1,
          forSummary: true,
          ...(minEpoch === undefined ? {} : { minEpoch }),
        });
        return yield* runs.saveCheckpoint(scope, epoch, previous, sources, existing, next);
      }),
    );
  });

  const listConversations = Effect.fn("SilanStore.listConversations")(
    function* (caller: SilanCaller, input: SilanListConversationsInput) {
      const owner = yield* shared.resolveOwnerPrincipal(caller);
      const limit = yield* shared.pageLimit(input.limit);
      const lifecycle = input.lifecycle ?? "active";
      const cursor = input.cursor;
      yield* shared.validateWellFormed([input.spaceId ?? undefined]);
      if (cursor) {
        if (
          !isWellFormedUnicode(cursor.updatedAt) ||
          !isWellFormedUnicode(cursor.conversationId) ||
          !CURSOR_ISO_UTC_PATTERN.test(cursor.updatedAt) ||
          Option.isNone(DateTime.make(cursor.updatedAt)) ||
          (cursor.sequence !== undefined &&
            (!Number.isInteger(cursor.sequence) || cursor.sequence < 0))
        ) {
          return yield* new SilanValidationError({ reason: "invalidCursor" });
        }
      }
      return yield* NodeSqliteClient.readOnly(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* shared.resolveOwnerPrincipal(caller);
            const sequence = yield* shared.readSequence(owner);
            const snapshotSequence = cursor?.sequence ?? sequence;
            const snapshotUpdatedAt = sql`COALESCE((
              SELECT MAX(m.created_at) FROM silan_conversation_messages m
              WHERE m.environment_id = c.environment_id
                AND m.owner_scope = c.owner_scope
                AND m.conversation_id = c.conversation_id
                AND m.lifecycle = 'active' AND m.origin = 'user'
                AND m.sequence <= ${snapshotSequence}
            ), c.created_at)`;
            const spaceFilter =
              input.spaceId === undefined
                ? sql``
                : input.spaceId === null
                  ? sql`AND c.space_id IS NULL`
                  : sql`AND c.space_id = ${input.spaceId}`;
            const rows = yield* sql<
              ConversationRow & {
                readonly id: SilanConversationId;
                readonly snapshotUpdatedAt: string;
              }
            >`
              SELECT ${shared.conversationColumns}, ${snapshotUpdatedAt} AS snapshotUpdatedAt
              FROM ${shared.conversationFromClause}
              WHERE c.environment_id = ${owner.environmentId} AND c.owner_scope = ${owner.ownerScope}
                AND c.kind = 'main'
                AND c.lifecycle = ${lifecycle}
                ${spaceFilter}
                AND c.created_sequence <= ${snapshotSequence}
                ${cursor ? sql`AND (${snapshotUpdatedAt}, c.conversation_id) < (${cursor.updatedAt}, ${cursor.conversationId})` : sql``}
              ORDER BY snapshotUpdatedAt DESC, c.conversation_id DESC LIMIT ${limit + 1}
            `;
            const pageRows = rows.slice(0, limit);
            const conversations = pageRows.map(({ snapshotUpdatedAt: _ignored, ...row }) =>
              decodeConversationRow(row),
            );
            const lastRow = pageRows.at(-1);
            return {
              conversations,
              nextCursor:
                rows.length > limit && lastRow
                  ? {
                      updatedAt: lastRow.snapshotUpdatedAt,
                      conversationId: lastRow.id,
                      sequence: snapshotSequence,
                    }
                  : null,
              sequence,
            };
          }),
        ),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const getConversation = Effect.fn("SilanStore.getConversation")(
    function* (caller: SilanCaller, input: SilanGetConversationInput) {
      const owner = yield* shared.resolveOwnerPrincipal(caller);
      const limit = yield* shared.pageLimit(input.limit);
      const cursor = input.cursor;
      const aroundMessageId = input.aroundMessageId;
      if (cursor && aroundMessageId !== undefined) {
        return yield* new SilanValidationError({ reason: "invalidCursor" });
      }
      yield* shared.validateWellFormed([aroundMessageId]);
      return yield* NodeSqliteClient.readOnly(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* shared.resolveOwnerPrincipal(caller);
            const sequence = yield* shared.readSequence(owner);
            const conversation = yield* shared.readConversation(owner, input.conversationId);
            let messages: ReadonlyArray<SilanConversationMessage>;
            let hasMoreOlder: boolean;
            if (aroundMessageId !== undefined) {
              const [anchor] = yield* sql<{
                readonly ordinal: number;
                readonly messageId: SilanMessageId;
              }>`
                SELECT ordinal, message_id AS messageId
                FROM silan_conversation_messages
                WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
                  AND conversation_id = ${conversation.id}
                  AND message_id = ${aroundMessageId}
                  AND lifecycle = 'active' AND origin = 'user'
                LIMIT 1
              `;
              if (!anchor) {
                return yield* new SilanValidationError({ reason: "messageNotFound" });
              }
              const atOrOlderRows = yield* sql<MessageRow>`
                SELECT ${shared.messageColumns} FROM silan_conversation_messages
                WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
                  AND conversation_id = ${conversation.id}
                  AND lifecycle = 'active' AND origin = 'user'
                  AND (ordinal, message_id) <= (${anchor.ordinal}, ${anchor.messageId})
                ORDER BY ordinal DESC, message_id DESC LIMIT ${limit + 1}
              `;
              const newerRows =
                limit > 1
                  ? yield* sql<MessageRow>`
                      SELECT ${shared.messageColumns} FROM silan_conversation_messages
                      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
                        AND conversation_id = ${conversation.id}
                        AND lifecycle = 'active' AND origin = 'user'
                        AND (ordinal, message_id) > (${anchor.ordinal}, ${anchor.messageId})
                      ORDER BY ordinal ASC, message_id ASC LIMIT ${limit - 1}
                    `
                  : [];
              const idealOlderAndAnchor = Math.ceil(limit / 2);
              let olderCount = Math.min(atOrOlderRows.length, idealOlderAndAnchor);
              const newerCount = Math.min(newerRows.length, limit - olderCount);
              olderCount = Math.min(atOrOlderRows.length, limit - newerCount);
              const selectedRows = [
                ...newerRows.slice(0, newerCount).toReversed(),
                ...atOrOlderRows.slice(0, olderCount),
              ];
              messages = selectedRows.map(decodeMessageRow);
              hasMoreOlder = atOrOlderRows.length > olderCount;
            } else {
              const rows = yield* sql<MessageRow>`
                SELECT ${shared.messageColumns} FROM silan_conversation_messages
                WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
                  AND conversation_id = ${conversation.id}
                  AND lifecycle = 'active' AND origin = 'user'
                  ${cursor ? sql`AND (ordinal, message_id) < (${cursor.ordinal}, ${cursor.messageId})` : sql``}
                ORDER BY ordinal DESC, message_id DESC LIMIT ${limit + 1}
              `;
              messages = rows.slice(0, limit).map(decodeMessageRow);
              hasMoreOlder = rows.length > limit;
            }
            const last = messages.at(-1);
            const runScope = { ...owner, conversationId: conversation.id };
            const runPage = input.includeRuns
              ? {
                  runs: yield* runs.page(
                    runScope,
                    messages,
                    input.includeMaterialReferences ?? false,
                  ),
                  runSequence: yield* runs.position(runScope),
                }
              : {};
            const queuedMessages = input.includeQueue
              ? (yield* listQueuedRows(sql, runScope)).map(toSilanQueuedMessage)
              : undefined;
            return {
              conversation,
              messages,
              ...runPage,
              ...(queuedMessages === undefined ? {} : { queuedMessages }),
              nextCursor:
                hasMoreOlder && last ? { ordinal: last.ordinal, messageId: last.id } : null,
              sequence,
            };
          }),
        ),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const listMessages = Effect.fn("SilanStore.listMessages")(function* (
    caller: SilanCaller,
    input: SilanListMessagesInput,
  ) {
    const {
      conversation: _conversation,
      sequence: _sequence,
      queuedMessages: _queuedMessages,
      ...page
    } = yield* getConversation(caller, input);
    return page;
  });

  // Model-facing "earlier conversations" lookup. Returns raw user messages,
  // run metadata and attachment names only: understandings, matters, memories
  // and rules never leave this boundary, so nothing a user has not adopted or
  // has retracted can surface (see SilanContextEligibility for those objects).
  const findConversations = Effect.fn("SilanStore.findConversations")(
    function* (owner: SilanOwner, input: SilanFindConversationsInput) {
      const limit = Math.max(1, Math.min(8, input.limit ?? 4));
      const terms = (input.query ?? "")
        .toLowerCase()
        .split(/\s+/u)
        .filter((term) => term.length > 0)
        .slice(0, 8);
      let termsMatch = sql``;
      for (const term of terms) {
        termsMatch = sql`${termsMatch} AND (
          instr(lower(COALESCE(c.title, '')), ${term}) > 0
          OR EXISTS (
            SELECT 1 FROM silan_conversation_messages sm
            WHERE sm.environment_id = c.environment_id AND sm.owner_scope = c.owner_scope
              AND sm.conversation_id = c.conversation_id AND sm.lifecycle = 'active' AND sm.origin = 'user'
              AND instr(lower(sm.content), ${term}) > 0
          )
          OR EXISTS (
            SELECT 1 FROM silan_runs sr
            JOIN silan_conversation_messages sm2
              ON sm2.environment_id = sr.environment_id AND sm2.owner_scope = sr.owner_scope
              AND sm2.conversation_id = sr.conversation_id AND sm2.message_id = sr.input_message_id
              AND sm2.lifecycle = 'active' AND sm2.origin = 'user'
            WHERE sr.environment_id = c.environment_id AND sr.owner_scope = c.owner_scope
              AND sr.conversation_id = c.conversation_id
              AND instr(lower(sr.material_names_json), ${term}) > 0
          )
        )`;
      }
      const activityAt = sql`COALESCE(c.last_message_at, c.updated_at)`;
      const cursor = input.cursor;
      const rows = yield* sql<{
        readonly id: SilanConversationId;
        readonly title: string | null;
        readonly lastMessageAt: string | null;
        readonly messageCount: number;
        readonly activityAt: string;
      }>`
        SELECT c.conversation_id AS id, c.title AS title, c.last_message_at AS lastMessageAt,
          c.message_count AS messageCount, ${activityAt} AS activityAt
        FROM silan_conversations c
        WHERE c.environment_id = ${owner.environmentId} AND c.owner_scope = ${owner.ownerScope}
          AND c.kind = 'main'
          AND c.lifecycle = 'active'
          ${input.exclude === undefined ? sql`` : sql`AND c.conversation_id <> ${input.exclude}`}
          ${termsMatch}
          ${cursor === undefined ? sql`` : sql`AND (${activityAt}, c.conversation_id) < (${cursor.activityAt}, ${cursor.conversationId})`}
        ORDER BY activityAt DESC, c.conversation_id DESC
        LIMIT ${limit + 1}
      `;
      const page = rows.slice(0, limit);
      const conversations: SilanFoundConversation[] = [];
      for (const row of page) {
        const turnRows = yield* sql<{
          readonly input: string;
          readonly runId: SilanRunId | null;
          readonly status: string | null;
          readonly failure: string | null;
          readonly output: string | null;
        }>`
          SELECT substr(m.content, 1, 384) AS input,
            r.run_id AS runId, r.status AS status, r.failure AS failure,
            substr(r.text, 1, 384) AS output
          FROM silan_conversation_messages m
          LEFT JOIN silan_runs r
            ON r.environment_id = m.environment_id AND r.owner_scope = m.owner_scope
            AND r.conversation_id = m.conversation_id AND r.input_message_id = m.message_id
          WHERE m.environment_id = ${owner.environmentId}
            AND m.owner_scope = ${owner.ownerScope}
            AND m.conversation_id = ${row.id}
            AND m.lifecycle = 'active' AND m.origin = 'user'
          ORDER BY m.ordinal DESC
          LIMIT 3
        `;
        const materialRows = yield* sql<{ readonly materialsJson: string }>`
          SELECT r.materials_json AS materialsJson FROM silan_runs r
          JOIN silan_conversation_messages m
            ON m.environment_id = r.environment_id AND m.owner_scope = r.owner_scope
            AND m.conversation_id = r.conversation_id AND m.message_id = r.input_message_id
            AND m.lifecycle = 'active' AND m.origin = 'user'
          WHERE r.environment_id = ${owner.environmentId}
            AND r.owner_scope = ${owner.ownerScope}
            AND r.conversation_id = ${row.id}
          ORDER BY r.created_at DESC
        `;
        const seen = new Set<string>();
        const materials: { materialId: string; name: string }[] = [];
        for (const { materialsJson } of materialRows) {
          for (const material of decodeRunMaterials(materialsJson)) {
            if (!seen.has(material.materialId) && materials.length < 8) {
              seen.add(material.materialId);
              materials.push(material);
            }
          }
        }
        conversations.push({
          id: row.id,
          title: row.title,
          lastMessageAt: row.lastMessageAt,
          messageCount: row.messageCount,
          turns: turnRows.toReversed().map(({ input: user, runId, status, failure, output }) => ({
            user,
            ...(runId === null || status === null
              ? {}
              : { reply: { runId, status, failure, text: output ?? "" } }),
          })),
          materials,
        });
      }
      const last = page.at(-1);
      return {
        conversations,
        nextCursor:
          rows.length > limit && last !== undefined
            ? { activityAt: last.activityAt, conversationId: last.id }
            : null,
      };
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.orDie),
  );

  // Read an earlier conversation's attachment for inspectMaterial. The id must have
  // been returned to this run by findConversations (SilanRunStore.materialFound), and
  // the carrying message and its conversation must still be active — the same gate
  // findConversations itself applies.
  const inspectFoundMaterial = Effect.fn("SilanStore.inspectFoundMaterial")(
    function* (owner: SilanOwner, runId: SilanRunId, materialId: string) {
      if (!(yield* runs.materialFound(owner, runId, materialId))) return undefined;
      const [row] = yield* sql<{
        readonly conversationId: SilanConversationId;
        readonly runId: SilanRunId;
      }>`
        SELECT r.conversation_id AS conversationId, r.run_id AS runId
        FROM silan_runs r
        JOIN silan_conversations c ON c.environment_id = r.environment_id
          AND c.owner_scope = r.owner_scope AND c.conversation_id = r.conversation_id
          AND c.lifecycle = 'active'
        JOIN silan_conversation_messages m ON m.environment_id = r.environment_id
          AND m.owner_scope = r.owner_scope AND m.conversation_id = r.conversation_id
          AND m.message_id = r.input_message_id AND m.lifecycle = 'active' AND m.origin = 'user'
        WHERE r.environment_id = ${owner.environmentId} AND r.owner_scope = ${owner.ownerScope}
          AND r.steering_run_id IS NULL
          AND EXISTS (
            SELECT 1 FROM json_each(r.materials_json) j
            WHERE json_extract(j.value, '$.materialId') = ${materialId}
          )
        ORDER BY r.created_at DESC
        LIMIT 1
      `;
      if (!row) return undefined;
      const material = (yield* runs.materials(row.runId)).find(
        (material) => material.materialId === materialId,
      );
      return material === undefined
        ? undefined
        : { material, fromConversationId: row.conversationId };
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.orDie),
  );

  const publicStore: SilanConversationReadStore = {
    readMessageEvidence,
    readRunInput: Effect.fn("SilanStore.readRunInputPublic")(
      readRunInput,
      Effect.catchTags({ SqlError: Effect.die }),
    ),
    recentContextTurns: Effect.fn("SilanStore.recentContextTurnsPublic")(
      recentContextTurns,
      Effect.catchTags({ SqlError: Effect.die }),
    ),
    saveContextCheckpoint: Effect.fn("SilanStore.saveContextCheckpointPublic")(
      saveContextCheckpoint,
      Effect.catchTags({ SqlError: Effect.die }),
    ),
    listConversations,
    getConversation,
    listMessages,
    findConversations,
    inspectFoundMaterial,
  };

  return {
    readRunInputInternal: readRunInput,
    public: publicStore,
  };
}
