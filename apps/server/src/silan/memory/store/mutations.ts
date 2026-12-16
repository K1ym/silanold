import { IsoDateTime } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanMemoryId,
  SilanRevision,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_MEMORY_BODY_MAX_LENGTH,
  SILAN_MEMORY_PINNED_LIMIT,
  deriveSilanMemorySensitivity,
  deriveSilanMemoryTier,
  summarizeSilanMemoryBody,
  type SilanMemoryScope,
  type SilanMemoryStatus,
} from "@t3tools/contracts/silan/memory";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { SilanMemoryStoreShared } from "./shared.ts";
import {
  SilanMemoryStoreError,
  decodeEntry,
  decodeTransition,
  decomposeScope,
  entryFromRow,
  normalizeEvidenceQuote,
  normalizeTransitionUserSaid,
  sameScope,
  scopeFromRow,
  validateKindAndRule,
  type EntryRow,
  type SilanMemoryOwner,
  type SilanMemoryPreRemovalListener,
  type SilanMemoryStoreDeps,
  type SilanRecordMemoryEntryInput,
  type SilanReviseMemoryEntryInput,
} from "./types.ts";

export function makeMemoryStoreMutations(
  { sql, random }: SilanMemoryStoreDeps,
  shared: SilanMemoryStoreShared,
  hooks: { readonly onPreRemoval?: SilanMemoryPreRemovalListener } = {},
) {
  const { onPreRemoval } = hooks;
  const isLivingStatus = (status: SilanMemoryStatus) =>
    status === "active" || status === "paused" || status === "candidate";
  const {
    columns,
    upsertFts,
    removeFts,
    countPinnedInBucket,
    insertEntryRow,
    insertEdgeRow,
    cascadeInvalidateDownstream,
    insertTransitionRow,
    loadCurrentRow,
    requireMutableRow,
  } = shared;

  const record = Effect.fn("SilanMemoryStore.record")(
    function* (owner: SilanMemoryOwner, input: SilanRecordMemoryEntryInput) {
      const body = input.body.trim();
      if (body.length === 0 || body.length > SILAN_MEMORY_BODY_MAX_LENGTH) {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      if (!validateKindAndRule(input.kind, input.ruleKey, input.ruleValue)) {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const id = input.id ?? SilanMemoryId.make(yield* random.uuidV4());
      const effectiveInferenceCategory =
        input.inferenceCategory ?? (input.origin === "thirdPartyClaim" ? "thirdParty" : undefined);
      const sensitivity = deriveSilanMemorySensitivity({
        kind: input.kind,
        origin: input.origin,
        inferenceCategory: effectiveInferenceCategory,
        sensitivity: input.sensitivity,
      });

      const existing = yield* loadCurrentRow(owner, id);
      if (existing) {
        const current = entryFromRow(existing);
        const matches =
          current.body === body &&
          current.kind === input.kind &&
          current.origin === input.origin &&
          current.sensitivity === sensitivity &&
          current.ruleKey === input.ruleKey &&
          current.ruleValue === input.ruleValue &&
          current.inferenceCategory === effectiveInferenceCategory &&
          sameScope(current.scope, input.scope);
        if (matches) return current;
        return yield* new SilanMemoryStoreError({ reason: "conflict" });
      }

      const status: SilanMemoryStatus =
        input.status ??
        (input.origin === "userStated" || input.origin === "consolidated" ? "active" : "candidate");
      // Runtime machine provenance can never record a confirmed write: only a
      // user-authored userStated origin may carry confirmed=1 (which then
      // tiers as stated). Everything else starts unconfirmed and inferred.
      const confirmed =
        input.origin === "userStated" && input.author.kind === "user"
          ? (input.confirmed ?? true)
          : false;
      const conversationId =
        input.scope.kind === "conversation"
          ? input.scope.conversationId
          : (input.conversationId ?? null);
      if (
        status === "candidate" &&
        effectiveInferenceCategory !== undefined &&
        conversationId !== null &&
        input.source?.kind === "userMessage"
      ) {
        const [duplicateCandidate] = yield* sql<EntryRow>`
          SELECT ${columns}
          FROM silan_memory_entries AS e
          WHERE e.environment_id = ${owner.environmentId}
            AND e.owner_scope = ${owner.ownerScope}
            AND e.conversation_id = ${conversationId}
            AND e.status = 'candidate'
            AND e.inference_category = ${effectiveInferenceCategory}
            AND e.source_kind = 'userMessage'
            AND e.source_id = ${input.source.id}
            AND e.source_revision = ${input.source.revision}
          ORDER BY e.position ASC
          LIMIT 1
        `.pipe(Effect.orDie);
        if (duplicateCandidate) {
          return entryFromRow(duplicateCandidate);
        }
      }
      const pinned = Boolean(input.pinned);
      if (pinned) {
        if (status !== "active") {
          return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
        }
        const pinnedCount = yield* countPinnedInBucket(owner, input.scope);
        if (pinnedCount >= SILAN_MEMORY_PINNED_LIMIT) {
          return yield* new SilanMemoryStoreError({ reason: "pinnedLimitReached" });
        }
      }

      let replacedRow: EntryRow | undefined;
      if (input.replacesMemoryId !== undefined) {
        replacedRow = yield* loadCurrentRow(owner, input.replacesMemoryId);
        if (
          !replacedRow ||
          (replacedRow.status !== "retracted" && replacedRow.status !== "invalidated")
        ) {
          return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
        }
      }

      // Spoken/conversational corrections never silently escalate to global:
      // an unpinned machine-authored correction stays at the conversation (or
      // the replaced memory's own narrower scope) when scope resolved global.
      let scope = input.scope;
      if (
        replacedRow !== undefined &&
        input.author.kind !== "user" &&
        !pinned &&
        scope.kind === "global"
      ) {
        if (conversationId !== null) {
          scope = {
            kind: "conversation",
            conversationId,
            ...(replacedRow.spaceId !== null
              ? { spaceId: SilanSpaceId.make(replacedRow.spaceId) }
              : {}),
          };
        } else {
          const replacedScope = scopeFromRow(replacedRow);
          if (replacedScope.kind === "space" || replacedScope.kind === "conversation") {
            scope = replacedScope;
          }
        }
      }
      const entryConversationId =
        scope.kind === "conversation" ? scope.conversationId : conversationId;

      const summary = summarizeSilanMemoryBody(input.summary ?? body);
      const entry = decodeEntry({
        id,
        lineageId: id,
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        revision: SilanRevision.make(1),
        scope,
        conversationId: entryConversationId,
        kind: input.kind,
        origin: input.origin,
        author: input.author,
        status,
        tier: deriveSilanMemoryTier({
          origin: input.origin,
          authorKind: input.author.kind,
          confirmed,
        }),
        sensitivity,
        confirmed,
        pinned,
        summary,
        body,
        ...(input.tags && input.tags.length > 0 ? { tags: [...input.tags] } : {}),
        ...(input.ruleKey !== undefined ? { ruleKey: input.ruleKey } : {}),
        ...(input.ruleValue !== undefined ? { ruleValue: input.ruleValue } : {}),
        ...(input.contextUse !== undefined ? { contextUse: input.contextUse } : {}),
        ...(effectiveInferenceCategory !== undefined
          ? { inferenceCategory: effectiveInferenceCategory }
          : {}),
        source: input.source ?? null,
        ...(input.supportingSources && input.supportingSources.length > 0
          ? { supportingSources: [...input.supportingSources] }
          : {}),
        evidenceQuote: normalizeEvidenceQuote(input.evidenceQuote),
        reference: input.reference ?? null,
        validFrom: IsoDateTime.make(now),
        validUntil: status === "retracted" ? IsoDateTime.make(now) : null,
        expiresAt: input.expiresAt ? IsoDateTime.make(input.expiresAt) : null,
        supersededBy: null,
        conflictWithId: input.conflictWithId ?? null,
        consolidationBatchId: input.consolidationBatchId ?? null,
        hitCount: 0,
        lastUsedAt: null,
        createdAt: IsoDateTime.make(now),
        updatedAt: IsoDateTime.make(now),
      });

      yield* insertEntryRow(entry);
      for (const parentId of input.parentMemoryIds ?? []) {
        yield* insertEdgeRow(owner, {
          childId: entry.id,
          parentId,
          relation: input.parentRelation ?? "derivedFrom",
          createdAt: now,
        });
      }
      if (replacedRow !== undefined) {
        yield* insertEdgeRow(owner, {
          childId: entry.id,
          parentId: SilanMemoryId.make(replacedRow.id),
          relation: "derivedFrom",
          createdAt: now,
        });
        const userSaid = normalizeTransitionUserSaid(input.transitionUserSaid);
        yield* insertTransitionRow(
          owner,
          decodeTransition({
            memoryId: entry.id,
            lineageId: entry.lineageId,
            fromMemoryId: SilanMemoryId.make(replacedRow.id),
            fromSummary: replacedRow.summary,
            userSaid,
            changedAt: IsoDateTime.make(now),
          }),
        );
      }
      return entry;
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const revise = Effect.fn("SilanMemoryStore.revise")(
    function* (owner: SilanMemoryOwner, input: SilanReviseMemoryEntryInput) {
      const previousRow = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      if (previousRow.status === "retracted" || previousRow.status === "invalidated") {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const previous = entryFromRow(previousRow);
      const body = input.body.trim();
      if (body.length === 0 || body.length > SILAN_MEMORY_BODY_MAX_LENGTH) {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const nextKind = input.kind ?? previous.kind;
      const nextRuleKey =
        input.ruleKey === undefined ? previous.ruleKey : (input.ruleKey ?? undefined);
      const nextRuleValue =
        input.ruleValue === undefined ? previous.ruleValue : (input.ruleValue ?? undefined);
      if (!validateKindAndRule(nextKind, nextRuleKey, nextRuleValue)) {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }

      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const nextId = input.nextId ?? SilanMemoryId.make(yield* random.uuidV4());
      const nextScope = input.scope ?? previous.scope;
      const nextOrigin = input.origin ?? previous.origin;
      const nextInferenceCategory =
        input.inferenceCategory === undefined
          ? previous.inferenceCategory
          : (input.inferenceCategory ?? undefined);
      const nextSensitivity = deriveSilanMemorySensitivity({
        kind: nextKind,
        origin: nextOrigin,
        inferenceCategory: nextInferenceCategory,
        sensitivity: input.sensitivity ?? previous.sensitivity,
      });
      const nextStatus: SilanMemoryStatus =
        input.status ?? (previous.status === "paused" ? "paused" : "active");
      const nextPinned = input.pinned ?? (nextStatus === "active" ? previous.pinned : false);
      if (nextPinned) {
        if (nextStatus !== "active") {
          return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
        }
        const pinnedCount = yield* countPinnedInBucket(owner, nextScope, previous.id);
        if (pinnedCount >= SILAN_MEMORY_PINNED_LIMIT) {
          return yield* new SilanMemoryStoreError({ reason: "pinnedLimitReached" });
        }
      }

      const nextTags =
        input.tags === undefined
          ? previous.tags
          : input.tags === null
            ? undefined
            : [...input.tags];
      const nextSupportingSources =
        input.supportingSources === undefined
          ? previous.supportingSources
          : input.supportingSources === null
            ? undefined
            : [...input.supportingSources];
      const nextContextUse =
        input.contextUse === undefined ? previous.contextUse : (input.contextUse ?? undefined);
      const nextAuthor = input.author ?? previous.author;
      // Non-user revisions can never carry confirmed=1 — the tier downgrade
      // trigger additionally forbids inferring over stated/claimed rows.
      const nextConfirmed =
        nextAuthor.kind === "user" ? (input.confirmed ?? previous.confirmed) : false;
      const nextEntry = decodeEntry({
        id: nextId,
        lineageId: previous.lineageId,
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        revision: SilanRevision.make(previous.revision + 1),
        scope: nextScope,
        conversationId:
          nextScope.kind === "conversation" ? nextScope.conversationId : previous.conversationId,
        kind: nextKind,
        origin: nextOrigin,
        author: nextAuthor,
        status: nextStatus,
        tier: deriveSilanMemoryTier({
          origin: nextOrigin,
          authorKind: nextAuthor.kind,
          confirmed: nextConfirmed,
        }),
        sensitivity: nextSensitivity,
        confirmed: nextConfirmed,
        pinned: nextPinned,
        summary: summarizeSilanMemoryBody(input.summary ?? body),
        body,
        ...(nextTags && nextTags.length > 0 ? { tags: nextTags } : {}),
        ...(nextRuleKey !== undefined ? { ruleKey: nextRuleKey } : {}),
        ...(nextRuleValue !== undefined ? { ruleValue: nextRuleValue } : {}),
        ...(nextContextUse !== undefined ? { contextUse: nextContextUse } : {}),
        ...(nextInferenceCategory !== undefined
          ? { inferenceCategory: nextInferenceCategory }
          : {}),
        source: input.source === undefined ? previous.source : input.source,
        ...(nextSupportingSources && nextSupportingSources.length > 0
          ? { supportingSources: nextSupportingSources }
          : {}),
        evidenceQuote:
          input.evidenceQuote === undefined
            ? previous.evidenceQuote
            : normalizeEvidenceQuote(input.evidenceQuote),
        reference: input.reference === undefined ? previous.reference : input.reference,
        validFrom: IsoDateTime.make(now),
        validUntil: null,
        expiresAt:
          input.expiresAt === undefined
            ? previous.expiresAt
            : input.expiresAt === null
              ? null
              : IsoDateTime.make(input.expiresAt),
        supersededBy: null,
        conflictWithId: null,
        consolidationBatchId: previous.consolidationBatchId,
        hitCount: previous.hitCount,
        lastUsedAt: previous.lastUsedAt,
        createdAt: IsoDateTime.make(now),
        updatedAt: IsoDateTime.make(now),
      });

      if (isLivingStatus(previousRow.status)) {
        onPreRemoval?.({ kind: "entry", owner, action: "supersede", row: previousRow });
      }
      yield* insertEntryRow(nextEntry);
      yield* insertEdgeRow(owner, {
        childId: nextId,
        parentId: previous.id,
        relation: "derivedFrom",
        createdAt: now,
      });
      const userSaid = normalizeTransitionUserSaid(input.transitionUserSaid);
      yield* insertTransitionRow(
        owner,
        decodeTransition({
          memoryId: nextEntry.id,
          lineageId: nextEntry.lineageId,
          fromMemoryId: previous.id,
          fromSummary: previous.summary,
          userSaid,
          changedAt: IsoDateTime.make(now),
        }),
      );
      yield* sql`
        UPDATE silan_memory_entries
        SET status = 'superseded', superseded_by = ${nextId}, valid_until = ${now}, updated_at = ${now}, pinned = 0
        WHERE position = ${previousRow.position}
      `.pipe(Effect.orDie);
      if (previousRow.status === "active") {
        yield* removeFts(previousRow.position);
      }
      // A superseded-by-correction kills everything inferred from the old
      // version — except the successor that supersedes it.
      yield* cascadeInvalidateDownstream(owner, [previous.id], {
        now,
        causeMemoryId: previous.id,
        excludeIds: [nextId],
      });
      return nextEntry;
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const confirm = Effect.fn("SilanMemoryStore.confirm")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision: SilanRevision;
        readonly now?: string | undefined;
      },
    ) {
      const row = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const confirmableWorkingRule =
        row.kind === "workingRule" &&
        row.status === "active" &&
        row.origin === "silanInferred" &&
        row.confirmed === 0 &&
        (row.expiresAt === null || row.expiresAt > now);
      if (row.status !== "candidate" && !confirmableWorkingRule) {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const nextRevision = SilanRevision.make(row.revision + 1);
      const nextContextUse = confirmableWorkingRule ? "privateDefault" : row.contextUse;
      const nextExpiresAt = confirmableWorkingRule ? null : row.expiresAt;
      // User confirmation promotes the row to claimed (or stated when the row
      // is already user-authored userStated).
      const nextTier = deriveSilanMemoryTier({
        origin: row.origin,
        authorKind: row.authorKind,
        confirmed: true,
      });
      yield* sql`
        UPDATE silan_memory_entries
        SET status = 'active', confirmed = 1, tier = ${nextTier},
          context_use = ${nextContextUse},
          expires_at = ${nextExpiresAt}, revision = ${nextRevision}, updated_at = ${now}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      const updated = entryFromRow({
        ...row,
        status: "active",
        tier: nextTier,
        confirmed: 1,
        contextUse: nextContextUse,
        expiresAt: nextExpiresAt,
        revision: nextRevision,
        updatedAt: now,
      });
      yield* upsertFts(row.position, updated);
      return updated;
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const pause = Effect.fn("SilanMemoryStore.pause")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision: SilanRevision;
        readonly now?: string | undefined;
      },
    ) {
      const row = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      if (row.status !== "active") {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const nextRevision = SilanRevision.make(row.revision + 1);
      yield* sql`
        UPDATE silan_memory_entries
        SET status = 'paused', revision = ${nextRevision}, updated_at = ${now}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      yield* removeFts(row.position);
      return entryFromRow({
        ...row,
        status: "paused",
        revision: nextRevision,
        updatedAt: now,
      });
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const resume = Effect.fn("SilanMemoryStore.resume")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision: SilanRevision;
        readonly now?: string | undefined;
      },
    ) {
      const row = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      if (row.status !== "paused" || (row.expiresAt !== null && row.expiresAt <= now)) {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const nextRevision = SilanRevision.make(row.revision + 1);
      yield* sql`
        UPDATE silan_memory_entries
        SET status = 'active', revision = ${nextRevision}, updated_at = ${now}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      const updated = entryFromRow({
        ...row,
        status: "active",
        revision: nextRevision,
        updatedAt: now,
      });
      yield* upsertFts(row.position, updated);
      return updated;
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const setPinned = Effect.fn("SilanMemoryStore.setPinned")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision: SilanRevision;
        readonly pinned: boolean;
        readonly now?: string | undefined;
      },
    ) {
      const row = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      if (row.status !== "active") {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      if (input.pinned && row.pinned === 0) {
        const pinnedCount = yield* countPinnedInBucket(
          owner,
          scopeFromRow(row),
          SilanMemoryId.make(row.id),
        );
        if (pinnedCount >= SILAN_MEMORY_PINNED_LIMIT) {
          return yield* new SilanMemoryStoreError({ reason: "pinnedLimitReached" });
        }
      }
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const nextRevision = SilanRevision.make(row.revision + 1);
      const pinnedInt = Number(input.pinned);
      yield* sql`
        UPDATE silan_memory_entries
        SET pinned = ${pinnedInt}, revision = ${nextRevision}, updated_at = ${now}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      return entryFromRow({
        ...row,
        pinned: pinnedInt,
        revision: nextRevision,
        updatedAt: now,
      });
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const setScope = Effect.fn("SilanMemoryStore.setScope")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision: SilanRevision;
        readonly scope: SilanMemoryScope;
        readonly now?: string | undefined;
      },
    ) {
      const row = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      if (row.status !== "active" && row.status !== "paused") {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const scopeCols = decomposeScope(
        input.scope,
        row.conversationId === null ? null : SilanConversationId.make(row.conversationId),
      );
      if (row.pinned === 1) {
        const pinnedCount = yield* countPinnedInBucket(
          owner,
          input.scope,
          SilanMemoryId.make(row.id),
        );
        if (pinnedCount >= SILAN_MEMORY_PINNED_LIMIT) {
          return yield* new SilanMemoryStoreError({ reason: "pinnedLimitReached" });
        }
      }
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const nextRevision = SilanRevision.make(row.revision + 1);
      yield* sql`
        UPDATE silan_memory_entries
        SET
          scope_kind = ${scopeCols.scopeKind},
          space_id = ${scopeCols.spaceId},
          conversation_id = ${scopeCols.conversationId},
          bot_id = ${scopeCols.botId},
          revision = ${nextRevision},
          updated_at = ${now}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      const updated = entryFromRow({
        ...row,
        scopeKind: scopeCols.scopeKind,
        spaceId: scopeCols.spaceId,
        conversationId: scopeCols.conversationId,
        botId: scopeCols.botId,
        revision: nextRevision,
        updatedAt: now,
      });
      yield* upsertFts(row.position, updated);
      return updated;
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  return {
    record,
    revise,
    confirm,
    pause,
    resume,
    setPinned,
    setScope,
  };
}
