import {
  resolveSilanHeaderState,
  type SilanHeaderFacts,
  type SilanNowState,
} from "@t3tools/client-runtime/state/silan";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { SilanBotDecisionId } from "@t3tools/contracts/silan/bots";
import { SilanConversationId, SilanRevision } from "@t3tools/contracts/silan/domain";
import { SilanWorkId } from "@t3tools/contracts/silan/work";
import { Atom } from "effect/reactivity";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { SidebarProvider } from "../../components/ui/sidebar";
import { waitForSettledPopup } from "../../../test/popup";
import { render } from "../../../test/render";

const commandCalls: Array<{ readonly label: string; readonly payload: unknown }> = [];
const settingsUpdates: Array<Record<string, unknown>> = [];
const dismissedKeys: string[] = [];
let focusComposerCount = 0;

const mockState = {
  environments: [] as Array<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly connection: { readonly phase: string };
  }>,
  environmentId: EnvironmentId.make("env-local") as EnvironmentId | null,
  explicitEnvironmentId: undefined as EnvironmentId | undefined,
  activeConversationId: undefined as SilanConversationId | undefined,
  onSilanRoute: true,
  pathname: "/silan",
  status: "ready" as "ready" | "offline" | "loading",
  waitingCount: 0,
  approveStartStatus: undefined as "queued_to_start" | "started" | "blocked" | undefined,
  silanDelegation: undefined as Record<string, unknown> | undefined,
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
  settingsUpdates.length = 0;
  dismissedKeys.length = 0;
  focusComposerCount = 0;
  const localId = EnvironmentId.make("env-local");
  Object.assign(mockState, {
    environments: [{ environmentId: localId, label: "Local", connection: { phase: "connected" } }],
    environmentId: localId,
    explicitEnvironmentId: undefined,
    activeConversationId: undefined,
    onSilanRoute: true,
    pathname: "/silan",
    status: "ready",
    waitingCount: 0,
    approveStartStatus: undefined,
    silanDelegation: undefined,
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
}

vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: () =>
    ({
      silanDelegation: mockState.silanDelegation,
    }) as never,
  useUpdateEnvironmentSettings: () => (patch: Record<string, unknown>) => {
    settingsUpdates.push(patch);
    if (patch.silanDelegation && typeof patch.silanDelegation === "object") {
      mockState.silanDelegation = {
        ...mockState.silanDelegation,
        ...(patch.silanDelegation as Record<string, unknown>),
      };
    }
  },
}));

vi.mock(import("../../state/session"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useEnvironmentScope: () => true,
  };
});

vi.mock(import("../../state/environments"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useEnvironments: (): ReturnType<typeof actual.useEnvironments> => ({
      isReady: true,
      networkStatus: "online" as never,
      environments: mockState.environments as never,
      presentationById: new Map(),
    }),
  };
});

vi.mock(import("../../state/silan"), () => {
  const trueAtom = Atom.make(true);
  const falseAtom = Atom.make(false);
  const emptyStateAtom = Atom.make({ conversations: [] });
  const makeCmd = (label: string) => ({
    label,
    permissionAtom: () => trueAtom,
  });
  return {
    silan: {
      workCapability: () => trueAtom,
      memoryCapability: () => trueAtom,
      spacesCapability: () => falseAtom,
      stateAtom: () => emptyStateAtom,
      approveWork: makeCmd("silan.approveWork"),
      revokeWork: makeCmd("silan.revokeWork"),
      acceptWork: makeCmd("silan.acceptWork"),
      rejectWork: makeCmd("silan.rejectWork"),
      startWork: makeCmd("silan.startWork"),
      decideBotRequest: makeCmd("silan.decideBotRequest"),
      mutateBot: makeCmd("silan.mutateBot"),
      mutateSpace: makeCmd("silan.mutateSpace"),
      mutateSpaceMount: makeCmd("silan.mutateSpaceMount"),
      setConversationSpace: makeCmd("silan.setConversationSpace"),
      notes: {
        mutate: makeCmd("silan.notes.mutate"),
      },
    } as never,
    silanDrafts: {} as never,
  };
});

vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: ((command: { readonly label: string }) => async (payload: unknown) => {
    commandCalls.push({ label: command.label, payload });
    if (command.label === "silan.approveWork" && mockState.approveStartStatus !== undefined) {
      return {
        _tag: "Success" as const,
        value: { startStatus: mockState.approveStartStatus },
      };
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
    useMinuteNow: () => new Date(2026, 10, 24, 15, 30, 0),
    dismissSilanNowDoneItem: (key: string) => {
      dismissedKeys.push(key);
    },
    focusSilanComposer: () => {
      focusComposerCount += 1;
    },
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
      threads: [],
      offline: mockState.status === "offline",
      projects: [],
      envThreads: [],
      works: [],
      botRoster: null,
      botRosterLoading: false,
      delegatedUnderParentKeys: new Set<string>(),
      waitingCount: mockState.waitingCount,
      headerState: resolveSilanHeaderState(mockState.facts),
      nowState: mockState.nowState,
    }),
  };
});

import { SilanNow } from "./SilanNow";
import { silanAppShell } from "./SilanShell";

describe("SilanNow", () => {
  it("renders non-cobalt paper card when idle and cobalt multi-item card with woodblock avatars when waiting", async () => {
    setup({ nowState: { kind: "idle" } });

    await using screen = await render(
      <SidebarProvider>
        <SilanNow />
      </SidebarProvider>,
      { router: "/silan" },
    );

    const idleSection = screen.getByRole("region", { name: "Now" });
    await expect.element(idleSection).toHaveAttribute("data-silan-now", "idle");
    expect(idleSection.element().querySelector('[data-silan-now-card="paper"]')).not.toBeNull();
    expect(idleSection.element().querySelector('[data-silan-now-card="cobalt"]')).toBeNull();
    expect(
      idleSection
        .element()
        .querySelector('[data-silan-now-flower="idle"] path')
        ?.getAttribute("fill"),
    ).toBe("none");

    await userEvent.click(
      screen.getByRole("button", { name: "Nothing urgent, ready when you are" }),
    );
    expect(focusComposerCount).toBe(1);

    await userEvent.click(screen.getByRole("button", { name: "Autonomy: Usual" }));
    await userEvent.click(page.getByRole("radio", { name: /Ask me more/ }));
    expect(settingsUpdates).toEqual([{ silanDelegation: { approval: "user" } }]);

    const convId = SilanConversationId.make("conv-1");
    const workId = SilanWorkId.make("a".repeat(32));
    setup({
      waitingCount: 2,
      nowState: {
        kind: "wait",
        items: [
          {
            key: "work:1",
            recordedAtMs: 200,
            title: "Clean up desktop packaging",
            actorName: "Lin",
            avatar: { seed: "mod:b03-c03-h00-f05-g05", title: "Lin" },
            fact: { kind: "pendingReason", reason: "approvalMode" },
            primaryAction: {
              kind: "work",
              action: "approve",
              labelKind: "allow",
              conversationId: convId,
              workId,
              expectedRevision: SilanRevision.make(2),
            },
            secondaryAction: {
              kind: "work",
              action: "revoke",
              labelKind: "no",
              conversationId: convId,
              workId,
              expectedRevision: SilanRevision.make(2),
            },
            jumpTarget: { kind: "conversation", conversationId: convId },
          },
          {
            key: "bot-decision:2",
            recordedAtMs: 100,
            title: "Push release tag to origin?",
            actorName: "QA",
            avatar: { seed: "qa", title: "QA" },
            fact: { kind: "botDecisionKind", decisionKind: "command" },
            primaryAction: {
              kind: "botDecision",
              decisionId: SilanBotDecisionId.make("dec-2"),
              decision: "approve",
              labelKind: "allow",
            },
            secondaryAction: {
              kind: "botDecision",
              decisionId: SilanBotDecisionId.make("dec-2"),
              decision: "deny",
              labelKind: "no",
            },
            jumpTarget: { kind: "thread", threadId: ThreadId.make("thread-2") },
          },
        ],
      },
    });

    await screen.rerender(
      <SidebarProvider>
        <SilanNow />
      </SidebarProvider>,
    );

    const waitSection = screen.getByRole("region", { name: "Now" });
    await expect.element(waitSection).toHaveAttribute("data-silan-now", "wait");
    expect(waitSection.element().querySelector('[data-silan-now-card="cobalt"]')).not.toBeNull();
    expect(waitSection.element().querySelector('[data-silan-now-layer="1"]')).not.toBeNull();
    expect(
      waitSection.element().querySelector('[data-silan-avatar-kind="composer"]'),
    ).not.toBeNull();

    // Switch to item 2 via pagination dot and approve the Bot decision.
    await userEvent.click(screen.getByRole("tab", { name: "Item 2 of 2" }));
    await expect.element(screen.getByText("Push release tag to origin?")).toBeVisible();
    expect(waitSection.element().querySelector('[data-silan-avatar-id="qa"]')).not.toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Allow" }));
    await vi.waitFor(() => {
      expect(commandCalls).toHaveLength(1);
      expect(commandCalls[0]?.label).toBe("silan.decideBotRequest");
    });

    setup({
      activeConversationId: convId,
      onSilanRoute: true,
      nowState: {
        kind: "err",
        items: [
          {
            key: "work:err",
            recordedAtMs: 300,
            actorName: "Codex",
            taskTitle: "Run database migration",
            avatar: { seed: "eng", title: "Codex" },
            fact: { kind: "detail", text: "Connection refused on port 5432" },
            jumpTarget: {
              kind: "thread",
              threadId: ThreadId.make("th-err-1"),
              conversationId: convId,
            },
            retryAction: {
              conversationId: convId,
              workId,
              expectedRevision: SilanRevision.make(3),
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5.4",
              options: [{ id: "reasoningEffort", value: "high" }],
            },
          },
        ],
      },
    });

    await screen.rerender(
      <SidebarProvider>
        <SilanNow />
        <div data-silan-card="err">Failed migration anchor</div>
      </SidebarProvider>,
    );

    const errCardAnchor = document.querySelector<HTMLElement>("[data-silan-card='err']")!;
    using scrollSpy = vi.spyOn(errCardAnchor, "scrollIntoView").mockImplementation(() => {});
    await userEvent.click(screen.getByRole("button", { name: "View" }));
    expect(scrollSpy).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await vi.waitFor(() => {
      expect(commandCalls).toHaveLength(1);
      expect(commandCalls[0]?.label).toBe("silan.startWork");
      expect(commandCalls[0]?.payload).toMatchObject({
        input: {
          workId,
          instanceId: "codex",
          model: "gpt-5.4",
          options: [{ id: "reasoningEffort", value: "high" }],
        },
      });
    });
  });

  it("opens floating Now popover from collapsed rail status badge, forwards options, and reflects queued_to_start status", async () => {
    await page.viewport(1280, 800);
    const convId = SilanConversationId.make("conv-pop");
    const workId = SilanWorkId.make("f".repeat(32));
    setup({
      waitingCount: 3,
      approveStartStatus: "queued_to_start",
      facts: {
        period: "afternoon",
        offline: false,
        failedCount: 0,
        waitingCount: 3,
        workingCount: 0,
        selfApprovedTodayCount: 0,
        completedTodayCount: 0,
      },
      nowState: {
        kind: "wait",
        items: [
          {
            key: "work:pop",
            recordedAtMs: 500,
            title: "Approve release changelog",
            actorName: "Doc",
            avatar: { seed: "doc", title: "Doc" },
            fact: { kind: "category", writes: true },
            primaryAction: {
              kind: "work",
              action: "approve",
              labelKind: "allow",
              conversationId: convId,
              workId,
              expectedRevision: SilanRevision.make(1),
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5.4",
              options: [{ id: "reasoningEffort", value: "xhigh" }],
            },
            secondaryAction: null,
            jumpTarget: { kind: "conversation", conversationId: convId },
          },
        ],
      },
    });

    await using screen = await render(
      <SidebarProvider defaultOpen={false}>
        <div className="flex">{silanAppShell.rail}</div>
      </SidebarProvider>,
      { router: "/silan" },
    );

    const railTrigger = screen.getByRole("button", { name: "Silan" });
    expect(railTrigger.element().querySelector("[data-silan-rail-badge]")?.textContent).toBe("3");

    await userEvent.click(railTrigger);
    const nowPopover = page.getByRole("dialog");
    await waitForSettledPopup(nowPopover);
    await expect.element(nowPopover.getByText("Approve release changelog")).toBeVisible();
    await userEvent.click(nowPopover.getByRole("button", { name: "Allow" }));
    await vi.waitFor(() => {
      expect(commandCalls).toHaveLength(1);
      expect(commandCalls[0]?.label).toBe("silan.approveWork");
      expect(commandCalls[0]?.payload).toMatchObject({
        input: {
          workId,
          startImmediately: true,
          instanceId: "codex",
          model: "gpt-5.4",
          options: [{ id: "reasoningEffort", value: "xhigh" }],
        },
      });
    });
    await expect.element(nowPopover.getByText("Approved · Queued to start")).toBeVisible();
  });
});
