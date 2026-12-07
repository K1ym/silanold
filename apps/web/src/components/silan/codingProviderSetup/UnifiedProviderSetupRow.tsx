import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ServerConfig } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { RefreshCwIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";

import { usePersistEnvironmentProviderInstanceMutation } from "../../../hooks/useSettings";
import { cn } from "../../../lib/utils";
import {
  resolveOnboardingProviderLoginCommand,
  resolveProviderCliInstallCommand,
} from "../../../onboarding/providerReadiness.logic";
import { useEnvironmentQuery } from "../../../state/query";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { ProviderInstanceIcon } from "../../chat/ProviderInstanceIcon";
import { readCodexSetupMode } from "../../settings/CodexSetupSection.logic";
import { resolveProviderInstallProgress } from "../../settings/providerManagement.logic";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { Switch } from "../../ui/switch";
import { SilanModelEffortLinearGauges } from "../../../silan/onboarding/modelCard/SilanModelEffortLinearGauges";
import {
  resolveCodingProviderEffortTarget,
  type CodingProviderSetupRow,
} from "../CodingProviderSetupCard.logic";
import { ProviderInstallAndAuthPanels } from "./ProviderInstallAndAuthPanels";

export function UnifiedProviderSetupRow({
  environmentId,
  environmentLabel,
  row,
  serverConfig,
  platformOs,
  canManageProviders,
  canOperateTerminal,
  canRefresh,
  checking,
  toggling,
  authExpanded,
  terminalOpen,
  onToggleEnabled,
  onToggleAuth,
  onToggleTerminal,
  onRecheck,
  onUseLocalVersion,
  onCommandFinished,
  onError,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly row: CodingProviderSetupRow;
  readonly serverConfig: ServerConfig | null;
  readonly platformOs: ServerConfig["environment"]["platform"]["os"];
  readonly canManageProviders: boolean;
  readonly canOperateTerminal: boolean;
  readonly canRefresh: boolean;
  readonly checking: boolean;
  readonly toggling: boolean;
  readonly authExpanded: boolean;
  readonly terminalOpen: boolean;
  readonly onToggleEnabled: (enabled: boolean) => void;
  readonly onToggleAuth: () => void;
  readonly onToggleTerminal: () => void;
  readonly onRecheck: () => void;
  readonly onUseLocalVersion: () => void;
  readonly onCommandFinished: () => void;
  readonly onError: (message: string | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const shouldQueryInstallState =
    !row.isBundled &&
    (row.kind === "managed" ||
      row.driver === "codex" ||
      row.driver === "antigravity" ||
      row.provider?.setup?.canInstall === true ||
      row.installSource === "managed");
  const target = { environmentId, input: { instanceId: row.instanceId } };
  const installQuery = useEnvironmentQuery(
    shouldQueryInstallState ? serverEnvironment.providerInstallState(target) : null,
    m,
  );
  const installation = installQuery.data;
  const installProgress = resolveProviderInstallProgress(installation);
  const installing = installProgress?.active === true;

  const startInstall = useAtomCommand(serverEnvironment.startProviderInstall, {
    reportFailure: false,
    reportDefect: false,
  });
  const cancelInstall = useAtomCommand(serverEnvironment.cancelProviderInstall, {
    reportFailure: false,
    reportDefect: false,
  });
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const updateServerSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
  });
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);

  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);

  const installed = row.installed || (!row.isBundled && installation?.installedVersion != null);
  const canManagedInstall =
    !row.isBundled &&
    canManageProviders &&
    (row.provider?.setup?.canInstall === true ||
      (row.provider?.setup?.canInstall !== false && row.kind === "managed"));
  const cliInstallCommand =
    row.terminalCommand?.trim() || resolveProviderCliInstallCommand(row.driver, platformOs) || "";
  const cliLoginCommand =
    row.provider && serverConfig
      ? resolveOnboardingProviderLoginCommand(row.provider, serverConfig.settings, platformOs)
      : "";
  const canUseEmbeddedTerminal = canOperateTerminal && serverConfig !== null;

  const handleStartManagedInstall = async () => {
    if (pendingRef.current || !canManageProviders) return;
    pendingRef.current = true;
    setPending(true);
    onError(null);
    const existing = serverConfig?.settings.providerInstances[row.instanceId] ?? {
      driver: row.driver,
      config: {},
    };
    const existingConfig =
      existing.config !== null && typeof existing.config === "object" ? existing.config : {};
    const needsCodexManaged =
      row.driver === "codex" && readCodexSetupMode(existingConfig) !== "managed";
    const needsEnable =
      row.provider?.enabled === false || !serverConfig?.settings.providerInstances[row.instanceId];

    if (needsCodexManaged || needsEnable) {
      const persisted = await persistProviderInstance({
        operation: "upsert",
        instanceId: row.instanceId,
        instance: {
          ...existing,
          enabled: true,
          config: {
            ...existingConfig,
            enabled: true,
            ...(row.driver === "codex" ? { setupMode: "managed" } : {}),
          },
        },
      });
      if (persisted._tag === "Failure") {
        if (!isAtomCommandInterrupted(persisted)) {
          const failure = squashAtomCommandFailure(persisted);
          onError(
            failure instanceof Error
              ? (thrownErrorMessage(failure, m) ?? failure.message)
              : gt("Could not prepare managed installation."),
          );
        }
        pendingRef.current = false;
        setPending(false);
        return;
      }
    }

    const started = await startInstall(target);
    if (started._tag === "Failure" && !isAtomCommandInterrupted(started)) {
      const failure = squashAtomCommandFailure(started);
      onError(
        failure instanceof Error
          ? (thrownErrorMessage(failure, m) ?? failure.message)
          : gt("Installation failed. Try again."),
      );
    }
    pendingRef.current = false;
    setPending(false);
  };

  const handleCancelInstall = async () => {
    const operationId = installation?.operationId;
    if (!operationId || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    onError(null);
    const cancelled = await cancelInstall({
      environmentId,
      input: { instanceId: row.instanceId, operationId },
    });
    if (cancelled._tag === "Failure" && !isAtomCommandInterrupted(cancelled)) {
      const failure = squashAtomCommandFailure(cancelled);
      onError(
        failure instanceof Error
          ? (thrownErrorMessage(failure, m) ?? failure.message)
          : gt("Could not cancel installation."),
      );
    }
    pendingRef.current = false;
    setPending(false);
  };

  const versionPrefix = row.version ? `v${row.version}` : null;
  const subtitle = (() => {
    if (installing && installProgress) {
      if (installProgress.stepTotal && installProgress.stepTotal > 1) {
        return installProgress.step === "node"
          ? gt("1. Download Node.js → 2. Install {provider}", { provider: row.displayName })
          : gt("2/2 · Installing {provider}…", { provider: row.displayName });
      }
      if (installProgress.phase === "extracting") {
        return gt("Extracting {provider}…", { provider: row.displayName });
      }
      if (installProgress.phase === "verifying") {
        return gt("Verifying runtime…");
      }
      return installProgress.totalMb
        ? gt("Downloading {downloaded} / {total} MB", {
            downloaded: installProgress.downloadedMb,
            total: installProgress.totalMb,
          })
        : gt("Downloading {downloaded} MB…", { downloaded: installProgress.downloadedMb });
    }
    if (installed) {
      const stateText = !row.enabled
        ? gt("Disabled", { $context: "provider status" })
        : row.status === "signIn"
          ? gt("Enabled automatically")
          : gt("Signed in, ready to use");
      return versionPrefix ? `${versionPrefix} · ${stateText}` : stateText;
    }
    if (row.isBundled) {
      if (row.enabled && row.status === "ready") {
        return gt("Built-in support · Signed in, ready to use");
      }
      if (row.enabled) {
        return gt("Built-in support · Sign in to finish");
      }
      return gt("Built-in support · Sign in after enabling");
    }
    if (canManagedInstall) {
      return gt("Not installed · One-click managed install");
    }
    if (cliInstallCommand) {
      return canUseEmbeddedTerminal
        ? gt("Not installed · Run official command in terminal")
        : gt("Not installed · Copy official command, then check again");
    }
    return gt("Configure in Settings → Coding providers");
  })();

  const sourceBadge = installed ? (
    row.detectedOnHost || row.installSource === "local" ? (
      <Badge variant="success" size="sm">
        <T>Found on this device</T>
      </Badge>
    ) : row.installSource === "managed" ? (
      <Badge variant="secondary" size="sm">
        <T>Managed by Silan</T>
      </Badge>
    ) : row.installSource === "custom" ? (
      <Badge variant="secondary" size="sm">
        <T>Custom path</T>
      </Badge>
    ) : null
  ) : null;

  const isHighlighted = (installed || row.isBundled) && row.enabled;
  const showSwitch = installed || (row.isBundled && row.enabled);
  const existingInstance = serverConfig?.settings.providerInstances[row.instanceId] ?? {
    driver: row.driver,
    config: {},
  };
  const existingConfig =
    existingInstance.config !== null && typeof existingInstance.config === "object"
      ? (existingInstance.config as Record<string, unknown>)
      : {};
  const displayCliInstallCommand =
    platformOs === "windows" && cliInstallCommand ? `PS> ${cliInstallCommand}` : cliInstallCommand;
  const effortTarget = resolveCodingProviderEffortTarget(
    row,
    serverConfig?.settings.defaultModelSelection,
  );

  return (
    <div
      data-silan-provider-row={row.driver}
      data-detected={installed ? "true" : "false"}
      className={cn(
        "flex flex-col gap-2.5 rounded-xl border px-3.5 py-2.5 transition-colors",
        isHighlighted
          ? "border-primary/30 bg-background"
          : "border-border bg-(--silan-side-panel)/60",
      )}
    >
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="flex min-w-44 flex-1 items-center gap-2.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-background">
            <ProviderInstanceIcon
              driverKind={row.driver}
              displayName={row.displayName}
              badgeContent="none"
              iconClassName="size-4"
            />
          </span>

          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="truncate text-sm leading-5 font-medium text-foreground">
                {row.displayName}
              </span>
              {sourceBadge}
            </div>
            <div className="truncate text-xs leading-4.5 text-muted-foreground">{subtitle}</div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {installing ? (
            <>
              {installProgress?.percent !== null && installProgress?.percent !== undefined ? (
                <span data-silan-mono="" className="text-xs font-medium text-primary tabular-nums">
                  {installProgress.percent}%
                </span>
              ) : (
                <Spinner className="size-3.5" />
              )}
              {installation?.operationId ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={pending}
                  onClick={() => void handleCancelInstall()}
                >
                  <XIcon className="size-3" aria-hidden="true" />
                  <T>Cancel</T>
                </Button>
              ) : null}
            </>
          ) : showSwitch ? (
            <>
              {row.enabled && row.status === "signIn" ? (
                <Button
                  type="button"
                  size="xs"
                  variant="link"
                  disabled={!canManageProviders}
                  onClick={onToggleAuth}
                >
                  {authExpanded ? <T>Hide sign-in</T> : <T context="silan onboarding">Sign in</T>}
                </Button>
              ) : null}
              <Switch
                checked={row.enabled}
                disabled={!canManageProviders || toggling}
                aria-label={gt("Enable {provider}", { provider: row.displayName })}
                onCheckedChange={(checked) => onToggleEnabled(Boolean(checked))}
              />
            </>
          ) : row.isBundled ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!canManageProviders || toggling}
              onClick={() => onToggleEnabled(true)}
            >
              <T context="verb, enables a built-in provider">Enable</T>
            </Button>
          ) : canManagedInstall ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={pending}
              onClick={() => void handleStartManagedInstall()}
            >
              {pending ? <Spinner className="size-3" /> : null}
              <T>Install</T>
            </Button>
          ) : cliInstallCommand ? (
            canUseEmbeddedTerminal ? (
              <Button type="button" size="xs" variant="outline" onClick={onToggleTerminal}>
                {terminalOpen ? <T>Hide terminal</T> : <T>Install</T>}
              </Button>
            ) : (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={checking || !canRefresh}
                onClick={onRecheck}
              >
                <RefreshCwIcon
                  className={cn("size-3", checking && "animate-spin")}
                  aria-hidden="true"
                />
                <T>Check again</T>
              </Button>
            )
          ) : (
            <Button
              size="xs"
              variant="outline"
              render={
                <Link
                  to="/settings/providers"
                  search={{
                    environmentId: row.settingsSearch?.environmentId ?? environmentId,
                    instanceId: row.settingsSearch?.instanceId ?? row.instanceId,
                  }}
                />
              }
            >
              <T>Set up</T>
            </Button>
          )}
        </div>
      </div>

      <ProviderInstallAndAuthPanels
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        row={row}
        serverConfig={serverConfig}
        installed={installed}
        installing={installing}
        installProgress={installProgress}
        canManageProviders={canManageProviders}
        canOperateTerminal={canOperateTerminal}
        canManagedInstall={canManagedInstall}
        canUseEmbeddedTerminal={canUseEmbeddedTerminal}
        cliInstallCommand={cliInstallCommand}
        displayCliInstallCommand={displayCliInstallCommand}
        cliLoginCommand={cliLoginCommand}
        terminalOpen={terminalOpen}
        authExpanded={authExpanded}
        existingInstance={existingInstance}
        existingConfig={existingConfig}
        persistProviderInstance={persistProviderInstance}
        onRefreshInstance={() => {
          void refreshProviders({ environmentId, input: { instanceId: row.instanceId } });
        }}
        onUseLocalVersion={onUseLocalVersion}
        onToggleTerminal={onToggleTerminal}
        onToggleAuth={onToggleAuth}
        onCommandFinished={onCommandFinished}
      />

      {effortTarget ? (
        <div className="border-t border-border/60 pt-2.5">
          <SilanModelEffortLinearGauges
            mode="descriptors"
            compact
            modelId={effortTarget.modelSlug}
            modelTitle={effortTarget.modelName}
            descriptors={effortTarget.descriptors}
            options={effortTarget.currentOptions}
            disabled={!canManageProviders}
            onOptionsChange={(nextOptions) => {
              void updateServerSettings({
                environmentId,
                input: {
                  patch: {
                    defaultModelSelection: {
                      instanceId: effortTarget.instanceId,
                      model: effortTarget.modelSlug,
                      options: [...nextOptions],
                    },
                  },
                },
              });
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
