import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    ALTER TABLE silan_conversation_messages ADD COLUMN origin TEXT NOT NULL DEFAULT 'user'
      CHECK (origin IN ('user', 'coordinator_continuation'))
  `;
  yield* sql`
    ALTER TABLE silan_conversation_messages ADD COLUMN context_ordinal INTEGER
  `;
  yield* sql`
    ALTER TABLE silan_runs ADD COLUMN origin TEXT NOT NULL DEFAULT 'user'
      CHECK (origin IN ('user', 'coordinator_continuation'))
  `;
  yield* sql`
    CREATE INDEX silan_runs_queued_coordinator_idx
      ON silan_runs (environment_id, owner_scope, conversation_id)
      WHERE origin = 'coordinator_continuation' AND status = 'queued'
  `;
  yield* sql`
    CREATE TABLE silan_coordinator_events (
      event_key TEXT PRIMARY KEY NOT NULL,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      work_id TEXT,
      attempt INTEGER CHECK (attempt > 0),
      kind TEXT NOT NULL CHECK (kind IN (
        'work_completed', 'work_failed', 'work_cancelled', 'work_needs_verification',
        'work_blocked_credential', 'work_blocked_approval', 'work_unblocked',
        'work_gate_finished', 'work_eval_finished', 'work_blind_review_finished',
        'credential_resolved'
      )),
      revision INTEGER CHECK (revision > 0),
      base_commit TEXT,
      head_commit TEXT,
      payload_json TEXT NOT NULL CHECK (json_valid(payload_json) AND json_type(payload_json) = 'object'),
      created_at TEXT NOT NULL,
      claimed_by_run_id TEXT REFERENCES silan_runs (run_id) ON UPDATE CASCADE ON DELETE SET NULL,
      consumed_at TEXT,
      FOREIGN KEY (environment_id, owner_scope, conversation_id)
        REFERENCES silan_conversations (environment_id, owner_scope, conversation_id) ON DELETE CASCADE
    )
  `;
  yield* sql`
    CREATE INDEX silan_coordinator_events_scope_idx
      ON silan_coordinator_events (environment_id, owner_scope, conversation_id, consumed_at, created_at)
  `;
  yield* sql`
    CREATE INDEX silan_coordinator_events_claim_idx ON silan_coordinator_events (claimed_by_run_id)
      WHERE claimed_by_run_id IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX silan_coordinator_events_pending_idx ON silan_coordinator_events (created_at)
      WHERE consumed_at IS NULL AND claimed_by_run_id IS NULL
  `;
  yield* sql`
    CREATE INDEX silan_work_ledger_scope_idx
      ON silan_work (environment_id, owner_scope, conversation_id)
  `;
  yield* sql`
    CREATE INDEX silan_credential_requests_auto_continue_idx
      ON silan_credential_requests (environment_id, owner_scope, conversation_id, created_at)
      WHERE auto_continue = 1 AND status IN ('saved', 'cancelled', 'expired')
  `;
});
