import { SilanReasoningEffort } from "@t3tools/contracts";
import { SilanConversationId, SilanRunId } from "@t3tools/contracts/silan/domain";
import {
  SilanRunActivity,
  SilanRunEvent,
  SilanRunUsage,
  type SilanRunRecovery,
  type SilanRunSummary,
} from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";

import {
  decodeEvent,
  encodeEvent,
  encodeOffsets,
  decodeOffsets,
  encodeActivity,
  type UsageActivity,
  type ModelActivity,
  decodeStoredActivity,
  encodeStoredActivity,
  isInternalStoredActivity,
  usageFromEntry,
  type SilanRunScope,
  type RunRow,
  summaryFromRow,
  runQueries,
} from "./shared.ts";

export function makeRunEvents(sql: SqlClient.SqlClient) {
  const { columns, scoped } = runQueries(sql);
  const REPLAY_LIMIT = 256;
  type RunChange =
    | { readonly type: "runUpdated"; readonly run: SilanRunSummary }
    | {
        readonly type: "activityAppended";
        readonly runId: SilanRunId;
        readonly index: number;
        readonly activity: SilanRunActivity;
      }
    // Progress events have no run row: `record` skips the silan_runs sequence
    // update and only journals them for the conversation scope.
    | Omit<Extract<SilanRunEvent, { type: "workProgress" }>, keyof SilanRunScope | "sequence">
    | { readonly type: "textDelta"; readonly runId: SilanRunId; readonly text: string };

  type Listener = { readonly queue: Queue.Queue<void>; durable: boolean };
  const listeners = new Map<SilanConversationId, Set<Listener>>();
  const subscribe = Effect.fn("SilanRunStore.subscribe")(function* (id: SilanConversationId) {
    const queue = yield* Queue.sliding<void>(1);
    const listener = { queue, durable: false };
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const existing = listeners.get(id);
        if (existing) existing.add(listener);
        else listeners.set(id, new Set([listener]));
      }),
      () =>
        Effect.sync(() => {
          const existing = listeners.get(id);
          existing?.delete(listener);
          if (existing?.size === 0) listeners.delete(id);
        }).pipe(Effect.andThen(Queue.shutdown(queue))),
    );
    return listener;
  });

  function notify(id: SilanConversationId, durable: boolean) {
    for (const listener of listeners.get(id) ?? []) {
      if (durable) listener.durable = true;
      Queue.offerUnsafe(listener.queue, undefined);
    }
  }

  const record = Effect.fn("SilanRunStore.record")(function* (
    scope: SilanRunScope,
    runId: SilanRunId | undefined,
    change: RunChange,
    offsets: readonly number[] = [],
  ) {
    const count = offsets.length + 1;
    const terminal =
      change.type === "runUpdated" &&
      change.run.status !== "queued" &&
      change.run.status !== "running" &&
      change.run.steering !== "consumed";
    const [position] = yield* sql<{ readonly sequence: number }>`
      INSERT INTO silan_run_sequences (environment_id, owner_scope, conversation_id, sequence)
      VALUES (${scope.environmentId}, ${scope.ownerScope}, ${scope.conversationId}, ${count})
      ON CONFLICT (environment_id, owner_scope, conversation_id) DO UPDATE SET
        sequence = sequence + ${count},
        reserved_sequence = CASE WHEN ${Number(terminal)} AND NOT EXISTS (
          SELECT 1 FROM silan_runs WHERE ${scoped(scope)} AND status = 'running'
        ) THEN 0 ELSE reserved_sequence END
      RETURNING sequence
    `;
    if (!position) return yield* Effect.die("Missing Silan run sequence");
    const { sequence } = position;
    const event = {
      environmentId: scope.environmentId,
      ownerScope: scope.ownerScope,
      conversationId: scope.conversationId,
      sequence,
      ...change,
    };
    if (runId !== undefined) {
      yield* sql`
        UPDATE silan_runs SET sequence = ${sequence} WHERE run_id = ${runId}
      `;
    }
    yield* sql`
      INSERT INTO silan_run_events (environment_id, owner_scope, conversation_id, sequence, event_json, text_offsets)
      VALUES (${scope.environmentId}, ${scope.ownerScope}, ${scope.conversationId}, ${sequence}, ${encodeEvent(event)},
        ${offsets.length ? encodeOffsets(offsets) : null})
    `;
    yield* sql`DELETE FROM silan_run_events WHERE ${scoped(scope)} AND sequence <= ${sequence - REPLAY_LIMIT}`;
  });

  const recordWorkProgress = Effect.fn("SilanRunStore.recordWorkProgress")(function* (
    scope: SilanRunScope,
    change: Extract<RunChange, { type: "workProgress" }>,
  ) {
    yield* record(scope, undefined, change);
  });

  const append = Effect.fn("SilanRunStore.append")(function* (
    id: SilanRunId,
    lease: string,
    text: string,
    offsets?: readonly number[],
  ) {
    const [row] = yield* sql<SilanRunScope>`
      UPDATE silan_runs SET text = text || ${text}
      WHERE run_id = ${id} AND status = 'running' AND lease = ${lease}
      RETURNING environment_id AS environmentId, owner_scope AS ownerScope, conversation_id AS conversationId
    `;
    if (row) yield* record(row, id, { type: "textDelta", runId: id, text }, offsets);
    return row !== undefined;
  });

  function appendActivity(activity: SilanRunActivity) {
    const encoded = encodeActivity([activity]);
    const previous =
      activity.kind === "plan" || activity.kind === "recovery"
        ? sql`json_remove(activity_json, coalesce(
          (SELECT '$[' || key || ']' FROM json_each(activity_json)
            WHERE json_extract(value, '$.kind') = ${activity.kind}), '$[#]'
        ))`
        : sql`activity_json`;
    return sql`json_insert(${previous}, '$[#]', json_extract(${encoded}, '$[0]'))`;
  }

  const recordActivity = Effect.fn("SilanRunStore.recordActivity")(function* (
    id: SilanRunId,
    lease: string,
    activity: SilanRunActivity,
  ) {
    const [row] = yield* sql<RunRow>`
      UPDATE silan_runs SET activity_json = ${appendActivity(activity)}
      WHERE run_id = ${id} AND status = 'running' AND lease = ${lease}
      RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
        conversation_id AS conversationId, input_message_id AS inputMessageId, status, failure,
        material_names_json AS materialNamesJson, activity_json AS activityJson, origin,
        actor_bot_id AS actorBotId, actor_bot_name AS actorBotName
    `;
    if (row) {
      // The appended entry is always the last client-visible one; internal
      // `usage`/`found`/`model` entries share the array but are never pushed or counted.
      const index =
        decodeStoredActivity(row.activityJson).filter((entry) => !isInternalStoredActivity(entry))
          .length - 1;
      yield* record(row, id, { type: "activityAppended", runId: id, index, activity });
    }
    return row !== undefined;
  });

  const recordCompletedActivity = Effect.fn("SilanRunStore.recordCompletedActivity")(function* (
    id: SilanRunId,
    activity: SilanRunActivity,
  ) {
    const [row] = yield* sql<RunRow>`
      UPDATE silan_runs SET activity_json = ${appendActivity(activity)}
      WHERE run_id = ${id} AND status = 'completed'
      RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
        conversation_id AS conversationId, input_message_id AS inputMessageId, status, failure,
        material_names_json AS materialNamesJson, activity_json AS activityJson, origin,
        actor_bot_id AS actorBotId, actor_bot_name AS actorBotName
    `;
    if (row) {
      const index =
        decodeStoredActivity(row.activityJson).filter((entry) => !isInternalStoredActivity(entry))
          .length - 1;
      yield* record(row, id, { type: "activityAppended", runId: id, index, activity });
    }
    return row !== undefined;
  });

  // Grant inspectMaterial the material ids this run's findConversations returned.
  // The grant lives only on the fenced run's row, so later runs cannot reuse it.
  const recordFoundMaterials = Effect.fn("SilanRunStore.recordFoundMaterials")(function* (
    run: SilanRunScope & { readonly id: SilanRunId },
    lease: string,
    materialIds: ReadonlyArray<string>,
  ) {
    if (materialIds.length === 0) return false;
    const encoded = encodeStoredActivity([
      { kind: "found", materialIds: [...new Set(materialIds)] },
    ]);
    const [row] = yield* sql`
      UPDATE silan_runs SET activity_json = json_insert(activity_json, '$[#]', json_extract(${encoded}, '$[0]'))
      WHERE ${scoped(run)} AND run_id = ${run.id} AND status = 'running' AND lease = ${lease}
      RETURNING run_id AS id
    `;
    return row !== undefined;
  });

  const recoveryForRun = Effect.fn("SilanRunStore.recoveryForRun")(function* (id: SilanRunId) {
    const [recovered] = yield* sql<SilanRunRecovery>`
      SELECT count(*) FILTER (WHERE recovered = 1 AND state = 'committed') AS committed,
        count(*) FILTER (WHERE retried = 1) AS retried,
        count(*) FILTER (WHERE state = 'unknown') AS unknown
      FROM silan_action_journal WHERE run_id = ${id} AND (recovered = 1 OR retried = 1)
      HAVING count(*) > 0
    `;
    return recovered;
  });

  const mergeUsage = Effect.fn("SilanRunStore.mergeUsage")(function* (
    id: SilanRunId,
    usage: SilanRunUsage,
  ) {
    const [existing] = yield* sql<RunRow>`
      SELECT ${columns} FROM silan_runs r WHERE r.run_id = ${id}
    `;
    if (!existing) return false;
    const entries = decodeStoredActivity(existing.activityJson);
    const index = entries.findIndex((entry) => entry.kind === "usage");
    const base = index === -1 ? undefined : usageFromEntry(entries[index] as UsageActivity);
    const merged: UsageActivity = {
      kind: "usage",
      modelCalls: (base?.modelCalls ?? 0) + usage.modelCalls,
      inputTokens: (base?.inputTokens ?? 0) + usage.inputTokens,
      outputTokens: (base?.outputTokens ?? 0) + usage.outputTokens,
      ...((base?.cachedInputTokens ?? usage.cachedInputTokens) === undefined
        ? {}
        : {
            cachedInputTokens: (base?.cachedInputTokens ?? 0) + (usage.cachedInputTokens ?? 0),
          }),
      ...((base?.reasoningTokens ?? usage.reasoningTokens) === undefined
        ? {}
        : {
            reasoningTokens: (base?.reasoningTokens ?? 0) + (usage.reasoningTokens ?? 0),
          }),
      ...((base?.costUsd ?? usage.costUsd) === undefined
        ? {}
        : { costUsd: (base?.costUsd ?? 0) + (usage.costUsd ?? 0) }),
      durationMs: (base?.durationMs ?? 0) + usage.durationMs,
      ...(base?.firstTokenMs !== undefined
        ? { firstTokenMs: base.firstTokenMs }
        : usage.firstTokenMs === undefined
          ? {}
          : { firstTokenMs: usage.firstTokenMs }),
      ...(base?.wallClockBudgetMs !== undefined
        ? { wallClockBudgetMs: base.wallClockBudgetMs }
        : usage.wallClockBudgetMs === undefined
          ? {}
          : { wallClockBudgetMs: usage.wallClockBudgetMs }),
    };
    const [row] = yield* sql<RunRow>`
      UPDATE silan_runs SET activity_json = ${encodeStoredActivity(
        index === -1
          ? [...entries, merged]
          : entries.map((entry, i) => (i === index ? merged : entry)),
      )}
      WHERE run_id = ${id}
      RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
        conversation_id AS conversationId, input_message_id AS inputMessageId, status, failure,
        material_names_json AS materialNamesJson, activity_json AS activityJson, origin,
        actor_bot_id AS actorBotId, actor_bot_name AS actorBotName,
        steering_run_id AS steeringRunId, truncated, budget_limited AS budgetLimited
    `;
    if (!row) return false;
    // A run already at rest gains no other event carrying this merge, so publish it now;
    // in-flight merges ride the terminal runUpdated that settle emits.
    if (row.status !== "queued" && row.status !== "running") {
      yield* record(row, id, { type: "runUpdated", run: summaryFromRow(row) });
    }
    return true;
  });

  const setRunModel = Effect.fn("SilanRunStore.setRunModel")(function* (
    id: SilanRunId,
    lease: string,
    actual: {
      readonly model: string;
      readonly reasoningEffort?: SilanReasoningEffort | null;
    },
  ) {
    const [existing] = yield* sql<RunRow>`
      SELECT ${columns} FROM silan_runs r WHERE r.run_id = ${id} AND r.status = 'running' AND r.lease = ${lease}
    `;
    if (!existing) return false;
    const entries = decodeStoredActivity(existing.activityJson);
    const index = entries.findIndex((entry) => entry.kind === "model");
    const prev = index === -1 ? undefined : (entries[index] as ModelActivity);
    const merged: ModelActivity = {
      kind: "model",
      ...(prev?.requestedModel === undefined ? {} : { requestedModel: prev.requestedModel }),
      ...(prev?.requestedReasoningEffort === undefined
        ? {}
        : { requestedReasoningEffort: prev.requestedReasoningEffort }),
      model: actual.model,
      ...(actual.reasoningEffort === undefined ? {} : { reasoningEffort: actual.reasoningEffort }),
    };
    const [row] = yield* sql`
      UPDATE silan_runs SET activity_json = ${encodeStoredActivity(
        index === -1
          ? [...entries, merged]
          : entries.map((entry, i) => (i === index ? merged : entry)),
      )}
      WHERE run_id = ${id} AND status = 'running' AND lease = ${lease}
      RETURNING run_id AS id
    `;
    return row !== undefined;
  });

  const reserveTextSequence = Effect.fn("SilanRunStore.reserveTextSequence")(function* (
    scope: SilanRunScope,
    budget: number,
  ) {
    const [row] = yield* sql<{ readonly sequence: number }>`
      UPDATE silan_run_sequences SET reserved_sequence = sequence + ${budget}
      WHERE ${scoped(scope)} RETURNING sequence
    `;
    if (!row) return yield* Effect.die("Missing Silan run sequence");
    return row.sequence;
  });

  const skipText = Effect.fn("SilanRunStore.skipText")(function* (
    scope: SilanRunScope,
    sequence: number,
  ) {
    yield* sql`UPDATE silan_run_sequences SET sequence = max(sequence, ${sequence}) WHERE ${scoped(scope)}`;
  });

  const position = Effect.fn("SilanRunStore.position")(function* (scope: SilanRunScope) {
    const [row] = yield* sql<{ readonly sequence: number }>`
      SELECT sequence FROM silan_run_sequences WHERE ${scoped(scope)}
    `;
    return row?.sequence ?? 0;
  });

  const replay = Effect.fn("SilanRunStore.replay")(function* (scope: SilanRunScope, after: number) {
    const rows = yield* sql<{ readonly eventJson: string; readonly textOffsets: string | null }>`
      SELECT event_json AS eventJson, text_offsets AS textOffsets FROM silan_run_events
      WHERE ${scoped(scope)} AND sequence > ${after}
      ORDER BY sequence LIMIT ${REPLAY_LIMIT}
    `;
    return rows.flatMap(({ eventJson, textOffsets }): SilanRunEvent[] => {
      const event = decodeEvent(eventJson);
      // A newer build may have written events this build cannot read back. Skip
      // them here; the client's sequence gap handling then rebases from a page.
      if (event.type === "ignored") return [];
      if (event.type !== "textDelta" || textOffsets === null) return [event];
      // Keep the original chunk boundaries so a cursor inside the batch can resume at its suffix.
      const offsets = decodeOffsets(textOffsets);
      const first = event.sequence - offsets.length;
      const fromSequence = Math.max(first, after + 1);
      const offset = offsets[fromSequence - first - 1] ?? 0;
      return [{ ...event, fromSequence, text: event.text.slice(offset) }];
    });
  });

  const notifyText = (id: SilanConversationId) => notify(id, false);
  const publish = (id: SilanConversationId) => Effect.sync(() => notify(id, true));

  return {
    appendActivity,
    subscribe,
    notifyText,
    publish,
    record,
    recordWorkProgress,
    append,
    recordActivity,
    recordCompletedActivity,
    recordFoundMaterials,
    recoveryForRun,
    mergeUsage,
    setRunModel,
    reserveTextSequence,
    skipText,
    position,
    replay,
  };
}
