import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";

vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+b", command: "sidebar.toggle", when: "!terminalFocus" },
  ]);
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(keybindings) };
});
// The thread list needs live environments; the shortcut lives in the shell around it.
vi.mock(import("./Sidebar"), () => ({ default: (() => null) as never }));

import { AppSidebarLayout } from "./AppSidebarLayout";
import { silanAppShell } from "../silan/shell/SilanShell";

describe("sidebar toggle shortcut", () => {
  it("leaves the key to a focused terminal when its rule excludes terminalFocus", async () => {
    await page.viewport(1280, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(
      <AppSidebarLayout>
        <div data-terminal-owner="drawer">
          <textarea aria-label="Terminal input" />
        </div>
        <button type="button">Outside</button>
      </AppSidebarLayout>,
    );
    const wrapper = screen.container.querySelector('[data-slot="sidebar-wrapper"]')!;

    await userEvent.click(screen.getByRole("textbox", { name: "Terminal input" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    expect(wrapper.getAttribute("data-sidebar-state")).toBe("expanded");

    await userEvent.click(screen.getByRole("button", { name: "Outside" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    await vi.waitFor(() => expect(wrapper.getAttribute("data-sidebar-state")).toBe("collapsed"));
  });
});

describe("Silan shell", () => {
  it("uses a single Notion-style sidebar when expanded and swaps to the compact rail when collapsed", async () => {
    await page.viewport(1280, 800);
    await using screen = await render(
      <AppSidebarLayout shell={silanAppShell}>
        <main />
      </AppSidebarLayout>,
      { router: "/notes" },
    );
    const wrapper = screen.container.querySelector('[data-slot="sidebar-wrapper"]')!;

    // The open state persists across tests, so assert each flip rather than assuming a start state.
    for (const _ of [0, 1]) {
      const wasCollapsed = wrapper.getAttribute("data-sidebar-state") === "collapsed";
      if (wasCollapsed) {
        const rail = screen.getByRole("navigation", { name: "Navigation" });
        await userEvent.click(rail.getByRole("button", { name: "Toggle main sidebar" }));
      } else {
        const sidebar = screen.getByRole("navigation", { name: "Silan" });
        await expect
          .element(sidebar.getByRole("button", { name: "Notes" }))
          .toHaveAttribute("aria-current", "page");
        expect(screen.container.querySelector("[data-silan-rail]")).toBeNull();
        await userEvent.click(sidebar.getByRole("button", { name: "Toggle main sidebar" }));
      }

      await vi.waitFor(() =>
        expect(wrapper.getAttribute("data-sidebar-state")).toBe(
          wasCollapsed ? "expanded" : "collapsed",
        ),
      );
      const nowCollapsed = wrapper.getAttribute("data-sidebar-state") === "collapsed";
      if (nowCollapsed) {
        const rail = screen.getByRole("navigation", { name: "Navigation" });
        await expect.element(rail).toBeVisible();
        await expect
          .element(rail.getByRole("button", { name: "Toggle main sidebar" }))
          .toHaveAttribute("aria-expanded", "false");
        expect(
          rail.getByRole("button", { name: "Silan" }).element().querySelector("img") !== null,
        ).toBe(true);
      } else {
        expect(screen.container.querySelector("[data-silan-rail]")).toBeNull();
        await expect
          .element(
            screen
              .getByRole("navigation", { name: "Silan" })
              .getByRole("button", { name: "Notes" }),
          )
          .toHaveAttribute("aria-current", "page");
      }
    }
  });

  it("renders settings navigation inside the shared shell on settings routes", async () => {
    await page.viewport(1280, 800);
    await using screen = await render(
      <AppSidebarLayout shell={silanAppShell}>
        <main />
      </AppSidebarLayout>,
      { router: "/settings/silan-model" },
    );
    expect(screen.container.querySelector("[data-silan-rail]")).toBeNull();
    await expect
      .element(screen.getByRole("navigation", { name: "Settings sections" }))
      .toBeVisible();
  });
});
