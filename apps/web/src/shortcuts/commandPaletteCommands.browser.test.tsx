import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  compileResolvedKeybindingsConfig,
  DEFAULT_RESOLVED_KEYBINDINGS,
} from "@t3tools/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import {
  dispatchCommandPalette,
  useCommandPaletteMount,
  useCommandPaletteStore,
} from "../commandPaletteStore";
import { rememberSilanRouteSelection } from "../silan/shell/silanShellState";
import type { ThreadRouteTarget } from "../threadRoutes";
import { installCommandPaletteCommands } from "./commandPaletteCommands";

const silanMockState = vi.hoisted(() => ({
  readyEnvironmentId: null as EnvironmentId | null,
  returnThreadTarget: null as ThreadRouteTarget | null,
}));

vi.mock("../components/sidebar/mainAppLocation", async (original) => {
  const actual = await original<typeof import("../components/sidebar/mainAppLocation")>();
  return {
    ...actual,
    getAppModalReturnThreadTarget: () => silanMockState.returnThreadTarget,
  };
});

vi.mock("../silan/shell/silanShellState", async (original) => {
  const actual = await original<typeof import("../silan/shell/silanShellState")>();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    silanEnvironmentSelectionAtom: (explicitEnvironmentId: EnvironmentId | undefined) =>
      silanMockState.readyEnvironmentId === null
        ? actual.silanEnvironmentSelectionAtom(explicitEnvironmentId)
        : Atom.make({
            status: "ready" as const,
            environmentId: explicitEnvironmentId ?? silanMockState.readyEnvironmentId,
            modelConfigured: true,
          }),
  };
});

vi.mock("../state/silan", async (original) => {
  const actual = await original<typeof import("../state/silan")>();
  const { Atom } = await import("effect/reactivity");
  const trueAtom = Atom.make(true);
  return {
    ...actual,
    silan: {
      ...actual.silan,
      workCapability: (envId: EnvironmentId) =>
        silanMockState.readyEnvironmentId === null ? actual.silan.workCapability(envId) : trueAtom,
    },
  };
});

const keybindings = compileResolvedKeybindingsConfig([
  { key: "mod+k", command: "commandPalette.toggle" },
]);

function MountedPalette() {
  useCommandPaletteMount();
  return null;
}

function setup() {
  silanMockState.readyEnvironmentId = null;
  silanMockState.returnThreadTarget = null;
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
}

describe("command palette shortcuts", () => {
  it("stay inert on routes without the palette", async () => {
    setup();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(null, { router: "/pair" });
    using commands = new DisposableStack();
    commands.defer(
      installCommandPaletteCommands(screen.router!, { keybindings: () => keybindings }),
    );

    await userEvent.keyboard("{Control>}k{/Control}");

    expect(useCommandPaletteStore.getState().open).toBe(false);
  });

  it("open the palette while it is mounted, and it closes when it unmounts", async () => {
    setup();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(<MountedPalette />, { router: "/" });
    using commands = new DisposableStack();
    commands.defer(
      installCommandPaletteCommands(screen.router!, { keybindings: () => keybindings }),
    );

    await userEvent.keyboard("{Control>}k{/Control}");
    expect(useCommandPaletteStore.getState().open).toBe(true);

    await screen.rerender(<div />);
    expect(useCommandPaletteStore.getState().open).toBe(false);
  });

  it("keep a child search open on a composing Escape", async () => {
    setup();
    await using screen = await render(
      <>
        <MountedPalette />
        <input aria-label="Search files" />
      </>,
      { router: "/" },
    );
    using commands = new DisposableStack();
    commands.defer(
      installCommandPaletteCommands(screen.router!, { keybindings: () => keybindings }),
    );
    dispatchCommandPalette({ _tag: "ToggleMode", mode: "files" });
    const input = page.getByRole("textbox", { name: "Search files" });
    await input.fill("にほん");

    for (const composition of [
      { key: "Escape", isComposing: true, keyCode: 27 },
      { key: "Escape", isComposing: false, keyCode: 229 },
    ]) {
      const event = new KeyboardEvent("keydown", {
        ...composition,
        bubbles: true,
        cancelable: true,
      });
      input.element().dispatchEvent(event);
      expect(event.defaultPrevented, JSON.stringify(composition)).toBe(false);
      expect(useCommandPaletteStore.getState()).toMatchObject({ open: true, mode: "files" });
      await expect.element(input).toHaveValue("にほん");
      await expect.element(input).toHaveFocus();
    }

    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      keyCode: 27,
      bubbles: true,
      cancelable: true,
    });
    input.element().dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
  });

  it("routes Mod+N to a new Silan topic and disables Mod+P / Mod+Shift+F outside thread routes", async () => {
    setup();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(
      <>
        <MountedPalette />
        <textarea data-silan-composer-input="" aria-label="Silan composer" />
      </>,
      { router: "/?environmentId=remote-1&conversationId=conv-1" },
    );
    using commands = new DisposableStack();
    commands.defer(
      installCommandPaletteCommands(screen.router!, {
        keybindings: () => DEFAULT_RESOLVED_KEYBINDINGS,
      }),
    );

    await userEvent.keyboard("{Control>}p{/Control}");
    expect(useCommandPaletteStore.getState().open).toBe(false);

    await userEvent.keyboard("{Control>}{Shift>}f{/Shift}{/Control}");
    expect(useCommandPaletteStore.getState().open).toBe(false);

    await userEvent.keyboard("{Control>}n{/Control}");
    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe("/");
      expect(screen.router?.state.location.search).toEqual({ environmentId: "remote-1" });
    });
    await expect.element(page.getByRole("textbox", { name: "Silan composer" })).toHaveFocus();
  });

  it.each([
    {
      label: "settings opened over a thread",
      path: "/settings/appearance",
      returnThread: {
        kind: "server" as const,
        threadRef: {
          environmentId: EnvironmentId.make("local"),
          threadId: ThreadId.make("thread-1"),
        },
      },
    },
  ])(
    "keeps Mod+P and Mod+Shift+F active and does not route Mod+N to Silan on $label",
    async ({ path, returnThread }) => {
      setup();
      silanMockState.returnThreadTarget = returnThread;
      using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
      await using screen = await render(<MountedPalette />, { router: path });
      using commands = new DisposableStack();
      commands.defer(
        installCommandPaletteCommands(screen.router!, {
          keybindings: () => DEFAULT_RESOLVED_KEYBINDINGS,
        }),
      );

      await userEvent.keyboard("{Control>}p{/Control}");
      expect(useCommandPaletteStore.getState()).toMatchObject({ open: true, mode: "files" });

      await userEvent.keyboard("{Control>}{Shift>}f{/Shift}{/Control}");
      expect(useCommandPaletteStore.getState()).toMatchObject({ open: true, mode: "content" });

      await userEvent.keyboard("{Control>}n{/Control}");
      expect(screen.router?.state.location.pathname).toBe(path);
    },
  );

  it("toggles /inbox on Mod+Shift+I from Notes and Settings without SilanSidebarHeader mounted", async () => {
    setup();
    const remoteId = EnvironmentId.make("remote-1");
    silanMockState.readyEnvironmentId = remoteId;
    rememberSilanRouteSelection({
      explicitEnvironmentId: remoteId,
      resolvedEnvironmentId: remoteId,
      conversationId: undefined,
    });
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(<MountedPalette />, {
      router: "/notes?environmentId=remote-1",
    });
    using commands = new DisposableStack();
    commands.defer(
      installCommandPaletteCommands(screen.router!, {
        keybindings: () => DEFAULT_RESOLVED_KEYBINDINGS,
      }),
    );

    await userEvent.keyboard("{Control>}{Shift>}i{/Shift}{/Control}");
    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe("/inbox");
      expect(screen.router?.state.location.search).toEqual({ environmentId: "remote-1" });
    });

    await userEvent.keyboard("{Control>}{Shift>}i{/Shift}{/Control}");
    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe("/");
      expect(screen.router?.state.location.search).toEqual({ environmentId: "remote-1" });
    });

    await screen.router!.navigate({ to: "/settings/appearance" });
    await userEvent.keyboard("{Control>}{Shift>}i{/Shift}{/Control}");
    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe("/inbox");
      expect(screen.router?.state.location.search).toEqual({ environmentId: "remote-1" });
    });
  });
});

describe("openCommandPalette", () => {
  it("drops a request made while no palette is mounted", async () => {
    setup();
    await using screen = await render(null, { router: "/pair" });

    openCommandPalette({ open: "new-thread-in" });
    await screen.rerender(<MountedPalette />);
    expect(useCommandPaletteStore.getState()).toMatchObject({ open: false, openIntent: null });

    openCommandPalette({ open: "new-thread-in" });
    expect(useCommandPaletteStore.getState()).toMatchObject({
      open: true,
      openIntent: { kind: "new-thread-in" },
    });
  });
});
