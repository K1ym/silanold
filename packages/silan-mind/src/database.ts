// @effect-diagnostics nodeBuiltinImport:off -- Synchronous local SQLite and snapshot boundary.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { SilanMindPathError, mapSqliteFailure } from "./errors.ts";
import { SEED_PREDICATES, type OpLogEntry } from "./schema.ts";

export interface MindDatabaseConfig {
  readonly dbPath: string;
  readonly deviceId?: string | undefined;
  readonly roots?: Readonly<Record<string, string>> | undefined;
}

const SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS op_log (
  op_id TEXT PRIMARY KEY,
  hlc_clock TEXT NOT NULL,
  device_id TEXT NOT NULL,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_op_log_hlc ON op_log(hlc_clock);
CREATE INDEX IF NOT EXISTS idx_op_log_entity ON op_log(entity_kind, entity_id);

CREATE TABLE IF NOT EXISTS sources (
  source_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('utterance', 'file', 'link', 'data_extract', 'receipt')),
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  author TEXT NOT NULL CHECK (author IN ('user', 'external', 'ai')),
  access_tier TEXT NOT NULL CHECK (access_tier IN ('local_only', 'cloud_ok')),
  root_id TEXT,
  rel_path TEXT,
  uri TEXT,
  matter_id TEXT,
  created_at INTEGER NOT NULL,
  retracted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_sources_matter ON sources(matter_id);

CREATE TABLE IF NOT EXISTS beliefs (
  belief_id TEXT PRIMARY KEY,
  topic_key TEXT NOT NULL,
  text TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('stated', 'claimed', 'inferred')),
  scope TEXT NOT NULL CHECK (scope IN ('draft', 'matter', 'global')),
  written_by_actor TEXT NOT NULL CHECK (written_by_actor IN ('user', 'model')),
  status TEXT NOT NULL CHECK (status IN ('active', 'invalidated', 'retracted')),
  matter_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  invalidated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_beliefs_topic ON beliefs(topic_key, status);
CREATE INDEX IF NOT EXISTS idx_beliefs_status_updated ON beliefs(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS belief_sources (
  belief_id TEXT NOT NULL REFERENCES beliefs(belief_id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(source_id) ON DELETE CASCADE,
  PRIMARY KEY (belief_id, source_id)
);
CREATE INDEX IF NOT EXISTS idx_belief_sources_source ON belief_sources(source_id);

CREATE TABLE IF NOT EXISTS belief_edges (
  child_id TEXT NOT NULL REFERENCES beliefs(belief_id) ON DELETE CASCADE,
  parent_id TEXT NOT NULL REFERENCES beliefs(belief_id) ON DELETE CASCADE,
  PRIMARY KEY (child_id, parent_id),
  CHECK (child_id != parent_id)
);
CREATE INDEX IF NOT EXISTS idx_belief_edges_parent ON belief_edges(parent_id);

CREATE TRIGGER IF NOT EXISTS trg_beliefs_guard_insert
BEFORE INSERT ON beliefs
BEGIN
  SELECT CASE
    WHEN NEW.written_by_actor = 'model' AND NEW.tier IN ('stated', 'claimed')
      THEN RAISE(ABORT, 'MODEL_FORBIDDEN_TIER')
    WHEN NEW.tier = 'inferred' AND NEW.status = 'active' AND EXISTS (
      SELECT 1 FROM beliefs
      WHERE topic_key = NEW.topic_key
        AND status = 'active'
        AND tier IN ('stated', 'claimed')
    )
      THEN RAISE(ABORT, 'INFERRED_CANNOT_OVERRIDE_AUTHORITATIVE')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_beliefs_guard_update
BEFORE UPDATE ON beliefs
BEGIN
  SELECT CASE
    WHEN NEW.written_by_actor = 'model' AND NEW.tier IN ('stated', 'claimed')
      THEN RAISE(ABORT, 'MODEL_FORBIDDEN_TIER')
    WHEN OLD.tier IN ('stated', 'claimed') AND NEW.tier = 'inferred'
      THEN RAISE(ABORT, 'INFERRED_CANNOT_OVERRIDE_AUTHORITATIVE')
    WHEN OLD.tier IN ('stated', 'claimed') AND NEW.written_by_actor = 'model'
      THEN RAISE(ABORT, 'INFERRED_CANNOT_OVERRIDE_AUTHORITATIVE')
    WHEN NEW.tier = 'inferred' AND NEW.status = 'active' AND EXISTS (
      SELECT 1 FROM beliefs
      WHERE topic_key = NEW.topic_key
        AND belief_id != NEW.belief_id
        AND status = 'active'
        AND tier IN ('stated', 'claimed')
    )
      THEN RAISE(ABORT, 'INFERRED_CANNOT_OVERRIDE_AUTHORITATIVE')
  END;
END;

CREATE TABLE IF NOT EXISTS syntheses (
  matter_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  core_question TEXT NOT NULL,
  competing_views_json TEXT NOT NULL,
  required_premises_json TEXT NOT NULL,
  open_gaps_json TEXT NOT NULL,
  flip_history_json TEXT NOT NULL,
  needs_review INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS synthesis_versions (
  matter_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (matter_id, version)
);

CREATE TABLE IF NOT EXISTS predicates_registry (
  predicate TEXT PRIMARY KEY,
  is_seed INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('candidate', 'promoted')),
  distinct_matter_count INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  promoted_at INTEGER
);

CREATE TABLE IF NOT EXISTS predicate_matter_occurrences (
  predicate TEXT NOT NULL,
  matter_id TEXT NOT NULL,
  card_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (predicate, matter_id)
);

CREATE TABLE IF NOT EXISTS tension_cards (
  card_id TEXT PRIMARY KEY,
  matter_id TEXT NOT NULL,
  claim TEXT NOT NULL,
  source_refs_json TEXT NOT NULL,
  predicates_json TEXT NOT NULL,
  proposed_predicates_json TEXT NOT NULL,
  roles_json TEXT NOT NULL,
  edges_json TEXT NOT NULL,
  abstract_text TEXT NOT NULL,
  embedding_json TEXT,
  premises_json TEXT NOT NULL,
  open_questions_json TEXT NOT NULL,
  domain_sig TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tension_cards_matter ON tension_cards(matter_id);

CREATE TABLE IF NOT EXISTS matters (
  matter_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  goal TEXT NOT NULL,
  goal_version INTEGER NOT NULL,
  written_by_actor TEXT NOT NULL CHECK (written_by_actor IN ('user', 'model')),
  status TEXT NOT NULL CHECK (status IN ('active', 'parked', 'done', 'archived')),
  due_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TRIGGER IF NOT EXISTS trg_matters_guard_insert
BEFORE INSERT ON matters
WHEN NEW.written_by_actor != 'user'
BEGIN
  SELECT RAISE(ABORT, 'MATTER_GOAL_FORBIDDEN_ACTOR');
END;

CREATE TRIGGER IF NOT EXISTS trg_matters_guard_update
BEFORE UPDATE ON matters
WHEN NEW.written_by_actor != 'user'
BEGIN
  SELECT RAISE(ABORT, 'MATTER_GOAL_FORBIDDEN_ACTOR');
END;

CREATE TABLE IF NOT EXISTS plan_steps (
  step_id TEXT PRIMARY KEY,
  matter_id TEXT NOT NULL REFERENCES matters(matter_id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  title TEXT NOT NULL,
  assumption TEXT NOT NULL,
  check_condition TEXT NOT NULL,
  depends_on_json TEXT NOT NULL,
  root_id TEXT,
  artifact_rel_path TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'verified', 'refuted', 'frozen_by_refutation', 'replanned')),
  evidence_source_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plan_steps_matter ON plan_steps(matter_id, seq);

CREATE TABLE IF NOT EXISTS ambient_events (
  event_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN (
    'file_view',
    'file_edit',
    'file_save',
    'canvas_open',
    'canvas_accept_patch',
    'canvas_undo_patch',
    'link_drop',
    'anchor_due',
    'stated_override'
  )),
  matter_id TEXT,
  root_id TEXT,
  rel_path TEXT,
  block_id TEXT,
  dwell_ms INTEGER NOT NULL DEFAULT 0,
  detail_text TEXT NOT NULL DEFAULT '',
  embedding_json TEXT,
  at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ambient_events_at ON ambient_events(at_ms DESC);

CREATE TABLE IF NOT EXISTS canvas_docs (
  doc_id TEXT PRIMARY KEY,
  matter_id TEXT,
  title TEXT NOT NULL,
  doc_revision INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS canvas_blocks (
  doc_id TEXT NOT NULL REFERENCES canvas_docs(doc_id) ON DELETE CASCADE,
  block_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  content TEXT NOT NULL,
  block_revision INTEGER NOT NULL,
  last_actor TEXT NOT NULL CHECK (last_actor IN ('user', 'model')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (doc_id, block_id)
);

CREATE TABLE IF NOT EXISTS canvas_patches (
  patch_id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL,
  block_id TEXT NOT NULL,
  base_revision INTEGER NOT NULL,
  applied_doc_revision INTEGER,
  actor TEXT NOT NULL CHECK (actor IN ('user', 'model')),
  prev_content TEXT NOT NULL,
  next_content TEXT NOT NULL,
  source_refs_json TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('applied', 'rebased_applied', 'margin_proposal')),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS margin_proposals (
  proposal_id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL,
  block_id TEXT NOT NULL,
  base_revision INTEGER NOT NULL,
  current_block_revision INTEGER NOT NULL,
  current_content TEXT NOT NULL,
  proposed_content TEXT NOT NULL,
  source_refs_json TEXT NOT NULL,
  indicator_style TEXT NOT NULL DEFAULT '2px_amber_line',
  ignore_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'archived')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_margin_proposals_doc ON margin_proposals(doc_id, block_id, status);

CREATE TABLE IF NOT EXISTS file_snapshots (
  snapshot_id TEXT PRIMARY KEY,
  root_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  seq INTEGER NOT NULL,
  existed_before INTEGER NOT NULL,
  prev_bytes BLOB,
  prev_sha256 TEXT,
  written_bytes BLOB NOT NULL,
  written_sha256 TEXT NOT NULL,
  restored_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_file_snapshots_target ON file_snapshots(root_id, rel_path, seq DESC);

CREATE TABLE IF NOT EXISTS file_conflict_drafts (
  conflict_id TEXT PRIMARY KEY,
  root_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  conflict_rel_path TEXT NOT NULL,
  expected_sha256 TEXT,
  actual_disk_sha256 TEXT,
  proposed_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS mind_fts USING fts5(
  entity_kind UNINDEXED,
  entity_id UNINDEXED,
  matter_id UNINDEXED,
  title,
  body,
  tokenize = 'unicode61'
);
`;

const CJK_CHAR_RE = /[\u3400-\u9fff]/gu;
const CJK_RUN_RE = /[\u3400-\u9fff]+/gu;
const ASCII_WORD_RE = /[a-zA-Z0-9_]{2,}/gu;

// Space CJK ideographs so SQLite unicode61 FTS5 indexes multi-character Chinese phrases cleanly.
export const toFtsIndexedText = (text: string): string =>
  text
    .replace(CJK_CHAR_RE, (ch) => ` ${ch} `)
    .replace(/\s+/gu, " ")
    .trim();

export const toFtsMatchQuery = (rawQuery: string): string | null => {
  const clauses: Array<string> = [];
  const seen = new Set<string>();
  const addClause = (clause: string) => {
    if (!seen.has(clause) && clauses.length < 24) {
      seen.add(clause);
      clauses.push(clause);
    }
  };

  for (const match of rawQuery.matchAll(CJK_RUN_RE)) {
    const run = match[0];
    if (run.length === 1) {
      addClause(`"${run}"`);
    } else {
      const chars = [...run];
      for (let idx = 0; idx < chars.length - 1; idx += 1) {
        addClause(`"${chars[idx]} ${chars[idx + 1]}"`);
      }
    }
  }

  for (const match of rawQuery.matchAll(ASCII_WORD_RE)) {
    addClause(`"${match[0].toLowerCase()}"`);
  }

  return clauses.length > 0 ? clauses.join(" OR ") : null;
};

export const sha256Hex = (input: Uint8Array | string): string =>
  NodeCrypto.createHash("sha256").update(input).digest("hex");

export const normalizeRelPath = (relPath: string): string =>
  relPath.replaceAll("\\", "/").replace(/^\/+/u, "");

export class MindSqliteHandle {
  readonly db: NodeSqlite.DatabaseSync;
  readonly deviceId: string;
  private readonly roots = new Map<string, string>();
  private txDepth = 0;
  private idCounter = 0;
  private lastHlcMs = 0;
  private lastHlcCounter = 0;
  private closed = false;

  constructor(config: MindDatabaseConfig) {
    if (config.dbPath !== ":memory:" && config.dbPath !== "") {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.resolve(config.dbPath)), { recursive: true });
    }
    this.deviceId = config.deviceId ?? "local-host";
    if (config.roots !== undefined) {
      for (const [rootId, dir] of Object.entries(config.roots)) {
        this.roots.set(rootId, NodePath.resolve(dir));
      }
    }
    this.db = new NodeSqlite.DatabaseSync(config.dbPath, { allowExtension: false });
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec(SCHEMA_DDL);
    this.restoreHlcCursor();
    this.seedPredicates();
  }

  private restoreHlcCursor(): void {
    const row = this.queryGet<{ readonly maxHlc?: string | null }>(
      "SELECT MAX(hlc_clock) AS maxHlc FROM op_log",
    );
    if (typeof row?.maxHlc === "string") {
      const [msPart, countPart] = row.maxHlc.split(":");
      const parsedMs = Number(msPart);
      const parsedCount = Number(countPart);
      if (Number.isFinite(parsedMs)) this.lastHlcMs = parsedMs;
      if (Number.isFinite(parsedCount)) this.lastHlcCounter = parsedCount;
    }
  }

  queryAll<Row>(
    sql: string,
    ...params: ReadonlyArray<NodeSqlite.SQLInputValue>
  ): ReadonlyArray<Row> {
    return this.db.prepare(sql).all(...params) as unknown as ReadonlyArray<Row>;
  }

  queryGet<Row>(sql: string, ...params: ReadonlyArray<NodeSqlite.SQLInputValue>): Row | undefined {
    return this.db.prepare(sql).get(...params) as unknown as Row | undefined;
  }

  execute(sql: string, ...params: ReadonlyArray<NodeSqlite.SQLInputValue>): void {
    this.db.prepare(sql).run(...params);
  }

  private seedPredicates(): void {
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO predicates_registry
        (predicate, is_seed, status, distinct_matter_count, created_at, promoted_at)
       VALUES (?, 1, 'promoted', 3, 0, 0)`,
    );
    this.inTransaction("seedPredicates", () => {
      for (const predicate of SEED_PREDICATES) {
        stmt.run(predicate);
      }
    });
  }

  registerRoot(rootId: string, localDir: string): void {
    this.roots.set(rootId, NodePath.resolve(localDir));
  }

  resolveFilePath(
    rootId: string,
    relPath: string,
  ): { readonly absPath: string; readonly relPath: string } {
    const rootDir = this.roots.get(rootId);
    if (rootDir === undefined) {
      throw new SilanMindPathError({ rootId, relPath, reason: "unknown_root" });
    }
    const cleanRel = normalizeRelPath(relPath);
    const absPath = NodePath.resolve(rootDir, cleanRel);
    const relativeBack = NodePath.relative(rootDir, absPath);
    if (
      cleanRel.length === 0 ||
      relativeBack.startsWith("..") ||
      NodePath.isAbsolute(relativeBack)
    ) {
      throw new SilanMindPathError({ rootId, relPath, reason: "outside_root" });
    }
    return { absPath, relPath: relativeBack.replaceAll("\\", "/") };
  }

  nextId(prefix: string): string {
    this.idCounter += 1;
    return `${prefix}_${this.idCounter}_${NodeCrypto.randomBytes(4).toString("hex")}`;
  }

  nextHlc(atMs: number): string {
    if (atMs > this.lastHlcMs) {
      this.lastHlcMs = atMs;
      this.lastHlcCounter = 0;
    } else {
      this.lastHlcCounter += 1;
    }
    const msStr = String(Math.max(0, Math.trunc(this.lastHlcMs))).padStart(15, "0");
    const countStr = String(this.lastHlcCounter).padStart(6, "0");
    return `${msStr}:${countStr}:${this.deviceId}`;
  }

  inTransaction<A>(operation: string, fn: () => A): A {
    const depth = this.txDepth;
    const savepoint = `sp_${depth}`;
    this.db.exec(depth === 0 ? "BEGIN IMMEDIATE" : `SAVEPOINT ${savepoint}`);
    this.txDepth += 1;
    try {
      const value = fn();
      this.txDepth -= 1;
      this.db.exec(depth === 0 ? "COMMIT" : `RELEASE SAVEPOINT ${savepoint}`);
      return value;
    } catch (cause) {
      this.txDepth -= 1;
      try {
        this.db.exec(depth === 0 ? "ROLLBACK" : `ROLLBACK TO SAVEPOINT ${savepoint}`);
        if (depth > 0) this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      } catch {
        // Preserve original failure if SQLite already aborted the transaction.
      }
      throw mapSqliteFailure(operation, cause);
    }
  }

  appendOpLog(entityKind: string, entityId: string, payload: unknown, atMs: number): OpLogEntry {
    const opId = this.nextId("op");
    const hlcClock = this.nextHlc(atMs);
    const payloadJson = JSON.stringify(payload);
    this.db
      .prepare(
        `INSERT INTO op_log (op_id, hlc_clock, device_id, entity_kind, entity_id, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(opId, hlcClock, this.deviceId, entityKind, entityId, payloadJson, atMs);
    return {
      opId,
      hlcClock,
      deviceId: this.deviceId,
      entityKind,
      entityId,
      payloadJson,
      createdAt: atMs,
    };
  }

  upsertFts(
    entityKind: "source" | "belief" | "tension_card",
    entityId: string,
    matterId: string | null,
    title: string,
    body: string,
  ): void {
    this.removeFts(entityKind, entityId);
    this.db
      .prepare(
        "INSERT INTO mind_fts (entity_kind, entity_id, matter_id, title, body) VALUES (?, ?, ?, ?, ?)",
      )
      .run(entityKind, entityId, matterId ?? "", toFtsIndexedText(title), toFtsIndexedText(body));
  }

  removeFts(entityKind: "source" | "belief" | "tension_card", entityId: string): void {
    this.db
      .prepare("DELETE FROM mind_fts WHERE entity_kind = ? AND entity_id = ?")
      .run(entityKind, entityId);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
