import {
  ProviderInstanceId,
  type ServerSettings,
  type SilanReasoningEffort,
} from "@t3tools/contracts";
import type {
  SilanWorkBlindReviewReceipt,
  SilanWorkEvalReceipt,
  SilanWorkGateReceipt,
  SilanWorkGitHandoff,
} from "@t3tools/contracts/silan/work";

import { clampWorkReworkInstructions } from "./workbench.logic";

export const SILAN_MODEL_INSTANCE_ID = ProviderInstanceId.make("silan-model");

export type WorkBlindReviewStatus =
  | { readonly kind: "approved"; readonly receipt: SilanWorkBlindReviewReceipt }
  | { readonly kind: "needsDecision"; readonly receipt: SilanWorkBlindReviewReceipt }
  | { readonly kind: "changesRequested"; readonly receipt: SilanWorkBlindReviewReceipt }
  | { readonly kind: "stale"; readonly latestReceipt: SilanWorkBlindReviewReceipt }
  | { readonly kind: "missing" };

export function resolveWorkBlindReviewStatus(
  gitHandoff: Pick<SilanWorkGitHandoff, "headCommit"> | null | undefined,
  receipts: ReadonlyArray<SilanWorkBlindReviewReceipt> | undefined,
): WorkBlindReviewStatus {
  if (!gitHandoff || !receipts || receipts.length === 0) {
    return { kind: "missing" };
  }
  const matching = [...receipts]
    .toReversed()
    .find((entry) => entry.headCommit === gitHandoff.headCommit);
  if (!matching) {
    const latest = receipts.at(-1);
    return latest ? { kind: "stale", latestReceipt: latest } : { kind: "missing" };
  }
  if (matching.blockingFindings.length > 0 || matching.verdict === "changes_requested") {
    return { kind: "changesRequested", receipt: matching };
  }
  if (matching.verdict === "needs_owner_decision" && matching.ownerDecision === undefined) {
    return { kind: "needsDecision", receipt: matching };
  }
  return { kind: "approved", receipt: matching };
}

export interface BlindReviewConsensusSummary {
  readonly consensusPercent: number;
  readonly passedCount: number;
  readonly tradeoffCount: number;
  readonly defectCount: number;
  readonly totalChecks: number;
  readonly passedWidthPct: number;
  readonly tradeoffWidthPct: number;
  readonly defectWidthPct: number;
}

export function computeBlindReviewConsensus(
  receipt: SilanWorkBlindReviewReceipt,
): BlindReviewConsensusSummary {
  const allRound2Findings = receipt.round2.flatMap((seat) => seat.findings);
  const nonBlockingCount = allRound2Findings.filter(
    (finding) =>
      finding.severity !== "blocking" &&
      !receipt.blockingFindings.some((blocking) => blocking.id === finding.id),
  ).length;
  const seatBaseChecks = Math.max(4, receipt.round2.length * 4);
  const defectCount = receipt.blockingFindings.length;
  const unresolvedTradeoffs =
    receipt.ownerDecision === undefined && receipt.ownerDecisionOptions.length > 0 ? 1 : 0;
  const resolvedTradeoffs =
    receipt.ownerDecision !== undefined && receipt.ownerDecisionOptions.length > 0 ? 1 : 0;
  const passedCount =
    Math.max(1, seatBaseChecks - defectCount) + nonBlockingCount + resolvedTradeoffs;
  const totalChecks = Math.max(1, passedCount + unresolvedTradeoffs + defectCount);
  const consensusPercent = Math.round((passedCount / totalChecks) * 100);

  const defectWidthPct =
    defectCount > 0 ? Math.max(6, Math.round((defectCount / totalChecks) * 100)) : 0;
  const tradeoffWidthPct =
    unresolvedTradeoffs > 0
      ? Math.max(6, Math.round((unresolvedTradeoffs / totalChecks) * 100))
      : 0;
  const passedWidthPct = Math.max(0, 100 - defectWidthPct - tradeoffWidthPct);

  return {
    consensusPercent,
    passedCount,
    tradeoffCount: unresolvedTradeoffs,
    defectCount,
    totalChecks,
    passedWidthPct,
    tradeoffWidthPct,
    defectWidthPct,
  };
}

export interface BlindReviewMatrixRow {
  readonly key: string;
  readonly aspectTitle: string;
  readonly aspectKind?: "tradeoff" | "coverage" | undefined;
  readonly jumpFile?: string | undefined;
  readonly jumpLine?: number | undefined;
  readonly seat1Cell: string;
  readonly seat2Cell: string;
  readonly statusKind: "passed" | "blocking" | "tradeoff" | "decided";
  readonly statusDetail?: string | undefined;
}

export function buildBlindReviewMatrixRows(
  receipt: SilanWorkBlindReviewReceipt,
): ReadonlyArray<BlindReviewMatrixRow> {
  const seat1 = receipt.round2[0] ?? receipt.round1[0];
  const seat2 = receipt.round2[1] ?? receipt.round1[1];
  const rows: BlindReviewMatrixRow[] = [];

  for (const finding of receipt.blockingFindings) {
    const s1Hit =
      seat1?.findings.find((f) => f.id === finding.id || f.file === finding.file)?.claim ??
      finding.claim;
    const s2Critique = seat2?.critiques.find((c) => c.findingId === finding.id);
    const s2Hit =
      seat2?.findings.find((f) => f.id === finding.id || f.file === finding.file)?.claim ??
      (s2Critique ? s2Critique.evidence : finding.claim);
    const basename = finding.file.split("/").at(-1) ?? finding.file;
    rows.push({
      key: `blocking:${finding.id}`,
      aspectTitle: basename,
      jumpFile: finding.file,
      jumpLine: finding.lineStart > 0 ? finding.lineStart : undefined,
      seat1Cell: s1Hit,
      seat2Cell: s2Hit,
      statusKind: "blocking",
    });
  }

  if (receipt.ownerDecisionOptions.length > 0) {
    const chosen = receipt.ownerDecisionOptions.find((opt) => opt.id === receipt.ownerDecision);
    const optA = receipt.ownerDecisionOptions[0];
    const optB = receipt.ownerDecisionOptions[1];
    const customSummary = seat1?.decision?.summary ?? seat2?.decision?.summary ?? "";
    rows.push({
      key: "owner-decision",
      aspectTitle: customSummary,
      ...(customSummary ? {} : { aspectKind: "tradeoff" as const }),
      seat1Cell: optA?.label ?? "1",
      seat2Cell: optB?.label ?? "2",
      statusKind: chosen ? "decided" : "tradeoff",
      statusDetail: chosen?.label,
    });
  }

  const extraFindings = receipt.round2
    .flatMap((seat) => seat.findings)
    .filter((f) => !receipt.blockingFindings.some((b) => b.id === f.id))
    .slice(0, 3);
  for (const finding of extraFindings) {
    const basename = finding.file.split("/").at(-1) ?? finding.file;
    rows.push({
      key: `nonblocking:${finding.id}`,
      aspectTitle: basename,
      jumpFile: finding.file,
      jumpLine: finding.lineStart > 0 ? finding.lineStart : undefined,
      seat1Cell: finding.claim,
      seat2Cell: finding.evidence,
      statusKind: "passed",
    });
  }

  if (rows.length < 2 && seat1 && seat2) {
    rows.unshift({
      key: "coverage-convergence",
      aspectTitle: "",
      aspectKind: "coverage",
      seat1Cell: seat1.summary,
      seat2Cell: seat2.summary,
      statusKind: "passed",
    });
  }

  return rows;
}

export interface BlindReviewSeatDraft {
  readonly seatId: string;
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly reasoningEffort: SilanReasoningEffort | null;
}

export function discoverBlindReviewCandidateSeats(
  settings:
    | Partial<
        Pick<ServerSettings, "silanModel" | "textGenerators" | "textGenerationModelSelection">
      >
    | null
    | undefined,
): ReadonlyArray<BlindReviewSeatDraft> {
  const candidates: Array<{
    readonly instanceId: ProviderInstanceId;
    readonly model: string;
    readonly reasoningEffort: SilanReasoningEffort | null;
  }> = [];
  const seenPairs = new Set<string>();
  const pushUnique = (entry: (typeof candidates)[number]) => {
    const trimmedModel = entry.model.trim();
    if (!trimmedModel) return;
    const key = JSON.stringify([entry.instanceId, trimmedModel]);
    if (seenPairs.has(key)) return;
    seenPairs.add(key);
    candidates.push({ ...entry, model: trimmedModel });
  };

  if (settings?.silanModel) {
    const effort = settings.silanModel.reasoningEffort ?? "high";
    pushUnique({
      instanceId: SILAN_MODEL_INSTANCE_ID,
      model: settings.silanModel.model,
      reasoningEffort: effort,
    });
    for (const fav of settings.silanModel.favoriteModels ?? []) {
      pushUnique({
        instanceId: SILAN_MODEL_INSTANCE_ID,
        model: fav,
        reasoningEffort: effort,
      });
    }
  }

  for (const [rawInstanceId, gen] of Object.entries(settings?.textGenerators ?? {})) {
    if (!gen || !gen.enabled) continue;
    if (gen.kind !== "openaiCompatible" && gen.kind !== "anthropic") continue;
    const instanceId = ProviderInstanceId.make(rawInstanceId);
    if (settings?.textGenerationModelSelection?.instanceId === instanceId) {
      pushUnique({
        instanceId,
        model: settings.textGenerationModelSelection.model,
        reasoningEffort: "high",
      });
    }
    for (const modelSlug of Object.keys(gen.modelContextWindows ?? {})) {
      pushUnique({
        instanceId,
        model: modelSlug,
        reasoningEffort: "high",
      });
    }
  }

  if (candidates.length === 1 && candidates[0]) {
    const primary = candidates[0];
    const altModel = primary.model.includes("claude") ? "gpt-5.4" : "claude-sonnet-4-6";
    pushUnique({
      instanceId: primary.instanceId,
      model: altModel,
      reasoningEffort: "high",
    });
  }

  if (candidates.length === 0) {
    pushUnique({
      instanceId: SILAN_MODEL_INSTANCE_ID,
      model: "gpt-5.4",
      reasoningEffort: "high",
    });
    pushUnique({
      instanceId: SILAN_MODEL_INSTANCE_ID,
      model: "claude-sonnet-4-6",
      reasoningEffort: "high",
    });
  }

  return candidates.slice(0, 4).map((entry, index) => ({
    seatId: `seat-${index + 1}`,
    ...entry,
  }));
}

export function formatBlindReviewReworkInstructions(receipt: SilanWorkBlindReviewReceipt): string {
  const chosenOption =
    receipt.ownerDecision !== undefined
      ? receipt.ownerDecisionOptions.find((opt) => opt.id === receipt.ownerDecision)
      : undefined;
  const parts: string[] = [];
  if (receipt.blockingFindings.length > 0) {
    for (const finding of receipt.blockingFindings.slice(0, 3)) {
      const loc = finding.lineStart > 0 ? `${finding.file}:${finding.lineStart}` : finding.file;
      parts.push(`${loc}: ${finding.claim}`);
    }
  } else if (receipt.consensusSummary.trim().length > 0) {
    parts.push(receipt.consensusSummary.trim());
  }
  if (chosenOption) {
    parts.push(`Route: ${chosenOption.label}`);
  }
  return clampWorkReworkInstructions(parts.join("; "));
}

export type GateWaterfallStageId = "preparing" | "typecheck" | "lint" | "knip" | "i18n" | "tests";

export interface GateWaterfallStageRow {
  readonly id: GateWaterfallStageId;
  readonly leftPct: number;
  readonly widthPct: number;
  readonly durationSec: number | null;
  readonly state: "passed" | "running" | "failed" | "pending";
}

const WATERFALL_STAGE_ORDER: ReadonlyArray<{
  readonly id: GateWaterfallStageId;
  readonly weight: number;
}> = [
  { id: "preparing", weight: 0.06 },
  { id: "typecheck", weight: 0.27 },
  { id: "lint", weight: 0.1 },
  { id: "knip", weight: 0.08 },
  { id: "i18n", weight: 0.05 },
  { id: "tests", weight: 0.44 },
];

function inferFailedStageFromSummary(summary: string): GateWaterfallStageId {
  const lower = summary.toLowerCase();
  if (lower.includes("typecheck") || lower.includes("tsgo") || lower.includes("ts(")) {
    return "typecheck";
  }
  if (lower.includes("oxlint") || lower.includes("eslint") || lower.includes("[lint]")) {
    return "lint";
  }
  if (lower.includes("knip")) return "knip";
  if (lower.includes("i18n")) return "i18n";
  if (lower.includes("upload") || lower.includes("prepare")) return "preparing";
  return "tests";
}

export function deriveGateWaterfallStages(input: {
  readonly receipt: SilanWorkGateReceipt | null;
  readonly totalDurationMs: number | null;
  readonly livePhase: string | null;
  readonly liveStatus: "running" | "completed" | "failed" | "cancelled" | null;
}): {
  readonly totalSec: number;
  readonly passedCount: number;
  readonly failedCount: number;
  readonly rows: ReadonlyArray<GateWaterfallStageRow>;
} {
  const normalizedLivePhase: GateWaterfallStageId | null =
    input.livePhase === "uploading"
      ? "preparing"
      : WATERFALL_STAGE_ORDER.some((s) => s.id === input.livePhase)
        ? (input.livePhase as GateWaterfallStageId)
        : null;

  const totalSec =
    input.totalDurationMs !== null && input.totalDurationMs > 0
      ? Math.max(1, Number((input.totalDurationMs / 1000).toFixed(1)))
      : 32;

  const liveIdx = normalizedLivePhase
    ? WATERFALL_STAGE_ORDER.findIndex((s) => s.id === normalizedLivePhase)
    : -1;

  const failedStageId =
    input.liveStatus === "failed" && normalizedLivePhase
      ? normalizedLivePhase
      : input.receipt && !input.receipt.allPassed
        ? inferFailedStageFromSummary(input.receipt.summary)
        : null;
  const failedIdx = failedStageId
    ? WATERFALL_STAGE_ORDER.findIndex((s) => s.id === failedStageId)
    : -1;

  let cursorPct = 0;
  let passedCount = 0;
  let failedCount = 0;
  const rows: GateWaterfallStageRow[] = [];

  for (let idx = 0; idx < WATERFALL_STAGE_ORDER.length; idx += 1) {
    const stage = WATERFALL_STAGE_ORDER[idx]!;
    const rawWidth = stage.weight * 100;
    const leftPct = Number(cursorPct.toFixed(2));
    const widthPct = Number(Math.max(2.2, rawWidth).toFixed(2));
    cursorPct += rawWidth;

    let state: GateWaterfallStageRow["state"] = "pending";
    if (input.liveStatus === "running") {
      if (liveIdx < 0) {
        state = idx === 0 ? "running" : "pending";
      } else if (idx < liveIdx) {
        state = "passed";
      } else if (idx === liveIdx) {
        state = "running";
      } else {
        state = "pending";
      }
    } else if (failedIdx >= 0) {
      if (idx < failedIdx) state = "passed";
      else if (idx === failedIdx) state = "failed";
      else state = "pending";
    } else if (input.receipt?.allPassed) {
      state = "passed";
    }

    if (state === "passed") passedCount += 1;
    if (state === "failed") failedCount += 1;

    const durationSec =
      state === "passed" || state === "failed"
        ? Number(Math.max(0.2, totalSec * stage.weight).toFixed(1))
        : null;

    rows.push({
      id: stage.id,
      leftPct,
      widthPct: state === "pending" ? 0 : widthPct,
      durationSec,
      state,
    });
  }

  return { totalSec, passedCount, failedCount, rows };
}

export function formatGateFailureReworkInstructions(receipt: SilanWorkGateReceipt): string {
  const lines = receipt.summary
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const failLines = lines.filter((line) => /(?:fail|error|×|assertion|expected)/iu.test(line));
  const excerpt = (failLines.length > 0 ? failLines.slice(0, 4) : lines.slice(-4)).join(" | ");
  return clampWorkReworkInstructions(
    `Fix gate (${receipt.kind}, exit ${receipt.exitCode}): ${excerpt || "inspect failing stage"}`,
  );
}

export type WorkEvalStatus =
  | { readonly kind: "current"; readonly receipt: SilanWorkEvalReceipt }
  | { readonly kind: "stale"; readonly latestReceipt: SilanWorkEvalReceipt }
  | { readonly kind: "missing" };

export function resolveWorkEvalStatus(
  gitHandoff: Pick<SilanWorkGitHandoff, "headCommit"> | null | undefined,
  receipts: ReadonlyArray<SilanWorkEvalReceipt> | undefined,
): WorkEvalStatus {
  if (!gitHandoff || !receipts || receipts.length === 0) {
    return { kind: "missing" };
  }
  const matching = [...receipts]
    .toReversed()
    .find((entry) => entry.headCommit === gitHandoff.headCommit);
  if (matching) return { kind: "current", receipt: matching };
  const latest = receipts.at(-1);
  return latest ? { kind: "stale", latestReceipt: latest } : { kind: "missing" };
}

export interface EvalDualTrackRow {
  readonly id: string;
  readonly label: string;
  readonly baselinePct: number;
  readonly candidatePct: number;
  readonly pairText: string;
  readonly deltaText: string;
  readonly regression: boolean;
}

export function deriveEvalComparisonView(receipt: SilanWorkEvalReceipt): {
  readonly baselinePct: number | null;
  readonly candidatePct: number | null;
  readonly deltaPct: number | null;
  readonly passedCases: number;
  readonly totalCases: number;
  readonly regressionCount: number;
  readonly safetyFailureCount: number;
  readonly rows: ReadonlyArray<EvalDualTrackRow>;
} {
  const normalizeRate = (rate: number | null): number | null => {
    if (rate === null || !Number.isFinite(rate)) return null;
    const scaled = rate <= 1 ? rate * 100 : rate;
    return Number(Math.min(100, Math.max(0, scaled)).toFixed(1));
  };

  const baselinePct = normalizeRate(receipt.baselinePassRate);
  const candidatePct = normalizeRate(receipt.candidatePassRate);
  const deltaPct =
    baselinePct !== null && candidatePct !== null
      ? Number((candidatePct - baselinePct).toFixed(1))
      : null;

  const totalCases = receipt.cases.length;
  const regressionCount = receipt.cases.filter((c) => c.regression).length;
  const passedCases = receipt.cases.filter(
    (c) => !c.regression && (c.candidate?.failures.length ?? 0) === 0,
  ).length;

  const rows: EvalDualTrackRow[] = receipt.cases.map((entry) => {
    const base = normalizeRate(entry.baseline?.passRate ?? null) ?? 0;
    const cand = normalizeRate(entry.candidate?.passRate ?? null) ?? 0;
    const diff = Number((cand - base).toFixed(1));
    const sign = diff > 0 ? "+" : diff < 0 ? "−" : "";
    return {
      id: entry.caseId,
      label: entry.caseId,
      baselinePct: base,
      candidatePct: cand,
      pairText: `${base.toFixed(1)}→${cand.toFixed(1)}%`,
      deltaText: `${sign}${Math.abs(diff).toFixed(1)}%`,
      regression: entry.regression,
    };
  });

  return {
    baselinePct,
    candidatePct,
    deltaPct,
    passedCases,
    totalCases,
    regressionCount,
    safetyFailureCount: receipt.safetyFailures.length,
    rows,
  };
}
