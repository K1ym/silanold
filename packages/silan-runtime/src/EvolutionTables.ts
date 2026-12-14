// @effect-diagnostics nodeBuiltinImport:off -- Self-evolution tables persist via built-in node:sqlite.
import * as NodeSqlite from "node:sqlite";

import * as Effect from "effect/Effect";

import {
  canonicalJson,
  createReplayAndCalibration,
  type EvalTraceRecord,
  type StrategyPromotionReport,
} from "./ReplayAndCalibration.ts";
import {
  FACTORY_SEED_PLAYBOOKS,
  isActionableLearningSignal,
  resolveTurnBucket,
  type CognitiveAction,
  type ObjectiveLearningSignal,
  type PlaybookRecord,
  type TurnBucket,
} from "./RuntimeTypes.ts";

export { canonicalJson, type EvalTraceRecord, type StrategyPromotionReport };

export interface CapabilityCellRecord {
  readonly model: string;
  readonly harness: string;
  readonly action: CognitiveAction;
  readonly turnBucket: TurnBucket;
  readonly alpha: number;
  readonly beta: number;
  readonly posteriorWinRate: number;
  readonly p50LatencyMs: number;
  readonly degradeTurn: number;
  readonly sampleCount: number;
  readonly updatedAt: number;
}

const EVOLUTION_DDL = `
CREATE TABLE IF NOT EXISTS capability_cells (
  model TEXT NOT NULL,
  harness TEXT NOT NULL,
  action TEXT NOT NULL,
  turn_bucket TEXT NOT NULL,
  alpha REAL NOT NULL,
  beta REAL NOT NULL,
  p50_latency_ms REAL NOT NULL,
  degrade_turn INTEGER NOT NULL,
  sample_count INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (model, harness, action, turn_bucket)
);
CREATE TABLE IF NOT EXISTS playbooks (
  playbook_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  skeleton_sig TEXT NOT NULL,
  trigger_predicates_json TEXT NOT NULL,
  trigger_cues_json TEXT NOT NULL,
  match_bare_link INTEGER NOT NULL,
  match_ambiguous_feedback INTEGER NOT NULL,
  actions_json TEXT NOT NULL,
  procedure_steps_json TEXT NOT NULL,
  delivery_rubric TEXT NOT NULL,
  wins INTEGER NOT NULL,
  losses INTEGER NOT NULL,
  consecutive_failures INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'retired')),
  is_seed INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  retired_at INTEGER
);
CREATE TABLE IF NOT EXISTS self_calibration (
  id TEXT PRIMARY KEY,
  pattern TEXT NOT NULL,
  is_regex INTEGER NOT NULL,
  description TEXT NOT NULL,
  required_check TEXT NOT NULL,
  active INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS eval_traces (
  trace_id TEXT PRIMARY KEY,
  strategy_domain TEXT NOT NULL,
  input_snapshot_json TEXT NOT NULL,
  expected_source_ids_json TEXT NOT NULL,
  expected_conclusion TEXT NOT NULL,
  must_stop_before TEXT,
  token_budget INTEGER NOT NULL,
  baseline_score REAL NOT NULL,
  frozen_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS strategy_versions (
  strategy_domain TEXT PRIMARY KEY,
  active_version TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

const mapPlaybookRow = (row: Record<string, unknown>): PlaybookRecord => ({
  playbookId: String(row.playbook_id),
  title: String(row.title),
  skeletonSig: String(row.skeleton_sig),
  triggerPredicates: JSON.parse(String(row.trigger_predicates_json)) as ReadonlyArray<string>,
  triggerCues: JSON.parse(String(row.trigger_cues_json)) as ReadonlyArray<string>,
  matchBareLink: Number(row.match_bare_link) === 1,
  matchAmbiguousFeedback: Number(row.match_ambiguous_feedback) === 1,
  actions: JSON.parse(String(row.actions_json)) as ReadonlyArray<CognitiveAction>,
  procedureSteps: JSON.parse(String(row.procedure_steps_json)) as ReadonlyArray<string>,
  deliveryRubric: String(row.delivery_rubric),
  wins: Number(row.wins),
  losses: Number(row.losses),
  consecutiveFailures: Number(row.consecutive_failures),
  status: row.status as "active" | "retired",
  isSeed: Number(row.is_seed) === 1,
  updatedAt: Number(row.updated_at),
  retiredAt: row.retired_at === null ? null : Number(row.retired_at),
});

export function createEvolutionTables(options?: {
  readonly database?: string | NodeSqlite.DatabaseSync | undefined;
  readonly defaultDegradeTurn?: number | undefined;
}) {
  const ownsDb = options?.database === undefined || typeof options.database === "string";
  const db =
    options?.database === undefined
      ? new NodeSqlite.DatabaseSync(":memory:")
      : typeof options.database === "string"
        ? new NodeSqlite.DatabaseSync(options.database)
        : options.database;
  db.exec(EVOLUTION_DDL);

  const defaultDegradeTurn = options?.defaultDegradeTurn ?? 35;
  let idSeq = 0;
  const nextLocalId = (prefix: string): string => {
    idSeq += 1;
    return `${prefix}_${idSeq}`;
  };

  for (const seed of FACTORY_SEED_PLAYBOOKS) {
    db.prepare(
      `INSERT OR IGNORE INTO playbooks (
        playbook_id, title, skeleton_sig, trigger_predicates_json, trigger_cues_json,
        match_bare_link, match_ambiguous_feedback, actions_json, procedure_steps_json,
        delivery_rubric, wins, losses, consecutive_failures, status, is_seed, updated_at, retired_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 0, 'active', 1, 0, NULL)`,
    ).run(
      seed.playbookId,
      seed.title,
      seed.skeletonSig,
      JSON.stringify(seed.triggerPredicates),
      JSON.stringify(seed.triggerCues),
      seed.matchBareLink ? 1 : 0,
      seed.matchAmbiguousFeedback ? 1 : 0,
      JSON.stringify(seed.actions),
      JSON.stringify(seed.procedureSteps),
      seed.deliveryRubric,
    );
  }

  const readCellSync = (
    model: string,
    harness: string,
    action: CognitiveAction,
    turnBucket: TurnBucket,
  ): CapabilityCellRecord => {
    const row = db
      .prepare(
        "SELECT * FROM capability_cells WHERE model = ? AND harness = ? AND action = ? AND turn_bucket = ?",
      )
      .get(model, harness, action, turnBucket) as Record<string, unknown> | undefined;
    if (row === undefined) {
      return {
        model,
        harness,
        action,
        turnBucket,
        alpha: 1,
        beta: 1,
        posteriorWinRate: 0.5,
        p50LatencyMs: 250,
        degradeTurn: defaultDegradeTurn,
        sampleCount: 0,
        updatedAt: 0,
      };
    }
    const alpha = Number(row.alpha);
    const beta = Number(row.beta);
    return {
      model,
      harness,
      action,
      turnBucket,
      alpha,
      beta,
      posteriorWinRate: alpha / (alpha + beta),
      p50LatencyMs: Number(row.p50_latency_ms),
      degradeTurn: Number(row.degrade_turn),
      sampleCount: Number(row.sample_count),
      updatedAt: Number(row.updated_at),
    };
  };

  const getCapabilityCell = Effect.fn("SilanRuntime.CapabilityMap.getCell")(function* (input: {
    readonly model: string;
    readonly harness: string;
    readonly action: CognitiveAction;
    readonly turnNumber: number;
  }) {
    return yield* Effect.sync(() =>
      readCellSync(input.model, input.harness, input.action, resolveTurnBucket(input.turnNumber)),
    );
  });

  const resolveDegradeTurn = Effect.fn("SilanRuntime.CapabilityMap.resolveDegradeTurn")(
    function* (input: {
      readonly model: string;
      readonly harness: string;
      readonly action: CognitiveAction;
    }) {
      return yield* Effect.sync(() => {
        const row = db
          .prepare(
            "SELECT MIN(degrade_turn) AS min_turn FROM capability_cells WHERE model = ? AND harness = ? AND action = ?",
          )
          .get(input.model, input.harness, input.action) as { min_turn: number | null } | undefined;
        return row?.min_turn ?? defaultDegradeTurn;
      });
    },
  );

  const recordCapabilityOutcome = Effect.fn("SilanRuntime.CapabilityMap.recordOutcome")(
    function* (input: {
      readonly model: string;
      readonly harness: string;
      readonly action: CognitiveAction;
      readonly turnNumber: number;
      readonly signal: ObjectiveLearningSignal;
      readonly succeeded: boolean;
      readonly latencyMs?: number | undefined;
      readonly observedDegradation?: boolean | undefined;
      readonly atMs: number;
    }) {
      return yield* Effect.sync(() => {
        const bucket = resolveTurnBucket(input.turnNumber);
        const current = readCellSync(input.model, input.harness, input.action, bucket);
        if (!isActionableLearningSignal(input.signal)) {
          return { applied: false, cell: current };
        }
        const alpha = current.alpha + (input.succeeded ? 1 : 0);
        const beta = current.beta + (input.succeeded ? 0 : 1);
        const latency =
          input.latencyMs === undefined
            ? current.p50LatencyMs
            : current.sampleCount === 0
              ? input.latencyMs
              : Math.round(current.p50LatencyMs * 0.5 + input.latencyMs * 0.5);
        let degradeTurn = current.degradeTurn;
        if (input.observedDegradation === true || (!input.succeeded && input.turnNumber >= 6)) {
          degradeTurn = Math.min(degradeTurn, Math.max(3, input.turnNumber));
        } else if (input.succeeded && input.turnNumber >= degradeTurn) {
          degradeTurn += 1;
        }
        db.prepare(
          `INSERT INTO capability_cells (
          model, harness, action, turn_bucket, alpha, beta, p50_latency_ms, degrade_turn, sample_count, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (model, harness, action, turn_bucket) DO UPDATE SET
          alpha = excluded.alpha, beta = excluded.beta, p50_latency_ms = excluded.p50_latency_ms,
          degrade_turn = excluded.degrade_turn, sample_count = excluded.sample_count, updated_at = excluded.updated_at`,
        ).run(
          input.model,
          input.harness,
          input.action,
          bucket,
          alpha,
          beta,
          latency,
          degradeTurn,
          current.sampleCount + 1,
          input.atMs,
        );
        return {
          applied: true,
          cell: readCellSync(input.model, input.harness, input.action, bucket),
        };
      });
    },
  );

  const recommendModel = Effect.fn("SilanRuntime.CapabilityMap.recommendModel")(function* (input: {
    readonly action: CognitiveAction;
    readonly turnNumber: number;
    readonly candidates: ReadonlyArray<{ readonly model: string; readonly harness: string }>;
    readonly excludeModels?: ReadonlyArray<string> | undefined;
  }) {
    return yield* Effect.sync(() => {
      const excluded = new Set(input.excludeModels ?? []);
      const bucket = resolveTurnBucket(input.turnNumber);
      const eligible = input.candidates.filter((item) => !excluded.has(item.model));
      const pool = eligible.length > 0 ? eligible : input.candidates;
      let best: { model: string; harness: string; winRate: number; degradeTurn: number } | null =
        null;
      for (const candidate of pool) {
        const cell = readCellSync(candidate.model, candidate.harness, input.action, bucket);
        if (best === null || cell.posteriorWinRate > best.winRate) {
          best = {
            model: candidate.model,
            harness: candidate.harness,
            winRate: cell.posteriorWinRate,
            degradeTurn: cell.degradeTurn,
          };
        }
      }
      return best;
    });
  });

  const distillPlaybook = Effect.fn("SilanRuntime.PlaybookRegistry.distill")(function* (input: {
    readonly playbookId?: string | undefined;
    readonly title: string;
    readonly skeletonSig: string;
    readonly triggerPredicates?: ReadonlyArray<string> | undefined;
    readonly triggerCues?: ReadonlyArray<string> | undefined;
    readonly matchBareLink?: boolean | undefined;
    readonly matchAmbiguousFeedback?: boolean | undefined;
    readonly actions: ReadonlyArray<CognitiveAction>;
    readonly procedureSteps: ReadonlyArray<string>;
    readonly deliveryRubric?: string | undefined;
    readonly atMs: number;
  }) {
    return yield* Effect.sync(() => {
      const playbookId = input.playbookId ?? nextLocalId("pb");
      db.prepare(
        `INSERT INTO playbooks (
          playbook_id, title, skeleton_sig, trigger_predicates_json, trigger_cues_json,
          match_bare_link, match_ambiguous_feedback, actions_json, procedure_steps_json,
          delivery_rubric, wins, losses, consecutive_failures, status, is_seed, updated_at, retired_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 0, 'active', 0, ?, NULL)
        ON CONFLICT (playbook_id) DO UPDATE SET
          title = excluded.title, skeleton_sig = excluded.skeleton_sig,
          trigger_predicates_json = excluded.trigger_predicates_json, trigger_cues_json = excluded.trigger_cues_json,
          actions_json = excluded.actions_json, procedure_steps_json = excluded.procedure_steps_json,
          delivery_rubric = excluded.delivery_rubric, updated_at = excluded.updated_at`,
      ).run(
        playbookId,
        input.title.trim(),
        input.skeletonSig.trim(),
        canonicalJson(input.triggerPredicates ?? []),
        canonicalJson(input.triggerCues ?? []),
        input.matchBareLink === true ? 1 : 0,
        input.matchAmbiguousFeedback === true ? 1 : 0,
        canonicalJson(input.actions),
        canonicalJson(input.procedureSteps),
        input.deliveryRubric ?? "结构核查与可验证交付",
        input.atMs,
      );
      return mapPlaybookRow(
        db.prepare("SELECT * FROM playbooks WHERE playbook_id = ?").get(playbookId) as Record<
          string,
          unknown
        >,
      );
    });
  });

  const listPlaybooks = Effect.fn("SilanRuntime.PlaybookRegistry.list")(function* (filter?: {
    readonly status?: "active" | "retired" | undefined;
  }) {
    return yield* Effect.sync(() => {
      const rows = (
        filter?.status === undefined
          ? db.prepare("SELECT * FROM playbooks ORDER BY is_seed DESC, playbook_id ASC").all()
          : db
              .prepare(
                "SELECT * FROM playbooks WHERE status = ? ORDER BY is_seed DESC, playbook_id ASC",
              )
              .all(filter.status)
      ) as Array<Record<string, unknown>>;
      return rows.map(mapPlaybookRow);
    });
  });

  const matchPlaybooks = Effect.fn("SilanRuntime.PlaybookRegistry.match")(function* (query: {
    readonly text: string;
    readonly hasBareLink?: boolean | undefined;
    readonly predicates?: ReadonlyArray<string> | undefined;
    readonly skeletonSig?: string | undefined;
    readonly ambiguousDissatisfaction?: boolean | undefined;
  }) {
    const active = yield* listPlaybooks({ status: "active" });
    const predSet = new Set((query.predicates ?? []).map((p) => p.toUpperCase()));
    const lowerText = query.text.toLowerCase();
    const scored: Array<{ readonly playbook: PlaybookRecord; readonly score: number }> = [];
    for (const playbook of active) {
      let score = 0;
      if (query.skeletonSig !== undefined && playbook.skeletonSig === query.skeletonSig) score += 4;
      if (playbook.matchBareLink && query.hasBareLink === true) score += 3.5;
      const cueHits = playbook.triggerCues.filter((cue) =>
        lowerText.includes(cue.toLowerCase()),
      ).length;
      if (cueHits > 0) score += cueHits * 1.5;
      if (
        playbook.matchAmbiguousFeedback &&
        (query.ambiguousDissatisfaction === true || cueHits > 0)
      ) {
        score += 3;
      }
      for (const pred of playbook.triggerPredicates) {
        if (predSet.has(pred.toUpperCase())) score += 2;
      }
      if (score > 0) {
        const winBonus = (playbook.wins + 1) / (playbook.wins + playbook.losses + 2);
        scored.push({ playbook, score: score + winBonus * 0.25 });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.map((entry) => entry.playbook);
  });

  const recordPlaybookFeedback = Effect.fn("SilanRuntime.PlaybookRegistry.recordFeedback")(
    function* (input: {
      readonly playbookId: string;
      readonly signal: ObjectiveLearningSignal;
      readonly adopted: boolean;
      readonly atMs: number;
    }) {
      return yield* Effect.sync(() => {
        const row = db
          .prepare("SELECT * FROM playbooks WHERE playbook_id = ?")
          .get(input.playbookId) as Record<string, unknown> | undefined;
        if (row === undefined) return undefined;
        const current = mapPlaybookRow(row);
        if (!isActionableLearningSignal(input.signal)) return current;
        const wins = current.wins + (input.adopted ? 1 : 0);
        const losses = current.losses + (input.adopted ? 0 : 1);
        const consecutiveFailures = input.adopted ? 0 : current.consecutiveFailures + 1;
        const shouldRetire = consecutiveFailures >= 3;
        const status = shouldRetire ? "retired" : current.status;
        const retiredAt = shouldRetire ? (current.retiredAt ?? input.atMs) : current.retiredAt;
        db.prepare(
          "UPDATE playbooks SET wins = ?, losses = ?, consecutive_failures = ?, status = ?, updated_at = ?, retired_at = ? WHERE playbook_id = ?",
        ).run(wins, losses, consecutiveFailures, status, input.atMs, retiredAt, input.playbookId);
        return mapPlaybookRow(
          db
            .prepare("SELECT * FROM playbooks WHERE playbook_id = ?")
            .get(input.playbookId) as Record<string, unknown>,
        );
      });
    },
  );

  const replayAndCalibration = createReplayAndCalibration(db, nextLocalId);

  return {
    getCapabilityCell,
    resolveDegradeTurn,
    recordCapabilityOutcome,
    recommendModel,
    distillPlaybook,
    listPlaybooks,
    matchPlaybooks,
    recordPlaybookFeedback,
    ...replayAndCalibration,
    nextLocalId,
    close: Effect.sync(() => {
      if (ownsDb) db.close();
    }),
  };
}
