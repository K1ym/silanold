import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstallState,
  type ServerConfig,
  type ServerProvider,
  type SilanCodingProviderSetupCard,
  type SilanRunActivity,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildCodingProviderSetupRows,
  computeManagedInstallPercent,
  extractCodingProviderSetupCard,
  isManagedInstallActive,
  resolveCodingProviderEffortTarget,
} from "./CodingProviderSetupCard.logic";

const envId = EnvironmentId.make("primary");

function makeProvider(
  overrides: Omit<Partial<ServerProvider>, "driver"> & { driver: string },
): ServerProvider {
  const { driver: rawDriver, ...rest } = overrides;
  const driver = ProviderDriverKind.make(rawDriver);
  const instanceId = rest.instanceId ?? ProviderInstanceId.make(rawDriver);
  return {
    instanceId,
    driver,
    enabled: true,
    installed: false,
    version: null,
    status: "error",
    auth: { status: "unauthenticated" },
    checkedAt: "2026-11-26T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...rest,
  };
}

function makeHostConfig(
  os: "windows" | "darwin" | "linux",
  arch: "x64" | "arm64" = "x64",
  unsupportedProviderDrivers?: ReadonlyArray<ProviderDriverKind>,
): Pick<ServerConfig, "environment" | "unsupportedProviderDrivers"> {
  return {
    environment: {
      environmentId: envId,
      label: "Local",
      platform: { os, arch, machine: "laptop" },
      serverVersion: "1.0.0",
      capabilities: { repositoryIdentity: true },
    },
    ...(unsupportedProviderDrivers ? { unsupportedProviderDrivers } : {}),
  };
}

function makeCard(
  overrides: Partial<SilanCodingProviderSetupCard> = {},
): SilanCodingProviderSetupCard {
  return {
    reason: "needsCodingProvider",
    environmentId: envId,
    platformOs: "windows",
    requestedBotName: "审美设计师",
    settingsPath: "/settings/providers",
    options: [
      {
        instanceId: ProviderInstanceId.make("codex"),
        driver: "codex",
        displayName: "Codex",
        installed: false,
        authenticated: false,
        installMethod: "managed",
        settingsPath: "/settings/providers",
      },
      {
        instanceId: ProviderInstanceId.make("antigravity"),
        driver: "antigravity",
        displayName: "Antigravity",
        installed: false,
        authenticated: false,
        installMethod: "managed",
        settingsPath: "/settings/providers",
      },
      {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: "claudeAgent",
        displayName: "Claude Code",
        installed: false,
        authenticated: false,
        installMethod: "terminal",
        terminalCommand: "irm https://claude.ai/install.ps1 | iex",
        settingsPath: "/settings/providers",
      },
    ],
    ...overrides,
  };
}

describe("extractCodingProviderSetupCard", () => {
  it("extracts the latest providerSetup needsCodingProvider card from SilanRunActivity", () => {
    const firstCard = makeCard({ requestedBotName: "Old Bot" });
    const latestCard = makeCard({ requestedBotName: "审美设计师" });
    const activity: ReadonlyArray<SilanRunActivity> = [
      { kind: "providerSetup", reason: "needsCodingProvider", card: firstCard },
      { kind: "tool", tool: "readNote", target: "notes/ui.md" },
      { kind: "providerSetup", reason: "needsCodingProvider", card: latestCard },
    ];

    expect(extractCodingProviderSetupCard(activity)).toEqual(latestCard);
  });

  it("returns null when activity has no providerSetup card", () => {
    expect(extractCodingProviderSetupCard(undefined)).toBeNull();
    expect(
      extractCodingProviderSetupCard([{ kind: "tool", tool: "readNote", target: "notes/ui.md" }]),
    ).toBeNull();
  });
});

describe("managed install progress helpers", () => {
  it("clamps download progress percentage and reports active phases", () => {
    const downloading: ProviderInstallState = {
      driver: ProviderDriverKind.make("antigravity"),
      phase: "downloading",
      downloadedBytes: 64_000_000,
      totalBytes: 100_000_000,
      operationId: "op-1",
      version: "1.0.0",
      installedVersion: null,
      source: null,
      canRemove: false,
      message: null,
    };
    expect(isManagedInstallActive(downloading)).toBe(true);
    expect(computeManagedInstallPercent(downloading)).toBe(64);
    expect(computeManagedInstallPercent({ ...downloading, totalBytes: null })).toBeNull();
    expect(isManagedInstallActive({ ...downloading, phase: "extracting" })).toBe(true);
    expect(isManagedInstallActive({ ...downloading, phase: "idle" })).toBe(false);
  });
});

describe("buildCodingProviderSetupRows", () => {
  it("pins locally detected providers to the top, reports availableCount, and keeps bundled Cursor below installable options", () => {
    const result = buildCodingProviderSetupRows({
      providers: [
        makeProvider({
          driver: "claudeAgent",
          installed: true,
          enabled: true,
          status: "ready",
          auth: { status: "authenticated" },
          version: "v1.0.36",
          setup: { canAuthenticate: false, canInstall: true, installSource: "local" },
        }),
        makeProvider({
          driver: "opencode",
          installed: true,
          enabled: true,
          status: "warning",
          auth: { status: "unauthenticated" },
          version: "0.4.2",
          setup: { canAuthenticate: true, canInstall: true, installSource: "local" },
        }),
        makeProvider({
          driver: "codex",
          installed: false,
          enabled: true,
          setup: { canAuthenticate: true, canInstall: true },
        }),
        makeProvider({
          driver: "cursor",
          installed: false,
          enabled: false,
          status: "disabled",
          setup: { canAuthenticate: true, canInstall: false, installSource: "bundled" },
        }),
      ],
      settings: {
        providerInstances: {
          [ProviderInstanceId.make("opencode")]: {
            driver: ProviderDriverKind.make("opencode"),
            enabled: true,
          },
        },
        projectSettingsOverrides: {},
      },
      serverConfig: makeHostConfig("linux"),
    });

    expect(result.detectedCount).toBe(2);
    expect(result.availableCount).toBe(2);
    expect(result.readyProviders).toEqual([
      { instanceId: "claudeAgent", driver: "claudeAgent", displayName: "Claude Code" },
    ]);
    expect(
      result.rows.map((row) => [row.driver, row.detectedOnHost, row.status, row.isBundled]),
    ).toEqual([
      ["claudeAgent", true, "ready", false],
      ["opencode", true, "signIn", false],
      ["codex", false, "notInstalled", false],
      ["antigravity", false, "notInstalled", false],
      ["cursor", false, "disabled", true],
    ]);
  });

  it("filters out host-unsupported providers via unsupportedProviderDrivers and setup.supportedOnHost", () => {
    const result = buildCodingProviderSetupRows({
      providers: [
        makeProvider({
          driver: "fx",
          installed: false,
          setup: { canAuthenticate: false, canInstall: true, supportedOnHost: false },
        }),
        makeProvider({
          driver: "cursor",
          installed: false,
          enabled: false,
          setup: { canAuthenticate: true, canInstall: false },
        }),
        makeProvider({
          driver: "opencode",
          installed: false,
          setup: { canAuthenticate: false, canInstall: true },
        }),
      ],
      settings: { providerInstances: {}, projectSettingsOverrides: {} },
      serverConfig: makeHostConfig("windows", "arm64", [
        ProviderDriverKind.make("fx"),
        ProviderDriverKind.make("cursor"),
      ]),
    });

    expect(result.rows.some((row) => row.driver === "fx")).toBe(false);
    expect(result.rows.some((row) => row.driver === "cursor")).toBe(false);
    expect(result.rows.some((row) => row.driver === "opencode")).toBe(true);
  });

  it("offers direct install for unconfigured, uninstalled managed providers", () => {
    const result = buildCodingProviderSetupRows({
      providers: [
        makeProvider({
          driver: "antigravity",
          enabled: false,
          installed: false,
          status: "disabled",
          setup: { canInstall: true, canAuthenticate: true },
        }),
      ],
      settings: { providerInstances: {}, projectSettingsOverrides: {} },
    });

    expect(result.rows.find((row) => row.driver === "antigravity")).toMatchObject({
      kind: "managed",
      status: "notInstalled",
    });
  });

  it("uses isBotExecutionProviderReady to exclude devReplay and unauthenticated auth-capable providers", () => {
    const result = buildCodingProviderSetupRows({
      providers: [
        makeProvider({
          driver: "devReplay",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
        }),
        makeProvider({
          driver: "antigravity",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "unknown" },
          setup: { canInstall: true, canAuthenticate: true },
        }),
        makeProvider({
          driver: "codex",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
        }),
      ],
      settings: {
        providerInstances: {
          [ProviderInstanceId.make("antigravity")]: {
            driver: ProviderDriverKind.make("antigravity"),
            enabled: true,
          },
        },
        projectSettingsOverrides: {},
      },
    });

    expect(result.readyProviders).toEqual([
      { instanceId: "codex", driver: "codex", displayName: "Codex" },
    ]);
    expect(result.rows.some((row) => row.driver === "devReplay")).toBe(false);
    expect(result.rows.find((row) => row.driver === "codex")?.status).toBe("ready");
    expect(result.rows.find((row) => row.driver === "antigravity")?.status).toBe("signIn");
  });

  it("resolves reasoning optionDescriptors target for ready providers and honors saved defaultModelSelection", () => {
    const codexProvider = makeProvider({
      driver: "codex",
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      models: [
        {
          slug: "gpt-5.4-codex",
          name: "GPT-5.4 Codex",
          isCustom: false,
          isDefault: true,
          capabilities: {
            optionDescriptors: [
              {
                id: "reasoningEffort",
                type: "select",
                role: "reasoning",
                label: "Reasoning effort",
                currentValue: "medium",
                options: [
                  { id: "low", label: "Low" },
                  { id: "medium", label: "Medium", isDefault: true },
                  { id: "high", label: "High" },
                  { id: "xhigh", label: "Extra High" },
                ],
              },
            ],
          },
        },
      ],
    });
    const { rows } = buildCodingProviderSetupRows({
      providers: [codexProvider],
      settings: { providerInstances: {}, projectSettingsOverrides: {} },
    });
    const codexRow = rows.find((row) => row.driver === "codex")!;
    const target = resolveCodingProviderEffortTarget(codexRow, {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4-codex",
      options: [{ id: "reasoningEffort", value: "high" }],
    });
    expect(target).toMatchObject({
      instanceId: "codex",
      modelSlug: "gpt-5.4-codex",
      modelName: "GPT-5.4 Codex",
      currentOptions: [{ id: "reasoningEffort", value: "high" }],
    });
  });
});
