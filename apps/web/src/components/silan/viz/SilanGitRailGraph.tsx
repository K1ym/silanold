import { cn } from "~/lib/utils";

interface SilanLinearCommitNode {
  readonly id: string;
  readonly label: string;
  readonly status?: "base" | "commit" | "head" | "target" | undefined;
  readonly tone?: "neutral" | "cobalt" | "ochre" | "ok" | undefined;
}

interface SilanLinearCommitRailProps {
  readonly nodes: ReadonlyArray<SilanLinearCommitNode>;
  readonly trailingDashed?: boolean | undefined;
  readonly ariaLabel?: string | undefined;
  readonly className?: string | undefined;
}

const NODE_STROKE: Record<NonNullable<SilanLinearCommitNode["tone"]>, string> = {
  neutral: "var(--foreground)",
  cobalt: "var(--silan-action)",
  ochre: "var(--color-silan-ochre)",
  ok: "var(--color-silan-ok)",
};

export function SilanLinearCommitRail({
  nodes,
  trailingDashed = false,
  ariaLabel,
  className,
}: SilanLinearCommitRailProps) {
  if (nodes.length < 2) return null;
  const leftX = 32;
  const rightX = 588;
  const step = (rightX - leftX) / (nodes.length - 1);

  const coords = nodes.map((node, index) => ({
    node,
    x: Math.round(leftX + index * step),
  }));

  const solidEndIdx = trailingDashed ? Math.max(0, coords.length - 2) : coords.length - 1;
  const solidEndX = coords[solidEndIdx]!.x;

  return (
    <svg
      viewBox="0 0 624 36"
      width="100%"
      height="36"
      role={ariaLabel ? "img" : undefined}
      aria-label={ariaLabel}
      className={cn("block", className)}
    >
      <line
        x1={leftX}
        y1="14"
        x2={solidEndX}
        y2="14"
        stroke="var(--muted-foreground)"
        strokeWidth="1.5"
      />
      {trailingDashed && coords.length >= 2 ? (
        <line
          x1={solidEndX}
          y1="14"
          x2={rightX}
          y2="14"
          stroke="var(--muted-foreground)"
          strokeWidth="1.5"
          strokeDasharray="4 3"
        />
      ) : null}

      {coords.map(({ node, x }, idx) => {
        const toneColor = NODE_STROKE[node.tone ?? "neutral"];
        const isHead = node.status === "head";
        const isBase = node.status === "base" || node.status === "target";
        const anchor = idx === 0 ? "start" : idx === coords.length - 1 ? "end" : "middle";
        const textX =
          idx === 0 ? Math.max(4, x - 14) : idx === coords.length - 1 ? Math.min(618, x + 14) : x;

        return (
          <g key={node.id}>
            <circle
              cx={x}
              cy="14"
              r={isHead ? 5 : 4}
              fill={isBase || isHead ? "var(--silan-paper)" : toneColor}
              stroke={toneColor}
              strokeWidth={isHead ? 2 : 1.5}
            />
            {isHead ? <circle cx={x} cy="14" r="2.2" fill={toneColor} /> : null}
            <text
              x={textX}
              y="31"
              textAnchor={anchor}
              fontSize="10.5"
              fill={isHead ? toneColor : "var(--muted-foreground)"}
            >
              {node.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

interface SilanSwimlaneTrackProps {
  readonly startRatio?: number | undefined;
  readonly endRatio: number;
  readonly reworkRatio?: number | null | undefined;
  readonly reworkLabel?: string | undefined;
  readonly statusLabel: string;
  readonly tone?: "neutral" | "cobalt" | "ochre" | "ok" | "danger" | undefined;
  readonly className?: string | undefined;
}

const TRACK_COLORS: Record<NonNullable<SilanSwimlaneTrackProps["tone"]>, string> = {
  neutral: "var(--foreground)",
  cobalt: "var(--silan-action)",
  ochre: "var(--color-silan-ochre)",
  ok: "var(--color-silan-ok)",
  danger: "var(--color-silan-danger)",
};

export function SilanSwimlaneTrack({
  startRatio = 0.05,
  endRatio,
  reworkRatio,
  reworkLabel,
  statusLabel,
  tone = "ok",
  className,
}: SilanSwimlaneTrackProps) {
  const clamp = (v: number) => Math.min(1, Math.max(0.05, v));
  const xStart = Math.round(10 + clamp(startRatio) * 180);
  const xEnd = Math.round(Math.max(xStart + 14, 10 + clamp(endRatio) * 180));
  const xRework =
    reworkRatio != null && reworkRatio > startRatio && reworkRatio < endRatio
      ? Math.round(10 + clamp(reworkRatio) * 180)
      : null;
  const endColor = TRACK_COLORS[tone];

  return (
    <svg
      viewBox="0 0 316 30"
      width="100%"
      height="30"
      aria-hidden="true"
      className={cn("block", className)}
    >
      <line
        x1="10"
        y1="17"
        x2="194"
        y2="17"
        stroke="var(--color-silan-row-on)"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <line
        x1={xStart}
        y1="17"
        x2={xEnd}
        y2="17"
        stroke={tone === "cobalt" ? "var(--silan-action)" : "var(--foreground)"}
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      <circle
        cx={xStart}
        cy="17"
        r="2.8"
        fill="var(--color-silan-mist)"
        stroke="var(--muted-foreground)"
        strokeWidth="1.4"
      />
      {xRework != null ? (
        <g>
          <circle
            cx={xRework}
            cy="17"
            r="3.1"
            fill="var(--color-silan-mist)"
            stroke="var(--color-silan-ochre)"
            strokeWidth="1.6"
          />
          <path
            d={`M ${xRework} 20.2 Q ${xRework + 15} 27.5 ${Math.min(xRework + 30, xEnd - 3)} 18.5`}
            fill="none"
            stroke="var(--color-silan-ochre)"
            strokeWidth="1.25"
            strokeDasharray="2.5 2"
          />
          {reworkLabel ? (
            <text
              x={xRework - 10}
              y="10.5"
              fontSize="9.5"
              fill="var(--color-silan-ochre-foreground)"
            >
              {reworkLabel}
            </text>
          ) : null}
        </g>
      ) : null}
      <circle cx={xEnd} cy="17" r="3.6" fill={endColor} />
      <text x={xEnd + 8} y="20.5" fontSize="10.5" fill="var(--muted-foreground)">
        {statusLabel}
      </text>
    </svg>
  );
}
