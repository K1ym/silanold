export { shouldSuppressThreadCompletionNotification } from "@t3tools/client-runtime/state/silan";
import {
  effectiveSnoozed,
  type ThreadSnoozeShell,
} from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type {
  SilanBotDecision,
  SilanBotGroupId,
  SilanBotId,
  SilanBotThreadAssignment,
} from "@t3tools/contracts/silan/bots";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { AsyncResult } from "effect/reactivity";

import type { SidebarThreadStatus } from "./Sidebar.logic";

export type ThreadNotificationKind = "input" | "completion";

export type ThreadNotificationDestination =
  | {
      readonly kind: "silan-inbox";
      readonly explicitEnvironmentId: EnvironmentId | undefined;
    }
  | {
      readonly kind: "silan-topic";
      readonly explicitEnvironmentId: EnvironmentId | undefined;
      readonly conversationId: SilanConversationId;
    }
  | {
      readonly kind: "silan-group";
      readonly explicitEnvironmentId: EnvironmentId | undefined;
      readonly groupId: SilanBotGroupId;
    }
  | {
      readonly kind: "silan-bot";
      readonly explicitEnvironmentId: EnvironmentId | undefined;
      readonly botId: SilanBotId;
    }
  | {
      readonly kind: "thread";
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    };

export function resolveThreadNotificationTarget(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly status: SidebarThreadStatus;
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly silanEnabled?: boolean | undefined;
  readonly works: ReadonlyArray<Pick<SilanWork, "conversationId" | "delegation">>;
  readonly threadAssignments?: ReadonlyArray<
    Pick<SilanBotThreadAssignment, "threadId" | "botId" | "groupId" | "conversationId">
  >;
  readonly pendingDecisions?: ReadonlyArray<Pick<SilanBotDecision, "threadId">>;
}): ThreadNotificationDestination {
  if (input.silanEnabled === false) {
    return { kind: "thread", environmentId: input.environmentId, threadId: input.threadId };
  }
  const hasPendingDecision =
    input.pendingDecisions?.some((decision) => decision.threadId === input.threadId) ?? false;
  if (input.status === "approval" || hasPendingDecision) {
    return {
      kind: "silan-inbox",
      explicitEnvironmentId: input.explicitEnvironmentId,
    };
  }
  const matchingWork = input.works.find((work) => work.delegation?.threadId === input.threadId);
  if (matchingWork) {
    return {
      kind: "silan-topic",
      explicitEnvironmentId: input.explicitEnvironmentId,
      conversationId: matchingWork.conversationId,
    };
  }
  const matchingAssignment = input.threadAssignments?.find(
    (assignment) => assignment.threadId === input.threadId,
  );
  if (matchingAssignment) {
    if (matchingAssignment.groupId !== null) {
      return {
        kind: "silan-group",
        explicitEnvironmentId: input.explicitEnvironmentId,
        groupId: matchingAssignment.groupId,
      };
    }
    if (matchingAssignment.conversationId !== null) {
      return {
        kind: "silan-topic",
        explicitEnvironmentId: input.explicitEnvironmentId,
        conversationId: matchingAssignment.conversationId,
      };
    }
    return {
      kind: "silan-bot",
      explicitEnvironmentId: input.explicitEnvironmentId,
      botId: matchingAssignment.botId,
    };
  }
  return { kind: "thread", environmentId: input.environmentId, threadId: input.threadId };
}

export const NOTIFICATION_OWNERSHIP_LOAD_TIMEOUT_MS = 1_500;

export interface SilanNotificationOwnershipSource {
  readonly isAvailable: () => boolean;
  readonly readWorks: () => ReadonlyArray<Pick<SilanWork, "conversationId" | "delegation">>;
  readonly readBotRoster: () => AsyncResult.AsyncResult<
    {
      readonly threadAssignments: ReadonlyArray<
        Pick<SilanBotThreadAssignment, "threadId" | "botId" | "groupId" | "conversationId">
      >;
      readonly pendingDecisions: ReadonlyArray<Pick<SilanBotDecision, "threadId">>;
    },
    unknown
  >;
  readonly readWorksLoaded: () => boolean;
  readonly subscribe: (onUpdate: () => void) => () => void;
}

/**
 * Resolves a notification click destination, priming the notification environment's
 * Silan ownership atoms when it is not the active machine and falling back cleanly.
 */
export function loadThreadNotificationTarget(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly status: SidebarThreadStatus;
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly silanEnabled: boolean;
  readonly ownership: SilanNotificationOwnershipSource;
  readonly timeoutMs?: number | undefined;
}): ThreadNotificationDestination | Promise<ThreadNotificationDestination> {
  if (!input.silanEnabled) {
    return { kind: "thread", environmentId: input.environmentId, threadId: input.threadId };
  }

  const evaluate = (): ThreadNotificationDestination => {
    const botRosterResult = input.ownership.readBotRoster();
    const botRoster = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value : null;
    return resolveThreadNotificationTarget({
      environmentId: input.environmentId,
      threadId: input.threadId,
      status: input.status,
      explicitEnvironmentId: input.explicitEnvironmentId,
      silanEnabled: input.silanEnabled,
      works: input.ownership.readWorks(),
      ...(botRoster === null
        ? {}
        : {
            threadAssignments: botRoster.threadAssignments,
            pendingDecisions: botRoster.pendingDecisions,
          }),
    });
  };

  const isSettled = (): boolean => {
    if (!input.ownership.isAvailable()) return true;
    const roster = input.ownership.readBotRoster();
    const rosterSettled = !AsyncResult.isInitial(roster) && !roster.waiting;
    return rosterSettled && input.ownership.readWorksLoaded();
  };

  const immediate = evaluate();
  if (immediate.kind !== "thread" || isSettled()) {
    return immediate;
  }

  return new Promise<ThreadNotificationDestination>((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe: () => void = () => {};
    const finish = (destination: ThreadNotificationDestination) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(destination);
    };
    const check = () => {
      const destination = evaluate();
      if (destination.kind !== "thread" || isSettled()) {
        finish(destination);
      }
    };
    unsubscribe = input.ownership.subscribe(check);
    check();
    if (!done) {
      timer = setTimeout(
        () => finish(evaluate()),
        input.timeoutMs ?? NOTIFICATION_OWNERSHIP_LOAD_TIMEOUT_MS,
      );
    }
  });
}

export interface ThreadNotificationObservation {
  /** Status and request key, or status and run without a request, while the thread needs attention. */
  readonly attention: string | null;
  /** The pending request's id, when it has one; null whenever attention is. */
  readonly requestId: string | null;
  /** The thread is idle and its latest run completed. */
  readonly settled: boolean;
  /** When the latest run completed, if it did. */
  readonly completedAt: number | null;
  /** The latest run answers a background-work progress wake, like a Monitor line. */
  readonly backgroundWake: boolean;
}

/** Matches the push relay's completion confirmation: a final wake can start right after a progress wake. */
export const RELEASED_COMPLETION_GRACE_MS = 5_000;

/**
 * Whether completion notifications are suppressed by snooze. A completion that landed
 * during the snooze stays suppressed even when its update is processed after the wake.
 */
export function isSnoozedForNotification(
  thread: ThreadSnoozeShell,
  completedAt: number | null,
  now: number,
): boolean {
  if (effectiveSnoozed(thread, { now: new Date(now).toISOString() })) return true;
  if (completedAt === null) return false;
  if (thread.snoozedAt != null && completedAt < Date.parse(thread.snoozedAt)) return false;
  return effectiveSnoozed(thread, { now: new Date(completedAt).toISOString() });
}

export function createThreadNotificationGate<Key>(
  notify: (key: Key, kind: ThreadNotificationKind) => void,
) {
  // The newest completion already notified, or deliberately skipped.
  const handled = new Map<Key, number>();
  // Wake completions waiting out the grace, by completion time; no timer while paused.
  const releases = new Map<
    Key,
    { readonly at: number; readonly timer: ReturnType<typeof setTimeout> | undefined }
  >();
  const release = (key: Key, at: number) => {
    const timer = setTimeout(() => {
      releases.delete(key);
      handled.set(key, at);
      notify(key, "completion");
    }, RELEASED_COMPLETION_GRACE_MS);
    releases.set(key, { at, timer });
  };
  const skip = (key: Key, at: number | null) => {
    if (at !== null && at > (handled.get(key) ?? -Infinity)) handled.set(key, at);
  };
  const cancel = (key: Key) => {
    clearTimeout(releases.get(key)?.timer);
    releases.delete(key);
  };
  // Attention keys with a request id seen since the thread last stopped needing attention.
  const attended = new Map<Key, Set<string>>();
  const attend = (
    key: Key,
    prior: ThreadNotificationObservation | undefined,
    next: ThreadNotificationObservation,
  ): boolean => {
    if (next.attention === null) {
      attended.delete(key);
      return false;
    }
    if (next.requestId === null) return next.attention !== prior?.attention;
    const seen = attended.get(key);
    if (seen?.has(next.attention)) return false;
    if (seen) seen.add(next.attention);
    else attended.set(key, new Set([next.attention]));
    return true;
  };
  return {
    observe(
      key: Key,
      prior: ThreadNotificationObservation | undefined,
      next: ThreadNotificationObservation,
      options: { readonly archived: boolean; readonly quiet: boolean; readonly snoozed: boolean },
    ): void {
      // The grace survives updates that keep the wake's completion; anything else cancels it.
      const pending = releases.get(key);
      const silenced = options.archived || options.quiet || options.snoozed;
      if (pending?.at === next.completedAt && !silenced) {
        if (pending.timer === undefined) release(key, pending.at);
        return;
      }
      cancel(key);
      // The first sighting, archived or snoozed threads, and stopped or silent runs never notify completion.
      if (!prior || silenced) skip(key, next.completedAt);
      const fresh = attend(key, prior, next);
      if (!prior || options.archived) return;
      if (fresh) {
        notify(key, "input");
        return;
      }
      const at = next.completedAt;
      if (!next.settled || at === null || at <= (handled.get(key) ?? -Infinity)) return;
      if (next.backgroundWake) {
        release(key, at);
        return;
      }
      handled.set(key, at);
      notify(key, "completion");
    },
    /** Stops grace timers while the snapshot is stale; the next observation restarts or drops them. */
    pause(): void {
      for (const [key, { at, timer }] of releases) {
        clearTimeout(timer);
        releases.set(key, { at, timer: undefined });
      }
    },
    /** Forgets threads that left the snapshot. */
    retain(keys: ReadonlySet<Key>): void {
      for (const key of handled.keys()) if (!keys.has(key)) handled.delete(key);
      for (const key of releases.keys()) if (!keys.has(key)) cancel(key);
      for (const key of attended.keys()) if (!keys.has(key)) attended.delete(key);
    },
    clear(): void {
      for (const key of releases.keys()) cancel(key);
      handled.clear();
      attended.clear();
    },
  };
}
