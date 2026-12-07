import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { makeCoordinatorEvents } from "./runs/coordinatorEvents.ts";
import { makeRunEvents } from "./runs/runEvents.ts";
import { makeRunHistory } from "./runs/runHistory.ts";
import { makeRunLifecycle } from "./runs/runLifecycle.ts";

export type { SilanCoordinatorEventInput } from "./runs/coordinatorEvents.ts";
export { SilanCredentialContinuationItem } from "./runs/shared.ts";

export type {
  SilanAnchor,
  SilanCheckpoint,
  SilanContextTurn,
  SilanMaterial,
  SilanRunOutcome,
  SilanRunScope,
} from "./runs/shared.ts";

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const { record, appendActivity, ...events } = makeRunEvents(sql);
  const lifecycle = makeRunLifecycle(sql, random, {
    record,
    appendActivity,
    recoveryForRun: events.recoveryForRun,
  });
  return {
    ...events,
    ...lifecycle,
    ...makeCoordinatorEvents(sql, random, lifecycle),
    ...makeRunHistory(sql),
  };
});

export class SilanRunStore extends Context.Service<SilanRunStore, Effect.Success<typeof make>>()(
  "t3/silan/foundation/SilanRunStore",
) {}

export const layer = Layer.effect(SilanRunStore, make);
