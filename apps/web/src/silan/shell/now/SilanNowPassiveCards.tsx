import type { EnvironmentId } from "@t3tools/contracts";
import { useGT, useLocale } from "gt-react";

import { AddEnvironmentDialog } from "../../../components/settings/AddEnvironmentDialog";
import { InlineButton } from "../../../components/ui/button";
import { cn } from "../../../lib/utils";
import { formatSyncTime } from "./silanNowFormatters";

export function SilanNowUnconnectedCard({
  mode,
  surface,
  refreshing,
  pairingOpen,
  pairingError,
  onSignIn,
  onOpenPairing,
  onRefreshRelay,
  onPairingOpenChange,
  onPairingErrorChange,
}: {
  readonly mode: "signed-out" | "signed-in-no-computer";
  readonly surface: "sidebar" | "popover";
  readonly refreshing: boolean;
  readonly pairingOpen: boolean;
  readonly pairingError: string | null;
  readonly onSignIn: () => void;
  readonly onOpenPairing: () => void;
  readonly onRefreshRelay: () => void;
  readonly onPairingOpenChange: (open: boolean) => void;
  readonly onPairingErrorChange: (error: string | null) => void;
}) {
  const gt = useGT();

  return (
    <>
      {mode === "signed-out" ? (
        <section
          aria-label={gt("Now", { $context: "silan now region" })}
          data-silan-now="signed-out"
          className={cn("relative", surface === "sidebar" ? "mb-2" : "p-2.5")}
        >
          <div
            data-silan-now-card="strip"
            className="flex flex-col gap-1 rounded-lg border border-border bg-background/85 px-2.5 py-2"
          >
            <div className="flex items-center gap-1.5 text-2xs leading-3.75 text-muted-foreground">
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full border border-muted-foreground/80"
              />
              <span>{gt("Now · Not signed in", { $context: "silan now signed out eyebrow" })}</span>
            </div>
            <div className="text-xs leading-4.5 font-medium text-foreground wrap-anywhere">
              {gt("Sign in to reach your computer", {
                $context: "silan now signed out headline",
              })}
            </div>
            <div className="flex flex-wrap items-center gap-3 pt-0.5 text-xs">
              <InlineButton tone="default" onClick={onSignIn}>
                {gt("Sign in", { $context: "silan now sign in button" })}
              </InlineButton>
              <InlineButton tone="muted" onClick={onOpenPairing}>
                {gt("Pairing code", { $context: "silan pairing code action" })}
              </InlineButton>
            </div>
          </div>
        </section>
      ) : (
        <section
          aria-label={gt("Now", { $context: "silan now region" })}
          data-silan-now="no-computer"
          className={cn("relative", surface === "sidebar" ? "mb-2" : "p-2.5")}
        >
          <div
            data-silan-now-card="strip"
            className="flex flex-col gap-1 rounded-lg border border-border bg-background/85 px-2.5 py-2"
          >
            <div className="flex items-center gap-1.5 text-2xs leading-3.75 text-muted-foreground">
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full border border-muted-foreground/80"
              />
              <span>
                {gt("Now · No computer online", {
                  $context: "silan now no online computer eyebrow",
                })}
              </span>
            </div>
            <div className="text-xs leading-4.5 font-medium text-foreground wrap-anywhere">
              {gt("Open Silan on your computer to connect", {
                $context: "silan now no online computer headline",
              })}
            </div>
            <div className="flex flex-wrap items-center gap-3 pt-0.5 text-xs">
              <InlineButton tone="default" disabled={refreshing} onClick={onRefreshRelay}>
                {refreshing
                  ? gt("Refreshing…", { $context: "silan now refreshing" })
                  : gt("Refresh", { $context: "silan now refresh" })}
              </InlineButton>
              <InlineButton tone="muted" onClick={onOpenPairing}>
                {gt("Pairing code", { $context: "silan pairing code action" })}
              </InlineButton>
            </div>
          </div>
        </section>
      )}

      {pairingOpen ? (
        <AddEnvironmentDialog
          open
          routeTarget={null}
          error={pairingError}
          savedEnvironments={[]}
          showTrigger={false}
          initialAdvancedOpen
          onOpenChange={onPairingOpenChange}
          onErrorChange={onPairingErrorChange}
        />
      ) : null}
    </>
  );
}

export function SilanNowOffCard({
  environmentId,
  surface,
  machineLabel,
  lastSyncedAt,
  offlineBusy,
  onReconnect,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly surface: "sidebar" | "popover";
  readonly machineLabel: string;
  readonly lastSyncedAt: string | null;
  readonly offlineBusy: boolean;
  readonly onReconnect: (environmentId: EnvironmentId) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const syncTime = formatSyncTime(lastSyncedAt, locale);

  return (
    <section
      aria-label={gt("Now", { $context: "silan now region" })}
      data-silan-now="off"
      className={cn("relative", surface === "sidebar" ? "mb-2" : "p-2.5")}
    >
      <div
        data-silan-now-card="strip"
        className="flex flex-col gap-1 rounded-lg border border-border bg-background/85 px-2.5 py-2"
      >
        <div className="flex items-center gap-1.5 text-xs leading-4.5 font-medium text-foreground wrap-anywhere">
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-silan-ochre" />
          <span>
            {gt("Can't reach {machine}", {
              machine: machineLabel,
              $context: "silan now offline title",
            })}
          </span>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-2xs leading-3.75 text-muted-foreground">
          <span>
            {syncTime
              ? gt("Last synced {time}, reconnecting", {
                  time: syncTime,
                  $context: "silan now offline fact",
                })
              : gt("Reconnecting", { $context: "silan now offline fact" })}
          </span>
          {environmentId !== null ? (
            <span className="text-xs">
              <InlineButton
                tone="default"
                disabled={offlineBusy}
                onClick={() => onReconnect(environmentId)}
              >
                {gt("Reconnect now", { $context: "silan now offline action" })}
              </InlineButton>
            </span>
          ) : null}
        </div>
      </div>
    </section>
  );
}
