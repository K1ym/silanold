import { IsoDateTime } from "@t3tools/contracts";
import type { SilanBotThreadAssignment } from "@t3tools/contracts/silan/bots";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { SilanOwner } from "../../foundation/SilanStore.ts";
import type { SilanModelDriver } from "../../model/SilanModelDriver.ts";
import type { SilanBotShared } from "./botRunners.ts";
import { encodeAssignment, type PublishBotEvent, type SilanBotDeps } from "./botShared.ts";
import { runReviewModelTurn } from "./workBlindReview.ts";

export const startLightGroupReply = Effect.fn("SilanBotService.startLightGroupReply")(function* (
  deps: SilanBotDeps,
  shared: SilanBotShared,
  owner: SilanOwner,
  assignment: SilanBotThreadAssignment,
  driver: SilanModelDriver["Service"],
  guidance: string,
  notify: PublishBotEvent,
) {
  const { sql, scheduler, scope, store } = deps;
  const { botId, threadId, runner } = assignment;
  const reply = Effect.gen(function* () {
    const binding = yield* driver.binding;
    const turn = yield* runReviewModelTurn(binding, {
      selection: { ...binding.selection, model: runner?.model?.trim() || binding.selection.model },
      messages: [{ role: "user", content: guidance }],
      tools: [],
    });
    return turn.text.slice(0, 16_384).toWellFormed().trim();
  });
  yield* scheduler
    .withBackground(
      Effect.gen(function* () {
        const [active] = yield* sql`UPDATE silan_bot_threads SET status = 'running'
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
      AND thread_id = ${threadId} AND status = 'starting' RETURNING thread_id`;
        if (!active) return;
        const text = yield* reply.pipe(
          Effect.timeout("2 minutes"),
          Effect.orElseSucceed(() => ""),
        );
        const status = text ? "completed" : "failed";
        const at = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
        const updated = { ...assignment, updatedAt: at, ...(text ? { groupReply: text } : {}) };
        const [saved] = yield* sql`UPDATE silan_bot_threads
      SET status = ${status}, updated_at = ${at}, assignment_json = ${encodeAssignment(updated)}
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
      AND thread_id = ${threadId} AND status = 'running' RETURNING thread_id`;
        if (!saved) return;
        yield* shared.recordBotOutcome(owner, botId, status, { threadId }, notify);
        yield* shared.publishActivityForBot(owner, botId, notify);
        const sequence = yield* sql.withTransaction(store.nextScopeEventSequence(owner, at));
        yield* notify({
          type: "botsChanged",
          environmentId: owner.environmentId,
          ownerScope: owner.ownerScope,
          sequence,
          botIds: [botId],
        });
      }),
    )
    .pipe(
      Effect.catch(() => Effect.logWarning("Could not persist the group reply.")),
      Effect.interruptible,
      Effect.forkIn(scope),
    );
});
