import { useAtomValue } from "@effect/atom-react";
import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  type UsageProviderKind,
} from "@t3tools/contracts";
import { makeWindow } from "@t3tools/shared/usageFormat";
import {
  collectExternalUsageLinks,
  collectLimitAccounts,
  collectLimitPools,
} from "@t3tools/shared/usageLimits";
import { Link } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { providerClients } from "../../components/settings/providerDriverMeta";
import { useSettingsScope } from "../../components/settings/SettingsScopeContext";
import {
  SettingsPageContainer,
  useSettingsSearchTargetId,
} from "../../components/settings/settingsLayout";
import { useSearchableSetting } from "../../components/settings/settingsSearch";
import { Button } from "../../components/ui/button";
import { RefreshIcon } from "../../components/ui/refresh-icon";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Switch } from "../../components/ui/switch";
import { UsagePriceOverrides } from "../../components/usage/UsagePriceOverrides";
import { PROVIDER_PRESENTATION } from "../../components/usage/usageProviders";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { useUsage } from "../../state/usage";
import { useSilanSpacesState } from "../spaces";
import {
  aggregateUnifiedSilanUsage,
  type SilanUsagePeriod,
  type SilanUsageSample,
} from "./silanUsage.logic";
import { formatSilanCompactTokens, formatSilanCostUsd } from "./silanUsageFormat.logic";
import {
  SilanUsageBreakdownSection,
  type SilanUsageBreakdownTab,
} from "./SilanUsageBreakdownSection";
import { SilanUsageOverviewCard } from "./SilanUsageOverviewCard";
import { buildSilanUsageRequestRows } from "./silanUsageRequests.logic";
import { SilanUsageRequestsSection } from "./SilanUsageRequestsSection";
import {
  SilanUsageQuotasSection,
  UsageLimitHubsSection,
  collectFriendlyQuotaFailures,
} from "./SilanUsageQuotasSection";
import "./silanSettings.css";

const MAX_INSPECTED_CONVERSATIONS = 40;
const INCLUDE_LOCAL_CLI_STORAGE_KEY = "silan:usage-include-local-cli:v1";

function readIncludeLocalCliPref(): boolean {
  try {
    const raw = window.localStorage.getItem(INCLUDE_LOCAL_CLI_STORAGE_KEY);
    if (raw === "false") return false;
    return true;
  } catch {
    return true;
  }
}

function writeIncludeLocalCliPref(value: boolean): void {
  try {
    window.localStorage.setItem(INCLUDE_LOCAL_CLI_STORAGE_KEY, value ? "true" : "false");
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

const silanUsageSamplesAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (
      get,
    ): {
      readonly loading: boolean;
      readonly samples: ReadonlyArray<SilanUsageSample>;
      readonly botAvatarById: ReadonlyMap<
        string,
        NonNullable<
          AsyncResult.AsyncResult.Success<
            ReturnType<typeof silan.botRosterAtom> extends Atom.Atom<infer R> ? R : never
          >["bots"][number]["avatar"]
        >
      >;
    } => {
      const readiness = get(silan.readinessAtom(environmentId));
      if (readiness.status !== "ready") {
        return { loading: readiness.status === "loading", samples: [], botAvatarById: new Map() };
      }

      const listResult = get(silan.listAtom(environmentId));
      const state = get(silan.stateAtom(environmentId));
      const botRosterResult = get(silan.botRosterAtom(environmentId));
      const bots = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value.bots : [];
      const botsById = new Map(bots.map((bot) => [bot.id, bot] as const));
      const botAvatarById = new Map(
        bots.flatMap((bot) => (bot.avatar ? [[bot.id, bot.avatar] as const] : [])),
      );
      const settings = get(serverEnvironment.settingsValueAtom(environmentId));
      const silanModelName =
        settings?.silanModel?.model ?? settings?.textGenerationModelSelection.model ?? "";
      const silanBaseUrl = settings?.silanModel?.baseUrl ?? "";
      const isLocalSilanModel =
        silanBaseUrl.includes("localhost") ||
        silanBaseUrl.includes("127.0.0.1") ||
        silanBaseUrl.includes(":11434");
      const silanProviderLabel = isLocalSilanModel
        ? silanBaseUrl.includes(":11434")
          ? "Ollama"
          : "Local"
        : "Silan";

      const samples: SilanUsageSample[] = [];
      let waitingDetails = listResult.waiting && state.conversations.length === 0;
      const recentConversations = state.conversations.slice(0, MAX_INSPECTED_CONVERSATIONS);

      for (const conversation of recentConversations) {
        const detailLoad = get(silan.detailAtom(environmentId, conversation.id));
        if (detailLoad.waiting) waitingDetails = true;
        const detail = state.details.get(conversation.id);
        const runs = get(silan.runs(environmentId)(conversation.id));
        const spaceId = conversation.spaceId ?? null;

        for (const message of detail?.messages ?? []) {
          const run = runs.get(message.id);
          if (!run?.usage) continue;
          const runModel = run.model ?? silanModelName;
          samples.push({
            actorId: "silan-self",
            actorLabel: "Silan",
            actorSubtitle: runModel,
            isSilanSelf: true,
            sourceKind: isLocalSilanModel ? "local" : "silan",
            providerLabel: silanProviderLabel,
            model: runModel || undefined,
            spaceId,
            requestId: run.id,
            requestKind: run.origin === "coordinator_continuation" ? "background" : "reply",
            conversationTitle: conversation.title,
            occurredAt: message.createdAt,
            modelCalls: run.usage.modelCalls,
            inputTokens: run.usage.inputTokens,
            outputTokens: run.usage.outputTokens,
            cachedInputTokens: run.usage.cachedInputTokens,
            costUsd: run.usage.costUsd,
          });
        }

        const workResult = get(silan.workAtom(environmentId, conversation.id));
        if (AsyncResult.isSuccess(workResult)) {
          for (const work of workResult.value.works) {
            const delegation = work.delegation;
            if (!delegation) continue;
            const tokenUsage = delegation.usage?.tokens;
            const snapshot = delegation.usage?.snapshot;
            const inputTokens = tokenUsage?.inputTokens ?? snapshot?.inputTokens;
            const outputTokens = tokenUsage?.outputTokens ?? snapshot?.outputTokens;
            if (inputTokens === undefined && outputTokens === undefined) {
              continue;
            }
            const bot = work.botId ? botsById.get(work.botId) : undefined;
            const runnerName =
              providerClients.get(delegation.instanceId as never)?.label ??
              String(delegation.instanceId);
            const modelName = delegation.actualModel ?? delegation.model;
            samples.push({
              actorId: bot ? `bot:${bot.id}` : `runner:${delegation.instanceId}`,
              actorLabel: bot ? bot.name : runnerName,
              actorSubtitle: modelName ? `${runnerName} · ${modelName}` : runnerName,
              isSilanSelf: false,
              sourceKind: bot ? "bot" : "cli",
              providerLabel: runnerName,
              model: modelName,
              spaceId: work.spaceId ?? spaceId,
              botId: bot?.id ?? null,
              requestId: work.id,
              requestKind: "delegation",
              conversationTitle: conversation.title,
              occurredAt: delegation.finishedAt ?? delegation.startedAt ?? delegation.requestedAt,
              modelCalls: 1,
              inputTokens: inputTokens ?? 0,
              outputTokens: outputTokens ?? 0,
              cachedInputTokens: tokenUsage?.cachedInputTokens ?? snapshot?.cachedInputTokens,
              costUsd: undefined,
            });
          }
        }
      }

      return { loading: waitingDetails && samples.length === 0, samples, botAvatarById };
    },
  ),
);

export function SilanUsageSettingsPanel() {
  const { environment, scope } = useSettingsScope();
  const gt = useGT();

  if (!environment) {
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">
          {scope.kind === "environment"
            ? gt("Reconnect {label} to inspect its usage.", { label: scope.label })
            : gt("Connect a computer to view usage.")}
        </p>
      </SettingsPageContainer>
    );
  }

  return (
    <SettingsPageContainer className="gap-6">
      <EnvironmentUnifiedUsageSettings
        key={environment.environmentId}
        environmentId={environment.environmentId}
        environmentLabel={environment.label}
      />
    </SettingsPageContainer>
  );
}

function EnvironmentUnifiedUsageSettings({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const searchTargetId = useSettingsSearchTargetId();
  const { connectedEnvironments, selectScope } = useSettingsScope();
  const settings = useEnvironmentSettings(environmentId);
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });

  const [period, setPeriod] = useState<SilanUsagePeriod>("7d");
  const [breakdownTab, setBreakdownTab] = useState<SilanUsageBreakdownTab>("actor");
  const [includeLocalCli, setIncludeLocalCli] = useState<boolean>(readIncludeLocalCliPref);
  const [priceOverridesOpen, setPriceOverridesOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [referenceNow, setReferenceNow] = useState(() => new Date());
  const [usageWindow, setUsageWindow] = useState(() => makeWindow(7, referenceNow, "day"));
  const [selectedEnvSet] = useState<ReadonlySet<EnvironmentId>>(() => new Set([environmentId]));
  const cliUsageView = useUsage(usageWindow, selectedEnvSet);
  const {
    loading: silanLoading,
    samples,
    botAvatarById,
  } = useAtomValue(silanUsageSamplesAtom(environmentId));
  const spacesState = useSilanSpacesState(environmentId);
  const spaceTitleById = new Map<string, string>(
    spacesState.spaces.map((space) => [space.id, space.title] as const),
  );
  const enrichedSamples: ReadonlyArray<SilanUsageSample> = samples.map((sample) =>
    sample.spaceId && !sample.spaceTitle
      ? { ...sample, spaceTitle: spaceTitleById.get(sample.spaceId) ?? null }
      : sample,
  );

  const summary = aggregateUnifiedSilanUsage({
    samples: enrichedSamples,
    localCliUsage: cliUsageView.shown?.merged ?? null,
    includeLocalCli,
    period,
    referenceNow,
    providerLabelForKind: (provider: UsageProviderKind) =>
      PROVIDER_PRESENTATION[provider]?.label ?? String(provider),
  });

  const requestRows = buildSilanUsageRequestRows({
    samples: enrichedSamples,
    period,
    referenceNow,
  });

  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const envPresentations = new Map([...presentations].filter(([id]) => id === environmentId));
  const limitsNow = referenceNow.getTime();
  const limitPools = collectLimitPools(collectLimitAccounts(envPresentations), limitsNow);
  const quotaFailures = collectFriendlyQuotaFailures(envPresentations);
  const externalUsageLinks = collectExternalUsageLinks(envPresentations);

  const isLoading = silanLoading || (includeLocalCli && cliUsageView.isPending);

  const handleRefreshAll = () => {
    setRefreshing(true);
    const now = new Date();
    setReferenceNow(now);
    const nextWindow = makeWindow(
      period === "30d" ? 30 : period === "24h" ? 1 : 7,
      now,
      period === "24h" ? "hour" : "day",
    );
    setUsageWindow(nextWindow);
    void Promise.allSettled([
      cliUsageView.refresh(nextWindow),
      canManageProviders
        ? refreshUsageLimits(
            environmentId,
            () => refreshProviders({ environmentId, input: {} }),
            false,
          )
        : Promise.resolve(),
    ]).finally(() => {
      setRefreshing(false);
    });
  };

  const handleRetryQuotas = () => {
    setRefreshing(true);
    setReferenceNow(new Date());
    void refreshUsageLimits(
      environmentId,
      () => refreshProviders({ environmentId, input: {} }),
      false,
    ).finally(() => {
      setRefreshing(false);
    });
  };

  const handlePeriodChange = (nextPeriod: SilanUsagePeriod) => {
    setPeriod(nextPeriod);
    setUsageWindow(
      makeWindow(
        nextPeriod === "30d" ? 30 : nextPeriod === "24h" ? 1 : 7,
        referenceNow,
        nextPeriod === "24h" ? "hour" : "day",
      ),
    );
  };

  const handleToggleIncludeLocalCli = (checked: boolean) => {
    setIncludeLocalCli(checked);
    writeIncludeLocalCliPref(checked);
  };

  const periodLabel =
    period === "24h"
      ? gt("last 24 hours")
      : period === "30d"
        ? gt("last 30 days")
        : gt("last 7 days");

  const silanModelLabel = settings.silanModel?.model ?? settings.textGenerationModelSelection.model;
  const cliProviderCount = cliUsageView.shown?.merged.providers.length ?? 0;
  const hubCount = Object.keys(settings.usageLimitSources).length;
  const hasQuotaSection =
    limitPools.length > 0 || quotaFailures.length > 0 || externalUsageLinks.length > 0;
  const forceOpenSources = searchTargetId === setting("usage-providers").id;

  return (
    <div id={setting("silan-usage").id} className="flex flex-col gap-6 pb-8">
      {/* Header row: title + period switch + multi-machine selector (only when >1 machines) + refresh */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1
            data-silan-settings-display=""
            className="text-xl leading-7 font-medium tracking-tight text-foreground"
          >
            <T>Usage</T>
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label={gt("Usage period")}
            className="inline-flex items-center gap-4"
          >
            {(
              [
                ["24h", gt("24 hours")],
                ["7d", gt("7 days")],
                ["30d", gt("30 days")],
              ] as const
            ).map(([value, label]) => {
              const active = period === value;
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handlePeriodChange(value)}
                  className={cn(
                    "relative cursor-pointer px-0.5 py-1.5 text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    active
                      ? "font-medium text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:bg-primary"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {connectedEnvironments.length > 1 ? (
            <Select
              value={environmentId}
              onValueChange={(nextId) => {
                if (typeof nextId === "string" && nextId.length > 0) {
                  selectScope({ machine: nextId as EnvironmentId });
                }
              }}
            >
              <SelectTrigger aria-label={gt("Machine")} size="sm" className="min-w-28">
                <SelectValue>{environmentLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {connectedEnvironments.map((env) => (
                  <SelectItem key={env.environmentId} value={env.environmentId}>
                    {env.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}

          <Button
            size="icon-xs"
            variant="outline"
            aria-label={gt("Refresh usage and quotas")}
            disabled={refreshing}
            onClick={() => void handleRefreshAll()}
          >
            <RefreshIcon refreshing={refreshing} size="sm" />
          </Button>
        </div>
      </header>

      {/* Main Overview: Empty State vs Priced / Token-Only Hero + Chart + Breakdown */}
      {summary.mode === "empty" && !isLoading ? (
        <section
          aria-label={gt("Empty usage state")}
          className="flex flex-col items-center justify-center rounded-xl bg-silan-mist px-6 py-11 text-center"
        >
          <h2 data-silan-settings-display="" className="text-base font-medium text-foreground">
            {gt("No usage recorded in the {period}", { period: periodLabel })}
          </h2>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <Button size="sm" render={<Link to="/silan" />}>
              <T>Back to chat</T>
            </Button>
            {period !== "30d" ? (
              <Button size="sm" variant="outline" onClick={() => handlePeriodChange("30d")}>
                <T>Switch to last 30 days</T>
              </Button>
            ) : null}
          </div>
        </section>
      ) : (
        <>
          {/* Section 1: Spend / Token Overview Hero Card */}
          <SilanUsageOverviewCard
            key={period}
            summary={summary}
            period={period}
            periodLabel={periodLabel}
            isLoading={isLoading}
          />

          {/* Section 2: Breakdown (By Actor & Source / By Model / By Space) */}
          <SilanUsageBreakdownSection
            summary={summary}
            breakdownTab={breakdownTab}
            onSelectTab={setBreakdownTab}
            botAvatarById={botAvatarById}
            silanModelLabel={silanModelLabel}
          />

          <SilanUsageRequestsSection
            key={`requests-${period}`}
            rows={requestRows}
            period={period}
            referenceNow={referenceNow}
          />
        </>
      )}

      {/* Section 3: Subscription Quotas (only rendered when limits / failures / external links exist) */}
      {hasQuotaSection ? (
        <SilanUsageQuotasSection
          limitPools={limitPools}
          quotaFailures={quotaFailures}
          externalUsageLinks={externalUsageLinks}
          limitsNow={limitsNow}
          refreshing={refreshing}
          canManageProviders={canManageProviders}
          onRetryQuotas={() => void handleRetryQuotas()}
        />
      ) : null}

      {/* Section 4: Engineering Details (Both Collapsed by Default) */}
      <section className="space-y-3">
        {/* Collapsed Card 1: Token Breakdown & Reference Prices */}
        {summary.mode !== "empty" ? (
          <details
            data-silan-usage-details=""
            className="group rounded-xl bg-(--silan-paper) ring-1 ring-inset ring-border"
          >
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-3 text-xs outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
              <span className="flex items-center gap-2 font-medium text-foreground">
                <ChevronRightIcon
                  className="size-3.5 text-muted-foreground transition-transform group-open:rotate-90"
                  aria-hidden
                />
                <T>Token breakdown & reference prices</T>
              </span>
              <span
                data-silan-settings-mono=""
                className="truncate text-muted-foreground tabular-nums"
              >
                {gt("Cache {cache} · Input {input} · Output {output}", {
                  cache: formatSilanCompactTokens(summary.tokenBreakdown.cachedInputTokens),
                  input: formatSilanCompactTokens(summary.tokenBreakdown.uncachedInputTokens),
                  output: formatSilanCompactTokens(summary.tokenBreakdown.outputTokens),
                })}
              </span>
            </summary>

            <div className="space-y-4 border-t border-border/70 px-4 py-3.5">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg bg-silan-mist p-3">
                  <div className="text-2xs text-muted-foreground">
                    <T>Cache read</T>
                  </div>
                  <div
                    data-silan-settings-mono=""
                    className="mt-1 text-sm font-medium text-foreground"
                  >
                    {formatSilanCompactTokens(summary.tokenBreakdown.cachedInputTokens)}
                  </div>
                </div>
                <div className="rounded-lg bg-silan-mist p-3">
                  <div className="text-2xs text-muted-foreground">
                    <T>Uncached input</T>
                  </div>
                  <div
                    data-silan-settings-mono=""
                    className="mt-1 text-sm font-medium text-foreground"
                  >
                    {formatSilanCompactTokens(summary.tokenBreakdown.uncachedInputTokens)}
                  </div>
                </div>
                <div className="rounded-lg bg-silan-mist p-3">
                  <div className="text-2xs text-muted-foreground">
                    <T>Output tokens</T>
                  </div>
                  <div
                    data-silan-settings-mono=""
                    className="mt-1 text-sm font-medium text-foreground"
                  >
                    {formatSilanCompactTokens(summary.tokenBreakdown.outputTokens)}
                  </div>
                </div>
                <div className="rounded-lg bg-silan-mist p-3">
                  <div className="text-2xs text-muted-foreground">
                    <T>Est. cache savings</T>
                  </div>
                  <div
                    data-silan-settings-mono=""
                    className="mt-1 text-sm font-medium text-foreground"
                  >
                    {formatSilanCostUsd(summary.tokenBreakdown.cacheSavingsUsd)}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="text-xs font-medium text-foreground">
                    <T>Custom model reference prices</T>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    <T>
                      Set per-million-token reference rates for custom or unpriced models to
                      estimate spend.
                    </T>
                  </p>
                </div>
                <Button size="xs" variant="outline" onClick={() => setPriceOverridesOpen(true)}>
                  <T>Edit reference prices</T>
                </Button>
              </div>
            </div>
          </details>
        ) : null}

        {/* Collapsed Card 2: Data Sources & Quota Aggregation Hubs */}
        <details
          id={setting("usage-providers").id}
          open={forceOpenSources ? true : undefined}
          data-silan-usage-details=""
          className="group rounded-xl bg-(--silan-paper) ring-1 ring-inset ring-border"
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-3 text-xs outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            <span className="flex items-center gap-2 font-medium text-foreground">
              <ChevronRightIcon
                className="size-3.5 text-muted-foreground transition-transform group-open:rotate-90"
                aria-hidden
              />
              <T>Data sources & quota hubs</T>
            </span>
            <span className="truncate text-muted-foreground tabular-nums">
              {gt("{providers} local providers · {hubs} hubs", {
                providers: includeLocalCli ? cliProviderCount : 0,
                hubs: hubCount,
              })}
            </span>
          </summary>

          <div className="divide-y divide-border/70 border-t border-border/70">
            <div className="flex items-center justify-between gap-4 px-4 py-3">
              <div className="min-w-0 space-y-0.5">
                <div className="text-xs font-medium text-foreground">
                  <T>Include local coding CLI usage</T>
                </div>
                <p className="text-xs text-muted-foreground">
                  <T>
                    Merge session transcripts from Claude Code, Codex, and other local coding
                    providers into the totals above.
                  </T>
                </p>
              </div>
              <Switch
                checked={includeLocalCli}
                onCheckedChange={handleToggleIncludeLocalCli}
                aria-label={gt("Include local coding CLI usage")}
              />
            </div>

            <UsageLimitHubsSection
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              sources={settings.usageLimitSources}
              readOnly={!canWriteSettings}
            />
          </div>
        </details>
      </section>

      {priceOverridesOpen ? (
        <UsagePriceOverrides
          usage={cliUsageView.selectedEnvironments}
          initialSelectedEnvironmentIds={selectedEnvSet}
          onOpenChange={setPriceOverridesOpen}
        />
      ) : null}
    </div>
  );
}
