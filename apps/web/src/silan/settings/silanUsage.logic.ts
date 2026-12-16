import type { UsageProviderKind } from "@t3tools/contracts";
import { isModelCostUnknown, type MergedUsage } from "@t3tools/shared/usageMerge";

export type SilanUsagePeriod = "24h" | "7d" | "30d";
export type SilanUsageSourceKind = "silan" | "bot" | "cli" | "local";
export type SilanUsageMode = "empty" | "token-only" | "priced";

export interface SilanUsageSample {
  readonly actorId: string;
  readonly actorLabel: string;
  readonly actorSubtitle: string;
  readonly isSilanSelf: boolean;
  readonly sourceKind?: SilanUsageSourceKind | undefined;
  readonly providerLabel?: string | undefined;
  readonly providerKind?: UsageProviderKind | undefined;
  readonly model?: string | undefined;
  readonly spaceId?: string | null | undefined;
  readonly spaceTitle?: string | null | undefined;
  readonly botId?: string | null | undefined;
  /** Stable id of the run or delegation behind this sample (per-request breakdown and CSV). */
  readonly requestId?: string | undefined;
  /** `background` marks follow-up turns Silan ran without a new user message. */
  readonly requestKind?: "reply" | "background" | "delegation" | undefined;
  readonly conversationTitle?: string | null | undefined;
  readonly occurredAt: string;
  readonly modelCalls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Undefined when the provider did not report cached input tokens. Never coerce undefined to 0. */
  readonly cachedInputTokens?: number | undefined;
  /** Undefined when the provider did not report cost in USD. Never coerce undefined to 0. */
  readonly costUsd?: number | undefined;
}

export interface SilanActorUsageSummary {
  readonly actorId: string;
  readonly actorLabel: string;
  readonly actorSubtitle: string;
  readonly isSilanSelf: boolean;
  readonly sourceKind: SilanUsageSourceKind;
  readonly providerKind?: UsageProviderKind | undefined;
  readonly botId?: string | null | undefined;
  readonly runCount: number;
  readonly modelCalls: number;
  readonly totalTokens: number;
  /** Null when zero runs for this actor reported `costUsd`. */
  readonly costUsd: number | null;
  readonly pricedRunCount: number;
  /** Null when zero runs with positive input tokens reported `cachedInputTokens`. */
  readonly cacheHitRate: number | null;
  /** 0..100 relative share (by cost in priced mode, by tokens in token-only mode). */
  readonly sharePercent: number;
}

export interface SilanModelUsageRow {
  readonly modelId: string;
  readonly modelLabel: string;
  readonly providerLabel: string;
  readonly providerKind?: UsageProviderKind | undefined;
  readonly runCount: number;
  readonly totalTokens: number;
  readonly costUsd: number | null;
  readonly sharePercent: number;
}

export interface SilanSpaceUsageRow {
  readonly spaceKey: string;
  readonly spaceId: string | null;
  readonly kind: "space" | "unassigned" | "local-cli";
  readonly title: string;
  readonly runCount: number;
  readonly totalTokens: number;
  readonly costUsd: number | null;
  readonly sharePercent: number;
}

export interface SilanUsageTimeBucket {
  readonly key: string;
  readonly dayKey: string;
  readonly hour?: number | undefined;
  readonly kind: "hour" | "day";
  readonly runCount: number;
  readonly totalTokens: number;
  /** Null when zero runs in this bucket reported `costUsd`. */
  readonly costUsd: number | null;
  readonly pricedRunCount: number;
  /** Null when zero runs in this bucket reported `cachedInputTokens` over positive input. */
  readonly cacheHitRate: number | null;
  readonly actors: ReadonlyArray<SilanActorUsageSummary>;
}

export interface SilanTokenBreakdown {
  readonly cachedInputTokens: number;
  readonly uncachedInputTokens: number;
  readonly outputTokens: number;
  readonly cacheSavingsUsd: number | null;
}

export interface SilanUnifiedUsageSummary {
  readonly period: SilanUsagePeriod;
  readonly mode: SilanUsageMode;
  readonly buckets: ReadonlyArray<SilanUsageTimeBucket>;
  readonly totalRuns: number;
  readonly totalTokens: number;
  /** Null when zero runs/records in the window reported cost. Never coerce missing cost to 0. */
  readonly totalCostUsd: number | null;
  readonly pricedRunCount: number;
  readonly unpricedRunCount: number;
  readonly unpricedTokens: number;
  /** Null when zero runs/records reported cached input tokens over positive input. */
  readonly cacheHitRate: number | null;
  readonly tokenBreakdown: SilanTokenBreakdown;
  readonly byActor: ReadonlyArray<SilanActorUsageSummary>;
  readonly byModel: ReadonlyArray<SilanModelUsageRow>;
  readonly bySpace: ReadonlyArray<SilanSpaceUsageRow>;
}

interface SilanSevenDayUsageSummary {
  readonly days: ReadonlyArray<SilanUsageTimeBucket>;
  readonly totalRuns: number;
  readonly totalTokens: number;
  readonly totalCostUsd: number | null;
  readonly pricedRunCount: number;
  readonly unpricedRunCount: number;
  readonly cacheHitRate: number | null;
  readonly actors: ReadonlyArray<SilanActorUsageSummary>;
}

interface MutableAccumulator {
  runCount: number;
  modelCalls: number;
  totalTokens: number;
  unpricedTokens: number;
  cachedInputTokens: number;
  uncachedInputTokens: number;
  outputTokens: number;
  costUsdSum: number;
  pricedRunCount: number;
  cachedTokensSum: number;
  cachedDenominatorTokens: number;
  cachedSampleCount: number;
}

function emptyAccumulator(): MutableAccumulator {
  return {
    runCount: 0,
    modelCalls: 0,
    totalTokens: 0,
    unpricedTokens: 0,
    cachedInputTokens: 0,
    uncachedInputTokens: 0,
    outputTokens: 0,
    costUsdSum: 0,
    pricedRunCount: 0,
    cachedTokensSum: 0,
    cachedDenominatorTokens: 0,
    cachedSampleCount: 0,
  };
}

function addSample(acc: MutableAccumulator, sample: SilanUsageSample): void {
  const sampleTokens = Math.max(0, sample.inputTokens) + Math.max(0, sample.outputTokens);
  acc.runCount += 1;
  acc.modelCalls += sample.modelCalls;
  acc.totalTokens += sampleTokens;
  acc.outputTokens += Math.max(0, sample.outputTokens);

  const hasCached =
    sample.cachedInputTokens !== undefined &&
    Number.isFinite(sample.cachedInputTokens) &&
    sample.inputTokens > 0;
  const clampedCached = hasCached
    ? Math.min(Math.max(0, sample.cachedInputTokens!), sample.inputTokens)
    : 0;
  acc.cachedInputTokens += clampedCached;
  acc.uncachedInputTokens += Math.max(0, sample.inputTokens - clampedCached);

  if (hasCached) {
    acc.cachedTokensSum += clampedCached;
    acc.cachedDenominatorTokens += sample.inputTokens;
    acc.cachedSampleCount += 1;
  }

  if (sample.costUsd !== undefined && Number.isFinite(sample.costUsd)) {
    acc.costUsdSum += sample.costUsd;
    acc.pricedRunCount += 1;
  } else {
    acc.unpricedTokens += sampleTokens;
  }
}

function addExternalTokensAndCost(
  acc: MutableAccumulator,
  input: {
    readonly runCount: number;
    readonly totalTokens: number;
    readonly unpricedTokens: number;
    readonly cachedInputTokens: number;
    readonly uncachedInputTokens: number;
    readonly outputTokens: number;
    readonly costUsd: number | null;
    readonly hasCacheTelemetry: boolean;
  },
): void {
  acc.runCount += input.runCount;
  acc.modelCalls += input.runCount;
  acc.totalTokens += input.totalTokens;
  acc.unpricedTokens += input.unpricedTokens;
  acc.cachedInputTokens += input.cachedInputTokens;
  acc.uncachedInputTokens += input.uncachedInputTokens;
  acc.outputTokens += input.outputTokens;
  if (input.costUsd !== null && Number.isFinite(input.costUsd)) {
    acc.costUsdSum += input.costUsd;
    acc.pricedRunCount += Math.max(1, input.runCount);
  }
  const inputDenominator = input.cachedInputTokens + input.uncachedInputTokens;
  if (input.hasCacheTelemetry && inputDenominator > 0) {
    acc.cachedTokensSum += Math.min(input.cachedInputTokens, inputDenominator);
    acc.cachedDenominatorTokens += inputDenominator;
    acc.cachedSampleCount += 1;
  }
}

function resolveCacheHitRate(acc: MutableAccumulator): number | null {
  if (acc.cachedSampleCount === 0 || acc.cachedDenominatorTokens <= 0) {
    return null;
  }
  return Math.min(1, Math.max(0, acc.cachedTokensSum / acc.cachedDenominatorTokens));
}

function resolveCostUsd(acc: MutableAccumulator): number | null {
  return acc.pricedRunCount > 0 ? acc.costUsdSum : null;
}

function formatLocalDayKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatLocalHourKey(date: Date): string {
  return `${formatLocalDayKey(date)}T${String(date.getHours()).padStart(2, "0")}`;
}

export function enumerateLastSevenLocalDays(referenceNow: Date): ReadonlyArray<string> {
  return enumerateLocalDays(referenceNow, 7);
}

function enumerateLocalDays(referenceNow: Date, count: number): ReadonlyArray<string> {
  const days: string[] = [];
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    const day = new Date(
      referenceNow.getFullYear(),
      referenceNow.getMonth(),
      referenceNow.getDate() - offset,
    );
    days.push(formatLocalDayKey(day));
  }
  return days;
}

function enumerateUsageBucketKeys(
  period: SilanUsagePeriod,
  referenceNow: Date,
): ReadonlyArray<{
  readonly key: string;
  readonly dayKey: string;
  readonly hour?: number | undefined;
  readonly kind: "hour" | "day";
}> {
  if (period === "24h") {
    const slots: Array<{
      readonly key: string;
      readonly dayKey: string;
      readonly hour: number;
      readonly kind: "hour";
    }> = [];
    for (let offset = 23; offset >= 0; offset -= 1) {
      const slot = new Date(
        referenceNow.getFullYear(),
        referenceNow.getMonth(),
        referenceNow.getDate(),
        referenceNow.getHours() - offset,
        0,
        0,
        0,
      );
      slots.push({
        key: formatLocalHourKey(slot),
        dayKey: formatLocalDayKey(slot),
        hour: slot.getHours(),
        kind: "hour",
      });
    }
    return slots;
  }

  const count = period === "30d" ? 30 : 7;
  return enumerateLocalDays(referenceNow, count).map((dayKey) => ({
    key: dayKey,
    dayKey,
    kind: "day" as const,
  }));
}

interface ActorMeta {
  readonly actorId: string;
  readonly actorLabel: string;
  readonly actorSubtitle: string;
  readonly isSilanSelf: boolean;
  readonly sourceKind: SilanUsageSourceKind;
  readonly providerKind?: UsageProviderKind | undefined;
  readonly botId?: string | null | undefined;
  readonly acc: MutableAccumulator;
}

function computeSharePercent(
  rowCostUsd: number | null,
  rowTokens: number,
  mode: SilanUsageMode,
  maxOrTotalCost: number,
  maxOrTotalTokens: number,
): number {
  if (mode === "priced" && maxOrTotalCost > 0) {
    if (rowCostUsd !== null && rowCostUsd > 0) {
      return Math.min(100, Math.round((rowCostUsd / maxOrTotalCost) * 100));
    }
    if (maxOrTotalTokens > 0 && rowTokens > 0) {
      return Math.min(100, Math.max(2, Math.round((rowTokens / maxOrTotalTokens) * 28)));
    }
    return 0;
  }
  if (maxOrTotalTokens > 0 && rowTokens > 0) {
    return Math.min(100, Math.round((rowTokens / maxOrTotalTokens) * 100));
  }
  return 0;
}

function finalizeActors(
  actorMap: ReadonlyMap<string, ActorMeta>,
  mode: SilanUsageMode,
): ReadonlyArray<SilanActorUsageSummary> {
  const entries = [...actorMap.values()].map((entry) => ({
    actorId: entry.actorId,
    actorLabel: entry.actorLabel,
    actorSubtitle: entry.actorSubtitle,
    isSilanSelf: entry.isSilanSelf,
    sourceKind: entry.sourceKind,
    providerKind: entry.providerKind,
    botId: entry.botId,
    runCount: entry.acc.runCount,
    modelCalls: entry.acc.modelCalls,
    totalTokens: entry.acc.totalTokens,
    costUsd: resolveCostUsd(entry.acc),
    pricedRunCount: entry.acc.pricedRunCount,
    cacheHitRate: resolveCacheHitRate(entry.acc),
  }));

  const totalCost = entries.reduce((sum, entry) => sum + (entry.costUsd ?? 0), 0);
  const totalTokens = entries.reduce((sum, entry) => sum + entry.totalTokens, 0);

  return entries
    .map((entry) => ({
      ...entry,
      sharePercent: computeSharePercent(
        entry.costUsd,
        entry.totalTokens,
        mode,
        totalCost,
        totalTokens,
      ),
    }))
    .toSorted(
      (left, right) =>
        Number(right.isSilanSelf) - Number(left.isSilanSelf) ||
        (mode === "priced" ? (right.costUsd ?? -1) - (left.costUsd ?? -1) : 0) ||
        right.totalTokens - left.totalTokens,
    );
}

export function aggregateSilanSevenDayUsage(
  samples: ReadonlyArray<SilanUsageSample>,
  dayKeys: ReadonlyArray<string>,
): SilanSevenDayUsageSummary {
  const dayIndexByKey = new Map(dayKeys.map((key, idx) => [key, idx] as const));
  const dayAccumulators = dayKeys.map(() => emptyAccumulator());
  const dayActors = dayKeys.map(() => new Map<string, ActorMeta>());
  const windowAcc = emptyAccumulator();
  const windowActors = new Map<string, ActorMeta>();

  for (const sample of samples) {
    const parsed = new Date(sample.occurredAt);
    if (Number.isNaN(parsed.getTime())) continue;
    const dayKey = formatLocalDayKey(parsed);
    const dayIdx = dayIndexByKey.get(dayKey);
    if (dayIdx === undefined) continue;

    addSample(windowAcc, sample);
    addSample(dayAccumulators[dayIdx]!, sample);

    const sourceKind: SilanUsageSourceKind =
      sample.sourceKind ?? (sample.isSilanSelf ? "silan" : "bot");

    let windowActor = windowActors.get(sample.actorId);
    if (!windowActor) {
      windowActor = {
        actorId: sample.actorId,
        actorLabel: sample.actorLabel,
        actorSubtitle: sample.actorSubtitle,
        isSilanSelf: sample.isSilanSelf,
        sourceKind,
        providerKind: sample.providerKind,
        botId: sample.botId,
        acc: emptyAccumulator(),
      };
      windowActors.set(sample.actorId, windowActor);
    }
    addSample(windowActor.acc, sample);

    const perDayMap = dayActors[dayIdx]!;
    let dayActor = perDayMap.get(sample.actorId);
    if (!dayActor) {
      dayActor = {
        actorId: sample.actorId,
        actorLabel: sample.actorLabel,
        actorSubtitle: sample.actorSubtitle,
        isSilanSelf: sample.isSilanSelf,
        sourceKind,
        providerKind: sample.providerKind,
        botId: sample.botId,
        acc: emptyAccumulator(),
      };
      perDayMap.set(sample.actorId, dayActor);
    }
    addSample(dayActor.acc, sample);
  }

  const totalCostUsd = resolveCostUsd(windowAcc);
  const mode: SilanUsageMode =
    windowAcc.runCount === 0 && windowAcc.totalTokens === 0
      ? "empty"
      : totalCostUsd !== null
        ? "priced"
        : "token-only";

  const days: SilanUsageTimeBucket[] = dayKeys.map((dayKey, idx) => {
    const acc = dayAccumulators[idx]!;
    return {
      key: dayKey,
      dayKey,
      kind: "day",
      runCount: acc.runCount,
      totalTokens: acc.totalTokens,
      costUsd: resolveCostUsd(acc),
      pricedRunCount: acc.pricedRunCount,
      cacheHitRate: resolveCacheHitRate(acc),
      actors: finalizeActors(dayActors[idx]!, mode),
    };
  });

  return {
    days,
    totalRuns: windowAcc.runCount,
    totalTokens: windowAcc.totalTokens,
    totalCostUsd,
    pricedRunCount: windowAcc.pricedRunCount,
    unpricedRunCount: windowAcc.runCount - windowAcc.pricedRunCount,
    cacheHitRate: resolveCacheHitRate(windowAcc),
    actors: finalizeActors(windowActors, mode),
  };
}

export function aggregateUnifiedSilanUsage(input: {
  readonly samples: ReadonlyArray<SilanUsageSample>;
  readonly localCliUsage: MergedUsage | null;
  readonly includeLocalCli: boolean;
  readonly period: SilanUsagePeriod;
  readonly referenceNow: Date;
  readonly providerLabelForKind?: (provider: UsageProviderKind) => string;
}): SilanUnifiedUsageSummary {
  const bucketSpecs = enumerateUsageBucketKeys(input.period, input.referenceNow);
  const bucketIndexByKey = new Map(bucketSpecs.map((spec, idx) => [spec.key, idx] as const));
  const bucketAccumulators = bucketSpecs.map(() => emptyAccumulator());
  const bucketActors = bucketSpecs.map(() => new Map<string, ActorMeta>());

  const windowAcc = emptyAccumulator();
  const windowActors = new Map<string, ActorMeta>();
  const modelMap = new Map<
    string,
    {
      readonly modelId: string;
      readonly modelLabel: string;
      readonly providerLabel: string;
      readonly providerKind?: UsageProviderKind | undefined;
      readonly acc: MutableAccumulator;
    }
  >();
  const spaceMap = new Map<
    string,
    {
      readonly spaceKey: string;
      readonly spaceId: string | null;
      readonly kind: "space" | "unassigned" | "local-cli";
      readonly title: string;
      readonly acc: MutableAccumulator;
    }
  >();

  // 1. Fold Silan conversations & delegated Bot works
  for (const sample of input.samples) {
    const parsed = new Date(sample.occurredAt);
    if (Number.isNaN(parsed.getTime())) continue;
    const bucketKey =
      input.period === "24h" ? formatLocalHourKey(parsed) : formatLocalDayKey(parsed);
    const bucketIdx = bucketIndexByKey.get(bucketKey);
    if (bucketIdx === undefined) continue;

    addSample(windowAcc, sample);
    addSample(bucketAccumulators[bucketIdx]!, sample);

    const sourceKind: SilanUsageSourceKind =
      sample.sourceKind ?? (sample.isSilanSelf ? "silan" : "bot");

    let windowActor = windowActors.get(sample.actorId);
    if (!windowActor) {
      windowActor = {
        actorId: sample.actorId,
        actorLabel: sample.actorLabel,
        actorSubtitle: sample.actorSubtitle,
        isSilanSelf: sample.isSilanSelf,
        sourceKind,
        providerKind: sample.providerKind,
        botId: sample.botId,
        acc: emptyAccumulator(),
      };
      windowActors.set(sample.actorId, windowActor);
    }
    addSample(windowActor.acc, sample);

    const perBucketMap = bucketActors[bucketIdx]!;
    let bucketActor = perBucketMap.get(sample.actorId);
    if (!bucketActor) {
      bucketActor = {
        actorId: sample.actorId,
        actorLabel: sample.actorLabel,
        actorSubtitle: sample.actorSubtitle,
        isSilanSelf: sample.isSilanSelf,
        sourceKind,
        providerKind: sample.providerKind,
        botId: sample.botId,
        acc: emptyAccumulator(),
      };
      perBucketMap.set(sample.actorId, bucketActor);
    }
    addSample(bucketActor.acc, sample);

    const modelLabel = sample.model?.trim() || "Unknown model";
    const providerLabel = sample.providerLabel?.trim() || "";
    const modelKey = `${providerLabel}:${modelLabel}`;
    let modelEntry = modelMap.get(modelKey);
    if (!modelEntry) {
      modelEntry = {
        modelId: modelKey,
        modelLabel,
        providerLabel,
        providerKind: sample.providerKind,
        acc: emptyAccumulator(),
      };
      modelMap.set(modelKey, modelEntry);
    }
    addSample(modelEntry.acc, sample);

    const spaceKey = sample.spaceId ? `space:${sample.spaceId}` : "unassigned";
    let spaceEntry = spaceMap.get(spaceKey);
    if (!spaceEntry) {
      spaceEntry = {
        spaceKey,
        spaceId: sample.spaceId ?? null,
        kind: sample.spaceId ? "space" : "unassigned",
        title: sample.spaceTitle?.trim() || "",
        acc: emptyAccumulator(),
      };
      spaceMap.set(spaceKey, spaceEntry);
    }
    addSample(spaceEntry.acc, sample);
  }

  // 2. Optionally fold local coding CLI transcripts (MergedUsage)
  let cliCacheSavingsUsd = 0;
  if (input.includeLocalCli && input.localCliUsage && input.localCliUsage.totalTokens > 0) {
    const cli = input.localCliUsage;
    const providerName = (provider: UsageProviderKind) =>
      input.providerLabelForKind?.(provider) ?? String(provider);

    const cliHasPricedModel = cli.models.some((model) => !isModelCostUnknown(model));
    const cliTotalCostUsd = cliHasPricedModel ? cli.costUsd : null;
    const cliUnpricedTokens = cli.models.reduce((sum, model) => sum + model.unpricedTokens, 0);
    const cliInputUncached = cli.uncachedInputTokens + cli.cacheCreationTokens;
    const cliOutputTotal = cli.outputTokens + cli.reasoningTokens;
    const cliHasCacheTelemetry = cli.cachedInputTokens > 0 || cliInputUncached > 0;
    const cliRunCount = Math.max(cli.sessions, cli.records > 0 ? 1 : 0);

    addExternalTokensAndCost(windowAcc, {
      runCount: cliRunCount,
      totalTokens: cli.totalTokens,
      unpricedTokens: cliUnpricedTokens,
      cachedInputTokens: cli.cachedInputTokens,
      uncachedInputTokens: cliInputUncached,
      outputTokens: cliOutputTotal,
      costUsd: cliTotalCostUsd,
      hasCacheTelemetry: cliHasCacheTelemetry,
    });

    if (cliHasPricedModel && cli.costQuality.cacheSavingsUsd > 0) {
      cliCacheSavingsUsd = cli.costQuality.cacheSavingsUsd;
    }

    // Fold CLI time buckets
    if (input.period === "24h") {
      for (const hour of cli.hourly) {
        const parsed = new Date(hour.hourStart);
        if (Number.isNaN(parsed.getTime())) continue;
        const idx = bucketIndexByKey.get(formatLocalHourKey(parsed));
        if (idx === undefined) continue;
        addExternalTokensAndCost(bucketAccumulators[idx]!, {
          runCount: hour.totalTokens > 0 ? 1 : 0,
          totalTokens: hour.totalTokens,
          unpricedTokens: cliHasPricedModel ? 0 : hour.totalTokens,
          cachedInputTokens: 0,
          uncachedInputTokens: 0,
          outputTokens: 0,
          costUsd: cliHasPricedModel ? hour.costUsd : null,
          hasCacheTelemetry: false,
        });
      }
    } else {
      for (const day of cli.daily) {
        const idx = bucketIndexByKey.get(day.day);
        if (idx === undefined) continue;
        addExternalTokensAndCost(bucketAccumulators[idx]!, {
          runCount: day.totalTokens > 0 ? 1 : 0,
          totalTokens: day.totalTokens,
          unpricedTokens: cliHasPricedModel ? 0 : day.totalTokens,
          cachedInputTokens: 0,
          uncachedInputTokens: 0,
          outputTokens: 0,
          costUsd: cliHasPricedModel ? day.costUsd : null,
          hasCacheTelemetry: false,
        });
      }
    }

    // Fold CLI providers into actor list
    for (const providerRow of cli.providers) {
      if (providerRow.totalTokens <= 0 && providerRow.records <= 0) continue;
      const providerModels = cli.models.filter((m) => m.provider === providerRow.provider);
      const providerPriced = providerModels.some((m) => !isModelCostUnknown(m));
      const topModel = providerModels.toSorted((a, b) => b.totalTokens - a.totalTokens)[0]?.model;
      const label = providerName(providerRow.provider);
      const actorId = `cli:${providerRow.provider}`;
      const actorEntry: ActorMeta = {
        actorId,
        actorLabel: label,
        actorSubtitle: topModel ? `${label} · ${topModel}` : label,
        isSilanSelf: false,
        sourceKind: "cli",
        providerKind: providerRow.provider,
        acc: emptyAccumulator(),
      };
      addExternalTokensAndCost(actorEntry.acc, {
        runCount: Math.max(providerRow.sessions, providerRow.records > 0 ? 1 : 0),
        totalTokens: providerRow.totalTokens,
        unpricedTokens: providerModels.reduce((sum, m) => sum + m.unpricedTokens, 0),
        cachedInputTokens: 0,
        uncachedInputTokens: 0,
        outputTokens: 0,
        costUsd: providerPriced ? providerRow.costUsd : null,
        hasCacheTelemetry: false,
      });
      windowActors.set(actorId, actorEntry);
    }

    // Fold CLI models into model breakdown
    for (const modelRow of cli.models) {
      if (modelRow.totalTokens <= 0 && modelRow.records <= 0) continue;
      const providerLabel = providerName(modelRow.provider);
      const modelKey = `${providerLabel}:${modelRow.model}`;
      let modelEntry = modelMap.get(modelKey);
      if (!modelEntry) {
        modelEntry = {
          modelId: modelKey,
          modelLabel: modelRow.model,
          providerLabel,
          providerKind: modelRow.provider,
          acc: emptyAccumulator(),
        };
        modelMap.set(modelKey, modelEntry);
      }
      const unknownCost = isModelCostUnknown(modelRow);
      addExternalTokensAndCost(modelEntry.acc, {
        runCount: Math.max(1, modelRow.records),
        totalTokens: modelRow.totalTokens,
        unpricedTokens: modelRow.unpricedTokens,
        cachedInputTokens: modelRow.tokens.cachedInputTokens,
        uncachedInputTokens:
          modelRow.tokens.uncachedInputTokens + modelRow.tokens.cacheCreationTokens,
        outputTokens: modelRow.tokens.outputTokens + modelRow.tokens.reasoningTokens,
        costUsd: unknownCost ? null : modelRow.costUsd,
        hasCacheTelemetry: true,
      });
    }

    // Fold CLI aggregate into space breakdown as a distinct local-cli row
    let cliSpace = spaceMap.get("local-cli");
    if (!cliSpace) {
      cliSpace = {
        spaceKey: "local-cli",
        spaceId: null,
        kind: "local-cli",
        title: "",
        acc: emptyAccumulator(),
      };
      spaceMap.set("local-cli", cliSpace);
    }
    addExternalTokensAndCost(cliSpace.acc, {
      runCount: cliRunCount,
      totalTokens: cli.totalTokens,
      unpricedTokens: cliUnpricedTokens,
      cachedInputTokens: cli.cachedInputTokens,
      uncachedInputTokens: cliInputUncached,
      outputTokens: cliOutputTotal,
      costUsd: cliTotalCostUsd,
      hasCacheTelemetry: cliHasCacheTelemetry,
    });
  }

  const totalCostUsd = resolveCostUsd(windowAcc);
  const mode: SilanUsageMode =
    windowAcc.totalTokens === 0 && windowAcc.runCount === 0
      ? "empty"
      : totalCostUsd !== null
        ? "priced"
        : "token-only";

  const buckets: SilanUsageTimeBucket[] = bucketSpecs.map((spec, idx) => {
    const acc = bucketAccumulators[idx]!;
    return {
      key: spec.key,
      dayKey: spec.dayKey,
      hour: spec.hour,
      kind: spec.kind,
      runCount: acc.runCount,
      totalTokens: acc.totalTokens,
      costUsd: resolveCostUsd(acc),
      pricedRunCount: acc.pricedRunCount,
      cacheHitRate: resolveCacheHitRate(acc),
      actors: finalizeActors(bucketActors[idx]!, mode),
    };
  });

  const byActor = finalizeActors(windowActors, mode);

  const rawModels = [...modelMap.values()].map((entry) => ({
    modelId: entry.modelId,
    modelLabel: entry.modelLabel,
    providerLabel: entry.providerLabel,
    providerKind: entry.providerKind,
    runCount: entry.acc.runCount,
    totalTokens: entry.acc.totalTokens,
    costUsd: resolveCostUsd(entry.acc),
  }));
  const modelTotalCost = rawModels.reduce((sum, entry) => sum + (entry.costUsd ?? 0), 0);
  const modelTotalTokens = rawModels.reduce((sum, entry) => sum + entry.totalTokens, 0);
  const byModel: SilanModelUsageRow[] = rawModels
    .map((entry) => ({
      ...entry,
      sharePercent: computeSharePercent(
        entry.costUsd,
        entry.totalTokens,
        mode,
        modelTotalCost,
        modelTotalTokens,
      ),
    }))
    .toSorted(
      (left, right) =>
        (mode === "priced" ? (right.costUsd ?? -1) - (left.costUsd ?? -1) : 0) ||
        right.totalTokens - left.totalTokens,
    );

  const rawSpaces = [...spaceMap.values()].map((entry) => ({
    spaceKey: entry.spaceKey,
    spaceId: entry.spaceId,
    kind: entry.kind,
    title: entry.title,
    runCount: entry.acc.runCount,
    totalTokens: entry.acc.totalTokens,
    costUsd: resolveCostUsd(entry.acc),
  }));
  const spaceTotalCost = rawSpaces.reduce((sum, entry) => sum + (entry.costUsd ?? 0), 0);
  const spaceTotalTokens = rawSpaces.reduce((sum, entry) => sum + entry.totalTokens, 0);
  const bySpace: SilanSpaceUsageRow[] = rawSpaces
    .map((entry) => ({
      ...entry,
      sharePercent: computeSharePercent(
        entry.costUsd,
        entry.totalTokens,
        mode,
        spaceTotalCost,
        spaceTotalTokens,
      ),
    }))
    .toSorted(
      (left, right) =>
        Number(left.kind === "local-cli") - Number(right.kind === "local-cli") ||
        (mode === "priced" ? (right.costUsd ?? -1) - (left.costUsd ?? -1) : 0) ||
        right.totalTokens - left.totalTokens,
    );

  return {
    period: input.period,
    mode,
    buckets,
    totalRuns: windowAcc.runCount,
    totalTokens: windowAcc.totalTokens,
    totalCostUsd,
    pricedRunCount: windowAcc.pricedRunCount,
    unpricedRunCount: Math.max(0, windowAcc.runCount - windowAcc.pricedRunCount),
    unpricedTokens: windowAcc.unpricedTokens,
    cacheHitRate: resolveCacheHitRate(windowAcc),
    tokenBreakdown: {
      cachedInputTokens: windowAcc.cachedInputTokens,
      uncachedInputTokens: windowAcc.uncachedInputTokens,
      outputTokens: windowAcc.outputTokens,
      cacheSavingsUsd: cliCacheSavingsUsd > 0 ? cliCacheSavingsUsd : null,
    },
    byActor,
    byModel,
    bySpace,
  };
}
