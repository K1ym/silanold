import {
  compileTurnToOpenUILang,
  type SilanCanvasDocument,
  type SilanMemoryEntry,
  type SilanStreamTurnItem,
} from "@silan/stream";

export interface SilanDeskSseFrame {
  readonly event: string;
  readonly data: string;
  readonly id?: string | undefined;
}

export type SilanDeskSseEvent =
  | {
      readonly type: "turn-start";
      readonly turnId: string;
      readonly streamingStatus?: string | undefined;
      readonly turn?: SilanStreamTurnItem | undefined;
    }
  | {
      readonly type: "openui-line";
      readonly turnId?: string | undefined;
      readonly line?: string | undefined;
      readonly openuiLang?: string | undefined;
    }
  | {
      readonly type: "canvas-update";
      readonly canvasDocument: SilanCanvasDocument;
    }
  | {
      readonly type: "memory-update";
      readonly memories: readonly SilanMemoryEntry[];
    }
  | {
      readonly type: "turn-done";
      readonly turnId?: string | undefined;
      readonly turn?: SilanStreamTurnItem | undefined;
    };

export interface SilanSseFrameParser {
  readonly pushBytes: (chunk: Uint8Array) => void;
  readonly pushText: (chunk: string) => void;
  readonly finish: () => void;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function createSseFrameParser(
  onFrame: (frame: SilanDeskSseFrame) => void,
): SilanSseFrameParser {
  const decoder = new TextDecoder("utf-8");
  let lineBuffer = "";
  let currentEvent = "";
  let currentId: string | undefined;
  let dataLines: string[] = [];

  const dispatchBufferedEvent = () => {
    if (dataLines.length === 0) {
      currentEvent = "";
      currentId = undefined;
      return;
    }
    const frame: SilanDeskSseFrame = {
      event: currentEvent.length > 0 ? currentEvent : "message",
      data: dataLines.join("\n"),
      ...(currentId === undefined ? {} : { id: currentId }),
    };
    currentEvent = "";
    currentId = undefined;
    dataLines = [];
    onFrame(frame);
  };

  const processCompleteLine = (rawLine: string) => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line.length === 0) {
      dispatchBufferedEvent();
      return;
    }
    if (line.startsWith(":")) return;
    const colonIdx = line.indexOf(":");
    const field = colonIdx >= 0 ? line.slice(0, colonIdx) : line;
    const rawValue = colonIdx >= 0 ? line.slice(colonIdx + 1) : "";
    const value = rawValue.startsWith(" ") ? rawValue.slice(1) : rawValue;
    if (field === "event") {
      currentEvent = value.trim();
    } else if (field === "data") {
      dataLines.push(value);
    } else if (field === "id") {
      currentId = value.trim();
    }
  };

  const pushText = (chunk: string) => {
    if (chunk.length === 0) return;
    lineBuffer += chunk;
    let newlineIdx = lineBuffer.indexOf("\n");
    while (newlineIdx >= 0) {
      const completeLine = lineBuffer.slice(0, newlineIdx);
      lineBuffer = lineBuffer.slice(newlineIdx + 1);
      processCompleteLine(completeLine);
      newlineIdx = lineBuffer.indexOf("\n");
    }
  };

  return {
    pushBytes(chunk: Uint8Array) {
      pushText(decoder.decode(chunk, { stream: true }));
    },
    pushText,
    finish() {
      const tail = decoder.decode();
      if (tail.length > 0) pushText(tail);
      if (lineBuffer.length > 0) {
        const remaining = lineBuffer;
        lineBuffer = "";
        processCompleteLine(remaining);
      }
      dispatchBufferedEvent();
    },
  };
}

export function decodeDeskSseFrame(frame: SilanDeskSseFrame): SilanDeskSseEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(frame.data);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const eventKind =
    frame.event !== "message"
      ? frame.event
      : typeof parsed["type"] === "string"
        ? parsed["type"]
        : "";

  switch (eventKind) {
    case "turn-start": {
      const nestedTurn = isPlainObject(parsed["turn"])
        ? (parsed["turn"] as unknown as SilanStreamTurnItem)
        : undefined;
      const turnId =
        typeof parsed["turnId"] === "string" && parsed["turnId"].length > 0
          ? parsed["turnId"]
          : nestedTurn?.id;
      if (!turnId) return null;
      const flatTurn: SilanStreamTurnItem | undefined =
        nestedTurn ??
        (typeof parsed["userText"] === "string" ||
        isPlainObject(parsed["userBookmark"]) ||
        Array.isArray(parsed["userFiles"])
          ? {
              id: turnId,
              ...(typeof parsed["userText"] === "string" ? { userText: parsed["userText"] } : {}),
              ...(isPlainObject(parsed["userBookmark"])
                ? {
                    userBookmark: parsed[
                      "userBookmark"
                    ] as unknown as SilanStreamTurnItem["userBookmark"],
                  }
                : {}),
              ...(Array.isArray(parsed["userFiles"])
                ? { userFiles: parsed["userFiles"] as readonly string[] }
                : {}),
            }
          : undefined);
      return {
        type: "turn-start",
        turnId,
        ...(typeof parsed["streamingStatus"] === "string"
          ? { streamingStatus: parsed["streamingStatus"] }
          : {}),
        ...(flatTurn ? { turn: flatTurn } : {}),
      };
    }
    case "openui-line":
      return {
        type: "openui-line",
        ...(typeof parsed["turnId"] === "string" ? { turnId: parsed["turnId"] } : {}),
        ...(typeof parsed["line"] === "string" ? { line: parsed["line"] } : {}),
        ...(typeof parsed["openuiLang"] === "string" ? { openuiLang: parsed["openuiLang"] } : {}),
      };
    case "canvas-update": {
      const docCandidate = isPlainObject(parsed["canvasDocument"])
        ? parsed["canvasDocument"]
        : parsed;
      if (!isPlainObject(docCandidate["revision"])) return null;
      return {
        type: "canvas-update",
        canvasDocument: docCandidate as unknown as SilanCanvasDocument,
      };
    }
    case "memory-update": {
      const listCandidate = Array.isArray(parsed["memories"]) ? parsed["memories"] : null;
      if (!listCandidate) return null;
      return {
        type: "memory-update",
        memories: listCandidate as readonly SilanMemoryEntry[],
      };
    }
    case "turn-done": {
      const turn = isPlainObject(parsed["turn"])
        ? (parsed["turn"] as unknown as SilanStreamTurnItem)
        : undefined;
      const turnId = typeof parsed["turnId"] === "string" ? parsed["turnId"] : turn?.id;
      return {
        type: "turn-done",
        ...(turnId ? { turnId } : {}),
        ...(turn ? { turn } : {}),
      };
    }
    default:
      return null;
  }
}

export function mergeOpenUiLineIntoTurn(
  turn: SilanStreamTurnItem,
  update: {
    readonly turnId?: string | undefined;
    readonly line?: string | undefined;
    readonly openuiLang?: string | undefined;
  },
): SilanStreamTurnItem {
  const nextOpenUiLang =
    typeof update.openuiLang === "string" && update.openuiLang.length > 0
      ? update.openuiLang
      : typeof update.line === "string" && update.line.length > 0
        ? turn.openuiLang && turn.openuiLang.length > 0
          ? `${turn.openuiLang}\n${update.line}`
          : update.line
        : turn.openuiLang;

  return {
    ...turn,
    id: update.turnId && update.turnId.length > 0 ? update.turnId : turn.id,
    ...(nextOpenUiLang === undefined ? {} : { openuiLang: nextOpenUiLang }),
    isStreaming: true,
  };
}

export interface SilanTurnSseReduction {
  readonly turns: readonly SilanStreamTurnItem[];
  readonly activeTurnId: string;
  readonly canvasDocument?: SilanCanvasDocument | undefined;
  readonly memories?: readonly SilanMemoryEntry[] | undefined;
}

export function applyTurnSseEventToList(
  turns: readonly SilanStreamTurnItem[],
  activeTurnId: string,
  event: SilanDeskSseEvent,
): SilanTurnSseReduction {
  if (event.type === "canvas-update") {
    return { turns, activeTurnId, canvasDocument: event.canvasDocument };
  }
  if (event.type === "memory-update") {
    return { turns, activeTurnId, memories: event.memories };
  }
  if (event.type === "turn-start") {
    let matched = false;
    const nextTurns = turns.map((item) => {
      if (item.id !== activeTurnId && item.id !== event.turnId) return item;
      matched = true;
      return {
        ...item,
        ...event.turn,
        id: event.turnId,
        userText: event.turn?.userText ?? item.userText,
        userBookmark: event.turn?.userBookmark ?? item.userBookmark,
        userFiles: event.turn?.userFiles ?? item.userFiles,
        isStreaming: true,
        ...(event.streamingStatus === undefined ? {} : { streamingStatus: event.streamingStatus }),
      };
    });
    return {
      turns: matched
        ? nextTurns
        : [
            ...nextTurns,
            {
              ...event.turn,
              id: event.turnId,
              isStreaming: true,
              ...(event.streamingStatus === undefined
                ? {}
                : { streamingStatus: event.streamingStatus }),
            },
          ],
      activeTurnId: event.turnId,
    };
  }
  if (event.type === "openui-line") {
    const targetId = event.turnId ?? activeTurnId;
    let matched = false;
    const nextTurns = turns.map((item) => {
      if (item.id !== targetId && item.id !== activeTurnId) return item;
      matched = true;
      return mergeOpenUiLineIntoTurn(item, { ...event, turnId: targetId });
    });
    return {
      turns: matched ? nextTurns : [...nextTurns, mergeOpenUiLineIntoTurn({ id: targetId }, event)],
      activeTurnId: targetId,
    };
  }
  const doneId = event.turnId ?? event.turn?.id ?? activeTurnId;
  const nextTurns = turns.map((item) => {
    if (item.id !== doneId && item.id !== activeTurnId) return item;
    const resolvedLang =
      event.turn?.openuiLang ??
      (event.turn?.turnInput ? compileTurnToOpenUILang(event.turn.turnInput) : item.openuiLang);
    return {
      ...item,
      ...event.turn,
      id: doneId,
      userText: event.turn?.userText ?? item.userText,
      userBookmark: event.turn?.userBookmark ?? item.userBookmark,
      userFiles: event.turn?.userFiles ?? item.userFiles,
      ...(resolvedLang === undefined ? {} : { openuiLang: resolvedLang }),
      isStreaming: false,
      streamingStatus: undefined,
    };
  });
  return { turns: nextTurns, activeTurnId: doneId };
}
