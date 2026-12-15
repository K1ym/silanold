import type { CommandId } from "@t3tools/contracts";
import type { SilanConversationId, SilanRunId } from "@t3tools/contracts/silan/domain";
import {
  SilanAccessDeniedError,
  type SilanMutateQueueResult,
  type SilanRunEvent,
  type SilanRunFailure,
  type SilanRunProjection,
  type SilanStopRunInput,
} from "@t3tools/contracts/silan/protocol";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import type * as SqlError from "effect/sql/SqlError";

import { KeepAwake } from "../ports/HostPort.ts";
import * as SilanActionGate from "../execution/SilanActionGate.ts";
import * as SilanOutbox from "../foundation/SilanOutbox.ts";
import * as SilanRunStore from "../foundation/SilanRunStore.ts";
import * as SilanStore from "../foundation/SilanStore.ts";

const FLUSH_MILLIS = 75;
const FLUSH_BYTES = 4_096;
const REASONING_FLUSH_MILLIS = 75;
const REASONING_FLUSH_BYTES = 2_048;
const TRANSIENT_RING_LIMIT = 128;

type TextDelta = Extract<SilanRunEvent, { type: "textDelta" }>;
type ReasoningDelta = Extract<SilanRunEvent, { type: "reasoningDelta" }>;
type ToolStarted = Extract<SilanRunEvent, { type: "toolStarted" }>;
type TransientEvent = ReasoningDelta | ToolStarted;
type Run = SilanActionGate.SilanRunAuthority & { readonly id: SilanRunId };

interface ActiveTool {
  readonly toolCallId: string;
  readonly tool: string;
  readonly target?: string;
  readonly textOffset?: number;
}

interface RunText {
  readonly job: SilanOutbox.SilanJob;
  readonly run: Run;
  readonly ready: Queue.Queue<void>;
  readonly deltas: TextDelta[];
  sequence: number;
  pendingBytes: number;
  deadline: number;
  reasoningRound: number | undefined;
  reasoningTextOffset: number | undefined;
  reasoningPending: string;
  reasoningPendingBytes: number;
  reasoningDeadline: number;
  reasoningPublished: string;
  readonly activeTools: Map<string, ActiveTool>;
  readonly transientEvents: Array<{ readonly version: number; readonly event: TransientEvent }>;
}

const make = Effect.gen(function* () {
  const store = yield* SilanStore.SilanStore;
  const runs = yield* SilanRunStore.SilanRunStore;
  const outbox = yield* SilanOutbox.SilanOutbox;
  const gate = yield* SilanActionGate.SilanActionGate;
  const digest = yield* Digest.Digest;
  const encoder = new TextEncoder();
  const active = new Map<SilanRunId, Set<AbortController>>();
  const textByConversation = new Map<SilanConversationId, RunText>();
  const textGate = yield* Semaphore.make(1);
  let nextTransientVersion = 0;

  const signal = Effect.fn("SilanRunControl.signal")(function* (runId: SilanRunId) {
    const controller = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const controller = new AbortController();
        const existing = active.get(runId);
        if (existing) existing.add(controller);
        else active.set(runId, new Set([controller]));
        return controller;
      }),
      (controller) =>
        Effect.sync(() => {
          const controllers = active.get(runId);
          controllers?.delete(controller);
          if (controllers?.size === 0) active.delete(runId);
          controller.abort();
        }),
    );
    return controller.signal;
  });

  const stopSignal = (signal: AbortSignal) =>
    Effect.callback<void>((resume) => {
      const abort = () => resume(Effect.void);
      if (signal.aborted) {
        abort();
        return;
      }
      signal.addEventListener("abort", abort, { once: true });
      return Effect.sync(() => signal.removeEventListener("abort", abort));
    });

  const untilStopped = <A, E, R>(effect: Effect.Effect<A, E, R>, signal: AbortSignal) =>
    Effect.suspend(() =>
      signal.aborted
        ? Effect.interrupt
        : Effect.raceFirst(effect, stopSignal(signal).pipe(Effect.andThen(Effect.interrupt))),
    );

  const fence = Effect.fn("SilanRunControl.fence")(function* (
    job: SilanOutbox.SilanJob,
    run: SilanActionGate.SilanRunAuthority & { readonly id: SilanRunId },
  ) {
    if (job.runId !== run.id || !(yield* outbox.owns(job))) {
      return yield* new SilanAccessDeniedError({});
    }
    return yield* gate.authorizeRun(run);
  });

  const fenceRunning = Effect.fn("SilanRunControl.fenceRunning")(function* (
    job: SilanOutbox.SilanJob,
    run: SilanActionGate.SilanRunAuthority & { readonly id: SilanRunId },
  ) {
    const owner = yield* fence(job, run);
    if (job.channel !== "foreground" || !(yield* runs.isRunning(run, job.lease))) {
      return yield* new SilanAccessDeniedError({});
    }
    return owner;
  });

  const prepareAction = Effect.fn("SilanRunControl.prepareAction")(function* (
    job: SilanOutbox.SilanJob,
    run: Run,
    input: Pick<SilanOutbox.SilanActionIntent, "commandId" | "tool" | "expectedRevision"> & {
      readonly arguments: Readonly<Record<string, unknown>>;
      readonly target: ReadonlyArray<unknown>;
    },
  ) {
    const { expectedRevision: _revision, ...action } = input.arguments;
    const hash = (value: unknown) =>
      digest.digestHex(Digest.sha256, encoder.encode(stableStringify(value)));
    const argumentsDigest = yield* hash(input.arguments);
    const actionDigest = yield* "expectedRevision" in input.arguments
      ? hash(action)
      : Effect.succeed(argumentsDigest);
    return yield* outbox.transaction(
      Effect.gen(function* () {
        const owner = yield* fenceRunning(job, run);
        return yield* outbox.prepareAction(job, owner.principalId, {
          commandId: input.commandId,
          tool: input.tool,
          argumentsDigest,
          actionDigest,
          target: stableStringify(input.target),
          expectedRevision: input.expectedRevision,
        });
      }),
    );
  });

  const startAction = Effect.fn("SilanRunControl.startAction")(function* (
    job: SilanOutbox.SilanJob,
    run: Run,
    commandId: CommandId,
  ) {
    const published = yield* outbox.transaction(
      Effect.gen(function* () {
        yield* fenceRunning(job, run);
        const started = yield* outbox.startAction(job, commandId);
        if (!started) return yield* new SilanAccessDeniedError({});
        if (!started.retryOf) return false;
        const recovered = yield* runs.recoveryForRun(job.runId);
        return recovered
          ? yield* runs.recordActivity(job.runId, job.lease, { kind: "recovery", recovered })
          : false;
      }),
    );
    if (published) yield* runs.publish(run.conversationId);
  });

  const openText = Effect.fn("SilanRunControl.openText")(function* (
    job: SilanOutbox.SilanJob,
    run: Run,
    sequence: number,
  ) {
    const ready = yield* Queue.sliding<void>(1);
    const text: RunText = {
      job,
      run,
      ready,
      deltas: [],
      sequence,
      pendingBytes: 0,
      deadline: 0,
      reasoningRound: undefined,
      reasoningTextOffset: undefined,
      reasoningPending: "",
      reasoningPendingBytes: 0,
      reasoningDeadline: 0,
      reasoningPublished: "",
      activeTools: new Map(),
      transientEvents: [],
    };
    textByConversation.set(run.conversationId, text);
    KeepAwake.notifySilanRunChanged();
    return text;
  });

  function clearText(text: RunText) {
    text.deltas.length = 0;
    text.pendingBytes = 0;
  }

  function clearLiveReasoningUnsafe(text: RunText) {
    text.reasoningRound = undefined;
    text.reasoningTextOffset = undefined;
    text.reasoningPending = "";
    text.reasoningPendingBytes = 0;
    text.reasoningDeadline = 0;
    text.reasoningPublished = "";
    for (let index = text.transientEvents.length - 1; index >= 0; index -= 1) {
      if (text.transientEvents[index]!.event.type === "reasoningDelta") {
        text.transientEvents.splice(index, 1);
      }
    }
  }

  function closeText(text: RunText) {
    if (textByConversation.get(text.run.conversationId) === text) {
      clearText(text);
      clearLiveReasoningUnsafe(text);
      text.activeTools.clear();
      text.transientEvents.length = 0;
      textByConversation.delete(text.run.conversationId);
      KeepAwake.notifySilanRunChanged();
    }
  }

  function appendTransient(text: RunText, event: TransientEvent) {
    nextTransientVersion += 1;
    text.transientEvents.push({ version: nextTransientVersion, event });
    if (text.transientEvents.length > TRANSIENT_RING_LIMIT) {
      text.transientEvents.shift();
    }
    runs.notifyText(text.run.conversationId);
  }

  function publishPendingReasoning(text: RunText) {
    if (!text.reasoningPending || text.reasoningRound === undefined) return;
    const chunk = text.reasoningPending;
    const round = text.reasoningRound;
    const textOffset = text.reasoningTextOffset;
    text.reasoningPending = "";
    text.reasoningPendingBytes = 0;
    text.reasoningDeadline = 0;
    text.reasoningPublished += chunk;
    const { environmentId, ownerScope, conversationId, id } = text.run;
    appendTransient(text, {
      environmentId,
      ownerScope,
      conversationId,
      runId: id,
      type: "reasoningDelta",
      sequence: text.sequence,
      round,
      text: chunk,
      ...(textOffset === undefined ? {} : { textOffset }),
    });
  }

  const pushReasoning = Effect.fnUntraced(
    function* (
      text: RunText,
      round: number,
      delta: string,
      byteLength: number,
      textOffset?: number,
    ) {
      if (!delta) return;
      if (textByConversation.get(text.run.conversationId) !== text) {
        return yield* Effect.fail("accessChanged" as const);
      }
      if (text.reasoningRound !== round) {
        clearLiveReasoningUnsafe(text);
        text.reasoningRound = round;
        text.reasoningTextOffset = textOffset;
      } else if (text.reasoningTextOffset === undefined && textOffset !== undefined) {
        text.reasoningTextOffset = textOffset;
      }
      if (text.reasoningPendingBytes === 0) {
        text.reasoningDeadline = (yield* Clock.currentTimeMillis) + REASONING_FLUSH_MILLIS;
        Queue.offerUnsafe(text.ready, undefined);
      }
      text.reasoningPending += delta;
      text.reasoningPendingBytes += byteLength;
      if (text.reasoningPendingBytes >= REASONING_FLUSH_BYTES) {
        publishPendingReasoning(text);
      }
    },
    (effect) => textGate.withPermit(Effect.uninterruptible(effect)),
  );

  const clearLiveReasoning = Effect.fn("SilanRunControl.clearLiveReasoning")(
    (text: RunText) =>
      Effect.sync(() => {
        clearLiveReasoningUnsafe(text);
      }),
    (effect) => textGate.withPermit(Effect.uninterruptible(effect)),
  );

  const emitToolStarted = Effect.fn("SilanRunControl.emitToolStarted")(
    function* (text: RunText, tool: ActiveTool) {
      if (textByConversation.get(text.run.conversationId) !== text) return;
      if (!text.deltas.length) {
        const position = yield* runs.position(text.run).pipe(Effect.orDie);
        if (position > text.sequence) text.sequence = position;
      }
      text.activeTools.set(tool.toolCallId, tool);
      const { environmentId, ownerScope, conversationId, id } = text.run;
      appendTransient(text, {
        environmentId,
        ownerScope,
        conversationId,
        runId: id,
        type: "toolStarted",
        sequence: text.sequence,
        toolCallId: tool.toolCallId,
        tool: tool.tool,
        ...(tool.target === undefined ? {} : { target: tool.target }),
        ...(tool.textOffset === undefined ? {} : { textOffset: tool.textOffset }),
      });
    },
    (effect) => textGate.withPermit(Effect.uninterruptible(effect)),
  );

  const clearToolStarted = Effect.fn("SilanRunControl.clearToolStarted")(
    (text: RunText, toolCallId: string) =>
      Effect.sync(() => {
        text.activeTools.delete(toolCallId);
        for (let index = text.transientEvents.length - 1; index >= 0; index -= 1) {
          const event = text.transientEvents[index]!.event;
          if (event.type === "toolStarted" && event.toolCallId === toolCallId) {
            text.transientEvents.splice(index, 1);
          }
        }
      }),
    (effect) => textGate.withPermit(Effect.uninterruptible(effect)),
  );

  const writeText = Effect.fn("SilanRunControl.writeText")(function* (text: RunText) {
    if (!text.deltas.length) return true;
    let combined = "";
    const offsets: number[] = [];
    for (const delta of text.deltas) {
      if (combined.length) offsets.push(combined.length);
      combined += delta.text;
    }
    return yield* runs.append(text.run.id, text.job.lease, combined, offsets);
  });

  const flushLocked = Effect.fn("SilanRunControl.flushText")(function* (text: RunText) {
    if (!text.deltas.length) return;
    yield* outbox
      .transaction(
        Effect.gen(function* () {
          yield* fence(text.job, text.run);
          if (!(yield* writeText(text))) return yield* new SilanAccessDeniedError({});
        }),
      )
      .pipe(
        Effect.mapError((error): SilanRunFailure =>
          error._tag === "SilanAccessDeniedError" ? "accessChanged" : "modelFailed",
        ),
      );
    clearText(text);
    yield* runs.publish(text.run.conversationId);
  });

  const flushText = Effect.fn("SilanRunControl.flushPendingText")(function* (text: RunText) {
    if (text.deltas.length) yield* textGate.withPermit(Effect.uninterruptible(flushLocked(text)));
  });

  // Model chunks share the generation span and only enter SQLite when the batch is ready.
  const pushText = Effect.fnUntraced(
    function* (text: RunText, delta: string, byteLength: number) {
      if (!delta) return;
      if (textByConversation.get(text.run.conversationId) !== text) {
        return yield* Effect.fail("accessChanged" as const);
      }
      if (!text.deltas.length) {
        text.deadline = (yield* Clock.currentTimeMillis) + FLUSH_MILLIS;
        Queue.offerUnsafe(text.ready, undefined);
      }
      const { environmentId, ownerScope, conversationId, id } = text.run;
      text.deltas.push({
        environmentId,
        ownerScope,
        conversationId,
        runId: id,
        type: "textDelta",
        sequence: ++text.sequence,
        text: delta,
      });
      text.pendingBytes += byteLength;
      runs.notifyText(conversationId);
      if (text.pendingBytes >= FLUSH_BYTES) yield* flushLocked(text);
    },
    (effect) => textGate.withPermit(Effect.uninterruptible(effect)),
  );

  const flushOnTimer = Effect.fn("SilanRunControl.flushOnTimer")(function* (text: RunText) {
    return yield* Effect.forever(
      Effect.gen(function* () {
        yield* Queue.take(text.ready);
        while (text.deltas.length || text.reasoningPendingBytes > 0) {
          const now = yield* Clock.currentTimeMillis;
          const textDeadline = text.deltas.length ? text.deadline : Number.POSITIVE_INFINITY;
          const reasoningDeadline =
            text.reasoningPendingBytes > 0 ? text.reasoningDeadline : Number.POSITIVE_INFINITY;
          const nextDeadline = Math.min(textDeadline, reasoningDeadline);
          if (!Number.isFinite(nextDeadline)) break;
          if (nextDeadline > now) yield* Effect.sleep(nextDeadline - now);
          yield* textGate.withPermit(
            Effect.uninterruptible(
              Effect.gen(function* () {
                if (textByConversation.get(text.run.conversationId) !== text) return;
                const current = yield* Clock.currentTimeMillis;
                if (text.reasoningPendingBytes > 0 && text.reasoningDeadline <= current) {
                  publishPendingReasoning(text);
                }
                if (text.deltas.length && text.deadline <= current) {
                  yield* flushLocked(text);
                }
              }),
            ),
          );
        }
      }),
    );
  });

  function liveText(conversationId: SilanConversationId, after: number) {
    const deltas = textByConversation.get(conversationId)?.deltas;
    if (!deltas?.length) return [];
    return deltas.slice(Math.max(0, after - deltas[0]!.sequence + 1));
  }

  function transientCursor() {
    return nextTransientVersion;
  }

  function liveTransient(
    conversationId: SilanConversationId,
    afterVersion: number,
    minSequence: number,
  ): { readonly version: number; readonly events: ReadonlyArray<TransientEvent> } {
    const text = textByConversation.get(conversationId);
    if (!text?.transientEvents.length) return { version: nextTransientVersion, events: [] };
    const events: TransientEvent[] = [];
    for (const entry of text.transientEvents) {
      if (entry.version > afterVersion && entry.event.sequence >= minSequence) {
        events.push(entry.event);
      }
    }
    return { version: nextTransientVersion, events };
  }

  function liveTransientSnapshot(
    conversationId: SilanConversationId,
    sequence: number,
  ): { readonly version: number; readonly events: ReadonlyArray<TransientEvent> } {
    const text = textByConversation.get(conversationId);
    if (!text) return { version: nextTransientVersion, events: [] };
    const { environmentId, ownerScope, id } = text.run;
    const events: TransientEvent[] = [];
    if (text.reasoningRound !== undefined && text.reasoningPublished.length > 0) {
      events.push({
        environmentId,
        ownerScope,
        conversationId,
        runId: id,
        type: "reasoningDelta",
        sequence,
        round: text.reasoningRound,
        text: text.reasoningPublished,
        ...(text.reasoningTextOffset === undefined ? {} : { textOffset: text.reasoningTextOffset }),
      });
    }
    for (const tool of text.activeTools.values()) {
      events.push({
        environmentId,
        ownerScope,
        conversationId,
        runId: id,
        type: "toolStarted",
        sequence,
        toolCallId: tool.toolCallId,
        tool: tool.tool,
        ...(tool.target === undefined ? {} : { target: tool.target }),
        ...(tool.textOffset === undefined ? {} : { textOffset: tool.textOffset }),
      });
    }
    return { version: nextTransientVersion, events };
  }

  function livePosition(conversationId: SilanConversationId, durablePosition: number) {
    return Math.max(
      durablePosition,
      textByConversation.get(conversationId)?.deltas.at(-1)?.sequence ?? 0,
    );
  }

  function overlayText<
    P extends {
      readonly runs?: readonly SilanRunProjection[];
      readonly runSequence?: number;
    },
  >(page: P, conversationId: SilanConversationId): P {
    const text = textByConversation.get(conversationId);
    if (
      !text?.deltas.length ||
      page.runSequence === undefined ||
      page.runSequence >= text.sequence
    ) {
      return page;
    }
    const tail = liveText(conversationId, page.runSequence)
      .map((delta) => delta.text)
      .join("");
    return {
      ...page,
      runSequence: text.sequence,
      runs: page.runs?.map((run) =>
        run.id === text.run.id ? { ...run, sequence: text.sequence, text: run.text + tail } : run,
      ),
    };
  }

  const persistPendingText = Effect.fn("SilanRunControl.persistPendingText")(function* (
    text: RunText,
  ) {
    if (!text.deltas.length) return;
    const authorized = yield* fence(text.job, text.run).pipe(
      Effect.as(true),
      Effect.catchTags({ SilanAccessDeniedError: () => Effect.succeed(false) }),
    );
    if (!authorized || !(yield* writeText(text))) {
      yield* runs.skipText(text.run, text.sequence + 1);
    }
  });

  const synchronizeAppend = Effect.fn("SilanRunControl.synchronizeAppend")(
    function* <A, E>(conversationId: SilanConversationId, commit: Effect.Effect<A, E>) {
      const text = textByConversation.get(conversationId);
      if (!text) return yield* commit;
      if (text.deltas.length) {
        yield* outbox.transaction(persistPendingText(text)).pipe(Effect.orDie);
        clearText(text);
        yield* runs.publish(conversationId);
      }
      const result = yield* commit;
      text.sequence = yield* runs.position(text.run).pipe(Effect.orDie);
      return result;
    },
    (effect) => textGate.withPermit(Effect.uninterruptible(effect)),
  );

  const synchronizeQueueMutation = Effect.fn("SilanRunControl.synchronizeQueueMutation")(
    function* <E>(
      conversationId: SilanConversationId,
      runCommit: (
        beforeStop: Effect.Effect<void, SqlError.SqlError>,
      ) => Effect.Effect<SilanStore.Committed<SilanMutateQueueResult>, E>,
      getStoppedRunIds: () => ReadonlyArray<SilanRunId>,
    ) {
      const candidate = textByConversation.get(conversationId);
      const committed = yield* runCommit(candidate ? persistPendingText(candidate) : Effect.void);
      if (!committed.replayed) {
        const stoppedRunIds = getStoppedRunIds();
        if (stoppedRunIds.length > 0) {
          if (candidate) {
            if (stoppedRunIds.includes(candidate.run.id)) {
              closeText(candidate);
            } else {
              clearText(candidate);
              candidate.sequence = yield* runs.position(candidate.run).pipe(Effect.orDie);
            }
          }
          for (const stoppedId of stoppedRunIds) {
            for (const controller of active.get(stoppedId) ?? []) controller.abort();
          }
          yield* runs.publish(conversationId);
        } else if (candidate && committed.result.message) {
          clearText(candidate);
          candidate.sequence = yield* runs.position(candidate.run).pipe(Effect.orDie);
        }
      }
      return committed;
    },
    (effect) => textGate.withPermit(Effect.uninterruptible(effect)),
  );

  const stopRun = Effect.fn("SilanRunControl.stopRun")(
    function* (caller: SilanStore.SilanCaller, input: SilanStopRunInput) {
      const candidate = textByConversation.get(input.conversationId);
      const { result, replayed } = yield* store.stopRun(
        caller,
        input,
        candidate ? persistPendingText(candidate) : Effect.void,
      );
      if (!replayed) {
        if (candidate) {
          if (candidate.run.id === input.runId && result.run.status === "interrupted") {
            closeText(candidate);
          } else {
            clearText(candidate);
            candidate.sequence = yield* runs.position(candidate.run).pipe(Effect.orDie);
          }
        }
        if (result.run.status === "interrupted") {
          for (const controller of active.get(input.runId) ?? []) controller.abort();
        }
        KeepAwake.notifySilanRunChanged();
      }
      yield* runs.publish(input.conversationId);
      return result;
    },
    (effect) => textGate.withPermit(Effect.uninterruptible(effect)),
  );

  return {
    authorizeRun: gate.authorizeRun,
    fence,
    fenceRunning,
    prepareAction,
    startAction,
    signal,
    untilStopped,
    stopRun,
    synchronizeText: textGate.withPermit,
    synchronizeAppend,
    synchronizeQueueMutation,
    openText,
    pushText,
    pushReasoning,
    clearLiveReasoning,
    clearLiveReasoningUnsafe,
    emitToolStarted,
    clearToolStarted,
    flushText,
    flushOnTimer,
    liveText,
    transientCursor,
    liveTransient,
    liveTransientSnapshot,
    livePosition,
    overlayText,
    writeText,
    closeText,
  };
});

export class SilanRunControl extends Context.Service<
  SilanRunControl,
  Effect.Success<typeof make>
>()("t3/silan/runtime/SilanRunControl") {}

export const layer = Layer.effect(SilanRunControl, make);
