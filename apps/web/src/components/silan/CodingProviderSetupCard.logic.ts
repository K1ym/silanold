import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  defaultInstanceIdForDriver,
  isBotExecutionProviderReady,
  isManagedDriverAllowed,
  isProviderDriverSupportedOnConfig,
  isProviderInstanceDismissed,
  ProviderDriverKind,
  resolveProjectProviderInstanceEnabled,
  type EnvironmentId,
  type ManagedPolicySummary,
  type ModelSelection,
  type ProviderInstallSource,
  type ProviderInstallState,
  type ProviderInstanceId,
  type ProviderOptionDescriptor,
  type ProviderOptionSelection,
  type ServerConfig,
  type ServerProvider,
  type ServerSettings,
  type SilanCodingProviderInstallMethod,
  type SilanCodingProviderSetupCard,
  type SilanRunActivity,
} from "@t3tools/contracts";

import { welcomeAgentState } from "../../onboarding/welcomePage.logic";
import { findReasoningOptionDescriptor } from "../../silan/onboarding/modelCard/silanModelEffortGauges.logic";
import { formatShortProviderVersion } from "../../silan/onboarding/silanOnboarding.logic";
import { providerClients } from "../settings/providerDriverMeta";
import { inferProviderInstallSource } from "../settings/providerManagement.logic";

export interface CodingProviderSetupReadyItem {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly displayName: string;
}

export type CodingProviderSetupRowStatus =
  | "checking"
  | "ready"
  | "signIn"
  | "disabled"
  | "notInstalled";

export interface CodingProviderSetupRow {
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly displayName: string;
  readonly version: string | null;
  readonly kind: SilanCodingProviderInstallMethod;
  readonly status: CodingProviderSetupRowStatus;
  readonly provider: ServerProvider | undefined;
  readonly installed: boolean;
  readonly enabled: boolean;
  readonly detectedOnHost: boolean;
  readonly isBundled: boolean;
  readonly installSource: ProviderInstallSource | null;
  readonly terminalCommand?: string | null | undefined;
  readonly settingsSearch?:
    | {
        readonly environmentId?: EnvironmentId | undefined;
        readonly instanceId?: ProviderInstanceId | undefined;
      }
    | undefined;
}

const RECOMMENDED_SETUP_DRIVERS: ReadonlyArray<{
  readonly driver: ProviderDriverKind;
  readonly displayName: string;
  readonly fallbackMethod: SilanCodingProviderInstallMethod;
}> = [
  {
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude Code",
    fallbackMethod: "terminal",
  },
  { driver: ProviderDriverKind.make("codex"), displayName: "Codex", fallbackMethod: "managed" },
  {
    driver: ProviderDriverKind.make("opencode"),
    displayName: "OpenCode",
    fallbackMethod: "managed",
  },
  {
    driver: ProviderDriverKind.make("antigravity"),
    displayName: "Antigravity",
    fallbackMethod: "managed",
  },
  {
    driver: ProviderDriverKind.make("cursor"),
    displayName: "Cursor",
    fallbackMethod: "settingsOnly",
  },
];

const RECOMMENDED_DRIVER_ORDER = new Map<string, number>(
  RECOMMENDED_SETUP_DRIVERS.map((entry, index) => [String(entry.driver), index]),
);

const DISPLAY_LABEL_OVERRIDES: Readonly<Record<string, string>> = {
  claudeAgent: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  cursor: "Cursor",
};

export function extractCodingProviderSetupCard(
  activity: ReadonlyArray<SilanRunActivity> | null | undefined,
): SilanCodingProviderSetupCard | null {
  if (!activity || activity.length === 0) return null;

  // Walk newest-first so the latest attempt wins if the turn retried.
  for (let index = activity.length - 1; index >= 0; index -= 1) {
    const entry = activity[index];
    if (entry?.kind === "providerSetup" && entry.reason === "needsCodingProvider") {
      return entry.card;
    }
  }

  return null;
}

export function isManagedInstallActive(
  installation: ProviderInstallState | null | undefined,
): boolean {
  return (
    installation?.phase === "downloading" ||
    installation?.phase === "extracting" ||
    installation?.phase === "verifying"
  );
}

export function computeManagedInstallPercent(
  installation: ProviderInstallState | null | undefined,
): number | null {
  if (!installation || installation.phase !== "downloading") return null;
  if (installation.totalBytes === null || installation.totalBytes <= 0) return null;
  const pct = Math.round((installation.downloadedBytes / installation.totalBytes) * 100);
  return Math.max(0, Math.min(100, pct));
}

function resolveDisplayName(
  driver: ProviderDriverKind,
  instanceId: ProviderInstanceId,
  provider: ServerProvider | undefined,
  explicitLabel?: string,
): string {
  const defaultId = defaultInstanceIdForDriver(driver);
  const customName = instanceId !== defaultId ? provider?.displayName?.trim() : undefined;
  return (
    customName ||
    explicitLabel ||
    DISPLAY_LABEL_OVERRIDES[driver] ||
    provider?.displayName?.trim() ||
    providerClients.get(driver)?.label ||
    (provider ? resolveProviderInstanceDisplayName(provider) : String(driver))
  );
}

function isDriverSupported(
  driver: ProviderDriverKind,
  provider: ServerProvider | undefined,
  serverConfig: Pick<ServerConfig, "environment" | "unsupportedProviderDrivers"> | null | undefined,
): boolean {
  if (provider?.setup?.supportedOnHost !== undefined) {
    return provider.setup.supportedOnHost;
  }
  return isProviderDriverSupportedOnConfig(serverConfig, driver);
}

function resolveInstallKind(input: {
  readonly driver: ProviderDriverKind;
  readonly isBundled: boolean;
  readonly provider: ServerProvider | undefined;
  readonly fallbackMethod?: SilanCodingProviderInstallMethod | undefined;
}): SilanCodingProviderInstallMethod {
  const { driver, isBundled, provider, fallbackMethod } = input;
  if (isBundled) return "settingsOnly";
  if (provider?.setup?.canInstall === true) return "managed";
  if (provider?.setup?.canInstall === false) {
    return fallbackMethod === "settingsOnly" ? "settingsOnly" : "terminal";
  }
  if (fallbackMethod !== undefined) return fallbackMethod;
  if (driver === "codex" || driver === "antigravity") return "managed";
  return "terminal";
}

function resolveRowStatus(input: {
  readonly providers: ReadonlyArray<ServerProvider> | null | undefined;
  readonly provider: ServerProvider | undefined;
  readonly isBundled: boolean;
  readonly installed: boolean;
  readonly enabled: boolean;
  readonly kind: SilanCodingProviderInstallMethod;
  readonly settings:
    | Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">
    | null
    | undefined;
  readonly fallbackInstalled?: boolean | undefined;
  readonly fallbackAuthenticated?: boolean | undefined;
}): CodingProviderSetupRowStatus {
  const {
    providers,
    provider,
    isBundled,
    installed,
    enabled,
    kind,
    settings,
    fallbackInstalled,
    fallbackAuthenticated,
  } = input;

  if (providers == null) {
    if (fallbackInstalled) return fallbackAuthenticated ? "ready" : "signIn";
    return "checking";
  }

  if (provider === undefined) {
    if (isBundled) return enabled ? "signIn" : "disabled";
    if (fallbackInstalled) return fallbackAuthenticated ? "ready" : "signIn";
    return "notInstalled";
  }

  if (isBotExecutionProviderReady(provider) && enabled) {
    return "ready";
  }

  if (isBundled) {
    if (!enabled) return "disabled";
    return provider.auth.status === "authenticated" && provider.status === "ready"
      ? "ready"
      : "signIn";
  }

  if (installed) {
    if (!enabled) return "disabled";
    if (
      provider.auth.status === "unauthenticated" ||
      (provider.setup?.canAuthenticate && provider.auth.status !== "authenticated")
    ) {
      return "signIn";
    }
    return "ready";
  }

  const state = welcomeAgentState(provider, settings);
  if (state === "checking") return "checking";
  if (state === "disabled") {
    // Uninstalled providers with managed install offer one-click Install directly.
    return kind === "managed" ? "notInstalled" : "disabled";
  }
  if (state === "signIn") return "signIn";
  return "notInstalled";
}

function rowSortRank(row: CodingProviderSetupRow): number {
  if (row.installed && row.enabled && row.status === "ready") return 0;
  if (row.installed && row.enabled && row.status === "signIn") return 1;
  if (row.installed && !row.enabled) return 2;
  if (row.isBundled && row.enabled) return 3;
  if (!row.installed && !row.isBundled) return 4;
  return 5;
}

export function buildCodingProviderSetupRows(input: {
  readonly providers: ReadonlyArray<ServerProvider> | null | undefined;
  readonly settings:
    | (Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides"> & {
        readonly dismissedProviderInstances?:
          | ServerSettings["dismissedProviderInstances"]
          | undefined;
      })
    | null
    | undefined;
  readonly serverConfig?:
    | Pick<ServerConfig, "environment" | "unsupportedProviderDrivers">
    | null
    | undefined;
  readonly policy?: ManagedPolicySummary | undefined;
  readonly card?: SilanCodingProviderSetupCard | null | undefined;
}): {
  readonly rows: ReadonlyArray<CodingProviderSetupRow>;
  readonly readyProviders: ReadonlyArray<CodingProviderSetupReadyItem>;
  readonly availableCount: number;
  readonly detectedCount: number;
  readonly isScanning: boolean;
} {
  const { providers, settings, serverConfig, policy, card } = input;
  const isScanning = providers == null;

  const readyProviders: CodingProviderSetupReadyItem[] = [];
  for (const provider of providers ?? []) {
    if (provider.instanceId === "devReplay" || provider.driver === "devReplay") continue;
    if (!isManagedDriverAllowed(policy, provider.driver)) continue;
    if (!isDriverSupported(provider.driver, provider, serverConfig)) continue;
    const explicitInstance = settings?.providerInstances[provider.instanceId];
    const providerEnabled =
      explicitInstance !== undefined && settings
        ? resolveProjectProviderInstanceEnabled(settings, null, provider.instanceId)
        : provider.enabled;
    if (!providerEnabled) {
      continue;
    }
    if (!isBotExecutionProviderReady(provider)) continue;
    readyProviders.push({
      instanceId: provider.instanceId,
      driver: provider.driver,
      displayName: resolveDisplayName(provider.driver, provider.instanceId, provider),
    });
  }

  interface CandidateRow {
    readonly driver: ProviderDriverKind;
    readonly instanceId: ProviderInstanceId;
    readonly provider: ServerProvider | undefined;
    readonly explicitLabel?: string | undefined;
    readonly fallbackMethod?: SilanCodingProviderInstallMethod | undefined;
    readonly fallbackInstalled?: boolean | undefined;
    readonly fallbackAuthenticated?: boolean | undefined;
    readonly terminalCommand?: string | null | undefined;
    readonly settingsSearch?:
      | {
          readonly environmentId?: EnvironmentId | undefined;
          readonly instanceId?: ProviderInstanceId | undefined;
        }
      | undefined;
  }

  const candidates = new Map<ProviderInstanceId, CandidateRow>();
  const cardOptionsByInstance = new Map<
    ProviderInstanceId,
    SilanCodingProviderSetupCard["options"][number]
  >();
  for (const option of card?.options ?? []) {
    cardOptionsByInstance.set(option.instanceId, option);
  }

  // 1. Always surface locally detected / explicitly configured providers first.
  for (const provider of providers ?? []) {
    if (provider.instanceId === "devReplay" || provider.driver === "devReplay") continue;
    if (!isManagedDriverAllowed(policy, provider.driver)) continue;
    if (!isDriverSupported(provider.driver, provider, serverConfig)) continue;
    const explicitInstance = settings?.providerInstances[provider.instanceId];
    const dismissed =
      settings !== null &&
      settings !== undefined &&
      explicitInstance === undefined &&
      isProviderInstanceDismissed(settings, provider.instanceId);
    if (dismissed) continue;

    const isBundled = provider.driver === "cursor";
    const isInstalledLocalOrManaged = !isBundled && provider.installed;
    if (!isInstalledLocalOrManaged && explicitInstance === undefined) continue;

    const cardOption = cardOptionsByInstance.get(provider.instanceId);
    candidates.set(provider.instanceId, {
      driver: provider.driver,
      instanceId: provider.instanceId,
      provider,
      explicitLabel: cardOption?.displayName,
      fallbackMethod: cardOption?.installMethod,
      fallbackInstalled: cardOption?.installed,
      fallbackAuthenticated: cardOption?.authenticated,
      terminalCommand: cardOption?.terminalCommand,
      settingsSearch: cardOption?.settingsSearch,
    });
  }

  // 2. Include explicit card options (chat delegation) or recommended defaults (onboarding / modal).
  if (card && card.options.length > 0) {
    for (const option of card.options) {
      const driver = ProviderDriverKind.make(option.driver);
      if (!isManagedDriverAllowed(policy, driver)) continue;
      const provider =
        providers?.find((candidate) => candidate.instanceId === option.instanceId) ??
        providers?.find((candidate) => candidate.driver === driver);
      if (!isDriverSupported(driver, provider, serverConfig)) continue;
      const instanceId = provider?.instanceId ?? option.instanceId;
      if (candidates.has(instanceId)) continue;
      candidates.set(instanceId, {
        driver,
        instanceId,
        provider,
        explicitLabel: option.displayName,
        fallbackMethod: option.installMethod,
        fallbackInstalled: option.installed,
        fallbackAuthenticated: option.authenticated,
        terminalCommand: option.terminalCommand,
        settingsSearch: option.settingsSearch,
      });
    }
  } else {
    for (const spec of RECOMMENDED_SETUP_DRIVERS) {
      if (!isManagedDriverAllowed(policy, spec.driver)) continue;
      const defaultId = defaultInstanceIdForDriver(spec.driver);
      const provider =
        providers?.find((candidate) => candidate.instanceId === defaultId) ??
        providers?.find((candidate) => candidate.driver === spec.driver);
      if (!isDriverSupported(spec.driver, provider, serverConfig)) continue;
      const instanceId = provider?.instanceId ?? defaultId;
      if (candidates.has(instanceId)) continue;
      candidates.set(instanceId, {
        driver: spec.driver,
        instanceId,
        provider,
        explicitLabel: spec.displayName,
        fallbackMethod: spec.fallbackMethod,
      });
    }
  }

  const rows: CodingProviderSetupRow[] = [];
  for (const candidate of candidates.values()) {
    const isBundled = candidate.driver === "cursor";
    const explicitInstance = settings?.providerInstances[candidate.instanceId];
    const installed = !isBundled && candidate.provider?.installed === true;
    const enabled =
      explicitInstance !== undefined && settings
        ? resolveProjectProviderInstanceEnabled(settings, null, candidate.instanceId)
        : (candidate.provider?.enabled ?? false);
    const kind = resolveInstallKind({
      driver: candidate.driver,
      isBundled,
      provider: candidate.provider,
      fallbackMethod: candidate.fallbackMethod,
    });
    const status = resolveRowStatus({
      providers,
      provider: candidate.provider,
      isBundled,
      installed,
      enabled,
      kind,
      settings,
      fallbackInstalled: candidate.fallbackInstalled,
      fallbackAuthenticated: candidate.fallbackAuthenticated,
    });
    const installSource = inferProviderInstallSource({
      driver: candidate.driver,
      config: explicitInstance?.config,
      liveProvider: candidate.provider,
    });
    const detectedOnHost = installed && installSource !== "managed" && installSource !== "custom";
    const version =
      providers == null
        ? null
        : formatShortProviderVersion(
            candidate.provider?.installedVersion ?? candidate.provider?.version,
          );

    rows.push({
      driver: candidate.driver,
      instanceId: candidate.instanceId,
      displayName: resolveDisplayName(
        candidate.driver,
        candidate.instanceId,
        candidate.provider,
        candidate.explicitLabel,
      ),
      version,
      kind,
      status,
      provider: candidate.provider,
      installed,
      enabled,
      detectedOnHost,
      isBundled,
      installSource,
      ...(candidate.terminalCommand !== undefined
        ? { terminalCommand: candidate.terminalCommand }
        : {}),
      ...(candidate.settingsSearch !== undefined
        ? { settingsSearch: candidate.settingsSearch }
        : {}),
    });
  }

  const sortedRows = rows.toSorted((left, right) => {
    const rankDiff = rowSortRank(left) - rowSortRank(right);
    if (rankDiff !== 0) return rankDiff;
    const leftOrder = RECOMMENDED_DRIVER_ORDER.get(String(left.driver)) ?? 99;
    const rightOrder = RECOMMENDED_DRIVER_ORDER.get(String(right.driver)) ?? 99;
    if (leftOrder !== rightOrder) return leftOrder - rightOrder;
    return left.displayName.localeCompare(right.displayName);
  });

  const detectedCount = sortedRows.filter((row) => row.installed).length;
  const availableCount = sortedRows.filter(
    (row) => (row.installed && row.enabled) || row.status === "ready",
  ).length;

  return {
    rows: sortedRows,
    readyProviders,
    availableCount,
    detectedCount,
    isScanning,
  };
}

export interface CodingProviderEffortTarget {
  readonly instanceId: ProviderInstanceId;
  readonly modelSlug: string;
  readonly modelName: string;
  readonly descriptors: ReadonlyArray<ProviderOptionDescriptor>;
  readonly currentOptions: ReadonlyArray<ProviderOptionSelection> | undefined;
}

export function resolveCodingProviderEffortTarget(
  row: Pick<CodingProviderSetupRow, "instanceId" | "status" | "enabled" | "provider">,
  defaultModelSelection?: ModelSelection | null | undefined,
): CodingProviderEffortTarget | null {
  if (row.status !== "ready" || !row.enabled || !row.provider || row.provider.models.length === 0) {
    return null;
  }

  const models = row.provider.models;
  const savedMatch =
    defaultModelSelection?.instanceId === row.instanceId
      ? models.find((entry) => entry.slug === defaultModelSelection.model)
      : undefined;

  const chosenModel =
    savedMatch ??
    models.find(
      (entry) =>
        entry.isDefault &&
        findReasoningOptionDescriptor(entry.capabilities?.optionDescriptors) !== null,
    ) ??
    models.find(
      (entry) => findReasoningOptionDescriptor(entry.capabilities?.optionDescriptors) !== null,
    ) ??
    models[0]!;

  const descriptors = chosenModel.capabilities?.optionDescriptors;
  if (!descriptors || findReasoningOptionDescriptor(descriptors) === null) {
    return null;
  }

  return {
    instanceId: row.instanceId,
    modelSlug: chosenModel.slug,
    modelName: chosenModel.name || chosenModel.slug,
    descriptors,
    currentOptions: savedMatch ? defaultModelSelection?.options : undefined,
  };
}
