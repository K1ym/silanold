import { loadSilanWorkLedger } from "../context/SilanContextWorkLedger.ts";
import type { SilanCredentialSummary } from "@t3tools/contracts/silan/credentials";
import { workingRuleParts, type SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { SILAN_TEMPORAL_UPCOMING_MAX_LIMIT } from "@t3tools/contracts/silan/temporal";
import {
  SILAN_REASONING_MAX_BYTES_PER_ROUND,
  SILAN_REASONING_MAX_BYTES_PER_RUN,
  SilanAccessDeniedError,
  type SilanModelImage,
  type SilanModelMessage,
  type SilanModelToolCall,
  type SilanRunActivity,
} from "@t3tools/contracts/silan/protocol";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import {
  bytes,
  RECENT_TURN_LIMIT,
  UNCOMPACTED_TURN_LIMIT,
  utf8Prefix,
  type compileSilanContext,
} from "../context/SilanContext.ts";
import * as UnifiedMemoryStore from "../memory/SilanMemoryStore.ts";
import type { SilanMemoryTemporal } from "../memory/SilanMemoryTemporal.ts";
import type { SilanJob, SilanOutbox } from "../foundation/SilanOutbox.ts";
import type { SilanRunStore } from "../foundation/SilanRunStore.ts";
import type { SilanOwner, SilanStore } from "../foundation/SilanStore.ts";
import type { SilanNotes } from "../workspace/SilanNotes.ts";
import type * as SilanRunControl from "./SilanRunControl.ts";
import type * as SilanService from "./SilanService.ts";
import type { RunExchange } from "./SilanStreamRound.ts";
import { materialMetadata } from "./SilanTools.ts";
import { selectWebSearchCredential } from "./tools/webSearchTool.ts";

export type RuntimeRun = NonNullable<Effect.Success<ReturnType<SilanRunStore["Service"]["get"]>>>;
export type RuntimeRunText = Effect.Success<
  ReturnType<SilanRunControl.SilanRunControl["Service"]["openText"]>
>;
export type DisclosureContext = Effect.Success<
  ReturnType<UnifiedMemoryStore.SilanMemoryStore["Service"]["loadDisclosureContext"]>
>;
export type CurrentSpace = Effect.Success<
  ReturnType<SilanService.SilanService["Service"]["getRunSpace"]>
>;
export type UpcomingItem = Effect.Success<
  ReturnType<SilanMemoryTemporal["Service"]["listUpcoming"]>
>[number];
export type RunActorBotProfile = NonNullable<
  Effect.Success<ReturnType<SilanService.SilanService["Service"]["loadRunActorBot"]>>
>;
export type BotMemoryActor = Effect.Success<
  ReturnType<UnifiedMemoryStore.SilanMemoryStore["Service"]["loadBotDisclosureBundle"]>
>["access"]["actor"];

function disclosureFromBotBundle(
  bundle: Effect.Success<
    ReturnType<UnifiedMemoryStore.SilanMemoryStore["Service"]["loadBotDisclosureBundle"]>
  >,
): DisclosureContext {
  const pinnedIds = new Set(bundle.pinnedRules.map((entry) => entry.id));
  const seen = new Set(pinnedIds);
  const catalog = [];
  for (const entry of [
    ...bundle.botMemories,
    ...bundle.spaceMemories,
    ...bundle.grantedMemories.map((item) => item.entry),
  ]) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    catalog.push(entry);
  }
  const noteSections = [...bundle.skillNoteSections, ...bundle.spaceRulesSections].map(
    (section) => ({
      role: section.noteRole,
      objectId: section.objectId,
      botId: section.botId,
      spaceId: section.spaceId,
      noteRevision: section.noteRevision,
      sectionId: section.sectionId,
      heading: section.heading,
      preview: section.preview,
      blockIds: section.blockIds,
      byteLength: section.byteLength,
    }),
  );
  return {
    pinned: bundle.pinnedRules,
    workingDefaults: [],
    workingRuleEntries: [],
    catalog,
    catalogChangedAt: new Map(),
    totalCatalogCount: catalog.length,
    noteSections,
    botMemoryCounts: [],
  };
}

export function seedCredentialContinuationExchange(
  initial: RuntimeRun,
  partialReply: string,
  visibleText: string,
): {
  readonly exchange: RunExchange[];
  readonly hasSeededCredentialContinuation: boolean;
  readonly needsContinuationSeparator: boolean;
} {
  const exchange: RunExchange[] = [];
  if (!initial.credentialContinuations || initial.credentialContinuations.length === 0) {
    return {
      exchange,
      hasSeededCredentialContinuation: false,
      needsContinuationSeparator: false,
    };
  }
  const toolCalls: SilanModelToolCall[] = initial.credentialContinuations.map((item, index) => ({
    index,
    toolName: "requestCredential",
    toolCallId: `cred_res_${item.requestId}`,
    arguments: { label: item.label },
  }));
  const toolMessages: SilanModelMessage[] = initial.credentialContinuations.map((item) => ({
    role: "tool" as const,
    toolCallId: `cred_res_${item.requestId}`,
    content: JSON.stringify(
      item.status === "answered"
        ? {
            requestId: item.requestId,
            status: "answered",
            ...(item.credential === undefined ? {} : { credential: item.credential }),
          }
        : {
            requestId: item.requestId,
            status: item.status,
            label: item.label,
          },
    ),
  }));
  const seededMessages: SilanModelMessage[] = [
    {
      role: "assistant",
      content: partialReply || null,
      toolCalls,
    },
    ...toolMessages,
  ];
  exchange.push({ messages: seededMessages });
  return {
    exchange,
    hasSeededCredentialContinuation: true,
    needsContinuationSeparator: visibleText.length > 0 && !visibleText.endsWith("\n\n"),
  };
}

function sortAvailableCredentials(rows: ReadonlyArray<SilanCredentialSummary>) {
  return rows
    .toSorted((left, right) => {
      const leftRank = left.spaceId === null ? 1 : 0;
      const rightRank = right.spaceId === null ? 1 : 0;
      return leftRank - rightRank;
    })
    .map((cred) => ({
      credentialId: cred.id,
      name: cred.name,
      slug: cred.slug,
      serviceKind: cred.serviceKind,
      envVarName: cred.envVarName,
      scope: cred.spaceId === null ? ("global" as const) : ("space" as const),
      previewHint: cred.previewHint,
    }));
}

const ACTOR_BOT_SKILL_NOTE_MAX_BYTES = 1_600;

function formatActorBotSkillNoteDigest(
  skillNoteSections?: ReadonlyArray<Pick<UnifiedMemoryStore.SilanNoteSectionDetail, "markdown">>,
): string | undefined {
  if (!skillNoteSections || skillNoteSections.length === 0) return undefined;
  const full = skillNoteSections
    .map((section) => section.markdown.trim())
    .filter((markdown) => markdown.length > 0)
    .join("\n\n")
    .trim();
  if (!full) return undefined;
  if (bytes(full) <= ACTOR_BOT_SKILL_NOTE_MAX_BYTES) return full;
  const headBudget = Math.floor(ACTOR_BOT_SKILL_NOTE_MAX_BYTES * 0.35);
  const tailBudget = ACTOR_BOT_SKILL_NOTE_MAX_BYTES - headBudget - 16;
  const head = utf8Prefix(full, headBudget).trimEnd();
  const lines = full.split("\n");
  const tailLines: string[] = [];
  let usedTail = 0;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!;
    const cost = bytes(line) + 1;
    if (usedTail + cost > tailBudget) break;
    tailLines.unshift(line);
    usedTail += cost;
  }
  const tail = tailLines.join("\n").trimStart();
  return tail.length > 0 ? `${head}\n…\n${tail}` : utf8Prefix(full, ACTOR_BOT_SKILL_NOTE_MAX_BYTES);
}

export function buildActorBotSystemAppendix(
  profile: RunActorBotProfile,
  skillNoteSections?: ReadonlyArray<Pick<UnifiedMemoryStore.SilanNoteSectionDetail, "markdown">>,
): string {
  const lines = [
    "\n\n## Active Partner Role",
    `You are replying directly as the Silan partner "${profile.bot.name}" (botId: ${profile.bot.id}).`,
    `Role summary: ${utf8Prefix(profile.bot.summary, 240)}`,
  ];
  const instructions = utf8Prefix(profile.bot.instructions.trim(), 2000);
  if (instructions.length > 0) {
    lines.push(`Role instructions:\n${instructions}`);
  }
  const skillDigest = formatActorBotSkillNoteDigest(skillNoteSections);
  if (skillDigest !== undefined) {
    const noteLabel = profile.bot.skillNoteId ? ` (${profile.bot.skillNoteId})` : "";
    lines.push(`Specialty & learned skill notes${noteLabel}:\n${skillDigest}`);
  }
  if (profile.bot.defaultRunner.kind === "codingCli") {
    lines.push(
      `When the user asks for repository file edits, command execution, or multi-file coding work beyond direct chat advice, call proposeWork with botId "${profile.bot.id}" to delegate execution to your coding workspace.`,
    );
  }
  lines.push(
    "Reply directly in first person as this partner. Stay strictly within your visible space/memory scope and available tools; do not claim to recruit partners, request credentials, or change global working rules.",
  );
  return lines.join("\n");
}

export function buildMentionedCliBotsAppendix(
  botMentions: ReadonlyArray<string> | undefined,
  availableBots: ReadonlyArray<{ readonly botId: string; readonly name: string }>,
): string {
  if (!botMentions || botMentions.length === 0) return "";
  const byId = new Map(availableBots.map((bot) => [String(bot.botId), bot.name]));
  const names = botMentions
    .map((id) => byId.get(String(id)))
    .filter((name): name is string => name !== undefined);
  if (names.length === 0) return "";
  return `\n\nNote: The user mentioned coding-CLI partner(s) (${names.join(", ")}). Those partners execute in coding workspaces rather than replying directly in chat; coordinate or delegate work to them if appropriate.`;
}

export function buildMemoryDisclosure(
  disclosure: DisclosureContext,
  currentSpace: CurrentSpace | undefined,
) {
  return {
    pinned: disclosure.pinned.map((entry) => ({
      id: entry.id,
      scope: UnifiedMemoryStore.formatMemoryScopeLabel(entry.scope),
      kind: entry.kind,
      text: entry.body,
    })),
    ...(currentSpace
      ? {
          spaceCard: {
            spaceId: currentSpace.spaceId,
            title: currentSpace.title,
            goal: currentSpace.goal,
            blocker: currentSpace.blocker,
            nextStep: currentSpace.nextStep,
          },
        }
      : {}),
    catalog: disclosure.catalog.map((entry) => {
      const changedAt = disclosure.catalogChangedAt.get(entry.lineageId);
      return {
        id: entry.id,
        scope: UnifiedMemoryStore.formatMemoryScopeLabel(entry.scope),
        kind: entry.kind,
        updatedAt: entry.updatedAt,
        summary: entry.summary,
        ...(changedAt !== undefined ? { changedAt } : {}),
      };
    }),
    totalCatalogCount: disclosure.totalCatalogCount,
    noteSections: disclosure.noteSections,
    botMemoryCounts: disclosure.botMemoryCounts,
  };
}

export function buildUpcomingContext(upcomingItems: ReadonlyArray<UpcomingItem>) {
  return upcomingItems.map((item) => ({
    id: item.memoryId,
    summary: item.summary,
    due: item.dueAt,
    start: item.startAt,
    fuzzyWhen: item.fuzzyWhen,
    timeStatus: item.timeStatus,
    overdue: item.overdue,
    nextStep: item.nextStep,
  }));
}

export function recordInjectedMemoryAccesses(
  context: NonNullable<ReturnType<typeof compileSilanContext>>,
  disclosure: DisclosureContext,
  run: RuntimeRun,
  targetSpaceId: SilanSpaceId | null,
  trackMemoryAccess: (entry: UnifiedMemoryStore.SilanMemoryAccessLogInput) => void,
) {
  const actorKind = run.actorBot ? ("bot" as const) : ("silan" as const);
  const actorBotProp = run.actorBot ? { botId: run.actorBot.botId } : {};
  const includedPinned = new Set(context.includedMemory.l0PinnedIds);
  for (const entry of disclosure.pinned) {
    if (!includedPinned.has(entry.id)) continue;
    trackMemoryAccess({
      actorKind,
      ...actorBotProp,
      conversationId: run.conversationId,
      runId: run.id,
      memoryId: entry.id,
      memoryRevision: entry.revision,
      layer: "L0",
      accessKind: "injected",
      sourceSpaceId: UnifiedMemoryStore.entrySpaceId(entry.scope),
      targetSpaceId,
    });
  }
  const includedRuleKeys = new Set(context.includedMemory.l0WorkingDefaultKeys);
  for (const entry of disclosure.workingRuleEntries) {
    if (!entry.ruleKey) continue;
    const parts = workingRuleParts(entry.ruleKey);
    if (!includedRuleKeys.has(`${parts.artifact}:${parts.dimension}`)) continue;
    trackMemoryAccess({
      actorKind,
      ...actorBotProp,
      conversationId: run.conversationId,
      runId: run.id,
      memoryId: entry.id,
      memoryRevision: entry.revision,
      layer: "L0",
      accessKind: "injected",
      sourceSpaceId: UnifiedMemoryStore.entrySpaceId(entry.scope),
      targetSpaceId,
    });
  }
  const includedCatalog = new Set(context.includedMemory.l1CatalogIds);
  for (const entry of disclosure.catalog) {
    if (!includedCatalog.has(entry.id)) continue;
    trackMemoryAccess({
      actorKind,
      ...actorBotProp,
      conversationId: run.conversationId,
      runId: run.id,
      memoryId: entry.id,
      memoryRevision: entry.revision,
      layer: "L1",
      accessKind: "injected",
      sourceSpaceId: UnifiedMemoryStore.entrySpaceId(entry.scope),
      targetSpaceId,
    });
  }
  const noteSectionByKey = new Map(
    disclosure.noteSections.map((section) => [
      `${section.objectId}\0${section.sectionId}`,
      section,
    ]),
  );
  for (const included of context.includedMemory.l1NoteSections) {
    const section = noteSectionByKey.get(`${included.objectId}\0${included.sectionId}`);
    trackMemoryAccess({
      actorKind,
      ...actorBotProp,
      conversationId: run.conversationId,
      runId: run.id,
      noteObjectId: included.objectId,
      noteSectionId: included.sectionId,
      layer: "L1",
      accessKind: "injected",
      sourceSpaceId: section?.spaceId ?? null,
      targetSpaceId,
    });
  }
}

export interface ForegroundContextLoaderDeps {
  readonly sql: SqlClient.SqlClient;
  readonly outbox: SilanOutbox["Service"];
  readonly unifiedMemory: UnifiedMemoryStore.SilanMemoryStore["Service"];
  readonly memoryTemporal: SilanMemoryTemporal["Service"];
  readonly runs: SilanRunStore["Service"];
  readonly store: SilanStore["Service"];
  readonly control: SilanRunControl.SilanRunControl["Service"];
  readonly service: SilanService.SilanService["Service"];
  readonly notes: SilanNotes["Service"];
  readonly fenceRunning: (
    job: SilanJob,
    run: RuntimeRun,
  ) => Effect.Effect<SilanOwner, "accessChanged" | SqlError.SqlError>;
}

const RECENT_NOTE_ACTIVITY_SCAN_LIMIT = 32;

function appendImageAttachmentIdHints(
  text: string,
  attachments:
    | ReadonlyArray<{ readonly id: string; readonly type: string; readonly name: string }>
    | undefined,
): string {
  const hints = (attachments ?? [])
    .filter((attachment) => attachment.type === "image")
    .map((attachment) => `[Image attachment: ${attachment.name} (attachmentId: ${attachment.id})]`);
  if (hints.length === 0) return text;
  const suffix = hints.join("\n");
  return text === "" ? suffix : `${text}\n\n${suffix}`;
}

function activityJsonMatches(
  raw: string,
  predicate: (entry: Record<string, unknown>) => boolean,
): boolean {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return false;
    return parsed.some(
      (item): item is Record<string, unknown> =>
        typeof item === "object" && item !== null && predicate(item as Record<string, unknown>),
    );
  } catch {
    return false;
  }
}

export function createForegroundContextLoader(deps: ForegroundContextLoaderDeps) {
  const {
    sql,
    outbox,
    unifiedMemory,
    memoryTemporal,
    runs,
    store,
    control,
    service,
    notes,
    fenceRunning,
  } = deps;

  const loadNoteReference = Effect.fn("SilanRuntime.loadNoteReference")(function* (
    owner: SilanOwner,
    selected: NonNullable<Effect.Success<ReturnType<typeof store.readRunInput>>>["noteReference"],
  ) {
    const preview =
      selected &&
      (yield* notes
        .exportMarkdown(Effect.succeed(owner), {
          objectId: selected.objectId,
          ...(selected.blockIds ? { blockIds: selected.blockIds } : {}),
          expectedRevision: selected.revision,
          limitBytes: 256,
        })
        .pipe(Effect.option));
    return (
      selected && {
        ...selected,
        ...(preview?._tag === "Some"
          ? { title: preview.value.title, excerpt: preview.value.markdown }
          : { unavailableAtRevision: true as const }),
      }
    );
  });

  const loadBasis = Effect.fn("SilanRuntime.loadBasis")(function* (
    run: RuntimeRun,
    owner: SilanOwner,
    epoch: number,
  ) {
    const runInput = yield* store.readRunInput(run, run.inputMessageId);
    if (!runInput) return yield* Effect.fail("accessChanged" as const);
    const checkpoint = yield* runs.checkpoint(run, epoch);
    // With a checkpoint the recent page only covers the uncompacted tail; without
    // one, keep enough raw turns to fill the context window instead of trimming
    // history to the compacted-tail size.
    const recentLimit = checkpoint ? RECENT_TURN_LIMIT : UNCOMPACTED_TURN_LIMIT;
    const recent = (yield* store.recentContextTurns(run, {
      after: checkpoint?.through ?? 0,
      before: runInput.ordinal,
      limit: recentLimit,
      minEpoch: yield* unifiedMemory.inferenceEpoch(run),
    })).map((turn) =>
      turn.attachments?.some((a) => a.type === "image")
        ? { ...turn, input: appendImageAttachmentIdHints(turn.input, turn.attachments) }
        : turn,
    );
    const materials = (yield* runs.materials(run.id)).map(materialMetadata);
    const coordinatorEvents =
      run.origin === "coordinator_continuation"
        ? (yield* runs.listCoordinatorEvents(run, run.id)).map(
            ({ eventKey: _eventKey, ...event }) => event,
          )
        : undefined;
    const noteReference = yield* loadNoteReference(owner, runInput.noteReference);
    return {
      epoch,
      checkpoint,
      ...(coordinatorEvents === undefined ? {} : { coordinatorEvents }),
      recentLimit,
      recent,
      materials,
      input: appendImageAttachmentIdHints(runInput.input, runInput.attachments),
      ...(runInput.attachments ? { attachments: runInput.attachments } : {}),
      ...(runInput.botMentions ? { botMentions: runInput.botMentions } : {}),
      ...(noteReference ? { noteReference } : {}),
      ...(runInput.timeZone ? { timeZone: runInput.timeZone } : {}),
      ...(runInput.uiLocale ? { uiLocale: runInput.uiLocale } : {}),
      ...(runInput.previousUserMessageAt
        ? { previousUserMessageAt: runInput.previousUserMessageAt }
        : {}),
      inputMessageId: run.inputMessageId,
    };
  });

  const pendingSteering = Effect.fn("SilanRuntime.pendingSteering")(function* (run: RuntimeRun) {
    const pending = [];
    for (const item of yield* runs.steering(run.id, "queued")) {
      const owner = yield* store.resolveRunOwner(item.sessionId).pipe(Effect.option);
      if (owner._tag === "None") break;
      const input = yield* store.readRunInput(run, item.inputMessageId);
      if (!input) break;
      pending.push({
        ...item,
        input: appendImageAttachmentIdHints(input.input, input.attachments),
        ...(input.attachments ? { attachments: input.attachments } : {}),
        noteReference: yield* loadNoteReference(owner.value, input.noteReference),
        materials: yield* runs.materials(item.id),
      });
    }
    return pending;
  });

  // Keep the queued fallback until the provider acknowledges the request that carries it.
  const consumeSteering = Effect.fn("SilanRuntime.consumeSteering")(
    function* (
      job: SilanJob,
      run: RuntimeRun,
      text: RuntimeRunText,
      selected: Effect.Success<ReturnType<typeof pendingSteering>>,
    ) {
      if (selected.length === 0) return;
      text.sequence = yield* outbox.transaction(
        Effect.gen(function* () {
          yield* fenceRunning(job, run);
          for (const item of selected) {
            yield* runs.consumeSteering(run, item.id);
          }
          yield* outbox.retireQueuedForeground(selected.map(({ id }) => id));
          return yield* runs.position(run);
        }),
      );
      yield* runs.publish(run.conversationId);
    },
    (effect) => control.synchronizeText(Effect.uninterruptible(effect)),
  );

  const loadRoundSnapshot = (
    job: SilanJob,
    initial: RuntimeRun,
    epoch: number,
    basis: Effect.Success<ReturnType<typeof loadBasis>> | undefined,
    hasFoundMaterials: boolean,
  ) =>
    outbox.transaction(
      Effect.gen(function* () {
        const owner = yield* fenceRunning(job, initial);
        const currentEpoch = yield* unifiedMemory.expireRules(owner);
        if (
          epoch !== currentEpoch &&
          !(yield* runs.advanceContextEpoch(initial, job.lease, currentEpoch))
        ) {
          return yield* Effect.fail("accessChanged" as const);
        }
        const contextBasis =
          basis?.epoch === currentEpoch ? basis : yield* loadBasis(initial, owner, currentEpoch);
        const conversation = yield* store.readConversation(owner, initial.conversationId);
        const workLedger =
          initial.actorBot === undefined
            ? yield* loadSilanWorkLedger(sql, initial, conversation.spaceId ?? undefined)
            : undefined;
        let actorBotProfile: RunActorBotProfile | undefined;
        let actorSkillNoteSections:
          | ReadonlyArray<UnifiedMemoryStore.SilanNoteSectionDetail>
          | undefined;
        let botMemoryActor: BotMemoryActor | undefined;
        let disclosure: DisclosureContext;
        let upcomingItems: ReadonlyArray<UpcomingItem>;
        if (initial.actorBot) {
          actorBotProfile = yield* service
            .loadRunActorBot(
              job,
              initial,
              initial.actorBot.botId,
              conversation.spaceId ?? null,
              conversation.kind,
            )
            .pipe(
              Effect.catchTags({
                SilanAccessDeniedError: () => Effect.fail("accessChanged" as const),
              }),
            );
          if (!actorBotProfile) {
            return yield* Effect.fail("accessChanged" as const);
          }
          const botBundle = yield* unifiedMemory.loadBotDisclosureBundle(owner, {
            botId: actorBotProfile.bot.id,
            spaceId: conversation.spaceId ?? null,
            query: contextBasis.input,
          });
          actorSkillNoteSections = botBundle.skillNoteSections;
          botMemoryActor = botBundle.access.actor;
          disclosure = disclosureFromBotBundle(botBundle);
          upcomingItems = yield* memoryTemporal.listUpcoming(owner, {
            actor: botMemoryActor,
            limit: SILAN_TEMPORAL_UPCOMING_MAX_LIMIT,
          });
        } else {
          disclosure = yield* unifiedMemory.loadDisclosureContext(owner, {
            spaceId: conversation.spaceId ?? null,
            conversationId: initial.conversationId,
            query: contextBasis.input,
          });
          upcomingItems = yield* memoryTemporal.listUpcoming(owner, {
            actor: {
              kind: "silan",
              spaceId: conversation.spaceId ?? null,
              conversationId: initial.conversationId,
            },
            limit: SILAN_TEMPORAL_UPCOMING_MAX_LIMIT,
          });
        }
        const [toolFlags] = yield* sql<{
          readonly hasWork: number;
          readonly hasNoteFromMessages: number;
        }>`
          SELECT
            EXISTS (
              SELECT 1 FROM silan_work
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND conversation_id = ${initial.conversationId}
            ) AS hasWork,
            EXISTS (
              SELECT 1 FROM silan_conversation_messages
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND conversation_id = ${initial.conversationId}
                AND lifecycle = 'active'
                AND json_extract(client_metadata_json, '$.noteReference.objectId') IS NOT NULL
            ) AS hasNoteFromMessages
        `.pipe(Effect.orDie);
        let hasConversationNote = (toolFlags?.hasNoteFromMessages ?? 0) === 1;
        if (!hasConversationNote) {
          const recentNoteRuns = yield* sql<{ readonly activityJson: string }>`
            SELECT activity_json AS activityJson
            FROM (
              SELECT activity_json
              FROM silan_runs
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND conversation_id = ${initial.conversationId}
              ORDER BY rowid DESC
              LIMIT ${RECENT_NOTE_ACTIVITY_SCAN_LIMIT}
            )
            WHERE instr(activity_json, '"createNote"') > 0
            LIMIT 4
          `.pipe(Effect.orDie);
          hasConversationNote = recentNoteRuns.some(({ activityJson }) =>
            activityJsonMatches(
              activityJson,
              (entry) => entry.kind === "note" && entry.tool === "createNote",
            ),
          );
        }
        let hasPersistedFoundMaterials = hasFoundMaterials;
        if (!hasPersistedFoundMaterials) {
          const [currentRunActivity] = yield* sql<{ readonly activityJson: string }>`
            SELECT activity_json AS activityJson
            FROM silan_runs
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND run_id = ${initial.id}
            LIMIT 1
          `.pipe(Effect.orDie);
          if (
            currentRunActivity &&
            currentRunActivity.activityJson.includes('"found"') &&
            activityJsonMatches(currentRunActivity.activityJson, (entry) => entry.kind === "found")
          ) {
            hasPersistedFoundMaterials = true;
          }
        }
        return {
          contextBasis,
          conversation,
          actorBotProfile,
          actorSkillNoteSections,
          botMemoryActor,
          disclosure,
          upcomingItems,
          workingDefaults: disclosure.workingDefaults,
          hasConversationWork: workLedger !== undefined || (toolFlags?.hasWork ?? 0) === 1,
          workLedger,
          hasConversationNote,
          hasPersistedFoundMaterials,
        };
      }),
    );

  // Short-TTL discovery cache avoids repeated provider capability probes across rounds in one turn.
  const EXECUTOR_DISCOVERY_CACHE_TTL_MS = 5_000;
  let cachedExecutors:
    | {
        readonly atMs: number;
        readonly items: Effect.Success<
          ReturnType<SilanService.SilanService["Service"]["listAvailableWorkExecutors"]>
        >;
      }
    | undefined;
  const listCachedAvailableExecutors = (nowMs: number) =>
    cachedExecutors !== undefined && nowMs - cachedExecutors.atMs < EXECUTOR_DISCOVERY_CACHE_TTL_MS
      ? Effect.succeed(cachedExecutors.items)
      : service.listAvailableWorkExecutors().pipe(
          Effect.tap((items) =>
            Effect.sync(() => {
              cachedExecutors = { atMs: nowMs, items };
            }),
          ),
        );

  const loadRoundSurfaces = Effect.fnUntraced(function* (
    job: SilanJob,
    run: RuntimeRun,
    conversation: Effect.Success<ReturnType<typeof store.readConversation>>,
    contextBasis: Effect.Success<ReturnType<typeof loadBasis>>,
    finalizing: boolean,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    const listContextCredentials: Effect.Effect<
      ReadonlyArray<SilanCredentialSummary>,
      SilanAccessDeniedError
    > = service
      .listRunCredentials(job, run, conversation.spaceId ?? null)
      .pipe(Effect.catchTags({ SilanCredentialError: () => Effect.succeed([]) }));
    if (run.actorBot) {
      const [currentSpace, botCredentialRows, availableExecutors] = finalizing
        ? [undefined, [] as ReadonlyArray<SilanCredentialSummary>, []]
        : yield* Effect.all(
            [
              conversation.spaceId
                ? service.getRunSpace(job, run, conversation.spaceId)
                : Effect.undefined,
              listContextCredentials,
              listCachedAvailableExecutors(nowMs),
            ],
            { concurrency: "unbounded" },
          ).pipe(
            Effect.catchTags({
              SilanAccessDeniedError: () => Effect.fail("accessChanged" as const),
            }),
          );
      return {
        nowMs,
        externalTools: [],
        proposableWrites: [],
        canProposeWrite: false,
        availableBots: [],
        currentGroup: undefined,
        nowSurface: undefined,
        currentSpace,
        availableCredentials: [],
        hasAvailableExecutors: availableExecutors.length > 0,
        webSearchCredential: selectWebSearchCredential(botCredentialRows, "bot"),
      };
    }
    const [
      { tools: externalTools, proposableWrites, canProposeWrite },
      { availableBots, currentGroup },
      nowSurface,
      currentSpace,
      availableCredentialRows,
      availableExecutors,
    ] = finalizing
      ? [
          { tools: [], proposableWrites: [], canProposeWrite: false },
          { availableBots: [], currentGroup: undefined },
          undefined,
          undefined,
          [],
          [],
        ]
      : yield* Effect.all(
          [
            service.runMcpTools(job, run),
            service.listRunBots(job, run, conversation.spaceId ?? null, conversation.id),
            service.readRunNowSurface(job, run, {
              nowMs,
              ...(contextBasis.previousUserMessageAt === undefined
                ? {}
                : { previousUserMessageAt: contextBasis.previousUserMessageAt }),
              ...(contextBasis.timeZone === undefined ? {} : { timeZone: contextBasis.timeZone }),
              ...(contextBasis.uiLocale === undefined ? {} : { uiLocale: contextBasis.uiLocale }),
            }),
            conversation.spaceId
              ? service.getRunSpace(job, run, conversation.spaceId)
              : Effect.undefined,
            listContextCredentials,
            listCachedAvailableExecutors(nowMs),
          ],
          { concurrency: "unbounded" },
        ).pipe(
          Effect.catchTags({
            SilanAccessDeniedError: () => Effect.fail("accessChanged" as const),
          }),
        );
    return {
      nowMs,
      externalTools,
      proposableWrites,
      canProposeWrite,
      availableBots,
      currentGroup,
      nowSurface,
      currentSpace,
      availableCredentials: sortAvailableCredentials(availableCredentialRows),
      hasAvailableExecutors: availableExecutors.length > 0,
      webSearchCredential: selectWebSearchCredential(availableCredentialRows, "silanMcp"),
    };
  });

  return {
    loadNoteReference,
    loadBasis,
    pendingSteering,
    consumeSteering,
    loadRoundSnapshot,
    loadRoundSurfaces,
  };
}

export type PreparedSteeringItem<T> = T & {
  readonly renderedInput: string;
  readonly images: ReadonlyArray<SilanModelImage>;
};

export function createRoundReasoningRecorder(options: {
  readonly control: SilanRunControl.SilanRunControl["Service"];
  readonly outbox: SilanOutbox["Service"];
  readonly runs: SilanRunStore["Service"];
  readonly job: SilanJob;
  readonly run: RuntimeRun;
  readonly text: RuntimeRunText;
  readonly round: number;
  readonly roundStartedAt: number;
  readonly getVisibleTextLength: () => number;
  readonly getTotalReasoningBytes: () => number;
  readonly addTotalReasoningBytes: (delta: number) => void;
}) {
  const {
    control,
    outbox,
    runs,
    job,
    run,
    text,
    round,
    roundStartedAt,
    getVisibleTextLength,
    getTotalReasoningBytes,
    addTotalReasoningBytes,
  } = options;
  let roundReasoning = "";
  let roundReasoningBytes = 0;
  let roundReasoningTruncated = false;
  let roundReasoningStartedAt: number | undefined;
  let roundReasoningTextOffset: number | undefined;
  let roundReasoningPersisted = false;

  const pushReasoning = Effect.fnUntraced(function* (delta: string) {
    if (!delta) return;
    if (roundReasoningStartedAt === undefined) {
      roundReasoningStartedAt = yield* Clock.currentTimeMillis;
      roundReasoningTextOffset = getVisibleTextLength();
    }
    const remainingRound = SILAN_REASONING_MAX_BYTES_PER_ROUND - roundReasoningBytes;
    const remainingRun = SILAN_REASONING_MAX_BYTES_PER_RUN - getTotalReasoningBytes();
    const allowed = Math.min(remainingRound, remainingRun);
    if (allowed <= 0) {
      roundReasoningTruncated = true;
      return;
    }
    const deltaBytes = bytes(delta);
    const clipped = deltaBytes > allowed ? utf8Prefix(delta, allowed) : delta;
    if (deltaBytes > allowed) {
      roundReasoningTruncated = true;
    }
    if (!clipped) return;
    const clippedBytes = bytes(clipped);
    roundReasoning += clipped;
    roundReasoningBytes += clippedBytes;
    addTotalReasoningBytes(clippedBytes);
    yield* control.pushReasoning(text, round, clipped, clippedBytes, roundReasoningTextOffset);
  });

  const flushRoundReasoning = Effect.fn("SilanRuntime.flushRoundReasoning")(function* () {
    const textToPersist = roundReasoning;
    const truncated = roundReasoningTruncated;
    const segmentStartedAt = roundReasoningStartedAt;
    const segmentTextOffset = roundReasoningTextOffset;
    roundReasoning = "";
    roundReasoningTruncated = false;
    roundReasoningStartedAt = undefined;
    roundReasoningTextOffset = undefined;
    if (!textToPersist.trim()) {
      yield* control.clearLiveReasoning(text);
      return;
    }
    // Measure the first reasoning segment from round start so persisted thinking
    // duration matches firstTokenMs when a model thinks before streaming text.
    const originMs = roundReasoningPersisted ? segmentStartedAt : roundStartedAt;
    const durationMs =
      originMs === undefined ? undefined : Math.max(0, (yield* Clock.currentTimeMillis) - originMs);
    roundReasoningPersisted = true;
    const activity: SilanRunActivity = {
      kind: "reasoning",
      round,
      text: textToPersist,
      ...(truncated ? { truncated: true as const } : {}),
      ...(durationMs === undefined ? {} : { durationMs }),
      ...(segmentTextOffset !== undefined && segmentTextOffset > 0
        ? { textOffset: segmentTextOffset }
        : {}),
    };
    yield* control.flushText(text).pipe(Effect.ignore);
    yield* control
      .synchronizeText(
        Effect.uninterruptible(
          Effect.gen(function* () {
            const recorded = yield* outbox.transaction(
              Effect.gen(function* () {
                const wrote = yield* runs.recordActivity(run.id, job.lease, activity);
                if (wrote) text.sequence = yield* runs.position(run);
                return wrote;
              }),
            );
            control.clearLiveReasoningUnsafe(text);
            if (recorded) yield* runs.publish(run.conversationId);
          }),
        ),
      )
      .pipe(Effect.catchTags({ SqlError: Effect.die }));
  });

  return { pushReasoning, flushRoundReasoning };
}
