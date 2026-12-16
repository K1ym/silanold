import * as Layer from "effect/Layer";

import { AuthSessions, Scheduler, ServerSecretStore } from "./ports/HostPort.ts";
import * as SilanMcp from "./execution/SilanMcp.ts";
import * as SilanDelegation from "./execution/SilanDelegationService.ts";
import * as SilanBots from "./execution/SilanBotService.ts";
import * as T3ExecutionPortLive from "./execution/port/T3ExecutionPortLive.ts";
import * as SilanWorkPolicy from "./execution/SilanWorkPolicy.ts";
import * as SilanWorkerScheduler from "./execution/SilanWorkerScheduler.ts";
import * as SilanActionGate from "./execution/SilanActionGate.ts";
import * as SilanHooks from "./runtime/SilanHooks.ts";
import * as SilanRunControl from "./runtime/SilanRunControl.ts";
import * as SilanOutbox from "./foundation/SilanOutbox.ts";
import * as SilanCredentials from "./foundation/SilanCredentials.ts";
import * as SilanRunStore from "./foundation/SilanRunStore.ts";
import * as SilanSpaces from "./foundation/SilanSpaces.ts";
import * as SilanStore from "./foundation/SilanStore.ts";
import * as SilanModelDriver from "./model/SilanModelDriver.ts";
import * as SilanRuntime from "./runtime/SilanRuntime.ts";
import * as SilanService from "./runtime/SilanService.ts";

import * as SilanPrompts from "./context/SilanPrompts.ts";
import * as SilanExperiences from "./memory/SilanExperiences.ts";
import * as SilanMemoryConsolidator from "./memory/SilanMemoryConsolidator.ts";
import * as SilanMemoryIndex from "./memory/SilanMemoryIndex.ts";
import * as SilanMemoryStore from "./memory/SilanMemoryStore.ts";
import * as SilanMemoryTemporal from "./memory/SilanMemoryTemporal.ts";
import * as SilanReminderService from "./memory/SilanReminderService.ts";
import * as SilanImeAssistService from "./ime/SilanImeAssistService.ts";
import * as SilanImeTypingStore from "./ime/SilanImeTypingStore.ts";

import * as SilanNoteFiles from "./workspace/SilanNoteFiles.ts";
import * as SilanNoteRewrite from "./workspace/SilanNoteRewrite.ts";
import * as SilanNotes from "./workspace/SilanNotes.ts";
import * as SilanWorkObjects from "./workspace/SilanWorkObjects.ts";

const layerRuntime = SilanRuntime.layer.pipe(
  Layer.provideMerge(SilanService.layer),
  Layer.provideMerge(SilanRunControl.layer),
  Layer.provideMerge(SilanActionGate.layer),
  Layer.provideMerge(SilanHooks.layer),
);

const layerNoteFiles = SilanNoteFiles.layer.pipe(Layer.provide(SilanWorkObjects.layer));
const layerWorkspace = Layer.mergeAll(
  SilanWorkObjects.layer,
  layerNoteFiles,
  SilanNotes.layer.pipe(Layer.provide(SilanWorkObjects.layer), Layer.provide(layerNoteFiles)),
);

const providePersistence = <A, E, R>(layer: Layer.Layer<A, E, R>) =>
  layer.pipe(
    Layer.provideMerge(SilanNoteRewrite.layer),
    Layer.provideMerge(SilanMemoryConsolidator.layer),
    Layer.provideMerge(SilanWorkPolicy.layer),
    Layer.provideMerge(SilanBots.layer),
    Layer.provide(SilanWorkerScheduler.layer),
    Layer.provideMerge(layerWorkspace),
    Layer.provideMerge(SilanMemoryTemporal.layer),
    Layer.provideMerge(SilanImeTypingStore.layer),
    Layer.provideMerge(SilanMemoryStore.layer),
    Layer.provideMerge(Layer.merge(SilanExperiences.layer, SilanMemoryIndex.layer)),
    Layer.provide(SilanPrompts.layer),
    Layer.provideMerge(SilanSpaces.layer),
    Layer.provideMerge(SilanCredentials.layer),
    Layer.provideMerge(SilanStore.layer.pipe(Layer.provideMerge(AuthSessions.layer))),
    Layer.provideMerge(Layer.merge(SilanRunStore.layer, SilanOutbox.layer)),
    Layer.provideMerge(T3ExecutionPortLive.layer),
  );

export const layerServices = providePersistence(layerRuntime);

export const layerServicesWithDelegation = providePersistence(
  layerRuntime.pipe(Layer.provideMerge(SilanDelegation.layer)),
);

export const layer = Layer.merge(SilanReminderService.layer, SilanImeAssistService.layer).pipe(
  Layer.provideMerge(layerServicesWithDelegation),
  Layer.provide(Scheduler.layer),
  Layer.provide(SilanModelDriver.layer),
  Layer.provide(
    SilanMcp.layer.pipe(
      Layer.provide(SilanMcp.layerConnector),
      Layer.provide(SilanCredentials.layer),
      Layer.provide(ServerSecretStore.layer),
    ),
  ),
);
