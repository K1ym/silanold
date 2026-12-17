import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstallState,
  type ServerConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { providerClients } from "./providerDriverMeta";
import {
  buildAddableBuiltInProviders,
  formatHostPlatformLabel,
  formatProviderExecutableLabel,
  formatRuntimeBytes,
  hasManagedRuntimeFiles,
  inferProviderInstallSource,
  providerCredentialsPathHint,
  resolveNarrowProviderView,
  resolveProviderCompactStatus,
  resolveProviderInstallProgress,
} from "./providerManagement.logic";

const codexDriver = ProviderDriverKind.make("codex");
const claudeDriver = ProviderDriverKind.make("claudeAgent");
const cursorDriver = ProviderDriverKind.make("cursor");
const opencodeDriver = ProviderDriverKind.make("opencode");
const antigravityDriver = ProviderDriverKind.make("antigravity");

function makeServerProvider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver: codexDriver,
    enabled: true,
    installed: true,
    version: "0.33.2",
    status: "ready",
    auth: { status: "authenticated", label: "ChatGPT" },
    checkedAt: "2026-11-27T16:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

function makeHostConfig(
  os: "windows" | "darwin" | "linux",
  unsupportedProviderDrivers?: ReadonlyArray<ProviderDriverKind>,
): Pick<ServerConfig, "environment" | "unsupportedProviderDrivers"> {
  return {
    environment: {
      environmentId: EnvironmentId.make("env-local"),
      label: "Local",
      platform: { os, arch: "x64", machine: "laptop" },
      serverVersion: "0.1.0",
      capabilities: { repositoryIdentity: true },
    },
    ...(unsupportedProviderDrivers ? { unsupportedProviderDrivers } : {}),
  };
}

describe("providerManagement.logic", () => {
  it("reads explicit installSource from contracts and falls back cleanly when omitted", () => {
    expect(
      inferProviderInstallSource({
        driver: cursorDriver,
        config: undefined,
        liveProvider: makeServerProvider({ driver: cursorDriver }),
      }),
    ).toBe("bundled");

    expect(
      inferProviderInstallSource({
        driver: claudeDriver,
        config: { binaryPath: "/opt/claude/bin/claude" },
        liveProvider: makeServerProvider({ driver: claudeDriver }),
      }),
    ).toBe("custom");

    expect(
      inferProviderInstallSource({
        driver: claudeDriver,
        config: undefined,
        liveProvider: makeServerProvider({
          driver: claudeDriver,
          installed: true,
          setup: {
            canAuthenticate: true,
            canInstall: true,
            installSource: "managed",
          },
        }),
      }),
    ).toBe("managed");
  });

  it("builds addable built-in providers excluding host-unsupported items and prioritizing deleted ones", () => {
    const codexId = ProviderInstanceId.make("codex");
    const claudeId = ProviderInstanceId.make("claudeAgent");

    const options = buildAddableBuiltInProviders({
      definitions: providerClients.definitions,
      activeInstanceIds: new Set([claudeId]),
      dismissedInstanceIds: new Set([codexId]),
      serverProviders: [],
      serverConfig: makeHostConfig("windows"),
      managedPolicy: undefined,
    });

    expect(options.some((item) => item.definition.driverKind === "fx")).toBe(false);
    expect(options.some((item) => item.definition.driverKind === "acpRegistry")).toBe(false);
    expect(options[0]?.definition.driverKind).toBe("codex");
    expect(options[0]?.wasDeleted).toBe(true);
    expect(
      options.find((item) => item.definition.driverKind === "claudeAgent")?.alreadyInList,
    ).toBe(true);
    expect(formatHostPlatformLabel("windows")).toBe("Windows");
    expect(formatHostPlatformLabel("darwin")).toBe("macOS");
    expect(formatHostPlatformLabel("linux")).toBe("Linux");
    expect(formatHostPlatformLabel("unknown")).toBeNull();
  });

  it("parses two-step install progress and identifies missing-checksum refusal errors", () => {
    const downloading: ProviderInstallState = {
      driver: opencodeDriver,
      operationId: "op-1",
      phase: "downloading",
      downloadedBytes: 18_000_000,
      totalBytes: 31_000_000,
      version: "0.4.2",
      installedVersion: null,
      canRemove: false,
      message: null,
      step: "node",
      stepIndex: 1,
      stepTotal: 2,
    };

    expect(resolveProviderInstallProgress(downloading)).toEqual({
      active: true,
      failed: false,
      missingChecksum: false,
      cancelled: false,
      phase: "downloading",
      step: "node",
      stepIndex: 1,
      stepTotal: 2,
      downloadedMb: "18",
      totalMb: "31",
      percent: 58,
      message: null,
    });

    const missingChecksumFailure: ProviderInstallState = {
      driver: opencodeDriver,
      operationId: "op-2",
      phase: "failed",
      downloadedBytes: 0,
      totalBytes: null,
      version: null,
      installedVersion: null,
      canRemove: false,
      message:
        "Cannot verify the download checksum for OpenCode, so managed installation is unavailable. Use an existing local installation or configure a custom executable path instead.",
    };
    expect(resolveProviderInstallProgress(missingChecksumFailure)).toMatchObject({
      failed: true,
      missingChecksum: true,
    });

    const genericFailure: ProviderInstallState = {
      ...missingChecksumFailure,
      message: "Network timed out while downloading archive.",
    };
    expect(resolveProviderInstallProgress(genericFailure)).toMatchObject({
      failed: true,
      missingChecksum: false,
    });
  });

  it("detects managed runtime files, formats runtime size, and returns credential path hints", () => {
    expect(
      hasManagedRuntimeFiles({
        driver: antigravityDriver,
        config: undefined,
        liveProvider: makeServerProvider({
          driver: antigravityDriver,
          installed: true,
          setup: { canAuthenticate: true, canInstall: true, canUninstall: true },
        }),
      }),
    ).toBe(true);
    expect(
      hasManagedRuntimeFiles({
        driver: claudeDriver,
        config: undefined,
        liveProvider: makeServerProvider({
          driver: claudeDriver,
          installed: true,
          setup: { canAuthenticate: true, canInstall: true, canUninstall: false },
        }),
      }),
    ).toBe(false);

    expect(formatRuntimeBytes(84 * 1024 * 1024)).toBe("84 MB");
    expect(formatRuntimeBytes(512 * 1024)).toBe("< 1 MB");
    expect(formatRuntimeBytes(null)).toBeNull();
    expect(providerCredentialsPathHint(codexDriver)).toBe("~/.codex");
    expect(providerCredentialsPathHint(claudeDriver)).toBe("~/.claude");
    expect(providerCredentialsPathHint(cursorDriver)).toBeNull();
  });

  it("resolves narrow 3-level drill-down vs wide split view cleanly", () => {
    const rows = [
      { instanceId: ProviderInstanceId.make("codex") },
      { instanceId: ProviderInstanceId.make("claudeAgent") },
    ];

    expect(
      resolveNarrowProviderView({
        isNarrow: true,
        selectedInstanceId: null,
        targetInstanceMissing: false,
        rows,
      }),
    ).toEqual({ view: "list", activeRow: null });

    expect(
      resolveNarrowProviderView({
        isNarrow: true,
        selectedInstanceId: rows[1]!.instanceId,
        targetInstanceMissing: false,
        rows,
      }),
    ).toEqual({ view: "detail", activeRow: rows[1] });

    expect(
      resolveNarrowProviderView({
        isNarrow: false,
        selectedInstanceId: null,
        targetInstanceMissing: false,
        rows,
      }),
    ).toEqual({ view: "split", activeRow: rows[0] });
  });

  it("classifies compact provider status consistently across all key states", () => {
    expect(
      resolveProviderCompactStatus({
        enabled: false,
        policyBlocked: true,
        liveProvider: makeServerProvider(),
      }),
    ).toEqual({ kind: "policy-locked", tone: "disabled" });

    expect(
      resolveProviderCompactStatus({
        enabled: false,
        policyBlocked: false,
        liveProvider: makeServerProvider(),
      }),
    ).toEqual({ kind: "disabled", tone: "disabled" });

    expect(
      resolveProviderCompactStatus({
        enabled: true,
        policyBlocked: false,
        liveProvider: makeServerProvider({ installed: false }),
      }),
    ).toEqual({ kind: "not-installed", tone: "error" });

    expect(
      resolveProviderCompactStatus({
        enabled: true,
        policyBlocked: false,
        liveProvider: makeServerProvider({ auth: { status: "unauthenticated" } }),
      }),
    ).toEqual({ kind: "unauthenticated", tone: "warning" });

    expect(
      resolveProviderCompactStatus({
        enabled: true,
        policyBlocked: false,
        liveProvider: makeServerProvider(),
        hasUpdateAvailable: true,
      }),
    ).toEqual({ kind: "update-available", tone: "info" });

    expect(
      resolveProviderCompactStatus({
        enabled: true,
        policyBlocked: false,
        liveProvider: makeServerProvider(),
      }),
    ).toEqual({ kind: "ready", tone: "ready" });
  });
});

describe("formatProviderExecutableLabel", () => {
  it.each([
    ["/home/someone/.local/bin/claude", "claude"],
    ["C:\\Users\\someone\\AppData\\codex.exe", "codex"],
    ["C:\\tools\\gemini.CMD", "gemini"],
    ["opencode", "opencode"],
  ])("shows %s as %s without the local path", (input, expected) => {
    expect(formatProviderExecutableLabel(input)).toBe(expected);
  });
});
