import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Three-tier provenance (stated / claimed / inferred) + dependency edges +
// cascade invalidation. `tier` derives solely from (origin, author_kind,
// confirmed); CHECKs + triggers block laundering machine assertions into
// user facts, and `invalidated` marks retracted-provenance rows.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // All three tables are rebuilt: CHECKs can't be extended via ALTER, DROP
  // TABLE cascades into child FKs, and RENAME rewrites child FK targets
  // (legacy_alter_table is a no-op). defer_foreign_keys postpones the
  // superseded_by self-FK to commit so row order cannot trip it.
  yield* sql`PRAGMA defer_foreign_keys = ON`;

  const [preTransitions] = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name = 'silan_memory_transitions'
  `;
  const [preEmbeddings] = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name = 'silan_memory_embeddings'
  `;

  if (preTransitions !== undefined) {
    yield* sql`ALTER TABLE silan_memory_transitions RENAME TO silan_memory_transitions_pre141`;
  }
  if (preEmbeddings !== undefined) {
    yield* sql`ALTER TABLE silan_memory_embeddings RENAME TO silan_memory_embeddings_pre141`;
  }
  yield* sql`ALTER TABLE silan_memory_entries RENAME TO silan_memory_entries_pre141`;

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
      status TEXT NOT NULL CHECK (status IN ('candidate', 'active', 'paused', 'superseded', 'retracted', 'invalidated')),
      tier TEXT NOT NULL DEFAULT 'inferred' CHECK (tier IN ('stated', 'claimed', 'inferred')),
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
      source_kind TEXT CHECK (source_kind IS NULL OR source_kind IN ('userMessage', 'workResult', 'workVerification', 'note')),
      source_id TEXT,
      source_revision INTEGER,
      source_block_id TEXT,
      supporting_source_json TEXT,
      evidence_quote TEXT,
      reference_kind TEXT CHECK (reference_kind IS NULL OR reference_kind IN ('space', 'matter', 'object', 'note')),
      reference_id TEXT,
      reference_revision INTEGER,
      reference_block_id TEXT,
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
      CHECK (
        (tier = 'stated' AND origin = 'userStated' AND author_kind = 'user')
        OR (tier <> 'stated' AND NOT (origin = 'userStated' AND author_kind = 'user'))
      ),
      CHECK (tier <> 'claimed' OR confirmed = 1),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope),
      FOREIGN KEY (environment_id, owner_scope, superseded_by)
        REFERENCES silan_memory_entries (environment_id, owner_scope, memory_id)
    )
  `;

  yield* sql`
    INSERT INTO silan_memory_entries (
      position,
      environment_id, owner_scope, memory_id, lineage_id, revision,
      scope_kind, space_id, conversation_id, bot_id,
      kind, origin, author_kind, author_id, author_thread_id,
      status, tier, sensitivity, confirmed, pinned,
      summary, body, tags_json, rule_key, rule_value, context_use, inference_category,
      source_kind, source_id, source_revision, source_block_id, supporting_source_json, evidence_quote,
      reference_kind, reference_id, reference_revision, reference_block_id,
      valid_from, valid_until, expires_at, superseded_by,
      conflict_with_id, consolidation_batch_id, hit_count, last_used_at,
      created_at, updated_at
    )
    SELECT
      position,
      environment_id, owner_scope, memory_id, lineage_id, revision,
      scope_kind, space_id, conversation_id, bot_id,
      kind, origin, author_kind, author_id, author_thread_id,
      status,
      CASE
        WHEN origin = 'userStated' AND author_kind = 'user' THEN 'stated'
        WHEN confirmed = 1 THEN 'claimed'
        ELSE 'inferred'
      END,
      sensitivity, confirmed, pinned,
      summary, body, tags_json, rule_key, rule_value, context_use, inference_category,
      source_kind, source_id, source_revision, source_block_id, supporting_source_json, evidence_quote,
      reference_kind, reference_id, reference_revision, reference_block_id,
      valid_from, valid_until, expires_at, superseded_by,
      conflict_with_id, consolidation_batch_id, hit_count, last_used_at,
      created_at, updated_at
    FROM silan_memory_entries_pre141
    ORDER BY position DESC
  `;

  // Recreate the two FK children verbatim (134 / 125 schemas) so their
  // foreign keys bind to the rebuilt parent, then repopulate them.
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

  if (preTransitions !== undefined) {
    yield* sql`
      INSERT INTO silan_memory_transitions (
        environment_id, owner_scope, memory_id, lineage_id,
        from_memory_id, from_summary, user_said, changed_at
      )
      SELECT
        environment_id, owner_scope, memory_id, lineage_id,
        from_memory_id, from_summary, user_said, changed_at
      FROM silan_memory_transitions_pre141
    `;
  }
  if (preEmbeddings !== undefined) {
    yield* sql`
      INSERT INTO silan_memory_embeddings (
        environment_id, owner_scope, memory_id, model_id,
        dimensions, embedding, content_hash, updated_at
      )
      SELECT
        environment_id, owner_scope, memory_id, model_id,
        dimensions, embedding, content_hash, updated_at
      FROM silan_memory_embeddings_pre141
    `;
  }

  if (preTransitions !== undefined) {
    yield* sql`DROP TABLE silan_memory_transitions_pre141`;
  }
  if (preEmbeddings !== undefined) {
    yield* sql`DROP TABLE silan_memory_embeddings_pre141`;
  }
  yield* sql`DROP TABLE silan_memory_entries_pre141`;

  yield* sql`
    CREATE INDEX silan_memory_transitions_lineage_idx
      ON silan_memory_transitions (environment_id, owner_scope, lineage_id, changed_at DESC)
  `;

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

  // Provenance edges: child depends on parent. Parents may live in any scope —
  // edges never outlive their endpoint rows (cleaned in deleteLineageRows).
  yield* sql`
    CREATE TABLE silan_memory_edges (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      child_id TEXT NOT NULL,
      parent_id TEXT NOT NULL,
      relation TEXT NOT NULL DEFAULT 'derivedFrom'
        CHECK (relation IN ('derivedFrom', 'supports', 'consolidatedFrom')),
      created_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, child_id, parent_id),
      CHECK (child_id <> parent_id),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX silan_memory_edges_parent_idx
      ON silan_memory_edges (environment_id, owner_scope, parent_id)
  `;

  // Anti-laundering guardrails: stated is legal iff (userStated origin AND a
  // user author); claimed requires confirmed; and no UPDATE may rewrite an
  // existing stated/claimed row into inferred.
  yield* sql`
    CREATE TRIGGER silan_memory_tier_insert_guard BEFORE INSERT ON silan_memory_entries
    BEGIN
      SELECT RAISE(ABORT, 'silan_memory_tier_stated_forbidden')
        WHERE NEW.tier = 'stated'
          AND NOT (NEW.origin = 'userStated' AND NEW.author_kind = 'user');
      SELECT RAISE(ABORT, 'silan_memory_tier_stated_required')
        WHERE NEW.tier <> 'stated'
          AND NEW.origin = 'userStated' AND NEW.author_kind = 'user';
      SELECT RAISE(ABORT, 'silan_memory_tier_claimed_requires_confirmed')
        WHERE NEW.tier = 'claimed' AND NEW.confirmed <> 1;
    END
  `;
  yield* sql`
    CREATE TRIGGER silan_memory_tier_update_guard BEFORE UPDATE ON silan_memory_entries
    BEGIN
      SELECT RAISE(ABORT, 'silan_memory_tier_stated_forbidden')
        WHERE NEW.tier = 'stated'
          AND NOT (NEW.origin = 'userStated' AND NEW.author_kind = 'user');
      SELECT RAISE(ABORT, 'silan_memory_tier_stated_required')
        WHERE NEW.tier <> 'stated'
          AND NEW.origin = 'userStated' AND NEW.author_kind = 'user';
      SELECT RAISE(ABORT, 'silan_memory_tier_claimed_requires_confirmed')
        WHERE NEW.tier = 'claimed' AND NEW.confirmed <> 1;
      SELECT RAISE(ABORT, 'silan_memory_tier_downgrade_forbidden')
        WHERE NEW.tier = 'inferred' AND OLD.tier IN ('stated', 'claimed');
    END
  `;

  // Backfill edges from explicit lineage: every superseded row hands its truth
  // to superseded_by; consolidation rows keep consolidatedFrom provenance.
  yield* sql`
    INSERT OR IGNORE INTO silan_memory_edges (
      environment_id, owner_scope, child_id, parent_id, relation, created_at
    )
    SELECT
      p.environment_id, p.owner_scope, c.memory_id, p.memory_id,
      CASE
        WHEN p.consolidation_batch_id IS NOT NULL
          AND p.consolidation_batch_id = c.consolidation_batch_id
          THEN 'consolidatedFrom'
        ELSE 'derivedFrom'
      END,
      p.updated_at
    FROM silan_memory_entries p
    JOIN silan_memory_entries c
      ON c.environment_id = p.environment_id
     AND c.owner_scope = p.owner_scope
     AND c.memory_id = p.superseded_by
    WHERE p.superseded_by IS NOT NULL
  `;
  // Backfill edges from recorded transitions: a row's latest
  // from_memory_id records which predecessor revision spawned it.
  yield* sql`
    INSERT OR IGNORE INTO silan_memory_edges (
      environment_id, owner_scope, child_id, parent_id, relation, created_at
    )
    SELECT
      t.environment_id, t.owner_scope, t.memory_id, t.from_memory_id,
      'derivedFrom', t.changed_at
    FROM silan_memory_transitions t
    WHERE t.from_memory_id IS NOT NULL
      AND t.from_memory_id <> t.memory_id
  `;

  yield* sql`PRAGMA defer_foreign_keys = OFF`;
});
