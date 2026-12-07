import { computeMicroDiffBar36, type MicroDiffBarWidths } from "./workWaveMatrix.logic";

export function SilanMicroDiffBar({
  insertions,
  deletions,
  maxTotal = 0,
  widths,
}: {
  readonly insertions: number;
  readonly deletions: number;
  readonly maxTotal?: number | undefined;
  readonly widths?: MicroDiffBarWidths | undefined;
}) {
  if (insertions <= 0 && deletions <= 0 && !widths) return null;
  const resolved = widths ?? computeMicroDiffBar36(insertions, deletions, maxTotal);
  if (resolved.addWidthPx === 0 && resolved.delWidthPx === 0) return null;
  return (
    <span
      aria-hidden="true"
      data-silan-micro-diff-bar=""
      className="inline-flex h-1 w-9 shrink-0 overflow-hidden rounded-full bg-border/65 align-middle"
    >
      {resolved.addWidthPx > 0 ? (
        <span style={{ width: `${resolved.addWidthPx}px` }} className="h-full bg-silan-ok" />
      ) : null}
      {resolved.delWidthPx > 0 ? (
        <span style={{ width: `${resolved.delWidthPx}px` }} className="h-full bg-silan-danger" />
      ) : null}
    </span>
  );
}
