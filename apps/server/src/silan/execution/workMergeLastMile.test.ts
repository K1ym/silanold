import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  ProjectId,
  type Project,
} from "@t3tools/contracts";
import type { SilanModelRequest, SilanModelStreamEvent } from "@t3tools/contracts/silan/protocol";
import { SilanWorkId, type SilanWork } from "@t3tools/contracts/silan/work";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { expect } from "vite-plus/test";

import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import { loadSilanWorkLedger } from "../context/SilanContextWorkLedger.ts";
import * as SilanOutbox from "../foundation/SilanOutbox.ts";
import * as SilanRunStore from "../foundation/SilanRunStore.ts";
import * as SilanSpaces from "../foundation/SilanSpaces.ts";
import * as SilanStore from "../foundation/SilanStore.ts";
import * as SilanExperiences from "../memory/SilanExperiences.ts";
import * as SilanModelDriver from "../model/SilanModelDriver.ts";
import * as SilanNotes from "../workspace/SilanNotes.ts";
import { SILAN_LIGHT_WORK_INSTANCE_ID } from "./delegation/workAttemptModel.ts";
import * as T3ExecutionPortLive from "./port/T3ExecutionPortLive.ts";
import * as SilanDelegationService from "./SilanDelegationService.ts";
import { makeSilanFileSnapshots } from "./SilanFileSnapshots.ts";
import * as SilanWorkerScheduler from "./SilanWorkerScheduler.ts";
import * as SilanWorkPolicy from "./SilanWorkPolicy.ts";

const envId = EnvironmentId.make("env-merge-last-mile");
const ownerCaller: AuthenticatedSession = {
  sessionId: AuthSessionId.make("merge-last-mile-session"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};

const runGit = Effect.fn("workMergeLastMile.test.runGit")(function* (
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

const makeLayer = (
  projects: ReadonlyArray<Project>,
  stream: (request: SilanModelRequest) => Stream.Stream<SilanModelStreamEvent, never>,
) => {
  const projectLayer = Layer.succeed(ProjectService.ProjectService, {
    snapshot: Effect.succeed({ projects }),
    list: () => Effect.succeed(projects),
    getById: (id: ProjectId) => Effect.succeed(projects.find((p) => p.id === id) ?? null),
    findByWorkspaceRoot: (workspaceRoot: string) =>
      Effect.succeed(projects.find((p) => p.workspaceRoot === workspaceRoot) ?? null),
  } as unknown as ProjectService.ProjectService["Service"]);

  const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "silan-merge-last-mile-" });
  const vcsLayer = GitVcsDriver.layer.pipe(
    Layer.provide(VcsProcess.layer),
    Layer.provide(configLayer),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(NodeServices.layer),
  );
  const executionLayer = T3ExecutionPortLive.layer.pipe(
    Layer.provide(vcsLayer),
    Layer.provide(projectLayer),
  );
  const modelLayer = Layer.succeed(SilanModelDriver.SilanModelDriver, {
    binding: Effect.succeed({
      selection: { instanceId: SILAN_LIGHT_WORK_INSTANCE_ID, model: "light-test-model" },
      stream,
    }),
  });
  return SilanDelegationService.layer.pipe(
    Layer.provideMerge(SilanWorkPolicy.layer),
    Layer.provideMerge(modelLayer),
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
    Layer.provideMerge(executionLayer),
    Layer.provideMerge(vcsLayer),
    Layer.provide(
      Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(envId),
      }),
    ),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(NodeCrypto.layer),
    Layer.provideMerge(configLayer),
    Layer.provideMerge(NodeServices.layer),
  );
};

const registerOwnerSession = Effect.gen(function* () {
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const issuedAt = yield* DateTime.now;
  yield* sessions.create({
    ...ownerCaller,
    scopes: [...ownerCaller.scopes],
    issuedAt,
    expiresAt: DateTime.add(issuedAt, { days: 1 }),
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

it.live(
  "auto-commits worktree file changes, fast-forward merges hello.txt to main, enforces commit verification, deduplicates same-target proposals, and tracks pendingMerge accurately",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseTemp = yield* fs.makeTempDirectoryScoped({ prefix: "silan-last-mile-" });
        const repoDir = path.join(baseTemp, "repo");
        yield* fs.makeDirectory(repoDir, { recursive: true });

        const bootstrapGitLayer = GitVcsDriver.layer.pipe(
          Layer.provide(VcsProcess.layer),
          Layer.provide(ServerConfig.layerTest(baseTemp, { prefix: "silan-git-bootstrap-" })),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(NodeServices.layer),
        );
        const baseSha = yield* Effect.gen(function* () {
          const git = yield* GitVcsDriver.GitVcsDriver;
          yield* runGit(git, repoDir, ["init", "-b", "main"]);
          yield* runGit(git, repoDir, ["config", "user.email", "test@silan.local"]);
          yield* runGit(git, repoDir, ["config", "user.name", "Silan Test"]);
          yield* fs.writeFileString(path.join(repoDir, "README.md"), "# Demo\n");
          yield* runGit(git, repoDir, ["add", "README.md"]);
          yield* runGit(git, repoDir, ["commit", "-m", "initial"]);
          return yield* runGit(git, repoDir, ["rev-parse", "HEAD"]);
        }).pipe(Effect.provide(bootstrapGitLayer));

        const projectId = ProjectId.make("proj-hello");
        const nowIso = "2026-12-12T00:00:00.000Z";
        const projects: ReadonlyArray<Project> = [
          {
            id: projectId,
            title: "demo-repo",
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
            createdAt: nowIso,
            updatedAt: nowIso,
            deletedAt: null,
          },
        ];

        // Light runner script:
        // - For hello.txt task: calls writeFile("hello.txt", "hello silan\n") without any git command.
        // - For empty-commit task: replies without creating or committing any file.
        const lightStream = (request: SilanModelRequest) => {
          const userMsg = request.messages.find((m) => m.role === "user")?.content ?? "";
          const hasToolReply = request.messages.some((m) => m.role === "tool");
          if (userMsg.includes("hello.txt") && !hasToolReply) {
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "light-test-model" },
              {
                type: "toolCallCompleted",
                index: 0,
                toolCallId: "write-hello",
                toolName: "writeFile",
                arguments: { path: "hello.txt", content: "hello silan\n" },
              },
              { type: "completed", finishReason: "tool_calls" },
            ]);
          }
          return Stream.fromIterable<SilanModelStreamEvent>([
            { type: "responseStarted", model: "light-test-model" },
            { type: "textDelta", text: "Done." },
            { type: "completed", finishReason: "stop" },
          ]);
        };

        yield* Effect.gen(function* () {
          yield* registerOwnerSession;
          const store = yield* SilanStore.SilanStore;
          const runs = yield* SilanRunStore.SilanRunStore;
          const spaces = yield* SilanSpaces.SilanSpaces;
          const policy = yield* SilanWorkPolicy.SilanWorkPolicy;
          const delegation = yield* SilanDelegationService.SilanDelegationService;
          const sql = yield* SqlClient.SqlClient;
          const random = yield* SecureRandom.SecureRandom;
          const owner = yield* store.resolveOwnerPrincipal(ownerCaller);
          const authorize = Effect.succeed(owner);

          const space = (yield* spaces.mutate(
            authorize,
            {
              commandId: CommandId.make("create-space"),
              change: { action: "create", title: "Demo", goal: "Ship hello.txt" },
            },
            "client",
          )).result.space;
          const mount = (yield* spaces.mutateMount(authorize, {
            commandId: CommandId.make("attach-mount"),
            change: { action: "attachProject", spaceId: space.id, projectId, label: "demo" },
          })).result.mount;
          assert.ok(mount);
          const createdConv = yield* store.createConversation(
            ownerCaller,
            {
              commandId: CommandId.make("create-conv"),
              spaceId: space.id,
              mountId: mount.id,
              title: "Demo hello",
              initialMessage: { content: "创建 hello.txt 并提交" },
            },
            () => Effect.succeed([]),
            () => Effect.undefined,
          );
          const conversationId = createdConv.result.conversation.id;
          const initialMessage = createdConv.result.message;
          assert.ok(initialMessage);
          const sourceRunId = yield* runs.insert(initialMessage, ownerCaller.sessionId, 1, []);
          const runScope = {
            environmentId: owner.environmentId,
            ownerScope: owner.ownerScope,
            conversationId,
          };

          // 1. Propose work to create hello.txt and commit on mounted Git repo.
          const proposed = yield* policy.propose(
            authorize,
            { conversationId, id: sourceRunId },
            CommandId.make("propose-hello-1"),
            {
              title: "Create hello.txt and commit",
              goal: "Create hello.txt with 'hello silan' and commit it",
              categories: ["read", "write"],
              budget: 1,
              expiresInMinutes: 30,
              askUser: true,
              mountId: mount.id,
              acceptance: [
                {
                  description: "hello.txt exists",
                  check: { kind: "fileExists", path: "hello.txt" },
                },
              ],
            },
          );
          const work1 = proposed.result.work;
          assert.isUndefined(proposed.reusedExisting);

          // 2. Duplicate proposal targeting the same hello.txt in this conversation reuses work1
          //    instead of spawning a second conflicting worktree / zombie pending-approval card!
          const duplicate = yield* policy.propose(
            authorize,
            { conversationId, id: sourceRunId },
            CommandId.make("propose-hello-dup"),
            {
              title: "Create hello.txt",
              goal: "Write hello.txt in demo repo",
              categories: ["read", "write"],
              budget: 1,
              expiresInMinutes: 30,
              askUser: true,
              mountId: mount.id,
              acceptance: [
                {
                  description: "hello.txt exists",
                  check: { kind: "fileExists", path: "hello.txt" },
                },
              ],
            },
            undefined,
            undefined,
            { deduplicateTarget: true },
          );
          assert.isTrue(duplicate.reusedExisting);
          assert.equal(duplicate.result.work.id, work1.id);

          // 3. Approve and execute work1 using SILAN_LIGHT_WORK_INSTANCE_ID (writes hello.txt without running git).
          const approved1 = (yield* policy.decide(
            authorize,
            {
              conversationId,
              workId: work1.id,
              expectedRevision: work1.revision,
              commandId: CommandId.make("approve-hello-1"),
            },
            true,
          )).result.work;
          assert.equal(approved1.resource.kind, "projectWorktree");

          const done1 = yield* Deferred.make<SilanWork>();
          yield* delegation.start(
            authorize,
            {
              conversationId,
              workId: approved1.id,
              expectedRevision: approved1.revision,
              commandId: CommandId.make("start-hello-1"),
              instanceId: SILAN_LIGHT_WORK_INSTANCE_ID,
              model: "light-test-model",
            },
            (work) =>
              work.delegation?.status === "executed" || work.delegation?.status === "failed"
                ? Deferred.succeed(done1, work).pipe(Effect.asVoid)
                : Effect.void,
          );
          const executed1 = yield* Deferred.await(done1);
          assert.equal(executed1.delegation?.status, "executed");
          assert.equal(executed1.delegation?.result?.status, "executed");
          // Auto-commit created a real commit on silan/work/* ahead of baseSha!
          const handoff1 = executed1.delegation?.result?.gitHandoff;
          assert.ok(handoff1);
          assert.equal(handoff1.aheadCount, 1);
          assert.isFalse(handoff1.dirtyWorktree);
          assert.notEqual(handoff1.headCommit, baseSha);

          // Verify + accept work1; BEFORE merge, ledger MUST report active >= 1 and pendingMerge === 1 (SILAN-009)!
          const verified1 = (yield* delegation.verify(authorize, {
            conversationId,
            workId: executed1.id,
            expectedRevision: executed1.revision,
            attempt: 1,
            commandId: CommandId.make("verify-hello-1"),
          })).result.work;
          assert.equal(verified1.delegation?.result?.status, "verified");
          const accepted1 = (yield* delegation.decideResult(
            authorize,
            {
              conversationId,
              workId: verified1.id,
              expectedRevision: verified1.revision,
              attempt: 1,
              commandId: CommandId.make("accept-hello-1"),
            },
            true,
          )).result.work;
          assert.equal(accepted1.status, "completed");
          assert.equal(accepted1.delegation?.result?.status, "userAccepted");

          const ledgerBeforeMerge = yield* loadSilanWorkLedger(sql, runScope, space.id);
          assert.ok(ledgerBeforeMerge);
          assert.equal(ledgerBeforeMerge.pendingMerge, 1);
          assert.equal(ledgerBeforeMerge.merged, 0);
          assert.isAtLeast(ledgerBeforeMerge.active, 1);

          // Duplicate proposal while work1 is completed-but-unmerged STILL reuses work1!
          const dupWhileUnmerged = yield* policy.propose(
            authorize,
            { conversationId, id: sourceRunId },
            CommandId.make("propose-hello-unmerged-dup"),
            {
              title: "Commit hello.txt",
              goal: "Commit and merge hello.txt",
              categories: ["read", "write"],
              budget: 1,
              expiresInMinutes: 30,
              askUser: true,
              mountId: mount.id,
              acceptance: [
                {
                  description: "hello.txt exists",
                  check: { kind: "fileExists", path: "hello.txt" },
                },
              ],
            },
            undefined,
            undefined,
            { deduplicateTarget: true },
          );
          assert.isTrue(dupWhileUnmerged.reusedExisting);
          assert.equal(dupWhileUnmerged.result.work.id, work1.id);

          // 4. Record passing gate receipt and fast-forward merge hello.txt onto main!
          yield* delegation.recordWorkGateReceipt(owner, {
            workId: accepted1.id,
            headCommit: handoff1.headCommit,
            kind: "gate-explicit",
            targetPaths: ["hello.txt"],
            exitCode: 0,
            allPassed: true,
            summary: "[gate] ALL PASSED",
          });
          const merged = yield* delegation.mergeWorkFastForward(owner, {
            workId: accepted1.id,
            expectedHeadCommit: handoff1.headCommit,
          });
          assert.equal(merged.mergedCommit, handoff1.headCommit);
          assert.isTrue(yield* fs.exists(path.join(repoDir, "hello.txt")));
          assert.equal(yield* fs.readFileString(path.join(repoDir, "hello.txt")), "hello silan\n");

          const ledgerAfterMerge = yield* loadSilanWorkLedger(sql, runScope, space.id);
          assert.ok(ledgerAfterMerge);
          assert.equal(ledgerAfterMerge.merged, 1);
          assert.equal(ledgerAfterMerge.pendingMerge, 0);

          // 5. A Git commit task that produces 0 commits ahead of baseCommit MUST NOT be marked completed!
          const emptyProposed = (yield* policy.propose(
            authorize,
            { conversationId, id: sourceRunId },
            CommandId.make("propose-empty-commit"),
            {
              title: "Create empty.txt and commit",
              goal: "Create empty.txt and commit it to git",
              categories: ["read", "write"],
              budget: 1,
              expiresInMinutes: 30,
              askUser: true,
              mountId: mount.id,
            },
          )).result.work;
          const emptyApproved = (yield* policy.decide(
            authorize,
            {
              conversationId,
              workId: emptyProposed.id,
              expectedRevision: emptyProposed.revision,
              commandId: CommandId.make("approve-empty-commit"),
            },
            true,
          )).result.work;
          const doneEmpty = yield* Deferred.make<SilanWork>();
          yield* delegation.start(
            authorize,
            {
              conversationId,
              workId: emptyApproved.id,
              expectedRevision: emptyApproved.revision,
              commandId: CommandId.make("start-empty-commit"),
              instanceId: SILAN_LIGHT_WORK_INSTANCE_ID,
              model: "light-test-model",
            },
            (work) =>
              work.delegation?.status === "executed" || work.delegation?.status === "failed"
                ? Deferred.succeed(doneEmpty, work).pipe(Effect.asVoid)
                : Effect.void,
          );
          const executedEmpty = yield* Deferred.await(doneEmpty);
          assert.equal(executedEmpty.status, "approved");
          assert.equal(executedEmpty.delegation?.result?.status, "verificationFailed");
          assert.equal(executedEmpty.delegation?.result?.gitHandoff?.aheadCount, 0);

          // 6. Isolated worktree snapshots (mountId: null) are scoped per workId and never cross-collide.
          const snapshots = makeSilanFileSnapshots({ sql, random });
          const dirA = yield* fs.makeTempDirectoryScoped({ prefix: "silan-snap-a-" });
          const dirB = yield* fs.makeTempDirectoryScoped({ prefix: "silan-snap-b-" });
          const wA = SilanWorkId.make("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
          const wB = SilanWorkId.make("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
          const outA = yield* snapshots.writeFile(owner, {
            root: { directory: dirA, mountId: null },
            workId: wA,
            relPath: "hello.txt",
            bytes: new TextEncoder().encode("from A\n"),
          });
          const outB = yield* snapshots.writeFile(owner, {
            root: { directory: dirB, mountId: null },
            workId: wB,
            relPath: "hello.txt",
            bytes: new TextEncoder().encode("from B\n"),
          });
          expect(outA.status).toBe("written");
          expect(outB.status).toBe("written");
          const conflicts = yield* sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM silan_file_conflict_drafts
            WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
          `;
          assert.equal(conflicts[0]?.count ?? 0, 0);

          // Keep runs referenced cleanly.
          assert.ok(yield* runs.get(sourceRunId));
        }).pipe(Effect.provide(makeLayer(projects, lightStream)));
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
);
