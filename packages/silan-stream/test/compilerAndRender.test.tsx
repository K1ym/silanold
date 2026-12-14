import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_SILAN_CANVAS_DOCUMENT,
  SilanCanvasPane,
  SilanDeskShell,
  SilanMemoryView,
  SilanStream,
  applyHalfStepMarginAction,
  applyPulseSlipAction,
  applyReversibleRevisionAction,
  compileTurnDetailed,
  compileTurnToOpenUILang,
  createPulseSlipState,
  createSilanStreamParser,
  extractBareUrlBookmark,
  parseOpenUILangSafely,
  resolveInStreamControlReply,
  resolvePulseDraftText,
  sliceOpenUILangByLines,
} from "../src/index.ts";

describe("@silan/stream compiler guardrails", () => {
  it("strips leading machine timing headers and enforces at-most-one primary card priority", () => {
    const allThree = compileTurnDetailed({
      leadingHeader: "Thought for 1.4s ›",
      prose: "耗时 2.1 秒 › ✨核查完合同与年鉴底表，先把紧要的发信拟好了：",
      cards: [
        {
          kind: "EditorialShift",
          currentValue: "61.0%",
          previousValue: "49.2%",
          badge: "补回 38% 短会话分母后",
          segments: [61, 30, 9],
          sourcePill: "appendix_weights.csv · 4,210 行",
          sourceExcerpt: "重算全量样本比例",
        },
        {
          kind: "ManuscriptFolioCard",
          folioId: "folio-3",
          title: "三、偿债现金流的口径错觉",
          kicker: "已替你核改第 3 段",
          excerpt: "专项用途占比 83.6%",
          sourcePill: "2025 财政年鉴表 4",
        },
        {
          kind: "ProjectPulseSlip",
          slipId: "slip-wang",
          tiles: [{ label: "二期款", value: "¥18,000", status: "晚了 5 天", tone: "warn" }],
          draftTitle: "拟好发给王经理的话",
          calmDraft: "王经理好，麻烦看下二期款进度。",
          softDraft: "王经理早，空了帮我瞄一眼二期款。",
          actionLabel: "复制发给王经理",
          receiptText: "已复制催款报价",
        },
      ],
      sources: {
        pills: ["年度合同.pdf §4"],
      },
    });

    expect(allThree.strippedMachineHeader).toBe(true);
    expect(allThree.selectedCardKind).toBe("ProjectPulseSlip");
    expect(allThree.downgradedCardKinds).toEqual(["EditorialShift", "ManuscriptFolioCard"]);
    expect(allThree.openuiLang).not.toContain("Thought for");
    expect(allThree.openuiLang).not.toContain("耗时 2.1");
    expect(allThree.openuiLang).not.toContain("\u2728");

    expect(allThree.openuiLang).toContain("ProjectPulseSlip(");
    expect(allThree.openuiLang).not.toContain("EditorialShift(");
    expect(allThree.openuiLang).not.toContain("ManuscriptFolioCard(");
    expect(allThree.openuiLang).toContain("61.0%");
    expect(allThree.openuiLang).toContain("三、偿债现金流的口径错觉");
    expect(allThree.openuiLang).toContain("appendix_weights.csv · 4,210 行");
    expect(allThree.openuiLang).toContain("2025 财政年鉴表 4");

    const folioOverEditorial = compileTurnDetailed({
      prose: "已核对年鉴并替你改好原稿：",
      editorialShift: {
        currentValue: "83.6%",
        previousValue: "50.0%",
        badge: "专项锁死占比",
        segments: [84, 10, 6],
      },
      manuscriptFolio: {
        title: "三、偿债现金流的口径错觉",
        kicker: "已核改第 3 段",
        excerpt: "净余额实为 -4.2%",
      },
    });
    expect(folioOverEditorial.selectedCardKind).toBe("ManuscriptFolioCard");
    expect(folioOverEditorial.openuiLang).toContain("ManuscriptFolioCard(");
    expect(folioOverEditorial.openuiLang).not.toContain("EditorialShift(");
  });

  it("enforces at-most-one primary card inside Turn even when raw OpenUI Lang declares two cards", () => {
    const rawTwoCardsLang = [
      "root = Turn([p1, c1, c2])",
      'p1 = Prose("直接传入双卡语句时的渲染层兜底测试")',
      'c1 = EditorialShift("61.0%", "49.2%", "口径反转", [61, 30, 9])',
      'c2 = ManuscriptFolioCard("三、偿债现金流的口径错觉", "已核改", "摘录内容")',
    ].join("\n");

    const html = renderToStaticMarkup(
      <SilanStream turns={[{ id: "raw-two", openuiLang: rawTwoCardsLang }]} />,
    );

    expect(html).toContain("oui-folio-card");
    expect(html).not.toContain("oui-editorial-card");
  });
});

describe("@silan/stream streaming parser and golden baseline rendering", () => {
  it("parses line-by-line streaming slices incrementally and renders all baseline physical cards", () => {
    const compiled = compileTurnToOpenUILang({
      prose: "二期款晚了五天，账和拟稿拢好了：",
      pulseSlip: {
        slipId: "slip-stream",
        tiles: [
          { label: "首款", value: "¥18,000", status: "已到账", tone: "ok" },
          { label: "二期款", value: "¥18,000", status: "晚了 5 天", tone: "warn" },
          { label: "新增 2 页", value: "+ ¥3,200", status: "合同第 4 条增项", tone: "warn" },
        ],
        draftTitle: "拟好发给王经理的话",
        calmDraft: "王经理好，第二笔款麻烦看下流程。",
        softDraft: "王经理早，空了帮我瞄一眼财务进度。",
        actionLabel: "复制发给王经理",
        receiptText: "已复制催款与增项报价",
      },
      sources: {
        pills: ["年度合同.pdf §4", "收款台账"],
        excerpts: ["核对合同第 4 条：增项 ¥1,600/页"],
      },
    });

    const slices = sliceOpenUILangByLines(compiled);
    expect(slices.length).toBeGreaterThanOrEqual(5);

    const streamParser = createSilanStreamParser();
    let sawProgressiveProse = false;
    for (let i = 0; i < slices.length; i++) {
      const slice = slices[i]!;
      const isLast = i === slices.length - 1;
      const summary = parseOpenUILangSafely(slice, {
        isStreaming: !isLast,
        streamParser,
      });
      if (slice.includes("Prose(")) {
        expect(summary.canRenderOpenUI).toBe(true);
        sawProgressiveProse = true;
      }
      const chunkMarkup = renderToStaticMarkup(
        <SilanStream
          turns={[
            {
              id: "streaming-turn",
              openuiLang: slice,
              isStreaming: !isLast,
            },
          ]}
        />,
      );
      expect(chunkMarkup.length).toBeGreaterThan(0);
    }
    expect(sawProgressiveProse).toBe(true);

    const deskMarkup = renderToStaticMarkup(
      <SilanDeskShell
        defaultCanvasOpen
        narrow={false}
        theme="light"
        defaultFindOpen
        defaultSearchQuery="61.0%"
      />,
    );

    expect(deskMarkup).toContain("u-link-card");
    expect(deskMarkup).toContain("What 500,000 People Want from AI");
    expect(deskMarkup).toContain("oui-editorial-card");
    expect(deskMarkup).toContain("<mark>61.0%</mark>");
    expect(deskMarkup).toContain("49.2%");
    expect(deskMarkup).toContain("ed-seg-1");
    expect(deskMarkup).toContain("oui-pulse-card");
    expect(deskMarkup).toContain("复制发给王经理");
    expect(deskMarkup).toContain("干脆");
    expect(deskMarkup).toContain("温和点");
    expect(deskMarkup).toContain("oui-folio-card");
    expect(deskMarkup).toContain("mini-sheet");
    expect(deskMarkup).toContain("ms-l mark");
    expect(deskMarkup).toContain("src-pill");
    expect(deskMarkup).toContain("appendix_weights.csv · 4,210 行");
    expect(deskMarkup).toContain("年度合同.pdf §4");
    expect(deskMarkup).toContain("canvas-pane");
    expect(deskMarkup).toContain("her-del");
    expect(deskMarkup).toContain("her-ins");
    expect(deskMarkup).toContain("核对原表");
    expect(deskMarkup).toContain("c-halfstep-box");

    const bareLinkBookmark = extractBareUrlBookmark(
      "https://www.anthropic.com/research/economic-index-2026",
    );
    expect(bareLinkBookmark).toEqual({
      title: "Economic Index 2026",
      domain: "anthropic.com",
      monogram: "A",
      url: "https://www.anthropic.com/research/economic-index-2026",
    });

    const memoryMarkup = renderToStaticMarkup(<SilanMemoryView />);
    expect(memoryMarkup).toContain("mem-card");
    expect(memoryMarkup).toContain("删掉");
    expect(memoryMarkup).toContain("直接跟她说一句就能改记忆");
    expect(memoryMarkup).not.toContain("[原话]");
    expect(memoryMarkup).not.toContain("[推断]");
  });
});

describe("@silan/stream reversible revision, half-step margin, and tone transitions", () => {
  it("transitions reversible revision, half-step 2-pass archive, and 0ms tone/receipt states", () => {
    const initialRev = DEFAULT_SILAN_CANVAS_DOCUMENT.revision;
    expect(initialRev.status).toBe("applied");

    const withSource = applyReversibleRevisionAction(initialRev, { type: "toggleSource" });
    expect(withSource.showSource).toBe(true);

    const reverted = applyReversibleRevisionAction(withSource, { type: "revert" });
    expect(reverted.status).toBe("reverted");
    expect(reverted.showSource).toBe(false);
    expect(reverted.rejectedCount).toBe(1);

    const revertedCanvasHtml = renderToStaticMarkup(
      <SilanCanvasPane document={{ ...DEFAULT_SILAN_CANVAS_DOCUMENT, revision: reverted }} />,
    );
    expect(revertedCanvasHtml).toContain("已退回你原本的写法");
    expect(revertedCanvasHtml).not.toContain("her-ins");

    const restored = applyReversibleRevisionAction(reverted, { type: "restore" });
    expect(restored.status).toBe("applied");

    const retained = applyReversibleRevisionAction(restored, { type: "continueEditing" });
    expect(retained.status).toBe("retained");

    const initialHalfStep = DEFAULT_SILAN_CANVAS_DOCUMENT.halfStepNote!;
    const afterOnePass = applyHalfStepMarginAction(initialHalfStep, { type: "passWithoutClick" });
    expect(afterOnePass.status).toBe("pending");
    expect(afterOnePass.glancePassCount).toBe(1);

    const afterTwoPasses = applyHalfStepMarginAction(afterOnePass, { type: "passWithoutClick" });
    expect(afterTwoPasses.status).toBe("archived");
    expect(afterTwoPasses.glancePassCount).toBe(2);

    const archivedHtml = renderToStaticMarkup(
      <SilanCanvasPane
        document={{ ...DEFAULT_SILAN_CANVAS_DOCUMENT, halfStepNote: afterTwoPasses }}
      />,
    );
    expect(archivedHtml).toContain('data-archived="true"');
    expect(archivedHtml).toContain("已静默归档");

    const reopened = applyHalfStepMarginAction(afterTwoPasses, { type: "reopen" });
    const kept = applyHalfStepMarginAction(reopened, { type: "keep" });
    expect(kept.status).toBe("kept");

    let slip = createPulseSlipState("calm");
    expect(resolvePulseDraftText("干脆稿", "温和稿", slip.tone)).toBe("干脆稿");
    slip = applyPulseSlipAction(slip, { type: "switchTone", tone: "soft" });
    expect(slip.tone).toBe("soft");
    expect(resolvePulseDraftText("干脆稿", "温和稿", slip.tone)).toBe("温和稿");
    slip = applyPulseSlipAction(slip, { type: "send" });
    expect(slip.sent).toBe(true);
    slip = applyPulseSlipAction(slip, { type: "undo" });
    expect(slip.sent).toBe(false);

    expect(resolveInStreamControlReply("停")).toContain("已停手");
  });
});

describe("@silan/stream malformed syntax plain-text fallback", () => {
  it("falls back safely to clean plain text without crashing on broken OpenUI Lang or raw text", () => {
    const brokenCases = [
      "root = UnknownWidget(((\nThought for 3.2s ›\n这是语法残缺时的纯文本兜底回复，绝不白屏。",
      'root = Turn([missingRef\np1 = Broken((("半截破损引号但依然可读的人话结论',
      "完全没有 OpenUI DSL 包装的普通纯文本段落，也直接稳妥渲染。",
    ];

    for (const broken of brokenCases) {
      const safety = parseOpenUILangSafely(broken, { isStreaming: false });
      expect(safety.canRenderOpenUI).toBe(false);
      expect(safety.fallbackPlainText.length).toBeGreaterThan(0);
      expect(safety.fallbackPlainText).not.toContain("Thought for");

      const html = renderToStaticMarkup(
        <SilanStream turns={[{ id: "broken-turn", openuiLang: broken, isStreaming: false }]} />,
      );
      expect(html).toContain('data-openui-fallback="plain-text"');
      expect(html).toContain("her-prose");
    }
  });
});
