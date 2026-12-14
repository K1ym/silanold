import { normalizeRelPath, type MindSqliteHandle } from "./database.ts";
import type {
  AmbientEventKind,
  RecordAmbientEventInput,
  SituationDueItem,
  SituationFocusItem,
  SituationFrame,
  SituationParkedItem,
} from "./schema.ts";

const MAX_SITUATION_FRAME_BYTES = 1536;
const DAY_MS = 86_400_000;
const HALF_LIFE_MS = 2 * DAY_MS;

const INTENTIONAL_WEIGHTS: Readonly<Record<AmbientEventKind, number>> = {
  file_view: 0,
  canvas_open: 0,
  file_edit: 1.0,
  file_save: 1.25,
  canvas_accept_patch: 1.35,
  canvas_undo_patch: 0.95,
  link_drop: 1.1,
  anchor_due: 0,
  stated_override: 0,
};

interface AmbientRow {
  readonly event_id: string;
  readonly kind: AmbientEventKind;
  readonly matter_id: string | null;
  readonly root_id: string | null;
  readonly rel_path: string | null;
  readonly block_id: string | null;
  readonly dwell_ms: number;
  readonly detail_text: string;
  readonly embedding_json: string | null;
  readonly at_ms: number;
}

export const recordAmbientEvent = (
  handle: MindSqliteHandle,
  input: RecordAmbientEventInput,
): { readonly eventId: string } =>
  handle.inTransaction("recordAmbientEvent", () => {
    const eventId = input.eventId ?? handle.nextId("amb");
    const rootId = input.fileRef?.rootId ?? null;
    const relPath = input.fileRef === undefined ? null : normalizeRelPath(input.fileRef.relPath);
    const dwellMs = Math.max(0, Math.trunc(input.dwellMs ?? 0));
    const detailText = input.detailText ?? "";
    const embeddingJson = input.embedding === undefined ? null : JSON.stringify(input.embedding);

    handle.execute(
      `INSERT INTO ambient_events
        (event_id, kind, matter_id, root_id, rel_path, block_id, dwell_ms, detail_text, embedding_json, at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      eventId,
      input.kind,
      input.matterId ?? null,
      rootId,
      relPath,
      input.blockId ?? null,
      dwellMs,
      detailText,
      embeddingJson,
      input.atMs,
    );

    if (input.kind === "stated_override") {
      handle.appendOpLog(
        "stated_situation_override",
        eventId,
        { eventId, detailText: detailText.trim() },
        input.atMs,
      );
    }

    return { eventId };
  });

const computeCentroid = (vectors: ReadonlyArray<ReadonlyArray<number>>): Array<number> | null => {
  const first = vectors[0];
  if (first === undefined || first.length === 0) return null;
  const dim = first.length;
  const sum = new Array<number>(dim).fill(0);
  let count = 0;
  for (const vec of vectors) {
    if (vec.length !== dim) continue;
    count += 1;
    for (let idx = 0; idx < dim; idx += 1) {
      sum[idx] = (sum[idx] ?? 0) + (vec[idx] ?? 0);
    }
  }
  if (count === 0) return null;
  return sum.map((val) => val / count);
};

const centroidDrift = (
  recent: ReadonlyArray<ReadonlyArray<number>>,
  baseline: ReadonlyArray<ReadonlyArray<number>>,
): number => {
  const cRecent = computeCentroid(recent);
  const cBase = computeCentroid(baseline);
  if (cRecent === null || cBase === null || cRecent.length !== cBase.length) return 0;
  let dot = 0;
  let nR = 0;
  let nB = 0;
  for (let idx = 0; idx < cRecent.length; idx += 1) {
    const rv = cRecent[idx] ?? 0;
    const bv = cBase[idx] ?? 0;
    dot += rv * bv;
    nR += rv * rv;
    nB += bv * bv;
  }
  if (nR === 0 || nB === 0) return 0;
  const cos = Math.max(-1, Math.min(1, dot / (Math.sqrt(nR) * Math.sqrt(nB))));
  return Math.round(Math.max(0, Math.min(1, 1 - cos)) * 10_000) / 10_000;
};

const clipText = (text: string, maxChars: number): string => {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(1, maxChars - 1))}…`;
};

const stampExactByteLength = (draft: Omit<SituationFrame, "byteLength">): SituationFrame => {
  let current: SituationFrame = { ...draft, byteLength: 1000 };
  for (let pass = 0; pass < 3; pass += 1) {
    const exact = Buffer.byteLength(JSON.stringify(current), "utf8");
    current = { ...draft, byteLength: exact };
  }
  return current;
};

export const reduceSituationFrame = (
  handle: MindSqliteHandle,
  nowMs: number,
  options?: { readonly parkedThresholdDays?: number | undefined },
): SituationFrame => {
  const parkedIdleMs = Math.max(1, options?.parkedThresholdDays ?? 3) * DAY_MS;
  const windowStartMs = nowMs - 35 * DAY_MS;

  const events = handle.queryAll<AmbientRow>(
    `SELECT * FROM ambient_events
     WHERE at_ms <= ? AND at_ms >= ?
     ORDER BY at_ms DESC
     LIMIT 2000`,
    nowMs,
    windowStartMs,
  );

  const overrideRow = handle.queryGet<{ readonly detail_text: string }>(
    `SELECT detail_text FROM ambient_events
     WHERE kind = 'stated_override' AND at_ms <= ?
     ORDER BY at_ms DESC, rowid DESC
     LIMIT 1`,
    nowMs,
  );

  const statedOverrideRaw = overrideRow?.detail_text.trim() ?? "";
  const statedOverride = statedOverrideRaw.length > 0 ? statedOverrideRaw : null;

  const matterRows = handle.queryAll<{
    readonly matter_id: string;
    readonly title: string;
    readonly status: "active" | "parked";
    readonly due_at: number | null;
    readonly updated_at: number;
  }>(
    `SELECT matter_id, title, status, due_at, updated_at
     FROM matters
     WHERE status IN ('active', 'parked')`,
  );

  const gapCounts = new Map<string, number>();
  const synthRows = handle.queryAll<{
    readonly matter_id: string;
    readonly open_gaps_json: string;
    readonly needs_review: number;
  }>("SELECT matter_id, open_gaps_json, needs_review FROM syntheses");
  for (const row of synthRows) {
    const gaps = JSON.parse(row.open_gaps_json) as ReadonlyArray<string>;
    gapCounts.set(row.matter_id, gaps.length + (row.needs_review === 1 ? 1 : 0));
  }

  interface AccState {
    title: string;
    heat: number;
    lastRelPath: string | null;
    lastBlockId: string | null;
    lastIntentionalAt: number;
    explicitParked: boolean;
  }

  const accByMatter = new Map<string, AccState>();
  for (const matter of matterRows) {
    const ageMs = Math.max(0, nowMs - matter.updated_at);
    const baseHeat =
      matter.status === "active" && ageMs < parkedIdleMs
        ? 0.5 * Math.pow(0.5, ageMs / HALF_LIFE_MS)
        : 0;
    accByMatter.set(matter.matter_id, {
      title: matter.title,
      heat: baseHeat,
      lastRelPath: null,
      lastBlockId: null,
      lastIntentionalAt: matter.updated_at,
      explicitParked: matter.status === "parked",
    });
  }

  const recentVecs: Array<ReadonlyArray<number>> = [];
  const baseVecs: Array<ReadonlyArray<number>> = [];
  const anchorDueItems: Array<SituationDueItem> = [];

  for (const ev of events) {
    if (ev.kind === "anchor_due") {
      anchorDueItems.push({
        id: ev.event_id,
        title: clipText(ev.detail_text || ev.rel_path || ev.event_id, 48),
        dueAt: ev.at_ms,
        overdue: ev.at_ms <= nowMs,
      });
      continue;
    }

    const baseWeight = INTENTIONAL_WEIGHTS[ev.kind];
    // Passive browsing of old files carries zero weight and never promotes into user intent.
    if (baseWeight <= 0) continue;

    if (ev.embedding_json !== null) {
      const vec = JSON.parse(ev.embedding_json) as ReadonlyArray<number>;
      if (ev.at_ms >= nowMs - 7 * DAY_MS) {
        recentVecs.push(vec);
      } else {
        baseVecs.push(vec);
      }
    }

    const key = ev.matter_id ?? (ev.rel_path !== null ? `draft:${ev.rel_path}` : null);
    if (key === null) continue;

    const ageMs = Math.max(0, nowMs - ev.at_ms);
    const dwellBoost = 1 + Math.min(ev.dwell_ms, 600_000) / 1_200_000;
    const decayed = baseWeight * dwellBoost * Math.pow(0.5, ageMs / HALF_LIFE_MS);

    let acc = accByMatter.get(key);
    if (acc === undefined) {
      acc = {
        title: ev.detail_text.trim() || ev.rel_path || key,
        heat: 0,
        lastRelPath: null,
        lastBlockId: null,
        lastIntentionalAt: ev.at_ms,
        explicitParked: false,
      };
      accByMatter.set(key, acc);
    }
    if (!acc.explicitParked) acc.heat += decayed;
    if (ev.at_ms >= acc.lastIntentionalAt) {
      acc.lastIntentionalAt = ev.at_ms;
      if (ev.rel_path !== null) acc.lastRelPath = ev.rel_path;
      if (ev.block_id !== null) acc.lastBlockId = ev.block_id;
    } else {
      if (acc.lastRelPath === null && ev.rel_path !== null) acc.lastRelPath = ev.rel_path;
      if (acc.lastBlockId === null && ev.block_id !== null) acc.lastBlockId = ev.block_id;
    }
  }

  const focusCandidates: Array<SituationFocusItem> = [];
  const parkedCandidates: Array<SituationParkedItem> = [];

  for (const [matterId, acc] of accByMatter.entries()) {
    const idleMs = Math.max(0, nowMs - acc.lastIntentionalAt);
    const openGapCount = gapCounts.get(matterId) ?? 0;
    if (acc.explicitParked || idleMs >= parkedIdleMs) {
      if (acc.explicitParked || openGapCount > 0) {
        parkedCandidates.push({
          matterId,
          title: clipText(acc.title, 48),
          parkedDays: Math.floor(idleMs / DAY_MS),
          openGapCount,
        });
      }
    } else if (acc.heat > 0.02) {
      focusCandidates.push({
        matterId,
        title: clipText(acc.title, 48),
        heat: Math.round(acc.heat * 1000) / 1000,
        lastRelPath: acc.lastRelPath === null ? null : clipText(acc.lastRelPath, 56),
        lastBlockId: acc.lastBlockId,
        updatedAt: acc.lastIntentionalAt,
      });
    }
  }

  focusCandidates.sort((a, b) => b.heat - a.heat || b.updatedAt - a.updatedAt);
  parkedCandidates.sort((a, b) => b.openGapCount - a.openGapCount || b.parkedDays - a.parkedDays);

  const dueCandidates: Array<SituationDueItem> = [...anchorDueItems];
  for (const matter of matterRows) {
    if (matter.due_at !== null && matter.due_at <= nowMs + 7 * DAY_MS) {
      dueCandidates.push({
        id: matter.matter_id,
        title: clipText(matter.title, 48),
        dueAt: matter.due_at,
        overdue: matter.due_at <= nowMs,
      });
    }
  }
  dueCandidates.sort((a, b) => a.dueAt - b.dueAt);

  const driftScore = centroidDrift(recentVecs, baseVecs);

  let focus = focusCandidates.slice(0, 5);
  let parked = parkedCandidates.slice(0, 5);
  let due = dueCandidates.slice(0, 5);
  let override = statedOverride === null ? null : clipText(statedOverride, 180);

  const buildNarrative = (): ReadonlyArray<string> => {
    const lines: Array<string> = [];
    if (override !== null) {
      lines.push(`User directive: ${clipText(override, 72)}`);
    } else if (focus[0] !== undefined) {
      const loc = focus[0].lastRelPath === null ? "" : ` (${focus[0].lastRelPath})`;
      lines.push(`Active focus: ${focus[0].title}${loc}`);
    } else {
      lines.push("Active focus: idle");
    }
    if (due.length > 0) lines.push(`Upcoming commitments: ${due.length} due`);
    if (parked.length > 0 && lines.length < 3) {
      lines.push(`Parked matters with open tensions: ${parked.length}`);
    }
    return lines.slice(0, 3);
  };

  let frame = stampExactByteLength({
    generatedAt: nowMs,
    focus,
    parked,
    due,
    driftScore,
    statedOverride: override,
    narrative3Lines: buildNarrative(),
  });

  const shrinkOrder: Array<() => boolean> = [
    () => {
      if (due.length <= 2) return false;
      due = due.slice(0, due.length - 1);
      return true;
    },
    () => {
      if (parked.length <= 2) return false;
      parked = parked.slice(0, parked.length - 1);
      return true;
    },
    () => {
      if (override === null || override.length <= 80) return false;
      override = clipText(override, 80);
      return true;
    },
    () => {
      if (due.length === 0) return false;
      due = [];
      return true;
    },
    () => {
      if (parked.length === 0) return false;
      parked = [];
      return true;
    },
    () => {
      if (focus.length <= 1) return false;
      focus = focus.slice(0, focus.length - 1);
      return true;
    },
    () => {
      focus = focus.map((item) => ({
        ...item,
        title: clipText(item.title, 20),
        lastRelPath: item.lastRelPath === null ? null : clipText(item.lastRelPath, 24),
      }));
      return true;
    },
  ];

  for (const shrink of shrinkOrder) {
    while (frame.byteLength > MAX_SITUATION_FRAME_BYTES && shrink()) {
      frame = stampExactByteLength({
        generatedAt: nowMs,
        focus,
        parked,
        due,
        driftScore,
        statedOverride: override,
        narrative3Lines: buildNarrative(),
      });
    }
    if (frame.byteLength <= MAX_SITUATION_FRAME_BYTES) break;
  }

  return frame;
};
