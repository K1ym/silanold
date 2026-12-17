import { RegistryContext } from "@effect/atom-react";
import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { finishRunningAnimations } from "../../../test/popup";
import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  providers: null as unknown,
  config: null as unknown,
  discoveries: null as unknown,
  canSaveModel: null as unknown,
  canTestModel: null as unknown,
  onboardingCompletedAt: null as string | null,
  refreshProviders: vi.fn(),
  updateSilanModel: vi.fn(),
  listSilanModels: vi.fn(),
  completeOnboarding: vi.fn(),
  persistClientSettingsUpdate: vi.fn(),
  onDone: vi.fn(),
  onExit: vi.fn(),
}));

vi.mock(import("../../onboarding/firstRun"), async (original) => ({
  ...(await original()),
  completeOnboarding: state.completeOnboarding,
}));

vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useClientSettings: ((selector: (value: { onboardingCompletedAt: string | null }) => unknown) =>
    selector({ onboardingCompletedAt: state.onboardingCompletedAt })) as never,
  persistClientSettingsUpdate: state.persistClientSettingsUpdate as never,
  usePersistEnvironmentProviderInstanceMutation: (() =>
    vi.fn().mockResolvedValue(AsyncResult.success(undefined))) as never,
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
  useEnvironmentScope: ((_id: unknown, scope: string) =>
    scope === AuthProvidersManageScope || scope === AuthSettingsWriteScope) as never,
  readEnvironmentScope: (() => true) as never,
}));

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: null,
    error: null,
    isPending: false,
    isRefreshing: false,
    refetch: vi.fn(),
  })) as never,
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
      providerInstallState: (() => "providerInstallState") as never,
      discoverProviders: "discoverProviders" as never,
      refreshProviders: "refreshProviders" as never,
      updateSilanModelSettings: Object.assign("updateSilanModel", {
        permissionAtom: () => state.canSaveModel,
      }) as never,
      listSilanModels: Object.assign("listSilanModels", {
        permissionAtom: () => state.canTestModel,
      }) as never,
    },
  };
});

vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  runAtomCommand: ((_registry: unknown, command: unknown, payload: unknown) => {
    if (String(command).startsWith("listSilanModels")) {
      return state.listSilanModels(payload);
    }
    return Promise.resolve(AsyncResult.success(undefined));
  }) as never,
}));

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => {
    const key = String(command);
    if (key.startsWith("refreshProviders")) return state.refreshProviders;
    if (key.startsWith("updateSilanModel")) return state.updateSilanModel;
    return vi.fn().mockResolvedValue(AsyncResult.success(undefined));
  }) as never,
}));

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { SilanOnboardingPage } from "./SilanOnboardingPage";

const primaryId = EnvironmentId.make("primary");

function fakeSecret(prefix: string, body: string): string {
  return [prefix, body].join("");
}

const ANTHROPIC_KEY = fakeSecret("sk-ant-", "secret-9999");
const LEAK_KEY = fakeSecret("sk-leak-", "token-42");

const readyCodex: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "0.49.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-24T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

function setup() {
  state.onboardingCompletedAt = null;
  state.providers = Atom.make<ReadonlyArray<ServerProvider>>([readyCodex]).pipe(Atom.keepAlive);
  state.discoveries = Atom.make([]).pipe(Atom.keepAlive);
  state.config = Atom.make({
    cwd: "/home/dev/project",
    environment: { environmentId: primaryId, platform: { os: "linux", arch: "x64" } },
    keybindings: [],
    silanModelSettings: true,
    silanRuns: { modelConfigured: false },
    settings: {
      silanModel: null,
      providerInstances: {},
      projectSettingsOverrides: {},
      dismissedProviderInstances: [],
    },
  }).pipe(Atom.keepAlive);
  state.canSaveModel = Atom.make(true).pipe(Atom.keepAlive);
  state.canTestModel = Atom.make(true).pipe(Atom.keepAlive);
  state.refreshProviders.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.updateSilanModel.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.listSilanModels.mockReset().mockResolvedValue(
    AsyncResult.success({
      models: [
        { id: "claude-sonnet-5-5", name: "claude-sonnet-5-5" },
        { id: "claude-haiku-5-5", name: "claude-haiku-5-5" },
      ],
    }),
  );
  state.completeOnboarding.mockReset().mockResolvedValue(undefined);
  state.persistClientSettingsUpdate.mockReset().mockResolvedValue(undefined);
  state.onDone.mockReset();
  state.onExit.mockReset();
}

async function mountOnboarding(
  initialStep: "cover" | "setup" = "cover",
  options?: { readonly returnTo?: string },
) {
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <SilanOnboardingPage
        environmentId={primaryId}
        initialStep={initialStep}
        returnTo={options?.returnTo}
        onDone={state.onDone}
        onExit={state.onExit}
      />
    </RegistryContext.Provider>,
    { router: "/welcome" },
  );
}

async function connectAnthropicInSetup(screen: Awaited<ReturnType<typeof render>>, apiKey: string) {
  finishRunningAnimations(screen.container);
  const anthropicButton = screen.getByRole("button", { name: "Anthropic" });
  const apiKeyInput = screen.getByLabelText("API key");
  const connectButton = screen.getByRole("button", { name: "Connect & fetch models" });

  await userEvent.click(anthropicButton);
  await expect.element(anthropicButton).toHaveAttribute("aria-pressed", "true");
  await userEvent.fill(apiKeyInput, apiKey);
  await expect.element(apiKeyInput).toHaveValue(apiKey);
  await expect.element(screen.getByRole("button", { name: "Enter chat" })).toBeEnabled();
  await expect.element(connectButton).toBeEnabled();
  await userEvent.click(connectButton);
}

it("walks from cover to setup, enforces initial state, and connects & auto-saves default model", async () => {
  setup();
  await using screen = await mountOnboarding("cover");

  await expect.element(screen.getByText("For now, that's your name")).toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Back to Settings" }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Sign in or connect a device" }))
    .toBeInTheDocument();
  expect(screen.container.textContent).not.toContain("Works locally without signing in.");
  await userEvent.click(screen.getByRole("button", { name: "Get started" }));

  await expect
    .element(screen.getByRole("heading", { name: "Set up Silan model" }))
    .toBeInTheDocument();
  expect(screen.container.textContent).not.toContain("Coding providers");
  expect(screen.container.textContent).toContain("Current device connected");
  expect(screen.container.textContent).toContain("API keys are stored on the connected device.");
  await expect.element(screen.getByRole("button", { name: "Explore first" })).toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Enter chat" })).toBeDisabled();
  await expect.element(screen.getByText("Enter a key to continue")).toBeInTheDocument();
  await expect.element(screen.getByLabelText("API key")).toHaveFocus();

  // Detected coding CLIs are shown unfolded up front rather than buried under a collapsed disclosure.
  await expect
    .element(screen.getByRole("button", { name: "Hide tools" }))
    .toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText("Codex")).toBeInTheDocument();

  await connectAnthropicInSetup(screen, ANTHROPIC_KEY);
  await vi.waitFor(() => expect(state.listSilanModels).toHaveBeenCalledOnce());
  // Connecting automatically picks the default model and auto-saves immediately.
  await vi.waitFor(() => expect(state.updateSilanModel).toHaveBeenCalledOnce());
  expect(state.updateSilanModel).toHaveBeenCalledWith({
    environmentId: primaryId,
    input: {
      model: {
        protocol: "anthropicMessages",
        baseUrl: "https://api.anthropic.com/v1",
        model: "claude-sonnet-5-5",
        apiKey: ANTHROPIC_KEY,
      },
    },
  });
  await expect.element(screen.getByText(/Connected ·/)).toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Edit connection or import more models" }))
    .toBeEnabled();
});

it("expands Layer 2 to import more models, tests connection, and finishes on Enter chat", async () => {
  setup();
  await using screen = await mountOnboarding("setup");

  await connectAnthropicInSetup(screen, ANTHROPIC_KEY);
  await vi.waitFor(() => expect(state.listSilanModels).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(state.updateSilanModel).toHaveBeenCalledOnce());
  await expect.element(screen.getByText(/Connected ·/)).toBeInTheDocument();

  // Wait for auto-save to finish (`Enter chat` replaces `Saving…`) before expanding Layer 2.
  const enterChatButton = screen.getByRole("button", { name: "Enter chat" });
  await expect.element(enterChatButton).toBeEnabled();
  const editButton = screen.getByRole("button", { name: "Edit connection or import more models" });
  await expect.element(editButton).toBeEnabled();
  await userEvent.click(editButton);
  const haikuCheckbox = screen.getByRole("checkbox", { name: "claude-haiku-5-5" });
  await expect.element(haikuCheckbox).toBeEnabled();
  await userEvent.click(haikuCheckbox);
  await expect.element(haikuCheckbox).toHaveAttribute("aria-checked", "true");
  await expect.element(screen.getByText("(2 imported)")).toBeInTheDocument();
  await expect.element(screen.getByText(/Connected ·/)).not.toBeInTheDocument();

  const testButton = screen.getByRole("button", { name: "Test connection" });
  await expect.element(testButton).toBeEnabled();
  await userEvent.click(testButton);
  await vi.waitFor(() => expect(state.listSilanModels).toHaveBeenCalledTimes(2));
  await expect.element(screen.getByText(/Connected ·/)).toBeInTheDocument();
  await expect.element(testButton).toBeEnabled();
  expect(state.listSilanModels).toHaveBeenLastCalledWith(
    expect.objectContaining({
      environmentId: primaryId,
      input: {
        protocol: "anthropicMessages",
        baseUrl: "https://api.anthropic.com/v1",
        apiKey: ANTHROPIC_KEY,
        testModel: "claude-sonnet-5-5",
      },
    }),
  );

  await expect.element(enterChatButton).toBeEnabled();
  await userEvent.click(enterChatButton);
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.updateSilanModel).toHaveBeenLastCalledWith({
    environmentId: primaryId,
    input: {
      model: {
        protocol: "anthropicMessages",
        baseUrl: "https://api.anthropic.com/v1",
        model: "claude-sonnet-5-5",
        models: ["claude-sonnet-5-5", "claude-haiku-5-5"],
        apiKey: ANTHROPIC_KEY,
      },
    },
  });
  expect(state.completeOnboarding).toHaveBeenCalledOnce();
});

it("redacts echoed secrets on failed model fetch, offers manual fallback, and preserves Browse first exit door", async () => {
  setup();
  state.listSilanModels.mockResolvedValueOnce(
    AsyncResult.fail(new Error(`401 Invalid key ${LEAK_KEY}`)),
  );
  await using screen = await mountOnboarding("setup");

  await connectAnthropicInSetup(screen, LEAK_KEY);

  await expect
    .element(screen.getByText("The service rejected this API key. Check the key and try again."))
    .toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Verify & use" })).toBeInTheDocument();
  expect(screen.container.textContent).not.toContain(LEAK_KEY);

  // Expand Base URL, enter an invalid URL, verify primary CTA stays disabled, and verify "Browse first" exits cleanly.
  const changeUrlButton = screen.getByRole("button", { name: "Change URL ▸" });
  await expect.element(changeUrlButton).toBeEnabled();
  await userEvent.click(changeUrlButton);
  const urlInput = screen.getByLabelText("Base URL");
  await expect.element(urlInput).toBeEnabled();
  await userEvent.fill(urlInput, "not-a-valid-url");
  await expect.element(urlInput).toHaveValue("not-a-valid-url");
  await expect.element(screen.getByRole("button", { name: "Enter chat" })).toBeDisabled();
  await expect.element(screen.getByText("Enter an HTTP or HTTPS base URL.")).toBeInTheDocument();

  const browseFirstButton = screen.getByRole("button", { name: "Explore first" });
  await expect.element(browseFirstButton).toBeEnabled();
  await userEvent.click(browseFirstButton);
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.updateSilanModel).not.toHaveBeenCalled();
  expect(state.completeOnboarding).toHaveBeenCalledOnce();
});

it("keeps fetched models and Layer 2 open when auto-save updates serverConfig.settings.silanModel", async () => {
  setup();
  const configAtom = state.config as Atom.Writable<Record<string, unknown>>;
  state.updateSilanModel.mockImplementation(
    async ({ input }: { input: { model: Record<string, unknown> | null } }) => {
      const current = appAtomRegistry.get(configAtom);
      const currentSettings = (current.settings ?? {}) as Record<string, unknown>;
      appAtomRegistry.set(configAtom, {
        ...current,
        silanRuns: { modelConfigured: input.model !== null },
        settings: {
          ...currentSettings,
          silanModel:
            input.model === null
              ? null
              : {
                  ...input.model,
                  apiKey: "••••",
                },
        },
      });
      return AsyncResult.success(undefined);
    },
  );

  await using screen = await mountOnboarding("setup");

  await connectAnthropicInSetup(screen, ANTHROPIC_KEY);

  await vi.waitFor(() => expect(state.updateSilanModel).toHaveBeenCalledOnce());
  await expect.element(screen.getByText(/Connected ·/)).toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Enter chat" })).toBeEnabled();

  const editButton = screen.getByRole("button", { name: "Edit connection or import more models" });
  await expect.element(editButton).toBeEnabled();
  await userEvent.click(editButton);
  const haikuCheckbox = screen.getByRole("checkbox", { name: "claude-haiku-5-5" });
  await expect.element(haikuCheckbox).toBeInTheDocument();

  // Refreshing the list triggers another auto-save; Layer 2 must remain open with the fetched list intact.
  const refreshButton = screen.getByRole("button", { name: "Refresh list" });
  await expect.element(refreshButton).toBeEnabled();
  await userEvent.click(refreshButton);
  await vi.waitFor(() => expect(state.updateSilanModel).toHaveBeenCalledTimes(2));
  await expect
    .element(screen.getByRole("button", { name: "Hide connection & model list" }))
    .toBeInTheDocument();
  await expect.element(haikuCheckbox).toBeEnabled();

  await userEvent.click(haikuCheckbox);
  await expect.element(screen.getByText("(2 imported)")).toBeInTheDocument();
});

it("shows Back to Settings on a configured cover reopened from Settings and returns there via click or Escape", async () => {
  setup();
  state.onboardingCompletedAt = "2026-11-24T00:00:00.000Z";
  await using screen = await mountOnboarding("cover", {
    returnTo: "/settings/about?machine=remote-1",
  });

  const backButton = screen.getByRole("button", { name: "Back to Settings" });
  await expect.element(backButton).toBeVisible();
  await userEvent.click(backButton);
  await vi.waitFor(() =>
    expect(state.onExit).toHaveBeenCalledWith("/settings/about?machine=remote-1"),
  );
  expect(state.onDone).not.toHaveBeenCalled();

  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(state.onExit).toHaveBeenCalledTimes(2));
  expect(state.onExit).toHaveBeenLastCalledWith("/settings/about?machine=remote-1");

  // Setup step also exposes Back to Settings and returns to Settings on Browse first.
  await userEvent.click(screen.getByRole("button", { name: "Get started" }));
  await expect
    .element(screen.getByRole("heading", { name: "Set up Silan model" }))
    .toBeInTheDocument();
  finishRunningAnimations(screen.container);
  const setupBackButton = screen.getByRole("button", { name: "Back to Settings" });
  await expect.element(setupBackButton).toBeVisible();
  await userEvent.click(setupBackButton);
  await vi.waitFor(() => expect(state.onExit).toHaveBeenCalledTimes(3));
  expect(state.onExit).toHaveBeenLastCalledWith("/settings/about?machine=remote-1");

  const browseFirstButton = screen.getByRole("button", { name: "Explore first" });
  await expect.element(browseFirstButton).toBeEnabled();
  await userEvent.click(browseFirstButton);
  await vi.waitFor(() => expect(state.onExit).toHaveBeenCalledTimes(4));
  expect(state.onExit).toHaveBeenLastCalledWith("/settings/about?machine=remote-1");
  expect(state.onDone).not.toHaveBeenCalled();

  // Wait for completeAndExit() to release saving/finishingRef before choosing Ollama and finishing.
  const ollamaButton = screen.getByRole("button", { name: "Ollama" });
  await expect.element(ollamaButton).toBeEnabled();
  await userEvent.click(ollamaButton);
  await expect.element(ollamaButton).toHaveAttribute("aria-pressed", "true");
  const enterChatButton = screen.getByRole("button", { name: "Enter chat" });
  await expect.element(enterChatButton).toBeEnabled();
  await userEvent.click(enterChatButton);
  await vi.waitFor(() => expect(state.onExit).toHaveBeenCalledTimes(5));
  expect(state.onExit).toHaveBeenLastCalledWith("/settings/about?machine=remote-1");
  expect(state.onDone).not.toHaveBeenCalled();
});

it("does not preventDefault Escape on first-run onboarding when escape exit is unavailable", async () => {
  setup();
  await using _screen = await mountOnboarding("cover");

  const escapeEvent = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
  window.dispatchEvent(escapeEvent);
  expect(escapeEvent.defaultPrevented).toBe(false);
  expect(state.onExit).not.toHaveBeenCalled();
  expect(state.onDone).not.toHaveBeenCalled();
});
