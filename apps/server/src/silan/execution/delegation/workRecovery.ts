import { publishWorkLifecycle } from "../policy/workLifecycle.ts";
import { latestSilanExecutionProviderTurnForAttempt } from "@t3tools/contracts/silan/execution";
import { SilanWork, type SilanWorkId } from "@t3tools/contracts/silan/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as SilanExecutionPort from "../port/SilanExecutionPort.ts";
import { type PublishBotEvent } from "../SilanBotService.ts";
import { type SilanOwner } from "../../foundation/SilanStore.ts";
import { SilanWorkPolicy } from "../SilanWorkPolicy.ts";
import { isLiveWorkRun } from "../SilanRecovery.ts";
import { SilanWorkerScheduler } from "../SilanWorkerScheduler.ts";
import type * as WorkLock from "@t3tools/shared/KeyedLock";
import {
  type Notify,
  failed,
  fail,
  active,
  noopBotNotify,
  transition,
  workAttemptMessageId,
} from "./workAttemptModel.ts";
import { type makeWorkAttemptStore } from "./workAttemptStore.ts";
import { type makeWorkStop } from "./workStop.ts";
import { type makeWorkObservation } from "./workObservation.ts";

export function makeWorkRecovery({
  policy,
  execution,
  sql,
  lock,
  scheduler,
  store,
  latest,
  save,
  update,
  markUncertain,
  follow,
  complete,
  isFollowing,
}: {
  policy: SilanWorkPolicy["Service"];
  execution: SilanExecutionPort.SilanExecutionPort["Service"];
  sql: SqlClient.SqlClient;
  lock: WorkLock.KeyedLock<SilanWorkId>;
  scheduler: SilanWorkerScheduler["Service"];
  store: import("../../foundation/SilanStore.ts").SilanStore["Service"];
  latest: ReturnType<typeof makeWorkAttemptStore>["latest"];
  save: ReturnType<typeof makeWorkAttemptStore>["save"];
  update: ReturnType<typeof makeWorkAttemptStore>["update"];
  markUncertain: ReturnType<typeof makeWorkStop>["markUncertain"];
  follow: ReturnType<typeof makeWorkObservation>["follow"];
  complete: ReturnType<typeof makeWorkObservation>["complete"];
  isFollowing: ReturnType<typeof makeWorkObservation>["isFollowing"];
}) {
  const recover = Effect.fn("SilanDelegationService.recover")(function* (
    notify: Notify,
    notifyBot: PublishBotEvent = noopBotNotify,
  ) {
    const works = yield* sql<
      SilanOwner & { workId: SilanWorkId; conversationId: SilanWork["conversationId"] }
    >`
      SELECT DISTINCT w.id AS workId, w.environment_id AS environmentId, w.owner_scope AS ownerScope,
        w.principal_id AS principalId, w.conversation_id AS conversationId
      FROM silan_work_delegations d JOIN silan_work w ON w.id = d.work_id
      WHERE d.status IN ('starting', 'running', 'clarification') OR d.stop_pending = 1
    `;
    for (const { workId, conversationId, ...owner } of works) {
      yield* lock
        .withLock(
          workId,
          Effect.gen(function* () {
            const row = yield* latest(workId);
            if (
              !row ||
              isFollowing(row.claimId) ||
              (!active(row.delegation.status) && row.stopPending !== 1)
            )
              return;
            const authorize = Effect.succeed(owner);
            const { work } = yield* policy.get(authorize, { workId, conversationId });
            const { threadId, runId } = row.delegation;
            const projection = Option.getOrUndefined(
              yield* execution
                .getThreadRecords(
                  threadId,
                  ["runs", "providerTurns"],
                  runId ? { runIds: [runId] } : undefined,
                )
                .pipe(Effect.option),
            );
            const run =
              projection?.thread.deletedAt === null
                ? (projection.runs.find((run) =>
                    runId
                      ? run.id === runId
                      : run.userMessageId === workAttemptMessageId(work.id, row.delegation.attempt),
                  ) ??
                  (runId || row.delegation.attempt > 1
                    ? undefined
                    : projection.runs.find(({ ordinal }) => ordinal === 1)))
                : undefined;
            const live = run && isLiveWorkRun(run.status);
            const turn =
              run &&
              projection &&
              latestSilanExecutionProviderTurnForAttempt(
                projection.providerTurns.filter(({ nodeId }) => nodeId === run.rootNodeId),
                run.activeAttemptId,
              );
            const finished =
              run?.status === "completed" ||
              (!live && run?.status !== "rolled_back" && turn?.status === "completed");
            if (row.stopPending === 1) {
              if (finished || (!live && turn?.status === "failed")) {
                yield* sql`UPDATE silan_work_delegations SET stop_pending = 0 WHERE work_id = ${workId} AND attempt = ${row.delegation.attempt}`;
              } else yield* markUncertain(owner, work, row, notify);
              return;
            }
            if (!run || (!finished && !live)) {
              yield* markUncertain(owner, work, row, notify);
              return;
            }
            yield* Effect.gen(function* () {
              yield* policy.withClaim(authorize, workId, row.claimId, () => Effect.void);
              const linked = { ...row, delegation: { ...row.delegation, runId: run.id } };
              if (runId !== run.id) yield* save(workId, linked.delegation, linked.providerSequence);
              if (finished && row.steerMessagesJson === "[]") {
                yield* scheduler.withBackground(
                  complete(
                    owner,
                    work,
                    linked,
                    run.id,
                    DateTime.formatIso(
                      turn?.completedAt ?? run.completedAt ?? (yield* DateTime.now),
                    ),
                    row.providerSequence,
                    notify,
                    notifyBot,
                  ),
                );
              } else {
                if (live && run.startedAt && linked.delegation.status === "starting") {
                  yield* update(
                    owner,
                    workId,
                    linked,
                    { type: "running", at: DateTime.formatIso(run.startedAt) },
                    0,
                    notify,
                  );
                }
                yield* follow(owner, work, linked, run.id, notify, notifyBot);
              }
            }).pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Unable to reconcile Silan Work", { workId, cause }).pipe(
                  Effect.andThen(markUncertain(owner, work, row, notify)),
                ),
              ),
            );
          }),
        )
        .pipe(
          Effect.catchTags({
            SilanWorkError: (cause) =>
              Effect.logWarning("Unable to read Silan Work for recovery", { workId, cause }),
            SilanAccessDeniedError: (cause) =>
              Effect.logWarning("Unable to authorize Silan Work recovery", { workId, cause }),
          }),
        );
    }
  });

  const reconcileUncertainWork = Effect.fn("SilanDelegationService.reconcileUncertainWork")(
    function* (
      owner: SilanOwner,
      input: {
        readonly workId: SilanWorkId;
        readonly conversationId: SilanWork["conversationId"];
        readonly expectedRevision: SilanWork["revision"];
        readonly expectedHeadCommit: string;
      },
      notify: Notify,
    ) {
      const { work } = yield* policy.get(Effect.succeed(owner), input);
      if (work.revision !== input.expectedRevision) return yield* fail("revisionConflict");
      const row = yield* latest(work.id);
      if (
        !row ||
        row.delegation.status !== "needsVerification" ||
        row.delegation.result ||
        work.resource.kind !== "projectWorktree" ||
        row.directory !== work.resource.directory
      ) {
        return yield* fail("invalidResultState");
      }
      const checked = yield* execution
        .collectWorkGitHandoff({
          cwd: row.directory,
          baseCommit: work.resource.baseCommit,
        })
        .pipe(Effect.mapError(() => fail("gitHandoffUnavailable")));
      if (checked.collectionStatus !== "complete" || checked.branch !== work.resource.branch) {
        return yield* fail("gitHandoffUnavailable");
      }
      if (checked.headCommit !== input.expectedHeadCommit) return yield* fail("headCommitMismatch");
      const projection = yield* execution.getThreadRecords(row.delegation.threadId, ["runs"]).pipe(
        Effect.catchTags({
          SilanExecutionError: (error) =>
            error.reason === "threadNotFound"
              ? Effect.undefined
              : Effect.fail(fail("providerUnavailable")),
        }),
      );
      if (projection?.runs.some(({ status }) => isLiveWorkRun(status)))
        return yield* fail("alreadyRunning");
      const at = DateTime.formatIso(yield* DateTime.now);
      const delegation = transition(row.delegation, {
        type: "failed",
        at,
        text: "Stopped execution reconciled against the current worktree HEAD.",
      });
      const updated = { ...work, delegation };
      const sequence = yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* save(work.id, delegation, row.providerSequence);
          yield* sql`UPDATE silan_work_delegations SET stop_pending = 0 WHERE work_id = ${work.id} AND attempt = ${delegation.attempt}`;
          yield* policy.releaseClaim(work.id, row.claimId);
          return yield* store.nextScopeEventSequence(owner, at);
        }),
      );
      yield* publishWorkLifecycle({ kind: "terminal", work: updated, sequence });
      yield* notify(updated, sequence);
      return {
        work: updated,
        headCommit: checked.headCommit,
        dirtyWorktree: checked.dirtyWorktree,
      };
    },
    (effect, _owner, input) =>
      lock.withLock(
        input.workId,
        Effect.uninterruptible(effect.pipe(Effect.catchTags({ SqlError: failed }))),
      ),
  );

  return { recover, reconcileUncertainWork };
}
