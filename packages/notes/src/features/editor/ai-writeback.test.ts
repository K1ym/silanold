import { describe, expect, it } from "vite-plus/test";

import { BLOCK_ORDER_STEP, createBlock, orderedBlocks } from "../../core/block-tree.ts";
import { inlineFromText, inlinePlainText } from "../../core/inline-content.ts";
import type { Block, BlockTree } from "../../core/types.ts";
import { planRewrite, rewriteStillApplied, rewriteTargetText } from "./ai-writeback.ts";
import { applyEditorTransaction } from "./editor-commands.ts";

function tree(...blocks: Block[]): BlockTree {
  return { by_id: Object.fromEntries(blocks.map((block) => [block.id, block])) };
}

function line(id: string, text: string, order: number, kind: Block["kind"] = "text"): Block {
  return createBlock(id, kind, { order: order * BLOCK_ORDER_STEP, content: inlineFromText(text) });
}

function newIds() {
  let next = 0;
  return () => `new_${++next}`;
}

function texts(target: BlockTree): string[] {
  return orderedBlocks(target).map((block) => `${block.kind}:${inlinePlainText(block.content)}`);
}

const base = tree(
  line("a", "开场白", 1, "heading2"),
  line("b", "这段话写得有点啰嗦，需要改写。", 2),
  line("c", "结尾", 3),
);

describe("planRewrite", () => {
  it("replaces a whole line with one paragraph and keeps what the line is", () => {
    const plan = planRewrite(
      base,
      { ranges: [{ blockId: "a", start: 0, end: 3 }], expected: "开场白", wholeBlock: true },
      "新的开场",
      { newId: newIds() },
    );
    expect(plan.status).toBe("ready");
    if (plan.status !== "ready") return;
    const after = applyEditorTransaction(base, plan.transaction);
    expect(texts(after)).toEqual([
      "heading2:新的开场",
      "text:这段话写得有点啰嗦，需要改写。",
      "text:结尾",
    ]);
  });

  it("lets a multi-line result take the line's seat in order, the first keeping its id", () => {
    const plan = planRewrite(
      base,
      {
        ranges: [{ blockId: "b", start: 0, end: 15 }],
        expected: "这段话写得有点啰嗦，需要改写。",
        wholeBlock: true,
      },
      "- 要点一\n- 要点二\n- 要点三",
      { newId: newIds() },
    );
    expect(plan.status).toBe("ready");
    if (plan.status !== "ready") return;
    const after = applyEditorTransaction(base, plan.transaction);
    expect(texts(after)).toEqual([
      "heading2:开场白",
      "bullet:要点一",
      "bullet:要点二",
      "bullet:要点三",
      "text:结尾",
    ]);
    expect(after.by_id.b?.kind).toBe("bullet");
  });

  it("fills an empty line from a note-wide request", () => {
    const withEmpty = tree(...Object.values(base.by_id), line("d", "", 4));
    const plan = planRewrite(
      withEmpty,
      { ranges: [{ blockId: "d", start: 0, end: 0 }], expected: "", wholeBlock: true },
      "总结：开场、改写、结尾。",
      { newId: newIds() },
    );
    expect(plan.status).toBe("ready");
    if (plan.status !== "ready") return;
    expect(texts(applyEditorTransaction(withEmpty, plan.transaction)).at(-1)).toBe(
      "text:总结：开场、改写、结尾。",
    );
  });

  it("replaces only the selected words inside a line", () => {
    const plan = planRewrite(
      base,
      { ranges: [{ blockId: "b", start: 5, end: 9 }], expected: "有点啰嗦" },
      "略显冗长",
      { newId: newIds() },
    );
    expect(plan.status).toBe("ready");
    if (plan.status !== "ready") return;
    expect(inlinePlainText(applyEditorTransaction(base, plan.transaction).by_id.b!.content)).toBe(
      "这段话写得略显冗长，需要改写。",
    );
  });

  it("joins a selection across lines into one line", () => {
    const plan = planRewrite(
      base,
      {
        ranges: [
          { blockId: "b", start: 0, end: 15 },
          { blockId: "c", start: 0, end: 2 },
        ],
        expected: "这段话写得有点啰嗦，需要改写。\n结尾",
      },
      "精简后的一段。",
      { newId: newIds() },
    );
    expect(plan.status).toBe("ready");
    if (plan.status !== "ready") return;
    expect(texts(applyEditorTransaction(base, plan.transaction))).toEqual([
      "heading2:开场白",
      "text:精简后的一段。",
    ]);
  });

  it("is idempotent: the same result applied again writes nothing, so no line is doubled", () => {
    const target = {
      ranges: [{ blockId: "b", start: 0, end: 15 }],
      expected: "这段话写得有点啰嗦，需要改写。",
      wholeBlock: true,
    };
    const first = planRewrite(base, target, "- 要点一\n- 要点二", { newId: newIds() });
    expect(first.status).toBe("ready");
    if (first.status !== "ready") return;
    const after = applyEditorTransaction(base, first.transaction);
    const second = planRewrite(after, target, "- 要点一\n- 要点二", { newId: newIds() });
    expect(second.status).toBe("changed");
    expect(Object.keys(after.by_id)).toHaveLength(4);
  });

  it.each([
    ["the line changed meanwhile", "这段话已经被别人改过了。", "changed"],
    ["the result is blank", null, "empty"],
  ] as const)("writes nothing when %s", (_case, edited, status) => {
    const current = edited
      ? applyEditorTransaction(base, {
          mutations: [
            { action: "put", block: { ...base.by_id.b!, content: inlineFromText(edited) } },
          ],
        })
      : base;
    const plan = planRewrite(
      current,
      {
        ranges: [{ blockId: "b", start: 0, end: 15 }],
        expected: "这段话写得有点啰嗦，需要改写。",
        wholeBlock: true,
      },
      edited ? "新的内容" : "  \n ",
      { newId: newIds() },
    );
    expect(plan.status).toBe(status);
  });

  it("writes nothing when the line is gone", () => {
    const plan = planRewrite(
      base,
      { ranges: [{ blockId: "gone", start: 0, end: 1 }], expected: "x", wholeBlock: true },
      "新的内容",
      { newId: newIds() },
    );
    expect(plan.status).toBe("missing");
  });

  it("undoes back to the exact blocks it replaced, and only while they still read as written", () => {
    const plan = planRewrite(
      base,
      {
        ranges: [{ blockId: "b", start: 0, end: 15 }],
        expected: "这段话写得有点啰嗦，需要改写。",
        wholeBlock: true,
      },
      "- 要点一\n- 要点二",
      { newId: newIds() },
    );
    expect(plan.status).toBe("ready");
    if (plan.status !== "ready") return;
    const after = applyEditorTransaction(base, plan.transaction);
    expect(rewriteStillApplied(after, plan.applied)).toBe(true);
    expect(applyEditorTransaction(after, plan.undo)).toEqual(base);

    const editedAfter = applyEditorTransaction(after, {
      mutations: [{ action: "put", block: { ...after.by_id.b!, content: inlineFromText("手改") } }],
    });
    expect(rewriteStillApplied(editedAfter, plan.applied)).toBe(false);
  });
});

describe("rewriteTargetText", () => {
  it("reads a whole line whole, and a selection as its worded lines", () => {
    expect(
      rewriteTargetText(base, {
        ranges: [{ blockId: "c", start: 0, end: 0 }],
        expected: "",
        wholeBlock: true,
      }),
    ).toBe("结尾");
    expect(
      rewriteTargetText(base, {
        ranges: [
          { blockId: "a", start: 0, end: 3 },
          { blockId: "c", start: 0, end: 0 },
        ],
        expected: "",
      }),
    ).toBe("开场白");
  });
});
