import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE silan_ime_typing_events (
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      event_id TEXT NOT NULL,
      device_session_id TEXT NOT NULL,
      device_label TEXT,
      kind TEXT NOT NULL CHECK (kind IN (
        'committed_text', 'ai_ask', 'ai_rewrite', 'voice_polish', 'ai_completion'
      )),
      scene TEXT NOT NULL CHECK (scene IN (
        'chat', 'email', 'note', 'code', 'browser', 'general'
      )),
      app_label TEXT,
      text TEXT NOT NULL,
      meta_json TEXT CHECK (
        meta_json IS NULL OR (json_valid(meta_json) AND json_type(meta_json) = 'object')
      ),
      occurred_at TEXT NOT NULL,
      received_at TEXT NOT NULL,
      digested_memory_id TEXT,
      UNIQUE (environment_id, owner_scope, event_id),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    )
  `;

  yield* sql`
    CREATE INDEX silan_ime_typing_events_scope_time_idx
      ON silan_ime_typing_events (environment_id, owner_scope, occurred_at DESC, position DESC)
  `;
  yield* sql`
    CREATE INDEX silan_ime_typing_events_device_idx
      ON silan_ime_typing_events (environment_id, owner_scope, device_session_id, occurred_at DESC, position DESC)
  `;
  yield* sql`
    CREATE INDEX silan_ime_typing_events_received_idx
      ON silan_ime_typing_events (received_at)
  `;

  yield* sql`
    CREATE VIRTUAL TABLE silan_ime_typing_events_fts USING fts5(
      tokens,
      app_tokens,
      environment_id UNINDEXED,
      owner_scope UNINDEXED,
      event_id UNINDEXED,
      tokenize = 'unicode61 tokenchars ''_-./:#@'''
    )
  `;
  yield* sql`
    INSERT INTO silan_ime_typing_events_fts(silan_ime_typing_events_fts, rank)
      VALUES ('secure-delete', 1)
  `;

  // Snapshot tables with incoming foreign keys to silan_memory_entries before rebuilding it so
  // SQLite does not rewrite their foreign-key targets to the renamed temporary table.
  yield* sql`CREATE TEMP TABLE silan_mem_transitions_pre_ime AS SELECT * FROM silan_memory_transitions`;
  yield* sql`CREATE TEMP TABLE silan_mem_embeddings_pre_ime AS SELECT * FROM silan_memory_embeddings`;
  yield* sql`DROP TABLE silan_memory_transitions`;
  yield* sql`DROP TABLE silan_memory_embeddings`;

  yield* sql`ALTER TABLE silan_memory_entries RENAME TO silan_memory_entries_pre_ime`;

  yield* sql`DROP INDEX IF EXISTS silan_memory_entries_scope_idx`;
  yield* sql`DROP INDEX IF EXISTS silan_memory_entries_lineage_idx`;
  yield* sql`DROP INDEX IF EXISTS silan_memory_entries_active_scope_idx`;
  yield* sql`DROP INDEX IF EXISTS silan_memory_entries_conversation_idx`;
  yield* sql`DROP INDEX IF EXISTS silan_memory_entries_rules_idx`;
  yield* sql`DROP INDEX IF EXISTS silan_memory_entries_expirations_idx`;
  yield* sql`DROP INDEX IF EXISTS silan_memory_entries_pinned_idx`;
  yield* sql`DROP INDEX IF EXISTS silan_memory_entries_consolidation_batch_idx`;
  yield* sql`DROP INDEX IF EXISTS silan_memory_entries_retracted_updated_idx`;

  yield* sql`
    CREATE TABLE silan_memory_entries (
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      memory_id TEXT NOT NULL,
      lineage_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      scope_kind TEXT NOT NULL CHECK (scope_kind IN ('global', 'space', 'conversation', 'bot', 'botInSpace')),
      space_id TEXT,
      conversation_id TEXT,
      bot_id TEXT,
      kind TEXT NOT NULL CHECK (kind IN ('fact', 'preference', 'workingRule', 'commemorative', 'witness', 'skill')),
      origin TEXT NOT NULL CHECK (origin IN ('userStated', 'silanInferred', 'thirdPartyClaim', 'botObserved', 'consolidated')),
      author_kind TEXT NOT NULL CHECK (author_kind IN ('user', 'silan', 'bot', 'system')),
      author_id TEXT,
      author_thread_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('candidate', 'active', 'paused', 'superseded', 'retracted')),
      sensitivity TEXT NOT NULL DEFAULT 'standard' CHECK (sensitivity IN ('standard', 'sensitive', 'commemorative')),
      confirmed INTEGER NOT NULL DEFAULT 0 CHECK (confirmed IN (0, 1)),
      pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
      summary TEXT NOT NULL,
      body TEXT NOT NULL,
      tags_json TEXT,
      rule_key TEXT,
      rule_value TEXT,
      context_use TEXT CHECK (context_use IS NULL OR context_use IN ('onRequest', 'privateDefault')),
      inference_category TEXT,
      source_kind TEXT CHECK (source_kind IS NULL OR source_kind IN ('userMessage', 'workResult', 'workVerification', 'note', 'imeEvent')),
      source_id TEXT,
      source_revision INTEGER,
      supporting_source_json TEXT,
      evidence_quote TEXT,
      reference_kind TEXT CHECK (reference_kind IS NULL OR reference_kind IN ('space', 'matter', 'object', 'note')),
      reference_id TEXT,
      reference_revision INTEGER,
      valid_from TEXT NOT NULL,
      valid_until TEXT,
      expires_at TEXT,
      superseded_by TEXT,
      conflict_with_id TEXT,
      consolidation_batch_id TEXT,
      hit_count INTEGER NOT NULL DEFAULT 0 CHECK (hit_count >= 0),
      last_used_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      source_block_id TEXT,
      reference_block_id TEXT,
      UNIQUE (environment_id, owner_scope, memory_id),
      CHECK (
        (scope_kind = 'global' AND space_id IS NULL AND bot_id IS NULL)
        OR (scope_kind = 'space' AND space_id IS NOT NULL AND bot_id IS NULL)
        OR (scope_kind = 'conversation' AND conversation_id IS NOT NULL AND bot_id IS NULL)
        OR (scope_kind = 'bot' AND bot_id IS NOT NULL AND space_id IS NULL)
        OR (scope_kind = 'botInSpace' AND bot_id IS NOT NULL AND space_id IS NOT NULL)
      ),
      CHECK (
        (author_kind = 'user' AND author_id IS NOT NULL)
        OR (author_kind = 'silan' AND author_id IS NULL)
        OR (author_kind = 'bot' AND author_id IS NOT NULL)
        OR (author_kind = 'system' AND author_id IS NULL)
      ),
      CHECK (kind <> 'workingRule' OR (rule_key IS NOT NULL AND rule_value IS NOT NULL)),
      CHECK (
        (source_kind IS NULL AND source_id IS NULL AND source_revision IS NULL)
        OR (source_kind IS NOT NULL AND source_id IS NOT NULL AND source_revision IS NOT NULL)
      ),
      CHECK (
        (reference_kind IS NULL AND reference_id IS NULL AND reference_revision IS NULL)
        OR (reference_kind IS NOT NULL AND reference_id IS NOT NULL AND reference_revision IS NOT NULL)
      ),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope),
      FOREIGN KEY (environment_id, owner_scope, superseded_by)
        REFERENCES silan_memory_entries (environment_id, owner_scope, memory_id)
    )
  `;

  yield* sql`
    INSERT INTO silan_memory_entries (
      position, environment_id, owner_scope, memory_id, lineage_id, revision,
      scope_kind, space_id, conversation_id, bot_id, kind, origin,
      author_kind, author_id, author_thread_id, status, sensitivity, confirmed, pinned,
      summary, body, tags_json, rule_key, rule_value, context_use, inference_category,
      source_kind, source_id, source_revision, supporting_source_json, evidence_quote,
      reference_kind, reference_id, reference_revision, valid_from, valid_until, expires_at,
      superseded_by, conflict_with_id, consolidation_batch_id, hit_count, last_used_at,
      created_at, updated_at, source_block_id, reference_block_id
    )
    SELECT
      position, environment_id, owner_scope, memory_id, lineage_id, revision,
      scope_kind, space_id, conversation_id, bot_id, kind, origin,
      author_kind, author_id, author_thread_id, status, sensitivity, confirmed, pinned,
      summary, body, tags_json, rule_key, rule_value, context_use, inference_category,
      source_kind, source_id, source_revision, supporting_source_json, evidence_quote,
      reference_kind, reference_id, reference_revision, valid_from, valid_until, expires_at,
      NULL, conflict_with_id, consolidation_batch_id, hit_count, last_used_at,
      created_at, updated_at, source_block_id, reference_block_id
    FROM silan_memory_entries_pre_ime
  `;

  yield* sql`
    UPDATE silan_memory_entries
    SET superseded_by = (
      SELECT o.superseded_by FROM silan_memory_entries_pre_ime o
      WHERE o.position = silan_memory_entries.position
    )
    WHERE EXISTS (
      SELECT 1 FROM silan_memory_entries_pre_ime o
      WHERE o.position = silan_memory_entries.position AND o.superseded_by IS NOT NULL
    )
  `;

  yield* sql`
    UPDATE silan_memory_entries_pre_ime
    SET superseded_by = NULL
    WHERE superseded_by IS NOT NULL
  `;
  yield* sql`DROP TABLE silan_memory_entries_pre_ime`;

  yield* sql`
    CREATE INDEX silan_memory_entries_scope_idx
      ON silan_memory_entries (environment_id, owner_scope, position DESC)
  `;
  yield* sql`
    CREATE INDEX silan_memory_entries_lineage_idx
      ON silan_memory_entries (environment_id, owner_scope, lineage_id, revision DESC)
  `;
  yield* sql`
    CREATE INDEX silan_memory_entries_active_scope_idx
      ON silan_memory_entries (environment_id, owner_scope, scope_kind, space_id, bot_id, status, updated_at DESC, position DESC)
  `;
  yield* sql`
    CREATE INDEX silan_memory_entries_conversation_idx
      ON silan_memory_entries (environment_id, owner_scope, conversation_id, status, position DESC)
      WHERE conversation_id IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX silan_memory_entries_rules_idx
      ON silan_memory_entries (environment_id, owner_scope, rule_key, scope_kind, status, position DESC)
      WHERE rule_key IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX silan_memory_entries_expirations_idx
      ON silan_memory_entries (environment_id, owner_scope, expires_at)
      WHERE status = 'active' AND expires_at IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX silan_memory_entries_pinned_idx
      ON silan_memory_entries (environment_id, owner_scope, scope_kind, space_id, position DESC)
      WHERE status = 'active' AND pinned = 1
  `;
  yield* sql`
    CREATE INDEX silan_memory_entries_consolidation_batch_idx
      ON silan_memory_entries (environment_id, owner_scope, consolidation_batch_id)
      WHERE consolidation_batch_id IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX silan_memory_entries_retracted_updated_idx
      ON silan_memory_entries (environment_id, owner_scope, updated_at)
      WHERE status IN ('retracted', 'superseded')
  `;

  yield* sql`
    CREATE TABLE silan_memory_transitions (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      memory_id TEXT NOT NULL,
      lineage_id TEXT NOT NULL,
      from_memory_id TEXT,
      from_summary TEXT NOT NULL,
      user_said TEXT,
      changed_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, memory_id),
      FOREIGN KEY (environment_id, owner_scope, memory_id)
        REFERENCES silan_memory_entries (environment_id, owner_scope, memory_id)
        ON DELETE CASCADE
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX silan_memory_transitions_lineage_idx
      ON silan_memory_transitions (environment_id, owner_scope, lineage_id, changed_at DESC)
  `;
  yield* sql`INSERT INTO silan_memory_transitions SELECT * FROM silan_mem_transitions_pre_ime`;
  yield* sql`DROP TABLE silan_mem_transitions_pre_ime`;

  yield* sql`
    CREATE TABLE silan_memory_embeddings (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      memory_id TEXT NOT NULL,
      model_id TEXT NOT NULL,
      dimensions INTEGER NOT NULL CHECK (dimensions > 0),
      embedding BLOB NOT NULL,
      content_hash TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, memory_id, model_id),
      FOREIGN KEY (environment_id, owner_scope, memory_id)
        REFERENCES silan_memory_entries (environment_id, owner_scope, memory_id) ON DELETE CASCADE
    ) WITHOUT ROWID
  `;
  yield* sql`INSERT INTO silan_memory_embeddings SELECT * FROM silan_mem_embeddings_pre_ime`;
  yield* sql`DROP TABLE silan_mem_embeddings_pre_ime`;
});
