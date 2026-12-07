import { cn } from "~/lib/utils";
import { computeDeltaVector } from "./silanViz.logic";

interface SilanDeltaRangeRow {
  readonly id: string;
  readonly label: string;
  readonly fromRatio: number;
  readonly toRatio: number;
  readonly fromLabel: string;
  readonly toLabel: string;
  readonly deltaLabel?: string | undefined;
  readonly positive?: boolean | undefined;
  readonly caption?: string | undefined;
}

interface SilanDeltaRangePlotProps {
  readonly rows: ReadonlyArray<SilanDeltaRangeRow>;
  readonly className?: string | undefined;
}

export function SilanDeltaRangePlot({ rows, className }: SilanDeltaRangePlotProps) {
  if (rows.length === 0) return null;

  return (
    <div className={cn("flex flex-col gap-2 tabular-nums", className)}>
      {rows.map((row) => {
        const vec = computeDeltaVector(row.fromRatio, row.toRatio, 260, 12);
        const isGood = row.positive !== false;
        const activeColor = isGood ? "var(--foreground)" : "var(--color-silan-danger)";
        const endDotColor = isGood ? "var(--color-silan-ok)" : "var(--color-silan-danger)";

        return (
          <div key={row.id} className="flex flex-col gap-0.5">
            <div className="grid grid-cols-[minmax(96px,136px)_1fr_auto] items-center gap-3 text-xs">
              <span className="truncate text-muted-foreground">{row.label}</span>

              <svg
                viewBox="0 0 260 20"
                width="100%"
                height="20"
                aria-label={`${row.label}: ${row.fromLabel} → ${row.toLabel}`}
                className="block"
              >
                <line
                  x1="10"
                  y1="10"
                  x2="250"
                  y2="10"
                  stroke="var(--color-silan-row-on)"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
                <line
                  x1={vec.minX}
                  y1="10"
                  x2={vec.maxX}
                  y2="10"
                  stroke={activeColor}
                  strokeWidth="2"
                />
                <circle
                  cx={vec.x1}
                  cy="10"
                  r="3.3"
                  fill="var(--silan-paper)"
                  stroke="var(--muted-foreground)"
                  strokeWidth="1.5"
                />
                {vec.direction === "up" ? (
                  <polygon
                    points={`${vec.x2 - 8},6.6 ${vec.x2 - 2.5},10 ${vec.x2 - 8},13.4`}
                    fill={activeColor}
                  />
                ) : vec.direction === "down" ? (
                  <polygon
                    points={`${vec.x2 + 8},6.6 ${vec.x2 + 2.5},10 ${vec.x2 + 8},13.4`}
                    fill={activeColor}
                  />
                ) : null}
                <circle cx={vec.x2} cy="10" r="3.6" fill={endDotColor} />
              </svg>

              <span className="font-mono text-xs whitespace-nowrap">
                <span className="text-muted-foreground/80">{row.fromLabel}</span>
                <span className="mx-1 text-muted-foreground/60">→</span>
                <span className="text-foreground">{row.toLabel}</span>
                {row.deltaLabel ? (
                  <span className={cn("ml-1.5", isGood ? "text-silan-ok" : "text-silan-danger")}>
                    {row.deltaLabel}
                  </span>
                ) : null}
              </span>
            </div>
            {row.caption ? (
              <div className="text-xs text-muted-foreground">{row.caption}</div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
