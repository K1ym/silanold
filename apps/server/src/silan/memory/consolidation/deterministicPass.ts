import { SilanMemoryId, type SilanConversationId } from "@t3tools/contracts/silan/domain";
import {
  SilanMemoryConsolidationBatchId,
  type SilanMemoryConsolidationOperation,
  type SilanMemoryConsolidationScope,
  type SilanMemoryConsolidationTrigger,
  type SilanMemoryEntry,
} from "@t3tools/contracts/silan/memory";
import { SilanMemoryConsolidationError } from "@t3tools/contracts/silan/protocol";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { SilanOwner, SilanStore } from "../../foundation/SilanStore.ts";
import type { SilanMemoryStoreShared } from "../store/shared.ts";
import { entryFromRow, type EntryRow } from "../store/types.ts";
import {
  compareMemoryRetentionPriority,
  detectDeterministicConflict,
  memoryScopeBucketKey,
  normalizeMemoryBodyForDedupe,
  protectedMemoryReasonForConsolidation,
} from "../SilanMemoryGuard.ts";
import type { SilanConsolidationBatchStore } from "./batchStore.ts";
import { buildDeterministicSummary, serializeRow, type ConsolidationSnapshot } from "./shared.ts";

export function makeDeterministicPass(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly store: SilanStore["Service"];
  readonly shared: SilanMemoryStoreShared;
  readonly batches: SilanConsolidationBatchStore;
}) {
  const { sql, random, store, shared, batches } = deps;
  const { loadActiveRowsInScope, upsertWatermark, insertBatchRow, syncFtsIndexInTx } = batches;

  const nowIsoString = (explicit?: string) =>
    explicit !== undefined
      ? Effect.succeed(explicit)
      : DateTime.now.pipe(Effect.map((now) => DateTime.formatIso(now)));

  const runDeterministicPass = Effect.fn("SilanMemoryConsolidator.runDeterministicPass")(
    function* (
      owner: SilanOwner,
      options: {
        readonly trigger: SilanMemoryConsolidationTrigger;
        readonly scope?: SilanMemoryConsolidationScope | undefined;
        readonly conversationId?: SilanConversationId | undefined;
        readonly latestOrdinal?: number | undefined;
        readonly now?: string | undefined;
      },
    ) {
      const now = yield* nowIsoString(options.now);
      const usageDay = now.slice(0, 10);
      if (options.scope?.kind === "space") {
        const exists = yield* shared.spaceExists(owner, options.scope.spaceId);
        if (!exists) {
          return yield* new SilanMemoryConsolidationError({ reason: "spaceNotFound" });
        }
      }

      const batchId = SilanMemoryConsolidationBatchId.make(yield* random.uuidV4());
      const operations: SilanMemoryConsolidationOperation[] = [];
      const snapshots: ConsolidationSnapshot[] = [];

      const activeRows = yield* loadActiveRowsInScope(owner, options.scope);
      const rowById = new Map<string, EntryRow>(activeRows.map((row) => [row.id, row]));
      const touchedIds = new Set<string>();
      let pausedExpiredCount = 0;
      let dedupedCount = 0;
      let flaggedConflictCount = 0;

      const recordSystemTransition = (input: {
        readonly memoryId: string;
        readonly lineageId: string;
        readonly fromMemoryId: string;
        readonly fromSummary: string;
      }) =>
        sql`
          INSERT OR IGNORE INTO silan_memory_transitions (
            environment_id, owner_scope, memory_id, lineage_id,
            from_memory_id, from_summary, user_said, changed_at
          ) VALUES (
            ${owner.environmentId}, ${owner.ownerScope}, ${input.memoryId}, ${input.lineageId},
            ${input.fromMemoryId}, ${input.fromSummary}, NULL, ${now}
          )
        `.pipe(Effect.orDie);

      // 1. Auto-pause expired active entries.
      for (const row of activeRows) {
        if (row.expiresAt !== null && row.expiresAt <= now) {
          const before = serializeRow(row);
          const nextRevision = row.revision + 1;
          yield* sql`
            UPDATE silan_memory_entries
            SET status = 'paused',
                revision = ${nextRevision},
                consolidation_batch_id = ${batchId},
                updated_at = ${now}
            WHERE position = ${row.position}
          `.pipe(Effect.orDie);
          yield* shared.removeFts(row.position);
          yield* recordSystemTransition({
            memoryId: row.id,
            lineageId: row.lineageId,
            fromMemoryId: row.id,
            fromSummary: row.summary,
          });
          snapshots.push({
            memoryId: row.id,
            before,
            after: serializeRow({
              ...row,
              status: "paused",
              revision: nextRevision,
              consolidationBatchId: batchId,
              updatedAt: now,
            }),
          });
          operations.push({ op: "pauseExpired", memoryId: SilanMemoryId.make(row.id) });
          pausedExpiredCount += 1;
          touchedIds.add(row.id);
        }
      }

      // 2. Deterministic exact/normalized duplicate dedupe within the same scope & kind.
      const remainingActiveEntries = activeRows
        .filter((row) => !touchedIds.has(row.id))
        .map((row) => entryFromRow(row));
      const dedupeGroups = new Map<string, SilanMemoryEntry[]>();
      for (const entry of remainingActiveEntries) {
        const key = `${memoryScopeBucketKey(entry.scope)}\0${entry.kind}\0${entry.ruleKey ?? ""}\0${entry.ruleValue ?? ""}\0${normalizeMemoryBodyForDedupe(entry.body)}`;
        const group = dedupeGroups.get(key) ?? [];
        group.push(entry);
        dedupeGroups.set(key, group);
      }

      for (const group of dedupeGroups.values()) {
        if (group.length < 2) continue;
        const sorted = [...group].toSorted(compareMemoryRetentionPriority);
        const keep = sorted[0]!;
        const supersededIds: SilanMemoryId[] = [];
        for (const dup of sorted.slice(1)) {
          if (protectedMemoryReasonForConsolidation(dup) !== null) continue;
          const dupRow = rowById.get(dup.id);
          if (!dupRow) continue;
          const before = serializeRow(dupRow);
          yield* sql`
            UPDATE silan_memory_entries
            SET status = 'superseded',
                superseded_by = ${keep.id},
                valid_until = ${now},
                pinned = 0,
                consolidation_batch_id = ${batchId},
                updated_at = ${now}
            WHERE position = ${dupRow.position}
          `.pipe(Effect.orDie);
          // Downstream rows derived from the duplicate now depend on the
          // surviving entry so a later retraction still cascades to them.
          yield* sql`
            INSERT OR IGNORE INTO silan_memory_edges (
              environment_id, owner_scope, child_id, parent_id, relation, created_at
            )
            SELECT environment_id, owner_scope, child_id, ${keep.id}, relation, ${now}
            FROM silan_memory_edges
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND parent_id = ${dup.id}
              AND child_id <> ${keep.id}
          `.pipe(Effect.orDie);
          yield* shared.removeFts(dupRow.position);
          yield* recordSystemTransition({
            memoryId: dupRow.id,
            lineageId: dupRow.lineageId,
            fromMemoryId: keep.id,
            fromSummary: dupRow.summary,
          });
          snapshots.push({
            memoryId: dupRow.id,
            before,
            after: serializeRow({
              ...dupRow,
              status: "superseded",
              supersededBy: keep.id,
              validUntil: now,
              pinned: 0,
              consolidationBatchId: batchId,
              updatedAt: now,
            }),
          });
          supersededIds.push(dup.id);
          dedupedCount += 1;
          touchedIds.add(dup.id);
        }
        if (supersededIds.length > 0) {
          operations.push({ op: "dedupe", keepId: keep.id, supersededIds, body: keep.body });
        }
      }

      // 3. Deterministic conflict detection: move conflicting entry to pending review (`candidate`).
      const survivors = remainingActiveEntries
        .filter((entry) => !touchedIds.has(entry.id))
        .toSorted(compareMemoryRetentionPriority);
      for (let i = 0; i < survivors.length; i += 1) {
        const anchor = survivors[i]!;
        if (touchedIds.has(anchor.id)) continue;
        for (let j = i + 1; j < survivors.length; j += 1) {
          const challenger = survivors[j]!;
          if (touchedIds.has(challenger.id)) continue;
          const conflictReason = detectDeterministicConflict(anchor, challenger);
          if (conflictReason === null) continue;
          if (protectedMemoryReasonForConsolidation(challenger) !== null) continue;
          const challengerRow = rowById.get(challenger.id);
          if (!challengerRow) continue;
          const before = serializeRow(challengerRow);
          const nextRevision = challengerRow.revision + 1;
          yield* sql`
            UPDATE silan_memory_entries
            SET status = 'candidate',
                conflict_with_id = ${anchor.id},
                revision = ${nextRevision},
                consolidation_batch_id = ${batchId},
                updated_at = ${now}
            WHERE position = ${challengerRow.position}
          `.pipe(Effect.orDie);
          yield* shared.removeFts(challengerRow.position);
          yield* recordSystemTransition({
            memoryId: challengerRow.id,
            lineageId: challengerRow.lineageId,
            fromMemoryId: anchor.id,
            fromSummary: challengerRow.summary,
          });
          snapshots.push({
            memoryId: challengerRow.id,
            before,
            after: serializeRow({
              ...challengerRow,
              status: "candidate",
              conflictWithId: anchor.id,
              revision: nextRevision,
              consolidationBatchId: batchId,
              updatedAt: now,
            }),
          });
          operations.push({
            op: "flagConflict",
            memoryId: challenger.id,
            conflictWithId: anchor.id,
            reason: conflictReason,
          });
          flaggedConflictCount += 1;
          touchedIds.add(challenger.id);
        }
      }

      // 4. Local FTS5 index sync.
      const ftsSync = yield* syncFtsIndexInTx(owner);
      if (ftsSync.repairedCount > 0 || ftsSync.removedCount > 0) {
        operations.push({
          op: "syncFts",
          repairedCount: ftsSync.repairedCount,
          removedCount: ftsSync.removedCount,
        });
      }

      const mutatedEntries = snapshots.length > 0;
      if (mutatedEntries) {
        yield* Effect.logInfo("Silan deterministic memory consolidation applied", {
          batchId,
          trigger: options.trigger,
          dedupedCount,
          pausedExpiredCount,
          flaggedConflictCount,
          ftsRepairedCount: ftsSync.repairedCount,
          ftsRemovedCount: ftsSync.removedCount,
        });
      }
      const batch =
        mutatedEntries || options.trigger === "manual"
          ? yield* insertBatchRow({
              batchId,
              owner,
              trigger: options.trigger,
              mode: "deterministic",
              status: mutatedEntries ? "applied" : "noop",
              scope: options.scope ?? null,
              conversationId: options.conversationId ?? null,
              summary: buildDeterministicSummary(operations),
              operations,
              snapshots,
              model: null,
              usageDay,
              inputTokens: 0,
              outputTokens: 0,
              costUsd: 0,
              createdAt: now,
            })
          : null;

      yield* upsertWatermark(owner, {
        conversationId: options.conversationId ?? "",
        lastConsolidatedOrdinal: options.latestOrdinal ?? 0,
        now,
        ftsSynced: true,
      });

      const scopeContextEpoch = mutatedEntries
        ? yield* store.advanceEpoch(owner, now)
        : yield* store.readEpoch(owner);

      return { batch, ftsSync, mutatedEntries, scopeContextEpoch };
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  return { runDeterministicPass };
}
