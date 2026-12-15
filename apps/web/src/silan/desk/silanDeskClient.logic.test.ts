import { DEFAULT_SILAN_CANVAS_DOCUMENT, compileTurnToOpenUILang } from "@silan/stream";
import { describe, expect, it } from "vite-plus/test";

import {
  validateSilanNotesSearch,
  validateSilanSearch,
} from "../../components/silan/SilanConversation.logic";
import { validateSilanHerSearch } from "../her/silanHer.logic";
import { validateSilanInboxSearch } from "../inbox/silanInbox.logic";
import {
  SILAN_DESK_ENDPOINTS,
  isControlCommandText,
  isDeskPreviewSearch,
  isLegacyDeskSearch,
  isSilanDeskFullscreenLocation,
  normalizeBootstrapPayload,
} from "./silanDeskClient";
import { createSilanDeskController } from "./silanDeskController";
import {
  applyTurnSseEventToList,
  createSseFrameParser,
  decodeDeskSseFrame,
  mergeOpenUiLineIntoTurn,
  type SilanDeskSseEvent,
  type SilanDeskSseFrame,
} from "./silanDeskSse";
import type { SilanDeskStorage } from "./silanDeskStorage";

function createMemoryStorage(): SilanDeskStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

function makeSseResponse(rawEvents: string): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(rawEvents));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

describe("silanDeskClient SSE framing and incremental turn merger", () => {
  it("parses sticky multi-event chunks, half-lines, cross-chunk CRLF, and split UTF-8 bytes", () => {
    const frames: SilanDeskSseFrame[] = [];
    const parser = createSseFrameParser((frame) => frames.push(frame));
    const encoder = new TextEncoder();

    const part1 = [
      ": keepalive\r\n",
      'event: turn-start\r\ndata: {"turnId":"t-utf8","streamingStatus":"核对底表中"}\r\n\r\n',
      'event: openui-line\r\ndata: {"turnId":"t-utf8","line":"root = Turn([p1])"}\r',
    ].join("");
    const part2Prefix = '\n\r\nevent: openui-line\ndata: {"turnId":"t-utf8","line":"p1 = Prose(\\"';
    const cjkBytes = encoder.encode("地方财政偿债口径 61.0%");
    const part2Suffix = '\\")"}\n\nevent: turn-done\ndata: {"turnId":"t-utf8"}';

    parser.pushBytes(encoder.encode(part1));
    expect(frames).toHaveLength(1);
    expect(decodeDeskSseFrame(frames[0]!)).toEqual({
      type: "turn-start",
      turnId: "t-utf8",
      streamingStatus: "核对底表中",
    });

    parser.pushBytes(encoder.encode(part2Prefix));
    // Split right inside the first 3-byte UTF-8 Chinese character (after byte 1 and byte 5).
    parser.pushBytes(cjkBytes.slice(0, 1));
    parser.pushBytes(cjkBytes.slice(1, 5));
    parser.pushBytes(cjkBytes.slice(5));
    parser.pushBytes(encoder.encode(part2Suffix));
    parser.finish();

    expect(frames).toHaveLength(4);
    const decoded = frames
      .map((frame) => decodeDeskSseFrame(frame))
      .filter((event): event is SilanDeskSseEvent => event !== null);

    expect(decoded).toEqual([
      { type: "turn-start", turnId: "t-utf8", streamingStatus: "核对底表中" },
      { type: "openui-line", turnId: "t-utf8", line: "root = Turn([p1])" },
      {
        type: "openui-line",
        turnId: "t-utf8",
        line: 'p1 = Prose("地方财政偿债口径 61.0%")',
      },
      { type: "turn-done", turnId: "t-utf8" },
    ]);
  });

  it("merges openui-line deltas and cumulative openuiLang snapshots into streaming turns cleanly", () => {
    const initialTurn = {
      id: "turn-placeholder",
      userText: "核对年鉴表 4 分母",
      userFiles: ["table4.csv"],
      isStreaming: true,
    };

    const line1 = mergeOpenUiLineIntoTurn(initialTurn, {
      turnId: "srv-42",
      line: "root = Turn([p1, card])",
    });
    expect(line1.id).toBe("srv-42");
    expect(line1.openuiLang).toBe("root = Turn([p1, card])");
    expect(line1.isStreaming).toBe(true);

    const line2Delta = mergeOpenUiLineIntoTurn(line1, {
      line: 'p1 = Prose("分省决算锁死比例更高：")',
    });
    expect(line2Delta.openuiLang).toBe(
      'root = Turn([p1, card])\np1 = Prose("分省决算锁死比例更高：")',
    );

    const cumulative = [
      "root = Turn([p1, card])",
      'p1 = Prose("分省决算锁死比例更高：")',
      'card = EditorialShift("83.6%", "49.2%", "专项锁死", [84, 10, 6])',
    ].join("\n");

    let state = applyTurnSseEventToList([initialTurn], "turn-placeholder", {
      type: "turn-start",
      turnId: "srv-42",
      streamingStatus: "正在复算分母",
    });
    expect(state.activeTurnId).toBe("srv-42");
    expect(state.turns[0]?.userFiles).toEqual(["table4.csv"]);

    state = applyTurnSseEventToList(state.turns, state.activeTurnId, {
      type: "openui-line",
      turnId: "srv-42",
      openuiLang: cumulative,
    });
    expect(state.turns[0]?.openuiLang).toBe(cumulative);
    expect(state.turns[0]?.isStreaming).toBe(true);

    const canvasStep = applyTurnSseEventToList(state.turns, state.activeTurnId, {
      type: "canvas-update",
      canvasDocument: DEFAULT_SILAN_CANVAS_DOCUMENT,
    });
    expect(canvasStep.canvasDocument?.id).toBe("doc-fiscal");

    const doneStep = applyTurnSseEventToList(state.turns, state.activeTurnId, {
      type: "turn-done",
      turnId: "srv-42",
    });
    expect(doneStep.turns[0]?.isStreaming).toBe(false);
    expect(doneStep.turns[0]?.openuiLang).toContain('EditorialShift("83.6%"');
    expect(doneStep.turns[0]?.userText).toBe("核对年鉴表 4 分母");
  });

  it("supports S-05 dual-track ?legacy=1 search validation, fullscreen Desk route detection, and offlineReturnSummary normalization", () => {
    expect(validateSilanSearch({ legacy: "1" })).toEqual({ legacy: "1" });
    expect(validateSilanSearch({ legacy: "0" })).toEqual({});
    expect(validateSilanHerSearch({ legacy: "1", tab: "about" })).toEqual({
      legacy: "1",
      tab: "about",
    });
    expect(validateSilanHerSearch({ legacy: 1 })).toEqual({ legacy: "1" });
    expect(validateSilanHerSearch({ legacy: "0" })).toEqual({});
    expect(validateSilanNotesSearch({ legacy: "1" })).toEqual({ legacy: "1" });
    expect(validateSilanInboxSearch({ legacy: "1", space: " billing " })).toEqual({
      legacy: "1",
      space: "billing",
    });
    expect(validateSilanInboxSearch({ legacy: "0" })).toEqual({});

    expect(isLegacyDeskSearch("?legacy=1")).toBe(true);
    expect(isLegacyDeskSearch("?tab=about&legacy=1")).toBe(true);
    expect(isLegacyDeskSearch("?legacy=0", { legacy: "0" })).toBe(false);

    expect(isDeskPreviewSearch("")).toBe(false);
    expect(isDeskPreviewSearch("?desk=1")).toBe(true);
    expect(isDeskPreviewSearch("?tab=about&desk=1")).toBe(true);
    expect(isDeskPreviewSearch("?desk=0", { desk: "0" })).toBe(false);
    expect(isDeskPreviewSearch("?desk=1&legacy=1", { desk: "1", legacy: "1" })).toBe(false);

    for (const deskPath of ["/", "/silan", "/her", "/notes", "/inbox", "/her/"]) {
      expect(isSilanDeskFullscreenLocation(deskPath, "")).toBe(false);
      expect(isSilanDeskFullscreenLocation(deskPath, "?legacy=1", { legacy: "1" })).toBe(false);
      expect(isSilanDeskFullscreenLocation(deskPath, "?desk=1", { desk: "1" })).toBe(true);
    }
    for (const shellPath of ["/settings", "/settings/general", "/welcome", "/env-1/thread-1"]) {
      expect(isSilanDeskFullscreenLocation(shellPath, "")).toBe(false);
      expect(isSilanDeskFullscreenLocation(shellPath, "?desk=1", { desk: "1" })).toBe(false);
    }

    expect(isControlCommandText(" 停 ")).toBe(true);
    expect(isControlCommandText("别用那份旧研报")).toBe(true);
    expect(isControlCommandText("帮我算一下二期款")).toBe(false);

    const normalized = normalizeBootstrapPayload({
      version: "1.2.1",
      offlineReturnSummary: {
        sentences: ["王经理二期款仍逾期", "年鉴表 4 已入库", "等你确认催款函"],
      },
    });
    expect(normalized?.offlineReturnSummary).toBe(
      "王经理二期款仍逾期 · 年鉴表 4 已入库 · 等你确认催款函",
    );
  });
});

describe("silanDeskController offline snapshot and pending control priority queue", () => {
  it("queues 停 while offline without pretending execution, then flushes pending controls BEFORE new turns on reconnect", async () => {
    let online = false;
    const wireLog: Array<{
      readonly url: string;
      readonly method: string;
      readonly credentials: RequestCredentials | undefined;
      readonly text?: string | undefined;
    }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      const bodyObj =
        typeof init?.body === "string" ? (JSON.parse(init.body) as { text?: string }) : undefined;
      wireLog.push({
        url,
        method,
        credentials: init?.credentials,
        ...(bodyObj?.text ? { text: bodyObj.text } : {}),
      });

      if (!online) {
        throw new TypeError("Failed to fetch");
      }

      if (url.startsWith(SILAN_DESK_ENDPOINTS.bootstrap)) {
        return new Response(
          JSON.stringify({
            version: "1.2.1",
            activeTopicId: "fiscal-contraction",
            selectedModel: "Opus 5.5",
            offlineReturnSummary: "离线期间《财政年鉴表 4》已到，外发动作全部停在待确认态。",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      const turnText = bodyObj?.text ?? "";
      const replyLang = compileTurnToOpenUILang({
        prose: turnText === "停" ? "已优先执行待送达暂停令，冻结旧队列。" : `已复算：${turnText}`,
      });
      return makeSseResponse(
        [
          `event: turn-start\ndata: ${JSON.stringify({ turnId: `srv-${wireLog.length}` })}\n\n`,
          `event: openui-line\ndata: ${JSON.stringify({ turnId: `srv-${wireLog.length}`, openuiLang: replyLang })}\n\n`,
          `event: turn-done\ndata: ${JSON.stringify({ turnId: `srv-${wireLog.length}` })}\n\n`,
        ].join(""),
      );
    };

    const controller = createSilanDeskController({
      fetchImpl: mockFetch,
      storage: createMemoryStorage(),
      formatClockTime: () => "09:45",
    });

    const initialOk = await controller.reconnectNow();
    expect(initialOk).toBe(false);
    expect(controller.getSnapshot().connectionState).toBe("offline");
    expect(controller.getSnapshot().statusBannerText).toContain("主机暂未连线");

    await controller.submitMessage("停", "Opus 5.5");
    const offlineSnap = controller.getSnapshot();
    expect(offlineSnap.pendingControls).toHaveLength(1);
    expect(offlineSnap.pendingControls[0]?.text).toBe("停");
    const queuedTurn = offlineSnap.turns.at(-1);
    expect(queuedTurn?.isStreaming).toBe(false);
    expect(queuedTurn?.openuiLang).toContain("待送达控制令");
    expect(offlineSnap.statusBannerText).toContain("待送达控制令 1 条：「停」");

    // Host comes back online; submitting a normal message must flush "停" FIRST!
    online = true;
    wireLog.length = 0;
    await controller.submitMessage("继续核对第三段现金流", "Opus 5.5");

    expect(wireLog.map((call) => [call.method, call.url, call.text])).toEqual([
      ["POST", "/api/silan/desk/turn", "停"],
      ["POST", "/api/silan/desk/turn", "继续核对第三段现金流"],
    ]);
    for (const call of wireLog) {
      expect(call.url.startsWith("/api/silan/desk/")).toBe(true);
      expect(call.credentials).toBe("same-origin");
    }

    const recoveredSnap = controller.getSnapshot();
    expect(recoveredSnap.connectionState).toBe("online");
    expect(recoveredSnap.pendingControls).toHaveLength(0);
    expect(recoveredSnap.lastSyncedLabel).toBe("09:45");
    expect(recoveredSnap.turns.at(-1)?.isStreaming).toBe(false);
    expect(recoveredSnap.turns.at(-1)?.openuiLang).toContain("继续核对第三段现金流");
  });

  it("degrades seamlessly to @silan/stream compileTurnToOpenUILang when server endpoint returns 404", async () => {
    const unmountedFetch: typeof fetch = async () =>
      new Response("Not Found", { status: 404, headers: { "content-type": "text/plain" } });

    const controller = createSilanDeskController({
      fetchImpl: unmountedFetch,
      storage: createMemoryStorage(),
      formatClockTime: () => "10:00",
    });

    await controller.reconnectNow();
    expect(controller.getSnapshot().connectionState).toBe("local-preview");

    await controller.submitMessage("https://anthropic.com/research/index-2026", "Opus 5.5");
    const tail = controller.getSnapshot().turns.at(-1);
    expect(tail?.isStreaming).toBe(false);
    expect(tail?.openuiLang).toContain("root = Turn(");
    expect(tail?.openuiLang).toContain("anthropic.com");
  });

  it("reconciles ProjectPulseSlip via POST /api/silan/desk/pulse and rolls back on stale_world", async () => {
    const pulseCalls: Array<{
      readonly url: string;
      readonly credentials: RequestCredentials | undefined;
      readonly body: unknown;
    }> = [];
    let staleMode = true;

    const pulseTurnLang = compileTurnToOpenUILang({
      prose: "二期款晚了五天：",
      pulseSlip: {
        slipId: "slip-wang",
        tiles: [{ label: "二期款", value: "¥18,000", status: "晚了 5 天", tone: "warn" }],
        draftTitle: "拟好发给王经理的话",
        calmDraft: "王经理好，麻烦看下二期款流程。",
        softDraft: "王经理早，空了帮我瞄一眼二期款进度。",
        actionLabel: "复制发给王经理",
        receiptText: "已复制催款草稿",
      },
    });

    const mockFetch: typeof fetch = async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith(SILAN_DESK_ENDPOINTS.bootstrap)) {
        return new Response(
          JSON.stringify({
            version: "1.2.1",
            activeTopicId: "fiscal-contraction",
            selectedModel: "Opus 5.5",
            turns: [{ id: "turn-pulse-1", openuiLang: pulseTurnLang }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === SILAN_DESK_ENDPOINTS.pulse) {
        pulseCalls.push({
          url,
          credentials: init?.credentials,
          body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
        });
        if (staleMode) {
          return new Response(
            JSON.stringify({
              ok: false,
              status: "stale_world",
              refreshedNote: "王经理二期款刚于 10 分钟前到账，已自动撤回旧催款草稿。",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    };

    const controller = createSilanDeskController({
      fetchImpl: mockFetch,
      storage: createMemoryStorage(),
      formatClockTime: () => "11:20",
    });

    await controller.reconnectNow();
    expect(await controller.submitSlipAction("slip-wang", "tone", "soft")).toBe(true);
    expect(pulseCalls).toHaveLength(0);

    const accepted = await controller.submitSlipAction("slip-wang", "send");
    expect(accepted).toBe(false);
    expect(pulseCalls).toEqual([
      {
        url: "/api/silan/desk/pulse",
        credentials: "same-origin",
        body: {
          topicId: "fiscal-contraction",
          slipId: "slip-wang",
          action: "send",
          tone: "soft",
        },
      },
    ]);

    const staleSnap = controller.getSnapshot();
    expect(staleSnap.stalePulseNotice).toBe(
      "王经理二期款刚于 10 分钟前到账，已自动撤回旧催款草稿。",
    );
    expect(staleSnap.statusBannerText).toContain("王经理二期款刚于 10 分钟前到账");
    expect(staleSnap.turns[0]?.id).toMatch(/^turn-pulse-1:pulse-rev-\d+$/u);

    controller.dismissOfflineSummary();
    expect(controller.getSnapshot().stalePulseNotice).toBeNull();
    expect(controller.getSnapshot().statusBannerText).toBeNull();

    staleMode = false;
    expect(await controller.submitSlipAction("slip-wang", "send", "calm")).toBe(true);
    expect(pulseCalls.at(-1)?.body).toEqual({
      topicId: "fiscal-contraction",
      slipId: "slip-wang",
      action: "send",
      tone: "calm",
    });
  });
});
