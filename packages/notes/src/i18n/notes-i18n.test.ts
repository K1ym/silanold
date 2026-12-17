// @effect-diagnostics nodeBuiltinImport:off -- Scans the package sources from disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { describe, expect, it } from "vite-plus/test";

import { BLOCK_DEFINITIONS } from "../features/editor/block-registry.tsx";
import { slashCommands } from "../features/editor/slash-commands.ts";
import { notesTranslator, resolveNotesLocale, translateNotes } from "./notes-i18n.ts";
import { NOTES_ZH_GROUPS } from "./zh/index.ts";

const slots = (text: string) =>
  [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).toSorted();

describe("notes i18n", () => {
  it.each([
    ["zh", "zh"],
    ["zh-CN", "zh"],
    ["zh_Hans", "zh"],
    ["ZH-tw", "zh"],
    ["en", "en"],
    ["en-US", "en"],
    ["", "en"],
    [null, "en"],
    [undefined, "en"],
    ["zhx", "en"],
  ] as const)("reads %j as %s", (raw, locale) => {
    expect(resolveNotesLocale(raw)).toBe(locale);
  });

  it("translates in zh, keeps English in en, and fills slots in both", () => {
    expect(translateNotes("zh", "Add cover")).toBe("添加封面");
    expect(translateNotes("en", "Add cover")).toBe("Add cover");
    expect(translateNotes("zh", "Moved to {name}", { name: "周报" })).toBe("已移动到「周报」");
    expect(translateNotes("en", "Moved to {name}", { name: "Weekly" })).toBe("Moved to Weekly");
    // Text with no catalog entry falls back to English rather than going blank.
    expect(notesTranslator("zh")("Not in any catalog")).toBe("Not in any catalog");
  });

  it("gives a shared English text the same Chinese in every catalog", () => {
    const seen = new Map<string, string>();
    const conflicts: string[] = [];
    for (const catalog of NOTES_ZH_GROUPS) {
      for (const [english, chinese] of Object.entries(catalog)) {
        const earlier = seen.get(english);
        if (earlier !== undefined && earlier !== chinese) conflicts.push(english);
        seen.set(english, chinese);
      }
    }
    expect(conflicts).toEqual([]);
  });

  it("keeps every {slot} of the English text in its Chinese", () => {
    const mismatched = NOTES_ZH_GROUPS.flatMap((catalog) =>
      Object.entries(catalog)
        .filter(([english, chinese]) => slots(english).join() !== slots(chinese).join())
        .map(([english]) => english),
    );
    expect(mismatched).toEqual([]);
  });

  it("has Chinese for every block name, placeholder and slash command", () => {
    const t = notesTranslator("zh");
    const texts = [
      ...BLOCK_DEFINITIONS.flatMap((definition) => [
        definition.label,
        ...(definition.placeholder ? [definition.placeholder] : []),
      ]),
      ...slashCommands("", { ai: true }).flatMap((command) => [command.label, command.group]),
      "No results",
      "Blocks",
    ];
    // "AI" reads the same in Chinese; everything else must change.
    expect(texts.filter((text) => text !== "AI" && t(text) === text)).toEqual([]);
  });

  it("has Chinese for every literal text the editor passes to t()", () => {
    const root = NodeURL.fileURLToPath(new URL("..", import.meta.url));
    const sources = NodeFS.readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .filter((file) => !file.startsWith("i18n"))
      .map((file) => NodeFS.readFileSync(NodePath.join(root, file), "utf8"));
    const t = notesTranslator("zh");
    const missing = new Set<string>();
    for (const source of sources) {
      for (const match of source.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)) {
        const text = match[1]!;
        if (text !== "AI" && t(text) === text) missing.add(text);
      }
    }
    expect([...missing]).toEqual([]);
  });

  it("names the line handles in Chinese for screen readers", () => {
    const t = notesTranslator("zh");
    expect(t("Add below")).toBe("在下方添加");
    expect(t("Line options")).toBe("行操作");
  });
});
