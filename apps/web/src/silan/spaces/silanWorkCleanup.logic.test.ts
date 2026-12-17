import { describe, expect, it } from "vite-plus/test";

import { canOfferWorktreeCleanup, describeWorktreeCleanupResult } from "./silanWorkCleanup.logic";

const worktree = (branch: string | null) => ({
  kind: "projectWorktree" as const,
  projectId: "p" as never,
  directory: "/w",
  branch,
  baseCommit: "abc",
});
const merged = {
  result: {
    mergeReceipt: { mergedCommit: "f".repeat(40), targetBranch: "main", mergedAt: "2026-12-17" },
  },
};

describe("canOfferWorktreeCleanup", () => {
  it.each([
    ["merged silan branch", worktree("silan/work/abc"), merged, true],
    ["unmerged silan branch", worktree("silan/work/abc"), { result: {} }, false],
    ["no delegation", worktree("silan/work/abc"), undefined, false],
    ["user branch never pruned", worktree("feature/x"), merged, false],
    ["detached worktree", worktree(null), merged, false],
    ["non-git folder", { kind: "mountedFolder", projectId: "p", directory: "/d" }, merged, false],
  ] as const)("%s", (_label, resource, delegation, expected) => {
    expect(canOfferWorktreeCleanup({ resource, delegation } as never)).toBe(expected);
  });
});

describe("describeWorktreeCleanupResult", () => {
  it.each([
    [{ worktreeRemoved: true, branchDeleted: true, branch: "silan/work/a" }, "cleaned"],
    [{ worktreeRemoved: false, branchDeleted: true, branch: "silan/work/a" }, "cleaned"],
    [{ worktreeRemoved: false, branchDeleted: false, branch: null }, "alreadyClean"],
  ] as const)("%j -> %s", (result, expected) => {
    expect(describeWorktreeCleanupResult(result)).toBe(expected);
  });
});
