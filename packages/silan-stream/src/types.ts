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
