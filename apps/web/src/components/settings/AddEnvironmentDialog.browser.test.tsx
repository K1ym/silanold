import { Atom, AsyncResult } from "effect/reactivity";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { useState } from "react";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";

const mocks = vi.hoisted(() => ({
  connectSshEnvironment: vi.fn<() => Promise<AtomCommandResult<void, Error>>>(async () =>
    AsyncResult.success(undefined),
  ),
  refresh: () => {},
  hasCloudPublicConfig: false,
  clerkLoadFailed: false,
  openAuthPrompt: vi.fn(),
}));

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => command) as never,
}));
vi.mock(import("~/connection/onboarding"), async (original) => ({
  ...(await original()),
  connectSshEnvironment: mocks.connectSshEnvironment as never,
}));
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: [],
    isPending: false,
    error: null,
    refresh: mocks.refresh,
  })) as never,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useRelayEnvironmentDiscovery: (() => ({ environments: new Map() })) as never,
  usePrimaryEnvironmentId: () => null,
}));
vi.mock(import("~/state/server"), async (original) => ({
  ...(await original()),
  primaryServerKeybindingsAtom: Atom.make([]) as never,
}));
vi.mock(import("~/cloud/publicConfig"), async (original) => ({
  ...(await original()),
  hasCloudPublicConfig: () => mocks.hasCloudPublicConfig,
}));
vi.mock(import("@clerk/react"), async (original) => ({
  ...(await original()),
  useAuth: (() => ({ isLoaded: true, isSignedIn: false })) as never,
}));
vi.mock(import("../clerk/clerkLoadFailure"), async (original) => ({
  ...(await original()),
  useClerkLoadFailed: () => mocks.clerkLoadFailed,
}));
vi.mock(import("../clerk/useT3ConnectAuthPrompt"), () => ({
  useT3ConnectAuthPrompt: () => ({
    openAuthPrompt: mocks.openAuthPrompt,
  }),
}));

import { AddEnvironmentDialog } from "./AddEnvironmentDialog";

function Owner() {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <AppAtomRegistryProvider>
      <AddEnvironmentDialog
        open={open}
        routeTarget={null}
        error={error}
        savedEnvironments={[]}
        onOpenChange={setOpen}
        onErrorChange={setError}
      />
    </AppAtomRegistryProvider>
  );
}

function setup(options?: { hasCloudPublicConfig?: boolean; clerkLoadFailed?: boolean }) {
  mocks.connectSshEnvironment.mockClear();
  mocks.openAuthPrompt.mockClear();
  mocks.hasCloudPublicConfig = options?.hasCloudPublicConfig ?? false;
  mocks.clerkLoadFailed = options?.clerkLoadFailed ?? false;
  return stubGlobal("desktopBridge", {});
}

describe("AddEnvironmentDialog", () => {
  it("hides SSH mode in Silan 1 and resets manual pairing fields on dismiss", async () => {
    using _bridge = setup({ hasCloudPublicConfig: false });
    await using _screen = await render(<Owner />);

    await userEvent.click(page.getByRole("button", { name: "Connect computer" }));
    await expect.element(page.getByText("Connect your other computers")).toBeVisible();
    await expect
      .element(
        page.getByText(
          "Sign in with the same account to reconnect across desktop, web, and mobile, or connect directly with a pairing code.",
        ),
      )
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: /^SSH/ })).not.toBeInTheDocument();

    const hostInput = page.getByLabelText("Computer address or pairing link");
    const codeInput = page.getByLabelText("6-digit pairing code");
    await userEvent.fill(hostInput, "devbox.example.com");
    await userEvent.fill(codeInput, "PAIRCODE");
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    await userEvent.click(page.getByRole("button", { name: "Connect computer" }));
    await expect.element(page.getByLabelText("Computer address or pairing link")).toHaveValue("");
    await expect.element(page.getByLabelText("6-digit pairing code")).toHaveValue("");
    expect(mocks.connectSshEnvironment).not.toHaveBeenCalled();
  });

  it("puts single-step sign-in on the primary path and collapses manual pairing by default", async () => {
    using _bridge = setup({ hasCloudPublicConfig: true });
    await using _screen = await render(<Owner />);

    await userEvent.click(page.getByRole("button", { name: "Connect computer" }));
    await expect.element(page.getByText("Sign in to connect your other computers")).toBeVisible();
    const signInButton = page.getByRole("button", { name: "Sign in to Silan account" });
    await expect.element(signInButton).toBeVisible();
    await expect.element(page.getByLabelText("Email address")).not.toBeInTheDocument();
    const disclosure = page.getByRole("button", {
      name: /Other ways to connect/,
    });
    await expect.element(disclosure).toHaveAttribute("aria-expanded", "false");
    await expect
      .element(page.getByLabelText("Computer address or pairing link"))
      .not.toBeInTheDocument();

    await userEvent.click(disclosure);
    await expect.element(disclosure).toHaveAttribute("aria-expanded", "true");
    await expect.element(page.getByLabelText("Computer address or pairing link")).toBeVisible();

    await userEvent.click(signInButton);
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(mocks.openAuthPrompt).toHaveBeenCalledTimes(1);
  });

  it("shows the sign-in service unreachable card and expands manual pairing on fallback", async () => {
    using _bridge = setup({ hasCloudPublicConfig: true, clerkLoadFailed: true });
    await using _screen = await render(<Owner />);

    await userEvent.click(page.getByRole("button", { name: "Connect computer" }));
    await expect.element(page.getByText("Can't reach sign-in service")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Use pairing code" }));
    await expect.element(page.getByLabelText("Computer address or pairing link")).toBeVisible();
  });
});
