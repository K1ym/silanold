import { type ChatAttachment } from "@t3tools/contracts";
import { SilanBot } from "@t3tools/contracts/silan/bots";
import {
  type SilanActorBot,
  type SilanBotId,
  type SilanConversation,
  type SilanConversationForkOrigin,
  SilanConversationId,
  type SilanConversationMessage,
  type SilanMessageClientMetadata,
  SilanMessageId,
  SilanRevision,
  type SilanRunId,
  type SilanSpaceId,
  type SilanSpaceMountId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanAccessDeniedError,
  type SilanAppendUserMessageInput,
  SilanAppendUserMessageResult,
  type SilanConversationNotFoundError,
  type SilanCreateConversationInput,
  SilanCreateConversationResult,
  type SilanEditAndResendLastMessageError,
  type SilanEditAndResendLastMessageInput,
  type SilanForkConversationInput,
  type SilanMutationError,
  SilanRevisionConflictError,
  SilanRunRequestError,
  type SilanSetConversationTitleInput,
  SilanSetConversationTitleResult,
  type SilanStopRunInput,
  SilanStopRunResult,
  SilanValidationError,
} from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlError from "effect/sql/SqlError";

import {
  claimConversationAttachments,
  releaseConversationAttachments,
} from "../SilanAttachments.ts";
import type { SilanMaterial, SilanRunScope } from "../SilanRunStore.ts";
import { makeConversationEditStore } from "./conversationEditStore.ts";
import {
  makeConversationQueueStore,
  type SilanConversationQueueStore,
} from "./conversationQueueStore.ts";
import {
  makeConversationReadStore,
  type SilanConversationReadStore,
} from "./conversationReadStore.ts";
import {
  decodeMessageRow,
  decodeNoteReference,
  decodeRunRequest,
  encodeAttachments,
  encodeClientMetadata,
  encodeProvenance,
  messageFingerprint,
  type Committed,
  type CommittedEditAndResend,
  type MessageRow,
  type PinNote,
  type PrepareRun,
  type SilanCaller,
  type SilanOwner,
  type SilanSharedStore,
  type SilanStoreDeps,
  type SynchronizeCommit,
  type UserMessage,
} from "./shared.ts";

const MAX_QUEUED_RUNS = 8;

const createReceiptJson = Schema.fromJsonString(SilanCreateConversationResult);
const stopReceiptJson = Schema.fromJsonString(SilanStopRunResult);
const titleReceiptJson = Schema.fromJsonString(SilanSetConversationTitleResult);
const appendReceiptJson = Schema.fromJsonString(SilanAppendUserMessageResult);
const decodeStoredBot = Schema.decodeUnknownOption(Schema.fromJsonString(SilanBot));

export interface SilanConversationStore
  extends SilanConversationReadStore, SilanConversationQueueStore {
  readonly readConversation: (
    owner: SilanOwner,
    id: SilanConversationId,
  ) => Effect.Effect<SilanConversation, SilanConversationNotFoundError>;
  readonly forkConversation: (
    caller: SilanCaller,
    input: SilanForkConversationInput,
    copyReferences: (
      scope: SilanRunScope,
      forkId: SilanConversationId,
      ordinal: number,
    ) => Effect.Effect<void>,
  ) => Effect.Effect<Committed<SilanCreateConversationResult>, SilanMutationError>;
  readonly createConversation: (
    caller: SilanCaller,
    input: SilanCreateConversationInput,
    prepareRun: PrepareRun,
    pinNote: PinNote,
  ) => Effect.Effect<Committed<SilanCreateConversationResult>, SilanMutationError>;
  readonly appendUserMessage: (
    caller: SilanCaller,
    input: SilanAppendUserMessageInput,
    prepareRun: PrepareRun,
    pinNote: PinNote,
    synchronizeCommit: SynchronizeCommit,
  ) => Effect.Effect<Committed<SilanAppendUserMessageResult>, SilanMutationError>;
  readonly editAndResendLastMessage: (
    caller: SilanCaller,
    input: SilanEditAndResendLastMessageInput,
    prepareRun: PrepareRun,
    pinNote: PinNote,
    synchronizeCommit: SynchronizeCommit,
  ) => Effect.Effect<CommittedEditAndResend, SilanEditAndResendLastMessageError>;
  readonly stopRun: (
    caller: SilanCaller,
    input: SilanStopRunInput,
    beforeStop: Effect.Effect<void, SqlError.SqlError>,
  ) => Effect.Effect<Committed<SilanStopRunResult>, SilanMutationError>;
  readonly setConversationTitle: (
    owner: SilanOwner,
    input: SilanSetConversationTitleInput,
    actor: "client" | "silan",
  ) => Effect.Effect<Committed<SilanSetConversationTitleResult>, SilanMutationError>;
  readonly shouldAutoTitle: (scope: SilanRunScope) => Effect.Effect<boolean>;
}

export interface SilanConversationSpaceHelpers {
  readonly ensureSpaceExists: (
    owner: SilanOwner,
    spaceId: SilanSpaceId | null | undefined,
  ) => Effect.Effect<void, SilanValidationError | SqlError.SqlError>;
  readonly ensureSpaceMountBelongsToSpace: (
    owner: SilanOwner,
    spaceId: SilanSpaceId | null | undefined,
    mountId: SilanSpaceMountId | null | undefined,
  ) => Effect.Effect<void, SilanValidationError | SqlError.SqlError>;
}

export function makeConversationStore(
  deps: SilanStoreDeps,
  shared: SilanSharedStore,
  spaceHelpers: SilanConversationSpaceHelpers,
): SilanConversationStore {
  const { sql, runs, outbox, random, attachmentServices } = deps;
  const readStore = makeConversationReadStore(deps, shared);

  const prepare = Effect.fn("SilanStore.prepare")(function* (
    owner: SilanOwner,
    conversationId: SilanConversationId,
    existingConversationId: SilanConversationId | undefined,
    message: UserMessage | undefined,
    prepareRun: PrepareRun,
  ) {
    if (!message) return undefined;
    const hasAttachments = (message.attachments?.length ?? 0) > 0;
    if (!message.runRequest && !hasAttachments) return undefined;
    const claimed = yield* claimConversationAttachments(
      attachmentServices,
      conversationId,
      message.attachments,
    );
    if (!message.runRequest) {
      return {
        attachments: claimed.attachments,
        claimedPaths: claimed.claimedPaths,
        run: undefined,
      };
    }
    const preparedRun = yield* Effect.gen(function* () {
      const request = decodeRunRequest(message.runRequest);
      if (Option.isNone(request)) {
        return yield* new SilanRunRequestError({ reason: "invalidMaterials" });
      }
      const epoch = yield* shared.readEpoch(owner);
      const references: SilanMaterial[] = [];
      for (const reference of request.value.materialReferences ?? []) {
        if (!existingConversationId) {
          return yield* new SilanRunRequestError({ reason: "invalidMaterials" });
        }
        const runScope = { ...owner, conversationId: existingConversationId };
        const found = yield* runs
          .referenceMaterial(runScope, epoch, reference)
          .pipe(Effect.mapError(() => new SilanRunRequestError({ reason: "invalidMaterials" })));
        if (
          !found ||
          !(yield* readStore.readRunInputInternal(runScope, found.inputMessageId)) ||
          references.some(({ materialId }) => materialId === found.material.materialId)
        ) {
          return yield* new SilanRunRequestError({ reason: "invalidMaterials" });
        }
        references.push(found.material);
      }
      return {
        materials: yield* prepareRun(request.value, references, claimed.attachments),
        referenceEpoch: references.length > 0 ? epoch : undefined,
        ...(request.value.model === undefined ? {} : { model: request.value.model }),
        ...(request.value.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: request.value.reasoningEffort }),
      };
    }).pipe(
      Effect.onError(() =>
        releaseConversationAttachments(attachmentServices, claimed.claimedPaths),
      ),
    );
    return {
      attachments: claimed.attachments,
      claimedPaths: claimed.claimedPaths,
      run: preparedRun,
    };
  });

  const resolveRunActorBot = Effect.fn("SilanStore.resolveRunActorBot")(function* (
    owner: SilanOwner,
    conversation: SilanConversation,
    botMentions?: ReadonlyArray<SilanBotId>,
  ): Effect.fn.Return<SilanActorBot | undefined, SilanRunRequestError | SqlError.SqlError> {
    if (conversation.kind === "botDirect" && conversation.botId) {
      const [row] = yield* sql<{ readonly botJson: string }>`
        SELECT bot_json AS botJson FROM silan_bots
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND bot_id = ${conversation.botId}
        LIMIT 1
      `;
      const decoded = row ? decodeStoredBot(row.botJson) : Option.none();
      if (
        Option.isNone(decoded) ||
        decoded.value.lifecycle !== "active" ||
        decoded.value.holds.length > 0 ||
        decoded.value.defaultRunner.kind !== "silanModel"
      ) {
        return yield* new SilanRunRequestError({ reason: "unconfigured" });
      }
      return { botId: decoded.value.id, name: decoded.value.name };
    }
    if ((conversation.kind ?? "main") !== "main" || !botMentions || botMentions.length === 0) {
      return undefined;
    }
    const uniqueIds = [...new Set(botMentions)].slice(0, 3);
    const rows = yield* sql<{ readonly botId: string; readonly botJson: string }>`
      SELECT bot_id AS botId, bot_json AS botJson FROM silan_bots
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND bot_id IN ${sql.in(uniqueIds)}
    `;
    const byId = new Map(rows.map((row) => [row.botId, row.botJson]));
    for (const botId of uniqueIds) {
      const raw = byId.get(botId);
      if (!raw) continue;
      const decoded = decodeStoredBot(raw);
      if (Option.isNone(decoded)) continue;
      const bot = decoded.value;
      if (
        bot.lifecycle !== "active" ||
        bot.holds.length > 0 ||
        bot.defaultRunner.kind !== "silanModel"
      ) {
        continue;
      }
      if (
        bot.tenancy === "temporary" &&
        bot.spaceId != null &&
        bot.spaceId !== (conversation.spaceId ?? null)
      ) {
        continue;
      }
      return { botId: bot.id, name: bot.name };
    }
    return undefined;
  });

  const queueRun = Effect.fn("SilanStore.queueRun")(function* (
    owner: SilanOwner,
    caller: SilanCaller,
    message: SilanConversationMessage,
    prepared: NonNullable<Effect.Success<ReturnType<typeof prepare>>>["run"] | undefined,
    steeringRunId?: SilanRunId,
    actorBot?: SilanActorBot,
  ) {
    if (!prepared) return {};
    if (!caller) return yield* new SilanAccessDeniedError({});
    yield* shared.resolveRunOwner(caller.sessionId);
    const epoch = yield* shared.readEpoch(owner);
    if (prepared.referenceEpoch !== undefined && prepared.referenceEpoch !== epoch) {
      return yield* new SilanRunRequestError({ reason: "invalidMaterials" });
    }
    const overrides =
      prepared.model !== undefined || prepared.reasoningEffort !== undefined
        ? {
            ...(prepared.model === undefined ? {} : { model: prepared.model }),
            ...(prepared.reasoningEffort === undefined
              ? {}
              : { reasoningEffort: prepared.reasoningEffort }),
          }
        : undefined;
    const id = yield* runs.insert(
      message,
      caller.sessionId,
      epoch,
      prepared.materials,
      steeringRunId,
      overrides,
      actorBot,
    );
    yield* outbox.enqueue("foreground", id, id);
    return { runId: id };
  });

  const insertCommittedMessage = Effect.fn("SilanStore.insertCommittedMessage")(function* (
    owner: SilanOwner,
    conversation: SilanConversation,
    content: string,
    attachments: ReadonlyArray<ChatAttachment> | undefined,
    clientMetadata: typeof SilanMessageClientMetadata.Type | undefined,
    now: string,
    sequence: number,
    provenance?: SilanConversationMessage["provenance"],
  ) {
    const message: SilanConversationMessage = {
      content,
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
      ...(clientMetadata ? { clientMetadata } : {}),
      ...(provenance ? { provenance } : {}),
      id: SilanMessageId.make(yield* random.uuidV4()),
      conversationId: conversation.id,
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      authorPrincipalId: owner.principalId,
      kind: "user",
      ordinal: conversation.messageCount,
      lifecycle: "active",
      revision: SilanRevision.make(1),
      createdAt: now,
      updatedAt: now,
    };
    const encodedProvenance = provenance ? encodeProvenance(provenance) : null;
    if (message.attachments && message.attachments.length > 0) {
      yield* sql`
        INSERT INTO silan_conversation_messages (
          environment_id, owner_scope, conversation_id, message_id, author_principal_id,
          kind, ordinal, sequence, content, attachments_json, client_metadata_json, lifecycle,
          revision, created_at, updated_at, provenance_json
        ) VALUES (
          ${message.environmentId}, ${message.ownerScope}, ${message.conversationId}, ${message.id},
          ${message.authorPrincipalId}, ${message.kind}, ${message.ordinal}, ${sequence}, ${message.content},
          ${encodeAttachments(message.attachments)},
          ${message.clientMetadata ? encodeClientMetadata(message.clientMetadata) : null},
          ${message.lifecycle}, ${message.revision}, ${now}, ${now}, ${encodedProvenance}
        )
      `;
    } else {
      yield* sql`
        INSERT INTO silan_conversation_messages (
          environment_id, owner_scope, conversation_id, message_id, author_principal_id,
          kind, ordinal, sequence, content, client_metadata_json, lifecycle, revision, created_at, updated_at,
          provenance_json
        ) VALUES (
          ${message.environmentId}, ${message.ownerScope}, ${message.conversationId}, ${message.id},
          ${message.authorPrincipalId}, ${message.kind}, ${message.ordinal}, ${sequence}, ${message.content},
          ${message.clientMetadata ? encodeClientMetadata(message.clientMetadata) : null},
          ${message.lifecycle}, ${message.revision}, ${now}, ${now}, ${encodedProvenance}
        )
      `;
    }
    return message;
  });

  const pinMessageClientMetadata = Effect.fn("SilanStore.pinMessageClientMetadata")(function* (
    owner: SilanOwner,
    input: Pick<UserMessage, "clientMetadata" | "noteReference" | "botMentions">,
    pinNote: PinNote,
  ) {
    const reference = input.noteReference;
    const revision =
      reference && Option.isSome(decodeNoteReference(reference))
        ? yield* pinNote(owner, reference)
        : undefined;
    if (reference && !revision) {
      return yield* new SilanValidationError({ reason: "invalidNoteReference" });
    }
    const botMentions =
      input.botMentions && input.botMentions.length > 0
        ? [...new Set(input.botMentions)].slice(0, 3)
        : undefined;
    return input.clientMetadata || revision || botMentions
      ? {
          ...(input.clientMetadata?.clientMessageId
            ? { clientMessageId: input.clientMetadata.clientMessageId }
            : {}),
          ...(input.clientMetadata?.surface ? { surface: input.clientMetadata.surface } : {}),
          ...(input.clientMetadata?.timeZone ? { timeZone: input.clientMetadata.timeZone } : {}),
          ...(input.clientMetadata?.uiLocale ? { uiLocale: input.clientMetadata.uiLocale } : {}),
          ...(reference && revision ? { noteReference: { ...reference, revision } } : {}),
          ...(botMentions ? { botMentions } : {}),
        }
      : undefined;
  });

  const insertMessage = Effect.fn("SilanStore.insertMessage")(function* (
    owner: SilanOwner,
    conversation: SilanConversation,
    input: UserMessage,
    attachments: ReadonlyArray<ChatAttachment> | undefined,
    pinNote: PinNote,
    now: string,
    sequence: number,
    provenance?: SilanConversationMessage["provenance"],
  ) {
    const clientMetadata = yield* pinMessageClientMetadata(owner, input, pinNote);
    return yield* insertCommittedMessage(
      owner,
      conversation,
      input.content,
      attachments,
      clientMetadata,
      now,
      sequence,
      provenance,
    );
  });

  const editStore = makeConversationEditStore(deps, shared, {
    prepare,
    insertMessage,
    queueRun,
    resolveRunActorBot,
  });

  const queueStore = makeConversationQueueStore(deps, shared, {
    readRunInput: readStore.readRunInputInternal,
    insertCommittedMessage,
    pinMessageClientMetadata,
  });

  const forkConversation = Effect.fn("SilanStore.forkConversation")(
    function* (
      caller: SilanCaller,
      input: SilanForkConversationInput,
      copyReferences: (
        scope: SilanRunScope,
        forkId: SilanConversationId,
        ordinal: number,
      ) => Effect.Effect<void>,
    ) {
      const owner = yield* shared.resolveOwnerPrincipal(caller);
      yield* shared.validateWellFormed([input.commandId, input.conversationId, input.messageId]);
      return yield* shared.withReceipt(
        owner,
        shared.resolveOwnerPrincipal(caller),
        "forkConversation",
        input.commandId,
        [input.conversationId, input.messageId, input.includeReply ?? false],
        createReceiptJson,
        (result) => result.conversation.revision,
        undefined,
        (now, eventSequence) =>
          Effect.gen(function* () {
            const source = yield* shared.readConversation(owner, input.conversationId);
            const scope = { ...owner, conversationId: source.id };
            const anchor = yield* readStore.public.readMessageEvidence(scope, input.messageId);
            if (!anchor) return yield* new SilanValidationError({ reason: "messageNotFound" });
            const boundary = yield* runs.forkBoundary(scope, input.messageId);
            if (input.includeReply && !boundary) {
              return yield* new SilanValidationError({ reason: "runNotFound" });
            }
            const ordinal = input.includeReply ? boundary!.ordinal : anchor.ordinal;
            const sequence = yield* eventSequence;
            const id = SilanConversationId.make(yield* random.uuidV4());
            const [page] = yield* sql<{ count: number; last: string }>`
            SELECT count(*) AS count, max(created_at) AS last FROM silan_conversation_messages
            WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
              AND conversation_id = ${source.id} AND lifecycle = 'active' AND ordinal <= ${ordinal}
          `;
            const inheritedMountId =
              source.spaceId && source.mountId
                ? (yield* sql`
                    SELECT 1 FROM silan_space_mounts
                    WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
                      AND space_id = ${source.spaceId} AND mount_id = ${source.mountId}
                    LIMIT 1
                  `).length > 0
                  ? source.mountId
                  : null
                : null;
            const forkedFrom: SilanConversationForkOrigin = {
              conversationId: source.id,
              messageId: input.messageId,
              ...(input.includeReply && boundary ? { runId: boundary.runId } : {}),
            };
            const conversation: SilanConversation = {
              environmentId: owner.environmentId,
              ownerScope: owner.ownerScope,
              id,
              spaceId: source.spaceId ?? null,
              mountId: inheritedMountId,
              forkedFrom,
              forkOriginSummary:
                source.createdByPrincipalId === owner.principalId
                  ? {
                      status: source.lifecycle,
                      title: source.title,
                      spaceId: source.spaceId ?? null,
                    }
                  : {
                      status: "inaccessible",
                      title: null,
                      spaceId: null,
                    },
              createdByPrincipalId: owner.principalId,
              title: source.title,
              lifecycle: "active",
              revision: SilanRevision.make(1),
              messageCount: page!.count,
              lastMessageAt: page!.last,
              createdAt: now,
              updatedAt: now,
            };
            yield* sql`
            INSERT INTO silan_conversations (
              environment_id, owner_scope, conversation_id, space_id, mount_id,
              forked_from_conversation_id, forked_from_message_id, forked_from_run_id,
              created_by_principal_id, title, lifecycle,
              revision, message_count, last_message_at, created_sequence, created_at, updated_at
            ) VALUES (
              ${owner.environmentId}, ${owner.ownerScope}, ${id}, ${conversation.spaceId ?? null},
              ${conversation.mountId ?? null},
              ${forkedFrom.conversationId}, ${forkedFrom.messageId ?? null}, ${forkedFrom.runId ?? null},
              ${owner.principalId},
              ${conversation.title}, 'active', 1, ${conversation.messageCount},
              ${conversation.lastMessageAt}, ${sequence}, ${now}, ${now}
            )
          `;
            yield* sql`
            INSERT INTO silan_conversation_messages (
              environment_id, owner_scope, conversation_id, message_id, author_principal_id,
              kind, ordinal, sequence, content, attachments_json, lifecycle, revision, created_at, updated_at
            ) SELECT environment_id, owner_scope, ${id}, lower(hex(randomblob(16))), author_principal_id,
              kind, row_number() OVER (ORDER BY ordinal), ${sequence}, content, attachments_json, 'active', 1, created_at, ${now}
            FROM silan_conversation_messages
            WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
              AND conversation_id = ${source.id} AND lifecycle = 'active' AND ordinal <= ${ordinal}
          `;
            yield* runs.copyForkDialogue(scope, id, ordinal, input.includeReply ?? false);
            yield* copyReferences(scope, id, ordinal);
            return { conversation };
          }),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const createConversation = Effect.fn("SilanStore.createConversation")(
    function* (
      caller: SilanCaller,
      input: SilanCreateConversationInput,
      prepareRun: PrepareRun,
      pinNote: PinNote,
    ) {
      const owner = yield* shared.resolveOwnerPrincipal(caller);
      yield* shared.validateWellFormed([
        input.commandId,
        input.conversationId,
        input.spaceId ?? undefined,
        input.mountId ?? undefined,
        input.title,
        input.initialMessage?.content,
        input.initialMessage?.clientMetadata?.clientMessageId,
      ]);
      if (
        input.initialMessage &&
        !/\S/u.test(input.initialMessage.content) &&
        !(input.initialMessage.attachments && input.initialMessage.attachments.length > 0)
      ) {
        return yield* new SilanValidationError({ reason: "invalidAttachments" });
      }
      const conversationId =
        input.conversationId ?? SilanConversationId.make(yield* random.uuidV4());
      return yield* shared.withReceipt(
        owner,
        shared.resolveOwnerPrincipal(caller),
        "createConversation",
        input.commandId,
        [
          input.conversationId,
          input.title,
          input.initialMessage && messageFingerprint(input.initialMessage),
          ...(input.spaceId === undefined ? [] : [["space", input.spaceId]]),
          ...(input.mountId === undefined ? [] : [["mount", input.mountId]]),
        ],
        createReceiptJson,
        (result) => result.conversation.revision,
        prepare(owner, conversationId, undefined, input.initialMessage, prepareRun),
        (now, eventSequence, prepared) =>
          Effect.gen(function* () {
            yield* spaceHelpers.ensureSpaceExists(owner, input.spaceId);
            yield* spaceHelpers.ensureSpaceMountBelongsToSpace(owner, input.spaceId, input.mountId);
            const sequence = yield* eventSequence;
            const conversation: SilanConversation = {
              id: conversationId,
              environmentId: owner.environmentId,
              ownerScope: owner.ownerScope,
              spaceId: input.spaceId ?? null,
              mountId: input.mountId ?? null,
              forkedFrom: null,
              createdByPrincipalId: owner.principalId,
              title: input.title ?? null,
              lifecycle: "active",
              revision: SilanRevision.make(1),
              messageCount: input.initialMessage ? 1 : 0,
              lastMessageAt: input.initialMessage ? now : null,
              createdAt: now,
              updatedAt: now,
            };
            // Keep omitted space_id/mount_id out of the column list so pre-119/128 schema seeds still insert cleanly.
            const [inserted] =
              conversation.spaceId !== null && conversation.spaceId !== undefined
                ? conversation.mountId !== null && conversation.mountId !== undefined
                  ? yield* sql`
                      INSERT INTO silan_conversations (
                        environment_id, owner_scope, conversation_id, space_id, mount_id,
                        created_by_principal_id, title, lifecycle,
                        revision, message_count, last_message_at, created_sequence, created_at, updated_at
                      ) VALUES (
                        ${conversation.environmentId}, ${conversation.ownerScope}, ${conversation.id},
                        ${conversation.spaceId}, ${conversation.mountId},
                        ${conversation.createdByPrincipalId}, ${conversation.title}, ${conversation.lifecycle},
                        ${conversation.revision}, ${conversation.messageCount}, ${conversation.lastMessageAt},
                        ${sequence}, ${now}, ${now}
                      )
                      ON CONFLICT (environment_id, conversation_id) DO NOTHING
                      RETURNING conversation_id
                    `
                  : yield* sql`
                      INSERT INTO silan_conversations (
                        environment_id, owner_scope, conversation_id, space_id,
                        created_by_principal_id, title, lifecycle,
                        revision, message_count, last_message_at, created_sequence, created_at, updated_at
                      ) VALUES (
                        ${conversation.environmentId}, ${conversation.ownerScope}, ${conversation.id},
                        ${conversation.spaceId},
                        ${conversation.createdByPrincipalId}, ${conversation.title}, ${conversation.lifecycle},
                        ${conversation.revision}, ${conversation.messageCount}, ${conversation.lastMessageAt},
                        ${sequence}, ${now}, ${now}
                      )
                      ON CONFLICT (environment_id, conversation_id) DO NOTHING
                      RETURNING conversation_id
                    `
                : yield* sql`
                    INSERT INTO silan_conversations (
                      environment_id, owner_scope, conversation_id,
                      created_by_principal_id, title, lifecycle,
                      revision, message_count, last_message_at, created_sequence, created_at, updated_at
                    ) VALUES (
                      ${conversation.environmentId}, ${conversation.ownerScope}, ${conversation.id},
                      ${conversation.createdByPrincipalId}, ${conversation.title}, ${conversation.lifecycle},
                      ${conversation.revision}, ${conversation.messageCount}, ${conversation.lastMessageAt},
                      ${sequence}, ${now}, ${now}
                    )
                    ON CONFLICT (environment_id, conversation_id) DO NOTHING
                    RETURNING conversation_id
                  `;
            if (!inserted) return yield* new SilanValidationError({ reason: "conversationExists" });
            if (!input.initialMessage) return { conversation };
            const preparedMessage = yield* prepared;
            const message = yield* insertMessage(
              owner,
              conversation,
              input.initialMessage,
              preparedMessage?.attachments,
              pinNote,
              now,
              sequence,
            );
            const actorBot = preparedMessage?.run
              ? yield* resolveRunActorBot(owner, conversation, input.initialMessage.botMentions)
              : undefined;
            return {
              conversation,
              message,
              ...(yield* queueRun(
                owner,
                caller,
                message,
                preparedMessage?.run,
                undefined,
                actorBot,
              )),
            };
          }),
        undefined,
        (prepared) =>
          prepared
            ? releaseConversationAttachments(attachmentServices, prepared.claimedPaths)
            : Effect.void,
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const appendUserMessage = Effect.fn("SilanStore.appendUserMessage")(
    function* (
      caller: SilanCaller,
      input: SilanAppendUserMessageInput,
      prepareRun: PrepareRun,
      pinNote: PinNote,
      synchronizeCommit: SynchronizeCommit,
    ) {
      const owner = yield* shared.resolveOwnerPrincipal(caller);
      const continuation = "continueFromRunId" in input ? input.continueFromRunId : undefined;
      const userMessage = "content" in input ? input : undefined;
      yield* shared.validateWellFormed([
        input.commandId,
        input.conversationId,
        continuation,
        userMessage?.content,
        userMessage?.clientMetadata?.clientMessageId,
      ]);
      if (
        userMessage &&
        !/\S/u.test(userMessage.content) &&
        !(userMessage.attachments && userMessage.attachments.length > 0)
      ) {
        return yield* new SilanValidationError({ reason: "invalidAttachments" });
      }
      return yield* shared.withReceipt(
        owner,
        shared.resolveOwnerPrincipal(caller),
        "appendUserMessage",
        input.commandId,
        [
          input.conversationId,
          input.expectedRevision,
          userMessage ? messageFingerprint(userMessage) : ["continue", continuation],
        ],
        appendReceiptJson,
        (result) => result.conversation.revision,
        userMessage
          ? prepare(owner, input.conversationId, input.conversationId, userMessage, prepareRun)
          : undefined,
        (now, eventSequence, prepared) =>
          Effect.gen(function* () {
            const sequence = yield* eventSequence;
            const current = yield* shared.readConversation(owner, input.conversationId);
            if (current.revision !== input.expectedRevision) {
              return yield* new SilanRevisionConflictError({
                conversationId: current.id,
                expectedRevision: input.expectedRevision,
                actualRevision: current.revision,
              });
            }
            if (current.lifecycle === "archived") {
              return yield* new SilanValidationError({ reason: "conversationArchived" });
            }
            const scope = { ...owner, conversationId: current.id };
            if (continuation !== undefined && (yield* runs.active(scope))) {
              return yield* new SilanRunRequestError({ reason: "busy" });
            }
            const preparedMessage = yield* prepared;
            const runnable = preparedMessage?.run;
            const queue = runnable ? yield* runs.queueState(scope) : undefined;
            if (queue && queue.count >= MAX_QUEUED_RUNS) {
              return yield* new SilanRunRequestError({ reason: "busy" });
            }
            const updatedAt = now < current.updatedAt ? current.updatedAt : now;
            const conversation: SilanConversation = {
              ...current,
              revision: SilanRevision.make(current.revision + 1),
              messageCount: current.messageCount + (userMessage ? 1 : 0),
              lastMessageAt: userMessage ? updatedAt : current.lastMessageAt,
              updatedAt,
            };
            yield* sql`
          UPDATE silan_conversations
          SET revision = ${conversation.revision}, message_count = ${conversation.messageCount},
            last_message_at = ${conversation.lastMessageAt}, updated_at = ${updatedAt}
          WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
            AND conversation_id = ${conversation.id}
        `;
            if (continuation !== undefined) {
              if (!caller) return yield* new SilanAccessDeniedError({});
              yield* shared.resolveRunOwner(caller.sessionId);
              const epoch = yield* shared.readEpoch(owner);
              // Pending summary jobs reference the run ID that is about to change.
              yield* outbox.retireRun(continuation);
              const continued = yield* runs.requeue(scope, continuation, caller.sessionId, epoch);
              if (!continued) {
                return yield* new SilanRunRequestError({ reason: "invalidContinuation" });
              }
              const [row] = yield* sql<MessageRow>`
                SELECT ${shared.messageColumns} FROM silan_conversation_messages
                WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
                  AND conversation_id = ${scope.conversationId}
                  AND message_id = ${continued.inputMessageId} AND ordinal = ${current.messageCount}
                  AND lifecycle = 'active'
              `;
              if (!row) return yield* new SilanRunRequestError({ reason: "invalidContinuation" });
              yield* outbox.enqueue("foreground", continued.runId, continued.runId);
              return { conversation, message: decodeMessageRow(row), runId: continued.runId };
            }
            if (!userMessage) return yield* Effect.die("Missing Silan user message.");
            const inserted = yield* insertMessage(
              owner,
              conversation,
              userMessage,
              preparedMessage?.attachments,
              pinNote,
              updatedAt,
              sequence,
            );
            const steeringRunId = queue?.steeringRunId;
            const message = steeringRunId ? { ...inserted, steering: true as const } : inserted;
            const actorBot = runnable
              ? yield* resolveRunActorBot(owner, conversation, userMessage.botMentions)
              : undefined;
            return {
              conversation,
              message,
              ...(yield* queueRun(owner, caller, message, runnable, steeringRunId, actorBot)),
            };
          }),
        synchronizeCommit,
        (prepared) =>
          prepared
            ? releaseConversationAttachments(attachmentServices, prepared.claimedPaths)
            : Effect.void,
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const stopRun = Effect.fn("SilanStore.stopRun")(
    function* (
      caller: SilanCaller,
      input: SilanStopRunInput,
      beforeStop: Effect.Effect<void, SqlError.SqlError>,
    ) {
      const authorize = shared.resolveOwnerPrincipal(caller);
      const owner = yield* authorize;
      yield* shared.validateWellFormed([input.commandId, input.conversationId, input.runId]);
      return yield* shared.withReceipt(
        owner,
        authorize,
        "stopRun",
        input.commandId,
        [input.conversationId, input.runId],
        stopReceiptJson,
        (result) => result.conversation.revision,
        undefined,
        () =>
          Effect.gen(function* () {
            const conversation = yield* shared.readConversation(owner, input.conversationId);
            const scope = { ...owner, conversationId: conversation.id };
            yield* beforeStop;
            const stopped = yield* runs.stop(scope, input.runId);
            if (!stopped) return yield* new SilanValidationError({ reason: "runNotFound" });
            if (stopped.changed) yield* outbox.retireRun(input.runId);
            return { conversation, run: stopped.run };
          }),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const setConversationTitle = Effect.fn("SilanStore.setConversationTitle")(
    function* (
      owner: SilanOwner,
      input: SilanSetConversationTitleInput,
      actor: "client" | "silan",
    ) {
      yield* shared.validateWellFormed([input.commandId, input.conversationId, input.title]);
      return yield* shared.withReceipt(
        owner,
        Effect.void,
        "setConversationTitle",
        input.commandId,
        [
          input.conversationId,
          input.expectedRevision,
          input.title,
          ...(actor === "silan" ? [actor] : []),
        ],
        titleReceiptJson,
        (result) => result.conversation.revision,
        undefined,
        (now) =>
          Effect.gen(function* () {
            const current = yield* shared.readConversation(owner, input.conversationId);
            if (current.revision !== input.expectedRevision) {
              return yield* new SilanRevisionConflictError({
                conversationId: current.id,
                expectedRevision: input.expectedRevision,
                actualRevision: current.revision,
              });
            }
            if (current.lifecycle === "archived") {
              return yield* new SilanValidationError({ reason: "conversationArchived" });
            }
            if (actor === "silan") {
              const [custom] = yield* sql`
                SELECT 1 FROM silan_conversations
                WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
                  AND conversation_id = ${current.id} AND custom_title = 1
              `;
              if (custom) return yield* new SilanValidationError({ reason: "customTitle" });
            }
            const conversation = {
              ...current,
              title: input.title,
              revision: SilanRevision.make(current.revision + 1),
              updatedAt: now < current.updatedAt ? current.updatedAt : now,
            };
            yield* sql`
              UPDATE silan_conversations
              SET title = ${conversation.title}, custom_title = ${actor === "client" ? 1 : 0},
                revision = ${conversation.revision},
                updated_at = ${conversation.updatedAt}
              WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
                AND conversation_id = ${conversation.id}
            `;
            return { conversation };
          }),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const shouldAutoTitle = Effect.fn("SilanStore.shouldAutoTitle")(function* (scope: SilanRunScope) {
    const [row] = yield* sql<{ readonly eligible: number }>`
      SELECT (
        EXISTS (
          SELECT 1 FROM silan_conversations
          WHERE environment_id = ${scope.environmentId}
            AND owner_scope = ${scope.ownerScope}
            AND conversation_id = ${scope.conversationId}
            AND kind = 'main'
            AND lifecycle = 'active'
            AND title IS NULL
            AND custom_title = 0
        )
        AND (
          SELECT count(*) FROM silan_runs r
          JOIN silan_conversation_messages m
            ON m.environment_id = r.environment_id
            AND m.owner_scope = r.owner_scope
            AND m.conversation_id = r.conversation_id
            AND m.message_id = r.input_message_id
            AND m.lifecycle = 'active' AND m.origin = 'user'
          WHERE r.environment_id = ${scope.environmentId}
            AND r.owner_scope = ${scope.ownerScope}
            AND r.conversation_id = ${scope.conversationId}
            AND r.status = 'completed'
            AND r.steering_run_id IS NULL
        ) = 1
      ) AS eligible
    `.pipe(Effect.orDie);
    return row?.eligible === 1;
  });

  return {
    ...readStore.public,
    ...queueStore,
    readConversation: Effect.fn("SilanStore.requireConversation")(
      shared.readConversation,
      Effect.catchTags({ SqlError: Effect.die }),
    ),
    forkConversation,
    createConversation,
    appendUserMessage,
    editAndResendLastMessage: editStore.editAndResendLastMessage,
    stopRun,
    setConversationTitle,
    shouldAutoTitle,
  };
}
