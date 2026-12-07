import { publishWorkLifecycle } from "../policy/workLifecycle.ts";
import { CommandId } from "@t3tools/contracts";
import {
  SilanWork,
  SilanWorkDelegation,
  type SilanCancelWorkInput,
  type SilanDecideWorkInput,
  type SilanWorkId,
} from "@t3tools/contracts/silan/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as SilanExecutionPort from "../port/SilanExecutionPort.ts";
import { SilanStore, type SilanOwner } from "../../foundation/SilanStore.ts";
import { SilanWorkPolicy } from "../SilanWorkPolicy.ts";
import type * as WorkLock from "@t3tools/shared/KeyedLock";
import {
  type Authorize,
  type Notify,
  fail,
  failed,
  active,
  transition,
} from "./workAttemptModel.ts";
import { type makeWorkAttemptStore } from "./workAttemptStore.ts";

export function makeWorkStop({
  store,
  policy,
  execution,
  sql,
  lock,
  latest,
  save,
  releaseThreadLease,
}: {
  store: SilanStore["Service"];
  policy: SilanWorkPolicy["Service"];
  execution: SilanExecutionPort.SilanExecutionPort["Service"];
  sql: SqlClient.SqlClient;
  lock: WorkLock.KeyedLock<SilanWorkId>;
  latest: ReturnType<typeof makeWorkAttemptStore>["latest"];
  save: ReturnType<typeof makeWorkAttemptStore>["save"];
  releaseThreadLease: ReturnType<typeof makeWorkAttemptStore>["releaseThreadLease"];
}) {
  const stopRun = Effect.fn("SilanDelegationService.stopRun")(function* (
    delegation: SilanWorkDelegation,
  ) {
    if (!delegation.runId) return;
    // The run-interrupt effect reaches ProviderTurnControlService and also handles queued starts.
    yield* execution.interruptRun({
      commandId: CommandId.make(`silan-work:interrupt:${delegation.threadId}:${delegation.runId}`),
      threadId: delegation.threadId,
      runId: delegation.runId,
    });
  });

  const fence = Effect.fn("SilanDelegationService.fence")(function* (
    work: SilanWork,
    row: NonNullable<Effect.Success<ReturnType<typeof latest>>>,
    at: string,
    commandId?: CommandId,
  ) {
    const delegation = transition(row.delegation, { type: "cancelled", at });
    yield* save(work.id, delegation, row.providerSequence);
    yield* sql`
      UPDATE silan_work_delegations SET stop_pending = 1, stop_command_id = ${commandId ?? null}
      WHERE work_id = ${work.id} AND attempt = ${delegation.attempt}
    `;
    yield* policy.releaseClaim(work.id, row.claimId);
    return { ...work, delegation };
  });

  const stop = Effect.fn("SilanDelegationService.stop")((delegation: SilanWorkDelegation) =>
    releaseThreadLease(delegation.threadId).pipe(
      Effect.andThen(stopRun(delegation)),
      Effect.catch((cause) =>
        Effect.logWarning("Unable to request Silan Work interruption", {
          threadId: delegation.threadId,
          cause,
        }),
      ),
    ),
  );

  const revoke = Effect.fn("SilanDelegationService.revoke")(
    function* (authorize: Authorize, input: SilanDecideWorkInput) {
      const { committed, delegation } = yield* sql.withTransaction(
        Effect.gen(function* () {
          const committed = yield* policy.decide(authorize, input, false);
          const row = yield* latest(input.workId);
          const activeRow = row && active(row.delegation.status) ? row : undefined;
          const work = activeRow
            ? yield* fence(committed.result.work, activeRow, committed.result.receipt.committedAt)
            : committed.result.work;
          if (!committed.replayed)
            yield* publishWorkLifecycle({ kind: "terminal", work, sequence: committed.sequence });
          return {
            committed: { ...committed, result: { ...committed.result, work } },
            delegation: activeRow?.delegation,
          };
        }),
      );
      if (delegation) {
        yield* stop(delegation);
      } else {
        const owner = yield* authorize;
        yield* policy.releaseWorktree(owner, { workId: input.workId }).pipe(Effect.ignore);
      }
      return committed;
    },
    (effect, _authorize, input) =>
      lock.withLock(
        input.workId,
        effect.pipe(Effect.catchTags({ SqlError: failed }), Effect.uninterruptible),
      ),
  );

  const cancel = Effect.fn("SilanDelegationService.cancel")(
    function* (authorize: Authorize, input: SilanCancelWorkInput) {
      const committed = yield* sql
        .withTransaction(
          store
            .commitWork(
              authorize,
              "cancelWork",
              input.commandId,
              [input.conversationId, input.workId, input.expectedRevision, input.attempt],
              Effect.fn("SilanDelegationService.cancelClaim")(function* (_owner, now) {
                const { work } = yield* policy.get(authorize, input);
                if (work.revision !== input.expectedRevision)
                  return yield* fail("revisionConflict");
                const row = yield* latest(work.id);
                if (!row || !active(row.delegation.status)) return yield* fail("notRunning");
                if (row.delegation.attempt !== input.attempt)
                  return yield* fail("revisionConflict");
                return { work: yield* fence(work, row, now, input.commandId) };
              }),
            )
            .pipe(
              Effect.tap((committed) =>
                committed.replayed
                  ? Effect.void
                  : publishWorkLifecycle({
                      kind: "terminal",
                      work: committed.result.work,
                      sequence: committed.sequence,
                    }),
              ),
            ),
        )
        .pipe(Effect.catchTags({ SqlError: failed }));
      if (!committed.replayed && committed.result.work.delegation) {
        yield* stop(committed.result.work.delegation);
      }

      return committed;
    },
    (effect, _authorize, input) => lock.withLock(input.workId, Effect.uninterruptible(effect)),
  );

  const expire = Effect.fn("SilanDelegationService.expire")(function* (
    owner: SilanOwner,
    work: SilanWork,
    row: NonNullable<Effect.Success<ReturnType<typeof latest>>>,
    notify: Notify,
  ) {
    const changed = yield* sql.withTransaction(
      Effect.gen(function* () {
        const current = yield* latest(work.id);
        if (!current || current.claimId !== row.claimId || !active(current.delegation.status))
          return;
        const at = DateTime.formatIso(yield* DateTime.now);
        const updated = yield* fence(work, current, at);
        const sequence = yield* store.nextScopeEventSequence(owner, at);
        yield* publishWorkLifecycle({ kind: "terminal", work: updated, sequence });
        return { work: updated, sequence };
      }),
    );
    if (changed?.work.delegation) {
      yield* notify(changed.work, changed.sequence);
      yield* stop(changed.work.delegation);
    }
  });

  const markUncertain = Effect.fn("SilanDelegationService.markUncertain")(function* (
    owner: SilanOwner,
    work: SilanWork,
    row: NonNullable<Effect.Success<ReturnType<typeof latest>>>,
    notify: Notify,
  ) {
    const changed = yield* sql.withTransaction(
      Effect.gen(function* () {
        const current = yield* latest(work.id);
        if (
          !current ||
          current.claimId !== row.claimId ||
          (!active(current.delegation.status) && current.stopPending !== 1)
        )
          return;
        const at = DateTime.formatIso(yield* DateTime.now);
        const delegation = transition(current.delegation, { type: "needsVerification", at });
        yield* save(work.id, delegation, current.providerSequence);
        yield* sql`
        UPDATE silan_work_delegations SET stop_pending = 0
        WHERE work_id = ${work.id} AND attempt = ${delegation.attempt}
      `;
        yield* policy.releaseClaim(work.id, current.claimId);
        const commandId =
          current.stopPending === 1 ? current.stopCommandId : current.startCommandId;
        if (commandId !== null) {
          yield* sql`
          UPDATE silan_action_journal SET state = 'unknown', recovered = 0
          WHERE command_id = ${commandId} AND principal_id = ${owner.principalId} AND state = 'committed'
            AND run_id IN (SELECT run_id FROM silan_runs WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope})
        `;
        }
        const sequence = yield* store.nextScopeEventSequence(owner, at);
        const updated = { ...work, delegation };
        yield* publishWorkLifecycle({ kind: "terminal", work: updated, sequence });
        return { work: updated, sequence };
      }),
    );
    if (changed) {
      yield* releaseThreadLease(row.delegation.threadId);
      yield* notify(changed.work, changed.sequence);
    }
  });

  return { revoke, cancel, expire, markUncertain };
}
