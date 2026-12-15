export type SilanToneMode = "calm" | "soft";

export type SilanThemePreference = "auto" | "light" | "dark";

export type SilanDeskPage = "stream" | "memory";

export type SilanPrimaryCardKind = "ProjectPulseSlip" | "ManuscriptFolioCard" | "EditorialShift";

export interface SilanLinkBookmarkInput {
  readonly title: string;
  readonly domain: string;
  readonly monogram?: string | undefined;
  readonly url?: string | undefined;
}

export interface SilanEditorialShiftInput {
  readonly kind?: "EditorialShift" | undefined;
  readonly currentValue: string;
  readonly previousValue: string;
  readonly badge: string;
  readonly segments: readonly [number, number, number] | readonly number[];
  readonly legends?: readonly string[] | undefined;
  readonly sourcePill?: string | undefined;
  readonly sourceExcerpt?: string | undefined;
}

export interface SilanPulseTileInput {
  readonly label: string;
  readonly value: string;
  readonly status: string;
  readonly tone?: "ok" | "warn" | "neutral" | undefined;
}

export interface SilanProjectPulseSlipInput {
  readonly kind?: "ProjectPulseSlip" | undefined;
  readonly slipId?: string | undefined;
  readonly tiles: readonly SilanPulseTileInput[];
  readonly draftTitle: string;
  readonly calmDraft: string;
  readonly softDraft: string;
  readonly actionLabel: string;
  readonly receiptText: string;
  readonly footnote?: string | undefined;
  readonly defaultTone?: SilanToneMode | undefined;
}

export interface SilanManuscriptFolioInput {
  readonly kind?: "ManuscriptFolioCard" | undefined;
  readonly folioId?: string | undefined;
  readonly title: string;
  readonly kicker: string;
  readonly excerpt: string;
  readonly revertedKicker?: string | undefined;
  readonly revertedExcerpt?: string | undefined;
  readonly sourcePill?: string | undefined;
}

export type SilanCandidateCardInput =
  | ({ readonly kind: "ProjectPulseSlip" } & SilanProjectPulseSlipInput)
  | ({ readonly kind: "ManuscriptFolioCard" } & SilanManuscriptFolioInput)
  | ({ readonly kind: "EditorialShift" } & SilanEditorialShiftInput);

export interface SilanSourcePillsInput {
  readonly pills: readonly string[];
  readonly excerpts?: readonly string[] | undefined;
  readonly sourceGroupId?: string | undefined;
}

export interface SilanTurnCompileInput {
  readonly id?: string | undefined;
  readonly timeKicker?: string | undefined;
  readonly leadingHeader?: string | undefined;
  readonly prose?: string | readonly string[] | undefined;
  readonly bookmarks?: readonly SilanLinkBookmarkInput[] | undefined;
  readonly cards?: readonly SilanCandidateCardInput[] | undefined;
  readonly pulseSlip?: SilanProjectPulseSlipInput | undefined;
  readonly manuscriptFolio?: SilanManuscriptFolioInput | undefined;
  readonly editorialShift?: SilanEditorialShiftInput | undefined;
  readonly sources?: SilanSourcePillsInput | undefined;
}

export interface SilanCompiledTurnOutput {
  readonly openuiLang: string;
  readonly selectedCardKind: SilanPrimaryCardKind | null;
  readonly downgradedCardKinds: readonly SilanPrimaryCardKind[];
  readonly strippedMachineHeader: boolean;
}

export interface SilanStreamTurnItem {
  readonly id: string;
  readonly userText?: string | undefined;
  readonly userBookmark?: SilanLinkBookmarkInput | undefined;
  readonly userFiles?: readonly string[] | undefined;
  readonly openuiLang?: string | undefined;
  readonly turnInput?: SilanTurnCompileInput | undefined;
  readonly isStreaming?: boolean | undefined;
  readonly streamingStatus?: string | undefined;
}

export type SilanRevisionStatus = "applied" | "reverted" | "retained";

export interface SilanReversibleRevision {
  readonly id: string;
  readonly folioId?: string | undefined;
  readonly leadText: string;
  readonly deletedText: string;
  readonly insertedText: string;
  readonly tailText: string;
  readonly provenanceLabel: string;
  readonly sourceExcerpt: string;
  readonly status: SilanRevisionStatus;
  readonly showSource: boolean;
  readonly rejectedCount: number;
}

export type SilanHalfStepMarginStatus = "pending" | "kept" | "reverted" | "archived";

export interface SilanHalfStepMarginNote {
  readonly id: string;
  readonly summary: string;
  readonly detail: string;
  readonly status: SilanHalfStepMarginStatus;
  readonly glancePassCount: number;
}

export interface SilanCanvasDocument {
  readonly id: string;
  readonly headerTitle: string;
  readonly heading: string;
  readonly introParagraph: string;
  readonly revision: SilanReversibleRevision;
  readonly halfStepNote?: SilanHalfStepMarginNote | undefined;
  readonly closingParagraph: string;
}

export interface SilanMemoryEntry {
  readonly id: string;
  readonly text: string;
  readonly from: string;
}

export interface SilanTopicItem {
  readonly id: string;
  readonly title: string;
  readonly opensCanvas?: boolean | undefined;
}

export const DEFAULT_SILAN_MODELS: readonly string[] = ["Opus 5.5", "GPT-6.2", "Gemini 4"];

export const DEFAULT_SILAN_TOPICS: readonly SilanTopicItem[] = [
  { id: "brand-reading", title: "A 品牌与随手精读", opensCanvas: false },
  { id: "fiscal-contraction", title: "地方财政收缩下半场", opensCanvas: true },
];

export const DEFAULT_SILAN_MEMORIES: readonly SilanMemoryEntry[] = [
  { id: "mem-1", text: "对外发统计数字前，先核一遍分省或底层样本分母", from: "11 月 28 日批注" },
  { id: "mem-2", text: "客户临时加合同外的内容，先报增项价格再动笔", from: "10 月 19 日对话" },
  {
    id: "mem-3",
    text: "给王经理那边的护肤品文案要温和，别写得像免责声明",
    from: "11 月 28 日选稿",
  },
  { id: "mem-4", text: "这几天主攻《地方财政收缩》收尾与 Silan 前端重构", from: "近 7 天活跃现场" },
];

export const DEFAULT_SILAN_CANVAS_DOCUMENT: SilanCanvasDocument = {
  id: "doc-fiscal",
  headerTitle: "地方财政收缩下半场 · 本地稿纸",
  heading: "三、偿债现金流的口径错觉",
  introParagraph:
    "调研样本显示，中西部样本县通过与属地银行协商，已将隐性存量债务平均展期拉长 2.4 年，短期内未见集中的本金兑付墙，但付息现金流仍须按季刚性划转。",
  revision: {
    id: "rev-table4",
    folioId: "folio-fiscal-3",
    leadText: "从全国汇总口径看，县级专项债付息占广义财力的比重仍处在 11.4% 的温和区间，",
    deletedText: "账面上似乎可由上级转移支付兜底覆盖",
    insertedText:
      "但表 4 分省决算里 83.6% 的转移支付已锁死专项用途，19 个样本省的县级可统筹付息净余额实为 -4.2%",
    tailText: "。年内未见公开违约，只是靠压缩基建尾款维持的脆弱静默。",
    provenanceLabel: "据昨晚入库的《2025 财政年鉴表 4》自动修订",
    sourceExcerpt:
      "表 4 分省决算列：专项转移支付占比 83.6%，扣除刚性三保后 19 省净结余均值 -4.2%。",
    status: "applied",
    showSource: false,
    rejectedCount: 0,
  },
  halfStepNote: {
    id: "halfstep-lag",
    summary: "合页半步：跨领域结构对照（静默不等于可持续）",
    detail:
      "省本级年末回补常滞后 45 天，和前天 AI 报告里“用户未报错不等于理解正确”同属幸存静默偏差，可在下一节补一句季度末垫资缺口。",
    status: "pending",
    glancePassCount: 0,
  },
  closingParagraph: "下一节将进一步拆解省本级对县级调度资金的年末回补时滞。",
};

export const DEFAULT_SILAN_BASELINE_TURNS: readonly SilanStreamTurnItem[] = [
  {
    id: "turn-link-editorial",
    userBookmark: {
      title: "What 500,000 People Want from AI",
      domain: "anthropic.com · Research Report",
      monogram: "A",
    },
    turnInput: {
      prose:
        "主文说编程已占大模型日常用量的近一半，但我顺手核了页面底部的附录底表：原分母剔除了 38% 的短会话与移动端样本。把这块算回去，结论正好反过来：",
      editorialShift: {
        currentValue: "61.0%",
        previousValue: "49.2%",
        badge: "补回 38% 被剔除短会话分母后",
        segments: [61, 30, 9],
        legends: ["日常商量、改话与理乱事 61%", "编程与技术 30%", "其他 9%"],
      },
      sources: {
        sourceGroupId: "a_link",
        pills: ["appendix_weights.csv · 4,210 行"],
        excerpts: [
          "抓取报告正文与附录 appendix_weights.csv 第 14–19 列",
          "发现主文图 2 将 weight=0.382 的未分类短对话设为 excluded，重算全量比例",
        ],
      },
    },
  },
  {
    id: "turn-pulse-slip",
    userText: "王经理昨晚说想加两页成分故事，顺便帮我看下二期款是不是该到了",
    userFiles: ["微信截图.png", "年度合同.pdf"],
    turnInput: {
      prose:
        "二期款已经晚了五天；昨晚新提的两页不在原合同范围内，按你定过的规矩先报价再动笔。我把账和要发的话拢在一块了：",
      pulseSlip: {
        slipId: "slip-wang",
        tiles: [
          { label: "首款", value: "¥18,000", status: "11 月 12 日已到", tone: "ok" },
          { label: "二期款", value: "¥18,000", status: "晚了 5 天", tone: "warn" },
          { label: "成分故事 2 页", value: "+ ¥3,200", status: "合同第 4 条增项", tone: "warn" },
        ],
        draftTitle: "拟好发给王经理的话",
        calmDraft:
          "王经理好，第二笔款 ¥18,000 按合同是 12 月 5 日到，麻烦帮忙看下流程走到哪了。另外成分故事那两页属于合同外新增，按第 4 条报价 ¥3,200，您确认后我这边就开始写。",
        softDraft:
          "王经理早，咱们二期款按合同是 5 号走完，您空了帮我瞄一眼财务进度。另外昨晚提的两页成分故事不在原合同里，按第 4 条算增项是 ¥3,200，您点头我今天就开写。",
        actionLabel: "复制发给王经理",
        receiptText: "已复制催款与增项报价，周五未回音再提醒你",
        footnote: "FAQ 第 5 版已按上次温和口径改妥",
        defaultTone: "calm",
      },
      sources: {
        sourceGroupId: "a_follow",
        pills: ["年度合同.pdf §4", "收款台账"],
        excerpts: [
          "核对合同第 4 条：范围外增项按 ¥1,600/页计",
          "命中 10 月 19 日规矩：客户临时加活先报增项价再动笔",
        ],
      },
    },
  },
  {
    id: "turn-folio-canvas",
    turnInput: {
      timeKicker: "昨晚 23:15",
      prose:
        "目录新进的《财政年鉴表 4》把第三段“转移支付兜底”那句推翻了，我先替你在原稿里改实了，和前天写 AI 那篇一样，都是把“没出事”当成了“能撑住”。",
      manuscriptFolio: {
        folioId: "folio-fiscal-3",
        title: "三、偿债现金流的口径错觉",
        kicker: "已替你核改第 3 段 · 写下去即保留",
        excerpt:
          "表 4 分省决算里 83.6% 的转移支付已锁死专项用途，19 个样本省的县级可统筹净余额实为 -4.2%…",
        revertedKicker: "已恢复原句",
        revertedExcerpt: "账面上似乎可由上级转移支付兜底覆盖。只要年内未出现公开城投技术性违约…",
      },
    },
  },
];
