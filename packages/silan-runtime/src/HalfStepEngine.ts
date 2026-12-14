import type { ModelTypes } from "@silan/drivers";
import {
  sha256Hex,
  type AmbientEventKind,
  type CanvasBlockRecord,
  type CanvasDocRecord,
  type SilanMind,
} from "@silan/mind";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import type { EvolutionAndOutletGate } from "./EvolutionAndOutletGate.ts";
import {
  OBJECTIVE_DENOMINATOR_PATTERN,
  classifyDraftGapSovereignty,
  evaluatePayloadAndQuotaGate,
  type HalfStepOutcome,
  type HalfStepTriggerKind,
  type HalfStepWorkEvent,
  type SovereigntyGapClassification,
} from "./HalfStepGuards.ts";
import { SEED_PLAYBOOK_DENOMINATOR_ID, SilanRuntimeError } from "./RuntimeTypes.ts";

export {
  classifyDraftGapSovereignty,
  evaluatePayloadAndQuotaGate,
  type HalfStepOutcome,
  type HalfStepTriggerKind,
  type HalfStepWorkEvent,
  type SovereigntyGapClassification,
};

function mapTriggerToAmbientKind(kind: HalfStepTriggerKind): AmbientEventKind {
  switch (kind) {
    case "draft_closed":
    case "major_block_saved":
      return "file_save";
    case "new_file_ingested":
      return "file_edit";
    case "anchor_due":
      return "anchor_due";
  }
}

const COMPACT_HALFSTEP_SYSTEM_HEADER = "核对客观分母与前提缺口，输出6行内页边对照，禁代笔续写。";

export interface CreateHalfStepEngineOptions {
  readonly mind: SilanMind["Service"];
  readonly evolutionGate: EvolutionAndOutletGate;
  readonly microModelClient?: ModelTypes.ModelDriverClient | undefined;
  readonly microModelName?: string | undefined;
  readonly isForegroundBusy?: (() => boolean) | undefined;
  readonly windowBudgetTokens?: number | undefined;
  readonly maxQuotaRatio?: number | undefined;
  readonly minEffectivePayloadRatio?: number | undefined;
}

export function createHalfStepEngine(options: CreateHalfStepEngineOptions) {
  const windowBudgetTokens = options.windowBudgetTokens ?? 20_000;
  const maxQuotaRatio = options.maxQuotaRatio ?? 0.05;
  const minEffectivePayloadRatio = options.minEffectivePayloadRatio ?? 0.35;
  const microModelName = options.microModelName ?? "silan-fast-micro";

  let backgroundTokensUsed = 0;
  let foregroundPreemptLatch = false;
  const seenGapKeys = new Set<string>();
  const proposalToGapKey = new Map<string, string>();
  const activeCancelSignals = new Set<Deferred.Deferred<true>>();

  const preemptForForeground = Effect.fn("SilanRuntime.HalfStepEngine.preemptForForeground")(
    function* () {
      foregroundPreemptLatch = true;
      const signals = [...activeCancelSignals];
      activeCancelSignals.clear();
      for (const sig of signals) {
        yield* Deferred.succeed(sig, true).pipe(Effect.ignore);
      }
      return signals.length;
    },
  );

  const releaseForegroundPreempt = Effect.fn("SilanRuntime.HalfStepEngine.releaseForeground")(
    function* () {
      yield* Effect.sync(() => {
        foregroundPreemptLatch = false;
      });
    },
  );

  const selectTargetBlock = (
    doc: CanvasDocRecord,
    requestedBlockId: string | undefined,
  ): CanvasBlockRecord | undefined => {
    if (requestedBlockId !== undefined) {
      return doc.blocks.find((b) => b.blockId === requestedBlockId);
    }
    for (const block of doc.blocks) {
      if (OBJECTIVE_DENOMINATOR_PATTERN.test(block.content)) return block;
    }
    return doc.blocks[0];
  };

  const handleWorkEvent = Effect.fn("SilanRuntime.HalfStepEngine.handleWorkEvent")(function* (
    event: HalfStepWorkEvent,
  ): Effect.fn.Return<HalfStepOutcome, SilanRuntimeError> {
    yield* options.mind
      .recordAmbientEvent({
        kind: mapTriggerToAmbientKind(event.kind),
        matterId: event.matterId,
        blockId: event.blockId,
        detailText: `halfstep:${event.kind}:${event.docId}`,
        atMs: event.atMs,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SilanRuntimeError({
              operation: "HalfStepEngine.recordAmbientEvent",
              reason: "mindFailure",
              detail: cause.message,
              cause,
            }),
        ),
      );

    yield* options.mind.reduceSituationFrame(event.atMs).pipe(Effect.ignore);

    if (foregroundPreemptLatch || options.isForegroundBusy?.() === true) {
      return { status: "preempted_by_foreground", tokensUsed: 0, proposal: null };
    }

    const doc = yield* options.mind.getCanvasDoc(event.docId).pipe(
      Effect.mapError(
        (cause) =>
          new SilanRuntimeError({
            operation: "HalfStepEngine.getCanvasDoc",
            reason: "mindFailure",
            detail: cause.message,
            cause,
          }),
      ),
    );
    const targetBlock = selectTargetBlock(doc, event.blockId);
    if (targetBlock === undefined) {
      return { status: "idle_no_gap", tokensUsed: 0, proposal: null };
    }

    const effectiveMatterId = event.matterId ?? doc.matterId ?? undefined;
    const synthesisRes = effectiveMatterId
      ? yield* options.mind.getSynthesis(effectiveMatterId).pipe(Effect.result)
      : null;
    const openGaps =
      synthesisRes !== null && Result.isSuccess(synthesisRes) && synthesisRes.success !== null
        ? synthesisRes.success.openGaps
        : [];

    const nomRes = yield* options.mind
      .nominateCrossDomainTensions(
        {
          text: `${targetBlock.content}\n${event.ingestedExcerpt ?? ""}`.trim(),
          excludeMatterId: effectiveMatterId,
        },
        { limit: 3 },
      )
      .pipe(Effect.result);
    const nominations = Result.isSuccess(nomRes) ? nomRes.success.nominations : [];

    const classification = classifyDraftGapSovereignty({
      blockText: targetBlock.content,
      synthesisOpenGaps: openGaps,
      nominations,
      ingestedExcerpt: event.ingestedExcerpt,
    });

    if (classification.category === "private_narrative_whitespace") {
      return {
        status: "retreated_private_whitespace",
        invariant: "CD-07_CUSTODY_WITHOUT_MANDATE",
        blockId: targetBlock.blockId,
        tokensUsed: 0,
        proposal: null,
      };
    }

    if (classification.category === "no_gap") {
      return { status: "idle_no_gap", tokensUsed: 0, proposal: null };
    }

    const gapKey = sha256Hex(`${doc.docId}:${targetBlock.blockId}:${classification.gapSignature}`);
    if (seenGapKeys.has(gapKey)) {
      return { status: "skipped_duplicate_gap", gapKey, tokensUsed: 0, proposal: null };
    }

    const evidencePayload = [
      `段落(${targetBlock.blockId})：${targetBlock.content}`,
      classification.evidenceSummary,
    ].join("\n");
    const systemHeader =
      event.extraSystemHeader === undefined
        ? COMPACT_HALFSTEP_SYSTEM_HEADER
        : `${COMPACT_HALFSTEP_SYSTEM_HEADER}\n${event.extraSystemHeader}`;

    const gate = evaluatePayloadAndQuotaGate({
      evidencePayload,
      systemHeader,
      toolSchemaBytes: event.toolSchemaBytes ?? 0,
      estimatedOutputTokens: event.estimatedOutputTokens ?? 96,
      backgroundTokensUsed,
      windowBudgetTokens,
      maxQuotaRatio,
      minEffectivePayloadRatio,
    });

    if (!gate.passesPayloadRatio) {
      return {
        status: "blocked_low_payload_ratio",
        invariant: "CD-08_PAYLOAD_CROWDING_OUT",
        effectivePayloadRatio: gate.effectivePayloadRatio,
        minEffectivePayloadRatio,
        tokensUsed: 0,
        proposal: null,
      };
    }

    if (!gate.passesQuotaCap) {
      return {
        status: "blocked_quota_cap",
        invariant: "CD-08_PAYLOAD_CROWDING_OUT",
        projectedQuotaRatio: gate.projectedQuotaRatio,
        maxQuotaRatio,
        tokensUsed: 0,
        proposal: null,
      };
    }

    const cancelSignal = yield* Deferred.make<true>();
    activeCancelSignals.add(cancelSignal);

    const microInference = Effect.gen(function* () {
      if (options.microModelClient === undefined) {
        return {
          kind: "completed" as const,
          noteText: `${targetBlock.content}\n【合页半步核查】${classification.evidenceSummary}`,
        };
      }
      const generated = yield* options.microModelClient
        .completeText({
          model: microModelName,
          temperature: 0.1,
          maxTokens: event.estimatedOutputTokens ?? 96,
          messages: [
            { role: "system", content: systemHeader },
            { role: "user", content: evidencePayload },
          ],
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new SilanRuntimeError({
                operation: "HalfStepEngine.microInference",
                reason: "driverFailure",
                detail: cause.message,
                cause,
              }),
          ),
        );
      return { kind: "completed" as const, noteText: generated.trim() };
    });

    const raced = yield* Effect.raceFirst(
      microInference,
      Deferred.await(cancelSignal).pipe(Effect.as({ kind: "preempted" as const })),
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          activeCancelSignals.delete(cancelSignal);
        }),
      ),
    );

    if (
      raced.kind === "preempted" ||
      foregroundPreemptLatch ||
      options.isForegroundBusy?.() === true
    ) {
      return { status: "preempted_by_foreground", tokensUsed: 0, proposal: null };
    }

    backgroundTokensUsed += gate.estimatedCallTokens;
    const sourceRefs: string[] = [];
    if (event.ingestedSourceId !== undefined) sourceRefs.push(event.ingestedSourceId);
    for (const ref of classification.matchedNomination?.card.sourceRefs ?? []) {
      if (!sourceRefs.includes(ref)) sourceRefs.push(ref);
    }

    // Passing blockRevision - 1 routes through SilanMind's 2px_amber_line margin_proposals without altering main text.
    const patchRes = yield* options.mind
      .applyCanvasPatch({
        docId: doc.docId,
        blockId: targetBlock.blockId,
        baseRevision: Math.max(0, targetBlock.blockRevision - 1),
        nextContent: raced.noteText,
        actor: "model",
        sourceRefs,
        atMs: event.atMs,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SilanRuntimeError({
              operation: "HalfStepEngine.applyCanvasPatch",
              reason: "mindFailure",
              detail: cause.message,
              cause,
            }),
        ),
      );

    if (patchRes.status !== "margin_proposal") {
      return yield* new SilanRuntimeError({
        operation: "HalfStepEngine.applyCanvasPatch",
        reason: "invalidArgument",
        detail: "Expected margin_proposal outcome",
      });
    }

    seenGapKeys.add(gapKey);
    proposalToGapKey.set(patchRes.proposal.proposalId, gapKey);

    return {
      status: "proposed_margin_note",
      gapKey,
      effectivePayloadRatio: gate.effectivePayloadRatio,
      quotaRatioAfter: backgroundTokensUsed / Math.max(1, windowBudgetTokens),
      tokensUsed: gate.estimatedCallTokens,
      proposal: patchRes.proposal,
    };
  });

  const glancePassProposal = Effect.fn("SilanRuntime.HalfStepEngine.glancePass")(function* (
    proposalId: string,
    atMs: number,
  ) {
    return yield* options.mind.ignoreMarginProposal(proposalId, atMs).pipe(
      Effect.mapError(
        (cause) =>
          new SilanRuntimeError({
            operation: "HalfStepEngine.glancePass",
            reason: "mindFailure",
            detail: cause.message,
            cause,
          }),
      ),
    );
  });

  const acceptProposal = Effect.fn("SilanRuntime.HalfStepEngine.acceptProposal")(function* (
    proposalId: string,
    atMs: number,
  ) {
    const updatedDoc = yield* options.mind.acceptMarginProposal(proposalId, atMs).pipe(
      Effect.mapError(
        (cause) =>
          new SilanRuntimeError({
            operation: "HalfStepEngine.acceptProposal",
            reason: "mindFailure",
            detail: cause.message,
            cause,
          }),
      ),
    );
    yield* options.evolutionGate.recordPlaybookFeedback({
      playbookId: SEED_PLAYBOOK_DENOMINATOR_ID,
      signal: "user_adopted",
      adopted: true,
      atMs,
    });
    yield* options.evolutionGate.recordCapabilityOutcome({
      model: microModelName,
      harness: "half-step",
      action: "denominator_recalculation",
      turnNumber: 1,
      signal: "user_adopted",
      succeeded: true,
      atMs,
    });
    return updatedDoc;
  });

  return {
    handleWorkEvent,
    glancePassProposal,
    acceptProposal,
    preemptForForeground,
    releaseForegroundPreempt,
    inspectQuotaUsage: () => ({
      backgroundTokensUsed,
      windowBudgetTokens,
      quotaRatio: backgroundTokensUsed / Math.max(1, windowBudgetTokens),
      seenGapCount: seenGapKeys.size,
      trackedProposals: proposalToGapKey.size,
    }),
    resetWindowQuota: () => {
      backgroundTokensUsed = 0;
    },
  };
}

export type HalfStepEngine = ReturnType<typeof createHalfStepEngine>;
