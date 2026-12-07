import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "../baseSchemas.ts";
import { SilanReasoningEffort } from "../settings.ts";
import { SilanBlindReviewOwnerDecision, SilanBlindReviewOwnerDecisionOption } from "./bots.ts";
import { SilanWorkId } from "./delegation.ts";
import { SilanModelSelection } from "./modelProtocol.ts";
import { rowCount } from "./workProposal.ts";

export const gitSha = Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/u));
const candidateFields = {
  workId: SilanWorkId,
  attempt: Schema.Int.check(Schema.isGreaterThan(0)),
  baseCommit: gitSha,
  headCommit: gitSha,
};
const evalSide = Schema.Struct({
  passRate: Schema.Number,
  sampleCount: rowCount,
  safetyPassed: Schema.Boolean,
  modelErrors: rowCount,
  failures: Schema.Array(Schema.String),
});
export const SilanWorkEvalReceipt = Schema.Struct({
  ...candidateFields,
  profileId: TrimmedNonEmptyString,
  exitCode: Schema.Int,
  timedOut: Schema.Boolean,
  candidateDrifted: Schema.Boolean,
  durationMs: rowCount,
  allPassed: Schema.Boolean,
  baselinePassRate: Schema.NullOr(Schema.Number),
  candidatePassRate: Schema.NullOr(Schema.Number),
  safetyFailures: Schema.Array(Schema.String),
  cases: Schema.Array(
    Schema.Struct({
      caseId: TrimmedNonEmptyString,
      baseline: Schema.NullOr(evalSide),
      candidate: Schema.NullOr(evalSide),
      regression: Schema.Boolean,
    }),
  ),
  summary: Schema.String,
});
export type SilanWorkEvalReceipt = typeof SilanWorkEvalReceipt.Type;

const reviewFinding = Schema.Struct({
  id: Schema.String,
  severity: Schema.Literals(["blocking", "major", "minor", "nit"]),
  file: Schema.String,
  lineStart: rowCount,
  lineEnd: rowCount,
  claim: Schema.String,
  evidence: Schema.String,
});
const reviewSeatSelection = Schema.Struct({
  seatId: Schema.String,
  selection: SilanModelSelection,
  reasoningEffort: Schema.optionalKey(Schema.NullOr(SilanReasoningEffort)),
  options: Schema.optionalKey(
    Schema.Struct({
      temperature: Schema.optionalKey(Schema.Number),
      maxTokens: Schema.optionalKey(rowCount),
      firstOutputTimeoutMs: Schema.optionalKey(rowCount),
    }),
  ),
});
const reviewSeatAudit = Schema.Struct({
  ...reviewSeatSelection.fields,
  reportedModels: Schema.Array(Schema.String),
  coverageStatus: Schema.Literals(["complete", "partial_diff", "seat_abstained"]),
  diffPagesRead: rowCount,
  toolCalls: rowCount,
  modelTurns: rowCount,
  abstainReason: Schema.optionalKey(
    Schema.Literals(["timeout", "model_error", "invalid_response"]),
  ),
  summary: Schema.String,
  findings: Schema.Array(reviewFinding),
  critiques: Schema.Array(
    Schema.Struct({
      findingId: Schema.String,
      stance: Schema.Literals(["agree", "rebut"]),
      evidence: Schema.String,
    }),
  ),
  decision: Schema.optionalKey(SilanBlindReviewOwnerDecision),
});
const reviewCandidate = Schema.Struct({
  ...candidateFields,
  mountId: Schema.String,
  targetBranch: Schema.String,
});
export const SilanWorkBlindReviewCheckpoint = Schema.Struct({
  candidate: reviewCandidate,
  selection: Schema.Array(reviewSeatSelection),
  round1: Schema.Array(reviewSeatAudit),
  round2: Schema.optionalKey(Schema.Array(reviewSeatAudit)),
});
export const SilanWorkBlindReviewReceipt = Schema.Struct({
  ...reviewCandidate.fields,
  reviewId: Schema.String,
  verdict: Schema.Literals(["approved", "changes_requested", "needs_owner_decision"]),
  consensusSummary: Schema.String,
  blockingFindings: Schema.Array(reviewFinding),
  ownerDecisionOptions: Schema.Array(SilanBlindReviewOwnerDecisionOption),
  round1: Schema.Array(reviewSeatAudit),
  round2: Schema.Array(reviewSeatAudit),
  ownerDecision: Schema.optionalKey(Schema.String),
});
export type SilanWorkBlindReviewReceipt = typeof SilanWorkBlindReviewReceipt.Type;
