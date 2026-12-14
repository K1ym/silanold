import { normalizeRelPath, sha256Hex, type MindSqliteHandle } from "./database.ts";
import {
  SilanMindConflictError,
  SilanMindNotFoundError,
  SilanMindValidationError,
} from "./errors.ts";
import type {
  AccessTier,
  ActorKind,
  BeliefRecord,
  BeliefScope,
  BeliefStatus,
  BeliefTier,
  InvalidationImpact,
  ListPlainMemoriesOptions,
  OpLogEntry,
  PlainMemoryItem,
  RecordBeliefInput,
  RecordSourceInput,
  RequiredPremise,
  SourceAuthor,
  SourceKind,
  SourceRecord,
  UpdateBeliefInput,
} from "./schema.ts";

interface SourceRow {
  readonly source_id: string;
  readonly kind: SourceKind;
  readonly title: string;
  readonly content: string;
  readonly sha256: string;
  readonly author: SourceAuthor;
  readonly access_tier: AccessTier;
  readonly root_id: string | null;
  readonly rel_path: string | null;
  readonly uri: string | null;
  readonly matter_id: string | null;
  readonly created_at: number;
  readonly retracted_at: number | null;
}

interface BeliefRow {
  readonly belief_id: string;
  readonly topic_key: string;
  readonly text: string;
  readonly tier: BeliefTier;
  readonly scope: BeliefScope;
  readonly written_by_actor: ActorKind;
  readonly status: BeliefStatus;
  readonly matter_id: string | null;
  readonly created_at: number;
  readonly updated_at: number;
  readonly invalidated_at: number | null;
}

interface OpLogRow {
  readonly op_id: string;
  readonly hlc_clock: string;
  readonly device_id: string;
  readonly entity_kind: string;
  readonly entity_id: string;
  readonly payload_json: string;
  readonly created_at: number;
}

const mapSourceRow = (row: SourceRow): SourceRecord => ({
  sourceId: row.source_id,
  kind: row.kind,
  title: row.title,
  content: row.content,
  sha256: row.sha256,
  author: row.author,
  accessTier: row.access_tier,
  rootId: row.root_id,
  relPath: row.rel_path,
  uri: row.uri,
  matterId: row.matter_id,
  createdAt: row.created_at,
  retractedAt: row.retracted_at,
});

const hydrateBelief = (handle: MindSqliteHandle, row: BeliefRow): BeliefRecord => {
  const sourceRows = handle.queryAll<{ readonly source_id: string }>(
    "SELECT source_id FROM belief_sources WHERE belief_id = ? ORDER BY source_id ASC",
    row.belief_id,
  );
  const parentRows = handle.queryAll<{ readonly parent_id: string }>(
    "SELECT parent_id FROM belief_edges WHERE child_id = ? ORDER BY parent_id ASC",
    row.belief_id,
  );
  return {
    beliefId: row.belief_id,
    topicKey: row.topic_key,
    text: row.text,
    tier: row.tier,
    scope: row.scope,
    writtenByActor: row.written_by_actor,
    status: row.status,
    matterId: row.matter_id,
    sourceIds: sourceRows.map((item) => item.source_id),
    parentBeliefIds: parentRows.map((item) => item.parent_id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    invalidatedAt: row.invalidated_at,
  };
};

export const flagSynthesesForInvalidRefs = (
  handle: MindSqliteHandle,
  invalidIds: ReadonlySet<string>,
  atMs: number,
): ReadonlyArray<string> => {
  if (invalidIds.size === 0) return [];
  const rows = handle.queryAll<{
    readonly matter_id: string;
    readonly required_premises_json: string;
  }>("SELECT matter_id, required_premises_json FROM syntheses");

  const flaggedMatters: Array<string> = [];
  for (const row of rows) {
    const premises = JSON.parse(row.required_premises_json) as ReadonlyArray<RequiredPremise>;
    let hit = false;
    const nextPremises = premises.map((premise) => {
      const touchesInvalid =
        invalidIds.has(premise.premiseId) ||
        premise.sourceRefs.some((refId) => invalidIds.has(refId));
      if (!touchesInvalid) return premise;
      hit = true;
      return { ...premise, invalidated: true };
    });
    if (hit) {
      handle.execute(
        "UPDATE syntheses SET required_premises_json = ?, needs_review = 1, updated_at = ? WHERE matter_id = ?",
        JSON.stringify(nextPremises),
        atMs,
        row.matter_id,
      );
      flaggedMatters.push(row.matter_id);
      handle.appendOpLog(
        "synthesis_review_flag",
        row.matter_id,
        { matterId: row.matter_id, needsReview: true },
        atMs,
      );
    }
  }
  return flaggedMatters;
};

const assertAcyclicBeliefEdge = (
  handle: MindSqliteHandle,
  childId: string,
  parentId: string,
): void => {
  if (childId === parentId) {
    throw new SilanMindConflictError({
      operation: "addBeliefEdge",
      entityId: childId,
      conflictKind: "cyclic_belief_edge",
    });
  }
  const hit = handle.queryGet<{ readonly found?: number }>(
    `WITH RECURSIVE ancestors(id) AS (
       SELECT parent_id FROM belief_edges WHERE child_id = ?
       UNION
       SELECT e.parent_id FROM belief_edges e JOIN ancestors a ON e.child_id = a.id
     )
     SELECT 1 AS found FROM ancestors WHERE id = ? LIMIT 1`,
    parentId,
    childId,
  );
  if (hit?.found === 1) {
    throw new SilanMindConflictError({
      operation: "addBeliefEdge",
      entityId: childId,
      conflictKind: "cyclic_belief_edge",
    });
  }
};

export const getSource = (handle: MindSqliteHandle, sourceId: string): SourceRecord => {
  const row = handle.queryGet<SourceRow>("SELECT * FROM sources WHERE source_id = ?", sourceId);
  if (row === undefined) {
    throw new SilanMindNotFoundError({ entityKind: "source", entityId: sourceId });
  }
  return mapSourceRow(row);
};

export const recordSource = (handle: MindSqliteHandle, input: RecordSourceInput): SourceRecord => {
  if (input.content.length === 0 && input.kind !== "link") {
    throw new SilanMindValidationError({ operation: "recordSource", field: "content" });
  }
  return handle.inTransaction("recordSource", () => {
    const sourceId = input.sourceId ?? handle.nextId("src");
    const title = input.title ?? "";
    const sha256 = input.sha256 ?? sha256Hex(input.content);
    const accessTier = input.accessTier ?? "local_only";
    const rootId = input.fileRef?.rootId ?? null;
    const relPath = input.fileRef === undefined ? null : normalizeRelPath(input.fileRef.relPath);
    const uri = input.uri ?? null;
    const matterId = input.matterId ?? null;

    handle.execute(
      `INSERT INTO sources
        (source_id, kind, title, content, sha256, author, access_tier, root_id, rel_path, uri, matter_id, created_at, retracted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      sourceId,
      input.kind,
      title,
      input.content,
      sha256,
      input.author,
      accessTier,
      rootId,
      relPath,
      uri,
      matterId,
      input.atMs,
    );

    handle.upsertFts("source", sourceId, matterId, title, input.content);
    const saved = getSource(handle, sourceId);
    handle.appendOpLog("source", sourceId, saved, input.atMs);
    return saved;
  });
};

export const getBelief = (handle: MindSqliteHandle, beliefId: string): BeliefRecord => {
  const row = handle.queryGet<BeliefRow>("SELECT * FROM beliefs WHERE belief_id = ?", beliefId);
  if (row === undefined) {
    throw new SilanMindNotFoundError({ entityKind: "belief", entityId: beliefId });
  }
  return hydrateBelief(handle, row);
};

export const recordBelief = (handle: MindSqliteHandle, input: RecordBeliefInput): BeliefRecord => {
  const trimmed = input.text.trim();
  if (trimmed.length === 0) {
    throw new SilanMindValidationError({ operation: "recordBelief", field: "text" });
  }
  return handle.inTransaction("recordBelief", () => {
    const beliefId = input.beliefId ?? handle.nextId("blf");
    const topicKey = input.topicKey ?? beliefId;
    const scope = input.scope ?? "draft";
    const matterId = input.matterId ?? null;
    const sourceIds = [...new Set(input.sourceIds ?? [])];
    const parentIds = [...new Set(input.parentBeliefIds ?? [])];

    const upstreamInvalid =
      sourceIds.some((sourceId) => getSource(handle, sourceId).retractedAt !== null) ||
      parentIds.some((parentId) => getBelief(handle, parentId).status !== "active");

    const status: BeliefStatus = upstreamInvalid ? "invalidated" : "active";
    const invalidatedAt = upstreamInvalid ? input.atMs : null;

    handle.execute(
      `INSERT INTO beliefs
        (belief_id, topic_key, text, tier, scope, written_by_actor, status, matter_id, created_at, updated_at, invalidated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      beliefId,
      topicKey,
      trimmed,
      input.tier,
      scope,
      input.writtenByActor,
      status,
      matterId,
      input.atMs,
      input.atMs,
      invalidatedAt,
    );

    for (const sourceId of sourceIds) {
      handle.execute(
        "INSERT INTO belief_sources (belief_id, source_id) VALUES (?, ?)",
        beliefId,
        sourceId,
      );
    }

    for (const parentId of parentIds) {
      assertAcyclicBeliefEdge(handle, beliefId, parentId);
      handle.execute(
        "INSERT INTO belief_edges (child_id, parent_id) VALUES (?, ?)",
        beliefId,
        parentId,
      );
    }

    if (status === "active") {
      handle.upsertFts("belief", beliefId, matterId, topicKey, trimmed);
    }
    const saved = getBelief(handle, beliefId);
    handle.appendOpLog("belief", beliefId, saved, input.atMs);
    return saved;
  });
};

export const updateBelief = (handle: MindSqliteHandle, input: UpdateBeliefInput): BeliefRecord =>
  handle.inTransaction("updateBelief", () => {
    const existing = getBelief(handle, input.beliefId);
    const nextText = input.text === undefined ? existing.text : input.text.trim();
    if (nextText.length === 0) {
      throw new SilanMindValidationError({ operation: "updateBelief", field: "text" });
    }
    const nextTier = input.tier ?? existing.tier;
    const nextScope = input.scope ?? existing.scope;
    const nextStatus = input.status ?? existing.status;
    const invalidatedAt =
      nextStatus === "invalidated"
        ? (existing.invalidatedAt ?? input.atMs)
        : existing.invalidatedAt;

    handle.execute(
      `UPDATE beliefs
       SET text = ?, tier = ?, scope = ?, status = ?, written_by_actor = ?, updated_at = ?, invalidated_at = ?
       WHERE belief_id = ?`,
      nextText,
      nextTier,
      nextScope,
      nextStatus,
      input.writtenByActor,
      input.atMs,
      invalidatedAt,
      input.beliefId,
    );

    if (nextStatus === "active") {
      handle.upsertFts("belief", input.beliefId, existing.matterId, existing.topicKey, nextText);
    } else {
      handle.removeFts("belief", input.beliefId);
    }

    const updated = getBelief(handle, input.beliefId);
    handle.appendOpLog("belief_update", input.beliefId, updated, input.atMs);
    return updated;
  });

export const addBeliefEdge = (
  handle: MindSqliteHandle,
  childId: string,
  parentId: string,
  atMs: number,
): void => {
  handle.inTransaction("addBeliefEdge", () => {
    getBelief(handle, childId);
    const parent = getBelief(handle, parentId);
    assertAcyclicBeliefEdge(handle, childId, parentId);
    handle.execute(
      "INSERT OR IGNORE INTO belief_edges (child_id, parent_id) VALUES (?, ?)",
      childId,
      parentId,
    );
    handle.appendOpLog("belief_edge", `${childId}->${parentId}`, { childId, parentId }, atMs);
    if (parent.status !== "active") {
      invalidateBelief(handle, childId, atMs);
    }
  });
};

const cascadeInvalidateBeliefIds = (
  handle: MindSqliteHandle,
  seedBeliefIds: ReadonlyArray<string>,
  extraInvalidRefs: ReadonlyArray<string>,
  atMs: number,
): InvalidationImpact => {
  const affectedSet = new Set<string>();
  const cteSql = `WITH RECURSIVE cascade(belief_id) AS (
     SELECT ?
     UNION
     SELECT e.child_id FROM belief_edges e JOIN cascade c ON e.parent_id = c.belief_id
   )
   SELECT belief_id FROM cascade`;

  for (const seedId of seedBeliefIds) {
    const rows = handle.queryAll<{ readonly belief_id: string }>(cteSql, seedId);
    for (const row of rows) affectedSet.add(row.belief_id);
  }

  const invalidatedBeliefIds = [...affectedSet];
  for (const beliefId of invalidatedBeliefIds) {
    handle.execute(
      `UPDATE beliefs
       SET status = 'invalidated', invalidated_at = COALESCE(invalidated_at, ?), updated_at = ?
       WHERE belief_id = ? AND status != 'invalidated'`,
      atMs,
      atMs,
      beliefId,
    );
    handle.removeFts("belief", beliefId);
  }

  const allInvalidRefs = new Set<string>([...extraInvalidRefs, ...invalidatedBeliefIds]);
  const flaggedSynthesisMatterIds = flagSynthesesForInvalidRefs(handle, allInvalidRefs, atMs);
  return { invalidatedBeliefIds, flaggedSynthesisMatterIds };
};

export const retractSource = (
  handle: MindSqliteHandle,
  sourceId: string,
  atMs: number,
): InvalidationImpact =>
  handle.inTransaction("retractSource", () => {
    getSource(handle, sourceId);
    handle.execute(
      "UPDATE sources SET retracted_at = COALESCE(retracted_at, ?) WHERE source_id = ?",
      atMs,
      sourceId,
    );
    handle.removeFts("source", sourceId);

    const directRows = handle.queryAll<{ readonly belief_id: string }>(
      "SELECT belief_id FROM belief_sources WHERE source_id = ?",
      sourceId,
    );
    const impact = cascadeInvalidateBeliefIds(
      handle,
      directRows.map((row) => row.belief_id),
      [sourceId],
      atMs,
    );
    handle.appendOpLog("source_retract", sourceId, { sourceId, ...impact }, atMs);
    return impact;
  });

export const invalidateBelief = (
  handle: MindSqliteHandle,
  beliefId: string,
  atMs: number,
): InvalidationImpact =>
  handle.inTransaction("invalidateBelief", () => {
    getBelief(handle, beliefId);
    const impact = cascadeInvalidateBeliefIds(handle, [beliefId], [], atMs);
    handle.appendOpLog("belief_invalidate", beliefId, { beliefId, ...impact }, atMs);
    return impact;
  });

export const listPlainMemories = (
  handle: MindSqliteHandle,
  options?: ListPlainMemoriesOptions,
): ReadonlyArray<PlainMemoryItem> => {
  const limit = Math.max(1, Math.min(options?.limit ?? 200, 1000));
  const clauses: Array<string> = ["status = 'active'"];
  const params: Array<string | number> = [];

  if (options?.includeInferred === false) clauses.push("tier IN ('stated', 'claimed')");
  if (options?.matterId !== undefined) {
    clauses.push("matter_id = ?");
    params.push(options.matterId);
  }
  params.push(limit);

  const rows = handle.queryAll<{
    readonly belief_id: string;
    readonly text: string;
    readonly matter_id: string | null;
    readonly updated_at: number;
  }>(
    `SELECT belief_id, text, matter_id, updated_at
     FROM beliefs
     WHERE ${clauses.join(" AND ")}
     ORDER BY updated_at DESC, rowid DESC
     LIMIT ?`,
    ...params,
  );

  return rows.map((row) => ({
    id: row.belief_id,
    text: row.text,
    matterId: row.matter_id,
    updatedAt: row.updated_at,
  }));
};

export const listOpLog = (
  handle: MindSqliteHandle,
  options?: { readonly afterHlc?: string | undefined; readonly limit?: number | undefined },
): ReadonlyArray<OpLogEntry> => {
  const limit = Math.max(1, Math.min(options?.limit ?? 500, 5000));
  const rows =
    options?.afterHlc === undefined
      ? handle.queryAll<OpLogRow>("SELECT * FROM op_log ORDER BY hlc_clock ASC LIMIT ?", limit)
      : handle.queryAll<OpLogRow>(
          "SELECT * FROM op_log WHERE hlc_clock > ? ORDER BY hlc_clock ASC LIMIT ?",
          options.afterHlc,
          limit,
        );

  return rows.map((row) => ({
    opId: row.op_id,
    hlcClock: row.hlc_clock,
    deviceId: row.device_id,
    entityKind: row.entity_kind,
    entityId: row.entity_id,
    payloadJson: row.payload_json,
    createdAt: row.created_at,
  }));
};
