import {
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import {
  SilanCredentialRequestId,
  type SilanCredentialRequestRecord,
} from "@t3tools/contracts/silan/credentials";
import {
  SilanBotDecisionId,
  SilanBotId,
  type SilanBotDecision,
  type SilanBotThreadAssignment,
} from "@t3tools/contracts/silan/bots";
import {
  SilanConversationId,
  SilanExperienceId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { SilanWorkId, type SilanWork } from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";

import {
  parseSilanInboxSpaceFilter,
  projectSilanInboxView,
  resolveSilanInboxCardShortcutButtons,
  resolveSilanInboxKeyboardAction,
  stepSilanInboxSelection,
  validateSilanInboxSearch,
} from "./silanInbox.logic";
import {
  makeInboxTestBot as makeBot,
  makeInboxTestSpace as makeSpace,
} from "./silanInboxTestFixtures";

const ENV_ID = EnvironmentId.make("env-local");
const OWNER_SCOPE = SilanScopeId.make("01".repeat(16));
const PRINCIPAL_ID = SilanPrincipalId.make("02".repeat(16));
const SPACE_SILAN = SilanSpaceId.make("space-silan-1");
const SPACE_ESP = SilanSpaceId.make("space-esp32");
const SPACE_HW = SilanSpaceId.make("space-hw");
const PROJ_SILAN = ProjectId.make("proj-silan");
const CONV_MIG = SilanConversationId.make("conv-mig-119");
const CONV_PERF = SilanConversationId.make("conv-perf");
const NOTE_ESP = SilanWorkObjectId.make("note-esp-driver");
const NOTE_HW = SilanWorkObjectId.make("note-hw-weekly");

describe("silanInbox.logic", () => {
  it("validates search params and parses space filter tokens", () => {
    expect(validateSilanInboxSearch({ space: " space-silan-1 " })).toEqual({
      space: "space-silan-1",
    });
    expect(parseSilanInboxSpaceFilter(undefined)).toEqual({ kind: "all" });
    expect(parseSilanInboxSpaceFilter("other")).toEqual({ kind: "other" });
    expect(parseSilanInboxSpaceFilter("space-silan-1")).toEqual({
      kind: "space",
      spaceId: SPACE_SILAN,
    });
  });

  it("projects all 4 F5 categories in urgency order, deduplicates covered works, and computes per-space counters", () => {
    const now = new Date("2026-11-25T14:30:00.000Z");
    const spaces = [
      makeSpace(SPACE_SILAN, "Silan 1 公开发布", PROJ_SILAN),
      makeSpace(SPACE_ESP, "ESP32 桌面小墨水屏"),
      makeSpace(SPACE_HW, "AI 硬件周报与竞品研究"),
    ];
    const botEng = makeBot({
      id: SilanBotId.make("bot-eng"),
      name: "工程师",
      avatar: { seed: "eng" },
    });
    const botRes = makeBot({
      id: SilanBotId.make("bot-res"),
      name: "研究员",
      avatar: { seed: "res" },
    });
    const botPerfDraft = makeBot({
      id: SilanBotId.make("bot-perf"),
      name: "性能巡检员",
      avatar: { seed: "qa" },
      lifecycle: "proposed",
      summary: "Watches WebSocket frames and slow SQLite queries",
      proposal: {
        rationale: "Silan 拟好了一位只读审查 Bot：专门盯 WebSocket 帧体积与 SQLite 慢查询",
        sourceConversationId: CONV_PERF,
        suggestedMemberships: [],
        suggestedSpaceMemberships: [
          { spaceId: SPACE_SILAN, role: "reviewer", access: "readOnly", maxHelpers: 0 },
        ],
      },
    });

    const coveredWorkId = SilanWorkId.make("11".repeat(16));
    const decisions: SilanBotDecision[] = [
      {
        id: SilanBotDecisionId.make("dec-del"),
        environmentId: ENV_ID,
        ownerScope: OWNER_SCOPE,
        botId: botEng.id,
        projectId: PROJ_SILAN,
        threadId: ThreadId.make("th-del"),
        workId: coveredWorkId,
        runtimeRequestId: null,
        kind: "fileChange",
        prompt:
          "要不要删掉 3 份已经没有引用的旧草稿迁移文件？\n[files: 115_seed_demo.ts, 116_tmp_idx.ts, 117_legacy.ts]",
        verdict: "pendingUser",
        reason: "命中红线「删除已追踪文件」，工程师已停在原地等你拍板。",
        canUndo: false,
        createdAt: "2026-11-25T14:06:00.000Z",
        decidedAt: null,
      },
      {
        id: SilanBotDecisionId.make("dec-ask"),
        environmentId: ENV_ID,
        ownerScope: OWNER_SCOPE,
        botId: botRes.id,
        projectId: null,
        threadId: ThreadId.make("th-ask"),
        workId: null,
        runtimeRequestId: null,
        kind: "clarification",
        prompt: "2.9 寸屏驱动要先适配 UC8151D 还是 SSD1680？两者局部刷新时序不兼容",
        verdict: "pendingUser",
        reason: "对比表已整理到空间笔记《墨水屏局部刷新驱动》，拍板后就让工程师拉分支。",
        canUndo: false,
        createdAt: "2026-11-25T11:20:00.000Z",
        decidedAt: null,
      },
    ];

    const assignments: SilanBotThreadAssignment[] = [
      {
        threadId: ThreadId.make("th-del"),
        botId: botEng.id,
        spaceId: SPACE_SILAN,
        projectId: PROJ_SILAN,
        roleInTask: "helper",
        parentThreadId: null,
        delegationDepth: 1,
        effectiveAccess: "workspaceWrite",
        workId: coveredWorkId,
        groupId: null,
        conversationId: CONV_MIG,
        headline: "迁移清理",
        createdAt: "2026-11-25T14:00:00.000Z",
        updatedAt: "2026-11-25T14:06:00.000Z",
      },
      {
        threadId: ThreadId.make("th-ask"),
        botId: botRes.id,
        spaceId: SPACE_ESP,
        projectId: PROJ_SILAN,
        roleInTask: "helper",
        parentThreadId: null,
        delegationDepth: 1,
        effectiveAccess: "readOnly",
        workId: null,
        groupId: null,
        conversationId: null,
        headline: "驱动对比",
        createdAt: "2026-11-25T11:00:00.000Z",
        updatedAt: "2026-11-25T11:20:00.000Z",
      },
    ];

    const makeVerifiedWork = (id: string, overrides: Partial<SilanWork>): SilanWork => ({
      id: SilanWorkId.make(id),
      conversationId: CONV_MIG,
      environmentId: ENV_ID,
      principalId: PRINCIPAL_ID,
      ownerScope: OWNER_SCOPE,
      title: "Work title",
      goal: "Work goal",
      categories: ["write"],
      budget: 5,
      inputs: [],
      executor: { kind: "t3Provider" },
      resource: { kind: "sandboxDirectory", directory: "/tmp/sb" },
      expiresAt: "2026-11-26T00:00:00.000Z",
      status: "approved",
      revision: SilanRevision.make(2),
      acceptance: [{ description: "Passes tests" }],
      ...overrides,
    });

    const works: SilanWork[] = [
      // Covered by `dec-del`, must NOT duplicate!
      makeVerifiedWork("11".repeat(16), { status: "proposed" }),
      // Code branch acceptance
      makeVerifiedWork("22".repeat(16), {
        botId: botEng.id,
        spaceId: SPACE_SILAN,
        title: "118/119 空库迁移顺序与 120 回滚删索引已修完，等验收合入 main",
        resource: {
          kind: "projectWorktree",
          projectId: PROJ_SILAN,
          spaceId: SPACE_SILAN,
          directory: "/tmp/wt",
          branch: "silan/mig-118",
          baseCommit: "abc1234",
        },
        delegation: {
          attempt: 1,
          threadId: ThreadId.make("th-code"),
          sourceRunId: SilanRunId.make("a1".repeat(16)),
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.5",
          status: "executed",
          requestedAt: "2026-11-25T13:00:00.000Z",
          finishedAt: "2026-11-25T13:30:00.000Z",
          events: [],
          progress: {
            revision: SilanRevision.make(1),
            steps: [],
            files: ["118_silan_tables.ts"],
            tests: { passed: 42, failed: 0, total: 42 },
          },
          result: {
            status: "verified",
            files: [],
            filesTruncated: false,
            finalMessage:
              "[diff: +84 -19] 测试已做只读复核无遗留；你点「合进 main」后由 Silan 收尾并清理 worktree。",
            checkpoint: null,
            experience: {
              experienceId: SilanExperienceId.make("e1".repeat(16)),
              experienceRevision: SilanRevision.make(1),
            },
          },
        },
      }),
      // Note acceptance
      makeVerifiedWork("33".repeat(16), {
        botId: botRes.id,
        spaceId: SPACE_HW,
        title: "《11 月第 4 周 AI 硬件竞品拆解》终稿已写入空间笔记，等你过目留下",
        delegation: {
          attempt: 1,
          threadId: ThreadId.make("th-note"),
          sourceRunId: SilanRunId.make("a2".repeat(16)),
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.5",
          status: "executed",
          requestedAt: "2026-11-24T19:00:00.000Z",
          finishedAt: "2026-11-24T19:10:00.000Z",
          events: [],
          result: {
            status: "verified",
            files: [],
            filesTruncated: false,
            finalMessage: "终稿已写入《11 月第 4 周 AI 硬件竞品拆解》",
            checkpoint: null,
            experience: {
              experienceId: SilanExperienceId.make("e2".repeat(16)),
              experienceRevision: SilanRevision.make(1),
            },
          },
        },
      }),
      // Already accepted today -> counts toward `completedTodayCount`, not `allCards`
      makeVerifiedWork("44".repeat(16), {
        status: "completed",
        delegation: {
          attempt: 1,
          threadId: ThreadId.make("th-done"),
          sourceRunId: SilanRunId.make("a3".repeat(16)),
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.5",
          status: "executed",
          requestedAt: "2026-11-25T09:00:00.000Z",
          finishedAt: "2026-11-25T09:30:00.000Z",
          events: [],
          result: {
            status: "userAccepted",
            files: [],
            filesTruncated: false,
            finalMessage: "Done",
            checkpoint: null,
            experience: {
              experienceId: SilanExperienceId.make("e3".repeat(16)),
              experienceRevision: SilanRevision.make(1),
            },
          },
        },
      }),
    ];

    const allView = projectSilanInboxView({
      now,
      bots: [botEng, botRes, botPerfDraft],
      botDecisions: decisions,
      threadAssignments: assignments,
      works,
      spaces,
      conversations: [
        { id: CONV_MIG, title: "迁移跑到 119 就挂了", spaceId: SPACE_SILAN },
        { id: CONV_PERF, title: "找个人盯性能回归", spaceId: SPACE_SILAN },
      ],
      notes: [
        { id: NOTE_ESP, title: "墨水屏局部刷新驱动", spaceId: SPACE_ESP },
        { id: NOTE_HW, title: "11 月第 4 周 AI 硬件竞品拆解", spaceId: SPACE_HW },
      ],
      memoryEntries: [{ status: "candidate" }, { status: "active" }, { status: "candidate" }],
      spaceFilter: { kind: "all" },
    });

    expect(allView.stats).toEqual({
      totalCount: 5,
      urgentApprovalCount: 1,
      proposalAndAskCount: 2,
      acceptanceCount: 2,
    });
    expect(allView.visibleCards.map((c) => c.category)).toEqual([
      "approve",
      "propose",
      "ask",
      "accept",
      "accept",
    ]);

    // Check urgent delete card extracted files + Allow delete CTA + shortcut hints (never Esc)
    const approveCard = allView.visibleCards[0]!;
    expect(approveCard.urgent).toBe(true);
    expect(approveCard.fileChips).toEqual(["115_seed_demo.ts", "116_tmp_idx.ts", "117_legacy.ts"]);
    expect(approveCard.actions.map((a) => [a.labelKind, a.shortcutHint])).toEqual([
      ["deny", "reject"],
      ["allowDelete", "enter"],
    ]);
    expect(resolveSilanInboxCardShortcutButtons(approveCard)).toMatchObject({
      primary: { id: "approve", labelKind: "allowDelete" },
      reject: { id: "deny", labelKind: "deny" },
    });

    // Proposal card binds Enter to accept and D/Backspace to dismiss (not edit)
    const proposeCard = allView.visibleCards[1]!;
    expect(resolveSilanInboxCardShortcutButtons(proposeCard)).toMatchObject({
      primary: { id: "accept", labelKind: "acceptProposal" },
      reject: { id: "dismiss", labelKind: "dismissProposal" },
    });

    // Check ask card extracted binary choices + matched note link
    const askCard = allView.visibleCards[2]!;
    expect(askCard.sourceLink).toEqual({
      kind: "note",
      pageId: NOTE_ESP,
      title: "墨水屏局部刷新驱动",
      style: "compareNote",
    });
    expect(askCard.actions.map((a) => a.customLabel)).toEqual(["先做 SSD1680", "先做 UC8151D"]);

    // Check code branch acceptance test summary + diff summary + branch chip + honest actions (no fake merge / bare thread jump)
    const codeAccept = allView.visibleCards[3]!;
    expect(codeAccept.branchChip).toBe("silan/mig-118");
    expect(codeAccept.headerRightMeta).toEqual({
      kind: "testSummary",
      passed: 42,
      total: 42,
      diffSummary: "+84 −19",
    });
    expect(codeAccept.sourceLink?.kind).toBe("workDiff");
    expect(
      codeAccept.actions.map((a) => ({
        id: a.id,
        labelKind: a.labelKind,
        shortcutHint: a.shortcutHint,
        mutationKind: a.mutation.kind,
        workAction: a.mutation.kind === "workDecision" ? a.mutation.action : null,
      })),
    ).toEqual([
      {
        id: "reject",
        labelKind: "returnForChanges",
        shortcutHint: "reject",
        mutationKind: "workDecision",
        workAction: "reject",
      },
      {
        id: "accept",
        labelKind: "acceptChanges",
        shortcutHint: "enter",
        mutationKind: "workDecision",
        workAction: "accept",
      },
    ]);

    // Check note acceptance matched note page link
    const noteAccept = allView.visibleCards[4]!;
    expect(noteAccept.sourceLink).toEqual({
      kind: "note",
      pageId: NOTE_HW,
      title: "11 月第 4 周 AI 硬件竞品拆解",
      style: "openInNotes",
    });

    // Completed today & unconfirmed guesses
    expect(allView.completedTodayCount).toBe(1);
    expect(allView.candidateGuessCount).toBe(2);

    // Filter by `SPACE_SILAN` -> 3 items (1 approve, 1 propose, 1 accept)
    const silanSpaceView = projectSilanInboxView({
      now,
      bots: [botEng, botRes, botPerfDraft],
      botDecisions: decisions,
      threadAssignments: assignments,
      works,
      spaces,
      spaceFilter: { kind: "space", spaceId: SPACE_SILAN },
    });
    expect(silanSpaceView.activeSpaceTitle).toBe("Silan 1 公开发布");
    expect(silanSpaceView.stats).toEqual({
      totalCount: 3,
      urgentApprovalCount: 1,
      proposalAndAskCount: 1,
      acceptanceCount: 1,
    });
    expect(silanSpaceView.spaceChips.map((chip) => [chip.filterValue, chip.count])).toEqual([
      ["all", 5],
      [SPACE_SILAN, 3],
      [SPACE_ESP, 1],
      [SPACE_HW, 1],
      ["other", 0],
    ]);
  });

  it("maps inbox keyboard navigation and decisions without letting Escape decide a card", () => {
    const base = {
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      isComposing: false,
      defaultPrevented: false,
      onTextInput: false,
      onInteractiveChild: false,
      hasSelectedCard: true,
      canPrimary: true,
      canReject: true,
      cardCount: 3,
    };

    // Escape only clears an active selection and never rejects/decides a card
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "Escape" })).toBe("clearSelection");
    expect(
      resolveSilanInboxKeyboardAction({ ...base, key: "Escape", hasSelectedCard: false }),
    ).toBeNull();

    // J / K and ArrowDown / ArrowUp move selection
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "j" })).toBe("selectNext");
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "J" })).toBe("selectNext");
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "ArrowDown" })).toBe("selectNext");
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "k" })).toBe("selectPrev");
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "K" })).toBe("selectPrev");
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "ArrowUp" })).toBe("selectPrev");
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "j", cardCount: 0 })).toBeNull();

    // Decisions & single-key triage bind only to the selected card
    expect(resolveSilanInboxKeyboardAction({ ...base, key: " " })).toBe("togglePreview");
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "1" })).toBe("primary");
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "Enter" })).toBe("primary");
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "2" })).toBe("reject");
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "d" })).toBe("reject");
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "D" })).toBe("reject");
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "Backspace" })).toBe("reject");
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "h" })).toBe("snooze");
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "H" })).toBe("snooze");
    expect(
      resolveSilanInboxKeyboardAction({ ...base, key: "z", metaKey: true, canUndo: true }),
    ).toBe("undo");
    expect(
      resolveSilanInboxKeyboardAction({ ...base, key: "z", ctrlKey: true, canUndo: false }),
    ).toBeNull();
    expect(
      resolveSilanInboxKeyboardAction({ ...base, key: "Enter", hasSelectedCard: false }),
    ).toBeNull();
    expect(
      resolveSilanInboxKeyboardAction({ ...base, key: "1", hasSelectedCard: false }),
    ).toBeNull();
    expect(
      resolveSilanInboxKeyboardAction({ ...base, key: " ", hasSelectedCard: false }),
    ).toBeNull();
    expect(
      resolveSilanInboxKeyboardAction({ ...base, key: "d", hasSelectedCard: false }),
    ).toBeNull();
    expect(
      resolveSilanInboxKeyboardAction({ ...base, key: "Backspace", hasSelectedCard: false }),
    ).toBeNull();
    expect(
      resolveSilanInboxKeyboardAction({ ...base, key: "Enter", canPrimary: false }),
    ).toBeNull();
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "d", canReject: false })).toBeNull();

    // Respects WorkApproval guard semantics: IME, modifiers, text inputs, defaultPrevented, interactive child on Enter
    expect(
      resolveSilanInboxKeyboardAction({ ...base, key: "Enter", isComposing: true }),
    ).toBeNull();
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "d", isComposing: true })).toBeNull();
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "j", metaKey: true })).toBeNull();
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "d", ctrlKey: true })).toBeNull();
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "Backspace", altKey: true })).toBeNull();
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "D", shiftKey: true })).toBeNull();
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "j", onTextInput: true })).toBeNull();
    expect(resolveSilanInboxKeyboardAction({ ...base, key: "d", onTextInput: true })).toBeNull();
    expect(
      resolveSilanInboxKeyboardAction({ ...base, key: "Enter", defaultPrevented: true }),
    ).toBeNull();
    expect(
      resolveSilanInboxKeyboardAction({ ...base, key: "Enter", onInteractiveChild: true }),
    ).toBeNull();
    for (const key of [
      "1",
      "2",
      " ",
      "h",
      "d",
      "D",
      "Backspace",
      "j",
      "J",
      "k",
      "K",
      "ArrowDown",
      "ArrowUp",
      "Escape",
    ]) {
      expect(
        resolveSilanInboxKeyboardAction({ ...base, key, onInteractiveChild: true }),
        `interactive child should guard ${key}`,
      ).toBeNull();
    }

    // Selection stepping clamps at ends
    const keys = ["a", "b", "c"];
    expect(stepSilanInboxSelection(keys, null, "next")).toBe("a");
    expect(stepSilanInboxSelection(keys, null, "prev")).toBe("c");
    expect(stepSilanInboxSelection(keys, "a", "next")).toBe("b");
    expect(stepSilanInboxSelection(keys, "c", "next")).toBe("c");
    expect(stepSilanInboxSelection(keys, "b", "prev")).toBe("a");
    expect(stepSilanInboxSelection(keys, "a", "prev")).toBe("a");
    expect(stepSilanInboxSelection([], null, "next")).toBeNull();
  });

  it("excludes parent-consumed child work and child bot completions from completedTodayCount while preserving user-needed cards", () => {
    const now = new Date("2026-11-25T14:30:00.000Z");
    const botHelper = makeBot({
      id: SilanBotId.make("bot-helper-inbox"),
      name: "助手",
    });
    const parentThreadId = ThreadId.make("th-lead-parent");
    const childDoneThreadId = ThreadId.make("th-child-done");
    const childWaitingThreadId = ThreadId.make("th-child-approval");
    const topDoneThreadId = ThreadId.make("th-top-done");

    const assignments: SilanBotThreadAssignment[] = [
      {
        threadId: childDoneThreadId,
        botId: botHelper.id,
        spaceId: SPACE_SILAN,
        projectId: PROJ_SILAN,
        roleInTask: "helper",
        parentThreadId,
        delegationDepth: 1,
        effectiveAccess: "readOnly",
        workId: null,
        groupId: null,
        conversationId: null,
        headline: "子任务已完成",
        createdAt: "2026-11-25T13:00:00.000Z",
        updatedAt: "2026-11-25T13:10:00.000Z",
      },
      {
        threadId: childWaitingThreadId,
        botId: botHelper.id,
        spaceId: SPACE_SILAN,
        projectId: PROJ_SILAN,
        roleInTask: "helper",
        parentThreadId,
        delegationDepth: 1,
        effectiveAccess: "workspaceWrite",
        workId: null,
        groupId: null,
        conversationId: null,
        headline: "子任务等待审批",
        createdAt: "2026-11-25T13:20:00.000Z",
        updatedAt: "2026-11-25T13:25:00.000Z",
      },
      {
        threadId: topDoneThreadId,
        botId: botHelper.id,
        spaceId: SPACE_SILAN,
        projectId: PROJ_SILAN,
        roleInTask: "lead",
        parentThreadId: null,
        delegationDepth: 0,
        effectiveAccess: "workspaceWrite",
        workId: null,
        groupId: null,
        conversationId: null,
        headline: "顶层任务已完成",
        createdAt: "2026-11-25T12:00:00.000Z",
        updatedAt: "2026-11-25T12:30:00.000Z",
      },
    ];

    const makeDoneThread = (id: ThreadId, title: string, pendingApproval = false) => ({
      id,
      title,
      environmentId: ENV_ID,
      deletedAt: null,
      archivedAt: null,
      settledAt: null,
      settledOverride: null,
      snoozedAt: null,
      snoozedUntil: null,
      lastVisitedAt: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
      interactionMode: "default" as const,
      hasActionableProposedPlan: false,
      hasPendingApprovals: pendingApproval,
      hasPendingUserInput: false,
      pendingUserInputAt: pendingApproval ? "2026-11-25T13:25:00.000Z" : null,
      pendingSubagentRequest: null,
      pendingGuestMessageCount: 0,
      latestUserMessageAt: "2026-11-25T13:00:00.000Z",
      latestRun: pendingApproval
        ? null
        : {
            runId: "run-1" as never,
            status: "completed" as const,
            requestedAt: "2026-11-25T13:00:00.000Z",
            startedAt: "2026-11-25T13:00:00.000Z",
            completedAt: "2026-11-25T13:10:00.000Z",
            assistantMessageId: null,
          },
      runtime: null,
    });

    const consumedWork: SilanWork = {
      id: SilanWorkId.make("55".repeat(16)),
      conversationId: CONV_MIG,
      environmentId: ENV_ID,
      principalId: PRINCIPAL_ID,
      ownerScope: OWNER_SCOPE,
      title: "Consumed work",
      goal: "Check logs",
      categories: ["read"],
      budget: 2,
      inputs: [],
      executor: { kind: "t3Provider" },
      resource: { kind: "sandboxDirectory", directory: "/tmp/sb" },
      expiresAt: "2026-11-26T00:00:00.000Z",
      status: "completed",
      revision: SilanRevision.make(2),
      delegation: {
        attempt: 1,
        threadId: ThreadId.make("th-work-consumed"),
        sourceRunId: SilanRunId.make("a4".repeat(16)),
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.5",
        status: "executed",
        requestedAt: "2026-11-25T13:00:00.000Z",
        finishedAt: "2026-11-25T13:10:00.000Z",
        consumedAt: "2026-11-25T13:12:00.000Z",
        events: [],
        result: {
          status: "executed",
          files: [],
          filesTruncated: false,
          finalMessage: "Logs inspected",
          checkpoint: null,
          experience: {
            experienceId: SilanExperienceId.make("e4".repeat(16)),
            experienceRevision: SilanRevision.make(1),
          },
        },
      },
    };

    // Unrelated conversation activity after finishedAt WITHOUT consumedAt must NOT suppress.
    const { consumedAt: _dropped, ...baseUnconsumedDelegation } = consumedWork.delegation!;
    const unconsumedWorkClean: SilanWork = {
      ...consumedWork,
      id: SilanWorkId.make("66".repeat(16)),
      title: "Unconsumed work",
      delegation: {
        ...baseUnconsumedDelegation,
        threadId: ThreadId.make("th-work-unconsumed"),
      },
    };

    const view = projectSilanInboxView({
      now,
      bots: [botHelper],
      threadAssignments: assignments,
      works: [consumedWork, unconsumedWorkClean],
      threads: [
        makeDoneThread(childDoneThreadId, "子任务已完成"),
        makeDoneThread(childWaitingThreadId, "子任务等待审批", true),
        makeDoneThread(topDoneThreadId, "顶层任务已完成"),
      ],
      conversations: [
        {
          id: CONV_MIG,
          title: "迁移跑到 119 就挂了",
          spaceId: SPACE_SILAN,
        },
      ],
      spaceFilter: { kind: "all" },
    });

    // topDoneThread + unconsumedWorkClean count (2); childDoneThread and consumedWork are suppressed.
    expect(view.completedTodayCount).toBe(2);
    // Child Bot waiting for approval still produces an urgent approve card routed to its Silan Bot (never a bare T3 thread).
    expect(view.visibleCards.map((c) => [c.key, c.category])).toEqual([
      [`thread:${childWaitingThreadId}`, "approve"],
    ]);
    expect(view.visibleCards[0]?.sourceLink).toEqual({
      kind: "bot",
      botId: botHelper.id,
      title: botHelper.name,
    });
    expect(view.visibleCards[0]?.actions).toEqual([
      {
        id: "open-target",
        tone: "primary",
        labelKind: "openBot",
        mutation: { kind: "openBot", botId: botHelper.id },
      },
    ]);
  });

  it("projects pending credential requests as urgent inbox cards, skips expired/resolved rows, and filters by space", () => {
    const now = new Date("2026-12-06T12:00:00.000Z");
    const spaces = [makeSpace(SPACE_SILAN, "Silan 1 公开发布", PROJ_SILAN)];
    const botEng = makeBot({
      id: SilanBotId.make("bot-eng"),
      name: "工程师",
      avatar: { seed: "eng" },
    });
    const baseReq = {
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      conversationId: CONV_MIG,
      runId: SilanRunId.make("a8".repeat(16)),
      spaceId: SPACE_SILAN,
      serviceKind: "github" as const,
      suggestedName: "GitHub Deploy Token",
      suggestedEnvVar: "GITHUB_TOKEN",
      suggestedScope: "space" as const,
      saveMode: "vault" as const,
      url: null,
      credentialId: null,
      autoContinue: true,
      createdAt: IsoDateTime.make("2026-12-06T11:55:00.000Z"),
      resolvedAt: null,
    };
    const requests: ReadonlyArray<SilanCredentialRequestRecord> = [
      {
        ...baseReq,
        id: SilanCredentialRequestId.make("req_pending_active"),
        status: "pending",
        label: "GitHub Deploy Token",
        reason: "Need token to push release tag",
        origin: {
          kind: "botThread",
          threadId: ThreadId.make("th-cred"),
          turnItemId: TurnItemId.make("item-cred"),
          botId: botEng.id,
        },
        expiresAt: IsoDateTime.make("2026-12-07T11:55:00.000Z"),
      },
      {
        ...baseReq,
        id: SilanCredentialRequestId.make("req_pending_expired"),
        status: "pending",
        label: "Stale Token",
        reason: "Already expired",
        expiresAt: IsoDateTime.make("2026-12-06T10:00:00.000Z"),
      },
      {
        ...baseReq,
        id: SilanCredentialRequestId.make("req_already_saved"),
        status: "saved",
        label: "Saved Token",
        reason: "Done",
        expiresAt: null,
        resolvedAt: IsoDateTime.make("2026-12-06T11:56:00.000Z"),
      },
    ];

    const failedWork: SilanWork = {
      id: SilanWorkId.make("99".repeat(16)),
      conversationId: CONV_MIG,
      environmentId: ENV_ID,
      principalId: PRINCIPAL_ID,
      ownerScope: OWNER_SCOPE,
      spaceId: SPACE_SILAN,
      title: "Migrate sqlite indices",
      goal: "Run migration",
      categories: ["write"],
      budget: 3,
      inputs: [],
      executor: { kind: "t3Provider" },
      resource: { kind: "sandboxDirectory", directory: "/tmp/fail" },
      expiresAt: "2026-12-07T00:00:00.000Z",
      status: "approved",
      revision: SilanRevision.make(4),
      options: [{ id: "reasoningEffort", value: "high" }],
      delegation: {
        attempt: 1,
        threadId: ThreadId.make("th-fail-inb"),
        sourceRunId: SilanRunId.make("a9".repeat(16)),
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
        status: "failed",
        requestedAt: "2026-12-06T11:30:00.000Z",
        finishedAt: "2026-12-06T11:40:00.000Z",
        events: [],
      },
    };

    const view = projectSilanInboxView({
      now,
      bots: [botEng],
      spaces,
      works: [failedWork],
      credentialRequests: requests,
      conversations: [{ id: CONV_MIG, title: "发布流水线", spaceId: SPACE_SILAN }],
      spaceFilter: { kind: "space", spaceId: SPACE_SILAN },
    });

    expect(view.stats.urgentApprovalCount).toBe(2);
    expect(view.visibleCards).toHaveLength(2);
    expect(view.visibleCards[0]).toMatchObject({
      key: "credential-request:req_pending_active",
      category: "credential",
      urgent: true,
      title: "GitHub Deploy Token",
      actor: { kind: "bot", botId: botEng.id, name: "工程师" },
      space: { spaceId: SPACE_SILAN, title: "Silan 1 公开发布", sealState: "wait" },
    });
    expect(view.visibleCards[0]?.credentialRequest?.id).toBe("req_pending_active");
    expect(view.visibleCards[1]).toMatchObject({
      key: `work:${failedWork.id}`,
      category: "approve",
      urgent: true,
      isFailedWork: true,
      sourceLink: { kind: "conversation", conversationId: CONV_MIG, title: "发布流水线" },
    });
    expect(view.visibleCards[1]?.actions[1]?.mutation).toMatchObject({
      kind: "workRetry",
      workId: failedWork.id,
      options: [{ id: "reasoningEffort", value: "high" }],
    });
  });
});
