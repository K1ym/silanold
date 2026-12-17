import {
  CommandId,
  EnvironmentId,
  IsoDateTime,
  PositiveInt,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
  type ProviderOptionDescriptor,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanExperienceId,
  SilanMessageId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceMountId,
  type SilanConversationMessage,
} from "@t3tools/contracts/silan/domain";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import {
  SilanWorkId,
  type SilanWork,
  type SilanWorkExecutorOption,
  type SilanWorkProgress,
} from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";

import {
  isCoordinatorContinuationTurn,
  resolveTimelineWavePlacement,
} from "./silanTimelineOrchestration.logic";
import {
  buildLinearMergeCommitChain,
  buildWorkHealthMatrixRows,
  computeMicroDiffBar36,
  extractMergeProposalEntries,
  extractPendingBlindReviewDecisions,
  resolveWorkDiffCounts,
  shouldShowWorkWaveMatrix,
  validationLookupKey,
} from "./workWaveMatrix.logic";
import {
  buildApproveWorkDecisionInput,
  isWorkReasoningDescriptor,
  listWorkModels,
  mergeLiveWorkProgress,
  resolveWorkModelSelection,
  resolveWorkPostApprovalState,
} from "./workWaveModelOptions.logic";
import {
  buildWaveTopologyLayout,
  detectWaveFileOverlap,
  formatTopologyClock,
  selectCodingWaveWorks,
} from "./workWaveTopology.logic";

const ENV_ID = EnvironmentId.make("env-1");
const CONV_ID = SilanConversationId.make("conv-1");
const PRINCIPAL_ID = SilanPrincipalId.make("owner-1");
const SCOPE_ID = SilanScopeId.make("scope-1");
const PROJECT_ID = ProjectId.make("proj-1");
const BASE_SHA = "0e664098ee11223344556677889900aabbccdde0";
const HEAD_SHA = "8f13c2a99911223344556677889900aabbccdde1";
const FIXED_NOW_MS = Date.parse("2026-12-07T12:00:00.000Z");
const EXP_REF = {
  experienceId: SilanExperienceId.make("e".repeat(32)),
  experienceRevision: SilanRevision.make(1),
};

const reasoningDescriptor: ProviderOptionDescriptor = {
  id: "reasoningEffort",
  label: "Reasoning effort",
  type: "select",
  options: [
    { id: "off", label: "Off" },
    { id: "low", label: "Low" },
    { id: "medium", label: "Medium", isDefault: true },
    { id: "high", label: "High" },
    { id: "xhigh", label: "Extra high" },
  ],
};

const thoughtLevelDescriptor: ProviderOptionDescriptor = {
  id: "thought_level",
  label: "Thinking level",
  type: "select",
  options: [
    { id: "minimal", label: "Minimal" },
    { id: "high", label: "High", isDefault: true },
  ],
};

const fastModeDescriptor: ProviderOptionDescriptor = {
  id: "fastMode",
  label: "Fast mode",
  type: "boolean",
  currentValue: false,
};

function makeWork(overrides: Partial<SilanWork> & { readonly hexId: string }): SilanWork {
  const { hexId, ...rest } = overrides;
  return {
    id: SilanWorkId.make(hexId.padEnd(32, "0").slice(0, 32)),
    conversationId: CONV_ID,
    environmentId: ENV_ID,
    principalId: PRINCIPAL_ID,
    ownerScope: SCOPE_ID,
    title: `Task ${hexId}`,
    goal: `Complete ${hexId}`,
    categories: ["read", "write"],
    budget: 2,
    inputs: [],
    executor: { kind: "t3Provider" },
    resource: {
      kind: "projectWorktree",
      projectId: PROJECT_ID,
      directory: `/tmp/worktree-${hexId}`,
      branch: `silan/task-${hexId}`,
      baseCommit: BASE_SHA,
    },
    baseRef: "main",
    expiresAt: IsoDateTime.make("2026-12-08T12:00:00.000Z"),
    status: "proposed",
    revision: SilanRevision.make(1),
    approval: {
      by: "silan",
      decision: "asked",
      at: IsoDateTime.make("2026-12-07T11:55:00.000Z"),
      parameterHash: "b".repeat(64),
      scope: {
        approval: "silan",
        askBefore: [],
        maxAttempts: 4,
        maxMinutes: 30,
        maxConcurrent: 2,
      },
      pendingReasons: ["userRequested"],
    },
    ...rest,
  };
}

function makeMessage(
  id: string,
  ordinal: number,
  origin?: "user" | "coordinator_continuation",
): SilanConversationMessage {
  const ts = IsoDateTime.make(`2026-12-07T11:${String(ordinal).padStart(2, "0")}:00.000Z`);
  return {
    id: SilanMessageId.make(id),
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    conversationId: CONV_ID,
    authorPrincipalId: PRINCIPAL_ID,
    kind: "user",
    ...(origin ? { origin } : {}),
    ordinal: PositiveInt.make(ordinal),
    lifecycle: origin === "coordinator_continuation" ? "archived" : "active",
    revision: SilanRevision.make(1),
    content: origin === "coordinator_continuation" ? "" : `Prompt ${ordinal}`,
    createdAt: ts,
    updatedAt: ts,
  };
}

describe("workWaveModelOptions.logic", () => {
  const catalogExecutors: ReadonlyArray<SilanWorkExecutorOption> = [
    {
      instanceId: ProviderInstanceId.make("codex-default"),
      driver: "codex",
      model: "gpt-5.4",
      optionDescriptors: [reasoningDescriptor, fastModeDescriptor],
      models: [
        {
          slug: "gpt-5.4",
          name: "GPT-5.4",
          isDefault: true,
          optionDescriptors: [reasoningDescriptor, fastModeDescriptor],
        },
        {
          slug: "gpt-5.3-codex-spark",
          name: "GPT-5.3 Spark",
          optionDescriptors: [],
        },
      ],
    },
    {
      instanceId: ProviderInstanceId.make("antigravity-default"),
      driver: "antigravity",
      model: "gemini-3-pro",
      optionDescriptors: [thoughtLevelDescriptor],
      models: [
        {
          slug: "gemini-3-pro",
          name: "Gemini 3 Pro",
          isDefault: true,
          optionDescriptors: [thoughtLevelDescriptor],
        },
      ],
    },
  ];

  it("lists ready executors with per-model optionDescriptors and honors delegation allowlist order", () => {
    expect(isWorkReasoningDescriptor(reasoningDescriptor)).toBe(true);
    expect(isWorkReasoningDescriptor(thoughtLevelDescriptor)).toBe(true);
    expect(isWorkReasoningDescriptor(fastModeDescriptor)).toBe(false);

    const providers: ReadonlyArray<ServerProvider> = [
      {
        driver: ProviderDriverKind.make("claudeAgent"),
        instanceId: ProviderInstanceId.make("claude-default"),
        displayName: "Claude",
        availability: "available",
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-12-07T11:00:00.000Z",
        slashCommands: [],
        skills: [],
        models: [
          {
            slug: "claude-opus-4-6",
            name: "Claude Opus 4.6",
            isCustom: false,
            isDefault: true,
            capabilities: {
              optionDescriptors: [thoughtLevelDescriptor],
            },
          },
        ],
      },
      {
        driver: ProviderDriverKind.make("codex"),
        instanceId: ProviderInstanceId.make("codex-default"),
        displayName: "Codex",
        availability: "available",
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-12-07T11:00:00.000Z",
        slashCommands: [],
        skills: [],
        models: [
          {
            slug: "gpt-5.4",
            name: "GPT-5.4",
            isCustom: false,
            isDefault: true,
            capabilities: {
              optionDescriptors: [reasoningDescriptor],
            },
          },
        ],
      },
      {
        driver: ProviderDriverKind.make("cursor"),
        instanceId: ProviderInstanceId.make("cursor-signed-out"),
        displayName: "Cursor",
        availability: "available",
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "error",
        auth: { status: "unauthenticated" },
        checkedAt: "2026-12-07T11:00:00.000Z",
        slashCommands: [],
        skills: [],
        models: [],
      },
    ];

    const listed = listWorkModels(providers, {
      executors: [
        ProviderInstanceId.make("claude-default"),
        ProviderInstanceId.make("codex-default"),
      ],
    });
    expect(listed.map((entry) => entry.instanceId)).toEqual(["claude-default", "codex-default"]);
    expect(listed[0]?.models?.[0]?.optionDescriptors?.[0]?.id).toBe("thought_level");
    expect(listed[1]?.models?.[0]?.optionDescriptors?.[0]?.id).toBe("reasoningEffort");
  });

  it("inherits work.options or defaults reasoning effort to high, strips unsupported options, and builds approveWork payload", () => {
    const workWithInherited = makeWork({
      hexId: "a1",
      options: [
        { id: "reasoningEffort", value: "xhigh" },
        { id: "fastMode", value: true },
        { id: "unknownLegacyOption", value: "foo" },
      ],
    });

    const inherited = resolveWorkModelSelection({
      work: workWithInherited,
      executors: catalogExecutors,
    });
    expect(inherited.instanceId).toBe("codex-default");
    expect(inherited.model).toBe("gpt-5.4");
    expect(inherited.selectedEffortId).toBe("xhigh");
    expect(inherited.options).toEqual([
      { id: "reasoningEffort", value: "xhigh" },
      { id: "fastMode", value: true },
    ]);

    const defaultHigh = resolveWorkModelSelection({
      work: makeWork({ hexId: "a2" }),
      executors: catalogExecutors,
    });
    expect(defaultHigh.selectedEffortId).toBe("high");
    expect(defaultHigh.options).toEqual([{ id: "reasoningEffort", value: "high" }]);

    const sparkNoOptions = resolveWorkModelSelection({
      work: workWithInherited,
      executors: catalogExecutors,
      draft: { model: "gpt-5.3-codex-spark" },
    });
    expect(sparkNoOptions.selectedEffortId).toBeNull();
    expect(sparkNoOptions.options).toBeUndefined();

    const switchedRunner = resolveWorkModelSelection({
      work: workWithInherited,
      executors: catalogExecutors,
      draft: {
        instanceId: ProviderInstanceId.make("antigravity-default"),
        effortId: "minimal",
      },
    });
    expect(switchedRunner.model).toBe("gemini-3-pro");
    expect(switchedRunner.options).toEqual([{ id: "thought_level", value: "minimal" }]);

    const commandId = CommandId.make("cmd-approve-1");
    expect(
      buildApproveWorkDecisionInput({
        work: workWithInherited,
        commandId,
        selection: inherited,
      }),
    ).toEqual({
      conversationId: CONV_ID,
      workId: workWithInherited.id,
      expectedRevision: workWithInherited.revision,
      commandId,
      startImmediately: true,
      instanceId: "codex-default",
      model: "gpt-5.4",
      options: [
        { id: "reasoningEffort", value: "xhigh" },
        { id: "fastMode", value: true },
      ],
    });
  });

  it("resolves queued_to_start and blocked post-approval states honestly and merges non-stale live progress", () => {
    const baseApproval = makeWork({ hexId: "b1" }).approval!;
    const queuedWork = makeWork({
      hexId: "b1",
      status: "approved",
      approval: {
        ...baseApproval,
        by: "user",
        decision: "asked",
        autoStart: {
          commandId: CommandId.make("cmd-auto-1"),
          status: "queued_to_start",
        },
      },
    });
    expect(resolveWorkPostApprovalState(queuedWork, false)).toEqual({ kind: "queued_to_start" });

    const blockedWork = makeWork({
      hexId: "b2",
      status: "approved",
      approval: {
        ...baseApproval,
        by: "user",
        decision: "asked",
        autoStart: {
          commandId: CommandId.make("cmd-auto-2"),
          status: "blocked",
          reason: "providerUnavailable",
        },
      },
    });
    expect(resolveWorkPostApprovalState(blockedWork, false)).toEqual({
      kind: "blocked",
      reason: "providerUnavailable",
    });

    const startedWork = makeWork({
      hexId: "b3",
      status: "approved",
      approval: queuedWork.approval!,
      delegation: {
        attempt: 1,
        threadId: ThreadId.make("thread-1"),
        runId: RunId.make("run-1"),
        sourceRunId: SilanRunId.make("srun-1"),
        instanceId: ProviderInstanceId.make("codex-default"),
        model: TrimmedNonEmptyString.make("gpt-5.4"),
        status: "running",
        requestedAt: IsoDateTime.make("2026-12-07T11:56:00.000Z"),
        events: [],
      },
    });
    expect(resolveWorkPostApprovalState(startedWork, false)).toBeNull();

    const persisted: SilanWorkProgress = {
      revision: PositiveInt.make(2),
      steps: [],
      files: ["apps/web/a.ts"],
      setupStatus: { phase: "ready" },
    };
    const streamed: SilanWorkProgress = {
      revision: PositiveInt.make(3),
      steps: [],
      files: ["apps/web/a.ts", "apps/web/b.ts"],
      activeActivity: {
        kind: "command",
        label: "Running targeted unit tests",
        startedAt: IsoDateTime.make("2026-12-07T11:56:08.000Z"),
      },
      latestThoughtSummary: "Verifying wave overlap detector",
    };
    const merged = mergeLiveWorkProgress(persisted, { attempt: 1, progress: streamed }, 1);
    expect(merged?.files).toEqual(["apps/web/a.ts", "apps/web/b.ts"]);
    expect(merged?.setupStatus?.phase).toBe("ready");
    expect(merged?.activeActivity?.label).toBe("Running targeted unit tests");
    expect(merged?.latestThoughtSummary).toBe("Verifying wave overlap detector");
  });
});

describe("workWaveTopology.logic", () => {
  it("detects same-repo file overlaps while isolating distinct mounts and builds cubic-Bezier wave DAG with rework arc", () => {
    const workA = makeWork({
      hexId: "c1",
      mountId: SilanSpaceMountId.make("mount-1"),
      status: "approved",
      delegation: {
        attempt: 1,
        threadId: ThreadId.make("t-a"),
        runId: RunId.make("r-a"),
        sourceRunId: SilanRunId.make("srun-wave"),
        instanceId: ProviderInstanceId.make("codex-default"),
        model: TrimmedNonEmptyString.make("gpt-5.4"),
        status: "running",
        requestedAt: IsoDateTime.make("2026-12-07T11:58:00.000Z"),
        startedAt: IsoDateTime.make("2026-12-07T11:58:05.000Z"),
        progress: {
          revision: PositiveInt.make(1),
          steps: [{ text: "Edit files", status: "completed" }],
          files: ["./apps/web/src/shared.ts", "apps/web/src/only-a.ts"],
        },
        events: [],
      },
    });
    const workB = makeWork({
      hexId: "c2",
      mountId: SilanSpaceMountId.make("mount-1"),
      status: "approved",
      delegation: {
        attempt: 2,
        threadId: ThreadId.make("t-b"),
        runId: RunId.make("r-b"),
        sourceRunId: SilanRunId.make("srun-wave"),
        instanceId: ProviderInstanceId.make("codex-default"),
        model: TrimmedNonEmptyString.make("gpt-5.4"),
        status: "needsVerification",
        requestedAt: IsoDateTime.make("2026-12-07T11:57:00.000Z"),
        finishedAt: IsoDateTime.make("2026-12-07T11:59:30.000Z"),
        result: {
          status: "awaitingVerification",
          files: [{ path: "apps/web/src/shared.ts", sizeBytes: 128, sha256: "f".repeat(64) }],
          filesTruncated: false,
          finalMessage: "Reworked lane B",
          checkpoint: null,
          experience: EXP_REF,
          gitHandoff: {
            branch: TrimmedNonEmptyString.make("silan/task-c2"),
            baseCommit: TrimmedNonEmptyString.make(BASE_SHA),
            headCommit: TrimmedNonEmptyString.make(HEAD_SHA),
            collectionStatus: "complete",
            dirtyWorktree: false,
            uncommittedCount: 0,
            aheadCount: 2,
            diffStat: {
              filesChanged: 1,
              insertions: 48,
              deletions: 12,
            },
            changedEntries: [
              {
                path: "apps/web/src/shared.ts",
                status: "modified",
              },
            ],
            highRiskPaths: [],
          },
        },
        events: [],
      },
    });
    const workOtherMount = makeWork({
      hexId: "c3",
      mountId: SilanSpaceMountId.make("mount-2"),
      status: "proposed",
    });

    const coding = selectCodingWaveWorks([workA, workB, workOtherMount]);
    expect(coding).toHaveLength(3);

    const overlap = detectWaveFileOverlap([workA, workB]);
    expect(overlap.hasRecordedFiles).toBe(true);
    expect(overlap.overlappingPaths).toEqual(["apps/web/src/shared.ts"]);

    const isolatedOverlap = detectWaveFileOverlap([
      workA,
      { ...workB, mountId: SilanSpaceMountId.make("mount-2") },
    ]);
    expect(isolatedOverlap.overlappingPaths).toEqual([]);

    const layout = buildWaveTopologyLayout({
      works: coding,
      nowMs: FIXED_NOW_MS,
      selectedWorkId: workB.id,
    });
    expect(layout.baseBranchLabel).toBe("main");
    expect(layout.baseCommitShort).toBe("0e66409");
    expect(layout.lanes[0]?.forkPath).toContain(" C ");
    expect(layout.lanes[0]?.phase).toBe("running");
    expect(layout.lanes[0]?.elapsedSeconds).toBe(115);
    expect(formatTopologyClock(layout.lanes[0]!.elapsedSeconds!)).toBe("01:55");
    expect(layout.lanes[1]?.hasReworkArc).toBe(true);
    expect(layout.lanes[1]?.headSha).toBe("8f13c2a");
    expect(layout.lanes[1]?.selected).toBe(true);
    expect(layout.lanes[2]?.forkDashed).toBe(true);
  });
});

describe("wave lane phase honesty", () => {
  it("labels a result that still needs the user's acceptance as awaiting acceptance, not done", () => {
    const finished = (
      hexId: string,
      status: SilanWork["status"],
      resultStatus: "verified" | "userAccepted",
    ) =>
      makeWork({
        hexId,
        status,
        delegation: {
          attempt: 1,
          threadId: ThreadId.make(`t-${hexId}`),
          sourceRunId: SilanRunId.make(`run-${hexId}`),
          instanceId: ProviderInstanceId.make("codex-default"),
          model: TrimmedNonEmptyString.make("gpt-5.4"),
          status: "executed",
          requestedAt: IsoDateTime.make("2026-12-07T11:00:00.000Z"),
          finishedAt: IsoDateTime.make("2026-12-07T11:20:00.000Z"),
          result: {
            status: resultStatus,
            files: [],
            filesTruncated: false,
            finalMessage: "Created hello.txt",
            checkpoint: null,
            experience: EXP_REF,
          },
          events: [],
        },
      });
    const layout = buildWaveTopologyLayout({
      works: [finished("e1", "approved", "verified"), finished("e2", "completed", "userAccepted")],
      nowMs: FIXED_NOW_MS,
    });
    expect(layout.lanes.map((lane) => lane.phase)).toEqual(["awaitingAcceptance", "done"]);
    expect(layout.convergenceState).toBe("review");
  });
});

describe("workWaveMatrix.logic & silanTimelineOrchestration.logic", () => {
  const workId = SilanWorkId.make("d1".padEnd(32, "0"));
  const highRiskFile = "apps/server/src/persistence/Migrations/141_Token.ts";
  const completedWork = makeWork({
    hexId: "d1",
    title: "Migrate token validator",
    status: "approved",
    delegation: {
      attempt: 2,
      threadId: ThreadId.make("t-m1"),
      sourceRunId: SilanRunId.make("run-launch"),
      instanceId: ProviderInstanceId.make("codex-default"),
      model: TrimmedNonEmptyString.make("gpt-5.4"),
      status: "needsVerification",
      requestedAt: IsoDateTime.make("2026-12-07T11:40:00.000Z"),
      finishedAt: IsoDateTime.make("2026-12-07T11:45:00.000Z"),
      result: {
        status: "awaitingVerification",
        files: [{ path: highRiskFile, sizeBytes: 512, sha256: "f".repeat(64) }],
        filesTruncated: false,
        finalMessage: "Updated migration and server validator",
        checkpoint: null,
        experience: EXP_REF,
        gitHandoff: {
          branch: TrimmedNonEmptyString.make("silan/task-d1"),
          baseCommit: TrimmedNonEmptyString.make(BASE_SHA),
          headCommit: TrimmedNonEmptyString.make(HEAD_SHA),
          collectionStatus: "complete",
          dirtyWorktree: false,
          uncommittedCount: 0,
          aheadCount: 3,
          diffStat: {
            filesChanged: 2,
            insertions: 84,
            deletions: 19,
          },
          changedEntries: [
            {
              path: highRiskFile,
              status: "modified",
            },
          ],
          highRiskPaths: [],
        },
        verification: {
          status: "verified",
          at: IsoDateTime.make("2026-12-07T11:45:10.000Z"),
          criteria: [],
          experience: EXP_REF,
          gateReceipts: [
            {
              headCommit: HEAD_SHA,
              kind: TrimmedNonEmptyString.make("changed"),
              targetPaths: [],
              exitCode: 0,
              allPassed: true,
              summary: "14/14 checks passed",
              at: IsoDateTime.make("2026-12-07T11:45:10.000Z"),
            },
          ],
          evalReceipts: [
            {
              workId,
              attempt: 2,
              baseCommit: BASE_SHA,
              headCommit: HEAD_SHA,
              profileId: TrimmedNonEmptyString.make("auth-regression"),
              exitCode: 0,
              timedOut: false,
              candidateDrifted: false,
              durationMs: 1200,
              baselinePassRate: 0.9,
              candidatePassRate: 0.945,
              allPassed: true,
              safetyFailures: [],
              cases: [
                {
                  caseId: TrimmedNonEmptyString.make("c1"),
                  baseline: null,
                  candidate: null,
                  regression: false,
                },
                {
                  caseId: TrimmedNonEmptyString.make("c2"),
                  baseline: null,
                  candidate: null,
                  regression: false,
                },
              ],
              summary: "All passed",
            },
          ],
          blindReviewReceipts: [
            {
              workId,
              attempt: 2,
              baseCommit: BASE_SHA,
              headCommit: HEAD_SHA,
              mountId: "mount-1",
              targetBranch: "main",
              reviewId: "rev-1",
              verdict: "needs_owner_decision",
              consensusSummary: "Choose token expiry fallback behavior.",
              blockingFindings: [],
              ownerDecisionOptions: [
                {
                  id: TrimmedNonEmptyString.make("opt-strict"),
                  label: TrimmedNonEmptyString.make("Reject expired refresh token immediately"),
                },
                {
                  id: TrimmedNonEmptyString.make("opt-grace"),
                  label: TrimmedNonEmptyString.make("Allow 30-second clock-skew grace window"),
                },
              ],
              round1: [],
              round2: [],
            },
          ],
        },
        mergeProposed: {
          targetBranch: "main",
          headCommit: HEAD_SHA,
          targetHeadCommit: BASE_SHA,
          highRiskPaths: [],
        },
      },
      events: [],
    },
  });

  it("computes 36px diff micro-bars, 4D health matrix cells, blind-review decisions, and linear merge chain", () => {
    const bar = computeMicroDiffBar36(84, 19);
    expect(bar.addWidthPx).toBeGreaterThanOrEqual(4);
    expect(bar.delWidthPx).toBeGreaterThanOrEqual(2);
    expect(bar.addWidthPx + bar.delWidthPx).toBeLessThanOrEqual(36);
    expect(computeMicroDiffBar36(0, 0)).toEqual({ addWidthPx: 0, delWidthPx: 0 });
    expect(resolveWorkDiffCounts(completedWork)).toEqual({
      filesCount: 2,
      insertions: 84,
      deletions: 19,
      hasLineCounts: true,
    });

    expect(shouldShowWorkWaveMatrix([completedWork])).toBe(true);
    const rows = buildWorkHealthMatrixRows([completedWork]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.blindReview).toEqual({
      kind: "needs_decision",
      optionCount: 2,
      reviewId: "rev-1",
    });
    expect(rows[0]?.gate).toEqual({ kind: "passed", countBadge: "14/14" });
    expect(rows[0]?.eval).toEqual({
      kind: "completed",
      allPassed: true,
      passedCases: 2,
      totalCases: 2,
      deltaPercent: 4.5,
    });
    expect(rows[0]?.lineage).toEqual({
      baseSha: "0e66409",
      headSha: "8f13c2a",
      mergedBranch: null,
      mergedSha: null,
    });

    const liveRows = buildWorkHealthMatrixRows(
      [completedWork],
      new Map([
        [validationLookupKey(completedWork.id, "gate"), { phase: "typecheck", status: "running" }],
      ]),
    );
    expect(liveRows[0]?.gate).toEqual({ kind: "running", phase: "typecheck" });

    const decisions = extractPendingBlindReviewDecisions([completedWork]);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]?.receipt.ownerDecisionOptions.map((opt) => opt.id)).toEqual([
      "opt-strict",
      "opt-grace",
    ]);

    const proposals = extractMergeProposalEntries([completedWork]);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]?.highRiskPaths).toEqual([highRiskFile]);
    expect(proposals[0]?.behindTarget).toBe(false);

    const chain = buildLinearMergeCommitChain({
      entry: proposals[0]!,
      baseLabel: "main base",
      midCommitsLabel: "2 commits",
    });
    expect(chain.nodes.map((node) => node.kind)).toEqual(["base", "mid", "head"]);
    expect(chain.segments).toHaveLength(2);
  });

  it("detects coordinator_continuation turns and relocates verification/merge blocks to the continuation review turn without duplication", () => {
    const launchMsg = makeMessage("msg-launch", 1, "user");
    const contMsg = makeMessage("msg-cont", 2, "coordinator_continuation");
    const runs = new Map<SilanMessageId, SilanRunSummary>([
      [
        launchMsg.id,
        {
          id: SilanRunId.make("run-launch"),
          inputMessageId: launchMsg.id,
          origin: "user",
          status: "completed",
          failure: null,
          materialNames: [],
        },
      ],
      [
        contMsg.id,
        {
          id: SilanRunId.make("run-cont"),
          inputMessageId: contMsg.id,
          origin: "coordinator_continuation",
          status: "completed",
          failure: null,
          materialNames: [],
        },
      ],
    ]);

    expect(isCoordinatorContinuationTurn(launchMsg, runs.get(launchMsg.id))).toBe(false);
    expect(isCoordinatorContinuationTurn(contMsg, runs.get(contMsg.id))).toBe(true);

    const placement = resolveTimelineWavePlacement([completedWork], [launchMsg, contMsg], runs);
    expect(placement.anchoredByMessageId.get(launchMsg.id)?.map((w) => w.id)).toEqual([
      completedWork.id,
    ]);
    expect(placement.suppressVerificationByMessageId.has(launchMsg.id)).toBe(true);
    expect(placement.continuationReviewWorksByMessageId.get(contMsg.id)?.map((w) => w.id)).toEqual([
      completedWork.id,
    ]);
    expect(placement.continuationReturnedCountByMessageId.get(contMsg.id)).toBe(1);
  });
});
