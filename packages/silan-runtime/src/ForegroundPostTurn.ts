import {
  MetacogPreflight,
  WarmTensionPrompt,
  type ModelTypes,
  type WarmSessionPool,
} from "@silan/drivers";
import type { SilanMind, SourceRecord, SynthesisPatch } from "@silan/mind";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import type { EvolutionAndOutletGate } from "./EvolutionAndOutletGate.ts";
import type {
  CreateSilanRuntimeOptions,
  ForegroundTurnInput,
  PostTurnExtractionResult,
} from "./ForegroundControls.ts";
import {
  S2_NATIVE_TOOL_DEFINITIONS,
  S2_NATIVE_TOOL_NAMES,
  createEmptyS2SideEffects,
  executeS2NativeToolCall,
  runS2NativeToolLoop,
  type S2ToolExecutionContext,
} from "./NativeToolLoop.ts";
import { SilanRuntimeError, type CognitiveAction } from "./RuntimeTypes.ts";

const S2_TOOL_SET = new Set<string>(S2_NATIVE_TOOL_NAMES);

export const executeForegroundPrimaryTurn = Effect.fn("SilanRuntime.Foreground.executePrimary")(
  function* (params: {
    readonly options: CreateSilanRuntimeOptions;
    readonly input: ForegroundTurnInput;
    readonly trimmedPrompt: string;
    readonly accountKey: string;
    readonly backendKind: string;
    readonly primaryModel: string;
    readonly primaryAction: CognitiveAction;
    readonly degradeTurn: number;
    readonly situationPrefix: string;
    readonly synthesisHandoff: string;
    readonly systemContext: string | undefined;
    readonly recordedUserSource: SourceRecord;
    readonly initialGroundedSources: ReadonlyArray<SourceRecord>;
    readonly toolContext: S2ToolExecutionContext;
    readonly evolutionGate: EvolutionAndOutletGate;
    readonly trackedSources: Map<string, SourceRecord>;
  }) {
    const { options, input } = params;
    const useS2Only = input.executionMode === "s2_native" || options.warmPool === undefined;
    if (useS2Only) {
      if (options.nativeModelDriver === undefined) {
        return yield* new SilanRuntimeError({
          operation: "runForegroundTurn",
          reason: "invalidArgument",
          detail: "Neither warmPool nor nativeModelDriver configured.",
        });
      }
      const s2Res = yield* runS2NativeToolLoop({
        driver: options.nativeModelDriver,
        model: params.primaryModel,
        systemPrefix:
          params.synthesisHandoff.length > 0
            ? `${params.situationPrefix}\n\n<living_synthesis>\n${params.synthesisHandoff}\n</living_synthesis>`
            : params.situationPrefix,
        systemContext: params.systemContext,
        userPrompt: params.trimmedPrompt,
        toolContext: params.toolContext,
      });
      for (const src of s2Res.sideEffects.ingestedSources) {
        params.trackedSources.set(src.sourceId, src);
      }
      return {
        kind: "done" as const,
        draft: s2Res.text,
        turnNumber: 1,
        rotatedWindow: false,
        fallbackModelUsed: null as string | null,
        sideEffects: s2Res.sideEffects,
      };
    }

    const pool = options.warmPool!;
    const touchedIds = [
      params.recordedUserSource.sourceId,
      ...params.initialGroundedSources.map((s) => s.sourceId),
    ];
    let fallbackModelUsed: string | null = null;
    let activeBackendKind = params.backendKind;

    let firstTurnRes = yield* pool
      .executeTurn({
        accountKey: params.accountKey,
        backendKind: activeBackendKind,
        prompt: params.trimmedPrompt,
        sourceIds: touchedIds,
        systemPrefix: params.situationPrefix,
        systemContext: params.systemContext,
        tools: S2_NATIVE_TOOL_DEFINITIONS,
        isolation: input.isolation,
        workspaceDir: input.workspaceDir,
        admissionTier: input.accessTier ?? "local_only",
        degradeTurn: params.degradeTurn,
        degradeLeadTurns: 2,
        ...(params.synthesisHandoff.length > 0
          ? { synthesisHandoff: params.synthesisHandoff }
          : {}),
        onDeepen: input.onDeepen,
      })
      .pipe(Effect.result);

    if (
      Result.isFailure(firstTurnRes) &&
      firstTurnRes.failure.detail === "rateLimited" &&
      options.modelCatalog !== undefined
    ) {
      const rec = yield* params.evolutionGate.recommendModel({
        action: params.primaryAction,
        turnNumber: 1,
        candidates: options.modelCatalog,
        excludeModels: [params.primaryModel],
      });
      if (rec !== null) {
        fallbackModelUsed = rec.model;
        activeBackendKind = rec.harness;
        firstTurnRes = yield* pool
          .executeTurn({
            accountKey: `${params.accountKey}:fallback`,
            backendKind: activeBackendKind,
            prompt: params.trimmedPrompt,
            sourceIds: touchedIds,
            systemPrefix: params.situationPrefix,
            systemContext: params.systemContext,
            tools: S2_NATIVE_TOOL_DEFINITIONS,
            isolation: input.isolation,
            workspaceDir: input.workspaceDir,
            admissionTier: input.accessTier ?? "local_only",
            degradeTurn: rec.degradeTurn,
            degradeLeadTurns: 2,
            ...(params.synthesisHandoff.length > 0
              ? { synthesisHandoff: params.synthesisHandoff }
              : {}),
          })
          .pipe(Effect.result);
      }
    }

    if (Result.isFailure(firstTurnRes)) {
      return yield* new SilanRuntimeError({
        operation: "WarmSessionPool.executeTurn",
        reason: "warmSessionFailure",
        detail: firstTurnRes.failure.message,
        cause: firstTurnRes.failure,
      });
    }

    const sideEffects = createEmptyS2SideEffects();
    let draftText = firstTurnRes.success.text;
    let turnNumber = firstTurnRes.success.turnNumberInWindow;
    let rotatedWindow = firstTurnRes.success.rotatedWindow;

    const s2Calls = firstTurnRes.success.events.filter(
      (ev): ev is Extract<ModelTypes.DriverStreamEvent, { readonly type: "tool-call" }> =>
        ev.type === "tool-call" && S2_TOOL_SET.has(ev.toolName),
    );
    if (s2Calls.length > 0) {
      const observations: string[] = [];
      for (const call of s2Calls) {
        const obs = yield* executeS2NativeToolCall(params.toolContext, sideEffects, call);
        observations.push(`[${call.toolName}] ${obs}`);
      }
      for (const src of sideEffects.ingestedSources) {
        params.trackedSources.set(src.sourceId, src);
      }
      const followUp = yield* pool
        .executeTurn({
          accountKey: params.accountKey,
          backendKind: activeBackendKind,
          prompt: `<tool_observations>\n${observations.join("\n")}\n</tool_observations>\n请基于上述核查结果给出最终答复。`,
          sourceIds: sideEffects.ingestedSources.map((s) => s.sourceId),
          isolation: input.isolation,
          workspaceDir: input.workspaceDir,
          admissionTier: input.accessTier ?? "local_only",
          degradeTurn: params.degradeTurn,
          degradeLeadTurns: 2,
          ...(params.synthesisHandoff.length > 0
            ? { synthesisHandoff: params.synthesisHandoff }
            : {}),
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new SilanRuntimeError({
                operation: "WarmSessionPool.followUp",
                reason: "warmSessionFailure",
                detail: cause.message,
                cause,
              }),
          ),
        );
      if (followUp.text.trim().length > 0) draftText = followUp.text;
      turnNumber = followUp.turnNumberInWindow;
      rotatedWindow = rotatedWindow || followUp.rotatedWindow;
    }

    return {
      kind: "done" as const,
      draft: draftText,
      turnNumber,
      rotatedWindow,
      fallbackModelUsed,
      sideEffects,
    };
  },
);

export const repairPreflightDraft = Effect.fn("SilanRuntime.Foreground.repairDraft")(
  function* (input: {
    readonly candidateDraft: string;
    readonly initialPreflight: MetacogPreflight.MetacogPreflightResult;
    readonly citedSnippets: ReadonlyArray<MetacogPreflight.CitedSourceSnippet>;
    readonly selfCalibration: ReadonlyArray<MetacogPreflight.SelfCalibrationEntry>;
    readonly turnNumber: number;
    readonly degradeTurn: number;
    readonly primaryModel: string;
    readonly accountKey: string;
    readonly backendKind: string;
    readonly sourceIds?: ReadonlyArray<string> | undefined;
    readonly isolation?: ForegroundTurnInput["isolation"];
    readonly workspaceDir?: string | undefined;
    readonly admissionTier?: ForegroundTurnInput["accessTier"];
    readonly repairDriver?: ModelTypes.ModelDriverClient | undefined;
    readonly warmPool?: WarmSessionPool.WarmSessionPool["Service"] | undefined;
    readonly preflightOptions: MetacogPreflight.MetacogPreflightOptions;
  }) {
    if (input.initialPreflight.passed || input.initialPreflight.repairInstruction === undefined) {
      return {
        draft: input.candidateDraft,
        finalPreflight: input.initialPreflight,
        selfRepaired: false,
      };
    }

    const repairPrompt = `${input.initialPreflight.repairInstruction}\n\nGrounded excerpts:\n${input.citedSnippets.map((s) => `[${s.sourceId}] ${s.excerpt}`).join("\n")}\n\nOriginal draft:\n${input.candidateDraft}`;
    let nextDraft = input.candidateDraft;
    let selfRepaired = false;

    if (input.repairDriver !== undefined) {
      const repairedRes = yield* input.repairDriver
        .completeText({
          model: input.primaryModel,
          temperature: 0,
          messages: [
            {
              role: "system",
              content:
                "Repair the draft strictly according to the preflight audit and cited source excerpts. Do not emit uncited numbers.",
            },
            { role: "user", content: repairPrompt },
          ],
        })
        .pipe(Effect.result);
      if (Result.isSuccess(repairedRes) && repairedRes.success.trim().length > 0) {
        nextDraft = repairedRes.success.trim();
        selfRepaired = true;
      }
    } else if (input.warmPool !== undefined) {
      const repairedTurn = yield* input.warmPool
        .executeTurn({
          accountKey: input.accountKey,
          backendKind: input.backendKind,
          prompt: repairPrompt,
          sourceIds: input.sourceIds,
          isolation: input.isolation,
          workspaceDir: input.workspaceDir,
          admissionTier: input.admissionTier ?? "local_only",
          degradeTurn: input.degradeTurn,
          degradeLeadTurns: 2,
        })
        .pipe(Effect.result);
      if (Result.isSuccess(repairedTurn) && repairedTurn.success.text.trim().length > 0) {
        nextDraft = repairedTurn.success.text.trim();
        selfRepaired = true;
      }
    }

    if (!selfRepaired) {
      return {
        draft: nextDraft,
        finalPreflight: input.initialPreflight,
        selfRepaired: false,
      };
    }

    const finalPreflight = yield* MetacogPreflight.runMetacogPreflight(
      {
        candidateDraft: nextDraft,
        citedSources: input.citedSnippets,
        selfCalibration: input.selfCalibration,
        currentTurn: input.turnNumber,
        degradeTurn: input.degradeTurn,
        degradeLeadTurns: 2,
      },
      input.preflightOptions,
    );

    return {
      draft: nextDraft,
      finalPreflight,
      selfRepaired: true,
    };
  },
);

export const resolveHeterogeneousRedTeamModel = Effect.fn(
  "SilanRuntime.Foreground.resolveRedTeamModel",
)(function* (input: {
  readonly explicitRedTeamModel?: string | undefined;
  readonly primaryModel: string;
  readonly modelCatalog?:
    | ReadonlyArray<{ readonly model: string; readonly harness: string }>
    | undefined;
  readonly evolutionGate: EvolutionAndOutletGate;
}) {
  if (input.explicitRedTeamModel !== undefined) {
    return input.explicitRedTeamModel;
  }
  if (input.modelCatalog !== undefined) {
    const rec = yield* input.evolutionGate.recommendModel({
      action: "counterexample_search",
      turnNumber: 1,
      candidates: input.modelCatalog,
      excludeModels: [input.primaryModel],
    });
    if (rec !== null) return rec.model;
  }
  return input.primaryModel === "gpt-6.2" ? "gemini-4" : "gpt-6.2";
});

export const runPostTurnTensionAndSynthesis = Effect.fn("SilanRuntime.Foreground.postTurnExtract")(
  function* (input: {
    readonly mind: SilanMind["Service"];
    readonly matterId: string;
    readonly sourceRefs: ReadonlyArray<string>;
    readonly turnSummary: string;
    readonly forbiddenNouns?: ReadonlyArray<string> | undefined;
    readonly warmTensionExtract?:
      | ((hiddenPrompt: string) => Effect.Effect<string, ModelTypes.DriverModelError>)
      | undefined;
    readonly coldTensionDriver?: ModelTypes.ModelDriverClient | undefined;
    readonly coldTensionModel?: string | undefined;
    readonly synthesisPatchOnClose?: Omit<SynthesisPatch, "atMs"> | undefined;
    readonly atMs: number;
  }): Effect.fn.Return<PostTurnExtractionResult | null> {
    const proposalRes = yield* WarmTensionPrompt.extractTensionCard({
      sourceRefs: input.sourceRefs,
      turnSummary: input.turnSummary,
      forbiddenNouns: input.forbiddenNouns,
      warmSessionExtract: input.warmTensionExtract,
      ...(input.coldTensionDriver === undefined
        ? {}
        : {
            coldFastTrack: {
              client: input.coldTensionDriver,
              model: input.coldTensionModel ?? "local-fast-extractor",
            },
          }),
    }).pipe(Effect.result);

    if (Result.isFailure(proposalRes)) return null;
    const proposal = proposalRes.success;

    const cardRes = yield* input.mind
      .recordTensionCard({
        matterId: input.matterId,
        claim: proposal.claim,
        sourceRefs: proposal.sourceRefs,
        predicates: proposal.predicates,
        roles: proposal.roles,
        edges: proposal.edges,
        abstract: proposal.abstract,
        premises: proposal.premises,
        openQuestions: proposal.openQuestions,
        domainSig: proposal.domainSig,
        atMs: input.atMs,
      })
      .pipe(Effect.result);
    if (Result.isFailure(cardRes)) return null;

    yield* input.mind
      .recordBelief({
        text: proposal.abstract,
        tier: "inferred",
        scope: "matter",
        writtenByActor: "model",
        matterId: input.matterId,
        sourceIds: proposal.sourceRefs,
        atMs: input.atMs,
      })
      .pipe(Effect.ignore);

    const synthesisRes = yield* input.mind
      .applySynthesisPatch(input.matterId, {
        coreQuestion: input.synthesisPatchOnClose?.coreQuestion ?? proposal.claim,
        competingViews: input.synthesisPatchOnClose?.competingViews,
        requiredPremises:
          input.synthesisPatchOnClose?.requiredPremises ??
          proposal.premises.map((p, idx) => ({
            premiseId: `${cardRes.success.cardId}_p${idx + 1}`,
            text: p.text,
            supportKind: proposal.sourceRefs.length > 1 ? "multi" : "single",
            sourceRefs: proposal.sourceRefs,
          })),
        openGaps: input.synthesisPatchOnClose?.openGaps ?? proposal.openQuestions,
        appendFlip: input.synthesisPatchOnClose?.appendFlip,
        atMs: input.atMs,
      })
      .pipe(Effect.result);

    if (Result.isFailure(synthesisRes)) return null;
    return {
      tensionCard: cardRes.success,
      updatedSynthesis: synthesisRes.success,
    } satisfies PostTurnExtractionResult;
  },
);
