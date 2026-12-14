import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";

import * as Canvas from "./canvas.ts";
import { MindSqliteHandle, type MindDatabaseConfig } from "./database.ts";
import { mapSqliteFailure, type SilanMindError } from "./errors.ts";
import * as Ledger from "./ledger.ts";
import * as Planning from "./planning.ts";
import type {
  ActorKind,
  ApplyCanvasPatchInput,
  BeliefRecord,
  CanvasDocRecord,
  CanvasPatchResult,
  FileSnapshotUndoResult,
  FileSnapshotWriteResult,
  InvalidationImpact,
  ListPlainMemoriesOptions,
  LivingSynthesis,
  MarginProposalRecord,
  MatterRecord,
  OpLogEntry,
  PlainMemoryItem,
  PlanStepInput,
  PlanStepRecord,
  PredicateRegistryEntry,
  RecordAmbientEventInput,
  RecordBeliefInput,
  RecordSourceInput,
  RecordTensionCardInput,
  RenderSynthesisHandoffOptions,
  ReplanSignal,
  SituationFrame,
  SnapshotAndWriteFileInput,
  SourceRecord,
  SynthesisPatch,
  TensionCard,
  TensionNominationOptions,
  TensionNominationQuery,
  TensionNominationResult,
  UndoFileSnapshotInput,
  UpdateBeliefInput,
  UpsertMatterInput,
} from "./schema.ts";
import * as Situation from "./situation.ts";
import * as Synthesis from "./synthesis.ts";
import * as Tensions from "./tensions.ts";

export class SilanMind extends Context.Service<
  SilanMind,
  {
    readonly registerRoot: (
      rootId: string,
      localDir: string,
    ) => Effect.Effect<void, SilanMindError>;
    readonly recordSource: (
      input: RecordSourceInput,
    ) => Effect.Effect<SourceRecord, SilanMindError>;
    readonly getSource: (sourceId: string) => Effect.Effect<SourceRecord, SilanMindError>;
    readonly recordBelief: (
      input: RecordBeliefInput,
    ) => Effect.Effect<BeliefRecord, SilanMindError>;
    readonly getBelief: (beliefId: string) => Effect.Effect<BeliefRecord, SilanMindError>;
    readonly updateBelief: (
      input: UpdateBeliefInput,
    ) => Effect.Effect<BeliefRecord, SilanMindError>;
    readonly addBeliefEdge: (input: {
      readonly childId: string;
      readonly parentId: string;
      readonly atMs: number;
    }) => Effect.Effect<void, SilanMindError>;
    readonly retractSource: (
      sourceId: string,
      atMs: number,
    ) => Effect.Effect<InvalidationImpact, SilanMindError>;
    readonly invalidateBelief: (
      beliefId: string,
      atMs: number,
    ) => Effect.Effect<InvalidationImpact, SilanMindError>;
    readonly listPlainMemories: (
      options?: ListPlainMemoriesOptions,
    ) => Effect.Effect<ReadonlyArray<PlainMemoryItem>, SilanMindError>;
    readonly listOpLog: (options?: {
      readonly afterHlc?: string | undefined;
      readonly limit?: number | undefined;
    }) => Effect.Effect<ReadonlyArray<OpLogEntry>, SilanMindError>;
    readonly getSynthesis: (
      matterId: string,
    ) => Effect.Effect<LivingSynthesis | null, SilanMindError>;
    readonly applySynthesisPatch: (
      matterId: string,
      patch: SynthesisPatch,
    ) => Effect.Effect<LivingSynthesis, SilanMindError>;
    readonly renderSynthesisHandoff: (
      matterId: string,
      options?: RenderSynthesisHandoffOptions,
    ) => Effect.Effect<string, SilanMindError>;
    readonly listPredicateRegistry: (options?: {
      readonly status?: "candidate" | "promoted" | undefined;
    }) => Effect.Effect<ReadonlyArray<PredicateRegistryEntry>, SilanMindError>;
    readonly recordTensionCard: (
      input: RecordTensionCardInput,
    ) => Effect.Effect<TensionCard, SilanMindError>;
    readonly getTensionCard: (cardId: string) => Effect.Effect<TensionCard, SilanMindError>;
    readonly nominateCrossDomainTensions: (
      query: TensionNominationQuery,
      options?: TensionNominationOptions,
    ) => Effect.Effect<TensionNominationResult, SilanMindError>;
    readonly upsertMatter: (
      input: UpsertMatterInput,
    ) => Effect.Effect<MatterRecord, SilanMindError>;
    readonly getMatter: (matterId: string) => Effect.Effect<MatterRecord, SilanMindError>;
    readonly addPlanSteps: (input: {
      readonly matterId: string;
      readonly steps: ReadonlyArray<PlanStepInput>;
      readonly atMs: number;
    }) => Effect.Effect<ReadonlyArray<PlanStepRecord>, SilanMindError>;
    readonly listPlanSteps: (
      matterId: string,
    ) => Effect.Effect<ReadonlyArray<PlanStepRecord>, SilanMindError>;
    readonly verifyPlanStep: (input: {
      readonly stepId: string;
      readonly rootId?: string | undefined;
      readonly artifactRelPath?: string | undefined;
      readonly evidenceSourceId?: string | undefined;
      readonly atMs: number;
    }) => Effect.Effect<PlanStepRecord, SilanMindError>;
    readonly refuteStepAssumption: (
      stepId: string,
      evidenceSourceId: string,
      atMs: number,
    ) => Effect.Effect<ReplanSignal, SilanMindError>;
    readonly replanFrozenSteps: (input: {
      readonly matterId: string;
      readonly newSteps: ReadonlyArray<PlanStepInput>;
      readonly atMs: number;
    }) => Effect.Effect<ReadonlyArray<PlanStepRecord>, SilanMindError>;
    readonly recordAmbientEvent: (
      input: RecordAmbientEventInput,
    ) => Effect.Effect<{ readonly eventId: string }, SilanMindError>;
    readonly reduceSituationFrame: (
      nowMs: number,
      options?: { readonly parkedThresholdDays?: number | undefined },
    ) => Effect.Effect<SituationFrame, SilanMindError>;
    readonly upsertCanvasDoc: (input: {
      readonly docId: string;
      readonly matterId?: string | undefined;
      readonly title: string;
      readonly blocks: ReadonlyArray<{ readonly blockId: string; readonly content: string }>;
      readonly actor?: ActorKind | undefined;
      readonly atMs: number;
    }) => Effect.Effect<CanvasDocRecord, SilanMindError>;
    readonly getCanvasDoc: (docId: string) => Effect.Effect<CanvasDocRecord, SilanMindError>;
    readonly applyCanvasPatch: (
      input: ApplyCanvasPatchInput,
    ) => Effect.Effect<CanvasPatchResult, SilanMindError>;
    readonly listMarginProposals: (
      docId: string,
      options?: { readonly status?: "pending" | "accepted" | "archived" | undefined },
    ) => Effect.Effect<ReadonlyArray<MarginProposalRecord>, SilanMindError>;
    readonly acceptMarginProposal: (
      proposalId: string,
      atMs: number,
    ) => Effect.Effect<CanvasDocRecord, SilanMindError>;
    readonly ignoreMarginProposal: (
      proposalId: string,
      atMs: number,
    ) => Effect.Effect<MarginProposalRecord, SilanMindError>;
    readonly snapshotAndWriteFile: (
      input: SnapshotAndWriteFileInput,
    ) => Effect.Effect<FileSnapshotWriteResult, SilanMindError>;
    readonly undoFileSnapshot: (
      input: UndoFileSnapshotInput,
    ) => Effect.Effect<FileSnapshotUndoResult, SilanMindError>;
  }
>()("@silan/mind/service/SilanMind") {}

const runSyncOp = <A>(operation: string, thunk: () => A): Effect.Effect<A, SilanMindError> =>
  Effect.try({
    try: thunk,
    catch: (cause) => mapSqliteFailure(operation, cause),
  });

export const make = Effect.fn("SilanMind.make")(function* (
  config: MindDatabaseConfig,
): Effect.fn.Return<SilanMind["Service"], SilanMindError, Scope.Scope> {
  const handle = yield* Effect.acquireRelease(
    runSyncOp("open", () => new MindSqliteHandle(config)),
    (opened) => Effect.sync(() => opened.close()),
  );

  return SilanMind.of({
    registerRoot: Effect.fn("SilanMind.registerRoot")(function* (rootId: string, localDir: string) {
      return yield* runSyncOp("registerRoot", () => handle.registerRoot(rootId, localDir));
    }),
    recordSource: Effect.fn("SilanMind.recordSource")(function* (input) {
      return yield* runSyncOp("recordSource", () => Ledger.recordSource(handle, input));
    }),
    getSource: Effect.fn("SilanMind.getSource")(function* (sourceId) {
      return yield* runSyncOp("getSource", () => Ledger.getSource(handle, sourceId));
    }),
    recordBelief: Effect.fn("SilanMind.recordBelief")(function* (input) {
      return yield* runSyncOp("recordBelief", () => Ledger.recordBelief(handle, input));
    }),
    getBelief: Effect.fn("SilanMind.getBelief")(function* (beliefId) {
      return yield* runSyncOp("getBelief", () => Ledger.getBelief(handle, beliefId));
    }),
    updateBelief: Effect.fn("SilanMind.updateBelief")(function* (input) {
      return yield* runSyncOp("updateBelief", () => Ledger.updateBelief(handle, input));
    }),
    addBeliefEdge: Effect.fn("SilanMind.addBeliefEdge")(function* (input) {
      return yield* runSyncOp("addBeliefEdge", () =>
        Ledger.addBeliefEdge(handle, input.childId, input.parentId, input.atMs),
      );
    }),
    retractSource: Effect.fn("SilanMind.retractSource")(function* (sourceId, atMs) {
      return yield* runSyncOp("retractSource", () => Ledger.retractSource(handle, sourceId, atMs));
    }),
    invalidateBelief: Effect.fn("SilanMind.invalidateBelief")(function* (beliefId, atMs) {
      return yield* runSyncOp("invalidateBelief", () =>
        Ledger.invalidateBelief(handle, beliefId, atMs),
      );
    }),
    listPlainMemories: Effect.fn("SilanMind.listPlainMemories")(function* (options) {
      return yield* runSyncOp("listPlainMemories", () => Ledger.listPlainMemories(handle, options));
    }),
    listOpLog: Effect.fn("SilanMind.listOpLog")(function* (options) {
      return yield* runSyncOp("listOpLog", () => Ledger.listOpLog(handle, options));
    }),
    getSynthesis: Effect.fn("SilanMind.getSynthesis")(function* (matterId) {
      return yield* runSyncOp("getSynthesis", () => Synthesis.getSynthesis(handle, matterId));
    }),
    applySynthesisPatch: Effect.fn("SilanMind.applySynthesisPatch")(function* (matterId, patch) {
      return yield* runSyncOp("applySynthesisPatch", () =>
        Synthesis.applySynthesisPatch(handle, matterId, patch),
      );
    }),
    renderSynthesisHandoff: Effect.fn("SilanMind.renderSynthesisHandoff")(
      function* (matterId, options) {
        return yield* runSyncOp("renderSynthesisHandoff", () =>
          Synthesis.renderSynthesisHandoff(handle, matterId, options),
        );
      },
    ),
    listPredicateRegistry: Effect.fn("SilanMind.listPredicateRegistry")(function* (options) {
      return yield* runSyncOp("listPredicateRegistry", () =>
        Tensions.listPredicateRegistry(handle, options),
      );
    }),
    recordTensionCard: Effect.fn("SilanMind.recordTensionCard")(function* (input) {
      return yield* runSyncOp("recordTensionCard", () => Tensions.recordTensionCard(handle, input));
    }),
    getTensionCard: Effect.fn("SilanMind.getTensionCard")(function* (cardId) {
      return yield* runSyncOp("getTensionCard", () => Tensions.getTensionCard(handle, cardId));
    }),
    nominateCrossDomainTensions: Effect.fn("SilanMind.nominateCrossDomainTensions")(
      function* (query, options) {
        return yield* runSyncOp("nominateCrossDomainTensions", () =>
          Tensions.nominateCrossDomainTensions(handle, query, options),
        );
      },
    ),
    upsertMatter: Effect.fn("SilanMind.upsertMatter")(function* (input) {
      return yield* runSyncOp("upsertMatter", () => Planning.upsertMatter(handle, input));
    }),
    getMatter: Effect.fn("SilanMind.getMatter")(function* (matterId) {
      return yield* runSyncOp("getMatter", () => Planning.getMatter(handle, matterId));
    }),
    addPlanSteps: Effect.fn("SilanMind.addPlanSteps")(function* (input) {
      return yield* runSyncOp("addPlanSteps", () => Planning.addPlanSteps(handle, input));
    }),
    listPlanSteps: Effect.fn("SilanMind.listPlanSteps")(function* (matterId) {
      return yield* runSyncOp("listPlanSteps", () => Planning.listPlanSteps(handle, matterId));
    }),
    verifyPlanStep: Effect.fn("SilanMind.verifyPlanStep")(function* (input) {
      return yield* runSyncOp("verifyPlanStep", () => Planning.verifyPlanStep(handle, input));
    }),
    refuteStepAssumption: Effect.fn("SilanMind.refuteStepAssumption")(
      function* (stepId, evidenceSourceId, atMs) {
        return yield* runSyncOp("refuteStepAssumption", () =>
          Planning.refuteStepAssumption(handle, { stepId, evidenceSourceId, atMs }),
        );
      },
    ),
    replanFrozenSteps: Effect.fn("SilanMind.replanFrozenSteps")(function* (input) {
      return yield* runSyncOp("replanFrozenSteps", () => Planning.replanFrozenSteps(handle, input));
    }),
    recordAmbientEvent: Effect.fn("SilanMind.recordAmbientEvent")(function* (input) {
      return yield* runSyncOp("recordAmbientEvent", () =>
        Situation.recordAmbientEvent(handle, input),
      );
    }),
    reduceSituationFrame: Effect.fn("SilanMind.reduceSituationFrame")(function* (nowMs, options) {
      return yield* runSyncOp("reduceSituationFrame", () =>
        Situation.reduceSituationFrame(handle, nowMs, options),
      );
    }),
    upsertCanvasDoc: Effect.fn("SilanMind.upsertCanvasDoc")(function* (input) {
      return yield* runSyncOp("upsertCanvasDoc", () => Canvas.upsertCanvasDoc(handle, input));
    }),
    getCanvasDoc: Effect.fn("SilanMind.getCanvasDoc")(function* (docId) {
      return yield* runSyncOp("getCanvasDoc", () => Canvas.getCanvasDoc(handle, docId));
    }),
    applyCanvasPatch: Effect.fn("SilanMind.applyCanvasPatch")(function* (input) {
      return yield* runSyncOp("applyCanvasPatch", () => Canvas.applyCanvasPatch(handle, input));
    }),
    listMarginProposals: Effect.fn("SilanMind.listMarginProposals")(function* (docId, options) {
      return yield* runSyncOp("listMarginProposals", () =>
        Canvas.listMarginProposals(handle, docId, options),
      );
    }),
    acceptMarginProposal: Effect.fn("SilanMind.acceptMarginProposal")(function* (proposalId, atMs) {
      return yield* runSyncOp("acceptMarginProposal", () =>
        Canvas.acceptMarginProposal(handle, { proposalId, atMs }),
      );
    }),
    ignoreMarginProposal: Effect.fn("SilanMind.ignoreMarginProposal")(function* (proposalId, atMs) {
      return yield* runSyncOp("ignoreMarginProposal", () =>
        Canvas.ignoreMarginProposal(handle, { proposalId, atMs }),
      );
    }),
    snapshotAndWriteFile: Effect.fn("SilanMind.snapshotAndWriteFile")(function* (input) {
      return yield* runSyncOp("snapshotAndWriteFile", () =>
        Canvas.snapshotAndWriteFile(handle, input),
      );
    }),
    undoFileSnapshot: Effect.fn("SilanMind.undoFileSnapshot")(function* (input) {
      return yield* runSyncOp("undoFileSnapshot", () => Canvas.undoFileSnapshot(handle, input));
    }),
  });
});

export const layer = (config: MindDatabaseConfig): Layer.Layer<SilanMind, SilanMindError> =>
  Layer.effect(SilanMind, make(config));
