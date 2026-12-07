import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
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
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  type Project,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import { SilanConversationId } from "@t3tools/contracts/silan/domain";
import type {
  SilanModelRequest,
  SilanModelStreamEvent,
  SilanModelToolCall,
} from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import { emptyProjection } from "../../orchestration-v2/ProjectionStore.ts";
import { layerFromAdapters } from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as SilanSpaces from "../foundation/SilanSpaces.ts";
import * as SilanStore from "../foundation/SilanStore.ts";
import * as Silan from "../layer.ts";
import { SilanModelDriver, type SilanModelBinding } from "../model/SilanModelDriver.ts";
import { SilanRuntime } from "./SilanRuntime.ts";
import { SilanService } from "./SilanService.ts";
import { isToolAllowedForActor, selectSilanTools } from "./SilanTools.ts";

const owner: AuthenticatedSession = {
  sessionId: AuthSessionId.make("iteration-owner"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};
const codex = ProviderInstanceId.make("codex");
const reviewer = ProviderInstanceId.make("fixture-reviewer");
const model = "fixture-model";
const environmentId = EnvironmentId.make("silan-iteration");
const conversationId = SilanConversationId.make("iteration");
const gitLayer = GitVcsDriver.layer.pipe(Layer.provide(VcsProcess.layer));
const bootstrapGitLayer = gitLayer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "silan-iteration-git-" })),
  Layer.provide(NodeCrypto.layer),
  Layer.provideMerge(NodeServices.layer),
);
const decodeToolResult = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

const executeGit = Effect.fn("SilanSelfIterationTest.git")(function* (
  dir: string,
  ...args: string[]
) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const { stdout } = yield* git.execute({ operation: "test.iteration.git", cwd: dir, args });
  return stdout.trim();
});

const commitFile = Effect.fn("SilanSelfIterationTest.commitFile")(function* (
  dir: string,
  file: string,
  contents: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.writeFileString(path.join(dir, file), contents);
  yield* executeGit(dir, "add", "--", file);
  yield* executeGit(dir, "commit", "-m", `Update ${file}`);
  return yield* executeGit(dir, "rev-parse", "HEAD");
});

const registerOwner = Effect.fn("SilanSelfIterationTest.registerOwner")(function* () {
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const issuedAt = yield* DateTime.now;
  yield* sessions.create({
    ...owner,
    scopes: [...owner.scopes],
    issuedAt,
    expiresAt: DateTime.add(issuedAt, { hours: 1 }),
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

function provider(): ServerProvider {
  return {
    instanceId: codex,
    driver: ProviderDriverKind.make("codex"),
    displayName: "Fixture",
    availability: "available",
    status: "ready",
    installed: true,
    enabled: true,
    version: null,
    checkedAt: "2026-12-07T00:00:00.000Z",
    auth: { status: "authenticated" },
    models: [
      {
        slug: model,
        name: model,
        isCustom: false,
        isDefault: true,
        capabilities: {
          optionDescriptors: [
            {
              id: "reasoningEffort",
              label: "Reasoning",
              type: "select",
              options: [
                { id: "low", label: "Low" },
                { id: "high", label: "High" },
              ],
            },
          ],
        },
      },
    ],
    slashCommands: [],
    skills: [],
  };
}

const toolCall = (
  name: string,
  args: SilanModelToolCall["arguments"],
  index = 0,
): SilanModelStreamEvent => ({
  type: "toolCallCompleted",
  index,
  toolCallId: `${name}-${index}`,
  toolName: name,
  arguments: args,
});

const makeModelFixture = Effect.fn("SilanSelfIterationTest.modelFixture")(function* () {
  const requests = yield* Queue.unbounded<{
    request: SilanModelRequest;
    respond: Deferred.Deferred<ReadonlyArray<SilanModelStreamEvent>>;
  }>();
  const stream: SilanModelBinding["stream"] = (request) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const respond = yield* Deferred.make<ReadonlyArray<SilanModelStreamEvent>>();
        yield* Queue.offer(requests, { request, respond });
        return Stream.fromIterable(yield* Deferred.await(respond));
      }),
    );
  const blindReviewTurns: string[] = [];
  const layer = Layer.succeed(SilanModelDriver, {
    binding: Effect.succeed({ selection: { instanceId: codex, model }, stream }),
    bindConnection: (instanceId) =>
      Effect.succeed({
        selection: { instanceId, model },
        stream: (request) => {
          const roundTwo = request.messages.some(
            (message) => message.content?.includes('"peers"') === true,
          );
          const results = request.messages.filter((message) => message.role === "tool");
          if (results.length === 0) {
            blindReviewTurns.push(`${instanceId}:${roundTwo ? 2 : 1}`);
            return Stream.make(toolCall("readCandidateDiff", { path: "feature.txt" }));
          }
          expect(results[0]?.content).toContain("+first draft");
          return Stream.make({
            type: "textDelta",
            text: JSON.stringify({
              summary: "Reviewed the pinned patch",
              findings:
                !roundTwo && instanceId === codex
                  ? [
                      {
                        severity: "blocking",
                        file: "feature.txt",
                        lineStart: 1,
                        lineEnd: 1,
                        claim: "The feature is still a draft",
                        evidence: "first draft",
                      },
                    ]
                  : [],
              critiques:
                roundTwo && instanceId === reviewer
                  ? [
                      {
                        findingId: "1:engineer:1",
                        stance: "agree",
                        evidence: "feature.txt:1 says first draft",
                      },
                    ]
                  : [],
            }),
          });
        },
      }),
  });

  const next = Effect.fn("SilanSelfIterationTest.modelRequest")(function* (event?: string) {
    const pending = yield* Queue.take(requests);
    if (event !== undefined) {
      expect(
        pending.request.messages.some(
          (message) =>
            message.role === "system" &&
            typeof message.content === "string" &&
            message.content.includes("coordinatorHandoff") &&
            message.content.includes(event),
        ),
      ).toBe(true);
    }
    return pending;
  });
  const started: SilanModelStreamEvent = { type: "responseStarted", model };
  const answer = (pending: Effect.Success<ReturnType<typeof next>>) =>
    Deferred.succeed(pending.respond, [
      started,
      { type: "textDelta", text: "Status checked." },
      { type: "completed", finishReason: "stop" },
    ]);
  const call = Effect.fn("SilanSelfIterationTest.callTool")(function* (
    pending: Effect.Success<ReturnType<typeof next>>,
    name: string,
    args: SilanModelToolCall["arguments"],
  ) {
    yield* Deferred.succeed(pending.respond, [
      started,
      toolCall(name, args),
      { type: "completed", finishReason: "tool_calls" },
    ]);
    const following = yield* next();
    const response = following.request.messages.at(-1);
    assert.equal(response?.role, "tool");
    assert.ok(response && typeof response.content === "string" && response.content.length > 0);
    return { following, body: decodeToolResult(response.content) };
  });
  return { layer, call, next, answer, blindReviewTurns };
});

function makeExecutionFixture(projects: ReadonlyArray<Project>) {
  const launches: ThreadLaunchService.ThreadLaunchInput[] = [];
  const states = new Map<
    ThreadId,
    {
      projection: OrchestrationV2ThreadProjection;
      queue: Queue.Queue<OrchestrationV2StoredEvent>;
    }
  >();
  let providerSequence = 0;
  const layer = Layer.mergeAll(
    layerFromAdapters([
      {
        instanceId: codex,
        driver: ProviderDriverKind.make("codex"),
        getCapabilities: () => Effect.die("Unexpected provider session"),
        planSelectionTransition: () => Effect.die("Unexpected selection transition"),
        openSession: () => Effect.die("Unexpected provider session"),
      },
    ]),
    Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([provider()]) }),
    Layer.mock(ProjectService.ProjectService)({
      snapshot: Effect.succeed({ projects: [...projects], updatedAt: "2026-12-07T00:00:00.000Z" }),
      getById: (id) =>
        Effect.succeed(Option.fromNullishOr(projects.find((project) => project.id === id))),
    }),
    Layer.mock(ThreadLaunchService.ThreadLaunchService)({
      launch: Effect.fn("SilanSelfIterationTest.launch")(function* (input) {
        launches.push(input);
        const threadId = input.threadId;
        assert.ok(threadId);
        const previous = states.get(threadId);
        const now = yield* DateTime.now;
        const ordinal = (previous?.projection.runs.length ?? 0) + 1;
        const runId = RunId.make(`run-${threadId}-${ordinal}`);
        const run: OrchestrationV2Run = {
          id: runId,
          threadId,
          ordinal,
          modelSelection: input.modelSelection,
          providerInstanceId: input.modelSelection.instanceId,
          providerThreadId: null,
          status: "running",
          activeAttemptId: null,
          userMessageId: input.initialMessage?.messageId ?? MessageId.make(`message-${runId}`),
          rootNodeId: NodeId.make(`node-${runId}`),
          checkpointId: null,
          contextHandoffId: null,
          requestedAt: now,
          startedAt: now,
          completedAt: null,
        };
        const base =
          previous?.projection ??
          emptyProjection({
            id: EventId.make(`create-${threadId}`),
            type: "thread.created",
            threadId,
            occurredAt: now,
            payload: {
              id: threadId,
              projectId: input.projectId,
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
              lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            },
          });
        const projection = { ...base, runs: [...base.runs, run] };
        states.set(threadId, {
          projection,
          queue: previous?.queue ?? (yield* Queue.unbounded<OrchestrationV2StoredEvent>()),
        });
        return { threadId, projection, resumed: previous !== undefined };
      }),
    }),
    Layer.mock(Orchestrator.OrchestratorV2)({
      getThreadRecords: (threadId) =>
        Effect.sync(() => {
          const state = states.get(threadId);
          assert.ok(state);
          return state.projection;
        }),
      streamStoredEventsFrom: (filter) =>
        Stream.suspend(() => {
          const threadId = filter?.threadId;
          assert.ok(threadId);
          const state = states.get(threadId);
          assert.ok(state);
          return Stream.fromQueue(state.queue);
        }),
    }),
  );
  const complete = Effect.fn("SilanSelfIterationTest.complete")(function* (threadId: ThreadId) {
    const state = states.get(threadId);
    const run = state?.projection.runs.at(-1);
    assert.ok(state && run);
    const now = yield* DateTime.now;
    const done = { ...run, status: "completed" as const, completedAt: now };
    state.projection = { ...state.projection, runs: [...state.projection.runs.slice(0, -1), done] };
    providerSequence += 1;
    yield* Queue.offer(state.queue, {
      sequence: providerSequence,
      commandId: null,
      event: {
        id: EventId.make(`complete-${run.id}`),
        type: "run.updated",
        threadId,
        runId: run.id,
        occurredAt: now,
        payload: done,
      },
    });
  });
  return { layer, launches, complete };
}

const initialize = Effect.fn("SilanSelfIterationTest.initialize")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  root: string,
) {
  const repo = path.join(root, "app");
  const specs = path.join(root, "specifications");
  for (const directory of [repo, specs]) {
    yield* fs.makeDirectory(directory);
    yield* executeGit(directory, "init", "-b", "main");
    yield* executeGit(directory, "config", "user.name", "Silan Test");
    yield* executeGit(directory, "config", "user.email", "test@example.invalid");
  }
  yield* commitFile(specs, "spec.md", "Replace the draft with the finished feature.\n");
  yield* fs.writeFileString(path.join(repo, "feature.txt"), "original\n");
  yield* fs.writeFileString(path.join(repo, "secondary.txt"), "original secondary\n");
  yield* fs.writeFileString(
    path.join(repo, "silan.json"),
    JSON.stringify({
      workGateProfiles: { default: { scriptPath: "gate.sh" } },
    }),
  );
  const base = yield* commitFile(
    repo,
    "gate.sh",
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      'for file in "$@"; do test -s "$file"; done',
      "echo '[gate] ALL PASSED'",
      "",
    ].join("\n"),
  );
  yield* executeGit(repo, "add", ".");
  yield* executeGit(repo, "commit", "--amend", "--no-edit");
  const head = yield* executeGit(repo, "rev-parse", "HEAD");
  expect(head).not.toBe(base);
  const projects: ReadonlyArray<Project> = [repo, specs].map((workspaceRoot, index) => ({
    id: ProjectId.make(`iteration-${index}`),
    title: path.basename(workspaceRoot),
    workspaceRoot,
    scripts: [],
    defaultModelSelection: null,
    deletedAt: null,
    createdAt: "2026-12-07T00:00:00.000Z",
    updatedAt: "2026-12-07T00:00:00.000Z",
  }));
  return { repo, base: head, projects };
});

const toolNames = (request: SilanModelRequest) => request.tools?.map(({ name }) => name) ?? [];
const followUps = [
  "checkWork",
  "readWorkDiff",
  "steerWork",
  "requestWorkRework",
  "runWorkGate",
  "runWorkEval",
  "startWorkBlindReview",
  "rebaseWork",
  "proposeWorkMerge",
];

it.effect("discloses Work follow-ups to the coordinator only when the conversation has Work", () =>
  Effect.sync(() => {
    const state = { hasMaterials: false, hasCompactedResults: false, hasEditableNote: true };
    const names = (hasConversationWork: boolean) =>
      selectSilanTools({ ...state, hasConversationWork, hasWorkCapability: true }).map(
        ({ name }) => name,
      );
    expect(names(false)).toContain("proposeWork");
    for (const name of followUps) {
      expect(names(false)).not.toContain(name);
      expect(names(true)).toContain(name);
      expect(isToolAllowedForActor(name, { kind: "bot", canWriteNotes: true })).toBe(false);
    }
    expect(isToolAllowedForActor("proposeWork", { kind: "bot", canWriteNotes: true })).toBe(false);
    expect(names(true)).not.toContain("mergeWorkFastForward");
  }),
);

it.live(
  "continues completed Work through blind review, rework, gates, rebase and client merge",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "silan-iteration-loop-" });
      const { repo, base, projects } = yield* initialize(fs, path, root);
      const execution = makeExecutionFixture(projects);
      const coordinator = yield* makeModelFixture();
      const layer = Silan.layerServicesWithDelegation.pipe(
        Layer.provide(coordinator.layer),
        Layer.provide(execution.layer),
        Layer.provide(gitLayer),
        Layer.provide(
          Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
            getEnvironmentId: Effect.succeed(environmentId),
          }),
        ),
        Layer.provide(NodeCrypto.layer),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provide(ServerConfig.layerTest(repo, path.join(root, "state"))),
        Layer.provideMerge(NodeServices.layer),
      );

      yield* Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService;
        const runtime = yield* SilanRuntime;
        const spaces = yield* SilanSpaces.SilanSpaces;
        const store = yield* SilanStore.SilanStore;
        const authorize = store.resolveOwnerPrincipal(owner);
        const sql = yield* SqlClient.SqlClient;
        const {
          result: { space },
        } = yield* spaces.mutate(
          authorize,
          {
            commandId: CommandId.make("space"),
            change: {
              action: "create",
              title: "Iteration",
              goal: "Iterate on the repository.",
            },
          },
          "client",
        );
        const [app, specs] = yield* Effect.forEach(projects, (project) =>
          spaces
            .mutateMount(authorize, {
              commandId: CommandId.make(`mount-${project.id}`),
              change: {
                action: "attachProject",
                spaceId: space.id,
                projectId: project.id,
                label: project.title,
              },
            })
            .pipe(Effect.map(({ result }) => result.mount)),
        );
        assert.ok(app && specs);
        const { conversation } = yield* service.createConversation(owner, {
          commandId: CommandId.make("conversation"),
          conversationId,
          spaceId: space.id,
          title: "Self iteration",
          initialMessage: { content: "Plan the change." },
        });
        yield* service.appendUserMessage(owner, {
          commandId: CommandId.make("ask"),
          conversationId,
          expectedRevision: conversation.revision,
          content: "Propose the feature and a separate secondary change.",
          runRequest: { materials: [] },
        });

        const prepare = yield* runtime.drain("foreground").pipe(Effect.forkScoped);
        const initial = yield* coordinator.next();
        expect(toolNames(initial.request)).toContain("proposeWork");
        expect(toolNames(initial.request)).not.toContain("readWorkDiff");
        const proposal = {
          goal: "Implement the approved specification.",
          askUser: true,
          approvalReason: "Review the repository scope.",
          categories: ["read", "write"],
          budget: 2,
          expiresInMinutes: 30,
          mountId: app.id,
          baseRef: "main",
          options: { reasoningEffort: "high" },
        };
        const firstProposal = yield* coordinator.call(initial, "proposeWork", {
          ...proposal,
          title: "Feature",
          specMaterials: [{ mountId: specs.id, revision: specs.revision, relativePath: "spec.md" }],
          acceptance: [
            { description: "Feature exists", check: { kind: "fileExists", path: "feature.txt" } },
          ],
        });
        expect(firstProposal.body).toMatchObject({ status: "proposed" });
        const secondProposal = yield* coordinator.call(firstProposal.following, "proposeWork", {
          ...proposal,
          title: "Secondary",
          acceptance: [
            {
              description: "Secondary exists",
              check: { kind: "fileExists", path: "secondary.txt" },
            },
          ],
        });
        expect(secondProposal.body).toMatchObject({ status: "proposed" });
        yield* coordinator.answer(secondProposal.following);
        yield* Fiber.join(prepare);

        const list = service.listWork(owner, { conversationId });
        const proposed = (yield* list).works;
        const first = proposed.find(({ title }) => title === "Feature");
        const second = proposed.find(({ title }) => title === "Secondary");
        assert.ok(first && second);
        expect(first.inputs).toHaveLength(1);
        const approve = (work: SilanWork) =>
          service.approveWork(owner, {
            commandId: CommandId.make(`approve-${work.id}`),
            workId: work.id,
            conversationId,
            expectedRevision: work.revision,
            instanceId: codex,
            model,
          });
        const firstStart = yield* approve(first);
        expect(firstStart.startStatus).toBe("started");
        assert.ok(firstStart.work.delegation?.runId);
        assert.ok(firstStart.work.resource.kind === "projectWorktree");
        const firstDir = firstStart.work.resource.directory;
        const firstThread = firstStart.work.delegation.threadId;
        const branch = firstStart.work.resource.branch;
        expect(firstStart.work.resource.baseCommit).toBe(base);
        expect(execution.launches[0]?.modelSelection.options).toEqual([
          { id: "reasoningEffort", value: "high" },
        ]);
        yield* runtime.work("foreground").pipe(Effect.forkScoped);

        const originalHead = yield* commitFile(firstDir, "feature.txt", "first draft\n");
        yield* execution.complete(firstThread);
        const wake = yield* coordinator.next("work_completed");
        expect(toolNames(wake.request)).toEqual(expect.arrayContaining(followUps));
        const feature = { workId: first.id };
        const checked = yield* coordinator.call(wake, "checkWork", feature);
        expect(checked.body).toMatchObject({
          works: [
            {
              gitHandoff: {
                branch,
                baseCommit: base,
                headCommit: originalHead,
                targetHeadCommit: base,
                behindTarget: false,
                dirty: false,
                diffStat: { filesChanged: 1 },
              },
              activeActivity: null,
            },
          ],
        });
        const patch = yield* coordinator.call(checked.following, "readWorkDiff", {
          ...feature,
          attempt: 1,
          pathPrefix: "feature.txt",
          maxBytes: 64,
        });
        expect(patch.body).toMatchObject({
          baseCommit: base,
          headCommit: originalHead,
          behindTarget: false,
          changedFiles: [{ path: "feature.txt", status: "modified" }],
          nextCursor: expect.any(String),
        });
        const nextCursor = patch.body.nextCursor;
        assert.ok(typeof nextCursor === "string");
        const rest = yield* coordinator.call(patch.following, "readWorkDiff", {
          ...feature,
          attempt: 1,
          pathPrefix: "feature.txt",
          cursor: nextCursor,
        });
        expect(rest.body.diff).toEqual(expect.stringContaining("@@ -1 +1 @@"));
        expect(rest.body.diff).toEqual(expect.stringContaining("+first draft"));
        const review = yield* coordinator.call(rest.following, "startWorkBlindReview", {
          ...feature,
          seats: [
            { seatId: "engineer", instanceId: codex, model },
            { seatId: "reviewer", instanceId: reviewer, model },
          ],
        });
        expect(review.body).toMatchObject({ progress: { status: "running" } });
        yield* coordinator.answer(review.following);

        const reviewed = yield* coordinator.call(
          yield* coordinator.next("work_blind_review_finished"),
          "checkWork",
          feature,
        );
        expect(coordinator.blindReviewTurns.toSorted()).toEqual([
          "codex:1",
          "codex:2",
          "fixture-reviewer:1",
          "fixture-reviewer:2",
        ]);
        expect(reviewed.body).toMatchObject({
          works: [
            {
              blindReview: {
                stale: false,
                receipt: { headCommit: originalHead, verdict: "changes_requested" },
              },
            },
          ],
        });
        const reworked = yield* coordinator.call(reviewed.following, "requestWorkRework", {
          ...feature,
          instructions: "Replace the draft with the finished feature.",
          expectedHeadCommit: originalHead,
        });
        expect(reworked.body).toMatchObject({ attempt: 2, threadId: firstThread, branch });
        expect(execution.launches[1]).toMatchObject({
          threadId: firstThread,
          reuseExistingThread: true,
          workspaceStrategy: { type: "existing_worktree", worktreePath: firstDir },
        });
        yield* coordinator.answer(reworked.following);

        const fixedHead = yield* commitFile(firstDir, "feature.txt", "finished feature\n");
        expect(fixedHead).not.toBe(originalHead);
        yield* execution.complete(firstThread);
        const afterRework = yield* coordinator.call(
          yield* coordinator.next("work_completed"),
          "checkWork",
          feature,
        );
        expect(afterRework.body).toMatchObject({
          works: [
            {
              gitHandoff: { branch, headCommit: fixedHead },
              blindReview: { stale: true, receipt: { headCommit: originalHead } },
            },
          ],
        });

        const unsafe = yield* coordinator.call(afterRework.following, "runWorkGate", {
          ...feature,
          scriptPath: "/tmp/untrusted-gate.sh",
        });
        expect(unsafe.body).toEqual({ error: "invalidArguments" });
        const gate = yield* coordinator.call(unsafe.following, "runWorkGate", {
          ...feature,
          targetPaths: ["feature.txt"],
        });
        expect(gate.body).toMatchObject({ progress: { status: "running" } });
        yield* coordinator.answer(gate.following);
        const gated = yield* coordinator.call(
          yield* coordinator.next("work_gate_finished"),
          "checkWork",
          feature,
        );
        expect(gated.body).toMatchObject({
          works: [
            {
              gate: { stale: false, receipt: { headCommit: fixedHead, allPassed: true } },
            },
          ],
        });
        const mergeFirst = yield* coordinator.call(gated.following, "proposeWorkMerge", {
          ...feature,
          expectedHeadCommit: fixedHead,
          summary: "Feature corrected and gated.",
        });
        expect(mergeFirst.body).toMatchObject({
          status: "awaitingClientConfirmation",
          headCommit: fixedHead,
          targetHeadCommit: base,
        });
        expect(yield* executeGit(repo, "rev-parse", "main")).toBe(base);

        const secondStart = yield* approve(second);
        expect(secondStart.startStatus).toBe("started");
        assert.ok(secondStart.work.delegation?.runId);
        const secondThread = secondStart.work.delegation.threadId;
        const secondDir = secondStart.work.resource.directory;
        yield* executeGit(secondDir, "merge", "--ff-only", fixedHead);
        const secondHead = yield* commitFile(secondDir, "secondary.txt", "finished secondary\n");
        const secondWork = { workId: second.id };

        const firstMerge = yield* service.mergeWorkFastForward(owner, {
          ...feature,
          expectedHeadCommit: fixedHead,
        });
        expect(firstMerge.mergedCommit).toBe(fixedHead);
        yield* coordinator.answer(mergeFirst.following);
        yield* coordinator.answer(yield* coordinator.next("work_completed"));
        yield* execution.complete(secondThread);
        const behind = yield* coordinator.call(
          yield* coordinator.next("work_completed"),
          "checkWork",
          secondWork,
        );
        expect(behind.body).toMatchObject({
          works: [
            {
              gitHandoff: {
                baseCommit: base,
                headCommit: secondHead,
                targetHeadCommit: fixedHead,
                behindTarget: true,
              },
            },
          ],
        });
        const beforeRebase = yield* coordinator.call(behind.following, "runWorkGate", {
          ...secondWork,
          profileId: "default",
          targetPaths: ["secondary.txt"],
        });
        expect(beforeRebase.body).toMatchObject({ progress: { status: "running" } });
        yield* coordinator.answer(beforeRebase.following);
        const oldGate = yield* coordinator.next("work_gate_finished");
        const rejected = yield* coordinator.call(oldGate, "proposeWorkMerge", {
          ...secondWork,
          expectedHeadCommit: secondHead,
        });
        expect(rejected.body).toEqual({ error: "needsRebase" });
        const rebased = yield* coordinator.call(rejected.following, "rebaseWork", secondWork);
        expect(rebased.body).toMatchObject({
          status: "rebased",
          previousHeadCommit: secondHead,
          targetCommit: fixedHead,
        });
        const newHead = rebased.body.headCommit;
        assert.ok(typeof newHead === "string");
        expect(newHead).toBe(secondHead);
        const afterRebase = yield* coordinator.call(rebased.following, "checkWork", secondWork);
        expect(afterRebase.body).toMatchObject({
          works: [
            {
              gitHandoff: {
                baseCommit: fixedHead,
                headCommit: newHead,
                targetHeadCommit: fixedHead,
                behindTarget: false,
              },
              gate: {
                stale: true,
                receipt: { baseCommit: base, headCommit: secondHead, allPassed: true },
              },
            },
          ],
        });
        const noReceipt = yield* coordinator.call(afterRebase.following, "proposeWorkMerge", {
          ...secondWork,
          expectedHeadCommit: newHead,
        });
        expect(noReceipt.body).toEqual({ error: "gateReceiptRequired" });
        const regate = yield* coordinator.call(noReceipt.following, "runWorkGate", {
          ...secondWork,
          targetPaths: ["secondary.txt"],
        });
        expect(regate.body).toMatchObject({ progress: { status: "running" } });
        yield* coordinator.answer(regate.following);
        const mergeSecond = yield* coordinator.call(
          yield* coordinator.next("work_gate_finished"),
          "proposeWorkMerge",
          { ...secondWork, expectedHeadCommit: newHead },
        );
        expect(mergeSecond.body).toMatchObject({
          status: "awaitingClientConfirmation",
          headCommit: newHead,
        });
        expect(yield* executeGit(repo, "rev-parse", "main")).toBe(fixedHead);
        const finalMerge = yield* service.mergeWorkFastForward(owner, {
          ...secondWork,
          expectedHeadCommit: newHead,
        });
        expect(finalMerge).toMatchObject({ mergedCommit: newHead, targetBranch: "main" });
        expect(yield* executeGit(repo, "rev-parse", "main")).toBe(newHead);
        expect(yield* fs.readFileString(path.join(repo, "feature.txt"))).toBe("finished feature\n");
        expect(yield* fs.readFileString(path.join(repo, "secondary.txt"))).toBe(
          "finished secondary\n",
        );
        yield* coordinator.answer(mergeSecond.following);

        expect(
          yield* sql`
        SELECT DISTINCT e.kind, r.origin FROM silan_coordinator_events e
        JOIN silan_runs r ON r.run_id = e.claimed_by_run_id
        WHERE e.work_id IN (${first.id}, ${second.id})
        ORDER BY e.kind
      `,
        ).toEqual([
          { kind: "work_blind_review_finished", origin: "coordinator_continuation" },
          { kind: "work_completed", origin: "coordinator_continuation" },
          { kind: "work_gate_finished", origin: "coordinator_continuation" },
        ]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(bootstrapGitLayer)),
);
