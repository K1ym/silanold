import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
  type SecretRequestAnswerInput,
} from "@t3tools/contracts";
import { SilanBotId } from "@t3tools/contracts/silan/bots";
import {
  SilanCredentialRequestId,
  type SilanAnswerCredentialRequestResult,
  type SilanCredentialError,
} from "@t3tools/contracts/silan/credentials";
import { SilanConversationId } from "@t3tools/contracts/silan/domain";
import {
  type SilanModelRequest,
  type SilanModelStreamEvent,
  type SilanModelToolCall,
  type SilanRunEvent,
  type SilanStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import { SilanWorkId } from "@t3tools/contracts/silan/work";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as SecretRequests from "../../secrets/SecretRequests.ts";
import * as SilanCredentials from "../foundation/SilanCredentials.ts";
import * as Silan from "../layer.ts";
import { SilanModelDriver, type SilanModelBinding } from "../model/SilanModelDriver.ts";
import { SilanRuntime } from "./SilanRuntime.ts";
import * as SilanService from "./SilanService.ts";

const fakeSecret = (prefix: string, body: string): string => prefix + body;

const environmentId = EnvironmentId.make("silan-cred-chat-test");
const identity = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
  getEnvironmentId: Effect.succeed(environmentId),
});
const owner: AuthenticatedSession = {
  sessionId: AuthSessionId.make("owner-cred-chat"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};
const selection = {
  instanceId: ProviderInstanceId.make("silan-cred-chat"),
  model: "test-model",
};
const started: SilanModelStreamEvent = { type: "responseStarted", model: selection.model };
const completed: SilanModelStreamEvent = { type: "completed", finishReason: "stop" };

const reply = (text: string) =>
  Stream.fromIterable<SilanModelStreamEvent>([started, { type: "textDelta", text }, completed]);

const toolReply = (
  toolName: string,
  args: SilanModelToolCall["arguments"],
  id = `${toolName}-call`,
) =>
  Stream.fromIterable<SilanModelStreamEvent>([
    started,
    { type: "toolCallCompleted", index: 0, toolCallId: id, toolName, arguments: args },
    { type: "completed", finishReason: "tool_calls" },
  ]);

function makeTestLayer(options: {
  readonly stream: SilanModelBinding["stream"];
  readonly capturedLogs?: Array<string>;
  readonly botAnswers?: Array<SecretRequestAnswerInput>;
}) {
  const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "silan-cred-chat-" });
  const secretStoreLayer = ServerSecretStore.layer.pipe(
    Layer.provide(configLayer),
    Layer.provide(NodeCrypto.layer),
  );
  const modelLayer = Layer.succeed(SilanModelDriver, {
    binding: Effect.succeed({
      selection,
      stream: options.stream,
    }),
  });
  const secretRequestsLayer = options.botAnswers
    ? Layer.mock(SecretRequests.SecretRequests)({
        answer: (input) =>
          Effect.sync(() => {
            options.botAnswers!.push({
              threadId: input.threadId,
              turnItemId: input.turnItemId,
              answer: input.answer,
            });
          }),
      })
    : Layer.empty;
  const serviceLayer = Silan.layerServices.pipe(
    Layer.provide(modelLayer),
    Layer.provide(secretRequestsLayer),
    Layer.provideMerge(secretStoreLayer),
    Layer.provide(Layer.merge(identity, NodeCrypto.layer)),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );
  const withLogs = options.capturedLogs
    ? serviceLayer.pipe(
        Layer.provideMerge(
          Logger.layer(
            [
              Logger.make((entry) => {
                options.capturedLogs!.push(
                  JSON.stringify({
                    message: entry.message,
                    cause: String(entry.cause),
                  }),
                );
              }),
            ],
            { mergeWithExisting: false },
          ),
        ),
      )
    : serviceLayer;
  return withLogs.pipe(Layer.provide(NodeServices.layer));
}

const registerOwner = Effect.fn("SilanCredentialsInChatTest.registerOwner")(function* () {
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const issuedAt = yield* DateTime.now;
  yield* sessions.create({
    ...owner,
    scopes: [...owner.scopes],
    issuedAt,
    expiresAt: DateTime.add(issuedAt, { days: 7 }),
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

const dumpAllSilanTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'silan_%'
  `;
  const chunks: Array<string> = [];
  for (const { name } of tables) {
    const rows = yield* sql`SELECT * FROM ${sql(name)}`;
    chunks.push(JSON.stringify(rows));
  }
  return chunks.join("\n");
});

const createSpaces = Effect.fn("SilanCredentialsInChatTest.createSpaces")(function* (
  service: SilanService.SilanService["Service"],
) {
  const spaceA = (yield* service.mutateSpace(owner, {
    commandId: CommandId.make("create-space-a"),
    change: {
      action: "create",
      title: "Space Alpha",
      goal: "Alpha deployments",
    },
  })).space.id;
  const spaceB = (yield* service.mutateSpace(owner, {
    commandId: CommandId.make("create-space-b"),
    change: {
      action: "create",
      title: "Space Beta",
      goal: "Beta operations",
    },
  })).space.id;
  return { spaceA, spaceB };
});

describe("Silan credentials in chat (Slice 2)", () => {
  it.effect(
    "injects reference-only catalog, supports listCredentials + requestCredential -> answerCredentialRequest(saveNew) -> auto-resume, with zero plaintext leaks",
    () => {
      const globalSecret = fakeSecret("ghp_", "GlobalSecretValue9xK2mP7qR4tV8wZ1aB3cD5eF6g");
      const spaceASecret = "cfut_AlphaSecretValue7nM4kJ9pL2wQ6rT8vX1yZ3bC5d";
      const spaceBSecret = "cfut_BetaSecretValue2qW8eR4tY6uI9oP1aS3dF5gH7j";
      const revokedSecret = fakeSecret("npm_", "RevokedSecretValue5zX9cV3bN7mK1lP4qW8eR2tY");
      const answeredSecret = "cfut_AnsweredNewSecret6uH8jK2mN4pQ9rS1tV3wX5yZ";

      const capturedLogs: Array<string> = [];
      const requests: Array<SilanModelRequest> = [];
      const observedToolResults: Array<Record<string, unknown> | undefined> = [];

      const layer = makeTestLayer({
        capturedLogs,
        stream: (request) => {
          requests.push(request);
          const step = requests.length - 1;
          const lastTool = request.messages.findLast((message) => message.role === "tool");
          observedToolResults.push(
            lastTool ? (JSON.parse(lastTool.content) as Record<string, unknown>) : undefined,
          );
          switch (step) {
            case 0:
              return toolReply("listCredentials", { scope: "eligible" }, "list-creds-1");
            case 1:
              return toolReply(
                "requestCredential",
                {
                  label: "Cloudflare Deploy Token",
                  reason: "Deploy the worker for Space Alpha",
                  serviceKind: "cloudflare",
                  suggestedName: "Cloudflare Deploy",
                  suggestedEnvVar: "CLOUDFLARE_API_TOKEN",
                  scope: "space",
                  saveMode: "vault",
                  url: "https://dash.cloudflare.com/profile/api-tokens",
                },
                "req-cred-1",
              );
            case 2:
              return reply("I have requested your Cloudflare Deploy Token to proceed.");
            case 3:
              return reply("Received your Cloudflare Deploy credential. Continuing deployment.");
            default:
              return reply("Done.");
          }
        },
      });

      return Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const { spaceA, spaceB } = yield* createSpaces(service);

        const globalCred = (yield* service.createCredential(owner, {
          name: "GitHub Global",
          slug: "github-global",
          spaceId: null,
          serviceKind: "github",
          envVarName: "GITHUB_TOKEN",
          source: { kind: "local", value: globalSecret },
        })).credential;
        const spaceACred = (yield* service.createCredential(owner, {
          name: "Cloudflare Alpha",
          slug: "cloudflare-alpha",
          spaceId: spaceA,
          serviceKind: "cloudflare",
          envVarName: "CLOUDFLARE_API_TOKEN",
          source: { kind: "local", value: spaceASecret },
        })).credential;
        const spaceBCred = (yield* service.createCredential(owner, {
          name: "Cloudflare Beta",
          slug: "cloudflare-beta",
          spaceId: spaceB,
          serviceKind: "cloudflare",
          envVarName: "CLOUDFLARE_API_TOKEN",
          source: { kind: "local", value: spaceBSecret },
        })).credential;
        const revokedCred = (yield* service.createCredential(owner, {
          name: "npm Revoked",
          slug: "npm-revoked",
          spaceId: spaceA,
          serviceKind: "npm",
          envVarName: "NPM_TOKEN",
          source: { kind: "local", value: revokedSecret },
        })).credential;
        yield* service.revokeCredential(owner, { credentialId: revokedCred.id });

        const conversationId = SilanConversationId.make("conv-cred-save-new");
        const streamEvents: Array<SilanStreamEvent> = [];
        const streamFiber = yield* service.subscribe(owner, {}).pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              streamEvents.push(event);
            }),
          ),
          Effect.forkChild,
        );

        const created = yield* service.createConversation(owner, {
          commandId: CommandId.make("create-conv-save-new"),
          conversationId,
          title: "Deploy worker",
          spaceId: spaceA,
          initialMessage: {
            content: "Please deploy our Space Alpha worker to Cloudflare.",
            runRequest: { materials: [] },
          },
        });
        const runEvents: Array<SilanRunEvent> = [];
        const runStreamFiber = yield* service.subscribeRuns(owner, { conversationId }).pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              runEvents.push(event);
            }),
          ),
          Effect.forkChild,
        );

        yield* runtime.drain("foreground");

        // 1. Model saw availableCredentials (Space A + global only) and both credential tools.
        assert.equal(requests.length, 3);
        const step0Dynamic = JSON.parse(requests[0]!.messages[1]!.content as string) as {
          availableCredentials?: ReadonlyArray<{
            credentialId: string;
            slug: string;
            scope: string;
          }>;
        };
        const visibleIds = (step0Dynamic.availableCredentials ?? []).map(
          (item) => item.credentialId,
        );
        assert.include(visibleIds, globalCred.id);
        assert.include(visibleIds, spaceACred.id);
        assert.notInclude(visibleIds, spaceBCred.id);
        assert.notInclude(visibleIds, revokedCred.id);

        const step0Tools = requests[0]!.tools?.map((tool) => tool.name) ?? [];
        assert.include(step0Tools, "listCredentials");
        assert.include(step0Tools, "requestCredential");

        // 2. listCredentials returned Space A + global metadata only.
        const listedFromTool = observedToolResults[1]?.credentials as ReadonlyArray<{
          credentialId: string;
          slug: string;
        }>;
        assert.isDefined(listedFromTool);
        const listedIds = listedFromTool.map((item) => item.credentialId);
        assert.include(listedIds, globalCred.id);
        assert.include(listedIds, spaceACred.id);
        assert.notInclude(listedIds, spaceBCred.id);
        assert.notInclude(listedIds, revokedCred.id);

        // 3. requestCredential created a pending request and emitted credentialRequestUpdated.
        assert.equal(observedToolResults[2]?.status, "pending");
        const requestId = SilanCredentialRequestId.make(String(observedToolResults[2]?.requestId));
        const pendingList = yield* service.listCredentialRequests(owner, {
          conversationId,
          status: "pending",
        });
        assert.equal(pendingList.requests.length, 1);
        assert.equal(pendingList.requests[0]?.id, requestId);
        assert.equal(pendingList.requests[0]?.spaceId, spaceA);
        assert.equal(pendingList.requests[0]?.status, "pending");

        // 4. User answers with saveNew -> stores credential, emits update, resumes waiting run.
        const answerResult: SilanAnswerCredentialRequestResult =
          yield* service.answerCredentialRequest(owner, {
            commandId: CommandId.make("answer-save-new"),
            requestId,
            reply: {
              action: "saveNew",
              secret: answeredSecret,
              name: "Cloudflare Deploy",
              slug: "cloudflare-deploy",
              scope: "space",
              saveMode: "vault",
            },
          });
        assert.equal(answerResult.outcome, "answered");
        assert.equal(answerResult.request.status, "saved");
        assert.equal(answerResult.credential?.slug, "cloudflare-deploy");
        assert.equal(answerResult.credential?.spaceId, spaceA);
        assert.isDefined(answerResult.resumedRunId);

        yield* runtime.drain("foreground");

        // 5. Resumed run delivered typed answered tool result (metadata only) and continued reply.
        assert.equal(requests.length, 4);
        const resumedTool = observedToolResults[3] as {
          status?: string;
          requestId?: string;
          credential?: { credentialId?: string; slug?: string; scope?: string };
        };
        assert.equal(resumedTool?.status, "answered");
        assert.equal(resumedTool?.requestId, requestId);
        assert.equal(resumedTool?.credential?.credentialId, answerResult.credential?.id);
        assert.equal(resumedTool?.credential?.slug, "cloudflare-deploy");
        assert.equal(resumedTool?.credential?.scope, "space");

        const detail = yield* service.getConversation(owner, {
          conversationId,
          includeRuns: true,
        });
        const finalRun = detail.runs?.find((run) => run.inputMessageId === created.message?.id);
        assert.equal(finalRun?.status, "completed");
        assert.include(
          finalRun?.text ?? "",
          "I have requested your Cloudflare Deploy Token to proceed.",
        );
        assert.include(
          finalRun?.text ?? "",
          "Received your Cloudflare Deploy credential. Continuing deployment.",
        );

        yield* Fiber.interrupt(streamFiber);
        yield* Fiber.interrupt(runStreamFiber);

        const credEvents = streamEvents.filter(
          (event) => event.type === "credentialRequestUpdated",
        );
        assert.isAtLeast(credEvents.length, 2);

        // 6. Zero-plaintext audit across SQLite, logs, events, RPC results, and model exchange.
        const dbDump = yield* dumpAllSilanTables;
        const combinedSurfaces = [
          dbDump,
          capturedLogs.join("\n"),
          JSON.stringify(streamEvents),
          JSON.stringify(runEvents),
          JSON.stringify(pendingList),
          JSON.stringify(answerResult),
          JSON.stringify(detail),
          JSON.stringify(requests),
        ].join("\n");

        for (const secret of [
          globalSecret,
          spaceASecret,
          spaceBSecret,
          revokedSecret,
          answeredSecret,
        ]) {
          assert.notInclude(combinedSurfaces, secret);
        }
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "refuses wrong-space credentials on useExisting and resumes on both decline and valid useExisting",
    () => {
      const spaceASecret = fakeSecret("ghp_", "AlphaExistingToken1qW2eR3tY4uI5oP6aS7dF8gH9j");
      const spaceBSecret = fakeSecret("ghp_", "BetaForbiddenToken9jH8gF7dS6aP5oI4uY3tR2eW1q");

      const requests: Array<SilanModelRequest> = [];
      const observedToolResults: Array<Record<string, unknown> | undefined> = [];

      const layer = makeTestLayer({
        stream: (request) => {
          requests.push(request);
          const step = requests.length - 1;
          const lastTool = request.messages.findLast((message) => message.role === "tool");
          observedToolResults.push(
            lastTool ? (JSON.parse(lastTool.content) as Record<string, unknown>) : undefined,
          );
          switch (step) {
            case 0:
              return toolReply(
                "requestCredential",
                {
                  label: "GitHub Token",
                  reason: "Clone private repo in Space Alpha",
                  serviceKind: "github",
                  scope: "space",
                },
                "req-decline",
              );
            case 1:
              return reply("Please provide a GitHub Token.");
            case 2:
              return reply("Understood, skipping the private repo step.");
            case 3:
              return toolReply(
                "requestCredential",
                {
                  label: "GitHub Token for Release",
                  reason: "Tag release in Space Alpha",
                  serviceKind: "github",
                  scope: "space",
                },
                "req-existing",
              );
            case 4:
              return reply("Please select a GitHub Token for release.");
            case 5:
              return reply("Using the selected GitHub credential to tag the release.");
            case 6:
              return toolReply(
                "requestCredential",
                {
                  label: "Unscoped Token",
                  reason: "Check global status",
                  scope: "global",
                },
                "req-unscoped",
              );
            case 7:
              return reply("Waiting for global token.");
            default:
              return reply("Done.");
          }
        },
      });

      return Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const { spaceA, spaceB } = yield* createSpaces(service);

        const spaceACred = (yield* service.createCredential(owner, {
          name: "GitHub Alpha",
          slug: "github-alpha",
          spaceId: spaceA,
          serviceKind: "github",
          source: { kind: "local", value: spaceASecret },
        })).credential;
        const spaceBCred = (yield* service.createCredential(owner, {
          name: "GitHub Beta",
          slug: "github-beta",
          spaceId: spaceB,
          serviceKind: "github",
          source: { kind: "local", value: spaceBSecret },
        })).credential;

        // Conversation 1 (Space A): refuse Space B credential, then decline -> run resumes.
        const conv1 = SilanConversationId.make("conv-cred-decline");
        yield* service.createConversation(owner, {
          commandId: CommandId.make("create-conv-decline"),
          conversationId: conv1,
          spaceId: spaceA,
          initialMessage: { content: "Clone the private repo.", runRequest: { materials: [] } },
        });
        yield* runtime.drain("foreground");
        const req1Id = SilanCredentialRequestId.make(String(observedToolResults[1]?.requestId));

        const wrongSpaceExit = yield* Effect.exit(
          service.answerCredentialRequest(owner, {
            commandId: CommandId.make("answer-wrong-space"),
            requestId: req1Id,
            reply: { action: "useExisting", credentialId: spaceBCred.id },
          }),
        );
        assert.isTrue(Exit.isFailure(wrongSpaceExit));
        const wrongSpaceError = Exit.isFailure(wrongSpaceExit)
          ? (wrongSpaceExit.cause.reasons[0] as { readonly error?: SilanCredentialError })?.error
          : undefined;
        assert.equal(wrongSpaceError?._tag, "SilanCredentialError");
        assert.equal(wrongSpaceError?.reason, "invalidScope");

        const declined = yield* service.answerCredentialRequest(owner, {
          commandId: CommandId.make("answer-decline"),
          requestId: req1Id,
          reply: { action: "decline" },
        });
        assert.equal(declined.outcome, "declined");
        assert.equal(declined.request.status, "cancelled");
        assert.isDefined(declined.resumedRunId);
        yield* runtime.drain("foreground");

        assert.equal(observedToolResults[2]?.status, "declined");
        assert.equal(observedToolResults[2]?.requestId, req1Id);

        // Conversation 2 (Space A): valid Space A credential succeeds -> run resumes.
        const conv2 = SilanConversationId.make("conv-cred-existing");
        yield* service.createConversation(owner, {
          commandId: CommandId.make("create-conv-existing"),
          conversationId: conv2,
          spaceId: spaceA,
          initialMessage: { content: "Tag the release.", runRequest: { materials: [] } },
        });
        yield* runtime.drain("foreground");
        const req2Id = SilanCredentialRequestId.make(String(observedToolResults[4]?.requestId));

        const selected = yield* service.answerCredentialRequest(owner, {
          commandId: CommandId.make("answer-use-existing"),
          requestId: req2Id,
          reply: { action: "useExisting", credentialId: spaceACred.id },
        });
        assert.equal(selected.outcome, "answered");
        assert.equal(selected.request.status, "saved");
        assert.equal(selected.credential?.id, spaceACred.id);
        assert.isDefined(selected.resumedRunId);
        yield* runtime.drain("foreground");

        const resumedExisting = observedToolResults[5] as {
          status?: string;
          credential?: { credentialId?: string };
        };
        assert.equal(resumedExisting?.status, "answered");
        assert.equal(resumedExisting?.credential?.credentialId, spaceACred.id);

        // Conversation 3 (unscoped, spaceId: null): Space A credential must be refused.
        const conv3 = SilanConversationId.make("conv-cred-unscoped");
        yield* service.createConversation(owner, {
          commandId: CommandId.make("create-conv-unscoped"),
          conversationId: conv3,
          initialMessage: { content: "Check global status.", runRequest: { materials: [] } },
        });
        yield* runtime.drain("foreground");
        const req3Id = SilanCredentialRequestId.make(String(observedToolResults[7]?.requestId));

        const unscopedWrongExit = yield* Effect.exit(
          service.answerCredentialRequest(owner, {
            commandId: CommandId.make("answer-unscoped-wrong"),
            requestId: req3Id,
            reply: { action: "useExisting", credentialId: spaceACred.id },
          }),
        );
        assert.isTrue(Exit.isFailure(unscopedWrongExit));
        const unscopedError = Exit.isFailure(unscopedWrongExit)
          ? (unscopedWrongExit.cause.reasons[0] as { readonly error?: SilanCredentialError })?.error
          : undefined;
        assert.equal(unscopedError?._tag, "SilanCredentialError");
        assert.equal(unscopedError?.reason, "invalidScope");

        const dbDump = yield* dumpAllSilanTables;
        assert.notInclude(dbDump, spaceASecret);
        assert.notInclude(dbDump, spaceBSecret);
        assert.notInclude(JSON.stringify(requests), spaceASecret);
        assert.notInclude(JSON.stringify(requests), spaceBSecret);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "produces typed expired results and resumes waiting runs on both sweep expiry and late answer",
    () => {
      const lateSecret = fakeSecret("sk-proj-", "LateExpiredSecretShouldNeverPersist1a2b3c4d5e6f");
      const capturedLogs: Array<string> = [];
      const requests: Array<SilanModelRequest> = [];
      const observedToolResults: Array<Record<string, unknown> | undefined> = [];

      const layer = makeTestLayer({
        capturedLogs,
        stream: (request) => {
          requests.push(request);
          const step = requests.length - 1;
          const lastTool = request.messages.findLast((message) => message.role === "tool");
          observedToolResults.push(
            lastTool ? (JSON.parse(lastTool.content) as Record<string, unknown>) : undefined,
          );
          switch (step) {
            case 0:
              return toolReply(
                "requestCredential",
                {
                  label: "Sweep Expiry Token",
                  reason: "Verify sweep expiry",
                  scope: "global",
                },
                "req-sweep-exp",
              );
            case 1:
              return reply("Waiting for Sweep Expiry Token.");
            case 2:
              return reply("The sweep token request expired.");
            case 3:
              return toolReply(
                "requestCredential",
                {
                  label: "Late Answer Token",
                  reason: "Verify late answer expiry",
                  scope: "global",
                },
                "req-late-exp",
              );
            case 4:
              return reply("Waiting for Late Answer Token.");
            case 5:
              return reply("The late answer token request expired.");
            default:
              return reply("Done.");
          }
        },
      });

      return Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;

        // Case A: sweep expiry via expirePendingCredentialRequests.
        const convA = SilanConversationId.make("conv-cred-expire-sweep");
        yield* service.createConversation(owner, {
          commandId: CommandId.make("create-conv-exp-a"),
          conversationId: convA,
          initialMessage: { content: "Need a token.", runRequest: { materials: [] } },
        });
        yield* runtime.drain("foreground");
        const reqAId = SilanCredentialRequestId.make(String(observedToolResults[1]?.requestId));

        yield* TestClock.adjust("25 hours");
        const swept = yield* service.expirePendingCredentialRequests(owner);
        assert.equal(swept.expired.length, 1);
        assert.equal(swept.expired[0]?.id, reqAId);
        assert.equal(swept.expired[0]?.status, "expired");
        assert.equal(swept.resumedRunIds.length, 1);

        yield* runtime.drain("foreground");
        assert.equal(observedToolResults[2]?.status, "expired");
        assert.equal(observedToolResults[2]?.requestId, reqAId);

        // Case B: late answerCredentialRequest after expiry -> typed expired, never saves plaintext.
        const convB = SilanConversationId.make("conv-cred-expire-late");
        yield* service.createConversation(owner, {
          commandId: CommandId.make("create-conv-exp-b"),
          conversationId: convB,
          initialMessage: { content: "Need another token.", runRequest: { materials: [] } },
        });
        yield* runtime.drain("foreground");
        const reqBId = SilanCredentialRequestId.make(String(observedToolResults[4]?.requestId));

        yield* TestClock.adjust("25 hours");
        const lateAnswer = yield* service.answerCredentialRequest(owner, {
          commandId: CommandId.make("answer-late-expired"),
          requestId: reqBId,
          reply: {
            action: "saveNew",
            secret: lateSecret,
            name: "Late Token",
            scope: "global",
            saveMode: "vault",
          },
        });
        assert.equal(lateAnswer.outcome, "expired");
        assert.equal(lateAnswer.request.status, "expired");
        assert.isUndefined(lateAnswer.credential);
        assert.isDefined(lateAnswer.resumedRunId);

        yield* runtime.drain("foreground");
        assert.equal(observedToolResults[5]?.status, "expired");
        assert.equal(observedToolResults[5]?.requestId, reqBId);

        const listedCreds = yield* service.listCredentials(owner, {});
        assert.equal(listedCreds.credentials.length, 0);

        const dbDump = yield* dumpAllSilanTables;
        const combined = [
          dbDump,
          capturedLogs.join("\n"),
          JSON.stringify(lateAnswer),
          JSON.stringify(requests),
        ].join("\n");
        assert.notInclude(combined, lateSecret);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "answers bridged Bot secret_request records through silan.answerCredentialRequest and unblocks the Bot",
    () => {
      const botSaveSecret = fakeSecret("ghp_", "BridgedBotSecretValue3xC5vB7nM9kL1jH2gF4dS6a");
      const botExistingSecret = fakeSecret("ghp_", "ExistingAlphaForBot8qW6eR4tY2uI1oP3aS5dF7gH");
      const foreignBetaSecret = fakeSecret("ghp_", "ForeignBetaForBot9zX7cV5bN3mK1lP2qW4eR6tY8u");
      const capturedLogs: Array<string> = [];
      const botAnswers: Array<SecretRequestAnswerInput> = [];

      const layer = makeTestLayer({
        capturedLogs,
        botAnswers,
        stream: () => reply("noop"),
      });

      return Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const creds = yield* SilanCredentials.SilanCredentials;
        const { spaceA, spaceB } = yield* createSpaces(service);

        const spaceACred = (yield* service.createCredential(owner, {
          name: "Alpha Bot GitHub",
          slug: "alpha-bot-gh",
          spaceId: spaceA,
          serviceKind: "github",
          source: { kind: "local", value: botExistingSecret },
        })).credential;
        const spaceBCred = (yield* service.createCredential(owner, {
          name: "Beta Bot GitHub",
          slug: "beta-bot-gh",
          spaceId: spaceB,
          serviceKind: "github",
          source: { kind: "local", value: foreignBetaSecret },
        })).credential;

        const silanOwner = {
          environmentId,
          ownerScope: spaceACred.ownerScope,
          principalId: spaceACred.principalId,
        };

        // 1. Bridged request answered via saveNew -> unblocks Bot + saves credential in Space A.
        const reqSaveId = SilanCredentialRequestId.make("bot_req_save");
        const thread1 = ThreadId.make("bot-thread-1");
        const item1 = TurnItemId.make("turn-item-1");
        yield* creds.upsertBridgedSecretRequest(silanOwner, {
          requestId: reqSaveId,
          conversationId: null,
          spaceId: spaceA,
          status: "pending",
          label: "Bot GitHub Token",
          reason: "Push PR branch",
          suggestedEnvVar: "GITHUB_TOKEN",
          origin: {
            kind: "botThread",
            threadId: thread1,
            turnItemId: item1,
            botId: SilanBotId.make("bot-1"),
            workId: SilanWorkId.make("a".repeat(32)),
          },
        });

        // Wrong-space existing credential must be refused and must NOT unblock the Bot.
        const wrongSpaceExit = yield* Effect.exit(
          service.answerCredentialRequest(owner, {
            commandId: CommandId.make("bot-wrong-space"),
            requestId: reqSaveId,
            reply: { action: "useExisting", credentialId: spaceBCred.id },
          }),
        );
        assert.isTrue(Exit.isFailure(wrongSpaceExit));
        assert.equal(botAnswers.length, 0);

        const savedAnswer = yield* service.answerCredentialRequest(owner, {
          commandId: CommandId.make("bot-save-new"),
          requestId: reqSaveId,
          reply: {
            action: "saveNew",
            secret: botSaveSecret,
            name: "Bot Saved GitHub",
            slug: "bot-saved-github",
            scope: "space",
            saveMode: "vault",
          },
        });
        assert.equal(savedAnswer.outcome, "answered");
        assert.equal(savedAnswer.request.status, "saved");
        assert.equal(savedAnswer.credential?.slug, "bot-saved-github");
        assert.equal(botAnswers.length, 1);
        assert.deepStrictEqual(botAnswers[0], {
          threadId: thread1,
          turnItemId: item1,
          answer: { type: "save", secret: botSaveSecret },
        });

        // 2. Bridged request answered via useExisting -> resolves Space A secret and unblocks Bot.
        const reqExistingId = SilanCredentialRequestId.make("bot_req_existing");
        const thread2 = ThreadId.make("bot-thread-2");
        const item2 = TurnItemId.make("turn-item-2");
        yield* creds.upsertBridgedSecretRequest(silanOwner, {
          requestId: reqExistingId,
          conversationId: null,
          spaceId: spaceA,
          status: "pending",
          label: "Reuse GitHub Token",
          reason: "Check PR checks",
          origin: {
            kind: "botThread",
            threadId: thread2,
            turnItemId: item2,
          },
        });

        const existingAnswer = yield* service.answerCredentialRequest(owner, {
          commandId: CommandId.make("bot-use-existing"),
          requestId: reqExistingId,
          reply: { action: "useExisting", credentialId: spaceACred.id },
        });
        assert.equal(existingAnswer.outcome, "answered");
        assert.equal(existingAnswer.credential?.id, spaceACred.id);
        assert.equal(botAnswers.length, 2);
        assert.deepStrictEqual(botAnswers[1], {
          threadId: thread2,
          turnItemId: item2,
          answer: { type: "save", secret: botExistingSecret },
        });

        // 3. Bridged request declined -> unblocks Bot with decline.
        const reqDeclineId = SilanCredentialRequestId.make("bot_req_decline");
        const thread3 = ThreadId.make("bot-thread-3");
        const item3 = TurnItemId.make("turn-item-3");
        yield* creds.upsertBridgedSecretRequest(silanOwner, {
          requestId: reqDeclineId,
          conversationId: null,
          spaceId: spaceA,
          status: "pending",
          label: "Optional Token",
          reason: "Optional upload",
          origin: {
            kind: "botThread",
            threadId: thread3,
            turnItemId: item3,
          },
        });

        const declinedAnswer = yield* service.answerCredentialRequest(owner, {
          commandId: CommandId.make("bot-decline"),
          requestId: reqDeclineId,
          reply: { action: "decline" },
        });
        assert.equal(declinedAnswer.outcome, "declined");
        assert.equal(declinedAnswer.request.status, "cancelled");
        assert.equal(botAnswers.length, 3);
        assert.deepStrictEqual(botAnswers[2], {
          threadId: thread3,
          turnItemId: item3,
          answer: { type: "decline" },
        });

        // Zero-plaintext audit (excluding botAnswers which is the SecretRequests.answer boundary).
        const dbDump = yield* dumpAllSilanTables;
        const safeSurfaces = [
          dbDump,
          capturedLogs.join("\n"),
          JSON.stringify(savedAnswer),
          JSON.stringify(existingAnswer),
          JSON.stringify(declinedAnswer),
        ].join("\n");
        for (const secret of [botSaveSecret, botExistingSecret, foreignBetaSecret]) {
          assert.notInclude(safeSurfaces, secret);
        }
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "emits typed credentialsChanged WS events on create, update, rotate, revoke, purge, and saveNew request answers, and supports reissuing declined requests with rate limiting",
    () => {
      const secretV1 = fakeSecret("ghp_", "WsPushInitialSecret11111111111111111111111");
      const secretV2 = fakeSecret("ghp_", "WsPushRotatedSecret22222222222222222222222");
      const secretChat = fakeSecret("cfut_", "WsPushChatSavedSecret33333333333333333333");
      const requests: Array<SilanModelRequest> = [];
      const observedToolResults: Array<Record<string, unknown> | undefined> = [];

      const layer = makeTestLayer({
        stream: (request) => {
          requests.push(request);
          const step = requests.length - 1;
          const lastTool = request.messages.findLast((message) => message.role === "tool");
          observedToolResults.push(
            lastTool ? (JSON.parse(lastTool.content) as Record<string, unknown>) : undefined,
          );
          if (step === 0) {
            return toolReply(
              "requestCredential",
              {
                label: "Cloudflare Push Token",
                reason: "Deploy edge worker",
                serviceKind: "cloudflare",
                scope: "global",
              },
              "req-ws-push-1",
            );
          }
          return reply("Done.");
        },
      });

      return Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const { spaceA } = yield* createSpaces(service);

        const streamReady = yield* Deferred.make<void>();
        const events = yield* Queue.unbounded<SilanStreamEvent>();
        yield* service.subscribe(owner, {}).pipe(
          Stream.runForEach((event) =>
            event.type === "snapshot"
              ? Deferred.succeed(streamReady, undefined).pipe(Effect.asVoid)
              : Queue.offer(events, event).pipe(Effect.asVoid),
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(streamReady);

        // 1. Create, update, rotate, revoke, and purge each emit credentialsChanged.
        const created = yield* service.createCredential(owner, {
          name: "WS Push Token",
          slug: "ws-push-token",
          serviceKind: "github",
          source: { kind: "local", value: secretV1 },
        });
        const evCreate = yield* Queue.take(events);
        assert.equal(evCreate.type, "credentialsChanged");
        if (evCreate.type === "credentialsChanged") {
          assert.equal(evCreate.credentialId, created.credential.id);
          assert.equal(evCreate.action, "created");
        }

        yield* service.updateCredentialScope(owner, {
          credentialId: created.credential.id,
          spaceId: spaceA,
        });
        const evUpdate = yield* Queue.take(events);
        assert.equal(evUpdate.type, "credentialsChanged");
        if (evUpdate.type === "credentialsChanged") {
          assert.equal(evUpdate.credentialId, created.credential.id);
          assert.equal(evUpdate.action, "updated");
        }

        yield* service.rotateCredential(owner, {
          credentialId: created.credential.id,
          source: { kind: "local", value: secretV2 },
        });
        const evRotate = yield* Queue.take(events);
        assert.equal(evRotate.type, "credentialsChanged");
        if (evRotate.type === "credentialsChanged") {
          assert.equal(evRotate.credentialId, created.credential.id);
          assert.equal(evRotate.action, "rotated");
        }

        yield* service.revokeCredential(owner, { credentialId: created.credential.id });
        const evRevoke = yield* Queue.take(events);
        assert.equal(evRevoke.type, "credentialsChanged");
        if (evRevoke.type === "credentialsChanged") {
          assert.equal(evRevoke.credentialId, created.credential.id);
          assert.equal(evRevoke.action, "revoked");
        }

        yield* service.revokeCredential(owner, {
          credentialId: created.credential.id,
          purge: true,
        });
        const evPurge = yield* Queue.take(events);
        assert.equal(evPurge.type, "credentialsChanged");
        if (evPurge.type === "credentialsChanged") {
          assert.equal(evPurge.credentialId, created.credential.id);
          assert.equal(evPurge.action, "purged");
        }

        // 2. Chat request -> decline -> reissueCredentialRequest -> decline -> rate-limited -> after 10m -> saveNew emits credentialsChanged.
        const convId = SilanConversationId.make("conv-cred-reissue-ws");
        yield* service.createConversation(owner, {
          commandId: CommandId.make("create-conv-reissue-ws"),
          conversationId: convId,
          initialMessage: { content: "Deploy worker", runRequest: { materials: [] } },
        });
        yield* runtime.drain("foreground");
        const req1Id = SilanCredentialRequestId.make(String(observedToolResults[1]?.requestId));

        yield* service.answerCredentialRequest(owner, {
          commandId: CommandId.make("decline-reissue-1"),
          requestId: req1Id,
          reply: { action: "decline" },
        });
        yield* runtime.drain("foreground");

        const reissued = yield* service.reissueCredentialRequest(owner, req1Id);
        assert.equal(reissued.deduplicated, false);
        assert.notEqual(reissued.request.id, req1Id);
        assert.equal(reissued.request.status, "pending");

        yield* service.answerCredentialRequest(owner, {
          commandId: CommandId.make("decline-reissue-2"),
          requestId: reissued.request.id,
          reply: { action: "decline" },
        });
        yield* runtime.drain("foreground");

        const rateLimitedErr = yield* service
          .reissueCredentialRequest(owner, reissued.request.id)
          .pipe(Effect.flip);
        assert.equal(rateLimitedErr._tag, "SilanCredentialError");
        if (rateLimitedErr._tag === "SilanCredentialError") {
          assert.equal(rateLimitedErr.reason, "requestRateLimited");
        }

        yield* TestClock.adjust("10 minutes");
        const reissuedAfterCooldown = yield* service.reissueCredentialRequest(
          owner,
          reissued.request.id,
        );
        assert.notEqual(reissuedAfterCooldown.request.id, reissued.request.id);

        const saved = yield* service.answerCredentialRequest(owner, {
          commandId: CommandId.make("answer-reissued-save"),
          requestId: reissuedAfterCooldown.request.id,
          reply: {
            action: "saveNew",
            secret: secretChat,
            name: "Cloudflare Push",
            scope: "global",
            saveMode: "vault",
          },
        });
        assert.equal(saved.outcome, "answered");
        assert.isDefined(saved.credential);

        // Wait deterministically for both credentialRequestUpdated(saved) and credentialsChanged(created).
        let sawSavedRequest = false;
        let sawCreatedCred = false;
        while (!sawSavedRequest || !sawCreatedCred) {
          const ev = yield* Queue.take(events);
          if (
            ev.type === "credentialRequestUpdated" &&
            ev.request.id === reissuedAfterCooldown.request.id &&
            ev.request.status === "saved"
          ) {
            sawSavedRequest = true;
          }
          if (
            ev.type === "credentialsChanged" &&
            ev.credentialId === saved.credential?.id &&
            ev.action === "created"
          ) {
            sawCreatedCred = true;
          }
        }
        assert.isTrue(sawSavedRequest);
        assert.isTrue(sawCreatedCred);
      }).pipe(Effect.provide(layer));
    },
  );
});

describe("Silan credentials post-send safety (Slice 4)", () => {
  it.effect("scrubs inbound ghp_ and sk-proj- secrets before storage and the model request", () => {
    const githubSecret = fakeSecret("ghp_", "InboundPasteToken7qW2eR9tY4uI6oP1aS3dF8gH5j");
    const openaiSecret = fakeSecret("sk-proj-", "InboundPasteKey3zX8cV1bN6mK4lP9qW2eR7tY5u");
    const requests: Array<SilanModelRequest> = [];
    const layer = makeTestLayer({
      stream: (request) => {
        requests.push(request);
        return reply("Noted.");
      },
    });
    return Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const conversationId = SilanConversationId.make("conv-inbound-guard");
      const created = yield* service.createConversation(owner, {
        commandId: CommandId.make("create-inbound-guard"),
        conversationId,
        initialMessage: {
          content: `Use my GitHub token ${githubSecret} to open the PR.`,
          runRequest: { materials: [] },
        },
      });
      yield* runtime.drain("foreground");
      const appended = yield* service.appendUserMessage(owner, {
        commandId: CommandId.make("append-inbound-guard"),
        conversationId,
        expectedRevision: (yield* service.getConversation(owner, { conversationId })).conversation
          .revision,
        content: `And this one: ${openaiSecret}`,
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");

      assert.include(created.message?.content ?? "", "[SCRUBBED:ghp_••••");
      assert.include(appended.message.content, "[SCRUBBED:sk-proj-••••");
      assert.equal(requests.length, 2);
      const sent = JSON.stringify(requests);
      const stored = yield* dumpAllSilanTables;
      for (const secret of [githubSecret, openaiSecret]) {
        assert.notInclude(sent, secret);
        assert.notInclude(stored, secret);
      }
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "absorbAndScrubMessage saves the pasted secret and erases every persisted copy and FTS term",
    () => {
      const secret = fakeSecret("ghp_", "PostSendScrubToken5mN8bV2cX7zL4kJ9hG3fD6sA1q");
      const layer = makeTestLayer({ stream: () => reply(`Echoing ${secret} back.`) });
      return Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const sql = yield* SqlClient.SqlClient;
        const conversationId = SilanConversationId.make("conv-post-send-scrub");
        const created = yield* service.createConversation(owner, {
          commandId: CommandId.make("create-post-send-scrub"),
          conversationId,
          allowPlaintextSecretSend: true,
          initialMessage: {
            content: `Here is the token: ${secret}`,
            runRequest: { materials: [] },
          },
        });
        yield* runtime.drain("foreground");
        const ftsBody = secret.toLowerCase();
        yield* sql`
          INSERT INTO silan_memory_entry_fts (tokens, summary_tokens, environment_id, owner_scope)
          VALUES (${`token ${ftsBody}`}, ${"github token"}, ${environmentId}, ${"local-owner"})
        `;
        const base64 = Buffer.from(secret, "utf8").toString("base64");
        yield* sql`
          INSERT INTO silan_command_receipts (
            environment_id, principal_id, target_scope, command_id, operation, payload_digest, result_json
          )
          SELECT environment_id, principal_id, target_scope, 'scrub-probe', operation, payload_digest,
            ${JSON.stringify({ encoded: base64 })}
          FROM silan_command_receipts LIMIT 1
        `;
        const before = yield* dumpAllSilanTables;
        assert.include(before, secret);
        assert.include(before, base64);

        const messageId = created.message!.id;
        const result = yield* service.absorbAndScrubMessage(owner, {
          conversationId,
          messageId,
          saveToVault: { name: "GitHub from chat" },
        });
        assert.equal(result.detectedCount, 1);
        assert.isAtLeast(result.scrubbedRowCount, 4);
        const credential = result.credential!;
        assert.equal(credential.serviceKind, "github");
        assert.equal(credential.envVarName, "GITHUB_TOKEN");

        const after = yield* dumpAllSilanTables;
        assert.notInclude(after, secret);
        assert.notInclude(after, base64);
        assert.notInclude(after, ftsBody);
        assert.include(after, `[cred:${credential.slug}]`);
        const ftsHits = yield* sql<{ readonly n: number }>`
          SELECT count(*) AS n FROM silan_memory_entry_fts WHERE silan_memory_entry_fts MATCH ${`"${ftsBody}"`}
        `;
        assert.equal(ftsHits[0]?.n, 0);

        const store = yield* ServerSecretStore.ServerSecretStore;
        const saved = yield* store.get(SilanCredentials.credentialSecretKey(credential.id));
        assert.equal(new TextDecoder().decode(Option.getOrThrow(saved)), secret);

        const again = yield* service.absorbAndScrubMessage(owner, { conversationId, messageId });
        assert.deepStrictEqual(again, { detectedCount: 0, scrubbedRowCount: 0 });
      }).pipe(Effect.provide(layer));
    },
  );
});
