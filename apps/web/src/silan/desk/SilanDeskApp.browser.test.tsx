import {
  DEFAULT_SILAN_CANVAS_DOCUMENT,
  DEFAULT_SILAN_MEMORIES,
  DEFAULT_SILAN_MODELS,
  DEFAULT_SILAN_TOPICS,
  compileTurnToOpenUILang,
} from "@silan/stream";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render, stubGlobal } from "../../../test/render";
import { SilanDeskApp } from "./index";
import type { SilanDeskStorage } from "./silanDeskStorage";

interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly body: unknown;
}

function createIsolatedStorage(): SilanDeskStorage {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
}

function createSegmentedSseController() {
  const encoder = new TextEncoder();
  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
    },
  });
  return {
    response: new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream; charset=utf-8" },
    }),
    push(rawChunk: string) {
      streamController?.enqueue(encoder.encode(rawChunk));
    },
    close() {
      streamController?.close();
    },
  };
}

function createBootstrapFixture() {
  const pulseTurnLang = compileTurnToOpenUILang({
    prose: "二期款已经晚了五天，新增两页成分故事不在原合同范围内，账和拟稿拢在一块了：",
    pulseSlip: {
      slipId: "slip-wang",
      tiles: [
        { label: "首款", value: "¥18,000", status: "11 月 12 日已到", tone: "ok" },
        { label: "二期款", value: "¥18,000", status: "晚了 5 天", tone: "warn" },
        { label: "成分故事 2 页", value: "+ ¥3,200", status: "合同第 4 条增项", tone: "warn" },
      ],
      draftTitle: "拟好发给王经理的话",
      calmDraft: "王经理好，第二笔款 ¥18,000 按合同是 12 月 5 日到，麻烦帮忙看下流程走到哪了。",
      softDraft: "王经理早，咱们二期款按合同是 5 号走完，您空了帮我瞄一眼财务进度。",
      actionLabel: "复制发给王经理",
      receiptText: "已复制催款与增项报价",
      defaultTone: "calm",
    },
    sources: {
      sourceGroupId: "src-contract",
      pills: ["年度合同.pdf §4"],
      excerpts: ["核对合同第 4 条：范围外增项按 ¥1,600/页计"],
    },
  });

  const folioTurnLang = compileTurnToOpenUILang({
    timeKicker: "昨晚 23:15",
    prose: "目录新进的《财政年鉴表 4》把第三段“转移支付兜底”那句推翻了，我先替你在原稿里改实了。",
    manuscriptFolio: {
      folioId: "folio-fiscal-3",
      title: "三、偿债现金流的口径错觉",
      kicker: "已替你核改第 3 段 · 写下去即保留",
      excerpt: "表 4 分省决算里 83.6% 的转移支付已锁死专项用途…",
      revertedKicker: "已恢复原句",
      revertedExcerpt: "账面上似乎可由上级转移支付兜底覆盖…",
    },
  });

  return {
    version: "1.2.1",
    activeTopicId: "fiscal-contraction",
    selectedModel: "Opus 5.5",
    models: DEFAULT_SILAN_MODELS,
    topics: DEFAULT_SILAN_TOPICS,
    turns: [
      {
        id: "turn-boot-pulse",
        userText: "帮我看下王经理二期款和昨晚加的两页",
        openuiLang: pulseTurnLang,
      },
      {
        id: "turn-boot-folio",
        openuiLang: folioTurnLang,
      },
    ],
    canvasDocument: DEFAULT_SILAN_CANVAS_DOCUMENT,
    memories: DEFAULT_SILAN_MEMORIES,
    offlineReturnSummary: null,
  };
}

describe("SilanDeskApp OpenUI warm stone-paper desk and streaming interactions", () => {
  it("renders warm stone-paper first screen, grows EditorialShift line-by-line over SSE, switches $tone in 0ms, reverts canvas revision, and deletes plain-language memories", async () => {
    await page.viewport(1280, 800);
    const requests: RecordedRequest[] = [];
    const sseTurn = createSegmentedSseController();
    const bootstrapPayload = createBootstrapFixture();

    const mockFetch: typeof fetch = async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      requests.push({ url, method, body });

      if (url.startsWith("/api/silan/desk/bootstrap")) {
        return new Response(JSON.stringify(bootstrapPayload), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "/api/silan/desk/turn") {
        return sseTurn.response;
      }
      if (url === "/api/silan/desk/canvas") {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "/api/silan/desk/memory") {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    };

    using _fetch = stubGlobal("fetch", mockFetch);
    const hostContainer = document.createElement("div");
    hostContainer.style.width = "1180px";
    hostContainer.style.height = "780px";

    await using screen = await render(
      <SilanDeskApp
        controllerOptions={{
          storage: createIsolatedStorage(),
          formatClockTime: () => "14:30",
        }}
      />,
      { container: hostContainer },
    );

    await expect.element(screen.getByText("地方财政收缩下半场")).toBeInTheDocument();
    await expect.element(screen.getByText("拟好发给王经理的话")).toBeInTheDocument();

    const deskRoot = screen.container.querySelector<HTMLElement>(".silan-desk");
    expect(deskRoot).not.toBeNull();
    expect(getComputedStyle(deskRoot!).backgroundColor).toBe("rgb(246, 245, 241)");
    expect(screen.container.textContent).not.toContain("Thought for");

    // 1. $tone 0ms switch on ProjectPulseSlip without extra network calls.
    const requestCountBeforeTone = requests.length;
    await expect.element(screen.getByText(/麻烦帮忙看下流程走到哪了/u)).toBeInTheDocument();
    const softBtn = screen.getByRole("button", { name: "温和点" });
    await userEvent.click(softBtn);
    await expect.element(softBtn).toHaveAttribute("aria-pressed", "true");
    await expect.element(screen.getByText(/您空了帮我瞄一眼财务进度/u)).toBeInTheDocument();
    expect(requests).toHaveLength(requestCountBeforeTone);

    // 2. Cmd/Ctrl+J focuses the floating pillow composer input, then submit triggers segmented SSE.
    await act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "j", ctrlKey: true, bubbles: true }),
      );
    });
    const composerInput = screen.container.querySelector<HTMLInputElement>(".composer input");
    expect(composerInput).not.toBeNull();
    expect(document.activeElement).toBe(composerInput);

    await userEvent.type(composerInput!, "帮我复算一下刚传上来的样本底表{Enter}");

    await expect.element(screen.getByText("帮我复算一下刚传上来的样本底表")).toBeInTheDocument();

    const line1Lang = [
      "root = Turn([p1, card])",
      'p1 = Prose("我刚核了新传上来的全量样本底表，口径确实反转了：")',
    ].join("\n");

    await act(() => {
      sseTurn.push(
        [
          `event: turn-start\ndata: ${JSON.stringify({ turnId: "turn-sse-1" })}\n\n`,
          `event: openui-line\ndata: ${JSON.stringify({
            turnId: "turn-sse-1",
            line: 'p1 = Prose("我刚核了新传上来的全量样本底表，口径确实反转了：")',
            openuiLang: line1Lang,
          })}\n\n`,
        ].join(""),
      );
    });

    await expect
      .element(screen.getByText("我刚核了新传上来的全量样本底表，口径确实反转了："))
      .toBeInTheDocument();
    expect(screen.container.querySelector(".oui-editorial-card")).toBeNull();

    const line2Lang = [
      line1Lang,
      'card = EditorialShift("64.8%", "49.2%", "补回移动端短会话分母后", [65, 26, 9], ["日常沟通与改稿 65%", "编程 26%", "其他 9%"])',
    ].join("\n");

    await act(() => {
      sseTurn.push(
        [
          `event: openui-line\ndata: ${JSON.stringify({
            turnId: "turn-sse-1",
            openuiLang: line2Lang,
          })}\n\n`,
          `event: turn-done\ndata: ${JSON.stringify({ turnId: "turn-sse-1" })}\n\n`,
        ].join(""),
      );
      sseTurn.close();
    });

    await expect.element(screen.getByText("64.8%")).toBeInTheDocument();
    await expect.element(screen.getByText("补回移动端短会话分母后")).toBeInTheDocument();
    expect(screen.container.querySelector(".oui-editorial-card")).not.toBeNull();

    // 3. Click ManuscriptFolioCard -> opens right-hand CanvasPane -> one-click 撤回 reversible revision.
    const folioCard = screen.container.querySelector<HTMLButtonElement>(".oui-folio-card");
    expect(folioCard).not.toBeNull();
    await userEvent.click(folioCard!);

    await expect
      .element(screen.getByRole("complementary", { name: "实体稿纸画布" }))
      .toBeInTheDocument();
    expect(deskRoot?.getAttribute("data-split")).toBe("true");

    await userEvent.click(screen.getByRole("button", { name: "撤回" }).first());

    await expect.element(screen.getByText(/已退回你原本的写法/u)).toBeInTheDocument();
    await expect.element(screen.getByText("已恢复原句")).toBeInTheDocument();

    const canvasCall = requests.find((req) => req.url === "/api/silan/desk/canvas");
    expect(canvasCall).toBeDefined();
    expect(canvasCall?.body).toMatchObject({
      topicId: "fiscal-contraction",
      revision: { id: "rev-table4", status: "reverted" },
    });

    // 4. Unbadged Memory view: zero tier badges + one-click delete synced via POST /api/silan/desk/memory.
    await userEvent.click(screen.getByRole("button", { name: "记忆" }));
    await expect
      .element(screen.getByText("对外发统计数字前，先核一遍分省或底层样本分母"))
      .toBeInTheDocument();
    expect(screen.container.textContent).not.toContain("[原话]");
    expect(screen.container.textContent).not.toContain("[推断]");
    expect(screen.container.textContent).not.toContain("[已认领]");

    const firstDeleteBtn = screen.getByRole("button", { name: "删掉" }).first();
    await userEvent.click(firstDeleteBtn);

    await expect
      .element(screen.getByText("对外发统计数字前，先核一遍分省或底层样本分母"))
      .not.toBeInTheDocument();

    const memoryCall = requests.find((req) => req.url === "/api/silan/desk/memory");
    expect(memoryCall).toBeDefined();
    expect(memoryCall?.body).toEqual({
      action: "delete",
      memoryId: "mem-1",
    });
  });

  it("adapts to <620px narrow container and surfaces gentle offline snapshot banner", async () => {
    await page.viewport(390, 720);
    const offlineFetch: typeof fetch = async () => {
      throw new TypeError("Network offline");
    };
    using _fetch = stubGlobal("fetch", offlineFetch);

    const narrowContainer = document.createElement("div");
    narrowContainer.style.width = "390px";
    narrowContainer.style.height = "720px";

    await using screen = await render(
      <SilanDeskApp
        controllerOptions={{
          storage: createIsolatedStorage(),
          formatClockTime: () => "15:00",
        }}
      />,
      { container: narrowContainer },
    );

    await expect.element(screen.getByRole("status")).toBeInTheDocument();
    await expect.element(screen.getByText(/主机暂未连线/u)).toBeInTheDocument();

    const deskRoot = screen.container.querySelector<HTMLElement>(".silan-desk");
    expect(deskRoot?.getAttribute("data-narrow")).toBe("true");
  });

  it("opens defaultPage=memory and defaultCanvasOpen directly, navigates rail 设置 to /settings, and rolls back ProjectPulseSlip receipt pill on stale_world", async () => {
    await page.viewport(1280, 800);
    const requests: RecordedRequest[] = [];
    const bootstrapPayload = createBootstrapFixture();
    let resolvePulseResponse: ((response: Response) => void) | null = null;

    const mockFetch: typeof fetch = async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      requests.push({ url, method, body });

      if (url.startsWith("/api/silan/desk/bootstrap")) {
        return new Response(JSON.stringify(bootstrapPayload), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "/api/silan/desk/pulse") {
        return await new Promise<Response>((resolve) => {
          resolvePulseResponse = resolve;
        });
      }
      return new Response("Not Found", { status: 404 });
    };

    using _fetch = stubGlobal("fetch", mockFetch);

    // 1. /her slice: defaultPage="memory" lands directly on unbadged plain-language Memory view.
    {
      const memoryContainer = document.createElement("div");
      memoryContainer.style.width = "1180px";
      memoryContainer.style.height = "780px";

      await using screen = await render(
        <SilanDeskApp
          defaultPage="memory"
          controllerOptions={{
            storage: createIsolatedStorage(),
            formatClockTime: () => "16:00",
          }}
        />,
        { container: memoryContainer, router: "/her" },
      );

      const rail = screen.getByRole("navigation", { name: "案头侧轨导航" });
      await expect
        .element(rail.getByRole("button", { name: "记忆" }))
        .toHaveAttribute("aria-current", "true");
      await expect
        .element(screen.getByText("对外发统计数字前，先核一遍分省或底层样本分母"))
        .toBeInTheDocument();
    }

    // 2. /notes slice: defaultCanvasOpen lands directly on stream + right-hand manuscript canvas,
    // reconciles ProjectPulseSlip against POST /api/silan/desk/pulse with stale_world rollback,
    // and navigates to /settings from the 50px rail bottom gear button.
    {
      const notesContainer = document.createElement("div");
      notesContainer.style.width = "1180px";
      notesContainer.style.height = "780px";

      await using screen = await render(
        <SilanDeskApp
          defaultCanvasOpen
          controllerOptions={{
            storage: createIsolatedStorage(),
            formatClockTime: () => "16:05",
          }}
        />,
        { container: notesContainer, router: "/notes" },
      );

      await expect
        .element(screen.getByRole("complementary", { name: "实体稿纸画布" }))
        .toBeInTheDocument();
      const deskRoot = screen.container.querySelector<HTMLElement>(".silan-desk");
      expect(deskRoot?.getAttribute("data-split")).toBe("true");

      await expect.element(screen.getByText("拟好发给王经理的话")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "温和点" }));
      await userEvent.click(screen.getByRole("button", { name: "复制发给王经理" }));

      // Optimistically collapses into receipt pill while pulse check is in flight.
      await expect.element(screen.getByText("已复制催款与增项报价")).toBeInTheDocument();
      const pulseCall = requests.find((req) => req.url === "/api/silan/desk/pulse");
      expect(pulseCall).toBeDefined();
      expect(pulseCall?.body).toEqual({
        topicId: "fiscal-contraction",
        slipId: "slip-wang",
        action: "send",
        tone: "soft",
      });

      // Server detects stale_world: receipt pill automatically rolls back and status bar shows refreshedNote.
      await act(() => {
        resolvePulseResponse?.(
          new Response(
            JSON.stringify({
              ok: false,
              status: "stale_world",
              refreshedNote: "王经理二期款刚于 10 分钟前到账，已替你撤回旧催款话术。",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      });

      await expect.element(screen.getByText("已复制催款与增项报价")).not.toBeInTheDocument();
      await expect
        .element(screen.getByRole("button", { name: "复制发给王经理" }))
        .toBeInTheDocument();
      await expect
        .element(
          screen
            .getByRole("status")
            .getByText("王经理二期款刚于 10 分钟前到账，已替你撤回旧催款话术。"),
        )
        .toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: "知道了" }));
      await expect.element(screen.getByRole("status")).not.toBeInTheDocument();

      // 50px rail bottom gear button opens /settings cleanly.
      const rail = screen.getByRole("navigation", { name: "案头侧轨导航" });
      const settingsBtn = rail.getByRole("button", { name: "设置" });
      await expect.element(settingsBtn).toBeInTheDocument();
      await userEvent.click(settingsBtn);
      expect(screen.router?.state.location.pathname).toBe("/settings");
    }
  });
});
