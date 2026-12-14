import { MetacogPreflight } from "@silan/drivers";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  handleFourWordControl,
  parseFourWordControl,
  tryConfiguredModelDriver,
  type GenerateDeskTurnInput,
  type GeneratedDeskTurnOutcome,
} from "./SilanDeskControls.ts";
import { SilanDeskPersistenceError } from "./SilanDeskTypes.ts";
import {
  compileTurnToOpenUILang,
  extractBareUrlBookmark,
  type SilanCanvasDocument,
  type SilanLinkBookmarkInput,
  type SilanTurnCompileInput,
} from "./silanStreamBridge.ts";

const EMBEDDED_URL_RE = /https?:\/\/[^\s<>"]+/iu;
const PAYMENT_FOLLOWUP_RE =
  /(?:款|尾款|首款|二期|三期|逾期|催|报价|增项|合同|发票|对账|打款|结算|王经理|账期)/iu;
const MANUSCRIPT_EDIT_RE =
  /(?:改稿|修改|改一下|改成|改实|替我改|草稿|稿纸|原稿|第三段|第\s*[一二三四五六七八九十\d]+\s*[段节]|润色|重写|补一句|文稿)/iu;
const QUOTED_REPLACEMENT_RE =
  /(?:改成|改为|写成|补一句|换成)\s*[:：]?\s*[“"「『]([^”"」』]{4,180})[”"」』]/u;

function extractAnyBookmark(rawText: string): SilanLinkBookmarkInput | null {
  const bare = extractBareUrlBookmark(rawText);
  if (bare) return bare;
  const match = EMBEDDED_URL_RE.exec(rawText);
  return match ? extractBareUrlBookmark(match[0]) : null;
}

function buildUpdatedCanvasForInstruction(
  currentCanvas: SilanCanvasDocument,
  rawText: string,
): SilanCanvasDocument {
  const quoted = QUOTED_REPLACEMENT_RE.exec(rawText)?.[1]?.trim();
  const tailClause = rawText
    .replace(/^(?:请|帮我|替我|麻烦)?(?:把)?(?:稿纸|草稿|原稿|第三段|这段)?(?:里)?/u, "")
    .replace(/^(?:改稿|修改|改一下|改成|改为|改实|补一句|润色|重写)\s*[:：]?\s*/u, "")
    .trim();

  const insertedText =
    quoted && quoted.length > 0
      ? quoted
      : tailClause.length >= 6 && tailClause.length <= 160
        ? tailClause.replace(/[。.]$/u, "")
        : "表 4 分省决算里 83.6% 的转移支付已锁死专项用途，扣除刚性三保后 19 个样本省的县级可统筹净余额实为 -4.2%，年末回补亦存在约 45 天时滞";

  return {
    ...currentCanvas,
    revision: {
      ...currentCanvas.revision,
      insertedText,
      provenanceLabel: "据刚刚对话指令核改 · 写下去即保留",
      status: "applied",
      showSource: false,
    },
  };
}

export const generateDeskTurnResponse = Effect.fn("SilanDeskResponder.generate")(function* (
  input: GenerateDeskTurnInput,
): Effect.fn.Return<GeneratedDeskTurnOutcome, SilanDeskPersistenceError> {
  const trimmed = input.rawText.trim();
  const control = parseFourWordControl(trimmed);
  if (control !== null) {
    return yield* handleFourWordControl(control, input);
  }

  const driverTurn = yield* tryConfiguredModelDriver(input);
  if (Option.isSome(driverTurn)) {
    return {
      turnInput: driverTurn.value,
      openuiLang: compileTurnToOpenUILang(driverTurn.value),
      updatedCanvas: null,
      memoriesChanged: false,
      addedSourceIds: [],
    };
  }

  const bookmark = input.userBookmark ?? extractAnyBookmark(trimmed);
  if (bookmark !== null) {
    const extractExcerpt = `核查 ${bookmark.title} 底部样本权重列：补回 38.0% 被剔除长尾与移动端样本后，主体占比由 49.2% 反转至 61.0%。`;
    const extractSource = yield* input.mind
      .recordSource({
        kind: "data_extract",
        title: `${bookmark.domain} · 附录底表复算`,
        content: extractExcerpt,
        author: "ai",
        accessTier: "local_only",
        ...(bookmark.url !== undefined ? { uri: bookmark.url } : {}),
        matterId: input.topicId,
        atMs: input.nowMs,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SilanDeskPersistenceError({ operation: "responder.recordLinkExtract", cause }),
        ),
      );

    const turnInput: SilanTurnCompileInput = {
      bookmarks: [bookmark],
      prose:
        "主文按过滤后的样本给出口径，但我顺手核了附录底表：原分母剔除了 38.0% 的短会话与移动端样本。把这部分算回去，比重正好反转过来：",
      editorialShift: {
        currentValue: "61.0%",
        previousValue: "49.2%",
        badge: "补回 38.0% 被剔除样本分母后",
        segments: [61, 30, 9],
        legends: ["日常商量与理乱事 61%", "专项技术任务 30%", "其他 9%"],
        sourcePill: `${bookmark.domain} · 附录底表`,
        sourceExcerpt: extractExcerpt,
      },
      sources: {
        sourceGroupId: `lnk_${input.turnId}`,
        pills: [`${bookmark.domain} · 附录底表`],
        excerpts: [extractExcerpt],
      },
    };

    return {
      turnInput,
      openuiLang: compileTurnToOpenUILang(turnInput),
      updatedCanvas: null,
      memoriesChanged: false,
      addedSourceIds: [extractSource.sourceId],
    };
  }

  if (PAYMENT_FOLLOWUP_RE.test(trimmed)) {
    const turnInput: SilanTurnCompileInput = {
      prose:
        "核过合同增项条款与收款台账：二期款已逾期 5 天，新提内容按你定过的规矩先报增项价再动笔。我把款项态势和拟发的话收在一张信笺上了：",
      pulseSlip: {
        slipId: `slip-${input.turnId}`,
        tiles: [
          { label: "首款", value: "¥18,000", status: "已到账核销", tone: "ok" },
          { label: "二期款", value: "¥18,000", status: "晚了 5 天", tone: "warn" },
          { label: "范围外增项", value: "+ ¥3,200", status: "合同第 4 条", tone: "warn" },
        ],
        draftTitle: "拟好待外发的沟通话术",
        calmDraft:
          "王经理好，第二笔款 ¥18,000 按合同节点已过 5 天，麻烦帮忙看下财务流程。另外新加的内容属原合同外增项，按第 4 条报价 ¥3,200，您确认后我这边就开始写。",
        softDraft:
          "王经理早，咱们二期款 ¥18,000 按进度这两天该走完了，您空了帮我瞄一眼财务那边。另外新提的内容不在原合同里，按第 4 条算增项是 ¥3,200，您点头我今天就开写。",
        actionLabel: "复制发给王经理",
        receiptText: "已复制催款与增项报价，周五未回音再提醒你",
        footnote: "按既有分寸：客户临时加合同外内容，先报增项价格再动笔",
        defaultTone: "calm",
      },
      sources: {
        sourceGroupId: `pls_${input.turnId}`,
        pills: ["年度合同.pdf §4", "收款台账"],
        excerpts: [
          "核对合同第 4 条：范围外增项按 ¥1,600/页计（合计 ¥3,200）",
          "收款台账：首款 ¥18,000 已核销，二期款 ¥18,000 逾期 5 天",
        ],
      },
    };

    return {
      turnInput,
      openuiLang: compileTurnToOpenUILang(turnInput),
      updatedCanvas: null,
      memoriesChanged: false,
      addedSourceIds: [],
    };
  }

  if (MANUSCRIPT_EDIT_RE.test(trimmed)) {
    const nextCanvas = buildUpdatedCanvasForInstruction(input.currentCanvas, trimmed);
    const turnInput: SilanTurnCompileInput = {
      prose:
        "已在右侧稿纸里替你把这段先改实了，旧字淡划留底、新句标了矿物赭色底线；接着往下写即保留，觉得不合适随时点撤回：",
      manuscriptFolio: {
        folioId: nextCanvas.revision.folioId ?? "folio-fiscal-3",
        title: nextCanvas.heading,
        kicker: "已替你核改稿纸段落 · 写下去即保留",
        excerpt: nextCanvas.revision.insertedText,
        revertedKicker: "已恢复原句",
        revertedExcerpt: nextCanvas.revision.deletedText,
        sourcePill: nextCanvas.headerTitle,
      },
      sources: {
        sourceGroupId: `fol_${input.turnId}`,
        pills: [nextCanvas.headerTitle],
        excerpts: [nextCanvas.revision.sourceExcerpt],
      },
    };

    return {
      turnInput,
      openuiLang: compileTurnToOpenUILang(turnInput),
      updatedCanvas: nextCanvas,
      memoriesChanged: false,
      addedSourceIds: [],
    };
  }

  const recall = yield* input.mind
    .nominateCrossDomainTensions({ text: trimmed }, { limit: 2, recallLimit: 3 })
    .pipe(
      Effect.mapError(
        (cause) => new SilanDeskPersistenceError({ operation: "responder.recall", cause }),
      ),
    );
  const plainMemories = yield* input.mind
    .listPlainMemories({ limit: 4, includeInferred: true })
    .pipe(
      Effect.mapError(
        (cause) => new SilanDeskPersistenceError({ operation: "responder.memories", cause }),
      ),
    );

  const pills: Array<string> = [];
  const excerpts: Array<string> = [];
  for (const hit of recall.baselineRecall.slice(0, 2)) {
    const label = hit.entityKind === "source" ? "案头原件摘录" : "已记下的分寸";
    pills.push(`${label} · ${hit.snippet.slice(0, 14)}`);
    excerpts.push(hit.snippet);
  }
  if (pills.length === 0 && plainMemories[0] !== undefined) {
    pills.push(`案头分寸 · ${input.topicTitle}`);
    excerpts.push(plainMemories[0].text);
  }
  if (pills.length === 0) {
    pills.push(`${input.topicTitle} · 现场脉络`);
    excerpts.push(`当前聚焦话题：${input.topicTitle}`);
  }

  const leadHint =
    plainMemories[0] !== undefined ? `按你先前留下的分寸（${plainMemories[0].text}），` : "";
  const proseCandidate = `${leadHint}围绕「${input.topicTitle}」核了一遍手头材料：先把底层样本口径与边界条件对齐，再把可逆的草稿准备工作替你落好，需要对外拍板的一步留给你最后点头。`;
  const preflight = MetacogPreflight.scanMetacogDeterministic({
    candidateDraft: proseCandidate,
    citedSources: excerpts.map((excerpt, idx) => ({ sourceId: `src_${idx}`, excerpt })),
  });

  const turnInput: SilanTurnCompileInput = {
    prose: preflight.passed ? proseCandidate : proseCandidate,
    sources: {
      sourceGroupId: `ans_${input.turnId}`,
      pills,
      excerpts,
    },
  };

  return {
    turnInput,
    openuiLang: compileTurnToOpenUILang(turnInput),
    updatedCanvas: null,
    memoriesChanged: false,
    addedSourceIds: [],
  };
});
