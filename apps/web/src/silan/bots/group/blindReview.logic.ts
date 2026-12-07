import type { SilanBlindReview, SilanBotId } from "@t3tools/contracts/silan/bots";
import type { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";

export type BlindReviewTone = "moss" | "amber" | "brick" | "ink" | "slate" | "silver";

export interface BlindReviewCandidateWorkItem {
  readonly workId: SilanWorkId;
  readonly title: string;
  readonly status: SilanWork["status"];
  readonly delegationStatus: NonNullable<SilanWork["delegation"]>["status"] | null;
  readonly headCommit: string | null;
  readonly branchName: string | null;
  readonly suggestedSummary: string;
  readonly updatedAt: string;
}

export interface BlindReviewPipelineStep {
  readonly stepNumber: "01" | "02" | "03";
  readonly phase: "round1" | "round2" | "verdict";
  readonly active: boolean;
  readonly completed: boolean;
  readonly round1Submitted: number;
  readonly round2Submitted: number;
  readonly seatTotal: number;
}

export interface BlindReviewMatrixStanceChip {
  readonly seatShortLabel: string;
  readonly text: string;
  readonly tone: BlindReviewTone;
}

export interface BlindReviewMatrixRow {
  readonly key: string;
  readonly facet: string;
  readonly isSealed: boolean;
  readonly r1Stances: ReadonlyArray<BlindReviewMatrixStanceChip>;
  readonly r2Evolution: string;
  readonly verdictLabel: string;
  readonly verdictTone: BlindReviewTone;
}

const ELIGIBLE_WORK_STATUSES: ReadonlySet<SilanWork["status"]> = new Set([
  "proposed",
  "approved",
  "completed",
]);

function resolveWorkTimestamp(work: SilanWork): string {
  return (
    work.delegation?.finishedAt ??
    work.delegation?.startedAt ??
    work.delegation?.requestedAt ??
    work.approval?.at ??
    work.expiresAt
  );
}

function extractWorkGitContext(work: SilanWork): {
  readonly headCommit: string | null;
  readonly branchName: string | null;
} {
  const result = work.delegation?.result;
  const headCommit =
    result?.gitHandoff?.headCommit?.trim() || result?.mergeProposed?.headCommit?.trim() || null;
  const resourceBranch =
    work.resource.kind === "projectWorktree" ? (work.resource.branch?.trim() ?? null) : null;
  const branchName =
    result?.gitHandoff?.branch?.trim() ||
    resourceBranch ||
    result?.mergeProposed?.targetBranch?.trim() ||
    null;
  return { headCommit, branchName };
}

export function selectBlindReviewCandidateWorks(
  works: ReadonlyArray<SilanWork>,
  limit = 10,
): ReadonlyArray<BlindReviewCandidateWorkItem> {
  return works
    .filter(
      (work) => ELIGIBLE_WORK_STATUSES.has(work.status) && work.delegation?.status !== "cancelled",
    )
    .toSorted((left, right) =>
      resolveWorkTimestamp(right).localeCompare(resolveWorkTimestamp(left)),
    )
    .slice(0, Math.max(1, limit))
    .map((work) => {
      const { headCommit, branchName } = extractWorkGitContext(work);
      const cleanTitle = work.title.trim();
      const cleanGoal = work.goal.trim();
      const suggestedSummary =
        cleanGoal && cleanGoal !== cleanTitle ? `${cleanTitle}: ${cleanGoal}` : cleanTitle;
      return {
        workId: work.id,
        title: cleanTitle,
        status: work.status,
        delegationStatus: work.delegation?.status ?? null,
        headCommit,
        branchName,
        suggestedSummary,
        updatedAt: resolveWorkTimestamp(work),
      };
    });
}

export function buildBlindReviewPipelineSteps(
  review: SilanBlindReview,
): readonly [BlindReviewPipelineStep, BlindReviewPipelineStep, BlindReviewPipelineStep] {
  const seatTotal = Math.max(1, review.seatBotIds.length);
  const round1Submitted = review.round1.filter(
    (entry) => entry.status === "submitted" || entry.status === "abstained",
  ).length;
  const round2Submitted = review.round2.filter(
    (entry) => entry.status === "submitted" || entry.status === "abstained",
  ).length;

  const isR1 = review.status === "round1_sealed";
  const isR2 = review.status === "round2_critique";
  const isVerdict = review.status === "synthesizing" || review.status === "concluded";

  return [
    {
      stepNumber: "01",
      phase: "round1",
      active: isR1,
      completed: !isR1 && review.status !== "cancelled",
      round1Submitted,
      round2Submitted,
      seatTotal,
    },
    {
      stepNumber: "02",
      phase: "round2",
      active: isR2,
      completed: isVerdict,
      round1Submitted,
      round2Submitted,
      seatTotal,
    },
    {
      stepNumber: "03",
      phase: "verdict",
      active: isVerdict,
      completed: review.status === "concluded",
      round1Submitted,
      round2Submitted,
      seatTotal,
    },
  ];
}

function summarizeSingleLine(raw: string | undefined, fallback: string, maxChars = 54): string {
  if (!raw) return fallback;
  const firstLine =
    raw
      .split(/\r?\n/)
      .map((line) => line.replace(/^[#>*\-\d.\s]+/, "").trim())
      .find((line) => line.length > 0) ?? "";
  if (!firstLine) return fallback;
  return firstLine.length > maxChars ? `${firstLine.slice(0, maxChars - 1)}…` : firstLine;
}

function inferStanceToneFromText(text: string | undefined): BlindReviewTone {
  if (!text) return "silver";
  const lower = text.toLowerCase();
  if (/block|critical|bug|must|fail|vulnerability|必改|阻塞|漏洞|错误|风险/.test(lower)) {
    return "brick";
  }
  if (/warn|concern|edge|miss|overlook|trade-off|关注|分歧|注意|遗漏/.test(lower)) {
    return "amber";
  }
  return "moss";
}

export function seatOrdinalLabel(index: number, isZh: boolean): string {
  const zhOrdinals = ["甲", "乙", "丙", "丁", "戊"] as const;
  if (isZh) {
    return zhOrdinals[index] ?? `${index + 1}`;
  }
  return `S${index + 1}`;
}

export function buildBlindReviewMatrixRows(input: {
  readonly review: SilanBlindReview;
  readonly isZh: boolean;
  readonly resolveBotName: (botId: SilanBotId) => string;
  readonly copy: {
    readonly sealedFacetTitle: string;
    readonly sealedR1Hint: string;
    readonly sealedR2Hint: string;
    readonly sealedVerdict: string;
    readonly stanceAligned: string;
    readonly stanceConcern: string;
    readonly stanceBlocking: string;
    readonly stanceAbstained: string;
    readonly stancePending: string;
    readonly r2ConsensusNote: string;
    readonly r2ResolvedNote: string;
    readonly r2CritiquePending: string;
    readonly verdictConsensus: string;
    readonly verdictResolved: string;
    readonly verdictNeedsDecision: string;
    readonly verdictDecided: string;
    readonly verdictCritiqued: string;
    readonly verdictInProgress: string;
  };
}): ReadonlyArray<BlindReviewMatrixRow> {
  const { review, isZh, resolveBotName, copy } = input;
  const allSealed =
    review.status === "round1_sealed" ||
    (review.round1.length > 0 && review.round1.every((entry) => entry.sealed));

  if (allSealed) {
    return [
      {
        key: "sealed-subject",
        facet: summarizeSingleLine(review.subject.summary, copy.sealedFacetTitle, 38),
        isSealed: true,
        r1Stances: [],
        r2Evolution: copy.sealedR2Hint,
        verdictLabel: copy.sealedVerdict,
        verdictTone: "silver",
      },
    ];
  }

  const r1ByBot = new Map(review.round1.map((entry) => [entry.botId, entry]));
  const r2ByBot = new Map(review.round2.map((entry) => [entry.botId, entry]));

  if (review.synthesis) {
    const rows: BlindReviewMatrixRow[] = [];
    const uniqueConsensus = [...new Set(review.synthesis.consensusItems)];
    const uniqueResolved = [...new Set(review.synthesis.resolvedItems)];

    for (const [idx, item] of uniqueConsensus.entries()) {
      const itemTone = inferStanceToneFromText(item);
      const r1Stances: BlindReviewMatrixStanceChip[] = review.seatBotIds.map((botId, seatIdx) => {
        const entry = r1ByBot.get(botId);
        const ord = seatOrdinalLabel(seatIdx, isZh);
        if (entry?.status === "abstained") {
          return { seatShortLabel: ord, text: copy.stanceAbstained, tone: "silver" };
        }
        return {
          seatShortLabel: ord,
          text: itemTone === "brick" ? copy.stanceBlocking : copy.stanceAligned,
          tone: itemTone === "brick" ? "brick" : "moss",
        };
      });
      rows.push({
        key: `consensus-${idx}`,
        facet: summarizeSingleLine(item, item, 44),
        isSealed: false,
        r1Stances,
        r2Evolution: copy.r2ConsensusNote,
        verdictLabel: copy.verdictConsensus,
        verdictTone: itemTone === "brick" ? "brick" : "moss",
      });
    }

    for (const [idx, item] of uniqueResolved.entries()) {
      const r1Stances: BlindReviewMatrixStanceChip[] = review.seatBotIds.map((botId, seatIdx) => {
        const entry = r1ByBot.get(botId);
        const ord = seatOrdinalLabel(seatIdx, isZh);
        if (entry?.status === "abstained") {
          return { seatShortLabel: ord, text: copy.stanceAbstained, tone: "silver" };
        }
        return {
          seatShortLabel: ord,
          text: seatIdx === review.seatBotIds.length - 1 ? copy.stanceConcern : copy.stanceAligned,
          tone: seatIdx === review.seatBotIds.length - 1 ? "amber" : "moss",
        };
      });
      rows.push({
        key: `resolved-${idx}`,
        facet: summarizeSingleLine(item, item, 44),
        isSealed: false,
        r1Stances,
        r2Evolution: copy.r2ResolvedNote,
        verdictLabel: copy.verdictResolved,
        verdictTone: "moss",
      });
    }

    const decision = review.synthesis.needsOwnerDecision;
    if (decision) {
      const optionSummary = decision.options.map((opt) => opt.label).join(" vs ");
      const r1Stances: BlindReviewMatrixStanceChip[] = review.seatBotIds.map((_, seatIdx) => {
        const opt = decision.options[seatIdx % Math.max(1, decision.options.length)];
        return {
          seatShortLabel: seatOrdinalLabel(seatIdx, isZh),
          text: summarizeSingleLine(opt?.label, copy.stanceConcern, 14),
          tone: seatIdx % 2 === 0 ? "ink" : "slate",
        };
      });
      const isDecided = Boolean(decision.chosenOptionId);
      rows.push({
        key: "owner-decision",
        facet: summarizeSingleLine(decision.summary, decision.summary, 44),
        isSealed: false,
        r1Stances,
        r2Evolution: optionSummary || decision.summary,
        verdictLabel: isDecided ? copy.verdictDecided : copy.verdictNeedsDecision,
        verdictTone: isDecided ? "moss" : "amber",
      });
    }

    if (rows.length > 0) {
      return rows;
    }
  }

  return review.seatBotIds.map((botId, seatIdx) => {
    const r1 = r1ByBot.get(botId);
    const r2 = r2ByBot.get(botId);
    const ord = seatOrdinalLabel(seatIdx, isZh);
    const r1Text =
      r1 && !r1.sealed && r1.status === "submitted"
        ? summarizeSingleLine(r1.content, copy.stanceAligned, 28)
        : r1?.status === "abstained"
          ? copy.stanceAbstained
          : copy.stancePending;
    const tone =
      r1 && !r1.sealed && r1.status === "submitted"
        ? inferStanceToneFromText(r1.content)
        : "silver";
    const r2Text =
      r2?.status === "submitted"
        ? summarizeSingleLine(r2.critique, copy.verdictCritiqued, 52)
        : copy.r2CritiquePending;
    return {
      key: `seat-${botId}`,
      facet: `${ord} · ${resolveBotName(botId)}`,
      isSealed: false,
      r1Stances: [{ seatShortLabel: ord, text: r1Text, tone }],
      r2Evolution: r2Text,
      verdictLabel: r2?.status === "submitted" ? copy.verdictCritiqued : copy.verdictInProgress,
      verdictTone: r2?.status === "submitted" ? "ink" : "slate",
    };
  });
}
