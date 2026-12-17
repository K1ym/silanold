import type { SilanCleanupWorktreeResult, SilanWork } from "@t3tools/contracts/silan/work";

// Mirrors the server guard: only temporary Silan work branches are ever pruned.
const SILAN_WORK_BRANCH_PREFIX = "silan/work/";

/** Merged Git work whose temporary branch may still be on disk if automatic cleanup was skipped. */
export function canOfferWorktreeCleanup(work: Pick<SilanWork, "resource" | "delegation">): boolean {
  if (work.resource.kind !== "projectWorktree") return false;
  const branch = work.resource.branch;
  if (branch === null || !branch.startsWith(SILAN_WORK_BRANCH_PREFIX)) return false;
  return work.delegation?.result?.mergeReceipt !== undefined;
}

export type SilanWorktreeCleanupOutcome = "cleaned" | "alreadyClean";

export function describeWorktreeCleanupResult(
  result: SilanCleanupWorktreeResult,
): SilanWorktreeCleanupOutcome {
  return result.worktreeRemoved || result.branchDeleted ? "cleaned" : "alreadyClean";
}
