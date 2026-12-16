import { useId } from "react";

import { cn } from "~/lib/utils";
import { buildSmoothAreaSvgPath, computeChurnRatio } from "./silanViz.logic";

interface SilanChurnSparkProps {
  readonly additions: number;
  readonly deletions: number;
  readonly showNumbers?: boolean | undefined;
  readonly showBar?: boolean | undefined;
  readonly inboxBarAttr?: boolean | undefined;
  readonly className?: string | undefined;
}

export function SilanChurnSpark({
  additions,
  deletions,
  showNumbers = true,
  showBar = true,
  inboxBarAttr = false,
  className,
}: SilanChurnSparkProps) {
  const { addPercent, delPercent } = computeChurnRatio(additions, deletions);
  return (
    <span
      className={cn("inline-flex items-center gap-1.5 font-mono text-xs tabular-nums", className)}
    >
      {showNumbers ? (
        <>
          <span className="text-silan-ok-foreground">+{Math.max(0, additions)}</span>
          <span className="text-silan-danger">−{Math.max(0, deletions)}</span>
        </>
      ) : null}
      {showBar && additions + deletions > 0 ? (
        <span
          aria-hidden="true"
          data-silan-micro-diff-bar=""
          data-silan-inb-diff-bar={inboxBarAttr ? "" : undefined}
          className="inline-flex h-1 w-8 overflow-hidden rounded-xs bg-silan-row-on"
        >
          <span style={{ width: `${addPercent}%` }} className="bg-silan-ok" />
          <span style={{ width: `${delPercent}%` }} className="bg-silan-danger" />
        </span>
      ) : null}
    </span>
  );
}

interface SilanAreaSparkProps {
  readonly values: ReadonlyArray<number>;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly ariaLabel?: string | undefined;
  readonly className?: string | undefined;
}

export function SilanAreaSpark({
  values,
  width = 104,
  height = 30,
  ariaLabel,
  className,
}: SilanAreaSparkProps) {
  const gradId = useId();
  const geom = buildSmoothAreaSvgPath(values, width, height, 4);

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      role={ariaLabel ? "img" : undefined}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
      className={cn("block shrink-0", className)}
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--silan-action)" stopOpacity="0.22" />
          <stop offset="100%" stopColor="var(--silan-action)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={geom.areaPath} fill={`url(#${gradId})`} />
      <path
        d={geom.linePath}
        fill="none"
        stroke="var(--silan-action)"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      <circle cx={geom.endX} cy={geom.endY} r="2.4" fill="var(--silan-action)" />
    </svg>
  );
}
