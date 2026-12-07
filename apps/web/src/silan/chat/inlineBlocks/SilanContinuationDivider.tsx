import { useGT } from "gt-react";

export function SilanContinuationDivider({
  returnedCount,
}: {
  readonly returnedCount?: number | undefined;
}) {
  const gt = useGT();
  const label =
    returnedCount !== undefined && returnedCount >= 2
      ? gt("{count} delegated tasks returned · continuing review", {
          count: returnedCount,
          $context: "silan continuation hairline divider",
        })
      : gt("Delegation status returned · continuing review", {
          $context: "silan continuation hairline divider",
        });

  return (
    <div
      role="separator"
      data-silan-continuation-divider=""
      aria-label={label}
      className="my-1.5 flex items-center gap-3.5 text-xs whitespace-nowrap text-muted-foreground before:h-px before:flex-1 before:bg-border/70 after:h-px after:flex-1 after:bg-border/70"
    >
      <span className="tabular-nums">{label}</span>
    </div>
  );
}
