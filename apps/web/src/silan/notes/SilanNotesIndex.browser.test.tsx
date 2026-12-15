import { RegistryContext } from "@effect/atom-react";
import { SilanRevision } from "@t3tools/contracts/silan/domain";
import { useLocation } from "@tanstack/react-router";
import { AtomRegistry } from "effect/reactivity";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { clickPopupItem, waitForSettledPopup } from "../../../test/popup";
import { render } from "../../../test/render";
import { createSilanNotesTestHarness, mockHarness } from "./silanNotesBrowserTestFixtures";

import { validateSilanNotesSearch } from "../../components/silan/SilanConversation.logic";
import { SidebarProvider } from "../../components/ui/sidebar";
import { ToastProvider } from "../../components/ui/toast";
import { useRightPanelStore } from "../../rightPanelStore";
import { SilanNotesPage } from "./SilanNotesPage";

vi.mock(import("../../state/silan"), async () =>
  (await import("./silanNotesBrowserTestFixtures")).createMockSilanModule(),
);
vi.mock(import("../spaces/silanSpacesQuery"), async () =>
  (await import("./silanNotesBrowserTestFixtures")).createMockSpacesQueryModule(),
);
vi.mock(import("../shell/silanShellState"), async () =>
  (await import("./silanNotesBrowserTestFixtures")).createMockShellStateModule(),
);
vi.mock(import("../../components/silan/SilanConversation"), async () =>
  (await import("./silanNotesBrowserTestFixtures")).createMockSilanConversationModule(),
);
vi.mock(import("../../components/silan/SilanRightPanelHost"), () => ({
  SilanRightPanelHost: () => null,
}));
vi.mock(import("../../state/noteFiles"), () => ({
  useNoteFileStore: () => null,
}));

function NotesRouteHarness() {
  const location = useLocation();
  const search = validateSilanNotesSearch(location.search);
  return <SilanNotesPage search={search} />;
}

function renderNotesPage(registry: AtomRegistry.AtomRegistry) {
  return render(
    <ToastProvider>
      <RegistryContext value={registry}>
        <SidebarProvider>
          <NotesRouteHarness />
        </SidebarProvider>
      </RegistryContext>
    </ToastProvider>,
    { router: "/notes" },
  );
}

function rowLocator(container: HTMLElement, noteId: string) {
  const element = container.querySelector<HTMLElement>(`[data-note-id="${noteId}"]`);
  if (!element) throw new Error(`missing index row ${noteId}`);
  return page.elementLocator(element);
}

describe("Standalone /notes management index", () => {
  it("mounts the index on bare /notes, filters tabs + space, searches titles + FTS blocks, and loops back through the editor breadcrumb", async () => {
    await page.viewport(1400, 860);
    const { envId, mainId } = createSilanNotesTestHarness();
    mockHarness.ftsPages = [
      {
        objectId: mainId,
        revision: SilanRevision.make(2),
        title: "Migration check",
        match: {
          blockId: "b-user" as never,
          snippet: "…replays the original X-Idempotency-Key automatically…",
        },
      },
    ];
    const registry = AtomRegistry.make();

    await using screen = await renderNotesPage(registry);

    const index = screen.getByTestId("silan-notes-index");
    await expect.element(index).toBeVisible();
    const topbar = screen.getByTestId("silan-notes-index-topbar");
    await expect.element(topbar.getByText("Notes")).toBeVisible();

    // Rows: only root notes (subpage folds into its parent's badge).
    await expect.element(index.getByText("Migration check")).toBeVisible();
    await expect.element(index.getByText("1 subpage")).toBeVisible();
    await expect.element(index.getByText("Weekend Hangzhou route")).toBeVisible();
    await expect.element(index.getByText("11/21 Sync")).not.toBeInTheDocument();
    await expect.element(index.getByText("Silan 1 Release")).toBeVisible();
    await expect
      .element(rowLocator(screen.container, "note-loose").getByText("Unassigned"))
      .toBeVisible();

    // View tabs carry tabular counts across lifecycles.
    const filters = screen.getByTestId("silan-notes-index-filters");
    await expect.element(filters.getByRole("button", { name: /^All 2$/ })).toBeVisible();
    await expect.element(filters.getByRole("button", { name: /^Unassigned 1$/ })).toBeVisible();
    await expect.element(filters.getByRole("button", { name: /^Archived 1$/ })).toBeVisible();
    await expect
      .element(filters.getByRole("button", { name: /^Recently deleted 1$/ }))
      .toBeVisible();

    // Unassigned tab -> only the unfiled note; space selector -> only that space's notes.
    await userEvent.click(filters.getByRole("button", { name: /^Unassigned/ }));
    await expect.element(index.getByText("Migration check")).not.toBeInTheDocument();
    await expect.element(index.getByText("Weekend Hangzhou route")).toBeVisible();
    await userEvent.click(screen.getByTestId("silan-notes-index-tab-all"));
    await userEvent.click(screen.getByTestId("silan-notes-index-space-filter"));
    await clickPopupItem(page.getByRole("menuitem", { name: /Silan 1 Release/ }));
    await expect.element(index.getByText("Migration check")).toBeVisible();
    await expect.element(index.getByText("Weekend Hangzhou route")).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId("silan-notes-index-space-filter"));
    await clickPopupItem(page.getByRole("menuitem", { name: /^All spaces/ }));

    // Title search finds the folded subpage with its space path.
    const searchInput = screen.getByRole("textbox", { name: "Search notes…" });
    await userEvent.fill(searchInput, "Sync");
    await expect.element(index.getByText("11/21 Sync")).toBeVisible();
    await expect.element(index.getByText("Silan 1 Release / Migration check")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Clear search" }));

    // FTS block hit shows the snippet and jumps straight into the matching block.
    await userEvent.fill(searchInput, "X-Idempotency-Key");
    const ftsHit = index.getByText(/replays the original/);
    await expect.element(ftsHit).toBeVisible();
    await userEvent.click(ftsHit);

    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe("/notes");
      expect(screen.router?.state.location.search).toMatchObject({
        pageId: "note-main",
        blockId: "b-user",
      });
      expect(useRightPanelStore.getState().silanNotesByEnvironment[envId]?.pageId).toBe(mainId);
    });

    // Editor topbar breadcrumb: Notes / Silan 1 Release / Migration check.
    const editorTopbar = screen.getByTestId("silan-notes-topbar");
    await expect.element(editorTopbar.getByText("Migration check")).toBeVisible();
    const notesCrumb = editorTopbar.getByRole("link", { name: "Notes" });
    await expect.element(notesCrumb).toBeVisible();
    expect(notesCrumb.element().getAttribute("href")).toBe("/notes");
    await expect.element(editorTopbar.getByRole("link", { name: "Silan 1 Release" })).toBeVisible();

    // Clicking `Notes` returns to the standalone index.
    await userEvent.click(notesCrumb);
    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe("/notes");
      expect(screen.router?.state.location.search).not.toMatchObject({
        pageId: "note-main",
      });
    });
    const returnedIndex = screen.getByTestId("silan-notes-index");
    await expect.element(returnedIndex).toBeVisible();
    await expect.element(returnedIndex.getByText("Migration check")).toBeVisible();
  });

  it("pins, moves to space, archives with 5s undo, and permanently deletes with a confirm dialog", async () => {
    await page.viewport(1400, 860);
    const { looseId, spaceEspId, mutationsLog } = createSilanNotesTestHarness();
    const registry = AtomRegistry.make();

    await using screen = await renderNotesPage(registry);
    const index = screen.getByTestId("silan-notes-index");
    await expect.element(index.getByText("Weekend Hangzhou route")).toBeVisible();

    // Hover the loose row to reveal inline actions, then pin it into the Pinned section.
    const looseRow = rowLocator(screen.container, "note-loose");
    await userEvent.hover(looseRow);
    await userEvent.click(looseRow.getByRole("button", { name: "Pin" }));
    await expect
      .element(
        screen.getByTestId("silan-notes-index-filters").getByRole("button", {
          name: /^Pinned 1$/,
        }),
      )
      .toBeVisible();

    // Move to space via the inline `Move to…` menu on the newly mounted Pinned row.
    const pinnedRow = rowLocator(screen.container, "note-loose");
    await userEvent.hover(pinnedRow);
    await userEvent.click(pinnedRow.getByRole("button", { name: "Move to…" }));
    await clickPopupItem(page.getByRole("menuitem", { name: /ESP32 E-ink/ }));
    await vi.waitFor(() => {
      expect(
        mutationsLog.some((entry) =>
          entry.mutations.some(
            (mutation) =>
              mutation.action === "edit" &&
              mutation.objectId === looseId &&
              mutation.spaceId === spaceEspId,
          ),
        ),
      ).toBe(true);
    });

    // Archive with undo toast restores the row.
    const movedRow = rowLocator(screen.container, "note-loose");
    await userEvent.hover(movedRow);
    await userEvent.click(movedRow.getByRole("button", { name: "Archive" }));
    const archiveToast = page.getByRole("dialog", {
      name: 'Archived "Weekend Hangzhou route"',
    });
    await waitForSettledPopup(archiveToast);
    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-note-id="note-loose"]')).toBeNull();
    });
    await userEvent.click(archiveToast.getByRole("button", { name: "Undo" }));
    await expect.element(index.getByText("Weekend Hangzhou route")).toBeVisible();

    // Recently deleted view: permanent delete behind the confirm dialog.
    await userEvent.click(
      screen.getByTestId("silan-notes-index-filters").getByRole("button", {
        name: /^Recently deleted/,
      }),
    );
    await expect.element(index.getByText("Discarded scratch")).toBeVisible();
    const trashedRow = rowLocator(screen.container, "note-trashed");
    await userEvent.hover(trashedRow);
    await userEvent.click(trashedRow.getByRole("button", { name: "Delete permanently" }));

    const dialog = page.getByRole("dialog", {
      name: 'Delete "Discarded scratch" permanently?',
    });
    await waitForSettledPopup(dialog);
    await expect.element(dialog.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await userEvent.click(dialog.getByRole("button", { name: "Delete permanently" }));
    await expect.element(page.getByText('Deleted "Discarded scratch" permanently')).toBeVisible();
    await expect.element(index.getByText("Discarded scratch")).not.toBeInTheDocument();
    await expect.element(index.getByText("Trash is empty")).toBeVisible();
  });

  it("creates a note from the header and opens the editor", async () => {
    await page.viewport(1400, 860);
    const { mutationsLog } = createSilanNotesTestHarness();
    const registry = AtomRegistry.make();

    await using screen = await renderNotesPage(registry);
    const topbar = screen.getByTestId("silan-notes-index-topbar");
    await expect.element(topbar).toBeVisible();

    await userEvent.click(topbar.getByRole("button", { name: /New note/ }));
    await vi.waitFor(() => {
      const search = screen.router?.state.location.search;
      expect(screen.router?.state.location.pathname).toBe("/notes");
      expect(typeof search?.pageId).toBe("string");
      expect(
        mutationsLog.some((entry) =>
          entry.mutations.some((mutation) => mutation.action === "create"),
        ),
      ).toBe(true);
    });
  });
});
