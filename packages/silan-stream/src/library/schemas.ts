import "../runtime/openuiEnv.ts";

import { createLibrary, defineComponent } from "@openuidev/lang-core";
import { reactive } from "@openuidev/lang-core/runtime";
import { z } from "zod";

import type { SilanPrimaryCardKind } from "../types.ts";

export const SILAN_PRIMARY_CARD_PRIORITY: Readonly<Record<SilanPrimaryCardKind, number>> = {
  ProjectPulseSlip: 3,
  ManuscriptFolioCard: 2,
  EditorialShift: 1,
};

const noopRender = () => null;

const HeadlessProse = defineComponent({
  name: "Prose",
  description: "人文无衬线自然正文段落，直接说人话，无机器计时前缀。",
  props: z.object({
    text: z.string(),
  }),
  component: noopRender,
});

const HeadlessLinkBookmark = defineComponent({
  name: "LinkBookmark",
  description: "裸链接温润白底书签卡（衬线首字母字标 + 标题 + 域名）。",
  props: z.object({
    title: z.string(),
    domain: z.string(),
    monogram: z.string().optional(),
    url: z.string().optional(),
  }),
  component: noopRender,
});

const HeadlessEditorialShift = defineComponent({
  name: "EditorialShift",
  description: "杂志级口径反转数据卡（衬线大字新旧对比 + 苔绿徽标 + 三段矿物比例条与图例）。",
  props: z.object({
    currentValue: z.string(),
    previousValue: z.string(),
    badge: z.string(),
    segments: z.array(z.number()),
    legends: z.array(z.string()).optional(),
  }),
  component: noopRender,
});

const HeadlessPulseTile = defineComponent({
  name: "PulseTile",
  description: "脉搏信笺卡上半部的款项或事项态势单元。",
  props: z.object({
    label: z.string(),
    value: z.string(),
    status: z.string(),
    tone: z.enum(["ok", "warn", "neutral"]).optional(),
  }),
  component: noopRender,
});

const HeadlessProjectPulseSlip = defineComponent({
  name: "ProjectPulseSlip",
  description:
    "Muse Spaces 式脉搏信笺一体卡（上半三格态势网格 + 下半亚麻拟稿区 + 0ms 语气切换 + 回执丸坍缩）。",
  props: z.object({
    tiles: z.array(HeadlessPulseTile.ref),
    draftTitle: z.string().optional(),
    calmDraft: z.string().optional(),
    softDraft: z.string().optional(),
    actionLabel: z.string().optional(),
    receiptText: z.string().optional(),
    footnote: z.string().optional(),
    tone: reactive(z.string().optional()),
    slipId: z.string().optional(),
  }),
  component: noopRender,
});

const HeadlessManuscriptFolioCard = defineComponent({
  name: "ManuscriptFolioCard",
  description: "带微倾斜实体叠页缩略图与矿物赭高亮行的作品修订卡，整卡点击推开右侧实体稿纸画布。",
  props: z.object({
    title: z.string(),
    kicker: z.string(),
    excerpt: z.string(),
    folioId: z.string().optional(),
    revertedKicker: z.string().optional(),
    revertedExcerpt: z.string().optional(),
  }),
  component: noopRender,
});

const HeadlessSourcePills = defineComponent({
  name: "SourcePills",
  description: "回合底部轻巧出处丸，点按渐进展开或收起原始核查摘录。",
  props: z.object({
    pills: z.array(z.string()),
    excerpts: z.array(z.string()).optional(),
    sourceGroupId: z.string().optional(),
  }),
  component: noopRender,
});

const HeadlessTurn = defineComponent({
  name: "Turn",
  description: "回合根容器（自然正文起手 + 单轮最多 1 张护栏主实体卡 + 回合底部渐进出处丸）。",
  props: z.object({
    items: z.array(
      z.union([
        HeadlessProse.ref,
        HeadlessLinkBookmark.ref,
        HeadlessEditorialShift.ref,
        HeadlessProjectPulseSlip.ref,
        HeadlessManuscriptFolioCard.ref,
        HeadlessSourcePills.ref,
      ]),
    ),
    timeKicker: z.string().optional(),
  }),
  component: noopRender,
});

export const silanHeadlessOpenUILibrary = createLibrary({
  id: "silan-stream",
  root: "Turn",
  components: [
    HeadlessTurn,
    HeadlessProse,
    HeadlessLinkBookmark,
    HeadlessEditorialShift,
    HeadlessPulseTile,
    HeadlessProjectPulseSlip,
    HeadlessManuscriptFolioCard,
    HeadlessSourcePills,
  ],
});

export const SILAN_LIBRARY_JSON_SCHEMA = silanHeadlessOpenUILibrary.toJSONSchema();

export const SILAN_REGISTERED_COMPONENTS: ReadonlySet<string> = new Set(
  Object.keys(silanHeadlessOpenUILibrary.components),
);
