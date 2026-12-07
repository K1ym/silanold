import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { SilanRunScope } from "../foundation/SilanRunStore.ts";

interface WorkLedgerRow {
  readonly workId: string;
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
  readonly merged: number;
  readonly closed: number;
}

const MAX_PROJECTED_ITEMS = 128;

export const loadSilanWorkLedger = Effect.fn("SilanContext.loadWorkLedger")(function* (
  sql: SqlClient.SqlClient,
  scope: SilanRunScope,
  spaceId: SilanSpaceId | undefined,
): Effect.fn.Return<SilanWorkLedger | undefined> {
  const rows = yield* sql<
    WorkLedgerRow & {
      readonly active: number;
      readonly merged: number;
      readonly closed: number;
    }
  >`
    WITH candidates AS (
      SELECT w.id AS workId, substr(coalesce(json_extract(w.work_json, '$.title'), w.id), 1, 128) AS title,
        w.status, d.attempt, d.status AS attemptStatus,
        COALESCE(json_extract(w.work_json, '$.mountId'), json_extract(w.work_json, '$.resource.mountId')) AS mountId,
        COALESCE(json_extract(d.delegation_json, '$.result.gitHandoff.branch'),
          json_extract(w.work_json, '$.resource.branch')) AS branch,
        COALESCE(json_extract(d.delegation_json, '$.result.gitHandoff.baseCommit'),
          json_extract(w.work_json, '$.resource.baseCommit')) AS baseCommit,
        json_extract(d.delegation_json, '$.result.gitHandoff.headCommit') AS headCommit,
        json_extract(d.delegation_json, '$.result.status') AS resultStatus,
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
    ), receipts AS (
      SELECT candidates.*,
        COALESCE((
          SELECT CASE json_extract(g.value, '$.allPassed') WHEN 1 THEN 'passed' ELSE 'failed' END
          FROM json_each(candidates.result, '$.verification.gateReceipts') g
          WHERE json_extract(g.value, '$.headCommit') = candidates.headCommit
          ORDER BY g.key DESC LIMIT 1
        ), 'pending') AS gateStatus,
        COALESCE(json_extract(result, '$.evalReceipt.status'),
          json_extract(result, '$.evalReceipts[#-1].status'),
          CASE json_extract(result, '$.evalReceipts[#-1].allPassed')
            WHEN 1 THEN 'passed' WHEN 0 THEN 'failed' END, 'pending') AS evalStatus,
        COALESCE(json_extract(result, '$.blindReviewReceipt.verdict'),
          json_extract(result, '$.blindReviewReceipts[#-1].verdict'), 'pending') AS blindReviewStatus,
        CASE
          WHEN json_extract(result, '$.mergeReceipt.mergedCommit') = headCommit THEN 'merged'
          WHEN headCommit IS NOT NULL THEN 'pending'
          ELSE 'unavailable'
        END AS mergeStatus
      FROM candidates
    ), prioritized AS (
      SELECT *,
        CASE
          WHEN mergeStatus = 'merged' THEN 3
          WHEN status = 'revoked' THEN 4
          WHEN status = 'proposed' OR attemptStatus IN ('clarification', 'needsVerification', 'failed', 'cancelled')
            OR resultStatus IN ('verificationFailed', 'boundaryViolation', 'userRejected') THEN 0
          WHEN status = 'approved' OR mergeStatus = 'pending' OR resultStatus = 'awaitingVerification' THEN 1
          ELSE 4
        END AS priority
      FROM receipts
    )
    SELECT *, count(*) FILTER (WHERE priority < 3) OVER () AS active,
      count(*) FILTER (WHERE priority = 3) OVER () AS merged,
      count(*) FILTER (WHERE priority = 4) OVER () AS closed
    FROM prioritized
    ORDER BY priority, (attempt IS NULL), workId
    LIMIT ${MAX_PROJECTED_ITEMS}
  `.pipe(Effect.orDie);
  const first = rows[0];
  if (!first) return undefined;
  const { active, merged, closed } = first;
  const entries = rows
    .slice(0, active)
    .map(
      ({
        workId,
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
  return { entries, active, merged, closed };
});
