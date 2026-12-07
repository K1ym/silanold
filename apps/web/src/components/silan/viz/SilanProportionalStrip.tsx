import type { KeyboardEvent } from "react";

import { cn } from "~/lib/utils";
import {
  computeProportionalSegments,
  type SilanProportionalSegmentInput,
  type SilanVizTone,
} from "./silanViz.logic";

const STRIP_TONE_CLASSES: Record<SilanVizTone, string> = {
  neutral: "bg-foreground/82 text-background",
  subtle: "bg-silan-row-on text-foreground",
  cobalt: "bg-silan-action text-silan-action-foreground",
  ochre: "bg-silan-ochre text-white",
  ok: "bg-silan-ok text-white",
  danger: "bg-silan-danger text-white font-medium",
};

const DOT_TONE_CLASSES: Record<SilanVizTone, string> = {
  neutral: "bg-foreground/80",
  subtle: "bg-muted-foreground/55",
  cobalt: "bg-silan-action",
  ochre: "bg-silan-ochre",
  ok: "bg-silan-ok",
  danger: "bg-silan-danger",
};

interface SilanProportionalStripProps {
  readonly segments: ReadonlyArray<SilanProportionalSegmentInput>;
  readonly selectedId?: string | null | undefined;
  readonly onSelect?: ((id: string) => void) | undefined;
  readonly height?: "compact" | "default" | "tall" | undefined;
  readonly showLegendTicks?: boolean | undefined;
  readonly ariaLabel?: string | undefined;
  readonly className?: string | undefined;
}

export function SilanProportionalStrip({
  segments,
  selectedId,
  onSelect,
  height = "default",
  showLegendTicks = false,
  ariaLabel,
  className,
}: SilanProportionalStripProps) {
  const computed = computeProportionalSegments(segments);
  if (computed.length === 0) return null;

  const interactive = typeof onSelect === "function";
  const barHeightClass =
    height === "compact"
      ? "h-2 rounded-sm"
      : height === "tall"
        ? "h-6 rounded-md"
        : "h-4 rounded-sm";

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!onSelect) return;
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const nextIdx = (index + delta + computed.length) % computed.length;
    const next = computed[nextIdx];
    if (next) {
      onSelect(next.id);
      const container = event.currentTarget.parentElement;
      container?.querySelectorAll<HTMLButtonElement>("[data-silan-strip-seg]")[nextIdx]?.focus();
    }
  };

  return (
    <div className={cn("flex flex-col gap-1.5 tabular-nums", className)}>
      <div
        role={interactive ? "group" : "img"}
        aria-label={ariaLabel}
        className={cn("flex w-full items-stretch gap-0.5 overflow-hidden", barHeightClass)}
      >
        {computed.map((segment, index) => {
          const tone = segment.tone ?? (index % 2 === 0 ? "subtle" : "neutral");
          const isSelected = selectedId != null && segment.id === selectedId;
          const titleText = segment.meta ? `${segment.label} · ${segment.meta}` : segment.label;
          const style = { flex: `${segment.flexPercent.toFixed(1)} 1 0%` };

          if (!interactive) {
            return (
              <span
                key={segment.id}
                style={style}
                aria-label={titleText}
                className={cn("block min-w-1.5 rounded-xs", STRIP_TONE_CLASSES[tone])}
              />
            );
          }

          return (
            <button
              key={segment.id}
              type="button"
              data-silan-strip-seg=""
              style={style}
              aria-label={titleText}
              aria-pressed={isSelected}
              onClick={() => onSelect(segment.id)}
              onKeyDown={(e) => handleKeyDown(e, index)}
              className={cn(
                "flex min-w-3.5 cursor-pointer items-center justify-between gap-1 overflow-hidden rounded-sm text-2xs whitespace-nowrap transition-opacity duration-(--silan-dur-press,120ms) ease-(--silan-ease-out) hover:opacity-90",
                segment.labelDensity === "hidden" ? "px-0.5" : "px-2",
                STRIP_TONE_CLASSES[tone],
                isSelected && "ring-1 ring-inset ring-foreground",
              )}
            >
              {height === "tall" && segment.labelDensity === "full" ? (
                <>
                  <span className="truncate">{segment.shortLabel ?? segment.label}</span>
                  {segment.meta ? (
                    <span className="font-mono opacity-85">{segment.meta}</span>
                  ) : null}
                </>
              ) : height === "tall" && segment.labelDensity === "meta-only" && segment.meta ? (
                <span className="mx-auto font-mono opacity-90">{segment.meta}</span>
              ) : null}
            </button>
          );
        })}
      </div>

      {showLegendTicks ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {computed.map((segment, index) => {
            const tone = segment.tone ?? (index % 2 === 0 ? "subtle" : "neutral");
            const isSelected = selectedId != null && segment.id === selectedId;
            const content = (
              <>
                <span className={cn("size-1.5 shrink-0 rounded-full", DOT_TONE_CLASSES[tone])} />
                <span className={cn(isSelected && "font-medium text-foreground")}>
                  {segment.shortLabel ?? segment.label}
                </span>
                {segment.meta ? (
                  <span className="font-mono text-muted-foreground/80">{segment.meta}</span>
                ) : null}
              </>
            );

            return interactive ? (
              <button
                key={segment.id}
                type="button"
                onClick={() => onSelect(segment.id)}
                className="inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-foreground"
              >
                {content}
              </button>
            ) : (
              <span key={segment.id} className="inline-flex items-center gap-1">
                {content}
              </span>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
