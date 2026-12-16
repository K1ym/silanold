import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import type {
  SilanImeListEventsInput,
  SilanImeListEventsResult,
} from "@t3tools/contracts/silan/ime";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { connectionAtomRuntime } from "../../connection/runtime";
import { silan } from "../../state/silan";

export const listImeEventsRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-ime-list-events",
  tag: WS_METHODS.silanImeListEvents,
});

export const exportImeEventsRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-ime-export-events",
  tag: WS_METHODS.silanImeExportEvents,
});

export const deleteImeEventsRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-ime-delete-events",
  tag: WS_METHODS.silanImeDeleteEvents,
});

export const promoteImeEventRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-ime-promote-event-to-memory",
  tag: WS_METHODS.silanImePromoteEventToMemory,
});

export interface SilanImeEventsQueryInput {
  readonly environmentId: EnvironmentId;
  readonly filterKey: string;
  readonly params: SilanImeListEventsInput;
}

export const silanImeEventsQueryAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:silan:ime-events",
  staleTimeMs: 10_000,
  idleTtlMs: 5 * 60_000,
  refreshTrigger: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    Atom.make((get) => get(silan.stateAtom(environmentId)).memorySequence),
  execute: Effect.fn("SilanHerClient.listImeEvents")(function* (
    input: SilanImeEventsQueryInput,
  ): Effect.fn.Return<
    SilanImeListEventsResult,
    SilanAccessDeniedError | Error,
    AtomRegistry.AtomRegistry
  > {
    const registry = yield* AtomRegistry.AtomRegistry;
    const res = yield* Effect.promise(() =>
      runAtomCommand(
        registry,
        listImeEventsRpcCommand,
        { environmentId: input.environmentId, input: input.params },
        { reportFailure: false },
      ),
    );
    if (AsyncResult.isSuccess(res)) {
      return res.value;
    }
    return yield* Effect.failCause(res.cause);
  }),
});

export function downloadTypingExportFile(
  content: string,
  filename: string,
  mimeType: string,
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}
