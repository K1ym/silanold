import { describe, expect, it } from "vite-plus/test";

import {
  canCommitSilanRewrite,
  clampSilanAiSource,
  stripSilanAiMetaChatter,
} from "./silanNotesAi.logic";

describe("stripSilanAiMetaChatter", () => {
  it.each([
    ["好的，以下是改写后的内容：\n本周完成了三项交付。", "本周完成了三项交付。"],
    ["好的！以下是改写后的内容：本周完成了三项交付。", "本周完成了三项交付。"],
    ["当然，这是扩写后的版本：\n\n第一段。\n\n第二段。", "第一段。\n\n第二段。"],
    ["以下为总结：\n- 要点一\n- 要点二", "- 要点一\n- 要点二"],
    ["好的。\n本周完成了三项交付。", "本周完成了三项交付。"],
    ["本周完成了三项交付。\n\n希望对你有帮助！", "本周完成了三项交付。"],
    ["本周完成了三项交付。\n如需进一步调整，请告诉我。", "本周完成了三项交付。"],
    ["Sure! Here's the rewritten passage:\nWe shipped three things.", "We shipped three things."],
    ["Here is a summary:\n- One\n- Two", "- One\n- Two"],
    ["We shipped three things.\n\nLet me know if you want changes.", "We shipped three things."],
    ["```\n本周完成了三项交付。\n```", "本周完成了三项交付。"],
    ["```markdown\n- 要点一\n- 要点二\n```", "- 要点一\n- 要点二"],
    ["好的，以下是整理后的要点：\n```md\n- 要点一\n```", "- 要点一"],
    ["“本周完成了三项交付。”", "本周完成了三项交付。"],
    ['"We shipped three things."', "We shipped three things."],
    ["  本周完成了三项交付。  ", "本周完成了三项交付。"],
  ])("cleans %j", (raw, cleaned) => {
    expect(stripSilanAiMetaChatter(raw)).toBe(cleaned);
  });

  it.each([
    "这是我们的目标：把交付周期缩短一半。",
    "以下几点需要注意：预算、人手、时间。",
    "Here we go: the plan has three steps.",
    "如有问题请随时联系客服。",
    "希望这个项目对大家有帮助。",
    "```python\nprint('hi')\n```",
    "他说“好的”，然后离开了。",
  ])("leaves the passage's own words alone: %j", (passage) => {
    expect(stripSilanAiMetaChatter(passage)).toBe(passage);
  });

  it("never strips an answer down to nothing", () => {
    expect(stripSilanAiMetaChatter("好的，以下是改写后的内容：")).toBe(
      "好的，以下是改写后的内容：",
    );
  });
});

describe("clampSilanAiSource", () => {
  it("keeps text under the limit and cuts longer text on a character boundary", () => {
    expect(clampSilanAiSource("短句", 64)).toBe("短句");
    // Each Chinese character is 3 bytes of UTF-8: 10 bytes hold 3 of them.
    expect(clampSilanAiSource("一二三四五", 10)).toBe("一二三");
    expect(clampSilanAiSource("ab😀cd", 5)).toBe("ab");
    expect(
      new TextEncoder().encode(clampSilanAiSource("汉".repeat(9000))).length,
    ).toBeLessThanOrEqual(16_000);
  });
});

describe("canCommitSilanRewrite", () => {
  it.each([
    ["a ready preview", { status: "ready", preview: "新内容" }, null, true],
    ["a preview already being written", { status: "ready", preview: "新内容" }, "k1", false],
    ["a preview still loading", { status: "loading", preview: "" }, null, false],
    ["a preview already written", { status: "applied", preview: "新内容" }, null, false],
    ["a failed preview", { status: "error", preview: "" }, null, false],
    ["a blank preview", { status: "ready", preview: "  " }, null, false],
  ] as const)("%s → %s", (_case, morph, inFlight, expected) => {
    expect(canCommitSilanRewrite(morph, inFlight, "k1")).toBe(expected);
  });

  it("refuses with no preview at all", () => {
    expect(canCommitSilanRewrite(null, null, "k1")).toBe(false);
  });
});
