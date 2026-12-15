import type { SilanOwner } from "../SilanStore.ts";
import { EnvironmentId, IsoDateTime } from "@t3tools/contracts";
import {
  type SilanAnswerCredentialRequestOutcome,
  SilanCredentialError,
  SilanCredentialId,
  SilanCredentialRequestId,
  SilanCredentialRequestRecord,
} from "@t3tools/contracts/silan/credentials";
import {
  SilanConversationId,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import { ServerActivation } from "../../ports/HostPort.ts";

import {
  type CredentialRow,
  rowToSummary,
  type SilanPendingCredentialContinuation,
  type CredentialRequestRow,
  fail,
  nowIso,
  type CredentialDependencies,
} from "./shared.ts";
import type { makeCredentialVault } from "./credentialVault.ts";
import type { makeCredentialRequests } from "./credentialRequests.ts";

const EXPIRED_PURGE_INTERVAL = Duration.hours(1);

export const makeCredentialMaintenance = Effect.fn("SilanCredentials.makeMaintenance")(function* (
  deps: Pick<CredentialDependencies, "sql" | "gate" | "signalPurgeSweep" | "purgeWakeup">,
  vault: Pick<
    ReturnType<typeof makeCredentialVault>,
    "readRow" | "selectCredentialsFrom" | "wipeSecretStorage"
  >,
  requests: Pick<ReturnType<typeof makeCredentialRequests>, "requestColumns" | "toRequestRecord">,
) {
  const { sql, gate, signalPurgeSweep, purgeWakeup } = deps;
  const { readRow, selectCredentialsFrom, wipeSecretStorage } = vault;
  const { requestColumns, toRequestRecord } = requests;
  const purgeCredential = Effect.fn("SilanCredentials.purgeCredential")(function* (
    owner: SilanOwner,
    credentialId: SilanCredentialId,
  ): Effect.fn.Return<boolean, SilanCredentialError> {
    const existing = yield* readRow(owner, credentialId);
    if (!existing) return false;
    yield* wipeSecretStorage(existing);
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            DELETE FROM silan_credential_audit
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND credential_id = ${credentialId}
          `;
          yield* sql`
            DELETE FROM silan_credential_requests
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND credential_id = ${credentialId}
          `;
          yield* sql`
            DELETE FROM silan_credentials
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND credential_id = ${credentialId}
          `;
        }),
      )
      .pipe(Effect.mapError(() => fail("storageFailed")));
    return true;
  }, gate.withPermit);

  const purgeSpaceCredentials = Effect.fn("SilanCredentials.purgeSpaceCredentials")(function* (
    owner: SilanOwner,
    spaceId: SilanSpaceId,
  ): Effect.fn.Return<number, SilanCredentialError> {
    const rows = yield* sql<CredentialRow>`
      ${selectCredentialsFrom(owner)}
      WHERE silan_credentials.environment_id = ${owner.environmentId}
        AND silan_credentials.owner_scope = ${owner.ownerScope}
        AND silan_credentials.space_id = ${spaceId}
    `.pipe(Effect.orDie);
    for (const row of rows) {
      yield* wipeSecretStorage(row);
    }
    const ids = rows.map((row) => row.credentialId);
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          if (ids.length > 0) {
            yield* sql`
              DELETE FROM silan_credential_audit
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND credential_id IN ${sql.in(ids)}
            `;
            yield* sql`
              DELETE FROM silan_credential_requests
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND (credential_id IN ${sql.in(ids)} OR space_id = ${spaceId})
            `;
            yield* sql`
              DELETE FROM silan_credentials
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND credential_id IN ${sql.in(ids)}
            `;
          } else {
            yield* sql`
              DELETE FROM silan_credential_requests
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND space_id = ${spaceId}
            `;
          }
        }),
      )
      .pipe(Effect.mapError(() => fail("storageFailed")));
    return rows.length;
  }, gate.withPermit);

  const purgeConversationRequests = Effect.fn("SilanCredentials.purgeConversationRequests")(
    function* (
      owner: SilanOwner,
      conversationId: SilanConversationId,
    ): Effect.fn.Return<number, SilanCredentialError> {
      const deleted = yield* sql<{ readonly requestId: string }>`
        DELETE FROM silan_credential_requests
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND conversation_id = ${conversationId}
        RETURNING request_id AS requestId
      `.pipe(Effect.mapError(() => fail("storageFailed")));
      return deleted.length;
    },
    gate.withPermit,
  );

  const expirePendingRequests = Effect.fn("SilanCredentials.expirePendingRequests")(function* (
    owner: SilanOwner,
    cutoff?: IsoDateTime,
  ): Effect.fn.Return<ReadonlyArray<SilanCredentialRequestRecord>, SilanCredentialError> {
    const now = cutoff ?? (yield* nowIso());
    const expiredRows = yield* sql<CredentialRequestRow>`
      UPDATE silan_credential_requests
      SET status = 'expired',
          resolved_at = COALESCE(resolved_at, ${now})
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND status = 'pending'
        AND expires_at IS NOT NULL
        AND expires_at <= ${now}
      RETURNING ${requestColumns}
    `.pipe(Effect.mapError(() => fail("storageFailed")));
    if (expiredRows.length > 0) {
      yield* signalPurgeSweep();
    }
    return expiredRows.map((row) => toRequestRecord(row));
  }, gate.withPermit);

  const expireAllPendingRequests = Effect.fn("SilanCredentials.expireAllPendingRequests")(
    function* (
      cutoff?: IsoDateTime,
    ): Effect.fn.Return<ReadonlyArray<SilanCredentialRequestRecord>, SilanCredentialError> {
      const now = cutoff ?? (yield* nowIso());
      const expiredRows = yield* sql<CredentialRequestRow>`
      UPDATE silan_credential_requests
      SET status = 'expired',
          resolved_at = COALESCE(resolved_at, ${now})
      WHERE status = 'pending'
        AND expires_at IS NOT NULL
        AND expires_at <= ${now}
      RETURNING ${requestColumns}
    `.pipe(Effect.mapError(() => fail("storageFailed")));
      if (expiredRows.length > 0) {
        yield* signalPurgeSweep();
      }
      return expiredRows.map((row) => toRequestRecord(row));
    },
    gate.withPermit,
  );

  const listPendingContinuations = Effect.fn("SilanCredentials.listPendingContinuations")(
    function* (
      owner: SilanOwner,
      source: { readonly runId: SilanRunId } | { readonly conversationId: SilanConversationId },
    ): Effect.fn.Return<ReadonlyArray<SilanPendingCredentialContinuation>, SilanCredentialError> {
      const rows = yield* sql<CredentialRequestRow>`
      SELECT ${requestColumns}
      FROM silan_credential_requests
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        ${"runId" in source ? sql`AND run_id = ${source.runId}` : sql`AND conversation_id = ${source.conversationId}`}
        AND auto_continue = 1
        AND status IN ('saved', 'cancelled', 'expired')
      ORDER BY created_at ASC, request_id ASC
    `.pipe(Effect.orDie);
      const results: SilanPendingCredentialContinuation[] = [];
      for (const row of rows) {
        const request = toRequestRecord(row);
        const outcome: SilanAnswerCredentialRequestOutcome =
          row.status === "saved" ? "answered" : row.status === "expired" ? "expired" : "declined";
        const credRow =
          row.credentialId === null
            ? undefined
            : yield* readRow(owner, SilanCredentialId.make(row.credentialId));
        results.push({
          request,
          outcome,
          ...(credRow ? { credential: rowToSummary(credRow) } : {}),
        });
      }
      return results;
    },
  );

  const listPendingContinuationsForRun = Effect.fn(
    "SilanCredentials.listPendingContinuationsForRun",
  )((owner: SilanOwner, runId: SilanRunId) => listPendingContinuations(owner, { runId }));
  const markContinuationsDispatched = Effect.fn("SilanCredentials.markContinuationsDispatched")(
    function* (owner: SilanOwner, requestIds: ReadonlyArray<SilanCredentialRequestId>) {
      if (requestIds.length === 0) return;
      yield* sql`
        UPDATE silan_credential_requests
        SET auto_continue = 0
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND request_id IN ${sql.in(requestIds)}
      `.pipe(Effect.mapError(() => fail("storageFailed")));
      yield* signalPurgeSweep();
    },
  );

  const purgeExpiredRequests = Effect.fn("SilanCredentials.purgeExpiredRequests")(function* (
    owner: SilanOwner,
    cutoff?: IsoDateTime,
  ): Effect.fn.Return<number, SilanCredentialError> {
    const now = cutoff ?? (yield* nowIso());
    const expiredOneTimeCreds = yield* sql<{ readonly credentialId: string }>`
      SELECT DISTINCT credential_id AS credentialId
      FROM silan_credential_requests
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND save_mode = 'oneTime'
        AND credential_id IS NOT NULL
        AND expires_at IS NOT NULL
        AND expires_at <= ${now}
    `.pipe(Effect.orDie);
    for (const { credentialId } of expiredOneTimeCreds) {
      const credRow = yield* readRow(owner, SilanCredentialId.make(credentialId));
      if (credRow) {
        yield* wipeSecretStorage(credRow);
      }
    }
    const deleted = yield* sql<{ readonly requestId: string }>`
      DELETE FROM silan_credential_requests
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND expires_at IS NOT NULL
        AND expires_at <= ${now}
      RETURNING request_id AS requestId
    `.pipe(Effect.mapError(() => fail("storageFailed")));
    if (expiredOneTimeCreds.length > 0) {
      const ids = expiredOneTimeCreds.map((entry) => entry.credentialId);
      yield* sql`
        DELETE FROM silan_credential_audit
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND credential_id IN ${sql.in(ids)}
      `.pipe(Effect.mapError(() => fail("storageFailed")));
      yield* sql`
        DELETE FROM silan_credentials
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND credential_id IN ${sql.in(ids)}
      `.pipe(Effect.mapError(() => fail("storageFailed")));
    }
    return deleted.length;
  }, gate.withPermit);

  const hasSqliteTable = Effect.fnUntraced(function* (tableName: string) {
    const [row] = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present
      FROM sqlite_master
      WHERE type = 'table' AND name = ${tableName}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row !== undefined;
  });

  const hasCredentialRequestsTable = () => hasSqliteTable("silan_credential_requests");

  const reconcilePendingRequestsOnStartup = Effect.fn(
    "SilanCredentials.reconcilePendingRequestsOnStartup",
  )(function* () {
    if (!(yield* hasCredentialRequestsTable())) return [];
    const now = yield* nowIso();
    // A secret item can commit before the delegation observer records clarification.
    const orphaned = yield* sql<CredentialRequestRow>`
      UPDATE silan_credential_requests AS q
      SET status = 'expired', resolved_at = COALESCE(resolved_at, ${now})
      WHERE q.status = 'pending'
        AND q.origin_kind = 'botThread' AND q.origin_work_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM silan_work w
          JOIN silan_work_delegations d ON d.work_id = w.id AND d.thread_id = q.origin_thread_id
          JOIN orchestration_v2_projection_turn_items item
            ON item.turn_item_id = q.origin_turn_item_id AND item.thread_id = d.thread_id
            AND item.run_id = json_extract(d.delegation_json, '$.runId')
          JOIN orchestration_v2_projection_runs run
            ON run.run_id = item.run_id AND run.thread_id = d.thread_id
          WHERE w.id = q.origin_work_id AND w.environment_id = q.environment_id
            AND w.owner_scope = q.owner_scope AND w.conversation_id = q.conversation_id
            AND w.status NOT IN ('revoked', 'completed') AND d.status IN ('starting', 'running', 'clarification')
            AND d.attempt = (SELECT max(attempt) FROM silan_work_delegations WHERE work_id = w.id)
            AND run.status IN ('preparing', 'starting', 'running', 'waiting')
            AND item.type = 'secret_request' AND item.status = 'waiting'
            AND json_extract(item.payload_json, '$.secretStatus') = 'pending'
        )
      RETURNING ${requestColumns}
    `.pipe(Effect.mapError(() => fail("storageFailed")));
    return orphaned.map((row) => toRequestRecord(row));
  }, gate.withPermit);

  // Automatic sweep purges expired saved (oneTime) and cancelled rows across all owners while
  // preserving 'pending' and reconciled 'expired' rows for UI and continuation visibility.
  const keepPendingContinuation = sql`
    auto_continue = 1 AND EXISTS (
      SELECT 1 FROM silan_conversations c
      WHERE c.environment_id = q.environment_id AND c.owner_scope = q.owner_scope
        AND c.conversation_id = q.conversation_id AND c.lifecycle = 'active'
    )
  `;
  const hasOneTimeCredential = sql`
    save_mode = 'oneTime' AND EXISTS (
      SELECT 1 FROM silan_credentials c
      WHERE c.environment_id = q.environment_id AND c.owner_scope = q.owner_scope
        AND c.credential_id = q.credential_id
    )
  `;

  const purgeAllExpiredRequests = Effect.fn("SilanCredentials.purgeAllExpiredRequests")(
    function* () {
      if (!(yield* hasCredentialRequestsTable())) return 0;
      const now = yield* nowIso();
      const expiredOneTimeCreds = yield* sql<{
        readonly environmentId: string;
        readonly ownerScope: string;
        readonly credentialId: string;
      }>`
      SELECT DISTINCT
        environment_id AS environmentId,
        owner_scope AS ownerScope,
        credential_id AS credentialId
      FROM silan_credential_requests q
      WHERE status IN ('saved', 'cancelled') AND ${hasOneTimeCredential}
        AND expires_at IS NOT NULL
        AND expires_at <= ${now}
    `.pipe(Effect.orDie);
      for (const entry of expiredOneTimeCreds) {
        const ownerScope = {
          environmentId: EnvironmentId.make(entry.environmentId),
          ownerScope: SilanScopeId.make(entry.ownerScope),
        };
        const credRow = yield* readRow(ownerScope, SilanCredentialId.make(entry.credentialId));
        if (credRow) {
          yield* wipeSecretStorage(credRow);
        }
      }
      const deleted = yield* sql<{
        readonly environmentId: string;
        readonly ownerScope: string;
        readonly requestId: string;
      }>`
      DELETE FROM silan_credential_requests AS q
      WHERE status IN ('saved', 'cancelled') AND NOT (${keepPendingContinuation})
        AND expires_at IS NOT NULL
        AND expires_at <= ${now}
      RETURNING
        environment_id AS environmentId,
        owner_scope AS ownerScope,
        request_id AS requestId
    `.pipe(Effect.mapError(() => fail("storageFailed")));
      yield* sql`
        UPDATE silan_credential_requests AS q
        SET status = 'expired', credential_id = NULL
        WHERE status = 'saved' AND ${keepPendingContinuation} AND ${hasOneTimeCredential}
          AND expires_at <= ${now}
      `.pipe(Effect.mapError(() => fail("storageFailed")));
      for (const entry of expiredOneTimeCreds) {
        yield* sql`
        DELETE FROM silan_credential_audit
        WHERE environment_id = ${entry.environmentId}
          AND owner_scope = ${entry.ownerScope}
          AND credential_id = ${entry.credentialId}
      `.pipe(Effect.mapError(() => fail("storageFailed")));
        yield* sql`
        DELETE FROM silan_credentials
        WHERE environment_id = ${entry.environmentId}
          AND owner_scope = ${entry.ownerScope}
          AND credential_id = ${entry.credentialId}
      `.pipe(Effect.mapError(() => fail("storageFailed")));
      }
      return deleted.length;
    },
    gate.withPermit,
  );

  const nextExpiringRequestDelayMs = Effect.fnUntraced(function* () {
    if (!(yield* hasCredentialRequestsTable())) return null;
    const [row] = yield* sql<{ readonly nextExpiresAt: string | null }>`
      SELECT MIN(expires_at) AS nextExpiresAt
      FROM silan_credential_requests q
      WHERE status IN ('saved', 'cancelled') AND expires_at IS NOT NULL
        AND (NOT (${keepPendingContinuation}) OR ${hasOneTimeCredential})
    `.pipe(Effect.orDie);
    if (!row?.nextExpiresAt) return null;
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const targetMs = Date.parse(row.nextExpiresAt);
    if (!Number.isFinite(targetMs)) return 0;
    return Math.max(0, Math.min(targetMs - nowMs, Duration.toMillis(EXPIRED_PURGE_INTERVAL)));
  });

  const sweepExpiredRequests = purgeAllExpiredRequests().pipe(
    Effect.as(true),
    Effect.catch((cause) =>
      Effect.logWarning("Failed to purge expired Silan credential requests", { cause }).pipe(
        Effect.as(false),
      ),
    ),
  );
  yield* sweepExpiredRequests;
  yield* ServerActivation.forkParked(
    Effect.gen(function* () {
      const delayMs = yield* nextExpiringRequestDelayMs();
      if (delayMs === null) {
        yield* Queue.take(purgeWakeup);
        return;
      }
      if (delayMs > 0) {
        yield* Queue.take(purgeWakeup).pipe(
          Effect.asVoid,
          Effect.timeoutOrElse({
            duration: Duration.millis(delayMs),
            orElse: () => Effect.void,
          }),
        );
      }
      const succeeded = yield* sweepExpiredRequests;
      if (!succeeded) {
        yield* Queue.take(purgeWakeup).pipe(
          Effect.asVoid,
          Effect.timeoutOrElse({
            duration: EXPIRED_PURGE_INTERVAL,
            orElse: () => Effect.void,
          }),
        );
      }
    }).pipe(Effect.repeat(Schedule.forever)),
  );

  return {
    expirePendingRequests,
    expireAllPendingRequests,
    listPendingContinuations,
    listPendingContinuationsForRun,
    reconcilePendingRequestsOnStartup,
    markContinuationsDispatched,
    purgeCredential,
    purgeSpaceCredentials,
    purgeConversationRequests,
    purgeExpiredRequests,
  };
});
