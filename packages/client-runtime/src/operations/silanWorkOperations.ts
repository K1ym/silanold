import { WS_METHODS } from "@t3tools/contracts";
import type { SilanRunWorkGateProfileInput } from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";
import type { Atom, AtomRegistry } from "effect/reactivity";

import { EnvironmentRpcUnavailableError } from "../rpc/client.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand } from "../state/runtime.ts";
import type { requestSilan } from "./silan.ts";

export function createSilanWorkOperations<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  request: typeof requestSilan,
) {
  const startWorkGateRpc = createEnvironmentRpcCommand(runtime, {
    label: "silan-start-work-gate",
    tag: WS_METHODS.silanRunWorkGate,
    execute: (input: SilanRunWorkGateProfileInput, _registry, id) =>
      request(id, WS_METHODS.silanRunWorkGate, input),
  });
  const startWorkGate = {
    ...startWorkGateRpc,
    run: (
      registry: AtomRegistry.AtomRegistry,
      target: Parameters<typeof startWorkGateRpc.run>[1],
    ) =>
      Effect.filterOrFail(
        startWorkGateRpc.run(registry, target),
        (result): result is import("@t3tools/contracts/silan/work").SilanWorkValidationStatus =>
          "progress" in result,
        () =>
          new EnvironmentRpcUnavailableError({
            environmentId: target.environmentId,
            message: "The environment did not start a gate job.",
          }),
      ),
  };

  const steerWork = createEnvironmentRpcCommand(runtime, {
    label: WS_METHODS.silanSteerWork,
    tag: WS_METHODS.silanSteerWork,
    execute: (input, _registry, id) => request(id, WS_METHODS.silanSteerWork, input),
  });

  const requestWorkRework = createEnvironmentRpcCommand(runtime, {
    label: WS_METHODS.silanRequestWorkRework,
    tag: WS_METHODS.silanRequestWorkRework,
    execute: (input, _registry, id) => request(id, WS_METHODS.silanRequestWorkRework, input),
  });

  const releaseWorktree = createEnvironmentRpcCommand(runtime, {
    label: WS_METHODS.silanReleaseWorktree,
    tag: WS_METHODS.silanReleaseWorktree,
    execute: (input, _registry, id) => request(id, WS_METHODS.silanReleaseWorktree, input),
  });

  const runWorkEval = createEnvironmentRpcCommand(runtime, {
    label: WS_METHODS.silanRunWorkEval,
    tag: WS_METHODS.silanRunWorkEval,
    execute: (input, _registry, id) => request(id, WS_METHODS.silanRunWorkEval, input),
  });

  const getWorkValidationStatus = createEnvironmentRpcCommand(runtime, {
    label: WS_METHODS.silanGetWorkValidationStatus,
    tag: WS_METHODS.silanGetWorkValidationStatus,
    execute: (input, _registry, id) => request(id, WS_METHODS.silanGetWorkValidationStatus, input),
  });

  const cancelWorkValidation = createEnvironmentRpcCommand(runtime, {
    label: WS_METHODS.silanCancelWorkValidation,
    tag: WS_METHODS.silanCancelWorkValidation,
    execute: (input, _registry, id) => request(id, WS_METHODS.silanCancelWorkValidation, input),
  });

  const startWorkBlindReview = createEnvironmentRpcCommand(runtime, {
    label: WS_METHODS.silanStartWorkBlindReview,
    tag: WS_METHODS.silanStartWorkBlindReview,
    execute: (input, _registry, id) => request(id, WS_METHODS.silanStartWorkBlindReview, input),
  });

  const decideWorkBlindReview = createEnvironmentRpcCommand(runtime, {
    label: WS_METHODS.silanDecideWorkBlindReview,
    tag: WS_METHODS.silanDecideWorkBlindReview,
    execute: (input, _registry, id) => request(id, WS_METHODS.silanDecideWorkBlindReview, input),
  });

  return {
    startWorkGate,
    steerWork,
    requestWorkRework,
    releaseWorktree,
    runWorkEval,
    getWorkValidationStatus,
    cancelWorkValidation,
    startWorkBlindReview,
    decideWorkBlindReview,
  };
}
