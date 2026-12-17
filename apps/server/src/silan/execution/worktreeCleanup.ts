import {
  SilanWorkError,
  type SilanCleanupWorktreeInput,
  type SilanCleanupWorktreeResult,
  type SilanWork,
  type SilanWorkId,
} from "@t3tools/contracts/silan/work";
import type * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Effect from "effect/Effect";

import type { SilanOwner } from "../foundation/SilanStore.ts";
import type { SilanWorkPolicy } from "./SilanWorkPolicy.ts";
import type { makeWorkAttemptStore } from "./delegation/workAttemptStore.ts";
import { runHostGit } from "./workHostGateRunner.ts";

const SILAN_WORK_BRANCH_PREFIX = "silan/work/";

const fail = (reason: SilanWorkError["reason"], detail?: string) =>
  new SilanWorkError(detail === undefined ? { reason } : { reason, detail });

export interface WorktreeCleanupDeps {
  readonly lock: KeyedLock.KeyedLock<SilanWorkId>;
  readonly policy: SilanWorkPolicy["Service"];
  readonly latest: ReturnType<typeof makeWorkAttemptStore>["latest"];
  readonly resolveMountRepoRoot: (
    owner: SilanOwner,
    work: SilanWork,
  ) => Effect.Effect<string, SilanWorkError>;
}

/**
 * Post-merge worktree lifecycle cleanup (SILAN-052).
 * Only prunes temporary `silan/work/*` worktree directories and branches after verifying
 * that the branch commits are ancestors of the recorded merge target branch.
 * NEVER deletes unmerged worktrees or branches.
 */
export function makeWorktreeCleanup(deps: WorktreeCleanupDeps) {
  const { lock, policy, latest, resolveMountRepoRoot } = deps;

  const cleanupWorktreeUnlocked = Effect.fn("SilanWorktreeCleanup.cleanupUnlocked")(function* (
    owner: SilanOwner,
    input: SilanCleanupWorktreeInput,
  ): Effect.fn.Return<SilanCleanupWorktreeResult, SilanWorkError> {
    const { work } = yield* policy
      .readOwned(owner, input.workId)
      .pipe(Effect.catchTags({ SqlError: () => fail("failed") }));
    if (work.resource.kind !== "projectWorktree") {
      return { worktreeRemoved: false, branchDeleted: false, branch: null };
    }
    const branch = work.resource.branch;
    if (!branch || !branch.startsWith(SILAN_WORK_BRANCH_PREFIX)) {
      return { worktreeRemoved: false, branchDeleted: false, branch: branch ?? null };
    }

    const row = yield* latest(work.id).pipe(Effect.mapError(() => fail("failed")));
    const mergeReceipt = row?.delegation.result?.mergeReceipt;
    if (!mergeReceipt) {
      return yield* fail(
        "invalidResultState",
        "Work branch is not merged into target branch and cannot be pruned.",
      );
    }
    if (branch === mergeReceipt.targetBranch) {
      return yield* fail("invalidResultState", "Refusing to prune the target branch.");
    }

    const repoRoot = yield* resolveMountRepoRoot(owner, work);
    const targetRef = `refs/heads/${mergeReceipt.targetBranch}`;
    const branchRef = `refs/heads/${branch}`;

    // Verify the merged commit is truly present in the target branch before pruning anything.
    yield* runHostGit(repoRoot, [
      "merge-base",
      "--is-ancestor",
      mergeReceipt.mergedCommit,
      targetRef,
    ]).pipe(
      Effect.mapError(() =>
        fail(
          "invalidResultState",
          "Merged commit is not an ancestor of the target branch; refusing cleanup.",
        ),
      ),
    );

    // If the temporary branch still exists, verify ALL commits on that branch are merged too.
    const branchExistsBefore = yield* runHostGit(repoRoot, [
      "show-ref",
      "--verify",
      "--quiet",
      branchRef,
    ]).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );

    if (branchExistsBefore) {
      yield* runHostGit(repoRoot, ["merge-base", "--is-ancestor", branchRef, targetRef]).pipe(
        Effect.mapError(() =>
          fail(
            "invalidResultState",
            "Work branch has unmerged commits not present in target branch; refusing cleanup.",
          ),
        ),
      );
    }

    // Remove the temporary worktree directory (releaseWorktree refuses dirty/running worktrees).
    const released = yield* policy.releaseWorktree(owner, { workId: work.id });
    const worktreeRemoved = released.released;

    // Prune stale worktree administrative entries best-effort so branch deletion sees no lingering link.
    yield* runHostGit(repoRoot, ["worktree", "prune"]).pipe(Effect.ignore);

    let branchDeleted = false;
    if (branchExistsBefore) {
      // Re-verify ancestry right before branch deletion.
      const stillMerged = yield* runHostGit(repoRoot, [
        "merge-base",
        "--is-ancestor",
        branchRef,
        targetRef,
      ]).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (stillMerged) {
        const deletedSafe = yield* runHostGit(repoRoot, ["branch", "-d", branch]).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (deletedSafe) {
          branchDeleted = true;
        } else {
          // `git branch -d` checks ancestry against HEAD rather than `targetBranch` when the repo
          // has another branch checked out; we already verified `branchRef` is an ancestor of `targetRef`.
          const deletedVerified = yield* runHostGit(repoRoot, ["branch", "-D", branch]).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
          branchDeleted = deletedVerified;
        }
      }
    }

    return { worktreeRemoved, branchDeleted, branch };
  });

  const cleanupWorktree = Effect.fn("SilanDelegationService.cleanupWorktree")(
    (owner: SilanOwner, input: SilanCleanupWorktreeInput) =>
      lock.withLock(
        input.workId,
        cleanupWorktreeUnlocked(owner, input).pipe(Effect.uninterruptible),
      ),
  );

  const cleanupMergedWorktreeBestEffort = Effect.fn(
    "SilanDelegationService.cleanupMergedWorktreeBestEffort",
  )(function* (owner: SilanOwner, workId: SilanWorkId) {
    yield* cleanupWorktree(owner, { workId }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Post-merge worktree cleanup skipped", {
          workId,
          reason: error.reason,
          detail: error.detail,
        }),
      ),
    );
  });

  return { cleanupWorktree, cleanupMergedWorktreeBestEffort };
}
