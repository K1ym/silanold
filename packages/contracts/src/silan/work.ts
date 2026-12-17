import {
  SILAN_MAX_CREDENTIAL_BINDINGS,
  SilanCredentialApprovalDisclosure,
  SilanCredentialBindings,
  SilanCredentialId,
} from "./credentialSchemas.ts";
import * as Schema from "effect/Schema";

import {
  CheckpointId,
  CheckpointRef,
  EnvironmentId,
  IsoDateTime,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../baseSchemas.ts";
import { ProviderOptionDescriptor, ProviderOptionSelections } from "../model.ts";
import { ProviderInstanceId } from "../providerInstance.ts";
import { OrchestrationV2ProviderTurnTokenUsage } from "../orchestrationV2.ts";
import { TurnTokenUsage } from "../providerRuntime.ts";
import {
  SilanConversationId,
  SilanExperienceRef,
  SilanMatterId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
  SilanSpaceMountId,
  isWellFormedUnicode,
} from "./domain.ts";
import {
  SilanCommandId,
  SilanCommandConflictError,
  SilanReadError,
  SilanReceipt,
} from "./protocol.ts";
import { SilanReasoningEffort } from "../settings.ts";
import {
  SilanDelegationAskRule,
  SilanWorkValidationKind,
  SilanWorkValidationProgress,
} from "./delegation.ts";

// Defined in `delegation.ts` (a leaf module) so `settings.ts` can bound its
// `silanDelegation` limits and `protocol.ts` can carry Work progress events
// without entering the work→protocol import cycle.
export {
  SILAN_WORK_MAX_BUDGET,
  SILAN_WORK_MAX_MINUTES,
  SILAN_WORK_PROGRESS_MAX_FILES,
  SILAN_WORK_PROGRESS_MAX_STEP_LENGTH,
  SILAN_WORK_PROGRESS_MAX_STEPS,
  SilanWorkId,
  SilanWorkProgress,
  SilanWorkProgressStep,
  SilanWorkTestCount,
} from "./delegation.ts";
import { SilanWorkId, SilanWorkProgress } from "./delegation.ts";
import {
  gitSha,
  SilanWorkBlindReviewReceipt,
  SilanWorkEvalReceipt,
} from "./workValidationReceipts.ts";
export {
  SilanWorkBlindReviewCheckpoint,
  SilanWorkBlindReviewReceipt,
  SilanWorkEvalReceipt,
} from "./workValidationReceipts.ts";

import {
  baseRef,
  boundedText,
  proposalFields,
  rowCount,
  SILAN_WORK_MAX_APPROVAL_REASON_LENGTH,
  SILAN_WORK_MAX_COLUMNS,
  SILAN_WORK_MAX_CRITERIA,
  SILAN_WORK_MAX_EVIDENCE_LENGTH,
  SILAN_WORK_MAX_PATH_LENGTH,
  SilanWorkCategory,
  SilanWorkParameters,
  SilanWorkRelativePath,
  SilanWorkResource,
} from "./workProposal.ts";

export {
  SILAN_WORK_MAX_APPROVAL_REASON_LENGTH,
  SILAN_WORK_MAX_COLUMNS,
  SILAN_WORK_MAX_COLUMN_LENGTH,
  SILAN_WORK_MAX_CRITERIA,
  SILAN_WORK_MAX_CRITERION_LENGTH,
  SILAN_WORK_MAX_EVIDENCE_LENGTH,
  SILAN_WORK_MAX_GOAL_LENGTH,
  SILAN_WORK_MAX_INPUTS,
  SilanWorkCategory,
  SilanWorkMountSpec,
  SilanWorkParameters,
  SilanWorkProposal,
  SilanWorkResource,
  type SilanWorkAcceptance,
} from "./workProposal.ts";

const SILAN_WORK_MAX_PENDING_REASONS = 8;
export const SILAN_WORK_MAX_BOUNDARY_ITEMS = 8;
export const SILAN_WORK_MAX_BOUNDARY_SUMMARY_LENGTH = 512;
export const SILAN_WORK_MAX_REPAIR_NOTE_LENGTH = 500;
export const SILAN_WORK_FILE_PREVIEW_BYTES = 8192;
export const SILAN_WORK_DIFF_DEFAULT_MAX_BYTES = 32_768;
const SILAN_WORK_DIFF_MAX_BYTES = 262_144;

const resource = SilanWorkResource;
const executor = Schema.Struct({ kind: Schema.Literals(["t3Provider", "silanMcp"]) });
const path = SilanWorkRelativePath;
const sha256 = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const workStatus = Schema.Literals([
  "starting",
  "running",
  "clarification",
  "failed",
  "cancelled",
  "needsVerification",
  "executed",
]);
export const SilanWorkEvent = Schema.Struct({
  type: workStatus,
  at: IsoDateTime,
  text: Schema.optionalKey(Schema.String),
  requestId: Schema.optionalKey(RuntimeRequestId),
});
export type SilanWorkEvent = typeof SilanWorkEvent.Type;

export const SilanWorkEvidence = Schema.Struct({
  path,
  sha256,
  sizeBytes: rowCount,
  columns: Schema.optionalKey(
    Schema.Array(Schema.String).check(Schema.isMaxLength(SILAN_WORK_MAX_COLUMNS)),
  ),
  rowCount: Schema.optionalKey(rowCount),
  quote: Schema.optionalKey(boundedText(SILAN_WORK_MAX_EVIDENCE_LENGTH)),
});
export type SilanWorkEvidence = typeof SilanWorkEvidence.Type;

const criterionReason = Schema.Literals([
  "fileNotRecorded",
  "resultChanged",
  "fileTooLarge",
  "invalidText",
  "invalidCsv",
  "invalidJson",
  "checkMismatch",
]);
const criterionIdentity = { criterion: rowCount, description: Schema.String };
export const SilanWorkCriterionOutcome = Schema.Union([
  Schema.Struct({ ...criterionIdentity, status: Schema.Literal("needsJudgement") }),
  Schema.Struct({
    ...criterionIdentity,
    status: Schema.Literal("pass"),
    evidence: SilanWorkEvidence,
  }),
  Schema.Struct({
    ...criterionIdentity,
    status: Schema.Literal("fail"),
    path,
    reason: Schema.optionalKey(criterionReason),
    evidence: Schema.optionalKey(SilanWorkEvidence),
  }),
]);
export type SilanWorkCriterionOutcome = typeof SilanWorkCriterionOutcome.Type;

export const SilanWorkExecutorModelOption = Schema.Struct({
  slug: TrimmedNonEmptyString,
  name: Schema.optionalKey(TrimmedNonEmptyString),
  isDefault: Schema.optionalKey(Schema.Boolean),
  optionDescriptors: Schema.optionalKey(Schema.Array(ProviderOptionDescriptor)),
});
export type SilanWorkExecutorModelOption = typeof SilanWorkExecutorModelOption.Type;

export const SilanWorkExecutorOption = Schema.Struct({
  instanceId: ProviderInstanceId,
  driver: TrimmedNonEmptyString,
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(ProviderOptionSelections),
  optionDescriptors: Schema.optionalKey(Schema.Array(ProviderOptionDescriptor)),
  models: Schema.optionalKey(Schema.Array(SilanWorkExecutorModelOption)),
});
export type SilanWorkExecutorOption = typeof SilanWorkExecutorOption.Type;

export const SilanWorkConfirmedSelection = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(ProviderOptionSelections),
});
export type SilanWorkConfirmedSelection = typeof SilanWorkConfirmedSelection.Type;

export const SilanWorkGitChangedEntry = Schema.Struct({
  path: Schema.String,
  status: Schema.Literals(["added", "modified", "deleted", "renamed"]),
  oldPath: Schema.optionalKey(Schema.String),
});
export type SilanWorkGitChangedEntry = typeof SilanWorkGitChangedEntry.Type;

export const SilanWorkGitDiffStat = Schema.Struct({
  filesChanged: rowCount,
  insertions: rowCount,
  deletions: rowCount,
});
export type SilanWorkGitDiffStat = typeof SilanWorkGitDiffStat.Type;

export const SilanWorkGitHandoff = Schema.Struct({
  branch: Schema.NullOr(TrimmedNonEmptyString),
  baseCommit: TrimmedNonEmptyString,
  headCommit: TrimmedNonEmptyString,
  collectionStatus: Schema.Literals(["complete", "truncated", "failed"]),
  dirtyWorktree: Schema.Boolean,
  uncommittedCount: rowCount,
  aheadCount: rowCount,
  diffStat: SilanWorkGitDiffStat,
  changedEntries: Schema.Array(SilanWorkGitChangedEntry),
  highRiskPaths: Schema.Array(Schema.String),
});
export type SilanWorkGitHandoff = typeof SilanWorkGitHandoff.Type;

export const SilanWorkGateReceipt = Schema.Struct({
  headCommit: gitSha,
  baseCommit: Schema.optionalKey(gitSha),
  kind: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  targetPaths: Schema.Array(Schema.String),
  exitCode: Schema.Int,
  allPassed: Schema.Boolean,
  summary: Schema.String.check(Schema.isMaxLength(2_000)),
  at: IsoDateTime,
});
export type SilanWorkGateReceipt = typeof SilanWorkGateReceipt.Type;

export const SilanWorkMergeReceipt = Schema.Struct({
  mergedCommit: gitSha,
  targetBranch: TrimmedNonEmptyString,
  mergedAt: IsoDateTime,
  acknowledgedHighRiskPaths: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type SilanWorkMergeReceipt = typeof SilanWorkMergeReceipt.Type;

const normalizeWorkPathForRiskCheck = (rawPath: string): string =>
  rawPath
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/|\/)+/u, "")
    .replace(/\/+$/u, "");

export function isHighRiskWorkPath(rawPath: string): boolean {
  const normalized = normalizeWorkPathForRiskCheck(rawPath);
  if (normalized.length === 0) return false;
  return (
    normalized === "infra/relay" ||
    normalized.startsWith("infra/relay/") ||
    normalized === ".github/workflows" ||
    normalized.startsWith(".github/workflows/") ||
    normalized === "apps/server/src/persistence/Migrations" ||
    normalized.startsWith("apps/server/src/persistence/Migrations/") ||
    normalized === "apps/server/src/persistence/Migrations.ts"
  );
}

export function collectHighRiskWorkPaths(
  entries: ReadonlyArray<SilanWorkGitChangedEntry>,
): ReadonlyArray<string> {
  const matched = new Set<string>();
  for (const entry of entries) {
    const normalizedPath = normalizeWorkPathForRiskCheck(entry.path);
    if (isHighRiskWorkPath(normalizedPath)) matched.add(normalizedPath);
    if (entry.oldPath !== undefined) {
      const normalizedOld = normalizeWorkPathForRiskCheck(entry.oldPath);
      if (isHighRiskWorkPath(normalizedOld)) matched.add(normalizedOld);
    }
  }
  return [...matched].toSorted((a, b) => a.localeCompare(b));
}

const resultState = Schema.Literals([
  "executed",
  "verified",
  "verificationFailed",
  "boundaryViolation",
  "userAccepted",
  "userRejected",
]);
export const SilanWorkVerificationRecord = Schema.Struct({
  status: resultState,
  criteria: Schema.Array(SilanWorkCriterionOutcome).check(
    Schema.isMaxLength(SILAN_WORK_MAX_CRITERIA),
  ),
  at: IsoDateTime,
  gateReceipts: Schema.optionalKey(Schema.Array(SilanWorkGateReceipt)),
  evalReceipts: Schema.optionalKey(Schema.Array(SilanWorkEvalReceipt)),
  blindReviewReceipts: Schema.optionalKey(Schema.Array(SilanWorkBlindReviewReceipt)),
});
export type SilanWorkVerificationRecord = typeof SilanWorkVerificationRecord.Type;

export const SilanWorkResult = Schema.Struct({
  status: Schema.Union([resultState, Schema.Literal("awaitingVerification")]),
  verification: Schema.optionalKey(
    Schema.Struct({
      ...SilanWorkVerificationRecord.fields,
      experience: SilanExperienceRef,
    }),
  ),
  files: Schema.Array(Schema.Struct({ path: Schema.String, sizeBytes: rowCount, sha256 })).check(
    Schema.isMaxLength(64),
  ),
  filesTruncated: Schema.Boolean,
  finalMessage: Schema.String,
  checkpoint: Schema.NullOr(
    Schema.Struct({
      id: CheckpointId,
      ref: CheckpointRef,
      parentId: Schema.NullOr(CheckpointId),
    }),
  ),
  confirmedSelection: Schema.optionalKey(SilanWorkConfirmedSelection),
  gitHandoff: Schema.optionalKey(SilanWorkGitHandoff),
  mergeReceipt: Schema.optionalKey(SilanWorkMergeReceipt),
  mergeProposed: Schema.optionalKey(
    Schema.Struct({
      headCommit: gitSha,
      targetBranch: Schema.String,
      targetHeadCommit: gitSha,
      highRiskPaths: Schema.Array(Schema.String),
    }),
  ),
});
export type SilanWorkResult = typeof SilanWorkResult.Type;

export const SilanWorkDelegation = Schema.Struct({
  attempt: Schema.Int.check(Schema.isGreaterThan(0)),
  threadId: ThreadId,
  runId: Schema.optionalKey(RunId),
  sourceRunId: SilanRunId,
  requestedByRunId: Schema.optionalKey(SilanRunId),
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(ProviderOptionSelections),
  confirmedSelection: Schema.optionalKey(SilanWorkConfirmedSelection),
  actualModel: Schema.optionalKey(TrimmedNonEmptyString),
  status: workStatus,
  requestedAt: IsoDateTime,
  startedAt: Schema.optionalKey(IsoDateTime),
  finishedAt: Schema.optionalKey(IsoDateTime),
  /** Set when Silan reads a finished result back into her conversation. */
  consumedAt: Schema.optionalKey(IsoDateTime),
  usage: Schema.optionalKey(
    Schema.Struct({
      tokens: Schema.optionalKey(TurnTokenUsage),
      snapshot: Schema.optionalKey(OrchestrationV2ProviderTurnTokenUsage),
    }),
  ),
  events: Schema.Array(SilanWorkEvent).check(Schema.isMaxLength(16)),
  /** Clarification the starter appended to the goal on a repair attempt. */
  repairNote: Schema.optionalKey(boundedText(SILAN_WORK_MAX_REPAIR_NOTE_LENGTH)),
  /** Client-visible progress derived from the attempt's turn items. */
  progress: Schema.optionalKey(SilanWorkProgress),
  result: Schema.optionalKey(
    Schema.Struct({
      ...SilanWorkResult.fields,
      experience: SilanExperienceRef,
    }),
  ),
});
export type SilanWorkDelegation = typeof SilanWorkDelegation.Type;

/** Why a proposal could not be self-approved and stayed `proposed`. */
export const SilanWorkPendingReason = Schema.Literals([
  "approvalMode",
  "userRequested",
  "askBefore",
  // No longer produced: MCP writes now follow the same dynamic scope judgment
  // as other Work. Kept so stored approval records still decode.
  "mcpWrite",
  "attemptsExceeded",
  "minutesExceeded",
  "concurrencyLimit",
  "noEnabledExecutors",
  "credentialUse",
]);
export type SilanWorkPendingReason = typeof SilanWorkPendingReason.Type;

/** The `silanDelegation` scope snapshot an approval decision was made against. */
export const SilanWorkApprovalScope = Schema.Struct({
  approval: Schema.Literals(["silan", "user"]),
  executors: Schema.optionalKey(Schema.Array(ProviderInstanceId)),
  askBefore: Schema.Array(SilanDelegationAskRule),
  maxAttempts: Schema.Int,
  maxMinutes: Schema.Int,
  maxConcurrent: Schema.Int,
});
export type SilanWorkApprovalScope = typeof SilanWorkApprovalScope.Type;

/**
 * Best-effort evidence that an unsandboxed executor reached outside its working
 * directory. Detection scans provider-reported events only; it cannot prove the
 * absence of indirect writes.
 */
export const SilanWorkBoundaryEvidence = Schema.Struct({
  at: IsoDateTime,
  summary: boundedText(SILAN_WORK_MAX_BOUNDARY_SUMMARY_LENGTH),
  writes: Schema.Array(boundedText(SILAN_WORK_MAX_PATH_LENGTH)).check(
    Schema.isMaxLength(SILAN_WORK_MAX_BOUNDARY_ITEMS),
  ),
});
export type SilanWorkBoundaryEvidence = typeof SilanWorkBoundaryEvidence.Type;

export const SilanWorkApproval = Schema.Struct({
  by: Schema.Literals(["silan", "user"]),
  decision: Schema.optionalKey(Schema.Literals(["selfApproved", "asked"])),
  at: IsoDateTime,
  reason: Schema.optionalKey(boundedText(SILAN_WORK_MAX_APPROVAL_REASON_LENGTH)),
  parameterHash: sha256,
  scope: SilanWorkApprovalScope,
  pendingReasons: Schema.optionalKey(
    Schema.Array(SilanWorkPendingReason).check(Schema.isMaxLength(SILAN_WORK_MAX_PENDING_REASONS)),
  ),
  matchedAskRule: Schema.optionalKey(SilanDelegationAskRule),
  boundary: Schema.optionalKey(SilanWorkBoundaryEvidence),
  /** The user accepted a result recorded under `boundary` anyway. */
  boundaryReviewed: Schema.optionalKey(Schema.Boolean),
  directory: Schema.optionalKey(Schema.NonEmptyString),
  /** Values narrowed to the scope cap on a self-approval, as [asked, applied]. */
  clamped: Schema.optionalKey(
    Schema.Struct({
      budget: Schema.optionalKey(Schema.Tuple([Schema.Int, Schema.Int])),
      expiresInMinutes: Schema.optionalKey(Schema.Tuple([Schema.Int, Schema.Int])),
    }),
  ),
  autoStart: Schema.optionalKey(
    Schema.Struct({
      commandId: SilanCommandId,
      status: Schema.Literals(["queued_to_start", "blocked"]),
      reason: Schema.optionalKey(Schema.String),
    }),
  ),
  /** Executor chosen at start when an askBefore rule sent the Work back to proposed. */
  selectedInstanceId: Schema.optionalKey(ProviderInstanceId),
  selectedModel: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  selectedOptions: Schema.optionalKey(ProviderOptionSelections),
  /** Non-secret disclosure of which credentials are bound to this Work or Bot. */
  credentialDisclosures: Schema.optionalKey(
    Schema.Array(SilanCredentialApprovalDisclosure).check(
      Schema.isMaxLength(SILAN_MAX_CREDENTIAL_BINDINGS),
    ),
  ),
  startedAt: Schema.optionalKey(IsoDateTime),
});
export type SilanWorkApproval = typeof SilanWorkApproval.Type;

export const SilanWorkStatus = Schema.Literals([
  "proposed",
  "approved",
  "revoked",
  "expired",
  "completed",
]);
export type SilanWorkStatus = typeof SilanWorkStatus.Type;

export const SilanWorkMcpResult = Schema.Struct({
  ok: Schema.Boolean,
  content: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  structuredContent: Schema.optionalKey(Schema.Unknown),
  summary: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4_000))),
  completedAt: IsoDateTime,
});
export type SilanWorkMcpResult = typeof SilanWorkMcpResult.Type;

export const SilanWork = Schema.Struct({
  id: SilanWorkId,
  conversationId: SilanConversationId,
  matterId: Schema.optionalKey(SilanMatterId),
  environmentId: EnvironmentId,
  principalId: SilanPrincipalId,
  ownerScope: SilanScopeId,
  ...proposalFields,
  inputs: SilanWorkParameters.fields.inputs,
  executor,
  resource,
  expiresAt: IsoDateTime,
  status: SilanWorkStatus,
  revision: SilanRevision,
  revokedAt: Schema.optionalKey(IsoDateTime),
  approval: Schema.optionalKey(SilanWorkApproval),
  delegation: Schema.optionalKey(SilanWorkDelegation),
  mcpResult: Schema.optionalKey(SilanWorkMcpResult),
});
export type SilanWork = typeof SilanWork.Type;

export const SilanWorkGrant = Schema.Struct({
  environmentId: EnvironmentId,
  principalId: SilanPrincipalId,
  workId: SilanWorkId,
  category: SilanWorkCategory,
  resource,
  budget: proposalFields.budget,
  expiresAt: IsoDateTime,
  approvedParameterHash: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  revision: SilanRevision,
});
export type SilanWorkGrant = typeof SilanWorkGrant.Type;

export const SilanListWorkInput = Schema.Struct({
  conversationId: Schema.optionalKey(SilanConversationId),
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  statuses: Schema.optionalKey(
    Schema.Array(SilanWorkStatus).check(Schema.isMaxLength(SilanWorkStatus.literals.length)),
  ),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
export type SilanListWorkInput = typeof SilanListWorkInput.Type;
export const SilanListWorkResult = Schema.Struct({
  works: Schema.Array(SilanWork),
  hasMore: Schema.optionalKey(Schema.Boolean),
  totalCount: Schema.optionalKey(rowCount),
});

const workCommandFields = {
  conversationId: SilanConversationId,
  workId: SilanWorkId,
  expectedRevision: SilanRevision,
  commandId: SilanCommandId,
};
export const SilanDecideWorkInput = Schema.Struct({
  ...workCommandFields,
  startImmediately: Schema.optionalKey(Schema.Boolean),
  instanceId: Schema.optionalKey(ProviderInstanceId),
  model: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  options: Schema.optionalKey(ProviderOptionSelections),
});
export type SilanDecideWorkInput = typeof SilanDecideWorkInput.Type;

export const SilanStartWorkInput = Schema.Struct({
  ...workCommandFields,
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  options: Schema.optionalKey(ProviderOptionSelections),
  repairNote: Schema.optionalKey(boundedText(SILAN_WORK_MAX_REPAIR_NOTE_LENGTH)),
});
export type SilanStartWorkInput = typeof SilanStartWorkInput.Type;

export const SilanWorkAttemptInput = Schema.Struct({
  ...workCommandFields,
  attempt: SilanWorkDelegation.fields.attempt,
});
export type SilanWorkAttemptInput = typeof SilanWorkAttemptInput.Type;
export const SilanCancelWorkInput = SilanWorkAttemptInput;
export type SilanCancelWorkInput = SilanWorkAttemptInput;

export const SilanWorkResultTarget = Schema.Struct({
  workId: SilanWorkId,
  expectedRevision: SilanRevision,
  attempt: SilanWorkDelegation.fields.attempt,
});
export type SilanWorkResultTarget = typeof SilanWorkResultTarget.Type;
export const SilanReadWorkFile = Schema.Struct({ ...SilanWorkResultTarget.fields, path });
export type SilanReadWorkFile = typeof SilanReadWorkFile.Type;
export interface SilanReadWorkFileResult {
  readonly path: string;
  readonly sha256: string;
  readonly text: string;
  readonly truncated: boolean;
}
export const SilanRecordWorkJudgement = Schema.Struct({
  ...SilanReadWorkFile.fields,
  criterion: rowCount.check(Schema.isLessThan(SILAN_WORK_MAX_CRITERIA)),
  outcome: Schema.Literals(["pass", "fail"]),
  sha256,
  quote: boundedText(SILAN_WORK_MAX_EVIDENCE_LENGTH),
});
export type SilanRecordWorkJudgement = typeof SilanRecordWorkJudgement.Type;

export const SilanDecideWorkResult = Schema.Struct({
  work: SilanWork,
  receipt: SilanReceipt,
  startStatus: Schema.optionalKey(Schema.Literals(["queued_to_start", "started", "blocked"])),
});
export type SilanDecideWorkResult = typeof SilanDecideWorkResult.Type;

export const SilanReadWorkDiffInput = Schema.Struct({
  workId: SilanWorkId,
  baseCommit: Schema.optionalKey(gitSha),
  headCommit: Schema.optionalKey(gitSha),
  pathPrefix: Schema.optionalKey(SilanWorkRelativePath),
  cursor: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(32))),
  maxBytes: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: SILAN_WORK_DIFF_MAX_BYTES })),
  ),
});
export type SilanReadWorkDiffInput = typeof SilanReadWorkDiffInput.Type;

export const SilanReadWorkDiffResult = Schema.Struct({
  baseCommit: gitSha,
  headCommit: gitSha,
  targetHeadCommit: Schema.optionalKey(gitSha),
  behindTarget: Schema.optionalKey(Schema.Boolean),
  diff: Schema.String,
  byteOffset: rowCount,
  byteLength: rowCount,
  totalBytes: rowCount,
  nextCursor: Schema.NullOr(TrimmedNonEmptyString),
  truncated: Schema.Boolean,
});
export type SilanReadWorkDiffResult = typeof SilanReadWorkDiffResult.Type;

export const SilanRecordWorkGateReceiptInput = Schema.Struct({
  workId: SilanWorkId,
  headCommit: gitSha,
  kind: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  targetPaths: Schema.Array(Schema.String),
  exitCode: Schema.Int,
  allPassed: Schema.Boolean,
  summary: Schema.String.check(Schema.isMaxLength(2_000)),
});
export type SilanRecordWorkGateReceiptInput = typeof SilanRecordWorkGateReceiptInput.Type;

export const SilanRebaseWorkInput = Schema.Struct({
  workId: SilanWorkId,
  targetBranch: Schema.optionalKey(baseRef),
});
export type SilanRebaseWorkInput = typeof SilanRebaseWorkInput.Type;

export const SilanRebaseWorkResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("rebased"),
    targetBranch: TrimmedNonEmptyString,
    targetCommit: gitSha,
    previousHeadCommit: gitSha,
    headCommit: gitSha,
    gitHandoff: SilanWorkGitHandoff,
    work: SilanWork,
  }),
  Schema.Struct({
    status: Schema.Literal("conflict"),
    targetBranch: TrimmedNonEmptyString,
    targetCommit: gitSha,
    conflictFiles: Schema.Array(Schema.String),
    abortedCleanly: Schema.Boolean,
    work: SilanWork,
  }),
]);
export type SilanRebaseWorkResult = typeof SilanRebaseWorkResult.Type;

export const SilanMergeWorkFastForwardInput = Schema.Struct({
  workId: SilanWorkId,
  expectedHeadCommit: gitSha,
  targetBranch: Schema.optionalKey(baseRef),
  acknowledgeHighRiskPaths: Schema.optionalKey(Schema.Boolean),
});
export type SilanMergeWorkFastForwardInput = typeof SilanMergeWorkFastForwardInput.Type;

export const SilanMergeWorkFastForwardResult = Schema.Struct({
  mergedCommit: gitSha,
  targetBranch: TrimmedNonEmptyString,
  mergedAt: IsoDateTime,
  work: SilanWork,
});
export type SilanMergeWorkFastForwardResult = typeof SilanMergeWorkFastForwardResult.Type;

export const SilanRunWorkGateInput = Schema.Struct({
  workId: SilanWorkId,
  headCommit: gitSha,
  kind: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  scriptPath: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(512), Schema.makeFilter(isWellFormedUnicode)),
  ),
  targetPaths: Schema.Array(SilanWorkRelativePath).check(Schema.isMaxLength(64)),
  credentialBindings: Schema.optionalKey(SilanCredentialBindings),
  credentialIds: Schema.optionalKey(
    Schema.Array(SilanCredentialId).check(
      Schema.isMaxLength(SILAN_MAX_CREDENTIAL_BINDINGS),
      Schema.makeFilter((ids) => new Set(ids).size === ids.length),
    ),
  ),
  timeoutMs: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 900_000 })),
  ),
});
export type SilanRunWorkGateInput = typeof SilanRunWorkGateInput.Type;

export const SilanRunWorkGateResult = Schema.Struct({
  receipt: SilanWorkGateReceipt,
  durationMs: rowCount,
  work: SilanWork,
});
export type SilanRunWorkGateResult = typeof SilanRunWorkGateResult.Type;

export const SilanSteerWorkInput = Schema.Struct({
  ...SilanWorkAttemptInput.fields,
  text: boundedText(8000),
  threadId: Schema.optionalKey(ThreadId),
  runId: Schema.optionalKey(RunId),
});
export type SilanSteerWorkInput = typeof SilanSteerWorkInput.Type;
export const SilanSteerWorkResult = Schema.Struct({
  work: SilanWork,
  threadId: ThreadId,
  runId: RunId,
  sequence: rowCount,
  disposition: Schema.Literals(["submitted", "continued"]),
});

export const SilanRequestWorkReworkInput = Schema.Struct({
  ...SilanWorkAttemptInput.fields,
  expectedHeadCommit: gitSha,
  instructions: boundedText(SILAN_WORK_MAX_REPAIR_NOTE_LENGTH),
  gateReceiptId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  blindReviewId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
});
export type SilanRequestWorkReworkInput = typeof SilanRequestWorkReworkInput.Type;

export const SilanReleaseWorktreeInput = Schema.Struct({ workId: SilanWorkId });
export type SilanReleaseWorktreeInput = typeof SilanReleaseWorktreeInput.Type;
export const SilanReleaseWorktreeResult = Schema.Struct({ released: Schema.Boolean });
export const SilanCleanupWorktreeInput = Schema.Struct({ workId: SilanWorkId });
export type SilanCleanupWorktreeInput = typeof SilanCleanupWorktreeInput.Type;
export const SilanCleanupWorktreeResult = Schema.Struct({
  worktreeRemoved: Schema.Boolean,
  branchDeleted: Schema.Boolean,
  branch: Schema.NullOr(Schema.String),
});
export type SilanCleanupWorktreeResult = typeof SilanCleanupWorktreeResult.Type;

// Reversible snapshots for Work that runs on a non-Git local folder (or the
// scratch sandbox): one row per file revision, keyed by logical mount+path,
// never machine-only absolute paths.
const sha256Hex = Schema.NonEmptyString.check(Schema.isPattern(/^[a-f0-9]{64}$/u));

export const SilanFileSnapshotSummary = Schema.Struct({
  snapshotId: TrimmedNonEmptyString,
  workId: Schema.NullOr(SilanWorkId),
  spaceId: Schema.NullOr(SilanSpaceId),
  mountId: Schema.NullOr(SilanSpaceMountId),
  rootLabel: Schema.NullOr(Schema.NonEmptyString),
  relPath: SilanWorkRelativePath,
  revisionSeq: rowCount,
  beforeExisted: Schema.Boolean,
  beforeSha256: Schema.NullOr(sha256Hex),
  afterSha256: Schema.NullOr(sha256Hex),
  conflictDraftRelPath: Schema.NullOr(SilanWorkRelativePath),
  createdAt: IsoDateTime,
  restoredAt: Schema.NullOr(IsoDateTime),
});
export type SilanFileSnapshotSummary = typeof SilanFileSnapshotSummary.Type;

export const SilanListWorkFileSnapshotsInput = Schema.Struct({ workId: SilanWorkId });
export type SilanListWorkFileSnapshotsInput = typeof SilanListWorkFileSnapshotsInput.Type;

export const SilanListWorkFileSnapshotsResult = Schema.Struct({
  work: SilanWork,
  snapshots: Schema.Array(SilanFileSnapshotSummary),
});
export type SilanListWorkFileSnapshotsResult = typeof SilanListWorkFileSnapshotsResult.Type;

export const SilanRestoreWorkFilesInput = Schema.Struct({
  workId: SilanWorkId,
  snapshotId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type SilanRestoreWorkFilesInput = typeof SilanRestoreWorkFilesInput.Type;

export const SilanWorkFileRestoreOutcome = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("restored"),
    snapshotId: TrimmedNonEmptyString,
    relPath: SilanWorkRelativePath,
    restoredSha256: Schema.NullOr(sha256Hex),
  }),
  Schema.Struct({
    status: Schema.Literal("conflictSavedToDraft"),
    snapshotId: TrimmedNonEmptyString,
    relPath: SilanWorkRelativePath,
    draftRelPath: SilanWorkRelativePath,
  }),
  Schema.Struct({
    status: Schema.Literal("skipped"),
    relPath: Schema.optionalKey(SilanWorkRelativePath),
    reason: Schema.Literals(["notFound", "alreadyRestored", "snapshotTooLarge", "noSnapshots"]),
  }),
]);
export type SilanWorkFileRestoreOutcome = typeof SilanWorkFileRestoreOutcome.Type;

export const SilanRestoreWorkFilesResult = Schema.Struct({
  work: SilanWork,
  outcomes: Schema.Array(SilanWorkFileRestoreOutcome),
  restoredCount: rowCount,
  draftCount: rowCount,
});
export type SilanRestoreWorkFilesResult = typeof SilanRestoreWorkFilesResult.Type;
const profileId = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/),
);
export const SilanRunWorkGateProfileInput = Schema.Struct({
  workId: SilanWorkId,
  headCommit: gitSha,
  profileId: profileId.check(Schema.isMaxLength(64)),
  targetPaths: SilanRunWorkGateInput.fields.targetPaths,
});
export type SilanRunWorkGateProfileInput = typeof SilanRunWorkGateProfileInput.Type;
export const SilanRunWorkEvalInput = Schema.Struct({
  workId: SilanWorkId,
  headCommit: gitSha,
  profileId,
  credentialId: SilanCredentialId,
  caseIds: Schema.Array(profileId).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(100),
    Schema.makeFilter((ids) => new Set(ids).size === ids.length),
  ),
});
export type SilanRunWorkEvalInput = typeof SilanRunWorkEvalInput.Type;
export const SilanStartWorkBlindReviewInput = Schema.Struct({
  workId: SilanWorkId,
  headCommit: Schema.optionalKey(gitSha),
  seats: Schema.Array(
    Schema.Struct({
      seatId: TrimmedNonEmptyString.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,64}$/)),
      instanceId: ProviderInstanceId,
      model: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
      reasoningEffort: Schema.optionalKey(Schema.NullOr(SilanReasoningEffort)),
    }),
  ).check(
    Schema.isMinLength(2),
    Schema.isMaxLength(4),
    Schema.makeFilter((seats) => new Set(seats.map(({ seatId }) => seatId)).size === seats.length),
  ),
});
export type SilanStartWorkBlindReviewInput = typeof SilanStartWorkBlindReviewInput.Type;
export const SilanDecideWorkBlindReviewInput = Schema.Struct({
  ...SilanWorkAttemptInput.fields,
  headCommit: gitSha,
  reviewId: TrimmedNonEmptyString,
  decision: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("choose"), optionId: TrimmedNonEmptyString }),
    Schema.Struct({ kind: Schema.Literal("rework") }),
  ]),
});
export type SilanDecideWorkBlindReviewInput = typeof SilanDecideWorkBlindReviewInput.Type;
export const SilanWorkValidationTarget = Schema.Struct({
  workId: SilanWorkId,
  kind: SilanWorkValidationKind,
});
export type SilanWorkValidationTarget = typeof SilanWorkValidationTarget.Type;
export const SilanWorkValidationStatus = Schema.Struct({
  kind: SilanWorkValidationKind,
  progress: Schema.NullOr(SilanWorkValidationProgress),
  work: SilanWork,
});
export type SilanWorkValidationStatus = typeof SilanWorkValidationStatus.Type;
export const SilanRunWorkGateRequest = Schema.Union([
  SilanRunWorkGateProfileInput,
  SilanRunWorkGateInput,
]);
export type SilanRunWorkGateRequest = typeof SilanRunWorkGateRequest.Type;
export const SilanRunWorkGateResponse = Schema.Union([
  SilanRunWorkGateResult,
  SilanWorkValidationStatus,
]);
export type SilanRunWorkGateResponse = typeof SilanRunWorkGateResponse.Type;

export class SilanWorkError extends Schema.TaggedError<SilanWorkError>()("SilanWorkError", {
  reason: Schema.Literals([
    "notFound",
    "notApproved",
    "expired",
    "denied",
    "revisionConflict",
    "invalidScope",
    "parametersChanged",
    "budgetExhausted",
    "concurrencyLimit",
    "invalidInputs",
    "proposalLimit",
    "sandboxUnavailable",
    "providerUnavailable",
    "outOfScope",
    "mountRequired",
    "ambiguousMount",
    "mountMissing",
    "crossSpaceForbidden",
    "executorMismatch",
    "invalidModelOptions",
    "credentialDenied",
    "credentialRevoked",
    "credentialUnsupported",
    "alreadyRunning",
    "notRunning",
    "invalidResultState",
    "invalidEvidence",
    "detachedHead",
    "dirtyWorktree",
    "gitHandoffUnavailable",
    "headCommitMismatch",
    "needsRebase",
    "rebaseConflict",
    "gateReceiptRequired",
    "highRiskPathConfirmationRequired",
    "mergeFailed",
    ...criterionReason.literals,
    "failed",
  ]),
  detail: Schema.optionalKey(Schema.String),
}) {
  override get message() {
    if (this.detail) return this.detail;
    switch (this.reason) {
      case "outOfScope":
        return "The configured delegation scope no longer permits this Work.";
      case "mountRequired":
        return "This Space has no mounted repository yet. Mount a repository before delegating repository work.";
      case "ambiguousMount":
        return "This Space has multiple mounted repositories; specify mountId to choose one.";
      case "mountMissing":
        return "The mounted repository is missing or its underlying project was deleted.";
      case "crossSpaceForbidden":
        return "The requested Space, mount, repository, or Bot is outside the active Space.";
      case "executorMismatch":
        return "This Work's approval is bound to a different executor.";
      case "invalidModelOptions":
        return "One or more requested model options are unsupported or invalid for the selected executor and model.";
      case "credentialDenied":
        return "One or more bound credentials are not permitted for this Work.";
      case "credentialRevoked":
        return "A bound credential has been revoked and cannot be injected.";
      case "credentialUnsupported":
        return "The selected provider adapter does not support runtime credential injection.";
      case "detachedHead":
        return "Work requires a named Git branch and cannot fall back to detached HEAD.";
      case "dirtyWorktree":
        return "The worktree or target repository has uncommitted changes.";
      case "gitHandoffUnavailable":
        return "This Work does not have a complete, mergeable Git handoff record.";
      case "headCommitMismatch":
        return "The worktree HEAD commit does not match the expected commit SHA.";
      case "needsRebase":
        return "The target branch has advanced since baseCommit; rebase and re-verify before merging.";
      case "rebaseConflict":
        return "Rebasing onto the target branch hit merge conflicts and was aborted cleanly.";
      case "gateReceiptRequired":
        return "A passing gate receipt bound to the exact headCommit is required before merging.";
      case "highRiskPathConfirmationRequired":
        return "This Work touches protected high-risk paths and requires explicit confirmation before merging.";
      case "mergeFailed":
        return "Local fast-forward merge could not be completed.";
      default:
        return this.reason;
    }
  }
}

export const SilanWorkRpcError = Schema.Union([
  ...SilanReadError.members,
  SilanCommandConflictError,
  SilanWorkError,
]);
export type SilanWorkRpcError = typeof SilanWorkRpcError.Type;
