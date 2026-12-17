import type { Authorize, Notify } from "./delegation/workAttemptModel.ts";
import { fail } from "./delegation/workAttemptModel.ts";
import { SilanOutbox } from "../foundation/SilanOutbox.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import { makeWorkAutoStart } from "./delegation/workAutoStart.ts";
import { makeWorkCoordinatorEvents } from "./policy/workCoordinatorEvents.ts";
import { makeWorkValidation } from "./workValidation.ts";
import { sweepOrphanEvalTempDirs } from "./workHostEvalRunner.ts";
import type { SilanOwner } from "../foundation/SilanStore.ts";
import { makeWorkSteer } from "./delegation/workSteer.ts";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as DateTime from "effect/DateTime";
import { worktreeSetupInstaller } from "./workWorkspaceSetup.ts";
import { type SilanWork, type SilanWorkId } from "@t3tools/contracts/silan/work";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as Scope from "effect/Scope";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerSettings } from "../ports/HostPort.ts";
import * as SilanExecutionPort from "./port/SilanExecutionPort.ts";
import { SilanBotService } from "./SilanBotService.ts";
import { SilanCredentials } from "../foundation/SilanCredentials.ts";
import { SilanStore } from "../foundation/SilanStore.ts";
import { SilanRunStore } from "../foundation/SilanRunStore.ts";
import { SilanSpaces } from "../foundation/SilanSpaces.ts";
import { SilanExperiences } from "../memory/SilanExperiences.ts";
import { SilanWorkPolicy } from "./SilanWorkPolicy.ts";
import { SilanWorkerScheduler } from "./SilanWorkerScheduler.ts";
import { makeWorkGitHandoffOperations } from "./workGitHandoff.ts";
import { makeWorktreeCleanup } from "./worktreeCleanup.ts";
import { makeWorkHostGateRunner } from "./workHostGateRunner.ts";
import { makeWorkAttemptStore } from "./delegation/workAttemptStore.ts";
import { makeWorkStop } from "./delegation/workStop.ts";
import { makeWorkObservation } from "./delegation/workObservation.ts";
import { makeWorkRecovery } from "./delegation/workRecovery.ts";
import { makeWorkResults } from "./delegation/workResults.ts";
import { makeWorkStart } from "./delegation/workStart.ts";
import { makeSilanFileSnapshots } from "./SilanFileSnapshots.ts";
import { makeSilanLightWorkRunner } from "./SilanLightWorkRunner.ts";

const make = Effect.gen(function* () {
  const store = yield* SilanStore;
  const runStore = yield* SilanRunStore;
  const outbox = yield* SilanOutbox;
  const coordinator = makeWorkCoordinatorEvents(runStore, outbox);
  const model = Option.getOrUndefined(yield* Effect.serviceOption(SilanModelDriver));
  const policy = yield* SilanWorkPolicy;
  const experiences = yield* SilanExperiences;
  const execution = yield* SilanExecutionPort.SilanExecutionPort;
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scope = yield* Scope.Scope;
  const sha = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const settingsService = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
  );
  const bots = Option.getOrUndefined(yield* Effect.serviceOption(SilanBotService));
  const spaces = Option.getOrUndefined(yield* Effect.serviceOption(SilanSpaces));
  const credentials = Option.getOrUndefined(yield* Effect.serviceOption(SilanCredentials));
  const lock = yield* KeyedLock.make<SilanWorkId>();
  const targetLock = yield* KeyedLock.make<string>();
  const scheduler = yield* SilanWorkerScheduler;
  const childSpawner = Option.getOrUndefined(
    yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner),
  );
  const installWorktree =
    childSpawner === undefined ? undefined : worktreeSetupInstaller(childSpawner);

  const attempts = makeWorkAttemptStore({
    store,
    policy,
    execution,
    sql,
    fs,
    path,
    sha,
    settingsService,
    credentials,
  });
  const stop = makeWorkStop({ store, policy, execution, sql, lock, ...attempts });
  const observer = makeWorkObservation({
    store,
    runStore,
    lock,
    experiences,
    path,
    policy,
    execution,
    sql,
    sha,
    bots,
    credentials,
    scope,
    scheduler,
    ...attempts,
    ...stop,
  });
  const recovery = makeWorkRecovery({
    store,
    policy,
    execution,
    sql,
    lock,
    scheduler,
    ...attempts,
    ...stop,
    ...observer,
  });
  const fileSnapshots = makeSilanFileSnapshots({ sql, random });
  const lightRunner = makeSilanLightWorkRunner({
    sql,
    policy,
    execution,
    bots,
    experiences,
    snapshots: fileSnapshots,
    scope,
    latest: attempts.latest,
    save: attempts.save,
    update: attempts.update,
    publishSnapshot: attempts.publishSnapshot,
    schedFork: scheduler.withBackground,
  });
  const results = makeWorkResults({
    store,
    policy,
    execution,
    experiences,
    sql,
    scheduler,
    lock,
    bots,
    ...attempts,
  });
  const startup = makeWorkStart({
    lightRunner: lightRunner.run,
    modelDriver: model,
    installWorktree,
    store,
    policy,
    execution,
    sql,
    fs,
    path,
    random,
    bots,
    spaces,
    credentials,
    lock,
    ...attempts,
    ...stop,
    ...observer,
  });
  const { latest, save, loadRedactionSecrets } = attempts;
  const gitHandoffOps = makeWorkGitHandoffOperations({
    sql,
    path,
    execution,
    spaces,
    lock,
    targetLock,
    latest,
    save,
    advanceResult: policy.advanceResult,
    loadRedactionSecrets,
  });
  const worktreeCleanup = makeWorktreeCleanup({
    lock,
    policy,
    latest,
    resolveMountRepoRoot: gitHandoffOps.resolveMountRepoRoot,
  });
  const syncExternalMergeWithCleanup = Effect.fn("SilanDelegationService.syncExternalMerge")(
    function* (owner: SilanOwner, work: SilanWork) {
      const hadReceipt = work.delegation?.result?.mergeReceipt !== undefined;
      const synced = yield* gitHandoffOps.syncExternalMerge(owner, work);
      if (!hadReceipt && synced.delegation?.result?.mergeReceipt !== undefined) {
        yield* worktreeCleanup.cleanupMergedWorktreeBestEffort(owner, synced.id);
      }
      return synced;
    },
  );

  const hostGateRunner = makeWorkHostGateRunner({
    sql,
    fs,
    path,
    random,
    execution,
    credentials,
    lock,
    latest,
    loadRedactionSecrets,
    recordWorkGateReceipt: gitHandoffOps.recordWorkGateReceipt,
    resolveMountRepoRoot: gitHandoffOps.resolveMountRepoRoot,
  });

  const autoStartGate = yield* Semaphore.make(1);
  const autoStart = makeWorkAutoStart(sql, store, policy, startup.start, attempts);
  const validation = makeWorkValidation({
    sql,
    fs,
    path,
    scope,
    random,
    lock,
    credentials,
    model,
    attempts,
    hostGate: hostGateRunner,
    coordinator,
    requestWorkRework: startup.requestWorkRework,
    nextSequence: store.nextScopeEventSequence,
    resolveSession: store.resolveRunOwner,
  });
  const { withLifecycle, notifyCoordinatorEvents } = coordinator;
  let drainRequested = false;
  const notifyAfterCommit =
    (notify: Notify): Notify =>
    (work, sequence) =>
      notifyCoordinatorEvents.pipe(Effect.andThen(notify(work, sequence)));

  return {
    start: (...[authorize, input, notify, ...rest]: Parameters<typeof startup.start>) =>
      withLifecycle(startup.start(authorize, input, notifyAfterCommit(notify), ...rest)),
    requestWorkRework: (
      ...[authorize, input, notify, notifyBot]: Parameters<typeof startup.requestWorkRework>
    ) =>
      withLifecycle(
        startup.requestWorkRework(authorize, input, notifyAfterCommit(notify), notifyBot),
      ),
    approveAndPrepare: (
      ...[authorize, input, notify, notifyBot]: Parameters<typeof autoStart.approve>
    ) =>
      withLifecycle(autoStart.approve(authorize, input, notifyAfterCommit(notify), notifyBot)).pipe(
        Effect.ensuring(notifyCoordinatorEvents),
      ),
    drainQueuedWork: Effect.fn("SilanDelegationService.drainQueuedWork")(function* (
      ...[notify, notifyBot]: Parameters<typeof autoStart.drain>
    ) {
      drainRequested = true;
      const drained = yield* autoStartGate.withPermitsIfAvailable(1)(
        Effect.gen(function* () {
          while (drainRequested) {
            drainRequested = false;
            yield* withLifecycle(autoStart.drain(notifyAfterCommit(notify), notifyBot));
          }
        }),
      );
      // A concurrent wake can arrive as the drain releases its permit.
      if (Option.isSome(drained) && drainRequested) yield* notifyCoordinatorEvents;
    }),
    startWorkGate: validation.startGate,
    runWorkEval: validation.startEval,
    startWorkBlindReview: validation.startReview,
    decideWorkBlindReview: (...args: Parameters<typeof validation.decideReview>) =>
      withLifecycle(validation.decideReview(args[0], args[1], notifyAfterCommit(args[2]), args[3])),
    getWorkValidationStatus: validation.status,
    cancelWorkValidation: validation.cancel,
    steerWork: makeWorkSteer({ policy, execution, sql, lock, store, ...attempts }),
    ...results,
    decideResult: (...args: Parameters<typeof results.decideResult>) =>
      withLifecycle(results.decideResult(...args)).pipe(Effect.tap(() => notifyCoordinatorEvents)),
    list: Effect.fn("SilanDelegationService.listWithMerges")(function* (
      ...[authorize, input]: Parameters<typeof attempts.list>
    ) {
      const owner = yield* authorize;
      const { works, hasMore, totalCount } = yield* attempts.list(Effect.succeed(owner), input);
      return {
        works: yield* Effect.forEach(works, (work) => syncExternalMergeWithCleanup(owner, work), {
          concurrency: 2,
        }),
        ...(hasMore !== undefined ? { hasMore } : {}),
        ...(totalCount !== undefined ? { totalCount } : {}),
      };
    }),
    check: Effect.fn("SilanDelegationService.checkWithMerge")(function* (
      ...[authorize, input]: Parameters<typeof attempts.check>
    ) {
      const owner = yield* authorize;
      return yield* syncExternalMergeWithCleanup(
        owner,
        yield* attempts.check(Effect.succeed(owner), input),
      );
    }),
    listWorkFileSnapshots: Effect.fn("SilanDelegationService.listWorkFileSnapshots")(
      function* (authorize: Authorize, input: { readonly workId: SilanWorkId }) {
        const owner = yield* authorize;
        const { work } = yield* policy.readOwned(owner, input.workId);
        return { work, snapshots: yield* fileSnapshots.listWorkSnapshots(owner, work.id) };
      },
      Effect.catchTags({ SqlError: Effect.die }),
    ),
    restoreWorkFiles: Effect.fn("SilanDelegationService.restoreWorkFiles")(
      function* (
        authorize: Authorize,
        input: {
          readonly workId: SilanWorkId;
          readonly snapshotId?: string | undefined;
        },
      ) {
        const owner = yield* authorize;
        const { work } = yield* policy.readOwned(owner, input.workId);
        const row = yield* attempts.latest(work.id);
        if (!row) return yield* fail("notFound");
        const outcomes = yield* fileSnapshots.undoWorkFiles(owner, {
          workId: work.id,
          rootDirectory: row.directory,
          ...(input.snapshotId === undefined ? {} : { snapshotId: input.snapshotId }),
        });
        const at = DateTime.formatIso(yield* DateTime.now);
        const sequence = yield* store.nextScopeEventSequence(owner, at);
        return {
          result: {
            work,
            outcomes,
            restoredCount: outcomes.filter((outcome) => outcome.status === "restored").length,
            draftCount: outcomes.filter((outcome) => outcome.status === "conflictSavedToDraft")
              .length,
          },
          sequence,
        };
      },
      Effect.catchTags({ SqlError: Effect.die }),
    ),
    cancel: (...args: Parameters<typeof stop.cancel>) =>
      withLifecycle(stop.cancel(...args)).pipe(Effect.tap(() => notifyCoordinatorEvents)),
    reconcileUncertainWork: (...args: Parameters<typeof recovery.reconcileUncertainWork>) =>
      withLifecycle(recovery.reconcileUncertainWork(...args)).pipe(
        Effect.tap(() => notifyCoordinatorEvents),
      ),
    releaseWorktree: Effect.fn("SilanDelegationService.releaseWorktree")(
      (owner: SilanOwner, input: { readonly workId: SilanWorkId; readonly force?: boolean }) =>
        lock.withLock(
          input.workId,
          policy.releaseWorktree(owner, input).pipe(Effect.uninterruptible),
        ),
    ),
    cleanupWorktree: worktreeCleanup.cleanupWorktree,
    revoke: (...args: Parameters<typeof stop.revoke>) =>
      withLifecycle(stop.revoke(...args)).pipe(Effect.tap(() => notifyCoordinatorEvents)),
    recover: (
      ...[notify, notifyBot, publishValidation]: [
        ...Parameters<typeof recovery.recover>,
        publishValidation?: Parameters<typeof validation.recover>[0],
      ]
    ) =>
      withLifecycle(
        sweepOrphanEvalTempDirs({ maxAgeMs: 0 }).pipe(
          Effect.provideService(Path.Path, path),
          Effect.catch((error) =>
            Effect.logWarning("Could not sweep orphaned Work eval directories", { error }),
          ),
          Effect.andThen(recovery.recover(notifyAfterCommit(notify), notifyBot)),
          Effect.andThen(gitHandoffOps.recoverPendingMerges()),
          Effect.andThen(validation.recover(publishValidation ?? (() => Effect.void))),
          Effect.andThen(notifyCoordinatorEvents),
        ),
      ),
    readWorkDiff: gitHandoffOps.readWorkDiff,
    recordWorkGateReceipt: gitHandoffOps.recordWorkGateReceipt,
    rebaseWork: gitHandoffOps.rebaseWork,
    proposeWorkMerge: gitHandoffOps.proposeWorkMerge,
    mergeWorkFastForward: (...args: Parameters<typeof gitHandoffOps.mergeWorkFastForward>) =>
      withLifecycle(gitHandoffOps.mergeWorkFastForward(...args)).pipe(
        Effect.tap((merged) =>
          worktreeCleanup.cleanupMergedWorktreeBestEffort(
            {
              environmentId: merged.work.environmentId,
              ownerScope: merged.work.ownerScope,
              principalId: merged.work.principalId,
            },
            merged.work.id,
          ),
        ),
        Effect.tap(() => notifyCoordinatorEvents),
      ),
    runWorkGate: Effect.fn("SilanDelegationService.runWorkGate")(function* (
      ...args: Parameters<typeof hostGateRunner.runWorkGate>
    ) {
      const result = yield* hostGateRunner.runWorkGate(...args);
      yield* coordinator.finishValidation(
        result.work,
        "gate",
        yield* random.uuidV4(),
        result.receipt.allPassed ? "passed" : "failed",
      );
      yield* notifyCoordinatorEvents;
      return result;
    }),
  };
});

export class SilanDelegationService extends Context.Service<
  SilanDelegationService,
  Effect.Success<typeof make>
>()("t3/silan/execution/SilanDelegationService") {}

export const layer = Layer.effect(SilanDelegationService, make);
