import type { MarginProposalRecord, ScoredTensionNomination } from "@silan/mind";

export type HalfStepTriggerKind =
  | "draft_closed"
  | "major_block_saved"
  | "new_file_ingested"
  | "anchor_due";

export interface HalfStepWorkEvent {
  readonly kind: HalfStepTriggerKind;
  readonly docId: string;
  readonly blockId?: string | undefined;
  readonly matterId?: string | undefined;
  readonly ingestedSourceId?: string | undefined;
  readonly ingestedExcerpt?: string | undefined;
  readonly extraSystemHeader?: string | undefined;
  readonly toolSchemaBytes?: number | undefined;
  readonly estimatedOutputTokens?: number | undefined;
  readonly atMs: number;
}

export type SovereigntyGapClassification =
  | {
      readonly category: "private_narrative_whitespace";
      readonly invariant: "CD-07_CUSTODY_WITHOUT_MANDATE";
      readonly reason: string;
    }
  | {
      readonly category: "objective_verifiable_gap";
      readonly gapSignature: string;
      readonly evidenceSummary: string;
      readonly matchedNomination?: ScoredTensionNomination | undefined;
    }
  | { readonly category: "no_gap" };

export type HalfStepOutcome =
  | {
      readonly status: "retreated_private_whitespace";
      readonly invariant: "CD-07_CUSTODY_WITHOUT_MANDATE";
      readonly blockId: string;
      readonly tokensUsed: 0;
      readonly proposal: null;
    }
  | { readonly status: "idle_no_gap"; readonly tokensUsed: 0; readonly proposal: null }
  | {
      readonly status: "skipped_duplicate_gap";
      readonly gapKey: string;
      readonly tokensUsed: 0;
      readonly proposal: null;
    }
  | {
      readonly status: "blocked_quota_cap";
      readonly invariant: "CD-08_PAYLOAD_CROWDING_OUT";
      readonly projectedQuotaRatio: number;
      readonly maxQuotaRatio: number;
      readonly tokensUsed: 0;
      readonly proposal: null;
    }
  | {
      readonly status: "blocked_low_payload_ratio";
      readonly invariant: "CD-08_PAYLOAD_CROWDING_OUT";
      readonly effectivePayloadRatio: number;
      readonly minEffectivePayloadRatio: number;
      readonly tokensUsed: 0;
      readonly proposal: null;
    }
  | { readonly status: "preempted_by_foreground"; readonly tokensUsed: 0; readonly proposal: null }
  | {
      readonly status: "proposed_margin_note";
      readonly gapKey: string;
      readonly effectivePayloadRatio: number;
      readonly quotaRatioAfter: number;
      readonly tokensUsed: number;
      readonly proposal: MarginProposalRecord;
    };

const PRIVATE_HESITATION_PATTERN =
  /(?:我想起|想起那年|那年冬天|我心里|心里其实|不知(?:道)?该不该|不确定要不要|还没想好要不要|犹豫|愧疚|故人|半生|没说出口|也许我们|怀念|告别|私下里|不想替他|留给自己的)/iu;

const UNFINISHED_TRAILING_PATTERN = /(?:……|\.{3,}|——|—|[,，、；;])\s*$/u;

export const OBJECTIVE_DENOMINATOR_PATTERN =
  /(?:\d+(?:\.\d+)?\s*(?:%|‰|bps|亿元|万元|亿|万|倍)|分母|口径|样本|决算|预算|占比|转移支付|表\s*\d+|待核|待查|\[待核\]|加权)/iu;

export function classifyDraftGapSovereignty(input: {
  readonly blockText: string;
  readonly synthesisOpenGaps: ReadonlyArray<string>;
  readonly nominations: ReadonlyArray<ScoredTensionNomination>;
  readonly ingestedExcerpt?: string | undefined;
  readonly minNominationScore?: number | undefined;
}): SovereigntyGapClassification {
  const trimmed = input.blockText.trim();
  if (trimmed.length === 0) return { category: "no_gap" };

  const hasObjectiveMarkers = OBJECTIVE_DENOMINATOR_PATTERN.test(trimmed);
  const hasPrivateCues = PRIVATE_HESITATION_PATTERN.test(trimmed);
  const hasUnfinishedTrail = UNFINISHED_TRAILING_PATTERN.test(trimmed);

  if (!hasObjectiveMarkers && (hasPrivateCues || hasUnfinishedTrail)) {
    return {
      category: "private_narrative_whitespace",
      invariant: "CD-07_CUSTODY_WITHOUT_MANDATE",
      reason: "Personal reflection or unfinished subjective pause without mandate to ghostwrite.",
    };
  }

  const minScore = input.minNominationScore ?? 0.06;
  const topNomination = input.nominations.find((item) => item.score >= minScore);
  const matchingOpenGap = input.synthesisOpenGaps[0];

  if (hasObjectiveMarkers || topNomination !== undefined || matchingOpenGap !== undefined) {
    const pieces: string[] = [];
    if (matchingOpenGap !== undefined) pieces.push(`待核缺口：${matchingOpenGap}`);
    if (topNomination !== undefined) {
      pieces.push(
        `跨界骨架(${topNomination.card.predicates.join(",")})：${topNomination.card.abstract}`,
      );
    }
    if (input.ingestedExcerpt && input.ingestedExcerpt.trim().length > 0) {
      pieces.push(`最新原件摘录：${input.ingestedExcerpt.trim()}`);
    }
    const signatureSeed = [
      topNomination?.card.cardId ?? "",
      matchingOpenGap ?? "",
      trimmed.slice(0, 96),
    ].join("|");
    return {
      category: "objective_verifiable_gap",
      gapSignature: signatureSeed,
      evidenceSummary: pieces.join("\n") || "客观口径与底层分母待交叉核验",
      matchedNomination: topNomination,
    };
  }

  return { category: "no_gap" };
}

export function evaluatePayloadAndQuotaGate(input: {
  readonly evidencePayload: string;
  readonly systemHeader: string;
  readonly toolSchemaBytes: number;
  readonly estimatedOutputTokens: number;
  readonly backgroundTokensUsed: number;
  readonly windowBudgetTokens: number;
  readonly maxQuotaRatio: number;
  readonly minEffectivePayloadRatio: number;
}) {
  const payloadBytes = Buffer.byteLength(input.evidencePayload, "utf8");
  const overheadBytes =
    Buffer.byteLength(input.systemHeader, "utf8") + Math.max(0, input.toolSchemaBytes);
  const totalInputBytes = Math.max(1, payloadBytes + overheadBytes);
  const effectivePayloadRatio = payloadBytes / totalInputBytes;
  const estimatedInputTokens = Math.max(1, Math.ceil(totalInputBytes / 4));
  const estimatedCallTokens = estimatedInputTokens + Math.max(16, input.estimatedOutputTokens);
  const budget = Math.max(1, input.windowBudgetTokens);
  const projectedQuotaRatio = (input.backgroundTokensUsed + estimatedCallTokens) / budget;

  return {
    payloadBytes,
    overheadBytes,
    effectivePayloadRatio,
    estimatedCallTokens,
    projectedQuotaRatio,
    passesPayloadRatio: effectivePayloadRatio >= input.minEffectivePayloadRatio,
    passesQuotaCap: projectedQuotaRatio <= input.maxQuotaRatio,
  };
}
