import { SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import { newPage } from "@t3tools/notes/core/block-tree";
import { describe, expect, it } from "vite-plus/test";

import { planSilanNoteLifecycleGuard } from "./silanNotesEditing.logic";

function makeNote(id: string, title: string) {
  const base = newPage(
    id,
    "document",
    null,
    { author: "owner", now: "2026-11-24T10:00:00.000Z" },
    `root-${id}`,
  );
  return { ...base, title, parent_id: null };
}

describe("silanNotesEditing.logic lifecycle guard", () => {
  it("classifies note lifecycle actions into soft-undo vs confirm-dialog guards with exact undo payloads", () => {
    const activeId = SilanWorkObjectId.make("note-active");
    const activeId2 = SilanWorkObjectId.make("note-active-2");
    const archivedId = SilanWorkObjectId.make("note-archived");
    const trashedId = SilanWorkObjectId.make("note-trashed");

    const pages = {
      [activeId]: makeNote(activeId, "Q4 发布核对清单"),
      [activeId2]: makeNote(activeId2, ""),
      [archivedId]: { ...makeNote(archivedId, "旧版路线图"), archived: true },
      [trashedId]: { ...makeNote(trashedId, "旧版迁移方案草稿"), archived: true },
    };
    const summaries = new Map<
      SilanWorkObjectId,
      { readonly title: string; readonly lifecycle: "active" | "archived" | "trashed" }
    >([
      [activeId, { title: "Q4 发布核对清单", lifecycle: "active" }],
      [activeId2, { title: "", lifecycle: "active" }],
      [archivedId, { title: "旧版路线图", lifecycle: "archived" }],
      [trashedId, { title: "旧版迁移方案草稿", lifecycle: "trashed" }],
    ]);

    // Archive is reversible -> immediate + 5s undo toast restoring to active.
    expect(
      planSilanNoteLifecycleGuard({
        action: "archive",
        ids: [activeId, activeId, archivedId],
        pages,
        summaries,
        untitledLabel: "无标题",
      }),
    ).toEqual({
      action: "archive",
      guard: "soft-undo",
      ids: [activeId],
      titles: ["Q4 发布核对清单"],
      undoDurationMs: 5_000,
      undoBatches: [{ command: "restore", ids: [activeId] }],
    });

    // Move to recently deleted is reversible -> 5s undo toast restoring active notes to active
    // and archived notes back to archive.
    expect(
      planSilanNoteLifecycleGuard({
        action: "trash",
        ids: [activeId, activeId2, archivedId, trashedId],
        pages,
        summaries,
        untitledLabel: "无标题",
      }),
    ).toEqual({
      action: "trash",
      guard: "soft-undo",
      ids: [activeId, activeId2, archivedId],
      titles: ["Q4 发布核对清单", "无标题", "旧版路线图"],
      undoDurationMs: 5_000,
      undoBatches: [
        { command: "restore", ids: [activeId, activeId2] },
        { command: "archive", ids: [archivedId] },
      ],
    });

    // Permanent delete from trash is irreversible -> confirm dialog with no undo payload.
    expect(
      planSilanNoteLifecycleGuard({
        action: "permanentlyDelete",
        ids: [trashedId],
        pages,
        summaries,
        untitledLabel: "无标题",
      }),
    ).toEqual({
      action: "permanentlyDelete",
      guard: "confirm-dialog",
      ids: [trashedId],
      titles: ["旧版迁移方案草稿"],
      undoDurationMs: 0,
      undoBatches: [],
    });

    // No-op when all target notes are already in the destination lifecycle.
    expect(
      planSilanNoteLifecycleGuard({
        action: "archive",
        ids: [archivedId],
        pages,
        summaries,
        untitledLabel: "无标题",
      }),
    ).toBeNull();
  });
});
