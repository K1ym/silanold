import type { SilanWork } from "@t3tools/contracts/silan/work";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export type SilanWorkCoordinatorTransition = {
  readonly kind:
    | "completed"
    | "failed"
    | "blocked"
    | "credentialBlocked"
    | "unblocked"
    | "terminal";
  readonly work: SilanWork;
  readonly sequence?: number;
};

type WorkLifecycleHook = (event: SilanWorkCoordinatorTransition) => Effect.Effect<void>;

export const onWorkLifecycleTransition = Context.Reference<WorkLifecycleHook | undefined>(
  "t3/silan/execution/onWorkLifecycleTransition",
  { defaultValue: () => undefined },
);

export const publishWorkLifecycle = Effect.fn("SilanWorkPolicy.publishLifecycle")(function* (
  event: SilanWorkCoordinatorTransition,
) {
  const hook = yield* onWorkLifecycleTransition;
  if (hook) yield* hook(event);
});
