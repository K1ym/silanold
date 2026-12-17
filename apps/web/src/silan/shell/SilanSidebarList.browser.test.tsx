import {
  resolveSilanHeaderState,
  type SilanHeaderFacts,
  type SilanNowState,
  type SilanSidebarProjectInput,
  type SilanSidebarThreadInput,
} from "@t3tools/client-runtime/state/silan";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import {
  SilanBotCategoryId,
  SilanBotGroupId,
  SilanBotId,
  type SilanGetBotRosterResult,
} from "@t3tools/contracts/silan/bots";
import {
  SilanConversationId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanSpaceMountId,
  SilanWorkObjectId,
  type SilanConversation,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { AsyncResult, Atom } from "effect/reactivity";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { SidebarProvider } from "../../components/ui/sidebar";
import { ToastProvider } from "../../components/ui/toast";
import { clickPopupItem, waitForSettledPopup } from "../../../test/popup";
import { render } from "../../../test/render";

const commandCalls: Array<{ readonly label: string; readonly payload: unknown }> = [];

const ENV_ID = EnvironmentId.make("env-local");
const SCOPE_ID = SilanScopeId.make("owner:local");
const REV_1 = SilanRevision.make(1);
const REV_2 = SilanRevision.make(2);

const emptyPendingSpaces = new Map<SilanWorkObjectId, SilanSpaceId | null>();

const mockState = {
  environmentId: ENV_ID as EnvironmentId | null,
  explicitEnvironmentId: undefined as EnvironmentId | undefined,
  activeConversationId: undefined as SilanConversationId | undefined,
  onSilanRoute: true,
  pathname: "/silan",
  status: "ready" as "ready" | "offline" | "loading",
  offline: false,
  projects: [] as SilanSidebarProjectInput[],
  envThreads: [] as SilanSidebarThreadInput[],
  conversations: [] as SilanConversation[],
  spaceEntries: [] as SilanSpaceEntry[],
  noteSummaries: new Map<SilanWorkObjectId, SilanNotePage>(),
  notesSnapshot: {
    summaries: new Map<SilanWorkObjectId, SilanNotePage>(),
    pendingSpaces: emptyPendingSpaces,
  },
  botRoster: null as SilanGetBotRosterResult | null,
  botRosterLoading: false,
  waitingCount: 0,
  facts: {
    period: "afternoon",
    offline: false,
    failedCount: 0,
    waitingCount: 0,
    workingCount: 0,
    selfApprovedTodayCount: 0,
    completedTodayCount: 0,
  } as SilanHeaderFacts,
  nowState: { kind: "idle" } as SilanNowState,
};

function setup(overrides: Partial<typeof mockState> = {}) {
  commandCalls.length = 0;
  window.localStorage.clear();
  Object.assign(mockState, {
    environmentId: ENV_ID,
    explicitEnvironmentId: undefined,
    activeConversationId: undefined,
    onSilanRoute: true,
    pathname: "/silan",
    status: "ready",
    offline: false,
    projects: [],
    envThreads: [],
    conversations: [],
    spaceEntries: [],
    noteSummaries: new Map(),
    botRoster: {
      bots: [],
      categories: [],
      groups: [],
      projectGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    },
    botRosterLoading: false,
    waitingCount: 0,
    facts: {
      period: "afternoon",
      offline: false,
      failedCount: 0,
      waitingCount: 0,
      workingCount: 0,
      selfApprovedTodayCount: 0,
      completedTodayCount: 0,
    },
    nowState: { kind: "idle" },
    ...overrides,
  });
  mockState.notesSnapshot = {
    summaries: mockState.noteSummaries,
    pendingSpaces: emptyPendingSpaces,
  };
}

vi.mock(import("../../state/environments"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useEnvironments: (): ReturnType<typeof actual.useEnvironments> => ({
      isReady: true,
      networkStatus: "online" as never,
      environments: [
        { environmentId: ENV_ID, label: "Local", connection: { phase: "connected" } },
      ] as never,
      presentationById: new Map(),
    }),
  };
});

vi.mock(import("../../state/silan"), () => {
  const trueAtom = Atom.make(true);
  const falseAtom = Atom.make(false);
  const okListAtom = Atom.make(AsyncResult.success({ entries: [], nextCursor: null }));
  const emptyWorkspace = { pages: {} };
  const mockNotesEditor = {
    subscribe: () => () => undefined,
    getState: () => emptyWorkspace,
    getSnapshot: () => mockState.notesSnapshot,
    list: () => Promise.resolve(),
  };
  const makeCmd = (label: string) => ({
    label,
    permissionAtom: () => trueAtom,
  });
  return {
    silan: {
      workCapability: () => trueAtom,
      spacesCapability: () => trueAtom,
      memoryCapability: () => trueAtom,
      stateAtom: () =>
        Atom.make({
          conversations: mockState.conversations,
          details: new Map(),
          generation: 0,
        }),
      listAtom: () => okListAtom,
      spacesAtom: () =>
        Atom.make(AsyncResult.success({ entries: mockState.spaceEntries, nextCursor: null })),
      mountableProjectsAtom: () => Atom.make(AsyncResult.success({ projects: [] })),
      runBusy: () => () => falseAtom,
      mutateSpace: makeCmd("silan.mutateSpace"),
      mutateSpaceMount: makeCmd("silan.mutateSpaceMount"),
      setConversationSpace: makeCmd("silan.setConversationSpace"),
      notes: {
        mutate: makeCmd("silan.notes.mutate"),
        editor: () => mockNotesEditor,
      },
      approveWork: makeCmd("silan.approveWork"),
      revokeWork: makeCmd("silan.revokeWork"),
      acceptWork: makeCmd("silan.acceptWork"),
      rejectWork: makeCmd("silan.rejectWork"),
      startWork: makeCmd("silan.startWork"),
      decideBotRequest: makeCmd("silan.decideBotRequest"),
      mutateBot: makeCmd("silan.mutateBot"),
      mutateBotCategory: makeCmd("silan.mutateBotCategory"),
      mutateBotGroup: makeCmd("silan.mutateBotGroup"),
      setProjectGovernance: makeCmd("silan.setProjectGovernance"),
      stopBot: makeCmd("silan.stopBot"),
    } as never,
    silanDrafts: {} as never,
  };
});

vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: ((command: { readonly label: string }) => async (payload: unknown) => {
    commandCalls.push({ label: command.label, payload });
    if (command.label === "silan.mutateBot") {
      return AsyncResult.success({ bot: { revision: REV_2 }, memberships: [], receipt: {} });
    }
    if (command.label === "silan.mutateBotGroup") {
      return AsyncResult.success({ group: { revision: REV_2 }, receipt: {} });
    }
    if (command.label === "silan.mutateSpace") {
      return AsyncResult.success({ space: { revision: REV_2 }, receipt: {} });
    }
    return { _tag: "Success" as const, value: undefined };
  }) as unknown as typeof import("../../state/use-atom-command").useAtomCommand,
}));

vi.mock(import("./silanShellState"), () => {
  const panelAtom = Atom.make<"history" | "understanding" | "matters" | "memory" | null>(null);
  return {
    silanEnvironmentSelectionAtom: () => Atom.make({ status: "select-environment" as const }),
    silanActivePanelAtom: panelAtom,
    setSilanActivePanel: () => {},
    toggleSilanActivePanel: () => {},
    readSilanRouteMemory: () => ({
      explicitEnvironmentId: undefined,
      conversationByEnvironment: new Map(),
    }),
    rememberSilanRouteSelection: () => {},
    useSilanRememberedConversationId: () => undefined,
    dismissSilanNowDoneItem: () => {},
    focusSilanComposer: () => {},
    useSilanShellEnvironmentState: () => ({
      now: new Date(2026, 10, 24, 15, 30, 0),
      pathname: mockState.pathname,
      onSilanRoute: mockState.onSilanRoute,
      explicitEnvironmentId: mockState.explicitEnvironmentId,
      environmentId: mockState.environmentId,
      activeConversationId: mockState.activeConversationId,
      selection:
        mockState.status === "ready"
          ? {
              status: "ready" as const,
              modelConfigured: true,
              environmentId: mockState.environmentId,
            }
          : mockState.status === "offline" && mockState.environmentId !== null
            ? { status: "offline" as const, environmentId: mockState.environmentId }
            : { status: "loading" as const, environmentId: mockState.environmentId },
      offline: mockState.offline,
      projects: mockState.projects as never,
      threads: mockState.envThreads as never,
      envThreads: mockState.envThreads as never,
      works: [],
      botRoster: mockState.botRoster,
      botRosterLoading: mockState.botRosterLoading,
      delegatedUnderParentKeys: new Set<string>(),
      waitingCount: mockState.waitingCount,
      headerState: resolveSilanHeaderState(mockState.facts),
      nowState: mockState.nowState,
    }),
  };
});

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { silanSpacePrefsAtom } from "../spaces/silanSpacesState";
import { EMPTY_SILAN_SPACE_PREFS } from "../spaces/silanSpaces.logic";
import { silanAppShell } from "./SilanShell";
import { SilanSidebarList } from "./SilanSidebarList";

describe("SilanSidebarList", () => {
  it("shows static loading rows instead of the empty state while the computer is still connecting", async () => {
    setup({ status: "loading" });
    await using screen = await render(
      <SidebarProvider defaultOpen>
        <SilanSidebarList />
      </SidebarProvider>,
      { router: "/silan" },
    );

    expect(screen.container.querySelector("[data-silan-sidebar-loading]")).not.toBeNull();
    expect(screen.container.querySelector("[data-silan-no-spaces]")).toBeNull();
  });

  it("hides Pinned when empty, renders compact Bots header with + creation menu, and routes bot creation", async () => {
    setup();
    await using screen = await render(
      <SidebarProvider defaultOpen>
        <SilanSidebarList />
      </SidebarProvider>,
      { router: "/silan" },
    );

    expect(screen.container.querySelector("[data-silan-sidebar-pinned]")).toBeNull();
    expect(screen.container.querySelector("[data-silan-no-spaces]")).not.toBeNull();
    expect(screen.container.querySelector("[data-silan-sidebar-companions]")).not.toBeNull();
    expect(screen.container.querySelector("[data-silan-no-bots]")).toBeNull();
    expect(screen.container.textContent).not.toContain("Casual chats stay here");

    await userEvent.click(screen.getByRole("button", { name: "Add bot or group" }));
    await clickPopupItem(page.getByRole("menuitem", { name: "Draft a Bot…" }));
    expect(screen.router?.state.location.pathname).toBe("/bots");
    expect(screen.router?.state.location.search).toEqual({ flow: "draft" });
  });

  it("expands a space row to show active tasks and space-bound notes/databases, routes to /notes and /spaces/$spaceId, and pins Personal & recent topics", async () => {
    const projId = ProjectId.make("proj-eremion");
    const looseConvId = SilanConversationId.make("conv-loose");
    const spaceId = SilanSpaceId.make("space-eremion");
    const noteId = SilanWorkObjectId.make("note-release-plan");
    const author = { principalId: SilanPrincipalId.make("owner-1"), actor: "client" as const };
    setup({
      projects: [
        {
          id: projId,
          environmentId: ENV_ID,
          title: "eremion",
          workspaceRoot: "/workspace/eremion",
          createdAt: "2026-11-20T00:00:00.000Z",
          updatedAt: "2026-11-20T00:00:00.000Z",
        },
      ],
      noteSummaries: new Map([
        [
          noteId,
          {
            id: noteId,
            kind: "note",
            environmentId: ENV_ID,
            ownerScope: SCOPE_ID,
            spaceId,
            revision: REV_1,
            lifecycle: "active",
            readOnly: false,
            title: "Release Checklist",
            createdAt: "2026-11-24T13:00:00.000Z",
            updatedAt: "2026-11-24T15:00:00.000Z",
            createdBy: author,
            updatedBy: author,
            participants: [author],
            fields: { kind: "database" },
          },
        ],
      ]),
      spaceEntries: [
        {
          id: spaceId,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          authorPrincipalId: SilanPrincipalId.make("owner-1"),
          revision: REV_1,
          title: "Eremion release",
          goal: "Ship paste handler fix",
          progressSummary: "Ship paste handler fix",
          blocker: null,
          nextStep: null,
          origin: "userStated",
          status: "active",
          adopted: true,
          originConversationId: null,
          source: null,
          createdAt: "2026-11-24T13:00:00.000Z",
          updatedAt: "2026-11-24T15:00:00.000Z",
          mounts: [
            {
              id: SilanSpaceMountId.make("mount-eremion"),
              environmentId: ENV_ID,
              ownerScope: SCOPE_ID,
              spaceId,
              revision: REV_1,
              kind: "project",
              projectId: projId,
              label: null,
              isDefault: true,
              sortOrder: 0,
              repoTitle: "eremion",
              workspaceRoot: "/workspace/eremion",
              status: "ready",
              missing: false,
              createdAt: "2026-11-24T13:00:00.000Z",
              updatedAt: "2026-11-24T13:00:00.000Z",
            },
          ],
        },
      ],
      conversations: [
        {
          id: looseConvId,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          createdByPrincipalId: SilanPrincipalId.make("owner-1"),
          spaceId: null,
          title: "Weekend roast notes",
          messageCount: 2,
          lastMessageAt: "2026-11-24T14:00:00.000Z",
          createdAt: "2026-11-24T14:00:00.000Z",
          updatedAt: "2026-11-24T14:00:00.000Z",
          revision: REV_1,
          lifecycle: "active",
        },
      ],
      envThreads: [
        {
          id: ThreadId.make("thread-paste"),
          environmentId: ENV_ID,
          projectId: projId,
          title: "Fix paste handler",
          providerInstanceId: ProviderInstanceId.make("codex"),
          deletedAt: null,
          archivedAt: null,
          settledAt: null,
          settledOverride: null,
          snoozedAt: null,
          snoozedUntil: null,
          lineage: {
            parentThreadId: null,
            rootThreadId: ThreadId.make("thread-paste"),
            relationshipToParent: null,
          },
          interactionMode: "default",
          hasActionableProposedPlan: false,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          pendingSubagentRequest: null,
          latestRun: null,
          runtime: {
            status: "running",
            activeRunId: "run-1" as never,
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerName: null,
            lastError: null,
            updatedAt: "2026-11-24T15:00:00.000Z",
          },
          updatedAt: "2026-11-24T15:00:00.000Z",
        },
      ],
    });
    appAtomRegistry.set(silanSpacePrefsAtom(ENV_ID), EMPTY_SILAN_SPACE_PREFS);

    await using screen = await render(
      <SidebarProvider defaultOpen>
        <SilanSidebarList />
      </SidebarProvider>,
      { router: "/silan" },
    );

    const looseTopicBtn = screen.getByRole("button", { name: "Weekend roast notes" });
    await expect.element(looseTopicBtn).toBeVisible();

    const expandBtn = screen.getByRole("button", { name: "Toggle items in Eremion release" });
    expect(expandBtn.element().getAttribute("aria-expanded")).toBe("false");

    await userEvent.click(expandBtn);
    expect(expandBtn.element().getAttribute("aria-expanded")).toBe("true");

    const childBtn = screen.getByRole("button", { name: /Fix paste handler/ });
    await expect.element(childBtn).toBeVisible();

    const spaceNoteBtn = screen.getByRole("button", { name: "Release Checklist" });
    await expect.element(spaceNoteBtn).toBeVisible();
    expect(spaceNoteBtn.element().getAttribute("data-note-kind")).toBe("database");

    await userEvent.click(spaceNoteBtn);
    expect(screen.router?.state.location.pathname).toBe("/notes");
    expect(screen.router?.state.location.search).toEqual({ pageId: noteId });

    await userEvent.click(childBtn);
    expect(screen.router?.state.location.pathname).toBe("/silan");

    await userEvent.click(screen.getByRole("button", { name: /^Eremion release/ }));
    expect(screen.router?.state.location.pathname).toBe(`/spaces/${spaceId}`);
  });

  it("consolidates Bots and standalone Groups into a single collapsible Bots section and shows busy Bots in the collapsed rail", async () => {
    await page.viewport(1280, 800);
    const catId = SilanBotCategoryId.make("cat-dev");
    const engId = SilanBotId.make("bot-eng");
    const tmpId = SilanBotId.make("bot-tmp");
    const grpId = SilanBotGroupId.make("grp-migration");

    setup({
      pathname: `/bots/${engId}`,
      onSilanRoute: false,
      botRoster: {
        bots: [
          {
            id: tmpId,
            environmentId: ENV_ID,
            ownerScope: SCOPE_ID,
            revision: REV_1,
            name: "Proofreader",
            avatar: { seed: "doc" },
            summary: "Checks migration copy",
            instructions: "",
            source: "silanRecruited",
            tenancy: "temporary",
            originText: "Brought in for migration order",
            leaveAt: null,
            lifecycle: "active",
            holds: [],
            reportsTo: { kind: "silan" },
            defaultRunner: {
              kind: "codingCli",
              instanceId: ProviderInstanceId.make("claude"),
              model: "claude-sonnet-4-6",
            },
            budgetPolicy: { maxConsecutiveFailures: 3 },
            skillNoteId: null,
            categoryId: null,
            pinnedAt: null,
            sortOrder: 0,
            proposal: null,
            createdAt: "2026-11-24T08:00:00.000Z",
            updatedAt: "2026-11-24T08:00:00.000Z",
            activity: { state: "idle" },
            memberships: [],
          },
          {
            id: engId,
            environmentId: ENV_ID,
            ownerScope: SCOPE_ID,
            revision: REV_1,
            name: "Engineer",
            avatar: { seed: "eng" },
            summary: "Writes backend migrations",
            instructions: "",
            source: "ownerCreated",
            tenancy: "permanent",
            originText: null,
            leaveAt: null,
            lifecycle: "active",
            holds: [],
            reportsTo: { kind: "silan" },
            defaultRunner: {
              kind: "codingCli",
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5.4",
            },
            budgetPolicy: { maxConsecutiveFailures: 3 },
            skillNoteId: null,
            categoryId: catId,
            pinnedAt: null,
            sortOrder: 1,
            proposal: null,
            createdAt: "2026-11-24T08:00:00.000Z",
            updatedAt: "2026-11-24T08:00:00.000Z",
            activity: {
              state: "working",
              headline: "Reordering migrations",
            },
            memberships: [],
          },
        ],
        categories: [
          {
            id: catId,
            environmentId: ENV_ID,
            ownerScope: SCOPE_ID,
            revision: REV_1,
            name: "Engineering",
            sortOrder: 1,
            collapsed: false,
            createdAt: "2026-11-24T00:00:00.000Z",
            updatedAt: "2026-11-24T00:00:00.000Z",
          },
        ],
        groups: [
          {
            id: grpId,
            environmentId: ENV_ID,
            ownerScope: SCOPE_ID,
            revision: REV_1,
            title: "Migration crew",
            goal: "Verify migration order",
            projectId: null,
            conversationId: null,
            lead: { kind: "silan" },
            members: [{ botId: engId, role: "helper" }],
            lifecycle: "active",
            createdAt: "2026-11-24T09:00:00.000Z",
            updatedAt: "2026-11-24T09:00:00.000Z",
          },
        ],
        projectGovernance: [],
        threadAssignments: [],
        pendingDecisions: [],
        sequence: 2,
      },
    });

    await using screen = await render(
      <SidebarProvider defaultOpen>
        <SilanSidebarList />
      </SidebarProvider>,
      { router: `/bots/${engId}` },
    );

    const companionsSection = screen.container.querySelector("[data-silan-sidebar-companions]");
    expect(companionsSection).not.toBeNull();
    expect(
      companionsSection?.querySelector(`[data-silan-bot-row="${engId}"][data-selected]`),
    ).not.toBeNull();
    expect(companionsSection?.querySelector(`[data-silan-group-row="${grpId}"]`)).not.toBeNull();
    expect(companionsSection?.querySelector(`[data-silan-bot-row="${tmpId}"]`)).not.toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(screen.router?.state.location.pathname).toBe(`/bots/${tmpId}`);
    expect(screen.router?.state.location.search).toEqual({ dialog: "keep" });

    await userEvent.click(screen.getByRole("button", { name: /^Migration crew/ }));
    expect(screen.router?.state.location.pathname).toBe(`/groups/${grpId}`);

    const companionsToggle = screen.getByRole("button", { name: /^Bots/ });
    await expect.element(companionsToggle).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(companionsToggle);
    await expect.element(companionsToggle).toHaveAttribute("aria-expanded", "false");

    await using railScreen = await render(
      <SidebarProvider defaultOpen={false}>{silanAppShell.rail}</SidebarProvider>,
      { router: "/silan" },
    );
    const railBotBtn = railScreen.getByRole("button", {
      name: "Engineer · Reordering migrations",
    });
    await expect.element(railBotBtn).toBeVisible();
    await userEvent.click(railBotBtn);
    expect(railScreen.router?.state.location.pathname).toBe(`/bots/${engId}`);
  });

  it("shows the quiet set-aside spaces disclosure only when set-aside spaces exist and restores with undo", async () => {
    const setAsideId = SilanSpaceId.make("space-set-aside");
    const dismissedId = SilanSpaceId.make("space-dismissed");
    setup({
      spaceEntries: [
        {
          id: setAsideId,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          authorPrincipalId: SilanPrincipalId.make("u-1"),
          revision: REV_1,
          title: "Mobile Offline Audit",
          goal: "Audit offline flows",
          progressSummary: null,
          blocker: null,
          nextStep: null,
          origin: "userStated",
          status: "abandoned",
          adopted: true,
          originConversationId: null,
          source: null,
          mounts: [],
          createdAt: "2026-11-20T00:00:00.000Z",
          updatedAt: "2026-11-24T08:00:00.000Z",
        },
        {
          id: dismissedId,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          authorPrincipalId: SilanPrincipalId.make("u-1"),
          revision: REV_1,
          title: "Dismissed Proposal",
          goal: "Ignore me",
          progressSummary: null,
          blocker: null,
          nextStep: null,
          origin: "silanInferred",
          status: "abandoned",
          adopted: false,
          originConversationId: null,
          source: null,
          mounts: [],
          createdAt: "2026-11-20T00:00:00.000Z",
          updatedAt: "2026-11-24T09:00:00.000Z",
        },
      ],
    });

    await using screen = await render(
      <ToastProvider>
        <SidebarProvider defaultOpen>
          <SilanSidebarList />
        </SidebarProvider>
      </ToastProvider>,
      { router: "/silan" },
    );

    const toggle = screen.getByRole("button", { name: /Set aside · 1 space/ });
    await expect.element(toggle).toBeVisible();
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");

    await userEvent.click(toggle);
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("Mobile Offline Audit")).toBeVisible();
    expect(screen.container.textContent).not.toContain("Dismissed Proposal");

    await userEvent.click(screen.getByRole("button", { name: "Restore Mobile Offline Audit" }));
    await vi.waitFor(() => {
      expect(commandCalls).toContainEqual(
        expect.objectContaining({
          label: "silan.mutateSpace",
          payload: expect.objectContaining({
            input: expect.objectContaining({
              change: expect.objectContaining({
                action: "reopen",
                spaceId: setAsideId,
                expectedRevision: REV_1,
              }),
            }),
          }),
        }),
      );
    });

    const restoreToast = page.getByRole("dialog", {
      name: 'Restored space "Mobile Offline Audit"',
    });
    await waitForSettledPopup(restoreToast);
    await userEvent.click(restoreToast.getByRole("button", { name: "Undo" }));
    await vi.waitFor(() => {
      expect(commandCalls).toContainEqual(
        expect.objectContaining({
          label: "silan.mutateSpace",
          payload: expect.objectContaining({
            input: expect.objectContaining({
              change: expect.objectContaining({
                action: "abandon",
                spaceId: setAsideId,
                expectedRevision: REV_2,
              }),
            }),
          }),
        }),
      );
    });
  });

  it("archives a Bot or Group from the sidebar menu with A28 redirect and 5s unarchive undo toast", async () => {
    const botId = SilanBotId.make("bot-arch-sidebar");
    const grpId = SilanBotGroupId.make("grp-arch-sidebar");
    setup({
      pathname: `/bots/${botId}`,
      onSilanRoute: false,
      botRoster: {
        bots: [
          {
            id: botId,
            environmentId: ENV_ID,
            ownerScope: SCOPE_ID,
            revision: REV_1,
            name: "Release Auditor",
            avatar: { seed: "eng" },
            summary: "Audits releases",
            instructions: "",
            source: "ownerCreated",
            tenancy: "permanent",
            originText: null,
            leaveAt: null,
            lifecycle: "active",
            holds: [],
            reportsTo: { kind: "silan" },
            defaultRunner: {
              kind: "codingCli",
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5.4",
            },
            budgetPolicy: { maxConsecutiveFailures: 3 },
            skillNoteId: null,
            categoryId: null,
            pinnedAt: null,
            sortOrder: 0,
            proposal: null,
            createdAt: "2026-11-24T08:00:00.000Z",
            updatedAt: "2026-11-24T08:00:00.000Z",
            activity: { state: "idle" },
            memberships: [],
          },
        ],
        categories: [],
        groups: [
          {
            id: grpId,
            environmentId: ENV_ID,
            ownerScope: SCOPE_ID,
            revision: REV_1,
            title: "Pricing Sync",
            goal: "Sync pricing changes",
            projectId: null,
            conversationId: null,
            lead: { kind: "silan" },
            members: [{ botId, role: "helper" }],
            lifecycle: "active",
            createdAt: "2026-11-24T09:00:00.000Z",
            updatedAt: "2026-11-24T09:00:00.000Z",
          },
        ],
        projectGovernance: [],
        threadAssignments: [],
        pendingDecisions: [],
        sequence: 2,
      },
    });

    await using screen = await render(
      <ToastProvider>
        <SidebarProvider defaultOpen>
          <SilanSidebarList />
        </SidebarProvider>
      </ToastProvider>,
      { router: `/bots/${botId}` },
    );

    await userEvent.click(screen.getByRole("button", { name: "More actions for Release Auditor" }));
    await clickPopupItem(page.getByRole("menuitem", { name: "Remove" }));

    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe("/bots");
    });
    expect(commandCalls).toContainEqual(
      expect.objectContaining({
        label: "silan.mutateBot",
        payload: expect.objectContaining({
          input: expect.objectContaining({
            change: expect.objectContaining({
              action: "archive",
              botId,
              expectedRevision: REV_1,
            }),
          }),
        }),
      }),
    );

    const botArchiveToast = page.getByRole("dialog", { name: 'Archived Bot "Release Auditor"' });
    await waitForSettledPopup(botArchiveToast);
    await userEvent.click(botArchiveToast.getByRole("button", { name: "Undo" }));

    await vi.waitFor(() => {
      expect(commandCalls).toContainEqual(
        expect.objectContaining({
          label: "silan.mutateBot",
          payload: expect.objectContaining({
            input: expect.objectContaining({
              change: expect.objectContaining({
                action: "unarchive",
                botId,
                expectedRevision: REV_2,
              }),
            }),
          }),
        }),
      );
    });
    expect(screen.router?.state.location.pathname).toBe(`/bots/${botId}`);

    await userEvent.click(screen.getByRole("button", { name: "More actions for Pricing Sync" }));
    await clickPopupItem(page.getByRole("menuitem", { name: "Archive group" }));

    const groupArchiveToast = page.getByRole("dialog", { name: 'Archived Group "Pricing Sync"' });
    await waitForSettledPopup(groupArchiveToast);
    expect(commandCalls).toContainEqual(
      expect.objectContaining({
        label: "silan.mutateBotGroup",
        payload: expect.objectContaining({
          input: expect.objectContaining({
            change: expect.objectContaining({
              action: "archive",
              groupId: grpId,
              expectedRevision: REV_1,
            }),
          }),
        }),
      }),
    );

    await userEvent.click(groupArchiveToast.getByRole("button", { name: "Undo" }));
    await vi.waitFor(() => {
      expect(commandCalls).toContainEqual(
        expect.objectContaining({
          label: "silan.mutateBotGroup",
          payload: expect.objectContaining({
            input: expect.objectContaining({
              change: expect.objectContaining({
                action: "unarchive",
                groupId: grpId,
                expectedRevision: REV_2,
              }),
            }),
          }),
        }),
      );
    });
  });
});
