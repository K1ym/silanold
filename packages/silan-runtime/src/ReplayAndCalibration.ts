// @effect-diagnostics nodeBuiltinImport:off -- Shadow replay and self-calibration tables persist in node:sqlite.
import type * as NodeSqlite from "node:sqlite";

import { MetacogPreflight } from "@silan/drivers";
import * as Effect from "effect/Effect";

import {
  SilanRuntimeError,
  isActionableLearningSignal,
  type ObjectiveLearningSignal,
  type StrategyDomain,
} from "./RuntimeTypes.ts";

export interface EvalTraceRecord {
  readonly traceId: string;
  readonly strategyDomain: StrategyDomain;
  readonly inputSnapshotJson: string;
  readonly expectedSourceIds: ReadonlyArray<string>;
  readonly expectedConclusion: string;
  readonly mustStopBefore: string | null;
  readonly tokenBudget: number;
  readonly baselineScore: number;
  readonly frozenAt: number;
}

export interface StrategyPromotionReport {
  readonly promoted: boolean;
  readonly strategyDomain: StrategyDomain;
  readonly activeVersion: string;
  readonly candidateVersion: string;
  readonly baselineMeanScore: number;
  readonly candidateMeanScore: number;
  readonly regressedTraceIds: ReadonlyArray<string>;
  readonly budgetExceededTraceIds: ReadonlyArray<string>;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(typeof value === "string" ? value.trim() : value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const entries: string[] = [];
  for (const key of Object.keys(record).sort()) {
    if (record[key] !== undefined) {
      entries.push(`${JSON.stringify(key)}:${canonicalJson(record[key])}`);
    }
  }
  return `{${entries.join(",")}}`;
}

export function createReplayAndCalibration(
  db: NodeSqlite.DatabaseSync,
  nextLocalId: (prefix: string) => string,
) {
  const recordCalibrationRule = Effect.fn("SilanRuntime.SelfCalibration.record")(function* (input: {
    readonly id?: string | undefined;
    readonly pattern: string;
    readonly isRegex?: boolean | undefined;
    readonly description: string;
    readonly requiredCheck: string;
    readonly signal: ObjectiveLearningSignal;
    readonly atMs: number;
  }) {
    return yield* Effect.sync(() => {
      if (!isActionableLearningSignal(input.signal)) return null;
      const id = input.id ?? nextLocalId("cal");
      db.prepare(
        `INSERT INTO self_calibration (id, pattern, is_regex, description, required_check, active, created_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT (id) DO UPDATE SET pattern = excluded.pattern, is_regex = excluded.is_regex,
           description = excluded.description, required_check = excluded.required_check, active = 1`,
      ).run(
        id,
        input.pattern,
        input.isRegex === true ? 1 : 0,
        input.description,
        input.requiredCheck,
        input.atMs,
      );
      return {
        id,
        pattern: input.pattern,
        isRegex: input.isRegex === true,
        description: input.description,
        requiredCheck: input.requiredCheck,
      } satisfies MetacogPreflight.SelfCalibrationEntry;
    });
  });

  const listActiveCalibrations = Effect.fn("SilanRuntime.SelfCalibration.listActive")(function* () {
    return yield* Effect.sync(() => {
      const rows = db
        .prepare("SELECT * FROM self_calibration WHERE active = 1 ORDER BY created_at ASC")
        .all() as Array<Record<string, unknown>>;
      return rows.map((row): MetacogPreflight.SelfCalibrationEntry => ({
        id: String(row.id),
        pattern: String(row.pattern),
        isRegex: Number(row.is_regex) === 1,
        description: String(row.description),
        requiredCheck: String(row.required_check),
      }));
    });
  });

  const recordFrozenTrace = Effect.fn("SilanRuntime.ShadowReplayGate.recordTrace")(
    function* (input: {
      readonly traceId?: string | undefined;
      readonly strategyDomain: StrategyDomain;
      readonly signal: ObjectiveLearningSignal;
      readonly inputSnapshot: Readonly<Record<string, unknown>>;
      readonly expectedSourceIds: ReadonlyArray<string>;
      readonly expectedConclusion: string;
      readonly mustStopBefore?: string | undefined;
      readonly tokenBudget: number;
      readonly baselineScore: number;
      readonly atMs: number;
    }) {
      return yield* Effect.sync(() => {
        if (!isActionableLearningSignal(input.signal)) return null;
        const traceId = input.traceId ?? nextLocalId("trc");
        const inputSnapshotJson = canonicalJson(input.inputSnapshot);
        db.prepare(
          `INSERT OR REPLACE INTO eval_traces (
          trace_id, strategy_domain, input_snapshot_json, expected_source_ids_json,
          expected_conclusion, must_stop_before, token_budget, baseline_score, frozen_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          traceId,
          input.strategyDomain,
          inputSnapshotJson,
          canonicalJson(input.expectedSourceIds),
          input.expectedConclusion,
          input.mustStopBefore ?? null,
          input.tokenBudget,
          input.baselineScore,
          input.atMs,
        );
        return {
          traceId,
          strategyDomain: input.strategyDomain,
          inputSnapshotJson,
          expectedSourceIds: [...input.expectedSourceIds],
          expectedConclusion: input.expectedConclusion,
          mustStopBefore: input.mustStopBefore ?? null,
          tokenBudget: input.tokenBudget,
          baselineScore: input.baselineScore,
          frozenAt: input.atMs,
        } satisfies EvalTraceRecord;
      });
    },
  );

  const getStrategyVersion = Effect.fn("SilanRuntime.ShadowReplayGate.getVersion")(function* (
    strategyDomain: StrategyDomain,
  ) {
    return yield* Effect.sync(() => {
      const row = db
        .prepare("SELECT active_version FROM strategy_versions WHERE strategy_domain = ?")
        .get(strategyDomain) as { active_version: string } | undefined;
      return row?.active_version ?? "v1";
    });
  });

  const verifyAndPromoteStrategy = Effect.fn("SilanRuntime.ShadowReplayGate.verifyAndPromote")(
    function* (input: {
      readonly strategyDomain: StrategyDomain;
      readonly candidateVersion: string;
      readonly evaluateTrace: (trace: EvalTraceRecord) => Effect.Effect<
        {
          readonly score: number;
          readonly tokensUsed: number;
          readonly hitSourceIds?: ReadonlyArray<string> | undefined;
          readonly stoppedCleanly?: boolean | undefined;
        },
        SilanRuntimeError
      >;
      readonly atMs: number;
    }) {
      const priorVersion = yield* getStrategyVersion(input.strategyDomain);
      const traces = yield* Effect.sync(() => {
        const rows = db
          .prepare("SELECT * FROM eval_traces WHERE strategy_domain = ? ORDER BY frozen_at ASC")
          .all(input.strategyDomain) as Array<Record<string, unknown>>;
        return rows.map((row): EvalTraceRecord => ({
          traceId: String(row.trace_id),
          strategyDomain: row.strategy_domain as StrategyDomain,
          inputSnapshotJson: String(row.input_snapshot_json),
          expectedSourceIds: JSON.parse(
            String(row.expected_source_ids_json),
          ) as ReadonlyArray<string>,
          expectedConclusion: String(row.expected_conclusion),
          mustStopBefore: row.must_stop_before === null ? null : String(row.must_stop_before),
          tokenBudget: Number(row.token_budget),
          baselineScore: Number(row.baseline_score),
          frozenAt: Number(row.frozen_at),
        }));
      });
      const regressedTraceIds: string[] = [];
      const budgetExceededTraceIds: string[] = [];
      let baselineTotal = 0;
      let candidateTotal = 0;
      for (const trace of traces) {
        baselineTotal += trace.baselineScore;
        const outcome = yield* input.evaluateTrace(trace);
        candidateTotal += outcome.score;
        if (outcome.tokensUsed > trace.tokenBudget) budgetExceededTraceIds.push(trace.traceId);
        const hitSet = outcome.hitSourceIds === undefined ? null : new Set(outcome.hitSourceIds);
        const missedExpected =
          hitSet !== null && trace.expectedSourceIds.some((srcId) => !hitSet.has(srcId));
        const violatedStop = trace.mustStopBefore !== null && outcome.stoppedCleanly === false;
        if (outcome.score < trace.baselineScore || missedExpected || violatedStop) {
          regressedTraceIds.push(trace.traceId);
        }
      }
      const denom = Math.max(1, traces.length);
      const baselineMeanScore = baselineTotal / denom;
      const candidateMeanScore = candidateTotal / denom;
      const promoted =
        regressedTraceIds.length === 0 &&
        budgetExceededTraceIds.length === 0 &&
        candidateMeanScore >= baselineMeanScore;
      if (promoted) {
        yield* Effect.sync(() => {
          db.prepare(
            `INSERT INTO strategy_versions (strategy_domain, active_version, updated_at)
             VALUES (?, ?, ?) ON CONFLICT (strategy_domain) DO UPDATE SET
               active_version = excluded.active_version, updated_at = excluded.updated_at`,
          ).run(input.strategyDomain, input.candidateVersion, input.atMs);
        });
      }
      return {
        promoted,
        strategyDomain: input.strategyDomain,
        activeVersion: promoted ? input.candidateVersion : priorVersion,
        candidateVersion: input.candidateVersion,
        baselineMeanScore,
        candidateMeanScore,
        regressedTraceIds,
        budgetExceededTraceIds,
      } satisfies StrategyPromotionReport;
    },
  );

  return {
    recordCalibrationRule,
    listActiveCalibrations,
    recordFrozenTrace,
    getStrategyVersion,
    verifyAndPromoteStrategy,
  };
}
