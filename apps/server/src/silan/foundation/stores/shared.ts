import {
  type AuthSessionId,
  type ChatAttachment,
  type CommandId,
  type EnvironmentId,
} from "@t3tools/contracts";
import {
  SilanConversation,
  type SilanConversationId,
  SilanConversationMessage,
  SilanMessageAttachments,
  SilanMessageClientMetadata,
  SilanObjectRef,
  SilanPrincipalId,
  type SilanQueuedMessage,
  SilanRevision,
  type SilanRunId,
  SilanScopeContextEpoch,
  SilanScopeId,
  isWellFormedUnicode,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_OWNER_CLIENT_SCOPES,
  SILAN_PAGE_MAX_LIMIT,
  SilanAccessDeniedError,
  SilanCommandConflictError,
  SilanConversationNotFoundError,
  type SilanCreateConversationInput,
  type SilanCreateConversationResult,
  type SilanEditAndResendLastMessageResult,
  type SilanMutateQueueResult,
  type SilanOperation,
  SilanRunRequest,
  type SilanRunRequestError,
  SilanValidationError,
} from "@t3tools/contracts/silan/protocol";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Digest from "effect/crypto/Digest";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { AuthPairingLinks } from "../../ports/HostPort.ts";
import type { AuthSessions, EnvironmentAuth } from "../../ports/HostPort.ts";
import type { SilanAttachmentServices } from "../SilanAttachments.ts";
import { SilanJournalCommand, type SilanOutbox } from "../SilanOutbox.ts";
import type { SilanMaterial, SilanRunStore } from "../SilanRunStore.ts";

const principalId = SilanPrincipalId.make("local-owner");
const ownerScope = SilanScopeId.make("personal:local-owner");
const DEFAULT_PAGE_LIMIT = 30;
export const CURSOR_ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

export type SilanCaller = EnvironmentAuth.AuthenticatedSession | undefined;

export type SilanOwner = {
  readonly environmentId: EnvironmentId;
  readonly principalId: SilanPrincipalId;
  readonly ownerScope: SilanScopeId;
};

export interface SilanConversationSearchCursor {
  readonly activityAt: string;
  readonly conversationId: SilanConversationId;
}

export interface SilanFindConversationsInput {
  readonly query?: string;
  readonly exclude?: SilanConversationId;
  readonly limit?: number;
  readonly cursor?: SilanConversationSearchCursor;
}

export interface SilanFoundTurn {
  readonly user: string;
  readonly reply?: {
    readonly runId: SilanRunId;
    readonly status: string;
    readonly failure: string | null;
    readonly text: string;
  };
}

export interface SilanFoundConversation {
  readonly id: SilanConversationId;
  readonly title: string | null;
  readonly lastMessageAt: string | null;
  readonly messageCount: number;
  readonly turns: ReadonlyArray<SilanFoundTurn>;
  readonly materials: ReadonlyArray<{ readonly materialId: string; readonly name: string }>;
}

export interface SilanFindConversationsResult {
  readonly conversations: ReadonlyArray<SilanFoundConversation>;
  readonly nextCursor: SilanConversationSearchCursor | null;
}

export type Committed<A> = {
  readonly result: A;
  readonly replayed: boolean;
  readonly sequence: number;
};

export type SynchronizeQueueCommit = <E>(
  runCommit: (
    beforeStop: Effect.Effect<void, SqlError.SqlError>,
  ) => Effect.Effect<Committed<SilanMutateQueueResult>, E>,
  getStoppedRunIds: () => ReadonlyArray<SilanRunId>,
) => Effect.Effect<Committed<SilanMutateQueueResult>, E>;

export type CommittedQueueMutation = Committed<SilanMutateQueueResult> & {
  readonly messageSequence: number;
  readonly queueSequence: number;
};

export type CommittedEditAndResend = Committed<SilanEditAndResendLastMessageResult> & {
  readonly memorySequence: number;
};

export interface DispatchedQueuedMessage {
  readonly conversation: SilanConversation;
  readonly message: SilanConversationMessage;
  readonly queuedMessages: ReadonlyArray<SilanQueuedMessage>;
  readonly runId?: SilanRunId;
  readonly messageSequence: number;
  readonly queueSequence: number;
}

export type PrepareRun = (
  request: SilanRunRequest,
  references: ReadonlyArray<SilanMaterial>,
  attachments?: ReadonlyArray<ChatAttachment>,
) => Effect.Effect<ReadonlyArray<SilanMaterial>, SilanRunRequestError>;

export type UserMessage = NonNullable<SilanCreateConversationInput["initialMessage"]>;

export type PinNote = (
  owner: SilanOwner,
  reference: SilanObjectRef,
) => Effect.Effect<SilanRevision | undefined>;

export type SynchronizeCommit = <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E>;

export type MessageRow = {
  readonly attachmentsJson: string | null;
  readonly clientMetadataJson: string | null;
  readonly provenanceJson: string | null;
  readonly actorBotId: string | null;
  readonly actorBotName: string | null;
  readonly wasSteering: number;
};

export interface SilanStoreDeps {
  readonly sql: SqlClient.SqlClient;
  readonly runs: SilanRunStore["Service"];
  readonly outbox: SilanOutbox["Service"];
  readonly authSessions: AuthSessions.AuthSessionRepository["Service"];
  readonly environmentId: EnvironmentId;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly digest: Digest.Digest["Service"];
  readonly attachmentServices: SilanAttachmentServices;
}

export interface SilanSharedPublicStore {
  readonly resolveOwnerPrincipal: (
    caller: SilanCaller,
  ) => Effect.Effect<SilanOwner, SilanAccessDeniedError>;
  readonly resolveRunOwner: (
    sessionId: AuthSessionId,
  ) => Effect.Effect<SilanOwner, SilanAccessDeniedError>;
  readonly nextScopeEventSequence: (
    owner: SilanOwner,
    now: string,
  ) => Effect.Effect<number, SqlError.SqlError>;
  readonly readEpoch: (owner: SilanOwner) => Effect.Effect<SilanScopeContextEpoch>;
  readonly ensureScopeState: (owner: SilanOwner, now: string) => Effect.Effect<void>;
  readonly advanceEpoch: (owner: SilanOwner, now: string) => Effect.Effect<SilanScopeContextEpoch>;
  readonly readSnapshot: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  readonly readScopeStreamPosition: (caller: SilanCaller) => Effect.Effect<
    {
      readonly environmentId: EnvironmentId;
      readonly ownerScope: SilanScopeId;
      readonly sequence: number;
    },
    SilanAccessDeniedError
  >;
  readonly readScopeContextEpoch: (
    caller: SilanCaller,
  ) => Effect.Effect<SilanScopeContextEpoch, SilanAccessDeniedError>;
  readonly bumpScopeContextEpoch: (
    caller: SilanCaller,
  ) => Effect.Effect<SilanScopeContextEpoch, SilanAccessDeniedError>;
}

export const decodeNoteReference = Schema.decodeUnknownOption(SilanObjectRef, {
  onExcessProperty: "error",
});
export const decodeRunRequest = Schema.decodeUnknownOption(SilanRunRequest, {
  onExcessProperty: "error",
});
const conversationFromRow = Schema.decodeUnknownSync(SilanConversation);
const messageFromRow = Schema.decodeUnknownSync(SilanConversationMessage);
export const decodeRunMaterials = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Array(Schema.Struct({ materialId: Schema.String, name: Schema.String })),
  ),
);
const encodeFingerprint = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
export const encodeClientMetadata = Schema.encodeSync(
  Schema.fromJsonString(SilanMessageClientMetadata),
);
export const decodeClientMetadata = Schema.decodeSync(
  Schema.fromJsonString(SilanMessageClientMetadata),
);
export const encodeAttachments = Schema.encodeSync(Schema.fromJsonString(SilanMessageAttachments));
export const decodeAttachments = Schema.decodeSync(Schema.fromJsonString(SilanMessageAttachments));
export const encodeProvenance = Schema.encodeSync(
  Schema.fromJsonString(SilanConversation.fields.provenance.schema),
);
const decodeProvenance = Schema.decodeSync(
  Schema.fromJsonString(SilanConversation.fields.provenance.schema),
);

export type ConversationRow = {
  readonly kind?: "main" | "botDirect" | "group" | null;
  readonly botId?: string | null;
  readonly provenanceJson: string | null;
  readonly forkedFromConversationId: string | null;
  readonly forkedFromMessageId: string | null;
  readonly forkedFromRunId: string | null;
  readonly forkOriginStatus: "active" | "archived" | "deleted" | "inaccessible" | null;
  readonly forkOriginTitle: string | null;
  readonly forkOriginSpaceId: string | null;
};

export function decodeConversationRow(row: ConversationRow) {
  const {
    kind,
    botId,
    provenanceJson,
    forkedFromConversationId,
    forkedFromMessageId,
    forkedFromRunId,
    forkOriginStatus,
    forkOriginTitle,
    forkOriginSpaceId,
    ...rest
  } = row;
  return conversationFromRow({
    ...rest,
    ...(kind && kind !== "main" ? { kind } : {}),
    ...(botId ? { botId } : {}),
    ...(provenanceJson === null ? {} : { provenance: decodeProvenance(provenanceJson) }),
    forkedFrom:
      forkedFromConversationId === null
        ? null
        : {
            conversationId: forkedFromConversationId,
            ...(forkedFromMessageId === null ? {} : { messageId: forkedFromMessageId }),
            ...(forkedFromRunId === null ? {} : { runId: forkedFromRunId }),
          },
    ...(forkedFromConversationId === null || forkOriginStatus === null
      ? {}
      : {
          forkOriginSummary: {
            status: forkOriginStatus,
            title: forkOriginTitle,
            spaceId: forkOriginSpaceId,
          },
        }),
  });
}

export function decodeMessageRow(row: MessageRow) {
  const { actorBotId, actorBotName, ...rest } = row;
  return messageFromRow({
    ...rest,
    ...(row.attachmentsJson === null
      ? {}
      : { attachments: decodeAttachments(row.attachmentsJson) }),
    ...(row.clientMetadataJson === null
      ? {}
      : { clientMetadata: decodeClientMetadata(row.clientMetadataJson) }),
    ...(row.provenanceJson === null ? {} : { provenance: decodeProvenance(row.provenanceJson) }),
    ...(actorBotId && actorBotName ? { actorBot: { botId: actorBotId, name: actorBotName } } : {}),
    ...(row.wasSteering ? { steering: true } : {}),
  });
}

export function messageFingerprint(message: UserMessage) {
  const metadata = message.clientMetadata;
  const legacy = [
    message.content,
    metadata && [metadata.clientMessageId, metadata.surface],
    ...(message.noteReference
      ? [["note", message.noteReference.objectId, message.noteReference.blockIds]]
      : []),
    ...(message.botMentions?.length ? [["botMentions", message.botMentions]] : []),
    ...(message.attachments?.length
      ? [
          [
            "attachments",
            message.attachments.map(({ id, type, name, mimeType, sizeBytes }) => [
              id,
              type,
              name,
              mimeType,
              sizeBytes,
            ]),
          ],
        ]
      : []),
  ];
  if (!message.runRequest) return legacy;
  const { materials, workspaceFiles, materialReferences } = message.runRequest;
  const run = ["generate", materials.map(({ name, text }) => [name, text])];
  if (!workspaceFiles?.length && !materialReferences?.length) return [...legacy, run];
  return [
    ...legacy,
    [
      ...run,
      [
        workspaceFiles?.map(({ directory, relativePath }) => [directory, relativePath]) ?? [],
        materialReferences?.map(({ runId, materialId, revision }) => [
          runId,
          materialId,
          revision,
        ]) ?? [],
      ],
    ],
  ];
}

function isRestrictedSubject(subject: string) {
  return (
    subject === "mcp-client" ||
    subject.startsWith(AuthPairingLinks.MCP_APPROVAL_SUBJECT_PREFIX) ||
    subject.startsWith(AuthPairingLinks.PEER_LINK_PAIRING_SUBJECT_PREFIX)
  );
}

function hasOwnerScopes(scopes: ReadonlyArray<string>) {
  return SILAN_OWNER_CLIENT_SCOPES.every((scope) => scopes.includes(scope));
}

export function makeSharedStore(deps: SilanStoreDeps) {
  const { sql, authSessions, environmentId, digest } = deps;
  const encoder = new TextEncoder();

  const conversationFromClause = sql`
    silan_conversations c
    LEFT JOIN silan_conversations origin
      ON origin.environment_id = c.environment_id
      AND origin.conversation_id = c.forked_from_conversation_id
  `;

  const conversationColumns = sql`
    c.environment_id AS environmentId, c.owner_scope AS ownerScope, c.conversation_id AS id,
    c.kind AS kind, c.bot_id AS botId,
    c.space_id AS spaceId, c.mount_id AS mountId,
    c.forked_from_conversation_id AS forkedFromConversationId,
    c.forked_from_message_id AS forkedFromMessageId,
    c.forked_from_run_id AS forkedFromRunId,
    CASE
      WHEN c.forked_from_conversation_id IS NULL THEN NULL
      WHEN origin.conversation_id IS NULL THEN 'deleted'
      WHEN origin.owner_scope <> c.owner_scope
        OR origin.created_by_principal_id <> c.created_by_principal_id
      THEN 'inaccessible'
      WHEN origin.lifecycle = 'archived' THEN 'archived'
      ELSE 'active'
    END AS forkOriginStatus,
    CASE
      WHEN origin.conversation_id IS NOT NULL
        AND origin.owner_scope = c.owner_scope
        AND origin.created_by_principal_id = c.created_by_principal_id
      THEN origin.title
      ELSE NULL
    END AS forkOriginTitle,
    CASE
      WHEN origin.conversation_id IS NOT NULL
        AND origin.owner_scope = c.owner_scope
        AND origin.created_by_principal_id = c.created_by_principal_id
      THEN origin.space_id
      ELSE NULL
    END AS forkOriginSpaceId,
    c.created_by_principal_id AS createdByPrincipalId, c.title AS title,
    c.lifecycle AS lifecycle, c.revision AS revision, c.message_count AS messageCount,
    c.last_message_at AS lastMessageAt, c.created_at AS createdAt, c.updated_at AS updatedAt,
    c.provenance_json AS provenanceJson
  `;

  const messageColumns = sql`
    environment_id AS environmentId, owner_scope AS ownerScope, conversation_id AS conversationId,
    message_id AS id, author_principal_id AS authorPrincipalId, kind, ordinal, content, lifecycle,
    revision, created_at AS createdAt, updated_at AS updatedAt,
    attachments_json AS attachmentsJson,
    client_metadata_json AS clientMetadataJson, provenance_json AS provenanceJson,
    actor_bot_id AS actorBotId, actor_bot_name AS actorBotName,
    EXISTS (
      SELECT 1 FROM silan_runs r
      WHERE r.environment_id = silan_conversation_messages.environment_id
        AND r.conversation_id = silan_conversation_messages.conversation_id
        AND r.input_message_id = silan_conversation_messages.message_id
        AND r.steering_run_id IS NOT NULL
    ) AS wasSteering
  `;

  const checkSession = Effect.fn("SilanStore.checkSession")(function* (
    session: AuthSessions.AuthSessionRecord,
  ) {
    const now = yield* DateTime.now;
    if (
      session.revokedAt !== null ||
      DateTime.toEpochMillis(session.expiresAt) <= DateTime.toEpochMillis(now) ||
      isRestrictedSubject(session.subject) ||
      !hasOwnerScopes(session.scopes)
    )
      return yield* new SilanAccessDeniedError({});
  });

  const resolveRunOwner = Effect.fn("SilanStore.resolveRunOwner")(function* (
    sessionId: AuthSessionId,
  ) {
    const persisted = yield* authSessions.getById({ sessionId }).pipe(Effect.orDie);
    if (Option.isNone(persisted)) return yield* new SilanAccessDeniedError({});
    yield* checkSession(persisted.value);
    return { environmentId, principalId, ownerScope };
  });

  const resolveOwnerPrincipal = Effect.fn("SilanStore.resolveOwnerPrincipal")(function* (
    caller: SilanCaller,
  ) {
    if (
      !caller ||
      caller.peerLink === true ||
      isRestrictedSubject(caller.subject) ||
      !hasOwnerScopes(caller.scopes)
    ) {
      return yield* new SilanAccessDeniedError({});
    }
    return yield* resolveRunOwner(caller.sessionId);
  });

  const readEpoch = Effect.fn("SilanStore.readEpoch")(function* (
    owner: Pick<SilanOwner, "environmentId" | "ownerScope">,
  ) {
    const [row] = yield* sql<{ readonly epoch: number }>`
      SELECT scope_context_epoch AS epoch FROM silan_scope_states
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
    `.pipe(Effect.orDie);
    return SilanScopeContextEpoch.make(row?.epoch ?? 0);
  });

  const validateWellFormed = Effect.fn("SilanStore.validateWellFormed")(function* (
    values: ReadonlyArray<string | undefined>,
  ) {
    if (values.some((value) => value !== undefined && !isWellFormedUnicode(value))) {
      return yield* new SilanValidationError({ reason: "invalidUnicode" });
    }
  });

  const readSequence = Effect.fn("SilanStore.readSequence")(function* (owner: SilanOwner) {
    const [row] = yield* sql<{ readonly sequence: number }>`
      SELECT event_sequence AS sequence FROM silan_scope_states
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
    `;
    return row?.sequence ?? 0;
  });

  const nextScopeEventSequence = Effect.fn("SilanStore.nextScopeEventSequence")(function* (
    owner: SilanOwner,
    now: string,
  ) {
    const [row] = yield* sql<{ readonly sequence: number }>`
      INSERT INTO silan_scope_states (
        environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
      ) VALUES (${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId}, 0, 1, ${now}, ${now})
      ON CONFLICT (environment_id, owner_scope) DO UPDATE
      SET event_sequence = event_sequence + 1, updated_at = max(updated_at, excluded.updated_at)
      RETURNING event_sequence AS sequence
    `;
    if (!row) return yield* Effect.die(new Error("Silan scope sequence update returned no row."));
    return row.sequence;
  });

  const readConversation = Effect.fn("SilanStore.readConversation")(function* (
    owner: SilanOwner,
    conversationId: SilanConversationId,
  ) {
    const [row] = yield* sql<ConversationRow>`
      SELECT ${conversationColumns} FROM ${conversationFromClause}
      WHERE c.environment_id = ${owner.environmentId} AND c.owner_scope = ${owner.ownerScope}
        AND c.conversation_id = ${conversationId}
    `;
    if (!row) return yield* new SilanConversationNotFoundError({ conversationId });
    return decodeConversationRow(row);
  });

  const withReceipt = Effect.fn("SilanStore.withReceipt")(function* <
    A extends Pick<SilanCreateConversationResult, "receipt">,
    E,
    P,
    PE,
  >(
    owner: SilanOwner,
    authorize: Effect.Effect<unknown, SilanAccessDeniedError>,
    operation: SilanOperation,
    commandId: CommandId,
    fingerprint: ReadonlyArray<unknown>,
    codec: Schema.Codec<A, string>,
    revisionOf: (result: Omit<A, "receipt">) => SilanRevision,
    prepareMutation: Effect.Effect<P, PE> | undefined,
    mutate: (
      now: string,
      eventSequence: Effect.Effect<number, SqlError.SqlError>,
      prepared: Effect.Effect<P | undefined, PE>,
    ) => Effect.Effect<Omit<A, "receipt"> & { readonly unchanged?: true }, E>,
    synchronizeCommit?: <E2>(
      effect: Effect.Effect<Committed<A>, E2>,
    ) => Effect.Effect<Committed<A>, E2>,
    onPrepareAbandoned?: (prepared: P) => Effect.Effect<void>,
  ) {
    const payload = yield* encodeFingerprint(fingerprint).pipe(Effect.orDie);
    const payloadDigest = yield* digest.digestHex(Digest.sha256, encoder.encode(payload));

    const readReceipt = Effect.gen(function* () {
      const [existing] = yield* sql<{
        readonly operation: string;
        readonly payloadDigest: string;
        readonly result: string;
      }>`
        SELECT operation, payload_digest AS payloadDigest, result_json AS result
        FROM silan_command_receipts
        WHERE environment_id = ${owner.environmentId} AND principal_id = ${owner.principalId}
          AND target_scope = ${owner.ownerScope} AND command_id = ${commandId}
      `;
      if (!existing) return undefined;
      if (existing.operation !== operation || existing.payloadDigest !== payloadDigest) {
        return yield* new SilanCommandConflictError({ commandId });
      }
      const result = yield* Schema.decodeEffect(codec)(existing.result).pipe(Effect.orDie);
      return { result, replayed: true, sequence: 0 };
    });
    let prepared: Effect.Effect<P | undefined, PE> = Effect.undefined;
    let preparedValue: P | undefined;
    if (prepareMutation) {
      const existing = yield* NodeSqliteClient.readOnly(
        sql.withTransaction(authorize.pipe(Effect.andThen(readReceipt))),
      );
      if (existing) return existing;
      const outcome = yield* Effect.result(prepareMutation);
      if (Result.isSuccess(outcome)) preparedValue = outcome.success;
      prepared = Effect.fromResult(outcome);
    }

    const commit = sql.withTransaction(
      Effect.gen(function* () {
        yield* authorize;
        const replay = yield* readReceipt;
        if (replay) return replay;
        const now = DateTime.formatIso(yield* DateTime.now);
        let reservedSequence = operation === "stopRun" ? 0 : undefined;
        const eventSequence = Effect.gen(function* () {
          return (reservedSequence ??= yield* nextScopeEventSequence(owner, now));
        });
        // Notes can be written before a conversation creates the scope state.
        if (operation !== "mutateSpace" && operation !== "mutateQueue") {
          yield* eventSequence;
        }
        const result = yield* mutate(now, eventSequence, prepared);
        const { unchanged, ...data } = result;
        const sequence = unchanged ? 0 : yield* eventSequence;
        const committed = {
          ...data,
          receipt: {
            commandId,
            environmentId: owner.environmentId,
            principalId: owner.principalId,
            targetScope: owner.ownerScope,
            operation,
            committedAt: now,
            revision: revisionOf(result),
          },
        };
        const encoded = yield* Schema.encodeUnknownEffect(codec)(committed).pipe(Effect.orDie);
        yield* sql`
          INSERT INTO silan_command_receipts (
            environment_id, principal_id, target_scope, command_id, operation, payload_digest, result_json
          ) VALUES (
            ${owner.environmentId}, ${owner.principalId}, ${owner.ownerScope}, ${commandId},
            ${operation}, ${payloadDigest}, ${encoded}
          )
        `;
        const action = yield* SilanJournalCommand;
        if (action?.commandId === commandId) {
          const [updated] = yield* sql`
            UPDATE silan_action_journal SET state = 'committed'
            WHERE command_id = ${commandId} AND principal_id = ${owner.principalId} AND state = 'executing'
              AND run_id = ${action.job.runId} AND lease = ${action.job.lease}
              AND EXISTS (SELECT 1 FROM silan_runs WHERE run_id = ${action.job.runId}
                AND environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
                AND status = 'running' AND lease = ${action.job.lease})
            RETURNING command_id
          `;
          if (!updated) return yield* new SilanAccessDeniedError({});
        }
        return {
          result: yield* Schema.decodeEffect(codec)(encoded).pipe(Effect.orDie),
          replayed: false,
          sequence,
        };
      }),
    );
    const committed = yield* (synchronizeCommit?.(commit) ?? commit).pipe(
      Effect.onError(() =>
        preparedValue !== undefined && onPrepareAbandoned
          ? onPrepareAbandoned(preparedValue)
          : Effect.void,
      ),
    );
    if (committed.replayed && preparedValue !== undefined && onPrepareAbandoned) {
      yield* onPrepareAbandoned(preparedValue);
    }
    return committed;
  });

  const readSnapshot = Effect.fn("SilanStore.readSnapshot")(
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      NodeSqliteClient.readOnly(sql.withTransaction(effect)).pipe(
        Effect.catchTags({ SqlError: Effect.die }),
      ),
  );

  const pageLimit = Effect.fn("SilanStore.pageLimit")(function* (limit = DEFAULT_PAGE_LIMIT) {
    if (!Number.isInteger(limit) || limit < 1 || limit > SILAN_PAGE_MAX_LIMIT) {
      return yield* new SilanValidationError({ reason: "invalidPageLimit" });
    }
    return limit;
  });

  const readScopeStreamPosition = Effect.fn("SilanStore.readScopeStreamPosition")(
    function* (caller: SilanCaller) {
      const owner = yield* resolveOwnerPrincipal(caller);
      const sequence = yield* NodeSqliteClient.readOnly(sql.withTransaction(readSequence(owner)));
      return {
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        sequence,
      };
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const readScopeContextEpoch = Effect.fn("SilanStore.readScopeContextEpoch")(function* (
    caller: SilanCaller,
  ) {
    return yield* readEpoch(yield* resolveOwnerPrincipal(caller));
  });

  const advanceEpoch = Effect.fn("SilanStore.advanceEpoch")(
    function* (owner: SilanOwner, now: string) {
      const [row] = yield* sql<{ readonly epoch: number }>`
      INSERT INTO silan_scope_states (
        environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
      ) VALUES (${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId}, 1, 0, ${now}, ${now})
      ON CONFLICT (environment_id, owner_scope) DO UPDATE
      SET scope_context_epoch = scope_context_epoch + 1, updated_at = max(updated_at, excluded.updated_at)
      RETURNING scope_context_epoch AS epoch
    `;
      if (!row) return yield* Effect.die(new Error("Silan scope epoch update returned no row."));
      return SilanScopeContextEpoch.make(row.epoch);
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  // Inserts the owner's scope row without consuming an event sequence number.
  const ensureScopeState = Effect.fn("SilanStore.ensureScopeState")(
    function* (owner: SilanOwner, now: string) {
      yield* sql`
      INSERT INTO silan_scope_states (
        environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
      ) VALUES (${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId}, 0, 0, ${now}, ${now})
      ON CONFLICT (environment_id, owner_scope) DO NOTHING
    `;
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const bumpScopeContextEpoch = Effect.fn("SilanStore.bumpScopeContextEpoch")(function* (
    caller: SilanCaller,
  ) {
    const owner = yield* resolveOwnerPrincipal(caller);
    const now = DateTime.formatIso(yield* DateTime.now);
    return yield* sql.withTransaction(advanceEpoch(owner, now)).pipe(Effect.orDie);
  });

  const publicStore: SilanSharedPublicStore = {
    resolveOwnerPrincipal,
    resolveRunOwner,
    nextScopeEventSequence,
    readEpoch,
    ensureScopeState,
    advanceEpoch,
    readSnapshot,
    readScopeStreamPosition,
    readScopeContextEpoch,
    bumpScopeContextEpoch,
  };

  return {
    public: publicStore,
    conversationFromClause,
    conversationColumns,
    messageColumns,
    resolveOwnerPrincipal,
    resolveRunOwner,
    readEpoch,
    validateWellFormed,
    readSequence,
    nextScopeEventSequence,
    readConversation,
    withReceipt,
    pageLimit,
  };
}

export type SilanSharedStore = ReturnType<typeof makeSharedStore>;
