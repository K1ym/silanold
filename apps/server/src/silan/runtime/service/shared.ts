import type { ChatAttachment } from "@t3tools/contracts";
import type { SilanMutateSpaceResult } from "@t3tools/contracts/silan/spaces";
import {
  SilanAccessDeniedError,
  type SilanRunActivity,
  type SilanRunRequest,
  type SilanStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";

import { ServerConfig, ServerSettings } from "../../ports/HostPort.ts";
import * as SilanActionGate from "../../execution/SilanActionGate.ts";
import { SilanBotService } from "../../execution/SilanBotService.ts";
import { SilanDelegationService } from "../../execution/SilanDelegationService.ts";
import { SilanMcp } from "../../execution/SilanMcp.ts";
import { SilanWorkPolicy } from "../../execution/SilanWorkPolicy.ts";
import { SilanExecutionPort } from "../../execution/port/SilanExecutionPort.ts";
import {
  captureSilanAttachmentServices,
  extractAttachmentMaterials,
} from "../../foundation/SilanAttachments.ts";
import { SilanCredentials } from "../../foundation/SilanCredentials.ts";
import { SilanOutbox, type SilanJob } from "../../foundation/SilanOutbox.ts";
import { SilanRunStore, type SilanMaterial } from "../../foundation/SilanRunStore.ts";
import { SilanSpaces } from "../../foundation/SilanSpaces.ts";
import * as SilanStore from "../../foundation/SilanStore.ts";
import { SilanExperiences } from "../../memory/SilanExperiences.ts";
import { SilanMemoryConsolidator } from "../../memory/SilanMemoryConsolidator.ts";
import { SilanMemoryIndex } from "../../memory/SilanMemoryIndex.ts";
import { SilanMemoryStore as UnifiedMemoryStore } from "../../memory/SilanMemoryStore.ts";
import { SilanMemoryTemporal } from "../../memory/SilanMemoryTemporal.ts";
import { SilanModelDriver } from "../../model/SilanModelDriver.ts";
import * as SilanNoteRewrite from "../../workspace/SilanNoteRewrite.ts";
import * as SilanNotes from "../../workspace/SilanNotes.ts";
import * as SilanRunControl from "../SilanRunControl.ts";
import { snapshotWorkspaceFile } from "../SilanTools.ts";

const REPLAY_BUFFER_CAPACITY = 256;

export type NoteRun = SilanActionGate.SilanRunAuthority & {
  readonly id: SilanJob["runId"];
  readonly origin?: "user" | "coordinator_continuation" | undefined;
};
export type SilanLiveEvent = Exclude<SilanStreamEvent, { readonly type: "snapshot" }>;

export const buildSilanServiceContext = Effect.gen(function* () {
  const store = yield* SilanStore.SilanStore;
  const notes = yield* SilanNotes.SilanNotes;
  const noteRewrite = Option.getOrUndefined(
    yield* Effect.serviceOption(SilanNoteRewrite.SilanNoteRewrite),
  );
  const work = yield* SilanWorkPolicy;
  const bots = yield* SilanBotService;
  const mcp = Option.getOrUndefined(yield* Effect.serviceOption(SilanMcp));
  const delegation = Option.getOrUndefined(yield* Effect.serviceOption(SilanDelegationService));
  const runs = yield* SilanRunStore;
  const outbox = yield* SilanOutbox;
  const actions = yield* SilanActionGate.SilanActionGate;
  const control = yield* SilanRunControl.SilanRunControl;
  const model = yield* SilanModelDriver;
  const spaces = yield* SilanSpaces;
  const credentials = yield* SilanCredentials;
  const execution = Option.getOrUndefined(yield* Effect.serviceOption(SilanExecutionPort));
  const experiences = yield* SilanExperiences;
  const consolidator = yield* SilanMemoryConsolidator;
  const unifiedMemory = Option.getOrUndefined(yield* Effect.serviceOption(UnifiedMemoryStore));
  const memoryTemporal = Option.getOrUndefined(yield* Effect.serviceOption(SilanMemoryTemporal));
  const memoryIndex = yield* SilanMemoryIndex;
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig.ServerConfig));
  const settingsService = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
  );
  const attachmentServices = yield* captureSilanAttachmentServices;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const encoder = new TextEncoder();

  const prepareRun = Effect.fn("SilanService.prepareRun")(function* (
    request: SilanRunRequest,
    references: ReadonlyArray<SilanMaterial>,
    attachments?: ReadonlyArray<ChatAttachment>,
  ) {
    const files = yield* Effect.forEach(request.workspaceFiles ?? [], (grant) =>
      snapshotWorkspaceFile(grant, config),
    );
    const extracted = yield* extractAttachmentMaterials(attachmentServices, attachments);
    const snapshots = yield* Effect.forEach(
      [...request.materials, ...files, ...extracted],
      (snapshot) =>
        Effect.gen(function* () {
          return {
            ...snapshot,
            revision: 1 as const,
            materialId: yield* random.uuidV4(),
            digest: yield* digest.digestHex(Digest.sha256, encoder.encode(snapshot.text)),
          };
        }),
    );
    return [...snapshots, ...references];
  });

  // The store binds this service instance to one environment and its single owner scope.
  const events = yield* Effect.acquireRelease(
    PubSub.sliding<SilanLiveEvent>(REPLAY_BUFFER_CAPACITY),
    PubSub.shutdown,
  );
  const gate = yield* Semaphore.make(1);
  const replayBuffer: Array<SilanLiveEvent> = [];

  const publishLiveEvent = Effect.fn("SilanService.publishLiveEvent")(function* (
    event: SilanLiveEvent,
  ) {
    replayBuffer.push(event);
    if (replayBuffer.length > REPLAY_BUFFER_CAPACITY) {
      replayBuffer.shift();
    }
    yield* PubSub.publish<SilanLiveEvent>(events, event);
  });

  const authorizeNoteRun = (job: SilanJob, run: NoteRun) =>
    control.fenceRunning(job, run).pipe(Effect.catchTags({ SqlError: Effect.die }));

  const commitRunContextChange = Effect.fn("SilanService.commitRunContextChange")(
    <C extends SilanStore.Committed<Pick<SilanMutateSpaceResult, "scopeContextEpoch">>, E>(
      job: SilanJob,
      run: SilanActionGate.SilanRunAuthority & { readonly id: SilanJob["runId"] },
      mutate: (
        authorize: Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>,
      ) => Effect.Effect<C, E>,
      activity: (result: C["result"]) => SilanRunActivity,
    ) =>
      outbox
        .transaction(
          Effect.gen(function* () {
            const committed = yield* mutate(
              control.fenceRunning(job, run).pipe(Effect.catchTags({ SqlError: Effect.die })),
            );
            const epoch = committed.result.scopeContextEpoch;
            if (
              committed.sequence > 0 &&
              epoch !== run.epoch &&
              !(yield* runs.advanceContextEpoch(run, job.lease, epoch))
            ) {
              return yield* new SilanAccessDeniedError({});
            }
            if (
              committed.sequence > 0 &&
              !(yield* runs.recordActivity(run.id, job.lease, activity(committed.result)))
            ) {
              return yield* new SilanAccessDeniedError({});
            }
            return committed;
          }),
        )
        .pipe(
          Effect.tap(({ sequence }) =>
            sequence > 0 ? runs.publish(run.conversationId) : Effect.void,
          ),
        ),
  );

  return {
    store,
    notes,
    noteRewrite,
    work,
    bots,
    mcp,
    delegation,
    runs,
    outbox,
    actions,
    control,
    model,
    spaces,
    credentials,
    execution,
    experiences,
    consolidator,
    unifiedMemory,
    memoryTemporal,
    memoryIndex,
    config,
    settingsService,
    random,
    digest,
    encoder,
    events,
    gate,
    replayBuffer,
    prepareRun,
    publishLiveEvent,
    authorizeNoteRun,
    commitRunContextChange,
  };
});

export type SilanServiceContext = Effect.Success<typeof buildSilanServiceContext>;
