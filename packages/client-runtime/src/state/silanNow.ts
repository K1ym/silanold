// @effect-diagnostics globalDate:off -- Now item ordering and local today bounds follow the user's device calendar.
import type { ProviderInstanceId, ProviderOptionSelections, ThreadId } from "@t3tools/contracts";
import type {
  SilanBot,
  SilanBotDecision,
  SilanBotDecisionId,
  SilanBotDecisionKind,
  SilanBotId,
  SilanBotThreadAssignment,
} from "@t3tools/contracts/silan/bots";
import type { SilanCredentialRequestRecord } from "@t3tools/contracts/silan/credentials";
import type { SilanDelegationAskRule } from "@t3tools/contracts/silan/delegation";
import type {
  SilanConversationId,
  SilanMemoryId,
  SilanRevision,
} from "@t3tools/contracts/silan/domain";
import type { SilanAgendaItem } from "@t3tools/contracts/silan/temporal";
import type {
  SilanWork,
  SilanWorkId,
  SilanWorkPendingReason,
  SilanWorkProgress,
} from "@t3tools/contracts/silan/work";

import { isSilanBotChildThreadConsumed, isSilanWorkResultConsumed } from "./silanAttention.ts";
import type { SilanHeaderThreadInput } from "./silanHeader.ts";
import { isThreadWorking } from "./threadInbox.ts";
import { effectiveSnoozed, hasUnseenRunFailure } from "./threadSettled.ts";

/** Resolved against avatar manifests at render time so asset updates need no logic edits. */
export interface SilanCompanionAvatarInput {
  readonly seed?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly summary?: string | null | undefined;
  readonly runnerInstanceId?: string | null | undefined;
}

const RUNNER_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  codex: "Codex",
  claude: "Claude",
  claudeAgent: "Claude",
  cursor: "Cursor",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  grok: "Grok",
  kiro: "Kiro",
  pi: "Pi",
  devReplay: "Replay",
};

export function formatSilanRunnerName(instanceId: string): string {
  const normalized = instanceId.startsWith("acpRegistry_")
    ? instanceId.slice("acpRegistry_".length)
    : instanceId;
  return (
    RUNNER_DISPLAY_NAMES[normalized] ??
    (normalized.length > 0 ? normalized[0]!.toUpperCase() + normalized.slice(1) : instanceId)
  );
}

export type SilanNowJumpTarget =
  | {
      readonly kind: "conversation";
      readonly conversationId: SilanConversationId;
      readonly threadId?: ThreadId;
    }
  | {
      readonly kind: "thread";
      readonly threadId: ThreadId;
      readonly conversationId?: SilanConversationId;
    };

export type SilanNowDecisionAction =
  | {
      readonly kind: "work";
      readonly action: "approve" | "revoke" | "accept" | "reject";
      readonly labelKind: "allow" | "no" | "accept" | "reject";
      readonly conversationId: SilanConversationId;
      readonly workId: SilanWorkId;
      readonly expectedRevision: SilanRevision;
      readonly attempt?: number;
      readonly instanceId?: ProviderInstanceId;
      readonly model?: string;
      readonly options?: ProviderOptionSelections;
    }
  | {
      readonly kind: "botDecision";
      readonly decisionId: SilanBotDecisionId;
      readonly decision: "approve" | "deny";
      readonly labelKind: "allow" | "no";
    }
  | {
      readonly kind: "botProposal";
      readonly botId: SilanBotId;
      readonly expectedRevision: SilanRevision;
      readonly accept: boolean;
      readonly labelKind: "allow" | "no";
    };

export interface SilanNowRetryAction {
  readonly conversationId: SilanConversationId;
  readonly workId: SilanWorkId;
  readonly expectedRevision: SilanRevision;
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly options?: ProviderOptionSelections;
}

export type SilanNowWaitFact =
  | { readonly kind: "reasonText"; readonly text: string }
  | {
      readonly kind: "pendingReason";
      readonly reason: SilanWorkPendingReason;
      readonly count?: number;
      readonly askRule?: SilanDelegationAskRule;
    }
  | {
      readonly kind: "boundary";
      readonly paths: ReadonlyArray<string>;
      readonly summary?: string;
    }
  | { readonly kind: "review"; readonly allPassed: boolean }
  | { readonly kind: "clarification"; readonly text?: string }
  | { readonly kind: "botDecisionKind"; readonly decisionKind: SilanBotDecisionKind }
  | { readonly kind: "threadPending"; readonly pendingKind: "approval" | "input" | "plan" }
  | { readonly kind: "category"; readonly writes: boolean };

export interface SilanNowWaitItem {
  readonly key: string;
  readonly recordedAtMs: number;
  readonly title: string;
  readonly actorName: string | null;
  readonly botId?: SilanBotId | null;
  readonly avatar: SilanCompanionAvatarInput | null;
  readonly fact: SilanNowWaitFact;
  readonly primaryAction: SilanNowDecisionAction | null;
  readonly secondaryAction: SilanNowDecisionAction | null;
  readonly jumpTarget: SilanNowJumpTarget | null;
}

export type SilanNowErrorFact =
  | { readonly kind: "detail"; readonly text: string }
  | { readonly kind: "verificationFailed"; readonly criterion?: string }
  | { readonly kind: "needsVerification" }
  | { readonly kind: "boundaryViolation" }
  | { readonly kind: "executionFailed" };

export interface SilanNowErrorItem {
  readonly key: string;
  readonly recordedAtMs: number;
  readonly actorName: string | null;
  readonly botId?: SilanBotId | null;
  readonly taskTitle: string;
  readonly avatar: SilanCompanionAvatarInput | null;
  readonly fact: SilanNowErrorFact;
  readonly jumpTarget: SilanNowJumpTarget | null;
  readonly retryAction: SilanNowRetryAction | null;
}

export type SilanNowWorkFact =
  | {
      readonly kind: "step";
      readonly text: string;
      readonly testsPassed?: number;
      readonly testsTotal?: number;
    }
  | { readonly kind: "tests"; readonly passed: number; readonly total: number }
  | { readonly kind: "files"; readonly count: number }
  | { readonly kind: "runner"; readonly name: string }
  | { readonly kind: "queued" }
  | { readonly kind: "active" };

export interface SilanNowWorkItem {
  readonly key: string;
  readonly startedAtMs: number;
  readonly actorName: string | null;
  readonly botId?: SilanBotId | null;
  readonly taskTitle: string;
  readonly avatar: SilanCompanionAvatarInput;
  readonly fact: SilanNowWorkFact;
  readonly jumpTarget: SilanNowJumpTarget | null;
}

export type SilanNowDoneFact =
  | { readonly kind: "tests"; readonly passed: number; readonly total: number }
  | { readonly kind: "checks"; readonly passed: number; readonly total: number }
  | { readonly kind: "files"; readonly count: number }
  | { readonly kind: "completed" };

export interface SilanNowDoneItem {
  readonly key: string;
  readonly finishedAtMs: number;
  readonly title: string;
  readonly fact: SilanNowDoneFact;
  readonly jumpTarget: SilanNowJumpTarget | null;
}

const SILAN_NOW_UPCOMING_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface SilanNowReminderItem {
  readonly key: string;
  readonly memoryId: SilanMemoryId;
  readonly lineageId: SilanMemoryId;
  readonly summary: string;
  readonly nextStep: string | null;
  readonly spaceTitle: string | null;
  readonly dueAt: string | null;
  readonly startAt: string | null;
  readonly allDay: boolean;
  readonly overdue: boolean;
  readonly fired: boolean;
  /** Due or set to remind within the next day; surfaced so a reopened app shows it first. */
  readonly upcoming: boolean;
  /** The pending reminder time, when one is armed. */
  readonly remindAt: string | null;
  readonly sortMs: number;
}

export type SilanNowState =
  | { readonly kind: "off"; readonly lastSyncedAt: string | null }
  | { readonly kind: "wait"; readonly items: ReadonlyArray<SilanNowWaitItem> }
  | { readonly kind: "err"; readonly items: ReadonlyArray<SilanNowErrorItem> }
  | { readonly kind: "work"; readonly items: ReadonlyArray<SilanNowWorkItem> }
  | { readonly kind: "reminder"; readonly items: ReadonlyArray<SilanNowReminderItem> }
  | { readonly kind: "done"; readonly item: SilanNowDoneItem }
  | { readonly kind: "idle" };

export type SilanNowThreadInput = SilanHeaderThreadInput & {
  readonly title?: string;
};

export type SilanNowBotInput = Pick<
  SilanBot,
  | "id"
  | "revision"
  | "name"
  | "avatar"
  | "summary"
  | "lifecycle"
  | "proposal"
  | "holds"
  | "updatedAt"
>;

export type SilanNowBotDecisionInput = Pick<
  SilanBotDecision,
  "id" | "botId" | "threadId" | "workId" | "kind" | "prompt" | "verdict" | "reason" | "createdAt"
>;

export type SilanNowThreadAssignmentInput = Pick<
  SilanBotThreadAssignment,
  "threadId" | "botId" | "workId" | "conversationId" | "headline"
> & { readonly parentThreadId?: SilanBotThreadAssignment["parentThreadId"] | undefined };

function parseMs(iso: string | null | undefined): number {
  const parsed = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

function localDayBounds(now: Date) {
  return {
    startMs: new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(),
    endMs: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime(),
  };
}

function resolveEffectiveWorkOptions(work: SilanWork): ProviderOptionSelections | undefined {
  const candidate =
    work.delegation?.options ??
    work.delegation?.confirmedSelection?.options ??
    work.approval?.selectedOptions ??
    work.options;
  return candidate && candidate.length > 0 ? candidate : undefined;
}

function resolveWorkWaitFact(work: SilanWork): SilanNowWaitFact {
  const firstReason = work.approval?.pendingReasons?.[0];
  const scope = work.approval?.scope;
  if (firstReason !== undefined) {
    if (firstReason === "userRequested" && work.approval?.reason) {
      return { kind: "reasonText", text: work.approval.reason };
    }
    const count =
      firstReason === "attemptsExceeded"
        ? (scope?.maxAttempts ?? work.budget)
        : firstReason === "minutesExceeded"
          ? (scope?.maxMinutes ?? 60)
          : firstReason === "concurrencyLimit"
            ? (scope?.maxConcurrent ?? 1)
            : undefined;
    return {
      kind: "pendingReason",
      reason: firstReason,
      ...(count === undefined ? {} : { count }),
      ...(work.approval?.matchedAskRule === undefined
        ? {}
        : { askRule: work.approval.matchedAskRule }),
    };
  }
  if (work.approval?.reason) return { kind: "reasonText", text: work.approval.reason };
  return { kind: "category", writes: work.categories.includes("write") };
}

function resolveWorkProgressFact(
  work: SilanWork,
  progress: SilanWorkProgress | undefined,
): SilanNowWorkFact {
  const runningStep = progress?.steps?.find((step) => step.status === "running");
  if (runningStep) {
    return {
      kind: "step",
      text: runningStep.text,
      ...(progress?.tests && progress.tests.total > 0
        ? { testsPassed: progress.tests.passed, testsTotal: progress.tests.total }
        : {}),
    };
  }
  const latestEventText = work.delegation?.events.at(-1)?.text?.trim();
  if (latestEventText) return { kind: "step", text: latestEventText };
  if (progress?.tests && progress.tests.total > 0) {
    return { kind: "tests", passed: progress.tests.passed, total: progress.tests.total };
  }
  if (progress?.files.length) return { kind: "files", count: progress.files.length };
  if (work.delegation) {
    return { kind: "runner", name: formatSilanRunnerName(work.delegation.instanceId) };
  }
  if (work.approval?.autoStart?.status === "queued_to_start") return { kind: "queued" };
  return { kind: "active" };
}

/**
 * Resolves the single environment-scoped `Now` card state.
 * Priority: `off` > `wait` > `err` > `work` > `reminder` > `done` > `idle`.
 * Deduplicates across Bot decisions, Silan Works, and T3 thread shells by `workId` and `threadId`.
 */
export function resolveSilanNowState(input: {
  readonly now: Date;
  readonly offline?: boolean;
  readonly lastSyncedAt?: string | null;
  readonly threads: ReadonlyArray<SilanNowThreadInput>;
  readonly works?: ReadonlyArray<SilanWork>;
  readonly workProgressById?: ReadonlyMap<SilanWorkId, SilanWorkProgress>;
  readonly bots?: ReadonlyArray<SilanNowBotInput>;
  readonly botDecisions?: ReadonlyArray<SilanNowBotDecisionInput>;
  readonly credentialRequests?: ReadonlyArray<SilanCredentialRequestRecord>;
  readonly agendaItems?: ReadonlyArray<SilanAgendaItem>;
  readonly threadAssignments?: ReadonlyArray<SilanNowThreadAssignmentInput>;
  readonly delegatedUnderParentKeys?: ReadonlySet<string>;
  readonly dismissedDoneKeys?: ReadonlySet<string>;
}): SilanNowState {
  if (input.offline) return { kind: "off", lastSyncedAt: input.lastSyncedAt ?? null };

  const nowMs = input.now.getTime();
  const nowIso = input.now.toISOString();
  const { startMs, endMs } = localDayBounds(input.now);
  const botById = new Map((input.bots ?? []).map((bot) => [bot.id, bot] as const));
  const assignmentByThreadId = new Map(
    (input.threadAssignments ?? []).map((item) => [item.threadId, item] as const),
  );
  const workById = new Map<SilanWorkId, SilanWork>();
  for (const work of input.works ?? []) {
    if (!workById.has(work.id)) workById.set(work.id, work);
  }
  const coveredWorkIds = new Set<SilanWorkId>();
  const coveredThreadIds = new Set<ThreadId>();
  const waitItems: SilanNowWaitItem[] = [];
  const errorItems: SilanNowErrorItem[] = [];
  const workItems: SilanNowWorkItem[] = [];
  const doneItems: SilanNowDoneItem[] = [];

  for (const request of input.credentialRequests ?? []) {
    if (request.status !== "pending") continue;
    if (request.expiresAt !== null && parseMs(request.expiresAt) <= nowMs) continue;
    const botOrigin = request.origin?.kind === "botThread" ? request.origin : undefined;
    const assignment =
      botOrigin === undefined ? undefined : assignmentByThreadId.get(botOrigin.threadId);
    const botId = botOrigin?.botId ?? assignment?.botId ?? null;
    const bot = botId === null ? undefined : botById.get(botId);
    const conversationId = request.conversationId ?? assignment?.conversationId ?? undefined;
    if (botOrigin !== undefined) {
      coveredThreadIds.add(botOrigin.threadId);
      if (botOrigin.workId !== undefined) coveredWorkIds.add(botOrigin.workId);
    }

    waitItems.push({
      key: `credential-request:${request.id}`,
      recordedAtMs: parseMs(request.createdAt),
      title: request.label,
      actorName: bot?.name ?? null,
      botId,
      avatar: bot ? { seed: bot.avatar.seed, title: bot.name, summary: bot.summary } : null,
      fact: { kind: "reasonText", text: request.reason.trim() || request.label },
      primaryAction: null,
      secondaryAction: null,
      jumpTarget:
        conversationId !== undefined
          ? {
              kind: "conversation",
              conversationId,
              ...(botOrigin === undefined ? {} : { threadId: botOrigin.threadId }),
            }
          : botOrigin !== undefined
            ? { kind: "thread", threadId: botOrigin.threadId }
            : null,
    });
  }

  for (const decision of input.botDecisions ?? []) {
    if (decision.verdict !== "pendingUser") continue;
    const bot = botById.get(decision.botId);
    const linkedWork = decision.workId === null ? undefined : workById.get(decision.workId);
    const assignment = assignmentByThreadId.get(decision.threadId);
    const conversationId = linkedWork?.conversationId ?? assignment?.conversationId ?? undefined;
    if (decision.workId !== null) coveredWorkIds.add(decision.workId);
    coveredThreadIds.add(decision.threadId);

    waitItems.push({
      key: `bot-decision:${decision.id}`,
      recordedAtMs: parseMs(decision.createdAt),
      title: decision.prompt,
      actorName: bot?.name ?? null,
      botId: decision.botId,
      avatar: {
        seed: bot?.avatar.seed,
        title: bot?.name ?? decision.prompt,
        summary: bot?.summary,
      },
      fact: decision.reason
        ? { kind: "reasonText", text: decision.reason }
        : { kind: "botDecisionKind", decisionKind: decision.kind },
      primaryAction: {
        kind: "botDecision",
        decisionId: decision.id,
        decision: "approve",
        labelKind: "allow",
      },
      secondaryAction: {
        kind: "botDecision",
        decisionId: decision.id,
        decision: "deny",
        labelKind: "no",
      },
      jumpTarget: {
        kind: "thread",
        threadId: decision.threadId,
        ...(conversationId === undefined ? {} : { conversationId }),
      },
    });
  }

  for (const bot of input.bots ?? []) {
    if (bot.lifecycle !== "proposed" || bot.proposal === null) continue;
    waitItems.push({
      key: `bot-proposal:${bot.id}`,
      recordedAtMs: parseMs(bot.updatedAt),
      title: `${bot.name} · ${bot.summary}`,
      actorName: bot.name,
      botId: bot.id,
      avatar: { seed: bot.avatar.seed, title: bot.name, summary: bot.summary },
      fact: { kind: "reasonText", text: bot.proposal.rationale },
      primaryAction: {
        kind: "botProposal",
        botId: bot.id,
        expectedRevision: bot.revision,
        accept: true,
        labelKind: "allow",
      },
      secondaryAction: {
        kind: "botProposal",
        botId: bot.id,
        expectedRevision: bot.revision,
        accept: false,
        labelKind: "no",
      },
      jumpTarget: bot.proposal.sourceConversationId
        ? { kind: "conversation", conversationId: bot.proposal.sourceConversationId }
        : null,
    });
  }

  for (const work of workById.values()) {
    if (work.delegation?.threadId) coveredThreadIds.add(work.delegation.threadId);
    if (coveredWorkIds.has(work.id)) continue;

    const expired = work.status === "proposed" && parseMs(work.expiresAt) <= nowMs;
    const approval = expired ? "expired" : work.status;
    if (approval === "revoked") continue;

    const bot = work.botId === undefined ? undefined : botById.get(work.botId);
    const runnerInstanceId =
      work.delegation?.instanceId ?? work.approval?.selectedInstanceId ?? undefined;
    const actorName =
      bot?.name ??
      (runnerInstanceId === undefined ? null : formatSilanRunnerName(runnerInstanceId));
    const hasCompanion = bot !== undefined || runnerInstanceId !== undefined;
    const avatar: SilanCompanionAvatarInput = {
      seed: bot?.avatar.seed,
      title: bot?.name ?? work.title,
      summary: bot?.summary ?? work.goal,
      runnerInstanceId,
    };

    const execution = work.delegation?.status;
    const result = work.delegation?.result;
    const resultStatus = result?.status === "awaitingVerification" ? "executed" : result?.status;
    const reviewable =
      (approval === "approved" || approval === "expired") &&
      (resultStatus === "verified" || resultStatus === "verificationFailed");
    const boundaryRejectable =
      Boolean(work.acceptance?.length) &&
      (approval === "approved" || approval === "expired") &&
      resultStatus === "boundaryViolation";
    const resultChanged = Boolean(
      result?.verification?.criteria.some(
        (criterion) => criterion.status === "fail" && criterion.reason === "resultChanged",
      ),
    );
    const canAccept = reviewable && !resultChanged;
    const canReject = reviewable || boundaryRejectable;
    const effectiveOptions = resolveEffectiveWorkOptions(work);

    const conversationJump: SilanNowJumpTarget = {
      kind: "conversation",
      conversationId: work.conversationId,
      ...(work.delegation?.threadId === undefined ? {} : { threadId: work.delegation.threadId }),
    };

    const makeWorkAction = (
      action: "approve" | "revoke" | "accept" | "reject",
      labelKind: "allow" | "no" | "accept" | "reject",
      extra: Partial<Extract<SilanNowDecisionAction, { readonly kind: "work" }>> = {},
    ): SilanNowDecisionAction => ({
      kind: "work",
      action,
      labelKind,
      conversationId: work.conversationId,
      workId: work.id,
      expectedRevision: work.revision,
      ...extra,
    });

    const threadOrConvJump: SilanNowJumpTarget = work.delegation?.threadId
      ? { kind: "thread", threadId: work.delegation.threadId, conversationId: work.conversationId }
      : conversationJump;
    const pushWorkWait = (
      recordedAtMs: number,
      fact: SilanNowWaitFact,
      primaryAction: SilanNowDecisionAction | null,
      secondaryAction: SilanNowDecisionAction | null,
      jumpTarget: SilanNowJumpTarget = conversationJump,
      itemAvatar: SilanCompanionAvatarInput | null = avatar,
    ) => {
      waitItems.push({
        key: `work:${work.id}`,
        recordedAtMs,
        title: work.title,
        actorName,
        avatar: itemAvatar,
        fact,
        primaryAction,
        secondaryAction,
        jumpTarget,
      });
    };

    if (approval === "proposed") {
      pushWorkWait(
        parseMs(work.approval?.at ?? work.expiresAt),
        resolveWorkWaitFact(work),
        makeWorkAction("approve", "allow", {
          ...(work.approval?.selectedInstanceId === undefined
            ? {}
            : { instanceId: work.approval.selectedInstanceId }),
          ...(work.approval?.selectedModel === undefined
            ? {}
            : { model: work.approval.selectedModel }),
          ...(effectiveOptions === undefined ? {} : { options: effectiveOptions }),
        }),
        makeWorkAction("revoke", "no"),
        conversationJump,
        hasCompanion ? avatar : null,
      );
      continue;
    }

    if (resultStatus === "boundaryViolation") {
      pushWorkWait(
        parseMs(work.approval?.boundary?.at ?? work.delegation?.finishedAt),
        {
          kind: "boundary",
          paths: work.approval?.boundary?.writes ?? [],
          ...(work.approval?.boundary?.summary === undefined
            ? {}
            : { summary: work.approval.boundary.summary }),
        },
        null,
        canReject && work.delegation
          ? makeWorkAction("reject", "reject", { attempt: work.delegation.attempt })
          : null,
      );
      continue;
    }

    if (canAccept || canReject) {
      pushWorkWait(
        parseMs(work.delegation?.finishedAt ?? work.approval?.at),
        { kind: "review", allPassed: resultStatus === "verified" },
        canAccept && work.delegation
          ? makeWorkAction("accept", "accept", { attempt: work.delegation.attempt })
          : null,
        canReject && work.delegation
          ? makeWorkAction("reject", "reject", { attempt: work.delegation.attempt })
          : null,
      );
      continue;
    }

    if (execution === "clarification") {
      const latestClarification = work.delegation?.events.at(-1)?.text?.trim();
      pushWorkWait(
        parseMs(work.delegation?.events.at(-1)?.at ?? work.delegation?.requestedAt),
        { kind: "clarification", ...(latestClarification ? { text: latestClarification } : {}) },
        null,
        null,
        threadOrConvJump,
      );
      continue;
    }

    const autoStartStatus =
      approval === "approved" && !expired && work.delegation === undefined
        ? work.approval?.autoStart?.status
        : undefined;

    if (
      execution === "starting" ||
      execution === "running" ||
      autoStartStatus === "queued_to_start"
    ) {
      const progress = input.workProgressById?.get(work.id) ?? work.delegation?.progress;
      workItems.push({
        key: `work:${work.id}`,
        startedAtMs: parseMs(
          work.delegation?.startedAt ?? work.delegation?.requestedAt ?? work.approval?.at,
        ),
        actorName,
        botId: bot?.id ?? null,
        taskTitle: work.title,
        avatar,
        fact:
          autoStartStatus === "queued_to_start"
            ? { kind: "queued" }
            : resolveWorkProgressFact(work, progress),
        jumpTarget: conversationJump,
      });
      continue;
    }

    if (
      execution === "failed" ||
      execution === "needsVerification" ||
      resultStatus === "verificationFailed" ||
      autoStartStatus === "blocked"
    ) {
      const failedCriterion = result?.verification?.criteria.find((c) => c.status === "fail");
      const latestErrorText =
        work.delegation?.events.at(-1)?.text?.trim() ?? work.approval?.autoStart?.reason?.trim();
      const fact: SilanNowErrorFact =
        execution === "needsVerification"
          ? { kind: "needsVerification" }
          : resultStatus === "verificationFailed"
            ? {
                kind: "verificationFailed",
                ...(failedCriterion ? { criterion: failedCriterion.description } : {}),
              }
            : latestErrorText
              ? { kind: "detail", text: latestErrorText }
              : { kind: "executionFailed" };

      const retryInstanceId = work.delegation?.instanceId ?? work.approval?.selectedInstanceId;
      const retryModel = work.delegation?.model ?? work.approval?.selectedModel;
      const canRetry =
        approval === "approved" &&
        !expired &&
        (execution === "failed" || autoStartStatus === "blocked") &&
        retryInstanceId !== undefined &&
        retryModel !== undefined;
      errorItems.push({
        key: `work:${work.id}`,
        recordedAtMs: parseMs(
          work.delegation?.finishedAt ??
            work.delegation?.events.at(-1)?.at ??
            work.delegation?.requestedAt ??
            work.approval?.at,
        ),
        actorName,
        botId: bot?.id ?? null,
        taskTitle: work.title,
        avatar,
        fact,
        jumpTarget: threadOrConvJump,
        retryAction:
          canRetry && retryInstanceId !== undefined && retryModel !== undefined
            ? {
                conversationId: work.conversationId,
                workId: work.id,
                expectedRevision: work.revision,
                instanceId: retryInstanceId,
                model: retryModel,
                ...(effectiveOptions === undefined ? {} : { options: effectiveOptions }),
              }
            : null,
      });
      continue;
    }

    const isDoneStatus =
      approval === "completed" ||
      resultStatus === "executed" ||
      resultStatus === "verified" ||
      resultStatus === "userAccepted";
    if (isDoneStatus && !isSilanWorkResultConsumed(work)) {
      const finishedAtMs = parseMs(work.delegation?.finishedAt ?? work.approval?.at);
      const key = `work-done:${work.id}:${work.revision}`;
      if (finishedAtMs >= startMs && finishedAtMs < endMs && !input.dismissedDoneKeys?.has(key)) {
        const progress = input.workProgressById?.get(work.id) ?? work.delegation?.progress;
        const criteria = result?.verification?.criteria;
        const filesCount = result?.files.length ?? progress?.files.length ?? 0;
        const fact: SilanNowDoneFact =
          progress?.tests && progress.tests.total > 0 && progress.tests.failed === 0
            ? { kind: "tests", passed: progress.tests.passed, total: progress.tests.total }
            : criteria?.length
              ? {
                  kind: "checks",
                  passed: criteria.filter((item) => item.status === "pass").length,
                  total: criteria.length,
                }
              : filesCount > 0
                ? { kind: "files", count: filesCount }
                : { kind: "completed" };
        doneItems.push({
          key,
          finishedAtMs,
          title: work.title,
          fact,
          jumpTarget: conversationJump,
        });
      }
    }
  }

  for (const thread of input.threads) {
    if (thread.deletedAt !== null || thread.archivedAt !== null) continue;
    if (thread.lineage.relationshipToParent === "subagent" || coveredThreadIds.has(thread.id))
      continue;
    if (input.delegatedUnderParentKeys?.has(`${thread.environmentId}:${thread.id}`)) continue;
    if (effectiveSnoozed(thread, { now: nowIso })) continue;

    const assignment = assignmentByThreadId.get(thread.id);
    const bot = assignment ? botById.get(assignment.botId) : undefined;
    const title = (assignment?.headline ?? thread.title ?? "").trim();
    if (!title) continue;

    const actorBase = { actorName: bot?.name ?? null, botId: bot?.id ?? null };
    const avatar: SilanCompanionAvatarInput = {
      seed: bot?.avatar.seed,
      title: bot?.name ?? title,
      summary: bot?.summary,
      runnerInstanceId: bot ? undefined : "codex",
    };
    const jumpTarget: SilanNowJumpTarget = {
      kind: "thread",
      threadId: thread.id,
      ...(assignment?.conversationId ? { conversationId: assignment.conversationId } : {}),
    };
    const settled =
      thread.settledOverride === "settled" ||
      (thread.settledOverride !== "active" && thread.settledAt !== null);
    const waitingOnPlan =
      !settled &&
      thread.interactionMode === "plan" &&
      thread.hasActionableProposedPlan &&
      !isThreadWorking(thread);

    if (
      thread.hasPendingApprovals ||
      thread.hasPendingUserInput ||
      thread.pendingSubagentRequest != null ||
      waitingOnPlan
    ) {
      const pendingKind = waitingOnPlan
        ? "plan"
        : thread.hasPendingUserInput
          ? "input"
          : "approval";
      waitItems.push({
        key: `thread:${thread.id}`,
        recordedAtMs: parseMs(thread.pendingUserInputAt ?? thread.latestUserMessageAt),
        title,
        ...actorBase,
        avatar,
        fact: { kind: "threadPending", pendingKind },
        primaryAction: null,
        secondaryAction: null,
        jumpTarget,
      });
      continue;
    }

    if (isThreadWorking(thread)) {
      workItems.push({
        key: `thread:${thread.id}`,
        startedAtMs: parseMs(thread.latestRun?.startedAt ?? thread.latestUserMessageAt),
        ...actorBase,
        taskTitle: title,
        avatar,
        fact: { kind: "active" },
        jumpTarget,
      });
      continue;
    }

    if (!settled && hasUnseenRunFailure(thread)) {
      errorItems.push({
        key: `thread:${thread.id}`,
        recordedAtMs: parseMs(thread.latestRun?.completedAt ?? thread.latestUserMessageAt),
        ...actorBase,
        taskTitle: title,
        avatar,
        fact: { kind: "executionFailed" },
        jumpTarget,
        retryAction: null,
      });
      continue;
    }

    if (thread.latestRun?.status === "completed" && !isSilanBotChildThreadConsumed(assignment)) {
      const finishedAtMs = parseMs(thread.latestRun.completedAt);
      const key = `thread-done:${thread.id}:${thread.latestRun.completedAt ?? ""}`;
      if (finishedAtMs >= startMs && finishedAtMs < endMs && !input.dismissedDoneKeys?.has(key)) {
        doneItems.push({ key, finishedAtMs, title, fact: { kind: "completed" }, jumpTarget });
      }
    }
  }

  if (waitItems.length > 0) {
    return { kind: "wait", items: waitItems.toSorted((a, b) => b.recordedAtMs - a.recordedAtMs) };
  }
  if (errorItems.length > 0) {
    return { kind: "err", items: errorItems.toSorted((a, b) => b.recordedAtMs - a.recordedAtMs) };
  }
  if (workItems.length > 0) {
    return { kind: "work", items: workItems.toSorted((a, b) => b.startedAtMs - a.startedAtMs) };
  }

  const reminderItems: SilanNowReminderItem[] = [];
  for (const { entry, temporal, spaceTitle } of input.agendaItems ?? []) {
    if (temporal.timeStatus !== "todo" && temporal.timeStatus !== "in_progress") continue;
    const refMs = parseMs(temporal.dueAt ?? temporal.endAt ?? temporal.startAt);
    const derivedOverdue = temporal.overdue || (refMs > 0 && refMs < nowMs);
    const fired = temporal.reminderState === "fired";
    const pendingRemindAt =
      temporal.reminderState === "armed" ? (temporal.nextRemindAt ?? temporal.remindAt) : null;
    const upcomingMs = parseMs(pendingRemindAt ?? temporal.dueAt ?? temporal.startAt);
    const upcoming =
      !fired &&
      !derivedOverdue &&
      temporal.reminderState !== "snoozed" &&
      temporal.reminderState !== "dismissed" &&
      upcomingMs > nowMs &&
      upcomingMs <= nowMs + SILAN_NOW_UPCOMING_WINDOW_MS;
    if (!fired && !upcoming && !(derivedOverdue && temporal.reminderState !== "snoozed")) continue;
    const sortMs = upcoming
      ? upcomingMs
      : parseMs(temporal.lastFiredAt ?? temporal.sortAt ?? temporal.updatedAt) || nowMs;
    reminderItems.push({
      key: `reminder:${temporal.lineageId}`,
      memoryId: entry.id,
      lineageId: temporal.lineageId,
      summary: entry.summary,
      nextStep: temporal.nextStep,
      spaceTitle: spaceTitle ?? null,
      dueAt: temporal.dueAt,
      startAt: temporal.startAt,
      allDay: temporal.allDay,
      overdue: derivedOverdue,
      fired,
      upcoming,
      remindAt: pendingRemindAt,
      sortMs,
    });
  }

  if (reminderItems.length > 0) {
    // Fired first, then overdue, then what is coming up soonest.
    const rank = (item: SilanNowReminderItem) => (item.fired ? 0 : item.upcoming ? 2 : 1);
    reminderItems.sort((a, b) => rank(a) - rank(b) || a.sortMs - b.sortMs);
    return { kind: "reminder", items: reminderItems };
  }
  if (doneItems.length > 0) {
    doneItems.sort((a, b) => b.finishedAtMs - a.finishedAtMs);
    return { kind: "done", item: doneItems[0]! };
  }
  return { kind: "idle" };
}

export function resolveSilanNowFeaturedBotId(nowState: SilanNowState): SilanBotId | null {
  return nowState.kind === "wait" || nowState.kind === "err" || nowState.kind === "work"
    ? (nowState.items[0]?.botId ?? null)
    : null;
}
