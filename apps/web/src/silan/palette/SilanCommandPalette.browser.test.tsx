import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import {
  SilanBotGroupId,
  SilanBotId,
  type SilanBotGroup,
  type SilanBotRosterEntry,
} from "@t3tools/contracts/silan/bots";
import {
  SilanConversationId,
  SilanMemoryId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
  type SilanConversation,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { waitForSettledPopup } from "../../../test/popup";
import { act, render } from "../../../test/render";
import { openCommandPalette } from "../../commandPaletteBus";
import { CommandPalette } from "../../components/CommandPalette";
import { useCommandPaletteStore } from "../../commandPaletteStore";
import { silanTopicPanelRef, useRightPanelStore } from "../../rightPanelStore";

const {
  ENV_ID,
  OWNER_SCOPE,
  PRINCIPAL_ID,
  SPACE_RELEASE,
  SPACE_ESP,
  CONV_ID,
  NOTE_ID,
  MEMORY_ID,
  BOT_ID,
  GROUP_ID,
  INITIAL_CONVERSATION,
  commandCalls,
  notesListCalls,
  mockState,
} = vi.hoisted(() => {
  const envId = "env-local" as EnvironmentId;
  const ownerScope = "s".repeat(32) as SilanScopeId;
  const convId = "c".repeat(32) as SilanConversationId;
  const initialConversation: SilanConversation = {
    id: convId,
    environmentId: envId,
    ownerScope,
    createdByPrincipalId: "p".repeat(32) as SilanPrincipalId,
    revision: 2 as SilanRevision,
    title: "Pick a 27-inch monitor",
    spaceId: null,
    lifecycle: "active",
    messageCount: 1 as SilanConversation["messageCount"],
    lastMessageAt: "2026-11-20T00:00:00.000Z",
    createdAt: "2026-11-20T00:00:00.000Z",
    updatedAt: "2026-11-20T00:00:00.000Z",
  };
  return {
    ENV_ID: envId,
    OWNER_SCOPE: ownerScope,
    PRINCIPAL_ID: "p".repeat(32) as SilanPrincipalId,
    SPACE_RELEASE: "a".repeat(32) as SilanSpaceId,
    SPACE_ESP: "b".repeat(32) as SilanSpaceId,
    CONV_ID: convId,
    NOTE_ID: "d".repeat(32) as SilanWorkObjectId,
    MEMORY_ID: "m".repeat(32) as SilanMemoryId,
    BOT_ID: "e".repeat(32) as SilanBotId,
    GROUP_ID: "f".repeat(32) as SilanBotGroupId,
    INITIAL_CONVERSATION: initialConversation,
    commandCalls: [] as Array<{ readonly label: string; readonly payload: unknown }>,
    notesListCalls: [] as Array<unknown>,
    mockState: {
      explicitEnvironmentId: undefined as EnvironmentId | undefined,
      spaces: [] as ReadonlyArray<SilanSpaceEntry>,
      conversations: [initialConversation] as ReadonlyArray<SilanConversation>,
      notes: [] as ReadonlyArray<SilanNotePage>,
      memories: [] as ReadonlyArray<SilanMemoryEntry>,
      bots: [] as ReadonlyArray<SilanBotRosterEntry>,
      groups: [] as ReadonlyArray<SilanBotGroup>,
    },
  };
});

vi.mock("../../state/environments", async (original) => {
  const actual = await original<typeof import("../../state/environments")>();
  return {
    ...actual,
    useEnvironments: () => ({
      isReady: true,
      environments: [
        {
          environmentId: ENV_ID,
          label: "Local",
          entry: { target: { _tag: "PrimaryConnectionTarget" } },
          connection: { phase: "connected" },
          serverConfig: {
            silanConversations: true,
            silanModelSettings: true,
            silanNotes: true,
            environment: { capabilities: {} },
          },
        },
      ] as never,
    }),
    usePrimaryEnvironmentId: () => ENV_ID,
  };
});

vi.mock("../shell/silanShellState", async (original) => {
  const actual = await original<typeof import("../shell/silanShellState")>();
  return {
    ...actual,
    useSilanShellEnvironmentState: () => ({
      environmentId: ENV_ID,
      explicitEnvironmentId: mockState.explicitEnvironmentId,
      activeConversationId: CONV_ID,
      works: [],
    }),
  };
});

vi.mock("../../state/silan", async () => {
  const { Atom } = await import("effect/reactivity");
  const trueAtom = Atom.make(true);
  const stateAtom = Atom.make({
    generation: 1,
    afterSequence: 0,
    matterSequence: 0,
    memorySequence: 0,
    understandingSequence: 0,
    workSequence: 0,
    conversations: [INITIAL_CONVERSATION] as ReadonlyArray<SilanConversation>,
    conversationCursor: null,
    details: new Map(),
    pending: new Map(),
  });
  return {
    silan: {
      workCapability: () => trueAtom,
      memoryCapability: () => trueAtom,
      notesCapability: () => trueAtom,
      understandingCapability: () => trueAtom,
      stateAtom: () => stateAtom,
      listAtom: () => ({ tag: "list" }),
      notes: {
        list: (arg: unknown) => {
          notesListCalls.push(arg);
          return { tag: "notes" };
        },
      },
    } as never,
    silanDrafts: {} as never,
  };
});

vi.mock("./silanPaletteCommands", async () => {
  const { Atom } = await import("effect/reactivity");
  const trueAtom = Atom.make(true);
  return {
    mutateSilanSpaceCommand: {
      label: "silan-mutate-space",
      permissionAtom: () => trueAtom,
    },
    setSilanConversationSpaceCommand: {
      label: "silan-set-conversation-space",
      permissionAtom: () => trueAtom,
    },
    searchSilanWorkspaceCommand: {
      label: "silan-search-workspace",
      permissionAtom: () => trueAtom,
    },
  };
});

vi.mock("../spaces/silanSpacesQuery", async (original) => {
  const actual = await original<typeof import("../spaces/silanSpacesQuery")>();
  return {
    ...actual,
    useSilanSpaces: () => ({
      spaces: mockState.spaces,
      spacesById: new Map(mockState.spaces.map((space) => [space.id, space])),
      isPending: false,
      error: null,
      refresh: () => {},
    }),
  };
});

vi.mock("../bots/botOperations", () => ({
  useSilanBotWorkspace: () => ({
    roster: {
      bots: mockState.bots,
      categories: [],
      groups: mockState.groups,
      projects: [],
    },
    isPending: false,
    error: null,
    refresh: () => {},
  }),
}));

vi.mock("@t3tools/client-runtime/state/runtime", async (original) => {
  const actual = await original<typeof import("@t3tools/client-runtime/state/runtime")>();
  const { AsyncResult } = await import("effect/reactivity");
  return {
    ...actual,
    runAtomCommand: async () =>
      AsyncResult.success({
        pages: [],
        entries: [],
        query: "",
        notes: [],
        messages: [],
        memories: [],
        spaces: [],
      }),
  };
});

vi.mock("../her/silanHerQueries", async () => {
  const { Atom } = await import("effect/reactivity");
  const trueAtom = Atom.make(true);
  return {
    searchMemoryEntriesRpcCommand: {
      label: "searchMemoryEntries",
      permissionAtom: () => trueAtom,
    },
    silanMemoryEntriesQueryAtom: (arg: {
      readonly input: { readonly params: { readonly statuses?: ReadonlyArray<string> } };
    }) => ({
      tag: arg.input.params.statuses?.[0] === "candidate" ? "memory-candidates" : "memory-entries",
    }),
    silanOwnerWorkQueryAtom: () => ({ tag: "works" }),
  };
});

vi.mock("../../state/query", async (original) => {
  const actual = await original<typeof import("../../state/query")>();
  return {
    ...actual,
    useEnvironmentQuery: (atom: { readonly tag?: string } | null) => {
      const refresh = () => {};
      if (!atom)
        return {
          data: null,
          dataUpdatedAt: 0,
          error: null,
          failure: null,
          isPending: false,
          isSuccess: false,
          refresh,
        };
      if (atom.tag === "notes") {
        return {
          data: { pages: mockState.notes, nextCursor: null },
          dataUpdatedAt: 1,
          error: null,
          failure: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      }
      if (atom.tag === "memory-entries") {
        return {
          data: { entries: mockState.memories, nextCursor: null },
          dataUpdatedAt: 1,
          error: null,
          failure: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      }
      if (atom.tag === "memory-candidates") {
        return {
          data: { entries: [], nextCursor: null },
          dataUpdatedAt: 1,
          error: null,
          failure: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      }
      return {
        data: {},
        dataUpdatedAt: 1,
        error: null,
        failure: null,
        isPending: false,
        isSuccess: true,
        refresh,
      };
    },
  };
});

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (cmd: { readonly label: string }) => async (payload: unknown) => {
    commandCalls.push({ label: cmd.label, payload });
    if (cmd.label === "silan-mutate-space") {
      return {
        _tag: "Success" as const,
        value: {
          space: {
            id: SPACE_RELEASE,
            title: "Release Hub",
          },
          mounts: [],
        },
      };
    }
    if (cmd.label === "silan-set-conversation-space") {
      return {
        _tag: "Success" as const,
        value: {
          conversation: {
            ...mockState.conversations[0]!,
            spaceId: SPACE_ESP,
          },
        },
      };
    }
    return { _tag: "Success" as const, value: {} };
  },
}));

function setup() {
  commandCalls.length = 0;
  notesListCalls.length = 0;
  mockState.explicitEnvironmentId = undefined;
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  useRightPanelStore.setState(useRightPanelStore.getInitialState(), true);
  mockState.spaces = [
    {
      id: SPACE_ESP,
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      authorPrincipalId: PRINCIPAL_ID,
      revision: SilanRevision.make(1),
      title: "ESP32 Desk Display",
      goal: "Desktop hardware & e-ink",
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
    {
      id: SPACE_RELEASE,
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      authorPrincipalId: PRINCIPAL_ID,
      revision: SilanRevision.make(1),
      title: "Silan 1 Launch",
      goal: "Public launch checklist",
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
  ];
  mockState.conversations = [INITIAL_CONVERSATION];
  mockState.notes = [
    {
      id: NOTE_ID,
      kind: "note",
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      spaceId: SPACE_RELEASE,
      revision: SilanRevision.make(1),
      lifecycle: "active",
      readOnly: false,
      title: "Launch Walkthrough Checklist",
      createdAt: "2026-11-20T00:00:00.000Z",
      updatedAt: "2026-11-20T00:00:00.000Z",
      createdBy: { principalId: PRINCIPAL_ID, actor: "client" },
      updatedBy: { principalId: PRINCIPAL_ID, actor: "client" },
      participants: [],
    },
  ];
  mockState.memories = [
    {
      id: MEMORY_ID,
      lineageId: MEMORY_ID,
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      revision: SilanRevision.make(1),
      scope: { kind: "space", spaceId: SPACE_RELEASE },
      conversationId: null,
      kind: "fact",
      origin: "userStated",
      author: { kind: "user", principalId: PRINCIPAL_ID },
      status: "active",
      sensitivity: "standard",
      confirmed: true,
      pinned: true,
      summary: "Shadow tables required on billing_ledger",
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
      hitCount: 1,
      lastUsedAt: null,
      createdAt: "2026-11-20T00:00:00.000Z",
      updatedAt: "2026-11-20T00:00:00.000Z",
    } as never,
  ];
  mockState.bots = [
    {
      id: BOT_ID,
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      revision: SilanRevision.make(1),
      name: "QA Inspector",
      summary: "Runs Silan 1 launch regression checks",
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
      holds: [],
      consecutiveFailures: 0,
      activity: { state: "idle", updatedAt: "2026-11-20T00:00:00.000Z" },
      createdAt: "2026-11-20T00:00:00.000Z",
      updatedAt: "2026-11-20T00:00:00.000Z",
    } as never,
  ];
  mockState.groups = [
    {
      id: GROUP_ID,
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      revision: SilanRevision.make(1),
      title: "Launch War Room",
      goal: "Coordinate release checks",
      projectId: ProjectId.make("proj-1"),
      conversationId: null,
      lead: { kind: "silan" },
      members: [{ botId: BOT_ID, role: "helper" }],
      lifecycle: "active",
      createdAt: "2026-11-20T00:00:00.000Z",
      updatedAt: "2026-11-20T00:00:00.000Z",
    },
  ];
}

async function openPalette(options: { readonly query?: string } = {}) {
  const palette = page.getByTestId("command-palette");
  await expect.element(palette).not.toBeInTheDocument();
  await act(() => openCommandPalette(options));
  await waitForSettledPopup(palette);
  const input = page.getByPlaceholder("Search…");
  await expect.element(input).toBeVisible();
  await expect.element(input).toHaveValue(options.query ?? "");
  await expect.element(input).toHaveFocus();
  return input;
}

describe("SilanCommandPalette", () => {
  it("cycles scopes with Tab, moves current topic to a Space, creates a Space, and opens a Note in Right Panel on Mod+Enter", async () => {
    setup();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>, {
      router: "/silan",
    });

    await openPalette();

    // Tab cycles scope from All -> Spaces, Shift+Tab cycles back to All
    await userEvent.keyboard("{Tab}");
    await expect
      .element(page.getByRole("tab", { name: "Spaces" }))
      .toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect
      .element(page.getByRole("tab", { name: "All" }))
      .toHaveAttribute("aria-selected", "true");

    // Enter 2nd-level Move-to-Space flow, verify Backspace returns, then move topic into ESP32 Desk Display
    await userEvent.click(page.getByRole("option", { name: /Move current topic to space/i }));
    const moveInput = page.getByPlaceholder("Choose or create a space…");
    await expect.element(moveInput).toHaveFocus();
    await userEvent.keyboard("{Backspace}");
    await expect.element(page.getByPlaceholder("Search…")).toHaveFocus();

    await userEvent.click(page.getByRole("option", { name: /Move current topic to space/i }));
    await expect.element(moveInput).toHaveFocus();
    await userEvent.click(page.getByRole("option", { name: /ESP32 Desk Display/ }));
    await vi.waitFor(() => {
      expect(commandCalls.some((call) => call.label === "silan-set-conversation-space")).toBe(true);
      expect(useCommandPaletteStore.getState().open).toBe(false);
    });

    // Reopen with prefilled query -> Create space directly from query
    await openPalette({ query: "Release Hub" });
    await userEvent.click(page.getByRole("option", { name: /New space/i }));
    await vi.waitFor(() => {
      expect(commandCalls.some((call) => call.label === "silan-mutate-space")).toBe(true);
      expect(useCommandPaletteStore.getState().open).toBe(false);
    });

    // Reopen -> filter to Notes via Tab x3 -> press Control+Enter to open Note in Right Panel
    await openPalette({ query: "Launch Walkthrough" });
    await userEvent.keyboard("{Tab}{Tab}{Tab}");
    await expect
      .element(page.getByRole("tab", { name: "Notes" }))
      .toHaveAttribute("aria-selected", "true");
    await expect
      .element(page.getByRole("option", { name: /Launch Walkthrough Checklist/ }))
      .toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");

    await vi.waitFor(() => {
      const panelRef = silanTopicPanelRef(ENV_ID, CONV_ID);
      const surfaces =
        useRightPanelStore.getState().byThreadKey[`${panelRef.environmentId}:${panelRef.threadId}`]
          ?.surfaces ?? [];
      expect(surfaces).toContainEqual(
        expect.objectContaining({
          kind: "silan-note",
          pageId: NOTE_ID,
        }),
      );
    });
  });

  it("returns to search on Escape in submodes without closing the palette", async () => {
    setup();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>, {
      router: "/settings/appearance",
    });

    await openPalette();

    // Esc in Move-to-space submode returns to search without closing
    await userEvent.click(page.getByRole("option", { name: /Move current topic to space/i }));
    await expect.element(page.getByPlaceholder("Choose or create a space…")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByPlaceholder("Search…")).toHaveFocus();
    expect(useCommandPaletteStore.getState().open).toBe(true);

    // Esc in New-space submode returns to search without closing
    await userEvent.click(page.getByRole("option", { name: /New space/i }));
    await expect.element(page.getByPlaceholder("Space name")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByPlaceholder("Search…")).toHaveFocus();
    expect(useCommandPaletteStore.getState().open).toBe(true);
  });

  it("searches groups/Inbox/Remembers/New topic and preserves shell explicitEnvironmentId", async () => {
    setup();
    const remoteId = EnvironmentId.make("env-remote");
    mockState.explicitEnvironmentId = remoteId;
    await using screen = await render(<CommandPalette>{null}</CommandPalette>, {
      router: "/settings/appearance",
    });

    // Selecting a group navigates with shell.explicitEnvironmentId even from /settings/appearance
    const searchInput = await openPalette();
    await userEvent.fill(searchInput, "Launch War Room");
    await expect.element(searchInput).toHaveValue("Launch War Room");
    await userEvent.click(page.getByRole("option", { name: /^Launch War Room/ }));
    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe(`/groups/${GROUP_ID}`);
      expect(screen.router?.state.location.search).toEqual({ environmentId: remoteId });
    });

    // Searching Inbox, Remembers, and New topic navigates with shell.explicitEnvironmentId
    await openPalette({ query: "inbox" });
    await userEvent.click(page.getByRole("option", { name: /Pending/i }));
    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe("/inbox");
      expect(screen.router?.state.location.search).toEqual({ environmentId: remoteId });
    });

    await openPalette({ query: "remembers" });
    await userEvent.click(page.getByRole("option", { name: /^Memory/i }));
    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe("/her");
      expect(screen.router?.state.location.search).toEqual({ environmentId: remoteId });
    });

    await openPalette({ query: "new topic" });
    await userEvent.click(page.getByRole("option", { name: /^New topic/i }));
    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe("/");
      expect(screen.router?.state.location.search).toEqual({ environmentId: remoteId });
    });

    // Verify silan.notes.list uses limit: 200 and searching a remembered fact jumps to /her?focus=memory:<id>
    expect(notesListCalls).toContainEqual(
      expect.objectContaining({
        input: { lifecycle: "active", limit: 200 },
      }),
    );
    await openPalette({ query: "billing_ledger" });
    await userEvent.click(
      page.getByRole("option", { name: /Shadow tables required on billing_ledger/ }),
    );
    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe("/her");
      expect(screen.router?.state.location.search).toEqual({
        environmentId: remoteId,
        focus: `memory:${MEMORY_ID}`,
      });
    });
  });
});
