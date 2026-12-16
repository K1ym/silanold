import { describe, expect, it } from "@effect/vitest";
import * as Option from "effect/Option";

import {
  SILAN_STREAM_BLOCK_KINDS,
  SILAN_STREAM_BLOCK_PRIORITY,
  SILAN_STREAM_COMPONENT_FIELDS,
  decodeSilanStreamBlock,
} from "./streamBlocks.ts";

describe("silan/streamBlocks", () => {
  it("decodes each of the five V12 primitives and trims model whitespace", () => {
    const decoded = [
      {
        kind: "PromptCard",
        question: "  Send the reminder to Wang?  ",
        variants: [
          { id: "concise", label: "Concise", preview: "Hi Wang, quick check on invoice 2." },
          { id: "warm", label: "Warm", preview: "Morning Wang, when you have a sec…" },
        ],
        variant: "concise",
        confirmLabel: "Send",
      },
      {
        kind: "CompareTable",
        title: "Opening tone",
        axis: "Tone",
        rowLabels: ["Opening"],
        options: [
          {
            id: "a",
            label: "Plain",
            cells: ["Linxi sits at the lane mouth."],
            preferenceSummary: "Plain openings",
          },
          { id: "b", label: "Warm", cells: ["Drop by for a fresh pot."] },
        ],
      },
      {
        kind: "InlineActionRow",
        label: "Quote extra pages before writing them",
        actionKind: "toggleRule",
        defaultChecked: true,
      },
      {
        kind: "ArtifactCard",
        title: "Q3 report",
        summary: "Rewrote section 3 with the table 4 numbers.",
        noteTitle: "Q3 report",
        changeKind: "reversibleApplied",
        reversibleNoteRevision: 7,
        lineCount: 48,
      },
      {
        kind: "ReentryBriefCard",
        owed: "You owe Wang a quote.",
        dueOrArrived: "Invoice 2 arrived this morning.",
        awaitingDecision: "The FAQ rewrite waits for your pick.",
      },
    ].map((input) => decodeSilanStreamBlock(input));

    expect(decoded.every(Option.isSome)).toBe(true);
    expect(decoded.map((option) => Option.getOrThrow(option).kind)).toEqual([
      ...SILAN_STREAM_BLOCK_KINDS,
    ]);
    const prompt = Option.getOrThrow(decoded[0]!);
    expect(prompt.kind === "PromptCard" && prompt.question).toBe("Send the reminder to Wang?");
  });

  it("rejects comparisons outside two to four options, unknown kinds, and blank text", () => {
    const option = (id: string) => ({ id, label: id, cells: [id] });
    const table = (count: number) => ({
      kind: "CompareTable",
      title: "t",
      axis: "x",
      rowLabels: ["r"],
      options: Array.from({ length: count }, (_, index) => option(`o${index}`)),
    });
    expect(Option.isNone(decodeSilanStreamBlock(table(1)))).toBe(true);
    expect(Option.isSome(decodeSilanStreamBlock(table(2)))).toBe(true);
    expect(Option.isSome(decodeSilanStreamBlock(table(4)))).toBe(true);
    expect(Option.isNone(decodeSilanStreamBlock(table(5)))).toBe(true);
    expect(Option.isNone(decodeSilanStreamBlock({ kind: "SourcePills", pills: ["a"] }))).toBe(true);
    expect(Option.isNone(decodeSilanStreamBlock({ kind: "PromptCard", question: "   " }))).toBe(
      true,
    );
    expect(
      Option.isNone(
        decodeSilanStreamBlock({ kind: "InlineActionRow", label: "x", actionKind: "deleteAll" }),
      ),
    ).toBe(true);
  });

  it("ranks every primary kind and lists positional fields for each component", () => {
    for (const kind of SILAN_STREAM_BLOCK_KINDS) {
      expect(SILAN_STREAM_BLOCK_PRIORITY[kind]).toBeGreaterThan(0);
      expect(SILAN_STREAM_COMPONENT_FIELDS[kind].length).toBeGreaterThan(0);
    }
    expect(new Set(Object.values(SILAN_STREAM_BLOCK_PRIORITY)).size).toBe(
      SILAN_STREAM_BLOCK_KINDS.length,
    );
    expect(SILAN_STREAM_COMPONENT_FIELDS.PromptCard.indexOf("variant")).toBe(3);
  });
});
