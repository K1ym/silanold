import { IsoDateTime, type EnvironmentId } from "@t3tools/contracts";
import {
  type SilanBotId,
  type SilanConversationId,
  SilanMemoryId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanMemoryConsolidationBatchId,
  SilanMemoryGrantId,
  SilanMemoryRestorationId,
  type SilanMemoryAccessLogItem,
  type SilanMemoryConsolidationBatch,
  type SilanMemoryConsolidationDailyUsage,
  type SilanMemoryEntry,
  type SilanMemoryGrantItem,
  type SilanMemoryRestorationRecord,
  type SilanMemorySuppression,
} from "@t3tools/contracts/silan/memory";
import type {
  ImeTypingDeviceSummary,
  ImeTypingEvent,
  SilanImeListEventsInput,
} from "@t3tools/contracts/silan/ime";
import { SilanMemoryConsolidationError } from "@t3tools/contracts/silan/protocol";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { SidebarProvider } from "../../components/ui/sidebar";
import { ToastProvider } from "../../components/ui/toast";
import "~/index.css";
import { waitForSettledPopup } from "../../../test/popup";
import { render } from "../../../test/render";

const { ENV_ID, CONV_ID, SPACE_SILAN, SPACE_BILLING, BOT_ARCH, commandCalls, mockData } =
  vi.hoisted(() => ({
    ENV_ID: "env-local" as EnvironmentId,
    CONV_ID: "cccccccccccccccccccccccccccccccc" as SilanConversationId,
    SPACE_SILAN: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as SilanSpaceId,
    SPACE_BILLING: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as SilanSpaceId,
    BOT_ARCH: "bot-arch" as SilanBotId,
    commandCalls: [] as Array<{ readonly label: string; readonly payload: unknown }>,
    mockData: {
      entries: [] as SilanMemoryEntry[],
      suppressions: [] as SilanMemorySuppression[],
      accessLog: [] as SilanMemoryAccessLogItem[],
      grants: [] as SilanMemoryGrantItem[],
      batches: [] as SilanMemoryConsolidationBatch[],
      restorations: [] as SilanMemoryRestorationRecord[],
      dailyUsage: {
        usageDay: "2026-12-02",
        calls: 0,
        tokens: 0,
        costUsd: 0,
        maxCalls: 6,
        maxTokens: 120_000,
        maxCostUsd: 0.5,
        budgetExceeded: false,
      } as SilanMemoryConsolidationDailyUsage,
      undoError: null as SilanMemoryConsolidationError | null,
      typingEvents: [] as ImeTypingEvent[],
      typingDevices: [] as ImeTypingDeviceSummary[],
      spaces: [] as SilanSpaceEntry[],
      isPending: false,
      error: null as Error | null,
    },
  }));

const OWNER_SCOPE = SilanScopeId.make("s".repeat(32));
const PRINCIPAL_ID = SilanPrincipalId.make("p".repeat(32));
const MEM_ONE_ID = SilanMemoryId.make("1".repeat(32));
const MEM_TWO_ID = SilanMemoryId.make("2".repeat(32));
const MEM_SENS_ID = SilanMemoryId.make("3".repeat(32));
const GRANT_ONE_ID = SilanMemoryGrantId.make("grant-1");

function makeEntry(
  overrides: Partial<SilanMemoryEntry> & { readonly id: SilanMemoryId; readonly body: string },
): SilanMemoryEntry {
  return {
    lineageId: overrides.id,
    environmentId: ENV_ID,
    ownerScope: OWNER_SCOPE,
    revision: SilanRevision.make(1),
    scope: { kind: "global" },
    conversationId: CONV_ID,
    kind: "fact",
    origin: "userStated",
    author: { kind: "user", principalId: PRINCIPAL_ID },
    status: "active",
    sensitivity: "standard",
    confirmed: true,
    pinned: false,
    summary: overrides.body,
    source: null,
    evidenceQuote: "Original quote from user",
    reference: null,
    validFrom: "2026-11-28T10:00:00.000Z",
    validUntil: null,
    expiresAt: null,
    supersededBy: null,
    conflictWithId: null,
    consolidationBatchId: null,
    hitCount: 3,
    lastUsedAt: "2026-11-30T10:00:00.000Z",
    createdAt: "2026-11-28T10:00:00.000Z",
    updatedAt: "2026-11-28T10:00:00.000Z",
    ...overrides,
  };
}

function setup(overrides: Partial<typeof mockData> = {}) {
  silanHerForgetQueue.reset();
  commandCalls.length = 0;
  Object.assign(mockData, {
    entries: [],
    suppressions: [],
    accessLog: [],
    grants: [],
    batches: [],
    restorations: [],
    dailyUsage: {
      usageDay: "2026-12-02",
      calls: 0,
      tokens: 0,
      costUsd: 0,
      maxCalls: 6,
      maxTokens: 120_000,
      maxCostUsd: 0.5,
      budgetExceeded: false,
    },
    undoError: null,
    typingEvents: [],
    typingDevices: [],
    isPending: false,
    error: null,
    spaces: [
      {
        id: SPACE_SILAN,
        environmentId: ENV_ID,
        ownerScope: OWNER_SCOPE,
        authorPrincipalId: PRINCIPAL_ID,
        revision: SilanRevision.make(1),
        title: "Silan Dev",
        goal: "Build",
        progressSummary: null,
        blocker: null,
        nextStep: null,
        origin: "userStated",
        status: "active",
        adopted: true,
        originConversationId: null,
        source: null,
        createdAt: "2026-11-18T00:00:00.000Z",
        updatedAt: "2026-11-18T00:00:00.000Z",
        mounts: [],
      },
      {
        id: SPACE_BILLING,
        environmentId: ENV_ID,
        ownerScope: OWNER_SCOPE,
        authorPrincipalId: PRINCIPAL_ID,
        revision: SilanRevision.make(1),
        title: "Billing",
        goal: "Ledger",
        progressSummary: null,
        blocker: null,
        nextStep: null,
        origin: "userStated",
        status: "active",
        adopted: true,
        originConversationId: null,
        source: null,
        createdAt: "2026-11-18T00:00:00.000Z",
        updatedAt: "2026-11-18T00:00:00.000Z",
        mounts: [],
      },
    ],
    ...overrides,
  });
}

vi.mock(import("../shell/silanShellState"), () => ({
  silanEnvironmentSelectionAtom: () =>
    Atom.make({ status: "ready" as const, modelConfigured: true, environmentId: ENV_ID }),
  readSilanRouteMemory: () => ({
    explicitEnvironmentId: undefined,
    conversationByEnvironment: new Map(),
  }),
  rememberSilanRouteSelection: () => {},
}));

vi.mock(import("../../state/silan"), () => {
  const trueAtom = Atom.make(true);
  const stateAtom = Atom.make({
    conversations: [{ id: CONV_ID, title: "Migration Review" }],
    memorySequence: 1,
    understandingSequence: 1,
    workSequence: 1,
  });
  const botRosterAtom = Atom.make(
    AsyncResult.success({
      bots: [{ id: BOT_ARCH, name: "Arch Reviewer", lifecycle: "active" }],
      categories: [],
      groups: [],
      projectGovernance: [],
      spaceGovernance: [
        {
          spaceId: SPACE_SILAN,
          memberships: [{ botId: BOT_ARCH }],
        },
      ],
    }),
  );
  const makeCmd = (label: string) => ({
    label,
    permissionAtom: () => trueAtom,
  });
  const listAtom = Object.assign(Atom.make(null), { tag: "list" });
  return {
    silan: {
      memoryCapability: () => trueAtom,
      workCapability: () => trueAtom,
      botsCapability: () => trueAtom,
      stateAtom: () => stateAtom,
      botRosterAtom: () => botRosterAtom,
      listAtom: () => listAtom,
      revokeWork: makeCmd("revokeWork"),
    } as never,
    silanDrafts: {} as never,
  };
});

vi.mock("./silanHerQueries", () => {
  const trueAtom = Atom.make(true);
  const makeCmd = (label: string) => ({
    label,
    permissionAtom: () => trueAtom,
  });
  const entriesAtom = Object.assign(Atom.make(null), { tag: "memory-entries" });
  const accessLogAtom = Object.assign(Atom.make(null), { tag: "memory-access-log" });
  const grantsAtom = Object.assign(Atom.make(null), { tag: "memory-grants" });
  const consolidationAtom = Object.assign(Atom.make(null), { tag: "consolidation-runs" });
  const worksAtom = Object.assign(Atom.make(null), { tag: "works" });
  const sourceNoteAtom = Object.assign(Atom.make(null), { tag: "memory-source-note" });
  const transitionsAtom = Object.assign(Atom.make(null), { tag: "memory-transitions" });
  return {
    listMemoryEntriesRpcCommand: makeCmd("listMemoryEntries"),
    searchMemoryEntriesRpcCommand: makeCmd("searchMemoryEntries"),
    mutateMemoryEntryRpcCommand: makeCmd("mutateMemoryEntry"),
    revokeMemoryGrantRpcCommand: makeCmd("revokeMemoryGrant"),
    listConsolidationRunsRpcCommand: makeCmd("listConsolidationRuns"),
    runMemoryConsolidationRpcCommand: makeCmd("runMemoryConsolidation"),
    undoConsolidationBatchRpcCommand: makeCmd("undoConsolidationBatch"),
    acknowledgeMemoryRestorationRpcCommand: makeCmd("acknowledgeMemoryRestoration"),
    silanMemoryEntriesQueryAtom: () => entriesAtom,
    silanMemoryAccessLogQueryAtom: () => accessLogAtom,
    silanMemoryGrantsQueryAtom: () => grantsAtom,
    silanConsolidationRunsQueryAtom: () => consolidationAtom,
    silanOwnerWorkQueryAtom: () => worksAtom,
    silanMemorySourceNoteQueryAtom: () => sourceNoteAtom,
    silanMemoryTransitionsQueryAtom: () => transitionsAtom,
  };
});

vi.mock("./silanHerTypingQueries", () => {
  const trueAtom = Atom.make(true);
  const makeCmd = (label: string) => ({
    label,
    permissionAtom: () => trueAtom,
  });
  return {
    listImeEventsRpcCommand: makeCmd("listImeEvents"),
    exportImeEventsRpcCommand: makeCmd("exportImeEvents"),
    deleteImeEventsRpcCommand: makeCmd("deleteImeEvents"),
    promoteImeEventRpcCommand: makeCmd("promoteImeEvent"),
    silanImeEventsQueryAtom: (args: {
      readonly input: { readonly params: SilanImeListEventsInput };
    }) => Object.assign(Atom.make(null), { tag: "ime-events", params: args.input.params }),
    downloadTypingExportFile: () => {},
  };
});

vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (
    atom: { readonly tag?: string; readonly params?: SilanImeListEventsInput } | null,
  ) => {
    const refresh = () => {};
    if (!atom) return { data: null, error: null, isPending: false, isSuccess: false, refresh };
    switch (atom.tag) {
      case "memory-entries":
        if (mockData.isPending) {
          return { data: null, error: null, isPending: true, isSuccess: false, refresh };
        }
        if (mockData.error) {
          return { data: null, error: mockData.error, isPending: false, isSuccess: false, refresh };
        }
        return {
          data: {
            entries: mockData.entries,
            nextCursor: null,
            suppressions: mockData.suppressions,
            stats: {
              activeCount: mockData.entries.filter((e) => e.status === "active").length,
              pinnedCount: mockData.entries.filter((e) => e.status === "active" && e.pinned).length,
              waitingCount: mockData.entries.filter((e) => e.status === "candidate").length,
            },
          },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      case "memory-access-log":
        return {
          data: { entries: mockData.accessLog, nextCursor: null },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      case "memory-grants":
        return {
          data: { grants: mockData.grants },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      case "consolidation-runs":
        return {
          data: {
            batches: mockData.batches,
            nextCursor: null,
            restorations: mockData.restorations,
            restorationsNextCursor: null,
            dailyUsage: mockData.dailyUsage,
          },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      case "works":
        return {
          data: { works: [] },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      case "memory-transitions":
        return {
          data: { transitions: [] },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      case "ime-events": {
        const params = atom.params;
        const q = params?.query?.trim().toLowerCase() ?? "";
        const filtered = mockData.typingEvents.filter((event) => {
          if (params?.deviceSessionId && event.deviceSessionId !== params.deviceSessionId) {
            return false;
          }
          if (params?.scene && event.scene !== params.scene) {
            return false;
          }
          if (
            q &&
            !event.text.toLowerCase().includes(q) &&
            !(event.appLabel?.toLowerCase().includes(q) ?? false)
          ) {
            return false;
          }
          return true;
        });
        return {
          data: {
            events: filtered,
            nextCursor: null,
            totalCount: filtered.length,
            devices: mockData.typingDevices,
          },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      }
      default:
        return { data: {}, error: null, isPending: false, isSuccess: true, refresh };
    }
  },
}));

vi.mock(import("../spaces/silanSpacesQuery"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useSilanSpaces: () => ({
      spaces: mockData.spaces,
      spacesById: new Map(mockData.spaces.map((space) => [space.id, space])),
      isPending: false,
      error: null,
      refresh: () => {},
    }),
  };
});

vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  runAtomCommand: (async (
    _registry: unknown,
    cmd: { readonly label: string },
    payload: unknown,
  ) => {
    commandCalls.push({ label: cmd.label, payload });
    return { _tag: "Success" as const, value: { deleted: true } };
  }) as never,
}));

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (cmd: { readonly label: string }) => async (payload: unknown) => {
    commandCalls.push({ label: cmd.label, payload });
    if (cmd.label === "searchMemoryEntries") {
      return { _tag: "Success" as const, value: { entries: mockData.entries.slice(0, 1) } };
    }
    if (cmd.label === "mutateMemoryEntry") {
      const change = (payload as { input: { change: { memoryId?: SilanMemoryId } } }).input.change;
      const existing =
        mockData.entries.find((e) => e.id === change.memoryId) ?? mockData.entries[0];
      return {
        _tag: "Success" as const,
        value: {
          entry: existing
            ? { ...existing, revision: (existing.revision + 1) as SilanRevision }
            : undefined,
          deleted: false,
        },
      };
    }
    if (cmd.label === "undoConsolidationBatch") {
      if (mockData.undoError) {
        return AsyncResult.failure(Cause.fail(mockData.undoError));
      }
      return {
        _tag: "Success" as const,
        value: {
          batch: mockData.batches[0],
          restoredMemoryIds: [],
          deletedMemoryIds: [],
          scopeContextEpoch: 1,
        },
      };
    }
    if (cmd.label === "acknowledgeMemoryRestoration") {
      return {
        _tag: "Success" as const,
        value: {
          acknowledged: true,
          restoration: mockData.restorations[0]
            ? {
                ...mockData.restorations[0],
                acknowledgedAt: IsoDateTime.make("2026-12-02T03:00:00.000Z"),
              }
            : null,
        },
      };
    }
    if (cmd.label === "promoteImeEvent") {
      const eventId = (payload as { input: { eventId: string } }).input.eventId;
      const matched = mockData.typingEvents.find((event) => event.eventId === eventId);
      const memory = makeEntry({
        id: MEM_TWO_ID,
        body: matched?.text ?? "Promoted typing entry",
        status: "candidate",
        confirmed: false,
      });
      return {
        _tag: "Success" as const,
        value: {
          event: matched ? { ...matched, digestedMemoryId: memory.id } : undefined,
          memory,
          alreadyPromoted: false,
        },
      };
    }
    if (cmd.label === "deleteImeEvents") {
      return {
        _tag: "Success" as const,
        value: {
          deletedCount: 1,
          deletedCandidateMemoryCount: 0,
        },
      };
    }
    return { _tag: "Success" as const, value: { revoked: true } };
  },
}));

import type { SilanHerSearch } from "./silanHer.logic";
import { silanHerForgetQueue } from "./silanHerForgetQueue";
import { SilanHerPage } from "./SilanHerPage";

function setupConsoleFixture() {
  setup({
    entries: [
      makeEntry({
        id: MEM_ONE_ID,
        body: "Always use shadow tables on billing_ledger",
        scope: { kind: "space", spaceId: SPACE_SILAN },
        pinned: true,
        updatedAt: "2026-11-30T10:00:00.000Z",
      }),
      makeEntry({
        id: MEM_TWO_ID,
        body: "Keep weekly summaries under five bullets",
        scope: { kind: "global" },
        updatedAt: "2026-11-29T10:00:00.000Z",
      }),
      makeEntry({
        id: MEM_SENS_ID,
        body: "Wednesday evenings reserved for family clinic visits",
        scope: { kind: "global" },
        kind: "preference",
        sensitivity: "sensitive",
        updatedAt: "2026-11-28T10:00:00.000Z",
      }),
    ],
    accessLog: [
      {
        id: 11,
        environmentId: ENV_ID,
        ownerScope: OWNER_SCOPE,
        actorKind: "silan",
        botId: null,
        conversationId: CONV_ID,
        runId: null,
        workId: null,
        threadId: null,
        memoryId: MEM_ONE_ID,
        memoryRevision: SilanRevision.make(1),
        noteObjectId: null,
        noteSectionId: null,
        layer: "L2",
        accessKind: "opened",
        grantId: null,
        crossSpace: true,
        sourceSpaceId: SPACE_SILAN,
        targetSpaceId: SPACE_BILLING,
        createdAt: "2026-11-30T12:00:00.000Z",
        conversationTitle: "Migration Review",
        sourceSpaceTitle: "Silan Dev",
        targetSpaceTitle: "Billing",
        botName: null,
      },
    ],
    grants: [
      {
        grantId: GRANT_ONE_ID,
        environmentId: ENV_ID,
        ownerScope: OWNER_SCOPE,
        memoryId: MEM_ONE_ID,
        lineageId: MEM_ONE_ID,
        botId: BOT_ARCH,
        grantScope: "standing",
        workId: null,
        threadId: null,
        grantedBy: "silan",
        sourceRunId: null,
        reason: "Enforce lock-free schema rule",
        expiresAt: null,
        revokedAt: null,
        revokedBy: null,
        createdAt: "2026-11-29T10:00:00.000Z",
        botName: "Arch Reviewer",
        workTitle: null,
      },
    ],
  });
}

function renderHerPage(search: SilanHerSearch = {}) {
  return render(
    <ToastProvider>
      <SidebarProvider>
        <SilanHerPage search={search} />
      </SidebarProvider>
    </ToastProvider>,
    { router: "/her" },
  );
}

async function waitForFocusedRow(memoryId: SilanMemoryId) {
  await vi.waitFor(() => {
    const row = document.querySelector(`[data-silan-her-row-id="${memoryId}"]`);
    expect(row?.getAttribute("data-focused")).toBe("true");
  });
}

function setupConsolidationFixture() {
  const restId = SilanMemoryRestorationId.make("rest-auto-1");
  const batchId = SilanMemoryConsolidationBatchId.make("batch-tidy-1");
  setupConsoleFixture();
  mockData.restorations = [
    {
      position: 1,
      restorationId: restId,
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      conversationId: CONV_ID,
      runId: null,
      memoryId: MEM_ONE_ID,
      lineageId: MEM_ONE_ID,
      restoredRevision: SilanRevision.make(2),
      previousStatus: "active",
      attemptedAction: "delete",
      reason: "No explicit user forget instruction",
      memorySummary: "Always use shadow tables on billing_ledger",
      memoryBody: "Always use shadow tables on billing_ledger",
      acknowledgedAt: null,
      createdAt: IsoDateTime.make("2026-12-02T01:00:00.000Z"),
    },
  ];
  mockData.batches = [
    {
      position: 10,
      batchId,
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      trigger: "manual",
      mode: "llm",
      status: "applied",
      scope: null,
      conversationId: null,
      summary: "Merged 1 duplicate memory",
      operations: [
        {
          op: "merge",
          sourceIds: [MEM_ONE_ID, MEM_TWO_ID],
          keepId: MEM_ONE_ID,
          createdMemoryId: MEM_ONE_ID,
          mergedBody: "Always use shadow tables on billing_ledger",
          mergedSummary: "Always use shadow tables on billing_ledger",
        },
      ],
      touchedMemoryIds: [MEM_ONE_ID, MEM_TWO_ID],
      model: "claude-haiku",
      usageDay: "2026-12-02",
      inputTokens: 900,
      outputTokens: 200,
      costUsd: 0.001,
      createdAt: IsoDateTime.make("2026-12-02T02:00:00.000Z"),
      undoneAt: null,
    },
  ];
  return { restId, batchId };
}

describe("SilanHerPage keyboard, focus, selection, and provenance", () => {
  it("moves focus with J/K, selects current row with X for batch actions, and ignores keys inside inputs or IME", async () => {
    setupConsoleFixture();
    await using screen = await renderHerPage();

    await expect
      .element(screen.getByText(/Always use shadow tables on billing_ledger/))
      .toBeVisible();

    // J focuses the first row, J again moves to the second row, X selects ONLY the second row.
    await userEvent.keyboard("j");
    await waitForFocusedRow(MEM_ONE_ID);

    await userEvent.keyboard("j");
    await waitForFocusedRow(MEM_TWO_ID);

    await userEvent.keyboard("x");
    await expect.element(screen.getByText("1 selected")).toBeVisible();

    // P pins the selected row only (MEM_TWO_ID).
    await userEvent.keyboard("p");
    await vi.waitFor(() => {
      const pinCalls = commandCalls.filter(
        (call) =>
          call.label === "mutateMemoryEntry" &&
          (call.payload as { input: { change: { action: string } } }).input.change.action ===
            "setPinned",
      );
      expect(pinCalls).toHaveLength(1);
      expect(
        (pinCalls[0]!.payload as { input: { change: { memoryId: string } } }).input.change.memoryId,
      ).toBe(MEM_TWO_ID);
    });

    // Focus search input with `/` and submit text: must NOT trigger pin or create a memory.
    const callsBeforeSearch = commandCalls.length;
    await userEvent.keyboard("/");
    const searchInput = screen.getByRole("searchbox", { name: "Search memories" });
    await expect.element(searchInput).toHaveFocus();
    await userEvent.fill(searchInput, "shadow");
    await expect.element(searchInput).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(
      commandCalls.slice(callsBeforeSearch).filter((c) => c.label === "mutateMemoryEntry"),
    ).toHaveLength(0);

    // IME composition (keyCode 229) must never trigger batch actions.
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Backspace", keyCode: 229, bubbles: true }),
    );
    expect(silanHerForgetQueue.getHiddenKeys(ENV_ID).size).toBe(0);
  });

  it("opens provenance panel with Enter, shows real cross-space citations, revokes Bot grants, and keeps sensitive entries read-only + revoke", async () => {
    setupConsoleFixture();
    await using screen = await renderHerPage();

    await expect
      .element(screen.getByText(/Always use shadow tables on billing_ledger/))
      .toBeVisible();

    await userEvent.keyboard("j");
    await waitForFocusedRow(MEM_ONE_ID);
    await userEvent.keyboard("{Enter}");

    const detailPanel = page.getByRole("complementary", { name: "Memory details & provenance" });
    await expect.element(detailPanel).toBeVisible();
    await expect.element(detailPanel.getByText("Migration Review")).toBeVisible();
    await expect
      .element(detailPanel.getByText("Cross-space · From space “Silan Dev”"))
      .toBeVisible();
    await expect.element(detailPanel.getByText(/Enforce lock-free schema rule/)).toBeVisible();

    await userEvent.click(detailPanel.getByRole("button", { name: "Revoke" }));
    await vi.waitFor(() => {
      expect(commandCalls.some((call) => call.label === "revokeMemoryGrant")).toBe(true);
    });

    // Escape closes the provenance panel cleanly before clicking another row (also covers narrow viewports).
    await userEvent.keyboard("{Escape}");
    await expect.element(detailPanel).not.toBeInTheDocument();

    // Open the sensitive memory: shows restriction notice and NO grant-to-Bot button.
    await userEvent.click(screen.getByText("Wednesday evenings reserved for family clinic visits"));
    await expect
      .element(
        detailPanel.getByText(
          "This entry is Sensitive. Silan does not automatically grant it to external Bots.",
        ),
      )
      .toBeVisible();
    expect(document.querySelector("[data-silan-her-grant-btn]")).toBeNull();
  });

  it("defers forget via Backspace without resurrecting across unmount/remount", async () => {
    setupConsoleFixture();
    {
      await using screen = await renderHerPage();
      await expect
        .element(screen.getByText(/Always use shadow tables on billing_ledger/))
        .toBeVisible();
      await userEvent.keyboard("j");
      await waitForFocusedRow(MEM_ONE_ID);
      await userEvent.keyboard("{Backspace}");
      await expect
        .element(screen.getByText(/Always use shadow tables on billing_ledger/))
        .not.toBeInTheDocument();
      expect(commandCalls.filter((call) => call.label === "mutateMemoryEntry")).toHaveLength(0);
    }

    // Remount within the 5s undo window: forgotten row must stay hidden.
    {
      await using remounted = await renderHerPage();
      await expect
        .element(remounted.getByText("Keep weekly summaries under five bullets"))
        .toBeVisible();
      await expect
        .element(remounted.getByText(/Always use shadow tables on billing_ledger/))
        .not.toBeInTheDocument();
    }
  });

  it("renders loading, error, and empty states", async () => {
    // Loading state (static bars, no shimmer).
    setup({ isPending: true });
    {
      await using screen = await renderHerPage();
      await expect.element(screen.getByText("Loading memories…")).toBeVisible();
    }

    // Error state with Retry.
    setup({ error: new Error("offline") });
    {
      await using screen = await renderHerPage();
      await expect
        .element(screen.getByText("Could not connect to local memory store"))
        .toBeVisible();
      await expect.element(screen.getByRole("button", { name: "Retry" })).toBeVisible();
    }

    // First-time empty state.
    setup({ entries: [], suppressions: [] });
    {
      await using screen = await renderHerPage();
      await expect.element(screen.getByText("Nothing recorded yet")).toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Record first entry" }))
        .toBeVisible();
    }
  });

  it("acknowledges the host-restore banner and opens the restored memory detail", async () => {
    const { restId } = setupConsolidationFixture();
    await using screen = await renderHerPage({ tab: "about" });
    const banner = screen.getByRole("status");
    await expect
      .element(banner.getByText("System automatically blocked and restored 1 memory"))
      .toBeVisible();
    expect(document.querySelector("[data-silan-her-tab-dot]")).not.toBeNull();

    await userEvent.click(banner.getByRole("button", { name: "View memory" }));
    const detailPanel = page.getByRole("complementary", {
      name: "Memory details & provenance",
    });
    await expect.element(detailPanel).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(detailPanel).not.toBeInTheDocument();

    await userEvent.click(banner.getByRole("button", { name: "Got it" }));
    await vi.waitFor(() => {
      const ackCalls = commandCalls.filter((c) => c.label === "acknowledgeMemoryRestoration");
      expect(ackCalls).toHaveLength(1);
      expect(
        (ackCalls[0]!.payload as { input: { restorationId: string } }).input.restorationId,
      ).toBe(restId);
    });
    await expect
      .element(screen.getByText("System automatically blocked and restored 1 memory"))
      .not.toBeInTheDocument();
  });

  it("confirms tidy batch undo and surfaces undoConflict before a clean retry", async () => {
    setupConsolidationFixture();
    mockData.undoError = new SilanMemoryConsolidationError({
      reason: "undoConflict",
      conflictingMemoryIds: [MEM_ONE_ID],
    });
    await using screen = await renderHerPage({ tab: "tidy" });
    await expect.element(screen.getByText("Merged 1")).toBeVisible();

    const undoDialog = page.getByRole("dialog", { name: "Undo this organize pass?" });

    // Cancel does not send undo RPC.
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitForSettledPopup(undoDialog);
    await userEvent.click(undoDialog.getByRole("button", { name: "Cancel" }));
    await expect.element(undoDialog).not.toBeInTheDocument();
    expect(commandCalls.filter((c) => c.label === "undoConsolidationBatch")).toHaveLength(0);

    // Confirm with undoConflict shows honest conflict naming the conflicting memory.
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitForSettledPopup(undoDialog);
    await userEvent.click(undoDialog.getByRole("button", { name: "Confirm undo" }));
    await expect.element(undoDialog).not.toBeInTheDocument();
    await vi.waitFor(() => {
      expect(commandCalls.filter((c) => c.label === "undoConsolidationBatch")).toHaveLength(1);
    });
    const conflictAlert = screen.getByRole("alert");
    await expect
      .element(
        conflictAlert.getByText(
          "Cannot undo automatically. These memories changed after this batch:",
        ),
      )
      .toBeVisible();
    await expect
      .element(conflictAlert.getByText("Always use shadow tables on billing_ledger"))
      .toBeVisible();

    // Confirm when server succeeds clears the conflict alert.
    mockData.undoError = null;
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitForSettledPopup(undoDialog);
    await userEvent.click(undoDialog.getByRole("button", { name: "Confirm undo" }));
    await expect.element(undoDialog).not.toBeInTheDocument();
    await vi.waitFor(() => {
      expect(commandCalls.filter((c) => c.label === "undoConsolidationBatch")).toHaveLength(2);
    });
    await expect.element(conflictAlert).not.toBeInTheDocument();
  });

  it("renders, searches, promotes, and deletes IME typing entries on the Typing tab", async () => {
    setup({
      typingEvents: [
        {
          position: 2,
          eventId: "ime-evt-1",
          deviceSessionId: "sess-tablet-1",
          deviceLabel: "Silan IME · Lenovo TB324ZC",
          kind: "committed_text",
          scene: "chat",
          appLabel: "WeChat",
          text: "Let's sync on Thursday afternoon about the release.",
          meta: null,
          occurredAt: IsoDateTime.make("2026-12-16T07:30:00.000Z"),
          receivedAt: IsoDateTime.make("2026-12-16T07:31:00.000Z"),
          digestedMemoryId: null,
        },
        {
          position: 1,
          eventId: "ime-evt-2",
          deviceSessionId: "sess-phone-1",
          deviceLabel: "Silan IME · Pixel 9",
          kind: "voice_polish",
          scene: "note",
          appLabel: "Obsidian",
          text: "Buy oat milk and coffee beans on the way home.",
          meta: null,
          occurredAt: IsoDateTime.make("2026-12-15T18:10:00.000Z"),
          receivedAt: IsoDateTime.make("2026-12-15T18:11:00.000Z"),
          digestedMemoryId: MEM_ONE_ID,
        },
      ],
      typingDevices: [
        {
          deviceSessionId: "sess-tablet-1",
          deviceLabel: "Silan IME · Lenovo TB324ZC",
          eventCount: 1,
          lastOccurredAt: IsoDateTime.make("2026-12-16T07:30:00.000Z"),
        },
        {
          deviceSessionId: "sess-phone-1",
          deviceLabel: "Silan IME · Pixel 9",
          eventCount: 1,
          lastOccurredAt: IsoDateTime.make("2026-12-15T18:10:00.000Z"),
        },
      ],
    });
    await using screen = await renderHerPage({ tab: "typing" });

    // List renders text, app label, device label, and promoted badge.
    const firstRow = screen.getByRole("listitem").nth(0);
    await expect
      .element(firstRow.getByText("Let's sync on Thursday afternoon about the release."))
      .toBeVisible();
    await expect.element(firstRow.getByText("WeChat")).toBeVisible();
    await expect.element(firstRow.getByText("Silan IME · Lenovo TB324ZC")).toBeVisible();

    const secondRow = screen.getByRole("listitem").nth(1);
    await expect.element(secondRow.getByText("Promoted")).toBeVisible();
    await expect.element(secondRow.getByText("Obsidian")).toBeVisible();

    // Search filters rows after debounce.
    const searchInput = screen.getByRole("searchbox", { name: "Search typing history" });
    await userEvent.fill(searchInput, "Thursday");
    await expect
      .element(screen.getByText("Buy oat milk and coffee beans on the way home."))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByText("Let's sync on Thursday afternoon about the release."))
      .toBeVisible();

    // Promote sends RPC and marks the row as Promoted.
    const matchingRow = screen.getByRole("listitem").nth(0);
    await userEvent.click(matchingRow.getByRole("button", { name: "Remember" }));
    await vi.waitFor(() => {
      const promoteCalls = commandCalls.filter((call) => call.label === "promoteImeEvent");
      expect(promoteCalls).toHaveLength(1);
      expect((promoteCalls[0]!.payload as { input: { eventId: string } }).input.eventId).toBe(
        "ime-evt-1",
      );
    });
    await expect.element(matchingRow.getByText("Promoted")).toBeVisible();

    // Delete sends RPC and removes the row.
    await userEvent.click(matchingRow.getByRole("button", { name: "Delete" }));
    await vi.waitFor(() => {
      const deleteCalls = commandCalls.filter((call) => call.label === "deleteImeEvents");
      expect(deleteCalls).toHaveLength(1);
      expect(
        (deleteCalls[0]!.payload as { input: { eventIds?: string[] } }).input.eventIds,
      ).toEqual(["ime-evt-1"]);
    });
    await expect
      .element(screen.getByText("Let's sync on Thursday afternoon about the release."))
      .not.toBeInTheDocument();
  });
});
