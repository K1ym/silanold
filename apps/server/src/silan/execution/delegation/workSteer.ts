import { decodeSteerMessages, encodeSteerMessages } from "./workAttemptModel.ts";
import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts";
import type { SilanWorkAttemptInput, SilanWorkId } from "@t3tools/contracts/silan/work";
import type * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type * as SilanExecutionPort from "../port/SilanExecutionPort.ts";
import { isLiveWorkRun } from "../SilanRecovery.ts";
import type { SilanWorkPolicy } from "../SilanWorkPolicy.ts";
import { active, fail, failed, type Authorize, type Notify } from "./workAttemptModel.ts";
import type { makeWorkAttemptStore } from "./workAttemptStore.ts";

type SteerInput = SilanWorkAttemptInput & {
  readonly text: string;
  readonly threadId?: ThreadId;
  readonly runId?: RunId;
};

export function makeWorkSteer({
  policy,
  execution,
  sql,
  lock,
  latest,
  save,
  store,
}: {
  policy: SilanWorkPolicy["Service"];
  execution: SilanExecutionPort.SilanExecutionPort["Service"];
  sql: SqlClient.SqlClient;
  lock: KeyedLock.KeyedLock<SilanWorkId>;
  latest: ReturnType<typeof makeWorkAttemptStore>["latest"];
  save: ReturnType<typeof makeWorkAttemptStore>["save"];
  store: import("../../foundation/SilanStore.ts").SilanStore["Service"];
}) {
  return Effect.fn("SilanDelegationService.steerWork")(
    function* (authorize: Authorize, input: SteerInput, notify?: Notify) {
      const owner = yield* authorize;
      const { work } = yield* policy.get(Effect.succeed(owner), input);
      const row = yield* latest(work.id);
      const delegation = row?.delegation;
      const runId = delegation?.runId;
      if (!row || !delegation || !runId || !active(delegation.status) || row.stopPending) {
        return yield* fail("notRunning");
      }
      if (
        work.revision !== input.expectedRevision ||
        delegation.attempt !== input.attempt ||
        (input.threadId !== undefined && input.threadId !== delegation.threadId) ||
        (input.runId !== undefined && input.runId !== runId)
      )
        return yield* fail("revisionConflict");
      if (input.text.trim().length === 0 || input.text.length > 8000 || /^\s*\//u.test(input.text))
        return yield* fail("invalidInputs");
      yield* policy.withClaim(Effect.succeed(owner), work.id, row.claimId, () => Effect.void);
      const { threadId } = delegation;
      const records = yield* execution
        .getThreadRecords(threadId, ["runs"], { runIds: [runId] })
        .pipe(Effect.mapError(() => fail("notRunning")));
      if (
        records.thread.deletedAt !== null ||
        records.thread.archivedAt !== null ||
        !records.runs.some((run) => run.id === runId && isLiveWorkRun(run.status))
      ) {
        return yield* fail("notRunning");
      }

      const messageId = MessageId.make(`silan-work:steer:${input.commandId}`);
      const existing: ReadonlyArray<string> = decodeSteerMessages(row.steerMessagesJson);
      if (existing.length >= 16 && !existing.includes(messageId))
        return yield* fail("alreadyRunning");
      const setMessages = (ids: ReadonlyArray<string>) => sql`
        UPDATE silan_work_delegations
        SET delegation_json = json_set(delegation_json, '$.steerMessages', json(${encodeSteerMessages(ids)}))
        WHERE work_id = ${work.id} AND attempt = ${delegation.attempt}
      `;
      if (!existing.includes(messageId)) yield* setMessages([...existing, messageId]);
      const result = yield* execution
        .sendMessage({
          commandId: CommandId.make(`silan-work:steer:${input.commandId}`),
          threadId,
          messageId,
          text: input.text,
          attachments: [],
          createdBy: "agent",
          creationSource: "server",
          dispatchMode: { type: "steer_active", targetRunId: runId },
          deliveryIntent: "steer",
        })
        .pipe(
          Effect.mapError(() => fail("providerUnavailable")),
          Effect.tapError(() => setMessages(existing).pipe(Effect.ignore)),
        );
      const created = result.storedEvents.find(
        ({ event }) => event.type === "run.created" && event.payload.userMessageId === messageId,
      )?.event;
      const successorId = created?.type === "run.created" ? created.payload.id : runId;
      const next = { ...delegation, runId: successorId };
      if (successorId !== runId) yield* save(work.id, next, row.providerSequence);
      const updated = { ...work, delegation: next };
      if (notify && successorId !== runId) {
        const sequence = yield* store.nextScopeEventSequence(
          owner,
          DateTime.formatIso(yield* DateTime.now),
        );
        yield* notify(updated, sequence);
      }
      return {
        work: updated,
        threadId,
        runId: successorId,
        sequence: result.sequence,
        disposition: successorId === runId ? ("submitted" as const) : ("continued" as const),
      };
    },
    (effect, _authorize, input) =>
      lock.withLock(
        input.workId,
        Effect.uninterruptible(effect.pipe(Effect.catchTags({ SqlError: failed }))),
      ),
  );
}
