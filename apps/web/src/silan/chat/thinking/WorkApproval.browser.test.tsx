import {
  CommandId,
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
  SilanMemoryId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanWorkId,
  type SilanWork,
  type SilanWorkExecutorOption,
} from "@t3tools/contracts/silan/work";
import { AsyncResult, Atom } from "effect/reactivity";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../../test/render";
import { WorkWaveOverviewSection } from "../../../components/silan/workbench/WorkWaveOverviewSection";
import { SilanEntityChip } from "../stream/SilanEntityChip";
import { SilanRecoveryCard, WorkAskBlock, WorkEntries } from "./WorkApproval";

interface RecordedCommandCall {
  readonly label: string;
  readonly value: unknown;
}

const mockWorkState: {
  commandResult:
    | { readonly _tag: "Success"; readonly value: object }
    | { readonly _tag: "Failure" };
  calls: RecordedCommandCall[];
} = {
  commandResult: { _tag: "Success", value: {} },
  calls: [],
};

function setup(
  result: { readonly _tag: "Success"; readonly value: object } | { readonly _tag: "Failure" } = {
    _tag: "Success",
    value: {},
  },
) {
  mockWorkState.commandResult = result;
  mockWorkState.calls = [];
}

vi.mock("../../../state/silan", () => {
  const allowAtom = Atom.make(true);
  const noProgress = Atom.make(undefined);
  const noRoster = Atom.make(AsyncResult.initial());
  return {
    silan: {
      approveWork: { label: "silan.approveWork", permissionAtom: () => allowAtom },
      revokeWork: { label: "silan.revokeWork", permissionAtom: () => allowAtom },
      startWork: { label: "silan.startWork", permissionAtom: () => allowAtom },
      acceptWork: { label: "silan.acceptWork", permissionAtom: () => allowAtom },
      rejectWork: { label: "silan.rejectWork", permissionAtom: () => allowAtom },
      cancelWork: { label: "silan.cancelWork", permissionAtom: () => allowAtom },
      decideWorkBlindReview: {
        label: "silan.decideWorkBlindReview",
        permissionAtom: () => allowAtom,
      },
      mergeWorkFastForward: {
        label: "silan.mergeWorkFastForward",
        permissionAtom: () => allowAtom,
      },
      workProgress: () => () => () => noProgress,
      workValidationProgress: () => noProgress,
      botRosterAtom: () => noRoster,
    },
  };
});

vi.mock("../../../state/use-atom-command", () => ({
  useAtomCommand:
    (command: { readonly label?: string } | undefined, options?: { readonly label?: string }) =>
    async (value: unknown) => {
      mockWorkState.calls.push({
        label: options?.label ?? command?.label ?? "unknown",
        value,
      });
      return mockWorkState.commandResult;
    },
}));

const BASE_SHA = "0e664098ee11223344556677889900aabbccdde0";
const HEAD_SHA = "8f13c2a99911223344556677889900aabbccdde1";
const EXP_REF = {
  experienceId: SilanExperienceId.make("e".repeat(32)),
  experienceRevision: SilanRevision.make(1),
};

const sampleExecutors: ReadonlyArray<SilanWorkExecutorOption> = [
  {
    instanceId: ProviderInstanceId.make("codex-default"),
    driver: "codex",
    model: "gpt-5.4",
    models: [
      {
        slug: "gpt-5.4",
        name: "GPT-5.4",
        isDefault: true,
        optionDescriptors: [
          {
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
          },
        ],
      },
      {
        slug: "gpt-5.3-codex-spark",
        name: "GPT-5.3 Spark",
        optionDescriptors: [],
      },
    ],
  },
];

const sampleProposal: SilanWork = {
  id: SilanWorkId.make("a".repeat(32)),
  conversationId: SilanConversationId.make("conv-1"),
  environmentId: EnvironmentId.make("env-1"),
  principalId: SilanPrincipalId.make("owner-1"),
  ownerScope: SilanScopeId.make("scope-1"),
  title: "Delete 3 unused migration files",
  goal: "Remove 115, 116, and 117 from silan migrations after recording them in the note.",
  categories: ["read", "write"],
  budget: 2,
  inputs: [],
  executor: { kind: "t3Provider" },
  resource: {
    kind: "projectWorktree",
    projectId: ProjectId.make("proj-1"),
    directory: "/tmp/silan-work-a",
    branch: "silan/delete-migrations",
    baseCommit: BASE_SHA,
  },
  baseRef: "main",
  expiresAt: IsoDateTime.make("2099-01-01T00:00:00.000Z"),
  status: "proposed",
  revision: SilanRevision.make(1),
  approval: {
    by: "silan",
    decision: "asked",
    at: IsoDateTime.make("2026-11-24T02:00:00.000Z"),
    parameterHash: "b".repeat(64),
    scope: {
      approval: "silan",
      askBefore: [],
      maxAttempts: 4,
      maxMinutes: 30,
      maxConcurrent: 2,
    },
    pendingReasons: ["userRequested"],
    reason: "Deleting files cannot be undone from the workspace",
  },
};

it("approves on Enter, does not deny on Escape, and ignores Cmd+Enter or focused child buttons", async () => {
  setup();
  const onPrimary = vi.fn();
  const onSecondary = vi.fn();
  await using screen = await render(
    <WorkAskBlock
      environmentId={EnvironmentId.make("env-1")}
      work={sampleProposal}
      askKind="proposal"
      resultLabel="proposed"
      pending={false}
      failure={false}
      onPrimary={onPrimary}
      onSecondary={onSecondary}
    />,
  );

  const card = screen.container.querySelector<HTMLElement>("[data-silan-ask]");
  expect(card).not.toBeNull();
  expect(screen.container.querySelectorAll("[data-silan-card-kcap]").length).toBe(0);

  card!.focus();
  expect(document.activeElement).toBe(card);
  await vi.waitFor(() => {
    expect(screen.container.querySelectorAll("[data-silan-card-kcap]").length).toBe(1);
  });

  await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
  expect(onPrimary).not.toHaveBeenCalled();

  await userEvent.keyboard("{Enter}");
  expect(onPrimary).toHaveBeenCalledTimes(1);
  expect(onSecondary).not.toHaveBeenCalled();

  await userEvent.keyboard("{Escape}");
  expect(onSecondary).not.toHaveBeenCalled();

  const noButton = screen.getByRole("button", { name: "No" });
  (await noButton.element()).focus();
  await vi.waitFor(() => {
    expect(screen.container.querySelectorAll("[data-silan-card-kcap]").length).toBe(0);
  });
  await userEvent.keyboard("{Enter}");
  expect(onSecondary).toHaveBeenCalledTimes(1);
  expect(onPrimary).toHaveBeenCalledTimes(1);

  (await noButton.element()).blur();
  await vi.waitFor(() => {
    expect(screen.container.querySelectorAll("[data-silan-card-kcap]").length).toBe(0);
  });
});

it("submits selected model and thinking level with startImmediately when approving a single task or a workbench wave batch", async () => {
  setup({ _tag: "Success", value: {} });
  const refresh = vi.fn();

  await using singleScreen = await render(
    <WorkEntries
      environmentId={EnvironmentId.make("env-1")}
      works={[sampleProposal]}
      executorOptions={sampleExecutors}
      refresh={refresh}
      isExpanded={() => false}
      onToggleExpanded={() => {}}
    />,
  );

  await expect.element(singleScreen.getByText("GPT-5.4 · High")).toBeVisible();
  await userEvent.click(
    singleScreen.getByRole("button", { name: /Model and thinking level: GPT-5\.4 · High/i }),
  );
  await userEvent.click(page.getByRole("menuitemradio", { name: "Extra high" }));
  await expect.element(singleScreen.getByText("GPT-5.4 · Extra high")).toBeVisible();

  await userEvent.click(singleScreen.getByRole("button", { name: "Allow" }));
  expect(mockWorkState.calls).toHaveLength(1);
  expect(mockWorkState.calls[0]).toEqual({
    label: "silan-approve-work",
    value: {
      environmentId: "env-1",
      input: expect.objectContaining({
        workId: sampleProposal.id,
        startImmediately: true,
        instanceId: "codex-default",
        model: "gpt-5.4",
        options: [{ id: "reasoningEffort", value: "xhigh" }],
      }),
    },
  });

  setup({ _tag: "Success", value: {} });
  const secondProposal: SilanWork = {
    ...sampleProposal,
    id: SilanWorkId.make("c".repeat(32)),
    title: "Add regression tests for auth scope",
    goal: "Second orthogonal branch task goal",
    options: [{ id: "reasoningEffort", value: "low" }],
  };

  await using waveScreen = await render(
    <WorkWaveOverviewSection
      environmentId={EnvironmentId.make("env-1")}
      works={[sampleProposal, secondProposal]}
      executorOptions={sampleExecutors}
      refresh={refresh}
    />,
  );

  expect(waveScreen.container.querySelector("[data-silan-wave-topology]")).not.toBeNull();
  expect(waveScreen.container.querySelector("[data-silan-batch-approval]")).not.toBeNull();
  await expect.element(waveScreen.getByText("Needs approval · 2 tasks")).toBeVisible();
  await expect.element(waveScreen.getByText("GPT-5.4 · Low")).toBeVisible();

  const inspectButtons = waveScreen.getByRole("button", { name: "Inspect" }).all();
  await userEvent.click(inspectButtons[0]!);
  await expect.element(waveScreen.getByText(sampleProposal.goal)).toBeVisible();

  await userEvent.click(
    waveScreen.getByRole("button", { name: "Approve all and start in parallel (2)" }),
  );
  expect(mockWorkState.calls).toHaveLength(2);
  expect(mockWorkState.calls.map((entry) => entry.value)).toEqual([
    {
      environmentId: "env-1",
      input: expect.objectContaining({
        workId: sampleProposal.id,
        startImmediately: true,
        instanceId: "codex-default",
        model: "gpt-5.4",
        options: [{ id: "reasoningEffort", value: "high" }],
      }),
    },
    {
      environmentId: "env-1",
      input: expect.objectContaining({
        workId: secondProposal.id,
        startImmediately: true,
        instanceId: "codex-default",
        model: "gpt-5.4",
        options: [{ id: "reasoningEffort", value: "low" }],
      }),
    },
  ]);
});

it("renders queued_to_start and blocked startup states honestly and routes detail clicks to SilanWorkSurfacePanel without raw thread links", async () => {
  setup({ _tag: "Success", value: {} });
  const onOpenWorkInPanel = vi.fn();
  const baseApproval = sampleProposal.approval!;

  const queuedWork: SilanWork = {
    ...sampleProposal,
    id: SilanWorkId.make("d".repeat(32)),
    title: "Queued worktree migration",
    status: "approved",
    approval: {
      ...baseApproval,
      by: "user",
      decision: "asked",
      autoStart: {
        commandId: CommandId.make("cmd-queued-1"),
        status: "queued_to_start",
      },
    },
  };

  const blockedWork: SilanWork = {
    ...sampleProposal,
    id: SilanWorkId.make("e".repeat(32)),
    title: "Blocked runner task",
    status: "approved",
    approval: {
      ...baseApproval,
      by: "user",
      decision: "asked",
      autoStart: {
        commandId: CommandId.make("cmd-blocked-1"),
        status: "blocked",
        reason: "providerUnavailable",
      },
    },
  };

  await using screen = await render(
    <WorkEntries
      environmentId={EnvironmentId.make("env-1")}
      works={[queuedWork, blockedWork]}
      executorOptions={sampleExecutors}
      refresh={() => {}}
      isExpanded={() => false}
      onToggleExpanded={() => {}}
      onOpenWorkInPanel={onOpenWorkInPanel}
    />,
  );

  await expect
    .element(screen.getByText("Approved · Waiting for a free concurrency slot to start"))
    .toBeVisible();
  await expect.element(screen.getByText("Startup blocked")).toBeVisible();
  await expect
    .element(
      screen.getByText(
        "Selected runner is unavailable or signed out. Switch runner or sign in to start.",
      ),
    )
    .toBeVisible();

  await expect.element(screen.getByText("Expand to thread")).not.toBeInTheDocument();

  const openPanelButtons = screen.getByRole("button", { name: "Open in panel" }).all();
  await userEvent.click(openPanelButtons[0]!);
  expect(onOpenWorkInPanel).toHaveBeenCalledWith(queuedWork, "steps");

  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(mockWorkState.calls).toContainEqual({
    label: "silan-start-work",
    value: {
      environmentId: "env-1",
      input: expect.objectContaining({
        workId: blockedWork.id,
        instanceId: "codex-default",
        model: "gpt-5.4",
        options: [{ id: "reasoningEffort", value: "high" }],
      }),
    },
  });
});

it("shows a stream ArtifactCard that opens the inspector, and keeps the workbench matrix, blind-review choice, and gated fast-forward merge", async () => {
  setup({ _tag: "Success", value: {} });
  const reviewableId = SilanWorkId.make("f".repeat(32));
  const highRiskFile = "apps/server/src/persistence/Migrations/141_Token.ts";
  const reviewableWork: SilanWork = {
    ...sampleProposal,
    id: reviewableId,
    title: "Harden contract token validation",
    status: "approved",
    delegation: {
      attempt: 1,
      threadId: ThreadId.make("thread-review-1"),
      sourceRunId: SilanRunId.make("srun-review-1"),
      instanceId: ProviderInstanceId.make("codex-default"),
      model: TrimmedNonEmptyString.make("gpt-5.4"),
      status: "needsVerification",
      requestedAt: IsoDateTime.make("2026-12-07T11:10:00.000Z"),
      finishedAt: IsoDateTime.make("2026-12-07T11:15:00.000Z"),
      result: {
        status: "awaitingVerification",
        files: [{ path: highRiskFile, sizeBytes: 512, sha256: "f".repeat(64) }],
        filesTruncated: false,
        finalMessage: "Updated migration schema and added unit tests",
        checkpoint: null,
        experience: EXP_REF,
        gitHandoff: {
          branch: TrimmedNonEmptyString.make("silan/token-validation"),
          baseCommit: TrimmedNonEmptyString.make(BASE_SHA),
          headCommit: TrimmedNonEmptyString.make(HEAD_SHA),
          collectionStatus: "complete",
          dirtyWorktree: false,
          uncommittedCount: 0,
          aheadCount: 1,
          diffStat: {
            filesChanged: 1,
            insertions: 52,
            deletions: 14,
          },
          changedEntries: [
            {
              path: highRiskFile,
              status: "modified",
            },
          ],
          highRiskPaths: [highRiskFile],
        },
        verification: {
          status: "verified",
          at: IsoDateTime.make("2026-12-07T11:15:05.000Z"),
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
              at: IsoDateTime.make("2026-12-07T11:15:05.000Z"),
            },
          ],
          evalReceipts: [
            {
              workId: reviewableId,
              attempt: 1,
              baseCommit: BASE_SHA,
              headCommit: HEAD_SHA,
              profileId: TrimmedNonEmptyString.make("token-suite"),
              exitCode: 0,
              timedOut: false,
              candidateDrifted: false,
              durationMs: 950,
              baselinePassRate: 0.9,
              candidatePassRate: 0.95,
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
              workId: reviewableId,
              attempt: 1,
              baseCommit: BASE_SHA,
              headCommit: HEAD_SHA,
              mountId: "mount-1",
              targetBranch: "main",
              reviewId: "rev-token-1",
              verdict: "needs_owner_decision",
              consensusSummary: "Choose clock skew policy before fast-forward merge.",
              blockingFindings: [],
              ownerDecisionOptions: [
                {
                  id: TrimmedNonEmptyString.make("opt-1"),
                  label: TrimmedNonEmptyString.make("Strict zero-skew rejection"),
                },
                {
                  id: TrimmedNonEmptyString.make("opt-2"),
                  label: TrimmedNonEmptyString.make("30-second clock-skew grace window"),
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
          highRiskPaths: [highRiskFile],
        },
      },
      events: [],
    },
  };

  const onOpenWorkInPanel = vi.fn();
  await using streamScreen = await render(
    <WorkEntries
      environmentId={EnvironmentId.make("env-1")}
      works={[reviewableWork]}
      executorOptions={sampleExecutors}
      refresh={() => {}}
      isExpanded={() => false}
      onToggleExpanded={() => {}}
      onOpenWorkInPanel={onOpenWorkInPanel}
    />,
  );

  expect(streamScreen.container.querySelector("[data-silan-artifact-card]")).not.toBeNull();
  expect(streamScreen.container.querySelector("[data-silan-wave-matrix]")).toBeNull();
  await userEvent.click(streamScreen.getByRole("button", { name: "Merge", exact: true }));
  expect(onOpenWorkInPanel).toHaveBeenLastCalledWith(reviewableWork, "diff");

  await using screen = await render(
    <WorkWaveOverviewSection
      environmentId={EnvironmentId.make("env-1")}
      works={[reviewableWork]}
      executorOptions={sampleExecutors}
      refresh={() => {}}
    />,
  );

  expect(screen.container.querySelector("[data-silan-wave-matrix]")).not.toBeNull();
  expect(screen.container.querySelector("[data-silan-micro-diff-bar]")).not.toBeNull();
  await expect.element(screen.getByText("14/14 passed")).toBeVisible();
  await expect.element(screen.getByText("0e66409 → 8f13c2a")).toBeVisible();

  await userEvent.click(screen.getByRole("radio", { name: /\[1\] Strict zero-skew rejection/i }));
  expect(mockWorkState.calls).toContainEqual({
    label: "silan.decideWorkBlindReview",
    value: {
      environmentId: "env-1",
      input: expect.objectContaining({
        workId: reviewableWork.id,
        reviewId: "rev-token-1",
        headCommit: HEAD_SHA,
        decision: { kind: "choose", optionId: "opt-1" },
      }),
    },
  });

  const mergeButton = screen.getByRole("button", { name: "Confirm fast-forward merge" });
  await expect.element(mergeButton).toBeDisabled();

  await userEvent.click(screen.getByRole("checkbox", { name: /Reviewed high-risk path changes/i }));
  await expect.element(mergeButton).not.toBeDisabled();

  await userEvent.click(mergeButton);
  expect(mockWorkState.calls).toContainEqual({
    label: "silan-merge-work-fast-forward",
    value: {
      environmentId: "env-1",
      input: {
        workId: reviewableWork.id,
        expectedHeadCommit: HEAD_SHA,
        targetBranch: "main",
        acknowledgeHighRiskPaths: true,
      },
    },
  });
});

it("renders the single-layer recovery PromptCard and opens the 2-layer citation source hover card", async () => {
  setup();
  const onOpenEntity = vi.fn();
  const onPauseEntity = vi.fn();
  await using screen = await render(
    <div className="space-y-4 p-4">
      <SilanRecoveryCard
        ariaLabel="Didn't work · Migration check"
        headline="Didn’t work"
        timestampLabel="14:21"
        reason="OpenCode sign-in expired before tests started."
        errorDetail="401 auth_session_expired"
      />
      <SilanEntityChip
        entity={{
          kind: "memory",
          key: "memory:1",
          memoryId: SilanMemoryId.make("m".repeat(32)),
          revision: SilanRevision.make(1),
          label: "11·18 Run tests freely",
          origin: "userStated",
          dateLabel: "11·18",
          quote: "Run unit and empty-DB migration tests anytime without asking.",
          fromTopicTitle: "Auth check",
          canPause: true,
        }}
        onOpenEntity={onOpenEntity}
        onPauseEntity={onPauseEntity}
      />
    </div>,
  );

  expect(screen.container.querySelector('[data-silan-card="err"]')).not.toBeNull();
  await expect.element(screen.getByText("401 auth_session_expired")).toBeVisible();

  const chip = screen.getByRole("button", { name: "11·18 Run tests freely" });
  await userEvent.hover(chip);
  await expect.element(page.getByText("What you said on 11·18")).toBeVisible();
  await expect
    .element(page.getByText("Run unit and empty-DB migration tests anytime without asking."))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: /Don't use this time/i }))
    .not.toBeInTheDocument();

  await userEvent.click(page.getByRole("button", { name: /Pause this/i }));
  expect(onPauseEntity).toHaveBeenCalledTimes(1);
  expect(onPauseEntity).toHaveBeenLastCalledWith(
    expect.objectContaining({ kind: "memory" }),
    "pause",
  );

  await screen.rerender(
    <div className="space-y-4 p-4">
      <SilanEntityChip
        entity={{
          kind: "memory",
          key: "memory:1",
          memoryId: SilanMemoryId.make("m".repeat(32)),
          revision: SilanRevision.make(2),
          label: "11·18 Run tests freely",
          origin: "userStated",
          dateLabel: "11·18",
          quote: "Run unit and empty-DB migration tests anytime without asking.",
          fromTopicTitle: "Auth check",
          canPause: true,
        }}
        onOpenEntity={onOpenEntity}
        onPauseEntity={onPauseEntity}
        pauseState={{ paused: true, pending: false }}
      />
    </div>,
  );
  await userEvent.hover(screen.getByRole("button", { name: "11·18 Run tests freely" }));
  await expect.element(page.getByText("Paused")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Resume" }));
  expect(onPauseEntity).toHaveBeenLastCalledWith(
    expect.objectContaining({ kind: "memory" }),
    "resume",
  );
});
