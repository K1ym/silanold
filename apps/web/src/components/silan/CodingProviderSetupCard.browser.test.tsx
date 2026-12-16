import { RegistryContext } from "@effect/atom-react";
import {
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthTerminalOperateScope,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstallState,
  type ServerProvider,
  type SilanCodingProviderSetupCard,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  providers: null as unknown,
  config: null as unknown,
  discoveries: null as unknown,
  scopes: new Set<string>(),
  installStates: new Map<string, ProviderInstallState | null>(),
  startProviderInstall: vi.fn(),
  cancelProviderInstall: vi.fn(),
  refreshProviders: vi.fn(),
  discoverProviders: vi.fn(),
  updateServerSettings: vi.fn(),
  persistProviderInstance: vi.fn(),
  onReady: vi.fn(),
  onContinue: vi.fn(),
}));

vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  usePersistEnvironmentProviderInstanceMutation: (() => state.persistProviderInstance) as never,
}));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({
    environments: [{ environmentId: "primary", label: "workstation" }],
    isReady: true,
  })) as never,
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: ((_id: unknown, scope: string) => state.scopes.has(scope)) as never,
  readEnvironmentScope: ((_id: unknown, scope: string) => state.scopes.has(scope)) as never,
}));

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((query: unknown) => {
    const key = typeof query === "string" ? query : "";
    return {
      data: state.installStates.get(key) ?? null,
      error: null,
      isPending: false,
      isRefreshing: false,
      refetch: vi.fn(),
    };
  }) as never,
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => state.providers) as never,
      configValueAtom: (() => state.config) as never,
      providerDiscoveriesAtom: (() => state.discoveries) as never,
      providerInstallState: ((target: { input: { instanceId: string } }) =>
        `installState:${target.input.instanceId}`) as never,
      startProviderInstall: "startProviderInstall" as never,
      cancelProviderInstall: "cancelProviderInstall" as never,
      refreshProviders: "refreshProviders" as never,
      discoverProviders: "discoverProviders" as never,
      updateSettings: "updateSettings" as never,
    },
  };
});

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => {
    const key = String(command);
    if (key === "startProviderInstall") return state.startProviderInstall;
    if (key === "cancelProviderInstall") return state.cancelProviderInstall;
    if (key === "refreshProviders") return state.refreshProviders;
    if (key === "discoverProviders") return state.discoverProviders;
    if (key === "updateSettings") return state.updateServerSettings;
    return vi.fn().mockResolvedValue(AsyncResult.success(undefined));
  }) as never,
}));

vi.mock(import("../settings/ProviderCliInstallSection"), () => ({
  ProviderInstallTerminal: ({
    displayName,
    command,
    onCommandFinished,
  }: {
    displayName: string;
    command: string;
    onCommandFinished?: () => void;
  }) => (
    <div data-testid="mock-install-terminal">
      <span>{displayName}</span>
      <code>{command}</code>
      <button type="button" onClick={onCommandFinished}>
        Finish terminal
      </button>
    </div>
  ),
}));

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { CodingProviderSetupCard } from "./CodingProviderSetupCard";

const primaryId = EnvironmentId.make("primary");

function makeProvider(
  driver: "codex" | "antigravity" | "claudeAgent" | "opencode" | "cursor" | "fx",
  overrides: Partial<ServerProvider> = {},
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: false,
    version: null,
    status: "error",
    auth: { status: "unknown" },
    checkedAt: "2026-11-26T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

function setup(options?: {
  providers?: ReadonlyArray<ServerProvider>;
  os?: "linux" | "darwin" | "windows";
  unsupportedProviderDrivers?: ReadonlyArray<ProviderDriverKind>;
  allowTerminal?: boolean;
  installStates?: Record<string, ProviderInstallState | null>;
}) {
  const providers = options?.providers ?? [
    makeProvider("codex", { setup: { canAuthenticate: true, canInstall: true } }),
    makeProvider("antigravity", { setup: { canAuthenticate: true, canInstall: true } }),
    makeProvider("claudeAgent", { setup: { canAuthenticate: false, canInstall: false } }),
  ];
  state.providers = Atom.make<ReadonlyArray<ServerProvider>>(providers).pipe(Atom.keepAlive);
  state.discoveries = Atom.make([]).pipe(Atom.keepAlive);
  state.config = Atom.make({
    cwd: "/home/dev/project",
    environment: {
      environmentId: primaryId,
      platform: { os: options?.os ?? "windows", arch: "x64" },
    },
    ...(options?.unsupportedProviderDrivers
      ? { unsupportedProviderDrivers: options.unsupportedProviderDrivers }
      : {}),
    keybindings: [],
    silanModelSettings: true,
    silanRuns: { modelConfigured: true },
    settings: {
      silanModel: null,
      providerInstances: {},
      projectSettingsOverrides: {},
      dismissedProviderInstances: [],
    },
  }).pipe(Atom.keepAlive);
  state.scopes = new Set<string>([
    AuthOrchestrationReadScope,
    AuthProvidersManageScope,
    ...(options?.allowTerminal === false ? [] : [AuthTerminalOperateScope]),
  ]);
  state.installStates = new Map<string, ProviderInstallState | null>();
  for (const [instanceId, value] of Object.entries(options?.installStates ?? {})) {
    state.installStates.set(`installState:${instanceId}`, value);
  }
  state.startProviderInstall.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.cancelProviderInstall.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.refreshProviders.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.discoverProviders.mockReset().mockResolvedValue(AsyncResult.success({ discoveries: [] }));
  state.updateServerSettings.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.persistProviderInstance.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.onReady.mockReset();
  state.onContinue.mockReset();
}

it("renders chat card with managed install, two-step progress + cancel, terminal install, and only installs on explicit click", async () => {
  setup({
    os: "windows",
    installStates: {
      antigravity: {
        driver: ProviderDriverKind.make("antigravity"),
        phase: "downloading",
        operationId: "op-ag-1",
        downloadedBytes: 64_000_000,
        totalBytes: 100_000_000,
        version: "1.0.0",
        installedVersion: null,
        source: null,
        step: "node",
        stepIndex: 1,
        stepTotal: 2,
        canRemove: false,
        message: null,
      },
    },
  });

  const card: SilanCodingProviderSetupCard = {
    reason: "needsCodingProvider",
    environmentId: primaryId,
    platformOs: "windows",
    requestedBotName: "代码审查助手",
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
  };

  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <CodingProviderSetupCard
        environmentId={primaryId}
        variant="chat"
        card={card}
        onReady={state.onReady}
        onContinue={state.onContinue}
      />
    </RegistryContext.Provider>,
    { router: "/silan" },
  );

  await expect.element(screen.getByText("Set up a coding tool")).toBeInTheDocument();
  await expect.element(screen.getByText("Local user action")).toBeInTheDocument();
  await expect.element(screen.getByText("Codex")).toBeInTheDocument();
  await expect.element(screen.getByText("Antigravity")).toBeInTheDocument();
  await expect.element(screen.getByText("Claude Code")).toBeInTheDocument();
  await expect.element(screen.getByText("64%")).toBeInTheDocument();
  await expect.element(screen.getByText("1. Download Node.js (64 / 100 MB)")).toBeInTheDocument();
  await expect
    .element(screen.getByText(/PS> irm https:\/\/claude\.ai\/install\.ps1/))
    .toBeInTheDocument();

  // Security boundary: installs never run automatically on mount.
  expect(state.startProviderInstall).not.toHaveBeenCalled();
  expect(state.cancelProviderInstall).not.toHaveBeenCalled();
  expect(state.onReady).not.toHaveBeenCalled();

  const codexRow = screen.container.querySelector('[data-silan-provider-row="codex"]');
  const codexInstallBtn = codexRow?.querySelector("button");
  expect(codexInstallBtn?.textContent).toContain("Install");
  await userEvent.click(codexInstallBtn as HTMLElement);
  expect(state.persistProviderInstance).toHaveBeenCalledTimes(1);
  expect(state.startProviderInstall).toHaveBeenCalledWith({
    environmentId: primaryId,
    input: { instanceId: ProviderInstanceId.make("codex") },
  });

  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(state.cancelProviderInstall).toHaveBeenCalledWith({
    environmentId: primaryId,
    input: { instanceId: ProviderInstanceId.make("antigravity"), operationId: "op-ag-1" },
  });

  const claudeRow = screen.container.querySelector('[data-silan-provider-row="claudeAgent"]');
  const claudeInstallBtn = claudeRow?.querySelector("button");
  await userEvent.click(claudeInstallBtn as HTMLElement);
  await expect.element(screen.getByTestId("mock-install-terminal")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Finish terminal" }));
  expect(state.refreshProviders).toHaveBeenCalled();
});

it("renders onboarding variant matching Prototype 06: detected on top, Sign in + Switch, Enable for Cursor, and host OS filtering", async () => {
  setup({
    os: "windows",
    unsupportedProviderDrivers: [ProviderDriverKind.make("fx")],
    providers: [
      makeProvider("claudeAgent", {
        installed: true,
        enabled: true,
        status: "ready",
        auth: { status: "authenticated" },
        version: "1.0.36",
        setup: { canAuthenticate: false, canInstall: true, installSource: "local" },
      }),
      makeProvider("opencode", {
        installed: true,
        enabled: true,
        status: "warning",
        auth: { status: "unauthenticated" },
        version: "0.4.2",
        setup: { canAuthenticate: true, canInstall: true, installSource: "local" },
      }),
      makeProvider("codex", {
        installed: false,
        enabled: true,
        setup: { canAuthenticate: true, canInstall: true },
      }),
      makeProvider("cursor", {
        installed: false,
        enabled: false,
        status: "disabled",
        setup: { canAuthenticate: true, canInstall: false, installSource: "bundled" },
      }),
      makeProvider("fx", {
        installed: false,
        setup: { canAuthenticate: false, canInstall: true, supportedOnHost: false },
      }),
    ],
  });

  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <CodingProviderSetupCard environmentId={primaryId} variant="onboarding" />
    </RegistryContext.Provider>,
    { router: "/welcome" },
  );

  await expect.element(screen.getByText("2 available on this device")).toBeInTheDocument();
  expect(screen.container.querySelector('[data-silan-provider-row="fx"]')).toBeNull();
  const rows = [...screen.container.querySelectorAll("[data-silan-provider-row]")].map((el) =>
    el.getAttribute("data-silan-provider-row"),
  );
  expect(rows.slice(0, 2)).toEqual(["claudeAgent", "opencode"]);
  await expect.element(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Enable" })).toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Add more providers" }))
    .toBeInTheDocument();
});

it("falls back to copy-command + Check again when terminal scope is unavailable", async () => {
  setup({ os: "darwin", allowTerminal: false });

  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <CodingProviderSetupCard environmentId={primaryId} variant="chat" onReady={state.onReady} />
    </RegistryContext.Provider>,
    { router: "/silan" },
  );

  await expect
    .element(screen.getByText(/curl -fsSL https:\/\/claude\.ai\/install\.sh/))
    .toBeInTheDocument();

  const claudeRow = screen.container.querySelector('[data-silan-provider-row="claudeAgent"]');
  expect(claudeRow).not.toBeNull();
  const recheckInRow = claudeRow?.querySelector("button");
  expect(recheckInRow?.textContent).toContain("Check again");
  await userEvent.click(recheckInRow as HTMLElement);
  expect(state.refreshProviders).toHaveBeenCalled();
});

it("renders modal variant and transitions to ready + invokes onReady and onContinue when a provider becomes ready", async () => {
  const providersAtom = Atom.make<ReadonlyArray<ServerProvider>>([
    makeProvider("codex", { setup: { canAuthenticate: true, canInstall: true } }),
    makeProvider("antigravity", { setup: { canAuthenticate: true, canInstall: true } }),
    makeProvider("claudeAgent", { setup: { canAuthenticate: false, canInstall: false } }),
  ]).pipe(Atom.keepAlive);

  setup({ os: "linux" });
  state.providers = providersAtom;

  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <CodingProviderSetupCard
        environmentId={primaryId}
        variant="modal"
        botName="代码审查助手"
        onReady={state.onReady}
        onContinue={state.onContinue}
      />
    </RegistryContext.Provider>,
    { router: "/silan" },
  );

  await expect
    .element(screen.getByText("A coding tool is needed to run this Bot"))
    .toBeInTheDocument();
  await expect
    .element(screen.getByRole("link", { name: /Go to Settings → Coding providers/ }))
    .toBeInTheDocument();
  expect(state.onReady).not.toHaveBeenCalled();

  appAtomRegistry.set(providersAtom, [
    makeProvider("codex", {
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      version: "0.49.0",
    }),
    makeProvider("antigravity"),
    makeProvider("claudeAgent"),
  ]);

  await expect.element(screen.getByText("Coding tool ready")).toBeInTheDocument();
  expect(state.onReady).toHaveBeenCalledTimes(1);
  expect(state.onReady).toHaveBeenCalledWith([
    expect.objectContaining({
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex",
    }),
  ]);

  await userEvent.click(screen.getByRole("button", { name: /Continue creating “代码审查助手”/ }));
  expect(state.onContinue).toHaveBeenCalledTimes(1);
});

it("renders 4px continuous linear thinking gauges for ready providers with optionDescriptors and persists selected tier", async () => {
  setup({
    os: "linux",
    providers: [
      makeProvider("codex", {
        installed: true,
        enabled: true,
        status: "ready",
        auth: { status: "authenticated" },
        version: "0.52.0",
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
      }),
    ],
  });

  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <CodingProviderSetupCard environmentId={primaryId} variant="onboarding" />
    </RegistryContext.Provider>,
    { router: "/welcome" },
  );

  await expect.element(screen.getByTestId("effort-gauge-pace")).toHaveTextContent("Balanced");
  await expect.element(screen.getByText("72 / 100")).not.toBeInTheDocument();
  const tierGroup = screen.getByRole("radiogroup", { name: "GPT-5.4 Codex thinking tier" });
  await userEvent.click(tierGroup.getByRole("radio", { name: "Max" }));

  expect(state.updateServerSettings).toHaveBeenCalledWith({
    environmentId: primaryId,
    input: {
      patch: {
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4-codex",
          options: [{ id: "reasoningEffort", value: "xhigh" }],
        },
      },
    },
  });
});
