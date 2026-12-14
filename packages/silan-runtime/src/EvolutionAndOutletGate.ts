// @effect-diagnostics nodeBuiltinImport:off -- CD-12 Mark-to-Current-World digests use built-in SHA-256 and node:sqlite types.
import * as NodeCrypto from "node:crypto";
import type * as NodeSqlite from "node:sqlite";

import { ControlledOutlet, type ControlledOutlet as ControlledOutletNs } from "@silan/drivers";
import { sha256Hex, type CanvasPatchResult, type SilanMind } from "@silan/mind";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import {
  canonicalJson,
  createEvolutionTables,
  type CapabilityCellRecord,
  type EvalTraceRecord,
  type StrategyPromotionReport,
} from "./EvolutionTables.ts";
import { SilanRuntimeError, type LiveWorldFacts } from "./RuntimeTypes.ts";

export type { CapabilityCellRecord, EvalTraceRecord, StrategyPromotionReport };

export interface WorldBaselineSnapshot {
  readonly worldDigest: string;
  readonly receiptOpIds: ReadonlyArray<string>;
  readonly retractedSourceIds: ReadonlyArray<string>;
  readonly activeBeliefDigest: string;
  readonly matterGoalVersion: number | null;
  readonly blockRevision: number | null;
  readonly blockContentSha256: string | null;
  readonly factsJson: string;
}

export interface StagedOutletActionRecord {
  readonly stagedId: string;
  readonly matterId: string | null;
  readonly channel: string;
  readonly target: string;
  readonly draftTitle: string;
  readonly calmDraft: string;
  readonly softDraft: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly authorizedSnapshot: ControlledOutletNs.OutletObjectiveSnapshot;
  readonly watchedSourceIds: ReadonlyArray<string>;
  readonly baseline: WorldBaselineSnapshot;
  readonly status: "staged" | "released" | "halted_stale";
  readonly createdAt: number;
}

export interface StagedCanvasPatchRecord {
  readonly stagedId: string;
  readonly matterId: string | null;
  readonly docId: string;
  readonly blockId: string;
  readonly baseRevision: number;
  readonly baseContentSha256: string;
  readonly nextContent: string;
  readonly sourceRefs: ReadonlyArray<string>;
  readonly baseline: WorldBaselineSnapshot;
  readonly status: "staged" | "released" | "halted_stale";
  readonly createdAt: number;
}

export type MarkToWorldOutletReleaseResult<Receipt = Readonly<Record<string, unknown>>> =
  | {
      readonly status: "halted_stale_world";
      readonly stagedId: string;
      readonly staleReasons: ReadonlyArray<string>;
      readonly stagedWorldDigest: string;
      readonly currentWorldDigest: string;
      readonly driftedFields: ReadonlyArray<keyof ControlledOutletNs.OutletObjectiveSnapshot>;
      readonly freshWorldSummary: string;
    }
  | {
      readonly status: "forwarded_to_outlet";
      readonly stagedId: string;
      readonly worldDigest: string;
      readonly outletOutcome: ControlledOutletNs.ControlledOutletOutcome<Receipt>;
    };

export type MarkToWorldCanvasReleaseResult =
  | {
      readonly status: "halted_stale_world";
      readonly stagedId: string;
      readonly staleReasons: ReadonlyArray<string>;
      readonly stagedRevision: number;
      readonly currentRevision: number;
      readonly currentContent: string;
      readonly stagedWorldDigest: string;
      readonly currentWorldDigest: string;
    }
  | {
      readonly status: "applied";
      readonly stagedId: string;
      readonly patchResult: CanvasPatchResult;
    };

function digestString(value: string): string {
  return NodeCrypto.createHash("sha256").update(value).digest("hex");
}

export interface CreateEvolutionAndOutletGateOptions {
  readonly database?: string | NodeSqlite.DatabaseSync | undefined;
  readonly mind: SilanMind["Service"];
  readonly outlet: ControlledOutletNs.ControlledOutlet["Service"];
  readonly getLiveWorld?: (() => LiveWorldFacts) | undefined;
  readonly defaultDegradeTurn?: number | undefined;
}

export function createEvolutionAndOutletGate(options: CreateEvolutionAndOutletGateOptions) {
  const tables = createEvolutionTables({
    database: options.database,
    defaultDegradeTurn: options.defaultDegradeTurn,
  });

  const stagedOutlets = new Map<string, StagedOutletActionRecord>();
  const stagedCanvases = new Map<string, StagedCanvasPatchRecord>();

  const captureWorldBaseline = Effect.fn("SilanRuntime.MarkToWorldGate.captureBaseline")(
    function* (scope: {
      readonly matterId?: string | null | undefined;
      readonly watchedSourceIds?: ReadonlyArray<string> | undefined;
      readonly docId?: string | undefined;
      readonly blockId?: string | undefined;
    }) {
      const memoriesResult = yield* options.mind
        .listPlainMemories({
          ...(scope.matterId ? { matterId: scope.matterId } : {}),
          includeInferred: false,
          limit: 100,
        })
        .pipe(Effect.result);
      const activeMemories = Result.isSuccess(memoriesResult) ? memoriesResult.success : [];
      const activeBeliefDigest = digestString(
        canonicalJson(activeMemories.map((item) => ({ id: item.id, text: item.text }))),
      );

      const opLogResult = yield* options.mind.listOpLog({ limit: 200 }).pipe(Effect.result);
      const opEntries = Result.isSuccess(opLogResult) ? opLogResult.success : [];
      const receiptOpIds: string[] = [];
      for (const entry of opEntries) {
        if (
          entry.entityKind === "source" &&
          (entry.payloadJson.includes('"kind":"receipt"') ||
            entry.payloadJson.includes('"kind":"data_extract"'))
        ) {
          if (
            !scope.matterId ||
            entry.payloadJson.includes(`"matterId":${canonicalJson(scope.matterId)}`) ||
            entry.payloadJson.includes('"matterId":null')
          ) {
            receiptOpIds.push(`${entry.opId}:${entry.entityId}`);
          }
        }
      }

      const retractedSourceIds: string[] = [];
      const sourceStates: Array<{ id: string; sha: string; retracted: boolean }> = [];
      for (const sourceId of scope.watchedSourceIds ?? []) {
        const srcRes = yield* options.mind.getSource(sourceId).pipe(Effect.result);
        if (Result.isSuccess(srcRes)) {
          const retracted = srcRes.success.retractedAt !== null;
          if (retracted) retractedSourceIds.push(sourceId);
          sourceStates.push({ id: sourceId, sha: srcRes.success.sha256, retracted });
        }
      }

      let matterGoalVersion: number | null = null;
      if (scope.matterId) {
        const matterRes = yield* options.mind.getMatter(scope.matterId).pipe(Effect.result);
        if (Result.isSuccess(matterRes)) {
          matterGoalVersion = matterRes.success.goalVersion;
        }
      }

      let blockRevision: number | null = null;
      let blockContentSha256: string | null = null;
      if (scope.docId !== undefined && scope.blockId !== undefined) {
        const docRes = yield* options.mind.getCanvasDoc(scope.docId).pipe(Effect.result);
        if (Result.isSuccess(docRes)) {
          const found = docRes.success.blocks.find((b) => b.blockId === scope.blockId);
          if (found !== undefined) {
            blockRevision = found.blockRevision;
            blockContentSha256 = sha256Hex(found.content);
          }
        }
      }

      const factsJson = canonicalJson(options.getLiveWorld?.()?.facts ?? {});
      const worldDigest = digestString(
        canonicalJson({
          receiptOpIds,
          sourceStates,
          activeBeliefDigest,
          matterGoalVersion,
          blockRevision,
          blockContentSha256,
          factsJson,
        }),
      );

      return {
        worldDigest,
        receiptOpIds,
        retractedSourceIds,
        activeBeliefDigest,
        matterGoalVersion,
        blockRevision,
        blockContentSha256,
        factsJson,
      } satisfies WorldBaselineSnapshot;
    },
  );

  const stageOutletAction = Effect.fn("SilanRuntime.MarkToWorldGate.stageOutlet")(
    function* (input: {
      readonly stagedId?: string | undefined;
      readonly matterId?: string | undefined;
      readonly channel: string;
      readonly target: string;
      readonly draftTitle?: string | undefined;
      readonly calmDraft: string;
      readonly softDraft?: string | undefined;
      readonly payload: Readonly<Record<string, unknown>>;
      readonly authorizedSnapshot: ControlledOutletNs.OutletObjectiveSnapshot;
      readonly watchedSourceIds?: ReadonlyArray<string> | undefined;
      readonly atMs: number;
    }) {
      const baseline = yield* captureWorldBaseline({
        matterId: input.matterId,
        watchedSourceIds: input.watchedSourceIds,
      });
      const stagedId = input.stagedId ?? tables.nextLocalId("stg_out");
      const record: StagedOutletActionRecord = {
        stagedId,
        matterId: input.matterId ?? null,
        channel: input.channel,
        target: input.target,
        draftTitle: input.draftTitle ?? `${input.channel}:${input.target}`,
        calmDraft: input.calmDraft,
        softDraft: input.softDraft ?? input.calmDraft,
        payload: input.payload,
        authorizedSnapshot: input.authorizedSnapshot,
        watchedSourceIds: [...(input.watchedSourceIds ?? [])],
        baseline,
        status: "staged",
        createdAt: input.atMs,
      };
      stagedOutlets.set(stagedId, record);
      return record;
    },
  );

  const releaseOutletAction = Effect.fn("SilanRuntime.MarkToWorldGate.releaseOutlet")(function* <
    Receipt = Readonly<Record<string, unknown>>,
  >(input: {
    readonly stagedId: string;
    readonly currentObjective?: ControlledOutletNs.OutletObjectiveSnapshot | undefined;
    readonly claimedPrinciples?: ReadonlyArray<ControlledOutletNs.ClaimedPrincipleRule> | undefined;
    readonly overridePrincipleWarning?: boolean | undefined;
    readonly send: () => Effect.Effect<Receipt, never>;
  }) {
    const staged = stagedOutlets.get(input.stagedId);
    if (staged === undefined) {
      return yield* new SilanRuntimeError({
        operation: "releaseOutletAction",
        reason: "notFound",
        detail: input.stagedId,
      });
    }

    const currentBaseline = yield* captureWorldBaseline({
      matterId: staged.matterId,
      watchedSourceIds: staged.watchedSourceIds,
    });
    const liveOverride = options.getLiveWorld?.()?.objectiveOverrides?.[input.stagedId];
    const effectiveObjective = input.currentObjective ?? liveOverride ?? staged.authorizedSnapshot;
    const driftedFields = ControlledOutlet.detectObjectiveDrift(
      staged.authorizedSnapshot,
      effectiveObjective,
    );

    const staleReasons: string[] = [];
    if (currentBaseline.receiptOpIds.join(",") !== staged.baseline.receiptOpIds.join(",")) {
      staleReasons.push("new_receipt_or_extract_arrived");
    }
    if (
      currentBaseline.retractedSourceIds.join(",") !== staged.baseline.retractedSourceIds.join(",")
    ) {
      staleReasons.push("watched_source_retracted");
    }
    if (currentBaseline.factsJson !== staged.baseline.factsJson) {
      staleReasons.push("live_world_facts_changed");
    }
    if (currentBaseline.matterGoalVersion !== staged.baseline.matterGoalVersion) {
      staleReasons.push("matter_goal_version_changed");
    }
    if (currentBaseline.activeBeliefDigest !== staged.baseline.activeBeliefDigest) {
      staleReasons.push("authoritative_ledger_updated");
    }
    if (driftedFields.length > 0) {
      staleReasons.push(`objective_drift:${driftedFields.join("+")}`);
    }

    if (currentBaseline.worldDigest !== staged.baseline.worldDigest || staleReasons.length > 0) {
      if (staleReasons.length === 0) staleReasons.push("world_digest_mismatch");
      stagedOutlets.set(staged.stagedId, { ...staged, status: "halted_stale" });
      return {
        status: "halted_stale_world",
        stagedId: staged.stagedId,
        staleReasons,
        stagedWorldDigest: staged.baseline.worldDigest,
        currentWorldDigest: currentBaseline.worldDigest,
        driftedFields,
        freshWorldSummary: `检测到挂起期间客观世界状态已变更（${staleReasons.join(", ")}），已拦停旧快照盲发，请先核最新账单与回执。`,
      } satisfies MarkToWorldOutletReleaseResult<Receipt>;
    }

    const outletRes = yield* options.outlet
      .execute({
        channel: staged.channel,
        target: staged.target,
        payload: staged.payload,
        authorizedSnapshot: staged.authorizedSnapshot,
        currentObjective: effectiveObjective,
        claimedPrinciples: input.claimedPrinciples,
        overridePrincipleWarning: input.overridePrincipleWarning,
        send: input.send,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SilanRuntimeError({
              operation: "releaseOutletAction",
              reason: "outletFailure",
              detail: cause.message,
              cause,
            }),
        ),
      );

    if (outletRes.status === "committed" || outletRes.status === "already_committed") {
      stagedOutlets.set(staged.stagedId, { ...staged, status: "released" });
    }

    return {
      status: "forwarded_to_outlet",
      stagedId: staged.stagedId,
      worldDigest: currentBaseline.worldDigest,
      outletOutcome: outletRes,
    } satisfies MarkToWorldOutletReleaseResult<Receipt>;
  });

  const stageCanvasPatch = Effect.fn("SilanRuntime.MarkToWorldGate.stageCanvas")(function* (input: {
    readonly stagedId?: string | undefined;
    readonly matterId?: string | undefined;
    readonly docId: string;
    readonly blockId: string;
    readonly nextContent: string;
    readonly sourceRefs?: ReadonlyArray<string> | undefined;
    readonly atMs: number;
  }) {
    const baseline = yield* captureWorldBaseline({
      matterId: input.matterId,
      watchedSourceIds: input.sourceRefs,
      docId: input.docId,
      blockId: input.blockId,
    });
    if (baseline.blockRevision === null || baseline.blockContentSha256 === null) {
      return yield* new SilanRuntimeError({
        operation: "stageCanvasPatch",
        reason: "notFound",
        detail: `${input.docId}:${input.blockId}`,
      });
    }
    const stagedId = input.stagedId ?? tables.nextLocalId("stg_cnv");
    const record: StagedCanvasPatchRecord = {
      stagedId,
      matterId: input.matterId ?? null,
      docId: input.docId,
      blockId: input.blockId,
      baseRevision: baseline.blockRevision,
      baseContentSha256: baseline.blockContentSha256,
      nextContent: input.nextContent,
      sourceRefs: [...(input.sourceRefs ?? [])],
      baseline,
      status: "staged",
      createdAt: input.atMs,
    };
    stagedCanvases.set(stagedId, record);
    return record;
  });

  const releaseCanvasPatch = Effect.fn("SilanRuntime.MarkToWorldGate.releaseCanvas")(
    function* (input: { readonly stagedId: string; readonly atMs: number }) {
      const staged = stagedCanvases.get(input.stagedId);
      if (staged === undefined) {
        return yield* new SilanRuntimeError({
          operation: "releaseCanvasPatch",
          reason: "notFound",
          detail: input.stagedId,
        });
      }
      const doc = yield* options.mind.getCanvasDoc(staged.docId).pipe(
        Effect.mapError(
          (cause) =>
            new SilanRuntimeError({
              operation: "releaseCanvasPatch",
              reason: "mindFailure",
              detail: cause.message,
              cause,
            }),
        ),
      );
      const block = doc.blocks.find((item) => item.blockId === staged.blockId);
      if (block === undefined) {
        return yield* new SilanRuntimeError({
          operation: "releaseCanvasPatch",
          reason: "notFound",
          detail: `${staged.docId}:${staged.blockId}`,
        });
      }
      const currentBaseline = yield* captureWorldBaseline({
        matterId: staged.matterId,
        watchedSourceIds: staged.sourceRefs,
        docId: staged.docId,
        blockId: staged.blockId,
      });

      const staleReasons: string[] = [];
      if (block.blockRevision !== staged.baseRevision) {
        staleReasons.push("target_block_revision_advanced");
      }
      if (sha256Hex(block.content) !== staged.baseContentSha256) {
        staleReasons.push("target_block_content_changed");
      }
      if (
        currentBaseline.retractedSourceIds.join(",") !==
        staged.baseline.retractedSourceIds.join(",")
      ) {
        staleReasons.push("patch_evidence_source_retracted");
      }

      if (staleReasons.length > 0) {
        stagedCanvases.set(staged.stagedId, { ...staged, status: "halted_stale" });
        return {
          status: "halted_stale_world",
          stagedId: staged.stagedId,
          staleReasons,
          stagedRevision: staged.baseRevision,
          currentRevision: block.blockRevision,
          currentContent: block.content,
          stagedWorldDigest: staged.baseline.worldDigest,
          currentWorldDigest: currentBaseline.worldDigest,
        } satisfies MarkToWorldCanvasReleaseResult;
      }

      const patchResult = yield* options.mind
        .applyCanvasPatch({
          docId: staged.docId,
          blockId: staged.blockId,
          baseRevision: staged.baseRevision,
          nextContent: staged.nextContent,
          actor: "user",
          sourceRefs: staged.sourceRefs,
          atMs: input.atMs,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new SilanRuntimeError({
                operation: "releaseCanvasPatch",
                reason: "mindFailure",
                detail: cause.message,
                cause,
              }),
          ),
        );

      stagedCanvases.set(staged.stagedId, { ...staged, status: "released" });
      return {
        status: "applied",
        stagedId: staged.stagedId,
        patchResult,
      } satisfies MarkToWorldCanvasReleaseResult;
    },
  );

  return {
    getCapabilityCell: tables.getCapabilityCell,
    resolveDegradeTurn: tables.resolveDegradeTurn,
    recordCapabilityOutcome: tables.recordCapabilityOutcome,
    recommendModel: tables.recommendModel,
    distillPlaybook: tables.distillPlaybook,
    listPlaybooks: tables.listPlaybooks,
    matchPlaybooks: tables.matchPlaybooks,
    recordPlaybookFeedback: tables.recordPlaybookFeedback,
    recordCalibrationRule: tables.recordCalibrationRule,
    listActiveCalibrations: tables.listActiveCalibrations,
    recordFrozenTrace: tables.recordFrozenTrace,
    getStrategyVersion: tables.getStrategyVersion,
    verifyAndPromoteStrategy: tables.verifyAndPromoteStrategy,
    captureWorldBaseline,
    stageOutletAction,
    releaseOutletAction,
    stageCanvasPatch,
    releaseCanvasPatch,
    inspectStagedOutlet: (stagedId: string) => stagedOutlets.get(stagedId),
    close: tables.close,
  };
}

export type EvolutionAndOutletGate = ReturnType<typeof createEvolutionAndOutletGate>;
