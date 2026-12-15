import { make as makeSilanMind, type BeliefRecord, type SourceRecord } from "@silan/mind";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { ServerConfig } from "../ports/HostPort.ts";
import { importLegacyStateDetailed } from "./LegacyStateImporter.ts";
import type { SilanDeskDriverConfig } from "./SilanDeskControls.ts";
import {
  applyDeskCanvasUpdate,
  applyDeskMemoryMutation,
  applyTrackedSourceAndBelief,
} from "./SilanDeskMutations.ts";
import { applyDeskPulseAction } from "./SilanDeskPulse.ts";
import { generateDeskTurnResponse } from "./SilanDeskResponder.ts";
import {
  detectPaymentReceiptFactUpdate,
  ensureProjectionSlipsHydrated,
  makeDeskRuntimeBundle,
} from "./SilanDeskRuntime.ts";
import {
  DESK_ROOT_ID,
  buildOfflineReturnSummary,
  buildTurnSseFrames,
  ensureSeededAndLoadProjection,
  mapMindErr,
  readCanvasState,
  readMemories,
  renderCanvasMarkdown,
  writeCanvasState,
  writeProjection,
  type PersistedDeskProjection,
} from "./SilanDeskStorage.ts";
import {
  SilanDeskValidationError,
  type SilanDeskBootstrapPayload,
  type SilanDeskCanvasRequest,
  type SilanDeskCanvasUpdateResult,
  type SilanDeskError,
  type SilanDeskImportLegacyRequest,
  type SilanDeskLegacyImportResult,
  type SilanDeskMemoryRequest,
  type SilanDeskPulseRequest,
  type SilanDeskPulseResult,
  type SilanDeskTurnRequest,
  type SilanDeskTurnSseEvent,
} from "./SilanDeskTypes.ts";
import {
  DEFAULT_SILAN_TOPICS,
  extractBareUrlBookmark,
  type SilanMemoryEntry,
  type SilanStreamTurnItem,
  type SilanTopicItem,
} from "./silanStreamBridge.ts";

function resolveDriverConfigFromEnv(): SilanDeskDriverConfig | undefined {
  const baseUrl = process.env.SILAN_DESK_DRIVER_BASE_URL?.trim();
  if (!baseUrl) return undefined;
  const providerRaw = process.env.SILAN_DESK_DRIVER_PROVIDER?.trim().toLowerCase();
  const provider = providerRaw === "anthropic" ? "anthropic" : "openai";
  const apiKey = process.env.SILAN_DESK_DRIVER_API_KEY?.trim();
  const model = process.env.SILAN_DESK_DRIVER_MODEL?.trim();
  return {
    provider,
    baseUrl,
    ...(apiKey ? { apiKey } : {}),
    ...(model ? { model } : {}),
  };
}

export class SilanDeskService extends Context.Service<
  SilanDeskService,
  {
    readonly bootstrap: (input?: {
      readonly topicId?: string | undefined;
    }) => Effect.Effect<SilanDeskBootstrapPayload, SilanDeskError>;
    readonly prepareTurnStream: (
      input: SilanDeskTurnRequest,
    ) => Effect.Effect<Stream.Stream<SilanDeskTurnSseEvent, SilanDeskError>, SilanDeskError>;
    readonly updateCanvas: (
      input: SilanDeskCanvasRequest,
    ) => Effect.Effect<SilanDeskCanvasUpdateResult, SilanDeskError>;
    readonly pulse: (
      input: SilanDeskPulseRequest,
    ) => Effect.Effect<SilanDeskPulseResult, SilanDeskError>;
    readonly mutateMemory: (
      input: SilanDeskMemoryRequest,
    ) => Effect.Effect<
      { readonly ok: true; readonly memories: readonly SilanMemoryEntry[] },
      SilanDeskError
    >;
    readonly importLegacy: (
      input: SilanDeskImportLegacyRequest,
    ) => Effect.Effect<SilanDeskLegacyImportResult, SilanDeskError>;
    readonly getBelief: (beliefId: string) => Effect.Effect<BeliefRecord, SilanDeskError>;
    readonly recordTrackedSourceAndBelief: (input: {
      readonly sourceTitle: string;
      readonly sourceContent: string;
      readonly beliefText: string;
      readonly childBeliefText?: string | undefined;
    }) => Effect.Effect<
      {
        readonly source: SourceRecord;
        readonly belief: BeliefRecord;
        readonly childBelief?: BeliefRecord | undefined;
      },
      SilanDeskError
    >;
  }
>()("t3/silan/desk/SilanDeskService") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const layerScope = yield* Scope.Scope;

  const mindDbPath = path.join(config.stateDir, "silan-desk-mind.sqlite");
  const runtimeDbPath = path.join(config.stateDir, "silan-desk-runtime.sqlite");
  const outletDbPath = path.join(config.stateDir, "silan-desk-outlet.sqlite");
  const deskFilesDir = path.join(config.stateDir, "silan-desk-files");

  // Opening the desk databases is deferred to the first desk call, so a cold
  // server never writes silan-desk-* files. Finalizers still land in the
  // layer's own scope and close the SQLite handles on shutdown.
  const resources = yield* Effect.cached(
    Effect.provideService(
      Effect.gen(function* () {
        yield* fs.makeDirectory(deskFilesDir, { recursive: true });
        const mind = yield* makeSilanMind({
          dbPath: mindDbPath,
          roots: { [DESK_ROOT_ID]: deskFilesDir },
        });
        const runtime = yield* makeDeskRuntimeBundle({
          mind,
          runtimeDbPath,
          outletDbPath,
        });
        return { mind, runtime };
      }).pipe(Effect.orDie),
      Scope.Scope,
      layerScope,
    ),
  );

  const lock = yield* Semaphore.make(1);
  const driverConfig = resolveDriverConfigFromEnv();
  let activeDriverFiber: Fiber.Fiber<unknown, unknown> | null = null;

  const interruptPreviousTurn: Effect.Effect<void> = Effect.suspend(() => {
    const current = activeDriverFiber;
    activeDriverFiber = null;
    return current !== null ? Fiber.interrupt(current).pipe(Effect.asVoid) : Effect.void;
  });
  const trackDriverFiber = (fiber: Fiber.Fiber<unknown, unknown>) => {
    activeDriverFiber = fiber;
  };

  const bootstrap = Effect.fn("SilanDeskService.bootstrap")(function* (input?: {
    readonly topicId?: string | undefined;
  }): Effect.fn.Return<SilanDeskBootstrapPayload, SilanDeskError> {
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const { mind, runtime } = yield* resources;
        const nowMs = yield* Clock.currentTimeMillis;
        const seeded = yield* ensureSeededAndLoadProjection(mind, nowMs);
        let projection = yield* ensureProjectionSlipsHydrated(runtime, mind, seeded, nowMs);
        const offlineReturnSummary = buildOfflineReturnSummary(projection.lastActiveAtMs, nowMs);

        const requestedTopicId = input?.topicId?.trim();
        if (
          requestedTopicId &&
          requestedTopicId !== projection.activeTopicId &&
          projection.topics.some((t) => t.id === requestedTopicId)
        ) {
          projection = { ...projection, activeTopicId: requestedTopicId, lastActiveAtMs: nowMs };
          yield* writeProjection(mind, projection, nowMs);
        }

        const canvasDocument = yield* readCanvasState(mind);
        const memories = yield* readMemories(mind, projection.memoryFromById);
        const turns =
          projection.turnsByTopic[projection.activeTopicId] ??
          projection.turnsByTopic[DEFAULT_SILAN_TOPICS[0]?.id ?? "brand-reading"] ??
          [];

        return {
          version: "1.2.1",
          activeTopicId: projection.activeTopicId,
          selectedModel: projection.selectedModel,
          models: projection.models,
          topics: projection.topics,
          turns,
          canvasDocument,
          memories,
          offlineReturnSummary,
        } satisfies SilanDeskBootstrapPayload;
      }),
    );
  });

  const prepareTurnStream = Effect.fn("SilanDeskService.prepareTurnStream")(function* (
    input: SilanDeskTurnRequest,
  ): Effect.fn.Return<Stream.Stream<SilanDeskTurnSseEvent, SilanDeskError>, SilanDeskError> {
    const trimmedText = input.text.trim();
    const cleanFiles = (input.files ?? []).map((f) => f.trim()).filter((f) => f.length > 0);
    if (trimmedText.length === 0 && cleanFiles.length === 0) {
      return yield* new SilanDeskValidationError({ field: "text" });
    }

    const events = yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const { mind, runtime } = yield* resources;
        const nowMs = yield* Clock.currentTimeMillis;
        const seeded = yield* ensureSeededAndLoadProjection(mind, nowMs);
        const projection = yield* ensureProjectionSlipsHydrated(runtime, mind, seeded, nowMs);
        const currentCanvas = yield* readCanvasState(mind);

        const requestedTopicId = input.topicId?.trim();
        let nextTopics = projection.topics;
        let targetTopicId = projection.activeTopicId;
        if (requestedTopicId && requestedTopicId.length > 0) {
          targetTopicId = requestedTopicId;
          if (!projection.topics.some((t) => t.id === requestedTopicId)) {
            const newTopic: SilanTopicItem = {
              id: requestedTopicId,
              title: requestedTopicId,
              opensCanvas: false,
            };
            nextTopics = [...projection.topics, newTopic];
            yield* mapMindErr("upsertNewTopicMatter")(
              mind.upsertMatter({
                matterId: newTopic.id,
                title: newTopic.title,
                goal: newTopic.title,
                actor: "user",
                status: "active",
                atMs: nowMs,
              }),
            );
          }
        }
        const topicMeta =
          nextTopics.find((t) => t.id === targetTopicId) ??
          ({ id: targetTopicId, title: targetTopicId } satisfies SilanTopicItem);
        const selectedModel = input.model?.trim() || projection.selectedModel;
        const nextTurnSeq = projection.turnCounter + 1;
        const turnId = `turn-${nextTurnSeq}`;
        const userBookmark = trimmedText.length > 0 ? extractBareUrlBookmark(trimmedText) : null;
        const isReceiptUtterance =
          userBookmark === null && detectPaymentReceiptFactUpdate(trimmedText);

        const recordedUserSource =
          userBookmark !== null
            ? yield* mapMindErr("recordTurnLinkSource")(
                mind.recordSource({
                  kind: "link",
                  title: userBookmark.title,
                  content: trimmedText,
                  author: "user",
                  accessTier: "cloud_ok",
                  ...(userBookmark.url !== undefined ? { uri: userBookmark.url } : {}),
                  matterId: targetTopicId,
                  atMs: nowMs,
                }),
              )
            : yield* mapMindErr("recordTurnUtteranceSource")(
                mind.recordSource({
                  kind: isReceiptUtterance ? "receipt" : "utterance",
                  title: isReceiptUtterance ? `款项入账回执 · ${turnId}` : `对话原话 · ${turnId}`,
                  content: trimmedText.length > 0 ? trimmedText : cleanFiles.join(", "),
                  author: "user",
                  accessTier: "local_only",
                  matterId: targetTopicId,
                  atMs: nowMs,
                }),
              );

        yield* mapMindErr("recordTurnAmbientEvent")(
          mind.recordAmbientEvent({
            kind:
              userBookmark !== null
                ? "link_drop"
                : isReceiptUtterance
                  ? "stated_override"
                  : "file_view",
            matterId: targetTopicId,
            detailText: trimmedText.length > 0 ? trimmedText : cleanFiles.join(", "),
            atMs: nowMs,
          }),
        );

        const generated = yield* generateDeskTurnResponse({
          mind,
          runtime,
          turnId,
          turnNumber: nextTurnSeq,
          topicId: targetTopicId,
          topicTitle: topicMeta.title,
          rawText: trimmedText,
          selectedModel,
          userBookmark,
          currentCanvas,
          worldFacts: projection.worldFacts,
          commandSourceId: recordedUserSource.sourceId,
          trackedSourceIds: projection.trackedSourceIds,
          nowMs,
          driverConfig,
          interruptPreviousTurn,
          trackDriverFiber,
        });

        if (generated.updatedCanvas !== null) {
          yield* mapMindErr("turnCanvasSnapshot")(
            mind.snapshotAndWriteFile({
              rootId: DESK_ROOT_ID,
              relPath: `${generated.updatedCanvas.id}.md`,
              content: renderCanvasMarkdown(generated.updatedCanvas),
              allowExternalOverwrite: true,
              atMs: nowMs,
            }),
          );
          yield* writeCanvasState(mind, generated.updatedCanvas, targetTopicId, "model", nowMs);
        }

        const completedTurn: SilanStreamTurnItem = {
          id: turnId,
          ...(userBookmark !== null
            ? { userBookmark }
            : trimmedText.length > 0
              ? { userText: trimmedText }
              : {}),
          ...(cleanFiles.length > 0 ? { userFiles: cleanFiles } : {}),
          openuiLang: generated.openuiLang,
          turnInput: generated.turnInput,
        };

        const existingTurns = projection.turnsByTopic[targetTopicId] ?? [];
        const nextMemoryFrom = generated.addedMemoryBelief
          ? {
              ...projection.memoryFromById,
              [generated.addedMemoryBelief.beliefId]: generated.addedMemoryBelief.fromLabel,
            }
          : projection.memoryFromById;
        const nextPulseSlips = generated.stagedPulseSlip
          ? {
              ...projection.pulseSlipsById,
              [generated.stagedPulseSlip.slipId]: generated.stagedPulseSlip,
            }
          : projection.pulseSlipsById;

        const nextProjection: PersistedDeskProjection = {
          ...projection,
          activeTopicId: targetTopicId,
          selectedModel,
          topics: nextTopics,
          turnsByTopic: {
            ...projection.turnsByTopic,
            [targetTopicId]: [...existingTurns, completedTurn],
          },
          memoryFromById: nextMemoryFrom,
          trackedSourceIds: [
            ...projection.trackedSourceIds,
            recordedUserSource.sourceId,
            ...generated.addedSourceIds,
          ],
          pulseSlipsById: nextPulseSlips,
          worldFacts: generated.updatedWorldFacts ?? projection.worldFacts,
          turnCounter: nextTurnSeq,
          lastActiveAtMs: nowMs,
        };
        runtime.syncWorldProjection(nextProjection);
        yield* writeProjection(mind, nextProjection, nowMs);

        const updatedMemories = generated.memoriesChanged
          ? yield* readMemories(mind, nextProjection.memoryFromById)
          : null;
        return buildTurnSseFrames({
          turnId,
          completedTurn,
          openuiLang: generated.openuiLang,
          updatedCanvas: generated.updatedCanvas,
          updatedMemories,
        });
      }),
    );

    return Stream.fromIterable(events);
  });

  const updateCanvas = Effect.fn("SilanDeskService.updateCanvas")(function* (
    input: SilanDeskCanvasRequest,
  ): Effect.fn.Return<SilanDeskCanvasUpdateResult, SilanDeskError> {
    const hasDraft = input.draftParagraph !== undefined && input.draftParagraph.trim().length > 0;
    const hasIngested =
      input.ingestedExcerpt !== undefined && input.ingestedExcerpt.trim().length > 0;
    if (
      input.revision === undefined &&
      input.halfStepNote === undefined &&
      !hasDraft &&
      !hasIngested
    ) {
      return yield* new SilanDeskValidationError({ field: "revisionOrHalfStepNote" });
    }
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const { mind, runtime } = yield* resources;
        const nowMs = yield* Clock.currentTimeMillis;
        return yield* applyDeskCanvasUpdate(mind, runtime, input, nowMs);
      }),
    );
  });

  const pulse = Effect.fn("SilanDeskService.pulse")(function* (
    input: SilanDeskPulseRequest,
  ): Effect.fn.Return<SilanDeskPulseResult, SilanDeskError> {
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const { mind, runtime } = yield* resources;
        const nowMs = yield* Clock.currentTimeMillis;
        return yield* applyDeskPulseAction(runtime, mind, input, nowMs);
      }),
    );
  });

  const mutateMemory = Effect.fn("SilanDeskService.mutateMemory")(function* (
    input: SilanDeskMemoryRequest,
  ): Effect.fn.Return<
    { readonly ok: true; readonly memories: readonly SilanMemoryEntry[] },
    SilanDeskError
  > {
    if (input.action === "delete" && input.memoryId.trim().length === 0) {
      return yield* new SilanDeskValidationError({ field: "memoryId" });
    }
    if (input.action === "amend" && input.sentence.trim().length === 0) {
      return yield* new SilanDeskValidationError({ field: "sentence" });
    }
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const { mind, runtime } = yield* resources;
        const nowMs = yield* Clock.currentTimeMillis;
        return yield* applyDeskMemoryMutation(mind, runtime, input, nowMs);
      }),
    );
  });

  const importLegacy = Effect.fn("SilanDeskService.importLegacy")(function* (
    input: SilanDeskImportLegacyRequest,
  ): Effect.fn.Return<SilanDeskLegacyImportResult, SilanDeskError> {
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const { mind } = yield* resources;
        const nowMs = yield* Clock.currentTimeMillis;
        const projection = yield* ensureSeededAndLoadProjection(mind, nowMs);
        const detailed = yield* importLegacyStateDetailed(mind, input.sqlitePath);

        const nextMemoryFrom: Record<string, string> = { ...projection.memoryFromById };
        for (const beliefId of detailed.importedBeliefIds) {
          nextMemoryFrom[beliefId] = "旧库迁入";
        }
        yield* writeProjection(
          mind,
          {
            ...projection,
            memoryFromById: nextMemoryFrom,
            trackedSourceIds: [...projection.trackedSourceIds, ...detailed.importedSourceIds],
            lastActiveAtMs: nowMs,
          },
          nowMs,
        );
        return detailed.result;
      }),
    );
  });

  const getBelief = Effect.fn("SilanDeskService.getBelief")(function* (
    beliefId: string,
  ): Effect.fn.Return<BeliefRecord, SilanDeskError> {
    const { mind } = yield* resources;
    return yield* mapMindErr("getBelief")(mind.getBelief(beliefId));
  });

  const recordTrackedSourceAndBelief = Effect.fn("SilanDeskService.recordTrackedSourceAndBelief")(
    function* (input: {
      readonly sourceTitle: string;
      readonly sourceContent: string;
      readonly beliefText: string;
      readonly childBeliefText?: string | undefined;
    }): Effect.fn.Return<
      {
        readonly source: SourceRecord;
        readonly belief: BeliefRecord;
        readonly childBelief?: BeliefRecord | undefined;
      },
      SilanDeskError
    > {
      return yield* lock.withPermits(1)(
        Effect.gen(function* () {
          const { mind } = yield* resources;
          const nowMs = yield* Clock.currentTimeMillis;
          return yield* applyTrackedSourceAndBelief(mind, input, nowMs);
        }),
      );
    },
  );

  return SilanDeskService.of({
    bootstrap,
    prepareTurnStream,
    updateCanvas,
    pulse,
    mutateMemory,
    importLegacy,
    getBelief,
    recordTrackedSourceAndBelief,
  });
});

export const layer = Layer.effect(SilanDeskService, make);
