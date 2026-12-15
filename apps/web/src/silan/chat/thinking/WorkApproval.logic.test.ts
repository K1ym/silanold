import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanExperienceId,
  SilanMessageId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
} from "@t3tools/contracts/silan/domain";
import { SilanWorkId, type SilanWork } from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";

import {
  classifySilanWork,
  extractWorkFileBasename,
  formatWorkRunnerName,
  groupWorkEntryItems,
  partitionConversationWorks,
  resolveWorkProviderDriverKind,
  selectDefaultExpandedWorkId,
  splitWorkStepCommand,
  workApprovalState,
  workAskKeyboardAction,
} from "./WorkApproval.logic";

const work = {
  status: "approved",
  delegation: {
    attempt: 1,
    threadId: ThreadId.make("work-thread"),
    sourceRunId: SilanRunId.make("silan-run"),
    requestedAt: "2026-11-18T00:00:00.000Z",
    events: [],
    instanceId: ProviderInstanceId.make("codex"),
    model: "test-model",
    status: "clarification",
  },
} satisfies Pick<SilanWork, "status" | "delegation" | "acceptance">;

const defaultScope = {
  approval: "silan" as const,
  askBefore: [],
  maxAttempts: 4,
  maxMinutes: 30,
  maxConcurrent: 2,
};

function makeFullWork(id: string, overrides: Partial<SilanWork> = {}): SilanWork {
  return {
    id: SilanWorkId.make(id.padEnd(32, "0").slice(0, 32)),
    conversationId: SilanConversationId.make("conv-1"),
    environmentId: EnvironmentId.make("env-1"),
    principalId: SilanPrincipalId.make("owner-1"),
    ownerScope: SilanScopeId.make("scope-1"),
    title: `Task ${id}`,
    goal: `Goal ${id}`,
    categories: ["read", "write"],
    budget: 2,
    inputs: [],
    executor: { kind: "t3Provider" },
    resource: { kind: "sandboxDirectory", directory: "silan/work" },
    expiresAt: "2026-11-24T12:00:00.000Z",
    status: "proposed",
    revision: SilanRevision.make(1),
    ...overrides,
  };
}

describe("Work card", () => {
  it.each([false, true])(
    "shows why an uncertain attempt stopped even if expired (%s)",
    (expired) => {
      expect(
        workApprovalState(
          { ...work, delegation: { ...work.delegation, status: "needsVerification" } },
          expired,
        ),
      ).toMatchObject({
        label: "needsVerification",
        running: false,
        canAccept: false,
        canReject: false,
      });
    },
  );

  it("keeps cancellation available while a clarification or an expired turn is in flight", () => {
    expect(workApprovalState(work, false)).toEqual({
      approval: "approved",
      label: "clarification",
      running: true,
      canAccept: false,
      canReject: false,
    });
    expect(workApprovalState(work, true)).toEqual({
      approval: "expired",
      label: "expired",
      running: true,
      canAccept: false,
      canReject: false,
    });
  });

  it("shows execution awaiting review after the grant is consumed", () => {
    expect(
      workApprovalState(
        {
          status: "completed",
          delegation: { ...work.delegation, status: "executed" },
        },
        false,
      ),
    ).toEqual({
      approval: "completed",
      label: "executed",
      running: false,
      canAccept: false,
      canReject: false,
    });
  });
  it.each([
    ["awaitingVerification", "executed", false, false],
    ["executed", "executed", false, false],
    ["verificationFailed", "verificationFailed", true, true],
    ["verified", "verified", true, true],
    ["userAccepted", "userAccepted", false, false],
    ["userRejected", "userRejected", false, false],
  ] as const)(
    "shows %s with the appropriate user decisions",
    (status, label, canAccept, canReject) => {
      const result = {
        status,
        files: [],
        filesTruncated: false,
        finalMessage: "",
        checkpoint: null,
        experience: {
          experienceId: SilanExperienceId.make("experience"),
          experienceRevision: SilanRevision.make(1),
        },
      };
      expect(
        workApprovalState(
          { ...work, delegation: { ...work.delegation, status: "executed", result } },
          false,
        ),
      ).toMatchObject({
        label,
        canAccept,
        canReject,
        running: false,
      });
    },
  );

  it("keeps verified evidence and user decisions available after expiry", () => {
    const result = {
      status: "verified" as const,
      files: [],
      filesTruncated: false,
      finalMessage: "",
      checkpoint: null,
      experience: {
        experienceId: SilanExperienceId.make("experience"),
        experienceRevision: SilanRevision.make(1),
      },
    };
    expect(
      workApprovalState(
        { ...work, delegation: { ...work.delegation, status: "executed", result } },
        true,
      ),
    ).toMatchObject({
      approval: "expired",
      label: "verified",
      canAccept: true,
      canReject: true,
    });
    expect(
      workApprovalState(
        {
          ...work,
          status: "revoked",
          delegation: { ...work.delegation, status: "executed", result },
        },
        false,
      ),
    ).toMatchObject({
      approval: "revoked",
      label: "revoked",
      canAccept: false,
      canReject: false,
    });
  });
  it("keeps rejection available when a recorded result file changed", () => {
    const experience = {
      experienceId: SilanExperienceId.make("experience"),
      experienceRevision: SilanRevision.make(1),
    };
    const result = {
      status: "verificationFailed",
      files: [],
      filesTruncated: false,
      finalMessage: "",
      checkpoint: null,
      experience,
      verification: {
        status: "verificationFailed",
        at: "2026-11-18T00:00:00.000Z",
        criteria: [
          {
            criterion: 0,
            description: "A summary exists",
            status: "fail",
            path: "summary.txt",
            reason: "resultChanged",
          },
        ],
        experience,
      },
    } satisfies NonNullable<SilanWork["delegation"]>["result"];
    expect(
      workApprovalState(
        { ...work, delegation: { ...work.delegation, status: "executed", result } },
        false,
      ),
    ).toMatchObject({
      label: "verificationFailed",
      canAccept: false,
      canReject: true,
    });
  });

  it("classifies proposals, boundary holds, self-approved receipts, and task row tones", () => {
    const proposal = makeFullWork("a", {
      status: "proposed",
      approval: {
        by: "silan",
        decision: "asked",
        at: "2026-11-24T01:00:00.000Z",
        parameterHash: "a".repeat(64),
        scope: defaultScope,
        pendingReasons: ["approvalMode"],
      },
    });
    expect(classifySilanWork(proposal, false)).toMatchObject({
      surface: { kind: "ask", askKind: "proposal", canPrimary: true, canSecondary: true },
      decision: null,
    });

    const selfApproved = makeFullWork("b", {
      status: "approved",
      approval: {
        by: "silan",
        decision: "selfApproved",
        at: "2026-11-24T01:05:00.000Z",
        reason: "You said tests can run anytime",
        parameterHash: "b".repeat(64),
        scope: defaultScope,
      },
    });
    expect(classifySilanWork(selfApproved, false)).toMatchObject({
      surface: { kind: "decisionOnly" },
      decision: {
        kind: "silanApproved",
        reason: "You said tests can run anytime",
        canUndo: true,
        alreadyDone: false,
      },
    });

    const runningWork = makeFullWork("c", {
      status: "approved",
      approval: selfApproved.approval!,
      delegation: { ...work.delegation, status: "running" },
    });
    expect(classifySilanWork(runningWork, false)).toMatchObject({
      surface: { kind: "row", tone: "working", avatar: "work" },
      decision: { kind: "silanApproved", canUndo: false, alreadyDone: true },
    });

    const boundaryWork = makeFullWork("d", {
      status: "approved",
      acceptance: [{ description: "Output exists" }],
      delegation: {
        ...work.delegation,
        status: "executed",
        result: {
          status: "boundaryViolation",
          files: [],
          filesTruncated: false,
          finalMessage: "",
          checkpoint: null,
          experience: {
            experienceId: SilanExperienceId.make("exp-1"),
            experienceRevision: SilanRevision.make(1),
          },
        },
      },
    });
    expect(classifySilanWork(boundaryWork, false)).toMatchObject({
      surface: { kind: "ask", askKind: "boundary", canPrimary: false, canSecondary: true },
    });

    const failedWork = makeFullWork("e", {
      status: "approved",
      delegation: {
        ...work.delegation,
        status: "failed",
      },
    });
    expect(classifySilanWork(failedWork, false)).toMatchObject({
      surface: { kind: "failure", avatar: "err" },
    });

    const cancelledWork = makeFullWork("f", {
      status: "approved",
      delegation: {
        ...work.delegation,
        status: "cancelled",
      },
    });
    expect(classifySilanWork(cancelledWork, false)).toMatchObject({
      surface: { kind: "row", tone: "failed", avatar: "err" },
    });

    const p1 = makeFullWork("7", {
      status: "proposed",
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    const p2 = makeFullWork("8", {
      status: "proposed",
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    expect(groupWorkEntryItems([runningWork, p1, p2], 0)).toEqual([
      { kind: "single", work: runningWork },
      { kind: "askGroup", works: [p1, p2] },
    ]);
    expect(extractWorkFileBasename("apps/server/migrations/119_memories_idx.ts")).toBe(
      "119_memories_idx.ts",
    );
    expect(splitWorkStepCommand("Running tests `vp test migrations/`")).toEqual({
      label: "Running tests",
      command: "vp test migrations/",
    });
  });

  it("expands only the newest running task when several run concurrently", () => {
    const olderRunning = makeFullWork("1", {
      status: "approved",
      delegation: {
        ...work.delegation,
        status: "running",
        startedAt: "2026-11-24T01:00:00.000Z",
      },
    });
    const newerRunning = makeFullWork("2", {
      status: "approved",
      delegation: {
        ...work.delegation,
        status: "running",
        startedAt: "2026-11-24T01:05:00.000Z",
      },
    });
    const finished = makeFullWork("3", {
      status: "completed",
      delegation: {
        ...work.delegation,
        status: "executed",
        startedAt: "2026-11-24T01:10:00.000Z",
      },
    });
    expect(selectDefaultExpandedWorkId([finished, newerRunning, olderRunning])).toBe(
      newerRunning.id,
    );
    expect(selectDefaultExpandedWorkId([finished])).toBeNull();
  });

  it("anchors delegated tasks at their source run and keeps proposals trailing in order", () => {
    const anchored = makeFullWork("1", {
      status: "approved",
      delegation: {
        ...work.delegation,
        sourceRunId: SilanRunId.make("run-1"),
        status: "running",
      },
    });
    const proposal = makeFullWork("2", { status: "proposed" });
    const selfApproved = makeFullWork("3", { status: "approved" });
    // `listWork` returns newest first: [proposal, selfApproved, anchored].
    const partitioned = partitionConversationWorks(
      [proposal, selfApproved, anchored],
      new Map([[SilanMessageId.make("msg-1"), SilanRunId.make("run-1")]]),
    );
    expect(partitioned.byMessageId.get(SilanMessageId.make("msg-1"))).toEqual([anchored]);
    expect(partitioned.trailing).toEqual([selfApproved, proposal]);
  });

  it("maps Enter on the approval block while never rejecting on Escape or Cmd+Enter", () => {
    const base = {
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      isComposing: false,
      onInteractiveChild: false,
      canPrimary: true,
      canSecondary: true,
    };
    expect(workAskKeyboardAction({ ...base, key: "Enter" })).toBe("primary");
    expect(workAskKeyboardAction({ ...base, key: "Escape" })).toBeNull();
    expect(workAskKeyboardAction({ ...base, key: "Enter", metaKey: true })).toBeNull();
    expect(workAskKeyboardAction({ ...base, key: "Enter", ctrlKey: true })).toBeNull();
    expect(workAskKeyboardAction({ ...base, key: "Enter", onInteractiveChild: true })).toBeNull();
    expect(workAskKeyboardAction({ ...base, key: "Escape", onInteractiveChild: true })).toBeNull();
    expect(formatWorkRunnerName("acpRegistry_devin")).toBe("Devin");
    expect(formatWorkRunnerName("claudeAgent")).toBe("Claude");
    expect(formatWorkRunnerName("codex-default")).toBe("Codex");
    expect(formatWorkRunnerName("muse-default")).toBe("Muse Code");
    expect(resolveWorkProviderDriverKind("codex-default")).toBe("codex");
    expect(resolveWorkProviderDriverKind("claudeAgent-default")).toBe("claudeAgent");
    expect(resolveWorkProviderDriverKind("muse-default")).toBe("muse");
    expect(resolveWorkProviderDriverKind("fx-default")).toBe("fx");
  });
});
