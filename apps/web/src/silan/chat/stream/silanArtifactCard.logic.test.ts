import {
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanExperienceId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
} from "@t3tools/contracts/silan/domain";
import { SilanWorkId, type SilanWork } from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";

import { projectSilanArtifacts } from "./silanArtifactCard.logic";

const BASE_SHA = "0e664098ee11223344556677889900aabbccdde0";
const HEAD_SHA = "8f13c2a99911223344556677889900aabbccdde1";

type SilanWorkResult = NonNullable<NonNullable<SilanWork["delegation"]>["result"]>;

function makeWork(
  hexId: string,
  status: SilanWork["status"],
  result: Partial<SilanWorkResult> | null,
): SilanWork {
  return {
    id: SilanWorkId.make(hexId.padEnd(32, "0")),
    conversationId: SilanConversationId.make("conv-1"),
    environmentId: EnvironmentId.make("env-1"),
    principalId: SilanPrincipalId.make("owner-1"),
    ownerScope: SilanScopeId.make("scope-1"),
    title: `Task ${hexId}`,
    goal: "Goal",
    categories: ["read", "write"],
    budget: 2,
    inputs: [],
    executor: { kind: "t3Provider" },
    resource: {
      kind: "projectWorktree",
      projectId: ProjectId.make("proj-1"),
      directory: "/tmp/w",
      branch: "silan/w",
      baseCommit: BASE_SHA,
    },
    baseRef: "main",
    expiresAt: IsoDateTime.make("2099-01-01T00:00:00.000Z"),
    status,
    revision: SilanRevision.make(1),
    ...(result === null
      ? {}
      : {
          delegation: {
            attempt: 1,
            threadId: ThreadId.make(`thread-${hexId}`),
            sourceRunId: SilanRunId.make(`run-${hexId}`),
            instanceId: ProviderInstanceId.make("codex-default"),
            model: TrimmedNonEmptyString.make("gpt-5.4"),
            status: "executed",
            requestedAt: IsoDateTime.make("2026-12-07T11:10:00.000Z"),
            events: [],
            result: {
              status: "verified",
              files: [],
              filesTruncated: false,
              finalMessage: "",
              checkpoint: null,
              experience: {
                experienceId: SilanExperienceId.make("e".repeat(32)),
                experienceRevision: SilanRevision.make(1),
              },
              ...result,
            },
          },
        }),
  };
}

describe("projectSilanArtifacts", () => {
  it("keeps only delivered, unrejected Work and derives merge state and the file strip", () => {
    const handoff = {
      branch: TrimmedNonEmptyString.make("silan/a"),
      baseCommit: TrimmedNonEmptyString.make(BASE_SHA),
      headCommit: TrimmedNonEmptyString.make(HEAD_SHA),
      collectionStatus: "complete" as const,
      dirtyWorktree: false,
      uncommittedCount: 0,
      aheadCount: 1,
      diffStat: { filesChanged: 4, insertions: 42, deletions: 8 },
      changedEntries: [
        { path: "src/a.ts", status: "modified" as const },
        { path: "src/b.ts", status: "added" as const },
        { path: "docs/c.md", status: "modified" as const },
        { path: "docs/d.md", status: "deleted" as const },
      ],
      highRiskPaths: [],
    };
    const ready = makeWork("a", "approved", {
      files: [{ path: "src/a.ts", sizeBytes: 120, sha256: "f".repeat(64) }],
      gitHandoff: handoff,
      mergeProposed: {
        headCommit: HEAD_SHA,
        targetBranch: "main",
        targetHeadCommit: BASE_SHA,
        highRiskPaths: [],
      },
    });
    const merged = makeWork("b", "approved", {
      files: [{ path: "notes/plan.md", sizeBytes: 900, sha256: "e".repeat(64) }],
      mergeReceipt: {
        mergedCommit: HEAD_SHA,
        targetBranch: TrimmedNonEmptyString.make("main"),
        mergedAt: IsoDateTime.make("2026-12-07T11:20:00.000Z"),
      },
    });
    const revoked = makeWork("c", "revoked", {
      files: [{ path: "x.ts", sizeBytes: 1, sha256: "d".repeat(64) }],
    });
    const rejected = makeWork("d", "approved", {
      status: "userRejected",
      files: [{ path: "y.ts", sizeBytes: 1, sha256: "c".repeat(64) }],
    });
    const empty = makeWork("e", "approved", {});
    const undelegated = makeWork("f", "proposed", null);

    const artifacts = projectSilanArtifacts([ready, merged, revoked, rejected, empty, undelegated]);

    expect(artifacts.map((artifact) => artifact.work.id)).toEqual([ready.id, merged.id]);
    expect(artifacts[0]).toMatchObject({
      fileCount: 4,
      insertions: 42,
      deletions: 8,
      mergeState: "ready",
    });
    expect(artifacts[0]!.files).toEqual([
      { path: "src/a.ts", change: "modified", sizeBytes: 120 },
      { path: "src/b.ts", change: "added", sizeBytes: null },
      { path: "docs/c.md", change: "modified", sizeBytes: null },
    ]);
    expect(artifacts[1]).toMatchObject({
      fileCount: 1,
      insertions: null,
      deletions: null,
      mergeState: "merged",
      files: [],
    });
  });
});
