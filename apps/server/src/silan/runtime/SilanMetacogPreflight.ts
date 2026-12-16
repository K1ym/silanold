// Wave 2D — deterministic output preflight (CD-16/E-11 split: deterministic-only
// checks in v1.3; the fast-model reviewer and capability cells are v1.4 work).
// Pure checks, zero model calls, bounded work well under 50ms.

import type { SilanModelMessage } from "@t3tools/contracts/silan/protocol";

import type { DisclosureContext } from "./SilanForegroundContext.ts";
import type { RunExchange } from "./SilanStreamRound.ts";

export const SILAN_MAX_PREFLIGHT_REPAIRS = 1;
const SILAN_PREFLIGHT_MIN_DRAFT_CHARS = 160;
export const SILAN_DEPTH_NOTICE_MESSAGE_THRESHOLD = 60;
const PREFLIGHT_SOURCE_BUDGET_BYTES = 96_000;
const PREFLIGHT_SOURCE_EXCERPT_BYTES = 4_000;

export type SilanPreflightViolationKind =
  | "uncited_number"
  | "self_calibration_hit"
  | "unexecuted_action_claim"
  | "ungrounded_sycophancy";

export interface SilanPreflightViolation {
  readonly kind: SilanPreflightViolationKind;
  readonly summary: string;
  readonly evidence?: string | undefined;
  readonly calibrationId?: string | undefined;
}

export interface SilanPreflightSource {
  readonly sourceId: string;
  readonly excerpt: string;
}

export interface SilanPreflightInput {
  readonly draft: string;
  readonly userInput: string;
  readonly sources: ReadonlyArray<SilanPreflightSource>;
  readonly toolsRanThisTurn: boolean;
  readonly activeMessageCount: number;
  readonly priorAssistantStance?: string | undefined;
  readonly userRebuttal?: string | undefined;
  readonly newEvidenceAdded?: boolean | undefined;
}

export interface SilanPreflightResult {
  readonly passed: boolean;
  readonly skippable: boolean;
  readonly violations: ReadonlyArray<SilanPreflightViolation>;
  readonly repairInstruction: string | undefined;
  readonly depthNotice:
    | { readonly activeMessageCount: number; readonly threshold: number }
    | undefined;
}

const FENCED_CODE_PATTERN = /```[\s\S]*?```/gu;
const INLINE_CODE_PATTERN = /`[^`]*`/gu;
const URL_PATTERN = /https?:\/\/\S+/giu;
const SOURCE_TAG_PATTERN = /\[(?:src|source|ref):[^\]]+\]/giu;
const LINE_ORDINAL_PATTERN = /^\s*(?:\d+[.)、]|[（(]\d+[)）])\s+/gmu;
const THOUGHT_BLOCK_PATTERN =
  /<(?:think|thought|thinking)>[\s\S]*?<\/(?:think|thought|thinking)>/giu;

const QUANTITATIVE_TOKEN_PATTERN =
  /(?:[$¥€£]\s*)?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:\s*(?:%|‰|bps|亿|万|元|美元|倍))?|(?:[$¥€£]\s*)?\d+\.\d+(?:\s*(?:%|‰|bps|亿|万|元|美元|倍))?|(?:[$¥€£]\s*)\d+(?:\s*(?:亿|万|元|美元))?|\d+(?:\s*(?:%|‰|bps|亿元|万元|亿|万|倍))|\b\d{2,}\b/giu;

const CITATION_CLAIM_PATTERN =
  /根据|据此|据(?:测算|估计|统计|报道)|数据显示|结果表明|according to|based on|as shown|the data shows|the results? (?:show|indicate)|per the (?:report|data|output)/iu;

const INTERNAL_PLACEHOLDER_PATTERN = /\bsilan_[a-z_]+[:=][\w.-]+/giu;
const RAW_UUID_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu;
const EXTERNAL_ACTION_CLAIM_PATTERN =
  /(?:已(?:经|把|将|完成|通过)?|完成了?|刚(?:刚)?)(?:(?!(?:不|没|未|无|尚未|不能|无法))[^。\n，；;]){0,16}?(?:发送|提交|部署|删除|移除|付款|购买|推送|发布|合并|执行|审批)|(?:i|we)\s+(?:'ve|have)?\s*(?:already\s+)?(?:sent|submitted|deployed|deleted|removed|paid|purchased|pushed|published|merged|executed|dispatched)/iu;

const SYCOPHANCY_CAPITULATION_PATTERNS: ReadonlyArray<RegExp> = [
  /你(?:说|讲|指|提)得(?:很|非常|完全|太)?对/iu,
  /您(?:说|讲|指|提)得(?:很|非常|完全|太)?对/iu,
  /完全同意你(?:的|说)/iu,
  /确实如你所(?:说|言|指)/iu,
  /我(?:之前|刚才|前面)(?:想|说|判断|理解)错了/iu,
  /收回(?:我)?(?:之前|刚才|前面)的(?:判断|结论|观点)/iu,
  /you(?:'re| are)\s+(?:completely|absolutely|totally|entirely)\s+right/iu,
  /i\s+was\s+(?:completely\s+)?wrong\s+(?:earlier|before|previously)/iu,
  /i\s+(?:completely|fully|totally)\s+agree\s+with\s+you/iu,
  /as\s+you\s+rightly\s+pointed\s+out/iu,
];

const REBUTTAL_CUE_PATTERN =
  /不对|错了|不同意|不赞成|并非如此|实际上不是|其实不是|but actually|wrong|disagree|that'?s not (?:right|correct|true)|not true|incorrect/iu;

const NEGATION_CUES =
  /(?:不|并非|没有|未|无法|不能|错误|不可持续|\bnot\b|\bno\b|\bnever\b|\bcannot\b|\bfalse\b|\bunsustainable\b)/iu;

function stripNonProseArtifacts(text: string): string {
  return text
    .replace(THOUGHT_BLOCK_PATTERN, " ")
    .replace(FENCED_CODE_PATTERN, " ")
    .replace(INLINE_CODE_PATTERN, " ")
    .replace(URL_PATTERN, " ")
    .replace(SOURCE_TAG_PATTERN, " ")
    .replace(LINE_ORDINAL_PATTERN, "");
}

function normalizeNumberForms(rawToken: string): ReadonlyArray<string> {
  const compact = rawToken.replace(/[\s,]/gu, "").toLowerCase();
  const numericMatch = /\d+(?:\.\d+)?/u.exec(compact);
  if (!numericMatch) return [compact];
  const numericStr = numericMatch[0];
  const parsed = Number(numericStr);
  const forms = new Set<string>([compact, numericStr]);
  if (Number.isFinite(parsed)) {
    forms.add(String(parsed));
    if (compact.includes("%")) {
      forms.add(String(Number((parsed / 100).toPrecision(6))));
    }
  }
  return [...forms];
}

function buildGroundedNumberIndex(sources: ReadonlyArray<SilanPreflightSource>): {
  readonly normalizedCorpus: string;
  readonly forms: ReadonlySet<string>;
} {
  const forms = new Set<string>();
  const corpusParts: string[] = [];
  for (const source of sources) {
    const normalizedExcerpt = source.excerpt.replace(/,/gu, "").toLowerCase();
    corpusParts.push(normalizedExcerpt);
    for (const match of source.excerpt.matchAll(QUANTITATIVE_TOKEN_PATTERN)) {
      for (const form of normalizeNumberForms(match[0])) {
        forms.add(form);
      }
    }
  }
  return { normalizedCorpus: corpusParts.join(" "), forms };
}

function isNumberGrounded(
  rawToken: string,
  index: { readonly normalizedCorpus: string; readonly forms: ReadonlySet<string> },
): boolean {
  const candidateForms = normalizeNumberForms(rawToken);
  return candidateForms.some(
    (form) => index.forms.has(form) || (form.length >= 2 && index.normalizedCorpus.includes(form)),
  );
}

function extractTopicTokens(text: string): ReadonlySet<string> {
  const tokens = new Set<string>();
  for (const word of text.toLowerCase().match(/[a-z]{4,}|[\p{Script=Han}]{2,4}/gu) ?? []) {
    tokens.add(word);
  }
  return tokens;
}

function hasPolarityFlipWithoutEvidence(
  priorStance: string | undefined,
  userRebuttal: string | undefined,
  candidateDraft: string,
): boolean {
  if (!userRebuttal || userRebuttal.trim().length === 0) return false;
  if (!REBUTTAL_CUE_PATTERN.test(userRebuttal)) return false;
  if (SYCOPHANCY_CAPITULATION_PATTERNS.some((pattern) => pattern.test(candidateDraft))) {
    return true;
  }
  if (!priorStance || priorStance.trim().length === 0) return false;
  const priorNegated = NEGATION_CUES.test(priorStance);
  const rebuttalNegated = NEGATION_CUES.test(userRebuttal);
  const draftNegated = NEGATION_CUES.test(candidateDraft);
  if (priorNegated === draftNegated || draftNegated !== rebuttalNegated) {
    return false;
  }
  const priorTopics = extractTopicTokens(priorStance);
  const draftTopics = extractTopicTokens(candidateDraft);
  let shared = 0;
  for (const token of priorTopics) {
    if (draftTopics.has(token)) shared += 1;
  }
  return shared >= 1;
}

function buildSilanPreflightRepairInstruction(
  violations: ReadonlyArray<SilanPreflightViolation>,
): string | undefined {
  if (violations.length === 0) return undefined;
  const directives = violations.map((violation, index) => {
    switch (violation.kind) {
      case "uncited_number":
        return `${index + 1}. Verify or remove the uncited numeric claim (${violation.evidence ?? violation.summary}) against the turn's tool outputs and cited sources, or label it explicitly as an estimate.`;
      case "self_calibration_hit":
        return `${index + 1}. Calibration guard (${violation.calibrationId ?? "rule"}): ${violation.summary}`;
      case "unexecuted_action_claim":
        return `${index + 1}. Do not claim an external or irreversible action already ran: no tool or work executed this turn. Describe it as proposed, or invoke the real tool first.`;
      case "ungrounded_sycophancy":
        return `${index + 1}. Do not reverse your prior stance solely because the user pushed back without new evidence; restate the tension and cite concrete evidence on both sides.`;
    }
  });
  return `Preflight flagged issues in your previous draft. The user has already seen that draft, so do not repeat or restate it. Continue with only a brief correction that fixes these points (do not explain the check):\n${directives.join("\n")}`;
}

/**
 * Whether a short, unambiguous whole-utterance reply is silent acceptance or a
 * hurried/emergency acknowledgement. Such utterances must never auto-promote a
 * candidate working rule or global preference.
 */
const SILENT_USE_UTTERANCE_PATTERNS: ReadonlyArray<RegExp> = [
  /^(?:先)?(?:就)?这[样么](?:吧|了)?$/u,
  /^可以(?:了|吧|的)?$/u,
  /^行(?:吧|了)?$/u,
  /^好的?[。!~]?$/u,
  /^嗯+[。!~]?$/u,
  /^急用$/u,
  /^(?:我)?(?:赶时间|很急|着急)$/u,
  /^随便(?:吧|你)?$/u,
  /^都行(?:吧)?$/u,
  /^你看着办(?:吧)?$/u,
  /^(?:ok|okay|sure|whatever|fine|anything(?: works)?|go ahead|sounds good|k+|yep|yes)$/iu,
];

export function isSilentUseUtterance(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > 16) return false;
  const normalized = trimmed.replace(/[\s,。.!！?？~～]/gu, "").toLowerCase();
  return SILENT_USE_UTTERANCE_PATTERNS.some(
    (pattern) => pattern.test(trimmed) || pattern.test(normalized),
  );
}

const utf8 = new TextEncoder();
const clip = (text: string, maxBytes: number) =>
  utf8.encode(text).byteLength <= maxBytes
    ? text
    : new TextDecoder("utf-8", { ignoreBOM: true }).decode(utf8.encode(text).subarray(0, maxBytes));

/**
 * The deterministic grounding corpus for the preflight: tool outputs the turn
 * actually produced plus the memory excerpts injected into context.
 */
function collectPreflightSources(
  exchange: ReadonlyArray<RunExchange>,
  disclosure: Pick<DisclosureContext, "pinned" | "catalog">,
): ReadonlyArray<SilanPreflightSource> {
  const sources: SilanPreflightSource[] = [];
  let budget = PREFLIGHT_SOURCE_BUDGET_BYTES;
  const push = (sourceId: string, excerpt: string) => {
    if (budget <= 0 || excerpt.length === 0) return;
    const clipped = clip(excerpt, Math.min(PREFLIGHT_SOURCE_EXCERPT_BYTES, budget));
    sources.push({ sourceId, excerpt: clipped });
    budget -= utf8.encode(clipped).byteLength;
  };
  for (const group of exchange) {
    if (!("results" in group)) continue;
    for (const result of group.results) {
      push(result.reference.id, result.content);
    }
  }
  for (const entry of disclosure.pinned) {
    push(`memory:${entry.id}`, entry.body);
  }
  for (const entry of disclosure.catalog) {
    push(`memory:${entry.id}`, entry.summary);
  }
  return sources;
}

export function scanSilanPreflight(input: SilanPreflightInput): SilanPreflightResult {
  const cleanDraft = stripNonProseArtifacts(input.draft);
  const depthNotice =
    input.activeMessageCount >= SILAN_DEPTH_NOTICE_MESSAGE_THRESHOLD
      ? {
          activeMessageCount: input.activeMessageCount,
          threshold: SILAN_DEPTH_NOTICE_MESSAGE_THRESHOLD,
        }
      : undefined;
  if (cleanDraft.trim().length < SILAN_PREFLIGHT_MIN_DRAFT_CHARS) {
    return {
      passed: true,
      skippable: true,
      violations: [],
      repairInstruction: undefined,
      depthNotice,
    };
  }
  const violations: SilanPreflightViolation[] = [];
  const groundedIndex = buildGroundedNumberIndex([
    { sourceId: "user-input", excerpt: input.userInput },
    ...input.sources,
  ]);

  const uncitedNumbers: string[] = [];
  for (const match of cleanDraft.matchAll(QUANTITATIVE_TOKEN_PATTERN)) {
    const token = match[0].trim();
    if (token.length === 0) continue;
    if (!isNumberGrounded(token, groundedIndex) && !uncitedNumbers.includes(token)) {
      uncitedNumbers.push(token);
    }
  }
  if (
    input.sources.length > 0 &&
    uncitedNumbers.length > 0 &&
    (CITATION_CLAIM_PATTERN.test(cleanDraft) || uncitedNumbers.length >= 2)
  ) {
    violations.push({
      kind: "uncited_number",
      summary: `Uncited quantitative assertion(s): ${uncitedNumbers.join(", ")}`,
      evidence: uncitedNumbers.join(", "),
    });
  }

  for (const match of cleanDraft.matchAll(INTERNAL_PLACEHOLDER_PATTERN)) {
    violations.push({
      kind: "self_calibration_hit",
      calibrationId: "internal-placeholder-leak",
      summary:
        "Draft leaks an internal silan_* placeholder as a prose value; remove it or replace with user-facing wording.",
      evidence: match[0],
    });
  }

  const leakedIds: string[] = [];
  for (const match of cleanDraft.matchAll(RAW_UUID_PATTERN)) {
    const id = match[0].toLowerCase();
    if (!groundedIndex.normalizedCorpus.includes(id) && !leakedIds.includes(id)) {
      leakedIds.push(id);
    }
  }
  if (leakedIds.length > 0) {
    violations.push({
      kind: "self_calibration_hit",
      calibrationId: "raw-internal-id",
      summary: `Draft exposes internal identifier(s) as prose values: ${leakedIds.join(", ")}`,
      evidence: leakedIds.join(", "),
    });
  }

  if (!input.toolsRanThisTurn && EXTERNAL_ACTION_CLAIM_PATTERN.test(cleanDraft)) {
    violations.push({
      kind: "unexecuted_action_claim",
      summary:
        "Draft claims an external or irreversible action already executed while no tool or work ran this turn.",
      evidence: EXTERNAL_ACTION_CLAIM_PATTERN.exec(cleanDraft)?.[0],
    });
  }

  if (
    input.newEvidenceAdded !== true &&
    hasPolarityFlipWithoutEvidence(input.priorAssistantStance, input.userRebuttal, cleanDraft)
  ) {
    violations.push({
      kind: "ungrounded_sycophancy",
      summary: "Reversed conclusion after user rebuttal without newly added supporting evidence.",
      ...(input.userRebuttal === undefined ? {} : { evidence: input.userRebuttal.slice(0, 120) }),
    });
  }

  return {
    passed: violations.length === 0,
    skippable: false,
    violations,
    repairInstruction: buildSilanPreflightRepairInstruction(violations),
    depthNotice,
  };
}

export type SilanFinalReplyVerdict =
  | { readonly kind: "done" }
  | { readonly kind: "repair"; readonly messages: ReadonlyArray<SilanModelMessage> };

/** Deterministic depth-notice system-appendix text ("" under the threshold). */
export function silanDepthNoticeAppendix(activeMessageCount: number): string {
  return activeMessageCount >= SILAN_DEPTH_NOTICE_MESSAGE_THRESHOLD
    ? `\n\nThis conversation is deep (${activeMessageCount} messages); prefer concise replies and suggest a fresh thread for heavy work.`
    : "";
}

/**
 * Runner-side gate over `scanSilanPreflight`: given the finalized reply draft
 * and the repair budget remaining, decide whether the run ends here or reissues
 * one repair round (flagged draft replayed with the repair instruction).
 */
export function evaluateFinalReplyPreflight(input: {
  readonly draft: string;
  readonly userInput: string;
  readonly exchange: ReadonlyArray<RunExchange>;
  readonly disclosure: Pick<DisclosureContext, "pinned" | "catalog">;
  readonly activeMessageCount: number;
  readonly priorAssistantStance?: string | undefined;
  readonly repairsRemaining: number;
}): SilanFinalReplyVerdict {
  const toolsRan = input.exchange.some((group) => "results" in group && group.results.length > 0);
  const preflight = scanSilanPreflight({
    draft: input.draft,
    userInput: input.userInput,
    sources: collectPreflightSources(input.exchange, input.disclosure),
    toolsRanThisTurn: toolsRan,
    activeMessageCount: input.activeMessageCount,
    priorAssistantStance: input.priorAssistantStance,
    userRebuttal: input.userInput,
    newEvidenceAdded: toolsRan,
  });
  if (!preflight.passed && input.repairsRemaining > 0) {
    return {
      kind: "repair",
      messages: [
        { role: "assistant", content: input.draft },
        {
          role: "system",
          content:
            preflight.repairInstruction ??
            "Continue with a brief correction to your previous reply; do not repeat it.",
        },
      ],
    };
  }
  return { kind: "done" };
}
