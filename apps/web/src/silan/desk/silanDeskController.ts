import type {
  SilanHalfStepMarginNote,
  SilanMemoryEntry,
  SilanReversibleRevision,
  SilanStreamTurnItem,
  SilanToneMode,
  SilanTopicItem,
} from "@silan/stream";

import {
  compileLocalFallbackTurnLang,
  compileQueuedControlTurnLang,
  fetchDeskBootstrap,
  isControlCommandText,
  postDeskCanvasSync,
  postDeskMemorySync,
  postDeskPulseAction,
  streamDeskTurn,
  type SilanDeskCanvasSyncRequest,
  type SilanDeskMemorySyncRequest,
  type SilanDeskPulseAction,
  type SilanDeskPulseRequest,
  type SilanDeskPulseResult,
  type SilanPendingControlCommand,
} from "./silanDeskClient";
import { applyTurnSseEventToList } from "./silanDeskSse";
import {
  computeDeskStatusBanner,
  formatDefaultDeskClock,
  loadCachedDeskSnapshot,
  loadPendingDeskControls,
  resolveDefaultDeskStorage,
  saveCachedDeskSnapshot,
  savePendingDeskControls,
  type SilanDeskConnectionState,
  type SilanDeskSnapshot,
  type SilanDeskStorage,
} from "./silanDeskStorage";

const SOURCE_JUST_NOW = "刚刚";
type SnapshotDraft = Omit<SilanDeskSnapshot, "statusBannerText">;

function turnContainsPulseSlip(turn: SilanStreamTurnItem, slipId: string): boolean {
  if (turn.turnInput?.pulseSlip?.slipId === slipId) return true;
  if (
    turn.turnInput?.cards?.some(
      (card) => card.kind === "ProjectPulseSlip" && card.slipId === slipId,
    )
  ) {
    return true;
  }
  if (typeof turn.openuiLang === "string" && turn.openuiLang.includes(slipId)) return true;
  return false;
}

function mergeServerTurnUpdate(
  turns: readonly SilanStreamTurnItem[],
  serverResult: Pick<Extract<SilanDeskPulseResult, { readonly status: "ok" }>, "turns" | "turn">,
): readonly SilanStreamTurnItem[] | undefined {
  if (serverResult.turns) return serverResult.turns;
  const updated = serverResult.turn;
  if (!updated) return undefined;
  let replaced = false;
  const next = turns.map((item) => {
    if (item.id === updated.id) {
      replaced = true;
      return updated;
    }
    return item;
  });
  return replaced ? next : [...next, updated];
}

function bumpStalePulseTurnRevision(
  turns: readonly SilanStreamTurnItem[],
  slipId: string,
  nextSeq: () => number,
): readonly SilanStreamTurnItem[] {
  const hasExactMatch = turns.some((turn) => turnContainsPulseSlip(turn, slipId));
  return turns.map((turn) => {
    const matches = hasExactMatch
      ? turnContainsPulseSlip(turn, slipId)
      : turn.turnInput?.pulseSlip !== undefined ||
        (typeof turn.openuiLang === "string" && turn.openuiLang.includes("ProjectPulseSlip"));
    if (!matches) return turn;
    const baseId = turn.id.replace(/:pulse-rev-\d+$/u, "");
    return {
      ...turn,
      id: `${baseId}:pulse-rev-${nextSeq()}`,
    };
  });
}

export interface SilanDeskControllerOptions {
  readonly fetchImpl?: typeof fetch | undefined;
  readonly storage?: SilanDeskStorage | null | undefined;
  readonly formatClockTime?: (() => string) | undefined;
}

export interface SilanDeskController {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => SilanDeskSnapshot;
  readonly start: () => void;
  readonly dispose: () => void;
  readonly reconnectNow: () => Promise<boolean>;
  readonly flushPendingControls: () => Promise<boolean>;
  readonly selectTopic: (topic: SilanTopicItem) => Promise<void>;
  readonly submitMessage: (
    rawText: string,
    model: string,
    files?: readonly string[],
  ) => Promise<void>;
  readonly updateCanvasRevision: (nextRevision: SilanReversibleRevision) => Promise<void>;
  readonly updateCanvasHalfStep: (nextNote: SilanHalfStepMarginNote) => Promise<void>;
  readonly deleteMemory: (memoryId: string) => Promise<void>;
  readonly amendMemory: (sentence: string) => Promise<void>;
  readonly submitSlipAction: (
    slipId: string,
    action: SilanDeskPulseAction,
    tone?: SilanToneMode,
  ) => Promise<boolean>;
  readonly dismissOfflineSummary: () => void;
}

export function createSilanDeskController(
  options?: SilanDeskControllerOptions,
): SilanDeskController {
  const storage = options?.storage === undefined ? resolveDefaultDeskStorage() : options.storage;
  const formatClock = options?.formatClockTime ?? formatDefaultDeskClock;
  const cached = loadCachedDeskSnapshot(storage);
  const initialQueue = loadPendingDeskControls(storage);

  let seq = 1;
  let canvasVersion = 0;
  let memoryVersion = 0;
  let turnAbort: AbortController | null = null;
  let bootstrapAbort: AbortController | null = null;
  let activeFlushPromise: Promise<boolean> | null = null;
  let removeWindowListeners: (() => void) | null = null;
  const slipTones = new Map<string, SilanToneMode>();
  const listeners = new Set<() => void>();

  const buildSnapshot = (draft: SnapshotDraft): SilanDeskSnapshot => ({
    ...draft,
    statusBannerText: computeDeskStatusBanner(draft),
  });

  let state: SilanDeskSnapshot = buildSnapshot({
    connectionState: "connecting",
    lastSyncedLabel: cached.lastSyncedLabel,
    offlineReturnSummary: cached.payload.offlineReturnSummary,
    stalePulseNotice: null,
    pendingControls: initialQueue,
    activeTopicId: cached.payload.activeTopicId,
    selectedModel: cached.payload.selectedModel,
    models: cached.payload.models,
    topics: cached.payload.topics,
    turns: cached.payload.turns,
    canvasDocument: cached.payload.canvasDocument,
    memories: cached.payload.memories,
  });

  const commit = (patch: Partial<SnapshotDraft>) => {
    state = buildSnapshot({
      connectionState: patch.connectionState ?? state.connectionState,
      lastSyncedLabel:
        patch.lastSyncedLabel !== undefined ? patch.lastSyncedLabel : state.lastSyncedLabel,
      offlineReturnSummary:
        patch.offlineReturnSummary !== undefined
          ? patch.offlineReturnSummary
          : state.offlineReturnSummary,
      stalePulseNotice:
        patch.stalePulseNotice !== undefined ? patch.stalePulseNotice : state.stalePulseNotice,
      pendingControls: patch.pendingControls ?? state.pendingControls,
      activeTopicId: patch.activeTopicId ?? state.activeTopicId,
      selectedModel: patch.selectedModel ?? state.selectedModel,
      models: patch.models ?? state.models,
      topics: patch.topics ?? state.topics,
      turns: patch.turns ?? state.turns,
      canvasDocument: patch.canvasDocument ?? state.canvasDocument,
      memories: patch.memories ?? state.memories,
    });
    for (const listener of listeners) listener();
  };

  const enqueueOfflineControl = (trimmed: string, model: string) => {
    const entry: SilanPendingControlCommand = {
      id: `ctrl-${seq++}`,
      topicId: state.activeTopicId,
      text: trimmed,
      model,
      queuedAt: formatClock(),
    };
    const nextQueue = [...state.pendingControls, entry];
    savePendingDeskControls(storage, nextQueue);
    return nextQueue;
  };

  const appendCompletedTurn = (
    userText: string,
    openuiLang: string,
    files: readonly string[],
    extraPatch?: Partial<SnapshotDraft>,
  ) => {
    const nextTurn: SilanStreamTurnItem = {
      id: `turn-done-${seq++}`,
      userText,
      ...(files.length > 0 ? { userFiles: files } : {}),
      openuiLang,
      isStreaming: false,
    };
    commit({ ...extraPatch, turns: [...state.turns, nextTurn] });
    saveCachedDeskSnapshot(storage, state, state.lastSyncedLabel);
  };

  const finalizeActiveTurn = (
    targetId: string,
    optionsPatch: {
      readonly connectionState?: SilanDeskConnectionState | undefined;
      readonly lastSyncedLabel?: string | null | undefined;
      readonly pendingControls?: readonly SilanPendingControlCommand[] | undefined;
      readonly overrideLang?: string | undefined;
      readonly fallbackLang?: string | undefined;
    } = {},
  ) => {
    commit({
      ...(optionsPatch.connectionState ? { connectionState: optionsPatch.connectionState } : {}),
      ...(optionsPatch.lastSyncedLabel !== undefined
        ? { lastSyncedLabel: optionsPatch.lastSyncedLabel }
        : {}),
      ...(optionsPatch.pendingControls ? { pendingControls: optionsPatch.pendingControls } : {}),
      turns: state.turns.map((turn) => {
        if (turn.id !== targetId) return turn;
        const resolvedLang =
          optionsPatch.overrideLang ?? turn.openuiLang ?? optionsPatch.fallbackLang;
        return {
          ...turn,
          ...(resolvedLang === undefined ? {} : { openuiLang: resolvedLang }),
          isStreaming: false,
          streamingStatus: undefined,
        };
      }),
    });
    saveCachedDeskSnapshot(storage, state, state.lastSyncedLabel);
  };

  const syncCanvasRequest = async (request: SilanDeskCanvasSyncRequest, version: number) => {
    const result = await postDeskCanvasSync(request, { fetchImpl: options?.fetchImpl });
    if (result.status === "offline") {
      commit({ connectionState: "offline" });
    } else if (result.status === "ok" && result.canvasDocument && version === canvasVersion) {
      const syncedAt = formatClock();
      commit({
        connectionState: "online",
        lastSyncedLabel: syncedAt,
        canvasDocument: result.canvasDocument,
      });
      saveCachedDeskSnapshot(storage, state, syncedAt);
    }
  };

  const syncMemoryRequest = async (request: SilanDeskMemorySyncRequest, version: number) => {
    const result = await postDeskMemorySync(request, { fetchImpl: options?.fetchImpl });
    if (result.status === "offline") {
      commit({ connectionState: "offline" });
    } else if (result.status === "ok" && result.memories && version === memoryVersion) {
      const syncedAt = formatClock();
      commit({ connectionState: "online", lastSyncedLabel: syncedAt, memories: result.memories });
      saveCachedDeskSnapshot(storage, state, syncedAt);
    }
  };

  const flushPendingControls = async (): Promise<boolean> => {
    if (state.pendingControls.length === 0) return true;
    if (activeFlushPromise) return activeFlushPromise;

    const runFlush = async (): Promise<boolean> => {
      while (state.pendingControls.length > 0) {
        const head = state.pendingControls[0]!;
        let flushedId = `ctrl-flush-${head.id}`;
        const result = await streamDeskTurn(
          { topicId: head.topicId, text: head.text, model: head.model, files: [] },
          {
            fetchImpl: options?.fetchImpl,
            onEvent: (event) => {
              const reduced = applyTurnSseEventToList(state.turns, flushedId, event);
              flushedId = reduced.activeTurnId;
              commit({
                turns: reduced.turns,
                ...(reduced.canvasDocument ? { canvasDocument: reduced.canvasDocument } : {}),
                ...(reduced.memories ? { memories: reduced.memories } : {}),
              });
            },
          },
        );
        if (result.status === "offline" || result.status === "aborted") {
          commit({ connectionState: "offline" });
          return false;
        }
        const remaining = state.pendingControls.filter((item) => item.id !== head.id);
        savePendingDeskControls(storage, remaining);
        if (result.status === "unmounted") {
          commit({ pendingControls: remaining, connectionState: "local-preview" });
        } else {
          const syncedAt = formatClock();
          commit({
            pendingControls: remaining,
            connectionState: "online",
            lastSyncedLabel: syncedAt,
          });
          saveCachedDeskSnapshot(storage, state, syncedAt);
        }
      }
      return true;
    };

    activeFlushPromise = runFlush();
    try {
      return await activeFlushPromise;
    } finally {
      activeFlushPromise = null;
    }
  };

  const bootstrapTopic = async (topicId?: string): Promise<boolean> => {
    if (!(await flushPendingControls())) return false;
    bootstrapAbort?.abort();
    const controller = new AbortController();
    bootstrapAbort = controller;

    const result = await fetchDeskBootstrap({
      topicId,
      fetchImpl: options?.fetchImpl,
      signal: controller.signal,
    });
    if (result.status === "aborted") return false;
    if (result.status === "offline") {
      commit({ connectionState: "offline" });
      return false;
    }
    if (result.status === "unmounted") {
      commit({ connectionState: "local-preview" });
      return true;
    }

    const syncedAt = formatClock();
    commit({
      connectionState: "online",
      lastSyncedLabel: syncedAt,
      activeTopicId: result.payload.activeTopicId,
      selectedModel: result.payload.selectedModel,
      models: result.payload.models,
      topics: result.payload.topics,
      turns: result.payload.turns,
      canvasDocument: result.payload.canvasDocument,
      memories: result.payload.memories,
      offlineReturnSummary: result.payload.offlineReturnSummary,
    });
    saveCachedDeskSnapshot(storage, state, syncedAt);
    return true;
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => state,
    start() {
      if (typeof window !== "undefined" && !removeWindowListeners) {
        const handleOnline = () => void bootstrapTopic(state.activeTopicId);
        const handleOffline = () => {
          turnAbort?.abort();
          commit({
            connectionState: "offline",
            turns: state.turns.map((turn) =>
              turn.isStreaming ? { ...turn, isStreaming: false, streamingStatus: undefined } : turn,
            ),
          });
        };
        window.addEventListener("online", handleOnline);
        window.addEventListener("offline", handleOffline);
        removeWindowListeners = () => {
          window.removeEventListener("online", handleOnline);
          window.removeEventListener("offline", handleOffline);
        };
      }
      void bootstrapTopic(state.activeTopicId);
    },
    dispose() {
      removeWindowListeners?.();
      removeWindowListeners = null;
      bootstrapAbort?.abort();
      turnAbort?.abort();
    },
    reconnectNow: () => bootstrapTopic(state.activeTopicId),
    flushPendingControls,
    async selectTopic(topic) {
      commit({ activeTopicId: topic.id, stalePulseNotice: null });
      await bootstrapTopic(topic.id);
    },
    async submitMessage(rawText, model, files = []) {
      const trimmed = rawText.trim();
      if (trimmed.length === 0) return;

      const isControl = isControlCommandText(trimmed);
      if (isControl && turnAbort) {
        turnAbort.abort();
        turnAbort = null;
        commit({
          turns: state.turns.map((turn) =>
            turn.isStreaming ? { ...turn, isStreaming: false, streamingStatus: undefined } : turn,
          ),
        });
      }

      if (state.connectionState === "offline" && isControl) {
        appendCompletedTurn(trimmed, compileQueuedControlTurnLang(trimmed), files, {
          selectedModel: model,
          pendingControls: enqueueOfflineControl(trimmed, model),
        });
        return;
      }

      if (state.pendingControls.length > 0 && !(await flushPendingControls())) {
        if (isControl) {
          appendCompletedTurn(trimmed, compileQueuedControlTurnLang(trimmed), files, {
            selectedModel: model,
            pendingControls: enqueueOfflineControl(trimmed, model),
          });
        } else {
          appendCompletedTurn(trimmed, compileLocalFallbackTurnLang(trimmed), files, {
            selectedModel: model,
          });
        }
        return;
      }

      if (state.connectionState === "local-preview") {
        appendCompletedTurn(trimmed, compileLocalFallbackTurnLang(trimmed), files, {
          selectedModel: model,
        });
        return;
      }

      const placeholderId = `turn-live-${seq++}`;
      let activeTurnId = placeholderId;
      turnAbort?.abort();
      const abortController = new AbortController();
      turnAbort = abortController;

      commit({
        selectedModel: model,
        turns: [
          ...state.turns,
          {
            id: placeholderId,
            userText: trimmed,
            ...(files.length > 0 ? { userFiles: files } : {}),
            isStreaming: true,
          },
        ],
      });

      const result = await streamDeskTurn(
        { topicId: state.activeTopicId, text: trimmed, model, files },
        {
          fetchImpl: options?.fetchImpl,
          signal: abortController.signal,
          onEvent: (event) => {
            const reduced = applyTurnSseEventToList(state.turns, activeTurnId, event);
            activeTurnId = reduced.activeTurnId;
            commit({
              connectionState: "online",
              turns: reduced.turns,
              ...(reduced.canvasDocument ? { canvasDocument: reduced.canvasDocument } : {}),
              ...(reduced.memories ? { memories: reduced.memories } : {}),
            });
          },
        },
      );
      if (turnAbort === abortController) turnAbort = null;

      if (result.status === "ok") {
        finalizeActiveTurn(activeTurnId, {
          connectionState: "online",
          lastSyncedLabel: formatClock(),
        });
      } else if (result.status === "aborted") {
        finalizeActiveTurn(activeTurnId);
      } else if (result.status === "unmounted") {
        finalizeActiveTurn(activeTurnId, {
          connectionState: "local-preview",
          fallbackLang: compileLocalFallbackTurnLang(trimmed),
        });
      } else if (isControl) {
        finalizeActiveTurn(activeTurnId, {
          connectionState: "offline",
          pendingControls: enqueueOfflineControl(trimmed, model),
          overrideLang: compileQueuedControlTurnLang(trimmed),
        });
      } else {
        finalizeActiveTurn(activeTurnId, {
          connectionState: "offline",
          fallbackLang: compileLocalFallbackTurnLang(trimmed),
        });
      }
    },
    async updateCanvasRevision(nextRevision) {
      const statusChanged = state.canvasDocument.revision.status !== nextRevision.status;
      const version = ++canvasVersion;
      commit({ canvasDocument: { ...state.canvasDocument, revision: nextRevision } });
      saveCachedDeskSnapshot(storage, state, state.lastSyncedLabel);
      if (statusChanged) {
        await syncCanvasRequest({ topicId: state.activeTopicId, revision: nextRevision }, version);
      }
    },
    async updateCanvasHalfStep(nextNote) {
      const version = ++canvasVersion;
      commit({ canvasDocument: { ...state.canvasDocument, halfStepNote: nextNote } });
      saveCachedDeskSnapshot(storage, state, state.lastSyncedLabel);
      await syncCanvasRequest({ topicId: state.activeTopicId, halfStepNote: nextNote }, version);
    },
    async deleteMemory(memoryId) {
      const version = ++memoryVersion;
      commit({ memories: state.memories.filter((entry) => entry.id !== memoryId) });
      saveCachedDeskSnapshot(storage, state, state.lastSyncedLabel);
      await syncMemoryRequest({ action: "delete", memoryId }, version);
    },
    async amendMemory(sentence) {
      const trimmed = sentence.trim();
      if (trimmed.length === 0) return;
      const version = ++memoryVersion;
      const optimisticEntry: SilanMemoryEntry = {
        id: `mem-opt-${seq++}`,
        text: trimmed,
        from: SOURCE_JUST_NOW,
      };
      commit({ memories: [optimisticEntry, ...state.memories] });
      saveCachedDeskSnapshot(storage, state, state.lastSyncedLabel);
      await syncMemoryRequest({ action: "amend", sentence: trimmed }, version);
    },
    async submitSlipAction(slipId, action, tone) {
      if (tone) {
        slipTones.set(slipId, tone);
      }
      if (action === "tone") {
        return true;
      }
      const resolvedTone: SilanToneMode = tone ?? slipTones.get(slipId) ?? "calm";
      slipTones.set(slipId, resolvedTone);
      const request: SilanDeskPulseRequest = {
        topicId: state.activeTopicId,
        slipId,
        action,
        tone: resolvedTone,
      };
      const result = await postDeskPulseAction(request, { fetchImpl: options?.fetchImpl });
      if (result.status === "stale_world") {
        const baseTurns = mergeServerTurnUpdate(state.turns, result) ?? state.turns;
        const rolledBackTurns = bumpStalePulseTurnRevision(baseTurns, slipId, () => seq++);
        const syncedAt = formatClock();
        commit({
          connectionState: "online",
          lastSyncedLabel: syncedAt,
          stalePulseNotice: result.refreshedNote,
          turns: rolledBackTurns,
        });
        saveCachedDeskSnapshot(storage, state, syncedAt);
        return false;
      }
      if (result.status === "ok") {
        const updatedTurns = mergeServerTurnUpdate(state.turns, result);
        const syncedAt = formatClock();
        commit({
          connectionState: "online",
          lastSyncedLabel: syncedAt,
          stalePulseNotice: null,
          ...(updatedTurns ? { turns: updatedTurns } : {}),
        });
        saveCachedDeskSnapshot(storage, state, syncedAt);
        return true;
      }
      if (result.status === "unmounted") {
        commit({ connectionState: "local-preview" });
        return true;
      }
      commit({ connectionState: "offline" });
      return true;
    },
    dismissOfflineSummary() {
      commit({ offlineReturnSummary: null, stalePulseNotice: null });
      saveCachedDeskSnapshot(storage, state, state.lastSyncedLabel);
    },
  };
}
