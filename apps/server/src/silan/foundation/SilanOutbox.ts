import type { CommandId } from "@t3tools/contracts";
import type {
  SilanConversationId,
  SilanPrincipalId,
  SilanRunId,
} from "@t3tools/contracts/silan/domain";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";

export const WORKING_RULE_JOB_PREFIX = "working-rule:";
export const MEMORY_CONSOLIDATION_JOB_PREFIX = "memory-consolidate:";

export type SilanChannel = "foreground" | "summary";

export interface SilanJob {
  readonly channel: SilanChannel;
  readonly key: string;
  readonly runId: SilanRunId;
  readonly lease: string;
}

export interface SilanActionIntent {
  readonly commandId: CommandId;
  readonly tool: string;
  readonly argumentsDigest: string;
  readonly actionDigest: string;
  readonly target: string;
  readonly expectedRevision: number | null;
}

export const SilanJournalCommand = Context.Reference<
  | {
      readonly job: SilanJob;
      readonly commandId: CommandId;
    }
  | undefined
>("t3/silan/foundation/SilanJournalCommand", { defaultValue: () => undefined });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const foreground = yield* Effect.acquireRelease(Queue.sliding<void>(1), Queue.shutdown);
  const summary = yield* Effect.acquireRelease(Queue.sliding<void>(1), Queue.shutdown);
  const queue = (channel: SilanChannel) => (channel === "foreground" ? foreground : summary);

  const enqueue = Effect.fn("SilanOutbox.enqueue")(function* (
    channel: SilanChannel,
    key: string,
    runId: SilanRunId,
  ) {
    if (key.startsWith(MEMORY_CONSOLIDATION_JOB_PREFIX)) {
      yield* sql`
        INSERT INTO silan_outbox (channel, job_key, run_id) VALUES (${channel}, ${key}, ${runId})
        ON CONFLICT (channel, job_key) DO UPDATE SET run_id = excluded.run_id
        WHERE silan_outbox.lease IS NULL
      `;
      return;
    }
    yield* sql`
      INSERT INTO silan_outbox (channel, job_key, run_id) VALUES (${channel}, ${key}, ${runId})
      ON CONFLICT (channel, job_key) DO NOTHING
    `;
  });

  const claim = Effect.fn("SilanOutbox.claim")(function* (
    channel: SilanChannel,
    executing: ReadonlySet<SilanConversationId> = new Set(),
    options?: {
      readonly skipConsolidation?: boolean | undefined;
    },
  ) {
    const lease = yield* random.uuidV4();
    const consolidationPattern = MEMORY_CONSOLIDATION_JOB_PREFIX + "%";
    const skipConsolidation = options?.skipConsolidation === true || executing.size > 0;
    const [job] = yield* sql<SilanJob>`
      UPDATE silan_outbox SET lease = ${lease}
      WHERE rowid = (
        SELECT queued.rowid FROM silan_outbox queued
        JOIN silan_runs candidate ON candidate.run_id = queued.run_id
        WHERE queued.channel = ${channel} AND queued.lease IS NULL
        ${
          channel === "foreground"
            ? sql`
          AND NOT EXISTS (
            SELECT 1 FROM silan_runs active
            WHERE active.environment_id = candidate.environment_id
              AND active.owner_scope = candidate.owner_scope
              AND active.conversation_id = candidate.conversation_id
              AND active.status = 'running'
          )
          AND (candidate.origin = 'user' OR (
            NOT EXISTS (
              SELECT 1 FROM silan_queued_messages q
              WHERE q.environment_id = candidate.environment_id AND q.owner_scope = candidate.owner_scope
                AND q.conversation_id = candidate.conversation_id
            ) AND NOT EXISTS (
              SELECT 1 FROM silan_runs u
              WHERE u.environment_id = candidate.environment_id AND u.owner_scope = candidate.owner_scope
                AND u.conversation_id = candidate.conversation_id AND u.origin = 'user' AND u.status = 'queued'
            )
          ))
          AND NOT EXISTS (
            SELECT 1 FROM silan_outbox claimed JOIN silan_runs active ON active.run_id = claimed.run_id
            WHERE claimed.channel = 'foreground' AND claimed.lease IS NOT NULL
              AND active.environment_id = candidate.environment_id
              AND active.owner_scope = candidate.owner_scope
              AND active.conversation_id = candidate.conversation_id
          )
          ${executing.size ? sql`AND candidate.conversation_id NOT IN ${sql.in([...executing])}` : sql``}
        `
            : skipConsolidation
              ? sql`AND queued.job_key NOT LIKE ${consolidationPattern}`
              : sql`
          AND (
            queued.job_key NOT LIKE ${consolidationPattern}
            OR (
              NOT EXISTS (
                SELECT 1 FROM silan_runs active
                WHERE active.environment_id = candidate.environment_id
                  AND active.owner_scope = candidate.owner_scope
                  AND active.status IN ('running', 'queued')
              )
              AND NOT EXISTS (
                SELECT 1 FROM silan_outbox fg
                JOIN silan_runs active ON active.run_id = fg.run_id
                WHERE fg.channel = 'foreground'
                  AND active.environment_id = candidate.environment_id
                  AND active.owner_scope = candidate.owner_scope
              )
            )
          )
        `
        }
        ORDER BY ${
          channel === "summary"
            ? sql`CASE WHEN queued.job_key LIKE ${consolidationPattern} THEN 1 ELSE 0 END, queued.rowid`
            : sql`queued.rowid`
        } LIMIT 1
      )
      RETURNING channel, job_key AS key, run_id AS runId, lease
    `;
    return job;
  });

  const unclaim = Effect.fn("SilanOutbox.unclaim")(function* (job: SilanJob) {
    yield* sql`
      UPDATE silan_outbox SET lease = NULL
      WHERE channel = ${job.channel} AND job_key = ${job.key}
        AND run_id = ${job.runId} AND lease = ${job.lease}
    `;
  });

  const owns = Effect.fn("SilanOutbox.owns")(function* (job: SilanJob) {
    const [row] = yield* sql`
      SELECT 1 FROM silan_outbox WHERE channel = ${job.channel} AND job_key = ${job.key}
        AND run_id = ${job.runId} AND lease = ${job.lease}
    `;
    return row !== undefined;
  });

  const finish = Effect.fn("SilanOutbox.finish")(function* (job: SilanJob) {
    yield* sql`
      DELETE FROM silan_outbox WHERE channel = ${job.channel} AND job_key = ${job.key}
        AND run_id = ${job.runId} AND lease = ${job.lease}
    `;
  });

  const retireRun = Effect.fn("SilanOutbox.retireRun")(function* (runId: SilanRunId) {
    yield* sql`DELETE FROM silan_outbox WHERE run_id = ${runId}`;
  });

  const retireQueuedForeground = Effect.fn("SilanOutbox.retireQueuedForeground")(function* (
    runIds: readonly SilanRunId[],
  ) {
    yield* sql`
        DELETE FROM silan_outbox
        WHERE channel = 'foreground' AND lease IS NULL AND ${sql.in("run_id", runIds)}
      `;
  });

  const prepareAction = Effect.fn("SilanOutbox.prepareAction")(function* (
    job: SilanJob,
    principalId: SilanPrincipalId,
    intent: SilanActionIntent,
  ) {
    const [prior] = yield* sql<{
      readonly commandId: CommandId;
      readonly state: "committed" | "unknown" | "notStarted";
    }>`
      SELECT command_id AS commandId, state FROM silan_action_journal
      WHERE run_id = ${job.runId} AND principal_id = ${principalId}
        AND tool = ${intent.tool} AND action_digest = ${intent.actionDigest}
        AND recovered = 1 AND state IN ('committed', 'unknown', 'notStarted')
      ORDER BY CASE state WHEN 'unknown' THEN 0 WHEN 'committed' THEN 1 ELSE 2 END, rowid DESC LIMIT 1
    `;
    if (prior?.state === "committed" || prior?.state === "unknown") return prior.state;
    yield* sql`
      INSERT INTO silan_action_journal (command_id, run_id, origin_run_id, lease, principal_id,
        tool, arguments_digest, action_digest, target_json, expected_revision, state, retry_of)
      VALUES (${intent.commandId}, ${job.runId}, ${job.runId}, ${job.lease}, ${principalId},
        ${intent.tool}, ${intent.argumentsDigest}, ${intent.actionDigest}, ${intent.target},
        ${intent.expectedRevision}, 'pending', ${prior?.commandId ?? null})
    `;
    return "pending" as const;
  });

  const startAction = Effect.fn("SilanOutbox.startAction")(function* (
    job: SilanJob,
    commandId: CommandId,
  ) {
    const [started] = yield* sql<{ readonly retryOf: CommandId | null }>`
      UPDATE silan_action_journal SET state = 'executing', retried = (retry_of IS NOT NULL)
      WHERE command_id = ${commandId} AND run_id = ${job.runId} AND lease = ${job.lease}
        AND state = 'pending'
      RETURNING retry_of AS retryOf
    `;
    if (started?.retryOf) {
      yield* sql`UPDATE silan_action_journal SET state = 'superseded' WHERE command_id = ${started.retryOf}`;
    }
    return started;
  });

  const finishAction = Effect.fn("SilanOutbox.finishAction")(
    (job: SilanJob, commandId: CommandId) => sql`
    UPDATE silan_action_journal SET state = 'finished'
    WHERE command_id = ${commandId} AND run_id = ${job.runId} AND lease = ${job.lease} AND state = 'executing'
      AND EXISTS (SELECT 1 FROM silan_runs WHERE run_id = ${job.runId} AND lease = ${job.lease} AND status = 'running')
  `,
  );

  const settleExternalAction = Effect.fn("SilanOutbox.settleExternalAction")(
    (job: SilanJob, commandId: CommandId, state: "committed" | "unknown" | "finished") => sql`
      UPDATE silan_action_journal SET state = ${state}, recovered = (${state} = 'unknown')
      WHERE command_id = ${commandId} AND run_id = ${job.runId} AND lease = ${job.lease}
        AND state IN ('pending', 'executing')
    `,
  );

  const recoverActions = Effect.fn("SilanOutbox.recoverActions")(function* () {
    const rows = yield* sql<{ readonly runId: SilanRunId }>`
      UPDATE silan_action_journal AS action
      SET recovered = 1, state = CASE
        WHEN action.state = 'unknown' OR (action.state = 'executing' AND action.tool GLOB 'mcp_*') THEN 'unknown'
        WHEN action.state = 'committed' OR EXISTS (
          SELECT 1 FROM silan_command_receipts AS receipt
          JOIN silan_runs AS run ON run.run_id = action.run_id
          WHERE receipt.environment_id = run.environment_id AND receipt.target_scope = run.owner_scope
            AND receipt.principal_id = action.principal_id AND receipt.command_id = action.command_id
        ) THEN 'committed'
        ELSE 'notStarted'
      END
      WHERE action.recovered = 0
        AND action.run_id IN (SELECT run_id FROM silan_runs WHERE status IN ('running', 'interrupted'))
        AND action.state IN ('pending', 'executing', 'committed', 'unknown')
      RETURNING run_id AS runId
    `;
    return new Set(rows.map(({ runId }) => runId));
  });

  const recover = Effect.fn("SilanOutbox.recover")(function* () {
    yield* sql`
      DELETE FROM silan_outbox
      WHERE (
        channel = 'summary'
        AND job_key NOT LIKE ${WORKING_RULE_JOB_PREFIX + "%"}
        AND job_key NOT LIKE ${MEMORY_CONSOLIDATION_JOB_PREFIX + "%"}
      )
        OR (channel = 'foreground' AND run_id NOT IN (SELECT run_id FROM silan_runs WHERE status = 'queued'))
    `;
    yield* sql`UPDATE silan_outbox SET lease = NULL WHERE lease IS NOT NULL`;
    yield* sql`
      INSERT INTO silan_outbox (channel, job_key, run_id)
      SELECT 'foreground', run_id, run_id FROM silan_runs WHERE status = 'queued'
      ORDER BY created_at, rowid
      ON CONFLICT (channel, job_key) DO NOTHING
    `;
  });

  return {
    enqueue,
    claim,
    unclaim,
    owns,
    finish,
    prepareAction,
    startAction,
    finishAction,
    settleExternalAction,
    recoverActions,
    recover,
    retireRun,
    retireQueuedForeground,
    wake: (channel: SilanChannel) => Queue.offer(queue(channel), undefined),
    awaitWork: (channel: SilanChannel) => Queue.take(queue(channel)),
    transaction: sql.withTransaction,
  };
});

export class SilanOutbox extends Context.Service<SilanOutbox, Effect.Success<typeof make>>()(
  "t3/silan/foundation/SilanOutbox",
) {}

export const layer = Layer.effect(SilanOutbox, make);
