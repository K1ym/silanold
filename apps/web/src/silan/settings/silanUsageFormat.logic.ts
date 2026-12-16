import type { SilanUsageTimeBucket } from "./silanUsage.logic";

export function computeBarHeightPx(
  bucket: Pick<SilanUsageTimeBucket, "costUsd" | "totalTokens" | "runCount">,
  days: ReadonlyArray<Pick<SilanUsageTimeBucket, "costUsd" | "totalTokens" | "runCount">>,
  maxHeightPx = 46,
): number {
  const anyPriced = days.some((day) => day.costUsd !== null && day.costUsd > 0);
  const metric = (day: Pick<SilanUsageTimeBucket, "costUsd" | "totalTokens" | "runCount">) =>
    anyPriced ? (day.costUsd ?? 0) : day.totalTokens > 0 ? day.totalTokens : day.runCount;
  const maxMetric = Math.max(0, ...days.map(metric));
  const value = metric(bucket);
  if (maxMetric <= 0 || value <= 0) return 6;
  return Math.max(10, Math.round((value / maxMetric) * maxHeightPx));
}

export type FriendlyQuotaErrorKind = "auth" | "network" | "generic";

/**
 * Classifies raw provider quota probe failures without exposing JSON-RPC error codes
 * (such as `-32603`) or internal stack traces in the UI.
 */
export function classifyQuotaProbeError(rawMessage: string | undefined): FriendlyQuotaErrorKind {
  if (!rawMessage) return "generic";
  const lower = rawMessage.toLowerCase();
  if (
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("unauth") ||
    lower.includes("expired") ||
    lower.includes("sign in") ||
    lower.includes("login") ||
    lower.includes("token") ||
    lower.includes("credential")
  ) {
    return "auth";
  }
  if (
    lower.includes("timeout") ||
    lower.includes("timed out") ||
    lower.includes("econn") ||
    lower.includes("enotfound") ||
    lower.includes("network") ||
    lower.includes("fetch failed") ||
    lower.includes("502") ||
    lower.includes("503") ||
    lower.includes("504")
  ) {
    return "network";
  }
  return "generic";
}

export function formatSilanCostUsd(costUsd: number | null): string {
  if (costUsd === null) return "–";
  if (costUsd > 0 && costUsd < 0.01) return "<$0.01";
  return `$${costUsd.toFixed(2)}`;
}

export function formatSilanCompactTokens(tokens: number): string {
  if (tokens <= 0) return "0";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(tokens);
}

export function formatSilanCacheHitRate(rate: number | null): string {
  if (rate === null) return "–";
  return `${Math.round(rate * 100)}%`;
}
