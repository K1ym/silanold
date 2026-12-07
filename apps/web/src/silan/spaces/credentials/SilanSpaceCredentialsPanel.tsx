import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanGetBotRosterResult } from "@t3tools/contracts/silan/bots";
import type {
  SilanCreateCredentialInput,
  SilanCredentialRequestRecord,
  SilanCredentialSummary,
  SilanListCredentialsResult,
} from "@t3tools/contracts/silan/credentials";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanConfigureMcpResult } from "@t3tools/contracts/silan/mcp";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  KeyRoundIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { isCommandPaletteOpen } from "../../../commandPaletteBus";
import { shouldCloseSilanRightPaperOnEscape } from "../../../components/silan/SilanRightPanelHost.logic";
import { showSilanUndoToast } from "../../../components/silan/silanUndoToast";
import { Button } from "../../../components/ui/button";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../../../components/ui/sheet";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../../components/ui/tooltip";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { isEditableFocused } from "../../../lib/editableFocus";
import { isTerminalFocused } from "../../../lib/terminalFocus";
import { cn } from "../../../lib/utils";
import { serverEnvironment } from "../../../state/server";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import {
  CreateCredentialDialog,
  RevokeCredentialDialog,
  RotateCredentialDialog,
  type CreateCredentialInitialDraft,
} from "../../settings/SilanCredentialsDialogs";
import {
  collectCredentialUsages,
  type CredentialSpaceOption,
  type CredentialUsageRef,
} from "../../settings/silanCredentials.logic";
import { SilanSpaceCredentialRow } from "./SilanSpaceCredentialRow";
import { SilanSpacePendingRequestCard } from "./SilanSpacePendingRequestCard";
import { resolveCredentialRequestDisplayStatus } from "../../chat/credentials/silanChatCredentials.logic";
import {
  buildSpaceCredentialReaddDraft,
  partitionSpaceCredentials,
  type SpaceCredentialActorLookup,
  type SpaceCredentialsPartition,
} from "./silanSpaceCredentials.logic";

const EMPTY_USAGES: ReadonlyArray<CredentialUsageRef> = [];
const EMPTY_REQUESTS: ReadonlyArray<SilanCredentialRequestRecord> = [];
const EMPTY_CREDENTIALS: ReadonlyArray<SilanCredentialSummary> = [];
const emptyConfigAtom = Atom.make<{ readonly silanConversations?: boolean } | null>(null);
const noPermissionAtom = Atom.make(false);
const emptyCredentialsResultAtom = Atom.make<
  AsyncResult.AsyncResult<SilanListCredentialsResult, Error>
>(AsyncResult.initial());
const emptyMcpResultAtom = Atom.make<AsyncResult.AsyncResult<SilanConfigureMcpResult, Error>>(
  AsyncResult.initial(),
);

interface SilanSpaceCredentialsState {
  readonly available: boolean;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly credentials: ReadonlyArray<SilanCredentialSummary>;
  readonly partition: SpaceCredentialsPartition;
  readonly nowMs: number;
  readonly refresh: () => void;
}

export function useSilanSpaceCredentialsState(
  environmentId: EnvironmentId | null,
  spaceId: SilanSpaceId | null,
  ready: boolean,
): SilanSpaceCredentialsState {
  const supported = useAtomValue(
    ready && environmentId !== null
      ? serverEnvironment.configValueAtom(environmentId)
      : emptyConfigAtom,
    (config) => config?.silanConversations === true,
  );
  const canList = useAtomValue(
    ready && environmentId !== null
      ? silan.listCredentials.permissionAtom(environmentId)
      : noPermissionAtom,
  );
  const available = ready && environmentId !== null && spaceId !== null && supported && canList;

  const credentialsAtom =
    available && environmentId !== null
      ? silan.credentialsAtom(environmentId)
      : emptyCredentialsResultAtom;
  const credentialsResult = useAtomValue(credentialsAtom);
  const refresh = useAtomRefresh(credentialsAtom);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const credentials = AsyncResult.isSuccess(credentialsResult)
    ? credentialsResult.value.credentials
    : [];
  const partition =
    spaceId !== null
      ? partitionSpaceCredentials(credentials, spaceId, nowMs)
      : {
          spaceActive: [],
          globalActive: [],
          inactive: [],
          activeTotal: 0,
          expiringSoonCount: 0,
          expiredCount: 0,
          hasAttention: false,
          hasTemporaryActive: false,
        };

  // Tick once per minute only when an active temporary credential countdown is present.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 60s wall-clock ticker for temporary credential expiry countdowns
  useEffect(() => {
    if (!available || !partition.hasTemporaryActive) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [available, partition.hasTemporaryActive]);

  return {
    available,
    isLoading: available && AsyncResult.isInitial(credentialsResult),
    isError: available && AsyncResult.isFailure(credentialsResult),
    credentials,
    partition,
    nowMs,
    refresh,
  };
}

export function SilanSpaceCredentialsTopbarButton({
  open,
  panelId,
  activeTotal,
  hasAttention,
  onToggle,
}: {
  readonly open: boolean;
  readonly panelId: string;
  readonly activeTotal: number;
  readonly hasAttention: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const label =
    activeTotal > 0
      ? gt("Credentials ({count})", { count: activeTotal })
      : gt("Credentials", { $context: "silan space credentials panel" });
  const tooltipText = hasAttention
    ? gt("Includes expiring or expired temporary credentials")
    : gt("View credentials available in this space");

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="compact"
            variant="ghost-muted"
            aria-expanded={open}
            aria-controls={panelId}
            aria-label={label}
            data-silan-space-credentials-trigger=""
            onClick={onToggle}
          >
            <KeyRoundIcon className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
            <span className="hidden sm:inline">
              <T context="silan space credentials panel">Credentials</T>
            </span>
            {activeTotal > 0 ? (
              <span className="font-normal text-muted-foreground tabular-nums">{activeTotal}</span>
            ) : null}
            {hasAttention ? (
              <span
                data-silan-space-credentials-dot=""
                aria-hidden="true"
                className="size-[5px] shrink-0 rounded-full bg-silan-ochre"
              />
            ) : null}
          </Button>
        }
      />
      <TooltipPopup side="bottom">{tooltipText}</TooltipPopup>
    </Tooltip>
  );
}

export function SilanSpaceCredentialsPanel({
  open,
  onClose,
  panelId,
  environmentId,
  spaceId,
  spaces,
  botRoster,
  environmentWorks,
  pendingRequests = EMPTY_REQUESTS,
  allCredentials = EMPTY_CREDENTIALS,
  background,
  isLoading,
  isError,
  partition,
  nowMs,
  onRefresh,
  onOpenVault,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly panelId: string;
  readonly environmentId: EnvironmentId;
  readonly spaceId: SilanSpaceId;
  readonly spaces: ReadonlyArray<CredentialSpaceOption>;
  readonly botRoster: SilanGetBotRosterResult | null;
  readonly environmentWorks: ReadonlyArray<SilanWork>;
  readonly pendingRequests?: ReadonlyArray<SilanCredentialRequestRecord>;
  readonly allCredentials?: ReadonlyArray<SilanCredentialSummary>;
  readonly background: boolean;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly partition: SpaceCredentialsPartition;
  readonly nowMs: number;
  readonly onRefresh: () => void;
  readonly onOpenVault: () => void;
}) {
  const gt = useGT();
  const isOverlay = useMediaQuery("(max-width: 1199px)");
  const isNarrowMobile = useMediaQuery("(max-width: 639px)");

  const [hasOpened, setHasOpened] = useState(open);
  if (open && !hasOpened) {
    setHasOpened(true);
  }

  const [inactiveExpanded, setInactiveExpanded] = useState(false);
  const [createDialog, setCreateDialog] = useState<{
    readonly initialDraft: CreateCredentialInitialDraft | null;
  } | null>(null);
  const [rotatingCred, setRotatingCred] = useState<SilanCredentialSummary | null>(null);
  const [revokingDialog, setRevokingDialog] = useState<{
    readonly credential: SilanCredentialSummary;
    readonly initialMode: "keepAudit" | "purge";
  } | null>(null);
  const [pendingMutation, setPendingMutation] = useState(false);

  const canCreate = useAtomValue(silan.createCredential.permissionAtom(environmentId));
  const canRotate = useAtomValue(silan.rotateCredential.permissionAtom(environmentId));
  const canRevoke = useAtomValue(silan.revokeCredential.permissionAtom(environmentId));

  const mcpResult = useAtomValue(
    open || hasOpened ? silan.mcpSettingsAtom(environmentId) : emptyMcpResultAtom,
  );
  const mcpServers = AsyncResult.isSuccess(mcpResult) ? mcpResult.value.servers : [];

  // Secret-bearing RPCs suppress failure/defect reporting so raw payloads never enter diagnostics.
  const runCreate = useAtomCommand(silan.createCredential, {
    reportFailure: false,
    reportDefect: false,
  });
  const runRotate = useAtomCommand(silan.rotateCredential, {
    reportFailure: false,
    reportDefect: false,
  });
  const runRevoke = useAtomCommand(silan.revokeCredential, {
    reportFailure: false,
  });

  const onWindowEscape = useEffectEvent((event: KeyboardEvent) => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const insideOverlay =
      isCommandPaletteOpen() ||
      (target !== null &&
        target.closest(
          '[role="dialog"], [aria-modal="true"], [data-slot$="popup"], [role="menu"], [role="listbox"], [data-keybinding-capture]',
        ) !== null);
    if (
      !shouldCloseSilanRightPaperOnEscape({
        isOpen: open,
        isPortrait: isOverlay,
        key: event.key,
        defaultPrevented: event.defaultPrevented,
        repeat: event.repeat,
        isComposing: event.isComposing,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        editableFocus: isEditableFocused(target) || isEditableFocused(document.activeElement),
        terminalFocus: isTerminalFocused(),
        insideOverlay,
      })
    ) {
      return;
    }
    event.preventDefault();
    onClose();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes window Escape shortcut to collapse wide-screen right paper
  useEffect(() => {
    if (!open || isOverlay || background) return;
    window.addEventListener("keydown", onWindowEscape);
    return () => window.removeEventListener("keydown", onWindowEscape);
  }, [open, isOverlay, background]);

  if (!open && !hasOpened) {
    return null;
  }

  const usagesByCredentialId = collectCredentialUsages({
    mcpServers,
    bots: botRoster?.bots ?? [],
    threadAssignments: botRoster?.threadAssignments ?? [],
  });

  const actorLookup: SpaceCredentialActorLookup = {
    botNamesById: new Map((botRoster?.bots ?? []).map((bot) => [bot.id, bot.name] as const)),
    mcpServerNamesById: new Map(mcpServers.map((server) => [server.id, server.name] as const)),
    workTitlesById: new Map(environmentWorks.map((work) => [work.id, work.title] as const)),
  };

  const handleCreate = async (input: SilanCreateCredentialInput): Promise<boolean> => {
    if (pendingMutation || !canCreate) return false;
    setPendingMutation(true);
    const result = await runCreate({ environmentId, input });
    setPendingMutation(false);
    if (AsyncResult.isFailure(result)) {
      return false;
    }
    showSilanUndoToast({
      message: gt("Saved “{name}” (raw value cleared)", { name: result.value.credential.name }),
    });
    return true;
  };

  const handleRotate = async (
    credential: SilanCredentialSummary,
    value: string,
  ): Promise<boolean> => {
    if (pendingMutation || !canRotate) return false;
    setPendingMutation(true);
    const result = await runRotate({
      environmentId,
      input: {
        credentialId: credential.id,
        source: { kind: "local", value },
      },
    });
    setPendingMutation(false);
    if (AsyncResult.isFailure(result)) {
      return false;
    }
    showSilanUndoToast({
      message: gt("Rotated “{name}”. All bound tools now use the new value.", {
        name: credential.name,
      }),
    });
    return true;
  };

  const handleRevoke = async (
    credential: SilanCredentialSummary,
    purge: boolean,
  ): Promise<boolean> => {
    if (pendingMutation || !canRevoke) return false;
    setPendingMutation(true);
    const result = await runRevoke({
      environmentId,
      input: { credentialId: credential.id, purge },
    });
    setPendingMutation(false);
    if (AsyncResult.isFailure(result)) {
      return false;
    }
    showSilanUndoToast({
      message: purge
        ? gt("Deleted “{name}” permanently", { name: credential.name })
        : gt("Revoked “{name}” and erased secret file", { name: credential.name }),
    });
    return true;
  };

  const { spaceActive, globalActive, inactive, activeTotal, expiringSoonCount, expiredCount } =
    partition;
  const visiblePendingRequests = pendingRequests.filter(
    (req) => resolveCredentialRequestDisplayStatus(req, nowMs) === "pending",
  );
  const candidateCredentials =
    allCredentials.length > 0
      ? allCredentials
      : [...spaceActive, ...globalActive].map((item) => item.credential);
  const isEmpty = activeTotal === 0 && inactive.length === 0;
  const showIssueStrip = expiringSoonCount > 0 || expiredCount > 0;

  const issueStripTitle =
    expiringSoonCount > 0 && expiredCount > 0
      ? gt("{expiring} temporary credential(s) expiring soon, {expired} expired", {
          expiring: expiringSoonCount,
          expired: expiredCount,
        })
      : expiringSoonCount > 0
        ? gt("{count} temporary credential(s) expiring soon", { count: expiringSoonCount })
        : gt("{count} temporary credential(s) expired", { count: expiredCount });

  const panelContent = (
    <>
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 ps-5 pe-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {isNarrowMobile ? (
            <span className="-ms-2 inline-flex">
              <Button type="button" size="xs" variant="ghost-muted" onClick={onClose}>
                <ChevronLeftIcon className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
                <T context="silan space credentials back">Back</T>
              </Button>
            </span>
          ) : null}
          <h2 className="text-sm font-medium text-foreground">
            <T context="silan space credentials panel">Credentials</T>
          </h2>
          {activeTotal > 0 ? (
            <span className="text-xs text-muted-foreground tabular-nums">{activeTotal}</span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button type="button" size="xs" variant="ghost-muted" onClick={onOpenVault}>
                  <T context="silan credentials vault">Vault</T>
                  <ArrowUpRightIcon className="size-3" strokeWidth={1.5} aria-hidden="true" />
                </Button>
              }
            />
            <TooltipPopup side="bottom">
              {gt("Open full credentials vault in Settings")}
            </TooltipPopup>
          </Tooltip>
          {!isNarrowMobile ? (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost-muted"
              aria-label={gt("Close credentials panel")}
              onClick={onClose}
            >
              <XIcon className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 pt-2 pb-7">
        {visiblePendingRequests.length > 0 ? (
          <section
            data-silan-space-credentials-pending=""
            aria-label={gt("Pending credential authorizations")}
            className="space-y-2.5"
          >
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-xs font-medium text-foreground">
                <T>Pending authorization</T>
              </h3>
              <span className="text-2xs text-muted-foreground tabular-nums">
                {gt("{count} waiting", {
                  count: visiblePendingRequests.length,
                  $context: "silan space pending credential count",
                })}
              </span>
            </div>
            <div className="space-y-2">
              {visiblePendingRequests.map((request) => {
                const originBotId =
                  request.origin?.kind === "botThread" ? request.origin.botId : undefined;
                const botName = originBotId
                  ? (actorLookup.botNamesById?.get(originBotId) ?? null)
                  : null;
                return (
                  <SilanSpacePendingRequestCard
                    key={request.id}
                    environmentId={environmentId}
                    request={request}
                    allCredentials={candidateCredentials}
                    botName={botName}
                    onResolved={onRefresh}
                  />
                );
              })}
            </div>
          </section>
        ) : null}

        {isLoading ? (
          <div className="space-y-4 pt-2" aria-busy="true">
            <p className="text-xs text-muted-foreground">
              <T>Reading credentials on this computer…</T>
            </p>
            <div className="space-y-2 py-1">
              <div className="h-3 w-2/5 rounded-md bg-silan-mist" />
              <div className="h-2.5 w-3/4 rounded-md bg-silan-mist" />
            </div>
            <div className="space-y-2 py-1">
              <div className="h-3 w-1/3 rounded-md bg-silan-mist" />
              <div className="h-2.5 w-2/3 rounded-md bg-silan-mist" />
            </div>
          </div>
        ) : isError ? (
          <div
            role="alert"
            className="space-y-2.5 rounded-xl border-l-2 border-silan-danger bg-silan-mist px-3.5 py-3 text-xs"
          >
            <div className="font-medium text-foreground">
              <T>Could not reach credentials service on this computer</T>
            </div>
            <p className="leading-4.5 text-muted-foreground">
              <T>
                The credential list failed to load and nothing was written. Check that the service
                is running and try again.
              </T>
            </p>
            <div>
              <Button type="button" variant="secondary" size="xs" onClick={onRefresh}>
                <T>Retry</T>
              </Button>
            </div>
          </div>
        ) : isEmpty ? (
          <div
            data-silan-space-credentials-empty=""
            className="flex flex-col items-start gap-2.5 py-7"
          >
            <div
              aria-hidden="true"
              className="inline-flex size-8.5 items-center justify-center rounded-lg bg-silan-mist text-muted-foreground"
            >
              <KeyRoundIcon className="size-4" strokeWidth={1.5} />
            </div>
            <div className="text-sm font-medium text-foreground">
              <T>No credentials available in this space</T>
            </div>
            <p className="max-w-[340px] text-xs leading-4.75 text-muted-foreground">
              <T>
                Credentials added here are limited to this space by default. Values stay in a
                restricted folder on this computer, write-only, and never enter chat or sync.
              </T>
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {canCreate ? (
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  disabled={pendingMutation}
                  onClick={() => setCreateDialog({ initialDraft: null })}
                >
                  <T>Add first credential</T>
                </Button>
              ) : null}
              <Button type="button" variant="ghost-muted" size="sm" onClick={onOpenVault}>
                <T>Open vault</T>
                <ArrowUpRightIcon className="size-3" strokeWidth={1.5} aria-hidden="true" />
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-3">
              <span className="min-w-0 text-xs leading-4.5 text-muted-foreground">
                <T>Values are write-only and injected into process memory only at runtime.</T>
              </span>
              {canCreate ? (
                <div className="shrink-0">
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    disabled={pendingMutation}
                    onClick={() => setCreateDialog({ initialDraft: null })}
                  >
                    <PlusIcon className="size-3.5" aria-hidden="true" />
                    <T>Add credential</T>
                  </Button>
                </div>
              ) : null}
            </div>

            {showIssueStrip ? (
              <div
                role="status"
                data-silan-space-credentials-issue-strip=""
                className="relative rounded-xl bg-silan-mist py-2.5 pr-3 pl-3.5 text-xs leading-4.5 text-muted-foreground before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-r-full before:bg-silan-ochre"
              >
                <div className="font-medium text-foreground">{issueStripTitle}</div>
                <p className="mt-0.5">
                  <T>
                    Bots or tasks relying on them will pause once expired. Re-add or rotate in
                    place.
                  </T>
                </p>
              </div>
            ) : null}

            <section className="space-y-1" aria-label={gt("Space credentials")}>
              <div className="mb-1 flex items-baseline justify-between gap-2">
                <h3 className="text-xs font-medium text-muted-foreground">
                  <T>This space</T>
                </h3>
                <span className="text-2xs text-muted-foreground">
                  <T>Only available in this space</T>
                </span>
              </div>
              {spaceActive.length === 0 ? (
                <div className="space-y-2.5 rounded-xl bg-silan-mist px-3.5 py-3">
                  <p className="text-xs leading-4.5 text-muted-foreground">
                    <T>
                      No space-specific credentials yet. Keep deployment or dedicated keys here to
                      avoid accidental cross-space use.
                    </T>
                  </p>
                  {canCreate ? (
                    <div>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={pendingMutation}
                        onClick={() => setCreateDialog({ initialDraft: null })}
                      >
                        <T>Add for this space</T>
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="space-y-0.5">
                  {spaceActive.map((item) => (
                    <SilanSpaceCredentialRow
                      key={item.credential.id}
                      item={item}
                      actorLookup={actorLookup}
                      nowMs={nowMs}
                      pending={pendingMutation}
                      canCreate={canCreate}
                      canRotate={canRotate}
                      canRevoke={canRevoke}
                      onRotate={setRotatingCred}
                      onRevoke={(credential, initialMode) =>
                        setRevokingDialog({ credential, initialMode })
                      }
                      onReadd={(credential) =>
                        setCreateDialog({
                          initialDraft: buildSpaceCredentialReaddDraft(credential),
                        })
                      }
                      onOpenVault={onOpenVault}
                    />
                  ))}
                </div>
              )}
            </section>

            {globalActive.length > 0 ? (
              <section className="space-y-1" aria-label={gt("Available globally")}>
                <div className="mb-1 flex items-baseline justify-between gap-2">
                  <h3 className="text-xs font-medium text-muted-foreground">
                    <T>Available globally</T>
                  </h3>
                  <span className="text-2xs text-muted-foreground">
                    <T>Shared across all spaces</T>
                  </span>
                </div>
                <div className="space-y-0.5">
                  {globalActive.map((item) => (
                    <SilanSpaceCredentialRow
                      key={item.credential.id}
                      item={item}
                      actorLookup={actorLookup}
                      nowMs={nowMs}
                      pending={pendingMutation}
                      canCreate={canCreate}
                      canRotate={canRotate}
                      canRevoke={canRevoke}
                      onRotate={setRotatingCred}
                      onRevoke={(credential, initialMode) =>
                        setRevokingDialog({ credential, initialMode })
                      }
                      onReadd={(credential) =>
                        setCreateDialog({
                          initialDraft: buildSpaceCredentialReaddDraft(credential),
                        })
                      }
                      onOpenVault={onOpenVault}
                    />
                  ))}
                </div>
              </section>
            ) : null}

            {inactive.length > 0 ? (
              <section className="space-y-1" aria-label={gt("Revoked & expired")}>
                <button
                  type="button"
                  aria-expanded={inactiveExpanded}
                  data-silan-space-credentials-inactive-toggle=""
                  onClick={() => setInactiveExpanded((prev) => !prev)}
                  className="-mx-2 inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors duration-(--silan-dur-press,120ms) ease-(--silan-ease-out) hover:bg-silan-row hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none"
                >
                  <ChevronRightIcon
                    aria-hidden="true"
                    strokeWidth={1.6}
                    className={cn(
                      "size-3 transition-transform duration-(--silan-dur-collapse,160ms) ease-(--silan-ease-drawer) motion-reduce:transition-none",
                      inactiveExpanded && "rotate-90",
                    )}
                  />
                  <span className="tabular-nums">
                    {gt("Revoked & expired · {count}", { count: inactive.length })}
                  </span>
                </button>

                <div
                  data-open={inactiveExpanded ? "true" : "false"}
                  className={cn(
                    "grid transition-[grid-template-rows,opacity] duration-(--silan-dur-collapse,160ms) ease-(--silan-ease-drawer) motion-reduce:transition-none",
                    inactiveExpanded
                      ? "grid-rows-[1fr] opacity-100"
                      : "pointer-events-none grid-rows-[0fr] opacity-0",
                  )}
                  inert={!inactiveExpanded || undefined}
                >
                  <div className="-mx-2.5 min-h-0 overflow-hidden px-2.5 pt-0.5 pb-1">
                    <div className="space-y-0.5">
                      {inactive.map((item) => (
                        <SilanSpaceCredentialRow
                          key={item.credential.id}
                          item={item}
                          actorLookup={actorLookup}
                          nowMs={nowMs}
                          pending={pendingMutation}
                          canCreate={canCreate}
                          canRotate={canRotate}
                          canRevoke={canRevoke}
                          onRotate={setRotatingCred}
                          onRevoke={(credential, initialMode) =>
                            setRevokingDialog({ credential, initialMode })
                          }
                          onReadd={(credential) =>
                            setCreateDialog({
                              initialDraft: buildSpaceCredentialReaddDraft(credential),
                            })
                          }
                          onOpenVault={onOpenVault}
                        />
                      ))}
                    </div>
                  </div>
                </div>
              </section>
            ) : null}
          </>
        )}
      </div>
    </>
  );

  const dialogs = (
    <>
      <CreateCredentialDialog
        open={createDialog !== null && !background}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setCreateDialog(null);
        }}
        spaces={spaces}
        initialScopeFilter={spaceId}
        initialDraft={createDialog?.initialDraft ?? null}
        pending={pendingMutation}
        onSubmit={handleCreate}
      />

      <RotateCredentialDialog
        credential={background ? null : rotatingCred}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setRotatingCred(null);
        }}
        pending={pendingMutation}
        onSubmit={(value) =>
          rotatingCred ? handleRotate(rotatingCred, value) : Promise.resolve(false)
        }
      />

      <RevokeCredentialDialog
        credential={background ? null : (revokingDialog?.credential ?? null)}
        usages={
          revokingDialog
            ? (usagesByCredentialId.get(revokingDialog.credential.id) ?? EMPTY_USAGES)
            : EMPTY_USAGES
        }
        initialMode={revokingDialog?.initialMode ?? "keepAudit"}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setRevokingDialog(null);
        }}
        pending={pendingMutation}
        onConfirm={(purge) =>
          revokingDialog ? handleRevoke(revokingDialog.credential, purge) : Promise.resolve(false)
        }
      />
    </>
  );

  if (isOverlay) {
    return (
      <>
        <Sheet
          open={open && !background}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) onClose();
          }}
        >
          <SheetPopup
            transitionDurationMs={180}
            side="right"
            showCloseButton={false}
            data-silan-side-peek=""
            data-silan-space-credentials-paper=""
          >
            <SheetHeader className="sr-only">
              <SheetTitle>
                <T context="silan space credentials panel">Credentials</T>
              </SheetTitle>
            </SheetHeader>
            <div id={panelId} className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {panelContent}
            </div>
          </SheetPopup>
        </Sheet>
        {dialogs}
      </>
    );
  }

  return (
    <>
      <aside
        id={panelId}
        data-silan-right-paper=""
        data-silan-space-credentials-paper=""
        hidden={background || undefined}
        inert={background || !open || undefined}
        data-open={open ? "true" : "false"}
        aria-label={gt("Space credentials")}
        className="w-[396px] flex-col"
      >
        {panelContent}
      </aside>
      {dialogs}
    </>
  );
}
