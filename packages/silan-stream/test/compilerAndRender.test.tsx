import { describe, expect, it } from "vite-plus/test";

import {
  applyInlineCardAction,
  compileAssistantReply,
  compileOpenUiBlock,
  createInlineCardState,
  extractPlainTextFallback,
  hasOpenUiMarker,
  promptVariantBinding,
  replyToPlainMarkdown,
  resolvePromptVariant,
  type SilanCompiledBlock,
  type SilanCompiledReply,
} from "../src/index.ts";

const fence = (...lines: string[]) => ["```openui", ...lines, "```"].join("\n");

const toneCard = fence(
  '$tone = "concise"',
  'root = PromptCard("Send this to Wang?", "Invoice 2 is five days late.", [v1, v2], $tone, null, "Copy and send", "Not now")',
  'v1 = Variant("concise", "Concise", "Hi Wang, invoice 2 was due on the 5th. Could you check where it is?")',
  'v2 = Variant("warm", "Warm", "Morning Wang, when you have a minute, could you peek at invoice 2?")',
);

const compareTable = fence(
  'root = CompareTable("Opening tone", "Tone", ["Opening", "Feel"], [a, b])',
  'a = CompareOption("plain", "Plain", ["Linxi sits at the lane mouth.", "Calm"], "Space copy opens plain and concrete")',
  'b = CompareOption("warm", "Warm", ["Drop by for a fresh pot.", "Friendly"], "Space copy opens warm and spoken")',
);

const ruleRow = fence(
  'root = InlineActionRow("Quote extra pages before writing them", "saveMemory", "From the Oct 19 chat")',
);

function onlyBlock(reply: SilanCompiledReply): SilanCompiledBlock {
  const blocks = reply.segments.flatMap((segment) =>
    segment.kind === "block" ? [segment.block] : [],
  );
  expect(blocks).toHaveLength(1);
  return blocks[0]!;
}

function proseOf(reply: SilanCompiledReply): string {
  return reply.segments.map((segment) => (segment.kind === "prose" ? segment.text : "")).join("\n");
}

describe("@silan/stream reply compiler", () => {
  it("returns prose untouched when a reply carries no OpenUI", () => {
    const text = "Sure. Paris is the capital of France.\n\n```ts\nconst a = 1;\n```";
    expect(hasOpenUiMarker(text)).toBe(false);
    const compiled = compileAssistantReply(text);
    expect(compiled.segments).toEqual([{ kind: "prose", text }]);
    expect(compiled.cardKind).toBeNull();
    expect(replyToPlainMarkdown(text)).toBe(text);
  });

  it("compiles each of the five primitives from fences and <openui> tags", () => {
    const sources = [
      toneCard,
      compareTable,
      ruleRow,
      [
        "<openui>",
        'root = ArtifactCard("Q3 report", "Rewrote section 3 with table 4.", null, "Q3 report", "reversibleApplied", 7, 48)',
        "</openui>",
      ].join("\n"),
      fence(
        'root = ReentryBriefCard("You owe Wang a quote.", "Invoice 2 arrived.", "The FAQ rewrite waits for your pick.", "Review the FAQ")',
      ),
    ];
    expect(sources.map((source) => compileAssistantReply(source).cardKind)).toEqual([
      "PromptCard",
      "CompareTable",
      "InlineActionRow",
      "ArtifactCard",
      "ReentryBriefCard",
    ]);
    const artifact = onlyBlock(compileAssistantReply(sources[3]!));
    expect(artifact.props).toEqual({
      title: "Q3 report",
      summary: "Rewrote section 3 with table 4.",
      noteTitle: "Q3 report",
      changeKind: "reversibleApplied",
      reversibleNoteRevision: 7,
      lineCount: 48,
    });
  });

  it("keeps the surrounding prose and flattens sub-components into plain props", () => {
    const compiled = compileAssistantReply(`Two quick openings:\n\n${compareTable}\n\nPick one.`);
    expect(compiled.segments.map((segment) => segment.kind)).toEqual(["prose", "block", "prose"]);
    const block = onlyBlock(compiled);
    expect(block.props["options"]).toEqual([
      {
        id: "plain",
        label: "Plain",
        cells: ["Linxi sits at the lane mouth.", "Calm"],
        preferenceSummary: "Space copy opens plain and concrete",
      },
      {
        id: "warm",
        label: "Warm",
        cells: ["Drop by for a fresh pot.", "Friendly"],
        preferenceSummary: "Space copy opens warm and spoken",
      },
    ]);
    expect(proseOf(compiled)).not.toContain("CompareOption");
  });

  it("streams line by line with a pending slot and never exposes DSL", () => {
    const reply = `Invoice 2 is late, so I drafted two versions:\n\n${toneCard}\n\nI will check again Friday.`;
    const lines = reply.split("\n");
    const kinds: string[] = [];
    for (let end = 1; end <= lines.length; end += 1) {
      const partial = lines.slice(0, end).join("\n");
      const compiled = compileAssistantReply(partial, { streaming: true });
      kinds.push(compiled.segments.map((segment) => segment.kind).join("+"));
      const prose = proseOf(compiled);
      expect(prose).not.toMatch(/root =|Variant\(|\$tone|```/u);
      // Mid-line chunks too: the half-typed opener must not leak as a code fence.
      const midLine = `${partial}\n${"```openui".slice(0, end % 9)}`;
      expect(proseOf(compileAssistantReply(midLine, { streaming: true }))).not.toContain("`");
    }
    expect(kinds).toContain("prose+pending");
    expect(kinds.at(-1)).toBe("prose+block+prose");

    const pending = compileAssistantReply(lines.slice(0, 5).join("\n"), { streaming: true });
    expect(pending.segments.at(-1)).toEqual({ kind: "pending", kindHint: "PromptCard" });
  });

  it("switches $variables locally and resolves the bound preview in the same tick", () => {
    const block = onlyBlock(compileAssistantReply(toneCard));
    expect(block.bindings).toEqual({ variant: "$tone" });
    expect(block.state).toEqual({ $tone: "concise" });
    const binding = promptVariantBinding(block);
    expect(binding).toBe("$tone");

    let state = createInlineCardState(block);
    expect(resolvePromptVariant(block, state.variables)?.id).toBe("concise");
    state = applyInlineCardAction(state, { type: "setVariable", name: binding!, value: "warm" });
    expect(resolvePromptVariant(block, state.variables)?.preview).toContain("Morning Wang");
    expect(block.state).toEqual({ $tone: "concise" });

    const unbound = onlyBlock(
      compileAssistantReply(
        fence('root = PromptCard("Pick", null, [v1])', 'v1 = Variant("only", "Only", "Text")'),
      ),
    );
    expect(promptVariantBinding(unbound)).toBe("$variant");
    expect(resolvePromptVariant(unbound, createInlineCardState(unbound).variables)?.id).toBe(
      "only",
    );
    const plain = onlyBlock(compileAssistantReply(fence('root = PromptCard("Ship it?")')));
    expect(promptVariantBinding(plain)).toBeNull();
    expect(resolvePromptVariant(plain, {})).toBeNull();
  });

  it("collapses to a receipt with Undo before dispatch and stays committed after", () => {
    const block = onlyBlock(compileAssistantReply(toneCard));
    let state = createInlineCardState(block);
    state = applyInlineCardAction(state, { type: "confirm", id: "warm" });
    expect(state).toMatchObject({ phase: "grace", selectedId: "warm" });
    expect(applyInlineCardAction(state, { type: "setVariable", name: "$tone", value: "x" })).toBe(
      state,
    );
    expect(applyInlineCardAction(state, { type: "undo" }).phase).toBe("open");
    const committed = applyInlineCardAction(state, { type: "commit" });
    expect(committed.phase).toBe("committed");
    expect(applyInlineCardAction(committed, { type: "undo" })).toBe(committed);

    const dismissed = applyInlineCardAction(createInlineCardState(block), { type: "dismiss" });
    expect(dismissed.phase).toBe("dismissed");
    expect(applyInlineCardAction(dismissed, { type: "undo" }).phase).toBe("open");
  });

  it("keeps the highest-priority card when a reply emits several and turns the rest into prose", () => {
    const compiled = compileAssistantReply(
      `Saved.\n\n${ruleRow}\n\nAnd:\n\n${toneCard}\n\n${compareTable}`,
    );
    expect(compiled.cardKind).toBe("PromptCard");
    expect(compiled.degradedKinds).toEqual(["InlineActionRow", "CompareTable"]);
    expect(compiled.segments.filter((segment) => segment.kind === "block")).toHaveLength(1);
    const prose = proseOf(compiled);
    expect(prose).toContain("- Quote extra pages before writing them (From the Oct 19 chat)");
    expect(prose).toContain("- **Plain**: Opening: Linxi sits at the lane mouth. · Feel: Calm");
    expect(prose).not.toMatch(/root =|CompareOption/u);
  });

  it("falls back to readable prose for malformed, unknown, or out-of-range blocks", () => {
    const broken = compileAssistantReply(
      `Here:\n${fence('root = PromptCard("Send the quote now?", [v1')}`,
    );
    expect(broken.cardKind).toBeNull();
    expect(broken.malformedCount).toBe(1);
    expect(proseOf(broken)).toContain("Send the quote now?");
    expect(proseOf(broken)).not.toContain("root");

    const unknown = compileOpenUiBlock('root = SourcePills(["contract.pdf"])');
    expect(unknown).toEqual({ ok: false, fallback: "contract.pdf" });

    const oneColumn = compileOpenUiBlock(
      [
        'root = CompareTable("Tone", "Tone", ["Opening"], [a])',
        'a = CompareOption("a", "Plain opening", ["Linxi sits at the lane mouth."])',
      ].join("\n"),
    );
    expect(oneColumn.ok).toBe(false);

    const badEnum = compileOpenUiBlock('root = InlineActionRow("Wipe it", "deleteEverything")');
    expect(badEnum).toEqual({ ok: false, fallback: "Wipe it" });

    expect(extractPlainTextFallback('x = Variant("warm", "Warm tone", "Hi\\nthere")')).toBe(
      "Warm tone\n\nHi\nthere",
    );
  });

  it("interrupted replies compile an unclosed fence instead of leaving a placeholder", () => {
    const unclosed = toneCard.slice(0, toneCard.lastIndexOf("```"));
    expect(compileAssistantReply(unclosed, { streaming: true }).segments.at(-1)?.kind).toBe(
      "pending",
    );
    expect(compileAssistantReply(unclosed).cardKind).toBe("PromptCard");
  });

  it("ignores OpenUI written inside another code fence", () => {
    const text = ["```markdown", toneCard, "```"].join("\n");
    const compiled = compileAssistantReply(text);
    expect(compiled.cardKind).toBeNull();
  });

  it("turns cards into prose for copy text", () => {
    const plain = replyToPlainMarkdown(`Drafted:\n\n${toneCard}`);
    expect(plain).toContain("**Send this to Wang?**");
    expect(plain).toContain("- Concise: Hi Wang");
    expect(plain).not.toContain("```");
  });
});
