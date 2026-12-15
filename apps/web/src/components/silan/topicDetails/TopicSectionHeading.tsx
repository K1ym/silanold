import type { ReactNode } from "react";

/** Section heading with a leading glyph and a tabular count, which `ThreadDetailsSection`'s plain-string title cannot carry. */
export function TopicSectionHeading({
  id,
  icon,
  label,
  count,
  attention = false,
  attentionLabel,
  action,
}: {
  readonly id: string;
  readonly icon?: ReactNode;
  readonly label: string;
  readonly count: number;
  readonly attention?: boolean;
  readonly attentionLabel?: string | undefined;
  readonly action?: ReactNode;
}) {
  return (
    <div className="mb-0.5 flex min-h-8 min-w-0 items-center justify-between gap-2 px-2.5">
      <h3
        id={id}
        className="inline-flex min-w-0 items-center gap-1.5 text-2xs font-medium text-muted-foreground select-none"
      >
        {icon}
        <span className="truncate">{label}</span>
        <span aria-hidden="true" className="text-muted-foreground/50">
          ·
        </span>
        <span className="tabular-nums">{count}</span>
        {attention ? (
          <span
            role="img"
            aria-label={attentionLabel}
            data-silan-attention-dot=""
            className="size-[5.5px] shrink-0 rounded-full bg-silan-ochre"
          />
        ) : null}
      </h3>
      {action}
    </div>
  );
}

export function TopicSectionLink({
  label,
  onClick,
}: {
  readonly label: string;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="shrink-0 cursor-pointer rounded-md px-1.5 py-0.5 text-2xs text-muted-foreground outline-none hover:bg-silan-row hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {label}
    </button>
  );
}
