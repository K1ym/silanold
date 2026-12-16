import { IsoDateTime, type ThreadId } from "@t3tools/contracts";
import type {
  SilanExecutionProviderRequestKind,
  SilanExecutionStoredEvent,
} from "@t3tools/contracts/silan/execution";
import {
  SilanCredentialRequestId,
  type SilanCredentialRequestStatus,
} from "@t3tools/contracts/silan/credentials";
import type {
  SilanBotDecision,
  SilanBotId,
  SilanBotThreadAssignment,
} from "@t3tools/contracts/silan/bots";
import type { SilanScopeId } from "@t3tools/contracts/silan/domain";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type { SilanOwner } from "../../foundation/SilanStore.ts";
import { isLiveWorkRun } from "../SilanRecovery.ts";
import type { SilanBotGovernance } from "./botGovernance.ts";
import type { SilanBotShared } from "./botRunners.ts";
import {
  decodeAssignment,
  decodeDecision,
  encodeAssignment,
  type PublishBotEvent,
  type SilanBotDeps,
  type StoredThreadRow,
  type ThreadStatus,
} from "./botShared.ts";

export function makeBotThreadSupervisor(
  deps: SilanBotDeps,
  shared: SilanBotShared,
  governance: SilanBotGovernance,
) {
  const {
    sql,
    scope,
    scheduler,
    execution,
    followingThreads,
    credentials,
    store,
    digest,
    encoder,
  } = deps;

  const releaseThreadLease = (threadId: ThreadId) =>
    execution?.releaseRuntimeCredentials
      ? execution.releaseRuntimeCredentials(threadId).pipe(Effect.ignore)
      : Effect.void;

  const mapSecretStatus = (
    secretStatus: "pending" | "saved" | "declined" | "cancelled",
  ): SilanCredentialRequestStatus =>
    secretStatus === "pending" ? "pending" : secretStatus === "saved" ? "saved" : "cancelled";

  const observePathBThreadEvent = Effect.fn("SilanBotService.observePathBThreadEvent")(function* (
    owner: SilanOwner,
    threadId: ThreadId,
    stored: SilanExecutionStoredEvent,
    notify: PublishBotEvent,
  ) {
    if (!execution?.available.orchestration) return true;
    const [row] = yield* sql<StoredThreadRow>`
      SELECT thread_id AS threadId, bot_id AS botId, project_id AS projectId,
        work_id AS workId, status, provider_sequence AS providerSequence,
        run_id AS runId, assignment_json AS json
      FROM silan_bot_threads
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND thread_id = ${threadId}
        AND work_id IS NULL
    `;
    if (!row) return true;
    if (stored.sequence > 0 && row.providerSequence >= stored.sequence) return false;

    const assignment = decodeAssignment(row.json);
    const { event, sequence } = stored;
    const at = DateTime.formatIso(event.occurredAt);

    if (event.type === "run.updated") {
      const runStatus = event.payload.status;
      let nextStatus: ThreadStatus = row.status;
      let terminal = false;
      if (runStatus === "queued" || runStatus === "starting" || runStatus === "preparing") {
        nextStatus = "starting";
      } else if (runStatus === "running") {
        nextStatus = "running";
      } else if (runStatus === "waiting") {
        nextStatus = "needsYou";
      } else if (runStatus === "completed") {
        nextStatus = "completed";
        terminal = true;
      } else if (runStatus === "failed") {
        nextStatus = "failed";
        terminal = true;
      } else if (
        runStatus === "interrupted" ||
        runStatus === "cancelled" ||
        runStatus === "rolled_back"
      ) {
        nextStatus = "cancelled";
        terminal = true;
      }

      const updatedAssignment: SilanBotThreadAssignment = {
        ...assignment,
        updatedAt: at,
      };
      yield* sql`
        UPDATE silan_bot_threads
        SET status = ${nextStatus}, provider_sequence = ${sequence},
          run_id = ${event.payload.id}, assignment_json = ${encodeAssignment(updatedAssignment)},
          updated_at = ${at}
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND thread_id = ${threadId}
      `;

      if (terminal) {
        yield* releaseThreadLease(threadId);
      }
      if (terminal && deps.unifiedMemory) {
        yield* deps.unifiedMemory.expireThreadGrants(owner, { threadId, now: at });
      }
      if (runStatus === "completed") {
        yield* shared.recordBotOutcome(owner, row.botId, "completed", { threadId }, notify);
      } else if (runStatus === "failed") {
        yield* shared.recordBotOutcome(owner, row.botId, "failed", { threadId }, notify);
      }
      yield* shared.publishActivityForBot(owner, row.botId, notify);
      return terminal;
    }

    if (event.type === "turn-item.updated" && event.payload.type === "secret_request") {
      const secretItem = event.payload;
      if (credentials !== undefined) {
        const hashHex = yield* digest.digestHex(
          Digest.sha256,
          encoder.encode(`bot-secret:${threadId}:${secretItem.id}`),
        );
        const requestId = SilanCredentialRequestId.make(`req_${hashHex.slice(0, 20)}`);
        const status = mapSecretStatus(secretItem.secretStatus);
        const record = yield* credentials
          .upsertBridgedSecretRequest(owner, {
            requestId,
            conversationId: assignment.conversationId,
            runId: null,
            spaceId: assignment.spaceId ?? null,
            status,
            label: secretItem.label,
            reason: secretItem.reason,
            url: secretItem.url ?? null,
            origin: {
              kind: "botThread",
              threadId,
              turnItemId: secretItem.id,
              botId: row.botId,
            },
            at: IsoDateTime.make(at),
          })
          .pipe(Effect.option);
        if (Option.isSome(record)) {
          const eventSeq = yield* store.nextScopeEventSequence(owner, at);
          yield* notify({
            type: "credentialRequestUpdated",
            environmentId: owner.environmentId,
            ownerScope: owner.ownerScope,
            sequence: eventSeq,
            request: record.value,
          });
        }
        const nextStatus: ThreadStatus =
          status === "pending" ? "needsYou" : row.status === "needsYou" ? "running" : row.status;
        yield* sql`
          UPDATE silan_bot_threads
          SET status = ${nextStatus}, provider_sequence = ${sequence}, updated_at = ${at}
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND thread_id = ${threadId}
        `;
        yield* shared.publishActivityForBot(owner, row.botId, notify);
      }
      return false;
    }

    if (event.type === "runtime-request.updated" && event.payload.kind !== "dynamic_tool_call") {
      const requestId = event.payload.id;
      if (event.payload.status === "pending") {
        const projection = yield* execution
          .getThreadRecords(threadId, ["turnItems"], {
            turnItemRequestIds: [requestId],
          })
          .pipe(Effect.option);
        const turnItems = Option.isSome(projection) ? projection.value.turnItems : [];
        const threadRecord = Option.isSome(projection) ? projection.value.thread : undefined;
        const requestItem = turnItems.find(
          (item) => item.type === "user_input_request" || item.type === "approval_request",
        );
        const requestKind: SilanExecutionProviderRequestKind | "user-input" =
          requestItem?.type === "user_input_request"
            ? "user-input"
            : requestItem?.type === "approval_request"
              ? requestItem.requestKind
              : (event.payload.kind as SilanExecutionProviderRequestKind);
        const prompt =
          requestItem?.type === "user_input_request"
            ? requestItem.questions.map(({ question }) => question).join("\n")
            : requestItem?.type === "approval_request"
              ? (requestItem.prompt ?? requestItem.reason ?? requestItem.requestKind)
              : event.payload.kind;

        const outcome = yield* governance.public.evaluateAndRecordThreadRequest({
          owner,
          botId: row.botId,
          projectId: row.projectId,
          threadId,
          workId: null,
          roleInTask: assignment.roleInTask,
          effectiveAccess: assignment.effectiveAccess,
          requestId,
          requestKind,
          prompt,
          instanceId: threadRecord?.providerInstanceId,
          directory: threadRecord?.worktreePath ?? undefined,
          at,
          persistStepUpDecision: true,
        });

        const nextStatus: ThreadStatus = outcome.verdict === "stepUp" ? "needsYou" : row.status;
        yield* sql`
          UPDATE silan_bot_threads
          SET status = ${nextStatus}, provider_sequence = ${sequence}, updated_at = ${at}
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND thread_id = ${threadId}
        `;
        yield* shared.publishActivityForBot(
          owner,
          row.botId,
          notify,
          outcome.verdict === "stepUp" ? outcome.decision : undefined,
        );
      } else {
        // Request resolved (either by us or directly inside the T3 thread UI).
        const [pendingRow] = yield* sql<{ readonly json: string }>`
          SELECT decision_json AS json FROM silan_bot_decisions
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND thread_id = ${threadId}
            AND runtime_request_id = ${requestId}
            AND verdict = 'pendingUser'
          LIMIT 1
        `;
        if (pendingRow) {
          const pending = decodeDecision(pendingRow.json);
          const settled: SilanBotDecision = {
            ...pending,
            verdict: event.payload.status === "resolved" ? "userApproved" : "userDenied",
            decidedAt: at,
          };
          yield* shared.recordDecisionRow(settled);
        }
        const nextStatus: ThreadStatus = row.status === "needsYou" ? "running" : row.status;
        yield* sql`
          UPDATE silan_bot_threads
          SET status = ${nextStatus}, provider_sequence = ${sequence}, updated_at = ${at}
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND thread_id = ${threadId}
        `;
        yield* shared.publishActivityForBot(owner, row.botId, notify, null);
      }
    }
    return false;
  });

  const followPathBThread = Effect.fn("SilanBotService.followPathBThread")(function* (
    owner: SilanOwner,
    threadId: ThreadId,
    afterSequence: number,
    notify: PublishBotEvent,
  ) {
    if (!execution?.available.orchestration) return;
    const key = `${owner.environmentId}:${owner.ownerScope}:${threadId}`;
    if (followingThreads.has(key)) return;
    followingThreads.add(key);
    yield* execution.streamStoredEventsFrom({ threadId, afterSequence }).pipe(
      Stream.mapEffect((stored) =>
        scheduler.withBackground(observePathBThreadEvent(owner, threadId, stored, notify)),
      ),
      Stream.takeUntil((terminal) => terminal),
      Stream.runDrain,
      Effect.catch((cause) =>
        Effect.logWarning("Silan Bot thread supervisor stopped on error", {
          threadId,
          cause,
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          followingThreads.delete(key);
        }),
      ),
      Effect.interruptible,
      Effect.forkIn(scope),
    );
  });

  const recover = Effect.fn("SilanBotService.recover")(function* (notify: PublishBotEvent) {
    if (!execution?.available.orchestration) return;
    const rows = yield* sql<{
      readonly environmentId: SilanOwner["environmentId"];
      readonly ownerScope: SilanScopeId;
      readonly principalId: SilanOwner["principalId"];
      readonly threadId: ThreadId;
      readonly botId: SilanBotId;
      readonly providerSequence: number;
    }>`
      SELECT t.environment_id AS environmentId, t.owner_scope AS ownerScope,
        s.owner_principal_id AS principalId, t.thread_id AS threadId,
        t.bot_id AS botId, t.provider_sequence AS providerSequence
      FROM silan_bot_threads t
      JOIN silan_scope_states s
        ON s.environment_id = t.environment_id AND s.owner_scope = t.owner_scope
      WHERE t.work_id IS NULL AND t.status IN ('starting', 'running', 'needsYou')
    `;
    for (const row of rows) {
      const owner: SilanOwner = {
        environmentId: row.environmentId,
        ownerScope: row.ownerScope,
        principalId: row.principalId,
      };
      const projection = Option.getOrUndefined(
        yield* execution.getThreadRecords(row.threadId, ["runs"]).pipe(Effect.option),
      );
      const latestRun = projection?.runs.at(-1);
      if (
        !projection ||
        projection.thread.deletedAt !== null ||
        (latestRun !== undefined && !isLiveWorkRun(latestRun.status))
      ) {
        const at = DateTime.formatIso(yield* DateTime.now);
        const settledStatus: ThreadStatus =
          latestRun?.status === "completed"
            ? "completed"
            : latestRun?.status === "failed"
              ? "failed"
              : "cancelled";
        yield* releaseThreadLease(row.threadId);
        yield* sql`
          UPDATE silan_bot_threads
          SET status = ${settledStatus}, updated_at = ${at}
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND thread_id = ${row.threadId}
        `;
      } else {
        yield* followPathBThread(owner, row.threadId, row.providerSequence, notify);
      }
    }
  });

  return {
    followPathBThread,
    public: {
      recover,
    },
  };
}

export type SilanBotThreadSupervisor = ReturnType<typeof makeBotThreadSupervisor>;
