import { useGT } from "gt-react";

import type { SilanListTruncation } from "./silanListTruncation.logic";

/** Calm one-line notice under a list the host clipped, so long lists never cut off silently. */
export function SilanListTruncationNotice({
  truncation,
}: {
  readonly truncation: SilanListTruncation | null;
}) {
  const gt = useGT();
  if (truncation === null) return null;
  return (
    <p
      role="status"
      data-silan-list-truncation=""
      className="py-2 text-xs text-muted-foreground tabular-nums"
    >
      {truncation.total !== null
        ? gt("Showing the latest {shown} of {total}.", {
            shown: truncation.shown,
            total: truncation.total,
            $context: "silan list truncation notice",
          })
        : gt("Showing the latest {shown}. Older items are not listed here.", {
            shown: truncation.shown,
            $context: "silan list truncation notice",
          })}
    </p>
  );
}
