import { SilanMemoryId, SilanRevision } from "@t3tools/contracts/silan/domain";
import {
  type SilanMemoryEntry,
  type SilanMemoryStatus,
  type SilanMemorySuppressionScopeKind,
} from "@t3tools/contracts/silan/memory";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { SilanMemoryStoreShared } from "./shared.ts";
import {
  SilanMemoryStoreError,
  decodeSuppression,
  entryFromRow,
  type EntryRow,
  type SilanMemoryOwner,
  type SilanMemoryPreRemovalListener,
  type SilanMemoryStoreDeps,
  type SilanUpsertSuppressionInput,
  type SuppressionRow,
} from "./types.ts";

export function makeMemoryStoreRemovals(
  { sql }: SilanMemoryStoreDeps,
  shared: SilanMemoryStoreShared,
  hooks: { readonly onPreRemoval?: SilanMemoryPreRemovalListener } = {},
) {
  const { onPreRemoval } = hooks;
  const isLivingStatus = (status: SilanMemoryStatus) =>
    status === "active" || status === "paused" || status === "candidate";
  const {
    columns,
    scoped,
    removeFts,
    cascadeInvalidateDownstream,
    loadCurrentRow,
    requireMutableRow,
    deleteLineageRows,
  } = shared;

  const retract = Effect.fn("SilanMemoryStore.retract")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision: SilanRevision;
        readonly now?: string | undefined;
      },
    ) {
      const row = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      if (row.status === "retracted" || row.status === "invalidated") {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      if (isLivingStatus(row.status)) {
        onPreRemoval?.({ kind: "entry", owner, action: "retract", row });
      }
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const nextRevision = SilanRevision.make(row.revision + 1);
      yield* sql`
        UPDATE silan_memory_entries
        SET status = 'retracted', pinned = 0, valid_until = ${now}, revision = ${nextRevision}, updated_at = ${now}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      yield* removeFts(row.position);
      yield* cascadeInvalidateDownstream(owner, [row.id], {
        now,
        causeMemoryId: SilanMemoryId.make(row.id),
      });
      return entryFromRow({
        ...row,
        status: "retracted",
        pinned: 0,
        validUntil: now,
        revision: nextRevision,
        updatedAt: now,
      });
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const retractByRuleKey = Effect.fn("SilanMemoryStore.retractByRuleKey")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly scopeKind: SilanMemorySuppressionScopeKind;
        readonly scopeId: string;
        readonly ruleKey: string;
        readonly excludeMemoryId?: SilanMemoryId | undefined;
        readonly now?: string | undefined;
      },
    ) {
      const scopeFilter =
        input.scopeKind === "global"
          ? sql``
          : input.scopeKind === "space"
            ? sql`AND e.space_id = ${input.scopeId}`
            : sql`AND e.scope_kind = 'conversation' AND e.conversation_id = ${input.scopeId}`;
      const rows = yield* sql<EntryRow>`
        SELECT ${columns}
        FROM silan_memory_entries AS e
        WHERE e.environment_id = ${owner.environmentId}
          AND e.owner_scope = ${owner.ownerScope}
          AND e.status IN ('active', 'paused', 'candidate')
          AND coalesce(e.rule_key, 'inference:' || e.inference_category) = ${input.ruleKey}
          ${input.excludeMemoryId === undefined ? sql`` : sql`AND e.memory_id <> ${input.excludeMemoryId}`}
          ${scopeFilter}
        ORDER BY e.position ASC
      `.pipe(Effect.orDie);
      if (rows.length === 0) return [] as ReadonlyArray<SilanMemoryEntry>;
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const retracted: Array<SilanMemoryEntry> = [];
      for (const row of rows) {
        onPreRemoval?.({ kind: "entry", owner, action: "retract", row });
        const nextRevision = SilanRevision.make(row.revision + 1);
        yield* sql`
          UPDATE silan_memory_entries
          SET status = 'retracted', pinned = 0, valid_until = ${now}, revision = ${nextRevision}, updated_at = ${now}
          WHERE position = ${row.position}
        `.pipe(Effect.orDie);
        yield* removeFts(row.position);
        retracted.push(
          entryFromRow({
            ...row,
            status: "retracted",
            pinned: 0,
            validUntil: now,
            revision: nextRevision,
            updatedAt: now,
          }),
        );
      }
      yield* cascadeInvalidateDownstream(
        owner,
        rows.map((row) => row.id),
        { now, causeMemoryId: SilanMemoryId.make(rows[0]!.id) },
      );
      return retracted as ReadonlyArray<SilanMemoryEntry>;
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const forget = Effect.fn("SilanMemoryStore.forget")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision?: SilanRevision | undefined;
      },
    ) {
      const row =
        input.expectedRevision !== undefined
          ? yield* requireMutableRow(owner, input.memoryId, input.expectedRevision)
          : yield* loadCurrentRow(owner, input.memoryId);
      if (!row) return yield* new SilanMemoryStoreError({ reason: "notFound" });
      if (isLivingStatus(row.status)) {
        onPreRemoval?.({ kind: "entry", owner, action: "delete", row });
      }
      const lineageId = SilanMemoryId.make(row.lineageId);
      // Any revision of the forgotten lineage may be a provenance parent —
      // invalidate its transitive inferred downstream before the rows vanish.
      const lineageIds = yield* sql<{ readonly memoryId: string }>`
        SELECT memory_id AS memoryId FROM silan_memory_entries
        WHERE ${scoped(owner)} AND lineage_id = ${lineageId}
      `.pipe(Effect.orDie);
      yield* cascadeInvalidateDownstream(
        owner,
        lineageIds.map((lineageRow) => lineageRow.memoryId),
        {
          now: DateTime.formatIso(yield* DateTime.now),
          causeMemoryId: SilanMemoryId.make(row.id),
        },
      );
      const [pragma] = yield* sql<{ secure_delete: number }>`PRAGMA secure_delete`.pipe(
        Effect.orDie,
      );
      const deletedCount = yield* Effect.acquireUseRelease(
        sql`PRAGMA secure_delete = ON`.pipe(Effect.orDie),
        () => deleteLineageRows(owner, lineageId),
        () =>
          pragma?.secure_delete === 1
            ? Effect.void
            : (pragma?.secure_delete === 2
                ? sql`PRAGMA secure_delete = FAST`
                : sql`PRAGMA secure_delete = OFF`
              ).pipe(Effect.orDie),
      );
      return { lineageId, deletedCount };
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const upsertSuppression = Effect.fn("SilanMemoryStore.upsertSuppression")(function* (
    owner: SilanMemoryOwner,
    input: SilanUpsertSuppressionInput,
  ) {
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    if (input.mode === "block") {
      onPreRemoval?.({
        kind: "blockSuppression",
        owner,
        scopeKind: input.scopeKind,
        scopeId: input.scopeId,
        ruleKey: input.ruleKey,
      });
    }
    yield* sql`
      INSERT INTO silan_memory_suppressions (
        environment_id, owner_scope, scope_kind, scope_id, rule_key,
        mode, evidence_cutoff_sequence, created_at, updated_at
      ) VALUES (
        ${owner.environmentId}, ${owner.ownerScope}, ${input.scopeKind}, ${input.scopeId},
        ${input.ruleKey}, ${input.mode}, ${input.evidenceCutoffSequence}, ${now}, ${now}
      )
      ON CONFLICT DO UPDATE SET
        mode = CASE WHEN mode = 'block' THEN mode ELSE excluded.mode END,
        evidence_cutoff_sequence = max(evidence_cutoff_sequence, excluded.evidence_cutoff_sequence),
        updated_at = excluded.updated_at
    `.pipe(Effect.orDie);
    const [row] = yield* sql<SuppressionRow>`
      SELECT
        environment_id AS environmentId,
        owner_scope AS ownerScope,
        scope_kind AS scopeKind,
        scope_id AS scopeId,
        rule_key AS ruleKey,
        mode,
        evidence_cutoff_sequence AS evidenceCutoffSequence,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM silan_memory_suppressions
      WHERE ${scoped(owner)}
        AND scope_kind = ${input.scopeKind}
        AND scope_id = ${input.scopeId}
        AND rule_key = ${input.ruleKey}
    `.pipe(Effect.orDie);
    if (!row) return yield* Effect.die("Silan memory suppression upsert returned no row.");
    return decodeSuppression(row);
  });

  const unblockSuppression = Effect.fn("SilanMemoryStore.unblockSuppression")(function* (
    owner: SilanMemoryOwner,
    input: {
      readonly scopeKind: SilanMemorySuppressionScopeKind;
      readonly scopeId: string;
      readonly ruleKey: string;
      readonly evidenceCutoffSequence: number;
      readonly now?: string | undefined;
    },
  ) {
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    const changed = yield* sql`
      UPDATE silan_memory_suppressions
      SET mode = 'ignoreEarlier', evidence_cutoff_sequence = ${input.evidenceCutoffSequence}, updated_at = ${now}
      WHERE ${scoped(owner)}
        AND scope_kind = ${input.scopeKind}
        AND scope_id = ${input.scopeId}
        AND rule_key = ${input.ruleKey}
        AND mode = 'block'
      RETURNING rule_key
    `.pipe(Effect.orDie);
    return changed.length > 0;
  });

  return {
    retract,
    retractByRuleKey,
    forget,
    upsertSuppression,
    unblockSuppression,
  };
}
