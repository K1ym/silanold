import { SilanSpaceId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import { createBlock, newPage } from "@t3tools/notes/core/block-tree";
import { describe, expect, it } from "vite-plus/test";

import {
  buildNoteBreadcrumbSegments,
  extractNoteTocEntries,
  resolveNewNoteTargetSpaceId,
  resolveNoteEffectiveSpaceId,
  resolveSilanNotesSearchKeyAction,
  resolveSilanNotesUrlSync,
  searchSilanNotePages,
  SILAN_NOTE_PINNED_PROP,
  silanNotePageTitle,
} from "./silanNotes.logic";

function makeNote(
  id: string,
  title: string,
  opts: {
    parentId?: string | null;
    pinned?: boolean;
    rowOrder?: number;
    updatedAt?: string;
  } = {},
) {
  const base = newPage(
    id,
    "document",
    opts.parentId ?? null,
    {
      author: "owner",
      now: opts.updatedAt ?? "2026-11-24T10:00:00.000Z",
    },
    `root-${id}`,
  );
  return {
    ...base,
    title,
    parent_id: opts.parentId ?? null,
    updated_at: opts.updatedAt ?? "2026-11-24T10:00:00.000Z",
    ...(opts.rowOrder === undefined ? {} : { row_order: opts.rowOrder }),
    properties: opts.pinned ? { [SILAN_NOTE_PINNED_PROP]: "true" } : {},
  };
}

describe("silanNotes.logic", () => {
  it("inherits root spaceId on subpages and formats Space breadcrumbs & search hits", () => {
    const spaceSilan = SilanSpaceId.make("space-silan");

    const spaces = [
      { id: spaceSilan, title: "Silan 1 公开发布", monogram: "S" },
      { id: SilanSpaceId.make("space-esp32"), title: "ESP32 桌面小墨水屏", monogram: "E" },
    ];
    const spacesById = new Map(spaces.map((item) => [item.id, item]));

    const pages = {
      spec: makeNote("spec", "委派规范", { rowOrder: 2000 }),
      meetings: makeNote("meetings", "会议记录", { rowOrder: 4000 }),
      m1: makeNote("m1", "11/14 周会", { parentId: "meetings", rowOrder: 1000 }),
      m2: makeNote("m2", "11/21 周会", { parentId: "meetings", rowOrder: 2000 }),
      m2sub: makeNote("m2sub", "迁移专项纪要", { parentId: "m2", rowOrder: 1000 }),
      hangzhou: makeNote("hangzhou", "周末去杭州路线", { rowOrder: 1000 }),
    };

    const summaries = new Map([
      [SilanWorkObjectId.make("spec"), { spaceId: spaceSilan }],
      [SilanWorkObjectId.make("meetings"), { spaceId: spaceSilan }],
      [SilanWorkObjectId.make("hangzhou"), { spaceId: null }],
    ]);

    // Subpage resolves its ancestor root's spaceId.
    expect(
      resolveNoteEffectiveSpaceId({
        pageId: "m2sub",
        pages,
        summaries,
      }),
    ).toBe(spaceSilan);

    const hits = searchSilanNotePages({
      pages,
      summaries,
      spacesById,
      query: "周会",
      otherLabel: "其他",
      untitledLabel: "无标题",
    });
    expect(hits).toEqual([
      expect.objectContaining({
        id: "m1",
        title: "11/14 周会",
        pathLabel: "Silan 1 公开发布 / 会议记录",
        spaceId: spaceSilan,
      }),
      expect.objectContaining({
        id: "m2",
        title: "11/21 周会",
        pathLabel: "Silan 1 公开发布 / 会议记录",
        spaceId: spaceSilan,
      }),
    ]);

    const crumbs = buildNoteBreadcrumbSegments({
      pages,
      summaries,
      spacesById,
      pageId: "m2sub",
      otherLabel: "其他（随手笔记）",
      untitledLabel: "无标题",
    });
    expect(crumbs.space?.id).toBe(spaceSilan);
    expect(crumbs.prefix).toEqual([
      { id: null, spaceId: spaceSilan, label: "Silan 1 公开发布", monogram: "S" },
      { id: "meetings", label: "会议记录" },
      { id: "m2", label: "11/21 周会" },
    ]);
    expect(crumbs.currentTitle).toBe("迁移专项纪要");

    const unfiledCrumbs = buildNoteBreadcrumbSegments({
      pages,
      summaries,
      spacesById,
      pageId: "hangzhou",
      otherLabel: "其他（随手笔记）",
      untitledLabel: "无标题",
    });
    expect(unfiledCrumbs.space).toBeNull();
    expect(unfiledCrumbs.prefix).toEqual([{ id: null, label: "其他（随手笔记）" }]);
  });

  it("shows the localized untitled label for a brand-new note, never the English fallback", () => {
    const pages = {
      parent: makeNote("parent", ""),
      fresh: makeNote("fresh", "", { parentId: "parent" }),
    };
    const crumbs = buildNoteBreadcrumbSegments({
      pages,
      pageId: "fresh",
      otherLabel: "其他",
      untitledLabel: "无标题",
    });
    expect(crumbs.currentTitle).toBe("无标题");
    expect(crumbs.prefix.at(-1)).toEqual({ id: "parent", label: "无标题" });
    expect(silanNotePageTitle(makeNote("named", "周报"), "无标题")).toBe("周报");
  });

  it("extracts TOC entries for heading blocks", () => {
    const doc = makeNote("doc1", "迁移排查");
    const blocks = [
      createBlock("p1", "text", { content: [{ text: "你写的背景" }], order: 1000 }),
      createBlock("h1", "heading2", { content: [{ text: "修复方案" }], order: 2000 }),
      createBlock("p2", "text", { content: [{ text: "Silan 补的修复记录" }], order: 3000 }),
    ];
    doc.block_tree = { by_id: Object.fromEntries(blocks.map((item) => [item.id, item])) };

    expect(extractNoteTocEntries(doc, "无标题")).toEqual([
      { id: "__title__", level: 0, text: "迁移排查" },
      { id: "h1", level: 2, text: "修复方案" },
    ]);
  });

  it("keeps /notes?pageId= authoritative on load and Back/Forward while bare /notes stays on the index", () => {
    const pageA = SilanWorkObjectId.make("note-a");
    const pageB = SilanWorkObjectId.make("note-b");

    // Initial deep link selects URL pageId over remembered store pageId.
    expect(
      resolveSilanNotesUrlSync({
        urlPageId: pageB,
        storePageId: pageA,
        lastSyncedUrlPageId: undefined,
        hasSyncedOnce: false,
      }),
    ).toEqual({ kind: "sync-store", pageId: pageB });

    // Bare /notes keeps the standalone index instead of redirecting into the remembered page.
    expect(
      resolveSilanNotesUrlSync({
        urlPageId: undefined,
        storePageId: pageA,
        lastSyncedUrlPageId: undefined,
        hasSyncedOnce: false,
      }),
    ).toEqual({ kind: "noop" });

    // Bare /notes with no page stays noop.
    expect(
      resolveSilanNotesUrlSync({
        urlPageId: undefined,
        storePageId: null,
        lastSyncedUrlPageId: undefined,
        hasSyncedOnce: false,
      }),
    ).toEqual({ kind: "noop" });

    // Navigating back to /notes from an open note stays noop on the index.
    expect(
      resolveSilanNotesUrlSync({
        urlPageId: undefined,
        storePageId: pageA,
        lastSyncedUrlPageId: pageA,
        hasSyncedOnce: true,
      }),
    ).toEqual({ kind: "noop" });

    // Browser Back/Forward changes urlPageId -> syncs store without pushing URL again.
    expect(
      resolveSilanNotesUrlSync({
        urlPageId: pageA,
        storePageId: pageB,
        lastSyncedUrlPageId: pageB,
        hasSyncedOnce: true,
      }),
    ).toEqual({ kind: "sync-store", pageId: pageA });

    // In-flight row click updates store to B before router commits urlPageId=B: do not clobber back to A.
    expect(
      resolveSilanNotesUrlSync({
        urlPageId: pageA,
        storePageId: pageB,
        lastSyncedUrlPageId: pageA,
        hasSyncedOnce: true,
      }),
    ).toEqual({ kind: "noop" });

    // Once router catches up to B, stay noop.
    expect(
      resolveSilanNotesUrlSync({
        urlPageId: pageB,
        storePageId: pageB,
        lastSyncedUrlPageId: pageA,
        hasSyncedOnce: true,
      }),
    ).toEqual({ kind: "noop" });
  });

  it("resolves search keyboard actions across arrow highlight movement, Enter open, Cmd/Ctrl+Enter create, and IME composition", () => {
    const hitA = { id: SilanWorkObjectId.make("note-a") };
    const hitB = { id: SilanWorkObjectId.make("note-b") };
    const hitC = { id: SilanWorkObjectId.make("note-c") };
    const base = {
      metaKey: false,
      ctrlKey: false,
      isComposing: false,
      query: "周报",
      hits: [hitA, hitB, hitC],
      activeIndex: 0,
      canWrite: true,
    };

    // Plain Enter opens the highlighted match even when the query is a partial title match.
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "Enter" })).toEqual({
      kind: "open",
      pageId: hitA.id,
    });
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "Enter", activeIndex: 1 })).toEqual({
      kind: "open",
      pageId: hitB.id,
    });
    // Clamps stale activeIndex to the last hit when results shrink.
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "Enter", activeIndex: 9 })).toEqual({
      kind: "open",
      pageId: hitC.id,
    });

    // ArrowDown and ArrowUp move and wrap through matching notes.
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "ArrowDown", activeIndex: 0 })).toEqual(
      { kind: "move", nextIndex: 1 },
    );
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "ArrowDown", activeIndex: 2 })).toEqual(
      { kind: "move", nextIndex: 0 },
    );
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "ArrowUp", activeIndex: 0 })).toEqual({
      kind: "move",
      nextIndex: 2,
    });
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "ArrowUp", activeIndex: 2 })).toEqual({
      kind: "move",
      nextIndex: 1,
    });

    // Cmd+Enter and Ctrl+Enter create a note with the trimmed query when writable.
    expect(
      resolveSilanNotesSearchKeyAction({
        ...base,
        key: "Enter",
        metaKey: true,
        query: "  周报  ",
      }),
    ).toEqual({ kind: "create", title: "周报" });
    expect(
      resolveSilanNotesSearchKeyAction({
        ...base,
        key: "Enter",
        ctrlKey: true,
        hits: [],
      }),
    ).toEqual({ kind: "create", title: "周报" });
    expect(
      resolveSilanNotesSearchKeyAction({
        ...base,
        key: "Enter",
        metaKey: true,
        canWrite: false,
      }),
    ).toEqual({ kind: "noop" });

    // With zero matches, plain Enter and arrows do nothing rather than creating a blank note.
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "Enter", hits: [] })).toEqual({
      kind: "noop",
    });
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "ArrowDown", hits: [] })).toEqual({
      kind: "noop",
    });

    // IME-composing Enter or arrow keys must never act.
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "Enter", isComposing: true })).toEqual({
      kind: "noop",
    });
    expect(
      resolveSilanNotesSearchKeyAction({
        ...base,
        key: "Enter",
        metaKey: true,
        isComposing: true,
      }),
    ).toEqual({ kind: "noop" });
    expect(
      resolveSilanNotesSearchKeyAction({
        ...base,
        key: "ArrowDown",
        isComposing: true,
      }),
    ).toEqual({ kind: "noop" });

    // Escape clears a non-empty query; empty query ignores navigation keys.
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "Escape" })).toEqual({ kind: "clear" });
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "Escape", query: "" })).toEqual({
      kind: "noop",
    });
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "Enter", query: "   " })).toEqual({
      kind: "noop",
    });
  });

  it("resolves new-note target space from the active index filter with explicit overrides and missing-space fallback", () => {
    const spaceA = SilanSpaceId.make("space-a");
    const spaceB = SilanSpaceId.make("space-b");
    const deletedSpace = SilanSpaceId.make("space-deleted");
    const knownSpaceIds = new Set([spaceA, spaceB]);

    expect(
      resolveNewNoteTargetSpaceId({
        spaceFilter: { kind: "all" },
        knownSpaceIds,
      }),
    ).toBeNull();

    expect(
      resolveNewNoteTargetSpaceId({
        spaceFilter: { kind: "other" },
        knownSpaceIds,
      }),
    ).toBeNull();

    expect(
      resolveNewNoteTargetSpaceId({
        spaceFilter: { kind: "space", spaceId: spaceA },
        knownSpaceIds,
      }),
    ).toBe(spaceA);

    expect(
      resolveNewNoteTargetSpaceId({
        spaceFilter: { kind: "space", spaceId: deletedSpace },
        knownSpaceIds,
      }),
    ).toBeNull();

    expect(
      resolveNewNoteTargetSpaceId({
        spaceFilter: { kind: "space", spaceId: spaceA },
        knownSpaceIds,
        explicitSpaceId: spaceB,
      }),
    ).toBe(spaceB);

    expect(
      resolveNewNoteTargetSpaceId({
        spaceFilter: { kind: "space", spaceId: spaceA },
        knownSpaceIds,
        explicitSpaceId: null,
      }),
    ).toBeNull();
  });
});
