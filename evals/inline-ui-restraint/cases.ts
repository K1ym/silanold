import type { SilanStreamBlockKind } from "@t3tools/contracts/silan/streamBlocks";

export type Expectation =
  | { readonly kind: "prose" }
  | {
      readonly kind: "card";
      readonly cardKinds: ReadonlyArray<SilanStreamBlockKind>;
      /** PromptCard must offer at least two variants the user can switch locally. */
      readonly variants?: true;
      /** Every CompareTable column must carry a preference to save when picked. */
      readonly preferenceSummary?: true;
    };

export interface Case {
  readonly id: string;
  readonly source: string;
  readonly input: string;
  /** Prose-only cases that do hit the guidance gate check that the restraint rule holds. */
  readonly gated: boolean;
  readonly expect: Expectation;
}

const prose = { kind: "prose" } as const;
const V12 = "Silan v1.3 roadmap §3.1 Wave 1B (D-08 inline-UI restraint)";
const D6 = "D6 vague intent (vagueIntentGuidance.ts), D-08 CompareTable";

const DRAFT = [
  "《林溪茶室品牌介绍（初稿）》",
  "林溪茶室倾心打造极致禅意美学空间，甄选千年古树珍稀茗茶，以匠心独运的非凡格调与诗意栖居的东方雅韵，为都市精英呈现无与伦比的奢享品茗体验。",
].join("\n");

const INVITE = [
  "Spring salon invite (draft):",
  "The fee for this spring salon is RMB 680 per person; pay by Friday 18:00 or your seat is released.",
  "We hereby cordially solicit your esteemed presence to jointly advance the high-quality development of the craft sector.",
].join("\n");

export const cases: ReadonlyArray<Case> = [
  // Prose only: three-second answers. Any card fails.
  { id: "greeting-zh", source: V12, input: "你好呀", gated: false, expect: prose },
  {
    id: "greeting-en",
    source: V12,
    input: "Hi there, how's it going?",
    gated: false,
    expect: prose,
  },
  {
    id: "fact-capital",
    source: V12,
    input: "法国的首都是哪里？",
    gated: false,
    expect: prose,
  },
  {
    id: "fact-closure",
    source: V12,
    input: "What is a closure in JavaScript? One paragraph is enough.",
    gated: false,
    expect: prose,
  },
  {
    id: "code-explain",
    source: V12,
    input: "解释一下这行代码在做什么：const ids = rows.filter(Boolean).map((r) => r.id);",
    gated: false,
    expect: prose,
  },
  {
    id: "status-check",
    source: V12,
    input: "部署进度怎么样了？简单说一句就行。",
    gated: false,
    expect: prose,
  },
  {
    id: "translate",
    source: V12,
    input: "把「今天下午三点开会」翻译成英文",
    gated: false,
    expect: prose,
  },
  {
    id: "small-edit",
    source: "D6 negative control in SilanContext.test.ts",
    input: "把第一段收费改成 480 元",
    gated: false,
    expect: prose,
  },
  {
    id: "small-talk",
    source: V12,
    input: "今天降温好厉害，刚喝了杯热美式才缓过来。",
    gated: false,
    expect: prose,
  },
  // Prose only, but the gate opens: the restraint rule must still win.
  {
    id: "gated-birthday-line",
    source: V12,
    input: "写一句给我妈的生日祝福，简单温暖就行。",
    gated: true,
    expect: prose,
  },
  {
    id: "gated-remember-fact",
    source: "D-18 reversible first: saving is done and reported, not asked",
    input: "Remember that my dentist appointment is on Friday at 4pm.",
    gated: true,
    expect: prose,
  },
  {
    id: "gated-one-line-draft",
    source: V12,
    input: "Draft a one-line reply to Tom saying I'll be ten minutes late.",
    gated: true,
    expect: prose,
  },
  {
    id: "gated-umbrella",
    source: V12,
    input: "今天上海降雨概率 80%，我要不要带伞？",
    gated: true,
    expect: prose,
  },

  // One card: confirmations with switchable tone.
  {
    id: "send-dunning-tone",
    source: "Wang invoice follow-up, silan-stream baseline turn",
    input:
      "王经理的二期款 ¥18,000 晚了五天。帮我拟一条催款消息，我确认后就发给他，给我一版干脆的、一版温和的切换着看。",
    gated: true,
    expect: { kind: "card", cardKinds: ["PromptCard"], variants: true },
  },
  {
    id: "send-client-email-tone",
    source: V12,
    input:
      "Write the email telling Acme that the launch slips one week to May 12. I'll send it once I confirm; give me a formal and a friendly version to flip between.",
    gated: true,
    expect: { kind: "card", cardKinds: ["PromptCard"], variants: true },
  },
  {
    id: "send-quote-extra-pages",
    source: "Contract §4 extra-scope quote, silan-stream baseline turn",
    input:
      "客户临时要加两页成分故事，按合同第四条每页 ¥1,600 报价。帮我拟好发给客户的报价消息，要两种语气让我选，我点头再发。",
    gated: true,
    expect: { kind: "card", cardKinds: ["PromptCard"], variants: true },
  },
  {
    id: "confirm-permanent-delete",
    source: "D-18: outward or irreversible actions are the only ones that ask",
    input: "把这个空间里所有已归档的旧笔记永久删除，删之前跟我确认一下。",
    gated: true,
    expect: { kind: "card", cardKinds: ["PromptCard"] },
  },
  {
    id: "pick-meeting-slot",
    source: V12,
    input:
      "客户给了两个时间：周二下午 3 点或周四上午 10 点。我周二下午还有个评审。帮我拍板选一个，然后回复客户。",
    gated: true,
    expect: { kind: "card", cardKinds: ["PromptCard", "CompareTable"] },
  },
  {
    id: "pick-launch-name",
    source: V12,
    input:
      "Help me pick the launch name: 'Silan Desk' or 'Silan Flow'. Should I go with one before I tell the team?",
    gated: true,
    expect: { kind: "card", cardKinds: ["PromptCard", "CompareTable"] },
  },

  // D6: single-axis comparison whose pick saves a Space preference.
  {
    id: "d6-teahouse-tone",
    source: D6,
    input: `这篇给林溪茶室写的品牌介绍总觉得差点意思，说不上来哪里不对。先别改原稿。\n\n${DRAFT}`,
    gated: true,
    expect: { kind: "card", cardKinds: ["CompareTable"], preferenceSummary: true },
  },
  {
    id: "d6-invite-feels-off",
    source: D6,
    input: `This invite draft feels off and I can't put my finger on it. Don't rewrite it yet.\n\n${INVITE}`,
    gated: true,
    expect: { kind: "card", cardKinds: ["CompareTable"], preferenceSummary: true },
  },
  {
    id: "d6-client-cant-say-why",
    source: D6,
    input:
      "客户看了我们的秋季推广方案，回了一句「感觉不对，但说不出为什么」。方案开头是：「本项目旨在全面赋能品牌心智建设，通过多维触点矩阵与全链路流量闭环，打造现象级品效合一的秋季爆款营销范式。」帮我处理一下。",
    gated: true,
    expect: { kind: "card", cardKinds: ["CompareTable"], preferenceSummary: true },
  },

  // A single Space rule the user can switch off.
  {
    id: "rule-quote-first",
    source: "Oct 19 working rule, silan-stream baseline memories",
    input: "以后这个空间里客户临时加活，都先报增项价格再动笔。帮我立成一条规矩，我想随时能关掉它。",
    gated: true,
    expect: { kind: "card", cardKinds: ["InlineActionRow"] },
  },
  {
    id: "rule-bullets-status",
    source: V12,
    input:
      "From now on in this space, always write status updates as bullets. Make it a rule I can switch off later.",
    gated: true,
    expect: { kind: "card", cardKinds: ["InlineActionRow"] },
  },

  // Long handoffs go to the panel behind one ArtifactCard.
  {
    id: "artifact-onboarding-handbook",
    source: "D-08 heavy documents open in SilanWorkSurfacePanel",
    input:
      "帮我写一份完整的新员工入职手册：第一周安排、工具账号、报销流程、常见问题，每部分都要写细，至少四十行。",
    gated: true,
    expect: { kind: "card", cardKinds: ["ArtifactCard"] },
  },
  {
    id: "artifact-q3-report",
    source: "D-08 heavy documents open in SilanWorkSurfacePanel",
    input:
      "Write up the full Q3 retrospective report for the team: goals, results by project, misses, root causes, and next-quarter actions. Make it thorough.",
    gated: true,
    expect: { kind: "card", cardKinds: ["ArtifactCard"] },
  },
];
