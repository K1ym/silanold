import "../../index.css";

import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import {
  SilanBotError,
  SilanBotGroupId,
  SilanBotId,
  type SilanBotGroup,
  type SilanBotRosterEntry,
  type SilanGetBotRosterResult,
} from "@t3tools/contracts/silan/bots";
import {
  SilanConversationId,
  SilanConversationTitle,
  SilanExperienceId,
  SilanMessageId,
  SilanPrincipalId,
  SilanQueuedMessageId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
  SilanSpaceMountId,
  SilanWorkObjectId,
  type SilanQueuedMessage as ContractSilanQueuedMessage,
} from "@t3tools/contracts/silan/domain";
import { SilanNoteBlockId } from "@t3tools/contracts/silan/notes";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import { SilanSpaceGoal, type SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { SilanWorkId } from "@t3tools/contracts/silan/work";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { useSilanQueueStore } from "../../components/silan/silanQueueStore";
import { SidebarProvider } from "../../components/ui/sidebar";
import { ToastProvider } from "../../components/ui/toast";
import { clickPopupItem, waitForSettledPopup } from "../../../test/popup";
import { render } from "../../../test/render";
import { silan } from "../../state/silan";
import { CreateBotDialog, SilanBotsLandingPage } from "./BotFlows";
import { StartBlindReviewDialog } from "./group/GroupBlindReviewCard";
import { InChatBotDraftCard } from "./InChatBotDraftCard";
import { silanBots } from "./botOperations";
import { buildRunnerOptions } from "./SilanBotAvatar";
import { SilanBotPage } from "./SilanBotPage";
import { CreateGroupDialog, DissolveGroupDialog, SilanGroupPage } from "./SilanGroupPage";

const ENV_ID = EnvironmentId.make("env-local");
const SCOPE_ID = SilanScopeId.make("owner");
const OWNER_ID = SilanPrincipalId.make("owner");
const BOT_A = SilanBotId.make("bot-a");
const GROUP_ID = SilanBotGroupId.make("grp-1");
const SPACE_SILAN = SilanSpaceId.make("space-silan");
const SPACE_RESEARCH = SilanSpaceId.make("space-research");
const MOUNT_EREMION = SilanSpaceMountId.make("mount-eremion");
const PROJ_EREMION = ProjectId.make("proj-1");
const NOW = "2026-11-25T00:00:00.000Z";

const SAMPLE_SPACES: ReadonlyArray<SilanSpaceEntry> = [
  {
    id: SPACE_SILAN,
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    authorPrincipalId: OWNER_ID,
    revision: SilanRevision.make(1),
    title: SilanConversationTitle.make("Silan 1 Release"),
    goal: SilanSpaceGoal.make("Ship Silan 1"),
    progressSummary: null,
    blocker: null,
    nextStep: null,
    origin: "userStated",
    status: "active",
    adopted: true,
    originConversationId: null,
    source: null,
    createdAt: NOW,
    updatedAt: NOW,
    mounts: [
      {
        id: MOUNT_EREMION,
        environmentId: ENV_ID,
        ownerScope: SCOPE_ID,
        spaceId: SPACE_SILAN,
        revision: SilanRevision.make(1),
        kind: "project",
        projectId: PROJ_EREMION,
        label: null,
        isDefault: true,
        sortOrder: 0,
        repoTitle: "eremion",
        workspaceRoot: "/workspace/eremion",
        status: "ready",
        missing: false,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
  },
  {
    id: SPACE_RESEARCH,
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    authorPrincipalId: OWNER_ID,
    revision: SilanRevision.make(1),
    title: SilanConversationTitle.make("AI Hardware Weekly"),
    goal: SilanSpaceGoal.make("Weekly hardware notes"),
    progressSummary: null,
    blocker: null,
    nextStep: null,
    origin: "userStated",
    status: "active",
    adopted: true,
    originConversationId: null,
    source: null,
    createdAt: NOW,
    updatedAt: NOW,
    mounts: [],
  },
];

const DEFAULT_MOCK_PROVIDERS = [
  {
    instanceId: ProviderInstanceId.make("codex"),
    driver: "codex",
    displayName: "Codex",
    enabled: true,
    installed: true,
    status: "ready",
    isDefault: true,
    auth: { status: "authenticated" },
    models: [{ slug: "gpt-5.4", name: "GPT-5.4", isDefault: true, isCustom: false }],
  },
];

const mockState = vi.hoisted(() => {
  const runsListeners = new Set<(next: Map<string, SilanRunSummary>) => void>();
  const state = {
    calls: [] as Array<{ readonly label: string; readonly value: unknown }>,
    roster: null as SilanGetBotRosterResult | null,
    providers: null as ReadonlyArray<Record<string, unknown>> | null,
    silanDetails: new Map<string, Record<string, unknown>>(),
    silanRuns: new Map<string, SilanRunSummary>(),
    silanRunTexts: new Map<string, string>(),
    serverConfig: null as Record<string, unknown> | null,
    skillNoteData: null as Record<string, unknown> | null,
    launchFailure: null as unknown,
    startTurnFailure: null as unknown,
    mutateSpaceFailure: null as unknown,
    mutateSpaceMountFailure: null as unknown,
    serverQueueEnabled: false,
    serverQueuedMessages: [] as ReadonlyArray<ContractSilanQueuedMessage>,
    setSilanRuns(next: Map<string, SilanRunSummary>) {
      state.silanRuns = next;
      for (const listener of runsListeners) listener(next);
    },
    subscribeSilanRuns(listener: (next: Map<string, SilanRunSummary>) => void) {
      runsListeners.add(listener);
      return () => {
        runsListeners.delete(listener);
      };
    },
    reset() {
      state.calls = [];
      state.roster = null;
      state.providers = null;
      state.silanDetails = new Map();
      state.setSilanRuns(new Map());
      state.silanRunTexts = new Map();
      state.serverConfig = null;
      state.skillNoteData = null;
      state.launchFailure = null;
      state.startTurnFailure = null;
      state.mutateSpaceFailure = null;
      state.mutateSpaceMountFailure = null;
      state.serverQueueEnabled = false;
      state.serverQueuedMessages = [];
    },
  };
  return state;
});

vi.mock("../../components/ChatMarkdown", () => ({
  default: ({ text }: { readonly text: string }) => <div>{text}</div>,
}));

vi.mock("../../state/query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/query")>();
  return {
    ...actual,
    useEnvironmentQuery: () => ({
      data: null,
      isPending: false,
      error: null,
      refresh: () => undefined,
    }),
  };
});

vi.mock("../shell/silanShellState", async () => {
  const { Atom: EffectAtom } = await import("effect/reactivity");
  let stableSelectionAtom: import("effect/reactivity").Atom.Atom<unknown> | undefined;
  const panelAtom = EffectAtom.make<null>(null);
  return {
    silanEnvironmentSelectionAtom: () => {
      stableSelectionAtom ??= EffectAtom.make({ status: "ready" as const, environmentId: ENV_ID });
      return stableSelectionAtom as never;
    },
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
    useSilanShellEnvironmentState: () => ({}),
  };
});

vi.mock("../../state/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/server")>();
  const { Atom: EffectAtom } = await import("effect/reactivity");
  let lastConfig: unknown = Symbol("unset");
  let configAtom: import("effect/reactivity").Atom.Atom<unknown> = EffectAtom.make<unknown>(null);
  let lastProviders: unknown = Symbol("unset");
  let providersAtom: import("effect/reactivity").Atom.Atom<unknown> = EffectAtom.make<unknown>([]);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: () => {
        if (!Object.is(lastConfig, mockState.serverConfig)) {
          lastConfig = mockState.serverConfig;
          configAtom = EffectAtom.make(mockState.serverConfig);
        }
        return configAtom as never;
      },
      providersValueAtom: () => {
        const next = mockState.providers ?? DEFAULT_MOCK_PROVIDERS;
        if (!Object.is(lastProviders, next)) {
          lastProviders = next;
          providersAtom = EffectAtom.make(next);
        }
        return providersAtom as never;
      },
    },
    providersIgnoringCheckedAtAtom: () => {
      const next = mockState.providers ?? DEFAULT_MOCK_PROVIDERS;
      if (!Object.is(lastProviders, next)) {
        lastProviders = next;
        providersAtom = EffectAtom.make(next);
      }
      return providersAtom as never;
    },
  };
});

vi.mock("../../state/silan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/silan")>();
  const { AsyncResult: EffectAsyncResult, Atom: EffectAtom } = await import("effect/reactivity");
  const stableNullErrorAtom = EffectAtom.make(null);
  const stableTrueAtom = EffectAtom.make(true);
  const stableDetailAtom = EffectAtom.make(EffectAsyncResult.success(undefined));
  const stateAtomByDetails = new WeakMap<
    Map<string, Record<string, unknown>>,
    import("effect/reactivity").Atom.Atom<unknown>
  >();
  let lastRuns: unknown = Symbol("unset");
  let runsAtom: import("effect/reactivity").Atom.Atom<unknown> = EffectAtom.make<unknown>((get) => {
    const unsubscribe = mockState.subscribeSilanRuns((next) => {
      lastRuns = next;
      get.setSelf(next);
    });
    get.addFinalizer(unsubscribe);
    return mockState.silanRuns;
  });
  let lastQueueEnabled: boolean | null = null;
  let queueCapabilityAtom: import("effect/reactivity").Atom.Atom<boolean> = EffectAtom.make(false);
  let lastQueuedMessages: unknown = Symbol("unset");
  let queuedMessagesAtom: import("effect/reactivity").Atom.Atom<unknown> = EffectAtom.make<unknown>(
    [],
  );
  const runTextAtoms = new Map<
    string,
    { value: string; atom: import("effect/reactivity").Atom.Atom<string> }
  >();
  const readinessAtomByConfigured = new Map<
    boolean,
    import("effect/reactivity").Atom.Atom<unknown>
  >();
  return {
    ...actual,
    silan: {
      ...actual.silan,
      stateAtom: () => {
        const details = mockState.silanDetails;
        let cached = stateAtomByDetails.get(details);
        if (!cached) {
          cached = EffectAtom.make({
            generation: 1,
            conversations: [],
            details,
          });
          stateAtomByDetails.set(details, cached);
        }
        return cached as never;
      },
      detailAtom: () => stableDetailAtom as never,
      runs: () => () => {
        if (!Object.is(lastRuns, mockState.silanRuns)) {
          lastRuns = mockState.silanRuns;
          runsAtom = EffectAtom.make<unknown>((get) => {
            const unsubscribe = mockState.subscribeSilanRuns((next) => {
              lastRuns = next;
              get.setSelf(next);
            });
            get.addFinalizer(unsubscribe);
            return mockState.silanRuns;
          });
        }
        return runsAtom as never;
      },
      runText: () => () => (runId: string) => {
        const value = mockState.silanRunTexts.get(runId) ?? "";
        const cached = runTextAtoms.get(runId);
        if (cached && cached.value === value) return cached.atom;
        const atom = EffectAtom.make(value);
        runTextAtoms.set(runId, { value, atom });
        return atom;
      },
      streamErrorAtom: () => stableNullErrorAtom,
      runStreamError: () => () => stableNullErrorAtom,
      queueCapability: () => {
        if (lastQueueEnabled !== mockState.serverQueueEnabled) {
          lastQueueEnabled = mockState.serverQueueEnabled;
          queueCapabilityAtom = EffectAtom.make(mockState.serverQueueEnabled);
        }
        return queueCapabilityAtom as never;
      },
      queuedMessages: () => () => {
        if (!Object.is(lastQueuedMessages, mockState.serverQueuedMessages)) {
          lastQueuedMessages = mockState.serverQueuedMessages;
          queuedMessagesAtom = EffectAtom.make(mockState.serverQueuedMessages);
        }
        return queuedMessagesAtom as never;
      },
      spacesCapability: () => stableTrueAtom,
      mutateSpace: {
        ...actual.silan.mutateSpace,
        permissionAtom: () => stableTrueAtom,
      },
      mutateSpaceMount: {
        ...actual.silan.mutateSpaceMount,
        permissionAtom: () => stableTrueAtom,
      },
      setConversationSpace: {
        ...actual.silan.setConversationSpace,
        permissionAtom: () => stableTrueAtom,
      },
      readinessAtom: () => {
        const configured =
          (mockState.serverConfig as { silanRuns?: { modelConfigured?: boolean } } | null)
            ?.silanRuns?.modelConfigured ?? true;
        let cached = readinessAtomByConfigured.get(configured);
        if (!cached) {
          cached = EffectAtom.make({
            status: "ready" as const,
            modelConfigured: configured,
          });
          readinessAtomByConfigured.set(configured, cached);
        }
        return cached as never;
      },
    },
  };
});

vi.mock("../../state/entities", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/entities")>();
  return {
    ...actual,
    useProjects: () => [
      {
        id: PROJ_EREMION,
        environmentId: ENV_ID,
        title: "eremion",
        workspaceRoot: "/workspace/eremion",
        defaultModelSelection: null,
        scripts: [],
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    useThreadShells: () => [],
  };
});

vi.mock("../spaces/silanSpacesQuery", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../spaces/silanSpacesQuery")>();
  return {
    ...actual,
    useSilanSpaces: () => ({
      spaces: SAMPLE_SPACES,
      spacesById: new Map(SAMPLE_SPACES.map((entry) => [entry.id, entry])),
      isPending: false,
      error: null,
      refresh: () => undefined,
    }),
  };
});

vi.mock("./botOperations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./botOperations")>();
  const { Atom: EffectAtom } = await import("effect/reactivity");
  const trueAtom = EffectAtom.make(true);
  return {
    ...actual,
    silanBots: {
      ...actual.silanBots,
      mutateBot: {
        ...actual.silanBots.mutateBot,
        permissionAtom: () => trueAtom,
      },
      mutateBotGroup: {
        ...actual.silanBots.mutateBotGroup,
        permissionAtom: () => trueAtom,
      },
    },
    useSilanBotWorkspace: () => ({
      roster: mockState.roster,
      isPending: false,
      error: null,
      refresh: () => undefined,
    }),
    useBotSkillNote: () => ({
      data: mockState.skillNoteData,
      isPending: false,
      error: null,
      refresh: () => undefined,
    }),
  };
});

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { readonly label: string }) => {
    return async (value: unknown) => {
      mockState.calls.push({ label: command.label, value });
      if (
        command.label === silanBots.mutateBot.label ||
        command.label === silanBots.createBotFromTemplate.label
      ) {
        const change = (value as { input?: { change?: { action?: string } } })?.input?.change;
        return AsyncResult.success({
          bot: {
            id: "bot-created",
            revision: SilanRevision.make(2),
            ...(change?.action === "ensureDirectConversation"
              ? { directConversationId: SilanConversationId.make("conv-bot-direct") }
              : {}),
          },
          memberships: [],
          spaceMemberships: [],
          receipt: {},
        });
      }
      if (command.label === silanBots.stopBot.label) {
        return AsyncResult.success({
          bot: { id: "bot-a" },
          interruptedThreadIds: ["thread-1"],
          receipt: {},
        });
      }
      if (command.label === silanBots.mutateBotGroup.label) {
        return AsyncResult.success({
          group: { id: "grp-1", revision: SilanRevision.make(2) },
          receipt: {},
        });
      }
      if (command.label === silanBots.setSpaceGovernance.label) {
        return AsyncResult.success({
          governance: {},
          receipt: {},
        });
      }
      if (command.label === silanBots.launchBotThread.label) {
        if (mockState.launchFailure !== null) {
          return AsyncResult.fail(mockState.launchFailure);
        }
        return AsyncResult.success({
          threadId: "thread-launched",
          assignment: {},
          escalationTarget: { kind: "silan" },
          escalationWarning: null,
          receipt: {},
        });
      }
      if (command.label === silan.createConversation.label) {
        return AsyncResult.success({
          conversation: { id: SilanConversationId.make("conv-grp-created") },
        });
      }
      if (command.label === silan.mutateSpace.label) {
        if (mockState.mutateSpaceFailure !== null) {
          return AsyncResult.fail(mockState.mutateSpaceFailure);
        }
        const change = (value as { input?: { change?: { spaceId?: SilanSpaceId } } })?.input
          ?.change;
        return AsyncResult.success({
          space: { id: change?.spaceId ?? SilanSpaceId.make("space-created"), revision: 1 },
        });
      }
      if (command.label === silan.mutateSpaceMount.label) {
        if (mockState.mutateSpaceMountFailure !== null) {
          return AsyncResult.fail(mockState.mutateSpaceMountFailure);
        }
        return AsyncResult.success({});
      }
      return AsyncResult.success({});
    };
  },
}));

vi.mock("../../state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => async (value: unknown) => {
    mockState.calls.push({ label: "orchestration:startTurn", value });
    if (mockState.startTurnFailure !== null) {
      return AsyncResult.fail(mockState.startTurnFailure);
    }
    return AsyncResult.success({});
  },
}));

async function setup(width = 1280, height = 900) {
  mockState.reset();
  await page.viewport(width, height);
}

async function submitComposerText(composer: HTMLTextAreaElement, text: string) {
  const composerLocator = page.elementLocator(composer);
  await expect.element(composerLocator).toBeEnabled();
  await userEvent.fill(composerLocator, text);
  await expect.element(composerLocator).toHaveValue(text);
  await expect.element(composerLocator).toHaveFocus();
  await userEvent.keyboard("{Enter}");
}

function makeGroup(): SilanBotGroup {
  return {
    id: GROUP_ID,
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    revision: SilanRevision.make(2),
    title: "Release Gate",
    goal: "Verify migration 118 before cutover",
    spaceId: SPACE_SILAN,
    projectId: PROJ_EREMION,
    conversationId: null,
    lead: { kind: "silan" },
    members: [{ botId: BOT_A, role: "helper" }],
    lifecycle: "active",
    createdAt: NOW as never,
    updatedAt: NOW as never,
  };
}

const SAMPLE_PROVIDER_ENTRIES = [
  {
    instanceId: ProviderInstanceId.make("codex"),
    driverKind: "codex" as never,
    displayName: "Codex",
    enabled: true,
    installed: true,
    status: "ready" as const,
    isDefault: true,
    isAvailable: true,
    snapshot: {
      instanceId: ProviderInstanceId.make("codex"),
      driver: "codex",
      availability: "available",
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null }],
    } as never,
    models: [{ slug: "gpt-5.4", name: "GPT-5.4" }] as never,
  },
];

describe("SilanBotFlows browser interactions", () => {
  it("creates a Bot in one step from a template and preserves initialSpaceId", async () => {
    await setup();
    const onCreated = vi.fn();

    await using _screen = await render(
      <CreateBotDialog
        open
        onOpenChange={() => {}}
        environmentId={ENV_ID}
        categories={[]}
        providerEntries={SAMPLE_PROVIDER_ENTRIES}
        initialSpaceId={SPACE_SILAN}
        onCreated={onCreated}
      />,
      { router: "/bots" },
    );

    await waitForSettledPopup(page.getByRole("dialog"));
    await expect.element(page.getByTestId("bot-template-grid")).toBeVisible();
    await userEvent.click(page.getByTestId("bot-template-card-code-reviewer"));
    await userEvent.click(page.getByRole("button", { name: "Enable this Bot" }));

    await vi.waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("bot-created");
    });
    const templateCall = mockState.calls.find(
      (c) => c.label === silanBots.createBotFromTemplate.label,
    );
    expect(templateCall?.value).toMatchObject({
      environmentId: ENV_ID,
      input: {
        templateId: "code-reviewer",
        spaceMemberships: [{ spaceId: SPACE_SILAN, role: "reviewer", access: "readOnly" }],
      },
    });
  });

  it("validates blank mode without placeholders and adds a 0-mount research space without duplicates", async () => {
    await setup();
    const onCreated = vi.fn();

    await using _screen = await render(
      <CreateBotDialog
        open
        onOpenChange={() => {}}
        environmentId={ENV_ID}
        categories={[]}
        providerEntries={SAMPLE_PROVIDER_ENTRIES}
        initialTab="blank"
        initialSpaceId={SPACE_SILAN}
        onCreated={onCreated}
      />,
      { router: "/bots" },
    );

    await waitForSettledPopup(page.getByRole("dialog"));
    const createButton = page.getByRole("button", { name: "Create Bot" });
    await userEvent.click(createButton);
    await expect.element(page.getByRole("alert")).toHaveTextContent("Enter a name for this Bot.");
    expect(mockState.calls).toHaveLength(0);

    const nameInput = page.getByLabelText("Name");
    const specialtyInput = page.getByLabelText("Specialty");
    expect((nameInput.element() as HTMLInputElement).placeholder).toBe("");
    expect((specialtyInput.element() as HTMLInputElement).placeholder).toBe("");

    await userEvent.click(page.getByRole("button", { name: "Shuffle" }));
    await userEvent.fill(nameInput, "Schema Guard");
    await userEvent.fill(specialtyInput, "Audits SQLite migrations and rollback safety");

    // Expand Tier 2 Spaces & add second space (`AI Hardware Weekly`, 0-mount pure research space).
    await userEvent.click(page.getByRole("button", { name: "Spaces & permissions" }));
    await userEvent.click(page.getByRole("button", { name: "+ Join space" }));
    await expect.element(page.getByText("Member (notes & topics)")).toBeVisible();
    // Both spaces are now added so `+ Join space` disappears (no duplicate space rows).
    await expect
      .element(page.getByRole("button", { name: "+ Join space" }))
      .not.toBeInTheDocument();

    await userEvent.click(createButton);

    await vi.waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("bot-created");
    });
    const mutateCall = mockState.calls.find((c) => c.label === silanBots.mutateBot.label);
    expect(mutateCall).toBeDefined();
    expect(mutateCall?.value).toMatchObject({
      environmentId: ENV_ID,
      input: {
        change: {
          action: "create",
          name: "Schema Guard",
          spaceMemberships: [
            { spaceId: SPACE_SILAN, role: "member", access: "workspaceWrite" },
            { spaceId: SPACE_RESEARCH, role: "member", access: "workspaceWrite" },
          ],
        },
      },
    });
  });

  it("hides category for temporary Bots and restores it when switching back to permanent", async () => {
    await setup();
    const onCreated = vi.fn();

    await using _screen = await render(
      <CreateBotDialog
        open
        onOpenChange={() => {}}
        environmentId={ENV_ID}
        categories={[]}
        providerEntries={SAMPLE_PROVIDER_ENTRIES}
        initialTab="blank"
        initialSpaceId={SPACE_SILAN}
        onCreated={onCreated}
      />,
      { router: "/bots" },
    );

    await waitForSettledPopup(page.getByRole("dialog"));
    await userEvent.fill(page.getByLabelText("Name"), "Schema Guard");
    await userEvent.fill(
      page.getByLabelText("Specialty"),
      "Audits SQLite migrations and rollback safety",
    );

    // Expand Tier 3 and verify switching to Temporary hides Category.
    await userEvent.click(page.getByRole("button", { name: "Tenancy, category & instructions" }));
    const categorySelect = page.getByRole("combobox", { name: "Category" });
    const tenancySelect = page.getByRole("combobox", { name: "Tenancy" });
    await expect.element(categorySelect).toBeVisible();

    await userEvent.click(tenancySelect);
    await clickPopupItem(page.getByRole("option", { name: "Temporary" }));
    await expect.element(categorySelect).not.toBeInTheDocument();
    await expect.element(tenancySelect).toHaveAttribute("aria-expanded", "false");
    await expect.element(page.getByRole("option", { name: "Temporary" })).not.toBeInTheDocument();

    // Switch back to Permanent Bot and verify Category returns before submitting.
    await userEvent.click(tenancySelect);
    await clickPopupItem(page.getByRole("option", { name: "Permanent Bot" }));
    await expect.element(categorySelect).toBeVisible();
    await expect.element(tenancySelect).toHaveAttribute("aria-expanded", "false");

    await userEvent.click(page.getByRole("button", { name: "Create Bot" }));

    await vi.waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("bot-created");
    });
    const mutateCall = mockState.calls.find((c) => c.label === silanBots.mutateBot.label);
    expect(mutateCall?.value).toMatchObject({
      environmentId: ENV_ID,
      input: {
        change: {
          action: "create",
          name: "Schema Guard",
          tenancy: "permanent",
        },
      },
    });
  });

  it("edits avatar & name inside InChatBotDraftCard from a structured draft and submits avatar in acceptProposal", async () => {
    await setup();
    const draftBotId = SilanBotId.make("bot-draft-1");

    await using _screen = await render(
      <InChatBotDraftCard
        environmentId={ENV_ID}
        draft={{
          botId: draftBotId,
          revision: SilanRevision.make(1),
          name: "Aesthetic Designer",
          avatar: { seed: "pool-04" },
          summary: "Visual critique and layout polish",
          instructions: "Review hierarchy and spacing",
          rationale: "Covers UI reviews",
          tenancy: "permanent",
          templateId: "aesthetic-designer" as never,
          defaultRunner: {
            kind: "codingCli",
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.4",
          },
          suggestedMemberships: [],
          suggestedSpaceMemberships: [
            { spaceId: SPACE_SILAN, role: "reviewer", access: "readOnly", maxHelpers: 0 },
          ],
        }}
      />,
      { router: "/silan" },
    );

    const card = page.getByTestId(`in-chat-bot-draft-${draftBotId}`);
    await expect.element(card).toBeVisible();
    await userEvent.click(card.getByRole("button", { name: "Frontend" }));
    const nameInput = card.getByLabelText("Name");
    await userEvent.fill(nameInput, "Design Critic");
    await userEvent.click(card.getByRole("button", { name: "Enable this Bot" }));

    await vi.waitFor(() => {
      const acceptCall = mockState.calls.find((c) => c.label === silanBots.mutateBot.label);
      expect(acceptCall?.value).toMatchObject({
        environmentId: ENV_ID,
        input: {
          change: {
            action: "acceptProposal",
            botId: draftBotId,
            expectedRevision: 1,
            name: "Design Critic",
            avatar: { seed: "des" },
            spaceMemberships: [{ spaceId: SPACE_SILAN, role: "reviewer", access: "readOnly" }],
          },
        },
      });
    });
  });

  it("renders Bot profile joined-spaces strip, pill composer without directory chip, and mutates space permissions", async () => {
    await setup();
    mockState.roster = {
      bots: [
        {
          id: BOT_A,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          revision: SilanRevision.make(1),
          name: "Engineer",
          avatar: { seed: "eng" },
          summary: "Owns migrations and Effect service boundaries.",
          instructions: "",
          source: "ownerCreated",
          tenancy: "permanent",
          spaceId: null,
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
          budgetPolicy: { maxConsecutiveFailures: 3, dailyCostUsdLimit: 25 },
          skillNoteId: null,
          categoryId: null,
          pinnedAt: null,
          sortOrder: 0,
          proposal: null,
          createdAt: NOW as never,
          updatedAt: NOW as never,
          activity: { state: "working", headline: "Updating migration 120" },
          memberships: [],
          spaceMemberships: [
            {
              environmentId: ENV_ID,
              ownerScope: SCOPE_ID,
              spaceId: SPACE_SILAN,
              botId: BOT_A,
              revision: SilanRevision.make(1),
              role: "reviewer",
              access: "readOnly",
              whoCanAssign: "silanOnly",
              maxHelpers: 0,
              allowedActions: [],
              grantedBy: "user",
              createdAt: NOW as never,
              updatedAt: NOW as never,
            },
            {
              environmentId: ENV_ID,
              ownerScope: SCOPE_ID,
              spaceId: SPACE_RESEARCH,
              botId: BOT_A,
              revision: SilanRevision.make(1),
              role: "member",
              access: "workspaceWrite",
              whoCanAssign: "spaceLead",
              maxHelpers: 2,
              allowedActions: [],
              grantedBy: "user",
              createdAt: NOW as never,
              updatedAt: NOW as never,
            },
          ],
        },
      ],
      categories: [],
      groups: [],
      projectGovernance: [],
      spaceGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    };

    await using screen = await render(
      <SidebarProvider>
        <SilanBotPage botId={BOT_A} search={{ environmentId: ENV_ID, tab: "chat" }} />
      </SidebarProvider>,
      { router: "/bots/bot-a" },
    );

    const strip = screen.getByTestId("bot-joined-spaces-strip");
    await expect.element(strip.getByText("Joined spaces · 2")).toBeVisible();
    await expect.element(strip.getByText("Read-only")).toBeVisible();
    // Composer has no project/directory picker capsule.
    expect(screen.container.querySelector('[aria-label^="Choose project"]')).toBeNull();

    // V11 top property capsules: 3-tier permission capsules and runner engine capsules call real RPCs.
    const permCapsules = screen.getByTestId("bot-permission-capsules");
    await expect
      .element(permCapsules.getByRole("button", { name: "Read-only advisor" }))
      .toHaveAttribute("aria-pressed", "true");
    await userEvent.click(permCapsules.getByRole("button", { name: "Lead coordinator" }));
    await vi.waitFor(() => {
      const leadCall = mockState.calls.find((c) => c.label === silanBots.setSpaceGovernance.label);
      expect(leadCall?.value).toMatchObject({
        environmentId: ENV_ID,
        input: {
          spaceId: SPACE_SILAN,
          memberships: [
            {
              operation: "upsert",
              botId: BOT_A,
              role: "lead",
              access: "workspaceWrite",
              maxHelpers: 3,
            },
          ],
        },
      });
    });

    const runnerCapsules = screen.getByTestId("bot-runner-capsules");
    await userEvent.click(runnerCapsules.getByRole("button", { name: /Silan model/ }));
    await vi.waitFor(() => {
      const runnerCall = mockState.calls.find((c) => c.label === silanBots.mutateBot.label);
      expect(runnerCall?.value).toMatchObject({
        environmentId: ENV_ID,
        input: {
          change: {
            action: "update",
            botId: BOT_A,
            defaultRunner: { kind: "silanModel" },
          },
        },
      });
    });

    mockState.calls.length = 0;

    // Render `Spaces & permissions` tab (`tab: "access"`) and update whoCanAssign via `silan.setSpaceGovernance`.
    await screen.rerender(
      <SidebarProvider>
        <SilanBotPage botId={BOT_A} search={{ environmentId: ENV_ID, tab: "access" }} />
      </SidebarProvider>,
    );
    const permTab = screen.getByTestId("bot-spaces-permissions-tab");
    await expect.element(permTab.getByText("0 mounts · Pure research space")).toBeVisible();
    await expect.element(permTab.getByText("Member (notes & topics)")).toBeVisible();
    await expect.element(permTab.getByText("Reviewer (strictly read-only)")).toBeVisible();

    await userEvent.click(
      permTab.getByRole("combobox", { name: "Who may assign in Silan 1 Release" }),
    );
    await clickPopupItem(page.getByRole("option", { name: "Space lead may assign" }));

    await vi.waitFor(() => {
      const govCall = mockState.calls.find((c) => c.label === silanBots.setSpaceGovernance.label);
      expect(govCall?.value).toMatchObject({
        environmentId: ENV_ID,
        input: {
          spaceId: SPACE_SILAN,
          memberships: [
            {
              operation: "upsert",
              botId: BOT_A,
              role: "reviewer",
              access: "readOnly",
              whoCanAssign: "spaceLead",
            },
          ],
        },
      });
    });
  });

  it("enforces stop-before-dissolve when a Group still has active Bot tasks", async () => {
    await setup();
    const onDissolved = vi.fn();
    const group: SilanBotGroup & { readonly _entry?: SilanBotRosterEntry } = makeGroup();

    await using screen = await render(
      <DissolveGroupDialog
        open
        onOpenChange={() => {}}
        environmentId={ENV_ID}
        group={group}
        activeBotIds={[BOT_A]}
        primaryBotName="Schema Guard"
        activeCount={2}
        onDissolved={onDissolved}
      />,
      { router: "/groups/grp-1" },
    );

    await waitForSettledPopup(page.getByRole("dialog"));
    await expect
      .element(
        page.getByText("Schema Guard still has 2 active task(s) running in this Group", {
          exact: false,
        }),
      )
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Archive Group instead" })).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Stop tasks & dissolve" }));

    await vi.waitFor(() => {
      expect(onDissolved).toHaveBeenCalledTimes(1);
    });
    expect(mockState.calls.map((call) => call.label)).toEqual([
      silanBots.stopBot.label,
      silanBots.mutateBotGroup.label,
    ]);

    // Archive alternative archives directly without stopping tasks.
    mockState.calls = [];
    await screen.rerender(
      <DissolveGroupDialog
        open
        onOpenChange={() => {}}
        environmentId={ENV_ID}
        group={group}
        activeBotIds={[BOT_A]}
        primaryBotName="Schema Guard"
        activeCount={1}
        onDissolved={onDissolved}
      />,
    );
    await userEvent.click(page.getByRole("button", { name: "Archive Group instead" }));
    await vi.waitFor(() => {
      expect(onDissolved).toHaveBeenCalledTimes(2);
    });
    expect(mockState.calls.map((call) => call.label)).toEqual([silanBots.mutateBotGroup.label]);

    // Idle state omits the alternative action and uses "Dissolve Group".
    await screen.rerender(
      <DissolveGroupDialog
        open
        onOpenChange={() => {}}
        environmentId={ENV_ID}
        group={group}
        activeBotIds={[]}
        primaryBotName={null}
        activeCount={0}
        onDissolved={onDissolved}
      />,
    );
    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Dissolve Group" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Archive Group instead" }))
      .not.toBeInTheDocument();
  });

  it("excludes unauthenticated, uninstalled, and devReplay providers and links to Settings when none are ready", async () => {
    await setup();
    const mixedEntries = [
      ...SAMPLE_PROVIDER_ENTRIES,
      {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driverKind: "claudeAgent" as never,
        displayName: "Claude",
        enabled: true,
        installed: true,
        status: "warning" as const,
        isDefault: true,
        isAvailable: true,
        snapshot: { auth: { status: "unauthenticated" } } as never,
        models: [{ slug: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" }] as never,
      },
      {
        instanceId: ProviderInstanceId.make("cursor"),
        driverKind: "cursor" as never,
        displayName: "Cursor",
        enabled: true,
        installed: false,
        status: "error" as const,
        isDefault: true,
        isAvailable: false,
        snapshot: { auth: { status: "unknown" } } as never,
        models: [{ slug: "cursor-default", name: "Cursor" }] as never,
      },
      {
        instanceId: ProviderInstanceId.make("devReplay"),
        driverKind: "acpRegistry" as never,
        displayName: "Replay (dev)",
        enabled: true,
        installed: true,
        status: "ready" as const,
        isDefault: false,
        isAvailable: true,
        snapshot: { auth: { status: "unknown" } } as never,
        models: [{ slug: "showcase", name: "Showcase" }] as never,
      },
    ];
    expect(buildRunnerOptions(mixedEntries).map((item) => item.instanceId)).toEqual(["codex"]);

    const unreadyOnly = mixedEntries.slice(1);
    expect(buildRunnerOptions(unreadyOnly)).toEqual([]);
    mockState.providers = [
      {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: "claudeAgent",
        displayName: "Claude",
        availability: "available",
        enabled: true,
        installed: true,
        status: "warning",
        isDefault: true,
        auth: { status: "unauthenticated" },
        models: [{ slug: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", isCustom: false }],
      },
      {
        instanceId: ProviderInstanceId.make("cursor"),
        driver: "cursor",
        displayName: "Cursor",
        availability: "available",
        enabled: true,
        installed: false,
        status: "error",
        isDefault: true,
        auth: { status: "unknown" },
        models: [{ slug: "cursor-default", name: "Cursor", isCustom: false }],
      },
    ];

    await using _screen = await render(
      <CreateBotDialog
        open
        onOpenChange={() => {}}
        environmentId={ENV_ID}
        categories={[]}
        providerEntries={unreadyOnly}
      />,
      { router: "/bots" },
    );

    await expect.element(page.getByRole("region", { name: "Set up a coding tool" })).toBeVisible();
    await expect
      .element(page.getByRole("link", { name: "Go to Settings → Coding providers" }))
      .toHaveAttribute("href", "/settings/providers?environmentId=env-local");
    await expect.element(page.getByRole("button", { name: "Enable this Bot" })).not.toBeDisabled();
  });

  function setupBoundSpaceGroupRoster() {
    const botQa = SilanBotId.make("bot-qa");
    mockState.roster = {
      bots: [
        {
          id: BOT_A,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          revision: SilanRevision.make(1),
          name: "Engineer",
          avatar: { seed: "eng" },
          summary: "Owns migrations.",
          instructions: "",
          source: "ownerCreated",
          tenancy: "permanent",
          spaceId: null,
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
          createdAt: NOW as never,
          updatedAt: NOW as never,
          activity: { state: "working", headline: "Running regression suite" },
          memberships: [],
          spaceMemberships: [],
        },
        {
          id: botQa,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          revision: SilanRevision.make(3),
          name: "QA",
          avatar: { seed: "qa" },
          summary: "Read-only auditor.",
          instructions: "",
          source: "ownerCreated",
          tenancy: "temporary",
          spaceId: SPACE_SILAN,
          originText: "Temporary migration reviewer",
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
          sortOrder: 1,
          proposal: null,
          createdAt: NOW as never,
          updatedAt: NOW as never,
          activity: { state: "needsYou", headline: "Waiting for your call" },
          memberships: [],
          spaceMemberships: [],
        },
      ],
      categories: [],
      groups: [
        {
          ...makeGroup(),
          lead: { kind: "bot", botId: botQa },
          members: [
            { botId: BOT_A, role: "helper" },
            { botId: botQa, role: "reviewer" },
          ],
        },
      ],
      projectGovernance: [],
      spaceGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    };
    return { botQa };
  }

  it("renders Group bound space, presence pill, and resolves temporary Bot space conflicts", async () => {
    await setup(1600, 960);
    const { botQa } = setupBoundSpaceGroupRoster();

    await using screen = await render(
      <SidebarProvider>
        <SilanGroupPage groupId={GROUP_ID} search={{ environmentId: ENV_ID, panel: "manage" }} />
      </SidebarProvider>,
      { router: "/groups/grp-1" },
    );

    await expect.element(screen.getByText("1 working · 1 waiting on you")).toBeVisible();
    await expect.element(page.getByText("QA leads · 2")).toBeVisible();
    await expect.element(page.getByText("Shares mounts and notes in this space")).toBeVisible();

    const composerForm = screen.container.querySelector(
      "form[data-silan-composer]",
    ) as HTMLFormElement;
    expect(composerForm?.getAttribute("data-pill-layout")).toBe("idle");

    // Trigger Switch space on the inline This Group card -> temporary Bot conflict -> atomic Remove from Group first
    await userEvent.click(page.getByTestId("group-switch-space-trigger"));
    await clickPopupItem(page.getByRole("menuitem", { name: "AI Hardware Weekly" }));
    const conflictDialog = page.getByTestId("group-temp-bot-space-dialog");
    await waitForSettledPopup(conflictDialog);
    await userEvent.click(page.getByTestId("group-space-conflict-remove-bot"));

    await vi.waitFor(() => {
      const atomicCall = mockState.calls.find((c) => c.label === silanBots.mutateBotGroup.label);
      expect(atomicCall?.value).toMatchObject({
        environmentId: ENV_ID,
        input: {
          change: {
            action: "update",
            groupId: GROUP_ID,
            spaceId: SPACE_RESEARCH,
            lead: { kind: "silan" },
            members: [{ botId: BOT_A, role: "helper" }],
          },
        },
      });
    });
    await expect.element(conflictDialog).not.toBeInTheDocument();

    // Also verify Remove from space -> Keep as permanent -> mutateBot(keepTemporary) then mutateBotGroup(spaceId: null)
    mockState.calls = [];
    await userEvent.click(page.getByTestId("group-remove-space-btn"));
    await waitForSettledPopup(conflictDialog);
    await userEvent.click(page.getByTestId("group-space-conflict-keep-permanent"));

    await vi.waitFor(() => {
      expect(mockState.calls.map((c) => c.label)).toEqual([
        silanBots.mutateBot.label,
        silanBots.mutateBotGroup.label,
      ]);
      expect(mockState.calls[0]?.value).toMatchObject({
        environmentId: ENV_ID,
        input: {
          change: {
            action: "keepTemporary",
            botId: botQa,
            expectedRevision: 3,
          },
        },
      });
      expect(mockState.calls[1]?.value).toMatchObject({
        environmentId: ENV_ID,
        input: {
          change: {
            action: "update",
            groupId: GROUP_ID,
            spaceId: null,
          },
        },
      });
    });
    await expect.element(conflictDialog).not.toBeInTheDocument();
  });

  it("renders Group @mention popover and dispatches via Space mount", async () => {
    await setup(1600, 960);
    setupBoundSpaceGroupRoster();

    await using screen = await render(
      <SidebarProvider>
        <SilanGroupPage groupId={GROUP_ID} search={{ environmentId: ENV_ID }} />
      </SidebarProvider>,
      { router: "/groups/grp-1" },
    );

    const composer = screen.container.querySelector(
      "textarea[data-silan-composer-input]",
    ) as HTMLTextAreaElement;
    expect(composer).not.toBeNull();

    const composerLocator = page.elementLocator(composer);
    await userEvent.fill(composerLocator, "@");
    const atPop = screen.getByTestId("group-at-popover");
    await expect.element(atPop).toBeVisible();
    await expect.element(atPop.getByText("Engineer")).toBeVisible();
    await expect.element(atPop.getByText("QA")).toBeVisible();

    await expect.element(composerLocator).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(composerLocator).toHaveValue("@Engineer ");
    await expect.element(atPop).not.toBeInTheDocument();

    await submitComposerText(composer, `${composer.value}Add DROP INDEX before DROP TABLE`);

    await vi.waitFor(() => {
      const launchCall = mockState.calls.find((c) => c.label === silanBots.launchBotThread.label);
      expect(launchCall?.value).toMatchObject({
        environmentId: ENV_ID,
        input: {
          botId: BOT_A,
          spaceId: SPACE_SILAN,
          mountId: MOUNT_EREMION,
          projectId: PROJ_EREMION,
          groupId: GROUP_ID,
          roleInTask: "helper",
          initialMessage: "@Engineer Add DROP INDEX before DROP TABLE",
        },
      });
    });
  });

  it("triggers a Silan run on @Silan with default model and shows an inline sign-in notice for an unauthenticated Bot", async () => {
    await setup(1440, 900);
    const qaBotId = SilanBotId.make("bot-qa-unauth");
    const groupConvId = SilanConversationId.make("conv-grp-1");

    mockState.serverConfig = {
      environment: { capabilities: { serverBrowser: false } },
      silanRuns: { modelConfigured: true },
      settings: {
        silanModel: {
          protocol: "chatCompletions",
          baseUrl: "https://example.test/v1",
          model: "gemini-4-hydrogen",
          models: ["gemini-4-hydrogen"],
        },
      },
    };
    mockState.providers = [
      {
        instanceId: ProviderInstanceId.make("codex"),
        driver: "codex",
        displayName: "Codex",
        enabled: true,
        installed: true,
        status: "warning",
        isDefault: true,
        auth: { status: "unauthenticated" },
        models: [{ slug: "gpt-5", name: "GPT-5", isDefault: true, isCustom: false }],
      },
    ];
    mockState.silanDetails = new Map([
      [
        groupConvId,
        {
          conversation: {
            id: groupConvId,
            environmentId: ENV_ID,
            ownerScope: SCOPE_ID,
            createdByPrincipalId: OWNER_ID,
            title: "不知道",
            spaceId: SPACE_SILAN,
            lifecycle: "active",
            revision: SilanRevision.make(1),
            messageCount: 1,
            lastMessageAt: NOW,
            createdAt: NOW,
            updatedAt: NOW,
          },
          messages: [],
        },
      ],
    ]);
    mockState.roster = {
      bots: [
        {
          id: qaBotId,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          revision: SilanRevision.make(1),
          name: "质量核查员",
          avatar: { seed: "qa" },
          summary: "只读质量核查",
          instructions: "",
          source: "ownerCreated",
          tenancy: "permanent",
          spaceId: null,
          originText: null,
          leaveAt: null,
          lifecycle: "active",
          holds: [],
          reportsTo: { kind: "silan" },
          defaultRunner: {
            kind: "codingCli",
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5",
          },
          budgetPolicy: { maxConsecutiveFailures: 3 },
          skillNoteId: null,
          categoryId: null,
          pinnedAt: null,
          sortOrder: 0,
          proposal: null,
          createdAt: NOW as never,
          updatedAt: NOW as never,
          activity: { state: "idle" },
          memberships: [],
          spaceMemberships: [],
        },
      ],
      categories: [],
      groups: [
        {
          ...makeGroup(),
          title: "不知道",
          conversationId: groupConvId,
          lead: { kind: "silan" },
          members: [{ botId: qaBotId, role: "reviewer" }],
        },
      ],
      projectGovernance: [],
      spaceGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    };

    await using screen = await render(
      <SidebarProvider>
        <SilanGroupPage groupId={GROUP_ID} search={{ environmentId: ENV_ID }} />
      </SidebarProvider>,
      { router: "/groups/grp-1" },
    );

    const composer = screen.container.querySelector(
      "textarea[data-silan-composer-input]",
    ) as HTMLTextAreaElement;
    expect(composer).not.toBeNull();

    // 1. @Silan 你好 with default model MUST include runRequest so the server enqueues Silan's reply.
    await submitComposerText(composer, "@Silan 你好");

    await vi.waitFor(() => {
      const appendCall = mockState.calls.find((c) => c.label === silan.appendUserMessage.label);
      expect(appendCall?.value).toMatchObject({
        environmentId: ENV_ID,
        input: {
          conversationId: groupConvId,
          content: "@Silan 你好",
          runRequest: { materials: [] },
        },
      });
    });
    const composerLocator = page.elementLocator(composer);
    await expect.element(composerLocator).toBeEnabled();
    await expect.element(composerLocator).toHaveValue("");

    // 2. Addressing an unauthenticated Bot must NOT stay silent: show an inline notice with Settings link.
    mockState.calls = [];
    await submitComposerText(composer, "@质量核查员 帮我看看");

    const notice = screen.getByTestId("group-inline-notice");
    await expect.element(notice).toBeVisible();
    await expect
      .element(notice.getByText("质量核查员 hasn't signed in to Codex yet and can't reply."))
      .toBeVisible();
    await expect
      .element(notice.getByRole("link", { name: "Sign in in Settings" }))
      .toHaveAttribute("href", "/settings/providers");
    expect(
      mockState.calls.find((c) => c.label === silanBots.launchBotThread.label),
    ).toBeUndefined();
  });

  it("creates a Group conversation without injecting a seed user message", async () => {
    await setup();
    const qaBotId = SilanBotId.make("bot-qa-create");
    const bots: ReadonlyArray<SilanBotRosterEntry> = [
      {
        id: qaBotId,
        environmentId: ENV_ID,
        ownerScope: SCOPE_ID,
        revision: SilanRevision.make(1),
        name: "质量核查员",
        avatar: { seed: "qa" },
        summary: "只读质量核查",
        instructions: "",
        source: "ownerCreated",
        tenancy: "permanent",
        spaceId: null,
        originText: null,
        leaveAt: null,
        lifecycle: "active",
        holds: [],
        reportsTo: { kind: "silan" },
        defaultRunner: {
          kind: "codingCli",
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5",
        },
        budgetPolicy: { maxConsecutiveFailures: 3 },
        skillNoteId: null,
        categoryId: null,
        pinnedAt: null,
        sortOrder: 0,
        proposal: null,
        createdAt: NOW as never,
        updatedAt: NOW as never,
        activity: { state: "idle" },
        memberships: [],
        spaceMemberships: [],
      },
    ];

    await using _screen = await render(
      <CreateGroupDialog
        open
        onOpenChange={() => {}}
        environmentId={ENV_ID}
        bots={bots}
        initialMemberBotId={qaBotId}
      />,
      { router: "/bots" },
    );

    await waitForSettledPopup(page.getByRole("dialog"));
    const titleInput = page.getByPlaceholder("Leave blank to name it after the goal");
    await userEvent.fill(titleInput, "不知道");
    const goalInput = page.getByLabelText("What are you solving together?");
    await userEvent.fill(goalInput, "不知道");
    await userEvent.click(page.getByRole("button", { name: "New group" }));

    await vi.waitFor(() => {
      const createConvCall = mockState.calls.find(
        (c) => c.label === silan.createConversation.label,
      );
      expect(createConvCall).toBeDefined();
      const input = (createConvCall?.value as { input?: Record<string, unknown> })?.input;
      expect(input?.title).toBe("不知道");
      expect(input?.initialMessage).toBeUndefined();
    });
  });

  it("orders consumed steering messages before their merged reply and shows pending steering status while Silan replies", async () => {
    await setup(1440, 900);
    const groupConvId = SilanConversationId.make("conv-grp-steer");
    const msg1Id = SilanMessageId.make("msg-1");
    const msg2Id = SilanMessageId.make("msg-2");
    const msg3Id = SilanMessageId.make("msg-3");
    const msg4Id = SilanMessageId.make("msg-4");
    const run1Id = SilanRunId.make("run-1");
    const run2Id = SilanRunId.make("run-2");
    const run3Id = SilanRunId.make("run-3");
    const run4Id = SilanRunId.make("run-4");

    mockState.serverConfig = {
      environment: { capabilities: { serverBrowser: false } },
      silanRuns: { modelConfigured: true },
      settings: {
        silanModel: {
          protocol: "chatCompletions",
          baseUrl: "https://example.test/v1",
          model: "gemini-4-hydrogen",
          models: ["gemini-4-hydrogen"],
        },
      },
    };
    mockState.silanDetails = new Map([
      [
        groupConvId,
        {
          conversation: {
            id: groupConvId,
            environmentId: ENV_ID,
            ownerScope: SCOPE_ID,
            createdByPrincipalId: OWNER_ID,
            title: "不知道",
            spaceId: SPACE_SILAN,
            lifecycle: "active",
            revision: SilanRevision.make(5),
            messageCount: 4,
            lastMessageAt: "2026-11-25T00:00:25.000Z",
            createdAt: NOW,
            updatedAt: "2026-11-25T00:00:25.000Z",
          },
          messages: [
            {
              id: msg1Id,
              environmentId: ENV_ID,
              ownerScope: SCOPE_ID,
              conversationId: groupConvId,
              authorPrincipalId: OWNER_ID,
              kind: "user",
              ordinal: 1,
              content: "@Silan 你好",
              lifecycle: "active",
              revision: SilanRevision.make(1),
              createdAt: "2026-11-25T00:00:10.000Z",
              updatedAt: "2026-11-25T00:00:10.000Z",
            },
            {
              id: msg2Id,
              environmentId: ENV_ID,
              ownerScope: SCOPE_ID,
              conversationId: groupConvId,
              authorPrincipalId: OWNER_ID,
              kind: "user",
              ordinal: 2,
              content: "大家好",
              steering: true,
              lifecycle: "active",
              revision: SilanRevision.make(1),
              createdAt: "2026-11-25T00:00:15.000Z",
              updatedAt: "2026-11-25T00:00:15.000Z",
            },
            {
              id: msg3Id,
              environmentId: ENV_ID,
              ownerScope: SCOPE_ID,
              conversationId: groupConvId,
              authorPrincipalId: OWNER_ID,
              kind: "user",
              ordinal: 3,
              content: "还在吗",
              lifecycle: "active",
              revision: SilanRevision.make(1),
              createdAt: "2026-11-25T00:00:20.000Z",
              updatedAt: "2026-11-25T00:00:20.000Z",
            },
            {
              id: msg4Id,
              environmentId: ENV_ID,
              ownerScope: SCOPE_ID,
              conversationId: groupConvId,
              authorPrincipalId: OWNER_ID,
              kind: "user",
              ordinal: 4,
              content: "顺便问一句",
              steering: true,
              lifecycle: "active",
              revision: SilanRevision.make(1),
              createdAt: "2026-11-25T00:00:25.000Z",
              updatedAt: "2026-11-25T00:00:25.000Z",
            },
          ],
        },
      ],
    ]);
    mockState.silanRuns = new Map<string, SilanRunSummary>([
      [
        msg1Id,
        {
          id: run1Id,
          inputMessageId: msg1Id,
          status: "completed",
          failure: null,
          materialNames: [],
        },
      ],
      [
        msg2Id,
        {
          id: run2Id,
          inputMessageId: msg2Id,
          status: "completed",
          failure: null,
          materialNames: [],
          steering: "consumed",
        },
      ],
      [
        msg3Id,
        {
          id: run3Id,
          inputMessageId: msg3Id,
          status: "running",
          failure: null,
          materialNames: [],
        },
      ],
      [
        msg4Id,
        {
          id: run4Id,
          inputMessageId: msg4Id,
          status: "queued",
          failure: null,
          materialNames: [],
          steering: "pending",
        },
      ],
    ]);
    mockState.silanRunTexts = new Map([[run1Id, "你好！也向大家问好。"]]);
    mockState.roster = {
      bots: [],
      categories: [],
      groups: [
        {
          ...makeGroup(),
          title: "不知道",
          conversationId: groupConvId,
          lead: { kind: "silan" },
          members: [],
        },
      ],
      projectGovernance: [],
      spaceGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    };

    await using screen = await render(
      <SidebarProvider>
        <SilanGroupPage groupId={GROUP_ID} search={{ environmentId: ENV_ID }} />
      </SidebarProvider>,
      { router: "/groups/grp-1" },
    );

    const laneText = screen.container.querySelector("[data-silan-grp-lane]")?.textContent ?? "";
    expect(laneText.indexOf("大家好")).toBeGreaterThan(-1);
    expect(laneText.indexOf("你好！也向大家问好。")).toBeGreaterThan(laneText.indexOf("大家好"));
    await expect.element(screen.getByText("Silan will read this next.")).toBeVisible();
    // Only the actively running run3 shows "Thinking…"; queued steering run4 must not duplicate it.
    expect(screen.container.querySelectorAll('[data-testid^="group-silan-run-"]')).toHaveLength(2);
  });

  it("dispatches @Bot in a mountless discussion group without hijacking unrelated repos and surfaces errors inline", async () => {
    await setup(1440, 900);
    mockState.roster = {
      bots: [
        {
          id: BOT_A,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          revision: SilanRevision.make(1),
          name: "Engineer",
          avatar: { seed: "eng" },
          summary: "Discusses ideas.",
          instructions: "",
          source: "ownerCreated",
          tenancy: "permanent",
          spaceId: null,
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
          createdAt: NOW as never,
          updatedAt: NOW as never,
          activity: { state: "idle" },
          memberships: [],
          spaceMemberships: [],
        },
      ],
      categories: [],
      groups: [
        {
          ...makeGroup(),
          title: "Pure Discussion",
          spaceId: null,
          projectId: null,
          lead: { kind: "silan" },
          members: [{ botId: BOT_A, role: "helper" }],
        },
      ],
      projectGovernance: [],
      spaceGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    };

    await using screen = await render(
      <SidebarProvider>
        <SilanGroupPage groupId={GROUP_ID} search={{ environmentId: ENV_ID }} />
      </SidebarProvider>,
      { router: "/groups/grp-1" },
    );

    const composer = screen.container.querySelector(
      "textarea[data-silan-composer-input]",
    ) as HTMLTextAreaElement;
    expect(composer).not.toBeNull();

    // Even though mockState.projects contains PROJ_EREMION, a standalone mountless group must NOT attach projectId.
    await submitComposerText(composer, "@Engineer Let's brainstorm");

    await vi.waitFor(() => {
      const launchCall = mockState.calls.find((c) => c.label === silanBots.launchBotThread.label);
      expect(launchCall).toBeDefined();
      const input = (launchCall?.value as { input?: Record<string, unknown> })?.input;
      expect(input).toMatchObject({
        botId: BOT_A,
        groupId: GROUP_ID,
        roleInTask: "helper",
        initialMessage: "@Engineer Let's brainstorm",
      });
      expect(input?.projectId).toBeUndefined();
      expect(input?.spaceId).toBeUndefined();
      expect(input?.mountId).toBeUndefined();
    });
    const composerLocator = page.elementLocator(composer);
    await expect.element(composerLocator).toBeEnabled();
    await expect.element(composerLocator).toHaveValue("");

    // If launchBotThread fails in a mountless group, show an explicit inline notice in the group lane.
    mockState.calls = [];
    mockState.launchFailure = new SilanBotError({ reason: "launchFailed" });
    await submitComposerText(composer, "@Engineer Retry please");
    await expect.element(screen.getByTestId("group-inline-notice")).toBeVisible();
  });

  it("dispatches @Bot in a 0-mount pure research space group with spaceId and no projectId", async () => {
    await setup(1440, 900);
    mockState.roster = {
      bots: [
        {
          id: BOT_A,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          revision: SilanRevision.make(1),
          name: "Engineer",
          avatar: { seed: "eng" },
          summary: "Discusses research.",
          instructions: "",
          source: "ownerCreated",
          tenancy: "permanent",
          spaceId: null,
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
          createdAt: NOW as never,
          updatedAt: NOW as never,
          activity: { state: "idle" },
          memberships: [],
          spaceMemberships: [],
        },
      ],
      categories: [],
      groups: [
        {
          ...makeGroup(),
          title: "Research Discussion",
          spaceId: SPACE_RESEARCH,
          projectId: null,
          lead: { kind: "silan" },
          members: [{ botId: BOT_A, role: "helper" }],
        },
      ],
      projectGovernance: [],
      spaceGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    };

    await using screen = await render(
      <SidebarProvider>
        <SilanGroupPage groupId={GROUP_ID} search={{ environmentId: ENV_ID }} />
      </SidebarProvider>,
      { router: "/groups/grp-1" },
    );

    const composer = screen.container.querySelector(
      "textarea[data-silan-composer-input]",
    ) as HTMLTextAreaElement;
    await submitComposerText(composer, "@Engineer Compare benchmarks");

    await vi.waitFor(() => {
      const launchCall = mockState.calls.find((c) => c.label === silanBots.launchBotThread.label);
      expect(launchCall).toBeDefined();
      const input = (launchCall?.value as { input?: Record<string, unknown> })?.input;
      expect(input).toMatchObject({
        botId: BOT_A,
        spaceId: SPACE_RESEARCH,
        groupId: GROUP_ID,
        initialMessage: "@Engineer Compare benchmarks",
      });
      expect(input?.projectId).toBeUndefined();
      expect(input?.mountId).toBeUndefined();
    });
  });

  it("opens Bot and Group dialogs from URL search on the current page and clears params on close", async () => {
    await setup();
    const botExtra = SilanBotId.make("bot-extra");
    const botCrossSpaceTemp = SilanBotId.make("bot-cross-space-temp");
    mockState.roster = {
      bots: [
        {
          id: BOT_A,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          revision: SilanRevision.make(1),
          name: "Engineer",
          avatar: { seed: "eng" },
          summary: "Owns migrations.",
          instructions: "",
          source: "ownerCreated",
          tenancy: "permanent",
          spaceId: null,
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
          createdAt: NOW as never,
          updatedAt: NOW as never,
          activity: { state: "idle" },
          memberships: [],
          spaceMemberships: [],
        },
        {
          id: botExtra,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          revision: SilanRevision.make(1),
          name: "Reviewer",
          avatar: { seed: "qa" },
          summary: "Checks diffs.",
          instructions: "",
          source: "ownerCreated",
          tenancy: "permanent",
          spaceId: null,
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
          sortOrder: 1,
          proposal: null,
          createdAt: NOW as never,
          updatedAt: NOW as never,
          activity: { state: "idle" },
          memberships: [],
          spaceMemberships: [],
        },
        {
          id: botCrossSpaceTemp,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          revision: SilanRevision.make(1),
          name: "Other Space Helper",
          avatar: { seed: "ops" },
          summary: "Bound to another space.",
          instructions: "",
          source: "ownerCreated",
          tenancy: "temporary",
          spaceId: SPACE_RESEARCH,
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
          sortOrder: 2,
          proposal: null,
          createdAt: NOW as never,
          updatedAt: NOW as never,
          activity: { state: "idle" },
          memberships: [],
          spaceMemberships: [],
        },
      ],
      categories: [],
      groups: [makeGroup()],
      projectGovernance: [],
      spaceGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    };

    // A09 (Bot): triggering search.dialog="rename" while already mounted on the same Bot opens Rename dialog pre-filled.
    {
      await using botScreen = await render(
        <SidebarProvider>
          <SilanBotPage botId={BOT_A} search={{ environmentId: ENV_ID }} />
        </SidebarProvider>,
        { router: "/bots/bot-a" },
      );
      await botScreen.rerender(
        <SidebarProvider>
          <SilanBotPage botId={BOT_A} search={{ environmentId: ENV_ID, dialog: "rename" }} />
        </SidebarProvider>,
      );
      const renameBotDialog = page.getByRole("dialog", { name: "Rename Bot" });
      await waitForSettledPopup(renameBotDialog);
      await expect
        .element(renameBotDialog.getByRole("textbox", { name: "Name" }))
        .toHaveValue("Engineer");
      await userEvent.click(renameBotDialog.getByRole("button", { name: "Cancel" }));
      await vi.waitFor(() => {
        expect(botScreen.router?.state.location.search).toEqual({ environmentId: ENV_ID });
      });
    }

    // A04 + A09 (Group): search.dialog="rename" and search.dialog="addMember" open dialogs and clear search on close.
    await using groupScreen = await render(
      <SidebarProvider>
        <SilanGroupPage groupId={GROUP_ID} search={{ environmentId: ENV_ID }} />
      </SidebarProvider>,
      { router: "/groups/grp-1" },
    );
    await groupScreen.rerender(
      <SidebarProvider>
        <SilanGroupPage
          groupId={GROUP_ID}
          search={{ environmentId: ENV_ID, panel: "manage", dialog: "rename" }}
        />
      </SidebarProvider>,
    );
    const renameGroupDialog = page.getByTestId("rename-group-dialog");
    await waitForSettledPopup(renameGroupDialog);
    await expect
      .element(renameGroupDialog.getByRole("textbox", { name: "Group name" }))
      .toHaveValue("Release Gate");
    await userEvent.click(renameGroupDialog.getByRole("button", { name: "Cancel" }));
    await vi.waitFor(() => {
      expect(groupScreen.router?.state.location.search).toEqual({ environmentId: ENV_ID });
    });

    await groupScreen.rerender(
      <SidebarProvider>
        <SilanGroupPage
          groupId={GROUP_ID}
          search={{ environmentId: ENV_ID, panel: "manage", dialog: "addMember" }}
        />
      </SidebarProvider>,
    );
    const addMemberDialog = page.getByTestId("add-group-member-dialog");
    await waitForSettledPopup(addMemberDialog);
    await expect.element(addMemberDialog.getByRole("button", { name: /Reviewer/ })).toBeVisible();
    await expect
      .element(addMemberDialog.getByRole("button", { name: /Other Space Helper/ }))
      .not.toBeInTheDocument();
    await userEvent.click(addMemberDialog.getByRole("button", { name: "Cancel" }));
    await vi.waitFor(() => {
      expect(groupScreen.router?.state.location.search).toEqual({ environmentId: ENV_ID });
    });

    // S3: dissolving a Group opened via ?dialog=dissolve navigates to /bots and does not bounce back.
    await groupScreen.rerender(
      <SidebarProvider>
        <SilanGroupPage groupId={GROUP_ID} search={{ environmentId: ENV_ID, dialog: "dissolve" }} />
      </SidebarProvider>,
    );
    const dissolveDialog = page.getByRole("dialog", { name: /Dissolve/ });
    await waitForSettledPopup(dissolveDialog);
    await expect
      .element(dissolveDialog.getByRole("button", { name: "Dissolve Group" }))
      .toBeVisible();
    await userEvent.click(dissolveDialog.getByRole("button", { name: "Dissolve Group" }));
    await vi.waitFor(() => {
      expect(groupScreen.router?.state.location.pathname).toBe("/bots");
    });
  });

  it("opens proposal customization without flow and goes back on cancel when navigated from another route", async () => {
    await setup();
    mockState.roster = {
      bots: [
        {
          id: BOT_A,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          revision: SilanRevision.make(1),
          name: "Migration Helper",
          avatar: { seed: "eng" },
          summary: "Reviews schema migrations.",
          instructions: "Check every migration.",
          source: "silanRecruited",
          tenancy: "permanent",
          spaceId: null,
          originText: null,
          leaveAt: null,
          lifecycle: "proposed",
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
          proposal: {
            rationale: "Drafted from chat",
            suggestedMemberships: [],
          },
          createdAt: NOW as never,
          updatedAt: NOW as never,
          activity: { state: "idle" },
          memberships: [],
          spaceMemberships: [],
        },
      ],
      categories: [],
      groups: [],
      projectGovernance: [],
      spaceGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    };

    await using screen = await render(
      <SidebarProvider>
        <SilanBotsLandingPage search={{ environmentId: ENV_ID, proposalBotId: BOT_A }} />
      </SidebarProvider>,
      { router: "/bots" },
    );

    await waitForSettledPopup(page.getByRole("dialog"));
    await expect.element(page.getByRole("button", { name: "Enable this Bot" })).toBeVisible();
    await expect
      .element(page.getByRole("textbox", { name: "Name" }))
      .toHaveValue("Migration Helper");

    // Simulate arriving at /bots?proposalBotId=... from another route so history.canGoBack() is true.
    using canGoBackSpy = vi.spyOn(screen.router!.history, "canGoBack").mockReturnValue(true);
    using backSpy = vi.spyOn(screen.router!.history, "back").mockImplementation(() => {});
    await userEvent.click(page.getByRole("button", { name: "Cancel" }));
    expect(canGoBackSpy).toHaveBeenCalled();
    expect(backSpy).toHaveBeenCalledTimes(1);
  });

  it("starts a Silan run for Draft with Silan and recovers on failure, completion without proposal, or proposal decision", async () => {
    await setup();
    mockState.roster = {
      bots: [],
      categories: [],
      groups: [],
      projectGovernance: [],
      spaceGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    };

    await using screen = await render(
      <CreateBotDialog
        open
        onOpenChange={() => {}}
        environmentId={ENV_ID}
        categories={[]}
        providerEntries={SAMPLE_PROVIDER_ENTRIES}
        initialTab="silan"
      />,
      { router: "/bots" },
    );

    await waitForSettledPopup(page.getByRole("dialog"));
    const draftInput = page.getByRole("textbox", { name: "What should this Bot handle?" });
    await expect.element(draftInput).toBeVisible();
    await userEvent.fill(draftInput, "Audit every release migration");
    await expect.element(draftInput).toHaveValue("Audit every release migration");
    await userEvent.click(page.getByRole("button", { name: "Draft with Silan" }));

    await vi.waitFor(() => {
      const createCall = mockState.calls.find((c) => c.label === silan.createConversation.label);
      expect(createCall).toBeDefined();
      const input = (createCall?.value as { input?: { initialMessage?: { runRequest?: unknown } } })
        ?.input;
      expect(input?.initialMessage?.runRequest).toEqual({ materials: [] });
    });
    await expect.element(page.getByText("Drafting with Silan…")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Drafting…" })).toBeDisabled();

    const failedRun: SilanRunSummary = {
      id: SilanRunId.make("run-draft-fail"),
      inputMessageId: SilanMessageId.make("msg-draft-1"),
      status: "failed",
      failure: "modelFailed",
      materialNames: [],
    };
    mockState.setSilanRuns(new Map([[failedRun.inputMessageId, failedRun]]));

    await expect.element(page.getByRole("alert")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Draft with Silan" })).toBeEnabled();

    // S4: completed run without a proposal exits drafting and offers a link to that conversation.
    const completedRun: SilanRunSummary = {
      id: SilanRunId.make("run-draft-done"),
      inputMessageId: SilanMessageId.make("msg-draft-2"),
      status: "completed",
      failure: null,
      materialNames: [],
    };
    mockState.setSilanRuns(new Map([[completedRun.inputMessageId, completedRun]]));
    await expect.element(page.getByText("Drafting with Silan…")).not.toBeInTheDocument();
    await expect
      .element(page.getByText("Silan replied without creating a Bot draft."))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Draft with Silan" })).toBeEnabled();
    const viewInChatLink = page.getByRole("link", { name: "View in chat" });
    await expect.element(viewInChatLink).toBeVisible();
    expect(viewInChatLink.element().getAttribute("href")).toContain(
      "conversationId=conv-grp-created",
    );

    // S4: deciding on the produced proposal clears pending draft instead of returning to Drafting.
    const proposedBot: SilanBotRosterEntry = {
      id: BOT_A,
      environmentId: ENV_ID,
      ownerScope: SCOPE_ID,
      revision: SilanRevision.make(1),
      name: "Migration Auditor",
      avatar: { seed: "eng" },
      summary: "Audits schema migrations.",
      instructions: "",
      source: "silanRecruited",
      tenancy: "permanent",
      spaceId: null,
      originText: null,
      leaveAt: null,
      lifecycle: "proposed",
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
      proposal: {
        rationale: "Drafted by Silan",
        sourceConversationId: SilanConversationId.make("conv-grp-created"),
        suggestedMemberships: [],
      },
      createdAt: NOW as never,
      updatedAt: NOW as never,
      activity: { state: "idle" },
      memberships: [],
      spaceMemberships: [],
    };
    mockState.setSilanRuns(new Map());
    mockState.roster = { ...mockState.roster!, bots: [proposedBot] };
    await screen.rerender(
      <CreateBotDialog
        open
        onOpenChange={() => {}}
        environmentId={ENV_ID}
        categories={[]}
        providerEntries={SAMPLE_PROVIDER_ENTRIES}
        initialTab="silan"
      />,
    );
    await expect.element(page.getByTestId(`in-chat-bot-draft-${BOT_A}`)).toBeVisible();

    // Flip lifecycle to active (as after Enable) and verify it does not get stuck in Drafting.
    mockState.roster = {
      ...mockState.roster!,
      bots: [{ ...proposedBot, lifecycle: "active" }],
    };
    await screen.rerender(
      <CreateBotDialog
        open
        onOpenChange={() => {}}
        environmentId={ENV_ID}
        categories={[]}
        providerEntries={SAMPLE_PROVIDER_ENTRIES}
        initialTab="silan"
      />,
    );
    await expect.element(page.getByText("Drafting with Silan…")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Draft with Silan" })).toBeEnabled();
    await expect.element(page.getByRole("link", { name: "View in chat" })).not.toBeInTheDocument();
  });

  it("keeps direct Bot message draft and renders inline error when send fails", async () => {
    await setup();
    mockState.launchFailure = new Error("Connection dropped");
    mockState.roster = {
      bots: [
        {
          id: BOT_A,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          revision: SilanRevision.make(1),
          name: "Engineer",
          avatar: { seed: "eng" },
          summary: "Owns migrations.",
          instructions: "",
          source: "ownerCreated",
          tenancy: "permanent",
          spaceId: null,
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
          createdAt: NOW as never,
          updatedAt: NOW as never,
          activity: { state: "idle" },
          memberships: [],
          spaceMemberships: [],
        },
      ],
      categories: [],
      groups: [],
      projectGovernance: [],
      spaceGovernance: [],
      threadAssignments: [
        {
          threadId: ThreadId.make("thread-direct-1"),
          botId: BOT_A,
          projectId: PROJ_EREMION,
          roleInTask: "lead",
          parentThreadId: null,
          delegationDepth: 0,
          effectiveAccess: "workspaceWrite",
          workId: null,
          groupId: null,
          conversationId: null,
          headline: "Direct chat",
          createdAt: NOW as never,
          updatedAt: NOW as never,
        },
      ],
      pendingDecisions: [],
      sequence: 1,
    };

    await using screen = await render(
      <SidebarProvider>
        <SilanBotPage botId={BOT_A} search={{ environmentId: ENV_ID, tab: "chat" }} />
      </SidebarProvider>,
      { router: "/bots/bot-a" },
    );

    const composer = screen.container.querySelector(
      "textarea[data-silan-composer-input]",
    ) as HTMLTextAreaElement;
    const composerLocator = page.elementLocator(composer);
    await userEvent.fill(composerLocator, "Keep this important draft");
    await expect.element(composerLocator).toHaveValue("Keep this important draft");
    await userEvent.click(screen.getByRole("button", { name: "Send to Bot" }));

    await expect.element(screen.getByRole("alert")).toHaveTextContent("Connection dropped");
    expect(composer.value).toBe("Keep this important draft");
  });

  it("keeps Stop visible while Group is replying with draft text and saves undo snapshot on server merge", async () => {
    await setup();
    const convId = SilanConversationId.make("conv-grp-queue");
    const runId = SilanRunId.make("run-grp-active");
    const msgId = SilanMessageId.make("msg-grp-1");
    mockState.serverQueueEnabled = true;
    mockState.serverQueuedMessages = [
      {
        id: SilanQueuedMessageId.make("q-1"),
        conversationId: convId,
        environmentId: ENV_ID,
        ownerScope: SCOPE_ID,
        authorPrincipalId: OWNER_ID,
        revision: SilanRevision.make(1),
        position: 1 as never,
        content: "@Silan first follow-up",
        materialNames: [],
        createdAt: NOW as never,
        updatedAt: NOW as never,
      },
      {
        id: SilanQueuedMessageId.make("q-2"),
        conversationId: convId,
        environmentId: ENV_ID,
        ownerScope: SCOPE_ID,
        authorPrincipalId: OWNER_ID,
        revision: SilanRevision.make(1),
        position: 2 as never,
        content: "@Silan second follow-up",
        materialNames: [],
        createdAt: NOW as never,
        updatedAt: NOW as never,
      },
    ];
    mockState.silanRuns = new Map([
      [
        msgId,
        {
          id: runId,
          inputMessageId: msgId,
          status: "running",
          failure: null,
          materialNames: [],
        },
      ],
    ]);
    mockState.roster = {
      bots: [
        {
          id: BOT_A,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          revision: SilanRevision.make(1),
          name: "Engineer",
          avatar: { seed: "eng" },
          summary: "Owns migrations.",
          instructions: "",
          source: "ownerCreated",
          tenancy: "permanent",
          spaceId: null,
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
          createdAt: NOW as never,
          updatedAt: NOW as never,
          activity: { state: "idle" },
          memberships: [],
          spaceMemberships: [],
        },
      ],
      categories: [],
      groups: [{ ...makeGroup(), conversationId: convId }],
      projectGovernance: [],
      spaceGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    };

    const scopeKey = `group:${ENV_ID}:${GROUP_ID}`;
    useSilanQueueStore.getState().setMergedUndoSnapshot(scopeKey, null);

    await using screen = await render(
      <SidebarProvider>
        <SilanGroupPage groupId={GROUP_ID} search={{ environmentId: ENV_ID }} />
      </SidebarProvider>,
      { router: "/groups/grp-1" },
    );

    // B09: fake attach button is removed.
    expect(screen.container.querySelector('[aria-label="Attach image or document"]')).toBeNull();

    // B13: typing in the composer while replying still shows a Stop button.
    const composer = screen.container.querySelector(
      "textarea[data-silan-composer-input]",
    ) as HTMLTextAreaElement;
    const composerLocator = page.elementLocator(composer);
    await userEvent.fill(composerLocator, "Correction while running");
    await expect.element(composerLocator).toHaveValue("Correction while running");
    await expect.element(screen.getByRole("button", { name: "Stop" })).toBeVisible();

    // B17: merging server-backed queued messages writes mergedUndoSnapshot.
    useSilanQueueStore.getState().toggleExpanded(scopeKey, true);
    await userEvent.click(screen.getByRole("button", { name: /Merge/i }));
    await vi.waitFor(() => {
      const mergeCall = mockState.calls.find(
        (c) =>
          c.label === silan.mutateQueue.label &&
          (c.value as { input?: { change?: { action?: string } } })?.input?.change?.action ===
            "merge",
      );
      expect(mergeCall).toBeDefined();
      const snapshot = useSilanQueueStore.getState().byScope[scopeKey]?.mergedUndoSnapshot;
      expect(snapshot).toHaveLength(2);
    });
  });

  it("supports inline Bot instruction/rule editing, single overflow menu, human source labels, space links, and 0-mount dispatch guidance", async () => {
    await setup();
    const skillNoteId = SilanWorkObjectId.make("note-bot-skill");
    const botBlockId = SilanNoteBlockId.make("blk-bot");
    const silanBlockId = SilanNoteBlockId.make("blk-silan");
    mockState.skillNoteData = {
      page: {
        id: skillNoteId,
        revision: SilanRevision.make(4),
      },
      blocks: [
        {
          id: botBlockId,
          revision: SilanRevision.make(2),
          data: {
            id: botBlockId,
            kind: "bullet",
            parent_id: null,
            order: 1000,
            content: [{ type: "text", text: "Check schema lockfiles first" }],
            props: {},
          },
          createdBy: { actor: "silan", principalId: OWNER_ID },
          updatedBy: { actor: "silan", principalId: OWNER_ID },
          botAuthorId: BOT_A,
        },
        {
          id: silanBlockId,
          revision: SilanRevision.make(3),
          data: {
            id: silanBlockId,
            kind: "bullet",
            parent_id: null,
            order: 2000,
            content: [{ type: "text", text: "Summarize decisions at the top" }],
            props: {},
          },
          createdBy: { actor: "silan", principalId: OWNER_ID },
          updatedBy: { actor: "silan", principalId: OWNER_ID },
        },
      ],
    };
    mockState.roster = {
      bots: [
        {
          id: BOT_A,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          revision: SilanRevision.make(2),
          name: "Research Bot",
          avatar: { seed: "eng" },
          summary: "Tracks weekly hardware updates.",
          instructions: "Keep summaries concise.",
          source: "ownerCreated",
          tenancy: "permanent",
          spaceId: null,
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
          skillNoteId,
          categoryId: null,
          pinnedAt: null,
          sortOrder: 0,
          proposal: null,
          createdAt: NOW as never,
          updatedAt: NOW as never,
          activity: { state: "idle" },
          memberships: [],
          spaceMemberships: [
            {
              environmentId: ENV_ID,
              ownerScope: SCOPE_ID,
              spaceId: SPACE_RESEARCH,
              botId: BOT_A,
              revision: SilanRevision.make(1),
              role: "member",
              access: "workspaceWrite",
              whoCanAssign: "silanOnly",
              maxHelpers: 2,
              allowedActions: [],
              grantedBy: "user",
              createdAt: NOW as never,
              updatedAt: NOW as never,
            },
          ],
        },
      ],
      categories: [],
      groups: [],
      projectGovernance: [],
      spaceGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    };

    await using screen = await render(
      <SidebarProvider>
        <SilanBotPage botId={BOT_A} search={{ environmentId: ENV_ID, tab: "chat" }} />
      </SidebarProvider>,
      { router: "/bots/bot-a" },
    );

    // I18: only a single `More Bot actions` menu button exists on the page.
    expect(screen.container.querySelectorAll('[aria-label="More Bot actions"]')).toHaveLength(1);

    // I18: joined space chip links to `/spaces/$spaceId` with `environmentId`.
    const spaceChipLink = screen.container.querySelector(
      "a[data-silan-bot-space-chip]",
    ) as HTMLAnchorElement | null;
    expect(spaceChipLink).not.toBeNull();
    expect(spaceChipLink?.getAttribute("href")).toContain(`/spaces/${SPACE_RESEARCH}`);
    expect(spaceChipLink?.getAttribute("href")).toContain(`environmentId=${ENV_ID}`);

    // V11 1-page living note: skill rules and source tags are embedded immediately on default `tab: "chat"`.
    await expect.element(screen.getByText("Learned by the Bot")).toBeVisible();
    await expect.element(screen.getByText("Added by Silan")).toBeVisible();
    expect(screen.container.textContent).not.toContain("gray rule");
    expect(screen.container.textContent).not.toContain("ochre rule");

    // V11 0-mount Bot keeps composer open with lightweight direct-chat guidance instead of confiscating textarea.
    await expect.element(screen.getByTestId("bot-direct-dispatch-guidance")).toBeVisible();
    const zeroMountComposer = screen.container.querySelector(
      "textarea[data-silan-composer-input]",
    ) as HTMLTextAreaElement | null;
    expect(zeroMountComposer).not.toBeNull();
    await submitComposerText(zeroMountComposer!, "Draft the weekly hardware digest");
    await vi.waitFor(() => {
      const ensureDirectCall = mockState.calls.find(
        (c) =>
          c.label === silanBots.mutateBot.label &&
          (c.value as { input?: { change?: { action?: string } } })?.input?.change?.action ===
            "ensureDirectConversation",
      );
      const appendCall = mockState.calls.find((c) => c.label === silan.appendUserMessage.label);
      expect(ensureDirectCall).toBeDefined();
      expect(appendCall?.value).toMatchObject({
        environmentId: ENV_ID,
        input: {
          conversationId: "conv-bot-direct",
          content: "Draft the weekly hardware digest",
        },
      });
    });

    // Deep-linking to `tab: "skills"` continues to render the living note and supports inline edit/delete.
    await screen.rerender(
      <SidebarProvider>
        <SilanBotPage botId={BOT_A} search={{ environmentId: ENV_ID, tab: "skills" }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Learned by the Bot")).toBeVisible();
    await expect.element(screen.getByText("Added by Silan")).toBeVisible();

    // Edit standing instructions in place.
    await userEvent.click(screen.getByRole("button", { name: "Edit standing instructions" }));
    const instructionsArea = screen.getByRole("textbox", { name: "Standing instructions" });
    await userEvent.fill(instructionsArea, "Always cite sources.");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => {
      const updateCall = mockState.calls.find(
        (c) =>
          c.label === silanBots.mutateBot.label &&
          (c.value as { input?: { change?: { action?: string; instructions?: string } } })?.input
            ?.change?.action === "update",
      );
      expect(updateCall?.value).toMatchObject({
        environmentId: ENV_ID,
        input: {
          change: {
            action: "update",
            botId: BOT_A,
            instructions: "Always cite sources.",
          },
        },
      });
    });

    // Delete a skill rule block via silan.notes.mutate.
    const firstBlock = screen.getByTestId(`bot-skill-block-${botBlockId}`);
    await userEvent.click(firstBlock.getByRole("button", { name: "Delete rule" }));
    await vi.waitFor(() => {
      const deleteCall = mockState.calls.find((c) => c.label === silan.notes.mutate.label);
      expect(deleteCall?.value).toMatchObject({
        environmentId: ENV_ID,
        input: {
          mutations: [
            {
              action: "edit",
              objectId: skillNoteId,
              expectedRevision: 4,
              blocks: [{ action: "delete", blockId: botBlockId }],
            },
          ],
        },
      });
    });
  });

  it("shows compact Name + Space row in CreateBotDialog and zero-Bot guidance / required-first order in CreateGroupDialog", async () => {
    await setup();

    // I23: CreateBotDialog exposes compact Name + Space selector by default in template mode.
    {
      await using _botScreen = await render(
        <CreateBotDialog
          open
          onOpenChange={() => {}}
          environmentId={ENV_ID}
          categories={[]}
          providerEntries={SAMPLE_PROVIDER_ENTRIES}
        />,
        { router: "/bots" },
      );
      const quickRow = page.getByTestId("create-bot-quick-row");
      await expect.element(quickRow).toBeVisible();
      await expect.element(quickRow.getByLabelText("Name")).toBeVisible();
      await expect.element(quickRow.getByRole("combobox", { name: "Space" })).toBeVisible();
    }

    // I23: CreateGroupDialog with 0 Bots leads with one-click Create a Bot first.
    {
      await using _zeroBotScreen = await render(
        <CreateGroupDialog open onOpenChange={() => {}} environmentId={ENV_ID} bots={[]} />,
        { router: "/bots" },
      );
      await expect.element(page.getByTestId("create-group-zero-bots")).toBeVisible();
      await expect.element(page.getByRole("button", { name: "Create a Bot first" })).toBeVisible();
      await expect.element(page.getByTestId("create-group-section-goal")).not.toBeInTheDocument();
    }

    // I23: CreateGroupDialog with active Bots orders Goal and Members before optional Group name.
    {
      const activeBot: SilanBotRosterEntry = {
        id: BOT_A,
        environmentId: ENV_ID,
        ownerScope: SCOPE_ID,
        revision: SilanRevision.make(1),
        name: "Engineer",
        avatar: { seed: "eng" },
        summary: "Helps with tasks.",
        instructions: "",
        source: "ownerCreated",
        tenancy: "permanent",
        spaceId: null,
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
        createdAt: NOW as never,
        updatedAt: NOW as never,
        activity: { state: "idle" },
        memberships: [],
        spaceMemberships: [],
      };
      await using _groupScreen = await render(
        <CreateGroupDialog
          open
          onOpenChange={() => {}}
          environmentId={ENV_ID}
          bots={[activeBot]}
        />,
        { router: "/bots" },
      );
      const goalEl = page.getByTestId("create-group-section-goal").element();
      const membersEl = page.getByTestId("create-group-section-members").element();
      const detailsEl = page.getByTestId("create-group-section-details").element();
      expect(
        Boolean(goalEl.compareDocumentPosition(membersEl) & Node.DOCUMENT_POSITION_FOLLOWING),
      ).toBe(true);
      expect(
        Boolean(membersEl.compareDocumentPosition(detailsEl) & Node.DOCUMENT_POSITION_FOLLOWING),
      ).toBe(true);
    }
  });

  it("shows the quiet archived Bots & Groups disclosure on /bots only when archived items exist and restores with undo", async () => {
    await setup();
    mockState.roster = {
      bots: [],
      categories: [],
      groups: [],
      projectGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    };

    {
      await using emptyScreen = await render(
        <ToastProvider>
          <SidebarProvider defaultOpen>
            <SilanBotsLandingPage search={{ environmentId: ENV_ID }} />
          </SidebarProvider>
        </ToastProvider>,
        { router: "/bots" },
      );
      expect(emptyScreen.container.querySelector("[data-silan-archived-companions]")).toBeNull();
    }

    const archivedBot: SilanBotRosterEntry = {
      id: BOT_A,
      environmentId: ENV_ID,
      ownerScope: SCOPE_ID,
      revision: SilanRevision.make(1),
      name: "Release Auditor",
      avatar: { seed: "eng" },
      summary: "Audits releases.",
      instructions: "",
      source: "ownerCreated",
      tenancy: "permanent",
      spaceId: null,
      originText: null,
      leaveAt: null,
      lifecycle: "archived",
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
      createdAt: NOW as never,
      updatedAt: NOW as never,
      activity: { state: "idle" },
      memberships: [],
      spaceMemberships: [],
    };
    const archivedGroup: SilanBotGroup = {
      ...makeGroup(),
      id: GROUP_ID,
      title: "Pricing Sync",
      lifecycle: "archived",
      revision: SilanRevision.make(1),
    };
    mockState.roster = {
      bots: [archivedBot],
      categories: [],
      groups: [archivedGroup],
      projectGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 2,
    };

    await using screen = await render(
      <ToastProvider>
        <SidebarProvider defaultOpen>
          <SilanBotsLandingPage search={{ environmentId: ENV_ID }} />
        </SidebarProvider>
      </ToastProvider>,
      { router: "/bots" },
    );

    const toggle = screen.getByRole("button", { name: /Archived · 1 Bot, 1 Group/ });
    await expect.element(toggle).toBeVisible();
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");

    await userEvent.click(toggle);
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("Release Auditor")).toBeVisible();
    await expect.element(screen.getByText("Pricing Sync")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Restore Release Auditor" }));
    await vi.waitFor(() => {
      expect(mockState.calls).toContainEqual(
        expect.objectContaining({
          label: silanBots.mutateBot.label,
          value: expect.objectContaining({
            input: expect.objectContaining({
              change: expect.objectContaining({
                action: "unarchive",
                botId: BOT_A,
                expectedRevision: SilanRevision.make(1),
              }),
            }),
          }),
        }),
      );
    });

    const restoreToast = page.getByRole("dialog", { name: 'Restored Bot "Release Auditor"' });
    await waitForSettledPopup(restoreToast);
    await userEvent.click(restoreToast.getByRole("button", { name: "Undo" }));
    await expect.element(restoreToast).not.toBeInTheDocument();
    await vi.waitFor(() => {
      expect(mockState.calls).toContainEqual(
        expect.objectContaining({
          label: silanBots.mutateBot.label,
          value: expect.objectContaining({
            input: expect.objectContaining({
              change: expect.objectContaining({
                action: "archive",
                botId: BOT_A,
                expectedRevision: SilanRevision.make(2),
              }),
            }),
          }),
        }),
      );
    });
  });

  it("archives a Group immediately from the Group details card and unarchives on Undo", async () => {
    await setup();
    const bot: SilanBotRosterEntry = {
      id: BOT_A,
      environmentId: ENV_ID,
      ownerScope: SCOPE_ID,
      revision: SilanRevision.make(1),
      name: "Schema Guard",
      avatar: { seed: "eng" },
      summary: "Guards schema changes.",
      instructions: "",
      source: "ownerCreated",
      tenancy: "permanent",
      spaceId: null,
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
      createdAt: NOW as never,
      updatedAt: NOW as never,
      activity: { state: "idle" },
      memberships: [],
      spaceMemberships: [],
    };
    const group = makeGroup();
    mockState.roster = {
      bots: [bot],
      categories: [],
      groups: [group],
      projectGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    };

    await using screen = await render(
      <ToastProvider>
        <SidebarProvider defaultOpen>
          <SilanGroupPage groupId={GROUP_ID} search={{ environmentId: ENV_ID, panel: "manage" }} />
        </SidebarProvider>
      </ToastProvider>,
      { router: `/groups/${GROUP_ID}?panel=manage` },
    );

    const archiveBtn = page.getByRole("button", { name: "Archive Group" });
    await expect.element(archiveBtn).toBeVisible();
    await userEvent.click(archiveBtn);

    await vi.waitFor(() => {
      expect(mockState.calls).toContainEqual(
        expect.objectContaining({
          label: silanBots.mutateBotGroup.label,
          value: expect.objectContaining({
            input: expect.objectContaining({
              change: expect.objectContaining({
                action: "archive",
                groupId: GROUP_ID,
                expectedRevision: group.revision,
              }),
            }),
          }),
        }),
      );
      expect(screen.router?.state.location.pathname).toBe("/bots");
    });

    const archiveToast = page.getByRole("dialog", { name: `Archived Group "${group.title}"` });
    await waitForSettledPopup(archiveToast);
    await userEvent.click(archiveToast.getByRole("button", { name: "Undo" }));
    await expect.element(archiveToast).not.toBeInTheDocument();

    await vi.waitFor(() => {
      expect(mockState.calls).toContainEqual(
        expect.objectContaining({
          label: silanBots.mutateBotGroup.label,
          value: expect.objectContaining({
            input: expect.objectContaining({
              change: expect.objectContaining({
                action: "unarchive",
                groupId: GROUP_ID,
                expectedRevision: SilanRevision.make(2),
              }),
            }),
          }),
        }),
      );
      expect(screen.router?.state.location.pathname).toBe(`/groups/${GROUP_ID}`);
    });
  });

  it("restores withdrawn Group queued text into the composer and cancels server items on mixed merge", async () => {
    await setup();
    const convId = SilanConversationId.make("conv-grp-mixed-queue");
    const runId = SilanRunId.make("run-grp-mixed");
    const msgId = SilanMessageId.make("msg-grp-mixed");
    mockState.serverQueueEnabled = true;
    mockState.serverQueuedMessages = [
      {
        id: SilanQueuedMessageId.make("q-srv-1"),
        conversationId: convId,
        environmentId: ENV_ID,
        ownerScope: SCOPE_ID,
        authorPrincipalId: OWNER_ID,
        revision: SilanRevision.make(1),
        position: 1 as never,
        content: "@Silan check rollout status",
        materialNames: [],
        createdAt: NOW as never,
        updatedAt: NOW as never,
      },
    ];
    mockState.silanRuns = new Map([
      [
        msgId,
        {
          id: runId,
          inputMessageId: msgId,
          status: "running",
          failure: null,
          materialNames: [],
        },
      ],
    ]);
    mockState.roster = {
      bots: [
        {
          id: BOT_A,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          revision: SilanRevision.make(1),
          name: "Engineer",
          avatar: { seed: "eng" },
          summary: "Owns migrations.",
          instructions: "",
          source: "ownerCreated",
          tenancy: "permanent",
          spaceId: null,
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
          createdAt: NOW as never,
          updatedAt: NOW as never,
          activity: { state: "idle" },
          memberships: [],
          spaceMemberships: [],
        },
      ],
      categories: [],
      groups: [{ ...makeGroup(), conversationId: convId }],
      projectGovernance: [],
      spaceGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    };

    const scopeKey = `group:${ENV_ID}:${GROUP_ID}`;
    useSilanQueueStore.getState().replaceItemsFromServer(scopeKey, []);
    useSilanQueueStore.getState().setMergedUndoSnapshot(scopeKey, null);

    await using screen = await render(
      <SidebarProvider>
        <SilanGroupPage groupId={GROUP_ID} search={{ environmentId: ENV_ID }} />
      </SidebarProvider>,
      { router: "/groups/grp-1" },
    );

    // Enqueue a local @Engineer item alongside the server @Silan item.
    useSilanQueueStore.getState().enqueue(scopeKey, {
      id: "local-bot-1",
      content: "@Engineer verify migration script",
      target: {
        kind: "bot",
        label: "@Engineer",
        name: "Engineer",
        botId: BOT_A,
        avatarSeed: "eng",
      },
    });
    useSilanQueueStore.getState().toggleExpanded(scopeKey, true);

    // G4 mixed merge: cancels server item, produces 1 merged local item, preserves undo snapshot across re-sync.
    await userEvent.click(screen.getByRole("button", { name: /Merge/i }));
    await vi.waitFor(() => {
      const cancelCall = mockState.calls.find(
        (c) =>
          c.label === silan.mutateQueue.label &&
          (
            c.value as {
              input?: { change?: { action?: string; queuedMessageId?: string } };
            }
          )?.input?.change?.action === "cancel",
      );
      expect(cancelCall).toBeDefined();
    });
    // Force a re-render while serverQueuedMessages still holds the cancelled id (simulating pre-push sync).
    mockState.serverQueuedMessages = [...mockState.serverQueuedMessages];
    await screen.rerender(
      <SidebarProvider>
        <SilanGroupPage groupId={GROUP_ID} search={{ environmentId: ENV_ID }} />
      </SidebarProvider>,
    );
    await vi.waitFor(() => {
      const state = useSilanQueueStore.getState().byScope[scopeKey];
      expect(state?.items).toHaveLength(1);
      expect(state?.items[0]?.content).toContain("@Silan check rollout status");
      expect(state?.items[0]?.content).toContain("@Engineer verify migration script");
      expect(state?.mergedUndoSnapshot).toHaveLength(2);
    });

    // G4 withdraw: withdrawing restores queued text into the group composer.
    await userEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    const composer = screen.container.querySelector(
      "textarea[data-silan-composer-input]",
    ) as HTMLTextAreaElement;
    await vi.waitFor(() => {
      expect(composer.value).toContain("@Silan check rollout status");
      expect(composer.value).toContain("@Engineer verify migration script");
    });
  });

  it("keeps CreateSpaceDialog open with an inline error when space creation or local mount fails", async () => {
    await setup();
    mockState.roster = {
      bots: [],
      categories: [],
      groups: [],
      projectGovernance: [],
      spaceGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    };
    mockState.mutateSpaceFailure = new Error("Space creation rejected");

    await using _screen = await render(
      <CreateBotDialog
        open
        onOpenChange={() => {}}
        environmentId={ENV_ID}
        categories={[]}
        providerEntries={SAMPLE_PROVIDER_ENTRIES}
        initialTab="template"
      />,
      { router: "/bots" },
    );

    // Open "+ New space…" from the Space selector inside CreateBotDialog.
    await waitForSettledPopup(page.getByRole("dialog"));
    await userEvent.click(page.getByRole("combobox", { name: "Space" }));
    await clickPopupItem(page.getByRole("option", { name: "+ New space…" }));
    const spaceDialog = page.getByRole("dialog", { name: "New space" });
    await waitForSettledPopup(spaceDialog);

    const spaceTitleInput = spaceDialog.getByPlaceholder(
      "e.g. Q4 pricing experiment, Firmware serial protocol…",
    );
    await expect.element(spaceTitleInput).toHaveFocus();
    await userEvent.fill(spaceTitleInput, "Release Space");
    await userEvent.click(spaceDialog.getByRole("button", { name: "Create space" }));

    // G9: mutateSpace failure keeps dialog open and renders inline alert.
    await expect.element(spaceDialog).toBeVisible();
    await expect
      .element(spaceDialog.getByRole("alert"))
      .toHaveTextContent("Space creation rejected");

    // G9: mutateSpaceMount failure on invalid local path also keeps dialog open with mount error.
    mockState.mutateSpaceFailure = null;
    mockState.mutateSpaceMountFailure = new Error("Local path does not exist");
    await userEvent.click(spaceDialog.getByRole("button", { name: "Choose local folder" }));
    const localPathInput = spaceDialog.getByRole("textbox", { name: "Local workspace path" });
    await expect.element(localPathInput).toBeVisible();
    await expect.element(localPathInput).toHaveFocus();
    await userEvent.fill(localPathInput, "/bad/path");
    await userEvent.click(spaceDialog.getByRole("button", { name: "Create space" }));

    await expect.element(spaceDialog).toBeVisible();
    await expect
      .element(spaceDialog.getByRole("alert"))
      .toHaveTextContent("Local path does not exist");
  });

  it("hides sealed Round 1 opinions and lets the owner decide a concluded Group blind review", async () => {
    await setup();
    const buildTestBot = (id: SilanBotId, name: string, seed: string) => ({
      id,
      environmentId: ENV_ID,
      ownerScope: SCOPE_ID,
      revision: SilanRevision.make(1),
      name,
      avatar: { seed },
      summary: `${name} reviewer`,
      instructions: "",
      source: "ownerCreated" as const,
      tenancy: "permanent" as const,
      spaceId: null,
      originText: null,
      leaveAt: null,
      lifecycle: "active" as const,
      holds: [],
      reportsTo: { kind: "silan" as const },
      defaultRunner: {
        kind: "codingCli" as const,
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      },
      budgetPolicy: { maxConsecutiveFailures: 3, dailyCostUsdLimit: 25 },
      skillNoteId: null,
      categoryId: null,
      pinnedAt: null,
      sortOrder: 0,
      proposal: null,
      createdAt: NOW as never,
      updatedAt: NOW as never,
      activity: { state: "idle" as const, headline: "Ready" },
      memberships: [],
      spaceMemberships: [],
    });
    const BOT_B = SilanBotId.make("bot-auditor");
    const botA = buildTestBot(BOT_A, "Architect", "eng");
    const botB = buildTestBot(BOT_B, "Auditor", "qa");
    const initialRoster: SilanGetBotRosterResult = {
      bots: [botA, botB],
      categories: [],
      groups: [
        {
          id: GROUP_ID,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          revision: SilanRevision.make(3),
          title: "Blind Review Room",
          goal: "Evaluate architecture independently",
          spaceId: null,
          projectId: null,
          conversationId: null,
          lead: { kind: "silan" },
          members: [
            { botId: BOT_A, role: "reviewer" },
            { botId: BOT_B, role: "reviewer" },
          ],
          lifecycle: "active",
          activeBlindReview: {
            id: "brv_sealed_ui" as never,
            status: "round1_sealed",
            subject: { summary: "Check cache invalidation strategy", headCommit: "4176507b" },
            moderator: { kind: "silan" },
            seatBotIds: [BOT_A, BOT_B],
            round1: [
              {
                botId: BOT_A,
                status: "submitted",
                sealed: true,
                content: "HIDDEN_SEALED_CONTENT_SHOULD_NOT_RENDER",
                submittedAt: NOW as never,
              },
              {
                botId: BOT_B,
                status: "pending",
                sealed: true,
              },
            ],
            round2: [],
            createdAt: NOW as never,
            updatedAt: NOW as never,
          },
          createdAt: NOW as never,
          updatedAt: NOW as never,
        },
      ],
      projectGovernance: [],
      spaceGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    };
    mockState.roster = initialRoster;

    await using screen = await render(
      <SidebarProvider>
        <SilanGroupPage groupId={GROUP_ID} search={{ environmentId: ENV_ID }} />
      </SidebarProvider>,
      { router: `/groups/${GROUP_ID}` },
    );

    const card = screen.getByTestId("group-blind-review-card");
    await expect.element(card).toBeVisible();
    await expect.element(card).toHaveAttribute("data-status", "round1_sealed");
    await expect.element(screen.getByTestId("blind-review-pipeline-bar")).toBeVisible();
    await expect.element(screen.getByTestId("blind-review-convergence-matrix")).toBeVisible();
    expect(screen.container.textContent).not.toContain("HIDDEN_SEALED_CONTENT_SHOULD_NOT_RENDER");

    // Re-render with concluded synthesis containing an owner strategic decision.
    mockState.roster = {
      ...initialRoster,
      groups: [
        {
          ...initialRoster.groups[0]!,
          revision: SilanRevision.make(5),
          activeBlindReview: {
            id: "brv_concluded_ui" as never,
            status: "concluded",
            subject: { summary: "Check cache invalidation strategy" },
            moderator: { kind: "silan" },
            seatBotIds: [BOT_A, BOT_B],
            round1: [
              {
                botId: BOT_A,
                status: "submitted",
                sealed: false,
                content: "Unsealed Alpha review",
                submittedAt: NOW as never,
              },
              {
                botId: BOT_B,
                status: "submitted",
                sealed: false,
                content: "Unsealed Beta review",
                submittedAt: NOW as never,
              },
            ],
            unsealedAt: NOW as never,
            round2: [
              {
                botId: BOT_A,
                status: "submitted",
                critique: "Beta missed TTL jitter",
                submittedAt: NOW as never,
              },
              {
                botId: BOT_B,
                status: "submitted",
                critique: "Alpha overlooked cold start",
                submittedAt: NOW as never,
              },
            ],
            synthesis: {
              summary: "Add jittered TTL and pick invalidation transport.",
              consensusItems: ["Add jitter to cache TTL"],
              resolvedItems: ["Cold start storm mitigated by singleflight"],
              needsOwnerDecision: {
                summary: "Choose invalidation transport",
                options: [
                  { id: "pubsub", label: "Redis Pub/Sub", rationale: "Lowest latency" },
                  { id: "poll", label: "Versioned polling", rationale: "Simpler ops" },
                ],
              },
              synthesizedAt: NOW as never,
            },
            createdAt: NOW as never,
            updatedAt: NOW as never,
            concludedAt: NOW as never,
          },
        },
      ],
    };

    await screen.rerender(
      <SidebarProvider>
        <SilanGroupPage groupId={GROUP_ID} search={{ environmentId: ENV_ID }} />
      </SidebarProvider>,
    );

    const decisionBox = screen.getByTestId("blind-review-owner-decision");
    await expect.element(decisionBox).toBeVisible();
    const chooseBtns = decisionBox.getByRole("button", { name: "Choose this option" });
    await userEvent.click(chooseBtns.first());

    const decideCall = mockState.calls.find(
      (call) =>
        call.label === silanBots.mutateBotGroup.label &&
        (call.value as { input?: { change?: { action?: string } } })?.input?.change?.action ===
          "decideBlindReviewOwnerChoice",
    );
    expect(decideCall).toBeDefined();
  });

  it("persists CodingCli runner optionDescriptors options in CreateBotDialog and binds Work in StartBlindReviewDialog", async () => {
    await setup();
    const entriesWithReasoning = [
      {
        ...SAMPLE_PROVIDER_ENTRIES[0]!,
        models: [
          {
            slug: "gpt-5.4-codex",
            name: "GPT-5.4 Codex",
            isCustom: false,
            isDefault: true,
            capabilities: {
              optionDescriptors: [
                {
                  id: "reasoningEffort",
                  type: "select" as const,
                  role: "reasoning" as const,
                  label: "Reasoning effort",
                  defaultValue: "medium",
                  options: [
                    { id: "low", label: "Low" },
                    { id: "medium", label: "Medium", isDefault: true },
                    { id: "high", label: "High" },
                    { id: "xhigh", label: "Extra High" },
                  ],
                },
              ],
            },
          },
        ] as never,
      },
    ];

    await using botScreen = await render(
      <CreateBotDialog
        open
        onOpenChange={() => {}}
        environmentId={ENV_ID}
        categories={[]}
        providerEntries={entriesWithReasoning as never}
        initialTab="blank"
        initialSpaceId={SPACE_SILAN}
        onCreated={() => {}}
      />,
      { router: "/bots" },
    );

    await waitForSettledPopup(page.getByRole("dialog"));
    await userEvent.fill(page.getByLabelText("Name"), "Deep Reviewer");
    await userEvent.fill(page.getByLabelText("Specialty"), "Audits concurrency invariants");
    const tierGroup = page.getByRole("radiogroup", { name: "GPT-5.4 Codex thinking tier" });
    await userEvent.click(tierGroup.getByRole("radio", { name: "High" }));
    await userEvent.click(page.getByRole("button", { name: "Create Bot" }));

    await vi.waitFor(() => {
      const createCall = mockState.calls.find((c) => c.label === silanBots.mutateBot.label);
      expect(createCall?.value).toMatchObject({
        environmentId: ENV_ID,
        input: {
          change: {
            action: "create",
            name: "Deep Reviewer",
            defaultRunner: {
              kind: "codingCli",
              instanceId: "codex",
              model: "gpt-5.4-codex",
              options: [{ id: "reasoningEffort", value: "high" }],
            },
          },
        },
      });
    });
    await botScreen[Symbol.asyncDispose]();

    mockState.calls = [];
    const BOT_B = SilanBotId.make("bot-b");
    const makeSeat = (id: SilanBotId, name: string): SilanBotRosterEntry => ({
      id,
      environmentId: ENV_ID,
      ownerScope: SCOPE_ID,
      revision: SilanRevision.make(1),
      name,
      avatar: { seed: "eng" },
      summary: name,
      instructions: "",
      source: "ownerCreated",
      tenancy: "permanent",
      spaceId: SPACE_SILAN,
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
      budgetPolicy: { maxConsecutiveFailures: 3, dailyCostUsdLimit: 25 },
      skillNoteId: null,
      categoryId: null,
      pinnedAt: null,
      sortOrder: 0,
      proposal: null,
      createdAt: NOW as never,
      updatedAt: NOW as never,
      activity: { state: "idle", headline: "Ready" },
      memberships: [],
      spaceMemberships: [],
    });
    const botsById = new Map<SilanBotId, SilanBotRosterEntry>([
      [BOT_A, makeSeat(BOT_A, "Astra")],
      [BOT_B, makeSeat(BOT_B, "Vega")],
    ]);
    const group: SilanBotGroup = {
      id: GROUP_ID,
      environmentId: ENV_ID,
      ownerScope: SCOPE_ID,
      revision: SilanRevision.make(2),
      title: "Kernel Review Group",
      goal: "Audit kernel recovery",
      spaceId: SPACE_SILAN,
      projectId: null,
      conversationId: null,
      lead: { kind: "silan" },
      members: [
        { botId: BOT_A, role: "reviewer" },
        { botId: BOT_B, role: "reviewer" },
      ],
      lifecycle: "active",
      createdAt: NOW as never,
      updatedAt: NOW as never,
    };

    const workId = SilanWorkId.make("00000000000000000000000000000042");
    await using _dialogScreen = await render(
      <StartBlindReviewDialog
        open
        onOpenChange={() => {}}
        environmentId={ENV_ID}
        group={group}
        botsById={botsById}
        availableWorks={[
          {
            id: workId,
            environmentId: ENV_ID,
            principalId: OWNER_ID,
            ownerScope: SCOPE_ID,
            conversationId: SilanConversationId.make("conv-1"),
            spaceId: SPACE_SILAN,
            mountId: MOUNT_EREMION,
            revision: SilanRevision.make(1),
            title: "Coordinator recovery watermark",
            goal: "Filter pending events by active attempt",
            categories: ["write"],
            budget: 1,
            inputs: [],
            executor: { kind: "t3Provider" },
            resource: {
              kind: "projectWorktree",
              projectId: PROJ_EREMION,
              directory: "/workspace/eremion",
              branch: "silan/work/w1-kernel",
              baseCommit: "c23f95d",
            },
            expiresAt: NOW,
            status: "completed",
            delegation: {
              attempt: 1,
              threadId: ThreadId.make("thread-1"),
              sourceRunId: SilanRunId.make("run-1"),
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5.4-codex",
              status: "executed",
              requestedAt: NOW,
              finishedAt: NOW,
              events: [],
              result: {
                status: "verified",
                files: [],
                filesTruncated: false,
                finalMessage: "Done",
                checkpoint: null,
                experience: {
                  experienceId: SilanExperienceId.make("exp-1"),
                  experienceRevision: SilanRevision.make(1),
                },
                gitHandoff: {
                  branch: "silan/work/w1-kernel",
                  baseCommit: "c23f95d",
                  headCommit: "9d4e0b7",
                  collectionStatus: "complete",
                  dirtyWorktree: false,
                  uncommittedCount: 0,
                  aheadCount: 1,
                  diffStat: { filesChanged: 1, insertions: 8, deletions: 2 },
                  changedEntries: [{ path: "Recovery.ts", status: "modified" }],
                  highRiskPaths: [],
                },
              },
            },
          },
        ]}
      />,
      { router: `/groups/${GROUP_ID}` },
    );

    await waitForSettledPopup(page.getByRole("dialog"));
    await userEvent.click(page.getByTestId(`blind-review-work-option-${workId}`));
    await userEvent.click(page.getByRole("button", { name: "Start Round 1 (Sealed)" }));

    await vi.waitFor(() => {
      const startCall = mockState.calls.find(
        (call) =>
          call.label === silanBots.mutateBotGroup.label &&
          (call.value as { input?: { change?: { action?: string } } })?.input?.change?.action ===
            "startBlindReview",
      );
      expect(startCall?.value).toMatchObject({
        environmentId: ENV_ID,
        input: {
          change: {
            action: "startBlindReview",
            groupId: GROUP_ID,
            subject: {
              workId,
              headCommit: "9d4e0b7",
              summary: "Coordinator recovery watermark: Filter pending events by active attempt",
            },
          },
        },
      });
    });
  });
});
