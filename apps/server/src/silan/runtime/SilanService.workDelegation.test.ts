import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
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
  ProviderInstanceId,
} from "@t3tools/contracts";
import {
  SilanModelError,
  type SilanModelToolCall,
  type SilanModelStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { SilanDelegationService } from "../execution/SilanDelegationService.ts";
import { SilanWork, type SilanWorkProposal } from "@t3tools/contracts/silan/work";
import {
  OrchestratorProjectionError,
  OrchestratorV2,
} from "../../orchestration-v2/Orchestrator.ts";
import {
  emptyProjection,
  ProjectionStoreThreadNotFoundError,
} from "../../orchestration-v2/ProjectionStore.ts";
import { layerFromAdapters } from "../../orchestration-v2/ProviderAdapterRegistry.ts";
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
import { SilanJournalCommand, SilanOutbox } from "../foundation/SilanOutbox.ts";
import { SilanRunStore } from "../foundation/SilanRunStore.ts";
import { SilanModelDriver, type SilanModelBinding } from "../model/SilanModelDriver.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { SilanRuntime } from "./SilanRuntime.ts";
import * as SilanStore from "../foundation/SilanStore.ts";
import * as Silan from "../layer.ts";
import * as SilanService from "./SilanService.ts";
import { SilanRunControl } from "./SilanRunControl.ts";

import {
  binding,
  dynamicContextText,
  identity,
  owner,
  prepareWork,
  reply,
  started,
  toolReply,
} from "./SilanService.testkit.ts";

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
