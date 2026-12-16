import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  EventId,
  IsoDateTime,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  providerSupportsRuntimeCredentialsEnv,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import {
  SilanBotId,
  SilanConversationId,
  SilanPrincipalId,
  SilanRunId,
  SilanScopeId,
} from "@t3tools/contracts/silan/domain";
import { SilanCredentialRequestId } from "@t3tools/contracts/silan/credentials";
import { SilanModelError, type SilanStreamEvent } from "@t3tools/contracts/silan/protocol";
import { SilanWorkId, type SilanWork } from "@t3tools/contracts/silan/work";
import { AcpProviderCapabilitiesV2 } from "@t3tools/provider-acp/server/adapter";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type { ProviderAdapterV2 } from "@t3tools/provider-core/server/ProviderAdapter";
import { CursorProviderCapabilitiesV2 } from "@t3tools/provider-cursor/testing";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as CheckpointStore from "../../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import {
  ClaudeProviderCapabilitiesV2,
  claudeQueryEnvironment,
} from "../../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import {
  CodexAppServerClientFactory,
  CodexProviderCapabilitiesV2,
  makeCodexAdapterV2,
  makeCodexAppServerProtocolLogger,
} from "../../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as EffectOutbox from "../../orchestration-v2/EffectOutbox.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import { layerFromAdapters } from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as TurnItemPositionStore from "../../orchestration-v2/TurnItemPositionStore.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as PortScanner from "../../preview/PortScanner.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as RuntimeCredentialLease from "../../secrets/RuntimeCredentialLease.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as SilanCredentials from "../foundation/SilanCredentials.ts";
import * as SilanStore from "../foundation/SilanStore.ts";
import * as Silan from "../layer.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import * as SilanService from "../runtime/SilanService.ts";
import * as SilanBotService from "./SilanBotService.ts";
import { computeBotLaunchCredentialApprovalHash } from "./SilanDelegationScope.ts";
import * as SilanDelegationService from "./SilanDelegationService.ts";
import * as SilanWorkPolicy from "./SilanWorkPolicy.ts";

const SECRET_RAW = "ghp_SilanSlice3+Secret/Value=9876";
const SECRET_URL = encodeURIComponent(SECRET_RAW);
const SECRET_B64 = Buffer.from(SECRET_RAW, "utf8").toString("base64");
const SECRET_B64URL = SECRET_B64.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
const SECRET_VARIANTS = [SECRET_RAW, SECRET_URL, SECRET_B64, SECRET_B64URL] as const;

const testEnvironmentId = EnvironmentId.make("cred-runtime-env");

const ownerCaller: AuthenticatedSession = {
  sessionId: AuthSessionId.make("cred-owner-session"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};

const owner: SilanStore.SilanOwner = {
  environmentId: testEnvironmentId,
  ownerScope: SilanScopeId.make("personal:local-owner"),
  principalId: SilanPrincipalId.make("local-owner"),
};

const registerOwner = Effect.gen(function* () {
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const issuedAt = yield* DateTime.now;
  yield* sessions.create({
    ...ownerCaller,
    scopes: [...ownerCaller.scopes],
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

const dumpAllSqliteTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
    ORDER BY name
  `;
  const parts: Array<string> = [];
  for (const { name } of tables) {
    const rows = yield* sql.unsafe(`SELECT * FROM "${name}"`);
    parts.push(`${name}:${JSON.stringify(rows)}`);
  }
  return parts.join("\n");
});

const assertContainsNoSecretVariants = (haystack: string, label: string) => {
  for (const variant of SECRET_VARIANTS) {
    assert.isFalse(
      haystack.includes(variant),
      `Plaintext secret variant (${variant.slice(0, 12)}...) leaked into ${label}`,
    );
  }
};

const identityLayer = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
  getEnvironmentId: Effect.succeed(testEnvironmentId),
});

const unconfiguredModelLayer = Layer.succeed(SilanModelDriver, {
  binding: Effect.fail(new SilanModelError({ reason: "unconfigured" })),
});

function makeEmptyThreadProjection(input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly now: DateTime.Utc;
  readonly runs?: ReadonlyArray<OrchestrationV2Run>;
  readonly turnItems?: ReadonlyArray<OrchestrationV2TurnItem>;
}): OrchestrationV2ThreadProjection {
  return {
    thread: {
      id: input.threadId,
      projectId: input.projectId,
      title: input.title,
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: input.instanceId,
      modelSelection: { instanceId: input.instanceId, model: input.model },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: {
        rootThreadId: input.threadId,
        parentThreadId: null,
        relationshipToParent: null,
      },
      forkedFrom: null,
      createdAt: input.now,
      updatedAt: input.now,
      archivedAt: null,
      deletedAt: null,
      settledOverride: null,
      settledAt: null,
      snoozedUntil: null,
      snoozedAt: null,
      lastVisitedAt: null,
    },
    providerSessions: [],
    providerThreads: [],
    messages: [],
    runs: input.runs ?? [],
    attempts: [],
    providerTurns: [],
    nodes: [],
    turnItems: input.turnItems ?? [],
    visibleTurnItems: [],
    plans: [],
    runtimeRequests: [],
    subagents: [],
    checkpoints: [],
    checkpointScopes: [],
    contextHandoffs: [],
    contextTransfers: [],
    updatedAt: input.now,
  };
}

describe("Slice 3: Runtime credential injection, approval gate, redaction, and Bot secret_request bridge", () => {
  it("declares runtimeCredentials 'env' only on Claude and Codex and 'none' on all other adapters", () => {
    assert.strictEqual(ClaudeProviderCapabilitiesV2.runtimeCredentials, "env");
    assert.strictEqual(CodexProviderCapabilitiesV2.runtimeCredentials, "env");
    assert.isTrue(providerSupportsRuntimeCredentialsEnv(ClaudeProviderCapabilitiesV2));
    assert.isTrue(providerSupportsRuntimeCredentialsEnv(CodexProviderCapabilitiesV2));

    const unsupportedAdapters = [
      ["cursor", CursorProviderCapabilitiesV2],
      ["acp", AcpProviderCapabilitiesV2],
    ] as const;

    for (const [name, capabilities] of unsupportedAdapters) {
      assert.strictEqual(
        capabilities.runtimeCredentials,
        "none",
        `Adapter ${name} must explicitly declare runtimeCredentials: "none"`,
      );
      assert.isFalse(
        providerSupportsRuntimeCredentialsEnv(capabilities),
        `Adapter ${name} must not advertise env runtime credential support`,
      );
    }
    assert.isFalse(providerSupportsRuntimeCredentialsEnv({}));
  });

  it("injects runtimeCredentialsEnv into Claude query environment while preserving existing variables", () => {
    const env = claudeQueryEnvironment(
      { EXISTING: "keep", GITHUB_TOKEN: "stale" },
      {
        lineage: {
          rootThreadId: ThreadId.make("t-claude"),
          parentThreadId: null,
          relationshipToParent: null,
        },
      },
      undefined,
      false,
      { GITHUB_TOKEN: SECRET_RAW, MY_CUSTOM_ENV: "custom-val" },
    );
    assert.strictEqual(env.EXISTING, "keep");
    assert.strictEqual(env.GITHUB_TOKEN, SECRET_RAW);
    assert.strictEqual(env.MY_CUSTOM_ENV, "custom-val");
  });

  it.effect(
    "injects shell_environment_policy.set.<VAR> into Codex thread/start and never logs credential values in protocol logs",
    () =>
      Effect.gen(function* () {
        const requests: Array<{ readonly method: string; readonly params: unknown }> = [];
        const loggedEntries: Array<unknown> = [];
        const leases = yield* RuntimeCredentialLease.RuntimeCredentialLease;
        const workThreadId = IdAllocator.silanWorkThreadId("cred-codex-work");
        const botThreadId = ThreadId.make("silan-bot:cred-codex-bot");

        yield* leases.acquire({
          threadId: workThreadId,
          entries: [
            {
              credentialId: "cred_custom",
              credentialName: "Custom Secret",
              envVar: "MY_CUSTOM_ENV",
              value: SECRET_RAW,
            },
          ],
        });

        const protocolLogger = makeCodexAppServerProtocolLogger({
          providerSessionId: ProviderSessionId.make("ps-codex-1"),
          nativeEventLogger: {
            write: (entry: unknown) =>
              Effect.sync(() => {
                loggedEntries.push(entry);
              }),
          } as never,
          getRedactableSecrets: (threadId) =>
            threadId !== null
              ? leases.getSecretsForThreadSync(threadId)
              : leases.getAllActiveSecretsSync(),
        })!;

        const adapter = yield* makeCodexAdapterV2({
          instanceId: ProviderInstanceId.make("codex"),
          settings: {
            enabled: true,
            binaryPath: "codex",
            homePath: "",
            shadowHomePath: "",
            launchArgs: "",
            customModels: [],
          },
          environment: {},
          digest: yield* Digest.Digest,
          fileSystem: yield* FileSystem.FileSystem,
          idAllocator: yield* IdAllocator.IdAllocatorV2,
          serverConfig: yield* ServerConfig.ServerConfig,
          clientFactory: CodexAppServerClientFactory.of({
            open: () =>
              Effect.succeed({
                awaitTermination: Effect.never,
                notifications: Stream.empty,
                requests: Stream.empty,
                stderr: Stream.empty,
                request: (method: string, params: unknown) =>
                  Effect.gen(function* () {
                    requests.push({ method, params });
                    yield* protocolLogger({
                      stage: "decoded",
                      direction: "outgoing",
                      payload: { id: requests.length, method, params },
                    } as never);
                    yield* protocolLogger({
                      stage: "raw",
                      direction: "outgoing",
                      payload: JSON.stringify({ id: requests.length, method, params }),
                    } as never);
                    if (method === "initialize") {
                      return { userAgent: "codex-test" } as never;
                    }
                    if (method === "config/read") {
                      return { config: { mcp_servers: {} } } as never;
                    }
                    if (method === "thread/start") {
                      return {
                        thread: { id: `native-${requests.length}` },
                      } as never;
                    }
                    return {} as never;
                  }),
                notify: () => Effect.void,
                handleServerRequest: () => Effect.void,
                handleServerNotification: () => Effect.void,
                handleUnknownServerRequest: () => Effect.void,
                handleUnknownServerNotification: () => Effect.void,
                respond: () => Effect.void,
                respondError: () => Effect.void,
                raw: {
                  request: () => Effect.succeed({}),
                },
              } as never),
          }),
        });

        const session = yield* adapter.openSession({
          threadId: workThreadId,
          providerSessionId: ProviderSessionId.make("ps-codex-1"),
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4-mini" },
          runtimePolicy: {
            cwd: process.cwd(),
            runtimeMode: "auto-accept-edits",
            interactionMode: "default",
          },
        });

        // Work thread (isolatedWork branch): shell_environment_policy.inherit = none + injected env var.
        yield* session.ensureThread({
          threadId: workThreadId,
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4-mini" },
          runtimePolicy: {
            cwd: process.cwd(),
            runtimeMode: "auto-accept-edits",
            interactionMode: "default",
          },
          runtimeCredentialsEnv: {
            MY_CUSTOM_ENV: SECRET_RAW,
            [PortScanner.AGENT_THREAD_ENV]: "spoofed-thread-id",
          },
        });

        // Bot thread (standard branch): injected env var + preserved AGENT_THREAD_ENV.
        yield* session.ensureThread({
          threadId: botThreadId,
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4-mini" },
          runtimePolicy: {
            cwd: process.cwd(),
            runtimeMode: "full-access",
            interactionMode: "default",
          },
          runtimeCredentialsEnv: {
            MY_CUSTOM_ENV: SECRET_RAW,
            [PortScanner.AGENT_THREAD_ENV]: "spoofed-thread-id",
          },
        });

        // Also simulate nested shell_environment_policy.set and echoed command output in protocol log.
        yield* protocolLogger({
          stage: "decoded",
          direction: "incoming",
          payload: {
            method: "item/commandExecution/outputDelta",
            params: {
              config: {
                shell_environment_policy: {
                  set: {
                    MY_CUSTOM_ENV: SECRET_RAW,
                    [PortScanner.AGENT_THREAD_ENV]: botThreadId,
                  },
                },
              },
              delta: `raw=${SECRET_RAW} url=${SECRET_URL} b64=${SECRET_B64}`,
            },
          },
        } as never);

        const threadStarts = requests.filter((r) => r.method === "thread/start");
        assert.strictEqual(threadStarts.length, 2);

        const workStartConfig = (threadStarts[0]!.params as { config: Record<string, unknown> })
          .config;
        assert.strictEqual(workStartConfig["shell_environment_policy.inherit"], "none");
        assert.strictEqual(
          workStartConfig["shell_environment_policy.set.MY_CUSTOM_ENV"],
          SECRET_RAW,
        );
        assert.isUndefined(
          workStartConfig[`shell_environment_policy.set.${PortScanner.AGENT_THREAD_ENV}`],
        );

        const botStartConfig = (threadStarts[1]!.params as { config: Record<string, unknown> })
          .config;
        assert.strictEqual(
          botStartConfig["shell_environment_policy.set.MY_CUSTOM_ENV"],
          SECRET_RAW,
        );
        assert.strictEqual(
          botStartConfig[`shell_environment_policy.set.${PortScanner.AGENT_THREAD_ENV}`],
          botThreadId,
        );

        const serializedLogs = JSON.stringify(loggedEntries);
        assertContainsNoSecretVariants(serializedLogs, "Codex protocol/debug logs");
        assert.isTrue(serializedLogs.includes("[REDACTED]"));
        assert.isTrue(serializedLogs.includes(botThreadId));
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            IdAllocator.layer,
            McpProviderSessions.layer,
            RuntimeCredentialLease.layer,
            ServerConfig.layerTest(process.cwd(), { prefix: "codex-cred-test-" }).pipe(
              Layer.provide(NodeServices.layer),
            ),
          ),
        ),
      ),
  );

  it.effect(
    "EventSink redacts raw, URL-encoded, and base64 credential variants before SQLite persistence and releases lease on terminal run",
    () =>
      Effect.gen(function* () {
        const leases = yield* RuntimeCredentialLease.RuntimeCredentialLease;
        const sink = yield* EventSink.EventSinkV2;
        const threadId = ThreadId.make("thread-eventsink-redact");
        const projectId = ProjectId.make("proj-eventsink");
        const runId = RunId.make("run-eventsink-1");
        const now = yield* DateTime.now;

        yield* leases.acquire({
          threadId,
          runId,
          entries: [
            {
              credentialId: "cred_ev",
              credentialName: "GitHub Token",
              envVar: "GITHUB_TOKEN",
              value: SECRET_RAW,
            },
          ],
        });
        assert.isTrue(yield* leases.hasLease(threadId));

        const leakedText = `Leaked raw=${SECRET_RAW} url=${SECRET_URL} b64=${SECRET_B64} b64url=${SECRET_B64URL}`;
        const committed = yield* sink.write({
          events: [
            {
              id: EventId.make("ev-thread-create"),
              type: "thread.created",
              threadId,
              occurredAt: now,
              payload: {
                id: threadId,
                projectId,
                title: "Secret Bot Reply",
                createdBy: "user",
                creationSource: "web",
                providerInstanceId: ProviderInstanceId.make("claudeAgent"),
                modelSelection: {
                  instanceId: ProviderInstanceId.make("claudeAgent"),
                  model: "claude-sonnet-4-5",
                },
                runtimeMode: "full-access",
                interactionMode: "default",
                branch: null,
                worktreePath: null,
                activeProviderThreadId: null,
                lineage: {
                  rootThreadId: threadId,
                  parentThreadId: null,
                  relationshipToParent: null,
                },
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
                archivedAt: null,
                deletedAt: null,
                settledOverride: null,
                settledAt: null,
                snoozedUntil: null,
                snoozedAt: null,
                lastVisitedAt: null,
              },
            },
            {
              id: EventId.make("ev-run-create"),
              type: "run.created",
              threadId,
              runId,
              occurredAt: now,
              payload: {
                id: runId,
                threadId,
                ordinal: 1,
                modelSelection: {
                  instanceId: ProviderInstanceId.make("claudeAgent"),
                  model: "claude-sonnet-4-5",
                },
                providerInstanceId: ProviderInstanceId.make("claudeAgent"),
                providerThreadId: null,
                userMessageId: MessageId.make("msg-1"),
                rootNodeId: NodeId.make("node-1"),
                activeAttemptId: null,
                status: "running",
                requestedAt: now,
                startedAt: now,
                completedAt: null,
                checkpointId: null,
                contextHandoffId: null,
              },
            },
            {
              id: EventId.make("ev-assistant-reply"),
              type: "turn-item.updated",
              threadId,
              runId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make("item-assistant-1"),
                threadId,
                runId,
                nodeId: NodeId.make("node-1"),
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 1,
                status: "completed",
                title: null,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "assistant_message",
                messageId: MessageId.make("msg-assistant-1"),
                text: leakedText,
                streaming: false,
              },
            },
            {
              id: EventId.make("ev-run-complete"),
              type: "run.updated",
              threadId,
              runId,
              occurredAt: now,
              payload: {
                id: runId,
                threadId,
                ordinal: 1,
                modelSelection: {
                  instanceId: ProviderInstanceId.make("claudeAgent"),
                  model: "claude-sonnet-4-5",
                },
                providerInstanceId: ProviderInstanceId.make("claudeAgent"),
                providerThreadId: null,
                userMessageId: MessageId.make("msg-1"),
                rootNodeId: NodeId.make("node-1"),
                activeAttemptId: null,
                status: "completed",
                requestedAt: now,
                startedAt: now,
                completedAt: now,
                checkpointId: null,
                contextHandoffId: null,
              },
            },
          ],
        });

        const replyEvent = committed.find((s) => s.event.type === "turn-item.updated");
        assert.isDefined(replyEvent);
        if (
          replyEvent?.event.type === "turn-item.updated" &&
          replyEvent.event.payload.type === "assistant_message"
        ) {
          assert.strictEqual(
            replyEvent.event.payload.text,
            "Leaked raw=[REDACTED:GitHub Token] url=[REDACTED:GitHub Token] b64=[REDACTED:GitHub Token] b64url=[REDACTED:GitHub Token]",
          );
        }

        // Terminal run.updated released the in-memory lease automatically.
        assert.isFalse(yield* leases.hasLease(threadId));

        // Full SQLite dump contains ZERO plaintext variants.
        const dbDump = yield* dumpAllSqliteTables;
        assertContainsNoSecretVariants(dbDump, "EventSink SQLite tables");
      }).pipe(
        Effect.provide(
          EventSink.layer.pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                CommandReceiptStore.layer,
                EffectOutbox.layer,
                EventStore.layer,
                ProjectionStore.layer,
                ProjectStore.layer,
                TurnItemPositionStore.layer,
              ),
            ),
            Layer.provideMerge(RuntimeCredentialLease.layer),
            Layer.provideMerge(SqlitePersistence.layerMemory),
            Layer.provideMerge(NodeCrypto.layer),
          ),
        ),
      ),
  );

  it.effect(
    "enforces Work approval gate, approvedHash binding integrity, revoked fail-closed, adapter refusal, lease release, output/file redaction, zero SQLite/log plaintext, and Bot secret_request bridge",
    () =>
      Effect.gen(function* () {
        const capturedLogs: Array<string> = [];
        const capturedStreamEvents: Array<SilanStreamEvent> = [];
        const launches: Array<ThreadLaunchService.ThreadLaunchInput> = [];
        const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
        const workChanges = yield* Queue.unbounded<SilanWork>();
        const subscribed = yield* Deferred.make<void>();
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoBase = yield* fs.makeTempDirectoryScoped({ prefix: "silan-cred-repo-" });
        const repoDir = path.join(repoBase, "repo");
        yield* Effect.gen(function* () {
          const processRunner = yield* ProcessRunner.ProcessRunner;
          const runGit = (args: ReadonlyArray<string>) =>
            processRunner.run({
              command: "git",
              args: [
                "-C",
                repoDir,
                "-c",
                "user.name=Silan Test",
                "-c",
                "user.email=test@silan.local",
                ...args,
              ],
            });
          yield* fs.makeDirectory(repoDir, { recursive: true });
          yield* fs.writeFileString(path.join(repoDir, "README.md"), "# Cred repo\n");
          yield* runGit(["init", "-b", "main"]);
          yield* runGit(["add", "-A"]);
          yield* runGit(["commit", "-m", "initial commit"]);
        }).pipe(Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer))));
        const now = yield* DateTime.now;
        const nowIso = IsoDateTime.make(DateTime.formatIso(now));

        const projectId = ProjectId.make("silan-cred-project");
        const runId = RunId.make("work-run-1");
        const nodeId = NodeId.make("work-node-1");
        const messageId = MessageId.make("work-msg-1");
        let currentTurnItems: Array<OrchestrationV2TurnItem> = [];
        let currentProjection: OrchestrationV2ThreadProjection | undefined;

        const makeAdapter = (
          driver: string,
          capabilities: OrchestrationV2ProviderCapabilities,
        ): ProviderAdapterV2["Service"] => ({
          instanceId: ProviderInstanceId.make(driver),
          driver: ProviderDriverKind.make(driver),
          getCapabilities: () => Effect.succeed(capabilities),
          planSelectionTransition: () => Effect.die("unused"),
          openSession: () => Effect.die("unused"),
        });

        const leasesLayer = RuntimeCredentialLease.layer;
        const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "silan-cred-rt-" });
        const secretStoreLayer = ServerSecretStore.layer.pipe(
          Layer.provide(configLayer),
          Layer.provide(NodeCrypto.layer),
        );

        const adaptersLayer = layerFromAdapters([
          makeAdapter("codex", CodexProviderCapabilitiesV2),
          makeAdapter("claudeAgent", ClaudeProviderCapabilitiesV2),
          makeAdapter("cursor", CursorProviderCapabilitiesV2),
        ]);

        const mockExecutionDeps = Layer.mergeAll(
          adaptersLayer,
          GitVcsDriver.layer.pipe(
            Layer.provide(VcsProcess.layer),
            Layer.provide(NodeServices.layer),
            Layer.provide(NodeCrypto.layer),
            Layer.provide(configLayer),
          ),
          Layer.mock(CheckpointStore.CheckpointStore)({
            hasCheckpointRef: () => Effect.succeed(true),
          }),
          Layer.mock(ProjectService.ProjectService)({
            snapshot: Effect.succeed({
              projects: [
                {
                  id: projectId,
                  title: "Silan Cred Project",
                  workspaceRoot: repoDir,
                  defaultModelSelection: null,
                  scripts: [],
                  createdAt: nowIso,
                  updatedAt: nowIso,
                  deletedAt: null,
                },
              ],
              updatedAt: nowIso,
            }),
            getById: (id) =>
              Effect.succeed(
                id === projectId
                  ? Option.some({
                      id: projectId,
                      title: "Silan Cred Project",
                      workspaceRoot: repoDir,
                      defaultModelSelection: null,
                      scripts: [],
                      createdAt: nowIso,
                      updatedAt: nowIso,
                      deletedAt: null,
                    })
                  : Option.none(),
              ),
            bootstrap: (input) =>
              Effect.succeed({
                project: {
                  id: projectId,
                  title: input.title,
                  workspaceRoot: input.workspaceRoot,
                  defaultModelSelection: null,
                  scripts: [],
                  createdAt: nowIso,
                  updatedAt: nowIso,
                  deletedAt: null,
                },
                created: true,
              }),
            update: (input) =>
              Effect.succeed({
                id: input.projectId,
                title: input.title ?? "Silan Cred Project",
                workspaceRoot: repoDir,
                defaultModelSelection: null,
                scripts: [],
                createdAt: nowIso,
                updatedAt: nowIso,
                deletedAt: null,
              }),
          }),
          Layer.effect(
            ThreadLaunchService.ThreadLaunchService,
            Effect.gen(function* () {
              const leases = yield* RuntimeCredentialLease.RuntimeCredentialLease;
              return ThreadLaunchService.ThreadLaunchService.of({
                launch: Effect.fn("Test.launch")(function* (input) {
                  launches.push(input);
                  const threadId = input.threadId!;
                  if (input.runtimeCredentials && input.runtimeCredentials.length > 0) {
                    yield* leases
                      .acquire({ threadId, runId, entries: input.runtimeCredentials })
                      .pipe(Effect.orDie);
                  }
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
                    status: "running",
                    requestedAt: now,
                    startedAt: now,
                    completedAt: null,
                    checkpointId: null,
                    contextHandoffId: null,
                  };
                  currentProjection = makeEmptyThreadProjection({
                    threadId,
                    projectId: input.projectId,
                    title: input.title,
                    instanceId: input.modelSelection.instanceId,
                    model: input.modelSelection.model,
                    now,
                    runs: [run],
                    turnItems: currentTurnItems,
                  });
                  return { threadId, projection: currentProjection, resumed: false, sequence: 1 };
                }),
                checkWorktreeBase: () => Effect.void,
                isNonGitProject: () => Effect.succeed(false),
                retryPreparation: () => Effect.die("unused"),
                prepareRun: () => Effect.void,
              });
            }),
          ),
          Layer.mock(Orchestrator.OrchestratorV2)({
            dispatch: () => Effect.succeed({ sequence: 2, storedEvents: [] }),
            getThreadRecords: (_threadId, _fields) =>
              Effect.sync(() => ({
                ...currentProjection!,
                turnItems: currentTurnItems,
              })),
            streamStoredEventsFrom: () =>
              Stream.unwrap(
                Deferred.succeed(subscribed, undefined).pipe(Effect.as(Stream.fromQueue(events))),
              ),
          }),
        );

        const fullLayer = Silan.layerServicesWithDelegation.pipe(
          Layer.provideMerge(unconfiguredModelLayer),
          Layer.provideMerge(mockExecutionDeps),
          Layer.provideMerge(secretStoreLayer),
          Layer.provideMerge(leasesLayer),
          Layer.provideMerge(identityLayer),
          Layer.provideMerge(configLayer),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provideMerge(NodeServices.layer),
          Layer.provideMerge(NodeCrypto.layer),
          Layer.provideMerge(
            Logger.layer([
              Logger.make((entry) => {
                capturedLogs.push(
                  JSON.stringify({ message: entry.message, cause: String(entry.cause) }),
                );
              }),
            ]),
          ),
        );

        yield* Effect.gen(function* () {
          const creds = yield* SilanCredentials.SilanCredentials;
          const silanService = yield* SilanService.SilanService;
          const workPolicy = yield* SilanWorkPolicy.SilanWorkPolicy;
          const delegation = yield* SilanDelegationService.SilanDelegationService;
          const leases = yield* RuntimeCredentialLease.RuntimeCredentialLease;
          const sql = yield* SqlClient.SqlClient;
          yield* registerOwner;

          const createdCred = yield* creds.create(owner, {
            name: "GitHub Deploy Token",
            serviceKind: "github",
            envVarName: "GITHUB_TOKEN",
            source: { kind: "local", value: SECRET_RAW },
            usagePolicy: "autoInScope",
          });
          const credId = createdCred.credential.id;

          const createdCred2 = yield* creds.create(owner, {
            name: "Secondary Token",
            serviceKind: "cloudflare",
            envVarName: "CF_TOKEN",
            source: { kind: "local", value: "cf_other_secret_12345678" },
          });

          const { conversation } = yield* silanService.createConversation(ownerCaller, {
            commandId: CommandId.make("cmd-conv-1"),
            title: "Credential Runtime Test",
          });
          const convId = conversation.id;
          const generated = yield* silanService.appendUserMessage(ownerCaller, {
            commandId: CommandId.make("cmd-msg-1"),
            conversationId: convId,
            expectedRevision: conversation.revision,
            content: "Deploy with GitHub token",
            runRequest: { materials: [] },
          });
          assert.isDefined(generated.runId);
          const runIdSilan = generated.runId!;

          const authorize = Effect.succeed(owner);
          const notify = (work: SilanWork) => Queue.offer(workChanges, work).pipe(Effect.asVoid);
          const notifyBot = (event: SilanStreamEvent) =>
            Effect.sync(() => {
              capturedStreamEvents.push(event);
            });

          // 1. Proposing Work with credentialBindings + askUser=false NEVER self-approves.
          const proposed = yield* workPolicy.propose(
            authorize,
            { id: runIdSilan, conversationId: convId },
            CommandId.make("cmd-prop-1"),
            {
              title: "Deploy release",
              goal: "Run deploy script using GITHUB_TOKEN",
              target: "mountedRepo",
              projectId,
              categories: ["read", "write"],
              budget: 2,
              expiresInMinutes: 30,
              askUser: false,
              approvalReason: "Needs GitHub token",
              acceptance: [
                {
                  description: "Output report exists",
                  check: { kind: "textContains", path: "report.txt", text: "status:" },
                },
              ],
              credentialBindings: [{ credentialId: credId, envVar: "GITHUB_TOKEN" }],
            },
          );
          assert.strictEqual(proposed.result.work.status, "proposed");
          assert.include(proposed.result.work.approval?.pendingReasons ?? [], "credentialUse");
          assert.deepStrictEqual(proposed.result.work.approval?.credentialDisclosures, [
            {
              credentialId: credId,
              credentialName: "GitHub Deploy Token",
              envVar: "GITHUB_TOKEN",
              targetKind: "work",
              targetId: proposed.result.work.id,
              targetLabel: "Deploy release",
            },
          ]);

          // 2. Unapproved Work cannot start.
          const unapprovedStart = yield* delegation
            .start(
              authorize,
              {
                commandId: CommandId.make("cmd-start-unapproved"),
                conversationId: convId,
                workId: proposed.result.work.id,
                expectedRevision: proposed.result.work.revision,
                instanceId: ProviderInstanceId.make("codex"),
                model: "gpt-5.4-mini",
              },
              notify,
              runIdSilan,
              notifyBot,
            )
            .pipe(Effect.flip);
          assert.strictEqual(unapprovedStart._tag, "SilanWorkError");
          if (unapprovedStart._tag === "SilanWorkError") {
            assert.strictEqual(unapprovedStart.reason, "notApproved");
          }

          // 3. Approve Work, verify approvedHash invalidates when bindings change.
          const approved = yield* workPolicy.decide(
            authorize,
            {
              commandId: CommandId.make("cmd-approve-1"),
              conversationId: convId,
              workId: proposed.result.work.id,
              expectedRevision: proposed.result.work.revision,
            },
            true,
          );
          assert.strictEqual(approved.result.work.status, "approved");
          assert.strictEqual(approved.result.work.approval?.by, "user");
          const approvedWork = approved.result.work;

          const grant = yield* workPolicy.grant(authorize, approvedWork.id, "write");
          const tamperedCheck = yield* workPolicy
            .check(authorize, grant, {
              workId: approvedWork.id,
              category: "write",
              directory: approvedWork.resource.directory,
              budget: 1,
              parameters: {
                ...SilanWorkPolicy.workParameters(approvedWork),
                credentialBindings: [
                  { credentialId: createdCred2.credential.id, envVar: "GITHUB_TOKEN" },
                ],
              },
            })
            .pipe(Effect.flip);
          assert.strictEqual(tamperedCheck._tag, "SilanWorkError");
          if (tamperedCheck._tag === "SilanWorkError") {
            assert.strictEqual(tamperedCheck.reason, "parametersChanged");
          }

          // 4. Unsupported adapter (cursor) refuses launch with typed credentialUnsupported.
          const unsupportedStart = yield* delegation
            .start(
              authorize,
              {
                commandId: CommandId.make("cmd-start-cursor"),
                conversationId: convId,
                workId: approvedWork.id,
                expectedRevision: approvedWork.revision,
                instanceId: ProviderInstanceId.make("cursor"),
                model: "cursor-small",
              },
              notify,
              runIdSilan,
              notifyBot,
            )
            .pipe(Effect.flip);
          assert.strictEqual(unsupportedStart._tag, "SilanWorkError");
          if (unsupportedStart._tag === "SilanWorkError") {
            assert.strictEqual(unsupportedStart.reason, "credentialUnsupported");
          }
          assert.strictEqual(launches.length, 0);

          // 5. Start on supported adapter (codex): resolves credential & acquires lease.
          const started = yield* delegation.start(
            authorize,
            {
              commandId: CommandId.make("cmd-start-codex"),
              conversationId: convId,
              workId: approvedWork.id,
              expectedRevision: approvedWork.revision,
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5.4-mini",
            },
            notify,
            runIdSilan,
            notifyBot,
          );
          assert.strictEqual(launches.length, 1);
          assert.deepStrictEqual(launches[0]!.runtimeCredentials, [
            {
              credentialId: credId,
              credentialName: "GitHub Deploy Token",
              envVar: "GITHUB_TOKEN",
              value: SECRET_RAW,
            },
          ]);
          const workThreadId = started.result.work.delegation!.threadId;
          assert.isTrue(yield* leases.hasLease(workThreadId));

          yield* Deferred.await(subscribed);

          // 6. Bridge Bot secret_request turn item -> silan_credential_requests + credentialRequestUpdated event.
          const secretItemId = TurnItemId.make("turn-item-secret-1");
          yield* Queue.offer(events, {
            sequence: 10,
            commandId: null,
            event: {
              id: EventId.make("ev-secret-req-pending"),
              type: "turn-item.updated",
              threadId: workThreadId,
              runId,
              occurredAt: now,
              payload: {
                id: secretItemId,
                threadId: workThreadId,
                runId,
                nodeId,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 1,
                status: "waiting",
                title: null,
                startedAt: now,
                completedAt: null,
                updatedAt: now,
                type: "secret_request",
                label: "NPM Publish Token",
                reason: "Needed to publish package",
                url: "https://www.npmjs.com/settings/tokens",
                secretStatus: "pending",
              },
            },
          });
          // Wait for clarification transition from secret_request.
          let change = yield* Queue.take(workChanges);
          while (change.delegation?.status !== "clarification") {
            change = yield* Queue.take(workChanges);
          }

          const pendingRequests = yield* creds.listCredentialRequests(owner, {
            conversationId: convId,
            status: "pending",
          });
          assert.strictEqual(pendingRequests.length, 1);
          assert.strictEqual(pendingRequests[0]!.label, "NPM Publish Token");
          assert.strictEqual(
            capturedStreamEvents.filter((e) => e.type === "credentialRequestUpdated").length,
            1,
          );

          // Resolve secret_request -> saved.
          yield* Queue.offer(events, {
            sequence: 11,
            commandId: null,
            event: {
              id: EventId.make("ev-secret-req-saved"),
              type: "turn-item.updated",
              threadId: workThreadId,
              runId,
              occurredAt: now,
              payload: {
                id: secretItemId,
                threadId: workThreadId,
                runId,
                nodeId,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 1,
                status: "completed",
                title: null,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "secret_request",
                label: "NPM Publish Token",
                reason: "Needed to publish package",
                url: "https://www.npmjs.com/settings/tokens",
                secretStatus: "saved",
              },
            },
          });
          while (change.delegation?.status !== "running") {
            change = yield* Queue.take(workChanges);
          }
          const savedRequests = yield* creds.listCredentialRequests(owner, {
            conversationId: convId,
            status: "saved",
          });
          assert.strictEqual(savedRequests.length, 1);

          // 7. Write an output file containing raw, URL-encoded, and base64 secrets, and finish the run with leaked finalMessage.
          const [attemptRow] = yield* sql<{ readonly directory: string }>`
            SELECT directory FROM silan_work_delegations WHERE work_id = ${approvedWork.id} ORDER BY attempt DESC LIMIT 1
          `;
          yield* fs.writeFileString(
            path.join(attemptRow!.directory, "report.txt"),
            `status: ok raw=${SECRET_RAW} url=${SECRET_URL} b64=${SECRET_B64} b64url=${SECRET_B64URL}`,
          );
          currentTurnItems = [
            {
              id: TurnItemId.make("item-final-1"),
              threadId: workThreadId,
              runId,
              nodeId,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 2,
              status: "completed",
              title: null,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "assistant_message",
              messageId: MessageId.make("work-assistant-msg-1"),
              text: `Done! raw=${SECRET_RAW} url=${SECRET_URL} b64=${SECRET_B64} b64url=${SECRET_B64URL}`,
              streaming: false,
            },
          ];
          yield* Queue.offer(events, {
            sequence: 12,
            commandId: null,
            event: {
              id: EventId.make("ev-run-completed"),
              type: "run.updated",
              threadId: workThreadId,
              runId,
              occurredAt: now,
              payload: {
                id: runId,
                threadId: workThreadId,
                ordinal: 1,
                modelSelection: {
                  instanceId: ProviderInstanceId.make("codex"),
                  model: "gpt-5.4-mini",
                },
                providerInstanceId: ProviderInstanceId.make("codex"),
                providerThreadId: null,
                userMessageId: messageId,
                rootNodeId: nodeId,
                activeAttemptId: null,
                status: "completed",
                requestedAt: now,
                startedAt: now,
                completedAt: now,
                checkpointId: null,
                contextHandoffId: null,
              },
            },
          });

          while (change.delegation?.status !== "executed") {
            change = yield* Queue.take(workChanges);
          }

          // Lease must be released on completion!
          assert.isFalse(yield* leases.hasLease(workThreadId));

          // Final message is redacted across all forms.
          const finalMsg = change.delegation!.result!.finalMessage;
          assert.strictEqual(
            finalMsg,
            "Done! raw=[REDACTED:GitHub Deploy Token] url=[REDACTED:GitHub Deploy Token] b64=[REDACTED:GitHub Deploy Token] b64url=[REDACTED:GitHub Deploy Token]",
          );

          // readWorkFile redacts all forms EVEN AFTER the lease has been released!
          const readBack = yield* delegation.readFile(authorize, {
            conversationId: convId,
            workId: approvedWork.id,
            expectedRevision: change.revision,
            attempt: change.delegation!.attempt,
            path: "report.txt",
          });
          assertContainsNoSecretVariants(readBack.text, "readWorkFile output");
          assert.include(readBack.text, "[REDACTED:GitHub Deploy Token]");

          // verifyWork redacts evidence quotes before persisting verification / experiences.
          const verified = yield* delegation.verify(authorize, {
            commandId: CommandId.make("cmd-verify-1"),
            conversationId: convId,
            workId: approvedWork.id,
            expectedRevision: change.revision,
            attempt: change.delegation!.attempt,
          });
          assertContainsNoSecretVariants(
            JSON.stringify(verified.result.work),
            "verified Work record",
          );

          // 8. Cancel test: start a second Work, verify lease is active, then cancel -> lease released!
          const prop2 = yield* workPolicy.propose(
            authorize,
            { id: runIdSilan, conversationId: convId },
            CommandId.make("cmd-prop-cancel"),
            {
              title: "Cancelable deploy",
              goal: "Run deploy",
              target: "mountedRepo",
              projectId,
              categories: ["read", "write"],
              budget: 1,
              expiresInMinutes: 30,
              askUser: false,
              approvalReason: "Needs token",
              acceptance: [{ description: "Done", check: { kind: "fileExists", path: "out.txt" } }],
              credentialBindings: [{ credentialId: credId, envVar: "GITHUB_TOKEN" }],
            },
          );
          const app2 = yield* workPolicy.decide(
            authorize,
            {
              commandId: CommandId.make("cmd-approve-cancel"),
              conversationId: convId,
              workId: prop2.result.work.id,
              expectedRevision: prop2.result.work.revision,
            },
            true,
          );
          const started2 = yield* delegation.start(
            authorize,
            {
              commandId: CommandId.make("cmd-start-cancel"),
              conversationId: convId,
              workId: app2.result.work.id,
              expectedRevision: app2.result.work.revision,
              instanceId: ProviderInstanceId.make("claudeAgent"),
              model: "claude-sonnet-4-5",
            },
            notify,
            runIdSilan,
            notifyBot,
          );
          const cancelThreadId = started2.result.work.delegation!.threadId;
          assert.isTrue(yield* leases.hasLease(cancelThreadId));

          yield* delegation.cancel(authorize, {
            commandId: CommandId.make("cmd-cancel-work"),
            conversationId: convId,
            workId: started2.result.work.id,
            expectedRevision: started2.result.work.revision,
            attempt: started2.result.work.delegation!.attempt,
          });
          assert.isFalse(yield* leases.hasLease(cancelThreadId));

          // 9. Revoked credential: approve a 3rd Work, then revoke credential BEFORE start -> fails closed!
          const prop3 = yield* workPolicy.propose(
            authorize,
            { id: runIdSilan, conversationId: convId },
            CommandId.make("cmd-prop-revoked"),
            {
              title: "Revoked cred work",
              goal: "Should fail closed",
              target: "mountedRepo",
              projectId,
              categories: ["read", "write"],
              budget: 1,
              expiresInMinutes: 30,
              askUser: false,
              approvalReason: "Needs token",
              acceptance: [{ description: "Done", check: { kind: "fileExists", path: "out.txt" } }],
              credentialBindings: [{ credentialId: credId, envVar: "GITHUB_TOKEN" }],
            },
          );
          const app3 = yield* workPolicy.decide(
            authorize,
            {
              commandId: CommandId.make("cmd-approve-revoked"),
              conversationId: convId,
              workId: prop3.result.work.id,
              expectedRevision: prop3.result.work.revision,
            },
            true,
          );
          yield* creds.revoke(owner, { credentialId: credId });

          const launchesBeforeRevoked = launches.length;
          const revokedStart = yield* delegation
            .start(
              authorize,
              {
                commandId: CommandId.make("cmd-start-revoked"),
                conversationId: convId,
                workId: app3.result.work.id,
                expectedRevision: app3.result.work.revision,
                instanceId: ProviderInstanceId.make("codex"),
                model: "gpt-5.4-mini",
              },
              notify,
              runIdSilan,
              notifyBot,
            )
            .pipe(Effect.flip);
          assert.strictEqual(revokedStart._tag, "SilanWorkError");
          if (revokedStart._tag === "SilanWorkError") {
            assert.strictEqual(revokedStart.reason, "credentialRevoked");
          }
          assert.strictEqual(launches.length, launchesBeforeRevoked);

          // 10. Dump and grep ALL SQLite tables, captured logs, and stream events -> ZERO plaintext!
          const dbDump = yield* dumpAllSqliteTables;
          assertContainsNoSecretVariants(dbDump, "SQLite database");
          assertContainsNoSecretVariants(capturedLogs.join("\n"), "server logs");
          assertContainsNoSecretVariants(
            JSON.stringify(capturedStreamEvents),
            "Silan stream events",
          );
        }).pipe(Effect.provide(fullLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "gates launchBotThread on explicit approval hash, refuses unsupported adapters and revoked credentials, releases lease on stopBot, and bridges Path B secret_request",
    () =>
      Effect.gen(function* () {
        const launches: Array<ThreadLaunchService.ThreadLaunchInput> = [];
        const streamEvents: Array<SilanStreamEvent> = [];
        const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
        const subscribed = yield* Deferred.make<void>();
        const now = yield* DateTime.now;
        const nowIso = IsoDateTime.make(DateTime.formatIso(now));
        const projectId = ProjectId.make("bot-cred-proj");
        const runId = RunId.make("bot-run-1");
        const nodeId = NodeId.make("bot-node-1");

        const makeAdapter = (
          driver: string,
          capabilities: OrchestrationV2ProviderCapabilities,
        ): ProviderAdapterV2["Service"] => ({
          instanceId: ProviderInstanceId.make(driver),
          driver: ProviderDriverKind.make(driver),
          getCapabilities: () => Effect.succeed(capabilities),
          planSelectionTransition: () => Effect.die("unused"),
          openSession: () => Effect.die("unused"),
        });

        const leasesLayer = RuntimeCredentialLease.layer;
        const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "silan-bot-cred-" });
        const secretStoreLayer = ServerSecretStore.layer.pipe(
          Layer.provide(configLayer),
          Layer.provide(NodeCrypto.layer),
        );

        const depsLayer = Layer.mergeAll(
          layerFromAdapters([
            makeAdapter("claudeAgent", ClaudeProviderCapabilitiesV2),
            makeAdapter("cursor", CursorProviderCapabilitiesV2),
          ]),
          Layer.mock(ProjectService.ProjectService)({
            snapshot: Effect.succeed({
              projects: [
                {
                  id: projectId,
                  title: "Bot Cred Repo",
                  workspaceRoot: process.cwd(),
                  defaultModelSelection: null,
                  scripts: [],
                  createdAt: nowIso,
                  updatedAt: nowIso,
                  deletedAt: null,
                },
              ],
              updatedAt: nowIso,
            }),
            getById: () =>
              Effect.succeedSome({
                id: projectId,
                title: "Bot Cred Repo",
                workspaceRoot: process.cwd(),
                defaultModelSelection: null,
                scripts: [],
                createdAt: nowIso,
                updatedAt: nowIso,
                deletedAt: null,
              }),
          }),
          Layer.effect(
            ThreadLaunchService.ThreadLaunchService,
            Effect.gen(function* () {
              const leases = yield* RuntimeCredentialLease.RuntimeCredentialLease;
              return ThreadLaunchService.ThreadLaunchService.of({
                launch: Effect.fn("BotTest.launch")(function* (input) {
                  launches.push(input);
                  const threadId = input.threadId!;
                  if (input.runtimeCredentials && input.runtimeCredentials.length > 0) {
                    yield* leases
                      .acquire({ threadId, runId, entries: input.runtimeCredentials })
                      .pipe(Effect.orDie);
                  }
                  const projection = makeEmptyThreadProjection({
                    threadId,
                    projectId: input.projectId,
                    title: input.title,
                    instanceId: input.modelSelection.instanceId,
                    model: input.modelSelection.model,
                    now,
                    runs: [
                      {
                        id: runId,
                        threadId,
                        ordinal: 1,
                        modelSelection: input.modelSelection,
                        providerInstanceId: input.modelSelection.instanceId,
                        providerThreadId: null,
                        userMessageId: MessageId.make("m1"),
                        rootNodeId: nodeId,
                        activeAttemptId: null,
                        status: "running",
                        requestedAt: now,
                        startedAt: now,
                        completedAt: null,
                        checkpointId: null,
                        contextHandoffId: null,
                      },
                    ],
                  });
                  return { threadId, projection, resumed: false, sequence: 1 };
                }),
                checkWorktreeBase: () => Effect.void,
                isNonGitProject: () => Effect.succeed(false),
                retryPreparation: () => Effect.die("unused"),
                prepareRun: () => Effect.void,
              });
            }),
          ),
          Layer.mock(Orchestrator.OrchestratorV2)({
            dispatch: () => Effect.succeed({ sequence: 2, storedEvents: [] }),
            getThreadRecords: (threadId) =>
              Effect.succeed(
                makeEmptyThreadProjection({
                  threadId,
                  projectId,
                  title: "Bot Thread",
                  instanceId: ProviderInstanceId.make("claudeAgent"),
                  model: "claude-sonnet-4-5",
                  now,
                }),
              ),
            streamStoredEventsFrom: () =>
              Stream.unwrap(
                Deferred.succeed(subscribed, undefined).pipe(Effect.as(Stream.fromQueue(events))),
              ),
          }),
        );

        const fullLayer = Silan.layerServices.pipe(
          Layer.provideMerge(unconfiguredModelLayer),
          Layer.provideMerge(depsLayer),
          Layer.provideMerge(secretStoreLayer),
          Layer.provideMerge(leasesLayer),
          Layer.provideMerge(identityLayer),
          Layer.provideMerge(configLayer),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provideMerge(NodeServices.layer),
          Layer.provideMerge(NodeCrypto.layer),
        );

        yield* Effect.gen(function* () {
          const creds = yield* SilanCredentials.SilanCredentials;
          const bots = yield* SilanBotService.SilanBotService;
          const leases = yield* RuntimeCredentialLease.RuntimeCredentialLease;
          const digest = yield* Digest.Digest;
          const authorize = Effect.succeed(owner);
          const bridgedSecretSeen = yield* Deferred.make<void>();
          const completedBotActivitySeen = yield* Deferred.make<void>();
          let awaitingBotComplete = false;
          const notify = (event: SilanStreamEvent) =>
            Effect.gen(function* () {
              streamEvents.push(event);
              if (event.type === "credentialRequestUpdated") {
                yield* Deferred.succeed(bridgedSecretSeen, undefined);
              }
              if (
                awaitingBotComplete &&
                event.type === "botActivityChanged" &&
                event.activity.state === "idle"
              ) {
                yield* Deferred.succeed(completedBotActivitySeen, undefined);
              }
            });

          const createdCred = yield* creds.create(owner, {
            name: "Bot Deploy Key",
            serviceKind: "github",
            envVarName: "GITHUB_TOKEN",
            source: { kind: "local", value: SECRET_RAW },
          });
          const credId = createdCred.credential.id;

          const createdBot = yield* bots.mutateBot(
            authorize,
            {
              commandId: CommandId.make("cmd-create-bot"),
              change: {
                action: "create",
                name: "Deploy Bot",
                summary: "Handles releases",
                instructions: "Deploy safely",
                defaultRunner: {
                  kind: "codingCli",
                  instanceId: ProviderInstanceId.make("claudeAgent"),
                  model: "claude-sonnet-4-5",
                },
              },
            },
            notify,
          );
          const botId = createdBot.bot.id;

          yield* bots.setProjectGovernance(
            authorize,
            {
              commandId: CommandId.make("cmd-gov"),
              projectId,
              memberships: [{ operation: "upsert", botId, role: "lead", access: "workspaceWrite" }],
            },
            notify,
          );

          const bindings = [{ credentialId: credId, envVar: "GITHUB_TOKEN" }] as const;
          const validHash = yield* computeBotLaunchCredentialApprovalHash(digest, {
            botId,
            spaceId: null,
            projectId,
            credentialBindings: bindings,
          });

          // 1. Unapproved binding -> denied.
          const unapproved = yield* bots
            .launchBotThread(
              authorize,
              {
                commandId: CommandId.make("cmd-bot-launch-unapproved"),
                botId,
                projectId,
                initialMessage: "Deploy now",
                credentialBindings: [...bindings],
              },
              notify,
            )
            .pipe(Effect.flip);
          assert.strictEqual(unapproved._tag, "SilanBotError");
          if (unapproved._tag === "SilanBotError") {
            assert.strictEqual(unapproved.reason, "credentialNotApproved");
          }

          // 2. Changed envVar with old hash -> denied.
          const changedBinding = yield* bots
            .launchBotThread(
              authorize,
              {
                commandId: CommandId.make("cmd-bot-launch-changed"),
                botId,
                projectId,
                initialMessage: "Deploy now",
                credentialBindings: [{ credentialId: credId, envVar: "OTHER_TOKEN" }],
                credentialApproval: { approvedBy: "user", approvedHash: validHash },
              },
              notify,
            )
            .pipe(Effect.flip);
          assert.strictEqual(changedBinding._tag, "SilanBotError");
          if (changedBinding._tag === "SilanBotError") {
            assert.strictEqual(changedBinding.reason, "credentialNotApproved");
          }

          // 3. Unsupported adapter (cursor) -> refused with typed credentialUnsupported.
          const unsupported = yield* bots
            .launchBotThread(
              authorize,
              {
                commandId: CommandId.make("cmd-bot-launch-cursor"),
                botId,
                projectId,
                runner: {
                  kind: "codingCli",
                  instanceId: ProviderInstanceId.make("cursor"),
                  model: "cursor-small",
                },
                initialMessage: "Deploy now",
                credentialBindings: [...bindings],
                credentialApproval: { approvedBy: "user", approvedHash: validHash },
              },
              notify,
            )
            .pipe(Effect.flip);
          assert.strictEqual(unsupported._tag, "SilanBotError");
          if (unsupported._tag === "SilanBotError") {
            assert.strictEqual(unsupported.reason, "credentialUnsupported");
          }
          assert.strictEqual(launches.length, 0);

          // 4. Approved launch on claudeAgent succeeds, injects env, and holds lease.
          const launched = yield* bots.launchBotThread(
            authorize,
            {
              commandId: CommandId.make("cmd-bot-launch-ok"),
              botId,
              projectId,
              initialMessage: "Deploy now",
              credentialBindings: [...bindings],
              credentialApproval: { approvedBy: "user", approvedHash: validHash },
            },
            notify,
          );
          assert.strictEqual(launches.length, 1);
          assert.deepStrictEqual(launches[0]!.runtimeCredentials, [
            {
              credentialId: credId,
              credentialName: "Bot Deploy Key",
              envVar: "GITHUB_TOKEN",
              value: SECRET_RAW,
            },
          ]);
          assert.isTrue(yield* leases.hasLease(launched.threadId));
          assert.deepStrictEqual(launched.assignment.credentialDisclosures, [
            {
              credentialId: credId,
              credentialName: "Bot Deploy Key",
              envVar: "GITHUB_TOKEN",
              targetKind: "bot",
              targetId: botId,
              targetLabel: "Deploy Bot",
            },
          ]);

          // 5. Bridge Path B Bot secret_request -> silan_credential_requests + credentialRequestUpdated.
          yield* Deferred.await(subscribed);
          yield* Queue.offer(events, {
            sequence: 5,
            commandId: null,
            event: {
              id: EventId.make("ev-bot-secret-req"),
              type: "turn-item.updated",
              threadId: launched.threadId,
              runId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make("bot-secret-item-1"),
                threadId: launched.threadId,
                runId,
                nodeId,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 1,
                status: "waiting",
                title: null,
                startedAt: now,
                completedAt: null,
                updatedAt: now,
                type: "secret_request",
                label: "Cloudflare API Token",
                reason: "Deploy worker",
                secretStatus: "pending",
              },
            },
          });
          yield* Deferred.await(bridgedSecretSeen);
          const botRequests = yield* creds.listCredentialRequests(owner, { status: "pending" });
          assert.strictEqual(botRequests.length, 1);
          assert.strictEqual(botRequests[0]!.label, "Cloudflare API Token");
          const bridgedEvent = streamEvents.find((e) => e.type === "credentialRequestUpdated");
          assert.isDefined(bridgedEvent);
          if (bridgedEvent?.type === "credentialRequestUpdated") {
            assert.strictEqual(bridgedEvent.request.origin?.kind, "botThread");
          }

          // Terminal run.updated releases the Path B Bot lease automatically.
          awaitingBotComplete = true;
          yield* Queue.offer(events, {
            sequence: 6,
            commandId: null,
            event: {
              id: EventId.make("ev-bot-run-done"),
              type: "run.updated",
              threadId: launched.threadId,
              runId,
              occurredAt: now,
              payload: {
                id: runId,
                threadId: launched.threadId,
                ordinal: 1,
                modelSelection: {
                  instanceId: ProviderInstanceId.make("claudeAgent"),
                  model: "claude-sonnet-4-5",
                },
                providerInstanceId: ProviderInstanceId.make("claudeAgent"),
                providerThreadId: null,
                userMessageId: MessageId.make("m1"),
                rootNodeId: nodeId,
                activeAttemptId: null,
                status: "completed",
                requestedAt: now,
                startedAt: now,
                completedAt: now,
                checkpointId: null,
                contextHandoffId: null,
              },
            },
          });
          yield* Deferred.await(completedBotActivitySeen);
          assert.isFalse(yield* leases.hasLease(launched.threadId));

          // Also verify stopBot releases lease immediately on a running Bot thread.
          const launched2 = yield* bots.launchBotThread(
            authorize,
            {
              commandId: CommandId.make("cmd-bot-launch-stop"),
              botId,
              projectId,
              initialMessage: "Long running deploy",
              credentialBindings: [...bindings],
              credentialApproval: { approvedBy: "user", approvedHash: validHash },
            },
            notify,
          );
          assert.isTrue(yield* leases.hasLease(launched2.threadId));
          yield* bots.stopBot(
            authorize,
            { commandId: CommandId.make("cmd-stop-bot"), botId },
            notify,
          );
          assert.isFalse(yield* leases.hasLease(launched2.threadId));

          // 6. Revoked credential fails closed on launchBotThread.
          yield* creds.revoke(owner, { credentialId: credId });
          const revokedLaunch = yield* bots
            .launchBotThread(
              authorize,
              {
                commandId: CommandId.make("cmd-bot-launch-revoked"),
                botId,
                projectId,
                initialMessage: "Should fail",
                credentialBindings: [...bindings],
                credentialApproval: { approvedBy: "user", approvedHash: validHash },
              },
              notify,
            )
            .pipe(Effect.flip);
          assert.strictEqual(revokedLaunch._tag, "SilanBotError");
          if (revokedLaunch._tag === "SilanBotError") {
            assert.strictEqual(revokedLaunch.reason, "credentialRevoked");
          }

          // Zero plaintext anywhere in SQLite or stream events!
          const dbDump = yield* dumpAllSqliteTables;
          assertContainsNoSecretVariants(dbDump, "Bot SQLite tables");
          assertContainsNoSecretVariants(JSON.stringify(streamEvents), "Bot stream events");
        }).pipe(Effect.provide(fullLayer));
      }),
  );

  it.effect(
    "persists credential request origin context across restarts and reconciles expired and orphaned pending requests on startup",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "silan-cred-restart-" });
        const dbPath = path.join(dir, "state.sqlite");
        const configLayer = ServerConfig.layerTest(process.cwd(), {
          prefix: "silan-cred-restart-cfg-",
        });
        const secretStoreLayer = ServerSecretStore.layer.pipe(
          Layer.provide(configLayer),
          Layer.provide(NodeCrypto.layer),
        );
        const makeBootLayer = () =>
          SilanCredentials.layer.pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                SqlitePersistence.layerFromPath(dbPath),
                secretStoreLayer,
                RuntimeCredentialLease.layer,
                NodeCrypto.layer,
              ),
            ),
            Layer.provide(NodeServices.layer),
          );

        const t0 = Date.parse("2026-12-06T00:00:00.000Z");
        yield* TestClock.setTime(t0);

        const convId = SilanConversationId.make("conv-restart-reconcile");
        const runId = SilanRunId.make("run-restart-reconcile");
        const botThreadId = ThreadId.make("silan-bot:restart-thread");
        const botTurnItemId = TurnItemId.make("item-restart-secret");
        const botId = SilanBotId.make("bot-restart-1");
        const activeWorkId = SilanWorkId.make("aa".repeat(16));
        const completedWorkId = SilanWorkId.make("bb".repeat(16));
        const bridgedReqId = SilanCredentialRequestId.make("req_restart_bridged");
        const orphanedReqId = SilanCredentialRequestId.make("req_restart_orphaned");

        // Boot #1: create an expiring Silan request, an active bridged Bot request, and a request for a completed Work.
        const expiredReqId = yield* Effect.gen(function* () {
          const creds = yield* SilanCredentials.SilanCredentials;
          const sql = yield* SqlClient.SqlClient;
          const created = yield* creds.createCredentialRequest(owner, {
            conversationId: convId,
            runId,
            spaceId: null,
            label: "Expiring Deploy Key",
            reason: "Expires during server downtime",
            serviceKind: "github",
            suggestedScope: "global",
            expiresAt: IsoDateTime.make("2026-12-06T02:00:00.000Z"),
          });
          yield* creds.upsertBridgedSecretRequest(owner, {
            requestId: bridgedReqId,
            conversationId: convId,
            runId,
            spaceId: null,
            status: "pending",
            label: "Bot Live Secret",
            reason: "Bot paused waiting for user input across restart",
            origin: {
              kind: "botThread",
              threadId: botThreadId,
              turnItemId: botTurnItemId,
              botId,
              workId: activeWorkId,
            },
          });
          yield* creds.upsertBridgedSecretRequest(owner, {
            requestId: orphanedReqId,
            conversationId: convId,
            runId,
            spaceId: null,
            status: "pending",
            label: "Orphaned Completed Work Secret",
            reason: "Work already completed before restart",
            origin: {
              kind: "botThread",
              threadId: ThreadId.make("silan-bot:completed-work"),
              turnItemId: TurnItemId.make("item-completed-work"),
              botId,
              workId: completedWorkId,
            },
          });
          yield* sql`
            INSERT INTO silan_conversations (
              environment_id, conversation_id, owner_scope, created_by_principal_id,
              lifecycle, revision, message_count, created_sequence, created_at, updated_at
            ) VALUES (
              ${owner.environmentId}, ${convId}, ${owner.ownerScope}, ${owner.principalId},
              'active', 1, 0, 1, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'
            )
          `;
          yield* sql`
            INSERT INTO silan_conversation_messages (
              environment_id, owner_scope, conversation_id, message_id, author_principal_id,
              kind, ordinal, sequence, content, lifecycle, revision, created_at, updated_at
            ) VALUES (
              ${owner.environmentId}, ${owner.ownerScope}, ${convId}, 'msg-restart-1', ${owner.principalId},
              'user', 1, 1, 'Restart test', 'active', 1, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'
            )
          `;
          yield* sql`
            INSERT INTO silan_runs (
              run_id, environment_id, owner_scope, conversation_id, input_message_id,
              session_id, scope_context_epoch, materials_json, material_names_json,
              status, created_at
            ) VALUES (
              ${runId}, ${owner.environmentId}, ${owner.ownerScope}, ${convId}, 'msg-restart-1',
              'sess-restart-1', 0, '[]', '[]',
              'completed', '2026-12-06T00:00:00.000Z'
            )
          `;
          yield* sql`
            INSERT INTO silan_work (
              id, environment_id, owner_scope, principal_id, conversation_id, source_run_id,
              expires_at_ms, status, work_json
            ) VALUES (
              ${activeWorkId}, ${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId},
              ${convId}, ${runId}, ${Date.parse("2026-12-07T00:00:00.000Z")},
              'approved', '{}'
            )
          `;
          yield* sql`
            INSERT INTO silan_work_delegations (
              work_id, attempt, thread_id, claim_id, directory, status, provider_sequence, delegation_json
            ) VALUES (
              ${activeWorkId}, 1, ${botThreadId}, 'claim-restart-1', '/tmp/restart-work',
              'clarification', 1, '{"runId":"orch-run-restart-1"}'
            )
          `;
          yield* sql`
            INSERT INTO orchestration_v2_projection_runs (
              run_id, thread_id, ordinal, provider, provider_thread_id, status, requested_at, completed_at, payload_json
            ) VALUES (
              'orch-run-restart-1', ${botThreadId}, 1, 'codex', NULL, 'waiting',
              '2026-12-06T00:00:00.000Z', NULL, '{}'
            )
          `;
          yield* sql`
            INSERT INTO orchestration_v2_projection_turn_items (
              turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
              parent_item_id, ordinal, type, status, updated_at, payload_json
            ) VALUES (
              ${botTurnItemId}, ${botThreadId}, 'orch-run-restart-1', NULL, NULL, NULL,
              NULL, 1, 'secret_request', 'waiting', '2026-12-06T00:00:00.000Z',
              '{"secretStatus":"pending"}'
            )
          `;
          yield* sql`
            INSERT INTO silan_work (
              id, environment_id, owner_scope, principal_id, conversation_id, source_run_id,
              expires_at_ms, status, work_json
            ) VALUES (
              ${completedWorkId}, ${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId},
              ${convId}, ${runId}, ${Date.parse("2026-12-07T00:00:00.000Z")},
              'completed', '{}'
            )
          `;
          return created.request.id;
        }).pipe(Effect.provide(makeBootLayer()));

        // Advance time 3 hours while server is "stopped", then boot fresh SilanCredentials layer.
        yield* TestClock.adjust("3 hours");

        yield* Effect.gen(function* () {
          const creds = yield* SilanCredentials.SilanCredentials;
          yield* creds.expireAllPendingRequests();
          yield* creds.reconcilePendingRequestsOnStartup();

          const reconciledExpired = yield* creds.getCredentialRequest(owner, expiredReqId);
          assert.isDefined(reconciledExpired);
          assert.strictEqual(reconciledExpired?.status, "expired");
          assert.isNotNull(reconciledExpired?.resolvedAt);
          assert.deepStrictEqual(reconciledExpired?.origin, { kind: "silan" });

          const reconciledOrphaned = yield* creds.getCredentialRequest(owner, orphanedReqId);
          assert.isDefined(reconciledOrphaned);
          assert.strictEqual(reconciledOrphaned?.status, "expired");
          assert.isNotNull(reconciledOrphaned?.resolvedAt);

          const pendingAfterRestart = yield* creds.listCredentialRequests(owner, {
            status: "pending",
          });
          assert.deepStrictEqual(
            pendingAfterRestart.map((req) => req.id),
            [bridgedReqId],
          );
          assert.deepStrictEqual(pendingAfterRestart[0]?.origin, {
            kind: "botThread",
            threadId: botThreadId,
            turnItemId: botTurnItemId,
            botId,
            workId: activeWorkId,
          });

          // Answering the bridged Bot request after restart still dispatches to the persisted Bot thread origin.
          const botAnswers: Array<unknown> = [];
          const answered = yield* creds.resolveCredentialRequest(
            owner,
            {
              commandId: CommandId.make("cmd-restart-answer-bot"),
              requestId: bridgedReqId,
              reply: {
                action: "saveNew",
                secret: SECRET_RAW,
                name: "Recovered Bot Token",
                scope: "global",
                saveMode: "vault",
              },
            },
            {
              answerBotSecret: (payload) =>
                Effect.sync(() => {
                  botAnswers.push(payload);
                }),
            },
          );
          assert.strictEqual(answered.outcome, "answered");
          assert.deepStrictEqual(botAnswers, [
            {
              threadId: botThreadId,
              turnItemId: botTurnItemId,
              answer: { type: "save", secret: SECRET_RAW },
            },
          ]);
        }).pipe(Effect.provide(makeBootLayer()));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
