import {
  SILAN_MEMORY_OFF_LIMITS_CATEGORIES,
  type SilanMemoryOffLimitsCategory,
} from "@t3tools/contracts/silan/memory";

/** Next full category list in the contract's canonical order, so repeated toggles are idempotent. */
export function toggleSilanOffLimitsCategory(
  current: ReadonlyArray<SilanMemoryOffLimitsCategory>,
  category: SilanMemoryOffLimitsCategory,
  off: boolean,
): ReadonlyArray<SilanMemoryOffLimitsCategory> {
  const next = new Set(current);
  if (off) next.add(category);
  else next.delete(category);
  return SILAN_MEMORY_OFF_LIMITS_CATEGORIES.filter((item) => next.has(item));
}
