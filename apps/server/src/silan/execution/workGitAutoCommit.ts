import type {
  SilanWork,
  SilanWorkGitHandoff,
  SilanWorkResult,
} from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";

import type * as SilanExecutionPort from "./port/SilanExecutionPort.ts";
import { collectCompletionArtifacts } from "./workGitHandoff.ts";
import { runHostGit } from "./workHostGateRunner.ts";

const FULL_SHA_RE = /^[a-f0-9]{40}$/u;
const COMMIT_INTENT_RE = /\bcommit(?:s|ted|ting)?\b|提交/iu;
const COMMIT_NEGATION_RE =
  /\b(?:do\s+not|don't|never|without)\s+commit\b|不要提交|别提交|不用提交|不提交|无需提交/iu;

/**
 * True when the Work title or goal explicitly requests creating a Git commit
 * (and does not explicitly forbid committing).
 */
export function workRequestsGitCommit(work: Pick<SilanWork, "title" | "goal">): boolean {
  const combined = `${work.title}\n${work.goal}`;
  return COMMIT_INTENT_RE.test(combined) && !COMMIT_NEGATION_RE.test(combined);
}

/**
 * True when a recorded Git handoff proves at least one real commit exists ahead
 * of `baseCommit` on the worktree branch.
 */
export function hasWorkBranchCommitAhead(gitHandoff: SilanWorkGitHandoff | undefined): boolean {
  return (
    gitHandoff !== undefined &&
    gitHandoff.aheadCount > 0 &&
    gitHandoff.headCommit !== gitHandoff.baseCommit &&
    FULL_SHA_RE.test(gitHandoff.headCommit)
  );
}

function sanitizeCommitMessage(work: Pick<SilanWork, "title">): string {
  const cleaned = work.title
    .replace(/[\r\n]+/gu, " ")
    .trim()
    .slice(0, 72);
  return cleaned.length > 0 ? cleaned : "Apply Silan work changes";
}

/**
 * Stages and commits dirty/untracked files inside an isolated `silan/work/*`
 * worktree when 0 commits exist ahead of `baseCommit`, then re-collects the
 * handoff artifacts with the newly recorded branch commit SHA.
 */
export const autoCommitWorktreeBranch = Effect.fn("SilanWorkGit.autoCommitWorktreeBranch")(
  function* (input: {
    readonly execution: SilanExecutionPort.SilanExecutionPort["Service"];
    readonly work: SilanWork;
    readonly directory: string;
    readonly gitHandoff: SilanWorkGitHandoff | undefined;
  }): Effect.fn.Return<
    | {
        readonly committed: true;
        readonly files: SilanWorkResult["files"];
        readonly filesTruncated: boolean;
        readonly gitHandoff?: SilanWorkGitHandoff;
      }
    | { readonly committed: false }
  > {
    const { execution, work, directory, gitHandoff } = input;
    if (work.resource.kind !== "projectWorktree") return { committed: false };
    if (!gitHandoff || gitHandoff.collectionStatus === "failed") return { committed: false };
    if (!gitHandoff.branch || !gitHandoff.branch.startsWith("silan/work/")) {
      return { committed: false };
    }
    if (gitHandoff.aheadCount > 0 || !gitHandoff.dirtyWorktree) {
      return { committed: false };
    }

    // `runHostGit` runs with `--literal-pathspecs`, so stage everything then
    // explicitly unstage `.t3-silan-inputs` (pinned input data) before committing.
    const staged = yield* runHostGit(directory, ["add", "-A", "--", "."]).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (!staged) return { committed: false };

    yield* runHostGit(directory, ["reset", "-q", "HEAD", "--", ".t3-silan-inputs"]).pipe(
      Effect.ignore,
    );
    yield* runHostGit(directory, [
      "rm",
      "--cached",
      "-r",
      "--ignore-unmatch",
      "--",
      ".t3-silan-inputs",
    ]).pipe(Effect.ignore);

    const stagedFiles = yield* runHostGit(directory, ["diff", "--cached", "--name-only"]).pipe(
      Effect.orElseSucceed(() => ""),
    );
    if (stagedFiles.trim().length === 0) return { committed: false };

    const message = sanitizeCommitMessage(work);
    const committed = yield* runHostGit(directory, [
      "-c",
      "user.name=Silan",
      "-c",
      "user.email=silan@local",
      "commit",
      "--no-verify",
      "-m",
      message,
    ]).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (!committed) return { committed: false };

    const refreshed = yield* collectCompletionArtifacts(execution, work, directory).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    if (!refreshed) return { committed: false };
    return {
      committed: true,
      files: refreshed.files,
      filesTruncated: refreshed.filesTruncated,
      ...(refreshed.gitHandoff === undefined ? {} : { gitHandoff: refreshed.gitHandoff }),
    };
  },
);
