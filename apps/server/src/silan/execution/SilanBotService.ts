import { isSilanBotError } from "@t3tools/contracts/silan/bots";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { SilanCredentials } from "../foundation/SilanCredentials.ts";
import { SilanSpaces } from "../foundation/SilanSpaces.ts";
import { SilanStore } from "../foundation/SilanStore.ts";
import { SilanMemoryStore } from "../memory/SilanMemoryStore.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import { SilanNotes } from "../workspace/SilanNotes.ts";
import { SilanWorkerScheduler } from "./SilanWorkerScheduler.ts";
import { makeBotGovernance } from "./bots/botGovernance.ts";
import { makeBotGroups } from "./bots/botGroups.ts";
import { makeBotPrompts, type SilanRecordBotSkillLessonResult } from "./bots/botPrompts.ts";
import { makeBotRegistry } from "./bots/botRegistry.ts";
import { makeBotShared } from "./bots/botRunners.ts";
import { isLiveThreadStatus, type SilanBotDeps } from "./bots/botShared.ts";
import { makeBotTemplates } from "./bots/botTemplates.ts";
import { makeBotThreadSupervisor } from "./bots/botThreadSupervisor.ts";
import * as SilanExecutionPort from "./port/SilanExecutionPort.ts";

export type { SilanRecordBotSkillLessonResult };
export type { SilanRunActorBotProfile } from "./bots/botRunners.ts";
export type {
  PublishBotEvent,
  SilanBotPublishEvent,
  SilanCreateFromTemplateRunResult,
  SilanProposeFromRunResult,
} from "./bots/botShared.ts";

const make = Effect.gen(function* () {
  const store = yield* SilanStore;
  const notes = yield* SilanNotes;
  const sql = yield* SqlClient.SqlClient;
  const scope = yield* Scope.Scope;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const scheduler = yield* SilanWorkerScheduler;
  const lock = yield* KeyedLock.make<string>();

  const execution = Option.getOrUndefined(
    yield* Effect.serviceOption(SilanExecutionPort.SilanExecutionPort),
  );
  const spaces = Option.getOrUndefined(yield* Effect.serviceOption(SilanSpaces));
  const credentials = Option.getOrUndefined(yield* Effect.serviceOption(SilanCredentials));
  const unifiedMemory = Option.getOrUndefined(yield* Effect.serviceOption(SilanMemoryStore));
  const modelDriver = Option.getOrUndefined(yield* Effect.serviceOption(SilanModelDriver));
  const settingsService = Option.getOrUndefined(yield* Effect.serviceOption(ServerSettingsService));
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
  const fs = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
  const path = Option.getOrUndefined(yield* Effect.serviceOption(Path.Path));

  const deps: SilanBotDeps = {
    store,
    notes,
    sql,
    scope,
    random,
    digest,
    scheduler,
    lock,
    execution,
    spaces,
    credentials,
    unifiedMemory,
    modelDriver,
    settingsService,
    config,
    fs,
    path,
    followingThreads: new Set<string>(),
    encoder: new TextEncoder(),
  };

  const shared = makeBotShared(deps);
  const prompts = makeBotPrompts(deps, shared);
  const governance = makeBotGovernance(deps, shared, prompts);
  const supervisor = makeBotThreadSupervisor(deps, shared, governance);
  const groups = makeBotGroups(deps, shared, prompts, governance, supervisor);
  const registry = makeBotRegistry(deps, shared, prompts);
  const templates = makeBotTemplates(deps, shared, prompts, registry);

  return {
    getRoster: templates.getRoster,
    listTemplates: templates.listTemplates,
    createFromTemplate: templates.createFromTemplate,
    createFromTemplateRun: templates.createFromTemplateRun,
    buildCodingProviderSetupCard: templates.buildCodingProviderSetupCard,
    mutateBot: registry.mutateBot,
    mutateCategory: registry.mutateCategory,
    setProjectGovernance: governance.public.setProjectGovernance,
    setSpaceGovernance: governance.public.setSpaceGovernance,
    mutateGroup: groups.mutateGroup,
    launchBotThread: groups.launchBotThread,
    setBotRunnerOverride: registry.setBotRunnerOverride,
    stopBot: groups.stopBot,
    decideBotRequest: governance.public.decideBotRequest,
    appendBotSkillNote: prompts.public.appendBotSkillNote,
    recordBotSkillLesson: prompts.public.recordBotSkillLesson,
    recover: supervisor.public.recover,
    listActiveForContext: prompts.public.listActiveForContext,
    readNowSurface: prompts.public.readNowSurface,
    proposeFromRun: templates.proposeFromRun,
    validateWorkBotScope: governance.public.validateWorkBotScope,
    prepareDelegatedWorkBot: governance.public.prepareDelegatedWorkBot,
    registerWorkThreadAssignment: governance.public.registerWorkThreadAssignment,
    updateWorkThreadStatus: governance.public.updateWorkThreadStatus,
    evaluateAndRecordThreadRequest: governance.public.evaluateAndRecordThreadRequest,
    recordBotOutcome: shared.recordBotOutcome,
    publishActivityForBot: shared.publishActivityForBot,
    readBotThreadIdentity: shared.readBotThreadIdentity,
    loadRunActorBot: shared.loadRunActorBot,
    isLiveThreadStatus,
    isSilanBotError,
  };
});

export class SilanBotService extends Context.Service<
  SilanBotService,
  Effect.Success<typeof make>
>()("t3/silan/execution/SilanBotService") {}

export const layer = Layer.effect(SilanBotService, make);
