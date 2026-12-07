import {
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import {
  SilanBotDecisionId,
  SilanBotId,
  type SilanBotDecision,
  type SilanBotRosterEntry,
  type SilanBotThreadAssignment,
} from "@t3tools/contracts/silan/bots";
import {
  SilanCredentialRequestId,
  type SilanCredentialRequestRecord,
  type SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import { SilanConversationId, SilanRunId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { SilanWorkId, type SilanWork } from "@t3tools/contracts/silan/work";
import { AsyncResult, Atom } from "effect/reactivity";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { SidebarProvider } from "../../components/ui/sidebar";
import { render } from "../../../test/render";
import {
  makeFourCategoryInboxScenario,
  makeHighRiskGitHandoffWork,
  makeInboxTestDecision,
  makeInboxTestSpace,
  makeInboxTestWork,
  makeStandardInboxBots,
  TEST_OWNER_SCOPE,
} from "./silanInboxTestFixtures";

const { ENV_ID, VPS_ID, CONV_ID, SPACE_RELEASE, SPACE_ESP, commandCalls, mockData } = vi.hoisted(
  () => ({
    ENV_ID: "env-local" as EnvironmentId,
    VPS_ID: "env-vps" as EnvironmentId,
    CONV_ID: "cccccccccccccccccccccccccccccccc" as SilanConversationId,
    SPACE_RELEASE: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as SilanSpaceId,
    SPACE_ESP: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as SilanSpaceId,
    commandCalls: [] as Array<{ readonly label: string; readonly payload: unknown }>,
    mockData: {
      bots: [] as SilanBotRosterEntry[],
      pendingDecisions: [] as SilanBotDecision[],
      threadAssignments: [] as SilanBotThreadAssignment[],
      works: [] as SilanWork[],
      spaces: [] as SilanSpaceEntry[],
      memoryEntries: [] as Array<Pick<SilanMemoryEntry, "status">>,
      pendingCredentialRequests: [] as SilanCredentialRequestRecord[],
      remoteCredentialRequests: [] as SilanCredentialRequestRecord[],
      credentials: [] as SilanCredentialSummary[],
      localPendingCredsAtom: null as Atom.Atom<ReadonlyArray<SilanCredentialRequestRecord>> | null,
      vpsPendingCredsAtom: null as Atom.Atom<ReadonlyArray<SilanCredentialRequestRecord>> | null,
      credentialsAtom: null as Atom.Atom<
        AsyncResult.AsyncResult<{ readonly credentials: ReadonlyArray<SilanCredentialSummary> }>
      > | null,
      showMockRightPaper: false,
    },
  }),
);

const PROJ_ID = ProjectId.make("proj-1");

function setup(overrides: Partial<typeof mockData> = {}) {
  commandCalls.length = 0;
  Object.assign(mockData, {
    bots: [],
    pendingDecisions: [],
    threadAssignments: [],
    works: [],
    spaces: [
      makeInboxTestSpace(SPACE_RELEASE, "Silan 1 Release", undefined, ENV_ID),
      makeInboxTestSpace(SPACE_ESP, "ESP32 Display", undefined, ENV_ID),
    ],
    memoryEntries: [],
    pendingCredentialRequests: [],
    remoteCredentialRequests: [],
    credentials: [],
    showMockRightPaper: false,
    ...overrides,
  });
  mockData.localPendingCredsAtom = Atom.make(mockData.pendingCredentialRequests);
  mockData.vpsPendingCredsAtom = Atom.make(mockData.remoteCredentialRequests);
  mockData.credentialsAtom = Atom.make(AsyncResult.success({ credentials: mockData.credentials }));
}

vi.mock(import("../../components/silan/SilanRightPanelHost"), () => ({
  SilanRightPanelHost: () =>
    mockData.showMockRightPaper ? (
      <aside data-silan-right-paper="">
        <div tabIndex={0} data-testid="mock-right-paper-surface">
          Right paper content
        </div>
      </aside>
    ) : null,
}));

vi.mock(import("../shell/silanShellState"), () => ({
  silanEnvironmentSelectionAtom: () =>
    Atom.make({ status: "ready" as const, modelConfigured: true, environmentId: ENV_ID }),
  readSilanRouteMemory: () => ({
    explicitEnvironmentId: undefined,
    conversationByEnvironment: new Map(),
  }),
  rememberSilanRouteSelection: () => {},
  useMinuteNow: () => new Date(2026, 10, 25, 14, 30, 0),
}));

vi.mock(import("../../state/environments"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useEnvironments: (): ReturnType<typeof actual.useEnvironments> => ({
      isReady: true,
      networkStatus: "online" as never,
      environments: [
        { environmentId: ENV_ID, label: "Local", connection: { phase: "connected" } },
        { environmentId: VPS_ID, label: "VPS", connection: { phase: "connected" } },
      ] as never,
      presentationById: new Map(),
    }),
  };
});

vi.mock(import("../../state/silan"), () => {
  const trueAtom = Atom.make(true);
  const emptyWorksAtom = Atom.make([] as ReadonlyArray<SilanWork>);
  const emptyRosterAtom = Atom.make(AsyncResult.initial());
  const emptyPendingCredsAtom = Atom.make<ReadonlyArray<SilanCredentialRequestRecord>>([]);
  const emptyCredentialsAtom = Atom.make(
    AsyncResult.success({ credentials: [] as ReadonlyArray<SilanCredentialSummary> }),
  );
  const stateAtom = Atom.make({
    conversations: [{ id: CONV_ID, title: "Migration 119 Crash", spaceId: SPACE_RELEASE }],
    understandingSequence: 1,
    workSequence: 1,
  });
  const makeCmd = (label: string) => ({
    label,
    permissionAtom: () => trueAtom,
  });
  return {
    silan: {
      workCapability: () => trueAtom,
      memoryCapability: () => trueAtom,
      understandingCapability: () => trueAtom,
      notesCapability: () => trueAtom,
      spacesCapability: () => trueAtom,
      stateAtom: () => stateAtom,
      listAtom: () => ({ tag: "list" }),
      mountableProjectsAtom: () => ({ tag: "mountable-projects" }),
      environmentWorksAtom: () => emptyWorksAtom,
      botRosterAtom: () => emptyRosterAtom,
      pendingCredentialRequestsAtom: (environmentId: EnvironmentId) =>
        (environmentId === VPS_ID
          ? mockData.vpsPendingCredsAtom
          : mockData.localPendingCredsAtom) ?? emptyPendingCredsAtom,
      credentialsAtom: () => mockData.credentialsAtom ?? emptyCredentialsAtom,
      notes: { list: () => ({ tag: "notes" }) },
      approveWork: makeCmd("approveWork"),
      revokeWork: makeCmd("revokeWork"),
      acceptWork: makeCmd("acceptWork"),
      rejectWork: makeCmd("rejectWork"),
      startWork: makeCmd("startWork"),
      requestWorkRework: makeCmd("requestWorkRework"),
      readWorkDiff: makeCmd("readWorkDiff"),
      runWorkGate: makeCmd("runWorkGate"),
      rebaseWork: makeCmd("rebaseWork"),
      mergeWorkFastForward: makeCmd("mergeWorkFastForward"),
      answerCredentialRequest: makeCmd("answerCredentialRequest"),
      reissueCredentialRequest: makeCmd("reissueCredentialRequest"),
    } as never,
    silanDrafts: {} as never,
  };
});

vi.mock(import("../bots/botOperations"), async (original) => {
  const actual = await original();
  const trueAtom = Atom.make(true);
  return {
    ...actual,
    silanBots: {
      ...actual.silanBots,
      decideBotRequest: { label: "decideBotRequest", permissionAtom: () => trueAtom },
      mutateBot: { label: "mutateBot", permissionAtom: () => trueAtom },
    } as never,
    useSilanBotWorkspace: () => ({
      roster: {
        bots: mockData.bots,
        categories: [],
        groups: [],
        projectGovernance: [],
        spaceGovernance: [],
        threadAssignments: mockData.threadAssignments,
        pendingDecisions: mockData.pendingDecisions,
        sequence: 1,
      },
      isPending: false,
      error: null,
      refresh: () => {},
    }),
  };
});

vi.mock("../her/silanHerQueries", () => ({
  silanMemoryEntriesQueryAtom: () => ({ tag: "memory-entries" }),
  silanOwnerWorkQueryAtom: () => ({ tag: "works" }),
}));

vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: { readonly tag?: string } | null) => {
    const refresh = () => {};
    if (!atom) return { data: null, error: null, isPending: false, isSuccess: false, refresh };
    switch (atom.tag) {
      case "works":
        return {
          data: { works: mockData.works },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      case "memory-entries": {
        const waitingCount = mockData.memoryEntries.filter((e) => e.status === "candidate").length;
        return {
          data: {
            entries: mockData.memoryEntries,
            nextCursor: null,
            stats: { activeCount: 0, pinnedCount: 0, waitingCount },
          },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      }
      case "notes":
        return { data: { pages: [] }, error: null, isPending: false, isSuccess: true, refresh };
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

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (cmd: { readonly label: string }) => async (payload: unknown) => {
    commandCalls.push({ label: cmd.label, payload });
    return { _tag: "Success" as const, value: {} };
  },
}));

import { SilanInboxPage } from "./SilanInboxPage";

function makeStandardBots(botEngId: SilanBotId, botDraftId: SilanBotId): SilanBotRosterEntry[] {
  return makeStandardInboxBots({
    botEngId,
    botDraftId,
    conversationId: CONV_ID,
    proposalSpaceId: SPACE_ESP,
  });
}

function setupFourCategoryInbox() {
  const scenario = makeFourCategoryInboxScenario({
    projectId: PROJ_ID,
    conversationId: CONV_ID,
    releaseSpaceId: SPACE_RELEASE,
    espSpaceId: SPACE_ESP,
    vpsEnvironmentId: VPS_ID,
  });
  setup(scenario.data);
  return {
    botEngId: scenario.botEngId,
    botDraftId: scenario.botDraftId,
    decId: scenario.decId,
    workId: scenario.workId,
  };
}

async function waitForSelectedCard(container: HTMLElement, selectedIndex: number | null) {
  await vi.waitFor(() => {
    const cards = [...container.querySelectorAll("[data-silan-inb-card]")];
    for (const [index, card] of cards.entries()) {
      expect(card.hasAttribute("data-selected")).toBe(index === selectedIndex);
    }
  });
}

describe("SilanInboxPage", () => {
  it("renders 4-category frameless rows with diff proportion bar, 4 verification dots, space filters, and cross-machine footer", async () => {
    setupFourCategoryInbox();

    await using screen = await render(
      <SidebarProvider>
        <SilanInboxPage search={{}} />
      </SidebarProvider>,
      { router: "/inbox" },
    );

    await expect.element(screen.getByText("3 pending items")).toBeVisible();
    await expect.element(screen.getByText(/115_seed\.ts/)).toBeVisible();
    await expect.element(screen.getByText("42/42 passed · +84 −19")).toBeVisible();
    await expect.element(screen.getByText("VPS has 1 pending")).toBeVisible();
    await expect.element(screen.getByText("Silan noted 1 item to review ·")).toBeVisible();
    expect(screen.container.querySelector("[data-silan-inb-diff-bar]")).not.toBeNull();
    expect(
      screen.container.querySelectorAll("[data-silan-inb-vdot]").length,
    ).toBeGreaterThanOrEqual(12);

    await userEvent.click(screen.getByRole("tab", { name: /ESP32 Display/ }));
    await vi.waitFor(() => {
      expect(screen.router?.state.location.searchStr).toContain(`space=${SPACE_ESP}`);
    });
  });

  it("dispatches approval, Bot proposal, and verified work mutations from inbox cards", async () => {
    const { botDraftId, decId, workId } = setupFourCategoryInbox();

    await using screen = await render(
      <SidebarProvider>
        <SilanInboxPage search={{}} />
      </SidebarProvider>,
      { router: "/inbox" },
    );

    await expect.element(screen.getByText("3 pending items")).toBeVisible();

    const allowDeleteButton = screen.getByRole("button", { name: /Allow delete/ });
    await userEvent.click(allowDeleteButton);
    await vi.waitFor(() => {
      expect(commandCalls).toHaveLength(1);
      expect(commandCalls.at(-1)).toMatchObject({
        label: "decideBotRequest",
        payload: {
          environmentId: ENV_ID,
          input: { decisionId: decId, decision: "approve" },
        },
      });
    });

    const acceptProposalButton = screen.getByRole("button", { name: "Create and enable" });
    await expect.element(acceptProposalButton).toBeEnabled();
    await userEvent.click(acceptProposalButton);
    await vi.waitFor(() => {
      expect(commandCalls).toHaveLength(2);
      expect(commandCalls.at(-1)).toMatchObject({
        label: "mutateBot",
        payload: {
          environmentId: ENV_ID,
          input: {
            change: { action: "acceptProposal", botId: botDraftId, expectedRevision: 2 },
          },
        },
      });
    });

    const rejectWorkButton = screen.getByRole("button", { name: "Return for changes" });
    await expect.element(rejectWorkButton).toBeEnabled();
    const acceptWorkButton = screen.getByRole("button", { name: "Accept changes" });
    await expect.element(acceptWorkButton).toBeEnabled();
    await userEvent.click(acceptWorkButton);
    await vi.waitFor(() => {
      expect(commandCalls).toHaveLength(3);
      expect(commandCalls.at(-1)).toMatchObject({
        label: "acceptWork",
        payload: {
          environmentId: ENV_ID,
          input: {
            conversationId: CONV_ID,
            workId,
            expectedRevision: 3,
            attempt: 1,
          },
        },
      });
    });
  });

  it("renders the calm corner-flower empty state when no items wait", async () => {
    setup();

    await using screen = await render(
      <SidebarProvider>
        <SilanInboxPage search={{}} />
      </SidebarProvider>,
      { router: "/inbox" },
    );

    await expect.element(screen.getByTestId("silan-inbox-calm-empty")).toBeVisible();
    await expect.element(screen.getByText("Nothing pending")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "View completed today" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "View Decided for you" }))
      .toBeVisible();
  });

  it("navigates cards with J/K and arrows, binds Enter/D/Backspace to the selected card, and never decides a card on Escape", async () => {
    const botEngId = SilanBotId.make("bot-eng");
    const botDraftId = SilanBotId.make("bot-draft");
    const decId = SilanBotDecisionId.make("dec-kbd");

    setup({
      bots: makeStandardBots(botEngId, botDraftId),
      pendingDecisions: [
        makeInboxTestDecision({
          id: decId,
          botId: botEngId,
          projectId: PROJ_ID,
          threadId: ThreadId.make("th-kbd"),
          prompt: "Delete 2 unused draft migration files?",
          reason: "Matched rule: deleting tracked files.",
        }),
      ],
    });

    await using screen = await render(
      <SidebarProvider>
        <SilanInboxPage search={{}} />
      </SidebarProvider>,
      { router: "/inbox" },
    );

    await expect.element(screen.getByText("2 pending items")).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Enter}");
    expect(commandCalls).toHaveLength(0);

    await userEvent.keyboard("j");
    await waitForSelectedCard(screen.container, 0);

    await userEvent.keyboard("{Escape}");
    await waitForSelectedCard(screen.container, null);
    expect(commandCalls).toHaveLength(0);

    await userEvent.keyboard("{ArrowDown}");
    await waitForSelectedCard(screen.container, 0);
    await userEvent.keyboard("{ArrowDown}");
    await waitForSelectedCard(screen.container, 1);
    await userEvent.keyboard("d");
    await vi.waitFor(() => {
      expect(commandCalls).toHaveLength(1);
      expect(commandCalls.at(-1)).toMatchObject({
        label: "mutateBot",
        payload: {
          environmentId: ENV_ID,
          input: {
            change: { action: "rejectProposal", botId: botDraftId, expectedRevision: 2 },
          },
        },
      });
    });

    await expect.element(screen.getByRole("button", { name: /Allow delete/ })).toBeEnabled();

    await userEvent.keyboard("k");
    await waitForSelectedCard(screen.container, 0);
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => {
      expect(commandCalls).toHaveLength(2);
      expect(commandCalls.at(-1)).toMatchObject({
        label: "decideBotRequest",
        payload: {
          environmentId: ENV_ID,
          input: { decisionId: decId, decision: "approve" },
        },
      });
    });
  });

  it("toggles inline Space preview, submits short return modification note, advances focus on 1/H, and supports 5s Undo (⌘Z)", async () => {
    const botEngId = SilanBotId.make("bot-eng");
    const botDraftId = SilanBotId.make("bot-draft");
    const decId = SilanBotDecisionId.make("dec-triage");
    const failedWorkId = SilanWorkId.make("88".repeat(16));

    setup({
      bots: makeStandardBots(botEngId, botDraftId),
      pendingDecisions: [
        makeInboxTestDecision({
          id: decId,
          botId: botEngId,
          projectId: PROJ_ID,
          threadId: ThreadId.make("th-triage"),
          prompt: "Drop legacy index table?",
          reason: "Requires confirmation.",
        }),
      ],
      works: [
        makeInboxTestWork("88".repeat(16), CONV_ID, {
          title: "Run sqlite vacuum check",
          spaceId: SPACE_RELEASE,
          options: [{ id: "reasoningEffort", value: "high" }],
          delegation: {
            attempt: 1,
            threadId: ThreadId.make("th-failed"),
            sourceRunId: SilanRunId.make("a7".repeat(16)),
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.4",
            status: "failed",
            requestedAt: "2026-11-25T13:50:00.000Z",
            finishedAt: "2026-11-25T14:02:00.000Z",
            events: [
              {
                at: IsoDateTime.make("2026-11-25T14:02:00.000Z"),
                type: "failed",
                text: "Database locked",
              },
            ],
          },
        }),
      ],
    });

    await using screen = await render(
      <SidebarProvider>
        <SilanInboxPage search={{}} />
      </SidebarProvider>,
      { router: "/inbox" },
    );

    await expect.element(screen.getByText("3 pending items")).toBeVisible();
    expect(
      screen.container.querySelector(`[data-silan-inbox-topic-link="${CONV_ID}"]`),
    ).not.toBeNull();

    // Select first row with J, toggle inline preview drawer with Space, enter return note, and press Deny
    await userEvent.keyboard("j");
    await waitForSelectedCard(screen.container, 0);

    const firstDrawer = screen.container.querySelector("[data-silan-inb-preview-drawer]")!;
    expect(firstDrawer.getAttribute("data-open")).toBe("false");

    await userEvent.keyboard(" ");
    await vi.waitFor(() => {
      expect(firstDrawer.getAttribute("data-open")).toBe("true");
    });

    const noteInput = firstDrawer.querySelector<HTMLInputElement>(
      "[data-silan-inbox-return-note]",
    )!;
    expect(noteInput).not.toBeNull();
    await userEvent.type(noteInput, "Keep 115_seed for staging");
    await userEvent.click(screen.getByRole("button", { name: /Deny/ }));

    await vi.waitFor(() => {
      expect(commandCalls).toHaveLength(1);
      expect(commandCalls[0]).toMatchObject({
        label: "decideBotRequest",
        payload: {
          environmentId: ENV_ID,
          input: {
            decisionId: decId,
            decision: "deny",
            reason: "Keep 115_seed for staging",
          },
        },
      });
    });

    // Focus optimistically advanced to row 1 (failed work); press 1 to retry with options forwarded
    await waitForSelectedCard(screen.container, 1);
    await userEvent.keyboard("1");
    await vi.waitFor(() => {
      expect(commandCalls).toHaveLength(2);
      expect(commandCalls[1]).toMatchObject({
        label: "startWork",
        payload: {
          environmentId: ENV_ID,
          input: {
            workId: failedWorkId,
            instanceId: "codex",
            model: "gpt-5.4",
            options: [{ id: "reasoningEffort", value: "high" }],
          },
        },
      });
    });

    // Focus advanced to row 2 (proposal); press H to defer for later and Undo capsule restores it
    await waitForSelectedCard(screen.container, 2);
    await userEvent.keyboard("h");
    await expect.element(screen.getByText("2 pending items")).toBeVisible();
    const undoBtn = screen.container.querySelector<HTMLButtonElement>(
      "[data-silan-inbox-undo-btn]",
    )!;
    expect(undoBtn).not.toBeNull();
    await userEvent.click(undoBtn);
    await expect.element(screen.getByText("3 pending items")).toBeVisible();
    await waitForSelectedCard(screen.container, 2);
  });

  it("ignores inbox shortcuts while focus is in the right paper, the sidebar, or an interactive child button", async () => {
    const botEngId = SilanBotId.make("bot-eng");
    const botDraftId = SilanBotId.make("bot-draft");
    const decId = SilanBotDecisionId.make("dec-scope");

    setup({
      showMockRightPaper: true,
      bots: makeStandardBots(botEngId, botDraftId),
      pendingDecisions: [
        makeInboxTestDecision({
          id: decId,
          botId: botEngId,
          projectId: PROJ_ID,
          threadId: ThreadId.make("th-scope"),
          prompt: "Delete 2 unused draft migration files?",
          reason: "Matched rule: deleting tracked files.",
        }),
      ],
    });

    await using screen = await render(
      <SidebarProvider>
        <aside data-testid="mock-sidebar">
          <div tabIndex={0} data-testid="mock-sidebar-surface">
            Sidebar item
          </div>
        </aside>
        <SilanInboxPage search={{}} />
      </SidebarProvider>,
      { router: "/inbox" },
    );

    await expect.element(screen.getByText("2 pending items")).toBeVisible();

    await userEvent.keyboard("j");
    await waitForSelectedCard(screen.container, 0);

    const rightPaperSurface = screen.getByTestId("mock-right-paper-surface");
    (rightPaperSurface.element() as HTMLElement).focus();
    await expect.element(rightPaperSurface).toHaveFocus();
    await userEvent.keyboard("d{Backspace}jk{Enter}");
    expect(commandCalls).toHaveLength(0);
    await waitForSelectedCard(screen.container, 0);

    const sidebarSurface = screen.getByTestId("mock-sidebar-surface");
    (sidebarSurface.element() as HTMLElement).focus();
    await expect.element(sidebarSurface).toHaveFocus();
    await userEvent.keyboard("d{Backspace}jk{Enter}");
    expect(commandCalls).toHaveLength(0);
    await waitForSelectedCard(screen.container, 0);

    const denyButton = screen.getByRole("button", { name: /Deny/ });
    (denyButton.element() as HTMLElement).focus();
    await expect.element(denyButton).toHaveFocus();
    await userEvent.keyboard("d{Backspace}jk");
    expect(commandCalls).toHaveLength(0);
    await waitForSelectedCard(screen.container, 0);
  });

  it("surfaces pending credential request cards in inbox and dispatches answerCredentialRequest", async () => {
    const botEngId = SilanBotId.make("bot-eng");
    const botDraftId = SilanBotId.make("bot-draft");
    const reqId = SilanCredentialRequestId.make("req_inbox_token");

    setup({
      bots: makeStandardBots(botEngId, botDraftId),
      pendingCredentialRequests: [
        {
          id: reqId,
          environmentId: ENV_ID,
          ownerScope: TEST_OWNER_SCOPE,
          conversationId: CONV_ID,
          runId: SilanRunId.make("a8".repeat(16)),
          spaceId: SPACE_RELEASE,
          label: "NPM Publish Token",
          reason: "Publish release package from CI gate",
          serviceKind: "npm",
          suggestedName: "npm_publish_token",
          suggestedEnvVar: "NPM_TOKEN",
          suggestedScope: "space",
          url: null,
          saveMode: "vault",
          status: "pending",
          credentialId: null,
          autoContinue: true,
          origin: {
            kind: "botThread",
            threadId: ThreadId.make("th-cred-1"),
            turnItemId: TurnItemId.make("item-cred-1"),
            botId: botEngId,
          },
          createdAt: IsoDateTime.make("2026-11-25T14:05:00.000Z"),
          resolvedAt: null,
          expiresAt: IsoDateTime.make("2099-01-01T00:00:00.000Z"),
        },
      ],
    });

    await using screen = await render(
      <SidebarProvider>
        <SilanInboxPage search={{}} />
      </SidebarProvider>,
      { router: "/inbox" },
    );

    await expect.element(screen.getByText("NPM Publish Token").first()).toBeVisible();
    const declineButton = screen.getByRole("button", { name: "Not now" });
    await userEvent.click(declineButton);

    await vi.waitFor(() => {
      expect(commandCalls.some((c) => c.label === "answerCredentialRequest")).toBe(true);
      expect(commandCalls.find((c) => c.label === "answerCredentialRequest")).toMatchObject({
        label: "answerCredentialRequest",
        payload: {
          environmentId: ENV_ID,
          input: { requestId: reqId, reply: { action: "decline" } },
        },
      });
    });
  });

  it("gates fast-forward merge behind explicit high-risk path checkboxes in inbox Git Handoff cards", async () => {
    const botEngId = SilanBotId.make("bot-eng");
    const botDraftId = SilanBotId.make("bot-draft");
    const workId = SilanWorkId.make("77".repeat(16));
    const headCommit = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const baseCommit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    setup({
      bots: makeStandardBots(botEngId, botDraftId).slice(0, 1),
      works: [
        makeHighRiskGitHandoffWork({
          workHexId: "77".repeat(16),
          conversationId: CONV_ID,
          botId: botEngId,
          spaceId: SPACE_RELEASE,
          projectId: PROJ_ID,
          baseCommit,
          headCommit,
        }),
      ],
    });

    await using screen = await render(
      <SidebarProvider>
        <SilanInboxPage search={{}} />
      </SidebarProvider>,
      { router: "/inbox" },
    );

    const mergeButton = screen.container.querySelector(
      "[data-silan-merge-ff-btn]",
    ) as HTMLButtonElement | null;
    expect(mergeButton).not.toBeNull();
    expect(mergeButton?.disabled).toBe(true);

    const riskCheckbox = screen.container.querySelector(
      '[data-silan-high-risk-checkbox="infra/relay/src/index.ts"]',
    ) as HTMLInputElement | null;
    expect(riskCheckbox).not.toBeNull();
    await userEvent.click(riskCheckbox!);

    await vi.waitFor(() => {
      expect(mergeButton?.disabled).toBe(false);
    });

    await userEvent.click(mergeButton!);
    await vi.waitFor(() => {
      const mergeCall = commandCalls.find((c) => c.label === "mergeWorkFastForward");
      expect(mergeCall).toMatchObject({
        label: "mergeWorkFastForward",
        payload: {
          environmentId: ENV_ID,
          input: {
            workId,
            expectedHeadCommit: headCommit,
            acknowledgeHighRiskPaths: true,
          },
        },
      });
    });
  });
});
