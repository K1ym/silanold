import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthTerminalOperateScope,
  type EnvironmentId,
  type ProviderInstanceId,
  type SilanCodingProviderSetupCard,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { usePersistEnvironmentProviderInstanceMutation } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { turnedOnInstance } from "../../onboarding/welcomePage.logic";
import { silanIconSmallUrl } from "../../silan/onboarding/SilanBrandMarks";
import "../../silan/onboarding/silanOnboarding.css";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { AddProviderDialog } from "../settings/AddProviderDialog";
import { AddProviderInstanceDialog } from "../settings/AddProviderInstanceDialog";
import { Button } from "../ui/button";
import { SilanModelEffortLinearGauges } from "../../silan/onboarding/modelCard/SilanModelEffortLinearGauges";
import {
  buildCodingProviderSetupRows,
  extractCodingProviderSetupCard,
  resolveCodingProviderEffortTarget,
  type CodingProviderSetupReadyItem,
  type CodingProviderSetupRow,
} from "./CodingProviderSetupCard.logic";
import { UnifiedProviderSetupRow } from "./codingProviderSetup/UnifiedProviderSetupRow";

export { extractCodingProviderSetupCard };
export type { CodingProviderSetupReadyItem };

interface CodingProviderSetupCardProps {
  readonly environmentId: EnvironmentId;
  /** `"onboarding"` matches Prototype 06; `"chat"` is inline delegation; `"modal"` is embedded in Create Bot. */
  readonly variant: "onboarding" | "chat" | "modal";
  readonly card?: SilanCodingProviderSetupCard | null | undefined;
  readonly botName?: string | undefined;
  /** Fires once when at least one coding provider transitions into ready state. */
  readonly onReady?:
    | ((readyProviders: ReadonlyArray<CodingProviderSetupReadyItem>) => void)
    | undefined;
  /** Optional continuation CTA (e.g. resume drafting a Bot in chat once ready). */
  readonly onContinue?:
    | ((readyProviders: ReadonlyArray<CodingProviderSetupReadyItem>) => void)
    | undefined;
  readonly continueLabel?: ReactNode | undefined;
  readonly footerSlot?: ReactNode | undefined;
  readonly className?: string | undefined;
}

export function CodingProviderSetupCard({
  environmentId,
  variant,
  card,
  botName,
  onReady,
  onContinue,
  continueLabel,
  footerSlot,
  className,
}: CodingProviderSetupCardProps) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const effectiveEnvironmentId = card?.environmentId ?? environmentId;
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(effectiveEnvironmentId));
  const providers = useAtomValue(serverEnvironment.providersValueAtom(effectiveEnvironmentId));
  // Subscribing keeps live discovery updates flowing while the setup surface is open.
  useAtomValue(serverEnvironment.providerDiscoveriesAtom(effectiveEnvironmentId));
  const canManageProviders = useEnvironmentScope(effectiveEnvironmentId, AuthProvidersManageScope);
  const canOperateTerminal = useEnvironmentScope(effectiveEnvironmentId, AuthTerminalOperateScope);
  const canRefresh = useEnvironmentScope(effectiveEnvironmentId, AuthOrchestrationReadScope);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const discoverProviders = useAtomCommand(serverEnvironment.discoverProviders, {
    reportFailure: false,
  });
  const updateServerSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
  });
  const persistProviderInstance =
    usePersistEnvironmentProviderInstanceMutation(effectiveEnvironmentId);

  const [checking, setChecking] = useState(false);
  const [togglingId, setTogglingId] = useState<ProviderInstanceId | null>(null);
  const [expandedAuthId, setExpandedAuthId] = useState<ProviderInstanceId | null>(null);
  const [terminalOpenId, setTerminalOpenId] = useState<ProviderInstanceId | null>(null);
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [advancedWizardOpen, setAdvancedWizardOpen] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);

  const environmentLabel =
    environments.find((candidate) => candidate.environmentId === effectiveEnvironmentId)?.label ??
    gt("this computer");
  const resolvedBotName = botName?.trim() || card?.requestedBotName?.trim() || undefined;
  const livePlatformOs = serverConfig?.environment.platform.os;
  const platformOs =
    livePlatformOs && livePlatformOs !== "unknown"
      ? livePlatformOs
      : (card?.platformOs ?? "unknown");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- trigger throttled local CLI discovery on mount
  useEffect(() => {
    if (!readEnvironmentScope(effectiveEnvironmentId, AuthProvidersManageScope)) return;
    void discoverProviders({ environmentId: effectiveEnvironmentId, input: {} });
  }, [discoverProviders, effectiveEnvironmentId]);

  const { rows, readyProviders, availableCount, isScanning } = buildCodingProviderSetupRows({
    providers,
    settings: serverConfig?.settings,
    serverConfig,
    policy: serverConfig?.managedPolicy,
    card,
  });
  const isReady = readyProviders.length > 0;

  const activeInstanceIds = new Set<ProviderInstanceId>(
    rows.filter((row) => row.installed || row.enabled).map((row) => row.instanceId),
  );

  const notifiedReadyRef = useRef(false);
  const notifyReady = useEffectEvent((ready: ReadonlyArray<CodingProviderSetupReadyItem>) => {
    onReady?.(ready);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notifies outer flow once when any coding provider becomes ready
  useEffect(() => {
    if (isReady && !notifiedReadyRef.current) {
      notifiedReadyRef.current = true;
      notifyReady(readyProviders);
    } else if (!isReady) {
      notifiedReadyRef.current = false;
    }
  }, [isReady, readyProviders]);

  const handleRecheck = async () => {
    if (checking || !canRefresh) return;
    setChecking(true);
    setRowError(null);
    if (canManageProviders) {
      await discoverProviders({ environmentId: effectiveEnvironmentId, input: { force: true } });
    }
    await refreshProviders({ environmentId: effectiveEnvironmentId, input: {} });
    setChecking(false);
  };

  const handleToggleEnabled = async (row: CodingProviderSetupRow, nextEnabled: boolean) => {
    if (!serverConfig || !canManageProviders || togglingId !== null) return;
    setTogglingId(row.instanceId);
    setRowError(null);
    const existing = serverConfig.settings.providerInstances[row.instanceId] ?? {
      driver: row.driver,
    };
    const nextInstance = nextEnabled ? turnedOnInstance(existing) : { ...existing, enabled: false };
    const result = await persistProviderInstance({
      operation: "upsert",
      instanceId: row.instanceId,
      instance: nextInstance,
    });
    setTogglingId(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const cause = squashAtomCommandFailure(result);
        setRowError(
          cause instanceof Error
            ? cause.message
            : nextEnabled
              ? gt("Could not enable provider.")
              : gt("Could not disable provider."),
        );
      }
      return;
    }
    if (!nextEnabled && expandedAuthId === row.instanceId) {
      setExpandedAuthId(null);
    }
    void refreshProviders({
      environmentId: effectiveEnvironmentId,
      input: { instanceId: row.instanceId },
    });
  };

  const switchToLocalVersion = async (row: CodingProviderSetupRow) => {
    if (!canManageProviders) return;
    setRowError(null);
    const existing = serverConfig?.settings.providerInstances[row.instanceId];
    if (existing?.config !== null && typeof existing?.config === "object") {
      const nextConfig = { ...(existing.config as Record<string, unknown>) };
      let changed = false;
      if (row.driver === "codex" && nextConfig.setupMode === "managed") {
        nextConfig.setupMode = "existing";
        changed = true;
      }
      if ("binaryPath" in nextConfig && nextConfig.binaryPath) {
        delete nextConfig.binaryPath;
        changed = true;
      }
      if (changed) {
        const { config: _omit, ...rest } = existing;
        await persistProviderInstance({
          operation: "upsert",
          instanceId: row.instanceId,
          instance: {
            ...rest,
            enabled: true,
            ...(Object.keys(nextConfig).length > 0 ? { config: nextConfig } : {}),
          },
        });
      }
    }
    await discoverProviders({ environmentId: effectiveEnvironmentId, input: { force: true } });
    if (canRefresh) {
      await refreshProviders({
        environmentId: effectiveEnvironmentId,
        input: { instanceId: row.instanceId },
      });
    }
  };

  const readyNames = readyProviders.map((entry) => entry.displayName).join(" · ");

  const addDialogs = (
    <>
      {addDialogOpen && canManageProviders ? (
        <AddProviderDialog
          open
          isNarrow={false}
          environmentId={effectiveEnvironmentId}
          activeInstanceIds={activeInstanceIds}
          serverProviders={providers ?? []}
          onOpenChange={setAddDialogOpen}
          onAdded={(instanceId) => {
            void refreshProviders({
              environmentId: effectiveEnvironmentId,
              input: { instanceId },
            });
          }}
          onOpenAdvancedWizard={() => setAdvancedWizardOpen(true)}
        />
      ) : null}
      {advancedWizardOpen && canManageProviders ? (
        <AddProviderInstanceDialog
          open
          environmentId={effectiveEnvironmentId}
          environmentLabel={environmentLabel}
          onOpenChange={setAdvancedWizardOpen}
          onCreated={(instanceId) => {
            void refreshProviders({
              environmentId: effectiveEnvironmentId,
              input: { instanceId },
            });
          }}
        />
      ) : null}
    </>
  );

  // Chat delegation & Create Bot modal collapse cleanly once a coding provider is ready.
  if (isReady && variant !== "onboarding") {
    const primaryEffortTarget =
      rows
        .map((row) =>
          resolveCodingProviderEffortTarget(row, serverConfig?.settings.defaultModelSelection),
        )
        .find((target) => target !== null) ?? null;

    return (
      <section
        data-silan-provider-setup-card={variant}
        data-ready="true"
        aria-label={gt("Coding tools ready")}
        className={cn(
          variant === "chat"
            ? "flex flex-col gap-3 rounded-xl bg-(--silan-protagonist-bg) px-4 py-3.5 ring-1 ring-inset ring-(--silan-protagonist-border)"
            : "flex flex-col gap-2.5 rounded-xl bg-(--silan-side-panel) px-3.5 py-3 ring-1 ring-inset ring-border",
          className,
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-(--silan-paper) ring-1 ring-inset ring-border">
              <ProviderInstanceIcon
                driverKind={readyProviders[0]!.driver}
                displayName={readyProviders[0]!.displayName}
                badgeContent="none"
                iconClassName="size-4"
              />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-sm leading-5 font-medium text-foreground">
                <span className="size-1.5 shrink-0 rounded-full bg-silan-ok" aria-hidden="true" />
                <span className="truncate">
                  <T>Coding tool ready</T>
                </span>
              </div>
              <div className="truncate text-xs leading-4.5 text-muted-foreground">{readyNames}</div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {onContinue ? (
              <Button
                type="button"
                size="xs"
                variant="default"
                onClick={() => onContinue(readyProviders)}
              >
                <span>
                  {continueLabel ??
                    (resolvedBotName
                      ? gt("Continue creating “{name}”", { name: resolvedBotName })
                      : gt("Continue"))}
                </span>
                <ArrowRightIcon className="size-3 shrink-0" aria-hidden="true" />
              </Button>
            ) : null}
            <Link
              to="/settings/providers"
              search={{ environmentId: effectiveEnvironmentId }}
              className="inline-flex h-7 items-center gap-1 rounded-lg bg-(--silan-paper) px-2.5 text-xs font-medium whitespace-nowrap text-primary ring-1 ring-inset ring-border transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span>
                <T>Settings → Coding providers</T>
              </span>
              <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
            </Link>
          </div>
        </div>
        {primaryEffortTarget ? (
          <div className="border-t border-border/60 pt-2.5">
            <SilanModelEffortLinearGauges
              mode="descriptors"
              compact
              modelId={primaryEffortTarget.modelSlug}
              modelTitle={primaryEffortTarget.modelName}
              descriptors={primaryEffortTarget.descriptors}
              options={primaryEffortTarget.currentOptions}
              disabled={!canManageProviders}
              onOptionsChange={(nextOptions) => {
                void updateServerSettings({
                  environmentId: effectiveEnvironmentId,
                  input: {
                    patch: {
                      defaultModelSelection: {
                        instanceId: primaryEffortTarget.instanceId,
                        model: primaryEffortTarget.modelSlug,
                        options: [...nextOptions],
                      },
                    },
                  },
                });
              }}
            />
          </div>
        ) : null}
        {footerSlot}
      </section>
    );
  }

  const providerList = (
    <div className="flex flex-col gap-2">
      {rows.map((row) => (
        <UnifiedProviderSetupRow
          key={row.instanceId}
          environmentId={effectiveEnvironmentId}
          environmentLabel={environmentLabel}
          row={row}
          serverConfig={serverConfig}
          platformOs={platformOs}
          canManageProviders={canManageProviders}
          canOperateTerminal={canOperateTerminal}
          canRefresh={canRefresh}
          checking={checking}
          toggling={togglingId === row.instanceId}
          authExpanded={expandedAuthId === row.instanceId}
          terminalOpen={terminalOpenId === row.instanceId}
          onToggleEnabled={(checked) => void handleToggleEnabled(row, checked)}
          onToggleAuth={() => {
            setTerminalOpenId(null);
            setExpandedAuthId((current) => (current === row.instanceId ? null : row.instanceId));
          }}
          onToggleTerminal={() => {
            setExpandedAuthId(null);
            setTerminalOpenId((current) => (current === row.instanceId ? null : row.instanceId));
          }}
          onRecheck={() => void handleRecheck()}
          onUseLocalVersion={() => void switchToLocalVersion(row)}
          onCommandFinished={() =>
            void refreshProviders({
              environmentId: effectiveEnvironmentId,
              input: { instanceId: row.instanceId },
            })
          }
          onError={setRowError}
        />
      ))}
    </div>
  );

  if (variant === "onboarding") {
    const headline = isScanning
      ? gt("Scanning for coding providers on this device…")
      : availableCount > 0
        ? gt("{count} available on this device", { count: availableCount })
        : gt("No coding providers found on this device");
    const subtitle = isScanning
      ? null
      : availableCount > 0
        ? gt("Detected and enabled automatically; install more in one click, or start right away.")
        : gt(
            "Install one below in a single click, enable built-in support, or skip for now and add later in Settings.",
          );

    return (
      <section
        data-silan-provider-setup-card="onboarding"
        data-available-count={availableCount}
        aria-label={headline}
        className={cn("flex flex-col gap-3", className)}
      >
        <div className="space-y-0.5">
          <h2 className="text-base leading-6 font-medium text-foreground">{headline}</h2>
          {subtitle ? (
            <p className="text-xs leading-4.5 text-muted-foreground">{subtitle}</p>
          ) : null}
        </div>

        {providerList}

        {rowError ? (
          <p role="alert" className="text-xs leading-4.5 text-destructive-foreground">
            {rowError}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          {canManageProviders ? (
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              onClick={() => setAddDialogOpen(true)}
            >
              <PlusIcon className="size-3.5" aria-hidden="true" />
              <T>Add more providers</T>
            </Button>
          ) : (
            <span />
          )}
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            disabled={checking || !canRefresh}
            onClick={() => void handleRecheck()}
          >
            <RefreshCwIcon
              className={cn("size-3", checking && "animate-spin")}
              aria-hidden="true"
            />
            <T>Scan again</T>
          </Button>
        </div>

        {footerSlot}
        {addDialogs}
      </section>
    );
  }

  if (variant === "modal") {
    return (
      <section
        data-silan-provider-setup-card="modal"
        data-ready="false"
        aria-label={gt("Set up a coding tool")}
        className={cn("flex flex-col gap-2.5", className)}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <span className="text-sm leading-5 font-medium text-foreground">
              {availableCount > 0
                ? gt("{count} available on this device", { count: availableCount })
                : gt("A coding tool is needed to run this Bot")}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {!canOperateTerminal ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={checking || !canRefresh}
                onClick={() => void handleRecheck()}
              >
                <RefreshCwIcon
                  className={cn("size-3", checking && "animate-spin")}
                  aria-hidden="true"
                />
                <T>Check again</T>
              </Button>
            ) : null}
            <Link
              to="/settings/providers"
              search={{ environmentId: effectiveEnvironmentId }}
              className="inline-flex items-center gap-0.5 text-xs font-medium whitespace-nowrap text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span>
                <T>Go to Settings → Coding providers</T>
              </span>
              <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
            </Link>
          </div>
        </div>

        {providerList}

        {rowError ? (
          <p role="alert" className="text-xs leading-4.5 text-destructive-foreground">
            {rowError}
          </p>
        ) : null}

        {canManageProviders ? (
          <div className="flex items-center justify-start">
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              onClick={() => setAddDialogOpen(true)}
            >
              <PlusIcon className="size-3.5" aria-hidden="true" />
              <T>Add more providers</T>
            </Button>
          </div>
        ) : null}

        {footerSlot}
        {addDialogs}
      </section>
    );
  }

  return (
    <section
      data-silan-provider-setup-card="chat"
      data-ready="false"
      aria-label={gt("Set up a coding tool")}
      className={cn(
        "flex flex-col gap-3 rounded-xl bg-(--silan-protagonist-bg) px-4 py-3.5 ring-1 ring-inset ring-(--silan-protagonist-border)",
        className,
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <img src={silanIconSmallUrl} alt="" className="size-6 shrink-0" />
          <div className="min-w-0">
            <div className="text-sm leading-5 font-medium text-foreground">
              {availableCount > 0 ? (
                gt("{count} available on this device", { count: availableCount })
              ) : (
                <T>Set up a coding tool</T>
              )}
            </div>
            <p className="text-xs leading-4.5 text-muted-foreground">
              <T>Runs only when you click; sign-in and keys stay off the model.</T>
            </p>
          </div>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-(--silan-paper) px-2 py-0.5 text-2xs font-medium text-muted-foreground ring-1 ring-inset ring-border">
          <ShieldIcon className="size-3 shrink-0" aria-hidden="true" />
          <span>
            <T>Local user action</T>
          </span>
        </span>
      </div>

      {providerList}

      {rowError ? (
        <p role="alert" className="text-xs leading-4.5 text-destructive-foreground">
          {rowError}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2.5 pt-0.5">
        <div className="flex flex-wrap items-center gap-2">
          {canManageProviders ? (
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              onClick={() => setAddDialogOpen(true)}
            >
              <PlusIcon className="size-3.5" aria-hidden="true" />
              <T>Add more providers</T>
            </Button>
          ) : null}
          <span className="text-xs leading-4.5 text-muted-foreground">
            {resolvedBotName
              ? gt("Auto-detects once ready so you can continue creating “{name}” here.", {
                  name: resolvedBotName,
                })
              : gt("Auto-detects once ready so you can continue here.")}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={checking || !canRefresh}
            onClick={() => void handleRecheck()}
          >
            <RefreshCwIcon
              className={cn("size-3", checking && "animate-spin")}
              aria-hidden="true"
            />
            <T>Check again</T>
          </Button>
          <Link
            to="/settings/providers"
            search={{ environmentId: effectiveEnvironmentId }}
            className="inline-flex h-7 items-center gap-1 rounded-lg bg-(--silan-paper) px-2.5 text-xs font-medium whitespace-nowrap text-primary ring-1 ring-inset ring-border transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring"
          >
            <span>
              <T>Settings → Coding providers</T>
            </span>
            <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
          </Link>
        </div>
      </div>

      {footerSlot}
      {addDialogs}
    </section>
  );
}
