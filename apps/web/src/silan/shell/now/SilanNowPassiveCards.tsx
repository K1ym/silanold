import type { SilanNowJumpTarget, SilanNowState } from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT, useLocale } from "gt-react";
import { CornerDownLeftIcon } from "lucide-react";

import { AddEnvironmentDialog } from "../../../components/settings/AddEnvironmentDialog";
import { InlineButton } from "../../../components/ui/button";
import { NowCornerFlower } from "../SilanNowParts";
import { dismissSilanNowDoneItem } from "../silanShellState";
import { SilanNowAutonomyTrigger } from "./SilanNowAutonomyControl";
import { formatDoneFact, formatSyncTime } from "./silanNowFormatters";

type DoneNowItem = Extract<SilanNowState, { readonly kind: "done" }>["item"];

export function SilanNowUnconnectedCard({
  mode,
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
          className="relative isolate"
        >
          <div
            data-silan-now-card="cobalt"
            className="relative z-10 flex flex-col gap-1 overflow-hidden"
          >
            <div
              data-silan-now-sub="cobalt"
              className="flex items-center gap-1.5 text-2xs leading-3.75"
            >
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-white" />
              <span>{gt("Now · Not signed in", { $context: "silan now signed out eyebrow" })}</span>
            </div>
            <div data-silan-now-hl="" className="relative z-10 wrap-anywhere">
              {gt("Sign in to reach your computer", {
                $context: "silan now signed out headline",
              })}
            </div>
            <div
              data-silan-now-sub="cobalt"
              className="relative z-10 text-xs leading-4.5 wrap-anywhere"
            >
              {gt("Browse only until you sign in", {
                $context: "silan now signed out subtitle",
              })}
            </div>
            <div className="relative z-10 flex flex-wrap items-center gap-1.5 pt-1.5">
              <button type="button" data-silan-now-btn="primary" onClick={onSignIn}>
                {gt("Sign in", { $context: "silan now sign in button" })}
              </button>
              <button type="button" data-silan-now-btn="secondary" onClick={onOpenPairing}>
                {gt("Pairing code", { $context: "silan pairing code action" })}
              </button>
            </div>
            <NowCornerFlower kind="signed-out" />
          </div>
        </section>
      ) : (
        <section
          aria-label={gt("Now", { $context: "silan now region" })}
          data-silan-now="no-computer"
          className="relative isolate"
        >
          <div
            data-silan-now-card="paper"
            className="relative z-10 flex flex-col gap-1 overflow-hidden"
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
            <div data-silan-now-hl="" className="relative z-10 text-foreground wrap-anywhere">
              {gt("Open Silan on your computer to connect", {
                $context: "silan now no online computer headline",
              })}
            </div>
            <div className="relative z-10 flex flex-wrap items-center gap-3 pt-1 text-xs">
              <InlineButton tone="default" disabled={refreshing} onClick={onRefreshRelay}>
                {refreshing
                  ? gt("Refreshing…", { $context: "silan now refreshing" })
                  : gt("Refresh", { $context: "silan now refresh" })}
              </InlineButton>
              <InlineButton tone="muted" onClick={onOpenPairing}>
                {gt("Pairing code", { $context: "silan pairing code action" })}
              </InlineButton>
            </div>
            <NowCornerFlower kind="idle" />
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

export function SilanNowIdleCard({
  environmentId,
  onSilanRoute,
  rememberedTopicTitle,
  compactDrawer,
  activeSpaceCount,
  onIdleClick,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly onSilanRoute: boolean;
  readonly rememberedTopicTitle: string | null;
  readonly compactDrawer: boolean;
  readonly activeSpaceCount: number;
  readonly onIdleClick: () => void;
}) {
  const gt = useGT();

  if (!onSilanRoute) {
    return (
      <section
        aria-label={gt("Now", { $context: "silan now region" })}
        data-silan-now="idle"
        className="relative isolate"
      >
        <div
          data-silan-now-card="paper"
          className="relative z-10 flex flex-col justify-center gap-1 overflow-hidden"
        >
          <div className="relative z-10 flex items-center gap-1 text-2xs leading-4 whitespace-nowrap text-muted-foreground">
            <span>{gt("Now", { $context: "silan now eyebrow prefix" })}</span>
            <span aria-hidden="true">·</span>
            <SilanNowAutonomyTrigger environmentId={environmentId} />
          </div>
          {rememberedTopicTitle && !compactDrawer ? (
            <div data-silan-now-hl="" className="relative z-10 truncate text-foreground">
              {rememberedTopicTitle}
            </div>
          ) : null}
          <div className="relative z-10 text-xs leading-4">
            <InlineButton tone="default" onClick={onIdleClick}>
              <CornerDownLeftIcon
                aria-hidden="true"
                className="size-3 shrink-0"
                strokeWidth={1.6}
              />
              <span>{gt("Return to chat", { $context: "silan now back to chat" })}</span>
            </InlineButton>
          </div>
          <NowCornerFlower kind="idle" />
        </div>
      </section>
    );
  }

  const idleHeadline =
    activeSpaceCount > 0
      ? gt("Nothing urgent · {count, plural, one {# active space} other {# active spaces}}", {
          count: activeSpaceCount,
          $context: "silan now idle spaces headline",
        })
      : gt("Nothing urgent, ready when you are", {
          $context: "silan now idle empty headline",
        });

  return (
    <section
      aria-label={gt("Now", { $context: "silan now region" })}
      data-silan-now="idle"
      className="relative isolate"
    >
      <div
        data-silan-now-card="paper"
        className="relative z-10 flex w-full flex-col justify-center gap-1 overflow-hidden text-start"
      >
        <div className="relative z-10 flex items-center gap-1 text-2xs leading-4 whitespace-nowrap text-muted-foreground">
          <span>{gt("Now", { $context: "silan now eyebrow prefix" })}</span>
          <span aria-hidden="true">·</span>
          <SilanNowAutonomyTrigger environmentId={environmentId} />
        </div>
        <button
          type="button"
          data-silan-now-hl=""
          onClick={onIdleClick}
          className="relative z-10 min-w-0 cursor-pointer rounded-sm text-start text-foreground outline-none hover:text-primary focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {idleHeadline}
        </button>
        <NowCornerFlower kind="idle" />
      </div>
    </section>
  );
}

export function SilanNowOffCard({
  environmentId,
  machineLabel,
  lastSyncedAt,
  offlineBusy,
  onReconnect,
}: {
  readonly environmentId: EnvironmentId | null;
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
      className="relative isolate"
    >
      <div
        data-silan-now-card="paper"
        className="relative z-10 flex flex-col gap-1 overflow-hidden"
      >
        <div data-silan-now-hl="" className="text-foreground wrap-anywhere">
          {gt("Can't reach {machine}", {
            machine: machineLabel,
            $context: "silan now offline title",
          })}
        </div>
        <div className="text-xs leading-4 text-muted-foreground wrap-anywhere">
          {syncTime
            ? gt("Last synced {time}, reconnecting", {
                time: syncTime,
                $context: "silan now offline fact",
              })
            : gt("Reconnecting", { $context: "silan now offline fact" })}
        </div>
        {environmentId !== null ? (
          <div className="pt-1 text-xs">
            <InlineButton
              tone="default"
              disabled={offlineBusy}
              onClick={() => onReconnect(environmentId)}
            >
              {gt("Reconnect now", { $context: "silan now offline action" })}
            </InlineButton>
          </div>
        ) : null}
        <NowCornerFlower kind="off" />
      </div>
    </section>
  );
}

export function SilanNowDoneCard({
  item,
  lookLabel,
  onJump,
}: {
  readonly item: DoneNowItem;
  readonly lookLabel: string;
  readonly onJump: (target: SilanNowJumpTarget) => void;
}) {
  const gt = useGT();

  return (
    <section
      aria-label={gt("Now", { $context: "silan now region" })}
      data-silan-now="done"
      className="relative isolate"
    >
      <div
        data-silan-now-card="paper"
        className="relative z-10 flex flex-col gap-1 overflow-hidden"
      >
        <div data-silan-now-hl="" className="text-foreground wrap-anywhere">
          {item.title}
        </div>
        <div className="text-xs leading-4 text-muted-foreground wrap-anywhere">
          {formatDoneFact(item.fact, gt)}
        </div>
        <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
          {item.jumpTarget ? (
            <InlineButton tone="default" onClick={() => onJump(item.jumpTarget!)}>
              {lookLabel}
            </InlineButton>
          ) : null}
          <InlineButton tone="muted" onClick={() => dismissSilanNowDoneItem(item.key)}>
            {gt("Got it", { $context: "silan now done dismiss" })}
          </InlineButton>
        </div>
        <NowCornerFlower kind="idle" />
      </div>
    </section>
  );
}
