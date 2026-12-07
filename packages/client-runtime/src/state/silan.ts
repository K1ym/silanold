import { isUnknownUnionMember, type EnvironmentId, type ServerConfig } from "@t3tools/contracts";
import type {
  SilanCredentialRequestId,
  SilanCredentialRequestRecord,
} from "@t3tools/contracts/silan/credentials";
import {
  SilanMessageAttachments,
  type SilanConversation,
  type SilanConversationId,
  type SilanConversationMessage,
  type SilanMemoryId,
  type SilanMessageId,
  type SilanQueuedMessage,
  type SilanRunId,
} from "@t3tools/contracts/silan/domain";
import type {
  SilanMemoryReminderPayload,
  SilanMemoryReminderResolution,
} from "@t3tools/contracts/silan/temporal";
import type { SilanWork, SilanWorkId, SilanWorkProgress } from "@t3tools/contracts/silan/work";
import {
  isSilanRunRetryable,
  SilanAppendUserMessageInput,
  SilanCreateConversationInput,
  type SilanMutateQueueResult,
  type SilanRunEvent,
  type SilanRunSummary,
  type SilanRunProjection,
  SilanRunRequest,
  type SilanCreateConversationResult,
  type SilanGetConversationResult,
  type SilanListConversationsResult,
  type SilanListMessagesResult,
  type SilanStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Atom, type AtomRegistry } from "effect/reactivity";

import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";

type SilanReadinessStatus = "loading" | "offline" | "unsupported" | "access-denied" | "ready";
type SilanReadiness =
  | { readonly status: Exclude<SilanReadinessStatus, "ready"> }
  | { readonly status: "ready"; readonly modelConfigured: boolean };

export function resolveSilanReadiness(
  phase: EnvironmentConnectionPhase | undefined,
  config: Pick<ServerConfig, "silanConversations"> | null,
  access: "loading" | "allowed" | "denied",
): SilanReadinessStatus {
  if (phase === "connecting") return "loading";
  if (phase === "unsupported") return "unsupported";
  if (phase !== "connected") return "offline";
  if (!config) return "loading";
  if (config.silanConversations !== true) return "unsupported";
  if (access === "loading") return "loading";
  return access === "denied" ? "access-denied" : "ready";
}

export function silanModelConfigured(config: Pick<ServerConfig, "silanRuns">) {
  return config.silanRuns?.modelConfigured === true;
}

export function isSilanAccessDenied(error: unknown): boolean {
  return (
    hasSilanErrorTag(error, "SilanAccessDeniedError") ||
    hasSilanErrorTag(error, "EnvironmentAuthorizationError")
  );
}

export function hasSilanErrorTag(error: unknown, tag: string): boolean {
  return typeof error === "object" && error !== null && "_tag" in error && error._tag === tag;
}

/** Whether a failed run offers the retry affordance, per the shared contract rule. */
export function silanRunRetryable(run: SilanRunSummary): boolean {
  return isSilanRunRetryable(run);
}

export function resolveSilanEnvironment(input: {
  readonly explicit: EnvironmentId | undefined;
  readonly primary: EnvironmentId | null;
  readonly environments: ReadonlyMap<EnvironmentId, SilanReadiness>;
  readonly catalogReady: boolean;
}):
  | (SilanReadiness & { readonly environmentId: EnvironmentId | null })
  | {
      readonly status: "select-environment";
    } {
  const { explicit, primary, environments, catalogReady } = input;
  if (explicit !== undefined) {
    return {
      environmentId: explicit,
      ...(environments.get(explicit) ?? { status: catalogReady ? "offline" : "loading" }),
    };
  }
  const primaryReadiness = primary === null ? undefined : environments.get(primary);
  if (primaryReadiness?.status === "ready") return { environmentId: primary, ...primaryReadiness };
  const ready = [...environments].filter(([, readiness]) => readiness.status === "ready");
  if (ready.length > 1) return { status: "select-environment" };
  const sole = ready[0];
  if (sole) return { environmentId: sole[0], ...sole[1] };
  if (!catalogReady || primaryReadiness?.status === "loading") {
    return { status: "loading", environmentId: primary };
  }
  if (primaryReadiness) return { environmentId: primary, ...primaryReadiness };
  const candidates = [...environments];
  const first = candidates[0];
  if (first && candidates.length === 1) return { environmentId: first[0], ...first[1] };
  if (candidates.some(([, readiness]) => readiness.status === "loading")) {
    return { status: "loading", environmentId: null };
  }
  return candidates.length > 1
    ? { status: "select-environment" }
    : { status: "offline", environmentId: null };
}

export type SilanSurfaceGate =
  | "select-environment"
  | "connecting"
  | "no-computer"
  | "unavailable"
  | "open";

export function resolveSilanSurfaceGate(
  selection: ReturnType<typeof resolveSilanEnvironment>,
  capabilitySupported: boolean,
): SilanSurfaceGate {
  if (selection.status === "select-environment") return "select-environment";
  if (selection.status === "loading") return "connecting";
  if (selection.environmentId === null) return "no-computer";
  if (selection.status !== "ready" && selection.status !== "offline") return "unavailable";
  return capabilitySupported ? "open" : "unavailable";
}

interface SilanDetail {
  readonly conversation: SilanConversation | null;
  readonly messages: ReadonlyArray<SilanConversationMessage>;
  readonly queuedMessages: ReadonlyArray<SilanQueuedMessage>;
  readonly cursor: SilanListMessagesResult["nextCursor"] | undefined;
}

export interface SilanReminderFiredBatch {
  readonly sequence: number;
  readonly reminders: ReadonlyArray<SilanMemoryReminderPayload>;
}

export interface SilanReminderResolvedEvent {
  readonly sequence: number;
  readonly lineageId: SilanMemoryId;
  readonly memoryId?: SilanMemoryId;
  readonly resolution: SilanMemoryReminderResolution;
}

type WorkValidationProgress = NonNullable<
  Extract<SilanStreamEvent, { type: "workChanged" }>["validation"]
>;

export interface SilanState {
  readonly afterSequence: number | undefined;
  readonly generation: number;
  readonly botSequence: number | undefined;
  readonly workSequence: number | undefined;
  readonly workValidation: ReadonlyMap<string, WorkValidationProgress>;
  readonly spaceSequence: number | undefined;
  readonly memorySequence: number | undefined;
  readonly understandingSequence: number | undefined;
  readonly credentialSequence: number | undefined;
  readonly credentialRequestSequence: number | undefined;
  readonly lastReminderFiredBatch: SilanReminderFiredBatch | null;
  readonly lastReminderResolved: SilanReminderResolvedEvent | null;
  readonly credentialRequests: ReadonlyMap<SilanCredentialRequestId, SilanCredentialRequestRecord>;
  readonly conversations: ReadonlyArray<SilanConversation>;
  readonly conversationCursor: SilanListConversationsResult["nextCursor"] | undefined;
  readonly details: ReadonlyMap<SilanConversationId, SilanDetail>;
}

export const emptySilanState: SilanState = {
  afterSequence: undefined,
  generation: 0,
  botSequence: undefined,
  workSequence: undefined,
  workValidation: new Map(),
  spaceSequence: undefined,
  memorySequence: undefined,
  understandingSequence: undefined,
  credentialSequence: undefined,
  credentialRequestSequence: undefined,
  lastReminderFiredBatch: null,
  lastReminderResolved: null,
  credentialRequests: new Map(),
  conversations: [],
  conversationCursor: undefined,
  details: new Map(),
};

const emptyDetail: SilanDetail = {
  conversation: null,
  messages: [],
  queuedMessages: [],
  cursor: undefined,
};

function forkOriginSummaryEqual(
  left: SilanConversation["forkOriginSummary"],
  right: SilanConversation["forkOriginSummary"],
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.status === right.status &&
    left.title === right.title &&
    (left.spaceId ?? null) === (right.spaceId ?? null)
  );
}

function mergeConversationEntry(
  previous: SilanConversation | null | undefined,
  incoming: SilanConversation,
): SilanConversation {
  if (!previous) return incoming;
  if (incoming.revision > previous.revision) {
    if (incoming.forkOriginSummary === undefined && previous.forkOriginSummary !== undefined) {
      return { ...incoming, forkOriginSummary: previous.forkOriginSummary };
    }
    return incoming;
  }
  if (
    incoming.revision === previous.revision &&
    incoming.forkOriginSummary !== undefined &&
    !forkOriginSummaryEqual(previous.forkOriginSummary, incoming.forkOriginSummary)
  ) {
    return { ...previous, forkOriginSummary: incoming.forkOriginSummary };
  }
  return previous;
}

function mergeConversationsByRevision(
  current: ReadonlyArray<SilanConversation>,
  incoming: ReadonlyArray<SilanConversation>,
): ReadonlyArray<SilanConversation> {
  const merged = new Map(current.map((entry) => [entry.id, entry]));
  let changed = false;
  for (const entry of incoming) {
    if (entry.kind !== undefined && entry.kind !== "main") continue;
    const previous = merged.get(entry.id);
    const next = mergeConversationEntry(previous, entry);
    if (next === previous) continue;
    merged.set(entry.id, next);
    changed = true;
  }
  return changed ? [...merged.values()].sort(conversationOrder) : current;
}

function mergeByRevision<A extends { readonly id: string; readonly revision: number }>(
  current: ReadonlyArray<A>,
  incoming: ReadonlyArray<A>,
  order: (a: A, b: A) => number,
): ReadonlyArray<A> {
  const merged = new Map(current.map((entry) => [entry.id, entry]));
  let changed = false;
  for (const entry of incoming) {
    const previous = merged.get(entry.id);
    if (previous && previous.revision >= entry.revision) continue;
    merged.set(entry.id, entry);
    changed = true;
  }
  return changed ? [...merged.values()].sort(order) : current;
}

function descending(left: string, right: string) {
  return left === right ? 0 : left > right ? -1 : 1;
}

const conversationOrder = (left: SilanConversation, right: SilanConversation) =>
  descending(left.updatedAt, right.updatedAt) || descending(left.id, right.id);

const messageOrder = (left: SilanConversationMessage, right: SilanConversationMessage) =>
  left.ordinal - right.ordinal || descending(right.id, left.id);

function setDetail(state: SilanState, id: SilanConversationId, detail: SilanDetail): SilanState {
  return { ...state, details: new Map(state.details).set(id, detail) };
}

export function beginSilanDetail(state: SilanState, id: SilanConversationId): SilanState {
  return state.details.has(id) ? state : setDetail(state, id, emptyDetail);
}

export function mergeSilanConversationPage(
  state: SilanState,
  page: SilanListConversationsResult,
  first: boolean,
): SilanState {
  const conversations = mergeConversationsByRevision(state.conversations, page.conversations);
  const conversationCursor =
    first && state.conversationCursor !== undefined ? state.conversationCursor : page.nextCursor;
  if (conversations === state.conversations && conversationCursor === state.conversationCursor) {
    return state;
  }
  return {
    ...state,
    conversations,
    conversationCursor,
  };
}

export type SilanPageResetMode = "backward" | "gap";

export function mergeSilanDetail(
  state: SilanState,
  result: SilanGetConversationResult,
  resetMode?: SilanPageResetMode,
): SilanState {
  const detail = state.details.get(result.conversation.id) ?? emptyDetail;
  if (resetMode === "backward") {
    return setDetail(state, result.conversation.id, {
      conversation: result.conversation,
      messages: [...result.messages].sort(messageOrder),
      queuedMessages: result.queuedMessages ?? [],
      cursor: result.nextCursor,
    });
  }
  const newestFromServer =
    resetMode === "gap" ? [...result.messages].sort(messageOrder).at(-1) : undefined;
  const baseMessages =
    resetMode === "gap"
      ? newestFromServer
        ? detail.messages.filter((message) => messageOrder(newestFromServer, message) < 0)
        : []
      : detail.messages;
  return setDetail(state, result.conversation.id, {
    conversation: mergeConversationEntry(detail.conversation, result.conversation),
    messages: mergeByRevision(baseMessages, result.messages, messageOrder),
    queuedMessages: result.queuedMessages ?? detail.queuedMessages,
    cursor: resetMode === "gap" || detail.cursor === undefined ? result.nextCursor : detail.cursor,
  });
}

export function mergeSilanAroundPage(
  state: SilanState,
  result: SilanGetConversationResult,
): SilanState {
  const detail = state.details.get(result.conversation.id) ?? emptyDetail;
  const sortedIncoming = [...result.messages].sort(messageOrder);
  const incomingNewest = sortedIncoming.at(-1);
  const existingOldest = detail.messages[0];
  const connectsToExisting =
    detail.messages.length > 0 &&
    incomingNewest !== undefined &&
    existingOldest !== undefined &&
    incomingNewest.ordinal >= existingOldest.ordinal - 1;
  const nextCursor =
    detail.cursor === undefined
      ? detail.cursor
      : connectsToExisting
        ? result.nextCursor === null ||
          detail.cursor === null ||
          result.nextCursor.ordinal < detail.cursor.ordinal
          ? result.nextCursor
          : detail.cursor
        : detail.cursor;
  return setDetail(state, result.conversation.id, {
    conversation: mergeConversationEntry(detail.conversation, result.conversation),
    messages: mergeByRevision(detail.messages, result.messages, messageOrder),
    queuedMessages: result.queuedMessages ?? detail.queuedMessages,
    cursor: nextCursor,
  });
}

export function mergeSilanMessagePage(
  state: SilanState,
  id: SilanConversationId,
  page: SilanListMessagesResult,
): SilanState {
  const detail = state.details.get(id) ?? emptyDetail;
  return setDetail(state, id, {
    ...detail,
    messages: mergeByRevision(detail.messages, page.messages, messageOrder),
    cursor: page.nextCursor,
  });
}

export function applySilanMutation(
  state: SilanState,
  result: Pick<SilanCreateConversationResult, "conversation" | "message">,
): SilanState {
  const { conversation, message } = result;
  const conversations = mergeConversationsByRevision(state.conversations, [conversation]);
  const detail = state.details.get(conversation.id);
  if (!detail) return conversations === state.conversations ? state : { ...state, conversations };
  return setDetail({ ...state, conversations }, conversation.id, {
    ...detail,
    conversation: mergeConversationEntry(detail.conversation, conversation),
    messages: message ? mergeByRevision(detail.messages, [message], messageOrder) : detail.messages,
  });
}

export function applySilanQueueUpdate(
  state: SilanState,
  conversationId: SilanConversationId,
  queuedMessages: ReadonlyArray<SilanQueuedMessage>,
): SilanState {
  const detail = state.details.get(conversationId) ?? emptyDetail;
  return setDetail(state, conversationId, { ...detail, queuedMessages });
}

export function applySilanQueueMutation(
  state: SilanState,
  conversationId: SilanConversationId,
  result: Pick<SilanMutateQueueResult, "conversation" | "message" | "queuedMessages">,
): SilanState {
  const withConversation = result.conversation
    ? applySilanMutation(state, {
        conversation: result.conversation,
        ...(result.message ? { message: result.message } : {}),
      })
    : state;
  return applySilanQueueUpdate(withConversation, conversationId, result.queuedMessages);
}

const credentialRequestOrder = (
  left: SilanCredentialRequestRecord,
  right: SilanCredentialRequestRecord,
) => descending(left.createdAt, right.createdAt) || descending(left.id, right.id);

export function upsertSilanCredentialRequest(
  state: SilanState,
  request: SilanCredentialRequestRecord,
): SilanState {
  const previous = state.credentialRequests.get(request.id);
  if (
    previous !== undefined &&
    previous.status !== "pending" &&
    request.status === "pending" &&
    previous.createdAt === request.createdAt
  ) {
    return state;
  }
  const next = new Map(state.credentialRequests);
  next.set(request.id, request);
  return { ...state, credentialRequests: next };
}

export function mergeSilanCredentialRequests(
  state: SilanState,
  requests: ReadonlyArray<SilanCredentialRequestRecord>,
  replace = false,
): SilanState {
  if (requests.length === 0 && (!replace || state.credentialRequests.size === 0)) {
    return state;
  }
  const next = replace
    ? new Map<SilanCredentialRequestId, SilanCredentialRequestRecord>()
    : new Map(state.credentialRequests);
  let changed = replace;
  for (const request of requests) {
    const previous = state.credentialRequests.get(request.id);
    if (
      previous !== undefined &&
      previous.status !== "pending" &&
      request.status === "pending" &&
      previous.createdAt === request.createdAt
    ) {
      next.set(request.id, previous);
      continue;
    }
    next.set(request.id, request);
    if (previous !== request) changed = true;
  }
  return changed ? { ...state, credentialRequests: next } : state;
}

export function selectPendingSilanCredentialRequests(
  state: Pick<SilanState, "credentialRequests">,
  nowIso?: string,
): ReadonlyArray<SilanCredentialRequestRecord> {
  const pending: Array<SilanCredentialRequestRecord> = [];
  for (const request of state.credentialRequests.values()) {
    if (request.status !== "pending") continue;
    if (nowIso !== undefined && request.expiresAt !== null && request.expiresAt <= nowIso) continue;
    pending.push(request);
  }
  return pending.sort(credentialRequestOrder);
}

export function selectSilanCredentialRequestsForConversation(
  state: Pick<SilanState, "credentialRequests">,
  conversationId: SilanConversationId,
): ReadonlyArray<SilanCredentialRequestRecord> {
  const matched: Array<SilanCredentialRequestRecord> = [];
  for (const request of state.credentialRequests.values()) {
    if (request.conversationId === conversationId) matched.push(request);
  }
  return matched.sort(credentialRequestOrder);
}

export const workValidationKey = (workId: SilanWorkId, kind: WorkValidationProgress["kind"]) =>
  JSON.stringify([workId, kind]);

export function applySilanEvent(
  state: SilanState,
  event: SilanStreamEvent,
  environmentId: EnvironmentId,
): SilanState {
  if (event.environmentId !== environmentId) return state;
  const reset = () => ({
    ...emptySilanState,
    generation: state.generation + 1,
    afterSequence: event.sequence,
    ...(state.generation > 0 ? { credentialSequence: event.sequence } : {}),
  });
  // The resume marker arrives before replay. Only a fresh paged baseline can skip to its sequence.
  if (event.type === "snapshot") return event.reset ? reset() : state;
  if (state.afterSequence !== undefined && event.sequence <= state.afterSequence) return state;
  // The server's bounded subscriber can drop events if the reader falls behind.
  const next = event.sequence === (state.afterSequence ?? -1) + 1 ? state : reset();
  if (event.type === "notesChanged") {
    return { ...next, afterSequence: event.sequence };
  }
  if (event.type === "spacesChanged") {
    return { ...next, afterSequence: event.sequence, spaceSequence: event.sequence };
  }
  if (event.type === "botsChanged" || event.type === "botActivityChanged") {
    return { ...next, afterSequence: event.sequence, botSequence: event.sequence };
  }
  if (event.type === "workChanged") {
    if (event.validation === undefined) {
      return { ...next, afterSequence: event.sequence, workSequence: event.sequence };
    }
    const { workId, kind, status } = event.validation;
    const key = workValidationKey(workId, kind);
    const workValidation = new Map(next.workValidation);
    if (status === "running") workValidation.set(key, event.validation);
    else workValidation.delete(key);
    return {
      ...next,
      afterSequence: event.sequence,
      workSequence: status === "running" ? next.workSequence : event.sequence,
      workValidation,
    };
  }
  if (event.type === "memoryChanged" || event.type === "memoryRestored") {
    return { ...next, afterSequence: event.sequence, memorySequence: event.sequence };
  }
  if (event.type === "memoryReminderFired") {
    return {
      ...next,
      afterSequence: event.sequence,
      memorySequence: event.sequence,
      lastReminderFiredBatch: {
        sequence: event.sequence,
        reminders: event.reminders,
      },
    };
  }
  if (event.type === "memoryReminderResolved") {
    return {
      ...next,
      afterSequence: event.sequence,
      memorySequence: event.sequence,
      lastReminderResolved: {
        sequence: event.sequence,
        lineageId: event.lineageId,
        ...(event.memoryId === undefined ? {} : { memoryId: event.memoryId }),
        resolution: event.resolution,
      },
    };
  }
  if (event.type === "understandingChanged") {
    return { ...next, afterSequence: event.sequence, understandingSequence: event.sequence };
  }
  if (event.type === "credentialRequestUpdated") {
    return {
      ...upsertSilanCredentialRequest(next, event.request),
      afterSequence: event.sequence,
      credentialRequestSequence: event.sequence,
    };
  }
  if (event.type === "credentialsChanged") {
    return { ...next, afterSequence: event.sequence, credentialSequence: event.sequence };
  }
  if (event.type === "queueUpdated") {
    return {
      ...applySilanQueueUpdate(next, event.conversationId, event.queuedMessages),
      afterSequence: event.sequence,
    };
  }
  if (event.type === "messageReplaced") {
    const conversations = mergeConversationsByRevision(next.conversations, [event.conversation]);
    const detail = next.details.get(event.conversation.id);
    if (!detail) {
      return { ...next, conversations, afterSequence: event.sequence };
    }
    const filtered = detail.messages.filter((entry) => entry.id !== event.replacedMessageId);
    return {
      ...setDetail({ ...next, conversations }, event.conversation.id, {
        ...detail,
        conversation: mergeConversationEntry(detail.conversation, event.conversation),
        messages: mergeByRevision(filtered, [event.message], messageOrder),
      }),
      afterSequence: event.sequence,
    };
  }
  const updated = applySilanMutation(next, {
    conversation: event.conversation,
    ...(event.type !== "conversationUpdated" && event.message ? { message: event.message } : {}),
  });
  return { ...updated, afterSequence: event.sequence };
}

interface RunText {
  readonly text: string;
  readonly sequence: number;
}

export interface SilanLiveReasoning {
  readonly round: number;
  readonly text: string;
  readonly textOffset?: number;
}

export interface SilanActiveTool {
  readonly toolCallId: string;
  readonly tool: string;
  readonly target?: string;
  readonly textOffset?: number;
}

export interface SilanRunsState {
  readonly generation: number;
  readonly afterSequence: number | undefined;
  readonly runs: ReadonlyMap<SilanMessageId, SilanRunSummary>;
  readonly text: ReadonlyMap<SilanRunId, RunText>;
  readonly liveReasoning: ReadonlyMap<SilanRunId, SilanLiveReasoning>;
  readonly activeTools: ReadonlyMap<SilanRunId, ReadonlyArray<SilanActiveTool>>;
  readonly workProgress: ReadonlyMap<
    SilanWorkId,
    { readonly attempt: number; readonly progress: SilanWorkProgress }
  >;
  /** Bumped whenever progress entries were dropped and listWork must re-base them. */
  readonly workProgressRefetch: number;
  readonly needsPageReset?: SilanPageResetMode;
}

export const emptySilanRuns: SilanRunsState = {
  generation: 0,
  afterSequence: undefined,
  runs: new Map(),
  text: new Map(),
  liveReasoning: new Map(),
  activeTools: new Map(),
  workProgress: new Map(),
  workProgressRefetch: 0,
};

/**
 * Merge delegation progress carried by a `listWork` page into the stream-fed
 * map: only fill entries that are missing or older; live events win.
 */
export function seedSilanWorkProgress(
  state: SilanRunsState,
  works: ReadonlyArray<SilanWork>,
): SilanRunsState {
  let next:
    | Map<SilanWorkId, { readonly attempt: number; readonly progress: SilanWorkProgress }>
    | undefined;
  for (const work of works) {
    const delegation = work.delegation;
    const progress = delegation?.progress;
    if (delegation === undefined || progress === undefined) continue;
    const entry = state.workProgress.get(work.id);
    if (
      entry !== undefined &&
      (entry.attempt > delegation.attempt ||
        (entry.attempt === delegation.attempt && entry.progress.revision >= progress.revision))
    )
      continue;
    (next ??= new Map(state.workProgress)).set(work.id, {
      attempt: delegation.attempt,
      progress,
    });
  }
  return next === undefined ? state : { ...state, workProgress: next };
}

export function silanSteeringStatus(
  message: SilanConversationMessage,
  run: SilanRunSummary | undefined,
) {
  return run ? run.steering : message.steering ? "pending" : undefined;
}

export function silanRunForStop(runs: SilanRunsState["runs"]) {
  let queued: SilanRunSummary | undefined;
  for (const run of runs.values()) {
    if (run.status === "running") return run;
    if (run.status === "queued" && run.steering !== "pending") queued ??= run;
  }
  return queued;
}

export function mergeSilanRunsPage(
  state: SilanRunsState,
  page: { readonly runs?: ReadonlyArray<SilanRunProjection>; readonly runSequence?: number },
  generation: number,
  baseline: boolean,
): SilanRunsState {
  if (page.runSequence === undefined || state.generation !== generation) return state;
  const runs = new Map(state.runs);
  const text = new Map(state.text);
  let changed = false;
  for (const { text: content, sequence, ...run } of page.runs ?? []) {
    const previousRun = runs.get(run.inputMessageId);
    const previous = previousRun && text.get(previousRun.id);
    if (previous && previous.sequence >= sequence) continue;
    changed = true;
    runs.set(run.inputMessageId, run);
    text.set(run.id, { text: content, sequence });
  }
  const afterSequence = state.afterSequence ?? (baseline ? page.runSequence : undefined);
  const nextReset = baseline ? undefined : state.needsPageReset;
  if (!changed && afterSequence === state.afterSequence && nextReset === state.needsPageReset) {
    return state;
  }
  const { needsPageReset: _cleared, ...rest } = state;
  return {
    ...rest,
    ...(nextReset ? { needsPageReset: nextReset } : {}),
    afterSequence,
    runs: changed ? runs : state.runs,
    text: changed ? text : state.text,
  };
}

export function applySilanRunEvent(
  state: SilanRunsState,
  event: SilanRunEvent,
  environmentId: EnvironmentId,
  conversationId: SilanConversationId,
): SilanRunsState {
  const after = state.afterSequence;
  if (
    event.environmentId !== environmentId ||
    event.conversationId !== conversationId ||
    after === undefined
  ) {
    return state;
  }
  const backward = event.sequence < after;
  const reset: SilanRunsState = {
    ...(backward ? emptySilanRuns : state),
    afterSequence: undefined,
    generation: state.generation + 1,
    needsPageReset: backward ? "backward" : "gap",
    liveReasoning: new Map(),
    activeTools: new Map(),
    // Stream-fed progress entries can no longer be trusted; listWork re-bases them.
    workProgress: new Map(),
    workProgressRefetch: state.workProgressRefetch + 1,
  };
  if (event.type === "snapshot") return event.reset ? reset : state;
  // Transient live disclosure events ride the current sequence and never advance `afterSequence`.
  if (event.type === "reasoningDelta") {
    if (backward || event.text.length === 0) return state;
    const existing = state.liveReasoning.get(event.runId);
    const sameRound = existing?.round === event.round;
    const textOffset = sameRound ? (existing.textOffset ?? event.textOffset) : event.textOffset;
    const nextReasoning: SilanLiveReasoning = {
      round: event.round,
      text: sameRound ? existing.text + event.text : event.text,
      ...(textOffset === undefined ? {} : { textOffset }),
    };
    const activeTools = state.activeTools.has(event.runId)
      ? (() => {
          const copy = new Map(state.activeTools);
          copy.delete(event.runId);
          return copy;
        })()
      : state.activeTools;
    return {
      ...state,
      activeTools,
      liveReasoning: new Map(state.liveReasoning).set(event.runId, nextReasoning),
    };
  }
  if (event.type === "toolStarted") {
    if (backward) return state;
    const existing = state.activeTools.get(event.runId) ?? [];
    if (existing.some((item) => item.toolCallId === event.toolCallId)) return state;
    const entry: SilanActiveTool = {
      toolCallId: event.toolCallId,
      tool: event.tool,
      ...(event.target === undefined ? {} : { target: event.target }),
      ...(event.textOffset === undefined ? {} : { textOffset: event.textOffset }),
    };
    return {
      ...state,
      activeTools: new Map(state.activeTools).set(event.runId, [...existing, entry]),
    };
  }
  if (event.sequence <= after) return state;
  const first =
    event.type === "textDelta" ? (event.fromSequence ?? event.sequence) : event.sequence;
  if (first !== after + 1) return reset;

  const next = { ...state, afterSequence: event.sequence };
  // A type this build doesn't know decodes to `ignored`: drop the payload but
  // keep the sequence so the stream stays continuous.
  if (event.type === "ignored") return next;
  if (event.type === "workProgress") {
    const entry = state.workProgress.get(event.workId);
    // The delta applies only as the next revision of the same attempt; a fresh
    // attempt's revision 1 re-bases from empty. Anything else is a gap — drop
    // the entry and let listWork re-base it.
    const applies =
      entry === undefined || entry.attempt < event.attempt
        ? event.revision === 1
        : entry.attempt === event.attempt &&
          entry.progress.revision === event.revision - 1 &&
          (event.filesAdded === undefined || entry.progress.files.length === event.filesAdded.from);
    if (!applies) {
      const workProgress = new Map(state.workProgress);
      workProgress.delete(event.workId);
      return {
        ...next,
        workProgress,
        workProgressRefetch: state.workProgressRefetch + 1,
      };
    }
    const previous = entry?.attempt === event.attempt ? entry.progress : undefined;
    const { stepsBefore, stepsAfter, ...rest } = previous ?? { revision: 0, files: [] };
    const progress: SilanWorkProgress = {
      ...rest,
      // `steps` replaces the window and its counters as a group; absent
      // counters mean 0.
      ...(event.steps !== undefined
        ? {
            steps: [...event.steps],
            ...(event.stepsBefore !== undefined ? { stepsBefore: event.stepsBefore } : {}),
            ...(event.stepsAfter !== undefined ? { stepsAfter: event.stepsAfter } : {}),
          }
        : stepsBefore !== undefined || stepsAfter !== undefined
          ? {
              ...(stepsBefore !== undefined ? { stepsBefore } : {}),
              ...(stepsAfter !== undefined ? { stepsAfter } : {}),
            }
          : {}),
      revision: event.revision,
      ...(event.tests !== undefined ? { tests: event.tests } : {}),
      files: [...rest.files, ...(event.filesAdded?.paths ?? [])],
      ...(event.filesTruncated === true ? { filesTruncated: true as const } : {}),
      ...(event.filesOutside !== undefined ? { filesOutside: event.filesOutside } : {}),
    };
    return {
      ...next,
      workProgress: new Map(state.workProgress).set(event.workId, {
        attempt: event.attempt,
        progress,
      }),
    };
  }
  const id = event.type === "runUpdated" ? event.run.id : event.runId;
  const previous = state.text.get(id);
  if (previous && previous.sequence >= event.sequence) return next;
  if (event.type === "textDelta") {
    if (!previous || previous.sequence >= first) return reset;
    const liveReasoning = state.liveReasoning.has(id)
      ? (() => {
          const copy = new Map(state.liveReasoning);
          copy.delete(id);
          return copy;
        })()
      : state.liveReasoning;
    const activeTools = state.activeTools.has(id)
      ? (() => {
          const copy = new Map(state.activeTools);
          copy.delete(id);
          return copy;
        })()
      : state.activeTools;
    return {
      ...next,
      liveReasoning,
      activeTools,
      text: new Map(state.text).set(id, {
        text: previous.text + event.text,
        sequence: event.sequence,
      }),
    };
  }
  if (event.type === "activityAppended") {
    const activity = event.activity;
    // A kind a newer server added decodes as unknown; drop just this entry.
    if (isUnknownUnionMember(activity)) return next;
    for (const [messageId, run] of state.runs) {
      if (run.id !== event.runId) continue;
      const entries = run.activity ?? [];
      // The entry must be the next client-visible index; anything else means a
      // gap, a duplicate, or a replaced entry — take the gap path and refetch.
      if (event.index !== entries.length) return reset;
      const liveReasoning =
        activity.kind === "reasoning" && state.liveReasoning.has(id)
          ? (() => {
              const copy = new Map(state.liveReasoning);
              copy.delete(id);
              return copy;
            })()
          : state.liveReasoning;
      const activeTools =
        activity.kind !== "reasoning" && state.activeTools.has(id)
          ? (() => {
              const copy = new Map(state.activeTools);
              copy.delete(id);
              return copy;
            })()
          : state.activeTools;
      return {
        ...next,
        liveReasoning,
        activeTools,
        runs: new Map(state.runs).set(messageId, {
          ...run,
          activity: [...entries, activity],
        }),
        text: new Map(state.text).set(id, {
          text: previous?.text ?? "",
          sequence: event.sequence,
        }),
      };
    }
    return reset;
  }

  const previousRun = state.runs.get(event.run.inputMessageId);
  if (previousRun && previousRun.id !== id) {
    const previousText = state.text.get(previousRun.id);
    if (previousText && previousText.sequence >= event.sequence) return next;
    // The replacement run's saved text is only in the page projection.
    return reset;
  }

  const terminal = event.run.status !== "queued" && event.run.status !== "running";
  const liveReasoning =
    terminal && state.liveReasoning.has(id)
      ? (() => {
          const copy = new Map(state.liveReasoning);
          copy.delete(id);
          return copy;
        })()
      : state.liveReasoning;
  const activeTools =
    terminal && state.activeTools.has(id)
      ? (() => {
          const copy = new Map(state.activeTools);
          copy.delete(id);
          return copy;
        })()
      : state.activeTools;
  return {
    ...next,
    liveReasoning,
    activeTools,
    runs: new Map(state.runs).set(event.run.inputMessageId, event.run),
    text: new Map(state.text).set(id, { text: previous?.text ?? "", sequence: event.sequence }),
  };
}

const SilanPendingMessage = Schema.Union([
  Schema.TaggedStruct("Create", { input: SilanCreateConversationInput }),
  Schema.TaggedStruct("Append", { input: SilanAppendUserMessageInput }),
]);
export type SilanPendingMessage = typeof SilanPendingMessage.Type;

const SilanDraft = Schema.Struct({
  text: Schema.String,
  pending: Schema.NullOr(SilanPendingMessage),
  materials: Schema.optionalKey(SilanRunRequest.fields.materials),
  attachments: Schema.optionalKey(SilanMessageAttachments),
});
const decodeStoredDraft = Schema.decodeUnknownOption(Schema.fromJsonString(SilanDraft));
const emptyDraft: typeof SilanDraft.Type = { text: "", pending: null };

interface SilanDraftStorage {
  readonly getItem: (key: string) => string | null;
  readonly setItem: (key: string, value: string) => void;
  readonly removeItem: (key: string) => void;
}

export function createSilanDrafts(storage: () => SilanDraftStorage | null) {
  const unpersisted = new Set<string>();
  const family = Atom.family((key: string) =>
    Atom.writable(
      () => {
        try {
          return Option.getOrElse(decodeStoredDraft(storage()?.getItem(key)), () => emptyDraft);
        } catch {
          return emptyDraft;
        }
      },
      (context, value: typeof SilanDraft.Type) => context.setSelf(value),
    ).pipe(Atom.keepAlive),
  );
  const keyFor = (environmentId: EnvironmentId, id: SilanConversationId | null) =>
    `silan-draft:${JSON.stringify([environmentId, id])}`;
  const atom = (environmentId: EnvironmentId, id: SilanConversationId | null) =>
    family(keyFor(environmentId, id));

  function update(
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    id: SilanConversationId | null,
    change: (previous: typeof SilanDraft.Type) => typeof SilanDraft.Type,
  ) {
    const key = keyFor(environmentId, id);
    const target = family(key);
    const previous = registry.get(target);
    const next = change(previous);
    if (next === previous) return;
    registry.set(target, next);
    try {
      const store = storage();
      if (store === null) {
        unpersisted.add(key);
        return;
      }
      if (
        next.text === "" &&
        next.pending === null &&
        !next.materials?.length &&
        !next.attachments?.length
      )
        store.removeItem(key);
      else store.setItem(key, JSON.stringify(next));
      unpersisted.delete(key);
    } catch {
      unpersisted.add(key);
    }
  }

  function readStored(key: string, fallback: typeof SilanDraft.Type) {
    if (unpersisted.has(key)) return fallback;
    try {
      const store = storage();
      if (store === null) return fallback;
      const stored = store.getItem(key);
      return stored === null
        ? emptyDraft
        : Option.getOrElse(decodeStoredDraft(stored), () => fallback);
    } catch {
      return fallback;
    }
  }

  function sameMaterials(
    left: typeof SilanDraft.Type.materials,
    right: typeof SilanDraft.Type.materials,
  ) {
    const a = left ?? [];
    const b = right ?? [];
    return (
      a.length === b.length &&
      a.every((item, index) => item.name === b[index]?.name && item.text === b[index]?.text)
    );
  }

  function sameAttachments(
    left: typeof SilanDraft.Type.attachments,
    right: typeof SilanDraft.Type.attachments,
  ) {
    const a = left ?? [];
    const b = right ?? [];
    return a.length === b.length && a.every((item, index) => item.id === b[index]?.id);
  }

  function editWithPersistedPending(
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    id: SilanConversationId | null,
    change: (draft: typeof SilanDraft.Type) => typeof SilanDraft.Type,
  ) {
    update(registry, environmentId, id, (draft) => {
      const persisted = readStored(keyFor(environmentId, id), draft);
      return change({ ...draft, pending: persisted.pending });
    });
  }

  function settlePending(
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    id: SilanConversationId | null,
    options: {
      readonly commandId: string;
      readonly saved: boolean;
      readonly sentContent: string | undefined;
      readonly sentMaterials: typeof SilanDraft.Type.materials;
      readonly sentAttachments?: typeof SilanDraft.Type.attachments | undefined;
      readonly createdConversationId?: SilanConversationId;
      readonly canMoveLocalFollowUp?: boolean;
    },
  ) {
    const key = keyFor(environmentId, id);
    const localDraft = registry.get(family(key));
    const persisted = readStored(key, localDraft);
    const matchesPersisted = persisted.pending?.input.commandId === options.commandId;
    const matchesLocal = localDraft.pending?.input.commandId === options.commandId;
    if (!matchesPersisted && !matchesLocal) return;

    const sentText = options.sentContent ?? "";
    const localEditedText = options.saved && localDraft.text !== sentText ? localDraft.text : "";
    const localEditedMaterials =
      options.saved && !sameMaterials(localDraft.materials, options.sentMaterials)
        ? (localDraft.materials ?? [])
        : [];
    const localEditedAttachments =
      options.saved && !sameAttachments(localDraft.attachments, options.sentAttachments)
        ? (localDraft.attachments ?? [])
        : [];
    const moveLocal = Boolean(
      options.saved &&
      options.createdConversationId &&
      options.canMoveLocalFollowUp &&
      (localEditedText !== "" ||
        localEditedMaterials.length > 0 ||
        localEditedAttachments.length > 0),
    );
    if (moveLocal && options.createdConversationId) {
      const targetKey = keyFor(environmentId, options.createdConversationId);
      update(registry, environmentId, options.createdConversationId, (target) => {
        const storedTarget = readStored(targetKey, target);
        const nextMaterials =
          localEditedMaterials.length > 0
            ? localEditedMaterials
            : (storedTarget.materials ?? target.materials ?? []);
        const nextAttachments =
          localEditedAttachments.length > 0
            ? localEditedAttachments
            : (storedTarget.attachments ?? target.attachments ?? []);
        return {
          ...storedTarget,
          text: localEditedText || storedTarget.text || target.text,
          ...(nextMaterials.length > 0 ? { materials: nextMaterials } : {}),
          ...(nextAttachments.length > 0 ? { attachments: nextAttachments } : {}),
        };
      });
    }

    update(registry, environmentId, id, (current) => {
      const base = readStored(key, current);
      if (base.pending && base.pending.input.commandId !== options.commandId) return base;
      const clearText =
        options.saved && (base.text === sentText || (moveLocal && base.text === localDraft.text));
      const restoreText = !options.saved && base.text === "" && sentText !== "";
      const clearMaterials =
        options.saved &&
        (sameMaterials(base.materials, options.sentMaterials) ||
          (moveLocal && sameMaterials(base.materials, localDraft.materials)));
      const nextMaterials = clearMaterials ? [] : (base.materials ?? []);
      const clearAttachments =
        options.saved &&
        (sameAttachments(base.attachments, options.sentAttachments) ||
          (moveLocal && sameAttachments(base.attachments, localDraft.attachments)));
      const restoreAttachments =
        !options.saved && !base.attachments?.length && (options.sentAttachments?.length ?? 0) > 0;
      const nextAttachments = clearAttachments
        ? []
        : restoreAttachments
          ? (options.sentAttachments ?? [])
          : (base.attachments ?? []);
      const { materials: _prevMaterials, attachments: _prevAttachments, ...rest } = base;
      return {
        ...rest,
        text: clearText ? "" : restoreText ? sentText : base.text,
        ...(nextMaterials.length > 0 ? { materials: nextMaterials } : {}),
        ...(nextAttachments.length > 0 ? { attachments: nextAttachments } : {}),
        pending: null,
      };
    });
  }

  function discardPending(
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    id: SilanConversationId | null,
  ) {
    const key = keyFor(environmentId, id);
    const localDraft = registry.get(family(key));
    const persisted = readStored(key, localDraft);
    const pending = persisted.pending ?? localDraft.pending;
    if (pending === null) return;
    const sent =
      pending._tag === "Create"
        ? pending.input.initialMessage
        : "content" in pending.input
          ? pending.input
          : undefined;
    settlePending(registry, environmentId, id, {
      commandId: pending.input.commandId,
      saved: false,
      sentContent: sent?.content,
      sentMaterials: sent?.runRequest?.materials,
      sentAttachments: sent?.attachments,
    });
  }

  return {
    atom,
    update,
    settlePending,
    discardPending,
    setText: (
      registry: AtomRegistry.AtomRegistry,
      environmentId: EnvironmentId,
      id: SilanConversationId | null,
      text: string,
    ) => editWithPersistedPending(registry, environmentId, id, (draft) => ({ ...draft, text })),
    editMaterials: (
      registry: AtomRegistry.AtomRegistry,
      environmentId: EnvironmentId,
      id: SilanConversationId | null,
      change: (
        materials: NonNullable<typeof SilanDraft.Type.materials>,
      ) => NonNullable<typeof SilanDraft.Type.materials>,
    ) =>
      editWithPersistedPending(registry, environmentId, id, (draft) => ({
        ...draft,
        materials: change(draft.materials ?? []),
      })),
    editAttachments: (
      registry: AtomRegistry.AtomRegistry,
      environmentId: EnvironmentId,
      id: SilanConversationId | null,
      change: (
        attachments: NonNullable<typeof SilanDraft.Type.attachments>,
      ) => NonNullable<typeof SilanDraft.Type.attachments>,
    ) =>
      editWithPersistedPending(registry, environmentId, id, (draft) => {
        const next = change(draft.attachments ?? []);
        const { attachments: _prev, ...rest } = draft;
        return next.length > 0 ? { ...rest, attachments: next } : rest;
      }),
  };
}

export * from "./silanAttention.ts";
export * from "./silanHeader.ts";
export * from "./silanNow.ts";
export * from "./silanSidebar.ts";
