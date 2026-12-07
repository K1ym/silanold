import { type AuthSessionId, SilanReasoningEffort } from "@t3tools/contracts";
import {
  SilanRunId,
  type SilanActorBot,
  type SilanConversationMessage,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_RETRYABLE_FAILURES,
  SILAN_RETRY_SAFE_ACTIVITY_KINDS,
  SilanRunProjection,
  type SilanRunFailure,
  type SilanRunStatus,
} from "@t3tools/contracts/silan/protocol";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  encodeActivity,
  encodeMaterials,
  SilanCredentialContinuationItem,
  decodeStoredActivity,
  encodeStoredActivity,
  encodeNames,
  type SilanRunScope,
  type SilanMaterial,
  type SilanRunOutcome,
  type RunRow,
  actorBotFromRow,
  summaryFromRow,
  runQueries,
} from "./shared.ts";
import type { makeRunEvents } from "./runEvents.ts";

export function makeRunLifecycle(
  sql: SqlClient.SqlClient,
  random: SecureRandom.SecureRandom["Service"],
  events: Pick<ReturnType<typeof makeRunEvents>, "record" | "recoveryForRun" | "appendActivity">,
) {
  const { columns, scoped } = runQueries(sql);
  const { record, recoveryForRun, appendActivity } = events;
  const MAX_STEERING_PER_RUN = 8;
  const active = Effect.fn("SilanRunStore.active")(function* (scope: SilanRunScope) {
    const [row] = yield* sql`
      SELECT 1 FROM silan_runs WHERE ${scoped(scope)} AND status IN ('queued', 'running')
    `;
    return row !== undefined;
  });

  const hasQueuedUserInput = Effect.fn("SilanRunStore.hasQueuedUserInput")(function* (
    scope: SilanRunScope,
  ) {
    const [row] = yield* sql`
      SELECT 1 FROM silan_queued_messages WHERE ${scoped(scope)}
      UNION ALL
      SELECT 1 FROM silan_runs WHERE ${scoped(scope)} AND origin = 'user' AND status = 'queued'
      LIMIT 1
    `;
    return row !== undefined;
  });

  const queuedCoordinatorWithUserInput = Effect.fn("SilanRunStore.queuedCoordinatorWithUserInput")(
    () =>
      sql<SilanRunScope & { readonly id: SilanRunId }>`
      SELECT r.run_id AS id, r.environment_id AS environmentId, r.owner_scope AS ownerScope,
        r.conversation_id AS conversationId
      FROM silan_runs r WHERE r.origin = 'coordinator_continuation' AND r.status = 'queued'
        AND (
          EXISTS (
            SELECT 1 FROM silan_queued_messages q
            WHERE q.environment_id = r.environment_id AND q.owner_scope = r.owner_scope
              AND q.conversation_id = r.conversation_id
          ) OR EXISTS (
            SELECT 1 FROM silan_runs u
            WHERE u.environment_id = r.environment_id AND u.owner_scope = r.owner_scope
              AND u.conversation_id = r.conversation_id AND u.origin = 'user' AND u.status = 'queued'
          )
        )
    ORDER BY r.rowid LIMIT 1
    `,
  );

  const queueState = Effect.fn("SilanRunStore.queueState")(function* (scope: SilanRunScope) {
    const [running] = yield* sql<{ readonly id: SilanRunId }>`
      SELECT run_id AS id FROM silan_runs WHERE ${scoped(scope)} AND status = 'running'
    `;
    const [queue] = yield* sql<{ readonly count: number; readonly ahead: number }>`
      SELECT count(*) AS count,
        count(*) FILTER (WHERE steering_run_id IS NOT ${running?.id ?? null}) AS ahead
      FROM silan_runs WHERE ${scoped(scope)} AND status = 'queued'
    `;
    if (!running || queue?.ahead) return { count: queue?.count ?? 0 };
    const [steering] = yield* sql<{ readonly count: number }>`
      SELECT count(*) AS count FROM silan_runs WHERE steering_run_id = ${running.id}
    `;
    return {
      count: queue?.count ?? 0,
      steeringRunId: (steering?.count ?? 0) < MAX_STEERING_PER_RUN ? running.id : undefined,
    };
  });

  const insert = Effect.fn("SilanRunStore.insert")(function* (
    message: SilanConversationMessage,
    sessionId: AuthSessionId,
    epoch: number,
    materials: ReadonlyArray<SilanMaterial>,
    steeringRunId?: SilanRunId,
    overrides?: {
      readonly model?: string;
      readonly reasoningEffort?: SilanReasoningEffort | null;
    },
    actorBot?: SilanActorBot,
  ) {
    const id = SilanRunId.make(yield* random.uuidV4());
    const materialNames = materials.map(({ name }) => name);
    const hasOverrides = overrides?.model !== undefined || overrides?.reasoningEffort !== undefined;
    const initialActivity = hasOverrides
      ? encodeStoredActivity([
          {
            kind: "model",
            ...(overrides?.model === undefined ? {} : { requestedModel: overrides.model }),
            ...(overrides?.reasoningEffort === undefined
              ? {}
              : { requestedReasoningEffort: overrides.reasoningEffort }),
          },
        ])
      : "[]";
    yield* sql`
      INSERT INTO silan_runs (
        run_id, environment_id, owner_scope, conversation_id, input_message_id, session_id,
        scope_context_epoch, materials_json, material_names_json, activity_json, status, created_at,
        steering_run_id, actor_bot_id, actor_bot_name, origin
      ) VALUES (
        ${id}, ${message.environmentId}, ${message.ownerScope}, ${message.conversationId}, ${message.id},
        ${sessionId}, ${epoch}, ${encodeMaterials(materials)},
        ${encodeNames(materialNames)}, ${initialActivity}, 'queued', ${message.createdAt},
        ${steeringRunId ?? null}, ${actorBot?.botId ?? null}, ${actorBot?.name ?? null}, ${message.origin ?? "user"}
      )
    `;
    yield* record(message, id, {
      type: "runUpdated",
      run: {
        id,
        inputMessageId: message.id,
        ...(message.origin === "coordinator_continuation" ? { origin: message.origin } : {}),
        status: "queued",
        failure: null,
        materialNames,
        ...(steeringRunId ? { steering: "pending" } : {}),
        ...(overrides?.model === undefined ? {} : { model: overrides.model }),
        ...(overrides?.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: overrides.reasoningEffort }),
        ...(actorBot === undefined ? {} : { actorBot }),
      },
    });
    return id;
  });

  const steering = Effect.fn("SilanRunStore.steering")(function* (
    runId: SilanRunId,
    status: "queued" | "completed",
  ) {
    return yield* sql<Pick<RunRow, "id" | "inputMessageId" | "sessionId">>`
      SELECT run_id AS id, input_message_id AS inputMessageId, session_id AS sessionId
      FROM silan_runs WHERE steering_run_id = ${runId} AND status = ${status}
      ORDER BY rowid LIMIT ${MAX_STEERING_PER_RUN}
    `;
  });

  const consumeSteering = Effect.fn("SilanRunStore.consumeSteering")(function* (
    run: SilanRunScope & { readonly id: SilanRunId },
    id: SilanRunId,
  ) {
    const [row] = yield* sql<RunRow>`
      UPDATE silan_runs SET status = 'completed'
      WHERE run_id = ${id} AND steering_run_id = ${run.id} AND status = 'queued'
      RETURNING run_id AS id, input_message_id AS inputMessageId, status, failure,
        material_names_json AS materialNamesJson, activity_json AS activityJson, origin,
        steering_run_id AS steeringRunId,
        actor_bot_id AS actorBotId, actor_bot_name AS actorBotName
    `;
    if (!row) return yield* Effect.die("Missing queued Silan steering message");
    yield* record(run, id, { type: "runUpdated", run: summaryFromRow(row) });
  });

  const get = Effect.fn("SilanRunStore.get")(function* (id: SilanRunId) {
    const [row] = yield* sql<RunRow>`
      SELECT ${columns} FROM silan_runs r WHERE r.run_id = ${id}
    `;
    if (!row) return undefined;
    const {
      materialNamesJson: _materialNamesJson,
      activityJson: _activityJson,
      actorBotId: _actorBotId,
      actorBotName: _actorBotName,
      ...fields
    } = row;
    const actorBot = actorBotFromRow(row);
    const entries = decodeStoredActivity(row.activityJson);
    const recovery = entries.find((entry) => entry.kind === "recovery");
    const modelEntry = entries.find((entry) => entry.kind === "model");
    const continuationEntry = entries.find((entry) => entry.kind === "credentialContinuation");
    const effectiveModel = modelEntry?.model ?? modelEntry?.requestedModel;
    return {
      ...fields,
      truncated: row.truncated === 1,
      budgetLimited: row.budgetLimited === 1,
      ...(actorBot === undefined ? {} : { actorBot }),
      ...(recovery ? { recovered: recovery.recovered } : {}),
      ...(continuationEntry && continuationEntry.items.length > 0
        ? { credentialContinuations: continuationEntry.items }
        : {}),
      ...(effectiveModel === undefined ? {} : { model: effectiveModel }),
      ...(modelEntry?.requestedModel === undefined
        ? {}
        : { requestedModel: modelEntry.requestedModel }),
      ...(modelEntry?.requestedReasoningEffort === undefined
        ? {}
        : { requestedReasoningEffort: modelEntry.requestedReasoningEffort }),
    };
  });

  const requeue = Effect.fn("SilanRunStore.requeue")(function* (
    scope: SilanRunScope,
    id: SilanRunId,
    sessionId: AuthSessionId,
    epoch: number,
  ) {
    const newRunId = SilanRunId.make(yield* random.uuidV4());
    yield* sql`PRAGMA defer_foreign_keys = ON`;
    const [row] = yield* sql<RunRow>`
      UPDATE silan_runs SET run_id = ${newRunId}, status = 'queued', session_id = ${sessionId},
        failure = NULL, scope_context_epoch = ${epoch}
      WHERE ${scoped(scope)} AND run_id = ${id} AND origin = 'user'
        AND (
          status = 'interrupted' OR (
            status = 'failed' AND failure IN ${sql.in([...SILAN_RETRYABLE_FAILURES])}
            AND NOT EXISTS (
              SELECT 1 FROM json_each(activity_json)
              WHERE json_extract(value, '$.kind') NOT IN ${sql.in([...SILAN_RETRY_SAFE_ACTIVITY_KINDS, "usage", "found", "model", "credentialContinuation"])}
                OR (json_extract(value, '$.kind') = 'tool' AND json_extract(value, '$.mutating') = 1)
            )
          )
        )
      RETURNING run_id AS id, input_message_id AS inputMessageId, status, failure,
        material_names_json AS materialNamesJson, activity_json AS activityJson, origin,
        actor_bot_id AS actorBotId, actor_bot_name AS actorBotName
    `;
    if (!row) return undefined;
    yield* sql`UPDATE silan_work SET source_run_id = ${newRunId} WHERE source_run_id = ${id}`;
    yield* sql`UPDATE silan_runs SET steering_run_id = ${newRunId} WHERE steering_run_id = ${id}`;
    yield* sql`UPDATE silan_memory_access_log SET run_id = ${newRunId} WHERE run_id = ${id}`;
    yield* sql`UPDATE silan_memory_grants SET source_run_id = ${newRunId} WHERE source_run_id = ${id}`;
    yield* sql`UPDATE silan_credential_requests SET run_id = ${newRunId} WHERE run_id = ${id}`;
    yield* record(scope, newRunId, { type: "runUpdated", run: summaryFromRow(row) });
    return { runId: newRunId, inputMessageId: row.inputMessageId };
  });

  const requeueForCredentialResult = Effect.fn("SilanRunStore.requeueForCredentialResult")(
    function* (
      scope: SilanRunScope,
      id: SilanRunId,
      sessionId: AuthSessionId | undefined,
      epoch: number,
      items: ReadonlyArray<SilanCredentialContinuationItem>,
    ) {
      if (items.length === 0) return undefined;
      const [existing] = yield* sql<RunRow>`
        SELECT ${columns} FROM silan_runs r
        WHERE r.environment_id = ${scope.environmentId}
          AND r.owner_scope = ${scope.ownerScope}
          AND r.conversation_id = ${scope.conversationId}
          AND r.run_id = ${id}
          AND r.status IN ('completed', 'interrupted')
          AND r.steering_run_id IS NULL AND r.origin = 'user'
          AND EXISTS (
            SELECT 1 FROM silan_conversation_messages m
            JOIN silan_conversations c ON c.environment_id = m.environment_id AND c.conversation_id = m.conversation_id
            WHERE m.environment_id = r.environment_id AND m.owner_scope = r.owner_scope
              AND m.conversation_id = r.conversation_id AND m.message_id = r.input_message_id
              AND m.lifecycle = 'active' AND m.ordinal = c.message_count
          )
      `;
      if (!existing) return undefined;
      const entries = decodeStoredActivity(existing.activityJson).filter(
        (entry) => entry.kind !== "credentialContinuation",
      );
      const nextActivity = encodeStoredActivity([
        ...entries,
        { kind: "credentialContinuation", items: [...items] },
      ]);
      const nextSessionId = sessionId ?? existing.sessionId;
      const newRunId = SilanRunId.make(yield* random.uuidV4());
      yield* sql`PRAGMA defer_foreign_keys = ON`;
      const [row] = yield* sql<RunRow>`
        UPDATE silan_runs
        SET run_id = ${newRunId},
            status = 'queued',
            session_id = ${nextSessionId},
            failure = NULL,
            lease = NULL,
            scope_context_epoch = ${epoch},
            activity_json = ${nextActivity}
        WHERE ${scoped(scope)}
          AND run_id = ${id}
          AND status IN ('completed', 'interrupted')
          AND steering_run_id IS NULL
        RETURNING run_id AS id, input_message_id AS inputMessageId, status, failure,
          material_names_json AS materialNamesJson, activity_json AS activityJson, origin,
          actor_bot_id AS actorBotId, actor_bot_name AS actorBotName
      `;
      if (!row) return undefined;
      yield* sql`UPDATE silan_work SET source_run_id = ${newRunId} WHERE source_run_id = ${id}`;
      yield* sql`UPDATE silan_runs SET steering_run_id = ${newRunId} WHERE steering_run_id = ${id}`;
      yield* sql`UPDATE silan_memory_access_log SET run_id = ${newRunId} WHERE run_id = ${id}`;
      yield* sql`UPDATE silan_memory_grants SET source_run_id = ${newRunId} WHERE source_run_id = ${id}`;
      yield* sql`UPDATE silan_credential_requests SET run_id = ${newRunId} WHERE run_id = ${id}`;
      yield* record(scope, newRunId, { type: "runUpdated", run: summaryFromRow(row) });
      return { runId: newRunId, inputMessageId: row.inputMessageId };
    },
  );

  const start = Effect.fn("SilanRunStore.start")(function* (id: SilanRunId, lease: string) {
    const [row] = yield* sql<RunRow>`
      UPDATE silan_runs AS r SET status = 'running', lease = ${lease}, steering_run_id = NULL
      WHERE run_id = ${id} AND status = 'queued'
      RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
        conversation_id AS conversationId, input_message_id AS inputMessageId, status, failure,
        material_names_json AS materialNamesJson, activity_json AS activityJson, origin,
        actor_bot_id AS actorBotId, actor_bot_name AS actorBotName
    `;
    if (row) yield* record(row, id, { type: "runUpdated", run: summaryFromRow(row) });
    return row !== undefined;
  });

  const settle = Effect.fn("SilanRunStore.settle")(function* (
    id: SilanRunId,
    lease: string,
    status: Exclude<SilanRunStatus, "queued" | "running">,
    failure: SilanRunFailure | null,
    outcome?: SilanRunOutcome,
  ) {
    const limit = outcome?.budgetLimit;
    const activity = limit
      ? sql`json_insert(activity_json, '$[#]', json_extract(${encodeActivity([{ kind: "budget", limit }])}, '$[0]'))`
      : sql`activity_json`;
    const [row] = yield* sql<RunRow>`
      UPDATE silan_runs SET status = ${status}, failure = ${failure}, lease = NULL,
        truncated = ${Number(outcome?.truncated === true)},
        budget_limited = ${Number(limit !== undefined)}, activity_json = ${activity}
      WHERE run_id = ${id} AND status = 'running' AND lease = ${lease}
      RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
        conversation_id AS conversationId, input_message_id AS inputMessageId, status, failure,
        material_names_json AS materialNamesJson, activity_json AS activityJson, origin,
        actor_bot_id AS actorBotId, actor_bot_name AS actorBotName,
        truncated, budget_limited AS budgetLimited
    `;
    if (row) {
      const summary = summaryFromRow(row);
      const memoryUses = outcome?.memoryUses;
      yield* record(row, id, {
        type: "runUpdated",
        run: memoryUses && memoryUses.length > 0 ? { ...summary, memoryUses } : summary,
      });
    }
    return row !== undefined;
  });

  const isRunning = Effect.fn("SilanRunStore.isRunning")(function* (
    run: SilanRunScope & {
      readonly id: SilanRunId;
      readonly sessionId: AuthSessionId;
    },
    lease: string,
  ) {
    const [row] = yield* sql`
      SELECT 1 FROM silan_runs WHERE ${scoped(run)} AND run_id = ${run.id}
        AND session_id = ${run.sessionId}
        AND status = 'running' AND lease = ${lease}
    `;
    return row !== undefined;
  });

  const advanceContextEpoch = Effect.fn("SilanRunStore.advanceContextEpoch")(function* (
    run: SilanRunScope & { readonly id: SilanRunId },
    lease: string,
    epoch: number,
  ) {
    const rows = yield* sql`
      UPDATE silan_runs
      SET scope_context_epoch = ${epoch}, context_text_offset = length(CAST(text AS BLOB))
      WHERE ${scoped(run)} AND run_id = ${run.id} AND status = 'running' AND lease = ${lease}
      RETURNING run_id
    `;
    return rows.length === 1;
  });

  const recordInterruptions = Effect.fn("SilanRunStore.recordInterruptions")(function* (
    rows: ReadonlyArray<RunRow>,
  ) {
    for (const row of rows) {
      yield* record(row, row.id, { type: "runUpdated", run: summaryFromRow(row) });
    }
  });

  const stop = Effect.fn("SilanRunStore.stop")(function* (scope: SilanRunScope, id: SilanRunId) {
    yield* sql`
      UPDATE silan_action_journal SET state = 'unknown', recovered = 1
      WHERE run_id = ${id} AND tool GLOB 'mcp_*' AND state = 'executing'
        AND EXISTS (SELECT 1 FROM silan_runs WHERE ${scoped(scope)} AND run_id = ${id} AND status = 'running')
    `;
    const recovered = yield* recoveryForRun(id);
    const activity = recovered?.unknown
      ? appendActivity({ kind: "recovery", recovered })
      : sql`activity_json`;
    const changed = yield* sql<RunRow>`
      UPDATE silan_runs SET status = 'interrupted', failure = NULL, lease = NULL, steering_run_id = NULL, activity_json = ${activity}
      WHERE ${scoped(scope)} AND run_id = ${id} AND status IN ('queued', 'running')
        AND steering_run_id IS NULL
      RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
        conversation_id AS conversationId, input_message_id AS inputMessageId,
        status, failure, material_names_json AS materialNamesJson, activity_json AS activityJson, origin,
        actor_bot_id AS actorBotId, actor_bot_name AS actorBotName
    `;
    yield* recordInterruptions(changed);
    const [row] = yield* sql<RunRow>`
      SELECT ${columns} FROM silan_runs r WHERE ${scoped(scope)} AND run_id = ${id}
    `;
    return (
      row && {
        changed: changed.length > 0,
        run: { ...summaryFromRow(row), text: row.text, sequence: row.sequence },
      }
    );
  });

  const stopActive = Effect.fn("SilanRunStore.stopActive")(function* (scope: SilanRunScope) {
    const activeRows = yield* sql<{
      readonly id: SilanRunId;
      readonly status: SilanRunStatus;
    }>`
      SELECT run_id AS id, status FROM silan_runs
      WHERE ${scoped(scope)} AND status IN ('running', 'queued') AND steering_run_id IS NULL
      ORDER BY CASE status WHEN 'running' THEN 0 ELSE 1 END, created_at ASC, rowid ASC
    `;
    if (activeRows.length === 0) {
      return {
        stoppedRunIds: [] as ReadonlyArray<SilanRunId>,
        interruptedRun: undefined as SilanRunProjection | undefined,
      };
    }
    const stoppedRunIds: SilanRunId[] = [];
    let interruptedRun: SilanRunProjection | undefined;
    for (const candidate of activeRows) {
      const stopped = yield* stop(scope, candidate.id);
      if (!stopped || !stopped.changed) continue;
      stoppedRunIds.push(candidate.id);
      if (interruptedRun === undefined) {
        interruptedRun = stopped.run;
      }
    }
    return { stoppedRunIds, interruptedRun };
  });

  const recover = Effect.fn("SilanRunStore.recover")(function* (
    classified: ReadonlySet<SilanRunId>,
  ) {
    // A crash can lose live text, so resume beyond every position its stream could have sent.
    yield* sql`
      UPDATE silan_run_sequences SET sequence = reserved_sequence
      WHERE reserved_sequence > sequence AND (environment_id, owner_scope, conversation_id) IN (
        SELECT environment_id, owner_scope, conversation_id FROM silan_runs
        WHERE status IN ('queued', 'running') AND status = 'running'
      )
    `;
    for (const id of classified) {
      const recovered = yield* recoveryForRun(id);
      if (!recovered) continue;
      const [row] = yield* sql<RunRow>`
        UPDATE silan_runs SET activity_json = ${appendActivity({ kind: "recovery", recovered })}
        WHERE run_id = ${id}
        RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
          conversation_id AS conversationId, input_message_id AS inputMessageId, status, failure,
          material_names_json AS materialNamesJson, activity_json AS activityJson, origin,
          actor_bot_id AS actorBotId, actor_bot_name AS actorBotName
      `;
      if (row?.status === "interrupted") {
        yield* record(row, row.id, { type: "runUpdated", run: summaryFromRow(row) });
      }
    }
    const rows = yield* sql<RunRow>`
      UPDATE silan_runs SET status = 'interrupted', failure = NULL, lease = NULL
      WHERE status = 'running'
      RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
        conversation_id AS conversationId, input_message_id AS inputMessageId,
        status, failure, material_names_json AS materialNamesJson, activity_json AS activityJson, origin,
        actor_bot_id AS actorBotId, actor_bot_name AS actorBotName
    `;
    yield* recordInterruptions(rows);
  });

  return {
    active,
    hasQueuedUserInput,
    queuedCoordinatorWithUserInput,
    queueState,
    insert,
    steering,
    consumeSteering,
    get,
    requeue,
    requeueForCredentialResult,
    start,
    settle,
    isRunning,
    advanceContextEpoch,
    stop,
    stopActive,
    recover,
  };
}
