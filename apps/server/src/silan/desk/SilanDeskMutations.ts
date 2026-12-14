import type { SilanMind } from "@silan/mind";
import * as Effect from "effect/Effect";

import type { SilanCanvasDocument, SilanMemoryEntry } from "./silanStreamBridge.ts";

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
  SilanDeskError,
  SilanDeskMemoryRequest,
} from "./SilanDeskTypes.ts";

export const applyDeskCanvasUpdate = Effect.fn("SilanDeskMutations.applyCanvasUpdate")(function* (
  mind: SilanMind["Service"],
  input: SilanDeskCanvasRequest,
  nowMs: number,
): Effect.fn.Return<
  { readonly ok: true; readonly canvasDocument: SilanCanvasDocument },
  SilanDeskError
> {
  const projection = yield* ensureSeededAndLoadProjection(mind, nowMs);
  const prevDoc = yield* readCanvasState(mind);
  const topicId = input.topicId?.trim() || projection.activeTopicId;

  const normalizedHalfStep =
    input.halfStepNote !== undefined
      ? input.halfStepNote.status === "pending" && input.halfStepNote.glancePassCount >= 2
        ? { ...input.halfStepNote, status: "archived" as const }
        : input.halfStepNote
      : prevDoc.halfStepNote;

  const nextDoc: SilanCanvasDocument = {
    ...prevDoc,
    ...(input.revision !== undefined ? { revision: input.revision } : {}),
    ...(normalizedHalfStep !== undefined ? { halfStepNote: normalizedHalfStep } : {}),
  };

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
    }
  }

  if (
    input.halfStepNote !== undefined &&
    projection.marginProposalId !== null &&
    normalizedHalfStep !== undefined
  ) {
    if (normalizedHalfStep.status === "kept" && prevDoc.halfStepNote?.status !== "kept") {
      yield* mind.acceptMarginProposal(projection.marginProposalId, nowMs).pipe(Effect.ignore);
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
      yield* mind.ignoreMarginProposal(projection.marginProposalId, nowMs).pipe(Effect.ignore);
    }
  }

  yield* writeCanvasState(mind, nextDoc, topicId, "user", nowMs);
  yield* writeProjection(mind, { ...projection, lastActiveAtMs: nowMs }, nowMs);
  return { ok: true as const, canvasDocument: nextDoc };
});

export const applyDeskMemoryMutation = Effect.fn("SilanDeskMutations.applyMemoryMutation")(
  function* (
    mind: SilanMind["Service"],
    input: SilanDeskMemoryRequest,
    nowMs: number,
  ): Effect.fn.Return<
    { readonly ok: true; readonly memories: readonly SilanMemoryEntry[] },
    SilanDeskError
  > {
    const projection = yield* ensureSeededAndLoadProjection(mind, nowMs);
    let nextMemoryFrom = projection.memoryFromById;
    let nextTrackedSources = projection.trackedSourceIds;

    if (input.action === "delete") {
      yield* mind
        .invalidateBelief(input.memoryId.trim(), nowMs)
        .pipe(
          Effect.catchTags({ SilanMindNotFoundError: () => Effect.void }),
          mapMindErr("deleteMemory"),
        );
    } else {
      const sentence = input.sentence.trim();
      const utteranceSource = yield* mapMindErr("amendMemorySource")(
        mind.recordSource({
          kind: "utterance",
          title: "记忆页随口补充",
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
      nextMemoryFrom = { ...nextMemoryFrom, [belief.beliefId]: "刚刚" };
      nextTrackedSources = [...nextTrackedSources, utteranceSource.sourceId];
    }

    const updatedProjection: PersistedDeskProjection = {
      ...projection,
      memoryFromById: nextMemoryFrom,
      trackedSourceIds: nextTrackedSources,
      lastActiveAtMs: nowMs,
    };
    yield* writeProjection(mind, updatedProjection, nowMs);
    const memories = yield* readMemories(mind, nextMemoryFrom);
    return { ok: true as const, memories };
  },
);
