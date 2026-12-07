import {
  collectHighRiskWorkPaths,
  type SilanWork,
  type SilanWorkBlindReviewReceipt,
  type SilanWorkEvalReceipt,
  type SilanWorkId,
  type SilanWorkProgress,
  type SilanWorkValidationTarget,
} from "@t3tools/contracts/silan/work";

import {
  resolveWorkGateStatus,
  shortGitSha,
} from "../../../components/silan/SilanWorkGitHandoffPanel.logic";

export interface MicroDiffBarWidths {
  readonly addWidthPx: number;
  readonly delWidthPx: number;
}

export interface WorkDiffCounts {
  readonly filesCount: number;
  readonly insertions: number;
  readonly deletions: number;
  readonly hasLineCounts: boolean;
}

export type WorkMatrixBlindReviewCell =
  | { readonly kind: "running" }
  | { readonly kind: "needs_decision"; readonly optionCount: number; readonly reviewId: string }
  | { readonly kind: "decided"; readonly optionId: string }
  | { readonly kind: "approved"; readonly reVerified: boolean }
  | { readonly kind: "changes_requested"; readonly blockingCount: number }
  | { readonly kind: "none" };

export type WorkMatrixGateCell =
  | { readonly kind: "running"; readonly phase: string }
  | { readonly kind: "passed"; readonly countBadge: string | null }
  | { readonly kind: "failed" }
  | { readonly kind: "stale" }
  | { readonly kind: "none" };

export type WorkMatrixEvalCell =
  | { readonly kind: "running" }
  | {
      readonly kind: "completed";
      readonly allPassed: boolean;
      readonly passedCases: number;
      readonly totalCases: number;
      readonly deltaPercent: number | null;
    }
  | { readonly kind: "none" };

export interface WorkMatrixLineageCell {
  readonly baseSha: string | null;
  readonly headSha: string | null;
  readonly mergedBranch: string | null;
  readonly mergedSha: string | null;
}

export interface WorkHealthMatrixRow {
  readonly work: SilanWork;
  readonly diff: WorkDiffCounts & { readonly bar: MicroDiffBarWidths };
  readonly blindReview: WorkMatrixBlindReviewCell;
  readonly gate: WorkMatrixGateCell;
  readonly eval: WorkMatrixEvalCell;
  readonly lineage: WorkMatrixLineageCell;
}

export interface PendingBlindReviewDecisionItem {
  readonly work: SilanWork;
  readonly attempt: number;
  readonly headCommit: string;
  readonly receipt: SilanWorkBlindReviewReceipt;
}

export interface LinearMergeCommitNode {
  readonly key: string;
  readonly cx: number;
  readonly sha: string;
  readonly topLabel: string;
  readonly subLabel: string;
  readonly kind: "base" | "mid" | "head";
}

export interface LinearMergeCommitChainLayout {
  readonly viewBoxWidth: number;
  readonly viewBoxHeight: number;
  readonly cy: number;
  readonly isMerged: boolean;
  readonly segments: ReadonlyArray<{ readonly x1: number; readonly x2: number }>;
  readonly nodes: ReadonlyArray<LinearMergeCommitNode>;
}

export interface WorkMergeProposalEntry {
  readonly work: SilanWork;
  readonly targetBranch: string;
  readonly baseCommit: string;
  readonly headCommit: string;
  readonly aheadCount: number;
  readonly highRiskPaths: ReadonlyArray<string>;
  readonly behindTarget: boolean;
  readonly isMerged: boolean;
  readonly mergedCommit: string | null;
  readonly diff: WorkDiffCounts;
}

export function computeMicroDiffBar36(
  insertions: number,
  deletions: number,
  maxTotal = 0,
): MicroDiffBarWidths {
  const safeAdd = Math.max(0, insertions);
  const safeDel = Math.max(0, deletions);
  const total = safeAdd + safeDel;
  if (total === 0) return { addWidthPx: 0, delWidthPx: 0 };

  const denom = Math.max(total, maxTotal, 1);
  let addWidthPx = safeAdd > 0 ? Math.max(4, Math.round((safeAdd / denom) * 26)) : 0;
  let delWidthPx = safeDel > 0 ? Math.max(2, Math.round((safeDel / denom) * 10)) : 0;

  if (addWidthPx + delWidthPx > 36) {
    if (safeAdd > 0 && safeDel > 0) {
      addWidthPx = Math.max(4, Math.min(34, Math.round((safeAdd / total) * 36)));
      delWidthPx = Math.max(2, 36 - addWidthPx);
      if (addWidthPx + delWidthPx > 36) {
        addWidthPx = 36 - delWidthPx;
      }
    } else if (safeAdd > 0) {
      addWidthPx = 36;
      delWidthPx = 0;
    } else {
      addWidthPx = 0;
      delWidthPx = 36;
    }
  }
  return { addWidthPx, delWidthPx };
}

export function resolveWorkDiffCounts(
  work: SilanWork,
  progress?: SilanWorkProgress | undefined,
): WorkDiffCounts {
  const handoff = work.delegation?.result?.gitHandoff;
  if (handoff) {
    return {
      filesCount: handoff.diffStat.filesChanged,
      insertions: handoff.diffStat.insertions,
      deletions: handoff.diffStat.deletions,
      hasLineCounts: true,
    };
  }
  const effectiveProgress = progress ?? work.delegation?.progress;
  let insertions = 0;
  let deletions = 0;
  let hasLineCounts = false;
  for (const act of effectiveProgress?.recentActivities ?? []) {
    if (act.additions !== undefined || act.deletions !== undefined) {
      insertions += act.additions ?? 0;
      deletions += act.deletions ?? 0;
      hasLineCounts = true;
    }
  }
  const filesCount = work.delegation?.result?.files.length ?? effectiveProgress?.files.length ?? 0;
  return {
    filesCount,
    insertions,
    deletions,
    hasLineCounts,
  };
}

export function shouldShowWorkWaveMatrix(works: ReadonlyArray<SilanWork>): boolean {
  const coding = works.filter(
    (work) => work.executor.kind === "t3Provider" && work.status !== "revoked",
  );
  if (coding.length === 0) return false;
  const hasValidationSignal = coding.some((work) => {
    const delegation = work.delegation;
    const result = delegation?.result;
    const verification = result?.verification;
    return (
      delegation?.status === "needsVerification" ||
      result?.status === "awaitingVerification" ||
      (verification?.gateReceipts?.length ?? 0) > 0 ||
      (verification?.evalReceipts?.length ?? 0) > 0 ||
      (verification?.blindReviewReceipts?.length ?? 0) > 0 ||
      result?.mergeProposed !== undefined ||
      result?.mergeReceipt !== undefined
    );
  });
  if (hasValidationSignal) return true;
  return (
    coding.length >= 2 && coding.some((work) => work.delegation?.result?.gitHandoff !== undefined)
  );
}

function selectActiveBlindReviewReceipt(work: SilanWork): SilanWorkBlindReviewReceipt | undefined {
  const receipts = work.delegation?.result?.verification?.blindReviewReceipts;
  if (!receipts || receipts.length === 0) return undefined;
  const headCommit =
    work.delegation?.result?.mergeProposed?.headCommit ??
    work.delegation?.result?.gitHandoff?.headCommit;
  if (headCommit) {
    for (let i = receipts.length - 1; i >= 0; i -= 1) {
      if (receipts[i]!.headCommit === headCommit) return receipts[i];
    }
  }
  return receipts.at(-1);
}

function selectActiveEvalReceipt(work: SilanWork): SilanWorkEvalReceipt | undefined {
  const receipts = work.delegation?.result?.verification?.evalReceipts;
  if (!receipts || receipts.length === 0) return undefined;
  const headCommit =
    work.delegation?.result?.mergeProposed?.headCommit ??
    work.delegation?.result?.gitHandoff?.headCommit;
  if (headCommit) {
    for (let i = receipts.length - 1; i >= 0; i -= 1) {
      if (receipts[i]!.headCommit === headCommit) return receipts[i];
    }
  }
  return receipts.at(-1);
}

function extractGatePassCountBadge(summary: string): string | null {
  const match = /\b(\d+\s*\/\s*\d+)\b/u.exec(summary);
  return match?.[1] ? match[1].replace(/\s+/gu, "") : null;
}

function normalizePassRatePercent(rate: number): number {
  return Math.abs(rate) <= 1 ? rate * 100 : rate;
}

export function validationLookupKey(
  workId: SilanWorkId,
  kind: SilanWorkValidationTarget["kind"],
): string {
  return `${workId}:${kind}`;
}

export function buildWorkHealthMatrixRows(
  works: ReadonlyArray<SilanWork>,
  liveValidationByKey?:
    | ReadonlyMap<string, { readonly phase: string; readonly status: string } | undefined>
    | undefined,
  progressByWorkId?: ReadonlyMap<SilanWorkId, SilanWorkProgress | undefined> | undefined,
): ReadonlyArray<WorkHealthMatrixRow> {
  const coding = works.filter(
    (work) => work.executor.kind === "t3Provider" && work.status !== "revoked",
  );
  const diffs = coding.map((work) => resolveWorkDiffCounts(work, progressByWorkId?.get(work.id)));
  const maxTotal = diffs.reduce((acc, item) => Math.max(acc, item.insertions + item.deletions), 0);

  return coding.map((work, index) => {
    const diffCounts = diffs[index]!;
    const bar = computeMicroDiffBar36(diffCounts.insertions, diffCounts.deletions, maxTotal);
    const result = work.delegation?.result;
    const handoff = result?.gitHandoff;
    const mergeReceipt = result?.mergeReceipt;
    const mergeProposed = result?.mergeProposed;

    const liveBlind = liveValidationByKey?.get(validationLookupKey(work.id, "blindReview"));
    const blindReceipt = selectActiveBlindReviewReceipt(work);
    const blindReview: WorkMatrixBlindReviewCell =
      liveBlind?.status === "running"
        ? { kind: "running" }
        : blindReceipt
          ? blindReceipt.verdict === "needs_owner_decision"
            ? blindReceipt.ownerDecision
              ? { kind: "decided", optionId: blindReceipt.ownerDecision }
              : {
                  kind: "needs_decision",
                  optionCount: blindReceipt.ownerDecisionOptions.length,
                  reviewId: blindReceipt.reviewId,
                }
            : blindReceipt.verdict === "approved"
              ? { kind: "approved", reVerified: (work.delegation?.attempt ?? 1) >= 2 }
              : {
                  kind: "changes_requested",
                  blockingCount: blindReceipt.blockingFindings.length,
                }
          : { kind: "none" };

    const liveGate = liveValidationByKey?.get(validationLookupKey(work.id, "gate"));
    const gateHeadCommit = mergeProposed?.headCommit ?? handoff?.headCommit;
    const gateStatus = gateHeadCommit
      ? resolveWorkGateStatus({ headCommit: gateHeadCommit }, result?.verification?.gateReceipts)
      : null;
    const gate: WorkMatrixGateCell =
      liveGate?.status === "running"
        ? { kind: "running", phase: liveGate.phase }
        : gateStatus?.kind === "passed"
          ? {
              kind: "passed",
              countBadge: extractGatePassCountBadge(gateStatus.receipt.summary),
            }
          : gateStatus?.kind === "failed"
            ? { kind: "failed" }
            : gateStatus?.kind === "stale"
              ? { kind: "stale" }
              : { kind: "none" };

    const liveEval = liveValidationByKey?.get(validationLookupKey(work.id, "eval"));
    const evalReceipt = selectActiveEvalReceipt(work);
    let evalCell: WorkMatrixEvalCell = { kind: "none" };
    if (liveEval?.status === "running") {
      evalCell = { kind: "running" };
    } else if (evalReceipt) {
      const totalCases = evalReceipt.cases.length;
      const passedCases = evalReceipt.cases.filter((entry) => !entry.regression).length;
      const deltaPercent =
        evalReceipt.baselinePassRate !== null && evalReceipt.candidatePassRate !== null
          ? Number(
              (
                normalizePassRatePercent(evalReceipt.candidatePassRate) -
                normalizePassRatePercent(evalReceipt.baselinePassRate)
              ).toFixed(1),
            )
          : null;
      evalCell = {
        kind: "completed",
        allPassed: evalReceipt.allPassed,
        passedCases,
        totalCases,
        deltaPercent,
      };
    }

    const baseCommit =
      handoff?.baseCommit ??
      mergeProposed?.targetHeadCommit ??
      (work.resource.kind === "projectWorktree" ? work.resource.baseCommit : undefined);
    const headCommit =
      mergeReceipt?.mergedCommit ?? mergeProposed?.headCommit ?? handoff?.headCommit;

    return {
      work,
      diff: { ...diffCounts, bar },
      blindReview,
      gate,
      eval: evalCell,
      lineage: {
        baseSha: baseCommit ? shortGitSha(baseCommit) : null,
        headSha: headCommit ? shortGitSha(headCommit) : null,
        mergedBranch: mergeReceipt?.targetBranch ?? null,
        mergedSha: mergeReceipt ? shortGitSha(mergeReceipt.mergedCommit) : null,
      },
    };
  });
}

export function extractPendingBlindReviewDecisions(
  works: ReadonlyArray<SilanWork>,
): ReadonlyArray<PendingBlindReviewDecisionItem> {
  const out: PendingBlindReviewDecisionItem[] = [];
  for (const work of works) {
    if (work.status === "revoked" || !work.delegation) continue;
    if (work.delegation.result?.mergeReceipt !== undefined) continue;
    const receipt = selectActiveBlindReviewReceipt(work);
    if (
      receipt &&
      receipt.verdict === "needs_owner_decision" &&
      !receipt.ownerDecision &&
      receipt.ownerDecisionOptions.length >= 2
    ) {
      out.push({
        work,
        attempt: work.delegation.attempt,
        headCommit: receipt.headCommit,
        receipt,
      });
    }
  }
  return out;
}

export function extractMergeProposalEntries(
  works: ReadonlyArray<SilanWork>,
): ReadonlyArray<WorkMergeProposalEntry> {
  const out: WorkMergeProposalEntry[] = [];
  for (const work of works) {
    if (work.status === "revoked") continue;
    const result = work.delegation?.result;
    if (!result) continue;
    const proposed = result.mergeProposed;
    const receipt = result.mergeReceipt;
    if (!proposed && !receipt) continue;

    const handoff = result.gitHandoff;
    const targetBranch = receipt?.targetBranch ?? proposed?.targetBranch ?? work.baseRef ?? "main";
    const baseCommit =
      proposed?.targetHeadCommit ??
      handoff?.baseCommit ??
      (work.resource.kind === "projectWorktree" ? work.resource.baseCommit : "");
    const headCommit = receipt?.mergedCommit ?? proposed?.headCommit ?? handoff?.headCommit ?? "";
    if (!headCommit) continue;

    const riskSet = new Set<string>([
      ...(proposed?.highRiskPaths ?? []),
      ...(handoff?.highRiskPaths ?? []),
      ...(handoff ? collectHighRiskWorkPaths(handoff.changedEntries) : []),
    ]);

    const behindTarget = Boolean(
      !receipt && proposed && handoff && handoff.baseCommit !== proposed.targetHeadCommit,
    );

    out.push({
      work,
      targetBranch,
      baseCommit: baseCommit || headCommit,
      headCommit,
      aheadCount: Math.max(1, handoff?.aheadCount ?? 1),
      highRiskPaths: [...riskSet].toSorted((a, b) => a.localeCompare(b)),
      behindTarget,
      isMerged: receipt !== undefined,
      mergedCommit: receipt?.mergedCommit ?? null,
      diff: resolveWorkDiffCounts(work),
    });
  }
  return out;
}

export function buildLinearMergeCommitChain(input: {
  readonly entry: WorkMergeProposalEntry;
  readonly compact?: boolean | undefined;
  readonly baseLabel: string;
  readonly midCommitsLabel?: string | undefined;
}): LinearMergeCommitChainLayout {
  const compact = input.compact === true;
  const viewBoxWidth = compact ? 340 : 600;
  const viewBoxHeight = 66;
  const cy = 28;
  const baseSha = shortGitSha(input.entry.baseCommit);
  const headSha = shortGitSha(input.entry.headCommit);
  const shortTitle =
    input.entry.work.title.length > (compact ? 12 : 20)
      ? `${input.entry.work.title.slice(0, compact ? 11 : 19).trimEnd()}…`
      : input.entry.work.title;
  const diffSuffix = input.entry.diff.hasLineCounts
    ? compact
      ? ` +${input.entry.diff.insertions}`
      : ` · +${input.entry.diff.insertions}/−${input.entry.diff.deletions}`
    : "";

  const rawNodes: Array<{
    key: string;
    sha: string;
    topLabel: string;
    subLabel: string;
    kind: "base" | "mid" | "head";
  }> = [
    {
      key: "base",
      sha: baseSha,
      topLabel: baseSha,
      subLabel: input.baseLabel,
      kind: "base",
    },
  ];

  if (input.entry.aheadCount > 1 && input.midCommitsLabel) {
    rawNodes.push({
      key: "mid",
      sha: `+${input.entry.aheadCount - 1}`,
      topLabel: `+${input.entry.aheadCount - 1}`,
      subLabel: input.midCommitsLabel,
      kind: "mid",
    });
  }

  rawNodes.push({
    key: "head",
    sha: headSha,
    topLabel: input.entry.isMerged
      ? compact
        ? input.entry.targetBranch
        : `${headSha} · ${input.entry.targetBranch}`
      : headSha,
    subLabel: `${shortTitle}${diffSuffix}`,
    kind: "head",
  });

  const padX = compact ? 42 : 64;
  const span = rawNodes.length > 1 ? (viewBoxWidth - padX * 2) / (rawNodes.length - 1) : 0;
  const nodes: LinearMergeCommitNode[] = rawNodes.map((node, index) => ({
    ...node,
    cx: Math.round(padX + index * span),
  }));

  const segments: Array<{ x1: number; x2: number }> = [];
  for (let i = 0; i < nodes.length - 1; i += 1) {
    const left = nodes[i]!;
    const right = nodes[i + 1]!;
    const leftGap = left.kind === "base" ? 8 : 7;
    const rightGap = right.kind === "head" ? 9 : 7;
    segments.push({
      x1: left.cx + leftGap,
      x2: right.cx - rightGap,
    });
  }

  return {
    viewBoxWidth,
    viewBoxHeight,
    cy,
    isMerged: input.entry.isMerged,
    segments,
    nodes,
  };
}
