import { IsoDateTime } from "@t3tools/contracts";
import type { SilanWorkGitHandoff } from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";

import { buildManualMergeCommand, resolveWorkMergeHeadline } from "./workMergeHeadline.logic";

const BASE = "5c730f2000000000000000000000000000000001";
const HEAD = "9d4e0b7000000000000000000000000000000002";
const BRANCH = "silan/work/94a1b81d2592-a5e3b2";

const handoff: SilanWorkGitHandoff = {
  branch: BRANCH,
  baseCommit: BASE,
  headCommit: HEAD,
  collectionStatus: "complete",
  dirtyWorktree: false,
  uncommittedCount: 0,
  aheadCount: 1,
  diffStat: { filesChanged: 1, insertions: 1, deletions: 0 },
  changedEntries: [{ path: "hello.txt", status: "added" }],
  highRiskPaths: [],
};

const base = {
  work: { status: "approved" as const },
  gitHandoff: handoff,
  mergeReceipt: undefined,
  targetBranch: "master",
  running: false,
  mergeAllowed: false,
  behindTarget: false,
  canAccept: false,
};

describe("resolveWorkMergeHeadline", () => {
  it("says merged from the receipt, or from a fresh Git read showing main at the branch head", () => {
    expect(
      resolveWorkMergeHeadline({
        ...base,
        mergeReceipt: {
          mergedCommit: HEAD,
          targetBranch: "master",
          mergedAt: IsoDateTime.make("2026-12-17T01:00:00.000Z"),
        },
      }),
    ).toEqual({
      kind: "merged",
      targetBranch: "master",
      shortSha: "9d4e0b7",
      detectedFromGit: false,
    });
    expect(resolveWorkMergeHeadline({ ...base, targetHeadCommit: HEAD })).toEqual({
      kind: "merged",
      targetBranch: "master",
      shortSha: "9d4e0b7",
      detectedFromGit: true,
    });
  });

  it("waits on prerequisites while running, without a commit, or before acceptance", () => {
    expect(resolveWorkMergeHeadline({ ...base, running: true })).toEqual({
      kind: "prerequisites",
      reason: "running",
    });
    expect(resolveWorkMergeHeadline({ ...base, gitHandoff: undefined })).toEqual({
      kind: "prerequisites",
      reason: "noCommit",
    });
    // Accepted but never committed: still nothing to merge, never "merged".
    expect(
      resolveWorkMergeHeadline({ ...base, work: { status: "completed" }, gitHandoff: undefined }),
    ).toEqual({ kind: "prerequisites", reason: "noCommit" });
    expect(resolveWorkMergeHeadline({ ...base, canAccept: true })).toEqual({
      kind: "prerequisites",
      reason: "awaitingAcceptance",
    });
    expect(resolveWorkMergeHeadline({ ...base, behindTarget: true })).toEqual({
      kind: "prerequisites",
      reason: "behindTarget",
    });
    expect(resolveWorkMergeHeadline(base)).toEqual({ kind: "prerequisites", reason: "checks" });
  });

  it("offers one-click merge when clean, else the copyable manual command once accepted", () => {
    const command = `git switch master && git merge --ff-only ${BRANCH}`;
    expect(resolveWorkMergeHeadline({ ...base, mergeAllowed: true })).toEqual({
      kind: "pendingMerge",
      accepted: false,
      canMergeInApp: true,
      manualCommand: command,
    });
    expect(resolveWorkMergeHeadline({ ...base, work: { status: "completed" } })).toEqual({
      kind: "pendingMerge",
      accepted: true,
      canMergeInApp: false,
      manualCommand: command,
    });
  });
});

describe("buildManualMergeCommand", () => {
  it("needs a branch name", () => {
    expect(buildManualMergeCommand({ branch: null, targetBranch: "main" })).toBeNull();
    expect(buildManualMergeCommand({ branch: " feat/x ", targetBranch: "main" })).toBe(
      "git switch main && git merge --ff-only feat/x",
    );
  });
});
