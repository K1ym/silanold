import { silanRunWallClockBudgetMs } from "@t3tools/contracts";
import type {
  SilanConversationId,
  SilanMemoryId,
  SilanRunId,
} from "@t3tools/contracts/silan/domain";
import type {
  SilanMemoryRestorationRecord,
  SilanRunMemoryUse,
} from "@t3tools/contracts/silan/memory";
import type { SilanRunFailure } from "@t3tools/contracts/silan/protocol";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import { bytes } from "../context/SilanContext.ts";
import { SilanPrompts } from "../context/SilanPrompts.ts";
import { SilanExperiences } from "../memory/SilanExperiences.ts";
import { SilanMemoryConsolidator, type RunMemoryGuard } from "../memory/SilanMemoryConsolidator.ts";
import * as UnifiedMemoryStore from "../memory/SilanMemoryStore.ts";
import { SilanMemoryTemporal } from "../memory/SilanMemoryTemporal.ts";
import { captureSilanAttachmentServices } from "../foundation/SilanAttachments.ts";
import {
  MEMORY_CONSOLIDATION_JOB_PREFIX,
  SilanOutbox,
  type SilanChannel,
  type SilanJob,
} from "../foundation/SilanOutbox.ts";
import {
  SilanRunStore,
  type SilanRunOutcome,
  type SilanRunScope,
} from "../foundation/SilanRunStore.ts";
import { SilanStore, type SilanOwner } from "../foundation/SilanStore.ts";
import { recoverRuns } from "../execution/SilanRecovery.ts";
import {
  FOREGROUND_WORKERS,
  SilanWorkerScheduler,
  type YieldForWork,
} from "../execution/SilanWorkerScheduler.ts";
import { SilanNotes } from "../workspace/SilanNotes.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import { SILAN_FIRST_OUTPUT_TIMEOUT_MS } from "../model/OpenAIStream.ts";
import { createAutoTitleWorker, MAX_PENDING_TITLES } from "./SilanAutoTitleWorker.ts";
import { createForegroundRunner } from "./SilanForegroundRunner.ts";
import { SilanHooks } from "./SilanHooks.ts";
import * as SilanRunControl from "./SilanRunControl.ts";
import * as SilanService from "./SilanService.ts";
import {
  BUDGET_REPLY,
  FINAL_REPLY_RESERVE_MS,
  MAX_ANSWER_BYTES,
  RUN_TIMEOUT,
  settleUsage,
  type RunUsage,
  type SilanWorkChannel,
} from "./SilanStreamRound.ts";
import { createSummaryWorker } from "./SilanSummaryWorker.ts";

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const outbox = yield* SilanOutbox;
  const prompts = yield* SilanPrompts;
  const experiences = yield* SilanExperiences;
  const unifiedMemory = yield* UnifiedMemoryStore.SilanMemoryStore;
  const memoryTemporal = yield* SilanMemoryTemporal;
  const consolidator = yield* SilanMemoryConsolidator;
  const runs = yield* SilanRunStore;
  const store = yield* SilanStore;
  const model = yield* SilanModelDriver;
  const control = yield* SilanRunControl.SilanRunControl;
  const digest = yield* Digest.Digest;
  const service = yield* SilanService.SilanService;
  const notes = yield* SilanNotes;
  const scheduler = yield* SilanWorkerScheduler;
  const hooks = yield* SilanHooks;
  const attachmentServices = yield* captureSilanAttachmentServices;

  type Run = NonNullable<Effect.Success<ReturnType<typeof runs.get>>>;
  type RunText = Effect.Success<ReturnType<typeof control.openText>>;
  const claimGate = yield* Semaphore.make(1);
  // A stopped run loses its lease before its model stream has necessarily exited.
  const executing = new Set<SilanConversationId>();
  type PendingTerminal = {
    readonly job: SilanJob;
    readonly run: Run;
    readonly text: RunText;
    readonly status: "completed" | "failed" | "interrupted";
    readonly failure: SilanRunFailure | null;
    readonly outcome?: SilanRunOutcome;
  };
  const pending = new Map<string, PendingTerminal>();
  const pendingTitles = new Map<SilanConversationId, SilanRunId>();
  const titleReady = yield* Effect.acquireRelease(Queue.sliding<void>(1), Queue.shutdown);
  // Summary jobs report into the executing run's accumulator; once it is gone
  // (the run settled or never started), they merge straight into the stored row.
  const usageByRun = new Map<SilanRunId, RunUsage>();
  // In-memory per-run memory access buffer flushed atomically inside commitTerminal.
  const memoryAccessesByRun = new Map<SilanRunId, UnifiedMemoryStore.SilanMemoryAccessLogInput[]>();
  // Per-run memory guard & explicitly authorized retract IDs for Orca ① anti-accidental-delete.
  const memoryGuardByRun = new Map<
    SilanRunId,
    {
      readonly guard: RunMemoryGuard;
      readonly authorizedRetractIds: Set<SilanMemoryId>;
    }
  >();
  let nextIdleWakeMs: number | undefined;

  const fence = Effect.fn("SilanRuntime.fence")(
    control.fence,
    Effect.catchTags({ SilanAccessDeniedError: () => Effect.fail("accessChanged" as const) }),
  );

  const fenceRunning = Effect.fn("SilanRuntime.fenceRunning")(
    control.fenceRunning,
    Effect.catchTags({ SilanAccessDeniedError: () => Effect.fail("accessChanged" as const) }),
  );

  const { foreground } = createForegroundRunner({
    sql,
    outbox,
    prompts,
    experiences,
    unifiedMemory,
    memoryTemporal,
    consolidator,
    runs,
    store,
    control,
    digest,
    service,
    notes,
    hooks,
    attachmentServices,
    usageByRun,
    memoryAccessesByRun,
    memoryGuardByRun,
    fenceRunning,
  });

  const notifyCoordinatorEvents = Effect.fn("SilanRuntime.notifyCoordinatorEvents")(
    (_scope?: SilanRunScope) => outbox.wake("foreground"),
  );

  const wakeCoordinatorUnlocked = Effect.fn("SilanRuntime.wakeCoordinatorUnlocked")(function* (
    scope: SilanRunScope,
  ) {
    if (executing.has(scope.conversationId) || (yield* runs.active(scope))) return undefined;
    if (yield* runs.hasQueuedUserInput(scope)) return undefined;
    for (const source of yield* runs.coordinatorSessions(scope)) {
      const owner = yield* store
        .resolveRunOwner(source.sessionId)
        .pipe(Effect.catchTags({ SilanAccessDeniedError: () => Effect.undefined }));
      if (
        !owner ||
        owner.environmentId !== scope.environmentId ||
        owner.ownerScope !== scope.ownerScope
      )
        continue;
      yield* service.dispatchPendingCredentialContinuation({ ...scope, ...source });
      const id = yield* outbox.transaction(
        Effect.gen(function* () {
          if (yield* runs.hasUnclaimedCoordinatorEvents(scope))
            yield* runs.releaseCoordinatorEvents(scope);
          const epoch = yield* store.readEpoch(owner);
          const runId = yield* runs.claimCoordinatorEvents(scope, {
            sessionId: source.sessionId,
            principalId: owner.principalId,
            epoch,
          });
          if (runId) yield* outbox.enqueue("foreground", runId, runId);
          return runId;
        }),
      );
      if (id) {
        yield* runs.publish(scope.conversationId);
        yield* notifyCoordinatorEvents(scope);
      }
      return id;
    }
    return undefined;
  });

  const wakeCoordinatorIfIdle = Effect.fn("SilanRuntime.wakeCoordinatorIfIdle")(
    wakeCoordinatorUnlocked,
    claimGate.withPermit,
  );

  const schedulePendingCoordinator = Effect.fn("SilanRuntime.schedulePendingCoordinator")(
    function* () {
      let progressed = false;
      for (const scope of yield* runs.pendingCoordinatorScopes()) {
        if (executing.has(scope.conversationId)) continue;
        if (yield* service.dispatchNextQueued(scope)) {
          progressed = true;
          continue;
        }
        if (yield* wakeCoordinatorUnlocked(scope)) return true;
      }
      return progressed;
    },
  );

  const recover = recoverRuns(runs, outbox).pipe(
    Effect.andThen(service.recoverWork),
    Effect.andThen(service.drainQueuedWork),
    Effect.andThen(
      claimGate.withPermit(
        Effect.gen(function* () {
          yield* schedulePendingCoordinator();
          yield* notifyCoordinatorEvents();
        }),
      ),
    ),
  );

  const commitTerminal = Effect.fn("SilanRuntime.commitTerminal")(function* (
    terminal: PendingTerminal,
  ) {
    const { job, run, text, status, failure, outcome } = terminal;
    const usage = usageByRun.get(run.id);
    const pendingMemoryAccesses = memoryAccessesByRun.get(run.id);
    const memoryGuard = memoryGuardByRun.get(run.id);
    let enqueueTitle = false;
    let settledCompleted = false;
    let restorations: ReadonlyArray<SilanMemoryRestorationRecord> = [];
    let authorizedOwner: SilanOwner | undefined;
    yield* control.synchronizeText(
      Effect.gen(function* () {
        yield* outbox.transaction(
          Effect.gen(function* () {
            if (!(yield* outbox.owns(job))) return;
            authorizedOwner = yield* control
              .authorizeRun(run)
              .pipe(Effect.catchTags({ SilanAccessDeniedError: () => Effect.undefined }));
            const authorized = authorizedOwner !== undefined;
            if (authorized) {
              yield* control.writeText(text);
            } else if (text.deltas.length) {
              yield* runs.skipText(run, text.sequence + 1);
            }
            if (usage && usage.modelCalls > 0) {
              const endedAt = yield* Clock.currentTimeMillis;
              yield* runs.mergeUsage(run.id, settleUsage(usage, endedAt));
            }
            if (authorizedOwner && memoryGuard) {
              restorations = yield* consolidator.reconcilePostRun(authorizedOwner, {
                runId: run.id,
                conversationId: run.conversationId,
                guard: memoryGuard.guard,
                authorizedRetractIds: memoryGuard.authorizedRetractIds,
              });
            }
            let memoryUses: ReadonlyArray<SilanRunMemoryUse> | undefined;
            if (authorized && pendingMemoryAccesses && pendingMemoryAccesses.length > 0) {
              yield* unifiedMemory.recordAccesses(run, pendingMemoryAccesses);
              memoryUses = (yield* runs.loadRunMemoryUses(run, [run.id])).get(run.id);
            }
            yield* runs.settle(
              run.id,
              job.lease,
              authorized ? status : "failed",
              authorized ? failure : "accessChanged",
              authorized
                ? {
                    ...outcome,
                    ...(memoryUses !== undefined && memoryUses.length > 0 ? { memoryUses } : {}),
                  }
                : undefined,
            );
            if (authorized && status === "completed") {
              settledCompleted = true;
              if (run.origin !== "coordinator_continuation" && !run.credentialContinuations) {
                enqueueTitle = yield* store.shouldAutoTitle(run);
              }
              yield* outbox.enqueue(
                "summary",
                MEMORY_CONSOLIDATION_JOB_PREFIX + run.conversationId,
                run.id,
              );
            }
            yield* outbox.finish(job);
          }),
        );
        // Usage and access-log buffers are durable only after the terminal transaction commits;
        // a failed commit is retried from the pending map, so both stay until then.
        usageByRun.delete(run.id);
        memoryAccessesByRun.delete(run.id);
        memoryGuard?.guard.release();
        memoryGuardByRun.delete(run.id);
        control.closeText(text);
        pending.delete(job.lease);
        yield* runs.publish(run.conversationId);
        if (authorizedOwner && restorations.length > 0) {
          yield* service.publishMemoryRestorations(authorizedOwner, restorations);
        }
        if (enqueueTitle && !pendingTitles.has(run.conversationId)) {
          if (pendingTitles.size >= MAX_PENDING_TITLES) {
            const oldest = pendingTitles.keys().next().value;
            if (oldest !== undefined) pendingTitles.delete(oldest);
          }
          pendingTitles.set(run.conversationId, run.id);
          yield* Queue.offer(titleReady, undefined);
        }
      }),
    );
    yield* hooks.emit({ phase: "runEnd", runId: run.id, status: terminal.status });
    return settledCompleted;
  }, Effect.uninterruptible);

  const claim = Effect.fn("SilanRuntime.claim")(function* (channel: SilanChannel) {
    return yield* outbox.transaction(
      Effect.gen(function* () {
        const job = yield* outbox.claim(channel, executing);
        if (!job) return undefined;
        const run = yield* runs.get(job.runId);
        if (!run) return yield* Effect.die("Missing Silan outbox run");
        if (channel === "summary") return { channel, job, run } as const;
        if (!(yield* runs.start(run.id, job.lease))) {
          return yield* Effect.die("Silan queued run has already started");
        }
        // Every nonempty delta consumes at least one byte of the run's answer budget.
        const sequence = yield* runs.reserveTextSequence(run, 2 * MAX_ANSWER_BYTES);
        return { channel, job, run, sequence } as const;
      }),
    );
  });

  const claimForeground = Effect.fn("SilanRuntime.claimForeground")(function* () {
    const [queued] = yield* runs.queuedCoordinatorWithUserInput();
    if (!queued) return yield* claim("foreground");
    yield* runs.stop(queued, queued.id);
    yield* outbox.retireRun(queued.id);
    yield* runs.releaseCoordinatorEvents(queued);
    return { channel: "preempted" as const, scope: queued };
  }, outbox.transaction);

  const nextForeground = Effect.fn("SilanRuntime.nextForeground")(function* () {
    const next = yield* claimForeground();
    if (next?.channel === "preempted") return next;
    if (next?.channel === "foreground") {
      executing.add(next.run.conversationId);
      return next;
    }
    const terminal = pending.values().next().value;
    if (terminal) {
      const completed = yield* commitTerminal(terminal);
      return { channel: "settled" as const, run: terminal.run, completed };
    }
    const progressed = yield* schedulePendingCoordinator();
    const scheduled = yield* claimForeground();
    if (!scheduled || scheduled.channel === "summary") return progressed;
    if (scheduled.channel === "foreground") executing.add(scheduled.run.conversationId);
    return scheduled;
  }, claimGate.withPermit);

  const afterForeground = Effect.fn("SilanRuntime.afterForeground")(function* (
    run: Run,
    completed: boolean,
  ) {
    if (run.origin !== "coordinator_continuation") yield* runs.releaseCoordinatorEvents(run);
    if (completed) {
      yield* service.dispatchNextQueued(run);
      if (executing.size === 0) yield* outbox.wake("summary");
    }
    yield* notifyCoordinatorEvents(run);
  });

  const executeForeground = Effect.fn("SilanRuntime.executeForeground")(
    (yieldForWork: YieldForWork, resumeForeground: Effect.Effect<void>) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          yield* service.drainQueuedWork;
          const next = yield* nextForeground();
          if (typeof next === "boolean") return next;
          if (next.channel === "preempted") {
            yield* runs.publish(next.scope.conversationId);
            yield* service.dispatchNextQueued(next.scope);
            yield* notifyCoordinatorEvents(next.scope);
            return true;
          }
          if (next.channel === "settled") {
            yield* afterForeground(next.run, next.completed);
            return true;
          }
          const { job, run, sequence } = next;
          const text = yield* control.openText(job, run, sequence);
          yield* runs.publish(run.conversationId);
          yield* outbox.wake("foreground");
          const exit = yield* restore(
            model.binding.pipe(
              Effect.mapError(() => "modelUnavailable" as const),
              Effect.timeoutOrElse({
                duration: RUN_TIMEOUT,
                orElse: () => Effect.fail("modelUnavailable" as const),
              }),
              Effect.flatMap((binding) =>
                Effect.gen(function* () {
                  // A thinking model can legitimately spend its whole
                  // first-output budget on one call; the run budget keeps a
                  // second slow call plus the final-reply reserve affordable,
                  // capped so a huge configured timeout cannot hold a run open.
                  const firstOutputMs =
                    binding.firstOutputTimeoutMs ?? SILAN_FIRST_OUTPUT_TIMEOUT_MS;
                  const runTimeout = silanRunWallClockBudgetMs(firstOutputMs / 1_000);
                  let botRunnerModel: string | undefined;
                  let botRunnerReasoningEffort: typeof run.requestedReasoningEffort;
                  if (run.actorBot) {
                    const actorOwner = yield* fenceRunning(job, run);
                    const actorConv = yield* store.readConversation(actorOwner, run.conversationId);
                    const actorProfile = yield* service
                      .loadRunActorBot(
                        job,
                        run,
                        run.actorBot.botId,
                        actorConv.spaceId ?? null,
                        actorConv.kind,
                      )
                      .pipe(
                        Effect.catchTags({
                          SilanAccessDeniedError: () => Effect.fail("accessChanged" as const),
                        }),
                      );
                    if (!actorProfile) {
                      return yield* Effect.fail("accessChanged" as const);
                    }
                    if (actorProfile.bot.defaultRunner.kind === "silanModel") {
                      botRunnerModel = actorProfile.bot.defaultRunner.model;
                      botRunnerReasoningEffort = actorProfile.bot.defaultRunner.reasoningEffort;
                    }
                  }
                  const effectiveRun =
                    botRunnerModel === undefined && botRunnerReasoningEffort === undefined
                      ? run
                      : {
                          ...run,
                          ...(run.requestedModel === undefined && botRunnerModel !== undefined
                            ? { requestedModel: botRunnerModel }
                            : {}),
                          ...(run.requestedReasoningEffort === undefined &&
                          botRunnerReasoningEffort !== undefined
                            ? { requestedReasoningEffort: botRunnerReasoningEffort }
                            : {}),
                        };
                  const resolvedModel = effectiveRun.requestedModel ?? binding.selection.model;
                  const resolvedReasoningEffort =
                    effectiveRun.requestedReasoningEffort !== undefined
                      ? effectiveRun.requestedReasoningEffort
                      : binding.reasoningEffort;
                  yield* runs.setRunModel(run.id, job.lease, {
                    model: resolvedModel,
                    ...(resolvedReasoningEffort === undefined
                      ? {}
                      : { reasoningEffort: resolvedReasoningEffort }),
                  });
                  yield* runs.mergeUsage(run.id, {
                    modelCalls: 0,
                    inputTokens: 0,
                    outputTokens: 0,
                    durationMs: 0,
                    wallClockBudgetMs: runTimeout,
                  });
                  const toolDeadline =
                    (yield* Clock.currentTimeMillis) + runTimeout - FINAL_REPLY_RESERVE_MS;
                  return yield* Effect.scoped(
                    foreground(
                      job,
                      effectiveRun,
                      text,
                      binding,
                      yieldForWork,
                      resumeForeground,
                      toolDeadline,
                    ),
                  ).pipe(
                    Effect.timeoutOrElse({
                      duration: runTimeout,
                      orElse: Effect.fn("SilanRuntime.wallClockFallback")(function* () {
                        const saved = yield* runs.get(run.id);
                        const fallback =
                          saved?.text || text.deltas.length ? "\n\n" + BUDGET_REPLY : BUDGET_REPLY;
                        yield* control.pushText(text, fallback, bytes(fallback));
                        return { budgetLimit: "wallClock" as const };
                      }),
                    }),
                  );
                }),
              ),
              Effect.raceFirst(control.flushOnTimer(text)),
            ),
          ).pipe(Effect.exit);
          const interrupted = Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause);
          const error = Exit.findErrorOption(exit);
          const failure =
            Exit.isSuccess(exit) || interrupted
              ? null
              : error._tag === "Some" && typeof error.value === "string"
                ? error.value
                : "modelFailed";
          const terminal: PendingTerminal = {
            job,
            run,
            text,
            status: interrupted ? "interrupted" : failure === null ? "completed" : "failed",
            failure,
            ...(Exit.isSuccess(exit) ? { outcome: exit.value } : {}),
          };
          const settledCompleted = yield* claimGate.withPermit(
            Effect.gen(function* () {
              executing.delete(run.conversationId);
              pending.set(job.lease, terminal);
              return yield* commitTerminal(terminal);
            }),
          );
          yield* afterForeground(run, settledCompleted);
          return true;
        }),
      ),
  );

  const { executeSummary } = createSummaryWorker({
    outbox,
    prompts,
    unifiedMemory,
    consolidator,
    runs,
    store,
    model,
    control,
    service,
    executing,
    usageByRun,
    fence,
    claim,
    scheduleIdleWake: (retryAfterMs) => {
      nextIdleWakeMs =
        nextIdleWakeMs === undefined ? retryAfterMs : Math.min(nextIdleWakeMs, retryAfterMs);
    },
  });

  const { executeAutoTitle } = createAutoTitleWorker({
    outbox,
    runs,
    store,
    model,
    control,
    service,
    pendingTitles,
  });

  const executeOne = Effect.fn("SilanRuntime.executeOne")((channel: SilanWorkChannel) =>
    channel === "foreground"
      ? scheduler.withForeground(executeForeground)
      : channel === "summary"
        ? executeSummary()
        : executeAutoTitle(),
  );

  const drain = Effect.fn("SilanRuntime.drain")(function* (channel: SilanWorkChannel) {
    let pending = yield* executeOne(channel);
    while (pending) pending = yield* executeOne(channel);
  });

  const awaitChannelWork = (channel: SilanWorkChannel) => {
    if (channel === "title") return Queue.take(titleReady);
    if (channel === "summary") {
      return Effect.suspend(() => {
        const delayMs = nextIdleWakeMs;
        nextIdleWakeMs = undefined;
        if (delayMs === undefined) return outbox.awaitWork("summary");
        return Effect.raceFirst(
          outbox.awaitWork("summary"),
          Effect.sleep(Duration.millis(delayMs)),
        );
      });
    }
    return outbox.awaitWork(channel);
  };

  const workLoop = (channel: SilanWorkChannel) =>
    Effect.forever(
      drain(channel).pipe(
        Effect.andThen(awaitChannelWork(channel)),
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          () =>
            Effect.logError("Silan outbox could not process pending work", { channel }).pipe(
              Effect.andThen(Effect.sleep("1 second")),
            ),
        ),
      ),
    );

  const work = Effect.fn("SilanRuntime.work")((channel: SilanWorkChannel) =>
    channel === "foreground"
      ? Effect.forEach(Array.from({ length: FOREGROUND_WORKERS }), () => workLoop(channel), {
          concurrency: "unbounded",
          discard: true,
        })
      : workLoop(channel),
  );

  return { executeOne, drain, recover, work, wakeCoordinatorIfIdle, notifyCoordinatorEvents };
});

export class SilanRuntime extends Context.Service<SilanRuntime, Effect.Success<typeof make>>()(
  "t3/silan/runtime/SilanRuntime",
) {}

export const layer = Layer.effect(SilanRuntime, make);
