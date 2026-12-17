import {
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanExperienceId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { SilanWorkId, type SilanWork, type SilanWorkProgress } from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";

import {
  isAcceptedButUnmerged,
  resolveSpaceWorkRowStatus,
  zeroProgressDeadline,
} from "./silanSpaceLiveWorks.logic";
import {
  buildSpaceGitTopology,
  computeSpaceCommandMetrics,
  extractWorkSpecSnapshots,
  shortSha256Fingerprint,
  type SpaceTopologyMountInput,
} from "./silanSpaceTopology.logic";

const ENV_ID = EnvironmentId.make("env-local");
const OWNER_SCOPE = SilanScopeId.make("01".repeat(16));
const PRINCIPAL_ID = SilanPrincipalId.make("02".repeat(16));
const SPACE_ID = SilanSpaceId.make("space-core");
const CONV_ID = SilanConversationId.make("conv-core");
const NOW_MS = Date.parse("2026-12-07T15:00:00.000Z");

const SHA_OLD = "c9c291b000000000000000000000000000000001";
const SHA_BASE = "c23f95d000000000000000000000000000000002";
const SHA_W1 = "9d4e0b7000000000000000000000000000000003";
const SHA_W3 = "a41b8e2000000000000000000000000000000004";
const SPEC_DIGEST = "9f4c1234567890abcdef1234567890abcdef1234567890abcdef12345678e21a";

function makeWork(idHex: string, overrides: Partial<SilanWork> = {}): SilanWork {
  return {
    id: SilanWorkId.make(idHex),
    conversationId: CONV_ID,
    environmentId: ENV_ID,
    principalId: PRINCIPAL_ID,
    ownerScope: OWNER_SCOPE,
    spaceId: SPACE_ID,
    title: `Task ${idHex.slice(0, 4)}`,
    goal: "Deliver workspace slice",
    categories: ["write"],
    budget: 3,
    inputs: [],
    executor: { kind: "t3Provider" },
    resource: { kind: "sandboxDirectory", directory: "/tmp/wt" },
    expiresAt: IsoDateTime.make("2026-12-08T15:00:00.000Z"),
    status: "approved",
    revision: SilanRevision.make(1),
    ...overrides,
  };
}

describe("silanSpaceTopology.logic", () => {
  it("extracts cross-mount SHA-256 spec snapshots from work-mount-spec inputs and mountSpecProvenance", () => {
    expect(shortSha256Fingerprint(SPEC_DIGEST)).toBe("9f4c…e21a");

    const work = makeWork("10".repeat(16), {
      inputs: [
        {
          source: {
            kind: "material",
            materialId: `work-mount-spec:${"ab".repeat(16)}`,
            revision: SilanRevision.make(1),
          },
          name: "specs-repo",
          digest: SPEC_DIGEST,
          file: "inputs/01-specs-repo.md",
        },
      ],
    });

    const snapshots = extractWorkSpecSnapshots(work);
    expect(snapshots).toEqual([
      {
        sha256: SPEC_DIGEST,
        shortFingerprint: "9f4c…e21a",
        label: "specs-repo",
        headCommit: null,
      },
    ]);
  });

  it("computes wave convergence 8-slice segments, posture counts, and 7-day monochrome throughput bars", () => {
    const mergedYesterday = makeWork("11".repeat(16), {
      status: "completed",
      delegation: {
        attempt: 1,
        threadId: ThreadId.make("th-m1"),
        sourceRunId: SilanRunId.make("a1".repeat(16)),
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
        status: "executed",
        requestedAt: IsoDateTime.make("2026-12-06T12:00:00.000Z"),
        finishedAt: IsoDateTime.make("2026-12-06T12:20:00.000Z"),
        events: [],
        result: {
          status: "userAccepted",
          files: [],
          filesTruncated: false,
          finalMessage: "Merged",
          checkpoint: null,
          mergeReceipt: {
            mergedCommit: SHA_BASE,
            targetBranch: "main",
            mergedAt: IsoDateTime.make("2026-12-06T12:25:00.000Z"),
          },
          verification: {
            status: "verified",
            criteria: [],
            at: IsoDateTime.make("2026-12-06T12:18:00.000Z"),
            gateReceipts: [
              {
                headCommit: SHA_BASE,
                kind: "hostGate",
                targetPaths: [],
                exitCode: 0,
                allPassed: true,
                summary: "Passed",
                at: IsoDateTime.make("2026-12-06T12:18:00.000Z"),
              },
            ],
            experience: {
              experienceId: SilanExperienceId.make("e1".repeat(16)),
              experienceRevision: SilanRevision.make(1),
            },
          },
          experience: {
            experienceId: SilanExperienceId.make("e1".repeat(16)),
            experienceRevision: SilanRevision.make(1),
          },
        },
      },
    });

    const mergedToday = makeWork("12".repeat(16), {
      status: "completed",
      delegation: {
        ...mergedYesterday.delegation!,
        threadId: ThreadId.make("th-m2"),
        finishedAt: IsoDateTime.make("2026-12-07T13:00:00.000Z"),
        result: {
          ...mergedYesterday.delegation!.result!,
          mergeReceipt: {
            mergedCommit: SHA_W1,
            targetBranch: "main",
            mergedAt: IsoDateTime.make("2026-12-07T13:05:00.000Z"),
          },
        },
      },
    });

    const runningWork = makeWork("13".repeat(16), {
      delegation: {
        attempt: 1,
        threadId: ThreadId.make("th-run"),
        sourceRunId: SilanRunId.make("a2".repeat(16)),
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
        status: "running",
        requestedAt: IsoDateTime.make("2026-12-07T14:40:00.000Z"),
        startedAt: IsoDateTime.make("2026-12-07T14:41:00.000Z"),
        events: [],
      },
    });

    expect(zeroProgressDeadline(runningWork)).toBe(Date.parse("2026-12-07T14:41:00.000Z"));
    expect(zeroProgressDeadline(runningWork, { revision: 1, files: ["README.md"] })).toBeNull();
    expect(zeroProgressDeadline(mergedToday)).toBeNull();
    const staleRebaseWork = makeWork("14".repeat(16), {
      delegation: {
        attempt: 1,
        threadId: ThreadId.make("th-stale"),
        sourceRunId: SilanRunId.make("a3".repeat(16)),
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
        status: "executed",
        requestedAt: IsoDateTime.make("2026-12-07T11:00:00.000Z"),
        finishedAt: IsoDateTime.make("2026-12-07T11:30:00.000Z"),
        events: [],
        result: {
          status: "verified",
          files: [],
          filesTruncated: false,
          finalMessage: "Needs rebase",
          checkpoint: null,
          gitHandoff: {
            collectionStatus: "complete",
            branch: "t3/stale-slice",
            baseCommit: SHA_OLD,
            headCommit: SHA_W3,
            dirtyWorktree: false,
            uncommittedCount: 0,
            aheadCount: 1,
            changedEntries: [{ path: "apps/web/src/index.tsx", status: "modified" }],
            highRiskPaths: [],
            diffStat: { filesChanged: 1, insertions: 42, deletions: 8 },
          },
          experience: {
            experienceId: SilanExperienceId.make("e3".repeat(16)),
            experienceRevision: SilanRevision.make(1),
          },
        },
      },
    });

    const accepted = {
      ...staleRebaseWork,
      status: "completed" as const,
      delegation: {
        ...staleRebaseWork.delegation!,
        result: { ...staleRebaseWork.delegation!.result!, status: "userAccepted" as const },
      },
    };
    const pending = computeSpaceCommandMetrics({ works: [mergedToday, accepted], nowMs: NOW_MS });
    expect(pending.wave).toMatchObject({
      completedCount: 1,
      acceptedPendingCount: 1,
      totalCount: 2,
    });
    expect(pending.throughput.total7d).toBe(1);

    const metrics = computeSpaceCommandMetrics({
      works: [mergedYesterday, mergedToday, runningWork, staleRebaseWork],
      pendingDecisionCount: 1,
      primaryHeadCommit: SHA_BASE,
      nowMs: NOW_MS,
    });

    expect(metrics.wave.completedCount).toBe(2);
    expect(metrics.wave.totalCount).toBe(4);
    expect(metrics.wave.runningCount).toBe(1);
    expect(metrics.wave.needsRebaseCount).toBe(1);
    expect(metrics.wave.segments).toHaveLength(8);
    expect(metrics.wave.segments).toContain("running");
    expect(metrics.wave.segments).toContain("rebase");

    expect(metrics.posture).toEqual({
      runningCount: 1,
      pendingConfirmationCount: 1,
      needsRebaseOrIssueCount: 1,
    });

    expect(metrics.throughput.total7d).toBe(2);
    expect(metrics.throughput.bars).toHaveLength(7);
    expect(metrics.throughput.bars[5]?.tone).toBe("slate");
    expect(metrics.throughput.bars[6]?.tone).toBe("ink");
    expect(metrics.throughput.gateFirstPassPercent).toBe(100);
  });

  it("never reports all caught up while accepted-but-unmerged or awaiting-acceptance work exists", () => {
    const worktree = {
      kind: "projectWorktree" as const,
      projectId: ProjectId.make("project-hello"),
      directory: "/tmp/wt-94a1",
      branch: "silan/work/94a1b81d2592-a5e3b2",
      baseCommit: SHA_BASE,
    };
    const delegation = (status: "verified" | "userAccepted") => ({
      attempt: 1,
      threadId: ThreadId.make(`th-${status}`),
      sourceRunId: SilanRunId.make("a9".repeat(16)),
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      status: "executed" as const,
      requestedAt: IsoDateTime.make("2026-12-07T10:00:00.000Z"),
      finishedAt: IsoDateTime.make("2026-12-07T10:10:00.000Z"),
      events: [],
      result: {
        status,
        files: [],
        filesTruncated: false,
        finalMessage: "Created hello.txt",
        checkpoint: null,
        experience: {
          experienceId: SilanExperienceId.make("e9".repeat(16)),
          experienceRevision: SilanRevision.make(1),
        },
      },
    });
    // Accepted without any branch commit, and a second result still waiting for acceptance.
    const acceptedNoCommit = makeWork("21".repeat(16), {
      status: "completed",
      resource: worktree,
      delegation: delegation("userAccepted"),
    });
    const awaitingAcceptance = makeWork("22".repeat(16), {
      status: "approved",
      resource: worktree,
      delegation: delegation("verified"),
    });

    const metrics = computeSpaceCommandMetrics({
      works: [acceptedNoCommit, awaitingAcceptance],
      nowMs: NOW_MS,
    });
    expect(metrics.wave).toMatchObject({
      completedCount: 0,
      acceptedPendingCount: 1,
      awaitingAcceptanceCount: 1,
      readyToMergeCount: 0,
      totalCount: 2,
    });
    expect(metrics.posture.pendingConfirmationCount).toBe(2);

    expect(isAcceptedButUnmerged(acceptedNoCommit)).toBe(true);
    expect(isAcceptedButUnmerged(awaitingAcceptance)).toBe(false);
    const flags = { isFailed: false, canQuickFastForward: false };
    expect(resolveSpaceWorkRowStatus(acceptedNoCommit, flags)).toBe("acceptedNoCommit");
    expect(resolveSpaceWorkRowStatus(awaitingAcceptance, flags)).toBe("awaitingAcceptance");
    expect(
      resolveSpaceWorkRowStatus(awaitingAcceptance, { ...flags, canQuickFastForward: true }),
    ).toBe("readyToMerge");
    expect(
      resolveSpaceWorkRowStatus(makeWork("23".repeat(16), { status: "proposed" }), flags),
    ).toBe("awaitingApproval");
  });

  it("builds non-overlapping dual-repo SVG topology with readyToMerge arc, live running focus node, rebase arc, and SHA-256 snapshot arrow", () => {
    const mounts: ReadonlyArray<SpaceTopologyMountInput> = [
      {
        id: "mount-core",
        title: "core-app",
        workspaceRoot: "/workspace/core-app",
        isDefault: true,
        missing: false,
        isRepo: true,
        branchName: "main",
        headCommit: SHA_BASE,
      },
      {
        id: "mount-specs",
        title: "specs-repo",
        workspaceRoot: "/workspace/specs-repo",
        isDefault: false,
        missing: false,
        isRepo: true,
        branchName: "main",
        headCommit: "f0a5107000000000000000000000000000000099",
      },
    ];

    const readyWork = makeWork("21".repeat(16), {
      title: "Shell nested radii",
      delegation: {
        attempt: 1,
        threadId: ThreadId.make("th-ready"),
        sourceRunId: SilanRunId.make("b1".repeat(16)),
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
        status: "executed",
        requestedAt: IsoDateTime.make("2026-12-07T12:00:00.000Z"),
        finishedAt: IsoDateTime.make("2026-12-07T12:40:00.000Z"),
        events: [],
        result: {
          status: "verified",
          files: [],
          filesTruncated: false,
          finalMessage: "Gate green",
          checkpoint: null,
          gitHandoff: {
            collectionStatus: "complete",
            branch: "w1-workbench",
            baseCommit: SHA_BASE,
            headCommit: SHA_W1,
            dirtyWorktree: false,
            uncommittedCount: 0,
            aheadCount: 1,
            changedEntries: [{ path: "apps/web/src/shell.tsx", status: "modified" }],
            highRiskPaths: [],
            diffStat: { filesChanged: 1, insertions: 214, deletions: 38 },
          },
          verification: {
            status: "verified",
            criteria: [],
            at: IsoDateTime.make("2026-12-07T12:39:00.000Z"),
            gateReceipts: [
              {
                headCommit: SHA_W1,
                kind: "hostGate",
                targetPaths: [],
                exitCode: 0,
                allPassed: true,
                summary: "All green",
                at: IsoDateTime.make("2026-12-07T12:39:00.000Z"),
              },
            ],
            experience: {
              experienceId: SilanExperienceId.make("e4".repeat(16)),
              experienceRevision: SilanRevision.make(1),
            },
          },
          experience: {
            experienceId: SilanExperienceId.make("e4".repeat(16)),
            experienceRevision: SilanRevision.make(1),
          },
        },
      },
    });

    const runningWork = makeWork("22".repeat(16), {
      title: "Frameless chat track",
      inputs: [
        {
          source: {
            kind: "material",
            materialId: `work-mount-spec:${"cd".repeat(16)}`,
            revision: SilanRevision.make(1),
          },
          name: "specs-repo",
          digest: SPEC_DIGEST,
          file: "inputs/01-specs-repo.md",
        },
      ],
      delegation: {
        attempt: 1,
        threadId: ThreadId.make("th-running"),
        sourceRunId: SilanRunId.make("b2".repeat(16)),
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
        status: "running",
        requestedAt: IsoDateTime.make("2026-12-07T14:20:00.000Z"),
        startedAt: IsoDateTime.make("2026-12-07T14:21:00.000Z"),
        events: [],
      },
    });

    const behindWork = makeWork("23".repeat(16), {
      title: "Space command topology",
      delegation: {
        attempt: 1,
        threadId: ThreadId.make("th-behind"),
        sourceRunId: SilanRunId.make("b3".repeat(16)),
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
        status: "executed",
        requestedAt: IsoDateTime.make("2026-12-07T11:00:00.000Z"),
        finishedAt: IsoDateTime.make("2026-12-07T11:45:00.000Z"),
        events: [],
        result: {
          status: "verified",
          files: [],
          filesTruncated: false,
          finalMessage: "Behind main",
          checkpoint: null,
          gitHandoff: {
            collectionStatus: "complete",
            branch: "w3-space-inbox",
            baseCommit: SHA_OLD,
            headCommit: SHA_W3,
            dirtyWorktree: false,
            uncommittedCount: 0,
            aheadCount: 1,
            changedEntries: [{ path: "apps/web/src/space.tsx", status: "modified" }],
            highRiskPaths: [],
            diffStat: { filesChanged: 1, insertions: 186, deletions: 44 },
          },
          experience: {
            experienceId: SilanExperienceId.make("e5".repeat(16)),
            experienceRevision: SilanRevision.make(1),
          },
        },
      },
    });

    const liveProgress = new Map<SilanWorkId, SilanWorkProgress>([
      [
        runningWork.id,
        {
          revision: SilanRevision.make(1),
          files: ["apps/web/src/track.tsx", "apps/web/src/ledger.tsx"],
          tests: { passed: 12, failed: 0, total: 14 },
          steps: [{ text: "Verifying stream blocks", status: "running" }],
        },
      ],
    ]);

    const topo = buildSpaceGitTopology({
      mounts,
      works: [readyWork, runningWork, behindWork],
      workProgressById: liveProgress,
      nowMs: NOW_MS,
    });

    expect(topo).not.toBeNull();
    expect(topo!.primaryTitle).toBe("core-app");
    expect(topo!.lanes).toHaveLength(3);

    const readyLane = topo!.lanes.find((l) => l.workId === readyWork.id)!;
    const runningLane = topo!.lanes.find((l) => l.workId === runningWork.id)!;
    const rebaseLane = topo!.lanes.find((l) => l.workId === behindWork.id)!;

    expect(readyLane.kind).toBe("readyToMerge");
    expect(readyLane.canFastForwardMerge).toBe(true);
    expect(readyLane.returnX).not.toBeNull();
    expect(readyLane.returnX!).toBeLessThan(runningLane.nodeX);

    expect(runningLane.kind).toBe("running");
    expect(runningLane.progressSummary).toBe("Verifying stream blocks");

    expect(rebaseLane.kind).toBe("needsRebase");
    expect(rebaseLane.canRebase).toBe(true);
    expect(rebaseLane.baseX).toBeLessThan(topo!.anchors.at(-1)!.x);

    // Every lane occupies a dedicated horizontal y-channel separated by >= 28px.
    const sortedYs = [...topo!.lanes.map((l) => l.y), topo!.trunkY].toSorted((a, b) => a - b);
    for (let i = 1; i < sortedYs.length; i += 1) {
      expect(sortedYs[i]! - sortedYs[i - 1]!).toBeGreaterThanOrEqual(28);
    }

    expect(topo!.secondaryRail).not.toBeNull();
    expect(topo!.secondaryRail!.title).toBe("specs-repo");
    expect(topo!.secondaryRail!.headShortSha).toBe("f0a5107");
    expect(topo!.secondaryRail!.snapshot?.shortFingerprint).toBe("9f4c…e21a");
    expect(topo!.secondaryRail!.arrowX).toBe(runningLane.nodeX);
  });
});
