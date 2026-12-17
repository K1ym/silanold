import { useAtomValue } from "@effect/atom-react";
import { connectionErrorText, connectionStatusTitle } from "@t3tools/client-runtime/connection";
import {
  errorDisplayMessage,
  safeErrorLogAttributes,
  thrownErrorMessage,
} from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  PROVIDER_DISPLAY_NAMES,
  ProviderDriverKind,
  defaultInstanceIdForDriver,
  disallowedProviderMessage,
  isManagedDriverAllowed,
  isProviderDriverSupportedOnConfig,
  resolveEnvironmentMachineKind,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  type AcpRegistryUrlAuthAction,
  type EnvironmentId,
  type ProjectId,
  type ProviderDiscoveryNotice,
  type ProviderInstallState,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import {
  getBackgroundActivityPresetSettings,
  resolveServerBackgroundActivitySettings,
} from "@t3tools/shared/backgroundActivitySettings";
import * as Arr from "effect/Array";
import * as Duration from "effect/Duration";
import * as Result from "effect/Result";
import { T, Var, msg, useGT, useMessages } from "gt-react";
import { CheckCircle2Icon, ChevronLeftIcon, PlusIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { RefreshIcon } from "~/components/ui/refresh-icon";
import { useManagedPolicy } from "~/state/managedPolicy";
import { isDesktopLocalConnectionTarget } from "../../connection/desktopLocal";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
  useToggleEnvironmentModelFavorite,
  useUpdateEnvironmentModelPreferences,
  useUpdateEnvironmentSettings,
} from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { m as resolveNow, type MessageResolver } from "../../i18n/messages";
import { resolveSilanEnvironmentDisplayLabel } from "../../silan/shell/silanMachineLabel.logic";
import { cn } from "../../lib/utils";
import { ensureLocalApi } from "../../localApi";
import { resolveAppModelSelectionState } from "../../modelSelection";
import { useProjects } from "../../state/entities";
import {
  useEnvironments,
  usePrimaryEnvironmentId,
  type EnvironmentPresentation,
} from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import {
  EMPTY_SERVER_PROVIDERS,
  providersIgnoringCheckedAtAtom,
  serverEnvironment,
} from "../../state/server";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentSessionState,
} from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  ConnectionStatusDot,
  connectionPhaseDotClassName,
  connectionPhasePingClassName,
} from "../ConnectionStatusDot";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { ManagedControl } from "../ManagedPolicy";
import {
  isProviderSettingsUpdateCandidate,
  isProviderUpdateActive,
  type ProviderSettingsUpdateCandidate,
} from "../ProviderUpdateLaunchNotification.logic";
import { useProviderUpdates } from "../ProviderUpdatesAction";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { ScrollArea } from "../ui/scroll-area";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AddProviderDialog } from "./AddProviderDialog";
import { AddProviderInstanceDialog } from "./AddProviderInstanceDialog";
import { CodexManagedRuntimeFields, CodexSetupSection } from "./CodexSetupSection";
import { readCodexSetupMode } from "./CodexSetupSection.logic";
import { DeleteProviderDialog } from "./DeleteProviderDialog";
import { ExpandableText } from "./ExpandableText";
import { IntervalSecondsField } from "./IntervalSecondsField";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { ProviderCliInstallSection } from "./ProviderCliInstallSection";
import { ProviderInstanceCard } from "./ProviderInstanceCard";
import {
  buildProviderEnvironmentOptions,
  buildProviderInstanceOverridePatch,
  buildResetDefaultProviderInstanceMutation,
  classifyProviderEnvironmentAccess,
  hasCustomProviderInstanceSettings,
  isDefaultProviderInstanceVisibleInList,
  isProviderSettingsEnvironmentAvailable,
  resolveRemoteOperateAccess,
  resolveSelectedProviderEnvironmentId,
  type ProviderEnvironmentAccess,
  type ProviderOperateAccess,
} from "./ProviderSettingsPanel.logic";
import { ProviderSetupSection, readAntigravityAuthMethod } from "./ProviderSetupSection";
import { useSecretSources } from "./SecretSourceInput";
import { SettingsGroup } from "./SettingsGroup";
import {
  PROVIDER_HEALTH_INTERVAL_STEP_SECONDS,
  backgroundActivityOverrideSettings,
  buildProviderInstanceUpdatePatch,
  durationToSeconds,
} from "./SettingsPanels.logic";
import { providerClients } from "./providerDriverMeta";
import {
  formatHostPlatformLabel,
  hasManagedRuntimeFiles,
  readManagedRuntimeBytes,
  resolveNarrowProviderView,
} from "./providerManagement.logic";
import {
  PolicyTooltip,
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
  useSettingsSearchTargetId,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const NARROW_PROVIDERS_MEDIA_QUERY = "(max-width: 959px)";

function providerInstanceName(instance: ProviderInstanceConfig): string {
  return (
    instance.displayName?.trim() ||
    providerClients.get(instance.driver)?.label ||
    String(instance.driver)
  );
}

async function confirmProviderInstanceRemoval(
  question: string,
  consequence = "",
): Promise<boolean> {
  const message = `${question}\n${resolveNow(msg("Its saved settings, including any custom binary path, will be removed."))}${consequence}`;
  const confirmed = await settlePromise(() =>
    ensureLocalApi().dialogs.confirm(message, { variant: "destructive" }),
  );
  return confirmed._tag === "Success" && confirmed.value;
}

function modelListChanges(current: ReadonlyArray<string>, next: ReadonlyArray<string>) {
  const currentSet = new Set(current);
  const nextSet = new Set(next.map((model) => model.trim()).filter(Boolean));
  return [...new Set([...currentSet, ...nextSet])]
    .filter((model) => currentSet.has(model) !== nextSet.has(model))
    .map((model) => ({ model, selected: nextSet.has(model) }));
}

function providerConfigString(config: unknown, key: string): string | null {
  if (config === null || typeof config !== "object") return null;
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

const PROVIDER_SETTINGS = providerClients.definitions.map((definition) => ({
  provider: definition.driverKind,
  hasDefaultInstance: definition.hasDefaultInstance !== false,
}));

function configuredBinaryPath(config: unknown): string {
  if (config === null || typeof config !== "object" || !("binaryPath" in config)) return "";
  return typeof config.binaryPath === "string" ? config.binaryPath.trim() : "";
}

// Subscribe only in the label because every status push restamps all providers' checkedAt.
function ProviderLastChecked({ environmentId }: { environmentId: EnvironmentId }) {
  const serverProviders =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const lastCheckedAt =
    serverProviders.length > 0
      ? serverProviders.reduce(
          (latest, provider) => (provider.checkedAt > latest ? provider.checkedAt : latest),
          serverProviders[0]!.checkedAt,
        )
      : null;
  const lastCheckedRelative = useRelativeTimeState(lastCheckedAt);
  const gt = useGT();

  if (lastCheckedRelative.status === "missing") {
    return null;
  }

  if (lastCheckedRelative.status === "invalid") {
    return (
      <span>
        <T>Checked unavailable</T>
      </span>
    );
  }

  return (
    <span>
      {lastCheckedRelative.suffix ? (
        <T context="the time is an elapsed time such as 5m">
          Checked{" "}
          <span className="font-mono tabular-nums">
            <Var>{lastCheckedRelative.value}</Var>
          </span>{" "}
          ago
        </T>
      ) : (
        gt("Checked {time}", { time: lastCheckedRelative.value })
      )}
    </span>
  );
}

const T3_CONNECT_NAME = "Silan Connect";

function providerEnvironmentDetail(
  environment: EnvironmentPresentation,
  resolve: MessageResolver,
): string {
  if (environment.entry.target._tag === "PrimaryConnectionTarget")
    return resolve(msg("Primary device"));
  if (environment.relayManaged) return T3_CONNECT_NAME;
  if (environment.entry.target._tag === "SshConnectionTarget") return "SSH";
  if (isDesktopLocalConnectionTarget(environment.entry.target)) return resolve(msg("Local device"));
  return environment.displayUrl ?? resolve(msg("Remote device"));
}

function ProviderDiscoveryBanner({
  notices,
  onInspect,
  onDismiss,
}: {
  readonly notices: ReadonlyArray<ProviderDiscoveryNotice>;
  readonly onInspect: (notice: ProviderDiscoveryNotice) => void;
  readonly onDismiss: (ids: ReadonlyArray<string>) => void;
}) {
  const gt = useGT();
  const latest = notices[0];
  if (!latest) return null;

  return (
    <div
      data-silan-provider-discovery-banner=""
      className="flex items-center justify-between gap-3 rounded-xl border border-primary/25 bg-accent/65 px-3.5 py-2.5 text-xs"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 text-foreground">
        <CheckCircle2Icon className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
        <span className="min-w-0 truncate">
          {notices.length === 1 ? (
            <T>
              Found newly installed{" "}
              <strong className="font-medium">
                <Var>{latest.displayName}</Var>
              </strong>{" "}
              on this device and enabled it automatically.
            </T>
          ) : (
            gt(
              "Found {count} newly installed providers on this device and enabled them automatically.",
              {
                count: notices.length,
              },
            )
          )}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button type="button" size="xs" variant="link" onClick={() => onInspect(latest)}>
          <T>View</T>
        </Button>
        <Button
          type="button"
          size="icon-micro"
          variant="ghost-muted"
          aria-label={gt("Dismiss discovery notice")}
          onClick={() => onDismiss(notices.map((notice) => notice.id))}
        >
          <XIcon className="size-3" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}

function ProviderUpdatesBanner({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const { machines, updateAll } = useProviderUpdates();
  const pendingRef = useRef(false);
  const [isUpdatingAll, setIsUpdatingAll] = useState(false);

  const matchingMachines = machines.filter((machine) => machine.environmentId === environmentId);
  const candidates = matchingMachines.flatMap((machine) => machine.candidates);
  if (candidates.length === 0 && !isUpdatingAll) return null;

  const providerNames = candidates
    .map((candidate) => PROVIDER_DISPLAY_NAMES[candidate.driver] ?? candidate.driver)
    .join(", ");

  const handleUpdateAll = async () => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setIsUpdatingAll(true);
    await settlePromise(() => updateAll());
    pendingRef.current = false;
    setIsUpdatingAll(false);
  };

  return (
    <div
      data-silan-provider-updates-banner=""
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-accent/65 px-4 py-3 ring-1 ring-inset ring-primary/25"
    >
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-foreground">
          {gt(
            "{count, plural, one {{count} coding provider update available} other {{count} coding provider updates available}}",
            { count: candidates.length },
          )}
        </div>
        {providerNames ? (
          <p className="mt-0.5 truncate text-xs text-muted-foreground">{providerNames}</p>
        ) : null}
      </div>
      <Button
        type="button"
        size="sm"
        disabled={isUpdatingAll}
        onClick={() => void handleUpdateAll()}
      >
        {isUpdatingAll ? <T>Updating…</T> : <T>Update all</T>}
      </Button>
    </div>
  );
}

const providerCardHeightClassName =
  "@min-[48rem]/providers:h-[min(46rem,calc(100dvh-10.5rem))] @min-[48rem]/providers:min-h-[32rem]";

function ProviderSettingsPlaceholder({
  deviceTabs,
  icon,
  title,
  description,
  children,
}: {
  readonly deviceTabs?: ReactNode;
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly children?: ReactNode;
}) {
  const searchableSetting = useSearchableSetting();
  return (
    <SettingsSection {...searchableSetting("providers")} variant="plain">
      {deviceTabs ? (
        <div className="flex min-h-11 min-w-0 items-center px-3 sm:px-4">{deviceTabs}</div>
      ) : null}
      <SettingsGroup
        divided={false}
        className={cn(
          providerCardHeightClassName,
          "scrollbar-gutter-both flex overflow-x-hidden overflow-y-auto",
        )}
      >
        <Empty>
          <EmptyMedia variant="icon">{icon}</EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{title}</EmptyTitle>
            <EmptyDescription>{description}</EmptyDescription>
          </EmptyHeader>
          {children ? <EmptyContent className="max-w-xl">{children}</EmptyContent> : null}
        </Empty>
      </SettingsGroup>
    </SettingsSection>
  );
}

function EnvironmentUnavailablePlaceholder({
  environment,
  access,
  deviceTabs,
}: {
  readonly environment: EnvironmentPresentation;
  readonly access: Exclude<ProviderEnvironmentAccess, { kind: "editable" | "read-only" }>;
  readonly deviceTabs?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const isLoading = access.kind === "loading";
  const title = isLoading
    ? gt("Loading provider settings")
    : access.kind === "error"
      ? gt("Could not connect to this device")
      : gt("Provider settings are unavailable");
  const description = isLoading
    ? access.reason === "permissions"
      ? gt("Checking what this session is allowed to change.")
      : gt("Waiting for {environment}''s configuration.", { environment: environment.label })
    : connectionStatusTitle(environment.connection, m);
  const error = isLoading ? null : connectionErrorText(environment.connection, m);
  // Wedged devices can remain here indefinitely; a spinner would continuously repaint.
  return (
    <ProviderSettingsPlaceholder
      deviceTabs={deviceTabs}
      icon={
        <EnvironmentMachineIcon kind={resolveEnvironmentMachineKind(environment.serverConfig)} />
      }
      title={title}
      description={description}
    >
      {error ? (
        <ExpandableText
          key={environment.environmentId}
          text={error}
          className="w-full text-left font-mono text-xs leading-relaxed text-muted-foreground"
        />
      ) : null}
    </ProviderSettingsPlaceholder>
  );
}

interface ProviderSettingsTarget {
  readonly environmentId?: EnvironmentId;
  readonly instanceId?: ProviderInstanceId;
  readonly scoped?: boolean;
  readonly environmentIds?: readonly EnvironmentId[];
  readonly projectIds?: readonly ProjectId[];
  readonly onNavigateBackToSettings?: () => void;
  readonly onSelectInstanceId?: (instanceId: ProviderInstanceId | null) => void;
}

export function ProviderSettingsPanel(target: ProviderSettingsTarget) {
  const isNarrow = useMediaQuery(NARROW_PROVIDERS_MEDIA_QUERY);
  const content = (
    <ProviderSettingsPanelContent
      key={`${target.environmentId ?? ""}:${target.instanceId ?? ""}`}
      {...target}
      isNarrow={isNarrow}
    />
  );

  if (isNarrow) {
    return (
      <div className="@container/providers flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
        {content}
      </div>
    );
  }

  return (
    <SettingsPageContainer width="wide" className="@container/providers gap-6">
      {content}
    </SettingsPageContainer>
  );
}

function ProviderSettingsPanelContent({
  isNarrow,
  ...target
}: ProviderSettingsTarget & { readonly isNarrow: boolean }) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const { environments, isReady } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const searchTargetId = useSettingsSearchTargetId();
  const thisComputerLabels = { thisComputer: gt("This computer"), thisMachine: gt("This machine") };
  const options = buildProviderEnvironmentOptions(
    environments.map((environment) => ({
      ...environment,
      label: resolveSilanEnvironmentDisplayLabel(
        {
          rawLabel: environment.label,
          isPrimary: environment.environmentId === primaryEnvironmentId,
          isDesktopApp: Boolean(window.desktopBridge),
        },
        thisComputerLabels,
      ),
    })),
    primaryEnvironmentId,
    target.environmentIds,
  );
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<EnvironmentId | null>(
    target.environmentId ?? primaryEnvironmentId,
  );
  const targetEnvironmentMissing =
    target.environmentId !== undefined &&
    selectedEnvironmentId === target.environmentId &&
    !options.some((environment) => environment.environmentId === target.environmentId);
  const effectiveEnvironmentId =
    target.scoped || targetEnvironmentMissing
      ? target.environmentId
      : resolveSelectedProviderEnvironmentId(options, selectedEnvironmentId, primaryEnvironmentId);
  const selectedEnvironment =
    options.find((environment) => environment.environmentId === effectiveEnvironmentId) ?? null;
  const selectedEnvironmentCanRenderSettings =
    selectedEnvironment !== null &&
    isProviderSettingsEnvironmentAvailable({
      connectionPhase: selectedEnvironment.connection.phase,
      hasServerConfig: selectedEnvironment.serverConfig !== null,
    });
  const searchableEnvironmentId = options.find((environment) =>
    isProviderSettingsEnvironmentAvailable({
      connectionPhase: environment.connection.phase,
      hasServerConfig: environment.serverConfig !== null,
    }),
  )?.environmentId;
  let searchRedirectEnvironmentId: EnvironmentId | undefined;
  {
    if (
      !target.scoped &&
      (searchTargetId === searchableSetting("provider-health-check-interval").id ||
        searchTargetId === searchableSetting("usage-providers").id) &&
      !selectedEnvironmentCanRenderSettings &&
      searchableEnvironmentId !== undefined
    ) {
      searchRedirectEnvironmentId = searchableEnvironmentId;
    }
  }
  if (
    searchRedirectEnvironmentId !== undefined &&
    searchRedirectEnvironmentId !== selectedEnvironmentId
  ) {
    setSelectedEnvironmentId(searchRedirectEnvironmentId);
  }
  const onlyPrimaryDevice =
    options.length === 1 && options[0]?.entry.target._tag === "PrimaryConnectionTarget";
  const deviceTabs =
    !target.scoped && !onlyPrimaryDevice && options.length > 0 ? (
      <ScrollArea radius="none" hideScrollbars scrollFade className="h-11 min-w-0 flex-1">
        <ToggleGroup
          aria-label={gt("Devices")}
          variant="segmented"
          className="my-2"
          value={effectiveEnvironmentId ? [effectiveEnvironmentId] : []}
          onValueChange={(next) => {
            const environment = options.find((option) => option.environmentId === next[0]);
            if (environment) setSelectedEnvironmentId(environment.environmentId);
          }}
        >
          {options.map((environment) => {
            const machine = resolveEnvironmentMachineKind(environment.serverConfig);
            const detail = providerEnvironmentDetail(environment, m);
            const statusText = connectionStatusTitle(environment.connection, m);
            return (
              <Tooltip key={environment.environmentId}>
                <TooltipTrigger
                  render={
                    <Toggle value={environment.environmentId}>
                      <EnvironmentMachineIcon
                        kind={machine}
                        className="size-3.5 shrink-0"
                        aria-hidden
                      />
                      <span className="max-w-40 truncate">{environment.label}</span>
                      {environment.connection.phase !== "connected" ? (
                        <ConnectionStatusDot
                          dotClassName={connectionPhaseDotClassName(environment.connection.phase)}
                          pingClassName={connectionPhasePingClassName(environment.connection.phase)}
                        />
                      ) : null}
                      <span className="sr-only">
                        {detail}, {statusText}
                      </span>
                    </Toggle>
                  }
                />
                <TooltipPopup side="top">
                  {detail} · {statusText}
                </TooltipPopup>
              </Tooltip>
            );
          })}
        </ToggleGroup>
      </ScrollArea>
    ) : null;

  return (
    <>
      {targetEnvironmentMissing ? (
        <ProviderSettingsPlaceholder
          deviceTabs={deviceTabs}
          icon={<EnvironmentMachineIcon kind={resolveEnvironmentMachineKind(null)} />}
          title={gt("Device unavailable")}
          description={gt(
            "Reconnect this device to set up its provider, or select another device.",
          )}
        />
      ) : null}
      {options.length === 0 && !targetEnvironmentMissing ? (
        <ProviderSettingsPlaceholder
          icon={<EnvironmentMachineIcon kind={resolveEnvironmentMachineKind(null)} />}
          title={isReady ? gt("No connected devices") : gt("Loading devices")}
          description={
            isReady
              ? gt("Connect an execution environment before configuring providers.")
              : gt("Reading connected execution environments.")
          }
        />
      ) : null}

      {selectedEnvironment ? (
        <RemoteSessionGatedProviderSettings
          key={selectedEnvironment.environmentId}
          environment={selectedEnvironment}
          deviceTabs={deviceTabs}
          targetInstanceId={
            target.environmentId === undefined ||
            selectedEnvironment.environmentId === target.environmentId
              ? target.instanceId
              : undefined
          }
          projectIds={target.projectIds ?? []}
          isNarrow={isNarrow}
          onNavigateBackToSettings={target.onNavigateBackToSettings}
          onSelectInstanceId={target.onSelectInstanceId}
        />
      ) : null}
    </>
  );
}

function RemoteSessionGatedProviderSettings({
  environment,
  deviceTabs,
  targetInstanceId,
  projectIds,
  isNarrow,
  onNavigateBackToSettings,
  onSelectInstanceId,
}: {
  readonly environment: EnvironmentPresentation;
  readonly deviceTabs?: ReactNode;
  readonly targetInstanceId?: ProviderInstanceId | undefined;
  readonly projectIds: readonly ProjectId[];
  readonly isNarrow: boolean;
  readonly onNavigateBackToSettings?: (() => void) | undefined;
  readonly onSelectInstanceId?: ((instanceId: ProviderInstanceId | null) => void) | undefined;
}) {
  const sessionState = useEnvironmentSessionState(environment.environmentId);
  const operateAccess = resolveRemoteOperateAccess({
    session: sessionState.data,
    isPending: sessionState.isPending,
    hasError: sessionState.hasError,
  });
  return (
    <AccessGatedProviderSettings
      environment={environment}
      operateAccess={operateAccess}
      deviceTabs={deviceTabs}
      targetInstanceId={targetInstanceId}
      projectIds={projectIds}
      isNarrow={isNarrow}
      onNavigateBackToSettings={onNavigateBackToSettings}
      onSelectInstanceId={onSelectInstanceId}
    />
  );
}

function AccessGatedProviderSettings({
  environment,
  operateAccess,
  deviceTabs,
  targetInstanceId,
  projectIds,
  isNarrow,
  onNavigateBackToSettings,
  onSelectInstanceId,
}: {
  readonly environment: EnvironmentPresentation;
  readonly operateAccess: ProviderOperateAccess;
  readonly deviceTabs?: ReactNode;
  readonly targetInstanceId?: ProviderInstanceId | undefined;
  readonly projectIds: readonly ProjectId[];
  readonly isNarrow: boolean;
  readonly onNavigateBackToSettings?: (() => void) | undefined;
  readonly onSelectInstanceId?: ((instanceId: ProviderInstanceId | null) => void) | undefined;
}) {
  const access = classifyProviderEnvironmentAccess({
    connectionPhase: environment.connection.phase,
    hasServerConfig: environment.serverConfig !== null,
    operateAccess,
  });
  if (access.kind !== "editable" && access.kind !== "read-only") {
    return (
      <EnvironmentUnavailablePlaceholder
        environment={environment}
        access={access}
        deviceTabs={deviceTabs}
      />
    );
  }
  return (
    <EnvironmentProviderSettings
      environmentId={environment.environmentId}
      environmentLabel={environment.label}
      readOnly={access.kind === "read-only"}
      deviceTabs={deviceTabs}
      targetInstanceId={targetInstanceId}
      projectIds={projectIds}
      isNarrow={isNarrow}
      onNavigateBackToSettings={onNavigateBackToSettings}
      onSelectInstanceId={onSelectInstanceId}
    />
  );
}

const NO_PROJECT_IDS: readonly ProjectId[] = [];
const NO_FAVORITES: UnifiedSettings["favorites"] = [];

interface PendingDeleteTarget {
  readonly instanceId: ProviderInstanceId;
  readonly instance: ProviderInstanceConfig;
  readonly isDefault: boolean;
  readonly displayName: string;
  readonly liveProvider: ServerProvider | undefined;
  readonly installState: ProviderInstallState | null;
}

export function EnvironmentProviderSettings({
  environmentId,
  environmentLabel,
  readOnly = false,
  deviceTabs,
  targetInstanceId,
  projectIds = NO_PROJECT_IDS,
  isNarrow: isNarrowProp,
  onNavigateBackToSettings,
  onSelectInstanceId,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly deviceTabs?: ReactNode;
  readonly targetInstanceId?: ProviderInstanceId | undefined;
  readonly projectIds?: readonly ProjectId[];
  readonly readOnly?: boolean;
  readonly isNarrow?: boolean;
  readonly onNavigateBackToSettings?: (() => void) | undefined;
  readonly onSelectInstanceId?: ((instanceId: ProviderInstanceId | null) => void) | undefined;
}) {
  const detectedNarrow = useMediaQuery(NARROW_PROVIDERS_MEDIA_QUERY);
  const isNarrow = isNarrowProp ?? detectedNarrow;
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const managedPolicy = useManagedPolicy(environmentId);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  // A policy that allows no provider leaves nothing to add.
  const canAddProvider =
    !readOnly && managedPolicy?.limits?.providers?.allowedDrivers?.length !== 0;
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canRefreshProviders = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const updateModelPreferences = useUpdateEnvironmentModelPreferences(environmentId);
  const toggleModelFavorite = useToggleEnvironmentModelFavorite(environmentId);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const serverProviders = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const discoveryNotices = useAtomValue(serverEnvironment.providerDiscoveriesAtom(environmentId));
  // Hide overrides on older servers that silently ignore providerInstances patches.
  const supportsProjectProviderOverrides =
    serverConfig?.environment.capabilities.projectProviderInstanceOverrides === true;
  const refreshServerProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const discoverServerProviders = useAtomCommand(serverEnvironment.discoverProviders, {
    reportFailure: false,
  });
  const acknowledgeServerDiscoveries = useAtomCommand(
    serverEnvironment.acknowledgeProviderDiscoveries,
    { reportFailure: false },
  );
  const updateProvider = useAtomCommand(serverEnvironment.updateProvider, {
    reportFailure: false,
  });
  const removeProviderInstallation = useAtomCommand(serverEnvironment.removeProviderInstallation, {
    reportFailure: false,
    reportDefect: false,
  });
  const startProviderInstall = useAtomCommand(serverEnvironment.startProviderInstall, {
    reportFailure: false,
    reportDefect: false,
  });
  const cancelProviderInstall = useAtomCommand(serverEnvironment.cancelProviderInstall, {
    reportFailure: false,
    reportDefect: false,
  });
  const acceptAcpRegistryUrlAuth = useAtomCommand(serverEnvironment.acceptAcpRegistryUrlAuth, {
    reportFailure: false,
  });

  const [isRefreshingProviders, setIsRefreshingProviders] = useState(false);
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);
  const [isAdvancedWizardOpen, setIsAdvancedWizardOpen] = useState(false);
  const [selectedInstanceId, setSelectedInstanceId] = useState<ProviderInstanceId | null>(
    targetInstanceId ?? null,
  );
  const [pendingDelete, setPendingDelete] = useState<PendingDeleteTarget | null>(null);
  const [isDeletingInstance, setIsDeletingInstance] = useState(false);
  const [updatingProviderInstanceIds, setUpdatingProviderInstanceIds] = useState<
    ReadonlySet<ProviderInstanceId>
  >(() => new Set());
  const refreshingRef = useRef(false);
  const updatingInstanceIdsRef = useRef<Set<ProviderInstanceId>>(new Set());

  const hostOsLabel = formatHostPlatformLabel(serverConfig?.environment.platform.os);

  const selectInstance = useStableCallback((nextId: ProviderInstanceId | null) => {
    setSelectedInstanceId(nextId);
    onSelectInstanceId?.(nextId);
  });

  const acceptUrlAuthentication = useStableCallback(
    (instanceId: ProviderInstanceId, action: AcpRegistryUrlAuthAction) => {
      void acceptAcpRegistryUrlAuth({
        environmentId,
        input: { instanceId, elicitationId: action.elicitationId },
      }).then((result) => {
        if (result._tag === "Success" && !result.value.accepted) {
          toastManager.add({
            type: "warning",
            title: gt("Authentication request expired"),
            description: gt("Refresh the provider and start the authentication flow again."),
          });
          return;
        }
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add({
            type: "error",
            title: gt("Could not continue authentication"),
            description:
              error instanceof Error
                ? (thrownErrorMessage(error, resolveNow) ?? error.message)
                : gt("The authentication request expired."),
          });
        }
      });
    },
  );

  const visibleProviderSettings = PROVIDER_SETTINGS.filter((providerSettings) => {
    const defaultId = defaultInstanceIdForDriver(providerSettings.provider);
    const hasConfigured = settings.providerInstances?.[defaultId] !== undefined;
    const live = serverProviders.find((provider) => provider.instanceId === defaultId);
    const supportedOnHost =
      live?.setup?.supportedOnHost ??
      isProviderDriverSupportedOnConfig(serverConfig, providerSettings.provider);
    if (!hasConfigured && !supportedOnHost) {
      return false;
    }
    return (
      providerSettings.provider !== "cursor" ||
      hasConfigured ||
      serverProviders.some((provider) => provider.instanceId === defaultId)
    );
  });
  const resolvedBackgroundActivity = resolveServerBackgroundActivitySettings(settings);
  const providerHealthPreset = getBackgroundActivityPresetSettings(
    resolvedBackgroundActivity.profile,
  ).providerHealthRefreshInterval;
  const providerHealthRefreshIntervalSeconds = durationToSeconds(
    resolvedBackgroundActivity.providerHealthRefreshInterval,
  );
  const defaultProviderHealthRefreshIntervalSeconds = durationToSeconds(providerHealthPreset);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- trigger throttled host CLI discovery when Provider settings opens
  useEffect(() => {
    if (readOnly || !readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    void discoverServerProviders({ environmentId, input: {} });
  }, [discoverServerProviders, environmentId, readOnly]);

  const refreshProviders = () => {
    if (refreshingRef.current || !readEnvironmentScope(environmentId, AuthOrchestrationReadScope))
      return;
    refreshingRef.current = true;
    setIsRefreshingProviders(true);
    void (async () => {
      if (!readOnly && readEnvironmentScope(environmentId, AuthProvidersManageScope)) {
        await discoverServerProviders({ environmentId, input: { force: true } });
      }
      const result = await refreshServerProviders({
        environmentId,
        input: { refreshModels: true, reloadSecrets: true },
      });
      refreshingRef.current = false;
      setIsRefreshingProviders(false);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        console.warn("Failed to refresh providers", {
          operation: "refresh-providers",
          environmentId,
          ...safeErrorLogAttributes(squashAtomCommandFailure(result)),
        });
      }
    })();
  };

  const runProviderUpdate = useStableCallback(
    async (
      candidate: Pick<ProviderSettingsUpdateCandidate, "driver" | "instanceId">,
      targetVersion?: string,
    ) => {
      if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
      // Guard re-entry with a ref; deferred state updates cannot gate dispatch.
      if (updatingInstanceIdsRef.current.has(candidate.instanceId)) {
        return;
      }
      updatingInstanceIdsRef.current.add(candidate.instanceId);
      setUpdatingProviderInstanceIds((previous) => new Set(previous).add(candidate.instanceId));

      const result = await updateProvider({
        environmentId,
        input: {
          provider: candidate.driver,
          instanceId: candidate.instanceId,
          ...(targetVersion ? { targetVersion } : {}),
        },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Could not update {provider}", {
              provider: PROVIDER_DISPLAY_NAMES[candidate.driver] ?? candidate.driver,
            }),
            description:
              error instanceof Error
                ? (errorDisplayMessage(error, resolveNow) ?? error.message)
                : gt("The provider update command could not be started."),
          }),
        );
      }
      updatingInstanceIdsRef.current.delete(candidate.instanceId);
      setUpdatingProviderInstanceIds((previous) => {
        if (!previous.has(candidate.instanceId)) {
          return previous;
        }
        const next = new Set(previous);
        next.delete(candidate.instanceId);
        return next;
      });
    },
  );

  interface InstanceRow {
    readonly instanceId: ProviderInstanceId;
    /** Undefined for a default slot the user never configured. */
    readonly explicitInstance: ProviderInstanceConfig | undefined;
    readonly driver: ProviderDriverKind;
    readonly isDefault: boolean;
    readonly isDirty?: boolean;
  }

  const instancesByDriver = new Map<
    ProviderDriverKind,
    Array<[ProviderInstanceId, ProviderInstanceConfig]>
  >();
  for (const [rawId, instance] of Object.entries(settings.providerInstances ?? {})) {
    const driver = instance.driver;
    const list = instancesByDriver.get(driver) ?? [];
    list.push([rawId as ProviderInstanceId, instance]);
    instancesByDriver.set(driver, list);
  }

  const defaultSlotIdsBySource = new Set<string>(
    visibleProviderSettings.map((providerSettings) =>
      String(defaultInstanceIdForDriver(providerSettings.provider)),
    ),
  );

  const rows: InstanceRow[] = [];
  const visibleDriverKinds = new Set<ProviderDriverKind>(
    visibleProviderSettings.map((providerSettings) => providerSettings.provider),
  );

  for (const providerSettings of visibleProviderSettings) {
    const driver = providerSettings.provider;
    const defaultInstanceId = defaultInstanceIdForDriver(driver);
    const explicitInstance = settings.providerInstances?.[defaultInstanceId];
    const isDirty = hasCustomProviderInstanceSettings(explicitInstance);
    if (
      isDefaultProviderInstanceVisibleInList({
        driver,
        defaultInstanceId,
        hasDefaultInstance: providerSettings.hasDefaultInstance,
        explicitInstance,
        dismissedProviderInstances: settings.dismissedProviderInstances,
        targetInstanceId,
      })
    ) {
      rows.push({
        instanceId: defaultInstanceId,
        explicitInstance,
        driver,
        isDefault: true,
        isDirty,
      });
    }
    for (const [id, instance] of instancesByDriver.get(providerSettings.provider) ?? []) {
      if (id === defaultInstanceId) continue;
      rows.push({
        instanceId: id,
        explicitInstance: instance,
        driver: instance.driver,
        isDefault: false,
      });
    }
  }
  for (const [driver, list] of instancesByDriver) {
    if (visibleDriverKinds.has(driver)) continue;
    for (const [id, instance] of list) {
      rows.push({
        instanceId: id,
        explicitInstance: instance,
        driver: instance.driver,
        isDefault: defaultSlotIdsBySource.has(String(id)),
      });
    }
  }

  const activeInstanceIds = new Set(rows.map((row) => row.instanceId));
  const targetInstanceMissing =
    targetInstanceId !== undefined &&
    selectedInstanceId === targetInstanceId &&
    !rows.some((row) => row.instanceId === targetInstanceId);
  const { view: activeView, activeRow: selectedRow } = resolveNarrowProviderView({
    isNarrow,
    selectedInstanceId,
    targetInstanceMissing,
    rows,
  });

  const persistInstance = async (
    instanceId: ProviderInstanceId,
    next: ProviderInstanceConfig,
    textGenerationModelSelection?: Parameters<
      typeof buildProviderInstanceUpdatePatch
    >[0]["textGenerationModelSelection"],
  ) => {
    const { providerInstances: _providerInstances, ...patch } = buildProviderInstanceUpdatePatch({
      settings,
      instanceId,
      instance: next,
      textGenerationModelSelection,
    });
    const result = await persistProviderInstance(
      { operation: "upsert", instanceId, instance: next },
      patch,
    );
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt("Could not update provider instance"),
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveNow) ?? error.message)
            : gt("The settings update failed."),
      });
    }
    return result._tag !== "Failure";
  };

  const updateInstance = useStableCallback(
    (
      instanceId: ProviderInstanceId,
      previous: ProviderInstanceConfig,
      next: ProviderInstanceConfig,
    ) => {
      const isDisabling = next.enabled === false && resolveProviderInstanceEnabled(previous);
      const shouldClearTextGen =
        isDisabling &&
        resolveAppModelSelectionState(settings, serverProviders).instanceId === instanceId &&
        readEnvironmentScope(environmentId, AuthSettingsWriteScope);
      return persistInstance(
        instanceId,
        next,
        shouldClearTextGen ? DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection : undefined,
      );
    },
  );

  const enableInstance = useStableCallback(
    (instanceId: ProviderInstanceId, next: ProviderInstanceConfig) =>
      persistInstance(instanceId, next),
  );

  const requestDeleteInstance = useStableCallback((target: PendingDeleteTarget) => {
    setPendingDelete(target);
  });

  const confirmDeletePendingInstance = async ({
    deleteManagedRuntime,
  }: {
    readonly deleteManagedRuntime: boolean;
  }) => {
    if (!pendingDelete || isDeletingInstance) return;
    const { instanceId } = pendingDelete;
    setIsDeletingInstance(true);

    const updateResult = await persistProviderInstance({
      operation: "remove",
      instanceId,
      ...(deleteManagedRuntime ? { deleteManagedRuntime: true } : {}),
    });

    if (updateResult._tag === "Failure") {
      setIsDeletingInstance(false);
      if (!isAtomCommandInterrupted(updateResult)) {
        const error = squashAtomCommandFailure(updateResult);
        toastManager.add({
          type: "error",
          title: gt("Could not delete provider instance"),
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveNow) ?? error.message)
              : gt("The settings update failed."),
        });
      }
      return;
    }

    setIsDeletingInstance(false);
    setPendingDelete(null);
    if (isNarrow) {
      selectInstance(null);
    } else if (selectedRow?.instanceId === instanceId) {
      const remaining = rows.find((row) => row.instanceId !== instanceId);
      selectInstance(remaining?.instanceId ?? null);
    }
  };

  const resetDefaultInstance = useStableCallback(async (driverKind: ProviderDriverKind) => {
    const instanceId = defaultInstanceIdForDriver(driverKind);
    const instance = settings.providerInstances?.[instanceId] ?? { driver: driverKind };
    const confirmed = await confirmProviderInstanceRemoval(
      gt("Reset the {provider} provider to its defaults?", {
        provider: providerInstanceName(instance),
      }),
    );
    if (!confirmed) return;
    const result = await persistProviderInstance(
      buildResetDefaultProviderInstanceMutation(
        driverKind,
        settings.providerInstances?.[instanceId],
      ),
    );
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt("Could not reset provider instance"),
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveNow) ?? error.message)
            : gt("The settings update failed."),
      });
    }
  });

  const handleAddedInstance = useStableCallback(
    (instanceId: ProviderInstanceId, _driver: ProviderDriverKind) => {
      selectInstance(instanceId);
    },
  );

  const acknowledgeDiscoveries = useStableCallback((ids: ReadonlyArray<string>) => {
    if (ids.length === 0) return;
    void acknowledgeServerDiscoveries({ environmentId, input: { ids: [...ids] } });
  });

  const inspectDiscoveryNotice = useStableCallback((notice: ProviderDiscoveryNotice) => {
    selectInstance(notice.instanceId);
    acknowledgeDiscoveries([notice.id]);
  });

  const switchToLocalInstalledVersion = useStableCallback(
    async (instanceId: ProviderInstanceId, instance: ProviderInstanceConfig) => {
      const rawConfig =
        instance.config !== null && typeof instance.config === "object"
          ? { ...(instance.config as Record<string, unknown>) }
          : {};
      let configChanged = false;
      if (instance.driver === "codex" && rawConfig.setupMode === "managed") {
        rawConfig.setupMode = "existing";
        configChanged = true;
      }
      if ("binaryPath" in rawConfig && rawConfig.binaryPath) {
        delete rawConfig.binaryPath;
        configChanged = true;
      }
      if (configChanged) {
        const nextConfig = Object.keys(rawConfig).length > 0 ? rawConfig : undefined;
        const { config: _omit, ...rest } = instance;
        await persistInstance(instanceId, {
          ...rest,
          enabled: true,
          ...(nextConfig !== undefined ? { config: nextConfig } : {}),
        });
      }
      if (!readOnly && readEnvironmentScope(environmentId, AuthProvidersManageScope)) {
        await discoverServerProviders({ environmentId, input: { force: true } });
      }
      if (readEnvironmentScope(environmentId, AuthOrchestrationReadScope)) {
        await refreshServerProviders({ environmentId, input: { instanceId } });
      }
    },
  );

  const startManagedInstall = useStableCallback((instanceId: ProviderInstanceId) => {
    void startProviderInstall({ environmentId, input: { instanceId } }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt("Could not start installation"),
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveNow) ?? error.message)
              : gt("The installation request failed."),
        });
      }
    });
  });

  const cancelManagedInstall = useStableCallback(
    (instanceId: ProviderInstanceId, operationId: string) => {
      void cancelProviderInstall({ environmentId, input: { instanceId, operationId } });
    },
  );

  const removeManagedRuntimeOnly = useStableCallback(
    async (instanceId: ProviderInstanceId, displayName: string) => {
      const confirmed = await settlePromise(() =>
        ensureLocalApi().dialogs.confirm(
          gt(
            "Remove the downloaded {provider} runtime files from {environment}? Your settings and sign-in state are kept.",
            { provider: displayName, environment: environmentLabel },
          ),
        ),
      );
      if (confirmed._tag !== "Success" || !confirmed.value) return;
      const result = await removeProviderInstallation({ environmentId, input: { instanceId } });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt("Could not remove runtime files"),
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveNow) ?? error.message)
              : gt("Managed runtime cleanup failed."),
        });
      }
    },
  );

  const writeProjectOverride = useStableCallback(
    (instanceId: ProviderInstanceId, next: boolean | undefined) => {
      updateSettings({
        projectSettingsOverrides: buildProviderInstanceOverridePatch(
          settings,
          projectIds,
          instanceId,
          next,
        ),
      });
    },
  );

  const stableUpdateModelPreferences = useStableCallback(updateModelPreferences);
  const stableToggleModelFavorite = useStableCallback(toggleModelFavorite);
  const actions: ProviderInstanceRowActions = {
    acceptUrlAuthentication,
    runProviderUpdate,
    updateInstance,
    enableInstance,
    requestDeleteInstance,
    resetDefaultInstance,
    startManagedInstall,
    cancelManagedInstall,
    removeManagedRuntimeOnly,
    switchToLocalInstalledVersion,
    writeProjectOverride,
    updateModelPreferences: stableUpdateModelPreferences,
    toggleModelFavorite: stableToggleModelFavorite,
    selectInstance,
  };
  // resolveModelPreferences falls back to a fresh `[]`; keep it stable for the rows.
  const favorites = settings.favorites.length > 0 ? settings.favorites : NO_FAVORITES;

  const representativeProjectId = projectIds[0];
  const renderProviderInstance = (
    row: InstanceRow,
    mode: "list" | "editor",
    options?: { readonly hideHeaderSwitch?: boolean },
  ) => {
    const showProjectOverride =
      representativeProjectId !== undefined && supportsProjectProviderOverrides;
    return (
      <ProviderInstanceRow
        key={row.instanceId}
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        instanceId={row.instanceId}
        driver={row.driver}
        explicitInstance={row.explicitInstance}
        isDefault={row.isDefault}
        isDirty={row.isDirty === true}
        mode={mode}
        selected={mode === "list" && selectedRow?.instanceId === row.instanceId}
        hideHeaderSwitch={options?.hideHeaderSwitch}
        readOnly={readOnly}
        canWriteSettings={canWriteSettings}
        liveProvider={serverProviders.find((candidate) => candidate.instanceId === row.instanceId)}
        isUpdateDispatching={updatingProviderInstanceIds.has(row.instanceId)}
        showProjectOverride={showProjectOverride}
        projectOverrideValue={
          showProjectOverride
            ? settings.projectSettingsOverrides[representativeProjectId]?.providerInstances?.[
                row.instanceId
              ]?.enabled
            : undefined
        }
        projectOverrideEffectiveEnabled={
          showProjectOverride
            ? resolveProjectProviderInstanceEnabled(
                settings,
                representativeProjectId,
                row.instanceId,
              )
            : false
        }
        modelPreferences={settings.providerModelPreferences?.[row.instanceId]}
        favorites={favorites}
        actions={actions}
      />
    );
  };

  const advancedSection = (
    <SettingsSection title={gt("Advanced")}>
      <SettingsRow
        id={searchableSetting("provider-health-check-interval").id}
        title={
          <span className="inline-flex items-center gap-1.5">
            {searchableSetting("provider-health-check-interval").title}
            <PolicyTooltip>
              {gt(
                "This interval is configured here, then the shared Background activity policy decides whether provider probes may run when the timer fires. Custom intervals appear as Advanced in Maintenance settings.",
              )}
            </PolicyTooltip>
          </span>
        }
        description={gt(
          "Refresh provider status, versions, and models in the background. Set to 0 to disable.",
        )}
        resetAction={
          providerHealthRefreshIntervalSeconds !== defaultProviderHealthRefreshIntervalSeconds ? (
            <span
              inert={!canWriteSettings}
              className={!canWriteSettings ? "opacity-50" : undefined}
            >
              <SettingResetButton
                ariaLabel={gt("Reset provider health check interval to default")}
                onClick={() =>
                  updateSettings(
                    backgroundActivityOverrideSettings(
                      settings.backgroundActivity,
                      resolvedBackgroundActivity,
                      { providerHealthRefreshInterval: undefined },
                    ),
                  )
                }
              />
            </span>
          ) : null
        }
        control={
          <div
            inert={!canWriteSettings}
            aria-disabled={!canWriteSettings || undefined}
            className={cn(
              "flex shrink-0 items-center gap-2",
              !canWriteSettings && "opacity-50 select-none",
            )}
          >
            <IntervalSecondsField
              labels={{
                decrease: gt("Decrease provider health check interval"),
                input: gt("Provider health check interval in seconds"),
                increase: gt("Increase provider health check interval"),
              }}
              value={providerHealthRefreshIntervalSeconds}
              min={0}
              step={PROVIDER_HEALTH_INTERVAL_STEP_SECONDS}
              onCommit={(seconds, options) =>
                updateSettings(
                  backgroundActivityOverrideSettings(
                    settings.backgroundActivity,
                    resolvedBackgroundActivity,
                    { providerHealthRefreshInterval: Duration.seconds(seconds) },
                  ),
                  options,
                )
              }
            />
            <span className="text-xs text-muted-foreground">
              <T>seconds</T>
            </span>
          </div>
        }
      />
    </SettingsSection>
  );

  const dialogs = (
    <>
      {pendingDelete ? (
        <DeleteProviderDialog
          key={pendingDelete.instanceId}
          open
          driverKind={pendingDelete.instance.driver}
          displayName={pendingDelete.displayName}
          accentColor={pendingDelete.instance.accentColor}
          acpRegistryAgentId={
            providerConfigString(pendingDelete.instance.config, "source") === "local"
              ? undefined
              : (providerConfigString(pendingDelete.instance.config, "agentId") ?? undefined)
          }
          acpRegistryIconUrl={
            providerConfigString(pendingDelete.instance.config, "source") === "local"
              ? undefined
              : (providerConfigString(pendingDelete.instance.config, "registryIconUrl") ??
                undefined)
          }
          hasManagedRuntime={hasManagedRuntimeFiles({
            driver: pendingDelete.instance.driver,
            config: pendingDelete.instance.config,
            liveProvider: pendingDelete.liveProvider,
            installState: pendingDelete.installState,
          })}
          managedRuntimeBytes={readManagedRuntimeBytes({
            liveProvider: pendingDelete.liveProvider,
            installState: pendingDelete.installState,
          })}
          isDeleting={isDeletingInstance}
          onOpenChange={(open) => {
            if (!open && !isDeletingInstance) setPendingDelete(null);
          }}
          onConfirm={(options) => void confirmDeletePendingInstance(options)}
        />
      ) : null}

      {!isNarrow && isAddDialogOpen && !readOnly ? (
        <AddProviderDialog
          open
          isNarrow={false}
          environmentId={environmentId}
          activeInstanceIds={activeInstanceIds}
          serverProviders={serverProviders}
          onOpenChange={setIsAddDialogOpen}
          onAdded={handleAddedInstance}
          onOpenAdvancedWizard={() => setIsAdvancedWizardOpen(true)}
        />
      ) : null}

      {isAdvancedWizardOpen && !readOnly ? (
        <AddProviderInstanceDialog
          open
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          onOpenChange={setIsAdvancedWizardOpen}
          onCreated={handleAddedInstance}
        />
      ) : null}
    </>
  );

  if (isNarrow) {
    if (isAddDialogOpen && !readOnly) {
      return (
        <>
          <AddProviderDialog
            open
            isNarrow
            environmentId={environmentId}
            activeInstanceIds={activeInstanceIds}
            serverProviders={serverProviders}
            onOpenChange={setIsAddDialogOpen}
            onAdded={handleAddedInstance}
            onOpenAdvancedWizard={() => setIsAdvancedWizardOpen(true)}
          />
          {dialogs}
        </>
      );
    }

    if (activeView === "detail" && selectedRow) {
      const activeInstance = selectedRow.explicitInstance ?? { driver: selectedRow.driver };
      const activeDisplayName = providerInstanceName(activeInstance);
      const showProjectOverride =
        representativeProjectId !== undefined && supportsProjectProviderOverrides;
      const activeEnabled = showProjectOverride
        ? resolveProjectProviderInstanceEnabled(
            settings,
            representativeProjectId,
            selectedRow.instanceId,
          )
        : resolveProviderInstanceEnabled(activeInstance);
      const activePolicyReason = isManagedDriverAllowed(managedPolicy, selectedRow.driver)
        ? undefined
        : disallowedProviderMessage(
            managedPolicy?.organization,
            providerClients.get(selectedRow.driver)?.label ?? String(selectedRow.driver),
          );

      return (
        <>
          <header
            data-silan-providers-mobile-header="detail"
            className="grid h-11 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b border-border/80 bg-background px-2"
          >
            <div className="flex min-w-0 items-center justify-start">
              <button
                type="button"
                data-providers-mobile-back=""
                onClick={() => selectInstance(null)}
                className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-0.5 rounded-lg px-2 text-sm font-medium text-primary transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring"
              >
                <ChevronLeftIcon className="size-4 shrink-0" aria-hidden="true" />
                <span>
                  <T>Providers</T>
                </span>
              </button>
            </div>
            <h1 className="min-w-0 truncate text-center text-sm font-medium text-foreground">
              {activeDisplayName}
            </h1>
            <div className="flex min-w-0 items-center justify-end pr-1">
              <ManagedControl reason={activeEnabled ? undefined : activePolicyReason}>
                <Switch
                  checked={activeEnabled}
                  disabled={readOnly || (showProjectOverride && !canWriteSettings)}
                  onCheckedChange={(checked) => {
                    if (showProjectOverride) {
                      writeProjectOverride(selectedRow.instanceId, Boolean(checked));
                    } else {
                      void updateInstance(selectedRow.instanceId, activeInstance, {
                        ...activeInstance,
                        enabled: Boolean(checked),
                      });
                    }
                  }}
                  aria-label={gt("Enable {provider}", { provider: activeDisplayName })}
                />
              </ManagedControl>
            </div>
          </header>

          <div data-provider-detail className="scrollbar-gutter-both flex-1 overflow-y-auto pb-8">
            <div className="mx-auto w-full max-w-lg">
              {renderProviderInstance(selectedRow, "editor", { hideHeaderSwitch: true })}
            </div>
          </div>
          {dialogs}
        </>
      );
    }

    return (
      <>
        <header
          data-silan-providers-mobile-header="list"
          className="grid h-11 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b border-border/80 bg-background px-2"
        >
          <div className="flex min-w-0 items-center justify-start">
            <button
              type="button"
              data-settings-mobile-back=""
              onClick={() => onNavigateBackToSettings?.()}
              className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-0.5 rounded-lg px-2 text-sm font-medium text-primary transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring"
            >
              <ChevronLeftIcon className="size-4 shrink-0" aria-hidden="true" />
              <span>
                <T>Settings</T>
              </span>
            </button>
          </div>
          <h1 className="min-w-0 truncate text-center text-sm font-medium text-foreground">
            <T>Coding providers</T>
          </h1>
          <div className="flex min-w-0 items-center justify-end gap-0.5">
            <Button
              type="button"
              size="icon-sm"
              variant="ghost-muted"
              disabled={isRefreshingProviders || !canRefreshProviders}
              aria-busy={isRefreshingProviders}
              aria-label={gt("Scan device")}
              onClick={() => void refreshProviders()}
            >
              <RefreshIcon refreshing={isRefreshingProviders} />
            </Button>
            {canAddProvider ? (
              <Button
                type="button"
                size="icon-sm"
                variant="ghost-muted"
                aria-label={gt("Add provider")}
                onClick={() => setIsAddDialogOpen(true)}
              >
                <PlusIcon className="size-4" aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        </header>

        <div className="scrollbar-gutter-both flex-1 overflow-y-auto px-4 pt-3 pb-8">
          <div className="mx-auto flex w-full max-w-lg flex-col gap-4">
            {deviceTabs}

            {readOnly ? (
              <SettingsGroup divided={false} className="overflow-hidden">
                <SettingsRow
                  title={gt("Limited permissions")}
                  description={gt(
                    "This session can view {environment}''s providers but can't change their settings.",
                    { environment: environmentLabel },
                  )}
                />
              </SettingsGroup>
            ) : null}

            <ProviderDiscoveryBanner
              notices={discoveryNotices}
              onInspect={inspectDiscoveryNotice}
              onDismiss={acknowledgeDiscoveries}
            />

            <ProviderUpdatesBanner environmentId={environmentId} />

            {rows.length > 0 ? (
              <div
                data-silan-provider-list=""
                className="space-y-1 rounded-xl border border-border bg-(--silan-side-panel) p-1.5"
              >
                {rows.map((row) => renderProviderInstance(row, "list"))}
              </div>
            ) : (
              <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border bg-(--silan-side-panel) px-6 py-10 text-center">
                <p className="text-sm font-medium text-foreground">
                  <T>No coding providers added</T>
                </p>
                <p className="text-xs text-muted-foreground">
                  <T>Add a provider to install or connect your coding tools on this device.</T>
                </p>
                {canAddProvider ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="default"
                    onClick={() => setIsAddDialogOpen(true)}
                  >
                    <PlusIcon className="size-3.5" aria-hidden="true" />
                    <T>Add provider</T>
                  </Button>
                ) : null}
              </div>
            )}

            {advancedSection}
          </div>
        </div>
        {dialogs}
      </>
    );
  }

  return (
    <>
      <ProviderDiscoveryBanner
        notices={discoveryNotices}
        onInspect={inspectDiscoveryNotice}
        onDismiss={acknowledgeDiscoveries}
      />

      <ProviderUpdatesBanner environmentId={environmentId} />

      <SettingsSection
        {...searchableSetting("providers")}
        variant="plain"
        titleAction={
          hostOsLabel ? (
            <Badge variant="secondary" size="sm">
              {environmentLabel} · {hostOsLabel}
            </Badge>
          ) : null
        }
        headerAction={
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={isRefreshingProviders || !canRefreshProviders}
                    aria-busy={isRefreshingProviders}
                    onClick={() => void refreshProviders()}
                  >
                    <RefreshIcon refreshing={isRefreshingProviders} />
                    <span>{isRefreshingProviders ? gt("Scanning…") : <T>Scan device</T>}</span>
                  </Button>
                }
              />
              <TooltipPopup side="top">
                <ProviderLastChecked environmentId={environmentId} />
              </TooltipPopup>
            </Tooltip>
            {canAddProvider ? (
              <Button
                type="button"
                size="xs"
                variant="default"
                onClick={() => setIsAddDialogOpen(true)}
              >
                <PlusIcon className="size-3.5" aria-hidden="true" />
                <T>Add provider</T>
              </Button>
            ) : null}
          </div>
        }
      >
        {deviceTabs ? (
          <div className="flex min-h-11 min-w-0 items-center gap-2 px-3 sm:px-4">{deviceTabs}</div>
        ) : null}
        {readOnly ? (
          <SettingsGroup divided={false} className="overflow-hidden">
            <SettingsRow
              title={gt("Limited permissions")}
              description={gt(
                "This session can view {environment}''s providers but can't change their settings.",
                { environment: environmentLabel },
              )}
            />
          </SettingsGroup>
        ) : null}

        <div
          data-silan-providers-split=""
          className={cn(
            providerCardHeightClassName,
            "grid gap-3 overflow-hidden @min-[48rem]/providers:grid-cols-[17.5rem_minmax(0,1fr)]",
          )}
        >
          <div
            data-silan-provider-list=""
            className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-(--silan-side-panel)"
          >
            <ScrollArea
              scrollFade
              chainVerticalScroll
              className="@min-[48rem]/providers:min-h-0 @min-[48rem]/providers:flex-1"
            >
              <div className="space-y-1 p-2">
                {rows.map((row) => renderProviderInstance(row, "list"))}
                {rows.length === 0 ? (
                  <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                    <T>No providers added yet.</T>
                  </p>
                ) : null}
              </div>
            </ScrollArea>
          </div>

          <div
            data-provider-detail
            className="min-w-0 overflow-hidden rounded-xl border border-border bg-(--silan-side-panel)/60 @min-[48rem]/providers:min-h-0"
          >
            {selectedRow ? (
              <ScrollArea scrollFade chainVerticalScroll className="@min-[48rem]/providers:h-full">
                {renderProviderInstance(selectedRow, "editor")}
              </ScrollArea>
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center text-sm text-muted-foreground">
                <p>
                  {targetInstanceMissing
                    ? gt("This provider instance is no longer available on this device.")
                    : gt("No providers configured.")}
                </p>
                {canAddProvider && !targetInstanceMissing ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="default"
                    onClick={() => setIsAddDialogOpen(true)}
                  >
                    <PlusIcon className="size-3.5" aria-hidden="true" />
                    <T>Add provider</T>
                  </Button>
                ) : null}
              </div>
            )}
          </div>
        </div>
      </SettingsSection>

      {advancedSection}
      {dialogs}
    </>
  );
}

interface ProviderInstanceRowActions {
  readonly acceptUrlAuthentication: (
    instanceId: ProviderInstanceId,
    action: AcpRegistryUrlAuthAction,
  ) => void;
  readonly runProviderUpdate: (
    candidate: Pick<ProviderSettingsUpdateCandidate, "driver" | "instanceId">,
    targetVersion?: string,
  ) => Promise<void>;
  readonly updateInstance: (
    instanceId: ProviderInstanceId,
    previous: ProviderInstanceConfig,
    next: ProviderInstanceConfig,
  ) => Promise<boolean>;
  readonly enableInstance: (
    instanceId: ProviderInstanceId,
    next: ProviderInstanceConfig,
  ) => Promise<boolean>;
  readonly requestDeleteInstance: (target: PendingDeleteTarget) => void;
  readonly resetDefaultInstance: (driverKind: ProviderDriverKind) => Promise<void>;
  readonly startManagedInstall: (instanceId: ProviderInstanceId) => void;
  readonly cancelManagedInstall: (instanceId: ProviderInstanceId, operationId: string) => void;
  readonly removeManagedRuntimeOnly: (
    instanceId: ProviderInstanceId,
    displayName: string,
  ) => Promise<void>;
  readonly switchToLocalInstalledVersion: (
    instanceId: ProviderInstanceId,
    instance: ProviderInstanceConfig,
  ) => Promise<void>;
  readonly writeProjectOverride: (
    instanceId: ProviderInstanceId,
    next: boolean | undefined,
  ) => void;
  readonly updateModelPreferences: ReturnType<typeof useUpdateEnvironmentModelPreferences>;
  readonly toggleModelFavorite: ReturnType<typeof useToggleEnvironmentModelFavorite>;
  readonly selectInstance: (instanceId: ProviderInstanceId) => void;
}

const NO_MODELS: ReadonlyArray<string> = [];

/** Stable props let this boundary return cached cards even when settings rebuild parent row elements. */
function ProviderInstanceRow({
  environmentId,
  environmentLabel,
  instanceId,
  driver,
  explicitInstance,
  isDefault,
  isDirty,
  mode,
  selected,
  hideHeaderSwitch,
  readOnly,
  canWriteSettings,
  liveProvider,
  isUpdateDispatching,
  showProjectOverride,
  projectOverrideValue,
  projectOverrideEffectiveEnabled,
  modelPreferences,
  favorites,
  actions,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly explicitInstance: ProviderInstanceConfig | undefined;
  readonly isDefault: boolean;
  readonly isDirty: boolean;
  readonly mode: "list" | "editor";
  readonly selected: boolean;
  readonly hideHeaderSwitch?: boolean | undefined;
  readonly readOnly: boolean;
  readonly canWriteSettings: boolean;
  readonly liveProvider: ServerProvider | undefined;
  readonly isUpdateDispatching: boolean;
  readonly showProjectOverride: boolean;
  readonly projectOverrideValue: boolean | undefined;
  readonly projectOverrideEffectiveEnabled: boolean;
  readonly modelPreferences:
    | { readonly hiddenModels: ReadonlyArray<string>; readonly modelOrder: ReadonlyArray<string> }
    | undefined;
  readonly favorites: UnifiedSettings["favorites"];
  readonly actions: ProviderInstanceRowActions;
}) {
  const gt = useGT();
  const m = useMessages();
  const allProjects = useProjects();
  const secretSources = useSecretSources(environmentId);
  const shouldQueryInstallState =
    driver === "codex" ||
    driver === "antigravity" ||
    liveProvider?.setup?.canInstall === true ||
    liveProvider?.setup?.canUninstall === true ||
    liveProvider?.setup?.installSource === "managed";
  const installQuery = useEnvironmentQuery(
    shouldQueryInstallState
      ? serverEnvironment.providerInstallState({ environmentId, input: { instanceId } })
      : null,
    m,
  );
  const installState = installQuery.data;

  const acpProjects =
    mode === "editor" && liveProvider?.driver === "acpRegistry"
      ? allProjects.filter((project) => project.environmentId === environmentId)
      : undefined;
  const instance = explicitInstance ?? { driver };
  const driverOption = providerClients.get(driver);
  const updateCandidate =
    liveProvider !== undefined && isProviderSettingsUpdateCandidate(liveProvider)
      ? liveProvider
      : undefined;
  const isInstanceUpdateRunning =
    isUpdateDispatching || (liveProvider !== undefined && isProviderUpdateActive(liveProvider));
  const hiddenModels = modelPreferences?.hiddenModels ?? NO_MODELS;
  const modelOrder = modelPreferences?.modelOrder ?? NO_MODELS;
  const favoriteModels = Arr.filterMap(favorites, (favorite) =>
    favorite.provider === instanceId ? Result.succeed(favorite.model) : Result.failVoid,
  );
  const resetLabel = driverOption?.label ?? String(driver);
  const displayName = providerInstanceName(instance);
  const projectOverride = showProjectOverride
    ? {
        value: projectOverrideValue,
        effectiveEnabled: projectOverrideEffectiveEnabled,
        onChange: (next: boolean) => actions.writeProjectOverride(instanceId, next),
        onReset: () => actions.writeProjectOverride(instanceId, undefined),
      }
    : undefined;
  const codexSetupMode = driver === "codex" ? readCodexSetupMode(instance.config) : null;
  const recommendedVersion = liveProvider?.compatibilityAdvisory?.recommendedVersion;
  const canInstallRecommended =
    !readOnly &&
    liveProvider !== undefined &&
    Boolean(liveProvider.compatibilityAdvisory?.message) &&
    Boolean(recommendedVersion) &&
    liveProvider.versionAdvisory?.canInstallVersion === true;

  const canSwitchCodexToManaged =
    mode === "editor" && !readOnly && driver === "codex" && codexSetupMode === "existing";

  return (
    <ProviderInstanceCard
      environmentId={environmentId}
      secretSources={secretSources}
      acpProjects={acpProjects}
      projectOverride={projectOverride}
      onAcceptUrlAuth={
        readOnly ? undefined : (action) => actions.acceptUrlAuthentication(instanceId, action)
      }
      instanceId={instanceId}
      instance={instance}
      driverOption={driverOption}
      liveProvider={liveProvider}
      installState={installState}
      mode={mode}
      selected={selected}
      hideHeaderSwitch={hideHeaderSwitch}
      onSelect={mode === "list" ? () => actions.selectInstance(instanceId) : undefined}
      readOnly={readOnly}
      runtime={
        mode === "editor" && codexSetupMode === "managed" ? (
          <CodexManagedRuntimeFields
            environmentId={environmentId}
            instanceId={instanceId}
            provider={liveProvider}
          />
        ) : undefined
      }
      canWriteSettings={canWriteSettings}
      onStartManagedInstall={
        !readOnly && liveProvider?.setup?.canInstall
          ? () => actions.startManagedInstall(instanceId)
          : undefined
      }
      onCancelManagedInstall={
        !readOnly && installState?.operationId
          ? () => actions.cancelManagedInstall(instanceId, installState.operationId!)
          : undefined
      }
      onRemoveManagedRuntime={
        !readOnly && (liveProvider?.setup?.canUninstall || installState?.canRemove)
          ? () => void actions.removeManagedRuntimeOnly(instanceId, displayName)
          : undefined
      }
      onUseLocalVersion={
        !readOnly
          ? () => void actions.switchToLocalInstalledVersion(instanceId, instance)
          : undefined
      }
      onSwitchToManaged={
        canSwitchCodexToManaged
          ? () =>
              void actions.enableInstance(instanceId, {
                ...instance,
                enabled: true,
                config: {
                  ...(instance.config !== null && typeof instance.config === "object"
                    ? instance.config
                    : {}),
                  enabled: true,
                  setupMode: "managed",
                },
              })
          : undefined
      }
      setup={
        mode === "editor" && driver === "antigravity" ? (
          <ProviderSetupSection
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            instanceId={instanceId}
            provider={liveProvider}
            binaryPath={configuredBinaryPath(instance.config)}
            authMethod={readAntigravityAuthMethod(instance.config)}
            enabled={resolveProviderInstanceEnabled(instance)}
            readOnly={readOnly}
            onEnable={() => actions.enableInstance(instanceId, { ...instance, enabled: true })}
          />
        ) : mode === "editor" && codexSetupMode === "managed" ? (
          <CodexSetupSection
            environmentId={environmentId}
            instanceId={instanceId}
            provider={liveProvider}
            mode={codexSetupMode}
            enabled={resolveProviderInstanceEnabled(instance)}
            readOnly={readOnly}
            onModeChange={(setupMode) =>
              actions.enableInstance(instanceId, {
                ...instance,
                enabled: true,
                config: {
                  ...(instance.config !== null && typeof instance.config === "object"
                    ? instance.config
                    : {}),
                  enabled: true,
                  setupMode,
                },
              })
            }
          />
        ) : mode === "editor" &&
          !readOnly &&
          liveProvider &&
          !liveProvider.installed &&
          liveProvider.driver !== "acpRegistry" ? (
          <ProviderCliInstallSection
            key={`${environmentId}:${instanceId}:install`}
            environmentId={environmentId}
            instanceId={instanceId}
            driver={driver}
            displayName={resetLabel}
            readOnly={readOnly}
          />
        ) : mode === "editor" &&
          !readOnly &&
          liveProvider &&
          (liveProvider.setup?.canAuthenticate ||
            (liveProvider.driver === "acpRegistry" && liveProvider.installed)) ? (
          <ProviderAuthenticationSection
            key={`${environmentId}:${instanceId}`}
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            instanceId={instanceId}
            provider={liveProvider}
            readOnly={readOnly}
          />
        ) : mode === "editor" &&
          !readOnly &&
          driver === "cursor" &&
          liveProvider?.setup?.canAuthenticate === false ? (
          <SettingsRow
            title={gt("Cursor account")}
            description={gt(
              "Using CURSOR_API_KEY. Remove it from this provider's environment to use browser sign-in.",
            )}
          />
        ) : null
      }
      onUpdate={(next) => actions.updateInstance(instanceId, instance, next)}
      onDelete={
        mode === "editor"
          ? () =>
              actions.requestDeleteInstance({
                instanceId,
                instance,
                isDefault,
                displayName,
                liveProvider,
                installState,
              })
          : undefined
      }
      headerAction={
        mode === "editor" && isDefault && isDirty ? (
          <SettingResetButton
            ariaLabel={gt("Reset {provider} provider settings to default", {
              provider: resetLabel,
            })}
            onClick={() => actions.resetDefaultInstance(driver)}
          />
        ) : null
      }
      hiddenModels={hiddenModels}
      favoriteModels={favoriteModels}
      modelOrder={modelOrder}
      onHiddenModelsChange={(next, affectedModels) => {
        const hidden = new Set(next);
        void actions.updateModelPreferences({
          setModelsHidden: affectedModels.map((model) => ({
            provider: instanceId,
            model,
            hidden: hidden.has(model),
          })),
        });
      }}
      onToggleFavorite={(model) => {
        void actions.toggleModelFavorite(instanceId, model);
      }}
      onFavoriteModelsChange={(next) => {
        void actions.updateModelPreferences({
          setModelFavorites: modelListChanges(favoriteModels, next).map(({ model, selected }) => ({
            provider: instanceId,
            model,
            favorite: selected,
          })),
        });
      }}
      onModelOrderChange={(nextOrder) => {
        void actions.updateModelPreferences({
          setProviderModelOrder: { provider: instanceId, modelOrder: nextOrder },
        });
      }}
      onInstallRecommended={
        canInstallRecommended
          ? () => {
              void actions.runProviderUpdate(liveProvider, recommendedVersion ?? undefined);
            }
          : undefined
      }
      onRunUpdate={
        !readOnly && updateCandidate
          ? () => {
              if (!isInstanceUpdateRunning) void actions.runProviderUpdate(updateCandidate);
            }
          : undefined
      }
      isUpdating={isInstanceUpdateRunning}
    />
  );
}
