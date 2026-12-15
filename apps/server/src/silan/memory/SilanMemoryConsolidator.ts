import {
  DEFAULT_SILAN_MEMORY_CONSOLIDATION_SETTINGS,
  type SilanMemoryConsolidationSettings,
} from "@t3tools/contracts";
import { SilanMemoryId, type SilanConversationId } from "@t3tools/contracts/silan/domain";
import {
  SilanMemoryConsolidationBatchId,
  type SilanMemoryConsolidationBatch,
  type SilanMemoryConsolidationMode,
  type SilanMemoryConsolidationOperation,
  type SilanMemoryConsolidationScope,
  type SilanMemoryConsolidationStatus,
  type SilanMemoryConsolidationTrigger,
  type SilanMemoryRestorationId,
  type SilanMemoryRestorationRecord,
} from "@t3tools/contracts/silan/memory";
import {
  SilanMemoryConsolidationError,
  type SilanListConsolidationRunsInput,
} from "@t3tools/contracts/silan/protocol";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerSettings } from "../ports/HostPort.ts";
import { SilanPrompts } from "../context/SilanPrompts.ts";
import { SilanStore, type SilanOwner } from "../foundation/SilanStore.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import { makeMemoryAntiDelete } from "./consolidation/antiDelete.ts";
import { makeConsolidationBatchStore } from "./consolidation/batchStore.ts";
import { makeDeterministicPass } from "./consolidation/deterministicPass.ts";
import { makeConsolidationModelCall } from "./consolidation/modelCall.ts";
import {
  batchFromRow,
  buildLlmSummary,
  decodeDailyUsage,
  restorationFromRow,
  type BatchRow,
  type IdleConsolidationEligibility,
  type RestorationRow,
  type RunMemoryGuard,
} from "./consolidation/shared.ts";
import { makeConsolidationUndoAndApply } from "./consolidation/undoAndApply.ts";
import {
  parseConsolidationDraftJson,
  protectedMemoryReasonForConsolidation,
  validateConsolidationDraft,
} from "./SilanMemoryGuard.ts";
import { SilanMemoryStore } from "./SilanMemoryStore.ts";
import { makeMemoryStoreShared } from "./store/shared.ts";
import { entryFromRow, type SilanMemoryOwner } from "./store/types.ts";

export type { RunMemoryGuard };

const SILAN_CONSOLIDATION_IDLE_DELAY_MS = 10 * 60_000;
const DEFAULT_LIST_LIMIT = 20;
const MAX_LIST_LIMIT = 100;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const prompts = yield* SilanPrompts;
  const store = yield* SilanStore;
  const model = yield* SilanModelDriver;
  const settingsService = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
  );
  const memoryStore = Option.getOrUndefined(yield* Effect.serviceOption(SilanMemoryStore));
  const shared = makeMemoryStoreShared({ sql, random });
  const antiDelete = makeMemoryAntiDelete({ sql, random, store, shared });
  if (memoryStore) {
    yield* Effect.acquireRelease(
      Effect.sync(() => memoryStore.observePreRemovals(antiDelete.handlePreRemovalEvent)),
      (unsubscribe) => Effect.sync(unsubscribe),
    );
  }
  const undoAndApply = makeConsolidationUndoAndApply({ sql, random, store, shared });
  const batches = makeConsolidationBatchStore({ sql, shared });
  const deterministicPass = makeDeterministicPass({ sql, random, store, shared, batches });
  const modelCall = makeConsolidationModelCall({ model, prompts });

  const readConsolidationSettings = Effect.fn("SilanMemoryConsolidator.readSettings")(function* () {
    if (!settingsService) return DEFAULT_SILAN_MEMORY_CONSOLIDATION_SETTINGS;
    return yield* settingsService.getSettings.pipe(
      Effect.map((settings) => settings.silanMemoryConsolidation),
      Effect.orElseSucceed(() => DEFAULT_SILAN_MEMORY_CONSOLIDATION_SETTINGS),
    );
  });

  const nowIsoString = (explicit?: string) =>
    explicit !== undefined
      ? Effect.succeed(explicit)
      : DateTime.now.pipe(Effect.map((now) => DateTime.formatIso(now)));

  const syncFtsIndex = Effect.fn("SilanMemoryConsolidator.syncFtsIndex")(
    (owner: SilanMemoryOwner) => batches.syncFtsIndexInTx(owner),
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const getDailyBudgetUsage = Effect.fn("SilanMemoryConsolidator.getDailyBudgetUsage")(function* (
    owner: SilanMemoryOwner,
    now?: string,
    overrideSettings?: SilanMemoryConsolidationSettings,
  ) {
    const iso = yield* nowIsoString(now);
    const usageDay = iso.slice(0, 10);
    const config = overrideSettings ?? (yield* readConsolidationSettings());
    const [row] = yield* sql<{
      readonly calls: number;
      readonly tokens: number;
      readonly costUsd: number;
    }>`
      SELECT
        count(*) AS calls,
        coalesce(sum(input_tokens + output_tokens), 0) AS tokens,
        coalesce(sum(cost_usd), 0) AS costUsd
      FROM silan_memory_consolidation_batches
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND mode = 'llm'
        AND usage_day = ${usageDay}
        AND status IN ('applied', 'noop', 'undone', 'failed')
    `.pipe(Effect.orDie);
    const calls = row?.calls ?? 0;
    const tokens = row?.tokens ?? 0;
    const costUsd = Number((row?.costUsd ?? 0).toFixed(6));
    const budgetExceeded =
      calls >= config.dailyMaxCalls ||
      tokens >= config.dailyMaxTokens ||
      costUsd >= config.dailyMaxCostUsd;
    return decodeDailyUsage({
      usageDay,
      calls,
      tokens,
      costUsd,
      maxCalls: config.dailyMaxCalls,
      maxTokens: config.dailyMaxTokens,
      maxCostUsd: config.dailyMaxCostUsd,
      budgetExceeded,
    });
  });

  const runLlmConsolidation = Effect.fn("SilanMemoryConsolidator.runLlmConsolidation")(function* (
    owner: SilanOwner,
    options: {
      readonly trigger: SilanMemoryConsolidationTrigger;
      readonly scope?: SilanMemoryConsolidationScope | undefined;
      readonly conversationId?: SilanConversationId | undefined;
      readonly latestOrdinal?: number | undefined;
      readonly now?: string | undefined;
    },
  ) {
    const now = yield* nowIsoString(options.now);
    const usageDay = now.slice(0, 10);
    if (options.scope?.kind === "space") {
      const exists = yield* shared.spaceExists(owner, options.scope.spaceId);
      if (!exists) {
        return yield* new SilanMemoryConsolidationError({ reason: "spaceNotFound" });
      }
    }

    const config = yield* readConsolidationSettings();
    const dailyUsage = yield* getDailyBudgetUsage(owner, now, config);
    if (dailyUsage.budgetExceeded) {
      return yield* new SilanMemoryConsolidationError({ reason: "budgetExceeded" });
    }

    const activeRows = yield* batches.loadActiveRowsInScope(owner, options.scope);
    const allEntries = activeRows.map((row) => entryFromRow(row));
    const eligibleEntries = allEntries.filter(
      (entry) => protectedMemoryReasonForConsolidation(entry) === null,
    );

    if (eligibleEntries.length === 0) {
      const batchId = SilanMemoryConsolidationBatchId.make(yield* random.uuidV4());
      const committed = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const batch = yield* batches.insertBatchRow({
              batchId,
              owner,
              trigger: options.trigger,
              mode: "llm",
              status: "noop",
              scope: options.scope ?? null,
              conversationId: options.conversationId ?? null,
              summary: "No eligible memories to consolidate.",
              operations: [],
              snapshots: [],
              model: null,
              usageDay,
              inputTokens: 0,
              outputTokens: 0,
              costUsd: 0,
              createdAt: now,
            });
            yield* batches.upsertWatermark(owner, {
              conversationId: options.conversationId ?? "",
              lastConsolidatedOrdinal: options.latestOrdinal ?? 0,
              now,
            });
            return { batch, scopeContextEpoch: yield* store.readEpoch(owner) };
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      return { batch: committed.batch, dailyUsage, scopeContextEpoch: committed.scopeContextEpoch };
    }

    const expectedRevisions = new Map<SilanMemoryId, number>(
      allEntries.map((entry) => [entry.id, entry.revision]),
    );
    const modelResult = yield* modelCall.callConsolidationModel(eligibleEntries);
    const batchId = SilanMemoryConsolidationBatchId.make(yield* random.uuidV4());

    const recordRejectedDraft = (detail: string) =>
      sql
        .withTransaction(
          batches.insertBatchRow({
            batchId,
            owner,
            trigger: options.trigger,
            mode: "llm",
            status: "failed",
            scope: options.scope ?? null,
            conversationId: options.conversationId ?? null,
            summary: `Rejected draft: ${detail}`.slice(0, 400),
            operations: [],
            snapshots: [],
            model: modelResult.model,
            usageDay,
            inputTokens: modelResult.inputTokens,
            outputTokens: modelResult.outputTokens,
            costUsd: modelResult.costUsd,
            createdAt: now,
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die }));

    if (modelResult.sawToolCall) {
      const detail = "Consolidation model attempted to invoke a tool in reply-only mode.";
      yield* recordRejectedDraft(detail);
      return yield* new SilanMemoryConsolidationError({ reason: "invalidDraft", detail });
    }

    const parsed = parseConsolidationDraftJson(modelResult.rawText);
    const validated = parsed.ok
      ? validateConsolidationDraft(parsed.value, allEntries)
      : ({
          valid: false as const,
          issues: [{ code: "invalidJson" as const, message: parsed.message }],
        } as const);

    if (!validated.valid) {
      const detail = validated.issues
        .map((issue) => issue.message)
        .join("; ")
        .slice(0, 360);
      yield* recordRejectedDraft(detail);
      return yield* new SilanMemoryConsolidationError({ reason: "invalidDraft", detail });
    }

    const committed = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const { appliedOps, snapshots } =
            validated.operations.length > 0
              ? yield* undoAndApply.applyValidatedDraftInTx(owner, {
                  batchId,
                  expectedRevisions,
                  operations: validated.operations,
                  now,
                })
              : { appliedOps: [] as SilanMemoryConsolidationOperation[], snapshots: [] };
          const status: SilanMemoryConsolidationStatus = snapshots.length > 0 ? "applied" : "noop";
          const batch = yield* batches.insertBatchRow({
            batchId,
            owner,
            trigger: options.trigger,
            mode: "llm",
            status,
            scope: options.scope ?? null,
            conversationId: options.conversationId ?? null,
            summary: buildLlmSummary(validated.summary, appliedOps),
            operations: appliedOps,
            snapshots,
            model: modelResult.model,
            usageDay,
            inputTokens: modelResult.inputTokens,
            outputTokens: modelResult.outputTokens,
            costUsd: modelResult.costUsd,
            createdAt: now,
          });
          yield* batches.upsertWatermark(owner, {
            conversationId: options.conversationId ?? "",
            lastConsolidatedOrdinal: options.latestOrdinal ?? 0,
            now,
          });
          const scopeContextEpoch =
            snapshots.length > 0
              ? yield* store.advanceEpoch(owner, now)
              : yield* store.readEpoch(owner);
          return { batch, scopeContextEpoch };
        }),
      )
      .pipe(Effect.catchTags({ SqlError: Effect.die }));

    const updatedUsage = yield* getDailyBudgetUsage(owner, now, config);
    return {
      batch: committed.batch,
      dailyUsage: updatedUsage,
      scopeContextEpoch: committed.scopeContextEpoch,
    };
  });

  const runManualConsolidation = Effect.fn("SilanMemoryConsolidator.runManualConsolidation")(
    function* (
      owner: SilanOwner,
      input: {
        readonly scope?: SilanMemoryConsolidationScope | undefined;
        readonly mode?: SilanMemoryConsolidationMode | undefined;
        readonly now?: string | undefined;
      } = {},
    ) {
      const now = yield* nowIsoString(input.now);
      const requestedMode = input.mode ?? "llm";

      if (requestedMode === "llm") {
        const usage = yield* getDailyBudgetUsage(owner, now);
        if (usage.budgetExceeded) {
          return yield* new SilanMemoryConsolidationError({ reason: "budgetExceeded" });
        }
      }

      const deterministic = yield* deterministicPass.runDeterministicPass(owner, {
        trigger: "manual",
        scope: input.scope,
        now,
      });

      if (requestedMode === "deterministic") {
        return {
          batch: deterministic.batch!,
          dailyUsage: yield* getDailyBudgetUsage(owner, now),
          scopeContextEpoch: deterministic.scopeContextEpoch,
        };
      }

      const llm = yield* runLlmConsolidation(owner, {
        trigger: "manual",
        scope: input.scope,
        now,
      });

      return {
        batch: llm.batch,
        ...(deterministic.mutatedEntries && deterministic.batch
          ? { deterministicBatch: deterministic.batch }
          : {}),
        dailyUsage: llm.dailyUsage,
        scopeContextEpoch: llm.scopeContextEpoch,
      };
    },
  );

  const checkIdleEligibility = Effect.fn("SilanMemoryConsolidator.checkIdleEligibility")(function* (
    owner: SilanMemoryOwner,
    conversationId: SilanConversationId,
    now?: string,
  ): Effect.fn.Return<IdleConsolidationEligibility> {
    const nowIso = yield* nowIsoString(now);
    const nowMs = Date.parse(nowIso);

    const [msgRow] = yield* sql<{
      readonly latestOrdinal: number | null;
      readonly latestMessageAt: string | null;
    }>`
      SELECT max(ordinal) AS latestOrdinal, max(created_at) AS latestMessageAt
      FROM silan_conversation_messages
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND conversation_id = ${conversationId}
    `.pipe(Effect.orDie);

    const [runRow] = yield* sql<{ readonly latestRunAt: string | null }>`
      SELECT max(created_at) AS latestRunAt
      FROM silan_runs
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND conversation_id = ${conversationId}
    `.pipe(Effect.orDie);

    const lastActivityAt =
      runRow?.latestRunAt &&
      (!msgRow?.latestMessageAt || runRow.latestRunAt > msgRow.latestMessageAt)
        ? runRow.latestRunAt
        : (msgRow?.latestMessageAt ?? runRow?.latestRunAt ?? null);

    if (lastActivityAt !== null) {
      const elapsedMs = nowMs - Date.parse(lastActivityAt);
      if (elapsedMs < SILAN_CONSOLIDATION_IDLE_DELAY_MS) {
        return {
          eligible: false,
          retryAfterMs: Math.max(1, SILAN_CONSOLIDATION_IDLE_DELAY_MS - elapsedMs),
        };
      }
    }

    const latestOrdinal = msgRow?.latestOrdinal ?? 0;
    const [watermark] = yield* sql<{ readonly lastConsolidatedOrdinal: number }>`
      SELECT last_consolidated_ordinal AS lastConsolidatedOrdinal
      FROM silan_memory_consolidation_watermarks
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND conversation_id = ${conversationId}
      LIMIT 1
    `.pipe(Effect.orDie);

    if (watermark && latestOrdinal <= watermark.lastConsolidatedOrdinal) {
      return { eligible: false, retryAfterMs: 0, skip: true };
    }
    return { eligible: true, latestOrdinal };
  });

  const runIdleConsolidation = Effect.fn("SilanMemoryConsolidator.runIdleConsolidation")(function* (
    owner: SilanOwner,
    input: {
      readonly conversationId: SilanConversationId;
      readonly now?: string | undefined;
    },
  ) {
    const now = yield* nowIsoString(input.now);
    const eligibility = yield* checkIdleEligibility(owner, input.conversationId, now);
    if (!eligibility.eligible) {
      return {
        ran: false as const,
        retryAfterMs: eligibility.retryAfterMs,
        skip: eligibility.skip ?? false,
        mutated: false,
      };
    }

    const deterministic = yield* deterministicPass.runDeterministicPass(owner, {
      trigger: "idle",
      conversationId: input.conversationId,
      latestOrdinal: eligibility.latestOrdinal,
      now,
    });

    let llmBatch: SilanMemoryConsolidationBatch | null = null;
    let mutated = deterministic.mutatedEntries;
    const config = yield* readConsolidationSettings();
    if (config.llmEnabled) {
      const llmOutcome = yield* runLlmConsolidation(owner, {
        trigger: "idle",
        conversationId: input.conversationId,
        latestOrdinal: eligibility.latestOrdinal,
        now,
      }).pipe(
        Effect.catchTags({
          SilanMemoryConsolidationError: (error) =>
            Effect.logWarning("Silan idle LLM consolidation skipped", {
              reason: error.reason,
              conversationId: input.conversationId,
            }).pipe(Effect.as(null)),
        }),
      );
      if (llmOutcome) {
        llmBatch = llmOutcome.batch;
        if (llmOutcome.batch.status === "applied") mutated = true;
      }
    }

    return { ran: true as const, deterministicBatch: deterministic.batch, llmBatch, mutated };
  });

  const listConsolidationRuns = Effect.fn("SilanMemoryConsolidator.listConsolidationRuns")(
    function* (owner: SilanMemoryOwner, input: SilanListConsolidationRunsInput = {}) {
      const limit = Math.min(Math.max(input.limit ?? DEFAULT_LIST_LIMIT, 1), MAX_LIST_LIMIT);
      const batchRows = yield* sql<BatchRow>`
        SELECT
          position,
          batch_id AS batchId,
          environment_id AS environmentId,
          owner_scope AS ownerScope,
          trigger,
          mode,
          status,
          scope_kind AS scopeKind,
          space_id AS spaceId,
          conversation_id AS conversationId,
          summary,
          operations_json AS operationsJson,
          snapshots_json AS snapshotsJson,
          model,
          usage_day AS usageDay,
          input_tokens AS inputTokens,
          output_tokens AS outputTokens,
          cost_usd AS costUsd,
          created_at AS createdAt,
          undone_at AS undoneAt
        FROM silan_memory_consolidation_batches
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          ${input.before === undefined ? sql`` : sql`AND position < ${input.before}`}
        ORDER BY position DESC
        LIMIT ${limit + 1}
      `.pipe(Effect.orDie);
      const batchPage = batchRows.slice(0, limit);
      const nextCursor = batchRows.length > limit ? (batchPage.at(-1)?.position ?? null) : null;

      let restorations: SilanMemoryRestorationRecord[] = [];
      let restorationsNextCursor: number | null = null;
      if (input.includeRestorations !== false) {
        const restRows = yield* sql<RestorationRow>`
          SELECT
            position,
            restoration_id AS restorationId,
            environment_id AS environmentId,
            owner_scope AS ownerScope,
            conversation_id AS conversationId,
            run_id AS runId,
            memory_id AS memoryId,
            lineage_id AS lineageId,
            restored_revision AS restoredRevision,
            previous_status AS previousStatus,
            attempted_action AS attemptedAction,
            reason,
            memory_summary AS memorySummary,
            memory_body AS memoryBody,
            acknowledged_at AS acknowledgedAt,
            created_at AS createdAt
          FROM silan_memory_restorations
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            ${input.restorationsBefore === undefined ? sql`` : sql`AND position < ${input.restorationsBefore}`}
          ORDER BY position DESC
          LIMIT ${limit + 1}
        `.pipe(Effect.orDie);
        const restPage = restRows.slice(0, limit);
        restorations = restPage.map(restorationFromRow);
        restorationsNextCursor =
          restRows.length > limit ? (restPage.at(-1)?.position ?? null) : null;
      }

      return {
        batches: batchPage.map(batchFromRow),
        nextCursor,
        restorations,
        restorationsNextCursor,
        dailyUsage: yield* getDailyBudgetUsage(owner),
      };
    },
  );

  const acknowledgeRestoration = Effect.fn("SilanMemoryConsolidator.acknowledgeRestoration")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly restorationId: SilanMemoryRestorationId;
        readonly now?: string | undefined;
      },
    ) {
      const now = yield* nowIsoString(input.now);
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const [existing] = yield* sql<RestorationRow>`
              SELECT
                position,
                restoration_id AS restorationId,
                environment_id AS environmentId,
                owner_scope AS ownerScope,
                conversation_id AS conversationId,
                run_id AS runId,
                memory_id AS memoryId,
                lineage_id AS lineageId,
                restored_revision AS restoredRevision,
                previous_status AS previousStatus,
                attempted_action AS attemptedAction,
                reason,
                memory_summary AS memorySummary,
                memory_body AS memoryBody,
                acknowledged_at AS acknowledgedAt,
                created_at AS createdAt
              FROM silan_memory_restorations
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND restoration_id = ${input.restorationId}
              LIMIT 1
            `;
            if (!existing) {
              return { acknowledged: false, newlyAcknowledged: false, restoration: null };
            }
            if (existing.acknowledgedAt !== null) {
              return {
                acknowledged: true,
                newlyAcknowledged: false,
                restoration: restorationFromRow(existing),
              };
            }
            yield* sql`
              UPDATE silan_memory_restorations
              SET acknowledged_at = ${now}
              WHERE position = ${existing.position}
            `;
            return {
              acknowledged: true,
              newlyAcknowledged: true,
              restoration: restorationFromRow({ ...existing, acknowledgedAt: now }),
            };
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
    },
  );

  const hasFtsEntry = Effect.fn("SilanMemoryConsolidator.hasFtsEntry")(function* (
    owner: SilanMemoryOwner,
    memoryId: SilanMemoryId,
  ) {
    const [row] = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present
      FROM silan_memory_entry_fts
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND memory_id = ${memoryId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row !== undefined;
  });

  return {
    syncFtsIndex,
    getDailyBudgetUsage,
    runDeterministicPass: deterministicPass.runDeterministicPass,
    runLlmConsolidation,
    runManualConsolidation,
    checkIdleEligibility,
    runIdleConsolidation,
    undoConsolidationBatch: undoAndApply.undoConsolidationBatch,
    listConsolidationRuns,
    acknowledgeRestoration,
    beginRunMemoryGuard: antiDelete.beginRunMemoryGuard,
    reconcilePostRun: antiDelete.reconcilePostRun,
    recordClientIntentionalRemoval: antiDelete.recordClientIntentionalRemoval,
    hasFtsEntry,
  };
});

export class SilanMemoryConsolidator extends Context.Service<
  SilanMemoryConsolidator,
  Effect.Success<typeof make>
>()("t3/silan/memory/SilanMemoryConsolidator") {}

export const layer = Layer.effect(SilanMemoryConsolidator, make);
