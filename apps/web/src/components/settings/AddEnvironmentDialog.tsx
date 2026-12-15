import { useAuth } from "@clerk/react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { m } from "~/i18n/messages";
import { pipe } from "effect/Function";
import { ChevronRightIcon, Link2Icon, PlusIcon, ShieldIcon } from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  type DesktopDiscoveredSshHost,
  type DesktopSshEnvironmentTarget,
} from "@t3tools/contracts";
import {
  RelayConnectionRegistration,
  RelayConnectionTarget,
} from "@t3tools/client-runtime/connection";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Option from "effect/Option";

import { cn } from "../../lib/utils";
import { formatDesktopSshTarget } from "./EnvironmentRow";
import { Input } from "../ui/input";
import { CommandShortcut } from "../ui/command";
import {
  Autocomplete,
  AutocompleteEmpty,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
} from "../ui/autocomplete";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { environmentCatalog } from "~/connection/catalog";
import {
  connectPairing as connectPairingAtom,
  connectSshEnvironment as connectSshEnvironmentAtom,
} from "~/connection/onboarding";
import { useEnvironmentQuery } from "~/state/query";
import { desktopSshHostsStateAtom, filterDiscoveredSshHosts } from "~/state/desktopSshHosts";
import {
  type EnvironmentPresentation,
  usePrimaryEnvironmentId,
  useRelayEnvironmentDiscovery,
} from "~/state/environments";
import { retryClerkLoad, useClerkLoadFailed } from "../clerk/clerkLoadFailure";
import { useT3ConnectAuthPrompt } from "../clerk/useT3ConnectAuthPrompt";
import { CloudEnvironmentConnectRows } from "../cloud/CloudEnvironmentConnectList";
import { SignInServiceUnreachableCard } from "../cloud/SilanConnectErrorCard";
import { useAtomCommand } from "../../state/use-atom-command";
import { primaryServerKeybindingsAtom } from "~/state/server";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  threadJumpCommandForIndex,
  threadJumpIndexFromCommand,
} from "../../keybindings";
import {
  parseManualDesktopSshTarget,
  parsePairingUrlFields,
  parseRemotePairingFields,
  formatDesktopSshConnectionError,
} from "./ConnectionsSettings.logic";

const SSH_ENVIRONMENTS_ENABLED: boolean = false;
const EMPTY_DISCOVERED_SSH_HOSTS: ReadonlyArray<DesktopDiscoveredSshHost> = [];
// known_hosts can list one host on several ports. Its own bracketed form keeps an IPv6
// host's port separate from the address; no portless known_hosts entry has that form.
const sshHostSuggestionValue = (target: DesktopDiscoveredSshHost) =>
  target.port === null ? target.alias : `[${target.alias}]:${target.port}`;

export function AddEnvironmentDialog({
  open,
  routeTarget,
  error,
  savedEnvironments,
  showTrigger = true,
  initialAdvancedOpen = false,
  onOpenChange,
  onErrorChange,
}: {
  readonly open: boolean;
  readonly routeTarget: EnvironmentPresentation | null;
  readonly error: string | null;
  readonly savedEnvironments: ReadonlyArray<EnvironmentPresentation>;
  readonly showTrigger?: boolean;
  readonly initialAdvancedOpen?: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onErrorChange: (error: string | null) => void;
}) {
  const gt = useGT();
  const desktopBridge = window.desktopBridge;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const connectPairing = useAtomCommand(connectPairingAtom, { reportFailure: false });
  const connectSshEnvironment = useAtomCommand(connectSshEnvironmentAtom, {
    reportFailure: false,
  });
  const registerEnvironment = useAtomCommand(environmentCatalog.register, {
    reportFailure: false,
  });
  const relayDiscoveryState = useRelayEnvironmentDiscovery();
  const showCloudPrimary = routeTarget === null && hasCloudPublicConfig();
  const [advancedOpen, setAdvancedOpen] = useState(() => !showCloudPrimary || initialAdvancedOpen);
  const hostInputRef = useRef<HTMLInputElement>(null);

  const savedDesktopSshEnvironmentKeys = (() => {
    const keys = new Set<string>();
    for (const environment of savedEnvironments) {
      const profile = environment.entry.profile;
      if (
        environment.entry.target._tag !== "SshConnectionTarget" ||
        Option.isNone(profile) ||
        profile.value._tag !== "SshConnectionProfile"
      ) {
        continue;
      }
      const target = profile.value.target;
      keys.add(target.alias);
      keys.add(formatDesktopSshTarget(target));
    }
    return keys;
  })();
  const [savedBackendMode, setSavedBackendMode] = useState<"remote" | "ssh">("remote");
  const [savedBackendHost, setSavedBackendHost] = useState("");
  const [savedBackendPairingCode, setSavedBackendPairingCode] = useState("");
  const [savedBackendSshHost, setSavedBackendSshHost] = useState("");
  const [savedBackendSshUsername, setSavedBackendSshUsername] = useState("");
  const [savedBackendSshPort, setSavedBackendSshPort] = useState("");
  const [sshHostSuggestionsOpen, setSshHostSuggestionsOpen] = useState(false);
  const highlightedSshHostRef = useRef<DesktopDiscoveredSshHost | undefined>(undefined);
  const [isAddingSavedBackend, setIsAddingSavedBackend] = useState(false);
  const savedBackendSessionRef = useRef(0);
  const isSshDiscoveryActive =
    SSH_ENVIRONMENTS_ENABLED && desktopBridge !== undefined && open && savedBackendMode === "ssh";
  const desktopSshHosts = useEnvironmentQuery(
    isSshDiscoveryActive ? desktopSshHostsStateAtom : null,
    useMessages(),
  );
  // The discovery atom is kept alive across dialog opens, so re-read SSH config
  // each time the SSH tab is shown; stale hosts stay visible while it refreshes.
  const refreshDesktopSshHosts = desktopSshHosts.refresh;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- rereads desktop SSH config through the bridge each time the SSH tab is shown
  useEffect(() => {
    if (isSshDiscoveryActive) refreshDesktopSshHosts();
  }, [isSshDiscoveryActive, refreshDesktopSshHosts]);

  // Sync disclosure default when opening in manual-first vs sign-in-first mode.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setAdvancedOpen(!showCloudPrimary || initialAdvancedOpen);
    }
  }

  const discoveredSshHosts = desktopSshHosts.data ?? EMPTY_DISCOVERED_SSH_HOSTS;
  const unsavedDiscoveredSshHosts = discoveredSshHosts.filter((target) => {
    const address = formatDesktopSshTarget(target);
    return (
      !savedDesktopSshEnvironmentKeys.has(target.alias) &&
      (target.source === "ssh-config" || !savedDesktopSshEnvironmentKeys.has(address))
    );
  });
  const filteredDiscoveredSshHosts = filterDiscoveredSshHosts(
    unsavedDiscoveredSshHosts,
    savedBackendSshHost,
  );
  const isLoadingDiscoveredSshHosts = desktopSshHosts.isPending && desktopSshHosts.data === null;
  const discoveredSshHostsError = desktopSshHosts.error;
  const hasSshHostSuggestionContent =
    SSH_ENVIRONMENTS_ENABLED &&
    desktopBridge !== undefined &&
    (isLoadingDiscoveredSshHosts || unsavedDiscoveredSshHosts.length > 0);
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      savedBackendSessionRef.current += 1;
      setSavedBackendMode("remote");
      setSavedBackendHost("");
      setSavedBackendPairingCode("");
      setSavedBackendSshHost("");
      setSavedBackendSshUsername("");
      setSavedBackendSshPort("");
      setAdvancedOpen(!showCloudPrimary);
    }
    onOpenChange(nextOpen);
  };
  const connectSavedBackendSshTarget = async (target: DesktopSshEnvironmentTarget) => {
    const session = savedBackendSessionRef.current;
    setIsAddingSavedBackend(true);
    onErrorChange(null);
    const result = await connectSshEnvironment({
      target,
      label: "",
      ...(routeTarget ? { expectedEnvironmentId: routeTarget.environmentId } : {}),
    });
    if (result._tag === "Failure") {
      if (session === savedBackendSessionRef.current && !isAtomCommandInterrupted(result)) {
        pipe(squashAtomCommandFailure(result), formatDesktopSshConnectionError, onErrorChange);
      }
      setIsAddingSavedBackend(false);
      return;
    }

    handleOpenChange(false);
    toastManager.add({
      type: "success",
      title: routeTarget ? gt("Route added") : gt("Computer connected"),
      description: routeTarget
        ? gt("{computer} can now be reached over SSH {host}.", {
            computer: routeTarget.label,
            host: target.alias,
          })
        : gt("{host} is ready over SSH.", { host: target.alias }),
    });
    setIsAddingSavedBackend(false);
  };

  const handleAddSavedBackend = async () => {
    if (savedBackendMode === "ssh") {
      let target: DesktopSshEnvironmentTarget;
      try {
        target = parseManualDesktopSshTarget({
          host: savedBackendSshHost,
          username: savedBackendSshUsername,
          port: savedBackendSshPort,
        });
      } catch (error) {
        onErrorChange(formatDesktopSshConnectionError(error));
        return;
      }

      await connectSavedBackendSshTarget(target);
      return;
    }

    setIsAddingSavedBackend(true);
    onErrorChange(null);
    let remotePairingInput: ReturnType<typeof parseRemotePairingFields>;
    try {
      remotePairingInput = parseRemotePairingFields({
        host: savedBackendHost,
        pairingCode: savedBackendPairingCode,
      });
    } catch (error) {
      const message =
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : gt("Could not connect this computer.");
      onErrorChange(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not connect computer"),
          description: message,
        }),
      );
      setIsAddingSavedBackend(false);
      return;
    }

    const result = await connectPairing({
      ...remotePairingInput,
      ...(routeTarget ? { expectedEnvironmentId: routeTarget.environmentId } : {}),
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        const message =
          error instanceof Error
            ? (thrownErrorMessage(error, m) ?? error.message)
            : gt("Could not connect this computer.");
        onErrorChange(message);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Could not connect computer"),
            description: message,
          }),
        );
      }
      setIsAddingSavedBackend(false);
      return;
    }

    handleOpenChange(false);
    toastManager.add(
      routeTarget
        ? {
            type: "success",
            title: gt("Route added"),
            description: gt("{computer} now has another way to connect.", {
              computer: routeTarget.label,
            }),
          }
        : {
            type: "success",
            title: gt("Computer connected"),
            description: gt("This computer is saved and will reconnect automatically."),
          },
    );
    setIsAddingSavedBackend(false);
  };

  const handleSavedBackendSshFieldKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && savedBackendSshHost.trim().length > 0) {
      event.preventDefault();
      void handleAddSavedBackend();
    }
  };

  const handleSelectSshHostSuggestion = async (target: DesktopDiscoveredSshHost) => {
    if (isAddingSavedBackend || !desktopBridge) return;

    const session = savedBackendSessionRef.current;
    setIsAddingSavedBackend(true);
    onErrorChange(null);
    setSavedBackendSshHost(target.alias);
    let resolved: DesktopSshEnvironmentTarget;
    try {
      resolved = await desktopBridge.resolveSshHost(target.alias);
    } catch (error) {
      if (session === savedBackendSessionRef.current) {
        onErrorChange(formatDesktopSshConnectionError(error));
      }
      setIsAddingSavedBackend(false);
      return;
    }
    if (session !== savedBackendSessionRef.current) {
      setIsAddingSavedBackend(false);
      return;
    }
    if (target.port !== null) resolved = { ...resolved, port: target.port };
    setSavedBackendSshUsername(resolved.username ?? "");
    setSavedBackendSshPort(resolved.port === null ? "" : String(resolved.port));
    await connectSavedBackendSshTarget(resolved);
  };

  const handleSavedBackendSshHostKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;

    const isSshHostPopupVisible = sshHostSuggestionsOpen && hasSshHostSuggestionContent;
    if (isSshHostPopupVisible) {
      const command = resolveShortcutCommand(event, keybindings, {
        platform: navigator.platform,
        context: { modelPickerOpen: false },
      });
      const index = threadJumpIndexFromCommand(command ?? "");
      const target = index === null ? undefined : filteredDiscoveredSshHosts[index];
      if (target) {
        event.preventDefault();
        event.stopPropagation();
        setSshHostSuggestionsOpen(false);
        void handleSelectSshHostSuggestion(target);
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }

    const hasHighlightedSshHost =
      isSshHostPopupVisible && highlightedSshHostRef.current !== undefined;
    if (
      !event.defaultPrevented &&
      !hasHighlightedSshHost &&
      event.key === "Enter" &&
      savedBackendSshHost.trim().length > 0
    ) {
      event.preventDefault();
      void handleAddSavedBackend();
    }
  };

  const handleSavedBackendHostChange = (value: string) => {
    const parsedPairingUrl = parsePairingUrlFields(value);
    if (parsedPairingUrl) {
      setSavedBackendHost(parsedPairingUrl.host);
      setSavedBackendPairingCode(parsedPairingUrl.pairingCode);
      return;
    }
    setSavedBackendHost(value);
  };

  const handleRemoteFieldKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && savedBackendHost.trim().length > 0) {
      event.preventDefault();
      void handleAddSavedBackend();
    }
  };

  const relayRouteOffer =
    routeTarget !== null &&
    !routeTarget.relayManaged &&
    relayDiscoveryState.environments.has(routeTarget.environmentId)
      ? relayDiscoveryState.environments.get(routeTarget.environmentId)!.environment
      : null;

  const addRelayRoute = async () => {
    if (relayRouteOffer === null || routeTarget === null) return;
    setIsAddingSavedBackend(true);
    const result = await registerEnvironment(
      new RelayConnectionRegistration({
        target: new RelayConnectionTarget({
          environmentId: relayRouteOffer.environmentId,
          label: routeTarget.label,
        }),
      }),
    );
    setIsAddingSavedBackend(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        onErrorChange(
          error instanceof Error
            ? (thrownErrorMessage(error, m) ?? error.message)
            : gt("Could not add the route."),
        );
      }
      return;
    }
    handleOpenChange(false);
    toastManager.add({
      type: "success",
      title: gt("Route added"),
      description: gt(
        "{computer} falls back to Silan Connect when its other routes are unreachable.",
        { computer: routeTarget.label },
      ),
    });
  };

  const renderRemoteModeBody = () => (
    <div className="space-y-2.5">
      {relayRouteOffer !== null ? (
        <div className="flex items-center justify-between gap-3 rounded-lg bg-silan-mist px-3 py-2 ring-1 ring-inset ring-silan-line">
          <p className="text-xs text-muted-foreground">
            <T>This computer is on your Silan Connect account. Use it as a backup route.</T>
          </p>
          <Button
            size="xs"
            variant="outline"
            disabled={isAddingSavedBackend}
            onClick={() => void addRelayRoute()}
          >
            <T>Add Silan Connect</T>
          </Button>
        </div>
      ) : null}
      <p className="text-2xs text-muted-foreground">
        <T>For office networks, self-hosted setups, or an existing pairing link:</T>
      </p>
      <div className="flex h-9 items-center gap-2 rounded-lg bg-background px-3 text-sm ring-1 ring-inset ring-input focus-within:ring-ring">
        <Link2Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <Input
          ref={hostInputRef}
          unstyled
          nativeInput
          aria-label={gt("Computer address or pairing link")}
          value={savedBackendHost}
          onChange={(event) => handleSavedBackendHostChange(event.target.value)}
          onKeyDown={handleRemoteFieldKeyDown}
          placeholder={gt(
            "Paste a pairing link or enter computer address (e.g. my-mac.example.com)",
          )}
          disabled={isAddingSavedBackend}
          spellCheck={false}
          className="min-w-0 flex-1"
        />
      </div>
      <div className="grid items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <Input
          aria-label={gt("6-digit pairing code")}
          value={savedBackendPairingCode}
          onChange={(event) => setSavedBackendPairingCode(event.target.value)}
          onKeyDown={handleRemoteFieldKeyDown}
          placeholder={gt("6-digit pairing code")}
          disabled={isAddingSavedBackend}
          spellCheck={false}
        />
        <Button
          variant="secondary"
          disabled={isAddingSavedBackend}
          onClick={() => void handleAddSavedBackend()}
        >
          {isAddingSavedBackend
            ? gt("Connecting…")
            : routeTarget
              ? gt("Add route")
              : gt("Connect this computer")}
        </Button>
      </div>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </div>
  );

  const renderSshFields = () => (
    <div className="space-y-4">
      <div className="space-y-3">
        <div className="block">
          <label
            htmlFor="saved-backend-ssh-host"
            className="mb-1.5 block text-xs font-medium text-foreground"
          >
            <T>SSH host or alias</T>
          </label>
          <Autocomplete
            items={filteredDiscoveredSshHosts}
            itemToStringValue={sshHostSuggestionValue}
            mode="none"
            openOnInputClick
            open={sshHostSuggestionsOpen}
            onOpenChange={setSshHostSuggestionsOpen}
            onItemHighlighted={(target) => {
              highlightedSshHostRef.current = target;
            }}
            value={savedBackendSshHost}
            onValueChange={(value, eventDetails) => {
              setSavedBackendSshHost(value);
              if (eventDetails.reason !== "item-press") return;

              const target = filteredDiscoveredSshHosts.find(
                (host) => sshHostSuggestionValue(host) === value,
              );
              if (target) void handleSelectSshHostSuggestion(target);
            }}
          >
            <AutocompleteInput
              id="saved-backend-ssh-host"
              onKeyDown={handleSavedBackendSshHostKeyDown}
              placeholder={gt("Hostname or SSH alias")}
              disabled={isAddingSavedBackend}
              spellCheck={false}
            />
            {hasSshHostSuggestionContent ? (
              <AutocompletePopup>
                {isLoadingDiscoveredSshHosts ? (
                  <div className="px-3 py-2 text-xs text-muted-foreground">
                    <T>Loading hosts…</T>
                  </div>
                ) : filteredDiscoveredSshHosts.length > 0 ? (
                  <AutocompleteList className="max-h-72">
                    {filteredDiscoveredSshHosts.map((target, index) => {
                      const address = formatDesktopSshTarget(target);
                      const shortcutCommand = index < 9 ? threadJumpCommandForIndex(index) : null;
                      const shortcutLabel = shortcutCommand
                        ? shortcutLabelForCommand(keybindings, shortcutCommand, navigator.platform)
                        : null;
                      return (
                        <AutocompleteItem
                          key={`${target.alias}:${target.hostname}:${target.port ?? ""}`}
                          value={target}
                          className="h-8 min-h-8 whitespace-nowrap"
                        >
                          <span className="min-w-0 truncate text-sm font-medium">
                            {target.alias}
                          </span>
                          {address !== target.alias ? (
                            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                              {address}
                            </span>
                          ) : (
                            <span className="flex-1" />
                          )}
                          {shortcutLabel ? (
                            <CommandShortcut className="shrink-0">{shortcutLabel}</CommandShortcut>
                          ) : null}
                        </AutocompleteItem>
                      );
                    })}
                  </AutocompleteList>
                ) : (
                  <AutocompleteEmpty className="break-all">
                    <T>
                      No hosts match "<Var>{savedBackendSshHost.trim()}</Var>".
                    </T>
                  </AutocompleteEmpty>
                )}
              </AutocompletePopup>
            ) : null}
          </Autocomplete>
        </div>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem]">
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-foreground">
              <T>Username</T>
            </span>
            <Input
              value={savedBackendSshUsername}
              onChange={(event) => setSavedBackendSshUsername(event.target.value)}
              onKeyDown={handleSavedBackendSshFieldKeyDown}
              placeholder="root"
              disabled={isAddingSavedBackend}
              spellCheck={false}
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-foreground">
              <T>Port</T>
            </span>
            <Input
              value={savedBackendSshPort}
              onChange={(event) => setSavedBackendSshPort(event.target.value)}
              onKeyDown={handleSavedBackendSshFieldKeyDown}
              placeholder="22"
              inputMode="numeric"
              disabled={isAddingSavedBackend}
              spellCheck={false}
            />
          </label>
        </div>
        {error || discoveredSshHostsError ? (
          <Alert variant="error">
            <AlertDescription>{error ?? discoveredSshHostsError}</AlertDescription>
          </Alert>
        ) : null}
        <Button
          variant="secondary"
          className="w-full"
          disabled={isAddingSavedBackend}
          onClick={() => void handleAddSavedBackend()}
        >
          <PlusIcon className="size-3.5" />
          {isAddingSavedBackend
            ? gt("Connecting…")
            : routeTarget
              ? gt("Add route")
              : gt("Connect this computer")}
        </Button>
      </div>
    </div>
  );

  const expandManualPairing = () => {
    setAdvancedOpen(true);
    window.setTimeout(() => hostInputRef.current?.focus(), 0);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      {showTrigger ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <DialogTrigger
                render={
                  <Button size="xs" variant="ghost-muted" aria-label={gt("Connect computer")}>
                    <PlusIcon className="size-3" />
                    <span>
                      <T>Connect computer</T>
                    </span>
                  </Button>
                }
              />
            }
          />
          <TooltipPopup side="top">
            <T>Connect computer</T>
          </TooltipPopup>
        </Tooltip>
      ) : null}
      <DialogPopup className="max-h-[85dvh] sm:max-w-[492px]">
        <DialogHeader>
          <DialogTitle data-silan-settings-display="">
            {routeTarget
              ? gt("Add a route to {computer}", { computer: routeTarget.label })
              : gt("Connect your other computers")}
          </DialogTitle>
          <DialogDescription>
            {routeTarget
              ? gt(
                  "Pair this computer again over another address, such as its Tailscale name. It joins the existing routes instead of adding a duplicate.",
                )
              : gt(
                  "Sign in with the same account to reconnect across desktop, web, and mobile, or connect directly with a pairing code.",
                )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3.5">
            {showCloudPrimary ? (
              <AddEnvironmentCloudSignInSection
                savedEnvironments={savedEnvironments}
                onUsePairingCode={expandManualPairing}
                onBeforeSignIn={() => handleOpenChange(false)}
              />
            ) : null}

            {showCloudPrimary ? (
              <div
                data-silan-advanced-pairing=""
                className="overflow-hidden rounded-xl bg-background ring-1 ring-inset ring-silan-line"
              >
                <button
                  type="button"
                  aria-expanded={advancedOpen}
                  onClick={() => setAdvancedOpen((current) => !current)}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <Link2Icon aria-hidden className="size-3.5 shrink-0" />
                    <span className="truncate">
                      <T>Other ways to connect (pairing link, code, or custom domain)</T>
                    </span>
                  </span>
                  <ChevronRightIcon
                    aria-hidden
                    className={cn(
                      "size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
                      advancedOpen && "rotate-90",
                    )}
                  />
                </button>
                {advancedOpen ? (
                  <div className="border-t border-silan-line px-3.5 pt-3 pb-3.5">
                    {SSH_ENVIRONMENTS_ENABLED && savedBackendMode === "ssh"
                      ? renderSshFields()
                      : renderRemoteModeBody()}
                  </div>
                ) : null}
              </div>
            ) : (
              <div>
                {SSH_ENVIRONMENTS_ENABLED && savedBackendMode === "ssh"
                  ? renderSshFields()
                  : renderRemoteModeBody()}
              </div>
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function AddEnvironmentCloudSignInSection({
  savedEnvironments,
  onUsePairingCode,
  onBeforeSignIn,
}: {
  readonly savedEnvironments: ReadonlyArray<EnvironmentPresentation>;
  readonly onUsePairingCode: () => void;
  readonly onBeforeSignIn: () => void;
}) {
  const gt = useGT();
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const loadFailed = useClerkLoadFailed();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  const primaryEnvironmentId = usePrimaryEnvironmentId();

  if (loadFailed) {
    return (
      <SignInServiceUnreachableCard onUsePairingCode={onUsePairingCode} onRetry={retryClerkLoad} />
    );
  }

  const handleOpenSignIn = () => {
    onBeforeSignIn();
    openAuthPrompt();
  };

  return (
    <div className="flex flex-col gap-3 rounded-xl bg-silan-mist p-4 ring-1 ring-inset ring-silan-line">
      <div>
        <p className="text-sm font-medium text-foreground">
          <T>Sign in to connect your other computers</T>
        </p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
          <T>
            Computers signed into the same account show up automatically, without addresses or
            pairing codes.
          </T>
        </p>
      </div>

      {isSignedIn ? (
        <div className="overflow-hidden rounded-xl bg-background ring-1 ring-inset ring-silan-line">
          <CloudEnvironmentConnectRows
            primaryEnvironmentId={primaryEnvironmentId}
            savedEnvironments={savedEnvironments}
            showSavedEnvironments
            empty={
              <p className="px-3.5 py-3 text-xs text-muted-foreground">
                {gt("Signed in. Computers on your account will appear and connect automatically.")}
              </p>
            }
          />
        </div>
      ) : (
        <Button type="button" disabled={!isLoaded} onClick={handleOpenSignIn} className="w-full">
          <T>Sign in to Silan account</T>
        </Button>
      )}

      <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
        <ShieldIcon aria-hidden className="size-3.5 shrink-0" />
        <span>
          <T>Chats, notes, and files stay on each computer over an end-to-end encrypted link.</T>
        </span>
      </div>
    </div>
  );
}
