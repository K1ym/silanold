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
  type SilanMemoryEntry,
  deriveSilanMemoryScopeReason,
  deriveSilanMemorySensitivity,
  deriveSilanMemoryTier,
  summarizeSilanMemoryBody,
  type SilanMemoryScope,
  type SilanMemoryStatus,
} from "@t3tools/contracts/silan/memory";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { memoryFactIdentity } from "../SilanMemoryGuard.ts";
import { checkAutomaticRecording, FICTION_TAG, markFiction } from "./recordingPolicy.ts";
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
  { sql, random, readOffLimitsCategories }: SilanMemoryStoreDeps,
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

  const writeVersion = Effect.fn("SilanMemoryStore.writeVersion")(function* (
    owner: SilanMemoryOwner,
    proposed: SilanMemoryEntry,
    previousRow?: EntryRow,
    userText?: string | null,
  ) {
    const matches = yield* shared.activeMatches(
      owner,
      proposed,
      previousRow ? SilanMemoryId.make(previousRow.id) : undefined,
    );
    const duplicate = matches.find(({ equivalent }) => equivalent);
    const reuse =
      !previousRow &&
      duplicate &&
      !(proposed.tier === "stated" && duplicate.row.tier !== "stated") &&
      !(proposed.pinned && !duplicate.row.pinned);
    const head = previousRow ?? (reuse ? duplicate.row : matches[0]?.row);
    const now = proposed.updatedAt;
    if (proposed.pinned && !previousRow && !head?.pinned) {
      const pinnedCount = yield* countPinnedInBucket(owner, proposed.scope);
      if (pinnedCount >= SILAN_MEMORY_PINNED_LIMIT) {
        return yield* new SilanMemoryStoreError({ reason: "pinnedLimitReached" });
      }
    }
    if (!head) {
      yield* insertEntryRow(proposed);
      return proposed;
    }
    if (proposed.tier === "inferred" && !reuse && (head.tier !== "inferred" || head.pinned)) {
      return yield* new SilanMemoryStoreError({ reason: "conflict" });
    }
    const previous = entryFromRow(head);
    const nextEntry = reuse
      ? previous
      : {
          ...proposed,
          lineageId: previous.lineageId,
          revision: SilanRevision.make(previous.revision + 1),
          pinned: previousRow ? proposed.pinned : previous.pinned || proposed.pinned,
        };
    const nextId = nextEntry.id;
    if (!reuse) {
      yield* insertEntryRow(nextEntry);
      yield* supersede(owner, head, nextEntry, userText);
    } else if (matches.length > 1) {
      yield* upsertFts(head.position, previous);
    }
    for (const { row } of matches) {
      if (row.id === head.id) continue;
      if (proposed.tier === "inferred" && (row.tier !== "inferred" || row.pinned)) {
        return yield* new SilanMemoryStoreError({ reason: "conflict" });
      }
      // Legacy stores may already have several heads for this subject.
      onPreRemoval?.({ kind: "entry", owner, action: "supersede", row });
      yield* sql`
        UPDATE silan_memory_entries SET status = 'superseded', superseded_by = ${nextId},
          valid_until = ${now}, updated_at = ${now}, pinned = 0 WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      yield* removeFts(row.position);
      yield* shared.recordSystemTransition(owner, row, nextId, now);
      yield* cascadeInvalidateDownstream(owner, [row.id], { now, excludeIds: [nextId] });
    }
    return nextEntry;
  });

  const supersede = Effect.fn("SilanMemoryStore.supersede")(function* (
    owner: SilanMemoryOwner,
    previousRow: EntryRow,
    nextEntry: SilanMemoryEntry,
    userText?: string | null,
  ) {
    const previous = entryFromRow(previousRow);
    const now = nextEntry.updatedAt;
    const nextId = nextEntry.id;
    if (isLivingStatus(previousRow.status)) {
      onPreRemoval?.({ kind: "entry", owner, action: "supersede", row: previousRow });
    }

    yield* insertEdgeRow(owner, {
      childId: nextId,
      parentId: previous.id,
      relation: "derivedFrom",
      createdAt: now,
    });
    const userSaid = normalizeTransitionUserSaid(userText);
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
  });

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

      const conversationId =
        input.scope.kind === "conversation"
          ? input.scope.conversationId
          : (input.conversationId ?? null);
      const configuredOffLimits =
        input.author.kind !== "user" && readOffLimitsCategories
          ? yield* readOffLimitsCategories()
          : undefined;
      const fictional =
        input.author.kind !== "user" &&
        (yield* checkAutomaticRecording(
          sql,
          owner,
          conversationId,
          [input.turnText, input.evidenceQuote, body, input.summary, ...(input.tags ?? [])].join(
            "\n",
          ),
          effectiveInferenceCategory,
          configuredOffLimits,
        ));
      let scope = input.scope;
      if (fictional) {
        if (!conversationId || input.author.kind === "bot")
          return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
        scope = {
          kind: "conversation",
          conversationId,
          ...("spaceId" in scope && scope.spaceId ? { spaceId: scope.spaceId } : {}),
        };
      }
      const tags = fictional ? markFiction(input.tags) : input.tags;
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
          sameScope(current.scope, scope);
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
      if (pinned && status !== "active") {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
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
      const proposed = decodeEntry({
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
        ...(tags && tags.length > 0 ? { tags: [...tags] } : {}),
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
        scopeReason: deriveSilanMemoryScopeReason({
          scope,
          status,
          origin: input.origin,
          kind: input.kind,
          sensitivity,
          ...(tags && tags.length > 0 ? { tags } : {}),
          ...(effectiveInferenceCategory !== undefined
            ? { inferenceCategory: effectiveInferenceCategory }
            : {}),
        }),
        supersededBy: null,
        conflictWithId: input.conflictWithId ?? null,
        consolidationBatchId: input.consolidationBatchId ?? null,
        hitCount: 0,
        lastUsedAt: null,
        createdAt: IsoDateTime.make(now),
        updatedAt: IsoDateTime.make(now),
      });

      const entry = yield* writeVersion(owner, proposed, undefined, input.transitionUserSaid);
      if (entry.id !== id) return entry;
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
        // An active predecessor already owns the successor's single transition slot.
        if (entry.revision > 1) return entry;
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
      let nextScope = input.scope ?? previous.scope;
      const nextOrigin = input.origin ?? previous.origin;
      const nextInferenceCategory =
        input.inferenceCategory === undefined
          ? previous.inferenceCategory
          : (input.inferenceCategory ?? undefined);
      const nextAuthor = input.author ?? previous.author;
      let nextTags = input.tags === undefined ? previous.tags : input.tags;
      if (nextAuthor.kind !== "user") {
        const conversationId = input.conversationId ?? previous.conversationId;
        const fictional = yield* checkAutomaticRecording(
          sql,
          owner,
          conversationId,
          [
            input.turnText,
            input.evidenceQuote,
            body,
            input.summary,
            previous.body,
            ...(input.tags ?? []),
          ].join("\n"),
          nextInferenceCategory,
        );
        if (fictional || previous.tags?.includes(FICTION_TAG)) {
          if (
            previous.scope.kind !== "conversation" ||
            previous.scope.conversationId !== conversationId
          ) {
            return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
          }
          nextScope = previous.scope;
          nextTags = markFiction(nextTags ?? undefined);
        }
      }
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

      const nextSupportingSources =
        input.supportingSources === undefined
          ? previous.supportingSources
          : input.supportingSources === null
            ? undefined
            : [...input.supportingSources];
      const nextContextUse =
        input.contextUse === undefined ? previous.contextUse : (input.contextUse ?? undefined);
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
        scopeReason: deriveSilanMemoryScopeReason({
          scope: nextScope,
          status: nextStatus,
          origin: nextOrigin,
          kind: nextKind,
          sensitivity: nextSensitivity,
          ...(nextTags && nextTags.length > 0 ? { tags: nextTags } : {}),
          ...(nextInferenceCategory !== undefined
            ? { inferenceCategory: nextInferenceCategory }
            : {}),
        }),
        supersededBy: null,
        conflictWithId: null,
        consolidationBatchId: previous.consolidationBatchId,
        hitCount: previous.hitCount,
        lastUsedAt: previous.lastUsedAt,
        createdAt: IsoDateTime.make(now),
        updatedAt: IsoDateTime.make(now),
      });

      if (
        nextStatus === "active" &&
        previous.status === "active" &&
        sameScope(nextScope, previous.scope) &&
        previous.kind === nextKind &&
        previous.tier === nextEntry.tier &&
        memoryFactIdentity(body).content === memoryFactIdentity(previous.body).content &&
        nextTags === previous.tags &&
        input.summary === undefined &&
        input.pinned === undefined &&
        input.ruleValue === undefined &&
        input.ruleKey === undefined &&
        nextEntry.confirmed === previous.confirmed &&
        input.sensitivity === undefined &&
        input.expiresAt === undefined &&
        input.contextUse === undefined &&
        input.inferenceCategory === undefined &&
        input.reference === undefined &&
        input.supportingSources === undefined &&
        nextOrigin === previous.origin
      )
        return previous;
      return yield* writeVersion(owner, nextEntry, previousRow, input.transitionUserSaid);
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
      if (row.status !== "active" && row.status !== "paused" && row.status !== "candidate") {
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
