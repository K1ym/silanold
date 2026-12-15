import { useAuth, useClerk, useUser } from "@clerk/react";
import type { EnvironmentId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { msg, T, useGT, Var } from "gt-react";
import {
  ArrowUpIcon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  HelpCircleIcon,
  InboxIcon,
  Link2Icon,
  PlusIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useState } from "react";

import { DESKTOP_DOWNLOAD_URL } from "~/branding";
import { exitHostedPreview } from "~/cloud/cloudAuthBridge";
import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { isElectron } from "../env";
import { isHostedStaticApp } from "../hostedPairing";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { isLocalEnvironmentDisabled } from "../localEnvironment";
import { SILAN_QUARTER_PATH, SilanWordmark } from "../silan/onboarding/SilanBrandMarks";
import { SilanComputerGatePopover } from "../silan/shell/SilanComputerGatePopover";
import { SilanEmptyIllustration } from "../silan/silanEmptyIllustration";
import { useRelayEnvironmentDiscovery } from "../state/environments";
import { relayEnvironmentDiscovery } from "../state/relay";
import { useAtomCommand } from "../state/use-atom-command";
import { useT3ConnectAuthPrompt } from "./clerk/useT3ConnectAuthPrompt";
import { CloudEnvironmentConnectRows } from "./cloud/CloudEnvironmentConnectList";
import { SILAN_CONNECT_HELP_URL, SilanCornerWatermark } from "./cloud/hostedBrandMarks";
import { resolveHostedPreviewMode } from "./cloud/hostedSignInGate.logic";
import { AddEnvironmentDialog } from "./settings/AddEnvironmentDialog";
import { Button } from "./ui/button";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";
import "./cloud/hostedFourStates.css";

/** Home screen for the hosted app before any computer is added. */
export function HostedEmptyState() {
  const cloudEnabled = hasCloudPublicConfig();
  const localEnvironmentOff = isLocalEnvironmentDisabled();

  if (localEnvironmentOff) {
    return <LocalEnvironmentOffState />;
  }

  return cloudEnabled ? <CloudHostedEmptyState /> : <StandaloneHostedEmptyState />;
}

function LocalEnvironmentOffState() {
  const isPhone = useMediaQuery("(max-width: 639px)");

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-(--silan-paper)">
        <WorkspacePageHeader electron={isElectron} className="border-b border-border md:border-b-0">
          <span className="inline-flex h-6 items-center gap-1.5 rounded-full bg-silan-row px-2.5 text-2xs font-medium text-muted-foreground md:hidden">
            <span
              aria-hidden="true"
              className="size-1.5 shrink-0 rounded-full border border-muted-foreground/80"
            />
            <T>This computer is off</T>
          </span>
        </WorkspacePageHeader>

        <div className="scrollbar-gutter-both relative flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-5 py-8">
          <SilanCornerWatermark className="hidden size-65 md:block" />
          <div className="relative z-10 flex w-full max-w-md flex-col items-center text-center">
            <SilanEmptyIllustration id="offline" maxWidthPx={isPhone ? 150 : 180} />
            <h1
              data-silan-wordmark=""
              className="mt-2.5 text-xl font-medium tracking-tight text-foreground sm:text-2xl"
            >
              <T>This computer is off</T>
            </h1>
            <p className="mt-2 max-w-md text-xs leading-relaxed text-muted-foreground sm:text-sm">
              <T>Turn it back on, or connect a different computer.</T>
            </p>
            <div className="mt-5">
              <Button render={<Link to="/settings/connections" />} size="sm">
                <T>Open Devices & Connections</T>
              </Button>
            </div>
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}

function HostedPreviewStage({ onSignIn }: { readonly onSignIn: () => void }) {
  const gt = useGT();
  const [now] = useState(() => new Date());
  const hour = now.getHours();
  const period: "morning" | "afternoon" | "evening" =
    hour >= 5 && hour < 12 ? "morning" : hour >= 12 && hour < 18 ? "afternoon" : "evening";
  const greeting =
    period === "morning"
      ? gt("Good morning", { $context: "silan empty stage greeting" })
      : period === "afternoon"
        ? gt("Good afternoon", { $context: "silan empty stage greeting" })
        : gt("Good evening", { $context: "silan empty stage greeting" });

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div
        data-silan-hosted-preview=""
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-(--silan-paper)"
      >
        <WorkspacePageHeader electron={isElectron}>
          <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
            <div className="flex items-center md:hidden">
              <SilanWordmark height={16} className="text-foreground" />
            </div>
            <span className="hidden md:block" />
            <div className="flex items-center gap-1 md:hidden">
              <SilanComputerGatePopover
                feature="inbox"
                side="bottom"
                align="end"
                trigger={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt("Pending", { $context: "silan sidebar header button" })}
                    data-silan-gated="no-computer"
                  >
                    <InboxIcon className="opacity-45" strokeWidth={1.5} />
                  </Button>
                }
              />
            </div>
          </div>
        </WorkspacePageHeader>

        <div data-silan-preview-bar="">
          <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground">
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />
            <span className="truncate sm:hidden">
              <T context="hosted preview bar compact">Not signed in · Can&apos;t connect</T>
            </span>
            <span className="hidden truncate sm:inline">
              <T context="hosted preview bar">
                Not signed in · Browsing only, can&apos;t connect a computer
              </T>
            </span>
          </span>
          <button
            type="button"
            data-silan-preview-signin=""
            onClick={onSignIn}
            className="shrink-0 cursor-pointer text-xs leading-4 font-medium whitespace-nowrap text-primary transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring"
          >
            <T context="hosted preview bar sign in">Sign in</T>
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col items-center justify-between px-4 py-5 sm:justify-center sm:px-8 sm:py-8">
          <div className="h-2 sm:hidden" />
          <div className="flex w-full flex-col items-center">
            <div data-silan-nt-header="">
              <div data-silan-nt-lockup="">
                <svg viewBox="-1 -1 1 1" aria-hidden="true" data-silan-nt-mark="">
                  <path d={SILAN_QUARTER_PATH} fill="currentColor" />
                </svg>
                <h1 data-silan-nt-greeting="" className="text-foreground">
                  {greeting}
                </h1>
              </div>
            </div>

            <div data-silan-preview-composer="" className="flex flex-col gap-3">
              <div className="min-h-6" />
              <div className="flex items-center justify-between gap-2">
                <span
                  aria-hidden="true"
                  className="inline-grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground/55"
                >
                  <PlusIcon className="size-4" strokeWidth={1.6} />
                </span>
                <div className="flex items-center gap-1.5">
                  <button type="button" data-silan-preview-pill="" onClick={onSignIn}>
                    <span
                      aria-hidden="true"
                      className="size-1.5 shrink-0 rounded-full bg-primary"
                    />
                    <span className="sm:hidden">
                      <T context="hosted preview composer pill compact">Not connected · Sign in</T>
                    </span>
                    <span className="hidden sm:inline">
                      <T context="hosted preview composer pill">No computer · Sign in</T>
                    </span>
                  </button>
                  <span
                    aria-hidden="true"
                    className="inline-grid size-7 shrink-0 place-items-center rounded-full bg-silan-mist text-muted-foreground/55"
                  >
                    <ArrowUpIcon className="size-3.5" strokeWidth={1.7} />
                  </span>
                </div>
              </div>
            </div>
          </div>
          <div className="h-2 sm:hidden" />
        </div>
      </div>
    </SidebarInset>
  );
}

function CloudHostedEmptyState() {
  const { isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const { user } = useUser();
  const clerk = useClerk();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  const discovery = useRelayEnvironmentDiscovery();
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refresh, {
    reportFailure: false,
  });

  // Adding the first computer unmounts this screen. Wait for all health checks
  // so every compatible registration is queued before that happens.
  const [autoAddedComputers] = useState(() => new Set<EnvironmentId>());
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<EnvironmentId>>(() => new Set());
  const discovered = [...discovery.environments.values()];
  const discoverySettled =
    discovered.length > 0 && discovered.every(({ availability }) => availability !== "checking");

  if (
    resolveHostedPreviewMode({
      isHostedStatic: isHostedStaticApp(),
      isElectron,
      cloudEnabled: true,
      onlineEnvironmentCount: 0,
      clerkSignedIn: Boolean(isSignedIn),
    })
  ) {
    return (
      <HostedPreviewStage
        onSignIn={() => {
          if (clerk.status === "error") {
            exitHostedPreview();
            return;
          }
          openAuthPrompt();
        }}
      />
    );
  }

  const accountEmail =
    user?.primaryEmailAddress?.emailAddress ?? user?.fullName ?? user?.username ?? null;

  return (
    <HostedEmptyStateFrame
      accountEmail={accountEmail}
      command="silan connect"
      refreshing={discovery.refreshing}
      onRefresh={() => void refreshRelayEnvironments()}
      onSwitchAccount={isSignedIn ? () => void clerk.signOut() : undefined}
      discoveredSlot={
        isSignedIn ? (
          <div className="mt-4 w-full space-y-2 text-left empty:mt-0">
            <CloudEnvironmentConnectRows
              primaryEnvironmentId={null}
              savedEnvironments={[]}
              refreshWhileEmpty
              selection={{
                ...(discoverySettled ? { autoSelectedComputers: autoAddedComputers } : {}),
                selectedIds,
                onChange: (environmentId, selected) =>
                  setSelectedIds((current) => {
                    const next = new Set(current);
                    if (selected) next.add(environmentId);
                    else next.delete(environmentId);
                    return next;
                  }),
              }}
              empty={null}
            />
          </div>
        ) : null
      }
    />
  );
}

function StandaloneHostedEmptyState() {
  return (
    <HostedEmptyStateFrame
      accountEmail={null}
      command="silan connect"
      refreshing={false}
      onRefresh={() => window.location.reload()}
    />
  );
}

function HostedEmptyStateFrame({
  accountEmail,
  command,
  refreshing,
  onRefresh,
  onSwitchAccount,
  discoveredSlot,
}: {
  readonly accountEmail: string | null;
  readonly command: string;
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
  readonly onSwitchAccount?: (() => void) | undefined;
  readonly discoveredSlot?: React.ReactNode;
}) {
  const gt = useGT();
  const isPhone = useMediaQuery("(max-width: 639px)");
  const [pairingOpen, setPairingOpen] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "connect-command",
      unavailableMessage: msg("Clipboard API is unavailable while copying command."),
      failureMessage: msg("Failed to copy command to the clipboard."),
    },
  });

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div
        data-silan-hosted-empty=""
        className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-(--silan-paper)"
      >
        <SilanCornerWatermark className="hidden size-65 md:block" />
        <WorkspacePageHeader electron={isElectron} className="border-b border-border md:border-b-0">
          <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
            <span className="inline-flex h-6 items-center gap-1.5 rounded-full bg-silan-row px-2.5 text-2xs font-medium text-muted-foreground md:hidden">
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full border border-muted-foreground/80"
              />
              <span>{gt("No computer connected", { $context: "silan unconnected capsule" })}</span>
            </span>
            <span className="hidden md:block" />

            <div className="flex items-center gap-3">
              {accountEmail ? (
                <span className="hidden max-w-48 truncate text-xs text-muted-foreground sm:inline md:hidden">
                  {accountEmail}
                </span>
              ) : null}
              <a
                href={SILAN_CONNECT_HELP_URL}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex items-center gap-1 text-xs text-primary transition-colors hover:text-foreground sm:text-muted-foreground"
              >
                <HelpCircleIcon
                  aria-hidden="true"
                  className="hidden size-3.5 sm:inline"
                  strokeWidth={1.55}
                />
                <span>
                  <T>Help</T>
                </span>
              </a>
            </div>
          </div>
        </WorkspacePageHeader>

        <div className="scrollbar-gutter-both relative z-10 flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-4.5 py-6 sm:px-10 sm:py-9">
          <div className="relative z-10 flex w-full max-w-lg flex-col items-center text-center">
            <SilanEmptyIllustration id="offline" maxWidthPx={isPhone ? 150 : 180} />

            <h1
              data-silan-wordmark=""
              className="mt-2.5 text-xl font-medium tracking-tight text-foreground sm:text-2xl"
            >
              <T>No computer connected yet</T>
            </h1>

            <p className="mt-2 max-w-md text-xs leading-relaxed text-muted-foreground sm:text-sm">
              {accountEmail ? (
                <T>
                  Open Silan on that computer and sign in to{" "}
                  <strong className="font-medium text-foreground">
                    <Var>{accountEmail}</Var>
                  </strong>
                  . It will appear here automatically.
                </T>
              ) : (
                <T>
                  Open Silan on your computer and sign in with your account. It will appear here
                  automatically.
                </T>
              )}
            </p>

            {discoveredSlot}

            <div className="mt-6" data-silan-hosted-checklist="">
              <div data-silan-hosted-checklist-row="">
                <span className="w-4.5 shrink-0 pt-px font-mono text-xs text-primary">01</span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-foreground">
                    <T>Install and sign in to Silan on your computer</T>
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                    <T>
                      Sign in directly in the desktop app, or run in a terminal for the server
                      edition:
                    </T>
                  </div>
                  <button
                    type="button"
                    data-silan-hosted-cmd-chip=""
                    onClick={() => copyToClipboard(command)}
                    aria-label={gt("Copy command: {command}", { command })}
                  >
                    <span>{command}</span>
                    {isCopied ? (
                      <CheckIcon aria-hidden="true" className="size-3 text-success" />
                    ) : (
                      <CopyIcon aria-hidden="true" className="size-3 text-muted-foreground" />
                    )}
                  </button>
                </div>
              </div>

              <div data-silan-hosted-checklist-row="">
                <span className="w-4.5 shrink-0 pt-px font-mono text-xs text-primary">02</span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-foreground">
                    <T>Keep that computer awake and online</T>
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                    <T>
                      When it shuts down, sleeps, or quits Silan, it will be temporarily unreachable
                      here.
                    </T>
                  </div>
                </div>
              </div>

              <div data-silan-hosted-checklist-row="">
                <span className="w-4.5 shrink-0 pt-px font-mono text-xs text-primary">03</span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-foreground">
                    <T>Installed it, still not showing up?</T>
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                    {onSwitchAccount ? (
                      <T>
                        Make sure both sides use the same account (
                        <button
                          type="button"
                          onClick={onSwitchAccount}
                          className="cursor-pointer font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                        >
                          Switch account
                        </button>
                        ), then click Refresh.
                      </T>
                    ) : (
                      <T>Make sure both sides use the same account, then click Refresh.</T>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-5.5 flex flex-wrap items-center justify-center gap-2.5">
              <Button size="sm" disabled={refreshing} onClick={onRefresh}>
                <RefreshCwIcon aria-hidden="true" className="size-3.5" />
                {refreshing ? <T>Refreshing…</T> : <T>Refresh</T>}
              </Button>
              <Button
                size="sm"
                variant="outline"
                render={<a href={DESKTOP_DOWNLOAD_URL} target="_blank" rel="noreferrer noopener" />}
              >
                <DownloadIcon aria-hidden="true" className="size-3.5" />
                <T>Download desktop app</T>
              </Button>
            </div>

            <div className="mt-3.5 flex flex-wrap items-center justify-center gap-3.5 text-xs text-muted-foreground">
              <a
                href={SILAN_CONNECT_HELP_URL}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex items-center gap-1 transition-colors hover:text-foreground"
              >
                <HelpCircleIcon aria-hidden="true" className="size-3.5" strokeWidth={1.55} />
                <T>View help</T>
              </a>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => setPairingOpen(true)}
                className="inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <Link2Icon aria-hidden="true" className="size-3.5" strokeWidth={1.55} />
                <T>Connect with pairing code</T>
              </button>
            </div>
          </div>
        </div>
      </div>

      <AddEnvironmentDialog
        open={pairingOpen}
        routeTarget={null}
        error={pairingError}
        savedEnvironments={[]}
        showTrigger={false}
        initialAdvancedOpen
        onOpenChange={setPairingOpen}
        onErrorChange={setPairingError}
      />
    </SidebarInset>
  );
}
