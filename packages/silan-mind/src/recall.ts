import { toFtsMatchQuery, type MindSqliteHandle } from "./database.ts";
import type { DirectRecallHit, TensionEdge, TensionRole } from "./schema.ts";

export const clamp01 = (value: number): number =>
  Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;

export const diceSimilarity = (left: ReadonlySet<string>, right: ReadonlySet<string>): number => {
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const item of left) {
    if (right.has(item)) shared += 1;
  }
  return (2 * shared) / (left.size + right.size);
};

export const jaccardSimilarity = (
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): number => {
  if (left.size === 0 && right.size === 0) return 1;
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const item of left) {
    if (right.has(item)) shared += 1;
  }
  return shared / (left.size + right.size - shared);
};

export const cosineSimilarity = (
  left: ReadonlyArray<number> | null | undefined,
  right: ReadonlyArray<number> | null | undefined,
): number | null => {
  if (left == null || right == null || left.length === 0 || left.length !== right.length) {
    return null;
  }
  let dot = 0;
  let normL = 0;
  let normR = 0;
  for (let idx = 0; idx < left.length; idx += 1) {
    const lv = left[idx] ?? 0;
    const rv = right[idx] ?? 0;
    dot += lv * rv;
    normL += lv * lv;
    normR += rv * rv;
  }
  if (normL === 0 || normR === 0) return 0;
  return clamp01(dot / (Math.sqrt(normL) * Math.sqrt(normR)));
};

export const charNgrams = (text: string): Set<string> => {
  const clean = text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
  const chars = [...clean];
  const grams = new Set<string>();
  if (chars.length === 1 && chars[0] !== undefined) grams.add(chars[0]);
  for (let idx = 0; idx < chars.length - 1; idx += 1) {
    grams.add(`${chars[idx]}${chars[idx + 1]}`);
    if (idx + 2 < chars.length) {
      grams.add(`${chars[idx]}${chars[idx + 1]}${chars[idx + 2]}`);
    }
  }
  return grams;
};

export const roleGraphFeatures = (
  roles: ReadonlyArray<TensionRole>,
  edges: ReadonlyArray<TensionEdge>,
): Set<string> => {
  const features = new Set<string>();
  const roleMap = new Map<string, string>();
  const outDeg = new Map<string, number>();
  const inDeg = new Map<string, number>();

  for (const role of roles) {
    const norm = role.role.trim().toLowerCase();
    roleMap.set(role.id, norm);
    features.add(`role:${norm}`);
  }
  for (const edge of edges) {
    const rel = edge.relation.trim().toLowerCase();
    const fromRole = roleMap.get(edge.from) ?? "*";
    const toRole = roleMap.get(edge.to) ?? "*";
    features.add(`rel:${rel}`);
    features.add(`tri:${fromRole}->${rel}->${toRole}`);
    outDeg.set(edge.from, (outDeg.get(edge.from) ?? 0) + 1);
    inDeg.set(edge.to, (inDeg.get(edge.to) ?? 0) + 1);
  }
  const nodeIds = new Set([...roleMap.keys(), ...outDeg.keys(), ...inDeg.keys()]);
  const degPairs = [...nodeIds].map((id) => `${outDeg.get(id) ?? 0}:${inDeg.get(id) ?? 0}`).sort();
  if (degPairs.length > 0) {
    features.add(`topo:${degPairs.join(",")}`);
  }
  return features;
};

const STRUCTURAL_STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "into",
  "that",
  "this",
  "when",
  "where",
  "over",
  "under",
  "than",
  "rate",
  "ratio",
  "sample",
  "signal",
  "metric",
  "system",
  "outcome",
  "factor",
  "结构",
  "比例",
  "样本",
  "结果",
  "条件",
  "导致",
  "因为",
  "所以",
  "其中",
  "变化",
  "整体",
]);

export const extractSurfaceNounTokens = (text: string, strippedReference?: string): Set<string> => {
  const tokens = new Set<string>();
  const abstractLower = strippedReference?.toLowerCase() ?? "";

  for (const match of text.toLowerCase().matchAll(/[a-z0-9]{3,}/gu)) {
    const word = match[0];
    if (!STRUCTURAL_STOPWORDS.has(word)) {
      tokens.add(word);
      if (abstractLower.length > 0 && !abstractLower.includes(word)) {
        tokens.add(`noun:${word}`);
      }
    }
  }

  for (const match of text.matchAll(/[\u3400-\u9fff]+/gu)) {
    const chars = [...match[0]];
    for (let idx = 0; idx < chars.length - 1; idx += 1) {
      const bigram = `${chars[idx]}${chars[idx + 1]}`;
      if (!STRUCTURAL_STOPWORDS.has(bigram)) {
        tokens.add(bigram);
        if (strippedReference !== undefined && !strippedReference.includes(bigram)) {
          tokens.add(`noun:${bigram}`);
        }
      }
    }
  }
  return tokens;
};

export const domainTokens = (domainSig: string | undefined): Set<string> => {
  if (domainSig === undefined) return new Set();
  const tokens = new Set<string>();
  for (const part of domainSig.toLowerCase().split(/[^a-z0-9\u3400-\u9fff]+/gu)) {
    if (part.length > 0) tokens.add(part);
  }
  return tokens;
};

export const recallByFtsAndCitations = (
  handle: MindSqliteHandle,
  queryText: string,
  seedRefs: ReadonlyArray<string>,
  limit: number,
): ReadonlyArray<DirectRecallHit> => {
  const hits: Array<DirectRecallHit> = [];
  const seenKey = new Set<string>();
  const pushHit = (hit: DirectRecallHit) => {
    const key = `${hit.entityKind}:${hit.entityId}`;
    if (!seenKey.has(key) && hits.length < limit) {
      seenKey.add(key);
      hits.push(hit);
    }
  };

  const ftsExpr = toFtsMatchQuery(queryText);
  const touchedSourceIds = new Set<string>(seedRefs);
  const touchedBeliefIds = new Set<string>();

  if (ftsExpr !== null) {
    const ftsRows = handle.queryAll<{
      readonly entity_kind: "source" | "belief" | "tension_card";
      readonly entity_id: string;
      readonly matter_id: string;
    }>(
      `SELECT entity_kind, entity_id, matter_id
       FROM mind_fts
       WHERE mind_fts MATCH ?
       ORDER BY bm25(mind_fts) ASC
       LIMIT ?`,
      ftsExpr,
      limit,
    );

    for (const row of ftsRows) {
      if (row.entity_kind === "source") {
        const src = handle.queryGet<{
          readonly content: string;
          readonly matter_id: string | null;
        }>(
          "SELECT content, matter_id FROM sources WHERE source_id = ? AND retracted_at IS NULL",
          row.entity_id,
        );
        if (src !== undefined) {
          touchedSourceIds.add(row.entity_id);
          pushHit({
            entityKind: "source",
            entityId: row.entity_id,
            matterId: src.matter_id,
            snippet: src.content.slice(0, 160),
            channel: "fts5",
          });
        }
      } else if (row.entity_kind === "belief") {
        const blf = handle.queryGet<{
          readonly text: string;
          readonly matter_id: string | null;
        }>(
          "SELECT text, matter_id FROM beliefs WHERE belief_id = ? AND status = 'active'",
          row.entity_id,
        );
        if (blf !== undefined) {
          touchedBeliefIds.add(row.entity_id);
          pushHit({
            entityKind: "belief",
            entityId: row.entity_id,
            matterId: blf.matter_id,
            snippet: blf.text.slice(0, 160),
            channel: "fts5",
          });
        }
      } else {
        const tc = handle.queryGet<{
          readonly claim: string;
          readonly matter_id: string;
          readonly source_refs_json: string;
        }>(
          "SELECT claim, matter_id, source_refs_json FROM tension_cards WHERE card_id = ?",
          row.entity_id,
        );
        if (tc !== undefined) {
          for (const ref of JSON.parse(tc.source_refs_json) as ReadonlyArray<string>) {
            touchedSourceIds.add(ref);
          }
          pushHit({
            entityKind: "tension_card",
            entityId: row.entity_id,
            matterId: tc.matter_id,
            snippet: tc.claim.slice(0, 160),
            channel: "fts5",
          });
        }
      }
    }
  }

  for (const sourceId of touchedSourceIds) {
    const src = handle.queryGet<{
      readonly content: string;
      readonly matter_id: string | null;
    }>(
      "SELECT content, matter_id FROM sources WHERE source_id = ? AND retracted_at IS NULL",
      sourceId,
    );
    if (src !== undefined) {
      pushHit({
        entityKind: "source",
        entityId: sourceId,
        matterId: src.matter_id,
        snippet: src.content.slice(0, 160),
        channel: "citation_edge",
      });
    }
    const citedBeliefs = handle.queryAll<{
      readonly belief_id: string;
      readonly text: string;
      readonly matter_id: string | null;
    }>(
      `SELECT b.belief_id, b.text, b.matter_id
       FROM belief_sources bs
       JOIN beliefs b ON b.belief_id = bs.belief_id
       WHERE bs.source_id = ? AND b.status = 'active'`,
      sourceId,
    );
    for (const blf of citedBeliefs) {
      touchedBeliefIds.add(blf.belief_id);
      pushHit({
        entityKind: "belief",
        entityId: blf.belief_id,
        matterId: blf.matter_id,
        snippet: blf.text.slice(0, 160),
        channel: "citation_edge",
      });
    }
  }

  for (const beliefId of touchedBeliefIds) {
    const neighbors = handle.queryAll<{
      readonly belief_id: string;
      readonly text: string;
      readonly matter_id: string | null;
    }>(
      `SELECT b.belief_id, b.text, b.matter_id
       FROM belief_edges e
       JOIN beliefs b ON (b.belief_id = e.child_id OR b.belief_id = e.parent_id)
       WHERE (e.child_id = ? OR e.parent_id = ?) AND b.belief_id != ? AND b.status = 'active'`,
      beliefId,
      beliefId,
      beliefId,
    );
    for (const neighbor of neighbors) {
      pushHit({
        entityKind: "belief",
        entityId: neighbor.belief_id,
        matterId: neighbor.matter_id,
        snippet: neighbor.text.slice(0, 160),
        channel: "citation_edge",
      });
    }
  }

  return hits;
};
