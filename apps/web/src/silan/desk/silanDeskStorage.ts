import type {
  SilanCanvasDocument,
  SilanMemoryEntry,
  SilanStreamTurnItem,
  SilanThemePreference,
  SilanTopicItem,
} from "@silan/stream";

import {
  createDefaultDeskBootstrapPayload,
  normalizeBootstrapPayload,
  type SilanDeskBootstrapPayload,
  type SilanPendingControlCommand,
} from "./silanDeskClient";

const SNAPSHOT_STORAGE_KEY = "silan.desk.snapshot.v1";
const PENDING_CONTROLS_STORAGE_KEY = "silan.desk.pendingControls.v1";

export type SilanDeskConnectionState = "connecting" | "online" | "offline" | "local-preview";

export interface SilanDeskStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface SilanDeskSnapshot {
  readonly connectionState: SilanDeskConnectionState;
  readonly lastSyncedLabel: string | null;
  readonly offlineReturnSummary: string | null;
  readonly stalePulseNotice: string | null;
  readonly pendingControls: readonly SilanPendingControlCommand[];
  readonly statusBannerText: string | null;
  readonly activeTopicId: string;
  readonly selectedModel: string;
  readonly models: readonly string[];
  readonly topics: readonly SilanTopicItem[];
  readonly turns: readonly SilanStreamTurnItem[];
  readonly canvasDocument: SilanCanvasDocument;
  readonly memories: readonly SilanMemoryEntry[];
}

export function resolveDefaultDeskStorage(): SilanDeskStorage | null {
  try {
    return typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

export function formatDefaultDeskClock(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function loadCachedDeskSnapshot(storage: SilanDeskStorage | null): {
  readonly payload: SilanDeskBootstrapPayload;
  readonly lastSyncedLabel: string | null;
} {
  const fallback = createDefaultDeskBootstrapPayload();
  if (!storage) return { payload: fallback, lastSyncedLabel: null };
  try {
    const raw = storage.getItem(SNAPSHOT_STORAGE_KEY);
    if (!raw) return { payload: fallback, lastSyncedLabel: null };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const payload = normalizeBootstrapPayload(parsed["payload"]) ?? fallback;
    const lastSyncedLabel =
      typeof parsed["lastSyncedLabel"] === "string" ? parsed["lastSyncedLabel"] : null;
    return { payload, lastSyncedLabel };
  } catch {
    return { payload: fallback, lastSyncedLabel: null };
  }
}

export function saveCachedDeskSnapshot(
  storage: SilanDeskStorage | null,
  snapshot: SilanDeskSnapshot,
  lastSyncedLabel: string | null,
): void {
  if (!storage) return;
  try {
    const payload: SilanDeskBootstrapPayload = {
      version: "1.2.1",
      activeTopicId: snapshot.activeTopicId,
      selectedModel: snapshot.selectedModel,
      models: snapshot.models,
      topics: snapshot.topics,
      turns: snapshot.turns.map((turn) =>
        turn.isStreaming ? { ...turn, isStreaming: false, streamingStatus: undefined } : turn,
      ),
      canvasDocument: snapshot.canvasDocument,
      memories: snapshot.memories,
      offlineReturnSummary: snapshot.offlineReturnSummary,
    };
    storage.setItem(SNAPSHOT_STORAGE_KEY, JSON.stringify({ payload, lastSyncedLabel }));
  } catch {
    // Ignore storage quota errors in restricted webviews.
  }
}

export function loadPendingDeskControls(
  storage: SilanDeskStorage | null,
): readonly SilanPendingControlCommand[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(PENDING_CONTROLS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SilanPendingControlCommand =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as Record<string, unknown>)["id"] === "string" &&
        typeof (item as Record<string, unknown>)["text"] === "string" &&
        typeof (item as Record<string, unknown>)["topicId"] === "string",
    );
  } catch {
    return [];
  }
}

export function savePendingDeskControls(
  storage: SilanDeskStorage | null,
  queue: readonly SilanPendingControlCommand[],
): void {
  if (!storage) return;
  try {
    storage.setItem(PENDING_CONTROLS_STORAGE_KEY, JSON.stringify(queue));
  } catch {
    // Ignore storage quota errors in restricted webviews.
  }
}

export function computeDeskStatusBanner(input: {
  readonly connectionState: SilanDeskConnectionState;
  readonly lastSyncedLabel: string | null;
  readonly pendingControls: readonly SilanPendingControlCommand[];
  readonly offlineReturnSummary: string | null;
  readonly stalePulseNotice?: string | null | undefined;
}): string | null {
  const parts: string[] = [];
  if (input.connectionState === "offline") {
    parts.push(
      input.lastSyncedLabel
        ? `主机暂未连线 · 显示上次同步快照（${input.lastSyncedLabel}）`
        : "主机暂未连线 · 当前显示本地案头快照",
    );
  }
  if (input.pendingControls.length > 0) {
    const preview = input.pendingControls.map((item) => `「${item.text}」`).join("、");
    parts.push(`待送达控制令 ${input.pendingControls.length} 条：${preview}（重连后优先执行）`);
  }
  if (input.stalePulseNotice) {
    parts.push(input.stalePulseNotice);
  }
  if (input.offlineReturnSummary) {
    parts.push(input.offlineReturnSummary);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function readDeskHostTheme(): SilanThemePreference {
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    if (root.classList.contains("dark") || root.dataset["theme"] === "dark") {
      return "dark";
    }
    if (root.classList.contains("light") || root.dataset["theme"] === "light") {
      return "light";
    }
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "light";
}

export function subscribeDeskHostTheme(onChange: () => void): () => void {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return () => {};
  }
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-theme"],
  });
  const media =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)")
      : null;
  media?.addEventListener("change", onChange);
  return () => {
    observer.disconnect();
    media?.removeEventListener("change", onChange);
  };
}
