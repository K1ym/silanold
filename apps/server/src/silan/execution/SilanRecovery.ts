import type { SilanExecutionRun } from "@t3tools/contracts/silan/execution";
import * as Effect from "effect/Effect";

import type { SilanOutbox } from "../foundation/SilanOutbox.ts";
import type { SilanRunStore } from "../foundation/SilanRunStore.ts";

export const recoverRuns = Effect.fn("SilanRecovery.recoverRuns")(function* (
  runs: SilanRunStore["Service"],
  outbox: SilanOutbox["Service"],
) {
  yield* outbox.transaction(
    Effect.gen(function* () {
      const classified = yield* outbox.recoverActions();
      yield* runs.recover(classified);
      yield* outbox.recover();
      yield* runs.releaseCoordinatorEvents();
    }),
  );
});

export function isLiveWorkRun(status: SilanExecutionRun["status"]) {
  return (
    status === "preparing" ||
    status === "queued" ||
    status === "starting" ||
    status === "running" ||
    status === "waiting"
  );
}
