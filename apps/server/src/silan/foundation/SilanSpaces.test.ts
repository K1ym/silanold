import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  type Project,
} from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
  SilanSpaceMountId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanModelError,
  type SilanModelRequest,
  type SilanModelStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import {
  ProjectConflictError,
  ProjectNotFoundError,
  ProjectService,
} from "../../project/ProjectService.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import {
  SilanExecutionError,
  SilanExecutionPort,
  SilanExecutionProjectConflictError,
} from "../execution/port/SilanExecutionPort.ts";
import * as Silan from "../layer.ts";
import { SilanMemoryStore } from "../memory/SilanMemoryStore.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import { SilanRuntime } from "../runtime/SilanRuntime.ts";
import * as SilanService from "../runtime/SilanService.ts";
import * as SilanOutbox from "./SilanOutbox.ts";
import * as SilanRunStore from "./SilanRunStore.ts";
import { layer as silanSpacesLayer, SilanSpaces } from "./SilanSpaces.ts";
import * as SilanStore from "./SilanStore.ts";

const environmentId = EnvironmentId.make("silan-space-env");
const encodeWorkJson = Schema.encodeSync(Schema.fromJsonString(SilanWork));
const owner: AuthenticatedSession = {
  sessionId: AuthSessionId.make("space-owner-session"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};

const identityLayer = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
  getEnvironmentId: Effect.succeed(environmentId),
});

const unconfiguredModelLayer = Layer.succeed(SilanModelDriver, {
  binding: Effect.fail(new SilanModelError({ reason: "unconfigured" })),
});

const registerOwner = Effect.gen(function* () {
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

function makeProjectRecord(
  id: ProjectId,
  title: string,
  workspaceRoot: string,
  now: DateTime.Utc,
): Project {
  const iso = DateTime.formatIso(now);
  return {
    id,
    title,
    workspaceRoot,
    repositoryIdentity: null,
    faviconPath: null,
    defaultModelSelection: null,
    defaultThreadEnvMode: "local",
    autoPull: false,
    projectIcon: null,
    scripts: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: iso,
    updatedAt: iso,
    deletedAt: null,
  };
}

function makeStatefulProjectServiceLayer(
  initial: ReadonlyArray<{ id: string; title: string; workspaceRoot: string }>,
) {
  return Layer.effect(
    ProjectService,
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const store = new Map<ProjectId, Project>(
        initial.map((entry) => {
          const id = ProjectId.make(entry.id);
          return [id, makeProjectRecord(id, entry.title, entry.workspaceRoot, now)] as const;
        }),
      );

      const normalizeRoot = (root: string) => root.trim().replace(/\/+$/u, "");

      return ProjectService.of({
        create: (input) =>
          Effect.gen(function* () {
            const normalized = normalizeRoot(input.workspaceRoot);
            const conflict = [...store.values()].find(
              (project) => project.deletedAt === null && project.workspaceRoot === normalized,
            );
            if (conflict && conflict.id !== input.projectId) {
              return yield* new ProjectConflictError({
                projectId: input.projectId,
                workspaceRoot: normalized,
                conflictingProjectId: conflict.id,
              });
            }
            const createdAt = yield* DateTime.now;
            const record = makeProjectRecord(input.projectId, input.title, normalized, createdAt);
            store.set(record.id, record);
            return record;
          }),
        bootstrap: (input) =>
          Effect.gen(function* () {
            const normalized = normalizeRoot(input.workspaceRoot);
            const existing = [...store.values()].find(
              (project) => project.deletedAt === null && project.workspaceRoot === normalized,
            );
            if (existing) return { project: existing, created: false };
            const createdAt = yield* DateTime.now;
            const record = makeProjectRecord(input.projectId, input.title, normalized, createdAt);
            store.set(record.id, record);
            return { project: record, created: true };
          }),
        update: (input) =>
          Effect.gen(function* () {
            const current = store.get(input.projectId);
            if (!current || current.deletedAt !== null) {
              return yield* new ProjectNotFoundError({ projectId: input.projectId });
            }
            const updatedAt = DateTime.formatIso(yield* DateTime.now);
            const next: Project = {
              ...current,
              ...(input.title === undefined ? {} : { title: input.title }),
              ...(input.workspaceRoot === undefined
                ? {}
                : { workspaceRoot: normalizeRoot(input.workspaceRoot) }),
              updatedAt,
            };
            store.set(next.id, next);
            return next;
          }),
        delete: (input) =>
          Effect.gen(function* () {
            const current = store.get(input.projectId);
            if (!current) return yield* new ProjectNotFoundError({ projectId: input.projectId });
            const deletedAt = DateTime.formatIso(yield* DateTime.now);
            const deleted: Project = { ...current, deletedAt, updatedAt: deletedAt };
            store.set(deleted.id, deleted);
            return deleted;
          }),
        getById: (projectId, options) =>
          Effect.sync(() => {
            const found = store.get(projectId);
            if (!found) return Option.none();
            if (!options?.includeDeleted && found.deletedAt !== null) return Option.none();
            return Option.some(found);
          }),
        getByWorkspaceRoot: (workspaceRoot, options) =>
          Effect.sync(() => {
            const normalized = normalizeRoot(workspaceRoot);
            const found = [...store.values()].find(
              (project) =>
                project.workspaceRoot === normalized &&
                (options?.includeDeleted === true || project.deletedAt === null),
            );
            return Option.fromUndefinedOr(found);
          }),
        workspaceScanDirectory: (cwd) => Effect.succeed(cwd),
        snapshot: Effect.gen(function* () {
          return {
            projects: [...store.values()],
            updatedAt: DateTime.formatIso(yield* DateTime.now),
          };
        }),
        listPage: ({ cursor, limit }) =>
          Effect.sync(() => {
            const active = [...store.values()].filter((project) => project.deletedAt === null);
            return {
              projects: active.slice(cursor, cursor + limit),
              nextCursor: cursor + limit < active.length ? cursor + limit : null,
            };
          }),
        getShell: () => Effect.succeedNone,
        listShells: () => Effect.succeed([]),
      });
    }),
  );
}

const makeTestLayer = (
  projectsLayer = makeStatefulProjectServiceLayer([]),
  modelLayer: Layer.Layer<SilanModelDriver> = unconfiguredModelLayer,
) =>
  Silan.layerServices.pipe(
    Layer.provideMerge(projectsLayer),
    Layer.provide(modelLayer),
    Layer.provide(Layer.merge(identityLayer, NodeCrypto.layer)),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );

it.effect(
  "manages Space 5-state lifecycle, direct creation without conversation, candidate confirm + atomic conversation binding, and FTS5 recall",
  () =>
    Effect.gen(function* () {
      const silan = yield* SilanService.SilanService;
      const spaces = yield* SilanSpaces;
      yield* registerOwner;

      // 1. Direct sidebar creation requires no conversation or message.
      const directInput = {
        commandId: CommandId.make("space-direct-1"),
        change: {
          action: "create" as const,
          spaceId: SilanSpaceId.make("space-hardware"),
          title: "桌面硬件原型",
          goal: "打磨旋钮固件与外壳公差",
          nextStep: "核对编码器采样率",
        },
      };
      const direct = yield* silan.mutateSpace(owner, directInput);
      expect(direct.space.status).toBe("active");
      expect(direct.space.adopted).toBe(true);
      expect(direct.space.origin).toBe("userStated");
      expect(direct.space.originConversationId).toBeNull();
      expect(direct.space.source).toBeNull();
      expect(direct.mounts).toEqual([]);

      // Idempotent command replay + conflicting payload check.
      assert.deepStrictEqual(yield* silan.mutateSpace(owner, directInput), direct);
      const conflict = yield* silan
        .mutateSpace(owner, {
          ...directInput,
          change: { ...directInput.change, goal: "篡改目标" },
        })
        .pipe(Effect.flip);
      expect(conflict._tag).toBe("SilanCommandConflictError");

      // 2. Standalone chat -> candidate「开个空间？」proposal -> confirm atomically binds chat.
      const chat = yield* silan.createConversation(owner, {
        commandId: CommandId.make("conv-standalone-1"),
        conversationId: SilanConversationId.make("conv-standalone-1"),
        title: "聊聊墨水屏方案",
        initialMessage: { content: "我们把墨水屏驱动和刷新帧率系统梳理一下吧" },
      });
      expect(chat.conversation.spaceId).toBeNull();
      assert.ok(chat.message);

      const candidate = yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("space-candidate-1"),
        conversationId: chat.conversation.id,
        change: {
          action: "create",
          origin: "silanInferred",
          title: "墨水屏刷新优化",
          goal: "把局部刷新残影压到肉眼不可见",
          sourceMessageId: chat.message.id,
        },
      });
      expect(candidate.space.status).toBe("candidate");
      expect(candidate.space.adopted).toBe(false);
      expect(candidate.space.originConversationId).toBe(chat.conversation.id);
      expect(candidate.space.source).not.toBeNull();

      const ownerScope = {
        environmentId,
        ownerScope: chat.conversation.ownerScope,
        conversationId: chat.conversation.id,
      };
      // Unadopted candidate never enters active recall.
      expect(yield* spaces.isActive(ownerScope, candidate.space.id)).toBe(false);
      expect((yield* spaces.forContext(ownerScope, "墨水屏")).map((entry) => entry.id)).toEqual([]);

      const beforeConfirmPos = yield* silan
        .listConversations(owner, {})
        .pipe(Effect.map((res) => res.sequence));

      const confirmed = yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("space-confirm-1"),
        change: {
          action: "confirm",
          spaceId: candidate.space.id,
          expectedRevision: candidate.space.revision,
        },
      });
      expect(confirmed.space.status).toBe("active");
      expect(confirmed.space.adopted).toBe(true);
      expect(confirmed.boundConversation?.id).toBe(chat.conversation.id);
      expect(confirmed.boundConversation?.spaceId).toBe(confirmed.space.id);

      // Verify stream replay buffer preserves strict 1-sequence-per-event monotonicity.
      const streamEvents = yield* silan
        .subscribe(owner, { afterSequence: beforeConfirmPos, includeSpaces: true })
        .pipe(Stream.take(3), Stream.runCollect);
      expect(streamEvents.map((ev) => ev.type)).toEqual([
        "snapshot",
        "conversationUpdated",
        "spacesChanged",
      ]);
      expect(streamEvents[0]).toMatchObject({ type: "snapshot", reset: false });

      const reloadedChat = yield* silan.getConversation(owner, {
        conversationId: chat.conversation.id,
      });
      expect(reloadedChat.conversation.spaceId).toBe(confirmed.space.id);

      // 3. Revise progressSummary / blocker / nextStep + FTS5 recall + lifecycle transitions.
      const revised = yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("space-revise-1"),
        change: {
          action: "revise",
          spaceId: confirmed.space.id,
          expectedRevision: confirmed.space.revision,
          progressSummary: "已完成 LUT 波形初版测定",
          blocker: "低温下驱动电压偏低",
          nextStep: "补测 5°C 波形表",
        },
      });
      expect(revised.space.progressSummary).toBe("已完成 LUT 波形初版测定");
      expect(revised.space.blocker).toBe("低温下驱动电压偏低");

      const recalled = yield* spaces.forContext(
        { ...ownerScope, conversationId: SilanConversationId.make("unrelated-conv") },
        "波形",
      );
      expect(recalled.map((entry) => entry.id)).toContain(confirmed.space.id);

      const paused = yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("space-pause-1"),
        change: {
          action: "pause",
          spaceId: revised.space.id,
          expectedRevision: revised.space.revision,
        },
      });
      expect(paused.space.status).toBe("paused");
      expect(yield* spaces.isActive(ownerScope, paused.space.id)).toBe(false);

      const completed = yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("space-complete-1"),
        change: {
          action: "complete",
          spaceId: paused.space.id,
          expectedRevision: paused.space.revision,
        },
      });
      expect(completed.space.status).toBe("completed");

      const reopened = yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("space-reopen-1"),
        change: {
          action: "reopen",
          spaceId: completed.space.id,
          expectedRevision: completed.space.revision,
        },
      });
      expect(reopened.space.status).toBe("active");

      // Abandoned unadopted candidate cannot be reopened to bypass confirm.
      const candidate2 = yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("space-candidate-2"),
        conversationId: chat.conversation.id,
        change: {
          action: "create",
          origin: "silanInferred",
          title: "未采纳候选",
          goal: "测试不可绕过确认",
          sourceMessageId: chat.message.id,
        },
      });
      const dismissed = yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("space-dismiss-2"),
        change: {
          action: "abandon",
          spaceId: candidate2.space.id,
          expectedRevision: candidate2.space.revision,
        },
      });
      const illegalReopen = yield* silan
        .mutateSpace(owner, {
          commandId: CommandId.make("space-illegal-reopen-2"),
          change: {
            action: "reopen",
            spaceId: dismissed.space.id,
            expectedRevision: dismissed.space.revision,
          },
        })
        .pipe(Effect.flip);
      expect(illegalReopen).toMatchObject({ _tag: "SilanSpaceError", reason: "invalidChange" });
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "supports many-to-many ProjectService mounts, filters silan-work:* fallback project, reuses conflicting workspace roots, and returns missing when T3 project is deleted",
  () =>
    Effect.gen(function* () {
      const silan = yield* SilanService.SilanService;
      const projects = yield* ProjectService;
      yield* registerOwner;

      const spaceA = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("mount-space-a"),
        change: { action: "create", title: "空间 A", goal: "管理全栈版本" },
      })).space;
      const spaceB = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("mount-space-b"),
        change: { action: "create", title: "空间 B", goal: "专项性能优化" },
      })).space;

      // 1. listMountableProjects filters out silan-work:<envId> fallback sandbox project.
      const initialCandidates = yield* silan.listMountableProjects(owner, {});
      expect(initialCandidates.projects.map((p) => p.projectId)).toEqual(["proj-web", "proj-api"]);

      // Explicit attempt to mount silan-work:<envId> is rejected.
      const reservedErr = yield* silan
        .mutateSpaceMount(owner, {
          commandId: CommandId.make("mount-reserved"),
          change: {
            action: "attachProject",
            spaceId: spaceA.id,
            projectId: ProjectId.make(`silan-work:${environmentId}`),
          },
        })
        .pipe(Effect.flip);
      expect(reservedErr).toMatchObject({ _tag: "SilanSpaceError", reason: "reservedProject" });

      // 2. Many-to-many: proj-web mounted into BOTH Space A and Space B; proj-api also mounted into Space A.
      const mountWebA = yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("mount-web-a"),
        change: {
          action: "attachProject",
          spaceId: spaceA.id,
          projectId: ProjectId.make("proj-web"),
          label: "前端",
        },
      });
      expect(mountWebA.mount?.isDefault).toBe(true);
      expect(mountWebA.mount?.status).toBe("ready");
      expect(mountWebA.mount?.missing).toBe(false);
      expect(mountWebA.mount?.workspaceRoot).toBe("/workspace/web");

      const mountApiA = yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("mount-api-a"),
        change: {
          action: "attachProject",
          spaceId: spaceA.id,
          projectId: ProjectId.make("proj-api"),
          label: "后端",
          isDefault: true,
        },
      });
      expect(mountApiA.mounts).toHaveLength(2);
      expect(mountApiA.mounts.find((m) => m.projectId === "proj-web")?.isDefault).toBe(false);
      expect(mountApiA.mounts.find((m) => m.projectId === "proj-api")?.isDefault).toBe(true);

      const mountWebB = yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("mount-web-b"),
        change: {
          action: "attachProject",
          spaceId: spaceB.id,
          projectId: ProjectId.make("proj-web"),
          label: "共享前端仓",
        },
      });
      expect(mountWebB.mount?.projectId).toBe("proj-web");

      // Duplicate (space, kind, projectId) in the same space is rejected.
      const dupErr = yield* silan
        .mutateSpaceMount(owner, {
          commandId: CommandId.make("mount-web-a-dup"),
          change: {
            action: "attachProject",
            spaceId: spaceA.id,
            projectId: ProjectId.make("proj-web"),
          },
        })
        .pipe(Effect.flip);
      expect(dupErr).toMatchObject({ _tag: "SilanSpaceError", reason: "mountExists" });

      // 3. createAndAttachProject creates a new T3 project or reuses conflicting workspaceRoot.
      const createdAndMounted = yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("mount-create-docs"),
        change: {
          action: "createAndAttachProject",
          spaceId: spaceB.id,
          workspaceRoot: "/workspace/docs/",
          title: "Docs Repo",
          label: "文档",
        },
      });
      expect(createdAndMounted.mount?.repoTitle).toBe("Docs Repo");
      expect(createdAndMounted.mount?.workspaceRoot).toBe("/workspace/docs");

      const reusedConflict = yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("mount-reuse-api-b"),
        change: {
          action: "createAndAttachProject",
          spaceId: spaceB.id,
          workspaceRoot: "/workspace/api",
          label: "复用后端",
        },
      });
      expect(reusedConflict.mount?.projectId).toBe("proj-api");

      const candidatesAfter = yield* silan.listMountableProjects(owner, {});
      expect(
        new Set(candidatesAfter.projects.find((p) => p.projectId === "proj-web")?.mountedSpaceIds),
      ).toEqual(new Set([spaceA.id, spaceB.id]));

      // 4. Underlying T3 project deleted -> SpaceMount owns its persisted path and stays ready.
      yield* projects.delete({
        commandId: CommandId.make("del-proj-api"),
        projectId: ProjectId.make("proj-api"),
        force: true,
      });

      const spaceADetail = yield* silan.getSpace(owner, { spaceId: spaceA.id });
      const apiMountInA = spaceADetail.mounts.find((m) => m.projectId === "proj-api");
      const webMountInA = spaceADetail.mounts.find((m) => m.projectId === "proj-web");
      expect(apiMountInA).toMatchObject({
        projectId: "proj-api",
        label: "后端",
        status: "ready",
        missing: false,
        needsRelink: false,
        repoTitle: "API Server",
        workspaceRoot: "/workspace/api",
      });
      expect(webMountInA).toMatchObject({
        projectId: "proj-web",
        status: "ready",
        missing: false,
        needsRelink: false,
        repoTitle: "Web App",
        workspaceRoot: "/workspace/web",
      });

      const listedSpaces = yield* silan.listSpaces(owner, {});
      const listedB = listedSpaces.entries.find((s) => s.id === spaceB.id);
      expect(listedB?.mounts.find((m) => m.projectId === "proj-api")).toMatchObject({
        missing: false,
        workspaceRoot: "/workspace/api",
      });

      // Detaching the default mount cleanly removes it and promotes remaining mount to default.
      const detached = yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("detach-api"),
        change: {
          action: "detachMount",
          spaceId: spaceA.id,
          mountId: apiMountInA!.id,
          expectedRevision: apiMountInA!.revision,
        },
      });
      expect(detached.mount).toBeNull();
      expect(detached.mounts).toHaveLength(1);
      expect(detached.mounts[0]?.projectId).toBe("proj-web");
      expect(detached.mounts[0]?.isDefault).toBe(true);
    }).pipe(
      Effect.provide(
        makeTestLayer(
          makeStatefulProjectServiceLayer([
            { id: "proj-web", title: "Web App", workspaceRoot: "/workspace/web" },
            { id: "proj-api", title: "API Server", workspaceRoot: "/workspace/api" },
            {
              id: `silan-work:${environmentId}`,
              title: "Silan Delegated Work",
              workspaceRoot: "/tmp/silan/work",
            },
          ]),
        ),
      ),
    ),
);

it.effect(
  "isolates conversations and notes across spaces, inherits parent spaceId on subpages, and blocks unpinned cross-space run note access",
  () => {
    let nextTool:
      | { readonly name: string; readonly arguments: Record<string, unknown> }
      | undefined;
    const toolOutputs: Array<string> = [];

    const scriptedModelLayer = Layer.succeed(SilanModelDriver, {
      binding: Effect.succeed({
        selection: { instanceId: "openai" as never, model: "gpt-test" },
        stream: (request: SilanModelRequest) => {
          const lastTool = [...request.messages].reverse().find((msg) => msg.role === "tool");
          if (lastTool && lastTool.role === "tool") {
            toolOutputs.push(lastTool.content);
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "gpt-test" },
              { type: "textDelta", text: "Done." },
              { type: "completed", finishReason: "stop" },
            ]);
          }
          if (nextTool) {
            const call = nextTool;
            nextTool = undefined;
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "gpt-test" },
              {
                type: "toolCallCompleted",
                index: 0,
                toolCallId: "call-1",
                toolName: call.name,
                arguments: call.arguments as never,
              },
              { type: "completed", finishReason: "tool_calls" },
            ]);
          }
          return Stream.fromIterable<SilanModelStreamEvent>([
            { type: "responseStarted", model: "gpt-test" },
            { type: "textDelta", text: "OK" },
            { type: "completed", finishReason: "stop" },
          ]);
        },
      }),
    });

    return Effect.gen(function* () {
      const silan = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* registerOwner;

      const spaceA = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("iso-space-a"),
        change: { action: "create", title: "空间 Alpha", goal: "研发 Alpha" },
      })).space;
      const spaceB = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("iso-space-b"),
        change: { action: "create", title: "空间 Beta", goal: "研发 Beta" },
      })).space;

      // 1. Conversation spaceId creation, filtering, fork inheritance, and move.
      const convFree = yield* silan.createConversation(owner, {
        commandId: CommandId.make("conv-free"),
        title: "闲聊话题",
        initialMessage: { content: "随便聊聊" },
      });
      const convA = yield* silan.createConversation(owner, {
        commandId: CommandId.make("conv-a"),
        spaceId: spaceA.id,
        title: "Alpha 话题",
        initialMessage: { content: "记录 Alpha 架构方案" },
      });
      const convB = yield* silan.createConversation(owner, {
        commandId: CommandId.make("conv-b"),
        spaceId: spaceB.id,
        title: "Beta 话题",
      });

      expect(convFree.conversation.spaceId).toBeNull();
      expect(convA.conversation.spaceId).toBe(spaceA.id);
      expect(convB.conversation.spaceId).toBe(spaceB.id);

      assert.ok(convA.message);
      const forkedA = yield* silan.forkConversation(owner, {
        commandId: CommandId.make("fork-conv-a"),
        conversationId: convA.conversation.id,
        messageId: convA.message.id,
      });
      expect(forkedA.conversation.spaceId).toBe(spaceA.id);

      expect(
        (yield* silan.listConversations(owner, { spaceId: null })).conversations.map((c) => c.id),
      ).toEqual([convFree.conversation.id]);
      expect(
        new Set(
          (yield* silan.listConversations(owner, { spaceId: spaceA.id })).conversations.map(
            (c) => c.id,
          ),
        ),
      ).toEqual(new Set([forkedA.conversation.id, convA.conversation.id]));
      expect(
        (yield* silan.listConversations(owner, { spaceId: spaceB.id })).conversations.map(
          (c) => c.id,
        ),
      ).toEqual([convB.conversation.id]);

      const movedFree = yield* silan.setConversationSpace(owner, {
        commandId: CommandId.make("move-free-to-b"),
        conversationId: convFree.conversation.id,
        expectedRevision: convFree.conversation.revision,
        spaceId: spaceB.id,
      });
      expect(movedFree.conversation.spaceId).toBe(spaceB.id);
      const movedBack = yield* silan.setConversationSpace(owner, {
        commandId: CommandId.make("move-free-back"),
        conversationId: convFree.conversation.id,
        expectedRevision: movedFree.conversation.revision,
        spaceId: null,
      });
      expect(movedBack.conversation.spaceId).toBeNull();

      // 2. Note spaceId isolation + subpage inheritance + subtree propagation.
      const noteARootId = SilanWorkObjectId.make("note_a_root");
      const noteAChildId = SilanWorkObjectId.make("note_a_child");
      const noteBRootId = SilanWorkObjectId.make("note_b_root");
      const noteGlobalId = SilanWorkObjectId.make("note_global_root");

      yield* silan.mutateNotes(owner, {
        commandId: CommandId.make("notes-seed"),
        mutations: [
          { action: "create", objectId: noteARootId, spaceId: spaceA.id, title: "共享规范" },
          {
            action: "create",
            objectId: noteBRootId,
            spaceId: spaceB.id,
            title: "共享规范",
          },
          { action: "create", objectId: noteGlobalId, spaceId: null, title: "共享规范" },
        ],
      });

      // Creating a child page under noteARootId without specifying spaceId inherits spaceA.id.
      yield* silan.mutateNotes(owner, {
        commandId: CommandId.make("note-a-child-create"),
        mutations: [
          {
            action: "create",
            objectId: noteAChildId,
            title: "Alpha 子页面",
            fields: { parent_id: noteARootId },
          },
        ],
      });
      const childPage = yield* silan.getNote(owner, { objectId: noteAChildId });
      expect(childPage.page.spaceId).toBe(spaceA.id);

      // Explicitly passing a conflicting spaceId for a subpage is rejected.
      const mismatchSubpage = yield* silan
        .mutateNotes(owner, {
          commandId: CommandId.make("note-mismatch-subpage"),
          mutations: [
            {
              action: "create",
              objectId: SilanWorkObjectId.make("note_bad_child"),
              spaceId: spaceB.id,
              title: "越界子页",
              fields: { parent_id: noteARootId },
            },
          ],
        })
        .pipe(Effect.flip);
      expect(mismatchSubpage).toMatchObject({ _tag: "SilanNoteError", reason: "invalidChange" });

      // Strict per-space listing & findNotePages isolation (all 3 have identical title "共享规范"!).
      expect(
        new Set((yield* silan.listNotes(owner, { spaceId: spaceA.id })).pages.map((p) => p.id)),
      ).toEqual(new Set([noteAChildId, noteARootId]));
      expect(
        (yield* silan.listNotes(owner, { spaceId: spaceB.id })).pages.map((p) => p.id),
      ).toEqual([noteBRootId]);
      expect((yield* silan.listNotes(owner, { spaceId: null })).pages.map((p) => p.id)).toEqual([
        noteGlobalId,
      ]);

      expect(
        (yield* silan.findNotePages(owner, { spaceId: spaceA.id, query: "共享规范" })).pages.map(
          (p) => p.objectId,
        ),
      ).toEqual([noteARootId]);
      expect(
        (yield* silan.findNotePages(owner, { spaceId: spaceB.id, query: "共享规范" })).pages.map(
          (p) => p.objectId,
        ),
      ).toEqual([noteBRootId]);

      // 3. Run-level isolation: findNotes & createNote in Space A stay strictly inside Space A;
      //    cross-space appendToNote targeting Space B's note is denied.
      nextTool = { name: "findNotes", arguments: { query: "共享规范" } };
      const turn1 = yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("run-find-a"),
        conversationId: convA.conversation.id,
        expectedRevision: convA.conversation.revision,
        content: "帮我查一下共享规范",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      const findPayloadA = JSON.parse(toolOutputs.at(-1) ?? "{}") as {
        pages?: Array<{ objectId: string }>;
      };
      expect(findPayloadA.pages?.map((p) => p.objectId)).toEqual([noteARootId]);

      // Run in standalone conversation only sees standalone notes (spaceId === null).
      nextTool = { name: "findNotes", arguments: { query: "共享规范" } };
      yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("run-find-free"),
        conversationId: convFree.conversation.id,
        expectedRevision: movedBack.conversation.revision,
        content: "查一下随手写的共享规范",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      const findPayloadFree = JSON.parse(toolOutputs.at(-1) ?? "{}") as {
        pages?: Array<{ objectId: string }>;
      };
      expect(findPayloadFree.pages?.map((p) => p.objectId)).toEqual([noteGlobalId]);

      // Run createNote inside Space A automatically stamps spaceId = spaceA.id.
      nextTool = {
        name: "createNote",
        arguments: { title: "Alpha 运行沉淀" },
      };
      const turn2 = yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("run-create-note-a"),
        conversationId: convA.conversation.id,
        expectedRevision: turn1.conversation.revision,
        content: "新建一篇 Alpha 运行沉淀笔记",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      const createdInA = (yield* silan.listNotes(owner, { spaceId: spaceA.id })).pages.find(
        (p) => p.title === "Alpha 运行沉淀",
      );
      expect(createdInA?.spaceId).toBe(spaceA.id);
      expect(
        (yield* silan.listNotes(owner, { spaceId: spaceB.id })).pages.some(
          (p) => p.title === "Alpha 运行沉淀",
        ),
      ).toBe(false);

      // Run in Space A attempting appendToNote on Space B's noteBRootId is denied.
      nextTool = {
        name: "appendToNote",
        arguments: {
          objectId: noteBRootId,
          expectedRevision: SilanRevision.make(1),
          markdown: "试图跨空间写入",
        },
      };
      yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("run-cross-space-append"),
        conversationId: convA.conversation.id,
        expectedRevision: turn2.conversation.revision,
        content: "往共享规范里补一句",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      const crossSpaceResult = JSON.parse(toolOutputs.at(-1) ?? "{}") as { error?: string };
      expect(crossSpaceResult.error).toBeDefined();
      const untouchedB = yield* silan.getNote(owner, { objectId: noteBRootId });
      expect(untouchedB.page.revision).toBe(1);

      // Moving noteARootId into Space B propagates spaceB.id to its child page noteAChildId!
      const currentARoot = yield* silan.getNote(owner, { objectId: noteARootId });
      yield* silan.mutateNotes(owner, {
        commandId: CommandId.make("move-tree-to-b"),
        mutations: [
          {
            action: "edit",
            objectId: noteARootId,
            expectedRevision: currentARoot.page.revision,
            spaceId: spaceB.id,
          },
        ],
      });
      expect((yield* silan.getNote(owner, { objectId: noteARootId })).page.spaceId).toBe(spaceB.id);
      expect((yield* silan.getNote(owner, { objectId: noteAChildId })).page.spaceId).toBe(
        spaceB.id,
      );
    }).pipe(Effect.provide(makeTestLayer(undefined, scriptedModelLayer)));
  },
);

it.effect(
  "injects currentSpace and mounts into SilanContext and handles proposeWork 0 / 1 / multiple mount selection",
  () => {
    let nextTool:
      | { readonly name: string; readonly arguments: Record<string, unknown> }
      | undefined;
    const toolOutputs: Array<string> = [];
    const seenContexts: Array<Record<string, unknown>> = [];

    const scriptedModelLayer = Layer.succeed(SilanModelDriver, {
      binding: Effect.succeed({
        selection: { instanceId: "openai" as never, model: "gpt-test" },
        stream: (request: SilanModelRequest) => {
          const dynamicMsg = request.messages.find(
            (msg, index) => index > 0 && msg.role === "system",
          );
          if (dynamicMsg && typeof dynamicMsg.content === "string") {
            try {
              seenContexts.push(JSON.parse(dynamicMsg.content) as Record<string, unknown>);
            } catch {
              // ignore non-json system messages
            }
          }
          const lastTool = [...request.messages].reverse().find((msg) => msg.role === "tool");
          if (lastTool && lastTool.role === "tool") {
            toolOutputs.push(lastTool.content);
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "gpt-test" },
              { type: "textDelta", text: "Done." },
              { type: "completed", finishReason: "stop" },
            ]);
          }
          if (nextTool) {
            const call = nextTool;
            nextTool = undefined;
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "gpt-test" },
              {
                type: "toolCallCompleted",
                index: 0,
                toolCallId: "call-work",
                toolName: call.name,
                arguments: call.arguments as never,
              },
              { type: "completed", finishReason: "tool_calls" },
            ]);
          }
          return Stream.fromIterable<SilanModelStreamEvent>([
            { type: "responseStarted", model: "gpt-test" },
            { type: "textDelta", text: "OK" },
            { type: "completed", finishReason: "stop" },
          ]);
        },
      }),
    });

    const baseProposal = {
      title: "修复导出脚本",
      goal: "检查并更新导出逻辑",
      askUser: true,
      approvalReason: "需要用户确认改动",
      categories: ["read", "write"],
      budget: 1,
      expiresInMinutes: 30,
      acceptance: [
        {
          description: "README 存在",
          check: { kind: "fileExists", path: "README.md" },
        },
      ],
    };

    return Effect.gen(function* () {
      const silan = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* registerOwner;

      const space = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("sel-space-1"),
        change: { action: "create", title: "空间选位", goal: "验证 0/1/多挂载选位" },
      })).space;
      const conv = yield* silan.createConversation(owner, {
        commandId: CommandId.make("sel-conv-1"),
        spaceId: space.id,
        title: "选位测试话题",
      });

      // Branch 1: 0 mounts -> structured mountRequired + mountableProjects; target="sandbox" still works.
      nextTool = { name: "proposeWork", arguments: baseProposal };
      const t1 = yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("sel-turn-0"),
        conversationId: conv.conversation.id,
        expectedRevision: conv.conversation.revision,
        content: "帮我改一下导出脚本",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      expect(seenContexts.at(-1)?.currentSpace).toMatchObject({
        spaceId: space.id,
        title: "空间选位",
        mounts: [],
      });
      const zeroRes = JSON.parse(toolOutputs.at(-1) ?? "{}") as {
        error?: string;
        spaceId?: string;
        mountableProjects?: Array<{ projectId: string }>;
      };
      expect(zeroRes.error).toBe("mountRequired");
      expect(zeroRes.spaceId).toBe(space.id);
      expect(zeroRes.mountableProjects?.map((p) => p.projectId)).toEqual(["proj-web", "proj-api"]);

      // Pure research / 0-mount Space can explicitly pass target: "sandbox".
      nextTool = { name: "proposeWork", arguments: { ...baseProposal, target: "sandbox" } };
      const t1b = yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("sel-turn-0-sandbox"),
        conversationId: conv.conversation.id,
        expectedRevision: t1.conversation.revision,
        content: "在临时目录生成一份报告即可",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      const sandboxRes = JSON.parse(toolOutputs.at(-1) ?? "{}") as {
        workId?: string;
        spaceId?: string;
        mountId?: string;
        projectId?: string;
      };
      expect(sandboxRes.workId).toBeDefined();
      expect(sandboxRes.spaceId).toBe(space.id);
      expect(sandboxRes.mountId).toBeUndefined();
      expect(sandboxRes.projectId).toBeUndefined();

      // Branch 2: 1 mount -> auto-selected without passing mountId.
      const mountWeb = (yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("sel-mount-web"),
        change: {
          action: "attachProject",
          spaceId: space.id,
          projectId: ProjectId.make("proj-web"),
          label: "前端",
        },
      })).mount!;

      nextTool = { name: "proposeWork", arguments: baseProposal };
      const t2 = yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("sel-turn-1"),
        conversationId: conv.conversation.id,
        expectedRevision: t1b.conversation.revision,
        content: "现在挂好了，开始提议吧",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      expect(seenContexts.at(-1)?.currentSpace).toMatchObject({
        spaceId: space.id,
        mounts: [
          expect.objectContaining({
            mountId: mountWeb.id,
            projectId: "proj-web",
            label: "前端",
            status: "ready",
          }),
        ],
      });
      const oneRes = JSON.parse(toolOutputs.at(-1) ?? "{}") as {
        workId?: string;
        spaceId?: string;
        mountId?: string;
        projectId?: string;
      };
      expect(oneRes).toMatchObject({
        spaceId: space.id,
        mountId: mountWeb.id,
        projectId: "proj-web",
      });

      // Branch 3: >=2 mounts -> omitted mountId returns ambiguousMount; explicit mountId succeeds.
      const mountApi = (yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("sel-mount-api"),
        change: {
          action: "attachProject",
          spaceId: space.id,
          projectId: ProjectId.make("proj-api"),
          label: "后端",
        },
      })).mount!;

      nextTool = { name: "proposeWork", arguments: baseProposal };
      const t3 = yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("sel-turn-multi-omit"),
        conversationId: conv.conversation.id,
        expectedRevision: t2.conversation.revision,
        content: "帮我改下接口",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      const multiOmitRes = JSON.parse(toolOutputs.at(-1) ?? "{}") as {
        error?: string;
        mounts?: Array<{ mountId: string }>;
      };
      expect(multiOmitRes.error).toBe("ambiguousMount");
      expect(new Set(multiOmitRes.mounts?.map((m) => m.mountId))).toEqual(
        new Set([mountWeb.id, mountApi.id]),
      );

      nextTool = { name: "proposeWork", arguments: { ...baseProposal, mountId: mountApi.id } };
      yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("sel-turn-multi-explicit"),
        conversationId: conv.conversation.id,
        expectedRevision: t3.conversation.revision,
        content: "改后端那个仓库",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      const multiPickRes = JSON.parse(toolOutputs.at(-1) ?? "{}") as {
        workId?: string;
        spaceId?: string;
        mountId?: string;
        projectId?: string;
      };
      expect(multiPickRes).toMatchObject({
        spaceId: space.id,
        mountId: mountApi.id,
        projectId: "proj-api",
      });
    }).pipe(
      Effect.provide(
        makeTestLayer(
          makeStatefulProjectServiceLayer([
            { id: "proj-web", title: "Web App", workspaceRoot: "/workspace/web" },
            { id: "proj-api", title: "API Server", workspaceRoot: "/workspace/api" },
          ]),
          scriptedModelLayer,
        ),
      ),
    );
  },
);

it.effect(
  "governs permanent and space-scoped temporary Bots by spaceId and rejects cross-space mounts and Bots",
  () => {
    let nextTool:
      | { readonly name: string; readonly arguments: Record<string, unknown> }
      | undefined;
    const toolOutputs: Array<string> = [];
    const seenAvailableBots: Array<Array<{ botId: string }>> = [];

    const scriptedModelLayer = Layer.succeed(SilanModelDriver, {
      binding: Effect.succeed({
        selection: { instanceId: "openai" as never, model: "gpt-test" },
        stream: (request: SilanModelRequest) => {
          const dynamicMsg = request.messages.find(
            (msg, index) => index > 0 && msg.role === "system",
          );
          if (dynamicMsg && typeof dynamicMsg.content === "string") {
            try {
              const parsed = JSON.parse(dynamicMsg.content) as {
                availableBots?: Array<{ botId: string }>;
              };
              seenAvailableBots.push(parsed.availableBots ?? []);
            } catch {
              // ignore
            }
          }
          const lastTool = [...request.messages].reverse().find((msg) => msg.role === "tool");
          if (lastTool && lastTool.role === "tool") {
            toolOutputs.push(lastTool.content);
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "gpt-test" },
              { type: "textDelta", text: "Done." },
              { type: "completed", finishReason: "stop" },
            ]);
          }
          if (nextTool) {
            const call = nextTool;
            nextTool = undefined;
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "gpt-test" },
              {
                type: "toolCallCompleted",
                index: 0,
                toolCallId: "call-cross",
                toolName: call.name,
                arguments: call.arguments as never,
              },
              { type: "completed", finishReason: "tool_calls" },
            ]);
          }
          return Stream.fromIterable<SilanModelStreamEvent>([
            { type: "responseStarted", model: "gpt-test" },
            { type: "textDelta", text: "OK" },
            { type: "completed", finishReason: "stop" },
          ]);
        },
      }),
    });

    const baseProposal = {
      title: "跨空间校验任务",
      goal: "验证越权拦截",
      askUser: true,
      approvalReason: "校验",
      categories: ["read", "write"],
      budget: 1,
      expiresInMinutes: 30,
      acceptance: [
        {
          description: "文件存在",
          check: { kind: "fileExists", path: "README.md" },
        },
      ],
    };

    return Effect.gen(function* () {
      const silan = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* registerOwner;

      const spaceA = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("xs-space-a"),
        change: { action: "create", title: "空间 A", goal: "前端空间" },
      })).space;
      const spaceB = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("xs-space-b"),
        change: { action: "create", title: "空间 B", goal: "后端空间" },
      })).space;

      const mountA = (yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("xs-mount-a"),
        change: {
          action: "attachProject",
          spaceId: spaceA.id,
          projectId: ProjectId.make("proj-web"),
        },
      })).mount!;
      const mountB = (yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("xs-mount-b"),
        change: {
          action: "attachProject",
          spaceId: spaceB.id,
          projectId: ProjectId.make("proj-api"),
        },
      })).mount!;

      // Permanent Bot joins Space A + Space B; Space governance creates Space-scoped rules note.
      const permanentBot = yield* silan.mutateBot(owner, {
        commandId: CommandId.make("xs-bot-perm"),
        change: {
          action: "create",
          name: "常驻研发",
          summary: "负责多个空间的前后端研发",
          tenancy: "permanent",
          defaultRunner: {
            kind: "codingCli",
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5",
          },
          spaceMemberships: [{ spaceId: spaceA.id, role: "member" }],
        },
      });
      expect(permanentBot.bot.spaceId).toBeNull();
      expect(permanentBot.spaceMemberships?.map((m) => m.spaceId)).toEqual([spaceA.id]);

      const govB = yield* silan.setSpaceGovernance(owner, {
        commandId: CommandId.make("xs-gov-b"),
        spaceId: spaceB.id,
        lead: { kind: "bot", botId: permanentBot.bot.id },
        ensureRulesNote: true,
      });
      expect(govB.governance.lead).toEqual({ kind: "bot", botId: permanentBot.bot.id });
      assert.ok(govB.createdRulesNoteId);
      const rulesNote = yield* silan.getNote(owner, { objectId: govB.createdRulesNoteId });
      expect(rulesNote.page.spaceId).toBe(spaceB.id);

      // Space-exclusive temporary Bot bound to Space B cannot be added to Space A.
      const tempBotB = yield* silan.mutateBot(owner, {
        commandId: CommandId.make("xs-bot-temp-b"),
        change: {
          action: "create",
          name: "空间 B 临时帮手",
          summary: "只在空间 B 协助排查",
          tenancy: "temporary",
          spaceId: spaceB.id,
          defaultRunner: {
            kind: "codingCli",
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5",
          },
        },
      });
      expect(tempBotB.bot.spaceId).toBe(spaceB.id);
      expect(tempBotB.spaceMemberships?.map((m) => m.spaceId)).toEqual([spaceB.id]);

      const illegalJoin = yield* silan
        .setSpaceGovernance(owner, {
          commandId: CommandId.make("xs-temp-join-a"),
          spaceId: spaceA.id,
          memberships: [{ operation: "upsert", botId: tempBotB.bot.id, role: "member" }],
        })
        .pipe(Effect.flip);
      expect(illegalJoin).toMatchObject({ _tag: "SilanBotError", reason: "crossSpaceForbidden" });

      const roster = yield* silan.getBotRoster(owner, {});
      expect(
        roster.bots
          .find((b) => b.id === permanentBot.bot.id)
          ?.spaceMemberships?.map((m) => m.spaceId),
      ).toEqual([spaceA.id, spaceB.id].toSorted());
      expect(roster.spaceGovernance?.map((g) => g.spaceId)).toEqual(
        [spaceA.id, spaceB.id].toSorted(),
      );

      // Cross-space mount, unmounted project, and non-member temporary Bot are all rejected in Space A.
      const convA = yield* silan.createConversation(owner, {
        commandId: CommandId.make("xs-conv-a"),
        spaceId: spaceA.id,
        title: "空间 A 越权验证",
      });

      nextTool = { name: "proposeWork", arguments: { ...baseProposal, mountId: mountB.id } };
      const t1 = yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("xs-turn-mount-b"),
        conversationId: convA.conversation.id,
        expectedRevision: convA.conversation.revision,
        content: "试图用空间 B 的挂载",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      expect(JSON.parse(toolOutputs.at(-1) ?? "{}")).toMatchObject({
        error: "crossSpaceForbidden",
      });
      // Space B's temporary Bot is hidden from Space A's availableBots context.
      expect(seenAvailableBots.at(-1)?.map((b) => b.botId)).toEqual([permanentBot.bot.id]);

      nextTool = { name: "proposeWork", arguments: { ...baseProposal, projectId: "proj-api" } };
      const t2 = yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("xs-turn-proj-b"),
        conversationId: convA.conversation.id,
        expectedRevision: t1.conversation.revision,
        content: "试图绕过挂载直接传 proj-api",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      expect(JSON.parse(toolOutputs.at(-1) ?? "{}")).toMatchObject({
        error: "crossSpaceForbidden",
      });

      nextTool = {
        name: "proposeWork",
        arguments: { ...baseProposal, botId: tempBotB.bot.id },
      };
      yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("xs-turn-bot-b"),
        conversationId: convA.conversation.id,
        expectedRevision: t2.conversation.revision,
        content: "试图指派空间 B 的临时 Bot",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      expect(JSON.parse(toolOutputs.at(-1) ?? "{}")).toMatchObject({
        error: "crossSpaceForbidden",
      });

      // Standalone conversation cannot reference Space A's mountId.
      const convFree = yield* silan.createConversation(owner, {
        commandId: CommandId.make("xs-conv-free"),
        title: "无空间零散话题",
      });
      nextTool = { name: "proposeWork", arguments: { ...baseProposal, mountId: mountA.id } };
      yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("xs-turn-free-mount-a"),
        conversationId: convFree.conversation.id,
        expectedRevision: convFree.conversation.revision,
        content: "试图在零散话题里借用空间 A 挂载",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      expect(JSON.parse(toolOutputs.at(-1) ?? "{}")).toMatchObject({
        error: "crossSpaceForbidden",
      });

      // Keeping temporary Bot as permanent clears spaceId lock and lets it join Space A too.
      const promoted = yield* silan.mutateBot(owner, {
        commandId: CommandId.make("xs-keep-temp-b"),
        change: {
          action: "keepTemporary",
          botId: tempBotB.bot.id,
          expectedRevision: tempBotB.bot.revision,
        },
      });
      expect(promoted.bot.tenancy).toBe("permanent");
      expect(promoted.bot.spaceId).toBeNull();
      const joinedA = yield* silan.setSpaceGovernance(owner, {
        commandId: CommandId.make("xs-promoted-join-a"),
        spaceId: spaceA.id,
        memberships: [{ operation: "upsert", botId: promoted.bot.id, role: "member" }],
      });
      expect(joinedA.governance.memberships.map((m) => m.botId)).toContain(promoted.bot.id);
    }).pipe(
      Effect.provide(
        makeTestLayer(
          makeStatefulProjectServiceLayer([
            { id: "proj-web", title: "Web App", workspaceRoot: "/workspace/web" },
            { id: "proj-api", title: "API Server", workspaceRoot: "/workspace/api" },
          ]),
          scriptedModelLayer,
        ),
      ),
    );
  },
);

it.effect(
  "records a console memory for a fresh owner before any conversation or space exists",
  () =>
    Effect.gen(function* () {
      const silan = yield* SilanService.SilanService;
      yield* registerOwner;

      const recorded = yield* silan.mutateMemoryEntry(owner, {
        commandId: CommandId.make("her-mem-record-fresh"),
        change: {
          action: "record",
          scope: { kind: "global" },
          kind: "fact",
          body: "Weekly reports default to three bullet points",
        },
      });
      assert.ok(recorded.entry);
      assert.strictEqual(recorded.entry.status, "active");
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "records owner-level userStated memories without a conversation and moves them across spaces",
  () =>
    Effect.gen(function* () {
      const silan = yield* SilanService.SilanService;
      const memory = yield* SilanMemoryStore;
      const sql = yield* SqlClient.SqlClient;
      yield* registerOwner;

      const spaceA = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("her-mem-space-a"),
        change: { action: "create", title: "空间 A", goal: "研发 A" },
      })).space;
      const spaceB = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("her-mem-space-b"),
        change: { action: "create", title: "空间 B", goal: "研发 B" },
      })).space;

      const recordInput = {
        commandId: CommandId.make("her-mem-record-1"),
        change: {
          action: "record" as const,
          scope: { kind: "space" as const, spaceId: spaceA.id },
          kind: "fact" as const,
          body: "Weekly architecture notes always use concise bullet points",
        },
      };
      const recorded = yield* silan.mutateMemoryEntry(owner, recordInput);
      assert.ok(recorded.entry);

      const listed = yield* silan.listMemoryEntries(owner, {});
      expect(listed.entries).toHaveLength(1);
      expect(listed.entries[0]).toMatchObject({
        id: recorded.entry.id,
        conversationId: null,
        source: null,
        origin: "userStated",
        status: "active",
        scope: { kind: "space", spaceId: spaceA.id },
      });

      const movedToB = yield* silan.mutateMemoryEntry(owner, {
        commandId: CommandId.make("her-mem-move-b"),
        change: {
          action: "setScope",
          memoryId: recorded.entry.id,
          expectedRevision: recorded.entry.revision,
          scope: { kind: "space", spaceId: spaceB.id },
        },
      });
      assert.ok(movedToB.entry);

      const staleErr = yield* silan
        .mutateMemoryEntry(owner, {
          commandId: CommandId.make("her-mem-stale"),
          change: {
            action: "revise",
            memoryId: recorded.entry.id,
            expectedRevision: recorded.entry.revision,
            body: "Stale update",
          },
        })
        .pipe(Effect.flip);
      expect(staleErr).toMatchObject({ _tag: "SilanMemoryEntryError", reason: "revisionConflict" });

      const movedGlobal = yield* silan.mutateMemoryEntry(owner, {
        commandId: CommandId.make("her-mem-move-global"),
        change: {
          action: "setScope",
          memoryId: movedToB.entry.id,
          expectedRevision: movedToB.entry.revision,
          scope: { kind: "global" },
        },
      });
      assert.ok(movedGlobal.entry);
      const current = (yield* silan.listMemoryEntries(owner, {})).entries.find(
        (entry) => entry.id === movedGlobal.entry!.id,
      );
      expect(current?.scope).toEqual({ kind: "global" });
      expect(current?.conversationId).toBeNull();

      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        INSERT INTO silan_scope_states VALUES (${environmentId}, 'personal:foreign', 'foreign', 0, 0, ${now}, ${now})
      `;
      yield* memory.record(
        { environmentId, ownerScope: SilanScopeId.make("personal:foreign") },
        {
          scope: { kind: "global" },
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId: SilanPrincipalId.make("foreign") },
          body: "Foreign bullet points",
          now,
        },
      );
      const recalled = yield* memory.search(
        {
          environmentId,
          ownerScope: SilanScopeId.make("personal:local-owner"),
        },
        {
          query: "concise bullet points",
          actor: { kind: "silan", conversationId: SilanConversationId.make("any-conv") },
        },
      );
      expect(recalled.map((entry) => entry.id)).toEqual([movedGlobal.entry.id]);
      expect(
        (yield* silan.listMemoryEntries(owner, {})).entries.some(
          (e) => e.body === "Foreign bullet points",
        ),
      ).toBe(false);
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "lists preferences cross-conversation with spaceId filters and supports pause, resume, and setScope",
  () =>
    Effect.gen(function* () {
      const silan = yield* SilanService.SilanService;
      const memory = yield* SilanMemoryStore;
      const sql = yield* SqlClient.SqlClient;
      yield* registerOwner;

      const spaceA = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("her-u-space-a"),
        change: { action: "create", title: "空间 A", goal: "目标 A" },
      })).space;
      const spaceB = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("her-u-space-b"),
        change: { action: "create", title: "空间 B", goal: "目标 B" },
      })).space;

      const convA = yield* silan.createConversation(owner, {
        commandId: CommandId.make("her-u-conv-a"),
        spaceId: spaceA.id,
        initialMessage: { content: "Remember I prefer concise architecture diagrams" },
      });
      const convB = yield* silan.createConversation(owner, {
        commandId: CommandId.make("her-u-conv-b"),
        spaceId: spaceB.id,
        initialMessage: { content: "I have been dealing with chronic migraine lately" },
      });
      const convLoose = yield* silan.createConversation(owner, {
        commandId: CommandId.make("her-u-conv-loose"),
        initialMessage: { content: "Always give direct feedback first" },
      });
      assert.ok(convA.message && convB.message && convLoose.message);

      const memOwner = {
        environmentId,
        ownerScope: SilanScopeId.make("personal:local-owner"),
      };
      const now = DateTime.formatIso(yield* DateTime.now);

      const activeA = (yield* silan.mutateMemoryEntry(owner, {
        commandId: CommandId.make("her-u-rec-a"),
        change: {
          action: "record",
          scope: { kind: "space", spaceId: spaceA.id },
          kind: "preference",
          body: "Prefers concise architecture diagrams",
        },
      })).entry!;

      const globalU = (yield* silan.mutateMemoryEntry(owner, {
        commandId: CommandId.make("her-u-rec-global"),
        change: {
          action: "record",
          scope: { kind: "global" },
          kind: "preference",
          body: "Prefers direct feedback first",
        },
      })).entry!;

      const sensitiveCandidate = yield* memory.record(memOwner, {
        scope: { kind: "conversation", conversationId: convB.conversation.id, spaceId: spaceB.id },
        conversationId: convB.conversation.id,
        kind: "preference",
        origin: "silanInferred",
        author: { kind: "silan" },
        status: "candidate",
        inferenceCategory: "health",
        body: "Experiences chronic migraines",
        now,
      });
      expect(sensitiveCandidate.status).toBe("candidate");

      const ruleSpaceA = yield* memory.record(memOwner, {
        scope: { kind: "space", spaceId: spaceA.id },
        conversationId: convA.conversation.id,
        kind: "workingRule",
        origin: "userStated",
        author: { kind: "silan" },
        status: "active",
        confirmed: true,
        ruleKey: "statusDraft.format",
        ruleValue: "bullets",
        contextUse: "privateDefault",
        body: "statusDraft.format = bullets",
        now,
      });
      const ruleGlobal = yield* memory.record(memOwner, {
        scope: { kind: "global" },
        conversationId: convLoose.conversation.id,
        kind: "workingRule",
        origin: "userStated",
        author: { kind: "silan" },
        status: "active",
        confirmed: true,
        ruleKey: "reply.format",
        ruleValue: "bullets",
        contextUse: "privateDefault",
        body: "reply.format = bullets",
        now,
      });

      yield* sql`
        INSERT INTO silan_scope_states VALUES (${environmentId}, 'personal:foreign', 'foreign', 0, 0, ${now}, ${now})
      `;
      yield* memory.record(
        { environmentId, ownerScope: SilanScopeId.make("personal:foreign") },
        {
          scope: { kind: "global" },
          kind: "preference",
          origin: "userStated",
          author: { kind: "user", principalId: SilanPrincipalId.make("foreign") },
          body: "Foreign understanding",
          now,
        },
      );

      // "Her page" list returns all owner entries across spaces (not context-isolated).
      const allListed = yield* silan.listMemoryEntries(owner, {});
      expect(new Set(allListed.entries.map((entry) => entry.id))).toEqual(
        new Set([activeA.id, globalU.id, sensitiveCandidate.id, ruleSpaceA.id, ruleGlobal.id]),
      );
      expect(
        new Set(
          (yield* silan.listMemoryEntries(owner, { spaceId: spaceA.id })).entries.map(
            (entry) => entry.id,
          ),
        ),
      ).toEqual(new Set([activeA.id, ruleSpaceA.id]));
      expect(
        new Set(
          (yield* silan.listMemoryEntries(owner, { scopeKind: "global" })).entries.map(
            (entry) => entry.id,
          ),
        ),
      ).toEqual(new Set([globalU.id, ruleGlobal.id]));

      const loadDisclosure = (conversationId: SilanConversationId, spaceId: SilanSpaceId | null) =>
        memory.loadDisclosureContext(memOwner, { conversationId, spaceId });

      const searchIds = (
        query: string,
        conversationId: SilanConversationId,
        spaceId: SilanSpaceId | null,
      ) =>
        memory
          .search(memOwner, {
            query,
            actor: { kind: "silan", conversationId, ...(spaceId ? { spaceId } : {}) },
          })
          .pipe(Effect.map((entries) => entries.map((entry) => entry.id)));

      // Space A sees Space A + global entries and working rules.
      const ctxA = yield* loadDisclosure(convA.conversation.id, spaceA.id);
      expect(new Set(ctxA.workingDefaults.map((r) => `${r.artifact}.${r.dimension}`))).toEqual(
        new Set(["statusDraft.format", "reply.format"]),
      );
      expect(
        yield* searchIds("concise architecture diagrams", convA.conversation.id, spaceA.id),
      ).toEqual([activeA.id]);

      // Space B must NOT receive Space A's preferences or working rules; only global.
      const ctxB = yield* loadDisclosure(convB.conversation.id, spaceB.id);
      expect(ctxB.workingDefaults.map((r) => `${r.artifact}.${r.dimension}`)).toEqual([
        "reply.format",
      ]);
      expect(
        yield* searchIds("concise architecture diagrams", convB.conversation.id, spaceB.id),
      ).toEqual([]);
      expect(yield* searchIds("direct feedback", convB.conversation.id, spaceB.id)).toEqual([
        globalU.id,
      ]);
      expect(yield* searchIds("chronic migraines", convB.conversation.id, spaceB.id)).toEqual([]);

      // Loose (spaceless) topic only sees global entries and working rules.
      const ctxLoose = yield* loadDisclosure(convLoose.conversation.id, null);
      expect(ctxLoose.workingDefaults.map((r) => `${r.artifact}.${r.dimension}`)).toEqual([
        "reply.format",
      ]);
      expect(
        yield* searchIds("concise architecture diagrams", convLoose.conversation.id, null),
      ).toEqual([]);

      // Pause excludes entry from recall in its own Space A; stale revision conflicts.
      const paused = (yield* silan.mutateMemoryEntry(owner, {
        commandId: CommandId.make("her-u-pause"),
        change: {
          action: "pause",
          memoryId: activeA.id,
          expectedRevision: activeA.revision,
        },
      })).entry!;
      expect(paused.status).toBe("paused");
      expect(
        yield* searchIds("concise architecture diagrams", convA.conversation.id, spaceA.id),
      ).toEqual([]);

      const staleResume = yield* silan
        .mutateMemoryEntry(owner, {
          commandId: CommandId.make("her-u-stale"),
          change: {
            action: "resume",
            memoryId: activeA.id,
            expectedRevision: activeA.revision,
          },
        })
        .pipe(Effect.flip);
      expect(staleResume).toMatchObject({
        _tag: "SilanMemoryEntryError",
        reason: "revisionConflict",
      });

      const movedPaused = (yield* silan.mutateMemoryEntry(owner, {
        commandId: CommandId.make("her-u-move-b"),
        change: {
          action: "setScope",
          memoryId: paused.id,
          expectedRevision: paused.revision,
          scope: { kind: "space", spaceId: spaceB.id },
        },
      })).entry!;
      expect(movedPaused.scope).toEqual({ kind: "space", spaceId: spaceB.id });
      expect(movedPaused.status).toBe("paused");
      expect(
        yield* searchIds("concise architecture diagrams", convB.conversation.id, spaceB.id),
      ).toEqual([]);

      const resumed = (yield* silan.mutateMemoryEntry(owner, {
        commandId: CommandId.make("her-u-resume"),
        change: {
          action: "resume",
          memoryId: movedPaused.id,
          expectedRevision: movedPaused.revision,
        },
      })).entry!;
      expect(resumed.status).toBe("active");
      expect(
        yield* searchIds("concise architecture diagrams", convB.conversation.id, spaceB.id),
      ).toEqual([resumed.id]);
      expect(
        yield* searchIds("concise architecture diagrams", convA.conversation.id, spaceA.id),
      ).toEqual([]);

      const movedGlobal = (yield* silan.mutateMemoryEntry(owner, {
        commandId: CommandId.make("her-u-move-global"),
        change: {
          action: "setScope",
          memoryId: resumed.id,
          expectedRevision: resumed.revision,
          scope: { kind: "global" },
        },
      })).entry!;
      expect(movedGlobal.scope).toEqual({ kind: "global" });
      expect(
        yield* searchIds("concise architecture diagrams", convA.conversation.id, spaceA.id),
      ).toEqual([movedGlobal.id]);
      expect(
        yield* searchIds("concise architecture diagrams", convB.conversation.id, spaceB.id),
      ).toEqual([movedGlobal.id]);
      expect(
        yield* searchIds("concise architecture diagrams", convLoose.conversation.id, null),
      ).toEqual([movedGlobal.id]);
      expect(
        new Set(
          (yield* silan.listMemoryEntries(owner, { scopeKind: "global" })).entries.map(
            (entry) => entry.id,
          ),
        ),
      ).toEqual(new Set([movedGlobal.id, globalU.id, ruleGlobal.id]));
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "lists work across conversations with spaceId, status (including expired), and owner-scope filters",
  () =>
    Effect.gen(function* () {
      const silan = yield* SilanService.SilanService;
      const sql = yield* SqlClient.SqlClient;
      yield* registerOwner;

      const spaceA = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("her-w-space-a"),
        change: { action: "create", title: "空间 A", goal: "研发 A" },
      })).space;
      const spaceB = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("her-w-space-b"),
        change: { action: "create", title: "空间 B", goal: "研发 B" },
      })).space;

      const convA = yield* silan.createConversation(owner, {
        commandId: CommandId.make("her-w-conv-a"),
        spaceId: spaceA.id,
        initialMessage: { content: "A work" },
      });
      const convB = yield* silan.createConversation(owner, {
        commandId: CommandId.make("her-w-conv-b"),
        spaceId: spaceB.id,
        initialMessage: { content: "B work" },
      });
      const convGlobal = yield* silan.createConversation(owner, {
        commandId: CommandId.make("her-w-conv-g"),
        initialMessage: { content: "Global work" },
      });
      assert.ok(convA.message && convB.message && convGlobal.message);

      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const futureIso = DateTime.formatIso(DateTime.add(now, { hours: 1 }));
      const futureMs = DateTime.toEpochMillis(DateTime.add(now, { hours: 1 }));
      const pastIso = DateTime.formatIso(DateTime.subtract(now, { hours: 1 }));
      const pastMs = DateTime.toEpochMillis(DateTime.subtract(now, { hours: 1 }));

      const seedRun = (
        runId: string,
        convId: SilanConversationId,
        inputMessageId: string,
        ownerScope = "personal:local-owner",
      ) => sql`
        INSERT INTO silan_runs (
          run_id, environment_id, owner_scope, conversation_id, input_message_id, session_id,
          scope_context_epoch, materials_json, material_names_json, status, text, sequence, created_at
        ) VALUES (
          ${runId}, ${environmentId}, ${ownerScope}, ${convId}, ${inputMessageId}, 'session-1',
          0, '[]', '[]', 'completed', '', 0, ${nowIso}
        )
      `;

      const seedWork = (entry: {
        readonly id: string;
        readonly conversationId: SilanConversationId;
        readonly runId: string;
        readonly spaceId: SilanSpaceId | null;
        readonly status: "proposed" | "approved" | "completed";
        readonly expiresAt: string;
        readonly expiresAtMs: number;
        readonly ownerScope?: string;
        readonly principalId?: string;
      }) => {
        const ownerScope = SilanScopeId.make(entry.ownerScope ?? "personal:local-owner");
        const principalId = SilanPrincipalId.make(entry.principalId ?? "local-owner");
        const work: SilanWork = {
          id: SilanWorkId.make(entry.id),
          conversationId: entry.conversationId,
          environmentId,
          principalId,
          ownerScope,
          ...(entry.spaceId === null ? {} : { spaceId: entry.spaceId }),
          title: entry.id,
          goal: `Goal for ${entry.id}`,
          categories: ["read"],
          budget: 1,
          inputs: [],
          executor: { kind: "t3Provider" },
          resource: { kind: "sandboxDirectory", directory: "silan/work" },
          expiresAt: entry.expiresAt,
          status: entry.status,
          revision: SilanRevision.make(1),
        };
        return sql`
          INSERT INTO silan_work (
            id, environment_id, owner_scope, principal_id, conversation_id, source_run_id,
            expires_at_ms, status, work_json, space_id, mount_id
          ) VALUES (
            ${work.id}, ${environmentId}, ${ownerScope}, ${principalId}, ${work.conversationId},
            ${SilanRunId.make(entry.runId)}, ${entry.expiresAtMs}, ${work.status},
            ${encodeWorkJson(work)}, ${entry.spaceId}, NULL
          )
        `;
      };

      const workADone = "a1".repeat(16);
      const workALive = "a2".repeat(16);
      const workBApproved = "b1".repeat(16);
      const workGExpired = "e1".repeat(16);
      const workForeign = "f1".repeat(16);

      yield* seedRun("run-a", convA.conversation.id, convA.message.id);
      yield* seedRun("run-b", convB.conversation.id, convB.message.id);
      yield* seedRun("run-g", convGlobal.conversation.id, convGlobal.message.id);
      yield* seedWork({
        id: workADone,
        conversationId: convA.conversation.id,
        runId: "run-a",
        spaceId: spaceA.id,
        status: "completed",
        expiresAt: futureIso,
        expiresAtMs: futureMs,
      });
      yield* seedWork({
        id: workALive,
        conversationId: convA.conversation.id,
        runId: "run-a",
        spaceId: spaceA.id,
        status: "proposed",
        expiresAt: futureIso,
        expiresAtMs: futureMs,
      });
      yield* seedWork({
        id: workBApproved,
        conversationId: convB.conversation.id,
        runId: "run-b",
        spaceId: spaceB.id,
        status: "approved",
        expiresAt: futureIso,
        expiresAtMs: futureMs,
      });
      yield* seedWork({
        id: workGExpired,
        conversationId: convGlobal.conversation.id,
        runId: "run-g",
        spaceId: null,
        status: "proposed",
        expiresAt: pastIso,
        expiresAtMs: pastMs,
      });

      yield* sql`
        INSERT INTO silan_scope_states VALUES (${environmentId}, 'personal:foreign', 'foreign', 0, 0, ${nowIso}, ${nowIso})
      `;
      yield* sql`
        INSERT INTO silan_conversations (
          environment_id, conversation_id, owner_scope, created_by_principal_id, lifecycle,
          revision, message_count, created_sequence, created_at, updated_at
        ) VALUES (${environmentId}, 'foreign-w-conv', 'personal:foreign', 'foreign', 'active', 1, 1, 1, ${nowIso}, ${nowIso})
      `;
      yield* sql`
        INSERT INTO silan_conversation_messages (
          environment_id, owner_scope, conversation_id, message_id, author_principal_id,
          kind, ordinal, sequence, content, lifecycle, revision, created_at, updated_at
        ) VALUES (
          ${environmentId}, 'personal:foreign', 'foreign-w-conv', 'foreign-msg-1', 'foreign',
          'user', 1, 1, 'Foreign work', 'active', 1, ${nowIso}, ${nowIso}
        )
      `;
      yield* seedRun(
        "run-foreign",
        SilanConversationId.make("foreign-w-conv"),
        "foreign-msg-1",
        "personal:foreign",
      );
      yield* seedWork({
        id: workForeign,
        conversationId: SilanConversationId.make("foreign-w-conv"),
        runId: "run-foreign",
        spaceId: null,
        status: "completed",
        expiresAt: futureIso,
        expiresAtMs: futureMs,
        ownerScope: "personal:foreign",
        principalId: "foreign",
      });

      const all = yield* silan.listWork(owner, {});
      expect(new Set(all.works.map((w) => w.id))).toEqual(
        new Set([workADone, workALive, workBApproved, workGExpired]),
      );
      expect(
        new Set((yield* silan.listWork(owner, { spaceId: spaceA.id })).works.map((w) => w.id)),
      ).toEqual(new Set([workADone, workALive]));
      expect(
        (yield* silan.listWork(owner, { spaceId: null })).works.map((w) => [w.id, w.status]),
      ).toEqual([[workGExpired, "expired"]]);
      expect(
        (yield* silan.listWork(owner, { statuses: ["completed"] })).works.map((w) => w.id),
      ).toEqual([workADone]);
      expect(
        (yield* silan.listWork(owner, { spaceId: spaceB.id, statuses: ["approved"] })).works.map(
          (w) => w.id,
        ),
      ).toEqual([workBApproved]);
      expect(
        (yield* silan.listWork(owner, { statuses: ["proposed"] })).works.map((w) => w.id),
      ).toEqual([workALive]);
      expect(
        (yield* silan.listWork(owner, { statuses: ["expired"] })).works.map((w) => w.id),
      ).toEqual([workGExpired]);
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "updates Bot group spaceId with scope/candidate validation, temporary Bot guard, and non-retroactive Work routing",
  () => {
    let nextTool:
      | { readonly name: string; readonly arguments: Record<string, unknown> }
      | undefined;
    const toolOutputs: Array<string> = [];

    const scriptedModelLayer = Layer.succeed(SilanModelDriver, {
      binding: Effect.succeed({
        selection: { instanceId: "openai" as never, model: "gpt-test" },
        stream: (request: SilanModelRequest) => {
          const lastTool = [...request.messages].reverse().find((msg) => msg.role === "tool");
          if (lastTool && lastTool.role === "tool") {
            toolOutputs.push(lastTool.content);
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "gpt-test" },
              { type: "textDelta", text: "Done." },
              { type: "completed", finishReason: "stop" },
            ]);
          }
          if (nextTool) {
            const call = nextTool;
            nextTool = undefined;
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "gpt-test" },
              {
                type: "toolCallCompleted",
                index: 0,
                toolCallId: `call-grp-${toolOutputs.length}`,
                toolName: call.name,
                arguments: call.arguments as never,
              },
              { type: "completed", finishReason: "tool_calls" },
            ]);
          }
          return Stream.fromIterable<SilanModelStreamEvent>([
            { type: "responseStarted", model: "gpt-test" },
            { type: "textDelta", text: "OK" },
            { type: "completed", finishReason: "stop" },
          ]);
        },
      }),
    });

    const baseProposal = {
      title: "群委派任务",
      goal: "按群所属空间选择执行位置",
      askUser: true,
      approvalReason: "验证空间切换后的新任务路由",
      categories: ["read", "write"],
      budget: 1,
      expiresInMinutes: 30,
      acceptance: [
        {
          description: "文件存在",
          check: { kind: "fileExists", path: "README.md" },
        },
      ],
    };

    return Effect.gen(function* () {
      const silan = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const sql = yield* SqlClient.SqlClient;
      yield* registerOwner;

      const spaceA = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("grp-sp-a"),
        change: { action: "create", title: "空间 A", goal: "前端空间" },
      })).space;
      const spaceB = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("grp-sp-b"),
        change: { action: "create", title: "空间 B", goal: "后端空间" },
      })).space;

      const mountA = (yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("grp-mnt-a"),
        change: {
          action: "attachProject",
          spaceId: spaceA.id,
          projectId: ProjectId.make("proj-web"),
        },
      })).mount!;
      const mountB = (yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("grp-mnt-b"),
        change: {
          action: "attachProject",
          spaceId: spaceB.id,
          projectId: ProjectId.make("proj-api"),
        },
      })).mount!;

      // Unadopted candidate space in the same scope and an active space in another ownerScope.
      const candidateSeedConv = yield* silan.createConversation(owner, {
        commandId: CommandId.make("grp-cand-conv"),
        title: "候选空间来源对话",
        initialMessage: { content: "帮我先记一个候选空间" },
      });
      assert.ok(candidateSeedConv.message);
      const candidateSpace = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("grp-sp-cand"),
        conversationId: candidateSeedConv.conversation.id,
        change: {
          action: "create",
          title: "未采纳候选空间",
          goal: "仅建议，尚未采纳",
          origin: "silanInferred",
          sourceMessageId: candidateSeedConv.message.id,
        },
      })).space;
      expect(candidateSpace.status).toBe("candidate");

      const foreignSpaceId = SilanSpaceId.make("space-foreign-owner");
      const otherEnvSpaceId = SilanSpaceId.make("space-other-env");
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        INSERT INTO silan_scope_states VALUES (${environmentId}, 'personal:foreign', 'foreign', 0, 0, ${nowIso}, ${nowIso})
      `;
      yield* sql`
        INSERT INTO silan_spaces (
          environment_id, owner_scope, space_id, author_principal_id, revision,
          title, goal, origin, status, adopted, created_at, updated_at
        ) VALUES (
          ${environmentId}, 'personal:foreign', ${foreignSpaceId}, 'foreign', 1,
          '他人空间', '跨 ownerScope', 'userStated', 'active', 1, ${nowIso}, ${nowIso}
        )
      `;
      yield* sql`
        INSERT INTO silan_scope_states VALUES ('other-env', ${spaceA.ownerScope}, ${spaceA.authorPrincipalId}, 0, 0, ${nowIso}, ${nowIso})
      `;
      yield* sql`
        INSERT INTO silan_spaces (
          environment_id, owner_scope, space_id, author_principal_id, revision,
          title, goal, origin, status, adopted, created_at, updated_at
        ) VALUES (
          'other-env', ${spaceA.ownerScope}, ${otherEnvSpaceId}, ${spaceA.authorPrincipalId}, 1,
          '他机空间', '跨 environmentId', 'userStated', 'active', 1, ${nowIso}, ${nowIso}
        )
      `;

      const permanentBot = (yield* silan.mutateBot(owner, {
        commandId: CommandId.make("grp-bot-perm"),
        change: {
          action: "create",
          name: "常驻协作者",
          summary: "可跨空间协作",
          tenancy: "permanent",
          defaultRunner: {
            kind: "codingCli",
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5",
          },
          spaceMemberships: [
            { spaceId: spaceA.id, role: "member" },
            { spaceId: spaceB.id, role: "member" },
          ],
        },
      })).bot;
      const tempBotA = (yield* silan.mutateBot(owner, {
        commandId: CommandId.make("grp-bot-temp-a"),
        change: {
          action: "create",
          name: "空间 A 临时帮手",
          summary: "锁定在空间 A",
          tenancy: "temporary",
          spaceId: spaceA.id,
          defaultRunner: {
            kind: "codingCli",
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5",
          },
        },
      })).bot;

      const groupConv = yield* silan.createConversation(owner, {
        commandId: CommandId.make("grp-conv"),
        spaceId: spaceA.id,
        title: "群主对话",
      });
      let group = (yield* silan.mutateBotGroup(owner, {
        commandId: CommandId.make("grp-create"),
        change: {
          action: "create",
          title: "研发群",
          goal: "一起交付功能",
          spaceId: spaceA.id,
          conversationId: groupConv.conversation.id,
          lead: { kind: "silan" },
          members: [
            { botId: permanentBot.id, role: "helper" },
            { botId: tempBotA.id, role: "reviewer" },
          ],
        },
      })).group;
      expect(group.spaceId).toBe(spaceA.id);

      // 1. In-flight Work proposed while in Space A binds to spaceA + mountA.
      nextTool = { name: "proposeWork", arguments: { ...baseProposal, title: "旧空间任务" } };
      yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("grp-turn-a"),
        conversationId: groupConv.conversation.id,
        expectedRevision: groupConv.conversation.revision,
        content: "在空间 A 派第一个任务",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      const worksInA = (yield* silan.listWork(owner, { conversationId: groupConv.conversation.id }))
        .works;
      expect(worksInA).toHaveLength(1);
      const inFlightWork = worksInA[0]!;
      expect(inFlightWork.spaceId).toBe(spaceA.id);
      expect(inFlightWork.mountId).toBe(mountA.id);

      // 2. Omitting spaceId preserves current spaceId.
      group = (yield* silan.mutateBotGroup(owner, {
        commandId: CommandId.make("grp-rename-only"),
        change: {
          action: "update",
          groupId: group.id,
          expectedRevision: group.revision,
          title: "研发群（改名）",
        },
      })).group;
      expect(group.title).toBe("研发群（改名）");
      expect(group.spaceId).toBe(spaceA.id);

      // 3. Reject candidate space, foreign ownerScope / environmentId space, and missing space.
      for (const [cmd, badSpaceId] of [
        ["grp-move-cand", candidateSpace.id],
        ["grp-move-foreign", foreignSpaceId],
        ["grp-move-other-env", otherEnvSpaceId],
        ["grp-move-missing", SilanSpaceId.make("space-does-not-exist")],
      ] as const) {
        const err = yield* silan
          .mutateBotGroup(owner, {
            commandId: CommandId.make(cmd),
            change: {
              action: "update",
              groupId: group.id,
              expectedRevision: group.revision,
              spaceId: badSpaceId,
            },
          })
          .pipe(Effect.flip);
        expect(err).toMatchObject({ _tag: "SilanBotError", reason: "spaceNotFound" });
      }

      // 4. Reject moving to Space B or standalone while a Space-A-locked temporary Bot remains in the group.
      for (const [cmd, nextSpace] of [
        ["grp-move-temp-b", spaceB.id],
        ["grp-move-temp-null", null],
      ] as const) {
        const err = yield* silan
          .mutateBotGroup(owner, {
            commandId: CommandId.make(cmd),
            change: {
              action: "update",
              groupId: group.id,
              expectedRevision: group.revision,
              spaceId: nextSpace,
            },
          })
          .pipe(Effect.flip);
        expect(err).toMatchObject({ _tag: "SilanBotError", reason: "crossSpaceForbidden" });
      }

      // 5. Removing the space-locked temporary Bot in the same update allows moving Space A -> Space B.
      group = (yield* silan.mutateBotGroup(owner, {
        commandId: CommandId.make("grp-move-to-b"),
        change: {
          action: "update",
          groupId: group.id,
          expectedRevision: group.revision,
          spaceId: spaceB.id,
          members: [{ botId: permanentBot.id, role: "helper" }],
        },
      })).group;
      expect(group.spaceId).toBe(spaceB.id);
      const [dbRowB] = yield* sql<{ readonly spaceId: string | null }>`
        SELECT space_id AS spaceId FROM silan_bot_groups WHERE group_id = ${group.id}
      `;
      expect(dbRowB?.spaceId).toBe(spaceB.id);
      const convAfterB = (yield* silan.getConversation(owner, {
        conversationId: groupConv.conversation.id,
      })).conversation;
      expect(convAfterB.spaceId).toBe(spaceB.id);

      // 6. Existing in-flight Work keeps Space A + mountA; subsequent Work routes to Space B + mountB.
      nextTool = { name: "proposeWork", arguments: { ...baseProposal, title: "新空间任务" } };
      const turnB = yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("grp-turn-b"),
        conversationId: groupConv.conversation.id,
        expectedRevision: convAfterB.revision,
        content: "换到空间 B 后派新任务",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      const worksAfterB = (yield* silan.listWork(owner, {
        conversationId: groupConv.conversation.id,
      })).works;
      const oldWorkAfterMove = worksAfterB.find((w) => w.id === inFlightWork.id)!;
      const newWorkAfterMove = worksAfterB.find((w) => w.id !== inFlightWork.id)!;
      expect(oldWorkAfterMove.spaceId).toBe(spaceA.id);
      expect(oldWorkAfterMove.mountId).toBe(mountA.id);
      expect(newWorkAfterMove.spaceId).toBe(spaceB.id);
      expect(newWorkAfterMove.mountId).toBe(mountB.id);

      // Old space's mount is rejected after move.
      nextTool = {
        name: "proposeWork",
        arguments: { ...baseProposal, title: "误用旧挂载", mountId: mountA.id },
      };
      yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("grp-turn-b-old-mount"),
        conversationId: groupConv.conversation.id,
        expectedRevision: turnB.conversation.revision,
        content: "试图继续使用旧空间挂载",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      expect(JSON.parse(toolOutputs.at(-1) ?? "{}")).toMatchObject({
        error: "crossSpaceForbidden",
      });

      // 7. Passing spaceId: null moves the group out to standalone without touching existing Work.
      group = (yield* silan.mutateBotGroup(owner, {
        commandId: CommandId.make("grp-move-standalone"),
        change: {
          action: "update",
          groupId: group.id,
          expectedRevision: group.revision,
          spaceId: null,
        },
      })).group;
      expect(group.spaceId).toBeNull();
      const [dbRowNull] = yield* sql<{ readonly spaceId: string | null }>`
        SELECT space_id AS spaceId FROM silan_bot_groups WHERE group_id = ${group.id}
      `;
      expect(dbRowNull?.spaceId).toBeNull();
      const convAfterNull = (yield* silan.getConversation(owner, {
        conversationId: groupConv.conversation.id,
      })).conversation;
      expect(convAfterNull.spaceId).toBeNull();
      const worksAfterNull = (yield* silan.listWork(owner, {
        conversationId: groupConv.conversation.id,
      })).works;
      expect(worksAfterNull.find((w) => w.id === inFlightWork.id)).toMatchObject({
        spaceId: spaceA.id,
        mountId: mountA.id,
      });
      expect(worksAfterNull.find((w) => w.id === newWorkAfterMove.id)).toMatchObject({
        spaceId: spaceB.id,
        mountId: mountB.id,
      });

      // 8. A legacy/Bot-led group without conversationId can lazily bind one once, syncing spaceId,
      // and rejects re-binding to a different conversation.
      let botLedGroup = (yield* silan.mutateBotGroup(owner, {
        commandId: CommandId.make("grp-bot-led-create"),
        change: {
          action: "create",
          title: "Bot 负责群",
          spaceId: spaceB.id,
          lead: { kind: "bot", botId: permanentBot.id },
          members: [{ botId: permanentBot.id, role: "helper" }],
        },
      })).group;
      expect(botLedGroup.conversationId).toBeNull();
      const lazyConv = (yield* silan.createConversation(owner, {
        commandId: CommandId.make("grp-lazy-conv"),
        title: "延迟绑定的群对话",
      })).conversation;
      botLedGroup = (yield* silan.mutateBotGroup(owner, {
        commandId: CommandId.make("grp-lazy-bind"),
        change: {
          action: "update",
          groupId: botLedGroup.id,
          expectedRevision: botLedGroup.revision,
          conversationId: lazyConv.id,
        },
      })).group;
      expect(botLedGroup.conversationId).toBe(lazyConv.id);
      expect(
        (yield* silan.getConversation(owner, { conversationId: lazyConv.id })).conversation.spaceId,
      ).toBe(spaceB.id);
      const rebindErr = yield* silan
        .mutateBotGroup(owner, {
          commandId: CommandId.make("grp-lazy-rebind-fail"),
          change: {
            action: "update",
            groupId: botLedGroup.id,
            expectedRevision: botLedGroup.revision,
            conversationId: groupConv.conversation.id,
          },
        })
        .pipe(Effect.flip);
      expect(rebindErr).toMatchObject({ _tag: "SilanBotError", reason: "invalidTransition" });
    }).pipe(
      Effect.provide(
        makeTestLayer(
          makeStatefulProjectServiceLayer([
            { id: "proj-web", title: "Web App", workspaceRoot: "/workspace/web" },
            { id: "proj-api", title: "API Server", workspaceRoot: "/workspace/api" },
          ]),
          scriptedModelLayer,
        ),
      ),
    );
  },
);

it.effect(
  "injects active Group context via SilanContext without a seed user message and drains queued follow-up messages",
  () => {
    const seenContexts: Array<{
      readonly currentGroup?: {
        readonly groupId?: string;
        readonly title?: string;
        readonly goal?: string | null;
        readonly lead?: unknown;
        readonly members?: ReadonlyArray<{
          readonly botId: string;
          readonly name: string;
          readonly role: string;
          readonly summary?: string;
        }>;
      };
    }> = [];
    const seenUserMessages: Array<ReadonlyArray<string>> = [];
    let callIndex = 0;

    return Effect.gen(function* () {
      const firstStreaming = yield* Deferred.make<void>();
      const releaseFirst = yield* Deferred.make<void>();

      const scriptedModelLayer = Layer.succeed(SilanModelDriver, {
        binding: Effect.succeed({
          selection: { instanceId: "openai" as never, model: "gpt-test" },
          stream: (request: SilanModelRequest) => {
            callIndex += 1;
            const currentCall = callIndex;
            const dynamicMsg = request.messages.find(
              (msg, index) => index > 0 && msg.role === "system",
            );
            if (dynamicMsg && typeof dynamicMsg.content === "string") {
              try {
                seenContexts.push(JSON.parse(dynamicMsg.content) as (typeof seenContexts)[number]);
              } catch {
                // ignore
              }
            }
            seenUserMessages.push(
              request.messages
                .filter((msg) => msg.role === "user")
                .map((msg) => (typeof msg.content === "string" ? msg.content : "")),
            );
            if (currentCall === 1) {
              return Stream.concat(
                Stream.fromIterable<SilanModelStreamEvent>([
                  { type: "responseStarted", model: "gpt-test" },
                  { type: "textDelta", text: "你好，我是 Silan。" },
                ]),
                Stream.fromEffect(
                  Deferred.succeed(firstStreaming, undefined).pipe(
                    Effect.andThen(Deferred.await(releaseFirst)),
                  ),
                ).pipe(
                  Stream.flatMap(() =>
                    Stream.make<SilanModelStreamEvent[]>({
                      type: "completed",
                      finishReason: "stop",
                    }),
                  ),
                ),
              );
            }
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "gpt-test" },
              { type: "textDelta", text: "大家好，收到你的排队消息了。" },
              { type: "completed", finishReason: "stop" },
            ]);
          },
        }),
      });

      yield* Effect.gen(function* () {
        const silan = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner;

        const qaBot = (yield* silan.mutateBot(owner, {
          commandId: CommandId.make("grp-ctx-qa-bot"),
          change: {
            action: "create",
            name: "质量核查员",
            summary: "负责只读质量核查",
            tenancy: "permanent",
            defaultRunner: {
              kind: "codingCli",
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5",
            },
          },
        })).bot;

        // Group conversation is created WITHOUT an initial seed user message.
        const groupConv = yield* silan.createConversation(owner, {
          commandId: CommandId.make("grp-ctx-conv"),
          title: "不知道",
        });
        expect(groupConv.message).toBeUndefined();
        expect(groupConv.conversation.messageCount).toBe(0);

        const group = (yield* silan.mutateBotGroup(owner, {
          commandId: CommandId.make("grp-ctx-create"),
          change: {
            action: "create",
            title: "不知道",
            goal: "验证群上下文不注入假用户消息",
            conversationId: groupConv.conversation.id,
            lead: { kind: "silan" },
            members: [{ botId: qaBot.id, role: "reviewer" }],
          },
        })).group;

        const workers = yield* runtime.work("foreground").pipe(Effect.forkScoped);

        const turn1 = yield* silan.appendUserMessage(owner, {
          commandId: CommandId.make("grp-ctx-msg-1"),
          conversationId: groupConv.conversation.id,
          expectedRevision: groupConv.conversation.revision,
          content: "@Silan 你好",
          runRequest: { materials: [] },
        });
        expect(turn1.runId).toBeDefined();

        // Wait until Run 1 is mid-stream, then queue "大家好" while Silan is replying.
        yield* Deferred.await(firstStreaming);
        const turn2 = yield* silan.appendUserMessage(owner, {
          commandId: CommandId.make("grp-ctx-msg-2"),
          conversationId: groupConv.conversation.id,
          expectedRevision: turn1.conversation.revision,
          content: "大家好",
          runRequest: { materials: [] },
        });
        expect(turn2.runId).toBeDefined();
        expect(turn2.message.steering).toBe(true);

        // Release Run 1 and verify the live foreground worker immediately drains and commits Run 2 ("大家好").
        yield* Deferred.succeed(releaseFirst, undefined);
        const settledRun2 = yield* silan
          .subscribeRuns(owner, { conversationId: groupConv.conversation.id, afterSequence: 0 })
          .pipe(
            Stream.filter(
              (event) =>
                event.type === "runUpdated" &&
                event.run.id === turn2.runId &&
                event.run.status === "completed",
            ),
            Stream.runHead,
          );
        expect(Option.isSome(settledRun2)).toBe(true);

        const detail = yield* silan.getConversation(owner, {
          conversationId: groupConv.conversation.id,
          includeRuns: true,
        });
        expect(detail.messages.toReversed().map((m) => m.content)).toEqual([
          "@Silan 你好",
          "大家好",
        ]);
        const run1 = detail.runs?.find((r) => r.id === turn1.runId);
        const run2 = detail.runs?.find((r) => r.id === turn2.runId);
        expect(run1).toMatchObject({ status: "completed", text: "你好，我是 Silan。" });
        expect(run2).toMatchObject({
          status: "completed",
          text: "大家好，收到你的排队消息了。",
        });
        expect(run2?.steering).toBeUndefined();

        // Group metadata MUST arrive via SilanContext system channel, never as a user bubble.
        expect(seenContexts[0]?.currentGroup).toMatchObject({
          groupId: group.id,
          title: "不知道",
          goal: "验证群上下文不注入假用户消息",
          lead: { kind: "silan" },
          members: [
            expect.objectContaining({
              botId: qaBot.id,
              name: "质量核查员",
              role: "reviewer",
              summary: "负责只读质量核查",
            }),
          ],
        });
        expect(seenUserMessages[0]).toEqual(["@Silan 你好"]);

        yield* Fiber.interrupt(workers);
      }).pipe(
        Effect.provide(makeTestLayer(makeStatefulProjectServiceLayer([]), scriptedModelLayer)),
      );
    });
  },
);

it.effect(
  "routes Space mount project lookups and bootstrap through SilanExecutionPort without ProjectService",
  () => {
    const spaceOwner = {
      environmentId,
      ownerScope: SilanScopeId.make("owner:port-test"),
      principalId: SilanPrincipalId.make("principal:port-test"),
    };
    const existingId = ProjectId.make("proj-port-existing");
    const makePortLayer = (
      projectsAvailable: boolean,
      bootstrapProject?: SilanExecutionPort["Service"]["bootstrapProject"],
    ) => {
      const now = DateTime.makeUnsafe("2026-11-30T00:00:00.000Z");
      const existing = makeProjectRecord(existingId, "Port Repo", "/workspace/port-repo", now);
      const portLayer = Layer.mock(SilanExecutionPort)({
        available: {
          providerAdapters: false,
          providerRegistry: false,
          attachments: false,
          projects: projectsAvailable,
          gitWorktrees: false,
          gitWorkflow: false,
          threadLaunch: false,
          orchestration: false,
        },
        listProjects: () => Effect.succeed([existing]),
        getProject: (id) =>
          Effect.succeed(id === existingId ? Option.some(existing) : Option.none()),
        bootstrapProject:
          bootstrapProject ??
          (() => Effect.succeed({ project: existing, created: false as const })),
      });
      return silanSpacesLayer.pipe(
        Layer.provideMerge(SilanStore.layer.pipe(Layer.provideMerge(AuthSessions.layer))),
        Layer.provideMerge(Layer.merge(SilanRunStore.layer, SilanOutbox.layer)),
        Layer.provide(portLayer),
        Layer.provide(Layer.merge(identityLayer, NodeCrypto.layer)),
        Layer.provideMerge(SqlitePersistence.layerMemory),
      );
    };

    return Effect.gen(function* () {
      // 1. Unavailable projects backend degrades listMountableProjects and fails mount writes.
      yield* Effect.gen(function* () {
        const spaces = yield* SilanSpaces;
        const created = yield* spaces.mutate(
          Effect.succeed(spaceOwner),
          {
            commandId: CommandId.make("port-unavail-space"),
            change: { action: "create", title: "No Projects", goal: "Test unavailable port" },
          },
          "client",
        );
        expect((yield* spaces.listMountableProjects(spaceOwner)).projects).toEqual([]);
        const attachErr = yield* Effect.flip(
          spaces.mutateMount(Effect.succeed(spaceOwner), {
            commandId: CommandId.make("port-unavail-attach"),
            change: {
              action: "attachProject",
              spaceId: created.result.space.id,
              projectId: existingId,
            },
          }),
        );
        expect(attachErr).toMatchObject({ _tag: "SilanSpaceError", reason: "projectFailed" });
      }).pipe(Effect.provide(makePortLayer(false)));

      // 2. Conflict reuses conflictingProjectId; wrapped cause errors map to domain reasons.
      const bootstrapBehavior: SilanExecutionPort["Service"]["bootstrapProject"] = (input) => {
        if (input.workspaceRoot === "/workspace/conflict") {
          return Effect.fail(
            new SilanExecutionProjectConflictError({
              conflictingProjectId: existingId,
              cause: new Error("conflict"),
            }),
          );
        }
        if (input.workspaceRoot === "/workspace/invalid") {
          return Effect.fail(
            new SilanExecutionError({
              operation: "bootstrapProject",
              reason: "failed",
              cause: { _tag: "ProjectInvalidError", message: "bad root" },
            }),
          );
        }
        if (input.workspaceRoot === "/workspace/normalize-fail") {
          return Effect.fail(
            new SilanExecutionError({
              operation: "bootstrapProject",
              reason: "failed",
              cause: {
                _tag: "ProjectOperationError",
                operation: "normalize-workspace",
                message: "missing dir",
              },
            }),
          );
        }
        return Effect.fail(
          new SilanExecutionError({
            operation: "bootstrapProject",
            reason: "failed",
            cause: new Error("unexpected"),
          }),
        );
      };

      yield* Effect.gen(function* () {
        const spaces = yield* SilanSpaces;
        const created = yield* spaces.mutate(
          Effect.succeed(spaceOwner),
          {
            commandId: CommandId.make("port-ok-space"),
            change: { action: "create", title: "Port Space", goal: "Test port errors" },
          },
          "client",
        );
        const spaceId = created.result.space.id;

        const conflictMounted = yield* spaces.mutateMount(Effect.succeed(spaceOwner), {
          commandId: CommandId.make("port-conflict-mount"),
          change: {
            action: "createAndAttachProject",
            spaceId,
            workspaceRoot: "/workspace/conflict",
          },
        });
        expect(conflictMounted.result.mount?.projectId).toBe(existingId);
        expect(conflictMounted.result.mount?.workspaceRoot).toBe("/workspace/port-repo");

        const invalidErr = yield* Effect.flip(
          spaces.mutateMount(Effect.succeed(spaceOwner), {
            commandId: CommandId.make("port-invalid-mount"),
            change: {
              action: "createAndAttachProject",
              spaceId,
              workspaceRoot: "/workspace/invalid",
            },
          }),
        );
        expect(invalidErr).toMatchObject({
          _tag: "SilanSpaceError",
          reason: "invalidWorkspace",
          detail: "bad root",
        });

        const normalizeErr = yield* Effect.flip(
          spaces.mutateMount(Effect.succeed(spaceOwner), {
            commandId: CommandId.make("port-normalize-mount"),
            change: {
              action: "createAndAttachProject",
              spaceId,
              workspaceRoot: "/workspace/normalize-fail",
            },
          }),
        );
        expect(normalizeErr).toMatchObject({
          _tag: "SilanSpaceError",
          reason: "invalidWorkspace",
          detail: "missing dir",
        });

        const genericErr = yield* Effect.flip(
          spaces.mutateMount(Effect.succeed(spaceOwner), {
            commandId: CommandId.make("port-generic-mount"),
            change: {
              action: "createAndAttachProject",
              spaceId,
              workspaceRoot: "/workspace/other",
            },
          }),
        );
        expect(genericErr).toMatchObject({ _tag: "SilanSpaceError", reason: "projectFailed" });
      }).pipe(Effect.provide(makePortLayer(true, bootstrapBehavior)));
    });
  },
);

it.effect(
  "persists local path and git branch metadata on SpaceMount without ProjectService, rejects invalid local paths, and supports rebinding needsRelink mounts",
  () => {
    const spaceOwner = {
      environmentId,
      ownerScope: SilanScopeId.make("owner:standalone-mount"),
      principalId: SilanPrincipalId.make("principal:standalone-mount"),
    };
    let getProjectCalls = 0;
    const makeStandaloneLayer = () => {
      const portLayer = Layer.mock(SilanExecutionPort)({
        available: {
          providerAdapters: false,
          providerRegistry: false,
          attachments: false,
          projects: false,
          gitWorktrees: false,
          gitWorkflow: true,
          threadLaunch: false,
          orchestration: false,
        },
        getProject: () =>
          Effect.sync(() => {
            getProjectCalls += 1;
            return Option.none();
          }),
        inspectGitDirectory: (cwd) =>
          Effect.succeed({
            repoRoot: cwd,
            currentBranch: "feat/own-paths",
            defaultBranch: "main",
          }),
      });
      return silanSpacesLayer.pipe(
        Layer.provideMerge(SilanStore.layer.pipe(Layer.provideMerge(AuthSessions.layer))),
        Layer.provideMerge(Layer.merge(SilanRunStore.layer, SilanOutbox.layer)),
        Layer.provide(portLayer),
        Layer.provideMerge(WorkspacePaths.layer),
        Layer.provide(Layer.merge(identityLayer, NodeCrypto.layer)),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provideMerge(NodeServices.layer),
      );
    };

    return Effect.gen(function* () {
      const spaces = yield* SilanSpaces;
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "silan-mount-own-" });
      const repoDir = path.join(tmpDir, "my-repo");
      const filePath = path.join(tmpDir, "not-a-dir.txt");
      yield* fs.makeDirectory(repoDir, { recursive: true });
      yield* fs.writeFileString(filePath, "hello");

      const space = (yield* spaces.mutate(
        Effect.succeed(spaceOwner),
        {
          commandId: CommandId.make("own-space"),
          change: { action: "create", title: "Own Paths", goal: "Mount without ProjectService" },
        },
        "client",
      )).result.space;

      // Missing directory -> typed invalidWorkspace error.
      const missingErr = yield* Effect.flip(
        spaces.mutateMount(Effect.succeed(spaceOwner), {
          commandId: CommandId.make("own-mount-missing"),
          change: {
            action: "createAndAttachProject",
            spaceId: space.id,
            workspaceRoot: path.join(tmpDir, "does-not-exist"),
          },
        }),
      );
      expect(missingErr).toMatchObject({
        _tag: "SilanSpaceError",
        reason: "invalidWorkspace",
        detail: expect.any(String),
      });

      // File instead of directory -> typed invalidWorkspace error.
      const fileErr = yield* Effect.flip(
        spaces.mutateMount(Effect.succeed(spaceOwner), {
          commandId: CommandId.make("own-mount-file"),
          change: {
            action: "createAndAttachProject",
            spaceId: space.id,
            workspaceRoot: filePath,
          },
        }),
      );
      expect(fileErr).toMatchObject({ _tag: "SilanSpaceError", reason: "invalidWorkspace" });

      // Valid local directory mounts directly without T3 ProjectService and persists git metadata.
      const mounted = yield* spaces.mutateMount(Effect.succeed(spaceOwner), {
        commandId: CommandId.make("own-mount-ok"),
        change: {
          action: "createAndAttachProject",
          spaceId: space.id,
          workspaceRoot: repoDir,
          title: "My Repo",
          label: "主仓库",
        },
      });
      const expectedRealRoot = yield* fs.realPath(repoDir);
      expect(mounted.result.mount).toMatchObject({
        workspaceRoot: expectedRealRoot,
        repoTitle: "My Repo",
        repoRoot: expectedRealRoot,
        currentBranch: "feat/own-paths",
        defaultBranch: "main",
        needsRelink: false,
        status: "ready",
        missing: false,
      });

      // Reading mounts and reusing an already-mounted projectId in another Space never calls execution.getProject.
      const fetched = yield* spaces.get(spaceOwner, { spaceId: space.id });
      expect(fetched.mounts).toHaveLength(1);
      expect(fetched.mounts[0]?.workspaceRoot).toBe(expectedRealRoot);
      const mountedProjectId = mounted.result.mount!.projectId;
      const byProject = yield* spaces.findMountByProjectId(spaceOwner, mountedProjectId);
      expect(byProject).toMatchObject({
        projectId: mountedProjectId,
        workspaceRoot: expectedRealRoot,
        currentBranch: "feat/own-paths",
        defaultBranch: "main",
      });
      const secondSpace = (yield* spaces.mutate(
        Effect.succeed(spaceOwner),
        {
          commandId: CommandId.make("own-space-2"),
          change: { action: "create", title: "Own Paths 2", goal: "Reuse persisted mount" },
        },
        "client",
      )).result.space;
      const reattached = yield* spaces.mutateMount(Effect.succeed(spaceOwner), {
        commandId: CommandId.make("own-reattach"),
        change: {
          action: "attachProject",
          spaceId: secondSpace.id,
          projectId: mountedProjectId,
        },
      });
      expect(reattached.result.mount).toMatchObject({
        projectId: mountedProjectId,
        workspaceRoot: expectedRealRoot,
        repoTitle: "My Repo",
        repoRoot: expectedRealRoot,
        currentBranch: "feat/own-paths",
        defaultBranch: "main",
      });
      expect(getProjectCalls).toBe(0);

      // Simulate a pre-128 migrated row whose project was gone (workspace_root NULL, needs_relink 1).
      const orphanMountId = SilanSpaceMountId.make("mount-orphan");
      const now = "2026-11-30T00:00:00.000Z";
      yield* sql`
        INSERT INTO silan_space_mounts (
          environment_id, owner_scope, mount_id, space_id, revision, kind, project_id,
          label, workspace_root, repo_title, needs_relink, is_default, sort_order, created_at, updated_at
        ) VALUES (
          ${spaceOwner.environmentId}, ${spaceOwner.ownerScope}, ${orphanMountId}, ${space.id},
          1, 'project', 'proj-gone', 'Old', NULL, NULL, 1, 0, 20, ${now}, ${now}
        )
      `;
      const withOrphan = yield* spaces.getMountById(spaceOwner, orphanMountId);
      expect(withOrphan).toMatchObject({
        id: orphanMountId,
        workspaceRoot: null,
        repoTitle: null,
        needsRelink: true,
        status: "missing",
        missing: true,
      });

      // Rebinding by local workspaceRoot restores the mount and clears needsRelink.
      const relinkDir = path.join(tmpDir, "relinked-repo");
      yield* fs.makeDirectory(relinkDir, { recursive: true });
      const relinked = yield* spaces.mutateMount(Effect.succeed(spaceOwner), {
        commandId: CommandId.make("own-relink"),
        change: {
          action: "rebindMount",
          spaceId: space.id,
          mountId: orphanMountId,
          expectedRevision: SilanRevision.make(1),
          workspaceRoot: relinkDir,
          title: "Relinked Repo",
        },
      });
      const expectedRelinkRoot = yield* fs.realPath(relinkDir);
      expect(relinked.result.mount).toMatchObject({
        id: orphanMountId,
        workspaceRoot: expectedRelinkRoot,
        repoTitle: "Relinked Repo",
        repoRoot: expectedRelinkRoot,
        currentBranch: "feat/own-paths",
        defaultBranch: "main",
        needsRelink: false,
        status: "ready",
        missing: false,
      });
    }).pipe(Effect.provide(makeStandaloneLayer()));
  },
);

it.effect(
  "validates conversation mountId against its space, picks that mount for work, and persists forkedFrom on forkConversation",
  () => {
    let nextTool:
      | { readonly name: string; readonly arguments: Record<string, unknown> }
      | undefined;
    const toolOutputs: Array<string> = [];

    const scriptedModelLayer = Layer.succeed(SilanModelDriver, {
      binding: Effect.succeed({
        selection: { instanceId: "openai" as never, model: "gpt-test" },
        stream: (request: SilanModelRequest) => {
          const lastTool = [...request.messages].reverse().find((msg) => msg.role === "tool");
          if (lastTool && lastTool.role === "tool") {
            toolOutputs.push(lastTool.content);
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "gpt-test" },
              { type: "textDelta", text: "Done." },
              { type: "completed", finishReason: "stop" },
            ]);
          }
          if (nextTool) {
            const call = nextTool;
            nextTool = undefined;
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "gpt-test" },
              {
                type: "toolCallCompleted",
                index: 0,
                toolCallId: "call-mount-1",
                toolName: call.name,
                arguments: call.arguments as never,
              },
              { type: "completed", finishReason: "tool_calls" },
            ]);
          }
          return Stream.fromIterable<SilanModelStreamEvent>([
            { type: "responseStarted", model: "gpt-test" },
            { type: "textDelta", text: "Reply from source" },
            { type: "completed", finishReason: "stop" },
          ]);
        },
      }),
    });

    return Effect.gen(function* () {
      const silan = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* registerOwner;

      const spaceA = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("b19-space-a"),
        change: { action: "create", title: "Space A", goal: "Multi-mount space" },
      })).space;
      const spaceB = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("b19-space-b"),
        change: { action: "create", title: "Space B", goal: "Foreign space" },
      })).space;

      const mountWebA = (yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("b19-mount-web-a"),
        change: {
          action: "attachProject",
          spaceId: spaceA.id,
          projectId: ProjectId.make("proj-web"),
          label: "Web",
        },
      })).mount!;
      const mountApiA = (yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("b19-mount-api-a"),
        change: {
          action: "attachProject",
          spaceId: spaceA.id,
          projectId: ProjectId.make("proj-api"),
          label: "API",
        },
      })).mount!;
      const mountForeignB = (yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("b19-mount-b"),
        change: {
          action: "attachProject",
          spaceId: spaceB.id,
          projectId: ProjectId.make("proj-web"),
        },
      })).mount!;

      // Foreign-space mountId is rejected.
      const foreignErr = yield* Effect.flip(
        silan.createConversation(owner, {
          commandId: CommandId.make("b19-conv-foreign"),
          spaceId: spaceA.id,
          mountId: mountForeignB.id,
          initialMessage: { content: "Wrong space mount" },
        }),
      );
      expect(foreignErr).toMatchObject({ _tag: "SilanValidationError", reason: "invalidMount" });

      // mountId without spaceId is rejected.
      const noSpaceErr = yield* Effect.flip(
        silan.createConversation(owner, {
          commandId: CommandId.make("b19-conv-nospace"),
          mountId: mountApiA.id,
          initialMessage: { content: "No space" },
        }),
      );
      expect(noSpaceErr).toMatchObject({ _tag: "SilanValidationError", reason: "invalidMount" });

      // Valid mountId persists on conversation and disambiguates multi-mount proposeWork.
      nextTool = {
        name: "proposeWork",
        arguments: {
          title: "Fix API handler",
          goal: "Update the API endpoint",
          askUser: true,
          approvalReason: "Confirm API update",
          categories: ["read", "write"],
          budget: 1,
          expiresInMinutes: 30,
          target: "mountedRepo",
          acceptance: [
            {
              description: "README exists",
              check: { kind: "fileExists", path: "README.md" },
            },
          ],
        },
      };
      const created = yield* silan.createConversation(owner, {
        commandId: CommandId.make("b19-conv-api"),
        spaceId: spaceA.id,
        mountId: mountApiA.id,
        title: "API topic",
        initialMessage: {
          content: "Fix API handler",
          runRequest: { materials: [] },
        },
      });
      expect(created.conversation.mountId).toBe(mountApiA.id);
      expect(created.conversation.forkedFrom).toBeNull();
      expect(mountWebA.id).not.toBe(mountApiA.id);

      yield* runtime.drain("foreground");
      const workRes = JSON.parse(toolOutputs.at(-1) ?? "{}") as {
        workId?: string;
        spaceId?: string;
        mountId?: string;
        projectId?: string;
      };
      expect(workRes).toMatchObject({
        spaceId: spaceA.id,
        mountId: mountApiA.id,
        projectId: "proj-api",
      });

      const fetched = yield* silan.getConversation(owner, {
        conversationId: created.conversation.id,
        includeRuns: true,
      });
      expect(fetched.conversation.mountId).toBe(mountApiA.id);
      expect(fetched.conversation.forkedFrom).toBeNull();

      // I24: forkConversation persists forkedFrom without runId (includeReply omitted) and with runId (includeReply: true).
      assert.ok(created.message);
      assert.ok(created.runId);

      const forkUserOnly = yield* silan.forkConversation(owner, {
        commandId: CommandId.make("i24-fork-user"),
        conversationId: created.conversation.id,
        messageId: created.message.id,
      });
      expect(forkUserOnly.conversation.mountId).toBe(mountApiA.id);
      expect(forkUserOnly.conversation.forkedFrom).toEqual({
        conversationId: created.conversation.id,
        messageId: created.message.id,
      });

      const forkWithReply = yield* silan.forkConversation(owner, {
        commandId: CommandId.make("i24-fork-reply"),
        conversationId: created.conversation.id,
        messageId: created.message.id,
        includeReply: true,
      });
      expect(forkWithReply.conversation.mountId).toBe(mountApiA.id);
      expect(forkWithReply.conversation.forkedFrom).toEqual({
        conversationId: created.conversation.id,
        messageId: created.message.id,
        runId: created.runId,
      });

      const listed = yield* silan.listConversations(owner, { spaceId: spaceA.id });
      const listedFork = listed.conversations.find((c) => c.id === forkWithReply.conversation.id);
      expect(listedFork?.forkedFrom).toEqual({
        conversationId: created.conversation.id,
        messageId: created.message.id,
        runId: created.runId,
      });
      expect(listedFork?.mountId).toBe(mountApiA.id);

      const switchMount = {
        commandId: CommandId.make("switch-conversation-mount"),
        conversationId: created.conversation.id,
        expectedRevision: created.conversation.revision,
        spaceId: spaceA.id,
        mountId: mountWebA.id,
      };
      const switched = yield* silan.setConversationSpace(owner, switchMount);
      expect(switched.conversation.mountId).toBe(mountWebA.id);
      expect((yield* silan.setConversationSpace(owner, switchMount)).conversation).toEqual(
        switched.conversation,
      );

      const clearMount = {
        ...switchMount,
        commandId: CommandId.make("clear-conversation-mount"),
        expectedRevision: switched.conversation.revision,
        mountId: null,
      };
      const cleared = yield* silan.setConversationSpace(owner, clearMount);
      expect(cleared.conversation.mountId).toBeNull();
      expect(
        yield* Effect.flip(
          silan.setConversationSpace(owner, {
            ...clearMount,
            commandId: CommandId.make("set-foreign-conversation-mount"),
            expectedRevision: cleared.conversation.revision,
            mountId: mountForeignB.id,
          }),
        ),
      ).toMatchObject({ reason: "invalidMount" });

      // Moving a conversation to another space clears its old mountId.
      const moved = yield* silan.setConversationSpace(owner, {
        commandId: CommandId.make("b19-move-space"),
        conversationId: created.conversation.id,
        expectedRevision: cleared.conversation.revision,
        spaceId: spaceB.id,
      });
      expect(moved.conversation.spaceId).toBe(spaceB.id);
      expect(moved.conversation.mountId).toBeNull();
    }).pipe(
      Effect.provide(
        makeTestLayer(
          makeStatefulProjectServiceLayer([
            { id: "proj-web", title: "Web App", workspaceRoot: "/workspace/web" },
            { id: "proj-api", title: "API Server", workspaceRoot: "/workspace/api" },
          ]),
          scriptedModelLayer,
        ),
      ),
    );
  },
);
