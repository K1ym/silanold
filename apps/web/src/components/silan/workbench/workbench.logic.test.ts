import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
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
import {
  SilanWorkId,
  type SilanWork,
  type SilanWorkBlindReviewReceipt,
  type SilanWorkEvalReceipt,
  type SilanWorkGateReceipt,
  type SilanWorkGitHandoff,
} from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";

import { resolveWorkGateStatus } from "../SilanWorkGitHandoffPanel.logic";
import {
  clampWorkReworkInstructions,
  deriveWorkPipelineSteps,
  resolveDefaultWorkbenchTab,
  resolveWorkFollowUpAction,
} from "./workbench.logic";
import {
  computeModuleDiffBreakdown,
  deriveWorkTraceTelemetry,
  extractTerminalErrorSnippets,
  formatCompactTokens,
  parseUnifiedDiffFileStats,
} from "./workTelemetry.logic";
import {
  buildBlindReviewMatrixRows,
  computeBlindReviewConsensus,
  deriveEvalComparisonView,
  deriveGateWaterfallStages,
  discoverBlindReviewCandidateSeats,
  formatBlindReviewReworkInstructions,
  resolveWorkBlindReviewStatus,
  resolveWorkEvalStatus,
} from "./workValidation.logic";

const BASE_SHA = "1111111111111111111111111111111111111111";
const HEAD_SHA = "2222222222222222222222222222222222222222";
const STALE_SHA = "3333333333333333333333333333333333333333";
const WORK_ID = SilanWorkId.make("a".repeat(32));

function makeHandoff(overrides: Partial<SilanWorkGitHandoff> = {}): SilanWorkGitHandoff {
  return {
    branch: TrimmedNonEmptyString.make("silan/work-auth-pool"),
    baseCommit: TrimmedNonEmptyString.make(BASE_SHA),
    headCommit: TrimmedNonEmptyString.make(HEAD_SHA),
    collectionStatus: "complete",
    dirtyWorktree: false,
    uncommittedCount: NonNegativeInt.make(0),
    aheadCount: NonNegativeInt.make(2),
    diffStat: {
      filesChanged: NonNegativeInt.make(3),
      insertions: NonNegativeInt.make(84),
      deletions: NonNegativeInt.make(21),
    },
    changedEntries: [
      { path: "apps/server/src/auth/pool.ts", status: "modified" },
      { path: "apps/server/src/auth/pool.test.ts", status: "added" },
      { path: "packages/contracts/src/auth.ts", status: "modified" },
    ],
    highRiskPaths: [],
    ...overrides,
  };
}

function makeWork(overrides: Partial<SilanWork> = {}): SilanWork {
  return {
    id: WORK_ID,
    conversationId: SilanConversationId.make("conv-1"),
    environmentId: EnvironmentId.make("env-1"),
    principalId: SilanPrincipalId.make("user-1"),
    ownerScope: SilanScopeId.make("owner"),
    title: "Refactor auth session pool",
    goal: "Fix stale connection pool reuse",
    categories: ["read", "write"],
    budget: 2,
    inputs: [],
    executor: { kind: "t3Provider" },
    resource: {
      kind: "projectWorktree",
      projectId: ProjectId.make("proj-1"),
      directory: "/tmp/worktree-auth-pool",
      branch: "silan/work-auth-pool",
      baseCommit: BASE_SHA,
    },
    expiresAt: IsoDateTime.make("2026-12-08T00:00:00.000Z"),
    status: "approved",
    revision: SilanRevision.make(3),
    delegation: {
      attempt: 1,
      threadId: ThreadId.make("thread-1"),
      sourceRunId: SilanRunId.make("run-1"),
      instanceId: ProviderInstanceId.make("codex"),
      model: TrimmedNonEmptyString.make("gpt-5.4"),
      status: "executed",
      requestedAt: IsoDateTime.make("2026-12-07T10:00:00.000Z"),
      startedAt: IsoDateTime.make("2026-12-07T10:00:02.000Z"),
      finishedAt: IsoDateTime.make("2026-12-07T10:03:00.000Z"),
      result: {
        status: "executed",
        finalMessage: "Implemented pool drain guard.",
        files: [
          {
            path: "apps/server/src/auth/pool.ts",
            sizeBytes: NonNegativeInt.make(640),
            sha256: "d".repeat(64),
          },
        ],
        filesTruncated: false,
        checkpoint: null,
        experience: {
          experienceId: SilanExperienceId.make("e".repeat(32)),
          experienceRevision: SilanRevision.make(1),
        },
        gitHandoff: makeHandoff(),
      },
      events: [],
    },
    ...overrides,
  };
}

function makeBlindReceipt(
  overrides: Partial<SilanWorkBlindReviewReceipt> = {},
): SilanWorkBlindReviewReceipt {
  const seatASelection = {
    instanceId: ProviderInstanceId.make("silan-model"),
    model: TrimmedNonEmptyString.make("gpt-5.4"),
  };
  const seatBSelection = {
    instanceId: ProviderInstanceId.make("silan-model"),
    model: TrimmedNonEmptyString.make("claude-opus-4-6"),
  };
  const blockingFinding = {
    id: "f-1",
    severity: "blocking" as const,
    file: "apps/server/src/auth/pool.ts",
    lineStart: NonNegativeInt.make(48),
    lineEnd: NonNegativeInt.make(55),
    claim: "Await inflight leases before closing socket",
    evidence: "close() skips active lease set on shutdown",
  };
  const minorFinding = {
    id: "f-2",
    severity: "minor" as const,
    file: "apps/server/src/auth/pool.test.ts",
    lineStart: NonNegativeInt.make(12),
    lineEnd: NonNegativeInt.make(18),
    claim: "Add concurrent lease assertion",
    evidence: "Verified teardown sequence",
  };

  return {
    workId: WORK_ID,
    attempt: 1,
    baseCommit: BASE_SHA,
    headCommit: HEAD_SHA,
    mountId: "mount-1",
    targetBranch: "main",
    reviewId: "review-1",
    verdict: "needs_owner_decision",
    consensusSummary:
      "Both reviewers converged on pool teardown safety; retry backoff needs choice.",
    blockingFindings: [],
    ownerDecisionOptions: [
      {
        id: "opt-a",
        label: "Bounded exponential jitter",
        rationale: "Spreads reconnect storms across workers (+14 lines)",
      },
      {
        id: "opt-b",
        label: "Deterministic 250ms retry",
        rationale: "Simpler local pool test determinism",
      },
    ],
    round1: [
      {
        seatId: "seat-1",
        selection: seatASelection,
        reasoningEffort: "high",
        reportedModels: ["gpt-5.4"],
        coverageStatus: "complete",
        diffPagesRead: NonNegativeInt.make(1),
        toolCalls: NonNegativeInt.make(2),
        modelTurns: NonNegativeInt.make(1),
        summary: "Guard idle drain race.",
        findings: [blockingFinding],
        critiques: [],
      },
      {
        seatId: "seat-2",
        selection: seatBSelection,
        reasoningEffort: "medium",
        reportedModels: ["claude-opus-4-6"],
        coverageStatus: "complete",
        diffPagesRead: NonNegativeInt.make(1),
        toolCalls: NonNegativeInt.make(1),
        modelTurns: NonNegativeInt.make(1),
        summary: "Clean structure with retry trade-off.",
        findings: [minorFinding],
        critiques: [],
      },
    ],
    round2: [
      {
        seatId: "seat-1",
        selection: seatASelection,
        reasoningEffort: "high",
        reportedModels: ["gpt-5.4"],
        coverageStatus: "complete",
        diffPagesRead: NonNegativeInt.make(1),
        toolCalls: NonNegativeInt.make(2),
        modelTurns: NonNegativeInt.make(2),
        summary: "Converged on retry route trade-off.",
        findings: [minorFinding],
        critiques: [{ findingId: "f-2", stance: "agree", evidence: "Good test addition" }],
      },
      {
        seatId: "seat-2",
        selection: seatBSelection,
        reasoningEffort: "medium",
        reportedModels: ["claude-opus-4-6"],
        coverageStatus: "complete",
        diffPagesRead: NonNegativeInt.make(1),
        toolCalls: NonNegativeInt.make(2),
        modelTurns: NonNegativeInt.make(2),
        summary: "Agreed on retry decision options.",
        findings: [],
        critiques: [{ findingId: "f-1", stance: "agree", evidence: "Confirmed fixed in pool.ts" }],
      },
    ],
    ...overrides,
  };
}

describe("workbench.logic, workValidation.logic, and workTelemetry.logic", () => {
  it("derives 6-stage pipeline stepper states across setup, dirty/behind baseline, blind review, stale/failed gate, and merge", () => {
    const handoff = makeHandoff();
    const work = makeWork();

    const behindAndStaleSteps = deriveWorkPipelineSteps({
      work,
      progress: {
        revision: PositiveInt.make(1),
        files: [],
        recentActivities: [],
        setupStatus: {
          phase: "ready",
        },
      },
      gitHandoff: handoff,
      mergeReceipt: undefined,
      behindTarget: true,
      blindReviewStatus: resolveWorkBlindReviewStatus(handoff, [makeBlindReceipt()]),
      blindReviewRunning: false,
      gateStatus: resolveWorkGateStatus(handoff, [
        {
          headCommit: STALE_SHA,
          kind: "hostGate",
          targetPaths: [],
          exitCode: 0,
          allPassed: true,
          summary: "[gate] ALL PASSED",
          at: IsoDateTime.make("2026-12-07T09:50:00.000Z"),
        },
      ]),
      gateRunningPhase: null,
      mergeAllowed: false,
      running: false,
      durationLabel: "2m 58s",
    });

    expect(behindAndStaleSteps.map((s) => [s.id, s.state])).toEqual([
      ["workspace", "done"],
      ["commit", "done"],
      ["baseline", "warn"],
      ["blindReview", "warn"],
      ["gate", "warn"],
      ["merge", "todo"],
    ]);

    const mergedSteps = deriveWorkPipelineSteps({
      work,
      progress: undefined,
      gitHandoff: handoff,
      mergeReceipt: {
        targetBranch: TrimmedNonEmptyString.make("main"),
        mergedCommit: HEAD_SHA,
        mergedAt: IsoDateTime.make("2026-12-07T10:20:00.000Z"),
      },
      behindTarget: false,
      blindReviewStatus: { kind: "missing" },
      blindReviewRunning: false,
      gateStatus: { kind: "missing" },
      gateRunningPhase: null,
      mergeAllowed: false,
      running: false,
      durationLabel: null,
    });
    expect(mergedSteps.find((s) => s.id === "merge")?.state).toBe("done");
    expect(mergedSteps.find((s) => s.id === "baseline")?.state).toBe("done");
  });

  it("routes follow-up composer submissions to steerWork while running and requestWorkRework with expectedHeadCommit when settled", () => {
    const runningWork = makeWork({
      delegation: {
        ...makeWork().delegation!,
        status: "running",
      },
    });
    expect(resolveWorkFollowUpAction(runningWork, "  Keep pool cap at 16  ")).toEqual({
      kind: "steer",
      attempt: 1,
      text: "Keep pool cap at 16",
    });

    const settledWork = makeWork();
    expect(resolveWorkFollowUpAction(settledWork, "  Add shutdown drain test  ")).toEqual({
      kind: "rework",
      attempt: 1,
      expectedHeadCommit: HEAD_SHA,
      instructions: "Add shutdown drain test",
    });

    const mergedWork = makeWork({
      delegation: {
        ...makeWork().delegation!,
        result: {
          ...makeWork().delegation!.result!,
          mergeReceipt: {
            targetBranch: TrimmedNonEmptyString.make("main"),
            mergedCommit: HEAD_SHA,
            mergedAt: IsoDateTime.make("2026-12-07T10:20:00.000Z"),
          },
        },
      },
    });
    expect(resolveWorkFollowUpAction(mergedWork, "Follow up")).toEqual({
      kind: "unavailable",
      reason: "alreadyMerged",
    });

    expect(
      resolveDefaultWorkbenchTab({
        surfaceSubtab: undefined,
        hasGitHandoff: true,
        running: false,
        fileCount: 3,
      }),
    ).toBe("review");
  });

  it("computes blind review consensus KPI, 4-column alignment matrix, stale receipts, seat discovery, and clamped rework prompts", () => {
    const handoff = makeHandoff();
    const receipt = makeBlindReceipt();

    expect(
      resolveWorkBlindReviewStatus(handoff, [{ ...receipt, headCommit: STALE_SHA }]).kind,
    ).toBe("stale");
    expect(resolveWorkBlindReviewStatus(handoff, [receipt]).kind).toBe("needsDecision");

    const metrics = computeBlindReviewConsensus(receipt);
    expect(metrics.consensusPercent).toBeGreaterThan(0);
    expect(metrics.consensusPercent).toBeLessThan(100);
    expect(metrics.passedWidthPct + metrics.tradeoffWidthPct + metrics.defectWidthPct).toBe(100);

    const rows = buildBlindReviewMatrixRows(receipt);
    expect(rows.map((r) => r.statusKind)).toContain("tradeoff");
    expect(rows.map((r) => r.statusKind)).toContain("passed");

    const decidedReceipt: SilanWorkBlindReviewReceipt = {
      ...receipt,
      ownerDecision: "opt-a",
      blockingFindings: [
        {
          id: "f-block",
          severity: "blocking",
          file: "apps/server/src/auth/pool.ts",
          lineStart: NonNegativeInt.make(48),
          lineEnd: NonNegativeInt.make(55),
          claim: "Await inflight leases before closing socket",
          evidence: "close() skips active lease set",
        },
      ],
    };
    expect(
      resolveWorkBlindReviewStatus(handoff, [{ ...receipt, ownerDecision: "opt-a" }]).kind,
    ).toBe("approved");
    expect(resolveWorkBlindReviewStatus(handoff, [decidedReceipt]).kind).toBe("changesRequested");

    const instructions = formatBlindReviewReworkInstructions(decidedReceipt);
    expect(instructions).toContain("Await inflight leases before closing socket");
    expect(instructions).toContain("Bounded exponential jitter");
    expect(clampWorkReworkInstructions("x".repeat(20_000)).length).toBeLessThanOrEqual(16_000);

    const seats = discoverBlindReviewCandidateSeats({
      silanModel: {
        model: TrimmedNonEmptyString.make("gpt-5.4"),
        baseUrl: TrimmedNonEmptyString.make("https://api.example.com/v1"),
      } as never,
      textGenerators: {
        "tg-claude": {
          enabled: true,
          kind: "anthropic",
          label: "Claude Review",
          modelContextWindows: { "claude-opus-4-6": 200_000 },
        },
      } as never,
    });
    expect(seats.length).toBeGreaterThanOrEqual(2);
    expect(seats[0]?.instanceId).toBe("silan-model");
  });

  it("maps Platform Traces gate waterfall stages and derives A/B eval dual-track comparisons", () => {
    const failedGate: SilanWorkGateReceipt = {
      headCommit: HEAD_SHA,
      kind: TrimmedNonEmptyString.make("hostGate"),
      targetPaths: ["apps/server/src/auth/pool.test.ts"],
      exitCode: 1,
      allPassed: false,
      summary: "typecheck failed: TS(2345) in pool.ts",
      at: IsoDateTime.make("2026-12-07T10:09:00.000Z"),
    };
    const failedWaterfall = deriveGateWaterfallStages({
      receipt: failedGate,
      totalDurationMs: 4200,
      livePhase: null,
      liveStatus: null,
    });
    expect(failedWaterfall.rows).toHaveLength(6);
    expect(failedWaterfall.rows.find((s) => s.id === "typecheck")?.state).toBe("failed");
    expect(failedWaterfall.rows.find((s) => s.id === "preparing")?.state).toBe("passed");
    expect(failedWaterfall.rows.find((s) => s.id === "tests")?.state).toBe("pending");

    const runningWaterfall = deriveGateWaterfallStages({
      receipt: null,
      totalDurationMs: null,
      livePhase: "lint",
      liveStatus: "running",
    });
    expect(runningWaterfall.rows.find((s) => s.id === "lint")?.state).toBe("running");
    expect(runningWaterfall.rows.find((s) => s.id === "typecheck")?.state).toBe("passed");

    const evalReceipt: SilanWorkEvalReceipt = {
      workId: WORK_ID,
      attempt: 1,
      headCommit: HEAD_SHA,
      baseCommit: BASE_SHA,
      profileId: TrimmedNonEmptyString.make("auth-smoke"),
      exitCode: 0,
      timedOut: false,
      candidateDrifted: false,
      durationMs: NonNegativeInt.make(3200),
      allPassed: true,
      baselinePassRate: 0.9,
      candidatePassRate: 0.975,
      safetyFailures: [],
      cases: [
        {
          caseId: TrimmedNonEmptyString.make("pool-drain"),
          baseline: {
            passRate: 0.9,
            sampleCount: NonNegativeInt.make(20),
            safetyPassed: true,
            modelErrors: NonNegativeInt.make(0),
            failures: [],
          },
          candidate: {
            passRate: 0.975,
            sampleCount: NonNegativeInt.make(20),
            safetyPassed: true,
            modelErrors: NonNegativeInt.make(0),
            failures: [],
          },
          regression: false,
        },
      ],
      summary: "Candidate improves pass rate without regressions.",
    };
    expect(
      resolveWorkEvalStatus(makeHandoff(), [{ ...evalReceipt, headCommit: STALE_SHA }]).kind,
    ).toBe("stale");
    const evalView = deriveEvalComparisonView(evalReceipt);
    expect(evalView.baselinePct).toBe(90);
    expect(evalView.candidatePct).toBe(97.5);
    expect(evalView.deltaPct).toBe(7.5);
    expect(evalView.rows[0]?.regression).toBe(false);
    expect(evalView.rows[0]?.deltaText).toBe("+7.5%");
  });

  it("parses unified diff file stats, module distribution bars, compact tokens, and terminal error blocks", () => {
    const patch = [
      "diff --git a/apps/server/src/auth/pool.ts b/apps/server/src/auth/pool.ts",
      "--- a/apps/server/src/auth/pool.ts",
      "+++ b/apps/server/src/auth/pool.ts",
      "@@ -10,2 +10,4 @@",
      "-const oldCap = 8;",
      "+const maxCap = 16;",
      "+const drainTimeoutMs = 250;",
      "diff --git a/packages/contracts/src/auth.ts b/packages/contracts/src/auth.ts",
      "--- a/packages/contracts/src/auth.ts",
      "+++ b/packages/contracts/src/auth.ts",
      "@@ -1,1 +1,2 @@",
      "+export const AUTH_POOL_V2 = true;",
    ].join("\n");

    const fileStats = parseUnifiedDiffFileStats(patch);
    expect(fileStats.get("apps/server/src/auth/pool.ts")).toEqual({
      path: "apps/server/src/auth/pool.ts",
      additions: 2,
      deletions: 1,
    });
    const breakdown = computeModuleDiffBreakdown(makeHandoff().changedEntries, fileStats);
    expect(breakdown.length).toBeGreaterThanOrEqual(2);
    expect(breakdown.every((item) => item.percentage > 0)).toBe(true);

    expect(formatCompactTokens(42_500)).toBe("42.5k");
    const work = makeWork();
    const progress = {
      revision: PositiveInt.make(2),
      files: ["apps/server/src/auth/pool.ts"],
      latestThoughtSummary: "Verifying socket teardown order",
      liveUsage: {
        inputTokens: NonNegativeInt.make(30_000),
        outputTokens: NonNegativeInt.make(6_000),
        cachedInputTokens: NonNegativeInt.make(20_000),
      },
      recentActivities: [
        {
          id: "act-1",
          kind: "command" as const,
          title: "vp test pool.test.ts",
          status: "failed" as const,
          exitCode: 1,
          outputTail: "Error: ECONNRESET in pool.ts:48",
          timestamp: IsoDateTime.make("2026-12-07T10:02:00.000Z"),
        },
      ],
    };
    const telemetry = deriveWorkTraceTelemetry({
      work,
      progress,
      nowMs: Date.parse("2026-12-07T10:03:00.000Z"),
    });
    expect(telemetry.usedTokens).toBe(36_000);
    expect(telemetry.cacheHitPercent).toBe(67);
    expect(telemetry.segments.map((s) => s.id)).toEqual(["cached", "freshInput", "output"]);

    const errors = extractTerminalErrorSnippets({
      progress,
      gateStatus: { kind: "missing" },
    });
    expect(errors).toEqual([
      {
        id: "act-1",
        command: "vp test pool.test.ts",
        text: "Error: ECONNRESET in pool.ts:48",
      },
    ]);
  });
});
