import { useId } from "react";

import { cn } from "~/lib/utils";
import {
  buildSmoothAreaSvgPath,
  computeChurnRatio,
  computeParetoFrontierSeries,
  type SilanFrontierSeriesInput,
} from "./silanViz.logic";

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

interface SilanEffortFrontierPlotProps {
  readonly series: ReadonlyArray<SilanFrontierSeriesInput>;
  readonly recommendedZoneLabel?: string | undefined;
  readonly fastAxisLabel?: string | undefined;
  readonly balancedAxisLabel?: string | undefined;
  readonly deepAxisLabel?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly className?: string | undefined;
}

export function SilanEffortFrontierPlot({
  series,
  recommendedZoneLabel,
  fastAxisLabel = "~0.7s",
  balancedAxisLabel = "~1.9s",
  deepAxisLabel = "~3.6s",
  ariaLabel,
  className,
}: SilanEffortFrontierPlotProps) {
  const computed = computeParetoFrontierSeries(series, {
    minLatency: 0.4,
    maxLatency: 4.0,
    minScore: 60,
    maxScore: 95,
    left: 48,
    right: 594,
    top: 18,
    bottom: 146,
  });

  if (computed.length === 0) return null;

  return (
    <svg
      viewBox="0 0 620 168"
      width="100%"
      height="168"
      role="img"
      aria-label={ariaLabel}
      className={cn("block tabular-nums", className)}
    >
      <rect
        x="188"
        y="22"
        width="162"
        height="122"
        rx="8"
        className="text-primary/10"
        fill="currentColor"
      />
      {recommendedZoneLabel ? (
        <text x="269" y="138" textAnchor="middle" fontSize="10" fill="var(--silan-action)">
          {recommendedZoneLabel}
        </text>
      ) : null}

      <line x1="44" y1="30" x2="596" y2="30" stroke="var(--border)" strokeDasharray="3 3" />
      <line x1="44" y1="88" x2="596" y2="88" stroke="var(--border)" strokeDasharray="3 3" />
      <line x1="44" y1="146" x2="596" y2="146" stroke="var(--border)" />

      <text x="8" y="34" fontSize="10" fill="var(--muted-foreground)" className="font-mono">
        92
      </text>
      <text x="8" y="92" fontSize="10" fill="var(--muted-foreground)" className="font-mono">
        77
      </text>
      <text x="8" y="149" fontSize="10" fill="var(--muted-foreground)" className="font-mono">
        62
      </text>

      <text x="94" y="162" textAnchor="middle" fontSize="10" fill="var(--muted-foreground)">
        {fastAxisLabel}
      </text>
      <text x="276" y="162" textAnchor="middle" fontSize="10" fill="var(--muted-foreground)">
        {balancedAxisLabel}
      </text>
      <text x="534" y="162" textAnchor="middle" fontSize="10" fill="var(--muted-foreground)">
        {deepAxisLabel}
      </text>

      {computed.map((item) => (
        <g key={item.id}>
          <path
            d={item.pathD}
            fill="none"
            stroke={item.strokeColor}
            strokeWidth="1.8"
            strokeDasharray={item.dashed ? "4 2.5" : undefined}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {item.coords.map((coord, idx) => (
            <circle
              key={`${item.id}-${String(idx)}`}
              cx={coord.x}
              cy={coord.y}
              r={coord.active ? 5 : 2.4}
              fill={coord.active ? "var(--silan-paper)" : item.strokeColor}
              stroke={coord.active ? item.strokeColor : "none"}
              strokeWidth={coord.active ? 2.3 : 0}
            />
          ))}
          <text
            x={item.labelX}
            y={item.labelY}
            textAnchor={item.labelAnchor}
            fontSize="10.5"
            fill="var(--foreground)"
            fontWeight="500"
          >
            {item.label} · {item.activePoint.tierLabel} ({item.activePoint.qualityScore})
          </text>
        </g>
      ))}
    </svg>
  );
}
