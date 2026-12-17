export interface SilanListTruncation {
  readonly shown: number;
  /** Null when the host reports more rows but no total. */
  readonly total: number | null;
}

/** A page result that stopped early; null when the list is complete. */
export function resolveSilanListTruncation(input: {
  readonly shown: number;
  readonly hasMore?: boolean | undefined;
  readonly totalCount?: number | undefined;
}): SilanListTruncation | null {
  const totalExceedsShown = input.totalCount !== undefined && input.totalCount > input.shown;
  if (input.hasMore !== true && !totalExceedsShown) return null;
  return { shown: input.shown, total: totalExceedsShown ? (input.totalCount ?? null) : null };
}
