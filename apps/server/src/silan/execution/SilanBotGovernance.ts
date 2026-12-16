import type {
  SilanExecutionProviderInteractionMode,
  SilanExecutionProviderRequestKind,
  SilanExecutionRuntimeMode,
} from "@t3tools/contracts/silan/execution";
import type { SilanDelegationSettings } from "@t3tools/contracts/settings";
import {
  SILAN_BOT_MAX_DELEGATION_DEPTH,
  SILAN_BOT_POOL_AVATAR_IDS,
  SilanBotError,
  type SilanBot,
  type SilanBotAccessLevel,
  type SilanBotAssignAuthority,
  type SilanBotAvatarId,
  type SilanBotDecision,
  type SilanBotDecisionKind,
  type SilanBotHold,
  type SilanBotId,
  type SilanBotLiveActivity,
  type SilanBotMembershipPatch,
  type SilanBotProjectMembership,
  type SilanBotProjectRole,
  type SilanBotRoleAvatarId,
  type SilanBotThreadAssignment,
  type SilanBotThreadRole,
  type SilanProjectLead,
  silanBotRunnerInstanceId,
} from "@t3tools/contracts/silan/bots";
import type { SilanWorkAction } from "@t3tools/contracts/silan/delegation";
import type { SilanWork } from "@t3tools/contracts/silan/work";

import { askRuleMatches } from "./SilanDelegationScope.ts";

const ACCESS_RANK: Record<SilanBotAccessLevel, number> = {
  readOnly: 0,
  workspaceWrite: 1,
  full: 2,
};

const OUTWARD_COMMAND_PATTERN =
  /\b(?:git\s+push|gh\s+pr\s+(?:create|merge)|npm\s+publish|pnpm\s+publish|curl\s+.*(?:-X\s*(?:POST|PUT|DELETE|PATCH)|--data|-d\b)|scp\b|rsync\b)\b/iu;
const PAY_COMMAND_PATTERN = /\b(?:stripe\s+charges|aws\s+ce|gcloud\s+billing)\b/iu;

const ROLE_AVATAR_PATTERNS: ReadonlyArray<readonly [SilanBotRoleAvatarId, RegExp]> = [
  ["tr", /翻译|多语言|国际化|本地化|\b(?:translat\w*|i18n|l10n|locale\w*)\b/iu],
  ["sec", /安全|漏洞|审计|鉴权|\b(?:sec|security|vuln\w*|audit\w*|auth)\b/iu],
  ["qa", /测试|质检|审查|检视|验证|\b(?:qa|test\w*|review\w*|verif\w*)\b/iu],
  ["des", /设计|交互|视觉|样式|\b(?:ui|ux|design\w*|visual|css)\b/iu],
  ["doc", /文档|写作|文案|笔记|整理|\b(?:doc|docs|documentation|readme|writer|copy)\b/iu],
  ["ops", /运维|部署|发布|构建|基础设施|\b(?:ops|devops|deploy\w*|infra|release|ci|cd)\b/iu],
  ["res", /调研|研究|分析|检索|搜索|\b(?:res|research\w*|analy\w*|investigat\w*|search)\b/iu],
  [
    "eng",
    /工程|研发|开发|前端|后端|全栈|重构|代码|\b(?:eng|engineer\w*|frontend|backend|fullstack|dev|code|refactor\w*)\b/iu,
  ],
];

/**
 * Picks a deterministic avatar asset ID (`eng`..`tr` or `pool-01`..`pool-16`)
 * matching `assets/silan/avatars/manifest.json` when no explicit avatar was supplied.
 */
export function pickDefaultBotAvatarSeed(input: {
  readonly name: string;
  readonly summary: string;
  readonly existingBots?: Iterable<Pick<SilanBot, "avatar" | "lifecycle">> | undefined;
}): SilanBotAvatarId {
  const occupied = new Set<string>();
  let activeCount = 0;
  for (const bot of input.existingBots ?? []) {
    if (bot.lifecycle !== "archived") {
      occupied.add(bot.avatar.seed);
      activeCount += 1;
    }
  }
  const text = `${input.name} ${input.summary}`;
  for (const [roleId, pattern] of ROLE_AVATAR_PATTERNS) {
    if (pattern.test(text) && !occupied.has(roleId)) {
      return roleId;
    }
  }
  const availablePool = SILAN_BOT_POOL_AVATAR_IDS.find((id) => !occupied.has(id));
  if (availablePool !== undefined) {
    return availablePool;
  }
  return SILAN_BOT_POOL_AVATAR_IDS[activeCount % SILAN_BOT_POOL_AVATAR_IDS.length]!;
}

function botWorkRuntimeMode(driver: string): SilanExecutionRuntimeMode {
  switch (driver) {
    case "codex":
    case "cursor":
      return "auto-accept-edits";
    case "fx":
      return "auto";
    default:
      return "full-access";
  }
}

function isKnownAccessLevel(value: unknown): value is SilanBotAccessLevel {
  return value === "readOnly" || value === "workspaceWrite" || value === "full";
}

function isKnownProjectRole(value: unknown): value is SilanBotProjectRole {
  return value === "lead" || value === "member" || value === "reviewer";
}

function isKnownThreadRole(value: unknown): value is SilanBotThreadRole {
  return value === "lead" || value === "helper" || value === "reviewer";
}

function isKnownRequestKind(
  value: unknown,
): value is SilanExecutionProviderRequestKind | "user-input" {
  return (
    value === "command" ||
    value === "file-read" ||
    value === "file-change" ||
    value === "permission" ||
    value === "user-input"
  );
}

export function intersectBotAccess(
  left: SilanBotAccessLevel,
  right: SilanBotAccessLevel,
): SilanBotAccessLevel {
  if (!isKnownAccessLevel(left) || !isKnownAccessLevel(right)) {
    return "readOnly";
  }
  return ACCESS_RANK[left] <= ACCESS_RANK[right] ? left : right;
}

function intersectActions(
  left: ReadonlyArray<SilanWorkAction>,
  right: ReadonlyArray<SilanWorkAction>,
): ReadonlyArray<SilanWorkAction> {
  const allowed = new Set(right);
  return left.filter((action) => allowed.has(action));
}

export interface NormalizedMembershipFields {
  readonly role: SilanBotProjectRole;
  readonly access: SilanBotAccessLevel;
  readonly whoCanAssign: SilanBotAssignAuthority;
  readonly maxHelpers: number;
  readonly allowedActions: ReadonlyArray<SilanWorkAction>;
}

/**
 * Reviewer memberships are low-trust read-only sandboxes: they never receive
 * write access, outward action grants, or sub-delegation capacity.
 */
export function normalizeMembershipPatch(
  patch: Omit<SilanBotMembershipPatch, "projectId">,
): NormalizedMembershipFields {
  if (patch.role === "reviewer") {
    return {
      role: "reviewer",
      access: "readOnly",
      whoCanAssign: patch.whoCanAssign ?? "projectLead",
      maxHelpers: 0,
      allowedActions: [],
    };
  }
  const defaultMaxHelpers = patch.role === "lead" ? 4 : 2;
  const defaultAssign: SilanBotAssignAuthority =
    patch.role === "lead" ? "silanOnly" : "projectLead";
  return {
    role: patch.role,
    access: patch.access ?? "workspaceWrite",
    whoCanAssign: patch.whoCanAssign ?? defaultAssign,
    maxHelpers: patch.maxHelpers ?? defaultMaxHelpers,
    allowedActions: patch.allowedActions ?? [],
  };
}

export interface OrgChainEvaluation {
  readonly healthy: boolean;
  readonly escalationTarget: SilanProjectLead;
  readonly escalationWarning: string | null;
}

/**
 * Validates the `reportsTo` chain for cycles or archived managers. When an
 * intermediate Bot manager is paused or still a proposal, escalations fall back
 * to Silan (the root global lead) instead of dead-lettering.
 */
export function evaluateOrgChain(
  bot: Pick<SilanBot, "id" | "reportsTo">,
  botsById: ReadonlyMap<SilanBotId, Pick<SilanBot, "id" | "name" | "lifecycle" | "reportsTo">>,
): OrgChainEvaluation {
  const visited = new Set<SilanBotId>([bot.id]);
  let current = bot.reportsTo;
  let immediateLead: SilanProjectLead = current;
  let pausedLeadName: string | undefined;

  while (current.kind === "bot") {
    if (visited.has(current.botId)) {
      return {
        healthy: false,
        escalationTarget: { kind: "silan" },
        escalationWarning: null,
      };
    }
    visited.add(current.botId);
    const manager = botsById.get(current.botId);
    if (!manager || manager.lifecycle === "archived") {
      return {
        healthy: false,
        escalationTarget: { kind: "silan" },
        escalationWarning: null,
      };
    }
    if (manager.lifecycle !== "active" && pausedLeadName === undefined) {
      pausedLeadName = manager.name;
      immediateLead = { kind: "silan" };
    }
    current = manager.reportsTo;
  }

  return {
    healthy: true,
    escalationTarget: immediateLead,
    escalationWarning:
      pausedLeadName === undefined
        ? null
        : `${pausedLeadName} 已暂停，需要升级的请求将直接转给 Silan。`,
  };
}

export type BotLaunchCaller =
  | { readonly kind: "owner" }
  | { readonly kind: "silan" }
  | {
      readonly kind: "parentBot";
      readonly parentBotId: SilanBotId;
      readonly parentRoleInProject: SilanBotProjectRole;
      readonly parentDepth: number;
      readonly parentEffectiveAccess: SilanBotAccessLevel;
      readonly parentAllowedActions: ReadonlyArray<SilanWorkAction>;
      readonly activeHelpersCount: number;
      readonly parentMaxHelpers: number;
    };

export interface EvaluateBotLaunchInput {
  readonly bot: SilanBot;
  readonly botsById: ReadonlyMap<
    SilanBotId,
    Pick<SilanBot, "id" | "name" | "lifecycle" | "reportsTo">
  >;
  readonly membership:
    | Pick<
        SilanBotProjectMembership,
        "role" | "access" | "whoCanAssign" | "maxHelpers" | "allowedActions"
      >
    | undefined;
  readonly missingMembershipReason?: "notProjectMember" | "notSpaceMember" | undefined;
  readonly requestedRole?: SilanBotThreadRole | undefined;
  readonly caller: BotLaunchCaller;
  readonly driver: string;
  readonly isGitRepository: boolean;
  readonly discussionOnly?: boolean | undefined;
  readonly delegationSettings: SilanDelegationSettings;
}

export interface ApprovedBotLaunchPlan {
  readonly roleInTask: SilanBotThreadRole;
  readonly delegationDepth: number;
  readonly effectiveAccess: SilanBotAccessLevel;
  readonly effectiveActions: ReadonlyArray<SilanWorkAction>;
  readonly interactionMode: SilanExecutionProviderInteractionMode;
  readonly runtimeMode: SilanExecutionRuntimeMode;
  readonly requiresIsolatedWorktree: boolean;
  readonly escalationTarget: SilanProjectLead;
  readonly escalationWarning: string | null;
}

export function evaluateBotLaunch(
  input: EvaluateBotLaunchInput,
):
  | { readonly ok: true; readonly plan: ApprovedBotLaunchPlan }
  | { readonly ok: false; readonly error: SilanBotError } {
  const { bot, membership, caller } = input;
  if (!Array.isArray(bot.holds) || bot.lifecycle === "paused" || bot.holds.length > 0) {
    return { ok: false, error: new SilanBotError({ reason: "botPaused" }) };
  }
  if (bot.lifecycle !== "active") {
    return { ok: false, error: new SilanBotError({ reason: "botNotActive" }) };
  }
  const org = evaluateOrgChain(bot, input.botsById);
  if (!org.healthy) {
    return { ok: false, error: new SilanBotError({ reason: "invalidOrgChain" }) };
  }
  if (!membership) {
    return {
      ok: false,
      error: new SilanBotError({ reason: input.missingMembershipReason ?? "notProjectMember" }),
    };
  }
  if (!isKnownProjectRole(membership.role) || !isKnownAccessLevel(membership.access)) {
    return { ok: false, error: new SilanBotError({ reason: "roleForbidden" }) };
  }
  if (caller.kind !== "owner" && caller.kind !== "silan" && caller.kind !== "parentBot") {
    return { ok: false, error: new SilanBotError({ reason: "roleForbidden" }) };
  }
  if (input.requestedRole !== undefined && !isKnownThreadRole(input.requestedRole)) {
    return { ok: false, error: new SilanBotError({ reason: "roleForbidden" }) };
  }

  const defaultTaskRole: SilanBotThreadRole =
    membership.role === "reviewer" ? "reviewer" : caller.kind === "parentBot" ? "helper" : "lead";
  const roleInTask = input.requestedRole ?? defaultTaskRole;

  // A reviewer in a project can never run as a mutating lead or helper.
  if (membership.role === "reviewer" && roleInTask !== "reviewer") {
    return { ok: false, error: new SilanBotError({ reason: "roleForbidden" }) };
  }

  let delegationDepth = 0;
  let effectiveAccess: SilanBotAccessLevel =
    roleInTask === "reviewer" ? "readOnly" : membership.access;
  let effectiveActions: ReadonlyArray<SilanWorkAction> =
    roleInTask === "reviewer" ? [] : membership.allowedActions;

  if (caller.kind === "parentBot") {
    const leadAssignAllowed =
      (membership.whoCanAssign === "projectLead" || membership.whoCanAssign === "spaceLead") &&
      caller.parentRoleInProject === "lead";
    if (!leadAssignAllowed || roleInTask === "lead") {
      return { ok: false, error: new SilanBotError({ reason: "roleForbidden" }) };
    }
    if (!isKnownAccessLevel(caller.parentEffectiveAccess)) {
      return { ok: false, error: new SilanBotError({ reason: "roleForbidden" }) };
    }
    if (
      !Number.isInteger(caller.parentDepth) ||
      caller.parentDepth < 0 ||
      caller.parentDepth >= SILAN_BOT_MAX_DELEGATION_DEPTH
    ) {
      return { ok: false, error: new SilanBotError({ reason: "delegationDepthExceeded" }) };
    }
    delegationDepth = caller.parentDepth + 1;
    if (
      !Number.isInteger(caller.activeHelpersCount) ||
      caller.activeHelpersCount < 0 ||
      !Number.isInteger(caller.parentMaxHelpers) ||
      caller.parentMaxHelpers < 0 ||
      caller.activeHelpersCount >= caller.parentMaxHelpers
    ) {
      return { ok: false, error: new SilanBotError({ reason: "helperLimitExceeded" }) };
    }
    effectiveAccess = intersectBotAccess(caller.parentEffectiveAccess, effectiveAccess);
    effectiveActions = Array.isArray(caller.parentAllowedActions)
      ? intersectActions(caller.parentAllowedActions, effectiveActions)
      : [];
  }

  const discussionOnly = input.discussionOnly === true;
  const isReadOnly = discussionOnly || roleInTask === "reviewer" || effectiveAccess === "readOnly";
  const interactionMode: SilanExecutionProviderInteractionMode =
    roleInTask === "reviewer" || (!discussionOnly && effectiveAccess === "readOnly")
      ? "plan"
      : "default";
  const runtimeMode: SilanExecutionRuntimeMode = isReadOnly
    ? "approval-required"
    : input.delegationSettings?.approval !== "silan"
      ? "approval-required"
      : botWorkRuntimeMode(input.driver);

  return {
    ok: true,
    plan: {
      roleInTask,
      delegationDepth,
      effectiveAccess: isReadOnly ? "readOnly" : effectiveAccess,
      effectiveActions: isReadOnly ? [] : effectiveActions,
      interactionMode,
      runtimeMode,
      // Hands-on tasks in a Git repository run in their own worktree so only
      // the project lead or owner merges into the main checkout.
      requiresIsolatedWorktree: !isReadOnly && input.isGitRepository,
      escalationTarget: org.escalationTarget,
      escalationWarning: org.escalationWarning,
    },
  };
}

export interface RuntimeRequestGovernanceInput {
  readonly bot: Pick<SilanBot, "lifecycle" | "holds" | "defaultRunner">;
  readonly roleInTask: SilanBotThreadRole;
  readonly effectiveAccess: SilanBotAccessLevel;
  readonly allowedActions?: ReadonlyArray<SilanWorkAction> | undefined;
  readonly requestKind: SilanExecutionProviderRequestKind | "user-input";
  readonly prompt: string;
  readonly instanceId?: string | undefined;
  readonly directory?: string | undefined;
  readonly delegationSettings: SilanDelegationSettings;
}

export interface RuntimeRequestGovernanceDecision {
  readonly verdict: "allow" | "deny" | "stepUp";
  readonly kind: SilanBotDecisionKind;
  readonly reason: string;
}

function inferRequestActions(
  requestKind: SilanExecutionProviderRequestKind | "user-input",
  prompt: string,
): ReadonlyArray<SilanWorkAction> {
  if (requestKind !== "command" && requestKind !== "permission") return [];
  const actions: SilanWorkAction[] = [];
  if (OUTWARD_COMMAND_PATTERN.test(prompt)) actions.push("send");
  if (PAY_COMMAND_PATTERN.test(prompt)) actions.push("pay");
  return actions;
}

/**
 * Deterministic policy-before-wire check for runtime requests emitted by a
 * Bot-bound T3 thread.
 */
export function evaluateRuntimeRequest(
  input: RuntimeRequestGovernanceInput,
): RuntimeRequestGovernanceDecision {
  const kind: SilanBotDecisionKind =
    input.requestKind === "user-input"
      ? "clarification"
      : input.requestKind === "file-change"
        ? "fileChange"
        : input.requestKind === "command"
          ? "command"
          : "delegation";

  if (!isKnownRequestKind(input.requestKind)) {
    return {
      verdict: "deny",
      kind,
      reason: "未知的运行时请求类型，已默认拒绝。",
    };
  }

  if (
    !Array.isArray(input.bot.holds) ||
    input.bot.lifecycle !== "active" ||
    input.bot.holds.length > 0
  ) {
    return {
      verdict: "deny",
      kind,
      reason: "该 Bot 当前已暂停或未激活，已自动拦截执行请求。",
    };
  }

  if (!isKnownThreadRole(input.roleInTask) || !isKnownAccessLevel(input.effectiveAccess)) {
    return {
      verdict: "deny",
      kind,
      reason: "权限上下文不明确，已默认拒绝执行请求。",
    };
  }

  if (input.requestKind === "user-input") {
    return {
      verdict: "stepUp",
      kind: "clarification",
      reason: "Bot 需要你确认一个问题。",
    };
  }

  const isReadOnly = input.roleInTask === "reviewer" || input.effectiveAccess === "readOnly";
  if (isReadOnly && input.requestKind !== "file-read") {
    return {
      verdict: "deny",
      kind,
      reason: "审查/只读角色禁止修改文件或执行写命令。",
    };
  }

  if (input.delegationSettings?.approval === "user") {
    return {
      verdict: "stepUp",
      kind,
      reason: "当前委派设为「每次询问」。",
    };
  }

  if (
    input.delegationSettings?.approval !== "silan" ||
    !Array.isArray(input.delegationSettings.askBefore)
  ) {
    return {
      verdict: "deny",
      kind,
      reason: "委派策略缺失或异常，已默认拒绝执行请求。",
    };
  }

  try {
    const inferredActions = inferRequestActions(input.requestKind, input.prompt);
    const allowedActions = new Set(input.allowedActions ?? []);
    if (inferredActions.some((action) => !allowedActions.has(action))) {
      return {
        verdict: "stepUp",
        kind,
        reason: "涉及向外发送或付费操作，需你亲自确认。",
      };
    }

    const effectiveInstanceId =
      input.instanceId ?? silanBotRunnerInstanceId(input.bot.defaultRunner);
    const matchedRule =
      effectiveInstanceId === undefined
        ? undefined
        : input.delegationSettings.askBefore.find((rule) =>
            askRuleMatches(rule, {
              actions: inferredActions,
              instanceId: effectiveInstanceId,
              ...(input.directory === undefined ? {} : { directory: input.directory }),
            }),
          );
    if (matchedRule !== undefined) {
      return {
        verdict: "stepUp",
        kind,
        reason: "命中「先问我」规则，等待你确认。",
      };
    }
  } catch {
    return {
      verdict: "deny",
      kind,
      reason: "策略校验异常，已默认拒绝执行请求。",
    };
  }

  return {
    verdict: "allow",
    kind,
    reason: "在项目成员权限与自主授权边界内，Silan 已代为放行。",
  };
}

export function evaluateRunBrake(input: {
  readonly bot: Pick<SilanBot, "budgetPolicy">;
  readonly consecutiveFailures: number;
  readonly dailyRuns?: number | undefined;
  readonly dailyCostUsd?: number | undefined;
  readonly boundaryViolated?: boolean | undefined;
  readonly at: string;
  readonly workId?: SilanWork["id"] | undefined;
  readonly threadId?: SilanBotThreadAssignment["threadId"] | undefined;
}): SilanBotHold | undefined {
  const context = {
    ...(input.workId === undefined ? {} : { workId: input.workId }),
    ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
  };
  if (input.boundaryViolated) {
    return {
      reason: "boundaryViolation",
      at: input.at,
      detail: "检测到越出分配工作区边界的写入尝试，已自动暂停。",
      ...context,
    };
  }
  const maxFailures = input.bot.budgetPolicy.maxConsecutiveFailures;
  if (
    !Number.isFinite(input.consecutiveFailures) ||
    !Number.isFinite(maxFailures) ||
    maxFailures <= 0 ||
    input.consecutiveFailures >= maxFailures
  ) {
    return {
      reason: "consecutiveFailures",
      at: input.at,
      detail: Number.isFinite(input.consecutiveFailures)
        ? `连续失败已达 ${input.consecutiveFailures} 次上限，已自动暂停。`
        : "失败计数异常，已自动暂停。",
      ...context,
    };
  }
  const dailyRunLimit = input.bot.budgetPolicy.dailyRunLimit;
  if (
    dailyRunLimit !== undefined &&
    input.dailyRuns !== undefined &&
    (!Number.isFinite(input.dailyRuns) ||
      !Number.isFinite(dailyRunLimit) ||
      dailyRunLimit <= 0 ||
      input.dailyRuns >= dailyRunLimit)
  ) {
    return {
      reason: "budgetExceeded",
      at: input.at,
      detail: Number.isFinite(dailyRunLimit)
        ? `今日执行次数已达上限（${dailyRunLimit} 次）。`
        : "今日执行次数上限校验异常，已自动暂停。",
      ...context,
    };
  }
  const dailyCostUsdLimit = input.bot.budgetPolicy.dailyCostUsdLimit;
  if (
    dailyCostUsdLimit !== undefined &&
    input.dailyCostUsd !== undefined &&
    (!Number.isFinite(input.dailyCostUsd) ||
      !Number.isFinite(dailyCostUsdLimit) ||
      dailyCostUsdLimit <= 0 ||
      input.dailyCostUsd >= dailyCostUsdLimit)
  ) {
    return {
      reason: "budgetExceeded",
      at: input.at,
      detail: Number.isFinite(dailyCostUsdLimit)
        ? `今日花费已达上限（$${dailyCostUsdLimit.toFixed(2)}）。`
        : "今日花费上限校验异常，已自动暂停。",
      ...context,
    };
  }
  return undefined;
}

export interface TrackedBotThreadState {
  readonly assignment: SilanBotThreadAssignment;
  readonly status: "starting" | "running" | "needsYou" | "completed" | "failed" | "cancelled";
}

/**
 * Derives a Bot's single sidebar/header live status by urgency priority:
 * `needsYou` > `failed` > `working` > `thinking` > `idle`.
 */
export function deriveBotLiveActivity(input: {
  readonly bot: SilanBot;
  readonly threads: ReadonlyArray<TrackedBotThreadState>;
  readonly pendingDecisions: ReadonlyArray<SilanBotDecision>;
  readonly works: ReadonlyArray<SilanWork>;
  readonly projectTitles: ReadonlyMap<SilanBotThreadAssignment["projectId"], string>;
}): SilanBotLiveActivity {
  const withProject = (projectId: SilanBotThreadAssignment["projectId"] | null | undefined) => {
    if (!projectId) return {};
    const projectTitle = input.projectTitles.get(projectId);
    return {
      projectId,
      ...(projectTitle === undefined ? {} : { projectTitle }),
    };
  };

  // 1. Needs you: pending decision on a Path B thread, or a Path A Work awaiting user action.
  const pendingDecision = input.pendingDecisions.find(
    (decision) => decision.botId === input.bot.id && decision.verdict === "pendingUser",
  );
  if (pendingDecision) {
    return {
      state: "needsYou",
      ...withProject(pendingDecision.projectId),
      threadId: pendingDecision.threadId,
      ...(pendingDecision.workId === null ? {} : { workId: pendingDecision.workId }),
      headline: pendingDecision.prompt.slice(0, 240),
      startedAt: pendingDecision.createdAt,
      pendingDecisionId: pendingDecision.id,
    };
  }

  const pendingWork = input.works.find(
    (work) =>
      work.botId === input.bot.id &&
      (work.status === "proposed" ||
        (work.status === "approved" && work.delegation?.status === "clarification")),
  );
  if (pendingWork) {
    const clarification = pendingWork.delegation?.events.at(-1)?.text;
    const startedAt = pendingWork.delegation?.startedAt ?? pendingWork.approval?.at;
    return {
      state: "needsYou",
      ...withProject(pendingWork.projectId),
      ...(pendingWork.delegation === undefined
        ? {}
        : { threadId: pendingWork.delegation.threadId }),
      workId: pendingWork.id,
      headline: (clarification ?? pendingWork.title).slice(0, 240),
      ...(startedAt === undefined ? {} : { startedAt }),
    };
  }

  const needsYouThread = input.threads.find(
    (entry) =>
      entry.assignment.botId === input.bot.id &&
      entry.assignment.workId === null &&
      entry.status === "needsYou",
  );
  if (needsYouThread) {
    return {
      state: "needsYou",
      ...withProject(needsYouThread.assignment.projectId),
      threadId: needsYouThread.assignment.threadId,
      ...(needsYouThread.assignment.headline === null
        ? {}
        : { headline: needsYouThread.assignment.headline }),
      startedAt: needsYouThread.assignment.createdAt,
    };
  }

  // 2. Active working / thinking (check running before starting).
  const runningWork = input.works.find(
    (work) =>
      work.botId === input.bot.id &&
      work.status === "approved" &&
      work.delegation?.status === "running",
  );
  if (runningWork?.delegation) {
    return {
      state: "working",
      ...withProject(runningWork.projectId),
      threadId: runningWork.delegation.threadId,
      workId: runningWork.id,
      headline: runningWork.title.slice(0, 240),
      ...(runningWork.delegation.startedAt === undefined
        ? {}
        : { startedAt: runningWork.delegation.startedAt }),
    };
  }

  const runningThread = input.threads.find(
    (entry) =>
      entry.assignment.botId === input.bot.id &&
      entry.assignment.workId === null &&
      entry.status === "running",
  );
  if (runningThread) {
    return {
      state: "working",
      ...withProject(runningThread.assignment.projectId),
      threadId: runningThread.assignment.threadId,
      ...(runningThread.assignment.headline === null
        ? {}
        : { headline: runningThread.assignment.headline }),
      startedAt: runningThread.assignment.createdAt,
    };
  }

  const startingWork = input.works.find(
    (work) =>
      work.botId === input.bot.id &&
      work.status === "approved" &&
      work.delegation?.status === "starting",
  );
  if (startingWork?.delegation) {
    return {
      state: "thinking",
      ...withProject(startingWork.projectId),
      threadId: startingWork.delegation.threadId,
      workId: startingWork.id,
      headline: startingWork.title.slice(0, 240),
      startedAt: startingWork.delegation.requestedAt,
    };
  }

  const startingThread = input.threads.find(
    (entry) =>
      entry.assignment.botId === input.bot.id &&
      entry.assignment.workId === null &&
      entry.status === "starting",
  );
  if (startingThread) {
    return {
      state: "thinking",
      ...withProject(startingThread.assignment.projectId),
      threadId: startingThread.assignment.threadId,
      ...(startingThread.assignment.headline === null
        ? {}
        : { headline: startingThread.assignment.headline }),
      startedAt: startingThread.assignment.createdAt,
    };
  }

  // 3. Failed hold or recent failed thread/work.
  const failureHold = input.bot.holds.find(
    (hold) => hold.reason === "consecutiveFailures" || hold.reason === "boundaryViolation",
  );
  if (failureHold) {
    return {
      state: "failed",
      ...(failureHold.threadId === undefined ? {} : { threadId: failureHold.threadId }),
      ...(failureHold.workId === undefined ? {} : { workId: failureHold.workId }),
      ...(failureHold.detail === undefined ? {} : { headline: failureHold.detail }),
      startedAt: failureHold.at,
    };
  }

  return { state: "idle" };
}
