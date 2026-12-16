import type { CommandId } from "@t3tools/contracts";
import {
  SilanMemoryId,
  SilanRevision,
  type SilanNoteBlockId,
  type SilanSpaceId,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { SilanBotError } from "@t3tools/contracts/silan/bots";
import { SilanMemoryEntryError, type SilanMemoryScope } from "@t3tools/contracts/silan/memory";
import { SilanAccessDeniedError, SilanValidationError } from "@t3tools/contracts/silan/protocol";
import { SilanWorkError } from "@t3tools/contracts/silan/work";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Semaphore from "effect/Semaphore";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import type { SilanExperiences } from "../memory/SilanExperiences.ts";
import { verifyUserRetractGuard } from "../memory/SilanMemoryGuard.ts";
import * as UnifiedMemoryStore from "../memory/SilanMemoryStore.ts";
import type { SilanMemoryTemporal } from "../memory/SilanMemoryTemporal.ts";
import { SilanCredentials } from "../foundation/SilanCredentials.ts";
import { SilanJournalCommand, type SilanJob, type SilanOutbox } from "../foundation/SilanOutbox.ts";
import type { SilanRunStore } from "../foundation/SilanRunStore.ts";
import type { SilanOwner, SilanStore } from "../foundation/SilanStore.ts";
import type { YieldForWork } from "../execution/SilanWorkerScheduler.ts";
import type * as SilanRunControl from "./SilanRunControl.ts";
import type * as SilanService from "./SilanService.ts";
import type { BotMemoryActor, RunActorBotProfile } from "./SilanForegroundContext.ts";
import { runtimeEncoder, type RunExchange } from "./SilanStreamRound.ts";
import { isSilentUseUtterance } from "./SilanMetacogPreflight.ts";
import { type executeSilanTool, type SilanSaveMemoryActionResult } from "./SilanTools.ts";
import { toTemporalInput } from "./silanTemporalTools.ts";
import {
  buildForegroundNoteActions,
  resolveToolStartTarget,
  type ToolStartMaterialRef,
} from "./tools/noteVisualAndDbTools.ts";
import {
  executeWebSearchRequest,
  type SelectedWebSearchCredential,
} from "./tools/webSearchTool.ts";

export { resolveToolStartTarget, type ToolStartMaterialRef };

type RuntimeRun = NonNullable<Effect.Success<ReturnType<SilanRunStore["Service"]["get"]>>>;
type DisclosureContext = Effect.Success<
  ReturnType<UnifiedMemoryStore.SilanMemoryStore["Service"]["loadDisclosureContext"]>
>;
type ConversationRecord = Effect.Success<ReturnType<SilanStore["Service"]["readConversation"]>>;
type CurrentSpace = Effect.Success<ReturnType<SilanService.SilanService["Service"]["getRunSpace"]>>;

export interface ForegroundToolActionsDeps {
  readonly sql: SqlClient.SqlClient;
  readonly outbox: SilanOutbox["Service"];
  readonly experiences: SilanExperiences["Service"];
  readonly unifiedMemory: UnifiedMemoryStore.SilanMemoryStore["Service"];
  readonly memoryTemporal: SilanMemoryTemporal["Service"];
  readonly runs: SilanRunStore["Service"];
  readonly store: SilanStore["Service"];
  readonly control: SilanRunControl.SilanRunControl["Service"];
  readonly digest: Digest.Digest["Service"];
  readonly service: SilanService.SilanService["Service"];
  readonly fenceRunning: (
    job: SilanJob,
    run: RuntimeRun,
  ) => Effect.Effect<SilanOwner, "accessChanged" | SqlError.SqlError>;
  readonly job: SilanJob;
  readonly run: RuntimeRun;
  readonly commandId: CommandId;
  readonly repeated: boolean;
  readonly conversation: ConversationRecord;
  readonly actorBotProfile?: RunActorBotProfile | undefined;
  readonly botMemoryActor?: BotMemoryActor | undefined;
  readonly currentSpace: CurrentSpace | undefined;
  readonly webSearchCredential?: SelectedWebSearchCredential | undefined;
  readonly hasUsedWebSearch: boolean;
  readonly markHasUsedWebSearch: () => void;
  readonly disclosure: DisclosureContext;
  readonly contextBasisInput: string;
  readonly contextBasisTimeZone: string | undefined;
  readonly steered: ReadonlyArray<{
    readonly inputMessageId: RuntimeRun["inputMessageId"];
    readonly input: string;
  }>;
  readonly exchange: ReadonlyArray<RunExchange>;
  readonly recallFinished: ReadonlySet<string>;
  readonly recalledResults: ReadonlyMap<string, string>;
  readonly namedNotes: Set<SilanWorkObjectId>;
  readonly workFileReads: Set<string>;
  readonly crossSpaceApprovedIds: Set<SilanMemoryId>;
  readonly workPermit: Semaphore.Semaphore;
  readonly yieldForWork: YieldForWork;
  readonly trackMemoryAccess: (entry: UnifiedMemoryStore.SilanMemoryAccessLogInput) => void;
  readonly authorizeRetraction: (memoryId: SilanMemoryId) => void;
  readonly markHasRunProposedWork: () => void;
  readonly markHasCreatedNote: () => void;
  readonly markHasFoundMaterials: () => void;
  readonly advanceNextEpoch: (next: number, preserveExchange?: boolean) => void;
}

export function buildForegroundToolActions(
  deps: ForegroundToolActionsDeps,
): Omit<Parameters<typeof executeSilanTool>[1], "workGitAndValidation"> {
  const {
    sql,
    outbox,
    experiences,
    unifiedMemory,
    memoryTemporal,
    runs,
    store,
    control,
    digest,
    service,
    fenceRunning,
    job,
    run,
    commandId,
    repeated,
    conversation,
    actorBotProfile,
    botMemoryActor,
    currentSpace,
    webSearchCredential,
    hasUsedWebSearch,
    markHasUsedWebSearch,
    disclosure,
    contextBasisInput,
    contextBasisTimeZone,
    steered,
    exchange,
    recallFinished,
    recalledResults,
    namedNotes,
    workFileReads,
    crossSpaceApprovedIds,
    workPermit,
    yieldForWork,
    trackMemoryAccess,
    authorizeRetraction,
    markHasRunProposedWork,
    markHasCreatedNote,
    markHasFoundMaterials,
    advanceNextEpoch,
  } = deps;
  const actorKind = actorBotProfile ? ("bot" as const) : ("silan" as const);
  const actorBotProp = actorBotProfile ? { botId: actorBotProfile.bot.id } : {};

  return {
    repeated,
    recallToolResult: (id) => {
      if (recallFinished.has(id)) return "alreadyRecalled";
      if (
        exchange.some(
          (group) =>
            "results" in group && group.results.some(({ reference }) => reference.id === id),
        )
      ) {
        return "inContext";
      }
      const content = recalledResults.get(id);
      return content === undefined ? undefined : { content };
    },
    mutateRunSpace: (change) =>
      service
        .mutateRunSpace(job, run, { commandId, change })
        .pipe(
          Effect.tap((result) =>
            Effect.sync(() => advanceNextEpoch(result.scopeContextEpoch, true)),
          ),
        ),
    proposeWork: (input) => {
      if (actorBotProfile) {
        if (
          actorBotProfile.bot.defaultRunner.kind !== "codingCli" ||
          (input.botId !== undefined && input.botId !== actorBotProfile.bot.id)
        ) {
          return Effect.fail(new SilanWorkError({ reason: "invalidScope" }));
        }
      }
      const effectiveInput = actorBotProfile ? { ...input, botId: actorBotProfile.bot.id } : input;
      return service.proposeRunWork(job, run, commandId, effectiveInput).pipe(
        Effect.tap((proposed) =>
          Effect.sync(() => {
            markHasRunProposedWork();
            for (const grant of proposed.memoryGrants?.granted ?? []) {
              trackMemoryAccess({
                actorKind: "silan",
                botId: grant.botId,
                conversationId: run.conversationId,
                runId: run.id,
                workId: proposed.work.id,
                memoryId: grant.memoryId,
                layer: "L2",
                accessKind: "grantedToBot",
                grantId: grant.grantId,
                targetSpaceId: conversation.spaceId ?? null,
              });
            }
          }),
        ),
      );
    },
    currentSpace,
    hasUsedWebSearch,
    ...(webSearchCredential
      ? {
          webSearch: Effect.fn("SilanRuntime.webSearch")(function* (input: {
            readonly query: string;
            readonly limit: number;
          }) {
            const owner = yield* control
              .fenceRunning(job, run)
              .pipe(Effect.mapError(() => "webSearchUnavailable" as const));
            const credentials = yield* Effect.serviceOption(SilanCredentials);
            if (Option.isNone(credentials)) {
              return yield* Effect.fail("webSearchUnavailable" as const);
            }
            const resolved = yield* credentials.value
              .resolveForExecution(owner, {
                credentialId: webSearchCredential.credentialId,
                spaceId: conversation.spaceId ?? null,
                target: actorBotProfile ? "bot" : "silanMcp",
                actorKind: actorBotProfile ? "bot" : "silanMcp",
                actorRef: actorBotProfile ? actorBotProfile.bot.id : run.id,
              })
              .pipe(Effect.mapError(() => "webSearchUnavailable" as const));
            const response = yield* executeWebSearchRequest({
              provider: webSearchCredential.provider,
              apiKey: resolved.value,
              query: input.query,
              limit: input.limit,
            });
            markHasUsedWebSearch();
            return response;
          }),
        }
      : {}),
    listMountableProjects: () => service.listRunMountableProjects(job, run),
    listBotTemplates: () => service.listRunBotTemplates(job, run),
    createBotFromTemplate: (input) => service.createRunBotFromTemplate(job, run, commandId, input),
    proposeBot: (input) => service.proposeRunBot(job, run, commandId, input),
    appendBotSkillNote: (input) => {
      if (actorBotProfile) {
        if (input.botId !== undefined && input.botId !== actorBotProfile.bot.id) {
          return Effect.fail(new SilanBotError({ reason: "invalidTransition" }));
        }
        return service.recordRunBotSkillLesson(job, run, commandId, {
          botId: actorBotProfile.bot.id,
          lesson: input.lesson,
        });
      }
      if (input.botId === undefined) {
        return Effect.fail(new SilanBotError({ reason: "notFound" }));
      }
      return service.recordRunBotSkillLesson(job, run, commandId, {
        botId: input.botId,
        lesson: input.lesson,
      });
    },
    startWork: (input) => service.startRunWork(job, run, commandId, input),
    checkWork: (workId) => service.checkRunWork(job, run, workId),
    listAvailableExecutors: () => service.listAvailableWorkExecutors(),
    cancelWork: (input) => service.cancelRunWork(job, run, commandId, input),
    verifyWork: (input) => yieldForWork(service.verifyRunWork(job, run, commandId, input)),
    readWorkFile: (input) =>
      workPermit.withPermit(yieldForWork(service.readRunWorkFile(job, run, input))).pipe(
        Effect.tap(({ path, sha256 }) =>
          Effect.sync(() => {
            workFileReads.add(`${input.workId}:${input.attempt}:${sha256}:${path}`);
          }),
        ),
      ),
    recordJudgement: (input) =>
      workFileReads.has(`${input.workId}:${input.attempt}:${input.sha256}:${input.path}`)
        ? yieldForWork(service.recordRunWorkJudgement(job, run, commandId, input))
        : Effect.fail(new SilanWorkError({ reason: "invalidEvidence" })),

    userEvidence: steered.length
      ? { id: steered.at(-1)!.inputMessageId, text: steered.at(-1)!.input }
      : { id: run.inputMessageId, text: contextBasisInput },
    notes: buildForegroundNoteActions({
      sql,
      control,
      service,
      job,
      run,
      commandId,
      conversation,
      actorKind,
      actorBotProp,
      disclosure,
      contextBasisInput,
      steered,
      namedNotes,
      trackMemoryAccess,
      markHasCreatedNote,
    }),
    proposeWorkingRule: (proposal) =>
      // Emergency/silent-use utterances ("先这样", "急用", "ok") must never
      // auto-promote a candidate working rule (Wave 2D preference guard).
      isSilentUseUtterance(steered.length ? steered.at(-1)!.input : contextBasisInput)
        ? Effect.fail(new SilanMemoryEntryError({ reason: "invalidChange" }))
        : service.proposeRunWorkingRule(job, run, { proposal }).pipe(
            Effect.tap((result) =>
              Effect.sync(() => {
                advanceNextEpoch(Math.max(run.epoch, result.scopeContextEpoch));
              }),
            ),
          ),
    findConversations: (input) =>
      outbox
        .transaction(
          Effect.gen(function* () {
            const owner = yield* control.fenceRunning(job, run);
            const result = yield* store.findConversations(owner, {
              ...input,
              exclude: run.conversationId,
            });
            const foundMaterialIds = result.conversations.flatMap(({ materials }) =>
              materials.map(({ materialId }) => materialId),
            );
            if (foundMaterialIds.length > 0) markHasFoundMaterials();
            yield* runs.recordFoundMaterials(run, job.lease, foundMaterialIds);
            return result;
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die })),
    listAgenda: (input) =>
      outbox
        .transaction(
          Effect.gen(function* () {
            const owner = yield* control.fenceRunning(job, run);
            const explicitCrossSpace = !botMemoryActor && input.scope === "allSpaces";
            return yield* memoryTemporal.listAgenda(owner, {
              ...(input.from !== undefined ? { from: input.from } : {}),
              ...(input.to !== undefined ? { to: input.to } : {}),
              includeUndated: input.includeUndated ?? true,
              statuses: input.statuses ?? ["todo", "in_progress"],
              ...(!botMemoryActor && input.scope === "global"
                ? { scopeKind: "global" as const }
                : (botMemoryActor || input.scope === "space") && conversation.spaceId != null
                  ? { spaceId: conversation.spaceId }
                  : {}),
              limit: input.limit ?? 20,
              actor: botMemoryActor ?? {
                kind: "silan",
                spaceId: conversation.spaceId ?? null,
                conversationId: run.conversationId,
                ...(explicitCrossSpace ? { explicitCrossSpace: true } : {}),
              },
            });
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die })),
    searchMemory: (input) =>
      outbox
        .transaction(
          Effect.gen(function* () {
            const owner = yield* control.fenceRunning(job, run);
            const explicitCrossSpace =
              !botMemoryActor &&
              (input.crossSpace === true ||
                input.scopeFilter === "otherSpaces" ||
                input.scopeFilter === "allSpaces" ||
                (input.spaceId !== undefined && input.spaceId !== conversation.spaceId) ||
                (input.spaceIds !== undefined &&
                  input.spaceIds.some((id) => id !== conversation.spaceId)));
            const botScopeFilter =
              input.scopeFilter === "otherSpaces" || input.scopeFilter === "allSpaces"
                ? undefined
                : input.scopeFilter;
            const hits = yield* unifiedMemory.searchDetailed(owner, {
              query: input.query,
              actor: botMemoryActor ?? {
                kind: "silan",
                spaceId: conversation.spaceId ?? null,
                conversationId: run.conversationId,
                ...(explicitCrossSpace ? { explicitCrossSpace: true } : {}),
              },
              scopeFilter: botMemoryActor ? botScopeFilter : input.scopeFilter,
              crossSpace: botMemoryActor ? false : input.crossSpace,
              spaceId: botMemoryActor ? (conversation.spaceId ?? undefined) : input.spaceId,
              spaceIds: botMemoryActor ? undefined : input.spaceIds,
              includeInactiveSpaces: botMemoryActor ? false : input.includeInactiveSpaces,
              botId: actorBotProfile ? actorBotProfile.bot.id : input.botId,
              kinds: input.kinds,
              limit: input.limit,
            });
            for (const hit of hits) {
              if (!botMemoryActor && hit.crossSpace) crossSpaceApprovedIds.add(hit.entry.id);
              trackMemoryAccess({
                actorKind,
                ...actorBotProp,
                conversationId: run.conversationId,
                runId: run.id,
                memoryId: hit.entry.id,
                memoryRevision: hit.entry.revision,
                layer: "L1",
                accessKind: "searched",
                crossSpace: hit.crossSpace,
                sourceSpaceId: hit.spaceId,
                targetSpaceId: conversation.spaceId ?? null,
              });
            }
            return hits;
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die })),
    openMemory: (input) =>
      outbox
        .transaction(
          Effect.gen(function* () {
            const owner = yield* control.fenceRunning(job, run);
            const opened = yield* unifiedMemory.getMany(owner, {
              memoryIds: input.memoryIds,
              actor: botMemoryActor ?? {
                kind: "silan",
                spaceId: conversation.spaceId ?? null,
                conversationId: run.conversationId,
              },
              approvedCrossSpaceIds: botMemoryActor ? undefined : crossSpaceApprovedIds,
              explicitCrossSpace: !botMemoryActor && Boolean(input.crossSpaceReason),
            });
            for (const item of opened.entries) {
              trackMemoryAccess({
                actorKind,
                ...actorBotProp,
                conversationId: run.conversationId,
                runId: run.id,
                memoryId: item.entry.id,
                memoryRevision: item.entry.revision,
                layer: "L2",
                accessKind: "opened",
                crossSpace: item.crossSpace,
                sourceSpaceId: UnifiedMemoryStore.entrySpaceId(item.entry.scope),
                targetSpaceId: conversation.spaceId ?? null,
              });
            }
            if (opened.entries.length === 0) return opened;
            const temporals = yield* memoryTemporal.getManyByLineages(
              owner,
              opened.entries.map(({ entry }) => entry.lineageId),
            );
            if (temporals.size === 0) return opened;
            return {
              ...opened,
              entries: opened.entries.map((item) => {
                const facet = temporals.get(item.entry.lineageId);
                return facet ? { ...item, temporal: facet } : item;
              }),
            };
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die })),
    readMemoryEvidence: (input) =>
      outbox
        .transaction(
          Effect.gen(function* () {
            const owner = yield* control.fenceRunning(job, run);
            const outcome = yield* unifiedMemory.readEvidence(owner, {
              memoryId: input.memoryId,
              actor: botMemoryActor ?? {
                kind: "silan",
                spaceId: conversation.spaceId ?? null,
                conversationId: run.conversationId,
              },
              approvedCrossSpaceIds: botMemoryActor ? undefined : crossSpaceApprovedIds,
              explicitCrossSpace: !botMemoryActor && Boolean(input.crossSpaceReason),
            });
            if (outcome.status === "ok") {
              trackMemoryAccess({
                actorKind,
                ...actorBotProp,
                conversationId: run.conversationId,
                runId: run.id,
                memoryId: outcome.result.memoryId,
                memoryRevision: outcome.result.revision,
                layer: "L2",
                accessKind: "opened",
                crossSpace: outcome.result.crossSpace,
                sourceSpaceId: UnifiedMemoryStore.entrySpaceId(outcome.result.scope),
                targetSpaceId: conversation.spaceId ?? null,
              });
            }
            return outcome;
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die })),
    saveMemory: (input) =>
      outbox
        .transaction(
          Effect.gen(function* () {
            const owner = yield* control.fenceRunning(job, run);
            const now = DateTime.formatIso(yield* DateTime.now);
            const runScope = {
              environmentId: owner.environmentId,
              ownerScope: owner.ownerScope,
              conversationId: run.conversationId,
            };
            const evidenceMessageId = steered.length
              ? steered.at(-1)!.inputMessageId
              : run.inputMessageId;
            const currentTurnUserText = steered.length ? steered.at(-1)!.input : contextBasisInput;
            // Silent-use / emergency utterances must never promote a global
            // preference (Wave 2D preference guard).
            if (
              isSilentUseUtterance(currentTurnUserText) &&
              input.action === "record" &&
              input.kind === "preference"
            ) {
              return yield* new UnifiedMemoryStore.SilanMemoryStoreError({
                reason: "invalidChange",
              });
            }
            const deterministicId = SilanMemoryId.make(
              `mem-${(yield* digest.digestHex(
                Digest.sha256,
                runtimeEncoder.encode(commandId),
              )).slice(0, 24)}`,
            );
            const resolveSaveScope = (
              scope: "global" | "space" | "conversation",
              spaceId: SilanSpaceId | undefined,
            ): Effect.Effect<SilanMemoryScope, UnifiedMemoryStore.SilanMemoryStoreError> => {
              if (actorBotProfile) {
                if (scope === "global") {
                  return Effect.fail(
                    new UnifiedMemoryStore.SilanMemoryStoreError({ reason: "invalidChange" }),
                  );
                }
                const targetSpace = conversation.spaceId ?? null;
                const canScopeToSpace =
                  targetSpace !== null &&
                  (actorBotProfile.spaceRole !== null ||
                    actorBotProfile.bot.spaceId === targetSpace);
                if (scope === "space" && !canScopeToSpace) {
                  return Effect.fail(
                    new UnifiedMemoryStore.SilanMemoryStoreError({ reason: "invalidChange" }),
                  );
                }
                return Effect.succeed(
                  canScopeToSpace && targetSpace !== null
                    ? {
                        kind: "botInSpace",
                        botId: actorBotProfile.bot.id,
                        spaceId: targetSpace,
                      }
                    : { kind: "bot", botId: actorBotProfile.bot.id },
                );
              }
              if (scope === "space") {
                return Effect.succeed({ kind: "space", spaceId: spaceId ?? conversation.spaceId! });
              }
              if (scope === "conversation") {
                return Effect.succeed({
                  kind: "conversation",
                  conversationId: run.conversationId,
                  ...(conversation.spaceId ? { spaceId: conversation.spaceId } : {}),
                });
              }
              return Effect.succeed({ kind: "global" });
            };
            const captureSource = experiences.captureMessage(runScope, evidenceMessageId, now).pipe(
              Effect.map(
                (ref) =>
                  ({
                    kind: "userMessage",
                    id: ref.experienceId,
                    revision: ref.experienceRevision,
                  }) as const,
              ),
              Effect.catchTags({
                SilanExperienceSourceNotFoundError: () =>
                  Effect.fail(
                    new UnifiedMemoryStore.SilanMemoryStoreError({
                      reason: "invalidChange",
                    }),
                  ),
              }),
            );
            // Runs inside the saveMemory tool span; untraced avoids duplicate per-call child spans.
            const resolveNoteAnchor = Effect.fnUntraced(function* (
              noteObjectId: SilanWorkObjectId | undefined,
              noteBlockId: SilanNoteBlockId | undefined,
            ) {
              if (noteObjectId === undefined) return undefined;
              const [noteRow] = yield* sql<{
                readonly revision: number;
                readonly spaceId: string | null;
              }>`
                SELECT o.revision, o.space_id AS spaceId
                FROM silan_work_objects AS o
                JOIN silan_note_pages AS p
                  ON p.environment_id = o.environment_id
                 AND p.owner_scope = o.owner_scope
                 AND p.object_id = o.object_id
                WHERE o.environment_id = ${owner.environmentId}
                  AND o.owner_scope = ${owner.ownerScope}
                  AND o.object_id = ${noteObjectId}
                  AND o.kind = 'note'
                  AND o.lifecycle <> 'deleted'
                LIMIT 1
              `.pipe(Effect.orDie);
              if (!noteRow) {
                return yield* new SilanValidationError({ reason: "invalidNoteReference" });
              }
              const activeSpaceId = conversation.spaceId ?? null;
              if (noteRow.spaceId !== null && noteRow.spaceId !== activeSpaceId) {
                return yield* new SilanAccessDeniedError({});
              }
              if (noteBlockId !== undefined) {
                const [blockRow] = yield* sql<{ readonly present: number }>`
                  SELECT 1 AS present
                  FROM silan_note_blocks
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND object_id = ${noteObjectId}
                    AND block_id = ${noteBlockId}
                    AND block_json IS NOT NULL
                  LIMIT 1
                `.pipe(Effect.orDie);
                if (!blockRow) {
                  return yield* new SilanValidationError({ reason: "invalidNoteReference" });
                }
              }
              return {
                kind: "note" as const,
                id: noteObjectId,
                revision: SilanRevision.make(noteRow.revision),
                ...(noteBlockId !== undefined ? { blockId: noteBlockId } : {}),
              };
            });
            let committedEpoch: number | undefined;
            const bumpEpoch = Effect.gen(function* () {
              const next = yield* store.advanceEpoch(owner, now);
              if (!(yield* runs.advanceContextEpoch(run, job.lease, next))) {
                return yield* new SilanAccessDeniedError({});
              }
              committedEpoch = next;
            });
            const markJournalCommitted = Effect.gen(function* () {
              const action = yield* SilanJournalCommand;
              if (action?.commandId !== commandId) return;
              const [updated] = yield* sql`
                UPDATE silan_action_journal SET state = 'committed'
                WHERE command_id = ${commandId} AND principal_id = ${owner.principalId}
                  AND state = 'executing'
                  AND run_id = ${action.job.runId} AND lease = ${action.job.lease}
                RETURNING command_id
              `.pipe(Effect.orDie);
              if (!updated) return yield* new SilanAccessDeniedError({});
            });

            let result: SilanSaveMemoryActionResult;
            if (input.action === "record") {
              const userMessageSource = yield* captureSource;
              const noteAnchor = yield* resolveNoteAnchor(input.noteObjectId, input.noteBlockId);
              const resolvedScope = yield* resolveSaveScope(input.scope, input.spaceId);
              const entry = yield* unifiedMemory.record(owner, {
                id: deterministicId,
                turnText: currentTurnUserText,
                scope: resolvedScope,
                conversationId: run.conversationId,
                kind: input.kind,
                origin: actorBotProfile ? "botObserved" : input.origin,
                author: actorBotProfile
                  ? { kind: "bot", botId: actorBotProfile.bot.id }
                  : { kind: "silan" },
                ...(input.summary !== undefined ? { summary: input.summary } : {}),
                body: input.text,
                ...(input.tags !== undefined ? { tags: input.tags } : {}),
                ...(input.inferenceCategory !== undefined
                  ? { inferenceCategory: input.inferenceCategory }
                  : {}),
                source: noteAnchor ?? userMessageSource,
                ...(noteAnchor !== undefined
                  ? { supportingSources: [userMessageSource], reference: noteAnchor }
                  : {}),
                evidenceQuote: input.quote,
                ...(input.replacesMemoryId !== undefined && !actorBotProfile
                  ? {
                      replacesMemoryId: input.replacesMemoryId,
                      transitionUserSaid: currentTurnUserText,
                    }
                  : {}),
                now,
              });
              if (entry.status === "active") {
                yield* bumpEpoch;
                trackMemoryAccess({
                  actorKind,
                  ...actorBotProp,
                  conversationId: run.conversationId,
                  runId: run.id,
                  memoryId: entry.id,
                  memoryRevision: entry.revision,
                  layer: "L2",
                  accessKind: "written",
                  sourceSpaceId: UnifiedMemoryStore.entrySpaceId(entry.scope),
                  targetSpaceId: conversation.spaceId ?? null,
                });
              }
              let savedTemporal = undefined;
              if (input.temporal !== undefined) {
                const temporalResult = yield* memoryTemporal
                  .setTemporal(owner, {
                    memoryId: entry.id,
                    temporal: toTemporalInput(input.temporal, contextBasisTimeZone ?? "UTC"),
                    now,
                  })
                  .pipe(
                    Effect.catchTags({
                      SilanMemoryTemporalError: () =>
                        Effect.fail(
                          new UnifiedMemoryStore.SilanMemoryStoreError({
                            reason: "invalidChange",
                          }),
                        ),
                    }),
                  );
                savedTemporal = temporalResult.item?.temporal ?? null;
              }
              result = {
                entry,
                ...(savedTemporal !== undefined ? { temporal: savedTemporal } : {}),
              };
            } else if (input.action === "revise") {
              if (actorBotProfile) {
                const existing = yield* unifiedMemory.get(owner, input.memoryId);
                if (
                  !existing ||
                  (existing.scope.kind !== "bot" && existing.scope.kind !== "botInSpace") ||
                  existing.scope.botId !== actorBotProfile.bot.id
                ) {
                  return yield* new UnifiedMemoryStore.SilanMemoryStoreError({
                    reason: "invalidChange",
                  });
                }
              }
              const userMessageSource = yield* captureSource;
              const noteAnchor = yield* resolveNoteAnchor(input.noteObjectId, input.noteBlockId);
              const revisedScope =
                input.scope !== undefined
                  ? yield* resolveSaveScope(input.scope, input.spaceId)
                  : undefined;
              const entry = yield* unifiedMemory.revise(owner, {
                memoryId: input.memoryId,
                expectedRevision: input.expectedRevision,
                nextId: deterministicId,
                conversationId: run.conversationId,
                turnText: currentTurnUserText,
                author: actorBotProfile
                  ? { kind: "bot", botId: actorBotProfile.bot.id }
                  : { kind: "silan" },
                ...(revisedScope !== undefined ? { scope: revisedScope } : {}),
                ...(input.kind !== undefined ? { kind: input.kind } : {}),
                ...(actorBotProfile
                  ? { origin: "botObserved" as const }
                  : input.origin !== undefined
                    ? { origin: input.origin }
                    : {}),
                ...(input.summary !== undefined ? { summary: input.summary } : {}),
                body: input.text,
                ...(input.tags !== undefined ? { tags: input.tags } : {}),
                ...(input.inferenceCategory !== undefined
                  ? { inferenceCategory: input.inferenceCategory }
                  : {}),
                source: noteAnchor ?? userMessageSource,
                ...(noteAnchor !== undefined
                  ? { supportingSources: [userMessageSource], reference: noteAnchor }
                  : {}),
                evidenceQuote: input.quote,
                transitionUserSaid: currentTurnUserText,
                now,
              });
              yield* bumpEpoch;
              if (entry.status === "active") {
                trackMemoryAccess({
                  actorKind,
                  ...actorBotProp,
                  conversationId: run.conversationId,
                  runId: run.id,
                  memoryId: entry.id,
                  memoryRevision: entry.revision,
                  layer: "L2",
                  accessKind: "written",
                  sourceSpaceId: UnifiedMemoryStore.entrySpaceId(entry.scope),
                  targetSpaceId: conversation.spaceId ?? null,
                });
              }
              let savedTemporal = undefined;
              if (input.temporal !== undefined) {
                const temporalResult = yield* memoryTemporal
                  .setTemporal(owner, {
                    memoryId: entry.id,
                    temporal:
                      input.temporal === null
                        ? null
                        : toTemporalInput(input.temporal, contextBasisTimeZone ?? "UTC"),
                    now,
                  })
                  .pipe(
                    Effect.catchTags({
                      SilanMemoryTemporalError: () =>
                        Effect.fail(
                          new UnifiedMemoryStore.SilanMemoryStoreError({
                            reason: "invalidChange",
                          }),
                        ),
                    }),
                  );
                savedTemporal = temporalResult.item?.temporal ?? null;
              }
              result = {
                entry,
                ...(savedTemporal !== undefined ? { temporal: savedTemporal } : {}),
              };
            } else if (actorBotProfile) {
              return yield* new UnifiedMemoryStore.SilanMemoryStoreError({
                reason: "invalidChange",
              });
            } else if (input.action === "retract") {
              const entry = yield* unifiedMemory.retract(owner, {
                memoryId: input.memoryId,
                expectedRevision: input.expectedRevision,
                now,
              });
              if (
                verifyUserRetractGuard({
                  action: "retract",
                  quote: input.quote,
                  userEvidenceText: steered.length ? steered.at(-1)!.input : contextBasisInput,
                })
              ) {
                authorizeRetraction(input.memoryId);
              }
              yield* bumpEpoch;
              result = { entry };
            } else if (input.memoryId !== undefined && input.expectedRevision !== undefined) {
              const existing = yield* unifiedMemory.get(owner, input.memoryId);
              if (!existing) {
                return yield* new UnifiedMemoryStore.SilanMemoryStoreError({
                  reason: "notFound",
                });
              }
              const entry = yield* unifiedMemory.retract(owner, {
                memoryId: input.memoryId,
                expectedRevision: input.expectedRevision,
                now,
              });
              const blockAuthorized = verifyUserRetractGuard({
                action: "block",
                quote: input.quote,
                userEvidenceText: steered.length ? steered.at(-1)!.input : contextBasisInput,
              });
              if (blockAuthorized) {
                authorizeRetraction(input.memoryId);
              }
              const ruleKey =
                existing.ruleKey ??
                (existing.inferenceCategory
                  ? `inference:${existing.inferenceCategory}`
                  : input.inferenceCategory
                    ? `inference:${input.inferenceCategory}`
                    : `memory:${existing.lineageId}`);
              const retractedSiblings = yield* unifiedMemory.retractByRuleKey(owner, {
                scopeKind: "global",
                scopeId: "",
                ruleKey,
                excludeMemoryId: input.memoryId,
                now,
              });
              if (blockAuthorized) {
                for (const sibling of retractedSiblings) {
                  authorizeRetraction(sibling.id);
                }
              }
              yield* unifiedMemory.upsertSuppression(owner, {
                scopeKind: "global",
                scopeId: "global",
                ruleKey,
                mode: "block",
                evidenceCutoffSequence: 0,
                now,
              });
              yield* bumpEpoch;
              result = { entry };
            } else {
              const category = input.inferenceCategory!;
              const ruleKey = `inference:${category}`;
              const blockAuthorized = verifyUserRetractGuard({
                action: "block",
                quote: input.quote,
                userEvidenceText: steered.length ? steered.at(-1)!.input : contextBasisInput,
              });
              const retractedSiblings = yield* unifiedMemory.retractByRuleKey(owner, {
                scopeKind: "global",
                scopeId: "",
                ruleKey,
                now,
              });
              if (blockAuthorized) {
                for (const sibling of retractedSiblings) {
                  authorizeRetraction(sibling.id);
                }
              }
              yield* unifiedMemory.upsertSuppression(owner, {
                scopeKind: "global",
                scopeId: "global",
                ruleKey,
                mode: "block",
                evidenceCutoffSequence: 0,
                now,
              });
              yield* bumpEpoch;
              result = { blocked: true, category };
            }
            yield* markJournalCommitted;
            return { owner, result, committedEpoch };
          }),
        )
        .pipe(
          Effect.catchTags({ SqlError: Effect.die }),
          Effect.tap(({ owner, committedEpoch }) => {
            if (committedEpoch !== undefined) {
              advanceNextEpoch(
                committedEpoch,
                input.action === "record" || input.action === "revise",
              );
            }
            return service.publishMemoryChanged(owner);
          }),
          Effect.map(({ result }) => result),
        ),
    setConversationTitle: (input) =>
      service.setRunConversationTitle(job, run, {
        ...input,
        commandId,
      }),
    listCredentials: (input) =>
      service.listRunCredentials(job, run, conversation.spaceId ?? null, input),
    requestCredential: (input) => service.requestRunCredential(job, run, commandId, input),
    loadMaterial: (id) =>
      outbox
        .transaction(
          Effect.gen(function* () {
            const owner = yield* fenceRunning(job, run);
            const material = (yield* runs.materials(run.id, true)).find(
              (material) => material.materialId === id,
            );
            if (material !== undefined) return { material };
            return yield* store.inspectFoundMaterial(owner, run.id, id);
          }),
        )
        .pipe(
          Effect.mapError((error) =>
            error === "accessChanged" ? ("denied" as const) : ("failed" as const),
          ),
        ),
  };
}
