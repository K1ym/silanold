import {
  type SilanCompanionAvatarInput,
  type SilanSidebarProjectChild,
  type SilanSidebarProjectRow,
  type SilanSidebarRingState,
} from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import {
  silanBotRunnerInstanceId,
  type SilanBotGroup,
  type SilanBotId,
  type SilanBotRosterEntry,
} from "@t3tools/contracts/silan/bots";
import type {
  SilanConversation,
  SilanConversationId,
  SilanRevision,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type {
  SilanMountableProject,
  SilanSpaceEntry,
  SilanSpaceMount,
} from "@t3tools/contracts/silan/spaces";

import { getSilanSpaceMonogram } from "./silanSpacesQuery";

/**
 * Silan 1 hides the Workflows tab and section on the Space page while keeping
 * the data contract and view implementation ready for activation.
 */
export const SILAN_SPACE_WORKFLOWS_ENABLED = false;

export type SilanSpaceStatus = "active" | "paused" | "completed" | "abandoned";

export type SilanSpaceTab = "overview" | "topics" | "notes" | "companions" | "workflows";

export const SILAN_SPACE_SEAL_TONES = ["cobalt", "ochre", "moss", "brick"] as const;
export type SilanSpaceSealTone = (typeof SILAN_SPACE_SEAL_TONES)[number];

/**
 * Deterministically assigns a ring tone from the Silan token palette per Space.
 */
export function resolveSilanSpaceSealTone(seed: string): SilanSpaceSealTone {
  const normalized = seed.trim() || "space";
  let hash = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    hash = Math.imul(hash, 131) + normalized.charCodeAt(i);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  const index = (hash >>> 0) % SILAN_SPACE_SEAL_TONES.length;
  return SILAN_SPACE_SEAL_TONES[index]!;
}

/**
 * Formats an absolute filesystem path cleanly for Space mount chips (`~/…`).
 */
export function shortenSilanDisplayPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return "";
  const slashNormalized = trimmed.replace(/\\/gu, "/");
  const homeShortened = slashNormalized
    .replace(/^\/(?:home|Users)\/[^/]+(?=\/|$)/u, "~")
    .replace(/^[A-Za-z]:\/Users\/[^/]+(?=\/|$)/u, "~");

  if (homeShortened.length <= 42) {
    return homeShortened;
  }

  const parts = homeShortened.split("/").filter((part) => part.length > 0);
  if (parts.length >= 3) {
    const head = homeShortened.startsWith("~") ? "~" : `/${parts[0]}`;
    const tail = parts.at(-1)!;
    const parent = parts.at(-2)!;
    const twoSeg = `${head}/…/${parent}/${tail}`;
    return twoSeg.length <= 44 ? twoSeg : `${head}/…/${tail}`;
  }
  return homeShortened;
}

export interface SilanSpaceProgress {
  readonly whereWeAre: string;
  readonly blockedOn: string | null;
  readonly nextStep: string | null;
  readonly updatedAt: string;
  readonly updatedBy: "silan" | "user";
}

export interface SilanSpaceWorkflowStub {
  readonly id: string;
  readonly title: string;
  readonly scheduleLabel: string;
  readonly enabled: boolean;
}

export interface SilanSpaceRecord {
  readonly id: SilanSpaceId;
  readonly revision: SilanRevision;
  readonly title: string;
  readonly monogram: string;
  readonly goal: string;
  readonly status: SilanSpaceStatus;
  readonly adopted: boolean;
  readonly origin: SilanSpaceEntry["origin"];
  readonly originConversationId: SilanConversationId | null;
  readonly pinned: boolean;
  readonly progress: SilanSpaceProgress;
  readonly mounts: ReadonlyArray<SilanSpaceMount>;
  readonly mountProjectIds: ReadonlyArray<ProjectId>;
  readonly botIds: ReadonlyArray<SilanBotId>;
  readonly workflows: ReadonlyArray<SilanSpaceWorkflowStub>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SilanSpaceProposalReceipt {
  readonly state: "accepted" | "dismissed" | "undone";
  readonly spaceId: SilanSpaceId;
  readonly spaceTitle: string;
  readonly suggestedGoal: string;
  readonly updatedAt: string;
}

export interface SilanSpaceLocalPrefs {
  readonly pinnedSpaceIds: ReadonlyArray<string>;
  readonly spaceBotIds: Readonly<Record<string, ReadonlyArray<SilanBotId>>>;
  readonly proposalReceipts: Readonly<Record<string, SilanSpaceProposalReceipt>>;
}

export const EMPTY_SILAN_SPACE_PREFS: SilanSpaceLocalPrefs = {
  pinnedSpaceIds: [],
  spaceBotIds: {},
  proposalReceipts: {},
};

export interface SilanSidebarSpaceRow {
  readonly id: SilanSpaceId;
  readonly title: string;
  readonly monogram: string;
  readonly goal: string;
  readonly status: SilanSpaceStatus;
  readonly pinned: boolean;
  readonly ringState: SilanSidebarRingState;
  readonly leadBot: {
    readonly id: SilanBotId;
    readonly name: string;
    readonly avatar: SilanCompanionAvatarInput;
  } | null;
  readonly waitingCount: number;
  readonly failedCount: number;
  readonly workingCount: number;
  readonly topicCount: number;
  readonly mountCount: number;
  readonly activeChildren: ReadonlyArray<SilanSidebarProjectChild>;
}

export interface SilanSidebarLooseTopicRow {
  readonly id: SilanConversationId;
  readonly title: string | null;
  readonly pinned: boolean;
  readonly busy: boolean;
  readonly updatedAt: string;
}

export interface SilanMountShareTarget {
  readonly spaceId: SilanSpaceId;
  readonly spaceTitle: string;
}

export type SilanSpaceDelegationMountState =
  | { readonly kind: "unmounted" }
  | { readonly kind: "single"; readonly projectId: ProjectId }
  | { readonly kind: "multiple"; readonly projectIds: ReadonlyArray<ProjectId> };

export interface SilanResolvedSpaceProposal {
  readonly proposalKey: string;
  readonly candidateSpace?: SilanSpaceEntry;
  readonly conversationId: SilanConversationId;
  readonly suggestedTitle: string;
  readonly suggestedGoal: string;
  readonly state: "pending" | "accepted" | "dismissed";
  readonly acceptedSpaceId?: SilanSpaceId;
  readonly acceptedSpaceTitle?: string;
}

const RING_PRIORITY: Readonly<Record<SilanSidebarRingState, number>> = {
  idle: 0,
  think: 1,
  work: 2,
  err: 3,
  wait: 4,
};

function pickMostUrgentRing(states: Iterable<SilanSidebarRingState>): SilanSidebarRingState {
  let best: SilanSidebarRingState = "idle";
  for (const state of states) {
    if (RING_PRIORITY[state] > RING_PRIORITY[best]) {
      best = state;
      if (best === "wait") return best;
    }
  }
  return best;
}

function parseIsoMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export type SilanSpaceDialog = "mount" | "edit";

export interface SpaceRouteSearch {
  readonly environmentId?: EnvironmentId;
  readonly tab?: SilanSpaceTab;
  readonly dialog?: SilanSpaceDialog;
}

export function resolveSpaceActiveTab(tab: SilanSpaceTab | undefined): SilanSpaceTab {
  if (
    tab === "overview" ||
    tab === "topics" ||
    tab === "notes" ||
    tab === "companions" ||
    (SILAN_SPACE_WORKFLOWS_ENABLED && tab === "workflows")
  ) {
    return tab;
  }
  return "overview";
}

export function resolveSpaceDialogFromSearch(search: SpaceRouteSearch): SilanSpaceDialog | null {
  return search.dialog === "mount" || search.dialog === "edit" ? search.dialog : null;
}

export function patchSpaceRouteSearch(
  current: SpaceRouteSearch,
  patch: {
    readonly tab?: SilanSpaceTab | undefined;
    readonly dialog?: SilanSpaceDialog | null | undefined;
  },
): SpaceRouteSearch {
  const nextTabRaw = "tab" in patch ? patch.tab : current.tab;
  const resolvedTab = nextTabRaw === undefined ? "overview" : resolveSpaceActiveTab(nextTabRaw);
  const nextTab = resolvedTab === "overview" ? undefined : resolvedTab;

  const nextDialogRaw = "dialog" in patch ? patch.dialog : current.dialog;
  const nextDialog =
    nextDialogRaw === "mount" || nextDialogRaw === "edit" ? nextDialogRaw : undefined;

  return {
    ...(current.environmentId === undefined ? {} : { environmentId: current.environmentId }),
    ...(nextTab === undefined ? {} : { tab: nextTab }),
    ...(nextDialog === undefined ? {} : { dialog: nextDialog }),
  };
}

export type SilanSpaceLoadViewState = "ready" | "loading" | "not-found";

export type SilanSpaceMutationOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly message?: string; readonly failure?: unknown };

export type SilanSpaceCreateOutcome =
  | { readonly ok: true; readonly spaceId: SilanSpaceId }
  | {
      readonly ok: false;
      readonly spaceId?: SilanSpaceId;
      readonly message?: string;
      readonly failure?: unknown;
    };

export async function applySpaceCreationMounts(input: {
  readonly spaceId: SilanSpaceId;
  readonly canMutateSpaceMount: boolean;
  readonly mountProjectIds?: ReadonlyArray<ProjectId> | undefined;
  readonly localMounts?: ReadonlyArray<SilanLocalMountDraft> | undefined;
  readonly attachProject: (args: {
    readonly spaceId: SilanSpaceId;
    readonly projectId: ProjectId;
    readonly isDefault: boolean;
    readonly sortOrder: number;
  }) => Promise<{ readonly _tag: "Success" | "Failure" }>;
  readonly createAndAttachProject: (args: {
    readonly spaceId: SilanSpaceId;
    readonly workspaceRoot: string;
    readonly title?: string;
    readonly isDefault: boolean;
    readonly sortOrder: number;
  }) => Promise<{ readonly _tag: "Success" | "Failure" }>;
}): Promise<SilanSpaceMutationOutcome> {
  const uniqueProjectIds = input.mountProjectIds ? [...new Set(input.mountProjectIds)] : [];
  const normalizedLocalMounts = (input.localMounts ?? [])
    .map((mount) => ({
      workspaceRoot: mount.workspaceRoot.trim().slice(0, 1_024),
      title: mount.title?.trim().slice(0, 256),
    }))
    .filter((mount) => mount.workspaceRoot.length > 0);

  if (uniqueProjectIds.length === 0 && normalizedLocalMounts.length === 0) {
    return { ok: true };
  }
  if (!input.canMutateSpaceMount) {
    return { ok: false };
  }

  for (const [index, projectId] of uniqueProjectIds.entries()) {
    const res = await input.attachProject({
      spaceId: input.spaceId,
      projectId,
      isDefault: index === 0,
      sortOrder: index,
    });
    if (res._tag === "Failure") {
      return { ok: false, failure: res };
    }
  }

  const startOrder = uniqueProjectIds.length;
  for (const [offset, mount] of normalizedLocalMounts.entries()) {
    const res = await input.createAndAttachProject({
      spaceId: input.spaceId,
      workspaceRoot: mount.workspaceRoot,
      ...(mount.title ? { title: mount.title } : {}),
      isDefault: startOrder === 0 && offset === 0,
      sortOrder: startOrder + offset,
    });
    if (res._tag === "Failure") {
      return { ok: false, failure: res };
    }
  }

  return { ok: true };
}

export type SilanSpaceDialogSubmitResult = void | boolean | SilanSpaceMutationOutcome;

export async function executeSpaceDialogSubmit(input: {
  readonly submit: () => SilanSpaceDialogSubmitResult | Promise<SilanSpaceDialogSubmitResult>;
  readonly onClose: () => void;
  readonly fallbackError: string;
  readonly formatFailure?: (failure: unknown) => string | null;
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
  try {
    const result = await input.submit();
    if (result === false) {
      return { ok: false, error: input.fallbackError };
    }
    if (result !== undefined && result !== true && !result.ok) {
      const fromFailure =
        result.failure !== undefined ? (input.formatFailure?.(result.failure) ?? null) : null;
      return {
        ok: false,
        error: result.message?.trim() || fromFailure?.trim() || input.fallbackError,
      };
    }
    input.onClose();
    return { ok: true };
  } catch (error) {
    const message =
      error instanceof Error && error.message.trim().length > 0
        ? error.message.trim()
        : input.formatFailure?.(error)?.trim() || input.fallbackError;
    return { ok: false, error: message };
  }
}

export function resolveSpacePageLoadState(input: {
  readonly selectionStatus: string;
  readonly environmentId: EnvironmentId | null;
  readonly hasSpace: boolean;
  readonly spacesPending: boolean;
}): SilanSpaceLoadViewState {
  if (input.hasSpace && input.environmentId !== null) {
    return "ready";
  }
  if (input.selectionStatus === "loading" || input.spacesPending) {
    return "loading";
  }
  return "not-found";
}

export function validateSpaceRouteSearch(search: Record<string, unknown>): SpaceRouteSearch {
  const environmentId =
    typeof search.environmentId === "string" && search.environmentId.trim().length > 0
      ? (search.environmentId.trim() as EnvironmentId)
      : undefined;
  const rawTab = search.tab;
  const tab: SilanSpaceTab | undefined =
    rawTab === "overview" ||
    rawTab === "topics" ||
    rawTab === "notes" ||
    rawTab === "companions" ||
    (SILAN_SPACE_WORKFLOWS_ENABLED && rawTab === "workflows")
      ? rawTab
      : undefined;
  const dialog = search.dialog === "mount" || search.dialog === "edit" ? search.dialog : undefined;
  return {
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(tab === undefined ? {} : { tab }),
    ...(dialog === undefined ? {} : { dialog }),
  };
}

export function buildSilanSpacesView(input: {
  readonly entries: ReadonlyArray<SilanSpaceEntry>;
  readonly prefs: SilanSpaceLocalPrefs;
}): ReadonlyArray<SilanSpaceRecord> {
  const { entries, prefs } = input;
  const pinnedSet = new Set(prefs.pinnedSpaceIds);
  const records: SilanSpaceRecord[] = [];

  for (const entry of entries) {
    if (entry.status === "candidate") continue;
    // Unadopted abandoned candidates were dismissed proposals, not real spaces.
    if (entry.status === "abandoned" && !entry.adopted) continue;

    const sortedMounts = [...entry.mounts].toSorted(
      (a, b) => Number(b.isDefault) - Number(a.isDefault) || a.sortOrder - b.sortOrder,
    );

    records.push({
      id: entry.id,
      revision: entry.revision,
      title: entry.title,
      monogram: getSilanSpaceMonogram(entry.title),
      goal: entry.goal,
      status: entry.status,
      adopted: entry.adopted,
      origin: entry.origin,
      originConversationId: entry.originConversationId,
      pinned: pinnedSet.has(entry.id),
      progress: {
        whereWeAre: entry.progressSummary ?? entry.goal,
        blockedOn: entry.blocker,
        nextStep: entry.nextStep,
        updatedAt: entry.updatedAt,
        updatedBy: entry.origin === "silanInferred" ? "silan" : "user",
      },
      mounts: sortedMounts,
      mountProjectIds: sortedMounts.map((mount) => mount.projectId),
      botIds: prefs.spaceBotIds[entry.id] ?? [],
      workflows: [],
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
    });
  }

  return records.toSorted((left, right) => {
    if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
    const leftOrder = left.status === "active" ? 0 : left.status === "paused" ? 1 : 2;
    const rightOrder = right.status === "active" ? 0 : right.status === "paused" ? 1 : 2;
    if (leftOrder !== rightOrder) return leftOrder - rightOrder;
    return parseIsoMs(right.updatedAt) - parseIsoMs(left.updatedAt);
  });
}

export function partitionSilanSidebarSpacesAndTopics(input: {
  readonly spaces: ReadonlyArray<SilanSpaceRecord>;
  readonly conversations: ReadonlyArray<SilanConversation>;
  readonly pinnedTopicIds?: ReadonlyArray<string>;
  readonly busyConversationIds?: ReadonlySet<SilanConversationId>;
  readonly projectRows?: ReadonlyArray<SilanSidebarProjectRow>;
  readonly bots?: ReadonlyArray<SilanBotRosterEntry>;
  readonly groups?: ReadonlyArray<Pick<SilanBotGroup, "conversationId">>;
}): {
  readonly activeSpaces: ReadonlyArray<SilanSidebarSpaceRow>;
  readonly settledSpaces: ReadonlyArray<SilanSidebarSpaceRow>;
  readonly otherTopics: ReadonlyArray<SilanSidebarLooseTopicRow>;
} {
  const projectRowById = new Map<ProjectId, SilanSidebarProjectRow>();
  for (const row of input.projectRows ?? []) {
    projectRowById.set(row.id, row);
  }

  const groupConversationIds = new Set<SilanConversationId>();
  for (const grp of input.groups ?? []) {
    if (grp.conversationId) {
      groupConversationIds.add(grp.conversationId);
    }
  }

  const conversationsBySpaceId = new Map<SilanSpaceId, SilanConversation[]>();
  const looseConversations: SilanConversation[] = [];
  for (const conv of input.conversations) {
    if (conv.lifecycle !== "active" || groupConversationIds.has(conv.id)) continue;
    const spaceId = conv.spaceId ?? null;
    if (spaceId !== null) {
      const bucket = conversationsBySpaceId.get(spaceId);
      if (bucket) {
        bucket.push(conv);
      } else {
        conversationsBySpaceId.set(spaceId, [conv]);
      }
    } else {
      looseConversations.push(conv);
    }
  }

  const busyIds = input.busyConversationIds ?? new Set<SilanConversationId>();
  const pinnedTopicSet = new Set(input.pinnedTopicIds ?? []);
  const botsById = new Map<SilanBotId, SilanBotRosterEntry>();
  for (const bot of input.bots ?? []) {
    botsById.set(bot.id, bot);
  }

  const activeSpaces: SilanSidebarSpaceRow[] = [];
  const settledSpaces: SilanSidebarSpaceRow[] = [];

  for (const space of input.spaces) {
    if (space.status === "abandoned") continue;

    const spaceConvs = (conversationsBySpaceId.get(space.id) ?? []).toSorted(
      (a, b) =>
        parseIsoMs(b.lastMessageAt ?? b.updatedAt) - parseIsoMs(a.lastMessageAt ?? a.updatedAt),
    );
    const mountRows = space.mountProjectIds
      .map((pid) => projectRowById.get(pid))
      .filter((row): row is SilanSidebarProjectRow => row !== undefined);

    const ringStates: SilanSidebarRingState[] = mountRows.map((r) => r.ringState);
    let workingCount = mountRows.reduce((sum, r) => sum + r.workingCount, 0);
    const waitingCount = mountRows.reduce((sum, r) => sum + r.waitingCount, 0);
    const failedCount = mountRows.reduce((sum, r) => sum + r.failedCount, 0);

    const children: SilanSidebarProjectChild[] = [];
    const seenChildKeys = new Set<string>();

    for (const conv of spaceConvs) {
      const isBusy = busyIds.has(conv.id);
      if (isBusy) {
        ringStates.push("work");
        workingCount += 1;
      }
      if (isBusy || children.length < 3) {
        const key = `space-conv:${conv.id}`;
        seenChildKeys.add(key);
        children.push({
          key,
          title: conv.title ?? "",
          ringState: isBusy ? "work" : "idle",
          actor: { kind: "you", runnerLabel: "" },
          jump: { kind: "conversation", conversationId: conv.id },
          sortAtMs: parseIsoMs(conv.lastMessageAt ?? conv.updatedAt),
        });
      }
    }

    for (const mRow of mountRows) {
      for (const child of mRow.activeChildren) {
        if (seenChildKeys.has(child.key)) continue;
        seenChildKeys.add(child.key);
        children.push(child);
      }
    }

    let leadBot = mountRows.find((r) => r.leadBot !== null)?.leadBot ?? null;
    if (!leadBot && space.botIds.length > 0) {
      const firstBot = botsById.get(space.botIds[0]!);
      if (firstBot) {
        leadBot = {
          id: firstBot.id,
          name: firstBot.name,
          avatar: {
            seed: firstBot.avatar.seed,
            title: firstBot.name,
            summary: firstBot.summary,
            runnerInstanceId: silanBotRunnerInstanceId(firstBot.defaultRunner),
          },
        };
      }
    }

    const row: SilanSidebarSpaceRow = {
      id: space.id,
      title: space.title,
      monogram: space.monogram || getSilanSpaceMonogram(space.title),
      goal: space.goal,
      status: space.status,
      pinned: space.pinned,
      ringState: space.status === "completed" ? "idle" : pickMostUrgentRing(ringStates),
      leadBot,
      waitingCount,
      failedCount,
      workingCount,
      topicCount: spaceConvs.length,
      mountCount: space.mounts.length,
      activeChildren: children.slice(0, 5),
    };

    if (space.status === "active" || space.status === "paused") {
      activeSpaces.push(row);
    } else {
      settledSpaces.push(row);
    }
  }

  const otherTopics: SilanSidebarLooseTopicRow[] = looseConversations
    .map((conv) => ({
      id: conv.id,
      title: conv.title,
      pinned: pinnedTopicSet.has(conv.id),
      busy: busyIds.has(conv.id),
      updatedAt: conv.lastMessageAt ?? conv.updatedAt,
    }))
    .toSorted((left, right) => {
      if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
      if (left.busy !== right.busy) return left.busy ? -1 : 1;
      return parseIsoMs(right.updatedAt) - parseIsoMs(left.updatedAt);
    });

  return { activeSpaces, settledSpaces, otherTopics };
}

export function computeMountSharingMap(
  spaces: ReadonlyArray<Pick<SilanSpaceRecord, "id" | "title" | "mountProjectIds">>,
): ReadonlyMap<ProjectId, ReadonlyArray<SilanMountShareTarget>> {
  const map = new Map<ProjectId, SilanMountShareTarget[]>();
  for (const space of spaces) {
    for (const projectId of space.mountProjectIds) {
      const list = map.get(projectId);
      const item: SilanMountShareTarget = { spaceId: space.id, spaceTitle: space.title };
      if (list) {
        if (!list.some((existing) => existing.spaceId === space.id)) {
          list.push(item);
        }
      } else {
        map.set(projectId, [item]);
      }
    }
  }
  return map;
}

export function resolveSpaceDelegationMountState(
  mountProjectIds: ReadonlyArray<ProjectId>,
): SilanSpaceDelegationMountState {
  if (mountProjectIds.length === 0) {
    return { kind: "unmounted" };
  }
  if (mountProjectIds.length === 1) {
    return { kind: "single", projectId: mountProjectIds[0]! };
  }
  return { kind: "multiple", projectIds: mountProjectIds };
}

export function resolveConversationSpaceProposal(input: {
  readonly conversationId: SilanConversationId | null | undefined;
  readonly conversationSpaceId?: SilanSpaceId | null | undefined;
  readonly entries: ReadonlyArray<SilanSpaceEntry>;
  readonly prefs: SilanSpaceLocalPrefs;
}): SilanResolvedSpaceProposal | null {
  const { conversationId, conversationSpaceId, entries, prefs } = input;
  if (!conversationId) return null;

  const candidate = entries.find(
    (entry) => entry.originConversationId === conversationId && entry.status === "candidate",
  );

  if (candidate) {
    const proposalKey = `${candidate.id}:${conversationId}`;
    const receipt = prefs.proposalReceipts[proposalKey];
    if (receipt?.state === "accepted") {
      return {
        proposalKey,
        candidateSpace: candidate,
        conversationId,
        suggestedTitle: receipt.spaceTitle || candidate.title,
        suggestedGoal: receipt.suggestedGoal || candidate.goal,
        state: "accepted",
        acceptedSpaceId: receipt.spaceId,
        acceptedSpaceTitle: receipt.spaceTitle || candidate.title,
      };
    }
    if (receipt?.state === "dismissed") {
      return {
        proposalKey,
        candidateSpace: candidate,
        conversationId,
        suggestedTitle: candidate.title,
        suggestedGoal: candidate.goal,
        state: "dismissed",
      };
    }
    if (conversationSpaceId) {
      const bound = entries.find((entry) => entry.id === conversationSpaceId);
      return {
        proposalKey,
        candidateSpace: candidate,
        conversationId,
        suggestedTitle: bound?.title ?? candidate.title,
        suggestedGoal: bound?.goal ?? candidate.goal,
        state: "accepted",
        acceptedSpaceId: conversationSpaceId,
        acceptedSpaceTitle: bound?.title ?? candidate.title,
      };
    }
    return {
      proposalKey,
      candidateSpace: candidate,
      conversationId,
      suggestedTitle: candidate.title,
      suggestedGoal: candidate.goal,
      state: "pending",
    };
  }

  // Check session receipts for accepted or dismissed/undone proposals after server status transitions.
  const receiptEntry = Object.entries(prefs.proposalReceipts).find(([key]) =>
    key.endsWith(`:${conversationId}`),
  );
  if (!receiptEntry) return null;
  const [proposalKey, receipt] = receiptEntry;
  const matchingServerEntry = entries.find((entry) => entry.id === receipt.spaceId);

  if (receipt.state === "undone" && matchingServerEntry) {
    return {
      proposalKey,
      candidateSpace: matchingServerEntry,
      conversationId,
      suggestedTitle: matchingServerEntry.title,
      suggestedGoal: matchingServerEntry.goal,
      state: "pending",
    };
  }

  if (receipt.state === "accepted") {
    return {
      proposalKey,
      ...(matchingServerEntry ? { candidateSpace: matchingServerEntry } : {}),
      conversationId,
      suggestedTitle: matchingServerEntry?.title ?? receipt.spaceTitle,
      suggestedGoal: matchingServerEntry?.goal ?? receipt.suggestedGoal,
      state: "accepted",
      acceptedSpaceId: receipt.spaceId,
      acceptedSpaceTitle: matchingServerEntry?.title ?? receipt.spaceTitle,
    };
  }

  if (receipt.state === "dismissed") {
    return {
      proposalKey,
      ...(matchingServerEntry ? { candidateSpace: matchingServerEntry } : {}),
      conversationId,
      suggestedTitle: matchingServerEntry?.title ?? receipt.spaceTitle,
      suggestedGoal: matchingServerEntry?.goal ?? receipt.suggestedGoal,
      state: "dismissed",
    };
  }

  return null;
}

export function applyProposalReceiptToPrefs(
  prefs: SilanSpaceLocalPrefs,
  proposalKey: string,
  receipt: SilanSpaceProposalReceipt,
): SilanSpaceLocalPrefs {
  return {
    ...prefs,
    proposalReceipts: {
      ...prefs.proposalReceipts,
      [proposalKey]: receipt,
    },
  };
}

export function filterMountableProjects(
  projects: ReadonlyArray<SilanMountableProject>,
  query: string,
): ReadonlyArray<SilanMountableProject> {
  const q = query.trim().toLowerCase();
  if (!q) return projects;
  return projects.filter(
    (project) =>
      project.title.toLowerCase().includes(q) || project.workspaceRoot.toLowerCase().includes(q),
  );
}

export function filterLinkableSpaceItems<T>(
  items: ReadonlyArray<T>,
  query: string,
  getLabel: (item: T) => string,
): ReadonlyArray<T> {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return items;
  return items.filter((item) => getLabel(item).toLowerCase().includes(normalized));
}

export interface SilanLocalMountDraft {
  readonly workspaceRoot: string;
  readonly title: string;
}

export function shouldSubmitSpaceTitleOnKeyDown(input: {
  readonly key: string;
  readonly isComposing?: boolean | undefined;
  readonly keyCode?: number | undefined;
  readonly shiftKey?: boolean | undefined;
  readonly altKey?: boolean | undefined;
  readonly title: string;
  readonly submitting: boolean;
}): boolean {
  if (input.key !== "Enter") return false;
  if (input.isComposing || input.keyCode === 229) return false;
  if (input.shiftKey || input.altKey) return false;
  if (input.submitting) return false;
  return input.title.trim().length > 0;
}

function normalizeMountPathKey(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/\\/gu, "/");
  if (trimmed === "/") return "/";
  return trimmed.replace(/\/+$/u, "");
}

export function stageCreateSpaceLocalFolder(input: {
  readonly rawPath: string;
  readonly inferredTitle: string;
  readonly mountableProjects: ReadonlyArray<{
    readonly projectId: ProjectId;
    readonly workspaceRoot: string;
  }>;
  readonly selectedProjectIds: ReadonlySet<ProjectId>;
  readonly stagedLocalMounts: ReadonlyArray<SilanLocalMountDraft>;
}): {
  readonly selectedProjectIds: ReadonlySet<ProjectId>;
  readonly stagedLocalMounts: ReadonlyArray<SilanLocalMountDraft>;
} {
  const trimmedPath = input.rawPath.trim();
  if (!trimmedPath) {
    return {
      selectedProjectIds: input.selectedProjectIds,
      stagedLocalMounts: input.stagedLocalMounts,
    };
  }
  const targetKey = normalizeMountPathKey(trimmedPath);
  const existingProject = input.mountableProjects.find(
    (project) => normalizeMountPathKey(project.workspaceRoot) === targetKey,
  );
  if (existingProject) {
    if (input.selectedProjectIds.has(existingProject.projectId)) {
      return {
        selectedProjectIds: input.selectedProjectIds,
        stagedLocalMounts: input.stagedLocalMounts,
      };
    }
    const nextSelected = new Set(input.selectedProjectIds);
    nextSelected.add(existingProject.projectId);
    return {
      selectedProjectIds: nextSelected,
      stagedLocalMounts: input.stagedLocalMounts,
    };
  }
  if (
    input.stagedLocalMounts.some(
      (mount) => normalizeMountPathKey(mount.workspaceRoot) === targetKey,
    )
  ) {
    return {
      selectedProjectIds: input.selectedProjectIds,
      stagedLocalMounts: input.stagedLocalMounts,
    };
  }
  return {
    selectedProjectIds: input.selectedProjectIds,
    stagedLocalMounts: [
      ...input.stagedLocalMounts,
      { workspaceRoot: trimmedPath, title: input.inferredTitle },
    ],
  };
}

export function isNoteEditedBySilan(page: Pick<SilanNotePage, "updatedBy">): boolean {
  return page.updatedBy.actor === "silan";
}

export function resolveSpaceNoteIconPath(
  title: string,
  kind: "document" | "database" | undefined,
  hasSpecificIcon: (fileName: string) => boolean,
): string {
  const clean = title.trim();
  if (clean.length > 0 && hasSpecificIcon(clean)) {
    return clean;
  }
  return kind === "database" ? `${clean || "table"}.csv` : `${clean || "note"}.md`;
}

export function resolveSilanSeedSpaceInitialTitle(
  conversations: ReadonlyArray<Pick<SilanConversation, "id" | "title">>,
  seedConversationId: SilanConversationId | null,
): string {
  if (!seedConversationId) return "";
  const match = conversations.find((conv) => conv.id === seedConversationId);
  return match?.title?.trim() ?? "";
}

const SILAN_TOPIC_PREVIEW_MAX_CHARS = 28;

export function resolveSilanTopicDisplayTitle(input: {
  readonly title: string | null | undefined;
  readonly messages?: ReadonlyArray<{ readonly content: string }> | undefined;
  readonly fallback: string;
}): string {
  const explicit = input.title?.trim();
  if (explicit) return explicit;
  for (const message of input.messages ?? []) {
    const firstLine = message.content
      .split(/[\r\n]/u)
      .map((line) => line.replace(/\s+/gu, " ").trim())
      .find((line) => line.length > 0);
    if (firstLine) {
      const glyphs = Array.from(firstLine);
      return glyphs.length > SILAN_TOPIC_PREVIEW_MAX_CHARS
        ? `${glyphs.slice(0, SILAN_TOPIC_PREVIEW_MAX_CHARS).join("").trimEnd()}…`
        : firstLine;
    }
  }
  return input.fallback;
}

export function resolveSilanConversationMount<
  TMount extends { readonly id: string; readonly isDefault?: boolean },
>(
  mounts: ReadonlyArray<TMount> | null | undefined,
  mountId: string | null | undefined,
): TMount | null {
  if (!mounts || mounts.length === 0) return null;
  if (mountId) {
    const matched = mounts.find((mount) => mount.id === mountId);
    if (matched) return matched;
  }
  return mounts.find((mount) => mount.isDefault) ?? mounts[0] ?? null;
}
