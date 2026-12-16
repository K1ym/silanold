// Wave 2D — spoken conversational control triggers (停 / 算了 / 别用… / 删掉).
// Detection is deliberately strict: only short, unambiguous control utterances
// resolve ("别用文言文写" and "把第三段删掉" are never hijacked). Mutations reuse
// the same store/delegation/memory service paths as the regular surfaces.

import { CommandId } from "@t3tools/contracts";
import type {
  SilanConversationId,
  SilanMemoryId,
  SilanRunId,
} from "@t3tools/contracts/silan/domain";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SilanActionGate, SilanRunAuthority } from "../execution/SilanActionGate.ts";
import type { SilanDelegationService } from "../execution/SilanDelegationService.ts";
import type { SilanWorkPolicy } from "../execution/SilanWorkPolicy.ts";
import type { SilanJob, SilanOutbox } from "../foundation/SilanOutbox.ts";
import { deleteQueuedRows, listQueuedRows } from "../foundation/SilanQueue.ts";
import type { SilanRunScope, SilanRunStore } from "../foundation/SilanRunStore.ts";
import type { SilanCaller, SilanOwner, SilanStore } from "../foundation/SilanStore.ts";
import type { SilanMemoryConsolidator } from "../memory/SilanMemoryConsolidator.ts";
import type * as UnifiedMemoryStore from "../memory/SilanMemoryStore.ts";
import type { SilanMemoryTemporal } from "../memory/SilanMemoryTemporal.ts";
import type * as SilanRunControl from "./SilanRunControl.ts";
import type { SilanLiveEvent } from "./service/shared.ts";

export type SilanSpokenControlKind = "stop" | "cancelPlan" | "pauseMemory" | "forgetMemory";

export interface SilanSpokenControlDetection {
  readonly kind: SilanSpokenControlKind;
  readonly targetQuery?: string | undefined;
}

const normalizeUtterance = (text: string) =>
  text
    .trim()
    .replace(/[\s,。.!！?？~～:：、，]/gu, "")
    .toLowerCase();

const STOP_UTTERANCE =
  /^(?:停|停下|先停|先停一下|停一下|停下来|停住|stop|stopit|holdon|waitstop)$/u;
const CANCEL_UTTERANCE =
  /^(?:算了|先算了|算了吧|取消|取消(?:刚才|这个|那个)?的计划|取消计划|cancel(?:the)?plan|nevermind)$/u;
const MEMORY_NOUN = /(?:记忆|memory)/iu;
const PAUSE_VERB =
  /(?:别用|不要用|不用了?|停用了?|禁用|别再用|暂停使用|暂停|dontuse|donotuse|stopusing|disable|pause)/iu;
const FORGET_VERB_PATTERN = /^(?:删掉|删除|忘掉|忘记|移除|delete|forget|remove)/u;
const FORGET_ANAPHORA_PATTERN =
  /(?:(?:刚才|刚刚|这条|那条)?记(?:得|下)?的那条|那条记忆|这条记忆|刚才那条|刚才记的)/u;
const FORGET_TRAILING_VERB = /(?:删掉|删除|忘掉|忘记|不要了|delete|forget|remove)$/iu;

/**
 * Detect one of the four spoken control triggers in a user utterance. Returns
 * `undefined` for everything else — including near-misses like "别用文言文写"
 * (no memory noun) and "把第三段删掉" (verb not at the head / no memory marker).
 */
export function detectSpokenControl(text: string): SilanSpokenControlDetection | undefined {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > 40) return undefined;
  const normalized = normalizeUtterance(trimmed);
  if (STOP_UTTERANCE.test(normalized)) return { kind: "stop" };
  if (CANCEL_UTTERANCE.test(normalized)) return { kind: "cancelPlan" };
  if (MEMORY_NOUN.test(normalized) && PAUSE_VERB.test(normalized) && trimmed.length <= 30) {
    return { kind: "pauseMemory" };
  }
  if (
    (FORGET_VERB_PATTERN.test(trimmed) &&
      (MEMORY_NOUN.test(normalized) || FORGET_ANAPHORA_PATTERN.test(normalized))) ||
    (MEMORY_NOUN.test(normalized) && FORGET_TRAILING_VERB.test(normalized))
  ) {
    const residual = trimmed
      .replace(/(?:忘掉|忘记|删掉|删除|移除|delete|forget|remove)[:：]?\s*/iu, "")
      .replace(/(?:刚才|刚刚|这条|那条|该条|记的?|记忆|memory|it|that|the)/giu, "")
      .trim();
    return { kind: "forgetMemory", ...(residual.length >= 2 ? { targetQuery: residual } : {}) };
  }
  return undefined;
}

export interface SilanSpokenControlResolution {
  readonly kind: SilanSpokenControlKind;
  readonly receipt: string;
  readonly stoppedRunIds: ReadonlyArray<SilanRunId>;
  readonly cancelledWorkIds: ReadonlyArray<string>;
  readonly revokedWorkIds: ReadonlyArray<string>;
  readonly cancelledQueuedIds: ReadonlyArray<string>;
  readonly memoryId?: SilanMemoryId | undefined;
  readonly memorySummary?: string | undefined;
}

export interface SpokenControlsDeps {
  readonly sql: SqlClient.SqlClient;
  readonly outbox: SilanOutbox["Service"];
  readonly runs: SilanRunStore["Service"];
  readonly store: SilanStore["Service"];
  readonly control: SilanRunControl.SilanRunControl["Service"];
  readonly actions: SilanActionGate["Service"];
  readonly work: SilanWorkPolicy["Service"];
  readonly delegation: SilanDelegationService["Service"] | undefined;
  readonly unifiedMemory: UnifiedMemoryStore.SilanMemoryStore["Service"] | undefined;
  readonly memoryTemporal: SilanMemoryTemporal["Service"] | undefined;
  readonly consolidator: SilanMemoryConsolidator["Service"];
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly publishWorkChange: (work: SilanWork, sequence: number) => Effect.Effect<void>;
  readonly publishLiveEvent: (event: SilanLiveEvent) => Effect.Effect<void>;
}

type RunAuthority = SilanRunAuthority & { readonly id: SilanJob["runId"] };

const ACTIVE_DELEGATION_STATUSES = new Set(["starting", "running", "clarification"]);
const likeEscape = (value: string) => value.replace(/[\\%_]/gu, (char) => `\\${char}`);

export function createSpokenControls(deps: SpokenControlsDeps) {
  const {
    sql,
    outbox,
    runs,
    store,
    control,
    actions,
    work,
    delegation,
    unifiedMemory,
    memoryTemporal,
    consolidator,
    random,
    publishWorkChange,
    publishLiveEvent,
  } = deps;

  const nextCommandId = Effect.fnUntraced(function* (verb: string) {
    return CommandId.make(`silan:spoken:${verb}:${yield* random.uuidV4()}`);
  });

  const publishCommittedWork = Effect.fnUntraced(function* (committed: {
    readonly result: { readonly work: SilanWork };
    readonly sequence: number;
    readonly replayed?: boolean | undefined;
  }) {
    if (committed.replayed !== true) {
      yield* publishWorkChange(committed.result.work, committed.sequence);
    }
  });

  const cancelActiveWork = Effect.fnUntraced(function* (owner: SilanOwner, scope: SilanRunScope) {
    if (!delegation) return [] as ReadonlyArray<string>;
    const authorize = Effect.succeed(owner);
    const listed = yield* delegation
      .list(authorize, { conversationId: scope.conversationId })
      .pipe(Effect.catchTags({ SilanWorkError: () => Effect.undefined }));
    if (listed === undefined) return [] as ReadonlyArray<string>;
    const cancelled: string[] = [];
    for (const item of listed.works) {
      const activeDelegation =
        item.status === "approved" &&
        item.delegation !== undefined &&
        ACTIVE_DELEGATION_STATUSES.has(item.delegation.status);
      if (!activeDelegation || item.delegation === undefined) continue;
      const cancelledResult = yield* delegation
        .cancel(authorize, {
          conversationId: scope.conversationId,
          workId: item.id,
          expectedRevision: item.revision,
          attempt: item.delegation.attempt,
          commandId: yield* nextCommandId("cancel"),
        })
        .pipe(
          Effect.catchTags({ SilanWorkError: () => Effect.undefined }),
          Effect.map((committed) =>
            committed === undefined ? Option.none() : Option.some(committed),
          ),
        );
      if (Option.isSome(cancelledResult)) {
        yield* publishCommittedWork(cancelledResult.value);
        cancelled.push(item.id);
      }
    }
    return cancelled;
  });

  const revokePendingProposals = Effect.fnUntraced(function* (
    owner: SilanOwner,
    scope: SilanRunScope,
  ) {
    const authorize = Effect.succeed(owner);
    const listed = yield* (delegation ?? work)
      .list(authorize, { conversationId: scope.conversationId })
      .pipe(Effect.catchTags({ SilanWorkError: () => Effect.undefined }));
    if (listed === undefined) return [] as ReadonlyArray<string>;
    const revoked: string[] = [];
    for (const item of listed.works) {
      if (item.status !== "proposed") continue;
      const revokedResult = yield* (
        delegation
          ? delegation.revoke(authorize, {
              conversationId: scope.conversationId,
              workId: item.id,
              expectedRevision: item.revision,
              commandId: yield* nextCommandId("revoke"),
            })
          : work.decide(
              authorize,
              {
                conversationId: scope.conversationId,
                workId: item.id,
                expectedRevision: item.revision,
                commandId: yield* nextCommandId("revoke"),
              },
              false,
            )
      ).pipe(
        Effect.catchTags({ SilanWorkError: () => Effect.undefined }),
        Effect.map((committed) =>
          committed === undefined ? Option.none() : Option.some(committed),
        ),
      );
      if (Option.isSome(revokedResult)) {
        yield* publishCommittedWork(revokedResult.value);
        revoked.push(item.id);
      }
    }
    return revoked;
  });

  const cancelQueuedItems = Effect.fnUntraced(function* (owner: SilanOwner, scope: SilanRunScope) {
    const rows = yield* listQueuedRows(sql, scope);
    if (rows.length === 0) return [] as ReadonlyArray<string>;
    const sequence = yield* outbox.transaction(
      Effect.gen(function* () {
        yield* deleteQueuedRows(
          sql,
          scope,
          rows.map((row) => row.id),
        );
        return yield* store.nextScopeEventSequence(owner, DateTime.formatIso(yield* DateTime.now));
      }),
    );
    yield* publishLiveEvent({
      type: "queueUpdated",
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      sequence,
      conversationId: scope.conversationId,
      queuedMessages: [],
    });
    return rows.map((row) => row.id);
  });

  const findPauseTarget = Effect.fnUntraced(function* (owner: SilanOwner, scope: SilanRunScope) {
    if (!unifiedMemory) return undefined;
    const [accessRow] = yield* sql<{ readonly memoryId: SilanMemoryId }>`
      SELECT memory_id AS memoryId
      FROM silan_memory_access_log
      WHERE environment_id = ${scope.environmentId}
        AND owner_scope = ${scope.ownerScope}
        AND conversation_id = ${scope.conversationId}
        AND memory_id IS NOT NULL
        AND access_kind IN ('injected', 'opened')
      ORDER BY id DESC
      LIMIT 1
    `;
    if (accessRow) {
      const entry = yield* unifiedMemory.get(owner, accessRow.memoryId);
      if (entry !== null && entry.status === "active") return entry;
    }
    const [fallbackRow] = yield* sql<{ readonly memoryId: SilanMemoryId }>`
      SELECT memory_id AS memoryId
      FROM silan_memory_entries
      WHERE environment_id = ${scope.environmentId}
        AND owner_scope = ${scope.ownerScope}
        AND scope_kind = 'conversation'
        AND conversation_id = ${scope.conversationId}
        AND status = 'active'
      ORDER BY created_at DESC, position DESC
      LIMIT 1
    `;
    if (!fallbackRow) return undefined;
    const entry = yield* unifiedMemory.get(owner, fallbackRow.memoryId);
    return entry !== null && entry.status === "active" ? entry : undefined;
  });

  const findForgetTarget = Effect.fnUntraced(function* (
    owner: SilanOwner,
    scope: SilanRunScope,
    targetQuery?: string,
  ) {
    if (!unifiedMemory) return undefined;
    if (targetQuery !== undefined) {
      const like = `%${likeEscape(targetQuery)}%`;
      const [row] = yield* sql<{ readonly memoryId: SilanMemoryId }>`
        SELECT memory_id AS memoryId
        FROM silan_memory_entries
        WHERE environment_id = ${scope.environmentId}
          AND owner_scope = ${scope.ownerScope}
          AND status IN ('active', 'candidate', 'paused')
          AND (summary LIKE ${like} ESCAPE '\\' OR body LIKE ${like} ESCAPE '\\')
        ORDER BY created_at DESC, position DESC
        LIMIT 1
      `;
      if (row) {
        const entry = yield* unifiedMemory.get(owner, row.memoryId);
        if (entry !== null) return entry;
      }
    }
    const [row] = yield* sql<{ readonly memoryId: SilanMemoryId }>`
      SELECT memory_id AS memoryId
      FROM silan_memory_entries
      WHERE environment_id = ${scope.environmentId}
        AND owner_scope = ${scope.ownerScope}
        AND status IN ('active', 'candidate', 'paused')
        AND (
          (scope_kind = 'conversation' AND conversation_id = ${scope.conversationId})
          OR (source_kind = 'userMessage' AND source_id IN (
            SELECT message_id FROM silan_conversation_messages
            WHERE environment_id = ${scope.environmentId}
              AND owner_scope = ${scope.ownerScope}
              AND conversation_id = ${scope.conversationId}
          ))
        )
      ORDER BY created_at DESC, position DESC
      LIMIT 1
    `;
    if (row) {
      const entry = yield* unifiedMemory.get(owner, row.memoryId);
      if (entry !== null) return entry;
    }
    return yield* findPauseTarget(owner, scope);
  });

  const publishMemoryChange = Effect.fnUntraced(function* (owner: SilanOwner) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const epoch = yield* store.advanceEpoch(owner, now);
    const sequence = yield* store.nextScopeEventSequence(owner, now);
    if (sequence > 0) {
      yield* publishLiveEvent({
        type: "memoryChanged",
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        sequence,
      });
    }
    return { epoch, now };
  });

  const scopeOf = (owner: SilanOwner, conversationId: SilanConversationId): SilanRunScope => ({
    environmentId: owner.environmentId,
    ownerScope: owner.ownerScope,
    conversationId,
  });

  const applySpokenControl = Effect.fn("SilanSpokenControls.apply")(function* (
    owner: SilanOwner,
    scope: SilanRunScope,
    detected: SilanSpokenControlDetection,
    options: { readonly caller?: SilanCaller; readonly excludeRunId?: SilanRunId | undefined },
  ) {
    const resolution = (receipt: string): SilanSpokenControlResolution => ({
      kind: detected.kind,
      receipt,
      stoppedRunIds: [],
      cancelledWorkIds: [],
      revokedWorkIds: [],
      cancelledQueuedIds: [],
    });

    if (detected.kind === "stop") {
      const stoppedRunIds: SilanRunId[] = [];
      const activeRows = yield* sql<{ readonly id: SilanRunId }>`
        SELECT run_id AS id FROM silan_runs
        WHERE environment_id = ${scope.environmentId}
          AND owner_scope = ${scope.ownerScope}
          AND conversation_id = ${scope.conversationId}
          AND status IN ('running', 'queued')
          AND steering_run_id IS NULL
          ${options.excludeRunId === undefined ? sql`` : sql`AND run_id <> ${options.excludeRunId}`}
        ORDER BY created_at ASC
      `;
      for (const row of activeRows) {
        if (options.caller !== undefined) {
          const stopped = yield* control
            .stopRun(options.caller, {
              commandId: yield* nextCommandId("stop"),
              conversationId: scope.conversationId,
              runId: row.id,
            })
            .pipe(Effect.option);
          if (Option.isSome(stopped) && stopped.value.run.status === "interrupted") {
            stoppedRunIds.push(row.id);
          }
        } else {
          const stopped = yield* runs.stop(scope, row.id);
          if (stopped && stopped.changed) {
            yield* outbox.retireRun(row.id);
            stoppedRunIds.push(row.id);
          }
        }
      }
      if (stoppedRunIds.length > 0) yield* runs.publish(scope.conversationId);
      const cancelledWorkIds = yield* cancelActiveWork(owner, scope);
      const didAnything = stoppedRunIds.length > 0 || cancelledWorkIds.length > 0;
      return {
        ...resolution(
          didAnything
            ? `已停止当前运行与在途任务。(Stopped ${stoppedRunIds.length} run(s) and ${cancelledWorkIds.length} in-flight work item(s).)`
            : "当前没有在途任务或运行。(No active run or in-flight work right now.)",
        ),
        stoppedRunIds,
        cancelledWorkIds,
      };
    }

    if (detected.kind === "cancelPlan") {
      const revokedWorkIds = yield* revokePendingProposals(owner, scope);
      const cancelledQueuedIds = yield* cancelQueuedItems(owner, scope);
      const didAnything = revokedWorkIds.length > 0 || cancelledQueuedIds.length > 0;
      return {
        ...resolution(
          didAnything
            ? `已撤回 ${revokedWorkIds.length} 项待批任务、${cancelledQueuedIds.length} 条排队消息。(Withdrew ${revokedWorkIds.length} pending proposal(s) and ${cancelledQueuedIds.length} queued message(s).)`
            : "没有待批任务或排队消息。(No pending proposals or queued messages.)",
        ),
        revokedWorkIds,
        cancelledQueuedIds,
      };
    }

    if (!unifiedMemory) {
      return resolution(
        "记忆服务不可用，未执行任何变更。(Memory store unavailable; nothing changed.)",
      );
    }

    if (detected.kind === "pauseMemory") {
      const entry = yield* findPauseTarget(owner, scope);
      if (!entry) {
        return resolution("没有找到可暂停的最近记忆。(No recently disclosed memory to pause.)");
      }
      const paused = yield* unifiedMemory
        .pause(owner, { memoryId: entry.id, expectedRevision: entry.revision })
        .pipe(Effect.option);
      if (Option.isNone(paused)) {
        return resolution(
          "这条记忆刚刚发生了变化，未暂停。(The memory changed just now; nothing paused.)",
        );
      }
      const published = yield* publishMemoryChange(owner);
      if (entry.ruleKey !== undefined || entry.inferenceCategory !== undefined) {
        yield* unifiedMemory.invalidateInference(
          owner,
          entry.scope.kind === "conversation" ? entry.scope.conversationId : "",
          published.epoch,
        );
      }
      return {
        ...resolution(
          `已暂停这条记忆：「${paused.value.summary}」。需要时说「恢复它」即可重新启用。(Paused memory “${paused.value.summary}”. Say "resume it" to re-enable.)`,
        ),
        memoryId: entry.id,
        memorySummary: paused.value.summary,
      };
    }

    const target = yield* findForgetTarget(owner, scope, detected.targetQuery);
    if (!target) {
      return resolution("没有找到可删除的最近记忆。(No recently created memory to delete.)");
    }
    consolidator.recordClientIntentionalRemoval(owner, target.id);
    consolidator.recordClientIntentionalRemoval(owner, target.lineageId);
    const reminderLineage =
      memoryTemporal !== undefined
        ? yield* memoryTemporal
            .getByLineage(owner, target.lineageId)
            .pipe(
              Effect.map((facet) =>
                facet !== null &&
                (facet.reminderState === "fired" ||
                  facet.reminderState === "snoozed" ||
                  facet.reminderState === "armed")
                  ? target.lineageId
                  : undefined,
              ),
            )
        : undefined;
    const forgotten = yield* unifiedMemory
      .forget(owner, { memoryId: target.id, expectedRevision: target.revision })
      .pipe(Effect.option);
    if (Option.isNone(forgotten)) {
      return resolution(
        "这条记忆刚刚发生了变化，未删除。(The memory changed just now; nothing deleted.)",
      );
    }
    const published = yield* publishMemoryChange(owner);
    if (target.ruleKey !== undefined || target.inferenceCategory !== undefined) {
      yield* unifiedMemory.invalidateInference(
        owner,
        target.scope.kind === "conversation" ? target.scope.conversationId : "",
        published.epoch,
      );
    }
    if (reminderLineage !== undefined) {
      const sequence = yield* store.nextScopeEventSequence(owner, published.now);
      yield* publishLiveEvent({
        type: "memoryReminderResolved",
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        sequence,
        lineageId: reminderLineage,
        memoryId: target.id,
        resolution: "forgotten",
      });
    }
    return {
      ...resolution(`已删除这条记忆：「${target.summary}」。(Deleted memory “${target.summary}”.)`),
      memoryId: target.id,
      memorySummary: target.summary,
    };
  });

  const resolveRunSpokenControl = Effect.fn("SilanSpokenControls.resolveRun")(function* (
    job: SilanJob,
    run: RunAuthority,
    input: { readonly text: string },
  ) {
    const detected = detectSpokenControl(input.text);
    if (detected === undefined) return undefined;
    const owner = yield* control.fenceRunning(job, run);
    return yield* applySpokenControl(owner, scopeOf(owner, run.conversationId), detected, {
      excludeRunId: run.id,
    });
  });

  const resolveSpokenControl = Effect.fn("SilanSpokenControls.resolveCaller")(function* (
    caller: SilanCaller,
    input: { readonly conversationId: SilanConversationId; readonly text: string },
  ) {
    const detected = detectSpokenControl(input.text);
    if (detected === undefined) return undefined;
    const owner = yield* actions.authorizeClient(caller);
    return yield* applySpokenControl(owner, scopeOf(owner, input.conversationId), detected, {
      caller,
    });
  });

  return { resolveRunSpokenControl, resolveSpokenControl };
}

export type SpokenControls = ReturnType<typeof createSpokenControls>;
