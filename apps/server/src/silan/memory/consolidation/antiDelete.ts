import {
  SilanMemoryId,
  type SilanConversationId,
  type SilanRunId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanMemoryRestorationId,
  type SilanMemoryRestorationAttemptedAction,
  type SilanMemoryRestorationRecord,
} from "@t3tools/contracts/silan/memory";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { SilanOwner, SilanStore } from "../../foundation/SilanStore.ts";
import type { SilanMemoryStoreShared } from "../store/shared.ts";
import {
  entryFromRow,
  type EntryRow,
  type SilanMemoryOwner,
  type SilanMemoryPreRemovalEvent,
} from "../store/types.ts";
import {
  ownerBucketKey,
  restorationFromRow,
  suppressionKey,
  type RunMemoryGuard,
} from "./shared.ts";

export function makeMemoryAntiDelete(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly store: SilanStore["Service"];
  readonly shared: SilanMemoryStoreShared;
}) {
  const { sql, random, store, shared } = deps;
  const activeGuardsByRunKey = new Map<
    string,
    { readonly ownerKey: string; readonly guard: RunMemoryGuard }
  >();
  const activeRunKeysByOwner = new Map<string, Set<string>>();
  let anonymousGuardSequence = 0;

  const activeGuardsForOwner = (ownerKey: string): ReadonlyArray<RunMemoryGuard> => {
    const runKeys = activeRunKeysByOwner.get(ownerKey);
    if (!runKeys || runKeys.size === 0) return [];
    const guards: RunMemoryGuard[] = [];
    for (const runKey of runKeys) {
      const entry = activeGuardsByRunKey.get(runKey);
      if (entry) guards.push(entry.guard);
    }
    return guards;
  };

  const propagateAuthorizedRetraction = (ownerKey: string, memoryId: SilanMemoryId) => {
    for (const activeGuard of activeGuardsForOwner(ownerKey)) {
      activeGuard.authorizedRetractIds.add(memoryId);
    }
  };

  const handlePreRemovalEvent = (event: SilanMemoryPreRemovalEvent) => {
    const guards = activeGuardsForOwner(ownerBucketKey(event.owner));
    if (guards.length === 0) return;
    if (event.kind === "entry") {
      const id = SilanMemoryId.make(event.row.id);
      for (const guard of guards) {
        if (!guard.capturedBeforeRows.has(id)) {
          guard.capturedBeforeRows.set(id, event.row);
        }
      }
      return;
    }
    const key = suppressionKey(event.scopeKind, event.scopeId, event.ruleKey);
    for (const guard of guards) {
      guard.capturedBlockSuppressions.add(key);
    }
  };

  const recordClientIntentionalRemoval = (owner: SilanMemoryOwner, id: string) => {
    const guards = activeGuardsForOwner(ownerBucketKey(owner));
    if (guards.length === 0) return;
    for (const guard of guards) {
      guard.clientIntentionalRemovals.add(id);
    }
  };

  // O(1) run start: records only the window timestamp and registers an in-memory watcher.
  // Never scans untouched memories before a run.
  const beginRunMemoryGuard = Effect.fn("SilanMemoryConsolidator.beginRunMemoryGuard")(function* (
    owner: SilanMemoryOwner,
    runId?: SilanRunId,
  ) {
    const startedAt = DateTime.formatIso(yield* DateTime.now);
    const ownerKey = ownerBucketKey(owner);
    const runKey =
      runId !== undefined
        ? `${ownerKey}\0${runId}`
        : `${ownerKey}\0anon-${++anonymousGuardSequence}`;
    const existing = activeGuardsByRunKey.get(runKey);
    if (existing) {
      existing.guard.release();
    }
    let released = false;
    const authorizedRetractIds = new Set<SilanMemoryId>();
    const guard: RunMemoryGuard = {
      ...(runId === undefined ? {} : { runId }),
      startedAt,
      capturedBeforeRows: new Map(),
      capturedBlockSuppressions: new Set(),
      clientIntentionalRemovals: new Set(),
      authorizedRetractIds,
      authorizeRetraction: (memoryId: SilanMemoryId) => {
        authorizedRetractIds.add(memoryId);
        propagateAuthorizedRetraction(ownerKey, memoryId);
      },
      release: () => {
        if (released) return;
        released = true;
        if (activeGuardsByRunKey.get(runKey)?.guard === guard) {
          activeGuardsByRunKey.delete(runKey);
        }
        const bucket = activeRunKeysByOwner.get(ownerKey);
        if (!bucket) return;
        bucket.delete(runKey);
        if (bucket.size === 0) activeRunKeysByOwner.delete(ownerKey);
      },
    };
    activeGuardsByRunKey.set(runKey, { ownerKey, guard });
    let bucket = activeRunKeysByOwner.get(ownerKey);
    if (!bucket) {
      bucket = new Set();
      activeRunKeysByOwner.set(ownerKey, bucket);
    }
    bucket.add(runKey);
    return guard;
  });

  // Shares the enclosing reconcile transaction span.
  const insertRestorationRecord = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    input: {
      readonly conversationId: SilanConversationId | null;
      readonly runId: SilanRunId | null;
      readonly beforeRow: EntryRow;
      readonly restoredRevision: number;
      readonly attemptedAction: SilanMemoryRestorationAttemptedAction;
      readonly reason: string;
      readonly now: string;
    },
  ) {
    const restorationId = SilanMemoryRestorationId.make(yield* random.uuidV4());
    const [inserted] = yield* sql<{ readonly position: number }>`
      INSERT INTO silan_memory_restorations (
        restoration_id, environment_id, owner_scope, conversation_id, run_id,
        memory_id, lineage_id, restored_revision, previous_status, attempted_action,
        reason, memory_summary, memory_body, acknowledged_at, created_at
      ) VALUES (
        ${restorationId}, ${owner.environmentId}, ${owner.ownerScope},
        ${input.conversationId}, ${input.runId},
        ${input.beforeRow.id}, ${input.beforeRow.lineageId}, ${input.restoredRevision},
        ${input.beforeRow.status}, ${input.attemptedAction}, ${input.reason},
        ${input.beforeRow.summary}, ${input.beforeRow.body}, ${null}, ${input.now}
      ) RETURNING position
    `.pipe(Effect.orDie);
    if (!inserted) return yield* Effect.die("Memory restoration insert returned no position.");
    return restorationFromRow({
      position: inserted.position,
      restorationId,
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      conversationId: input.conversationId,
      runId: input.runId,
      memoryId: input.beforeRow.id,
      lineageId: input.beforeRow.lineageId,
      restoredRevision: input.restoredRevision,
      previousStatus: input.beforeRow.status,
      attemptedAction: input.attemptedAction,
      reason: input.reason,
      memorySummary: input.beforeRow.summary,
      memoryBody: input.beforeRow.body,
      acknowledgedAt: null,
      createdAt: input.now,
    });
  });

  // O(rows changed by this run): queries only retracted/superseded rows in the run window via
  // silan_memory_entries_retracted_updated_idx plus any pre-removal captures from this run.
  const reconcilePostRun = Effect.fn("SilanMemoryConsolidator.reconcilePostRun")(function* (
    owner: SilanOwner,
    input: {
      readonly runId: SilanRunId;
      readonly conversationId: SilanConversationId;
      readonly guard: RunMemoryGuard;
      readonly authorizedRetractIds: ReadonlySet<SilanMemoryId>;
      readonly now?: string | undefined;
    },
  ) {
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    const { guard } = input;
    const ownerKey = ownerBucketKey(owner);
    for (const authorizedId of input.authorizedRetractIds) {
      guard.authorizedRetractIds.add(authorizedId);
      propagateAuthorizedRetraction(ownerKey, authorizedId);
    }
    const isAuthorizedRetraction = (id: SilanMemoryId) =>
      input.authorizedRetractIds.has(id) || guard.authorizedRetractIds.has(id);

    const changedRows = yield* sql<EntryRow>`
      SELECT ${shared.columns}
      FROM silan_memory_entries e
      WHERE e.environment_id = ${owner.environmentId}
        AND e.owner_scope = ${owner.ownerScope}
        AND e.status IN ('retracted', 'superseded')
        AND e.updated_at >= ${guard.startedAt}
    `.pipe(Effect.orDie);

    const changedById = new Map<SilanMemoryId, EntryRow>();
    for (const row of changedRows) {
      const id = SilanMemoryId.make(row.id);
      if (guard.capturedBeforeRows.has(id) || row.updatedAt > guard.startedAt) {
        changedById.set(id, row);
      }
    }

    const candidateIds = new Set<SilanMemoryId>(changedById.keys());
    for (const id of guard.capturedBeforeRows.keys()) {
      candidateIds.add(id);
    }

    if (candidateIds.size === 0) {
      return [] as ReadonlyArray<SilanMemoryRestorationRecord>;
    }

    const windowSupRows = yield* sql<{
      readonly scopeKind: string;
      readonly scopeId: string;
      readonly ruleKey: string;
      readonly updatedAt: string;
    }>`
      SELECT
        scope_kind AS scopeKind,
        scope_id AS scopeId,
        rule_key AS ruleKey,
        updated_at AS updatedAt
      FROM silan_memory_suppressions
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND mode = 'block'
        AND updated_at >= ${guard.startedAt}
    `.pipe(Effect.orDie);

    const windowBlockSuppressions = new Set<string>(guard.capturedBlockSuppressions);
    for (const sup of windowSupRows) {
      if (sup.updatedAt > guard.startedAt) {
        windowBlockSuppressions.add(suppressionKey(sup.scopeKind, sup.scopeId, sup.ruleKey));
      }
    }

    // Reconcile retractions and deletes before superseded rows so a restored successor prevents
    // unnecessarily reviving an older superseded revision in the same lineage.
    const orderedIds = [...candidateIds].toSorted((left, right) => {
      const leftSuperseded = changedById.get(left)?.status === "superseded" ? 1 : 0;
      const rightSuperseded = changedById.get(right)?.status === "superseded" ? 1 : 0;
      return leftSuperseded - rightSuperseded;
    });

    const restorations: SilanMemoryRestorationRecord[] = [];
    for (const memoryId of orderedIds) {
      const beforeRow = guard.capturedBeforeRows.get(memoryId);
      const currentFromWindow = changedById.get(memoryId);
      const lineageId = beforeRow?.lineageId ?? currentFromWindow?.lineageId ?? memoryId;

      if (isAuthorizedRetraction(memoryId)) continue;
      if (
        guard.clientIntentionalRemovals.has(memoryId) ||
        guard.clientIntentionalRemovals.has(lineageId)
      ) {
        continue;
      }

      const current =
        currentFromWindow !== undefined
          ? currentFromWindow
          : yield* shared.loadCurrentRow(owner, memoryId);

      if (!current) {
        if (!beforeRow) continue;
        const [livingSuccessor] = yield* sql<{ readonly present: number }>`
          SELECT 1 AS present
          FROM silan_memory_entries
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND lineage_id = ${beforeRow.lineageId}
            AND status IN ('active', 'paused', 'candidate')
          LIMIT 1
        `.pipe(Effect.orDie);
        if (livingSuccessor) continue;

        const restoredRevision = beforeRow.revision + 1;
        yield* shared.insertEntryRow(
          entryFromRow({ ...beforeRow, revision: restoredRevision, updatedAt: now }),
        );
        restorations.push(
          yield* insertRestorationRecord(owner, {
            conversationId: input.conversationId,
            runId: input.runId,
            beforeRow,
            restoredRevision,
            attemptedAction: "delete",
            reason: "Host restored memory deleted during run without explicit user forget intent.",
            now,
          }),
        );
        continue;
      }

      if (current.status === "retracted") {
        const priorStatus = beforeRow?.status ?? "active";
        const priorPinned = beforeRow?.pinned ?? 0;
        const priorValidUntil = beforeRow?.validUntil ?? null;
        const restoreSourceRow = beforeRow ?? {
          ...current,
          status: priorStatus,
          pinned: priorPinned,
          validUntil: priorValidUntil,
        };

        let attemptedAction: SilanMemoryRestorationAttemptedAction = "retract";
        const candidateRuleKeys = [
          restoreSourceRow.ruleKey,
          restoreSourceRow.inferenceCategory
            ? `inference:${restoreSourceRow.inferenceCategory}`
            : null,
          `memory:${restoreSourceRow.lineageId}`,
        ].filter((key): key is string => key !== null);
        for (const ruleKey of candidateRuleKeys) {
          const scopeVariants: ReadonlyArray<readonly [string, string]> = [
            ["global", "global"],
            ["global", ""],
            ...(restoreSourceRow.spaceId ? ([["space", restoreSourceRow.spaceId]] as const) : []),
            ...(restoreSourceRow.conversationId
              ? ([["conversation", restoreSourceRow.conversationId]] as const)
              : []),
          ];
          for (const [scopeKind, scopeId] of scopeVariants) {
            const key = suppressionKey(scopeKind, scopeId, ruleKey);
            if (!windowBlockSuppressions.has(key)) continue;
            const removed = yield* sql<{ readonly ruleKey: string }>`
              DELETE FROM silan_memory_suppressions
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND scope_kind = ${scopeKind}
                AND scope_id = ${scopeId}
                AND rule_key = ${ruleKey}
                AND mode = 'block'
              RETURNING rule_key AS ruleKey
            `.pipe(Effect.orDie);
            if (removed.length > 0) attemptedAction = "block";
          }
        }

        const restoredRevision = current.revision + 1;
        yield* sql`
          UPDATE silan_memory_entries
          SET status = ${priorStatus},
              pinned = ${priorPinned},
              valid_until = ${priorValidUntil},
              revision = ${restoredRevision},
              updated_at = ${now}
          WHERE position = ${current.position}
        `.pipe(Effect.orDie);
        yield* shared.upsertFts(
          current.position,
          entryFromRow({
            ...current,
            status: priorStatus,
            pinned: priorPinned,
            validUntil: priorValidUntil,
            revision: restoredRevision,
            updatedAt: now,
          }),
        );
        restorations.push(
          yield* insertRestorationRecord(owner, {
            conversationId: input.conversationId,
            runId: input.runId,
            beforeRow: restoreSourceRow,
            restoredRevision,
            attemptedAction,
            reason:
              attemptedAction === "block"
                ? "Host restored memory blocked during run without explicit user intent."
                : "Host restored memory retracted during run without explicit user forget intent.",
            now,
          }),
        );
        continue;
      }

      if (current.status === "superseded") {
        if (current.consolidationBatchId !== null) continue;
        const [livingSuccessor] = yield* sql<{ readonly present: number }>`
          SELECT 1 AS present
          FROM silan_memory_entries
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND (lineage_id = ${current.lineageId} OR lineage_id = (
              SELECT lineage_id FROM silan_memory_entries WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope} AND memory_id = ${current.supersededBy}
            ))
            AND status IN ('active', 'paused', 'candidate')
          LIMIT 1
        `.pipe(Effect.orDie);
        if (livingSuccessor) continue;
        if (
          current.supersededBy !== null &&
          isAuthorizedRetraction(SilanMemoryId.make(current.supersededBy))
        ) {
          continue;
        }

        const priorStatus = beforeRow?.status ?? "active";
        const priorPinned = beforeRow?.pinned ?? 0;
        const priorValidUntil = beforeRow?.validUntil ?? null;
        const restoreSourceRow = beforeRow ?? {
          ...current,
          status: priorStatus,
          pinned: priorPinned,
          validUntil: priorValidUntil,
        };
        const restoredRevision = current.revision + 1;
        yield* sql`
          UPDATE silan_memory_entries
          SET status = ${priorStatus},
              pinned = ${priorPinned},
              superseded_by = NULL,
              valid_until = ${priorValidUntil},
              revision = ${restoredRevision},
              updated_at = ${now}
          WHERE position = ${current.position}
        `.pipe(Effect.orDie);
        yield* shared.upsertFts(
          current.position,
          entryFromRow({
            ...current,
            status: priorStatus,
            pinned: priorPinned,
            supersededBy: null,
            validUntil: priorValidUntil,
            revision: restoredRevision,
            updatedAt: now,
          }),
        );
        restorations.push(
          yield* insertRestorationRecord(owner, {
            conversationId: input.conversationId,
            runId: input.runId,
            beforeRow: restoreSourceRow,
            restoredRevision,
            attemptedAction: "retract",
            reason:
              "Host restored memory whose revision head disappeared without explicit user forget intent.",
            now,
          }),
        );
      }
    }

    if (restorations.length > 0) {
      yield* store.advanceEpoch(owner, now);
    }
    return restorations;
  });

  return {
    handlePreRemovalEvent,
    recordClientIntentionalRemoval,
    beginRunMemoryGuard,
    reconcilePostRun,
  };
}
