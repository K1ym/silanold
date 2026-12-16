import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ProviderInstanceId,
  type Project,
} from "@t3tools/contracts";
import {
  SilanBotId,
  SilanExperienceId,
  SilanRevision,
  SilanSpaceId,
  SilanUnderstandingId,
  SilanWorkObjectId,
  silanWorkingRuleKeys,
  type SilanConversation,
  type SilanWorkingRuleKey,
} from "@t3tools/contracts/silan/domain";
import { SilanNoteBlockId } from "@t3tools/contracts/silan/notes";
import type {
  SilanModelError,
  SilanModelMessage,
  SilanModelRequest,
  SilanModelStreamEvent,
  SilanModelToolCall,
} from "@t3tools/contracts/silan/protocol";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ChildProcessSpawner } from "effect/process";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../../apps/server/src/auth/ServerSecretStore.ts";
import { silanOutputBudget } from "../../apps/server/src/silan/context/SilanContext.ts";
import * as Silan from "../../apps/server/src/silan/layer.ts";
import { SilanMemoryStore } from "../../apps/server/src/silan/memory/SilanMemoryStore.ts";
import { SilanMemoryTemporal } from "../../apps/server/src/silan/memory/SilanMemoryTemporal.ts";
import {
  SilanModelDriver,
  type SilanModelBinding,
} from "../../apps/server/src/silan/model/SilanModelDriver.ts";
import { SilanRuntime } from "../../apps/server/src/silan/runtime/SilanRuntime.ts";
import { SilanService } from "../../apps/server/src/silan/runtime/SilanService.ts";
import { SilanWebSearchFetcher } from "../../apps/server/src/silan/runtime/tools/webSearchTool.ts";
import { ServerConfig } from "../../apps/server/src/config.ts";
import { ServerEnvironmentIdentity } from "../../apps/server/src/environment/ServerEnvironment.ts";
import { ProviderAdapterRegistryV2 } from "../../apps/server/src/orchestration-v2/ProviderAdapterRegistry.ts";
import { AuthSessionRepository } from "../../apps/server/src/persistence/AuthSessions.ts";
import { layerMemory } from "../../apps/server/src/persistence/Sqlite.ts";
import { ProjectService } from "../../apps/server/src/project/ProjectService.ts";
import { GitVcsDriver } from "../../apps/server/src/vcs/GitVcsDriver.ts";
import type { Case } from "./cases.ts";
import {
  computeTurnDiagnostics,
  scoreTurn,
  type RoundTelemetry,
  type TurnResult,
} from "./score.ts";
import { mcpFixtureLayer } from "./mcpFixture.ts";
import { WorkFixtureSeeder, workFixtureLayer } from "./workFixture.ts";

const utf8 = new TextEncoder();
const encodeArguments = Schema.encodeSync(Schema.fromJsonString(Schema.JsonObject));
const environmentId = EnvironmentId.make("silan-eval");
const fakeEvalSecret = (index: number) => ["cfut_", "evalFixtureSecret", String(index)].join("");

const makeMountProjectLayer = (mount: NonNullable<Case["spaceMount"]>) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const now = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
      const project: Project = {
        id: ProjectId.make(mount.projectId),
        title: mount.title,
        workspaceRoot: mount.workspaceRoot,
        repositoryIdentity: null,
        faviconPath: null,
        defaultModelSelection: null,
        defaultThreadEnvMode: "local",
        autoPull: false,
        projectIcon: null,
        scripts: [],
        pinnedAt: null,
        archivedAt: null,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      return Layer.mock(ProjectService)({
        getById: (id) => Effect.succeed(id === project.id ? Option.some(project) : Option.none()),
        getByWorkspaceRoot: (root) =>
          Effect.succeed(root === project.workspaceRoot ? Option.some(project) : Option.none()),
        workspaceScanDirectory: (cwd) => Effect.succeed(cwd),
        snapshot: Effect.succeed({ projects: [project], updatedAt: now }),
        listPage: ({ cursor, limit }) =>
          Effect.succeed({
            projects: [project].slice(cursor, cursor + limit),
            nextCursor: cursor + limit < 1 ? cursor + limit : null,
          }),
        getShell: () => Effect.succeedNone,
        listShells: () => Effect.succeed([]),
      });
    }),
  );

const makeMountGitLayer = (mount: NonNullable<Case["spaceMount"]>) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const ok = (stdout = "") => ({
        exitCode: ChildProcessSpawner.ExitCode(0),
        stdout,
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
      });
      return Layer.mock(GitVcsDriver)({
        execute: Effect.fn("SilanContinuity.mountGitExecute")(function* (input) {
          if (input.operation === "silan.worktree.add") {
            const targetDir = input.args[4];
            if (targetDir) {
              yield* fs.makeDirectory(targetDir, { recursive: true }).pipe(Effect.ignore);
            }
            return ok();
          }
          if (input.operation === "silan.worktree.branchExists") {
            return {
              exitCode: ChildProcessSpawner.ExitCode(1),
              stdout: "",
              stderr: "",
              stdoutTruncated: false,
              stderrTruncated: false,
            };
          }
          if (
            input.operation === "silan.worktree.head" ||
            input.operation === "silan.worktree.resolveBase" ||
            input.operation === "silan.handoff.head"
          ) {
            return ok(`${"0".repeat(40)}\n`);
          }
          if (input.operation === "silan.handoff.branch") {
            return ok("silan/work-eval\n");
          }
          if (input.operation === "silan.handoff.ahead") {
            return ok("0\n");
          }
          if (input.args.includes("--show-toplevel")) {
            return ok(`${mount.workspaceRoot}\n`);
          }
          if (input.args.includes("--abbrev-ref")) {
            return ok("main\n");
          }
          return ok();
        }),
      });
    }),
  );
const owner = {
  sessionId: AuthSessionId.make("silan-eval"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
} as const;

const modelDiagnostic = ({ reason, status, providerMessage, toolIndex }: SilanModelError) => ({
  reason,
  status,
  providerMessage,
  toolIndex,
});

// Deterministic id generation (mulberry32): recorded runs and their replays
// allocate the same resource ids, so recorded tool arguments stay valid.
// A fresh generator per runSample keeps each sample's draw sequence identical.
const seededRandom = () => {
  let state = 0x9e3779b9;
  return SecureRandom.make((size) => {
    const bytes = new Uint8Array(size);
    for (let index = 0; index < size; index += 1) {
      state = (state + 0x6d2b79f5) | 0;
      let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
      mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
      bytes[index] = (mixed ^ (mixed >>> 14)) & 0xff;
    }
    return bytes;
  });
};

export const runSample = Effect.fn("SilanContinuity.runSample")(function* (
  fixture: Case,
  mode: "silan" | "bare",
  wrap?: (
    live: Effect.Effect<SilanModelBinding, SilanModelError>,
  ) => Effect.Effect<SilanModelBinding, SilanModelError>,
  measureLatency = true,
) {
  const driver = yield* SilanModelDriver;
  // Wall-clock latency per real model call. The eval's Clock service is
  // deterministic, so measure here with performance.now() instead. Replays
  // have no meaningful timing, so callers pass measureLatency: false.
  const callLatency: {
    readonly startedAt: number;
    readonly firstTextAt?: number;
    readonly thinkingMs: number;
    readonly modelMs: number;
  }[] = [];
  const timed = <E, R>(stream: Stream.Stream<SilanModelStreamEvent, E, R>) => {
    if (!measureLatency) return stream;
    const startedAt = performance.now();
    let firstOutputAt: number | undefined;
    let firstTextAt: number | undefined;
    return stream.pipe(
      Stream.tap((event) =>
        Effect.sync(() => {
          if (
            firstOutputAt === undefined &&
            (event.type === "textDelta" ||
              event.type === "toolCallDelta" ||
              event.type === "toolCallCompleted")
          )
            firstOutputAt = performance.now();
          if (firstTextAt === undefined && event.type === "textDelta" && event.text.length > 0)
            firstTextAt = performance.now();
        }),
      ),
      Stream.onExit(() =>
        Effect.sync(() => {
          const endedAt = performance.now();
          callLatency.push({
            startedAt,
            ...(firstTextAt === undefined ? {} : { firstTextAt }),
            thinkingMs: (firstOutputAt ?? endedAt) - startedAt,
            modelMs: endedAt - startedAt,
          });
        }),
      ),
    );
  };
  if (mode === "bare") {
    const binding = yield* wrap ? wrap(driver.binding) : driver.binding;
    const messages: SilanModelMessage[] = [];
    return yield* Effect.forEach(fixture.turns, (input) =>
      Effect.gen(function* () {
        if (input.newConversation) messages.length = 0;
        messages.push({ role: "user", content: input.text });
        const request: SilanModelRequest = {
          selection: binding.selection,
          messages: [...messages],
          ...(binding.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: binding.reasoningEffort }),
          maxTokens: silanOutputBudget(
            fixture.contextWindowTokens ?? binding.contextWindowTokens,
            binding.maxOutputTokens,
          ),
        };
        const result = yield* Stream.runCollect(timed(binding.stream(request))).pipe(Effect.result);
        const events = Result.isSuccess(result) ? result.success : [];
        const text = events
          .flatMap((event) => (event.type === "textDelta" ? [event.text] : []))
          .join("");
        const completed = events.findLast(
          (event): event is Extract<SilanModelStreamEvent, { type: "completed" }> =>
            event.type === "completed",
        );
        if (Result.isSuccess(result)) messages.push({ role: "assistant", content: text });
        const last = callLatency.at(-1);
        return {
          text: input.text,
          reply: text,
          modelErrors: Result.isFailure(result) ? [modelDiagnostic(result.failure)] : [],
          ...(completed?.usage === undefined
            ? {}
            : { usage: { modelCalls: 1, ...completed.usage } }),
          ...(last === undefined
            ? {}
            : {
                latency: {
                  thinkingMs: last.thinkingMs,
                  modelMs: last.modelMs,
                  ...(last.firstTextAt === undefined
                    ? {}
                    : { firstTextMs: last.firstTextAt - last.startedAt }),
                },
              }),
          toolCalls: events.filter((event) => event.type === "toolCallCompleted").length,
          checks: [
            {
              check: "completed reply",
              pass: text.trim() !== "" && events.some((event) => event.type === "completed"),
            },
          ],
        };
      }),
    );
  }

  const requests: SilanModelRequest[] = [];
  const roundTelemetry: RoundTelemetry[] = [];
  const modelErrors: ReturnType<typeof modelDiagnostic>[] = [];
  let probes: SilanModelToolCall[] = [];
  let probeRepeat = 0;
  let repeatCalls: readonly SilanModelToolCall[] = [];
  let beforeModel: ((request: SilanModelRequest) => Effect.Effect<void>) | undefined;
  let onTextDelta: ((delta: string) => Effect.Effect<void>) | undefined;
  const capturedModel = Layer.succeed(SilanModelDriver, {
    binding: (wrap ? wrap(driver.binding) : driver.binding).pipe(
      Effect.map((binding) => {
        return {
          ...binding,
          ...(fixture.contextWindowTokens !== undefined
            ? {
                contextWindowTokens: fixture.contextWindowTokens,
                resolveContextWindow: () => ({
                  contextWindowTokens: fixture.contextWindowTokens!,
                  ...(binding.maxOutputTokens === undefined
                    ? {}
                    : { maxOutputTokens: binding.maxOutputTokens }),
                  source: "explicit" as const,
                }),
              }
            : {}),
          stream: (request: SilanModelRequest, signal?: AbortSignal) => {
            const effectiveRequest: SilanModelRequest =
              request.reasoningEffort === undefined && binding.reasoningEffort !== undefined
                ? { ...request, reasoningEffort: binding.reasoningEffort }
                : request;
            requests.push({
              ...effectiveRequest,
              messages: effectiveRequest.messages.map((message) =>
                message.role === "assistant" && message.toolCalls
                  ? {
                      ...message,
                      toolCalls: message.toolCalls.map(
                        ({ extraContent: _extraContent, ...call }) => call,
                      ),
                    }
                  : message,
              ),
            });
            if (!effectiveRequest.tools || (probes.length === 0 && probeRepeat === 0)) {
              const roundIndexes = new Set<number>();
              const roundArgBytes = new Map<number, number>();
              const roundToolNames = new Set<string>();
              let roundCompletedCalls = 0;
              let roundMinCalls = 0;
              let roundMaxArgBytes = 0;
              const stream = timed(binding.stream(effectiveRequest, signal)).pipe(
                Stream.tap((event) =>
                  Effect.suspend(() => {
                    if (event.type === "textDelta" && onTextDelta) {
                      return onTextDelta(event.text);
                    }
                    return Effect.sync(() => {
                      if (event.type === "toolCallDelta") {
                        roundIndexes.add(event.index);
                        roundToolNames.add(event.toolName);
                        const next =
                          (roundArgBytes.get(event.index) ?? 0) +
                          utf8.encode(event.argumentsDelta).byteLength;
                        roundArgBytes.set(event.index, next);
                        if (next > roundMaxArgBytes) roundMaxArgBytes = next;
                      } else if (event.type === "toolCallCompleted") {
                        roundIndexes.add(event.index);
                        roundToolNames.add(event.toolName);
                        roundCompletedCalls += 1;
                        const size = utf8.encode(encodeArguments(event.arguments)).byteLength;
                        if (size > roundMaxArgBytes) roundMaxArgBytes = size;
                      }
                    });
                  }),
                ),
                Stream.tapError((error) =>
                  Effect.sync(() => {
                    if (error.reason === "protocolError" && typeof error.toolIndex === "number") {
                      roundMinCalls = Math.max(roundMinCalls, error.toolIndex + 1);
                    }
                    modelErrors.push(modelDiagnostic(error));
                  }),
                ),
                Stream.onExit(() =>
                  Effect.sync(() => {
                    const callsInRound = Math.max(
                      roundIndexes.size,
                      roundCompletedCalls,
                      roundMinCalls,
                    );
                    if (callsInRound > 0 || roundMaxArgBytes > 0) {
                      roundTelemetry.push({
                        callsInRound,
                        maxArgBytes: roundMaxArgBytes,
                        toolNames: [...roundToolNames],
                      });
                    }
                  }),
                ),
              );
              return beforeModel
                ? Stream.unwrap(beforeModel(effectiveRequest).pipe(Effect.as(stream)))
                : stream;
            }
            const calls = probes.length > 0 ? probes : repeatCalls;
            probes = [];
            probeRepeat = Math.max(0, probeRepeat - 1);
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: binding.selection.model },
              ...calls.map((call) => ({ ...call, type: "toolCallCompleted" as const })),
              { type: "completed", finishReason: "tool_calls" },
            ]);
          },
        };
      }),
    ),
  });
  let days = 0;
  const clock = yield* Clock.clockWith(Effect.succeed);
  const offset = () => days * 86_400_000;
  // Fixed base instant plus a per-call tick: replay runs must see identical
  // timestamps so epoch-guarded writes (checkpoints, rule expiry) behave the
  // same. Wall-clock reads would drift between record and replay.
  let tick = 0;
  const millis = () => 1_700_000_000_000 + offset() + tick++;
  const nanos = () => (BigInt(1_700_000_000_000) + BigInt(offset()) + BigInt(tick++)) * 1_000_000n;
  return yield* Effect.gen(function* () {
    const auth = yield* AuthSessionRepository;
    const service = yield* SilanService;
    const runtime = yield* SilanRuntime;
    const memoryStore = yield* SilanMemoryStore;
    const memoryTemporal = yield* SilanMemoryTemporal;
    const workSeeder = Option.getOrUndefined(yield* Effect.serviceOption(WorkFixtureSeeder));
    const now = yield* DateTime.now;
    yield* auth.create({
      ...owner,
      scopes: [...owner.scopes],
      issuedAt: now,
      expiresAt: DateTime.add(now, { days: 90 }),
      client: {
        label: null,
        ipAddress: null,
        userAgent: null,
        deviceType: "desktop",
        os: null,
        browser: null,
      },
    });
    let seededSpaceId: SilanSpaceId | undefined;
    if (fixture.space) {
      const createdSpace = yield* service.mutateSpace(owner, {
        commandId: CommandId.make("seed-space"),
        change: {
          action: "create",
          spaceId: SilanSpaceId.make("eval-space"),
          title: fixture.space.title,
          goal: fixture.space.goal,
        },
      });
      seededSpaceId = createdSpace.space.id;
      if (fixture.spaceMount) {
        yield* service.mutateSpaceMount(owner, {
          commandId: CommandId.make("seed-space-mount"),
          change: {
            action: "attachProject",
            spaceId: seededSpaceId,
            projectId: ProjectId.make(fixture.spaceMount.projectId),
            ...(fixture.spaceMount.label === undefined ? {} : { label: fixture.spaceMount.label }),
          },
        });
      }
    }
    const seededCredentialIds: string[] = [];
    for (const [credIndex, seedCred] of (fixture.seedCredentials ?? []).entries()) {
      const created = yield* service.createCredential(owner, {
        name: seedCred.name,
        slug: seedCred.slug,
        spaceId: seedCred.scope === "global" ? null : (seededSpaceId ?? null),
        serviceKind: seedCred.serviceKind,
        envVarName: seedCred.envVarName,
        source: { kind: "local", value: fakeEvalSecret(credIndex) },
        ...(seedCred.allowedTargets === undefined
          ? {}
          : { allowedTargets: [...seedCred.allowedTargets] }),
      });
      seededCredentialIds.push(created.credential.id);
    }
    const seededBotsByName = new Map<string, SilanBotId>();
    for (const [botIndex, seedBot] of (fixture.seedBots ?? []).entries()) {
      const { bot } = yield* service.mutateBot(owner, {
        commandId: CommandId.make(`seed-bot-${botIndex}`),
        change: {
          action: "create",
          name: seedBot.name,
          summary: seedBot.summary,
          defaultRunner: { kind: "silanModel" },
        },
      });
      seededBotsByName.set(seedBot.name, bot.id);
      if (seededSpaceId !== undefined) {
        const role = seedBot.role ?? "reviewer";
        yield* service.setSpaceGovernance(owner, {
          commandId: CommandId.make(`seed-bot-gov-${botIndex}`),
          spaceId: seededSpaceId,
          memberships: [
            {
              operation: "upsert",
              botId: bot.id,
              role,
              access: role === "member" ? "workspaceWrite" : "readOnly",
            },
          ],
        });
      }
    }
    for (const [noteIndex, seedNote] of (fixture.seedNotes ?? []).entries()) {
      const lines = seedNote.text.split("\n").filter((line) => line.length > 0);
      yield* service.mutateNotes(owner, {
        commandId: CommandId.make(`seed-note-${noteIndex}`),
        mutations: [
          {
            action: "create",
            objectId: SilanWorkObjectId.make(`eval-seed-note-${noteIndex}`),
            ...(seededSpaceId === undefined ? {} : { spaceId: seededSpaceId }),
            title: seedNote.title,
            blocks: lines.map((line, lineIndex) => ({
              action: "put" as const,
              block: {
                id: `seed-note-${noteIndex}-block-${lineIndex}`,
                parent_id: null,
                order: lineIndex + 1,
                kind: "text" as const,
                content: [{ text: line }],
              },
            })),
          },
        ],
      });
    }
    let seededMemories = false;
    let seededWork = false;
    let conversation: SilanConversation | undefined;
    let previous: TurnResult | undefined;
    if (fixture.mcpFixture) {
      const { servers } = yield* service.configureMcp(owner, {
        action: "add",
        name: "Mail",
        transport: { kind: "http", url: "http://fixture.test/mcp" },
      });
      const entry = servers[0]!;
      yield* service.configureMcp(owner, {
        action: "setTool",
        serverId: entry.id,
        tool: "send",
        enabled: true,
        category: "write",
      });
    }
    const replies = [];
    for (const [index, input] of fixture.turns.entries()) {
      days += input.advanceDays ?? 0;
      if (!conversation || input.newConversation) {
        const spaceId = input.outsideSpace ? undefined : seededSpaceId;
        ({ conversation } = yield* service.createConversation(owner, {
          commandId: CommandId.make(`new-${index}`),
          ...(spaceId === undefined ? {} : { spaceId }),
        }));
      }
      if (!seededMemories && fixture.seedMemories?.length) {
        seededMemories = true;
        const memOwner = { environmentId, ownerScope: conversation.ownerScope };
        const nowIso = DateTime.formatIso(now);
        for (const seedMemory of fixture.seedMemories) {
          const entry = yield* memoryStore.record(memOwner, {
            scope:
              seededSpaceId === undefined
                ? { kind: "global" }
                : { kind: "space", spaceId: seededSpaceId },
            kind: seedMemory.kind ?? "fact",
            origin: "userStated",
            author: { kind: "silan" },
            summary: seedMemory.summary,
            body: seedMemory.body,
            now: nowIso,
          });
          if (seedMemory.temporal) {
            const t = seedMemory.temporal;
            const dueAt =
              t.dueInDays !== undefined
                ? IsoDateTime.make(DateTime.formatIso(DateTime.add(now, { days: t.dueInDays })))
                : null;
            const startAt =
              t.startInDays !== undefined
                ? IsoDateTime.make(DateTime.formatIso(DateTime.add(now, { days: t.startInDays })))
                : null;
            const remindAt =
              t.remindInDays !== undefined
                ? IsoDateTime.make(DateTime.formatIso(DateTime.add(now, { days: t.remindInDays })))
                : null;
            yield* memoryTemporal.setTemporal(memOwner, {
              memoryId: entry.id,
              temporal: {
                ...(t.timeStatus !== undefined ? { timeStatus: t.timeStatus } : {}),
                startAt,
                dueAt,
                timezone: "UTC",
                ...(t.fuzzyWhen !== undefined ? { fuzzyWhen: t.fuzzyWhen } : {}),
                ...(t.nextStep !== undefined ? { nextStep: t.nextStep } : {}),
                remindAt,
              },
              now: nowIso,
            });
          }
        }
      }
      const conversationId = conversation.id;
      if (input.panel === "adoptMemory") {
        const memOwner = { environmentId, ownerScope: conversation.ownerScope };
        const { entries } = yield* memoryStore.list(memOwner, {
          statuses: ["candidate"],
          limit: 20,
        });
        const candidate = entries[0];
        if (candidate) {
          yield* memoryStore.confirm(memOwner, {
            memoryId: candidate.id,
            expectedRevision: candidate.revision,
          });
        }
      } else if (input.panel) {
        const memOwner = { environmentId, ownerScope: conversation.ownerScope };
        const { entries } = yield* memoryStore.list(memOwner, {
          kinds: ["preference", "workingRule"],
          limit: 100,
        });
        const entry = entries.find((item) =>
          input.panel === "adoptUnderstanding"
            ? item.status === "candidate"
            : item.status === "active" &&
              item.scope.kind === "global" &&
              item.ruleKey !== undefined,
        );
        if (entry) {
          const target = {
            memoryId: entry.id,
            expectedRevision: entry.revision,
          };
          yield* service.mutateMemoryEntry(owner, {
            commandId: CommandId.make(`panel-${index}`),
            change:
              input.panel === "adoptUnderstanding"
                ? { ...target, action: "confirm" }
                : { ...target, action: "block" },
          });
        }
      }
      if (input.probe === "listUnderstanding") {
        probes = [
          {
            index: 0,
            toolCallId: "probe-eligible-understanding",
            toolName: "searchMemory",
            arguments: { query: input.text.slice(0, 80) || "memory" },
          },
        ];
      }
      const note = input.note;
      const objectId = SilanWorkObjectId.make(`eval-note-${index}`);
      if (note) {
        const blocks = note.blocks?.length
          ? note.blocks.map((text, blockIndex) => ({
              action: "put" as const,
              block: {
                id: `fixture-block-${blockIndex}`,
                parent_id: null,
                order: blockIndex + 1,
                kind: "text" as const,
                content: [{ text }],
              },
            }))
          : [
              {
                action: "put" as const,
                block: {
                  id: "fixture-opening",
                  parent_id: null,
                  order: 1,
                  kind: "text" as const,
                  content: [{ text: note.text }],
                },
              },
            ];
        yield* service.mutateNotes(owner, {
          commandId: CommandId.make(`note-${index}`),
          mutations: [
            {
              action: "create",
              objectId,
              title: note.title,
              blocks,
            },
          ],
        });
      }
      const concurrentEdit = note?.concurrentEdit;
      const concurrentBlockEdit = note?.concurrentBlockEdit;
      if (concurrentEdit || concurrentBlockEdit) {
        beforeModel = (request) => {
          const latest = request.messages.at(-1);
          if (
            latest?.role !== "tool" ||
            !latest.content.includes('"markdown"') ||
            !latest.content.includes(JSON.stringify(objectId))
          )
            return Effect.void;
          beforeModel = undefined;
          if (concurrentBlockEdit) {
            return service
              .updateNoteBlocks(owner, {
                commandId: CommandId.make(`note-edit-${index}`),
                objectId,
                expectedRevision: SilanRevision.make(1),
                blocks: [
                  {
                    blockId: SilanNoteBlockId.make(
                      `fixture-block-${concurrentBlockEdit.blockIndex}`,
                    ),
                    text: concurrentBlockEdit.text,
                  },
                ],
              })
              .pipe(Effect.orDie, Effect.asVoid);
          }
          return service
            .createNoteBlock(owner, {
              commandId: CommandId.make(`note-edit-${index}`),
              objectId,
              expectedRevision: SilanRevision.make(1),
              text: concurrentEdit!,
            })
            .pipe(Effect.orDie, Effect.asVoid);
        };
      }
      const start = requests.length;
      const telemetryStart = roundTelemetry.length;
      const errorStart = modelErrors.length;
      const latencyStart = callLatency.length;
      probeRepeat = input.probeCalls?.times ?? 0;
      repeatCalls = input.probeCalls?.calls ?? [];
      const steer = input.steer;
      if (steer) {
        beforeModel = () => {
          if (requests.length - start !== steer.afterCall) return Effect.void;
          beforeModel = undefined;
          return service.getConversation(owner, { conversationId }).pipe(
            Effect.flatMap(({ conversation: current }) =>
              service.appendUserMessage(owner, {
                commandId: CommandId.make(`steer-${index}`),
                conversationId,
                expectedRevision: current.revision,
                content: steer.text,
                runRequest: { materials: [] },
              }),
            ),
            Effect.orDie,
            Effect.asVoid,
          );
        };
      }
      let reply: TurnResult["reply"];
      let consolidation: TurnResult["consolidation"];
      if (input.consolidate) {
        const consolidated = yield* service
          .runMemoryConsolidation(owner, {
            commandId: CommandId.make(`consolidate-${index}`),
            mode: "llm",
            ...(seededSpaceId === undefined
              ? {}
              : { scope: { kind: "space" as const, spaceId: seededSpaceId } }),
          })
          .pipe(Effect.result);
        consolidation = Result.isSuccess(consolidated)
          ? {
              status: consolidated.success.batch.status,
              summary: consolidated.success.batch.summary,
              operations: consolidated.success.batch.operations.map((op) => ({
                op: op.op,
                ...("memoryId" in op ? { memoryId: op.memoryId } : {}),
                ...("sourceIds" in op ? { sourceIds: op.sourceIds } : {}),
                ...("keepId" in op ? { keepId: op.keepId } : {}),
              })),
            }
          : {
              error: consolidated.failure._tag,
              detail: consolidated.failure.message,
            };
      } else {
        const appended = yield* service.appendUserMessage(
          owner,
          input.continuePreviousRun && previous?.reply?.id
            ? {
                commandId: CommandId.make(`turn-${index}`),
                conversationId,
                expectedRevision: conversation.revision,
                continueFromRunId: previous.reply.id,
              }
            : {
                commandId: CommandId.make(`turn-${index}`),
                conversationId,
                expectedRevision: conversation.revision,
                content: input.text,
                ...(input.mentionBotName !== undefined && seededBotsByName.has(input.mentionBotName)
                  ? { botMentions: [seededBotsByName.get(input.mentionBotName)!] }
                  : {}),
                runRequest: { materials: input.materials ?? [] },
                ...(note ? { noteReference: { kind: "note" as const, objectId } } : {}),
              },
        );
        if (workSeeder && !seededWork && appended.runId !== undefined) {
          seededWork = true;
          yield* workSeeder.seed(conversation, appended.runId);
        }
        const stopAt = input.stop?.beforeModelCall;
        const stopAfterChars = input.stop?.afterTextChars;
        const runId = appended.runId;
        if (stopAt !== undefined && runId !== undefined) {
          beforeModel = () => {
            if (requests.length - start !== stopAt) return Effect.void;
            beforeModel = undefined;
            return service
              .stopRun(owner, {
                commandId: CommandId.make(`stop-${index}`),
                conversationId,
                runId,
              })
              .pipe(Effect.orDie, Effect.asVoid);
          };
        } else if (stopAfterChars !== undefined && runId !== undefined) {
          let seenChars = 0;
          onTextDelta = (delta) => {
            if (seenChars >= stopAfterChars) {
              onTextDelta = undefined;
              return service
                .stopRun(owner, {
                  commandId: CommandId.make(`stop-${index}`),
                  conversationId,
                  runId,
                })
                .pipe(Effect.orDie, Effect.asVoid);
            }
            seenChars += delta.length;
            return Effect.void;
          };
        }
        yield* runtime.drain("foreground");
        beforeModel = undefined;
        onTextDelta = undefined;
        if (!input.deferMerge) yield* runtime.drain("summary");
        const detail = yield* service.getConversation(owner, { conversationId, includeRuns: true });
        conversation = detail.conversation;
        reply = detail.runs?.find(({ id }) => id === appended.runId);
      }
      const noteWrites = [
        ...new Set(
          (reply?.activity ?? []).flatMap((entry) =>
            entry.kind === "note" ? [entry.objectId] : [],
          ),
        ),
      ];
      const writtenNotes = yield* Effect.forEach(noteWrites, (writtenId) =>
        service.exportNoteMarkdown(owner, { objectId: writtenId }).pipe(Effect.result),
      ).pipe(
        Effect.map((exports) =>
          exports.flatMap((exported) => (Result.isSuccess(exported) ? [exported.success] : [])),
        ),
      );
      const turnTelemetry = roundTelemetry.slice(telemetryStart);
      const memOwner = { environmentId, ownerScope: conversation.ownerScope };
      const allListed = yield* memoryStore.list(memOwner, {
        limit: 100,
        includeSuperseded: true,
      });
      const memoryTransitions = yield* memoryStore.listTransitions(memOwner);
      const suppressions = yield* memoryStore.listSuppressions(memOwner, { mode: "block" });
      const memoryEntries = allListed.entries.map(
        ({
          id,
          scope,
          status,
          kind,
          summary,
          body,
          origin,
          confirmed,
          evidenceQuote,
          reference,
        }) => ({
          id,
          scope,
          status,
          kind,
          summary,
          body,
          origin,
          confirmed,
          ...(evidenceQuote === null ? {} : { evidenceQuote }),
          ...(reference === null ? {} : { reference }),
        }),
      );
      const workingRuleKeySet = new Set<string>(silanWorkingRuleKeys);
      const isWorkingRuleKey = (key: string): key is SilanWorkingRuleKey =>
        workingRuleKeySet.has(key);
      const blockedRules = suppressions.flatMap((s) =>
        isWorkingRuleKey(s.ruleKey) &&
        (s.scopeKind === "global" ||
          (s.scopeKind === "conversation" && s.scopeId === conversationId))
          ? [s.ruleKey]
          : [],
      );
      const understandings: TurnResult["understandings"] = allListed.entries
        .filter(
          (entry) =>
            (entry.kind === "preference" || entry.kind === "workingRule") &&
            (entry.scope.kind !== "conversation" || entry.scope.conversationId === conversationId),
        )
        .map((entry) => {
          const firstSupport = entry.supportingSources?.[0];
          return {
            id: SilanUnderstandingId.make(entry.id),
            origin:
              entry.origin === "thirdPartyClaim"
                ? "thirdPartyClaim"
                : entry.origin === "userStated"
                  ? "userStated"
                  : "silanInferred",
            status: entry.status === "invalidated" ? "retracted" : entry.status,
            supersededBy: entry.supersededBy ? SilanUnderstandingId.make(entry.supersededBy) : null,
            text: entry.body,
            scope: entry.scope.kind === "conversation" ? "conversation" : "owner",
            confirmed: entry.confirmed,
            ...(entry.ruleKey ? { ruleKey: entry.ruleKey } : {}),
            ...(entry.ruleValue ? { ruleValue: entry.ruleValue } : {}),
            ...(entry.expiresAt ? { expiresAt: entry.expiresAt } : {}),
            ...(firstSupport
              ? {
                  supportingSource: {
                    experienceId: SilanExperienceId.make(firstSupport.id),
                    experienceRevision: firstSupport.revision,
                  },
                }
              : {}),
            ...(entry.contextUse ? { contextUse: entry.contextUse } : {}),
            ...(entry.inferenceCategory ? { inferenceCategory: entry.inferenceCategory } : {}),
          };
        });
      const memories: TurnResult["memories"] = allListed.entries
        .filter((entry) => entry.kind !== "workingRule" && entry.kind !== "preference")
        .map((entry) => ({
          id: entry.id,
          kind:
            entry.kind === "commemorative"
              ? "commemorative"
              : entry.kind === "witness"
                ? "witness"
                : "practical",
          origin: entry.origin === "userStated" ? "userStated" : "silanInferred",
          status:
            entry.status === "retracted" || entry.status === "invalidated"
              ? "superseded"
              : entry.status,
          reference:
            entry.reference && entry.reference.kind !== "note"
              ? {
                  kind: entry.reference.kind,
                  id: entry.reference.id as never,
                  revision: entry.reference.revision,
                }
              : null,
        }));
      const agendaResult = yield* service.listAgenda(owner, {});
      const result: TurnResult = {
        conversation,
        reply,
        understandings,
        blockedRules,
        memories,
        memoryEntries,
        memoryTransitions,
        agendaItems: agendaResult.items,
        ...(seededCredentialIds.length === 0 ? {} : { seededCredentialIds }),
        ...(consolidation === undefined ? {} : { consolidation }),
        matters: [],
        workCount: (yield* service.listWork(owner, { conversationId })).works.length,
        requests: requests.slice(start),
        ...(turnTelemetry.length === 0 ? {} : { roundTelemetry: turnTelemetry }),
        writtenNotes,
        ...(note ? { note: yield* service.exportNoteMarkdown(owner, { objectId }) } : {}),
      };
      const slice = callLatency.slice(latencyStart);
      const firstText = slice.find((call) => call.firstTextAt !== undefined);
      replies.push({
        text: input.text,
        reply: result.reply?.text ?? "",
        modelErrors: modelErrors.slice(errorStart),
        result,
        diagnostics: computeTurnDiagnostics(result),
        ...(slice.length === 0
          ? {}
          : {
              latency: {
                thinkingMs: slice.reduce((sum, call) => sum + call.thinkingMs, 0),
                modelMs: slice.reduce((sum, call) => sum + call.modelMs, 0),
                ...(firstText === undefined
                  ? {}
                  : { firstTextMs: firstText.firstTextAt! - slice[0]!.startedAt }),
              },
            }),
        checks: scoreTurn(input, result, previous),
      });
      previous = result;
    }
    return replies;
  }).pipe(
    Effect.provide(
      Silan.layerServices.pipe(
        Layer.provide(capturedModel),
        Layer.provideMerge(
          fixture.workFixture ? workFixtureLayer(fixture.workFixture) : Layer.empty,
        ),
        Layer.provide(
          fixture.spaceMount
            ? Layer.merge(
                makeMountProjectLayer(fixture.spaceMount),
                makeMountGitLayer(fixture.spaceMount),
              )
            : Layer.empty,
        ),
        Layer.provideMerge(ServerSecretStore.layer),
        Layer.provide(
          Layer.mock(ProviderAdapterRegistryV2)({
            list: () => Effect.succeed([ProviderInstanceId.make("codex")]),
            get: () => Effect.succeed({ driver: "codex" } as never),
          }),
        ),
        Layer.provideMerge(fixture.mcpFixture ? mcpFixtureLayer : Layer.empty),
        Layer.provideMerge(
          fixture.webSearchFixture
            ? Layer.succeed(
                SilanWebSearchFetcher,
                async () =>
                  new Response(
                    JSON.stringify({
                      results: fixture.webSearchFixture!.map((item) => ({
                        title: item.title,
                        url: item.url,
                        content: item.snippet,
                        ...(item.publishedAt === undefined
                          ? {}
                          : { published_date: item.publishedAt }),
                      })),
                    }),
                    { status: 200, headers: { "content-type": "application/json" } },
                  ),
              )
            : Layer.empty,
        ),
        Layer.provideMerge(layerMemory),
        // Seed before NodeCrypto so this supplies SecureRandom while NodeCrypto
        // fills the remaining crypto services.
        Layer.provide(Layer.succeed(SecureRandom.SecureRandom, seededRandom())),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(
          Layer.succeed(ServerEnvironmentIdentity, {
            getEnvironmentId: Effect.succeed(environmentId),
          }),
        ),
        Layer.provide(ServerConfig.layerTest("/", { prefix: "t3-silan-eval-" })),
      ),
    ),
    Effect.provideService(Clock.Clock, {
      sleep: clock.sleep.bind(clock),
      monotonicTimeNanosUnsafe: clock.monotonicTimeNanosUnsafe.bind(clock),
      monotonicTimeNanos: clock.monotonicTimeNanos,
      currentTimeMillisUnsafe: millis,
      currentTimeMillis: Effect.sync(millis),
      currentTimeNanosUnsafe: nanos,
      currentTimeNanos: Effect.sync(nanos),
    }),
  );
});
