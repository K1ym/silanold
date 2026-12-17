import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { SilanBotGroupId, SilanBotId } from "@t3tools/contracts/silan/bots";
import {
  SilanConversationId,
  SilanMemoryId,
  SilanMessageId,
  SilanNoteBlockId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { describe, expect, it } from "vite-plus/test";

import {
  buildSilanPaletteMoveGroups,
  buildSilanPaletteSearchGroups,
  cycleSilanPaletteScope,
  rankSilanPaletteGroups,
  sanitizeSilanPaletteLabel,
  splitSearchHighlightSegments,
} from "./silanPalette.logic";

const ENV_ID = EnvironmentId.make("env-local");
const OWNER_SCOPE = SilanScopeId.make("s".repeat(32));
const PRINCIPAL_ID = SilanPrincipalId.make("p".repeat(32));
const SPACE_ID = SilanSpaceId.make("a".repeat(32));
const CONV_ID = SilanConversationId.make("c".repeat(32));
const NOTE_ID = SilanWorkObjectId.make("d".repeat(32));
const BOT_ID = SilanBotId.make("b".repeat(32));

describe("silanPalette.logic", () => {
  it("cycles scope tabs forward and backward, splits query highlights, and sanitizes legacy wording", () => {
    expect(cycleSilanPaletteScope("all")).toBe("spaces");
    expect(cycleSilanPaletteScope("settings")).toBe("all");
    expect(cycleSilanPaletteScope("all", true)).toBe("settings");

    expect(splitSearchHighlightSegments("Silan 1 公开发布", "发布")).toEqual([
      { offset: 0, text: "Silan 1 公开", matched: false },
      { offset: 10, text: "发布", matched: true },
    ]);

    expect(sanitizeSilanPaletteLabel("项目与目录设置")).toBe("空间与位置设置");
  });

  it("builds Space actions, 5 object categories, and 2nd-level Move-to-Space groups", () => {
    const spaces = [
      {
        id: SPACE_ID,
        environmentId: ENV_ID,
        ownerScope: OWNER_SCOPE,
        authorPrincipalId: PRINCIPAL_ID,
        revision: SilanRevision.make(1),
        title: "Silan 1 公开发布",
        goal: "Release checklist",
        progressSummary: null,
        blocker: null,
        nextStep: null,
        origin: "userStated" as const,
        status: "active" as const,
        adopted: true,
        originConversationId: CONV_ID,
        source: null,
        createdAt: "2026-11-20T00:00:00.000Z",
        updatedAt: "2026-11-20T00:00:00.000Z",
        mounts: [],
      },
    ];

    const groups = buildSilanPaletteSearchGroups({
      scope: "all",
      rawQuery: "发布",
      canMutateSpace: true,
      hasMovableConversation: true,
      spaces,
      conversations: [
        {
          id: CONV_ID,
          environmentId: ENV_ID,
          ownerScope: OWNER_SCOPE,
          createdByPrincipalId: PRINCIPAL_ID,
          revision: SilanRevision.make(1),
          title: "生产发布复盘",
          spaceId: SPACE_ID,
          lifecycle: "active",
          messageCount: 2 as never,
          lastMessageAt: "2026-11-20T00:00:00.000Z",
          createdAt: "2026-11-20T00:00:00.000Z",
          updatedAt: "2026-11-20T00:00:00.000Z",
        },
      ],
      notes: [
        {
          id: NOTE_ID,
          kind: "note",
          environmentId: ENV_ID,
          ownerScope: OWNER_SCOPE,
          spaceId: SPACE_ID,
          revision: SilanRevision.make(1),
          lifecycle: "active",
          readOnly: false,
          title: "发布前走查清单",
          createdAt: "2026-11-20T00:00:00.000Z",
          updatedAt: "2026-11-20T00:00:00.000Z",
          createdBy: { principalId: PRINCIPAL_ID, actor: "client" },
          updatedBy: { principalId: PRINCIPAL_ID, actor: "client" },
          participants: [],
        },
      ],
      bots: [
        {
          id: BOT_ID,
          environmentId: ENV_ID,
          ownerScope: OWNER_SCOPE,
          revision: SilanRevision.make(1),
          name: "质量核查员",
          summary: "负责 Silan 1 发布回归验收",
          instructions: null,
          lifecycle: "active",
          origin: { kind: "manual" },
          avatar: { seed: "qa" },
          defaultRunner: {
            driver: ProviderDriverKind.make("codex"),
            instanceId: ProviderInstanceId.make("codex"),
          },
          categoryId: null,
          projectIds: [],
          skillIds: [],
          mcpServerNames: [],
          hold: null,
          consecutiveFailures: 0,
          activity: { state: "idle", updatedAt: "2026-11-20T00:00:00.000Z" },
          createdAt: "2026-11-20T00:00:00.000Z",
          updatedAt: "2026-11-20T00:00:00.000Z",
        } as never,
      ],
      settings: [
        {
          id: "silan-model",
          to: "/settings/silan-model",
          sectionTitle: "她的模型",
          itemTitle: "她的模型",
          searchTerms: ["发布"],
        },
      ],
    });

    // SILAN-018: real matches rank above the "name a new space after the query" fallback.
    expect(groups.map((group) => group.id)).toEqual([
      "bot-templates",
      "spaces",
      "topics-notes",
      "bots-settings",
      "space-actions",
    ]);
    expect(groups.at(-1)?.rows[0]).toMatchObject({
      kind: "create-space",
      prefillTitle: "发布",
    });

    const botSearchGroups = buildSilanPaletteSearchGroups({
      scope: "bots",
      rawQuery: "",
      canMutateSpace: true,
      hasMovableConversation: false,
      spaces,
      conversations: [],
      notes: [],
      bots: [],
      settings: [],
    });
    expect(botSearchGroups.map((group) => group.id)).toEqual(["bot-actions", "bot-templates"]);
    expect(botSearchGroups[0]?.rows.map((row) => row.kind)).toEqual(["create-bot", "draft-bot"]);
    expect(botSearchGroups[1]?.rows.map((row) => row.kind)).toEqual([
      "bot-template",
      "bot-template",
      "bot-template",
    ]);

    const moveGroups = buildSilanPaletteMoveGroups({
      rawQuery: "",
      spaces,
      currentSpaceId: null,
    });
    expect(moveGroups.map((group) => group.id)).toEqual(["existing-spaces", "create-new"]);
    expect(moveGroups[0]?.rows[0]).toMatchObject({
      kind: "move-target-space",
      spaceId: SPACE_ID,
      title: "Silan 1 公开发布",
    });
  });

  it("includes active groups, Inbox, Her remembers, and New topic, and hides environment actions when unconnected", () => {
    const activeGroupId = SilanBotGroupId.make("g".repeat(32));
    const archivedGroupId = SilanBotGroupId.make("h".repeat(32));
    const baseInput = {
      scope: "all" as const,
      canMutateSpace: false,
      hasMovableConversation: false,
      spaces: [],
      conversations: [],
      notes: [],
      bots: [],
      botGroups: [
        {
          id: activeGroupId,
          environmentId: ENV_ID,
          ownerScope: OWNER_SCOPE,
          revision: SilanRevision.make(1),
          title: "Release Squad",
          goal: "Ship v1 cleanly",
          projectId: ProjectId.make("proj-1"),
          conversationId: null,
          lead: { kind: "silan" as const },
          members: [{ botId: BOT_ID, role: "helper" as const }],
          lifecycle: "active" as const,
          createdAt: "2026-11-20T00:00:00.000Z",
          updatedAt: "2026-11-20T00:00:00.000Z",
        },
        {
          id: archivedGroupId,
          environmentId: ENV_ID,
          ownerScope: OWNER_SCOPE,
          revision: SilanRevision.make(1),
          title: "Release Squad Archived",
          goal: null,
          projectId: ProjectId.make("proj-1"),
          conversationId: null,
          lead: { kind: "silan" as const },
          members: [{ botId: BOT_ID, role: "helper" as const }],
          lifecycle: "archived" as const,
          createdAt: "2026-11-20T00:00:00.000Z",
          updatedAt: "2026-11-20T00:00:00.000Z",
        },
      ],
      settings: [],
    };

    const groupRows = buildSilanPaletteSearchGroups({ ...baseInput, rawQuery: "Release Squad" })
      .flatMap((group) => group.rows)
      .filter((row) => row.kind === "group");
    expect(groupRows).toEqual([
      {
        kind: "group",
        key: `group:${activeGroupId}`,
        groupId: activeGroupId,
        title: "Release Squad",
        goal: "Ship v1 cleanly",
        memberCount: 1,
      },
    ]);

    expect(
      buildSilanPaletteSearchGroups({ ...baseInput, rawQuery: "inbox" }).flatMap((g) => g.rows),
    ).toContainEqual({ kind: "open-inbox", key: "act:open-inbox" });
    expect(
      buildSilanPaletteSearchGroups({ ...baseInput, rawQuery: "她记得" }).flatMap((g) => g.rows),
    ).toContainEqual({ kind: "open-her", key: "act:open-her" });
    expect(
      buildSilanPaletteSearchGroups({ ...baseInput, rawQuery: "notes" }).flatMap((g) => g.rows),
    ).toContainEqual({ kind: "open-notes", key: "act:open-notes" });
    expect(
      buildSilanPaletteSearchGroups({ ...baseInput, rawQuery: "笔记" }).flatMap((g) => g.rows),
    ).toContainEqual({ kind: "open-notes", key: "act:open-notes" });
    expect(
      buildSilanPaletteSearchGroups({ ...baseInput, rawQuery: "新话题" }).flatMap((g) => g.rows),
    ).toContainEqual({ kind: "new-topic", key: "act:new-topic" });

    const unconnectedRows = buildSilanPaletteSearchGroups({
      ...baseInput,
      hasEnvironment: false,
      rawQuery: "",
    }).flatMap((group) => group.rows);
    expect(unconnectedRows).toEqual([]);
  });

  it("merges FTS5 note hits beyond 32 local pages with blockId/snippet and includes the Memories group", () => {
    const ftsNoteId = SilanWorkObjectId.make("z".repeat(32));
    const ftsBlockId = SilanNoteBlockId.make("blk-fts-42");
    const memoryId = SilanMemoryId.make("m".repeat(32));
    const localNotes = Array.from({ length: 32 }, (_, idx) => ({
      id: SilanWorkObjectId.make(`note-${String(idx).padStart(2, "0")}`),
      kind: "note" as const,
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      spaceId: null,
      revision: SilanRevision.make(1),
      lifecycle: "active" as const,
      readOnly: false,
      title: `Local note ${idx}`,
      createdAt: "2026-11-20T00:00:00.000Z",
      updatedAt: "2026-11-20T00:00:00.000Z",
      createdBy: { principalId: PRINCIPAL_ID, actor: "client" as const },
      updatedBy: { principalId: PRINCIPAL_ID, actor: "client" as const },
      participants: [],
    }));

    const groups = buildSilanPaletteSearchGroups({
      scope: "all",
      rawQuery: "quorum",
      canMutateSpace: false,
      hasMovableConversation: false,
      spaces: [],
      conversations: [],
      notes: localNotes,
      ftsNotes: [
        {
          objectId: ftsNoteId,
          title: "Deep Storage Design",
          match: {
            blockId: ftsBlockId,
            snippet: "Keep the quorum lease strictly bounded.",
          },
        },
      ],
      memories: [
        {
          id: memoryId,
          lineageId: memoryId,
          environmentId: ENV_ID,
          ownerScope: OWNER_SCOPE,
          revision: SilanRevision.make(1),
          scope: { kind: "global" },
          conversationId: null,
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId: PRINCIPAL_ID },
          status: "active",
          sensitivity: "standard",
          confirmed: true,
          pinned: false,
          summary: "Quorum timeout must stay under 5s",
          body: "Quorum timeout must stay under 5s in production.",
          source: null,
          evidenceQuote: null,
          reference: null,
          validFrom: "2026-11-20T00:00:00.000Z",
          validUntil: null,
          expiresAt: null,
          supersededBy: null,
          conflictWithId: null,
          consolidationBatchId: null,
          hitCount: 0,
          lastUsedAt: null,
          createdAt: "2026-11-20T00:00:00.000Z",
          updatedAt: "2026-11-20T00:00:00.000Z",
        } as never,
      ],
      bots: [],
      settings: [],
    });

    const noteRow = groups
      .flatMap((group) => group.rows)
      .find((row) => row.kind === "note" && row.noteId === ftsNoteId);
    expect(noteRow).toMatchObject({
      kind: "note",
      noteId: ftsNoteId,
      blockId: ftsBlockId,
      snippet: "Keep the quorum lease strictly bounded.",
    });

    const memoriesGroup = groups.find((group) => group.id === "memories");
    expect(memoriesGroup?.rows).toEqual([
      {
        kind: "memory",
        key: `memory:${memoryId}`,
        memoryId,
        summary: "Quorum timeout must stay under 5s",
        body: "Quorum timeout must stay under 5s in production.",
        spaceId: null,
        spaceTitle: null,
      },
    ]);

    // Verify active notes beyond 32 (up to 200) match locally by title and memory facts/rules merge + deduplicate FTS & local entries.
    const expandedNotes = Array.from({ length: 150 }, (_, idx) => ({
      id: SilanWorkObjectId.make(`note-${String(idx).padStart(3, "0")}`),
      kind: "note" as const,
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      spaceId: SPACE_ID,
      revision: SilanRevision.make(1),
      lifecycle: "active" as const,
      readOnly: false,
      title: idx === 142 ? "Note 142 Ledger Cutover" : `Local note ${idx}`,
      createdAt: "2026-11-20T00:00:00.000Z",
      updatedAt: "2026-11-20T00:00:00.000Z",
      createdBy: { principalId: PRINCIPAL_ID, actor: "client" as const },
      updatedBy: { principalId: PRINCIPAL_ID, actor: "client" as const },
      participants: [],
    }));
    const ruleMemoryId = SilanMemoryId.make("r".repeat(32));
    const unrelatedMemoryId = SilanMemoryId.make("u".repeat(32));

    const deepGroups = buildSilanPaletteSearchGroups({
      scope: "all",
      rawQuery: "ledger",
      canMutateSpace: false,
      hasMovableConversation: false,
      spaces: [
        {
          id: SPACE_ID,
          environmentId: ENV_ID,
          ownerScope: OWNER_SCOPE,
          authorPrincipalId: PRINCIPAL_ID,
          revision: SilanRevision.make(1),
          title: "Billing Space",
          goal: "",
          progressSummary: null,
          blocker: null,
          nextStep: null,
          origin: "userStated",
          status: "active",
          adopted: true,
          originConversationId: null,
          source: null,
          createdAt: "2026-11-20T00:00:00.000Z",
          updatedAt: "2026-11-20T00:00:00.000Z",
          mounts: [],
        },
      ],
      conversations: [],
      notes: expandedNotes,
      searchedMemories: [
        {
          id: memoryId,
          lineageId: memoryId,
          environmentId: ENV_ID,
          ownerScope: OWNER_SCOPE,
          revision: SilanRevision.make(1),
          scope: { kind: "space", spaceId: SPACE_ID },
          conversationId: null,
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId: PRINCIPAL_ID },
          status: "active",
          sensitivity: "standard",
          confirmed: true,
          pinned: true,
          summary: "Shadow tables required",
          body: "Always use shadow tables on billing_ledger migrations.",
          source: null,
          evidenceQuote: null,
          reference: null,
          validFrom: "2026-11-20T00:00:00.000Z",
          validUntil: null,
          expiresAt: null,
          supersededBy: null,
          conflictWithId: null,
          consolidationBatchId: null,
          hitCount: 2,
          lastUsedAt: null,
          createdAt: "2026-11-20T00:00:00.000Z",
          createdBy: null,
          updatedAt: "2026-11-20T00:00:00.000Z",
        } as never,
      ],
      memories: [
        {
          id: memoryId,
          lineageId: memoryId,
          environmentId: ENV_ID,
          ownerScope: OWNER_SCOPE,
          revision: SilanRevision.make(1),
          scope: { kind: "space", spaceId: SPACE_ID },
          conversationId: null,
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId: PRINCIPAL_ID },
          status: "active",
          sensitivity: "standard",
          confirmed: true,
          pinned: true,
          summary: "Shadow tables required",
          body: "Always use shadow tables on billing_ledger migrations.",
          source: null,
          evidenceQuote: null,
          reference: null,
          validFrom: "2026-11-20T00:00:00.000Z",
          validUntil: null,
          expiresAt: null,
          supersededBy: null,
          conflictWithId: null,
          consolidationBatchId: null,
          hitCount: 2,
          lastUsedAt: null,
          createdAt: "2026-11-20T00:00:00.000Z",
          updatedAt: "2026-11-20T00:00:00.000Z",
        } as never,
        {
          id: ruleMemoryId,
          lineageId: ruleMemoryId,
          environmentId: ENV_ID,
          ownerScope: OWNER_SCOPE,
          revision: SilanRevision.make(1),
          scope: { kind: "global" },
          conversationId: null,
          kind: "workingRule",
          origin: "userStated",
          author: { kind: "user", principalId: PRINCIPAL_ID },
          status: "active",
          sensitivity: "standard",
          confirmed: true,
          pinned: false,
          summary: "Keep ledger reconciliation reports in concise bullets",
          body: "Keep ledger reconciliation reports in concise bullets",
          source: null,
          evidenceQuote: null,
          reference: null,
          validFrom: "2026-11-20T00:00:00.000Z",
          validUntil: null,
          expiresAt: null,
          supersededBy: null,
          conflictWithId: null,
          consolidationBatchId: null,
          hitCount: 0,
          lastUsedAt: null,
          createdAt: "2026-11-20T00:00:00.000Z",
          updatedAt: "2026-11-20T00:00:00.000Z",
        } as never,
        {
          id: unrelatedMemoryId,
          lineageId: unrelatedMemoryId,
          environmentId: ENV_ID,
          ownerScope: OWNER_SCOPE,
          revision: SilanRevision.make(1),
          scope: { kind: "global" },
          conversationId: null,
          kind: "preference",
          origin: "userStated",
          author: { kind: "user", principalId: PRINCIPAL_ID },
          status: "active",
          sensitivity: "standard",
          confirmed: true,
          pinned: false,
          summary: "Prefer dark mode at night",
          body: "Prefer dark mode at night",
          source: null,
          evidenceQuote: null,
          reference: null,
          validFrom: "2026-11-20T00:00:00.000Z",
          validUntil: null,
          expiresAt: null,
          supersededBy: null,
          conflictWithId: null,
          consolidationBatchId: null,
          hitCount: 0,
          lastUsedAt: null,
          createdAt: "2026-11-20T00:00:00.000Z",
          updatedAt: "2026-11-20T00:00:00.000Z",
        } as never,
      ],
      bots: [],
      settings: [],
    });

    const note142Row = deepGroups
      .flatMap((group) => group.rows)
      .find((row) => row.kind === "note" && row.title === "Note 142 Ledger Cutover");
    expect(note142Row).toMatchObject({
      kind: "note",
      title: "Note 142 Ledger Cutover",
      spaceId: SPACE_ID,
      spaceTitle: "Billing Space",
    });

    const deepMemories = deepGroups.find((group) => group.id === "memories")?.rows ?? [];
    expect(deepMemories).toEqual([
      {
        kind: "memory",
        key: `memory:${memoryId}`,
        memoryId,
        summary: "Shadow tables required",
        body: "Always use shadow tables on billing_ledger migrations.",
        spaceId: SPACE_ID,
        spaceTitle: "Billing Space",
        snippet: "Always use shadow tables on billing_ledger migrations.",
      },
      {
        kind: "memory",
        key: `memory:${ruleMemoryId}`,
        memoryId: ruleMemoryId,
        summary: "Keep ledger reconciliation reports in concise bullets",
        body: "Keep ledger reconciliation reports in concise bullets",
        spaceId: null,
        spaceTitle: null,
      },
    ]);
  });

  it("renders workspace search hits: messages, folded memory duplicates, server-only spaces, and ranks them above the create fallback", () => {
    const serverSpaceId = SilanSpaceId.make("e".repeat(32));
    const messageId = SilanMessageId.make("x".repeat(32));
    const memoryId = SilanMemoryId.make("y".repeat(32));
    const groups = buildSilanPaletteSearchGroups({
      scope: "all",
      rawQuery: "kyoto",
      canMutateSpace: true,
      hasMovableConversation: false,
      spaces: [],
      conversations: [],
      notes: [],
      ftsNotes: [
        {
          objectId: NOTE_ID,
          title: "Trip plan",
          spaceId: serverSpaceId,
          match: { blockId: SilanNoteBlockId.make("blk-1"), snippet: "Day 2 in Kyoto" },
        },
      ],
      workspaceMessages: [
        {
          conversationId: CONV_ID,
          conversationTitle: "  Autumn trip  ",
          spaceId: null,
          messageId,
          snippet: "Book the Kyoto ryokan early",
          createdAt: "2026-11-20T00:00:00.000Z",
        },
        {
          conversationId: CONV_ID,
          conversationTitle: null,
          spaceId: null,
          messageId,
          snippet: "duplicate row is ignored",
          createdAt: "2026-11-20T00:00:00.000Z",
        },
      ],
      workspaceMemories: [
        {
          memoryId,
          summary: "Prefers Kyoto in autumn",
          body: "Prefers Kyoto in autumn",
          scope: { kind: "space", spaceId: serverSpaceId },
          kind: "fact",
          sensitivity: "standard",
          updatedAt: "2026-11-20T00:00:00.000Z",
          duplicateCount: 3 as never,
        },
      ],
      workspaceSpaces: [
        {
          spaceId: serverSpaceId,
          title: "Travel",
          goal: "Plan the Kyoto trip",
          status: "active",
          updatedAt: "2026-11-20T00:00:00.000Z",
        },
      ],
      bots: [],
      settings: [],
    });

    expect(groups.map((group) => group.id)).toEqual([
      "spaces",
      "topics-notes",
      "messages",
      "memories",
      "space-actions",
    ]);
    expect(groups[0]?.rows[0]).toMatchObject({ kind: "space", spaceId: serverSpaceId });
    expect(groups[1]?.rows[0]).toMatchObject({
      kind: "note",
      spaceId: serverSpaceId,
      spaceTitle: null,
      snippet: "Day 2 in Kyoto",
    });
    expect(groups[2]?.rows).toEqual([
      {
        kind: "message",
        key: `message:${messageId}`,
        conversationId: CONV_ID,
        messageId,
        conversationTitle: "Autumn trip",
        snippet: "Book the Kyoto ryokan early",
        spaceId: null,
        spaceTitle: null,
      },
    ]);
    expect(groups[3]?.rows[0]).toMatchObject({
      kind: "memory",
      memoryId,
      spaceId: serverSpaceId,
      duplicateCount: 3,
    });
  });

  it("keeps the create fallback first only when nothing real matched", () => {
    const fallback = { id: "space-actions" as const, rows: [] };
    const quick = { id: "quick-actions" as const, rows: [] };
    const hits = { id: "messages" as const, rows: [] };
    expect(rankSilanPaletteGroups([fallback, quick], "zzz")).toEqual([fallback, quick]);
    expect(rankSilanPaletteGroups([fallback, hits], "")).toEqual([fallback, hits]);
    expect(rankSilanPaletteGroups([quick, fallback, hits], "zzz")).toEqual([quick, hits, fallback]);
  });
});
