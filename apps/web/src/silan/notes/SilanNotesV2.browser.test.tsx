import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts";
import { SilanSpaceId, type SilanNoteBlockId } from "@t3tools/contracts/silan/domain";
import { MENTION_CHAR } from "@t3tools/notes/core/inline-content";
import { AtomRegistry } from "effect/reactivity";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { clickPopupItem, waitForSettledPopup } from "../../../test/popup";
import { render } from "../../../test/render";
import { createSilanNotesTestHarness, mockHarness } from "./silanNotesBrowserTestFixtures";

import SilanNotesPanel from "../../components/silan/SilanNotesPanel";
import { SidebarProvider } from "../../components/ui/sidebar";
import { ToastProvider } from "../../components/ui/toast";
import { useRightPanelStore } from "../../rightPanelStore";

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

function renderPanel(envId: EnvironmentId, registry: AtomRegistry.AtomRegistry) {
  return render(
    <ToastProvider>
      <RegistryContext value={registry}>
        <SidebarProvider>
          <div className="flex h-dvh w-full">
            <SilanNotesPanel environmentId={envId} online />
          </div>
        </SidebarProvider>
      </RegistryContext>
    </ToastProvider>,
    { router: "/notes" },
  );
}

describe("Notes editor breadcrumb loop, co-editing surface, and lifecycle guards", () => {
  it("renders Notes-rooted space breadcrumb, three-party authorship bars, review pill, TOC, and morphs SelectionActions in place with undoable replace", async () => {
    await page.viewport(1400, 860);
    const { envId } = createSilanNotesTestHarness();
    const registry = AtomRegistry.make();

    await using screen = await renderPanel(envId, registry);

    // Topbar: clickable `Notes` root crumb links back to the index; Space crumb and title follow.
    const topbar = screen.getByTestId("silan-notes-topbar");
    const notesCrumb = topbar.getByRole("link", { name: "Notes" });
    await expect.element(notesCrumb).toBeVisible();
    expect(notesCrumb.element().getAttribute("href")).toBe("/notes");
    const spaceCrumbLink = topbar.getByRole("link", { name: "Silan 1 Release" });
    await expect.element(spaceCrumbLink).toBeVisible();
    expect(spaceCrumbLink.element().getAttribute("href")).toBe("/spaces/space-silan");
    await expect.element(topbar.getByText("Migration check")).toBeVisible();
    await expect
      .element(screen.getByTestId("silan-note-space-chip").getByText("Space · Silan 1 Release"))
      .toBeVisible();
    const reviewPill = screen.getByTestId("silan-notes-review-pill");
    await expect.element(reviewPill.getByText("Silan edited 1 sections")).toBeVisible();

    const toc = screen.getByTestId("silan-note-toc");
    await expect.element(toc.getByText("Fix & cleanup")).toBeVisible();

    // Verify 2px ochre Silan marker and 2px grey Bot marker on blocks.
    await vi.waitFor(() => {
      const silanBlock = screen.container.querySelector('.block[data-block-id="b-silan"]');
      const botBlock = screen.container.querySelector('.block[data-block-id="b-bot"]');
      expect(silanBlock?.getAttribute("data-silan-author")).toBe("silan");
      expect(botBlock?.getAttribute("data-silan-author")).toBe("bot");
      expect(botBlock?.getAttribute("data-silan-author-badge")).toContain("Lin Mo");
    });

    // Clicking `Next ↓` opens the floating authorship popover; verify opaque background and overlay shadow in light & dark modes.
    await userEvent.click(reviewPill.getByRole("button", { name: "Next ↓" }));
    const authorshipCard = page.getByTestId("silan-note-authorship-card");
    await expect.element(authorshipCard).toBeVisible();
    const lightCardStyle = getComputedStyle(authorshipCard.element());
    expect(lightCardStyle.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    expect(lightCardStyle.boxShadow).not.toBe("none");
    const lightTocStyle = getComputedStyle(toc.element());
    expect(lightTocStyle.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    document.documentElement.classList.add("dark");
    try {
      const darkCardStyle = getComputedStyle(authorshipCard.element());
      expect(darkCardStyle.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
      expect(darkCardStyle.boxShadow).not.toBe("none");
    } finally {
      document.documentElement.classList.remove("dark");
    }
    await userEvent.click(authorshipCard.getByRole("button", { name: "Keep" }));
    await expect.element(reviewPill).not.toBeInTheDocument();
    expect(
      screen.container
        .querySelector('.block[data-block-id="b-silan"]')
        ?.getAttribute("data-silan-author"),
    ).toBeNull();

    // Clicking "Discuss with her" opens a new right-panel Silan chat without navigating away from /notes.
    await userEvent.click(topbar.getByRole("button", { name: "Discuss with Silan" }));
    expect(screen.router?.state.location.pathname).toBe("/notes");
    const notesPanel = useRightPanelStore.getState().byThreadKey[`${envId}:silan-notes:main`];
    expect(notesPanel?.isOpen).toBe(true);
    expect(notesPanel?.surfaces).toHaveLength(1);
    expect(notesPanel?.surfaces[0]).toMatchObject({
      kind: "silan-chat",
      conversationId: null,
      notePageId: "note-main",
    });

    // Select prose inside `b-user` to trigger `SelectionActions`, morph in place on `Tighten`, and apply `Replace ⏎`.
    const userEditable = screen.container.querySelector<HTMLElement>(
      '.block[data-block-id="b-user"] .block__editable',
    )!;
    userEditable.focus();
    const textNode = userEditable.firstChild!;
    const domRange = document.createRange();
    domRange.setStart(textNode, 0);
    domRange.setEnd(textNode, (textNode.textContent ?? "").length);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(domRange);
    document.dispatchEvent(new Event("selectionchange"));

    const selectionBar = page.getByTestId("silan-selection-actions");
    await expect.element(selectionBar).toBeVisible();
    expect(selectionBar.element().getAttribute("data-morphed")).toBeNull();
    expect(getComputedStyle(selectionBar.element()).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    expect(getComputedStyle(selectionBar.element()).boxShadow).not.toBe("none");

    await userEvent.click(selectionBar.getByRole("button", { name: "Tighten" }));
    await expect.element(selectionBar).toHaveAttribute("data-morphed", "true");
    await expect.element(page.getByTestId("silan-selection-preview")).toBeVisible();
    const replaceButton = selectionBar.getByRole("button", { name: "Replace ⏎" });
    await expect.element(replaceButton).toBeEnabled();
    expect(getComputedStyle(selectionBar.element()).boxShadow).not.toBe("none");
    await vi.waitFor(() => {
      const morphedRect = selectionBar.element().getBoundingClientRect();
      const selectedRect = userEditable.getBoundingClientRect();
      expect(morphedRect.bottom <= selectedRect.top || morphedRect.top >= selectedRect.bottom).toBe(
        true,
      );
    });

    await userEvent.click(replaceButton);
    await expect.element(selectionBar.getByText("Written")).toBeVisible();
    await expect.element(selectionBar.getByRole("button", { name: "Undo" })).toBeVisible();
    await userEvent.click(selectionBar.getByRole("button", { name: "Done ⏎" }));
    await expect.element(selectionBar).not.toBeInTheDocument();
    await vi.waitFor(() => {
      expect(userEditable.textContent).not.toContain("In order to");
      expect(userEditable.textContent).toContain("To prevent rollback issues");
    });

    // Cmd/Ctrl+Z undoes the in-place replacement cleanly.
    userEditable.focus();
    await expect.element(page.elementLocator(userEditable)).toHaveFocus();
    await userEvent.keyboard("{Control>}z{/Control}");
    await vi.waitFor(() => {
      expect(userEditable.textContent).toContain("In order to prevent rollback issues");
    });

    // The `Notes` root crumb navigates back to the index route.
    await userEvent.click(notesCrumb);
    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe("/notes");
      expect(screen.router?.state.location.search).not.toMatchObject({
        pageId: "note-main",
      });
    });
  });

  it("navigates back to the /notes index after archiving the open note", async () => {
    await page.viewport(1400, 860);
    const { envId } = createSilanNotesTestHarness();
    const registry = AtomRegistry.make();

    await using screen = await renderPanel(envId, registry);

    const topbar = screen.getByTestId("silan-notes-topbar");
    await expect.element(topbar.getByText("Migration check")).toBeVisible();

    await userEvent.click(topbar.getByRole("button", { name: "More note actions" }));
    await clickPopupItem(page.getByRole("menuitem", { name: "Archive" }));

    const archiveToast = page.getByRole("dialog", { name: 'Archived "Migration check"' });
    await waitForSettledPopup(archiveToast);
    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe("/notes");
      expect(screen.router?.state.location.search).not.toMatchObject({
        pageId: "note-main",
      });
      expect(useRightPanelStore.getState().silanNotesByEnvironment[envId]?.pageId).toBeNull();
    });
  });

  it("guards B04 section delete with 5s undo restoring content, order, and Silan authorship mark", async () => {
    await page.viewport(1400, 860);
    const { envId } = createSilanNotesTestHarness();
    const registry = AtomRegistry.make();

    await using screen = await renderPanel(envId, registry);

    const reviewPill = screen.getByTestId("silan-notes-review-pill");
    await expect.element(reviewPill.getByText("Silan edited 1 sections")).toBeVisible();

    await userEvent.click(reviewPill.getByRole("button", { name: "Next ↓" }));
    const authorshipCard = page.getByTestId("silan-note-authorship-card");
    await expect.element(authorshipCard).toBeVisible();

    await userEvent.click(authorshipCard.getByRole("button", { name: "Delete this section" }));

    const deleteSectionToast = page.getByRole("dialog", { name: "Deleted Silan's section" });
    await waitForSettledPopup(deleteSectionToast);
    await vi.waitFor(() => {
      expect(screen.container.querySelector('.block[data-block-id="b-silan"]')).toBeNull();
    });
    await expect.element(reviewPill).not.toBeInTheDocument();

    await userEvent.click(deleteSectionToast.getByRole("button", { name: "Undo" }));
    await expect.element(deleteSectionToast).not.toBeInTheDocument();

    await vi.waitFor(() => {
      const blocks = [...screen.container.querySelectorAll<HTMLElement>(".block[data-block-id]")];
      const ids = blocks.map((node) => node.dataset.blockId);
      expect(ids).toEqual(["b-user", "b-h2", "b-silan", "b-bot"]);
      const restored = blocks.find((node) => node.dataset.blockId === "b-silan");
      expect(restored?.textContent).toContain("Moved table creation to 118");
      expect(restored?.getAttribute("data-silan-author")).toBe("silan");
    });
    await expect.element(reviewPill.getByText("Silan edited 1 sections")).toBeVisible();
  });

  it("renders B2 quiet footer backlinks (omitted at 0), jumps to source block, and handles active/archived inline wikilinks", async () => {
    await page.viewport(1360, 860);
    const { envId, editor, mainId, childId, looseId, archivedId } = createSilanNotesTestHarness();
    const registry = AtomRegistry.make();
    const spaceSilanId = SilanSpaceId.make("space-silan");
    const blockId = "b-user" as SilanNoteBlockId;

    // Seed archived note + inline active & archived mentions inside mainId's first block.
    await editor.listAllLifecycles();
    await editor.refresh(mainId);
    await editor.refresh(childId);
    const currentMain = editor.getState().pages[mainId]!;
    const firstBlock = currentMain.block_tree.by_id["b-user"]!;
    editor.commit(
      [
        {
          type: "set",
          path: ["pages", mainId, "block_tree", "by_id", "b-user"],
          value: {
            ...firstBlock,
            content: [
              { text: "See " },
              { text: MENTION_CHAR, mention: { kind: "page", page_id: childId } },
              { text: " and archived " },
              { text: MENTION_CHAR, mention: { kind: "page", page_id: archivedId } },
              { text: "." },
            ],
          },
        },
      ],
      false,
    );

    // 1. Zero backlinks on looseId -> footer section MUST NOT render at all.
    mockHarness.backlinksByTarget = new Map([
      [
        childId,
        [
          {
            sourceObjectId: mainId,
            sourceTitle: "Migration check",
            sourceSpaceId: spaceSilanId,
            sourceBlockId: blockId,
            excerpt: "See 11/21 Sync and archived Old roadmap.",
            updatedAt: "2026-11-24T14:20:00.000Z",
          },
        ],
      ],
    ]);

    useRightPanelStore.getState().updateSilanNotesPanel(envId, { pageId: looseId });
    await using screen = await renderPanel(envId, registry);

    await expect.element(screen.getByText("Body of Weekend Hangzhou route")).toBeVisible();
    expect(screen.container.querySelector('[data-testid="silan-note-backlinks"]')).toBeNull();

    // 2. Switch to mainId: verify active & degraded archived inline wikilinks.
    useRightPanelStore.getState().updateSilanNotesPanel(envId, { pageId: mainId });
    await vi.waitFor(() => {
      const archivedMention = screen.container.querySelector<HTMLElement>(
        `.mention[data-mention="page"][data-page="${archivedId}"]`,
      );
      expect(archivedMention?.dataset.state).toBe("trashed");
    });

    // Clicking degraded archived link does NOT switch away from mainId.
    const archivedMentionEl = screen.container.querySelector<HTMLElement>(
      `.mention[data-mention="page"][data-page="${archivedId}"]`,
    )!;
    archivedMentionEl.click();
    expect(useRightPanelStore.getState().silanNotesByEnvironment[envId]?.pageId).toBe(mainId);

    // Clicking active inline wikilink switches to childId.
    const activeMentionEl = screen.container.querySelector<HTMLElement>(
      `.mention[data-mention="page"][data-page="${childId}"]`,
    )!;
    activeMentionEl.click();
    await vi.waitFor(() => {
      expect(useRightPanelStore.getState().silanNotesByEnvironment[envId]?.pageId).toBe(childId);
    });

    // 3. On childId, quiet footer backlinks render with "Mentioned in" + source title + excerpt.
    const backlinksSection = screen.getByTestId("silan-note-backlinks");
    await expect.element(backlinksSection).toBeVisible();
    await expect.element(backlinksSection.getByText("Mentioned in")).toBeVisible();
    await expect.element(backlinksSection.getByText("Migration check")).toBeVisible();
    await expect.element(backlinksSection.getByText(/and archived Old roadmap/)).toBeVisible();

    // Clicking backlink row switches back to source note mainId.
    await userEvent.click(backlinksSection.getByTestId("silan-note-backlink-row"));
    await vi.waitFor(() => {
      expect(useRightPanelStore.getState().silanNotesByEnvironment[envId]?.pageId).toBe(mainId);
    });
  });
});
