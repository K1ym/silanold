import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Reversible file snapshots for non-Git Work folders plus conflict
// side-drafts; rows key on logical (mount_id, rel_path) with before/after
// bytes + SHA-256. Also drops NOT NULL on silan_bot_threads.project_id so
// bot Work threads need no synthetic project id (D-11).
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE silan_file_snapshots (
      snapshot_id TEXT PRIMARY KEY,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      work_id TEXT,
      space_id TEXT,
      mount_id TEXT,
      root_label TEXT,
      rel_path TEXT NOT NULL,
      revision_seq INTEGER NOT NULL,
      before_existed INTEGER NOT NULL CHECK (before_existed IN (0, 1)),
      before_sha256 TEXT,
      before_bytes BLOB,
      after_existed INTEGER NOT NULL DEFAULT 1 CHECK (after_existed IN (0, 1)),
      after_sha256 TEXT,
      conflict_draft_rel_path TEXT,
      created_at TEXT NOT NULL,
      restored_at TEXT,
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX silan_file_snapshots_work_idx
      ON silan_file_snapshots (environment_id, owner_scope, work_id, revision_seq DESC)
  `;
  yield* sql`
    CREATE INDEX silan_file_snapshots_path_idx
      ON silan_file_snapshots (environment_id, owner_scope, mount_id, rel_path, revision_seq DESC)
  `;

  yield* sql`
    CREATE TABLE silan_file_conflict_drafts (
      conflict_id TEXT PRIMARY KEY,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      work_id TEXT,
      mount_id TEXT,
      rel_path TEXT NOT NULL,
      conflict_rel_path TEXT NOT NULL,
      expected_sha256 TEXT,
      actual_disk_sha256 TEXT,
      proposed_sha256 TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX silan_file_conflict_drafts_work_idx
      ON silan_file_conflict_drafts (environment_id, owner_scope, work_id, created_at DESC)
  `;

  // `project_id` becomes nullable: non-Git Work threads are registered without
  // the retired synthetic `silan-work:` project id. Rebuild + copy keeps
  // historical rows and indexes identical otherwise.
  yield* sql`PRAGMA defer_foreign_keys = ON`;
  const [botThreads] = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'silan_bot_threads'
  `;
  if (botThreads !== undefined) {
    yield* sql`ALTER TABLE silan_bot_threads RENAME TO silan_bot_threads_pre142`;
    yield* sql`
      CREATE TABLE silan_bot_threads (
        environment_id TEXT NOT NULL,
        owner_scope TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        project_id TEXT,
        role_in_task TEXT NOT NULL CHECK (role_in_task IN ('lead', 'helper', 'reviewer')),
        parent_thread_id TEXT,
        delegation_depth INTEGER NOT NULL CHECK (delegation_depth >= 0 AND delegation_depth <= 2),
        effective_access TEXT NOT NULL CHECK (effective_access IN ('readOnly', 'workspaceWrite', 'full')),
        work_id TEXT,
        group_id TEXT,
        conversation_id TEXT,
        status TEXT NOT NULL CHECK (status IN ('starting', 'running', 'needsYou', 'completed', 'failed', 'cancelled')),
        provider_sequence INTEGER NOT NULL DEFAULT 0 CHECK (provider_sequence >= 0),
        run_id TEXT,
        headline TEXT,
        assignment_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        space_id TEXT,
        mount_id TEXT,
        PRIMARY KEY (environment_id, owner_scope, thread_id),
        FOREIGN KEY (environment_id, owner_scope, bot_id)
          REFERENCES silan_bots (environment_id, owner_scope, bot_id) ON DELETE CASCADE
      ) WITHOUT ROWID
    `;
    yield* sql`
      INSERT INTO silan_bot_threads (
        environment_id, owner_scope, thread_id, bot_id, project_id, role_in_task,
        parent_thread_id, delegation_depth, effective_access, work_id, group_id,
        conversation_id, status, provider_sequence, run_id, headline, assignment_json,
        created_at, updated_at, space_id, mount_id
      )
      SELECT
        environment_id, owner_scope, thread_id, bot_id, project_id, role_in_task,
        parent_thread_id, delegation_depth, effective_access, work_id, group_id,
        conversation_id, status, provider_sequence, run_id, headline, assignment_json,
        created_at, updated_at, space_id, mount_id
      FROM silan_bot_threads_pre142
    `;
    yield* sql`DROP TABLE silan_bot_threads_pre142`;
    yield* sql`
      CREATE INDEX silan_bot_threads_bot_idx
        ON silan_bot_threads (environment_id, owner_scope, bot_id, updated_at DESC)
    `;
    yield* sql`
      CREATE INDEX silan_bot_threads_project_idx
        ON silan_bot_threads (environment_id, owner_scope, project_id)
    `;
    yield* sql`
      CREATE INDEX silan_bot_threads_live_idx
        ON silan_bot_threads (status)
        WHERE work_id IS NULL AND status IN ('starting', 'running', 'needsYou')
    `;
  }
});
