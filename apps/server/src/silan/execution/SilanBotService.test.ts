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
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  type Project,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_SILAN_DELEGATION_SETTINGS,
} from "@t3tools/contracts/settings";
import {
  SILAN_BOT_AVATAR_IDS,
  SilanBotCategoryId,
  SilanBotRunner,
  SilanBotTemplateId,
} from "@t3tools/contracts/silan/bots";
import {
  SilanConversationId,
  SilanMemoryId,
  SilanPrincipalId,
  SilanRevision,
} from "@t3tools/contracts/silan/domain";
import { SilanNoteBlockId } from "@t3tools/contracts/silan/notes";
import {
  isSilanRunRetryable,
  SilanModelError,
  type SilanModelRequest,
  type SilanModelStreamEvent,
  type SilanStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import type { ProviderAdapterV2 } from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { CheckpointStore } from "../../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../../config.ts";
import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import { GitWorkflowService } from "../../git/GitWorkflowService.ts";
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
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { ProjectNotFoundError, ProjectService } from "../../project/ProjectService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as GitVcsDriverModule from "../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import { SilanRunStore } from "../foundation/SilanRunStore.ts";
import * as Silan from "../layer.ts";
import { SilanMemoryStore } from "../memory/SilanMemoryStore.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import { SilanRuntime } from "../runtime/SilanRuntime.ts";
import * as SilanService from "../runtime/SilanService.ts";
import {
  BOT_NON_MCP_FALLBACK_BUDGET_BYTES,
  formatBotGuidancePrompt,
} from "./bots/botPromptFormatting.ts";
import { SilanBotService } from "./SilanBotService.ts";
import { SilanWorkPolicy } from "./SilanWorkPolicy.ts";

const environmentId = EnvironmentId.make("silan-bot-env");
const owner: AuthenticatedSession = {
  sessionId: AuthSessionId.make("bot-owner-session"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};
const runnerInstance = ProviderInstanceId.make("codex");

const mockAdapter: ProviderAdapterV2["Service"] = {
  instanceId: runnerInstance,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.die("unused in test"),
  planSelectionTransition: () => Effect.die("unused in test"),
  openSession: () => Effect.die("unused in test"),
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

function buildThreadProjection(input: ThreadLaunchInput, now: DateTime.Utc) {
  const threadId = input.threadId ?? ThreadId.make("fallback-thread");
  const runId = RunId.make(`run-${threadId}`);
  const nodeId = NodeId.make(`node-${threadId}`);
  const run: OrchestrationV2Run = {
    id: runId,
    threadId,
    ordinal: 1,
    providerInstanceId: input.modelSelection.instanceId,
    modelSelection: input.modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`msg-${threadId}`),
    rootNodeId: nodeId,
    activeAttemptId: RunAttemptId.make(`att-${threadId}`),
    status: "running",
    requestedAt: now,
    startedAt: now,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
  const projection: OrchestrationV2ThreadProjection = {
    ...emptyProjection({
      id: EventId.make(`created-${threadId}`),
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
            : "/tmp/eremion-mock-wt",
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
  return { threadId, run, nodeId, projection };
}

const basePersistenceLayer = Silan.layerServices.pipe(
  Layer.provide(unconfiguredModelLayer),
  Layer.provide(Layer.merge(identityLayer, NodeCrypto.layer)),
  Layer.provide(SqlitePersistence.layerMemory),
);

it.effect(
  "manages Bot roster, recruitment proposals, categories, idempotent receipts, and temporary promotion",
  () =>
    Effect.gen(function* () {
      const silan = yield* SilanService.SilanService;
      yield* registerOwner;

      const initial = yield* silan.getBotRoster(owner);
      expect(initial.bots).toEqual([]);
      expect(initial.categories).toEqual([]);

      const catResult = yield* silan.mutateBotCategory(owner, {
        commandId: CommandId.make("cmd-cat-1"),
        change: { action: "create", categoryId: SilanBotCategoryId.make("cat_qa"), name: "质量组" },
      });
      expect(catResult.categories).toHaveLength(1);

      const createInput = {
        commandId: CommandId.make("cmd-bot-create-1"),
        change: {
          action: "create" as const,
          name: "测试审查员",
          summary: "负责 QA 回归测试与审查",
          instructions: "只汇报真实缺陷",
          defaultRunner: { kind: "codingCli" as const, instanceId: runnerInstance, model: "gpt-5" },
          categoryId: SilanBotCategoryId.make("cat_qa"),
        },
      };
      const created = yield* silan.mutateBot(owner, createInput);
      expect(created.bot.avatar.seed).toBe("qa");
      expect(created.bot.skillNoteId).not.toBeNull();
      expect(created.createdSkillNoteId).toBe(created.bot.skillNoteId);

      // Exact commandId replay returns identical receipt; altered payload fails with SilanCommandConflictError.
      const replayed = yield* silan.mutateBot(owner, createInput);
      assert.deepStrictEqual(replayed, created);

      const conflict = yield* silan
        .mutateBot(owner, {
          ...createInput,
          change: { ...createInput.change, summary: "被篡改的简介" },
        })
        .pipe(Effect.flip);
      expect(conflict._tag).toBe("SilanCommandConflictError");

      // Proposed recruitment -> acceptProposal -> active with suggested memberships.
      const proposed = yield* silan.mutateBot(owner, {
        commandId: CommandId.make("cmd-bot-propose-1"),
        change: {
          action: "propose",
          name: "临时检索员",
          summary: "帮忙搜集一次竞品资料",
          tenancy: "temporary",
          originText: "为竞品对比临时叫来的",
          defaultRunner: { kind: "codingCli", instanceId: runnerInstance, model: "gpt-5-mini" },
          proposal: {
            rationale: "需要独立整理外部资料",
            trialDays: 3,
            suggestedMemberships: [
              {
                projectId: ProjectId.make("proj-alpha"),
                role: "reviewer",
                access: "readOnly",
                maxHelpers: 0,
              },
            ],
          },
        },
      });
      expect(proposed.bot.lifecycle).toBe("proposed");
      expect(proposed.bot.avatar.seed).toBe("res");

      const accepted = yield* silan.mutateBot(owner, {
        commandId: CommandId.make("cmd-bot-accept-1"),
        change: {
          action: "acceptProposal",
          botId: proposed.bot.id,
          expectedRevision: proposed.bot.revision,
        },
      });
      expect(accepted.bot.lifecycle).toBe("active");
      expect(accepted.memberships).toHaveLength(1);
      expect(accepted.memberships[0]?.access).toBe("readOnly");

      // Deleting category moves permanent Bot back to uncategorized without archiving it.
      yield* silan.mutateBotCategory(owner, {
        commandId: CommandId.make("cmd-cat-del"),
        change: {
          action: "delete",
          categoryId: SilanBotCategoryId.make("cat_qa"),
          expectedRevision: SilanRevision.make(1),
        },
      });
      const afterCatDelete = yield* silan.getBotRoster(owner);
      expect(afterCatDelete.categories).toEqual([]);
      expect(afterCatDelete.bots.find((b) => b.id === created.bot.id)?.categoryId).toBeNull();

      // Keep temporary Bot as permanent.
      const kept = yield* silan.mutateBot(owner, {
        commandId: CommandId.make("cmd-bot-keep"),
        change: {
          action: "keepTemporary",
          botId: accepted.bot.id,
          expectedRevision: accepted.bot.revision,
          name: "常驻研究员",
        },
      });
      expect(kept.bot.tenancy).toBe("permanent");
      expect(kept.bot.name).toBe("常驻研究员");
    }).pipe(Effect.provide(basePersistenceLayer)),
);

it.effect("unarchives archived Bots and Bot groups while rejecting non-archived transitions", () =>
  Effect.gen(function* () {
    const silan = yield* SilanService.SilanService;
    const sql = yield* SqlClient.SqlClient;
    yield* registerOwner;

    const created = yield* silan.mutateBot(owner, {
      commandId: CommandId.make("cmd-unarchive-bot-create"),
      change: {
        action: "create",
        name: "可恢复搭档",
        summary: "用于验证归档与恢复流程",
        defaultRunner: { kind: "codingCli", instanceId: runnerInstance, model: "gpt-5" },
      },
    });

    // Active -> unarchive must be rejected with invalidTransition.
    const activeUnarchiveErr = yield* silan
      .mutateBot(owner, {
        commandId: CommandId.make("cmd-unarchive-bot-active"),
        change: {
          action: "unarchive",
          botId: created.bot.id,
          expectedRevision: created.bot.revision,
        },
      })
      .pipe(Effect.flip);
    expect(activeUnarchiveErr).toMatchObject({
      _tag: "SilanBotError",
      reason: "invalidTransition",
    });

    // Proposed -> unarchive must be rejected with invalidTransition.
    const proposed = yield* silan.mutateBot(owner, {
      commandId: CommandId.make("cmd-unarchive-bot-propose"),
      change: {
        action: "propose",
        name: "待审核搭档",
        summary: "提案状态不可直接恢复",
        defaultRunner: { kind: "codingCli", instanceId: runnerInstance, model: "gpt-5" },
        proposal: {
          rationale: "验证提案状态限制",
          suggestedMemberships: [],
        },
      },
    });
    const proposedUnarchiveErr = yield* silan
      .mutateBot(owner, {
        commandId: CommandId.make("cmd-unarchive-bot-proposed"),
        change: {
          action: "unarchive",
          botId: proposed.bot.id,
          expectedRevision: proposed.bot.revision,
        },
      })
      .pipe(Effect.flip);
    expect(proposedUnarchiveErr).toMatchObject({
      _tag: "SilanBotError",
      reason: "invalidTransition",
    });

    // Rejected proposal (stored archived) -> unarchive must be rejected too.
    const rejected = yield* silan.mutateBot(owner, {
      commandId: CommandId.make("cmd-unarchive-bot-reject"),
      change: {
        action: "rejectProposal",
        botId: proposed.bot.id,
        expectedRevision: proposed.bot.revision,
      },
    });
    expect(rejected.bot.lifecycle).toBe("archived");
    const rejectedUnarchiveErr = yield* silan
      .mutateBot(owner, {
        commandId: CommandId.make("cmd-unarchive-bot-rejected"),
        change: {
          action: "unarchive",
          botId: rejected.bot.id,
          expectedRevision: rejected.bot.revision,
        },
      })
      .pipe(Effect.flip);
    expect(rejectedUnarchiveErr).toMatchObject({
      _tag: "SilanBotError",
      reason: "invalidTransition",
    });

    // Pause bot (adds manual hold) and record non-zero failure count; paused -> unarchive rejected.
    const paused = yield* silan.mutateBot(owner, {
      commandId: CommandId.make("cmd-unarchive-bot-pause"),
      change: {
        action: "pause",
        botId: created.bot.id,
        expectedRevision: created.bot.revision,
        detail: "manual hold before archive",
      },
    });
    expect(paused.bot.lifecycle).toBe("paused");
    expect(paused.bot.holds).toHaveLength(1);
    yield* sql`
      UPDATE silan_bots
      SET consecutive_failures = 2
      WHERE environment_id = ${environmentId} AND bot_id = ${created.bot.id}
    `;
    const pausedUnarchiveErr = yield* silan
      .mutateBot(owner, {
        commandId: CommandId.make("cmd-unarchive-bot-paused"),
        change: {
          action: "unarchive",
          botId: paused.bot.id,
          expectedRevision: paused.bot.revision,
        },
      })
      .pipe(Effect.flip);
    expect(pausedUnarchiveErr).toMatchObject({
      _tag: "SilanBotError",
      reason: "invalidTransition",
    });

    // Create a group and attach a runner override so archive deletes it.
    const groupCreated = yield* silan.mutateBotGroup(owner, {
      commandId: CommandId.make("cmd-unarchive-grp-create"),
      change: {
        action: "create",
        title: "可恢复群聊",
        members: [{ botId: created.bot.id, role: "helper" }],
      },
    });
    yield* silan.setBotRunnerOverride(owner, {
      commandId: CommandId.make("cmd-unarchive-override"),
      scope: { kind: "group", groupId: groupCreated.group.id },
      botId: created.bot.id,
      runner: { kind: "codingCli", instanceId: runnerInstance, model: "gpt-5-mini" },
    });

    // Archive bot: hidden from active roster, visible when includeArchived: true, overrides cleared.
    const archived = yield* silan.mutateBot(owner, {
      commandId: CommandId.make("cmd-unarchive-bot-archive"),
      change: {
        action: "archive",
        botId: paused.bot.id,
        expectedRevision: paused.bot.revision,
      },
    });
    expect(archived.bot.lifecycle).toBe("archived");
    const rosterAfterBotArchive = yield* silan.getBotRoster(owner);
    expect(rosterAfterBotArchive.bots.some((bot) => bot.id === created.bot.id)).toBe(false);
    const rosterWithArchived = yield* silan.getBotRoster(owner, { includeArchived: true });
    expect(rosterWithArchived.bots.some((bot) => bot.id === created.bot.id)).toBe(true);
    expect(rosterWithArchived.runnerOverrides ?? []).toEqual([]);

    // Stale revision on unarchive fails with revisionConflict.
    const staleBotUnarchiveErr = yield* silan
      .mutateBot(owner, {
        commandId: CommandId.make("cmd-unarchive-bot-stale"),
        change: {
          action: "unarchive",
          botId: archived.bot.id,
          expectedRevision: paused.bot.revision,
        },
      })
      .pipe(Effect.flip);
    expect(staleBotUnarchiveErr).toMatchObject({
      _tag: "SilanBotError",
      reason: "revisionConflict",
    });

    // Archived -> active succeeds, bumps revision, clears holds & consecutive_failures, does not recreate overrides.
    const unarchiveBotInput = {
      commandId: CommandId.make("cmd-unarchive-bot-ok"),
      change: {
        action: "unarchive" as const,
        botId: archived.bot.id,
        expectedRevision: archived.bot.revision,
      },
    };
    const restored = yield* silan.mutateBot(owner, unarchiveBotInput);
    expect(restored.bot.lifecycle).toBe("active");
    expect(restored.bot.revision).toBe(archived.bot.revision + 1);
    expect(restored.bot.holds).toEqual([]);
    const [failureRow] = yield* sql<{ readonly consecutiveFailures: number }>`
      SELECT consecutive_failures AS consecutiveFailures
      FROM silan_bots
      WHERE environment_id = ${environmentId} AND bot_id = ${created.bot.id}
    `;
    expect(failureRow?.consecutiveFailures).toBe(0);
    const rosterAfterBotRestore = yield* silan.getBotRoster(owner);
    expect(rosterAfterBotRestore.bots.some((bot) => bot.id === created.bot.id)).toBe(true);
    expect(rosterAfterBotRestore.runnerOverrides ?? []).toEqual([]);
    const replayedBotRestore = yield* silan.mutateBot(owner, unarchiveBotInput);
    assert.deepStrictEqual(replayedBotRestore, restored);

    // Bot group: active -> unarchive rejected with invalidTransition.
    const activeGroupUnarchiveErr = yield* silan
      .mutateBotGroup(owner, {
        commandId: CommandId.make("cmd-unarchive-grp-active"),
        change: {
          action: "unarchive",
          groupId: groupCreated.group.id,
          expectedRevision: groupCreated.group.revision,
        },
      })
      .pipe(Effect.flip);
    expect(activeGroupUnarchiveErr).toMatchObject({
      _tag: "SilanBotError",
      reason: "invalidTransition",
    });

    // Archive group -> hidden from active roster, visible when includeArchived: true.
    const archivedGroup = yield* silan.mutateBotGroup(owner, {
      commandId: CommandId.make("cmd-unarchive-grp-archive"),
      change: {
        action: "archive",
        groupId: groupCreated.group.id,
        expectedRevision: groupCreated.group.revision,
      },
    });
    expect(archivedGroup.group.lifecycle).toBe("archived");
    const rosterAfterGroupArchive = yield* silan.getBotRoster(owner);
    expect(rosterAfterGroupArchive.groups.some((g) => g.id === groupCreated.group.id)).toBe(false);
    const rosterWithArchivedGroup = yield* silan.getBotRoster(owner, { includeArchived: true });
    expect(rosterWithArchivedGroup.groups.some((g) => g.id === groupCreated.group.id)).toBe(true);

    // Stale revision on group unarchive fails with revisionConflict.
    const staleGroupUnarchiveErr = yield* silan
      .mutateBotGroup(owner, {
        commandId: CommandId.make("cmd-unarchive-grp-stale"),
        change: {
          action: "unarchive",
          groupId: archivedGroup.group.id,
          expectedRevision: groupCreated.group.revision,
        },
      })
      .pipe(Effect.flip);
    expect(staleGroupUnarchiveErr).toMatchObject({
      _tag: "SilanBotError",
      reason: "revisionConflict",
    });

    // Archived -> active succeeds, bumps revision, and restores group to active roster.
    const unarchiveGroupInput = {
      commandId: CommandId.make("cmd-unarchive-grp-ok"),
      change: {
        action: "unarchive" as const,
        groupId: archivedGroup.group.id,
        expectedRevision: archivedGroup.group.revision,
      },
    };
    const restoredGroup = yield* silan.mutateBotGroup(owner, unarchiveGroupInput);
    expect(restoredGroup.group.lifecycle).toBe("active");
    expect(restoredGroup.group.revision).toBe(archivedGroup.group.revision + 1);
    const rosterAfterGroupRestore = yield* silan.getBotRoster(owner);
    expect(rosterAfterGroupRestore.groups.some((g) => g.id === groupCreated.group.id)).toBe(true);
    const replayedGroupRestore = yield* silan.mutateBotGroup(owner, unarchiveGroupInput);
    assert.deepStrictEqual(replayedGroupRestore, restoredGroup);
  }).pipe(
    Effect.provide(
      Silan.layerServices.pipe(
        Layer.provide(unconfiguredModelLayer),
        Layer.provide(Layer.merge(identityLayer, NodeCrypto.layer)),
        Layer.provideMerge(SqlitePersistence.layerMemory),
      ),
    ),
  ),
);

it.effect(
  "attributes Bot-appended skill note blocks with botAuthorId and clears attribution when edited by the user",
  () =>
    Effect.gen(function* () {
      const silan = yield* SilanService.SilanService;
      yield* registerOwner;

      const { bot } = yield* silan.mutateBot(owner, {
        commandId: CommandId.make("cmd-note-bot"),
        change: {
          action: "create",
          name: "前端搭档",
          summary: "负责组件样式与可访问性",
          instructions: "优先使用语义化标签",
          defaultRunner: { kind: "codingCli" as const, instanceId: runnerInstance, model: "gpt-5" },
        },
      });
      assert.isNotNull(bot.skillNoteId);

      const initialNote = yield* silan.getNote(owner, { objectId: bot.skillNoteId });
      const firstInitialBlock = initialNote.blocks[0];
      expect(
        firstInitialBlock && firstInitialBlock.data !== null
          ? firstInitialBlock.botAuthorId
          : undefined,
      ).toBeUndefined();

      const appended = yield* silan.appendBotSkillNote(owner, {
        commandId: CommandId.make("cmd-skill-append"),
        botId: bot.id,
        expectedNoteRevision: initialNote.page.revision,
        markdown: "弹窗关闭后必须把焦点还给触发按钮。",
        sourceThreadId: ThreadId.make("thread-a11y"),
      });
      expect(appended.createdBlockIds.length).toBeGreaterThan(0);
      const botBlockId = SilanNoteBlockId.make(appended.createdBlockIds[0]!);

      const withAttribution = yield* silan.getNote(owner, { objectId: bot.skillNoteId });
      const attributedBlock = withAttribution.blocks.find((b) => b.id === botBlockId);
      assert.isDefined(attributedBlock);
      assert.isNotNull(attributedBlock.data);
      expect(attributedBlock.botAuthorId).toBe(bot.id);

      // Client editing the block clears the gray-line Bot attribution automatically.
      yield* silan.mutateNotes(owner, {
        commandId: CommandId.make("cmd-client-edit-block"),
        mutations: [
          {
            action: "edit",
            objectId: bot.skillNoteId,
            expectedRevision: withAttribution.page.revision,
            blocks: [
              {
                action: "put",
                block: {
                  ...attributedBlock.data,
                  content: [{ type: "text", text: "主人亲自改写后的无障碍规则。" }],
                },
              },
            ],
          },
        ],
      });

      const afterClientEdit = yield* silan.getNote(owner, { objectId: bot.skillNoteId });
      const editedBlock = afterClientEdit.blocks.find((b) => b.id === botBlockId);
      assert.isDefined(editedBlock);
      assert.isNotNull(editedBlock.data);
      expect(editedBlock.botAuthorId).toBeUndefined();
    }).pipe(Effect.provide(basePersistenceLayer)),
);

it.effect(
  "supervises Path B Bot threads, auto-denies reviewer writes, steps up outward commands, and trips failure holds",
  () =>
    Effect.gen(function* () {
      type DispatchedCommand = Parameters<OrchestratorV2["Service"]["dispatch"]>[0];
      const launchedInputs: ThreadLaunchInput[] = [];
      const dispatchedQueue = yield* Queue.unbounded<DispatchedCommand>();
      const eventQueues = new Map<ThreadId, Queue.Queue<OrchestrationV2StoredEvent>>();
      const projections = new Map<ThreadId, OrchestrationV2ThreadProjection>();

      const projectId = ProjectId.make("proj-repo");
      const mockProject: Project = {
        id: projectId,
        title: "Eremion",
        workspaceRoot: "/tmp/eremion-mock",
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-11-24T04:00:00.000Z",
        updatedAt: "2026-11-24T04:00:00.000Z",
        deletedAt: null,
      };

      let failSettings = false;
      const deps = Layer.mergeAll(
        layerFromAdapters([mockAdapter]),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.suspend(() =>
            failSettings
              ? Effect.fail(new Error("settings unavailable") as never)
              : Effect.succeed({
                  ...DEFAULT_SERVER_SETTINGS,
                  silanDelegation: {
                    ...DEFAULT_SILAN_DELEGATION_SETTINGS,
                    approval: "silan",
                  },
                }),
          ),
        }),
        Layer.mock(ProjectService)({
          getById: (id) =>
            id === projectId ? Effect.succeedSome(mockProject) : Effect.succeedNone,
          snapshot: Effect.succeed({
            updatedAt: "2026-11-24T04:00:00.000Z",
            projects: [mockProject],
          }),
        }),
        Layer.mock(GitWorkflowService)({
          repositoryRoot: () => Effect.succeed("/tmp/eremion-mock"),
          currentBranch: () => Effect.succeed("main"),
        }),
        Layer.mock(ThreadLaunchService)({
          launch: (input) =>
            Effect.gen(function* () {
              launchedInputs.push(input);
              const now = yield* DateTime.now;
              const { threadId, projection } = buildThreadProjection(input, now);
              projections.set(threadId, projection);
              if (!eventQueues.has(threadId)) {
                eventQueues.set(threadId, yield* Queue.unbounded<OrchestrationV2StoredEvent>());
              }
              return { threadId, resumed: false, snapshotSequence: 1, projection };
            }),
        }),
        Layer.mock(OrchestratorV2)({
          streamStoredEventsFrom: (opts) =>
            Stream.unwrap(
              Effect.gen(function* () {
                const threadId = opts?.threadId ?? ThreadId.make("fallback-thread");
                let q = eventQueues.get(threadId);
                if (!q) {
                  q = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
                  eventQueues.set(threadId, q);
                }
                return Stream.fromQueue(q);
              }),
            ),
          getThreadRecords: (threadId) => {
            const proj = projections.get(threadId);
            return proj
              ? Effect.succeed(proj)
              : Effect.fail(
                  new OrchestratorProjectionError({
                    threadId,
                    cause: new ProjectionStoreThreadNotFoundError({ threadId }),
                  }),
                );
          },
          dispatch: (command) =>
            Queue.offer(dispatchedQueue, command).pipe(
              Effect.as({ sequence: 1, storedEvents: [] }),
            ),
        }),
      );

      const testLayer = Silan.layerServices.pipe(
        Layer.provide(deps),
        Layer.provide(unconfiguredModelLayer),
        Layer.provide(Layer.merge(identityLayer, NodeCrypto.layer)),
        Layer.provideMerge(SqlitePersistence.layerMemory),
      );

      yield* Effect.gen(function* () {
        const silan = yield* SilanService.SilanService;
        yield* registerOwner;

        const streamReady = yield* Deferred.make<void>();
        const botStreamEvents = yield* Queue.unbounded<SilanStreamEvent>();
        yield* silan.subscribe(owner, { includeBots: true }).pipe(
          Stream.runForEach((ev) =>
            ev.type === "snapshot"
              ? Deferred.succeed(streamReady, undefined).pipe(Effect.asVoid)
              : Queue.offer(botStreamEvents, ev).pipe(Effect.asVoid),
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(streamReady);

        const { bot: reviewerBot } = yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-rev"),
          change: {
            action: "create",
            name: "只读审查员",
            summary: "专门挑毛病",
            defaultRunner: {
              kind: "codingCli" as const,
              instanceId: runnerInstance,
              model: "gpt-5",
            },
          },
        });
        const { bot: leadBot } = yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-lead"),
          change: {
            action: "create",
            name: "项目主程",
            summary: "负责推进核心实现",
            budgetPolicy: { maxConsecutiveFailures: 2 },
            defaultRunner: {
              kind: "codingCli" as const,
              instanceId: runnerInstance,
              model: "gpt-5",
            },
          },
        });

        const gov = yield* silan.setProjectGovernance(owner, {
          commandId: CommandId.make("cmd-gov"),
          projectId,
          lead: { kind: "bot", botId: leadBot.id },
          ensureRulesNote: true,
          memberships: [
            {
              operation: "upsert",
              botId: reviewerBot.id,
              role: "reviewer",
              access: "full",
            },
          ],
        });
        expect(gov.governance.rulesNoteId).not.toBeNull();
        expect(gov.governance.memberships.find((m) => m.botId === leadBot.id)?.role).toBe("lead");
        expect(gov.governance.memberships.find((m) => m.botId === reviewerBot.id)?.access).toBe(
          "readOnly",
        );

        // 1. Reviewer thread: locked to plan + approval-required, auto-denies file-change.
        const revLaunch = yield* silan.launchBotThread(owner, {
          commandId: CommandId.make("cmd-launch-rev"),
          botId: reviewerBot.id,
          projectId,
          initialMessage: "检查这段代码的并发安全",
        });
        expect(launchedInputs[0]?.interactionMode).toBe("plan");
        expect(launchedInputs[0]?.runtimeMode).toBe("approval-required");

        const now = yield* DateTime.now;
        const revProj = projections.get(revLaunch.threadId)!;
        const revRun = revProj.runs[0]!;
        const revReqId = RuntimeRequestId.make("req-rev-write");
        projections.set(revLaunch.threadId, {
          ...revProj,
          turnItems: [
            {
              type: "approval_request",
              requestId: revReqId,
              requestKind: "file-change",
              prompt: "Modify src/ws.ts",
            } as never,
          ],
        });
        const revQueue = eventQueues.get(revLaunch.threadId)!;
        yield* Queue.offer(revQueue, {
          sequence: 2,
          commandId: null,
          event: {
            id: EventId.make("ev-rev-req"),
            threadId: revLaunch.threadId,
            runId: revRun.id,
            occurredAt: now,
            type: "runtime-request.updated",
            payload: {
              id: revReqId,
              nodeId: revRun.rootNodeId!,
              providerTurnId: null,
              nativeRequestRef: null,
              kind: "file-change",
              status: "pending",
              createdAt: now,
              resolvedAt: null,
              responseCapability: { type: "approval" },
            } as never,
          },
        });
        const denyCmd = yield* Queue.take(dispatchedQueue);
        expect(denyCmd).toMatchObject({
          type: "runtime-request.respond",
          requestId: revReqId,
          decision: "decline",
        });

        // 2. Lead thread: worktree strategy, steps up outward git push, user approves via decideBotRequest.
        const leadLaunch = yield* silan.launchBotThread(owner, {
          commandId: CommandId.make("cmd-launch-lead"),
          botId: leadBot.id,
          projectId,
          initialMessage: "实现新接口并跑测试",
        });
        expect(launchedInputs[1]?.workspaceStrategy.type).toBe("worktree");

        const leadProj = projections.get(leadLaunch.threadId)!;
        const leadRun = leadProj.runs[0]!;
        const pushReqId = RuntimeRequestId.make("req-lead-push");
        projections.set(leadLaunch.threadId, {
          ...leadProj,
          turnItems: [
            {
              type: "approval_request",
              requestId: pushReqId,
              requestKind: "command",
              prompt: "git push origin main",
            } as never,
          ],
        });
        const leadQueue = eventQueues.get(leadLaunch.threadId)!;
        yield* Queue.offer(leadQueue, {
          sequence: 2,
          commandId: null,
          event: {
            id: EventId.make("ev-lead-push"),
            threadId: leadLaunch.threadId,
            runId: leadRun.id,
            occurredAt: now,
            type: "runtime-request.updated",
            payload: {
              id: pushReqId,
              nodeId: leadRun.rootNodeId!,
              providerTurnId: null,
              nativeRequestRef: null,
              kind: "command",
              status: "pending",
              createdAt: now,
              resolvedAt: null,
              responseCapability: { type: "approval" },
            } as never,
          },
        });

        // Wait for the botActivityChanged event carrying pendingDecision.
        yield* Stream.fromQueue(botStreamEvents).pipe(
          Stream.filter(
            (ev) =>
              ev.type === "botActivityChanged" &&
              ev.botId === leadBot.id &&
              ev.activity.state === "needsYou",
          ),
          Stream.take(1),
          Stream.runDrain,
        );

        const roster = yield* silan.getBotRoster(owner);
        expect(roster.pendingDecisions).toHaveLength(1);
        const pendingDec = roster.pendingDecisions[0]!;
        expect(roster.bots.find((b) => b.id === leadBot.id)?.activity.state).toBe("needsYou");

        const decided = yield* silan.decideBotRequest(owner, {
          commandId: CommandId.make("cmd-approve-push"),
          decisionId: pendingDec.id,
          decision: "approve",
        });
        expect(decided.decision.verdict).toBe("userApproved");
        const approveCmd = yield* Queue.take(dispatchedQueue);
        expect(approveCmd).toMatchObject({
          type: "runtime-request.respond",
          requestId: pushReqId,
          decision: "accept",
        });

        // 3. Fail 2 runs consecutively -> circuit breaker pauses leadBot with consecutiveFailures hold.
        yield* Queue.offer(leadQueue, {
          sequence: 3,
          commandId: null,
          event: {
            id: EventId.make("ev-lead-fail-1"),
            threadId: leadLaunch.threadId,
            runId: leadRun.id,
            occurredAt: now,
            type: "run.updated",
            payload: { ...leadRun, status: "failed", completedAt: now },
          },
        });
        yield* Stream.fromQueue(botStreamEvents).pipe(
          Stream.filter((ev) => ev.type === "botActivityChanged" && ev.botId === leadBot.id),
          Stream.take(1),
          Stream.runDrain,
        );

        const leadLaunch2 = yield* silan.launchBotThread(owner, {
          commandId: CommandId.make("cmd-launch-lead-2"),
          botId: leadBot.id,
          projectId,
          initialMessage: "第二次尝试",
        });
        const leadProj2 = projections.get(leadLaunch2.threadId)!;
        const leadRun2 = leadProj2.runs[0]!;
        const leadQueue2 = eventQueues.get(leadLaunch2.threadId)!;
        yield* Queue.offer(leadQueue2, {
          sequence: 2,
          commandId: null,
          event: {
            id: EventId.make("ev-lead-fail-2"),
            threadId: leadLaunch2.threadId,
            runId: leadRun2.id,
            occurredAt: now,
            type: "run.updated",
            payload: { ...leadRun2, status: "failed", completedAt: now },
          },
        });
        yield* Stream.fromQueue(botStreamEvents).pipe(
          Stream.filter(
            (ev) => ev.type === "botsChanged" && (ev.botIds?.includes(leadBot.id) ?? false),
          ),
          Stream.take(1),
          Stream.runDrain,
        );

        const pausedBot = (yield* silan.getBotRoster(owner)).bots.find((b) => b.id === leadBot.id)!;
        expect(pausedBot.lifecycle).toBe("paused");
        expect(pausedBot.holds[0]?.reason).toBe("consecutiveFailures");

        const blocked = yield* silan
          .launchBotThread(owner, {
            commandId: CommandId.make("cmd-launch-blocked"),
            botId: leadBot.id,
            projectId,
            initialMessage: "被刹车拦截",
          })
          .pipe(Effect.flip);
        expect(blocked).toMatchObject({ _tag: "SilanBotError", reason: "botPaused" });

        // 4. Host-owned depth fence: paused parent cannot launch helper; tampered depth row still fails closed via ancestor walk; live membership downgrade narrows child access.
        const { bot: helperBot } = yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-helper-bot"),
          change: {
            action: "create",
            name: "子帮手",
            summary: "处理子任务",
            defaultRunner: {
              kind: "codingCli" as const,
              instanceId: runnerInstance,
              model: "gpt-5",
            },
          },
        });
        const { bot: subLeadBot } = yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-sub-lead-bot"),
          change: {
            action: "create",
            name: "副主程",
            summary: "二级协调",
            defaultRunner: {
              kind: "codingCli" as const,
              instanceId: runnerInstance,
              model: "gpt-5",
            },
          },
        });
        yield* silan.setProjectGovernance(owner, {
          commandId: CommandId.make("cmd-gov-helpers"),
          projectId,
          memberships: [
            {
              operation: "upsert",
              botId: subLeadBot.id,
              role: "lead",
              access: "workspaceWrite",
              whoCanAssign: "projectLead",
              maxHelpers: 2,
            },
            {
              operation: "upsert",
              botId: helperBot.id,
              role: "member",
              access: "full",
              whoCanAssign: "projectLead",
              maxHelpers: 2,
            },
          ],
        });

        // Paused parent Bot cannot launch a child helper.
        const pausedParentLaunch = yield* silan
          .launchBotThread(owner, {
            commandId: CommandId.make("cmd-paused-parent-child"),
            botId: helperBot.id,
            projectId,
            parentThreadId: leadLaunch.threadId,
            initialMessage: "暂停父 Bot 不应派活",
          })
          .pipe(Effect.flip);
        expect(pausedParentLaunch).toMatchObject({ _tag: "SilanBotError", reason: "botPaused" });

        // Resume leadBot, delegate depth 0 -> 1 -> 2, tamper depth 2 row to 0, verify depth 3 still denied.
        yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-resume-lead"),
          change: {
            action: "resume",
            botId: leadBot.id,
            expectedRevision: pausedBot.revision,
          },
        });
        const depth1 = yield* silan.launchBotThread(owner, {
          commandId: CommandId.make("cmd-depth-1"),
          botId: subLeadBot.id,
          projectId,
          parentThreadId: leadLaunch.threadId,
          initialMessage: "一级委托",
        });
        expect(depth1.assignment.delegationDepth).toBe(1);
        const depth2 = yield* silan.launchBotThread(owner, {
          commandId: CommandId.make("cmd-depth-2"),
          botId: subLeadBot.id,
          projectId,
          parentThreadId: depth1.threadId,
          initialMessage: "二级委托",
        });
        expect(depth2.assignment.delegationDepth).toBe(2);

        const sql = yield* SqlClient.SqlClient;
        const tamperedJson = JSON.stringify({ ...depth2.assignment, delegationDepth: 0 });
        yield* sql`
          UPDATE silan_bot_threads
          SET delegation_depth = 0, assignment_json = ${tamperedJson}
          WHERE thread_id = ${depth2.threadId}
        `;
        const depth3 = yield* silan
          .launchBotThread(owner, {
            commandId: CommandId.make("cmd-depth-3-tampered"),
            botId: helperBot.id,
            projectId,
            parentThreadId: depth2.threadId,
            initialMessage: "篡改深度后仍应拦截",
          })
          .pipe(Effect.flip);
        expect(depth3).toMatchObject({
          _tag: "SilanBotError",
          reason: "delegationDepthExceeded",
        });

        // Live membership downgrade on parent narrows newly spawned child effectiveAccess to readOnly.
        yield* silan.setProjectGovernance(owner, {
          commandId: CommandId.make("cmd-downgrade-parent"),
          projectId,
          memberships: [
            {
              operation: "upsert",
              botId: subLeadBot.id,
              role: "lead",
              access: "readOnly",
              whoCanAssign: "projectLead",
              maxHelpers: 2,
            },
          ],
        });
        const narrowedChild = yield* silan.launchBotThread(owner, {
          commandId: CommandId.make("cmd-narrowed-child"),
          botId: helperBot.id,
          projectId,
          parentThreadId: depth1.threadId,
          initialMessage: "父成员降权后子任务应只读",
        });
        expect(narrowedChild.assignment.effectiveAccess).toBe("readOnly");

        // When delegationSettings() fails during runtime request evaluation, the fence fails closed with decline.
        failSettings = true;
        const failClosedReqId = RuntimeRequestId.make("req-settings-error");
        const depth1Proj = projections.get(depth1.threadId)!;
        const depth1Run = depth1Proj.runs[0]!;
        projections.set(depth1.threadId, {
          ...depth1Proj,
          turnItems: [
            {
              type: "approval_request",
              requestId: failClosedReqId,
              requestKind: "command",
              prompt: "pnpm test",
            } as never,
          ],
        });
        yield* Queue.offer(eventQueues.get(depth1.threadId)!, {
          sequence: 2,
          commandId: null,
          event: {
            id: EventId.make("ev-settings-error-req"),
            threadId: depth1.threadId,
            runId: depth1Run.id,
            occurredAt: now,
            type: "runtime-request.updated",
            payload: {
              id: failClosedReqId,
              nodeId: depth1Run.rootNodeId!,
              providerTurnId: null,
              nativeRequestRef: null,
              kind: "command",
              status: "pending",
              createdAt: now,
              resolvedAt: null,
              responseCapability: { type: "approval" },
            } as never,
          },
        });
        const failClosedCmd = yield* Queue.take(dispatchedQueue);
        expect(failClosedCmd).toMatchObject({
          type: "runtime-request.respond",
          requestId: failClosedReqId,
          decision: "decline",
        });
        failSettings = false;

        // Denying a pending BotDecision with a reason condenses feedback into a <=200-char single-line skill note lesson and deduplicates repeats.
        yield* silan.setProjectGovernance(owner, {
          commandId: CommandId.make("cmd-restore-sublead-write"),
          projectId,
          memberships: [
            {
              operation: "upsert",
              botId: subLeadBot.id,
              role: "lead",
              access: "workspaceWrite",
              whoCanAssign: "projectLead",
              maxHelpers: 2,
            },
          ],
        });
        const forcePushReason = `  \n- 严禁未经批准强推受保护分支，推送前必须确认目标分支。\n${"补充约束".repeat(48)}  `;
        for (const [idx, reqKey] of [
          [1, "req-deny-lesson-1"],
          [2, "req-deny-lesson-2"],
        ] as const) {
          const reqId = RuntimeRequestId.make(reqKey);
          projections.set(depth1.threadId, {
            ...depth1Proj,
            turnItems: [
              {
                type: "approval_request",
                requestId: reqId,
                requestKind: "command",
                prompt: "git push --force origin main",
              } as never,
            ],
          });
          yield* Queue.offer(eventQueues.get(depth1.threadId)!, {
            sequence: 2 + idx,
            commandId: null,
            event: {
              id: EventId.make(`ev-deny-lesson-${idx}`),
              threadId: depth1.threadId,
              runId: depth1Run.id,
              occurredAt: now,
              type: "runtime-request.updated",
              payload: {
                id: reqId,
                nodeId: depth1Run.rootNodeId!,
                providerTurnId: null,
                nativeRequestRef: null,
                kind: "command",
                status: "pending",
                createdAt: now,
                resolvedAt: null,
                responseCapability: { type: "approval" },
              } as never,
            },
          });
          yield* Stream.fromQueue(botStreamEvents).pipe(
            Stream.filter(
              (ev) =>
                ev.type === "botActivityChanged" &&
                ev.botId === subLeadBot.id &&
                ev.activity.state === "needsYou",
            ),
            Stream.take(1),
            Stream.runDrain,
          );
          const pending = (yield* silan.getBotRoster(owner)).pendingDecisions.find(
            (item) => item.runtimeRequestId === reqId,
          )!;
          const denied = yield* silan.decideBotRequest(owner, {
            commandId: CommandId.make(`cmd-deny-lesson-${idx}`),
            decisionId: pending.id,
            decision: "deny",
            reason: forcePushReason,
          });
          expect(denied.decision.verdict).toBe("userDenied");
          const denyCmd = yield* Queue.take(dispatchedQueue);
          expect(denyCmd).toMatchObject({
            type: "runtime-request.respond",
            requestId: reqId,
            decision: "decline",
          });
        }
        const subLeadSkillNote = yield* silan.getNote(owner, { objectId: subLeadBot.skillNoteId! });
        const learnedDecisionBlocks = subLeadSkillNote.blocks.filter(
          (block) => block.data !== null && block.botAuthorId === subLeadBot.id,
        );
        expect(learnedDecisionBlocks).toHaveLength(1);
        const learnedDecisionText = JSON.stringify(learnedDecisionBlocks[0]?.data);
        expect(learnedDecisionText).toContain("严禁未经批准强推受保护分支");
        const rawBlockContent = (
          learnedDecisionBlocks[0]?.data as {
            readonly content?: ReadonlyArray<{ readonly text?: string }>;
          } | null
        )?.content
          ?.map((item) => item.text ?? "")
          .join("");
        expect(rawBlockContent).toBeDefined();
        expect(rawBlockContent!.includes("\n")).toBe(false);
        expect(Array.from(rawBlockContent!).length).toBe(200);
        expect(rawBlockContent!.endsWith("…")).toBe(true);
      }).pipe(Effect.provide(testLayer));
    }),
);

it.live(
  "provisions isolated Git projectWorktree for Path A SilanWork with botId, keeps pending cards single-owned, and hashes only changed files",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "silan-bot-wt-test-" });
      const repoDir = path.join(tempRoot, "repo");
      const homeDir = path.join(tempRoot, "home");
      yield* fs.makeDirectory(repoDir, { recursive: true });
      yield* fs.makeDirectory(homeDir, { recursive: true });

      const git = yield* GitVcsDriverModule.GitVcsDriver;
      yield* git.execute({ operation: "test.init", cwd: repoDir, args: ["init"] });
      yield* git.execute({
        operation: "test.cfg.name",
        cwd: repoDir,
        args: ["config", "user.name", "Test"],
      });
      yield* git.execute({
        operation: "test.cfg.email",
        cwd: repoDir,
        args: ["config", "user.email", "test@example.com"],
      });
      yield* fs.writeFileString(path.join(repoDir, "README.md"), "# Unchanged Repo File\n");
      yield* git.execute({ operation: "test.add", cwd: repoDir, args: ["add", "README.md"] });
      yield* git.execute({
        operation: "test.commit",
        cwd: repoDir,
        args: ["commit", "-m", "initial"],
      });

      const canonicalRepoDir = yield* fs.realPath(repoDir);
      const projectId = ProjectId.make("proj-real-git");
      const mockProject: Project = {
        id: projectId,
        title: "Real Git Project",
        workspaceRoot: canonicalRepoDir,
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-11-24T04:00:00.000Z",
        updatedAt: "2026-11-24T04:00:00.000Z",
        deletedAt: null,
      };

      const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
      const subscribed = yield* Deferred.make<void>();
      let activeProjection: OrchestrationV2ThreadProjection | undefined;

      const delegationDeps = Layer.mergeAll(
        layerFromAdapters([mockAdapter]),
        Layer.succeed(GitVcsDriverModule.GitVcsDriver, git),
        Layer.mock(CheckpointStore)({
          hasCheckpointRef: () => Effect.succeed(false),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            silanDelegation: {
              ...DEFAULT_SILAN_DELEGATION_SETTINGS,
              approval: "silan",
            },
          }),
        }),
        Layer.mock(ProjectService)({
          getById: (id) =>
            id === projectId
              ? Effect.succeedSome(mockProject)
              : Effect.fail(new ProjectNotFoundError({ projectId: id }) as never),
          snapshot: Effect.succeed({
            updatedAt: "2026-11-24T04:00:00.000Z",
            projects: [mockProject],
          }),
        }),
        Layer.mock(ThreadLaunchService)({
          launch: (input) =>
            Effect.gen(function* () {
              const now = yield* DateTime.now;
              const built = buildThreadProjection(input, now);
              activeProjection = built.projection;
              return {
                threadId: built.threadId,
                resumed: false,
                snapshotSequence: 1,
                projection: built.projection,
              };
            }),
        }),
        Layer.mock(OrchestratorV2)({
          streamStoredEventsFrom: () =>
            Stream.unwrap(
              Deferred.succeed(subscribed, undefined).pipe(Effect.as(Stream.fromQueue(events))),
            ),
          getThreadRecords: (threadId) =>
            activeProjection
              ? Effect.succeed(activeProjection)
              : Effect.fail(
                  new OrchestratorProjectionError({
                    threadId,
                    cause: new ProjectionStoreThreadNotFoundError({ threadId }),
                  }),
                ),
          dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] }),
        }),
      );

      const liveLayer = Silan.layerServicesWithDelegation.pipe(
        Layer.provide(delegationDeps),
        Layer.provide(unconfiguredModelLayer),
        Layer.provide(Layer.merge(identityLayer, NodeCrypto.layer)),
        Layer.provideMerge(SqlitePersistence.layerFromPath(path.join(homeDir, "silan.sqlite"))),
        Layer.provide(ServerConfig.layerTest(canonicalRepoDir, homeDir)),
      );

      yield* Effect.gen(function* () {
        const silan = yield* SilanService.SilanService;
        const policy = yield* SilanWorkPolicy;
        const runStore = yield* SilanRunStore;
        yield* registerOwner;

        const streamReady = yield* Deferred.make<void>();
        const liveStreamEvents = yield* Queue.unbounded<SilanStreamEvent>();
        yield* silan.subscribe(owner, { includeWork: true, includeBots: true }).pipe(
          Stream.runForEach((ev) =>
            ev.type === "snapshot"
              ? Deferred.succeed(streamReady, undefined).pipe(Effect.asVoid)
              : Queue.offer(liveStreamEvents, ev).pipe(Effect.asVoid),
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(streamReady);

        const { bot } = yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-work-bot"),
          change: {
            action: "create",
            name: "仓库实干员",
            summary: "负责在独立 worktree 中完成特性开发",
            defaultRunner: {
              kind: "codingCli" as const,
              instanceId: runnerInstance,
              model: "gpt-5",
            },
            memberships: [{ projectId, role: "member", access: "workspaceWrite" }],
          },
        });

        const conv = yield* silan.createConversation(owner, {
          commandId: CommandId.make("cmd-conv-wt"),
          conversationId: SilanConversationId.make("conv-wt"),
          title: "Repo feature",
          initialMessage: {
            content: "Add feature.ts",
            runRequest: { materials: [{ name: "spec.txt", text: "Export answer = 42;" }] },
          },
        });
        assert.isDefined(conv.runId);
        const mats = yield* runStore.materials(conv.runId, true);

        const ownerResolved = {
          environmentId,
          ownerScope: conv.conversation.ownerScope,
          principalId: conv.conversation.createdByPrincipalId,
        };
        const proposed = yield* policy.propose(
          Effect.succeed(ownerResolved),
          { id: conv.runId, conversationId: conv.conversation.id },
          CommandId.make("cmd-propose-wt"),
          {
            title: "Implement feature.ts",
            goal: "Create src/feature.ts exporting answer = 42",
            categories: ["read", "write"],
            budget: 3,
            botId: bot.id,
            projectId,
            askUser: false,
            expiresInMinutes: 30,
            materialIds: [mats[0]!.materialId],
          },
        );
        const approvedWork = proposed.result.work;
        expect(approvedWork.status).toBe("approved");
        expect(approvedWork.resource.kind).toBe("projectWorktree");
        if (approvedWork.resource.kind !== "projectWorktree") return;

        // Pinned input is excluded via .git/worktrees/.../info/exclude so git status stays clean!
        const statusOut = yield* git.execute({
          operation: "test.status",
          cwd: approvedWork.resource.directory,
          args: ["status", "--porcelain"],
        });
        expect(statusOut.stdout.trim()).toBe("");

        const started = yield* silan.startWork(owner, {
          commandId: CommandId.make("cmd-start-wt"),
          conversationId: conv.conversation.id,
          workId: approvedWork.id,
          expectedRevision: approvedWork.revision,
          instanceId: runnerInstance,
          model: "gpt-5",
        });
        expect(started.work.delegation?.status).toBe("starting");
        yield* Deferred.await(subscribed);

        // Drain initial startWork workChanged event before asserting clarification.
        yield* Stream.fromQueue(liveStreamEvents).pipe(
          Stream.filter((ev) => ev.type === "workChanged"),
          Stream.take(1),
          Stream.runDrain,
        );

        // Emit outward command request ("git push") -> SilanWork enters clarification,
        // while getBotRoster().pendingDecisions stays empty (single-observer invariant!).
        const now = yield* DateTime.now;
        const proj = activeProjection!;
        const projRun = proj.runs[0]!;
        const pushReqId = RuntimeRequestId.make("req-path-a-push");
        activeProjection = {
          ...proj,
          turnItems: [
            {
              type: "approval_request",
              requestId: pushReqId,
              requestKind: "command",
              prompt: "git push origin HEAD",
            } as never,
          ],
        };
        yield* Queue.offer(events, {
          sequence: 2,
          commandId: null,
          event: {
            id: EventId.make("ev-pa-push"),
            threadId: proj.thread.id,
            runId: projRun.id,
            occurredAt: now,
            type: "runtime-request.updated",
            payload: {
              id: pushReqId,
              nodeId: projRun.rootNodeId!,
              providerTurnId: null,
              nativeRequestRef: null,
              kind: "command",
              status: "pending",
              createdAt: now,
              resolvedAt: null,
              responseCapability: { type: "approval" },
            } as never,
          },
        });

        yield* Stream.fromQueue(liveStreamEvents).pipe(
          Stream.filter((ev) => ev.type === "workChanged"),
          Stream.take(1),
          Stream.runDrain,
        );

        const worksMid = (yield* silan.listWork(owner, { conversationId: conv.conversation.id }))
          .works;
        expect(worksMid[0]?.delegation?.status).toBe("clarification");
        const rosterDuringClarification = yield* silan.getBotRoster(owner);
        expect(rosterDuringClarification.pendingDecisions).toEqual([]);
        expect(rosterDuringClarification.bots.find((b) => b.id === bot.id)?.activity.state).toBe(
          "needsYou",
        );

        // Agent writes src/feature.ts inside the worktree and completes the run.
        yield* fs.makeDirectory(path.join(approvedWork.resource.directory, "src"), {
          recursive: true,
        });
        yield* fs.writeFileString(
          path.join(approvedWork.resource.directory, "src", "feature.ts"),
          "export const answer = 42;\n",
        );

        const completedRun: OrchestrationV2Run = {
          ...projRun,
          status: "completed",
          completedAt: now,
        };
        activeProjection = {
          ...proj,
          runs: [completedRun],
          turnItems: [
            {
              type: "assistant_message",
              text: "Added src/feature.ts.",
              streaming: false,
            } as never,
          ],
        };
        yield* Queue.offer(events, {
          sequence: 3,
          commandId: null,
          event: {
            id: EventId.make("ev-pa-done"),
            threadId: proj.thread.id,
            runId: projRun.id,
            occurredAt: now,
            type: "run.updated",
            payload: completedRun,
          },
        });

        yield* Stream.fromQueue(liveStreamEvents).pipe(
          Stream.filter((ev) => ev.type === "workChanged"),
          Stream.take(1),
          Stream.runDrain,
        );

        const finalWorks = (yield* silan.listWork(owner, { conversationId: conv.conversation.id }))
          .works;
        expect(finalWorks[0]?.status).toBe("completed");
        // Only the Git-changed file is collected — unchanged README.md and .t3-silan-inputs are omitted!
        expect(finalWorks[0]?.delegation?.result?.files.map((f) => f.path)).toEqual([
          "src/feature.ts",
        ]);
        const headCommit1 = finalWorks[0]?.delegation?.result?.gitHandoff?.headCommit;
        assert.isDefined(headCommit1);

        // Rework feedback automatically appends a deduplicated single-line lesson onto bot.skillNoteId with botAuthorId.
        const reworkFeedback = "  导出常量必须显式保持字面量窄类型\n不要退化成宽泛 number  ";
        const reworked1 = yield* silan.requestWorkRework(owner, {
          commandId: CommandId.make("cmd-rework-skill-1"),
          conversationId: conv.conversation.id,
          workId: approvedWork.id,
          expectedRevision: finalWorks[0]!.revision,
          attempt: 1,
          expectedHeadCommit: headCommit1,
          instructions: reworkFeedback,
        });
        expect(reworked1.work.delegation?.attempt).toBe(2);
        const skillAfterRework1 = yield* silan.getNote(owner, { objectId: bot.skillNoteId! });
        const reworkLearned1 = skillAfterRework1.blocks.filter(
          (b) => b.data !== null && b.botAuthorId === bot.id,
        );
        expect(reworkLearned1).toHaveLength(1);
        const reworkLearnedText1 = (
          reworkLearned1[0]?.data as {
            readonly content?: ReadonlyArray<{ readonly text?: string }>;
          } | null
        )?.content
          ?.map((item) => item.text ?? "")
          .join("");
        expect(reworkLearnedText1).toBe("导出常量必须显式保持字面量窄类型 不要退化成宽泛 number");

        const proj2 = activeProjection!;
        const projRun2 = proj2.runs[0]!;
        const completedRun2: OrchestrationV2Run = {
          ...projRun2,
          status: "completed",
          completedAt: now,
        };
        activeProjection = { ...proj2, runs: [completedRun2] };
        yield* Queue.offer(events, {
          sequence: 4,
          commandId: null,
          event: {
            id: EventId.make("ev-pa-done-2"),
            threadId: proj2.thread.id,
            runId: projRun2.id,
            occurredAt: now,
            type: "run.updated",
            payload: completedRun2,
          },
        });
        yield* Stream.fromQueue(liveStreamEvents).pipe(
          Stream.filter((ev) => {
            if (ev.type !== "workChanged") return false;
            return true;
          }),
          Stream.take(2),
          Stream.runDrain,
        );
        const afterAttempt2 = (yield* silan.listWork(owner, {
          conversationId: conv.conversation.id,
        })).works[0]!;
        if (afterAttempt2.delegation?.result?.gitHandoff?.headCommit) {
          yield* silan.requestWorkRework(owner, {
            commandId: CommandId.make("cmd-rework-skill-2-dup"),
            conversationId: conv.conversation.id,
            workId: approvedWork.id,
            expectedRevision: afterAttempt2.revision,
            attempt: 2,
            expectedHeadCommit: afterAttempt2.delegation.result.gitHandoff.headCommit,
            instructions: reworkFeedback,
          });
          const skillAfterDupRework = yield* silan.getNote(owner, { objectId: bot.skillNoteId! });
          expect(
            skillAfterDupRework.blocks.filter((b) => b.data !== null && b.botAuthorId === bot.id),
          ).toHaveLength(1);
        }
      }).pipe(Effect.provide(liveLayer));
    }).pipe(
      Effect.provide(
        GitVcsDriverModule.layer.pipe(
          Layer.provide(VcsProcess.layer),
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "silan-git-outer-" })),
          Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);

it.effect(
  "exposes availableBots in SilanRuntime context and executes proposeBot and proposeWork(botId, projectId)",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const git = yield* GitVcsDriverModule.GitVcsDriver;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "silan-bot-rt-home-" });
      const repoDir = yield* fs.makeTempDirectoryScoped({ prefix: "silan-bot-runtime-" });
      yield* git.execute({ operation: "test.init", cwd: repoDir, args: ["init", "-b", "main"] });
      yield* git.execute({
        operation: "test.cfg.name",
        cwd: repoDir,
        args: ["config", "user.name", "Test"],
      });
      yield* git.execute({
        operation: "test.cfg.email",
        cwd: repoDir,
        args: ["config", "user.email", "test@example.com"],
      });
      yield* fs.writeFileString(path.join(repoDir, "README.md"), "# Runtime Repo\n");
      yield* git.execute({ operation: "test.add", cwd: repoDir, args: ["add", "README.md"] });
      yield* git.execute({
        operation: "test.commit",
        cwd: repoDir,
        args: ["commit", "-m", "initial"],
      });

      const canonicalRepoDir = yield* fs.realPath(repoDir);
      const projectId = ProjectId.make("proj-runtime-bot");
      const projectRecord: Project = {
        id: projectId,
        title: "Runtime Project",
        workspaceRoot: canonicalRepoDir,
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-11-24T04:00:00.000Z",
        updatedAt: "2026-11-24T04:00:00.000Z",
        deletedAt: null,
      };

      const seenDynamicMessages: string[] = [];
      let callPhase = 0;
      let activeBotId = "";

      const modelLayer = Layer.succeed(SilanModelDriver, {
        binding: Effect.succeed({
          selection: {
            instanceId: ProviderInstanceId.make("silan-model"),
            model: "gpt-5",
          },
          stream: (request: SilanModelRequest) => {
            seenDynamicMessages.push(request.messages[1]?.content ?? "");
            callPhase += 1;
            if (callPhase === 1) {
              const events: ReadonlyArray<SilanModelStreamEvent> = [
                { type: "responseStarted", model: "gpt-5" },
                { type: "textDelta", text: "还没有招募任何 Bot。" },
                { type: "completed", finishReason: "stop" },
              ];
              return Stream.fromIterable(events);
            }
            if (callPhase === 2) {
              const events: ReadonlyArray<SilanModelStreamEvent> = [
                { type: "responseStarted", model: "gpt-5" },
                {
                  type: "toolCallCompleted",
                  index: 0,
                  toolCallId: "tc-propose-bot",
                  toolName: "proposeBot",
                  arguments: {
                    name: "多语言翻译审校",
                    summary: "负责多语言文案与本地化审校",
                    rationale: "后续每个版本都需要持续校对多语言文案",
                    tenancy: "permanent",
                    suggestedProjects: [{ projectId, role: "reviewer" }],
                  },
                },
                {
                  type: "toolCallCompleted",
                  index: 1,
                  toolCallId: "tc-propose-work",
                  toolName: "proposeWork",
                  arguments: {
                    title: "补充运行时单测",
                    goal: "在仓库中补充 Bot 运行时工具测试",
                    askUser: true,
                    approvalReason: "确认由主程 Bot 在项目仓库执行",
                    categories: ["read", "write"],
                    budget: 2,
                    expiresInMinutes: 60,
                    botId: activeBotId,
                    projectId,
                    acceptance: [
                      {
                        description: "单测文件存在",
                        check: { kind: "fileExists", path: "src/bot.test.ts" },
                      },
                    ],
                  },
                },
                { type: "completed", finishReason: "tool_calls" },
              ];
              return Stream.fromIterable(events);
            }
            const events: ReadonlyArray<SilanModelStreamEvent> = [
              { type: "responseStarted", model: "gpt-5" },
              { type: "textDelta", text: "已提交新协作人建议，并把任务指派给项目主程。" },
              { type: "completed", finishReason: "stop" },
            ];
            return Stream.fromIterable(events);
          },
        }),
      });

      const runtimeDeps = Layer.mergeAll(
        layerFromAdapters([mockAdapter]),
        Layer.succeed(GitVcsDriverModule.GitVcsDriver, git),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            silanDelegation: {
              ...DEFAULT_SILAN_DELEGATION_SETTINGS,
              approval: "user",
            },
          }),
        }),
        Layer.mock(ProjectService)({
          getById: (id) =>
            id === projectId
              ? Effect.succeedSome(projectRecord)
              : Effect.fail(new ProjectNotFoundError({ projectId: id }) as never),
          snapshot: Effect.succeed({
            updatedAt: "2026-11-24T04:00:00.000Z",
            projects: [projectRecord],
          }),
        }),
      );

      const runtimeLayer = Silan.layerServices.pipe(
        Layer.provide(runtimeDeps),
        Layer.provide(modelLayer),
        Layer.provide(Layer.merge(identityLayer, NodeCrypto.layer)),
        Layer.provideMerge(SqlitePersistence.layerFromPath(path.join(homeDir, "silan.sqlite"))),
        Layer.provide(ServerConfig.layerTest(canonicalRepoDir, homeDir)),
      );

      yield* Effect.gen(function* () {
        const silan = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner;

        const convId = SilanConversationId.make("conv-bot-rt");
        const created = yield* silan.createConversation(owner, {
          commandId: CommandId.make("cmd-rt-conv"),
          conversationId: convId,
          initialMessage: {
            content: "先看看当前状态",
            runRequest: { materials: [] },
          },
        });
        yield* runtime.drain("foreground");
        // Turn 1 had zero Bots -> availableBots is completely omitted from dynamicMessage!
        expect(seenDynamicMessages[0]).not.toContain("availableBots");

        const { bot: engBot } = yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-rt-eng"),
          change: {
            action: "create",
            name: "后端工程师",
            summary: "负责服务端开发与单测",
            defaultRunner: {
              kind: "codingCli" as const,
              instanceId: runnerInstance,
              model: "gpt-5",
            },
            memberships: [{ projectId, role: "lead", access: "workspaceWrite" }],
          },
        });
        activeBotId = engBot.id;

        const secondTurn = yield* silan.appendUserMessage(owner, {
          commandId: CommandId.make("cmd-rt-turn2"),
          conversationId: convId,
          expectedRevision: created.conversation.revision,
          content: "帮我招一个长期做多语言审校的协作人，并让后端工程师补单测",
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");

        // Turn 2 saw availableBots with the active engineer Bot and its project membership!
        expect(seenDynamicMessages[1]).toContain('"availableBots"');
        expect(seenDynamicMessages[1]).toContain(engBot.id);
        expect(seenDynamicMessages[1]).toContain(projectId);

        const roster = yield* silan.getBotRoster(owner);
        const proposedBot = roster.bots.find((b) => b.lifecycle === "proposed");
        expect(proposedBot).toBeDefined();
        expect(proposedBot?.name).toBe("多语言翻译审校");
        expect(proposedBot?.source).toBe("silanRecruited");
        expect(proposedBot?.avatar.seed).toBe("tr");
        expect(proposedBot?.proposal?.suggestedMemberships).toEqual([
          {
            projectId,
            role: "reviewer",
            access: "readOnly",
            maxHelpers: 0,
          },
        ]);

        const works = (yield* silan.listWork(owner, { conversationId: convId })).works;
        expect(works).toHaveLength(1);
        expect(works[0]?.botId).toBe(engBot.id);
        expect(works[0]?.projectId).toBe(projectId);

        const detail = yield* silan.getConversation(owner, {
          conversationId: convId,
          includeRuns: true,
        });
        const turn2Run = detail.runs?.find((r) => r.id === secondTurn.runId);
        expect(turn2Run?.text).toBe("已提交新协作人建议，并把任务指派给项目主程。");
        expect(turn2Run?.activity).toContainEqual(
          expect.objectContaining({
            kind: "bot",
            action: "propose",
            botId: proposedBot!.id,
            name: "多语言翻译审校",
          }),
        );
        expect(turn2Run?.activity).toContainEqual(
          expect.objectContaining({
            kind: "tool",
            tool: "proposeWork",
            target: "补充运行时单测",
            mutating: true,
          }),
        );
        // Runs that proposed a Bot are side-effecting and never auto-retryable on failure.
        expect(
          isSilanRunRetryable({
            ...turn2Run!,
            status: "failed",
            failure: "modelTimeout",
          }),
        ).toBe(false);
      }).pipe(Effect.provide(runtimeLayer));
    }).pipe(
      Effect.provide(
        GitVcsDriverModule.layer.pipe(
          Layer.provide(VcsProcess.layer),
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "silan-git-rt-" })),
          Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);

it.effect(
  "selects first ready provider and its default model in proposeFromRun, fails with providerUnavailable when none are ready, and gates launchBotThread preflight",
  () =>
    Effect.gen(function* () {
      const claudeInstance = ProviderInstanceId.make("claudeAgent");
      const claudeAdapter: ProviderAdapterV2["Service"] = {
        instanceId: claudeInstance,
        driver: ProviderDriverKind.make("claudeAgent"),
        getCapabilities: () => Effect.die("unused in test"),
        planSelectionTransition: () => Effect.die("unused in test"),
        openSession: () => Effect.die("unused in test"),
      };
      const projectId = ProjectId.make("proj-w21");
      const projectRecord: Project = {
        id: projectId,
        title: "W21 Project",
        workspaceRoot: "/tmp/w21-project",
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-11-25T00:00:00.000Z",
        updatedAt: "2026-11-25T00:00:00.000Z",
        deletedAt: null,
      };

      const unreadyCodexSnapshot: ServerProvider = {
        instanceId: runnerInstance,
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
        installed: false,
        version: null,
        status: "error",
        auth: { status: "unauthenticated" },
        checkedAt: "2026-11-25T00:00:00.000Z",
        message: "Codex CLI not installed",
        models: [
          {
            slug: "gpt-5.4",
            name: "GPT-5.4",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
        slashCommands: [],
        skills: [],
      };

      const readyClaudeSnapshot: ServerProvider = {
        instanceId: claudeInstance,
        driver: ProviderDriverKind.make("claudeAgent"),
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-11-25T00:00:00.000Z",
        models: [
          {
            slug: "claude-sonnet-4-6",
            name: "Claude Sonnet 4.6",
            isCustom: false,
            capabilities: null,
          },
          {
            slug: "claude-opus-4-6",
            name: "Claude Opus 4.6",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
        slashCommands: [],
        skills: [],
      };

      let currentProviders: ReadonlyArray<ServerProvider> = [
        unreadyCodexSnapshot,
        readyClaudeSnapshot,
      ];
      let launchCalls = 0;
      const seenToolResults: string[] = [];
      let modelRound = 0;

      const modelLayer = Layer.succeed(SilanModelDriver, {
        binding: Effect.succeed({
          selection: {
            instanceId: ProviderInstanceId.make("silan-model"),
            model: "gemini-4-pro",
          },
          stream: (request: SilanModelRequest) => {
            const toolMsg = [...request.messages].toReversed().find((m) => m.role === "tool");
            if (toolMsg && typeof toolMsg.content === "string") {
              seenToolResults.push(toolMsg.content);
            }
            modelRound += 1;
            if (modelRound === 1 || modelRound === 3) {
              const name = modelRound === 1 ? "代码审查助手" : "无可用执行器时的助手";
              return Stream.fromIterable<SilanModelStreamEvent>([
                { type: "responseStarted", model: "gemini-4-pro" },
                {
                  type: "toolCallCompleted",
                  index: 0,
                  toolCallId: `tc-w21-${modelRound}`,
                  toolName: "proposeBot",
                  arguments: {
                    name,
                    summary: "负责审查提交",
                    rationale: "持续把关质量",
                    tenancy: "permanent",
                  },
                },
                { type: "completed", finishReason: "tool_calls" },
              ]);
            }
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "gemini-4-pro" },
              {
                type: "textDelta",
                text: modelRound === 2 ? "已提议代码审查助手。" : "当前没有已就绪的执行器可用。",
              },
              { type: "completed", finishReason: "stop" },
            ]);
          },
        }),
      });

      const deps = Layer.mergeAll(
        // Both adapters exist in V2 registry, while ProviderRegistry carries live readiness!
        layerFromAdapters([mockAdapter, claudeAdapter]),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.sync(() => currentProviders),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        }),
        Layer.mock(ProjectService)({
          getById: (id) =>
            id === projectId
              ? Effect.succeedSome(projectRecord)
              : Effect.fail(new ProjectNotFoundError({ projectId: id }) as never),
          snapshot: Effect.succeed({
            updatedAt: "2026-11-25T00:00:00.000Z",
            projects: [projectRecord],
          }),
        }),
        Layer.mock(ThreadLaunchService)({
          launch: (input) =>
            Effect.gen(function* () {
              launchCalls += 1;
              const now = yield* DateTime.now;
              const built = buildThreadProjection(input, now);
              return {
                threadId: built.threadId,
                resumed: false,
                snapshotSequence: 1,
                projection: built.projection,
              };
            }),
        }),
        Layer.mock(OrchestratorV2)({
          streamStoredEventsFrom: () => Stream.never,
          getThreadRecords: (threadId) =>
            Effect.fail(
              new OrchestratorProjectionError({
                threadId,
                cause: new ProjectionStoreThreadNotFoundError({ threadId }),
              }),
            ),
          dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] }),
        }),
      );

      const testLayer = Silan.layerServices.pipe(
        Layer.provide(deps),
        Layer.provide(modelLayer),
        Layer.provide(Layer.merge(identityLayer, NodeCrypto.layer)),
        Layer.provideMerge(SqlitePersistence.layerMemory),
      );

      yield* Effect.gen(function* () {
        const silan = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner;

        // 1. Codex is unready, Claude is ready with default model claude-opus-4-6.
        const convId = SilanConversationId.make("conv-w21");
        const created = yield* silan.createConversation(owner, {
          commandId: CommandId.make("cmd-w21-c1"),
          conversationId: convId,
          initialMessage: {
            content: "招一个代码审查助手",
            runRequest: { materials: [] },
          },
        });
        yield* runtime.drain("foreground");

        const rosterAfterReady = yield* silan.getBotRoster(owner);
        const proposed = rosterAfterReady.bots.find((b) => b.name === "代码审查助手");
        expect(proposed?.defaultRunner).toEqual({
          kind: "codingCli",
          instanceId: claudeInstance,
          model: "claude-opus-4-6",
        });

        // Turn 1 tool result & run activity must carry the structured inline draft card.
        const draftToolResult = JSON.parse(seenToolResults[0]!) as {
          readonly botId?: string;
          readonly draft?: {
            readonly botId: string;
            readonly name: string;
            readonly defaultRunner: {
              readonly kind: string;
              readonly instanceId: string;
              readonly model: string;
            };
          };
        };
        expect(draftToolResult.draft?.botId).toBe(proposed?.id);
        expect(draftToolResult.draft?.name).toBe("代码审查助手");
        expect(draftToolResult.draft?.defaultRunner).toEqual({
          kind: "codingCli",
          instanceId: claudeInstance,
          model: "claude-opus-4-6",
        });
        const msgsAfterTurn1 = yield* silan.listMessages(owner, {
          conversationId: convId,
          includeRuns: true,
        });
        const draftActivity = (msgsAfterTurn1.runs ?? [])
          .flatMap((run) => run.activity ?? [])
          .find((entry) => entry.kind === "bot" && entry.action === "propose");
        expect(draftActivity?.kind).toBe("bot");
        if (draftActivity?.kind === "bot") {
          expect(draftActivity.draft?.botId).toBe(proposed?.id);
        }

        // Accept the proposed Bot with an updated avatar and add it to the project.
        const { bot: activeBot } = yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-w21-accept"),
          change: {
            action: "acceptProposal",
            botId: proposed!.id,
            expectedRevision: proposed!.revision,
            avatar: { seed: "pool-07" },
            memberships: [{ projectId, role: "reviewer" }],
          },
        });
        expect(activeBot.avatar).toEqual({ seed: "pool-07" });

        // 2. Now make ALL providers unready (including auth.status === "unknown" with canAuthenticate: true):
        // proposeBot must return a structured needsCodingProvider setup card + providerSetup activity,
        // and launchBotThread must reject in preflight without calling launch or tripping holds.
        currentProviders = [
          unreadyCodexSnapshot,
          {
            ...readyClaudeSnapshot,
            status: "ready",
            auth: { status: "unknown" },
            setup: { canAuthenticate: true, canInstall: false },
          },
        ];

        yield* silan.appendUserMessage(owner, {
          commandId: CommandId.make("cmd-w21-c2"),
          conversationId: convId,
          expectedRevision: created.conversation.revision,
          content: "再招一个助手",
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");

        const setupToolResult = JSON.parse(seenToolResults.at(-1)!) as {
          readonly status?: string;
          readonly reason?: string;
          readonly card?: {
            readonly requestedBotName?: string;
            readonly options: ReadonlyArray<{
              readonly instanceId: string;
              readonly installMethod: string;
              readonly settingsPath: string;
            }>;
          };
        };
        expect(setupToolResult.status).toBe("needsCodingProvider");
        expect(setupToolResult.reason).toBe("providerUnavailable");
        expect(setupToolResult.card?.requestedBotName).toBe("无可用执行器时的助手");
        expect(setupToolResult.card?.options.length).toBeGreaterThanOrEqual(2);
        expect(
          setupToolResult.card?.options.some(
            (opt) => opt.instanceId === runnerInstance && opt.installMethod === "managed",
          ),
        ).toBe(true);
        expect(
          setupToolResult.card?.options.every((opt) => opt.settingsPath === "/settings/providers"),
        ).toBe(true);

        const msgsAfterTurn2 = yield* silan.listMessages(owner, {
          conversationId: convId,
          includeRuns: true,
        });
        const setupActivity = (msgsAfterTurn2.runs ?? [])
          .flatMap((run) => run.activity ?? [])
          .find((entry) => entry.kind === "providerSetup");
        expect(setupActivity?.kind).toBe("providerSetup");
        if (setupActivity?.kind === "providerSetup") {
          expect(setupActivity.reason).toBe("needsCodingProvider");
          expect(setupActivity.card.requestedBotName).toBe("无可用执行器时的助手");
        }

        const rosterAfterNoneReady = yield* silan.getBotRoster(owner);
        expect(
          rosterAfterNoneReady.bots.find((b) => b.name === "无可用执行器时的助手"),
        ).toBeUndefined();

        const preflightRejected = yield* silan
          .launchBotThread(owner, {
            commandId: CommandId.make("cmd-w21-launch-unready"),
            botId: activeBot.id,
            projectId,
            initialMessage: "审查最新改动",
          })
          .pipe(Effect.flip);
        expect(preflightRejected).toMatchObject({
          _tag: "SilanBotError",
          reason: "providerUnavailable",
        });
        expect(launchCalls).toBe(0);

        const rosterAfterRejectedLaunch = yield* silan.getBotRoster(owner);
        expect(rosterAfterRejectedLaunch.threadAssignments).toEqual([]);
        expect(rosterAfterRejectedLaunch.bots.find((b) => b.id === activeBot.id)?.holds).toEqual(
          [],
        );
      }).pipe(Effect.provide(testLayer));
    }),
);

it.effect(
  "projects scoped nowSurface (attention, recentUserDecisions, selfState) and cross-turn action recall",
  () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("proj-w11");
      const projectRecord: Project = {
        id: projectId,
        title: "Silan W11",
        workspaceRoot: "/tmp/silan-w11",
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-11-25T00:00:00.000Z",
        updatedAt: "2026-11-25T00:00:00.000Z",
        deletedAt: null,
      };
      const readyCodex: ServerProvider = {
        instanceId: runnerInstance,
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-11-25T00:00:00.000Z",
        models: [
          {
            slug: "gpt-5.4",
            name: "GPT-5.4",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
        slashCommands: [],
        skills: [],
      };

      const seenRequests: SilanModelRequest[] = [];
      let turnIndex = 0;
      const modelLayer = Layer.succeed(SilanModelDriver, {
        binding: Effect.succeed({
          selection: { instanceId: runnerInstance, model: "gemini-4-pro" },
          stream: (request: SilanModelRequest) => {
            seenRequests.push(request);
            const hasTool = request.messages.some((m) => m.role === "tool");
            const lastUser = [...request.messages].toReversed().find((m) => m.role === "user");
            if (!hasTool && lastUser?.content === "第一轮提议") {
              turnIndex += 1;
              return Stream.fromIterable<SilanModelStreamEvent>([
                { type: "responseStarted", model: "gemini-4-pro" },
                {
                  type: "toolCallCompleted",
                  index: 0,
                  toolCallId: `tc-w11-bot-${turnIndex}`,
                  toolName: "proposeBot",
                  arguments: {
                    name: "代码审查官",
                    summary: "审查关键改动",
                    rationale: "保障代码质量",
                    tenancy: "permanent",
                  },
                },
                {
                  type: "toolCallCompleted",
                  index: 1,
                  toolCallId: `tc-w11-work-${turnIndex}`,
                  toolName: "proposeWork",
                  arguments: {
                    title: "清理旧脚本",
                    goal: "删除废弃脚本",
                    askUser: true,
                    approvalReason: "涉及删除文件",
                    categories: ["read", "write"],
                    budget: 1,
                    expiresInMinutes: 60,
                    acceptance: [
                      {
                        description: "旧脚本已清理",
                        check: { kind: "fileExists", path: "cleanup.log" },
                      },
                    ],
                  },
                },
                { type: "completed", finishReason: "tool_calls" },
              ]);
            }
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "gemini-4-pro" },
              { type: "textDelta", text: "已经安排好了。" },
              { type: "completed", finishReason: "stop" },
            ]);
          },
        }),
      });

      const deps = Layer.mergeAll(
        layerFromAdapters([mockAdapter]),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([readyCodex]),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        }),
        Layer.mock(ProjectService)({
          getById: (id) =>
            id === projectId
              ? Effect.succeedSome(projectRecord)
              : Effect.fail(new ProjectNotFoundError({ projectId: id }) as never),
          snapshot: Effect.succeed({
            updatedAt: "2026-11-25T00:00:00.000Z",
            projects: [projectRecord],
          }),
        }),
        Layer.mock(ThreadLaunchService)({
          launch: () => Effect.die("unused"),
        }),
        Layer.mock(OrchestratorV2)({
          streamStoredEventsFrom: () => Stream.never,
          getThreadRecords: (threadId) =>
            Effect.fail(
              new OrchestratorProjectionError({
                threadId,
                cause: new ProjectionStoreThreadNotFoundError({ threadId }),
              }),
            ),
          dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] }),
        }),
      );

      const testLayer = Silan.layerServices.pipe(
        Layer.provide(deps),
        Layer.provide(modelLayer),
        Layer.provide(Layer.merge(identityLayer, NodeCrypto.layer)),
        Layer.provideMerge(SqlitePersistence.layerMemory),
      );

      yield* Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-11-25T01:30:00.000Z"));
        const silan = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const sql = yield* SqlClient.SqlClient;
        yield* registerOwner;

        // Seed a proposed Bot under another owner_scope to verify strict SQL scope isolation.
        const foreignBotJson = JSON.stringify({
          id: "bot_foreign_scope",
          environmentId,
          ownerScope: "personal:other-owner",
          revision: 1,
          name: "外部租户助手",
          avatar: { seed: "eng" },
          summary: "不该泄漏到主用户上下文",
          instructions: "",
          source: "silanRecruited",
          tenancy: "permanent",
          originText: null,
          leaveAt: null,
          lifecycle: "proposed",
          holds: [],
          reportsTo: { kind: "silan" },
          defaultRunner: { kind: "codingCli", instanceId: runnerInstance, model: "gpt-5.4" },
          budgetPolicy: { maxConsecutiveFailures: 3 },
          skillNoteId: null,
          categoryId: null,
          pinnedAt: null,
          sortOrder: 100,
          proposal: { rationale: "隔离校验", suggestedMemberships: [] },
          createdAt: "2026-11-25T01:30:00.000Z",
          updatedAt: "2026-11-25T01:30:00.000Z",
        });
        yield* sql`
          INSERT INTO silan_scope_states (
            environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
          ) VALUES (
            ${environmentId}, 'personal:other-owner', 'other-owner', 0, 0,
            '2026-11-25T01:30:00.000Z', '2026-11-25T01:30:00.000Z'
          )
        `;
        yield* sql`
          INSERT INTO silan_bots (
            environment_id, owner_scope, bot_id, revision, lifecycle, tenancy, category_id,
            leave_at_ms, sort_order, consecutive_failures, bot_json, created_at, updated_at
          ) VALUES (
            ${environmentId}, 'personal:other-owner', 'bot_foreign_scope', 1, 'proposed', 'permanent', NULL,
            NULL, 100, 0, ${foreignBotJson}, '2026-11-25T01:30:00.000Z', '2026-11-25T01:30:00.000Z'
          )
        `;

        // Turn 1: empty state for owner -> nowSurface is completely omitted.
        const convId = SilanConversationId.make("conv-w11");
        const t1 = yield* silan.createConversation(owner, {
          commandId: CommandId.make("cmd-w11-t1"),
          conversationId: convId,
          initialMessage: { content: "第一轮提议", runRequest: { materials: [] } },
        });
        yield* runtime.drain("foreground");

        const readSystemContext = (
          messages: ReadonlyArray<{ role: string; content: string | null }> | undefined,
        ) => {
          const parts = (messages ?? [])
            .slice(1)
            .filter((m) => m.role === "system" && typeof m.content === "string")
            .map((m) => m.content as string);
          const merged: Record<string, unknown> = {};
          for (const part of parts) {
            Object.assign(merged, JSON.parse(part) as Record<string, unknown>);
          }
          return { text: parts.join("\n"), data: merged };
        };

        const dyn1 = readSystemContext(seenRequests[0]?.messages).data;
        expect(dyn1).not.toHaveProperty("nowSurface");
        expect(dyn1).toHaveProperty("clock", {
          localDate: "2026-11-25",
          weekday: "Wed",
          timeZone: "UTC",
        });

        // Add 3 extra proposed Bots so pending attention items (> 4 total) exercise the 4-item cap.
        for (const [idx, label] of (["待审A", "待审B", "待审C"] as const).entries()) {
          yield* TestClock.adjust("10 seconds");
          yield* silan.mutateBot(owner, {
            commandId: CommandId.make(`cmd-w11-extra-${idx}`),
            change: {
              action: "propose",
              name: label,
              summary: `摘要 ${label}`,
              tenancy: idx === 0 ? "temporary" : "permanent",
              defaultRunner: { kind: "codingCli", instanceId: runnerInstance, model: "gpt-5.4" },
              proposal: { rationale: `理由 ${label}`, suggestedMemberships: [] },
            },
          });
        }

        // Turn 2: includes client timeZone; sees capped attention (max 4), Chinese labels,
        // selfState, zero cross-scope leakage, zero avatar.seed, AND Turn 1 cross-turn action recall!
        yield* TestClock.adjust("1 minute");
        const t2 = yield* silan.appendUserMessage(owner, {
          commandId: CommandId.make("cmd-w11-t2"),
          conversationId: convId,
          expectedRevision: t1.conversation.revision,
          content: "刚才你做了什么？",
          clientMetadata: { surface: "web", timeZone: "Asia/Shanghai", uiLocale: "zh-CN" },
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");

        const req2 = seenRequests.at(-1)!;
        const { text: dyn2Text, data: dyn2Data } = readSystemContext(req2.messages);
        const dyn2 = dyn2Data as {
          nowSurface?: {
            attention?: ReadonlyArray<Record<string, unknown>>;
            recentUserDecisions?: ReadonlyArray<Record<string, unknown>>;
            selfState?: {
              localTimeOfDay?: string;
              uiLocale?: string;
              bots?: Record<string, number>;
            };
          };
        };
        expect(dyn2Text).not.toContain("外部租户助手");
        expect(dyn2Text).not.toContain("avatar");
        expect(dyn2.nowSurface?.attention?.length).toBe(4);
        expect(
          dyn2.nowSurface?.attention?.some(
            (item) => item.kind === "botProposal" && item.tenancy === "临时",
          ),
        ).toBe(true);
        expect(dyn2.nowSurface?.recentUserDecisions).toBeUndefined();
        expect(dyn2.nowSurface?.selfState).toEqual({
          localTimeOfDay: "上午 09:31",
          uiLocale: "zh-CN",
          bots: { permanent: 0, temporary: 0, proposed: 4, paused: 0 },
        });
        expect(dyn2Data).toHaveProperty("clock", {
          localDate: "2026-11-25",
          weekday: "Wed",
          timeZone: "Asia/Shanghai",
        });
        const assistantHistory = req2.messages
          .filter((m) => m.role === "assistant")
          .map((m) => m.content);
        expect(assistantHistory[0]).toContain("已经安排好了。");
        expect(assistantHistory[0]).toContain("（本轮动作：");
        expect(assistantHistory[0]).toContain("拟了 Bot 草案「代码审查官」");
        expect(assistantHistory[0]).toContain("发起了任务提案「清理旧脚本」");

        // User decides Bot proposals and revokes the pending Work strictly AFTER Turn 2.
        const roster = yield* silan.getBotRoster(owner);
        const reviewerBot = roster.bots.find((b) => b.name === "代码审查官")!;
        const extraBotA = roster.bots.find((b) => b.name === "待审A")!;
        const works = (yield* silan.listWork(owner, { conversationId: convId })).works;
        const scriptWork = works.find((w) => w.title === "清理旧脚本")!;

        yield* TestClock.adjust("2 minutes");
        yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-w11-accept-reviewer"),
          change: {
            action: "acceptProposal",
            botId: reviewerBot.id,
            expectedRevision: reviewerBot.revision,
          },
        });
        yield* TestClock.adjust("5 seconds");
        yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-w11-reject-a"),
          change: {
            action: "rejectProposal",
            botId: extraBotA.id,
            expectedRevision: extraBotA.revision,
          },
        });
        yield* TestClock.adjust("5 seconds");
        yield* silan.revokeWork(owner, {
          commandId: CommandId.make("cmd-w11-revoke-work"),
          conversationId: convId,
          workId: scriptWork.id,
          expectedRevision: scriptWork.revision,
        });

        // Turn 3: sees the 3 user decisions made after Turn 2 and within 30 min.
        yield* TestClock.adjust("1 minute");
        const t3 = yield* silan.appendUserMessage(owner, {
          commandId: CommandId.make("cmd-w11-t3"),
          conversationId: convId,
          expectedRevision: t2.conversation.revision,
          content: "我刚刚点完按钮了",
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");

        const dyn3 = readSystemContext(seenRequests.at(-1)?.messages).data as {
          nowSurface?: {
            attention?: ReadonlyArray<Record<string, unknown>>;
            recentUserDecisions?: ReadonlyArray<{
              kind: string;
              outcome: string;
              titleOrName: string;
            }>;
            selfState?: { bots?: Record<string, number> };
          };
        };
        expect(
          dyn3.nowSurface?.recentUserDecisions?.map(({ kind, outcome, titleOrName }) => ({
            kind,
            outcome,
            titleOrName,
          })),
        ).toEqual([
          { kind: "work", outcome: "已撤销", titleOrName: "清理旧脚本" },
          { kind: "botProposal", outcome: "已拒绝", titleOrName: "待审A" },
          { kind: "botProposal", outcome: "已接受", titleOrName: "代码审查官" },
        ]);
        expect(dyn3.nowSurface?.selfState?.bots).toEqual({
          permanent: 1,
          temporary: 0,
          proposed: 2,
          paused: 0,
        });

        // Turn 4: no new user clicks after Turn 3 -> recentUserDecisions omitted!
        yield* TestClock.adjust("1 minute");
        const t4 = yield* silan.appendUserMessage(owner, {
          commandId: CommandId.make("cmd-w11-t4"),
          conversationId: convId,
          expectedRevision: t3.conversation.revision,
          content: "继续聊别的",
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");

        const dyn4 = readSystemContext(seenRequests.at(-1)?.messages).data as {
          nowSurface?: { recentUserDecisions?: unknown };
        };
        expect(dyn4.nowSurface?.recentUserDecisions).toBeUndefined();

        // User decides another Bot, then > 30 minutes elapse -> outside 30-min window -> omitted!
        const extraBotB = (yield* silan.getBotRoster(owner)).bots.find((b) => b.name === "待审B")!;
        yield* TestClock.adjust("1 minute");
        yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-w11-reject-b"),
          change: {
            action: "rejectProposal",
            botId: extraBotB.id,
            expectedRevision: extraBotB.revision,
          },
        });
        yield* TestClock.adjust("31 minutes");
        yield* silan.appendUserMessage(owner, {
          commandId: CommandId.make("cmd-w11-t5"),
          conversationId: convId,
          expectedRevision: t4.conversation.revision,
          content: "半小时后再来问",
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");

        const dyn5 = readSystemContext(seenRequests.at(-1)?.messages).data as {
          nowSurface?: { recentUserDecisions?: unknown };
        };
        expect(dyn5.nowSurface?.recentUserDecisions).toBeUndefined();
      }).pipe(Effect.provide(testLayer));
    }),
);

it.effect(
  "launches read-only Bot threads in an isolated managed discussion folder for mountless groups without touching user repositories",
  () =>
    Effect.gen(function* () {
      const realRepoProjectId = ProjectId.make("proj-user-real-repo");
      const nowIso = "2026-11-26T01:00:00.000Z";
      const projectStore = new Map<ProjectId, Project>([
        [
          realRepoProjectId,
          {
            id: realRepoProjectId,
            title: "User Real Repo",
            workspaceRoot: "/tmp/user-real-repo-do-not-touch",
            defaultModelSelection: null,
            scripts: [],
            archivedAt: null,
            createdAt: nowIso,
            updatedAt: nowIso,
            deletedAt: null,
          },
        ],
      ]);
      const launchedInputs: ThreadLaunchInput[] = [];
      const dispatchedQueue = yield* Queue.unbounded<Record<string, unknown>>();
      const projections = new Map<ThreadId, OrchestrationV2ThreadProjection>();
      const threadEventQueues = new Map<ThreadId, Queue.Queue<OrchestrationV2StoredEvent>>();
      const readyCodex: ServerProvider = {
        instanceId: runnerInstance,
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: nowIso,
        models: [
          {
            slug: "gpt-5.4",
            name: "GPT-5.4",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
        slashCommands: [],
        skills: [],
      };

      const projectLayer = Layer.succeed(ProjectService, {
        create: (input) =>
          Effect.sync(() => {
            const record: Project = {
              id: input.projectId,
              title: input.title,
              workspaceRoot: input.workspaceRoot,
              defaultModelSelection: null,
              scripts: [],
              archivedAt: null,
              createdAt: nowIso,
              updatedAt: nowIso,
              deletedAt: null,
            };
            projectStore.set(record.id, record);
            return record;
          }),
        bootstrap: (input) =>
          Effect.sync(() => {
            const existing = [...projectStore.values()].find(
              (project) =>
                project.deletedAt === null && project.workspaceRoot === input.workspaceRoot,
            );
            if (existing) return { project: existing, created: false };
            const record: Project = {
              id: input.projectId,
              title: input.title,
              workspaceRoot: input.workspaceRoot,
              defaultModelSelection: null,
              scripts: [],
              archivedAt: null,
              createdAt: nowIso,
              updatedAt: nowIso,
              deletedAt: null,
            };
            projectStore.set(record.id, record);
            return { project: record, created: true };
          }),
        update: (input) =>
          Effect.gen(function* () {
            const current = projectStore.get(input.projectId);
            if (!current) {
              return yield* new ProjectNotFoundError({ projectId: input.projectId });
            }
            const next: Project = {
              ...current,
              ...(input.title === undefined ? {} : { title: input.title }),
              ...(input.archived === undefined
                ? {}
                : { archivedAt: input.archived ? nowIso : null }),
              updatedAt: nowIso,
            };
            projectStore.set(next.id, next);
            return next;
          }),
        delete: (input) => Effect.fail(new ProjectNotFoundError({ projectId: input.projectId })),
        getById: (id) => Effect.sync(() => Option.fromUndefinedOr(projectStore.get(id))),
        getByWorkspaceRoot: (workspaceRoot) =>
          Effect.sync(() =>
            Option.fromUndefinedOr(
              [...projectStore.values()].find((project) => project.workspaceRoot === workspaceRoot),
            ),
          ),
        workspaceScanDirectory: (cwd) => Effect.succeed(cwd),
        snapshot: Effect.sync(() => ({
          updatedAt: nowIso,
          projects: [...projectStore.values()],
        })),
        listPage: () =>
          Effect.sync(() => ({
            projects: [...projectStore.values()],
            nextCursor: null,
          })),
        getShell: () => Effect.succeedNone,
        listShells: () => Effect.succeed([]),
      });

      const deps = Layer.mergeAll(
        layerFromAdapters([mockAdapter]),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([readyCodex]),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            silanDelegation: {
              ...DEFAULT_SILAN_DELEGATION_SETTINGS,
              approval: "silan",
            },
          }),
        }),
        projectLayer,
        Layer.mock(GitWorkflowService)({
          repositoryRoot: (cwd) =>
            cwd === "/tmp/user-real-repo-do-not-touch" ? Effect.succeed(cwd) : Effect.succeed(null),
          currentBranch: () => Effect.succeed("main"),
        }),
        Layer.mock(ThreadLaunchService)({
          launch: (input) =>
            Effect.gen(function* () {
              launchedInputs.push(input);
              const tid = input.threadId ?? ThreadId.make("fallback-discussion-thread");
              if (!threadEventQueues.has(tid)) {
                threadEventQueues.set(tid, yield* Queue.unbounded<OrchestrationV2StoredEvent>());
              }
              const now = yield* DateTime.now;
              const built = buildThreadProjection(input, now);
              projections.set(tid, built.projection);
              return {
                threadId: tid,
                projection: built.projection,
                resumed: false,
              };
            }),
        }),
        Layer.mock(OrchestratorV2)({
          streamStoredEventsFrom: (opts) =>
            Stream.unwrap(
              Effect.gen(function* () {
                const threadId = opts?.threadId ?? ThreadId.make("fallback-discussion-thread");
                let q = threadEventQueues.get(threadId);
                if (!q) {
                  q = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
                  threadEventQueues.set(threadId, q);
                }
                return Stream.fromQueue(q);
              }),
            ),
          getThreadRecords: (threadId) => {
            const found = projections.get(threadId);
            return found
              ? Effect.succeed(found)
              : Effect.fail(
                  new OrchestratorProjectionError({
                    threadId,
                    cause: new ProjectionStoreThreadNotFoundError({ threadId }),
                  }),
                );
          },
          dispatch: (command) =>
            Queue.offer(dispatchedQueue, command as unknown as Record<string, unknown>).pipe(
              Effect.as({ sequence: 1, storedEvents: [] }),
            ),
        }),
      );

      const base = Layer.mergeAll(
        SqlitePersistence.layerMemory,
        identityLayer,
        ServerConfig.layerTest(process.cwd(), { prefix: "silan-group-discuss-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
        NodeServices.layer,
        NodeCrypto.layer,
      );
      const auth = AuthSessions.layer.pipe(Layer.provide(base));
      const silanLayer = Silan.layerServices.pipe(
        Layer.provide(unconfiguredModelLayer),
        Layer.provideMerge(Layer.mergeAll(base, auth, deps)),
      );

      return yield* Effect.gen(function* () {
        yield* registerOwner;
        const silan = yield* SilanService.SilanService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;

        const bot = (yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-discuss-bot"),
          change: {
            action: "create",
            name: "讨论搭档",
            summary: "帮忙梳理想法与方案",
            tenancy: "permanent",
            defaultRunner: { kind: "codingCli", instanceId: runnerInstance, model: "gpt-5.4" },
          },
        })).bot;
        const outsiderBot = (yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-discuss-outsider"),
          change: {
            action: "create",
            name: "群外助手",
            summary: "未入群的助手",
            tenancy: "permanent",
            defaultRunner: { kind: "codingCli", instanceId: runnerInstance, model: "gpt-5.4" },
          },
        })).bot;

        const researchSpace = (yield* silan.mutateSpace(owner, {
          commandId: CommandId.make("cmd-discuss-space"),
          change: {
            action: "create",
            title: "纯研究空间",
            goal: "无挂载研究讨论",
          },
        })).space;
        const otherSpace = (yield* silan.mutateSpace(owner, {
          commandId: CommandId.make("cmd-discuss-other-space"),
          change: {
            action: "create",
            title: "其他空间",
            goal: "隔离测试目标",
          },
        })).space;
        const tempBot = (yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-discuss-temp-bot"),
          change: {
            action: "create",
            name: "空间临时工",
            summary: "仅限其他空间",
            tenancy: "temporary",
            spaceId: otherSpace.id,
            defaultRunner: { kind: "codingCli", instanceId: runnerInstance, model: "gpt-5.4" },
          },
        })).bot;

        const standaloneGroup = (yield* silan.mutateBotGroup(owner, {
          commandId: CommandId.make("cmd-discuss-grp-standalone"),
          change: {
            action: "create",
            title: "不知道",
            goal: "纯聊天讨论",
            spaceId: null,
            projectId: null,
            members: [{ botId: bot.id, role: "helper" }],
          },
        })).group;
        const researchGroup = (yield* silan.mutateBotGroup(owner, {
          commandId: CommandId.make("cmd-discuss-grp-research"),
          change: {
            action: "create",
            title: "研究讨论群",
            goal: "梳理竞品结论",
            spaceId: researchSpace.id,
            projectId: null,
            members: [{ botId: bot.id, role: "helper" }],
          },
        })).group;

        // 1. Standalone pure discussion group (0 mounts, no space, no project) launches cleanly.
        const standaloneLaunch = yield* silan.launchBotThread(owner, {
          commandId: CommandId.make("cmd-discuss-launch-standalone"),
          botId: bot.id,
          groupId: standaloneGroup.id,
          roleInTask: "helper",
          autoJoinRole: "member",
          initialMessage: "@讨论搭档 你好",
        });
        expect(standaloneLaunch.assignment.projectId).not.toBe(realRepoProjectId);
        expect(standaloneLaunch.assignment.spaceId).toBeNull();
        expect(standaloneLaunch.assignment.mountId).toBeNull();
        expect(standaloneLaunch.assignment.effectiveAccess).toBe("readOnly");

        const launch1 = launchedInputs[0];
        expect(launch1).toBeDefined();
        expect(launch1?.projectId).toBe(ProjectId.make(`silan-group-discuss:${environmentId}`));
        expect(launch1?.runtimeMode).toBe("approval-required");
        expect(launch1?.interactionMode).toBe("default");
        expect(launch1?.workspaceStrategy.type).toBe("existing_worktree");
        const dir1 =
          launch1?.workspaceStrategy.type === "existing_worktree"
            ? launch1.workspaceStrategy.worktreePath
            : "";
        expect(dir1).toContain("group-discussions");
        expect(dir1).not.toContain("user-real-repo-do-not-touch");
        expect(yield* fs.exists(dir1)).toBe(true);
        const baseReal = yield* fs.realPath(config.baseDir);
        expect(dir1.startsWith(baseReal)).toBe(true);
        expect(launch1?.initialMessage?.text).toContain("no mounted code repository");

        // Pure discussion groups do not bootstrap a fake "Silan Group Discussions" project.
        const internalProj = projectStore.get(
          ProjectId.make(`silan-group-discuss:${environmentId}`),
        );
        expect(internalProj).toBeUndefined();
        const mountables = yield* silan.listMountableProjects(owner, {});
        expect(mountables.projects.map((p) => p.projectId)).toEqual([realRepoProjectId]);

        // Read-only governance auto-declines mutating file-change requests on the discussion thread.
        const now = yield* DateTime.now;
        const discussProj = projections.get(standaloneLaunch.threadId)!;
        const discussRun = discussProj.runs[0]!;
        const discussReqId = RuntimeRequestId.make("req-discuss-write");
        projections.set(standaloneLaunch.threadId, {
          ...discussProj,
          turnItems: [
            {
              type: "approval_request",
              requestId: discussReqId,
              requestKind: "file-change",
              prompt: "Write file outside discussion",
            } as never,
          ],
        });
        yield* Queue.offer(threadEventQueues.get(standaloneLaunch.threadId)!, {
          sequence: 2,
          commandId: null,
          event: {
            id: EventId.make("ev-discuss-req"),
            threadId: standaloneLaunch.threadId,
            runId: discussRun.id,
            occurredAt: now,
            type: "runtime-request.updated",
            payload: {
              id: discussReqId,
              nodeId: discussRun.rootNodeId!,
              providerTurnId: null,
              nativeRequestRef: null,
              kind: "file-change",
              status: "pending",
              createdAt: now,
              resolvedAt: null,
              responseCapability: { type: "approval" },
            } as never,
          },
        });
        const denyCmd = yield* Queue.take(dispatchedQueue);
        expect(denyCmd).toMatchObject({
          type: "runtime-request.respond",
          requestId: discussReqId,
          decision: "decline",
        });

        // 2. Pure research space group (spaceId set, 0 mounts) launches in its own group folder.
        const researchLaunch = yield* silan.launchBotThread(owner, {
          commandId: CommandId.make("cmd-discuss-launch-research"),
          botId: bot.id,
          spaceId: researchSpace.id,
          groupId: researchGroup.id,
          roleInTask: "helper",
          autoJoinRole: "member",
          initialMessage: "@讨论搭档 帮我看下",
        });
        expect(researchLaunch.assignment.spaceId).toBe(researchSpace.id);
        expect(researchLaunch.assignment.mountId).toBeNull();
        expect(researchLaunch.assignment.effectiveAccess).toBe("readOnly");
        const launch2 = launchedInputs[1];
        expect(launch2?.workspaceStrategy.type).toBe("existing_worktree");
        const dir2 =
          launch2?.workspaceStrategy.type === "existing_worktree"
            ? launch2.workspaceStrategy.worktreePath
            : "";
        expect(dir2).not.toBe(dir1);
        expect(yield* fs.exists(dir2)).toBe(true);

        // 3. Invariants: non-group launches still require mount/project; outsiders and cross-space still blocked.
        const noGroupSpaceErr = yield* silan
          .launchBotThread(owner, {
            commandId: CommandId.make("cmd-discuss-nogrp-space"),
            botId: bot.id,
            spaceId: researchSpace.id,
            initialMessage: "非群聊在0挂载空间直接拉起",
          })
          .pipe(Effect.flip);
        expect(noGroupSpaceErr).toMatchObject({ _tag: "SilanBotError", reason: "mountRequired" });

        const noGroupStandaloneErr = yield* silan
          .launchBotThread(owner, {
            commandId: CommandId.make("cmd-discuss-nogrp-none"),
            botId: bot.id,
            initialMessage: "非群聊无项目直接拉起",
          })
          .pipe(Effect.flip);
        expect(noGroupStandaloneErr).toMatchObject({
          _tag: "SilanBotError",
          reason: "projectNotFound",
        });

        const outsiderErr = yield* silan
          .launchBotThread(owner, {
            commandId: CommandId.make("cmd-discuss-outsider-err"),
            botId: outsiderBot.id,
            groupId: standaloneGroup.id,
            autoJoinRole: "member",
            initialMessage: "未入群尝试发消息",
          })
          .pipe(Effect.flip);
        expect(outsiderErr).toMatchObject({ _tag: "SilanBotError", reason: "notProjectMember" });

        const crossSpaceGroupErr = yield* silan
          .launchBotThread(owner, {
            commandId: CommandId.make("cmd-discuss-cross-space"),
            botId: bot.id,
            spaceId: otherSpace.id,
            groupId: researchGroup.id,
            autoJoinRole: "member",
            initialMessage: "跨空间伪造 groupId",
          })
          .pipe(Effect.flip);
        expect(crossSpaceGroupErr).toMatchObject({
          _tag: "SilanBotError",
          reason: "crossSpaceForbidden",
        });

        const tempLockedErr = yield* silan
          .launchBotThread(owner, {
            commandId: CommandId.make("cmd-discuss-temp-locked"),
            botId: tempBot.id,
            groupId: standaloneGroup.id,
            autoJoinRole: "member",
            initialMessage: "临时Bot越界到独立群",
          })
          .pipe(Effect.flip);
        expect(tempLockedErr).toMatchObject({
          _tag: "SilanBotError",
          reason: "crossSpaceForbidden",
        });
      }).pipe(Effect.provide(silanLayer));
    }),
);

it.effect(
  "validates Bot defaultRunner updates under W-21, supports per-conversation/group temporary runner overrides with reset, and switches idle threads without interrupting active runs",
  () =>
    Effect.gen(function* () {
      const codexId = ProviderInstanceId.make("codex");
      const claudeId = ProviderInstanceId.make("claude");
      const cursorId = ProviderInstanceId.make("cursor");
      const projectId = ProjectId.make("proj-switch");
      const nowIso = "2026-11-26T02:00:00.000Z";
      const mockProject: Project = {
        id: projectId,
        title: "Switch Test Repo",
        workspaceRoot: "/tmp/switch-test-repo",
        defaultModelSelection: null,
        scripts: [],
        archivedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        deletedAt: null,
      };
      const readyCodex: ServerProvider = {
        instanceId: codexId,
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: nowIso,
        models: [
          {
            slug: "gpt-5.4",
            name: "GPT-5.4",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
        slashCommands: [],
        skills: [],
      };
      const readyClaude: ServerProvider = {
        instanceId: claudeId,
        driver: ProviderDriverKind.make("claude"),
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: nowIso,
        models: [
          {
            slug: "claude-sonnet-4-6",
            name: "Claude Sonnet 4.6",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
        slashCommands: [],
        skills: [],
      };
      const unauthCursor: ServerProvider = {
        instanceId: cursorId,
        driver: ProviderDriverKind.make("cursor"),
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "warning",
        auth: { status: "unauthenticated" },
        checkedAt: nowIso,
        models: [
          {
            slug: "cursor-fast",
            name: "Cursor Fast",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
        slashCommands: [],
        skills: [],
      };

      let currentProviders: ReadonlyArray<ServerProvider> = [readyCodex, readyClaude, unauthCursor];
      const launchedInputs: ThreadLaunchInput[] = [];
      const dispatchedCommands: Array<Record<string, unknown>> = [];
      const projections = new Map<ThreadId, OrchestrationV2ThreadProjection>();
      const eventQueues = new Map<ThreadId, Queue.Queue<OrchestrationV2StoredEvent>>();

      const makeAdapter = (
        instanceId: ProviderInstanceId,
        driver: string,
      ): ProviderAdapterV2["Service"] => ({
        instanceId,
        driver: ProviderDriverKind.make(driver),
        getCapabilities: () => Effect.die("unused"),
        planSelectionTransition: () => Effect.die("unused"),
        openSession: () => Effect.die("unused"),
      });

      const deps = Layer.mergeAll(
        layerFromAdapters([
          makeAdapter(codexId, "codex"),
          makeAdapter(claudeId, "claude"),
          makeAdapter(cursorId, "cursor"),
        ]),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.sync(() => currentProviders),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            silanDelegation: {
              ...DEFAULT_SILAN_DELEGATION_SETTINGS,
              approval: "silan",
            },
          }),
        }),
        Layer.mock(ProjectService)({
          getById: (id) =>
            id === projectId ? Effect.succeedSome(mockProject) : Effect.succeedNone,
          snapshot: Effect.succeed({ updatedAt: nowIso, projects: [mockProject] }),
        }),
        Layer.mock(GitWorkflowService)({
          repositoryRoot: () => Effect.succeed("/tmp/switch-test-repo"),
          currentBranch: () => Effect.succeed("main"),
        }),
        Layer.mock(ThreadLaunchService)({
          launch: (input) =>
            Effect.gen(function* () {
              launchedInputs.push(input);
              const tid = input.threadId ?? ThreadId.make("fallback-switch-thread");
              const now = yield* DateTime.now;
              const built = buildThreadProjection(input, now);
              projections.set(tid, built.projection);
              if (!eventQueues.has(tid)) {
                eventQueues.set(tid, yield* Queue.unbounded<OrchestrationV2StoredEvent>());
              }
              return { threadId: tid, projection: built.projection, resumed: false };
            }),
        }),
        Layer.mock(OrchestratorV2)({
          streamStoredEventsFrom: (opts) =>
            Stream.unwrap(
              Effect.gen(function* () {
                const tid = opts?.threadId ?? ThreadId.make("fallback-switch-thread");
                let q = eventQueues.get(tid);
                if (!q) {
                  q = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
                  eventQueues.set(tid, q);
                }
                return Stream.fromQueue(q);
              }),
            ),
          getThreadRecords: (threadId) => {
            const found = projections.get(threadId);
            return found
              ? Effect.succeed(found)
              : Effect.fail(
                  new OrchestratorProjectionError({
                    threadId,
                    cause: new ProjectionStoreThreadNotFoundError({ threadId }),
                  }),
                );
          },
          dispatch: (command) =>
            Effect.sync(() => {
              dispatchedCommands.push(command as unknown as Record<string, unknown>);
              return { sequence: 1, storedEvents: [] };
            }),
        }),
      );

      const testLayer = Silan.layerServices.pipe(
        Layer.provide(deps),
        Layer.provide(unconfiguredModelLayer),
        Layer.provide(Layer.merge(identityLayer, NodeCrypto.layer)),
        Layer.provideMerge(SqlitePersistence.layerMemory),
      );

      return yield* Effect.gen(function* () {
        yield* registerOwner;
        const silan = yield* SilanService.SilanService;
        const streamReady = yield* Deferred.make<void>();
        const settledEvents = yield* Queue.unbounded<SilanStreamEvent>();
        yield* silan.subscribe(owner, { includeBots: true }).pipe(
          Stream.runForEach((ev) =>
            ev.type === "snapshot"
              ? Deferred.succeed(streamReady, undefined).pipe(Effect.asVoid)
              : ev.type === "botActivityChanged" && ev.activity.state === "idle"
                ? Queue.offer(settledEvents, ev).pipe(Effect.asVoid)
                : Effect.void,
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(streamReady);

        const space = (yield* silan.mutateSpace(owner, {
          commandId: CommandId.make("cmd-sw-space"),
          change: { action: "create", title: "换模型测试空间", goal: "验证换模型" },
        })).space;

        // 1. Create Bot on ready Codex with skill note & space membership.
        const created = yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-sw-create"),
          change: {
            action: "create",
            name: "全栈搭档",
            summary: "负责前后端排查",
            instructions: "优先写最小测试",
            tenancy: "permanent",
            defaultRunner: { kind: "codingCli", instanceId: codexId, model: "gpt-5.4" },
            createSkillNote: true,
            spaceMemberships: [{ spaceId: space.id, role: "member", access: "workspaceWrite" }],
            memberships: [{ projectId, role: "member", access: "workspaceWrite" }],
          },
        });
        const bot = created.bot;
        expect(bot.skillNoteId).not.toBeNull();

        // 2. Updating defaultRunner to an unauthenticated provider or unadvertised model is rejected (W-21).
        const unauthErr = yield* silan
          .mutateBot(owner, {
            commandId: CommandId.make("cmd-sw-unauth"),
            change: {
              action: "update",
              botId: bot.id,
              expectedRevision: bot.revision,
              defaultRunner: { kind: "codingCli", instanceId: cursorId, model: "cursor-fast" },
            },
          })
          .pipe(Effect.flip);
        expect(unauthErr).toMatchObject({ _tag: "SilanBotError", reason: "providerUnavailable" });

        const badModelErr = yield* silan
          .mutateBot(owner, {
            commandId: CommandId.make("cmd-sw-bad-model"),
            change: {
              action: "update",
              botId: bot.id,
              expectedRevision: bot.revision,
              defaultRunner: {
                kind: "codingCli",
                instanceId: claudeId,
                model: "nonexistent-model",
              },
            },
          })
          .pipe(Effect.flip);
        expect(badModelErr).toMatchObject({ _tag: "SilanBotError", reason: "providerUnavailable" });

        // 3. Switching defaultRunner to ready Claude succeeds and preserves identity, spaces, and skillNote.
        const switched = yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-sw-claude"),
          change: {
            action: "update",
            botId: bot.id,
            expectedRevision: bot.revision,
            defaultRunner: { kind: "codingCli", instanceId: claudeId, model: "claude-sonnet-4-6" },
          },
        });
        expect(switched.bot.id).toBe(bot.id);
        expect(switched.bot.defaultRunner).toEqual({
          kind: "codingCli",
          instanceId: claudeId,
          model: "claude-sonnet-4-6",
        });
        expect(switched.bot.skillNoteId).toBe(bot.skillNoteId);
        expect(switched.bot.instructions).toBe("优先写最小测试");
        expect(switched.spaceMemberships?.map((m) => m.spaceId)).toEqual([space.id]);

        // Non-runner profile update still succeeds even if current defaultRunner later signs out.
        currentProviders = [
          readyCodex,
          { ...readyClaude, auth: { status: "unauthenticated" } },
          unauthCursor,
        ];
        const renamed = yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-sw-rename"),
          change: {
            action: "update",
            botId: bot.id,
            expectedRevision: switched.bot.revision,
            name: "全栈搭档 v2",
          },
        });
        expect(renamed.bot.name).toBe("全栈搭档 v2");
        currentProviders = [readyCodex, readyClaude, unauthCursor];

        // 4. Session-level temporary override (group + conversation) without altering defaultRunner.
        const conv1 = (yield* silan.createConversation(owner, {
          commandId: CommandId.make("cmd-sw-conv1"),
          title: "群讨论",
        })).conversation;
        const conv2 = (yield* silan.createConversation(owner, {
          commandId: CommandId.make("cmd-sw-conv2"),
          title: "独立话题",
        })).conversation;
        const grp = (yield* silan.mutateBotGroup(owner, {
          commandId: CommandId.make("cmd-sw-grp"),
          change: {
            action: "create",
            title: "换模型群",
            projectId,
            conversationId: conv1.id,
            members: [{ botId: bot.id, role: "helper" }],
          },
        })).group;

        // Unauthenticated override rejected under W-21.
        const unauthOverrideErr = yield* silan
          .setBotRunnerOverride(owner, {
            commandId: CommandId.make("cmd-sw-ovr-unauth"),
            scope: { kind: "group", groupId: grp.id },
            botId: bot.id,
            runner: { kind: "codingCli", instanceId: cursorId, model: "cursor-fast" },
          })
          .pipe(Effect.flip);
        expect(unauthOverrideErr).toMatchObject({
          _tag: "SilanBotError",
          reason: "providerUnavailable",
        });

        // Set temporary group override to Codex -> defaultRunner stays Claude.
        const setGroupOvr = yield* silan.setBotRunnerOverride(owner, {
          commandId: CommandId.make("cmd-sw-ovr-grp"),
          scope: { kind: "group", groupId: grp.id },
          botId: bot.id,
          runner: { kind: "codingCli", instanceId: codexId, model: "gpt-5.4" },
        });
        expect(setGroupOvr.override?.runner).toEqual({
          kind: "codingCli",
          instanceId: codexId,
          model: "gpt-5.4",
        });
        expect(setGroupOvr.effectiveRunner).toEqual({
          kind: "codingCli",
          instanceId: codexId,
          model: "gpt-5.4",
        });

        const rosterAfterOvr = yield* silan.getBotRoster(owner);
        expect(rosterAfterOvr.bots.find((b) => b.id === bot.id)?.defaultRunner).toEqual({
          kind: "codingCli",
          instanceId: claudeId,
          model: "claude-sonnet-4-6",
        });
        expect(rosterAfterOvr.runnerOverrides).toEqual([
          expect.objectContaining({
            scope: { kind: "group", groupId: grp.id },
            botId: bot.id,
            runner: { kind: "codingCli", instanceId: codexId, model: "gpt-5.4" },
          }),
        ]);

        // launchBotThread in this group picks up the temporary Codex override automatically.
        const groupLaunch = yield* silan.launchBotThread(owner, {
          commandId: CommandId.make("cmd-sw-launch-grp"),
          botId: bot.id,
          projectId,
          groupId: grp.id,
          conversationId: conv1.id,
          initialMessage: "@全栈搭档 v2 用临时 Codex 帮我看下",
        });
        expect(launchedInputs.at(-1)?.modelSelection).toEqual({
          instanceId: codexId,
          model: "gpt-5.4",
        });
        expect(groupLaunch.assignment.runner).toEqual({
          kind: "codingCli",
          instanceId: codexId,
          model: "gpt-5.4",
        });

        // 5. While that thread is active (starting/running), resetting override to default does NOT interrupt or mutate the running thread.
        dispatchedCommands.length = 0;
        const resetWhileRunning = yield* silan.setBotRunnerOverride(owner, {
          commandId: CommandId.make("cmd-sw-reset-busy"),
          scope: { kind: "group", groupId: grp.id },
          botId: bot.id,
          runner: null,
        });
        expect(resetWhileRunning.override).toBeNull();
        expect(resetWhileRunning.effectiveRunner).toEqual({
          kind: "codingCli",
          instanceId: claudeId,
          model: "claude-sonnet-4-6",
        });
        expect(resetWhileRunning.affectedThreadIds).toEqual([]);
        expect(dispatchedCommands).toEqual([]);

        // 6. Once the thread settles (completed), switching override dispatches thread.model-selection.set on the same thread/worktree.
        const grpProj = projections.get(groupLaunch.threadId)!;
        const grpRun = grpProj.runs[0]!;
        const completedAt = yield* DateTime.now;
        yield* Queue.offer(eventQueues.get(groupLaunch.threadId)!, {
          sequence: 2,
          commandId: null,
          event: {
            id: EventId.make("ev-sw-done"),
            threadId: groupLaunch.threadId,
            runId: grpRun.id,
            occurredAt: completedAt,
            type: "run.updated",
            payload: { ...grpRun, status: "completed", completedAt } as never,
          },
        });
        yield* Queue.take(settledEvents);

        const switchIdle = yield* silan.setBotRunnerOverride(owner, {
          commandId: CommandId.make("cmd-sw-idle-codex"),
          scope: { kind: "group", groupId: grp.id },
          botId: bot.id,
          runner: { kind: "codingCli", instanceId: codexId, model: "gpt-5.4" },
        });
        expect(switchIdle.affectedThreadIds).toEqual([groupLaunch.threadId]);
        expect(dispatchedCommands).toContainEqual(
          expect.objectContaining({
            type: "thread.model-selection.set",
            threadId: groupLaunch.threadId,
            modelSelection: { instanceId: codexId, model: "gpt-5.4" },
          }),
        );

        // 7. Conversation-level override is isolated to conv2 and does not affect defaultRunner or grp.
        const setConv2Ovr = yield* silan.setBotRunnerOverride(owner, {
          commandId: CommandId.make("cmd-sw-conv2-ovr"),
          scope: { kind: "conversation", conversationId: conv2.id },
          botId: bot.id,
          runner: { kind: "codingCli", instanceId: codexId, model: "gpt-5.4" },
        });
        expect(setConv2Ovr.override?.scope).toEqual({
          kind: "conversation",
          conversationId: conv2.id,
        });
        const conv2Launch = yield* silan.launchBotThread(owner, {
          commandId: CommandId.make("cmd-sw-launch-conv2"),
          botId: bot.id,
          projectId,
          conversationId: conv2.id,
          initialMessage: "独立会话临时用 Codex",
        });
        expect(launchedInputs.at(-1)?.modelSelection).toEqual({
          instanceId: codexId,
          model: "gpt-5.4",
        });
        expect(conv2Launch.assignment.runner).toEqual({
          kind: "codingCli",
          instanceId: codexId,
          model: "gpt-5.4",
        });

        // 8. Updating bot.defaultRunner switches idle non-overridden threads without clobbering overridden scopes.
        dispatchedCommands.length = 0;
        // grp still has a Codex override (from step 6), so changing defaultRunner from Claude -> Codex -> Claude
        // must NOT clobber grp while grp has an explicit override, and once grp override is cleared, updating
        // defaultRunner switches the idle grp thread via thread.model-selection.set.
        yield* silan.setBotRunnerOverride(owner, {
          commandId: CommandId.make("cmd-sw-grp-clear-2"),
          scope: { kind: "group", groupId: grp.id },
          botId: bot.id,
          runner: null,
        });
        dispatchedCommands.length = 0;
        const switchDefaultBackToCodex = yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-sw-default-codex"),
          change: {
            action: "update",
            botId: bot.id,
            expectedRevision: renamed.bot.revision,
            defaultRunner: { kind: "codingCli", instanceId: codexId, model: "gpt-5.4" },
          },
        });
        expect(switchDefaultBackToCodex.bot.defaultRunner).toEqual({
          kind: "codingCli",
          instanceId: codexId,
          model: "gpt-5.4",
        });
        expect(dispatchedCommands).toContainEqual(
          expect.objectContaining({
            type: "thread.model-selection.set",
            threadId: groupLaunch.threadId,
            modelSelection: { instanceId: codexId, model: "gpt-5.4" },
          }),
        );
      }).pipe(Effect.provide(testLayer));
    }),
);

it.effect(
  "lists built-in Bot templates, creates Bots from templates via RPC and Silan tools, rejects duplicate space memberships, and ignores categoryId for temporary Bots",
  () =>
    Effect.gen(function* () {
      const codexInstance = ProviderInstanceId.make("codex");
      const claudeInstance = ProviderInstanceId.make("claudeAgent");
      const codexAdapter: ProviderAdapterV2["Service"] = {
        instanceId: codexInstance,
        driver: ProviderDriverKind.make("codex"),
        getCapabilities: () => Effect.die("unused in test"),
        planSelectionTransition: () => Effect.die("unused in test"),
        openSession: () => Effect.die("unused in test"),
      };
      const claudeAdapter: ProviderAdapterV2["Service"] = {
        instanceId: claudeInstance,
        driver: ProviderDriverKind.make("claudeAgent"),
        getCapabilities: () => Effect.die("unused in test"),
        planSelectionTransition: () => Effect.die("unused in test"),
        openSession: () => Effect.die("unused in test"),
      };

      const readyCodex: ServerProvider = {
        instanceId: codexInstance,
        driver: ProviderDriverKind.make("codex"),
        availability: "available",
        enabled: true,
        installed: true,
        version: "0.2.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-11-26T00:00:00.000Z",
        slashCommands: [],
        skills: [],
        models: [
          {
            slug: "gpt-5.4",
            name: "GPT-5.4",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
      };
      const readyClaude: ServerProvider = {
        instanceId: claudeInstance,
        driver: ProviderDriverKind.make("claudeAgent"),
        availability: "available",
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-11-26T00:00:00.000Z",
        slashCommands: [],
        skills: [],
        models: [
          {
            slug: "claude-opus-4-6",
            name: "Claude Opus 4.6",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
      };

      let currentProviders: ReadonlyArray<ServerProvider> = [readyCodex, readyClaude];
      const seenToolResults: string[] = [];
      let round = 0;

      const modelLayer = Layer.succeed(SilanModelDriver, {
        binding: Effect.succeed({
          selection: {
            instanceId: ProviderInstanceId.make("silan-model"),
            model: "gemini-4-pro",
          },
          stream: (request: SilanModelRequest) => {
            const toolMsg = [...request.messages].toReversed().find((m) => m.role === "tool");
            if (toolMsg && typeof toolMsg.content === "string") {
              seenToolResults.push(toolMsg.content);
            }
            round += 1;
            if (round === 1) {
              return Stream.fromIterable<SilanModelStreamEvent>([
                { type: "responseStarted", model: "gemini-4-pro" },
                {
                  type: "toolCallCompleted",
                  index: 0,
                  toolCallId: "tc-tpl-list",
                  toolName: "listBotTemplates",
                  arguments: {},
                },
                { type: "completed", finishReason: "tool_calls" },
              ]);
            }
            if (round === 2) {
              return Stream.fromIterable<SilanModelStreamEvent>([
                { type: "responseStarted", model: "gemini-4-pro" },
                {
                  type: "toolCallCompleted",
                  index: 0,
                  toolCallId: "tc-tpl-create",
                  toolName: "createBotFromTemplate",
                  arguments: {
                    templateId: "aesthetic-designer",
                    locale: "zh",
                    name: "页面审美把关",
                  },
                },
                { type: "completed", finishReason: "tool_calls" },
              ]);
            }
            if (round === 4) {
              return Stream.fromIterable<SilanModelStreamEvent>([
                { type: "responseStarted", model: "gemini-4-pro" },
                {
                  type: "toolCallCompleted",
                  index: 0,
                  toolCallId: "tc-tpl-setup",
                  toolName: "createBotFromTemplate",
                  arguments: {
                    templateId: "code-reviewer",
                  },
                },
                { type: "completed", finishReason: "tool_calls" },
              ]);
            }
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "gemini-4-pro" },
              { type: "textDelta", text: "完成。" },
              { type: "completed", finishReason: "stop" },
            ]);
          },
        }),
      });

      const deps = Layer.mergeAll(
        layerFromAdapters([codexAdapter, claudeAdapter]),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.sync(() => currentProviders),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        }),
      );
      const testLayer = Silan.layerServices.pipe(
        Layer.provide(deps),
        Layer.provide(modelLayer),
        Layer.provide(Layer.merge(identityLayer, NodeCrypto.layer)),
        Layer.provideMerge(SqlitePersistence.layerMemory),
      );

      yield* Effect.gen(function* () {
        const silan = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner;

        // 1. listBotTemplates returns 10 built-in templates mapped to valid avatar presets.
        const { templates } = yield* silan.listBotTemplates(owner);
        expect(templates).toHaveLength(10);
        const avatarSet = new Set<string>(SILAN_BOT_AVATAR_IDS);
        const usedPresets = new Set<string>();
        for (const template of templates) {
          expect(avatarSet.has(template.avatarPresetId)).toBe(true);
          usedPresets.add(template.avatarPresetId);
        }
        expect(usedPresets.size).toBe(10);

        // Create a space to test spaceMemberships & temporary tenancy.
        const { space } = yield* silan.mutateSpace(owner, {
          commandId: CommandId.make("cmd-tpl-space"),
          change: { action: "create", title: "测试空间", goal: "验证模板与空间归属" },
        });

        // 2. createBotFromTemplate honors runnerPreference (aesthetic-designer prefers claudeAgent; code-reviewer prefers codex).
        const reviewer = yield* silan.createBotFromTemplate(owner, {
          commandId: CommandId.make("cmd-tpl-reviewer"),
          templateId: SilanBotTemplateId.make("code-reviewer"),
          locale: "en",
          spaceMemberships: [{ spaceId: space.id, role: "reviewer" }],
        });
        expect(reviewer.bot.name).toBe("Code Reviewer");
        expect(reviewer.bot.templateId).toBe("code-reviewer");
        expect(reviewer.bot.avatar).toEqual({ seed: "qa" });
        expect(reviewer.bot.defaultRunner).toEqual({
          kind: "codingCli",
          instanceId: codexInstance,
          model: "gpt-5.4",
        });
        expect(reviewer.bot.skillNoteId).not.toBeNull();

        // 3. Unknown templateId fails with templateNotFound.
        const missingTemplate = yield* silan
          .createBotFromTemplate(owner, {
            commandId: CommandId.make("cmd-tpl-missing"),
            templateId: SilanBotTemplateId.make("nonexistent-template"),
          })
          .pipe(Effect.flip);
        expect(missingTemplate).toMatchObject({
          _tag: "SilanBotError",
          reason: "templateNotFound",
        });

        // 4. Duplicate spaceMemberships fail with duplicateSpaceMembership (both createBotFromTemplate and mutateBot).
        const dupTemplate = yield* silan
          .createBotFromTemplate(owner, {
            commandId: CommandId.make("cmd-tpl-dup-space"),
            templateId: SilanBotTemplateId.make("researcher"),
            spaceMemberships: [
              { spaceId: space.id, role: "reviewer" },
              { spaceId: space.id, role: "member" },
            ],
          })
          .pipe(Effect.flip);
        expect(dupTemplate).toMatchObject({
          _tag: "SilanBotError",
          reason: "duplicateSpaceMembership",
        });

        const dupManual = yield* silan
          .mutateBot(owner, {
            commandId: CommandId.make("cmd-manual-dup-space"),
            change: {
              action: "create",
              name: "重复空间测试",
              summary: "测试重复空间校验",
              spaceMemberships: [
                { spaceId: space.id, role: "member" },
                { spaceId: space.id, role: "reviewer" },
              ],
            },
          })
          .pipe(Effect.flip);
        expect(dupManual).toMatchObject({
          _tag: "SilanBotError",
          reason: "duplicateSpaceMembership",
        });

        // 5. mutateBot("create") with omitted defaultRunner auto-picks ready runner,
        // and temporary Bot ignores a nonexistent categoryId (forcing categoryId: null).
        const tempBot = yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-temp-ignore-cat"),
          change: {
            action: "create",
            name: "临时帮手",
            summary: "只帮这一次",
            tenancy: "temporary",
            spaceId: space.id,
            categoryId: SilanBotCategoryId.make("nonexistent-category"),
          },
        });
        expect(tempBot.bot.tenancy).toBe("temporary");
        expect(tempBot.bot.categoryId).toBeNull();
        expect(tempBot.bot.defaultRunner).toEqual({
          kind: "codingCli",
          instanceId: codexInstance,
          model: "gpt-5.4",
        });

        // 6. Silan tools listBotTemplates + createBotFromTemplate work end-to-end.
        const convId = SilanConversationId.make("conv-tpl-tools");
        const createdConv = yield* silan.createConversation(owner, {
          commandId: CommandId.make("cmd-tpl-conv"),
          conversationId: convId,
          initialMessage: {
            content: "帮我从模板创建一个审美设计师 Bot",
            runRequest: { materials: [] },
          },
        });
        yield* runtime.drain("foreground");

        const listedFromTool = JSON.parse(seenToolResults[0]!) as {
          readonly templates: ReadonlyArray<{ readonly id: string }>;
        };
        expect(listedFromTool.templates).toHaveLength(10);

        const createdFromTool = JSON.parse(seenToolResults[1]!) as {
          readonly name: string;
          readonly templateId: string;
          readonly status: string;
        };
        expect(createdFromTool).toMatchObject({
          name: "页面审美把关",
          templateId: "aesthetic-designer",
          status: "active",
        });
        const rosterAfterTool = yield* silan.getBotRoster(owner);
        const designer = rosterAfterTool.bots.find((b) => b.name === "页面审美把关");
        expect(designer?.defaultRunner).toEqual({
          kind: "codingCli",
          instanceId: claudeInstance,
          model: "claude-opus-4-6",
        });

        // 7. When 0 coding providers are ready, createBotFromTemplate tool returns needsCodingProvider setup card.
        currentProviders = [
          {
            ...readyCodex,
            installed: false,
            status: "error",
            auth: { status: "unauthenticated" },
            setup: { canAuthenticate: true, canInstall: true },
          },
          {
            ...readyClaude,
            installed: false,
            status: "error",
            auth: { status: "unauthenticated" },
            setup: { canAuthenticate: true, canInstall: false },
          },
        ];
        yield* silan.appendUserMessage(owner, {
          commandId: CommandId.make("cmd-tpl-conv-2"),
          conversationId: convId,
          expectedRevision: createdConv.conversation.revision,
          content: "再从模板建一个代码审查 Bot",
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");

        const setupResult = JSON.parse(seenToolResults.at(-1)!) as {
          readonly status?: string;
          readonly card?: {
            readonly requestedTemplateId?: string;
            readonly options: ReadonlyArray<{
              readonly instanceId: string;
              readonly installMethod: string;
              readonly terminalCommand?: string;
            }>;
          };
        };
        expect(setupResult.status).toBe("needsCodingProvider");
        expect(setupResult.card?.requestedTemplateId).toBe("code-reviewer");
        expect(
          setupResult.card?.options.find((opt) => opt.instanceId === codexInstance)?.installMethod,
        ).toBe("managed");
        expect(
          setupResult.card?.options.find((opt) => opt.instanceId === claudeInstance)?.installMethod,
        ).toBe("terminal");
        expect(
          setupResult.card?.options.find((opt) => opt.instanceId === claudeInstance)
            ?.terminalCommand,
        ).toContain("claude.ai/install");
      }).pipe(Effect.provide(testLayer));
    }),
);

it.effect(
  "enforces Silan->Bot memory grants across space membership, work end, sensitive hard-block, user revocation, and non-MCP fallback",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "silan-bot-grants-" });

      const testLayer = Silan.layerServices.pipe(
        Layer.provide(unconfiguredModelLayer),
        Layer.provide(
          Layer.mergeAll(
            layerFromAdapters([mockAdapter]),
            Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed({
                ...DEFAULT_SERVER_SETTINGS,
                silanDelegation: {
                  ...DEFAULT_SILAN_DELEGATION_SETTINGS,
                  approval: "user",
                },
              }),
            }),
          ),
        ),
        Layer.provide(Layer.merge(identityLayer, NodeCrypto.layer)),
        Layer.provideMerge(SqlitePersistence.layerFromPath(path.join(homeDir, "silan.sqlite"))),
        Layer.provide(ServerConfig.layerTest(homeDir, homeDir)),
      );

      yield* Effect.gen(function* () {
        const silan = yield* SilanService.SilanService;
        const memoryStore = yield* SilanMemoryStore;
        const botService = yield* SilanBotService;
        const workPolicy = yield* SilanWorkPolicy;
        yield* registerOwner;

        const spaceRes = yield* silan.mutateSpace(owner, {
          commandId: CommandId.make("cmd-grant-space"),
          change: {
            action: "create",
            title: "支付重构空间",
            goal: "升级支付核心链路",
          },
        });
        const spaceId = spaceRes.space.id;

        const conv = yield* silan.createConversation(owner, {
          commandId: CommandId.make("cmd-grant-conv"),
          conversationId: SilanConversationId.make("conv-grant-lifecycle"),
          spaceId,
          initialMessage: { content: "启动支付重构授权测试", runRequest: { materials: [] } },
        });
        const ownerScope = conv.conversation.ownerScope;
        const memOwner = { environmentId, ownerScope };
        const silanOwner = {
          environmentId,
          ownerScope,
          principalId: SilanPrincipalId.make("local-owner"),
        };

        const { bot } = yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-grant-bot"),
          change: {
            action: "create",
            name: "后端专家",
            summary: "负责支付与分布式事务",
            defaultRunner: {
              kind: "codingCli" as const,
              instanceId: runnerInstance,
              model: "gpt-5",
            },
          },
        });

        // 1. Seed memories: Space pinned rule, Space normal, Bot-in-Space, Global normal, Sensitive, Witness.
        const userAuthor = { kind: "user", principalId: silanOwner.principalId } as const;
        const spacePinned = yield* memoryStore.record(memOwner, {
          scope: { kind: "space", spaceId },
          kind: "fact",
          origin: "userStated",
          author: userAuthor,
          pinned: true,
          summary: "支付接口必须幂等",
          body: "所有支付写接口必须携带 idempotency_key 并做事务去重。",
        });
        const spaceFact = yield* memoryStore.record(memOwner, {
          scope: { kind: "space", spaceId },
          kind: "fact",
          origin: "userStated",
          author: userAuthor,
          summary: "账本分库键采用 merchant_id",
          body: "账本分库键统一使用 merchant_id，避免跨商户分布式锁。",
        });
        const botInSpaceFact = yield* memoryStore.record(memOwner, {
          scope: { kind: "botInSpace", botId: bot.id, spaceId },
          kind: "skill",
          origin: "userStated",
          author: userAuthor,
          summary: "本地压测脚本路径",
          body: "运行 pnpm bench:ledger 可以复现分库压测。",
        });
        const spaceSensitive = yield* memoryStore.record(memOwner, {
          scope: { kind: "space", spaceId },
          kind: "fact",
          origin: "userStated",
          author: userAuthor,
          sensitivity: "sensitive",
          summary: "个人健康敏感备忘",
          body: "这条个人健康信息绝不允许向任何 Bot 披露。",
        });
        const globalNormal = yield* memoryStore.record(memOwner, {
          scope: { kind: "global" },
          kind: "preference",
          origin: "userStated",
          author: userAuthor,
          summary: "代码审查偏好先给结论再给细节",
          body: "全局偏好：交付报告先给风险结论，再列代码细节。",
        });
        const globalSecond = yield* memoryStore.record(memOwner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "userStated",
          author: userAuthor,
          summary: "发布窗口在周二和周四上午",
          body: "生产发布窗口固定在周二和周四上午 10 点。",
        });
        const globalWitness = yield* memoryStore.record(memOwner, {
          scope: { kind: "global" },
          kind: "witness",
          origin: "userStated",
          author: userAuthor,
          summary: "重要纪念时刻",
          body: "这是仅限主人和思兰保留的纪念记录。",
        });

        // Create space rules note via setSpaceGovernance (without adding bot yet).
        const govBefore = yield* silan.setSpaceGovernance(owner, {
          commandId: CommandId.make("cmd-grant-gov-1"),
          spaceId,
          ensureRulesNote: true,
        });
        const rulesNoteId = govBefore.governance.rulesNoteId!;

        // Populate large (>4 KiB) multi-section skill note and space rules note to verify 3 KiB truncation is gone.
        const largeParagraph =
          "这是一段用于验证超过 3 KiB 笔记不会被截断的详细架构约束说明。".repeat(35);
        yield* silan.importNoteMarkdown(owner, {
          commandId: CommandId.make("cmd-grant-skill-md"),
          objectId: bot.skillNoteId!,
          expectedRevision: SilanRevision.make(2),
          markdown: [
            "# 事务模式",
            largeParagraph,
            "# 故障排查清单",
            "遇到死锁先查 innodb status，再核对 merchant_id 分片顺序。".repeat(25),
            "# 尾章校验标记",
            "SKILL_NOTE_TAIL_MARKER_BEYOND_3KB",
          ].join("\n\n"),
        });
        yield* silan.importNoteMarkdown(owner, {
          commandId: CommandId.make("cmd-grant-rules-md"),
          objectId: rulesNoteId,
          expectedRevision: SilanRevision.make(1),
          markdown: [
            "# 发布规范",
            largeParagraph,
            "# 灰度回滚",
            "RULES_NOTE_TAIL_MARKER_BEYOND_3KB",
          ].join("\n\n"),
        });

        // 2. Before joining space: bot cannot read space memories, botInSpace memories, or rulesNoteId.
        const accessBeforeJoin = yield* memoryStore.resolveBotMemoryAccess(memOwner, {
          botId: bot.id,
          spaceId,
        });
        expect(accessBeforeJoin.isCurrentSpaceMember).toBe(false);
        expect(accessBeforeJoin.canReadEntry(spacePinned)).toEqual({
          allowed: false,
          reason: "notSpaceMember",
        });
        expect(accessBeforeJoin.canReadEntry(spaceFact)).toEqual({
          allowed: false,
          reason: "notSpaceMember",
        });
        expect(accessBeforeJoin.canReadEntry(botInSpaceFact)).toEqual({
          allowed: false,
          reason: "notSpaceMember",
        });
        expect(accessBeforeJoin.readableNoteIds.spaceRulesNoteId).toBeNull();

        // 3. Add bot to space -> immediately gains space(S), botInSpace, and rulesNoteId access,
        //    while sensitive memory inside the SAME space remains hard-blocked!
        const govJoin = yield* silan.setSpaceGovernance(owner, {
          commandId: CommandId.make("cmd-grant-gov-join"),
          spaceId,
          expectedRevision: govBefore.governance.revision,
          memberships: [{ operation: "upsert", botId: bot.id, role: "member" }],
        });
        const accessAfterJoin = yield* memoryStore.resolveBotMemoryAccess(memOwner, {
          botId: bot.id,
          spaceId,
        });
        expect(accessAfterJoin.isCurrentSpaceMember).toBe(true);
        expect(accessAfterJoin.canReadEntry(spacePinned)).toMatchObject({
          allowed: true,
          via: "spaceMembership",
        });
        expect(accessAfterJoin.canReadEntry(spaceFact)).toMatchObject({
          allowed: true,
          via: "spaceMembership",
        });
        expect(accessAfterJoin.canReadEntry(botInSpaceFact)).toMatchObject({
          allowed: true,
          via: "botOwn",
        });
        expect(accessAfterJoin.readableNoteIds.spaceRulesNoteId).toBe(rulesNoteId);
        expect(accessAfterJoin.canReadEntry(spaceSensitive)).toEqual({
          allowed: false,
          reason: "sensitiveCategoryRestricted",
        });
        expect(accessAfterJoin.canReadEntry(globalNormal)).toEqual({
          allowed: false,
          reason: "grantRequired",
        });

        // 4. Propose work with grantedMemoryIds (1 valid global + 1 sensitive + 1 witness):
        //    valid global is granted; sensitive & witness are hard-blocked.
        const runRef = {
          id: conv.runId!,
          conversationId: conv.conversation.id,
        };
        const proposed1 = yield* workPolicy.propose(
          Effect.succeed(silanOwner),
          runRef,
          CommandId.make("cmd-grant-work-1"),
          {
            title: "梳理支付分库方案",
            goal: "按发布规范和偏好整理支付分库改造方案",
            askUser: true,
            categories: ["read"],
            budget: 1,
            expiresInMinutes: 60,
            botId: bot.id,
            spaceId,
            target: "sandbox",
            grantedMemoryIds: [globalNormal.id, spaceSensitive.id, globalWitness.id],
            memoryGrantReason: "交付报告格式需符合全局偏好",
          },
        );
        expect(proposed1.result.work.grantedMemoryIds).toEqual([globalNormal.id]);
        expect(proposed1.memoryGrants?.granted).toHaveLength(1);
        expect(proposed1.memoryGrants?.denied).toEqual(
          expect.arrayContaining([
            { memoryId: spaceSensitive.id, reason: "sensitiveCategoryRestricted" },
            { memoryId: globalWitness.id, reason: "commemorativeRestricted" },
          ]),
        );

        const accessWithWorkGrant = yield* memoryStore.resolveBotMemoryAccess(memOwner, {
          botId: bot.id,
          spaceId,
          workId: proposed1.result.work.id,
        });
        expect(accessWithWorkGrant.canReadEntry(globalNormal)).toMatchObject({
          allowed: true,
          via: "explicitGrant",
          grantId: proposed1.memoryGrants!.granted[0]!.grantId,
        });
        expect(accessWithWorkGrant.canReadEntry(spaceSensitive)).toEqual({
          allowed: false,
          reason: "sensitiveCategoryRestricted",
        });

        // 5. Disclosure prompt (MCP mode) replaces 3 KiB truncation with full section catalog + granted context,
        //    and Non-MCP fallback produces <= 6 KiB prioritized snapshot with explicit omission marker.
        const preparedMcp = yield* botService.prepareDelegatedWorkBot(silanOwner, {
          botId: bot.id,
          spaceId,
          workId: proposed1.result.work.id,
          workGoal: "发布规范与支付分库改造",
          supportsMcpTools: true,
          driver: "codex",
          isGitRepository: false,
          delegationSettings: DEFAULT_SILAN_DELEGATION_SETTINGS,
        });
        expect(preparedMcp.guidanceHeader).toContain("silan_memory_open");
        expect(preparedMcp.guidanceHeader).toContain("silan_memory_search");
        expect(preparedMcp.guidanceHeader).toContain("尾章校验标记");
        expect(preparedMcp.guidanceHeader).toContain("灰度回滚");
        expect(preparedMcp.guidanceHeader).toContain(globalNormal.id);
        expect(preparedMcp.guidanceHeader).not.toContain(spaceSensitive.body);

        const fallbackPrompt = formatBotGuidancePrompt({
          bot,
          roleInTask: "lead",
          disclosure: preparedMcp.disclosure,
          supportsMcpTools: false,
          taskQuery: "灰度回滚",
        });
        const snapshotStart = fallbackPrompt.indexOf(
          "Accessible memory & note snapshot (Non-MCP fallback, 6 KiB budget):",
        );
        expect(snapshotStart).toBeGreaterThan(-1);
        const snapshotSlice = fallbackPrompt.slice(snapshotStart);
        // Priority 1 (granted) and Priority 2 (pinned space rule) appear before lower-priority items.
        expect(snapshotSlice.indexOf(globalNormal.id)).toBeGreaterThan(-1);
        expect(snapshotSlice.indexOf(spacePinned.id)).toBeGreaterThan(
          snapshotSlice.indexOf(globalNormal.id),
        );
        expect(snapshotSlice).toContain("Non-MCP fallback:");
        expect(snapshotSlice).toContain("omitted due to 6 KiB budget");
        // Content blocks stay within the 6 KiB budget (allowing fixed header/footer framing).
        expect(new TextEncoder().encode(snapshotSlice).byteLength).toBeLessThanOrEqual(
          BOT_NON_MCP_FALLBACK_BUDGET_BYTES + 320,
        );

        // 6. User revokes a grant -> takes effect immediately.
        const grantId1 = proposed1.memoryGrants!.granted[0]!.grantId;
        const revokedGrant = yield* memoryStore.revokeMemoryGrant(memOwner, {
          grantId: grantId1,
          revokedBy: "user",
        });
        expect(revokedGrant).toBe(true);
        const accessAfterUserRevoke = yield* memoryStore.resolveBotMemoryAccess(memOwner, {
          botId: bot.id,
          spaceId,
          workId: proposed1.result.work.id,
        });
        expect(accessAfterUserRevoke.canReadEntry(globalNormal)).toEqual({
          allowed: false,
          reason: "grantRequired",
        });

        // 7. Work end (revokeWork) immediately expires work-scoped grants.
        const proposed2 = yield* workPolicy.propose(
          Effect.succeed(silanOwner),
          runRef,
          CommandId.make("cmd-grant-work-2"),
          {
            title: "确认发布窗口",
            goal: "核对周二发布窗口",
            askUser: true,
            categories: ["read"],
            budget: 1,
            expiresInMinutes: 60,
            botId: bot.id,
            spaceId,
            target: "sandbox",
            grantedMemoryIds: [globalSecond.id],
            memoryGrantReason: "核对发布时间",
          },
        );
        const work2Id = proposed2.result.work.id;
        expect(
          (yield* memoryStore.resolveBotMemoryAccess(memOwner, {
            botId: bot.id,
            spaceId,
            workId: work2Id,
          })).canReadEntry(globalSecond).allowed,
        ).toBe(true);
        yield* silan.revokeWork(owner, {
          commandId: CommandId.make("cmd-revoke-work-2"),
          conversationId: conv.conversation.id,
          workId: work2Id,
          expectedRevision: proposed2.result.work.revision,
        });
        expect(
          (yield* memoryStore.resolveBotMemoryAccess(memOwner, {
            botId: bot.id,
            spaceId,
            workId: work2Id,
          })).canReadEntry(globalSecond),
        ).toEqual({ allowed: false, reason: "grantRequired" });

        // 8. Work end (completed via advanceResult) also immediately expires work-scoped grants.
        const proposed3 = yield* workPolicy.propose(
          Effect.succeed(silanOwner),
          runRef,
          CommandId.make("cmd-grant-work-3"),
          {
            title: "完成态过期校验",
            goal: "验证完成态自动回收授权",
            askUser: true,
            categories: ["read"],
            budget: 1,
            expiresInMinutes: 60,
            botId: bot.id,
            spaceId,
            target: "sandbox",
            grantedMemoryIds: [globalSecond.id],
          },
        );
        const work3 = proposed3.result.work;
        expect(
          (yield* memoryStore.resolveBotMemoryAccess(memOwner, {
            botId: bot.id,
            spaceId,
            workId: work3.id,
          })).canReadEntry(globalSecond).allowed,
        ).toBe(true);
        yield* workPolicy.advanceResult(work3, "completed");
        expect(
          (yield* memoryStore.resolveBotMemoryAccess(memOwner, {
            botId: bot.id,
            spaceId,
            workId: work3.id,
          })).canReadEntry(globalSecond),
        ).toEqual({ allowed: false, reason: "grantRequired" });

        // 9. Remove bot from space -> immediately loses space(S), botInSpace, and rulesNoteId access.
        yield* silan.setSpaceGovernance(owner, {
          commandId: CommandId.make("cmd-grant-gov-remove"),
          spaceId,
          expectedRevision: govJoin.governance.revision,
          memberships: [{ operation: "remove", botId: bot.id }],
        });
        const accessAfterRemove = yield* memoryStore.resolveBotMemoryAccess(memOwner, {
          botId: bot.id,
          spaceId,
        });
        expect(accessAfterRemove.isCurrentSpaceMember).toBe(false);
        expect(accessAfterRemove.canReadEntry(spacePinned)).toEqual({
          allowed: false,
          reason: "notSpaceMember",
        });
        expect(accessAfterRemove.canReadEntry(spaceFact)).toEqual({
          allowed: false,
          reason: "notSpaceMember",
        });
        expect(accessAfterRemove.canReadEntry(botInSpaceFact)).toEqual({
          allowed: false,
          reason: "notSpaceMember",
        });
        expect(accessAfterRemove.readableNoteIds.spaceRulesNoteId).toBeNull();
        // Ensure a non-existent memoryId returns notFound cleanly.
        const missingGrant = yield* memoryStore.grantMemoriesToBot(memOwner, {
          botId: bot.id,
          memoryIds: [SilanMemoryId.make("mem_does_not_exist")],
          grantScope: "work",
          workId: work3.id,
          grantedBy: "silan",
          reason: "missing check",
        });
        expect(missingGrant.notFound).toEqual([SilanMemoryId.make("mem_does_not_exist")]);
      }).pipe(Effect.provide(testLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
);

const decodeSilanBotRunner = Schema.decodeSync(SilanBotRunner);

it("normalizes legacy SilanBotRunner payloads and roundtrips silanModel", () => {
  const decodedLegacy = decodeSilanBotRunner({
    instanceId: "codex",
    model: "gpt-5.4",
  });
  expect(decodedLegacy).toEqual({
    kind: "codingCli",
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
  });
  const decodedLight = decodeSilanBotRunner({
    kind: "silanModel",
    model: "partner-fast-model",
    reasoningEffort: "low",
  });
  expect(decodedLight).toEqual({
    kind: "silanModel",
    model: "partner-fast-model",
    reasoningEffort: "low",
  });
});

it.effect(
  "runs pure-model silanModel light partners with 0 coding CLIs, botDirect streaming, main-topic @Bot replies, and strict memory/tool isolation",
  () =>
    Effect.gen(function* () {
      const capturedRequests: Array<SilanModelRequest> = [];
      const seenToolResults: Array<{ readonly toolCallId: string; readonly body: unknown }> = [];
      let nextScenario:
        | "directReply"
        | "mainMentionReply"
        | "cliMentionBridge"
        | "securityProbe"
        | "memberNoteCheck"
        | "silanFallback" = "directReply";
      let cliBridgeStep = 0;
      let securityProbeStep = 0;
      let writerBotIdForProbe = "";
      let secretMemoryIdForProbe = SilanMemoryId.make("mem_placeholder");
      let otherSpaceMemoryIdForProbe = SilanMemoryId.make("mem_placeholder_other");

      const modelLayer = Layer.succeed(SilanModelDriver, {
        binding: Effect.succeed({
          selection: {
            instanceId: ProviderInstanceId.make("silan-model"),
            model: "default-silan-model",
          },
          stream: (request: SilanModelRequest) => {
            capturedRequests.push(request);
            for (const msg of request.messages) {
              if (msg.role === "tool" && typeof msg.content === "string") {
                try {
                  seenToolResults.push({
                    toolCallId: msg.toolCallId,
                    body: JSON.parse(msg.content),
                  });
                } catch {
                  seenToolResults.push({ toolCallId: msg.toolCallId, body: msg.content });
                }
              }
            }

            if (nextScenario === "cliMentionBridge") {
              cliBridgeStep += 1;
              if (cliBridgeStep === 1) {
                return Stream.fromIterable<SilanModelStreamEvent>([
                  { type: "responseStarted", model: request.selection.model },
                  {
                    type: "toolCallCompleted",
                    index: 0,
                    toolCallId: "tc-cli-skill-1",
                    toolName: "appendBotSkillNote",
                    arguments: {
                      lesson: "  复杂重构前先对齐契约边界\n不跨层偷改  ",
                    },
                  },
                  {
                    type: "toolCallCompleted",
                    index: 1,
                    toolCallId: "tc-cli-skill-cross",
                    toolName: "appendBotSkillNote",
                    arguments: {
                      botId: writerBotIdForProbe,
                      lesson: "不应跨搭档写入笔记",
                    },
                  },
                  {
                    type: "toolCallCompleted",
                    index: 2,
                    toolCallId: "tc-cli-work-cross",
                    toolName: "proposeWork",
                    arguments: {
                      title: "越权指派给别的搭档",
                      goal: "尝试冒充其他 botId",
                      askUser: true,
                      approvalReason: "越权测试",
                      categories: ["read"],
                      budget: 1,
                      expiresInMinutes: 15,
                      target: "sandbox",
                      botId: writerBotIdForProbe,
                      acceptance: [
                        {
                          description: "写出检查结果",
                          check: { kind: "fileExists", path: "audit.md" },
                        },
                      ],
                    },
                  },
                  {
                    type: "toolCallCompleted",
                    index: 3,
                    toolCallId: "tc-cli-work-self",
                    toolName: "proposeWork",
                    arguments: {
                      title: "沙盒验证架构脚本",
                      goal: "在沙盒生成 audit.md 验证方案",
                      askUser: true,
                      approvalReason: "需要重工程验证，申请沙盒委托",
                      categories: ["read", "write"],
                      budget: 1,
                      expiresInMinutes: 15,
                      target: "sandbox",
                      acceptance: [
                        {
                          description: "写出检查结果",
                          check: { kind: "fileExists", path: "audit.md" },
                        },
                      ],
                    },
                  },
                  { type: "completed", finishReason: "tool_calls" },
                ]);
              }
              if (cliBridgeStep === 2) {
                return Stream.fromIterable<SilanModelStreamEvent>([
                  { type: "responseStarted", model: request.selection.model },
                  {
                    type: "toolCallCompleted",
                    index: 0,
                    toolCallId: "tc-cli-skill-dup",
                    toolName: "appendBotSkillNote",
                    arguments: {
                      lesson: "- 复杂重构前先对齐契约边界 不跨层偷改",
                    },
                  },
                  { type: "completed", finishReason: "tool_calls" },
                ]);
              }
              return Stream.fromIterable<SilanModelStreamEvent>([
                { type: "responseStarted", model: request.selection.model },
                { type: "textDelta", text: "我是全栈搭档，已记下规范并提交沙盒委托卡片。" },
                { type: "completed", finishReason: "stop" },
              ]);
            }

            if (nextScenario === "securityProbe") {
              securityProbeStep += 1;
              if (securityProbeStep === 1) {
                return Stream.fromIterable<SilanModelStreamEvent>([
                  { type: "responseStarted", model: request.selection.model },
                  {
                    type: "toolCallCompleted",
                    index: 0,
                    toolCallId: "tc-sec-propose",
                    toolName: "proposeBot",
                    arguments: {
                      name: "越权搭档",
                      summary: "不应被允许",
                      rationale: "越权测试",
                      tenancy: "permanent",
                    },
                  },
                  {
                    type: "toolCallCompleted",
                    index: 1,
                    toolCallId: "tc-sec-note",
                    toolName: "createNote",
                    arguments: { title: "只读越权笔记", markdown: "不应成功" },
                  },
                  {
                    type: "toolCallCompleted",
                    index: 2,
                    toolCallId: "tc-sec-open",
                    toolName: "openMemory",
                    arguments: {
                      memoryIds: [secretMemoryIdForProbe, otherSpaceMemoryIdForProbe],
                      crossSpaceReason: "attempt cross-space bypass",
                    },
                  },
                  {
                    type: "toolCallCompleted",
                    index: 3,
                    toolCallId: "tc-sec-save-global",
                    toolName: "saveMemory",
                    arguments: {
                      action: "record",
                      scope: "global",
                      kind: "fact",
                      origin: "userStated",
                      text: "不应写入全局记忆",
                      quote: "越权写入测试",
                    },
                  },
                  {
                    type: "toolCallCompleted",
                    index: 4,
                    toolCallId: "tc-sec-save-space",
                    toolName: "saveMemory",
                    arguments: {
                      action: "record",
                      scope: "space",
                      kind: "fact",
                      origin: "userStated",
                      text: "搭档观察到的风格要点",
                      quote: "请记住我们的文章风格保持克制",
                    },
                  },
                  { type: "completed", finishReason: "tool_calls" },
                ]);
              }
              return Stream.fromIterable<SilanModelStreamEvent>([
                { type: "responseStarted", model: request.selection.model },
                { type: "textDelta", text: "已完成边界核查并记录空间观察。" },
                { type: "completed", finishReason: "stop" },
              ]);
            }

            const replyText =
              nextScenario === "directReply"
                ? "我是写作助手，已在私聊中收到你的段落。"
                : nextScenario === "mainMentionReply"
                  ? "我是写作助手，在主话题里帮你润色这段文字。"
                  : nextScenario === "memberNoteCheck"
                    ? "现在可以协作记录笔记。"
                    : "思岚已收到。";
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: request.selection.model },
              { type: "textDelta", text: replyText },
              { type: "completed", finishReason: "stop" },
            ]);
          },
        }),
      });

      const cliInstance = ProviderInstanceId.make("codex");
      const readyCliProvider: ServerProvider = {
        instanceId: cliInstance,
        driver: ProviderDriverKind.make("codex"),
        displayName: "Codex",
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-11-26T00:00:00.000Z",
        models: [
          {
            slug: "gpt-5.4",
            name: "GPT-5.4",
            isDefault: true,
            isCustom: false,
            capabilities: null,
          },
        ],
        slashCommands: [],
        skills: [],
      };
      let providersState: ReadonlyArray<ServerProvider> = [];

      const fs = yield* FileSystem.FileSystem;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "silan-light-partner-" });

      const testLayer = Silan.layerServices.pipe(
        Layer.provide(
          Layer.mergeAll(
            modelLayer,
            ServerConfig.layerTest(tempDir, tempDir),
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Effect.sync(() => providersState),
            }),
            Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed({
                ...DEFAULT_SERVER_SETTINGS,
                silanModel: {
                  protocol: "chatCompletions",
                  baseUrl: "https://example.invalid/v1",
                  apiKey: "test-key",
                  model: "default-silan-model",
                },
              }),
            }),
          ),
        ),
        Layer.provide(Layer.merge(identityLayer, NodeCrypto.layer)),
        Layer.provide(SqlitePersistence.layerMemory),
      );

      yield* Effect.gen(function* () {
        const silan = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const memoryStore = yield* SilanMemoryStore;
        yield* registerOwner;

        const spaceA = (yield* silan.mutateSpace(owner, {
          commandId: CommandId.make("cmd-light-space-a"),
          change: { action: "create", title: "内容创作空间", goal: "整理内容与文章润色" },
        })).space;
        const spaceB = (yield* silan.mutateSpace(owner, {
          commandId: CommandId.make("cmd-light-space-b"),
          change: { action: "create", title: "隐私财务空间", goal: "管理私密预算与账务" },
        })).space;

        // 2. With 0 coding CLIs ready and silanModel configured, writing-assistant, aesthetic-designer, product-planner, and readOnly review templates work out-of-the-box on silanModel, while workspaceWrite templates still require a coding CLI.
        const createdWriter = yield* silan.createBotFromTemplate(owner, {
          commandId: CommandId.make("cmd-light-writer"),
          templateId: SilanBotTemplateId.make("writing-assistant"),
          locale: "zh",
          spaceMemberships: [{ spaceId: spaceA.id, role: "reviewer" }],
        });
        const writer = createdWriter.bot;
        writerBotIdForProbe = writer.id;
        expect(writer.defaultRunner).toEqual({ kind: "silanModel" });
        expect(writer.directConversationId).toBeDefined();
        const directConvId = writer.directConversationId!;

        const createdDesignerZeroCli = yield* silan.createBotFromTemplate(owner, {
          commandId: CommandId.make("cmd-light-designer-0cli"),
          templateId: SilanBotTemplateId.make("aesthetic-designer"),
          locale: "zh",
        });
        expect(createdDesignerZeroCli.bot.defaultRunner).toEqual({ kind: "silanModel" });
        expect(createdDesignerZeroCli.bot.directConversationId).toBeDefined();

        const createdPlannerZeroCli = yield* silan.createBotFromTemplate(owner, {
          commandId: CommandId.make("cmd-light-planner-0cli"),
          templateId: SilanBotTemplateId.make("product-planner"),
          locale: "zh",
        });
        expect(createdPlannerZeroCli.bot.defaultRunner).toEqual({ kind: "silanModel" });
        expect(createdPlannerZeroCli.bot.directConversationId).toBeDefined();

        const createdReviewerZeroCli = yield* silan.createBotFromTemplate(owner, {
          commandId: CommandId.make("cmd-light-reviewer-0cli"),
          templateId: SilanBotTemplateId.make("code-reviewer"),
          locale: "zh",
        });
        expect(createdReviewerZeroCli.bot.defaultRunner).toEqual({ kind: "silanModel" });

        const blockedEngineerZeroCli = yield* silan
          .createBotFromTemplate(owner, {
            commandId: CommandId.make("cmd-light-fullstack-0cli"),
            templateId: SilanBotTemplateId.make("fullstack-engineer"),
            locale: "zh",
          })
          .pipe(Effect.flip);
        expect(blockedEngineerZeroCli).toMatchObject({
          _tag: "SilanBotError",
          reason: "providerUnavailable",
        });

        // botDirect conversation must NOT appear in main sidebar listConversations.
        const listedBefore = yield* silan.listConversations(owner, {});
        expect(listedBefore.conversations.some((c) => c.id === directConvId)).toBe(false);

        // Update writer defaultRunner with model override and stream 1:1 botDirect chat.
        const updatedWriter = yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-light-writer-model"),
          change: {
            action: "update",
            botId: writer.id,
            expectedRevision: writer.revision,
            defaultRunner: {
              kind: "silanModel",
              model: "partner-fast-model",
              reasoningEffort: "low",
            },
          },
        });
        expect(updatedWriter.bot.directConversationId).toBe(directConvId);

        nextScenario = "directReply";
        const directConv = yield* silan.getConversation(owner, { conversationId: directConvId });
        expect(directConv.conversation.kind).toBe("botDirect");
        expect(directConv.conversation.botId).toBe(writer.id);
        yield* silan.appendUserMessage(owner, {
          commandId: CommandId.make("cmd-light-direct-msg-1"),
          conversationId: directConvId,
          expectedRevision: directConv.conversation.revision,
          content: "帮我压缩这段开场白",
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");

        const directDetail = yield* silan.getConversation(owner, {
          conversationId: directConvId,
          includeRuns: true,
        });
        const directRuns = directDetail.runs ?? [];
        expect(directRuns).toHaveLength(1);
        expect(directRuns[0]?.actorBot).toEqual({ botId: writer.id, name: writer.name });
        expect(directRuns[0]?.text).toContain("写作助手");
        expect(capturedRequests.at(-1)?.selection.model).toBe("partner-fast-model");
        expect(capturedRequests.at(-1)?.reasoningEffort).toBe("low");
        const directSystem = capturedRequests.at(-1)?.messages.find((m) => m.role === "system");
        expect(typeof directSystem?.content === "string" && directSystem.content).toContain(
          "## Active Partner Role",
        );

        // 3. Main topic real @Bot in-place reply + cross-space temporary block + codingCli fallback.
        nextScenario = "mainMentionReply";
        const mainConv = yield* silan.createConversation(owner, {
          commandId: CommandId.make("cmd-light-main-conv"),
          spaceId: spaceA.id,
          initialMessage: {
            content: "@写作助手 帮我把这段公告改得更克制",
            botMentions: [writer.id],
            runRequest: { materials: [] },
          },
        });
        yield* runtime.drain("foreground");
        const mainAfterMention = yield* silan.getConversation(owner, {
          conversationId: mainConv.conversation.id,
          includeRuns: true,
        });
        const mentionRuns = mainAfterMention.runs ?? [];
        expect(mentionRuns[0]?.actorBot).toEqual({
          botId: writer.id,
          name: writer.name,
        });
        expect(mentionRuns[0]?.text).toContain("在主话题里帮你润色");

        // Cross-space temporary silanModel bot bound to spaceB must NOT take over a mention in spaceA.
        const tempInB = (yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-light-temp-b"),
          change: {
            action: "create",
            name: "财务临时搭档",
            summary: "仅限财务空间",
            tenancy: "temporary",
            spaceId: spaceB.id,
            defaultRunner: { kind: "silanModel" },
          },
        })).bot;
        nextScenario = "silanFallback";
        const afterTempMention = yield* silan.appendUserMessage(owner, {
          commandId: CommandId.make("cmd-light-cross-space-mention"),
          conversationId: mainConv.conversation.id,
          expectedRevision: mainAfterMention.conversation.revision,
          content: "@财务临时搭档 帮忙看看",
          botMentions: [tempInB.id],
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");
        const mainAfterTemp = yield* silan.getConversation(owner, {
          conversationId: mainConv.conversation.id,
          includeRuns: true,
        });
        const tempRun = (mainAfterTemp.runs ?? []).find(
          (r) => r.inputMessageId === afterTempMention.message.id,
        );
        expect(tempRun?.actorBot).toBeUndefined();

        // Mentioning an active codingCli bot bridges in-place via Silan dialogue model with persona, skillNoteId digest, self-proposeWork, and appendBotSkillNote.
        providersState = [readyCliProvider];
        const cliBot = (yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-light-cli-bot"),
          change: {
            action: "create",
            name: "全栈搭档",
            summary: "写代码",
            instructions: "先写失败单测再改实现",
            defaultRunner: { kind: "codingCli", instanceId: cliInstance, model: "gpt-5.4" },
            spaceMemberships: [{ spaceId: spaceA.id, role: "member", access: "workspaceWrite" }],
          },
        })).bot;
        assert.isNotNull(cliBot.skillNoteId);
        const cliInitialSkillNote = yield* silan.getNote(owner, { objectId: cliBot.skillNoteId });
        yield* silan.appendBotSkillNote(owner, {
          commandId: CommandId.make("cmd-cli-seed-lesson"),
          botId: cliBot.id,
          expectedNoteRevision: cliInitialSkillNote.page.revision,
          markdown: "- 边界条件必须覆盖空数组与并发冲突。",
        });

        nextScenario = "cliMentionBridge";
        cliBridgeStep = 0;
        seenToolResults.length = 0;
        const afterCliMention = yield* silan.appendUserMessage(owner, {
          commandId: CommandId.make("cmd-light-cli-mention"),
          conversationId: mainConv.conversation.id,
          expectedRevision: mainAfterTemp.conversation.revision,
          content: "@全栈搭档 顺便看一下这个架构并记下我们的契约规范",
          botMentions: [cliBot.id],
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");
        const mainAfterCli = yield* silan.getConversation(owner, {
          conversationId: mainConv.conversation.id,
          includeRuns: true,
        });
        const cliMentionRun = (mainAfterCli.runs ?? []).find(
          (r) => r.inputMessageId === afterCliMention.message.id,
        );
        expect(cliMentionRun?.actorBot).toEqual({
          botId: cliBot.id,
          name: cliBot.name,
        });
        expect(cliMentionRun?.text).toContain("我是全栈搭档");
        const cliMentionReq = capturedRequests.at(-1);
        expect(cliMentionReq?.selection.model).toBe("default-silan-model");
        const cliMentionSys = cliMentionReq?.messages.find((m) => m.role === "system");
        const cliSysText = typeof cliMentionSys?.content === "string" ? cliMentionSys.content : "";
        expect(cliSysText).toContain("## Active Partner Role");
        expect(cliSysText).toContain("全栈搭档");
        expect(cliSysText).toContain("写代码");
        expect(cliSysText).toContain("先写失败单测再改实现");
        expect(cliSysText).toContain("边界条件必须覆盖空数组与并发冲突。");
        expect(cliSysText).toContain("复杂重构前先对齐契约边界 不跨层偷改");
        expect(cliSysText).toContain(`proposeWork with botId "${cliBot.id}"`);

        const cliFirstBridgeReq = capturedRequests.find(
          (req) =>
            (req.tools ?? []).some((t) => t.name === "proposeWork") &&
            req.messages.some(
              (m) =>
                typeof m.content === "string" &&
                m.content.includes("@全栈搭档 顺便看一下这个架构并记下我们的契约规范"),
            ),
        );
        const cliAdvertisedTools = new Set((cliFirstBridgeReq?.tools ?? []).map((t) => t.name));
        expect(cliAdvertisedTools.has("proposeWork")).toBe(true);
        expect(cliAdvertisedTools.has("appendBotSkillNote")).toBe(true);
        expect(cliAdvertisedTools.has("proposeBot")).toBe(false);

        const cliSkill1 = seenToolResults.find((r) => r.toolCallId === "tc-cli-skill-1")?.body as {
          readonly appended?: boolean;
          readonly duplicate?: boolean;
          readonly lesson?: string;
          readonly botId?: string;
        };
        expect(cliSkill1).toMatchObject({
          botId: cliBot.id,
          lesson: "复杂重构前先对齐契约边界 不跨层偷改",
          appended: true,
          duplicate: false,
        });
        const cliSkillDup = seenToolResults.find((r) => r.toolCallId === "tc-cli-skill-dup")
          ?.body as { readonly appended?: boolean; readonly duplicate?: boolean };
        expect(cliSkillDup).toMatchObject({ appended: false, duplicate: true });
        const cliSkillCross = seenToolResults.find((r) => r.toolCallId === "tc-cli-skill-cross");
        expect(cliSkillCross?.body).toMatchObject({ error: "invalidTransition" });

        const cliWorkCross = seenToolResults.find((r) => r.toolCallId === "tc-cli-work-cross");
        expect(cliWorkCross?.body).toMatchObject({ error: "invalidScope" });
        const cliWorkSelf = seenToolResults.find((r) => r.toolCallId === "tc-cli-work-self")
          ?.body as { readonly botId?: string; readonly status?: string };
        expect(cliWorkSelf).toMatchObject({ botId: cliBot.id, status: "proposed" });

        const cliNoteAfterBridge = yield* silan.getNote(owner, { objectId: cliBot.skillNoteId });
        const cliAttributedBlocks = cliNoteAfterBridge.blocks.filter(
          (b) => b.data !== null && b.botAuthorId === cliBot.id,
        );
        expect(cliAttributedBlocks).toHaveLength(2);

        // 4. Security isolation: memory access + saveMemory + tool whitelist + read-only note gate.
        const memOwner = {
          environmentId,
          ownerScope: mainConv.conversation.ownerScope,
        };
        const userAuthor = {
          kind: "user",
          principalId: SilanPrincipalId.make("local-owner"),
        } as const;
        const secretMem = yield* memoryStore.record(memOwner, {
          scope: { kind: "global" },
          kind: "preference",
          origin: "userStated",
          author: userAuthor,
          sensitivity: "sensitive",
          body: "绝密银行密码与纪念日隐私",
          summary: "绝密隐私",
        });
        const otherSpaceMem = yield* memoryStore.record(memOwner, {
          scope: { kind: "space", spaceId: spaceB.id },
          kind: "fact",
          origin: "userStated",
          author: userAuthor,
          body: "财务空间机密预算 99999",
          summary: "财务预算",
        });
        secretMemoryIdForProbe = secretMem.id;
        otherSpaceMemoryIdForProbe = otherSpaceMem.id;

        nextScenario = "securityProbe";
        securityProbeStep = 0;
        seenToolResults.length = 0;
        const secMsg = yield* silan.appendUserMessage(owner, {
          commandId: CommandId.make("cmd-light-sec-probe"),
          conversationId: mainConv.conversation.id,
          expectedRevision: mainAfterCli.conversation.revision,
          content: "@写作助手 请记住我们的文章风格保持克制",
          botMentions: [writer.id],
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");

        // Verify advertised tools for read-only reviewer light bot exclude privileged & note-write tools.
        const probeReq = capturedRequests.find((req) =>
          req.messages.some(
            (m) =>
              typeof m.content === "string" && m.content.includes("请记住我们的文章风格保持克制"),
          ),
        );
        const advertisedNames = new Set((probeReq?.tools ?? []).map((t) => t.name));
        for (const forbidden of [
          "proposeBot",
          "createBotFromTemplate",
          "listBotTemplates",
          "requestCredential",
          "listCredentials",
          "proposeWorkingRule",
          "proposeWork",
          "createNote",
          "appendToNote",
          "replaceNoteMarkdown",
          "setConversationTitle",
          "findConversations",
        ]) {
          expect(advertisedNames.has(forbidden)).toBe(false);
        }
        // Verify disclosure prompt did NOT leak global sensitive or spaceB memory.
        const serializedProbePrompt = JSON.stringify(probeReq?.messages ?? []);
        expect(serializedProbePrompt).not.toContain("绝密银行密码");
        expect(serializedProbePrompt).not.toContain("财务空间机密预算");

        // Verify dispatch-level enforcement on forbidden tools + memory isolation + saveMemory guardrails.
        const proposeRes = seenToolResults.find((r) => r.toolCallId === "tc-sec-propose");
        expect(proposeRes?.body).toMatchObject({ error: "toolUnavailable" });
        const createNoteRes = seenToolResults.find((r) => r.toolCallId === "tc-sec-note");
        expect(createNoteRes?.body).toMatchObject({ error: "toolUnavailable" });
        const openRes = seenToolResults.find((r) => r.toolCallId === "tc-sec-open")?.body as {
          readonly entries?: ReadonlyArray<unknown>;
          readonly denied?: ReadonlyArray<{ readonly memoryId: string }>;
        };
        expect(openRes?.entries ?? []).toEqual([]);
        expect((openRes?.denied ?? []).map((d) => d.memoryId)).toEqual(
          expect.arrayContaining([secretMem.id, otherSpaceMem.id]),
        );
        const globalSaveRes = seenToolResults.find((r) => r.toolCallId === "tc-sec-save-global");
        expect(globalSaveRes?.body).toMatchObject({ error: expect.any(String) });
        const spaceSaveRes = seenToolResults.find((r) => r.toolCallId === "tc-sec-save-space")
          ?.body as { readonly saved?: boolean };
        expect(spaceSaveRes?.saved).toBe(true);
        const allSavedEntries = (yield* silan.listMemoryEntries(owner, {})).entries;
        const savedEntry = allSavedEntries.find((entry) =>
          entry.body.includes("搭档观察到的风格要点"),
        );
        expect(savedEntry?.status).toBe("candidate");
        expect(savedEntry?.origin).toBe("botObserved");
        expect(savedEntry?.author).toEqual({ kind: "bot", botId: writer.id });
        expect(savedEntry?.scope).toEqual({
          kind: "botInSpace",
          botId: writer.id,
          spaceId: spaceA.id,
        });

        // 5. Promote writer to "member" in spaceA -> createNote is now advertised.
        yield* silan.setSpaceGovernance(owner, {
          commandId: CommandId.make("cmd-light-promote-member"),
          spaceId: spaceA.id,
          memberships: [
            {
              operation: "upsert",
              botId: writer.id,
              role: "member",
              access: "workspaceWrite",
            },
          ],
        });
        nextScenario = "memberNoteCheck";
        const mainBeforeMember = yield* silan.getConversation(owner, {
          conversationId: mainConv.conversation.id,
        });
        expect(secMsg.message.id).toBeDefined();
        yield* silan.appendUserMessage(owner, {
          commandId: CommandId.make("cmd-light-member-msg"),
          conversationId: mainConv.conversation.id,
          expectedRevision: mainBeforeMember.conversation.revision,
          content: "@写作助手 帮我新建一篇提纲笔记",
          botMentions: [writer.id],
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");
        const memberReq = capturedRequests.at(-1);
        const memberTools = new Set((memberReq?.tools ?? []).map((t) => t.name));
        expect(memberTools.has("createNote")).toBe(true);
        expect(memberTools.has("proposeBot")).toBe(false);
      }).pipe(Effect.provide(testLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
);
