import { ControlledOutlet, MetacogPreflight } from "@silan/drivers";
import type { SourceRecord } from "@silan/mind";
import { extractBareUrlBookmark, stripMachineTimingHeaders } from "@silan/stream/headless";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";

import {
  createEvolutionAndOutletGate,
  type EvolutionAndOutletGate,
} from "./EvolutionAndOutletGate.ts";
import {
  buildTurnCompileInput,
  formatSituationFramePrefix,
  parseInStreamControl,
  renderRuntimeContextAddendum,
  toCitedSourceSnippet,
  verifyCrossDomainRoleMapping,
  type VerifiedCrossDomainAnalogy,
} from "./ForegroundContext.ts";
import {
  compileAndEmitOpenUI,
  executeInStreamControlCommand,
  interruptMatchingRuns,
  type ActiveRunEntry,
  type ControlActionReceipt,
  type CreateSilanRuntimeOptions,
  type ForegroundTurnInput,
  type ForegroundTurnResult,
  type PostTurnExtractionResult,
} from "./ForegroundControls.ts";
import {
  executeForegroundPrimaryTurn,
  repairPreflightDraft,
  resolveHeterogeneousRedTeamModel,
  runPostTurnTensionAndSynthesis,
} from "./ForegroundPostTurn.ts";
import { createHalfStepEngine, type HalfStepEngine } from "./HalfStepEngine.ts";
import { runUnanchoredRedTeam, type UnanchoredRedTeamOutcome } from "./NativeToolLoop.ts";
import { SilanRuntimeError, type CognitiveAction } from "./RuntimeTypes.ts";

export type {
  ControlActionReceipt,
  CreateSilanRuntimeOptions,
  ForegroundTurnInput,
  ForegroundTurnResult,
  PostTurnExtractionResult,
};

export function createSilanRuntime(options: CreateSilanRuntimeOptions) {
  const outlet =
    options.outlet ??
    ControlledOutlet.createControlledOutlet(ControlledOutlet.makeInMemoryOutletStore());
  const evolutionGate = createEvolutionAndOutletGate({
    database: options.evolutionDatabase,
    mind: options.mind,
    outlet,
    getLiveWorld: options.getLiveWorld,
  });

  const activeRuns = new Map<string, ActiveRunEntry>();
  const trackedSources = new Map<string, SourceRecord>();
  const rejectionStreaks = new Map<string, number>();
  const pendingPostTurnFibers = new Set<Fiber.Fiber<PostTurnExtractionResult | null, never>>();
  let runSeq = 0;

  const halfStep = createHalfStepEngine({
    mind: options.mind,
    evolutionGate,
    microModelClient: options.microHalfStepDriver,
    microModelName: options.microHalfStepModel,
    isForegroundBusy: () => activeRuns.size > 0,
    windowBudgetTokens: options.halfStepWindowBudgetTokens,
    maxQuotaRatio: options.halfStepMaxQuotaRatio,
    minEffectivePayloadRatio: options.halfStepMinPayloadRatio,
  });

  const defaultAccountKey = options.defaultAccountKey ?? "primary-account";
  const defaultBackendKind = options.defaultBackendKind ?? "model-driver";
  const defaultModel = options.defaultModel ?? "opus-5.5";

  const runForegroundTurn = Effect.fn("SilanRuntime.Foreground.runTurn")(function* (
    input: ForegroundTurnInput,
  ): Effect.fn.Return<ForegroundTurnResult, SilanRuntimeError> {
    yield* halfStep.preemptForForeground();

    const trimmed = input.userText.trim();
    const controlCmd = parseInStreamControl(trimmed);
    const bookmark = controlCmd === null ? extractBareUrlBookmark(trimmed) : null;

    const recordedUserSource = yield* options.mind
      .recordSource({
        kind: bookmark !== null ? "link" : "utterance",
        title: bookmark?.title ?? "",
        content: trimmed,
        ...(bookmark?.url === undefined ? {} : { uri: bookmark.url }),
        author: "user",
        accessTier: input.accessTier ?? "local_only",
        matterId: input.matterId,
        atMs: input.atMs,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SilanRuntimeError({
              operation: "recordSource",
              reason: "mindFailure",
              detail: cause.message,
              cause,
            }),
        ),
      );
    trackedSources.set(recordedUserSource.sourceId, recordedUserSource);

    yield* options.mind
      .recordAmbientEvent({
        kind:
          input.statedSituationOverride === true
            ? "stated_override"
            : bookmark !== null
              ? "link_drop"
              : "file_edit",
        matterId: input.matterId,
        detailText: trimmed.slice(0, 240),
        atMs: input.atMs,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SilanRuntimeError({
              operation: "recordAmbientEvent",
              reason: "mindFailure",
              detail: cause.message,
              cause,
            }),
        ),
      );

    if (controlCmd !== null) {
      return yield* executeInStreamControlCommand({
        command: controlCmd,
        recordedUserSource,
        input,
        mind: options.mind,
        warmPool: options.warmPool,
        halfStep,
        activeRuns,
        trackedSources,
      });
    }

    const frame = yield* options.mind.reduceSituationFrame(input.atMs).pipe(
      Effect.mapError(
        (cause) =>
          new SilanRuntimeError({
            operation: "reduceSituationFrame",
            reason: "mindFailure",
            detail: cause.message,
            cause,
          }),
      ),
    );
    const situationPrefix = formatSituationFramePrefix(frame);
    const situationPrefixBytes = Buffer.byteLength(situationPrefix, "utf8");

    const synthesisHandoff =
      input.matterId === undefined
        ? ""
        : yield* options.mind
            .renderSynthesisHandoff(input.matterId, { maxBytes: 1536 })
            .pipe(Effect.orElseSucceed(() => ""));

    const nomResult = yield* options.mind
      .nominateCrossDomainTensions(
        {
          text: trimmed,
          excludeMatterId: input.matterId,
          ...input.tensionQueryHints,
        },
        { limit: 5 },
      )
      .pipe(Effect.result);

    const adoptedAnalogies: VerifiedCrossDomainAnalogy[] = [];
    const droppedNominationIds: string[] = [];
    if (Result.isSuccess(nomResult)) {
      for (const nom of nomResult.success.nominations) {
        const verified = verifyCrossDomainRoleMapping(nom, trimmed);
        if (verified !== null) adoptedAnalogies.push(verified);
        else droppedNominationIds.push(nom.card.cardId);
      }
    }

    const matchedPlaybooks = yield* evolutionGate.matchPlaybooks({
      text: trimmed,
      hasBareLink: bookmark !== null,
      predicates: adoptedAnalogies.flatMap((a) => a.nomination.card.predicates),
      skeletonSig: input.skeletonSig,
      ambiguousDissatisfaction: input.ambiguousDissatisfaction,
    });

    const initialGroundedSources: SourceRecord[] = [];
    for (const srcId of input.citedSourceIds ?? []) {
      const srcRes = yield* options.mind.getSource(srcId).pipe(Effect.result);
      if (Result.isSuccess(srcRes) && srcRes.success.retractedAt === null) {
        trackedSources.set(srcRes.success.sourceId, srcRes.success);
        initialGroundedSources.push(srcRes.success);
      }
    }

    const systemContext = renderRuntimeContextAddendum({
      analogies: adoptedAnalogies,
      playbooks: matchedPlaybooks,
      citedSources: initialGroundedSources.map(toCitedSourceSnippet),
    });

    const accountKey = input.accountKey ?? defaultAccountKey;
    const backendKind = input.backendKind ?? defaultBackendKind;
    const primaryModel = input.model ?? defaultModel;
    const primaryAction: CognitiveAction =
      input.primaryAction ??
      (bookmark !== null
        ? "denominator_recalculation"
        : (matchedPlaybooks[0]?.actions[0] ?? "long_form_structuring"));

    const degradeTurn = yield* evolutionGate.resolveDegradeTurn({
      model: primaryModel,
      harness: backendKind,
      action: primaryAction,
    });

    runSeq += 1;
    const runId = `fg_run_${runSeq}`;
    const cancelSignal = yield* Deferred.make<"stop" | "abandon">();
    const finishedSignal = yield* Deferred.make<true>();
    const runEntry: ActiveRunEntry = {
      runId,
      accountKey,
      matterId: input.matterId ?? null,
      cancelSignal,
      finishedSignal,
      processHandles: new Set(input.attachProcessHandles ?? []),
    };
    activeRuns.set(runId, runEntry);

    const toolContext = {
      mind: options.mind,
      evolutionGate,
      authorizedRoots: options.authorizedRoots ?? {},
      matterId: input.matterId,
      defaultAccessTier: input.accessTier ?? "local_only",
      watchedSourceIds: initialGroundedSources.map((s) => s.sourceId),
      onHeavyHarness: options.onHeavyHarness,
      atMs: input.atMs,
    };

    const executionOutcome = executeForegroundPrimaryTurn({
      options,
      input,
      trimmedPrompt: trimmed,
      accountKey,
      backendKind,
      primaryModel,
      primaryAction,
      degradeTurn,
      situationPrefix,
      synthesisHandoff,
      systemContext,
      recordedUserSource,
      initialGroundedSources,
      toolContext,
      evolutionGate,
      trackedSources,
    });

    const racedExec = yield* Effect.raceFirst(
      executionOutcome,
      Deferred.await(cancelSignal).pipe(
        Effect.map((reason) => ({ kind: "cancelled" as const, reason })),
      ),
    ).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          for (const proc of runEntry.processHandles) {
            yield* proc.terminateTree().pipe(Effect.ignore);
          }
          activeRuns.delete(runId);
          yield* Deferred.succeed(finishedSignal, true).pipe(Effect.ignore);
          yield* halfStep.releaseForegroundPreempt();
        }),
      ),
    );

    if (racedExec.kind === "cancelled") {
      return yield* new SilanRuntimeError({
        operation: "runForegroundTurn",
        reason: "interrupted",
        detail: racedExec.reason,
      });
    }

    const streakKey = `${input.matterId ?? "global"}:${input.userRejectionCategory ?? ""}`;
    let consecutiveRejections = 0;
    if (input.userRejectionCategory !== undefined) {
      consecutiveRejections = (rejectionStreaks.get(streakKey) ?? 0) + 1;
      rejectionStreaks.set(streakKey, consecutiveRejections);
    }

    const groundedSources: SourceRecord[] = [
      ...initialGroundedSources,
      ...racedExec.sideEffects.ingestedSources,
    ];
    if (bookmark !== null) groundedSources.push(recordedUserSource);

    let candidateDraft = racedExec.draft;
    let redTeam: UnanchoredRedTeamOutcome | null = null;
    if (
      (input.highStakesDecision === true || consecutiveRejections >= 2) &&
      options.redTeamDriver !== undefined
    ) {
      const redTeamModel = yield* resolveHeterogeneousRedTeamModel({
        explicitRedTeamModel: options.redTeamModel,
        primaryModel,
        modelCatalog: options.modelCatalog,
        evolutionGate,
      });
      redTeam = yield* runUnanchoredRedTeam(options.redTeamDriver, {
        model: redTeamModel,
        rawUserUtterances: [trimmed, ...(input.priorRawUserUtterances ?? [])],
        rawOriginalSources: groundedSources,
      });
      if (redTeam.hasCounterevidence) {
        candidateDraft = `${candidateDraft}\n\n独立反证复核：${redTeam.findings}`;
      }
    }

    const sanitizedDraft = stripMachineTimingHeaders(candidateDraft);
    candidateDraft = sanitizedDraft.text;
    const hadRawMachineHeader = sanitizedDraft.strippedMachineHeader;

    const citedSnippets = groundedSources.map(toCitedSourceSnippet);
    const selfCalibration = yield* evolutionGate.listActiveCalibrations();
    const preflightOptions = {
      fastModelClient: options.fastPreflightDriver,
      fastModelName: options.fastPreflightModel,
      timeoutMs: 200,
    };

    const initialPreflight = yield* MetacogPreflight.runMetacogPreflight(
      {
        candidateDraft,
        citedSources: citedSnippets,
        selfCalibration,
        currentTurn: racedExec.turnNumber,
        degradeTurn,
        degradeLeadTurns: 2,
        priorAssistantStance: input.priorAssistantStance,
        userRebuttal: input.isUserRebuttal === true ? trimmed : undefined,
        newEvidenceAdded: racedExec.sideEffects.ingestedSources.length > 0 || bookmark !== null,
      },
      preflightOptions,
    );

    const repairResult = yield* repairPreflightDraft({
      candidateDraft,
      initialPreflight,
      citedSnippets,
      selfCalibration,
      turnNumber: racedExec.turnNumber,
      degradeTurn,
      primaryModel,
      accountKey,
      backendKind,
      sourceIds: groundedSources.map((s) => s.sourceId),
      isolation: input.isolation,
      workspaceDir: input.workspaceDir,
      admissionTier: input.accessTier ?? "local_only",
      repairDriver: options.repairDraftDriver ?? options.nativeModelDriver,
      warmPool: options.warmPool,
      preflightOptions,
    });
    candidateDraft = repairResult.draft;
    const { finalPreflight, selfRepaired } = repairResult;

    const compileInput = buildTurnCompileInput({
      turnId: input.turnId,
      ...(hadRawMachineHeader ? { leadingHeader: "Thought for 0s" } : {}),
      prose: candidateDraft,
      bookmark,
      sideEffects: racedExec.sideEffects,
      groundedSources,
      candidateCards: input.candidateCards,
      editorialShift: input.editorialShift,
    });
    const { compiled, streamFrames } = compileAndEmitOpenUI(compileInput, input.onStreamFrame);

    const shouldExtractPostTurn =
      input.matterId !== undefined &&
      (input.deepTurn === true ||
        bookmark !== null ||
        racedExec.sideEffects.ingestedSources.length > 0 ||
        racedExec.sideEffects.canvasPatches.length > 0 ||
        redTeam !== null) &&
      (options.warmTensionExtract !== undefined || options.coldTensionDriver !== undefined);

    if (shouldExtractPostTurn && input.matterId !== undefined) {
      const sourceRefs = groundedSources.map((s) => s.sourceId);
      const fiber = yield* runPostTurnTensionAndSynthesis({
        mind: options.mind,
        matterId: input.matterId,
        sourceRefs: sourceRefs.length > 0 ? sourceRefs : [recordedUserSource.sourceId],
        turnSummary: `${trimmed}\n\n${candidateDraft}`,
        forbiddenNouns: input.forbiddenTensionNouns,
        warmTensionExtract: options.warmTensionExtract,
        coldTensionDriver: options.coldTensionDriver,
        coldTensionModel: options.coldTensionModel,
        synthesisPatchOnClose: input.synthesisPatchOnClose,
        atMs: input.atMs + 1,
      }).pipe(Effect.forkDetach);
      pendingPostTurnFibers.add(fiber);
    }

    return {
      kind: "turn",
      recordedUserSource,
      controlReceipt: null,
      situationPrefix,
      situationPrefixBytes,
      adoptedAnalogies,
      droppedNominationIds,
      matchedPlaybooks,
      redTeam,
      initialPreflight,
      finalPreflight,
      selfRepaired,
      rotatedWindow: racedExec.rotatedWindow,
      fallbackModelUsed: racedExec.fallbackModelUsed,
      sideEffects: racedExec.sideEffects,
      compiled,
      openuiLang: compiled.openuiLang,
      streamFrames,
      postTurnScheduled: shouldExtractPostTurn,
    };
  });

  const drainPostTurn = Effect.fn("SilanRuntime.Foreground.drainPostTurn")(function* () {
    const fibers = [...pendingPostTurnFibers];
    pendingPostTurnFibers.clear();
    const outcomes: PostTurnExtractionResult[] = [];
    for (const fiber of fibers) {
      const joined = yield* Fiber.join(fiber);
      if (joined !== null) outcomes.push(joined);
    }
    return outcomes;
  });

  const shutdown = Effect.gen(function* () {
    yield* interruptMatchingRuns(activeRuns, "stop", undefined);
    yield* drainPostTurn();
    yield* evolutionGate.close;
  });

  return {
    runForegroundTurn,
    drainPostTurn,
    halfStep: halfStep as HalfStepEngine,
    evolutionGate: evolutionGate as EvolutionAndOutletGate,
    registerKnownSource: (source: SourceRecord) => {
      trackedSources.set(source.sourceId, source);
    },
    inspectActiveRuns: () => activeRuns.size,
    shutdown,
  };
}

export type SilanRuntimeService = ReturnType<typeof createSilanRuntime>;

export class SilanRuntime extends Context.Service<SilanRuntime, SilanRuntimeService>()(
  "@silan/runtime/ForegroundLoop/SilanRuntime",
) {}

export const layer = (options: CreateSilanRuntimeOptions) =>
  Layer.effect(
    SilanRuntime,
    Effect.acquireRelease(
      Effect.sync(() => createSilanRuntime(options)),
      (runtime) => runtime.shutdown,
    ),
  );
