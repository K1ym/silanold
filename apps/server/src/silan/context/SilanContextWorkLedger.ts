import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { SilanRunScope } from "../foundation/SilanRunStore.ts";

interface WorkLedgerRow {
  readonly workId: string;
  readonly conversationId: string;
  readonly title: string;
  readonly status: string;
  readonly attempt: number | null;
  readonly attemptStatus: string | null;
  readonly mountId: string | null;
  readonly branch: string | null;
  readonly baseCommit: string | null;
  readonly headCommit: string | null;
  readonly gateStatus: string | null;
  readonly evalStatus: string | null;
  readonly blindReviewStatus: string | null;
  readonly mergeStatus: string;
}

interface WorkLedgerEntry extends WorkLedgerRow {
  readonly baseShortSha?: string;
  readonly headShortSha?: string;
}

export interface SilanWorkLedger {
  readonly entries: ReadonlyArray<WorkLedgerEntry>;
  readonly active: number;
  readonly pendingMerge?: number;
  readonly merged: number;
  readonly closed: number;
}

const MAX_PROJECTED_ITEMS = 128;

export const loadSilanWorkLedger = Effect.fn("SilanContext.loadWorkLedger")(function* (
  sql: SqlClient.SqlClient,
  scope: SilanRunScope,
  spaceId: SilanSpaceId | undefined,
): Effect.fn.Return<SilanWorkLedger | undefined> {
  const now = yield* Clock.currentTimeMillis;
  const rows = yield* sql<
    WorkLedgerRow & {
      readonly active: number;
      readonly pendingMerge: number;
      readonly merged: number;
      readonly closed: number;
    }
  >`
    WITH candidates AS (
      SELECT w.id AS workId, substr(coalesce(json_extract(w.work_json, '$.title'), w.id), 1, 128) AS title,
        w.conversation_id AS conversationId,
        CASE WHEN w.status IN ('proposed', 'approved') AND w.expires_at_ms <= ${now}
          THEN 'expired' ELSE w.status END AS status,
        d.attempt, d.status AS attemptStatus,
        COALESCE(json_extract(w.work_json, '$.mountId'), json_extract(w.work_json, '$.resource.mountId')) AS mountId,
        COALESCE(json_extract(d.delegation_json, '$.result.gitHandoff.branch'),
          json_extract(w.work_json, '$.resource.branch')) AS branch,
        COALESCE(json_extract(d.delegation_json, '$.result.gitHandoff.baseCommit'),
          json_extract(w.work_json, '$.resource.baseCommit')) AS baseCommit,
        json_extract(d.delegation_json, '$.result.gitHandoff.headCommit') AS headCommit,
        json_extract(d.delegation_json, '$.result.status') AS resultStatus,
        json_extract(d.delegation_json, '$.validationJobs') AS jobs,
        json_extract(d.delegation_json, '$.result') AS result
      FROM silan_work w
      LEFT JOIN silan_work_delegations d ON d.work_id = w.id
        AND d.attempt = (SELECT max(a.attempt) FROM silan_work_delegations a WHERE a.work_id = w.id)
      WHERE w.environment_id = ${scope.environmentId} AND w.owner_scope = ${scope.ownerScope}
        AND (
          w.conversation_id = ${scope.conversationId}
          ${
            spaceId === undefined
              ? sql``
              : sql`OR w.space_id = ${spaceId} OR w.conversation_id IN (
            SELECT conversation_id FROM silan_conversations
            WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
              AND space_id = ${spaceId}
          )`
          }
        )
    ), latestReceipts AS (
      SELECT candidates.*,
        json_extract(result, '$.verification.gateReceipts[#-1]') AS gate,
        json_extract(result, '$.verification.evalReceipts[#-1]') AS eval,
        json_extract(result, '$.verification.blindReviewReceipts[#-1]') AS review
      FROM candidates
    ), receipts AS (
      SELECT latestReceipts.*,
        CASE
          WHEN json_extract(jobs, '$.gate.headCommit') = headCommit
            AND COALESCE(json_extract(jobs, '$.gate.baseCommit'), baseCommit) IS baseCommit
            AND json_extract(jobs, '$.gate.progress.status') IN ('running', 'failed', 'cancelled')
            THEN json_extract(jobs, '$.gate.progress.status')
          WHEN gate IS NULL THEN CASE WHEN attempt > 1 AND EXISTS (
            SELECT 1 FROM silan_work_delegations older WHERE older.work_id = latestReceipts.workId
              AND older.attempt < latestReceipts.attempt
              AND json_type(older.delegation_json, '$.result.verification.gateReceipts[#-1]') = 'object'
          ) THEN 'stale' ELSE 'pending' END
          WHEN json_extract(gate, '$.headCommit') IS NOT headCommit THEN 'stale'
          WHEN COALESCE(json_extract(gate, '$.baseCommit'), baseCommit) IS NOT baseCommit THEN 'stale'
          WHEN json_extract(gate, '$.allPassed') = 1 THEN 'passed'
          ELSE 'failed'
        END AS gateStatus,
        CASE
          WHEN json_extract(jobs, '$.eval.headCommit') = headCommit
            AND COALESCE(json_extract(jobs, '$.eval.baseCommit'), baseCommit) IS baseCommit
            AND json_extract(jobs, '$.eval.progress.status') IN ('running', 'failed', 'cancelled')
            THEN json_extract(jobs, '$.eval.progress.status')
          WHEN eval IS NULL THEN CASE WHEN attempt > 1 AND EXISTS (
            SELECT 1 FROM silan_work_delegations older WHERE older.work_id = latestReceipts.workId
              AND older.attempt < latestReceipts.attempt
              AND json_type(older.delegation_json, '$.result.verification.evalReceipts[#-1]') = 'object'
          ) THEN 'stale' ELSE 'pending' END
          WHEN json_extract(eval, '$.headCommit') IS NOT headCommit THEN 'stale'
          WHEN COALESCE(json_extract(eval, '$.baseCommit'), baseCommit) IS NOT baseCommit THEN 'stale'
          WHEN json_extract(eval, '$.allPassed') = 1 THEN 'passed'
          ELSE 'failed'
        END AS evalStatus,
        CASE
          WHEN json_extract(jobs, '$.blindReview.headCommit') = headCommit
            AND COALESCE(json_extract(jobs, '$.blindReview.baseCommit'), baseCommit) IS baseCommit
            AND json_extract(jobs, '$.blindReview.progress.status') IN ('running', 'failed', 'cancelled')
            THEN json_extract(jobs, '$.blindReview.progress.status')
          WHEN review IS NULL THEN CASE WHEN attempt > 1 AND EXISTS (
            SELECT 1 FROM silan_work_delegations older WHERE older.work_id = latestReceipts.workId
              AND older.attempt < latestReceipts.attempt
              AND json_type(older.delegation_json, '$.result.verification.blindReviewReceipts[#-1]') = 'object'
          ) THEN 'stale' ELSE 'pending' END
          WHEN json_extract(review, '$.headCommit') IS NOT headCommit THEN 'stale'
          WHEN COALESCE(json_extract(review, '$.baseCommit'), baseCommit) IS NOT baseCommit THEN 'stale'
          WHEN json_extract(review, '$.ownerDecision') IS NOT NULL THEN 'owner_decided'
          ELSE json_extract(review, '$.verdict')
        END AS blindReviewStatus,
        CASE
          WHEN json_extract(result, '$.mergeReceipt.mergedCommit') = headCommit THEN 'merged'
          WHEN json_type(result, '$.mergeReceipt') = 'object' THEN 'stale'
          WHEN json_extract(result, '$.mergeProposed.headCommit') = headCommit THEN 'proposed'
          WHEN json_type(result, '$.mergeProposed') = 'object' THEN 'stale'
          WHEN headCommit IS NOT NULL
            AND (baseCommit IS NULL OR headCommit <> baseCommit)
            AND COALESCE(json_extract(result, '$.gitHandoff.aheadCount'), 1) > 0 THEN 'pending'
          ELSE 'unavailable'
        END AS mergeStatus
      FROM latestReceipts
    ), prioritized AS (
      SELECT *,
        CASE
          WHEN mergeStatus = 'merged' THEN 3
          WHEN status IN ('revoked', 'expired') OR resultStatus = 'userRejected' THEN 4
          WHEN status = 'proposed' OR attemptStatus IN ('clarification', 'needsVerification', 'failed', 'cancelled')
            OR resultStatus IN ('verificationFailed', 'boundaryViolation') THEN 0
          WHEN status = 'approved' OR mergeStatus IN ('pending', 'proposed', 'stale') OR resultStatus = 'awaitingVerification' THEN 1
          WHEN resultStatus = 'userAccepted' THEN 4
          ELSE 4
        END AS priority
      FROM receipts
    )
    SELECT *, count(*) FILTER (WHERE priority < 3) OVER () AS active,
      count(*) FILTER (
        WHERE status NOT IN ('revoked', 'expired')
          AND COALESCE(resultStatus, '') <> 'userRejected'
          AND mergeStatus IN ('pending', 'proposed', 'stale')
      ) OVER () AS pendingMerge,
      count(*) FILTER (WHERE priority = 3) OVER () AS merged,
      count(*) FILTER (WHERE priority = 4) OVER () AS closed
    FROM prioritized
    WHERE conversationId = ${scope.conversationId} OR priority < 3
    ORDER BY priority, (attempt IS NULL), workId
    LIMIT ${MAX_PROJECTED_ITEMS}
  `.pipe(Effect.orDie);
  const first = rows[0];
  if (!first) return undefined;
  const { active, pendingMerge, merged, closed } = first;
  const entries = rows.map(
    ({
      workId,
      conversationId,
      title,
      status,
      attempt,
      attemptStatus,
      mountId,
      branch,
      baseCommit,
      headCommit,
      gateStatus,
      evalStatus,
      blindReviewStatus,
      mergeStatus,
    }) => ({
      workId,
      conversationId,
      title,
      status,
      attempt,
      attemptStatus,
      mountId,
      branch,
      baseCommit,
      headCommit,
      ...(baseCommit ? { baseShortSha: baseCommit.slice(0, 12) } : {}),
      ...(headCommit ? { headShortSha: headCommit.slice(0, 12) } : {}),
      gateStatus,
      evalStatus,
      blindReviewStatus,
      mergeStatus,
    }),
  );
  return { entries, active, pendingMerge, merged, closed };
});
