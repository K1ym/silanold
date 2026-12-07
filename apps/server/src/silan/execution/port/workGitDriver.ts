import * as NodeBuffer from "node:buffer";
import { GitCommandError } from "@t3tools/contracts";
import {
  collectHighRiskWorkPaths,
  type SilanReadWorkDiffResult,
  type SilanWorkGitChangedEntry,
  type SilanWorkGitHandoff,
} from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";

import type * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import { splitNullSeparatedGitStdoutPaths } from "../../../vcs/GitVcsDriverCore.ts";

const FULL_SHA_RE = /^[a-f0-9]{40}$/u;
const MAX_HANDOFF_ENTRIES = 512;
const MAX_DIFF_CAPTURE_BYTES = 8 * 1024 * 1024;
const MAX_BRANCH_SUFFIX_ATTEMPTS = 6;

const gitFailure = (operation: string, cwd: string, command: string, detail: string) =>
  new GitCommandError({ operation, command, cwd, detail });

const normalizePosix = (value: string): string =>
  value.replaceAll("\\", "/").replace(/^(?:\.\/|\/)+/u, "");

const isIgnoredPath = (filePath: string, ignoredPrefixes: ReadonlyArray<string>): boolean => {
  const normalized = normalizePosix(filePath);
  return ignoredPrefixes.some((rawPrefix) => {
    const prefix = normalizePosix(rawPrefix).replace(/\/+$/u, "");
    return normalized === prefix || normalized.startsWith(`${prefix}/`);
  });
};

function parseDirtyEntries(stdout: string, ignoredPrefixes: ReadonlyArray<string>) {
  const tokens = stdout.split("\0");
  const entries: Array<SilanWorkGitChangedEntry> = [];
  for (let index = 0; index < tokens.length;) {
    const token = tokens[index] ?? "";
    if (token.length < 4) {
      index += 1;
      continue;
    }
    const flags = token.slice(0, 2);
    const path = token.slice(3);
    const move = /[RC]/u.test(flags);
    const oldPath = move ? tokens[index + 1] : undefined;
    index += move ? 2 : 1;
    if (
      isIgnoredPath(path, ignoredPrefixes) &&
      (oldPath === undefined || isIgnoredPath(oldPath, ignoredPrefixes))
    )
      continue;
    entries.push({
      path: normalizePosix(path),
      ...(oldPath === undefined ? {} : { oldPath: normalizePosix(oldPath) }),
      status:
        oldPath !== undefined
          ? "renamed"
          : flags.includes("D")
            ? "deleted"
            : flags === "??" || flags.includes("A")
              ? "added"
              : "modified",
    });
  }
  return entries;
}

const countPorcelainEntries = (stdout: string, ignoredPrefixes: ReadonlyArray<string>) =>
  parseDirtyEntries(stdout, ignoredPrefixes).length;

function parsePorcelainUnmergedPaths(stdout: string): ReadonlyArray<string> {
  const tokens = stdout.split("\0");
  const out = new Set<string>();
  for (let i = 0; i < tokens.length;) {
    const token = tokens[i] ?? "";
    if (token.length < 4) {
      i += 1;
      continue;
    }
    const xy = token.slice(0, 2);
    const entryPath = token.slice(3);
    const hasSecondPath = xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C";
    i += hasSecondPath ? 2 : 1;
    if (xy.includes("U") || xy === "AA" || xy === "DD") {
      out.add(normalizePosix(entryPath));
    }
  }
  return [...out].toSorted((a, b) => a.localeCompare(b));
}

function parseNameStatusZ(
  stdout: string,
  ignoredPrefixes: ReadonlyArray<string>,
): Array<SilanWorkGitChangedEntry> {
  const tokens = stdout.split("\0");
  const entries: Array<SilanWorkGitChangedEntry> = [];
  for (let i = 0; i < tokens.length;) {
    const statusRaw = tokens[i] ?? "";
    if (statusRaw.length === 0) {
      i += 1;
      continue;
    }
    const code = statusRaw[0];
    if (code === "R" || code === "C") {
      const oldPath = tokens[i + 1] ?? "";
      const newPath = tokens[i + 2] ?? "";
      i += 3;
      if (
        newPath.length === 0 ||
        (isIgnoredPath(newPath, ignoredPrefixes) &&
          (oldPath.length === 0 || isIgnoredPath(oldPath, ignoredPrefixes)))
      )
        continue;
      if (oldPath.length > 0) {
        entries.push({
          path: normalizePosix(newPath),
          oldPath: normalizePosix(oldPath),
          status: "renamed",
        });
      } else {
        entries.push({ path: normalizePosix(newPath), status: "added" });
      }
      continue;
    }
    const filePath = tokens[i + 1] ?? "";
    i += 2;
    if (filePath.length === 0 || isIgnoredPath(filePath, ignoredPrefixes)) continue;
    const status: SilanWorkGitChangedEntry["status"] =
      code === "A" ? "added" : code === "D" ? "deleted" : "modified";
    entries.push({ path: normalizePosix(filePath), status });
  }
  return entries;
}

function parseNumstatZ(
  stdout: string,
  ignoredPrefixes: ReadonlyArray<string>,
): { filesChanged: number; insertions: number; deletions: number } {
  const tokens = stdout.split("\0");
  let filesChanged = 0;
  let insertions = 0;
  let deletions = 0;
  for (let i = 0; i < tokens.length;) {
    const token = tokens[i] ?? "";
    if (token.length === 0) {
      i += 1;
      continue;
    }
    const tab1 = token.indexOf("\t");
    const tab2 = tab1 < 0 ? -1 : token.indexOf("\t", tab1 + 1);
    if (tab1 < 0 || tab2 < 0) {
      i += 1;
      continue;
    }
    const insRaw = token.slice(0, tab1);
    const delRaw = token.slice(tab1 + 1, tab2);
    const rest = token.slice(tab2 + 1);
    let targetPath: string;
    if (rest.length === 0) {
      targetPath = tokens[i + 2] ?? "";
      i += 3;
    } else {
      targetPath = rest;
      i += 1;
    }
    if (targetPath.length === 0 || isIgnoredPath(targetPath, ignoredPrefixes)) continue;
    filesChanged += 1;
    if (insRaw !== "-") insertions += Number.parseInt(insRaw, 10) || 0;
    if (delRaw !== "-") deletions += Number.parseInt(delRaw, 10) || 0;
  }
  return { filesChanged, insertions, deletions };
}

function sliceUtf8Page(full: NodeBuffer.Buffer, byteOffset: number, maxBytes: number) {
  const start = Math.min(Math.max(0, byteOffset), full.length);
  if (start >= full.length) {
    return { diff: "", start, byteLength: 0, nextCursor: null as string | null, hasMore: false };
  }
  let end = Math.min(full.length, start + maxBytes);
  if (end < full.length) {
    while (end > start && ((full[end] ?? 0) & 0xc0) === 0x80) {
      end -= 1;
    }
    if (end === start) {
      end = start + 1;
      while (end < full.length && ((full[end] ?? 0) & 0xc0) === 0x80) {
        end += 1;
      }
    }
  }
  const slice = full.subarray(start, end);
  const hasMore = end < full.length;
  return {
    diff: slice.toString("utf8"),
    start,
    byteLength: slice.length,
    nextCursor: hasMore ? String(end) : null,
    hasMore,
  };
}

export const createNamedWorktree = Effect.fn("SilanWorkGitDriver.createNamedWorktree")(function* (
  driver: GitVcsDriver.GitVcsDriver["Service"],
  input: {
    readonly cwd: string;
    readonly directory: string;
    readonly branch: string;
    readonly baseRef?: string | undefined;
  },
) {
  const ref = input.baseRef?.trim() || "HEAD";
  const resolved = yield* driver.execute({
    operation: "silan.worktree.resolveBase",
    cwd: input.cwd,
    args: ["rev-parse", "--verify", `${ref}^{commit}`],
  });
  const baseCommit = resolved.stdout.trim();
  if (!FULL_SHA_RE.test(baseCommit)) {
    return yield* gitFailure(
      "silan.worktree.resolveBase",
      input.cwd,
      `git rev-parse --verify ${ref}^{commit}`,
      `Resolved base ref '${ref}' did not produce a 40-character commit SHA.`,
    );
  }

  for (let attempt = 1; attempt <= MAX_BRANCH_SUFFIX_ATTEMPTS; attempt += 1) {
    const candidate = attempt === 1 ? input.branch : `${input.branch}-${attempt}`;
    const exists = yield* driver.execute({
      operation: "silan.worktree.branchExists",
      cwd: input.cwd,
      args: ["show-ref", "--verify", "--quiet", `refs/heads/${candidate}`],
      allowNonZeroExit: true,
    });
    if (exists.exitCode === 0) continue;

    const added = yield* driver.execute({
      operation: "silan.worktree.add",
      cwd: input.cwd,
      args: ["worktree", "add", "-b", candidate, input.directory, baseCommit],
      allowNonZeroExit: true,
    });
    if (added.exitCode === 0) {
      return { branch: candidate, baseCommit };
    }
    if (/already exists/iu.test(added.stderr)) continue;
    return yield* gitFailure(
      "silan.worktree.add",
      input.cwd,
      `git worktree add -b ${candidate} ${input.directory} ${baseCommit}`,
      added.stderr.trim() || `git worktree add exited with code ${added.exitCode}`,
    );
  }

  return yield* gitFailure(
    "silan.worktree.add",
    input.cwd,
    `git worktree add -b ${input.branch}`,
    `Could not allocate a non-colliding named branch for '${input.branch}'.`,
  );
});

export const listChangedPathsStrict = Effect.fn("SilanWorkGitDriver.listChangedPathsStrict")(
  function* (driver: GitVcsDriver.GitVcsDriver["Service"], cwd: string, baseCommit: string) {
    const [tracked, untracked] = yield* Effect.all([
      driver.execute({
        operation: "silan.work.diff",
        cwd,
        args: ["diff", "--name-only", "-z", baseCommit],
      }),
      driver.execute({
        operation: "silan.work.untracked",
        cwd,
        args: ["ls-files", "--others", "--exclude-standard", "-z"],
      }),
    ]);
    return [tracked, untracked].flatMap(splitNullSeparatedGitStdoutPaths);
  },
);

export const collectWorkGitHandoff = Effect.fn("SilanWorkGitDriver.collectWorkGitHandoff")(
  function* (
    driver: GitVcsDriver.GitVcsDriver["Service"],
    input: {
      readonly cwd: string;
      readonly baseCommit: string;
      readonly ignoredPrefixes?: ReadonlyArray<string>;
    },
  ): Effect.fn.Return<SilanWorkGitHandoff> {
    const ignoredPrefixes = input.ignoredPrefixes ?? [".t3-silan-inputs"];
    const failedHandoff = (branch: string | null = null): SilanWorkGitHandoff => ({
      branch,
      baseCommit: input.baseCommit,
      headCommit: input.baseCommit,
      collectionStatus: "failed",
      dirtyWorktree: false,
      uncommittedCount: 0,
      aheadCount: 0,
      diffStat: { filesChanged: 0, insertions: 0, deletions: 0 },
      changedEntries: [],
      highRiskPaths: [],
    });

    return yield* Effect.gen(function* () {
      const headRes = yield* driver.execute({
        operation: "silan.handoff.head",
        cwd: input.cwd,
        args: ["rev-parse", "--verify", "HEAD"],
        allowNonZeroExit: true,
      });
      const headCommit = headRes.stdout.trim();
      if (headRes.exitCode !== 0 || !FULL_SHA_RE.test(headCommit)) {
        return failedHandoff();
      }

      const branchRes = yield* driver.execute({
        operation: "silan.handoff.branch",
        cwd: input.cwd,
        args: ["symbolic-ref", "--quiet", "--short", "HEAD"],
        allowNonZeroExit: true,
      });
      const branch = branchRes.exitCode === 0 ? branchRes.stdout.trim() || null : null;

      const [statusRes, aheadRes, nameStatusRes, untrackedRes, numstatRes] = yield* Effect.all([
        driver.execute({
          operation: "silan.handoff.status",
          cwd: input.cwd,
          args: ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
          allowNonZeroExit: true,
        }),
        driver.execute({
          operation: "silan.handoff.ahead",
          cwd: input.cwd,
          args: ["rev-list", "--count", `${input.baseCommit}..${headCommit}`],
          allowNonZeroExit: true,
        }),
        driver.execute({
          operation: "silan.handoff.nameStatus",
          cwd: input.cwd,
          args: ["diff", "--name-status", "-z", "-M", input.baseCommit],
          allowNonZeroExit: true,
        }),
        driver.execute({
          operation: "silan.handoff.untracked",
          cwd: input.cwd,
          args: ["ls-files", "--others", "--exclude-standard", "-z"],
          allowNonZeroExit: true,
        }),
        driver.execute({
          operation: "silan.handoff.numstat",
          cwd: input.cwd,
          args: ["diff", "--numstat", "-z", input.baseCommit],
          allowNonZeroExit: true,
        }),
      ]);

      if (
        statusRes.exitCode !== 0 ||
        aheadRes.exitCode !== 0 ||
        nameStatusRes.exitCode !== 0 ||
        untrackedRes.exitCode !== 0 ||
        numstatRes.exitCode !== 0
      ) {
        return failedHandoff(branch);
      }

      const aheadCount = Number.parseInt(aheadRes.stdout.trim(), 10);
      if (!Number.isSafeInteger(aheadCount) || aheadCount < 0) {
        return failedHandoff(branch);
      }

      const dirtyEntries = parseDirtyEntries(statusRes.stdout, ignoredPrefixes);
      const uncommittedCount = dirtyEntries.length;
      const changedEntries = parseNameStatusZ(nameStatusRes.stdout, ignoredPrefixes);
      const seenPaths = new Set(changedEntries.map((entry) => entry.path));
      let untrackedAdded = 0;
      for (const rawPath of splitNullSeparatedGitStdoutPaths(untrackedRes)) {
        const normalized = normalizePosix(rawPath);
        if (normalized.length === 0 || isIgnoredPath(normalized, ignoredPrefixes)) continue;
        if (!seenPaths.has(normalized)) {
          seenPaths.add(normalized);
          changedEntries.push({ path: normalized, status: "added" });
          untrackedAdded += 1;
        }
      }

      for (const entry of dirtyEntries) {
        if (!seenPaths.has(entry.path)) {
          seenPaths.add(entry.path);
          changedEntries.push(entry);
        }
      }
      const stat = parseNumstatZ(numstatRes.stdout, ignoredPrefixes);
      const diffStat = {
        filesChanged: stat.filesChanged + untrackedAdded,
        insertions: stat.insertions,
        deletions: stat.deletions,
      };
      const sortedEntries = changedEntries.toSorted((a, b) => a.path.localeCompare(b.path));
      const truncated =
        statusRes.stdoutTruncated ||
        nameStatusRes.stdoutTruncated ||
        untrackedRes.stdoutTruncated ||
        numstatRes.stdoutTruncated ||
        sortedEntries.length > MAX_HANDOFF_ENTRIES;

      return {
        branch,
        baseCommit: input.baseCommit,
        headCommit,
        collectionStatus: truncated ? ("truncated" as const) : ("complete" as const),
        dirtyWorktree: uncommittedCount > 0,
        uncommittedCount,
        aheadCount,
        diffStat,
        changedEntries: sortedEntries.slice(0, MAX_HANDOFF_ENTRIES),
        highRiskPaths: collectHighRiskWorkPaths(sortedEntries),
      };
    }).pipe(Effect.orElseSucceed(() => failedHandoff()));
  },
);

export const readWorkDiffPage = Effect.fn("SilanWorkGitDriver.readWorkDiffPage")(function* (
  driver: GitVcsDriver.GitVcsDriver["Service"],
  input: {
    readonly cwd: string;
    readonly baseCommit: string;
    readonly headCommit: string;
    readonly pathPrefix?: string | undefined;
    readonly byteOffset: number;
    readonly maxBytes: number;
    readonly redact?: (diff: string) => string;
    readonly ignoredPrefixes?: ReadonlyArray<string>;
  },
): Effect.fn.Return<SilanReadWorkDiffResult, GitCommandError> {
  yield* driver.execute({
    operation: "silan.diff.verifyBase",
    cwd: input.cwd,
    args: ["cat-file", "-e", `${input.baseCommit}^{commit}`],
  });
  yield* driver.execute({
    operation: "silan.diff.verifyHead",
    cwd: input.cwd,
    args: ["cat-file", "-e", `${input.headCommit}^{commit}`],
  });

  const pathspecs: string[] = [];
  if (input.pathPrefix !== undefined && input.pathPrefix.length > 0) {
    pathspecs.push(`:(literal)${input.pathPrefix}`);
  }
  for (const prefix of input.ignoredPrefixes ?? [".t3-silan-inputs"]) {
    pathspecs.push(`:(exclude)${normalizePosix(prefix).replace(/\/+$/u, "")}`);
  }

  const diffRes = yield* driver.execute({
    operation: "silan.diff.read",
    cwd: input.cwd,
    args: [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--unified=3",
      input.baseCommit,
      input.headCommit,
      "--",
      ...pathspecs,
    ],
    maxOutputBytes: MAX_DIFF_CAPTURE_BYTES,
  });

  const full = NodeBuffer.Buffer.from(input.redact?.(diffRes.stdout) ?? diffRes.stdout, "utf8");
  const page = sliceUtf8Page(full, input.byteOffset, input.maxBytes);
  return {
    baseCommit: input.baseCommit,
    headCommit: input.headCommit,
    diff: page.diff,
    byteOffset: page.start,
    byteLength: page.byteLength,
    totalBytes: full.length,
    nextCursor: page.nextCursor,
    truncated: page.hasMore || diffRes.stdoutTruncated,
  };
});

export const inspectRepoTargetState = Effect.fn("SilanWorkGitDriver.inspectRepoTargetState")(
  function* (
    driver: GitVcsDriver.GitVcsDriver["Service"],
    input: { readonly repoRoot: string; readonly targetBranch?: string | undefined },
  ) {
    const currentBranchRes = yield* driver.execute({
      operation: "silan.repo.currentBranch",
      cwd: input.repoRoot,
      args: ["symbolic-ref", "--quiet", "--short", "HEAD"],
      allowNonZeroExit: true,
    });
    const currentBranch =
      currentBranchRes.exitCode === 0 ? currentBranchRes.stdout.trim() || null : null;

    let resolvedBranch = input.targetBranch?.trim() || null;
    if (resolvedBranch === null) {
      const originHead = yield* driver.execute({
        operation: "silan.repo.originHead",
        cwd: input.repoRoot,
        args: ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
        allowNonZeroExit: true,
      });
      if (originHead.exitCode === 0) {
        const ref = originHead.stdout.trim();
        const stripped = ref.startsWith("origin/") ? ref.slice("origin/".length) : ref;
        if (stripped.length > 0) resolvedBranch = stripped;
      }
    }
    if (resolvedBranch === null) {
      for (const candidate of ["main", "master"] as const) {
        const verified = yield* driver.execute({
          operation: "silan.repo.branchCandidate",
          cwd: input.repoRoot,
          args: ["show-ref", "--verify", "--quiet", `refs/heads/${candidate}`],
          allowNonZeroExit: true,
        });
        if (verified.exitCode === 0) {
          resolvedBranch = candidate;
          break;
        }
      }
    }
    if (resolvedBranch === null) resolvedBranch = currentBranch;
    if (resolvedBranch === null) {
      return yield* gitFailure(
        "silan.repo.targetBranch",
        input.repoRoot,
        "git symbolic-ref HEAD",
        "Could not resolve a target branch in the mounted repository.",
      );
    }

    const headRes = yield* driver.execute({
      operation: "silan.repo.targetHead",
      cwd: input.repoRoot,
      args: ["rev-parse", "--verify", `refs/heads/${resolvedBranch}^{commit}`],
    });
    const targetCommit = headRes.stdout.trim();
    if (!FULL_SHA_RE.test(targetCommit)) {
      return yield* gitFailure(
        "silan.repo.targetHead",
        input.repoRoot,
        `git rev-parse --verify refs/heads/${resolvedBranch}^{commit}`,
        `Target branch '${resolvedBranch}' did not resolve to a 40-character SHA.`,
      );
    }

    const statusRes = yield* driver.execute({
      operation: "silan.repo.status",
      cwd: input.repoRoot,
      args: ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    });
    const uncommittedCount = countPorcelainEntries(statusRes.stdout, []);
    return {
      targetBranch: resolvedBranch,
      targetCommit,
      currentBranch,
      dirtyWorktree: uncommittedCount > 0,
      uncommittedCount,
    };
  },
);

export const rebaseWorktreeOnCommit = Effect.fn("SilanWorkGitDriver.rebaseWorktreeOnCommit")(
  function* (
    driver: GitVcsDriver.GitVcsDriver["Service"],
    input: { readonly cwd: string; readonly targetCommit: string },
  ) {
    const rebaseRes = yield* driver.execute({
      operation: "silan.rebase.run",
      cwd: input.cwd,
      args: ["rebase", input.targetCommit],
      allowNonZeroExit: true,
    });
    if (rebaseRes.exitCode === 0) {
      const headRes = yield* driver.execute({
        operation: "silan.rebase.head",
        cwd: input.cwd,
        args: ["rev-parse", "--verify", "HEAD"],
      });
      const headCommit = headRes.stdout.trim();
      if (!FULL_SHA_RE.test(headCommit)) {
        return yield* gitFailure(
          "silan.rebase.head",
          input.cwd,
          "git rev-parse --verify HEAD",
          "Rebase succeeded but HEAD did not resolve to a 40-character SHA.",
        );
      }
      return { status: "rebased" as const, headCommit };
    }

    const conflictDiff = yield* driver.execute({
      operation: "silan.rebase.conflicts",
      cwd: input.cwd,
      args: ["diff", "--name-only", "--diff-filter=U", "-z"],
      allowNonZeroExit: true,
    });
    let conflictFiles = splitNullSeparatedGitStdoutPaths(conflictDiff)
      .map(normalizePosix)
      .toSorted((a, b) => a.localeCompare(b));
    if (conflictFiles.length === 0) {
      const statusDuringConflict = yield* driver.execute({
        operation: "silan.rebase.conflictStatus",
        cwd: input.cwd,
        args: ["status", "--porcelain=v1", "-z"],
        allowNonZeroExit: true,
      });
      conflictFiles = [...parsePorcelainUnmergedPaths(statusDuringConflict.stdout)];
    }

    const abortRes = yield* driver.execute({
      operation: "silan.rebase.abort",
      cwd: input.cwd,
      args: ["rebase", "--abort"],
      allowNonZeroExit: true,
    });
    const postAbortStatus = yield* driver.execute({
      operation: "silan.rebase.postAbortStatus",
      cwd: input.cwd,
      args: ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
      allowNonZeroExit: true,
    });
    const abortedCleanly =
      abortRes.exitCode === 0 &&
      countPorcelainEntries(postAbortStatus.stdout, [".t3-silan-inputs"]) === 0;
    if (conflictFiles.length === 0) {
      return yield* gitFailure(
        "silan.rebase.run",
        input.cwd,
        `git rebase ${input.targetCommit}`,
        rebaseRes.stderr.trim() || `git rebase exited with code ${rebaseRes.exitCode}`,
      );
    }
    return { status: "conflict" as const, conflictFiles, abortedCleanly };
  },
);

type FastForwardInput = {
  readonly repoRoot: string;
  readonly targetBranch: string;
  readonly expectedBaseCommit: string;
  readonly commitSha: string;
};

const syncCheckedOutMerge = Effect.fn("SilanWorkGitDriver.syncCheckedOutMerge")(function* (
  driver: GitVcsDriver.GitVcsDriver["Service"],
  input: FastForwardInput,
) {
  const cwd = input.repoRoot;
  const current = yield* driver.execute({
    operation: "silan.merge.currentBranch",
    cwd,
    args: ["symbolic-ref", "--quiet", "HEAD"],
    allowNonZeroExit: true,
  });
  if (current.stdout.trim() !== `refs/heads/${input.targetBranch}`) return;
  const index = (yield* driver.execute({
    operation: "silan.merge.indexTree",
    cwd,
    args: ["write-tree"],
  })).stdout.trim();
  const candidateTree = (yield* driver.execute({
    operation: "silan.merge.candidateTree",
    cwd,
    args: ["rev-parse", `${input.commitSha}^{tree}`],
  })).stdout.trim();
  if (index === candidateTree) return;
  const baseTree = (yield* driver.execute({
    operation: "silan.merge.baseTree",
    cwd,
    args: ["rev-parse", `${input.expectedBaseCommit}^{tree}`],
  })).stdout.trim();
  if (index !== baseTree) {
    return yield* gitFailure(
      "silan.merge.indexTree",
      cwd,
      "git write-tree",
      "The target index changed after the merge intent was recorded.",
    );
  }
  yield* driver.execute({
    operation: "silan.merge.syncCheckout",
    cwd,
    args: ["read-tree", "-u", "-m", input.expectedBaseCommit, input.commitSha],
  });
});

export const reconcileFastForwardLocal = Effect.fn("SilanWorkGitDriver.reconcileFastForwardLocal")(
  function* (driver: GitVcsDriver.GitVcsDriver["Service"], input: FastForwardInput) {
    const cwd = input.repoRoot;
    const target = (yield* driver.execute({
      operation: "silan.merge.readTarget",
      cwd,
      args: ["rev-parse", "--verify", `refs/heads/${input.targetBranch}^{commit}`],
    })).stdout.trim();
    if (target === input.expectedBaseCommit) return "pending" as const;
    if (target === input.commitSha) {
      yield* syncCheckedOutMerge(driver, input);
      return "applied" as const;
    }
    const ancestry = yield* driver.execute({
      operation: "silan.merge.reconcileAncestry",
      cwd,
      args: ["merge-base", "--is-ancestor", input.commitSha, target],
      allowNonZeroExit: true,
    });
    if (ancestry.exitCode === 0) return "applied" as const;
    if (ancestry.exitCode === 1) return "stale" as const;
    return yield* gitFailure(
      "silan.merge.reconcileAncestry",
      cwd,
      "git merge-base",
      "The target's ancestry could not be checked.",
    );
  },
);

export const mergeFastForwardLocal = Effect.fn("SilanWorkGitDriver.mergeFastForwardLocal")(
  function* (driver: GitVcsDriver.GitVcsDriver["Service"], input: FastForwardInput) {
    const cwd = input.repoRoot;
    yield* driver.execute({
      operation: "silan.merge.isAncestor",
      cwd,
      args: [
        "--no-replace-objects",
        "merge-base",
        "--is-ancestor",
        input.expectedBaseCommit,
        input.commitSha,
      ],
    });
    const worktrees = yield* driver.execute({
      operation: "silan.merge.worktreeList",
      cwd,
      args: ["worktree", "list", "--porcelain", "-z"],
    });
    if (
      worktrees.stdoutTruncated ||
      worktrees.stdout
        .split("\0\0")
        .some(
          (entry) =>
            entry.split("\0").includes(`branch refs/heads/${input.targetBranch}`) &&
            !entry.startsWith(`worktree ${cwd}\0`),
        )
    ) {
      return yield* gitFailure(
        "silan.merge.worktreeList",
        cwd,
        "git worktree list",
        "The target branch is checked out at a different worktree or could not be inspected.",
      );
    }
    yield* driver.execute({
      operation: "silan.merge.updateRef",
      cwd,
      args: [
        "update-ref",
        `refs/heads/${input.targetBranch}`,
        input.commitSha,
        input.expectedBaseCommit,
      ],
    });
    const reconciled = yield* reconcileFastForwardLocal(driver, input);
    if (reconciled !== "applied") {
      return yield* gitFailure(
        "silan.merge.verifyMerged",
        cwd,
        "git rev-parse",
        "The candidate is missing from the target branch after the update.",
      );
    }
    return { mergedCommit: input.commitSha };
  },
);
