import { T, useGT } from "gt-react";
import { LockIcon } from "lucide-react";
import { useState, type ReactElement } from "react";

import { exitHostedPreview, useCloudAuthSnapshot } from "../../cloud/cloudAuthBridge";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { AddEnvironmentDialog } from "../../components/settings/AddEnvironmentDialog";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { cn } from "../../lib/utils";
import { useRelayEnvironmentDiscovery } from "../../state/environments";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useAtomCommand } from "../../state/use-atom-command";
import { SilanQuarterGlyph } from "../onboarding/SilanBrandMarks";
import {
  resolveSilanUnconnectedSkeletonCaption,
  type SilanUnconnectedNowMode,
} from "./silanUnconnectedSidebar.logic";

export type SilanGatedFeatureKind = "notes" | "inbox" | "memories" | "spaces" | "topics" | "bots";

function featureTitle(kind: SilanGatedFeatureKind, gt: ReturnType<typeof useGT>): string {
  switch (kind) {
    case "notes":
      return gt("Notes need a computer", { $context: "silan computer gate popover" });
    case "inbox":
      return gt("Pending needs a computer", { $context: "silan computer gate popover" });
    case "memories":
      return gt("Memory needs a computer", { $context: "silan computer gate popover" });
    case "spaces":
      return gt("Spaces need a computer", { $context: "silan computer gate popover" });
    case "topics":
      return gt("Topics need a computer", { $context: "silan computer gate popover" });
    case "bots":
      return gt("Bots need a computer", { $context: "silan computer gate popover" });
  }
}

export function SilanComputerGatePopover({
  feature,
  side = "bottom",
  align = "start",
  trigger,
  onAfterAction,
}: {
  readonly feature: SilanGatedFeatureKind;
  readonly side?: "top" | "bottom" | "left" | "right";
  readonly align?: "start" | "center" | "end";
  readonly trigger: ReactElement;
  readonly onAfterAction?: (() => void) | undefined;
}) {
  const gt = useGT();
  const cloudEnabled = hasCloudPublicConfig();
  const cloudAuth = useCloudAuthSnapshot();
  const discovery = useRelayEnvironmentDiscovery();
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refresh, {
    reportFailure: false,
  });
  const [open, setOpen] = useState(false);
  const [pairingOpen, setPairingOpen] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);

  const signedOut = cloudEnabled && !cloudAuth.signedIn;

  const handleSignIn = () => {
    setOpen(false);
    onAfterAction?.();
    if (cloudAuth.openSignIn) {
      cloudAuth.openSignIn();
    } else {
      exitHostedPreview();
    }
  };

  const handleRefresh = () => {
    setOpen(false);
    void refreshRelayEnvironments();
  };

  const handlePairing = () => {
    setOpen(false);
    setPairingError(null);
    setPairingOpen(true);
  };

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger render={trigger} />
        <PopoverPopup
          side={side}
          align={align}
          sideOffset={8}
          padding="none"
          data-silan-glass-popover=""
        >
          <div data-silan-glass-pop="" className="flex w-60 flex-col gap-2 px-3.5 py-3 text-start">
            <div className="flex items-center gap-1.5 text-xs leading-4 font-medium text-foreground">
              <SilanQuarterGlyph size={14} className="text-muted-foreground" />
              <span>{featureTitle(feature, gt)}</span>
            </div>
            <p className="m-0 text-2xs leading-4 text-muted-foreground">
              {signedOut ? (
                <T context="silan computer gate popover signed out body">
                  Sign in to connect your device.
                </T>
              ) : (
                <T context="silan computer gate popover signed in body">
                  Open Silan on your device to connect.
                </T>
              )}
            </p>
            <div className="flex items-center gap-3 pt-0.5">
              {signedOut ? (
                <button type="button" data-silan-ink-btn="sm" onClick={handleSignIn}>
                  <T context="silan computer gate popover sign in">Sign in</T>
                </button>
              ) : (
                <button
                  type="button"
                  data-silan-ink-btn="sm"
                  disabled={discovery.refreshing}
                  onClick={handleRefresh}
                >
                  {discovery.refreshing ? (
                    <T context="silan now refreshing">Refreshing…</T>
                  ) : (
                    <T context="silan now refresh">Refresh</T>
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={handlePairing}
                className="cursor-pointer text-xs leading-4 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <T context="silan pairing code action">Pairing code</T>
              </button>
            </div>
          </div>
        </PopoverPopup>
      </Popover>

      {pairingOpen ? (
        <AddEnvironmentDialog
          open
          routeTarget={null}
          error={pairingError}
          savedEnvironments={[]}
          showTrigger={false}
          initialAdvancedOpen
          onOpenChange={setPairingOpen}
          onErrorChange={setPairingError}
        />
      ) : null}
    </>
  );
}

export function SilanUnconnectedSidebarSkeleton({
  mode,
  isMobile,
}: {
  readonly mode: Exclude<SilanUnconnectedNowMode, "connected">;
  readonly isMobile: boolean;
}) {
  const gt = useGT();
  const captionKind = resolveSilanUnconnectedSkeletonCaption(mode);
  const caption =
    captionKind === "connect-to-unlock"
      ? gt("Available when a device is connected", {
          $context: "silan unconnected sidebar caption",
        })
      : gt("Syncs automatically when online", { $context: "silan unconnected sidebar caption" });

  const rows: ReadonlyArray<{
    readonly feature: SilanGatedFeatureKind;
    readonly label: string;
  }> = [
    { feature: "spaces", label: gt("Spaces", { $context: "silan sidebar skeleton section" }) },
    { feature: "topics", label: gt("Topics", { $context: "silan sidebar skeleton section" }) },
    { feature: "bots", label: gt("Bots", { $context: "silan sidebar skeleton section" }) },
  ];

  return (
    <div data-silan-sidebar-skeleton="" className="flex flex-col gap-1 pt-1">
      <div className="px-3 pb-0.5 text-2xs leading-3.75 text-muted-foreground">{caption}</div>
      {rows.map((row) => (
        <SilanComputerGatePopover
          key={row.feature}
          feature={row.feature}
          side={isMobile ? "bottom" : "right"}
          align="start"
          trigger={
            <button
              type="button"
              data-silan-gated="no-computer"
              className={cn(
                "flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-1.5 text-2xs leading-3.75 text-muted-foreground opacity-50 transition-opacity outline-none hover:opacity-75 focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset",
              )}
            >
              <span>{row.label}</span>
              <LockIcon aria-hidden="true" className="size-3 shrink-0" strokeWidth={1.5} />
            </button>
          }
        />
      ))}
    </div>
  );
}
