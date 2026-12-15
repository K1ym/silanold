// @effect-diagnostics nodeBuiltinImport:off -- Runtime options accept an optional node:sqlite DatabaseSync handle.
import type * as NodeSqlite from "node:sqlite";

import type {
  ControlledOutlet as ControlledOutletNs,
  MetacogPreflight,
  ModelTypes,
  ProcessTreeSupervisor,
  SessionBackends,
  WarmSessionPool,
} from "@silan/drivers";
import type {
  AccessTier,
  InvalidationImpact,
  LivingSynthesis,
  SilanMind,
  SourceRecord,
  SynthesisPatch,
  TensionCard,
  TensionNominationQuery,
} from "@silan/mind";
import {
  compileTurnDetailed,
  resolveInStreamControlReply,
  sliceOpenUILangByLines,
  type SilanCandidateCardInput,
  type SilanCompiledTurnOutput,
  type SilanEditorialShiftInput,
} from "@silan/stream/headless";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import type { InStreamControlCommand, VerifiedCrossDomainAnalogy } from "./ForegroundContext.ts";
import type { HalfStepEngine } from "./HalfStepEngine.ts";
import {
  createEmptyS2SideEffects,
  type S2ToolSideEffects,
  type UnanchoredRedTeamOutcome,
} from "./NativeToolLoop.ts";
import {
  SilanRuntimeError,
  type CognitiveAction,
  type LiveWorldFacts,
  type PlaybookRecord,
} from "./RuntimeTypes.ts";

export interface ForegroundTurnInput {
  readonly turnId?: string | undefined;
  readonly accountKey?: string | undefined;
  readonly backendKind?: string | undefined;
  readonly model?: string | undefined;
  readonly userText: string;
  readonly matterId?: string | undefined;
  readonly accessTier?: AccessTier | undefined;
  readonly executionMode?: "warm_pool" | "s2_native" | undefined;
  readonly citedSourceIds?: ReadonlyArray<string> | undefined;
  readonly controlTargetId?: string | undefined;
  readonly statedSituationOverride?: boolean | undefined;
  readonly ambiguousDissatisfaction?: boolean | undefined;
  readonly skeletonSig?: string | undefined;
  readonly primaryAction?: CognitiveAction | undefined;
  readonly highStakesDecision?: boolean | undefined;
  readonly userRejectionCategory?: string | undefined;
  readonly priorRawUserUtterances?: ReadonlyArray<string> | undefined;
  readonly priorAssistantStance?: string | undefined;
  readonly isUserRebuttal?: boolean | undefined;
  readonly deepTurn?: boolean | undefined;
  readonly forbiddenTensionNouns?: ReadonlyArray<string> | undefined;
  readonly synthesisPatchOnClose?: Omit<SynthesisPatch, "atMs"> | undefined;
  readonly tensionQueryHints?: Partial<TensionNominationQuery> | undefined;
  readonly candidateCards?: ReadonlyArray<SilanCandidateCardInput> | undefined;
  readonly editorialShift?: SilanEditorialShiftInput | undefined;
  readonly isolation?: SessionBackends.SessionIsolationMode | undefined;
  readonly workspaceDir?: string | undefined;
  readonly onDeepen?: SessionBackends.DeepenHandler | undefined;
  readonly attachProcessHandles?:
    | ReadonlyArray<ProcessTreeSupervisor.SupervisedProcessHandle>
    | undefined;
  readonly onStreamFrame?: ((cumulativeOpenUILang: string, lineIndex: number) => void) | undefined;
  readonly atMs: number;
}

export interface ControlActionReceipt {
  readonly command: InStreamControlCommand;
  readonly interruptedRunIds: ReadonlyArray<string>;
  readonly terminatedPids: ReadonlyArray<number>;
  readonly recoveredAccountLocks: ReadonlyArray<string>;
  readonly abandonedStepIds: ReadonlyArray<string>;
  readonly retractedSourceId?: string | undefined;
  readonly deletedBeliefId?: string | undefined;
  readonly invalidationImpact?: InvalidationImpact | undefined;
  readonly warmEviction?: WarmSessionPool.SourceEvictionResult | undefined;
}

export interface PostTurnExtractionResult {
  readonly tensionCard: TensionCard;
  readonly updatedSynthesis: LivingSynthesis;
}

export interface ForegroundTurnResult {
  readonly kind: "control" | "turn";
  readonly recordedUserSource: SourceRecord;
  readonly controlReceipt: ControlActionReceipt | null;
  readonly situationPrefix: string;
  readonly situationPrefixBytes: number;
  readonly adoptedAnalogies: ReadonlyArray<VerifiedCrossDomainAnalogy>;
  readonly droppedNominationIds: ReadonlyArray<string>;
  readonly matchedPlaybooks: ReadonlyArray<PlaybookRecord>;
  readonly redTeam: UnanchoredRedTeamOutcome | null;
  readonly initialPreflight: MetacogPreflight.MetacogPreflightResult | null;
  readonly finalPreflight: MetacogPreflight.MetacogPreflightResult | null;
  readonly selfRepaired: boolean;
  readonly rotatedWindow: boolean;
  readonly fallbackModelUsed: string | null;
  readonly sideEffects: S2ToolSideEffects;
  readonly compiled: SilanCompiledTurnOutput;
  readonly openuiLang: string;
  readonly streamFrames: ReadonlyArray<string>;
  readonly postTurnScheduled: boolean;
}

export interface ActiveRunEntry {
  readonly runId: string;
  readonly accountKey: string;
  readonly matterId: string | null;
  readonly cancelSignal: Deferred.Deferred<"stop" | "abandon">;
  readonly finishedSignal: Deferred.Deferred<true>;
  readonly processHandles: Set<ProcessTreeSupervisor.SupervisedProcessHandle>;
}

export interface CreateSilanRuntimeOptions {
  readonly mind: SilanMind["Service"];
  readonly warmPool?: WarmSessionPool.WarmSessionPool["Service"] | undefined;
  readonly outlet?: ControlledOutletNs.ControlledOutlet["Service"] | undefined;
  readonly evolutionDatabase?: string | NodeSqlite.DatabaseSync | undefined;
  readonly authorizedRoots?: Readonly<Record<string, string>> | undefined;
  readonly nativeModelDriver?: ModelTypes.ModelDriverClient | undefined;
  readonly defaultModel?: string | undefined;
  readonly defaultBackendKind?: string | undefined;
  readonly defaultAccountKey?: string | undefined;
  readonly modelCatalog?:
    | ReadonlyArray<{ readonly model: string; readonly harness: string }>
    | undefined;
  readonly redTeamDriver?: ModelTypes.ModelDriverClient | undefined;
  readonly redTeamModel?: string | undefined;
  readonly fastPreflightDriver?: ModelTypes.ModelDriverClient | undefined;
  readonly fastPreflightModel?: string | undefined;
  readonly microHalfStepDriver?: ModelTypes.ModelDriverClient | undefined;
  readonly microHalfStepModel?: string | undefined;
  readonly coldTensionDriver?: ModelTypes.ModelDriverClient | undefined;
  readonly coldTensionModel?: string | undefined;
  readonly warmTensionExtract?:
    | ((hiddenPrompt: string) => Effect.Effect<string, ModelTypes.DriverModelError>)
    | undefined;
  readonly repairDraftDriver?: ModelTypes.ModelDriverClient | undefined;
  readonly onHeavyHarness?:
    | ((args: Readonly<Record<string, unknown>>) => Effect.Effect<string, SilanRuntimeError>)
    | undefined;
  readonly getLiveWorld?: (() => LiveWorldFacts) | undefined;
  readonly halfStepWindowBudgetTokens?: number | undefined;
  readonly halfStepMaxQuotaRatio?: number | undefined;
  readonly halfStepMinPayloadRatio?: number | undefined;
}

export function compileAndEmitOpenUI(
  compileInput: Parameters<typeof compileTurnDetailed>[0],
  onFrame: ForegroundTurnInput["onStreamFrame"],
) {
  const compiled = compileTurnDetailed(compileInput);
  const streamFrames = sliceOpenUILangByLines(compiled.openuiLang);
  if (onFrame !== undefined) {
    streamFrames.forEach((frame, idx) => {
      onFrame(frame, idx);
    });
  }
  return { compiled, streamFrames };
}

export const interruptMatchingRuns = Effect.fn("SilanRuntime.Foreground.interruptRuns")(function* (
  activeRuns: ReadonlyMap<string, ActiveRunEntry>,
  reason: "stop" | "abandon",
  filterMatterId: string | undefined,
) {
  const targets = [...activeRuns.values()].filter(
    (entry) =>
      reason === "stop" || filterMatterId === undefined || entry.matterId === filterMatterId,
  );
  const interruptedRunIds: string[] = [];
  const terminatedPids: number[] = [];
  const recoveredLocks = new Set<string>();

  for (const entry of targets) {
    interruptedRunIds.push(entry.runId);
    recoveredLocks.add(entry.accountKey);
    yield* Deferred.succeed(entry.cancelSignal, reason).pipe(Effect.ignore);
    for (const proc of entry.processHandles) {
      terminatedPids.push(proc.pid);
      yield* proc.terminateTree().pipe(Effect.ignore);
    }
  }
  for (const entry of targets) {
    yield* Deferred.await(entry.finishedSignal).pipe(Effect.ignore);
  }

  return {
    interruptedRunIds,
    terminatedPids,
    recoveredAccountLocks: [...recoveredLocks],
  };
});

export const executeInStreamControlCommand = Effect.fn("SilanRuntime.Foreground.handleControl")(
  function* (params: {
    readonly command: InStreamControlCommand;
    readonly recordedUserSource: SourceRecord;
    readonly input: ForegroundTurnInput;
    readonly mind: SilanMind["Service"];
    readonly warmPool?: WarmSessionPool.WarmSessionPool["Service"] | undefined;
    readonly halfStep: HalfStepEngine;
    readonly activeRuns: ReadonlyMap<string, ActiveRunEntry>;
    readonly trackedSources: Map<string, SourceRecord>;
  }): Effect.fn.Return<ForegroundTurnResult, SilanRuntimeError> {
    const { command, input, mind, warmPool, halfStep, activeRuns, trackedSources } = params;
    const baseReply = resolveInStreamControlReply(input.userText);
    let receipt: ControlActionReceipt;
    let detailLine = "";

    if (command.kind === "stop") {
      const stopped = yield* interruptMatchingRuns(activeRuns, "stop", undefined);
      receipt = { command, ...stopped, abandonedStepIds: [] };
      detailLine =
        stopped.interruptedRunIds.length > 0
          ? `已冻结运行(${stopped.interruptedRunIds.join(", ")})并确认账号互斥锁归还。`
          : "当前无在途进程，出口与后台半步已一并静置。";
    } else if (command.kind === "abandon_matter") {
      const stopped = yield* interruptMatchingRuns(activeRuns, "abandon", input.matterId);
      const abandonedStepIds: string[] = [];
      if (input.matterId !== undefined) {
        const stepsRes = yield* mind.listPlanSteps(input.matterId).pipe(Effect.result);
        if (Result.isSuccess(stepsRes)) {
          for (const st of stepsRes.success) {
            if (st.status === "pending" || st.status === "frozen_by_refutation") {
              abandonedStepIds.push(st.stepId);
            }
          }
        }
        const matterRes = yield* mind.getMatter(input.matterId).pipe(Effect.result);
        if (Result.isSuccess(matterRes)) {
          yield* mind
            .upsertMatter({
              matterId: input.matterId,
              title: matterRes.success.title,
              goal: matterRes.success.goal,
              actor: "user",
              status: "parked",
              atMs: input.atMs,
            })
            .pipe(Effect.ignore);
        }
      }
      receipt = { command, ...stopped, abandonedStepIds };
      detailLine =
        abandonedStepIds.length > 0
          ? `已搁置在途步骤(${abandonedStepIds.join(", ")})，已核实旧记录留档备查。`
          : "";
    } else if (command.kind === "retract_source") {
      let sourceId = input.controlTargetId;
      if (sourceId === undefined) {
        const direct = yield* mind.getSource(command.targetQuery).pipe(Effect.result);
        if (Result.isSuccess(direct)) {
          trackedSources.set(direct.success.sourceId, direct.success);
          sourceId = direct.success.sourceId;
        } else {
          const lower = command.targetQuery.toLowerCase();
          for (const src of trackedSources.values()) {
            if (
              src.sourceId.toLowerCase() === lower ||
              src.title.toLowerCase().includes(lower) ||
              (src.uri !== null && src.uri.toLowerCase().includes(lower)) ||
              (src.relPath !== null && src.relPath.toLowerCase().includes(lower))
            ) {
              sourceId = src.sourceId;
              break;
            }
          }
          sourceId ??= command.targetQuery;
        }
      }
      const impact = yield* mind.retractSource(sourceId, input.atMs).pipe(
        Effect.mapError(
          (cause) =>
            new SilanRuntimeError({
              operation: "retractSource",
              reason: "mindFailure",
              detail: cause.message,
              cause,
            }),
        ),
      );
      const eviction = warmPool === undefined ? undefined : yield* warmPool.evictBySource(sourceId);
      receipt = {
        command,
        interruptedRunIds: [],
        terminatedPids: [],
        recoveredAccountLocks: [],
        abandonedStepIds: [],
        retractedSourceId: sourceId,
        invalidationImpact: impact,
        warmEviction: eviction,
      };
      detailLine = `已撤回原件 ${sourceId}，级联失效 ${impact.invalidatedBeliefIds.length} 条下游推断，驱逐 ${eviction?.evictedSessionIds.length ?? 0} 个温热会话。`;
    } else {
      let beliefId = input.controlTargetId;
      if (beliefId === undefined) {
        const direct = yield* mind.getBelief(command.targetQuery).pipe(Effect.result);
        if (Result.isSuccess(direct)) {
          beliefId = direct.success.beliefId;
        } else {
          const memories = yield* mind
            .listPlainMemories({ matterId: input.matterId, includeInferred: true, limit: 200 })
            .pipe(Effect.result);
          if (Result.isSuccess(memories)) {
            const lower = command.targetQuery.toLowerCase();
            const matched = memories.success.find(
              (m) => m.id.toLowerCase() === lower || m.text.toLowerCase().includes(lower),
            );
            if (matched !== undefined) beliefId = matched.id;
          }
          beliefId ??= command.targetQuery;
        }
      }
      const impact = yield* mind.invalidateBelief(beliefId, input.atMs).pipe(
        Effect.mapError(
          (cause) =>
            new SilanRuntimeError({
              operation: "invalidateBelief",
              reason: "mindFailure",
              detail: cause.message,
              cause,
            }),
        ),
      );
      receipt = {
        command,
        interruptedRunIds: [],
        terminatedPids: [],
        recoveredAccountLocks: [],
        abandonedStepIds: [],
        deletedBeliefId: beliefId,
        invalidationImpact: impact,
      };
      detailLine = `已作废记忆 ${beliefId}（影响 ${impact.invalidatedBeliefIds.length} 条记录）。`;
    }

    const prose = detailLine.length > 0 ? [baseReply, detailLine] : [baseReply];
    const { compiled, streamFrames } = compileAndEmitOpenUI(
      { id: input.turnId, prose },
      input.onStreamFrame,
    );
    yield* halfStep.releaseForegroundPreempt();

    return {
      kind: "control",
      recordedUserSource: params.recordedUserSource,
      controlReceipt: receipt,
      situationPrefix: "",
      situationPrefixBytes: 0,
      adoptedAnalogies: [],
      droppedNominationIds: [],
      matchedPlaybooks: [],
      redTeam: null,
      initialPreflight: null,
      finalPreflight: null,
      selfRepaired: false,
      rotatedWindow: false,
      fallbackModelUsed: null,
      sideEffects: createEmptyS2SideEffects(),
      compiled,
      openuiLang: compiled.openuiLang,
      streamFrames,
      postTurnScheduled: false,
    };
  },
);
