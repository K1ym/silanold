import { EnvironmentId, type ProjectId, type ServerProvider } from "@t3tools/contracts";
import type {
  SilanBotAccessLevel,
  SilanBotChange,
  SilanBotDecision,
  SilanBotGroupId,
  SilanBotId,
  SilanBotLiveActivity,
  SilanBotProjectRole,
  SilanBotRosterEntry,
  SilanBotRunner,
  SilanBotRunnerOverride,
  SilanBotRunnerScope,
  SilanBotTenancy,
  SilanGetBotRosterResult,
} from "@t3tools/contracts/silan/bots";
import type {
  SilanConversationId,
  SilanMessageId,
  SilanRevision,
  SilanSpaceId,
  SilanSpaceMountId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type {
  SilanNoteBlock,
  SilanNoteBlockData,
  SilanNoteMutation,
} from "@t3tools/contracts/silan/notes";
import type {
  SilanRunRequest,
  SilanRunSummary,
  SilanStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import type { SilanSpaceEntry, SilanSpaceMount } from "@t3tools/contracts/silan/spaces";
import * as Schema from "effect/Schema";

import { getSilanSpaceMonogram } from "../spaces/silanSpacesQuery";
import { pickPrimarySpaceMount } from "./groupState.logic";

export {
  applyGroupAtMention,
  buildGroupSilanRunRequest,
  buildGroupSilanTimelineEntries,
  buildMixedMergedGroupQueuePayload,
  clearBotGroupSearchOverlay,
  CREATE_GROUP_FORM_SECTION_ORDER,
  deriveBotAvatarRingState,
  detectGroupAtTrigger,
  extractLeadingGroupMentionTarget,
  filterAddableGroupBots,
  filterCancelledServerQueueMessages,
  isInternalGroupSeedMessage,
  planGroupQueueMerge,
  planGroupSpaceSwitch,
  resolveBotGroupOverlayState,
  resolveCreateGroupDialogMode,
  resolveGroupBoundSpace,
  resolveGroupDispatchTarget,
  summarizeGroupActiveWork,
  summarizeGroupMemberPresence,
  tokenizeGroupMentionText,
  validateBotGroupSearch,
  type BotAvatarRingState,
  type BotGroupDialog,
  type BotGroupSearch,
  type ConflictingGroupTemporaryBot,
  type CreateGroupDialogMode,
  type CreateGroupDraftInput,
  type CreateGroupValidationIssue,
  type GroupActiveWorkSummary,
  type GroupAtTrigger,
  type GroupMemberPresenceSummary,
  type GroupMentionToken,
  type GroupSilanTimelineEntry,
  type GroupSpaceSwitchPlan,
  type ResolvedGroupBoundSpace,
  type ResolvedGroupDispatchTarget,
} from "./groupState.logic";

const isEnvironmentId = Schema.is(EnvironmentId);

export function formatBotRunnerKey(runner: SilanBotRunner): string {
  return runner.kind === "codingCli"
    ? `${runner.instanceId}:${runner.model}`
    : `silanModel:${runner.model ?? ""}:${runner.reasoningEffort ?? ""}`;
}

export function formatBotRunnerShortName(
  runner: SilanBotRunner,
  providerLabelsByInstanceId: ReadonlyMap<string, string> | undefined,
  silanFallbackLabel: string,
): string {
  if (runner.kind === "silanModel") return runner.model ?? silanFallbackLabel;
  const instanceId = String(runner.instanceId);
  const mapped = providerLabelsByInstanceId?.get(instanceId);
  if (mapped) return mapped;
  const lower = instanceId.toLowerCase();
  if (lower.includes("claude")) return "Claude";
  if (lower.includes("codex")) return "Codex";
  if (lower.includes("cursor")) return "Cursor";
  return instanceId;
}

export type BotsIndexFlow = "create" | "draft" | "group";
export type BotsCreateTab = "template" | "blank" | "silan";
export interface BotsIndexSearch {
  readonly environmentId?: EnvironmentId;
  readonly flow?: BotsIndexFlow;
  readonly tab?: BotsCreateTab;
  readonly templateId?: string;
  readonly spaceId?: string;
  readonly groupId?: string;
  readonly withBotId?: string;
  readonly proposalBotId?: string;
  readonly keepBotId?: string;
}

export type BotDetailTab = "chat" | "tasks" | "skills" | "access";
export type BotDetailDialog = "keep" | "rename";
export interface BotDetailSearch {
  readonly environmentId?: EnvironmentId;
  readonly tab?: BotDetailTab;
  readonly dialog?: BotDetailDialog;
}

function readOptionalTrimmed(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function validateBotsIndexSearch(raw: Record<string, unknown>): BotsIndexSearch {
  const environmentId = isEnvironmentId(raw.environmentId) ? raw.environmentId : undefined;
  const flow =
    raw.flow === "create" || raw.flow === "draft" || raw.flow === "group" ? raw.flow : undefined;
  const tab =
    raw.tab === "template" || raw.tab === "blank" || raw.tab === "silan" ? raw.tab : undefined;
  const templateId = readOptionalTrimmed(raw.templateId);
  const spaceId = readOptionalTrimmed(raw.spaceId);
  const groupId = readOptionalTrimmed(raw.groupId);
  const withBotId = readOptionalTrimmed(raw.withBotId);
  const proposalBotId = readOptionalTrimmed(raw.proposalBotId);
  const keepBotId = readOptionalTrimmed(raw.keepBotId);
  return {
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(flow === undefined ? {} : { flow }),
    ...(tab === undefined ? {} : { tab }),
    ...(templateId === undefined ? {} : { templateId }),
    ...(spaceId === undefined ? {} : { spaceId }),
    ...(groupId === undefined ? {} : { groupId }),
    ...(withBotId === undefined ? {} : { withBotId }),
    ...(proposalBotId === undefined ? {} : { proposalBotId }),
    ...(keepBotId === undefined ? {} : { keepBotId }),
  };
}

export function validateBotDetailSearch(raw: Record<string, unknown>): BotDetailSearch {
  const environmentId = isEnvironmentId(raw.environmentId) ? raw.environmentId : undefined;
  const tab =
    raw.tab === "chat" || raw.tab === "tasks" || raw.tab === "skills" || raw.tab === "access"
      ? raw.tab
      : undefined;
  const dialog = raw.dialog === "keep" || raw.dialog === "rename" ? raw.dialog : undefined;
  return {
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(tab === undefined ? {} : { tab }),
    ...(dialog === undefined ? {} : { dialog }),
  };
}

export function resolveBotDetailDialogState(
  search: Pick<BotDetailSearch, "dialog">,
  localDialog: BotDetailDialog | null,
): BotDetailDialog | null {
  const searchDialog =
    search.dialog === "keep" || search.dialog === "rename" ? search.dialog : null;
  return localDialog ?? searchDialog;
}

export function clearBotDetailDialogSearch(search: BotDetailSearch): BotDetailSearch {
  return {
    ...(search.environmentId === undefined ? {} : { environmentId: search.environmentId }),
    ...(search.tab === undefined ? {} : { tab: search.tab }),
  };
}

export function shouldOpenCreateBotDialog(
  search: Pick<BotsIndexSearch, "flow">,
  customizingProposal: Pick<SilanBotRosterEntry, "id"> | null,
): boolean {
  return search.flow === "create" || search.flow === "draft" || customizingProposal !== null;
}

export function shouldGoBackOnBotsFlowCancel(input: {
  readonly mountedWithFlow: boolean;
  readonly canGoBack: boolean;
  readonly dismissedByCompletion: boolean;
}): boolean {
  if (input.dismissedByCompletion) return false;
  return input.mountedWithFlow && input.canGoBack;
}

export const SILAN_BOT_DRAFT_RUN_REQUEST: SilanRunRequest = { materials: [] };
export const SILAN_BOT_DRAFT_TIMEOUT_MS = 60_000;

export type BotDraftRunOutcome =
  | { readonly status: "pending" }
  | { readonly status: "completed" }
  | {
      readonly status: "failed";
      readonly failure: SilanRunSummary["failure"] | "interrupted";
    };

export function evaluateBotDraftRunOutcome(
  runs: ReadonlyMap<SilanMessageId, SilanRunSummary>,
): BotDraftRunOutcome {
  let hasActive = false;
  let hasCompleted = false;
  for (const run of runs.values()) {
    if (run.status === "failed") {
      return { status: "failed", failure: run.failure };
    }
    if (run.status === "interrupted") {
      return { status: "failed", failure: "interrupted" };
    }
    if (run.status === "queued" || run.status === "running") {
      hasActive = true;
    } else if (run.status === "completed") {
      hasCompleted = true;
    }
  }
  if (hasActive) {
    return { status: "pending" };
  }
  return hasCompleted ? { status: "completed" } : { status: "pending" };
}

export function shouldSubmitBotSkillNoteKeyDown(input: {
  readonly key: string;
  readonly shiftKey?: boolean;
  readonly isComposing: boolean;
  readonly keyCode: number;
}): boolean {
  return input.key === "Enter" && !input.shiftKey && !input.isComposing && input.keyCode !== 229;
}

export interface CreateBotTabDraft {
  readonly avatarSeed: string;
  readonly name: string;
  readonly summary: string;
  readonly instructions: string;
  readonly runner: SilanBotRunner | null;
  readonly tenancy: SilanBotTenancy;
  readonly tier2Open: boolean;
  readonly tier3Open: boolean;
}

export type CreateBotTabDraftMap = Readonly<
  Partial<Record<"template" | "blank", CreateBotTabDraft>>
>;

export function switchCreateBotTabDrafts(input: {
  readonly currentMode: BotsCreateTab;
  readonly nextMode: BotsCreateTab;
  readonly currentDraft: CreateBotTabDraft;
  readonly savedDrafts: CreateBotTabDraftMap;
}): {
  readonly nextSavedDrafts: CreateBotTabDraftMap;
  readonly restoredDraft: CreateBotTabDraft | null;
} {
  const nextSavedDrafts: CreateBotTabDraftMap =
    input.currentMode === "template" || input.currentMode === "blank"
      ? { ...input.savedDrafts, [input.currentMode]: input.currentDraft }
      : input.savedDrafts;
  const restoredDraft =
    input.nextMode === "template" || input.nextMode === "blank"
      ? (nextSavedDrafts[input.nextMode] ?? null)
      : null;
  return { nextSavedDrafts, restoredDraft };
}

export interface SilanBotStreamOverlay {
  readonly structuralRevision: number;
  readonly activitiesByBotId: ReadonlyMap<
    SilanBotId,
    {
      readonly sequence: number;
      readonly activity: SilanBotLiveActivity;
      readonly pendingDecision: SilanBotDecision | null | undefined;
    }
  >;
}

export const INITIAL_BOT_STREAM_OVERLAY: SilanBotStreamOverlay = {
  structuralRevision: 0,
  activitiesByBotId: new Map(),
};

export function reduceBotStreamOverlay(
  previous: SilanBotStreamOverlay,
  event: SilanStreamEvent,
): SilanBotStreamOverlay {
  if (event.type === "botsChanged" || event.type === "snapshot") {
    return {
      structuralRevision: previous.structuralRevision + 1,
      activitiesByBotId: previous.activitiesByBotId,
    };
  }
  if (event.type === "botActivityChanged") {
    const nextMap = new Map(previous.activitiesByBotId);
    nextMap.set(event.botId, {
      sequence: event.sequence,
      activity: event.activity,
      pendingDecision: event.pendingDecision,
    });
    return {
      structuralRevision: previous.structuralRevision,
      activitiesByBotId: nextMap,
    };
  }
  return previous;
}

export function applyBotStreamOverlayToRoster(
  roster: SilanGetBotRosterResult,
  overlay: SilanBotStreamOverlay,
): SilanGetBotRosterResult {
  if (overlay.activitiesByBotId.size === 0) return roster;

  let changedBots = false;
  const nextBots = roster.bots.map((bot) => {
    const entry = overlay.activitiesByBotId.get(bot.id);
    if (!entry || entry.sequence < roster.sequence) return bot;
    changedBots = true;
    return {
      ...bot,
      activity: entry.activity,
    };
  });

  let nextDecisions = roster.pendingDecisions;
  for (const [botId, entry] of overlay.activitiesByBotId) {
    if (entry.sequence < roster.sequence || entry.pendingDecision === undefined) continue;
    if (entry.pendingDecision === null) {
      const filtered = nextDecisions.filter((decision) => decision.botId !== botId);
      if (filtered.length !== nextDecisions.length) {
        nextDecisions = filtered;
      }
    } else {
      const decision = entry.pendingDecision;
      const existingIndex = nextDecisions.findIndex((item) => item.id === decision.id);
      if (decision.verdict === "pendingUser") {
        nextDecisions =
          existingIndex === -1
            ? [decision, ...nextDecisions]
            : nextDecisions.map((item, idx) => (idx === existingIndex ? decision : item));
      } else if (existingIndex !== -1) {
        nextDecisions = nextDecisions.filter((item) => item.id !== decision.id);
      }
    }
  }

  if (!changedBots && nextDecisions === roster.pendingDecisions) {
    return roster;
  }

  return {
    ...roster,
    bots: nextBots,
    pendingDecisions: nextDecisions,
  };
}

export interface CreateBotDraftInput {
  readonly name: string;
  readonly summary: string;
  readonly runner?: SilanBotRunner | null;
  readonly instanceId?: string;
  readonly model?: string;
}

export type CreateBotValidationIssue = "missingName" | "missingSummary" | "missingRunner";

export function validateCreateBotDraft(
  input: CreateBotDraftInput,
): CreateBotValidationIssue | null {
  if (input.name.trim().length === 0) return "missingName";
  if (input.summary.trim().length === 0) return "missingSummary";
  if (input.runner !== undefined) {
    if (input.runner === null) return "missingRunner";
    if (input.runner.kind === "silanModel") return null;
    if (
      String(input.runner.instanceId).trim().length === 0 ||
      String(input.runner.instanceId) === "t3code_no_provider" ||
      input.runner.model.trim().length === 0
    ) {
      return "missingRunner";
    }
    return null;
  }
  if (
    !input.instanceId ||
    input.instanceId.trim().length === 0 ||
    input.instanceId === "t3code_no_provider" ||
    !input.model ||
    input.model.trim().length === 0
  ) {
    return "missingRunner";
  }
  return null;
}

const BOT_CONTEXT_PREFIX = "[Silan Bot Context:";
const TASK_MESSAGE_MARKER = "Task / message:";

export function stripBotGuidancePrefix(text: string): string {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith(BOT_CONTEXT_PREFIX)) {
    return text;
  }
  const markerIndex = trimmed.lastIndexOf(TASK_MESSAGE_MARKER);
  if (markerIndex === -1) {
    return text;
  }
  const extracted = trimmed.slice(markerIndex + TASK_MESSAGE_MARKER.length).trim();
  return extracted.length > 0 ? extracted : text;
}

export interface ResolvedBotJoinedSpace {
  readonly spaceId: SilanSpaceId;
  readonly title: string;
  readonly monogram: string;
  readonly role: SilanBotProjectRole;
  readonly access: SilanBotAccessLevel;
  readonly whoCanAssign: "silanOnly" | "spaceLead";
  readonly maxHelpers: number;
  readonly isPureResearch: boolean;
  readonly mounts: ReadonlyArray<SilanSpaceMount>;
  readonly primaryMountTitle: string | null;
}

function formatMountShortLabel(mount: SilanSpaceMount): string {
  if (mount.label && mount.label.trim().length > 0) return mount.label.trim();
  if (mount.repoTitle && mount.repoTitle.trim().length > 0) return mount.repoTitle.trim();
  if (mount.workspaceRoot) {
    const base = mount.workspaceRoot.replace(/\/+$/u, "").split("/").at(-1);
    if (base) return base;
  }
  return mount.projectId;
}

export function isTemporaryBotSpaceLocked(
  bot: Pick<SilanBotRosterEntry, "tenancy" | "spaceId">,
): boolean {
  return bot.tenancy === "temporary" && bot.spaceId !== undefined && bot.spaceId !== null;
}

export function resolveBotJoinedSpaces(
  bot: Pick<SilanBotRosterEntry, "tenancy" | "spaceId" | "spaceMemberships" | "memberships">,
  spaces: ReadonlyArray<SilanSpaceEntry>,
): ReadonlyArray<ResolvedBotJoinedSpace> {
  const spacesById = new Map(spaces.map((space) => [space.id, space] as const));
  const explicit = bot.spaceMemberships ?? [];
  const result: Array<ResolvedBotJoinedSpace> = [];
  const seenSpaceIds = new Set<SilanSpaceId>();

  for (const membership of explicit) {
    if (seenSpaceIds.has(membership.spaceId)) continue;
    seenSpaceIds.add(membership.spaceId);
    const space = spacesById.get(membership.spaceId);
    const mounts = space?.mounts ?? [];
    const primaryMount = pickPrimarySpaceMount(mounts);
    const title = space?.title ?? membership.spaceId;
    result.push({
      spaceId: membership.spaceId,
      title,
      monogram: getSilanSpaceMonogram(title),
      role: membership.role,
      access: membership.role === "reviewer" ? "readOnly" : membership.access,
      whoCanAssign:
        membership.whoCanAssign === "spaceLead" || membership.whoCanAssign === "projectLead"
          ? "spaceLead"
          : "silanOnly",
      maxHelpers: membership.maxHelpers,
      isPureResearch: mounts.length === 0,
      mounts,
      primaryMountTitle: primaryMount ? formatMountShortLabel(primaryMount) : null,
    });
  }

  // Fallback for bots created before Space Slice B whose memberships only reference projectIds.
  if (result.length === 0 && bot.memberships.length > 0) {
    for (const projMembership of bot.memberships) {
      const matchedSpace = spaces.find((space) =>
        space.mounts.some((mount) => mount.projectId === projMembership.projectId),
      );
      if (!matchedSpace || seenSpaceIds.has(matchedSpace.id)) continue;
      seenSpaceIds.add(matchedSpace.id);
      const primaryMount = pickPrimarySpaceMount(matchedSpace.mounts);
      result.push({
        spaceId: matchedSpace.id,
        title: matchedSpace.title,
        monogram: getSilanSpaceMonogram(matchedSpace.title),
        role: projMembership.role,
        access: projMembership.role === "reviewer" ? "readOnly" : projMembership.access,
        whoCanAssign:
          projMembership.whoCanAssign === "spaceLead" ||
          projMembership.whoCanAssign === "projectLead"
            ? "spaceLead"
            : "silanOnly",
        maxHelpers: projMembership.maxHelpers,
        isPureResearch: matchedSpace.mounts.length === 0,
        mounts: matchedSpace.mounts,
        primaryMountTitle: primaryMount ? formatMountShortLabel(primaryMount) : null,
      });
    }
  }

  return result;
}

export type ResolvedBotLaunchTarget =
  | {
      readonly kind: "spaceMount";
      readonly spaceId: SilanSpaceId;
      readonly mountId: SilanSpaceMountId;
      readonly projectId: ProjectId;
      readonly spaceTitle: string;
      readonly mountTitle: string;
      readonly alreadyMember: boolean;
    }
  | {
      readonly kind: "pureResearchOnly";
      readonly spaceId: SilanSpaceId;
      readonly spaceTitle: string;
    }
  | {
      readonly kind: "legacyProject";
      readonly projectId: ProjectId;
    }
  | {
      readonly kind: "none";
    };

export function resolveBotLaunchTarget(input: {
  readonly bot: Pick<
    SilanBotRosterEntry,
    "tenancy" | "spaceId" | "spaceMemberships" | "memberships"
  >;
  readonly spaces: ReadonlyArray<SilanSpaceEntry>;
  readonly preferredSpaceId?: SilanSpaceId | null;
  readonly fallbackProjectId?: ProjectId | null;
}): ResolvedBotLaunchTarget {
  const joined = resolveBotJoinedSpaces(input.bot, input.spaces);
  const joinedIds = new Set(joined.map((item) => item.spaceId));

  const trySpace = (
    space: Pick<ResolvedBotJoinedSpace, "spaceId" | "title" | "mounts">,
    alreadyMember: boolean,
  ): Extract<ResolvedBotLaunchTarget, { kind: "spaceMount" }> | null => {
    const readyMounts = space.mounts.filter((m) => m.status === "ready" && !m.missing);
    const chosen = readyMounts.find((m) => m.isDefault) ?? readyMounts[0];
    if (!chosen) return null;
    return {
      kind: "spaceMount",
      spaceId: space.spaceId,
      mountId: chosen.id,
      projectId: chosen.projectId,
      spaceTitle: space.title,
      mountTitle: formatMountShortLabel(chosen),
      alreadyMember,
    };
  };

  if (input.preferredSpaceId) {
    const preferredJoined = joined.find((s) => s.spaceId === input.preferredSpaceId);
    if (preferredJoined) {
      const mounted = trySpace(preferredJoined, true);
      if (mounted) return mounted;
      return {
        kind: "pureResearchOnly",
        spaceId: preferredJoined.spaceId,
        spaceTitle: preferredJoined.title,
      };
    }
    const preferredSpace = input.spaces.find((s) => s.id === input.preferredSpaceId);
    if (preferredSpace && !isTemporaryBotSpaceLocked(input.bot)) {
      const mounted = trySpace(
        {
          spaceId: preferredSpace.id,
          title: preferredSpace.title,
          mounts: preferredSpace.mounts,
        },
        joinedIds.has(preferredSpace.id),
      );
      if (mounted) return mounted;
      return {
        kind: "pureResearchOnly",
        spaceId: preferredSpace.id,
        spaceTitle: preferredSpace.title,
      };
    }
  }

  for (const item of joined) {
    const mounted = trySpace(item, true);
    if (mounted) return mounted;
  }

  if (joined.length > 0) {
    return {
      kind: "pureResearchOnly",
      spaceId: joined[0]!.spaceId,
      spaceTitle: joined[0]!.title,
    };
  }

  if (!isTemporaryBotSpaceLocked(input.bot)) {
    for (const space of input.spaces) {
      const mounted = trySpace(
        { spaceId: space.id, title: space.title, mounts: space.mounts },
        false,
      );
      if (mounted) return mounted;
    }
  }

  const firstLegacyProject = input.bot.memberships[0]?.projectId ?? input.fallbackProjectId ?? null;
  if (firstLegacyProject) {
    return { kind: "legacyProject", projectId: firstLegacyProject };
  }

  return { kind: "none" };
}

type BotRunnerAvailability =
  | { readonly kind: "ready"; readonly providerLabel: string }
  | {
      readonly kind: "unauthenticated" | "notInstalled" | "disabled" | "unavailable";
      readonly providerLabel: string;
    };

function isModelAdvertisedByProvider(provider: ServerProvider, model: string): boolean {
  return (
    provider.models.length === 0 ||
    provider.models.some(
      (candidate) =>
        candidate.slug === model ||
        candidate.aliases?.some((alias) => alias.toLowerCase() === model.toLowerCase()),
    )
  );
}

interface ResolvedEffectiveBotRunner {
  readonly runner: SilanBotRunner;
  readonly isOverride: boolean;
  readonly overrideScope: SilanBotRunnerScope | null;
}

/** Resolves the Bot's active runner for a Group or conversation (group override > conversation override > default). */
export function resolveEffectiveBotRunner(input: {
  readonly bot: Pick<SilanBotRosterEntry, "id" | "defaultRunner">;
  readonly runnerOverrides?: ReadonlyArray<SilanBotRunnerOverride> | undefined;
  readonly groupId?: SilanBotGroupId | null | undefined;
  readonly conversationId?: SilanConversationId | null | undefined;
}): ResolvedEffectiveBotRunner {
  const overrides = input.runnerOverrides ?? [];
  if (input.groupId) {
    const groupMatch = overrides.find(
      (item) =>
        item.botId === input.bot.id &&
        item.scope.kind === "group" &&
        item.scope.groupId === input.groupId,
    );
    if (groupMatch) {
      return { runner: groupMatch.runner, isOverride: true, overrideScope: groupMatch.scope };
    }
  }
  if (input.conversationId) {
    const convMatch = overrides.find(
      (item) =>
        item.botId === input.bot.id &&
        item.scope.kind === "conversation" &&
        item.scope.conversationId === input.conversationId,
    );
    if (convMatch) {
      return { runner: convMatch.runner, isOverride: true, overrideScope: convMatch.scope };
    }
  }
  return { runner: input.bot.defaultRunner, isOverride: false, overrideScope: null };
}

export function diagnoseBotRunnerAvailability(
  bot: Pick<SilanBotRosterEntry, "defaultRunner">,
  providers: ReadonlyArray<ServerProvider>,
  providerLabelsByInstanceId?: ReadonlyMap<string, string>,
  effectiveRunner?: SilanBotRunner,
  silanModelReady?: boolean,
): BotRunnerAvailability {
  const runner = effectiveRunner ?? bot.defaultRunner;
  if (runner.kind === "silanModel") {
    const providerLabel = "Silan";
    if (silanModelReady === false) {
      return { kind: "unavailable", providerLabel };
    }
    return { kind: "ready", providerLabel };
  }
  const instanceKey = String(runner.instanceId);
  const snapshot = providers.find((candidate) => candidate.instanceId === runner.instanceId);
  const providerLabel =
    snapshot?.displayName?.trim() || providerLabelsByInstanceId?.get(instanceKey) || instanceKey;

  if (providers.length === 0) {
    return { kind: "ready", providerLabel };
  }
  if (!snapshot) {
    return { kind: "unavailable", providerLabel };
  }
  if (!snapshot.installed) {
    return { kind: "notInstalled", providerLabel };
  }
  if (!snapshot.enabled) {
    return { kind: "disabled", providerLabel };
  }
  if (snapshot.auth.status === "unauthenticated") {
    return { kind: "unauthenticated", providerLabel };
  }
  if (
    (snapshot.status !== "ready" && snapshot.status !== "warning") ||
    !isModelAdvertisedByProvider(snapshot, runner.model)
  ) {
    return { kind: "unavailable", providerLabel };
  }
  return { kind: "ready", providerLabel };
}

function extractInlineNoteText(node: unknown): string {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object") return "";
  const record = node as Record<string, unknown>;
  if (typeof record.text === "string") return record.text;
  if (typeof record.label === "string") return record.label;
  if (Array.isArray(record.content)) {
    return record.content.map(extractInlineNoteText).join("");
  }
  return "";
}

export function extractSkillNoteBlockPlainText(block: SilanNoteBlockData): string {
  return block.content.map(extractInlineNoteText).join("").trim();
}

const normalizeInstructionText = (text: string) =>
  text
    .replace(/^[\s>*#\-•\d.)]+/u, "")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();

/**
 * True when a skill-note paragraph only repeats the Bot's standing instructions, which the
 * page already shows above the note; it would otherwise render the same rules twice.
 */
export function skillNoteBlockRepeatsInstructions(
  blockText: string,
  instructions: string,
): boolean {
  const block = normalizeInstructionText(blockText);
  if (block.length === 0) return false;
  const whole = normalizeInstructionText(instructions);
  if (whole.length === 0) return false;
  if (block === whole) return true;
  return instructions
    .split(/\n+/u)
    .map(normalizeInstructionText)
    .some((paragraph) => paragraph.length > 0 && paragraph === block);
}

export function buildBotInstructionsUpdateChange(input: {
  readonly botId: SilanBotId;
  readonly expectedRevision: SilanRevision;
  readonly currentInstructions: string;
  readonly nextInstructions: string;
}): Extract<SilanBotChange, { action: "update" }> | null {
  const normalized = input.nextInstructions.trim();
  if (normalized === input.currentInstructions.trim()) {
    return null;
  }
  return {
    action: "update",
    botId: input.botId,
    expectedRevision: input.expectedRevision,
    instructions: normalized,
  };
}

export function buildSkillNoteBlockEditMutation(input: {
  readonly objectId: SilanWorkObjectId;
  readonly expectedRevision: SilanRevision;
  readonly block: {
    readonly id: SilanNoteBlock["id"];
    readonly data: SilanNoteBlockData;
  };
  readonly nextText: string;
}): Extract<SilanNoteMutation, { action: "edit" }> | null {
  const trimmed = input.nextText.trim();
  if (trimmed.length === 0) {
    return buildSkillNoteBlockDeleteMutation({
      objectId: input.objectId,
      expectedRevision: input.expectedRevision,
      blockId: input.block.id,
    });
  }
  if (trimmed === extractSkillNoteBlockPlainText(input.block.data)) {
    return null;
  }
  return {
    action: "edit",
    objectId: input.objectId,
    expectedRevision: input.expectedRevision,
    blocks: [
      {
        action: "put",
        block: {
          ...input.block.data,
          content: [{ type: "text", text: trimmed }],
        } as unknown as SilanNoteBlockData,
      },
    ],
  };
}

export function buildSkillNoteBlockDeleteMutation(input: {
  readonly objectId: SilanWorkObjectId;
  readonly expectedRevision: SilanRevision;
  readonly blockId: SilanNoteBlock["id"];
}): Extract<SilanNoteMutation, { action: "edit" }> {
  return {
    action: "edit",
    objectId: input.objectId,
    expectedRevision: input.expectedRevision,
    blocks: [{ action: "delete", blockId: input.blockId }],
  };
}

export type BotPermissionTier = "readOnlyAdvisor" | "isolatedBranch" | "leadCoordinator";

export function resolveBotPermissionTier(
  space: Pick<ResolvedBotJoinedSpace, "role" | "access">,
): BotPermissionTier {
  if (space.access === "readOnly" || space.role === "reviewer") {
    return "readOnlyAdvisor";
  }
  if (space.role === "lead") {
    return "leadCoordinator";
  }
  return "isolatedBranch";
}

export function botPermissionTierToGovernancePatch(tier: BotPermissionTier): {
  readonly role: SilanBotProjectRole;
  readonly access: SilanBotAccessLevel;
  readonly maxHelpers: number;
} {
  switch (tier) {
    case "readOnlyAdvisor":
      return { role: "reviewer", access: "readOnly", maxHelpers: 0 };
    case "isolatedBranch":
      return { role: "member", access: "workspaceWrite", maxHelpers: 0 };
    case "leadCoordinator":
      return { role: "lead", access: "workspaceWrite", maxHelpers: 3 };
  }
}

export function shouldUseLightDirectBotChat(input: {
  readonly botRunnerKind: SilanBotRunner["kind"];
  readonly hasActiveDirectAssignment: boolean;
  readonly launchTarget: ResolvedBotLaunchTarget;
}): boolean {
  if (input.botRunnerKind === "silanModel") {
    return true;
  }
  if (input.hasActiveDirectAssignment) {
    return false;
  }
  return input.launchTarget.kind === "pureResearchOnly" || input.launchTarget.kind === "none";
}

export type BotDirectDispatchReadiness =
  | { readonly kind: "ready" }
  | {
      readonly kind: "needsMount";
      readonly spaceId: SilanSpaceId;
      readonly spaceTitle: string;
    }
  | { readonly kind: "needsSpace" };

export function resolveBotDirectDispatchReadiness(input: {
  readonly hasActiveDirectAssignment: boolean;
  readonly launchTarget: ResolvedBotLaunchTarget;
  readonly botRunnerKind?: SilanBotRunner["kind"];
}): BotDirectDispatchReadiness {
  if (input.botRunnerKind === "silanModel") {
    return { kind: "ready" };
  }
  if (input.hasActiveDirectAssignment) {
    return { kind: "ready" };
  }
  if (input.launchTarget.kind === "pureResearchOnly") {
    return {
      kind: "needsMount",
      spaceId: input.launchTarget.spaceId,
      spaceTitle: input.launchTarget.spaceTitle,
    };
  }
  if (input.launchTarget.kind === "none") {
    return { kind: "needsSpace" };
  }
  return { kind: "ready" };
}

export interface DraftBotSpaceRowLike {
  readonly rowKey: string;
  readonly spaceId: SilanSpaceId;
  readonly role: SilanBotProjectRole;
}

export function applyPrimaryBotSpaceSelection<T extends DraftBotSpaceRowLike>(input: {
  readonly rows: ReadonlyArray<T>;
  readonly nextSpaceId: SilanSpaceId | null;
  readonly defaultRole: SilanBotProjectRole;
  readonly makeRowKey: () => string;
}): ReadonlyArray<DraftBotSpaceRowLike> {
  if (input.nextSpaceId === null) {
    return input.rows.length <= 1 ? [] : input.rows.slice(1);
  }
  const existingIndex = input.rows.findIndex((row) => row.spaceId === input.nextSpaceId);
  if (existingIndex === 0) {
    return input.rows;
  }
  if (existingIndex > 0) {
    const matched = input.rows[existingIndex]!;
    return [matched, ...input.rows.slice(0, existingIndex), ...input.rows.slice(existingIndex + 1)];
  }
  if (input.rows.length === 0) {
    return [
      {
        rowKey: input.makeRowKey(),
        spaceId: input.nextSpaceId,
        role: input.defaultRole,
      },
    ];
  }
  const [first, ...rest] = input.rows;
  return [{ ...first!, spaceId: input.nextSpaceId }, ...rest];
}
