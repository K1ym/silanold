import { T, useGT } from "gt-react";

import { SilanProportionalStrip } from "../viz";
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

  const remainingPercent = Math.max(
    0,
    100 -
      breakdown.systemWidthPercent -
      breakdown.anchorWidthPercent -
      breakdown.historyWidthPercent,
  );

  const segments = [
    ...(breakdown.systemWidthPercent > 0
      ? [
          {
            id: "system",
            label: gt("Settings & memory"),
            weight: breakdown.systemWidthPercent,
            tone: "neutral" as const,
          },
        ]
      : []),
    ...(breakdown.anchorWidthPercent > 0
      ? [
          {
            id: "anchor",
            label: gt("Active branch notes"),
            weight: breakdown.anchorWidthPercent,
            tone: "ok" as const,
          },
        ]
      : []),
    ...(breakdown.historyWidthPercent > 0
      ? [
          {
            id: "history",
            label: gt("Messages in this topic"),
            weight: breakdown.historyWidthPercent,
            tone: "cobalt" as const,
          },
        ]
      : []),
    ...(remainingPercent > 0
      ? [
          {
            id: "free",
            label: gt("Available room"),
            weight: remainingPercent,
            tone: "subtle" as const,
          },
        ]
      : []),
  ];

  return (
    <div
      data-testid="topic-context-window-scale"
      className="mx-2 my-1 flex flex-col gap-3 rounded-xl bg-silan-mist p-3"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <div className="text-xs text-muted-foreground">
            <T>Context used in this topic</T>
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
            {gt("Auto-organize at {pct}%", { pct: breakdown.compressionThresholdPercent })}
          </span>
          <span className="w-px flex-1 border-l border-dashed border-muted-foreground/70" />
        </div>

        <SilanProportionalStrip
          segments={segments}
          height="compact"
          ariaLabel={gt("Topic context usage breakdown")}
        />
      </div>

      <div className="grid grid-cols-1 gap-1.5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-muted-foreground whitespace-nowrap">
            <span className="size-2 shrink-0 rounded-xs bg-foreground/80" />
            <span>
              <T>Settings & memory</T>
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
              <T>Active tasks & branches (kept safe)</T>
            </span>
          </span>
          <span data-silan-mono="" className="text-2xs text-foreground tabular-nums">
            {formatContextTokenCount(breakdown.ledgerAnchorTokens)}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-muted-foreground whitespace-nowrap">
            <span className="size-2 shrink-0 rounded-xs bg-silan-action" />
            <span>
              <T>Messages & file previews</T>
            </span>
          </span>
          <span data-silan-mono="" className="text-2xs text-foreground tabular-nums">
            {formatContextTokenCount(breakdown.historyAndPatchesTokens)}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-1.5">
          <span className="inline-flex items-center gap-1.5 text-muted-foreground whitespace-nowrap">
            <span className="size-2 shrink-0 rounded-xs bg-silan-row-on" />
            <span>
              <T>Available room</T>
            </span>
          </span>
          <span data-silan-mono="" className="text-2xs text-muted-foreground tabular-nums">
            {formatContextTokenCount(breakdown.remainingTokens)}
          </span>
        </div>
      </div>
    </div>
  );
}
