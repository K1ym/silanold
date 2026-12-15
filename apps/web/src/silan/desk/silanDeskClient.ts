import {
  DEFAULT_SILAN_BASELINE_TURNS,
  DEFAULT_SILAN_CANVAS_DOCUMENT,
  DEFAULT_SILAN_MEMORIES,
  DEFAULT_SILAN_MODELS,
  DEFAULT_SILAN_TOPICS,
  compileTurnToOpenUILang,
  extractBareUrlBookmark,
  resolveInStreamControlReply,
  type SilanCanvasDocument,
  type SilanHalfStepMarginNote,
  type SilanMemoryEntry,
  type SilanReversibleRevision,
  type SilanStreamTurnItem,
  type SilanToneMode,
  type SilanTopicItem,
} from "@silan/stream";

import {
  createSseFrameParser,
  decodeDeskSseFrame,
  isPlainObject,
  type SilanDeskSseEvent,
} from "./silanDeskSse";

export const SILAN_DESK_ENDPOINTS = {
  bootstrap: "/api/silan/desk/bootstrap",
  turn: "/api/silan/desk/turn",
  canvas: "/api/silan/desk/canvas",
  memory: "/api/silan/desk/memory",
  pulse: "/api/silan/desk/pulse",
} as const;

const SILAN_DESK_FULLSCREEN_PATHS: ReadonlySet<string> = new Set([
  "/",
  "/silan",
  "/her",
  "/notes",
  "/inbox",
]);

export function isLegacyDeskSearch(
  searchStr?: string | undefined,
  search?: { readonly legacy?: unknown } | undefined,
): boolean {
  if (search && (search.legacy === "1" || search.legacy === 1)) {
    return true;
  }
  if (typeof searchStr === "string" && searchStr.length > 0) {
    const query = searchStr.startsWith("?") ? searchStr.slice(1) : searchStr;
    return new URLSearchParams(query).get("legacy") === "1";
  }
  return false;
}

export function isDeskPreviewSearch(
  searchStr?: string | undefined,
  search?: { readonly desk?: unknown; readonly legacy?: unknown } | undefined,
): boolean {
  if (isLegacyDeskSearch(searchStr, search)) {
    return false;
  }
  if (search && (search.desk === "1" || search.desk === 1)) {
    return true;
  }
  if (typeof searchStr === "string" && searchStr.length > 0) {
    const query = searchStr.startsWith("?") ? searchStr.slice(1) : searchStr;
    return new URLSearchParams(query).get("desk") === "1";
  }
  return false;
}

export function isSilanDeskFullscreenLocation(
  pathname: string,
  searchStr?: string | undefined,
  search?: { readonly desk?: unknown; readonly legacy?: unknown } | undefined,
): boolean {
  const normalized =
    pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  if (!SILAN_DESK_FULLSCREEN_PATHS.has(normalized)) {
    return false;
  }
  return isDeskPreviewSearch(searchStr, search);
}

export interface SilanDeskBootstrapPayload {
  readonly version: string;
  readonly activeTopicId: string;
  readonly selectedModel: string;
  readonly models: readonly string[];
  readonly topics: readonly SilanTopicItem[];
  readonly turns: readonly SilanStreamTurnItem[];
  readonly canvasDocument: SilanCanvasDocument;
  readonly memories: readonly SilanMemoryEntry[];
  readonly offlineReturnSummary: string | null;
}

export interface SilanDeskTurnRequest {
  readonly topicId: string;
  readonly text: string;
  readonly model: string;
  readonly files: readonly string[];
}

export interface SilanDeskCanvasSyncRequest {
  readonly topicId: string;
  readonly revision?: SilanReversibleRevision | undefined;
  readonly halfStepNote?: SilanHalfStepMarginNote | undefined;
}

export type SilanDeskMemorySyncRequest =
  | { readonly action: "delete"; readonly memoryId: string }
  | { readonly action: "amend"; readonly sentence: string };

export type SilanDeskPulseAction = "send" | "undo" | "tone";

export interface SilanDeskPulseRequest {
  readonly topicId: string;
  readonly slipId: string;
  readonly action: SilanDeskPulseAction;
  readonly tone: SilanToneMode;
}

export type SilanDeskPulseResult =
  | {
      readonly status: "ok";
      readonly turns?: readonly SilanStreamTurnItem[] | undefined;
      readonly turn?: SilanStreamTurnItem | undefined;
    }
  | {
      readonly status: "stale_world";
      readonly refreshedNote: string;
      readonly turns?: readonly SilanStreamTurnItem[] | undefined;
      readonly turn?: SilanStreamTurnItem | undefined;
    }
  | { readonly status: "unmounted" }
  | { readonly status: "offline" };

export interface SilanPendingControlCommand {
  readonly id: string;
  readonly topicId: string;
  readonly text: string;
  readonly model: string;
  readonly queuedAt: string;
}

export type SilanDeskTransportResult<T> =
  | ({ readonly status: "ok" } & T)
  | { readonly status: "unmounted" }
  | { readonly status: "offline" }
  | { readonly status: "aborted" };

export function createDefaultDeskBootstrapPayload(): SilanDeskBootstrapPayload {
  return {
    version: "1.2.1",
    activeTopicId: DEFAULT_SILAN_TOPICS[0]?.id ?? "brand-reading",
    selectedModel: DEFAULT_SILAN_MODELS[0] ?? "Opus 5.5",
    models: DEFAULT_SILAN_MODELS,
    topics: DEFAULT_SILAN_TOPICS,
    turns: DEFAULT_SILAN_BASELINE_TURNS,
    canvasDocument: DEFAULT_SILAN_CANVAS_DOCUMENT,
    memories: DEFAULT_SILAN_MEMORIES,
    offlineReturnSummary: null,
  };
}

export function isControlCommandText(rawText: string): boolean {
  const trimmed = rawText.trim();
  return (
    trimmed === "停" ||
    trimmed === "算了" ||
    trimmed.startsWith("别用") ||
    trimmed.startsWith("删掉")
  );
}

export function compileQueuedControlTurnLang(rawText: string): string {
  const cmd = rawText.trim();
  const prose = `主机当前离线，已将「${cmd}」记入待送达控制令；重连后将优先送达执行，不会擅自恢复旧外发动作。`;
  return compileTurnToOpenUILang({ prose });
}

export function compileLocalFallbackTurnLang(rawText: string): string {
  const trimmed = rawText.trim();
  const bookmark = extractBareUrlBookmark(trimmed);
  if (bookmark) {
    const prose = `已收下 ${bookmark.domain} 的链接《${bookmark.title}》，待主机执行核连接就绪后自动抓底层表复算分母。`;
    return compileTurnToOpenUILang({ prose });
  }
  return compileTurnToOpenUILang({ prose: resolveInStreamControlReply(trimmed) });
}

function normalizeOfflineSummary(raw: unknown): string | null {
  if (typeof raw === "string") {
    const clean = raw.trim();
    return clean.length > 0 ? clean : null;
  }
  if (isPlainObject(raw)) {
    if (Array.isArray(raw["sentences"])) {
      const joined = raw["sentences"]
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .join(" · ");
      if (joined.length > 0) return joined;
    }
    if (typeof raw["summary"] === "string" && raw["summary"].trim().length > 0) {
      return raw["summary"].trim();
    }
    const returnLines = [
      raw["owedLine"],
      raw["newConditionLine"],
      raw["waitingDecisionLine"],
    ].filter((item): item is string => typeof item === "string" && item.trim().length > 0);
    if (returnLines.length > 0) return returnLines.join(" · ");
  }
  return null;
}

export function normalizeBootstrapPayload(raw: unknown): SilanDeskBootstrapPayload | null {
  if (!isPlainObject(raw)) return null;
  const defaults = createDefaultDeskBootstrapPayload();
  const topics =
    Array.isArray(raw["topics"]) && raw["topics"].length > 0
      ? (raw["topics"] as readonly SilanTopicItem[])
      : defaults.topics;
  const models =
    Array.isArray(raw["models"]) && raw["models"].length > 0
      ? (raw["models"] as readonly string[])
      : defaults.models;
  const activeTopicId =
    typeof raw["activeTopicId"] === "string" && raw["activeTopicId"].length > 0
      ? raw["activeTopicId"]
      : (topics[0]?.id ?? defaults.activeTopicId);
  const selectedModel =
    typeof raw["selectedModel"] === "string" && raw["selectedModel"].length > 0
      ? raw["selectedModel"]
      : (models[0] ?? defaults.selectedModel);
  const turns = Array.isArray(raw["turns"])
    ? (raw["turns"] as readonly SilanStreamTurnItem[])
    : defaults.turns;
  const canvasDocument =
    isPlainObject(raw["canvasDocument"]) && isPlainObject(raw["canvasDocument"]["revision"])
      ? (raw["canvasDocument"] as unknown as SilanCanvasDocument)
      : defaults.canvasDocument;
  const memories = Array.isArray(raw["memories"])
    ? (raw["memories"] as readonly SilanMemoryEntry[])
    : defaults.memories;

  return {
    version: typeof raw["version"] === "string" ? raw["version"] : "1.2.1",
    activeTopicId,
    selectedModel,
    models,
    topics,
    turns,
    canvasDocument,
    memories,
    offlineReturnSummary: normalizeOfflineSummary(raw["offlineReturnSummary"]),
  };
}

function classifyNonOkStatus(status: number): "unmounted" | "offline" {
  return status === 404 || status === 405 || status === 501 ? "unmounted" : "offline";
}

export async function fetchDeskBootstrap(options?: {
  readonly topicId?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<SilanDeskTransportResult<{ readonly payload: SilanDeskBootstrapPayload }>> {
  const runFetch = options?.fetchImpl ?? globalThis.fetch;
  if (typeof runFetch !== "function") return { status: "unmounted" };
  const query =
    options?.topicId && options.topicId.length > 0
      ? `?topicId=${encodeURIComponent(options.topicId)}`
      : "";
  try {
    const response = await runFetch(`${SILAN_DESK_ENDPOINTS.bootstrap}${query}`, {
      method: "GET",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      ...(options?.signal ? { signal: options.signal } : {}),
    });
    if (!response.ok) return { status: classifyNonOkStatus(response.status) };
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("text/html")) return { status: "unmounted" };
    const payload = normalizeBootstrapPayload(await response.json());
    return payload ? { status: "ok", payload } : { status: "unmounted" };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return { status: "aborted" };
    }
    return { status: "offline" };
  }
}

export async function streamDeskTurn(
  request: SilanDeskTurnRequest,
  options: {
    readonly onEvent: (event: SilanDeskSseEvent) => void;
    readonly fetchImpl?: typeof fetch | undefined;
    readonly signal?: AbortSignal | undefined;
  },
): Promise<SilanDeskTransportResult<Record<never, never>>> {
  const runFetch = options.fetchImpl ?? globalThis.fetch;
  if (typeof runFetch !== "function") return { status: "unmounted" };
  try {
    const response = await runFetch(SILAN_DESK_ENDPOINTS.turn, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        Accept: "text/event-stream",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(request),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (!response.ok) return { status: classifyNonOkStatus(response.status) };
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("text/html")) return { status: "unmounted" };
    if (contentType.includes("application/json") && !contentType.includes("text/event-stream")) {
      const json = (await response.json()) as unknown;
      if (isPlainObject(json) && isPlainObject(json["turn"])) {
        const turn = json["turn"] as unknown as SilanStreamTurnItem;
        options.onEvent({ type: "turn-done", turnId: turn.id, turn });
        return { status: "ok" };
      }
      return { status: "unmounted" };
    }
    if (!response.body) return { status: "unmounted" };

    const parser = createSseFrameParser((frame) => {
      const decoded = decodeDeskSseFrame(frame);
      if (decoded) options.onEvent(decoded);
    });
    const reader = response.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) parser.pushBytes(value);
      }
      parser.finish();
    } finally {
      reader.releaseLock();
    }
    return { status: "ok" };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return { status: "aborted" };
    }
    return { status: "offline" };
  }
}

export async function postDeskCanvasSync(
  request: SilanDeskCanvasSyncRequest,
  options?: { readonly fetchImpl?: typeof fetch | undefined },
): Promise<
  SilanDeskTransportResult<{ readonly canvasDocument?: SilanCanvasDocument | undefined }>
> {
  const runFetch = options?.fetchImpl ?? globalThis.fetch;
  if (typeof runFetch !== "function") return { status: "unmounted" };
  try {
    const response = await runFetch(SILAN_DESK_ENDPOINTS.canvas, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(request),
    });
    if (!response.ok) return { status: classifyNonOkStatus(response.status) };
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("application/json")) return { status: "ok" };
    const json = (await response.json()) as unknown;
    const doc =
      isPlainObject(json) && isPlainObject(json["canvasDocument"])
        ? (json["canvasDocument"] as unknown as SilanCanvasDocument)
        : undefined;
    return { status: "ok", ...(doc ? { canvasDocument: doc } : {}) };
  } catch {
    return { status: "offline" };
  }
}

export async function postDeskMemorySync(
  request: SilanDeskMemorySyncRequest,
  options?: { readonly fetchImpl?: typeof fetch | undefined },
): Promise<
  SilanDeskTransportResult<{ readonly memories?: readonly SilanMemoryEntry[] | undefined }>
> {
  const runFetch = options?.fetchImpl ?? globalThis.fetch;
  if (typeof runFetch !== "function") return { status: "unmounted" };
  try {
    const response = await runFetch(SILAN_DESK_ENDPOINTS.memory, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(request),
    });
    if (!response.ok) return { status: classifyNonOkStatus(response.status) };
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("application/json")) return { status: "ok" };
    const json = (await response.json()) as unknown;
    const memories =
      isPlainObject(json) && Array.isArray(json["memories"])
        ? (json["memories"] as readonly SilanMemoryEntry[])
        : undefined;
    return { status: "ok", ...(memories ? { memories } : {}) };
  } catch {
    return { status: "offline" };
  }
}

export async function postDeskPulseAction(
  request: SilanDeskPulseRequest,
  options?: { readonly fetchImpl?: typeof fetch | undefined },
): Promise<SilanDeskPulseResult> {
  const runFetch = options?.fetchImpl ?? globalThis.fetch;
  if (typeof runFetch !== "function") return { status: "unmounted" };
  try {
    const response = await runFetch(SILAN_DESK_ENDPOINTS.pulse, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(request),
    });
    if (response.status === 404 || response.status === 405 || response.status === 501) {
      return { status: "unmounted" };
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("text/html")) return { status: "unmounted" };
    if (contentType.includes("application/json")) {
      const json = (await response.json()) as unknown;
      const turns =
        isPlainObject(json) && Array.isArray(json["turns"])
          ? (json["turns"] as readonly SilanStreamTurnItem[])
          : undefined;
      const turn =
        isPlainObject(json) && isPlainObject(json["turn"])
          ? (json["turn"] as unknown as SilanStreamTurnItem)
          : undefined;
      if (isPlainObject(json) && json["status"] === "stale_world") {
        const refreshedNote =
          typeof json["refreshedNote"] === "string" && json["refreshedNote"].trim().length > 0
            ? json["refreshedNote"].trim()
            : "休眠期间底层实情已更新，已自动撤回刚才的外发回执，请先核对新况。";
        return {
          status: "stale_world",
          refreshedNote,
          ...(turns ? { turns } : {}),
          ...(turn ? { turn } : {}),
        };
      }
      if (!response.ok) return { status: classifyNonOkStatus(response.status) };
      return {
        status: "ok",
        ...(turns ? { turns } : {}),
        ...(turn ? { turn } : {}),
      };
    }
    if (!response.ok) return { status: classifyNonOkStatus(response.status) };
    return { status: "ok" };
  } catch {
    return { status: "offline" };
  }
}
