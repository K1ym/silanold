import {
  SilanCredentialId,
  type SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import * as ConfigProvider from "effect/ConfigProvider";
import * as SilanCredentials from "../foundation/SilanCredentials.ts";
import * as SilanModelDriver from "../model/SilanModelDriver.ts";
import { onWorkLifecycleTransition } from "./policy/workLifecycle.ts";
import * as SqlClient from "effect/sql/SqlClient";
import { collectWorkGitHandoff } from "./port/workGitDriver.ts";
import { scanWorkGitHistory } from "./port/workGitDriverHistory.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type ModelSelection,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  type Project,
  type ServerProvider,
} from "@t3tools/contracts";
import { SilanPrincipalId, SilanScopeId } from "@t3tools/contracts/silan/domain";
import { SilanModelError } from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect } from "vite-plus/test";

import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as SilanOutbox from "../foundation/SilanOutbox.ts";
import * as SilanRunStore from "../foundation/SilanRunStore.ts";
import * as SilanSpaces from "../foundation/SilanSpaces.ts";
import * as SilanStore from "../foundation/SilanStore.ts";
import * as SilanExperiences from "../memory/SilanExperiences.ts";
import * as SilanNotes from "../workspace/SilanNotes.ts";
import * as SilanExecutionPort from "./port/SilanExecutionPort.ts";
import * as T3ExecutionPortLive from "./port/T3ExecutionPortLive.ts";
import * as SilanDelegationService from "./SilanDelegationService.ts";
import * as SilanWorkerScheduler from "./SilanWorkerScheduler.ts";
import * as SilanWorkPolicy from "./SilanWorkPolicy.ts";
import { collectHighRiskWorkPaths, isHighRiskWorkPath } from "./workGitHandoff.ts";

const evalCredentialId = SilanCredentialId.make("fixture-eval-key");

const envId = EnvironmentId.make("env-handoff-test");
const ownerCaller: AuthenticatedSession = {
  sessionId: AuthSessionId.make("handoff-owner-session"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};
const otherOwner: SilanStore.SilanOwner = {
  environmentId: envId,
  ownerScope: SilanScopeId.make("personal:other"),
  principalId: SilanPrincipalId.make("principal:other"),
};

const registerOwnerSession = Effect.gen(function* () {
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

const codexInstanceId = ProviderInstanceId.make("codex");
const antigravityInstanceId = ProviderInstanceId.make("antigravity");

const testProviders: ReadonlyArray<ServerProvider> = [
  {
    instanceId: codexInstanceId,
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    availability: "available",
    status: "ready",
    installed: true,
    enabled: true,
    version: null,
    checkedAt: "2026-12-07T00:00:00.000Z",
    auth: { status: "authenticated" },
    models: [
      {
        slug: "gpt-6.2-astra",
        name: "GPT-6.2 Astra",
        isCustom: false,
        isDefault: true,
        capabilities: {
          optionDescriptors: [
            {
              id: "reasoningEffort",
              label: "Reasoning Effort",
              type: "select",
              role: "reasoning",
              options: [
                { id: "low", label: "Low" },
                { id: "medium", label: "Medium", isDefault: true },
                { id: "high", label: "High" },
              ],
            },
            {
              id: "fastMode",
              label: "Fast Mode",
              type: "boolean",
            },
          ],
        },
      },
    ],
    slashCommands: [],
    skills: [],
  },
  {
    instanceId: antigravityInstanceId,
    driver: ProviderDriverKind.make("antigravity"),
    displayName: "Antigravity",
    availability: "available",
    status: "ready",
    installed: true,
    enabled: true,
    version: null,
    checkedAt: "2026-12-07T00:00:00.000Z",
    auth: { status: "authenticated" },
    models: [
      {
        slug: "quick-preview-free",
        name: "Quick preview",
        isDefault: true,
        isCustom: false,
        capabilities: null,
      },
      {
        slug: "gemini-4-neon",
        name: "Gemini 4 Neon",
        isCustom: false,
        isDefault: true,
        capabilities: {
          optionDescriptors: [
            {
              id: "thought_level",
              label: "Thought Level",
              type: "select",
              role: "reasoning",
              options: [
                { id: "low", label: "Low" },
                { id: "medium", label: "Medium", isDefault: true },
                { id: "high", label: "High" },
              ],
            },
          ],
        },
      },
    ],
    slashCommands: [],
    skills: [],
  },
];

const runGit = Effect.fn("workGitHandoff.test.runGit")(function* (
  git: GitVcsDriver.GitVcsDriver["Service"],
  cwd: string,
  args: ReadonlyArray<string>,
) {
  const res = yield* git.execute({
    operation: `test.git.${args[0] ?? "cmd"}`,
    cwd,
    args: ["-c", "user.name=Silan Test", "-c", "user.email=test@silan.local", ...args],
  });
  return res.stdout.trim();
});

const initTempRepo = Effect.fn("workGitHandoff.test.initTempRepo")(function* (
  git: GitVcsDriver.GitVcsDriver["Service"],
  dir: string,
  initialFiles: Record<string, string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(dir, { recursive: true });
  yield* runGit(git, dir, ["init", "-b", "main"]);
  yield* runGit(git, dir, ["config", "user.name", "Silan Test"]);
  yield* runGit(git, dir, ["config", "user.email", "test@silan.local"]);
  for (const [rel, content] of Object.entries(initialFiles)) {
    const full = path.join(dir, rel);
    yield* fs.makeDirectory(path.dirname(full), { recursive: true });
    yield* fs.writeFileString(full, content);
  }
  yield* runGit(git, dir, ["add", "-A"]);
  yield* runGit(git, dir, ["commit", "-m", "initial commit"]);
  return yield* runGit(git, dir, ["rev-parse", "HEAD"]);
});

const makeHarness = (projects: ReadonlyArray<Project>) => {
  const launchedSelections: Array<{
    readonly threadId: ThreadId;
    readonly modelSelection: ModelSelection;
  }> = [];
  const threadProjections = new Map<ThreadId, OrchestrationV2ThreadProjection>();
  const threadQueues = new Map<ThreadId, Queue.Queue<OrchestrationV2StoredEvent>>();
  const threadRuns = new Map<ThreadId, RunId>();
  let sequenceCounter = 10;

  const ensureQueue = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const existing = threadQueues.get(threadId);
      if (existing) return existing;
      const queue = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
      threadQueues.set(threadId, queue);
      return queue;
    });

  const emitCompleted = Effect.fn("workGitHandoff.test.emitCompleted")(function* (
    threadId: ThreadId,
    finalText = "Completed work.",
  ) {
    const projection = threadProjections.get(threadId);
    const runId = threadRuns.get(threadId);
    assert.ok(projection);
    assert.ok(runId);
    const now = yield* DateTime.now;
    const nodeId = NodeId.make(`node-${runId}`);
    const updated: OrchestrationV2ThreadProjection = {
      ...projection,
      runs: [
        {
          id: runId,
          threadId,
          ordinal: projection.runs.find(({ id }) => id === runId)?.ordinal ?? 1,
          modelSelection: projection.thread.modelSelection,
          providerInstanceId: projection.thread.providerInstanceId,
          providerThreadId: null,
          userMessageId: MessageId.make(`msg-${runId}`),
          rootNodeId: nodeId,
          activeAttemptId: null,
          checkpointId: null,
          contextHandoffId: null,
          status: "completed",
          requestedAt: now,
          startedAt: now,
          completedAt: now,
        },
      ],
      turnItems: [
        {
          id: TurnItemId.make(`item-${runId}`),
          threadId,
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
          type: "assistant_message",
          messageId: MessageId.make(`assistant-${runId}`),
          text: finalText,
          streaming: false,
        },
      ],
    };
    threadProjections.set(threadId, updated);
    const queue = yield* ensureQueue(threadId);
    sequenceCounter += 1;
    yield* Queue.offer(queue, {
      sequence: sequenceCounter,
      commandId: null,
      event: {
        id: EventId.make(`evt-${sequenceCounter}`),
        threadId,
        runId,
        type: "run.updated",
        occurredAt: now,
        payload: updated.runs[0]!,
      },
    });
  });

  const gitLayer = GitVcsDriver.layer.pipe(Layer.provide(VcsProcess.layer));
  const projectsById = new Map(projects.map((project) => [project.id, project]));

  const portLayer = T3ExecutionPortLive.layer.pipe(
    Layer.provideMerge(gitLayer),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed(testProviders),
        }),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([codexInstanceId, antigravityInstanceId]),
          get: (id) =>
            Effect.succeed({
              instanceId: id,
              driver:
                id === codexInstanceId
                  ? ProviderDriverKind.make("codex")
                  : ProviderDriverKind.make("antigravity"),
              getCapabilities: () => Effect.die("unused"),
              planSelectionTransition: () => Effect.die("unused"),
              openSession: () => Effect.die("unused"),
            } satisfies ProviderAdapter.ProviderAdapterV2["Service"]),
        }),
        Layer.mock(ProjectService.ProjectService)({
          snapshot: Effect.succeed({
            projects: [...projectsById.values()],
            updatedAt: "2026-12-07T00:00:00.000Z",
          }),
          getById: (id) => {
            const found = projectsById.get(id);
            return Effect.succeed(found ? Option.some(found) : Option.none());
          },
        }),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({
          launch: (input) =>
            Effect.gen(function* () {
              const now = yield* DateTime.now;
              const threadId = input.threadId ?? ThreadId.make("fallback-thread");
              const priorRuns = threadProjections.get(threadId)?.runs ?? [];
              const ordinal = priorRuns.length + 1;
              const runId = RunId.make(`run-${threadId}-${ordinal}`);
              launchedSelections.push({
                threadId,
                modelSelection: input.modelSelection,
              });
              const projection: OrchestrationV2ThreadProjection = {
                thread: {
                  id: threadId,
                  projectId: input.projectId,
                  title: input.title,
                  createdBy: input.createdBy,
                  creationSource: input.creationSource,
                  providerInstanceId: input.modelSelection.instanceId,
                  modelSelection: input.modelSelection,
                  runtimeMode: input.runtimeMode,
                  interactionMode: input.interactionMode,
                  branch: null,
                  worktreePath:
                    input.workspaceStrategy.type === "existing_worktree"
                      ? input.workspaceStrategy.worktreePath
                      : null,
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
                providerSessions: [],
                providerThreads: [],
                messages: [],
                runs: [
                  ...priorRuns,
                  {
                    id: runId,
                    threadId,
                    ordinal,
                    modelSelection: input.modelSelection,
                    providerInstanceId: input.modelSelection.instanceId,
                    providerThreadId: null,
                    userMessageId:
                      input.initialMessage?.messageId ?? MessageId.make(`msg-${runId}`),
                    rootNodeId: NodeId.make(`node-${runId}`),
                    activeAttemptId: null,
                    checkpointId: null,
                    contextHandoffId: null,
                    status: "running",
                    requestedAt: now,
                    startedAt: now,
                    completedAt: null,
                  },
                ],
                attempts: [],
                providerTurns: [],
                nodes: [],
                turnItems: [],
                visibleTurnItems: [],
                plans: [],
                runtimeRequests: [],
                subagents: [],
                checkpoints: [],
                checkpointScopes: [],
                contextHandoffs: [],
                contextTransfers: [],
                updatedAt: now,
              };
              threadProjections.set(threadId, projection);
              threadRuns.set(threadId, runId);
              yield* ensureQueue(threadId);
              return { threadId, projection, resumed: false, sequence: 1 };
            }),
        }),
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadRecords: (threadId) => {
            const projection = threadProjections.get(threadId);
            return projection
              ? Effect.succeed(projection)
              : Effect.die(new Error(`Missing thread projection ${threadId}`));
          },
          streamStoredEventsFrom: (filter) =>
            filter?.threadId === undefined
              ? Stream.empty
              : Stream.unwrap(
                  ensureQueue(filter.threadId).pipe(Effect.map((queue) => Stream.fromQueue(queue))),
                ),
          dispatch: (command) =>
            Effect.gen(function* () {
              if (
                command.type !== "message.dispatch" ||
                command.dispatchMode.type !== "steer_active"
              ) {
                return { sequence: 1, storedEvents: [] };
              }
              const targetRunId = command.dispatchMode.targetRunId;
              const projection = threadProjections.get(command.threadId);
              const previous = projection?.runs.find((run) => run.id === targetRunId);
              assert.ok(projection && previous);
              const now = yield* DateTime.now;
              const next = {
                ...previous,
                id: RunId.make(`${previous.id}-continued`),
                ordinal: previous.ordinal + 1,
                userMessageId: command.messageId,
              };
              const ended = { ...previous, status: "completed" as const, completedAt: now };
              threadProjections.set(command.threadId, { ...projection, runs: [ended, next] });
              threadRuns.set(command.threadId, next.id);
              sequenceCounter += 1;
              const oldTerminal: OrchestrationV2StoredEvent = {
                sequence: sequenceCounter,
                commandId: null,
                event: {
                  id: EventId.make(`evt-${sequenceCounter}`),
                  threadId: command.threadId,
                  runId: ended.id,
                  occurredAt: now,
                  type: "run.updated",
                  payload: ended,
                },
              };
              yield* Queue.offer(yield* ensureQueue(command.threadId), oldTerminal);
              sequenceCounter += 1;
              const continuation: OrchestrationV2StoredEvent = {
                sequence: sequenceCounter,
                commandId: command.commandId,
                event: {
                  id: EventId.make(`evt-${sequenceCounter}`),
                  threadId: command.threadId,
                  runId: next.id,
                  occurredAt: now,
                  type: "run.created",
                  payload: next,
                },
              };
              yield* Queue.offer(yield* ensureQueue(command.threadId), continuation);
              return { sequence: sequenceCounter, storedEvents: [continuation] };
            }),
        }),
      ),
    ),
  );

  const silanLayer = SilanDelegationService.layer.pipe(
    Layer.provideMerge(SilanWorkPolicy.layer),
    Layer.provide(
      Layer.mock(SilanCredentials.SilanCredentials)({
        validateBinding: () => Effect.succeed({ id: evalCredentialId } as SilanCredentialSummary),
        resolveForExecution: () =>
          Effect.succeed({
            credential: { id: evalCredentialId } as SilanCredentialSummary,
            value: "fixture-key",
          }),
      }),
    ),
    Layer.provide(
      Layer.mock(SilanModelDriver.SilanModelDriver)({
        binding: Effect.fail(new SilanModelError({ reason: "unconfigured" })),
        bindConnection: (instanceId) =>
          Effect.succeed({
            selection: { instanceId, model: "fixture-default" },
            stream: () =>
              Stream.make({
                type: "textDelta",
                text: JSON.stringify({
                  summary: "Candidate reviewed",
                  findings: [],
                  critiques: [],
                  needsOwnerDecision: {
                    summary: "Choose a rollout strategy",
                    options: [
                      { id: "gradual", label: "Gradual rollout" },
                      { id: "immediate", label: "Immediate rollout" },
                    ],
                  },
                }),
              }),
          }),
      }),
    ),
    Layer.provideMerge(SilanWorkerScheduler.layer),
    Layer.provideMerge(SilanSpaces.layer),
    Layer.provideMerge(SilanExperiences.layer),
    Layer.provide(
      Layer.mock(SilanNotes.SilanNotes)({
        exportMarkdown: () => Effect.die("unused"),
      }),
    ),
    Layer.provideMerge(SilanStore.layer.pipe(Layer.provideMerge(AuthSessions.layer))),
    Layer.provideMerge(Layer.merge(SilanRunStore.layer, SilanOutbox.layer)),
    Layer.provideMerge(portLayer),
    Layer.provide(
      Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(envId),
      }),
    ),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(NodeCrypto.layer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "silan-handoff-test-" })),
    Layer.provideMerge(NodeServices.layer),
  );

  return { layer: silanLayer, launchedSelections, emitCompleted };
};

let conversationSeq = 0;

const createConversationWithSourceRun = Effect.fn("workGitHandoff.test.createConversation")(
  function* (spaceId?: SilanWork["spaceId"], mountId?: SilanWork["mountId"]) {
    const store = yield* SilanStore.SilanStore;
    const runs = yield* SilanRunStore.SilanRunStore;
    conversationSeq += 1;
    const created = yield* store.createConversation(
      ownerCaller,
      {
        commandId: CommandId.make(`conv-create-${conversationSeq}`),
        title: "Self-host topic",
        ...(spaceId === undefined ? {} : { spaceId }),
        ...(mountId === undefined ? {} : { mountId }),
        initialMessage: { content: "Implement wave 1-C" },
      },
      () => Effect.succeed([]),
      () => Effect.undefined,
    );
    const message = created.result.message;
    assert.ok(message);
    const sourceRunId = yield* runs.insert(message, ownerCaller.sessionId, 1, []);
    return { conversationId: created.result.conversation.id, sourceRunId };
  },
);

const terminalStatuses = new Set(["executed", "failed", "cancelled", "needsVerification"]);

const notifyOnTerminal = (deferred: Deferred.Deferred<SilanWork>) => (updated: SilanWork) =>
  updated.delegation && terminalStatuses.has(updated.delegation.status)
    ? Deferred.succeed(deferred, updated).pipe(Effect.asVoid)
    : Effect.void;

describe("Silan v1.2 Wave 1-C: options passthrough, named worktree, git handoff, diff, rebase, and ff-only merge", () => {
  it.live(
    "validates/passes model options, correlates dual-mount works, detects dirty/high-risk paths, paginates diff, rebases, invalidates stale gates, and ff-merges locally",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseTemp = yield* fs.makeTempDirectoryScoped({ prefix: "silan-git-handoff-" });
        const publicRepoDir = path.join(baseTemp, "acme-app");
        const hqRepoDir = path.join(baseTemp, "acme-docs");

        // Bootstrap git repositories using a real GitVcsDriver.
        const bootstrapGitLayer = GitVcsDriver.layer.pipe(
          Layer.provide(VcsProcess.layer),
          Layer.provide(ServerConfig.layerTest(baseTemp, { prefix: "silan-git-bootstrap-" })),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(NodeServices.layer),
        );
        const { publicBaseSha, hqBaseSha } = yield* Effect.gen(function* () {
          const git = yield* GitVcsDriver.GitVcsDriver;
          const pubSha = yield* initTempRepo(git, publicRepoDir, {
            "README.md": "# Silan\n",
            "src/feature.ts": "export const version = 1;\n",
            "infra/relay/foo.ts": "export const relay = 'v1';\n",
          });
          const hqSha = yield* initTempRepo(git, hqRepoDir, {
            "HANDOFF.md": "# HQ\n",
          });
          return { publicBaseSha: pubSha, hqBaseSha: hqSha };
        }).pipe(Effect.provide(bootstrapGitLayer));

        const nowIso = "2026-12-07T00:00:00.000Z";
        const publicProjectId = ProjectId.make("proj-public");
        const hqProjectId = ProjectId.make("proj-hq");
        const projects: ReadonlyArray<Project> = [
          {
            id: publicProjectId,
            title: "silan",
            workspaceRoot: publicRepoDir,
            repositoryIdentity: null,
            faviconPath: null,
            defaultModelSelection: null,
            defaultThreadEnvMode: "local",
            autoPull: false,
            projectIcon: null,
            scripts: [],
            pinnedAt: null,
            archivedAt: null,
            createdAt: nowIso,
            updatedAt: nowIso,
            deletedAt: null,
          },
          {
            id: hqProjectId,
            title: "acme-docs",
            workspaceRoot: hqRepoDir,
            repositoryIdentity: null,
            faviconPath: null,
            defaultModelSelection: null,
            defaultThreadEnvMode: "local",
            autoPull: false,
            projectIcon: null,
            scripts: [],
            pinnedAt: null,
            archivedAt: null,
            createdAt: nowIso,
            updatedAt: nowIso,
            deletedAt: null,
          },
        ];

        const harness = makeHarness(projects);

        yield* Effect.gen(function* () {
          yield* registerOwnerSession;
          const store = yield* SilanStore.SilanStore;
          const owner = yield* store.resolveOwnerPrincipal(ownerCaller);
          const policy = yield* SilanWorkPolicy.SilanWorkPolicy;
          const delegation = yield* SilanDelegationService.SilanDelegationService;
          const spaces = yield* SilanSpaces.SilanSpaces;
          const port = yield* SilanExecutionPort.SilanExecutionPort;
          const git = yield* GitVcsDriver.GitVcsDriver;

          // 1. availableExecutors exposes per-instance and per-model optionDescriptors.
          const executors = yield* policy.listAvailableExecutors();
          assert.strictEqual(executors.length, 2);
          const codexExec = executors.find((e) => e.instanceId === codexInstanceId);
          const agExec = executors.find((e) => e.instanceId === antigravityInstanceId);
          assert.ok(codexExec);
          assert.ok(agExec);
          expect(agExec.model).toBe("gemini-4-neon");
          assert.strictEqual(codexExec.optionDescriptors?.[0]?.id, "reasoningEffort");
          assert.strictEqual(agExec.optionDescriptors?.[0]?.id, "thought_level");
          assert.strictEqual(codexExec.models?.[0]?.optionDescriptors?.[0]?.id, "reasoningEffort");

          // 2. Named branch creation never falls back to detached HEAD even when branch collides.
          const collidingDir1 = path.join(baseTemp, "wt-collide-1");
          const collidingDir2 = path.join(baseTemp, "wt-collide-2");
          const wt1 = yield* port.createWorktree({
            cwd: publicRepoDir,
            directory: collidingDir1,
            branch: "silan/test/collide",
          });
          assert.strictEqual(wt1.branch, "silan/test/collide");
          assert.strictEqual(wt1.baseCommit, publicBaseSha);
          const wt2 = yield* port.createWorktree({
            cwd: publicRepoDir,
            directory: collidingDir2,
            branch: "silan/test/collide",
          });
          assert.strictEqual(wt2.branch, "silan/test/collide-2");
          assert.strictEqual(wt2.baseCommit, publicBaseSha);
          const wt2Branch = yield* runGit(git, collidingDir2, [
            "symbolic-ref",
            "--quiet",
            "--short",
            "HEAD",
          ]);
          assert.strictEqual(wt2Branch, "silan/test/collide-2");
          yield* port.removeWorktree(publicRepoDir, collidingDir1);
          yield* port.removeWorktree(publicRepoDir, collidingDir2);

          // 3. Git forensics failure returns collectionStatus === "failed" (never falsely empty/complete).
          const failedHandoff = yield* port.collectWorkGitHandoff({
            cwd: publicRepoDir,
            baseCommit: "0".repeat(40),
          });
          assert.strictEqual(failedHandoff.collectionStatus, "failed");

          // 4. Create dual-mounted Space ("silan" + "acme-docs") and propose two correlated Works.
          const createdSpace = yield* spaces.mutate(
            Effect.succeed(owner),
            {
              commandId: CommandId.make("space-selfhost"),
              change: { action: "create", title: "Silan Dev", goal: "Self-hosting" },
            },
            "client",
          );
          const spaceId = createdSpace.result.space.id;
          const mountPublicRes = yield* spaces.mutateMount(Effect.succeed(owner), {
            commandId: CommandId.make("mount-public"),
            change: {
              action: "attachProject",
              spaceId,
              projectId: publicProjectId,
              label: "public",
            },
          });
          const mountHqRes = yield* spaces.mutateMount(Effect.succeed(owner), {
            commandId: CommandId.make("mount-hq"),
            change: {
              action: "attachProject",
              spaceId,
              projectId: hqProjectId,
              label: "hq",
            },
          });
          const mountPublic = mountPublicRes.result.mount;
          const mountHq = mountHqRes.result.mount;
          assert.ok(mountPublic);
          assert.ok(mountHq);

          const { conversationId, sourceRunId } = yield* createConversationWithSourceRun(
            spaceId,
            mountPublic.id,
          );

          const correlationId = "corr-v12-wave1c";
          const proposedPublic = yield* policy.propose(
            Effect.succeed(owner),
            { conversationId, id: sourceRunId },
            CommandId.make("propose-public"),
            {
              title: "Public feature + relay edit",
              goal: "Update feature and relay",
              categories: ["read", "write"],
              budget: 3,
              expiresInMinutes: 30,
              askUser: true,
              mountId: mountPublic.id,
              correlationId,
              acceptance: [{ description: "Feature and relay changes are committed" }],
            },
            undefined,
            [{ mountId: mountHq.id, revision: mountHq.revision, relativePath: "HANDOFF.md" }],
          );
          const proposedHq = yield* policy.propose(
            Effect.succeed(owner),
            { conversationId, id: sourceRunId },
            CommandId.make("propose-hq"),
            {
              title: "HQ spec sync",
              goal: "Sync HQ handoff doc",
              categories: ["read", "write"],
              budget: 2,
              expiresInMinutes: 30,
              askUser: true,
              mountId: mountHq.id,
              correlationId,
              options: [{ id: "thought_level", value: "high" }],
            },
          );
          assert.strictEqual(proposedPublic.result.work.correlationId, correlationId);
          assert.strictEqual(proposedHq.result.work.correlationId, correlationId);
          assert.strictEqual(proposedPublic.result.work.mountId, mountPublic.id);
          assert.strictEqual(proposedHq.result.work.mountId, mountHq.id);

          yield* fs.writeFileString(path.join(hqRepoDir, "HANDOFF.md"), "# Updated\n");

          // Approve both Works -> each gets a named branch worktree and exact 40-char baseCommit.
          const approvedPublic = yield* policy.decide(
            Effect.succeed(owner),
            {
              conversationId,
              workId: proposedPublic.result.work.id,
              expectedRevision: proposedPublic.result.work.revision,
              commandId: CommandId.make("approve-public"),
            },
            true,
          );
          const approvedHq = yield* policy.decide(
            Effect.succeed(owner),
            {
              conversationId,
              workId: proposedHq.result.work.id,
              expectedRevision: proposedHq.result.work.revision,
              commandId: CommandId.make("approve-hq"),
            },
            true,
          );
          const publicWork = approvedPublic.result.work;
          const hqWork = approvedHq.result.work;
          if (publicWork.resource.kind !== "projectWorktree") {
            assert.fail("Expected publicWork to use projectWorktree");
          }
          if (hqWork.resource.kind !== "projectWorktree") {
            assert.fail("Expected hqWork to use projectWorktree");
          }
          const publicResource = publicWork.resource;
          const [pinned] = publicWork.inputs;
          assert.ok(pinned);
          expect(pinned.digest).toMatch(/^[a-f0-9]{64}$/u);
          expect(yield* fs.readFileString(path.join(publicResource.directory, pinned.file))).toBe(
            "# HQ\n",
          );
          assert.ok(publicResource.branch);
          assert.strictEqual(publicResource.baseCommit, publicBaseSha);
          assert.ok(hqWork.resource.branch);
          assert.strictEqual(hqWork.resource.baseCommit, hqBaseSha);

          // 5. Reject unsupported / invalid model options (never silently drop).
          const badOptionId = yield* Effect.flip(
            delegation.start(
              Effect.succeed(owner),
              {
                conversationId,
                workId: publicWork.id,
                expectedRevision: publicWork.revision,
                commandId: CommandId.make("start-bad-id"),
                instanceId: codexInstanceId,
                model: "gpt-6.2-astra",
                options: [{ id: "thought_level", value: "high" }],
              },
              () => Effect.void,
            ),
          );
          assert.strictEqual(badOptionId._tag, "SilanWorkError");
          if (badOptionId._tag === "SilanWorkError") {
            assert.strictEqual(badOptionId.reason, "invalidModelOptions");
          }

          const badOptionValue = yield* Effect.flip(
            delegation.start(
              Effect.succeed(owner),
              {
                conversationId,
                workId: publicWork.id,
                expectedRevision: publicWork.revision,
                commandId: CommandId.make("start-bad-val"),
                instanceId: codexInstanceId,
                model: "gpt-6.2-astra",
                options: [{ id: "reasoningEffort", value: "ultra-max" }],
              },
              () => Effect.void,
            ),
          );
          assert.strictEqual(badOptionValue._tag, "SilanWorkError");
          if (badOptionValue._tag === "SilanWorkError") {
            assert.strictEqual(badOptionValue.reason, "invalidModelOptions");
          }

          const badOptionType = yield* Effect.flip(
            delegation.start(
              Effect.succeed(owner),
              {
                conversationId,
                workId: publicWork.id,
                expectedRevision: publicWork.revision,
                commandId: CommandId.make("start-bad-type"),
                instanceId: codexInstanceId,
                model: "gpt-6.2-astra",
                options: [{ id: "reasoningEffort", value: true }],
              },
              () => Effect.void,
            ),
          );
          assert.strictEqual(badOptionType._tag, "SilanWorkError");
          if (badOptionType._tag === "SilanWorkError") {
            assert.strictEqual(badOptionType.reason, "invalidModelOptions");
          }

          // 6. Start HQ Work on Antigravity (inheriting proposal options: thought_level=high).
          const hqDone = yield* Deferred.make<SilanWork>();
          const startedHq = yield* delegation.start(
            Effect.succeed(owner),
            {
              conversationId,
              workId: hqWork.id,
              expectedRevision: hqWork.revision,
              commandId: CommandId.make("start-hq-valid"),
              instanceId: antigravityInstanceId,
              model: "gemini-4-neon",
            },
            notifyOnTerminal(hqDone),
          );
          const hqThreadId = startedHq.result.work.delegation?.threadId;
          assert.ok(hqThreadId);
          const hqLaunched = harness.launchedSelections.find((l) => l.threadId === hqThreadId);
          expect(hqLaunched?.modelSelection).toEqual({
            instanceId: antigravityInstanceId,
            model: "gemini-4-neon",
            options: [{ id: "thought_level", value: "high" }],
          });
          // Leave a dirty uncommitted file in HQ worktree to test dirtyWorktree detection!
          yield* fs.writeFileString(path.join(hqWork.resource.directory, "uncommitted.md"), "wip");
          yield* harness.emitCompleted(hqThreadId, "Left uncommitted file");
          const hqCompleted = yield* Deferred.await(hqDone);
          assert.strictEqual(hqCompleted.delegation?.status, "executed");
          assert.strictEqual(hqCompleted.delegation?.result?.gitHandoff?.dirtyWorktree, true);
          assert.strictEqual(hqCompleted.delegation?.result?.gitHandoff?.uncommittedCount, 1);
          expect(hqCompleted.delegation?.result?.confirmedSelection).toEqual({
            instanceId: antigravityInstanceId,
            model: "gemini-4-neon",
            options: [{ id: "thought_level", value: "high" }],
          });

          // Dirty worktree blocks both rebaseWork and mergeWorkFastForward!
          const dirtyRebaseErr = yield* Effect.flip(
            delegation.rebaseWork(owner, { workId: hqWork.id }),
          );
          assert.strictEqual(dirtyRebaseErr._tag, "SilanWorkError");
          if (dirtyRebaseErr._tag === "SilanWorkError") {
            assert.strictEqual(dirtyRebaseErr.reason, "dirtyWorktree");
          }

          // 7. Start Public Work on Codex with reasoningEffort=high, commit normal + high-risk files.
          const pubDone = yield* Deferred.make<SilanWork>();
          const lifecycle: string[] = [];
          const startedPublic = yield* delegation
            .start(
              Effect.succeed(owner),
              {
                conversationId,
                workId: publicWork.id,
                expectedRevision: publicWork.revision,
                commandId: CommandId.make("start-public-valid"),
                instanceId: codexInstanceId,
                model: "gpt-6.2-astra",
                options: [{ id: "reasoningEffort", value: "high" }],
              },
              notifyOnTerminal(pubDone),
            )
            .pipe(
              Effect.provideService(onWorkLifecycleTransition, (event) =>
                Effect.sync(() => {
                  lifecycle.push(event.kind);
                }),
              ),
            );
          const pubThreadId = startedPublic.result.work.delegation?.threadId;
          assert.ok(pubThreadId);
          const pubLaunched = harness.launchedSelections.find((l) => l.threadId === pubThreadId);
          expect(pubLaunched?.modelSelection).toEqual({
            instanceId: codexInstanceId,
            model: "gpt-6.2-astra",
            options: [{ id: "reasoningEffort", value: "high" }],
          });

          const startedAttempt = startedPublic.result.work.delegation;
          assert.ok(startedAttempt?.runId);
          const steered = yield* delegation.steerWork(Effect.succeed(owner), {
            conversationId,
            workId: publicWork.id,
            expectedRevision: startedPublic.result.work.revision,
            attempt: startedAttempt.attempt,
            threadId: pubThreadId,
            runId: startedAttempt.runId,
            text: "Keep the feature and relay changes in one commit",
            commandId: CommandId.make("steer-public"),
          });
          expect(steered.runId).not.toBe(startedAttempt.runId);
          const wtDir = publicWork.resource.directory;
          const featureLines = Array.from(
            { length: 20 },
            (_, idx) => `export const line${idx} = "feature-payload-${idx}";`,
          ).join("\n");
          yield* fs.writeFileString(path.join(wtDir, "src/feature.ts"), `${featureLines}\n`);
          yield* fs.writeFileString(
            path.join(wtDir, "infra/relay/foo.ts"),
            "export const relay = 'v2-hardened';\n",
          );
          yield* runGit(git, wtDir, ["add", "-A"]);
          yield* runGit(git, wtDir, ["commit", "-m", "feat: update feature and relay"]);
          const oldHeadCommit = yield* runGit(git, wtDir, ["rev-parse", "HEAD"]);

          yield* harness.emitCompleted(pubThreadId, "Committed feature and relay change.");
          let pubCompleted = yield* Deferred.await(pubDone);
          expect(lifecycle).toContain("completed");
          expect(pubCompleted.delegation?.runId).toBe(steered.runId);
          const beforeRework = pubCompleted.delegation?.result?.gitHandoff;
          assert.ok(beforeRework);
          const reworkDone = yield* Deferred.make<SilanWork>();
          const requested = {
            workId: publicWork.id,
            conversationId,
            expectedRevision: pubCompleted.revision,
            attempt: startedAttempt.attempt,
            commandId: CommandId.make("rework-public"),
            expectedHeadCommit: beforeRework.headCommit,
            instructions: "Check the result on the same branch",
          };
          const reworked = yield* delegation.requestWorkRework(
            Effect.succeed(owner),
            requested,
            notifyOnTerminal(reworkDone),
          );
          expect(reworked.result.work.delegation?.threadId).toBe(pubThreadId);
          expect(reworked.result.work.delegation?.attempt).toBe(2);
          expect(reworked.result.work.resource).toEqual(pubCompleted.resource);
          const conflicted = yield* Effect.flip(
            delegation.requestWorkRework(
              Effect.succeed(owner),
              { ...requested, instructions: "Different correction" },
              () => Effect.void,
            ),
          );
          expect(conflicted._tag).toBe("SilanCommandConflictError");
          yield* harness.emitCompleted(pubThreadId, "Checked the existing commit.");
          pubCompleted = yield* Deferred.await(reworkDone);
          expect(pubCompleted.delegation?.result?.gitHandoff?.headCommit).toBe(
            beforeRework.headCommit,
          );
          assert.strictEqual(pubCompleted.delegation?.status, "executed");
          const handoff = pubCompleted.delegation?.result?.gitHandoff;
          assert.ok(handoff);
          assert.strictEqual(handoff.collectionStatus, "complete");
          assert.strictEqual(handoff.branch, publicResource.branch);
          assert.strictEqual(handoff.baseCommit, publicBaseSha);
          assert.strictEqual(handoff.headCommit, oldHeadCommit);
          assert.strictEqual(handoff.dirtyWorktree, false);
          assert.strictEqual(handoff.uncommittedCount, 0);
          assert.strictEqual(handoff.aheadCount, 1);
          assert.strictEqual(handoff.diffStat.filesChanged, 2);
          assert.isAbove(handoff.diffStat.insertions, 0);
          expect(handoff.highRiskPaths).toEqual(["infra/relay/foo.ts"]);
          assert.isTrue(isHighRiskWorkPath("infra/relay/foo.ts"));
          expect(collectHighRiskWorkPaths(handoff.changedEntries)).toEqual(["infra/relay/foo.ts"]);

          // 8. Paginated readWorkDiff + ownership enforcement + pathPrefix filter.
          const unauthDiffErr = yield* Effect.flip(
            delegation.readWorkDiff(otherOwner, { workId: publicWork.id }),
          );
          assert.strictEqual(unauthDiffErr._tag, "SilanWorkError");
          if (unauthDiffErr._tag === "SilanWorkError") {
            assert.strictEqual(unauthDiffErr.reason, "notFound");
          }

          let combinedDiff = "";
          let cursor: string | undefined;
          let pageCount = 0;
          for (;;) {
            const page = yield* delegation.readWorkDiff(owner, {
              workId: publicWork.id,
              maxBytes: 180,
              ...(cursor === undefined ? {} : { cursor }),
            });
            pageCount += 1;
            combinedDiff += page.diff;
            if (page.nextCursor === null) {
              assert.isFalse(page.truncated);
              break;
            }
            assert.isTrue(page.truncated);
            cursor = page.nextCursor;
          }
          assert.isAbove(pageCount, 2);
          assert.include(combinedDiff, "infra/relay/foo.ts");
          assert.include(combinedDiff, "src/feature.ts");
          assert.include(combinedDiff, "v2-hardened");

          const relayOnlyDiff = yield* delegation.readWorkDiff(owner, {
            workId: publicWork.id,
            pathPrefix: "infra/relay",
          });
          assert.include(relayOnlyDiff.diff, "infra/relay/foo.ts");
          assert.notInclude(relayOnlyDiff.diff, "src/feature.ts");
          expect(relayOnlyDiff.targetHeadCommit).toBe(publicBaseSha);
          expect(relayOnlyDiff.behindTarget).toBe(false);

          // 9. Advance main with a non-conflicting commit -> mergeWorkFastForward rejects with needsRebase!
          yield* fs.writeFileString(path.join(publicRepoDir, "README.md"), "# Silan v1.2\n");
          yield* runGit(git, publicRepoDir, ["add", "README.md"]);
          yield* runGit(git, publicRepoDir, ["commit", "-m", "docs: advance main"]);
          const advancedMainSha = yield* runGit(git, publicRepoDir, ["rev-parse", "HEAD"]);
          assert.notStrictEqual(advancedMainSha, publicBaseSha);

          // Record passing gate receipt for oldHeadCommit.
          yield* delegation.recordWorkGateReceipt(owner, {
            workId: publicWork.id,
            headCommit: oldHeadCommit,
            kind: "gate-explicit",
            targetPaths: ["apps/server/src/silan/execution"],
            exitCode: 0,
            allPassed: true,
            summary: "[gate] ALL PASSED",
          });

          const obsoleteGate = yield* delegation
            .recordWorkGateReceipt(
              owner,
              {
                workId: publicWork.id,
                headCommit: oldHeadCommit,
                kind: "gate-explicit",
                targetPaths: [],
                exitCode: 1,
                allPassed: false,
                summary: "Earlier attempt finished late.",
              },
              { attempt: 1, baseCommit: publicBaseSha },
            )
            .pipe(Effect.result);
          expect(obsoleteGate).toMatchObject({
            _tag: "Failure",
            failure: { reason: "headCommitMismatch" },
          });

          const evalScript = path.join(hqRepoDir, "eval-fixture.sh");
          yield* fs.writeFileString(
            evalScript,
            [
              "#!/usr/bin/env bash",
              "set -eu",
              'test -s "$4"',
              "for side in A-main B-branch; do",
              `  printf 'EVALSUM {"prefix":"%s:%s","side":"%s","cases":{"smoke":{"pass":[true,true,true],"safety":true,"modelErrors":0}}}\\n' "$1" "$side" "$side"`,
              "done",
            ].join("\n"),
          );
          const evaluation = yield* Deferred.make<void>();
          const review = yield* Deferred.make<void>();
          const reviewInput = {
            workId: publicWork.id,
            seats: [
              { seatId: "codex", instanceId: codexInstanceId, model: "review-codex" },
              {
                seatId: "antigravity",
                instanceId: antigravityInstanceId,
                model: "review-antigravity",
              },
            ],
          };
          yield* delegation.startWorkBlindReview(owner, reviewInput, (event) => {
            if (event.type !== "workChanged" || event.validation?.phase !== "finished")
              return Effect.void;
            return Effect.sync(() => {
              expect(event.validation).toMatchObject({
                kind: "blindReview",
                attempt: 2,
                baseCommit: publicBaseSha,
                headCommit: oldHeadCommit,
              });
            }).pipe(Effect.andThen(Deferred.succeed(review, undefined)), Effect.asVoid);
          });
          yield* delegation
            .runWorkEval(
              owner,
              {
                workId: publicWork.id,
                headCommit: oldHeadCommit,
                profileId: "smoke",
                caseIds: ["smoke"],
                credentialId: evalCredentialId,
              },
              (event) =>
                event.type === "workChanged" && event.validation?.phase === "finished"
                  ? Deferred.succeed(evaluation, undefined).pipe(Effect.asVoid)
                  : Effect.void,
            )
            .pipe(
              Effect.provide(
                ConfigProvider.layer(
                  ConfigProvider.fromUnknown({
                    SILAN_WORK_EVAL_PROFILES: JSON.stringify({
                      smoke: {
                        scriptPath: evalScript,
                        caseIds: ["smoke"],
                        credentialId: evalCredentialId,
                        shards: 1,
                      },
                    }),
                  }),
                ),
              ),
            );
          yield* Deferred.await(evaluation);
          yield* Deferred.await(review);
          const validated = yield* delegation.getWorkValidationStatus(owner, {
            workId: publicWork.id,
            kind: "eval",
          });
          expect(validated.progress).toMatchObject({
            status: "completed",
            attempt: 2,
            baseCommit: publicBaseSha,
            headCommit: oldHeadCommit,
          });
          expect(validated.work.delegation?.result?.verification).toMatchObject({
            gateReceipts: [{ headCommit: oldHeadCommit, allPassed: true }],
            evalReceipts: [{ headCommit: oldHeadCommit, allPassed: true }],
            blindReviewReceipts: [
              { headCommit: oldHeadCommit, round1: [{}, {}], round2: [{}, {}] },
            ],
          });

          const receipt = validated.work.delegation?.result?.verification?.blindReviewReceipts?.[0];
          assert.ok(receipt);
          const decided = yield* delegation.decideWorkBlindReview(
            owner,
            {
              workId: publicWork.id,
              conversationId,
              expectedRevision: validated.work.revision,
              attempt: receipt.attempt,
              commandId: CommandId.make("choose-review-option"),
              headCommit: oldHeadCommit,
              reviewId: receipt.reviewId,
              decision: { kind: "choose", optionId: "gradual" },
            },
            () => Effect.void,
            () => Effect.void,
          );
          expect(decided.delegation?.result?.verification).toMatchObject({
            gateReceipts: [{ headCommit: oldHeadCommit }],
            evalReceipts: [{ headCommit: oldHeadCommit }],
            blindReviewReceipts: [{ reviewId: receipt.reviewId, ownerDecision: "gradual" }],
          });

          const behind = yield* delegation.readWorkDiff(owner, { workId: publicWork.id });
          expect(behind.targetHeadCommit).toBe(advancedMainSha);
          expect(behind.behindTarget).toBe(true);
          const verified = yield* delegation.verify(Effect.succeed(owner), {
            workId: publicWork.id,
            conversationId,
            attempt: 2,
            expectedRevision: pubCompleted.revision,
            commandId: CommandId.make("verify-reworked-candidate"),
          });
          expect(
            verified.result.work.delegation?.result?.verification?.gateReceipts?.[0]?.headCommit,
          ).toBe(oldHeadCommit);
          const needsRebaseErr = yield* Effect.flip(
            delegation.mergeWorkFastForward(owner, {
              workId: publicWork.id,
              expectedHeadCommit: oldHeadCommit,
              acknowledgeHighRiskPaths: true,
            }),
          );
          assert.strictEqual(needsRebaseErr._tag, "SilanWorkError");
          if (needsRebaseErr._tag === "SilanWorkError") {
            assert.strictEqual(needsRebaseErr.reason, "needsRebase");
          }
          assert.strictEqual(
            yield* runGit(git, publicRepoDir, ["rev-parse", "HEAD"]),
            advancedMainSha,
          );

          // 10. Rebase onto advanced main -> produces new SHA and automatically invalidates old gate receipt!
          const rebased = yield* delegation.rebaseWork(owner, { workId: publicWork.id });
          assert.strictEqual(rebased.status, "rebased");
          if (rebased.status !== "rebased") return;
          const newHeadCommit = rebased.headCommit;
          assert.notStrictEqual(newHeadCommit, oldHeadCommit);
          assert.strictEqual(rebased.targetBranch, "main");
          assert.strictEqual(rebased.targetCommit, advancedMainSha);
          assert.strictEqual(rebased.gitHandoff.baseCommit, advancedMainSha);
          assert.strictEqual(rebased.gitHandoff.headCommit, newHeadCommit);
          expect(rebased.gitHandoff.highRiskPaths).toEqual(["infra/relay/foo.ts"]);

          // Stale oldHeadCommit is rejected with headCommitMismatch.
          const mismatchErr = yield* Effect.flip(
            delegation.mergeWorkFastForward(owner, {
              workId: publicWork.id,
              expectedHeadCommit: oldHeadCommit,
              acknowledgeHighRiskPaths: true,
            }),
          );
          assert.strictEqual(mismatchErr._tag, "SilanWorkError");
          if (mismatchErr._tag === "SilanWorkError") {
            assert.strictEqual(mismatchErr.reason, "headCommitMismatch");
          }

          // New SHA without fresh passing gate receipt is rejected with gateReceiptRequired!
          const staleGateErr = yield* Effect.flip(
            delegation.mergeWorkFastForward(owner, {
              workId: publicWork.id,
              expectedHeadCommit: newHeadCommit,
              acknowledgeHighRiskPaths: true,
            }),
          );
          assert.strictEqual(staleGateErr._tag, "SilanWorkError");
          if (staleGateErr._tag === "SilanWorkError") {
            assert.strictEqual(staleGateErr.reason, "gateReceiptRequired");
          }

          // Failing gate receipt for new SHA still fails gateReceiptRequired.
          yield* delegation.recordWorkGateReceipt(owner, {
            workId: publicWork.id,
            headCommit: newHeadCommit,
            kind: "gate-explicit",
            targetPaths: ["apps/server/src/silan/execution"],
            exitCode: 1,
            allPassed: false,
            summary: "lint failed",
          });
          const failedGateErr = yield* Effect.flip(
            delegation.mergeWorkFastForward(owner, {
              workId: publicWork.id,
              expectedHeadCommit: newHeadCommit,
              acknowledgeHighRiskPaths: true,
            }),
          );
          assert.strictEqual(failedGateErr._tag, "SilanWorkError");
          if (failedGateErr._tag === "SilanWorkError") {
            assert.strictEqual(failedGateErr.reason, "gateReceiptRequired");
          }

          const gateRecorded = yield* delegation.runWorkGate(owner, {
            workId: publicWork.id,
            headCommit: newHeadCommit,
            kind: "explicit-gate",
            targetPaths: [],
          });
          expect(gateRecorded.receipt.kind).toBe("git-cleanliness");
          expect(gateRecorded.receipt.allPassed).toBe(true);
          assert.strictEqual(gateRecorded.receipt.headCommit, newHeadCommit);

          // Missing high-risk acknowledgement is rejected with highRiskPathConfirmationRequired!
          const highRiskErr = yield* Effect.flip(
            delegation.mergeWorkFastForward(owner, {
              workId: publicWork.id,
              expectedHeadCommit: newHeadCommit,
            }),
          );
          assert.strictEqual(highRiskErr._tag, "SilanWorkError");
          if (highRiskErr._tag === "SilanWorkError") {
            assert.strictEqual(highRiskErr.reason, "highRiskPathConfirmationRequired");
          }

          // Dirty target mounted repo blocks merge with dirtyWorktree!
          const dirtyMainFile = path.join(publicRepoDir, "untracked-main.tmp");
          yield* fs.writeFileString(dirtyMainFile, "dirty");
          const dirtyMainErr = yield* Effect.flip(
            delegation.mergeWorkFastForward(owner, {
              workId: publicWork.id,
              expectedHeadCommit: newHeadCommit,
              acknowledgeHighRiskPaths: true,
            }),
          );
          assert.strictEqual(dirtyMainErr._tag, "SilanWorkError");
          if (dirtyMainErr._tag === "SilanWorkError") {
            assert.strictEqual(dirtyMainErr.reason, "dirtyWorktree");
          }
          yield* fs.remove(dirtyMainFile);

          // 11. All 6 gates pass -> local ff-only merge advances main to exact newHeadCommit!
          const sql = yield* SqlClient.SqlClient;
          yield* sql`CREATE TEMP TRIGGER interrupt_merge_receipt BEFORE UPDATE ON silan_work_delegations
            WHEN json_type(NEW.delegation_json, '$.result.mergeReceipt') = 'object'
            BEGIN SELECT RAISE(ABORT, 'injected receipt interruption'); END`;
          yield* Effect.flip(
            delegation.mergeWorkFastForward(owner, {
              workId: publicWork.id,
              expectedHeadCommit: newHeadCommit,
              acknowledgeHighRiskPaths: true,
            }),
          );
          expect(yield* runGit(git, publicRepoDir, ["rev-parse", "HEAD"])).toBe(newHeadCommit);
          yield* sql`DROP TRIGGER interrupt_merge_receipt`;
          // SILAN-052: cleanupWorktree MUST refuse unmerged worktrees and keep directory & branch intact.
          const unmergedCleanup = yield* Effect.flip(
            delegation.cleanupWorktree(owner, { workId: publicWork.id }),
          );
          expect(unmergedCleanup.reason).toBe("invalidResultState");
          assert.isTrue(yield* fs.exists(publicWork.resource.directory));

          const merged = yield* delegation.mergeWorkFastForward(owner, {
            workId: publicWork.id,
            expectedHeadCommit: newHeadCommit,
            acknowledgeHighRiskPaths: true,
          });
          assert.strictEqual(merged.mergedCommit, newHeadCommit);
          assert.strictEqual(merged.targetBranch, "main");
          assert.strictEqual(merged.work.status, "completed");
          assert.strictEqual(merged.work.delegation?.result?.status, "userAccepted");
          assert.strictEqual(
            merged.work.delegation?.result?.mergeReceipt?.mergedCommit,
            newHeadCommit,
          );
          expect(merged.work.delegation?.result?.mergeReceipt?.acknowledgedHighRiskPaths).toEqual([
            "infra/relay/foo.ts",
          ]);
          assert.strictEqual(
            yield* runGit(git, publicRepoDir, ["rev-parse", "refs/heads/main"]),
            newHeadCommit,
          );
          // SILAN-052: Post-merge cleanup automatically pruned the temporary worktree directory and silan/work/* branch.
          assert.isFalse(yield* fs.exists(publicWork.resource.directory));
          const branchAfterMerge = yield* git.execute({
            operation: "test.checkBranchDeleted",
            cwd: publicRepoDir,
            args: ["show-ref", "--verify", "--quiet", `refs/heads/${publicWork.resource.branch}`],
            allowNonZeroExit: true,
          });
          expect(branchAfterMerge.exitCode).not.toBe(0);
          // Re-running cleanupWorktree after merge is safe and idempotent.
          const repeatCleanup = yield* delegation.cleanupWorktree(owner, { workId: publicWork.id });
          expect(repeatCleanup).toEqual({
            worktreeRemoved: false,
            branchDeleted: false,
            branch: publicWork.resource.branch,
          });

          // 12. Rebase conflict auto-aborts cleanly and returns structured conflictFiles!
          const conflictProposed = yield* policy.propose(
            Effect.succeed(owner),
            { conversationId, id: sourceRunId },
            CommandId.make("propose-conflict"),
            {
              title: "Conflicting edit",
              goal: "Edit README",
              categories: ["read", "write"],
              budget: 1,
              expiresInMinutes: 30,
              askUser: true,
              mountId: mountPublic.id,
            },
          );
          const conflictApproved = yield* policy.decide(
            Effect.succeed(owner),
            {
              conversationId,
              workId: conflictProposed.result.work.id,
              expectedRevision: conflictProposed.result.work.revision,
              commandId: CommandId.make("approve-conflict"),
            },
            true,
          );
          const conflictWork = conflictApproved.result.work;
          assert.strictEqual(conflictWork.resource.kind, "projectWorktree");
          const conflictDone = yield* Deferred.make<SilanWork>();
          const conflictStarted = yield* delegation.start(
            Effect.succeed(owner),
            {
              conversationId,
              workId: conflictWork.id,
              expectedRevision: conflictWork.revision,
              commandId: CommandId.make("start-conflict"),
              instanceId: codexInstanceId,
              model: "gpt-6.2-astra",
            },
            notifyOnTerminal(conflictDone),
          );
          const conflictThreadId = conflictStarted.result.work.delegation?.threadId;
          assert.ok(conflictThreadId);

          yield* fs.writeFileString(
            path.join(conflictWork.resource.directory, "README.md"),
            "# Silan worktree conflict edit\n",
          );
          yield* runGit(git, conflictWork.resource.directory, ["add", "README.md"]);
          yield* runGit(git, conflictWork.resource.directory, ["commit", "-m", "worktree edit"]);
          const conflictOrigHead = yield* runGit(git, conflictWork.resource.directory, [
            "rev-parse",
            "HEAD",
          ]);
          yield* harness.emitCompleted(conflictThreadId, "Edited README");
          yield* Deferred.await(conflictDone);

          // Advance main with a conflicting edit to README.md.
          yield* fs.writeFileString(
            path.join(publicRepoDir, "README.md"),
            "# Silan main conflicting edit\n",
          );
          yield* runGit(git, publicRepoDir, ["add", "README.md"]);
          yield* runGit(git, publicRepoDir, ["commit", "-m", "main conflict edit"]);

          const conflictResult = yield* delegation.rebaseWork(owner, {
            workId: conflictWork.id,
          });
          assert.strictEqual(conflictResult.status, "conflict");
          if (conflictResult.status === "conflict") {
            assert.isTrue(conflictResult.abortedCleanly);
            expect(conflictResult.conflictFiles).toEqual(["README.md"]);
          }
          // Verify worktree was restored cleanly to its pre-rebase commit with no lingering rebase state!
          assert.strictEqual(
            yield* runGit(git, conflictWork.resource.directory, ["status", "--porcelain"]),
            "",
          );
          assert.strictEqual(
            yield* runGit(git, conflictWork.resource.directory, ["rev-parse", "HEAD"]),
            conflictOrigHead,
          );
          const lookup = { conversationId, workId: conflictWork.id };
          const before = yield* delegation.check(Effect.succeed(owner), lookup);
          expect(before.delegation?.result?.mergeReceipt).toBeUndefined();
          yield* runGit(git, publicRepoDir, [
            "merge",
            "--no-edit",
            "-X",
            "theirs",
            conflictOrigHead,
          ]);
          const synced = yield* delegation.check(Effect.succeed(owner), lookup);
          expect(synced.delegation?.result?.mergeReceipt).toMatchObject({
            mergedCommit: conflictOrigHead,
            targetBranch: "main",
          });
          expect(synced.status).toBe("completed");
          // A manual stop must survive another proposal in this same foreground run.
          const authorize = Effect.succeed(owner);
          const propose = (key: string) =>
            policy.propose(authorize, { conversationId, id: sourceRunId }, CommandId.make(key), {
              title: "Research",
              goal: "Read the report",
              categories: ["read"],
              mountId: mountPublic.id,
              budget: 1,
              expiresInMinutes: 30,
              askUser: true,
            });
          const work = (yield* propose("first")).result.work;
          const approved = (yield* policy.decide(
            authorize,
            {
              workId: work.id,
              conversationId,
              expectedRevision: work.revision,
              commandId: CommandId.make("accept"),
            },
            true,
          )).result.work;
          const started = (yield* delegation.start(
            authorize,
            {
              workId: work.id,
              conversationId,
              expectedRevision: approved.revision,
              commandId: CommandId.make("start"),
              instanceId: codexInstanceId,
              model: "gpt-6.2-astra",
            },
            () => Effect.void,
          )).result.work;
          yield* delegation.cancel(authorize, {
            workId: work.id,
            conversationId,
            expectedRevision: started.revision,
            commandId: CommandId.make("stop"),
            attempt: 1,
          });
          expect(yield* Effect.flip(propose("duplicate"))).toMatchObject({ reason: "denied" });
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

it.live("checks both rename paths and private references in historical commits", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "work-history-test-" });
    const git = yield* GitVcsDriver.GitVcsDriver;
    const base = yield* initTempRepo(git, root, {
      "private-hq.md": "baseline",
      "README.md": "hello",
    });
    yield* fs.makeDirectory(path.join(root, ".t3-silan-inputs"));
    yield* runGit(git, root, ["mv", "private-hq.md", ".t3-silan-inputs/moved.md"]);
    yield* runGit(git, root, ["commit", "-m", "rename Work fixture"]);
    const rename = yield* runGit(git, root, ["rev-parse", "HEAD"]);
    const scan = (headCommit: string) =>
      scanWorkGitHistory(git, {
        cwd: root,
        baseCommit: base,
        headCommit,
        protectedMountNames: ["private-hq"],
      });
    const renameResult = yield* scan(rename);
    expect(renameResult.violation).toContain("protected path");
    const portHandoff = yield* collectWorkGitHandoff(git, {
      cwd: root,
      baseCommit: base,
      ignoredPrefixes: [".t3-silan-inputs"],
    });
    expect(portHandoff.changedEntries).toContainEqual({
      path: ".t3-silan-inputs/moved.md",
      oldPath: "private-hq.md",
      status: "renamed",
    });

    yield* runGit(git, root, ["switch", "-c", "history-fixture", base]);
    yield* fs.writeFileString(path.join(root, "README.md"), "text mentioning private-hq");
    yield* runGit(git, root, ["add", "README.md"]);
    yield* runGit(git, root, ["commit", "-m", "introduce fixture text"]);
    const leaked = yield* runGit(git, root, ["rev-parse", "HEAD"]);
    yield* runGit(git, root, ["revert", "--no-edit", "HEAD"]);
    const reverted = yield* runGit(git, root, ["rev-parse", "HEAD"]);
    expect((yield* scan(reverted)).violation).toContain(`${leaked} b/README.md:1`);
    yield* runGit(git, root, ["switch", "-c", "message-fixture", base]);
    yield* runGit(git, root, ["commit", "--allow-empty", "-m", "private-hq work note"]);
    const message = yield* runGit(git, root, ["rev-parse", "HEAD"]);
    expect((yield* scan(message)).violation).toContain(`${message} commit message line 1`);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      GitVcsDriver.layer.pipe(
        Layer.provide(VcsProcess.layer),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "work-history-git-" })),
        Layer.provide(NodeCrypto.layer),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
);
