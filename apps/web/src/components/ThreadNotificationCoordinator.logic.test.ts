import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { SilanBotGroupId, SilanBotId } from "@t3tools/contracts/silan/bots";
import { SilanConversationId } from "@t3tools/contracts/silan/domain";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createThreadNotificationGate,
  isSnoozedForNotification,
  loadThreadNotificationTarget,
  NOTIFICATION_OWNERSHIP_LOAD_TIMEOUT_MS,
  RELEASED_COMPLETION_GRACE_MS,
  resolveThreadNotificationTarget,
  shouldSuppressThreadCompletionNotification,
  type SilanNotificationOwnershipSource,
  type ThreadNotificationObservation,
} from "./ThreadNotificationCoordinator.logic";

const working: ThreadNotificationObservation = {
  attention: null,
  requestId: null,
  settled: false,
  completedAt: null,
  backgroundWake: false,
};
const completed = (at: number): ThreadNotificationObservation => ({
  attention: null,
  requestId: null,
  settled: true,
  completedAt: at,
  backgroundWake: false,
});
const waking: ThreadNotificationObservation = { ...working, backgroundWake: true };
const woke = (at: number): ThreadNotificationObservation => ({
  ...completed(at),
  backgroundWake: true,
});
const visible = { archived: false, quiet: false, snoozed: false };
const snoozed = { ...visible, snoozed: true };

function fakeTimers(): Disposable {
  vi.useFakeTimers();
  return { [Symbol.dispose]: () => void vi.useRealTimers() };
}

function harness() {
  const notify = vi.fn();
  const gate = createThreadNotificationGate<string>(notify);
  let prior: ThreadNotificationObservation | undefined;
  const observe = (next: ThreadNotificationObservation, options = visible) => {
    gate.observe("thread", prior, next, options);
    prior = next;
  };
  return { gate, notify, observe };
}

describe("createThreadNotificationGate", () => {
  it("skips a completion seen while snoozed, but still notifies attention", () => {
    const { notify, observe } = harness();
    observe(working);
    observe(completed(1), snoozed);
    observe({ ...completed(1) });
    expect(notify).not.toHaveBeenCalled();
    observe({ ...working, attention: "run-2:approval" }, snoozed);
    expect(notify.mock.calls).toEqual([["thread", "input"]]);
  });

  it("notifies a completion immediately and only once", () => {
    const { notify, observe } = harness();
    observe(working);
    observe(completed(1));
    expect(notify.mock.calls).toEqual([["thread", "completion"]]);
    observe({ ...completed(1) });
    observe(working);
    observe(completed(1));
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("notifies each newer completion immediately", () => {
    const { notify, observe } = harness();
    observe(working);
    observe(completed(1));
    observe(working);
    observe(completed(2));
    expect(notify.mock.calls).toEqual([
      ["thread", "completion"],
      ["thread", "completion"],
    ]);
    observe(completed(1));
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("notifies each attention once per stretch and still notifies the subsequent completion", () => {
    const { notify, observe } = harness();
    observe(working);
    const attention = { ...working, attention: "run-1:approval:a", requestId: "a" };
    observe(attention);
    expect(notify.mock.calls).toEqual([["thread", "input"]]);
    observe({ ...attention });
    expect(notify).toHaveBeenCalledTimes(1);
    observe({ ...attention, attention: "run-1:approval:b", requestId: "b" });
    observe(attention);
    expect(notify).toHaveBeenCalledTimes(2);
    observe(working);
    observe(attention);
    expect(notify).toHaveBeenCalledTimes(3);
    const subagent = { ...attention, attention: "run-1:approval:", requestId: null };
    observe(subagent);
    observe(attention);
    observe(subagent);
    expect(notify).toHaveBeenCalledTimes(5);
    observe(working);
    observe(completed(1));
    expect(notify.mock.calls).toEqual([
      ["thread", "input"],
      ["thread", "input"],
      ["thread", "input"],
      ["thread", "input"],
      ["thread", "input"],
      ["thread", "completion"],
    ]);
  });

  it("does not replay a completion after attention resolves", () => {
    const { notify, observe } = harness();
    observe(working);
    observe(completed(1));
    observe({ ...working, attention: "run-1:limited" });
    observe(completed(1));
    expect(notify.mock.calls).toEqual([
      ["thread", "completion"],
      ["thread", "input"],
    ]);
  });

  it("never notifies existing, archived or stopped completions, including when unarchived", () => {
    const { notify, observe } = harness();
    observe(completed(1));
    observe(working);
    observe(completed(2), { ...visible, quiet: true });
    observe(completed(2));
    observe(working);
    observe(completed(3), { ...visible, archived: true });
    observe(completed(3));
    expect(notify).not.toHaveBeenCalled();
    observe(working);
    observe(completed(4));
    expect(notify.mock.calls).toEqual([["thread", "completion"]]);
  });

  it("forgets handled completions when a thread is removed or the gate is cleared", () => {
    for (const reset of [
      (gate: ReturnType<typeof createThreadNotificationGate<string>>) => gate.retain(new Set()),
      (gate: ReturnType<typeof createThreadNotificationGate<string>>) => gate.clear(),
    ]) {
      const { gate, notify, observe } = harness();
      observe(completed(1));
      reset(gate);
      gate.observe("thread", undefined, working, visible);
      gate.observe("thread", working, completed(1), visible);
      expect(notify.mock.calls).toEqual([["thread", "completion"]]);
    }
  });

  it("waits out the grace before notifying a wake's completion, and a final wake replaces it", () => {
    using _timers = fakeTimers();
    const { notify, observe } = harness();
    observe(working);
    observe(completed(1));
    // Held until the monitor left, or completing after it already had: either way unheld here.
    observe(waking);
    observe(woke(2));
    expect(notify).toHaveBeenCalledTimes(1);
    observe(working);
    vi.advanceTimersByTime(RELEASED_COMPLETION_GRACE_MS);
    expect(notify).toHaveBeenCalledTimes(1);
    observe(completed(3));
    vi.advanceTimersByTime(RELEASED_COMPLETION_GRACE_MS);
    expect(notify.mock.calls).toEqual([
      ["thread", "completion"],
      ["thread", "completion"],
    ]);
  });

  it("notifies a wake's completion once after the grace when no run follows, even across a pause", () => {
    using _timers = fakeTimers();
    const { gate, notify, observe } = harness();
    observe(waking);
    observe(woke(1));
    gate.pause();
    vi.advanceTimersByTime(RELEASED_COMPLETION_GRACE_MS);
    expect(notify).not.toHaveBeenCalled();
    observe({ ...woke(1) });
    vi.advanceTimersByTime(RELEASED_COMPLETION_GRACE_MS - 1);
    observe({ ...woke(1) });
    expect(notify).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(notify.mock.calls).toEqual([["thread", "completion"]]);
    observe({ ...woke(1) });
    vi.advanceTimersByTime(RELEASED_COMPLETION_GRACE_MS);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("drops a pending wake completion when the thread is snoozed", () => {
    using _timers = fakeTimers();
    const { notify, observe } = harness();
    observe(waking);
    observe(woke(1));
    observe({ ...woke(1) }, snoozed);
    vi.advanceTimersByTime(RELEASED_COMPLETION_GRACE_MS);
    expect(notify).not.toHaveBeenCalled();
  });

  it("drops a pending wake completion when the thread is removed or the gate is cleared", () => {
    using _timers = fakeTimers();
    for (const reset of [
      (gate: ReturnType<typeof createThreadNotificationGate<string>>) => gate.retain(new Set()),
      (gate: ReturnType<typeof createThreadNotificationGate<string>>) => gate.clear(),
    ]) {
      const { gate, notify, observe } = harness();
      observe(waking);
      observe(woke(1));
      reset(gate);
      vi.advanceTimersByTime(RELEASED_COMPLETION_GRACE_MS);
      expect(notify).not.toHaveBeenCalled();
    }
  });
});

describe("isSnoozedForNotification", () => {
  const snoozedAt = Date.parse("2026-01-01T11:00:00.000Z");
  const wakeAt = Date.parse("2026-01-01T12:00:00.000Z");
  const thread = {
    snoozedAt: new Date(snoozedAt).toISOString(),
    snoozedUntil: new Date(wakeAt).toISOString(),
    hasPendingApprovals: false,
    hasPendingUserInput: false,
  };
  const later = wakeAt + 60_000;

  it.each([
    ["during the snooze, processed after the wake", thread, wakeAt - 1, later, true],
    ["before the snooze, processed after the wake", thread, snoozedAt - 1, later, false],
    ["after the wake", thread, wakeAt + 1, later, false],
    [
      "after an early wake for attention",
      { ...thread, hasPendingApprovals: true },
      wakeAt - 1,
      wakeAt - 1,
      false,
    ],
  ])("a completion %s is suppressed: %s", (_name, shell, completedAt, now, expected) => {
    expect(isSnoozedForNotification(shell, completedAt, now)).toBe(expected);
  });
});

describe("resolveThreadNotificationTarget", () => {
  const envId = EnvironmentId.make("remote-1");
  const threadId = ThreadId.make("thread-1");
  const convId = SilanConversationId.make("c".repeat(32));
  const botId = SilanBotId.make("b".repeat(32));
  const groupId = SilanBotGroupId.make("g".repeat(32));

  it("routes pending approvals to /inbox, Silan works to /, bot tasks to /bots or /groups, and falls back to the thread page", () => {
    expect(
      resolveThreadNotificationTarget({
        environmentId: envId,
        threadId,
        status: "approval",
        explicitEnvironmentId: envId,
        works: [{ conversationId: convId, delegation: { threadId } as never }],
      }),
    ).toEqual({ kind: "silan-inbox", explicitEnvironmentId: envId });

    expect(
      resolveThreadNotificationTarget({
        environmentId: envId,
        threadId,
        status: "ready",
        explicitEnvironmentId: undefined,
        works: [],
        pendingDecisions: [{ threadId }],
      }),
    ).toEqual({ kind: "silan-inbox", explicitEnvironmentId: undefined });

    expect(
      resolveThreadNotificationTarget({
        environmentId: envId,
        threadId,
        status: "ready",
        explicitEnvironmentId: envId,
        works: [{ conversationId: convId, delegation: { threadId } as never }],
      }),
    ).toEqual({
      kind: "silan-topic",
      explicitEnvironmentId: envId,
      conversationId: convId,
    });

    expect(
      resolveThreadNotificationTarget({
        environmentId: envId,
        threadId,
        status: "ready",
        explicitEnvironmentId: envId,
        works: [],
        threadAssignments: [{ threadId, botId, groupId: null, conversationId: null }],
      }),
    ).toEqual({
      kind: "silan-bot",
      explicitEnvironmentId: envId,
      botId,
    });

    expect(
      resolveThreadNotificationTarget({
        environmentId: envId,
        threadId,
        status: "ready",
        explicitEnvironmentId: undefined,
        works: [],
        threadAssignments: [{ threadId, botId, groupId, conversationId: null }],
      }),
    ).toEqual({
      kind: "silan-group",
      explicitEnvironmentId: undefined,
      groupId,
    });

    expect(
      resolveThreadNotificationTarget({
        environmentId: envId,
        threadId,
        status: "ready",
        explicitEnvironmentId: undefined,
        works: [],
        threadAssignments: [],
      }),
    ).toEqual({ kind: "thread", environmentId: envId, threadId });

    expect(
      resolveThreadNotificationTarget({
        environmentId: envId,
        threadId,
        status: "approval",
        explicitEnvironmentId: envId,
        silanEnabled: false,
        works: [{ conversationId: convId, delegation: { threadId } as never }],
      }),
    ).toEqual({ kind: "thread", environmentId: envId, threadId });
  });
});

describe("loadThreadNotificationTarget", () => {
  const remoteEnv = EnvironmentId.make("remote-1");
  const threadId = ThreadId.make("thread-remote");
  const convId = SilanConversationId.make("c".repeat(32));
  const botId = SilanBotId.make("b".repeat(32));

  function makeOwnershipSource() {
    let available = true;
    let worksLoaded = false;
    let works: ReadonlyArray<{
      readonly conversationId: SilanConversationId;
      readonly delegation: { readonly threadId: ThreadId };
    }> = [];
    let roster: AsyncResult.AsyncResult<
      {
        readonly threadAssignments: ReadonlyArray<{
          readonly threadId: ThreadId;
          readonly botId: SilanBotId;
          readonly groupId: SilanBotGroupId | null;
          readonly conversationId: SilanConversationId | null;
        }>;
        readonly pendingDecisions: ReadonlyArray<{ readonly threadId: ThreadId }>;
      },
      unknown
    > = AsyncResult.initial(true);
    const listeners = new Set<() => void>();
    const unsubscribeSpy = vi.fn();
    const emit = () => {
      for (const listener of listeners) listener();
    };
    const source: SilanNotificationOwnershipSource = {
      isAvailable: () => available,
      readWorks: () => works as never,
      readBotRoster: () => roster,
      readWorksLoaded: () => worksLoaded,
      subscribe: (onUpdate) => {
        listeners.add(onUpdate);
        return () => {
          listeners.delete(onUpdate);
          unsubscribeSpy();
        };
      },
    };
    return {
      source,
      unsubscribeSpy,
      setAvailable(next: boolean) {
        available = next;
        emit();
      },
      setWorks(next: typeof works, loaded = true) {
        works = next;
        worksLoaded = loaded;
        emit();
      },
      setRoster(next: typeof roster) {
        roster = next;
        emit();
      },
    };
  }

  it("primes cold remote atoms and resolves to silan-topic when works load", async () => {
    const harness = makeOwnershipSource();
    const pending = loadThreadNotificationTarget({
      environmentId: remoteEnv,
      threadId,
      status: "ready",
      explicitEnvironmentId: remoteEnv,
      silanEnabled: true,
      ownership: harness.source,
    });
    expect(pending).toBeInstanceOf(Promise);

    harness.setWorks([{ conversationId: convId, delegation: { threadId } }]);
    await expect(pending).resolves.toEqual({
      kind: "silan-topic",
      explicitEnvironmentId: remoteEnv,
      conversationId: convId,
    });
    expect(harness.unsubscribeSpy).toHaveBeenCalledOnce();
  });

  it("primes cold remote atoms and resolves to silan-bot when bot roster loads", async () => {
    const harness = makeOwnershipSource();
    const pending = loadThreadNotificationTarget({
      environmentId: remoteEnv,
      threadId,
      status: "ready",
      explicitEnvironmentId: remoteEnv,
      silanEnabled: true,
      ownership: harness.source,
    });
    expect(pending).toBeInstanceOf(Promise);

    harness.setRoster(
      AsyncResult.success({
        threadAssignments: [{ threadId, botId, groupId: null, conversationId: null }],
        pendingDecisions: [],
      }),
    );
    await expect(pending).resolves.toEqual({
      kind: "silan-bot",
      explicitEnvironmentId: remoteEnv,
      botId,
    });
    expect(harness.unsubscribeSpy).toHaveBeenCalledOnce();
  });

  it("falls back cleanly to the raw thread as soon as both remote atoms settle without a match", async () => {
    const harness = makeOwnershipSource();
    const pending = loadThreadNotificationTarget({
      environmentId: remoteEnv,
      threadId,
      status: "ready",
      explicitEnvironmentId: remoteEnv,
      silanEnabled: true,
      ownership: harness.source,
    });
    expect(pending).toBeInstanceOf(Promise);

    harness.setWorks([], true);
    harness.setRoster(AsyncResult.success({ threadAssignments: [], pendingDecisions: [] }));
    await expect(pending).resolves.toEqual({
      kind: "thread",
      environmentId: remoteEnv,
      threadId,
    });
    expect(harness.unsubscribeSpy).toHaveBeenCalledOnce();
  });

  it("falls back cleanly on timeout or disconnect without hanging", async () => {
    using _timers = fakeTimers();
    const timedOut = makeOwnershipSource();
    const pendingTimeout = loadThreadNotificationTarget({
      environmentId: remoteEnv,
      threadId,
      status: "ready",
      explicitEnvironmentId: remoteEnv,
      silanEnabled: true,
      ownership: timedOut.source,
    });
    vi.advanceTimersByTime(NOTIFICATION_OWNERSHIP_LOAD_TIMEOUT_MS);
    await expect(pendingTimeout).resolves.toEqual({
      kind: "thread",
      environmentId: remoteEnv,
      threadId,
    });
    expect(timedOut.unsubscribeSpy).toHaveBeenCalledOnce();

    const disconnected = makeOwnershipSource();
    const pendingDisconnect = loadThreadNotificationTarget({
      environmentId: remoteEnv,
      threadId,
      status: "ready",
      explicitEnvironmentId: remoteEnv,
      silanEnabled: true,
      ownership: disconnected.source,
    });
    disconnected.setAvailable(false);
    await expect(pendingDisconnect).resolves.toEqual({
      kind: "thread",
      environmentId: remoteEnv,
      threadId,
    });
  });

  it("resolves synchronously when Silan is disabled or approval routes straight to inbox", () => {
    const harness = makeOwnershipSource();
    expect(
      loadThreadNotificationTarget({
        environmentId: remoteEnv,
        threadId,
        status: "ready",
        explicitEnvironmentId: remoteEnv,
        silanEnabled: false,
        ownership: harness.source,
      }),
    ).toEqual({ kind: "thread", environmentId: remoteEnv, threadId });

    expect(
      loadThreadNotificationTarget({
        environmentId: remoteEnv,
        threadId,
        status: "approval",
        explicitEnvironmentId: remoteEnv,
        silanEnabled: true,
        ownership: harness.source,
      }),
    ).toEqual({ kind: "silan-inbox", explicitEnvironmentId: remoteEnv });
  });
});

describe("shouldSuppressThreadCompletionNotification", () => {
  const threadId = ThreadId.make("child-thread");
  const parentThreadId = ThreadId.make("parent-thread");
  const convId = SilanConversationId.make("c".repeat(32));
  const finishedAt = "2026-11-25T13:10:00.000Z";
  const afterFinishedAt = "2026-11-25T13:12:00.000Z";
  const beforeFinishedAt = "2026-11-25T13:05:00.000Z";

  const makeWork = (overrides: {
    readonly status?: "proposed" | "approved" | "completed";
    readonly delegationStatus?: "running" | "clarification" | "failed" | "executed";
    readonly resultStatus?:
      | "executed"
      | "verified"
      | "verificationFailed"
      | "boundaryViolation"
      | "userAccepted"
      | "userRejected";
    readonly consumedAt?: string;
  }) => ({
    conversationId: convId,
    status: overrides.status ?? "completed",
    expiresAt: "2026-11-26T00:00:00.000Z",
    delegation: {
      attempt: 1,
      threadId,
      sourceRunId: "r".repeat(32) as never,
      instanceId: "codex" as never,
      model: "gpt-5.4",
      status: overrides.delegationStatus ?? "executed",
      requestedAt: beforeFinishedAt,
      finishedAt,
      ...(overrides.consumedAt === undefined ? {} : { consumedAt: overrides.consumedAt }),
      events: [],
      ...(overrides.resultStatus === undefined
        ? {}
        : {
            result: {
              status: overrides.resultStatus,
              files: [],
              filesTruncated: false,
              finalMessage: "done",
              checkpoint: null,
              experience: { experienceId: "e".repeat(32) as never, experienceRevision: 1 as never },
            },
          }),
    },
  });

  it.each([
    [
      "child Bot thread spawned by a coordinating parent Bot",
      {
        threadAssignments: [{ threadId, parentThreadId }],
      },
      true,
    ],
    [
      "top-level Bot thread (parentThreadId null)",
      {
        threadAssignments: [{ threadId, parentThreadId: null }],
      },
      false,
    ],
    [
      "completed SilanWork explicitly stamped consumedAt by Silan",
      {
        works: [makeWork({ resultStatus: "executed", consumedAt: afterFinishedAt })],
      },
      true,
    ],
    [
      "completed SilanWork without consumedAt (even if unrelated conversation activity followed)",
      {
        works: [makeWork({ resultStatus: "executed" })],
      },
      false,
    ],
    [
      "SilanWork awaiting user acceptance (verified) even if consumedAt were set",
      {
        works: [
          makeWork({ status: "approved", resultStatus: "verified", consumedAt: afterFinishedAt }),
        ],
      },
      false,
    ],
    [
      "SilanWork with boundaryViolation even if consumedAt were set",
      {
        works: [
          makeWork({
            status: "approved",
            resultStatus: "boundaryViolation",
            consumedAt: afterFinishedAt,
          }),
        ],
      },
      false,
    ],
    [
      "failed SilanWork",
      {
        works: [makeWork({ status: "approved", delegationStatus: "failed" })],
      },
      false,
    ],
    [
      "user-accepted SilanWork milestone",
      {
        works: [makeWork({ status: "completed", resultStatus: "userAccepted" })],
      },
      false,
    ],
    ["standalone user thread", {}, false],
  ])("returns %s for %s", (_label, input, expected) => {
    expect(
      shouldSuppressThreadCompletionNotification({
        threadId,
        ...input,
      }),
    ).toBe(expected);
  });
});
