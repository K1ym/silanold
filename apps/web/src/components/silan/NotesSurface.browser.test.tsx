/* oxlint-disable shadcn/no-unknown-classes -- The fixture exercises Notes classes supplied by its scoped stylesheet. */
import { UiProvider } from "@t3tools/notes/app/ui-context";
import { WorkspaceProvider, type WorkspaceEditor } from "@t3tools/notes/app/workspace-context";
import { usePage } from "@t3tools/notes/app/workspace-store";
import { createBlock, newPage } from "@t3tools/notes/core/block-tree";
import type { WorkspaceMutation } from "@t3tools/notes/core/types";
import { WorkspaceHistory } from "@t3tools/notes/core/workspace-history";
import { applyMutations, emptyWorkspace } from "@t3tools/notes/core/workspace-state";
import { DocumentEditor } from "@t3tools/notes/editor/DocumentEditor";
import { createReadingFolds } from "@t3tools/notes/editor/folds";
import { Modal } from "@t3tools/notes/components/Modal";
import { Popover, rectOf, type AnchorRect } from "@t3tools/notes/components/Popover";
import { ToastStack, type ToastMessage } from "@t3tools/notes/components/Toast";
import { Tooltip } from "@t3tools/notes/components/Tooltip";
import { useCaretListbox } from "@t3tools/notes/hooks/useCaretListbox";
import { useRovingFocus } from "@t3tools/notes/hooks/useRovingFocus";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { useRef, useState } from "react";

import "~/index.css";
import { getThemeSnapshot, setAppearanceMode } from "~/hooks/useTheme";
import { act, render } from "../../../test/render";
import { NotesSurface } from "./NotesSurface";
import { pageFontFamily } from "@t3tools/notes/platform/fonts";

const PORTALS = "[data-silan-notes-portal]";

function ThemeFixture() {
  const [anchor, setAnchor] = useState<AnchorRect | null>(null);
  return (
    <NotesSurface>
      <button
        type="button"
        className="menu__item"
        onClick={(event) => setAnchor(rectOf(event.currentTarget))}
      >
        Open paper
      </button>
      <span data-testid="code" style={{ fontFamily: pageFontFamily("mono") }}>
        Notes code
      </span>
      <Popover
        open={anchor !== null}
        anchor={anchor}
        role="menu"
        label="Paper"
        onDismiss={() => setAnchor(null)}
      >
        <button type="button" role="menuitem" className="menu__item">
          Copy
        </button>
      </Popover>
    </NotesSurface>
  );
}

function outsideStyles(element: Element) {
  const style = getComputedStyle(element);
  return {
    display: style.display,
    overflow: style.overflow,
    background: style.backgroundColor,
    font: style.fontFamily,
    colorScheme: style.colorScheme,
    paper: style.getPropertyValue("--paper"),
    notesFont: style.getPropertyValue("--notes-font-sans"),
  };
}

it("scopes Notes styles and follows the live T3 appearance through a body portal", async () => {
  const previousAppearance = getThemeSnapshot().appearanceMode;
  const outside = document.createElement("button");
  outside.className = "menu__item";
  outside.style.fontFamily = "var(--font-mono)";
  document.body.append(outside);
  try {
    setAppearanceMode("light");
    const bodyBefore = outsideStyles(document.body);
    const outsideBefore = outsideStyles(outside);
    expect(outsideBefore.display).not.toBe("flex");
    expect(bodyBefore.notesFont).toBe("");
    expect(outsideBefore.paper).toBe("");
    await using screen = await render(<ThemeFixture />);
    await screen.getByRole("button", { name: "Open paper" }).click();

    const surface = screen.container.querySelector("[data-silan-notes-surface]")!;
    const menu = page.getByRole("menu", { name: "Paper" });
    await expect.element(menu).toHaveAttribute("data-theme", "light");
    const outsideEscape = vi.fn();
    outside.addEventListener("keydown", outsideEscape);
    outside.focus();
    await userEvent.keyboard("{Escape}");
    expect(outsideEscape).toHaveBeenCalledOnce();
    await expect.element(menu).toBeVisible();
    const portal = menu.element();
    expect(portal.parentElement).toBe(document.body);
    expect(portal.matches(PORTALS)).toBe(true);
    expect(getComputedStyle(surface).backgroundColor).toBe("rgb(255, 255, 255)");
    expect(getComputedStyle(portal).backgroundColor).toBe("rgb(255, 255, 255)");
    expect(getComputedStyle(portal).fontFamily).toBe(getComputedStyle(surface).fontFamily);
    expect(getComputedStyle(surface).fontFamily).toBe(getComputedStyle(document.body).fontFamily);
    expect(getComputedStyle(screen.getByTestId("code").element()).fontFamily).toBe(
      outsideBefore.font,
    );
    expect(getComputedStyle(menu.getByRole("menuitem").element()).display).toBe("flex");
    expect(outsideStyles(document.body)).toEqual(bodyBefore);
    expect(outsideStyles(outside)).toEqual(outsideBefore);

    await act(() => {
      setAppearanceMode("dark");
    });

    await expect.element(menu).toHaveAttribute("data-theme", "dark");
    expect(surface.getAttribute("data-theme")).toBe("dark");
    expect(getComputedStyle(surface).backgroundColor).toBe("rgb(30, 30, 33)");
    expect(getComputedStyle(portal).backgroundColor).toBe("rgb(38, 38, 42)");
    expect(getComputedStyle(portal).colorScheme).toBe("dark");
    expect(outsideStyles(document.body).paper).toBe("");
    expect(outsideStyles(outside).notesFont).toBe("");
  } finally {
    outside.remove();
    setAppearanceMode(previousAppearance);
  }
});

function Choices({ onCommit }: { onCommit(value: string): void }) {
  const [details, setDetails] = useState<AnchorRect | null>(null);
  const focus = useRovingFocus<HTMLDivElement>({ orientation: "vertical" });
  return (
    <div {...focus} className="menu">
      <button
        type="button"
        role="option"
        aria-selected={false}
        className="menu__item"
        onClick={() => onCommit("First")}
      >
        First
      </button>
      <button
        type="button"
        role="option"
        aria-selected={false}
        className="menu__item"
        onClick={() => onCommit("Second")}
      >
        Second
      </button>
      <button
        type="button"
        role="option"
        aria-selected={false}
        aria-haspopup="menu"
        className="menu__item"
        onClick={(event) => setDetails(rectOf(event.currentTarget))}
      >
        More styles
      </button>
      <Popover
        open={details !== null}
        anchor={details}
        placement="right-start"
        role="menu"
        label="More styles"
        onDismiss={() => setDetails(null)}
      >
        <button type="button" role="menuitem" className="menu__item">
          Compact
        </button>
      </Popover>
    </div>
  );
}

function CaretChoice({ onCommit }: { onCommit(value: string): void }) {
  useCaretListbox("caret-options", "caret-option", () => onCommit("研究"));
  return (
    <div id="caret-options" role="listbox" aria-label="References" className="menu">
      <button
        id="caret-option"
        type="button"
        role="option"
        aria-selected="true"
        className="menu__item"
        onClick={() => onCommit("研究")}
      >
        研究
      </button>
    </div>
  );
}

function DialogFixture({
  onCommit,
  onDismiss,
}: {
  onCommit(value: string): void;
  onDismiss?(): void;
}) {
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState<AnchorRect | null>(null);
  const [caret, setCaret] = useState<AnchorRect | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const line = useRef<HTMLDivElement>(null);
  const commit = (value: string) => {
    onCommit(value);
    setMenu(null);
    setCaret(null);
  };
  return (
    <NotesSurface>
      <button className="btn" type="button" onClick={() => setOpen(true)}>
        Open note
      </button>
      <Modal
        open={open}
        label="Note"
        onClose={() => {
          setOpen(false);
          setMenu(null);
          setCaret(null);
        }}
      >
        <Tooltip label="Choose a note style">
          <button
            data-autofocus=""
            className="btn"
            type="button"
            onClick={(event) => setMenu(rectOf(event.currentTarget))}
          >
            Styles
          </button>
        </Tooltip>
        <div
          ref={line}
          role="textbox"
          aria-label="Note text"
          contentEditable
          onKeyDown={(event) => {
            if (event.key === "@" && line.current) setCaret(rectOf(line.current));
          }}
        />
        <button
          className="btn"
          type="button"
          onClick={() => setToasts([{ id: "saved", message: "Draft saved", tone: "success" }])}
        >
          Save draft
        </button>
        <Popover
          open={menu !== null}
          anchor={menu}
          role="listbox"
          label="Note styles"
          onDismiss={() => {
            onDismiss?.();
            setMenu(null);
          }}
        >
          <Choices onCommit={commit} />
        </Popover>
        <Popover open={caret !== null} anchor={caret} keepFocus onDismiss={() => setCaret(null)}>
          <CaretChoice onCommit={commit} />
        </Popover>
      </Modal>
      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((messages) => messages.filter((toast) => toast.id !== id))}
        dismissLabel="Dismiss notification"
      />
    </NotesSurface>
  );
}

async function composingKey(
  element: Element,
  key: string,
  flags: KeyboardEventInit & { keyCode?: number },
) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...flags });
  await act(() => element.dispatchEvent(event));
  return event.defaultPrevented;
}

async function openNoteDialog(screen: Awaited<ReturnType<typeof render>>) {
  const trigger = screen.getByRole("button", { name: "Open note" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Note" });
  await expect.element(dialog).toBeVisible();
  const styles = dialog.getByRole("button", { name: "Styles" });
  await expect.element(styles).toHaveFocus();
  return { trigger, dialog, styles };
}

it("keeps nested popover options interactive with roving focus, IME guards, and return focus", async () => {
  const onCommit = vi.fn();
  await using screen = await render(<DialogFixture onCommit={onCommit} />);
  const { dialog, styles } = await openNoteDialog(screen);

  await styles.click();
  const menu = dialog.getByRole("listbox", { name: "Note styles" });
  await expect.element(menu).toBeVisible();
  const first = menu.getByRole("option", { name: "First" });
  const second = menu.getByRole("option", { name: "Second" });
  await expect.element(first).toHaveFocus();
  expect(menu.element().parentElement).toBe(dialog.element());
  expect(menu.element().getAttribute("data-theme")).toBe(
    dialog.element().getAttribute("data-theme"),
  );
  await act(() => {
    second.element().focus();
  });
  await expect.element(second).toHaveFocus();
  await vi.waitFor(() => {
    expect(first.element().tabIndex).toBe(-1);
    expect(second.element().tabIndex).toBe(0);
  });
  await second.click();
  await vi.waitFor(() => expect(onCommit).toHaveBeenLastCalledWith("Second"));
  await expect.element(menu).not.toBeInTheDocument();
  await expect.element(styles).toHaveFocus();

  await styles.click();
  await expect.element(menu).toBeVisible();
  await expect.element(first).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(second).toHaveFocus();
  await composingKey(second.element(), "Escape", { isComposing: true });
  expect(await composingKey(second.element(), "Enter", { keyCode: 229 })).toBe(true);
  await expect.element(second).toHaveFocus();
  expect(onCommit).toHaveBeenCalledTimes(1);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(onCommit).toHaveBeenCalledTimes(2));
  await expect.element(menu).not.toBeInTheDocument();
  await expect.element(styles).toHaveFocus();
});

it("guards IME keys in a modal caret listbox and commits on Enter", async () => {
  const onCommit = vi.fn();
  await using screen = await render(<DialogFixture onCommit={onCommit} />);
  const { dialog } = await openNoteDialog(screen);

  const editor = dialog.getByRole("textbox", { name: "Note text" });
  await editor.click();
  await expect.element(editor).toHaveFocus();
  await userEvent.keyboard("@");
  const references = dialog.getByRole("listbox", { name: "References" });
  await expect.element(references).toBeVisible();
  await expect.element(editor).toHaveFocus();
  await expect.element(editor).toHaveAttribute("aria-controls", "caret-options");
  await expect.element(editor).toHaveAttribute("aria-activedescendant", "caret-option");
  expect(await composingKey(editor.element(), "Enter", { isComposing: true })).toBe(false);
  expect(await composingKey(editor.element(), "Escape", { keyCode: 229 })).toBe(true);
  expect(onCommit).not.toHaveBeenCalled();
  await expect.element(references).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(onCommit).toHaveBeenLastCalledWith("研究"));
  await expect.element(references).not.toBeInTheDocument();
  await expect.element(editor).not.toHaveAttribute("aria-activedescendant");
});

it("keeps parent popovers open on submenu clicks and restores focus one layer at a time on Escape", async () => {
  await using screen = await render(<DialogFixture onCommit={vi.fn()} />);
  const { trigger, dialog, styles } = await openNoteDialog(screen);

  await styles.click();
  const menu = dialog.getByRole("listbox", { name: "Note styles" });
  await expect.element(menu).toBeVisible();
  const first = menu.getByRole("option", { name: "First" });
  await expect.element(first).toHaveFocus();
  const more = menu.getByRole("option", { name: "More styles" });
  await more.click();
  const submenu = dialog.getByRole("menu", { name: "More styles" });
  await expect.element(submenu).toBeVisible();
  const compact = submenu.getByRole("menuitem", { name: "Compact" });
  await expect.element(compact).toHaveFocus();
  await compact.click();
  await expect.element(menu).toBeVisible();
  await expect.element(compact).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(submenu).not.toBeInTheDocument();
  await expect.element(more).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(menu).not.toBeInTheDocument();
  await expect.element(dialog).toBeVisible();
  await expect.element(styles).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(trigger).toHaveFocus();
});

it("shows toasts in the native top layer without taking focus and removes portal listeners", async () => {
  const dismissMenu = vi.fn();
  await using screen = await render(<DialogFixture onCommit={vi.fn()} onDismiss={dismissMenu} />);
  using added = vi.spyOn(window, "addEventListener");
  using removed = vi.spyOn(window, "removeEventListener");
  await screen.getByRole("button", { name: "Open note" }).click();
  const dialog = page.getByRole("dialog", { name: "Note" });
  const styles = dialog.getByRole("button", { name: "Styles" });
  const tooltip = dialog.getByRole("tooltip", { name: "Choose a note style" });
  await expect.element(tooltip).toHaveAttribute("data-silan-notes-portal");
  await expect.element(styles).toHaveFocus();

  const save = dialog.getByRole("button", { name: "Save draft" });
  await save.click();
  const toast = dialog.getByRole("status");
  await expect.element(toast).toHaveTextContent("Draft saved");
  await expect.element(save).toHaveFocus();
  expect(dialog.element().matches(":modal")).toBe(true);
  expect(toast.element().parentElement?.parentElement).toBe(dialog.element());
  expect(toast.element().matches(PORTALS)).toBe(true);
  const closeToast = toast.getByRole("button", { name: "Dismiss notification" }).element();
  const { x, y, width, height } = closeToast.getBoundingClientRect();
  expect(closeToast.contains(document.elementFromPoint(x + width / 2, y + height / 2))).toBe(true);

  await styles.click();
  await expect.element(dialog.getByRole("listbox", { name: "Note styles" })).toBeVisible();
  const overlayListeners = added.mock.calls.filter(([type]) =>
    ["keydown", "pointerdown", "scroll", "resize"].includes(type),
  );
  expect(overlayListeners.map(([type]) => type)).toEqual(
    expect.arrayContaining(["keydown", "pointerdown", "scroll", "resize"]),
  );

  await screen.unmount();
  expect(document.querySelectorAll(PORTALS)).toHaveLength(0);
  for (const args of overlayListeners) expect(removed).toHaveBeenCalledWith(...args);
  await userEvent.keyboard("{Escape}");
  expect(dismissMenu).not.toHaveBeenCalled();
});

function SimultaneousFixture() {
  const [open, setOpen] = useState(false);
  return (
    <NotesSurface>
      <button type="button" onClick={() => setOpen(true)}>
        Open both
      </button>
      <Popover
        open={open}
        anchor={{ left: 20, top: 20, right: 40, bottom: 40, width: 20, height: 20 }}
        label="Parent"
        role="menu"
        onDismiss={() => setOpen(false)}
      >
        <button type="button">Parent item</button>
        <SimultaneousChild />
      </Popover>
    </NotesSurface>
  );
}
function SimultaneousChild() {
  const [open, setOpen] = useState(true);
  return (
    <Popover
      open={open}
      anchor={{ left: 220, top: 20, right: 240, bottom: 40, width: 20, height: 20 }}
      label="Child"
      role="menu"
      onDismiss={() => setOpen(false)}
    >
      <button type="button">Child item</button>
    </Popover>
  );
}

it("dismisses simultaneously mounted descendants before their parent", async () => {
  await using screen = await render(<SimultaneousFixture />);
  await screen.getByRole("button", { name: "Open both" }).click();
  const child = page.getByRole("menu", { name: "Child", exact: true });
  await expect.element(child.getByRole("button", { name: "Child item" })).toHaveFocus();
  await child.getByRole("button", { name: "Child item" }).click();
  await userEvent.keyboard("{Escape}");
  await expect.element(child).not.toBeInTheDocument();
  await expect.element(page.getByRole("menu", { name: "Parent", exact: true })).toBeVisible();
});

function Association({ id, commit }: { id: string; commit(value: string): void }) {
  useCaretListbox(id, `${id}-option`, commit);
  return null;
}
function OverlappingCaretFixture({ commit }: { commit(value: string): void }) {
  const [older, setOlder] = useState(false);
  const [newer, setNewer] = useState(false);
  return (
    <NotesSurface>
      <div
        contentEditable
        role="textbox"
        aria-label="Overlap editor"
        onKeyDown={(event) => {
          if (event.key === "a") setOlder(true);
          if (event.key === "b") setNewer(true);
          if (event.key === "c") setOlder(false);
        }}
      />
      {older && <Association id="older" commit={commit} />}
      {newer && <Association id="newer" commit={commit} />}
    </NotesSurface>
  );
}

it("keeps the latest caret association when an older list unmounts", async () => {
  const commit = vi.fn();
  await using screen = await render(<OverlappingCaretFixture commit={commit} />);
  const editor = screen.getByRole("textbox", { name: "Overlap editor" });
  await editor.click();
  await userEvent.keyboard("ab{Enter}c{Enter}");
  expect(commit.mock.calls).toEqual([["newer-option"], ["newer-option"]]);
  await expect.element(editor).toHaveAttribute("aria-controls", "newer");
  await expect.element(editor).toHaveAttribute("aria-activedescendant", "newer-option");
});

function ToastTransitionFixture() {
  const [open, setOpen] = useState(false);
  const [other, setOther] = useState(false);
  return (
    <>
      <NotesSurface>
        <button type="button" onClick={() => setOpen(true)}>
          Open own dialog
        </button>
        <Modal open={open} label="Own dialog" onClose={() => setOpen(false)}>
          <button type="button" onClick={() => setOther(true)}>
            Open other dialog
          </button>
        </Modal>
        <ToastStack
          toasts={[{ id: "stable", message: "Stable toast", tone: "info" }]}
          onDismiss={() => {}}
          dismissLabel="Dismiss stable"
        />
      </NotesSurface>
      <NotesSurface>
        <Modal open={other} label="Other dialog" onClose={() => setOther(false)}>
          <button type="button">Other action</button>
        </Modal>
      </NotesSurface>
    </>
  );
}

it("keeps toast DOM and timer ownership within one surface through modal transitions", async () => {
  await using screen = await render(<ToastTransitionFixture />);
  using timer = vi.spyOn(window, "setTimeout");
  const toast = page.getByRole("status");
  const node = toast.element();
  await screen.getByRole("button", { name: "Open own dialog" }).click();
  const own = page.getByRole("dialog", { name: "Own dialog" });
  await expect.element(own).toBeVisible();
  expect(toast.element()).toBe(node);
  expect(own.element().contains(node)).toBe(true);
  await own.getByRole("button", { name: "Open other dialog" }).click();
  await expect.element(page.getByRole("dialog", { name: "Other dialog" })).toBeVisible();
  expect(own.element().contains(node)).toBe(true);
  await userEvent.keyboard("{Escape}{Escape}");
  expect(toast.element()).toBe(node);
  expect(timer.mock.calls.filter(([, delay]) => delay === 3600)).toHaveLength(0);
});

const notesPageId = "field-notes";

function notesEditorFixture() {
  const note = newPage(
    notesPageId,
    "document",
    null,
    { author: "Reader", now: "2026-11-18T00:00:00.000Z" },
    "blank",
  );
  const blocks = [
    createBlock("heading", "heading1", { content: [{ text: "计划" }], order: 1000 }),
    createBlock("parent", "todo", { content: [{ text: "第一步" }], order: 2000 }),
    createBlock("child", "todo", { content: [{ text: "第二步" }], order: 3000 }),
    createBlock("outline", "heading2", { content: [{ text: "回顾" }], order: 4000 }),
    createBlock("blank", "text", { order: 5000 }),
  ];
  let state = {
    ...emptyWorkspace(),
    pages: {
      [notesPageId]: {
        ...note,
        title: "现场记录",
        block_tree: { by_id: Object.fromEntries(blocks.map((block) => [block.id, block])) },
      },
    },
  };
  const history = new WorkspaceHistory();
  const writes: WorkspaceMutation[][] = [];
  const listeners = new Set<() => void>();
  const editor: WorkspaceEditor = {
    history,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getState: () => state,
    readPage: () => Promise.resolve(),
    blockStamp: () => null,
    canEdit: () => true,
    setPreference: () => undefined,
    commit(mutations, record = true) {
      const before = state;
      state = applyMutations(before, mutations) as typeof state;
      if (record) history.record(before, state, mutations);
      writes.push(mutations);
      for (const listener of listeners) listener();
    },
  };
  return { editor, writes };
}

function OpenNotesPage() {
  const current = usePage(notesPageId);
  return current ? <DocumentEditor page={current} contents /> : null;
}

function EditorFixture({
  editor,
  folds,
}: {
  editor: WorkspaceEditor;
  folds: ReturnType<typeof createReadingFolds>;
}) {
  return (
    <div style={{ height: 480, width: 760, display: "flex" }}>
      <WorkspaceProvider
        editor={editor}
        folds={folds}
        memberId="reader"
        pageId={notesPageId}
        selectPage={() => {}}
      >
        <NotesSurface editorViewport className="min-h-0 flex-1 overflow-auto">
          <UiProvider
            dismissLabel="Dismiss"
            fileUnavailable="File uploads are unavailable in Notes."
          >
            <OpenNotesPage />
          </UiProvider>
        </NotesSurface>
      </WorkspaceProvider>
    </div>
  );
}

it("nests and continues to-dos, and keeps reading folds out of edits and undo", async () => {
  const { editor, writes } = notesEditorFixture();
  const folds = createReadingFolds();
  await using screen = await render(<EditorFixture editor={editor} folds={folds} />);
  const open = () => editor.getState().pages[notesPageId]!.block_tree.by_id;
  const child = screen.getByText("第二步", { exact: true });
  await child.click();
  await userEvent.keyboard("{End}{Tab}");
  expect(open().child?.parent_id).toBe("parent");

  await userEvent.keyboard("{Enter}");
  const sibling = Object.values(open()).find(
    ({ id, parent_id }) => id !== "child" && parent_id === "parent",
  );
  expect(sibling).toMatchObject({ kind: "todo", content: [] });
  const writesBeforeFold = writes.length;
  await screen.getByRole("button", { name: "Fold", exact: true }).click();
  await expect.element(child).not.toBeInTheDocument();
  expect(writes).toHaveLength(writesBeforeFold);
  expect(folds.get(notesPageId).has("parent")).toBe(true);

  await screen.rerender(
    <EditorFixture key="other-reader" editor={editor} folds={createReadingFolds()} />,
  );
  await expect.element(child).toBeVisible();
  await screen.rerender(<EditorFixture key="same-reader" editor={editor} folds={folds} />);
  await expect.element(child).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Unfold", exact: true }).click();
  await expect.element(child).toBeVisible();
  expect(writes).toHaveLength(writesBeforeFold);
});

it("keeps native composition, dynamic headings, and undo working after a refused file paste", async () => {
  const { editor, writes } = notesEditorFixture();
  await using screen = await render(<EditorFixture editor={editor} folds={createReadingFolds()} />);
  const text = screen.getByRole("textbox", { name: "Text", exact: true });
  await text.click();
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File(["unavailable"], "photo.png", { type: "image/png" }));
  await act(() => {
    text
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
  });
  await expect.element(page.getByText("File uploads are unavailable in Notes.")).toBeVisible();
  expect(writes).toHaveLength(0);

  await userEvent.keyboard("# ");
  const heading = screen.getByRole("textbox", { name: "Heading 1", exact: true }).last();
  await expect.element(heading).toHaveFocus();
  expect(heading.element().tagName).toBe("H1");
  await act(() => {
    const element = heading.element();
    element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    const input = new InputEvent("beforeinput", {
      data: "·",
      inputType: "insertText",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    element.dispatchEvent(input);
    expect(input.defaultPrevented).toBe(false);
    element.textContent = "中文正文";
    window.getSelection()?.collapse(element.firstChild, 4);
    element.dispatchEvent(
      new InputEvent("input", {
        inputType: "insertCompositionText",
        data: "中文正文",
        isComposing: true,
        bubbles: true,
      }),
    );
    element.dispatchEvent(
      new CompositionEvent("compositionend", { data: "中文正文", bubbles: true }),
    );
  });
  await expect.element(heading).toHaveTextContent("中文正文");
  const contents = screen.getByRole("navigation", { name: "Contents" });
  expect(
    contents.getByRole("button", { name: "中文正文", exact: true }).element(),
  ).toBeInTheDocument();

  await userEvent.keyboard("{Control>}z{/Control}");
  await expect.element(heading).toHaveTextContent("");
  await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
  await expect.element(heading).toHaveTextContent("中文正文");
});
