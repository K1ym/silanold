import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import type {
  SilanBotId,
  SilanMemoryId,
  SilanNoteBlockId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanGetNoteInput } from "@t3tools/contracts/silan/notes";
import type {
  SilanListMemoryAccessLogInput,
  SilanListMemoryAccessLogResult,
  SilanListMemoryEntriesInput,
  SilanListMemoryEntriesResult,
  SilanListMemoryGrantsResult,
  SilanListMemoryTransitionsResult,
} from "@t3tools/contracts/silan/memory";
import type {
  SilanAccessDeniedError,
  SilanListConsolidationRunsResult,
  SilanReadError,
} from "@t3tools/contracts/silan/protocol";
import type { SilanListWorkResult } from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { connectionAtomRuntime } from "../../connection/runtime";
import { silan } from "../../state/silan";

const listOwnerWorkRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-list-owner-work",
  tag: WS_METHODS.silanListWork,
});

export const listMemoryEntriesRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-list-memory-entries",
  tag: WS_METHODS.silanListMemoryEntries,
});

export const searchMemoryEntriesRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-search-memory-entries",
  tag: WS_METHODS.silanSearchMemoryEntries,
});

export const mutateMemoryEntryRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-mutate-memory-entry",
  tag: WS_METHODS.silanMutateMemoryEntry,
});

const listMemoryAccessLogRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-list-memory-access-log",
  tag: WS_METHODS.silanListMemoryAccessLog,
});

const listMemoryTransitionsRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-list-memory-transitions",
  tag: WS_METHODS.silanListMemoryTransitions,
});

const listMemoryGrantsRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-list-memory-grants",
  tag: WS_METHODS.silanListMemoryGrants,
});

const getMemorySourceNoteRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-get-memory-source-note",
  tag: WS_METHODS.silanGetNote,
});

export const revokeMemoryGrantRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-revoke-memory-grant",
  tag: WS_METHODS.silanRevokeMemoryGrant,
});

export const listConsolidationRunsRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-list-consolidation-runs",
  tag: WS_METHODS.silanListConsolidationRuns,
});

export const runMemoryConsolidationRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-run-memory-consolidation",
  tag: WS_METHODS.silanRunMemoryConsolidation,
});

export const undoConsolidationBatchRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-undo-consolidation-batch",
  tag: WS_METHODS.silanUndoConsolidationBatch,
});

export const acknowledgeMemoryRestorationRpcCommand = createEnvironmentRpcCommand(
  connectionAtomRuntime,
  {
    label: "silan-acknowledge-memory-restoration",
    tag: WS_METHODS.silanAcknowledgeMemoryRestoration,
  },
);

export const silanOwnerWorkQueryAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:silan:owner-work",
  staleTimeMs: 10_000,
  idleTtlMs: 5 * 60_000,
  refreshTrigger: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    Atom.make((get) => get(silan.stateAtom(environmentId)).workSequence),
  execute: Effect.fn("SilanHerClient.listOwnerWork")(function* (input: {
    readonly environmentId: EnvironmentId;
  }): Effect.fn.Return<
    typeof SilanListWorkResult.Type,
    SilanReadError | Error,
    AtomRegistry.AtomRegistry
  > {
    const registry = yield* AtomRegistry.AtomRegistry;
    const res = yield* Effect.promise(() =>
      runAtomCommand(
        registry,
        listOwnerWorkRpcCommand,
        { environmentId: input.environmentId, input: { limit: 100 } },
        { reportFailure: false },
      ),
    );
    if (AsyncResult.isSuccess(res)) {
      return res.value;
    }
    return yield* Effect.failCause(res.cause);
  }),
});

export interface SilanMemoryEntriesQueryInput {
  readonly environmentId: EnvironmentId;
  readonly filterKey: string;
  readonly params: SilanListMemoryEntriesInput;
}

export const silanMemoryEntriesQueryAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:silan:memory-entries",
  staleTimeMs: 10_000,
  idleTtlMs: 5 * 60_000,
  refreshTrigger: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    Atom.make((get) => get(silan.stateAtom(environmentId)).memorySequence),
  execute: Effect.fn("SilanHerClient.listMemoryEntries")(function* (
    input: SilanMemoryEntriesQueryInput,
  ): Effect.fn.Return<
    SilanListMemoryEntriesResult,
    SilanAccessDeniedError | Error,
    AtomRegistry.AtomRegistry
  > {
    const registry = yield* AtomRegistry.AtomRegistry;
    const res = yield* Effect.promise(() =>
      runAtomCommand(
        registry,
        listMemoryEntriesRpcCommand,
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

export const silanMemoryAccessLogQueryAtom = createEnvironmentQueryAtomFamily(
  connectionAtomRuntime,
  {
    label: "environment-data:silan:memory-access-log",
    staleTimeMs: 10_000,
    idleTtlMs: 2 * 60_000,
    refreshTrigger: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
      Atom.make((get) => get(silan.stateAtom(environmentId)).memorySequence),
    execute: Effect.fn("SilanHerClient.listMemoryAccessLog")(function* (input: {
      readonly environmentId: EnvironmentId;
      readonly memoryId?: SilanMemoryId | undefined;
      readonly botId?: SilanBotId | undefined;
      readonly limit?: number | undefined;
    }): Effect.fn.Return<
      SilanListMemoryAccessLogResult,
      SilanAccessDeniedError | Error,
      AtomRegistry.AtomRegistry
    > {
      const registry = yield* AtomRegistry.AtomRegistry;
      const rpcInput: SilanListMemoryAccessLogInput = {
        ...(input.memoryId !== undefined ? { memoryId: input.memoryId } : {}),
        ...(input.botId !== undefined ? { botId: input.botId } : {}),
        excludeL0: true,
        limit: input.limit ?? 30,
      };
      const res = yield* Effect.promise(() =>
        runAtomCommand(
          registry,
          listMemoryAccessLogRpcCommand,
          { environmentId: input.environmentId, input: rpcInput },
          { reportFailure: false },
        ),
      );
      if (AsyncResult.isSuccess(res)) {
        return res.value;
      }
      return yield* Effect.failCause(res.cause);
    }),
  },
);

export const silanMemoryGrantsQueryAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:silan:memory-grants",
  staleTimeMs: 10_000,
  idleTtlMs: 2 * 60_000,
  refreshTrigger: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    Atom.make((get) => get(silan.stateAtom(environmentId)).memorySequence),
  execute: Effect.fn("SilanHerClient.listMemoryGrants")(function* (input: {
    readonly environmentId: EnvironmentId;
    readonly memoryId: SilanMemoryId;
  }): Effect.fn.Return<
    SilanListMemoryGrantsResult,
    SilanAccessDeniedError | Error,
    AtomRegistry.AtomRegistry
  > {
    const registry = yield* AtomRegistry.AtomRegistry;
    const res = yield* Effect.promise(() =>
      runAtomCommand(
        registry,
        listMemoryGrantsRpcCommand,
        { environmentId: input.environmentId, input: { memoryId: input.memoryId } },
        { reportFailure: false },
      ),
    );
    if (AsyncResult.isSuccess(res)) {
      return res.value;
    }
    return yield* Effect.failCause(res.cause);
  }),
});

interface SilanMemorySourceNoteResolution {
  readonly title: string | null;
  readonly available: boolean;
}

export const silanMemorySourceNoteQueryAtom = createEnvironmentQueryAtomFamily(
  connectionAtomRuntime,
  {
    label: "environment-data:silan:memory-source-note",
    staleTimeMs: 15_000,
    idleTtlMs: 2 * 60_000,
    execute: Effect.fn("SilanHerClient.getMemorySourceNote")(function* (input: {
      readonly environmentId: EnvironmentId;
      readonly objectId: SilanWorkObjectId;
      readonly blockId?: SilanNoteBlockId | undefined;
    }): Effect.fn.Return<SilanMemorySourceNoteResolution, never, AtomRegistry.AtomRegistry> {
      const registry = yield* AtomRegistry.AtomRegistry;
      let cursor: SilanGetNoteInput["cursor"];
      let title: string | null = null;
      for (;;) {
        const res = yield* Effect.promise(() =>
          runAtomCommand(
            registry,
            getMemorySourceNoteRpcCommand,
            {
              environmentId: input.environmentId,
              input: {
                objectId: input.objectId,
                ...(cursor !== undefined ? { cursor } : {}),
              },
            },
            { reportFailure: false },
          ),
        );
        if (!AsyncResult.isSuccess(res)) {
          return { title, available: false };
        }
        const { page, blocks, nextCursor } = res.value;
        title = page.title.trim() || null;
        if (page.lifecycle === "trashed") {
          return { title, available: false };
        }
        if (input.blockId === undefined) {
          return { title, available: true };
        }
        const match = blocks.find((block) => block.id === input.blockId);
        if (match !== undefined) {
          return { title, available: match.data !== null };
        }
        if (nextCursor === null) {
          return { title, available: false };
        }
        cursor = nextCursor;
      }
    }),
  },
);

export const silanMemoryTransitionsQueryAtom = createEnvironmentQueryAtomFamily(
  connectionAtomRuntime,
  {
    label: "environment-data:silan:memory-transitions",
    staleTimeMs: 10_000,
    idleTtlMs: 2 * 60_000,
    refreshTrigger: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
      Atom.make((get) => get(silan.stateAtom(environmentId)).memorySequence),
    execute: Effect.fn("SilanHerClient.listMemoryTransitions")(function* (input: {
      readonly environmentId: EnvironmentId;
      readonly lineageId: SilanMemoryId;
    }): Effect.fn.Return<
      SilanListMemoryTransitionsResult,
      SilanAccessDeniedError | Error,
      AtomRegistry.AtomRegistry
    > {
      const registry = yield* AtomRegistry.AtomRegistry;
      const res = yield* Effect.promise(() =>
        runAtomCommand(
          registry,
          listMemoryTransitionsRpcCommand,
          {
            environmentId: input.environmentId,
            input: { lineageId: input.lineageId },
          },
          { reportFailure: false },
        ),
      );
      if (AsyncResult.isSuccess(res)) {
        return res.value;
      }
      return yield* Effect.failCause(res.cause);
    }),
  },
);

export const silanConsolidationRunsQueryAtom = createEnvironmentQueryAtomFamily(
  connectionAtomRuntime,
  {
    label: "environment-data:silan:consolidation-runs",
    staleTimeMs: 10_000,
    idleTtlMs: 5 * 60_000,
    refreshTrigger: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
      Atom.make((get) => get(silan.stateAtom(environmentId)).memorySequence),
    execute: Effect.fn("SilanHerClient.listConsolidationRuns")(function* (input: {
      readonly environmentId: EnvironmentId;
      readonly limit?: number | undefined;
    }): Effect.fn.Return<
      SilanListConsolidationRunsResult,
      SilanReadError | Error,
      AtomRegistry.AtomRegistry
    > {
      const registry = yield* AtomRegistry.AtomRegistry;
      const res = yield* Effect.promise(() =>
        runAtomCommand(
          registry,
          listConsolidationRunsRpcCommand,
          {
            environmentId: input.environmentId,
            input: {
              limit: input.limit ?? 40,
              includeRestorations: true,
            },
          },
          { reportFailure: false },
        ),
      );
      if (AsyncResult.isSuccess(res)) {
        return res.value;
      }
      return yield* Effect.failCause(res.cause);
    }),
  },
);
