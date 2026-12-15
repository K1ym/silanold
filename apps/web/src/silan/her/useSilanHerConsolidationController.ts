import { useAtomValue } from "@effect/atom-react";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { SilanMemoryId } from "@t3tools/contracts/silan/domain";
import type {
  SilanMemoryConsolidationBatch,
  SilanMemoryConsolidationBatchId,
  SilanMemoryEntry,
  SilanMemoryRestorationId,
} from "@t3tools/contracts/silan/memory";
import { useGT } from "gt-react";
import { useState, type ComponentProps } from "react";

import { showSilanUndoToast } from "../../components/silan/silanUndoToast";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  extractSilanConsolidationError,
  projectConsolidationBatches,
  projectMemoryRestorations,
  resolveManualConsolidationRequest,
  resolveUndoConflictMemories,
  type ProjectedConsolidationBatch,
  type UndoConflictMemoryItem,
} from "./silanHerConsolidation.logic";
import type { SilanHerScopeFilter, SilanHerSearch } from "./silanHer.logic";
import type { SilanHerConsolidationTab } from "./SilanHerConsolidationTab";

type SilanHerConsolidationTabProps = ComponentProps<typeof SilanHerConsolidationTab>;
import {
  acknowledgeMemoryRestorationRpcCommand,
  listConsolidationRunsRpcCommand,
  runMemoryConsolidationRpcCommand,
  silanConsolidationRunsQueryAtom,
  undoConsolidationBatchRpcCommand,
} from "./silanHerQueries";

export function useSilanHerConsolidationController({
  environmentId,
  scopeFilter,
  entryById,
  busyKey,
  setBusyKey,
  setActionError,
  refreshEntries,
  updateUrlSearch,
}: {
  readonly environmentId: EnvironmentId;
  readonly scopeFilter: SilanHerScopeFilter;
  readonly entryById: ReadonlyMap<SilanMemoryId, SilanMemoryEntry>;
  readonly busyKey: string | null;
  readonly setBusyKey: (next: string | null) => void;
  readonly setActionError: (next: string | null) => void;
  readonly refreshEntries: () => void;
  readonly updateUrlSearch: (patch: Partial<SilanHerSearch>) => void;
}) {
  const gt = useGT();
  const canRunConsolidation = useAtomValue(
    runMemoryConsolidationRpcCommand.permissionAtom(environmentId),
  );
  const canUndoConsolidation = useAtomValue(
    undoConsolidationBatchRpcCommand.permissionAtom(environmentId),
  );
  const canAcknowledgeRestoration = useAtomValue(
    acknowledgeMemoryRestorationRpcCommand.permissionAtom(environmentId),
  );
  const consolidationSettings = useEnvironmentSettings(
    environmentId,
    (settings) => settings.silanMemoryConsolidation,
  );
  const llmConsolidationEnabled = consolidationSettings.llmEnabled;

  const consolidationQuery = useEnvironmentQuery(
    silanConsolidationRunsQueryAtom({ environmentId, input: { environmentId } }),
  );
  const listConsolidationCmd = useAtomCommand(listConsolidationRunsRpcCommand, {
    reportFailure: false,
  });
  const runConsolidationCmd = useAtomCommand(runMemoryConsolidationRpcCommand, {
    reportFailure: false,
  });
  const undoConsolidationCmd = useAtomCommand(undoConsolidationBatchRpcCommand, {
    reportFailure: false,
  });
  const ackRestorationCmd = useAtomCommand(acknowledgeMemoryRestorationRpcCommand, {
    reportFailure: false,
  });

  const [extraBatches, setExtraBatches] = useState<{
    readonly batches: ReadonlyArray<SilanMemoryConsolidationBatch>;
    readonly nextCursor: number | null;
  } | null>(null);
  const [loadingMoreBatches, setLoadingMoreBatches] = useState(false);
  const [expandedBatchIds, setExpandedBatchIds] = useState<
    ReadonlySet<SilanMemoryConsolidationBatchId>
  >(() => new Set());
  const [undoConfirmBatch, setUndoConfirmBatch] = useState<ProjectedConsolidationBatch | null>(
    null,
  );
  const [undoConflictByBatch, setUndoConflictByBatch] = useState<
    ReadonlyMap<SilanMemoryConsolidationBatchId, ReadonlyArray<UndoConflictMemoryItem>>
  >(() => new Map());
  const [ackedRestorationIds, setAckedRestorationIds] = useState<
    ReadonlySet<SilanMemoryRestorationId>
  >(() => new Set());

  const projectedBatches = projectConsolidationBatches({
    batches: consolidationQuery.data?.batches ?? [],
    extraBatches: extraBatches?.batches,
  });
  const restorationView = projectMemoryRestorations({
    restorations: consolidationQuery.data?.restorations ?? [],
    acknowledgedIds: ackedRestorationIds,
  });
  const dailyConsolidationUsage = consolidationQuery.data?.dailyUsage ?? null;
  const batchesNextCursor = extraBatches
    ? extraBatches.nextCursor
    : (consolidationQuery.data?.nextCursor ?? null);

  const toggleBatchExpanded = (batchId: SilanMemoryConsolidationBatchId) => {
    setExpandedBatchIds((prev) => {
      const next = new Set(prev);
      if (next.has(batchId)) next.delete(batchId);
      else next.add(batchId);
      return next;
    });
  };

  const handleRunConsolidation = async () => {
    if (!canRunConsolidation || busyKey !== null) return;
    setBusyKey("consolidate");
    setActionError(null);
    const req = resolveManualConsolidationRequest({
      llmEnabled: llmConsolidationEnabled,
      scopeFilter,
    });
    const res = await runConsolidationCmd({
      environmentId,
      input: { commandId: CommandId.make(randomUUID()), ...req },
    });
    setBusyKey(null);
    if (res._tag === "Success") {
      setExtraBatches(null);
      consolidationQuery.refresh();
      refreshEntries();
      if (res.value.batch.operations.length > 0) {
        setExpandedBatchIds((prev) => new Set(prev).add(res.value.batch.batchId));
      }
      updateUrlSearch({ tab: "tidy" });
      showSilanUndoToast({
        message: !llmConsolidationEnabled
          ? gt(
              "Local check complete. Enable model organization in Settings for merges and revisions.",
              { $context: "silan her consolidation toast" },
            )
          : res.value.batch.status === "applied"
            ? gt("Organization complete. Undo anytime from Organize history.", {
                $context: "silan her consolidation toast",
              })
            : gt("Everything is already organized. No changes needed.", {
                $context: "silan her consolidation toast",
              }),
        durationMs: 4_500,
      });
      return;
    }

    const parsed = extractSilanConsolidationError(res.cause);
    if (parsed?.reason === "budgetExceeded") {
      consolidationQuery.refresh();
      updateUrlSearch({ tab: "tidy" });
      setActionError(
        dailyConsolidationUsage
          ? gt(
              "Daily model organization limit reached ({calls}/{maxCalls} calls · {tokens}/{maxTokens} tokens · ${cost}/${maxCost}). Try again tomorrow, or turn off model organization in Settings for local checks only.",
              {
                calls: dailyConsolidationUsage.calls,
                maxCalls: dailyConsolidationUsage.maxCalls,
                tokens: dailyConsolidationUsage.tokens.toLocaleString(),
                maxTokens: dailyConsolidationUsage.maxTokens.toLocaleString(),
                cost: dailyConsolidationUsage.costUsd.toFixed(3),
                maxCost: dailyConsolidationUsage.maxCostUsd.toFixed(2),
                $context: "silan her consolidation budget error",
              },
            )
          : gt(
              "Daily model organization limit reached. Try again tomorrow, or turn off model organization in Settings for local checks only.",
              { $context: "silan her consolidation budget error" },
            ),
      );
      return;
    }
    if (parsed?.reason === "modelUnavailable") {
      setActionError(
        gt("Silan model is not ready for model organization. Check Silan model in Settings.", {
          $context: "silan her consolidation error",
        }),
      );
      return;
    }
    setActionError(
      gt("Could not organize memories.", { $context: "silan her consolidation error" }),
    );
  };

  const handleConfirmUndoBatch = async () => {
    const target = undoConfirmBatch;
    if (!target || !canUndoConsolidation || busyKey !== null) return;
    setBusyKey("undo-batch");
    setActionError(null);
    const res = await undoConsolidationCmd({
      environmentId,
      input: { commandId: CommandId.make(randomUUID()), batchId: target.batch.batchId },
    });
    setBusyKey(null);
    setUndoConfirmBatch(null);

    if (res._tag === "Success") {
      setUndoConflictByBatch((prev) => {
        if (!prev.has(target.batch.batchId)) return prev;
        const next = new Map(prev);
        next.delete(target.batch.batchId);
        return next;
      });
      setExtraBatches(null);
      consolidationQuery.refresh();
      refreshEntries();
      showSilanUndoToast({
        message: gt("Undid organize pass; previous memories restored.", {
          $context: "silan her consolidation toast",
        }),
        durationMs: 4_500,
      });
      return;
    }

    const parsed = extractSilanConsolidationError(res.cause);
    if (parsed?.reason === "undoConflict") {
      const conflicts = resolveUndoConflictMemories({
        conflictingMemoryIds: parsed.conflictingMemoryIds,
        entryById,
        operations: target.batch.operations,
      });
      setUndoConflictByBatch((prev) => new Map(prev).set(target.batch.batchId, conflicts));
      return;
    }
    if (parsed?.reason === "alreadyUndone") {
      consolidationQuery.refresh();
      setActionError(
        gt("This organize pass was already undone.", { $context: "silan her consolidation error" }),
      );
      return;
    }
    if (parsed?.reason === "notUndoable") {
      setActionError(
        gt("This organize pass did not modify any memories that can be undone.", {
          $context: "silan her consolidation error",
        }),
      );
      return;
    }
    setActionError(
      gt("Could not undo this organize pass.", { $context: "silan her consolidation error" }),
    );
  };

  const handleAcknowledgeRestoration = async (restorationId: SilanMemoryRestorationId) => {
    if (!canAcknowledgeRestoration || busyKey !== null) return;
    setBusyKey(`ack:${restorationId}`);
    setActionError(null);
    setAckedRestorationIds((prev) => new Set(prev).add(restorationId));
    const res = await ackRestorationCmd({ environmentId, input: { restorationId } });
    setBusyKey(null);
    if (res._tag === "Success") {
      consolidationQuery.refresh();
      return;
    }
    setAckedRestorationIds((prev) => {
      const next = new Set(prev);
      next.delete(restorationId);
      return next;
    });
    setActionError(
      gt("Could not acknowledge restoration notice.", { $context: "silan her restore error" }),
    );
  };

  const handleLoadMoreBatches = async () => {
    if (batchesNextCursor === null || loadingMoreBatches) return;
    setLoadingMoreBatches(true);
    const res = await listConsolidationCmd({
      environmentId,
      input: { before: batchesNextCursor, limit: 40, includeRestorations: false },
    });
    setLoadingMoreBatches(false);
    if (res._tag === "Success") {
      setExtraBatches((prev) => ({
        batches: [...(prev?.batches ?? []), ...res.value.batches],
        nextCursor: res.value.nextCursor,
      }));
    } else {
      setActionError(
        gt("Could not load more organize history.", { $context: "silan her consolidation error" }),
      );
    }
  };

  const buildTabProps = (input: {
    readonly explicitEnvironmentId: EnvironmentId | undefined;
    readonly spacesById: SilanHerConsolidationTabProps["spacesById"];
    readonly globalLabel: string;
    readonly onInspectMemory: (memoryId: SilanMemoryId) => void;
  }): SilanHerConsolidationTabProps => ({
    explicitEnvironmentId: input.explicitEnvironmentId,
    llmEnabled: llmConsolidationEnabled,
    dailyUsage: dailyConsolidationUsage,
    batches: projectedBatches,
    restorations: restorationView,
    spacesById: input.spacesById,
    globalLabel: input.globalLabel,
    isInitialLoading: consolidationQuery.isPending && consolidationQuery.data === null,
    isInitialError: consolidationQuery.error !== null && consolidationQuery.data === null,
    hasMore: batchesNextCursor !== null,
    loadingMore: loadingMoreBatches,
    canRun: canRunConsolidation,
    canUndo: canUndoConsolidation,
    canAcknowledge: canAcknowledgeRestoration,
    busyKey,
    expandedBatchIds,
    undoConflictByBatch,
    onToggleBatchExpanded: toggleBatchExpanded,
    onRunNow: () => void handleRunConsolidation(),
    onRequestUndo: (projected) => setUndoConfirmBatch(projected),
    onInspectMemory: input.onInspectMemory,
    onAcknowledgeRestoration: (id) => void handleAcknowledgeRestoration(id),
    onJumpToReview: () => updateUrlSearch({ tab: "about" }),
    onLoadMore: () => void handleLoadMoreBatches(),
    onRetry: () => consolidationQuery.refresh(),
  });

  return {
    canRunConsolidation,
    canAcknowledgeRestoration,
    llmConsolidationEnabled,
    restorationView,
    undoConfirmBatch,
    setUndoConfirmBatch,
    handleRunConsolidation,
    handleConfirmUndoBatch,
    handleAcknowledgeRestoration,
    buildTabProps,
  };
}
