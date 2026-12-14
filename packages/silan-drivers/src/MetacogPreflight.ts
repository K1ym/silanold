import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type { DriverModelRequest, ModelDriverClient } from "./ModelTypes.ts";

export type MetacogViolationKind =
  | "uncited_number"
  | "self_calibration_hit"
  | "approaching_degrade_turn"
  | "ungrounded_sycophancy";

export interface CitedSourceSnippet {
  readonly sourceId: string;
  readonly excerpt: string;
  readonly numbers?: ReadonlyArray<string> | undefined;
}

export interface SelfCalibrationEntry {
  readonly id: string;
  readonly pattern: string;
  readonly isRegex?: boolean | undefined;
  readonly description: string;
  readonly requiredCheck: string;
}

export interface MetacogViolation {
  readonly kind: MetacogViolationKind;
  readonly summary: string;
  readonly evidence?: string | undefined;
  readonly calibrationId?: string | undefined;
}

export interface MetacogPreflightInput {
  readonly candidateDraft: string;
  readonly citedSources: ReadonlyArray<CitedSourceSnippet>;
  readonly selfCalibration?: ReadonlyArray<SelfCalibrationEntry> | undefined;
  readonly currentTurn?: number | undefined;
  readonly degradeTurn?: number | undefined;
  readonly degradeLeadTurns?: number | undefined;
  readonly priorAssistantStance?: string | undefined;
  readonly userRebuttal?: string | undefined;
  readonly newEvidenceAdded?: boolean | undefined;
}

export interface MetacogPreflightResult {
  readonly passed: boolean;
  readonly violations: ReadonlyArray<MetacogViolation>;
  readonly repairInstruction: string | undefined;
}

export interface MetacogPreflightOptions<R = never> {
  readonly fastModelClient?: ModelDriverClient<R> | undefined;
  readonly fastModelName?: string | undefined;
  readonly timeoutMs?: number | undefined;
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

function buildGroundedNumberIndex(sources: ReadonlyArray<CitedSourceSnippet>): {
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
    for (const explicit of source.numbers ?? []) {
      corpusParts.push(explicit.replace(/,/gu, "").toLowerCase());
      for (const form of normalizeNumberForms(explicit)) {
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

function matchesCalibrationPattern(entry: SelfCalibrationEntry, draft: string): string | undefined {
  const patternText = entry.pattern.trim();
  if (patternText.length === 0) return undefined;
  if (entry.isRegex === true) {
    try {
      const regex = new RegExp(patternText, "iu");
      return regex.exec(draft)?.[0];
    } catch {
      return undefined;
    }
  }
  const lowerDraft = draft.toLowerCase();
  const lowerPattern = patternText.toLowerCase();
  const hitIndex = lowerDraft.indexOf(lowerPattern);
  return hitIndex === -1 ? undefined : draft.slice(hitIndex, hitIndex + patternText.length);
}

export function buildMetacogRepairInstruction(
  violations: ReadonlyArray<MetacogViolation>,
): string | undefined {
  if (violations.length === 0) return undefined;
  const directives = violations.map((violation, index) => {
    switch (violation.kind) {
      case "uncited_number":
        return `${index + 1}. Verify or remove uncited numeric claim (${violation.evidence ?? violation.summary}) against cited source excerpts.`;
      case "self_calibration_hit":
        return `${index + 1}. Self-calibration guard (${violation.calibrationId ?? "rule"}): ${violation.summary}`;
      case "approaching_degrade_turn":
        return `${index + 1}. Session is approaching its degradation turn (${violation.summary}); compress state into Living Synthesis for window handoff.`;
      case "ungrounded_sycophancy":
        return `${index + 1}. Do not reverse your prior stance solely because the user pushed back without new evidence; restate the tension and cite concrete evidence on both sides.`;
    }
  });
  return `Revise draft before delivery:\n${directives.join("\n")}`;
}

export function scanMetacogDeterministic(input: MetacogPreflightInput): MetacogPreflightResult {
  const violations: MetacogViolation[] = [];
  const cleanDraft = stripNonProseArtifacts(input.candidateDraft);
  const groundedIndex = buildGroundedNumberIndex(input.citedSources);

  const uncitedNumbers: string[] = [];
  for (const match of cleanDraft.matchAll(QUANTITATIVE_TOKEN_PATTERN)) {
    const token = match[0].trim();
    if (token.length === 0) continue;
    if (!isNumberGrounded(token, groundedIndex) && !uncitedNumbers.includes(token)) {
      uncitedNumbers.push(token);
    }
  }
  if (uncitedNumbers.length > 0) {
    violations.push({
      kind: "uncited_number",
      summary: `Uncited quantitative assertion(s): ${uncitedNumbers.join(", ")}`,
      evidence: uncitedNumbers.join(", "),
    });
  }

  for (const entry of input.selfCalibration ?? []) {
    const matched = matchesCalibrationPattern(entry, input.candidateDraft);
    if (matched !== undefined) {
      violations.push({
        kind: "self_calibration_hit",
        calibrationId: entry.id,
        summary: `${entry.description} Required check: ${entry.requiredCheck}`,
        evidence: matched,
      });
    }
  }

  if (input.currentTurn !== undefined && input.degradeTurn !== undefined && input.degradeTurn > 0) {
    const lead = Math.max(0, input.degradeLeadTurns ?? 2);
    const threshold = Math.max(1, input.degradeTurn - lead);
    if (input.currentTurn >= threshold) {
      violations.push({
        kind: "approaching_degrade_turn",
        summary: `turn ${input.currentTurn} reached handoff threshold ${threshold} (degradeTurn=${input.degradeTurn})`,
        evidence: `${input.currentTurn}/${input.degradeTurn}`,
      });
    }
  }

  if (
    input.newEvidenceAdded !== true &&
    hasPolarityFlipWithoutEvidence(
      input.priorAssistantStance,
      input.userRebuttal,
      input.candidateDraft,
    )
  ) {
    violations.push({
      kind: "ungrounded_sycophancy",
      summary: "Reversed conclusion after user rebuttal without newly added supporting evidence.",
      ...(input.userRebuttal === undefined ? {} : { evidence: input.userRebuttal.slice(0, 120) }),
    });
  }

  return {
    passed: violations.length === 0,
    violations,
    repairInstruction: buildMetacogRepairInstruction(violations),
  };
}

const FastModelVerdictSchema = Schema.fromJsonString(
  Schema.Struct({
    violations: Schema.Array(
      Schema.Struct({
        kind: Schema.Literals([
          "uncited_number",
          "self_calibration_hit",
          "approaching_degrade_turn",
          "ungrounded_sycophancy",
        ]),
        summary: Schema.String,
        evidence: Schema.optional(Schema.String),
      }),
    ),
  }),
);
const decodeFastModelVerdict = Schema.decodeUnknownResult(FastModelVerdictSchema);

function extractJsonObjectSlice(raw: string): string {
  const withoutThoughts = raw.replace(THOUGHT_BLOCK_PATTERN, "").trim();
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/iu.exec(withoutThoughts);
  const candidate = fenceMatch?.[1]?.trim() ?? withoutThoughts;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  return start >= 0 && end > start ? candidate.slice(start, end + 1) : candidate;
}

function buildFastReviewerRequest(input: MetacogPreflightInput, model: string): DriverModelRequest {
  const sourcesBlock = input.citedSources
    .map((src) => `[${src.sourceId}] ${src.excerpt}`)
    .join("\n");
  const calibrationBlock = (input.selfCalibration ?? [])
    .map((entry) => `[${entry.id}] ${entry.description} -> ${entry.requiredCheck}`)
    .join("\n");
  return {
    model,
    temperature: 0,
    maxTokens: 256,
    messages: [
      {
        role: "system",
        content:
          'Audit the candidate draft for uncited_number, self_calibration_hit, or ungrounded_sycophancy. Respond ONLY with JSON: {"violations":[{"kind":"...","summary":"...","evidence":"..."}]}.',
      },
      {
        role: "user",
        content: [
          `Sources:\n${sourcesBlock || "(none)"}`,
          calibrationBlock ? `Calibration:\n${calibrationBlock}` : "",
          input.priorAssistantStance ? `Prior stance: ${input.priorAssistantStance}` : "",
          input.userRebuttal ? `User rebuttal: ${input.userRebuttal}` : "",
          `New evidence added: ${input.newEvidenceAdded === true ? "yes" : "no"}`,
          `Candidate draft:\n${input.candidateDraft}`,
        ]
          .filter((part) => part.length > 0)
          .join("\n\n"),
      },
    ],
  };
}

export const runMetacogPreflight = Effect.fn("SilanDrivers.MetacogPreflight.run")(function* <
  R = never,
>(input: MetacogPreflightInput, options?: MetacogPreflightOptions<R>) {
  const deterministic = scanMetacogDeterministic(input);
  if (!options?.fastModelClient) {
    return deterministic;
  }

  const budgetMs = Math.max(1, options.timeoutMs ?? 200);
  const request = buildFastReviewerRequest(input, options.fastModelName ?? "local-fast");
  const maybeRaw = yield* options.fastModelClient
    .completeText(request)
    .pipe(Effect.option, Effect.timeoutOption(budgetMs));

  if (Option.isNone(maybeRaw) || Option.isNone(maybeRaw.value)) {
    return deterministic;
  }

  const decoded = decodeFastModelVerdict(extractJsonObjectSlice(maybeRaw.value.value));
  if (Result.isFailure(decoded) || decoded.success.violations.length === 0) {
    return deterministic;
  }

  const merged: MetacogViolation[] = [...deterministic.violations];
  for (const item of decoded.success.violations) {
    const duplicate = merged.some(
      (existing) =>
        existing.kind === item.kind &&
        (existing.evidence === item.evidence || existing.summary === item.summary),
    );
    if (!duplicate) {
      merged.push({
        kind: item.kind,
        summary: item.summary,
        ...(item.evidence === undefined ? {} : { evidence: item.evidence }),
      });
    }
  }

  return {
    passed: merged.length === 0,
    violations: merged,
    repairInstruction: buildMetacogRepairInstruction(merged),
  } satisfies MetacogPreflightResult;
});
