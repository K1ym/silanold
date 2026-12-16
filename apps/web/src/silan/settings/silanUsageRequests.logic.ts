import type { SilanUsagePeriod, SilanUsageSample } from "./silanUsage.logic";

export type SilanUsageRequestKind = NonNullable<SilanUsageSample["requestKind"]>;

export interface SilanUsageRequestRow {
  readonly key: string;
  readonly occurredAt: string;
  readonly kind: SilanUsageRequestKind;
  readonly actorLabel: string;
  readonly model: string | null;
  readonly providerLabel: string | null;
  readonly conversationTitle: string | null;
  readonly spaceTitle: string | null;
  /** Real model requests behind this row (tool rounds and follow-up calls included). */
  readonly modelCalls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Undefined when the provider did not report cached input tokens. */
  readonly cachedInputTokens: number | undefined;
  /** Undefined when the provider did not report cost. */
  readonly costUsd: number | undefined;
}

export interface SilanUsageRequestTotals {
  readonly rowCount: number;
  readonly modelCalls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Null when no row in the window reported a cost. */
  readonly costUsd: number | null;
}

/** Start (inclusive) and end (exclusive) of the usage window, aligned to the chart buckets. */
function resolveSilanUsageWindow(
  period: SilanUsagePeriod,
  referenceNow: Date,
): { readonly startMs: number; readonly endMs: number } {
  if (period === "24h") {
    const year = referenceNow.getFullYear();
    const month = referenceNow.getMonth();
    const day = referenceNow.getDate();
    const hour = referenceNow.getHours();
    return {
      startMs: new Date(year, month, day, hour - 23).getTime(),
      endMs: new Date(year, month, day, hour + 1).getTime(),
    };
  }
  const days = period === "30d" ? 30 : 7;
  const year = referenceNow.getFullYear();
  const month = referenceNow.getMonth();
  const day = referenceNow.getDate();
  return {
    startMs: new Date(year, month, day - (days - 1)).getTime(),
    endMs: new Date(year, month, day + 1).getTime(),
  };
}

function resolveRequestKind(sample: SilanUsageSample): SilanUsageRequestKind {
  if (sample.requestKind) return sample.requestKind;
  return sample.isSilanSelf ? "reply" : "delegation";
}

/**
 * One row per recorded run or delegation in the window, newest first. Each row keeps the
 * provider-reported numbers as-is so the rows add up to the same totals as the chart.
 */
export function buildSilanUsageRequestRows(input: {
  readonly samples: ReadonlyArray<SilanUsageSample>;
  readonly period: SilanUsagePeriod;
  readonly referenceNow: Date;
}): ReadonlyArray<SilanUsageRequestRow> {
  const { startMs, endMs } = resolveSilanUsageWindow(input.period, input.referenceNow);
  const rows: Array<SilanUsageRequestRow & { readonly sortMs: number }> = [];
  input.samples.forEach((sample, index) => {
    const occurredMs = Date.parse(sample.occurredAt);
    if (!Number.isFinite(occurredMs) || occurredMs < startMs || occurredMs >= endMs) return;
    rows.push({
      key: sample.requestId ?? `${sample.actorId}:${sample.occurredAt}:${index}`,
      sortMs: occurredMs,
      occurredAt: sample.occurredAt,
      kind: resolveRequestKind(sample),
      actorLabel: sample.actorLabel,
      model: sample.model?.trim() || null,
      providerLabel: sample.providerLabel?.trim() || null,
      conversationTitle: sample.conversationTitle?.trim() || null,
      spaceTitle: sample.spaceTitle?.trim() || null,
      modelCalls: Math.max(0, sample.modelCalls),
      inputTokens: Math.max(0, sample.inputTokens),
      outputTokens: Math.max(0, sample.outputTokens),
      cachedInputTokens: sample.cachedInputTokens,
      costUsd: sample.costUsd,
    });
  });
  rows.sort((a, b) => b.sortMs - a.sortMs || a.key.localeCompare(b.key));
  return rows.map(({ sortMs: _sortMs, ...row }) => row);
}

export function summarizeSilanUsageRequestRows(
  rows: ReadonlyArray<SilanUsageRequestRow>,
): SilanUsageRequestTotals {
  let modelCalls = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd: number | null = null;
  for (const row of rows) {
    modelCalls += row.modelCalls;
    inputTokens += row.inputTokens;
    outputTokens += row.outputTokens;
    if (row.costUsd !== undefined) costUsd = (costUsd ?? 0) + row.costUsd;
  }
  return { rowCount: rows.length, modelCalls, inputTokens, outputTokens, costUsd };
}

const CSV_HEADER = [
  "occurred_at",
  "kind",
  "actor",
  "model",
  "provider",
  "conversation",
  "space",
  "model_requests",
  "input_tokens",
  "cached_input_tokens",
  "output_tokens",
  "cost_usd",
] as const;

function escapeCsvCell(value: string): string {
  // Leading formula characters are neutralized so spreadsheet apps never evaluate them.
  const safe = /^[=+\-@\t\r]/u.test(value) ? `'${value}` : value;
  return /[",\n\r]/u.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** Unknown cost and cache counts stay empty cells; they are never written as 0. */
export function buildSilanUsageCsv(rows: ReadonlyArray<SilanUsageRequestRow>): string {
  const lines = [CSV_HEADER.join(",")];
  for (const row of rows) {
    lines.push(
      [
        row.occurredAt,
        row.kind,
        row.actorLabel,
        row.model ?? "",
        row.providerLabel ?? "",
        row.conversationTitle ?? "",
        row.spaceTitle ?? "",
        String(row.modelCalls),
        String(row.inputTokens),
        row.cachedInputTokens === undefined ? "" : String(row.cachedInputTokens),
        String(row.outputTokens),
        row.costUsd === undefined ? "" : row.costUsd.toFixed(6),
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}

export function silanUsageCsvFilename(period: SilanUsagePeriod, referenceNow: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const stamp = `${referenceNow.getFullYear()}${pad(referenceNow.getMonth() + 1)}${pad(referenceNow.getDate())}`;
  return `silan-usage-${period}-${stamp}.csv`;
}
