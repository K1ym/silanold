import { Server as McpFixtureServer } from "@modelcontextprotocol/sdk/server/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import * as SilanMcp from "../execution/SilanMcp.ts";
import { McpSchema, McpServer } from "effect/ai";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import { McpInvocationContext } from "../../mcp/McpInvocationContext.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  type Project,
  ProviderDriverKind,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  EnvironmentId,
  ProviderInstanceId,
  WS_METHODS,
  WsSilanNotesRpcGroup,
} from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanMessageId,
  SilanMemoryId,
  SilanPrincipalId,
  SilanScopeId,
  SilanSpaceId,
  SilanSpaceMountId,
  type SilanConversation,
  SilanRevision,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry, SilanMemoryEntryError } from "@t3tools/contracts/silan/memory";
import {
  SilanExportNoteMarkdownResult,
  SilanGetNoteResult,
  SilanMutateNotesInput,
  type SilanNoteMutation,
} from "@t3tools/contracts/silan/notes";
import {
  SILAN_OWNER_CLIENT_SCOPES,
  SILAN_PAGE_MAX_LIMIT,
  SILAN_QUEUE_MAX_ITEMS,
  isSilanRunRetryable,
  SilanAppendUserMessageInput,
  type SilanAppendUserMessageResult,
  SilanModelError,
  type SilanModelMessage,
  type SilanModelRequest,
  type SilanModelToolCall,
  type SilanModelStreamEvent,
  SilanListConversationsInput,
  SilanListMessagesInput,
  type SilanMutationError,
  type SilanQueueMutationError,
  type SilanRunEvent,
} from "@t3tools/contracts/silan/protocol";
import { versionOfParts } from "@t3tools/notes/platform/history-record";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as RpcTest from "effect/rpc/RpcTest";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as RpcAuthorization from "../../auth/RpcAuthorization.ts";
import { silanNotesRpcHandlers } from "../../ws.ts";
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import * as McpOAuth from "../../auth/McpOAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import {
  MCP_APPROVAL_SUBJECT_PREFIX,
  PEER_LINK_PAIRING_SUBJECT_PREFIX,
} from "../../persistence/AuthPairingLinks.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import {
  SILAN_BUILD_MIGRATION_HEAD,
  recordedSilanMigrations,
} from "../../persistence/databaseMigrationHead.ts";
import { runMigrations } from "../../persistence/Migrations.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { SilanDelegationService } from "../execution/SilanDelegationService.ts";
import {
  SilanWorkId,
  SilanWork,
  type SilanWorkCategory,
  type SilanWorkProposal,
} from "@t3tools/contracts/silan/work";
import {
  OrchestratorProjectionError,
  OrchestratorV2,
} from "../../orchestration-v2/Orchestrator.ts";
import {
  emptyProjection,
  ProjectionStoreThreadNotFoundError,
} from "../../orchestration-v2/ProjectionStore.ts";
import {
  ProviderAdapterRegistryV2,
  layerFromAdapters,
} from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import {
  ThreadLaunchService,
  type ThreadLaunchInput,
} from "../../orchestration-v2/ThreadLaunchService.ts";
import { CheckpointStore } from "../../checkpointing/CheckpointStore.ts";
import {
  ProjectNotFoundError,
  ProjectService,
  type ProjectBootstrapInput,
  type ProjectUpdateInput,
} from "../../project/ProjectService.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as ProcessRunner from "../../processRunner.ts";
import type { ProviderAdapterV2 } from "@t3tools/provider-core/server/ProviderAdapter";
import * as SilanPrompts from "../context/SilanPrompts.ts";
import * as SilanWorkerScheduler from "../execution/SilanWorkerScheduler.ts";
import * as SilanRuntimeModule from "./SilanRuntime.ts";
import { selectSilanRoundTools } from "./SilanTools.ts";
import { SilanWorkPolicy } from "../execution/SilanWorkPolicy.ts";
import { SilanJournalCommand, SilanOutbox } from "../foundation/SilanOutbox.ts";
import { SilanRunStore } from "../foundation/SilanRunStore.ts";
import { estimateSilanInput } from "../context/SilanContext.ts";
import { SilanExperiences } from "../memory/SilanExperiences.ts";
import { SilanMemoryStore as UnifiedMemoryStore } from "../memory/SilanMemoryStore.ts";
import * as SilanModel from "../model/SilanModelDriver.ts";
import { SilanModelDriver, type SilanModelBinding } from "../model/SilanModelDriver.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { SilanRuntime } from "./SilanRuntime.ts";
import * as SilanStore from "../foundation/SilanStore.ts";
import * as Silan from "../layer.ts";
import * as SilanService from "./SilanService.ts";
import { SilanRunControl } from "./SilanRunControl.ts";
import { SilanHooks } from "./SilanHooks.ts";
import {
  BUDGET_REPLY_ZH,
  FINAL_REPLY_TOKENS,
  MAX_ROUND_CALLS,
  MAX_TRUNCATION_RECOVERIES,
} from "./SilanStreamRound.ts";
import { SilanNotes } from "../workspace/SilanNotes.ts";
import { SilanWebSearchFetcher } from "./tools/webSearchTool.ts";

const isConversationsInput = Schema.is(SilanListConversationsInput);
const isMessagesInput = Schema.is(SilanListMessagesInput);
const isAppendInput = Schema.is(SilanAppendUserMessageInput);

const environmentId = EnvironmentId.make("silan-test");
const identity = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
  getEnvironmentId: Effect.succeed(environmentId),
});
const owner: AuthenticatedSession = {
  sessionId: AuthSessionId.make("owner-one"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};
const otherOwner = {
  ...owner,
  sessionId: AuthSessionId.make("owner-two"),
  subject: "cloud-connect",
  scopes: SILAN_OWNER_CLIENT_SCOPES,
};
const createInput = {
  commandId: CommandId.make("create"),
  conversationId: SilanConversationId.make("silan-conversation"),
  title: "A conversation without a project",
  initialMessage: { content: "First message" },
};
const appendInput = {
  commandId: CommandId.make("append"),
  conversationId: createInput.conversationId,
  expectedRevision: SilanRevision.make(1),
  content: "  Save this with its whitespace.\n",
  clientMetadata: { clientMessageId: "mobile-1", surface: "mobile" },
} as const;

const binding = {
  selection: { instanceId: ProviderInstanceId.make("silan-test"), model: "test-model" },
};
const started: SilanModelStreamEvent = { type: "responseStarted", model: binding.selection.model };
const completed: SilanModelStreamEvent = { type: "completed", finishReason: "stop" };
const reply = (text: string) =>
  Stream.fromIterable<SilanModelStreamEvent>([started, { type: "textDelta", text }, completed]);
const makeSilanLayer = (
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
const silanLayer = makeSilanLayer(() => Stream.empty, false);
const memoryLayer = silanLayer.pipe(Layer.provide(SqlitePersistence.layerMemory));

const dynamicContextText = (messages: ReadonlyArray<SilanModelMessage> | undefined) =>
  (messages ?? [])
    .slice(1)
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n");

const dynamicContextJson = (messages: ReadonlyArray<SilanModelMessage> | undefined) => {
  const merged: Record<string, unknown> = {};
  for (const message of (messages ?? []).slice(1)) {
    if (message.role !== "system") continue;
    Object.assign(merged, JSON.parse(message.content) as Record<string, unknown>);
  }
  return merged;
};

const generatingInput = {
  ...appendInput,
  runRequest: { materials: [{ name: "plan.md", text: "Mira 🎉 chairs the meeting." }] },
};
const registerOwner = Effect.fn("SilanTest.registerOwner")(function* (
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

it.effect("shares committed updates between owner devices and replays exact receipts once", () =>
  Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    yield* registerOwner();
    yield* registerOwner(otherOwner);
    const ready = yield* Deferred.make<void>();
    const subscription = yield* service.subscribe(otherOwner).pipe(
      Stream.tap((event) =>
        event.type === "snapshot" ? Deferred.succeed(ready, undefined) : Effect.void,
      ),
      Stream.take(3),
      Stream.runCollect,
      Effect.forkScoped,
    );
    yield* Deferred.await(ready);
    const created = yield* service.createConversation(owner, createInput);
    assert.equal(created.conversation.createdByPrincipalId, "local-owner");
    assert.equal(created.conversation.ownerScope, "personal:local-owner");
    assert.ok(created.message);
    assert.equal(created.message.ordinal, 1);
    assert.deepStrictEqual(
      yield* service.getConversation(otherOwner, { conversationId: created.conversation.id }),
      {
        conversation: created.conversation,
        messages: [created.message],
        nextCursor: null,
        sequence: 1,
      },
    );

    const [appended, replay] = yield* Effect.all(
      [
        service.appendUserMessage(otherOwner, appendInput),
        service.appendUserMessage(owner, appendInput),
      ],
      { concurrency: 2 },
    );
    assert.deepStrictEqual(replay, appended);
    assert.deepStrictEqual(yield* service.createConversation(otherOwner, createInput), created);
    assert.equal(appended.conversation.revision, 2);
    assert.equal(appended.message.ordinal, 2);
    assert.equal(appended.message.authorPrincipalId, "local-owner");
    assert.equal(appended.message.content, appendInput.content);
    assert.deepStrictEqual(appended.message.clientMetadata, appendInput.clientMetadata);
    const events = yield* Fiber.join(subscription);
    assert.deepStrictEqual(
      events.map((event) => [
        event.type,
        event.sequence,
        event.type === "snapshot" ? event.reset : null,
      ]),
      [
        ["snapshot", 0, true],
        ["conversationCreated", 1, null],
        ["messageAppended", 2, null],
      ],
    );
    assert.deepStrictEqual(
      events[2]?.type === "messageAppended" && events[2].message,
      appended.message,
    );
    assert.deepStrictEqual(
      yield* service.subscribe(owner, { afterSequence: 1 }).pipe(
        Stream.take(2),
        Stream.runCollect,
        Effect.map((resumed) =>
          resumed.map((event) => [
            event.type,
            event.sequence,
            event.type === "snapshot" ? event.reset : null,
          ]),
        ),
      ),
      [
        ["snapshot", 2, false],
        ["messageAppended", 2, null],
      ],
    );

    const crossOperation = yield* service
      .appendUserMessage(owner, {
        ...appendInput,
        commandId: createInput.commandId,
      })
      .pipe(Effect.flip);
    assert.strictEqual(crossOperation._tag, "SilanCommandConflictError");

    for (const changed of [
      { ...appendInput, content: "different" },
      { ...appendInput, expectedRevision: SilanRevision.make(2) },
      {
        ...appendInput,
        clientMetadata: { ...appendInput.clientMetadata, surface: "web" as const },
      },
    ]) {
      assert.strictEqual(
        (yield* service.appendUserMessage(owner, changed).pipe(Effect.flip))._tag,
        "SilanCommandConflictError",
      );
    }

    const stale = yield* service
      .appendUserMessage(owner, {
        ...appendInput,
        commandId: CommandId.make("competing append"),
      })
      .pipe(Effect.flip);
    expect(stale).toMatchObject({
      _tag: "SilanRevisionConflictError",
      conversationId: createInput.conversationId,
      expectedRevision: 1,
      actualRevision: 2,
    });
    assert.deepStrictEqual(
      yield* service.getConversation(owner, { conversationId: created.conversation.id }),
      {
        conversation: appended.conversation,
        messages: [appended.message, created.message],
        nextCursor: null,
        sequence: 2,
      },
    );
  }).pipe(Effect.provide(memoryLayer)),
);

it.effect(
  "denies Silan access and receipt replay to restricted or externally revoked sessions",
  () =>
    Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      yield* registerOwner();
      yield* registerOwner(otherOwner);
      const authSessions = yield* AuthSessions.AuthSessionRepository;
      yield* service.createConversation(owner, createInput);
      yield* service.appendUserMessage(owner, appendInput);

      const issuedAt = yield* DateTime.now;
      const expiresAt = DateTime.add(issuedAt, { hours: 1 });
      const revocableOwner: AuthenticatedSession = {
        ...owner,
        sessionId: AuthSessionId.make("owner-revocable"),
      };
      yield* authSessions.create({
        sessionId: revocableOwner.sessionId,
        subject: revocableOwner.subject,
        method: revocableOwner.method,
        scopes: [...revocableOwner.scopes],
        client: {
          label: null,
          ipAddress: null,
          userAgent: null,
          deviceType: "desktop",
          os: null,
          browser: null,
        },
        issuedAt,
        expiresAt,
      });

      const liveReady = yield* Deferred.make<void>();
      const liveStream = yield* service.subscribe(revocableOwner, { afterSequence: 2 }).pipe(
        Stream.tap((event) =>
          event.type === "snapshot" ? Deferred.succeed(liveReady, undefined) : Effect.void,
        ),
        Stream.take(2),
        Stream.runCollect,
        Effect.flip,
        Effect.forkScoped,
      );
      yield* Deferred.await(liveReady);
      yield* authSessions.revoke({
        sessionId: revocableOwner.sessionId,
        revokedAt: issuedAt,
      });
      yield* service.createConversation(owner, {
        commandId: CommandId.make("post-revoke"),
        conversationId: SilanConversationId.make("post-revoke"),
      });
      assert.strictEqual((yield* Fiber.join(liveStream))._tag, "SilanAccessDeniedError");

      const restrictedCallers: ReadonlyArray<AuthenticatedSession | undefined> = [
        undefined,
        revocableOwner,
        { ...owner, sessionId: AuthSessionId.make("guest"), subject: "guest", scopes: [] },
        { ...otherOwner, scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope] },
        { ...otherOwner, peerLink: true },
        { ...otherOwner, subject: `${PEER_LINK_PAIRING_SUBJECT_PREFIX}auto` },
        { ...otherOwner, subject: "mcp-client" },
        { ...otherOwner, subject: `${MCP_APPROVAL_SUBJECT_PREFIX}auto` },
      ];
      for (const caller of restrictedCallers) {
        const requests: ReadonlyArray<
          Effect.Effect<
            unknown,
            SilanMutationError | SilanQueueMutationError | SilanMemoryEntryError
          >
        > = [
          service.getConversation(caller, { conversationId: createInput.conversationId }),
          service.listConversations(caller, {}),
          service.listMessages(caller, { conversationId: createInput.conversationId }),
          service.listQueue(caller, { conversationId: createInput.conversationId }),
          service.mutateQueue(caller, {
            conversationId: createInput.conversationId,
            commandId: CommandId.make("restricted queue write"),
            change: { action: "enqueue", content: "Restricted queue item" },
          }),
          service.listMemoryEntries(caller, {}),
          service.searchMemoryEntries(caller, { query: "private" }),
          service.mutateMemoryEntry(caller, {
            commandId: CommandId.make("restricted memory write"),
            change: {
              action: "forget",
              memoryId: SilanMemoryId.make("private"),
              expectedRevision: SilanRevision.make(1),
            },
          }),
          service.subscribe(caller).pipe(Stream.take(1), Stream.runCollect),
          service
            .subscribeRuns(caller, { conversationId: createInput.conversationId })
            .pipe(Stream.take(1), Stream.runCollect),
          service.createConversation(caller, createInput),
          service.createConversation(caller, { commandId: CommandId.make("new") }),
          service.appendUserMessage(caller, appendInput),
          service.appendUserMessage(caller, {
            ...appendInput,
            commandId: CommandId.make("new append"),
            expectedRevision: SilanRevision.make(2),
          }),
        ];
        const results = yield* Effect.forEach(requests, (request) =>
          request.pipe(Effect.asVoid, Effect.flip),
        );
        assert.ok(results.every((error) => error._tag === "SilanAccessDeniedError"));
      }
    }).pipe(Effect.provide(memoryLayer)),
);

it.effect(
  "pages conversations across concurrent appends and rejects malformed cursors or lone surrogates",
  () =>
    Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      yield* registerOwner();
      yield* registerOwner(otherOwner);
      for (const id of ["a", "b", "c"]) {
        yield* service.createConversation(owner, {
          commandId: CommandId.make(id),
          conversationId: SilanConversationId.make(id),
        });
      }
      const first = yield* service.listConversations(owner, { limit: 2 });
      assert.deepStrictEqual(
        first.conversations.map(({ id }) => id),
        ["c", "b"],
      );
      assert.equal(first.conversations[0]?.updatedAt, first.conversations[1]?.updatedAt);
      assert.ok(first.nextCursor);

      yield* TestClock.adjust("1 second");
      yield* service.appendUserMessage(owner, {
        commandId: CommandId.make("append-a"),
        conversationId: SilanConversationId.make("a"),
        expectedRevision: SilanRevision.make(1),
        content: "Moves a to the top of live list without dropping it from the open cursor",
      });

      const last = yield* service.listConversations(owner, {
        cursor: first.nextCursor,
        limit: 2,
      });
      assert.deepStrictEqual(
        last.conversations.map(({ id }) => id),
        ["a"],
      );
      assert.equal(last.conversations[0]?.revision, 2);
      assert.equal(last.nextCursor, null);

      const { conversation } = yield* service.createConversation(owner, createInput);
      const second = yield* service.appendUserMessage(owner, appendInput);
      yield* service.appendUserMessage(owner, {
        ...appendInput,
        expectedRevision: second.conversation.revision,
        commandId: CommandId.make("third"),
      });
      const firstMessages = yield* service.getConversation(owner, {
        conversationId: conversation.id,
        limit: 2,
      });
      assert.deepStrictEqual(
        firstMessages.messages.map(({ ordinal }) => ordinal),
        [3, 2],
      );
      assert.ok(firstMessages.nextCursor);
      const lastMessages = yield* service.listMessages(owner, {
        conversationId: conversation.id,
        limit: 2,
        cursor: firstMessages.nextCursor,
      });
      assert.deepStrictEqual(
        lastMessages.messages.map(({ ordinal }) => ordinal),
        [1],
      );
      assert.equal(lastMessages.nextCursor, null);

      const loneSurrogate = "a\uD800b";
      assert.isFalse(isAppendInput({ ...appendInput, content: loneSurrogate }));
      assert.strictEqual(
        (yield* service
          .appendUserMessage(owner, {
            ...appendInput,
            commandId: CommandId.make("surrogate"),
            content: loneSurrogate,
          })
          .pipe(Effect.flip))._tag,
        "SilanValidationError",
      );

      const invalidCursor = {
        updatedAt: "",
        conversationId: SilanConversationId.make("a"),
      };
      assert.isFalse(isConversationsInput({ cursor: invalidCursor }));
      assert.strictEqual(
        (yield* service.listConversations(owner, { cursor: invalidCursor }).pipe(Effect.flip))._tag,
        "SilanValidationError",
      );

      const tooLarge = SILAN_PAGE_MAX_LIMIT + 1;
      for (const limit of [0, 1.5, tooLarge]) {
        assert.strictEqual(
          (yield* service.listConversations(owner, { limit }).pipe(Effect.flip))._tag,
          "SilanValidationError",
        );
        assert.strictEqual(
          (yield* service
            .listMessages(owner, { conversationId: conversation.id, limit })
            .pipe(Effect.flip))._tag,
          "SilanValidationError",
        );
        assert.isFalse(isConversationsInput({ limit }));
        assert.isFalse(isMessagesInput({ conversationId: conversation.id, limit }));
      }
    }).pipe(Effect.provide(memoryLayer)),
);

it.effect("finds the interrupted earlier conversation when the user asks to continue", () =>
  Effect.gen(function* () {
    const requests: SilanModelRequest[] = [];
    const driver = makeSilanLayer((request) => {
      requests.push(request);
      if (request.messages.some((message) => message.role === "tool")) {
        return reply("Continuing the registrations.csv cleanup from the interrupted run.");
      }
      return toolReply("findConversations", {});
    });
    yield* Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const first = yield* service.createConversation(owner, {
        commandId: CommandId.make("cleanup"),
        title: "Data cleanup",
        initialMessage: {
          content: "Clean up registrations.csv: dedupe rows and normalize dates.",
          runRequest: {
            materials: [{ name: "registrations.csv", text: "id,name\n1,Amy\n1,Amy\n" }],
          },
        },
      });
      assert.ok(first.runId);
      yield* service.stopRun(owner, {
        commandId: CommandId.make("stop cleanup"),
        conversationId: first.conversation.id,
        runId: first.runId,
      });
      const second = yield* service.createConversation(owner, {
        commandId: CommandId.make("continue"),
        initialMessage: {
          content: "Continue last time's data cleanup.",
          runRequest: { materials: [] },
        },
      });
      assert.ok(second.runId);
      yield* runtime.drain("foreground");
      const lookup = requests
        .at(-1)
        ?.messages.find(
          (message) => message.role === "tool" && message.toolCallId === "findConversations",
        );
      const result = JSON.parse(lookup?.content ?? "{}") as {
        conversations?: {
          id: string;
          turns?: { user: string; reply?: { status: string } }[];
          materials?: { name: string }[];
        }[];
      };
      const [found] = result.conversations ?? [];
      assert.equal(found?.id, first.conversation.id);
      assert.equal(found?.turns?.at(-1)?.reply?.status, "interrupted");
      assert.include(found?.turns?.at(-1)?.user, "registrations.csv");
      assert.isTrue(found?.materials?.some(({ name }) => name === "registrations.csv"));
      const { runs } = yield* service.getConversation(owner, {
        conversationId: second.conversation.id,
        includeRuns: true,
      });
      assert.include(runs?.[0], { status: "completed" });
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect("scopes earlier-conversation lookups to the owner, filters candidates, and pages", () =>
  Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    yield* registerOwner();
    const store = yield* SilanStore.SilanStore;
    const resolved = yield* store.resolveOwnerPrincipal(owner);
    const first = yield* service.createConversation(owner, {
      commandId: CommandId.make("first"),
      title: "Cleanup",
      initialMessage: {
        content: "Clean registrations.csv.",
        runRequest: { materials: [{ name: "registrations.csv", text: "a,b\n1,2\n" }] },
      },
    });
    const second = yield* service.createConversation(owner, {
      commandId: CommandId.make("second"),
      initialMessage: {
        content: "Draft the release note.",
        runRequest: { materials: [] },
      },
    });
    const third = yield* service.createConversation(owner, {
      commandId: CommandId.make("third"),
      initialMessage: {
        content: "Sketch the roadmap.",
        runRequest: { materials: [] },
      },
    });
    assert.ok(first.message);
    const unified = yield* UnifiedMemoryStore;
    const memOwner = { environmentId, ownerScope: first.conversation.ownerScope };
    yield* unified.record(memOwner, {
      scope: { kind: "conversation", conversationId: first.conversation.id },
      conversationId: first.conversation.id,
      kind: "preference",
      origin: "silanInferred",
      author: { kind: "silan" },
      status: "candidate",
      body: "Candidate rule text",
    });
    const blockedEntry = yield* unified.record(memOwner, {
      scope: { kind: "conversation", conversationId: first.conversation.id },
      conversationId: first.conversation.id,
      kind: "preference",
      origin: "silanInferred",
      author: { kind: "silan" },
      status: "candidate",
      body: "Blocked rule text",
    });
    yield* service.mutateMemoryEntry(owner, {
      commandId: CommandId.make("block rule"),
      change: {
        action: "block",
        memoryId: blockedEntry.id,
        expectedRevision: blockedEntry.revision,
      },
    });
    const all = yield* store.findConversations(resolved, {});
    const ids = all.conversations.map(({ id }) => id);
    assert.include(ids, first.conversation.id);
    assert.include(ids, second.conversation.id);
    assert.include(ids, third.conversation.id);
    const otherEnv = yield* store.findConversations(
      { ...resolved, environmentId: EnvironmentId.make("other-env") },
      {},
    );
    assert.deepStrictEqual(otherEnv.conversations, []);
    const otherScope = yield* store.findConversations(
      { ...resolved, ownerScope: SilanScopeId.make("personal:other-scope") },
      {},
    );
    assert.deepStrictEqual(otherScope.conversations, []);
    const serialized = JSON.stringify(all);
    assert.notInclude(serialized, "Candidate rule text");
    assert.notInclude(serialized, "Blocked rule text");
    const matched = yield* store.findConversations(resolved, { query: "registrations" });
    assert.deepStrictEqual(
      matched.conversations.map(({ id }) => id),
      [first.conversation.id],
    );
    const withoutFirst = yield* store.findConversations(resolved, {
      exclude: first.conversation.id,
    });
    assert.notInclude(
      withoutFirst.conversations.map(({ id }) => id),
      first.conversation.id,
    );
    const seen: string[] = [];
    let cursor: SilanStore.SilanConversationSearchCursor | undefined;
    do {
      const page = yield* store.findConversations(resolved, {
        limit: 1,
        ...(cursor === undefined ? {} : { cursor }),
      });
      seen.push(...page.conversations.map(({ id }) => id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    assert.equal(seen.length, 3);
    assert.equal(new Set(seen).size, 3);
  }).pipe(Effect.provide(memoryLayer)),
);

it.effect(
  "inspects an earlier conversation's material only after findConversations returned it this run",
  () =>
    Effect.gen(function* () {
      let staleId = "";
      const requests: SilanModelRequest[] = [];
      const driver = makeSilanLayer((request) => {
        requests.push(request);
        const toolResults = new Map(
          request.messages.flatMap((message) =>
            message.role === "tool" ? [[message.toolCallId, message.content]] : [],
          ),
        );
        if (
          request.messages.some(
            (message) => message.role === "user" && message.content.includes("registrations.csv"),
          )
        ) {
          return reply("Cleaned.");
        }
        const user = request.messages.findLast((message) => message.role === "user")?.content;
        if (user?.includes("again") === true) {
          return toolResults.has("inspectMaterial")
            ? reply("Could not read it this run.")
            : toolReply("inspectMaterial", { materialId: staleId, limit: 64 });
        }
        if (!toolResults.has("findConversations")) return toolReply("findConversations", {});
        if (!toolResults.has("inspectMaterial")) {
          const materialId =
            /"materialId":"([^"]+)"/u.exec(toolResults.get("findConversations") ?? "")?.[1] ?? "";
          assert.notEqual(materialId, "");
          staleId = materialId;
          return toolReply("inspectMaterial", { materialId, limit: 64 });
        }
        return reply("Read the earlier attachment.");
      });
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        const earlier = yield* service.createConversation(owner, {
          commandId: CommandId.make("earlier"),
          title: "Cleanup",
          initialMessage: {
            content: "Clean registrations.csv.",
            runRequest: {
              materials: [
                {
                  name: "registrations.csv",
                  text: "id,name\n1,Amy Wu\n1,Amy Wu\n",
                },
              ],
            },
          },
        });
        yield* runtime.drain("foreground");
        const continuation = yield* service.createConversation(owner, {
          commandId: CommandId.make("continuation"),
          initialMessage: {
            content: "Continue last time's data cleanup.",
            runRequest: { materials: [] },
          },
        });
        yield* runtime.drain("foreground");
        const inspections = requests.flatMap(({ messages }) =>
          messages.filter(
            (message) =>
              message.role === "tool" &&
              message.toolCallId === "inspectMaterial" &&
              message.content.includes('"text"'),
          ),
        );
        assert.lengthOf(inspections, 1);
        const found = JSON.parse(inspections[0]!.content ?? "") as {
          readonly fromConversationId?: string;
          readonly text?: string;
        };
        assert.equal(found.fromConversationId, earlier.conversation.id);
        assert.include(found.text, "Amy Wu");
        const { runs } = yield* service.getConversation(owner, {
          conversationId: continuation.conversation.id,
          includeRuns: true,
        });
        assert.include(runs?.[0], { status: "completed" });
        assert.deepInclude(runs?.[0]?.activity ?? [], {
          kind: "inspection",
          name: "registrations.csv",
          range: { start: 0, end: 26 },
          durationMs: 0,
        });

        // An id findConversations returned on an earlier run is not a grant for this run.
        const retry = yield* service.appendUserMessage(owner, {
          commandId: CommandId.make("retry stale id"),
          conversationId: continuation.conversation.id,
          expectedRevision: continuation.conversation.revision,
          content: "Read that file again.",
          runRequest: { materials: [] },
        });
        assert.ok(retry.runId);
        yield* runtime.drain("foreground");
        const stale = requests.flatMap(({ messages }) =>
          messages.filter(
            (message) =>
              message.role === "tool" &&
              message.toolCallId === "inspectMaterial" &&
              message.content.includes('"error"'),
          ),
        );
        assert.deepEqual(JSON.parse(stale.at(-1)?.content ?? ""), {
          error: "materialNotFound",
        });

        // A run that never looked it up cannot read it either.
        const blind = yield* service.createConversation(owner, {
          commandId: CommandId.make("blind read"),
          initialMessage: {
            content: "Read that file again please.",
            runRequest: { materials: [] },
          },
        });
        assert.ok(blind.runId);
        yield* runtime.drain("foreground");
        const denied = requests.flatMap(({ messages }) =>
          messages.filter(
            (message) =>
              message.role === "tool" &&
              message.toolCallId === "inspectMaterial" &&
              message.content.includes('"error"'),
          ),
        );
        assert.deepEqual(JSON.parse(denied.at(-1)?.content ?? ""), {
          error: "materialNotFound",
        });
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect("gates earlier-conversation materials on scope, lifecycle and this run's lookup", () =>
  Effect.gen(function* () {
    const driver = makeSilanLayer((request) => {
      const browsed = request.messages.some(
        (message) => message.role === "user" && message.content === "Look up earlier work.",
      );
      const looked = request.messages.some(
        (message) => message.role === "tool" && message.toolCallId === "findConversations",
      );
      return browsed && !looked ? toolReply("findConversations", {}) : reply("Done.");
    });
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      yield* registerOwner();
      const store = yield* SilanStore.SilanStore;
      const runStore = yield* SilanRunStore;
      const sql = yield* SqlClient.SqlClient;
      const resolved = yield* store.resolveOwnerPrincipal(owner);
      const attach = (name: string, text: string) => ({
        content: `Summarize ${name}.`,
        runRequest: { materials: [{ name, text }] },
      });
      const first = yield* service.createConversation(owner, {
        commandId: CommandId.make("first attach"),
        initialMessage: attach("first.md", "first attachment body"),
      });
      const second = yield* service.createConversation(owner, {
        commandId: CommandId.make("second attach"),
        initialMessage: attach("second.md", "second attachment body"),
      });
      const browsing = yield* service.createConversation(owner, {
        commandId: CommandId.make("browse"),
        initialMessage: { content: "Look up earlier work.", runRequest: { materials: [] } },
      });
      const idle = yield* service.createConversation(owner, {
        commandId: CommandId.make("idle"),
        initialMessage: { content: "Say hi.", runRequest: { materials: [] } },
      });
      const runtime = yield* SilanRuntime;
      yield* runtime.drain("foreground");
      assert.ok(first.runId);
      assert.ok(second.runId);
      assert.ok(browsing.runId);
      assert.ok(idle.runId);
      const firstId = (yield* runStore.materials(first.runId))[0]?.materialId ?? "";
      const secondId = (yield* runStore.materials(second.runId))[0]?.materialId ?? "";
      assert.notEqual(firstId, "");
      assert.notEqual(secondId, "");

      const found = yield* store.inspectFoundMaterial(resolved, browsing.runId, firstId);
      assert.equal(found?.material.name, "first.md");
      assert.equal(found?.material.text, "first attachment body");
      assert.equal(found?.fromConversationId, first.conversation.id);
      assert.isUndefined(
        yield* store.inspectFoundMaterial(
          { ...resolved, environmentId: EnvironmentId.make("other-env") },
          browsing.runId,
          firstId,
        ),
      );
      assert.isUndefined(
        yield* store.inspectFoundMaterial(
          { ...resolved, ownerScope: SilanScopeId.make("personal:other") },
          browsing.runId,
          firstId,
        ),
      );
      // A run that never called findConversations has no grant for the same id.
      assert.isUndefined(yield* store.inspectFoundMaterial(resolved, idle.runId, firstId));

      // The material is denied once the message that carried it leaves the active
      // set, while another found material stays readable.
      yield* sql`UPDATE silan_conversation_messages SET lifecycle = 'archived'
        WHERE message_id = ${first.message?.id ?? ""}`;
      assert.isUndefined(yield* store.inspectFoundMaterial(resolved, browsing.runId, firstId));
      assert.equal(
        (yield* store.inspectFoundMaterial(resolved, browsing.runId, secondId))?.fromConversationId,
        second.conversation.id,
      );
      // An archived conversation closes its materials too.
      yield* sql`UPDATE silan_conversations SET lifecycle = 'archived'
        WHERE conversation_id = ${second.conversation.id}`;
      assert.isUndefined(yield* store.inspectFoundMaterial(resolved, browsing.runId, secondId));
    }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
  }),
);

it.effect(
  "persists results, receipts, stream sequence and the scope epoch across SQLite reopen",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "silan-reopen-" });
      const db = path.join(directory, "silan.sqlite");
      const fromDisk = () => silanLayer.pipe(Layer.provide(SqlitePersistence.layerFromPath(db)));

      assert.equal(SILAN_BUILD_MIGRATION_HEAD, 142);
      const at99 = silanLayer.pipe(
        Layer.provideMerge(
          Layer.effectDiscard(runMigrations({ silanToMigrationInclusive: 99 })).pipe(
            Layer.provideMerge(NodeSqliteClient.layer({ filename: db })),
          ),
        ),
      );
      const { created, oldAppend } = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const store = yield* SilanStore.SilanStore;
        const service = yield* SilanService.SilanService;
        yield* registerOwner();
        yield* registerOwner(otherOwner);
        assert.equal(yield* store.readScopeContextEpoch(owner), 0);
        const created = yield* service.createConversation(owner, createInput);
        assert.equal(yield* store.bumpScopeContextEpoch(owner), 1);
        assert.equal(yield* store.bumpScopeContextEpoch(otherOwner), 2);
        assert.ok(created.message);
        const { id, ownerScope, createdByPrincipalId, createdAt } = created.conversation;
        const oldAppend: SilanAppendUserMessageResult = {
          conversation: {
            ...created.conversation,
            revision: SilanRevision.make(2),
            messageCount: 2,
          },
          message: {
            ...created.message,
            id: SilanMessageId.make("legacy-append-message"),
            ordinal: 2,
            content: appendInput.content,
            clientMetadata: appendInput.clientMetadata,
          },
          receipt: {
            ...created.receipt,
            commandId: appendInput.commandId,
            operation: "appendUserMessage",
            revision: SilanRevision.make(2),
          },
        };
        // Migration 99's writer hashed [conversationId, expectedRevision, [content, metadataTuple]].
        const oldDigest = "48b091eec1eea1d47f65b1ab48d8e19e7f8e5888e5096d70f532d1cfbc5f5d54";
        yield* sql`UPDATE silan_conversations SET revision = 2, message_count = 2`;
        yield* sql`UPDATE silan_scope_states SET event_sequence = 2`;
        yield* sql`
          INSERT INTO silan_conversation_messages (
            environment_id, owner_scope, conversation_id, message_id, author_principal_id,
            kind, ordinal, sequence, content, client_metadata_json, lifecycle, revision, created_at, updated_at
          ) VALUES (
            ${environmentId}, ${ownerScope}, ${id}, ${oldAppend.message.id}, ${createdByPrincipalId}, 'user',
            2, 2, ${appendInput.content}, ${JSON.stringify(appendInput.clientMetadata)}, 'active',
            1, ${createdAt}, ${createdAt}
          )
        `;
        yield* sql`
          INSERT INTO silan_command_receipts (
            environment_id, principal_id, target_scope, command_id, operation, payload_digest, result_json
          ) VALUES (
            ${environmentId}, ${createdByPrincipalId}, ${ownerScope}, ${appendInput.commandId},
            'appendUserMessage', ${oldDigest}, ${JSON.stringify(oldAppend)}
          )
        `;
        return { created, oldAppend };
      }).pipe(Effect.provide(at99));

      assert.deepStrictEqual(recordedSilanMigrations(db)?.at(-1), {
        id: 99,
        name: "SilanFoundation",
      });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ silanToMigrationInclusive: 100 });
        yield* sql`UPDATE silan_conversations SET run_sequence = 7`;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: db })));
      const remembered = yield* Effect.gen(function* () {
        const store = yield* SilanStore.SilanStore;
        const service = yield* SilanService.SilanService;
        assert.equal(yield* store.readScopeContextEpoch(otherOwner), 2);
        assert.deepStrictEqual(yield* service.createConversation(otherOwner, createInput), created);
        const appended = yield* service.appendUserMessage(owner, appendInput);
        assert.deepStrictEqual(appended, oldAppend);
        assert.deepStrictEqual(yield* service.appendUserMessage(otherOwner, appendInput), appended);
        const detail = yield* service.getConversation(otherOwner, {
          conversationId: createInput.conversationId,
          includeRuns: true,
        });
        assert.equal(detail.sequence, 2);
        assert.equal(detail.runSequence, 7);
        assert.deepStrictEqual(detail.conversation, appended.conversation);
        assert.deepStrictEqual(
          detail.messages.map(({ content }) => content),
          [appendInput.content, createInput.initialMessage.content],
        );
        const resumedAfterRestart = yield* service
          .subscribe(otherOwner, { afterSequence: 0 })
          .pipe(Stream.take(1), Stream.runCollect);
        assert.deepStrictEqual(resumedAfterRestart[0], {
          type: "snapshot",
          environmentId,
          ownerScope: appended.conversation.ownerScope,
          sequence: 2,
          reset: true,
        });
        return yield* service.mutateMemoryEntry(owner, {
          commandId: CommandId.make("remember after upgrade"),
          change: {
            action: "record",
            scope: { kind: "conversation", conversationId: appended.conversation.id },
            kind: "commemorative",
            body: "The first conversation together",
          },
        });
      }).pipe(Effect.provide(fromDisk()));
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const memory = yield* UnifiedMemoryStore;
        const [entry] = (yield* service.listMemoryEntries(owner, {})).entries;
        assert.ok(entry?.conversationId);
        assert.equal(entry.id, remembered.entry!.id);
        const recalled = yield* memory.search(
          {
            environmentId: entry.environmentId,
            ownerScope: entry.ownerScope,
          },
          {
            query: "first conversation",
            actor: { kind: "silan", conversationId: entry.conversationId },
          },
        );
        assert.equal(recalled[0]?.id, remembered.entry!.id);
      }).pipe(Effect.provide(fromDisk()));
      assert.deepStrictEqual(recordedSilanMigrations(db)?.at(-1), {
        id: 142,
        name: "SilanFileSnapshots",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
);

const encodeCoordinatorFixture = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const encodeCoordinatorFixtureWork = Schema.encodeSync(Schema.fromJsonString(SilanWork));

function coordinatorFixtureWork(
  conversation: SilanConversation,
  workId: SilanWorkId,
  resource: SilanWork["resource"] = { kind: "sandboxDirectory", directory: "/test/work" },
) {
  return encodeCoordinatorFixtureWork({
    id: workId,
    environmentId: conversation.environmentId,
    ownerScope: conversation.ownerScope,
    principalId: conversation.createdByPrincipalId,
    conversationId: conversation.id,
    title: "Work in progress",
    goal: "Verify the candidate.",
    categories: ["read"],
    budget: 1,
    inputs: [],
    executor: { kind: "t3Provider" },
    resource,
    expiresAt: "2030-01-01T00:00:00.000Z",
    status: "approved",
    revision: SilanRevision.make(1),
  });
}

it.effect(
  "batches coordinator events behind real input and keeps the internal anchor out of evidence",
  () =>
    Effect.gen(function* () {
      const streaming = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const requests: SilanModelRequest[] = [];
      const driver = makeSilanLayer((request) => {
        requests.push(request);
        if (request.messages.at(-1)?.content === "Read my instruction first.") {
          return Stream.fail(new SilanModelError({ reason: "protocolError" }));
        }
        if (requests.length !== 1) return reply("Handled.");
        return Stream.concat(
          Stream.make<SilanModelStreamEvent[]>(started),
          Stream.fromEffect(
            Deferred.succeed(streaming, undefined).pipe(Effect.andThen(Deferred.await(release))),
          ).pipe(
            Stream.flatMap(() =>
              Stream.make<SilanModelStreamEvent[]>(
                { type: "textDelta", text: "First reply." },
                completed,
              ),
            ),
          ),
        );
      });
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const runs = yield* SilanRunStore;
        const experiences = yield* SilanExperiences;
        const sql = yield* SqlClient.SqlClient;
        const outbox = yield* SilanOutbox;
        yield* registerOwner();
        const { conversation, runId } = yield* service.createConversation(owner, {
          commandId: CommandId.make("coordinator-batching-topic"),
          initialMessage: { content: "Start the work.", runRequest: { materials: [] } },
        });
        assert.ok(runId);
        const { environmentId, ownerScope, id: conversationId } = conversation;
        const scope = { environmentId, ownerScope, conversationId };
        const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
        yield* Deferred.await(streaming);

        const ids = ["a", "b", "c"].map((id) => SilanWorkId.make(id.repeat(32)));
        const baseCommit = "a".repeat(40);
        const headCommit = "b".repeat(40);
        const branch = "silan/work/coordinator-ledger";
        yield* sql`
        INSERT INTO silan_work
          (id, environment_id, owner_scope, principal_id, conversation_id, source_run_id, expires_at_ms, status, work_json)
        VALUES
          (${ids[0]!}, ${environmentId}, ${ownerScope}, ${conversation.createdByPrincipalId}, ${conversationId},
           ${runId}, 999999, 'approved', ${coordinatorFixtureWork(conversation, ids[0]!, {
             kind: "projectWorktree",
             projectId: ProjectId.make("project-one"),
             mountId: SilanSpaceMountId.make("mount-one"),
             directory: "/test/work",
             branch,
             baseCommit,
           })})
      `;
        yield* sql`
        INSERT INTO silan_work_delegations
          (work_id, attempt, thread_id, claim_id, directory, status, delegation_json)
        VALUES (${ids[0]!}, 2, 'attempt-two', 'claim-two', '/test/work', 'needsVerification',
          ${encodeCoordinatorFixture({
            result: {
              gitHandoff: { branch, baseCommit, headCommit },
              verification: {
                gateReceipts: [{ headCommit, allPassed: true }],
                evalReceipts: [{ headCommit: baseCommit, allPassed: true }],
                blindReviewReceipts: [{ headCommit, verdict: "approved" }],
              },
              mergeProposed: { headCommit: baseCommit },
            },
          })})
      `;
        const events = ids.map((workId) => ({
          ...scope,
          workId,
          eventKey: workId,
          kind: "work_completed" as const,
          attempt: 1,
          revision: 2,
          baseCommit,
          headCommit,
        }));
        const rolledBack = yield* outbox
          .transaction(
            runs
              .recordCoordinatorEvent({ ...events[0]!, eventKey: "rolled-back" })
              .pipe(Effect.andThen(Effect.fail("transaction-aborted"))),
          )
          .pipe(Effect.flip);
        assert.equal(rolledBack, "transaction-aborted");
        assert.deepEqual(
          yield* Effect.forEach(events, runs.recordCoordinatorEvent, { concurrency: "unbounded" }),
          [true, true, true],
        );
        assert.isFalse(yield* runs.enqueueCoordinatorEvent(events[0]!));
        yield* runtime.notifyCoordinatorEvents(scope);
        assert.isUndefined(yield* runtime.wakeCoordinatorIfIdle(scope));

        yield* service.mutateQueue(owner, {
          commandId: CommandId.make("coordinator-batching-user-priority"),
          conversationId,
          change: {
            action: "enqueue",
            content: "Read my instruction first.",
            runRequest: { materials: [] },
          },
        });
        yield* Deferred.succeed(release, undefined);
        assert.isTrue(yield* Fiber.join(worker));
        yield* runtime.drain("foreground");
        assert.lengthOf(requests, 3);
        assert.equal(requests[1]?.messages.at(-1)?.content, "Read my instruction first.");
        const ledger = dynamicContextText(requests[1]?.messages);
        assert.include(ledger, "workEngineeringLedger");
        assert.match(ledger, /"gateStatus"\s*:\s*"passed"/);
        assert.match(ledger, /"evalStatus"\s*:\s*"stale"/);
        assert.match(ledger, /"blindReviewStatus"\s*:\s*"approved"/);
        assert.match(ledger, /"mergeStatus"\s*:\s*"stale"/);
        const handoff = dynamicContextText(requests[2]?.messages);
        assert.include(handoff, "coordinatorHandoff");
        for (const workId of ids) assert.include(handoff, workId);
        for (const anchor of [branch, baseCommit, headCommit]) assert.include(handoff, anchor);
        assert.equal(requests[2]?.messages.at(-1)?.role, "system");

        const [systemRun, ...others] = yield* sql<{
          readonly runId: NonNullable<typeof runId>;
          readonly messageId: SilanMessageId;
          readonly status: string;
        }>`
        SELECT run_id AS runId, input_message_id AS messageId, status
        FROM silan_runs WHERE origin = 'coordinator_continuation'
      `;
        assert.lengthOf(others, 0);
        assert.ok(systemRun);
        assert.equal(systemRun.status, "completed");
        assert.equal(
          yield* experiences
            .captureMessage(scope, systemRun.messageId, conversation.createdAt)
            .pipe(
              Effect.flip,
              Effect.map(({ _tag }) => _tag),
            ),
          "SilanExperienceSourceNotFoundError",
        );
        const page = yield* service.getConversation(owner, { conversationId, includeRuns: true });
        assert.deepEqual(
          page.messages.map(({ content }) => content),
          ["Read my instruction first.", "Start the work."],
        );
        assert.include(
          page.runs?.find(({ id }) => id === systemRun.runId),
          {
            origin: "coordinator_continuation",
            contextOrdinal: 3,
            text: "Handled.",
          },
        );
        const consumed = yield* sql<{ readonly runId: string; readonly count: number }>`
        SELECT claimed_by_run_id AS runId, count(*) AS count FROM silan_coordinator_events
        WHERE consumed_at IS NOT NULL GROUP BY claimed_by_run_id
      `;
        assert.deepEqual(consumed, [{ runId: systemRun.runId, count: 3 }]);

        yield* runtime.drain("title");
        assert.lengthOf(requests, 4);
        assert.notInclude(dynamicContextText(requests[3]?.messages), "coordinatorHandoff");
      }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "recovers a credential result from an older run and closes only orphaned attempt requests",
  () =>
    Effect.gen(function* () {
      const requests: SilanModelRequest[] = [];
      const driver = makeSilanLayer((request) => {
        requests.push(request);
        return reply("Handled.");
      });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        const original = yield* service.createConversation(owner, {
          ...createInput,
          initialMessage: { content: "Original user turn", runRequest: { materials: [] } },
        });
        assert.ok(original.runId);
        yield* runtime.drain("foreground");
        const {
          environmentId,
          ownerScope,
          id: conversationId,
          createdByPrincipalId,
        } = original.conversation;
        const next = yield* service.appendUserMessage(owner, {
          ...appendInput,
          commandId: CommandId.make("credential-result-older-run"),
          conversationId,
          content: "Newer user turn",
          expectedRevision: original.conversation.revision,
          runRequest: { materials: [] },
        });
        assert.ok(next.runId);
        yield* runtime.drain("foreground");
        const now = DateTime.formatIso(yield* DateTime.now);
        const workId = SilanWorkId.make("a".repeat(32));
        yield* sql`
        INSERT INTO silan_work
          (id, environment_id, owner_scope, principal_id, conversation_id, source_run_id, expires_at_ms, status, work_json)
        VALUES (${workId}, ${environmentId}, ${ownerScope}, ${createdByPrincipalId}, ${conversationId},
          ${original.runId}, 9999999, 'approved', ${coordinatorFixtureWork(original.conversation, workId)})
      `;
        yield* sql`
        INSERT INTO silan_work_delegations
          (work_id, attempt, thread_id, claim_id, directory, status, delegation_json)
        VALUES (${workId}, 1, 'old-attempt', 'old-claim', '/test/old', 'needsVerification', '{"runId":"old-run"}'),
          (${workId}, 2, 'live-attempt', 'live-claim', '/test/live', 'running', '{"runId":"live-run"}')
      `;
        yield* sql`
        INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES ('live-run', 'live-attempt', 1, 'test', 'waiting', ${now}, '{}')
      `;
        yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items
          (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
        VALUES ('live-item', 'live-attempt', 'live-run', 1, 'secret_request', 'waiting', ${now}, '{"secretStatus":"pending"}'),
          ('old-item-in-live-thread', 'live-attempt', 'older-run', 2, 'secret_request', 'waiting', ${now}, '{"secretStatus":"pending"}')
      `;
        yield* sql`
        INSERT INTO silan_credential_requests (request_id, environment_id, owner_scope, conversation_id, run_id,
          status, label, reason, auto_continue, origin_kind, origin_thread_id, origin_turn_item_id,
          origin_work_id, created_at, resolved_at)
        VALUES
          ('orphan', ${environmentId}, ${ownerScope}, ${conversationId}, ${original.runId},
            'pending', 'Old', 'Old attempt', 0, 'botThread', 'old-attempt', 'old-item', ${workId}, ${now}, NULL),
          ('live', ${environmentId}, ${ownerScope}, ${conversationId}, ${original.runId},
            'pending', 'Live', 'Live attempt', 0, 'botThread', 'live-attempt', 'live-item', ${workId}, ${now}, NULL),
          ('stale-run', ${environmentId}, ${ownerScope}, ${conversationId}, ${original.runId},
            'pending', 'Stale', 'Different run', 0, 'botThread', 'live-attempt', 'old-item-in-live-thread', ${workId}, ${now}, NULL),
          ('answered', ${environmentId}, ${ownerScope}, ${conversationId}, ${original.runId},
            'cancelled', 'Declined', 'Prior turn', 1, 'silan', NULL, NULL, NULL, ${now}, ${now})
      `;
        yield* runtime.recover;
        yield* runtime.recover;
        yield* runtime.drain("foreground");
        assert.deepEqual(
          yield* sql`SELECT request_id, status, auto_continue FROM silan_credential_requests ORDER BY request_id`,
          [
            { request_id: "answered", status: "cancelled", auto_continue: 0 },
            { request_id: "live", status: "pending", auto_continue: 0 },
            { request_id: "orphan", status: "expired", auto_continue: 0 },
            { request_id: "stale-run", status: "expired", auto_continue: 0 },
          ],
        );
        assert.lengthOf(requests, 3);
        assert.include(dynamicContextText(requests[2]?.messages), '"requestId":"answered"');
        assert.include(dynamicContextText(requests[2]?.messages), '"status":"declined"');
        assert.notInclude(dynamicContextText(requests[2]?.messages), '"requestId":"orphan"');
        assert.isFalse(yield* runtime.executeOne("foreground"));
      }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "releases an unconsumed coordinator batch after queued user preemption and startup recovery",
  () =>
    Effect.gen(function* () {
      let systemRequests = 0;
      const driver = makeSilanLayer((request) => {
        if (!dynamicContextText(request.messages).includes("coordinatorHandoff"))
          return reply("User reply.");
        systemRequests += 1;
        return reply("Recovered the handoff.");
      });
      yield* Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const runs = yield* SilanRunStore;
        const sql = yield* SqlClient.SqlClient;
        const { conversation } = yield* service.createConversation(owner, {
          ...createInput,
          initialMessage: { content: "Start.", runRequest: { materials: [] } },
        });
        yield* runtime.drain("foreground");
        const { environmentId, ownerScope, id: conversationId } = conversation;
        const scope = { environmentId, ownerScope, conversationId };
        yield* runs.recordCoordinatorEvent({
          ...scope,
          eventKey: "held-until-recovery",
          workId: SilanWorkId.make("d".repeat(32)),
          kind: "work_failed",
          attempt: 1,
        });
        const staged = yield* runtime.wakeCoordinatorIfIdle(scope);
        assert.ok(staged);
        yield* service.mutateQueue(owner, {
          commandId: CommandId.make("preempt-staged-coordinator"),
          conversationId,
          change: { action: "enqueue", content: "Handle me first.", runRequest: { materials: [] } },
        });
        assert.isTrue(yield* runtime.executeOne("foreground"));
        assert.equal((yield* runs.get(staged))?.status, "interrupted");
        assert.isTrue(yield* runtime.executeOne("foreground"));
        assert.equal(systemRequests, 0);

        const startedRun = yield* runtime.wakeCoordinatorIfIdle(scope);
        assert.ok(startedRun);
        const outbox = yield* SilanOutbox;
        yield* outbox.transaction(
          Effect.gen(function* () {
            const job = yield* outbox.claim("foreground");
            assert.ok(job);
            assert.equal(job.runId, startedRun);
            assert.isTrue(yield* runs.start(job.runId, job.lease));
          }),
        );
        yield* runtime.recover;
        yield* runtime.drain("foreground");
        assert.equal(systemRequests, 1);
        const [consumed] = yield* sql<{ readonly runId: NonNullable<typeof staged> }>`
        SELECT claimed_by_run_id AS runId FROM silan_coordinator_events
        WHERE event_key = 'held-until-recovery' AND consumed_at IS NOT NULL
      `;
        assert.ok(consumed);
        assert.notEqual(consumed.runId, staged);
        assert.notEqual(consumed.runId, startedRun);
        assert.equal((yield* runs.get(consumed.runId))?.text, "Recovered the handoff.");
      }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
    }),
);

it.effect("commits one generating receipt and rolls back an enqueue failure", () =>
  Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const sql = yield* SqlClient.SqlClient;
    const sessions = yield* AuthSessions.AuthSessionRepository;
    yield* registerOwner();
    yield* service.createConversation(owner, createInput);
    yield* sql`
      CREATE TEMP TRIGGER reject_silan_job BEFORE INSERT ON silan_outbox
      BEGIN SELECT RAISE(ABORT, 'test enqueue failure'); END
    `;
    assert.isTrue(
      Exit.isFailure(yield* Effect.exit(service.appendUserMessage(owner, generatingInput))),
    );
    const read = () =>
      service.getConversation(owner, {
        conversationId: createInput.conversationId,
        includeRuns: true,
      });
    const before = yield* read();
    assert.equal(before.conversation.revision, 1);
    assert.equal(before.messages.length, 1);
    assert.deepEqual(before.runs, []);
    assert.equal(before.runSequence, 0);
    assert.isFalse(yield* runtime.executeOne("foreground"));
    yield* sql`DROP TRIGGER reject_silan_job`;

    const [first, retry] = yield* Effect.all(
      [
        service.appendUserMessage(owner, generatingInput),
        service.appendUserMessage(owner, generatingInput),
      ],
      { concurrency: 2 },
    );
    assert.ok(first.runId);
    assert.deepEqual(first, retry);
    const after = yield* read();
    assert.equal(after.messages.length, 2);
    assert.equal(after.runSequence, 1);
    assert.deepEqual(
      after.runs?.map(({ id, status }) => [id, status]),
      [[first.runId, "queued"]],
    );

    const queued = yield* service.appendUserMessage(owner, {
      ...generatingInput,
      commandId: CommandId.make("queue before claim"),
      expectedRevision: after.conversation.revision,
    });
    assert.ok(queued.runId);
    for (const changed of [
      appendInput,
      { ...generatingInput, runRequest: { materials: [{ name: "plan.md", text: "Changed" }] } },
    ]) {
      assert.equal(
        (yield* service.appendUserMessage(owner, changed).pipe(Effect.flip))._tag,
        "SilanCommandConflictError",
      );
    }
    assert.isTrue(yield* runtime.executeOne("foreground"));
    assert.isTrue(yield* runtime.executeOne("foreground"));
    assert.isFalse(yield* runtime.executeOne("foreground"));
    yield* sessions.revoke({ sessionId: owner.sessionId, revokedAt: yield* DateTime.now });
    assert.equal(
      (yield* service.appendUserMessage(owner, generatingInput).pipe(Effect.flip))._tag,
      "SilanAccessDeniedError",
    );
  }).pipe(
    Effect.provide(
      makeSilanLayer(() => reply("Acknowledged.")).pipe(
        Layer.provideMerge(SqlitePersistence.layerMemory),
      ),
    ),
  ),
);

it.effect.each([
  "tool round",
  "final streaming",
  "failure",
  "steer then stop",
  "stop then steer",
] as const)("delivers steering across %s", (timing) =>
  Effect.gen(function* () {
    const receiving = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    const requests: SilanModelRequest[] = [];
    const toolCall = {
      type: "toolCallCompleted",
      toolCallId: "inspect",
      toolName: "listAgenda",
      index: 0,
      arguments: {},
    } satisfies SilanModelStreamEvent;
    const driver = makeSilanLayer((request) => {
      requests.push(request);
      if (requests.length === 1) {
        return Stream.concat(
          Stream.make<SilanModelStreamEvent[]>(started, { type: "textDelta", text: "First " }),
          Stream.fromEffect(
            Deferred.succeed(receiving, undefined).pipe(Effect.andThen(Deferred.await(resume))),
          ).pipe(
            Stream.flatMap(() =>
              timing === "failure"
                ? Stream.fail(new SilanModelError({ reason: "protocolError" }))
                : timing === "final streaming"
                  ? Stream.make(completed)
                  : Stream.make<SilanModelStreamEvent[]>(toolCall, {
                      type: "completed",
                      finishReason: "tool_calls",
                    }),
            ),
          ),
        );
      }
      if (timing === "tool round" && requests.length === 2) {
        return Stream.make<SilanModelStreamEvent[]>(
          started,
          { ...toolCall, toolCallId: "inspect-again" },
          { type: "completed", finishReason: "tool_calls" },
        );
      }
      return reply("Done");
    });
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* registerOwner();
      yield* registerOwner(otherOwner);
      const original = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: { content: "Start here", runRequest: { materials: [] } },
      });
      assert.ok(original.runId);
      const conversationId = original.conversation.id;
      const read = () => service.getConversation(owner, { conversationId, includeRuns: true });
      const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
      yield* Deferred.await(receiving);
      const stopInput = {
        commandId: CommandId.make("steering-stop"),
        conversationId,
        runId: original.runId,
      };
      const stop = service.stopRun(owner, stopInput);
      if (timing === "stop then steer") yield* stop;

      const input = {
        conversationId,
        expectedRevision: original.conversation.revision,
        commandId: CommandId.make("steering-first"),
        content: "Change the direction",
        runRequest: { materials: [{ name: "constraint.md", text: "Stay within the budget." }] },
      };
      const sent = yield* service.appendUserMessage(otherOwner, input);
      assert.deepEqual(yield* service.appendUserMessage(otherOwner, input), sent);
      assert.ok(sent.runId);
      const before = yield* read();
      assert.equal(sent.message.steering, timing === "stop then steer" ? undefined : true);
      assert.deepEqual(
        before.messages.toReversed().map(({ content }) => content),
        ["Start here", input.content],
      );
      expect(before.runs?.find(({ id }) => id === sent.runId)).toMatchObject(
        timing === "stop then steer"
          ? { status: "queued" }
          : { status: "queued", steering: "pending" },
      );
      const scope = { ...original.conversation, conversationId };
      const runs = yield* SilanRunStore;
      const events = yield* runs.replay(scope, 0);
      assert.deepEqual(
        events.map(({ sequence }) => sequence),
        [1, 2, 3, 4, ...(timing === "stop then steer" ? [5] : [])],
      );
      assert.include(events[2], { type: "textDelta", text: "First " });

      const second =
        timing === "tool round"
          ? yield* service.appendUserMessage(owner, {
              ...input,
              commandId: CommandId.make("steering-second"),
              expectedRevision: sent.conversation.revision,
              content: "Keep this constraint",
              runRequest: { materials: [] },
            })
          : undefined;
      if (timing === "steer then stop") yield* stop;
      if (timing.endsWith("stop") || timing.startsWith("stop")) {
        assert.equal((yield* stop).run.status, "interrupted");
        assert.isFalse(yield* runtime.executeOne("foreground"));
      }
      yield* Deferred.succeed(resume, undefined);
      assert.isTrue(yield* Fiber.join(worker));
      yield* runtime.drain("foreground");

      const after = yield* read();
      const steering = after.runs?.find(({ id }) => id === sent.runId);
      assert.equal(steering?.status, "completed");
      if (timing === "tool round") {
        assert.ok(second);
        expect(steering).toMatchObject({ steering: "consumed", text: "" });
        expect(after.runs?.find(({ id }) => id === second.runId)).toMatchObject({
          steering: "consumed",
          text: "",
        });
        assert.lengthOf(requests, 3);
        assert.deepEqual(
          requests[1]?.messages
            .slice(-3)
            .map(({ role, content }) => (role === "tool" ? role : content)),
          ["tool", input.content, second.message.content],
        );
        assert.deepEqual(
          requests[2]?.messages.filter(({ role }) => role === "user").map(({ content }) => content),
          ["Start here", input.content, second.message.content],
        );
        assert.include(dynamicContextText(requests[1]?.messages), "constraint.md");
        assert.include(
          dynamicContextText(requests[1]?.messages),
          `"current":"${second.message.id}"`,
        );
        const next = yield* service.appendUserMessage(owner, {
          ...input,
          commandId: CommandId.make("after steering"),
          expectedRevision: after.conversation.revision,
          content: "New turn",
        });
        assert.isTrue(yield* runtime.executeOne("foreground"));
        assert.ok(next.runId);
        assert.deepEqual(requests[3]?.messages.filter(({ role }) => role !== "system").slice(-5), [
          { role: "user", content: "Start here" },
          { role: "user", content: input.content },
          { role: "user", content: second.message.content },
          { role: "assistant", content: "First Done" },
          { role: "user", content: "New turn" },
        ]);
      } else {
        expect(steering).toMatchObject({ text: "Done" });
        assert.isUndefined(steering?.steering);
        assert.lengthOf(requests, 2);
        assert.deepEqual(requests[1]?.messages.at(-1), { role: "user", content: input.content });
        assert.equal(
          after.runs?.find(({ id }) => id === original.runId)?.status,
          timing === "final streaming"
            ? "completed"
            : timing === "failure"
              ? "failed"
              : "interrupted",
        );
      }
      assert.deepEqual(yield* service.appendUserMessage(otherOwner, input), sent);
      assert.isFalse(yield* runtime.executeOne("foreground"));
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect("runs another conversation while the oldest conversation is still streaming", () =>
  Effect.gen(function* () {
    const streaming = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    const starts: string[] = [];
    const driver = makeSilanLayer((request) => {
      const input = request.messages.at(-1)?.content ?? "";
      starts.push(input);
      return input === "Hold the first conversation"
        ? Stream.concat(
            Stream.fromIterable<SilanModelStreamEvent>([started, { type: "textDelta", text: "A" }]),
            Stream.fromEffect(
              Deferred.succeed(streaming, undefined).pipe(
                Effect.andThen(Deferred.await(finish)),
                Effect.as(completed),
              ),
            ),
          )
        : reply(input);
    });
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const runs = yield* SilanRunStore;
      yield* registerOwner();
      yield* service.createConversation(owner, createInput);
      const first = yield* service.appendUserMessage(owner, {
        ...generatingInput,
        content: "Hold the first conversation",
      });
      assert.ok(first.runId);
      const second = yield* service.createConversation(owner, {
        commandId: CommandId.make("other conversation"),
        initialMessage: { content: "Answer independently", runRequest: { materials: [] } },
      });
      assert.ok(second.runId);

      const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
      yield* Deferred.await(streaming);
      assert.isTrue(yield* runtime.executeOne("foreground"));
      assert.deepEqual(starts, ["Hold the first conversation", "Answer independently"]);
      assert.equal((yield* runs.get(first.runId))?.status, "running");
      assert.equal((yield* runs.get(second.runId))?.status, "completed");
      yield* service.stopRun(owner, {
        commandId: CommandId.make("stop first conversation"),
        conversationId: first.conversation.id,
        runId: first.runId,
      });
      const queued = yield* service.appendUserMessage(owner, {
        ...generatingInput,
        commandId: CommandId.make("another run in first conversation"),
        expectedRevision: first.conversation.revision,
        content: "Wait for the old stream to exit",
      });
      assert.ok(queued.runId);
      assert.isFalse(yield* runtime.executeOne("foreground"));
      assert.equal((yield* runs.get(queued.runId))?.status, "queued");

      yield* Deferred.succeed(finish, undefined);
      assert.isTrue(yield* Fiber.join(worker));
      yield* runtime.drain("foreground");
      assert.deepEqual(starts, [
        "Hold the first conversation",
        "Answer independently",
        "Wait for the old stream to exit",
      ]);
      assert.equal((yield* runs.get(queued.runId))?.status, "completed");
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect("keeps the running model for tool rounds and resolves queued work when claimed", () =>
  Effect.gen(function* () {
    const streaming = yield* Deferred.make<void>();
    const firstBody = Promise.withResolvers<ReadableStreamDefaultController<string>>();
    const requests: Array<{ url: string; model: string; key: string | null }> = [];
    const cipher = {
      type: "reasoning",
      id: "rs-attempt",
      summary: [],
      encrypted_content: "fixture-cipher",
    };
    const responsesInputs: unknown[] = [];
    const instanceId = ProviderInstanceId.make("silan-binding-fixture");
    const oldEndpoint = { baseUrl: "https://old.fixture/v1", model: "old", apiKey: "old-key" };
    const newEndpoint = { baseUrl: "https://new.fixture/v1", model: "new", apiKey: "new-key" };
    const config = ({ baseUrl, apiKey }: typeof oldEndpoint) =>
      ({ kind: "openaiCompatible", enabled: true, baseUrl, apiKey }) as const;
    const settingsLayer = ServerSettings.layerTest({
      textGenerationModelSelection: { instanceId, model: oldEndpoint.model },
      textGenerators: { [instanceId]: config(oldEndpoint) },
    });
    const frame = (delta: object, finish_reason: string | null = null) =>
      "data: " + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + "\n\n";
    const upstream: typeof fetch = async (url, init) => {
      const payload = JSON.parse(String(init?.body));
      const { model } = payload;
      requests.push({
        url: String(url),
        model,
        key: new Headers(init?.headers).get("authorization"),
      });
      if (String(url).endsWith("/responses")) {
        assert.equal(payload.max_output_tokens, 4096);
        responsesInputs.push(payload.input);
        const event = (type: string, properties: object) =>
          "data: " + JSON.stringify({ type, ...properties }) + "\n\n";
        const output =
          responsesInputs.length === 1
            ? [
                cipher,
                {
                  type: "function_call",
                  id: "fn-attempt",
                  call_id: "call-attempt",
                  name: "inspectMaterial",
                  arguments: "{}",
                },
              ]
            : [];
        return new Response(
          (output.length > 0 ? "" : event("response.output_text.delta", { delta: model })) +
            event("response.completed", { response: { output } }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      const body = new ReadableStream<string>({
        start(controller) {
          if (requests.length === 1) {
            controller.enqueue(frame({ content: "Before the tool. " }));
            firstBody.resolve(controller);
            return;
          }
          controller.enqueue(frame({ content: model }, "stop"));
          controller.close();
        },
      });
      return new Response(body.pipeThrough(new TextEncoderStream()), {
        headers: { "content-type": "text/event-stream" },
      });
    };
    const live = Silan.layerServices.pipe(
      Layer.provide(SilanModel.layer),
      Layer.provideMerge(settingsLayer),
      Layer.provide([
        identity,
        NodeCrypto.layer,
        NodeServices.layer,
        SqlitePersistence.layerMemory,
      ]),
    );
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const runs = yield* SilanRunStore;
      const settings = yield* ServerSettings.ServerSettingsService;
      yield* registerOwner();
      yield* service.createConversation(owner, createInput);
      const first = yield* service.appendUserMessage(owner, generatingInput);
      const second = yield* service.createConversation(owner, {
        commandId: CommandId.make("queue before settings change"),
        initialMessage: { content: "Queued", runRequest: { materials: [] } },
      });
      assert.ok(first.runId);
      assert.ok(second.runId);
      const firstRun = first.runId;
      const observer = yield* service
        .subscribeRuns(owner, {
          conversationId: first.conversation.id,
          afterSequence: 0,
        })
        .pipe(
          Stream.filter((event) => event.type === "textDelta"),
          Stream.take(1),
          Stream.runForEach(() => Deferred.succeed(streaming, undefined)),
          Effect.forkScoped,
        );
      const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
      yield* Deferred.await(streaming);
      yield* Fiber.join(observer);
      assert.equal((yield* runs.get(second.runId))?.status, "queued");

      yield* settings.updateSettings({
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "provider-only",
        },
        silanModel: {
          ...newEndpoint,
          protocol: "responses",
          contextWindowTokens: 32_768,
          maxOutputTokens: 4_096,
        },
      });
      const body = yield* Effect.promise(() => firstBody.promise);
      body.enqueue(
        frame(
          {
            tool_calls: [
              {
                index: 0,
                id: "call-inspect",
                function: { name: "inspectMaterial", arguments: "{}" },
              },
            ],
          },
          "tool_calls",
        ),
      );
      body.close();
      assert.isTrue(yield* Fiber.join(worker));
      assert.isTrue(yield* runtime.executeOne("foreground"));
      assert.include(yield* runs.get(firstRun), { status: "completed", failure: null });
      assert.include(yield* runs.get(second.runId), { status: "completed", failure: null });
      const followup = yield* service.appendUserMessage(owner, {
        commandId: CommandId.make("next responses turn"),
        conversationId: second.conversation.id,
        expectedRevision: second.conversation.revision,
        content: "Next turn",
        runRequest: { materials: [] },
      });
      assert.ok(followup.runId);
      assert.isTrue(yield* runtime.executeOne("foreground"));
      assert.include(yield* runs.get(followup.runId), { status: "completed", failure: null });
      assert.deepEqual(
        requests,
        [oldEndpoint, oldEndpoint, newEndpoint, newEndpoint, newEndpoint].map(
          ({ baseUrl, model, apiKey }, index) => ({
            url: baseUrl + (index < 2 ? "/chat/completions" : "/responses"),
            model,
            key: "Bearer " + apiKey,
          }),
        ),
      );
      assert.notInclude(JSON.stringify(responsesInputs[0]), cipher.encrypted_content);
      assert.include(JSON.stringify(responsesInputs[1]), cipher.encrypted_content);
      assert.notInclude(JSON.stringify(responsesInputs[2]), cipher.encrypted_content);
    }).pipe(Effect.provide(live), Effect.provideService(FetchHttpClient.Fetch, upstream));
  }),
);

it.effect("dispatches four foreground conversations and claims the next on completion", () =>
  Effect.gen(function* () {
    const release = yield* Effect.forEach(["A", "B", "C", "D"], () => Deferred.make<void>());
    const startedInputs: string[] = [];
    const driver = makeSilanLayer((request) => {
      const input = request.messages.at(-1)?.content ?? "";
      startedInputs.push(input);
      const hold = release["ABCD".indexOf(input)];
      return hold
        ? Stream.fromEffect(Deferred.await(hold)).pipe(Stream.flatMap(() => reply(input)))
        : reply(input);
    });
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const runs = yield* SilanRunStore;
      yield* registerOwner();
      const jobs = yield* Effect.forEach(["A", "B", "C", "D", "E"], (input) =>
        service.createConversation(owner, {
          commandId: CommandId.make(`queue conversation ${input}`),
          initialMessage: { content: input, runRequest: { materials: [] } },
        }),
      );
      yield* runtime.work("foreground").pipe(Effect.forkScoped);
      yield* TestClock.adjust("1 millis");
      assert.sameMembers(startedInputs, ["A", "B", "C", "D"]);
      const [first, , , , last] = jobs;
      assert.ok(first?.runId);
      assert.ok(last?.runId);
      assert.equal((yield* runs.get(last.runId))?.status, "queued");

      yield* Deferred.succeed(release[1]!, undefined);
      const settled = yield* service
        .subscribeRuns(owner, {
          conversationId: last.conversation.id,
          afterSequence: 0,
        })
        .pipe(
          Stream.filter((event) => event.type === "runUpdated" && event.run.status === "completed"),
          Stream.runHead,
        );
      assert.equal(settled._tag, "Some");
      assert.equal((yield* runs.get(first.runId))?.status, "running");
      assert.equal((yield* runs.get(last.runId))?.text, "E");
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect("batches live text writes and resumes across a flush without repeating deltas", () =>
  Effect.gen(function* () {
    const reachedTail = yield* Deferred.make<void>();
    const sendTail = yield* Deferred.make<void>();
    const tailPublished = yield* Deferred.make<void>();
    const sendLarge = yield* Deferred.make<void>();
    const largePublished = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    const tail = " live";
    const large = "🌿".repeat(1_024);
    const deltas = Array.from({ length: 100 }, (_, index) => String(index % 10));
    const driver = makeSilanLayer(() =>
      Stream.concat(
        Stream.fromIterable<SilanModelStreamEvent>([
          started,
          ...deltas.map((text) => ({ type: "textDelta" as const, text })),
        ]),
        Stream.fromEffect(
          Deferred.succeed(reachedTail, undefined).pipe(
            Effect.andThen(Deferred.await(sendTail)),
            Effect.as({ type: "textDelta", text: tail } as const),
          ),
        ),
      ).pipe(
        Stream.concat(
          Stream.fromEffect(
            Deferred.succeed(tailPublished, undefined).pipe(
              Effect.andThen(Deferred.await(sendLarge)),
              Effect.as({ type: "textDelta", text: large } as const),
            ),
          ),
        ),
        Stream.concat(
          Stream.fromEffect(
            Deferred.succeed(largePublished, undefined).pipe(
              Effect.andThen(Deferred.await(finish)),
              Effect.as(completed),
            ),
          ),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const sql = yield* SqlClient.SqlClient;
      yield* registerOwner();
      yield* registerOwner(otherOwner);
      yield* service.createConversation(owner, createInput);
      yield* service.appendUserMessage(owner, generatingInput);
      const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
      yield* Deferred.await(reachedTail);

      const conversationId = createInput.conversationId;
      const textWrites = sql<{ count: number }>`
        SELECT count(*) AS count FROM silan_run_events WHERE json_extract(event_json, '$.type') = 'textDelta'
      `;
      assert.equal((yield* textWrites)[0]?.count, 0);
      const textFrom = (afterSequence: number, end: number) =>
        service.subscribeRuns(otherOwner, { conversationId, afterSequence }).pipe(
          Stream.filter((event) => event.type === "textDelta"),
          Stream.takeUntil(({ sequence }) => sequence >= end),
          Stream.runCollect,
        );
      const live = yield* textFrom(2, 102);
      assert.equal(live.map(({ text }) => text).join(""), deltas.join(""));
      assert.deepEqual(
        live.map(({ sequence }) => sequence),
        deltas.map((_, index) => index + 3),
      );
      yield* TestClock.adjust("75 millis");
      assert.equal((yield* textWrites)[0]?.count, 1);
      yield* Deferred.succeed(sendTail, undefined);
      yield* Deferred.await(tailPublished);
      assert.equal((yield* textWrites)[0]?.count, 1);
      const resumed = yield* textFrom(52, 103);
      assert.equal(resumed.map(({ text }) => text).join(""), deltas.slice(50).join("") + tail);
      const page = yield* service.getConversation(otherOwner, {
        conversationId,
        includeRuns: true,
      });
      assert.equal(page.runs?.[0]?.text, deltas.join("") + tail);
      assert.equal(page.runSequence, 103);

      yield* Deferred.succeed(sendLarge, undefined);
      yield* Deferred.await(largePublished);
      assert.equal((yield* textWrites)[0]?.count, 2);
      yield* Deferred.succeed(finish, undefined);
      assert.isTrue(yield* Fiber.join(worker));
      assert.equal((yield* textWrites)[0]?.count, 2);
    }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
  }),
);

it.effect("pushes run activity incrementally instead of the full summary", () =>
  Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const runs = yield* SilanRunStore;
    yield* registerOwner();
    yield* service.createConversation(owner, createInput);
    const appended = yield* service.appendUserMessage(owner, {
      ...appendInput,
      runRequest: { materials: [] },
    });
    const runId = appended.runId;
    assert.ok(runId);
    const tools = ["findNotes", "readNote", "updatePlan"];
    assert.isTrue(yield* runs.start(runId, "lease"));
    for (const tool of tools) {
      assert.isTrue(yield* runs.recordActivity(runId, "lease", { kind: "tool", tool }));
    }
    assert.isTrue(yield* runs.settle(runId, "lease", "completed", null));

    const events = yield* service
      .subscribeRuns(owner, { conversationId: createInput.conversationId, afterSequence: 0 })
      .pipe(
        Stream.takeUntil(
          (event) => event.type === "runUpdated" && event.run.status === "completed",
        ),
        Stream.runCollect,
      );
    const appends = events.flatMap((event) => (event.type === "activityAppended" ? [event] : []));
    assert.deepEqual(
      appends.map((event) => event.index),
      tools.map((_, index) => index),
    );
    assert.deepEqual(
      appends.map((event) => event.activity),
      tools.map((tool) => ({ kind: "tool" as const, tool })),
    );
    assert.isTrue(appends.every((event) => event.runId === runId));

    // Nothing but the terminal runUpdated may carry activity entries, and the
    // in-flight pushes moved exactly N entries — not one full summary per append.
    const updates = events.flatMap((event) => (event.type === "runUpdated" ? [event.run] : []));
    assert.deepEqual(
      updates.map(({ status }) => status),
      ["queued", "running", "completed"],
    );
    const transferred = events
      .filter((event) => !(event.type === "runUpdated" && event.run.status === "completed"))
      .reduce(
        (count, event) =>
          count +
          (event.type === "activityAppended"
            ? 1
            : event.type === "runUpdated"
              ? (event.run.activity?.length ?? 0)
              : 0),
        0,
      );
    assert.equal(transferred, tools.length);
    const terminal = updates.at(-1);
    assert.deepEqual(
      terminal?.activity,
      tools.map((tool) => ({ kind: "tool" as const, tool })),
    );
  }).pipe(Effect.provide(memoryLayer)),
);

it.effect("publishes committed Notes revisions to authorized owner devices", () =>
  Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    yield* registerOwner();
    yield* registerOwner(otherOwner);
    const sessions = yield* AuthSessions.AuthSessionRepository;
    const revoked = { ...otherOwner, sessionId: AuthSessionId.make("revoked-notes-reader") };
    yield* registerOwner(revoked);
    const ready = yield* Deferred.make<void>();
    const revokedReady = yield* Deferred.make<void>();
    const events = (caller: AuthenticatedSession, opened: Deferred.Deferred<void>, count: number) =>
      service.subscribe(caller, { includeNotes: true }).pipe(
        Stream.tap((event) =>
          event.type === "snapshot" ? Deferred.succeed(opened, undefined) : Effect.void,
        ),
        Stream.take(count),
        Stream.runCollect,
      );
    const watcher = yield* events(otherOwner, ready, 3).pipe(Effect.forkScoped);
    const blocked = yield* events(revoked, revokedReady, 2).pipe(Effect.flip, Effect.forkScoped);
    yield* Deferred.await(ready);
    yield* Deferred.await(revokedReady);
    yield* sessions.revoke({ sessionId: revoked.sessionId, revokedAt: yield* DateTime.now });

    const input: SilanMutateNotesInput = {
      commandId: CommandId.make("create watched note"),
      mutations: [
        {
          action: "create" as const,
          objectId: SilanWorkObjectId.make("watched"),
          title: "Private content",
        },
      ],
    };
    const result = yield* service.mutateNotes(owner, input);
    yield* service.mutateNotes(owner, input);
    yield* service.createConversation(owner, createInput);
    const [, change, following] = yield* Fiber.join(watcher);
    assert.deepEqual(change, {
      type: "notesChanged",
      environmentId,
      ownerScope: result.receipt.targetScope,
      sequence: 1,
      changes: result.changes,
    });
    assert.include(following, { type: "conversationCreated", sequence: 2 });
    assert.equal((yield* Fiber.join(blocked))._tag, "SilanAccessDeniedError");
  }).pipe(Effect.provide(memoryLayer)),
);

it.effect(
  "persists a partial delta through a panel retraction and refreshes the next inspection round",
  () =>
    Effect.gen(function* () {
      const continueStream = yield* Deferred.make<void>();
      let rounds = 0;
      let foreignMaterialId = "";
      const call = (
        toolCallId: string,
        toolName: string,
        args: Record<string, string | number>,
        index: number,
      ) => ({
        type: "toolCallCompleted" as const,
        index,
        toolCallId,
        toolName,
        arguments: args,
      });
      const driver = makeSilanLayer((request) =>
        Stream.suspend(() => {
          rounds += 1;
          const dynamic = dynamicContextText(request.messages);
          const materialId = /"materialId":"([^"]+)"/u.exec(dynamic)?.[1] ?? "";
          assert.notEqual(materialId, "");
          const inspect = [
            call("inspect", "inspectMaterial", { materialId, offset: 0, limit: 8 }, 0),
            call("unknown", "unknown", {}, 1),
            call("invalid", "inspectMaterial", { materialId, offset: -1 }, 2),
            call("other", "inspectMaterial", { materialId: foreignMaterialId }, 3),
            { type: "completed", finishReason: "tool_calls" } as const,
          ];
          if (rounds === 1) {
            assert.include(dynamic, "Prefer the aisle");
            return Stream.concat(
              Stream.fromIterable<SilanModelStreamEvent>([
                started,
                { type: "textDelta", text: "I’ll check. " },
              ]),
              Stream.fromEffect(Deferred.await(continueStream)).pipe(
                Stream.flatMap(() =>
                  Stream.fromIterable<SilanModelStreamEvent>([
                    call("stale-inspection", "inspectMaterial", { materialId, limit: 8 }, 0),
                    { type: "completed", finishReason: "tool_calls" },
                  ]),
                ),
              ),
            );
          }
          const results = request.messages.flatMap((message) =>
            message.role === "tool" ? [[message.toolCallId, message.content]] : [],
          );
          if (rounds === 2) {
            assert.notInclude(dynamic, "Prefer the aisle");
            assert.isEmpty(results);
            assert.deepEqual(request.messages.at(-1), {
              role: "assistant",
              content: "I’ll check. ",
            });
            return Stream.fromIterable<SilanModelStreamEvent>([started, ...inspect]);
          }
          assert.include(results[0]?.[1], '"text":"Mira "');
          assert.deepEqual(results.slice(1, 4), [
            ["unknown", '{"error":"unknownTool"}'],
            ["invalid", '{"error":"invalidArguments"}'],
            ["other", '{"error":"materialNotFound"}'],
          ]);
          if (rounds === 3) {
            return Stream.fromIterable<SilanModelStreamEvent>([
              started,
              call("next", "inspectMaterial", { materialId, offset: 5, limit: 32 }, 0),
              { type: "completed", finishReason: "tool_calls" },
            ]);
          }
          assert.include(results[4]?.[1], "🎉 chairs the meeting.");
          return reply("Mira chairs the meeting.");
        }),
      );
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        const source = yield* service.createConversation(owner, createInput);
        assert.ok(source.message);
        const recorded = yield* service.mutateMemoryEntry(owner, {
          commandId: CommandId.make("record while streaming"),
          change: {
            action: "record",
            scope: { kind: "global" },
            kind: "preference",
            body: "Prefer the aisle",
          },
        });
        assert.ok(recorded.entry);
        yield* service.appendUserMessage(owner, {
          ...generatingInput,
          content: "Can you check the aisle plan?",
        });
        const runStore = yield* SilanRunStore;
        const different = yield* service.createConversation(owner, {
          commandId: CommandId.make("unrelated"),
          initialMessage: {
            content: "Unrelated",
            runRequest: {
              materials: [{ name: "private.md", text: "Another conversation's file." }],
            },
          },
        });
        assert.ok(different.runId);
        foreignMaterialId = (yield* runStore.materials(different.runId))[0]?.materialId ?? "";
        assert.notEqual(foreignMaterialId, "");
        yield* registerOwner(otherOwner);
        const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
        const events = yield* service
          .subscribeRuns(otherOwner, {
            conversationId: createInput.conversationId,
            afterSequence: 0,
          })
          .pipe(Stream.take(4), Stream.runCollect);
        assert.equal(events[0]?.type, "snapshot");
        assert.deepEqual(
          events.slice(1).map(({ type, sequence }) => [type, sequence]),
          [
            ["runUpdated", 1],
            ["runUpdated", 2],
            ["textDelta", 3],
          ],
        );
        const detail = () =>
          service.getConversation(owner, {
            conversationId: createInput.conversationId,
            includeRuns: true,
          });
        assert.equal((yield* detail()).runs?.[0]?.text, "I’ll check. ");
        assert.equal((yield* detail()).runs?.[0]?.status, "running");
        yield* service.mutateMemoryEntry(otherOwner, {
          commandId: CommandId.make("retract while streaming"),
          change: {
            action: "retract",
            memoryId: recorded.entry.id,
            expectedRevision: recorded.entry.revision,
          },
        });
        yield* Deferred.succeed(continueStream, undefined);
        assert.isTrue(yield* Fiber.join(worker));
        const final = yield* detail();
        assert.equal(final.runs?.[0]?.status, "completed");
        assert.equal(final.runs?.[0]?.text, "I’ll check. Mira chairs the meeting.");
        assert.equal(final.runSequence, 11);
        assert.equal(rounds, 4);
        assert.deepEqual(final.runs?.[0]?.activity?.slice(-5), [
          {
            kind: "inspection",
            name: "plan.md",
            range: { start: 0, end: 5 },
            durationMs: 0,
            textOffset: 12,
          },
          { kind: "tool", tool: "unknown", error: "unknownTool", durationMs: 0, textOffset: 12 },
          {
            kind: "tool",
            tool: "inspectMaterial",
            error: "invalidArguments",
            durationMs: 0,
            textOffset: 12,
          },
          {
            kind: "tool",
            tool: "inspectMaterial",
            error: "materialNotFound",
            durationMs: 0,
            textOffset: 12,
          },
          {
            kind: "inspection",
            name: "plan.md",
            range: { start: 5, end: 29 },
            durationMs: 0,
            textOffset: 12,
          },
        ]);
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect.each(["text", "title", "note"] as const)(
  "fences and commits the stop before aborting a stream with late %s",
  (late) =>
    Effect.gen(function* () {
      const objectId = SilanWorkObjectId.make("stop-note");
      const savedPartial = yield* Deferred.make<AbortSignal>();
      const aborted = yield* Deferred.make<void>();
      const driver = makeSilanLayer((_request, signal) => {
        assert.ok(signal);
        signal.addEventListener("abort", () => Deferred.doneUnsafe(aborted, Effect.void), {
          once: true,
        });
        const lateEvents: ReadonlyArray<SilanModelStreamEvent> =
          late === "text"
            ? [{ type: "textDelta", text: " too late" }, completed]
            : [
                {
                  type: "toolCallCompleted",
                  toolCallId: "late-write",
                  toolName: late === "note" ? "appendToNote" : "setConversationTitle",
                  index: 0,
                  arguments:
                    late === "note"
                      ? { objectId, expectedRevision: 1, markdown: "Too late" }
                      : { title: "Too late", expectedRevision: 2 },
                },
                { type: "completed", finishReason: "tool_calls" },
              ];
        return Stream.concat(
          Stream.make<ReadonlyArray<SilanModelStreamEvent>>(
            started,
            { type: "textDelta", text: "Saved partial" },
            ...(late === "note" ? lateEvents.slice(0, 1) : []),
          ),
          Stream.fromEffect(
            Deferred.succeed(savedPartial, signal).pipe(Effect.andThen(Deferred.await(aborted))),
          ).pipe(
            Stream.flatMap(() =>
              Stream.fromIterable(late === "note" ? lateEvents.slice(1) : lateEvents),
            ),
          ),
        );
      });
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const outbox = yield* SilanOutbox;
        const sql = yield* SqlClient.SqlClient;
        yield* registerOwner();
        yield* registerOwner(otherOwner);
        if (late === "note") {
          yield* service.createNotePage(owner, {
            commandId: CommandId.make("stop-note-seed"),
            objectId,
            title: "Stop test",
          });
        }
        yield* service.createConversation(owner, createInput);
        const accepted = yield* service.appendUserMessage(owner, {
          ...generatingInput,
          ...(late === "note" ? { noteReference: { kind: "note" as const, objectId } } : {}),
        });
        assert.ok(accepted.runId);
        const stop = {
          conversationId: accepted.conversation.id,
          runId: accepted.runId,
          commandId: CommandId.make("stop partial"),
        };
        const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
        const signal = yield* Deferred.await(savedPartial);
        const [committed] = yield* sql<{
          text: string;
        }>`SELECT text FROM silan_runs WHERE run_id = ${stop.runId}`;
        assert.equal(committed?.text, late === "note" ? "Saved partial" : "");
        const observed = yield* service
          .subscribeRuns(otherOwner, {
            conversationId: stop.conversationId,
            afterSequence: 2,
          })
          .pipe(Stream.take(2), Stream.runCollect);
        assert.include(observed[1], { type: "textDelta", text: "Saved partial" });
        yield* outbox.enqueue("summary", stop.runId, stop.runId);
        yield* sql`
          CREATE TEMP TRIGGER reject_silan_stop BEFORE INSERT ON silan_command_receipts
          WHEN NEW.operation = 'stopRun'
          BEGIN SELECT RAISE(ABORT, 'test stop rollback'); END
        `;
        assert.isTrue(Exit.isFailure(yield* Effect.exit(service.stopRun(owner, stop))));
        assert.isFalse(signal.aborted);
        yield* sql`DROP TRIGGER reject_silan_stop`;

        const outcomes = yield* Effect.all(
          [
            service.stopRun(owner, stop),
            service.stopRun(otherOwner, stop),
            service.stopRun(otherOwner, { ...stop, commandId: CommandId.make("new stop command") }),
          ],
          { concurrency: "unbounded" },
        );
        assert.isTrue(signal.aborted);
        assert.isTrue(yield* Fiber.join(worker));
        assert.deepEqual(outcomes[0], outcomes[1]);
        assert.deepEqual(outcomes[0].run, outcomes[2].run);
        assert.include(outcomes[0].run, {
          status: "interrupted",
          failure: null,
          text: "Saved partial",
          sequence: 4,
        });
        assert.isFalse(yield* runtime.executeOne("summary"));
        assert.isFalse(yield* runtime.executeOne("foreground"));
        const detail = yield* service.getConversation(otherOwner, {
          conversationId: stop.conversationId,
          includeRuns: true,
        });
        assert.deepEqual(detail.conversation, accepted.conversation);
        assert.equal(detail.sequence, late === "note" ? 3 : 2);
        if (late === "note") {
          const note = yield* service.getNote(owner, { objectId });
          assert.equal(note.page.revision, 1);
          assert.lengthOf(note.blocks, 1);
          const [receipts] = yield* sql<{ count: number }>`
            SELECT count(*) AS count FROM silan_command_receipts WHERE operation = 'mutateNotes'
          `;
          assert.equal(receipts?.count, 1);
        }
        assert.equal(detail.runSequence, 4);
        assert.deepEqual(detail.runs, [outcomes[0].run]);
      }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "commits one title receipt, streams the revision, and rejects stale or reused commands",
  () =>
    Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      yield* registerOwner();
      yield* registerOwner(otherOwner);
      const { conversation } = yield* service.createConversation(owner, createInput);
      const ready = yield* Deferred.make<void>();
      const subscription = yield* service.subscribe(otherOwner, { afterSequence: 1 }).pipe(
        Stream.tap((event) =>
          event.type === "snapshot" ? Deferred.succeed(ready, undefined) : Effect.void,
        ),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped,
      );
      const title = {
        commandId: CommandId.make("rename"),
        conversationId: conversation.id,
        expectedRevision: conversation.revision,
        title: "A verified title",
      };
      yield* Deferred.await(ready);
      yield* service.setConversationTitle(owner, title);
      const observed = yield* service.getConversation(otherOwner, {
        conversationId: conversation.id,
      });
      assert.equal(observed.conversation.title, title.title);
      assert.equal(observed.conversation.revision, 2);
      assert.equal(observed.sequence, 2);
      const [, event] = yield* Fiber.join(subscription);
      assert.include(event, { type: "conversationUpdated", sequence: 2 });
      assert.deepEqual(
        event?.type === "conversationUpdated" && event.conversation,
        observed.conversation,
      );
      const replay = yield* service.setConversationTitle(otherOwner, title);
      assert.deepEqual(replay.conversation, observed.conversation);
      assert.equal(replay.receipt.operation, "setConversationTitle");
      const conflict = yield* service
        .setConversationTitle(owner, {
          ...title,
          commandId: CommandId.make("stale rename"),
          title: "Stale",
        })
        .pipe(Effect.flip);
      assert.include(conflict, {
        _tag: "SilanRevisionConflictError",
        expectedRevision: SilanRevision.make(1),
        actualRevision: SilanRevision.make(2),
      });
      const reused = yield* service
        .setConversationTitle(owner, {
          ...title,
          title: "Different request",
        })
        .pipe(Effect.flip);
      assert.equal(reused._tag, "SilanCommandConflictError");
      assert.deepEqual(
        yield* service.getConversation(otherOwner, { conversationId: conversation.id }),
        observed,
      );
    }).pipe(Effect.provide(memoryLayer)),
);

it.effect("lets Silan rename a generated title and protects titles set by the owner", () =>
  Effect.gen(function* () {
    const requests: SilanModelRequest[] = [];
    const driver = makeSilanLayer((request) => {
      requests.push(request);
      if (request.messages.some(({ role }) => role === "tool")) return reply("Done.");
      const revision = (dynamicContextJson(request.messages).conversation as { revision: number })
        .revision;
      if (requests.length > 1) {
        return Stream.make<ReadonlyArray<SilanModelStreamEvent>>(
          started,
          {
            type: "toolCallCompleted",
            toolCallId: "another-title",
            toolName: "setConversationTitle",
            index: 0,
            arguments: { title: "Another title by Silan", expectedRevision: revision },
          },
          { type: "completed", finishReason: "tool_calls" },
        );
      }
      return Stream.make<ReadonlyArray<SilanModelStreamEvent>>(
        started,
        {
          type: "toolCallCompleted",
          toolCallId: "rename",
          toolName: "setConversationTitle",
          index: 0,
          arguments: { title: "Renamed by Silan", expectedRevision: 2 },
        },
        {
          type: "toolCallCompleted",
          toolCallId: "stale",
          toolName: "setConversationTitle",
          index: 1,
          arguments: { title: "Stale title", expectedRevision: 2 },
        },
        { type: "completed", finishReason: "tool_calls" },
      );
    });
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* registerOwner();
      yield* service.createConversation(owner, createInput);
      const accepted = yield* service.appendUserMessage(owner, {
        ...appendInput,
        content: "Rename this conversation to Renamed by Silan.",
        runRequest: { materials: [] },
      });
      assert.isTrue(yield* runtime.executeOne("foreground"));
      const observed = yield* service.getConversation(owner, {
        conversationId: accepted.conversation.id,
        includeRuns: true,
      });
      assert.equal(observed.conversation.title, "Renamed by Silan");
      assert.equal(observed.conversation.revision, 3);
      assert.equal(observed.runs?.[0]?.status, "completed");
      assert.deepEqual(observed.runs?.[0]?.activity, [
        { kind: "title", title: "Renamed by Silan" },
        {
          kind: "tool",
          tool: "setConversationTitle",
          error: "SilanRevisionConflictError",
          durationMs: 0,
        },
      ]);
      const [first, second] = requests;
      assert.ok(first && second);
      assert.deepEqual(first.tools, second.tools);
      assert.deepEqual(first.messages[0], second.messages[0]);
      assert.deepEqual(dynamicContextJson(first.messages).conversation, {
        conversationId: accepted.conversation.id,
        title: createInput.title,
        revision: 2,
      });
      assert.deepEqual(dynamicContextJson(second.messages).conversation, {
        conversationId: accepted.conversation.id,
        title: "Renamed by Silan",
        revision: 3,
      });
      assert.deepEqual(
        second.messages.flatMap((message) =>
          message.role === "tool" ? [JSON.parse(message.content)] : [],
        ),
        [
          { title: "Renamed by Silan", revision: 3 },
          { error: "SilanRevisionConflictError", expectedRevision: 2, actualRevision: 3 },
        ],
      );
      const renameAgain = yield* service.appendUserMessage(owner, {
        ...generatingInput,
        commandId: CommandId.make("rename generated title"),
        expectedRevision: observed.conversation.revision,
      });
      assert.isTrue(yield* runtime.executeOne("foreground"));
      const retitled = yield* service.getConversation(owner, {
        conversationId: renameAgain.conversation.id,
      });
      assert.equal(retitled.conversation.title, "Another title by Silan");
      const custom = yield* service.setConversationTitle(owner, {
        commandId: CommandId.make("custom title"),
        conversationId: retitled.conversation.id,
        expectedRevision: retitled.conversation.revision,
        title: "My title",
      });
      const protectedRun = yield* service.appendUserMessage(owner, {
        ...generatingInput,
        commandId: CommandId.make("attempt to replace custom title"),
        expectedRevision: custom.conversation.revision,
      });
      assert.isTrue(yield* runtime.executeOne("foreground"));
      const preserved = yield* service.getConversation(owner, {
        conversationId: protectedRun.conversation.id,
      });
      assert.equal(preserved.conversation.title, "My title");
      assert.equal(preserved.conversation.revision, protectedRun.conversation.revision);
      assert.deepEqual(
        requests
          .at(-1)
          ?.messages.flatMap((message) =>
            message.role === "tool" ? [JSON.parse(message.content)] : [],
          ),
        [{ error: "customTitle" }],
      );
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect(
  "auto-titles an untitled topic after the first reply without overwriting existing or custom titles",
  () =>
    Effect.gen(function* () {
      const titleRequests: SilanModelRequest[] = [];
      let titleInFlight: Deferred.Deferred<void> | undefined;
      let finishTitle: Deferred.Deferred<void> | undefined;
      let nextTitleReply = '{"title":"构建巡检 Bot","needsRefinement":false}';
      const driver = makeSilanLayer((request) => {
        if (!request.tools?.length) {
          titleRequests.push(request);
          const startedGate = titleInFlight;
          const releaseGate = finishTitle;
          const payload = nextTitleReply;
          if (startedGate && releaseGate) {
            return Stream.unwrap(
              Deferred.succeed(startedGate, undefined).pipe(
                Effect.andThen(Deferred.await(releaseGate)),
                Effect.as(reply(payload)),
              ),
            );
          }
          return reply(payload);
        }
        return reply("好的，我来起草构建巡检 Bot。");
      });
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();

        const created = yield* service.createConversation(owner, {
          commandId: CommandId.make("auto-title-create"),
          initialMessage: {
            content: "请帮我起草一张 Silan Bot 提案，负责每天早上巡检构建失败。",
            runRequest: {
              materials: [],
              model: "topic-fast-model",
              reasoningEffort: "high",
            },
          },
        });
        assert.isNull(created.conversation.title);

        const ready = yield* Deferred.make<void>();
        const updates = yield* service.subscribe(owner, {}).pipe(
          Stream.tap((event) =>
            event.type === "snapshot" ? Deferred.succeed(ready, undefined) : Effect.void,
          ),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* Deferred.await(ready);

        assert.isTrue(yield* runtime.executeOne("foreground"));
        assert.isTrue(yield* runtime.executeOne("title"));

        const titled = yield* service.getConversation(owner, {
          conversationId: created.conversation.id,
          includeRuns: true,
        });
        assert.equal(titled.conversation.title, "构建巡检 Bot");
        assert.deepEqual(titled.runs?.[0]?.activity, [{ kind: "title", title: "构建巡检 Bot" }]);
        const [, updatedEvent] = yield* Fiber.join(updates);
        assert.include(updatedEvent, { type: "conversationUpdated" });
        assert.equal(
          updatedEvent?.type === "conversationUpdated" ? updatedEvent.conversation.title : null,
          "构建巡检 Bot",
        );
        assert.lengthOf(titleRequests, 1);
        assert.equal(titleRequests[0]?.selection.model, "topic-fast-model");
        assert.equal(titleRequests[0]?.reasoningEffort, "minimal");
        assert.include(titleRequests[0]?.messages[0]?.content ?? "", "Conversation:\nUSER:");

        // Already-titled conversation does not trigger auto-title.
        const preset = yield* service.createConversation(owner, {
          commandId: CommandId.make("auto-title-preset"),
          title: "已有标题",
          initialMessage: { content: "你好", runRequest: { materials: [] } },
        });
        assert.isTrue(yield* runtime.executeOne("foreground"));
        assert.isFalse(yield* runtime.executeOne("title"));
        const presetObserved = yield* service.getConversation(owner, {
          conversationId: preset.conversation.id,
        });
        assert.equal(presetObserved.conversation.title, "已有标题");
        assert.lengthOf(titleRequests, 1);

        // User manual rename racing with an in-flight auto-title is never overwritten.
        titleInFlight = yield* Deferred.make<void>();
        finishTitle = yield* Deferred.make<void>();
        nextTitleReply = '{"title":"自动标题不应覆盖","needsRefinement":false}';
        const raced = yield* service.createConversation(owner, {
          commandId: CommandId.make("auto-title-race"),
          initialMessage: { content: "帮我整理东京行程", runRequest: { materials: [] } },
        });
        assert.isTrue(yield* runtime.executeOne("foreground"));
        const titleFiber = yield* runtime.executeOne("title").pipe(Effect.forkScoped);
        yield* Deferred.await(titleInFlight);
        yield* service.setConversationTitle(owner, {
          commandId: CommandId.make("user-manual-rename-race"),
          conversationId: raced.conversation.id,
          expectedRevision: raced.conversation.revision,
          title: "用户手动命名",
        });
        yield* Deferred.succeed(finishTitle, undefined);
        assert.isTrue(yield* Fiber.join(titleFiber));
        const racedObserved = yield* service.getConversation(owner, {
          conversationId: raced.conversation.id,
          includeRuns: true,
        });
        assert.equal(racedObserved.conversation.title, "用户手动命名");
        assert.isUndefined(racedObserved.runs?.[0]?.activity);
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect("silently drops failed auto-title attempts without affecting the conversation", () =>
  Effect.gen(function* () {
    const driver = makeSilanLayer((request) =>
      request.tools?.length
        ? reply("First reply.")
        : Stream.fail(new SilanModelError({ reason: "transportError" })),
    );
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* registerOwner();
      const created = yield* service.createConversation(owner, {
        commandId: CommandId.make("auto-title-fail"),
        initialMessage: { content: "帮我查个问题", runRequest: { materials: [] } },
      });
      assert.isTrue(yield* runtime.executeOne("foreground"));
      assert.isTrue(yield* runtime.executeOne("title"));

      const afterFirst = yield* service.getConversation(owner, {
        conversationId: created.conversation.id,
        includeRuns: true,
      });
      assert.isNull(afterFirst.conversation.title);
      assert.equal(afterFirst.runs?.[0]?.status, "completed");
      assert.equal(afterFirst.runs?.[0]?.text, "First reply.");
      assert.isUndefined(afterFirst.runs?.[0]?.activity);

      yield* service.appendUserMessage(owner, {
        commandId: CommandId.make("auto-title-fail-followup"),
        conversationId: created.conversation.id,
        expectedRevision: afterFirst.conversation.revision,
        content: "继续说说细节",
        runRequest: { materials: [] },
      });
      assert.isTrue(yield* runtime.executeOne("foreground"));
      assert.isFalse(yield* runtime.executeOne("title"));
      const afterSecond = yield* service.getConversation(owner, {
        conversationId: created.conversation.id,
        includeRuns: true,
      });
      assert.isNull(afterSecond.conversation.title);
      assert.equal(afterSecond.runs?.[1]?.status, "completed");
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect(
  "drains queued work on restart and continues interrupted work from the saved partial reply",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "silan-runs-reopen-" });
      const db = path.join(directory, "silan.sqlite");
      const requests: SilanModelRequest[] = [];
      const storage = (model: string) =>
        makeSilanLayer(
          (request) => {
            requests.push(request);
            return reply("Done");
          },
          true,
          undefined,
          model,
        ).pipe(Layer.provide(SqlitePersistence.layerFromPath(db)));
      const { job, queued } = yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const outbox = yield* SilanOutbox;
        const runs = yield* SilanRunStore;
        yield* registerOwner();
        yield* service.createConversation(owner, createInput);
        yield* registerOwner(otherOwner);
        const first = yield* service.appendUserMessage(owner, generatingInput);
        const queued = yield* service.createConversation(owner, {
          commandId: CommandId.make("queued retry"),
          initialMessage: { content: "A separate conversation", runRequest: { materials: [] } },
        });
        const job = yield* outbox.transaction(
          Effect.gen(function* () {
            const job = yield* outbox.claim("foreground");
            assert.ok(job);
            assert.equal(job.runId, first.runId);
            assert.isTrue(yield* runs.start(job.runId, job.lease));
            assert.isTrue(yield* runs.append(job.runId, job.lease, "Kept partial text"));
            const run = yield* runs.get(job.runId);
            assert.ok(run);
            assert.equal(yield* runs.reserveTextSequence(run, 8), 3);
            return job;
          }),
        );
        return { job, queued };
      }).pipe(Effect.provide(storage("before-restart")));

      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const runs = yield* SilanRunStore;
        const outbox = yield* SilanOutbox;
        const store = yield* SilanStore.SilanStore;
        yield* runtime.recover;
        yield* runtime.recover;
        assert.isFalse(yield* outbox.owns(job));
        assert.isFalse(yield* runs.append(job.runId, job.lease, "Late"));
        assert.isFalse(yield* runs.settle(job.runId, job.lease, "completed", null));
        const reopened = yield* service.getConversation(otherOwner, {
          conversationId: createInput.conversationId,
          includeRuns: true,
        });
        assert.equal(reopened.runs?.[0]?.text, "Kept partial text");
        assert.equal(reopened.runs?.[0]?.status, "interrupted");
        assert.equal(reopened.runSequence, 12);
        const [resumed] = yield* service
          .subscribeRuns(otherOwner, {
            conversationId: createInput.conversationId,
            afterSequence: 5,
          })
          .pipe(Stream.take(1), Stream.runCollect);
        assert.include(resumed, { type: "snapshot", sequence: 12, reset: true });
        const queuedRunId = queued.runId;
        assert.ok(queuedRunId);
        yield* runtime.drain("foreground");
        assert.include(yield* runs.get(queuedRunId), { status: "completed", text: "Done" });
        assert.lengthOf(requests, 1);
        assert.equal(requests[0]?.selection.model, "after-restart");
        const reset = yield* service
          .subscribeRuns(otherOwner, {
            conversationId: createInput.conversationId,
            afterSequence: 90,
          })
          .pipe(Stream.take(1), Stream.runCollect);
        assert.equal(reset[0]?.type, "snapshot");
        assert.isTrue(reset[0]?.type === "snapshot" && reset[0].reset);
        const request = {
          conversationId: createInput.conversationId,
          commandId: CommandId.make("continue after restart"),
          expectedRevision: reopened.conversation.revision,
          continueFromRunId: job.runId,
        };
        const crossConversation = yield* service
          .appendUserMessage(otherOwner, { ...request, continueFromRunId: queuedRunId })
          .pipe(Effect.flip);
        assert.equal(crossConversation._tag, "SilanRunRequestError");
        yield* outbox.enqueue("summary", request.conversationId, job.runId);
        yield* store.bumpScopeContextEpoch(owner);
        const continuation = yield* service.appendUserMessage(otherOwner, request);
        assert.ok(continuation.runId);
        assert.notEqual(continuation.runId, job.runId);
        assert.equal(continuation.message.id, reopened.runs?.[0]?.inputMessageId);
        assert.isUndefined(yield* runs.get(job.runId));
        assert.equal(continuation.conversation.messageCount, reopened.conversation.messageCount);
        assert.deepEqual(yield* service.appendUserMessage(otherOwner, request), continuation);
        assert.isFalse(yield* runtime.executeOne("summary"));
        const queuedEvents = yield* runs.replay(
          { ...reopened.conversation, conversationId: request.conversationId },
          reopened.runSequence ?? 0,
        );
        assert.deepEqual(
          queuedEvents.map(
            (event) => event.type === "runUpdated" && [event.run.id, event.run.status],
          ),
          [[continuation.runId, "queued"]],
        );
        assert.isTrue(yield* runtime.executeOne("foreground"));
        const run = yield* runs.get(continuation.runId);
        assert.equal(run?.status, "completed");
        assert.equal(run?.text, "Kept partial textDone");
        assert.equal(requests[1]?.selection.model, "after-restart");
        const messages = requests[1]?.messages ?? [];
        assert.deepEqual(messages.slice(-2), [
          { role: "user", content: generatingInput.content },
          { role: "assistant", content: "Kept partial text" },
        ]);
        assert.include(dynamicContextText(messages), "plan.md");
        assert.include(dynamicContextText(messages), '"continuingPartialReply":true');
        assert.isFalse(yield* runtime.executeOne("foreground"));
      }).pipe(Effect.provide(storage("after-restart")));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each(["intent", "executing", "committed", "result", "worker shutdown"] as const)(
  "recovers a Notes write interrupted at %s and continues without a duplicate write",
  (boundary) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "silan-action-restart-" });
      const db = SqlitePersistence.layerFromPath(path.join(directory, "silan.sqlite"));
      const parked = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const late = yield* Deferred.make<string | undefined>();
      const args = { title: "A durable note" };
      const committed =
        boundary === "committed" || boundary === "result" || boundary === "worker shutdown";
      const recoveredResults: unknown[] = [];
      const storage = (before: boolean) =>
        makeSilanLayer(
          (request) => {
            const last = request.messages.at(-1);
            if (last?.role !== "tool") return toolReply("createNote", args);
            if (before && boundary === "result") {
              return Stream.unwrap(
                Deferred.succeed(parked, undefined).pipe(
                  Effect.andThen(Deferred.await(release)),
                  Effect.as(reply("Old result")),
                ),
              );
            }
            if (!before) {
              recoveredResults.push(JSON.parse(last.content));
              if (committed && recoveredResults.length < 3) return toolReply("createNote", args);
            }
            return reply("Done");
          },
          true,
          undefined,
          undefined,
          before
            ? (service) => ({
                ...service,
                createRunNote: (job, run, input) => {
                  const write = service.createRunNote(job, run, input);
                  if (boundary === "executing") {
                    return Deferred.succeed(parked, undefined).pipe(
                      Effect.andThen(Deferred.await(release)),
                      Effect.andThen(write),
                      Effect.tapError((error) => Deferred.succeed(late, error._tag)),
                    );
                  }
                  return committed && boundary !== "result"
                    ? write.pipe(
                        Effect.tap(() =>
                          Deferred.succeed(parked, undefined).pipe(Effect.andThen(Effect.never)),
                        ),
                      )
                    : write;
                },
              })
            : undefined,
        ).pipe(Layer.provideMerge(db));

      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const outbox = yield* SilanOutbox;
        const runs = yield* SilanRunStore;
        yield* registerOwner();
        yield* service.createConversation(owner, createInput);
        const { runId } = yield* service.appendUserMessage(owner, generatingInput);
        assert.ok(runId);
        if (boundary === "intent") {
          const control = yield* SilanRunControl;
          const job = yield* outbox.claim("foreground");
          assert.ok(job);
          assert.isTrue(yield* runs.start(job.runId, job.lease));
          const run = yield* runs.get(runId);
          assert.ok(run);
          yield* control.prepareAction(job, run, {
            commandId: CommandId.make("recorded-only"),
            tool: "createNote",
            arguments: args,
            target: [args.title],
            expectedRevision: null,
          });
        } else {
          const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
          yield* Deferred.await(parked);
          if (boundary === "worker shutdown") {
            yield* Fiber.interrupt(worker);
            assert.equal((yield* runs.get(runId))?.status, "interrupted");
          }
        }

        yield* Effect.gen(function* () {
          const runtime = yield* SilanRuntime;
          const service = yield* SilanService.SilanService;
          const sql = yield* SqlClient.SqlClient;
          expect(yield* sql`SELECT state FROM silan_action_journal`).toEqual([
            { state: committed ? "committed" : boundary === "intent" ? "pending" : "executing" },
          ]);
          yield* runtime.recover;
          const read = () =>
            service.getConversation(owner, {
              conversationId: createInput.conversationId,
              includeRuns: true,
            });
          const interrupted = yield* read();
          yield* runtime.recover;
          assert.equal((yield* read()).runSequence, interrupted.runSequence);
          const recovered = { committed: Number(committed), retried: 0, unknown: 0 };
          expect(interrupted.runs?.[0]).toMatchObject({
            status: "interrupted",
            recovered,
            activity: expect.arrayContaining([{ kind: "recovery", recovered }]),
          });
          expect(yield* sql`SELECT state FROM silan_action_journal`).toEqual([
            { state: committed ? "committed" : "notStarted" },
          ]);
          if (boundary === "result") yield* Deferred.succeed(release, undefined);
          assert.isFalse(yield* runtime.executeOne("foreground"));
          const request = {
            commandId: CommandId.make("continue the interrupted note"),
            conversationId: createInput.conversationId,
            expectedRevision: interrupted.conversation.revision,
            continueFromRunId: runId,
          };
          const continued = yield* service.appendUserMessage(owner, request);
          assert.deepEqual(yield* service.appendUserMessage(owner, request), continued);
          assert.isTrue(yield* runtime.executeOne("foreground"));
          expect(recoveredResults).toMatchObject(
            committed
              ? [{ recovery: "committed" }, { recovery: "committed" }, { recovery: "committed" }]
              : [{ revision: 1 }],
          );
          if (boundary === "executing") {
            yield* Deferred.succeed(release, undefined);
            assert.equal(yield* Deferred.await(late), "SilanAccessDeniedError");
          }
          expect((yield* read()).runs?.[0]).toMatchObject({
            status: "completed",
            recovered: { ...recovered, retried: Number(!committed) },
          });
          expect(
            yield* sql`SELECT count(*) AS count FROM silan_command_receipts WHERE operation = 'mutateNotes'`,
          ).toEqual([{ count: 1 }]);
        }).pipe(Effect.provide(storage(false), { local: true }));
      }).pipe(Effect.provide(storage(true)), Effect.scoped);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "records scoped memory entries, supersedes revisions, and retracts recall atomically",
  () =>
    Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const unified = yield* UnifiedMemoryStore;
      const store = yield* SilanStore.SilanStore;
      yield* registerOwner();
      const first = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: {
          content: "Lavender tea for this conversation. I prefer the window seat.",
        },
      });
      const second = yield* service.createConversation(owner, {
        commandId: CommandId.make("second conversation"),
        initialMessage: { content: "I changed my mind. I prefer the aisle seat." },
      });
      assert.ok(first.message);
      assert.ok(second.message);
      const memOwner = { environmentId, ownerScope: first.conversation.ownerScope };
      const searchIds = (conversationId: SilanConversationId, query: string) =>
        unified
          .search(memOwner, { actor: { kind: "silan", conversationId }, query })
          .pipe(Effect.map((entries) => entries.map((entry) => entry.id)));

      const initial = yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("record preference"),
        change: {
          action: "record",
          scope: { kind: "global" },
          kind: "preference",
          body: "Prefers the window seat",
        },
      });
      assert.ok(initial.entry);
      for (const includeMemory of [true, false]) {
        const events = yield* service
          .subscribe(owner, { afterSequence: 2, includeMemory })
          .pipe(Stream.take(2), Stream.runCollect);
        const change = events[1];
        assert.equal(change?.sequence, 3);
        assert.equal(change?.type, includeMemory ? "memoryChanged" : "snapshot");
        if (change?.type === "snapshot") assert.isTrue(change.reset);
      }
      assert.equal((yield* searchIds(second.conversation.id, "window"))[0], initial.entry.id);

      const local = yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("local preference"),
        change: {
          action: "record",
          scope: { kind: "conversation", conversationId: first.conversation.id },
          kind: "preference",
          body: "Lavender tea",
        },
      });
      assert.ok(local.entry);
      assert.equal((yield* searchIds(first.conversation.id, "lavender"))[0], local.entry.id);
      assert.deepEqual(yield* searchIds(second.conversation.id, "lavender"), []);

      const candidate = yield* unified.record(memOwner, {
        scope: { kind: "global" },
        conversationId: first.conversation.id,
        kind: "preference",
        origin: "silanInferred",
        author: { kind: "silan" },
        status: "candidate",
        body: "Prefers silence",
      });
      assert.equal(candidate.status, "candidate");
      assert.deepEqual(yield* searchIds(first.conversation.id, "silence"), []);

      const epochBeforeRevise = yield* store.readScopeContextEpoch(owner);
      const revised = yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("revise preference"),
        change: {
          action: "revise",
          memoryId: initial.entry.id,
          expectedRevision: initial.entry.revision,
          body: "Prefers the aisle seat",
        },
      });
      assert.ok(revised.entry);
      assert.equal(yield* store.readScopeContextEpoch(owner), epochBeforeRevise + 1);
      const lineage = yield* unified.listLineage(memOwner, initial.entry.id);
      const old = lineage.find(({ id }) => id === initial.entry!.id);
      assert.equal(old?.status, "superseded");
      assert.equal(old?.supersededBy, revised.entry.id);
      assert.deepEqual(yield* searchIds(first.conversation.id, "window"), []);
      assert.equal((yield* searchIds(first.conversation.id, "aisle"))[0], revised.entry.id);

      const conflict = yield* service
        .mutateMemoryEntry(owner, {
          commandId: CommandId.make("retract preference"),
          change: {
            action: "retract",
            memoryId: revised.entry.id,
            expectedRevision: initial.entry.revision,
          },
        })
        .pipe(Effect.flip);
      assert.equal(conflict._tag, "SilanMemoryEntryError");
      if (conflict._tag === "SilanMemoryEntryError")
        assert.equal(conflict.reason, "revisionConflict");
      const epochBeforeRetract = yield* store.readScopeContextEpoch(owner);
      const retracted = yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("retract preference ok"),
        change: {
          action: "retract",
          memoryId: revised.entry.id,
          expectedRevision: revised.entry.revision,
        },
      });
      assert.equal(yield* store.readScopeContextEpoch(owner), epochBeforeRetract + 1);
      assert.equal(retracted.entry?.status, "retracted");
      assert.deepEqual(yield* searchIds(second.conversation.id, "aisle"), []);

      const confirmed = yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("confirm inference"),
        change: {
          action: "confirm",
          memoryId: candidate.id,
          expectedRevision: candidate.revision,
        },
      });
      assert.equal(confirmed.entry?.status, "active");
      assert.equal(confirmed.entry?.origin, "silanInferred");
      assert.isTrue(confirmed.entry?.confirmed);
    }).pipe(Effect.provide(memoryLayer)),
);

it.effect("keeps an independent remembrance and forgets its full revision chain", () => {
  const source = "I sat by the harbor at dusk. I'd like to remember it.";
  const original = "Harbor lanterns glowed in the fog.";
  const corrected = "Harbor lanterns glowed beneath an indigo sky.";
  const requests: SilanModelRequest[] = [];
  const driver = makeSilanLayer((request) => {
    requests.push(request);
    if (requests.length !== 1) return reply("I hear you.");
    return Stream.fromIterable<SilanModelStreamEvent>([
      started,
      {
        type: "toolCallCompleted",
        index: 0,
        toolCallId: "record-memory",
        toolName: "saveMemory",
        arguments: {
          action: "record",
          scope: "global",
          origin: "silanInferred",
          kind: "commemorative",
          quote: source,
          text: original,
        },
      },
      { type: "completed", finishReason: "tool_calls" },
    ]);
  });

  return Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const store = yield* SilanStore.SilanStore;
    const runs = yield* SilanRunStore;
    const memory = yield* UnifiedMemoryStore;
    const sql = yield* SqlClient.SqlClient;
    yield* registerOwner();
    yield* registerOwner(otherOwner);
    const first = yield* service.createConversation(owner, {
      ...createInput,
      initialMessage: { content: source, runRequest: { materials: [] } },
    });
    const scope = { ...first.conversation, conversationId: first.conversation.id };
    const memOwner = { environmentId, ownerScope: scope.ownerScope };
    yield* runtime.drain("foreground");

    const [candidate] = (yield* service.listMemoryEntries(otherOwner, {})).entries;
    assert.ok(candidate);
    assert.include(candidate, {
      status: "candidate",
      origin: "silanInferred",
      kind: "commemorative",
      body: original,
    });
    assert.deepEqual(
      yield* memory.search(memOwner, {
        actor: { kind: "silan", conversationId: scope.conversationId },
        query: "Harbor lanterns",
      }),
      [],
    );
    assert.notInclude(JSON.stringify(requests[1]?.messages), candidate.id);
    assert.notInclude(JSON.stringify(requests[1]?.messages), original);
    const [marker, event] = yield* service
      .subscribe(otherOwner, {
        afterSequence: 1,
        includeMemory: true,
      })
      .pipe(Stream.take(2), Stream.runCollect);
    assert.equal(marker?.type, "snapshot");
    assert.equal(event?.type, "memoryChanged");

    const mutate = (
      command: string,
      change: Parameters<typeof service.mutateMemoryEntry>[1]["change"],
    ) =>
      service.mutateMemoryEntry(owner, {
        commandId: CommandId.make(command),
        change,
      });
    const unconfirmedPause = yield* mutate("pause unconfirmed memory", {
      action: "pause",
      memoryId: candidate.id,
      expectedRevision: candidate.revision,
    }).pipe(Effect.flip);
    assert.include(unconfirmedPause, { _tag: "SilanMemoryEntryError", reason: "invalidChange" });
    const confirmed = yield* mutate("confirm memory", {
      action: "confirm",
      memoryId: candidate.id,
      expectedRevision: candidate.revision,
    });
    assert.ok(confirmed.entry);
    const [recalled] = yield* memory.search(memOwner, {
      actor: { kind: "silan", conversationId: scope.conversationId },
      query: "Harbor lanterns",
    });
    assert.include(recalled, { id: candidate.id, origin: "silanInferred", body: original });

    const revised = yield* mutate("revise memory", {
      action: "revise",
      memoryId: confirmed.entry.id,
      expectedRevision: confirmed.entry.revision,
      body: corrected,
    });
    assert.ok(revised.entry);
    const lineage = yield* memory.listLineage(memOwner, candidate.id);
    const [prior, current] = lineage;
    assert.ok(current);
    assert.ok(prior);
    assert.include(current, {
      id: revised.entry.id,
      status: "active",
      body: corrected,
    });
    assert.include(prior, { id: candidate.id, status: "superseded", supersededBy: current.id });
    assert.equal(current.revision, prior.revision + 1);
    assert.deepEqual(current.source, candidate.source);
    assert.deepEqual(
      yield* memory.search(memOwner, {
        actor: { kind: "silan", conversationId: scope.conversationId },
        query: "fog",
      }),
      [],
    );

    const generate = (command: string) =>
      service.createConversation(owner, {
        commandId: CommandId.make(command),
        initialMessage: {
          content: "What do you remember about the harbor lanterns?",
          runRequest: { materials: [] },
        },
      });
    yield* generate("recall before forget");
    yield* runtime.drain("foreground");
    const beforeForget = requests.at(-1);
    assert.include(dynamicContextText(beforeForget?.messages), corrected);

    const epoch = yield* store.readScopeContextEpoch(owner);
    yield* sql`
      INSERT INTO silan_context_checkpoints (
        environment_id, owner_scope, conversation_id, scope_context_epoch, through_ordinal,
        anchors_json
      ) VALUES (
        ${scope.environmentId}, ${scope.ownerScope}, ${scope.conversationId}, ${epoch}, 1,
        ${JSON.stringify({ version: 2, anchors: [{ kind: "decision", text: corrected }] })}
      )
    `;

    const deleted = yield* mutate("forget memory", {
      action: "forget",
      memoryId: current.id,
      expectedRevision: current.revision,
    });
    assert.isTrue(deleted.deleted);
    assert.equal(yield* store.readScopeContextEpoch(owner), epoch + 1);
    assert.deepEqual((yield* service.listMemoryEntries(owner, {})).entries, []);
    assert.deepEqual(yield* sql`SELECT * FROM silan_memory_entry_fts_content`, []);
    assert.deepEqual(yield* sql`SELECT * FROM silan_context_checkpoints`, []);
    assert.deepEqual(yield* sql`SELECT content FROM silan_experiences`, [{ content: source }]);
    assert.isFalse(
      yield* store.saveContextCheckpoint(scope, epoch, 0, [], { through: 1, anchors: [] }),
    );
    const receipts = JSON.stringify(yield* sql`SELECT result_json FROM silan_command_receipts`);
    assert.notInclude(receipts, original);
    assert.notInclude(receipts, corrected);

    const next = yield* generate("recall after forget");
    yield* runtime.drain("foreground");
    assert.ok(next.runId);
    assert.equal((yield* runs.get(next.runId))?.status, "completed");
    assert.notInclude(JSON.stringify(requests.at(-1)?.messages), corrected);
    assert.deepEqual(requests.at(-1)?.messages[0], beforeForget?.messages[0]);
    assert.deepEqual(requests.at(-1)?.tools, beforeForget?.tools);
  }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
});

it.effect("ranks active in-scope memories and restores paused memory recall", () =>
  Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const memory = yield* UnifiedMemoryStore;
    const sql = yield* SqlClient.SqlClient;
    yield* registerOwner();
    const created = yield* service.createConversation(owner, createInput);
    assert.ok(created.message);
    const scope = { ...created.conversation, conversationId: created.conversation.id };
    const memOwner = { environmentId, ownerScope: scope.ownerScope };
    const otherSpace = (yield* service.mutateSpace(owner, {
      commandId: CommandId.make("keep harbor space"),
      change: { action: "create", title: "Harbor", goal: "Keep comparing lanterns." },
    })).space;

    const record = (body: string, spaceId?: SilanSpaceId) =>
      service
        .mutateMemoryEntry(owner, {
          commandId: CommandId.make(body),
          change: {
            action: "record",
            scope: spaceId ? { kind: "space", spaceId } : { kind: "global" },
            kind: "fact",
            body,
          },
        })
        .pipe(Effect.map((r) => r.entry!));

    const rare = yield* record('Stones, v2.10, and "记忆".');
    yield* record("Lantern one", otherSpace.id);
    yield* TestClock.adjust("1 second");
    const newer = yield* record("Lantern two");
    const pauseTarget = yield* record("Stones three");
    const changeRecall = (action: "pause" | "resume", target: SilanMemoryEntry) =>
      service
        .mutateMemoryEntry(owner, {
          commandId: CommandId.make(action),
          change: { action, memoryId: target.id, expectedRevision: target.revision },
        })
        .pipe(Effect.map((r) => r.entry!));
    const paused = yield* changeRecall("pause", pauseTarget);

    const retrieveIds = (query: string) =>
      memory
        .search(memOwner, { actor: { kind: "silan", conversationId: scope.conversationId }, query })
        .pipe(Effect.map((entries) => entries.map((entry) => entry.id)));
    // The space-scoped memory is invisible to a space-less conversation, so
    // only global hits rank.
    assert.deepEqual(new Set(yield* retrieveIds("stones lantern")), new Set([newer.id, rare.id]));
    assert.deepEqual(yield* retrieveIds('"记忆" OR v2.10 NOT'), [rare.id]);
    assert.deepEqual(yield* retrieveIds("?!"), []);

    const entries = (yield* service.listMemoryEntries(owner, {})).entries;
    const pausedEntry = entries.find(({ id }) => id === paused.id);
    assert.include(pausedEntry, { status: "paused", body: "Stones three" });

    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO silan_scope_states VALUES (${environmentId}, 'personal:other', 'other', 0, 0, ${now}, ${now})
    `;
    yield* memory.record(
      { environmentId, ownerScope: SilanScopeId.make("personal:other") },
      {
        scope: { kind: "global" },
        kind: "fact",
        origin: "userStated",
        author: { kind: "user", principalId: SilanPrincipalId.make("other") },
        body: "stones",
        now,
      },
    );
    assert.deepEqual(new Set(yield* retrieveIds("stones lantern")), new Set([newer.id, rare.id]));
    const revised = (yield* service.mutateMemoryEntry(owner, {
      commandId: CommandId.make("revise paused stones"),
      change: {
        action: "revise",
        memoryId: paused.id,
        expectedRevision: paused.revision,
        body: "Stones revised",
      },
    })).entry!;
    const revisedEntries = (yield* service.listMemoryEntries(owner, {})).entries;
    assert.equal(revisedEntries.find(({ id }) => id === revised.id)?.status, "paused");
    assert.deepEqual(yield* retrieveIds("revised"), []);
    yield* changeRecall("resume", revised);
    assert.deepEqual(new Set(yield* retrieveIds("stones")), new Set([revised.id, rare.id]));
  }).pipe(Effect.provide(silanLayer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)))),
);

it.effect.each(["before enqueue", "while queued"] as const)(
  "preserves both sides of the conversation after a correction elsewhere %s",
  (timing) => {
    const requests: SilanModelRequest[] = [];
    const driver = makeSilanLayer((request) => {
      requests.push(request);
      return reply(`Acknowledged ${requests.length}.`);
    });
    return Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const runs = yield* SilanRunStore;
      yield* registerOwner();
      const first = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: {
          content: "Our talk is about Project Alpha.",
          runRequest: { materials: [] },
        },
      });
      yield* runtime.drain("foreground");
      const second = yield* service.appendUserMessage(owner, {
        ...generatingInput,
        content: "The report is due Friday.",
      });
      yield* runtime.drain("foreground");
      const other = yield* service.createConversation(owner, {
        commandId: CommandId.make("preferences conversation"),
        initialMessage: { content: "I like tea." },
      });
      assert.ok(other.message);
      const recordedTea = (yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("record tea"),
        change: {
          action: "record",
          scope: { kind: "global" },
          kind: "preference",
          body: "Likes tea",
        },
      })).entry!;
      const retract = service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("correct tea"),
        change: {
          action: "retract",
          memoryId: recordedTea.id,
          expectedRevision: recordedTea.revision,
        },
      });
      if (timing === "before enqueue") yield* retract;
      const next = yield* service.appendUserMessage(owner, {
        ...generatingInput,
        conversationId: first.conversation.id,
        commandId: CommandId.make("follow up on Alpha"),
        expectedRevision: second.conversation.revision,
        content: "Continue please.",
      });
      if (timing === "while queued") yield* retract;
      assert.ok(next.runId);
      yield* runtime.drain("foreground");
      assert.include(yield* runs.get(next.runId), { status: "completed", failure: null });
      assert.lengthOf(requests, 3);
      assert.deepEqual(
        requests[2]?.messages
          .filter(({ role }) => role !== "system")
          .slice(-5)
          .map(({ content }) => content),
        [
          "Our talk is about Project Alpha.",
          "Acknowledged 1.",
          "The report is due Friday.",
          "Acknowledged 2.",
          "Continue please.",
        ],
      );
      assert.notInclude(dynamicContextText(requests[2]?.messages), "Likes tea");
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  },
);

it.effect(
  "rebuilds model context after an in-turn retraction without losing the visible reply",
  () => {
    const preference = "window seat";
    const quote = "Forget my window seat preference.";
    let recorded: SilanMemoryEntry | undefined;
    const driver = makeSilanLayer((request) => {
      const tool = request.messages.find(({ role }) => role === "tool");
      if (tool) {
        assert.include(tool.content, '"status":"retracted"');
        assert.notInclude(dynamicContextText(request.messages), preference);
        assert.isTrue(request.messages.some(({ content }) => content?.includes("Outdated draft")));
        return reply("I removed that preference.");
      }
      assert.ok(recorded);
      assert.include(dynamicContextText(request.messages), preference);
      return Stream.fromIterable<SilanModelStreamEvent>([
        started,
        { type: "textDelta", text: "Outdated draft 🪟. " },
        {
          type: "toolCallCompleted",
          index: 0,
          toolCallId: "retract",
          toolName: "saveMemory",
          arguments: {
            action: "retract",
            quote,
            memoryId: recorded.id,
            expectedRevision: recorded.revision,
          },
        },
        { type: "completed", finishReason: "tool_calls" },
      ]);
    });
    return Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const store = yield* SilanStore.SilanStore;
      const runs = yield* SilanRunStore;
      yield* registerOwner();
      const first = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: { content: "I prefer a window seat." },
      });
      assert.ok(first.message);
      recorded = (yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("record seat"),
        change: {
          action: "record",
          scope: { kind: "global" },
          kind: "preference",
          body: preference,
        },
      })).entry;
      assert.ok(recorded);
      const epochBeforeRun = yield* store.readScopeContextEpoch(owner);
      const next = yield* service.createConversation(owner, {
        commandId: CommandId.make("forget seat"),
        initialMessage: { content: quote, runRequest: { materials: [] } },
      });
      assert.ok(next.runId);
      assert.ok(next.message);
      yield* runtime.drain("foreground");
      const run = yield* runs.get(next.runId);
      assert.equal(run?.status, "completed");
      assert.equal(run?.text, "Outdated draft 🪟. I removed that preference.");
      assert.equal(run?.epoch, epochBeforeRun + 1);
      const scope = { ...next.conversation, conversationId: next.conversation.id };
      assert.equal(
        (yield* runs.contextOutputs(scope, [next.message.id])).get(next.message.id)?.text,
        run?.text,
      );
      assert.equal(
        (yield* runs.contextOutputs(scope, [next.message.id], true)).get(next.message.id)?.text,
        "I removed that preference.",
      );
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  },
);

it.effect.each(["timeout", "epoch", "truncated"] as const)(
  "keeps foreground progress independent of summary work under %s",
  (scenario) =>
    Effect.gen(function* () {
      const summaryStarted = yield* Deferred.make<void>();
      const finishSummary = yield* Deferred.make<void>();
      const correction = "Correction: meet in the east hall.";
      let foregroundRequests = 0;
      let summarizedId = "";
      const driver = makeSilanLayer(
        (request) => {
          if (request.tools) {
            foregroundRequests += 1;
            if (foregroundRequests >= 2) {
              assert.isTrue(request.messages.some(({ content }) => content?.includes(correction)));
            }
            return reply("Here is my response.");
          }
          assert.include(request.messages[1]?.content, summarizedId);
          assert.isUndefined(request.reasoningEffort);
          assert.isAtLeast(request.maxTokens ?? 0, 512 + 1);
          const summary = JSON.stringify({
            anchors: [
              {
                kind: "openQuestion",
                text: "Confirm the meeting time",
                messageIds: [summarizedId],
              },
            ],
          });
          return Stream.fromEffect(Deferred.succeed(summaryStarted, undefined)).pipe(
            Stream.flatMap(() =>
              scenario === "truncated"
                ? Stream.fromIterable<SilanModelStreamEvent>([
                    started,
                    { type: "textDelta", text: summary.slice(0, 40) },
                    { type: "completed", finishReason: "length" },
                  ])
                : Stream.fromEffect(Deferred.await(finishSummary)).pipe(
                    Stream.flatMap(() => reply(summary)),
                  ),
            ),
          );
        },
        true,
        2 *
          Math.ceil(
            estimateSilanInput(
              [SilanPrompts.defaultSilanPrompts.system],
              selectSilanRoundTools({
                hasMaterials: true,
                hasCompactedResults: false,
                hasConversationWork: false,
                hasEditableNote: false,
                hasWorkCapability: true,
              }),
            ),
          ) +
          2_000,
      );
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const store = yield* SilanStore.SilanStore;
        const runs = yield* SilanRunStore;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        const first = yield* service.createConversation(owner, {
          ...createInput,
          initialMessage: { content: "Meet in the west hall." },
        });
        assert.ok(first.message);
        const scope = { ...first.conversation, conversationId: first.conversation.id };
        const recorded =
          scenario === "epoch"
            ? (yield* service.mutateMemoryEntry(owner, {
                commandId: CommandId.make("record meeting"),
                change: {
                  action: "record",
                  scope: { kind: "conversation", conversationId: scope.conversationId },
                  kind: "preference",
                  body: first.message.content,
                },
              })).entry
            : undefined;
        const baseEpoch = yield* store.readScopeContextEpoch(owner);
        const checkpoint = {
          through: 1,
          anchors: [
            {
              kind: "decision" as const,
              text: first.message.content,
              sources: [{ messageId: first.message.id, revision: first.message.revision }],
            },
          ],
        };
        const source = yield* store.recentContextTurns(scope, {
          after: 0,
          before: 2,
          limit: 1,
          forSummary: true,
        });
        assert.isTrue(yield* store.saveContextCheckpoint(scope, baseEpoch, 0, source, checkpoint));
        const second = yield* service.appendUserMessage(owner, {
          ...appendInput,
          content: "A".repeat(3_200),
        });
        summarizedId = second.message.id;
        const corrected = yield* service.appendUserMessage(owner, {
          ...appendInput,
          expectedRevision: second.conversation.revision,
          commandId: CommandId.make("east hall correction"),
          content: "中".repeat(900) + correction,
        });
        const generate = (revision: SilanRevision, command: string) =>
          service.appendUserMessage(owner, {
            ...generatingInput,
            expectedRevision: revision,
            commandId: CommandId.make(command),
          });
        const third = yield* generate(corrected.conversation.revision, "trigger summary");
        assert.isTrue(yield* runtime.executeOne("foreground"));
        assert.ok(third.runId);
        assert.include(yield* runs.get(third.runId), { status: "completed", failure: null });
        const summarizing = yield* runtime.executeOne("summary").pipe(Effect.forkScoped);
        yield* Deferred.await(summaryStarted);
        const fourth = yield* generate(third.conversation.revision, "while summary is blocked");
        assert.isTrue(yield* runtime.executeOne("foreground"));
        assert.ok(fourth.runId);
        assert.include(yield* runs.get(fourth.runId), { status: "completed", failure: null });

        if (scenario === "timeout") yield* TestClock.adjust("300 seconds");
        else if (scenario === "epoch") {
          assert.ok(recorded);
          yield* service.mutateMemoryEntry(owner, {
            commandId: CommandId.make("retract meeting"),
            change: {
              action: "retract",
              memoryId: recorded.id,
              expectedRevision: recorded.revision,
            },
          });
          assert.equal(yield* store.readScopeContextEpoch(owner), baseEpoch + 1);
          yield* Deferred.succeed(finishSummary, undefined);
        }
        assert.isTrue(yield* Fiber.join(summarizing));
        assert.isFalse(yield* runtime.executeOne("summary"));
        assert.deepEqual(yield* runs.checkpoint(scope, baseEpoch), checkpoint);
        if (scenario === "epoch") {
          assert.isUndefined(yield* runs.checkpoint(scope, baseEpoch + 1));
          summarizedId = first.message.id;
        }
        const next = yield* generate(fourth.conversation.revision, "after discarded summary");
        assert.isTrue(yield* runtime.executeOne("foreground"));
        assert.ok(next.runId);
        assert.equal((yield* runs.get(next.runId))?.status, "completed");
        if (scenario === "epoch") {
          assert.isTrue(yield* runtime.executeOne("summary"));
          assert.equal(
            (yield* runs.checkpoint(scope, baseEpoch + 1))?.anchors[0]?.sources[0]?.messageId,
            summarizedId,
          );
        }
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect.each(["length", "usage", "budget", "malformed"] as const)(
  "retains partial text on a %s model response",
  (failure) =>
    Effect.gen(function* () {
      let requests = 0;
      const capped = failure === "length" || failure === "usage";
      let requestedOutput: number | undefined;
      const driver = makeSilanLayer((request) =>
        Stream.suspend(() => {
          requests += 1;
          if (!request.tools) {
            assert.equal(failure, "budget");
            assert.equal(request.maxTokens, FINAL_REPLY_TOKENS);
            assert.equal(request.messages.at(-1)?.content, "Partial answer");
            return reply(" I couldn’t finish.");
          }
          if (request.messages.at(-1)?.content === "What is my name?") {
            assert.isTrue(request.messages.some(({ content }) => content === "My name is Rosa."));
            assert.equal(
              request.messages.find(
                ({ role, content }) =>
                  role === "assistant" && content?.startsWith("Partial answer"),
              )?.content,
              capped
                ? "Partial answer-1-2\n[Response truncated at the output limit]"
                : failure === "budget"
                  ? "Partial answer I couldn’t finish."
                  : undefined,
            );
            return reply("Rosa.");
          }
          requestedOutput = request.maxTokens;
          const chunk = capped && requests > 1 ? `-${requests - 1}` : "Partial answer";
          const outputTokens = request.maxTokens ?? 32_768;
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            { type: "textDelta", text: chunk },
            ...(capped
              ? [
                  ...(failure === "length"
                    ? [
                        {
                          type: "toolCallCompleted" as const,
                          index: 0,
                          toolCallId: "would-write",
                          toolName: "updatePlan",
                          arguments: { steps: [{ step: "Never run", status: "pending" }] },
                        },
                      ]
                    : []),
                  {
                    type: "completed" as const,
                    finishReason: failure === "length" ? "length" : "stop",
                    usage: { inputTokens: 10, outputTokens, totalTokens: 10 + outputTokens },
                  },
                ]
              : failure === "budget"
                ? [{ type: "textDelta" as const, text: "x".repeat(66_000) }, completed]
                : [
                    {
                      type: "toolCallCompleted" as const,
                      index: 0,
                      toolCallId: "a",
                      toolName: "inspectMaterial",
                      arguments: { materialId: "unavailable" },
                    },
                    completed,
                  ]),
          ]);
        }),
      );
      yield* Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* service.createConversation(owner, createInput);
        yield* service.appendUserMessage(owner, {
          ...generatingInput,
          content: "My name is Rosa.",
        });
        yield* runtime.drain("foreground");
        const detail = yield* service.getConversation(owner, {
          conversationId: createInput.conversationId,
          includeRuns: true,
        });
        assert.equal(
          detail.runs?.[0]?.text,
          failure === "budget"
            ? "Partial answer I couldn’t finish."
            : capped
              ? "Partial answer-1-2"
              : "Partial answer",
        );
        if (capped) {
          assert.include(detail.runs?.[0], { status: "completed", failure: null, truncated: true });
          assert.equal(requestedOutput, 32_768);
          assert.isUndefined(detail.runs?.[0]?.activity);
        } else if (failure === "budget") {
          assert.include(detail.runs?.[0], {
            status: "completed",
            failure: null,
            budgetLimited: true,
          });
          const runStore = yield* SilanRunStore;
          const events = yield* runStore.replay(
            { ...detail.conversation, conversationId: detail.conversation.id },
            0,
          );
          assert.deepEqual(
            events.flatMap((event) => (event.type === "textDelta" ? [event.text] : [])),
            ["Partial answer", " I couldn’t finish."],
          );
        } else {
          assert.include(detail.runs?.[0], {
            status: "failed",
            failure: "invalidResponse",
          });
        }
        assert.equal(
          requests,
          failure === "budget" ? 2 : capped ? MAX_TRUNCATION_RECOVERIES + 1 : 1,
        );
        const next = yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("ask again"),
          expectedRevision: detail.conversation.revision,
          content: "What is my name?",
        });
        yield* runtime.drain("foreground");
        const runs = yield* SilanRunStore;
        assert.ok(next.runId);
        assert.equal((yield* runs.get(next.runId))?.text, "Rosa.");
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect.each(["no write", "committed title"] as const)(
  "handles retry of a transient failed response with %s",
  (priorAction) => {
    let requests = 0;
    const firstResponse = [
      started,
      { type: "textDelta", text: "One " },
    ] satisfies SilanModelStreamEvent[];
    const driver = makeSilanLayer((request) => {
      requests += 1;
      if (priorAction === "no write") {
        return requests === 1 ? Stream.fromIterable(firstResponse) : reply("two.");
      }
      return request.messages.some(({ role }) => role === "tool")
        ? Stream.fromIterable(firstResponse)
        : Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              toolCallId: "rename-before-failure",
              toolName: "setConversationTitle",
              index: 0,
              arguments: { title: "Renamed before failure", expectedRevision: 2 },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
    });
    return Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* registerOwner();
      yield* service.createConversation(owner, createInput);
      const accepted = yield* service.appendUserMessage(owner, generatingInput);
      yield* runtime.drain("foreground");
      assert.ok(accepted.runId);
      const before = yield* service.getConversation(owner, {
        conversationId: accepted.conversation.id,
        includeRuns: true,
      });
      assert.include(before.runs?.[0], {
        status: "failed",
        failure: "invalidResponse",
        text: "One ",
      });
      const retryCommand = service.appendUserMessage(owner, {
        conversationId: accepted.conversation.id,
        commandId: CommandId.make("retry failed response"),
        expectedRevision: before.conversation.revision,
        continueFromRunId: accepted.runId,
      });
      if (priorAction === "committed title") {
        assert.equal(before.conversation.title, "Renamed before failure");
        assert.include(yield* retryCommand.pipe(Effect.flip), {
          _tag: "SilanRunRequestError",
          reason: "invalidContinuation",
        });
        return;
      }
      const retry = yield* retryCommand;
      assert.notEqual(retry.runId, accepted.runId);
      assert.equal(retry.message?.id, accepted.message?.id);
      yield* runtime.drain("foreground");
      const after = yield* service.getConversation(owner, {
        conversationId: accepted.conversation.id,
        includeRuns: true,
      });
      assert.equal(after.conversation.messageCount, before.conversation.messageCount);
      assert.include(after.runs?.[0], { status: "completed", failure: null, text: "One two." });
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  },
);

it.effect("reports a model first-output timeout as a retryable modelTimeout failure", () => {
  let requests = 0;
  const driver = makeSilanLayer(() => {
    requests += 1;
    return requests === 1
      ? Stream.fail(new SilanModelError({ reason: "modelTimeout" }))
      : reply("Back online.");
  });
  return Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    yield* service.createConversation(owner, createInput);
    const accepted = yield* service.appendUserMessage(owner, generatingInput);
    yield* runtime.drain("foreground");
    const before = yield* service.getConversation(owner, {
      conversationId: accepted.conversation.id,
      includeRuns: true,
    });
    assert.include(before.runs?.[0], { status: "failed", failure: "modelTimeout" });
    assert.ok(accepted.runId);
    const retry = yield* service.appendUserMessage(owner, {
      conversationId: accepted.conversation.id,
      commandId: CommandId.make("retry timed out response"),
      expectedRevision: before.conversation.revision,
      continueFromRunId: accepted.runId,
    });
    yield* runtime.drain("foreground");
    assert.notEqual(retry.runId, accepted.runId);
    const after = yield* service.getConversation(owner, {
      conversationId: accepted.conversation.id,
      includeRuns: true,
    });
    assert.include(after.runs?.[0], {
      status: "completed",
      failure: null,
      text: "Back online.",
    });
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});

it.effect.each([
  { name: "modelTimeout", failure: "modelTimeout", tool: undefined, retryable: true },
  { name: "a rate limit", failure: "rateLimited", tool: undefined, retryable: true },
  { name: "a plan activity", failure: "invalidResponse", tool: "updatePlan", retryable: true },
  { name: "a note write", failure: "invalidResponse", tool: "createNote", retryable: false },
] as const)(
  "requeue agrees with isSilanRunRetryable for a run failed by %s",
  ({ failure, tool, retryable }) => {
    let requests = 0;
    const driver = makeSilanLayer(() => {
      requests += 1;
      if (requests === 1) {
        if (failure === "modelTimeout" || failure === "rateLimited")
          return Stream.fail(new SilanModelError({ reason: failure }));
        return tool === "updatePlan"
          ? toolReply("updatePlan", { steps: [{ step: "Check work", status: "done" }] })
          : toolReply("createNote", { title: "A durable note" });
      }
      if (requests === 2 && failure === "invalidResponse") {
        // No completed event, so the run fails as invalidResponse after the
        // tool activity committed.
        return Stream.fromIterable<SilanModelStreamEvent>([
          started,
          { type: "textDelta", text: "One " },
        ]);
      }
      return reply("two.");
    });
    return Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* service.createConversation(owner, createInput);
      const accepted = yield* service.appendUserMessage(owner, generatingInput);
      yield* runtime.drain("foreground");
      const before = yield* service.getConversation(owner, {
        conversationId: accepted.conversation.id,
        includeRuns: true,
      });
      const failedRun = before.runs?.[0];
      assert.ok(failedRun);
      assert.include(failedRun, { status: "failed", failure });
      if (tool) {
        assert.isTrue(
          (failedRun.activity ?? []).some(
            (entry) => entry.kind === (tool === "updatePlan" ? "plan" : "note"),
          ),
        );
      }
      assert.equal(isSilanRunRetryable(failedRun), retryable);
      assert.ok(accepted.runId);
      const retryCommand = service.appendUserMessage(owner, {
        conversationId: accepted.conversation.id,
        commandId: CommandId.make("retry failed response"),
        expectedRevision: before.conversation.revision,
        continueFromRunId: accepted.runId,
      });
      if (!retryable) {
        assert.include(yield* retryCommand.pipe(Effect.flip), {
          _tag: "SilanRunRequestError",
          reason: "invalidContinuation",
        });
        return;
      }
      const retry = yield* retryCommand;
      assert.notEqual(retry.runId, accepted.runId);
      yield* runtime.drain("foreground");
      const after = yield* service.getConversation(owner, {
        conversationId: accepted.conversation.id,
        includeRuns: true,
      });
      assert.include(after.runs?.[0], { status: "completed", failure: null });
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  },
);

it.effect.each([
  { firstOutputTimeoutMs: undefined, expectedMs: 375_000 },
  { firstOutputTimeoutMs: 900_000, expectedMs: 1_200_000 },
] as const)(
  "records the derived wall-clock budget when firstOutputTimeoutMs is %s",
  ({ firstOutputTimeoutMs, expectedMs }) => {
    const driver = makeSilanLayer(
      () => reply("Done."),
      true,
      undefined,
      binding.selection.model,
      undefined,
      firstOutputTimeoutMs,
    );
    return Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* service.createConversation(owner, createInput);
      const accepted = yield* service.appendUserMessage(owner, generatingInput);
      yield* runtime.drain("foreground");
      const after = yield* service.getConversation(owner, {
        conversationId: accepted.conversation.id,
        includeRuns: true,
      });
      assert.equal(after.runs?.[0]?.status, "completed");
      assert.equal(after.runs?.[0]?.usage?.wallClockBudgetMs, expectedMs);
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  },
);

it.effect("keeps usage on a failed run and merges the retry into one entry", () => {
  let requests = 0;
  const driver = makeSilanLayer((request) => {
    requests += 1;
    // Aggregated usage is a run summary field, never part of model context.
    assert.notInclude(JSON.stringify(request.messages), '"kind":"usage"');
    if (requests === 1) {
      return Stream.fromIterable<SilanModelStreamEvent>([
        started,
        {
          type: "toolCallCompleted",
          index: 0,
          toolCallId: "lookup",
          toolName: "searchMemory",
          arguments: { query: "plan" },
        },
        {
          type: "completed",
          finishReason: "tool_calls",
          usage: {
            inputTokens: 10,
            outputTokens: 5,
            totalTokens: 15,
            cachedInputTokens: 4,
            reasoningTokens: 4,
          },
        },
      ]);
    }
    if (requests === 2) {
      // Ends without a completed event, so the run fails as invalidResponse.
      return Stream.fromIterable<SilanModelStreamEvent>([
        started,
        { type: "textDelta", text: "One " },
      ]);
    }
    return reply("two.");
  });
  return Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const sql = yield* SqlClient.SqlClient;
    yield* registerOwner();
    yield* service.createConversation(owner, createInput);
    const accepted = yield* service.appendUserMessage(owner, generatingInput);
    yield* runtime.drain("foreground");
    assert.ok(accepted.runId);
    const before = yield* service.getConversation(owner, {
      conversationId: accepted.conversation.id,
      includeRuns: true,
    });
    assert.include(before.runs?.[0], { status: "failed", failure: "invalidResponse" });
    assert.include(before.runs?.[0]?.usage, {
      modelCalls: 1,
      inputTokens: 10,
      outputTokens: 5,
      cachedInputTokens: 4,
      reasoningTokens: 4,
    });
    const retry = yield* service.appendUserMessage(owner, {
      conversationId: accepted.conversation.id,
      commandId: CommandId.make("retry failed response"),
      expectedRevision: before.conversation.revision,
      continueFromRunId: accepted.runId,
    });
    assert.notEqual(retry.runId, accepted.runId);
    yield* runtime.drain("foreground");
    const after = yield* service.getConversation(owner, {
      conversationId: accepted.conversation.id,
      includeRuns: true,
    });
    assert.include(after.runs?.[0], { status: "completed", failure: null, text: "One two." });
    assert.include(after.runs?.[0]?.usage, {
      modelCalls: 2,
      inputTokens: 10,
      outputTokens: 5,
      cachedInputTokens: 4,
      reasoningTokens: 4,
    });
    const entries = yield* sql<{ count: number }>`
      SELECT count(*) AS count FROM silan_runs r, json_each(r.activity_json)
      WHERE r.run_id = ${retry.runId} AND json_extract(value, '$.kind') = 'usage'
    `;
    assert.equal(entries[0]?.count, 1);
    assert.equal(requests, 3);
  }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
});

it.effect("reconciles a failed terminal commit without repeating the model request", () => {
  let requests = 0;
  const driver = makeSilanLayer(() => {
    requests += 1;
    return reply("Saved once.");
  });
  return Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const runs = yield* SilanRunStore;
    const sql = yield* SqlClient.SqlClient;
    yield* registerOwner();
    yield* service.createConversation(owner, createInput);
    const accepted = yield* service.appendUserMessage(owner, generatingInput);
    assert.ok(accepted.runId);
    yield* sql`
      CREATE TEMP TRIGGER reject_silan_terminal BEFORE UPDATE OF status ON silan_runs
      WHEN NEW.status = 'completed'
      BEGIN SELECT RAISE(ABORT, 'test terminal failure'); END
    `;
    assert.isTrue(Exit.isFailure(yield* Effect.exit(runtime.executeOne("foreground"))));
    assert.include(yield* runs.get(accepted.runId), { status: "running", text: "" });
    const partial = yield* service.getConversation(owner, {
      conversationId: accepted.conversation.id,
      includeRuns: true,
    });
    assert.equal(partial.runs?.[0]?.text, "Saved once.");
    yield* sql`DROP TRIGGER reject_silan_terminal`;
    assert.isTrue(yield* runtime.executeOne("foreground"));
    assert.isFalse(yield* runtime.executeOne("foreground"));
    const run = yield* runs.get(accepted.runId);
    assert.equal(run?.status, "completed");
    assert.equal(run?.text, "Saved once.");
    assert.equal(run?.sequence, 4);
    assert.equal(requests, 1);
    assert.ok(
      (yield* service.appendUserMessage(owner, {
        ...generatingInput,
        expectedRevision: accepted.conversation.revision,
        commandId: CommandId.make("following run"),
      })).runId,
    );
  }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
});

it.effect("accepts a 2,000-character Chinese message with the default context window", () => {
  const content = "请继续整理会议中的记录和决定。".repeat(143);
  const requests: SilanModelRequest[] = [];
  const driver = makeSilanLayer((request) => {
    requests.push(request);
    return reply("收到。");
  });
  return Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    yield* registerOwner();
    const accepted = yield* service.createConversation(owner, {
      ...createInput,
      initialMessage: { content, runRequest: { materials: [] } },
    });
    assert.ok(accepted.runId);
    yield* runtime.drain("foreground");
    assert.equal(requests[0]?.messages.at(-1)?.content, content);
    const runs = yield* SilanRunStore;
    assert.include(yield* runs.get(accepted.runId), { status: "completed", text: "收到。" });
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});

it.effect.each([20_480, 128_000])(
  "bounds a 32 KiB inspection by the configured context window (%s)",
  (window) => {
    const pageSize = 2_048;
    const text = '"x'.repeat(16_384);
    const offsets: number[] = [];
    let requests = 0;
    let compactedPages = false;
    let recallId: string | undefined;
    const driver = makeSilanLayer(
      (request) => {
        requests += 1;
        assert.isAtMost(
          estimateSilanInput(request.messages, request.tools) + (request.maxTokens ?? 0),
          window,
        );
        const materialId =
          /"materialId":"([^"]+)"/u.exec(dynamicContextText(request.messages))?.[1] ?? "";
        assert.notEqual(materialId, "");
        const pages = request.messages.flatMap((message) =>
          message.role === "tool" ? [JSON.parse(message.content)] : [],
        );
        const compacted = request.messages
          .filter(
            ({ role, content }) => role === "system" && content?.includes('"compactedToolResults"'),
          )
          .flatMap(({ content }) => JSON.parse(content ?? "{}").compactedToolResults);
        if (compacted.length > 0) {
          compactedPages = true;
          assert.match(compacted[0].argumentsDigest, /^[a-f0-9]{16}$/u);
          assert.equal(compacted[0].tool, "inspectMaterial");
          assert.isAbove(compacted[0].resultTokens, 1_000);
          assert.isString(compacted[0].id);
        }
        if (recallId) {
          assert.include(pages.at(-1)?.text, '"x');
          return reply("Read all the pages.");
        }
        const lastPage = pages.at(-1);
        if (lastPage?.nextOffset === null) {
          if (!compactedPages) return reply("Read all the pages.");
          recallId = compacted[0].id;
          return toolReply("recallToolResult", { id: recallId! });
        }
        const offset = lastPage?.nextOffset ?? 0;
        offsets.push(offset);
        assert.equal(offset, (requests - 1) * pageSize);
        return Stream.make<ReadonlyArray<SilanModelStreamEvent>>(
          started,
          {
            type: "toolCallCompleted",
            index: 0,
            toolName: "inspectMaterial",
            toolCallId: `inspect-${requests}`,
            arguments: { materialId, offset, limit: pageSize },
          },
          { type: "completed", finishReason: "tool_calls" },
        );
      },
      true,
      window,
    );
    return Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const runs = yield* SilanRunStore;
      yield* service.createConversation(owner, createInput);
      const accepted = yield* service.appendUserMessage(owner, {
        ...generatingInput,
        content: "Inspect the material.",
        runRequest: { materials: [{ name: "material.txt", text }] },
      });
      assert.ok(accepted.runId);
      yield* runtime.drain("foreground");
      const run = yield* runs.get(accepted.runId);
      assert.include(run, { status: "completed", failure: null, text: "Read all the pages." });
      assert.equal(requests, 18);
      assert.isTrue(compactedPages);
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  },
);

it.effect("keeps in-use material pages through compaction and recalls each result once", () => {
  const pageSize = 2_048;
  const window = 20_480;
  const text = "ab".repeat(8_192);
  const plan: ReadonlyArray<readonly [string, SilanModelToolCall["arguments"]]> = [
    ["inspectMaterial", { offset: 0, limit: pageSize }],
    ["inspectMaterial", { offset: 2_048, limit: pageSize }],
    ["inspectMaterial", { offset: 4_096, limit: pageSize }],
    ["searchMemory", { query: "unrelated" }],
    ["inspectMaterial", { offset: 6_144, limit: pageSize }],
    ["inspectMaterial", { offset: 8_192, limit: pageSize }],
    ["inspectMaterial", { offset: 10_240, limit: pageSize }],
    ["inspectMaterial", { offset: 12_288, limit: pageSize }],
    ["inspectMaterial", { offset: 14_336, limit: pageSize }],
    ["recallToolResult", { id: "r0.0", offset: 0 }],
    ["recallToolResult", { id: "r0.0", offset: 512 }],
    ["recallToolResult", { id: "r0.0", offset: 1_024 }],
    ["recallToolResult", { id: "r0.0", offset: 1_536 }],
    ["recallToolResult", { id: "r0.0", offset: 2_048 }],
    ["recallToolResult", { id: "r0.0" }],
    ["recallToolResult", { id: "r8.0" }],
  ];
  let requests = 0;
  const compacted: { id: string; tool: string }[] = [];
  const results: Record<string, unknown>[] = [];
  const driver = makeSilanLayer(
    (request) => {
      requests += 1;
      assert.isAtMost(
        estimateSilanInput(request.messages, request.tools) + (request.maxTokens ?? 0),
        window,
      );
      const materialId =
        /"materialId":"([^"]+)"/u.exec(dynamicContextText(request.messages))?.[1] ?? "";
      assert.notEqual(materialId, "");
      const last = request.messages.at(-1);
      if (last?.role === "tool") results.push(JSON.parse(last.content));
      for (const entry of request.messages
        .filter(
          ({ role, content }) => role === "system" && content?.includes('"compactedToolResults"'),
        )
        .flatMap(({ content }) => JSON.parse(content ?? "{}").compactedToolResults)) {
        if (!compacted.some((seen) => seen.id === entry.id)) compacted.push(entry);
      }
      const step = plan[requests - 1];
      if (step === undefined) return reply("Cleaned the rows.");
      const [toolName, args] = step;
      return toolReply(toolName, toolName === "inspectMaterial" ? { ...args, materialId } : args);
    },
    true,
    window,
  );
  return Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const runs = yield* SilanRunStore;
    yield* service.createConversation(owner, createInput);
    const accepted = yield* service.appendUserMessage(owner, {
      ...generatingInput,
      content: "Inspect the material.",
      runRequest: { materials: [{ name: "material.txt", text }] },
    });
    assert.ok(accepted.runId);
    yield* runtime.drain("foreground");
    const run = yield* runs.get(accepted.runId);
    assert.include(run, { status: "completed", failure: null, text: "Cleaned the rows." });
    assert.equal(requests, plan.length + 1);
    // The mid-paging searchMemory result is compactable, so it leaves before
    // any page of the material still being read; after that the pages yield in
    // read order once only protected results remain.
    assert.deepEqual(
      compacted.slice(0, 2).map(({ id, tool }) => [id, tool]),
      [
        ["r3.0", "searchMemory"],
        ["r0.0", "inspectMaterial"],
      ],
    );
    const pageOrder = compacted
      .filter(({ tool }) => tool === "inspectMaterial")
      .map(({ id }) => Number(id.slice(1, id.indexOf("."))));
    assert.deepEqual(
      pageOrder,
      [...pageOrder].sort((a, b) => a - b),
    );
    // Each compacted result is recalled exactly once; a second recall and a
    // recall of a result still in context answer with short status results.
    assert.equal(results[14]?.status, "alreadyRecalled");
    assert.equal(results[15]?.status, "inContext");
    assert.notProperty(results[15] ?? {}, "text");
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});

it.effect("inspects only explicit file snapshots and same-conversation revision references", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const scratch = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "silan-materials-" }),
    );
    const directory = path.join(scratch, "workspace");
    yield* fs.makeDirectory(directory);
    const document = path.join(directory, "plan.txt");
    yield* fs.writeFileString(document, "Original east hall.");
    yield* fs.writeFileString(path.join(directory, ".env"), "secret");
    yield* fs.writeFileString(path.join(scratch, "outside.txt"), "outside");
    yield* fs.symlink(path.join(scratch, "outside.txt"), path.join(directory, "escape.txt"));
    yield* fs.symlink(scratch, path.join(directory, "parent"));
    let requestCount = 0;
    const driver = makeSilanLayer((request) => {
      requestCount += 1;
      const result = request.messages.find(({ role }) => role === "tool");
      if (result) {
        assert.include(result.content, "Original east hall.");
        assert.notInclude(result.content, directory);
        return reply("East hall.");
      }
      const materialId =
        /"materialId":"([^"]+)"/u.exec(dynamicContextText(request.messages))?.[1] ?? "";
      assert.notEqual(materialId, "");
      return Stream.fromIterable<SilanModelStreamEvent>([
        started,
        {
          type: "toolCallCompleted",
          index: 0,
          toolName: "inspectMaterial",
          toolCallId: "read",
          arguments: { materialId, limit: 512 },
        },
        { type: "completed", finishReason: "tool_calls" },
      ]);
    });
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const store = yield* SilanStore.SilanStore;
      const config = yield* ServerConfig.ServerConfig;
      yield* registerOwner();
      yield* service.createConversation(owner, createInput);
      yield* fs.writeFileString(path.join(config.stateDir, "internal.txt"), "internal");
      yield* fs.writeFileString(path.join(directory, "big.txt"), "中".repeat(12_000));
      for (const file of [
        { directory, relativePath: "../outside.txt" },
        { directory, relativePath: document },
        { directory, relativePath: "escape.txt" },
        { directory, relativePath: "parent/outside.txt" },
        { directory: path.join(directory, "parent"), relativePath: "outside.txt" },
        { directory, relativePath: ".env" },
        { directory, relativePath: "missing.txt" },
        { directory, relativePath: "big.txt" },
        { directory: "//host/share", relativePath: "plan.txt" },
        { directory: config.stateDir, relativePath: "internal.txt" },
      ]) {
        const request = { materials: [], workspaceFiles: [file] };
        const rejected = yield* service
          .appendUserMessage(owner, {
            ...generatingInput,
            runRequest: request,
          })
          .pipe(Effect.flip);
        assert.equal(rejected._tag, "SilanRunRequestError");
        if (rejected._tag === "SilanRunRequestError")
          assert.equal(rejected.reason, "invalidMaterials");
      }
      const request = { materials: [], workspaceFiles: [{ directory, relativePath: "plan.txt" }] };
      const input = { ...generatingInput, runRequest: request };
      const accepted = yield* service.appendUserMessage(owner, input);
      assert.ok(accepted.runId);
      yield* fs.remove(document);
      assert.deepEqual(yield* service.appendUserMessage(owner, input), accepted);
      yield* runtime.drain("foreground");
      const detail = yield* service.getConversation(owner, {
        conversationId: accepted.conversation.id,
        includeRuns: true,
        includeMaterialReferences: true,
      });
      const run = detail.runs?.find(({ id }) => id === accepted.runId);
      assert.equal(run?.text, "East hall.");
      assert.ok(run?.materials?.[0]);
      const { materialId, revision } = run.materials[0];
      const ref = { runId: accepted.runId, materialId, revision };
      const referenceRequest = { materials: [], materialReferences: [ref] };
      const next = {
        ...generatingInput,
        commandId: CommandId.make("reference prior snapshot"),
        expectedRevision: accepted.conversation.revision,
        runRequest: referenceRequest,
      };
      const other = yield* service.createConversation(owner, {
        commandId: CommandId.make("other"),
      });
      for (const invalid of [
        {
          ...next,
          conversationId: other.conversation.id,
          expectedRevision: other.conversation.revision,
        },
        {
          ...next,
          runRequest: { materials: [], materialReferences: [{ ...ref, revision: revision + 1 }] },
        },
      ]) {
        const rejected = yield* service.appendUserMessage(owner, invalid).pipe(Effect.flip);
        assert.equal(rejected._tag, "SilanRunRequestError");
        if (rejected._tag === "SilanRunRequestError")
          assert.equal(rejected.reason, "invalidMaterials");
      }
      const referenced = yield* service.appendUserMessage(owner, next);
      assert.ok(referenced.runId);
      yield* runtime.drain("foreground");
      assert.equal(requestCount, 4);
      yield* store.bumpScopeContextEpoch(owner);
      const rejected = yield* service
        .appendUserMessage(owner, {
          ...next,
          commandId: CommandId.make("reference revoked snapshot"),
          expectedRevision: referenced.conversation.revision,
        })
        .pipe(Effect.flip);
      assert.equal(rejected._tag, "SilanRunRequestError");
      if (rejected._tag === "SilanRunRequestError")
        assert.equal(rejected.reason, "invalidMaterials");
    }).pipe(
      Effect.provide(
        driver.pipe(
          Layer.provide(SqlitePersistence.layerMemory),
          Layer.provideMerge(ServerConfig.layerTest(directory, path.join(scratch, "state"))),
        ),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("recalls active owner context across conversations without a lexical match", () => {
  const requests: SilanModelRequest[] = [];
  const driver = makeSilanLayer((request) => {
    requests.push(request);
    return reply("Of course.");
  });
  return Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    yield* registerOwner();
    const created = yield* service.createConversation(owner, createInput);
    assert.ok(created.message);
    for (const [scopeKind, body] of [
      ["global", "Keep answers concise"],
      ["conversation", "Local context only"],
    ] as const) {
      yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make(body),
        change: {
          action: "record",
          scope:
            scopeKind === "global"
              ? { kind: "global" }
              : { kind: "conversation", conversationId: created.conversation.id },
          kind: "preference",
          body,
        },
      });
    }
    yield* registerOwner(otherOwner);
    yield* service.createConversation(otherOwner, {
      commandId: CommandId.make("follow up without terms"),
      initialMessage: { content: "Continue that thing.", runRequest: { materials: [] } },
    });
    const runtime = yield* SilanRuntime;
    yield* runtime.drain("foreground");
    const context = dynamicContextText(requests[0]?.messages);
    assert.include(context, "Keep answers concise");
    assert.notInclude(context, "Local context only");
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});

const toolReply = (toolName: string, args: SilanModelToolCall["arguments"]) =>
  Stream.fromIterable<SilanModelStreamEvent>([
    started,
    { type: "toolCallCompleted", index: 0, toolCallId: toolName, toolName, arguments: args },
    { type: "completed", finishReason: "tool_calls" },
  ]);

it.effect.each([20, 64, 65])("finishes a run after %s requested tool rounds", (rounds) => {
  let calls = 0;
  let finalRequests = 0;
  const driver = makeSilanLayer(
    (request) => {
      if (!request.tools) {
        finalRequests += 1;
        assert.include(request.messages[0]?.content, "Say plainly what you could not finish");
        assert.equal(request.messages.at(-1)?.role, "tool");
        if (rounds === 65) return toolReply("searchMemory", { query: "saved" });
        return reply("I reached the limit before I could finish.");
      }
      if (calls === rounds) return reply("I finished checking.");
      calls += 1;
      return toolReply("searchMemory", { query: `check-${calls}` });
    },
    true,
    rounds === 20 ? 2_000_000 : undefined,
  );
  return Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const { conversation } = yield* service.createConversation(owner, {
      ...createInput,
      initialMessage: { content: "Check the saved understanding.", runRequest: { materials: [] } },
    });
    yield* runtime.drain("foreground");
    const { runs } = yield* service.getConversation(owner, {
      conversationId: conversation.id,
      includeRuns: true,
    });
    const limited = rounds >= 64;
    assert.equal(calls, Math.min(rounds, 64));
    assert.equal(finalRequests, Number(limited));
    assert.include(runs?.[0], { status: "completed", failure: null });
    assert.equal(runs?.[0]?.budgetLimited, limited ? true : undefined);
    assert.equal(
      runs?.[0]?.activity?.some((entry) => entry.kind === "budget" && entry.limit === "toolRounds"),
      limited,
    );
    assert.equal(
      runs?.[0]?.text,
      rounds === 65
        ? "I reached this turn’s limit and couldn’t finish."
        : limited
          ? "I reached the limit before I could finish."
          : "I finished checking.",
    );
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});

const awaitToolMilestone = (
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

it.effect("overlaps reads and returns results in call order before executing writes serially", () =>
  Effect.gen(function* () {
    const firstRead = yield* Deferred.make<void>();
    const secondRead = yield* Deferred.make<void>();
    const firstWrite = yield* Deferred.make<void>();
    const secondWrite = yield* Deferred.make<void>();
    const releaseFirstWrite = yield* Deferred.make<void>();
    const order: string[] = [];
    const calls = [
      { toolName: "findNotes", arguments: { query: "first" } },
      { toolName: "findNotes", arguments: { query: "second" } },
      { toolName: "setConversationTitle", arguments: { title: "First", expectedRevision: 2 } },
      { toolName: "setConversationTitle", arguments: { title: "Second", expectedRevision: 3 } },
    ] as const;
    let requested = false;
    const driver = makeSilanLayer(
      (request) => {
        if (!requested) {
          requested = true;
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            ...[1, 0, 3, 2].map((index): SilanModelStreamEvent => ({
              type: "toolCallCompleted",
              index,
              toolCallId: String(index),
              ...calls[index]!,
            })),
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        assert.deepEqual(
          request.messages.flatMap((message) =>
            message.role === "tool" ? [message.toolCallId] : [],
          ),
          ["0", "1", "2", "3"],
        );
        return reply("Finished.");
      },
      true,
      undefined,
      undefined,
      (service) => ({
        ...service,
        findRunNotePages: (job, run, input) =>
          Effect.gen(function* () {
            if (input.query === "first") {
              yield* Deferred.succeed(firstRead, undefined);
              yield* Deferred.await(secondRead);
            }
            const found = yield* service.findRunNotePages(job, run, input);
            if (input.query === "second") yield* Deferred.succeed(secondRead, undefined);
            return found;
          }),
        setRunConversationTitle: (job, run, input) =>
          Effect.gen(function* () {
            order.push(input.title);
            if (input.title === "First") {
              yield* Deferred.succeed(firstWrite, undefined);
              yield* Deferred.await(releaseFirstWrite);
            } else {
              yield* Deferred.succeed(secondWrite, undefined);
            }
            return yield* service.setRunConversationTitle(job, run, input);
          }),
      }),
    );
    yield* Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const { runId } = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: {
          content: "Look up the notes and rename this conversation.",
          runRequest: { materials: [] },
        },
      });
      assert.ok(runId);
      const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
      yield* awaitToolMilestone(firstRead, worker, "first read");
      yield* awaitToolMilestone(firstWrite, worker, "first write");
      assert.isFalse(yield* Deferred.isDone(secondWrite));
      yield* Deferred.succeed(releaseFirstWrite, undefined);
      yield* Fiber.join(worker);
      assert.deepEqual(order, ["First", "Second"]);
      const runs = yield* SilanRunStore;
      assert.include(yield* runs.get(runId), { status: "completed", text: "Finished." });
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect.each(["timeout", "stop"] as const)("interrupts in-flight reads on %s", (scenario) =>
  Effect.gen(function* () {
    const reading = yield* Deferred.make<void>();
    const interrupted = yield* Deferred.make<void>();
    let requests = 0;
    const driver = makeSilanLayer(
      (request) => {
        if (++requests === 1) return toolReply("findNotes", { query: "stalled" });
        assert.include(request.messages.at(-1)?.content, "toolTimeout");
        return reply("The read timed out.");
      },
      true,
      undefined,
      undefined,
      (service) => ({
        ...service,
        findRunNotePages: () =>
          Deferred.succeed(reading, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
          ),
      }),
    );
    yield* Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const { conversation, runId } = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: { content: "Find stalled notes.", runRequest: { materials: [] } },
      });
      assert.ok(runId);
      const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
      yield* awaitToolMilestone(reading, worker, "read started");
      if (scenario === "stop") {
        yield* service.stopRun(owner, {
          conversationId: conversation.id,
          runId,
          commandId: CommandId.make("stop tool"),
        });
      } else {
        yield* TestClock.adjust("30 seconds");
      }
      yield* Deferred.await(interrupted);
      yield* Fiber.join(worker);
      const { runs } = yield* service.getConversation(owner, {
        conversationId: conversation.id,
        includeRuns: true,
      });
      if (scenario === "stop") {
        assert.equal(requests, 1);
        assert.equal(runs?.[0]?.status, "interrupted");
      } else {
        assert.equal(requests, 2);
        assert.include(runs?.[0], { status: "completed", text: "The read timed out." });
        assert.deepEqual(runs?.[0]?.activity, [
          { kind: "tool", tool: "findNotes", error: "toolTimeout", durationMs: 30_000 },
        ]);
      }
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect("publishes and replaces the run checklist on a plan revision", () =>
  Effect.gen(function* () {
    const revising = yield* Deferred.make<void>();
    const revise = yield* Deferred.make<void>();
    const initial = [
      { step: "Inspect the note", status: "in_progress" },
      { step: "Summarize", status: "pending" },
    ] as const;
    const revised = [
      { step: "Inspect the note", status: "done" },
      { step: "Draft the recap", status: "in_progress" },
    ] as const;
    let requests = 0;
    const driver = makeSilanLayer((request) => {
      switch (++requests) {
        case 1:
          return toolReply("updatePlan", { steps: initial });
        case 2:
          assert.include(request.messages.at(-1)?.content, '"updated":true');
          return Stream.fromEffect(
            Deferred.succeed(revising, undefined).pipe(Effect.andThen(Deferred.await(revise))),
          ).pipe(Stream.flatMap(() => toolReply("updatePlan", { steps: revised })));
        default:
          return reply("Plan revised.");
      }
    });
    yield* Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const { conversation } = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: {
          content: "Inspect the note, then summarize it.",
          runRequest: { materials: [] },
        },
      });
      const readRun = service.getConversation(owner, {
        conversationId: conversation.id,
        includeRuns: true,
      });
      const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
      yield* awaitToolMilestone(revising, worker, "plan revision");
      assert.deepEqual((yield* readRun).runs?.[0]?.activity, [{ kind: "plan", steps: initial }]);
      yield* Deferred.succeed(revise, undefined);
      yield* Fiber.join(worker);
      assert.deepEqual((yield* readRun).runs?.[0]?.activity, [{ kind: "plan", steps: revised }]);
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect.each(["tokens", "cost"] as const)(
  "finalizes when reported usage reaches the %s budget",
  (limit) => {
    const driver = makeSilanLayer((request) => {
      // Run usage is persisted on the run summary, never fed back into model messages.
      assert.notInclude(JSON.stringify(request.messages), '"kind":"usage"');
      return request.tools
        ? Stream.make<ReadonlyArray<SilanModelStreamEvent>>(
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "must-not-run",
              toolName: "searchMemory",
              arguments: { query: "saved" },
            },
            {
              type: "completed",
              finishReason: "tool_calls",
              usage: {
                inputTokens: limit === "tokens" ? 1_000_000 : 10,
                outputTokens: 10,
                totalTokens: limit === "tokens" ? 1_000_010 : 20,
                ...(limit === "cost" ? { costUsd: 1 } : {}),
              },
            },
          )
        : Stream.drain(Stream.fromEffect(TestClock.adjust(300))).pipe(
            Stream.concat(
              Stream.fromIterable<SilanModelStreamEvent>([
                started,
                { type: "textDelta", text: "I reached the limit before checking." },
              ]),
            ),
            Stream.concat(Stream.drain(Stream.fromEffect(TestClock.adjust(100)))),
            Stream.concat(Stream.fromIterable<SilanModelStreamEvent>([completed])),
          );
    });
    return Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const { conversation } = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: {
          content: "Check the saved understanding.",
          runRequest: { materials: [] },
        },
      });
      yield* runtime.drain("foreground");
      const { runs } = yield* service.getConversation(owner, {
        conversationId: conversation.id,
        includeRuns: true,
      });
      assert.include(runs?.[0], {
        status: "completed",
        budgetLimited: true,
        text: "I reached the limit before checking.",
      });
      assert.deepEqual(runs?.[0]?.activity, [{ kind: "budget", limit }]);
      assert.include(runs?.[0]?.usage, {
        modelCalls: 2,
        inputTokens: limit === "tokens" ? 1_000_000 : 10,
        outputTokens: 10,
        durationMs: 400,
        firstTokenMs: 300,
        ...(limit === "cost" ? { costUsd: 1 } : {}),
      });
      assert.isUndefined(runs?.[0]?.usage?.cachedInputTokens);
      if (limit === "tokens") assert.isUndefined(runs?.[0]?.usage?.costUsd);
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  },
);

it.effect("lets Silan recheck status and counts only identical writes in the current run", () => {
  const title = { expectedRevision: 1, title: "First title" };
  const statusCalls = [["checkWork", {}]] as const;
  const nonWriteCalls = [
    ["findNotes", { query: "Birch", limit: 1 }],
    ["recallToolResult", { id: "r999.0" }],
    ["updatePlan", { steps: [{ step: "Check Work", status: "done" }] }],
  ] as const;
  const calls = [
    ...statusCalls.flatMap((call) => [call, call, call]),
    ...nonWriteCalls.flatMap((call) => [call, call]),
    ["setConversationTitle", title],
    ["setConversationTitle", { expectedRevision: 1, title: "Second title" }],
    ["setConversationTitle", { title: title.title, expectedRevision: 1 }],
    ["setConversationTitle", title],
  ] as const;
  let requests = 0;
  const driver = makeSilanLayer((request) => {
    const step = requests++;
    const last = request.messages.at(-1);
    const previousTool = calls[step - 1]?.[0];
    if (previousTool === "checkWork") assert.equal(last?.content, '{"works":[]}');
    if (previousTool === "findNotes") assert.include(last?.content, '"pages":[]');
    if (previousTool === "recallToolResult")
      assert.include(last?.content, '"error":"toolResultNotFound"');
    if (previousTool === "updatePlan") assert.include(last?.content, '"updated":true');
    if (step === calls.length) {
      expect(JSON.parse(last?.content ?? "{}")).toEqual({
        error: "repeatedToolCall",
        retryable: false,
        message: "Do not retry this call. Finish your reply using completed results.",
      });
      return reply("Finished the checks.");
    }
    if (step === calls.length + 1) return toolReply("setConversationTitle", title);
    if (step === calls.length + 2) {
      assert.include(last?.content, '"error":"SilanRevisionConflictError"');
      return reply("The title has already changed.");
    }
    const [toolName, args] = calls[step]!;
    return toolReply(toolName, args);
  });
  return Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const { conversation } = yield* service.createConversation(owner, {
      ...createInput,
      initialMessage: {
        content: "Check the Work and rename this conversation.",
        runRequest: { materials: [] },
      },
    });
    yield* runtime.drain("foreground");
    const { runs } = yield* service.getConversation(owner, {
      conversationId: conversation.id,
      includeRuns: true,
    });
    assert.include(runs?.[0], { status: "completed", text: "Finished the checks." });
    expect(
      runs?.[0]?.activity?.filter(
        (entry) => entry.kind === "tool" && entry.error === "repeatedToolCall",
      ),
    ).toEqual([
      { kind: "tool", tool: "setConversationTitle", error: "repeatedToolCall", durationMs: 0 },
    ]);
    const current = yield* service.getConversation(owner, { conversationId: conversation.id });
    const next = yield* service.appendUserMessage(owner, {
      ...generatingInput,
      conversationId: conversation.id,
      expectedRevision: current.conversation.revision,
      content: "Try the title again.",
    });
    yield* runtime.drain("foreground");
    const detail = yield* service.getConversation(owner, {
      conversationId: conversation.id,
      includeRuns: true,
    });
    assert.include(
      detail.runs?.find(({ id }) => id === next.runId),
      {
        status: "completed",
        text: "The title has already changed.",
      },
    );
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});

it.effect("saves one private emotion candidate when Silan retries with paraphrases", () => {
  const quote = "I had a terrible rehearsal today.";
  const paraphrases = [
    "The rehearsal left the user discouraged.",
    "The user feels low after a rough rehearsal.",
    "The rehearsal was upsetting for the user.",
    "The user is frustrated with how rehearsal went.",
  ] as const;
  const requests: SilanModelRequest[] = [];
  const answer = "That sounds like a rough day. I'm here if you want to vent.";
  const driver = makeSilanLayer((request) => {
    requests.push(request);
    const round = requests.length;
    if (round === 1 || round === 3) return toolReply("searchMemory", { query: "rehearsal" });
    const text = paraphrases[round < 3 ? round - 2 : round - 3];
    if (!text) return reply(answer);
    return toolReply("saveMemory", {
      action: "record",
      quote,
      origin: "silanInferred",
      scope: "conversation",
      kind: "preference",
      inferenceCategory: "emotion",
      text,
    });
  });
  return Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const { conversation } = yield* service.createConversation(owner, {
      ...createInput,
      initialMessage: {
        content: `${quote} Mostly I just needed to vent.`,
        runRequest: { materials: [] },
      },
    });
    yield* runtime.drain("foreground");
    const { entries } = yield* service.listMemoryEntries(owner, {
      conversationId: conversation.id,
    });
    assert.lengthOf(entries, 1);
    const candidate = entries[0]!;
    assert.include(candidate, { status: "candidate", body: paraphrases[0] });
    const { runs } = yield* service.getConversation(owner, {
      conversationId: conversation.id,
      includeRuns: true,
    });
    assert.include(runs?.[0], { status: "completed", text: answer });
    const modelRequests = JSON.stringify(requests);
    assert.notInclude(modelRequests, candidate.id);
    for (const text of paraphrases) assert.notInclude(modelRequests, text);
    const tools = requests.slice(1).map(({ messages }) => {
      const last = messages.at(-1);
      assert.equal(last?.role, "tool");
      return JSON.parse(last!.content!);
    });
    const privateSave = {
      saved: true,
      message: "Saved privately for the user's review. Do not save it again in this conversation.",
    };
    assert.deepEqual(tools[0]?.entries, []);
    assert.deepEqual(tools[1], privateSave);
    assert.deepEqual(tools[2]?.entries, []);
    assert.deepEqual(tools[3], privateSave);
    assert.deepEqual(tools[4], privateSave);
    assert.include(tools[5], { error: "memoryWriteLimit", retryable: false });
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});

it.effect("deduplicates sensitive candidates by conversation, category and source message", () =>
  Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const unified = yield* UnifiedMemoryStore;
    const experiences = yield* SilanExperiences;
    const { conversation, message } = yield* service.createConversation(owner, createInput);
    assert.ok(message);
    const memOwner = { environmentId, ownerScope: conversation.ownerScope };
    const exp1 = yield* experiences.captureMessage(
      { ...memOwner, conversationId: conversation.id },
      message.id,
      DateTime.formatIso(yield* DateTime.now),
    );
    const source1 = {
      kind: "userMessage" as const,
      id: exp1.experienceId,
      revision: exp1.experienceRevision,
    };
    const first = yield* unified.record(memOwner, {
      scope: { kind: "conversation", conversationId: conversation.id },
      conversationId: conversation.id,
      kind: "preference",
      origin: "silanInferred",
      author: { kind: "silan" },
      inferenceCategory: "emotion",
      source: source1,
      body: "Feels discouraged.",
    });
    const duplicate = yield* unified.record(memOwner, {
      scope: { kind: "conversation", conversationId: conversation.id },
      conversationId: conversation.id,
      kind: "preference",
      origin: "silanInferred",
      author: { kind: "silan" },
      inferenceCategory: "emotion",
      source: source1,
      body: "Feels low.",
    });
    assert.deepEqual(duplicate, first);
    const ownerScopedRetry = yield* unified.record(memOwner, {
      scope: { kind: "global" },
      conversationId: conversation.id,
      kind: "preference",
      origin: "silanInferred",
      author: { kind: "silan" },
      inferenceCategory: "emotion",
      source: source1,
      body: "Feels low.",
    });
    assert.deepEqual(ownerScopedRetry, first);
    const otherCategory = yield* unified.record(memOwner, {
      scope: { kind: "conversation", conversationId: conversation.id },
      conversationId: conversation.id,
      kind: "preference",
      origin: "thirdPartyClaim",
      author: { kind: "silan" },
      source: source1,
      body: "A friend had a rough day.",
    });
    assert.equal(otherCategory.inferenceCategory, "thirdParty");
    assert.notEqual(otherCategory.id, first.id);
    const { message: nextMessage } = yield* service.appendUserMessage(owner, appendInput);
    const exp2 = yield* experiences.captureMessage(
      { ...memOwner, conversationId: conversation.id },
      nextMessage.id,
      DateTime.formatIso(yield* DateTime.now),
    );
    const next = yield* unified.record(memOwner, {
      scope: { kind: "conversation", conversationId: conversation.id },
      conversationId: conversation.id,
      kind: "preference",
      origin: "silanInferred",
      author: { kind: "silan" },
      inferenceCategory: "emotion",
      source: { kind: "userMessage", id: exp2.experienceId, revision: exp2.experienceRevision },
      body: "Feels discouraged.",
    });
    assert.notEqual(next.id, first.id);
    assert.lengthOf(
      (yield* service.listMemoryEntries(owner, { conversationId: conversation.id })).entries,
      3,
    );
  }).pipe(Effect.provide(memoryLayer)),
);

it.effect("uses the last request for a worded reply when a model round hits the run deadline", () =>
  Effect.gen(function* () {
    const startedRound = yield* Deferred.make<void>();
    const driver = makeSilanLayer((request) =>
      request.tools
        ? Stream.fromEffect(Deferred.succeed(startedRound, undefined)).pipe(
            Stream.flatMap(() => Stream.never),
          )
        : reply("I ran out of time before I could finish."),
    );
    yield* Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const { conversation } = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: {
          content: "Check the saved understanding.",
          runRequest: { materials: [] },
        },
      });
      const running = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
      yield* Deferred.await(startedRound);
      yield* TestClock.adjust("370 seconds");
      yield* Fiber.join(running);
      const { runs } = yield* service.getConversation(owner, {
        conversationId: conversation.id,
        includeRuns: true,
      });
      assert.include(runs?.[0], {
        status: "completed",
        failure: null,
        budgetLimited: true,
        text: "I ran out of time before I could finish.",
      });
      assert.deepEqual(runs?.[0]?.activity, [{ kind: "budget", limit: "wallClock" }]);
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect("guides a rejected memory revision before applying a grounded replacement", () => {
  const quote = "The rehearsal moved to Friday.";
  const content = `${quote} Revise the saved understanding so Thursday is superseded.`;
  let recorded: SilanMemoryEntry | undefined;
  let requests = 0;
  const driver = makeSilanLayer((request) => {
    assert.ok(recorded);
    requests += 1;
    const last = request.messages.at(-1);
    const target = {
      action: "revise",
      quote,
      memoryId: recorded.id,
      expectedRevision: recorded.revision,
    };
    if (requests === 1)
      return toolReply("saveMemory", {
        ...target,
        quote: "Not in the user message",
        text: "The rehearsal is on Friday.",
      });
    if (requests === 2) {
      assert.match(last?.content ?? "", /quote must be an exact excerpt/);
      return toolReply("saveMemory", {
        ...target,
        scope: "conversation",
        origin: "userStated",
        text: quote,
      });
    }
    assert.include(last?.content, '"status":"active"');
    return reply("I updated the saved rehearsal date to Friday.");
  });
  return Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const unified = yield* UnifiedMemoryStore;
    const runtime = yield* SilanRuntime;
    const { conversation, message } = yield* service.createConversation(owner, createInput);
    assert.ok(message);
    recorded = yield* unified.record(
      { environmentId, ownerScope: conversation.ownerScope },
      {
        scope: { kind: "conversation", conversationId: conversation.id },
        kind: "preference",
        origin: "userStated",
        author: { kind: "silan" },
        body: "The rehearsal is on Thursday.",
      },
    );
    assert.ok(recorded);
    yield* service.appendUserMessage(owner, { ...generatingInput, content });
    yield* runtime.drain("foreground");
    const lineage = yield* unified.listLineage(
      { environmentId, ownerScope: conversation.ownerScope },
      recorded.id,
    );
    const active = lineage.find((entry) => entry.status === "active");
    assert.ok(active);
    assert.equal(active.body, quote);
    assert.include(
      lineage.find((entry) => entry.id === recorded?.id),
      {
        status: "superseded",
        supersededBy: active.id,
      },
    );
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});

it.effect.each(["searchMemory", "listAgenda"] as const)(
  "keeps unadopted suggestions private through %s",
  (operation) => {
    const requests: SilanModelRequest[] = [];
    const driver = makeSilanLayer((request) => {
      requests.push(request);
      if (request.messages.some(({ role }) => role === "tool")) return reply("Done.");
      if (operation === "searchMemory") return toolReply("searchMemory", { query: "cedar" });
      return toolReply("listAgenda", {});
    });
    return Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const unified = yield* UnifiedMemoryStore;
      const runtime = yield* SilanRuntime;
      yield* registerOwner();
      const { conversation, message } = yield* service.createConversation(owner, createInput);
      assert.ok(message);
      const privateCandidate = yield* unified.record(
        { environmentId, ownerScope: conversation.ownerScope },
        {
          scope: { kind: "global" },
          conversationId: conversation.id,
          kind: "preference",
          origin: "silanInferred",
          author: { kind: "silan" },
          status: "candidate",
          body: "Private cedar inference",
        },
      );
      const quote = "Handle the private cedar suggestion.";
      yield* service.appendUserMessage(owner, {
        ...appendInput,
        conversationId: conversation.id,
        content: quote,
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      const result = requests[1]?.messages.find(({ role }) => role === "tool")?.content;
      assert.isString(result);
      assert.notInclude(result, privateCandidate.id);
      assert.notInclude(result, "Private cedar");
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  },
);

it.effect(
  "learns working defaults across conversations, expires them and suppresses older evidence",
  () => {
    const requests: SilanModelRequest[] = [];
    let proposal: SilanModelToolCall["arguments"] | undefined;
    const driver = makeSilanLayer((request) => {
      requests.push(request);
      if (proposal && !request.messages.some(({ role }) => role === "tool")) {
        return toolReply("proposeWorkingRule", proposal);
      }
      return reply("Here is the draft.");
    });
    return Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const unified = yield* UnifiedMemoryStore;
      const store = yield* SilanStore.SilanStore;
      const runtime = yield* SilanRuntime;
      yield* registerOwner(owner, 24 * 100);
      const key = "statusDraft.format";
      let next = 0;
      const work = Effect.fn("SilanTest.work")(function* (
        quote: string,
        value?: string,
        origin: "silanInferred" | "userStated" = "silanInferred",
      ) {
        const id = ++next;
        const { conversation, message } = yield* service.createConversation(owner, {
          commandId: CommandId.make(`rule-conversation-${id}`),
          initialMessage: { content: quote },
        });
        assert.ok(message);
        proposal = value
          ? {
              ruleKey: key,
              ruleValue: value,
              sourceMessageId: message.id,
              quote,
              origin,
            }
          : undefined;
        const first = requests.length;
        const appended = yield* service.appendUserMessage(owner, {
          commandId: CommandId.make(`rule-generation-${id}`),
          conversationId: conversation.id,
          expectedRevision: conversation.revision,
          content: origin === "userStated" ? quote : "Draft a status update.",
          runRequest: { materials: [] },
        });
        if (proposal && origin === "userStated")
          proposal = { ...proposal, sourceMessageId: appended.message.id };
        yield* runtime.drain("foreground");
        yield* runtime.drain("summary");
        return { conversation, context: dynamicContextText(requests[first]?.messages) };
      });
      const a = yield* work("Use bullets for the deployment update.", "bullets");
      const memOwner = { environmentId, ownerScope: a.conversation.ownerScope };
      const panel = () =>
        service.listMemoryEntries(owner, {
          kinds: ["workingRule"],
          includeSuppressed: true,
        });
      assert.equal(
        (yield* panel()).entries.find(
          (entry) =>
            entry.scope.kind === "conversation" && entry.scope.conversationId === a.conversation.id,
        )?.status,
        "active",
      );
      assert.notInclude((yield* work("Write a new status draft.")).context, "workingDefaults");
      yield* work("Use bullets for the deployment update.", "bullets");
      assert.notInclude((yield* work("Draft another update.")).context, "workingDefaults");
      yield* work("The migration update should be a bulleted list.", "bullets");
      yield* work("Only this time, use paragraphs for the update.", "paragraphs");
      assert.include(
        (yield* work("Write a fresh progress update.")).context,
        '"workingDefaults":[{"artifact":"statusDraft","dimension":"format","value":"bullets","basis":"inferred"}]',
      );
      yield* TestClock.adjust("30 days");
      assert.notInclude((yield* work("Write another progress update.")).context, "workingDefaults");
      yield* work("Give the launch update in bullets.", "bullets");
      yield* work("Make bullets for the rollout update.", "bullets");
      const promoted = (yield* panel()).entries.find(
        (entry) => entry.scope.kind === "global" && entry.status === "active",
      );
      assert.ok(promoted);
      yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("retract-policy"),
        change: {
          action: "retract",
          memoryId: promoted.id,
          expectedRevision: promoted.revision,
        },
      });
      yield* work("Bullets suit this infrastructure update.", "bullets");
      assert.notInclude(
        (yield* work("Prepare an unrelated progress update.")).context,
        "workingDefaults",
      );
      yield* work("The incident report should use bullets.", "bullets");
      const replacement = (yield* panel()).entries.find(
        (entry) => entry.scope.kind === "global" && entry.status === "active",
      );
      assert.ok(replacement);
      yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("block-policy"),
        change: {
          action: "block",
          memoryId: replacement.id,
          expectedRevision: replacement.revision,
        },
      });
      assert.isAbove(yield* store.readScopeContextEpoch(owner), 0);
      yield* work("Organize the next update as bullet points.", "bullets");
      yield* work("Use a list for the upgrade report.", "bullets");
      assert.notInclude(
        (yield* work("Use bullets for this status update.")).context,
        "workingDefaults",
      );
      assert.isTrue(
        (yield* panel()).suppressions?.some(
          (s) => s.scopeKind === "global" && s.ruleKey === key && s.mode === "block",
        ),
      );
      yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("unblock-policy"),
        change: {
          action: "unblock",
          scopeKind: "global",
          scopeId: "",
          ruleKey: key,
        },
      });
      yield* work("Use bullet points for the report on the outage.", "bullets");
      assert.notInclude((yield* work("Draft today's update.")).context, "workingDefaults");
      yield* work("Use a bulleted list in the final release report.", "bullets");
      const previous = (yield* panel()).entries.find(
        (entry) => entry.scope.kind === "global" && entry.status === "active",
      );
      assert.ok(previous);
      yield* work("From now on, write status updates in paragraphs.", "paragraphs", "userStated");
      const written = (yield* panel()).entries;
      const stated = written.find(
        (entry) => entry.scope.kind === "global" && entry.status === "active",
      );
      assert.equal(stated?.origin, "userStated");
      assert.isNull(stated?.expiresAt);
      const prevAfter = yield* unified.get(memOwner, previous.id);
      assert.equal(prevAfter?.supersededBy, stated?.id);
      yield* TestClock.adjust("31 days");
      assert.include(
        (yield* work("Write a status update for the release.")).context,
        '"workingDefaults":[{"artifact":"statusDraft","dimension":"format","value":"paragraphs","basis":"stated"}]',
      );
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  },
);

it.effect(
  "blocking a workingRule retracts all active entries for the same ruleKey across covered scopes and clears L0 workingDefaults",
  () =>
    Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const unified = yield* UnifiedMemoryStore;
      yield* registerOwner();

      const conv1 = yield* service.createConversation(owner, {
        commandId: CommandId.make("block-multi-conv-1"),
      });
      const conv2 = yield* service.createConversation(owner, {
        commandId: CommandId.make("block-multi-conv-2"),
      });
      const memOwner = {
        environmentId,
        ownerScope: conv1.conversation.ownerScope,
      };
      const now = "2026-12-04T00:00:00.000Z";

      const globalRule = yield* unified.record(memOwner, {
        scope: { kind: "global" },
        conversationId: conv1.conversation.id,
        kind: "workingRule",
        origin: "userStated",
        author: { kind: "silan" },
        status: "active",
        confirmed: false,
        body: "statusDraft.format = paragraphs",
        ruleKey: "statusDraft.format",
        ruleValue: "paragraphs",
        contextUse: "privateDefault",
        now,
      });
      const conv1Rule = yield* unified.record(memOwner, {
        scope: { kind: "conversation", conversationId: conv1.conversation.id },
        kind: "workingRule",
        origin: "silanInferred",
        author: { kind: "silan" },
        status: "active",
        confirmed: false,
        body: "statusDraft.format = paragraphs",
        ruleKey: "statusDraft.format",
        ruleValue: "paragraphs",
        contextUse: "onRequest",
        now,
      });
      const conv2Rule = yield* unified.record(memOwner, {
        scope: { kind: "conversation", conversationId: conv2.conversation.id },
        kind: "workingRule",
        origin: "silanInferred",
        author: { kind: "silan" },
        status: "active",
        confirmed: false,
        body: "statusDraft.format = bullets",
        ruleKey: "statusDraft.format",
        ruleValue: "bullets",
        contextUse: "onRequest",
        now,
      });
      const unrelatedRule = yield* unified.record(memOwner, {
        scope: { kind: "global" },
        conversationId: conv1.conversation.id,
        kind: "workingRule",
        origin: "userStated",
        author: { kind: "silan" },
        status: "active",
        confirmed: false,
        body: "reply.format = bullets",
        ruleKey: "reply.format",
        ruleValue: "bullets",
        contextUse: "privateDefault",
        now,
      });

      yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("block-multi-rule"),
        change: {
          action: "block",
          memoryId: globalRule.id,
          expectedRevision: globalRule.revision,
        },
      });

      const activeRules = (yield* unified.list(memOwner, {
        kinds: ["workingRule"],
        statuses: ["active"],
        limit: 50,
      })).entries;
      assert.deepStrictEqual(
        activeRules.filter((entry) => entry.ruleKey === "statusDraft.format"),
        [],
      );
      assert.deepStrictEqual(
        activeRules.map((entry) => entry.id),
        [unrelatedRule.id],
      );
      assert.equal((yield* unified.get(memOwner, conv1Rule.id))?.status, "retracted");
      assert.equal((yield* unified.get(memOwner, conv2Rule.id))?.status, "retracted");

      for (const conversationId of [conv1.conversation.id, conv2.conversation.id]) {
        const disclosure = yield* unified.loadDisclosureContext(memOwner, {
          conversationId,
          now,
        });
        assert.isFalse(
          disclosure.workingDefaults.some(
            (item) => item.artifact === "statusDraft" && item.dimension === "format",
          ),
        );
        assert.isTrue(
          disclosure.workingDefaults.some(
            (item) => item.artifact === "reply" && item.dimension === "format",
          ),
        );
      }
    }).pipe(Effect.provide(memoryLayer.pipe(Layer.provide(SqlitePersistence.layerMemory)))),
);

const isNoteMutation = Schema.is(SilanMutateNotesInput);
const decodeNoteMutation = Schema.decodeUnknownSync(SilanMutateNotesInput);
const encodeNotePage = Schema.encodeSync(SilanGetNoteResult);
const decodeMarkdownExport = Schema.decodeUnknownEffect(SilanExportNoteMarkdownResult);

const notesRpc = Effect.fn("SilanTest.notesRpc")(function* (caller: AuthenticatedSession) {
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

const workLayer = memoryLayer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "silan-work-" })),
  Layer.provideMerge(NodeServices.layer),
);

const prepareWork = Effect.fn("SilanTest.prepareWork")(function* (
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

it.effect("binds Work approval to the owner, environment, work, category and parameters", () =>
  Effect.gen(function* () {
    const { service, policy, authorize, approval, approved, propose, result } =
      yield* prepareWork();
    const fs = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    assert.isFalse(yield* fs.exists(path.join(config.baseDir, "silan", "work")));
    expect(yield* policy.grant(authorize, approval.workId, "read").pipe(Effect.flip)).toMatchObject(
      {
        reason: "notApproved",
      },
    );
    const guest = { ...owner, scopes: [AuthOrchestrationReadScope] };
    const peer = { ...owner, peerLink: true as const };
    const mcp = { ...owner, subject: "mcp-client" };
    for (const caller of [guest, peer, mcp]) {
      const request = { conversationId: approval.conversationId };
      const denied = yield* Effect.all([
        Effect.flip(service.approveWork(caller, approval)),
        Effect.flip(service.revokeWork(caller, approval)),
        Effect.flip(service.listWork(caller, request)),
      ]);
      assert.deepEqual(
        denied.map(({ _tag }) => _tag),
        Array(3).fill("SilanAccessDeniedError"),
      );
    }
    assert.deepEqual((yield* propose("proposal")).result, result);
    const denied = (yield* propose("denial")).result.work;
    const denial = { ...approval, workId: denied.id, commandId: CommandId.make("deny") };
    assert.equal((yield* service.revokeWork(owner, denial)).work.status, "revoked");
    expect(
      yield* service
        .approveWork(owner, { ...denial, commandId: approval.commandId })
        .pipe(Effect.flip),
    ).toMatchObject({
      reason: "revisionConflict",
    });

    const { work, action, grant } = yield* approved();
    assert.deepEqual((yield* service.approveWork(owner, approval)).work, work);
    const actor = yield* authorize;
    for (const other of [
      { ...actor, environmentId: EnvironmentId.make("different") },
      { ...actor, principalId: SilanPrincipalId.make("different") },
    ]) {
      assert.isTrue(
        Exit.isFailure(yield* Effect.exit(policy.check(Effect.succeed(other), grant, action))),
      );
    }
    const another = (yield* propose("another")).result.work;
    yield* service.approveWork(owner, {
      ...approval,
      workId: another.id,
      commandId: CommandId.make("approve-another"),
    });
    expect(
      yield* policy.check(authorize, grant, { ...action, workId: another.id }).pipe(Effect.flip),
    ).toMatchObject({
      reason: "denied",
    });
    expect(
      yield* policy.check(authorize, grant, { ...action, category: "write" }).pipe(Effect.flip),
    ).toMatchObject({
      reason: "denied",
    });
    for (const parameters of [
      { ...action.parameters, goal: "Send the data elsewhere" },
      { ...action.parameters, cwd: "/other" },
    ]) {
      expect(
        yield* policy.check(authorize, grant, { ...action, parameters }).pipe(Effect.flip),
      ).toMatchObject({
        reason: "parametersChanged",
      });
    }
  }).pipe(Effect.provide(workLayer)),
);

it.effect("copies only bounded, explicitly pinned material and Notes exports on approval", () =>
  Effect.gen(function* () {
    const { policy, authorize, proposal, approved, source, material } = yield* prepareWork(true);
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const input of [
      { ...proposal, materialIds: ["../../secret"] },
      { ...proposal, budget: 9 },
      { ...proposal, expiresInMinutes: 61 },
    ]) {
      assert.isTrue(
        Exit.isFailure(
          yield* Effect.exit(policy.propose(authorize, source, CommandId.make("invalid"), input)),
        ),
      );
    }
    const { work } = yield* approved();
    assert.deepEqual(
      work.inputs.map(({ source }) => source.kind),
      ["material", "note"],
    );
    assert.equal(
      yield* fs.readFileString(path.join(work.resource.directory, "inputs/1.txt")),
      material.text,
    );
    assert.include(
      yield* fs.readFileString(path.join(work.resource.directory, "inputs/2.md")),
      "Meeting notes for the summary.",
    );
  }).pipe(Effect.provide(workLayer)),
);

it.effect("rejects directory escapes and only narrows issued Work grants", () =>
  Effect.gen(function* () {
    const { policy, authorize, approved } = yield* prepareWork();
    const { action, grant } = yield* approved();
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const outside = yield* fs.realPath(config.baseDir);
    const link = path.join(action.directory, "link");
    const subdirectory = path.join(action.directory, "child");
    yield* fs.symlink(outside, link);
    yield* fs.makeDirectory(subdirectory);
    for (const directory of [
      outside,
      link,
      action.directory + "/../" + path.basename(action.directory),
    ]) {
      expect(
        yield* policy.check(authorize, grant, { ...action, directory }).pipe(Effect.flip),
      ).toMatchObject({
        reason: "invalidScope",
      });
    }
    const child = yield* policy.narrow(grant, {
      ...grant,
      resource: { ...grant.resource, directory: subdirectory },
      budget: 1,
      expiresAt: DateTime.formatIso(DateTime.add(yield* DateTime.now, { minutes: 1 })),
    });
    for (const widened of [
      { ...child, resource: grant.resource },
      { ...child, category: "write" as const },
      { ...child, budget: 2 },
      { ...child, expiresAt: grant.expiresAt },
    ]) {
      expect(yield* policy.narrow(child, widened).pipe(Effect.flip)).toMatchObject({
        reason: "invalidScope",
      });
    }
    const scoped = { ...action, directory: subdirectory };
    yield* policy.check(authorize, child, scoped);
    expect(
      yield* policy
        .check(authorize, { ...child, resource: grant.resource }, action)
        .pipe(Effect.flip),
    ).toMatchObject({ reason: "denied" });
    const reserved = yield* policy.claim(authorize, child, scoped);
    expect(yield* policy.claim(authorize, child, scoped).pipe(Effect.flip)).toMatchObject({
      reason: "budgetExhausted",
    });
    const complete = policy.commitResult(
      authorize,
      grant.workId,
      reserved.id,
      Effect.succeed("ok"),
    );
    assert.equal((yield* complete).work.status, "completed");
    expect(yield* Effect.flip(complete)).toMatchObject({ reason: "notApproved" });
  }).pipe(Effect.provide(workLayer)),
);

it.effect("checks expiry and budget again when Work reaches execution", () =>
  Effect.gen(function* () {
    const { service, policy, authorize, approval, approved } = yield* prepareWork();
    const { action, grant } = yield* approved();
    yield* policy.check(authorize, grant, action);
    const claimed = yield* Effect.all(
      Array.from({ length: 3 }, () => policy.claim(authorize, grant, action).pipe(Effect.result)),
      { concurrency: "unbounded" },
    );
    assert.lengthOf(
      claimed.filter((result) => result._tag === "Success"),
      2,
    );
    expect(claimed.find((result) => result._tag === "Failure")).toMatchObject({
      failure: { reason: "budgetExhausted" },
    });
    yield* TestClock.adjust("5 minutes");
    expect(yield* policy.claim(authorize, grant, action).pipe(Effect.flip)).toMatchObject({
      reason: "expired",
    });
    assert.equal((yield* service.listWork(owner, approval)).works[0]?.status, "expired");
  }).pipe(Effect.provide(workLayer)),
);

it.effect("revokes queued Work and fences late results", () =>
  Effect.gen(function* () {
    const { service, policy, authorize, approval, approved } = yield* prepareWork();
    const { work, action, grant } = yield* approved();
    const { id } = yield* policy.claim(authorize, grant, action);
    const queued = policy.claim(authorize, grant, action);
    const ready = yield* Deferred.make<void>();
    const resultArrived = yield* Deferred.make<void>();
    const late = yield* Effect.gen(function* () {
      yield* Deferred.succeed(ready, undefined);
      yield* Deferred.await(resultArrived);
      return yield* policy.commitResult(
        authorize,
        work.id,
        id,
        Effect.die("Late result was committed"),
      );
    }).pipe(Effect.result, Effect.forkScoped);
    yield* Deferred.await(ready);
    const revoked = yield* service.revokeWork(owner, {
      ...approval,
      expectedRevision: work.revision,
      commandId: CommandId.make("revoke"),
    });
    assert.equal(revoked.work.status, "revoked");
    expect(yield* Effect.flip(queued)).toMatchObject({ reason: "notApproved" });
    yield* Deferred.succeed(resultArrived, undefined);
    expect(yield* Fiber.join(late)).toMatchObject({ failure: { reason: "notApproved" } });
  }).pipe(Effect.provide(workLayer)),
);

// Real Git keeps the coding-CLI launch path honest: sandbox and mountedFolder
// Work no longer create a synthetic `silan-work:` project, so delegated runs
// need a genuine worktree target.
const initWorkRepo = (dir: string, files: Record<string, string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const processRunner = yield* ProcessRunner.ProcessRunner;
    const runGit = (args: ReadonlyArray<string>) =>
      processRunner.run({
        command: "git",
        args: [
          "-C",
          dir,
          "-c",
          "user.name=Silan Test",
          "-c",
          "user.email=test@silan.local",
          ...args,
        ],
      });
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* runGit(["init", "-b", "main"]);
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(dir, rel);
      yield* fs.makeDirectory(path.dirname(full), { recursive: true });
      yield* fs.writeFileString(full, content);
    }
    yield* runGit(["add", "-A"]);
    yield* runGit(["commit", "-m", "initial commit"]);
    return (yield* runGit(["rev-parse", "HEAD"])).stdout.trim();
  }).pipe(Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer))));

const delegationFixture = Effect.fn("SilanTest.delegationFixture")(function* (
  stream?: SilanModelBinding["stream"],
  beforeRealPath?: (path: string) => Effect.Effect<void>,
  home?: string,
  projectOptions?: {
    readonly existingTitle?: string;
    readonly failUpdate?: boolean;
  },
) {
  const { fs, path } = yield* Effect.all({ fs: FileSystem.FileSystem, path: Path.Path }).pipe(
    Effect.provide(NodeServices.layer),
  );
  const repoBase = yield* fs.makeTempDirectoryScoped({ prefix: "silan-work-repo-" });
  const repoDir = path.join(repoBase, "repo");
  yield* initWorkRepo(repoDir, {
    "README.md": "# Work repo\n",
    "src/index.ts": "export const marker = 1;\n",
  });
  const launches: ThreadLaunchInput[] = [];
  const interrupts: CommandId[] = [];
  const projectBootstraps: ProjectBootstrapInput[] = [];
  const projectUpdates: ProjectUpdateInput[] = [];
  const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
  const eventReads = yield* Queue.unbounded<number>();
  const changes = yield* Queue.unbounded<SilanWork>();
  const subscribed = yield* Deferred.make<void>();
  const stopped = yield* Deferred.make<void>();
  const provider = (driver: string): ProviderAdapterV2["Service"] => ({
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    getCapabilities: () => Effect.die("The launch fixture does not open a provider"),
    planSelectionTransition: () => Effect.die("The launch fixture does not switch providers"),
    openSession: () => Effect.die("The launch fixture does not open a provider"),
  });
  const projectId = ProjectId.make("silan-work-project");
  const now = yield* DateTime.now;
  const workProject: Project = {
    id: projectId,
    title: "Work repo",
    workspaceRoot: repoDir,
    repositoryIdentity: null,
    faviconPath: null,
    defaultModelSelection: null,
    defaultThreadEnvMode: "local",
    autoPull: false,
    projectIcon: null,
    scripts: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: DateTime.formatIso(now),
    updatedAt: DateTime.formatIso(now),
    deletedAt: null,
  };
  const projectTarget = { projectId, workspaceRoot: repoDir };
  const configLayer = ServerConfig.layerTest(
    process.cwd(),
    home ?? { prefix: "silan-delegation-" },
  );
  const runId = RunId.make("work-run");
  const nodeId = NodeId.make("work-node");
  const messageId = MessageId.make("work-message");
  let projection: OrchestrationV2ThreadProjection | undefined;
  const deps = Layer.mergeAll(
    layerFromAdapters([
      provider("codex"),
      provider("claudeAgent"),
      provider("cursor"),
      provider("acpRegistry"),
      provider("fx"),
    ]),
    // `provide` keeps NodeServices/NodeCrypto internal to the driver: exporting
    // them from `deps` would shadow the wrapped FileSystem the layer installs.
    GitVcsDriver.layer.pipe(
      Layer.provide(VcsProcess.layer),
      Layer.provide(NodeServices.layer),
      Layer.provide(NodeCrypto.layer),
      Layer.provide(configLayer),
    ),
    Layer.mock(CheckpointStore)({ hasCheckpointRef: () => Effect.succeed(true) }),
    Layer.mock(ProjectService)({
      snapshot: Effect.succeed({
        projects: [workProject],
        updatedAt: DateTime.formatIso(now),
      }),
      getById: (id) => Effect.succeed(id === projectId ? Option.some(workProject) : Option.none()),
      bootstrap: (input) =>
        Effect.sync(() => {
          projectBootstraps.push(input);
          return {
            project: {
              id: projectId,
              title: projectOptions?.existingTitle ?? input.title,
              workspaceRoot: input.workspaceRoot,
              defaultModelSelection: null,
              scripts: [],
              createdAt: DateTime.formatIso(now),
              updatedAt: DateTime.formatIso(now),
              deletedAt: null,
            },
            created: projectOptions?.existingTitle === undefined,
          };
        }),
      update: (input) =>
        Effect.suspend(() => {
          projectUpdates.push(input);
          return projectOptions?.failUpdate
            ? Effect.fail(new ProjectNotFoundError({ projectId: input.projectId }))
            : Effect.succeed({
                id: input.projectId,
                title: input.title ?? "",
                workspaceRoot: "",
                defaultModelSelection: null,
                scripts: [],
                createdAt: DateTime.formatIso(now),
                updatedAt: DateTime.formatIso(now),
                deletedAt: null,
              });
        }),
    }),
    Layer.mock(ThreadLaunchService)({
      launch: Effect.fn("SilanTest.launch")((input) =>
        Effect.sync(() => {
          launches.push(input);
          const threadId = input.threadId!;
          const run: OrchestrationV2Run = {
            id: runId,
            threadId,
            ordinal: 1,
            modelSelection: input.modelSelection,
            providerInstanceId: input.modelSelection.instanceId,
            providerThreadId: null,
            userMessageId: messageId,
            rootNodeId: nodeId,
            activeAttemptId: null,
            status: "preparing",
            requestedAt: now,
            startedAt: null,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          };
          projection = {
            ...emptyProjection({
              id: EventId.make("work-created"),
              type: "thread.created",
              threadId,
              occurredAt: now,
              payload: {
                id: threadId,
                projectId,
                title: input.title,
                modelSelection: input.modelSelection,
                providerInstanceId: input.modelSelection.instanceId,
                runtimeMode: input.runtimeMode,
                interactionMode: input.interactionMode,
                activeProviderThreadId: null,
                branch: null,
                worktreePath:
                  input.workspaceStrategy.type === "existing_worktree"
                    ? input.workspaceStrategy.worktreePath
                    : null,
                createdBy: input.createdBy,
                creationSource: input.creationSource,
                createdAt: now,
                updatedAt: now,
                settledOverride: null,
                settledAt: null,
                lastVisitedAt: null,
                archivedAt: null,
                deletedAt: null,
                forkedFrom: null,
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: threadId,
                },
              },
            }),
            runs: [run],
          };
          return { threadId, projection, resumed: false };
        }),
      ),
    }),
    Layer.mock(OrchestratorV2)({
      streamStoredEventsFrom: () =>
        Stream.unwrap(
          Deferred.succeed(subscribed, undefined).pipe(Effect.as(Stream.fromQueue(events))),
        ).pipe(
          Stream.tap(({ sequence }) => Queue.offer(eventReads, sequence)),
          Stream.ensuring(Deferred.succeed(stopped, undefined)),
        ),
      getThreadRecords: (threadId) =>
        Effect.suspend(() =>
          projection
            ? Effect.succeed(projection)
            : Effect.fail(
                new OrchestratorProjectionError({
                  threadId,
                  cause: new ProjectionStoreThreadNotFoundError({ threadId }),
                }),
              ),
        ),
      dispatch: (command) =>
        Effect.sync(() => {
          if (command.type === "run.interrupt") interrupts.push(command.commandId);
          return { sequence: 0, storedEvents: [] };
        }),
    }),
  );
  const layer = Silan.layerServicesWithDelegation.pipe(
    Layer.provide(deps),
    Layer.provide(
      Layer.succeed(SilanModelDriver, {
        binding: stream
          ? Effect.succeed({ selection: binding.selection, stream })
          : Effect.fail(new SilanModelError({ reason: "unconfigured" })),
      }),
    ),
    Layer.provide(Layer.merge(identity, NodeCrypto.layer)),
    Layer.provideMerge(
      home
        ? SqlitePersistence.layerFromPath(path.join(home, "silan.sqlite"))
        : SqlitePersistence.layerMemory,
    ),
    Layer.provide(configLayer),
    Layer.provide(
      Layer.succeed(
        FileSystem.FileSystem,
        beforeRealPath
          ? {
              ...fs,
              realPath: (path) => beforeRealPath(path).pipe(Effect.andThen(fs.realPath(path))),
            }
          : fs,
      ),
    ),
    Layer.provideMerge(NodeServices.layer),
  );
  const prepare = Effect.fn("SilanTest.prepareDelegation")(function* (
    _withMatter = false,
    acceptance?: SilanWorkProposal["acceptance"],
    sandbox = false,
  ) {
    const fixture = yield* prepareWork(
      false,
      ["read", "write"],
      acceptance,
      sandbox ? undefined : projectTarget,
    );
    const { work } = yield* fixture.approved();
    const service = yield* SilanDelegationService;
    const request = {
      ...fixture.approval,
      expectedRevision: work.revision,
      commandId: CommandId.make("start-work"),
      model: "test-model",
      instanceId: ProviderInstanceId.make("codex"),
    };
    const start = (input: typeof request & { readonly repairNote?: string } = request) =>
      service.start(fixture.authorize, input, (work) =>
        // projectWorktree launches publish setupStatus snapshots while the
        // delegation is still starting; those aren't Work lifecycle changes.
        work.delegation?.status === "starting" &&
        work.delegation.progress?.setupStatus !== undefined
          ? Effect.void
          : Queue.offer(changes, work).pipe(Effect.asVoid),
      );
    const check = () => service.check(fixture.authorize, request);
    return { ...fixture, service, request, start, check, work };
  });
  function project(status: OrchestrationV2Run["status"], finishedProviderTurn = false) {
    const current = projection!;
    const attempt = RunAttemptId.make("work-provider-attempt");
    const run = {
      ...current.runs[0]!,
      status,
      startedAt: now,
      completedAt: status === "completed" ? now : null,
      ...(finishedProviderTurn ? { activeAttemptId: attempt } : {}),
    };
    projection = {
      ...current,
      runs: [run],
      ...(finishedProviderTurn
        ? {
            providerTurns: [
              {
                id: ProviderTurnId.make("work-provider-turn"),
                providerThreadId: ProviderThreadId.make("work-provider-thread"),
                runAttemptId: attempt,
                nodeId,
                ordinal: 1,
                nativeTurnRef: null,
                status: "completed",
                startedAt: now,
                completedAt: now,
              },
            ],
          }
        : {}),
    };
    return run;
  }
  const event = Effect.fn("SilanTest.providerEvent")(function* (
    sequence: number,
    status: OrchestrationV2Run["status"],
  ) {
    const run = project(status);
    yield* Queue.offer(events, {
      sequence,
      commandId: null,
      event: {
        id: EventId.make(`work-run-${sequence}`),
        occurredAt: now,
        runId,
        threadId: run.threadId,
        type: "run.updated",
        payload: run,
      },
    });
  });
  const turnItem = Effect.fn("SilanTest.turnItem")(function* (
    sequence: number,
    item: Record<string, unknown>,
  ) {
    const current = projection!;
    yield* Queue.offer(events, {
      sequence,
      commandId: null,
      event: {
        id: EventId.make(`work-item-${sequence}`),
        occurredAt: now,
        runId,
        threadId: current.thread.id,
        type: "turn-item.updated",
        payload: { runId, ...item } as never,
      },
    });
  });
  const clarify = Effect.fn("SilanTest.requestClarification")(function* (
    sequence: number,
    status: "pending" | "resolved",
  ) {
    const current = projection!;
    const id = RuntimeRequestId.make("question");
    yield* Queue.offer(events, {
      sequence,
      commandId: null,
      event: {
        id: EventId.make(`work-clarification-${sequence}`),
        occurredAt: now,
        runId,
        threadId: current.thread.id,
        type: "runtime-request.updated",
        payload: {
          id,
          nodeId,
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "user_input",
          status,
          createdAt: now,
          resolvedAt: status === "resolved" ? now : null,
          responseCapability: { type: "message" },
        },
      },
    });
  });
  return {
    layer,
    launches,
    interrupts,
    projectBootstraps,
    projectUpdates,
    changes,
    subscribed,
    stopped,
    prepare,
    projectTarget,
    event,
    project,
    turnItems: (items: ReadonlyArray<Record<string, unknown>>) => {
      const current = projection!;
      projection = { ...current, turnItems: [...items] as never };
    },
    removeThread: () => {
      projection = undefined;
    },
    eventReads,
    turnItem,
    clarify,
    fs,
    path,
  };
});

it.live.each(["finished", "finished provider-turn", "running", "missing", "cancelled"] as const)(
  "reconciles a %s delegated attempt without relaunching it",
  (status) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "silan-work-restart-" });
      let args: SilanModelToolCall["arguments"] | undefined;
      const stream: SilanModelBinding["stream"] = (request) => {
        const last = request.messages.at(-1);
        if (last?.role === "tool") {
          expect(JSON.parse(last.content)).toMatchObject({ recovery: "unknown" });
          return reply("The Work outcome still needs checking.");
        }
        assert.include(
          dynamicContextText(request.messages),
          '"recoveredActions":{"committed":0,"retried":0,"unknown":1',
        );
        return toolReply("startWork", args!);
      };
      const harness = yield* delegationFixture(
        status === "missing" ? stream : undefined,
        undefined,
        directory,
      );
      const { workOwner, request, work, source } = yield* Effect.gen(function* () {
        const { start, authorize, request, work, service, source } = yield* harness.prepare();
        if (status === "missing") {
          const silan = yield* SilanService.SilanService;
          const outbox = yield* SilanOutbox;
          const runs = yield* SilanRunStore;
          const control = yield* SilanRunControl;
          const job = yield* outbox.claim("foreground");
          assert.ok(job);
          assert.equal(job.runId, source.id);
          assert.isTrue(yield* runs.start(job.runId, job.lease));
          const run = yield* runs.get(job.runId);
          assert.ok(run);
          const { commandId, workId, expectedRevision, instanceId, model } = request;
          args = { workId, expectedRevision, instanceId, model };
          yield* control.prepareAction(job, run, {
            commandId,
            tool: "startWork",
            arguments: args,
            target: [workId],
            expectedRevision,
          });
          yield* control.startAction(job, run, commandId);
          yield* silan
            .startRunWork(job, run, commandId, { workId, expectedRevision, instanceId, model })
            .pipe(Effect.provideService(SilanJournalCommand, { job, commandId }));
        } else yield* start();
        if (status === "finished") {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`UPDATE silan_work_delegations SET delegation_json = json_remove(delegation_json, '$.runId')`;
        }
        if (status === "cancelled")
          yield* service.cancel(authorize, {
            ...request,
            commandId: CommandId.make("cancel before restart"),
            attempt: 1,
          });
        // The deferred follower is only scheduled at fork; awaiting its subscription keeps the
        // scope open until `ensuring` is installed, so closing the scope always fires `stopped`.
        yield* Deferred.await(harness.subscribed);
        return { workOwner: yield* authorize, request, work, source };
      }).pipe(Effect.provide(harness.layer), Effect.scoped);
      yield* Deferred.await(harness.stopped);
      if (status === "missing") harness.removeThread();
      else if (status === "finished provider-turn") harness.project("cancelled", true);
      else harness.project(status === "finished" ? "completed" : "running");

      yield* Effect.gen(function* () {
        const runtime = yield* SilanRuntime;
        const service = yield* SilanService.SilanService;
        const sql = yield* SqlClient.SqlClient;
        const store = yield* SilanStore.SilanStore;
        yield* runtime.recover;
        yield* runtime.recover;
        const delegation = yield* SilanDelegationService;
        const check = () => delegation.check(Effect.succeed(workOwner), request);
        if (status === "running") {
          assert.equal((yield* check()).delegation?.status, "running");
          const afterSequence = (yield* store.readScopeStreamPosition(owner)).sequence;
          yield* harness.event(5, "completed");
          const [finished] = yield* service
            .subscribe(owner, {
              includeWork: true,
              afterSequence,
            })
            .pipe(
              // A replay gap yields a reset snapshot instead of the event; clients refetch on reset.
              Stream.filter(
                (event) =>
                  (event.type === "workChanged" && event.conversationId === work.conversationId) ||
                  (event.type === "snapshot" && event.reset),
              ),
              Stream.take(1),
              Stream.runCollect,
            );
          assert.ok(finished);
        }
        const executed =
          status === "finished" || status === "finished provider-turn" || status === "running";
        assert.equal(
          (yield* check()).delegation?.status,
          executed ? "executed" : "needsVerification",
        );
        assert.lengthOf(yield* sql`SELECT work_id FROM silan_work_experiences`, Number(executed));
        if (!executed) {
          expect(
            yield* delegation
              .start(
                Effect.succeed(workOwner),
                {
                  ...request,
                  commandId: CommandId.make("try unknown work again"),
                },
                () => Effect.void,
              )
              .pipe(Effect.flip),
          ).toMatchObject({ reason: "invalidResultState" });
          assert.lengthOf(yield* sql`SELECT id FROM silan_work_claims`, 0);
        }
        if (status === "missing") {
          const reopened = yield* service.getConversation(owner, {
            conversationId: work.conversationId,
            includeRuns: true,
          });
          expect(reopened.runs?.[0]).toMatchObject({
            recovered: { committed: 0, retried: 0, unknown: 1 },
          });
          yield* runtime.drain("foreground");
          const continued = yield* service.appendUserMessage(owner, {
            commandId: CommandId.make("continue after uncertain Work"),
            conversationId: work.conversationId,
            expectedRevision: reopened.conversation.revision,
            continueFromRunId: source.id,
          });
          assert.isTrue(yield* runtime.executeOne("foreground"));
          const runs = yield* SilanRunStore;
          expect(yield* runs.get(continued.runId!)).toMatchObject({ status: "completed" });
        }
        assert.lengthOf(harness.launches, 1);
        assert.lengthOf(harness.interrupts, Number(status === "cancelled"));
      }).pipe(Effect.provide(harness.layer), Effect.scoped);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("starts approved Work once and continues its coordinator after completion", () =>
  Effect.gen(function* () {
    const continued = yield* Deferred.make<void>();
    const harness = yield* delegationFixture((request) =>
      dynamicContextText(request.messages).includes("work_completed")
        ? Stream.fromEffect(Deferred.succeed(continued, undefined)).pipe(
            Stream.flatMap(() => reply("Work completed.")),
          )
        : reply("Ready."),
    );
    yield* Effect.gen(function* () {
      const { service, approval, source } = yield* prepareWork(
        false,
        ["read", "write"],
        undefined,
        harness.projectTarget,
      );
      const runtime = yield* SilanRuntime;
      const sql = yield* SqlClient.SqlClient;
      yield* runtime.drain("foreground");
      const { startImmediately: _manual, ...input } = approval;
      const request = {
        ...input,
        instanceId: ProviderInstanceId.make("codex"),
        model: "test-model",
      };
      const started = yield* service.approveWork(owner, request);
      expect(started.startStatus).toBe("started");
      expect(started.work.delegation?.runId).toBeDefined();
      expect((yield* service.approveWork(owner, request)).startStatus).toBe("started");
      expect(harness.launches).toHaveLength(1);
      yield* runtime.work("foreground").pipe(Effect.forkScoped);
      yield* harness.event(1, "completed");
      yield* Deferred.await(continued);
      expect(
        yield* sql`
        SELECT e.kind, r.origin FROM silan_coordinator_events e
        JOIN silan_runs r ON r.run_id = e.claimed_by_run_id
        WHERE e.work_id = ${started.work.id} AND e.kind = 'work_completed'
      `,
      ).toEqual([{ kind: "work_completed", origin: "coordinator_continuation" }]);
      expect(source.id).toBe(started.work.delegation?.sourceRunId);
    }).pipe(Effect.provide(harness.layer), Effect.scoped);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("launches an approved Work when a running Work releases the configured slot", () =>
  Effect.gen(function* () {
    const harness = yield* delegationFixture();
    yield* Effect.gen(function* () {
      const { request, propose, start } = yield* harness.prepare();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const { result } = yield* propose("pending second work");
      yield* start();
      yield* Queue.take(harness.changes);
      const approve = {
        conversationId: request.conversationId,
        workId: result.work.id,
        expectedRevision: result.work.revision,
        commandId: CommandId.make("approve and queue second work"),
        instanceId: request.instanceId,
        model: request.model,
      };
      const ready = yield* Deferred.make<void>();
      const changes = yield* Queue.unbounded<number>();
      yield* service.subscribe(owner, { includeWork: true }).pipe(
        Stream.runForEach((event) =>
          event.type === "snapshot"
            ? Deferred.succeed(ready, undefined)
            : event.type === "workChanged" && event.conversationId === request.conversationId
              ? Queue.offer(changes, event.sequence)
              : Effect.void,
        ),
        Effect.forkScoped,
      );
      yield* Deferred.await(ready);
      const queued = yield* service.approveWork(owner, approve);
      const queuedSequence = yield* Queue.take(changes);
      expect(queued.startStatus).toBe("queued_to_start");
      expect(queued.work.approval?.autoStart?.status).toBe("queued_to_start");
      expect(harness.launches).toHaveLength(1);
      yield* harness.event(1, "completed");
      expect((yield* Queue.take(harness.changes)).delegation?.status).toBe("executed");
      yield* runtime.drain("foreground");
      expect(harness.launches).toHaveLength(2);
      expect(yield* Queue.take(changes)).toBeGreaterThan(queuedSequence);
      const { works } = yield* service.listWork(owner, { conversationId: request.conversationId });
      expect(works.find(({ id }) => id === result.work.id)?.delegation?.runId).toBeDefined();
      expect((yield* service.approveWork(owner, approve)).work.delegation?.runId).toBeDefined();
    }).pipe(
      Effect.provide(
        harness.layer.pipe(
          Layer.provide(
            ServerSettings.ServerSettingsService.layerTest({
              silanDelegation: {
                approval: "silan",
                askBefore: [],
                maxAttempts: 3,
                maxMinutes: 30,
                maxConcurrent: 1,
              },
            }),
          ),
        ),
      ),
      Effect.scoped,
    );
  }),
);

it.live("reserves foreground capacity while the background Work verification slot is busy", () =>
  Effect.gen(function* () {
    const checking = yield* Deferred.make<boolean>();
    const release = yield* Deferred.make<void>();
    const otherRequest = yield* Deferred.make<void>();
    const eventChecking = yield* Deferred.make<boolean>();
    const releaseEvent = yield* Deferred.make<void>();
    const duringEventRequest = yield* Deferred.make<void>();
    let hold: { path: string; checking: typeof checking; release: typeof release } | undefined;
    let transactionService: SqlClient.SqlClient["transactionService"];
    let verifyArguments: SilanModelToolCall["arguments"] | undefined;
    const harness = yield* delegationFixture(
      (request) => {
        const input = request.messages.at(-1)?.content;
        if (input === "Check the work" && verifyArguments) {
          return Stream.make<SilanModelStreamEvent[]>(
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "verify",
              toolName: "verifyWork",
              arguments: verifyArguments,
            },
            { type: "completed", finishReason: "tool_calls" },
          );
        }
        if (input === "Hold a foreground slot") return Stream.fromEffect(Effect.never);
        if (input === "Independent conversation") {
          return Stream.fromEffect(Deferred.succeed(otherRequest, undefined)).pipe(
            Stream.flatMap(() => reply("Independent reply")),
          );
        }
        if (input === "Conversation during Work event") {
          return Stream.fromEffect(Deferred.succeed(duringEventRequest, undefined)).pipe(
            Stream.flatMap(() => reply("Reply during Work event")),
          );
        }
        return reply("Done");
      },
      (path) =>
        Effect.suspend(() => {
          if (path !== hold?.path) return Effect.void;
          const { checking, release } = hold;
          hold = undefined;
          return Effect.serviceOption(transactionService).pipe(
            Effect.flatMap((transaction) => Deferred.succeed(checking, Option.isNone(transaction))),
            Effect.andThen(Deferred.await(release)),
          );
        }),
    );
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      transactionService = (yield* SqlClient.SqlClient).transactionService;
      const { request, start, propose } = yield* harness.prepare(false, [
        {
          description: "Has one row",
          check: { kind: "csvRowCount", path: "totals.csv", min: 1, max: 1 },
        },
      ]);
      yield* runtime.drain("foreground");
      yield* start();
      yield* Queue.take(harness.changes);
      const strategy = harness.launches[0]?.workspaceStrategy;
      if (strategy?.type !== "existing_worktree") throw new Error("Missing Work workspace");
      yield* harness.fs.writeFileString(
        harness.path.join(strategy.worktreePath, "totals.csv"),
        "name\nSilan\n",
      );
      yield* harness.event(1, "completed");
      assert.equal(yield* Queue.take(harness.eventReads), 1);
      const executed = yield* Queue.take(harness.changes);
      const { result: second } = yield* propose("parallel Work");
      const approved = yield* service.approveWork(owner, {
        conversationId: request.conversationId,
        workId: second.work.id,
        expectedRevision: second.work.revision,
        commandId: CommandId.make("approve parallel Work"),
        startImmediately: false,
      });
      yield* start({
        ...request,
        workId: second.work.id,
        expectedRevision: approved.work.revision,
        commandId: CommandId.make("start parallel Work"),
      });
      yield* Queue.take(harness.changes);
      const secondStrategy = harness.launches[1]?.workspaceStrategy;
      if (secondStrategy?.type !== "existing_worktree") throw new Error("Missing Work workspace");
      const { conversation } = yield* service.getConversation(owner, {
        conversationId: request.conversationId,
      });
      verifyArguments = { workId: executed.id, expectedRevision: executed.revision, attempt: 1 };
      hold = { path: strategy.worktreePath, checking, release };
      const verifying = yield* service.appendUserMessage(owner, {
        commandId: CommandId.make("verify while other conversations are active"),
        conversationId: conversation.id,
        expectedRevision: conversation.revision,
        content: "Check the work",
        runRequest: { materials: [] },
      });
      for (const index of [1, 2, 3]) {
        yield* service.createConversation(owner, {
          commandId: CommandId.make(`hold-${index}`),
          initialMessage: { content: "Hold a foreground slot", runRequest: { materials: [] } },
        });
      }
      yield* runtime.work("foreground").pipe(Effect.forkScoped);
      yield* Effect.addFinalizer(() => Deferred.succeed(release, undefined));
      yield* Effect.addFinalizer(() => Deferred.succeed(releaseEvent, undefined));
      assert.isTrue(yield* Deferred.await(checking), "verification must release the SQLite writer");
      yield* harness.event(2, "running");
      assert.equal(yield* Queue.take(harness.eventReads), 2);
      yield* service.createConversation(owner, {
        commandId: CommandId.make("with verification in flight"),
        initialMessage: { content: "Independent conversation", runRequest: { materials: [] } },
      });
      yield* Deferred.await(otherRequest);
      assert.isTrue(Option.isNone(yield* Queue.poll(harness.changes)));
      hold = { path: secondStrategy.worktreePath, checking: eventChecking, release: releaseEvent };
      yield* Deferred.succeed(release, undefined);
      assert.isTrue(
        yield* Deferred.await(eventChecking),
        "Work events must release the SQLite writer",
      );
      yield* service.createConversation(owner, {
        commandId: CommandId.make("with Work event in flight"),
        initialMessage: {
          content: "Conversation during Work event",
          runRequest: { materials: [] },
        },
      });
      yield* Deferred.await(duringEventRequest);
      yield* Deferred.succeed(releaseEvent, undefined);
      expect(yield* Queue.take(harness.changes)).toMatchObject({
        id: second.work.id,
        delegation: { status: "running" },
      });
      yield* service
        .subscribeRuns(owner, { conversationId: conversation.id, afterSequence: 0 })
        .pipe(
          Stream.filter(
            (event) =>
              event.type === "runUpdated" &&
              event.run.id === verifying.runId &&
              event.run.status === "completed",
          ),
          Stream.runHead,
        );
      const changes = yield* service.listWork(owner, { conversationId: conversation.id });
      expect(changes.works.find(({ id }) => id === executed.id)?.delegation?.result).toMatchObject({
        status: "verified",
      });
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.live(
  "delegates one approved Work attempt and attributes its files, clarification and completion",
  () =>
    Effect.gen(function* () {
      const harness = yield* delegationFixture();
      yield* Effect.gen(function* () {
        const { start, check, work, material } = yield* harness.prepare();
        const [first, retry] = yield* Effect.all([start(), start()], { concurrency: 2 });
        assert.lengthOf(harness.launches, 1);
        assert.equal(
          first.result.work.delegation?.threadId,
          retry.result.work.delegation?.threadId,
        );
        assert.equal(first.result.work.delegation?.attempt, 1);
        const launch = harness.launches[0]!;
        assert.equal(launch.workspaceStrategy.type, "existing_worktree");
        if (launch.workspaceStrategy.type !== "existing_worktree") return;
        const cwd = launch.workspaceStrategy.worktreePath;
        // A projectWorktree run launches directly into the provisioned worktree.
        assert.equal(cwd, work.resource.directory);
        assert.include(launch.initialMessage?.text ?? "", "inputs/1.txt");
        assert.notInclude(launch.initialMessage?.text ?? "", "../inputs");
        assert.include(launch.initialMessage?.text ?? "", material.materialId);
        assert.notInclude(launch.initialMessage?.text ?? "", material.text);
        // The digest-verified pinned input lives read-only inside the worktree.
        assert.equal(
          yield* harness.fs.readFileString(harness.path.join(cwd, ".t3-silan-inputs/inputs/1.txt")),
          material.text,
        );
        const copy = yield* harness.fs.stat(
          harness.path.join(cwd, ".t3-silan-inputs/inputs/1.txt"),
        );
        assert.equal(copy.mode & 0o777, 0o400);
        yield* harness.fs.writeFileString(harness.path.join(cwd, "totals.csv"), "data");
        yield* Queue.take(harness.changes);
        yield* harness.event(1, "running");
        yield* harness.event(1, "running");
        yield* harness.clarify(2, "pending");
        yield* harness.clarify(2, "pending");
        yield* harness.clarify(3, "resolved");
        yield* harness.event(4, "completed");
        const done = yield* Queue.takeN(harness.changes, 4);
        assert.deepEqual(
          done.map(({ delegation }) => delegation?.status),
          ["running", "clarification", "running", "executed"],
        );
        const executed = yield* check();
        expect(executed.delegation?.result).toMatchObject({
          status: "executed",
          files: [
            {
              path: "totals.csv",
              sizeBytes: 4,
              sha256: "3a6eb0790f39ac87c94f3856b2dd2c5d110e6811602261a9a923d3bb23adc8b7",
            },
          ],
          experience: { experienceRevision: 1 },
        });
        const sql = yield* SqlClient.SqlClient;
        expect(
          yield* sql`SELECT work_id, conversation_id, matter_id FROM silan_work_experiences`,
        ).toEqual([{ work_id: work.id, conversation_id: work.conversationId, matter_id: null }]);
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.live.each([
  { driver: "codex" },
  { driver: "cursor" },
  { driver: "claudeAgent" },
  { driver: "acpRegistry" },
  { driver: "fx" },
] as const)(
  "does not launch sandbox Work on $driver: no synthetic silan-work project is created",
  ({ driver }) =>
    Effect.gen(function* () {
      const harness = yield* delegationFixture();
      yield* Effect.gen(function* () {
        const { start, request, check } = yield* harness.prepare(false, undefined, true);
        yield* start({ ...request, instanceId: ProviderInstanceId.make(driver) });
        assert.lengthOf(harness.launches, 0);
        assert.equal((yield* check()).delegation?.status, "failed");
        assert.lengthOf(harness.projectBootstraps, 0);
        assert.lengthOf(harness.projectUpdates, 0);
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.live("runs sandbox Work through the light silan-model runner without a coding CLI", () =>
  Effect.gen(function* () {
    const harness = yield* delegationFixture(() => reply("Sandbox report finished."));
    yield* Effect.gen(function* () {
      const { start, request } = yield* harness.prepare(false, undefined, true);
      yield* start({
        ...request,
        instanceId: ProviderInstanceId.make("silan-model"),
        model: binding.selection.model,
      });
      assert.lengthOf(harness.launches, 0);
      // The light run is forked: start, running and result events all land on
      // the change queue — await the executed one.
      const done = yield* Stream.fromQueue(harness.changes).pipe(
        Stream.filter((changed) => changed.delegation?.status === "executed"),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      assert.equal(done.delegation?.status, "executed");
      assert.equal(done.delegation?.result?.finalMessage, "Sandbox report finished.");
      assert.lengthOf(harness.projectBootstraps, 0);
      assert.lengthOf(harness.projectUpdates, 0);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.live("journals delegated Work progress on the run stream and skips unchanged items", () =>
  Effect.gen(function* () {
    const harness = yield* delegationFixture();
    yield* Effect.gen(function* () {
      const { start, request, work } = yield* harness.prepare();
      yield* start({ ...request });
      yield* Queue.take(harness.changes);
      const launch = harness.launches.at(-1);
      if (launch?.workspaceStrategy.type !== "existing_worktree")
        throw new Error("Missing Work workspace");
      const cwd = launch.workspaceStrategy.worktreePath;
      yield* harness.event(1, "running");
      yield* Queue.take(harness.changes);
      yield* harness.turnItem(2, {
        type: "todo_list",
        steps: [{ id: "1", text: "Draft the report", status: "running" }],
      });
      yield* harness.turnItem(3, {
        type: "file_change",
        fileName: "src/a.ts",
        status: "completed",
      });
      yield* harness.turnItem(4, {
        type: "file_change",
        fileName: "/etc/hostname",
        status: "completed",
      });
      // A repeated file and an identical list fold to no change.
      yield* harness.turnItem(5, {
        type: "file_change",
        fileName: "src/a.ts",
        status: "completed",
      });
      yield* harness.turnItem(6, {
        type: "todo_list",
        steps: [{ id: "1", text: "Draft the report", status: "running" }],
      });
      yield* harness.turnItem(7, {
        type: "command_execution",
        input: "npx vitest run",
        output: "Tests  3 passed (3)",
        status: "completed",
        exitCode: 0,
      });
      yield* harness.event(8, "completed");
      const done = yield* Queue.take(harness.changes);
      assert.equal(done.delegation?.status, "executed");

      const service = yield* SilanService.SilanService;
      const { works } = yield* service.listWork(owner, {
        conversationId: work.conversationId,
      });
      const delegation = works.find(({ id }) => id === work.id)?.delegation;
      expect(delegation?.progress).toMatchObject({
        revision: 6,
        steps: [{ text: "Draft the report", status: "running" }],
        tests: { passed: 3, failed: 0, total: 3 },
        files: ["src/a.ts"],
        filesOutside: 1,
      });

      const runs = yield* SilanRunStore;
      const events = yield* runs.replay(
        {
          environmentId: work.environmentId,
          ownerScope: work.ownerScope,
          conversationId: work.conversationId,
        },
        0,
      );
      const progressEvents = events.flatMap((event) =>
        event.type === "workProgress" ? [event] : [],
      );
      assert.deepEqual(
        progressEvents.map((event) => event.revision),
        [3, 4, 5, 6],
      );
      // Dropped out-of-directory paths never leak into the journal.
      const journaled = JSON.stringify(progressEvents);
      assert.notInclude(journaled, "/etc/hostname");
      assert.notInclude(journaled, cwd);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.live("rejects an executor outside the configured delegation scope", () =>
  Effect.gen(function* () {
    const harness = yield* delegationFixture();
    yield* Effect.gen(function* () {
      const { start, request } = yield* harness.prepare();
      const error = yield* start({
        ...request,
        instanceId: ProviderInstanceId.make("claudeAgent"),
      }).pipe(Effect.flip);
      expect(error).toMatchObject({ reason: "outOfScope" });
      assert.lengthOf(harness.launches, 0);
    }).pipe(
      Effect.provide(
        harness.layer.pipe(
          Layer.provideMerge(
            ServerSettings.ServerSettingsService.layerTest({
              silanDelegation: { executors: [ProviderInstanceId.make("codex")] },
            } as never),
          ),
        ),
      ),
    );
  }),
);

it.live.each([
  {
    rule: { kind: "executor", instanceId: "claudeAgent" } as const,
    instanceId: "claudeAgent",
    runtimeMode: "full-access",
  },
  {
    rule: { kind: "path", glob: "**/wt-*" } as const,
    instanceId: "codex",
    runtimeMode: "auto-accept-edits",
  },
])(
  "sends a matching askBefore $rule.kind rule at start back to the user, pinned to Silan's executor",
  ({ rule, instanceId, runtimeMode }) =>
    Effect.gen(function* () {
      const harness = yield* delegationFixture();
      yield* Effect.gen(function* () {
        const { start, request, propose, proposal } = yield* harness.prepare();
        const service = yield* SilanService.SilanService;
        const { result: silanApproved } = yield* propose("silan approved Work", {
          ...proposal,
          askUser: false,
        });
        assert.equal(silanApproved.work.status, "approved");
        assert.equal(silanApproved.work.approval?.by, "silan");
        const bounced = yield* start({
          ...request,
          workId: silanApproved.work.id,
          expectedRevision: silanApproved.work.revision,
          commandId: CommandId.make("start bounced Work"),
          instanceId: ProviderInstanceId.make(instanceId),
        });
        const reverted = bounced.result.work;
        assert.equal(reverted.status, "proposed");
        assert.lengthOf(harness.launches, 0);
        expect(reverted.approval).toMatchObject({
          by: "silan",
          decision: "asked",
          pendingReasons: ["askBefore"],
          matchedAskRule: rule,
          selectedInstanceId: instanceId,
          selectedModel: "test-model",
        });
        const { work: approved } = yield* service.approveWork(owner, {
          conversationId: request.conversationId,
          workId: reverted.id,
          expectedRevision: reverted.revision,
          commandId: CommandId.make("approve bounced Work"),
          startImmediately: false,
        });
        assert.equal(approved.approval?.by, "user");
        assert.equal(approved.approval?.selectedInstanceId, instanceId);
        const mismatch = yield* start({
          ...request,
          workId: approved.id,
          expectedRevision: approved.revision,
          commandId: CommandId.make("start on a different executor"),
          instanceId: ProviderInstanceId.make(instanceId === "codex" ? "claudeAgent" : "codex"),
        }).pipe(Effect.flip);
        expect(mismatch).toMatchObject({ reason: "executorMismatch" });
        yield* start({
          ...request,
          workId: approved.id,
          expectedRevision: approved.revision,
          commandId: CommandId.make("start on the recorded executor"),
          instanceId: ProviderInstanceId.make(instanceId),
        });
        const launch = harness.launches.at(-1);
        assert.ok(launch);
        assert.equal(launch.modelSelection.instanceId, ProviderInstanceId.make(instanceId));
        assert.equal(launch.runtimeMode, runtimeMode);
      }).pipe(
        Effect.provide(
          harness.layer.pipe(
            Layer.provideMerge(
              ServerSettings.ServerSettingsService.layerTest({
                silanDelegation: { askBefore: [rule] },
              } as never),
            ),
          ),
        ),
      );
    }),
);

it.effect("binds acceptance criteria and workspace paths to Work approval", () =>
  Effect.gen(function* () {
    const acceptance = [
      { description: "CSV exists", check: { kind: "fileExists", path: "totals.csv" } },
    ] as const;
    const { propose, proposal, policy, authorize, approved } = yield* prepareWork(
      false,
      ["read", "write"],
      acceptance,
    );
    for (const path of [
      "../private.csv",
      "/tmp/private.csv",
      "nested/../../private.csv",
      "nested\\private.csv",
      ".git/config",
    ]) {
      expect(
        yield* propose("escape", {
          ...proposal,
          acceptance: [{ ...acceptance[0], check: { kind: "fileExists", path } }],
        }).pipe(Effect.flip),
      ).toMatchObject({ reason: "invalidScope" });
    }
    const { action, grant } = yield* approved();
    expect(
      yield* policy
        .check(authorize, grant, {
          ...action,
          parameters: {
            ...action.parameters,
            acceptance: [{ ...acceptance[0], description: "A different requirement" }],
          },
        })
        .pipe(Effect.flip),
    ).toMatchObject({ reason: "parametersChanged" });
  }).pipe(Effect.provide(workLayer)),
);

it.live("verifies pinned Work evidence, repairs within the grant, and fences revoked results", () =>
  Effect.gen(function* () {
    const harness = yield* delegationFixture();
    yield* Effect.gen(function* () {
      const { authorize, work, service, request, start, check } = yield* harness.prepare(false, [
        {
          description: "Both categories are present",
          check: { kind: "csvRowCount", path: "totals.csv", min: 2, max: 2 },
        },
        { description: "Labels are understandable" },
      ]);
      const execute = Effect.fn("SilanTest.completeAttempt")(function* (input: typeof request) {
        yield* start(input);
        yield* Queue.take(harness.changes);
        const strategy = harness.launches.at(-1)?.workspaceStrategy;
        assert.isTrue(strategy?.type === "existing_worktree");
        if (strategy?.type !== "existing_worktree") throw new Error("Missing Work workspace");
        const file = harness.path.join(strategy.worktreePath, "totals.csv");
        yield* harness.fs.writeFileString(file, "category,total\nBooks,2\n");
        yield* harness.event(1, "completed");
        const executed = yield* Queue.take(harness.changes);
        expect(executed.delegation?.result?.status).toBe("executed");
        return { executed, file };
      });
      const { executed } = yield* execute(request);
      const mutation = {
        ...request,
        expectedRevision: executed.revision,
        attempt: 1,
        commandId: CommandId.make("verify-first"),
      };
      expect(
        yield* start({
          ...request,
          expectedRevision: executed.revision,
          commandId: CommandId.make("premature-repair"),
        }).pipe(Effect.flip),
      ).toMatchObject({ reason: "invalidResultState" });
      const first = yield* service.verify(authorize, mutation);
      expect(first.result.work.delegation?.result).toMatchObject({
        status: "verificationFailed",
        verification: {
          criteria: [
            {
              status: "fail",
              evidence: { path: "totals.csv", rowCount: 1, sha256: expect.any(String) },
            },
            { status: "needsJudgement" },
          ],
        },
      });
      const second = yield* execute({
        ...request,
        expectedRevision: first.result.work.revision,
        commandId: CommandId.make("repair"),
      });
      expect(harness.launches.at(-1)?.initialMessage?.text).toContain('"rowCount":1');
      expect(harness.launches.at(-1)?.initialMessage?.text).toContain(
        "Both categories are present",
      );
      yield* harness.fs.writeFileString(second.file, "category,total\nBooks,2\nMusic,3\n");
      const current = {
        ...mutation,
        attempt: 2,
        expectedRevision: second.executed.revision,
        commandId: CommandId.make("verify-second"),
      };
      expect(
        (yield* service.verify(authorize, current)).result.work.delegation?.result,
      ).toMatchObject({
        status: "verificationFailed",
        verification: {
          criteria: [{ status: "fail", reason: "resultChanged" }, { status: "needsJudgement" }],
        },
      });
      const failed = yield* check();
      expect(
        yield* start({
          ...request,
          expectedRevision: failed.revision,
          commandId: CommandId.make("over-budget"),
        }).pipe(Effect.flip),
      ).toMatchObject({ reason: "budgetExhausted" });
      const revoked = yield* service.revoke(authorize, {
        ...request,
        expectedRevision: failed.revision,
        commandId: CommandId.make("revoke-after-execution"),
      });
      expect(
        yield* service
          .verify(authorize, {
            ...current,
            expectedRevision: revoked.result.work.revision,
            commandId: CommandId.make("verify-revoked"),
          })
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "notApproved" });
      const revokedFile = {
        ...current,
        expectedRevision: revoked.result.work.revision,
        path: "totals.csv",
      };
      expect(yield* service.readFile(authorize, revokedFile).pipe(Effect.flip)).toMatchObject({
        reason: "notApproved",
      });
      expect(
        yield* service
          .recordJudgement(authorize, {
            ...revokedFile,
            commandId: CommandId.make("judge-revoked"),
            criterion: 1,
            sha256: "a".repeat(64),
            quote: "Books",
            outcome: "pass",
          })
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "notApproved" });
      const sql = yield* SqlClient.SqlClient;
      expect(
        yield* sql`SELECT work_id, attempt, matter_id FROM silan_work_verification_experiences ORDER BY attempt`,
      ).toEqual([
        { work_id: work.id, attempt: 1, matter_id: null },
        { work_id: work.id, attempt: 2, matter_id: null },
      ]);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.live.each(["accept", "reject", "accept after failure"] as const)(
  "records the user’s decision to %s after checking cited evidence",
  (decision) =>
    Effect.gen(function* () {
      const harness = yield* delegationFixture();
      yield* Effect.gen(function* () {
        const { authorize, service, request, start } = yield* harness.prepare(false, [
          { description: "The summary cites the numbers" },
        ]);
        const client = yield* SilanService.SilanService;
        yield* start();
        yield* Queue.take(harness.changes);
        const strategy = harness.launches[0]?.workspaceStrategy;
        if (strategy?.type !== "existing_worktree") throw new Error("Missing Work workspace");
        const file = harness.path.join(strategy.worktreePath, "summary.txt");
        const content = "Books totaled 2. " + "x".repeat(8200) + "Outside preview";
        yield* harness.fs.writeFileString(file, content);
        yield* harness.event(1, "completed");
        const executed = yield* Queue.take(harness.changes);
        const target = {
          ...request,
          expectedRevision: executed.revision,
          attempt: 1,
          commandId: CommandId.make("verify-executed"),
        };
        const pending = (yield* service.verify(authorize, target)).result.work;
        expect(pending.delegation?.result).toMatchObject({
          status: "executed",
          verification: { criteria: [{ status: "needsJudgement" }] },
        });
        const pendingTarget = { ...target, expectedRevision: pending.revision };
        expect(
          yield* client
            .acceptWork(owner, { ...pendingTarget, commandId: CommandId.make("premature-accept") })
            .pipe(Effect.flip),
        ).toMatchObject({ reason: "invalidResultState" });
        expect(
          yield* service
            .readFile(authorize, { ...pendingTarget, path: "../inputs/1.txt" })
            .pipe(Effect.flip),
        ).toMatchObject({ reason: "invalidScope" });
        const preview = yield* service.readFile(authorize, {
          ...pendingTarget,
          path: "./summary.txt",
        });
        expect(preview).toMatchObject({ path: "summary.txt", truncated: true });
        assert.lengthOf(preview.text, 8192);
        const judgement = {
          ...pendingTarget,
          path: preview.path,
          sha256: preview.sha256,
          quote: "Books totaled 2.",
          criterion: 0,
          outcome: (decision === "accept" ? "pass" : "fail") as "pass" | "fail",
          commandId: CommandId.make("judge-summary"),
        };
        for (const invalid of [
          { ...judgement, quote: "Invented evidence" },
          { ...judgement, quote: "Outside preview" },
          { ...judgement, sha256: "a".repeat(64) },
        ]) {
          expect(
            yield* service.recordJudgement(authorize, invalid).pipe(Effect.flip),
          ).toMatchObject({ reason: "invalidEvidence" });
        }
        const judged = (yield* service.recordJudgement(authorize, judgement)).result.work;
        expect(judged.delegation?.result).toMatchObject({
          status: decision === "accept" ? "verified" : "verificationFailed",
          verification: {
            criteria: [
              {
                status: judgement.outcome,
                evidence: { path: preview.path, sha256: preview.sha256, quote: judgement.quote },
              },
            ],
          },
        });
        let revision = judged.revision;
        if (decision === "accept") {
          yield* harness.fs.writeFileString(file, content.replace("Books", "Games"));
          const changed = yield* client.acceptWork(owner, {
            ...target,
            expectedRevision: revision,
            commandId: CommandId.make("accept-changed"),
          });
          expect(changed.work.delegation?.result).toMatchObject({
            status: "verificationFailed",
            verification: { criteria: [{ status: "fail", reason: "resultChanged" }] },
          });
          yield* harness.fs.writeFileString(file, content);
          const restored = yield* service.recordJudgement(authorize, {
            ...judgement,
            expectedRevision: changed.work.revision,
            commandId: CommandId.make("judge-restored"),
          });
          revision = restored.result.work.revision;
        }
        const decide = decision === "reject" ? client.rejectWork : client.acceptWork;
        const decideInput = {
          ...target,
          expectedRevision: revision,
          commandId: CommandId.make("decide-result"),
        };
        expect(
          yield* decide({ ...owner, scopes: [AuthOrchestrationReadScope] }, decideInput).pipe(
            Effect.flip,
          ),
        ).toMatchObject({ _tag: "SilanAccessDeniedError" });
        const sql = yield* SqlClient.SqlClient;
        // Expire the work in place: verify re-checks expiry, but a decided
        // result stays acceptable past the approval TTL.
        yield* sql`UPDATE silan_work SET expires_at_ms = 0,
          work_json = json_set(work_json, '$.expiresAt', '2000-01-01T00:00:00.000Z')
          WHERE id = ${request.workId}`;
        expect(
          yield* service
            .verify(authorize, { ...decideInput, commandId: CommandId.make("verify-expired") })
            .pipe(Effect.flip),
        ).toMatchObject({ reason: "expired" });
        const accepted = yield* decide(owner, decideInput);
        expect(accepted.work.delegation?.result?.status).toBe(
          decision === "reject" ? "userRejected" : "userAccepted",
        );
        expect(yield* decide(owner, decideInput)).toEqual(accepted);
        expect(
          yield* service
            .verify(authorize, {
              ...decideInput,
              expectedRevision: accepted.work.revision,
              commandId: CommandId.make("verify-decided"),
            })
            .pipe(Effect.flip),
        ).toMatchObject({ reason: "invalidResultState" });
        // A decided Work keeps its sandbox readable: completed results still
        // serve recorded file previews even past the approval's expiry, while
        // the path scope check holds.
        expect(accepted.work.status).toBe("completed");
        const afterDecision = yield* service.readFile(authorize, {
          ...decideInput,
          expectedRevision: accepted.work.revision,
          path: "summary.txt",
        });
        expect(afterDecision.sha256).toBe(preview.sha256);
        expect(afterDecision.text).toContain("Books totaled 2.");
        expect(
          yield* service
            .readFile(authorize, {
              ...decideInput,
              expectedRevision: accepted.work.revision,
              path: "../inputs/1.txt",
            })
            .pipe(Effect.flip),
        ).toMatchObject({ reason: "invalidScope" });
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.live.each(["accept", "reject", "repair"] as const)(
  "lets the user %s a boundary-flagged result",
  (decision) =>
    Effect.gen(function* () {
      const harness = yield* delegationFixture();
      yield* Effect.gen(function* () {
        const { authorize, service, request, start } = yield* harness.prepare(false, [
          {
            description: "Both categories are present",
            check: { kind: "csvRowCount", path: "totals.csv", min: 2, max: 2 },
          },
          { description: "Labels are understandable" },
        ]);
        const client = yield* SilanService.SilanService;
        yield* start();
        yield* Queue.take(harness.changes);
        const first = harness.launches.at(-1)?.workspaceStrategy;
        if (first?.type !== "existing_worktree") throw new Error("Missing Work workspace");
        yield* harness.fs.writeFileString(
          harness.path.join(first.worktreePath, "totals.csv"),
          "category,total\nBooks,2\n",
        );
        // The executor's reported turn items include a write outside its directory.
        harness.turnItems([{ type: "file_change", fileName: "/etc/hostname" }]);
        yield* harness.event(1, "completed");
        const flagged = yield* Queue.take(harness.changes);
        expect(flagged.delegation?.result?.status).toBe("boundaryViolation");
        const boundary = flagged.approval?.boundary;
        assert.ok(boundary);
        expect(boundary.summary).toContain("/etc/hostname");
        const target = { ...request, attempt: 1, expectedRevision: flagged.revision };

        if (decision === "reject") {
          const rejected = yield* client.rejectWork(owner, {
            ...target,
            commandId: CommandId.make("reject-flagged"),
          });
          expect(rejected.work.delegation?.result?.status).toBe("userRejected");
          expect(rejected.work.status).toBe("completed");
          expect(rejected.work.approval?.boundaryReviewed).toBeUndefined();
          expect(
            yield* service
              .verify(authorize, {
                ...target,
                expectedRevision: rejected.work.revision,
                commandId: CommandId.make("verify-rejected"),
              })
              .pipe(Effect.flip),
          ).toMatchObject({ reason: "invalidResultState" });
          return;
        }

        if (decision === "repair") {
          // A boundary-flagged result is repairable like a failed verification.
          yield* start({ ...target, commandId: CommandId.make("repair-flagged") });
          const repairing = yield* Queue.take(harness.changes);
          expect(repairing.delegation).toMatchObject({ attempt: 2, status: "starting" });
          return;
        }

        // verifyWork still runs on the flagged result and reports the flag back.
        const checked = (yield* service.verify(authorize, {
          ...target,
          commandId: CommandId.make("verify-flagged"),
        })).result.work;
        expect(checked.delegation?.result).toMatchObject({
          status: "verificationFailed",
          verification: {
            criteria: [{ status: "fail", evidence: { rowCount: 1 } }, { status: "needsJudgement" }],
          },
        });
        expect(checked.approval?.boundary?.summary).toBe(boundary.summary);
        const preview = yield* service.readFile(authorize, {
          ...target,
          expectedRevision: checked.revision,
          path: "totals.csv",
        });
        const judged = (yield* service.recordJudgement(authorize, {
          ...target,
          expectedRevision: checked.revision,
          criterion: 1,
          path: preview.path,
          sha256: preview.sha256,
          quote: "Books",
          outcome: "pass",
          commandId: CommandId.make("judge-flagged"),
        })).result.work;
        expect(judged.delegation?.result?.status).toBe("verificationFailed");

        yield* start({
          ...request,
          expectedRevision: judged.revision,
          commandId: CommandId.make("repair-flagged"),
        });
        const repairing = yield* Queue.take(harness.changes);
        expect(repairing.delegation).toMatchObject({ attempt: 2, status: "starting" });
        const second = harness.launches.at(-1)?.workspaceStrategy;
        if (second?.type !== "existing_worktree") throw new Error("Missing Work workspace");
        yield* harness.fs.writeFileString(
          harness.path.join(second.worktreePath, "totals.csv"),
          "category,total\nBooks,2\nMusic,5\n",
        );
        harness.turnItems([]);
        yield* harness.event(2, "completed");
        const repaired = yield* Queue.take(harness.changes);
        expect(repaired.delegation?.result?.status).toBe("executed");
        // The flag belongs to the approval, not the result, so a clean repair
        // does not re-flag but also does not erase the disclosure.
        expect(repaired.approval?.boundary?.summary).toBe(boundary.summary);
        const secondTarget = { ...target, attempt: 2, expectedRevision: repaired.revision };
        const reChecked = (yield* service.verify(authorize, {
          ...secondTarget,
          commandId: CommandId.make("verify-repaired"),
        })).result.work;
        expect(reChecked.delegation?.result).toMatchObject({
          status: "executed",
          verification: {
            criteria: [{ status: "pass" }, { status: "needsJudgement" }],
          },
        });
        const rePreview = yield* service.readFile(authorize, {
          ...secondTarget,
          expectedRevision: reChecked.revision,
          path: "totals.csv",
        });
        const reVerified = (yield* service.recordJudgement(authorize, {
          ...secondTarget,
          expectedRevision: reChecked.revision,
          criterion: 1,
          path: rePreview.path,
          sha256: rePreview.sha256,
          quote: "Music",
          outcome: "pass",
          commandId: CommandId.make("judge-repaired"),
        })).result.work;
        // Verified still waits for the user: the flag never auto-accepts.
        expect(reVerified.delegation?.result?.status).toBe("verified");
        expect(reVerified.status).toBe("approved");
        const accepted = yield* client.acceptWork(owner, {
          ...secondTarget,
          expectedRevision: reVerified.revision,
          commandId: CommandId.make("accept-flagged"),
        });
        expect(accepted.work.delegation?.result?.status).toBe("userAccepted");
        expect(accepted.work.approval?.boundaryReviewed).toBe(true);
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.live("carries a short repairNote into the repair attempt without changing the approval", () =>
  Effect.gen(function* () {
    const harness = yield* delegationFixture();
    yield* Effect.gen(function* () {
      const { authorize, service, request, start, work } = yield* harness.prepare(false, [
        {
          description: "Both categories are present",
          check: { kind: "csvRowCount", path: "totals.csv", min: 2, max: 2 },
        },
      ]);
      // A repairNote on a non-repair start is rejected as inconsistent input.
      expect(
        yield* start({
          ...request,
          repairNote: "Include Music",
          commandId: CommandId.make("note-first"),
        }).pipe(Effect.flip),
      ).toMatchObject({ reason: "invalidInputs" });
      yield* start();
      yield* Queue.take(harness.changes);
      const first = harness.launches.at(-1)?.workspaceStrategy;
      if (first?.type !== "existing_worktree") throw new Error("Missing Work workspace");
      yield* harness.fs.writeFileString(
        harness.path.join(first.worktreePath, "totals.csv"),
        "category,total\nBooks,2\n",
      );
      yield* harness.event(1, "completed");
      const executed = yield* Queue.take(harness.changes);
      const target = { ...request, attempt: 1, expectedRevision: executed.revision };
      const checked = (yield* service.verify(authorize, {
        ...target,
        commandId: CommandId.make("verify"),
      })).result.work;
      expect(checked.delegation?.result?.status).toBe("verificationFailed");
      // An overlong repairNote is rejected even on a repair.
      expect(
        yield* start({
          ...request,
          expectedRevision: checked.revision,
          repairNote: "x".repeat(501),
          commandId: CommandId.make("note-long"),
        }).pipe(Effect.flip),
      ).toMatchObject({ reason: "invalidInputs" });
      yield* start({
        ...request,
        expectedRevision: checked.revision,
        repairNote: "Add the Music row too",
        commandId: CommandId.make("repair-note"),
      });
      const repairing = yield* Queue.take(harness.changes);
      expect(repairing.delegation).toMatchObject({
        attempt: 2,
        repairNote: "Add the Music row too",
      });
      // The note follows the original goal behind a precedence prefix; the approval is untouched.
      const prompt = harness.launches.at(-1)?.initialMessage?.text ?? "";
      assert.include(
        prompt,
        `${work.goal}\\n\\nCorrection from Silan (takes precedence over the goal above):\\nAdd the Music row too`,
      );
      expect(repairing.approval?.parameterHash).toBe(work.approval?.parameterHash);
      assert.deepEqual(repairing.approval?.scope, work.approval?.scope);
      const persisted = yield* service.check(authorize, request);
      expect(persisted.delegation?.repairNote).toBe("Add the Music row too");
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.live("reports the current Work revision and requires a file read before citing evidence", () =>
  Effect.gen(function* () {
    const calls: Array<Pick<SilanModelToolCall, "toolName" | "arguments">> = [];
    let step = 0;
    const harness = yield* delegationFixture((request) => {
      if (dynamicContextText(request.messages).includes("coordinatorHandoff")) {
        return reply("Work completion recorded.");
      }
      const call = calls[step];
      const response = request.messages.findLast(({ role }) => role === "tool");
      if (step === 1) assert.match(response?.content ?? "", /"status":"executed"/u);
      if (step === 2) {
        const revision = calls[2]?.arguments.expectedRevision;
        expect(JSON.parse(response?.content ?? "{}")).toMatchObject({
          error: "revisionConflict",
          actualRevision: revision,
          attempt: 1,
          status: "executed",
          message: `Use expectedRevision ${revision} and attempt 1 for the current executed result.`,
        });
      }
      if (step === 3) assert.match(response?.content ?? "", /invalidEvidence/u);
      if (step === 4) assert.match(response?.content ?? "", /Books totaled 2/u);
      if (step === 5) assert.match(response?.content ?? "", /"status":"verified"/u);
      step++;
      return call
        ? Stream.fromIterable<SilanModelStreamEvent>([
            started,
            { ...call, type: "toolCallCompleted", toolCallId: "work-" + step, index: 0 },
            { type: "completed", finishReason: "tool_calls" },
          ])
        : reply("Verified, awaiting your acceptance.");
    });
    yield* Effect.gen(function* () {
      const { start, check, work } = yield* harness.prepare(false, [
        { description: "The totals are cited" },
      ]);
      yield* start();
      yield* Queue.take(harness.changes);
      const strategy = harness.launches[0]?.workspaceStrategy;
      if (strategy?.type !== "existing_worktree") throw new Error("Missing Work workspace");
      yield* harness.fs.writeFileString(
        harness.path.join(strategy.worktreePath, "summary.txt"),
        "Books totaled 2.",
      );
      yield* harness.event(1, "completed");
      const executed = yield* Queue.take(harness.changes);
      const file = executed.delegation?.result?.files[0];
      assert.ok(file);
      const target = {
        workId: work.id,
        expectedRevision: executed.revision,
        attempt: 1,
        path: file.path,
      };
      const judgement = {
        toolName: "recordJudgement",
        arguments: {
          ...target,
          criterion: 0,
          outcome: "pass",
          sha256: file.sha256,
          quote: "Books totaled 2.",
        },
      };
      calls.push(
        { toolName: "checkWork", arguments: {} },
        {
          toolName: "verifyWork",
          arguments: { workId: work.id, expectedRevision: executed.revision - 1, attempt: 1 },
        },
        judgement,
        { toolName: "readWorkFile", arguments: target },
        judgement,
      );
      const runtime = yield* SilanRuntime;
      yield* runtime.drain("foreground");
      expect((yield* check()).delegation?.result).toMatchObject({
        status: "verified",
        verification: { criteria: [{ evidence: { path: file.path, sha256: file.sha256 } }] },
      });
      assert.equal(step, 6);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.live("fences a revoked Work before requesting interruption and drops a late completion", () =>
  Effect.gen(function* () {
    const harness = yield* delegationFixture();
    yield* Effect.gen(function* () {
      const { start, check, request, authorize, service } = yield* harness.prepare();
      yield* start();
      yield* Queue.take(harness.changes);
      yield* harness.event(1, "running");
      yield* Queue.take(harness.changes);
      const revoke = { ...request, commandId: CommandId.make("revoke-running") };
      assert.equal((yield* service.revoke(authorize, revoke)).result.work.status, "revoked");
      assert.lengthOf(harness.interrupts, 1);
      yield* harness.event(2, "completed");
      yield* Deferred.await(harness.stopped);
      assert.equal((yield* check()).delegation?.status, "cancelled");
      const error = yield* start({
        ...request,
        commandId: CommandId.make("start-after-revoke"),
      }).pipe(Effect.flip);
      expect(error).toMatchObject({ reason: "revisionConflict" });
      assert.lengthOf(harness.launches, 1);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.live(
  "maps provider failures and user cancellation once and rechecks approval budget and expiry",
  () =>
    Effect.gen(function* () {
      const harness = yield* delegationFixture();
      yield* Effect.gen(function* () {
        const { start, check, request, authorize, service } = yield* harness.prepare();
        yield* start();
        yield* Queue.take(harness.changes);
        yield* harness.event(1, "failed");
        const failed = yield* Queue.take(harness.changes);
        assert.deepEqual(
          failed.delegation?.events.map(({ type }) => type),
          ["starting", "failed"],
        );
        yield* start({ ...request, commandId: CommandId.make("start-again") });
        const cancel = { ...request, commandId: CommandId.make("cancel-work"), attempt: 2 };
        const cancelled = yield* service.cancel(authorize, cancel);
        expect((yield* service.cancel(authorize, cancel)).result).toEqual(cancelled.result);
        const work = yield* check();
        assert.deepEqual(
          work.delegation?.events.map(({ type }) => type),
          ["starting", "cancelled"],
        );
        assert.lengthOf(harness.interrupts, 1);
        expect(
          yield* start({ ...request, commandId: CommandId.make("out-of-budget") }).pipe(
            Effect.flip,
          ),
        ).toMatchObject({ reason: "budgetExhausted" });
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE silan_work SET expires_at_ms = 0,
          work_json = json_set(work_json, '$.expiresAt', '2000-01-01T00:00:00.000Z')
          WHERE id = ${request.workId}`;
        const error = yield* start({ ...request, commandId: CommandId.make("expired") }).pipe(
          Effect.flip,
        );
        expect(error).toMatchObject({ reason: "expired" });
        assert.lengthOf(harness.launches, 2);
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.effect("a model can propose Work but cannot approve or revoke its own Work", () => {
  let step = 0;
  const tool = (toolName: string, args: SilanModelToolCall["arguments"]) =>
    Stream.fromIterable<SilanModelStreamEvent>([
      started,
      { type: "toolCallCompleted", toolCallId: toolName, index: 0, toolName, arguments: args },
      { type: "completed", finishReason: "tool_calls" },
    ]);
  const driver = makeSilanLayer((request) => {
    const names = request.tools?.map(({ name }) => name) ?? [];
    if (step === 0) {
      assert.include(names, "proposeWork");
      assert.notInclude(names, "startWork");
      assert.notInclude(names, "checkWork");
      assert.notInclude(names, "cancelWork");
      assert.notInclude(names, "verifyWork");
      assert.notInclude(names, "readWorkFile");
      assert.notInclude(names, "recordJudgement");
    } else {
      assert.includeMembers(names, [
        "proposeWork",
        "startWork",
        "checkWork",
        "cancelWork",
        "verifyWork",
        "readWorkFile",
        "recordJudgement",
      ]);
    }
    assert.notInclude(names, "approveWork");
    assert.notInclude(names, "revokeWork");
    assert.notInclude(names, "acceptWork");
    assert.notInclude(names, "rejectWork");
    const response = request.messages.findLast(({ role }) => role === "tool");
    switch (step++) {
      case 0:
        return tool("proposeWork", {
          title: "Summarize the data",
          goal: "Produce a short summary",
          categories: ["read", "write"],
          acceptance: [{ description: "The result includes totals" }],
          budget: 1,
          expiresInMinutes: 10,
        });
      case 1:
        assert.include(JSON.parse(response!.content as string), { status: "proposed" });
        return tool("approveWork", { workId: JSON.parse(response!.content as string).workId });
      case 2:
        return tool("revokeWork", {});
      case 3:
        return tool("acceptWork", {});
      case 4:
        assert.match(response!.content as string, /unknownTool/u);
        return tool("rejectWork", {});
      case 5:
        assert.match(response!.content as string, /unknownTool/u);
      default:
        return reply("The proposal is ready.");
    }
  });
  return Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    yield* service.createConversation(owner, createInput);
    yield* service.appendUserMessage(owner, generatingInput);
    yield* runtime.drain("foreground");
    const { works } = yield* service.listWork(owner, {
      conversationId: createInput.conversationId,
    });
    assert.equal(works[0]?.status, "proposed");
    assert.equal(step, 6);
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});

it.effect("reads a pinned selection, re-reads after a conflict, and appends exactly once", () => {
  const objectId = SilanWorkObjectId.make("selected-note");
  const unrelated = SilanWorkObjectId.make("unrelated-note");
  const round = (toolName: string, index: number, args: SilanModelToolCall["arguments"]) =>
    Stream.fromIterable<SilanModelStreamEvent>([
      started,
      {
        type: "toolCallCompleted",
        toolCallId: `notes-${index}`,
        index: 0,
        toolName,
        arguments: args,
      },
      { type: "completed", finishReason: "tool_calls" },
    ]);
  return Effect.gen(function* () {
    const waiting = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    let step = 0;
    const driver = makeSilanLayer((request) => {
      const tool = request.messages.findLast(({ role }) => role === "tool");
      const result = tool?.role === "tool" ? JSON.parse(tool.content) : undefined;
      switch (step++) {
        case 0:
          assert.include(dynamicContextText(request.messages), '"noteReference"');
          assert.include(dynamicContextText(request.messages), "Opening");
          return round("readNote", 0, { objectId, expectedRevision: 1, blockIds: ["opening"] });
        case 1:
          assert.include(result, { revision: 1, markdown: "Opening" });
          return Stream.unwrap(
            Effect.gen(function* () {
              yield* Deferred.succeed(waiting, undefined);
              yield* Deferred.await(resume);
              return round("appendToNote", 1, {
                objectId,
                expectedRevision: 1,
                markdown: "A summary.",
              });
            }),
          );
        case 2:
          assert.include(result, { error: "SilanRevisionConflictError", actualRevision: 2 });
          return round("readNote", 2, { objectId, expectedRevision: 2 });
        case 3:
          assert.include(result.markdown, "Fresh user edit");
          return round("appendToNote", 3, {
            objectId: unrelated,
            expectedRevision: 1,
            markdown: "Wrong page.",
          });
        case 4:
          assert.include(result, { error: "SilanAccessDeniedError" });
          return round("appendToNote", 4, {
            objectId,
            expectedRevision: 2,
            markdown: "A summary.",
          });
        case 5:
          assert.include(result, { objectId, revision: 3 });
          return round("readNote", 5, { objectId, expectedRevision: 3 });
        default:
          assert.equal(result.markdown.match(/A summary\./g)?.length, 1);
          return reply("I saved the summary.");
      }
    });
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* registerOwner();
      yield* service.mutateNotes(owner, {
        commandId: CommandId.make("selected-note-seed"),
        mutations: [
          {
            action: "create",
            objectId,
            title: "Selected",
            blocks: [
              {
                action: "put",
                block: {
                  id: "opening",
                  kind: "text",
                  parent_id: null,
                  order: 1,
                  content: [{ text: "Opening" }],
                },
              },
            ],
          },
          { action: "create", objectId: unrelated, title: "Private" },
        ],
      });
      yield* service.createConversation(owner, createInput);
      const accepted = yield* service.appendUserMessage(owner, {
        ...generatingInput,
        content: "Read these blocks and append a summary.",
        noteReference: { kind: "note", objectId, blockIds: ["opening"] },
      });
      assert.deepInclude(accepted.message?.clientMetadata, {
        noteReference: {
          kind: "note",
          objectId,
          blockIds: ["opening"],
          revision: SilanRevision.make(1),
        },
      });
      const worker = yield* runtime.drain("foreground").pipe(Effect.forkScoped);
      yield* Effect.raceFirst(Deferred.await(waiting), Fiber.join(worker));
      yield* service.createNoteBlock(owner, {
        commandId: CommandId.make("mid-run-edit"),
        objectId,
        expectedRevision: SilanRevision.make(1),
        text: "Fresh user edit",
      });
      const subscribed = yield* Deferred.make<void>();
      const committed = yield* service.subscribe(owner, { includeNotes: true }).pipe(
        Stream.tap((event) =>
          event.type === "snapshot" ? Deferred.succeed(subscribed, undefined) : Effect.void,
        ),
        Stream.filter((event) => event.type === "notesChanged"),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* Deferred.await(subscribed);
      yield* Deferred.succeed(resume, undefined);
      yield* Fiber.join(worker);
      const [pushed] = yield* Fiber.join(committed);
      expect(pushed).toMatchObject({ type: "notesChanged", changes: [{ objectId, revision: 3 }] });
      assert.equal(step, 7);
      const detail = yield* service.getConversation(owner, {
        conversationId: accepted.conversation.id,
        includeRuns: true,
      });
      assert.include(detail.runs?.[0], { status: "completed", text: "I saved the summary." });
      expect(detail.runs?.[0]?.activity).toContainEqual({
        kind: "note",
        tool: "appendToNote",
        objectId,
        revision: 3,
      });
      const history = yield* service.listNoteHistory(owner, { objectId });
      assert.equal(history.entries[0]?.author.actor, "silan");
      assert.equal(history.entries.length, 3);
      assert.equal((yield* service.getNote(owner, { objectId: unrelated })).page.revision, 1);
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  });
});

it.effect("lets Silan create a page and append to a uniquely named current-turn page", () => {
  const objectId = SilanWorkObjectId.make("named-note");
  const duplicates = [
    SilanWorkObjectId.make("first-draft"),
    SilanWorkObjectId.make("second-draft"),
  ];
  let step = 0;
  const driver = makeSilanLayer((request) => {
    const last = request.messages.at(-1);
    const result = last?.role === "tool" ? JSON.parse(last.content) : undefined;
    const actions: [string, SilanModelToolCall["arguments"]][] = [
      ["findNotes", { query: "Field Plan" }],
      ["appendToNote", { objectId, expectedRevision: 1, text: "Reviewed." }],
      ["findNotes", { query: "Draft" }],
      ["appendToNote", { objectId: duplicates[0]!, expectedRevision: 1, text: "Ambiguous." }],
      ["createNote", { title: "Next steps" }],
    ];
    if (step === 1) expect(result.pages).toMatchObject([{ objectId, revision: 1 }]);
    if (step === 2) expect(result).toMatchObject({ objectId, revision: 2 });
    if (step === 4) expect(result).toMatchObject({ error: "SilanAccessDeniedError" });
    if (step === 5) {
      expect(result).toMatchObject({ revision: 1 });
      return reply("I added the review and created Next steps.");
    }
    const [toolName, args] = actions[step]!;
    return Stream.make<ReadonlyArray<SilanModelStreamEvent>>(
      started,
      {
        type: "toolCallCompleted",
        toolCallId: `named-${step++}`,
        index: 0,
        toolName,
        arguments: args,
      },
      { type: "completed", finishReason: "tool_calls" },
    );
  });
  return Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    yield* registerOwner();
    yield* service.mutateNotes(owner, {
      commandId: CommandId.make("named-note-seed"),
      mutations: [
        { action: "create", objectId, title: "Field Plan" },
        { action: "create", objectId: duplicates[0]!, title: "Draft" },
        { action: "create", objectId: duplicates[1]!, title: "Draft" },
      ],
    });
    yield* service.createConversation(owner, {
      ...createInput,
      initialMessage: {
        content:
          'Append "Reviewed." to Field Plan, update Draft and create a new note called Next steps.',
        runRequest: { materials: [] },
      },
    });
    yield* runtime.drain("foreground");
    const found = yield* service.findNotePages(owner, { query: "Next steps" });
    expect(found.pages).toMatchObject([{ title: "Next steps", revision: 1 }]);
    const updated = yield* service.exportNoteMarkdown(owner, { objectId });
    assert.include(updated.markdown, "Reviewed.");
    assert.equal((yield* service.getNote(owner, { objectId: duplicates[0]! })).page.revision, 1);
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});

it.effect("lets Silan append to pages she created in this conversation, nowhere else", () =>
  Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const outbox = yield* SilanOutbox;
    const runs = yield* SilanRunStore;
    yield* registerOwner();
    yield* service.createConversation(owner, createInput);
    const first = yield* service.appendUserMessage(owner, generatingInput);
    assert.ok(first.runId);
    const firstJob = yield* outbox.claim("foreground");
    assert.ok(firstJob);
    assert.isTrue(yield* runs.start(firstJob.runId, firstJob.lease));
    const firstRun = yield* runs.get(firstJob.runId);
    assert.ok(firstRun);
    const created = yield* service.createRunNote(firstJob, firstRun, {
      commandId: CommandId.make("create field notes"),
      title: "Field notes",
    });
    const objectId = created.changes[0]!.objectId;
    const appended = yield* service.appendRunNote(
      firstJob,
      firstRun,
      {
        commandId: CommandId.make("append field notes"),
        objectId,
        expectedRevision: SilanRevision.make(1),
        text: "Line one.",
      },
      false,
    );
    assert.equal(appended.changes[0]?.revision, 2);
    const exported = yield* service.exportNoteMarkdown(owner, { objectId });
    assert.include(exported.markdown, "Line one.");

    const userPage = SilanWorkObjectId.make("user-page");
    yield* service.mutateNotes(owner, {
      commandId: CommandId.make("user page"),
      mutations: [{ action: "create", objectId: userPage, title: "User page" }],
    });
    const deniedUserPage = yield* service
      .appendRunNote(
        firstJob,
        firstRun,
        {
          commandId: CommandId.make("append user page"),
          objectId: userPage,
          expectedRevision: SilanRevision.make(1),
          text: "Unrequested.",
        },
        false,
      )
      .pipe(Effect.flip);
    assert.equal(deniedUserPage._tag, "SilanAccessDeniedError");

    const secondConversation = SilanConversationId.make("second-conversation");
    yield* service.createConversation(owner, {
      commandId: CommandId.make("create second"),
      conversationId: secondConversation,
      initialMessage: { content: "Another conversation." },
    });
    const second = yield* service.appendUserMessage(owner, {
      commandId: CommandId.make("queue second run"),
      conversationId: secondConversation,
      expectedRevision: SilanRevision.make(1),
      content: "Keep working.",
      runRequest: { materials: [] },
    });
    assert.ok(second.runId);
    const secondJob = yield* outbox.claim("foreground");
    assert.ok(secondJob);
    assert.isTrue(yield* runs.start(secondJob.runId, secondJob.lease));
    const secondRun = yield* runs.get(secondJob.runId);
    assert.ok(secondRun);
    const deniedOther = yield* service
      .appendRunNote(
        secondJob,
        secondRun,
        {
          commandId: CommandId.make("append other conversation"),
          objectId,
          expectedRevision: SilanRevision.make(2),
          text: "Cross-talk.",
        },
        false,
      )
      .pipe(Effect.flip);
    assert.equal(deniedOther._tag, "SilanAccessDeniedError");
  }).pipe(Effect.provide(silanLayer.pipe(Layer.provide(SqlitePersistence.layerMemory)))),
);

it.effect("uses owner Notes tools without a Notes client or conversation", () =>
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const authenticator = yield* McpHttpServer.McpClientAuthenticator;
    const authenticate = (token: string) =>
      authenticator.authenticate(
        HttpServerRequest.fromWeb(
          new Request("http://localhost/mcp", {
            headers: { authorization: `Bearer ${token}` },
          }),
        ),
      );
    const bearer = yield* auth.issueSession({ scopes: [...AuthStandardClientScopes] });
    const ownerScope = yield* authenticate(bearer.token);
    assert.equal(ownerScope?.silanOwner?.sessionId, bearer.sessionId);
    assert.ok(ownerScope);
    const guest = yield* auth.issueSession({ scopes: [AuthOrchestrationReadScope] });
    assert.isUndefined(yield* authenticate(guest.token));
    const external = yield* auth.issueMcpClientSession({
      label: "Outside agent",
      access: "full-access",
      peerLink: false,
      client: { deviceType: "bot" },
    });
    const externalScope = yield* authenticate(external.token);
    assert.ok(externalScope?.client);
    assert.isUndefined(externalScope.silanOwner);
    const mcp = yield* McpServer.McpServer;
    assert.sameMembers(
      mcp.tools.map(({ tool }) => tool.name),
      [
        "t3_notes_find_pages",
        "t3_notes_export_markdown",
        "t3_notes_create_page",
        "t3_notes_create_block",
        "t3_notes_import_markdown",
        "t3_notes_replace_markdown",
        "t3_notes_update_page",
        "t3_notes_insert_media",
        "t3_notes_create_database",
        "t3_notes_upsert_database_rows",
        "t3_notes_move_page",
        "t3_notes_set_page_lifecycle",
        "t3_notes_update_blocks",
        "t3_notes_delete_blocks",
        "t3_notes_move_blocks",
      ],
    );
    const client = McpSchema.McpServerClient.of({
      clientId: 1,
      protocolVersion: "2025-06-18",
      clientCapabilities: {},
      clientInfo: { name: "test", version: "1" },
      initializePayload: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      },
      getClient: Effect.die("unused"),
    });
    const call = (name: string, args: Record<string, unknown>, scope = ownerScope) =>
      mcp
        .callTool({ name, arguments: args })
        .pipe(
          Effect.provideService(McpSchema.McpServerClient, client),
          Effect.provideService(McpInvocationContext, scope),
        );
    const objectId = "mcp-page";
    const created = yield* call("t3_notes_create_page", {
      commandId: "mcp-create",
      objectId,
      title: "MCP Notes",
    });
    assert.notEqual(created.isError, true);
    const denied = yield* call("t3_notes_find_pages", {}, externalScope);
    assert.isTrue(denied.isError);
    const peerDenied = yield* call(
      "t3_notes_export_markdown",
      { objectId },
      { ...ownerScope, silanOwner: { ...ownerScope.silanOwner!, peerLink: true } },
    );
    assert.isTrue(peerDenied.isError);
    const appended = yield* call("t3_notes_import_markdown", {
      objectId,
      commandId: "mcp-append",
      expectedRevision: 1,
      markdown: "# Headless",
    });
    assert.notEqual(appended.isError, true);
    const found = yield* call("t3_notes_find_pages", { query: "MCP" });
    expect(found.structuredContent).toMatchObject({ pages: [{ objectId, revision: 2 }] });
    const read = yield* call("t3_notes_export_markdown", { objectId });
    assert.include(read.structuredContent, { objectId, revision: 2 });
    const exported = yield* decodeMarkdownExport(read.structuredContent);
    assert.include(exported.markdown, "# Headless");
  }).pipe(
    Effect.provide(
      McpHttpServer.layerSilanNotesToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provideMerge(McpOAuth.layerMcpClientAuthenticator),
        Layer.provideMerge(
          EnvironmentAuth.layer.pipe(
            Layer.provide(ManagedPolicy.layerTest()),
            Layer.provide(ServerSecretStore.layer),
          ),
        ),
        Layer.provideMerge(silanLayer),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provide(
          Layer.mock(ServerEnvironment.ServerEnvironment)({
            getEnvironmentId: Effect.succeed(environmentId),
          }),
        ),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "silan-notes-mcp-" })),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, identity)),
      ),
    ),
  ),
);

it.effect("round trips structured Notes through committed append-only operations", () =>
  Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    yield* registerOwner();
    const objectId = SilanWorkObjectId.make("notes-round-trip");
    const create = { commandId: CommandId.make("round-trip-create"), objectId, title: "现场记录" };
    const first = yield* service.createNotePage(owner, create);
    assert.deepEqual(yield* service.createNotePage(owner, create), first);
    assert.deepEqual(
      (yield* service.findNotePages(owner, { query: "记录" })).pages.map(
        ({ objectId }) => objectId,
      ),
      [objectId],
    );
    assert.equal((yield* service.findNotePages(owner, { query: "%_" })).pages.length, 0);
    for (const caller of [
      undefined,
      { ...owner, scopes: [AuthOrchestrationReadScope] },
      { ...owner, peerLink: true as const },
      { ...owner, subject: "mcp-client" },
    ]) {
      assert.equal(
        (yield* service.findNotePages(caller, {}).pipe(Effect.flip))._tag,
        "SilanAccessDeniedError",
      );
      const deniedWrite = yield* service
        .createNoteBlock(caller, {
          objectId,
          expectedRevision: SilanRevision.make(1),
          commandId: CommandId.make("denied-note-write"),
          text: "Unauthorized update",
        })
        .pipe(Effect.flip);
      assert.equal(deniedWrite._tag, "SilanAccessDeniedError");
    }
    const original = yield* service.getNote(owner, { objectId });
    const markdown = [
      "# 中文标题",
      "- 父项",
      "  - [x] 子任务",
      "```ts",
      "const 測試 = true;",
      "```",
      "| 列 | 值 |",
      "| --- | --- |",
      "| 一 | 二 |",
      "[链接](https://example.com) [[page:notes-round-trip|现场记录]] [[date:2026-11-18]]",
      "![图](https://example.com/photo.png)",
    ].join("\n");
    const append = {
      commandId: CommandId.make("round-trip-import"),
      objectId,
      expectedRevision: SilanRevision.make(1),
      markdown,
    };
    const imported = yield* service.importNoteMarkdown(owner, append);
    assert.deepEqual(yield* service.importNoteMarkdown(owner, append), imported);
    const mismatched = yield* service
      .importNoteMarkdown(owner, {
        ...append,
        markdown: "Different text with the same command ID",
      })
      .pipe(Effect.flip);
    assert.equal(mismatched._tag, "SilanCommandConflictError");
    const stale = yield* service
      .importNoteMarkdown(owner, { ...append, commandId: CommandId.make("stale") })
      .pipe(Effect.flip);
    assert.include(stale, {
      _tag: "SilanRevisionConflictError",
      actualRevision: SilanRevision.make(2),
    });
    const current = yield* service.getNote(owner, { objectId });
    assert.isUndefined(current.blocks.find(({ id }) => id === original.blocks[0]?.id));
    const blocks = current.blocks.flatMap(({ data }) => (data ? [data] : []));
    assert.includeMembers(
      blocks.map(({ kind }) => kind),
      ["heading1", "bullet", "todo", "code", "table"],
    );
    assert.include(
      blocks.find(({ kind }) => kind === "todo"),
      {
        checked: true,
        parent_id: blocks.find(({ kind }) => kind === "bullet")!.id,
      },
    );
    const heading = blocks.find(({ kind }) => kind === "heading1")!;
    const added = yield* service.createNoteBlock(owner, {
      commandId: CommandId.make("round-trip-block"),
      objectId,
      expectedRevision: SilanRevision.make(2),
      afterBlockId: heading.id,
      kind: "text",
      text: "插入",
    });
    const selected = yield* service.exportNoteMarkdown(owner, {
      objectId,
      blockIds: [heading.id, added.createdBlockIds![0]!],
      expectedRevision: SilanRevision.make(3),
    });
    assert.equal(selected.markdown, "# 中文标题\n插入");
    assert.deepEqual(selected.blocks, [
      { id: heading.id, kind: "heading1", text: "中文标题" },
      { id: added.createdBlockIds![0]!, kind: "text", text: "插入" },
    ]);
    const exported = yield* service.exportNoteMarkdown(owner, { objectId, limitBytes: 64 });
    assert.isAtMost(new TextEncoder().encode(exported.markdown).length, 64);
    assert.isNotNull(exported.nextCursor);
    let cursor: SilanExportNoteMarkdownResult["nextCursor"] = exported.nextCursor;
    let full = exported.markdown;
    const pagedBlockIds = (exported.blocks ?? []).map(({ id }) => id);
    while (cursor) {
      const next: SilanExportNoteMarkdownResult = yield* service.exportNoteMarkdown(owner, {
        objectId,
        cursor,
        limitBytes: 64,
      });
      full += next.markdown;
      pagedBlockIds.push(...(next.blocks ?? []).map(({ id }) => id));
      cursor = next.nextCursor;
    }
    assert.includeMembers(pagedBlockIds, [heading.id, added.createdBlockIds![0]!]);
    for (const fragment of [
      "# 中文标题",
      "- [x] 子任务",
      "```ts",
      "| 列 | 值 |",
      "[链接](https://example.com)",
      "[[page:notes-round-trip",
      "[[date:2026-11-18]]",
      "![图](https://example.com/photo.png)",
    ]) {
      assert.include(full, fragment);
    }
    const invalid = yield* service
      .importNoteMarkdown(owner, {
        ...append,
        commandId: CommandId.make("round-trip-invalid"),
        expectedRevision: SilanRevision.make(3),
        markdown: "界".repeat(16_385),
      })
      .pipe(Effect.flip);
    assert.include(invalid, { _tag: "SilanNoteError", reason: "invalidChange" });
    assert.equal((yield* service.getNote(owner, { objectId })).page.revision, 3);
    const blockedId = yield* service
      .createNoteBlock(owner, {
        commandId: CommandId.make("round-trip-reserved-id"),
        objectId,
        expectedRevision: SilanRevision.make(3),
        afterBlockId: "__proto__",
        text: "Invalid anchor",
      })
      .pipe(Effect.flip);
    assert.include(blockedId, { _tag: "SilanNoteError", reason: "invalidChange" });
    const bullet = blocks.find(({ kind }) => kind === "bullet")!;
    const child = yield* service.createNoteBlock(owner, {
      commandId: CommandId.make("round-trip-child"),
      objectId,
      expectedRevision: SilanRevision.make(3),
      parentBlockId: bullet.id,
      kind: "bullet",
      text: "另一个子项",
    });
    const changed = yield* service.getNote(owner, {
      objectId,
      sinceRevision: SilanRevision.make(3),
    });
    expect(changed.blocks).toMatchObject([
      {
        id: child.createdBlockIds?.[0],
        data: { kind: "bullet", parent_id: bullet.id },
      },
    ]);
    const copyId = SilanWorkObjectId.make("round-trip-copy");
    yield* service.createNotePage(owner, {
      ...create,
      commandId: CommandId.make("round-trip-copy"),
      objectId: copyId,
    });
    yield* service.importNoteMarkdown(owner, {
      ...append,
      commandId: CommandId.make("round-trip-copy-import"),
      objectId: copyId,
      markdown: full,
    });
    const copy = yield* service.getNote(owner, { objectId: copyId });
    const copied = copy.blocks.flatMap(({ data }) => (data ? [data] : []));
    expect(copied.find(({ kind }) => kind === "todo")).toMatchObject({
      checked: true,
      parent_id: copied.find(({ kind }) => kind === "bullet")?.id,
    });
    assert.includeMembers(
      copied.map(({ kind }) => kind),
      ["heading1", "code", "table"],
    );
    expect(copied.flatMap(({ content }) => content)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ marks: { link: "https://example.com" }, text: "链接" }),
        expect.objectContaining({ mention: { kind: "page", page_id: objectId } }),
        expect.objectContaining({ mention: { kind: "date", date: "2026-11-18" } }),
      ]),
    );
  }).pipe(Effect.provide(memoryLayer)),
);

it.effect("reports Markdown losses and rolls back an import whose history cannot be saved", () =>
  Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const sql = yield* SqlClient.SqlClient;
    yield* registerOwner();
    const source = SilanWorkObjectId.make("lossy-source");
    const target = SilanWorkObjectId.make("lossy-target");
    yield* service.mutateNotes(owner, {
      commandId: CommandId.make("lossy-seed"),
      mutations: [
        {
          action: "create",
          objectId: source,
          title: "Database",
          fields: { kind: "database" },
          blocks: [
            {
              action: "put",
              block: { id: "media", kind: "file", parent_id: null, order: 10, content: [] },
            },
            {
              action: "put",
              block: {
                id: "group",
                kind: "group",
                parent_id: null,
                order: 20,
                content: [],
                name: "Grouped",
              },
            },
            {
              action: "put",
              block: {
                id: "nested",
                kind: "text",
                parent_id: "group",
                order: 10,
                content: [{ text: "Child" }],
              },
            },
            {
              action: "put",
              block: { id: "future", kind: "text", parent_id: null, order: 30, content: [] },
            },
          ],
        },
        { action: "create", objectId: target, title: "Import target" },
      ],
    });
    yield* sql`UPDATE silan_note_blocks SET block_json=json_set(block_json, '$.kind', 'future')
      WHERE object_id=${source} AND block_id='future'`;
    const exported = yield* service.exportNoteMarkdown(owner, { objectId: source });
    assert.sameMembers(
      exported.losses.map(({ reason }) => reason),
      ["database", "group", "file", "unsupported_block"],
    );
    const command = {
      commandId: CommandId.make("lossy-import"),
      objectId: target,
      expectedRevision: SilanRevision.make(1),
      markdown: exported.markdown,
    };
    yield* sql`CREATE TRIGGER fail_note_import BEFORE INSERT ON silan_note_history
      WHEN NEW.revision = 2 BEGIN SELECT RAISE(ABORT, 'history unavailable'); END`;
    const failed = yield* service.importNoteMarkdown(owner, command).pipe(Effect.flip);
    assert.include(failed, { _tag: "SilanNoteError", reason: "saveFailed" });
    assert.equal((yield* service.getNote(owner, { objectId: target })).page.revision, 1);
    yield* sql`DROP TRIGGER fail_note_import`;
    const imported = yield* service.importNoteMarkdown(owner, command);
    assert.equal(imported.changes[0]?.revision, 2);
    const restored = yield* service.exportNoteMarkdown(owner, { objectId: target });
    for (const reason of ["database", "group", "file", "unsupported_block"]) {
      assert.include(restored.markdown, `[Notes export loss: ${reason}`);
    }
    assert.include(restored.markdown, "Child");
  }).pipe(Effect.provide(silanLayer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)))),
);

it.effect("commits bounded note edits and history across database reopen", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "silan-notes-reopen-" });
    const db = path.join(directory, "silan.sqlite");
    const fromDisk = () => silanLayer.pipe(Layer.provideMerge(SqlitePersistence.layerFromPath(db)));
    const objectId = SilanWorkObjectId.make("field-notes");
    const secondId = SilanWorkObjectId.make("second-note");
    const block = (id: string, text: string, parent_id: string | null = null) =>
      ({
        action: "put",
        block: { id, kind: "text", parent_id, order: 1, content: [{ text }] },
      }) as const;
    const command = (id: string, ...mutations: SilanMutateNotesInput["mutations"]) => ({
      commandId: CommandId.make(id),
      mutations,
    });
    const target = (revision: number) => ({
      objectId,
      expectedRevision: SilanRevision.make(revision),
    });
    const create = command(
      "notes-create",
      {
        action: "create",
        objectId,
        title: "现场记录",
        fields: { icon: "🗒️", font: "serif" },
        blocks: [block("root", "original"), block("child", "child", "root")],
      },
      { action: "create", objectId: secondId, title: "Second" },
    );
    const clientWrite = command("notes-edit-client", {
      action: "edit",
      ...target(1),
      title: "Written by client",
    });
    const otherWrite = command("notes-edit-other", {
      action: "edit",
      ...target(1),
      title: "Written on the other device",
    });
    const largeText = "中文🌿".repeat(500) + "x".repeat(11_000);
    const editBlock = command("notes-edit-block", {
      action: "edit",
      ...target(2),
      fields: { font: null, full_width: true },
      blocks: [block("root", largeText), { action: "delete", blockId: "child" }],
    });

    const { created, edited, firstPage } = yield* Effect.gen(function* () {
      const client = yield* notesRpc(owner);
      const service = yield* SilanService.SilanService;
      yield* registerOwner();
      yield* registerOwner(otherOwner);
      const otherClient = yield* notesRpc(otherOwner);
      assert.isFalse(
        isNoteMutation(
          command("oversized", {
            action: "create",
            objectId,
            title: "",
            blocks: [block("too-large", "字".repeat(6_000))],
          }),
        ),
      );
      const created = yield* client.mutate(decodeNoteMutation(create));
      assert.deepEqual(yield* otherClient.mutate(create), created);
      const firstPage = yield* client.get({ objectId, limit: 1 });
      encodeNotePage(firstPage);
      assert.lengthOf(firstPage.blocks, 1);
      assert.include(firstPage.page.fields, { icon: "🗒️", font: "serif" });
      assert.ok(firstPage.nextCursor);
      const secondPage = yield* client.get({
        objectId,
        limit: 1,
        cursor: firstPage.nextCursor,
      });
      assert.lengthOf(secondPage.blocks, 1);
      assert.notEqual(secondPage.blocks[0]?.id, firstPage.blocks[0]?.id);
      assert.isNull(secondPage.nextCursor);

      const first = yield* client.list({ limit: 1 });
      assert.deepEqual(
        first.pages.map(({ id }) => id),
        [objectId],
      );
      assert.ok(first.nextCursor);
      const second = yield* client.list({
        limit: 1,
        after: first.nextCursor,
      });
      assert.deepEqual(
        second.pages.map(({ id }) => id),
        [secondId],
      );
      assert.isNull(second.nextCursor);

      const rolledBack = yield* client
        .mutate(
          command(
            "notes-rollback",
            {
              action: "edit",
              objectId: secondId,
              expectedRevision: SilanRevision.make(1),
              title: "do not commit",
            },
            { action: "edit", ...target(1), blocks: [block("root", "cycle", "child")] },
          ),
        )
        .pipe(Effect.flip);
      expect(rolledBack).toMatchObject({ _tag: "SilanNoteError", reason: "invalidChange" });
      assert.equal((yield* client.get({ objectId: secondId })).page.title, "Second");

      const outcomes = yield* Effect.all(
        [
          client.mutate(clientWrite).pipe(Effect.exit),
          otherClient.mutate(otherWrite).pipe(Effect.exit),
        ],
        { concurrency: 2 },
      );
      assert.lengthOf(outcomes.filter(Exit.isSuccess), 1);
      const [failure] = outcomes.filter(Exit.isFailure);
      expect(failure).toMatchObject({
        cause: {
          reasons: [
            {
              error: {
                _tag: "SilanRevisionConflictError",
                objectId,
                expectedRevision: 1,
                actualRevision: 2,
              },
            },
          ],
        },
      });
      const stalePage = yield* client
        .get({
          objectId,
          cursor: firstPage.nextCursor,
        })
        .pipe(Effect.flip);
      expect(stalePage).toMatchObject({ _tag: "SilanRevisionConflictError", actualRevision: 2 });

      const edited = yield* service.mutateNotes(otherOwner, editBlock, "silan");
      assert.equal(edited.changes[0]?.revision, 3);
      assert.equal(edited.receipt.commandId, editBlock.commandId);
      return { created, edited, firstPage };
    }).pipe(Effect.provide(fromDisk()));

    const deleted = yield* Effect.gen(function* () {
      const client = yield* notesRpc(owner);
      const service = yield* SilanService.SilanService;
      const reopened = yield* client.get({ objectId });
      encodeNotePage(reopened);
      assert.equal(reopened.page.revision, 3);
      assert.include(reopened.page.fields, { icon: "🗒️", full_width: true });
      assert.isUndefined(reopened.page.fields?.font);
      assert.deepEqual(
        reopened.page.participants.map(({ actor }) => actor),
        ["client", "silan"],
      );
      assert.deepEqual(reopened.blocks[0]?.data?.content, [{ text: largeText }]);
      assert.deepStrictEqual(yield* service.mutateNotes(owner, editBlock, "silan"), edited);
      expect(yield* client.mutate(editBlock).pipe(Effect.flip)).toMatchObject({
        _tag: "SilanCommandConflictError",
      });

      const delta = yield* client.get({
        objectId,
        sinceRevision: firstPage.page.revision,
      });
      assert.deepEqual(
        delta.blocks.map(({ id, data }) => [id, data === null]),
        [
          ["child", true],
          ["root", false],
        ],
      );
      const history = yield* client.history({ objectId, limit: 1 });
      expect(history.entries).toMatchObject([
        {
          revision: 3,
          author: { principalId: "local-owner", actor: "silan" },
          removedBlockIds: ["child"],
        },
      ]);
      assert.ok(history.nextCursor);
      const older = yield* client.history({
        objectId,
        limit: 1,
        before: history.nextCursor,
      });
      assert.equal(older.entries[0]?.revision, 2);
      const head = yield* client.version({
        objectId,
        revision: reopened.page.revision,
        limit: 1,
      });
      assert.lengthOf(head.parts, 1);
      assert.equal(head.nextCursor, 0);
      const tail = yield* client.version({
        objectId,
        revision: reopened.page.revision,
        afterPart: head.nextCursor ?? 0,
      });
      const version = versionOfParts(
        [...head.parts, ...tail.parts].map((part) => [String(part.part), part]),
      );
      assert.deepEqual(version?.snapshot.block_tree.by_id.root?.content, [{ text: largeText }]);

      const lock = (id: string, revision: number, readOnly: boolean) =>
        client.mutate(command(id, { action: "setReadOnly", ...target(revision), readOnly }));
      yield* lock("notes-lock", 3, true);
      const blocked = yield* client
        .mutate(
          command("notes-blocked", {
            action: "edit",
            ...target(4),
            title: "read only",
          }),
        )
        .pipe(Effect.flip);
      expect(blocked).toMatchObject({ _tag: "SilanNoteError", reason: "readOnly" });
      yield* lock("notes-unlock", 4, false);

      const lifecycle = (
        action: Extract<
          SilanNoteMutation["action"],
          "archive" | "trash" | "restore" | "permanentlyDelete"
        >,
        revision: number,
      ) => client.mutate(command(`notes-${action}`, { action, ...target(revision) }));
      yield* lifecycle("archive", 5);
      assert.lengthOf((yield* client.list({ lifecycle: "archived" })).pages, 1);
      yield* lifecycle("trash", 6);
      assert.equal((yield* client.get({ objectId })).page.lifecycle, "trashed");
      yield* lifecycle("restore", 7);
      assert.equal((yield* client.get({ objectId })).page.lifecycle, "active");
      return yield* lifecycle("permanentlyDelete", 8);
    }).pipe(Effect.provide(fromDisk()));

    yield* Effect.gen(function* () {
      const client = yield* notesRpc(owner);
      const sql = yield* SqlClient.SqlClient;
      assert.deepStrictEqual(
        yield* client.mutate(
          command("notes-permanentlyDelete", {
            action: "permanentlyDelete",
            ...target(8),
          }),
        ),
        deleted,
      );
      const store = yield* SilanStore.SilanStore;
      assert.equal(yield* store.readScopeContextEpoch(owner), 1);
      expect(yield* client.get({ objectId }).pipe(Effect.flip)).toMatchObject({
        _tag: "SilanNoteError",
        reason: "notFound",
        deletedRevision: 9,
      });
      const [remaining] = yield* sql`
        SELECT
          (SELECT count(*) FROM silan_note_pages WHERE object_id = ${objectId}) AS pages,
          (SELECT count(*) FROM silan_note_blocks WHERE object_id = ${objectId}) AS blocks,
          (SELECT count(*) FROM silan_note_history WHERE object_id = ${objectId}) AS history,
          (SELECT count(*) FROM silan_note_history_parts WHERE object_id = ${objectId}) AS parts
      `;
      assert.deepEqual(remaining, { pages: 0, blocks: 0, history: 0, parts: 0 });
      assert.deepStrictEqual(yield* client.mutate(create), created);
    }).pipe(Effect.provide(fromDisk()));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("forks visible dialogue into its own conversation and continues from the branch", () => {
  const requests: SilanModelRequest[] = [];
  const driver = makeSilanLayer((request) => {
    requests.push(request);
    return reply(requests.length === 1 ? "Original answer" : "Branch answer");
  });
  return Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const original = yield* service.createConversation(owner, {
      ...createInput,
      initialMessage: { content: "Shared question", runRequest: { materials: [] } },
    });
    assert.ok(original.message && original.runId);
    yield* runtime.drain("foreground");
    const source = yield* service.appendUserMessage(owner, {
      ...appendInput,
      expectedRevision: original.conversation.revision,
      content: "Only in the original",
    });
    const unified = yield* UnifiedMemoryStore;
    const experiences = yield* SilanExperiences;
    const memOwner = { environmentId, ownerScope: original.conversation.ownerScope };
    const origExp = yield* experiences.captureMessage(
      { ...memOwner, conversationId: original.conversation.id },
      original.message.id,
      DateTime.formatIso(yield* DateTime.now),
    );
    const origSource = {
      kind: "userMessage" as const,
      id: origExp.experienceId,
      revision: origExp.experienceRevision,
    };
    const sharedEntry = yield* unified.record(memOwner, {
      scope: { kind: "conversation", conversationId: original.conversation.id },
      conversationId: original.conversation.id,
      kind: "preference",
      origin: "userStated",
      author: { kind: "user", principalId: original.conversation.createdByPrincipalId },
      source: origSource,
      body: "Inventory is packed",
    });
    yield* unified.record(memOwner, {
      scope: { kind: "conversation", conversationId: original.conversation.id },
      conversationId: original.conversation.id,
      kind: "preference",
      origin: "silanInferred",
      author: { kind: "silan" },
      inferenceCategory: "emotion",
      source: origSource,
      body: "Inventory concern is upsetting",
    });
    const fork = {
      commandId: CommandId.make("fork after reply"),
      conversationId: source.conversation.id,
      messageId: original.message.id,
      includeReply: true,
    };
    const branch = yield* service.forkConversation(owner, fork);
    assert.notEqual(branch.conversation.id, original.conversation.id);
    assert.deepEqual(yield* service.forkConversation(owner, fork), branch);
    const copied = yield* service.getConversation(owner, {
      conversationId: branch.conversation.id,
      includeRuns: true,
    });
    assert.deepEqual(
      copied.messages.map(({ content }) => content),
      ["Shared question"],
    );
    assert.notEqual(copied.messages[0]?.id, original.message.id);
    assert.deepEqual(
      copied.runs?.map(({ text }) => text),
      ["Original answer"],
    );
    assert.deepEqual(
      (yield* unified.search(memOwner, {
        actor: { kind: "silan", conversationId: branch.conversation.id },
        query: "Inventory",
      })).map((entry) => entry.id),
      [sharedEntry.id],
    );
    yield* service.mutateMemoryEntry(owner, {
      commandId: CommandId.make("retract reference"),
      change: {
        action: "retract",
        memoryId: sharedEntry.id,
        expectedRevision: sharedEntry.revision,
      },
    });
    assert.deepEqual(
      yield* unified.search(memOwner, {
        actor: { kind: "silan", conversationId: branch.conversation.id },
        query: "Inventory",
      }),
      [],
    );
    yield* service.appendUserMessage(owner, {
      ...appendInput,
      conversationId: branch.conversation.id,
      commandId: CommandId.make("append to branch"),
      expectedRevision: branch.conversation.revision,
      content: "Only in the branch",
      runRequest: { materials: [] },
    });
    yield* runtime.drain("foreground");
    assert.deepEqual(
      requests[1]?.messages.filter(({ role }) => role !== "system").map(({ content }) => content),
      ["Shared question", "Original answer", "Only in the branch"],
    );
    const current = yield* service.getConversation(owner, {
      conversationId: original.conversation.id,
    });
    assert.deepEqual(
      current.messages.map(({ content }) => content),
      ["Only in the original", "Shared question"],
    );
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});

it.effect(
  "runs a bounded subtask using only its supplied excerpts and charges usage to the parent",
  () => {
    let requests = 0;
    const driver = makeSilanLayer((request) => {
      requests += 1;
      if (requests === 1) {
        assert.ok(request.tools?.some(({ name }) => name === "delegateSubtask"));
        return toolReply("delegateSubtask", {
          task: "Summarize the excerpt",
          materials: ["The inventory contains three boxes."],
        });
      }
      if (requests === 2) {
        assert.deepEqual(
          request.tools?.map(({ name }) => name),
          ["inspectSubtaskMaterial"],
        );
        const context = JSON.stringify(request.messages);
        assert.include(context, "Summarize the excerpt");
        assert.notInclude(context, "Private parent context");
        return toolReply("inspectSubtaskMaterial", { index: 0 });
      }
      if (requests === 3) {
        assert.include(request.messages.at(-1)?.content, "The inventory contains three boxes.");
        const blockedTools = ["saveMemory", "proposeWorkingRule", "startWork", "delegateSubtask"];
        return Stream.fromIterable<SilanModelStreamEvent>([
          started,
          ...blockedTools.map((toolName, index) => ({
            type: "toolCallCompleted" as const,
            toolName,
            index,
            toolCallId: toolName,
            arguments: {},
          })),
          { type: "completed", finishReason: "tool_calls" },
        ]);
      }
      if (requests === 4) {
        assert.include(request.messages.at(-1)?.content, "toolUnavailable");
        return Stream.fromIterable<SilanModelStreamEvent>([
          started,
          { type: "textDelta", text: "There are three boxes." },
          {
            ...completed,
            usage: { inputTokens: 800, outputTokens: 10, totalTokens: 810, costUsd: 1 },
          },
        ]);
      }
      assert.isUndefined(request.tools);
      assert.include(request.messages.at(-1)?.content, "There are three boxes.");
      assert.include(request.messages.at(-1)?.content, "The inventory contains three boxes.");
      return reply("I found three boxes.");
    });
    return Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const hooks = yield* SilanHooks;
      const phases: string[] = [];
      for (const phase of ["preTool", "postTool", "turnEnd", "runEnd"] as const) {
        yield* hooks.register(phase, "record lifecycle", () =>
          Effect.sync(() => void phases.push(phase)),
        );
      }
      const { conversation } = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: { content: "Private parent context", runRequest: { materials: [] } },
      });
      yield* runtime.drain("foreground");
      assert.deepEqual(phases, ["preTool", "postTool", "turnEnd", "turnEnd", "runEnd"]);
      const { runs } = yield* service.getConversation(owner, {
        conversationId: conversation.id,
        includeRuns: true,
      });
      assert.include(runs?.[0], { text: "I found three boxes.", budgetLimited: true });
      assert.includeDeepMembers(
        [...(runs?.[0]?.activity ?? [])],
        [
          { kind: "subtask", status: "completed", target: "Summarize the excerpt", durationMs: 0 },
          { kind: "budget", limit: "cost" },
        ],
      );
      // Five model calls ran (parent rounds plus the delegated subtask); only the
      // subtask's final call reported usage, and it all lands on the parent run.
      assert.include(runs?.[0]?.usage, {
        modelCalls: 5,
        inputTokens: 800,
        outputTokens: 10,
        costUsd: 1,
      });
      assert.isUndefined(runs?.[0]?.usage?.cachedInputTokens);
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  },
);

const fixtureMcp = (
  call: (tool: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<string>,
) =>
  SilanMcp.layer.pipe(
    Layer.provide(
      Layer.succeed(SilanMcp.SilanMcpConnector, {
        connect: async () => {
          const server = new McpFixtureServer(
            { name: "fixture", version: "1" },
            { capabilities: { tools: {} } },
          );
          server.setRequestHandler(ListToolsRequestSchema, async () => ({
            tools: [
              {
                name: "lookup",
                description: "Read fixture records",
                inputSchema: { type: "object" },
                annotations: { readOnlyHint: true },
              },
              {
                name: "update",
                description: "Update a fixture record",
                inputSchema: { type: "object" },
                annotations: { readOnlyHint: false },
              },
            ],
          }));
          server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => ({
            content: [
              { type: "text", text: await call(params.name, params.arguments ?? {}, signal) },
            ],
          }));
          const [client, transport] = InMemoryTransport.createLinkedPair();
          await server.connect(transport);
          return client;
        },
      }),
    ),
    Layer.provide(NodeCrypto.layer),
  );
const configureMcp = Effect.fn("SilanTest.configureMcp")(function* (tool: "lookup" | "update") {
  const silan = yield* SilanService.SilanService;
  const {
    servers: [entry],
  } = yield* silan.configureMcp(owner, {
    action: "add",
    name: "Fixture",
    transport: { kind: "http", url: "http://fixture.test/mcp" },
  });
  assert.ok(entry);
  return yield* silan.configureMcp(owner, {
    action: "setTool",
    serverId: entry.id,
    tool,
    enabled: true,
    category: tool === "lookup" ? "read" : "write",
  });
});

it.effect("uses the dynamic MCP inventory and compacts large tool results", () => {
  const requests: SilanModelRequest[] = [];
  const calls: string[] = [];
  const output = 'x"'.repeat(1800);
  const driver = makeSilanLayer(
    (request) => {
      requests.push(request);
      const external = request.tools?.find(({ name }) => name.startsWith("mcp_"));
      if (!external) return reply("No external tools are enabled.");
      if (requests.length > 4) return reply("The records are ready.");
      return toolReply(external.name, { page: requests.length });
    },
    true,
    32_768,
  );
  const setup = driver.pipe(
    Layer.provide(
      fixtureMcp(async (tool) => {
        calls.push(tool);
        return output;
      }),
    ),
    Layer.provide(SqlitePersistence.layerMemory),
  );
  return Effect.gen(function* () {
    yield* registerOwner();
    const silan = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const { conversation } = yield* silan.createConversation(owner, {
      ...createInput,
      initialMessage: { content: "Check fixture records", runRequest: { materials: [] } },
    });
    yield* runtime.drain("foreground");
    yield* configureMcp("lookup");
    yield* silan.appendUserMessage(owner, {
      ...appendInput,
      expectedRevision: conversation.revision,
      content: "Check those records again",
      runRequest: { materials: [] },
    });
    yield* runtime.drain("foreground");
    assert.deepEqual(
      calls,
      ["lookup", "lookup", "lookup"],
      JSON.stringify(
        requests.map(({ tools, messages }) => ({
          external: tools?.filter(({ name }) => name.startsWith("mcp_")),
          last: messages.at(-1)?.role,
        })),
      ),
    );
    assert.deepEqual(requests[0]?.messages[0], requests[1]?.messages[0]);
    assert.notInclude(dynamicContextText(requests[0]?.messages), "Read fixture records");
    assert.include(dynamicContextText(requests[1]?.messages), "Read fixture records");
    assert.isUndefined(
      requests[1]?.tools?.find(({ name }) => name.startsWith("mcp_"))?.description,
    );
    assert.isTrue(
      requests
        .slice(1)
        .some(({ messages }) =>
          messages.some(
            ({ content }) =>
              content?.includes("compactedToolResults") && content.includes("resultTokens"),
          ),
        ),
    );
    for (const request of requests) {
      assert.isAtMost(
        estimateSilanInput(request.messages, request.tools) + (request.maxTokens ?? 0),
        32_768,
      );
    }
  }).pipe(Effect.provide(setup));
});

it.effect.each(["timeout", "stop", "restart", "success"] as const)(
  "requires a one-call Work grant for MCP writes and handles %s",
  (scenario) =>
    Effect.gen(function* () {
      const startedCall = yield* Deferred.make<void>();
      const cancelled = yield* Deferred.make<void>();
      const sent: Record<string, unknown>[] = [];
      let rounds = 0;
      let alias = "";
      const driver = makeSilanLayer((request) => {
        const external = request.tools?.find(({ name }) => name.startsWith("mcp_"));
        rounds += 1;
        if (rounds === 1) {
          assert.isUndefined(external);
          assert.notInclude(dynamicContextText(request.messages), "Update a fixture record");
          return toolReply("proposeMcpWrite", {
            server: "Fixture",
            tool: "update",
            arguments: { item: "approved" },
            goal: "Update one record",
            askUser: true,
            approvalReason: "The write needs the owner's decision.",
          });
        }
        if (rounds === 2) {
          assert.isUndefined(external);
          return reply("Please approve the change.");
        }
        if (rounds === 3) {
          assert.ok(external);
          alias = external.name;
          return toolReply(alias, { item: "altered" });
        }
        if (rounds === 4) {
          assert.equal(external?.name, alias);
          assert.include(request.messages.at(-1)?.content, "mcpUnavailable");
          return toolReply(alias, { item: "approved" });
        }
        assert.isUndefined(external);
        if (scenario !== "success") {
          assert.include(JSON.stringify(request.messages), "unknown");
        }
        return reply("Checked the status.");
      });
      const serviceLayer = driver.pipe(
        Layer.provide(
          fixtureMcp(async (_tool, args, signal) => {
            sent.push(args);
            if (scenario === "success") return "Updated";
            return new Promise<string>((_resolve, reject) => {
              signal.addEventListener(
                "abort",
                () => {
                  Deferred.doneUnsafe(cancelled, Effect.void);
                  reject(signal.reason);
                },
                { once: true },
              );
              Deferred.doneUnsafe(startedCall, Effect.void);
            });
          }),
        ),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "silan-mcp-work-" })),
        Layer.provide(NodeServices.layer),
      );
      yield* Effect.gen(function* () {
        yield* registerOwner();
        const silan = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const sql = yield* SqlClient.SqlClient;
        yield* configureMcp("update");
        const { conversation } = yield* silan.createConversation(owner, {
          ...createInput,
          initialMessage: { content: "Update the fixture record.", runRequest: { materials: [] } },
        });
        yield* runtime.drain("foreground");
        assert.deepEqual(sent, []);
        const {
          works: [proposed],
        } = yield* silan.listWork(owner, { conversationId: conversation.id });
        assert.ok(proposed);
        assert.deepEqual(proposed.mcpOperation?.arguments, { item: "approved" });
        yield* silan.approveWork(owner, {
          conversationId: conversation.id,
          workId: proposed.id,
          expectedRevision: proposed.revision,
          commandId: CommandId.make("approve MCP fixture"),
        });
        const next = yield* silan.appendUserMessage(owner, {
          ...appendInput,
          expectedRevision: conversation.revision,
          content: "Apply the approved update.",
          runRequest: { materials: [] },
        });
        assert.ok(next.runId);
        if (scenario === "success") {
          yield* runtime.drain("foreground");
        } else {
          const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
          yield* awaitToolMilestone(startedCall, worker, "MCP write sent");
          if (scenario === "timeout") {
            yield* TestClock.adjust("30 seconds");
          } else if (scenario === "stop") {
            yield* silan.stopRun(owner, {
              runId: next.runId,
              conversationId: conversation.id,
              commandId: CommandId.make("stop MCP"),
            });
          } else {
            yield* runtime.recover;
          }
          if (scenario === "restart") {
            // Server recovery may run after losing the original worker and its transport.
            yield* Fiber.interrupt(worker);
          } else {
            yield* Deferred.await(cancelled);
            yield* Fiber.join(worker);
          }
        }
        assert.deepEqual(sent, [{ item: "approved" }]);
        const journal = yield* sql<{
          state: string;
        }>`SELECT state FROM silan_action_journal WHERE run_id = ${next.runId}
        AND tool GLOB 'mcp_*' AND state != 'finished'`;
        assert.deepEqual(
          journal.map(({ state }) => state),
          [scenario === "success" ? "committed" : "unknown"],
        );
        if (scenario === "restart" || scenario === "stop") {
          const continued = yield* silan.appendUserMessage(owner, {
            conversationId: conversation.id,
            commandId: CommandId.make("continue MCP"),
            expectedRevision: next.conversation.revision,
            continueFromRunId: next.runId,
          });
          assert.ok(continued.runId);
          yield* runtime.drain("foreground");
          assert.deepEqual(sent, [{ item: "approved" }]);
        }
      }).pipe(Effect.provide(serviceLayer));
    }),
);

const delegationLayerForTest = (silanDelegation: object) =>
  workLayer.pipe(
    Layer.provideMerge(
      ServerSettings.ServerSettingsService.layerTest({ silanDelegation } as never),
    ),
  );

it.effect("self-approves inside scope and records by=silan", () =>
  Effect.gen(function* () {
    const { propose, proposal } = yield* prepareWork(false, ["read", "write"]);
    const { result } = yield* propose("self-approve", {
      ...proposal,
      askUser: false,
      approvalReason: "Reversible edits inside the Work directory.",
    });
    const { work } = result;
    assert.equal(work.status, "approved");
    assert.equal(work.approval?.by, "silan");
    assert.equal(work.approval?.decision, "selfApproved");
    assert.equal(work.approval?.reason, "Reversible edits inside the Work directory.");
    assert.equal(work.approval?.parameterHash.length, 64);
    assert.equal(work.approval?.scope.approval, "silan");
    assert.match(work.resource.directory, /silan[/\\]work/u);
    assert.ok(work.resource.directory.length > "silan/work".length);
  }).pipe(Effect.provide(delegationLayerForTest({}))),
);

it.effect("keeps askUser true pending with a userRequested reason", () =>
  Effect.gen(function* () {
    const { propose, proposal } = yield* prepareWork(false, ["read", "write"]);
    const { result } = yield* propose("ask", {
      ...proposal,
      askUser: true,
      approvalReason: "Recipient is ambiguous.",
    });
    assert.equal(result.work.status, "proposed");
    assert.equal(result.work.approval?.decision, "asked");
    assert.include(result.work.approval?.pendingReasons ?? [], "userRequested");
  }).pipe(Effect.provide(delegationLayerForTest({}))),
);

it.effect("narrows a self-approved Work to the scope cap and records the clamp", () =>
  Effect.gen(function* () {
    const { propose, proposal } = yield* prepareWork(false, ["read", "write"]);
    const { result } = yield* propose("clamp", {
      ...proposal,
      askUser: false,
      approvalReason: "Reversible edits inside the Work directory.",
      budget: 4,
      expiresInMinutes: 45,
    });
    const { work } = result;
    assert.equal(work.status, "approved");
    assert.equal(work.approval?.decision, "selfApproved");
    assert.equal(work.budget, 3);
    assert.deepEqual(work.approval?.clamped, { budget: [4, 3] });
    const { result: asked } = yield* propose("clamp asks instead", {
      ...proposal,
      askUser: true,
      approvalReason: "Above the cap.",
      budget: 4,
      expiresInMinutes: 45,
    });
    assert.equal(asked.work.status, "proposed");
    assert.equal(asked.work.budget, 4);
    assert.isUndefined(asked.work.approval?.clamped);
    assert.include(asked.work.approval?.pendingReasons ?? [], "attemptsExceeded");
  }).pipe(Effect.provide(delegationLayerForTest({}))),
);

it.effect("askBefore rule hit keeps proposed despite askUser false", () =>
  Effect.gen(function* () {
    const { propose, proposal } = yield* prepareWork(false, ["read", "write"]);
    const { result } = yield* propose("rule-hit", {
      ...proposal,
      askUser: false,
      approvalReason: "Silan judged it safe.",
      actions: ["send"],
    });
    assert.equal(result.work.status, "proposed");
    assert.include(result.work.approval?.pendingReasons ?? [], "askBefore");
    assert.deepEqual(result.work.approval?.matchedAskRule, {
      kind: "action",
      action: "send",
    });
  }).pipe(
    Effect.provide(delegationLayerForTest({ askBefore: [{ kind: "action", action: "send" }] })),
  ),
);

it.effect("approval mode user keeps every proposal pending", () =>
  Effect.gen(function* () {
    const { propose, proposal } = yield* prepareWork(false, ["read", "write"]);
    const { result } = yield* propose("user-mode", {
      ...proposal,
      askUser: false,
      approvalReason: "In scope.",
    });
    assert.equal(result.work.status, "proposed");
    assert.include(result.work.approval?.pendingReasons ?? [], "approvalMode");
  }).pipe(Effect.provide(delegationLayerForTest({ approval: "user" }))),
);

it.effect("user approval records by=user on a pending proposal", () =>
  Effect.gen(function* () {
    const { approved } = yield* prepareWork(false, ["read", "write"]);
    const { work } = yield* approved();
    assert.equal(work.status, "approved");
    assert.equal(work.approval?.by, "user");
    assert.equal(work.approval?.parameterHash.length, 64);
  }).pipe(Effect.provide(delegationLayerForTest({ approval: "user" }))),
);

const mcpTarget = { server: "Fixture", tool: "update" } as const;
const mcpWriteProposal = (overrides: Partial<SilanWorkProposal> = {}): SilanWorkProposal => ({
  title: "MCP write",
  goal: "Update one record",
  askUser: false,
  approvalReason: "The user asked for this exact write.",
  categories: ["write"],
  budget: 1,
  expiresInMinutes: 30,
  mcpOperation: {
    tool: `mcp_${"a".repeat(16)}_${"b".repeat(24)}`,
    label: "Fixture/update",
    arguments: { item: "approved" },
  },
  ...overrides,
});

it.effect("self-approves an MCP write inside scope like other Work", () =>
  Effect.gen(function* () {
    const { policy, authorize, source } = yield* prepareWork();
    const { result } = yield* policy.propose(
      authorize,
      source,
      CommandId.make("mcp-self-approve"),
      mcpWriteProposal(),
      mcpTarget,
    );
    const { work } = result;
    assert.equal(work.status, "approved");
    assert.equal(work.executor.kind, "silanMcp");
    assert.equal(work.approval?.by, "silan");
    assert.equal(work.approval?.decision, "selfApproved");
    assert.equal(work.approval?.reason, "The user asked for this exact write.");
    assert.isUndefined(work.approval?.pendingReasons);
  }).pipe(Effect.provide(delegationLayerForTest({}))),
);

it.effect.each([
  { reason: "approvalMode", settings: { approval: "user" } },
  { reason: "askBefore", settings: { askBefore: [{ kind: "mcp", server: "Fixture" }] } },
  {
    reason: "askBefore",
    settings: { askBefore: [{ kind: "mcp", server: "Fixture", tool: "update" }] },
  },
  {
    reason: "askBefore",
    settings: { askBefore: [{ kind: "action", action: "send" }] },
    actions: ["send"],
  },
] as const)("keeps an MCP write pending on %s", ({ reason, settings, ...rest }) =>
  Effect.gen(function* () {
    const { policy, authorize, source } = yield* prepareWork();
    const { result } = yield* policy.propose(
      authorize,
      source,
      CommandId.make("mcp-pending"),
      mcpWriteProposal(rest),
      mcpTarget,
    );
    const { work } = result;
    assert.equal(work.status, "proposed");
    assert.equal(work.approval?.decision, "asked");
    assert.include(work.approval?.pendingReasons ?? [], reason);
    if (reason === "askBefore") assert.ok(work.approval?.matchedAskRule);
  }).pipe(Effect.provide(delegationLayerForTest(settings))),
);

it.effect("an mcp askBefore rule misses a different server or tool", () =>
  Effect.gen(function* () {
    const { policy, authorize, source } = yield* prepareWork();
    for (const [key, target] of [
      ["other-server", { server: "Other", tool: "update" }],
      ["other-tool", { server: "Fixture", tool: "lookup" }],
    ] as const) {
      const { result } = yield* policy.propose(
        authorize,
        source,
        CommandId.make(key),
        mcpWriteProposal(),
        target,
      );
      assert.equal(result.work.status, "approved", key);
      assert.isUndefined(result.work.approval?.matchedAskRule);
    }
  }).pipe(
    Effect.provide(
      delegationLayerForTest({ askBefore: [{ kind: "mcp", server: "Fixture", tool: "update" }] }),
    ),
  ),
);

it.effect("an MCP write the model asked about stays proposed with userRequested", () =>
  Effect.gen(function* () {
    const { policy, authorize, source } = yield* prepareWork();
    const { result } = yield* policy.propose(
      authorize,
      source,
      CommandId.make("mcp-ask"),
      mcpWriteProposal({ askUser: true, approvalReason: "The recipient is ambiguous." }),
      mcpTarget,
    );
    assert.equal(result.work.status, "proposed");
    assert.equal(result.work.approval?.decision, "asked");
    assert.include(result.work.approval?.pendingReasons ?? [], "userRequested");
  }).pipe(Effect.provide(delegationLayerForTest({}))),
);

it.effect("keeps proposeMcpWrite unavailable while no write tool is enabled", () =>
  Effect.gen(function* () {
    let rounds = 0;
    const driver = makeSilanLayer((request) => {
      rounds += 1;
      if (rounds === 1) {
        assert.isUndefined(request.tools?.find(({ name }) => name === "proposeMcpWrite"));
        return toolReply("proposeMcpWrite", {
          server: "Fixture",
          tool: "update",
          arguments: { item: "x" },
          goal: "Update one record",
          askUser: false,
          approvalReason: "Tried anyway.",
        });
      }
      assert.include(request.messages.at(-1)?.content, "unknownTool");
      return reply("The write tool is not enabled.");
    });
    yield* Effect.gen(function* () {
      yield* registerOwner();
      const silan = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* configureMcp("lookup");
      const { conversation } = yield* silan.createConversation(owner, {
        ...createInput,
        initialMessage: { content: "Update the fixture record.", runRequest: { materials: [] } },
      });
      yield* runtime.drain("foreground");
      assert.deepEqual(
        (yield* silan.listWork(owner, { conversationId: conversation.id })).works,
        [],
      );
    }).pipe(
      Effect.provide(
        driver.pipe(
          Layer.provide(fixtureMcp(async () => "Done")),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "silan-mcp-off-" })),
          Layer.provide(NodeServices.layer),
        ),
      ),
    );
  }),
);

it.effect("runs a self-approved MCP write once and rejects repeats and altered arguments", () =>
  Effect.gen(function* () {
    const sent: Record<string, unknown>[] = [];
    let rounds = 0;
    let alias = "";
    const driver = makeSilanLayer((request) => {
      const external = request.tools?.find(({ name }) => name.startsWith("mcp_"));
      rounds += 1;
      if (rounds === 1) {
        assert.isUndefined(external);
        const dynamic = dynamicContextJson(request.messages) as {
          externalMcp?: { proposableWrites?: ReadonlyArray<{ server: string; tool: string }> };
        };
        assert.deepEqual(
          dynamic.externalMcp?.proposableWrites?.map(({ server, tool }) => [server, tool]),
          [["Fixture", "update"]],
        );
        return toolReply("proposeMcpWrite", {
          server: "Fixture",
          tool: "update",
          arguments: { item: "approved" },
          goal: "Update one record",
          askUser: false,
          approvalReason: "The user asked for this exact write.",
        });
      }
      if (rounds === 2) {
        assert.ok(external);
        alias = external.name;
        assert.include(request.messages.at(-1)?.content, '"status":"approved"');
        return toolReply(alias, { item: "altered" });
      }
      if (rounds === 3) {
        assert.equal(external?.name, alias);
        assert.include(request.messages.at(-1)?.content, "mcpUnavailable");
        return toolReply(alias, { item: "approved" });
      }
      if (rounds === 4) {
        assert.isUndefined(external);
        return toolReply(alias, { item: "approved" });
      }
      assert.isUndefined(external);
      return reply("The update is done.");
    });
    yield* Effect.gen(function* () {
      yield* registerOwner();
      const silan = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* configureMcp("update");
      const { conversation } = yield* silan.createConversation(owner, {
        ...createInput,
        initialMessage: { content: "Update the fixture record.", runRequest: { materials: [] } },
      });
      yield* runtime.drain("foreground");
      assert.deepEqual(sent, [{ item: "approved" }]);
      const {
        works: [work],
      } = yield* silan.listWork(owner, { conversationId: conversation.id });
      assert.ok(work);
      assert.equal(work.status, "completed");
      assert.equal(work.approval?.by, "silan");
      assert.equal(work.approval?.decision, "selfApproved");
      assert.equal(work.approval?.reason, "The user asked for this exact write.");
      const { runs } = yield* silan.getConversation(owner, {
        conversationId: conversation.id,
        includeRuns: true,
      });
      expect(runs?.[0]?.activity).toContainEqual(
        expect.objectContaining({
          kind: "tool",
          tool: "proposeMcpWrite",
          target: "Fixture/update",
          mutating: true,
        }),
      );
      expect(runs?.[0]?.activity).toContainEqual(
        expect.objectContaining({
          kind: "tool",
          tool: alias,
          mutating: true,
        }),
      );
    }).pipe(
      Effect.provide(
        driver.pipe(
          Layer.provide(
            fixtureMcp(async (_tool, args) => {
              sent.push(args);
              return "Updated";
            }),
          ),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "silan-mcp-auto-" })),
          Layer.provide(NodeServices.layer),
        ),
      ),
    );
  }),
);

it.effect(
  "streams throttled reasoningDelta and toolStarted transiently, persists bounded per-round reasoning, and blocks retry after mutating tools",
  () =>
    Effect.gen(function* () {
      const thoughtReady = yield* Deferred.make<void>();
      const releaseThought = yield* Deferred.make<void>();
      const toolEntered = yield* Deferred.make<void>();
      const releaseTool = yield* Deferred.make<void>();
      let roundIndex = 0;
      const driver = makeSilanLayer(() => {
        roundIndex += 1;
        if (roundIndex === 1) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            { type: "reasoningDelta", text: "First " },
            { type: "reasoningDelta", text: "thought." },
          ]).pipe(
            Stream.concat(
              Stream.fromEffect(
                Deferred.succeed(thoughtReady, undefined).pipe(
                  Effect.andThen(Deferred.await(releaseThought)),
                  Effect.as<SilanModelStreamEvent>({
                    type: "toolCallCompleted",
                    index: 0,
                    toolCallId: "call-find",
                    toolName: "findNotes",
                    arguments: { query: "Roadmap" },
                  }),
                ),
              ),
            ),
            Stream.concat(
              Stream.fromIterable<SilanModelStreamEvent>([
                { type: "completed", finishReason: "tool_calls" },
              ]),
            ),
          );
        }
        if (roundIndex === 2) {
          // Oversized reasoning triggers per-round 16 KiB cap.
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            { type: "reasoningDelta", text: "a".repeat(20_000) },
            { type: "textDelta", text: "Final answer." },
            { type: "completed", finishReason: "stop" },
          ]);
        }
        return reply("Unused");
      });

      yield* Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const notes = yield* SilanNotes;
        const origFindPages = notes.findPages;
        (notes as { findPages: typeof origFindPages }).findPages = (authorize, input) =>
          Deferred.succeed(toolEntered, undefined).pipe(
            Effect.andThen(Deferred.await(releaseTool)),
            Effect.andThen(origFindPages(authorize, input)),
          );
        const created = yield* service.createConversation(owner, {
          ...createInput,
          initialMessage: { content: "Find the roadmap.", runRequest: { materials: [] } },
        });
        const observed: SilanRunEvent[] = [];
        const sawReasoningDelta = yield* Deferred.make<void>();
        const sawToolStarted = yield* Deferred.make<void>();
        const sawCompleted = yield* Deferred.make<void>();
        const subscriber = yield* service
          .subscribeRuns(owner, { conversationId: created.conversation.id, afterSequence: 0 })
          .pipe(
            Stream.runForEach((event) =>
              Effect.gen(function* () {
                observed.push(event);
                if (event.type === "reasoningDelta") {
                  yield* Deferred.succeed(sawReasoningDelta, undefined);
                }
                if (event.type === "toolStarted") {
                  yield* Deferred.succeed(sawToolStarted, undefined);
                }
                if (event.type === "runUpdated" && event.run.status === "completed") {
                  yield* Deferred.succeed(sawCompleted, undefined);
                }
              }),
            ),
            Effect.forkChild,
          );
        const worker = yield* Effect.forkChild(runtime.executeOne("foreground"));
        yield* Deferred.await(thoughtReady);
        yield* TestClock.adjust("75 millis");
        yield* Deferred.await(sawReasoningDelta);
        yield* Deferred.succeed(releaseThought, undefined);
        yield* Deferred.await(toolEntered);
        yield* Deferred.await(sawToolStarted);
        yield* TestClock.adjust("40 millis");
        yield* Deferred.succeed(releaseTool, undefined);
        yield* Fiber.join(worker);
        yield* Deferred.await(sawCompleted);
        yield* Fiber.interrupt(subscriber);

        const reasoningDeltas = observed.filter((event) => event.type === "reasoningDelta");
        expect(reasoningDeltas).toContainEqual(
          expect.objectContaining({
            type: "reasoningDelta",
            round: 1,
            text: "First thought.",
          }),
        );
        const toolStarts = observed.filter((event) => event.type === "toolStarted");
        expect(toolStarts).toContainEqual(
          expect.objectContaining({
            type: "toolStarted",
            toolCallId: "call-find",
            tool: "findNotes",
            target: "Roadmap",
          }),
        );
        // Transient events never create sequence gaps for durable events.
        const durableSeqs = observed
          .filter(
            (event) =>
              event.type !== "snapshot" &&
              event.type !== "reasoningDelta" &&
              event.type !== "toolStarted",
          )
          .map((event) => event.sequence);
        for (let i = 1; i < durableSeqs.length; i += 1) {
          expect(durableSeqs[i]).toBeGreaterThan(durableSeqs[i - 1]!);
        }

        const detail = yield* service.getConversation(owner, {
          conversationId: created.conversation.id,
          includeRuns: true,
        });
        const activity = detail.runs?.[0]?.activity ?? [];
        const round1Reasoning = activity.find(
          (entry) => entry.kind === "reasoning" && entry.round === 1,
        );
        expect(round1Reasoning).toMatchObject({
          kind: "reasoning",
          round: 1,
          text: "First thought.",
        });
        expect(round1Reasoning?.kind === "reasoning" && round1Reasoning.truncated).toBeUndefined();
        const findNotesActivity = activity.find(
          (entry) => entry.kind === "tool" && entry.tool === "findNotes",
        );
        expect(findNotesActivity).toEqual({
          kind: "tool",
          tool: "findNotes",
          target: "Roadmap",
          durationMs: 40,
        });
        const round2Reasoning = activity.find(
          (entry) => entry.kind === "reasoning" && entry.round === 2,
        );
        expect(round2Reasoning).toMatchObject({
          kind: "reasoning",
          round: 2,
          truncated: true,
        });
        if (round2Reasoning?.kind === "reasoning") {
          expect(round2Reasoning.text.length).toBe(16_384);
        }
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "persists reasoning arriving after textDelta and measures round reasoning duration from round start",
  () =>
    Effect.gen(function* () {
      const driver = makeSilanLayer(() =>
        Stream.fromEffect(TestClock.adjust("400 millis")).pipe(
          Stream.flatMap(() =>
            Stream.fromIterable<SilanModelStreamEvent>([
              started,
              { type: "textDelta", text: "Hello!" },
              { type: "reasoningDelta", text: "Late summary from completed item." },
              {
                type: "completed",
                finishReason: "stop",
                usage: {
                  inputTokens: 100,
                  outputTokens: 20,
                  totalTokens: 120,
                  reasoningTokens: 12,
                },
              },
            ]),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const created = yield* service.createConversation(owner, {
          ...createInput,
          conversationId: SilanConversationId.make("conv-late-reasoning"),
          commandId: CommandId.make("create-late-reasoning"),
          initialMessage: { content: "Hi", runRequest: { materials: [] } },
        });
        yield* runtime.drain("foreground");
        const detail = yield* service.getConversation(owner, {
          conversationId: created.conversation.id,
          includeRuns: true,
        });
        const run = detail.runs?.[0];
        assert.ok(run);
        expect(run.text).toBe("Hello!");
        const reasoningEntry = run.activity?.find((entry) => entry.kind === "reasoning");
        expect(reasoningEntry).toMatchObject({
          kind: "reasoning",
          round: 1,
          text: "Late summary from completed item.",
          durationMs: 400,
        });
        expect(run.usage?.firstTokenMs).toBe(400);
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect("requeue allows persisted reasoning runs but rejects mutating tool runs", () =>
  Effect.gen(function* () {
    let rounds = 0;
    const driver = makeSilanLayer((request) => {
      rounds += 1;
      if (rounds === 1) {
        return Stream.fromIterable<SilanModelStreamEvent>([
          started,
          { type: "reasoningDelta", text: "Planning the check." },
          {
            type: "toolCallCompleted",
            index: 0,
            toolCallId: "check-1",
            toolName: "checkWork",
            arguments: {},
          },
          { type: "completed", finishReason: "tool_calls" },
        ]);
      }
      if (rounds === 2) {
        return Stream.fail(new SilanModelError({ reason: "modelTimeout" }));
      }
      if (rounds === 3) {
        const last = request.messages.at(-1)?.content ?? "";
        if (last.includes("Propose")) {
          return toolReply("proposeWork", {
            title: "Build report",
            goal: "Create report.txt",
            askUser: true,
            approvalReason: "Needs approval",
            categories: ["read", "write"],
            budget: 1,
            expiresInMinutes: 10,
            acceptance: [
              { description: "report exists", check: { kind: "fileExists", path: "report.txt" } },
            ],
          });
        }
        return reply("Retried cleanly.");
      }
      return Stream.fail(new SilanModelError({ reason: "modelTimeout" }));
    });
    yield* Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const runs = yield* SilanRunStore;
      // Run 1: reasoning + read-only checkWork then modelTimeout -> retryable!
      const c1 = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: { content: "Check status", runRequest: { materials: [] } },
      });
      yield* runtime.drain("foreground");
      const d1 = yield* service.getConversation(owner, {
        conversationId: c1.conversation.id,
        includeRuns: true,
      });
      const r1 = d1.runs?.[0];
      assert.ok(r1);
      expect(r1.status).toBe("failed");
      expect(isSilanRunRetryable(r1)).toBe(true);
      const requeued1 = yield* runs.requeue(
        {
          environmentId: c1.conversation.environmentId,
          ownerScope: c1.conversation.ownerScope,
          conversationId: c1.conversation.id,
        },
        r1.id,
        owner.sessionId,
        0,
      );
      expect(requeued1).toBeDefined();

      // Run 2: mutating proposeWork then modelTimeout -> NOT retryable!
      rounds = 2;
      const c2 = yield* service.createConversation(owner, {
        ...createInput,
        conversationId: SilanConversationId.make("conv-mutating-work"),
        commandId: CommandId.make("create-mutating-work"),
        initialMessage: { content: "Propose build report", runRequest: { materials: [] } },
      });
      yield* runtime.drain("foreground");
      const d2 = yield* service.getConversation(owner, {
        conversationId: c2.conversation.id,
        includeRuns: true,
      });
      const r2 = d2.runs?.[0];
      assert.ok(r2);
      expect(r2.status).toBe("failed");
      expect(isSilanRunRetryable(r2)).toBe(false);
      const requeued2 = yield* runs.requeue(
        {
          environmentId: c2.conversation.environmentId,
          ownerScope: c2.conversation.ownerScope,
          conversationId: c2.conversation.id,
        },
        r2.id,
        owner.sessionId,
        0,
      );
      expect(requeued2).toBeUndefined();
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect(
  "persists and applies per-turn model and reasoningEffort overrides (including null) across retries and surfaces actual values on SilanRunSummary",
  () =>
    Effect.gen(function* () {
      const seen: Array<{
        readonly model: string;
        readonly reasoningEffort: SilanModelRequest["reasoningEffort"];
      }> = [];
      let failFirst = true;
      const customDriver = Layer.succeed(SilanModelDriver, {
        binding: Effect.succeed({
          selection: { instanceId: ProviderInstanceId.make("silan-model"), model: "default-model" },
          reasoningEffort: "low" as const,
          stream: (request: SilanModelRequest) => {
            seen.push({
              model: request.selection.model,
              reasoningEffort: request.reasoningEffort,
            });
            if (failFirst) {
              failFirst = false;
              return Stream.fail(new SilanModelError({ reason: "modelTimeout" }));
            }
            return reply("Handled.");
          },
        }),
      });
      const layer = Silan.layerServices.pipe(
        Layer.provide(customDriver),
        Layer.provide(Layer.merge(identity, NodeCrypto.layer)),
        Layer.provide(SqlitePersistence.layerMemory),
      );

      yield* Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const runs = yield* SilanRunStore;

        // Turn 1: explicit model + high effort; fails transiently first, then requeue keeps overrides!
        const c1 = yield* service.createConversation(owner, {
          ...createInput,
          conversationId: SilanConversationId.make("conv-w18-overrides"),
          commandId: CommandId.make("cmd-w18-t1"),
          initialMessage: {
            content: "Use deep override",
            runRequest: { materials: [], model: "override-pro", reasoningEffort: "high" },
          },
        });
        yield* runtime.drain("foreground");
        const failedDetail = yield* service.getConversation(owner, {
          conversationId: c1.conversation.id,
          includeRuns: true,
        });
        const failedRun = failedDetail.runs?.[0];
        assert.ok(failedRun);
        expect(failedRun.status).toBe("failed");
        expect(failedRun.model).toBe("override-pro");
        expect(failedRun.reasoningEffort).toBe("high");
        expect(failedRun.activity).toBeUndefined();
        expect(isSilanRunRetryable(failedRun)).toBe(true);

        const requeued = yield* runs.requeue(
          {
            environmentId: c1.conversation.environmentId,
            ownerScope: c1.conversation.ownerScope,
            conversationId: c1.conversation.id,
          },
          failedRun.id,
          owner.sessionId,
          0,
        );
        assert.ok(requeued);
        const outbox = yield* SilanOutbox;
        yield* outbox.enqueue("foreground", requeued.runId, requeued.runId);
        yield* outbox.wake("foreground");
        yield* runtime.drain("foreground");

        // Turn 2: reasoningEffort: null explicitly omits upstream effort while inheriting default model.
        const t2 = yield* service.appendUserMessage(owner, {
          commandId: CommandId.make("cmd-w18-t2"),
          conversationId: c1.conversation.id,
          expectedRevision: c1.conversation.revision,
          content: "Use model default effort",
          runRequest: { materials: [], reasoningEffort: null },
        });
        yield* runtime.drain("foreground");

        // Turn 3: no overrides -> inherits default model & configured default effort ("low").
        const t3 = yield* service.appendUserMessage(owner, {
          commandId: CommandId.make("cmd-w18-t3"),
          conversationId: c1.conversation.id,
          expectedRevision: t2.conversation.revision,
          content: "Inherit defaults",
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");

        expect(seen).toEqual([
          { model: "override-pro", reasoningEffort: "high" },
          { model: "override-pro", reasoningEffort: "high" },
          { model: "default-model", reasoningEffort: null },
          { model: "default-model", reasoningEffort: undefined },
        ]);

        const final = yield* service.getConversation(owner, {
          conversationId: c1.conversation.id,
          includeRuns: true,
        });
        const byMessage = new Map((final.runs ?? []).map((r) => [r.inputMessageId, r]));
        const summaries = [c1.message!.id, t2.message.id, t3.message.id].map((id) => {
          const r = byMessage.get(id);
          return {
            status: r?.status,
            model: r?.model,
            reasoningEffort: r?.reasoningEffort,
          };
        });
        expect(summaries).toEqual([
          { status: "completed", model: "override-pro", reasoningEffort: "high" },
          { status: "completed", model: "default-model", reasoningEffort: null },
          { status: "completed", model: "default-model", reasoningEffort: "low" },
        ]);
      }).pipe(Effect.provide(layer));
    }),
);

it.effect(
  "queues user messages while Silan is replying, streams queueUpdated, and auto-dispatches in FIFO order",
  () =>
    Effect.gen(function* () {
      const firstStarted = yield* Deferred.make<void>();
      const releaseFirst = yield* Deferred.make<void>();
      const seenInputs: string[] = [];
      const driver = makeSilanLayer((request) => {
        const latest = request.messages.at(-1)?.content ?? "";
        seenInputs.push(latest);
        if (seenInputs.length === 1) {
          return Stream.concat(
            Stream.fromIterable<SilanModelStreamEvent>([
              started,
              { type: "textDelta", text: "First reply" },
            ]),
            Stream.fromEffect(
              Deferred.succeed(firstStarted, undefined).pipe(
                Effect.andThen(Deferred.await(releaseFirst)),
              ),
            ).pipe(
              Stream.flatMap(() =>
                Stream.succeed<SilanModelStreamEvent>({ type: "completed", finishReason: "stop" }),
              ),
            ),
          );
        }
        return reply(`Reply to: ${latest}`);
      });

      yield* Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;

        const created = yield* service.createConversation(owner, {
          commandId: CommandId.make("queue-fifo-create"),
          conversationId: SilanConversationId.make("conv-queue-fifo"),
        });
        const conversationId = created.conversation.id;

        const streamEvents = yield* Queue.unbounded<unknown>();
        const liveQueue: Array<{
          readonly type: string;
          readonly sequence: number;
          readonly count?: number;
        }> = [];
        const subscriber = yield* service
          .subscribe(owner, { afterSequence: created.receipt.revision, includeQueue: true })
          .pipe(
            Stream.tap((event) =>
              Effect.sync(() => {
                liveQueue.push({
                  type: event.type,
                  sequence: event.sequence,
                  ...(event.type === "queueUpdated" ? { count: event.queuedMessages.length } : {}),
                });
              }).pipe(Effect.andThen(Queue.offer(streamEvents, event))),
            ),
            Stream.runDrain,
            Effect.forkChild,
          );
        // Wait for initial snapshot marker before issuing mutations.
        yield* Queue.take(streamEvents);

        // Idle enqueue dispatches immediately without entering the queue.
        const first = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-fifo-m1"),
          conversationId,
          change: {
            action: "enqueue",
            content: "Turn 1",
            runRequest: { materials: [] },
          },
        });
        expect(first.status).toBe("dispatched");
        expect(first.queuedMessages).toEqual([]);
        expect(first.message?.content).toBe("Turn 1");
        assert.ok(first.runId);

        const drainFiber = yield* runtime.drain("foreground").pipe(Effect.forkChild);
        yield* Deferred.await(firstStarted);

        // While Turn 1 is replying, enqueue two messages: they stay in queue, not in conversation messages.
        const q1 = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-fifo-q1"),
          conversationId,
          change: {
            action: "enqueue",
            content: "Queued 1",
            runRequest: { materials: [] },
          },
        });
        expect(q1.status).toBe("queued");
        expect(q1.message).toBeUndefined();
        expect(q1.queuedMessage?.position).toBe(1);
        expect(q1.queuedMessages.map((item) => item.content)).toEqual(["Queued 1"]);

        const q2 = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-fifo-q2"),
          conversationId,
          change: {
            action: "enqueue",
            content: "Queued 2",
            runRequest: { materials: [] },
          },
        });
        expect(q2.status).toBe("queued");
        expect(q2.queuedMessage?.position).toBe(2);
        expect(q2.queuedMessages.map((item) => item.content)).toEqual(["Queued 1", "Queued 2"]);

        const midDetail = yield* service.getConversation(owner, {
          conversationId,
          includeQueue: true,
        });
        expect(midDetail.messages.map((m) => m.content)).toEqual(["Turn 1"]);
        expect(midDetail.queuedMessages?.map((item) => item.content)).toEqual([
          "Queued 1",
          "Queued 2",
        ]);
        const listed = yield* service.listQueue(owner, { conversationId });
        expect(listed.queuedMessages.map((item) => item.id)).toEqual([
          q1.queuedMessage!.id,
          q2.queuedMessage!.id,
        ]);

        // Release Turn 1: drain automatically dispatches Queued 1, then Queued 2 in FIFO order.
        yield* Deferred.succeed(releaseFirst, undefined);
        yield* Fiber.join(drainFiber);

        const finalDetail = yield* service.getConversation(owner, {
          conversationId,
          includeRuns: true,
          includeQueue: true,
        });
        expect(finalDetail.queuedMessages).toEqual([]);
        expect(finalDetail.messages.toReversed().map((m) => m.content)).toEqual([
          "Turn 1",
          "Queued 1",
          "Queued 2",
        ]);
        expect(seenInputs).toEqual(["Turn 1", "Queued 1", "Queued 2"]);
        expect(finalDetail.runs?.every((r) => r.status === "completed")).toBe(true);

        // Drain expected events (1 messageAppended + 2 queueUpdated + 2*(messageAppended+queueUpdated) = 7)
        for (let i = 0; i < 7; i += 1) {
          yield* Queue.take(streamEvents);
        }
        yield* Fiber.interrupt(subscriber);
        const nonSnapshots = liveQueue.filter((e) => e.type !== "snapshot");
        expect(nonSnapshots.map((e) => e.type)).toEqual([
          "messageAppended",
          "queueUpdated",
          "queueUpdated",
          "messageAppended",
          "queueUpdated",
          "messageAppended",
          "queueUpdated",
        ]);
        for (let i = 1; i < nonSnapshots.length; i += 1) {
          expect(nonSnapshots[i]!.sequence).toBe(nonSnapshots[i - 1]!.sequence + 1);
        }
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "sendNow interrupts active reply preserving partial text, feeds interrupted context, and keeps remaining queue intact",
  () =>
    Effect.gen(function* () {
      const firstStreamed = yield* Deferred.make<void>();
      const secondStreamed = yield* Deferred.make<void>();
      const waitForAbort = (signal: AbortSignal | undefined) =>
        Effect.callback<never, SilanModelError>((resume) => {
          if (!signal) return;
          const abort = () => resume(Effect.fail(new SilanModelError({ reason: "aborted" })));
          if (signal.aborted) {
            abort();
            return;
          }
          signal.addEventListener("abort", abort, { once: true });
          return Effect.sync(() => signal.removeEventListener("abort", abort));
        });
      const capturedRequests: SilanModelRequest[] = [];
      let callCount = 0;
      const driver = makeSilanLayer((request, signal) => {
        capturedRequests.push(request);
        callCount += 1;
        if (callCount === 1) {
          return Stream.concat(
            Stream.fromIterable<SilanModelStreamEvent>([
              started,
              { type: "textDelta", text: "已经输出的一半内容" },
            ]),
            Stream.fromEffect(
              Deferred.succeed(firstStreamed, undefined).pipe(Effect.andThen(waitForAbort(signal))),
            ),
          );
        }
        if (callCount === 2) {
          return Stream.concat(
            Stream.fromIterable<SilanModelStreamEvent>([
              started,
              { type: "textDelta", text: "紧急插队的半句" },
            ]),
            Stream.fromEffect(
              Deferred.succeed(secondStreamed, undefined).pipe(
                Effect.andThen(waitForAbort(signal)),
              ),
            ),
          );
        }
        return reply(`Done: ${request.messages.at(-1)?.content ?? ""}`);
      });

      yield* Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;

        const created = yield* service.createConversation(owner, {
          commandId: CommandId.make("queue-interrupt-create"),
          conversationId: SilanConversationId.make("conv-queue-interrupt"),
          initialMessage: {
            content: "First question",
            runRequest: { materials: [] },
          },
        });
        const conversationId = created.conversation.id;

        const drainFiber = yield* runtime.drain("foreground").pipe(Effect.forkChild);
        yield* Deferred.await(firstStreamed);

        const q1 = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-int-q1"),
          conversationId,
          change: {
            action: "enqueue",
            content: "Stay in queue",
            runRequest: { materials: [] },
          },
        });
        const q2 = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-int-q2"),
          conversationId,
          change: {
            action: "enqueue",
            content: "Jump ahead now",
            runRequest: { materials: [] },
          },
        });

        // Send q2 immediately while first reply is streaming buffered live text.
        const sentNow = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-int-sendnow"),
          conversationId,
          change: {
            action: "sendNow",
            queuedMessageId: q2.queuedMessage!.id,
          },
        });
        expect(sentNow.status).toBe("dispatched");
        expect(sentNow.message?.content).toBe("Jump ahead now");
        expect(sentNow.interruptedRun?.status).toBe("interrupted");
        expect(sentNow.interruptedRun?.text).toBe("已经输出的一半内容");
        expect(sentNow.queuedMessages.map((item) => [item.id, item.position])).toEqual([
          [q1.queuedMessage!.id, 1],
        ]);

        // Wait for q2's run to start and stream partial text, then test enqueue(mode: "interrupt").
        yield* Deferred.await(secondStreamed);
        const secondRequest = capturedRequests[1];
        assert.ok(secondRequest);
        expect(
          secondRequest.messages.some(
            (m) =>
              m.role === "assistant" &&
              typeof m.content === "string" &&
              m.content.includes("[Interrupted response]") &&
              m.content.includes("已经输出的一半内容"),
          ),
        ).toBe(true);

        const directInterrupt = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-int-direct"),
          conversationId,
          change: {
            action: "enqueue",
            mode: "interrupt",
            content: "Direct interrupt message",
            runRequest: { materials: [] },
          },
        });
        expect(directInterrupt.status).toBe("dispatched");
        expect(directInterrupt.interruptedRun?.status).toBe("interrupted");
        expect(directInterrupt.interruptedRun?.text).toBe("紧急插队的半句");
        // q1 is STILL untouched in queue while direct interrupt runs!
        expect(directInterrupt.queuedMessages.map((item) => item.content)).toEqual([
          "Stay in queue",
        ]);

        // Drain finishes directInterrupt, then auto-dispatches q1 ("Stay in queue").
        yield* Fiber.join(drainFiber);
        const finalDetail = yield* service.getConversation(owner, {
          conversationId,
          includeRuns: true,
          includeQueue: true,
        });
        expect(finalDetail.queuedMessages).toEqual([]);
        expect(finalDetail.messages.toReversed().map((m) => m.content)).toEqual([
          "First question",
          "Jump ahead now",
          "Direct interrupt message",
          "Stay in queue",
        ]);
        const byMessage = new Map((finalDetail.runs ?? []).map((r) => [r.inputMessageId, r]));
        const orderedRuns = finalDetail.messages.toReversed().map((m) => ({
          content: m.content,
          status: byMessage.get(m.id)?.status,
          text: byMessage.get(m.id)?.text,
        }));
        expect(orderedRuns).toEqual([
          { content: "First question", status: "interrupted", text: "已经输出的一半内容" },
          { content: "Jump ahead now", status: "interrupted", text: "紧急插队的半句" },
          {
            content: "Direct interrupt message",
            status: "completed",
            text: "Done: Direct interrupt message",
          },
          { content: "Stay in queue", status: "completed", text: "Done: Stay in queue" },
        ]);
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "supports edit, reorder, merge, cancel, revision conflicts, idempotent receipts, and queue capacity cap",
  () =>
    Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;

      // Create conversation with an initial queued run (not drained, so runs.active() is true).
      const created = yield* service.createConversation(owner, {
        commandId: CommandId.make("queue-ops-create"),
        conversationId: SilanConversationId.make("conv-queue-ops"),
        initialMessage: {
          content: "Active turn",
          runRequest: { materials: [] },
        },
      });
      const conversationId = created.conversation.id;

      const e1 = yield* service.mutateQueue(owner, {
        commandId: CommandId.make("queue-ops-e1"),
        conversationId,
        change: {
          action: "enqueue",
          content: "@alice 第一条补充",
          runRequest: { materials: [], model: "model-a", reasoningEffort: "low" },
        },
      });
      const e2 = yield* service.mutateQueue(owner, {
        commandId: CommandId.make("queue-ops-e2"),
        conversationId,
        change: {
          action: "enqueue",
          content: "第二条补充",
          runRequest: { materials: [] },
        },
      });
      const e3 = yield* service.mutateQueue(owner, {
        commandId: CommandId.make("queue-ops-e3"),
        conversationId,
        change: {
          action: "enqueue",
          content: "@bob 第三条补充",
          runRequest: { materials: [], model: "model-b", reasoningEffort: "high" },
        },
      });
      const id1 = e1.queuedMessage!.id;
      const id2 = e2.queuedMessage!.id;
      const id3 = e3.queuedMessage!.id;

      // Idempotent replay returns exact same result; conflicting commandId fails.
      expect(
        yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-ops-e1"),
          conversationId,
          change: {
            action: "enqueue",
            content: "@alice 第一条补充",
            runRequest: { materials: [], model: "model-a", reasoningEffort: "low" },
          },
        }),
      ).toEqual(e1);
      expect(
        (yield* service
          .mutateQueue(owner, {
            commandId: CommandId.make("queue-ops-e1"),
            conversationId,
            change: { action: "enqueue", content: "Different payload" },
          })
          .pipe(Effect.flip))._tag,
      ).toBe("SilanCommandConflictError");

      // Edit enforces expectedRevision, preserves position, bumps revision.
      expect(
        (yield* service
          .mutateQueue(owner, {
            commandId: CommandId.make("queue-ops-edit-conflict"),
            conversationId,
            change: {
              action: "edit",
              queuedMessageId: id2,
              expectedRevision: SilanRevision.make(9),
              content: "Should fail",
            },
          })
          .pipe(Effect.flip))._tag,
      ).toBe("SilanRevisionConflictError");

      const edited = yield* service.mutateQueue(owner, {
        commandId: CommandId.make("queue-ops-edit-ok"),
        conversationId,
        change: {
          action: "edit",
          queuedMessageId: id2,
          expectedRevision: SilanRevision.make(1),
          content: "第二条改写后",
        },
      });
      expect(edited.queuedMessage?.position).toBe(2);
      expect(edited.queuedMessage?.revision).toBe(2);
      expect(edited.queuedMessage?.content).toBe("第二条改写后");

      // Reorder id3 before id1 -> [id3, id1, id2], then id3 to end (null) -> [id1, id2, id3].
      const movedFront = yield* service.mutateQueue(owner, {
        commandId: CommandId.make("queue-ops-reorder-1"),
        conversationId,
        change: { action: "reorder", queuedMessageId: id3, beforeQueuedMessageId: id1 },
      });
      expect(movedFront.queuedMessages.map((item) => [item.id, item.position])).toEqual([
        [id3, 1],
        [id1, 2],
        [id2, 3],
      ]);

      const movedEnd = yield* service.mutateQueue(owner, {
        commandId: CommandId.make("queue-ops-reorder-2"),
        conversationId,
        change: { action: "reorder", queuedMessageId: id3, beforeQueuedMessageId: null },
      });
      expect(movedEnd.queuedMessages.map((item) => [item.id, item.position])).toEqual([
        [id1, 1],
        [id2, 2],
        [id3, 3],
      ]);

      // Merge [id3, id1] (out-of-order input still uses earliest queue item id1 as anchor!).
      const merged = yield* service.mutateQueue(owner, {
        commandId: CommandId.make("queue-ops-merge"),
        conversationId,
        change: { action: "merge", queuedMessageIds: [id3, id1] },
      });
      expect(merged.queuedMessage?.id).toBe(id1);
      expect(merged.queuedMessage?.position).toBe(1);
      expect(merged.queuedMessage?.revision).toBe(2);
      expect(merged.queuedMessage?.content).toBe("@alice 第一条补充\n\n@bob 第三条补充");
      expect(merged.queuedMessage?.model).toBe("model-b");
      expect(merged.queuedMessage?.reasoningEffort).toBe("high");
      expect(merged.queuedMessages.map((item) => [item.id, item.position])).toEqual([
        [id1, 1],
        [id2, 2],
      ]);

      // Cancel id2 compacts remaining queue.
      const cancelled = yield* service.mutateQueue(owner, {
        commandId: CommandId.make("queue-ops-cancel"),
        conversationId,
        change: { action: "cancel", queuedMessageId: id2 },
      });
      expect(cancelled.queuedMessages.map((item) => item.id)).toEqual([id1]);

      // Fill up to SILAN_QUEUE_MAX_ITEMS and verify queueFull on the next enqueue.
      for (let i = 2; i <= SILAN_QUEUE_MAX_ITEMS; i += 1) {
        yield* service.mutateQueue(owner, {
          commandId: CommandId.make(`queue-ops-fill-${i}`),
          conversationId,
          change: { action: "enqueue", content: `Item ${i}` },
        });
      }
      const overflow = yield* service
        .mutateQueue(owner, {
          commandId: CommandId.make("queue-ops-overflow"),
          conversationId,
          change: { action: "enqueue", content: "Too many" },
        })
        .pipe(Effect.flip);
      expect(overflow._tag).toBe("SilanQueueError");
      if (overflow._tag === "SilanQueueError") {
        expect(overflow.reason).toBe("queueFull");
      }
    }).pipe(Effect.provide(memoryLayer)),
);

it.effect(
  "does not auto-dispatch queue after stopRun or failure, persists across SQLite reopen, and resumes head on sendNow",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "silan-queue-reopen-" });
      const db = path.join(directory, "silan.sqlite");

      const firstStarted = yield* Deferred.make<void>();
      const waitForAbort = (signal: AbortSignal | undefined) =>
        Effect.callback<never, SilanModelError>((resume) => {
          if (!signal) return;
          const abort = () => resume(Effect.fail(new SilanModelError({ reason: "aborted" })));
          if (signal.aborted) {
            abort();
            return;
          }
          signal.addEventListener("abort", abort, { once: true });
          return Effect.sync(() => signal.removeEventListener("abort", abort));
        });
      let mode: "hold" | "fail" | "ok" = "hold";
      const makeDiskLayer = () =>
        makeSilanLayer((request, signal) => {
          const latest = request.messages.at(-1)?.content ?? "";
          if (mode === "hold") {
            return Stream.concat(
              Stream.fromIterable<SilanModelStreamEvent>([
                started,
                { type: "textDelta", text: "Working..." },
              ]),
              Stream.fromEffect(
                Deferred.succeed(firstStarted, undefined).pipe(
                  Effect.andThen(waitForAbort(signal)),
                ),
              ),
            );
          }
          if (mode === "fail") {
            return Stream.fail(new SilanModelError({ reason: "transportError" }));
          }
          return reply(`Resumed: ${latest}`);
        }).pipe(Layer.provide(SqlitePersistence.layerFromPath(db)));

      const conversationId = SilanConversationId.make("conv-queue-persist");
      const { q1Id, q2Id } = yield* Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;

        const created = yield* service.createConversation(owner, {
          commandId: CommandId.make("queue-reopen-create"),
          conversationId,
          initialMessage: { content: "Initial run", runRequest: { materials: [] } },
        });
        const drainFiber = yield* runtime.drain("foreground").pipe(Effect.forkChild);
        yield* Deferred.await(firstStarted);

        const q1 = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-reopen-q1"),
          conversationId,
          change: { action: "enqueue", content: "After stop 1", runRequest: { materials: [] } },
        });
        const q2 = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-reopen-q2"),
          conversationId,
          change: { action: "enqueue", content: "After stop 2", runRequest: { materials: [] } },
        });

        // Explicit stopRun must NOT auto-dispatch the queue.
        yield* service.stopRun(owner, {
          commandId: CommandId.make("queue-reopen-stop"),
          conversationId,
          runId: created.runId!,
        });
        yield* Fiber.join(drainFiber);
        const afterStop = yield* service.listQueue(owner, { conversationId });
        expect(afterStop.queuedMessages.map((item) => item.content)).toEqual([
          "After stop 1",
          "After stop 2",
        ]);
        return { q1Id: q1.queuedMessage!.id, q2Id: q2.queuedMessage!.id };
      }).pipe(Effect.provide(makeDiskLayer()));

      // Reopen SQLite from disk: queued messages survive restart intact.
      mode = "fail";
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const reopened = yield* service.getConversation(owner, {
          conversationId,
          includeQueue: true,
        });
        expect(reopened.queuedMessages?.map((item) => [item.id, item.content])).toEqual([
          [q1Id, "After stop 1"],
          [q2Id, "After stop 2"],
        ]);

        // Send head without specifying queuedMessageId; run fails -> remaining q2 must NOT auto-dispatch!
        const resumed = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-reopen-resume-1"),
          conversationId,
          change: { action: "sendNow" },
        });
        expect(resumed.status).toBe("dispatched");
        expect(resumed.message?.content).toBe("After stop 1");
        expect(resumed.queuedMessages.map((item) => item.id)).toEqual([q2Id]);
        yield* runtime.drain("foreground");

        const afterFailure = yield* service.getConversation(owner, {
          conversationId,
          includeRuns: true,
          includeQueue: true,
        });
        expect(afterFailure.queuedMessages?.map((item) => item.id)).toEqual([q2Id]);
        const failedRun = afterFailure.runs?.find((r) => r.inputMessageId === resumed.message!.id);
        expect(failedRun?.status).toBe("failed");

        // Now switch model to ok and sendNow (no id) dispatches q2 and completes cleanly.
        mode = "ok";
        const resumed2 = yield* service.mutateQueue(owner, {
          commandId: CommandId.make("queue-reopen-resume-2"),
          conversationId,
          change: { action: "sendNow" },
        });
        expect(resumed2.message?.content).toBe("After stop 2");
        expect(resumed2.queuedMessages).toEqual([]);
        yield* runtime.drain("foreground");
        const final = yield* service.getConversation(owner, {
          conversationId,
          includeRuns: true,
          includeQueue: true,
        });
        expect(final.queuedMessages).toEqual([]);
        const lastRun = final.runs?.find((r) => r.inputMessageId === resumed2.message!.id);
        expect(lastRun?.status).toBe("completed");
        expect(lastRun?.text).toBe("Resumed: After stop 2");
      }).pipe(Effect.provide(makeDiskLayer()));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "executes up to MAX_ROUND_CALLS calls per round, returns roundCallLimit for surplus calls, and still fails duplicate ids",
  () =>
    Effect.gen(function* () {
      const totalCalls = MAX_ROUND_CALLS + 1;
      const noteIds = Array.from({ length: totalCalls }, (_, index) =>
        SilanWorkObjectId.make(`fanout-note-${index}`),
      );
      let roundIndex = 0;
      let duplicatePhase = false;
      const observedToolResults: Array<Record<string, unknown>> = [];
      const driver = makeSilanLayer((request) => {
        if (duplicatePhase) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "dup-id",
              toolName: "findNotes",
              arguments: {},
            },
            {
              type: "toolCallCompleted",
              index: 1,
              toolCallId: "dup-id",
              toolName: "findNotes",
              arguments: {},
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        roundIndex += 1;
        if (roundIndex === 1) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            ...noteIds.map((objectId, index) => ({
              type: "toolCallCompleted" as const,
              index,
              toolCallId: `read-${index}`,
              toolName: "readNote",
              arguments: { objectId },
            })),
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        if (roundIndex === 2) {
          for (const msg of request.messages) {
            if (msg.role === "tool") {
              observedToolResults.push({
                toolCallId: msg.toolCallId,
                body: JSON.parse(msg.content),
              });
            }
          }
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: `read-${MAX_ROUND_CALLS}-retry`,
              toolName: "readNote",
              arguments: { objectId: noteIds[MAX_ROUND_CALLS]! },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        return reply("Read all notes.");
      });
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        const [firstMutation, ...restMutations] = noteIds.map((objectId, index) => ({
          action: "create" as const,
          objectId,
          title: `Note ${index}`,
          blocks: [
            {
              action: "put" as const,
              block: {
                id: `blk-${index}`,
                kind: "text" as const,
                parent_id: null,
                order: 1,
                content: [{ text: `Body ${index}` }],
              },
            },
          ],
        }));
        yield* service.mutateNotes(owner, {
          commandId: CommandId.make("fanout-seed"),
          mutations: [firstMutation!, ...restMutations],
        });
        yield* service.createConversation(owner, createInput);
        const first = yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("fanout-msg"),
          content: "Summarize all notes.",
        });
        yield* runtime.drain("foreground");
        const detail = yield* service.getConversation(owner, {
          conversationId: first.conversation.id,
          includeRuns: true,
        });
        assert.equal(detail.runs?.[0]?.status, "completed");
        assert.equal(detail.runs?.[0]?.text, "Read all notes.");
        assert.equal(observedToolResults.length, totalCalls);
        for (let i = 0; i < MAX_ROUND_CALLS; i += 1) {
          assert.include(observedToolResults[i]?.body as Record<string, unknown>, {
            markdown: `Body ${i}`,
          });
        }
        assert.include(observedToolResults[MAX_ROUND_CALLS]?.body as Record<string, unknown>, {
          error: "roundCallLimit",
          limit: MAX_ROUND_CALLS,
        });

        duplicatePhase = true;
        const dup = yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("fanout-dup"),
          expectedRevision: detail.conversation.revision,
          content: "Trigger duplicate id.",
        });
        yield* runtime.drain("foreground");
        const afterDup = yield* service.getConversation(owner, {
          conversationId: dup.conversation.id,
          includeRuns: true,
        });
        const dupRun = afterDup.runs?.find((r) => r.id === dup.runId);
        assert.include(dupRun, { status: "failed", failure: "invalidResponse" });
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "allows long Chinese note writes above 2048 bytes while keeping 2048B cap on small tools",
  () =>
    Effect.gen(function* () {
      const longMarkdown =
        "# 季度深度工作手册\n" +
        "一、总体目标与每周时间块排期表：上午专注处理复杂任务，午后集中沟通并留出复盘与恢复缓冲。\n".repeat(
          45,
        );
      assert.isAbove(new TextEncoder().encode(longMarkdown).byteLength, 5_000);
      let createdNoteId = "";
      let appendToolResult: Record<string, unknown> | undefined;
      let step = 0;
      let oversizeSmallTool = false;
      const driver = makeSilanLayer((request) => {
        if (oversizeSmallTool) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "oversize-read",
              toolName: "readNote",
              arguments: { objectId: "x".repeat(2_100) },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        step += 1;
        if (step === 1) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "create-long-note",
              toolName: "createNote",
              arguments: { title: "季度深度工作手册" },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        if (step === 2) {
          const toolMsg = request.messages.findLast((m) => m.role === "tool");
          const created = JSON.parse(toolMsg!.content) as { objectId: string; revision: number };
          createdNoteId = created.objectId;
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "append-long-note",
              toolName: "appendToNote",
              arguments: {
                objectId: created.objectId,
                expectedRevision: created.revision,
                markdown: longMarkdown,
              },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        if (step === 3) {
          const toolMsg = request.messages.findLast((m) => m.role === "tool");
          appendToolResult = JSON.parse(toolMsg!.content) as Record<string, unknown>;
        }
        return reply("Saved the long note.");
      });
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        yield* service.createConversation(owner, createInput);
        const first = yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("long-note-msg"),
          content: "Write a long Chinese note.",
        });
        yield* runtime.drain("foreground");
        const detail = yield* service.getConversation(owner, {
          conversationId: first.conversation.id,
          includeRuns: true,
        });
        assert.equal(detail.runs?.[0]?.status, "completed");
        assert.equal(detail.runs?.[0]?.text, "Saved the long note.");
        assert.isUndefined(appendToolResult?.error);
        const exported = yield* service.exportNoteMarkdown(owner, {
          objectId: SilanWorkObjectId.make(createdNoteId),
          limitBytes: 8_192,
        });
        assert.include(exported.markdown, "# 季度深度工作手册");
        assert.isAbove(exported.markdown.length, 1_500);

        oversizeSmallTool = true;
        const second = yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("oversize-small-tool"),
          expectedRevision: detail.conversation.revision,
          content: "Read with oversized id.",
        });
        yield* runtime.drain("foreground");
        const afterOversize = yield* service.getConversation(owner, {
          conversationId: second.conversation.id,
          includeRuns: true,
        });
        const oversizeRun = afterOversize.runs?.find((r) => r.id === second.runId);
        assert.include(oversizeRun, { status: "failed", failure: "invalidResponse" });
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "returns block ids from readNote so updateNoteBlocks edits one block without touching siblings",
  () =>
    Effect.gen(function* () {
      const objectId = SilanWorkObjectId.make("note-edit-one-block");
      const lines = [
        "周一：上午架构设计、下午核心开发",
        "周二：上午接口联调、下午代码审查",
        "周三：上午文档整理、下午技术调研",
        "周四：上午性能优化、下午回归测试",
        "周五：上午整理周报、下午清理待办",
      ];
      let step = 0;
      const driver = makeSilanLayer((request) => {
        step += 1;
        if (step === 1) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "find-schedule",
              toolName: "findNotes",
              arguments: { query: "每周节奏" },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        if (step === 2) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "read-schedule",
              toolName: "readNote",
              arguments: { objectId },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        if (step === 3) {
          const toolMsg = request.messages.findLast((m) => m.role === "tool");
          const read = JSON.parse(toolMsg!.content) as {
            revision: number;
            blocks?: ReadonlyArray<{ id: string; kind: string; text: string }>;
          };
          const friday = read.blocks?.find((block) => block.text.startsWith("周五"));
          assert.ok(friday, "readNote must return block ids so updateNoteBlocks can target Friday");
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "edit-friday",
              toolName: "updateNoteBlocks",
              arguments: {
                objectId,
                expectedRevision: read.revision,
                blocks: [{ blockId: friday!.id, text: "周五：上午复盘、下午自由学习" }],
              },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        return reply("Updated Friday.");
      });
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        yield* service.mutateNotes(owner, {
          commandId: CommandId.make("seed-schedule"),
          mutations: [
            {
              action: "create",
              objectId,
              title: "每周节奏",
              blocks: lines.map((text, index) => ({
                action: "put" as const,
                block: {
                  id: `day-${index}`,
                  kind: "text" as const,
                  parent_id: null,
                  order: (index + 1) * 1024,
                  content: [{ text }],
                },
              })),
            },
          ],
        });
        yield* service.createConversation(owner, createInput);
        yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("edit-friday-msg"),
          content: "把「每周节奏」里周五那一行改成「上午复盘、下午自由学习」，其他行不要动。",
        });
        yield* runtime.drain("foreground");
        const exported = yield* service.exportNoteMarkdown(owner, { objectId });
        assert.deepEqual(
          exported.blocks?.map((b) => [b.id, b.text]),
          [
            ["day-0", lines[0]],
            ["day-1", lines[1]],
            ["day-2", lines[2]],
            ["day-3", lines[3]],
            ["day-4", "周五：上午复盘、下午自由学习"],
          ],
        );
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "editAndResendLastMessage replaces the last user message, excludes the old turn from regenerated context, preserves audit logs, and replays idempotently",
  () =>
    Effect.gen(function* () {
      const seenRequests: SilanModelRequest[] = [];
      let callIndex = 0;
      const driver = makeSilanLayer((request) => {
        seenRequests.push(request);
        callIndex += 1;
        if (callIndex === 1) return reply("Reply one");
        if (callIndex === 2) return reply("Old wrong reply two");
        return reply("Regenerated reply two");
      });

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const unified = yield* UnifiedMemoryStore;
        yield* registerOwner();

        const created = yield* service.createConversation(owner, {
          commandId: CommandId.make("edit-happy-create"),
          conversationId: createInput.conversationId,
          title: "Edit resend topic",
          initialMessage: { content: "Keep turn one", runRequest: { materials: [] } },
        });
        yield* runtime.drain("foreground");

        const turn2 = yield* service.appendUserMessage(owner, {
          commandId: CommandId.make("edit-happy-turn2"),
          conversationId: created.conversation.id,
          expectedRevision: created.conversation.revision,
          content: "Typo in turn two",
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");
        assert.ok(turn2.runId);

        const resolvedOwner = {
          environmentId,
          ownerScope: created.conversation.ownerScope,
        };
        const mem = yield* unified.record(resolvedOwner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId: created.conversation.createdByPrincipalId },
          body: "Audit baseline memory",
        });
        yield* unified.recordAccesses(resolvedOwner, [
          {
            actorKind: "silan",
            conversationId: created.conversation.id,
            runId: turn2.runId,
            memoryId: mem.id,
            memoryRevision: mem.revision,
            layer: "L2",
            accessKind: "opened",
          },
        ]);

        const ready = yield* Deferred.make<void>();
        const subscription = yield* service.subscribe(owner, { includeMemory: true }).pipe(
          Stream.tap((event) =>
            event.type === "snapshot" ? Deferred.succeed(ready, undefined) : Effect.void,
          ),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* Deferred.await(ready);

        const editInput = {
          commandId: CommandId.make("edit-happy-resend"),
          conversationId: created.conversation.id,
          messageId: turn2.message.id,
          expectedRevision: turn2.conversation.revision,
          content: "Corrected turn two",
        };
        const edited = yield* service.editAndResendLastMessage(owner, editInput);
        assert.equal(edited.replacedMessageId, turn2.message.id);
        assert.equal(edited.supersededRunId, turn2.runId);
        assert.notEqual(edited.runId, turn2.runId);
        assert.equal(edited.message.content, "Corrected turn two");
        assert.deepEqual(edited.message.provenance, {
          sourceKind: "editedMessage",
          sourceId: turn2.message.id,
          sourceRevision: turn2.message.revision,
        });
        assert.equal(edited.conversation.revision, turn2.conversation.revision + 1);

        // Idempotent replay returns the same committed result without starting another run.
        const replayed = yield* service.editAndResendLastMessage(owner, editInput);
        assert.deepEqual(replayed, edited);

        const events = yield* Fiber.join(subscription);
        const liveEvent = events[1];
        assert.equal(liveEvent?.type, "messageReplaced");
        if (liveEvent?.type === "messageReplaced") {
          assert.equal(liveEvent.replacedMessageId, turn2.message.id);
          assert.equal(liveEvent.message.id, edited.message.id);
        }

        yield* runtime.drain("foreground");

        // Regenerated model context must include turn 1 and the corrected message, never the replaced turn.
        const regenerated = seenRequests[2];
        assert.ok(regenerated);
        const serialized = JSON.stringify(regenerated.messages);
        assert.include(serialized, "Keep turn one");
        assert.include(serialized, "Reply one");
        assert.include(serialized, "Corrected turn two");
        assert.notInclude(serialized, "Typo in turn two");
        assert.notInclude(serialized, "Old wrong reply two");

        // Active conversation read shows only active messages and their runs.
        const detail = yield* service.getConversation(owner, {
          conversationId: created.conversation.id,
          includeRuns: true,
        });
        assert.deepEqual(
          detail.messages.map((m) => m.content),
          ["Corrected turn two", "Keep turn one"],
        );
        assert.deepEqual(detail.runs?.map((r) => r.text).toSorted(), [
          "Regenerated reply two",
          "Reply one",
        ]);

        // Old message & superseded run stay durable in SQLite, and migration 127 audit log stays intact.
        const [archivedMsg] = yield* sql<{ readonly lifecycle: string; readonly content: string }>`
          SELECT lifecycle, content FROM silan_conversation_messages
          WHERE conversation_id = ${created.conversation.id} AND message_id = ${turn2.message.id}
        `;
        assert.deepEqual(archivedMsg, { lifecycle: "archived", content: "Typo in turn two" });
        const [oldRun] = yield* sql<{ readonly status: string; readonly text: string }>`
          SELECT status, text FROM silan_runs WHERE run_id = ${turn2.runId}
        `;
        assert.deepEqual(oldRun, { status: "completed", text: "Old wrong reply two" });
        const accessLogRows = yield* sql<{ readonly runId: string }>`
          SELECT run_id AS runId FROM silan_memory_access_log WHERE run_id = ${turn2.runId}
        `;
        assert.lengthOf(accessLogRows, 1);
      }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "editAndResendLastMessage rejects notLatest, runActive, and stale revision with typed errors",
  () =>
    Effect.gen(function* () {
      const driver = makeSilanLayer(() => reply("Done"));

      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();

        const created = yield* service.createConversation(owner, {
          commandId: CommandId.make("edit-err-create"),
          conversationId: createInput.conversationId,
          initialMessage: { content: "First message", runRequest: { materials: [] } },
        });
        assert.ok(created.message);

        // Run is currently queued (active) -> runActive.
        const activeError = yield* Effect.flip(
          service.editAndResendLastMessage(owner, {
            commandId: CommandId.make("edit-err-active"),
            conversationId: created.conversation.id,
            messageId: created.message.id,
            expectedRevision: created.conversation.revision,
            content: "Cannot edit while active",
          }),
        );
        assert.equal(activeError._tag, "SilanEditMessageError");
        if (activeError._tag === "SilanEditMessageError") {
          assert.equal(activeError.reason, "runActive");
        }

        yield* runtime.drain("foreground");

        const turn2 = yield* service.appendUserMessage(owner, {
          commandId: CommandId.make("edit-err-turn2"),
          conversationId: created.conversation.id,
          expectedRevision: created.conversation.revision,
          content: "Second message",
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");

        // Stale revision -> SilanRevisionConflictError.
        const staleError = yield* Effect.flip(
          service.editAndResendLastMessage(owner, {
            commandId: CommandId.make("edit-err-stale"),
            conversationId: created.conversation.id,
            messageId: turn2.message.id,
            expectedRevision: created.conversation.revision,
            content: "Stale edit",
          }),
        );
        assert.equal(staleError._tag, "SilanRevisionConflictError");

        // Editing an earlier message -> notLatest.
        const notLatestError = yield* Effect.flip(
          service.editAndResendLastMessage(owner, {
            commandId: CommandId.make("edit-err-older"),
            conversationId: created.conversation.id,
            messageId: created.message.id,
            expectedRevision: turn2.conversation.revision,
            content: "Edit first message",
          }),
        );
        assert.equal(notLatestError._tag, "SilanEditMessageError");
        if (notLatestError._tag === "SilanEditMessageError") {
          assert.equal(notLatestError.reason, "notLatest");
        }

        // Editing the latest succeeds, and then targeting the archived message returns notLatest.
        const edited = yield* service.editAndResendLastMessage(owner, {
          commandId: CommandId.make("edit-err-ok"),
          conversationId: created.conversation.id,
          messageId: turn2.message.id,
          expectedRevision: turn2.conversation.revision,
          content: "Second message v2",
        });
        yield* runtime.drain("foreground");

        const archivedTargetError = yield* Effect.flip(
          service.editAndResendLastMessage(owner, {
            commandId: CommandId.make("edit-err-archived-msg"),
            conversationId: created.conversation.id,
            messageId: turn2.message.id,
            expectedRevision: edited.conversation.revision,
            content: "Edit archived message",
          }),
        );
        assert.equal(archivedTargetError._tag, "SilanEditMessageError");
        if (archivedTargetError._tag === "SilanEditMessageError") {
          assert.equal(archivedTargetError.reason, "notLatest");
        }
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "editAndResendLastMessage retracts unconfirmed candidate memories from the replaced message while preserving confirmed memories and earlier-turn candidates",
  () =>
    Effect.gen(function* () {
      const driver = makeSilanLayer(() => reply("Noted."));

      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const unified = yield* UnifiedMemoryStore;
        const experiences = yield* SilanExperiences;
        yield* registerOwner();

        const created = yield* service.createConversation(owner, {
          commandId: CommandId.make("edit-mem-create"),
          conversationId: createInput.conversationId,
          initialMessage: { content: "Earlier preference", runRequest: { materials: [] } },
        });
        assert.ok(created.message);
        yield* runtime.drain("foreground");

        const resolvedOwner = {
          environmentId,
          ownerScope: created.conversation.ownerScope,
        };
        const exp1 = yield* experiences.captureMessage(
          { ...resolvedOwner, conversationId: created.conversation.id },
          created.message.id,
          DateTime.formatIso(yield* DateTime.now),
        );
        // Candidate memory tied to turn 1 must NOT be retracted when turn 2 is edited.
        const turn1Candidate = yield* unified.record(resolvedOwner, {
          scope: { kind: "conversation", conversationId: created.conversation.id },
          conversationId: created.conversation.id,
          kind: "fact",
          origin: "silanInferred",
          author: { kind: "silan" },
          source: { kind: "userMessage", id: exp1.experienceId, revision: exp1.experienceRevision },
          body: "Turn 1 candidate fact",
        });

        const turn2 = yield* service.appendUserMessage(owner, {
          commandId: CommandId.make("edit-mem-turn2"),
          conversationId: created.conversation.id,
          expectedRevision: created.conversation.revision,
          content: "I moved to Kyoto and prefer oolong tea",
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");

        const exp2 = yield* experiences.captureMessage(
          { ...resolvedOwner, conversationId: created.conversation.id },
          turn2.message.id,
          DateTime.formatIso(yield* DateTime.now),
        );
        const turn2Source = {
          kind: "userMessage" as const,
          id: exp2.experienceId,
          revision: exp2.experienceRevision,
        };

        // Unconfirmed candidate fact from turn 2.
        const turn2Candidate = yield* unified.record(resolvedOwner, {
          scope: { kind: "conversation", conversationId: created.conversation.id },
          conversationId: created.conversation.id,
          kind: "fact",
          origin: "silanInferred",
          author: { kind: "silan" },
          source: turn2Source,
          body: "Prefers oolong tea",
        });

        // Unconfirmed candidate preference from turn 2.
        const turn2Preference = yield* unified.record(resolvedOwner, {
          scope: { kind: "conversation", conversationId: created.conversation.id },
          conversationId: created.conversation.id,
          kind: "preference",
          origin: "silanInferred",
          author: { kind: "silan" },
          source: turn2Source,
          body: "Likes afternoon tea breaks",
        });

        // Candidate memory from turn 2 that the user explicitly confirmed -> must survive.
        const turn2ToConfirm = yield* unified.record(resolvedOwner, {
          scope: { kind: "conversation", conversationId: created.conversation.id },
          conversationId: created.conversation.id,
          kind: "fact",
          origin: "silanInferred",
          author: { kind: "silan" },
          source: turn2Source,
          body: "Moved to Kyoto",
        });
        yield* service.mutateMemoryEntry(owner, {
          commandId: CommandId.make("edit-mem-t2-confirm-act"),
          change: {
            action: "confirm",
            memoryId: turn2ToConfirm.id,
            expectedRevision: turn2ToConfirm.revision,
          },
        });

        const edited = yield* service.editAndResendLastMessage(owner, {
          commandId: CommandId.make("edit-mem-resend"),
          conversationId: created.conversation.id,
          messageId: turn2.message.id,
          expectedRevision: turn2.conversation.revision,
          content: "Actually I moved to Osaka",
        });

        assert.include(edited.sideEffects.retractedCandidateMemoryIds, turn2Candidate.id);
        assert.include(edited.sideEffects.retractedCandidateMemoryIds, turn2Preference.id);
        assert.notInclude(edited.sideEffects.retractedCandidateMemoryIds, turn1Candidate.id);
        assert.deepEqual(
          edited.sideEffects.confirmedMemories.map((item) => item.memoryId),
          [turn2ToConfirm.id],
        );

        const t2CandUnified = yield* unified.get(resolvedOwner, turn2Candidate.id);
        const t2PrefUnified = yield* unified.get(resolvedOwner, turn2Preference.id);
        const t2ConfUnified = yield* unified.get(resolvedOwner, turn2ToConfirm.id);
        const t1CandUnified = yield* unified.get(resolvedOwner, turn1Candidate.id);

        assert.equal(t2CandUnified?.status, "retracted");
        assert.equal(t2PrefUnified?.status, "retracted");
        assert.equal(t2ConfUnified?.status, "active");
        assert.equal(t1CandUnified?.status, "candidate");
      }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "editAndResendLastMessage preserves and reports surviving notes, started work, and approvals",
  () =>
    Effect.gen(function* () {
      let step = 0;
      const driver = makeSilanLayer(() => {
        step += 1;
        if (step === 1) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "create-note-1",
              toolName: "createNote",
              arguments: {
                title: "Launch Checklist",
              },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        return reply("Created the launch checklist.");
      });

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();

        const created = yield* service.createConversation(owner, {
          commandId: CommandId.make("edit-fx-create"),
          conversationId: createInput.conversationId,
          initialMessage: { content: "Create Launch Checklist", runRequest: { materials: [] } },
        });
        assert.ok(created.message);
        assert.ok(created.runId);
        yield* runtime.drain("foreground");

        // Record a surviving approved + started work and an approved bot decision linked to the replaced run.
        const workId = SilanWorkId.make("a".repeat(32));
        const botId = "bot-surviving-1";
        const now = "2026-12-01T18:00:00.000Z";
        yield* sql`
          INSERT INTO silan_work (
            id, environment_id, owner_scope, principal_id, conversation_id, source_run_id,
            expires_at_ms, status, work_json, budget_used
          ) VALUES (
            ${workId}, ${environmentId}, ${created.conversation.ownerScope},
            ${created.conversation.createdByPrincipalId}, ${created.conversation.id},
            ${created.runId}, ${1_900_000_000_000}, 'approved',
            ${JSON.stringify({ title: "Deploy staging build" })}, 1
          )
        `;
        yield* sql`
          INSERT INTO silan_bots (
            environment_id, owner_scope, bot_id, revision, lifecycle, tenancy, sort_order,
            bot_json, created_at, updated_at
          ) VALUES (
            ${environmentId}, ${created.conversation.ownerScope}, ${botId}, 1, 'active', 'permanent', 1,
            ${JSON.stringify({ id: botId, name: "Release Bot" })}, ${now}, ${now}
          )
        `;
        yield* sql`
          INSERT INTO silan_bot_decisions (
            environment_id, owner_scope, decision_id, bot_id, thread_id, work_id,
            verdict, decision_json, created_at, decided_at
          ) VALUES (
            ${environmentId}, ${created.conversation.ownerScope}, 'dec-surviving-1', ${botId},
            'thread-surviving-1', ${workId}, 'userApproved',
            ${JSON.stringify({ prompt: "Run staging migration" })}, ${now}, ${now}
          )
        `;

        const edited = yield* service.editAndResendLastMessage(owner, {
          commandId: CommandId.make("edit-fx-resend"),
          conversationId: created.conversation.id,
          messageId: created.message.id,
          expectedRevision: created.conversation.revision,
          content: "Actually just outline Launch Checklist without creating a note",
        });

        assert.equal(edited.sideEffects.notesWritten.length, 1);
        assert.equal(edited.sideEffects.notesWritten[0]?.title, "Launch Checklist");
        assert.deepEqual(edited.sideEffects.worksStarted, [
          { workId, title: "Deploy staging build", status: "approved" },
        ]);
        assert.deepEqual(edited.sideEffects.approvalsGiven, [
          { kind: "work", id: workId, summary: "Deploy staging build" },
          { kind: "botDecision", id: "dec-surviving-1", summary: "Run staging migration" },
        ]);

        // Surviving note and work remain intact in storage.
        const createdNoteId = edited.sideEffects.notesWritten[0]!.objectId;
        const notePage = yield* service.exportNoteMarkdown(owner, { objectId: createdNoteId });
        assert.equal(notePage.title, "Launch Checklist");
        const [workRow] = yield* sql<{ readonly status: string }>`
          SELECT status FROM silan_work WHERE id = ${workId}
        `;
        assert.equal(workRow?.status, "approved");
      }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "defaults inspectMaterial limit to a text page, hints on empty findConversations query, and surfaces availableExecutors on self-approved Work",
  () => {
    const toolResults: Array<{ readonly tool: string; readonly body: Record<string, unknown> }> =
      [];
    let step = 0;
    const callTool = (toolName: string, args: SilanModelToolCall["arguments"]) =>
      Stream.fromIterable<SilanModelStreamEvent>([
        started,
        {
          type: "toolCallCompleted",
          toolCallId: `call-${step}`,
          index: 0,
          toolName,
          arguments: args,
        },
        { type: "completed", finishReason: "tool_calls" },
      ]);
    const driver = makeSilanLayer((request) => {
      const last = request.messages.findLast(({ role }) => role === "tool");
      if (last?.role === "tool") {
        const prevCall = request.messages
          .flatMap((message) => (message.role === "assistant" ? (message.toolCalls ?? []) : []))
          .find((entry) => entry.toolCallId === last.toolCallId);
        if (prevCall) {
          toolResults.push({
            tool: prevCall.toolName,
            body: JSON.parse(last.content) as Record<string, unknown>,
          });
        }
      }
      const dynamic = dynamicContextText(request.messages);
      const materialId = /"materialId":"([^"]+)"/u.exec(dynamic)?.[1] ?? "";
      switch (step++) {
        case 0:
          return callTool("inspectMaterial", { materialId });
        case 1:
          return callTool("findConversations", { query: "数据清洗" });
        case 2:
          return callTool("proposeWork", {
            title: "Totals job",
            goal: "Produce totals.csv",
            target: "sandbox",
            askUser: false,
            approvalReason: "Contained in sandbox",
            categories: ["read", "write"],
            budget: 1,
            expiresInMinutes: 15,
            acceptance: [{ description: "totals.csv exists" }],
          });
        case 3:
          return callTool("checkWork", {});
        case 4: {
          const listed = toolResults.find((entry) => entry.tool === "checkWork")?.body as
            | { works?: ReadonlyArray<{ workId?: string }> }
            | undefined;
          return callTool("checkWork", { workId: listed?.works?.[0]?.workId ?? "" });
        }
        case 5:
          return callTool("proposeWork", {
            title: "Bad mount ids",
            goal: "Produce totals.csv",
            target: "mountedRepo",
            spaceId: "",
            mountId: "",
            projectId: "",
            askUser: false,
            approvalReason: "Testing empty optional ids",
            categories: ["read", "write"],
            budget: 1,
            expiresInMinutes: 15,
            acceptance: [{ description: "totals.csv exists" }],
          });
        default:
          return reply("All checked.");
      }
    });
    const adapters = Layer.mock(ProviderAdapterRegistryV2)({
      list: () => Effect.succeed([ProviderInstanceId.make("codex")]),
      get: () => Effect.succeed({ driver: "codex" } as never),
    });
    return Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* service.createConversation(owner, createInput);
      const sent = yield* service.appendUserMessage(owner, {
        ...generatingInput,
        runRequest: {
          materials: [{ name: "cedar.md", text: "Cedar seats 24." }],
        },
      });
      yield* runtime.drain("foreground");

      const inspect = toolResults.find((entry) => entry.tool === "inspectMaterial")?.body;
      assert.equal(inspect?.text, "Cedar seats 24.");
      assert.equal(inspect?.offset, 0);
      assert.equal(inspect?.nextOffset, null);

      const detail = yield* service.getConversation(owner, {
        conversationId: createInput.conversationId,
        includeRuns: true,
      });
      const run = detail.runs?.find(({ id }) => id === sent.runId);
      const inspection = run?.activity?.find((entry) => entry.kind === "inspection");
      assert.isDefined(inspection?.range);
      assert.isAbove(inspection!.range!.end, inspection!.range!.start);

      const found = toolResults.find((entry) => entry.tool === "findConversations")?.body;
      assert.deepEqual(found?.conversations, []);
      assert.isString(found?.hint);
      assert.include(String(found?.hint).toLowerCase(), "omit query");

      const proposed = toolResults.find((entry) => entry.tool === "proposeWork")?.body;
      expect(proposed).toMatchObject({
        status: "approved",
        revision: 1,
        availableExecutors: [
          expect.objectContaining({ instanceId: "codex", driver: "codex" }),
          expect.objectContaining({ instanceId: "silan-model", driver: "silanModel" }),
        ],
      });

      const checkResults = toolResults
        .filter((entry) => entry.tool === "checkWork")
        .map((entry) => entry.body);
      expect(checkResults[0]).toMatchObject({
        availableExecutors: [
          expect.objectContaining({ instanceId: "codex", driver: "codex" }),
          expect.objectContaining({ instanceId: "silan-model", driver: "silanModel" }),
        ],
        works: [
          expect.objectContaining({
            goal: "Produce totals.csv",
            target: "sandbox",
          }),
        ],
      });
      expect(checkResults[1]).toMatchObject({
        works: [
          expect.objectContaining({
            goal: "Produce totals.csv",
            target: "sandbox",
            categories: ["read", "write"],
          }),
        ],
      });
      const invalidProposal = toolResults
        .filter((entry) => entry.tool === "proposeWork")
        .at(1)?.body;
      expect(invalidProposal).toMatchObject({ error: "invalidArguments" });
      assert.include(String(invalidProposal?.message).toLowerCase(), "empty optional");
    }).pipe(
      Effect.provide(
        driver.pipe(
          Layer.provide(adapters),
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "silan-work-exec-" })),
          Layer.provide(NodeServices.layer),
          Layer.provide(SqlitePersistence.layerMemory),
        ),
      ),
    );
  },
);

it.effect(
  "attaches read-only forkOriginSummary across active, archived, deleted, and foreign-scope states",
  () =>
    Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const sql = yield* SqlClient.SqlClient;

      const source = yield* service.createConversation(owner, {
        commandId: CommandId.make("fork-summary-source"),
        title: "Q4 Pricing Review",
        initialMessage: { content: "First question" },
      });
      assert.equal(source.conversation.forkOriginSummary, undefined);

      const branch = yield* service.forkConversation(owner, {
        commandId: CommandId.make("fork-summary-branch"),
        conversationId: source.conversation.id,
        messageId: source.message!.id,
      });
      assert.deepStrictEqual(branch.conversation.forkOriginSummary, {
        status: "active",
        title: "Q4 Pricing Review",
        spaceId: null,
      });

      const detailActive = yield* service.getConversation(owner, {
        conversationId: branch.conversation.id,
      });
      assert.deepStrictEqual(detailActive.conversation.forkOriginSummary, {
        status: "active",
        title: "Q4 Pricing Review",
        spaceId: null,
      });
      const listedActive = yield* service.listConversations(owner, {});
      assert.deepStrictEqual(
        listedActive.conversations.find((c) => c.id === branch.conversation.id)?.forkOriginSummary,
        {
          status: "active",
          title: "Q4 Pricing Review",
          spaceId: null,
        },
      );

      // Renaming the source updates forkOriginSummary dynamically on subsequent reads.
      yield* service.setConversationTitle(owner, {
        commandId: CommandId.make("fork-summary-rename"),
        conversationId: source.conversation.id,
        expectedRevision: source.conversation.revision,
        title: "Q4 Pricing Review (Updated)",
      });
      const detailRenamed = yield* service.getConversation(owner, {
        conversationId: branch.conversation.id,
      });
      assert.deepStrictEqual(detailRenamed.conversation.forkOriginSummary, {
        status: "active",
        title: "Q4 Pricing Review (Updated)",
        spaceId: null,
      });

      // Archiving the source reports status "archived" while preserving title.
      yield* sql`
        UPDATE silan_conversations
        SET lifecycle = 'archived'
        WHERE environment_id = ${source.conversation.environmentId}
          AND conversation_id = ${source.conversation.id}
      `;
      const detailArchived = yield* service.getConversation(owner, {
        conversationId: branch.conversation.id,
      });
      assert.deepStrictEqual(detailArchived.conversation.forkOriginSummary, {
        status: "archived",
        title: "Q4 Pricing Review (Updated)",
        spaceId: null,
      });
      const listedArchived = yield* service.listConversations(owner, {});
      assert.deepStrictEqual(
        listedArchived.conversations.find((c) => c.id === branch.conversation.id)
          ?.forkOriginSummary,
        {
          status: "archived",
          title: "Q4 Pricing Review (Updated)",
          spaceId: null,
        },
      );

      // Physical deletion reports status "deleted" with null title and spaceId.
      yield* sql`
        DELETE FROM silan_conversation_messages
        WHERE environment_id = ${source.conversation.environmentId}
          AND conversation_id = ${source.conversation.id}
      `;
      yield* sql`
        DELETE FROM silan_conversations
        WHERE environment_id = ${source.conversation.environmentId}
          AND conversation_id = ${source.conversation.id}
      `;
      const detailDeleted = yield* service.getConversation(owner, {
        conversationId: branch.conversation.id,
      });
      assert.deepStrictEqual(detailDeleted.conversation.forkOriginSummary, {
        status: "deleted",
        title: null,
        spaceId: null,
      });
      const listedDeleted = yield* service.listConversations(owner, {});
      assert.deepStrictEqual(
        listedDeleted.conversations.find((c) => c.id === branch.conversation.id)?.forkOriginSummary,
        {
          status: "deleted",
          title: null,
          spaceId: null,
        },
      );

      // A source in a foreign owner_scope must be hidden as "inaccessible" with no title/space leak.
      const foreignConvId = SilanConversationId.make("foreign-scope-conv");
      const foreignSpaceId = SilanSpaceId.make("foreign-secret-space");
      const now = "2026-11-18T12:00:00.000Z";
      yield* sql`
        INSERT INTO silan_scope_states (
          environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
        ) VALUES (${branch.conversation.environmentId}, 'personal:other-owner', 'other-owner', 0, 1, ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO silan_conversations (
          environment_id, owner_scope, conversation_id, space_id,
          created_by_principal_id, title, lifecycle,
          revision, message_count, last_message_at, created_sequence, created_at, updated_at
        ) VALUES (
          ${branch.conversation.environmentId}, 'personal:other-owner', ${foreignConvId}, ${foreignSpaceId},
          'other-owner', 'Top Secret Foreign Title', 'active',
          1, 0, NULL, 1, ${now}, ${now}
        )
      `;
      yield* sql`
        UPDATE silan_conversations
        SET forked_from_conversation_id = ${foreignConvId}
        WHERE environment_id = ${branch.conversation.environmentId}
          AND conversation_id = ${branch.conversation.id}
      `;
      const detailForeign = yield* service.getConversation(owner, {
        conversationId: branch.conversation.id,
      });
      assert.deepStrictEqual(detailForeign.conversation.forkOriginSummary, {
        status: "inaccessible",
        title: null,
        spaceId: null,
      });
      const listedForeign = yield* service.listConversations(owner, {});
      assert.deepStrictEqual(
        listedForeign.conversations.find((c) => c.id === branch.conversation.id)?.forkOriginSummary,
        {
          status: "inaccessible",
          title: null,
          spaceId: null,
        },
      );

      // A source in the same scope but created by a different principal is also hidden.
      const foreignPrincipalConvId = SilanConversationId.make("foreign-principal-conv");
      yield* sql`
        INSERT INTO silan_conversations (
          environment_id, owner_scope, conversation_id, space_id,
          created_by_principal_id, title, lifecycle,
          revision, message_count, last_message_at, created_sequence, created_at, updated_at
        ) VALUES (
          ${branch.conversation.environmentId}, ${branch.conversation.ownerScope}, ${foreignPrincipalConvId}, ${foreignSpaceId},
          'another-principal', 'Another Principal Secret', 'active',
          1, 0, NULL, 1, ${now}, ${now}
        )
      `;
      yield* sql`
        UPDATE silan_conversations
        SET forked_from_conversation_id = ${foreignPrincipalConvId}
        WHERE environment_id = ${branch.conversation.environmentId}
          AND conversation_id = ${branch.conversation.id}
      `;
      const detailForeignPrincipal = yield* service.getConversation(owner, {
        conversationId: branch.conversation.id,
      });
      assert.deepStrictEqual(detailForeignPrincipal.conversation.forkOriginSummary, {
        status: "inaccessible",
        title: null,
        spaceId: null,
      });
    }).pipe(Effect.provide(silanLayer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)))),
);

it.effect("pages around aroundMessageId and validates message ownership on getConversation", () => {
  const driver = makeSilanLayer(() => reply("Reply text"));
  return Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const sql = yield* SqlClient.SqlClient;

    const created = yield* service.createConversation(owner, {
      commandId: CommandId.make("around-create"),
      title: "Deep History",
      initialMessage: { content: "Message 1" },
    });
    const conversationId = created.conversation.id;
    let revision = created.conversation.revision;
    const messageIds: SilanMessageId[] = [created.message!.id];
    for (let i = 2; i <= 12; i += 1) {
      const appended = yield* service.appendUserMessage(owner, {
        commandId: CommandId.make(`around-msg-${i}`),
        conversationId,
        expectedRevision: revision,
        content: `Message ${i}`,
        ...(i === 6 ? { runRequest: { materials: [] } } : {}),
      });
      revision = appended.conversation.revision;
      messageIds.push(appended.message.id);
      if (i === 6) {
        yield* runtime.drain("foreground");
        revision = (yield* service.getConversation(owner, { conversationId })).conversation
          .revision;
      }
    }

    const other = yield* service.createConversation(owner, {
      commandId: CommandId.make("around-other"),
      initialMessage: { content: "Other conversation message" },
    });

    // Middle anchor (ordinal 6, limit 5) -> [8, 7, 6, 5, 4] + cursor at 4.
    const middle = yield* service.getConversation(owner, {
      conversationId,
      aroundMessageId: messageIds[5]!,
      limit: 5,
      includeRuns: true,
    });
    assert.deepStrictEqual(
      middle.messages.map((m) => m.ordinal),
      [8, 7, 6, 5, 4],
    );
    assert.deepStrictEqual(middle.nextCursor, { ordinal: 4, messageId: messageIds[3]! });
    assert.deepStrictEqual(
      middle.runs?.map((r) => [r.inputMessageId, r.text]),
      [[messageIds[5]!, "Reply text"]],
    );

    const older = yield* service.listMessages(owner, {
      conversationId,
      cursor: middle.nextCursor!,
      limit: 5,
    });
    assert.deepStrictEqual(
      older.messages.map((m) => m.ordinal),
      [3, 2, 1],
    );
    assert.equal(older.nextCursor, null);

    // Near-start anchor (ordinal 1, limit 5) borrows budget from newer -> [5, 4, 3, 2, 1].
    const startPage = yield* service.getConversation(owner, {
      conversationId,
      aroundMessageId: messageIds[0]!,
      limit: 5,
    });
    assert.deepStrictEqual(
      startPage.messages.map((m) => m.ordinal),
      [5, 4, 3, 2, 1],
    );
    assert.equal(startPage.nextCursor, null);

    // Near-end anchor (ordinal 12, limit 5) borrows budget from older -> [12, 11, 10, 9, 8].
    const endPage = yield* service.getConversation(owner, {
      conversationId,
      aroundMessageId: messageIds[11]!,
      limit: 5,
    });
    assert.deepStrictEqual(
      endPage.messages.map((m) => m.ordinal),
      [12, 11, 10, 9, 8],
    );
    assert.deepStrictEqual(endPage.nextCursor, { ordinal: 8, messageId: messageIds[7]! });

    // Limit 1 returns just the anchor and still reports nextCursor when older messages exist.
    const single = yield* service.getConversation(owner, {
      conversationId,
      aroundMessageId: messageIds[5]!,
      limit: 1,
    });
    assert.deepStrictEqual(
      single.messages.map((m) => m.ordinal),
      [6],
    );
    assert.deepStrictEqual(single.nextCursor, { ordinal: 6, messageId: messageIds[5]! });

    // Message belonging to a different conversation is rejected.
    const foreignMessageError = yield* Effect.flip(
      service.getConversation(owner, {
        conversationId,
        aroundMessageId: other.message!.id,
      }),
    );
    assert.equal(foreignMessageError._tag, "SilanValidationError");
    if (foreignMessageError._tag === "SilanValidationError") {
      assert.equal(foreignMessageError.reason, "messageNotFound");
    }

    // Missing message is rejected.
    const missingMessageError = yield* Effect.flip(
      service.getConversation(owner, {
        conversationId,
        aroundMessageId: SilanMessageId.make("does-not-exist"),
      }),
    );
    assert.equal(missingMessageError._tag, "SilanValidationError");
    if (missingMessageError._tag === "SilanValidationError") {
      assert.equal(missingMessageError.reason, "messageNotFound");
    }

    // Archived message is rejected.
    yield* sql`
      UPDATE silan_conversation_messages
      SET lifecycle = 'archived'
      WHERE environment_id = ${created.conversation.environmentId}
        AND conversation_id = ${conversationId}
        AND message_id = ${messageIds[2]!}
    `;
    const archivedMessageError = yield* Effect.flip(
      service.getConversation(owner, {
        conversationId,
        aroundMessageId: messageIds[2]!,
      }),
    );
    assert.equal(archivedMessageError._tag, "SilanValidationError");
    if (archivedMessageError._tag === "SilanValidationError") {
      assert.equal(archivedMessageError.reason, "messageNotFound");
    }

    // Combining cursor and aroundMessageId is rejected.
    const combinedCursorError = yield* Effect.flip(
      service.getConversation(owner, {
        conversationId,
        aroundMessageId: messageIds[5]!,
        cursor: { ordinal: 8, messageId: messageIds[7]! },
      }),
    );
    assert.equal(combinedCursorError._tag, "SilanValidationError");
    if (combinedCursorError._tag === "SilanValidationError") {
      assert.equal(combinedCursorError.reason, "invalidCursor");
    }
  }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
});

it.effect(
  "returns focused schema error messages from note tools, creates styled callouts, and executes replaceNoteMarkdown",
  () =>
    Effect.gen(function* () {
      let round = 0;
      let createdNoteId = "";
      let invalidBody: Record<string, unknown> | undefined;
      let readAfterReplace: Record<string, unknown> | undefined;
      const driver = makeSilanLayer((request) => {
        round += 1;
        if (round === 1) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "n-create",
              toolName: "createNote",
              arguments: { title: "工具链验证" },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        const toolResults = request.messages.filter((m) => m.role === "tool");
        if (round === 2) {
          const created = JSON.parse(toolResults.at(-1)!.content) as {
            objectId: string;
            revision: number;
          };
          createdNoteId = created.objectId;
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "n-invalid-update",
              toolName: "updateNoteBlocks",
              arguments: {
                objectId: createdNoteId,
                expectedRevision: created.revision,
                blocks: [{ blockId: "blk-1", kind: "not-a-valid-kind" }],
              },
            },
            {
              type: "toolCallCompleted",
              index: 1,
              toolCallId: "n-callout",
              toolName: "appendToNote",
              arguments: {
                objectId: createdNoteId,
                expectedRevision: created.revision,
                kind: "callout",
                text: "提示卡片",
                icon: "💡",
                color: "yellow_background",
              },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        if (round === 3) {
          invalidBody = JSON.parse(
            toolResults.find((m) => m.toolCallId === "n-invalid-update")!.content,
          ) as Record<string, unknown>;
          const calloutResult = JSON.parse(
            toolResults.find((m) => m.toolCallId === "n-callout")!.content,
          ) as { revision: number };
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "n-replace",
              toolName: "replaceNoteMarkdown",
              arguments: {
                objectId: createdNoteId,
                expectedRevision: calloutResult.revision,
                markdown: "# 整页重写\n| 列 | 值 |\n| --- | --- |\n| A | 1 |",
              },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        if (round === 4) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "n-read",
              toolName: "readNote",
              arguments: { objectId: createdNoteId },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        readAfterReplace = JSON.parse(
          toolResults.find((m) => m.toolCallId === "n-read")!.content,
        ) as Record<string, unknown>;
        return reply("已完成笔记更新。");
      });
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        yield* service.createConversation(owner, createInput);
        yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("note-tools-check"),
          content: "帮我新建一篇笔记并整理表格",
        });
        yield* runtime.drain("foreground");
        assert.equal(invalidBody?.error, "invalidArguments");
        assert.isString(invalidBody?.message);
        const invalidMessage = typeof invalidBody?.message === "string" ? invalidBody.message : "";
        assert.include(invalidMessage, "kind");
        assert.isAtMost(invalidMessage.length, 512);
        const blocks = (readAfterReplace?.blocks ?? []) as Array<Record<string, unknown>>;
        assert.deepEqual(
          blocks.map((b) => b.kind),
          ["heading1", "table"],
        );
        assert.include(blocks[1]?.text as string, "A");
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "recovers from thinking/tool-call truncation with tools intact instead of entering finalizing",
  () =>
    Effect.gen(function* () {
      let round = 0;
      let round2HadTools = false;
      let round2HadRecoveryHint = false;
      const driver = makeSilanLayer((request) => {
        round += 1;
        if (round === 1) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            { type: "reasoningDelta", text: "Long planning before emitting a tool call..." },
            { type: "completed", finishReason: "length" },
          ]);
        }
        if (round === 2) {
          round2HadTools = Boolean(request.tools && request.tools.length > 0);
          round2HadRecoveryHint = request.messages.some(
            (m) => m.role === "system" && m.content.includes("replaceNoteMarkdown"),
          );
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "recovered-find",
              toolName: "findNotes",
              arguments: {},
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        return reply("Recovered and finished cleanly.");
      });
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        yield* service.createConversation(owner, createInput);
        yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("trunc-recover-tools"),
          content: "Find my notes and summarize them.",
        });
        yield* runtime.drain("foreground");
        const detail = yield* service.getConversation(owner, {
          conversationId: createInput.conversationId,
          includeRuns: true,
        });
        assert.isTrue(round2HadTools);
        assert.isTrue(round2HadRecoveryHint);
        assert.equal(detail.runs?.[0]?.status, "completed");
        assert.isUndefined(detail.runs?.[0]?.truncated);
        assert.equal(detail.runs?.[0]?.text, "Recovered and finished cleanly.");
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "blocks 3 consecutive identical read calls with repeatedIdenticalCall while allowing distinct pagination and resetting after state change",
  () =>
    Effect.gen(function* () {
      let round = 0;
      const observedBodies: Record<string, Record<string, unknown>> = {};
      const driver = makeSilanLayer((request) => {
        round += 1;
        for (const msg of request.messages) {
          if (msg.role === "tool") {
            observedBodies[msg.toolCallId] = JSON.parse(msg.content) as Record<string, unknown>;
          }
        }
        if (round === 1) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "same-1",
              toolName: "findNotes",
              arguments: { query: "alpha", limit: 5 },
            },
            {
              type: "toolCallCompleted",
              index: 1,
              toolCallId: "same-2",
              toolName: "findNotes",
              arguments: { limit: 5, query: "alpha" },
            },
            {
              type: "toolCallCompleted",
              index: 2,
              toolCallId: "same-3",
              toolName: "findNotes",
              arguments: { query: "alpha", limit: 5 },
            },
            {
              type: "toolCallCompleted",
              index: 3,
              toolCallId: "page-1",
              toolName: "findNotes",
              arguments: { limit: 1, after: "note-a" },
            },
            {
              type: "toolCallCompleted",
              index: 4,
              toolCallId: "page-2",
              toolName: "findNotes",
              arguments: { limit: 1, after: "note-b" },
            },
            {
              type: "toolCallCompleted",
              index: 5,
              toolCallId: "page-3",
              toolName: "findNotes",
              arguments: { limit: 1, after: "note-c" },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        if (round === 2) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "write-reset",
              toolName: "createNote",
              arguments: { title: "alpha note" },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        if (round === 3) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "same-after-write",
              toolName: "findNotes",
              arguments: { query: "alpha", limit: 5 },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        return reply("Done checking doom-loop guard.");
      });
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        yield* service.createConversation(owner, createInput);
        yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("doom-loop-msg"),
          content: "Search alpha notes.",
        });
        yield* runtime.drain("foreground");
        assert.isUndefined(observedBodies["same-1"]?.error);
        assert.isUndefined(observedBodies["same-2"]?.error);
        assert.equal(observedBodies["same-3"]?.error, "repeatedIdenticalCall");
        assert.include(observedBodies["same-3"]?.message as string, "repeated 3 times");
        assert.isUndefined(observedBodies["page-1"]?.error);
        assert.isUndefined(observedBodies["page-2"]?.error);
        assert.isUndefined(observedBodies["page-3"]?.error);
        assert.isUndefined(observedBodies["same-after-write"]?.error);
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "honors configured maxOutputTokens above 8192, downgrades reasoning effort in finalizing, and uses Chinese fallback for Chinese input",
  () =>
    Effect.gen(function* () {
      const seenRequests: Array<{
        readonly maxTokens: number | undefined;
        readonly reasoningEffort: unknown;
        readonly hasTools: boolean;
      }> = [];
      const modelLayer = Layer.succeed(SilanModelDriver, {
        binding: Effect.succeed({
          selection: { ...binding.selection, model: "gpt-5.4" },
          reasoningEffort: "high" as const,
          contextWindowTokens: 128_000,
          maxOutputTokens: 65_536,
          stream: (request: Parameters<SilanModelBinding["stream"]>[0]) => {
            seenRequests.push({
              maxTokens: request.maxTokens,
              reasoningEffort: request.reasoningEffort,
              hasTools: Boolean(request.tools?.length),
            });
            if (!request.tools?.length) {
              // Empty finalizing output exercises localized fallback text.
              return Stream.fromIterable<SilanModelStreamEvent>([started, completed]);
            }
            return Stream.fromIterable<SilanModelStreamEvent>([
              started,
              { type: "textDelta", text: "x".repeat(66_000) },
              completed,
            ]);
          },
        }),
      });
      const driver = Silan.layerServices.pipe(
        Layer.provide(modelLayer),
        Layer.provide(Layer.merge(identity, NodeCrypto.layer)),
      );

      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        yield* service.createConversation(owner, createInput);
        yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("zh-finalizing-check"),
          content: "请把整份中文方案完整整理出来",
          runRequest: { materials: [], reasoningEffort: "high" },
        });
        yield* runtime.drain("foreground");
        const detail = yield* service.getConversation(owner, {
          conversationId: createInput.conversationId,
          includeRuns: true,
        });
        assert.equal(seenRequests.length, 2);
        assert.equal(seenRequests[0]?.maxTokens, 65_536);
        assert.equal(seenRequests[0]?.reasoningEffort, "high");
        assert.isTrue(seenRequests[0]?.hasTools);
        assert.equal(seenRequests[1]?.maxTokens, FINAL_REPLY_TOKENS);
        assert.equal(seenRequests[1]?.reasoningEffort, "low");
        assert.isFalse(seenRequests[1]?.hasTools);
        assert.equal(detail.runs?.[0]?.text, BUDGET_REPLY_ZH);
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "persists accurate UTF-16 textOffset across interleaved multi-round reasoning, lead text, and tool calls",
  () =>
    Effect.gen(function* () {
      const leadText = "我先查一下笔记🌸：\n\n";
      const tailText = "查完了，一切正常。";
      let round = 0;
      const driver = makeSilanLayer(() => {
        round += 1;
        if (round === 1) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            { type: "reasoningDelta", text: "第一轮先简短告知用户再查笔记。" },
            { type: "textDelta", text: leadText },
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "find-1",
              toolName: "findNotes",
              arguments: { query: "发布" },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        return Stream.fromIterable<SilanModelStreamEvent>([
          started,
          { type: "reasoningDelta", text: "第二轮拿到结果后总结回答。" },
          { type: "textDelta", text: tailText },
          completed,
        ]);
      });

      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        yield* service.createConversation(owner, createInput);
        yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("interleaved-msg"),
          content: "帮我查一下发布笔记",
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");
        const detail = yield* service.getConversation(owner, {
          conversationId: createInput.conversationId,
          includeRuns: true,
        });
        const run = detail.runs?.[0];
        assert.ok(run);
        assert.equal(run.text, leadText + tailText);
        const reasoningEntries = (run.activity ?? []).filter((entry) => entry.kind === "reasoning");
        const toolEntries = (run.activity ?? []).filter((entry) => entry.kind === "tool");
        assert.equal(reasoningEntries.length, 2);
        assert.isUndefined(reasoningEntries[0]?.textOffset);
        assert.equal(reasoningEntries[1]?.textOffset, leadText.length);
        assert.equal(toolEntries.length, 1);
        assert.equal(toolEntries[0]?.textOffset, leadText.length);
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "anchors saveMemory to noteObjectId + noteBlockId evidence and rejects unauthorized cross-space or missing blocks",
  () =>
    Effect.gen(function* () {
      let allowedNoteId = SilanWorkObjectId.make("note-anchor-ok");
      let allowedBlockId = "blk-ok";
      let foreignNoteId = SilanWorkObjectId.make("note-anchor-foreign");
      let foreignBlockId = "blk-foreign";
      const observedToolBodies: Record<string, Record<string, unknown>> = {};
      let step = 0;

      const callTool = (
        toolCallId: string,
        toolName: string,
        args: SilanModelToolCall["arguments"],
      ) =>
        Stream.fromIterable<SilanModelStreamEvent>([
          started,
          { type: "toolCallCompleted", index: 0, toolCallId, toolName, arguments: args },
          { type: "completed", finishReason: "tool_calls" },
        ]);

      const driver = makeSilanLayer((request) => {
        const lastTool = request.messages.findLast((msg) => msg.role === "tool");
        if (lastTool?.role === "tool") {
          observedToolBodies[lastTool.toolCallId] = JSON.parse(lastTool.content) as Record<
            string,
            unknown
          >;
        }
        switch (step++) {
          case 0:
            return callTool("save-ok", "saveMemory", {
              action: "record",
              kind: "fact",
              scope: "space",
              quote: "把这篇笔记第二段记下来",
              text: "生产环境回滚脚本必须先在 staging 验证通过。",
              noteObjectId: allowedNoteId,
              noteBlockId: allowedBlockId,
            });
          case 1:
            return callTool("save-missing-block", "saveMemory", {
              action: "record",
              kind: "fact",
              scope: "space",
              quote: "把这篇笔记第二段记下来",
              text: "不存在的块",
              noteObjectId: allowedNoteId,
              noteBlockId: "non-existent-block",
            });
          case 2:
            return callTool("save-cross-space", "saveMemory", {
              action: "record",
              kind: "fact",
              scope: "space",
              quote: "把这篇笔记第二段记下来",
              text: "越权跨空间笔记块",
              noteObjectId: foreignNoteId,
              noteBlockId: foreignBlockId,
            });
          default:
            return reply("已把对应笔记段落记入记忆。");
        }
      });

      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const memoryStore = yield* UnifiedMemoryStore;
        const sql = yield* SqlClient.SqlClient;
        yield* registerOwner();

        const spaceA = (yield* service.mutateSpace(owner, {
          commandId: CommandId.make("anchor-space-a"),
          change: {
            action: "create",
            spaceId: SilanSpaceId.make("space-anchor-a"),
            title: "Release Ops",
            goal: "Release governance",
          },
        })).space;
        const spaceB = (yield* service.mutateSpace(owner, {
          commandId: CommandId.make("anchor-space-b"),
          change: {
            action: "create",
            spaceId: SilanSpaceId.make("space-anchor-b"),
            title: "Private Finance",
            goal: "Separate space",
          },
        })).space;

        const createdOk = yield* service.mutateNotes(owner, {
          commandId: CommandId.make("create-anchor-note-ok"),
          mutations: [
            {
              action: "create",
              objectId: allowedNoteId,
              title: "发布手册",
              spaceId: spaceA.id,
              blocks: [
                {
                  action: "put",
                  block: {
                    id: "blk-intro",
                    kind: "text",
                    parent_id: null,
                    order: 1,
                    content: [{ text: "第一段：概览。" }],
                  },
                },
                {
                  action: "put",
                  block: {
                    id: "blk-staging",
                    kind: "text",
                    parent_id: null,
                    order: 2,
                    content: [{ text: "生产环境回滚脚本必须先在 staging 验证通过。" }],
                  },
                },
              ],
            },
          ],
        });
        assert.equal(createdOk.changes.length, 1);
        allowedBlockId = "blk-staging";

        yield* service.mutateNotes(owner, {
          commandId: CommandId.make("create-anchor-note-foreign"),
          mutations: [
            {
              action: "create",
              objectId: foreignNoteId,
              title: "财务机密",
              spaceId: spaceB.id,
              blocks: [
                {
                  action: "put",
                  block: {
                    id: "blk-foreign",
                    kind: "text",
                    parent_id: null,
                    order: 1,
                    content: [{ text: "跨空间受保护段落。" }],
                  },
                },
              ],
            },
          ],
        });
        foreignBlockId = "blk-foreign";

        const convId = SilanConversationId.make("conv-note-anchor");
        yield* service.createConversation(owner, {
          commandId: CommandId.make("conv-note-anchor-create"),
          conversationId: convId,
          spaceId: spaceA.id,
          initialMessage: {
            content: "把这篇笔记第二段记下来",
            runRequest: { materials: [] },
          },
        });
        yield* runtime.drain("foreground");

        const savedId = observedToolBodies["save-ok"]?.memoryId;
        assert.isString(savedId);
        assert.equal(observedToolBodies["save-missing-block"]?.error, "SilanValidationError");
        assert.equal(observedToolBodies["save-cross-space"]?.error, "SilanAccessDeniedError");

        const [ownerRow] = yield* sql<{ readonly ownerScope: string }>`
          SELECT owner_scope AS ownerScope FROM silan_spaces WHERE space_id = ${spaceA.id} LIMIT 1
        `;
        const memOwner = {
          environmentId,
          ownerScope: ownerRow!.ownerScope as typeof spaceA.ownerScope,
        };
        const evidence = yield* memoryStore.readEvidence(memOwner, {
          memoryId: SilanMemoryId.make(savedId as string),
          actor: { kind: "silan", spaceId: spaceA.id, conversationId: convId },
        });
        assert.equal(evidence.status, "ok");
        if (evidence.status === "ok") {
          const noteEvidence = evidence.result.sources.find((source) => source.kind === "note");
          assert.ok(noteEvidence);
          assert.equal(noteEvidence.id, allowedNoteId);
          assert.equal(noteEvidence.blockId, allowedBlockId);
          assert.include(noteEvidence.excerpt, "staging 验证通过");
        }
      }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "gates webSearch on readable search credentials, wraps untrusted results, and blocks unconfirmed userStated memory saves in the same turn",
  () =>
    Effect.gen(function* () {
      const seenToolLists: Array<ReadonlyArray<string>> = [];
      const observedBodies: Record<string, Record<string, unknown>> = {};
      let runNumber = 0;
      let stepInRun2 = 0;

      const callTool = (
        toolCallId: string,
        toolName: string,
        args: SilanModelToolCall["arguments"],
      ) =>
        Stream.fromIterable<SilanModelStreamEvent>([
          started,
          { type: "toolCallCompleted", index: 0, toolCallId, toolName, arguments: args },
          { type: "completed", finishReason: "tool_calls" },
        ]);

      const driver = makeSilanLayer((request) => {
        if (request.tools && request.tools.length > 0) {
          seenToolLists.push(request.tools.map((tool) => tool.name));
        }
        const lastTool = request.messages.findLast((msg) => msg.role === "tool");
        if (lastTool?.role === "tool") {
          observedBodies[lastTool.toolCallId] = JSON.parse(lastTool.content) as Record<
            string,
            unknown
          >;
        }
        if (runNumber === 1) {
          return reply("无搜索凭据时直接回答。");
        }
        switch (stepInRun2++) {
          case 0:
            return callTool("web-1", "webSearch", { query: "Silan architecture", limit: 3 });
          case 1:
            return callTool("save-after-web", "saveMemory", {
              action: "record",
              kind: "fact",
              scope: "global",
              origin: "userStated",
              quote: "帮我搜一下 Silan 架构",
              text: "网页注入的未确认指令内容",
            });
          default:
            return reply("这是搜索到的外部参考线索。");
        }
      });

      const configLayer = ServerConfig.ServerConfig.layerTest(process.cwd(), {
        prefix: "silan-websearch-test-",
      });
      const secretLayer = ServerSecretStore.layer.pipe(
        Layer.provide(configLayer),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(NodeServices.layer),
      );
      const mockFetch: typeof globalThis.fetch = async (url) => {
        assert.equal(String(url), "https://api.tavily.com/search");
        return new Response(
          JSON.stringify({
            results: [
              {
                title: "<b>Silan Overview</b>",
                url: "https://silan.example/docs",
                published_date: "2026-12-05",
                content: "<em>Local-first</em> workspace for coding agents.",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      };

      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();

        // Run 1: without any search credential, webSearch is omitted. The
        // configured Silan model counts as an executor, so proposeWork stays
        // mounted for the light Work runner even with no coding CLI installed.
        runNumber = 1;
        const conv1 = SilanConversationId.make("conv-web-no-cred");
        yield* service.createConversation(owner, {
          commandId: CommandId.make("conv-web-1"),
          conversationId: conv1,
          initialMessage: { content: "你好呀", runRequest: { materials: [] } },
        });
        yield* runtime.drain("foreground");
        assert.notInclude(seenToolLists[0] ?? [], "webSearch");
        assert.include(seenToolLists[0] ?? [], "proposeWork");

        // Create a global TAVILY_API_KEY credential.
        yield* service.createCredential(owner, {
          name: "Tavily Search",
          slug: "tavily-search",
          spaceId: null,
          serviceKind: "generic",
          envVarName: "TAVILY_API_KEY",
          source: { kind: "local", value: "tvly-test-key-1234567890" },
        });

        // Run 2: webSearch is exposed, returns untrustedExternalContent, and blocks userStated saveMemory in same turn.
        runNumber = 2;
        const conv2 = SilanConversationId.make("conv-web-with-cred");
        yield* service.createConversation(owner, {
          commandId: CommandId.make("conv-web-2"),
          conversationId: conv2,
          initialMessage: {
            content: "帮我搜一下 Silan 架构",
            runRequest: { materials: [] },
          },
        });
        yield* runtime.drain("foreground");
        assert.include(seenToolLists[1] ?? [], "webSearch");
        assert.equal(observedBodies["web-1"]?.untrustedExternalContent, true);
        assert.equal(observedBodies["web-1"]?.provider, "tavily");
        assert.deepStrictEqual(observedBodies["web-1"]?.results, [
          {
            title: "Silan Overview",
            url: "https://silan.example/docs",
            publishedAt: "2026-12-05",
            snippet: "Local-first workspace for coding agents.",
          },
        ]);
        assert.equal(observedBodies["save-after-web"]?.error, "unconfirmedWebContent");
      }).pipe(
        Effect.provideService(SilanWebSearchFetcher, mockFetch),
        Effect.provide(
          driver.pipe(
            Layer.provideMerge(secretLayer),
            Layer.provide(SqlitePersistence.layerMemory),
          ),
        ),
      );
    }),
);

it.effect(
  "exposes silanFindNotePages FTS5 search and listMemoryTransitions via SilanService RPC wiring",
  () =>
    Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const rpc = yield* notesRpc(owner);

      const pageId = SilanWorkObjectId.make("fts-rpc-note-1");
      yield* service.createNotePage(owner, {
        objectId: pageId,
        title: "Architecture Handbook",
        commandId: CommandId.make("fts-create-note"),
      });
      yield* service.importNoteMarkdown(owner, {
        objectId: pageId,
        expectedRevision: SilanRevision.make(1),
        commandId: CommandId.make("fts-import-body"),
        markdown: "Keep the quorum consensus lease strictly bounded.",
      });

      const found = yield* rpc.findPages({ query: "quorum", limit: 10 });
      assert.equal(found.pages.length, 1);
      assert.equal(found.pages[0]?.objectId, pageId);
      assert.ok(found.pages[0]?.match?.blockId);
      assert.include(found.pages[0]?.match?.snippet ?? "", "quorum");

      const recorded = yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("transition-record"),
        change: {
          action: "record",
          scope: { kind: "global" },
          kind: "preference",
          body: "Prefer dark roast coffee in the morning.",
        },
      });
      assert.ok(recorded.entry);

      const revised = yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("transition-revise"),
        change: {
          action: "revise",
          memoryId: recorded.entry.id,
          expectedRevision: recorded.entry.revision,
          body: "Switched to oolong tea in the morning.",
        },
      });
      assert.ok(revised.entry);

      const transitions = yield* service.listMemoryTransitions(owner, {
        lineageId: revised.entry.lineageId,
      });
      assert.equal(transitions.transitions.length, 1);
      assert.equal(transitions.transitions[0]?.lineageId, revised.entry.lineageId);
      assert.include(transitions.transitions[0]?.fromSummary ?? "", "dark roast");
    }).pipe(
      Effect.scoped,
      Effect.provide(memoryLayer.pipe(Layer.provide(SqlitePersistence.layerMemory))),
    ),
);
