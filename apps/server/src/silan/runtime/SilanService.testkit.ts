import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert } from "@effect/vitest";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  ProjectId,
  EnvironmentId,
  ProviderInstanceId,
  WS_METHODS,
  WsSilanNotesRpcGroup,
} from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanRevision,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_OWNER_CLIENT_SCOPES,
  SilanModelError,
  type SilanModelMessage,
  type SilanModelToolCall,
  type SilanModelStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as RpcTest from "effect/rpc/RpcTest";
import * as RpcAuthorization from "../../auth/RpcAuthorization.ts";
import { silanNotesRpcHandlers } from "../../ws.ts";
import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { type SilanWorkCategory, type SilanWorkProposal } from "@t3tools/contracts/silan/work";
import * as SilanPrompts from "../context/SilanPrompts.ts";
import * as SilanWorkerScheduler from "../execution/SilanWorkerScheduler.ts";
import * as SilanRuntimeModule from "./SilanRuntime.ts";
import { SilanWorkPolicy } from "../execution/SilanWorkPolicy.ts";
import { SilanRunStore } from "../foundation/SilanRunStore.ts";
import { SilanModelDriver, type SilanModelBinding } from "../model/SilanModelDriver.ts";
import * as SilanStore from "../foundation/SilanStore.ts";
import * as Silan from "../layer.ts";
import * as SilanService from "./SilanService.ts";

export const environmentId = EnvironmentId.make("silan-test");
export const identity = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
  getEnvironmentId: Effect.succeed(environmentId),
});
export const owner: AuthenticatedSession = {
  sessionId: AuthSessionId.make("owner-one"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};
export const otherOwner = {
  ...owner,
  sessionId: AuthSessionId.make("owner-two"),
  subject: "cloud-connect",
  scopes: SILAN_OWNER_CLIENT_SCOPES,
};
export const createInput = {
  commandId: CommandId.make("create"),
  conversationId: SilanConversationId.make("silan-conversation"),
  title: "A conversation without a project",
  initialMessage: { content: "First message" },
};
export const appendInput = {
  commandId: CommandId.make("append"),
  conversationId: createInput.conversationId,
  expectedRevision: SilanRevision.make(1),
  content: "  Save this with its whitespace.\n",
  clientMetadata: { clientMessageId: "mobile-1", surface: "mobile" },
} as const;

export const binding = {
  selection: { instanceId: ProviderInstanceId.make("silan-test"), model: "test-model" },
};
export const started: SilanModelStreamEvent = {
  type: "responseStarted",
  model: binding.selection.model,
};
export const completed: SilanModelStreamEvent = { type: "completed", finishReason: "stop" };
export const reply = (text: string) =>
  Stream.fromIterable<SilanModelStreamEvent>([started, { type: "textDelta", text }, completed]);
export const makeSilanLayer = (
  stream: SilanModelBinding["stream"],
  configured = true,
  contextWindowTokens?: number,
  model = binding.selection.model,
  overrideService?: (
    service: SilanService.SilanService["Service"],
  ) => SilanService.SilanService["Service"],
  firstOutputTimeoutMs?: number,
) => {
  const modelLayer = Layer.succeed(SilanModelDriver, {
    binding: configured
      ? Effect.succeed({
          selection: { ...binding.selection, model },
          stream,
          ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }),
          ...(firstOutputTimeoutMs === undefined ? {} : { firstOutputTimeoutMs }),
        })
      : Effect.fail(new SilanModelError({ reason: "unconfigured" })),
  });
  const services = Silan.layerServices.pipe(Layer.provide(modelLayer));
  return (
    overrideService
      ? Layer.fresh(SilanRuntimeModule.layer).pipe(
          Layer.provide(
            Layer.effect(
              SilanService.SilanService,
              Effect.map(SilanService.SilanService, overrideService),
            ),
          ),
          Layer.provide(Layer.mergeAll(SilanPrompts.layer, SilanWorkerScheduler.layer, modelLayer)),
          Layer.provideMerge(services),
        )
      : services
  ).pipe(Layer.provide(Layer.merge(identity, NodeCrypto.layer)));
};
export const silanLayer = makeSilanLayer(() => Stream.empty, false);
export const memoryLayer = silanLayer.pipe(Layer.provide(SqlitePersistence.layerMemory));

export const dynamicContextText = (messages: ReadonlyArray<SilanModelMessage> | undefined) =>
  (messages ?? [])
    .slice(1)
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n");

export const dynamicContextJson = (messages: ReadonlyArray<SilanModelMessage> | undefined) => {
  const merged: Record<string, unknown> = {};
  for (const message of (messages ?? []).slice(1)) {
    if (message.role !== "system") continue;
    Object.assign(merged, JSON.parse(message.content) as Record<string, unknown>);
  }
  return merged;
};

export const generatingInput = {
  ...appendInput,
  runRequest: { materials: [{ name: "plan.md", text: "Mira 🎉 chairs the meeting." }] },
};
export const registerOwner = Effect.fn("SilanTest.registerOwner")(function* (
  caller: AuthenticatedSession = owner,
  hours = 1,
) {
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const issuedAt = yield* DateTime.now;
  yield* sessions.create({
    ...caller,
    scopes: [...caller.scopes],
    issuedAt,
    expiresAt: DateTime.add(issuedAt, { hours }),
    client: {
      label: null,
      ipAddress: null,
      userAgent: null,
      deviceType: "desktop",
      os: null,
      browser: null,
    },
  });
});

export const toolReply = (toolName: string, args: SilanModelToolCall["arguments"]) =>
  Stream.fromIterable<SilanModelStreamEvent>([
    started,
    { type: "toolCallCompleted", index: 0, toolCallId: toolName, toolName, arguments: args },
    { type: "completed", finishReason: "tool_calls" },
  ]);

export const awaitToolMilestone = (
  ready: Deferred.Deferred<void>,
  worker: Fiber.Fiber<boolean, unknown>,
  milestone: string,
) =>
  Effect.raceFirst(
    Deferred.await(ready),
    Fiber.await(worker).pipe(
      Effect.flatMap((exit) =>
        Effect.die(new Error(`Run settled before ${milestone}: ${exit._tag}`)),
      ),
    ),
  );

export const notesRpc = Effect.fn("SilanTest.notesRpc")(function* (caller: AuthenticatedSession) {
  const service = yield* SilanService.SilanService;
  const client = yield* RpcTest.makeClient(WsSilanNotesRpcGroup).pipe(
    Effect.provide(
      Layer.merge(
        WsSilanNotesRpcGroup.toLayer(silanNotesRpcHandlers(service, caller)),
        RpcAuthorization.layer(caller.scopes),
      ),
    ),
  );
  return {
    mutate: client[WS_METHODS.silanMutateNotes],
    get: client[WS_METHODS.silanGetNote],
    list: client[WS_METHODS.silanListNotes],
    findPages: client[WS_METHODS.silanFindNotePages],
    history: client[WS_METHODS.silanListNoteHistory],
    version: client[WS_METHODS.silanGetNoteHistory],
  };
});

export const workLayer = memoryLayer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "silan-work-" })),
  Layer.provideMerge(NodeServices.layer),
);

export const prepareWork = Effect.fn("SilanTest.prepareWork")(function* (
  pinnedNote = false,
  categories: ReadonlyArray<SilanWorkCategory> = ["read"],
  acceptance?: SilanWorkProposal["acceptance"],
  project?: { readonly projectId: ProjectId; readonly workspaceRoot: string },
) {
  yield* registerOwner();
  const service = yield* SilanService.SilanService;
  const policy = yield* SilanWorkPolicy;
  const store = yield* SilanStore.SilanStore;
  const runs = yield* SilanRunStore;
  const { conversation } = yield* service.createConversation(owner, createInput);
  const noteId = SilanWorkObjectId.make("work-source");
  if (pinnedNote) {
    yield* service.createNotePage(owner, {
      objectId: noteId,
      title: "Work notes",
      commandId: CommandId.make("create-note"),
    });
    yield* service.importNoteMarkdown(owner, {
      objectId: noteId,
      expectedRevision: SilanRevision.make(1),
      commandId: CommandId.make("add-note-content"),
      markdown: "Meeting notes for the summary.",
    });
  }
  const generated = yield* service.appendUserMessage(owner, {
    ...generatingInput,
    expectedRevision: conversation.revision,
    ...(pinnedNote ? { noteReference: { kind: "note" as const, objectId: noteId } } : {}),
  });
  assert.ok(generated.runId);
  const source = { id: generated.runId, conversationId: conversation.id };
  const authorize = store.resolveOwnerPrincipal(owner);
  const [material] = yield* runs.materials(generated.runId);
  assert.ok(material);
  const proposal: SilanWorkProposal = {
    title: "Summarize",
    goal: "Draft a short summary",
    categories,
    askUser: true,
    approvalReason: "Waiting on the user's decision.",
    budget: 2,
    expiresInMinutes: 5,
    materialIds: [material.materialId],
    ...(acceptance ? { acceptance } : {}),
    ...(pinnedNote ? { includePinnedNote: true } : {}),
    ...(project === undefined
      ? {}
      : { target: "mountedRepo" as const, projectId: project.projectId }),
  };
  const propose = (key: string, params = proposal) =>
    policy.propose(authorize, source, CommandId.make(key), params);
  const { result } = yield* propose("proposal");
  const approval = {
    conversationId: conversation.id,
    workId: result.work.id,
    expectedRevision: result.work.revision,
    commandId: CommandId.make("approve"),
    startImmediately: false,
  };
  const approved = Effect.fn("SilanTest.approveWork")(function* () {
    const { work } = yield* service.approveWork(owner, approval);
    const grant = yield* policy.grant(authorize, work.id, "read");
    const action = {
      workId: work.id,
      category: "read" as const,
      directory: work.resource.directory,
      budget: 1,
      parameters: {
        title: work.title,
        goal: work.goal,
        inputs: work.inputs,
        ...(work.acceptance ? { acceptance: work.acceptance } : {}),
      },
    };
    return { work, action, grant };
  });
  return {
    service,
    policy,
    authorize,
    approval,
    approved,
    propose,
    proposal,
    result,
    source,
    material,
  };
});
