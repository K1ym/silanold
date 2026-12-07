import type { SilanUnifiedUsageSummary, SilanUsagePeriod } from "./silanUsage.logic";
import { SilanUsageStackedChartCard } from "./usageChart/SilanUsageStackedChartCard";

export function SilanUsageOverviewCard({
  summary,
  period,
  periodLabel,
  isLoading,
}: {
  readonly summary: SilanUnifiedUsageSummary;
  readonly period: SilanUsagePeriod;
  readonly periodLabel: string;
  readonly isLoading: boolean;
}) {
  return (
    <SilanUsageStackedChartCard
      summary={summary}
      period={period}
      periodLabel={periodLabel}
      isLoading={isLoading}
    />
  );
}
