import { EnvironmentId } from "@t3tools/contracts";
import type { SilanGetBotRosterResult } from "@t3tools/contracts/silan/bots";
import {
  SilanBotId,
  SilanConversationId,
  SilanMemoryId,
  SilanNoteBlockId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry, SilanMemorySuppression } from "@t3tools/contracts/silan/memory";
import type { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";

import {
  SILAN_HER_MAX_BATCH_SELECTION,
  SILAN_HER_SEARCH_LIMIT,
  buildListMemoryEntriesParams,
  buildRecordMemoryEntryChange,
  buildSearchMemoryEntriesParams,
  computeVirtualWindow,
  filterSilanHerDecidedWorks,
  isEntryRestrictedForBotGrants,
  isSilanHerSearchCapped,
  matchesMemoryFocus,
  memoryEntryKey,
  parseSilanHerScopeFilter,
  projectSilanHerConsoleView,
  resolveBatchActionTargets,
  resolveMemoryNoteSource,
  resolveSilanHerKeyAction,
  resolveSpaceMemberBotsForEntry,
  toggleBatchSelectionId,
  validateSilanHerSearch,
} from "./silanHer.logic";

const ENV_ID = EnvironmentId.make("env-local");
const OWNER_SCOPE = SilanScopeId.make("s".repeat(32));
const PRINCIPAL_ID = SilanPrincipalId.make("p".repeat(32));
const CONV_A = SilanConversationId.make("c".repeat(32));
const SPACE_SILAN = SilanSpaceId.make("a".repeat(32));
const SPACE_BILLING = SilanSpaceId.make("b".repeat(32));
const BOT_ARCH = SilanBotId.make("bot-arch");
const BOT_ARCHIVED = SilanBotId.make("bot-old");

function makeEntry(
  overrides: Omit<Partial<SilanMemoryEntry>, "id"> & { readonly id: string; readonly body: string },
): SilanMemoryEntry {
  const id = SilanMemoryId.make(overrides.id.padEnd(32, "0").slice(0, 32));
  return {
    lineageId: id,
    environmentId: ENV_ID,
    ownerScope: OWNER_SCOPE,
    revision: SilanRevision.make(1),
    scope: { kind: "global" },
    conversationId: CONV_A,
    kind: "fact",
    origin: "userStated",
    author: { kind: "user", principalId: PRINCIPAL_ID },
    status: "active",
    sensitivity: "standard",
    confirmed: true,
    pinned: false,
    summary: overrides.body.slice(0, 80),
    source: null,
    evidenceQuote: null,
    reference: null,
    validFrom: "2026-11-20T10:00:00.000Z",
    validUntil: null,
    expiresAt: null,
    supersededBy: null,
    conflictWithId: null,
    consolidationBatchId: null,
    hitCount: 0,
    lastUsedAt: null,
    createdAt: "2026-11-20T10:00:00.000Z",
    updatedAt: "2026-11-20T10:00:00.000Z",
    ...overrides,
    id,
  };
}

describe("silanHer.logic", () => {
  it("validates route search and maps legacy done tab cleanly", () => {
    expect(validateSilanHerSearch({ tab: "about", space: "global", focus: "memory:m1" })).toEqual({
      tab: "about",
      space: "global",
      focus: "memory:m1",
    });
    expect(validateSilanHerSearch({ tab: "inProgress" })).toEqual({ tab: "inProgress" });
    expect(validateSilanHerSearch({ tab: "upcoming" })).toEqual({ tab: "inProgress" });
    expect(validateSilanHerSearch({ tab: "tidy" })).toEqual({ tab: "tidy" });
    expect(validateSilanHerSearch({ tab: "done" })).toEqual({ tab: "decided" });
    expect(validateSilanHerSearch({ tab: "matters" })).toEqual({});
  });

  it("builds list and server-search params for scope, kind, sensitivity, and status filters", () => {
    const botParams = buildListMemoryEntriesParams({
      scope: parseSilanHerScopeFilter("bot"),
      kind: "commemorative",
      sensitivity: "commemorative",
      status: "paused",
    });
    expect(botParams).toMatchObject({
      scopeKinds: ["bot", "botInSpace"],
      kinds: ["commemorative", "witness"],
      sensitivities: ["commemorative"],
      statuses: ["paused"],
      includeSuppressed: true,
    });

    const spaceSearch = buildSearchMemoryEntriesParams("shadow table", {
      scope: parseSilanHerScopeFilter(SPACE_BILLING),
      kind: "fact",
      sensitivity: "standard",
      status: "all",
    });
    expect(spaceSearch).toMatchObject({
      query: "shadow table",
      spaceId: SPACE_BILLING,
      kinds: ["fact"],
      sensitivities: ["standard"],
      statuses: ["active", "paused", "candidate"],
    });
    expect(
      buildSearchMemoryEntriesParams("   ", {
        scope: { kind: "all" },
        kind: "all",
        sensitivity: "all",
        status: "active",
      }),
    ).toBeNull();
  });

  it("flags a full memory search page as capped so the list says matches were left out (SILAN-045)", () => {
    const search = buildSearchMemoryEntriesParams("报价", {
      scope: { kind: "all" },
      kind: "all",
      sensitivity: "all",
      status: "all",
    });
    // Search has no cursor: the request cap is the only page the user ever sees.
    expect(search?.limit).toBe(SILAN_HER_SEARCH_LIMIT);
    expect(isSilanHerSearchCapped(null)).toBe(false);
    expect(isSilanHerSearchCapped(0)).toBe(false);
    expect(isSilanHerSearchCapped(SILAN_HER_SEARCH_LIMIT - 1)).toBe(false);
    expect(isSilanHerSearchCapped(SILAN_HER_SEARCH_LIMIT)).toBe(true);
    // The plain list stays paged instead: a full page carries a cursor for "Load more".
    expect(
      buildListMemoryEntriesParams(
        { scope: { kind: "all" }, kind: "all", sensitivity: "all", status: "all" },
        { before: 7 },
      ),
    ).toMatchObject({ before: 7 });
  });

  it("projects waiting candidates, pinned-first sorting, single-space suppression, and pending-forget stats", () => {
    const pinned = makeEntry({
      id: "m-pin",
      body: "Always lead with conclusion",
      pinned: true,
      updatedAt: "2026-11-20T10:00:00.000Z",
    });
    const newer = makeEntry({
      id: "m-new",
      body: "Use shadow table for ledger migrations",
      scope: { kind: "space", spaceId: SPACE_BILLING },
      updatedAt: "2026-11-29T10:00:00.000Z",
    });
    const cand = makeEntry({
      id: "m-cand",
      body: "Avoid late releases on Wednesday",
      status: "candidate",
      sensitivity: "sensitive",
    });

    const view = projectSilanHerConsoleView({
      entries: [newer, pinned, cand],
      suppressions: [],
      serverStats: { activeCount: 2, pinnedCount: 1, waitingCount: 1 },
      filters: {
        scope: { kind: "space", spaceId: SPACE_BILLING },
        kind: "all",
        sensitivity: "all",
        status: "active",
      },
      searchQuery: "",
      hiddenKeys: new Set([memoryEntryKey(pinned.id)]),
    });

    expect(view.isSingleSpaceFilter).toBe(true);
    expect(view.waitingEntries.map((e) => e.id)).toEqual([cand.id]);
    expect(view.listEntries.map((e) => e.id)).toEqual([newer.id]);
    expect(view.stats).toEqual({ activeCount: 1, pinnedCount: 0, waitingCount: 1 });
    expect(view.isFirstTimeEmpty).toBe(false);

    const emptyView = projectSilanHerConsoleView({
      entries: [],
      suppressions: [],
      serverStats: { activeCount: 0, pinnedCount: 0, waitingCount: 0 },
      filters: {
        scope: { kind: "all" },
        kind: "all",
        sensitivity: "all",
        status: "active",
      },
      searchQuery: "",
    });
    expect(emptyView.isFirstTimeEmpty).toBe(true);
  });

  it("matches deep-link focus across memory, bare id, and migrated u: understanding ids", () => {
    const memId = SilanMemoryId.make("m".repeat(32));
    const uMemId = SilanMemoryId.make(`u:${"u".repeat(30)}`);
    expect(matchesMemoryFocus(`memory:${memId}`, memId)).toBe(true);
    expect(matchesMemoryFocus(memId, memId)).toBe(true);
    expect(matchesMemoryFocus(`understanding:${"u".repeat(30)}`, uMemId)).toBe(true);
  });

  it("restricts sensitive and commemorative entries from automatic space-member Bot access", () => {
    const roster = {
      bots: [
        { id: BOT_ARCH, name: "Arch Reviewer", lifecycle: "active" },
        { id: BOT_ARCHIVED, name: "Retired Bot", lifecycle: "archived" },
      ],
      spaceGovernance: [
        {
          spaceId: SPACE_SILAN,
          memberships: [{ botId: BOT_ARCH }, { botId: BOT_ARCHIVED }],
        },
      ],
    } as unknown as SilanGetBotRosterResult;

    const standardSpace = makeEntry({
      id: "m-std",
      body: "Use Colab pool",
      scope: { kind: "space", spaceId: SPACE_SILAN },
      sensitivity: "standard",
    });
    const sensitiveSpace = makeEntry({
      id: "m-sens",
      body: "Wednesday clinic",
      scope: { kind: "space", spaceId: SPACE_SILAN },
      sensitivity: "sensitive",
    });
    const commSpace = makeEntry({
      id: "m-comm",
      body: "Kyoto cafe",
      scope: { kind: "space", spaceId: SPACE_SILAN },
      kind: "commemorative",
      sensitivity: "commemorative",
    });

    expect(isEntryRestrictedForBotGrants(standardSpace)).toBe(false);
    expect(isEntryRestrictedForBotGrants(sensitiveSpace)).toBe(true);
    expect(isEntryRestrictedForBotGrants(commSpace)).toBe(true);

    expect(resolveSpaceMemberBotsForEntry(standardSpace, roster)).toEqual([
      { id: BOT_ARCH, name: "Arch Reviewer" },
    ]);
    expect(resolveSpaceMemberBotsForEntry(sensitiveSpace, roster)).toEqual([]);
    expect(resolveSpaceMemberBotsForEntry(commSpace, roster)).toEqual([]);
  });

  it("enforces Linear-style keyboard shortcuts with IME, input, overlay, and layered Escape guards", () => {
    const base = {
      key: "p",
      keyCode: 80,
      isComposing: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      inField: false,
      backgroundOverlayOpen: false,
      helpOpen: false,
      moveScopeOpen: false,
      hasEditing: false,
      hasRecordOpen: false,
      hasDetailOpen: false,
      activeTab: "about" as const,
      hasListItems: true,
      hasFocusedItem: true,
      selectionCount: 0,
      hasBlockedItems: true,
    };

    expect(resolveSilanHerKeyAction(base)).toBe("pin");
    expect(resolveSilanHerKeyAction({ ...base, key: "j" })).toBe("next");
    expect(resolveSilanHerKeyAction({ ...base, key: "k" })).toBe("prev");
    expect(resolveSilanHerKeyAction({ ...base, key: "Enter" })).toBe("toggle-detail");
    expect(resolveSilanHerKeyAction({ ...base, key: "x" })).toBe("toggle-select");
    expect(resolveSilanHerKeyAction({ ...base, key: "e" })).toBe("edit");
    expect(resolveSilanHerKeyAction({ ...base, key: "m" })).toBe("move");
    expect(resolveSilanHerKeyAction({ ...base, key: "s" })).toBe("pause");
    expect(resolveSilanHerKeyAction({ ...base, key: "Backspace" })).toBe("forget");
    expect(resolveSilanHerKeyAction({ ...base, key: "u" })).toBe("unblock");
    expect(resolveSilanHerKeyAction({ ...base, key: "/" })).toBe("focus-search");
    expect(resolveSilanHerKeyAction({ ...base, key: "n" })).toBe("open-record");
    expect(resolveSilanHerKeyAction({ ...base, key: "?" })).toBe("toggle-help");

    // IME composition (isComposing or keyCode 229) must never fire shortcuts.
    expect(resolveSilanHerKeyAction({ ...base, isComposing: true })).toBe("ignore");
    expect(resolveSilanHerKeyAction({ ...base, keyCode: 229 })).toBe("ignore");

    // Input fields and overlays block single-key actions.
    expect(resolveSilanHerKeyAction({ ...base, inField: true })).toBe("ignore");
    expect(resolveSilanHerKeyAction({ ...base, backgroundOverlayOpen: true })).toBe("ignore");
    expect(resolveSilanHerKeyAction({ ...base, metaKey: true })).toBe("ignore");
    expect(resolveSilanHerKeyAction({ ...base, activeTab: "decided" })).toBe("ignore");

    // Layered Escape priority.
    expect(resolveSilanHerKeyAction({ ...base, key: "Escape", helpOpen: true })).toBe(
      "escape-help",
    );
    expect(resolveSilanHerKeyAction({ ...base, key: "Escape", moveScopeOpen: true })).toBe(
      "escape-move",
    );
    expect(resolveSilanHerKeyAction({ ...base, key: "Escape", hasEditing: true })).toBe(
      "escape-edit",
    );
    expect(resolveSilanHerKeyAction({ ...base, key: "Escape", hasRecordOpen: true })).toBe(
      "escape-record",
    );
    expect(resolveSilanHerKeyAction({ ...base, key: "Escape", hasDetailOpen: true })).toBe(
      "escape-detail",
    );
    expect(resolveSilanHerKeyAction({ ...base, key: "Escape", selectionCount: 2 })).toBe(
      "escape-selection",
    );
    expect(resolveSilanHerKeyAction({ ...base, key: "Escape", inField: true })).toBe("escape-blur");
    expect(resolveSilanHerKeyAction({ ...base, key: "Escape" })).toBe("escape-focus");
  });

  it("caps batch selection to 50 and targets current selection only when selected", () => {
    let selected: ReadonlySet<SilanMemoryId> = new Set();
    for (let i = 0; i < SILAN_HER_MAX_BATCH_SELECTION + 5; i += 1) {
      selected = toggleBatchSelectionId(selected, SilanMemoryId.make(String(i).padStart(32, "0")));
    }
    expect(selected.size).toBe(SILAN_HER_MAX_BATCH_SELECTION);

    const focused = SilanMemoryId.make("focused".padEnd(32, "0"));
    const pick = SilanMemoryId.make("picked".padEnd(32, "0"));
    expect(resolveBatchActionTargets(new Set([pick]), focused)).toEqual([pick]);
    expect(resolveBatchActionTargets(new Set(), focused)).toEqual([focused]);
  });

  it("virtualizes large lists while keeping focused or editing row pinned in window", () => {
    expect(
      computeVirtualWindow({ itemCount: 20, scrollTop: 0, viewportHeight: 600 }).virtualized,
    ).toBe(false);

    const win = computeVirtualWindow({
      itemCount: 120,
      scrollTop: 1280,
      viewportHeight: 640,
      estimatedRowHeight: 64,
      overscan: 4,
      pinnedIndex: 5,
    });
    expect(win.virtualized).toBe(true);
    expect(win.start).toBe(5);
    expect(win.end).toBeGreaterThan(20);
    expect(win.topSpacerPx).toBe(5 * 64);
    expect(win.bottomSpacerPx).toBeGreaterThan(0);
  });

  it("builds record change and filters self-approved works for the calls tab", () => {
    expect(
      buildRecordMemoryEntryChange({
        body: "  Use tabs for Makefiles  ",
        spaceId: SPACE_SILAN,
        kind: "fact",
        sensitivity: "standard",
      }),
    ).toEqual({
      action: "record",
      scope: { kind: "space", spaceId: SPACE_SILAN },
      kind: "fact",
      body: "Use tabs for Makefiles",
      sensitivity: "standard",
    });

    const works: SilanWork[] = [
      {
        id: "w1" as SilanWorkId,
        environmentId: ENV_ID,
        ownerScope: OWNER_SCOPE,
        conversationId: CONV_A,
        spaceId: SPACE_SILAN,
        revision: SilanRevision.make(1),
        title: "Run forget queue unit tests",
        goal: "Verify forget queue",
        status: "approved",
        approval: {
          by: "silan",
          decision: "selfApproved",
          at: "2026-11-30T10:00:00.000Z",
          reason: "Low-risk test run",
        },
        expiresAt: "2026-12-01T10:00:00.000Z",
      } as unknown as SilanWork,
      {
        id: "w2" as SilanWorkId,
        environmentId: ENV_ID,
        ownerScope: OWNER_SCOPE,
        conversationId: CONV_A,
        spaceId: SPACE_BILLING,
        revision: SilanRevision.make(1),
        title: "User approved deploy",
        goal: "Deploy",
        status: "approved",
        approval: {
          by: "user",
          decision: "approved",
          at: "2026-11-30T11:00:00.000Z",
        },
        expiresAt: "2026-12-01T10:00:00.000Z",
      } as unknown as SilanWork,
    ];
    const filtered = filterSilanHerDecidedWorks({
      works,
      scope: { kind: "space", spaceId: SPACE_SILAN },
      searchQuery: "forget",
    });
    expect(filtered.map((w) => w.id)).toEqual(["w1"]);
    const _sup: SilanMemorySuppression | null = null;
    expect(_sup).toBeNull();
  });

  it("resolves note source objectId and optional blockId from memory source or reference", () => {
    const noteId = SilanWorkObjectId.make("note-1");
    const blockId = SilanNoteBlockId.make("blk-7");
    expect(
      resolveMemoryNoteSource({
        source: { kind: "note", id: noteId, revision: SilanRevision.make(2), blockId },
        reference: null,
      }),
    ).toEqual({ objectId: noteId, blockId });

    expect(
      resolveMemoryNoteSource({
        source: { kind: "note", id: noteId, revision: SilanRevision.make(2) },
        reference: { kind: "note", id: noteId, revision: SilanRevision.make(2), blockId },
      }),
    ).toEqual({ objectId: noteId, blockId });

    expect(
      resolveMemoryNoteSource({
        source: { kind: "userMessage", id: "exp-1", revision: SilanRevision.make(1) },
        reference: null,
      }),
    ).toBeNull();
  });
});
