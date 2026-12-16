import { T, useGT } from "gt-react";
import { DownloadIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { useClientSettings } from "../../hooks/useSettings";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import type { SilanUsagePeriod } from "./silanUsage.logic";
import { formatSilanCompactTokens, formatSilanCostUsd } from "./silanUsageFormat.logic";
import {
  buildSilanUsageCsv,
  silanUsageCsvFilename,
  summarizeSilanUsageRequestRows,
  type SilanUsageRequestKind,
  type SilanUsageRequestRow,
} from "./silanUsageRequests.logic";

const PAGE_SIZE = 50;

function downloadCsv(csv: string, filename: string): void {
  // BOM so spreadsheet apps open UTF-8 (Chinese titles) correctly.
  const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function SilanUsageRequestsSection({
  rows,
  period,
  referenceNow,
}: {
  readonly rows: ReadonlyArray<SilanUsageRequestRow>;
  readonly period: SilanUsagePeriod;
  readonly referenceNow: Date;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const totals = summarizeSilanUsageRequestRows(rows);
  const visibleRows = rows.slice(0, visibleCount);

  const kindLabel = (kind: SilanUsageRequestKind) => {
    switch (kind) {
      case "reply":
        return gt("Reply", { $context: "silan usage request kind" });
      case "background":
        return gt("Background follow-up", { $context: "silan usage request kind" });
      case "delegation":
        return gt("Delegated task", { $context: "silan usage request kind" });
    }
  };

  return (
    <section className="space-y-2.5" aria-label={gt("Per-request usage")}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
        <div className="flex min-w-0 flex-wrap items-baseline gap-2">
          <h2 className="text-sm font-medium text-foreground">
            <T>Per-request details</T>
          </h2>
          <span className="text-xs text-muted-foreground tabular-nums">
            {gt("{records} records · {requests} model requests", {
              records: totals.rowCount,
              requests: totals.modelCalls,
            })}
          </span>
        </div>
        <Button
          size="xs"
          variant="outline"
          disabled={rows.length === 0}
          onClick={() =>
            downloadCsv(buildSilanUsageCsv(rows), silanUsageCsvFilename(period, referenceNow))
          }
        >
          <DownloadIcon aria-hidden="true" />
          <T>Export CSV</T>
        </Button>
      </div>

      <div className="divide-y divide-border/70 rounded-xl bg-(--silan-paper) ring-1 ring-inset ring-border">
        {rows.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-muted-foreground">
            <T>No model requests recorded in this window.</T>
          </div>
        ) : (
          visibleRows.map((row) => (
            <div key={row.key} className="flex items-center gap-3 px-4 py-2.5 text-xs">
              <div className="min-w-0 flex-1">
                <div className="truncate text-foreground">
                  {row.conversationTitle ?? gt("Untitled topic")}
                </div>
                <div className="truncate text-muted-foreground">
                  {[
                    formatDayAwareTimestamp(row.occurredAt, timestampFormat),
                    kindLabel(row.kind),
                    row.kind === "delegation" ? row.actorLabel : null,
                    row.model,
                  ]
                    .filter((part): part is string => Boolean(part))
                    .join(" · ")}
                </div>
              </div>
              <div className="w-36 shrink-0 text-right tabular-nums">
                <div data-silan-settings-mono="" className="text-foreground">
                  {`${formatSilanCompactTokens(row.inputTokens + row.outputTokens)} tok`}
                  {row.costUsd === undefined ? null : ` · ${formatSilanCostUsd(row.costUsd)}`}
                </div>
                <div className="text-2xs text-muted-foreground">
                  {gt("{count, plural, one {# model request} other {# model requests}}", {
                    count: row.modelCalls,
                  })}
                </div>
              </div>
            </div>
          ))
        )}
        {rows.length > visibleCount ? (
          <div className="px-4 py-2 text-center">
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}
            >
              {gt("Show {count} more", { count: Math.min(PAGE_SIZE, rows.length - visibleCount) })}
            </Button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
