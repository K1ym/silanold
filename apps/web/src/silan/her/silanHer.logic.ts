import { EnvironmentId } from "@t3tools/contracts";
import type { SilanGetBotRosterResult } from "@t3tools/contracts/silan/bots";
import {
  SilanWorkObjectId,
  type SilanMemoryId,
  type SilanNoteBlockId,
  type SilanRevision,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type {
  SilanListMemoryEntriesInput,
  SilanMemoryEntry,
  SilanMemoryEntryChange,
  SilanMemoryEntryKind,
  SilanMemoryEntryStats,
  SilanMemoryScope,
  SilanMemorySensitivity,
  SilanMemorySuppression,
  SilanSearchMemoryEntriesInput,
} from "@t3tools/contracts/silan/memory";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const environmentIdFromSearch = Schema.decodeUnknownOption(EnvironmentId);
const workObjectIdFromSource = Schema.decodeUnknownOption(SilanWorkObjectId);

export const SILAN_HER_MAX_BATCH_SELECTION = 50;
/** Memory search has no cursor; a full page means more matches were left out. */
export const SILAN_HER_SEARCH_LIMIT = 50;
export const SILAN_HER_VIRTUALIZE_THRESHOLD = 40;
const SILAN_HER_ESTIMATED_ROW_HEIGHT = 64;

export type SilanHerTab = "about" | "inProgress" | "tidy" | "decided";

export interface SilanHerSearch {
  readonly environmentId?: EnvironmentId;
  readonly tab?: SilanHerTab | "done" | "matters" | "upcoming";
  readonly space?: string;
  readonly focus?: string;
}

export function validateSilanHerSearch(search: Record<string, unknown>): SilanHerSearch {
  const environmentId = Option.getOrUndefined(environmentIdFromSearch(search.environmentId));
  const rawTab = typeof search.tab === "string" ? search.tab : undefined;
  const tab: SilanHerTab | undefined =
    rawTab === "about"
      ? "about"
      : rawTab === "inProgress" || rawTab === "upcoming"
        ? "inProgress"
        : rawTab === "tidy"
          ? "tidy"
          : rawTab === "decided" || rawTab === "done"
            ? "decided"
            : undefined;
  const space =
    typeof search.space === "string" && search.space.trim().length > 0
      ? search.space.trim()
      : undefined;
  const focus =
    typeof search.focus === "string" && search.focus.trim().length > 0
      ? search.focus.trim()
      : undefined;

  return {
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(tab === undefined ? {} : { tab }),
    ...(space === undefined ? {} : { space }),
    ...(focus === undefined ? {} : { focus }),
  };
}

export type SilanHerScopeFilter =
  | { readonly kind: "all" }
  | { readonly kind: "global" }
  | { readonly kind: "space"; readonly spaceId: SilanSpaceId }
  | { readonly kind: "conversation" }
  | { readonly kind: "bot" };

export type SilanHerKindFilter =
  | "all"
  | "fact"
  | "preference"
  | "workingRule"
  | "commemorative"
  | "skill";
export type SilanHerSensitivityFilter = "all" | SilanMemorySensitivity;
export type SilanHerStatusFilter = "active" | "paused" | "all";

export interface SilanHerConsoleFilters {
  readonly scope: SilanHerScopeFilter;
  readonly kind: SilanHerKindFilter;
  readonly sensitivity: SilanHerSensitivityFilter;
  readonly status: SilanHerStatusFilter;
}

export function parseSilanHerScopeFilter(raw: string | undefined): SilanHerScopeFilter {
  if (!raw || raw === "all") return { kind: "all" };
  if (raw === "global") return { kind: "global" };
  if (raw === "conversation") return { kind: "conversation" };
  if (raw === "bot") return { kind: "bot" };
  return { kind: "space", spaceId: raw as SilanSpaceId };
}

export function serializeSilanHerScopeFilter(scope: SilanHerScopeFilter): string {
  switch (scope.kind) {
    case "all":
      return "all";
    case "global":
      return "global";
    case "conversation":
      return "conversation";
    case "bot":
      return "bot";
    case "space":
      return scope.spaceId;
  }
}

export function resolveSilanHerDefaultRecordScope(scope: SilanHerScopeFilter): SilanSpaceId | null {
  return scope.kind === "space" ? scope.spaceId : null;
}

function hasActiveConsoleFilters(filters: SilanHerConsoleFilters, searchQuery: string): boolean {
  return (
    filters.scope.kind !== "all" ||
    filters.kind !== "all" ||
    filters.sensitivity !== "all" ||
    filters.status !== "active" ||
    searchQuery.trim().length > 0
  );
}

function resolveKindFilterList(
  kind: SilanHerKindFilter,
): ReadonlyArray<SilanMemoryEntryKind> | undefined {
  if (kind === "all") return undefined;
  if (kind === "commemorative") return ["commemorative", "witness"];
  return [kind];
}

function resolveStatusFilterList(
  status: SilanHerStatusFilter,
): ReadonlyArray<"active" | "candidate" | "paused"> {
  if (status === "paused") return ["paused"];
  if (status === "all") return ["active", "paused", "candidate"];
  return ["active", "candidate"];
}

export function buildListMemoryEntriesParams(
  filters: SilanHerConsoleFilters,
  options?: { readonly before?: number | undefined; readonly limit?: number | undefined },
): SilanListMemoryEntriesInput {
  const kinds = resolveKindFilterList(filters.kind);
  const statuses = resolveStatusFilterList(filters.status);
  return {
    ...(filters.scope.kind === "global" ? { scopeKind: "global" as const } : {}),
    ...(filters.scope.kind === "conversation" ? { scopeKind: "conversation" as const } : {}),
    ...(filters.scope.kind === "bot" ? { scopeKinds: ["bot", "botInSpace"] as const } : {}),
    ...(filters.scope.kind === "space" ? { spaceId: filters.scope.spaceId } : {}),
    ...(kinds ? { kinds } : {}),
    ...(filters.sensitivity !== "all" ? { sensitivities: [filters.sensitivity] } : {}),
    statuses,
    includeSuppressed: true,
    ...(options?.before !== undefined ? { before: options.before } : {}),
    limit: options?.limit ?? 40,
  };
}

export function buildSearchMemoryEntriesParams(
  query: string,
  filters: SilanHerConsoleFilters,
): SilanSearchMemoryEntriesInput | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  const kinds = resolveKindFilterList(filters.kind);
  const statuses = resolveStatusFilterList(filters.status);
  return {
    query: trimmed,
    ...(filters.scope.kind === "global" ? { scopeKind: "global" as const } : {}),
    ...(filters.scope.kind === "conversation" ? { scopeKind: "conversation" as const } : {}),
    ...(filters.scope.kind === "bot" ? { scopeKinds: ["bot", "botInSpace"] as const } : {}),
    ...(filters.scope.kind === "space" ? { spaceId: filters.scope.spaceId } : {}),
    ...(kinds ? { kinds } : {}),
    ...(filters.sensitivity !== "all" ? { sensitivities: [filters.sensitivity] } : {}),
    statuses,
    limit: SILAN_HER_SEARCH_LIMIT,
  };
}

/** Whether a search response hit the page cap, so the UI must say results were cut off. */
export function isSilanHerSearchCapped(resultCount: number | null): boolean {
  return resultCount !== null && resultCount >= SILAN_HER_SEARCH_LIMIT;
}

export function resolveMemoryEntrySpaceId(
  entry: Pick<SilanMemoryEntry, "scope">,
): SilanSpaceId | null {
  switch (entry.scope.kind) {
    case "space":
    case "botInSpace":
      return entry.scope.spaceId;
    case "conversation":
      return entry.scope.spaceId ?? null;
    case "global":
    case "bot":
      return null;
  }
}

export function isEntryRestrictedForBotGrants(
  entry: Pick<SilanMemoryEntry, "sensitivity">,
): boolean {
  return entry.sensitivity !== "standard";
}

export function memoryEntryKey(memoryId: SilanMemoryId): string {
  return `memory:${memoryId}`;
}

export function matchesMemoryFocus(focus: string | undefined, memoryId: SilanMemoryId): boolean {
  if (!focus) return false;
  if (focus === memoryId || focus === `memory:${memoryId}`) return true;
  if (
    focus.startsWith("understanding:") &&
    memoryId === `u:${focus.slice("understanding:".length)}`
  ) {
    return true;
  }
  return false;
}

export function buildRecordMemoryEntryChange(input: {
  readonly body: string;
  readonly spaceId: SilanSpaceId | null;
  readonly kind: Exclude<SilanMemoryEntryKind, "workingRule" | "skill">;
  readonly sensitivity: SilanMemorySensitivity;
}): SilanMemoryEntryChange | null {
  const trimmed = input.body.trim();
  if (!trimmed) return null;
  const scope: SilanMemoryScope =
    input.spaceId === null ? { kind: "global" } : { kind: "space", spaceId: input.spaceId };
  return {
    action: "record",
    scope,
    kind: input.kind,
    body: trimmed,
    sensitivity: input.sensitivity,
  };
}

export function resolveSpaceMemberBotsForEntry(
  entry: Pick<SilanMemoryEntry, "scope" | "sensitivity">,
  botRoster: SilanGetBotRosterResult | null | undefined,
): ReadonlyArray<{ readonly id: string; readonly name: string }> {
  if (!botRoster || isEntryRestrictedForBotGrants(entry)) return [];
  const spaceId = resolveMemoryEntrySpaceId(entry);
  if (!spaceId) return [];
  const governance = botRoster.spaceGovernance?.find((item) => item.spaceId === spaceId);
  if (!governance) return [];
  const botById = new Map(botRoster.bots.map((bot) => [bot.id, bot]));
  const result: Array<{ readonly id: string; readonly name: string }> = [];
  for (const membership of governance.memberships) {
    const bot = botById.get(membership.botId);
    if (!bot || bot.lifecycle === "archived") continue;
    result.push({ id: bot.id, name: bot.name });
  }
  return result;
}

export function resolveBatchActionTargets(
  selectedIds: ReadonlySet<SilanMemoryId>,
  focusedId: SilanMemoryId | null,
): ReadonlyArray<SilanMemoryId> {
  if (selectedIds.size > 0) {
    return [...selectedIds].slice(0, SILAN_HER_MAX_BATCH_SELECTION);
  }
  return focusedId ? [focusedId] : [];
}

export function toggleBatchSelectionId(
  selectedIds: ReadonlySet<SilanMemoryId>,
  memoryId: SilanMemoryId,
  maxSelection = SILAN_HER_MAX_BATCH_SELECTION,
): ReadonlySet<SilanMemoryId> {
  const next = new Set(selectedIds);
  if (next.has(memoryId)) {
    next.delete(memoryId);
    return next;
  }
  if (next.size >= maxSelection) {
    return selectedIds;
  }
  next.add(memoryId);
  return next;
}

export interface SilanHerProjectedView {
  readonly stats: SilanMemoryEntryStats;
  readonly isFirstTimeEmpty: boolean;
  readonly isSingleSpaceFilter: boolean;
  readonly waitingEntries: ReadonlyArray<SilanMemoryEntry>;
  readonly listEntries: ReadonlyArray<SilanMemoryEntry>;
  readonly entryById: ReadonlyMap<SilanMemoryId, SilanMemoryEntry>;
}

export function projectSilanHerConsoleView(input: {
  readonly entries: ReadonlyArray<SilanMemoryEntry>;
  readonly suppressions: ReadonlyArray<SilanMemorySuppression>;
  readonly serverStats?: SilanMemoryEntryStats | undefined;
  readonly filters: SilanHerConsoleFilters;
  readonly searchQuery: string;
  readonly focus?: string | undefined;
  readonly hiddenKeys?: ReadonlySet<string> | undefined;
}): SilanHerProjectedView {
  const hiddenKeys = input.hiddenKeys;
  const entryById = new Map<SilanMemoryId, SilanMemoryEntry>();
  const waitingEntries: SilanMemoryEntry[] = [];
  const listEntries: SilanMemoryEntry[] = [];
  let hiddenActive = 0;
  let hiddenPinned = 0;
  let hiddenWaiting = 0;
  let computedActive = 0;
  let computedPinned = 0;
  let computedWaiting = 0;

  for (const entry of input.entries) {
    if (
      entry.status === "superseded" ||
      entry.status === "retracted" ||
      entry.status === "invalidated"
    )
      continue;
    entryById.set(entry.id, entry);
    const key = memoryEntryKey(entry.id);
    const isHidden = hiddenKeys?.has(key) ?? false;
    if (isHidden) {
      if (entry.status === "active") {
        hiddenActive += 1;
        if (entry.pinned) hiddenPinned += 1;
      } else if (entry.status === "candidate") {
        hiddenWaiting += 1;
      }
      continue;
    }
    if (entry.status === "candidate") {
      computedWaiting += 1;
      if (input.filters.status !== "paused" && !input.searchQuery.trim()) {
        waitingEntries.push(entry);
      }
      continue;
    }
    if (entry.status === "active") {
      computedActive += 1;
      if (entry.pinned) computedPinned += 1;
    }
    if (input.filters.status === "active" && entry.status !== "active") continue;
    if (input.filters.status === "paused" && entry.status !== "paused") continue;
    listEntries.push(entry);
  }

  waitingEntries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  listEntries.sort((a, b) => {
    const aFocus = matchesMemoryFocus(input.focus, a.id);
    const bFocus = matchesMemoryFocus(input.focus, b.id);
    if (aFocus !== bFocus) return aFocus ? -1 : 1;
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if ((a.status === "paused") !== (b.status === "paused")) {
      return a.status === "paused" ? 1 : -1;
    }
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  const stats: SilanMemoryEntryStats = input.serverStats
    ? {
        activeCount: Math.max(0, input.serverStats.activeCount - hiddenActive),
        pinnedCount: Math.max(0, input.serverStats.pinnedCount - hiddenPinned),
        waitingCount: Math.max(0, input.serverStats.waitingCount - hiddenWaiting),
      }
    : {
        activeCount: computedActive,
        pinnedCount: computedPinned,
        waitingCount: computedWaiting,
      };

  const isFiltered = hasActiveConsoleFilters(input.filters, input.searchQuery);
  const isFirstTimeEmpty =
    !isFiltered &&
    stats.activeCount === 0 &&
    stats.waitingCount === 0 &&
    listEntries.length === 0 &&
    waitingEntries.length === 0 &&
    input.suppressions.length === 0;

  return {
    stats,
    isFirstTimeEmpty,
    isSingleSpaceFilter: input.filters.scope.kind === "space",
    waitingEntries,
    listEntries,
    entryById,
  };
}

export interface SilanHerForgetTarget {
  readonly memoryId: SilanMemoryId;
  readonly revision: SilanRevision;
}

export interface SilanHerForgetPayload {
  readonly key: string;
  readonly memoryId: SilanMemoryId;
  readonly expectedRevision: SilanRevision;
}

function buildSilanHerForgetPayload(target: SilanHerForgetTarget): SilanHerForgetPayload {
  return {
    key: memoryEntryKey(target.memoryId),
    memoryId: target.memoryId,
    expectedRevision: target.revision,
  };
}

interface SilanHerForgetUnloadTarget {
  readonly addEventListener: (type: "pagehide" | "beforeunload", listener: () => void) => void;
  readonly removeEventListener: (type: "pagehide" | "beforeunload", listener: () => void) => void;
}

interface SilanHerForgetQueueDeps {
  readonly commitForget: (
    environmentId: EnvironmentId,
    payload: SilanHerForgetPayload,
  ) => Promise<void>;
  readonly openUndoToast: (args: {
    readonly keys: ReadonlyArray<string>;
    readonly count: number;
    readonly onUndo: () => void;
    readonly onCommit: () => Promise<void>;
  }) => { readonly dismiss: () => void };
  readonly unloadTarget?: SilanHerForgetUnloadTarget | null | undefined;
}

interface PendingForgetBatch {
  readonly id: number;
  readonly payloads: ReadonlyArray<SilanHerForgetPayload>;
  toast: { readonly dismiss: () => void };
}

interface EnvironmentForgetState {
  readonly pendingBatches: Map<number, PendingForgetBatch>;
  readonly pendingKeys: Set<string>;
  readonly inFlight: Set<string>;
  readonly committed: Set<string>;
  readonly listeners: Set<() => void>;
  hiddenKeys: ReadonlySet<string>;
}

const EMPTY_HIDDEN_KEYS: ReadonlySet<string> = new Set();

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) {
    if (!b.has(value)) return false;
  }
  return true;
}

export function createSilanHerForgetQueue(deps: SilanHerForgetQueueDeps) {
  const environments = new Map<EnvironmentId, EnvironmentForgetState>();
  let unloadListenersAttached = false;
  let nextBatchId = 1;

  const getOrCreateState = (environmentId: EnvironmentId): EnvironmentForgetState => {
    let state = environments.get(environmentId);
    if (!state) {
      state = {
        pendingBatches: new Map(),
        pendingKeys: new Set(),
        inFlight: new Set(),
        committed: new Set(),
        listeners: new Set(),
        hiddenKeys: EMPTY_HIDDEN_KEYS,
      };
      environments.set(environmentId, state);
    }
    return state;
  };

  const hasAnyPending = (): boolean => {
    for (const state of environments.values()) {
      if (state.pendingBatches.size > 0) return true;
    }
    return false;
  };

  const maybeCleanup = (environmentId: EnvironmentId, state: EnvironmentForgetState): void => {
    if (
      state.pendingBatches.size === 0 &&
      state.pendingKeys.size === 0 &&
      state.inFlight.size === 0 &&
      state.committed.size === 0 &&
      state.listeners.size === 0
    ) {
      environments.delete(environmentId);
    }
  };

  const rebuildAndNotify = (state: EnvironmentForgetState): void => {
    const nextSize = state.pendingKeys.size + state.inFlight.size + state.committed.size;
    const next: ReadonlySet<string> =
      nextSize === 0
        ? EMPTY_HIDDEN_KEYS
        : new Set([...state.pendingKeys, ...state.inFlight, ...state.committed]);
    if (setsEqual(state.hiddenKeys, next)) return;
    state.hiddenKeys = next;
    for (const listener of state.listeners) {
      listener();
    }
  };

  const syncUnloadListeners = (): void => {
    const target = deps.unloadTarget;
    if (!target) return;
    const needed = hasAnyPending();
    if (needed && !unloadListenersAttached) {
      target.addEventListener("pagehide", handleUnload);
      target.addEventListener("beforeunload", handleUnload);
      unloadListenersAttached = true;
    } else if (!needed && unloadListenersAttached) {
      target.removeEventListener("pagehide", handleUnload);
      target.removeEventListener("beforeunload", handleUnload);
      unloadListenersAttached = false;
    }
  };

  const commitBatch = async (
    environmentId: EnvironmentId,
    batch: PendingForgetBatch,
    options: { readonly dismissToast: boolean },
  ): Promise<void> => {
    const state = environments.get(environmentId);
    if (!state || state.pendingBatches.get(batch.id) !== batch) return;

    state.pendingBatches.delete(batch.id);
    for (const payload of batch.payloads) {
      state.pendingKeys.delete(payload.key);
      state.inFlight.add(payload.key);
    }
    syncUnloadListeners();
    rebuildAndNotify(state);

    if (options.dismissToast) {
      batch.toast.dismiss();
    }

    let firstError: unknown = null;
    for (const payload of batch.payloads) {
      try {
        await deps.commitForget(environmentId, payload);
        if (environments.get(environmentId) === state) {
          state.inFlight.delete(payload.key);
          state.committed.add(payload.key);
        }
      } catch (error) {
        if (firstError === null) firstError = error;
        if (environments.get(environmentId) === state) {
          state.inFlight.delete(payload.key);
        }
      }
    }

    if (environments.get(environmentId) === state) {
      rebuildAndNotify(state);
      maybeCleanup(environmentId, state);
    }
    if (firstError !== null) {
      throw firstError;
    }
  };

  const flushPending = (): void => {
    const queued: Array<{
      readonly environmentId: EnvironmentId;
      readonly batch: PendingForgetBatch;
    }> = [];
    for (const [environmentId, state] of environments) {
      for (const batch of state.pendingBatches.values()) {
        queued.push({ environmentId, batch });
      }
    }
    for (const { environmentId, batch } of queued) {
      void commitBatch(environmentId, batch, { dismissToast: true }).catch(() => {
        // Best-effort unload flush; failed keys are restored above.
      });
    }
  };

  function handleUnload(): void {
    flushPending();
  }

  const scheduleBatch = (
    environmentId: EnvironmentId,
    targets: ReadonlyArray<SilanHerForgetTarget>,
  ): boolean => {
    const state = getOrCreateState(environmentId);
    const payloads: SilanHerForgetPayload[] = [];
    const seen = new Set<string>();
    for (const target of targets) {
      const payload = buildSilanHerForgetPayload(target);
      if (
        seen.has(payload.key) ||
        state.pendingKeys.has(payload.key) ||
        state.inFlight.has(payload.key) ||
        state.committed.has(payload.key)
      ) {
        continue;
      }
      seen.add(payload.key);
      payloads.push(payload);
    }
    if (payloads.length === 0) return false;

    const batch: PendingForgetBatch = {
      id: nextBatchId++,
      payloads,
      toast: { dismiss: () => {} },
    };
    state.pendingBatches.set(batch.id, batch);
    for (const payload of payloads) {
      state.pendingKeys.add(payload.key);
    }
    syncUnloadListeners();
    rebuildAndNotify(state);

    batch.toast = deps.openUndoToast({
      keys: payloads.map((payload) => payload.key),
      count: payloads.length,
      onUndo: () => {
        const current = environments.get(environmentId);
        if (!current || current.pendingBatches.get(batch.id) !== batch) return;
        current.pendingBatches.delete(batch.id);
        for (const payload of payloads) {
          current.pendingKeys.delete(payload.key);
        }
        syncUnloadListeners();
        rebuildAndNotify(current);
        maybeCleanup(environmentId, current);
      },
      onCommit: () => commitBatch(environmentId, batch, { dismissToast: false }),
    });
    return true;
  };

  return {
    getHiddenKeys: (environmentId: EnvironmentId): ReadonlySet<string> =>
      environments.get(environmentId)?.hiddenKeys ?? EMPTY_HIDDEN_KEYS,

    isHidden: (environmentId: EnvironmentId, key: string): boolean => {
      const state = environments.get(environmentId);
      if (!state) return false;
      return state.pendingKeys.has(key) || state.inFlight.has(key) || state.committed.has(key);
    },

    subscribe: (environmentId: EnvironmentId, listener: () => void): (() => void) => {
      const state = getOrCreateState(environmentId);
      state.listeners.add(listener);
      return () => {
        state.listeners.delete(listener);
        maybeCleanup(environmentId, state);
      };
    },

    schedule: (environmentId: EnvironmentId, target: SilanHerForgetTarget): boolean =>
      scheduleBatch(environmentId, [target]),

    scheduleBatch,

    pruneRemoved: (environmentId: EnvironmentId, presentKeys: ReadonlySet<string>): void => {
      const state = environments.get(environmentId);
      if (!state || state.committed.size === 0) return;
      let changed = false;
      for (const key of state.committed) {
        if (!presentKeys.has(key)) {
          state.committed.delete(key);
          changed = true;
        }
      }
      if (!changed) return;
      rebuildAndNotify(state);
      maybeCleanup(environmentId, state);
    },

    flushPending,

    reset: (): void => {
      const openToasts: Array<{ readonly dismiss: () => void }> = [];
      for (const state of environments.values()) {
        for (const batch of state.pendingBatches.values()) {
          openToasts.push(batch.toast);
        }
        state.pendingBatches.clear();
        state.pendingKeys.clear();
        state.inFlight.clear();
        state.committed.clear();
        rebuildAndNotify(state);
      }
      environments.clear();
      syncUnloadListeners();
      for (const toast of openToasts) {
        toast.dismiss();
      }
    },
  };
}

export type SilanHerKeyAction =
  | "ignore"
  | "escape-help"
  | "escape-move"
  | "escape-edit"
  | "escape-record"
  | "escape-detail"
  | "escape-selection"
  | "escape-blur"
  | "escape-focus"
  | "next"
  | "prev"
  | "toggle-detail"
  | "toggle-select"
  | "pin"
  | "edit"
  | "move"
  | "pause"
  | "forget"
  | "unblock"
  | "focus-search"
  | "open-record"
  | "toggle-help";

export function resolveSilanHerKeyAction(input: {
  readonly key: string;
  readonly keyCode?: number | undefined;
  readonly isComposing?: boolean | undefined;
  readonly metaKey?: boolean | undefined;
  readonly ctrlKey?: boolean | undefined;
  readonly altKey?: boolean | undefined;
  readonly inField: boolean;
  readonly backgroundOverlayOpen: boolean;
  readonly helpOpen: boolean;
  readonly moveScopeOpen: boolean;
  readonly hasEditing: boolean;
  readonly hasRecordOpen: boolean;
  readonly hasDetailOpen: boolean;
  readonly activeTab: SilanHerTab;
  readonly hasListItems: boolean;
  readonly hasFocusedItem: boolean;
  readonly selectionCount: number;
  readonly hasBlockedItems: boolean;
}): SilanHerKeyAction {
  if (input.isComposing || input.keyCode === 229 || input.backgroundOverlayOpen) {
    return "ignore";
  }

  if (input.key === "Escape") {
    if (input.helpOpen) return "escape-help";
    if (input.moveScopeOpen) return "escape-move";
    if (input.hasEditing) return "escape-edit";
    if (input.hasRecordOpen) return "escape-record";
    if (input.hasDetailOpen) return "escape-detail";
    if (input.selectionCount > 0) return "escape-selection";
    if (input.inField) return "escape-blur";
    if (input.hasFocusedItem) return "escape-focus";
    return "ignore";
  }

  if (
    input.inField ||
    input.helpOpen ||
    input.moveScopeOpen ||
    input.hasEditing ||
    input.activeTab !== "about" ||
    input.metaKey ||
    input.ctrlKey ||
    input.altKey
  ) {
    return "ignore";
  }

  const hasTargets = input.selectionCount > 0 || input.hasFocusedItem;
  switch (input.key) {
    case "j":
    case "J":
    case "ArrowDown":
      return input.hasListItems ? "next" : "ignore";
    case "k":
    case "K":
    case "ArrowUp":
      return input.hasListItems ? "prev" : "ignore";
    case "Enter":
    case " ":
      return input.hasFocusedItem ? "toggle-detail" : "ignore";
    case "x":
    case "X":
      return input.hasFocusedItem ? "toggle-select" : "ignore";
    case "p":
    case "P":
      return hasTargets ? "pin" : "ignore";
    case "e":
    case "E":
      return input.hasFocusedItem ? "edit" : "ignore";
    case "m":
    case "M":
      return hasTargets ? "move" : "ignore";
    case "s":
    case "S":
      return hasTargets ? "pause" : "ignore";
    case "Backspace":
    case "Delete":
      return hasTargets ? "forget" : "ignore";
    case "u":
    case "U":
      return input.hasBlockedItems ? "unblock" : "ignore";
    case "/":
      return "focus-search";
    case "n":
    case "N":
      return "open-record";
    case "?":
      return "toggle-help";
    default:
      return "ignore";
  }
}

export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable || target.closest("[contenteditable='true']") !== null;
}

export function computeVirtualWindow(input: {
  readonly itemCount: number;
  readonly scrollTop: number;
  readonly viewportHeight: number;
  readonly estimatedRowHeight?: number | undefined;
  readonly overscan?: number | undefined;
  readonly pinnedIndex?: number | undefined;
}): {
  readonly virtualized: boolean;
  readonly start: number;
  readonly end: number;
  readonly topSpacerPx: number;
  readonly bottomSpacerPx: number;
} {
  if (input.itemCount <= SILAN_HER_VIRTUALIZE_THRESHOLD) {
    return {
      virtualized: false,
      start: 0,
      end: input.itemCount,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
    };
  }
  const rowHeight = Math.max(32, input.estimatedRowHeight ?? SILAN_HER_ESTIMATED_ROW_HEIGHT);
  const overscan = input.overscan ?? 6;
  const safeTop = Math.max(0, input.scrollTop);
  const safeViewport = Math.max(rowHeight * 4, input.viewportHeight);
  let start = Math.max(0, Math.floor(safeTop / rowHeight) - overscan);
  let end = Math.min(input.itemCount, Math.ceil((safeTop + safeViewport) / rowHeight) + overscan);
  if (
    input.pinnedIndex !== undefined &&
    input.pinnedIndex >= 0 &&
    input.pinnedIndex < input.itemCount
  ) {
    if (input.pinnedIndex < start) start = input.pinnedIndex;
    if (input.pinnedIndex >= end) end = input.pinnedIndex + 1;
  }
  return {
    virtualized: true,
    start,
    end,
    topSpacerPx: start * rowHeight,
    bottomSpacerPx: Math.max(0, (input.itemCount - end) * rowHeight),
  };
}

export function resolveSilanWorkTimestamp(
  work: Pick<SilanWork, "approval" | "delegation" | "revokedAt" | "expiresAt">,
): string {
  return (
    work.delegation?.result?.verification?.at ??
    work.approval?.startedAt ??
    work.approval?.at ??
    work.revokedAt ??
    work.expiresAt
  );
}

export function filterSilanHerDecidedWorks(input: {
  readonly works: ReadonlyArray<SilanWork>;
  readonly scope: SilanHerScopeFilter;
  readonly searchQuery: string;
}): ReadonlyArray<SilanWork> {
  const q = input.searchQuery.trim().toLowerCase();
  return input.works
    .filter((work) => {
      if (!(work.approval?.by === "silan" && work.approval.decision === "selfApproved")) {
        return false;
      }
      if (input.scope.kind === "global" && work.spaceId !== null) return false;
      if (input.scope.kind === "space" && work.spaceId !== input.scope.spaceId) return false;
      if (!q) return true;
      return (
        work.title.toLowerCase().includes(q) ||
        work.goal.toLowerCase().includes(q) ||
        (work.approval?.reason?.toLowerCase().includes(q) ?? false)
      );
    })
    .toSorted((a, b) => resolveSilanWorkTimestamp(b).localeCompare(resolveSilanWorkTimestamp(a)));
}

export interface SilanMemoryNoteSourceRef {
  readonly objectId: SilanWorkObjectId;
  readonly blockId?: SilanNoteBlockId | undefined;
}

export function resolveMemoryNoteSource(
  entry: Pick<SilanMemoryEntry, "source" | "reference">,
): SilanMemoryNoteSourceRef | null {
  const raw =
    entry.source?.kind === "note"
      ? entry.source
      : entry.reference?.kind === "note"
        ? entry.reference
        : null;
  if (raw === null) return null;
  const objectId = Option.getOrUndefined(workObjectIdFromSource(raw.id));
  if (objectId === undefined) return null;
  const blockId =
    raw.blockId ??
    (entry.reference?.kind === "note" && entry.reference.id === raw.id
      ? entry.reference.blockId
      : undefined);
  return {
    objectId,
    ...(blockId !== undefined ? { blockId } : {}),
  };
}
