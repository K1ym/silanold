import silanIconSmallUrl from "../../../../../assets/silan/icon/silan-icon-small.svg?url";
import silanFlowerSvgRaw from "../../../../../assets/silan/symbol/silan-flower.svg?raw";
import silanQuarterSvgRaw from "../../../../../assets/silan/symbol/silan-quarter.svg?raw";
import silanWordmarkSvgRaw from "../../../../../assets/silan/wordmark/silan-wordmark.svg?raw";
import { cn } from "../../lib/utils";

export { silanIconSmallUrl };

function extractSvgPaths(svgRaw: string): ReadonlyArray<string> {
  const paths: string[] = [];
  for (const match of svgRaw.matchAll(/<path\b[^>]*\bd="([^"]+)"/g)) {
    const d = match[1];
    if (d) paths.push(d);
  }
  return paths;
}

function extractSvgViewBox(svgRaw: string, fallback: string): string {
  const match = /\bviewBox="([^"]+)"/.exec(svgRaw);
  return match?.[1] ?? fallback;
}

const WORDMARK_PATHS = extractSvgPaths(silanWordmarkSvgRaw);
const WORDMARK_VIEWBOX = extractSvgViewBox(silanWordmarkSvgRaw, "-1.2 -114 258.12 129.6");
const WORDMARK_ASPECT = 258.12 / 129.6;

const FLOWER_PATHS = extractSvgPaths(silanFlowerSvgRaw);
export const SILAN_QUARTER_PATH = extractSvgPaths(silanQuarterSvgRaw)[0] ?? "";

/** Single saturated cobalt rounded-square brand mark (used once per screen at sidebar top-left). */
export function SilanBrandMark({ className }: { readonly className?: string }) {
  return (
    <span
      data-silan-brand-mark=""
      aria-hidden="true"
      className={cn(
        "inline-flex size-4.5 shrink-0 items-end justify-end overflow-hidden rounded-sm bg-(--silan-cobalt) text-(--silan-white) select-none",
        className,
      )}
    >
      <svg viewBox="-1 -1 1 1" className="size-3.75">
        <path d={SILAN_QUARTER_PATH} fill="currentColor" />
      </svg>
    </span>
  );
}

/** Monochrome currentColor outline Quarter Forget-Me-Not glyph for Memory surfaces and triggers. */
export function SilanQuarterGlyph({
  size = 15,
  className,
}: {
  readonly size?: number;
  readonly className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      data-silan-quarter-glyph=""
      className={cn("shrink-0 select-none", className)}
    >
      <rect
        x="2.75"
        y="2.75"
        width="18.5"
        height="18.5"
        rx="4.5"
        stroke="currentColor"
        strokeWidth={1.6}
      />
      <path
        d="M21.2 9.4c-2.6-.3-4.9 1.3-5.8 3.6-1.2-1.8-3.5-2.6-5.6-1.7-.9.4-1.6 1.1-2 2 .9 2.1 2.9 3.5 5.2 3.5-.8 1.5-.8 3.1-.3 4.4"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="16.4" cy="7.6" r="1.35" fill="currentColor" />
    </svg>
  );
}

export function SilanWordmark({
  height = 20,
  className,
  ariaHidden = false,
}: {
  readonly height?: number;
  readonly className?: string;
  readonly ariaHidden?: boolean;
}) {
  const width = Math.round(height * WORDMARK_ASPECT * 10) / 10;
  return (
    <svg
      width={width}
      height={height}
      viewBox={WORDMARK_VIEWBOX}
      {...(ariaHidden
        ? { "aria-hidden": true }
        : {
            "aria-label": "Silan",
            role: "img" as const,
          })}
      className={cn("shrink-0 select-none", className)}
    >
      <g fill="currentColor">
        {WORDMARK_PATHS.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
    </svg>
  );
}

/** Static white forget-me-not centered on the top-right corner so one quarter shows. */
export function SilanCoverFlower({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="-1 -1 2 2"
      aria-hidden="true"
      className={cn("pointer-events-none select-none", className)}
    >
      <g fill="currentColor">
        {FLOWER_PATHS.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
    </svg>
  );
}

/** Outlined quarter forget-me-not at the top-right corner of the setup spine. */
export function SilanSpineFlower({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="-1 -1 2 2"
      aria-hidden="true"
      className={cn("pointer-events-none overflow-visible select-none", className)}
    >
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth={1.1}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {FLOWER_PATHS.map((d) => (
          <path key={d} d={d} vectorEffect="non-scaling-stroke" />
        ))}
      </g>
    </svg>
  );
}
