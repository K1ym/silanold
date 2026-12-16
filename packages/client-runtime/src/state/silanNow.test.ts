// @effect-diagnostics globalDate:off -- Unit tests pass explicit local calendar Dates to Now resolution and today-bound helpers.
import {
  CommandId,
  EnvironmentId,
  IsoDateTime,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { SilanBotDecisionId, SilanBotId } from "@t3tools/contracts/silan/bots";
import {
  SilanCredentialRequestId,
  type SilanCredentialRequestRecord,
} from "@t3tools/contracts/silan/credentials";
import {
  SilanConversationId,
  SilanExperienceId,
  SilanMemoryId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
} from "@t3tools/contracts/silan/domain";
import type { SilanAgendaItem } from "@t3tools/contracts/silan/temporal";
import { type SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";

import { applySilanEvent, emptySilanState } from "./silan.ts";
import { summarizeSilanEnvironmentFacts } from "./silanHeader.ts";
import {
  resolveSilanNowState,
  type SilanNowBotDecisionInput,
  type SilanNowBotInput,
  type SilanNowThreadInput,
} from "./silanNow.ts";

function makeThread(overrides: Partial<SilanNowThreadInput> = {}): SilanNowThreadInput {
  return {
    id: ThreadId.make("thread-1"),
    title: "Refactor auth pipeline",
    environmentId: EnvironmentId.make("env-1"),
    deletedAt: null,
    archivedAt: null,
    settledAt: null,
    settledOverride: null,
    snoozedAt: null,
    snoozedUntil: null,
    lastVisitedAt: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: ThreadId.make("thread-1"),
    },
    interactionMode: "default",
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingUserInputAt: null,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    latestUserMessageAt: null,
    latestRun: null,
    runtime: null,
    ...overrides,
  };
}

function makeWork(overrides: Partial<SilanWork> = {}): SilanWork {
  return {
    id: SilanWorkId.make("1".repeat(32)),
    environmentId: EnvironmentId.make("env-1"),
    principalId: SilanPrincipalId.make("owner"),
    ownerScope: SilanScopeId.make("owner"),
    conversationId: SilanConversationId.make("conv-1"),
    revision: SilanRevision.make(1),
    title: "Clean up desktop packaging",
    goal: "Clean up desktop packaging",
    categories: ["write"],
    inputs: [],
    executor: { kind: "t3Provider" },
    resource: { kind: "sandboxDirectory", directory: "/tmp/silan-test" },
    status: "proposed",
    budget: 2,
    expiresAt: "2026-11-24T22:00:00.000Z",
    approval: {
      by: "user",
      at: "2026-11-24T14:00:00.000Z",
      parameterHash: "0".repeat(64),
      scope: {
        approval: "user",
        askBefore: [],
        maxAttempts: 2,
        maxMinutes: 15,
        maxConcurrent: 2,
      },
      pendingReasons: ["approvalMode"],
      selectedInstanceId: ProviderInstanceId.make("codex"),
    },
    ...overrides,
  };
}

describe("silanNow", () => {
  it("enforces priority off > wait > err > work > done > idle and deduplicates by workId and threadId", () => {
    const now = new Date(2026, 10, 24, 15, 0, 0);
    const botId = SilanBotId.make("bot-eng");
    const sharedThreadId = ThreadId.make("thread-shared");
    const sharedWorkId = SilanWorkId.make("a".repeat(32));

    const bots: ReadonlyArray<SilanNowBotInput> = [
      {
        id: botId,
        revision: SilanRevision.make(1),
        name: "Lin",
        avatar: { seed: "mod:b03-c03-h00-f05-g05" },
        summary: "Backend companion",
        lifecycle: "active",
        proposal: null,
        holds: [],
        updatedAt: "2026-11-24T13:00:00.000Z",
      },
    ];

    const botDecisions: ReadonlyArray<SilanNowBotDecisionInput> = [
      {
        id: SilanBotDecisionId.make("dec-1"),
        botId,
        threadId: sharedThreadId,
        workId: sharedWorkId,
        kind: "command",
        prompt: "Push release tag to origin?",
        verdict: "pendingUser",
        reason: "Outward git push requires your OK",
        createdAt: "2026-11-24T14:30:00.000Z",
      },
    ];

    const sharedWork = makeWork({
      id: sharedWorkId,
      botId,
      status: "approved",
      delegation: {
        attempt: 1,
        threadId: sharedThreadId,
        sourceRunId: SilanRunId.make("srun-shared"),
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
        status: "running",
        requestedAt: "2026-11-24T14:00:00.000Z",
        startedAt: "2026-11-24T14:01:00.000Z",
        events: [],
      },
    });

    const failedWork = makeWork({
      id: SilanWorkId.make("b".repeat(32)),
      status: "approved",
      title: "Migrate legacy snapshots",
      delegation: {
        attempt: 1,
        threadId: ThreadId.make("thread-failed"),
        sourceRunId: SilanRunId.make("srun-failed"),
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-sonnet-4-6",
        status: "failed",
        requestedAt: "2026-11-24T13:10:00.000Z",
        finishedAt: "2026-11-24T13:20:00.000Z",
        events: [{ at: "2026-11-24T13:20:00.000Z", type: "failed", text: "SQLite lock busy" }],
      },
    });

    const sharedThread = makeThread({
      id: sharedThreadId,
      hasPendingApprovals: true,
    });

    // Offline wins over everything.
    expect(
      resolveSilanNowState({
        now,
        offline: true,
        lastSyncedAt: "2026-11-24T14:58:00.000Z",
        threads: [sharedThread],
        works: [sharedWork, failedWork],
        bots,
        botDecisions,
      }),
    ).toEqual({
      kind: "off",
      lastSyncedAt: "2026-11-24T14:58:00.000Z",
    });

    // Wait wins over err and work, and deduplicates `sharedWork` + `sharedThread` under `botDecisions`.
    const waitState = resolveSilanNowState({
      now,
      threads: [sharedThread],
      works: [sharedWork, failedWork],
      bots,
      botDecisions,
    });
    expect(waitState.kind).toBe("wait");
    if (waitState.kind === "wait") {
      expect(waitState.items).toHaveLength(1);
      expect(waitState.items[0]?.key).toBe("bot-decision:dec-1");
      expect(waitState.items[0]?.actorName).toBe("Lin");
      expect(waitState.items[0]?.avatar?.seed).toBe("mod:b03-c03-h00-f05-g05");
    }

    // Header facts deduplicate the same shared thread & work so counts stay exact.
    const headerFacts = summarizeSilanEnvironmentFacts({
      now,
      threads: [sharedThread],
      works: [sharedWork, failedWork],
      bots,
      botDecisions,
    });
    expect(headerFacts.waitingCount).toBe(1);
    expect(headerFacts.failedCount).toBe(1);
    expect(headerFacts.workingCount).toBe(0);

    // Without waiting items, `err` wins over `work` and exposes retryAction.
    const errState = resolveSilanNowState({
      now,
      threads: [sharedThread],
      works: [sharedWork, failedWork],
      bots,
    });
    expect(errState.kind).toBe("err");
    if (errState.kind === "err") {
      expect(errState.items).toHaveLength(1);
      expect(errState.items[0]?.taskTitle).toBe("Migrate legacy snapshots");
      expect(errState.items[0]?.retryAction).toMatchObject({
        workId: failedWork.id,
        model: "claude-sonnet-4-6",
      });
    }

    // Without `err`, `work` surfaces `sharedWork` once (not duplicated by `sharedThread`).
    const runningThread = makeThread({
      id: sharedThreadId,
      hasPendingApprovals: false,
      latestRun: {
        runId: RunId.make("run-1"),
        status: "running",
        requestedAt: "2026-11-24T14:00:50.000Z",
        startedAt: "2026-11-24T14:01:00.000Z",
        completedAt: null,
        assistantMessageId: null,
      },
    });
    const workState = resolveSilanNowState({
      now,
      threads: [runningThread],
      works: [sharedWork],
      bots,
    });
    expect(workState.kind).toBe("work");
    if (workState.kind === "work") {
      expect(workState.items).toHaveLength(1);
      expect(workState.items[0]?.actorName).toBe("Lin");
      expect(workState.items[0]?.avatar.seed).toBe("mod:b03-c03-h00-f05-g05");
    }
  });

  it("surfaces today's completed task in done state and settles to idle once dismissed", () => {
    const now = new Date(2026, 10, 24, 16, 0, 0);
    const finishedTodayIso = new Date(2026, 10, 24, 15, 20, 0).toISOString();
    const completedWork = makeWork({
      id: SilanWorkId.make("c".repeat(32)),
      status: "completed",
      title: "Verify bundle size",
      delegation: {
        attempt: 1,
        threadId: ThreadId.make("thread-done"),
        sourceRunId: SilanRunId.make("srun-done"),
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
        status: "executed",
        requestedAt: finishedTodayIso,
        finishedAt: finishedTodayIso,
        progress: {
          revision: 1,
          files: ["apps/web/vite.config.ts"],
          tests: { passed: 18, failed: 0, total: 18 },
        },
        result: {
          status: "executed",
          files: [{ path: "apps/web/vite.config.ts", sizeBytes: 120, sha256: "f".repeat(64) }],
          filesTruncated: false,
          finalMessage: "All good",
          checkpoint: null,
          experience: {
            experienceId: SilanExperienceId.make("exp-1"),
            experienceRevision: SilanRevision.make(1),
          },
        },
        events: [],
      },
    });

    const doneState = resolveSilanNowState({
      now,
      threads: [],
      works: [completedWork],
    });
    expect(doneState.kind).toBe("done");
    if (doneState.kind === "done") {
      expect(doneState.item.fact).toEqual({ kind: "tests", passed: 18, total: 18 });

      const afterDismiss = resolveSilanNowState({
        now,
        threads: [],
        works: [completedWork],
        dismissedDoneKeys: new Set([doneState.item.key]),
      });
      expect(afterDismiss).toEqual({ kind: "idle" });
    }
  });

  it("updates botSequence on botsChanged and botActivityChanged stream events", () => {
    const envId = EnvironmentId.make("env-1");
    const ownerScope = SilanScopeId.make("owner");
    const state1 = applySilanEvent(
      emptySilanState,
      {
        type: "botsChanged",
        environmentId: envId,
        ownerScope,
        sequence: 0,
        botIds: [SilanBotId.make("bot-1")],
      },
      envId,
    );
    expect(state1.botSequence).toBe(0);

    const state2 = applySilanEvent(
      state1,
      {
        type: "botActivityChanged",
        environmentId: envId,
        ownerScope,
        sequence: 1,
        botId: SilanBotId.make("bot-1"),
        activity: {
          state: "needsYou",
          threadId: ThreadId.make("thread-1"),
          headline: "Approve outward command",
        },
      },
      envId,
    );
    expect(state2.botSequence).toBe(1);
  });

  it("suppresses done state and completedTodayCount for parent-consumed child work while keeping user-needed items", () => {
    const now = new Date(2026, 10, 24, 16, 0, 0);
    const finishedTodayIso = new Date(2026, 10, 24, 15, 20, 0).toISOString();
    const afterFinishedIso = new Date(2026, 10, 24, 15, 25, 0).toISOString();
    const beforeFinishedIso = new Date(2026, 10, 24, 15, 10, 0).toISOString();
    const botId = SilanBotId.make("bot-helper");
    const parentThreadId = ThreadId.make("thread-lead-parent");
    const childDoneThreadId = ThreadId.make("thread-child-done");
    const topLevelDoneThreadId = ThreadId.make("thread-top-done");
    const childWaitingThreadId = ThreadId.make("thread-child-wait");
    const childFailedThreadId = ThreadId.make("thread-child-fail");

    const completedRun = {
      runId: RunId.make("run-done"),
      status: "completed" as const,
      requestedAt: beforeFinishedIso,
      startedAt: beforeFinishedIso,
      completedAt: finishedTodayIso,
      assistantMessageId: null,
    };

    const childDoneThread = makeThread({
      id: childDoneThreadId,
      title: "Child helper finished",
      latestRun: completedRun,
    });
    const topLevelDoneThread = makeThread({
      id: topLevelDoneThreadId,
      title: "Lead bot finished",
      latestRun: completedRun,
    });
    const childWaitingThread = makeThread({
      id: childWaitingThreadId,
      title: "Child helper needs approval",
      hasPendingApprovals: true,
    });
    const childFailedThread = makeThread({
      id: childFailedThreadId,
      title: "Child helper failed",
      latestRun: {
        runId: RunId.make("run-fail"),
        status: "failed",
        requestedAt: beforeFinishedIso,
        startedAt: beforeFinishedIso,
        completedAt: finishedTodayIso,
        assistantMessageId: null,
      },
    });

    const threadAssignments = [
      {
        threadId: childDoneThreadId,
        botId,
        workId: null,
        conversationId: null,
        headline: "Child helper finished",
        parentThreadId,
      },
      {
        threadId: topLevelDoneThreadId,
        botId,
        workId: null,
        conversationId: null,
        headline: "Lead bot finished",
        parentThreadId: null,
      },
      {
        threadId: childWaitingThreadId,
        botId,
        workId: null,
        conversationId: null,
        headline: "Child helper needs approval",
        parentThreadId,
      },
      {
        threadId: childFailedThreadId,
        botId,
        workId: null,
        conversationId: null,
        headline: "Child helper failed",
        parentThreadId,
      },
    ];

    // Child Bot completion is consumed by its coordinating parent Bot -> idle, 0 completedToday.
    expect(
      resolveSilanNowState({
        now,
        threads: [childDoneThread],
        threadAssignments,
      }),
    ).toEqual({ kind: "idle" });

    expect(
      summarizeSilanEnvironmentFacts({
        now,
        threads: [childDoneThread],
        threadAssignments,
      }).completedTodayCount,
    ).toBe(0);

    // Top-level Bot completion (parentThreadId === null) still surfaces.
    expect(
      resolveSilanNowState({
        now,
        threads: [topLevelDoneThread],
        threadAssignments,
      }).kind,
    ).toBe("done");
    expect(
      summarizeSilanEnvironmentFacts({
        now,
        threads: [topLevelDoneThread],
        threadAssignments,
      }).completedTodayCount,
    ).toBe(1);

    // Child Bot waiting for approval or failed MUST still surface.
    expect(
      resolveSilanNowState({
        now,
        threads: [childWaitingThread],
        threadAssignments,
      }).kind,
    ).toBe("wait");
    expect(
      resolveSilanNowState({
        now,
        threads: [childFailedThread],
        threadAssignments,
      }).kind,
    ).toBe("err");
    const childAttentionFacts = summarizeSilanEnvironmentFacts({
      now,
      threads: [childWaitingThread, childFailedThread],
      threadAssignments,
    });
    expect(childAttentionFacts.waitingCount).toBe(1);
    expect(childAttentionFacts.failedCount).toBe(1);

    // SilanWork is consumed ONLY when the server stamped `delegation.consumedAt`.
    const convId = SilanConversationId.make("conv-consumed");
    const makeCompletedWork = (
      id: string,
      conversationId: SilanConversationId,
      consumedAt?: string,
    ) =>
      makeWork({
        id: SilanWorkId.make(id),
        conversationId,
        status: "completed",
        title: "Delegated lookup",
        delegation: {
          attempt: 1,
          threadId: ThreadId.make(`thread-${id}`),
          sourceRunId: SilanRunId.make(`srun-${id}`),
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
          status: "executed",
          requestedAt: beforeFinishedIso,
          finishedAt: finishedTodayIso,
          ...(consumedAt === undefined ? {} : { consumedAt }),
          result: {
            status: "executed",
            files: [],
            filesTruncated: false,
            finalMessage: "Done",
            checkpoint: null,
            experience: {
              experienceId: SilanExperienceId.make("exp-consumed"),
              experienceRevision: SilanRevision.make(1),
            },
          },
          events: [],
        },
      });

    const consumedByStampWork = makeCompletedWork("e".repeat(32), convId, afterFinishedIso);
    const unconsumedWork = makeCompletedWork("f".repeat(32), convId);

    expect(
      resolveSilanNowState({
        now,
        threads: [],
        works: [consumedByStampWork],
      }),
    ).toEqual({ kind: "idle" });
    expect(
      summarizeSilanEnvironmentFacts({
        now,
        threads: [],
        works: [consumedByStampWork],
      }).completedTodayCount,
    ).toBe(0);

    // Without `consumedAt`, a completed work is NOT consumed and still surfaces.
    expect(
      resolveSilanNowState({
        now,
        threads: [],
        works: [consumedByStampWork, unconsumedWork],
      }).kind,
    ).toBe("done");
    expect(
      summarizeSilanEnvironmentFacts({
        now,
        threads: [],
        works: [consumedByStampWork, unconsumedWork],
      }).completedTodayCount,
    ).toBe(1);
  });

  it("surfaces pending credential requests in wait state and deduplicates bridged Bot threads", () => {
    const now = new Date("2026-12-01T12:00:00.000Z");
    const envId = EnvironmentId.make("env-1");
    const scope = SilanScopeId.make("owner");
    const convId = SilanConversationId.make("conv-cred");
    const botThreadId = ThreadId.make("thread-bot-secret");
    const botId = SilanBotId.make("bot-deployer");

    const chatRequest: SilanCredentialRequestRecord = {
      id: SilanCredentialRequestId.make("req-chat"),
      environmentId: envId,
      ownerScope: scope,
      conversationId: convId,
      runId: SilanRunId.make("run-chat"),
      spaceId: null,
      status: "pending",
      label: "Cloudflare Deploy Token",
      reason: "Deploy staging worker",
      serviceKind: "cloudflare",
      suggestedName: "CF Staging",
      suggestedEnvVar: "CLOUDFLARE_API_TOKEN",
      suggestedScope: "global",
      saveMode: "vault",
      url: null,
      credentialId: null,
      autoContinue: true,
      expiresAt: "2026-12-02T12:00:00.000Z",
      createdAt: "2026-12-01T11:55:00.000Z",
      resolvedAt: null,
    };
    const botRequest: SilanCredentialRequestRecord = {
      ...chatRequest,
      id: SilanCredentialRequestId.make("req-bot"),
      conversationId: null,
      runId: null,
      label: "GitHub Push Token",
      reason: "Push PR branch",
      origin: {
        kind: "botThread",
        threadId: botThreadId,
        turnItemId: TurnItemId.make("turn-item-secret"),
        botId,
      },
      createdAt: "2026-12-01T11:58:00.000Z",
    };
    const expiredRequest: SilanCredentialRequestRecord = {
      ...chatRequest,
      id: SilanCredentialRequestId.make("req-expired"),
      expiresAt: "2026-12-01T11:00:00.000Z",
    };

    const bridgedConvThreadId = ThreadId.make("thread-bot-conv-secret");
    const bridgedConvRequest: SilanCredentialRequestRecord = {
      ...botRequest,
      id: SilanCredentialRequestId.make("req-bot-conv"),
      conversationId: convId,
      origin: {
        kind: "botThread",
        threadId: bridgedConvThreadId,
        turnItemId: TurnItemId.make("turn-item-secret-conv"),
        botId,
      },
      createdAt: "2026-12-01T11:57:00.000Z",
    };

    const requests = [chatRequest, botRequest, bridgedConvRequest, expiredRequest];
    const threads = [
      makeThread({ id: botThreadId, hasPendingUserInput: true }),
      makeThread({ id: bridgedConvThreadId, hasPendingUserInput: true }),
    ];

    const state = resolveSilanNowState({
      now,
      threads,
      credentialRequests: requests,
    });

    expect(state.kind).toBe("wait");
    if (state.kind !== "wait") return;
    expect(state.items.map((item) => item.key)).toEqual([
      "credential-request:req-bot",
      "credential-request:req-bot-conv",
      "credential-request:req-chat",
    ]);
    expect(state.items[0]?.jumpTarget).toEqual({ kind: "thread", threadId: botThreadId });
    expect(state.items[1]?.jumpTarget).toEqual({
      kind: "conversation",
      conversationId: convId,
      threadId: bridgedConvThreadId,
    });
    expect(state.items[2]?.jumpTarget).toEqual({ kind: "conversation", conversationId: convId });

    const facts = summarizeSilanEnvironmentFacts({
      now,
      threads,
      credentialRequests: requests,
    });
    expect(facts.waitingCount).toBe(3);
  });

  it("surfaces fired and overdue reminders in Now below work and above done, skipping snoozed overdue items", () => {
    const now = new Date("2026-12-04T10:00:00.000Z");
    const makeAgenda = (overrides: {
      readonly id: string;
      readonly summary: string;
      readonly nextStep?: string | null;
      readonly dueAt?: string | null;
      readonly reminderState?: SilanAgendaItem["temporal"]["reminderState"];
      readonly overdue?: boolean;
      readonly timeStatus?: SilanAgendaItem["temporal"]["timeStatus"];
      readonly lastFiredAt?: string | null;
      readonly remindAt?: string | null;
    }): SilanAgendaItem => {
      const memId = SilanMemoryId.make(overrides.id.padEnd(32, "0"));
      return {
        entry: {
          id: memId,
          lineageId: memId,
          environmentId: EnvironmentId.make("env-1"),
          ownerScope: SilanScopeId.make("owner"),
          revision: SilanRevision.make(1),
          scope: { kind: "global" },
          conversationId: null,
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId: SilanPrincipalId.make("owner") },
          status: "active",
          sensitivity: "standard",
          confirmed: true,
          pinned: false,
          summary: overrides.summary,
          body: overrides.summary,
          source: null,
          evidenceQuote: null,
          reference: null,
          validFrom: "2026-11-28T00:00:00.000Z",
          validUntil: null,
          expiresAt: null,
          supersededBy: null,
          conflictWithId: null,
          consolidationBatchId: null,
          hitCount: 0,
          lastUsedAt: null,
          createdAt: "2026-11-28T00:00:00.000Z",
          updatedAt: "2026-11-28T00:00:00.000Z",
        },
        temporal: {
          lineageId: memId,
          timeStatus: overrides.timeStatus ?? "todo",
          startAt: null,
          endAt: null,
          dueAt: overrides.dueAt ? IsoDateTime.make(overrides.dueAt) : null,
          allDay: true,
          timezone: "UTC",
          fuzzyWhen: null,
          recurrence: null,
          nextStep: overrides.nextStep ?? null,
          remindAt: overrides.remindAt ? IsoDateTime.make(overrides.remindAt) : null,
          snoozedUntil: null,
          nextRemindAt: null,
          reminderState: overrides.reminderState ?? "none",
          lastFiredAt: overrides.lastFiredAt ? IsoDateTime.make(overrides.lastFiredAt) : null,
          completedAt: null,
          occurrenceIndex: 0,
          migratedFromSpaceId: null,
          sortAt: overrides.dueAt ? IsoDateTime.make(overrides.dueAt) : null,
          updatedAt: IsoDateTime.make("2026-12-01T00:00:00.000Z"),
          overdue: overrides.overdue ?? false,
        },
        spaceTitle: null,
      };
    };

    const overdueItem = makeAgenda({
      id: "overdue",
      summary: "Submit expense report",
      dueAt: "2026-12-02T23:59:59.000Z",
      overdue: true,
    });
    const firedItem = makeAgenda({
      id: "fired",
      summary: "Renew passport",
      nextStep: "Book morning slot",
      dueAt: "2026-12-03T23:59:59.000Z",
      reminderState: "fired",
      lastFiredAt: "2026-12-04T09:00:00.000Z",
      overdue: true,
    });
    const snoozedOverdue = makeAgenda({
      id: "snoozed",
      summary: "Snoozed overdue task",
      dueAt: "2026-12-01T23:59:59.000Z",
      reminderState: "snoozed",
      overdue: true,
    });
    const futureItem = makeAgenda({
      id: "future",
      summary: "Dentist next week",
      dueAt: "2026-12-10T14:00:00.000Z",
      overdue: false,
    });

    const reminderState = resolveSilanNowState({
      now,
      threads: [],
      agendaItems: [overdueItem, firedItem, snoozedOverdue, futureItem],
    });
    expect(reminderState.kind).toBe("reminder");
    if (reminderState.kind !== "reminder") return;
    expect(reminderState.items.map((item) => item.summary)).toEqual([
      "Renew passport",
      "Submit expense report",
    ]);
    expect(reminderState.items[0]?.fired).toBe(true);
    expect(reminderState.items[0]?.nextStep).toBe("Book morning slot");

    // Higher-priority work still outranks reminder.
    const workingThread = makeThread({
      latestRun: {
        runId: RunId.make("run-1"),
        status: "running",
        requestedAt: "2026-12-04T09:49:00.000Z",
        startedAt: "2026-12-04T09:50:00.000Z",
        completedAt: null,
        assistantMessageId: null,
      },
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-1"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: null,
        lastError: null,
        updatedAt: "2026-12-04T09:50:00.000Z",
      },
    });
    const workState = resolveSilanNowState({
      now,
      threads: [workingThread],
      agendaItems: [firedItem],
    });
    expect(workState.kind).toBe("work");

    // When no reminders are due, falls back cleanly to idle.
    const idleState = resolveSilanNowState({
      now,
      threads: [],
      agendaItems: [snoozedOverdue, futureItem],
    });
    expect(idleState.kind).toBe("idle");

    // Due or armed within the next day comes after fired/overdue, soonest first.
    const dueTonight = makeAgenda({
      id: "tonight",
      summary: "Send rent transfer",
      dueAt: "2026-12-04T18:00:00.000Z",
    });
    const armedTomorrow = makeAgenda({
      id: "armed",
      summary: "Call the clinic",
      dueAt: "2026-12-12T09:00:00.000Z",
      remindAt: "2026-12-05T08:00:00.000Z",
      reminderState: "armed",
    });
    const upcomingState = resolveSilanNowState({
      now,
      threads: [],
      agendaItems: [armedTomorrow, futureItem, dueTonight, overdueItem],
    });
    expect(upcomingState.kind).toBe("reminder");
    if (upcomingState.kind !== "reminder") return;
    expect(upcomingState.items.map((item) => [item.summary, item.upcoming, item.remindAt])).toEqual(
      [
        ["Submit expense report", false, null],
        ["Send rent transfer", true, null],
        ["Call the clinic", true, "2026-12-05T08:00:00.000Z"],
      ],
    );
  });

  it("forwards work.options and approval.selectedOptions on approve/retry and reflects queued_to_start autoStart", () => {
    const now = new Date("2026-11-24T15:00:00.000Z");
    const baseApproval = makeWork().approval!;
    const proposedWithOptions = makeWork({
      id: SilanWorkId.make("4".repeat(32)),
      options: [{ id: "reasoningEffort", value: "high" }],
      approval: {
        ...baseApproval,
        selectedInstanceId: ProviderInstanceId.make("codex"),
        selectedModel: "gpt-5.4",
        selectedOptions: [{ id: "reasoningEffort", value: "xhigh" }],
      },
    });

    const waitState = resolveSilanNowState({ now, threads: [], works: [proposedWithOptions] });
    expect(waitState.kind).toBe("wait");
    if (waitState.kind === "wait") {
      expect(waitState.items[0]?.primaryAction).toMatchObject({
        kind: "work",
        action: "approve",
        instanceId: "codex",
        model: "gpt-5.4",
        options: [{ id: "reasoningEffort", value: "xhigh" }],
      });
    }

    const failedWithWorkOptions = makeWork({
      id: SilanWorkId.make("5".repeat(32)),
      status: "approved",
      options: [{ id: "reasoningEffort", value: "high" }],
      delegation: {
        attempt: 1,
        threadId: ThreadId.make("th-fail-opts"),
        sourceRunId: SilanRunId.make("srun-fail-opts"),
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
        status: "failed",
        requestedAt: "2026-11-24T14:40:00.000Z",
        finishedAt: "2026-11-24T14:45:00.000Z",
        events: [],
      },
    });
    const errState = resolveSilanNowState({ now, threads: [], works: [failedWithWorkOptions] });
    expect(errState.kind).toBe("err");
    if (errState.kind === "err") {
      expect(errState.items[0]?.retryAction).toMatchObject({
        workId: failedWithWorkOptions.id,
        instanceId: "codex",
        model: "gpt-5.4",
        options: [{ id: "reasoningEffort", value: "high" }],
      });
    }

    const queuedWork = makeWork({
      id: SilanWorkId.make("6".repeat(32)),
      status: "approved",
      approval: {
        ...baseApproval,
        autoStart: { commandId: CommandId.make("cmd-approve-queued"), status: "queued_to_start" },
      },
    });
    const queuedState = resolveSilanNowState({ now, threads: [], works: [queuedWork] });
    expect(queuedState.kind).toBe("work");
    if (queuedState.kind === "work") {
      expect(queuedState.items[0]?.fact).toEqual({ kind: "queued" });
    }
  });
});
