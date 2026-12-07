import { CommandId } from "@t3tools/contracts";
import type { Authorize, Notify } from "./delegation/workAttemptModel.ts";
import type { SilanOwner } from "../foundation/SilanStore.ts";
import { makeWorkSteer } from "./delegation/workSteer.ts";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { worktreeSetupInstaller } from "./workWorkspaceSetup.ts";
import {
  type SilanWorkId,
  type SilanDecideWorkInput,
  type SilanStartWorkInput,
} from "@t3tools/contracts/silan/work";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerSettingsService } from "../../serverSettings.ts";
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
import { makeWorkHostGateRunner } from "./workHostGateRunner.ts";
import { makeWorkAttemptStore } from "./delegation/workAttemptStore.ts";
import { makeWorkStop } from "./delegation/workStop.ts";
import { makeWorkObservation } from "./delegation/workObservation.ts";
import { makeWorkRecovery } from "./delegation/workRecovery.ts";
import { makeWorkResults } from "./delegation/workResults.ts";
import { makeWorkStart } from "./delegation/workStart.ts";

const make = Effect.gen(function* () {
  const store = yield* SilanStore;
  const runStore = yield* SilanRunStore;
  const policy = yield* SilanWorkPolicy;
  const experiences = yield* SilanExperiences;
  const execution = yield* SilanExecutionPort.SilanExecutionPort;
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scope = yield* Scope.Scope;
  const sha = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const settingsService = Option.getOrUndefined(yield* Effect.serviceOption(ServerSettingsService));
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
  const results = makeWorkResults({
    store,
    policy,
    experiences,
    sql,
    scheduler,
    lock,
    ...attempts,
  });
  const startup = makeWorkStart({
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
  });

  const approveAndPrepare = Effect.fn("SilanDelegationService.approveAndPrepare")(
    (
      authorize: Authorize,
      approval: SilanDecideWorkInput,
      selection: Pick<SilanStartWorkInput, "instanceId" | "model" | "options">,
      notify: Notify,
    ) =>
      policy.approveAndPrepare(authorize, approval, (work) =>
        startup.start(
          authorize,
          {
            ...approval,
            ...selection,
            expectedRevision: work.revision,
            commandId: CommandId.make(`${approval.commandId}:start`),
          },
          notify,
        ),
      ),
  );

  return {
    ...startup,
    approveAndPrepare,
    steerWork: makeWorkSteer({ policy, execution, sql, lock, store, ...attempts }),
    ...results,
    list: attempts.list,
    check: attempts.check,
    cancel: stop.cancel,
    reconcileUncertainWork: recovery.reconcileUncertainWork,
    releaseWorktree: Effect.fn("SilanDelegationService.releaseWorktree")(
      (owner: SilanOwner, input: { readonly workId: SilanWorkId; readonly force?: boolean }) =>
        lock.withLock(
          input.workId,
          policy.releaseWorktree(owner, input).pipe(Effect.uninterruptible),
        ),
    ),
    revoke: stop.revoke,
    recover: (...args: Parameters<typeof recovery.recover>) =>
      recovery.recover(...args).pipe(Effect.andThen(gitHandoffOps.recoverPendingMerges())),
    readWorkDiff: gitHandoffOps.readWorkDiff,
    recordWorkGateReceipt: gitHandoffOps.recordWorkGateReceipt,
    rebaseWork: gitHandoffOps.rebaseWork,
    mergeWorkFastForward: gitHandoffOps.mergeWorkFastForward,
    runWorkGate: hostGateRunner.runWorkGate,
  };
});

export class SilanDelegationService extends Context.Service<
  SilanDelegationService,
  Effect.Success<typeof make>
>()("t3/silan/execution/SilanDelegationService") {}

export const layer = Layer.effect(SilanDelegationService, make);
