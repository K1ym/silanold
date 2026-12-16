import { CommandId } from "@t3tools/contracts";
import {
  SilanWork,
  SilanWorkError,
  type SilanDecideWorkInput,
} from "@t3tools/contracts/silan/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { decodeBot } from "../bots/botShared.ts";
import type { PublishBotEvent } from "../SilanBotService.ts";
import type { SilanWorkPolicy } from "../SilanWorkPolicy.ts";
import type { SilanOwner, SilanStore } from "../../foundation/SilanStore.ts";
import { publishWorkLifecycle } from "../policy/workLifecycle.ts";
import { SILAN_LIGHT_WORK_INSTANCE_ID, type Authorize, type Notify } from "./workAttemptModel.ts";
import type { makeWorkStart } from "./workStart.ts";

const decodeWork = Schema.decodeSync(Schema.fromJsonString(SilanWork));

export function makeWorkAutoStart(
  sql: SqlClient.SqlClient,
  store: SilanStore["Service"],
  policy: SilanWorkPolicy["Service"],
  start: ReturnType<typeof makeWorkStart>["start"],
  attempts: Pick<
    ReturnType<typeof import("./workAttemptStore.ts").makeWorkAttemptStore>,
    "latest" | "check"
  >,
) {
  const startApproved = Effect.fn("SilanWorkAutoStart.startApproved")(function* (
    authorize: Authorize,
    work: SilanWork,
    notify: Notify,
    notifyBot: PublishBotEvent,
  ) {
    const approval = work.approval;
    if (!approval?.autoStart || approval.autoStart.status !== "queued_to_start") return { work };
    const owner = yield* authorize;
    const [bot] =
      work.botId === undefined
        ? []
        : yield* sql<{ readonly json: string }>`
      SELECT bot_json AS json FROM silan_bots
      WHERE bot_id = ${work.botId} AND environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope} AND lifecycle = 'active'
    `.pipe(
            Effect.catchTags({
              SqlError: () => Effect.fail(new SilanWorkError({ reason: "failed" })),
            }),
          );
    const defaultRunner = bot ? decodeBot(bot.json).defaultRunner : undefined;
    const cliRunner = defaultRunner?.kind === "codingCli" ? defaultRunner : undefined;
    const modelRunner = defaultRunner?.kind === "silanModel" ? defaultRunner : undefined;
    const selectedInstanceId =
      approval.selectedInstanceId ??
      cliRunner?.instanceId ??
      (modelRunner ? SILAN_LIGHT_WORK_INSTANCE_ID : undefined);
    const executors = yield* policy.listAvailableExecutors();
    const executor =
      selectedInstanceId === undefined
        ? executors[0]
        : executors.find(({ instanceId }) => instanceId === selectedInstanceId);
    // A silanModel bot runner starts through the light runner: it is not a
    // registered coding-CLI executor, workStart whitelists the instance itself.
    const wantsLight = selectedInstanceId === SILAN_LIGHT_WORK_INSTANCE_ID;
    const commandId = CommandId.make(`${approval.autoStart.commandId}:start`);
    const selection = approval.selectedOptions ?? work.options;
    const failed = (reason: string) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const [updated] = yield* sql<{ readonly json: string }>`
          UPDATE silan_work SET work_json = json_set(work_json,
            '$.approval.autoStart.status', 'blocked', '$.approval.autoStart.reason', ${reason})
          WHERE id = ${work.id} AND status = 'approved'
            AND json_extract(work_json, '$.revision') = ${work.revision}
            AND json_extract(work_json, '$.approval.autoStart.status') = 'queued_to_start'
          RETURNING work_json AS json
        `;
            if (!updated) {
              const current = yield* attempts.check(Effect.succeed(owner), {
                workId: work.id,
                conversationId: work.conversationId,
              });
              const latest = yield* attempts.latest(work.id);
              return {
                work: current,
                startStatus:
                  latest?.startCommandId === commandId && current.delegation?.runId
                    ? ("started" as const)
                    : ("blocked" as const),
              };
            }
            const blocked = decodeWork(updated.json);
            const sequence = yield* store.nextScopeEventSequence(
              owner,
              DateTime.formatIso(yield* DateTime.now),
            );
            yield* publishWorkLifecycle({
              kind: reason.startsWith("credential") ? "credentialBlocked" : "blocked",
              work: blocked,
              sequence,
            });
            return { work: blocked, sequence, startStatus: "blocked" as const };
          }),
        )
        .pipe(
          Effect.catchTags({
            SqlError: () => Effect.fail(new SilanWorkError({ reason: "failed" })),
          }),
          Effect.tap((result) =>
            "sequence" in result && result.sequence !== undefined
              ? notify(result.work, result.sequence)
              : Effect.void,
          ),
        );
    const startModel =
      approval.selectedModel ??
      (cliRunner !== undefined && cliRunner.instanceId === executor?.instanceId
        ? cliRunner.model
        : wantsLight
          ? (modelRunner?.model ?? "silan-model")
          : executor?.model);
    if (startModel === undefined || (!executor && !wantsLight))
      return yield* failed("providerUnavailable");
    return yield* start(
      authorize,
      {
        commandId,
        workId: work.id,
        conversationId: work.conversationId,
        expectedRevision: work.revision,
        instanceId: executor?.instanceId ?? SILAN_LIGHT_WORK_INSTANCE_ID,
        model: startModel,
        ...(selection === undefined ? {} : { options: selection }),
      },
      notify,
      undefined,
      notifyBot,
    ).pipe(
      Effect.flatMap(() =>
        attempts.check(Effect.succeed(owner), {
          workId: work.id,
          conversationId: work.conversationId,
        }),
      ),
      Effect.map((next) => ({
        work: next,
        startStatus: next.delegation?.runId ? ("started" as const) : ("blocked" as const),
      })),
      Effect.catchTags({
        SilanWorkError: (error) =>
          error.reason === "concurrencyLimit"
            ? Effect.succeed({ work, startStatus: "queued_to_start" as const })
            : failed(error.reason),
      }),
    );
  });

  const approve = Effect.fn("SilanWorkAutoStart.approve")(function* (
    authorize: Authorize,
    input: SilanDecideWorkInput,
    notify: Notify,
    notifyBot: PublishBotEvent,
  ) {
    return yield* policy.approveAndPrepare(authorize, input, ({ result, replayed, sequence }) =>
      Effect.gen(function* () {
        if (!replayed) {
          yield* notify(result.work, sequence);
          return yield* startApproved(authorize, result.work, notify, notifyBot);
        }
        if (!result.work.approval?.autoStart) return { work: result.work };
        const current = yield* attempts.check(authorize, input);
        if (current.approval?.autoStart?.commandId === input.commandId) {
          if (current.approval.autoStart.status === "blocked")
            return { work: current, startStatus: "blocked" as const };
          return yield* startApproved(authorize, current, notify, notifyBot);
        }
        const latest = yield* attempts.latest(input.workId);
        return {
          work: current,
          startStatus:
            latest?.startCommandId === CommandId.make(`${input.commandId}:start`) &&
            current.delegation?.runId
              ? ("started" as const)
              : ("blocked" as const),
        };
      }).pipe(
        Effect.catchTags({ SqlError: () => Effect.fail(new SilanWorkError({ reason: "failed" })) }),
      ),
    );
  });

  const drain = Effect.fn("SilanWorkAutoStart.drain")(function* (
    notify: Notify,
    notifyBot: PublishBotEvent,
  ) {
    const rows = yield* sql<SilanOwner & { readonly json: string }>`
      SELECT environment_id AS environmentId, principal_id AS principalId,
        owner_scope AS ownerScope, work_json AS json
      FROM silan_work WHERE status = 'approved'
        AND json_extract(work_json, '$.approval.autoStart.status') = 'queued_to_start'
      ORDER BY rowid
    `;
    for (const { json, ...owner } of rows) {
      const result = yield* startApproved(
        Effect.succeed(owner),
        decodeWork(json),
        notify,
        notifyBot,
      ).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not start queued Silan Work", {
            workId: decodeWork(json).id,
            tag: error._tag,
          }).pipe(Effect.as(undefined)),
        ),
      );
      if (result && "startStatus" in result && result.startStatus === "queued_to_start") break;
    }
  });

  return { approve, drain };
}
