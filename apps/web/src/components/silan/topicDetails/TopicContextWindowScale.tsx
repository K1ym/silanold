import { T, useGT } from "gt-react";

import {
  formatContextTokenCount,
  type TopicContextWindowBreakdown,
} from "./topicContextAndMounts.logic";

export function TopicContextWindowScale({
  breakdown,
  modelLabel,
}: {
  readonly breakdown: TopicContextWindowBreakdown;
  readonly modelLabel?: string | null | undefined;
}) {
  const gt = useGT();

  const usedFormatted = formatContextTokenCount(breakdown.totalUsedTokens);
  const limitFormatted = formatContextTokenCount(breakdown.contextWindowLimit);
  const headline = `${usedFormatted} / ${limitFormatted} · ${breakdown.usagePercent.toFixed(1)}%`;

  return (
    <div
      data-testid="topic-context-window-scale"
      className="mx-2 my-1 flex flex-col gap-3 rounded-xl bg-silan-mist p-3"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <div className="text-xs text-muted-foreground">
            <T>Context window composition</T>
          </div>
          <div
            data-silan-settings-display=""
            className="mt-0.5 text-base leading-6 font-medium tracking-tight text-foreground tabular-nums whitespace-nowrap"
          >
            {headline}
          </div>
        </div>
        {modelLabel ? (
          <span data-silan-mono="" className="truncate text-2xs text-muted-foreground tabular-nums">
            {modelLabel}
          </span>
        ) : null}
      </div>

      <div className="relative pt-3.5">
        <div
          style={{ left: `${breakdown.compressionThresholdPercent}%` }}
          className="pointer-events-none absolute top-0 -bottom-1 z-10 flex -translate-x-1/2 flex-col items-center"
        >
          <span
            data-silan-mono=""
            className="mb-0.5 text-3xs leading-3 text-muted-foreground whitespace-nowrap"
          >
            {gt("{pct}% compact", { pct: breakdown.compressionThresholdPercent })}
          </span>
          <span className="w-px flex-1 border-l border-dashed border-muted-foreground/70" />
        </div>

        <div
          role="img"
          aria-label={gt("Four-segment context window usage scale")}
          className="flex h-1.5 w-full gap-0.5 overflow-hidden rounded-full bg-silan-rail"
        >
          <span
            style={{
              width: `${breakdown.systemWidthPercent}%`,
              minWidth: breakdown.systemAndMemoryTokens > 0 ? "4px" : "0px",
            }}
            className="h-full rounded-xs bg-foreground transition-[width] duration-200 ease-drawer"
          />
          <span
            style={{
              width: `${breakdown.anchorWidthPercent}%`,
              minWidth: breakdown.ledgerAnchorTokens > 0 ? "4px" : "0px",
            }}
            className="h-full rounded-xs bg-silan-ok transition-[width] duration-200 ease-drawer"
          />
          {breakdown.historyAndPatchesTokens > 0 ? (
            <span
              style={{
                width: `${breakdown.historyWidthPercent}%`,
                minWidth: "3px",
              }}
              className="h-full rounded-xs bg-muted-foreground transition-[width] duration-200 ease-drawer"
            />
          ) : null}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-1.5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-muted-foreground whitespace-nowrap">
            <span className="size-2 shrink-0 rounded-xs bg-foreground" />
            <span>
              <T>System & resident memory</T>
            </span>
          </span>
          <span data-silan-mono="" className="text-2xs text-foreground tabular-nums">
            {formatContextTokenCount(breakdown.systemAndMemoryTokens)}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-muted-foreground whitespace-nowrap">
            <span className="size-2 shrink-0 rounded-xs bg-silan-ok" />
            <span>
              <T>Engineering ledger anchor</T>
            </span>
          </span>
          <span
            data-silan-mono=""
            className="text-2xs text-silan-ok tabular-nums whitespace-nowrap"
          >
            {gt("{tokens} (locked)", {
              tokens: formatContextTokenCount(breakdown.ledgerAnchorTokens),
            })}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-muted-foreground whitespace-nowrap">
            <span className="size-2 shrink-0 rounded-xs bg-muted-foreground" />
            <span>
              <T>Recent conversation & patches</T>
            </span>
          </span>
          <span data-silan-mono="" className="text-2xs text-foreground tabular-nums">
            {formatContextTokenCount(breakdown.historyAndPatchesTokens)}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-muted-foreground whitespace-nowrap">
            <span className="size-2 shrink-0 rounded-xs border border-border bg-silan-rail" />
            <span>
              <T>Remaining available</T>
            </span>
          </span>
          <span data-silan-mono="" className="text-2xs text-muted-foreground tabular-nums">
            {formatContextTokenCount(breakdown.remainingTokens)}
          </span>
        </div>
      </div>

      <p className="border-t border-border/60 pt-2 text-2xs leading-4 text-muted-foreground">
        {breakdown.isAboveCompressionThreshold ? (
          <T>
            Above the 75% threshold: early conversation history compacts automatically while keeping
            the engineering ledger anchor intact.
          </T>
        ) : (
          <T>
            Past 75%, early conversation history compacts automatically while keeping the
            engineering ledger anchor intact.
          </T>
        )}
      </p>
    </div>
  );
}
