import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanMemoryId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type {
  SilanMemoryConsolidationBatchId,
  SilanMemoryConsolidationDailyUsage,
  SilanMemoryConsolidationOperation,
  SilanMemoryRestorationId,
  SilanMemoryRestorationRecord,
} from "@t3tools/contracts/silan/memory";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { formatShortSilanMonthDay } from "../../components/silan/SilanConversation.logic";
import { Button, InlineButton } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { silanSettingsSearch } from "../shell/silanSearch";
import type {
  ProjectedConsolidationBatch,
  ProjectedMemoryRestorations,
  UndoConflictMemoryItem,
} from "./silanHerConsolidation.logic";

function formatOperationKey(
  batchId: SilanMemoryConsolidationBatchId,
  op: SilanMemoryConsolidationOperation,
): string {
  switch (op.op) {
    case "merge":
      return `${batchId}:merge:${op.createdMemoryId}:${op.keepId}`;
    case "rewrite":
      return `${batchId}:rewrite:${op.memoryId}:${op.createdMemoryId}`;
    case "dedupe":
      return `${batchId}:dedupe:${op.keepId}:${op.supersededIds.join(",")}`;
    case "proposeRetire":
      return `${batchId}:proposeRetire:${op.memoryId}`;
    case "flagConflict":
      return `${batchId}:flagConflict:${op.memoryId}:${op.conflictWithId}`;
    case "pauseExpired":
      return `${batchId}:pauseExpired:${op.memoryId}`;
    case "syncFts":
      return `${batchId}:syncFts:${op.repairedCount}:${op.removedCount}`;
  }
}

export function formatConsolidationBatchSummary(
  projected: ProjectedConsolidationBatch,
  gt: ReturnType<typeof useGT>,
): string {
  const { batch, counts } = projected;
  const parts: string[] = [];
  if (counts.merges > 0) {
    parts.push(
      gt("Merged {count}", {
        count: counts.merges,
        $context: "silan her consolidation summary",
      }),
    );
  }
  if (counts.rewrites > 0) {
    parts.push(
      gt("Rewrote {count}", {
        count: counts.rewrites,
        $context: "silan her consolidation summary",
      }),
    );
  }
  if (counts.dedupes > 0) {
    parts.push(
      gt("Deduped {count}", {
        count: counts.dedupes,
        $context: "silan her consolidation summary",
      }),
    );
  }
  if (counts.retireProposals > 0) {
    parts.push(
      gt("{count} retire proposals → review", {
        count: counts.retireProposals,
        $context: "silan her consolidation summary",
      }),
    );
  }
  if (counts.conflicts > 0) {
    parts.push(
      gt("{count} conflicts → review", {
        count: counts.conflicts,
        $context: "silan her consolidation summary",
      }),
    );
  }
  if (counts.pausedExpired > 0) {
    parts.push(
      gt("Paused {count} expired", {
        count: counts.pausedExpired,
        $context: "silan her consolidation summary",
      }),
    );
  }
  if (counts.ftsRepairs > 0) {
    parts.push(
      gt("Synced {count} search index entries", {
        count: counts.ftsRepairs,
        $context: "silan her consolidation summary",
      }),
    );
  }

  let base: string;
  if (parts.length > 0) {
    base = parts.join(" · ");
  } else if (batch.status === "budgetExceeded") {
    base = gt("Daily model organization limit reached", {
      $context: "silan her consolidation summary",
    });
  } else if (batch.status === "failed") {
    base = gt("Organization failed", { $context: "silan her consolidation summary" });
  } else if (batch.status === "noop") {
    base = gt("No changes needed", { $context: "silan her consolidation summary" });
  } else {
    base =
      batch.summary.trim() ||
      gt("No changes needed", { $context: "silan her consolidation summary" });
  }

  if (batch.status === "undone") {
    return gt("{summary} (Undone)", {
      summary: base,
      $context: "silan her consolidation summary",
    });
  }
  return base;
}

export function SilanHerRestoreBanner({
  restoration,
  unacknowledgedCount,
  canAcknowledge,
  acknowledging,
  onInspectMemory,
  onAcknowledge,
}: {
  readonly restoration: SilanMemoryRestorationRecord;
  readonly unacknowledgedCount: number;
  readonly canAcknowledge: boolean;
  readonly acknowledging: boolean;
  readonly onInspectMemory: (memoryId: SilanMemoryId) => void;
  readonly onAcknowledge: (restorationId: SilanMemoryRestorationId) => void;
}) {
  const gt = useGT();
  const whenLabel = formatShortSilanMonthDay(restoration.createdAt);
  const title =
    unacknowledgedCount > 1
      ? gt("System automatically blocked and restored {count} memories", {
          count: unacknowledgedCount,
          $context: "silan her restore banner title",
        })
      : gt("System automatically blocked and restored 1 memory", {
          $context: "silan her restore banner title",
        });

  const actionVerb =
    restoration.attemptedAction === "block"
      ? gt("block", { $context: "silan her restore banner verb" })
      : restoration.attemptedAction === "retract"
        ? gt("retract", { $context: "silan her restore banner verb" })
        : gt("remove", { $context: "silan her restore banner verb" });

  const body = gt(
    "{when}: a model tried to {action} “{summary}”. Because you did not ask to forget it, the system restored it automatically.",
    {
      when: whenLabel,
      action: actionVerb,
      summary: restoration.memorySummary,
      $context: "silan her restore banner body",
    },
  );

  return (
    <div data-silan-her-host-note="" data-restoration-id={restoration.restorationId} role="status">
      <div className="min-w-0 flex-1">
        <div className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
          <span
            aria-hidden="true"
            className="inline-block size-1.5 shrink-0 rounded-full bg-silan-ochre"
          />
          <span>{title}</span>
        </div>
        <p className="mt-0.75 text-xs leading-4.75 text-muted-foreground">{body}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          type="button"
          variant="primary-text"
          size="compact"
          onClick={() => onInspectMemory(restoration.memoryId)}
        >
          <T context="silan her restore banner action">View memory</T>
        </Button>
        {canAcknowledge ? (
          <Button
            type="button"
            variant="ghost-muted"
            size="compact"
            disabled={acknowledging}
            onClick={() => onAcknowledge(restoration.restorationId)}
          >
            <T context="silan her restore banner action">Got it</T>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function SilanHerConsolidationTab({
  explicitEnvironmentId,
  llmEnabled,
  dailyUsage,
  batches,
  restorations,
  spacesById,
  globalLabel,
  isInitialLoading,
  isInitialError,
  hasMore,
  loadingMore,
  canRun,
  canUndo,
  canAcknowledge,
  busyKey,
  expandedBatchIds,
  undoConflictByBatch,
  onToggleBatchExpanded,
  onRunNow,
  onRequestUndo,
  onInspectMemory,
  onAcknowledgeRestoration,
  onJumpToReview,
  onLoadMore,
  onRetry,
}: {
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly llmEnabled: boolean;
  readonly dailyUsage: SilanMemoryConsolidationDailyUsage | null;
  readonly batches: ReadonlyArray<ProjectedConsolidationBatch>;
  readonly restorations: ProjectedMemoryRestorations;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
  readonly globalLabel: string;
  readonly isInitialLoading: boolean;
  readonly isInitialError: boolean;
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly canRun: boolean;
  readonly canUndo: boolean;
  readonly canAcknowledge: boolean;
  readonly busyKey: string | null;
  readonly expandedBatchIds: ReadonlySet<SilanMemoryConsolidationBatchId>;
  readonly undoConflictByBatch: ReadonlyMap<
    SilanMemoryConsolidationBatchId,
    ReadonlyArray<UndoConflictMemoryItem>
  >;
  readonly onToggleBatchExpanded: (batchId: SilanMemoryConsolidationBatchId) => void;
  readonly onRunNow: () => void;
  readonly onRequestUndo: (projected: ProjectedConsolidationBatch) => void;
  readonly onInspectMemory: (memoryId: SilanMemoryId) => void;
  readonly onAcknowledgeRestoration: (restorationId: SilanMemoryRestorationId) => void;
  readonly onJumpToReview: () => void;
  readonly onLoadMore: () => void;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  const [ackedOpen, setAckedOpen] = useState(false);
  const settingsSearch = silanSettingsSearch(explicitEnvironmentId);

  const formatOperationDetail = (op: SilanMemoryConsolidationOperation): string => {
    switch (op.op) {
      case "merge":
        return gt("Merged {count} memories into “{summary}”", {
          count: op.sourceIds.length,
          summary: op.mergedSummary,
          $context: "silan her consolidation op",
        });
      case "rewrite":
        return gt("Rewrote to “{summary}”", {
          summary: op.summary,
          $context: "silan her consolidation op",
        });
      case "dedupe":
        return gt("Kept “{summary}” and removed {count} exact duplicates", {
          summary: op.body.slice(0, 72),
          count: op.supersededIds.length,
          $context: "silan her consolidation op",
        });
      case "proposeRetire":
        return gt("Proposed retiring entry → review ({reason})", {
          reason: op.reason,
          $context: "silan her consolidation op",
        });
      case "flagConflict":
        return gt("Flagged conflict → review ({reason})", {
          reason: op.reason,
          $context: "silan her consolidation op",
        });
      case "pauseExpired":
        return gt("Paused expired memory entry", {
          $context: "silan her consolidation op",
        });
      case "syncFts":
        return gt("Synced search index ({repaired} updated, {removed} cleaned)", {
          repaired: op.repairedCount,
          removed: op.removedCount,
          $context: "silan her consolidation op",
        });
    }
  };

  const formatOperationTag = (op: SilanMemoryConsolidationOperation["op"]): string => {
    switch (op) {
      case "merge":
        return gt("Merge", { $context: "silan her consolidation op tag" });
      case "rewrite":
        return gt("Revise", { $context: "silan her consolidation op tag" });
      case "dedupe":
        return gt("Dedupe", { $context: "silan her consolidation op tag" });
      case "proposeRetire":
        return gt("Retire", { $context: "silan her consolidation op tag" });
      case "flagConflict":
        return gt("Conflict", { $context: "silan her consolidation op tag" });
      case "pauseExpired":
        return gt("Expired", { $context: "silan her consolidation op tag" });
      case "syncFts":
        return gt("Index", { $context: "silan her consolidation op tag" });
    }
  };

  if (isInitialLoading) {
    return (
      <div
        className="flex flex-col gap-3.5 py-2"
        aria-busy="true"
        data-silan-her-consolidation-loading=""
      >
        <div className="text-xs text-muted-foreground">
          <T context="silan her consolidation loading">Loading organize history…</T>
        </div>
        <div className="flex flex-col gap-1.75 py-2">
          <div data-silan-her-static-bar="" className="w-[70%]" />
          <div data-silan-her-static-bar="sm" className="w-[36%]" />
        </div>
        <div className="flex flex-col gap-1.75 py-2">
          <div data-silan-her-static-bar="" className="w-[82%]" />
          <div data-silan-her-static-bar="sm" className="w-[42%]" />
        </div>
      </div>
    );
  }

  if (isInitialError) {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-silan-mist px-4 py-3.5"
      >
        <div>
          <div className="text-sm font-medium text-destructive-foreground">
            <T context="silan her consolidation error">Could not load organize history</T>
          </div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            <T context="silan her consolidation error">
              Check the connection to this computer and retry.
            </T>
          </div>
        </div>
        <Button type="button" variant="secondary" size="compact" onClick={onRetry}>
          <T>Retry</T>
        </Button>
      </div>
    );
  }

  return (
    <div data-silan-her-tidy-tab="" className="flex flex-col gap-6">
      {/* Unacknowledged host-restored memories */}
      {restorations.unacknowledged.length > 0 ? (
        <div className="flex flex-col gap-2.5">
          {restorations.unacknowledged.map((restoration) => (
            <SilanHerRestoreBanner
              key={restoration.restorationId}
              restoration={restoration}
              unacknowledgedCount={1}
              canAcknowledge={canAcknowledge}
              acknowledging={busyKey === `ack:${restoration.restorationId}`}
              onInspectMemory={onInspectMemory}
              onAcknowledge={onAcknowledgeRestoration}
            />
          ))}
        </div>
      ) : null}

      {/* Mode & today's budget status strip */}
      <div
        data-silan-her-consolidation-status=""
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-silan-mist px-4 py-3"
      >
        <div className="min-w-0 flex-1">
          {llmEnabled ? (
            <>
              <div className="text-xs font-medium text-foreground">
                <T context="silan her consolidation mode">
                  Model organization is on (within daily limit)
                </T>
              </div>
              {dailyUsage ? (
                <div className="mt-0.75 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                  <span>
                    {gt(
                      "Today · {calls} / {maxCalls} calls · {tokens} / {maxTokens} tokens · ${cost} / ${maxCost}",
                      {
                        calls: dailyUsage.calls,
                        maxCalls: dailyUsage.maxCalls,
                        tokens: dailyUsage.tokens.toLocaleString(),
                        maxTokens: dailyUsage.maxTokens.toLocaleString(),
                        cost: dailyUsage.costUsd.toFixed(3),
                        maxCost: dailyUsage.maxCostUsd.toFixed(2),
                        $context: "silan her consolidation budget",
                      },
                    )}
                  </span>
                  {dailyUsage.budgetExceeded ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-medium text-silan-ochre-foreground">
                        <T context="silan her consolidation budget">Daily limit reached</T>
                      </span>
                    </>
                  ) : null}
                  <span aria-hidden="true">·</span>
                  <InlineButton
                    tone="default"
                    render={
                      <Link
                        to="/settings/silan-model"
                        search={settingsSearch}
                        hash="silan-memory-consolidation"
                      />
                    }
                  >
                    <T context="silan her consolidation settings link">Settings</T>
                  </InlineButton>
                </div>
              ) : null}
            </>
          ) : (
            <>
              <div className="text-xs font-medium text-foreground">
                <T context="silan her consolidation mode">
                  Local checks only (model organization off)
                </T>
              </div>
              <p className="mt-0.75 text-xs leading-4.75 text-muted-foreground">
                <T context="silan her consolidation mode">
                  Removes duplicates, pauses expired rules, and syncs the index.
                </T>{" "}
                <InlineButton
                  tone="default"
                  render={
                    <Link
                      to="/settings/silan-model"
                      search={settingsSearch}
                      hash="silan-memory-consolidation"
                    />
                  }
                >
                  <T context="silan her consolidation settings link">
                    Enable model organization in Settings
                  </T>
                </InlineButton>
              </p>
            </>
          )}
        </div>
        {canRun ? (
          <Button
            type="button"
            variant="secondary"
            size="compact"
            disabled={busyKey !== null}
            onClick={onRunNow}
          >
            {busyKey === "consolidate" ? (
              <T context="silan her consolidation trigger">Organizing…</T>
            ) : (
              <T context="silan her consolidation trigger">Organize now</T>
            )}
          </Button>
        ) : null}
      </div>

      {/* Consolidation batches */}
      <section>
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-xs font-medium text-muted-foreground">
            <T context="silan her consolidation heading">Organize history (undoable per pass)</T>
          </h2>
        </div>

        {batches.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-10 text-center">
            <p className="text-sm text-muted-foreground">
              <T context="silan her consolidation empty">No organization runs recorded yet.</T>
            </p>
          </div>
        ) : (
          <>
            <div data-silan-her-batch-list="" className="flex flex-col gap-2.5">
              {batches.map((projected) => {
                const { batch } = projected;
                const expanded = expandedBatchIds.has(batch.batchId);
                const conflicts = undoConflictByBatch.get(batch.batchId);
                const triggerLabel =
                  batch.trigger === "manual"
                    ? gt("Manual", { $context: "silan her consolidation trigger kind" })
                    : gt("Idle", { $context: "silan her consolidation trigger kind" });
                const modeLabel =
                  batch.mode === "llm"
                    ? gt("Model organization", { $context: "silan her consolidation mode kind" })
                    : gt("Local check", { $context: "silan her consolidation mode kind" });
                const scopeLabel =
                  batch.scope?.kind === "space"
                    ? (spacesById.get(batch.scope.spaceId)?.title ?? null)
                    : batch.scope?.kind === "global"
                      ? globalLabel
                      : null;
                const totalTokens = batch.inputTokens + batch.outputTokens;
                const summaryText = formatConsolidationBatchSummary(projected, gt);

                return (
                  <div
                    key={batch.batchId}
                    data-silan-her-batch-item=""
                    data-batch-id={batch.batchId}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium text-foreground">{summaryText}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.25 text-xs text-muted-foreground tabular-nums">
                          <span>{formatShortSilanMonthDay(batch.createdAt)}</span>
                          <span aria-hidden="true">·</span>
                          <span>{triggerLabel}</span>
                          <span aria-hidden="true">·</span>
                          <span>{modeLabel}</span>
                          {scopeLabel ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{scopeLabel}</span>
                            </>
                          ) : null}
                          {batch.mode === "llm" && totalTokens > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>
                                {gt("{tokens} tokens · ${cost}", {
                                  tokens: totalTokens.toLocaleString(),
                                  cost: batch.costUsd.toFixed(4),
                                  $context: "silan her consolidation batch usage",
                                })}
                              </span>
                            </>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {projected.hasDetails ? (
                          <Button
                            type="button"
                            variant="ghost-muted"
                            size="compact"
                            aria-expanded={expanded}
                            onClick={() => onToggleBatchExpanded(batch.batchId)}
                          >
                            {expanded ? (
                              <T context="silan her consolidation details">Hide details</T>
                            ) : (
                              <T context="silan her consolidation details">Details</T>
                            )}
                          </Button>
                        ) : null}
                        {projected.canUndo && canUndo ? (
                          <Button
                            type="button"
                            variant="secondary"
                            size="compact"
                            disabled={busyKey !== null}
                            onClick={() => onRequestUndo(projected)}
                          >
                            <T context="silan her consolidation undo">Undo</T>
                          </Button>
                        ) : null}
                      </div>
                    </div>

                    {conflicts && conflicts.length > 0 ? (
                      <div data-silan-her-undo-conflict="" role="alert">
                        <div className="text-xs font-medium text-destructive-foreground">
                          <T context="silan her undo conflict">
                            Cannot undo automatically. These memories changed after this batch:
                          </T>
                        </div>
                        <ul className="mt-1 flex flex-col gap-0.5 text-xs text-foreground">
                          {conflicts.map((item) => (
                            <li key={item.memoryId} className="flex items-center gap-1.5">
                              <span aria-hidden="true">·</span>
                              {item.inCurrentList ? (
                                <InlineButton
                                  tone="default"
                                  onClick={() => onInspectMemory(item.memoryId)}
                                >
                                  {item.label}
                                </InlineButton>
                              ) : (
                                <span className="break-words">{item.label}</span>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}

                    {projected.hasDetails ? (
                      <div data-silan-her-batch-collapse="" data-open={expanded ? "true" : "false"}>
                        <div inert={!expanded}>
                          <div className="mt-3 flex flex-col gap-2 border-t border-border pt-2.5">
                            {batch.operations.map((op) => (
                              <div
                                key={formatOperationKey(batch.batchId, op)}
                                className="flex items-baseline gap-2 text-xs leading-4.75 text-muted-foreground"
                              >
                                <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                                  {formatOperationTag(op.op)}
                                </span>
                                <span className="min-w-0 flex-1 break-words">
                                  {formatOperationDetail(op)}
                                  {op.op === "flagConflict" || op.op === "proposeRetire" ? (
                                    <>
                                      {" "}
                                      <InlineButton tone="default" onClick={onJumpToReview}>
                                        <T context="silan her consolidation op">Open review</T>
                                      </InlineButton>
                                    </>
                                  ) : null}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {hasMore ? (
              <div className="mt-4 flex justify-center">
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  disabled={loadingMore}
                  onClick={onLoadMore}
                >
                  {loadingMore ? (
                    <T context="silan her load more">Loading…</T>
                  ) : (
                    <T context="silan her load more">Load more</T>
                  )}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </section>

      {/* Acknowledged restorations audit disclosure */}
      {restorations.acknowledged.length > 0 ? (
        <section>
          <button
            type="button"
            aria-expanded={ackedOpen}
            onClick={() => setAckedOpen((prev) => !prev)}
            className="inline-flex cursor-pointer items-center gap-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors duration-(--silan-dur-press,120ms) hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ChevronRightIcon
              className={cn(
                "size-3.5 shrink-0 transition-transform duration-(--silan-dur-enter,150ms) ease-(--silan-ease-out)",
                ackedOpen && "rotate-90",
              )}
              aria-hidden="true"
            />
            <span className="tabular-nums">
              {gt("Acknowledged restorations ({count})", {
                count: restorations.acknowledged.length,
                $context: "silan her acknowledged restorations heading",
              })}
            </span>
          </button>
          <div data-silan-her-batch-collapse="" data-open={ackedOpen ? "true" : "false"}>
            <div inert={!ackedOpen}>
              <ul className="mt-2 flex flex-col rounded-xl bg-silan-mist px-3 py-1.5">
                {restorations.acknowledged.map((item, idx) => (
                  <li
                    key={item.restorationId}
                    className={cn(
                      "flex items-center justify-between gap-2.5 py-2",
                      idx > 0 && "border-t border-border",
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-foreground">
                        {item.memorySummary}
                      </div>
                      <div className="text-xs text-muted-foreground tabular-nums">
                        {formatShortSilanMonthDay(item.createdAt)}
                        {" · "}
                        {item.reason}
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="primary-text"
                      size="compact"
                      onClick={() => onInspectMemory(item.memoryId)}
                    >
                      <T context="silan her restore banner action">View memory</T>
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      ) : null}
    </div>
  );
}
