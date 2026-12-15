import { EnvironmentId, ProjectId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import {
  SilanBotDecisionId,
  SilanBotGroupId,
  SilanBotId,
  type SilanBotRosterEntry,
  type SilanBotThreadAssignment,
  type SilanGetBotRosterResult,
} from "@t3tools/contracts/silan/bots";
import {
  SilanConversationTitle,
  SilanMessageId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
  SilanSpaceMountId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { SilanNoteBlockId, type SilanNoteBlockData } from "@t3tools/contracts/silan/notes";
import { SilanSpaceGoal, type SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { describe, expect, it } from "vite-plus/test";

import {
  CREATE_GROUP_FORM_SECTION_ORDER,
  INITIAL_BOT_STREAM_OVERLAY,
  applyBotStreamOverlayToRoster,
  applyGroupAtMention,
  applyPrimaryBotSpaceSelection,
  botPermissionTierToGovernancePatch,
  buildBotInstructionsUpdateChange,
  buildGroupSilanRunRequest,
  buildGroupSilanTimelineEntries,
  buildMixedMergedGroupQueuePayload,
  buildSkillNoteBlockDeleteMutation,
  buildSkillNoteBlockEditMutation,
  clearBotDetailDialogSearch,
  clearBotGroupSearchOverlay,
  deriveBotAvatarRingState,
  detectGroupAtTrigger,
  diagnoseBotRunnerAvailability,
  evaluateBotDraftRunOutcome,
  extractLeadingGroupMentionTarget,
  filterAddableGroupBots,
  filterCancelledServerQueueMessages,
  isInternalGroupSeedMessage,
  isTemporaryBotSpaceLocked,
  planGroupQueueMerge,
  planGroupSpaceSwitch,
  reduceBotStreamOverlay,
  resolveBotDetailDialogState,
  resolveBotDirectDispatchReadiness,
  resolveBotGroupOverlayState,
  resolveBotJoinedSpaces,
  resolveBotLaunchTarget,
  resolveBotPermissionTier,
  resolveCreateGroupDialogMode,
  resolveEffectiveBotRunner,
  resolveGroupBoundSpace,
  resolveGroupDispatchTarget,
  shouldGoBackOnBotsFlowCancel,
  shouldOpenCreateBotDialog,
  shouldSubmitBotSkillNoteKeyDown,
  shouldUseLightDirectBotChat,
  stripBotGuidancePrefix,
  summarizeGroupActiveWork,
  summarizeGroupMemberPresence,
  switchCreateBotTabDrafts,
  tokenizeGroupMentionText,
  validateBotDetailSearch,
  validateBotGroupSearch,
  validateBotsIndexSearch,
  validateCreateBotDraft,
} from "./botState.logic";

const ENV_ID = EnvironmentId.make("env-local");
const SCOPE_ID = SilanScopeId.make("owner");
const PROJECT_ID = ProjectId.make("proj-1");
const GROUP_ID = SilanBotGroupId.make("grp-1");
const BOT_A = SilanBotId.make("bot-a");
const BOT_B = SilanBotId.make("bot-b");
const THREAD_1 = ThreadId.make("thread-1");
const THREAD_2 = ThreadId.make("thread-2");

function makeBot(
  id: SilanBotId,
  name: string,
  overrides: Partial<SilanBotRosterEntry> = {},
): SilanBotRosterEntry {
  return {
    id,
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    revision: SilanRevision.make(1),
    name,
    avatar: { seed: "eng" },
    summary: "Backend and release checks",
    instructions: "",
    source: "ownerCreated",
    tenancy: "permanent",
    originText: null,
    leaveAt: null,
    lifecycle: "active",
    holds: [],
    reportsTo: { kind: "silan" },
    defaultRunner: { kind: "codingCli", instanceId: "codex" as never, model: "gpt-5.4" },
    budgetPolicy: { maxConsecutiveFailures: 3 },
    skillNoteId: null,
    categoryId: null,
    pinnedAt: null,
    sortOrder: 0,
    proposal: null,
    createdAt: "2026-11-24T00:00:00.000Z" as never,
    updatedAt: "2026-11-24T00:00:00.000Z" as never,
    activity: {
      state: "idle",
    },
    memberships: [],
    ...overrides,
  };
}

function makeAssignment(
  threadId: ThreadId,
  botId: SilanBotId,
  groupId: SilanBotGroupId | null = GROUP_ID,
): SilanBotThreadAssignment {
  return {
    threadId,
    botId,
    projectId: PROJECT_ID,
    roleInTask: "helper",
    parentThreadId: null,
    delegationDepth: 0,
    effectiveAccess: "workspaceWrite",
    workId: null,
    groupId,
    conversationId: null,
    headline: "Check migration safety",
    createdAt: "2026-11-24T00:00:00.000Z" as never,
    updatedAt: "2026-11-24T00:00:00.000Z" as never,
  };
}

describe("botState.logic", () => {
  it("counts active group tasks across Bot live activity and running T3 thread shells", () => {
    const botA = makeBot(BOT_A, "阿匠", {
      activity: {
        state: "working",
        threadId: THREAD_1,
        headline: "Refactoring migrations",
      },
    });
    const botB = makeBot(BOT_B, "审校", {
      activity: {
        state: "idle",
      },
    });
    const botsById = new Map([
      [BOT_A, botA],
      [BOT_B, botB],
    ]);

    const summary = summarizeGroupActiveWork({
      groupId: GROUP_ID,
      threadAssignments: [
        makeAssignment(THREAD_1, BOT_A, GROUP_ID),
        makeAssignment(THREAD_2, BOT_B, GROUP_ID),
      ],
      botsById,
      runningThreadIds: new Set([THREAD_2]),
    });

    expect(summary.activeCount).toBe(2);
    expect(summary.primaryBotName).toBe("阿匠");
    expect(summary.activeBotIds).toEqual([BOT_A, BOT_B]);
  });

  it("maps manual vs failure holds onto distinct avatar ring states", () => {
    expect(
      deriveBotAvatarRingState(
        makeBot(BOT_A, "阿匠", {
          lifecycle: "paused",
          holds: [{ reason: "manual", at: "2026-11-24T00:00:00.000Z" as never }],
        }),
      ),
    ).toBe("paused");
    expect(
      deriveBotAvatarRingState(
        makeBot(BOT_A, "阿匠", {
          lifecycle: "paused",
          holds: [{ reason: "consecutiveFailures", at: "2026-11-24T00:00:00.000Z" as never }],
        }),
      ),
    ).toBe("failed");
  });

  it("overlays botActivityChanged and pendingDecisions onto roster in memory", () => {
    const roster: SilanGetBotRosterResult = {
      bots: [makeBot(BOT_A, "阿匠")],
      categories: [],
      groups: [],
      projectGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 5,
    };

    const decisionId = SilanBotDecisionId.make("dec-1");
    const overlay = reduceBotStreamOverlay(INITIAL_BOT_STREAM_OVERLAY, {
      type: "botActivityChanged",
      environmentId: ENV_ID,
      ownerScope: SCOPE_ID,
      sequence: 6,
      botId: BOT_A,
      activity: {
        state: "needsYou",
        threadId: THREAD_1,
        pendingDecisionId: decisionId,
        headline: "Needs git push confirmation",
      },
      pendingDecision: {
        id: decisionId,
        environmentId: ENV_ID,
        ownerScope: SCOPE_ID,
        botId: BOT_A,
        projectId: PROJECT_ID,
        threadId: THREAD_1,
        workId: null,
        runtimeRequestId: RuntimeRequestId.make("req-1"),
        kind: "boundary",
        prompt: "Push release tag",
        verdict: "pendingUser",
        reason: null,
        canUndo: false,
        createdAt: "2026-11-24T00:02:00.000Z" as never,
        decidedAt: null,
      },
    });

    const merged = applyBotStreamOverlayToRoster(roster, overlay);
    expect(merged.bots[0]?.activity.state).toBe("needsYou");
    expect(merged.pendingDecisions).toHaveLength(1);
    expect(merged.pendingDecisions[0]?.id).toBe(decisionId);
  });

  it("validates route search objects and create-bot drafts cleanly", () => {
    expect(validateBotsIndexSearch({ flow: "create", withBotId: "bot-1", bogus: 123 })).toEqual({
      flow: "create",
      withBotId: "bot-1",
    });
    expect(validateBotDetailSearch({ tab: "skills", dialog: "keep" })).toEqual({
      tab: "skills",
      dialog: "keep",
    });
    expect(validateBotDetailSearch({ tab: "skills", dialog: "assign" })).toEqual({
      tab: "skills",
    });
    expect(validateBotGroupSearch({ panel: "manage", dialog: "dissolve" })).toEqual({
      panel: "manage",
      dialog: "dissolve",
    });
    expect(validateBotGroupSearch({ panel: "manage", dialog: "transferLead" })).toEqual({
      panel: "manage",
    });
    expect(resolveBotDetailDialogState({ dialog: "rename" }, null)).toBe("rename");
    expect(resolveBotDetailDialogState({ dialog: "assign" as never }, null)).toBeNull();
    expect(resolveBotDetailDialogState({}, "keep")).toBe("keep");
    expect(
      clearBotDetailDialogSearch({ environmentId: ENV_ID, tab: "skills", dialog: "rename" }),
    ).toEqual({
      environmentId: ENV_ID,
      tab: "skills",
    });
    expect(resolveBotGroupOverlayState({ panel: "manage" }, null)).toEqual({
      activeDialog: null,
      openManagePanel: true,
    });
    expect(
      resolveBotGroupOverlayState({ panel: "manage", dialog: "transferLead" as never }, null),
    ).toEqual({
      activeDialog: null,
      openManagePanel: true,
    });
    expect(resolveBotGroupOverlayState({ panel: "manage", dialog: "rename" }, null)).toEqual({
      activeDialog: "rename",
      openManagePanel: false,
    });
    expect(resolveBotGroupOverlayState({ panel: "manage", dialog: "addMember" }, null)).toEqual({
      activeDialog: "addMember",
      openManagePanel: false,
    });
    expect(resolveBotGroupOverlayState({}, "dissolve")).toEqual({
      activeDialog: "dissolve",
      openManagePanel: false,
    });
    expect(
      clearBotGroupSearchOverlay(
        { environmentId: ENV_ID, panel: "manage", dialog: "rename" },
        "dialog",
      ),
    ).toEqual({ environmentId: ENV_ID });
    expect(clearBotGroupSearchOverlay({ environmentId: ENV_ID, panel: "manage" }, "panel")).toEqual(
      { environmentId: ENV_ID },
    );
    expect(shouldOpenCreateBotDialog({}, { id: BOT_A })).toBe(true);
    expect(shouldOpenCreateBotDialog({}, null)).toBe(false);
    expect(shouldOpenCreateBotDialog({ flow: "create" }, null)).toBe(true);
    expect(
      shouldGoBackOnBotsFlowCancel({
        mountedWithFlow: true,
        canGoBack: true,
        dismissedByCompletion: false,
      }),
    ).toBe(true);
    expect(
      shouldGoBackOnBotsFlowCancel({
        mountedWithFlow: false,
        canGoBack: true,
        dismissedByCompletion: false,
      }),
    ).toBe(false);
    expect(
      shouldGoBackOnBotsFlowCancel({
        mountedWithFlow: true,
        canGoBack: true,
        dismissedByCompletion: true,
      }),
    ).toBe(false);
    const msgId = SilanMessageId.make("msg-1");
    expect(evaluateBotDraftRunOutcome(new Map())).toEqual({ status: "pending" });
    expect(
      evaluateBotDraftRunOutcome(
        new Map([
          [
            msgId,
            {
              id: SilanRunId.make("run-1"),
              inputMessageId: msgId,
              status: "failed",
              failure: "modelFailed",
              materialNames: [],
            },
          ],
        ]),
      ),
    ).toEqual({ status: "failed", failure: "modelFailed" });
    expect(
      evaluateBotDraftRunOutcome(
        new Map([
          [
            msgId,
            {
              id: SilanRunId.make("run-2"),
              inputMessageId: msgId,
              status: "interrupted",
              failure: null,
              materialNames: [],
            },
          ],
        ]),
      ),
    ).toEqual({ status: "failed", failure: "interrupted" });
    expect(
      evaluateBotDraftRunOutcome(
        new Map([
          [
            msgId,
            {
              id: SilanRunId.make("run-3"),
              inputMessageId: msgId,
              status: "completed",
              failure: null,
              materialNames: [],
            },
          ],
        ]),
      ),
    ).toEqual({ status: "completed" });
    const msgId2 = SilanMessageId.make("msg-2");
    expect(
      evaluateBotDraftRunOutcome(
        new Map([
          [
            msgId,
            {
              id: SilanRunId.make("run-3"),
              inputMessageId: msgId,
              status: "completed",
              failure: null,
              materialNames: [],
            },
          ],
          [
            msgId2,
            {
              id: SilanRunId.make("run-4"),
              inputMessageId: msgId2,
              status: "running",
              failure: null,
              materialNames: [],
            },
          ],
        ]),
      ),
    ).toEqual({ status: "pending" });
    expect(shouldSubmitBotSkillNoteKeyDown({ key: "Enter", isComposing: false, keyCode: 13 })).toBe(
      true,
    );
    expect(shouldSubmitBotSkillNoteKeyDown({ key: "Enter", isComposing: true, keyCode: 13 })).toBe(
      false,
    );
    expect(
      shouldSubmitBotSkillNoteKeyDown({ key: "Enter", isComposing: false, keyCode: 229 }),
    ).toBe(false);
    expect(
      shouldSubmitBotSkillNoteKeyDown({
        key: "Enter",
        shiftKey: true,
        isComposing: false,
        keyCode: 13,
      }),
    ).toBe(false);
    const blankDraft = {
      avatarSeed: "eng",
      name: "My Custom Bot",
      summary: "Reviews release checklists",
      instructions: "Check changelog first.",
      runner: null,
      tenancy: "permanent" as const,
      tier2Open: true,
      tier3Open: false,
    };
    const templateDraft = {
      avatarSeed: "qa",
      name: "QA Template Edited",
      summary: "Edited template summary",
      instructions: "Run smoke checks.",
      runner: null,
      tenancy: "permanent" as const,
      tier2Open: false,
      tier3Open: true,
    };
    const toTemplate = switchCreateBotTabDrafts({
      currentMode: "blank",
      nextMode: "template",
      currentDraft: blankDraft,
      savedDrafts: {},
    });
    expect(toTemplate.restoredDraft).toBeNull();
    expect(toTemplate.nextSavedDrafts.blank).toEqual(blankDraft);
    const backToBlank = switchCreateBotTabDrafts({
      currentMode: "template",
      nextMode: "blank",
      currentDraft: templateDraft,
      savedDrafts: toTemplate.nextSavedDrafts,
    });
    expect(backToBlank.restoredDraft).toEqual(blankDraft);
    expect(backToBlank.nextSavedDrafts.template).toEqual(templateDraft);
    expect(
      validateCreateBotDraft({
        name: "阿匠",
        summary: "专门盯迁移",
        instanceId: "t3code_no_provider",
        model: "",
      }),
    ).toBe("missingRunner");
    expect(
      stripBotGuidancePrefix(
        "[Silan Bot Context: 临时排查员 (helper)]\n\nSpecialty: 核查迁移\n\nTask / message:\n核查 118_SilanBots 迁移向下兼容",
      ),
    ).toBe("核查 118_SilanBots 迁移向下兼容");
    expect(stripBotGuidancePrefix("普通用户跟进补充说明")).toBe("普通用户跟进补充说明");
  });

  it("resolves Space memberships (mounted + 0-mount research spaces), launch targets, and temporary space lock", () => {
    const spaceMountedId = SilanSpaceId.make("space-silan");
    const spaceResearchId = SilanSpaceId.make("space-research");
    const mountId = SilanSpaceMountId.make("mount-eremion");
    const now = "2026-11-25T00:00:00.000Z";

    const spaces: ReadonlyArray<SilanSpaceEntry> = [
      {
        id: spaceMountedId,
        environmentId: ENV_ID,
        ownerScope: SCOPE_ID,
        authorPrincipalId: SilanPrincipalId.make("owner"),
        revision: SilanRevision.make(1),
        title: SilanConversationTitle.make("Silan 1 公开发布"),
        goal: SilanSpaceGoal.make("Ship Silan 1"),
        progressSummary: null,
        blocker: null,
        nextStep: null,
        origin: "userStated",
        status: "active",
        adopted: true,
        originConversationId: null,
        source: null,
        createdAt: now,
        updatedAt: now,
        mounts: [
          {
            id: mountId,
            environmentId: ENV_ID,
            ownerScope: SCOPE_ID,
            spaceId: spaceMountedId,
            revision: SilanRevision.make(1),
            kind: "project",
            projectId: PROJECT_ID,
            label: null,
            isDefault: true,
            sortOrder: 0,
            repoTitle: "eremion",
            workspaceRoot: "/workspace/eremion",
            status: "ready",
            missing: false,
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
      {
        id: spaceResearchId,
        environmentId: ENV_ID,
        ownerScope: SCOPE_ID,
        authorPrincipalId: SilanPrincipalId.make("owner"),
        revision: SilanRevision.make(1),
        title: SilanConversationTitle.make("AI 硬件周报与竞品研究"),
        goal: SilanSpaceGoal.make("Weekly hardware teardown"),
        progressSummary: null,
        blocker: null,
        nextStep: null,
        origin: "userStated",
        status: "active",
        adopted: true,
        originConversationId: null,
        source: null,
        createdAt: now,
        updatedAt: now,
        mounts: [],
      },
    ];

    const bot = makeBot(BOT_A, "工程师", {
      spaceMemberships: [
        {
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          spaceId: spaceResearchId,
          botId: BOT_A,
          revision: SilanRevision.make(1),
          role: "member",
          access: "workspaceWrite",
          whoCanAssign: "silanOnly",
          maxHelpers: 0,
          allowedActions: [],
          grantedBy: "user",
          createdAt: now,
          updatedAt: now,
        },
        {
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          spaceId: spaceMountedId,
          botId: BOT_A,
          revision: SilanRevision.make(1),
          role: "reviewer",
          access: "readOnly",
          whoCanAssign: "spaceLead",
          maxHelpers: 0,
          allowedActions: [],
          grantedBy: "user",
          createdAt: now,
          updatedAt: now,
        },
      ],
    });

    const joined = resolveBotJoinedSpaces(bot, spaces);
    expect(joined).toHaveLength(2);
    expect(joined[0]).toMatchObject({
      spaceId: spaceResearchId,
      monogram: "硬",
      isPureResearch: true,
      primaryMountTitle: null,
      role: "member",
      whoCanAssign: "silanOnly",
    });
    expect(joined[1]).toMatchObject({
      spaceId: spaceMountedId,
      monogram: "公",
      isPureResearch: false,
      primaryMountTitle: "eremion",
      role: "reviewer",
      access: "readOnly",
      whoCanAssign: "spaceLead",
    });

    // Launch target skips 0-mount research space by default and picks the mounted joined space,
    // while explicitly selecting the 0-mount space reports `pureResearchOnly`.
    expect(resolveBotLaunchTarget({ bot, spaces })).toEqual({
      kind: "spaceMount",
      spaceId: spaceMountedId,
      mountId,
      projectId: PROJECT_ID,
      spaceTitle: "Silan 1 公开发布",
      mountTitle: "eremion",
      alreadyMember: true,
    });
    expect(resolveBotLaunchTarget({ bot, spaces, preferredSpaceId: spaceResearchId })).toEqual({
      kind: "pureResearchOnly",
      spaceId: spaceResearchId,
      spaceTitle: "AI 硬件周报与竞品研究",
    });

    const tempBound = makeBot(BOT_B, "临时帮手", {
      tenancy: "temporary",
      spaceId: spaceResearchId,
      spaceMemberships: [joined[0]! as never],
    });
    expect(isTemporaryBotSpaceLocked(tempBound)).toBe(true);
    expect(isTemporaryBotSpaceLocked(bot)).toBe(false);

    // Group Space resolution, dispatch target, space switch plan, presence, and @mention helpers
    expect(resolveGroupBoundSpace({ spaceId: spaceMountedId }, spaces)?.space.id).toBe(
      spaceMountedId,
    );
    expect(resolveGroupBoundSpace({ spaceId: null }, spaces)).toBeNull();
    const conflictBotsById = new Map<SilanBotId, SilanBotRosterEntry>([
      [BOT_A, bot],
      [BOT_B, tempBound],
    ]);
    expect(
      planGroupSpaceSwitch({
        group: {
          spaceId: spaceResearchId,
          lead: { kind: "bot", botId: BOT_B },
          members: [
            { botId: BOT_A, role: "helper" },
            { botId: BOT_B, role: "reviewer" },
          ],
        },
        botsById: conflictBotsById,
        nextSpaceId: spaceMountedId,
      }),
    ).toEqual({
      kind: "conflict",
      nextSpaceId: spaceMountedId,
      conflictingBots: [{ bot: tempBound, lockedSpaceId: spaceResearchId }],
      canRemoveConflictingBots: true,
      remainingMembers: [{ botId: BOT_A, role: "helper" }],
      replacementLead: { kind: "silan" },
    });
    expect(
      planGroupSpaceSwitch({
        group: {
          spaceId: spaceResearchId,
          lead: { kind: "silan" },
          members: [{ botId: BOT_B, role: "helper" }],
        },
        botsById: conflictBotsById,
        nextSpaceId: null,
      }),
    ).toMatchObject({
      kind: "conflict",
      nextSpaceId: null,
      canRemoveConflictingBots: false,
      remainingMembers: [],
      replacementLead: undefined,
    });
    expect(
      resolveGroupDispatchTarget({ group: { spaceId: spaceMountedId, projectId: null }, spaces }),
    ).toEqual({
      kind: "spaceMount",
      spaceId: spaceMountedId,
      mountId,
      projectId: PROJECT_ID,
      spaceTitle: "Silan 1 公开发布",
    });
    expect(
      resolveGroupDispatchTarget({ group: { spaceId: spaceResearchId, projectId: null }, spaces }),
    ).toEqual({
      kind: "pureResearchSpace",
      spaceId: spaceResearchId,
      spaceTitle: "AI 硬件周报与竞品研究",
    });
    expect(
      resolveGroupDispatchTarget({ group: { spaceId: null, projectId: null }, spaces }),
    ).toEqual({
      kind: "discussionOnly",
    });

    const qaBot = makeBot(BOT_B, "测试", {
      activity: { state: "needsYou", headline: "等你拍板" },
    });
    const engWorking = makeBot(BOT_A, "工程师", {
      activity: { state: "working", threadId: THREAD_1, headline: "正在跑回归" },
    });
    const botsById = new Map([
      [BOT_A, engWorking],
      [BOT_B, qaBot],
    ]);
    const presence = summarizeGroupMemberPresence({
      group: {
        id: GROUP_ID,
        members: [
          { botId: BOT_A, role: "helper" },
          { botId: BOT_B, role: "reviewer" },
        ],
      },
      botsById,
      threadAssignments: [makeAssignment(THREAD_1, BOT_A, GROUP_ID)],
    });
    expect(presence.workingCount).toBe(1);
    expect(presence.waitingCount).toBe(1);
    expect(presence.spaceTileState).toBe("working");

    const trigger = detectGroupAtTrigger("顺手让 @工", 6);
    expect(trigger).toEqual({ startIndex: 4, endIndex: 6, query: "工" });
    expect(applyGroupAtMention("顺手让 @工 改 120", trigger!, "工程师")).toEqual({
      nextText: "顺手让 @工程师 改 120",
      nextCaretOffset: 9,
    });
    expect(
      extractLeadingGroupMentionTarget(
        "@工程师 顺手补 120 回滚",
        {
          lead: { kind: "silan" },
          members: [
            { botId: BOT_A, role: "helper" },
            { botId: BOT_B, role: "reviewer" },
          ],
        },
        botsById,
      ),
    ).toEqual({ kind: "bot", botId: BOT_A });
    expect(
      tokenizeGroupMentionText("@测试 谢了，我让 @工程师 补上。", ["测试", "工程师", "Silan"]),
    ).toEqual([
      { kind: "mention", value: "@测试", offset: 0 },
      { kind: "text", value: " 谢了，我让 ", offset: 3 },
      { kind: "mention", value: "@工程师", offset: 10 },
      { kind: "text", value: " 补上。", offset: 14 },
    ]);
    expect(isInternalGroupSeedMessage("[Group: 迁移攻坚] Goal: 修好 118")).toBe(true);
    expect(isInternalGroupSeedMessage("@工程师 帮我看下")).toBe(false);

    // @Silan with or without a space routes to Silan even in a Bot-led group;
    // buildGroupSilanRunRequest always includes runRequest when configured.
    expect(
      extractLeadingGroupMentionTarget(
        "@Silan你好",
        { lead: { kind: "bot", botId: BOT_A }, members: [{ botId: BOT_A, role: "helper" }] },
        botsById,
      ),
    ).toEqual({ kind: "silan" });
    expect(buildGroupSilanRunRequest({ modelConfigured: true, overrides: {} })).toEqual({
      materials: [],
    });
    expect(
      buildGroupSilanRunRequest({
        modelConfigured: true,
        overrides: { model: "gemini-4-hydrogen", reasoningEffort: "low" },
      }),
    ).toEqual({
      materials: [],
      model: "gemini-4-hydrogen",
      reasoningEffort: "low",
    });
    expect(buildGroupSilanRunRequest({ modelConfigured: false, overrides: {} })).toBeUndefined();

    // Runner availability distinguishes unauthenticated, notInstalled, disabled, and ready states.
    expect(
      diagnoseBotRunnerAvailability(qaBot, [
        {
          instanceId: "codex" as never,
          driver: "codex",
          displayName: "Codex",
          enabled: true,
          installed: true,
          status: "warning",
          auth: { status: "unauthenticated" },
          models: [{ slug: "gpt-5.4", name: "GPT-5.4", isDefault: true, isCustom: false }],
        } as never,
      ]),
    ).toEqual({ kind: "unauthenticated", providerLabel: "Codex" });
    expect(
      diagnoseBotRunnerAvailability(qaBot, [
        {
          instanceId: "codex" as never,
          driver: "codex",
          displayName: "Codex",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
          models: [{ slug: "gpt-5.4", name: "GPT-5.4", isDefault: true, isCustom: false }],
        } as never,
      ]),
    ).toEqual({ kind: "ready", providerLabel: "Codex" });

    // Group Silan timeline: hides legacy seed bubbles, anchors merged replies after
    // consumed steering messages, and shows pending steering without duplicate runs.
    const timeline = buildGroupSilanTimelineEntries(
      [
        {
          id: "seed" as never,
          content: "【群：不知道】目标：不知道",
          createdAt: "2026-11-25T00:00:01.000Z",
        } as never,
        {
          id: "m1" as never,
          content: "@Silan 你好",
          createdAt: "2026-11-25T00:00:10.000Z",
        } as never,
        {
          id: "m2" as never,
          content: "大家好",
          steering: true,
          createdAt: "2026-11-25T00:00:15.000Z",
        } as never,
        {
          id: "m3" as never,
          content: "还在吗",
          createdAt: "2026-11-25T00:00:20.000Z",
        } as never,
        {
          id: "m4" as never,
          content: "排队消息",
          steering: true,
          createdAt: "2026-11-25T00:00:25.000Z",
        } as never,
      ],
      new Map([
        [
          "m1" as never,
          {
            id: "r1" as never,
            inputMessageId: "m1" as never,
            status: "completed",
            failure: null,
            materialNames: [],
          },
        ],
        [
          "m2" as never,
          {
            id: "r2" as never,
            inputMessageId: "m2" as never,
            status: "completed",
            failure: null,
            materialNames: [],
            steering: "consumed",
          },
        ],
        [
          "m3" as never,
          {
            id: "r3" as never,
            inputMessageId: "m3" as never,
            status: "running",
            failure: null,
            materialNames: [],
          },
        ],
        [
          "m4" as never,
          {
            id: "r4" as never,
            inputMessageId: "m4" as never,
            status: "queued",
            failure: null,
            materialNames: [],
            steering: "pending",
          },
        ],
      ]),
    );
    const orderedKeys = [...timeline].sort((a, b) => a.sortMs - b.sortMs).map((item) => item.key);
    expect(orderedKeys).toEqual(["u:m1", "u:m2", "a:r1", "u:m3", "a:r3", "u:m4", "s:m4"]);

    // Session-level temporary runner override precedence: group > conversation > bot default.
    const convId = "conv-override" as never;
    const defaultBot = makeBot(BOT_A, "质量核查员", {
      defaultRunner: { kind: "codingCli", instanceId: "codex" as never, model: "gpt-5" },
    });
    const claudeRunner = {
      kind: "codingCli" as const,
      instanceId: "claude" as never,
      model: "claude-sonnet-4-6",
    };
    const cursorRunner = {
      kind: "codingCli" as const,
      instanceId: "cursor" as never,
      model: "cursor-fast",
    };
    expect(
      resolveEffectiveBotRunner({
        bot: defaultBot,
        runnerOverrides: [],
        groupId: GROUP_ID,
        conversationId: convId,
      }),
    ).toEqual({
      runner: defaultBot.defaultRunner,
      isOverride: false,
      overrideScope: null,
    });
    expect(
      resolveEffectiveBotRunner({
        bot: defaultBot,
        runnerOverrides: [
          {
            scope: { kind: "conversation", conversationId: convId },
            botId: BOT_A,
            runner: claudeRunner,
            updatedAt: "2026-11-26T00:00:00.000Z",
          },
        ],
        groupId: GROUP_ID,
        conversationId: convId,
      }),
    ).toEqual({
      runner: claudeRunner,
      isOverride: true,
      overrideScope: { kind: "conversation", conversationId: convId },
    });
    expect(
      resolveEffectiveBotRunner({
        bot: defaultBot,
        runnerOverrides: [
          {
            scope: { kind: "conversation", conversationId: convId },
            botId: BOT_A,
            runner: claudeRunner,
            updatedAt: "2026-11-26T00:00:00.000Z",
          },
          {
            scope: { kind: "group", groupId: GROUP_ID },
            botId: BOT_A,
            runner: cursorRunner,
            updatedAt: "2026-11-26T00:01:00.000Z",
          },
        ],
        groupId: GROUP_ID,
        conversationId: convId,
      }),
    ).toEqual({
      runner: cursorRunner,
      isOverride: true,
      overrideScope: { kind: "group", groupId: GROUP_ID },
    });

    // Overriding an unauthenticated default runner with a ready provider diagnoses as ready.
    expect(
      diagnoseBotRunnerAvailability(
        defaultBot,
        [
          {
            instanceId: "codex" as never,
            driver: "codex" as never,
            displayName: "Codex",
            enabled: true,
            installed: true,
            status: "warning",
            auth: { status: "unauthenticated" },
            models: [{ slug: "gpt-5", name: "GPT-5", isDefault: true, isCustom: false }],
          } as never,
          {
            instanceId: "claude" as never,
            driver: "claude" as never,
            displayName: "Claude",
            enabled: true,
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
            models: [
              {
                slug: "claude-sonnet-4-6",
                name: "Claude Sonnet 4.6",
                isDefault: true,
                isCustom: false,
              },
            ],
          } as never,
        ],
        undefined,
        claudeRunner,
      ),
    ).toEqual({ kind: "ready", providerLabel: "Claude" });
  });

  it("builds Bot standing instructions and skill note block edit/delete mutations", () => {
    const rev = SilanRevision.make(3);
    expect(
      buildBotInstructionsUpdateChange({
        botId: BOT_A,
        expectedRevision: rev,
        currentInstructions: "Always run tests.",
        nextInstructions: "  Always run tests.  ",
      }),
    ).toBeNull();
    expect(
      buildBotInstructionsUpdateChange({
        botId: BOT_A,
        expectedRevision: rev,
        currentInstructions: "Always run tests.",
        nextInstructions: "  Check migrations before editing.  ",
      }),
    ).toEqual({
      action: "update",
      botId: BOT_A,
      expectedRevision: rev,
      instructions: "Check migrations before editing.",
    });
    expect(
      buildBotInstructionsUpdateChange({
        botId: BOT_A,
        expectedRevision: rev,
        currentInstructions: "Always run tests.",
        nextInstructions: "   ",
      }),
    ).toEqual({
      action: "update",
      botId: BOT_A,
      expectedRevision: rev,
      instructions: "",
    });

    const noteId = SilanWorkObjectId.make("note-skill-1");
    const blockId = SilanNoteBlockId.make("blk-1");
    const blockData: SilanNoteBlockData = {
      id: blockId,
      kind: "bullet",
      parent_id: null,
      order: 1000,
      content: [{ type: "text", text: "Old rule" }],
      props: {},
    } as unknown as SilanNoteBlockData;

    expect(
      buildSkillNoteBlockEditMutation({
        objectId: noteId,
        expectedRevision: rev,
        block: { id: blockId, data: blockData },
        nextText: "  Old rule ",
      }),
    ).toBeNull();
    expect(
      buildSkillNoteBlockEditMutation({
        objectId: noteId,
        expectedRevision: rev,
        block: { id: blockId, data: blockData },
        nextText: "  Updated rule  ",
      }),
    ).toEqual({
      action: "edit",
      objectId: noteId,
      expectedRevision: rev,
      blocks: [
        {
          action: "put",
          block: {
            ...blockData,
            content: [{ type: "text", text: "Updated rule" }],
          },
        },
      ],
    });
    expect(
      buildSkillNoteBlockEditMutation({
        objectId: noteId,
        expectedRevision: rev,
        block: { id: blockId, data: blockData },
        nextText: "   ",
      }),
    ).toEqual({
      action: "edit",
      objectId: noteId,
      expectedRevision: rev,
      blocks: [{ action: "delete", blockId }],
    });
    expect(
      buildSkillNoteBlockDeleteMutation({
        objectId: noteId,
        expectedRevision: rev,
        blockId,
      }),
    ).toEqual({
      action: "edit",
      objectId: noteId,
      expectedRevision: rev,
      blocks: [{ action: "delete", blockId }],
    });
  });

  it("evaluates whether a Bot 1:1 page can dispatch directly or needs a mount/space", () => {
    const spaceId = SilanSpaceId.make("space-research");
    const mountId = SilanSpaceMountId.make("mount-1");
    expect(
      resolveBotDirectDispatchReadiness({
        hasActiveDirectAssignment: true,
        launchTarget: { kind: "none" },
      }),
    ).toEqual({ kind: "ready" });
    expect(
      resolveBotDirectDispatchReadiness({
        hasActiveDirectAssignment: false,
        launchTarget: {
          kind: "spaceMount",
          spaceId,
          mountId,
          projectId: PROJECT_ID,
          spaceTitle: "Silan",
          mountTitle: "eremion",
          alreadyMember: true,
        },
      }),
    ).toEqual({ kind: "ready" });
    expect(
      resolveBotDirectDispatchReadiness({
        hasActiveDirectAssignment: false,
        launchTarget: { kind: "legacyProject", projectId: PROJECT_ID },
      }),
    ).toEqual({ kind: "ready" });
    expect(
      resolveBotDirectDispatchReadiness({
        hasActiveDirectAssignment: false,
        launchTarget: { kind: "pureResearchOnly", spaceId, spaceTitle: "Weekly Research" },
      }),
    ).toEqual({ kind: "needsMount", spaceId, spaceTitle: "Weekly Research" });
    expect(
      resolveBotDirectDispatchReadiness({
        hasActiveDirectAssignment: false,
        launchTarget: { kind: "none" },
      }),
    ).toEqual({ kind: "needsSpace" });
  });

  it("orders Create Group required fields first, handles zero-Bot mode, and updates compact Bot space selection", () => {
    expect(resolveCreateGroupDialogMode({ activeBotCount: 0, rosterPending: false })).toBe(
      "needsBot",
    );
    expect(resolveCreateGroupDialogMode({ activeBotCount: 1, rosterPending: false })).toBe("form");
    // A roster still loading has no Bots yet; that is not the zero-Bot state.
    expect(resolveCreateGroupDialogMode({ activeBotCount: 0, rosterPending: true })).toBe(
      "loading",
    );
    expect(CREATE_GROUP_FORM_SECTION_ORDER).toEqual(["goal", "members", "details"]);

    const spaceA = SilanSpaceId.make("space-a");
    const spaceB = SilanSpaceId.make("space-b");
    const spaceC = SilanSpaceId.make("space-c");

    expect(
      applyPrimaryBotSpaceSelection({
        rows: [],
        nextSpaceId: spaceA,
        defaultRole: "reviewer",
        makeRowKey: () => "row-1",
      }),
    ).toEqual([{ rowKey: "row-1", spaceId: spaceA, role: "reviewer" }]);

    expect(
      applyPrimaryBotSpaceSelection({
        rows: [
          { rowKey: "row-1", spaceId: spaceA, role: "lead" },
          { rowKey: "row-2", spaceId: spaceB, role: "reviewer" },
        ],
        nextSpaceId: spaceC,
        defaultRole: "member",
        makeRowKey: () => "row-new",
      }),
    ).toEqual([
      { rowKey: "row-1", spaceId: spaceC, role: "lead" },
      { rowKey: "row-2", spaceId: spaceB, role: "reviewer" },
    ]);

    expect(
      applyPrimaryBotSpaceSelection({
        rows: [
          { rowKey: "row-1", spaceId: spaceA, role: "lead" },
          { rowKey: "row-2", spaceId: spaceB, role: "reviewer" },
        ],
        nextSpaceId: spaceB,
        defaultRole: "member",
        makeRowKey: () => "row-new",
      }),
    ).toEqual([
      { rowKey: "row-2", spaceId: spaceB, role: "reviewer" },
      { rowKey: "row-1", spaceId: spaceA, role: "lead" },
    ]);

    expect(
      applyPrimaryBotSpaceSelection({
        rows: [{ rowKey: "row-1", spaceId: spaceA, role: "member" }],
        nextSpaceId: null,
        defaultRole: "member",
        makeRowKey: () => "row-new",
      }),
    ).toEqual([]);
  });

  it("filters cross-space temporary bots out of addable group members", () => {
    const spaceA = SilanSpaceId.make("space-a");
    const spaceB = SilanSpaceId.make("space-b");
    const botTempSame = SilanBotId.make("bot-temp-same");
    const botTempOther = SilanBotId.make("bot-temp-other");
    const botTempUnbound = SilanBotId.make("bot-temp-unbound");
    const bots = [
      makeBot(BOT_A, "Already Member"),
      makeBot(BOT_B, "Permanent"),
      makeBot(botTempSame, "Same Space Temp", { tenancy: "temporary", spaceId: spaceA }),
      makeBot(botTempOther, "Other Space Temp", { tenancy: "temporary", spaceId: spaceB }),
      makeBot(botTempUnbound, "Unbound Temp", { tenancy: "temporary", spaceId: null }),
    ];

    expect(
      filterAddableGroupBots(bots, {
        members: [{ botId: BOT_A, role: "helper" }],
        spaceId: spaceA,
      }).map((b) => b.id),
    ).toEqual([BOT_B, botTempSame, botTempUnbound]);

    // Mountless group (spaceId: null) also rejects temporary bots bound to a specific space.
    expect(
      filterAddableGroupBots(bots, {
        members: [{ botId: BOT_A, role: "helper" }],
        spaceId: null,
      }).map((b) => b.id),
    ).toEqual([BOT_B, botTempUnbound]);
  });

  it("plans mixed server+local group queue merges without re-inserting cancelled server items", () => {
    const serverItem = {
      id: "q-srv-1",
      position: 1,
      revision: 1,
      content: "@Silan check rollout",
      createdAt: "2026-11-24T00:00:00.000Z",
      status: "queued" as const,
      source: "server" as const,
      target: { kind: "silan" as const, label: "@Silan", name: "Silan" },
    };
    const localItem = {
      id: "local-1",
      position: 2,
      revision: 1,
      content: "@Engineer check migration",
      createdAt: "2026-11-24T00:01:00.000Z",
      status: "queued" as const,
      source: "local" as const,
      target: { kind: "bot" as const, label: "@Engineer", name: "Engineer", botId: BOT_A },
    };

    const plan = planGroupQueueMerge({
      items: [serverItem, localItem],
      serverQueueEnabled: true,
      hasConversationId: true,
    });
    expect(plan.kind).toBe("mixed");
    if (plan.kind === "mixed") {
      expect(plan.serverItems.map((i) => i.id)).toEqual(["q-srv-1"]);
      const payload = buildMixedMergedGroupQueuePayload(
        plan.mergeable,
        "merged-1",
        "2026-11-24T00:02:00.000Z",
      );
      expect(payload?.mergedItem.source).toBe("local");
      expect(payload?.mergedItem.content).toBe("@Silan check rollout\n\n@Engineer check migration");
      expect(payload?.undoSnapshot.every((i) => i.source === "local")).toBe(true);
    }

    const filtered = filterCancelledServerQueueMessages(
      [{ id: "q-srv-1" }, { id: "q-srv-2" }],
      new Set(["q-srv-1", "q-srv-gone"]),
    );
    expect(filtered.visibleMessages).toEqual([{ id: "q-srv-2" }]);
    expect([...filtered.nextCancelledIds]).toEqual(["q-srv-1"]);
  });

  it("treats silanModel bots as valid and direct-chat ready even in 0-mount spaces", () => {
    expect(
      validateCreateBotDraft({
        name: "写作助手",
        summary: "起草文档与长文",
        runner: { kind: "silanModel" },
      }),
    ).toBeNull();
    expect(
      diagnoseBotRunnerAvailability(
        { defaultRunner: { kind: "silanModel" } },
        [],
        undefined,
        undefined,
        true,
      ),
    ).toEqual({ kind: "ready", providerLabel: "Silan" });
    expect(
      resolveBotDirectDispatchReadiness({
        hasActiveDirectAssignment: false,
        launchTarget: {
          kind: "pureResearchOnly",
          spaceId: "space-research" as never,
          spaceTitle: "调研空间",
        },
        botRunnerKind: "silanModel",
      }),
    ).toEqual({ kind: "ready" });
    expect(
      resolveBotDirectDispatchReadiness({
        hasActiveDirectAssignment: false,
        launchTarget: { kind: "none" },
        botRunnerKind: "silanModel",
      }),
    ).toEqual({ kind: "ready" });

    // V11 3-tier human permission capsules map cleanly to and from Space governance fields.
    expect(botPermissionTierToGovernancePatch("readOnlyAdvisor")).toEqual({
      role: "reviewer",
      access: "readOnly",
      maxHelpers: 0,
    });
    expect(botPermissionTierToGovernancePatch("isolatedBranch")).toEqual({
      role: "member",
      access: "workspaceWrite",
      maxHelpers: 0,
    });
    expect(botPermissionTierToGovernancePatch("leadCoordinator")).toEqual({
      role: "lead",
      access: "workspaceWrite",
      maxHelpers: 3,
    });
    expect(resolveBotPermissionTier({ role: "reviewer", access: "readOnly" })).toBe(
      "readOnlyAdvisor",
    );
    expect(resolveBotPermissionTier({ role: "member", access: "readOnly" })).toBe(
      "readOnlyAdvisor",
    );
    expect(resolveBotPermissionTier({ role: "member", access: "workspaceWrite" })).toBe(
      "isolatedBranch",
    );
    expect(resolveBotPermissionTier({ role: "lead", access: "workspaceWrite" })).toBe(
      "leadCoordinator",
    );

    // 0-mount / mountless codingCli Bots fall back to lightweight 1:1 direct chat instead of blocking.
    expect(
      shouldUseLightDirectBotChat({
        botRunnerKind: "codingCli",
        hasActiveDirectAssignment: false,
        launchTarget: {
          kind: "pureResearchOnly",
          spaceId: "space-research" as never,
          spaceTitle: "调研空间",
        },
      }),
    ).toBe(true);
    expect(
      shouldUseLightDirectBotChat({
        botRunnerKind: "codingCli",
        hasActiveDirectAssignment: false,
        launchTarget: { kind: "none" },
      }),
    ).toBe(true);
    expect(
      shouldUseLightDirectBotChat({
        botRunnerKind: "codingCli",
        hasActiveDirectAssignment: false,
        launchTarget: {
          kind: "spaceMount",
          spaceId: "space-code" as never,
          spaceTitle: "Code",
          mountId: "mnt-1" as never,
          projectId: PROJECT_ID,
          mountTitle: "silan",
          alreadyMember: true,
        },
      }),
    ).toBe(false);
    expect(
      shouldUseLightDirectBotChat({
        botRunnerKind: "codingCli",
        hasActiveDirectAssignment: true,
        launchTarget: { kind: "none" },
      }),
    ).toBe(false);
  });
});
