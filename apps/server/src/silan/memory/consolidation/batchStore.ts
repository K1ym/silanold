import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import type {
  SilanMemoryConsolidationBatchId,
  SilanMemoryConsolidationMode,
  SilanMemoryConsolidationOperation,
  SilanMemoryConsolidationScope,
  SilanMemoryConsolidationStatus,
  SilanMemoryConsolidationTrigger,
} from "@t3tools/contracts/silan/memory";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { SilanMemoryStoreShared } from "../store/shared.ts";
import { entryFromRow, type EntryRow, type SilanMemoryOwner } from "../store/types.ts";
import {
  batchFromRow,
  encodeOperations,
  encodeSnapshots,
  type ConsolidationSnapshot,
} from "./shared.ts";

export function makeConsolidationBatchStore(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly shared: SilanMemoryStoreShared;
}) {
  const { sql, shared } = deps;

  const scopeFilterSql = (scope: SilanMemoryConsolidationScope | undefined) => {
    if (!scope) return sql``;
    if (scope.kind === "global") return sql`AND e.scope_kind = 'global'`;
    return sql`AND e.scope_kind IN ('space', 'botInSpace') AND e.space_id = ${scope.spaceId}`;
  };

  // Internal SQL helpers share the caller's span to avoid per-query tracing churn.
  const loadActiveRowsInScope = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    scope?: SilanMemoryConsolidationScope,
  ) {
    return yield* sql<EntryRow>`
      SELECT ${shared.columns}
      FROM silan_memory_entries e
      WHERE e.environment_id = ${owner.environmentId}
        AND e.owner_scope = ${owner.ownerScope}
        AND e.status = 'active'
        ${scopeFilterSql(scope)}
      ORDER BY e.position ASC
    `.pipe(Effect.orDie);
  });

  const upsertWatermark = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    input: {
      readonly conversationId: string;
      readonly lastConsolidatedOrdinal: number;
      readonly now: string;
      readonly ftsSynced?: boolean | undefined;
    },
  ) {
    const ftsAt = input.ftsSynced ? input.now : null;
    yield* sql`
      INSERT INTO silan_memory_consolidation_watermarks (
        environment_id, owner_scope, conversation_id,
        last_consolidated_ordinal, last_consolidated_at, last_fts_sync_at, updated_at
      ) VALUES (
        ${owner.environmentId}, ${owner.ownerScope}, ${input.conversationId},
        ${input.lastConsolidatedOrdinal}, ${input.now}, ${ftsAt}, ${input.now}
      )
      ON CONFLICT (environment_id, owner_scope, conversation_id) DO UPDATE SET
        last_consolidated_ordinal = max(last_consolidated_ordinal, excluded.last_consolidated_ordinal),
        last_consolidated_at = excluded.last_consolidated_at,
        last_fts_sync_at = coalesce(excluded.last_fts_sync_at, last_fts_sync_at),
        updated_at = excluded.updated_at
    `.pipe(Effect.orDie);
  });

  const insertBatchRow = Effect.fnUntraced(function* (input: {
    readonly batchId: SilanMemoryConsolidationBatchId;
    readonly owner: SilanMemoryOwner;
    readonly trigger: SilanMemoryConsolidationTrigger;
    readonly mode: SilanMemoryConsolidationMode;
    readonly status: SilanMemoryConsolidationStatus;
    readonly scope: SilanMemoryConsolidationScope | null;
    readonly conversationId: SilanConversationId | null;
    readonly summary: string;
    readonly operations: ReadonlyArray<SilanMemoryConsolidationOperation>;
    readonly snapshots: ReadonlyArray<ConsolidationSnapshot>;
    readonly model: string | null;
    readonly usageDay: string;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly costUsd: number;
    readonly createdAt: string;
  }) {
    const operationsJson = encodeOperations(input.operations);
    const snapshotsJson = encodeSnapshots(input.snapshots);
    const [inserted] = yield* sql<{ readonly position: number }>`
      INSERT INTO silan_memory_consolidation_batches (
        batch_id, environment_id, owner_scope, trigger, mode, status,
        scope_kind, space_id, conversation_id, summary, operations_json, snapshots_json,
        model, usage_day, input_tokens, output_tokens, cost_usd, created_at, undone_at
      ) VALUES (
        ${input.batchId}, ${input.owner.environmentId}, ${input.owner.ownerScope},
        ${input.trigger}, ${input.mode}, ${input.status},
        ${input.scope?.kind ?? null},
        ${input.scope?.kind === "space" ? input.scope.spaceId : null},
        ${input.conversationId},
        ${input.summary},
        ${operationsJson},
        ${snapshotsJson},
        ${input.model},
        ${input.usageDay},
        ${input.inputTokens},
        ${input.outputTokens},
        ${input.costUsd},
        ${input.createdAt},
        ${null}
      ) RETURNING position
    `.pipe(Effect.orDie);
    if (!inserted) return yield* Effect.die("Consolidation batch insert returned no position.");
    return batchFromRow({
      position: inserted.position,
      batchId: input.batchId,
      environmentId: input.owner.environmentId,
      ownerScope: input.owner.ownerScope,
      trigger: input.trigger,
      mode: input.mode,
      status: input.status,
      scopeKind: input.scope?.kind ?? null,
      spaceId: input.scope?.kind === "space" ? input.scope.spaceId : null,
      conversationId: input.conversationId,
      summary: input.summary,
      operationsJson,
      snapshotsJson,
      model: input.model,
      usageDay: input.usageDay,
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
      costUsd: input.costUsd,
      createdAt: input.createdAt,
      undoneAt: null,
    });
  });

  const syncFtsIndexInTx = Effect.fnUntraced(function* (owner: SilanMemoryOwner) {
    const activeRows = yield* sql<EntryRow>`
      SELECT ${shared.columns}
      FROM silan_memory_entries e
      WHERE e.environment_id = ${owner.environmentId}
        AND e.owner_scope = ${owner.ownerScope}
        AND e.status = 'active'
        AND e.kind <> 'workingRule'
    `.pipe(Effect.orDie);

    const existingFts = yield* sql<{
      readonly rowid: number;
      readonly memoryId: string;
      readonly updatedAt: string;
    }>`
      SELECT rowid, memory_id AS memoryId, updated_at AS updatedAt
      FROM silan_memory_entry_fts
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
    `.pipe(Effect.orDie);

    const ftsByRowId = new Map(existingFts.map((row) => [row.rowid, row]));
    const activeRowIds = new Set<number>();
    let repairedCount = 0;

    for (const row of activeRows) {
      activeRowIds.add(row.position);
      const indexed = ftsByRowId.get(row.position);
      if (!indexed || indexed.memoryId !== row.id || indexed.updatedAt !== row.updatedAt) {
        yield* shared.upsertFts(row.position, entryFromRow(row));
        repairedCount += 1;
      }
    }

    let removedCount = 0;
    for (const indexed of existingFts) {
      if (!activeRowIds.has(indexed.rowid)) {
        yield* shared.removeFts(indexed.rowid);
        removedCount += 1;
      }
    }
    return { repairedCount, removedCount };
  });

  return {
    loadActiveRowsInScope,
    upsertWatermark,
    insertBatchRow,
    syncFtsIndexInTx,
  };
}

export type SilanConsolidationBatchStore = ReturnType<typeof makeConsolidationBatchStore>;
