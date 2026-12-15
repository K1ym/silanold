import {
  SilanRevision,
  SilanSpaceId,
  type SilanConversationId,
  type SilanExperienceRef,
  type SilanMessageId,
} from "@t3tools/contracts/silan/domain";
import {
  type SilanAccessDeniedError,
  SilanValidationError,
} from "@t3tools/contracts/silan/protocol";
import {
  SilanSpaceError,
  type SilanGetSpaceInput,
  type SilanGetSpaceResult,
  type SilanListSpacesInput,
  type SilanListSpacesResult,
  type SilanMutateSpaceInput,
  type SilanMutateSpaceResult,
  type SilanSpace,
  type SilanSpaceEntry,
  type SilanSpaceMount,
} from "@t3tools/contracts/silan/spaces";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import { SilanExecutionPort } from "../execution/port/SilanExecutionPort.ts";
import { silanFtsLiteralQuery, silanFtsTerms } from "./SilanFtsTerms.ts";
import { SilanRunStore, type SilanRunScope } from "./SilanRunStore.ts";
import { SilanStore, type SilanOwner } from "./SilanStore.ts";
import { makeSpaceMountMutations } from "./spaces/mountMutations.ts";
import { makeSpaceMountStore } from "./spaces/mountStore.ts";
import { makeSpaceMountTargets } from "./spaces/mountTargets.ts";
import {
  ACTIVE_SPACE_LIMIT,
  DEFAULT_SPACE_PAGE_SIZE,
  fromSpaceRow,
  normalizeSpaceTitle,
  scopedOwner,
  silanPrincipal,
  spaceReceiptCodec,
  spaceSearchText,
  transitions,
  type SpaceRow,
} from "./spaces/shared.ts";

export interface SilanSpaceAnchor {
  readonly spaceId: SilanSpaceId;
  readonly revision: SilanRevision;
}

export type CaptureSpaceSource = (
  scope: SilanRunScope,
  messageId: SilanMessageId,
  now: string,
) => Effect.Effect<SilanExperienceRef, SilanSpaceError>;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* SilanStore;
  const runs = yield* SilanRunStore;
  const random = yield* SecureRandom.SecureRandom;
  const execution = Option.getOrUndefined(yield* Effect.serviceOption(SilanExecutionPort));
  const workspacePaths = Option.getOrUndefined(
    yield* Effect.serviceOption(WorkspacePaths.WorkspacePaths),
  );
  const fs = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
  const pathService = Option.getOrUndefined(yield* Effect.serviceOption(Path.Path));

  const mountStore = makeSpaceMountStore({ sql });
  const mountTargets = makeSpaceMountTargets({
    sql,
    random,
    execution,
    workspacePaths,
    fs,
    pathService,
    mountStore,
  });
  const mountMutations = makeSpaceMountMutations({ sql, random, store, mountStore, mountTargets });

  const spaceColumns = sql`
    position, space_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
    author_principal_id AS authorPrincipalId, revision, title, goal,
    progress_summary AS progressSummary, blocker, next_step AS nextStep,
    origin, status, adopted, origin_conversation_id AS originConversationId,
    origin_experience_id AS originExperienceId,
    origin_experience_revision AS originExperienceRevision,
    created_at AS createdAt, updated_at AS updatedAt
  `;

  const scoped = (owner: Pick<SilanOwner, "environmentId" | "ownerScope">) =>
    scopedOwner(sql, owner);

  const indexSpace = Effect.fn("SilanSpaces.indexSpace")(function* (
    position: number,
    entry: SilanSpace,
  ) {
    const tokens = silanFtsTerms(spaceSearchText(entry)).join(" ");
    yield* sql`
      INSERT INTO silan_space_fts (rowid, tokens, environment_id, owner_scope, origin, updated_at)
      VALUES (${position}, ${tokens}, ${entry.environmentId}, ${entry.ownerScope}, ${entry.origin}, ${entry.updatedAt})
    `;
    yield* sql`
      INSERT OR REPLACE INTO silan_space_recall_links (environment_id, owner_scope, space_id)
      VALUES (${entry.environmentId}, ${entry.ownerScope}, ${entry.id})
    `;
  }, Effect.orDie);

  const unindexSpace = Effect.fn("SilanSpaces.unindexSpace")(function* (
    position: number,
    entry: Pick<SilanSpace, "id" | "environmentId" | "ownerScope">,
  ) {
    yield* sql`DELETE FROM silan_space_fts WHERE rowid = ${position}`;
    yield* sql`
      DELETE FROM silan_space_recall_links
      WHERE environment_id = ${entry.environmentId} AND owner_scope = ${entry.ownerScope} AND space_id = ${entry.id}
    `;
  }, Effect.orDie);

  const exists = Effect.fn("SilanSpaces.exists")(function* (
    owner: Pick<SilanOwner, "environmentId" | "ownerScope">,
    spaceId: SilanSpaceId,
  ) {
    const [row] = yield* sql<{ present: number }>`
      SELECT 1 AS present FROM silan_spaces
      WHERE ${scoped(owner)} AND space_id = ${spaceId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row !== undefined;
  });

  const list = Effect.fn("SilanSpaces.list")(function* (
    owner: SilanOwner,
    input: SilanListSpacesInput = {},
    modelOnly = false,
  ) {
    const limit = modelOnly ? 10 : (input.limit ?? DEFAULT_SPACE_PAGE_SIZE);
    const statuses = input.statuses;
    const rows = yield* sql<SpaceRow>`
      SELECT ${spaceColumns} FROM silan_spaces
      WHERE ${scoped(owner)}
        ${modelOnly ? sql`AND adopted = 1 AND status <> 'candidate'` : sql``}
        ${statuses && statuses.length > 0 ? sql`AND status IN ${sql.in(statuses)}` : sql``}
        ${input.originConversationId === undefined ? sql`` : sql`AND origin_conversation_id = ${input.originConversationId}`}
        ${input.before === undefined ? sql`` : sql`AND position < ${input.before}`}
      ORDER BY position DESC LIMIT ${limit + 1}
    `.pipe(Effect.orDie);
    const page = rows.slice(0, limit);
    const spaces = page.map(fromSpaceRow);
    const mountsBySpace =
      input.includeMounts === false
        ? new Map<SilanSpaceId, Array<SilanSpaceMount>>()
        : yield* mountStore.readMountsForSpaces(
            owner,
            spaces.map((space) => space.id),
          );
    const entries: ReadonlyArray<SilanSpaceEntry> = spaces.map((space) => ({
      ...space,
      mounts: mountsBySpace.get(space.id) ?? [],
    }));
    const result: SilanListSpacesResult = {
      entries,
      nextCursor: rows.length > limit ? (page.at(-1)?.position ?? null) : null,
    };
    return result;
  });

  const get = Effect.fn("SilanSpaces.get")(function* (
    owner: SilanOwner,
    { spaceId }: SilanGetSpaceInput,
  ) {
    const [row] = yield* sql<SpaceRow>`
      SELECT ${spaceColumns} FROM silan_spaces
      WHERE ${scoped(owner)} AND space_id = ${spaceId}
    `.pipe(Effect.orDie);
    if (!row) return yield* new SilanSpaceError({ reason: "notFound" });
    const result: SilanGetSpaceResult = {
      space: fromSpaceRow(row),
      mounts: yield* mountStore.listSpaceMounts(owner, spaceId),
    };
    return result;
  });

  const isActive = Effect.fn("SilanSpaces.isActive")(function* (
    owner: Pick<SilanOwner, "environmentId" | "ownerScope">,
    spaceId: SilanSpaceId,
  ) {
    const [row] = yield* sql<{ present: number }>`
      SELECT 1 AS present FROM silan_spaces
      WHERE ${scoped(owner)} AND space_id = ${spaceId}
        AND adopted = 1 AND status = 'active'
      LIMIT 1
    `.pipe(Effect.orDie);
    return row !== undefined;
  });

  const retrieveSpacePositions = Effect.fn("SilanSpaces.retrieveSpacePositions")(function* (
    scope: Pick<SilanOwner, "environmentId" | "ownerScope">,
    query: string,
  ) {
    const literal = silanFtsLiteralQuery(query);
    if (!literal) return [];
    const rows = yield* sql<{ position: number }>`
      WITH visible_hits AS MATERIALIZED (
        SELECT fts.rowid AS position, q.value AS term
        FROM silan_space_fts fts
        JOIN silan_spaces s ON s.position = fts.rowid
        JOIN json_each(${literal.encoded}) q
          ON instr(' ' || fts.tokens || ' ', ' ' || q.value || ' ') > 0
        WHERE silan_space_fts MATCH ${literal.match}
          AND s.adopted = 1 AND s.status = 'active'
          AND fts.environment_id = ${scope.environmentId} AND fts.owner_scope = ${scope.ownerScope}
      ),
      frequencies AS (SELECT term, count(*) AS documents FROM visible_hits GROUP BY term),
      ranked AS (
        SELECT position, sum(1.0 / documents) AS relevance FROM visible_hits
        JOIN frequencies USING (term) GROUP BY position
      )
      SELECT ranked.position FROM ranked JOIN silan_space_fts fts ON fts.rowid = ranked.position
      ORDER BY round(relevance, 12) DESC, (fts.origin = 'userStated') DESC,
        fts.updated_at DESC, ranked.position DESC
      LIMIT 4
    `.pipe(Effect.orDie);
    return rows.map(({ position }) => position);
  });

  const forContext = Effect.fn("SilanSpaces.forContext")(
    function* (scope: SilanRunScope, query: string, anchors: ReadonlyArray<SilanSpaceAnchor> = []) {
      const [conversationRow] = yield* sql<{ spaceId: SilanSpaceId | null }>`
        SELECT space_id AS spaceId FROM silan_conversations
        WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
          AND conversation_id = ${scope.conversationId}
      `;
      const activeRows = yield* sql<SpaceRow>`
        SELECT ${spaceColumns} FROM silan_spaces
        WHERE position IN (
          SELECT position FROM (
            SELECT position FROM silan_spaces
            WHERE ${scoped(scope)} AND adopted = 1 AND status = 'active'
              AND (space_id = ${conversationRow?.spaceId ?? ""} OR origin_conversation_id = ${scope.conversationId})
            ORDER BY (space_id = ${conversationRow?.spaceId ?? ""}) DESC, updated_at DESC, position DESC
            LIMIT ${ACTIVE_SPACE_LIMIT}
          )
          UNION
          SELECT position FROM silan_spaces
          WHERE ${scoped(scope)} AND adopted = 1 AND status = 'active'
            AND ${
              anchors.length === 0
                ? sql`0`
                : sql.or(
                    anchors.map(
                      ({ spaceId, revision }) =>
                        sql`(space_id = ${spaceId} AND revision = ${revision})`,
                    ),
                  )
            }
        )
        ORDER BY (space_id = ${conversationRow?.spaceId ?? ""}) DESC, updated_at DESC, position DESC
        LIMIT ${ACTIVE_SPACE_LIMIT}
      `;
      const positions = yield* retrieveSpacePositions(scope, query);
      const recalledRows =
        positions.length === 0
          ? []
          : yield* sql<SpaceRow>`
              SELECT ${spaceColumns} FROM silan_spaces
              WHERE ${scoped(scope)} AND adopted = 1 AND status = 'active'
                AND position IN ${sql.in(positions)}
            `;
      const byPosition = new Map(recalledRows.map((row) => [row.position, row]));
      const seen = new Set<SilanSpaceId>();
      return [
        ...activeRows,
        ...positions.flatMap((pos) => (byPosition.has(pos) ? [byPosition.get(pos)!] : [])),
      ].flatMap((row) => {
        if (seen.has(row.id) || seen.size >= ACTIVE_SPACE_LIMIT) return [];
        seen.add(row.id);
        return [fromSpaceRow(row)];
      });
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.orDie),
  );

  const activeForContext = Effect.fn("SilanSpaces.activeForContext")(function* (
    scope: Pick<SilanOwner, "environmentId" | "ownerScope">,
    limit: number,
  ) {
    const rows = yield* sql<SpaceRow>`
      SELECT ${spaceColumns} FROM silan_spaces
      WHERE ${scoped(scope)} AND adopted = 1 AND status = 'active'
      ORDER BY updated_at DESC, position DESC LIMIT ${limit}
    `.pipe(Effect.orDie);
    return rows.map(fromSpaceRow);
  });

  const captureOptionalSource = Effect.fn("SilanSpaces.captureOptionalSource")(function* (
    owner: SilanOwner,
    conversationId: SilanConversationId | undefined,
    sourceMessageId: SilanMessageId | undefined,
    now: string,
    captureSource?: CaptureSpaceSource,
  ) {
    if (sourceMessageId === undefined) return null;
    if (!conversationId || !captureSource) {
      return yield* new SilanSpaceError({ reason: "sourceNotFound" });
    }
    const conversation = yield* store.readConversation(owner, conversationId);
    if (conversation.lifecycle !== "active") {
      return yield* new SilanValidationError({ reason: "conversationArchived" });
    }
    return yield* captureSource({ ...owner, conversationId }, sourceMessageId, now);
  });

  const mutate = Effect.fn("SilanSpaces.mutate")(function* (
    authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
    input: SilanMutateSpaceInput,
    actor: "client" | "silan",
    captureSource?: CaptureSpaceSource,
  ) {
    const { change, conversationId, commandId } = input;
    let boundConversationSequence: number | undefined;
    const committed = yield* store
      .commitBotCommand({
        authorize,
        operation: "mutateSpace",
        commandId,
        fingerprint: [
          conversationId ?? null,
          actor,
          change.action,
          "spaceId" in change ? (change.spaceId ?? null) : null,
          "expectedRevision" in change ? change.expectedRevision : null,
          "title" in change ? (change.title ?? null) : null,
          "goal" in change ? (change.goal ?? null) : null,
          "progressSummary" in change ? (change.progressSummary ?? null) : null,
          "blocker" in change ? (change.blocker ?? null) : null,
          "nextStep" in change ? (change.nextStep ?? null) : null,
          "origin" in change ? (change.origin ?? null) : null,
          "sourceMessageId" in change ? (change.sourceMessageId ?? null) : null,
          "bindOriginConversation" in change ? (change.bindOriginConversation ?? null) : null,
        ],
        codec: spaceReceiptCodec,
        revisionOf: (result) => result.space.revision,
        mutate: Effect.fn("SilanSpaces.applySpaceMutation")(function* (owner, now) {
          if (change.action === "create") {
            const origin = change.origin ?? (actor === "silan" ? "silanInferred" : "userStated");
            if (origin === "silanInferred" && !conversationId && !change.sourceMessageId) {
              return yield* new SilanSpaceError({ reason: "invalidChange" });
            }
            if (conversationId !== undefined) {
              const originConv = yield* store.readConversation(owner, conversationId);
              if (originConv.lifecycle !== "active") {
                return yield* new SilanValidationError({ reason: "conversationArchived" });
              }
            }
            const source = yield* captureOptionalSource(
              owner,
              conversationId,
              change.sourceMessageId,
              now,
              captureSource,
            );
            if (origin === "silanInferred") {
              const candidates = yield* sql<SpaceRow>`
                  SELECT ${spaceColumns} FROM silan_spaces
                  WHERE ${scoped(owner)} AND origin = 'silanInferred' AND status = 'candidate'
                    ${
                      source
                        ? sql`AND origin_experience_id = ${source.experienceId} AND origin_experience_revision = ${source.experienceRevision}`
                        : conversationId
                          ? sql`AND origin_conversation_id = ${conversationId}`
                          : sql``
                    }
                  ORDER BY position
                `.pipe(Effect.orDie);
              const normalized = normalizeSpaceTitle(change.title);
              const existing = candidates.find(
                (row) => normalizeSpaceTitle(row.title) === normalized,
              );
              if (existing) {
                const space = fromSpaceRow(existing);
                return {
                  space,
                  mounts: yield* mountStore.listSpaceMounts(owner, space.id),
                  scopeContextEpoch: yield* store.readEpoch(owner),
                  unchanged: true as const,
                };
              }
            }
            const spaceId = change.spaceId ?? SilanSpaceId.make(yield* random.uuidV4());
            const status = origin === "userStated" ? "active" : "candidate";
            const adopted = status === "active";
            const space: SilanSpace = {
              id: spaceId,
              environmentId: owner.environmentId,
              ownerScope: owner.ownerScope,
              authorPrincipalId: actor === "silan" ? silanPrincipal : owner.principalId,
              revision: SilanRevision.make(1),
              title: change.title,
              goal: change.goal,
              progressSummary: change.progressSummary ?? null,
              blocker: change.blocker ?? null,
              nextStep: change.nextStep ?? null,
              origin,
              status,
              adopted,
              originConversationId: conversationId ?? null,
              source,
              createdAt: now,
              updatedAt: now,
            };
            yield* sql`
                INSERT INTO silan_scope_states (
                  environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId}, 0, 0, ${now}, ${now}
                )
                ON CONFLICT (environment_id, owner_scope) DO NOTHING
              `.pipe(Effect.orDie);
            const [inserted] = yield* sql<{ position: number }>`
                INSERT INTO silan_spaces (
                  environment_id, owner_scope, space_id, author_principal_id, revision,
                  title, goal, progress_summary, blocker, next_step, origin, status, adopted,
                  origin_conversation_id, origin_experience_id, origin_experience_revision,
                  created_at, updated_at
                ) VALUES (
                  ${space.environmentId}, ${space.ownerScope}, ${space.id}, ${space.authorPrincipalId},
                  ${space.revision}, ${space.title}, ${space.goal}, ${space.progressSummary},
                  ${space.blocker}, ${space.nextStep}, ${space.origin}, ${space.status},
                  ${Number(space.adopted)}, ${space.originConversationId},
                  ${source?.experienceId ?? null}, ${source?.experienceRevision ?? null},
                  ${now}, ${now}
                )
                ON CONFLICT (environment_id, owner_scope, space_id) DO NOTHING
                RETURNING position
              `.pipe(Effect.orDie);
            if (!inserted) {
              return yield* new SilanSpaceError({ reason: "invalidChange" });
            }
            if (space.status === "active") {
              yield* indexSpace(inserted.position, space);
            }
            const boundConversation =
              space.status === "active" &&
              conversationId !== undefined &&
              change.bindOriginConversation === true
                ? yield* store.bindConversationSpaceInTx(owner, conversationId, space.id, now)
                : undefined;
            if (boundConversation !== undefined) {
              boundConversationSequence = yield* store.nextScopeEventSequence(owner, now);
            }
            return {
              space,
              mounts: [],
              ...(boundConversation === undefined ? {} : { boundConversation }),
              scopeContextEpoch: yield* store.readEpoch(owner),
            };
          }

          const [row] = yield* sql<SpaceRow>`
              SELECT ${spaceColumns} FROM silan_spaces
              WHERE ${scoped(owner)} AND space_id = ${change.spaceId}
            `.pipe(Effect.orDie);
          if (!row || (actor === "silan" && !row.adopted)) {
            return yield* new SilanSpaceError({ reason: "notFound" });
          }
          if (
            (change.action === "confirm" && (actor !== "client" || row.adopted === 1)) ||
            (change.action === "reopen" && !row.adopted)
          ) {
            return yield* new SilanSpaceError({ reason: "invalidChange" });
          }
          if (row.revision !== change.expectedRevision) {
            return yield* new SilanSpaceError({ reason: "revisionConflict" });
          }

          const previous = fromSpaceRow(row);
          let next: SilanSpace = {
            ...previous,
            revision: SilanRevision.make(previous.revision + 1),
            updatedAt: now,
          };
          let boundConversation: SilanMutateSpaceResult["boundConversation"] | undefined;

          if (change.action === "confirm") {
            if (row.status !== "candidate") {
              return yield* new SilanSpaceError({ reason: "invalidChange" });
            }
            next = {
              ...next,
              title: change.title ?? previous.title,
              goal: change.goal ?? previous.goal,
              status: "active",
              adopted: true,
            };
            const shouldBind = change.bindOriginConversation ?? true;
            const targetConvId = next.originConversationId ?? conversationId ?? null;
            if (shouldBind && targetConvId !== null) {
              const previousConv = yield* store
                .readConversation(owner, targetConvId)
                .pipe(Effect.orElseSucceed(() => undefined));
              boundConversation = yield* store.bindConversationSpaceInTx(
                owner,
                targetConvId,
                next.id,
                now,
              );
              if (
                boundConversation !== undefined &&
                previousConv !== undefined &&
                (previousConv.spaceId ?? null) !== next.id
              ) {
                boundConversationSequence = yield* store.nextScopeEventSequence(owner, now);
              }
            }
          } else if (change.action === "revise") {
            if (row.status === "abandoned" || row.status === "completed") {
              return yield* new SilanSpaceError({ reason: "invalidChange" });
            }
            const nextSource =
              change.sourceMessageId !== undefined
                ? yield* captureOptionalSource(
                    owner,
                    conversationId ?? previous.originConversationId ?? undefined,
                    change.sourceMessageId,
                    now,
                    captureSource,
                  )
                : previous.source;
            next = {
              ...next,
              title: change.title ?? previous.title,
              goal: change.goal ?? previous.goal,
              progressSummary:
                change.progressSummary === undefined
                  ? previous.progressSummary
                  : change.progressSummary,
              blocker: change.blocker === undefined ? previous.blocker : change.blocker,
              nextStep: change.nextStep === undefined ? previous.nextStep : change.nextStep,
              source: nextSource,
            };
          } else {
            const { from, to } = transitions[change.action];
            if (!(from as ReadonlyArray<SilanSpace["status"]>).includes(row.status)) {
              return yield* new SilanSpaceError({ reason: "invalidChange" });
            }
            next = {
              ...next,
              status: to,
              adopted: row.adopted === 1,
            };
          }

          yield* sql`
              UPDATE silan_spaces
              SET revision = ${next.revision}, title = ${next.title}, goal = ${next.goal},
                progress_summary = ${next.progressSummary}, blocker = ${next.blocker},
                next_step = ${next.nextStep}, status = ${next.status},
                adopted = ${Number(next.adopted)},
                origin_experience_id = ${next.source?.experienceId ?? null},
                origin_experience_revision = ${next.source?.experienceRevision ?? null},
                updated_at = ${now}
              WHERE position = ${row.position}
            `.pipe(Effect.orDie);

          if (previous.status === "active") yield* unindexSpace(row.position, previous);
          if (next.status === "active") yield* indexSpace(row.position, next);
          if (next.status === "abandoned") yield* runs.clearScopeCheckpoints(owner);

          const scopeContextEpoch =
            previous.status === "active" || next.status === "abandoned"
              ? yield* store.advanceEpoch(owner, now)
              : yield* store.readEpoch(owner);
          return {
            space: next,
            mounts: yield* mountStore.listSpaceMounts(owner, next.id),
            ...(boundConversation === undefined ? {} : { boundConversation }),
            scopeContextEpoch,
          };
        }),
      })
      .pipe(Effect.catchTags({ SqlError: Effect.die }));
    return {
      ...committed,
      ...(boundConversationSequence === undefined ? {} : { boundConversationSequence }),
    };
  });

  return {
    list,
    get,
    exists,
    isActive,
    forContext,
    activeForContext,
    mutate,
    listSpaceMounts: mountStore.listSpaceMounts,
    getMountById: mountStore.getMountById,
    findMountByProjectId: mountStore.findMountByProjectId,
    resolveSpaceMount: mountStore.resolveSpaceMount,
    listMountableProjects: mountTargets.listMountableProjects,
    mutateMount: mountMutations.mutateMount,
    indexSpace,
    unindexSpace,
    retrieveSpacePositions,
  };
});

export class SilanSpaces extends Context.Service<SilanSpaces, Effect.Success<typeof make>>()(
  "t3/silan/foundation/SilanSpaces",
) {}

export const layer = Layer.effect(SilanSpaces, make);
