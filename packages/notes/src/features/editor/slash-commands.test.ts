import { describe, expect, it } from "vite-plus/test";

import { notesTranslator } from "../../i18n/notes-i18n.ts";
import { slashQueryAt } from "./inline-markdown.ts";
import { slashCommands } from "./slash-commands.ts";

const zh = notesTranslator("zh");
const en = notesTranslator("en");
const ids = (query: string, options: Parameters<typeof slashCommands>[1]) =>
  slashCommands(query, options).map((command) => command.id);

const AI_IDS = ["ai-rewrite", "ai-expand", "ai-summarize", "ai-organize"];

describe("slash commands", () => {
  it.each([
    ["en", en],
    ["zh", zh],
  ] as const)("/ai lists the four AI commands, and only them, in %s", (_locale, t) => {
    expect(ids("ai", { t, ai: true })).toEqual(AI_IDS);
    // "ai" is not the "ai" inside "plain": Text never answers it.
    expect(ids("ai", { t, ai: true })).not.toContain("text");
  });

  it("offers no AI commands where the host cannot run them", () => {
    expect(ids("ai", { t: zh, ai: false })).toEqual([]);
    expect(ids("", { t: zh }).some((id) => id.startsWith("ai-"))).toBe(false);
    expect(ids("", { t: zh, ai: true }).filter((id) => id.startsWith("ai-"))).toEqual(AI_IDS);
  });

  it.each([
    ["改写", "ai-rewrite"],
    ["扩写", "ai-expand"],
    ["总结", "ai-summarize"],
    ["整理", "ai-organize"],
    ["rewrite", "ai-rewrite"],
    ["summar", "ai-summarize"],
    ["ai 改写", "ai-rewrite"],
    ["待办", "todo"],
    ["引用", "quote"],
    ["代码", "code"],
    ["表格", "table"],
    ["分割线", "divider"],
    ["h1", "heading1"],
    ["todo", "todo"],
    ["quote", "quote"],
    ["divider", "divider"],
  ])("/%s finds %s first in zh", (query, id) => {
    expect(ids(query, { t: zh, ai: true })[0]).toBe(id);
  });

  it.each([
    ["改写", "ai-rewrite"],
    ["标题", "heading1"],
    ["列表", "bullet"],
    ["h2", "heading2"],
    ["todo", "todo"],
  ])("/%s finds %s first in en", (query, id) => {
    expect(ids(query, { t: en, ai: true })[0]).toBe(id);
  });

  it("finds all three headings for /标题 and both lists for /列表", () => {
    expect(ids("标题", { t: zh }).slice(0, 3)).toEqual(["heading1", "heading2", "heading3"]);
    expect(ids("列表", { t: zh }).slice(0, 2)).toEqual(["bullet", "numbered"]);
  });

  it("ranks the label as shown: /待办 matches 待办清单 by its Chinese label", () => {
    const [todo] = slashCommands("待办", { t: zh });
    expect(todo?.id).toBe("todo");
    expect(zh(todo!.label)).toBe("待办清单");
  });

  it("returns each group in one run, so arrow keys walk the menu as drawn", () => {
    for (const query of ["", "ai", "表", "list", "data", "view"]) {
      const groups = slashCommands(query, { t: zh, ai: true }).map((command) => command.group);
      const runs = groups.filter((group, index) => group !== groups[index - 1]);
      expect(new Set(runs).size).toBe(runs.length);
    }
  });

  it("keeps substring matches for longer queries", () => {
    expect(ids("view", { t: en })).toContain("table-view");
    expect(ids("able", { t: en })).toContain("table");
  });
});

describe("slashQueryAt", () => {
  it.each([
    ["/ai", 3, { from: 0, query: "ai" }],
    ["、改写", 3, { from: 0, query: "改写" }],
    ["说明 /总结", 6, { from: 3, query: "总结" }],
    ["说明 、整理", 6, { from: 3, query: "整理" }],
    ["苹果、香蕉", 5, null],
    ["https://x.dev/a", 15, null],
    ["a/b", 3, null],
  ] as const)("reads %j at %i", (text, caret, expected) => {
    expect(slashQueryAt(text, caret)).toEqual(expected);
  });
});
