import { makeReadWorkMountSpec } from "./policy/workMountInputs.ts";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerConfig, ServerSettings } from "../ports/HostPort.ts";
import * as SilanExecutionPort from "./port/SilanExecutionPort.ts";
import { SilanBotService } from "./SilanBotService.ts";
import { SilanCredentials } from "../foundation/SilanCredentials.ts";
import { SilanRunStore } from "../foundation/SilanRunStore.ts";
import { SilanSpaces } from "../foundation/SilanSpaces.ts";
import { SilanStore } from "../foundation/SilanStore.ts";
import { SilanMemoryStore } from "../memory/SilanMemoryStore.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import { SilanNotes } from "../workspace/SilanNotes.ts";
import { makeWorkPolicyRecords } from "./policy/workPolicyRecords.ts";
import { makeWorkPolicyWorkspace } from "./policy/workPolicyWorkspace.ts";
import { makeWorkPolicyApproval } from "./policy/workPolicyApproval.ts";
import { makeWorkPolicyClaims } from "./policy/workPolicyClaims.ts";
export { scopeSnapshot, workParameters } from "./policy/workPolicyModel.ts";

const make = Effect.gen(function* () {
  const store = yield* SilanStore;
  const runs = yield* SilanRunStore;
  const notes = yield* SilanNotes;
  const sql = yield* SqlClient.SqlClient;
  const hash = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig.ServerConfig));
  const fs = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
  const path = Option.getOrUndefined(yield* Effect.serviceOption(Path.Path));
  const settingsService = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
  );
  const execution = Option.getOrUndefined(
    yield* Effect.serviceOption(SilanExecutionPort.SilanExecutionPort),
  );
  const bots = Option.getOrUndefined(yield* Effect.serviceOption(SilanBotService));
  const spaces = Option.getOrUndefined(yield* Effect.serviceOption(SilanSpaces));
  const credentials = Option.getOrUndefined(yield* Effect.serviceOption(SilanCredentials));
  const unifiedMemory = Option.getOrUndefined(yield* Effect.serviceOption(SilanMemoryStore));
  const modelDriver = Option.getOrUndefined(yield* Effect.serviceOption(SilanModelDriver));

  const records = makeWorkPolicyRecords({
    store,
    sql,
    credentials,
    notes,
    hash,
    settingsService,
    execution,
    modelDriver,
  });
  const readMountSpec = makeReadWorkMountSpec({ fs, path, spaces, hash });
  const workspace = makeWorkPolicyWorkspace({
    runs,
    sql,
    random,
    config,
    fs,
    path,
    execution,
    bots,
    spaces,
    ...records,
  });
  const approval = makeWorkPolicyApproval({
    readMountSpec,
    store,
    execution,
    runs,
    sql,
    random,
    config,
    path,
    bots,
    spaces,
    unifiedMemory,
    ...records,
    ...workspace,
  });
  const claims = makeWorkPolicyClaims({
    store,
    sql,
    random,
    path,
    unifiedMemory,
    ...records,
    ...workspace,
  });

  return {
    list: records.list,
    get: records.get,
    listAvailableExecutors: records.listAvailableExecutors,
    readApproval: records.readApproval,
    readOwned: records.readOwned,
    releaseWorktree: workspace.releaseWorktree,
    ...approval,
    ...claims,
  };
});

export class SilanWorkPolicy extends Context.Service<
  SilanWorkPolicy,
  Effect.Success<typeof make>
>()("t3/silan/execution/SilanWorkPolicy") {}

export const layer = Layer.effect(SilanWorkPolicy, make);
