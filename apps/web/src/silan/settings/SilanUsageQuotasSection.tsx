import {
  type EnvironmentId,
  PROVIDER_DISPLAY_NAMES,
  type ServerProvider,
  type UnifiedSettings,
} from "@t3tools/contracts";
import {
  CHATGPT_USAGE_URL,
  collectExternalUsageLinks,
  collectLimitAccounts,
  cursorUsageWindowDetails,
  displayLimitWindows,
  paceRemainingPercent,
  providersWithLimits,
  remainingPercent,
  type LimitPool,
} from "@t3tools/shared/usageLimits";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { T, useGT, useMessages, Var } from "gt-react";
import { AlertTriangleIcon, ExternalLinkIcon, PlusIcon, RotateCwIcon } from "lucide-react";
import { useState } from "react";

import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { AddUsageLimitSourceDialog } from "../../components/settings/AddUsageLimitSourceDialog";
import { providerClients } from "../../components/settings/providerDriverMeta";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Button } from "../../components/ui/button";
import { ResetCredits, barColor } from "../../components/usage/UsageLimits";
import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { ensureLocalApi } from "../../localApi";
import { classifyQuotaProbeError, type FriendlyQuotaErrorKind } from "./silanUsageFormat.logic";

const CLI_PROXY_NAME = "CLI Proxy";

export interface QuotaProbeFailure {
  readonly key: string;
  readonly driver: ServerProvider["driver"] | null;
  readonly label: string;
  readonly errorKind: FriendlyQuotaErrorKind;
}

export function collectFriendlyQuotaFailures(
  presentations: Parameters<typeof collectLimitAccounts>[0],
): ReadonlyArray<QuotaProbeFailure> {
  const failures: QuotaProbeFailure[] = [];
  const seen = new Set<string>();
  for (const [envId, presentation] of presentations) {
    const config = presentation.serverConfig;
    if (!config) continue;
    for (const provider of providersWithLimits(config.providers)) {
      const limits = provider.usageLimits;
      if (
        !limits ||
        limits.unavailable?.reason !== "probeFailed" ||
        limits.externalUsage !== undefined
      ) {
        continue;
      }
      const key = `${envId}:${provider.instanceId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const label =
        provider.displayName?.trim() ||
        PROVIDER_DISPLAY_NAMES[provider.driver] ||
        providerClients.get(provider.driver)?.label ||
        String(provider.driver);
      failures.push({
        key,
        driver: provider.driver,
        label,
        errorKind: classifyQuotaProbeError(limits.unavailable.message),
      });
    }
    for (const source of config.usageLimitSources ?? []) {
      if (!source.error || source.accounts.length > 0) continue;
      const key = `${envId}:hub:${source.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      failures.push({
        key,
        driver: null,
        label: source.label || CLI_PROXY_NAME,
        errorKind: classifyQuotaProbeError(source.error),
      });
    }
  }
  return failures;
}

export function SilanUsageQuotasSection({
  limitPools,
  quotaFailures,
  externalUsageLinks,
  limitsNow,
  refreshing,
  canManageProviders,
  onRetryQuotas,
}: {
  readonly limitPools: ReadonlyArray<LimitPool>;
  readonly quotaFailures: ReadonlyArray<QuotaProbeFailure>;
  readonly externalUsageLinks: ReturnType<typeof collectExternalUsageLinks>;
  readonly limitsNow: number;
  readonly refreshing: boolean;
  readonly canManageProviders: boolean;
  readonly onRetryQuotas: () => void;
}) {
  const gt = useGT();

  return (
    <section className="space-y-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-0.5">
        <h2 className="text-sm font-medium text-foreground">
          <T>Subscription quotas</T>
        </h2>
        <span className="text-xs text-muted-foreground">
          <T>Resets automatically on each provider cycle, separate from spend estimates</T>
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {limitPools.map((pool) => (
          <SilanQuotaPoolCard key={pool.driver} pool={pool} now={limitsNow} />
        ))}

        {quotaFailures.map((failure) => (
          <div
            key={failure.key}
            className="flex flex-col justify-between gap-3 rounded-xl bg-silan-mist p-4"
          >
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                {failure.driver ? (
                  <ProviderInstanceIcon
                    driverKind={failure.driver}
                    displayName={failure.label}
                    indicatorBackground="var(--silan-mist-surface)"
                    className="size-5"
                    iconClassName="size-4 text-foreground/80"
                  />
                ) : (
                  <AlertTriangleIcon className="size-4 text-warning" aria-hidden />
                )}
                <span className="text-sm font-medium text-foreground">{failure.label}</span>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {failure.errorKind === "auth"
                  ? gt(
                      "Could not read {provider} subscription quota. Your sign-in may have expired; usage totals above are unaffected.",
                      { provider: failure.label },
                    )
                  : failure.errorKind === "network"
                    ? gt(
                        "Could not reach {provider} to check subscription quota right now. Usage totals above are unaffected.",
                        { provider: failure.label },
                      )
                    : gt(
                        "Could not read {provider} subscription quota right now. Sign-in may have expired or the service is temporarily unavailable; usage totals above are unaffected.",
                        { provider: failure.label },
                      )}
              </p>
            </div>
            <div>
              <Button
                size="xs"
                variant="outline"
                disabled={refreshing || !canManageProviders}
                onClick={onRetryQuotas}
              >
                <RotateCwIcon className="size-3" aria-hidden />
                <T>Retry reading</T>
              </Button>
            </div>
          </div>
        ))}

        {externalUsageLinks.map((link) => (
          <div
            key={link.url}
            className="flex items-center justify-between gap-3 rounded-xl bg-silan-mist p-4"
          >
            <div className="min-w-0 space-y-1">
              <div className="text-sm font-medium text-foreground">{link.label}</div>
              <p className="truncate text-xs text-muted-foreground">
                {link.url === CHATGPT_USAGE_URL
                  ? gt("View subscription limits in ChatGPT with your connected account.")
                  : link.accounts.join(", ")}
              </p>
            </div>
            <Button
              size="xs"
              variant="outline"
              onClick={() => void ensureLocalApi().shell.openExternal(link.url)}
            >
              <T>Open</T>
              <ExternalLinkIcon className="size-3" aria-hidden />
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}

function SilanQuotaPoolCard({ pool, now }: { readonly pool: LimitPool; readonly now: number }) {
  const gt = useGT();
  const m = useMessages();
  const color = barColor(pool.driver);
  const label =
    PROVIDER_DISPLAY_NAMES[pool.driver] ??
    providerClients.get(pool.driver)?.label ??
    String(pool.driver);
  const windows = displayLimitWindows(pool);
  const planSubtitle =
    pool.accounts.length > 1
      ? gt("{count} accounts", { count: pool.accounts.length })
      : (pool.accounts[0]?.plan ?? pool.accounts[0]?.email ?? null);

  return (
    <div className="flex flex-col gap-3 rounded-xl bg-silan-mist p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <ProviderInstanceIcon
            driverKind={pool.driver}
            displayName={label}
            indicatorBackground="var(--silan-mist-surface)"
            className="size-5 shrink-0"
            iconClassName="size-4 text-foreground/80"
          />
          <span className="truncate text-sm font-medium text-foreground">{label}</span>
        </div>
        {planSubtitle ? (
          <span className="truncate text-2xs text-muted-foreground">{planSubtitle}</span>
        ) : null}
      </div>

      <div className="space-y-3">
        {windows.map((window) => {
          const details =
            pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool) : undefined;
          const windowTitle = details?.label === null ? label : (details?.label ?? window.label);
          const firstMember = window.members[0];
          const timeLeft = firstMember ? paceRemainingPercent(firstMember.window, now) : null;
          const resetsIn = firstMember ? formatResetsIn(firstMember.window, now, m) : null;
          const remaining =
            pool.accounts.length === 1 && firstMember
              ? remainingPercent(firstMember.window)
              : window.remainingPercent;

          return (
            <div key={`${window.kind}:${window.id}`} className="space-y-1.5">
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span className="truncate text-muted-foreground">{windowTitle}</span>
                <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
                  <span data-silan-settings-mono="" className="font-medium text-foreground">
                    {gt("{remaining}% left", { remaining })}
                  </span>
                  {resetsIn ? (
                    <span className="text-2xs text-muted-foreground">{resetsIn}</span>
                  ) : null}
                </span>
              </div>
              <div className="relative h-2 w-full rounded-full bg-foreground/10">
                {remaining > 0 ? (
                  <div
                    className="absolute inset-y-0 left-0 rounded-full"
                    style={{
                      width: `${Math.min(100, Math.max(0, remaining))}%`,
                      backgroundColor: color,
                    }}
                  />
                ) : null}
                {timeLeft !== null ? (
                  <span
                    aria-hidden="true"
                    className="absolute -inset-y-0.5 w-0.5 -translate-x-1/2 rounded-full bg-foreground/80"
                    style={{ left: `clamp(3px, ${timeLeft}%, calc(100% - 3px))` }}
                  />
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      {pool.accounts.map((account) =>
        account.redeem && account.limits.resetCredits ? (
          <ResetCredits
            key={account.key}
            environmentId={account.redeem.environmentId}
            input={account.redeem.input}
            credits={account.limits.resetCredits}
            now={now}
          />
        ) : null,
      )}
    </div>
  );
}

export function UsageLimitHubsSection({
  environmentId,
  environmentLabel,
  sources,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly sources: UnifiedSettings["usageLimitSources"];
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<{ readonly id: string; readonly label: string } | null>(
    null,
  );
  const entries = Object.entries(sources);

  return (
    <div className="px-4 py-3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="text-xs font-medium text-foreground">
            <T>Quota aggregation hubs (CLI Proxy)</T>
          </div>
          <p className="text-xs text-muted-foreground">
            <T>Connect an external CLI Proxy hub to track pooled subscription accounts.</T>
          </p>
        </div>
        {!readOnly ? (
          <Button size="xs" variant="outline" onClick={() => setAdding(true)}>
            <PlusIcon className="size-3" aria-hidden />
            <T>Add hub</T>
          </Button>
        ) : null}
      </div>

      {entries.length > 0 ? (
        <div className="mt-3 divide-y divide-border/60 rounded-lg bg-silan-mist">
          {entries.map(([id, source]) => {
            const label = source.label?.trim() || source.url;
            return (
              <div key={id} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                <div className="min-w-0">
                  <div className="truncate font-medium text-foreground">{label}</div>
                  <div className="truncate text-2xs text-muted-foreground">
                    {source.enabled
                      ? CLI_PROXY_NAME
                      : gt("{name} · Disabled", { name: CLI_PROXY_NAME })}
                    {label !== source.url ? ` · ${source.url}` : ""}
                  </div>
                </div>
                {!readOnly ? (
                  <Button size="xs" variant="ghost" onClick={() => setRemoving({ id, label })}>
                    <T>Remove</T>
                  </Button>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">
          <T>No quota hubs configured.</T>
        </p>
      )}

      {adding && !readOnly ? (
        <AddUsageLimitSourceDialog
          open
          onOpenChange={setAdding}
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          sources={sources}
        />
      ) : null}

      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Remove <Var>{removing?.label ?? ""}</Var>?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                The hub's management key is deleted from this server. Its accounts leave the
                subscription quotas view; the hub itself is untouched.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                if (removing) {
                  void updateSettings({ usageLimitSources: { [removing.id]: null } });
                }
                setRemoving(null);
              }}
            >
              <T>Remove hub</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
