import type { SilanModelMessage } from "@t3tools/contracts";
import {
  SILAN_STREAM_COMPONENT_FIELDS,
  SILAN_STREAM_LIMITS,
  type SilanStreamComponentName,
} from "@t3tools/contracts/silan/streamBlocks";

import { isVagueIntentRequest } from "./vagueIntentGuidance.ts";

type FieldHints = {
  readonly [Name in SilanStreamComponentName]: Readonly<
    Record<(typeof SILAN_STREAM_COMPONENT_FIELDS)[Name][number], string>
  >;
};

// The argument order comes from contracts; these only describe each argument to the model.
const FIELD_HINTS: FieldHints = {
  PromptCard: {
    question: "text",
    summary: "text?",
    variants: "[Variant]?",
    variant: "$var?",
    choices: "[Choice]?",
    confirmLabel: "text?",
    cancelLabel: "text?",
  },
  Variant: { id: "id", label: "text", preview: "full text" },
  Choice: { id: "id", label: "text", detail: "text?" },
  CompareTable: {
    title: "text",
    axis: "the one dimension that differs",
    rowLabels: "[text]",
    options: `[CompareOption] ${SILAN_STREAM_LIMITS.compareMinOptions}-${SILAN_STREAM_LIMITS.compareMaxOptions}`,
    selectable: "bool?",
  },
  CompareOption: {
    id: "id",
    label: "text",
    cells: "[text] one per row",
    preferenceSummary: "reusable rule saved to the Space when picked?",
  },
  InlineActionRow: {
    label: "text",
    actionKind: '"saveMemory"|"toggleRule"|"openNote"|"reply"',
    detail: "text?",
    payload: "memory text / note title / reply text (default label)?",
    actionLabel: "text?",
    defaultChecked: "bool?",
  },
  ArtifactCard: {
    title: "text",
    summary: "one sentence",
    filePath: "text?",
    noteTitle: "text?",
    changeKind: '"reversibleApplied"|"draft"|"diff"?',
    reversibleNoteRevision: "int?",
    lineCount: "int?",
  },
  ReentryBriefCard: {
    owed: "sentence",
    dueOrArrived: "sentence",
    awaitingDecision: "sentence",
    primaryActionLabel: "text?",
  },
};

export function formatSilanStreamSignature(name: SilanStreamComponentName): string {
  const hints: Readonly<Record<string, string>> = FIELD_HINTS[name];
  const args = SILAN_STREAM_COMPONENT_FIELDS[name].map((field) => `${field}: ${hints[field]}`);
  return `${name}(${args.join(", ")})`;
}

const SIGNATURES = (Object.keys(SILAN_STREAM_COMPONENT_FIELDS) as SilanStreamComponentName[])
  .map(formatSilanStreamSignature)
  .join("; ");

export const SILAN_INLINE_UI_GUIDANCE = [
  `Inline cards. If plain prose can be read and acted on in 3 seconds, output plain prose ONLY (0 cards). Emit at most 1 OpenUI block per reply, ONLY for: an irreversible or outward-facing confirmation or a crisp single choice (PromptCard, optionally with $tone variants the user can switch locally), a 2-${SILAN_STREAM_LIMITS.compareMaxOptions} option single-axis taste comparison (CompareTable), a single memory or Space-rule toggle (InlineActionRow), or a handoff of a document, diff, or file longer than ${SILAN_STREAM_LIMITS.artifactMinLines} lines (ArtifactCard). Never use a card for greetings, facts, explanations, status, plans, lists, or code.`,
  'Internal reversible work (note edits, recalculations, reading files) is done first and reported, with ArtifactCard changeKind "reversibleApplied" when a long note changed; never ask permission for it with PromptCard. ReentryBriefCard is only for a user returning after time away who asks what they missed.',
  'Write one short sentence, then the card as a fenced block tagged openui. Arguments are positional; pass null to skip an optional one; strings use double quotes; ids are short lowercase words. Do not repeat the card content in prose. Example:\n```openui\n$tone = "concise"\nroot = PromptCard("Send this to Wang?", "Invoice 2 is 5 days late.", [v1, v2], $tone, null, "Send", "Not now")\nv1 = Variant("concise", "Concise", "<full message>")\nv2 = Variant("warm", "Warm", "<full message>")\n```',
  `Signatures: ${SIGNATURES}.`,
].join("\n");

const CARD_CUE_PATTERNS: ReadonlyArray<RegExp> = [
  /发给|发送|回复(?:给|他|她|客户)|回给|转给|转发|催(?:一下|款|他|她)|寄给|提交给|报价给|通知(?:他|她|客户|大家)/u,
  /要不要|该不该|选哪|哪个(?:好|更)|哪一(?:个|版|种)(?:好|更)|帮我(?:选|定|决定)|拍板|二选一|还是.{1,12}(?:好|呢)[？?]|跟我确认|先确认|确认后再|永久删除/u,
  /记住|记下来|以后.{0,16}(?:都|每次|一律)|规矩|(?:这个|空间)规则|别再|不要再/u,
  /写(?:一|份|篇)|起草|草拟|拟(?:一|份|个)(?:稿|封|份)|整理成(?:文档|笔记|报告)|(?:写|出|做)(?:个|份)?(?:周报|纪要|报告|提案|方案)/u,
  /我回来了|刚回来|离开(?:期间|这段)|错过了?(?:什么|啥)/u,
  /\b(?:send|e-?mail|reply to|forward|submit|publish|notify)\b/i,
  /\b(?:should i|which (?:one|option|version) (?:is|should|would)|help me (?:pick|choose|decide)|decide between)\b/i,
  /\b(?:remember (?:that|this)|from now on|always (?:use|write|do)|never again)\b/i,
  /\b(?:draft (?:a|an|the|me)|write (?:a|an|up)|spec|report|proposal|memo)\b/i,
  /\b(?:(?:i'?m|i am) back|what did i miss|catch me up|while i was (?:away|out))\b/i,
];

function activeUserText(input: string, exchange: ReadonlyArray<SilanModelMessage> | undefined) {
  let active = input;
  for (const message of exchange ?? []) {
    if (message.role === "user" && message.content.trim().length > 0) active = message.content;
  }
  return active;
}

/**
 * Teach the card grammar only when the turn could need a card. Turns without a cue never
 * see it, which keeps greetings and plain questions card-free and the prefix cache stable.
 */
export function shouldInjectInlineUiGuidance(options: {
  readonly input: string;
  readonly exchange?: ReadonlyArray<SilanModelMessage>;
}): boolean {
  const text = activeUserText(options.input, options.exchange).trim();
  if (!text) return false;
  return isVagueIntentRequest(text) || CARD_CUE_PATTERNS.some((pattern) => pattern.test(text));
}
