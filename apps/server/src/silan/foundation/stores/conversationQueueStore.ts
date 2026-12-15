import { type AuthSessionId, type ChatAttachment } from "@t3tools/contracts";
import {
  type SilanActorBot,
  type SilanBotId,
  type SilanConversation,
  type SilanConversationId,
  type SilanConversationMessage,
  type SilanMessageClientMetadata,
  type SilanMessageId,
  type SilanPinnedNoteReference,
  SilanQueuedMessageId,
  SilanRevision,
  type SilanRunId,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_QUEUE_MAX_ITEMS,
  SilanAccessDeniedError,
  type SilanListQueueInput,
  type SilanListQueueResult,
  type SilanMutateQueueInput,
  SilanMutateQueueResult,
  type SilanQueueChange,
  SilanQueueError,
  type SilanQueueMutationError,
  type SilanReadError,
  SilanRevisionConflictError,
  SilanRunRequestError,
  SilanValidationError,
} from "@t3tools/contracts/silan/protocol";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as SqlError from "effect/sql/SqlError";

import {
  claimConversationAttachments,
  releaseConversationAttachments,
} from "../SilanAttachments.ts";
import {
  allPreparedMaterials,
  deleteQueuedRows,
  findUnreferencedAttachmentPaths,
  insertQueuedRow,
  listQueuedRows,
  mergeQueuedRows,
  reorderQueuedRows,
  snapshotAttachmentMaterials,
  toSilanQueuedMessage,
  updateQueuedRow,
  writePositions,
  type StoredPreparedRun,
  type StoredQueuedRow,
} from "../SilanQueue.ts";
import type { SilanMaterial, SilanRunScope } from "../SilanRunStore.ts";
import {
  decodeRunRequest,
  messageFingerprint,
  type CommittedQueueMutation,
  type DispatchedQueuedMessage,
  type PinNote,
  type PrepareRun,
  type SilanCaller,
  type SilanOwner,
  type SilanSharedStore,
  type SilanStoreDeps,
  type SynchronizeQueueCommit,
  type UserMessage,
} from "./shared.ts";

const queueReceiptJson = Schema.fromJsonString(SilanMutateQueueResult);

function queueChangeFingerprint(change: SilanQueueChange) {
  switch (change.action) {
    case "enqueue":
      return [
        "enqueue",
        change.mode ?? "queue",
        messageFingerprint(change),
        ...(change.runRequest?.model !== undefined ? [["model", change.runRequest.model]] : []),
        ...(change.runRequest?.reasoningEffort !== undefined
          ? [["reasoningEffort", change.runRequest.reasoningEffort]]
          : []),
      ];
    case "edit":
      return [
        "edit",
        change.queuedMessageId,
        change.expectedRevision,
        change.content,
        change.attachments === undefined
          ? null
          : change.attachments.map(({ id, type, name, mimeType, sizeBytes }) => [
              id,
              type,
              name,
              mimeType,
              sizeBytes,
            ]),
      ];
    case "cancel":
      return ["cancel", change.queuedMessageId, change.expectedRevision ?? null];
    case "reorder":
      return ["reorder", change.queuedMessageId, change.beforeQueuedMessageId];
    case "merge":
      return ["merge", change.queuedMessageIds ?? null, change.content ?? null];
    case "sendNow":
      return ["sendNow", change.queuedMessageId ?? null];
  }
}

export interface SilanConversationQueueStore {
  readonly listQueue: (
    caller: SilanCaller,
    input: SilanListQueueInput,
  ) => Effect.Effect<SilanListQueueResult, SilanReadError>;
  readonly mutateQueue: (
    caller: SilanCaller,
    input: SilanMutateQueueInput,
    prepareRun: PrepareRun,
    pinNote: PinNote,
    synchronizeCommit: SynchronizeQueueCommit,
  ) => Effect.Effect<CommittedQueueMutation, SilanQueueMutationError>;
  readonly dispatchNextQueued: (
    scope: SilanRunScope,
  ) => Effect.Effect<DispatchedQueuedMessage | undefined>;
}

export interface SilanQueueStoreHelpers {
  readonly readRunInput: (
    scope: SilanRunScope,
    messageId: SilanMessageId,
  ) => Effect.Effect<
    | {
        readonly ordinal: number;
        readonly input: string;
        readonly attachments?: ReadonlyArray<ChatAttachment>;
        readonly noteReference?: SilanPinnedNoteReference;
        readonly timeZone?: string;
        readonly uiLocale?: string;
        readonly previousUserMessageAt?: string;
      }
    | undefined,
    SqlError.SqlError
  >;
  readonly insertCommittedMessage: (
    owner: SilanOwner,
    conversation: SilanConversation,
    content: string,
    attachments: ReadonlyArray<ChatAttachment> | undefined,
    clientMetadata: typeof SilanMessageClientMetadata.Type | undefined,
    now: string,
    sequence: number,
  ) => Effect.Effect<SilanConversationMessage, SqlError.SqlError>;
  readonly pinMessageClientMetadata: (
    owner: SilanOwner,
    input: Pick<UserMessage, "clientMetadata" | "noteReference" | "botMentions">,
    pinNote: PinNote,
  ) => Effect.Effect<typeof SilanMessageClientMetadata.Type | undefined, SilanValidationError>;
  readonly resolveRunActorBot: (
    owner: SilanOwner,
    conversation: SilanConversation,
    botMentions?: ReadonlyArray<SilanBotId>,
  ) => Effect.Effect<SilanActorBot | undefined, SilanRunRequestError | SqlError.SqlError>;
}

export function makeConversationQueueStore(
  deps: SilanStoreDeps,
  shared: SilanSharedStore,
  helpers: SilanQueueStoreHelpers,
): SilanConversationQueueStore {
  const { sql, runs, outbox, random, digest, attachmentServices } = deps;

  const enqueuePreparedRun = Effect.fn("SilanStore.enqueuePreparedRun")(function* (
    owner: SilanOwner,
    sessionId: AuthSessionId,
    message: SilanConversationMessage,
    preparedRun: StoredPreparedRun | undefined,
    actorBot?: SilanActorBot,
  ) {
    if (!preparedRun) return {};
    const epoch = yield* shared.readEpoch(owner);
    const overrides =
      preparedRun.model !== undefined || preparedRun.reasoningEffort !== undefined
        ? {
            ...(preparedRun.model === undefined ? {} : { model: preparedRun.model }),
            ...(preparedRun.reasoningEffort === undefined
              ? {}
              : { reasoningEffort: preparedRun.reasoningEffort }),
          }
        : undefined;
    const id = yield* runs.insert(
      message,
      sessionId,
      epoch,
      allPreparedMaterials(preparedRun),
      undefined,
      overrides,
      actorBot,
    );
    yield* outbox.enqueue("foreground", id, id);
    return { runId: id };
  });

  const landMessageInConversation = Effect.fn("SilanStore.landMessageInConversation")(function* (
    owner: SilanOwner,
    current: SilanConversation,
    sessionId: AuthSessionId,
    payload: {
      readonly content: string;
      readonly attachments?: ReadonlyArray<ChatAttachment>;
      readonly clientMetadata?: typeof SilanMessageClientMetadata.Type;
      readonly preparedRun?: StoredPreparedRun;
    },
    now: string,
    sequence: number,
  ) {
    const updatedAt = now < current.updatedAt ? current.updatedAt : now;
    const conversation: SilanConversation = {
      ...current,
      revision: SilanRevision.make(current.revision + 1),
      messageCount: current.messageCount + 1,
      lastMessageAt: updatedAt,
      updatedAt,
    };
    yield* sql`
      UPDATE silan_conversations
      SET revision = ${conversation.revision}, message_count = ${conversation.messageCount},
        last_message_at = ${conversation.lastMessageAt}, updated_at = ${updatedAt}
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND conversation_id = ${conversation.id}
    `;
    const message = yield* helpers.insertCommittedMessage(
      owner,
      conversation,
      payload.content,
      payload.attachments,
      payload.clientMetadata,
      updatedAt,
      sequence,
    );
    const actorBot = payload.preparedRun
      ? yield* helpers.resolveRunActorBot(owner, conversation, message.clientMetadata?.botMentions)
      : undefined;
    const { runId } = yield* enqueuePreparedRun(
      owner,
      sessionId,
      message,
      payload.preparedRun,
      actorBot,
    );
    return { conversation, message, ...(runId === undefined ? {} : { runId }) };
  });

  const listQueue = Effect.fn("SilanStore.listQueue")(
    function* (caller: SilanCaller, input: SilanListQueueInput) {
      const owner = yield* shared.resolveOwnerPrincipal(caller);
      yield* shared.validateWellFormed([input.conversationId]);
      return yield* NodeSqliteClient.readOnly(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* shared.resolveOwnerPrincipal(caller);
            const conversation = yield* shared.readConversation(owner, input.conversationId);
            const rows = yield* listQueuedRows(sql, { ...owner, conversationId: conversation.id });
            return { queuedMessages: rows.map(toSilanQueuedMessage) };
          }),
        ),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const prepareQueueMutation = Effect.fn("SilanStore.prepareQueueMutation")(function* (
    owner: SilanOwner,
    conversationId: SilanConversationId,
    change: SilanQueueChange,
    prepareRun: PrepareRun,
  ) {
    if (change.action === "enqueue") {
      const hasAttachments = (change.attachments?.length ?? 0) > 0;
      if (!change.runRequest && !hasAttachments) return undefined;
      const claimed = yield* claimConversationAttachments(
        attachmentServices,
        conversationId,
        change.attachments,
      );
      if (!change.runRequest) {
        return {
          kind: "enqueue" as const,
          attachments: claimed.attachments,
          claimedPaths: claimed.claimedPaths,
          preparedRun: undefined,
          referenceEpoch: undefined,
        };
      }
      const preparedRun = yield* Effect.gen(function* () {
        const request = decodeRunRequest(change.runRequest);
        if (Option.isNone(request)) {
          return yield* new SilanRunRequestError({ reason: "invalidMaterials" });
        }
        const epoch = yield* shared.readEpoch(owner);
        const references: SilanMaterial[] = [];
        for (const reference of request.value.materialReferences ?? []) {
          const runScope = { ...owner, conversationId };
          const found = yield* runs
            .referenceMaterial(runScope, epoch, reference)
            .pipe(Effect.mapError(() => new SilanRunRequestError({ reason: "invalidMaterials" })));
          if (
            !found ||
            !(yield* helpers.readRunInput(runScope, found.inputMessageId)) ||
            references.some(({ materialId }) => materialId === found.material.materialId)
          ) {
            return yield* new SilanRunRequestError({ reason: "invalidMaterials" });
          }
          references.push(found.material);
        }
        const materials = yield* prepareRun(request.value, references, undefined);
        const attachmentMaterials = yield* snapshotAttachmentMaterials(
          attachmentServices,
          claimed.attachments,
          random,
          digest,
        );
        return {
          preparedRun: {
            materials,
            ...(attachmentMaterials.length > 0 ? { attachmentMaterials } : {}),
            ...(request.value.model === undefined ? {} : { model: request.value.model }),
            ...(request.value.reasoningEffort === undefined
              ? {}
              : { reasoningEffort: request.value.reasoningEffort }),
          } satisfies StoredPreparedRun,
          referenceEpoch: references.length > 0 ? epoch : undefined,
        };
      }).pipe(
        Effect.onError(() =>
          releaseConversationAttachments(attachmentServices, claimed.claimedPaths),
        ),
      );
      return {
        kind: "enqueue" as const,
        attachments: claimed.attachments,
        claimedPaths: claimed.claimedPaths,
        preparedRun: preparedRun.preparedRun,
        referenceEpoch: preparedRun.referenceEpoch,
      };
    }
    if (change.action === "edit" && change.attachments !== undefined) {
      const claimed = yield* claimConversationAttachments(
        attachmentServices,
        conversationId,
        change.attachments,
      );
      const attachmentMaterials = yield* snapshotAttachmentMaterials(
        attachmentServices,
        claimed.attachments,
        random,
        digest,
      ).pipe(
        Effect.onError(() =>
          releaseConversationAttachments(attachmentServices, claimed.claimedPaths),
        ),
      );
      return {
        kind: "edit" as const,
        attachments: claimed.attachments ?? [],
        claimedPaths: claimed.claimedPaths,
        attachmentMaterials,
      };
    }
    return undefined;
  });

  const mutateQueue = Effect.fn("SilanStore.mutateQueue")(
    function* (
      caller: SilanCaller,
      input: SilanMutateQueueInput,
      prepareRun: PrepareRun,
      pinNote: PinNote,
      synchronizeCommit: SynchronizeQueueCommit,
    ) {
      const authorize = shared.resolveOwnerPrincipal(caller);
      const owner = yield* authorize;
      const { change } = input;
      const unicodeValues: Array<string | undefined> = [input.commandId, input.conversationId];
      if (change.action === "enqueue") {
        unicodeValues.push(
          change.content,
          change.clientMetadata?.clientMessageId,
          change.clientMetadata?.timeZone,
          change.clientMetadata?.uiLocale,
        );
      } else if (change.action === "edit") {
        unicodeValues.push(change.queuedMessageId, change.content);
      } else if (change.action === "cancel") {
        unicodeValues.push(change.queuedMessageId);
      } else if (change.action === "reorder") {
        unicodeValues.push(change.queuedMessageId, change.beforeQueuedMessageId ?? undefined);
      } else if (change.action === "merge") {
        unicodeValues.push(...(change.queuedMessageIds ?? []), change.content);
      } else if (change.action === "sendNow") {
        unicodeValues.push(change.queuedMessageId);
      }
      yield* shared.validateWellFormed(unicodeValues);
      if (
        change.action === "enqueue" &&
        !/\S/u.test(change.content) &&
        !(change.attachments && change.attachments.length > 0)
      ) {
        return yield* new SilanValidationError({ reason: "invalidAttachments" });
      }

      let messageSequence = 0;
      let queueSequence = 0;
      let stoppedRunIds: ReadonlyArray<SilanRunId> = [];
      let pathsToReleaseAfterCommit: ReadonlyArray<string> = [];
      let beforeStop: Effect.Effect<void, SqlError.SqlError> = Effect.void;
      const needsRunSync = change.action === "enqueue" || change.action === "sendNow";
      const needsPrepare =
        change.action === "enqueue" ||
        (change.action === "edit" && change.attachments !== undefined);

      const committed = yield* shared.withReceipt(
        owner,
        authorize,
        "mutateQueue",
        input.commandId,
        [input.conversationId, queueChangeFingerprint(change)],
        queueReceiptJson,
        (result) =>
          result.conversation?.revision ?? result.queuedMessage?.revision ?? SilanRevision.make(1),
        needsPrepare
          ? prepareQueueMutation(owner, input.conversationId, change, prepareRun)
          : undefined,
        (now, eventSequence, prepared) =>
          Effect.gen(function* () {
            messageSequence = 0;
            queueSequence = 0;
            stoppedRunIds = [];
            pathsToReleaseAfterCommit = [];

            const current = yield* shared.readConversation(owner, input.conversationId);
            if (current.lifecycle === "archived") {
              return yield* new SilanValidationError({ reason: "conversationArchived" });
            }
            const scope: SilanRunScope = { ...owner, conversationId: current.id };

            if (change.action === "enqueue") {
              if (!caller) return yield* new SilanAccessDeniedError({});
              yield* shared.resolveRunOwner(caller.sessionId);
              const preparedData = yield* prepared;
              const preparedEnqueue = preparedData?.kind === "enqueue" ? preparedData : undefined;
              if (preparedEnqueue?.referenceEpoch !== undefined) {
                const epoch = yield* shared.readEpoch(owner);
                if (preparedEnqueue.referenceEpoch !== epoch) {
                  return yield* new SilanRunRequestError({ reason: "invalidMaterials" });
                }
              }
              const clientMetadata = yield* helpers.pinMessageClientMetadata(
                owner,
                change,
                pinNote,
              );
              const existing = yield* listQueuedRows(sql, scope);
              const mode = change.mode ?? "queue";
              if (mode === "interrupt") {
                yield* beforeStop;
                const stopped = yield* runs.stopActive(scope);
                for (const stoppedId of stopped.stoppedRunIds) {
                  yield* outbox.retireRun(stoppedId);
                }
                stoppedRunIds = stopped.stoppedRunIds;
                messageSequence = yield* eventSequence;
                const landed = yield* landMessageInConversation(
                  owner,
                  current,
                  caller.sessionId,
                  {
                    content: change.content,
                    ...(preparedEnqueue?.attachments
                      ? { attachments: preparedEnqueue.attachments }
                      : {}),
                    ...(clientMetadata ? { clientMetadata } : {}),
                    ...(preparedEnqueue?.preparedRun
                      ? { preparedRun: preparedEnqueue.preparedRun }
                      : {}),
                  },
                  now,
                  messageSequence,
                );
                return {
                  status: "dispatched" as const,
                  queuedMessages: existing.map(toSilanQueuedMessage),
                  conversation: landed.conversation,
                  message: landed.message,
                  ...(landed.runId === undefined ? {} : { runId: landed.runId }),
                  ...(stopped.interruptedRun === undefined
                    ? {}
                    : { interruptedRun: stopped.interruptedRun }),
                };
              }

              const hasActive = yield* runs.active(scope);
              if (!hasActive && existing.length === 0) {
                messageSequence = yield* eventSequence;
                const landed = yield* landMessageInConversation(
                  owner,
                  current,
                  caller.sessionId,
                  {
                    content: change.content,
                    ...(preparedEnqueue?.attachments
                      ? { attachments: preparedEnqueue.attachments }
                      : {}),
                    ...(clientMetadata ? { clientMetadata } : {}),
                    ...(preparedEnqueue?.preparedRun
                      ? { preparedRun: preparedEnqueue.preparedRun }
                      : {}),
                  },
                  now,
                  messageSequence,
                );
                return {
                  status: "dispatched" as const,
                  queuedMessages: [],
                  conversation: landed.conversation,
                  message: landed.message,
                  ...(landed.runId === undefined ? {} : { runId: landed.runId }),
                };
              }

              if (existing.length >= SILAN_QUEUE_MAX_ITEMS) {
                return yield* new SilanQueueError({ reason: "queueFull" });
              }
              const row: StoredQueuedRow = {
                id: SilanQueuedMessageId.make(yield* random.uuidV4()),
                environmentId: owner.environmentId,
                ownerScope: owner.ownerScope,
                conversationId: current.id,
                authorPrincipalId: owner.principalId,
                sessionId: caller.sessionId,
                position: existing.length + 1,
                revision: SilanRevision.make(1),
                content: change.content,
                ...(preparedEnqueue?.attachments && preparedEnqueue.attachments.length > 0
                  ? { attachments: preparedEnqueue.attachments }
                  : {}),
                ...(clientMetadata ? { clientMetadata } : {}),
                ...(preparedEnqueue?.preparedRun
                  ? { preparedRun: preparedEnqueue.preparedRun }
                  : {}),
                createdAt: now,
                updatedAt: now,
              };
              yield* insertQueuedRow(sql, row);
              queueSequence = yield* eventSequence;
              const queuedMessage = toSilanQueuedMessage(row);
              return {
                status: "queued" as const,
                queuedMessages: [...existing.map(toSilanQueuedMessage), queuedMessage],
                queuedMessage,
              };
            }

            if (change.action === "edit") {
              const rows = yield* listQueuedRows(sql, scope);
              const existing = rows.find((row) => row.id === change.queuedMessageId);
              if (!existing) {
                return yield* new SilanQueueError({ reason: "itemNotFound" });
              }
              if (existing.revision !== change.expectedRevision) {
                return yield* new SilanRevisionConflictError({
                  conversationId: current.id,
                  expectedRevision: change.expectedRevision,
                  actualRevision: existing.revision,
                });
              }
              const preparedData = yield* prepared;
              const preparedEdit = preparedData?.kind === "edit" ? preparedData : undefined;
              const nextAttachments =
                change.attachments !== undefined
                  ? (preparedEdit?.attachments ?? [])
                  : existing.attachments;
              if (!/\S/u.test(change.content) && !(nextAttachments && nextAttachments.length > 0)) {
                return yield* new SilanQueueError({ reason: "invalidChange" });
              }
              const nextPreparedRun: StoredPreparedRun | undefined =
                existing.preparedRun && change.attachments !== undefined
                  ? {
                      materials: existing.preparedRun.materials,
                      ...(preparedEdit && preparedEdit.attachmentMaterials.length > 0
                        ? { attachmentMaterials: preparedEdit.attachmentMaterials }
                        : {}),
                      ...(existing.preparedRun.model === undefined
                        ? {}
                        : { model: existing.preparedRun.model }),
                      ...(existing.preparedRun.reasoningEffort === undefined
                        ? {}
                        : { reasoningEffort: existing.preparedRun.reasoningEffort }),
                    }
                  : existing.preparedRun;
              const updatedRow: StoredQueuedRow = {
                id: existing.id,
                environmentId: existing.environmentId,
                ownerScope: existing.ownerScope,
                conversationId: existing.conversationId,
                authorPrincipalId: existing.authorPrincipalId,
                sessionId: existing.sessionId,
                position: existing.position,
                revision: SilanRevision.make(existing.revision + 1),
                content: change.content,
                ...(nextAttachments && nextAttachments.length > 0
                  ? { attachments: nextAttachments }
                  : {}),
                ...(existing.clientMetadata ? { clientMetadata: existing.clientMetadata } : {}),
                ...(nextPreparedRun ? { preparedRun: nextPreparedRun } : {}),
                createdAt: existing.createdAt,
                updatedAt: now < existing.updatedAt ? existing.updatedAt : now,
              };
              yield* updateQueuedRow(sql, updatedRow);
              if (change.attachments !== undefined && existing.attachments?.length) {
                const nextIds = new Set((nextAttachments ?? []).map((item) => item.id));
                const removed = existing.attachments.filter((item) => !nextIds.has(item.id));
                pathsToReleaseAfterCommit = yield* findUnreferencedAttachmentPaths(
                  sql,
                  attachmentServices,
                  scope,
                  removed,
                );
              }
              queueSequence = yield* eventSequence;
              const queuedMessage = toSilanQueuedMessage(updatedRow);
              return {
                status: "updated" as const,
                queuedMessages: rows.map((row) =>
                  row.id === updatedRow.id ? queuedMessage : toSilanQueuedMessage(row),
                ),
                queuedMessage,
              };
            }

            if (change.action === "cancel") {
              const rows = yield* listQueuedRows(sql, scope);
              const target = rows.find((row) => row.id === change.queuedMessageId);
              if (!target) {
                return yield* new SilanQueueError({ reason: "itemNotFound" });
              }
              if (
                change.expectedRevision !== undefined &&
                target.revision !== change.expectedRevision
              ) {
                return yield* new SilanRevisionConflictError({
                  conversationId: current.id,
                  expectedRevision: change.expectedRevision,
                  actualRevision: target.revision,
                });
              }
              yield* deleteQueuedRows(sql, scope, [target.id]);
              const remaining = yield* writePositions(
                sql,
                scope,
                rows.filter((row) => row.id !== target.id),
              );
              pathsToReleaseAfterCommit = yield* findUnreferencedAttachmentPaths(
                sql,
                attachmentServices,
                scope,
                target.attachments,
              );
              queueSequence = yield* eventSequence;
              return {
                status: "updated" as const,
                queuedMessages: remaining.map(toSilanQueuedMessage),
              };
            }

            if (change.action === "reorder") {
              const rows = yield* listQueuedRows(sql, scope);
              const reordered = yield* reorderQueuedRows(
                rows,
                change.queuedMessageId,
                change.beforeQueuedMessageId,
              );
              if (!reordered.changed) {
                return {
                  status: "updated" as const,
                  queuedMessages: rows.map(toSilanQueuedMessage),
                  queuedMessage: toSilanQueuedMessage(reordered.moved),
                  unchanged: true as const,
                };
              }
              const updated = yield* writePositions(sql, scope, reordered.ordered);
              queueSequence = yield* eventSequence;
              const movedRow =
                updated.find((row) => row.id === change.queuedMessageId) ?? reordered.moved;
              return {
                status: "updated" as const,
                queuedMessages: updated.map(toSilanQueuedMessage),
                queuedMessage: toSilanQueuedMessage(movedRow),
              };
            }

            if (change.action === "merge") {
              const rows = yield* listQueuedRows(sql, scope);
              const merged = yield* mergeQueuedRows(
                rows,
                change.queuedMessageIds,
                change.content,
                now,
              );
              yield* updateQueuedRow(sql, merged.anchor);
              yield* deleteQueuedRows(sql, scope, merged.removedIds);
              const compacted = yield* writePositions(sql, scope, merged.remaining);
              queueSequence = yield* eventSequence;
              const anchorRow =
                compacted.find((row) => row.id === merged.anchor.id) ?? merged.anchor;
              return {
                status: "updated" as const,
                queuedMessages: compacted.map(toSilanQueuedMessage),
                queuedMessage: toSilanQueuedMessage(anchorRow),
              };
            }

            // sendNow
            if (!caller) return yield* new SilanAccessDeniedError({});
            yield* shared.resolveRunOwner(caller.sessionId);
            const rows = yield* listQueuedRows(sql, scope);
            const target =
              change.queuedMessageId !== undefined
                ? rows.find((row) => row.id === change.queuedMessageId)
                : rows[0];
            if (!target) {
              return yield* new SilanQueueError({ reason: "itemNotFound" });
            }
            yield* beforeStop;
            const stopped = yield* runs.stopActive(scope);
            for (const stoppedId of stopped.stoppedRunIds) {
              yield* outbox.retireRun(stoppedId);
            }
            stoppedRunIds = stopped.stoppedRunIds;
            yield* deleteQueuedRows(sql, scope, [target.id]);
            const remaining = yield* writePositions(
              sql,
              scope,
              rows.filter((row) => row.id !== target.id),
            );
            messageSequence = yield* eventSequence;
            const landed = yield* landMessageInConversation(
              owner,
              current,
              caller.sessionId,
              {
                content: target.content,
                ...(target.attachments ? { attachments: target.attachments } : {}),
                ...(target.clientMetadata ? { clientMetadata: target.clientMetadata } : {}),
                ...(target.preparedRun ? { preparedRun: target.preparedRun } : {}),
              },
              now,
              messageSequence,
            );
            queueSequence = yield* shared.nextScopeEventSequence(
              owner,
              landed.conversation.updatedAt,
            );
            return {
              status: "dispatched" as const,
              queuedMessages: remaining.map(toSilanQueuedMessage),
              conversation: landed.conversation,
              message: landed.message,
              ...(landed.runId === undefined ? {} : { runId: landed.runId }),
              ...(stopped.interruptedRun === undefined
                ? {}
                : { interruptedRun: stopped.interruptedRun }),
            };
          }),
        needsRunSync
          ? (commit) =>
              synchronizeCommit(
                (flush) => {
                  beforeStop = flush;
                  return commit;
                },
                () => stoppedRunIds,
              )
          : undefined,
        (prepared) =>
          prepared && prepared.claimedPaths.length > 0
            ? releaseConversationAttachments(attachmentServices, prepared.claimedPaths)
            : Effect.void,
      );

      if (!committed.replayed && pathsToReleaseAfterCommit.length > 0) {
        yield* releaseConversationAttachments(attachmentServices, pathsToReleaseAfterCommit);
      }

      return {
        ...committed,
        messageSequence: committed.replayed ? 0 : messageSequence,
        queueSequence: committed.replayed ? 0 : queueSequence,
      };
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const dispatchNextQueued = Effect.fn("SilanStore.dispatchNextQueued")(function* (
    scope: SilanRunScope,
  ) {
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          if (yield* runs.active(scope)) return undefined;
          const rows = yield* listQueuedRows(sql, scope);
          const head = rows[0];
          if (!head) return undefined;
          const authorized = yield* Effect.result(shared.resolveRunOwner(head.sessionId));
          if (Result.isFailure(authorized)) return undefined;
          const owner = authorized.success;
          if (
            owner.environmentId !== scope.environmentId ||
            owner.ownerScope !== scope.ownerScope
          ) {
            return undefined;
          }
          const current = yield* shared
            .readConversation(owner, scope.conversationId)
            .pipe(Effect.catchTags({ SilanConversationNotFoundError: () => Effect.undefined }));
          if (!current || current.lifecycle === "archived") return undefined;
          const now = DateTime.formatIso(yield* DateTime.now);
          yield* deleteQueuedRows(sql, scope, [head.id]);
          const remaining = yield* writePositions(sql, scope, rows.slice(1));
          const messageSequence = yield* shared.nextScopeEventSequence(owner, now);
          const landed = yield* landMessageInConversation(
            owner,
            current,
            head.sessionId,
            {
              content: head.content,
              ...(head.attachments ? { attachments: head.attachments } : {}),
              ...(head.clientMetadata ? { clientMetadata: head.clientMetadata } : {}),
              ...(head.preparedRun ? { preparedRun: head.preparedRun } : {}),
            },
            now,
            messageSequence,
          );
          const queueSequence = yield* shared.nextScopeEventSequence(
            owner,
            landed.conversation.updatedAt,
          );
          return {
            conversation: landed.conversation,
            message: landed.message,
            queuedMessages: remaining.map(toSilanQueuedMessage),
            ...(landed.runId === undefined ? {} : { runId: landed.runId }),
            messageSequence,
            queueSequence,
          };
        }),
      )
      .pipe(
        Effect.catchTags({
          SilanRunRequestError: () => Effect.undefined,
          SqlError: Effect.die,
        }),
      );
  });

  return {
    listQueue,
    mutateQueue,
    dispatchNextQueued,
  };
}
