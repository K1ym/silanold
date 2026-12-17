import { useAtomValue } from "@effect/atom-react";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { SilanMemoryId, SilanRevision, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import {
  SILAN_MEMORY_PINNED_LIMIT,
  type SilanMemoryEntry,
  type SilanMemoryEntryChange,
  type SilanMemoryEntryKind,
  type SilanMemoryGrantItem,
  type SilanMemoryScope,
  type SilanMemorySensitivity,
  type SilanMemorySuppression,
} from "@t3tools/contracts/silan/memory";
import { useGT } from "gt-react";

import { showSilanUndoToast } from "../../components/silan/silanUndoToast";
import { randomUUID } from "../../lib/utils";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildRecordMemoryEntryChange } from "./silanHer.logic";
import { silanHerForgetQueue } from "./silanHerForgetQueue";
import type { SilanHerLabelFormatters } from "./silanHerLabels";
import { mutateMemoryEntryRpcCommand, revokeMemoryGrantRpcCommand } from "./silanHerQueries";

export function useSilanHerMemoryMutations({
  environmentId,
  entryById,
  pinnedCount,
  spacesById,
  botNameById,
  globalLabel,
  labels,
  busyKey,
  setBusyKey,
  setActionError,
  editingId,
  editingBody,
  setEditingId,
  detailId,
  setDetailId,
  setFocusedId,
  setSelectedIds,
  setMoveScopeTargets,
  recordBody,
  recordScopeId,
  recordKind,
  recordSensitivity,
  setRecordOpen,
  setRecordBody,
  setSearchQuery,
  refreshEntries,
}: {
  readonly environmentId: EnvironmentId;
  readonly entryById: ReadonlyMap<SilanMemoryId, SilanMemoryEntry>;
  readonly pinnedCount: number;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
  readonly botNameById: ReadonlyMap<string, string>;
  readonly globalLabel: string;
  readonly labels: SilanHerLabelFormatters;
  readonly busyKey: string | null;
  readonly setBusyKey: (next: string | null) => void;
  readonly setActionError: (next: string | null) => void;
  readonly editingId: SilanMemoryId | null;
  readonly editingBody: string;
  readonly setEditingId: (next: SilanMemoryId | null) => void;
  readonly detailId: SilanMemoryId | null;
  readonly setDetailId: (next: SilanMemoryId | null) => void;
  readonly setFocusedId: (next: SilanMemoryId | null) => void;
  readonly setSelectedIds: (
    next:
      | ReadonlySet<SilanMemoryId>
      | ((prev: ReadonlySet<SilanMemoryId>) => ReadonlySet<SilanMemoryId>),
  ) => void;
  readonly setMoveScopeTargets: (next: ReadonlyArray<SilanMemoryId> | null) => void;
  readonly recordBody: string;
  readonly recordScopeId: SilanSpaceId | null;
  readonly recordKind: Exclude<SilanMemoryEntryKind, "workingRule" | "skill">;
  readonly recordSensitivity: SilanMemorySensitivity;
  readonly setRecordOpen: (next: boolean) => void;
  readonly setRecordBody: (next: string) => void;
  readonly setSearchQuery: (next: string) => void;
  readonly refreshEntries: () => void;
}) {
  const gt = useGT();
  const canMutateMemory = useAtomValue(mutateMemoryEntryRpcCommand.permissionAtom(environmentId));
  const canRevokeGrant = useAtomValue(revokeMemoryGrantRpcCommand.permissionAtom(environmentId));
  const mutateEntryCmd = useAtomCommand(mutateMemoryEntryRpcCommand, { reportFailure: false });
  const revokeGrantCmd = useAtomCommand(revokeMemoryGrantRpcCommand, { reportFailure: false });

  const runSingleMutation = async (change: SilanMemoryEntryChange) =>
    mutateEntryCmd({
      environmentId,
      input: { commandId: CommandId.make(randomUUID()), change },
    });

  const handleTogglePin = async (ids: ReadonlyArray<SilanMemoryId>) => {
    if (!canMutateMemory || busyKey !== null || ids.length === 0) return;
    const targets = ids
      .map((id) => entryById.get(id))
      .filter(
        (entry): entry is SilanMemoryEntry => entry !== undefined && entry.status === "active",
      );
    if (targets.length === 0) return;
    const shouldPin = targets.some((entry) => !entry.pinned);
    const toChange = targets.filter((entry) => entry.pinned !== shouldPin);
    if (toChange.length === 0) return;
    if (shouldPin && pinnedCount + toChange.length > SILAN_MEMORY_PINNED_LIMIT) {
      showSilanUndoToast({
        message: gt("Always-on pinned limit ({limit}) reached. Unpin an entry first.", {
          limit: SILAN_MEMORY_PINNED_LIMIT,
          $context: "silan her pinned limit toast",
        }),
        durationMs: 4_000,
      });
      return;
    }
    setBusyKey("pin");
    setActionError(null);
    const updated: Array<{
      readonly memoryId: SilanMemoryId;
      readonly nextRevision: SilanRevision;
      readonly previousPinned: boolean;
    }> = [];
    let failed = false;
    for (const entry of toChange) {
      const res = await runSingleMutation({
        action: "setPinned",
        memoryId: entry.id,
        expectedRevision: entry.revision,
        pinned: shouldPin,
      });
      if (res._tag === "Success" && res.value.entry) {
        updated.push({
          memoryId: res.value.entry.id,
          nextRevision: res.value.entry.revision,
          previousPinned: entry.pinned,
        });
      } else {
        failed = true;
      }
    }
    setBusyKey(null);
    setSelectedIds(new Set());
    refreshEntries();
    if (updated.length > 0) {
      showSilanUndoToast({
        message: shouldPin
          ? gt("Pinned {count} to always-on", {
              count: updated.length,
              $context: "silan her undo toast",
            })
          : gt("Unpinned {count} from always-on", {
              count: updated.length,
              $context: "silan her undo toast",
            }),
        durationMs: 5_000,
        onUndo: async () => {
          for (const rec of updated) {
            await runSingleMutation({
              action: "setPinned",
              memoryId: rec.memoryId,
              expectedRevision: rec.nextRevision,
              pinned: rec.previousPinned,
            });
          }
          refreshEntries();
        },
      });
    } else if (failed) {
      setActionError(gt("Could not update pinned state."));
    }
  };

  const handleTogglePause = async (ids: ReadonlyArray<SilanMemoryId>) => {
    if (!canMutateMemory || busyKey !== null || ids.length === 0) return;
    const targets = ids
      .map((id) => entryById.get(id))
      .filter(
        (entry): entry is SilanMemoryEntry =>
          entry !== undefined && (entry.status === "active" || entry.status === "paused"),
      );
    if (targets.length === 0) return;
    const shouldPause = targets.some((entry) => entry.status === "active");
    const toChange = targets.filter((entry) =>
      shouldPause ? entry.status === "active" : entry.status === "paused",
    );
    if (toChange.length === 0) return;
    setBusyKey("pause");
    setActionError(null);
    const updated: Array<{
      readonly memoryId: SilanMemoryId;
      readonly nextRevision: SilanRevision;
      readonly undoAction: "pause" | "resume";
    }> = [];
    for (const entry of toChange) {
      const res = await runSingleMutation({
        action: shouldPause ? "pause" : "resume",
        memoryId: entry.id,
        expectedRevision: entry.revision,
      });
      if (res._tag === "Success" && res.value.entry) {
        updated.push({
          memoryId: res.value.entry.id,
          nextRevision: res.value.entry.revision,
          undoAction: shouldPause ? "resume" : "pause",
        });
      }
    }
    setBusyKey(null);
    setSelectedIds(new Set());
    refreshEntries();
    if (updated.length > 0) {
      showSilanUndoToast({
        message: shouldPause
          ? gt("Paused {count} memories; won't be read in the next reply", {
              count: updated.length,
              $context: "silan her undo toast",
            })
          : gt("Resumed {count} memories", {
              count: updated.length,
              $context: "silan her undo toast",
            }),
        durationMs: 5_000,
        onUndo: async () => {
          for (const rec of updated) {
            await runSingleMutation({
              action: rec.undoAction,
              memoryId: rec.memoryId,
              expectedRevision: rec.nextRevision,
            });
          }
          refreshEntries();
        },
      });
    } else {
      setActionError(gt("Could not update memory status."));
    }
  };

  const handleMoveScope = async (
    ids: ReadonlyArray<SilanMemoryId>,
    nextSpaceId: SilanSpaceId | null,
  ) => {
    if (!canMutateMemory || busyKey !== null || ids.length === 0) return;
    const nextScope: SilanMemoryScope =
      nextSpaceId === null ? { kind: "global" } : { kind: "space", spaceId: nextSpaceId };
    const targets = ids
      .map((id) => entryById.get(id))
      .filter(
        (entry): entry is SilanMemoryEntry =>
          entry !== undefined &&
          (entry.status === "active" || entry.status === "paused" || entry.status === "candidate"),
      );
    if (targets.length === 0) {
      setMoveScopeTargets(null);
      return;
    }
    setBusyKey("move");
    setActionError(null);
    const updated: Array<{
      readonly memoryId: SilanMemoryId;
      readonly nextRevision: SilanRevision;
      readonly previousScope: SilanMemoryScope;
    }> = [];
    for (const entry of targets) {
      const res = await runSingleMutation({
        action: "setScope",
        memoryId: entry.id,
        expectedRevision: entry.revision,
        scope: nextScope,
      });
      if (res._tag === "Success" && res.value.entry) {
        updated.push({
          memoryId: res.value.entry.id,
          nextRevision: res.value.entry.revision,
          previousScope: entry.scope,
        });
      }
    }
    setBusyKey(null);
    setMoveScopeTargets(null);
    setSelectedIds(new Set());
    refreshEntries();
    if (updated.length > 0) {
      const targetLabel =
        nextSpaceId === null ? globalLabel : (spacesById.get(nextSpaceId)?.title ?? globalLabel);
      showSilanUndoToast({
        message: gt("Moved {count} to “{scope}”", {
          count: updated.length,
          scope: targetLabel,
          $context: "silan her undo toast",
        }),
        durationMs: 5_000,
        onUndo: async () => {
          for (const rec of updated) {
            await runSingleMutation({
              action: "setScope",
              memoryId: rec.memoryId,
              expectedRevision: rec.nextRevision,
              scope: rec.previousScope,
            });
          }
          refreshEntries();
        },
      });
    } else {
      setActionError(gt("Could not move memory."));
    }
  };

  const handleForgetEntries = (ids: ReadonlyArray<SilanMemoryId>) => {
    if (!canMutateMemory || busyKey !== null || ids.length === 0) return;
    const targets = ids
      .map((id) => entryById.get(id))
      .filter((entry): entry is SilanMemoryEntry => entry !== undefined)
      .map((entry) => ({ memoryId: entry.id, revision: entry.revision }));
    if (targets.length === 0) return;
    if (editingId !== null && ids.includes(editingId)) setEditingId(null);
    if (detailId !== null && ids.includes(detailId)) setDetailId(null);
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set(prev);
      for (const id of ids) next.delete(id);
      return next;
    });
    setActionError(null);
    silanHerForgetQueue.scheduleBatch(environmentId, targets);
  };

  const handleSaveInlineEdit = async (entry: SilanMemoryEntry) => {
    const trimmed = editingBody.trim();
    if (!trimmed || !canMutateMemory || busyKey !== null) return;
    if (trimmed === entry.body) {
      setEditingId(null);
      return;
    }
    setBusyKey(entry.id);
    setActionError(null);
    const res = await runSingleMutation({
      action: "revise",
      memoryId: entry.id,
      expectedRevision: entry.revision,
      body: trimmed,
    });
    setBusyKey(null);
    if (res._tag === "Success" && res.value.entry) {
      const nextEntry = res.value.entry;
      setEditingId(null);
      if (detailId === entry.id) setDetailId(nextEntry.id);
      setFocusedId(nextEntry.id);
      refreshEntries();
      showSilanUndoToast({
        message: gt("Saved revision v{revision}", {
          revision: nextEntry.revision,
          $context: "silan her undo toast",
        }),
        durationMs: 5_000,
        onUndo: async () => {
          await runSingleMutation({
            action: "revise",
            memoryId: nextEntry.id,
            expectedRevision: nextEntry.revision,
            body: entry.body,
          });
          refreshEntries();
        },
      });
    } else {
      setActionError(gt("Could not save revision."));
    }
  };

  const handleSaveRecord = async () => {
    if (!canMutateMemory || busyKey !== null) return;
    const change = buildRecordMemoryEntryChange({
      body: recordBody,
      spaceId: recordScopeId,
      kind: recordKind,
      sensitivity: recordSensitivity,
    });
    if (!change) return;
    setBusyKey("record");
    setActionError(null);
    const res = await runSingleMutation(change);
    setBusyKey(null);
    if (res._tag === "Success") {
      setRecordOpen(false);
      setRecordBody("");
      setSearchQuery("");
      if (res.value.entry) setFocusedId(res.value.entry.id);
      refreshEntries();
      showSilanUndoToast({
        message: gt("Saved to memory; active from the next reply", {
          $context: "silan her record toast",
        }),
        durationMs: 4_000,
      });
    } else {
      setActionError(gt("Could not save memory."));
    }
  };

  const handleResolveCandidate = async (
    entry: SilanMemoryEntry,
    mode: "confirm" | "reject" | "block" | "keepExisting" | "replaceWithCandidate" | "keepBoth",
  ) => {
    if (!canMutateMemory || busyKey !== null) return;
    setBusyKey(entry.id);
    setActionError(null);
    const change: SilanMemoryEntryChange =
      mode === "confirm"
        ? { action: "confirm", memoryId: entry.id, expectedRevision: entry.revision }
        : mode === "reject"
          ? { action: "retract", memoryId: entry.id, expectedRevision: entry.revision }
          : mode === "block"
            ? { action: "block", memoryId: entry.id, expectedRevision: entry.revision }
            : {
                action: "resolveConflict",
                memoryId: entry.id,
                expectedRevision: entry.revision,
                resolution: mode,
              };
    const res = await runSingleMutation(change);
    setBusyKey(null);
    if (res._tag === "Failure") setActionError(gt("Could not update candidate memory."));
    refreshEntries();
  };

  const handleUnblockSuppression = async (item: SilanMemorySuppression) => {
    if (!canMutateMemory || busyKey !== null) return;
    const label = labels.formatSuppressionLabel(item);
    setBusyKey(`unblock:${item.ruleKey}`);
    setActionError(null);
    const res = await runSingleMutation({
      action: "unblock",
      scopeKind: item.scopeKind,
      scopeId: item.scopeId,
      ruleKey: item.ruleKey,
    });
    setBusyKey(null);
    refreshEntries();
    if (res._tag === "Success") {
      showSilanUndoToast({
        message: gt("Unblocked “{category}”", {
          category: label,
          $context: "silan her undo toast",
        }),
        durationMs: 5_000,
        onUndo: async () => {
          await runSingleMutation({
            action: "blockSuppression",
            scopeKind: item.scopeKind,
            scopeId: item.scopeId,
            ruleKey: item.ruleKey,
          });
          refreshEntries();
        },
      });
    } else {
      setActionError(gt("Could not unblock inference category."));
    }
  };

  const handleRevokeGrant = async (grant: SilanMemoryGrantItem) => {
    if (!canRevokeGrant || busyKey !== null) return;
    setBusyKey(`grant:${grant.grantId}`);
    setActionError(null);
    const res = await revokeGrantCmd({ environmentId, input: { grantId: grant.grantId } });
    setBusyKey(null);
    if (res._tag === "Success") {
      const botName = grant.botName ?? botNameById.get(grant.botId) ?? grant.botId;
      showSilanUndoToast({
        message: gt("Revoked read access for “{bot}” (future reads blocked)", {
          bot: botName,
          $context: "silan her revoke grant toast",
        }),
        durationMs: 4_000,
      });
    } else {
      setActionError(gt("Could not revoke Bot read access."));
    }
  };

  return {
    canMutateMemory,
    canRevokeGrant,
    handleTogglePin,
    handleTogglePause,
    handleMoveScope,
    handleForgetEntries,
    handleSaveInlineEdit,
    handleSaveRecord,
    handleResolveCandidate,
    handleUnblockSuppression,
    handleRevokeGrant,
  };
}
