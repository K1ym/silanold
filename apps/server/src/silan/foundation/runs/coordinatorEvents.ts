import type { AuthSessionId } from "@t3tools/contracts";
import type { SilanWorkId } from "@t3tools/contracts/silan/delegation";
import {
  SilanMessageId,
  SilanRevision,
  type SilanConversationMessage,
  type SilanPrincipalId,
  type SilanRunId,
} from "@t3tools/contracts/silan/domain";
import type { SecureRandom } from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import type { makeRunLifecycle } from "./runLifecycle.ts";
import { SilanCredentialContinuationItem, runQueries, type SilanRunScope } from "./shared.ts";

const WorkEventKind = Schema.Literals([
  "work_completed",
  "work_failed",
  "work_cancelled",
  "work_needs_verification",
  "work_blocked_credential",
  "work_blocked_approval",
  "work_unblocked",
  "work_gate_finished",
  "work_eval_finished",
  "work_blind_review_finished",
]);

const WorkEventPayload = Schema.Struct({
  status: Schema.optionalKey(
    Schema.Literals([
      "approved",
      "blocked",
      "cancelled",
      "clarification",
      "completed",
      "declined",
      "executed",
      "failed",
      "needsVerification",
      "passed",
      "proposed",
      "running",
      "skipped",
      "verified",
    ]),
  ),
  sequence: Schema.optionalKey(Schema.Int),
  exitCode: Schema.optionalKey(Schema.Int),
});

const Payload = Schema.fromJsonString(
  Schema.Struct({
    ...WorkEventPayload.fields,
    credentialResult: Schema.optionalKey(SilanCredentialContinuationItem),
  }),
);
const encodePayload = Schema.encodeSync(Payload);
const decodePayload = Schema.decodeSync(Payload);

export type SilanCoordinatorEventInput = SilanRunScope & {
  readonly eventKey: string;
  readonly createdAt?: string;
} & (
    | {
        readonly kind: typeof WorkEventKind.Type;
        readonly workId: SilanWorkId;
        readonly attempt?: number | null;
        readonly revision?: number | null;
        readonly baseCommit?: string | null;
        readonly headCommit?: string | null;
        readonly payload?: typeof WorkEventPayload.Type;
      }
    | {
        readonly kind: "credential_resolved";
        readonly credential: SilanCredentialContinuationItem;
      }
  );

interface CoordinatorEventRow {
  readonly eventKey: string;
  readonly workId: SilanWorkId | null;
  readonly attempt: number | null;
  readonly kind: SilanCoordinatorEventInput["kind"];
  readonly revision: number | null;
  readonly baseCommit: string | null;
  readonly headCommit: string | null;
  readonly payloadJson: string;
  readonly createdAt: string;
}

const gitSha = (value: string | null | undefined) =>
  value && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu.test(value) ? value : null;

export function makeCoordinatorEvents(
  sql: SqlClient.SqlClient,
  random: SecureRandom["Service"],
  runs: Pick<ReturnType<typeof makeRunLifecycle>, "insert">,
) {
  const { scoped } = runQueries(sql);

  const enqueueCoordinatorEvent = Effect.fn("SilanRunStore.enqueueCoordinatorEvent")(function* (
    event: SilanCoordinatorEventInput,
  ) {
    const work = event.kind === "credential_resolved" ? undefined : event;
    const credential = event.kind === "credential_resolved" ? event.credential : undefined;
    const payload = encodePayload(
      credential === undefined ? (work?.payload ?? {}) : { credentialResult: credential },
    );
    const at = event.createdAt ?? DateTime.formatIso(yield* DateTime.now);
    const [inserted] = yield* sql`
      INSERT INTO silan_coordinator_events (
        event_key, environment_id, owner_scope, conversation_id, work_id, attempt, kind,
        revision, base_commit, head_commit, payload_json, created_at
      ) VALUES (
        ${event.eventKey}, ${event.environmentId}, ${event.ownerScope}, ${event.conversationId},
        ${work?.workId ?? null}, ${work?.attempt ?? null}, ${event.kind}, ${work?.revision ?? null},
        ${gitSha(work?.baseCommit)}, ${gitSha(work?.headCommit)}, ${payload}, ${at}
      ) ON CONFLICT (event_key) DO NOTHING RETURNING event_key
    `;
    return inserted !== undefined;
  });

  const listCoordinatorEvents = Effect.fn("SilanRunStore.listCoordinatorEvents")(function* (
    scope: SilanRunScope,
    runId: SilanRunId,
  ) {
    const rows = yield* sql<CoordinatorEventRow>`
      SELECT event_key AS eventKey, work_id AS workId, attempt, kind, revision,
        base_commit AS baseCommit, head_commit AS headCommit, payload_json AS payloadJson,
        created_at AS createdAt
      FROM silan_coordinator_events
      WHERE ${scoped(scope)} AND claimed_by_run_id = ${runId}
      ORDER BY created_at, event_key
    `;
    return rows.map(({ payloadJson, ...event }) => ({
      ...event,
      payload: decodePayload(payloadJson),
    }));
  });

  const coordinatorSessions = Effect.fn("SilanRunStore.coordinatorSessions")(
    (scope: SilanRunScope) =>
      sql<{ readonly sessionId: AuthSessionId; readonly id: SilanRunId }>`
      SELECT session_id AS sessionId, run_id AS id
      FROM silan_runs WHERE ${scoped(scope)} AND origin = 'user' AND actor_bot_id IS NULL
      GROUP BY session_id ORDER BY max(rowid) DESC
    `,
  );

  const pendingCoordinatorScopes = Effect.fn("SilanRunStore.pendingCoordinatorScopes")(
    () =>
      sql<SilanRunScope>`
      SELECT environment_id AS environmentId, owner_scope AS ownerScope, conversation_id AS conversationId
      FROM (
        SELECT environment_id, owner_scope, conversation_id, created_at
        FROM silan_coordinator_events WHERE consumed_at IS NULL AND claimed_by_run_id IS NULL
        UNION ALL
        SELECT environment_id, owner_scope, conversation_id, created_at
        FROM silan_credential_requests
        WHERE auto_continue = 1 AND status IN ('saved', 'cancelled', 'expired') AND conversation_id <> ''
      ) pending
      WHERE EXISTS (
        SELECT 1 FROM silan_conversations c WHERE c.environment_id = pending.environment_id
          AND c.owner_scope = pending.owner_scope AND c.conversation_id = pending.conversation_id
          AND c.lifecycle = 'active'
      ) AND NOT EXISTS (
        SELECT 1 FROM silan_runs r WHERE r.environment_id = pending.environment_id
          AND r.owner_scope = pending.owner_scope AND r.conversation_id = pending.conversation_id
          AND r.status IN ('queued', 'running')
      )
      GROUP BY environment_id, owner_scope, conversation_id
      ORDER BY min(created_at), conversation_id
    `,
  );

  const hasUnclaimedCoordinatorEvents = Effect.fn("SilanRunStore.hasUnclaimedCoordinatorEvents")(
    function* (scope: SilanRunScope) {
      const [row] = yield* sql`
        SELECT 1 FROM silan_coordinator_events
        WHERE ${scoped(scope)} AND consumed_at IS NULL AND claimed_by_run_id IS NULL LIMIT 1
      `;
      return row !== undefined;
    },
  );

  const claimCoordinatorEvents = Effect.fn("SilanRunStore.claimCoordinatorEvents")(function* (
    scope: SilanRunScope,
    authority: {
      readonly sessionId: AuthSessionId;
      readonly principalId: SilanPrincipalId;
      readonly epoch: number;
    },
  ) {
    const [idle] = yield* sql<{ readonly ordinal: number; readonly contextOrdinal: number }>`
      SELECT COALESCE((
        SELECT min(ordinal) FROM silan_conversation_messages
        WHERE ${scoped(scope)} AND ordinal > 4503599627370496
      ), 9007199254740991) - 1 AS ordinal, c.message_count + 1 AS contextOrdinal
      FROM silan_conversations c WHERE ${scoped(scope)} AND c.lifecycle = 'active'
        AND (c.space_id IS NULL OR EXISTS (
          SELECT 1 FROM silan_spaces space
          WHERE space.environment_id = c.environment_id AND space.owner_scope = c.owner_scope
            AND space.space_id = c.space_id AND space.status IN ('candidate', 'active')
        ))
        AND (c.mount_id IS NULL OR EXISTS (
          SELECT 1 FROM silan_space_mounts mount
          WHERE mount.environment_id = c.environment_id AND mount.owner_scope = c.owner_scope
            AND mount.space_id = c.space_id AND mount.mount_id = c.mount_id
        ))
        AND NOT EXISTS (
          SELECT 1 FROM silan_runs WHERE ${scoped(scope)} AND status IN ('queued', 'running')
        )
        AND NOT EXISTS (SELECT 1 FROM silan_queued_messages WHERE ${scoped(scope)})
        AND EXISTS (
          SELECT 1 FROM silan_coordinator_events
          WHERE ${scoped(scope)} AND consumed_at IS NULL AND claimed_by_run_id IS NULL
        )
    `;
    if (!idle) return undefined;

    const now = DateTime.formatIso(yield* DateTime.now);
    const message: SilanConversationMessage = {
      ...scope,
      id: SilanMessageId.make(yield* random.uuidV4()),
      authorPrincipalId: authority.principalId,
      origin: "coordinator_continuation",
      kind: "user",
      ordinal: idle.ordinal,
      content: "",
      lifecycle: "archived",
      revision: SilanRevision.make(1),
      createdAt: now,
      updatedAt: now,
    };
    // Keep the internal anchor out of the active-message write paths and their ordinal allocator.
    yield* sql`
      INSERT INTO silan_conversation_messages (
        environment_id, owner_scope, conversation_id, message_id, author_principal_id, kind, origin,
        ordinal, context_ordinal, sequence, content, lifecycle, revision, created_at, updated_at
      ) VALUES (
        ${scope.environmentId}, ${scope.ownerScope}, ${scope.conversationId}, ${message.id},
        ${authority.principalId}, 'user', 'coordinator_continuation', ${idle.ordinal}, ${idle.contextOrdinal},
        1, '', 'archived', 1, ${now}, ${now}
      )
    `;
    const runId = yield* runs.insert(message, authority.sessionId, authority.epoch, []);
    yield* sql`
      UPDATE silan_coordinator_events SET claimed_by_run_id = ${runId}
      WHERE ${scoped(scope)} AND consumed_at IS NULL AND claimed_by_run_id IS NULL
    `;
    return runId;
  }, sql.withTransaction);

  const consumeCoordinatorEvents = Effect.fn("SilanRunStore.consumeCoordinatorEvents")(function* (
    scope: SilanRunScope,
    runId: SilanRunId,
  ) {
    const at = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      UPDATE silan_coordinator_events SET consumed_at = ${at}
      WHERE ${scoped(scope)} AND claimed_by_run_id = ${runId} AND consumed_at IS NULL
    `;
  });

  const releaseCoordinatorEvents = Effect.fn("SilanRunStore.releaseCoordinatorEvents")(
    (scope?: SilanRunScope) => sql`
      UPDATE silan_coordinator_events SET claimed_by_run_id = NULL
      WHERE consumed_at IS NULL
        ${scope ? sql`AND ${scoped(scope)}` : sql``}
        AND claimed_by_run_id IN (
          SELECT run_id FROM silan_runs WHERE origin = 'coordinator_continuation'
          AND status IN ('interrupted', 'failed')
        )
    `,
  );

  return {
    enqueueCoordinatorEvent,
    recordCoordinatorEvent: enqueueCoordinatorEvent,
    listCoordinatorEvents,
    coordinatorSessions,
    pendingCoordinatorScopes,
    hasUnclaimedCoordinatorEvents,
    claimCoordinatorEvents,
    consumeCoordinatorEvents,
    releaseCoordinatorEvents,
  };
}
