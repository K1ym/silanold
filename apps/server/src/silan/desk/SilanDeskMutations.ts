import type { BeliefRecord, SilanMind, SourceRecord } from "@silan/mind";
import * as Effect from "effect/Effect";

import {
  detectPaymentReceiptFactUpdate,
  runDeskCanvasHalfStepCheck,
  type SilanDeskRuntimeBundle,
} from "./SilanDeskRuntime.ts";
import {
  DESK_ROOT_ID,
  ensureSeededAndLoadProjection,
  mapMindErr,
  readCanvasState,
  readMemories,
  renderCanvasMarkdown,
  writeCanvasState,
  writeProjection,
  type PersistedDeskProjection,
} from "./SilanDeskStorage.ts";
import type {
  SilanDeskCanvasRequest,
  SilanDeskCanvasUpdateResult,
  SilanDeskError,
  SilanDeskHalfStepGuardSummary,
  SilanDeskMemoryRequest,
} from "./SilanDeskTypes.ts";
import type { SilanCanvasDocument, SilanMemoryEntry } from "./silanStreamBridge.ts";

function omitHalfStepNote(doc: SilanCanvasDocument): SilanCanvasDocument {
  const { halfStepNote: _omitted, ...rest } = doc;
  return rest;
}

export const applyDeskCanvasUpdate = Effect.fn("SilanDeskMutations.applyCanvasUpdate")(function* (
  mind: SilanMind["Service"],
  runtime: SilanDeskRuntimeBundle,
  input: SilanDeskCanvasRequest,
  nowMs: number,
): Effect.fn.Return<SilanDeskCanvasUpdateResult, SilanDeskError> {
  const projection = yield* ensureSeededAndLoadProjection(mind, nowMs);
  runtime.syncWorldProjection(projection);
  const prevDoc = yield* readCanvasState(mind);
  const topicId = input.topicId?.trim() || projection.activeTopicId;

  const trimmedDraft =
    input.draftParagraph !== undefined && input.draftParagraph.trim().length > 0
      ? input.draftParagraph.trim()
      : undefined;
  const trimmedExcerpt =
    input.ingestedExcerpt !== undefined && input.ingestedExcerpt.trim().length > 0
      ? input.ingestedExcerpt.trim()
      : undefined;

  let ingestedSourceId: string | undefined;
  let nextTrackedSources = projection.trackedSourceIds;
  if (trimmedExcerpt !== undefined) {
    const savedExtract = yield* mapMindErr("recordCanvasIngestedExcerpt")(
      mind.recordSource({
        kind: "data_extract",
        title: "案头稿纸关联新入库摘录",
        content: trimmedExcerpt,
        author: "user",
        accessTier: "local_only",
        matterId: topicId,
        atMs: nowMs,
      }),
    );
    ingestedSourceId = savedExtract.sourceId;
    nextTrackedSources = [...nextTrackedSources, savedExtract.sourceId];
  }

  const normalizedHalfStep =
    input.halfStepNote !== undefined
      ? input.halfStepNote.status === "pending" && input.halfStepNote.glancePassCount >= 2
        ? { ...input.halfStepNote, status: "archived" as const }
        : input.halfStepNote
      : prevDoc.halfStepNote;

  let nextDoc: SilanCanvasDocument = {
    ...prevDoc,
    ...(input.revision !== undefined ? { revision: input.revision } : {}),
    ...(trimmedDraft !== undefined ? { closingParagraph: trimmedDraft } : {}),
    ...(normalizedHalfStep !== undefined ? { halfStepNote: normalizedHalfStep } : {}),
  };

  let nextMarginProposalId = projection.marginProposalId;
  let halfStepGuard: SilanDeskHalfStepGuardSummary | undefined;

  if (trimmedDraft !== undefined || trimmedExcerpt !== undefined) {
    yield* writeCanvasState(mind, nextDoc, topicId, "user", nowMs);
    const checkResult = yield* runDeskCanvasHalfStepCheck({
      runtime,
      docId: nextDoc.id,
      blockId: "closing",
      blockText: nextDoc.closingParagraph,
      topicId,
      kind: trimmedExcerpt !== undefined ? "new_file_ingested" : "major_block_saved",
      ingestedSourceId,
      ingestedExcerpt: trimmedExcerpt,
      extraSystemHeader: input.extraSystemHeader,
      toolSchemaBytes: input.toolSchemaBytes,
      nowMs,
    });
    halfStepGuard = checkResult.guardSummary;

    if (input.halfStepNote === undefined) {
      if (checkResult.halfStepNote !== undefined) {
        nextDoc = { ...nextDoc, halfStepNote: checkResult.halfStepNote };
        nextMarginProposalId = checkResult.marginProposalId;
      } else if (checkResult.guardSummary.status !== "skipped_duplicate_gap") {
        nextDoc = omitHalfStepNote(nextDoc);
        nextMarginProposalId = null;
      }
    }
  }

  const relPath = `${nextDoc.id}.md`;
  if (input.revision !== undefined && input.revision.status !== prevDoc.revision.status) {
    if (input.revision.status === "reverted") {
      yield* mind.undoFileSnapshot({ rootId: DESK_ROOT_ID, relPath, atMs: nowMs }).pipe(
        Effect.catchTags({
          SilanMindNotFoundError: () =>
            mind.snapshotAndWriteFile({
              rootId: DESK_ROOT_ID,
              relPath,
              content: renderCanvasMarkdown(nextDoc),
              allowExternalOverwrite: true,
              atMs: nowMs,
            }),
        }),
        mapMindErr("undoCanvasFileSnapshot"),
      );
      yield* mapMindErr("recordUndoAmbient")(
        mind.recordAmbientEvent({
          kind: "canvas_undo_patch",
          matterId: topicId,
          blockId: input.revision.id,
          detailText: input.revision.deletedText,
          atMs: nowMs,
        }),
      );
      yield* runtime.evolutionGate
        .recordCapabilityOutcome({
          model: projection.selectedModel,
          harness: "silan-desk",
          action: "concise_editorial_polish",
          turnNumber: Math.max(1, projection.turnCounter),
          signal: "user_rejected",
          succeeded: false,
          atMs: nowMs,
        })
        .pipe(Effect.ignore);
    } else {
      yield* mapMindErr("writeRetainedFileSnapshot")(
        mind.snapshotAndWriteFile({
          rootId: DESK_ROOT_ID,
          relPath,
          content: renderCanvasMarkdown(nextDoc),
          allowExternalOverwrite: true,
          atMs: nowMs,
        }),
      );
      yield* mapMindErr("recordAcceptAmbient")(
        mind.recordAmbientEvent({
          kind: "canvas_accept_patch",
          matterId: topicId,
          blockId: input.revision.id,
          detailText: input.revision.insertedText,
          atMs: nowMs,
        }),
      );
      yield* runtime.evolutionGate
        .recordCapabilityOutcome({
          model: projection.selectedModel,
          harness: "silan-desk",
          action: "concise_editorial_polish",
          turnNumber: Math.max(1, projection.turnCounter),
          signal: "user_adopted",
          succeeded: true,
          atMs: nowMs,
        })
        .pipe(Effect.ignore);
    }
  } else if (trimmedDraft !== undefined) {
    yield* mapMindErr("writeDraftParagraphSnapshot")(
      mind.snapshotAndWriteFile({
        rootId: DESK_ROOT_ID,
        relPath,
        content: renderCanvasMarkdown(nextDoc),
        allowExternalOverwrite: true,
        atMs: nowMs,
      }),
    );
  }

  if (
    input.halfStepNote !== undefined &&
    nextMarginProposalId !== null &&
    normalizedHalfStep !== undefined
  ) {
    if (normalizedHalfStep.status === "kept" && prevDoc.halfStepNote?.status !== "kept") {
      yield* runtime.halfStepEngine.acceptProposal(nextMarginProposalId, nowMs).pipe(Effect.ignore);
      yield* mapMindErr("writeHalfStepKeptSnapshot")(
        mind.snapshotAndWriteFile({
          rootId: DESK_ROOT_ID,
          relPath,
          content: renderCanvasMarkdown(nextDoc),
          allowExternalOverwrite: true,
          atMs: nowMs,
        }),
      );
    } else if (
      normalizedHalfStep.glancePassCount > (prevDoc.halfStepNote?.glancePassCount ?? 0) ||
      normalizedHalfStep.status === "archived" ||
      normalizedHalfStep.status === "reverted"
    ) {
      yield* runtime.halfStepEngine
        .glancePassProposal(nextMarginProposalId, nowMs)
        .pipe(Effect.ignore);
    }
  }

  yield* writeCanvasState(mind, nextDoc, topicId, "user", nowMs);
  const nextProjection: PersistedDeskProjection = {
    ...projection,
    trackedSourceIds: nextTrackedSources,
    marginProposalId: nextMarginProposalId,
    lastActiveAtMs: nowMs,
  };
  runtime.syncWorldProjection(nextProjection);
  yield* writeProjection(mind, nextProjection, nowMs);

  return {
    ok: true as const,
    canvasDocument: nextDoc,
    ...(halfStepGuard !== undefined ? { halfStepGuard } : {}),
  };
});

export const applyDeskMemoryMutation = Effect.fn("SilanDeskMutations.applyMemoryMutation")(
  function* (
    mind: SilanMind["Service"],
    runtime: SilanDeskRuntimeBundle,
    input: SilanDeskMemoryRequest,
    nowMs: number,
  ): Effect.fn.Return<
    { readonly ok: true; readonly memories: readonly SilanMemoryEntry[] },
    SilanDeskError
  > {
    const projection = yield* ensureSeededAndLoadProjection(mind, nowMs);
    let nextMemoryFrom = projection.memoryFromById;
    let nextTrackedSources = projection.trackedSourceIds;
    let nextWorldFacts = projection.worldFacts;

    if (input.action === "delete") {
      yield* mind
        .invalidateBelief(input.memoryId.trim(), nowMs)
        .pipe(
          Effect.catchTags({ SilanMindNotFoundError: () => Effect.void }),
          mapMindErr("deleteMemory"),
        );
    } else {
      const sentence = input.sentence.trim();
      const isReceiptFact = detectPaymentReceiptFactUpdate(sentence);
      const utteranceSource = yield* mapMindErr("amendMemorySource")(
        mind.recordSource({
          kind: isReceiptFact ? "receipt" : "utterance",
          title: isReceiptFact ? "记忆页收款事实更新" : "记忆页随口补充",
          content: sentence,
          author: "user",
          accessTier: "local_only",
          atMs: nowMs,
        }),
      );
      const belief = yield* mapMindErr("amendMemoryBelief")(
        mind.recordBelief({
          text: sentence,
          tier: "stated",
          scope: "global",
          writtenByActor: "user",
          sourceIds: [utteranceSource.sourceId],
          atMs: nowMs,
        }),
      );
      yield* mapMindErr("amendMemoryAmbient")(
        mind.recordAmbientEvent({
          kind: "stated_override",
          detailText: sentence,
          atMs: nowMs,
        }),
      );
      if (isReceiptFact) {
        nextWorldFacts = {
          secondInstallmentPaid: true,
          latestReceiptNote: sentence,
          updatedAtMs: nowMs,
        };
      }
      nextMemoryFrom = { ...nextMemoryFrom, [belief.beliefId]: "刚刚" };
      nextTrackedSources = [...nextTrackedSources, utteranceSource.sourceId];
    }

    const updatedProjection: PersistedDeskProjection = {
      ...projection,
      memoryFromById: nextMemoryFrom,
      trackedSourceIds: nextTrackedSources,
      worldFacts: nextWorldFacts,
      lastActiveAtMs: nowMs,
    };
    runtime.syncWorldProjection(updatedProjection);
    yield* writeProjection(mind, updatedProjection, nowMs);
    const memories = yield* readMemories(mind, nextMemoryFrom);
    return { ok: true as const, memories };
  },
);

export const applyTrackedSourceAndBelief = Effect.fn(
  "SilanDeskMutations.applyTrackedSourceAndBelief",
)(function* (
  mind: SilanMind["Service"],
  input: {
    readonly sourceTitle: string;
    readonly sourceContent: string;
    readonly beliefText: string;
    readonly childBeliefText?: string | undefined;
  },
  nowMs: number,
): Effect.fn.Return<
  {
    readonly source: SourceRecord;
    readonly belief: BeliefRecord;
    readonly childBelief?: BeliefRecord | undefined;
  },
  SilanDeskError
> {
  const projection = yield* ensureSeededAndLoadProjection(mind, nowMs);
  const source = yield* mapMindErr("recordTrackedSource")(
    mind.recordSource({
      kind: "data_extract",
      title: input.sourceTitle,
      content: input.sourceContent,
      author: "external",
      accessTier: "local_only",
      atMs: nowMs,
    }),
  );
  const belief = yield* mapMindErr("recordTrackedBelief")(
    mind.recordBelief({
      text: input.beliefText,
      tier: "inferred",
      scope: "global",
      writtenByActor: "model",
      sourceIds: [source.sourceId],
      atMs: nowMs,
    }),
  );
  const childBelief = input.childBeliefText
    ? yield* mapMindErr("recordTrackedChildBelief")(
        mind.recordBelief({
          text: input.childBeliefText,
          tier: "inferred",
          scope: "global",
          writtenByActor: "model",
          parentBeliefIds: [belief.beliefId],
          atMs: nowMs,
        }),
      )
    : undefined;

  yield* writeProjection(
    mind,
    {
      ...projection,
      memoryFromById: {
        ...projection.memoryFromById,
        [belief.beliefId]: input.sourceTitle,
        ...(childBelief ? { [childBelief.beliefId]: `${input.sourceTitle} · 推导` } : {}),
      },
      trackedSourceIds: [...projection.trackedSourceIds, source.sourceId],
      lastActiveAtMs: nowMs,
    },
    nowMs,
  );
  return { source, belief, ...(childBelief ? { childBelief } : {}) };
});
