import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { createBlock, newPage } from "@t3tools/notes/core/block-tree";
import { describe, expect, it } from "vite-plus/test";

import { SILAN_NOTE_PINNED_PROP } from "./silanNotes.logic";
import {
  buildRestoreSilanBlockMutations,
  captureSilanBlockDeleteSnapshot,
  computeInPlaceWritebackBlockChanges,
  computeSelectionToolbarPosition,
  isSilanRunTargetingNote,
  mergeRestoredSilanBlockAuthors,
  resolveSilanNoteAuthorship,
} from "./silanNotesEditing.logic";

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

describe("silanNotesEditing.logic", () => {
  it("resolves three-party authorship with unreviewed Silan marks that clear on review or user edits", () => {
    const doc = makeNote("doc1", "迁移排查");
    const blocks = [
      createBlock("p1", "text", { content: [{ text: "你写的背景" }], order: 1000 }),
      createBlock("h1", "heading2", { content: [{ text: "修复方案" }], order: 2000 }),
      createBlock("p2", "text", { content: [{ text: "Silan 补的修复记录" }], order: 3000 }),
      createBlock("p3", "text", { content: [{ text: "林墨补的 SQLite 说明" }], order: 4000 }),
    ];
    doc.block_tree = { by_id: Object.fromEntries(blocks.map((item) => [item.id, item])) };

    const principal = SilanPrincipalId.make("owner");
    const botId = SilanBotId.make("bot-linmo");
    const blockAuthors = new Map([
      [
        "p1",
        {
          id: "p1",
          revision: SilanRevision.make(1),
          data: blocks[0]!,
          createdBy: { principalId: principal, actor: "client" as const },
          updatedBy: { principalId: principal, actor: "client" as const },
        },
      ],
      [
        "p2",
        {
          id: "p2",
          revision: SilanRevision.make(3),
          data: blocks[2]!,
          createdBy: { principalId: principal, actor: "silan" as const },
          updatedBy: { principalId: principal, actor: "silan" as const },
        },
      ],
      [
        "p3",
        {
          id: "p3",
          revision: SilanRevision.make(4),
          data: blocks[3]!,
          createdBy: { principalId: principal, actor: "silan" as const },
          updatedBy: { principalId: principal, actor: "silan" as const },
          botAuthorId: botId,
        },
      ],
    ]);

    const summary = {
      id: SilanWorkObjectId.make("doc1"),
      kind: "note" as const,
      environmentId: EnvironmentId.make("env-1"),
      ownerScope: SilanScopeId.make("owner"),
      revision: SilanRevision.make(4),
      lifecycle: "active" as const,
      readOnly: false,
      title: "迁移排查",
      createdAt: "2026-11-24T10:00:00.000Z",
      updatedAt: "2026-11-24T14:20:00.000Z",
      createdBy: { principalId: principal, actor: "client" as const },
      updatedBy: { principalId: principal, actor: "silan" as const },
      participants: [],
    };

    const unreviewed = resolveSilanNoteAuthorship({
      page: doc,
      summary,
      blockAuthors,
      reviewedByBlockId: {},
      botNamesById: new Map([[botId, "林墨"]]),
    });
    expect(unreviewed.unreviewedSilanBlockIds).toEqual(["p2"]);
    expect(unreviewed.byBlockId.get("p2")).toMatchObject({ kind: "silan", unreviewed: true });
    expect(unreviewed.byBlockId.get("p3")).toMatchObject({ kind: "bot", botName: "林墨" });

    // Once reviewed at revision >= 3, p2's ochre marker clears unless Silan edits it again.
    const reviewed = resolveSilanNoteAuthorship({
      page: doc,
      summary,
      blockAuthors,
      reviewedByBlockId: { p2: 3 },
      botNamesById: new Map([[botId, "林墨"]]),
    });
    expect(reviewed.unreviewedSilanBlockIds).toEqual([]);
    expect(reviewed.byBlockId.get("p2")?.unreviewed).toBe(false);

    // Notes newly created by Silan (e.g. Bot skill note via createPage rev 1 empty _root +
    // importMarkdown rev 2 body) must NOT treat their initial blocks as unreviewed edits.
    const skillDoc = makeNote("skill-qa", "质量核查员 · 它的本事");
    const emptyRootBlock = createBlock("root-skill-qa", "text", { content: [], order: 500 });
    const skillBlocks = [
      emptyRootBlock,
      createBlock("s1", "text", { content: [{ text: "负责回归检查与发布前核对" }], order: 1000 }),
      createBlock("s2", "text", { content: [{ text: "不直接改动生产配置" }], order: 2000 }),
    ];
    skillDoc.block_tree = {
      by_id: Object.fromEntries(skillBlocks.map((item) => [item.id, item])),
    };
    type BlockAuthorEntry = Parameters<
      typeof resolveSilanNoteAuthorship
    >[0]["blockAuthors"] extends ReadonlyMap<string, infer V> | undefined
      ? V
      : never;
    const skillAuthors = new Map<string, BlockAuthorEntry>([
      [
        "root-skill-qa",
        {
          revision: SilanRevision.make(1),
          createdBy: { principalId: principal, actor: "silan" as const },
          updatedBy: { principalId: principal, actor: "silan" as const },
        },
      ],
      [
        "s1",
        {
          revision: SilanRevision.make(2),
          createdBy: { principalId: principal, actor: "silan" as const },
          updatedBy: { principalId: principal, actor: "silan" as const },
        },
      ],
      [
        "s2",
        {
          revision: SilanRevision.make(2),
          createdBy: { principalId: principal, actor: "silan" as const },
          updatedBy: { principalId: principal, actor: "silan" as const },
        },
      ],
    ]);
    const skillSummary = {
      ...summary,
      id: SilanWorkObjectId.make("skill-qa"),
      title: "质量核查员 · 它的本事",
      revision: SilanRevision.make(2),
      createdBy: { principalId: principal, actor: "silan" as const },
      updatedBy: { principalId: principal, actor: "silan" as const },
      participants: [{ principalId: principal, actor: "silan" as const }],
    };

    const freshSilanNote = resolveSilanNoteAuthorship({
      page: skillDoc,
      summary: skillSummary,
      blockAuthors: skillAuthors,
      reviewedByBlockId: {},
      botNamesById: new Map(),
    });
    expect(freshSilanNote.unreviewedSilanBlockIds).toEqual([]);
    expect(freshSilanNote.byBlockId.get("s1")?.unreviewed).toBe(false);
    expect(freshSilanNote.byBlockId.get("s2")?.unreviewed).toBe(false);

    // After the user edits s1 (rev 3), untouched initial block s2 (rev 2) stays reviewed,
    // while a later Silan edit on s2 (rev 4) is flagged for review.
    const afterUserEditAuthors = new Map(skillAuthors);
    afterUserEditAuthors.set("s1", {
      ...skillAuthors.get("s1")!,
      revision: SilanRevision.make(3),
      updatedBy: { principalId: principal, actor: "client" as const },
    });
    const afterUserEditSummary = {
      ...skillSummary,
      revision: SilanRevision.make(3),
      updatedBy: { principalId: principal, actor: "client" as const },
      participants: [
        { principalId: principal, actor: "silan" as const },
        { principalId: principal, actor: "client" as const },
      ],
    };
    expect(
      resolveSilanNoteAuthorship({
        page: skillDoc,
        summary: afterUserEditSummary,
        blockAuthors: afterUserEditAuthors,
        reviewedByBlockId: {},
        botNamesById: new Map(),
      }).unreviewedSilanBlockIds,
    ).toEqual([]);

    const afterLaterSilanEditAuthors = new Map(afterUserEditAuthors);
    afterLaterSilanEditAuthors.set("s2", {
      ...skillAuthors.get("s2")!,
      revision: SilanRevision.make(4),
      updatedBy: { principalId: principal, actor: "silan" as const },
    });
    expect(
      resolveSilanNoteAuthorship({
        page: skillDoc,
        summary: { ...afterUserEditSummary, revision: SilanRevision.make(4) },
        blockAuthors: afterLaterSilanEditAuthors,
        reviewedByBlockId: {},
        botNamesById: new Map(),
      }).unreviewedSilanBlockIds,
    ).toEqual(["s2"]);
  });

  it("replaces an anchored excerpt in place and re-homes its children under the reply's last block", () => {
    const a = createBlock("a", "text", { order: 1, content: [{ text: "a" }] });
    const b = createBlock("b", "text", { order: 2, content: [{ text: "b" }] });
    const b1 = createBlock("b1", "text", {
      parent_id: "b",
      order: 1,
      content: [{ text: "child" }],
    });
    const c = createBlock("c", "text", { order: 3, content: [{ text: "c" }] });
    const x = createBlock("x", "text", { content: [{ text: "reply x" }] });
    const y = createBlock("y", "text", { content: [{ text: "reply y" }] });
    const y1 = createBlock("y1", "text", {
      parent_id: "y",
      content: [{ text: "reply child" }],
    });
    const changes = computeInPlaceWritebackBlockChanges({
      tree: { by_id: { a, b, b1, c } },
      blockIds: ["b"],
      fragment: { by_id: { x, y, y1 } },
    });
    expect(changes).not.toBeNull();
    expect(
      changes!.filter((change) => change.action === "delete").map((change) => change.blockId),
    ).toEqual(["b"]);
    const putById = new Map(
      changes!
        .filter((change) => change.action === "put")
        .map((change) => [change.block.id, change.block]),
    );
    expect(putById.has("a")).toBe(false);
    expect(putById.has("c")).toBe(false);
    const placedX = putById.get("x")!;
    const placedY = putById.get("y")!;
    expect(placedX.parent_id).toBeNull();
    expect(placedX.order).toBeGreaterThan(a.order);
    expect(placedY.order).toBeGreaterThan(placedX.order);
    expect(placedY.order).toBeLessThan(c.order);
    expect(putById.get("b1")!.parent_id).toBe("y");
    expect(putById.get("y1")!.parent_id).toBe("y");
  });

  it("places the expanded selection rewrite card strictly above or below the selection so selected text stays visible", () => {
    const above = computeSelectionToolbarPosition({
      anchor: { left: 300, top: 500, bottom: 524 },
      width: 428,
      height: 180,
      viewportWidth: 1280,
      viewportHeight: 800,
    });
    expect(above.placement).toBe("above");
    expect(above.top + 180).toBeLessThanOrEqual(500 - 8);

    const below = computeSelectionToolbarPosition({
      anchor: { left: 300, top: 100, bottom: 124 },
      width: 428,
      height: 180,
      viewportWidth: 1280,
      viewportHeight: 800,
    });
    expect(below.placement).toBe("below");
    expect(below.top).toBeGreaterThanOrEqual(124 + 8);
  });

  it("reports Silan as writing only when an active run targets the current note pageId", () => {
    const pageA = SilanWorkObjectId.make("note-a");
    const pageB = SilanWorkObjectId.make("note-b");

    // Unrelated running conversation must not show "She's writing" on any note.
    expect(
      isSilanRunTargetingNote({
        pageId: pageA,
        run: { status: "running", activity: [] },
      }),
    ).toBe(false);

    // Running turn targeting a different note must not show on pageA.
    expect(
      isSilanRunTargetingNote({
        pageId: pageA,
        run: {
          status: "running",
          activity: [
            {
              kind: "note",
              tool: "appendToNote",
              objectId: pageB,
              revision: SilanRevision.make(2),
            },
          ],
        },
        inputMessageNoteObjectId: pageB,
      }),
    ).toBe(false);

    // Running turn with note activity for pageA -> true.
    expect(
      isSilanRunTargetingNote({
        pageId: pageA,
        run: {
          status: "running",
          activity: [
            {
              kind: "note",
              tool: "appendToNote",
              objectId: pageA,
              revision: SilanRevision.make(3),
            },
          ],
        },
      }),
    ).toBe(true);

    // Running turn whose input message references pageA -> true.
    expect(
      isSilanRunTargetingNote({
        pageId: pageA,
        run: { status: "running", activity: [] },
        inputMessageNoteObjectId: pageA,
      }),
    ).toBe(true);

    // Running turn with an in-flight note write tool targeting pageA -> true.
    expect(
      isSilanRunTargetingNote({
        pageId: pageA,
        run: { status: "running", activity: [] },
        activeTools: [{ tool: "appendToNote", target: pageA }],
      }),
    ).toBe(true);

    // Completed run targeting pageA -> false.
    expect(
      isSilanRunTargetingNote({
        pageId: pageA,
        run: {
          status: "completed",
          activity: [
            {
              kind: "note",
              tool: "appendToNote",
              objectId: pageA,
              revision: SilanRevision.make(3),
            },
          ],
        },
        inputMessageNoteObjectId: pageA,
      }),
    ).toBe(false);
  });

  it("snapshots a Silan-authored block for delete or clear and restores its content, order, and authorship mark until edited or kept", () => {
    const doc = makeNote("doc-b04", "发布前检查清单");
    const first = createBlock("b1", "text", {
      content: [{ text: "核心路径回归需覆盖本地与远程连接两种模式。" }],
      order: 1000,
    });
    const silanBlock = createBlock("b2", "text", {
      content: [{ text: "灰度前先核对桌面与网页端协议版本一致。" }],
      order: 2000,
    });
    const last = createBlock("b3", "text", {
      content: [{ text: "数据库迁移验证由自动化测试覆盖。" }],
      order: 3000,
    });
    doc.block_tree = { by_id: { b1: first, b2: silanBlock, b3: last } };

    const principal = SilanPrincipalId.make("owner");
    const silanAuthor = { principalId: principal, actor: "silan" as const };
    const clientAuthor = { principalId: principal, actor: "client" as const };
    const originalAuthorRecord = {
      revision: SilanRevision.make(3),
      createdBy: silanAuthor,
      updatedBy: silanAuthor,
    };

    const snapshot = captureSilanBlockDeleteSnapshot({
      page: doc,
      blockId: "b2",
      blockAuthor: originalAuthorRecord,
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot!.strategy).toBe("delete");
    expect(snapshot!.deleteMutations).toEqual([{ action: "delete", blockId: "b2" }]);
    expect(snapshot!.block.order).toBe(2000);
    expect(snapshot!.block.parent_id).toBeNull();
    expect(snapshot!.authorRecord).toEqual(originalAuthorRecord);

    // Mutating the live block after snapshotting must not corrupt the snapshot.
    silanBlock.content = [{ text: "mutated" }];
    const restoreMutations = buildRestoreSilanBlockMutations(snapshot!);
    expect(restoreMutations).toEqual([
      {
        action: "put",
        block: expect.objectContaining({
          id: "b2",
          parent_id: null,
          order: 2000,
          content: [{ text: "灰度前先核对桌面与网页端协议版本一致。" }],
        }),
      },
    ]);

    // After client delete+re-insert, editor.blockAuthors loses b2 or marks it as client-updated.
    // Merging the restored authorship keeps the Silan ochre mark until the user edits or keeps it.
    const restoredBlock =
      restoreMutations[0]!.action === "put" ? restoreMutations[0]!.block : first;
    const restoredDoc = {
      ...doc,
      block_tree: { by_id: { b1: first, b2: restoredBlock, b3: last } },
    };
    const clientOnlyAuthors = new Map([
      ["b1", { revision: SilanRevision.make(1), createdBy: clientAuthor, updatedBy: clientAuthor }],
      ["b2", { revision: SilanRevision.make(4), createdBy: silanAuthor, updatedBy: clientAuthor }],
      ["b3", { revision: SilanRevision.make(1), createdBy: clientAuthor, updatedBy: clientAuthor }],
    ]);
    const restoredAuthorsMap = {
      b2: {
        contentSignature: snapshot!.contentSignature,
        authorRecord: snapshot!.authorRecord!,
      },
    };
    const mergedAuthors = mergeRestoredSilanBlockAuthors({
      page: restoredDoc,
      blockAuthors: clientOnlyAuthors,
      restoredAuthors: restoredAuthorsMap,
    });
    const summary = {
      id: SilanWorkObjectId.make("doc-b04"),
      kind: "note" as const,
      environmentId: EnvironmentId.make("env-1"),
      ownerScope: SilanScopeId.make("owner"),
      revision: SilanRevision.make(4),
      lifecycle: "active" as const,
      readOnly: false,
      title: "发布前检查清单",
      createdAt: "2026-11-24T10:00:00.000Z",
      updatedAt: "2026-11-24T14:20:00.000Z",
      createdBy: clientAuthor,
      updatedBy: clientAuthor,
      participants: [clientAuthor, silanAuthor],
    };
    const resolvedAfterUndo = resolveSilanNoteAuthorship({
      page: restoredDoc,
      summary,
      blockAuthors: mergedAuthors,
      reviewedByBlockId: {},
      botNamesById: new Map(),
    });
    expect(resolvedAfterUndo.unreviewedSilanBlockIds).toEqual(["b2"]);
    expect(resolvedAfterUndo.byBlockId.get("b2")).toMatchObject({
      kind: "silan",
      revision: 3,
      unreviewed: true,
    });

    // Editing the restored block clears the restored Silan authorship marker automatically.
    const userEditedDoc = {
      ...restoredDoc,
      block_tree: {
        by_id: {
          ...restoredDoc.block_tree.by_id,
          b2: { ...restoredBlock, content: [{ text: "用户手动修改了这段。" }] },
        },
      },
    };
    const mergedAfterEdit = mergeRestoredSilanBlockAuthors({
      page: userEditedDoc,
      blockAuthors: clientOnlyAuthors,
      restoredAuthors: restoredAuthorsMap,
    });
    expect(
      resolveSilanNoteAuthorship({
        page: userEditedDoc,
        summary,
        blockAuthors: mergedAfterEdit,
        reviewedByBlockId: {},
        botNamesById: new Map(),
      }).unreviewedSilanBlockIds,
    ).toEqual([]);

    // A block with children clears content instead of deleting the block so children stay attached,
    // and Undo restores the cleared content in place.
    const child = createBlock("b2-child", "text", {
      parent_id: "b2",
      content: [{ text: "子项" }],
      order: 1000,
    });
    const parentDoc = {
      ...restoredDoc,
      block_tree: { by_id: { b1: first, b2: restoredBlock, "b2-child": child } },
    };
    const parentSnapshot = captureSilanBlockDeleteSnapshot({
      page: parentDoc,
      blockId: "b2",
      blockAuthor: originalAuthorRecord,
    });
    expect(parentSnapshot?.strategy).toBe("clear");
    expect(parentSnapshot?.deleteMutations).toEqual([
      { action: "put", block: expect.objectContaining({ id: "b2", content: [] }) },
    ]);
    expect(buildRestoreSilanBlockMutations(parentSnapshot!)).toEqual([
      {
        action: "put",
        block: expect.objectContaining({
          id: "b2",
          content: [{ text: "灰度前先核对桌面与网页端协议版本一致。" }],
        }),
      },
    ]);
  });
});
