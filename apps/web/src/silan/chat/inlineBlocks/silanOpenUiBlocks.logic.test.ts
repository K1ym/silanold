import { SILAN_STREAM_BLOCK_PRIORITY, SILAN_STREAM_LIBRARY_FIELDS } from "@silan/stream/headless";
import {
  SilanConversationId,
  SilanMemoryId,
  SilanRevision,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import {
  SILAN_STREAM_BLOCK_PRIORITY as CONTRACT_PRIORITY,
  SILAN_STREAM_COMPONENT_FIELDS,
  type SilanArtifactCardBlock,
  type SilanCompareTableBlock,
  type SilanInlineActionRowBlock,
} from "@t3tools/contracts/silan/streamBlocks";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";

import {
  SILAN_OPENUI_CARD_SLOT_KEY,
  inlineRowInitialChecked,
  planComparePickMemory,
  planInlineRowMemory,
  planSilanReplyParts,
  resolveArtifactTarget,
} from "./silanOpenUiBlocks.logic";

const conversationId = SilanConversationId.make("conv-1");
const spaceId = SilanSpaceId.make("space-tea");

const toneCard = [
  "Invoice 2 is late. Two drafts:",
  "",
  "```openui",
  '$tone = "concise"',
  'root = PromptCard("Send this to Wang?", null, [v1, v2], $tone, null, "Copy and send")',
  'v1 = Variant("concise", "Concise", "Hi Wang, could you check invoice 2?")',
  'v2 = Variant("warm", "Warm", "Morning Wang, when you have a minute, invoice 2?")',
  "```",
  "",
  "I will check again Friday.",
].join("\n");

const memory = (body: string, status: SilanMemoryEntry["status"]) =>
  ({
    id: SilanMemoryId.make(`mem-${body.length}`),
    revision: SilanRevision.make(3),
    status,
    body,
  }) as unknown as SilanMemoryEntry;

describe("planSilanReplyParts", () => {
  it("leaves replies without OpenUI to the markdown renderer", () => {
    expect(planSilanReplyParts("Paris is the capital of France.", false)).toBeNull();
    expect(planSilanReplyParts("Paris is the capital", true)).toBeNull();
  });

  it("keeps one slot key from placeholder to card so the row does not remount or jump", () => {
    const lines = toneCard.split("\n");
    const streaming = planSilanReplyParts(lines.slice(0, 5).join("\n"), true);
    expect(streaming?.map((part) => part.kind)).toEqual(["markdown", "pending"]);
    const pending = streaming?.[1];
    const done = planSilanReplyParts(toneCard, false);
    expect(done?.map((part) => part.kind)).toEqual(["markdown", "card", "markdown"]);
    const card = done?.[1];
    expect(pending?.key).toBe(SILAN_OPENUI_CARD_SLOT_KEY);
    expect(card?.key).toBe(SILAN_OPENUI_CARD_SLOT_KEY);
    expect(pending?.kind === "pending" && pending.minHeight).toBe(
      card?.kind === "card" && card.minHeight,
    );
    expect(done?.[0]?.key).toBe(streaming?.[0]?.key);
    expect(card?.kind === "card" && card.block).toMatchObject({
      kind: "PromptCard",
      question: "Send this to Wang?",
      variant: "concise",
    });
  });

  it("degrades a compiled card the contract rejects into prose", () => {
    const parts = planSilanReplyParts(
      [
        "```openui",
        'root = InlineActionRow("   ", "saveMemory", "From the Oct 19 chat")',
        "```",
      ].join("\n"),
      false,
    );
    expect(parts?.map((part) => part.kind)).toEqual(["markdown"]);
    expect(parts?.[0]?.kind === "markdown" && parts[0].text).toContain("From the Oct 19 chat");
  });
});

describe("@silan/stream and contracts stay in step", () => {
  it("shares positional field order and card priority", () => {
    expect(SILAN_STREAM_LIBRARY_FIELDS).toEqual(SILAN_STREAM_COMPONENT_FIELDS);
    expect(SILAN_STREAM_BLOCK_PRIORITY).toEqual(CONTRACT_PRIORITY);
  });
});

describe("inline card actions", () => {
  const table: SilanCompareTableBlock = {
    kind: "CompareTable",
    title: "Opening tone",
    axis: "Tone",
    rowLabels: ["Opening"],
    options: [
      {
        id: "plain",
        label: "Plain",
        cells: ["Linxi sits at the lane mouth."],
        preferenceSummary: "Open plain",
      },
      { id: "warm", label: "Warm", cells: ["Drop by for a pot."] },
    ],
  };

  it("records a D6 pick as a Space preference, or a conversation one outside a Space", () => {
    expect(
      planComparePickMemory({
        block: table,
        optionId: "plain",
        conversationId,
        spaceId,
        canMutateMemory: true,
      }),
    ).toEqual({
      action: "record",
      scope: { kind: "space", spaceId },
      kind: "preference",
      body: "Open plain",
    });
    expect(
      planComparePickMemory({
        block: table,
        optionId: "plain",
        conversationId,
        spaceId: null,
        canMutateMemory: true,
      }),
    ).toMatchObject({ scope: { kind: "conversation", conversationId } });
    expect(
      planComparePickMemory({
        block: table,
        optionId: "warm",
        conversationId,
        spaceId,
        canMutateMemory: true,
      }),
    ).toBeNull();
    expect(
      planComparePickMemory({
        block: table,
        optionId: "plain",
        conversationId,
        spaceId,
        canMutateMemory: false,
      }),
    ).toBeNull();
  });

  it("toggles an existing rule by pause and resume and records a missing one", () => {
    const rule: SilanInlineActionRowBlock = {
      kind: "InlineActionRow",
      label: "Quote extra pages before writing them",
      actionKind: "toggleRule",
      defaultChecked: true,
    };
    const active = memory("quote extra pages  before writing them", "active");
    const paused = memory("Quote extra pages before writing them", "paused");
    const plan = (checked: boolean, memories: ReadonlyArray<SilanMemoryEntry>) =>
      planInlineRowMemory({ block: rule, checked, memories, conversationId, spaceId });

    expect(inlineRowInitialChecked(rule, [paused])).toBe(false);
    expect(inlineRowInitialChecked(rule, [])).toBe(true);
    expect(plan(false, [active])).toEqual({
      action: "pause",
      memoryId: active.id,
      expectedRevision: active.revision,
    });
    expect(plan(true, [paused])?.action).toBe("resume");
    expect(plan(true, [active])).toBeNull();
    expect(plan(false, [])).toBeNull();
    expect(plan(true, [memory("Quote extra pages before writing them", "retracted")])).toEqual({
      action: "record",
      scope: { kind: "space", spaceId },
      kind: "workingRule",
      body: "Quote extra pages before writing them",
    });
  });

  it("opens an artifact's Work by file path, its note by title, or searches the title", () => {
    const note = { id: "note-1", title: "Q3 report" } as unknown as SilanNotePage;
    const work = {
      id: "work-1",
      delegation: { result: { files: [{ path: "docs/q3/report.md" }], gitHandoff: null } },
    } as unknown as SilanWork;
    const artifact = (fields: Partial<SilanArtifactCardBlock>): SilanArtifactCardBlock => ({
      kind: "ArtifactCard",
      title: "Q3 report",
      summary: "Rewrote section 3.",
      ...fields,
    });

    expect(resolveArtifactTarget(artifact({ filePath: "report.md" }), [note], [work])).toEqual({
      kind: "work",
      work,
    });
    expect(resolveArtifactTarget(artifact({ noteTitle: "q3 REPORT" }), [note], [])).toEqual({
      kind: "note",
      note,
    });
    expect(resolveArtifactTarget(artifact({ noteTitle: "Q4 plan" }), [note], [])).toEqual({
      kind: "noteByTitle",
      title: "Q4 plan",
    });
    expect(resolveArtifactTarget(artifact({ filePath: "src/app.ts" }), [note], [work])).toBeNull();
  });
});
