import { EnvironmentId, IsoDateTime, NonNegativeInt } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanMemoryId,
  SilanMessageId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
  type SilanConversationMessage,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry, SilanRunMemoryUse } from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import { describe, expect, it } from "vite-plus/test";

import {
  CITATION_GROUP_COLLAPSE_LIMIT,
  partitionCitationGroupEntities,
  resolveSilanNoteIconEntry,
  resolveTurnCitations,
} from "./citations.logic";

const envId = EnvironmentId.make("env-cit");
const scopeId = SilanScopeId.make("owner");
const convId = SilanConversationId.make("conv-1");
const spaceBId = SilanSpaceId.make("space-billing");

const baseMessage: SilanConversationMessage = {
  id: SilanMessageId.make("msg-1"),
  environmentId: envId,
  ownerScope: scopeId,
  conversationId: convId,
  authorPrincipalId: SilanPrincipalId.make("user-1"),
  kind: "user",
  ordinal: 1,
  lifecycle: "active",
  revision: SilanRevision.make(1),
  content: "Compare checkout latency with billing error codes.",
  createdAt: IsoDateTime.make("2026-12-01T10:00:00.000Z"),
  updatedAt: IsoDateTime.make("2026-12-01T10:00:00.000Z"),
};

function makeNotePage(id: SilanWorkObjectId, title: string): SilanNotePage {
  const noteAuthor = { principalId: SilanPrincipalId.make("user-1"), actor: "client" as const };
  return {
    id,
    kind: "note",
    environmentId: envId,
    ownerScope: scopeId,
    title,
    revision: SilanRevision.make(1),
    lifecycle: "active",
    readOnly: false,
    createdAt: IsoDateTime.make("2026-11-28T08:00:00.000Z"),
    updatedAt: IsoDateTime.make("2026-11-29T08:00:00.000Z"),
    createdBy: noteAuthor,
    updatedBy: noteAuthor,
    participants: [noteAuthor],
  };
}

function makeRun(memoryUses?: ReadonlyArray<SilanRunMemoryUse>): SilanRunSummary {
  return {
    id: SilanRunId.make("run-1"),
    inputMessageId: baseMessage.id,
    status: "completed",
    failure: null,
    materialNames: [],
    ...(memoryUses !== undefined ? { memoryUses } : {}),
  };
}

function makeMemoryEntry(
  id: string,
  body: string,
  overrides: Partial<SilanMemoryEntry> = {},
): SilanMemoryEntry {
  return {
    id: SilanMemoryId.make(id),
    lineageId: SilanMemoryId.make(id),
    environmentId: envId,
    ownerScope: scopeId,
    conversationId: convId,
    scope: { kind: "conversation", conversationId: convId },
    author: { kind: "user", principalId: SilanPrincipalId.make("user-1") },
    revision: SilanRevision.make(1),
    summary: body,
    body,
    kind: "fact",
    origin: "userStated",
    status: "active",
    sensitivity: "standard",
    confirmed: true,
    pinned: false,
    source: null,
    evidenceQuote: null,
    reference: null,
    validFrom: IsoDateTime.make("2026-11-30T09:00:00.000Z"),
    validUntil: null,
    expiresAt: null,
    supersededBy: null,
    conflictWithId: null,
    consolidationBatchId: null,
    hitCount: NonNegativeInt.make(0),
    lastUsedAt: null,
    createdAt: IsoDateTime.make("2026-11-30T09:00:00.000Z"),
    updatedAt: IsoDateTime.make("2026-11-30T09:00:00.000Z"),
    ...overrides,
  };
}

describe("resolveTurnCitations", () => {
  it("renders high-signal and searched memoryUses ordered by priority, skipping injected L0/L1 context", () => {
    const liveSpaceAMem = makeMemoryEntry("mem-space-a", "Checkout latency budget is 150ms p99");
    const noteId = SilanWorkObjectId.make("note-rules");
    const bgNoteId = SilanWorkObjectId.make("note-index");
    const note = makeNotePage(noteId, "Checkout Rules");
    const bgNote = makeNotePage(bgNoteId, "Background Index");

    const run = makeRun([
      // Injected L0/L1 context is not evidence of use and stays out of the citation strip.
      {
        memoryId: SilanMemoryId.make("mem-l0-rule"),
        memoryRevision: SilanRevision.make(1),
        layer: "L0",
        accessKind: "injected",
        summary: "Keep replies concise",
        origin: "userStated",
        kind: "workingRule",
      },
      // Injected L0 entry for a memory also opened at L2 -> the L2 entry and quote win.
      {
        memoryId: liveSpaceAMem.id,
        memoryRevision: SilanRevision.make(1),
        layer: "L0",
        accessKind: "injected",
        summary: "Checkout latency budget is 150ms p99",
        origin: "userStated",
        kind: "fact",
      },
      {
        memoryId: SilanMemoryId.make("mem-l1-bg"),
        memoryRevision: SilanRevision.make(1),
        layer: "L1",
        accessKind: "injected",
        summary: "Background catalog entry",
        origin: "userStated",
        kind: "fact",
      },
      {
        memoryId: SilanMemoryId.make("mem-l1-search"),
        memoryRevision: SilanRevision.make(1),
        layer: "L1",
        accessKind: "searched",
        summary: "Matched checkout error index",
        origin: "silanInferred",
        kind: "fact",
      },
      // L2 opened memory present in live memories list -> pauseable, keeps L2 quote.
      {
        memoryId: liveSpaceAMem.id,
        memoryRevision: SilanRevision.make(1),
        layer: "L2",
        accessKind: "opened",
        summary: "Checkout latency budget is 150ms p99",
        quote: "Checkout latency budget is strictly 150ms p99",
        origin: "userStated",
        kind: "fact",
      },
      // Cross-space memory not in live memories list -> renders cleanly with space scope and canPause=false.
      {
        memoryId: SilanMemoryId.make("mem-cross-b"),
        memoryRevision: SilanRevision.make(2),
        layer: "L2",
        accessKind: "opened",
        summary: "Billing error code E4092 means duplicate invoice",
        quote: "Billing error code E4092 indicates a duplicate invoice idempotency hit.",
        origin: "userStated",
        kind: "fact",
        crossSpace: true,
        sourceSpaceId: spaceBId,
        sourceSpaceTitle: "Billing",
        createdAt: IsoDateTime.make("2026-11-25T12:00:00.000Z"),
      },
      // L1 injected note section stays out of Checked note; L2 opened note section surfaces.
      {
        noteObjectId: bgNoteId,
        noteSectionId: "sec-bg",
        layer: "L1",
        accessKind: "injected",
      },
      {
        noteObjectId: noteId,
        noteSectionId: "sec-1",
        layer: "L2",
        accessKind: "opened",
      },
    ]);

    const entities = resolveTurnCitations({
      message: baseMessage,
      run,
      replyText: "Unrelated reply body that does not quote any memory text verbatim.",
      notes: [note, bgNote],
      memories: [liveSpaceAMem],
      bots: [],
      conversationTitles: new Map([[convId, "Checkout audit"]]),
      spacesById: new Map([[spaceBId, { title: "Billing" }]]),
      activeNoteReference: null,
      isLatest: true,
      canPauseMemory: true,
    });

    const memoryEntities = entities.filter((entity) => entity.kind === "memory");
    expect(memoryEntities.map((entity) => entity.memoryId)).toEqual([
      SilanMemoryId.make("mem-cross-b"),
      SilanMemoryId.make("mem-space-a"),
      SilanMemoryId.make("mem-l1-search"),
    ]);
    expect(memoryEntities[0]?.canPause).toBe(false);
    expect(memoryEntities[0]?.spaceScope).toEqual({
      kind: "space",
      spaceId: spaceBId,
      title: "Billing",
    });
    expect(memoryEntities[1]?.canPause).toBe(true);
    expect(memoryEntities[1]?.quote).toBe("Checkout latency budget is strictly 150ms p99");
    expect(memoryEntities[2]?.origin).toBe("silanInferred");

    const noteEntities = entities.filter((entity) => entity.kind === "note");
    expect(noteEntities.map((entity) => entity.objectId)).toEqual([noteId]);
  });

  it("collapses citation groups beyond the limit with +N overflow and expands all on toggle", () => {
    const items = ["a", "b", "c", "d", "e"];
    expect(
      partitionCitationGroupEntities(items.slice(0, CITATION_GROUP_COLLAPSE_LIMIT), false),
    ).toEqual({
      visible: ["a", "b", "c"],
      overflowCount: 0,
    });
    expect(partitionCitationGroupEntities(items, false)).toEqual({
      visible: ["a", "b", "c"],
      overflowCount: 2,
    });
    expect(partitionCitationGroupEntities(items, true)).toEqual({
      visible: items,
      overflowCount: 0,
    });
  });

  it("degrades gracefully on legacy runs without memoryUses and never guesses by substring matching", () => {
    const legacyMem = makeMemoryEntry(
      "mem-legacy-guess",
      "Deploy only on Tuesdays after QA signoff",
    );
    const pinnedNoteId = SilanWorkObjectId.make("note-pinned");
    const pinnedNote = makeNotePage(pinnedNoteId, "Release Plan");

    const entities = resolveTurnCitations({
      message: {
        ...baseMessage,
        clientMetadata: {
          noteReference: {
            kind: "note",
            objectId: pinnedNoteId,
            revision: SilanRevision.make(1),
          },
        },
      },
      run: makeRun(undefined),
      replyText: "Remember: @Deploy only on Tuesdays after QA signoff",
      notes: [pinnedNote],
      memories: [legacyMem],
      bots: [],
      conversationTitles: new Map(),
      spacesById: new Map(),
      activeNoteReference: null,
      isLatest: false,
      canPauseMemory: true,
    });

    expect(entities.filter((entity) => entity.kind === "memory")).toEqual([]);
    expect(entities.filter((entity) => entity.kind === "note").map((e) => e.objectId)).toEqual([
      pinnedNoteId,
    ]);
  });

  it("maps explicit file extensions, table-shaped notes, and prose notes to distinct visual icons", () => {
    expect(resolveSilanNoteIconEntry("SilanTimeline.tsx:42")).toEqual({
      kind: "file",
      pathValue: "SilanTimeline.tsx",
    });
    expect(resolveSilanNoteIconEntry("《Q4-revenue.csv》")).toEqual({
      kind: "file",
      pathValue: "Q4-revenue.csv",
    });
    expect(resolveSilanNoteIconEntry("《Q4 预算台账》")).toEqual({
      kind: "noteTable",
    });
    expect(resolveSilanNoteIconEntry("《发版核对指南》")).toEqual({
      kind: "noteDoc",
      pathValue: "note.md",
    });
  });
});
