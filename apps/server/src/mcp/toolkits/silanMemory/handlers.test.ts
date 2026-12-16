import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import {
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_SILAN_DELEGATION_SETTINGS,
} from "@t3tools/contracts/settings";
import {
  SilanConversationId,
  SilanPrincipalId,
  SilanRevision,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { SilanWorkId } from "@t3tools/contracts/silan/delegation";
import { SilanModelError } from "@t3tools/contracts/silan/protocol";
import type { ProviderAdapterV2 } from "@t3tools/provider-core/server/ProviderAdapter";
import { McpSchema, McpServer } from "effect/ai";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type { AuthenticatedSession } from "../../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../../config.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import { layerFromAdapters } from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as AuthSessions from "../../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import { SilanBotService } from "../../../silan/execution/SilanBotService.ts";
import { SilanWorkPolicy } from "../../../silan/execution/SilanWorkPolicy.ts";
import * as Silan from "../../../silan/layer.ts";
import { SilanMemoryStore } from "../../../silan/memory/SilanMemoryStore.ts";
import { SilanMemoryTemporal } from "../../../silan/memory/SilanMemoryTemporal.ts";
import { IsoDateTime } from "@t3tools/contracts";
import { SilanModelDriver } from "../../../silan/model/SilanModelDriver.ts";
import * as SilanService from "../../../silan/runtime/SilanService.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { liveThreadsLayer } from "../../McpToolAccess.testkit.ts";

const environmentId = EnvironmentId.make("silan-mcp-memory-env");
const owner: AuthenticatedSession = {
  sessionId: AuthSessionId.make("silan-mcp-owner-session"),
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
const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "bot-mcp-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "bot-mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

const parseToolJson = (result: McpSchema.CallToolResult): unknown => {
  const first = result.content[0];
  if (!first || first.type !== "text") return result.structuredContent;
  return decodeJson(first.text);
};

it.effect(
  "isolates silan_memory_search and silan_memory_open per Bot thread, blocks cross-bot/cross-space/sensitive reads, and logs real-time audit rows",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "silan-mcp-mem-" });

      const silanLayer = Silan.layerServices.pipe(
        Layer.provide(
          Layer.succeed(SilanModelDriver, {
            binding: Effect.fail(new SilanModelError({ reason: "unconfigured" })),
          }),
        ),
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
        Layer.provide(
          Layer.merge(
            Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
              getEnvironmentId: Effect.succeed(environmentId),
            }),
            NodeCrypto.layer,
          ),
        ),
        Layer.provideMerge(SqlitePersistence.layerFromPath(path.join(homeDir, "silan.sqlite"))),
        Layer.provide(ServerConfig.layerTest(homeDir, homeDir)),
      );

      const testLayer = Layer.mergeAll(
        McpHttpServer.layerSilanMemoryToolkit,
        McpHttpServer.layerBotMemoryVisibility,
      ).pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provideMerge(liveThreadsLayer),
        Layer.provideMerge(silanLayer),
        Layer.provideMerge(NodeServices.layer),
      );

      yield* Effect.gen(function* () {
        const silan = yield* SilanService.SilanService;
        const memoryStore = yield* SilanMemoryStore;
        const memoryTemporal = yield* SilanMemoryTemporal;
        const botService = yield* SilanBotService;
        const workPolicy = yield* SilanWorkPolicy;
        const mcpServer = yield* McpServer.McpServer;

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

        const spaceA = (yield* silan.mutateSpace(owner, {
          commandId: CommandId.make("cmd-mcp-space-a"),
          change: { action: "create", title: "Alpha Space", goal: "Alpha backend" },
        })).space;
        const spaceB = (yield* silan.mutateSpace(owner, {
          commandId: CommandId.make("cmd-mcp-space-b"),
          change: { action: "create", title: "Beta Space", goal: "Beta frontend" },
        })).space;

        const createdConvA = yield* silan.createConversation(owner, {
          commandId: CommandId.make("cmd-mcp-conv-a"),
          conversationId: SilanConversationId.make("conv-mcp-a"),
          spaceId: spaceA.id,
          initialMessage: { content: "Start Alpha MCP audit", runRequest: { materials: [] } },
        });
        const convA = createdConvA.conversation;
        const ownerScope = convA.ownerScope;
        const memOwner = { environmentId, ownerScope };
        const silanOwner = {
          environmentId,
          ownerScope,
          principalId: SilanPrincipalId.make("local-owner"),
        };

        const botA = (yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-mcp-bot-a"),
          change: {
            action: "create",
            name: "Bot Alpha",
            summary: "Alpha engineer",
            defaultRunner: { kind: "codingCli", instanceId: runnerInstance, model: "gpt-5" },
          },
        })).bot;
        const botB = (yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-mcp-bot-b"),
          change: {
            action: "create",
            name: "Bot Beta",
            summary: "Beta engineer",
            defaultRunner: { kind: "codingCli", instanceId: runnerInstance, model: "gpt-5" },
          },
        })).bot;

        const govA = yield* silan.setSpaceGovernance(owner, {
          commandId: CommandId.make("cmd-mcp-gov-a"),
          spaceId: spaceA.id,
          ensureRulesNote: true,
          memberships: [{ operation: "upsert", botId: botA.id, role: "member" }],
        });
        const govB = yield* silan.setSpaceGovernance(owner, {
          commandId: CommandId.make("cmd-mcp-gov-b"),
          spaceId: spaceB.id,
          ensureRulesNote: true,
          memberships: [{ operation: "upsert", botId: botB.id, role: "member" }],
        });

        // Populate Bot A & Bot B skill notes and Space A & Space B rules notes.
        yield* silan.importNoteMarkdown(owner, {
          commandId: CommandId.make("cmd-mcp-skill-a"),
          objectId: botA.skillNoteId!,
          expectedRevision: SilanRevision.make(2),
          markdown: "# Alpha Runbook\nALPHA_SKILL_SECRET_TOKEN run pnpm test:alpha",
        });
        yield* silan.importNoteMarkdown(owner, {
          commandId: CommandId.make("cmd-mcp-skill-b"),
          objectId: botB.skillNoteId!,
          expectedRevision: SilanRevision.make(2),
          markdown: "# Beta Runbook\nBETA_SKILL_SECRET_TOKEN run pnpm test:beta",
        });
        yield* silan.importNoteMarkdown(owner, {
          commandId: CommandId.make("cmd-mcp-rules-a"),
          objectId: govA.governance.rulesNoteId!,
          expectedRevision: SilanRevision.make(1),
          markdown: "# Alpha Rules\nALPHA_RULES_TOKEN always verify migrations",
        });
        yield* silan.importNoteMarkdown(owner, {
          commandId: CommandId.make("cmd-mcp-rules-b"),
          objectId: govB.governance.rulesNoteId!,
          expectedRevision: SilanRevision.make(1),
          markdown: "# Beta Rules\nBETA_RULES_TOKEN never touch alpha",
        });

        // Seed memories across scopes.
        const userAuthor = { kind: "user", principalId: silanOwner.principalId } as const;
        const botAOwn = yield* memoryStore.record(memOwner, {
          scope: { kind: "bot", botId: botA.id },
          kind: "skill",
          origin: "userStated",
          author: userAuthor,
          summary: "Alpha diagnostic procedure",
          body: "ALPHA_BOT_OWN_BODY inspect trace logs first",
        });
        const botBOwn = yield* memoryStore.record(memOwner, {
          scope: { kind: "bot", botId: botB.id },
          kind: "skill",
          origin: "userStated",
          author: userAuthor,
          summary: "Beta private procedure",
          body: "BETA_BOT_OWN_BODY private to bot B",
        });
        const spaceAMem = yield* memoryStore.record(memOwner, {
          scope: { kind: "space", spaceId: spaceA.id },
          kind: "fact",
          origin: "userStated",
          author: userAuthor,
          summary: "Alpha architecture decision",
          body: "ALPHA_SPACE_BODY use sqlite WAL mode",
        });
        yield* memoryTemporal.setTemporal(memOwner, {
          memoryId: spaceAMem.id,
          temporal: {
            dueAt: IsoDateTime.make("2026-12-10T10:00:00.000Z"),
            remindAt: IsoDateTime.make("2026-12-10T09:00:00.000Z"),
            nextStep: "Run canary check",
            timezone: "UTC",
          },
        });
        const spaceBMem = yield* memoryStore.record(memOwner, {
          scope: { kind: "space", spaceId: spaceB.id },
          kind: "fact",
          origin: "userStated",
          author: userAuthor,
          summary: "Beta architecture decision",
          body: "BETA_SPACE_BODY confidential to space B",
        });
        const globalGrantedToA = yield* memoryStore.record(memOwner, {
          scope: { kind: "global" },
          kind: "preference",
          origin: "userStated",
          author: userAuthor,
          summary: "Global report formatting preference",
          body: "GLOBAL_GRANTED_A_BODY lead with risk summary",
        });
        const globalUngranted = yield* memoryStore.record(memOwner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "userStated",
          author: userAuthor,
          summary: "Global ungranted private fact",
          body: "GLOBAL_UNGRANTED_BODY should never reach bots",
        });
        const sensitiveInSpaceA = yield* memoryStore.record(memOwner, {
          scope: { kind: "space", spaceId: spaceA.id },
          kind: "fact",
          origin: "userStated",
          author: userAuthor,
          sensitivity: "sensitive",
          summary: "Sensitive medical note",
          body: "SENSITIVE_SPACE_A_BODY never disclose to any bot",
        });

        // Propose work for Bot A with grant to globalGrantedToA and register Bot A & Bot B threads.
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const workA = yield* workPolicy.propose(
          Effect.succeed(silanOwner),
          { id: createdConvA.runId!, conversationId: convA.id },
          CommandId.make("cmd-mcp-work-a"),
          {
            title: "Alpha audit work",
            goal: "Verify alpha logs and formatting",
            askUser: true,
            categories: ["read"],
            budget: 1,
            expiresInMinutes: 60,
            botId: botA.id,
            spaceId: spaceA.id,
            target: "sandbox",
            grantedMemoryIds: [globalGrantedToA.id],
            memoryGrantReason: "Alpha needs formatting preference",
          },
        );
        const grantIdA = workA.memoryGrants!.granted[0]!.grantId;

        const botAThreadId = ThreadId.make("thread-bot-alpha");
        const botBThreadId = ThreadId.make("thread-bot-beta");
        const normalThreadId = ThreadId.make("thread-regular-user");

        yield* botService.registerWorkThreadAssignment(silanOwner, {
          threadId: botAThreadId,
          botId: botA.id,
          spaceId: spaceA.id,
          projectId: ProjectId.make("proj-alpha"),
          workId: workA.result.work.id,
          conversationId: convA.id,
          roleInTask: "lead",
          effectiveAccess: "readOnly",
          headline: "Alpha work",
          now: nowIso,
        });
        yield* botService.registerWorkThreadAssignment(silanOwner, {
          threadId: botBThreadId,
          botId: botB.id,
          spaceId: spaceB.id,
          projectId: ProjectId.make("proj-beta"),
          workId: workA.result.work.id,
          conversationId: convA.id,
          roleInTask: "lead",
          effectiveAccess: "readOnly",
          headline: "Beta work",
          now: nowIso,
        });

        const makeScope = (
          threadId: ThreadId | undefined,
          extra?: Partial<McpInvocationContext.McpInvocationContext["Service"]>,
        ): McpInvocationContext.McpInvocationContext["Service"] => ({
          environmentId,
          requestNamespace: threadId ?? "outside-client",
          thread: threadId
            ? {
                threadId,
                providerSessionId: `session-${threadId}`,
                providerInstanceId: runnerInstance,
              }
            : undefined,
          client: threadId
            ? undefined
            : { sessionId: "external-cli", label: "External CLI", access: "full-access" },
          capabilities: new Set(["orchestration"] as const),
          issuedAt: 1,
          ...extra,
        });

        const callAs = (
          scope: McpInvocationContext.McpInvocationContext["Service"],
          name: "silan_memory_search" | "silan_memory_open",
          args: Record<string, unknown>,
        ) =>
          mcpServer
            .callTool({ name, arguments: args })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              Effect.provideService(McpSchema.McpServerClient, mcpClient),
            );

        // 1. Visibility predicate: Bot threads are recognized; regular thread is not.
        expect(yield* silan.isBotThread(environmentId, botAThreadId)).toBe(true);
        expect(yield* silan.isBotThread(environmentId, botBThreadId)).toBe(true);
        expect(yield* silan.isBotThread(environmentId, normalThreadId)).toBe(false);

        // 2. Bot A can search and open its own memory, Space A memory, granted global memory, and Alpha notes.
        const searchA = parseToolJson(
          yield* callAs(makeScope(botAThreadId), "silan_memory_search", { query: "Alpha" }),
        ) as {
          readonly memories: ReadonlyArray<{ readonly id: string; readonly via: string }>;
          readonly noteSections: ReadonlyArray<{
            readonly objectId: string;
            readonly sectionId: string;
          }>;
        };
        expect(searchA.memories.map((m) => m.id)).toEqual(
          expect.arrayContaining([botAOwn.id, spaceAMem.id]),
        );
        expect(searchA.memories.map((m) => m.id)).not.toContain(botBOwn.id);
        expect(searchA.memories.map((m) => m.id)).not.toContain(spaceBMem.id);
        expect(searchA.memories.map((m) => m.id)).not.toContain(sensitiveInSpaceA.id);
        expect(searchA.noteSections.map((s) => s.objectId)).toEqual(
          expect.arrayContaining([botA.skillNoteId!, govA.governance.rulesNoteId!]),
        );
        expect(searchA.noteSections.map((s) => s.objectId)).not.toContain(botB.skillNoteId!);
        expect(searchA.noteSections.map((s) => s.objectId)).not.toContain(
          govB.governance.rulesNoteId!,
        );

        const openAAllowed = parseToolJson(
          yield* callAs(makeScope(botAThreadId), "silan_memory_open", {
            memoryIds: [botAOwn.id, spaceAMem.id, globalGrantedToA.id],
            noteObjectId: govA.governance.rulesNoteId!,
          }),
        ) as {
          readonly entries: ReadonlyArray<{
            readonly entry: { readonly id: string; readonly body: string };
            readonly temporal?: Record<string, unknown>;
            readonly via: string;
            readonly grantId?: string;
          }>;
          readonly noteSection?: { readonly markdown: string };
          readonly denied: ReadonlyArray<{ readonly id: string; readonly reason: string }>;
        };
        expect(openAAllowed.denied).toEqual([]);
        expect(openAAllowed.entries.map((e) => e.entry.id)).toEqual([
          botAOwn.id,
          spaceAMem.id,
          globalGrantedToA.id,
        ]);
        const openedSpaceA = openAAllowed.entries.find((e) => e.entry.id === spaceAMem.id);
        expect(openedSpaceA?.temporal?.dueAt).toBe("2026-12-10T10:00:00.000Z");
        expect(openedSpaceA?.temporal?.nextStep).toBe("Run canary check");
        expect(openedSpaceA?.temporal).not.toHaveProperty("remindAt");
        expect(openedSpaceA?.temporal).not.toHaveProperty("reminderState");
        expect(openedSpaceA?.temporal).not.toHaveProperty("snoozedUntil");
        expect(openAAllowed.entries.find((e) => e.entry.id === globalGrantedToA.id)?.grantId).toBe(
          grantIdA,
        );
        expect(openAAllowed.noteSection?.markdown).toContain("ALPHA_RULES_TOKEN");

        // 3. Bot A is strictly denied Bot B's memory, Bot B's skill note, Space B's memory/rules,
        //    ungranted global memory, and Space A's sensitive memory.
        const openADenied = parseToolJson(
          yield* callAs(makeScope(botAThreadId), "silan_memory_open", {
            memoryIds: [botBOwn.id, spaceBMem.id, globalUngranted.id, sensitiveInSpaceA.id],
            noteObjectId: botB.skillNoteId!,
          }),
        ) as {
          readonly entries: ReadonlyArray<unknown>;
          readonly noteSection?: unknown;
          readonly denied: ReadonlyArray<{ readonly id: string; readonly reason: string }>;
        };
        expect(openADenied.entries).toEqual([]);
        expect(openADenied.noteSection).toBeUndefined();
        expect(openADenied.denied).toEqual(
          expect.arrayContaining([
            { id: botBOwn.id, reason: "scopeRestricted" },
            { id: spaceBMem.id, reason: "crossSpaceRestricted" },
            { id: globalUngranted.id, reason: "grantRequired" },
            { id: sensitiveInSpaceA.id, reason: "sensitiveCategoryRestricted" },
            { id: botB.skillNoteId!, reason: "scopeRestricted" },
          ]),
        );

        // 4. Bot B cannot use Bot A's grant even if it somehow calls silan_memory_open on globalGrantedToA.
        const openBSteal = parseToolJson(
          yield* callAs(makeScope(botBThreadId), "silan_memory_open", {
            memoryIds: [globalGrantedToA.id, botAOwn.id],
            noteObjectId: govA.governance.rulesNoteId!,
          }),
        ) as {
          readonly entries: ReadonlyArray<unknown>;
          readonly denied: ReadonlyArray<{ readonly id: string; readonly reason: string }>;
        };
        expect(openBSteal.entries).toEqual([]);
        expect(openBSteal.denied).toEqual(
          expect.arrayContaining([
            { id: globalGrantedToA.id, reason: "grantRequired" },
            { id: botAOwn.id, reason: "scopeRestricted" },
            { id: govA.governance.rulesNoteId!, reason: "scopeRestricted" },
          ]),
        );

        // 5. Real-time audit log captured Bot A's L1 search and L2 open (with grantId).
        const auditRows = yield* memoryStore.listAccessLog(memOwner, {
          botId: botA.id,
          threadId: botAThreadId,
        });
        expect(
          auditRows.some(
            (row) =>
              row.actorKind === "bot" &&
              row.memoryId === globalGrantedToA.id &&
              row.layer === "L2" &&
              row.accessKind === "opened" &&
              row.grantId === grantIdA,
          ),
        ).toBe(true);
        expect(
          auditRows.some(
            (row) =>
              row.actorKind === "bot" &&
              row.noteObjectId === govA.governance.rulesNoteId &&
              row.layer === "L2" &&
              row.accessKind === "opened",
          ),
        ).toBe(true);

        // 6. Regular non-Bot thread and outside client are rejected.
        const regularCall = yield* callAs(makeScope(normalThreadId), "silan_memory_search", {
          query: "Alpha",
        });
        expect(regularCall.isError).toBe(true);
        expect(parseToolJson(regularCall)).toMatchObject({ code: "capability_denied" });

        const outsideCall = yield* Effect.result(
          callAs(makeScope(undefined), "silan_memory_search", { query: "Alpha" }),
        );
        expect(outsideCall._tag === "Failure" || outsideCall.success.isError === true).toBe(true);

        // 7. Immediate revocation: revoking grantIdA immediately denies Bot A's next MCP open call.
        yield* memoryStore.revokeMemoryGrant(memOwner, {
          grantId: grantIdA,
          revokedBy: "user",
        });
        const openAfterRevoke = parseToolJson(
          yield* callAs(makeScope(botAThreadId), "silan_memory_open", {
            memoryIds: [globalGrantedToA.id],
          }),
        ) as {
          readonly entries: ReadonlyArray<unknown>;
          readonly denied: ReadonlyArray<{ readonly id: string; readonly reason: string }>;
        };
        expect(openAfterRevoke.entries).toEqual([]);
        expect(openAfterRevoke.denied).toEqual([
          { id: globalGrantedToA.id, reason: "grantRequired" },
        ]);
      }).pipe(Effect.provide(testLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "silan_memory_propose enforces bot taint, scope governance, dedupe, conflict, and per-thread limits",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "silan-mcp-propose-" });

      const silanLayer = Silan.layerServices.pipe(
        Layer.provide(
          Layer.succeed(SilanModelDriver, {
            binding: Effect.fail(new SilanModelError({ reason: "unconfigured" })),
          }),
        ),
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
        Layer.provide(
          Layer.merge(
            Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
              getEnvironmentId: Effect.succeed(environmentId),
            }),
            NodeCrypto.layer,
          ),
        ),
        Layer.provideMerge(SqlitePersistence.layerFromPath(path.join(homeDir, "silan.sqlite"))),
        Layer.provide(ServerConfig.layerTest(homeDir, homeDir)),
      );

      const testLayer = Layer.mergeAll(
        McpHttpServer.layerSilanMemoryToolkit,
        McpHttpServer.layerBotMemoryVisibility,
      ).pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provideMerge(liveThreadsLayer),
        Layer.provideMerge(silanLayer),
        Layer.provideMerge(NodeServices.layer),
      );

      yield* Effect.gen(function* () {
        const silan = yield* SilanService.SilanService;
        const memoryStore = yield* SilanMemoryStore;
        const botService = yield* SilanBotService;
        const mcpServer = yield* McpServer.McpServer;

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

        const spaceA = (yield* silan.mutateSpace(owner, {
          commandId: CommandId.make("cmd-propose-space-a"),
          change: { action: "create", title: "Alpha Space", goal: "Alpha backend" },
        })).space;
        const spaceB = (yield* silan.mutateSpace(owner, {
          commandId: CommandId.make("cmd-propose-space-b"),
          change: { action: "create", title: "Beta Space", goal: "Beta frontend" },
        })).space;

        const createdConvA = yield* silan.createConversation(owner, {
          commandId: CommandId.make("cmd-propose-conv-a"),
          conversationId: SilanConversationId.make("conv-propose-a"),
          spaceId: spaceA.id,
          initialMessage: { content: "Start propose work", runRequest: { materials: [] } },
        });
        const convA = createdConvA.conversation;
        const ownerScope = convA.ownerScope;
        const memOwner = { environmentId, ownerScope };
        const silanOwner = {
          environmentId,
          ownerScope,
          principalId: SilanPrincipalId.make("local-owner"),
        };

        const botA = (yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-propose-bot-a"),
          change: {
            action: "create",
            name: "Bot Alpha",
            summary: "Alpha engineer",
            defaultRunner: { kind: "codingCli", instanceId: runnerInstance, model: "gpt-5" },
          },
        })).bot;
        yield* silan.setSpaceGovernance(owner, {
          commandId: CommandId.make("cmd-propose-gov-a"),
          spaceId: spaceA.id,
          ensureRulesNote: false,
          memberships: [{ operation: "upsert", botId: botA.id, role: "member" }],
        });

        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const botAThreadId = ThreadId.make("thread-propose-alpha");
        const botAForeignSpaceThreadId = ThreadId.make("thread-propose-alpha-beta-space");
        const botARateLimitThreadId = ThreadId.make("thread-propose-alpha-flood");
        const normalThreadId = ThreadId.make("thread-propose-regular");

        const register = (threadId: ThreadId, spaceId: SilanSpaceId) =>
          botService.registerWorkThreadAssignment(silanOwner, {
            threadId,
            botId: botA.id,
            spaceId,
            projectId: ProjectId.make("proj-alpha"),
            workId: SilanWorkId.make("a1b2c3d4e5f60718293a4b5c6d7e8f90"),
            conversationId: convA.id,
            roleInTask: "lead",
            effectiveAccess: "readOnly",
            headline: "Propose work",
            now: nowIso,
          });
        yield* register(botAThreadId, spaceA.id);
        yield* register(botAForeignSpaceThreadId, spaceB.id);
        yield* register(botARateLimitThreadId, spaceA.id);

        const makeScope = (
          threadId: ThreadId | undefined,
        ): McpInvocationContext.McpInvocationContext["Service"] => ({
          environmentId,
          requestNamespace: threadId ?? "outside-client",
          thread: threadId
            ? {
                threadId,
                providerSessionId: `session-${threadId}`,
                providerInstanceId: runnerInstance,
              }
            : undefined,
          client: threadId
            ? undefined
            : { sessionId: "external-cli", label: "External CLI", access: "full-access" },
          capabilities: new Set(["orchestration"] as const),
          issuedAt: 1,
        });

        const callPropose = (
          scope: McpInvocationContext.McpInvocationContext["Service"],
          args: Record<string, unknown>,
        ) =>
          mcpServer
            .callTool({ name: "silan_memory_propose", arguments: args })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              Effect.provideService(McpSchema.McpServerClient, mcpClient),
            );
        const propose = (threadId: ThreadId, args: Record<string, unknown>) =>
          callPropose(makeScope(threadId), args);

        const listEntry = (memoryId: string) =>
          memoryStore.list(memOwner, { limit: 100 }).pipe(
            Effect.map((page) => page.entries.find((entry) => entry.id === memoryId)),
            Effect.orDie,
          );

        // 1. "self" scope writes an immediately-active bot-scoped memory with bot taint.
        const selfProposal = parseToolJson(
          yield* propose(botAThreadId, {
            scope: "self",
            kind: "fact",
            summary: "Alpha cache TTL",
            body: "The alpha cache TTL is 90 seconds.",
            evidenceQuote: "cache TTL 90s",
          }),
        ) as {
          readonly memoryId: string;
          readonly status: string;
          readonly scope: { readonly kind: string };
          readonly deduplicated: boolean;
        };
        expect(selfProposal.deduplicated).toBe(false);
        expect(selfProposal.status).toBe("active");
        expect(selfProposal.scope).toEqual({ kind: "bot", botId: botA.id });
        const selfEntry = yield* listEntry(selfProposal.memoryId);
        expect(selfEntry).toMatchObject({
          origin: "botObserved",
          tier: "inferred",
          confirmed: false,
          pinned: false,
          sensitivity: "standard",
          author: { kind: "bot", botId: botA.id, sourceThreadId: botAThreadId },
        });

        // 2. "selfInSpace" activates as botInSpace when the bot is a member of the bound space.
        const inSpaceProposal = parseToolJson(
          yield* propose(botAThreadId, {
            scope: "selfInSpace",
            kind: "preference",
            summary: "Alpha review checklist",
            body: "Check the migration order before merging alpha changes.",
          }),
        ) as {
          readonly memoryId: string;
          readonly status: string;
          readonly scope: { readonly kind: string; readonly spaceId?: string };
          readonly deduplicated: boolean;
        };
        expect(inSpaceProposal.status).toBe("active");
        expect(inSpaceProposal.scope).toEqual({
          kind: "botInSpace",
          botId: botA.id,
          spaceId: spaceA.id,
        });

        // 3. "space" scope can never self-activate: it lands in the candidate queue.
        const spaceProposal = parseToolJson(
          yield* propose(botAThreadId, {
            scope: "space",
            kind: "fact",
            summary: "Alpha deploy window",
            body: "Alpha deploys happen on Tuesdays.",
          }),
        ) as {
          readonly memoryId: string;
          readonly status: string;
          readonly scope: { readonly kind: string };
        };
        expect(spaceProposal.status).toBe("candidate");
        expect(spaceProposal.scope).toEqual({ kind: "space", spaceId: spaceA.id });

        // 4. Space-bound proposals require the bot to be a member of the bound space.
        const foreignSpaceProposal = yield* propose(botAForeignSpaceThreadId, {
          scope: "space",
          kind: "fact",
          summary: "Beta deploy window",
          body: "Beta deploys happen on Fridays.",
        });
        expect(foreignSpaceProposal.isError).toBe(true);
        expect(parseToolJson(foreignSpaceProposal)).toMatchObject({ code: "invalid_request" });
        const foreignSelfInSpace = yield* propose(botAForeignSpaceThreadId, {
          scope: "selfInSpace",
          kind: "fact",
          summary: "Beta habits",
          body: "Beta space habits.",
        });
        expect(foreignSelfInSpace.isError).toBe(true);

        // 5. Identical proposals deduplicate instead of writing a second row.
        const dedupeProposal = parseToolJson(
          yield* propose(botAThreadId, {
            scope: "self",
            kind: "fact",
            summary: "Alpha cache TTL",
            body: "The alpha cache TTL is 90 seconds.",
          }),
        ) as { readonly memoryId: string; readonly deduplicated: boolean };
        expect(dedupeProposal.deduplicated).toBe(true);
        expect(dedupeProposal.memoryId).toBe(selfProposal.memoryId);

        // 6. A conflicting same-summary proposal lands as a candidate marked against the live entry.
        const conflictProposal = parseToolJson(
          yield* propose(botAThreadId, {
            scope: "self",
            kind: "fact",
            summary: "Alpha cache TTL",
            body: "The alpha cache TTL is 30 seconds.",
          }),
        ) as { readonly memoryId: string; readonly status: string; readonly deduplicated: boolean };
        expect(conflictProposal.deduplicated).toBe(false);
        expect(conflictProposal.status).toBe("candidate");
        const conflictEntry = yield* listEntry(conflictProposal.memoryId);
        expect(conflictEntry?.conflictWithId).toBe(selfProposal.memoryId);

        // 7. workingRule proposals need a valid rule key/value pair.
        const badRule = yield* propose(botAThreadId, {
          scope: "self",
          kind: "workingRule",
          summary: "Reply format",
          body: "Reply with bullets.",
        });
        expect(badRule.isError).toBe(true);
        expect(parseToolJson(badRule)).toMatchObject({ code: "invalid_request" });

        // 8. Proposals are capped per thread: the 8 allowed writes land, the 9th is refused.
        for (let i = 0; i < 8; i += 1) {
          const result = yield* propose(botARateLimitThreadId, {
            scope: "self",
            kind: "fact",
            summary: `Flood note ${i}`,
            body: `Flood body ${i}.`,
          });
          expect(result.isError).not.toBe(true);
        }
        const ninth = yield* propose(botARateLimitThreadId, {
          scope: "self",
          kind: "fact",
          summary: "Flood note 9",
          body: "Flood body 9.",
        });
        expect(ninth.isError).toBe(true);
        expect(parseToolJson(ninth)).toMatchObject({ code: "invalid_request" });

        // 9. Each written proposal leaves a "written" audit row attributed to the bot thread.
        const writeRows = yield* memoryStore.listAccessLog(memOwner, {
          botId: botA.id,
          threadId: botAThreadId,
        });
        expect(
          writeRows.some(
            (row) =>
              row.memoryId === selfProposal.memoryId &&
              row.accessKind === "written" &&
              row.threadId === botAThreadId,
          ),
        ).toBe(true);

        // 10. Non-bot threads and outside clients cannot propose.
        const regularProposal = yield* propose(normalThreadId, {
          scope: "self",
          kind: "fact",
          summary: "Impersonation attempt",
          body: "Regular thread tries to write bot memory.",
        });
        expect(regularProposal.isError).toBe(true);
        expect(parseToolJson(regularProposal)).toMatchObject({ code: "capability_denied" });
        const outsideProposal = yield* Effect.result(
          callPropose(makeScope(undefined), {
            scope: "self",
            kind: "fact",
            summary: "Outside proposal",
            body: "Outside client tries to propose.",
          }),
        );
        expect(outsideProposal._tag === "Failure" || outsideProposal.success.isError === true).toBe(
          true,
        );
      }).pipe(Effect.provide(testLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
);
