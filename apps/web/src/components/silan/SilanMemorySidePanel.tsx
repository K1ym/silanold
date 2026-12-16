import { useAtomValue } from "@effect/atom-react";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type {
  SilanConversationId,
  SilanMemoryId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_MEMORY_PINNED_LIMIT,
  type SilanMemoryEntry,
  type SilanMemoryEntryChange,
  type SilanMemorySuppression,
} from "@t3tools/contracts/silan/memory";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { ArrowRightIcon, CornerDownLeftIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { cn, randomUUID } from "../../lib/utils";
import type { SilanMemorySurface } from "../../rightPanelStore";
import { buildRecordMemoryEntryChange } from "../../silan/her/silanHer.logic";
import { createSilanHerLabelFormatters } from "../../silan/her/silanHerLabels";
import { silanMemoryEntriesQueryAtom } from "../../silan/her/silanHerQueries";
import { SilanQuarterGlyph } from "../../silan/onboarding/SilanBrandMarks";
import { silanEnvironmentSearch } from "../../silan/shell/silanSearch";
import { useSilanSpaces } from "../../silan/spaces/silanSpacesQuery";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { formatShortSilanMonthDay } from "./SilanConversation.logic";
import {
  buildPendingMemoryActions,
  filterContextualMemoryEntries,
  formatContextualMemoryScope,
} from "./SilanMemoryTopbarButton";
import { showSilanUndoToast } from "./silanUndoToast";

const noCapabilityAtom = Atom.make(false);

export interface SilanMemorySidePanelProps {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly spaceId?: SilanSpaceId | null | undefined;
  readonly conversationId?: SilanConversationId | null | undefined;
  readonly spaceTitle?: string | null | undefined;
  readonly showHeader?: boolean | undefined;
  readonly onClose?: (() => void) | undefined;
}

export function SilanMemorySidePanel({
  environmentId,
  explicitEnvironmentId,
  spaceId = null,
  conversationId = null,
  spaceTitle,
  showHeader = false,
  onClose,
}: SilanMemorySidePanelProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const memorySupported = useAtomValue(silan.memoryCapability(environmentId));
  const canMutate = useAtomValue(
    memorySupported ? silan.mutateMemoryEntry.permissionAtom(environmentId) : noCapabilityAtom,
  );
  const listParams = {
    statuses: ["active", "candidate"],
    includeSuppressed: true,
    limit: 120,
  } as const;
  const entriesQuery = useEnvironmentQuery(
    memorySupported
      ? silanMemoryEntriesQueryAtom({
          environmentId,
          input: {
            environmentId,
            filterKey: JSON.stringify(listParams),
            params: listParams,
          },
        })
      : null,
  );
  const mutateEntry = useAtomCommand(silan.mutateMemoryEntry, { reportFailure: false });
  const { spacesById } = useSilanSpaces(environmentId);

  const [quickDraft, setQuickDraft] = useState("");
  const [editingId, setEditingId] = useState<SilanMemoryId | null>(null);
  const [editingBody, setEditingBody] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const allEntries = entriesQuery.data?.entries ?? [];
  const { pending, active } = filterContextualMemoryEntries({
    entries: allEntries,
    spaceId,
    conversationId,
  });
  const totalPinnedCount =
    entriesQuery.data?.stats?.pinnedCount ??
    allEntries.filter((entry) => entry.status === "active" && entry.pinned).length;
  const resolvedSpaceTitle =
    spaceTitle ?? (spaceId !== null ? (spacesById.get(spaceId)?.title ?? null) : null);
  const suppressions = (entriesQuery.data?.suppressions ?? []).filter(
    (item) =>
      item.scopeKind === "global" ||
      (item.scopeKind === "space" && item.scopeId === spaceId) ||
      (item.scopeKind === "conversation" && item.scopeId === conversationId),
  );
  const labels = createSilanHerLabelFormatters({
    gt,
    globalLabel: gt("All spaces", { $context: "silan memory side panel global scope" }),
    botNameById: new Map(),
    spacesById,
  });
  const scopeLabelText = resolvedSpaceTitle
    ? gt("Current space: {space}", { space: resolvedSpaceTitle })
    : gt("Global & current topic");

  const runMutation = async (change: SilanMemoryEntryChange, key: string) => {
    if (!canMutate || busyId !== null) return null;
    setBusyId(key);
    setErrorMessage(null);
    const res = await mutateEntry({
      environmentId,
      input: { commandId: CommandId.make(randomUUID()), change },
    });
    setBusyId(null);
    if (res._tag === "Failure") {
      setErrorMessage(gt("Could not update memory."));
      return null;
    }
    entriesQuery.refresh();
    return res.value;
  };

  const handleQuickRecord = async () => {
    const change = buildRecordMemoryEntryChange({
      body: quickDraft,
      spaceId,
      kind: "preference",
      sensitivity: "standard",
    });
    if (!change || (await runMutation(change, "record")) === null) return;
    setQuickDraft("");
    showSilanUndoToast({
      message: gt("Saved to memory; active from the next reply", {
        $context: "silan her record toast",
      }),
      durationMs: 3_500,
    });
  };

  const handleTogglePin = async (entry: SilanMemoryEntry) => {
    if (!entry.pinned && totalPinnedCount >= SILAN_MEMORY_PINNED_LIMIT) {
      showSilanUndoToast({
        message: gt("Always-on pinned limit ({limit}) reached. Unpin an entry first.", {
          limit: SILAN_MEMORY_PINNED_LIMIT,
          $context: "silan her pinned limit toast",
        }),
        durationMs: 4_000,
      });
      return;
    }
    await runMutation(
      {
        action: "setPinned",
        memoryId: entry.id,
        expectedRevision: entry.revision,
        pinned: !entry.pinned,
      },
      entry.id,
    );
  };

  const handlePause = async (entry: SilanMemoryEntry) => {
    const paused = (
      await runMutation(
        { action: "pause", memoryId: entry.id, expectedRevision: entry.revision },
        entry.id,
      )
    )?.entry;
    if (!paused) return;
    showSilanUndoToast({
      message: gt("Memory paused"),
      durationMs: 5_000,
      onUndo: async () => {
        await runMutation(
          { action: "resume", memoryId: paused.id, expectedRevision: paused.revision },
          paused.id,
        );
      },
    });
  };

  const handleUnblock = async (item: SilanMemorySuppression) => {
    const key = `unblock:${item.scopeKind}:${item.scopeId}:${item.ruleKey}`;
    if (
      (await runMutation(
        {
          action: "unblock",
          scopeKind: item.scopeKind,
          scopeId: item.scopeId,
          ruleKey: item.ruleKey,
        },
        key,
      )) === null
    )
      return;
    showSilanUndoToast({
      message: gt("Inference allowed again", { $context: "silan memory unblock toast" }),
      durationMs: 5_000,
      onUndo: async () => {
        await runMutation(
          {
            action: "blockSuppression",
            scopeKind: item.scopeKind,
            scopeId: item.scopeId,
            ruleKey: item.ruleKey,
          },
          key,
        );
      },
    });
  };

  const handleSaveEdit = async (entry: SilanMemoryEntry) => {
    const trimmed = editingBody.trim();
    if (!trimmed || trimmed === entry.body) {
      setEditingId(null);
      return;
    }
    if (
      (await runMutation(
        { action: "revise", memoryId: entry.id, expectedRevision: entry.revision, body: trimmed },
        entry.id,
      )) !== null
    ) {
      setEditingId(null);
    }
  };

  const formatScope = (entry: SilanMemoryEntry) => formatContextualMemoryScope(entry, gt);

  const renderScopePill = (entry: SilanMemoryEntry) => {
    const scopeKind =
      entry.scope.kind === "conversation"
        ? "conversation"
        : entry.scope.kind === "space" || entry.scope.kind === "botInSpace"
          ? "space"
          : "global";
    return (
      <span
        data-memory-scope={scopeKind}
        className={cn(
          "inline-flex h-4.5 shrink-0 items-center rounded-sm px-1.5 text-2xs leading-none",
          scopeKind === "conversation"
            ? "border border-border/75 bg-background font-medium text-foreground"
            : scopeKind === "space"
              ? "bg-silan-mist font-medium text-foreground/85"
              : "bg-silan-mist text-muted-foreground",
        )}
      >
        {formatScope(entry)}
      </span>
    );
  };

  const openFullMemoryPage = () => {
    onClose?.();
    void navigate({
      to: "/her",
      search: {
        ...silanEnvironmentSearch(explicitEnvironmentId),
        ...(spaceId !== null ? { space: spaceId } : {}),
      },
    });
  };

  return (
    <div
      data-silan-memory-panel=""
      className="flex h-full min-h-0 flex-col bg-background text-foreground"
    >
      {showHeader ? (
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3.5">
          <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
            <SilanQuarterGlyph size={14} className="text-muted-foreground" />
            <span className="truncate">
              {gt("Memory", { $context: "silan memory side panel title" })}
            </span>
          </span>
          {onClose ? (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("Close memory panel")}
              onClick={onClose}
            >
              <XIcon className="size-3.5" strokeWidth={1.6} />
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3.5 py-3">
        <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
          <span className="min-w-0 truncate">{scopeLabelText}</span>
          <span className="shrink-0 tabular-nums">
            {gt("{count} active", { count: active.length })}
          </span>
        </div>

        {canMutate ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (quickDraft.trim().length > 0) {
                void handleQuickRecord();
              }
            }}
            className="flex items-center gap-1.5 rounded-lg bg-silan-mist px-2.5 py-1.5 transition-colors focus-within:bg-background focus-within:ring-1 focus-within:ring-ring focus-within:ring-inset"
          >
            <input
              type="text"
              value={quickDraft}
              disabled={busyId === "record"}
              aria-label={gt("Remember a rule or preference")}
              placeholder={gt("+ Remember a rule or preference…")}
              onChange={(e) => setQuickDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter" && quickDraft.trim().length > 0) {
                  e.preventDefault();
                  void handleQuickRecord();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (quickDraft.length > 0) {
                    setQuickDraft("");
                  } else {
                    e.currentTarget.blur();
                  }
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-xs leading-5 text-foreground placeholder:text-muted-foreground outline-none"
            />
            <button
              type="submit"
              disabled={busyId === "record" || quickDraft.trim().length === 0}
              aria-label={gt("Save memory")}
              className="inline-grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
            >
              <CornerDownLeftIcon className="size-3" strokeWidth={1.6} />
            </button>
          </form>
        ) : null}

        {errorMessage ? (
          <p role="alert" className="text-2xs text-destructive">
            {errorMessage}
          </p>
        ) : null}

        {pending.length > 0 ? (
          <section aria-label={gt("Pending review")} className="space-y-1">
            <div className="flex items-center gap-1.5 border-b border-border/70 pb-1.5 text-2xs font-medium text-muted-foreground">
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-silan-ochre" />
              <span>{gt("Pending review")}</span>
              <span className="tabular-nums">({pending.length})</span>
            </div>
            <div className="divide-y divide-border/60">
              {pending.map((entry) => {
                const isBusy = busyId === entry.id;
                const actions = buildPendingMemoryActions(entry, gt);
                return (
                  <div key={entry.id} className="space-y-1.5 py-2.5">
                    <p className="text-xs leading-5 text-foreground">{entry.body}</p>
                    <div className="flex items-center gap-1.5 text-2xs text-muted-foreground tabular-nums">
                      {renderScopePill(entry)}
                      <span>{formatShortSilanMonthDay(entry.createdAt)}</span>
                    </div>
                    {canMutate ? (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {actions.map((act) => (
                          <Button
                            key={act.label}
                            type="button"
                            size="xs"
                            variant={act.primary ? "default" : "ghost-muted"}
                            disabled={isBusy}
                            onClick={() => void runMutation(act.change, entry.id)}
                          >
                            {act.label}
                          </Button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        {suppressions.length > 0 ? (
          <section aria-label={gt("Blocked inferences")} className="space-y-1">
            <div className="flex items-center justify-between gap-2 border-b border-border/70 pb-1.5 text-2xs font-medium text-muted-foreground">
              <span>{gt("Blocked inferences")}</span>
              <span className="tabular-nums">{suppressions.length}</span>
            </div>
            <div className="divide-y divide-border/60">
              {suppressions.map((item) => {
                const key = `unblock:${item.scopeKind}:${item.scopeId}:${item.ruleKey}`;
                const isBusy = busyId === key;
                return (
                  <div key={key} className="group/mem flex items-center justify-between gap-2 py-2">
                    <p className="min-w-0 flex-1 truncate text-xs leading-5 text-foreground">
                      {labels.formatSuppressionLabel(item)}
                    </p>
                    {canMutate ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleUnblock(item)}
                        className="shrink-0 cursor-pointer text-2xs text-muted-foreground opacity-0 transition-opacity group-focus-within/mem:opacity-100 group-hover/mem:opacity-100 pointer-coarse:opacity-100 hover:text-foreground disabled:opacity-40"
                      >
                        {gt("Allow again")}
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        <section aria-label={gt("Active in context")} className="space-y-1">
          <div className="flex items-center justify-between gap-2 border-b border-border/70 pb-1.5 text-2xs font-medium text-muted-foreground">
            <span>{gt("Active in context")}</span>
            <span className="tabular-nums">{active.length}</span>
          </div>
          {entriesQuery.isPending && entriesQuery.data === null ? (
            <p className="py-3 text-xs text-muted-foreground">{gt("Loading memories…")}</p>
          ) : active.length === 0 ? (
            <p className="py-3 text-xs text-muted-foreground">
              {gt("No active memories in this context.")}
            </p>
          ) : (
            <div className="divide-y divide-border/60">
              {active.map((entry) => {
                const isBusy = busyId === entry.id;
                const canEdit = canMutate && entry.kind !== "workingRule";
                return (
                  <div key={entry.id} className="group/mem space-y-1 py-2.5">
                    {editingId === entry.id ? (
                      <div className="space-y-1.5">
                        <textarea
                          rows={2}
                          autoFocus
                          value={editingBody}
                          aria-label={gt("Edit memory")}
                          onChange={(e) => setEditingBody(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                            if (e.key === "Escape") {
                              e.preventDefault();
                              e.stopPropagation();
                              setEditingId(null);
                            } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                              e.preventDefault();
                              void handleSaveEdit(entry);
                            }
                          }}
                          className="w-full resize-none rounded-md border border-input bg-background px-2 py-1.5 text-xs leading-5 text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
                        />
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={isBusy}
                            onClick={() => setEditingId(null)}
                          >
                            {gt("Cancel")}
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="default"
                            disabled={isBusy || editingBody.trim().length === 0}
                            onClick={() => void handleSaveEdit(entry)}
                          >
                            {gt("Save")}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <p className="text-xs leading-5 text-foreground">{entry.body}</p>
                        <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
                          {renderScopePill(entry)}
                          {canMutate ? (
                            <span className="inline-flex items-center gap-2 opacity-0 transition-opacity group-focus-within/mem:opacity-100 group-hover/mem:opacity-100 pointer-coarse:opacity-100">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleTogglePin(entry)}
                                className="cursor-pointer hover:text-foreground disabled:opacity-40"
                              >
                                {entry.pinned ? gt("Unpin") : gt("Pin")}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handlePause(entry)}
                                className="cursor-pointer hover:text-foreground disabled:opacity-40"
                              >
                                {gt("Pause")}
                              </button>
                              {canEdit ? (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => {
                                    setEditingId(entry.id);
                                    setEditingBody(entry.body);
                                  }}
                                  className="cursor-pointer hover:text-foreground disabled:opacity-40"
                                >
                                  {gt("Edit")}
                                </button>
                              ) : null}
                            </span>
                          ) : null}
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      <div className="flex h-9 shrink-0 items-center justify-between border-t border-border/70 px-3.5 text-xs text-muted-foreground">
        <button
          type="button"
          onClick={openFullMemoryPage}
          className="inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-foreground"
        >
          <span>{gt("Manage all memory")}</span>
          <ArrowRightIcon aria-hidden="true" className="size-3" strokeWidth={1.6} />
        </button>
        <span className="font-mono text-2xs text-muted-foreground/75">/her</span>
      </div>
    </div>
  );
}

export default function SilanMemorySurfacePanel({
  environmentId,
  surface,
}: {
  readonly environmentId: EnvironmentId;
  readonly surface: SilanMemorySurface;
}) {
  return (
    <SilanMemorySidePanel
      environmentId={environmentId}
      spaceId={surface.spaceId ?? null}
      conversationId={surface.conversationId ?? null}
    />
  );
}
