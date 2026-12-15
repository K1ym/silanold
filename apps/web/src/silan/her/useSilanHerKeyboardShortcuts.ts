import type { SilanMemoryId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry, SilanMemorySuppression } from "@t3tools/contracts/silan/memory";
import { useEffect, type RefObject } from "react";

import {
  isEditableEventTarget,
  resolveBatchActionTargets,
  resolveSilanHerDefaultRecordScope,
  resolveSilanHerKeyAction,
  toggleBatchSelectionId,
  type SilanHerScopeFilter,
  type SilanHerTab,
} from "./silanHer.logic";

export function useSilanHerKeyboardShortcuts({
  sidebarBackground,
  helpOpen,
  moveScopeTargets,
  editingId,
  recordOpen,
  detailVisible,
  activeTab,
  scopeFilter,
  listEntries,
  entryById,
  resolvedFocusedId,
  visibleSelectedIds,
  suppressions,
  canMutateMemory,
  searchInputRef,
  setHelpOpen,
  setMoveScopeTargets,
  setEditingId,
  setEditingBody,
  setRecordOpen,
  setDetailId,
  setSelectedIds,
  setFocusedId,
  openRecordWithDefaultScope,
  onTogglePin,
  onTogglePause,
  onForgetEntries,
  onUnblockSuppression,
}: {
  readonly sidebarBackground: boolean;
  readonly helpOpen: boolean;
  readonly moveScopeTargets: ReadonlyArray<SilanMemoryId> | null;
  readonly editingId: SilanMemoryId | null;
  readonly recordOpen: boolean;
  readonly detailVisible: boolean;
  readonly activeTab: SilanHerTab;
  readonly scopeFilter: SilanHerScopeFilter;
  readonly listEntries: ReadonlyArray<SilanMemoryEntry>;
  readonly entryById: ReadonlyMap<SilanMemoryId, SilanMemoryEntry>;
  readonly resolvedFocusedId: SilanMemoryId | null;
  readonly visibleSelectedIds: ReadonlySet<SilanMemoryId>;
  readonly suppressions: ReadonlyArray<SilanMemorySuppression>;
  readonly canMutateMemory: boolean;
  readonly searchInputRef: RefObject<HTMLInputElement | null>;
  readonly setHelpOpen: (next: boolean | ((prev: boolean) => boolean)) => void;
  readonly setMoveScopeTargets: (next: ReadonlyArray<SilanMemoryId> | null) => void;
  readonly setEditingId: (next: SilanMemoryId | null) => void;
  readonly setEditingBody: (next: string) => void;
  readonly setRecordOpen: (next: boolean) => void;
  readonly setDetailId: (
    next: SilanMemoryId | null | ((prev: SilanMemoryId | null) => SilanMemoryId | null),
  ) => void;
  readonly setSelectedIds: (
    next:
      | ReadonlySet<SilanMemoryId>
      | ((prev: ReadonlySet<SilanMemoryId>) => ReadonlySet<SilanMemoryId>),
  ) => void;
  readonly setFocusedId: (next: SilanMemoryId | null) => void;
  readonly openRecordWithDefaultScope: (nextScopeId: SilanSpaceId | null) => void;
  readonly onTogglePin: (ids: ReadonlyArray<SilanMemoryId>) => void;
  readonly onTogglePause: (ids: ReadonlyArray<SilanMemoryId>) => void;
  readonly onForgetEntries: (ids: ReadonlyArray<SilanMemoryId>) => void;
  readonly onUnblockSuppression: (item: SilanMemorySuppression) => void;
}) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds Linear-style single-key console shortcuts with IME, input, and overlay guards
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const hasOpenPopup =
        Array.from(
          document.querySelectorAll('[data-popup-open], [role="dialog"]:not([hidden])'),
        ).some(
          (el) =>
            el.closest('[data-slot="toast-viewport"], [data-slot="toast-viewport-anchored"]') ===
            null,
        ) &&
        !helpOpen &&
        moveScopeTargets === null;
      const inField = isEditableEventTarget(event.target);
      const action = resolveSilanHerKeyAction({
        key: event.key,
        keyCode: event.keyCode,
        isComposing: event.isComposing,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        inField,
        backgroundOverlayOpen: sidebarBackground || hasOpenPopup,
        helpOpen,
        moveScopeOpen: moveScopeTargets !== null,
        hasEditing: editingId !== null,
        hasRecordOpen: recordOpen,
        hasDetailOpen: detailVisible,
        activeTab,
        hasListItems: listEntries.length > 0,
        hasFocusedItem: resolvedFocusedId !== null,
        selectionCount: visibleSelectedIds.size,
        hasBlockedItems: suppressions.length > 0,
      });

      if (action === "ignore") return;

      switch (action) {
        case "escape-help":
          event.preventDefault();
          setHelpOpen(false);
          return;
        case "escape-move":
          event.preventDefault();
          setMoveScopeTargets(null);
          return;
        case "escape-edit":
          event.preventDefault();
          setEditingId(null);
          return;
        case "escape-record":
          event.preventDefault();
          setRecordOpen(false);
          return;
        case "escape-detail":
          event.preventDefault();
          setDetailId(null);
          return;
        case "escape-selection":
          event.preventDefault();
          setSelectedIds(new Set());
          return;
        case "escape-blur":
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
          return;
        case "escape-focus":
          event.preventDefault();
          setFocusedId(null);
          return;
        case "next": {
          event.preventDefault();
          const curIdx = resolvedFocusedId
            ? listEntries.findIndex((entry) => entry.id === resolvedFocusedId)
            : -1;
          const next = listEntries[Math.min(listEntries.length - 1, curIdx + 1)];
          if (next) {
            setFocusedId(next.id);
            document
              .querySelector(`[data-silan-her-row-id="${next.id}"]`)
              ?.scrollIntoView({ block: "nearest" });
          }
          return;
        }
        case "prev": {
          event.preventDefault();
          const curIdx = resolvedFocusedId
            ? listEntries.findIndex((entry) => entry.id === resolvedFocusedId)
            : listEntries.length;
          const prev = listEntries[Math.max(0, curIdx <= 0 ? 0 : curIdx - 1)];
          if (prev) {
            setFocusedId(prev.id);
            document
              .querySelector(`[data-silan-her-row-id="${prev.id}"]`)
              ?.scrollIntoView({ block: "nearest" });
          }
          return;
        }
        case "toggle-detail":
          if (!resolvedFocusedId) return;
          event.preventDefault();
          setDetailId((prev) => (prev === resolvedFocusedId ? null : resolvedFocusedId));
          return;
        case "toggle-select":
          if (!resolvedFocusedId) return;
          event.preventDefault();
          setSelectedIds((prev) => toggleBatchSelectionId(prev, resolvedFocusedId));
          return;
        case "pin":
          event.preventDefault();
          onTogglePin(resolveBatchActionTargets(visibleSelectedIds, resolvedFocusedId));
          return;
        case "edit": {
          if (!resolvedFocusedId || !canMutateMemory) return;
          const entry = entryById.get(resolvedFocusedId);
          if (!entry || entry.kind === "workingRule" || entry.status === "candidate") return;
          event.preventDefault();
          setEditingId(entry.id);
          setEditingBody(entry.body);
          return;
        }
        case "move": {
          if (!canMutateMemory) return;
          event.preventDefault();
          const targets = resolveBatchActionTargets(visibleSelectedIds, resolvedFocusedId);
          if (targets.length > 0) setMoveScopeTargets(targets);
          return;
        }
        case "pause":
          event.preventDefault();
          onTogglePause(resolveBatchActionTargets(visibleSelectedIds, resolvedFocusedId));
          return;
        case "forget":
          event.preventDefault();
          onForgetEntries(resolveBatchActionTargets(visibleSelectedIds, resolvedFocusedId));
          return;
        case "unblock": {
          const firstBlocked = suppressions[0];
          if (!firstBlocked) return;
          event.preventDefault();
          onUnblockSuppression(firstBlocked);
          return;
        }
        case "focus-search":
          event.preventDefault();
          searchInputRef.current?.focus();
          return;
        case "open-record":
          if (!canMutateMemory) return;
          event.preventDefault();
          openRecordWithDefaultScope(resolveSilanHerDefaultRecordScope(scopeFilter));
          return;
        case "toggle-help":
          event.preventDefault();
          setHelpOpen((prev) => !prev);
          return;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  });
}
