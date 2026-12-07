import {
  AuthProvidersManageScope,
  type EnvironmentId,
  type ProviderInstanceConfig,
  type ServerConfig,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, CheckIcon, CopyIcon } from "lucide-react";

import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import type { usePersistEnvironmentProviderInstanceMutation } from "../../../hooks/useSettings";
import { cn } from "../../../lib/utils";
import { readEnvironmentScope } from "../../../state/session";
import { CodexSetupSection } from "../../settings/CodexSetupSection";
import { readCodexSetupMode } from "../../settings/CodexSetupSection.logic";
import { ProviderAuthenticationSection } from "../../settings/ProviderAuthenticationSection";
import { ProviderInstallTerminal } from "../../settings/ProviderCliInstallSection";
import type { resolveProviderInstallProgress } from "../../settings/providerManagement.logic";
import { Button } from "../../ui/button";
import type { CodingProviderSetupRow } from "../CodingProviderSetupCard.logic";

export function ProviderInstallAndAuthPanels({
  environmentId,
  environmentLabel,
  row,
  serverConfig,
  installed,
  installing,
  installProgress,
  canManageProviders,
  canOperateTerminal,
  canManagedInstall,
  canUseEmbeddedTerminal,
  cliInstallCommand,
  displayCliInstallCommand,
  cliLoginCommand,
  terminalOpen,
  authExpanded,
  existingInstance,
  existingConfig,
  persistProviderInstance,
  onRefreshInstance,
  onUseLocalVersion,
  onToggleTerminal,
  onToggleAuth,
  onCommandFinished,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly row: CodingProviderSetupRow;
  readonly serverConfig: ServerConfig | null;
  readonly installed: boolean;
  readonly installing: boolean;
  readonly installProgress: ReturnType<typeof resolveProviderInstallProgress>;
  readonly canManageProviders: boolean;
  readonly canOperateTerminal: boolean;
  readonly canManagedInstall: boolean;
  readonly canUseEmbeddedTerminal: boolean;
  readonly cliInstallCommand: string;
  readonly displayCliInstallCommand: string;
  readonly cliLoginCommand: string;
  readonly terminalOpen: boolean;
  readonly authExpanded: boolean;
  readonly existingInstance: ProviderInstanceConfig;
  readonly existingConfig: Record<string, unknown>;
  readonly persistProviderInstance: ReturnType<
    typeof usePersistEnvironmentProviderInstanceMutation
  >;
  readonly onRefreshInstance: () => void;
  readonly onUseLocalVersion: () => void;
  readonly onToggleTerminal: () => void;
  readonly onToggleAuth: () => void;
  readonly onCommandFinished: () => void;
}) {
  const gt = useGT();
  const { isCopied, copyToClipboard } = useCopyToClipboard();

  return (
    <>
      {installing && installProgress ? (
        <div className="space-y-1.5">
          {installProgress.stepTotal && installProgress.stepTotal > 1 ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
              <span
                className={cn(
                  installProgress.stepIndex === 1
                    ? "font-medium text-primary"
                    : "text-muted-foreground",
                )}
              >
                {installProgress.stepIndex === 1 && installProgress.totalMb
                  ? gt("1. Download Node.js ({downloaded} / {total} MB)", {
                      downloaded: installProgress.downloadedMb,
                      total: installProgress.totalMb,
                    })
                  : gt("1. Download Node.js")}
              </span>
              <span className="text-muted-foreground" aria-hidden="true">
                →
              </span>
              <span
                className={cn(
                  installProgress.stepIndex === 2
                    ? "font-medium text-primary"
                    : "text-muted-foreground",
                )}
              >
                {installProgress.stepIndex === 2 && installProgress.totalMb
                  ? gt("2. Install {provider} ({downloaded} / {total} MB)", {
                      provider: row.displayName,
                      downloaded: installProgress.downloadedMb,
                      total: installProgress.totalMb,
                    })
                  : gt("2. Install {provider}", { provider: row.displayName })}
              </span>
            </div>
          ) : null}
          <div className="h-1.5 overflow-hidden rounded-full bg-silan-mist">
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-150"
              style={{ width: `${installProgress.percent ?? 20}%` }}
            />
          </div>
        </div>
      ) : null}

      {installProgress?.failed ? (
        <div
          role="alert"
          data-provider-missing-checksum={installProgress.missingChecksum ? "" : undefined}
          className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground"
        >
          <p className="leading-relaxed [overflow-wrap:anywhere]">
            {installProgress.message ?? gt("Installation failed. No incomplete files were kept.")}
          </p>
          {installProgress.missingChecksum && canManageProviders ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="xs" variant="outline" onClick={onUseLocalVersion}>
                <T>Use local installed version</T>
              </Button>
              <Button
                size="xs"
                variant="outline"
                render={
                  <Link
                    to="/settings/providers"
                    search={{ environmentId, instanceId: row.instanceId }}
                  />
                }
              >
                <T>Specify custom path</T>
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {!installed && !row.isBundled && !canManagedInstall && cliInstallCommand && !installing ? (
        <div
          data-silan-provider-cmd={row.driver}
          className="flex items-center justify-between gap-2 rounded-lg bg-(--silan-paper) px-2.5 py-1.5 ring-1 ring-inset ring-border"
        >
          <code
            data-silan-mono=""
            className="min-w-0 flex-1 truncate text-xs leading-4.5 text-foreground"
          >
            {displayCliInstallCommand}
          </code>
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            onClick={() => copyToClipboard(cliInstallCommand)}
          >
            {isCopied ? (
              <CheckIcon className="size-3 text-silan-ok-foreground" aria-hidden="true" />
            ) : (
              <CopyIcon className="size-3" aria-hidden="true" />
            )}
            <span>{isCopied ? <T>Copied</T> : <T>Copy</T>}</span>
          </Button>
        </div>
      ) : null}

      {terminalOpen && canUseEmbeddedTerminal && serverConfig && cliInstallCommand ? (
        <ProviderInstallTerminal
          key={`${environmentId}:${row.instanceId}:${row.driver}:install`}
          environmentId={environmentId}
          providerInstanceId={row.instanceId}
          driver={row.driver}
          displayName={row.displayName}
          cwd={serverConfig.cwd}
          command={cliInstallCommand}
          keybindings={serverConfig.keybindings}
          onCommandFinished={onCommandFinished}
          onClose={() => {
            onToggleTerminal();
            onCommandFinished();
          }}
        />
      ) : null}

      {authExpanded && row.provider ? (
        row.driver === "codex" ? (
          <div className="rounded-lg border border-border bg-background p-2">
            <CodexSetupSection
              presentation="onboarding"
              environmentId={environmentId}
              instanceId={row.instanceId}
              provider={row.provider}
              mode={readCodexSetupMode(existingConfig)}
              enabled={row.provider.enabled}
              readOnly={!canManageProviders}
              existingCliDisabled={!canOperateTerminal}
              displayName={row.displayName}
              onModeChange={(setupMode) => {
                if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
                void persistProviderInstance({
                  operation: "upsert",
                  instanceId: row.instanceId,
                  instance: {
                    ...existingInstance,
                    enabled: true,
                    config: { ...existingConfig, enabled: true, setupMode },
                  },
                }).then(() => {
                  onRefreshInstance();
                });
              }}
            />
          </div>
        ) : row.provider.setup?.canAuthenticate === true ? (
          <div className="rounded-lg border border-border bg-background px-3 py-1">
            <ProviderAuthenticationSection
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              instanceId={row.instanceId}
              provider={row.provider}
              readOnly={!canManageProviders}
            />
          </div>
        ) : cliLoginCommand && canUseEmbeddedTerminal && serverConfig ? (
          <ProviderInstallTerminal
            key={`${environmentId}:${row.instanceId}:${row.driver}:login`}
            environmentId={environmentId}
            providerInstanceId={row.instanceId}
            driver={row.driver}
            displayName={row.displayName}
            cwd={serverConfig.cwd}
            command={cliLoginCommand}
            keybindings={serverConfig.keybindings}
            onCommandFinished={onCommandFinished}
            onClose={() => {
              onToggleAuth();
              onCommandFinished();
            }}
          />
        ) : cliLoginCommand ? (
          <div className="flex items-center justify-between gap-2 rounded-lg bg-(--silan-paper) px-2.5 py-1.5 ring-1 ring-inset ring-border">
            <code
              data-silan-mono=""
              className="min-w-0 flex-1 truncate text-xs leading-4.5 text-foreground"
            >
              {cliLoginCommand}
            </code>
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              onClick={() => copyToClipboard(cliLoginCommand)}
            >
              {isCopied ? (
                <CheckIcon className="size-3 text-silan-ok-foreground" aria-hidden="true" />
              ) : (
                <CopyIcon className="size-3" aria-hidden="true" />
              )}
              <span>{isCopied ? <T>Copied</T> : <T>Copy</T>}</span>
            </Button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs text-muted-foreground">
            <span>
              <T>Complete sign-in in Settings → Coding providers.</T>
            </span>
            <Link
              to="/settings/providers"
              search={{ environmentId, instanceId: row.instanceId }}
              className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline"
            >
              <T>Open settings</T>
              <ArrowUpRightIcon className="size-3" aria-hidden="true" />
            </Link>
          </div>
        )
      ) : null}
    </>
  );
}
