import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { AuthSessions, ServerEnvironment } from "../ports/HostPort.ts";
import { captureSilanAttachmentServices } from "./SilanAttachments.ts";
import { SilanOutbox } from "./SilanOutbox.ts";
import { SilanRunStore } from "./SilanRunStore.ts";
import { makeConversationStore, type SilanConversationStore } from "./stores/conversationStore.ts";
import {
  makeSharedStore,
  type SilanSharedPublicStore,
  type SilanStoreDeps,
} from "./stores/shared.ts";
import { makeSpaceStore, type SilanSpaceStore } from "./stores/spaceStore.ts";
import { makeWorkAndBotStore, type SilanWorkAndBotStore } from "./stores/workAndBotStore.ts";
import {
  makeWorkspaceNoteStore,
  type SilanWorkspaceNoteStore,
} from "./stores/workspaceNoteStore.ts";

export type {
  Committed,
  CommittedQueueMutation,
  DispatchedQueuedMessage,
  SilanCaller,
  SilanConversationSearchCursor,
  SilanFindConversationsInput,
  SilanFindConversationsResult,
  SilanFoundConversation,
  SilanFoundTurn,
  SilanOwner,
  SynchronizeQueueCommit,
} from "./stores/shared.ts";

export class SilanStore extends Context.Service<
  SilanStore,
  SilanSharedPublicStore &
    SilanConversationStore &
    SilanSpaceStore &
    SilanWorkspaceNoteStore &
    SilanWorkAndBotStore
>()("t3/silan/foundation/SilanStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const runs = yield* SilanRunStore;
  const outbox = yield* SilanOutbox;
  const authSessions = yield* AuthSessions.AuthSessionRepository;
  const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const environmentId = yield* identity.getEnvironmentId;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const attachmentServices = yield* captureSilanAttachmentServices;

  const deps: SilanStoreDeps = {
    sql,
    runs,
    outbox,
    authSessions,
    environmentId,
    random,
    digest,
    attachmentServices,
  };

  const shared = makeSharedStore(deps);
  const spaces = makeSpaceStore(deps, shared);
  const workspaceNotes = makeWorkspaceNoteStore(deps, shared);
  const workAndBots = makeWorkAndBotStore(shared);
  const conversations = makeConversationStore(deps, shared, {
    ensureSpaceExists: spaces.ensureSpaceExists,
    ensureSpaceMountBelongsToSpace: spaces.ensureSpaceMountBelongsToSpace,
  });

  return SilanStore.of({
    ...shared.public,
    ...conversations,
    ...spaces.public,
    ...workspaceNotes,
    ...workAndBots,
  });
});

export const layer = Layer.effect(SilanStore, make);
