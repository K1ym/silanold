import type { SilanCredentialSummary } from "@t3tools/contracts/silan/credentials";
import type { SilanSpaceId, SilanSpaceMountId } from "@t3tools/contracts/silan/domain";
import type {
  SilanWork,
  SilanWorkGateReceipt,
  SilanWorkGitHandoff,
  SilanWorkMergeReceipt,
} from "@t3tools/contracts/silan/work";

export function shortGitSha(sha: string): string {
  const trimmed = sha.trim();
  return trimmed.length <= 7 ? trimmed : trimmed.slice(0, 7);
}

export type WorkGateStatus =
  | { readonly kind: "passed"; readonly receipt: SilanWorkGateReceipt }
  | { readonly kind: "failed"; readonly receipt: SilanWorkGateReceipt }
  | { readonly kind: "stale"; readonly latestReceipt: SilanWorkGateReceipt }
  | { readonly kind: "missing" };

function sortReceiptsNewestFirst(
  receipts: ReadonlyArray<SilanWorkGateReceipt>,
): ReadonlyArray<SilanWorkGateReceipt> {
  return [...receipts].toSorted((a, b) => {
    const diff = Date.parse(b.at) - Date.parse(a.at);
    return Number.isFinite(diff) && diff !== 0 ? diff : 0;
  });
}

export function resolveWorkGateStatus(
  gitHandoff: Pick<SilanWorkGitHandoff, "headCommit">,
  gateReceipts: ReadonlyArray<SilanWorkGateReceipt> | undefined,
): WorkGateStatus {
  if (!gateReceipts || gateReceipts.length === 0) {
    return { kind: "missing" };
  }
  const ordered = sortReceiptsNewestFirst(gateReceipts);
  const matching = ordered.find((receipt) => receipt.headCommit === gitHandoff.headCommit);
  if (matching !== undefined) {
    return matching.allPassed
      ? { kind: "passed", receipt: matching }
      : { kind: "failed", receipt: matching };
  }
  const latest = ordered[0];
  return latest !== undefined ? { kind: "stale", latestReceipt: latest } : { kind: "missing" };
}

export function isWorkBehindTarget(
  gitHandoff: Pick<SilanWorkGitHandoff, "baseCommit"> | null | undefined,
  diffMeta:
    | {
        readonly behindTarget?: boolean | undefined;
        readonly targetHeadCommit?: string | undefined;
      }
    | null
    | undefined,
): boolean {
  if (!gitHandoff || !diffMeta) return false;
  if (diffMeta.behindTarget === true) return true;
  if (
    typeof diffMeta.targetHeadCommit === "string" &&
    diffMeta.targetHeadCommit.length > 0 &&
    diffMeta.targetHeadCommit !== gitHandoff.baseCommit
  ) {
    return true;
  }
  return false;
}

export type WorkFastForwardBlockingReason =
  | "alreadyMerged"
  | "collectionFailed"
  | "dirtyWorktree"
  | "behindTarget"
  | "gateMissing"
  | "gateStale"
  | "gateFailed"
  | "highRiskUnconfirmed"
  | "permissionDenied"
  | "busy";

export interface WorkFastForwardReadiness {
  readonly allowed: boolean;
  readonly blockingReason: WorkFastForwardBlockingReason | null;
  readonly unconfirmedHighRiskPaths: ReadonlyArray<string>;
}

export function evaluateWorkFastForwardMergeReadiness(input: {
  readonly gitHandoff: SilanWorkGitHandoff;
  readonly mergeReceipt?: SilanWorkMergeReceipt | undefined;
  readonly gateStatus: WorkGateStatus;
  readonly acknowledgedHighRiskPaths: ReadonlySet<string>;
  readonly hasMergePermission: boolean;
  readonly busy: boolean;
  readonly behindTarget?: boolean | undefined;
}): WorkFastForwardReadiness {
  const unconfirmedHighRiskPaths = input.gitHandoff.highRiskPaths.filter(
    (path) => !input.acknowledgedHighRiskPaths.has(path),
  );
  if (input.mergeReceipt !== undefined) {
    return { allowed: false, blockingReason: "alreadyMerged", unconfirmedHighRiskPaths };
  }
  if (input.gitHandoff.collectionStatus === "failed") {
    return { allowed: false, blockingReason: "collectionFailed", unconfirmedHighRiskPaths };
  }
  if (input.gitHandoff.dirtyWorktree) {
    return { allowed: false, blockingReason: "dirtyWorktree", unconfirmedHighRiskPaths };
  }
  if (input.behindTarget === true) {
    return { allowed: false, blockingReason: "behindTarget", unconfirmedHighRiskPaths };
  }
  if (input.gateStatus.kind === "missing") {
    return { allowed: false, blockingReason: "gateMissing", unconfirmedHighRiskPaths };
  }
  if (input.gateStatus.kind === "stale") {
    return { allowed: false, blockingReason: "gateStale", unconfirmedHighRiskPaths };
  }
  if (input.gateStatus.kind === "failed") {
    return { allowed: false, blockingReason: "gateFailed", unconfirmedHighRiskPaths };
  }
  if (unconfirmedHighRiskPaths.length > 0) {
    return { allowed: false, blockingReason: "highRiskUnconfirmed", unconfirmedHighRiskPaths };
  }
  if (!input.hasMergePermission) {
    return { allowed: false, blockingReason: "permissionDenied", unconfirmedHighRiskPaths };
  }
  if (input.busy) {
    return { allowed: false, blockingReason: "busy", unconfirmedHighRiskPaths };
  }
  return { allowed: true, blockingReason: null, unconfirmedHighRiskPaths: [] };
}

export function parseGateTargetPaths(raw: string): ReadonlyArray<string> {
  const unique = new Set<string>();
  for (const token of raw.split(/[\s,]+/u)) {
    const trimmed = token.trim();
    if (trimmed.length > 0) unique.add(trimmed);
  }
  return [...unique].slice(0, 64);
}

export type UnifiedDiffLineKind = "header" | "hunk" | "add" | "del" | "context";

export function classifyUnifiedDiffLine(line: string): UnifiedDiffLineKind {
  if (
    line.startsWith("diff --git ") ||
    line.startsWith("index ") ||
    line.startsWith("--- ") ||
    line.startsWith("+++ ")
  ) {
    return "header";
  }
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "context";
}

export function extractWorkGitErrorReason(failure: unknown): {
  readonly reason: string | null;
  readonly detail: string | null;
} {
  if (!failure || typeof failure !== "object") {
    return { reason: null, detail: null };
  }
  const record = failure as Record<string, unknown>;
  if (record._tag === "SilanAccessDeniedError") {
    return { reason: "accessDenied", detail: null };
  }
  if (record._tag === "SilanWorkError") {
    return {
      reason: typeof record.reason === "string" ? record.reason : null,
      detail: typeof record.detail === "string" && record.detail.trim() ? record.detail : null,
    };
  }
  if (typeof record.message === "string" && record.message.trim().length > 0) {
    return { reason: null, detail: record.message.trim() };
  }
  return { reason: null, detail: null };
}

export function selectEligibleWorkGateCredentials(
  credentials: ReadonlyArray<SilanCredentialSummary>,
  spaceId: SilanSpaceId | null,
): ReadonlyArray<SilanCredentialSummary> {
  return credentials.filter((cred) => {
    if (cred.revokedAt !== null) return false;
    if (!cred.allowedTargets.includes("work")) return false;
    if (cred.spaceId === null) return true;
    return spaceId !== null && cred.spaceId === spaceId;
  });
}

export function isWorkResultReviewable(work: SilanWork): {
  readonly canAccept: boolean;
  readonly canReject: boolean;
} {
  const result = work.delegation?.result;
  if (!result || result.mergeReceipt !== undefined) {
    return { canAccept: false, canReject: false };
  }
  const resultStatus = result.status === "awaitingVerification" ? "executed" : result.status;
  const reviewable =
    (work.status === "approved" || work.status === "expired") &&
    (resultStatus === "verified" || resultStatus === "verificationFailed");
  const boundaryRejectable =
    Boolean(work.acceptance?.length) &&
    (work.status === "approved" || work.status === "expired") &&
    resultStatus === "boundaryViolation";
  const resultChanged = Boolean(
    result.verification?.criteria.some(
      (criterion) => criterion.status === "fail" && criterion.reason === "resultChanged",
    ),
  );
  return {
    canAccept: reviewable && !resultChanged,
    canReject: reviewable || boundaryRejectable,
  };
}

export interface StoredWorkGateConfig {
  readonly profileId: string;
  readonly targetPathsRaw: string;
  readonly evalProfileId: string;
  readonly evalCaseIdsRaw: string;
  readonly evalCredentialId: string;
}

const DEFAULT_GATE_CONFIG: StoredWorkGateConfig = {
  profileId: "explicit-gate",
  targetPathsRaw: "",
  evalProfileId: "smoke",
  evalCaseIdsRaw: "default",
  evalCredentialId: "",
};

function workGateStorageKey(
  spaceId: SilanSpaceId | null | undefined,
  mountId: SilanSpaceMountId | null | undefined,
): string {
  return `silan:work-validation-config:v1:${spaceId ?? "global"}:${mountId ?? "default"}`;
}

export function readStoredWorkGateConfig(
  spaceId: SilanSpaceId | null | undefined,
  mountId: SilanSpaceMountId | null | undefined,
  storage: Pick<Storage, "getItem"> | null = typeof window === "undefined"
    ? null
    : window.localStorage,
): StoredWorkGateConfig {
  if (!storage) return DEFAULT_GATE_CONFIG;
  try {
    const raw = storage.getItem(workGateStorageKey(spaceId, mountId));
    if (!raw) return DEFAULT_GATE_CONFIG;
    const parsed = JSON.parse(raw) as Partial<StoredWorkGateConfig>;
    return {
      profileId:
        typeof parsed.profileId === "string" && parsed.profileId.trim()
          ? parsed.profileId.trim()
          : DEFAULT_GATE_CONFIG.profileId,
      targetPathsRaw: typeof parsed.targetPathsRaw === "string" ? parsed.targetPathsRaw : "",
      evalProfileId:
        typeof parsed.evalProfileId === "string" && parsed.evalProfileId.trim()
          ? parsed.evalProfileId.trim()
          : DEFAULT_GATE_CONFIG.evalProfileId,
      evalCaseIdsRaw:
        typeof parsed.evalCaseIdsRaw === "string" && parsed.evalCaseIdsRaw.trim()
          ? parsed.evalCaseIdsRaw
          : DEFAULT_GATE_CONFIG.evalCaseIdsRaw,
      evalCredentialId: typeof parsed.evalCredentialId === "string" ? parsed.evalCredentialId : "",
    };
  } catch {
    return DEFAULT_GATE_CONFIG;
  }
}

export function writeStoredWorkGateConfig(
  spaceId: SilanSpaceId | null | undefined,
  mountId: SilanSpaceMountId | null | undefined,
  patch: Partial<StoredWorkGateConfig>,
  storage: Pick<Storage, "getItem" | "setItem"> | null = typeof window === "undefined"
    ? null
    : window.localStorage,
): StoredWorkGateConfig {
  const next: StoredWorkGateConfig = {
    ...readStoredWorkGateConfig(spaceId, mountId, storage),
    ...patch,
  };
  if (storage) {
    try {
      storage.setItem(workGateStorageKey(spaceId, mountId), JSON.stringify(next));
    } catch {
      return next;
    }
  }
  return next;
}
