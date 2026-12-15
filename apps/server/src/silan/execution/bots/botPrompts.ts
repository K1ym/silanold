import { CommandId, type ProviderInstanceId, type ThreadId } from "@t3tools/contracts";
import {
  SilanAppendBotSkillNoteResult,
  type SilanAppendBotSkillNoteInput,
  type SilanBot,
  type SilanBotDecision,
  type SilanBotId,
  type SilanBotProjectMembership,
  type SilanBotRunner,
  type SilanBotSpaceMembership,
} from "@t3tools/contracts/silan/bots";
import {
  SilanRevision,
  SilanWorkObjectId,
  type SilanConversationId,
  type SilanScopeId,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  type AvailableBotContext,
  type CurrentGroupContext,
  type SilanNowSurfaceAttentionItem,
  type SilanNowSurfaceContext,
  type SilanNowSurfaceRecentDecision,
  formatSilanLocalTimeOfDay,
  utf8Prefix,
} from "../../context/SilanContext.ts";
import type { SilanOwner } from "../../foundation/SilanStore.ts";
import { entrySpaceId, type SilanMemoryAccessLogInput } from "../../memory/SilanMemoryStore.ts";
import { loadLiveNoteSections } from "../../memory/store/noteSections.ts";
import { evaluateOrgChain } from "../SilanBotGovernance.ts";
import {
  BOT_GRANT_INLINE_MAX_CHARS,
  formatBotGuidancePrompt,
  type BotPromptDisclosureSlice,
} from "./botPromptFormatting.ts";
import { decodeRunnerOverrideColumns, type SilanBotShared } from "./botRunners.ts";
import {
  decodeBot,
  decodeDecision,
  decodeGroup,
  decodeMembership,
  decodeSpaceMembership,
  decodeWork,
  fail,
  sqlFailed,
  type Authorize,
  type SilanBotDeps,
  type StoredRunnerOverrideRow,
} from "./botShared.ts";

export { formatBotGuidancePrompt, type BotPromptDisclosureSlice };

const BOT_SKILL_LESSON_MAX_CHARS = 200;

function normalizeBotSkillLesson(rawText: string): string | undefined {
  const singleLine = rawText
    .replace(/[\r\n\t]+/gu, " ")
    .replace(/\s{2,}/gu, " ")
    .trim()
    .replace(/^[-*•]\s+/u, "")
    .trim();
  if (singleLine.length === 0) return undefined;
  const chars = Array.from(singleLine);
  if (chars.length <= BOT_SKILL_LESSON_MAX_CHARS) return singleLine;
  return `${chars
    .slice(0, BOT_SKILL_LESSON_MAX_CHARS - 1)
    .join("")
    .trimEnd()}…`;
}

export interface SilanRecordBotSkillLessonResult {
  readonly botId: SilanBotId;
  readonly botName: string;
  readonly skillNoteId: SilanWorkObjectId;
  readonly lesson: string;
  readonly appended: boolean;
  readonly duplicate: boolean;
  readonly noteRevision: SilanRevision;
  readonly createdBlockIds: ReadonlyArray<string>;
}

const NOW_SURFACE_MAX_ATTENTION = 4;
const NOW_SURFACE_MAX_DECISIONS = 4;
const NOW_SURFACE_DECISION_WINDOW_MS = 30 * 60_000;

const appendSkillNoteReceiptCodec = Schema.fromJsonString(SilanAppendBotSkillNoteResult);

const parseIsoMs = (iso: string | null | undefined): number => {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
};

const formatRunnerActor = (instanceId: string): string => {
  const normalized = instanceId.startsWith("acpRegistry_")
    ? instanceId.slice("acpRegistry_".length)
    : instanceId;
  switch (normalized) {
    case "codex":
      return "Codex";
    case "claude":
    case "claudeAgent":
      return "Claude";
    case "cursor":
      return "Cursor";
    case "opencode":
      return "OpenCode";
    case "antigravity":
      return "Antigravity";
    case "grok":
      return "Grok";
    case "kiro":
      return "Kiro";
    case "pi":
      return "Pi";
    case "devReplay":
      return "Replay";
    default:
      return normalized.length > 0
        ? `${normalized[0]!.toUpperCase()}${normalized.slice(1)}`
        : instanceId;
  }
};

const decisionKindLabel = (kind: SilanBotDecision["kind"]) => {
  switch (kind) {
    case "command":
      return "命令审批" as const;
    case "fileChange":
      return "文件修改审批" as const;
    case "clarification":
      return "需要澄清" as const;
    case "boundary":
      return "越界确认" as const;
    case "delegation":
      return "委派确认" as const;
  }
};

export function makeBotPrompts(deps: SilanBotDeps, shared: SilanBotShared) {
  const { store, notes, sql, digest, encoder } = deps;

  const createLinkedNote = Effect.fn("SilanBotService.createLinkedNote")(function* (
    owner: SilanOwner,
    commandSeed: string,
    title: string,
    initialMarkdown?: string,
    spaceId?: SilanSpaceId | null,
  ) {
    const hash = yield* digest.digestHex(Digest.sha256, encoder.encode(commandSeed));
    const objectId = SilanWorkObjectId.make(`note_${hash.slice(0, 48)}`);
    const createCmd = CommandId.make(`silan-bot:note:create:${hash.slice(0, 32)}`);
    yield* notes
      .createPage(
        Effect.succeed(owner),
        {
          commandId: createCmd,
          objectId,
          title,
          ...(spaceId === undefined ? {} : { spaceId }),
        },
        "silan",
      )
      .pipe(Effect.mapError(() => fail("failed")));
    if (initialMarkdown && initialMarkdown.trim().length > 0) {
      const seedCmd = CommandId.make(`silan-bot:note:seed:${hash.slice(0, 32)}`);
      yield* notes
        .importMarkdown(
          Effect.succeed(owner),
          {
            commandId: seedCmd,
            objectId,
            expectedRevision: SilanRevision.make(1),
            markdown: initialMarkdown.trim(),
          },
          "silan",
        )
        .pipe(Effect.ignore);
    }
    return objectId;
  });

  const resolveExecutorSupportsMcp = Effect.fn("SilanBotService.resolveExecutorSupportsMcp")(
    function* (instanceId: ProviderInstanceId | undefined) {
      if (!instanceId || !deps.execution?.available.providerAdapters) return true;
      return yield* deps.execution.getProviderCapabilities(instanceId).pipe(
        Effect.map((caps) => caps.tools.supportsMcpTools),
        Effect.catchCause(() => Effect.succeed(true)),
      );
    },
  );

  const loadBotPromptDisclosure = Effect.fn("SilanBotService.loadBotPromptDisclosure")(function* (
    owner: SilanOwner,
    input: {
      readonly bot: Pick<SilanBot, "id" | "skillNoteId">;
      readonly spaceId?: SilanSpaceId | null | undefined;
      readonly workId?: SilanWorkId | null | undefined;
      readonly threadId?: ThreadId | null | undefined;
      readonly query?: string | undefined;
      readonly projectRulesNoteId?: SilanWorkObjectId | null | undefined;
    },
  ): Effect.fn.Return<BotPromptDisclosureSlice> {
    if (deps.unifiedMemory) {
      return yield* deps.unifiedMemory.loadBotDisclosureBundle(owner, {
        botId: input.bot.id,
        spaceId: input.spaceId ?? null,
        workId: input.workId ?? null,
        threadId: input.threadId ?? null,
        query: input.query,
        projectRulesNoteId: input.projectRulesNoteId ?? null,
      });
    }
    const [skillNoteSections, spaceRulesSections] = yield* Effect.all([
      input.bot.skillNoteId
        ? loadLiveNoteSections(sql, owner, {
            objectId: input.bot.skillNoteId,
            noteRole: "botSkill",
            botId: input.bot.id,
          })
        : Effect.succeed([]),
      input.projectRulesNoteId
        ? loadLiveNoteSections(sql, owner, {
            objectId: input.projectRulesNoteId,
            noteRole: "spaceRules",
            spaceId: input.spaceId ?? null,
          })
        : Effect.succeed([]),
    ]);
    return {
      pinnedRules: [],
      spaceMemories: [],
      botMemories: [],
      grantedMemories: [],
      skillNoteSections,
      spaceRulesSections,
    };
  });

  const recordPromptDisclosureAccesses = Effect.fn(
    "SilanBotService.recordPromptDisclosureAccesses",
  )(function* (
    owner: SilanOwner,
    disclosure: BotPromptDisclosureSlice,
    context: {
      readonly botId: SilanBotId;
      readonly spaceId: SilanSpaceId | null;
      readonly workId?: SilanWorkId | null | undefined;
      readonly threadId?: ThreadId | null | undefined;
      readonly conversationId?: SilanConversationId | null | undefined;
    },
  ) {
    if (!deps.unifiedMemory) return;
    const logs: SilanMemoryAccessLogInput[] = [];
    for (const entry of disclosure.pinnedRules) {
      logs.push({
        actorKind: "bot",
        botId: context.botId,
        conversationId: context.conversationId ?? null,
        workId: context.workId ?? null,
        threadId: context.threadId ?? null,
        memoryId: entry.id,
        memoryRevision: entry.revision,
        layer: "L0",
        accessKind: "injected",
        sourceSpaceId: entrySpaceId(entry.scope),
        targetSpaceId: context.spaceId,
      });
    }
    for (const { entry, grant } of disclosure.grantedMemories) {
      logs.push({
        actorKind: "bot",
        botId: context.botId,
        conversationId: context.conversationId ?? null,
        workId: context.workId ?? null,
        threadId: context.threadId ?? null,
        memoryId: entry.id,
        memoryRevision: entry.revision,
        layer: entry.body.length <= BOT_GRANT_INLINE_MAX_CHARS ? "L0" : "L1",
        accessKind: "injected",
        grantId: grant.grantId,
        sourceSpaceId: entrySpaceId(entry.scope),
        targetSpaceId: context.spaceId,
      });
    }
    for (const entry of [...disclosure.spaceMemories, ...disclosure.botMemories]) {
      logs.push({
        actorKind: "bot",
        botId: context.botId,
        conversationId: context.conversationId ?? null,
        workId: context.workId ?? null,
        threadId: context.threadId ?? null,
        memoryId: entry.id,
        memoryRevision: entry.revision,
        layer: "L1",
        accessKind: "injected",
        sourceSpaceId: entrySpaceId(entry.scope),
        targetSpaceId: context.spaceId,
      });
    }
    for (const section of [...disclosure.skillNoteSections, ...disclosure.spaceRulesSections]) {
      logs.push({
        actorKind: "bot",
        botId: context.botId,
        conversationId: context.conversationId ?? null,
        workId: context.workId ?? null,
        threadId: context.threadId ?? null,
        noteObjectId: section.objectId,
        noteSectionId: section.sectionId,
        layer: "L1",
        accessKind: "injected",
        sourceSpaceId: section.spaceId,
        targetSpaceId: context.spaceId,
      });
    }
    if (logs.length > 0) {
      yield* deps.unifiedMemory.recordAccesses(owner, logs);
    }
  });

  const appendBotSkillNote = Effect.fn("SilanBotService.appendBotSkillNote")(
    function* (
      authorize: Authorize,
      input: SilanAppendBotSkillNoteInput,
      notifyNoteChange: (result: {
        readonly environmentId: SilanOwner["environmentId"];
        readonly ownerScope: SilanScopeId;
        readonly sequence: number;
        readonly change: SilanAppendBotSkillNoteResult["noteChange"];
      }) => Effect.Effect<void>,
    ) {
      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "appendBotSkillNote",
        commandId: input.commandId,
        fingerprint: [
          input.botId,
          input.expectedNoteRevision,
          input.markdown,
          input.sourceThreadId ?? null,
        ],
        codec: appendSkillNoteReceiptCodec,
        revisionOf: ({ noteChange }) => noteChange.revision,
        mutate: Effect.fn("SilanBotService.appendBotSkillNote.apply")(function* (owner) {
          const botRow = yield* shared.readBotRow(owner, input.botId);
          if (!botRow) return yield* fail("notFound");
          const skillNoteId = botRow.bot.skillNoteId;
          if (skillNoteId === null) return yield* fail("noteNotFound");
          if (botRow.bot.lifecycle === "archived") return yield* fail("botNotActive");

          const noteCmd = CommandId.make(`silan-bot:skill-append:${input.commandId}`);
          const noteCommitted = yield* notes
            .importMarkdown(
              Effect.succeed(owner),
              {
                commandId: noteCmd,
                objectId: skillNoteId,
                expectedRevision: input.expectedNoteRevision,
                markdown: input.markdown,
              },
              "silan",
              {
                botId: botRow.bot.id,
                sourceThreadId: input.sourceThreadId,
              },
            )
            .pipe(
              Effect.mapError((error) =>
                error._tag === "SilanRevisionConflictError"
                  ? fail("revisionConflict")
                  : fail("noteNotFound"),
              ),
            );
          const noteChange = noteCommitted.result.changes[0];
          if (!noteChange) return yield* fail("failed");
          return {
            noteChange,
            createdBlockIds: [...(noteCommitted.result.createdBlockIds ?? [])],
          };
        }),
      });
      if (!committed.replayed) {
        yield* notifyNoteChange({
          environmentId: committed.result.receipt.environmentId,
          ownerScope: committed.result.receipt.targetScope,
          sequence: committed.sequence,
          change: committed.result.noteChange,
        });
      }
      return committed.result;
    },
    Effect.catchTags({ SqlError: sqlFailed }),
  );

  const recordBotSkillLesson = Effect.fn("SilanBotService.recordBotSkillLesson")(
    function* (
      authorize: Authorize,
      input: {
        readonly commandId: CommandId;
        readonly botId: SilanBotId;
        readonly lesson: string;
        readonly sourceThreadId?: ThreadId | undefined;
      },
      notifyNoteChange: (result: {
        readonly environmentId: SilanOwner["environmentId"];
        readonly ownerScope: SilanScopeId;
        readonly sequence: number;
        readonly change: SilanAppendBotSkillNoteResult["noteChange"];
      }) => Effect.Effect<void> = () => Effect.void,
    ) {
      const lesson = normalizeBotSkillLesson(input.lesson);
      if (!lesson) return yield* fail("invalidTransition");
      const owner = yield* authorize;
      const botRow = yield* shared.readBotRow(owner, input.botId);
      if (!botRow) return yield* fail("notFound");
      if (botRow.bot.lifecycle === "archived") return yield* fail("botNotActive");
      const skillNoteId = botRow.bot.skillNoteId;
      if (skillNoteId === null) return yield* fail("noteNotFound");

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const [noteObject, liveSections] = yield* Effect.all([
          notes.readObject(owner, skillNoteId).pipe(Effect.mapError(() => fail("noteNotFound"))),
          loadLiveNoteSections(sql, owner, {
            objectId: skillNoteId,
            noteRole: "botSkill",
            botId: botRow.bot.id,
          }),
        ]);
        if (noteObject.lifecycle !== "active") return yield* fail("noteNotFound");
        const existingLessons = new Set<string>();
        for (const section of liveSections) {
          for (const rawLine of section.markdown.split("\n")) {
            const normalizedLine = normalizeBotSkillLesson(rawLine);
            if (normalizedLine) existingLessons.add(normalizedLine);
          }
        }
        if (existingLessons.has(lesson)) {
          return {
            botId: botRow.bot.id,
            botName: botRow.bot.name,
            skillNoteId,
            lesson,
            appended: false,
            duplicate: true,
            noteRevision: noteObject.revision,
            createdBlockIds: [],
          } satisfies SilanRecordBotSkillLessonResult;
        }
        const appendCmd =
          attempt === 0 ? input.commandId : CommandId.make(`${input.commandId}:r${attempt}`);
        const appended = yield* appendBotSkillNote(
          Effect.succeed(owner),
          {
            commandId: appendCmd,
            botId: botRow.bot.id,
            expectedNoteRevision: noteObject.revision,
            markdown: `- ${lesson}`,
            ...(input.sourceThreadId === undefined ? {} : { sourceThreadId: input.sourceThreadId }),
          },
          notifyNoteChange,
        ).pipe(
          Effect.catchTags({
            SilanBotError: (err) =>
              err.reason === "revisionConflict" && attempt === 0
                ? Effect.undefined
                : Effect.fail(err),
          }),
        );
        if (appended !== undefined) {
          return {
            botId: botRow.bot.id,
            botName: botRow.bot.name,
            skillNoteId,
            lesson,
            appended: true,
            duplicate: false,
            noteRevision: appended.noteChange.revision,
            createdBlockIds: appended.createdBlockIds,
          } satisfies SilanRecordBotSkillLessonResult;
        }
      }
      return yield* fail("revisionConflict");
    },
    Effect.catchTags({ SqlError: sqlFailed }),
  );

  const listActiveForContext = Effect.fn("SilanBotService.listActiveForContext")(
    (
      owner: SilanOwner,
      currentSpaceId?: SilanSpaceId | null,
      conversationId?: SilanConversationId,
    ) =>
      store
        .readSnapshot(
          Effect.gen(function* () {
            const [activeRows, groupRows] = yield* Effect.all([
              sql<{ readonly json: string }>`
                SELECT bot_json AS json FROM silan_bots
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND lifecycle = 'active'
                ORDER BY sort_order ASC
              `,
              conversationId === undefined
                ? Effect.succeed([] as ReadonlyArray<{ readonly json: string }>)
                : sql<{ readonly json: string }>`
                    SELECT group_json AS json FROM silan_bot_groups
                    WHERE environment_id = ${owner.environmentId}
                      AND owner_scope = ${owner.ownerScope}
                      AND conversation_id = ${conversationId}
                      AND lifecycle = 'active'
                    LIMIT 1
                  `,
            ]);
            const group = groupRows[0] ? decodeGroup(groupRows[0].json) : undefined;
            if (activeRows.length === 0 && !group) {
              return {
                availableBots: [] as ReadonlyArray<AvailableBotContext>,
                currentGroup: undefined as CurrentGroupContext | undefined,
              };
            }
            const [botsMap, membershipRows, spaceMembershipRows, overrideRows] = yield* Effect.all([
              shared.readBotsMap(owner),
              activeRows.length === 0
                ? Effect.succeed([] as ReadonlyArray<{ readonly json: string }>)
                : sql<{ readonly json: string }>`
                    SELECT membership_json AS json FROM silan_bot_project_memberships
                    WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
                    ORDER BY project_id ASC
                  `,
              activeRows.length === 0
                ? Effect.succeed([] as ReadonlyArray<{ readonly json: string }>)
                : sql<{ readonly json: string }>`
                    SELECT membership_json AS json FROM silan_space_bot_memberships
                    WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
                    ORDER BY space_id ASC
                  `,
              activeRows.length === 0 || (conversationId === undefined && !group)
                ? Effect.succeed([] as ReadonlyArray<StoredRunnerOverrideRow>)
                : sql<StoredRunnerOverrideRow>`
                    SELECT scope_kind AS scopeKind, scope_id AS scopeId, bot_id AS botId,
                      instance_id AS instanceId, model, updated_at AS updatedAt
                    FROM silan_bot_runner_overrides
                    WHERE environment_id = ${owner.environmentId}
                      AND owner_scope = ${owner.ownerScope}
                      AND (
                        (scope_kind = 'conversation' AND scope_id = ${conversationId ?? ""})
                        ${group ? sql`OR (scope_kind = 'group' AND scope_id = ${group.id})` : sql``}
                      )
                  `,
            ]);
            const groupRunnerOverrides = new Map<SilanBotId, SilanBotRunner>();
            const convRunnerOverrides = new Map<SilanBotId, SilanBotRunner>();
            for (const row of overrideRows) {
              const runner = decodeRunnerOverrideColumns(String(row.instanceId), row.model);
              if (row.scopeKind === "group") groupRunnerOverrides.set(row.botId, runner);
              else convRunnerOverrides.set(row.botId, runner);
            }
            const membershipsByBot = new Map<SilanBotId, SilanBotProjectMembership[]>();
            for (const { json } of membershipRows) {
              const m = decodeMembership(json);
              const list = membershipsByBot.get(m.botId) ?? [];
              list.push(m);
              membershipsByBot.set(m.botId, list);
            }
            const spaceMembershipsByBot = new Map<SilanBotId, SilanBotSpaceMembership[]>();
            for (const { json } of spaceMembershipRows) {
              const m = decodeSpaceMembership(json);
              const list = spaceMembershipsByBot.get(m.botId) ?? [];
              list.push(m);
              spaceMembershipsByBot.set(m.botId, list);
            }
            const availableBots: AvailableBotContext[] = [];
            for (const { json } of activeRows) {
              const bot = decodeBot(json);
              if (bot.holds.length > 0 || !evaluateOrgChain(bot, botsMap).healthy) continue;
              if (
                bot.tenancy === "temporary" &&
                bot.spaceId !== undefined &&
                bot.spaceId !== null &&
                bot.spaceId !== (currentSpaceId ?? null)
              ) {
                continue;
              }
              const spacesForBot = (spaceMembershipsByBot.get(bot.id) ?? []).map(
                ({ spaceId, role, access }) => ({
                  spaceId,
                  role,
                  access,
                }),
              );
              const effectiveRunner =
                groupRunnerOverrides.get(bot.id) ??
                convRunnerOverrides.get(bot.id) ??
                bot.defaultRunner;
              availableBots.push({
                botId: bot.id,
                name: bot.name,
                summary: utf8Prefix(bot.summary, 160),
                tenancy: bot.tenancy,
                runner:
                  effectiveRunner.kind === "codingCli"
                    ? {
                        instanceId: String(effectiveRunner.instanceId),
                        model: effectiveRunner.model,
                      }
                    : {
                        instanceId: "silanModel",
                        model: effectiveRunner.model ?? "default",
                      },
                ...(bot.spaceId ? { spaceId: bot.spaceId } : {}),
                ...(spacesForBot.length > 0 ? { spaces: spacesForBot } : {}),
                projects: (membershipsByBot.get(bot.id) ?? []).map(
                  ({ projectId, role, access }) => ({
                    projectId,
                    role,
                    access,
                  }),
                ),
              });
              if (availableBots.length >= 16) break;
            }
            const currentGroup: CurrentGroupContext | undefined = group
              ? {
                  groupId: group.id,
                  title: group.title,
                  goal: group.goal,
                  lead:
                    group.lead.kind === "silan"
                      ? ({ kind: "silan" } as const)
                      : {
                          kind: "bot" as const,
                          botId: group.lead.botId,
                          name: botsMap.get(group.lead.botId)?.name ?? String(group.lead.botId),
                        },
                  members: group.members.map((member) => {
                    const bot = botsMap.get(member.botId);
                    return {
                      botId: member.botId,
                      name: bot?.name ?? String(member.botId),
                      role: member.role,
                      summary: bot ? utf8Prefix(bot.summary, 160) : "",
                    };
                  }),
                }
              : undefined;
            return { availableBots, currentGroup };
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const readNowSurface = Effect.fn("SilanBotService.readNowSurface")(
    (
      owner: SilanOwner,
      options: {
        readonly nowMs: number;
        readonly previousUserMessageAt?: string;
        readonly timeZone?: string;
        readonly uiLocale?: string;
      },
    ): Effect.Effect<SilanNowSurfaceContext | undefined> =>
      store
        .readSnapshot(
          Effect.gen(function* () {
            const minWindowMs = options.nowMs - NOW_SURFACE_DECISION_WINDOW_MS;
            const prevMsgMs = options.previousUserMessageAt
              ? parseIsoMs(options.previousUserMessageAt)
              : 0;
            const hasPrevMsg = prevMsgMs > 0;
            const inDecisionWindow = (iso: string | null | undefined): boolean => {
              const atMs = parseIsoMs(iso);
              if (atMs <= 0 || atMs > options.nowMs || atMs < minWindowMs) return false;
              return hasPrevMsg ? atMs > prevMsgMs : true;
            };

            const [botRows, decisionRows, workRows] = yield* Effect.all([
              sql<{ readonly json: string }>`
                SELECT bot_json AS json FROM silan_bots
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                ORDER BY sort_order ASC
              `,
              sql<{ readonly json: string }>`
                SELECT decision_json AS json FROM silan_bot_decisions
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND (verdict = 'pendingUser' OR verdict IN ('userApproved', 'userDenied'))
                ORDER BY created_at DESC LIMIT 32
              `,
              sql<{ readonly id: SilanWorkId; readonly json: string }>`
                SELECT id, work_json AS json FROM silan_work
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                ORDER BY rowid DESC LIMIT 64
              `,
            ]);

            const botsList = botRows.map(({ json }) => decodeBot(json));
            const botById = new Map<SilanBotId, SilanBot>(botsList.map((bot) => [bot.id, bot]));

            const workDelegations =
              workRows.length === 0
                ? new Map<SilanWorkId, NonNullable<SilanWork["delegation"]>>()
                : new Map(
                    (yield* sql<{ readonly workId: SilanWorkId; readonly json: string }>`
                      SELECT d.work_id AS workId, d.delegation_json AS json
                      FROM silan_work_delegations d
                      WHERE ${sql.in(
                        "d.work_id",
                        workRows.map(({ id }) => id),
                      )}
                        AND d.attempt = (
                          SELECT MAX(attempt) FROM silan_work_delegations WHERE work_id = d.work_id
                        )
                    `).map(({ workId, json }) => [
                      workId,
                      JSON.parse(json) as NonNullable<SilanWork["delegation"]>,
                    ]),
                  );

            const attentionCandidates: Array<{
              readonly recordedAtMs: number;
              readonly item: SilanNowSurfaceAttentionItem;
            }> = [];
            const decisionCandidates: Array<{
              readonly atMs: number;
              readonly item: SilanNowSurfaceRecentDecision;
            }> = [];
            const coveredWorkIds = new Set<SilanWorkId>();

            for (const { json } of decisionRows) {
              const decision = decodeDecision(json);
              const bot = botById.get(decision.botId);
              if (decision.verdict === "pendingUser") {
                if (decision.workId !== null) coveredWorkIds.add(decision.workId);
                attentionCandidates.push({
                  recordedAtMs: parseIsoMs(decision.createdAt),
                  item: {
                    kind: "botDecision",
                    decisionId: decision.id,
                    botId: decision.botId,
                    ...(bot?.name ? { botName: bot.name } : {}),
                    decisionKind: decisionKindLabel(decision.kind),
                    prompt: utf8Prefix(decision.prompt, 160),
                    ...(decision.reason ? { reason: utf8Prefix(decision.reason, 120) } : {}),
                  },
                });
              } else if (
                (decision.verdict === "userApproved" || decision.verdict === "userDenied") &&
                decision.decidedAt !== null &&
                inDecisionWindow(decision.decidedAt)
              ) {
                decisionCandidates.push({
                  atMs: parseIsoMs(decision.decidedAt),
                  item: {
                    kind: "botDecision",
                    outcome: decision.verdict === "userApproved" ? "已批准" : "已拒绝",
                    titleOrName: bot?.name
                      ? `${bot.name}：${utf8Prefix(decision.prompt, 64)}`
                      : utf8Prefix(decision.prompt, 80),
                    at: decision.decidedAt,
                  },
                });
              }
            }

            let permanent = 0;
            let temporary = 0;
            let proposed = 0;
            let paused = 0;
            for (const bot of botsList) {
              if (bot.lifecycle === "proposed") {
                proposed += 1;
                if (bot.proposal !== null) {
                  attentionCandidates.push({
                    recordedAtMs: parseIsoMs(bot.updatedAt),
                    item: {
                      kind: "botProposal",
                      botId: bot.id,
                      name: bot.name,
                      summary: utf8Prefix(bot.summary, 120),
                      tenancy: bot.tenancy === "temporary" ? "临时" : "常驻",
                      rationale: utf8Prefix(bot.proposal.rationale, 160),
                    },
                  });
                }
              } else if (bot.lifecycle === "paused") {
                paused += 1;
              } else if (bot.lifecycle === "active") {
                if (bot.tenancy === "temporary") temporary += 1;
                else permanent += 1;
              }

              if (bot.proposal !== null && bot.lifecycle !== "proposed") {
                const decidedAt = bot.proposal.decidedAt ?? bot.updatedAt;
                if (inDecisionWindow(decidedAt)) {
                  const rejected =
                    bot.proposal.decision === "rejected" ||
                    (bot.proposal.decision === undefined && bot.lifecycle === "archived");
                  decisionCandidates.push({
                    atMs: parseIsoMs(decidedAt),
                    item: {
                      kind: "botProposal",
                      outcome: rejected ? "已拒绝" : "已接受",
                      titleOrName: bot.name,
                      at: decidedAt,
                    },
                  });
                }
              }
            }

            for (const { id, json } of workRows) {
              const decoded = decodeWork(json);
              const delegation = workDelegations.get(id);
              const work: SilanWork = delegation ? { ...decoded, delegation } : decoded;
              const result = work.delegation?.result;
              const resultStatus =
                result?.status === "awaitingVerification" ? "executed" : result?.status;

              if (work.approval?.by === "user" && inDecisionWindow(work.approval.at)) {
                decisionCandidates.push({
                  atMs: parseIsoMs(work.approval.at),
                  item: {
                    kind: "work",
                    outcome: "已批准",
                    titleOrName: utf8Prefix(work.title, 120),
                    at: work.approval.at,
                  },
                });
              }
              if (
                work.status === "revoked" &&
                work.revokedAt !== undefined &&
                inDecisionWindow(work.revokedAt)
              ) {
                decisionCandidates.push({
                  atMs: parseIsoMs(work.revokedAt),
                  item: {
                    kind: "work",
                    outcome: "已撤销",
                    titleOrName: utf8Prefix(work.title, 120),
                    at: work.revokedAt,
                  },
                });
              }
              if (
                (resultStatus === "userAccepted" || resultStatus === "userRejected") &&
                result?.verification?.at !== undefined &&
                inDecisionWindow(result.verification.at)
              ) {
                decisionCandidates.push({
                  atMs: parseIsoMs(result.verification.at),
                  item: {
                    kind: "work",
                    outcome: resultStatus === "userAccepted" ? "已验收通过" : "已退回",
                    titleOrName: utf8Prefix(work.title, 120),
                    at: result.verification.at,
                  },
                });
              }

              if (coveredWorkIds.has(work.id) || work.status === "revoked") continue;
              const expired =
                work.status === "proposed" && parseIsoMs(work.expiresAt) <= options.nowMs;
              const approval = expired ? "expired" : work.status;
              const execution = work.delegation?.status;
              const bot = work.botId === undefined ? undefined : botById.get(work.botId);
              const runnerInstanceId =
                work.delegation?.instanceId ?? work.approval?.selectedInstanceId;
              const actorName =
                bot?.name ??
                (runnerInstanceId === undefined ? undefined : formatRunnerActor(runnerInstanceId));

              if (approval === "proposed") {
                attentionCandidates.push({
                  recordedAtMs: parseIsoMs(work.approval?.at ?? work.expiresAt),
                  item: {
                    kind: "work",
                    workId: work.id,
                    conversationId: work.conversationId,
                    title: utf8Prefix(work.title, 120),
                    state: "待审批",
                    ...(actorName ? { actorName } : {}),
                    ...(work.approval?.reason
                      ? { reason: utf8Prefix(work.approval.reason, 120) }
                      : {}),
                  },
                });
                continue;
              }
              if (resultStatus === "boundaryViolation") {
                attentionCandidates.push({
                  recordedAtMs: parseIsoMs(
                    work.approval?.boundary?.at ?? work.delegation?.finishedAt,
                  ),
                  item: {
                    kind: "work",
                    workId: work.id,
                    conversationId: work.conversationId,
                    title: utf8Prefix(work.title, 120),
                    state: "越界",
                    ...(actorName ? { actorName } : {}),
                    ...(work.approval?.boundary?.summary
                      ? { reason: utf8Prefix(work.approval.boundary.summary, 120) }
                      : {}),
                  },
                });
                continue;
              }
              if (
                (approval === "approved" || approval === "expired") &&
                (resultStatus === "verified" || resultStatus === "verificationFailed")
              ) {
                attentionCandidates.push({
                  recordedAtMs: parseIsoMs(work.delegation?.finishedAt ?? work.approval?.at),
                  item: {
                    kind: "work",
                    workId: work.id,
                    conversationId: work.conversationId,
                    title: utf8Prefix(work.title, 120),
                    state: "待验收",
                    ...(actorName ? { actorName } : {}),
                  },
                });
                continue;
              }
              if (execution === "clarification") {
                const clarificationText = work.delegation?.events.at(-1)?.text?.trim();
                attentionCandidates.push({
                  recordedAtMs: parseIsoMs(
                    work.delegation?.events.at(-1)?.at ?? work.delegation?.requestedAt,
                  ),
                  item: {
                    kind: "work",
                    workId: work.id,
                    conversationId: work.conversationId,
                    title: utf8Prefix(work.title, 120),
                    state: "待澄清",
                    ...(actorName ? { actorName } : {}),
                    ...(clarificationText ? { reason: utf8Prefix(clarificationText, 120) } : {}),
                  },
                });
                continue;
              }
              if (execution === "failed" || execution === "needsVerification") {
                const failedAtMs = parseIsoMs(
                  work.delegation?.finishedAt ??
                    work.delegation?.events.at(-1)?.at ??
                    work.delegation?.requestedAt,
                );
                if (failedAtMs >= minWindowMs) {
                  const errorText = work.delegation?.events.at(-1)?.text?.trim();
                  attentionCandidates.push({
                    recordedAtMs: failedAtMs,
                    item: {
                      kind: "work",
                      workId: work.id,
                      conversationId: work.conversationId,
                      title: utf8Prefix(work.title, 120),
                      state: "刚失败",
                      ...(actorName ? { actorName } : {}),
                      ...(errorText ? { reason: utf8Prefix(errorText, 120) } : {}),
                    },
                  });
                }
              }
            }

            const attention = attentionCandidates
              .sort((a, b) => b.recordedAtMs - a.recordedAtMs)
              .slice(0, NOW_SURFACE_MAX_ATTENTION)
              .map(({ item }) => item);
            const recentUserDecisions = decisionCandidates
              .sort((a, b) => b.atMs - a.atMs)
              .slice(0, NOW_SURFACE_MAX_DECISIONS)
              .map(({ item }) => item);

            const localTimeOfDay = formatSilanLocalTimeOfDay(options.nowMs, options.timeZone);
            const uiLocale = options.uiLocale?.trim() || undefined;
            const hasBots = permanent + temporary + proposed + paused > 0;
            const selfState =
              localTimeOfDay !== undefined || uiLocale !== undefined || hasBots
                ? {
                    ...(localTimeOfDay === undefined ? {} : { localTimeOfDay }),
                    ...(uiLocale === undefined ? {} : { uiLocale }),
                    ...(hasBots ? { bots: { permanent, temporary, proposed, paused } } : {}),
                  }
                : undefined;

            if (
              attention.length === 0 &&
              recentUserDecisions.length === 0 &&
              selfState === undefined
            ) {
              return undefined;
            }

            return {
              ...(attention.length === 0 ? {} : { attention }),
              ...(recentUserDecisions.length === 0 ? {} : { recentUserDecisions }),
              ...(selfState === undefined ? {} : { selfState }),
            };
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  return {
    createLinkedNote,
    resolveExecutorSupportsMcp,
    loadBotPromptDisclosure,
    recordPromptDisclosureAccesses,
    recordBotSkillLesson,
    public: {
      appendBotSkillNote,
      recordBotSkillLesson,
      listActiveForContext,
      readNowSurface,
    },
  };
}

export type SilanBotPrompts = ReturnType<typeof makeBotPrompts>;
