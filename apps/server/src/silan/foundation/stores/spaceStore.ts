import {
  type SilanConversation,
  type SilanConversationId,
  SilanRevision,
  type SilanSpaceId,
  type SilanSpaceMountId,
} from "@t3tools/contracts/silan/domain";
import {
  type SilanMutationError,
  SilanRevisionConflictError,
  type SilanSetConversationSpaceInput,
  SilanSetConversationSpaceResult,
  SilanValidationError,
} from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlError from "effect/sql/SqlError";

import {
  decodeConversationRow,
  type Committed,
  type ConversationRow,
  type SilanOwner,
  type SilanSharedStore,
  type SilanStoreDeps,
} from "./shared.ts";

const spaceReceiptJson = Schema.fromJsonString(SilanSetConversationSpaceResult);

export interface SilanSpaceStore {
  readonly readSpaceTitle: (
    owner: SilanOwner,
    spaceId: SilanSpaceId,
  ) => Effect.Effect<string | undefined>;
  readonly setConversationSpace: (
    owner: SilanOwner,
    input: SilanSetConversationSpaceInput,
  ) => Effect.Effect<Committed<SilanSetConversationSpaceResult>, SilanMutationError>;
  readonly bindConversationSpaceInTx: (
    owner: SilanOwner,
    conversationId: SilanConversationId,
    spaceId: SilanSpaceId | null,
    now: string,
  ) => Effect.Effect<SilanConversation | undefined, SqlError.SqlError>;
}

export function makeSpaceStore(deps: SilanStoreDeps, shared: SilanSharedStore) {
  const { sql } = deps;

  const ensureSpaceExists = Effect.fn("SilanStore.ensureSpaceExists")(function* (
    owner: SilanOwner,
    spaceId: SilanSpaceId | null | undefined,
  ) {
    if (spaceId === undefined || spaceId === null) return;
    const [row] = yield* sql`
      SELECT 1 FROM silan_spaces
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND space_id = ${spaceId} AND status <> 'candidate'
      LIMIT 1
    `;
    if (!row) return yield* new SilanValidationError({ reason: "spaceNotFound" });
  });

  const ensureSpaceMountBelongsToSpace = Effect.fn("SilanStore.ensureSpaceMountBelongsToSpace")(
    function* (
      owner: SilanOwner,
      spaceId: SilanSpaceId | null | undefined,
      mountId: SilanSpaceMountId | null | undefined,
    ) {
      if (mountId === undefined || mountId === null) return;
      if (spaceId === undefined || spaceId === null) {
        return yield* new SilanValidationError({ reason: "invalidMount" });
      }
      const [row] = yield* sql`
        SELECT 1 FROM silan_space_mounts
        WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
          AND space_id = ${spaceId} AND mount_id = ${mountId}
        LIMIT 1
      `;
      if (!row) return yield* new SilanValidationError({ reason: "invalidMount" });
    },
  );

  const readSpaceTitle = Effect.fn("SilanStore.readSpaceTitle")(function* (
    owner: SilanOwner,
    spaceId: SilanSpaceId,
  ) {
    const [row] = yield* sql<{ readonly title: string }>`
      SELECT title FROM silan_spaces
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND space_id = ${spaceId}
        AND status <> 'candidate'
      LIMIT 1
    `.pipe(Effect.orDie);
    return row?.title;
  });

  const bindConversationSpaceInTx = Effect.fn("SilanStore.bindConversationSpaceInTx")(function* (
    owner: SilanOwner,
    conversationId: SilanConversationId,
    spaceId: SilanSpaceId | null,
    now: string,
  ) {
    const [row] = yield* sql<ConversationRow>`
      SELECT ${shared.conversationColumns} FROM ${shared.conversationFromClause}
      WHERE c.environment_id = ${owner.environmentId} AND c.owner_scope = ${owner.ownerScope}
        AND c.conversation_id = ${conversationId}
    `;
    if (!row) return undefined;
    const current = decodeConversationRow(row);
    if (current.lifecycle === "archived") return undefined;
    if ((current.spaceId ?? null) === spaceId) return current;
    const updated: SilanConversation = {
      ...current,
      spaceId,
      mountId: null,
      revision: SilanRevision.make(current.revision + 1),
      updatedAt: now < current.updatedAt ? current.updatedAt : now,
    };
    yield* sql`
      UPDATE silan_conversations
      SET space_id = ${spaceId}, mount_id = NULL, revision = ${updated.revision}, updated_at = ${updated.updatedAt}
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND conversation_id = ${current.id}
    `;
    return updated;
  });

  const setConversationSpace = Effect.fn("SilanStore.setConversationSpace")(
    function* (owner: SilanOwner, input: SilanSetConversationSpaceInput) {
      yield* shared.validateWellFormed([
        input.commandId,
        input.conversationId,
        input.spaceId ?? undefined,
        input.mountId ?? undefined,
      ]);
      return yield* shared.withReceipt(
        owner,
        Effect.void,
        "setConversationSpace",
        input.commandId,
        [
          input.conversationId,
          input.expectedRevision,
          input.spaceId,
          ...(input.mountId === undefined ? [] : [input.mountId]),
        ],
        spaceReceiptJson,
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
            yield* ensureSpaceExists(owner, input.spaceId);
            const sameSpace = (current.spaceId ?? null) === input.spaceId;
            const mountId =
              input.mountId === undefined
                ? sameSpace
                  ? (current.mountId ?? null)
                  : null
                : input.mountId;
            yield* ensureSpaceMountBelongsToSpace(owner, input.spaceId, mountId);
            if (sameSpace && (current.mountId ?? null) === mountId) {
              return { conversation: current, unchanged: true as const };
            }
            const conversation: SilanConversation = {
              ...current,
              spaceId: input.spaceId,
              mountId,
              revision: SilanRevision.make(current.revision + 1),
              updatedAt: now < current.updatedAt ? current.updatedAt : now,
            };
            yield* sql`
              UPDATE silan_conversations
              SET space_id = ${input.spaceId}, mount_id = ${mountId}, revision = ${conversation.revision},
                updated_at = ${conversation.updatedAt}
              WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
                AND conversation_id = ${current.id}
            `;
            return { conversation };
          }),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const publicStore: SilanSpaceStore = {
    readSpaceTitle,
    setConversationSpace,
    bindConversationSpaceInTx,
  };

  return {
    ensureSpaceExists,
    ensureSpaceMountBelongsToSpace,
    public: publicStore,
  };
}
