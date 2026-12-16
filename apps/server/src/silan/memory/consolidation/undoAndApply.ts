import { IsoDateTime } from "@t3tools/contracts";
import { SilanMemoryId, SilanRevision } from "@t3tools/contracts/silan/domain";
import {
  deriveSilanMemoryTier,
  type SilanMemoryConsolidationBatchId,
  type SilanMemoryConsolidationOperation,
} from "@t3tools/contracts/silan/memory";
import { SilanMemoryConsolidationError } from "@t3tools/contracts/silan/protocol";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { SilanOwner, SilanStore } from "../../foundation/SilanStore.ts";
import {
  protectedMemoryReasonForConsolidation,
  type ValidatedConsolidationDraftOp,
} from "../SilanMemoryGuard.ts";
import type { SilanMemoryStoreShared } from "../store/shared.ts";
import { decodeEntry, entryFromRow, type EntryRow, type SilanMemoryOwner } from "../store/types.ts";
import {
  batchFromRow,
  decodeSnapshots,
  rowMatchesSnapshot,
  serializeRow,
  type BatchRow,
  type ConsolidationSnapshot,
} from "./shared.ts";

export function makeConsolidationUndoAndApply(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly store: SilanStore["Service"];
  readonly shared: SilanMemoryStoreShared;
}) {
  const { sql, random, store, shared } = deps;

  // Children derived from a superseded source keep their dependency by
  // re-pointing the same edge at the consolidating successor, so a later
  // retraction of the successor still invalidates them.
  const reparentDownstreamEdges = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    fromParentId: string,
    toParentId: SilanMemoryId,
    now: string,
  ) {
    yield* sql`
      INSERT OR IGNORE INTO silan_memory_edges (
        environment_id, owner_scope, child_id, parent_id, relation, created_at
      )
      SELECT environment_id, owner_scope, child_id, ${toParentId}, relation, ${now}
      FROM silan_memory_edges
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND parent_id = ${fromParentId}
        AND child_id <> ${toParentId}
    `.pipe(Effect.orDie);
  });

  // Shares the enclosing consolidation transaction span.
  const applyValidatedDraftInTx = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    input: {
      readonly batchId: SilanMemoryConsolidationBatchId;
      readonly expectedRevisions: ReadonlyMap<SilanMemoryId, number>;
      readonly operations: ReadonlyArray<ValidatedConsolidationDraftOp>;
      readonly now: string;
    },
  ) {
    const appliedOps: SilanMemoryConsolidationOperation[] = [];
    const snapshots: ConsolidationSnapshot[] = [];

    for (const op of input.operations) {
      if (op.op === "merge") {
        const sourceRows: EntryRow[] = [];
        for (const sourceId of op.sourceIds) {
          const row = yield* shared.loadCurrentRow(owner, sourceId);
          const expectedRev = input.expectedRevisions.get(sourceId);
          if (!row || row.status !== "active" || row.revision !== expectedRev) {
            return yield* new SilanMemoryConsolidationError({
              reason: "invalidDraft",
              detail: `Memory "${sourceId}" changed before draft application.`,
            });
          }
          if (protectedMemoryReasonForConsolidation(entryFromRow(row)) !== null) {
            return yield* new SilanMemoryConsolidationError({
              reason: "invalidDraft",
              detail: `Memory "${sourceId}" became protected before draft application.`,
            });
          }
          sourceRows.push(row);
        }
        const keepRow = sourceRows.find((row) => row.id === op.keepId) ?? sourceRows[0]!;
        const keepEntry = entryFromRow(keepRow);
        const createdId = SilanMemoryId.make(yield* random.uuidV4());

        const mergedSupporting: Array<{
          readonly kind: "userMessage" | "workResult" | "workVerification" | "note";
          readonly id: string;
          readonly revision: SilanRevision;
        }> = [];
        const seenSources = new Set<string>();
        const pushSource = (
          source:
            | {
                readonly kind: "userMessage" | "workResult" | "workVerification" | "note";
                readonly id: string;
                readonly revision: SilanRevision;
              }
            | null
            | undefined,
        ) => {
          if (!source) return;
          const key = `${source.kind}:${source.id}:${source.revision}`;
          if (seenSources.has(key)) return;
          seenSources.add(key);
          mergedSupporting.push(source);
        };
        for (const row of sourceRows) {
          const entry = entryFromRow(row);
          if (entry.id !== keepEntry.id) pushSource(entry.source);
          for (const extra of entry.supportingSources ?? []) pushSource(extra);
        }

        const nextEntry = decodeEntry({
          ...keepEntry,
          id: createdId,
          lineageId: keepEntry.lineageId,
          revision: SilanRevision.make(keepEntry.revision + 1),
          origin: "consolidated",
          author: { kind: "system" },
          status: "active",
          tier: "inferred",
          confirmed: false,
          pinned: false,
          summary: op.mergedSummary,
          body: op.mergedBody,
          ...(mergedSupporting.length > 0 ? { supportingSources: mergedSupporting } : {}),
          validFrom: IsoDateTime.make(input.now),
          validUntil: null,
          supersededBy: null,
          conflictWithId: null,
          consolidationBatchId: input.batchId,
          createdAt: IsoDateTime.make(input.now),
          updatedAt: IsoDateTime.make(input.now),
        });
        yield* shared.insertEntryRow(nextEntry);
        for (const sourceRow of sourceRows) {
          yield* shared.insertEdgeRow(owner, {
            childId: createdId,
            parentId: SilanMemoryId.make(sourceRow.id),
            relation: "consolidatedFrom",
            createdAt: input.now,
          });
          yield* reparentDownstreamEdges(owner, sourceRow.id, createdId, input.now);
        }
        const insertedRow = yield* shared.loadCurrentRow(owner, createdId);
        if (!insertedRow) {
          return yield* Effect.die("Merged memory row missing immediately after insert.");
        }
        snapshots.push({ memoryId: createdId, before: null, after: serializeRow(insertedRow) });

        for (const sourceRow of sourceRows) {
          const before = serializeRow(sourceRow);
          yield* sql`
            UPDATE silan_memory_entries
            SET status = 'superseded',
                superseded_by = ${createdId},
                valid_until = ${input.now},
                pinned = 0,
                consolidation_batch_id = ${input.batchId},
                updated_at = ${input.now}
            WHERE position = ${sourceRow.position}
          `.pipe(Effect.orDie);
          yield* shared.removeFts(sourceRow.position);
          snapshots.push({
            memoryId: sourceRow.id,
            before,
            after: serializeRow({
              ...sourceRow,
              status: "superseded",
              supersededBy: createdId,
              validUntil: input.now,
              pinned: 0,
              consolidationBatchId: input.batchId,
              updatedAt: input.now,
            }),
          });
        }
        appliedOps.push({
          op: "merge",
          sourceIds: op.sourceIds,
          keepId: op.keepId,
          createdMemoryId: createdId,
          mergedBody: op.mergedBody,
          mergedSummary: op.mergedSummary,
        });
      } else if (op.op === "rewrite") {
        const row = yield* shared.loadCurrentRow(owner, op.memoryId);
        const expectedRev = input.expectedRevisions.get(op.memoryId);
        if (!row || row.status !== "active" || row.revision !== expectedRev) {
          return yield* new SilanMemoryConsolidationError({
            reason: "invalidDraft",
            detail: `Memory "${op.memoryId}" changed before draft application.`,
          });
        }
        const entry = entryFromRow(row);
        if (protectedMemoryReasonForConsolidation(entry) !== null) {
          return yield* new SilanMemoryConsolidationError({
            reason: "invalidDraft",
            detail: `Memory "${op.memoryId}" became protected before draft application.`,
          });
        }
        const createdId = SilanMemoryId.make(yield* random.uuidV4());
        const nextEntry = decodeEntry({
          ...entry,
          id: createdId,
          lineageId: entry.lineageId,
          revision: SilanRevision.make(entry.revision + 1),
          origin: "consolidated",
          author: { kind: "system" },
          status: "active",
          tier: "inferred",
          confirmed: false,
          pinned: false,
          summary: op.summary,
          body: op.body,
          validFrom: IsoDateTime.make(input.now),
          validUntil: null,
          supersededBy: null,
          conflictWithId: null,
          consolidationBatchId: input.batchId,
          createdAt: IsoDateTime.make(input.now),
          updatedAt: IsoDateTime.make(input.now),
        });
        yield* shared.insertEntryRow(nextEntry);
        yield* shared.insertEdgeRow(owner, {
          childId: createdId,
          parentId: SilanMemoryId.make(row.id),
          relation: "consolidatedFrom",
          createdAt: input.now,
        });
        yield* reparentDownstreamEdges(owner, row.id, createdId, input.now);
        const insertedRow = yield* shared.loadCurrentRow(owner, createdId);
        if (!insertedRow) {
          return yield* Effect.die("Rewritten memory row missing immediately after insert.");
        }
        snapshots.push({ memoryId: createdId, before: null, after: serializeRow(insertedRow) });

        const before = serializeRow(row);
        yield* sql`
          UPDATE silan_memory_entries
          SET status = 'superseded',
              superseded_by = ${createdId},
              valid_until = ${input.now},
              pinned = 0,
              consolidation_batch_id = ${input.batchId},
              updated_at = ${input.now}
          WHERE position = ${row.position}
        `.pipe(Effect.orDie);
        yield* shared.removeFts(row.position);
        snapshots.push({
          memoryId: row.id,
          before,
          after: serializeRow({
            ...row,
            status: "superseded",
            supersededBy: createdId,
            validUntil: input.now,
            pinned: 0,
            consolidationBatchId: input.batchId,
            updatedAt: input.now,
          }),
        });
        appliedOps.push({
          op: "rewrite",
          memoryId: op.memoryId,
          createdMemoryId: createdId,
          previousBody: entry.body,
          body: op.body,
          summary: op.summary,
        });
      } else if (op.op === "proposeRetire") {
        const row = yield* shared.loadCurrentRow(owner, op.memoryId);
        const expectedRev = input.expectedRevisions.get(op.memoryId);
        if (!row || row.status !== "active" || row.revision !== expectedRev) {
          return yield* new SilanMemoryConsolidationError({
            reason: "invalidDraft",
            detail: `Memory "${op.memoryId}" changed before draft application.`,
          });
        }
        if (protectedMemoryReasonForConsolidation(entryFromRow(row)) !== null) {
          return yield* new SilanMemoryConsolidationError({
            reason: "invalidDraft",
            detail: `Memory "${op.memoryId}" became protected before draft application.`,
          });
        }
        const before = serializeRow(row);
        const nextRevision = row.revision + 1;
        yield* sql`
          UPDATE silan_memory_entries
          SET status = 'candidate',
              revision = ${nextRevision},
              consolidation_batch_id = ${input.batchId},
              updated_at = ${input.now}
          WHERE position = ${row.position}
        `.pipe(Effect.orDie);
        yield* shared.removeFts(row.position);
        snapshots.push({
          memoryId: row.id,
          before,
          after: serializeRow({
            ...row,
            status: "candidate",
            revision: nextRevision,
            consolidationBatchId: input.batchId,
            updatedAt: input.now,
          }),
        });
        appliedOps.push({ op: "proposeRetire", memoryId: op.memoryId, reason: op.reason });
      } else {
        const row = yield* shared.loadCurrentRow(owner, op.memoryId);
        const expectedRev = input.expectedRevisions.get(op.memoryId);
        if (!row || row.status !== "active" || row.revision !== expectedRev) {
          return yield* new SilanMemoryConsolidationError({
            reason: "invalidDraft",
            detail: `Memory "${op.memoryId}" changed before draft application.`,
          });
        }
        if (protectedMemoryReasonForConsolidation(entryFromRow(row)) !== null) {
          return yield* new SilanMemoryConsolidationError({
            reason: "invalidDraft",
            detail: `Memory "${op.memoryId}" became protected before draft application.`,
          });
        }
        const before = serializeRow(row);
        const nextRevision = row.revision + 1;
        yield* sql`
          UPDATE silan_memory_entries
          SET status = 'candidate',
              conflict_with_id = ${op.conflictWithId},
              revision = ${nextRevision},
              consolidation_batch_id = ${input.batchId},
              updated_at = ${input.now}
          WHERE position = ${row.position}
        `.pipe(Effect.orDie);
        yield* shared.removeFts(row.position);
        snapshots.push({
          memoryId: row.id,
          before,
          after: serializeRow({
            ...row,
            status: "candidate",
            conflictWithId: op.conflictWithId,
            revision: nextRevision,
            consolidationBatchId: input.batchId,
            updatedAt: input.now,
          }),
        });
        appliedOps.push({
          op: "flagConflict",
          memoryId: op.memoryId,
          conflictWithId: op.conflictWithId,
          reason: op.reason,
        });
      }
    }

    return { appliedOps, snapshots };
  });

  const undoConsolidationBatch = Effect.fn("SilanMemoryConsolidator.undoConsolidationBatch")(
    function* (
      owner: SilanOwner,
      input: {
        readonly batchId: SilanMemoryConsolidationBatchId;
        readonly now?: string | undefined;
      },
    ) {
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const [batchRow] = yield* sql<BatchRow>`
        SELECT
          position,
          batch_id AS batchId,
          environment_id AS environmentId,
          owner_scope AS ownerScope,
          trigger,
          mode,
          status,
          scope_kind AS scopeKind,
          space_id AS spaceId,
          conversation_id AS conversationId,
          summary,
          operations_json AS operationsJson,
          snapshots_json AS snapshotsJson,
          model,
          usage_day AS usageDay,
          input_tokens AS inputTokens,
          output_tokens AS outputTokens,
          cost_usd AS costUsd,
          created_at AS createdAt,
          undone_at AS undoneAt
        FROM silan_memory_consolidation_batches
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND batch_id = ${input.batchId}
        LIMIT 1
      `.pipe(Effect.orDie);

      if (!batchRow) {
        return yield* new SilanMemoryConsolidationError({ reason: "batchNotFound" });
      }
      if (batchRow.status === "undone") {
        return yield* new SilanMemoryConsolidationError({ reason: "alreadyUndone" });
      }
      if (batchRow.status !== "applied") {
        return yield* new SilanMemoryConsolidationError({ reason: "notUndoable" });
      }

      const snapshots = decodeSnapshots(batchRow.snapshotsJson);
      if (snapshots.length === 0) {
        return yield* new SilanMemoryConsolidationError({ reason: "notUndoable" });
      }

      const batchMemoryIds = new Set(snapshots.map((item) => item.memoryId));
      const conflictingMemoryIds: SilanMemoryId[] = [];
      const currentRowsById = new Map<string, EntryRow>();

      // Validate every snapshot before mutating anything so conflicts never leave partial edits.
      for (const snap of snapshots) {
        const current = yield* shared.loadCurrentRow(owner, SilanMemoryId.make(snap.memoryId));
        if (snap.after !== null) {
          if (!current || !rowMatchesSnapshot(current, snap.after)) {
            conflictingMemoryIds.push(SilanMemoryId.make(snap.memoryId));
            continue;
          }
          currentRowsById.set(snap.memoryId, current);

          const [newerInLineage] = yield* sql<{ readonly memoryId: string }>`
            SELECT memory_id AS memoryId
            FROM silan_memory_entries
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND lineage_id = ${snap.after.lineageId}
              AND revision > ${snap.after.revision}
              AND memory_id NOT IN ${sql.in([...batchMemoryIds])}
            LIMIT 1
          `.pipe(Effect.orDie);
          if (newerInLineage) {
            conflictingMemoryIds.push(SilanMemoryId.make(snap.memoryId));
            continue;
          }

          if (snap.before === null) {
            const [externalRef] = yield* sql<{ readonly memoryId: string }>`
              SELECT memory_id AS memoryId
              FROM silan_memory_entries
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND superseded_by = ${snap.memoryId}
                AND memory_id NOT IN ${sql.in([...batchMemoryIds])}
              LIMIT 1
            `.pipe(Effect.orDie);
            if (externalRef) {
              conflictingMemoryIds.push(SilanMemoryId.make(snap.memoryId));
              continue;
            }
          }
        }
      }

      if (conflictingMemoryIds.length > 0) {
        return yield* new SilanMemoryConsolidationError({
          reason: "undoConflict",
          conflictingMemoryIds: [...new Set(conflictingMemoryIds)],
        });
      }

      const restoredMemoryIds: SilanMemoryId[] = [];
      const deletedMemoryIds: SilanMemoryId[] = [];

      // Restore pre-existing rows first so superseded_by pointers are cleared before deleting new rows.
      for (const snap of snapshots) {
        if (snap.before === null) continue;
        const current = currentRowsById.get(snap.memoryId);
        if (!current) continue;
        const before = snap.before;
        // Snapshots recorded before the tier column existed derive the tier
        // from origin/author/confirmed exactly like the migration backfill.
        const beforeTier =
          before.tier ??
          deriveSilanMemoryTier({
            origin: before.origin,
            authorKind: before.authorKind,
            confirmed: before.confirmed === 1,
          });
        yield* sql`
          UPDATE silan_memory_entries
          SET lineage_id = ${before.lineageId},
              revision = ${before.revision},
              scope_kind = ${before.scopeKind},
              space_id = ${before.spaceId},
              conversation_id = ${before.conversationId},
              bot_id = ${before.botId},
              kind = ${before.kind},
              origin = ${before.origin},
              author_kind = ${before.authorKind},
              author_id = ${before.authorId},
              author_thread_id = ${before.authorThreadId},
              status = ${before.status},
              tier = ${beforeTier},
              sensitivity = ${before.sensitivity},
              confirmed = ${before.confirmed},
              pinned = ${before.pinned},
              summary = ${before.summary},
              body = ${before.body},
              tags_json = ${before.tagsJson},
              rule_key = ${before.ruleKey},
              rule_value = ${before.ruleValue},
              context_use = ${before.contextUse},
              inference_category = ${before.inferenceCategory},
              source_kind = ${before.sourceKind},
              source_id = ${before.sourceId},
              source_revision = ${before.sourceRevision},
              source_block_id = ${before.sourceBlockId ?? null},
              supporting_source_json = ${before.supportingSourceJson},
              evidence_quote = ${before.evidenceQuote},
              reference_kind = ${before.referenceKind},
              reference_id = ${before.referenceId},
              reference_revision = ${before.referenceRevision},
              reference_block_id = ${before.referenceBlockId ?? null},
              valid_from = ${before.validFrom},
              valid_until = ${before.validUntil},
              expires_at = ${before.expiresAt},
              superseded_by = ${before.supersededBy},
              conflict_with_id = ${before.conflictWithId},
              consolidation_batch_id = ${before.consolidationBatchId},
              hit_count = ${before.hitCount},
              last_used_at = ${before.lastUsedAt},
              created_at = ${before.createdAt},
              updated_at = ${before.updatedAt}
          WHERE position = ${current.position}
        `.pipe(Effect.orDie);
        yield* shared.upsertFts(
          current.position,
          entryFromRow({
            ...before,
            tier: beforeTier,
            sourceBlockId: before.sourceBlockId ?? null,
            referenceBlockId: before.referenceBlockId ?? null,
            position: current.position,
          }),
        );
        yield* sql`
          DELETE FROM silan_memory_transitions
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND memory_id = ${snap.memoryId}
            AND changed_at = ${batchRow.createdAt}
            AND user_said IS NULL
        `.pipe(Effect.orDie);
        restoredMemoryIds.push(SilanMemoryId.make(snap.memoryId));
      }

      for (const snap of snapshots) {
        if (snap.before !== null) continue;
        const current = currentRowsById.get(snap.memoryId);
        if (!current) continue;
        yield* shared.removeFts(current.position);
        yield* sql`
          DELETE FROM silan_memory_edges
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND (child_id = ${snap.memoryId} OR parent_id = ${snap.memoryId})
        `.pipe(Effect.orDie);
        yield* sql`
          DELETE FROM silan_memory_embeddings
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND memory_id = ${snap.memoryId}
        `.pipe(Effect.orDie);
        yield* sql`
          DELETE FROM silan_memory_grants
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND memory_id = ${snap.memoryId}
        `.pipe(Effect.orDie);
        yield* sql`
          DELETE FROM silan_memory_entries
          WHERE position = ${current.position}
        `.pipe(Effect.orDie);
        deletedMemoryIds.push(SilanMemoryId.make(snap.memoryId));
      }

      yield* sql`
        UPDATE silan_memory_consolidation_batches
        SET status = 'undone', undone_at = ${now}
        WHERE position = ${batchRow.position}
      `.pipe(Effect.orDie);

      const scopeContextEpoch = yield* store.advanceEpoch(owner, now);
      return {
        batch: batchFromRow({ ...batchRow, status: "undone", undoneAt: now }),
        restoredMemoryIds,
        deletedMemoryIds,
        scopeContextEpoch,
      };
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  return { applyValidatedDraftInTx, undoConsolidationBatch };
}
