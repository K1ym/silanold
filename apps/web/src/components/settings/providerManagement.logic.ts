import {
  defaultInstanceIdForDriver,
  isManagedDriverAllowed,
  isProviderDriverSupportedOnConfig,
  type ExecutionEnvironmentPlatformOs,
  type ManagedPolicySummary,
  type ProviderDriverKind,
  type ProviderInstallSource,
  type ProviderInstallState,
  type ProviderInstallStep,
  type ProviderInstanceId,
  type ServerConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import type { ProviderClientDefinition } from "@t3tools/provider-core/client";

import { readCodexSetupMode } from "./CodexSetupSection.logic";

const CREDENTIALS_PATH_HINTS: Readonly<Record<string, string>> = {
  claudeAgent: "~/.claude",
  codex: "~/.codex",
  opencode: "~/.config/opencode",
  pi: "~/.pi",
  grok: "~/.grok",
  kiro: "~/.kiro",
  muse: "~/.muse",
  fx: "~/.fx",
  antigravity: "~/.antigravity",
};

const MISSING_CHECKSUM_PATTERN = /cannot verify the download checksum/i;

function readObjectString(value: unknown, key: string): string | null {
  if (value === null || typeof value !== "object") return null;
  const raw = (value as Record<string, unknown>)[key];
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

export function formatHostPlatformLabel(
  os: ExecutionEnvironmentPlatformOs | undefined,
): string | null {
  switch (os) {
    case "windows":
      return "Windows";
    case "darwin":
      return "macOS";
    case "linux":
      return "Linux";
    default:
      return null;
  }
}

export function providerCredentialsPathHint(driver: ProviderDriverKind): string | null {
  return CREDENTIALS_PATH_HINTS[driver] ?? null;
}

export function inferProviderInstallSource(input: {
  readonly driver: ProviderDriverKind;
  readonly config: unknown;
  readonly liveProvider?: ServerProvider | undefined;
  readonly installState?: ProviderInstallState | null | undefined;
}): ProviderInstallSource | null {
  if (input.liveProvider?.setup?.installSource) {
    return input.liveProvider.setup.installSource;
  }

  if (input.driver === "cursor") {
    return "bundled";
  }

  const binaryPath = readObjectString(input.config, "binaryPath");
  if (binaryPath) {
    return "custom";
  }
  if (input.driver === "acpRegistry" && readObjectString(input.config, "source") === "local") {
    return "custom";
  }

  if (input.installState?.source === "custom") return "custom";
  if (input.installState?.source === "managed") return "managed";
  if (input.installState?.source === "local") return "local";

  if (
    input.driver === "codex" &&
    readCodexSetupMode(input.config) === "managed" &&
    (input.liveProvider?.installed || input.installState?.installedVersion != null)
  ) {
    return "managed";
  }
  if (
    input.driver === "antigravity" &&
    (input.liveProvider?.installed || input.installState?.installedVersion != null)
  ) {
    return "managed";
  }
  if (
    input.driver === "acpRegistry" &&
    readObjectString(input.config, "source") !== "local" &&
    input.liveProvider?.installed
  ) {
    return "managed";
  }
  if (input.liveProvider?.installed) {
    return "local";
  }
  if (input.liveProvider?.setup?.canInstall) {
    return "managed";
  }
  return null;
}

export function readProviderExecutablePath(input: {
  readonly config: unknown;
  readonly liveProvider?: ServerProvider | undefined;
  readonly installState?: ProviderInstallState | null | undefined;
}): string | null {
  if (input.liveProvider?.setup?.executablePath) {
    return input.liveProvider.setup.executablePath;
  }
  const customBinary = readObjectString(input.config, "binaryPath");
  if (customBinary) return customBinary;
  const localAcpCommand = readObjectString(input.config, "commandPath");
  if (localAcpCommand) return localAcpCommand;
  if (input.installState?.executablePath) {
    return input.installState.executablePath;
  }
  return null;
}

/** The program name a person recognizes (`codex`), not the machine-local folder it lives in. */
export function formatProviderExecutableLabel(executablePath: string): string {
  const trimmed = executablePath.trim().replace(/[\\/]+$/u, "");
  const base = trimmed.split(/[\\/]/u).at(-1) ?? trimmed;
  return base.replace(/\.(?:exe|cmd|bat)$/iu, "") || trimmed;
}

export function readManagedRuntimeBytes(input: {
  readonly liveProvider?: ServerProvider | undefined;
  readonly installState?: ProviderInstallState | null | undefined;
}): number | null {
  const fromSetup = input.liveProvider?.setup?.managedRuntimeBytes;
  if (typeof fromSetup === "number" && fromSetup > 0) return fromSetup;
  const fromInstall = input.installState?.managedRuntimeBytes;
  if (typeof fromInstall === "number" && fromInstall > 0) return fromInstall;
  return null;
}

export function formatRuntimeBytes(bytes: number | null | undefined): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return null;
  const mb = bytes / (1024 * 1024);
  if (mb < 1) return "< 1 MB";
  return `${Math.round(mb)} MB`;
}

export function hasManagedRuntimeFiles(input: {
  readonly driver: ProviderDriverKind;
  readonly config: unknown;
  readonly liveProvider?: ServerProvider | undefined;
  readonly installState?: ProviderInstallState | null | undefined;
}): boolean {
  if (input.liveProvider?.setup?.canUninstall !== undefined) {
    return input.liveProvider.setup.canUninstall;
  }
  if (input.installState?.canRemove) {
    return true;
  }
  if (
    input.driver === "acpRegistry" &&
    readObjectString(input.config, "source") !== "local" &&
    readObjectString(input.config, "agentId") !== null
  ) {
    return true;
  }
  const source = inferProviderInstallSource(input);
  if (source === "managed") {
    return Boolean(
      input.liveProvider?.installed ||
      input.installState?.installedVersion ||
      readManagedRuntimeBytes(input) !== null,
    );
  }
  return false;
}

export interface ProviderInstallProgressView {
  readonly active: boolean;
  readonly failed: boolean;
  readonly missingChecksum: boolean;
  readonly cancelled: boolean;
  readonly phase: ProviderInstallState["phase"];
  readonly step: ProviderInstallStep | null;
  readonly stepIndex: number | null;
  readonly stepTotal: number | null;
  readonly downloadedMb: string;
  readonly totalMb: string | null;
  readonly percent: number | null;
  readonly message: string | null;
}

export function resolveProviderInstallProgress(
  installState: ProviderInstallState | null | undefined,
): ProviderInstallProgressView | null {
  if (!installState) return null;
  const active =
    installState.phase === "downloading" ||
    installState.phase === "extracting" ||
    installState.phase === "verifying";
  const failed = installState.phase === "failed";
  const cancelled = installState.phase === "cancelled";
  if (!active && !failed && !cancelled) return null;

  const downloadedMb = (installState.downloadedBytes / 1_000_000).toFixed(
    installState.downloadedBytes >= 10_000_000 ? 0 : 1,
  );
  const totalMb =
    installState.totalBytes !== null && installState.totalBytes > 0
      ? (installState.totalBytes / 1_000_000).toFixed(installState.totalBytes >= 10_000_000 ? 0 : 1)
      : null;
  const percent =
    installState.totalBytes !== null && installState.totalBytes > 0
      ? Math.min(
          100,
          Math.max(0, Math.round((installState.downloadedBytes / installState.totalBytes) * 100)),
        )
      : installState.phase === "extracting" || installState.phase === "verifying"
        ? 100
        : null;
  const message = installState.message ?? null;

  return {
    active,
    failed,
    missingChecksum: failed && message !== null && MISSING_CHECKSUM_PATTERN.test(message),
    cancelled,
    phase: installState.phase,
    step: installState.step ?? null,
    stepIndex: installState.stepIndex ?? null,
    stepTotal: installState.stepTotal ?? null,
    downloadedMb,
    totalMb,
    percent,
    message,
  };
}

export type ProviderCompactStatusKind =
  | "policy-locked"
  | "disabled"
  | "installing"
  | "updating"
  | "install-failed"
  | "not-installed"
  | "unauthenticated"
  | "update-available"
  | "compatibility-warning"
  | "unavailable"
  | "ready"
  | "available"
  | "checking";

export type ProviderCompactStatusTone = "ready" | "info" | "warning" | "error" | "disabled";

export function resolveProviderCompactStatus(input: {
  readonly enabled: boolean;
  readonly policyBlocked: boolean;
  readonly liveProvider: ServerProvider | undefined;
  readonly installProgress?: ProviderInstallProgressView | null | undefined;
  readonly isUpdating?: boolean | undefined;
  readonly hasUpdateAvailable?: boolean | undefined;
  readonly hasCompatibilityWarning?: boolean | undefined;
}): { readonly kind: ProviderCompactStatusKind; readonly tone: ProviderCompactStatusTone } {
  if (input.policyBlocked) {
    return { kind: "policy-locked", tone: "disabled" };
  }
  if (input.installProgress?.active) {
    return { kind: "installing", tone: "info" };
  }
  if (input.isUpdating) {
    return { kind: "updating", tone: "info" };
  }
  if (input.installProgress?.failed) {
    return { kind: "install-failed", tone: "error" };
  }
  if (!input.enabled) {
    return { kind: "disabled", tone: "disabled" };
  }
  if (!input.liveProvider) {
    return { kind: "checking", tone: "disabled" };
  }
  if (input.liveProvider.availability === "unavailable") {
    return { kind: "unavailable", tone: "error" };
  }
  if (!input.liveProvider.installed) {
    return { kind: "not-installed", tone: "error" };
  }
  if (input.liveProvider.auth.status === "unauthenticated") {
    return { kind: "unauthenticated", tone: "warning" };
  }
  if (input.hasCompatibilityWarning) {
    return { kind: "compatibility-warning", tone: "warning" };
  }
  if (input.hasUpdateAvailable) {
    return { kind: "update-available", tone: "info" };
  }
  if (input.liveProvider.status === "error") {
    return { kind: "unavailable", tone: "error" };
  }
  if (input.liveProvider.auth.status === "authenticated" && input.liveProvider.status === "ready") {
    return { kind: "ready", tone: "ready" };
  }
  return {
    kind: "available",
    tone: input.liveProvider.status === "warning" ? "warning" : "ready",
  };
}

export interface AddableBuiltInProviderOption {
  readonly definition: ProviderClientDefinition;
  readonly defaultInstanceId: ProviderInstanceId;
  readonly alreadyInList: boolean;
  readonly wasDeleted: boolean;
  readonly detectedOnHost: boolean;
  readonly canOneClickInstall: boolean;
  readonly isBundled: boolean;
}

export function buildAddableBuiltInProviders(input: {
  readonly definitions: ReadonlyArray<ProviderClientDefinition>;
  readonly activeInstanceIds: ReadonlySet<ProviderInstanceId>;
  readonly dismissedInstanceIds: ReadonlySet<ProviderInstanceId>;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly serverConfig:
    | Pick<ServerConfig, "environment" | "unsupportedProviderDrivers">
    | null
    | undefined;
  readonly managedPolicy: ManagedPolicySummary | undefined;
}): ReadonlyArray<AddableBuiltInProviderOption> {
  const byInstanceId = new Map(
    input.serverProviders.map((provider) => [provider.instanceId, provider]),
  );

  const items: AddableBuiltInProviderOption[] = [];
  for (const definition of input.definitions) {
    if (definition.driverKind === "acpRegistry") continue;
    if (!isManagedDriverAllowed(input.managedPolicy, definition.driverKind)) continue;

    const defaultInstanceId = defaultInstanceIdForDriver(definition.driverKind);
    const liveProvider = byInstanceId.get(defaultInstanceId);
    const supported =
      liveProvider?.setup?.supportedOnHost ??
      isProviderDriverSupportedOnConfig(input.serverConfig, definition.driverKind);
    if (!supported) continue;

    const alreadyInList = input.activeInstanceIds.has(defaultInstanceId);
    const wasDeleted = !alreadyInList && input.dismissedInstanceIds.has(defaultInstanceId);
    const isBundled = definition.driverKind === "cursor";
    const detectedOnHost = !isBundled && liveProvider?.installed === true;
    const canOneClickInstall =
      !isBundled &&
      (liveProvider?.setup?.canInstall === true ||
        definition.driverKind === "codex" ||
        definition.driverKind === "antigravity");

    items.push({
      definition,
      defaultInstanceId,
      alreadyInList,
      wasDeleted,
      detectedOnHost,
      canOneClickInstall,
      isBundled,
    });
  }

  return items.toSorted((left, right) => {
    const rank = (item: AddableBuiltInProviderOption) => {
      if (item.wasDeleted) return 0;
      if (!item.alreadyInList && item.detectedOnHost) return 1;
      if (!item.alreadyInList && item.canOneClickInstall) return 2;
      if (!item.alreadyInList) return 3;
      return 4;
    };
    return rank(left) - rank(right);
  });
}

export function resolveNarrowProviderView<
  Row extends { readonly instanceId: ProviderInstanceId },
>(input: {
  readonly isNarrow: boolean;
  readonly selectedInstanceId: ProviderInstanceId | null;
  readonly targetInstanceMissing: boolean;
  readonly rows: ReadonlyArray<Row>;
}): {
  readonly view: "split" | "list" | "detail";
  readonly activeRow: Row | null;
} {
  const matched =
    input.selectedInstanceId !== null
      ? (input.rows.find((row) => row.instanceId === input.selectedInstanceId) ?? null)
      : null;

  if (!input.isNarrow) {
    return {
      view: "split",
      activeRow: matched ?? (input.targetInstanceMissing ? null : (input.rows[0] ?? null)),
    };
  }

  if (matched !== null) {
    return { view: "detail", activeRow: matched };
  }

  return { view: "list", activeRow: null };
}
