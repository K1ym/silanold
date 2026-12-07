import type { SilanWork } from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { SilanOutbox } from "../../foundation/SilanOutbox.ts";
import type { SilanRunStore } from "../../foundation/SilanRunStore.ts";
import { onWorkLifecycleTransition, type SilanWorkCoordinatorTransition } from "./workLifecycle.ts";

type ValidationKind = "gate" | "eval" | "blindReview";
type WorkEvent = Exclude<
  Parameters<SilanRunStore["Service"]["enqueueCoordinatorEvent"]>[0],
  { readonly kind: "credential_resolved" }
>;

const eventKey = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const validationEvent = {
  gate: "work_gate_finished",
  eval: "work_eval_finished",
  blindReview: "work_blind_review_finished",
} as const;

function lifecycleKind({ work, kind }: SilanWorkCoordinatorTransition): WorkEvent["kind"] {
  switch (kind) {
    case "completed":
      return "work_completed";
    case "failed":
      return "work_failed";
    case "unblocked":
      return "work_unblocked";
    case "blocked":
      return "work_blocked_approval";
    case "credentialBlocked":
      return "work_blocked_credential";
    case "terminal":
      return work.delegation?.status === "needsVerification"
        ? "work_needs_verification"
        : work.delegation?.status === "cancelled" || work.status === "revoked"
          ? "work_cancelled"
          : work.delegation?.status === "failed"
            ? "work_failed"
            : "work_completed";
  }
}

export function makeWorkCoordinatorEvents(
  runs: SilanRunStore["Service"],
  outbox: SilanOutbox["Service"],
) {
  const record = Effect.fn("SilanWorkCoordinatorEvents.record")(function* (
    work: SilanWork,
    kind: WorkEvent["kind"],
    id: string | number,
    payload: NonNullable<WorkEvent["payload"]>,
  ) {
    const handoff = work.delegation?.result?.gitHandoff;
    yield* runs
      .enqueueCoordinatorEvent({
        environmentId: work.environmentId,
        ownerScope: work.ownerScope,
        conversationId: work.conversationId,
        workId: work.id,
        attempt: work.delegation?.attempt ?? null,
        revision: work.revision,
        baseCommit: handoff?.baseCommit ?? null,
        headCommit: handoff?.headCommit ?? null,
        eventKey: eventKey([kind, work.id, work.delegation?.attempt ?? 0, id]),
        kind,
        payload,
      })
      .pipe(Effect.orDie);
  });

  const notifyCoordinatorEvents = outbox.wake("foreground");
  const transition = Effect.fn("SilanWorkCoordinatorEvents.transition")(function* (
    event: SilanWorkCoordinatorTransition,
  ) {
    yield* record(
      event.work,
      lifecycleKind(event),
      event.sequence ?? event.work.revision,
      event.sequence === undefined ? {} : { sequence: event.sequence },
    );
  });

  const withLifecycle = Effect.fn("SilanWorkCoordinatorEvents.withLifecycle")(function* <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) {
    const existing = yield* onWorkLifecycleTransition;
    return yield* effect.pipe(
      Effect.provideService(
        onWorkLifecycleTransition,
        existing ? (event) => transition(event).pipe(Effect.andThen(existing(event))) : transition,
      ),
    );
  });

  const finishValidation = (
    work: SilanWork,
    kind: ValidationKind,
    id: string,
    status: "passed" | "failed" | "completed" | "cancelled",
  ) => record(work, validationEvent[kind], id, { status });

  return { withLifecycle, finishValidation, notifyCoordinatorEvents };
}
