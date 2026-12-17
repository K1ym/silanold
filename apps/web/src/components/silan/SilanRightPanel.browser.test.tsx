import "../../index.css";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import {
  SilanBotGroupId,
  SilanBotId,
  type SilanBotGroup,
  type SilanBotRosterEntry,
} from "@t3tools/contracts/silan/bots";
import {
  SilanConversationId,
  SilanConversationTitle,
  SilanExperienceId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { SilanWorkId, type SilanWork } from "@t3tools/contracts/silan/work";
import { AsyncResult, Atom } from "effect/reactivity";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useStore } from "zustand";

const { commandMockState } = vi.hoisted(() => ({
  commandMockState: {
    intercept: false,
    calls: [] as Array<{ readonly label: string; readonly payload: unknown }>,
    nextOutcome: null as ((label: string, payload: unknown) => unknown) | null,
  },
}));

vi.mock(import("../../state/use-atom-command"), async (original) => {
  const actual = await original();
  return {
    useAtomCommand: ((command: { readonly label?: string }, options?: unknown) => {
      const real = actual.useAtomCommand(command as never, options as never);
      return async (payload: unknown, call?: unknown) => {
        if (!commandMockState.intercept) {
          return real(payload as never, call as never);
        }
        const label =
          typeof options === "string"
            ? options
            : ((options as { readonly label?: string } | undefined)?.label ??
              command?.label ??
              "unknown");
        commandMockState.calls.push({ label, payload });
        const custom = commandMockState.nextOutcome?.(label, payload);
        if (custom !== undefined) {
          return custom;
        }
        return AsyncResult.success({});
      };
    }) as unknown as typeof actual.useAtomCommand,
  };
});

import { render } from "../../../test/render";
import {
  selectThreadPanelOpen,
  selectThreadRightPanelState,
  silanGroupPanelRef,
  silanTopicPanelRef,
  useRightPanelStore,
} from "../../rightPanelStore";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { silan } from "../../state/silan";
import { createChatCanvasStore, resolveChatCanvasModel } from "../chat/canvasStore";
import { ChatCanvas } from "../chat/ChatCanvas";
import { RightPanelTabs } from "../RightPanelTabs";
import { PopoverCreateHandle, PopoverTrigger } from "../ui/popover";
import { SidebarProvider } from "../ui/sidebar";
import { Toggle } from "../ui/toggle";
import { SilanGroupDetailsCard } from "./SilanGroupDetailsCard";
import { SilanRightPanelHost } from "./SilanRightPanelHost";
import { SilanTopicsPopover } from "./SilanTopicsPopover";
import { setSilanWideReviewMode } from "./workbench/workbench.logic";

const ENV_ID = EnvironmentId.make("env-local");
const SCOPE_ID = SilanScopeId.make("owner");
const BOT_A = SilanBotId.make("bot-a");
const GROUP_ID = SilanBotGroupId.make("grp-1");

async function setup(options: { readonly interceptCommands?: boolean } = {}) {
  commandMockState.intercept = options.interceptCommands ?? false;
  commandMockState.calls.length = 0;
  commandMockState.nextOutcome = null;
  useRightPanelStore.setState({
    byThreadKey: {},
    silanNotesByEnvironment: {},
    threadPanelVisibilityByThreadKey: {},
    userActionRevisionByThreadKey: {},
    closeRevisionByThreadKey: {},
  });
  await page.viewport(1400, 900);
}

function makeBot(): SilanBotRosterEntry {
  return {
    id: BOT_A,
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    revision: SilanRevision.make(1),
    name: "Schema Guard" as never,
    summary: "Audits SQLite migrations" as never,
    instructions: "",
    avatar: { seed: "eng" as never },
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
      model: "gpt-5.4" as never,
    },
    budgetPolicy: {
      maxConsecutiveFailures: 3,
    },
    skillNoteId: null,
    categoryId: null,
    pinnedAt: null,
    sortOrder: 0,
    proposal: null,
    activity: {
      state: "idle",
      headline: "Idle",
    },
    memberships: [],
    createdAt: IsoDateTime.make("2026-11-24T00:00:00.000Z"),
    updatedAt: IsoDateTime.make("2026-11-24T00:00:00.000Z"),
  };
}

function makeGroup(): SilanBotGroup {
  return {
    id: GROUP_ID,
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    revision: SilanRevision.make(2),
    title: "Release Gate",
    goal: "Verify migration 118 before cutover",
    projectId: ProjectId.make("proj-1"),
    conversationId: null,
    lead: { kind: "silan" },
    members: [{ botId: BOT_A, role: "helper" }],
    lifecycle: "active",
    createdAt: IsoDateTime.make("2026-11-24T00:00:00.000Z"),
    updatedAt: IsoDateTime.make("2026-11-24T00:00:00.000Z"),
  };
}

function DualModeGroupHarness({ includeTopics = false }: { readonly includeTopics?: boolean }) {
  const hostRef = silanGroupPanelRef(ENV_ID, GROUP_ID);
  const [store] = useState(() => createChatCanvasStore());
  const [handle] = useState(() => PopoverCreateHandle());
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const inlineOpen = useRightPanelStore((state) =>
    selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, hostRef, "inline"),
  );
  const popoverOpen = useRightPanelStore((state) =>
    selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, hostRef, "popover"),
  );
  const mode = useStore(
    store,
    (s) =>
      resolveChatCanvasModel({
        measurements: s.measurements,
        detailsCardMeasurement: s.detailsCardMeasurement,
        threadRef: hostRef,
        preview: null,
        detailsCardInlineOpen: inlineOpen,
      }).detailsCardMode,
  );
  const detailsOpen = mode === "inline" ? inlineOpen : popoverOpen;
  const [topicsOpen, setTopicsOpen] = useState(false);
  const [prevDetailsOpen, setPrevDetailsOpen] = useState(detailsOpen);
  if (prevDetailsOpen !== detailsOpen) {
    setPrevDetailsOpen(detailsOpen);
    if (detailsOpen && topicsOpen) {
      setTopicsOpen(false);
    }
  }
  const groupToggle = (
    <Toggle
      pressed={detailsOpen}
      onClick={() => {
        if (topicsOpen) setTopicsOpen(false);
      }}
      onPressedChange={
        mode === "popover"
          ? undefined
          : () => {
              setTopicsOpen(false);
              useRightPanelStore.getState().toggleThreadPanel(hostRef, "inline");
            }
      }
      aria-label="This Group"
    >
      This Group
    </Toggle>
  );
  return (
    <div className="flex h-[820px] w-full flex-col overflow-hidden">
      <div
        className="flex h-11 shrink-0 items-center justify-end gap-1 border-b px-4"
        ref={anchorRef}
      >
        {mode === "popover" ? <PopoverTrigger handle={handle} render={groupToggle} /> : groupToggle}
        {includeTopics ? (
          <SilanTopicsPopover
            open={topicsOpen}
            onOpenChange={(nextOpen) => {
              setTopicsOpen(nextOpen);
              if (nextOpen) {
                const s = useRightPanelStore.getState();
                s.setThreadPanelOpen(hostRef, "inline", false);
                s.setThreadPanelOpen(hostRef, "popover", false);
              }
            }}
            environmentId={ENV_ID}
            activeConversationId={null}
            conversations={[]}
            pinnedIds={[]}
            onTogglePin={() => {}}
            projectOverrides={new Map()}
            inferredProjectTitle={null}
            projectsById={new Map()}
            hasMore={false}
            loading={false}
            error={false}
            onRetry={() => {}}
            onSelectTopic={() => {}}
            onNewTopic={() => {}}
          />
        ) : null}
      </div>
      <ChatCanvas store={store} threadRef={hostRef} preview={null} composerOverlayElement={null}>
        <div className="flex-1 p-6">Group stream</div>
        <SilanGroupDetailsCard
          hostRef={hostRef}
          anchor={anchorRef}
          handle={handle}
          environmentId={ENV_ID}
          group={makeGroup()}
          bots={[makeBot()]}
          onRequestDissolve={() => {}}
        />
      </ChatCanvas>
    </div>
  );
}

describe("Silan S9 floating details, topics popover, and right-panel tabs", () => {
  it("floats ThreadDetailsCard inline on wide canvas and switches to Popover on narrow viewport", async () => {
    await setup();
    await using _screen = await render(<DualModeGroupHarness includeTopics />, {
      router: "/groups/grp-1",
    });

    await vi.waitFor(() => {
      expect(document.querySelector("[data-thread-details-panel='inline']")).not.toBeNull();
    });
    await expect.element(page.getByText("Verify migration 118 before cutover")).toBeVisible();
    await expect
      .element(page.getByRole("link", { name: /Schema Guard/ }))
      .toHaveAttribute("href", "/bots/bot-a");

    await page.viewport(760, 900);
    await vi.waitFor(() => {
      expect(document.querySelector("[data-thread-details-panel='inline']")).toBeNull();
    });
    const groupTrigger = page.getByRole("button", { name: "This Group" });
    await expect.element(groupTrigger).toHaveAttribute("aria-haspopup", "dialog");

    await userEvent.click(groupTrigger);
    await vi.waitFor(() => {
      expect(document.querySelector("[data-thread-details-panel='popover']")).not.toBeNull();
    });

    // Opening Topics closes the popover details card; opening Details closes Topics.
    await userEvent.click(page.getByTestId("silan-topics-trigger"));
    await expect.element(page.getByTestId("silan-topics-popover")).toBeVisible();
    await vi.waitFor(() => {
      expect(document.querySelector("[data-thread-details-panel='popover']")).toBeNull();
    });

    await page.viewport(1400, 900);
    await userEvent.click(groupTrigger);
    await vi.waitFor(() => {
      expect(document.querySelector("[data-thread-details-panel='inline']")).not.toBeNull();
    });
    await expect.element(page.getByTestId("silan-topics-popover")).not.toBeInTheDocument();

    // Opening Topics on wide canvas also dismisses the inline details card so they never stack.
    await userEvent.click(page.getByTestId("silan-topics-trigger"));
    await expect.element(page.getByTestId("silan-topics-popover")).toBeVisible();
    await vi.waitFor(() => {
      expect(document.querySelector("[data-thread-details-panel='inline']")).toBeNull();
    });
  });

  it("opens Topics popover, filters topics, pins, and selects without pushing layout", async () => {
    await setup();
    const onSelect = vi.fn();
    const onTogglePin = vi.fn();
    const conv1 = {
      id: SilanConversationId.make("conv-1"),
      environmentId: ENV_ID,
      ownerScope: SCOPE_ID,
      createdByPrincipalId: SilanPrincipalId.make("u-1"),
      lifecycle: "active" as const,
      revision: SilanRevision.make(1),
      title: SilanConversationTitle.make("Release preflight check"),
      messageCount: NonNegativeInt.make(2),
      lastMessageAt: IsoDateTime.make("2026-11-24T10:00:00.000Z"),
      createdAt: IsoDateTime.make("2026-11-24T08:00:00.000Z"),
      updatedAt: IsoDateTime.make("2026-11-24T10:00:00.000Z"),
    };
    const conv2 = {
      id: SilanConversationId.make("conv-2"),
      environmentId: ENV_ID,
      ownerScope: SCOPE_ID,
      createdByPrincipalId: SilanPrincipalId.make("u-1"),
      lifecycle: "active" as const,
      revision: SilanRevision.make(1),
      title: SilanConversationTitle.make("SQLite WAL benchmark"),
      messageCount: NonNegativeInt.make(1),
      lastMessageAt: IsoDateTime.make("2026-11-24T09:00:00.000Z"),
      createdAt: IsoDateTime.make("2026-11-24T08:00:00.000Z"),
      updatedAt: IsoDateTime.make("2026-11-24T09:00:00.000Z"),
    };

    await using _screen = await render(
      <div className="p-6">
        <SilanTopicsPopover
          environmentId={ENV_ID}
          activeConversationId={conv1.id}
          conversations={[conv1, conv2]}
          pinnedIds={["conv-2"]}
          onTogglePin={onTogglePin}
          projectOverrides={new Map()}
          inferredProjectTitle="Silan Web"
          projectsById={new Map()}
          hasMore={false}
          loading={false}
          error={false}
          onRetry={() => {}}
          onSelectTopic={onSelect}
          onNewTopic={() => {}}
        />
      </div>,
      { router: "/silan" },
    );

    await userEvent.click(page.getByTestId("silan-topics-trigger"));
    await expect.element(page.getByTestId("silan-topics-popover")).toBeVisible();
    await expect.element(page.getByText("Pinned")).toBeVisible();
    await expect.element(page.getByText("Recent")).toBeVisible();

    await userEvent.type(page.getByPlaceholder("Search topics"), "WAL");
    await expect.element(page.getByText("SQLite WAL benchmark")).toBeVisible();
    await expect.element(page.getByText("Release preflight check")).not.toBeInTheDocument();

    await userEvent.click(page.getByText("SQLite WAL benchmark"));
    expect(onSelect).toHaveBeenCalledWith("conv-2");
  });

  it("renders Silan task and note tabs together in RightPanelTabs", async () => {
    await setup();
    const topicRef = silanTopicPanelRef(ENV_ID, "conv-1");
    useRightPanelStore.getState().openSilanWork(topicRef, {
      workKey: "w-1",
      title: "Audit auth middleware",
      avatarSeed: "eng",
    });
    useRightPanelStore.getState().openSilanNote(topicRef, {
      pageId: SilanWorkObjectId.make("note-1"),
      title: "Release notes v2",
    });

    function TabsHarness() {
      const panelState = useRightPanelStore((s) =>
        selectThreadRightPanelState(s.byThreadKey, topicRef),
      );
      return (
        <div className="flex h-[500px] w-full">
          <RightPanelTabs
            mode="inline"
            open={panelState.isOpen}
            keybindings={[]}
            getShortcutContext={() => ({
              terminalFocus: false,
              terminalOpen: false,
              previewFocus: false,
              previewOpen: false,
              editableFocus: false,
              modelPickerOpen: false,
              isWeb: true,
              isDesktop: false,
            })}
            surfaces={panelState.surfaces}
            environmentId={ENV_ID}
            activeSurfaceId={panelState.activeSurfaceId}
            pendingSurfaceIds={new Set()}
            previewSessions={{}}
            desktopByTabId={{}}
            terminalLabelsById={new Map()}
            onActivate={(surface) =>
              useRightPanelStore.getState().activateSurface(topicRef, surface.id)
            }
            onCloseSurface={(surface) =>
              useRightPanelStore.getState().closeSurface(topicRef, surface.id)
            }
            onCloseOtherSurfaces={() => {}}
            onCloseSurfacesToRight={() => {}}
            onCloseAllSurfaces={() => {}}
            onCopyFilePath={() => {}}
            onAddBrowser={() => {}}
            onAddBrowserInProfile={() => {}}
            onAddTerminal={() => {}}
            onAddDiff={() => {}}
            onAddFiles={() => {}}
            onAddPullRequest={() => {}}
            onAddPullRequests={() => {}}
            onAddDevice={() => {}}
            onAddSilanWork={() => {}}
            onAddSilanNote={() => {}}
            silanWorkAvailable
            silanNoteAvailable
            browserAvailable={false}
            terminalAvailable={false}
            diffAvailable={false}
            filesAvailable={false}
            pullRequestAvailable={false}
            pullRequestsAvailable={false}
            deviceAvailable={false}
          >
            <div>Active: {panelState.activeSurfaceId}</div>
          </RightPanelTabs>
        </div>
      );
    }

    await using _screen = await render(<TabsHarness />, { router: "/silan" });
    await expect.element(page.getByText("Audit auth middleware")).toBeVisible();
    await expect.element(page.getByText("Release notes v2")).toBeVisible();
    await expect.element(page.getByText("Active: silan-note:note-1")).toBeVisible();

    await userEvent.click(page.getByText("Audit auth middleware"));
    await expect.element(page.getByText("Active: silan-work:w-1")).toBeVisible();
  });

  it("renders the 6-stage workbench without raw thread links, toggles Wide Review and <1200px SidePeek, and routes capsule input to steerWork vs requestWorkRework", async () => {
    await setup({ interceptCommands: true });
    const convId = SilanConversationId.make("conv-wb");
    const topicRef = silanTopicPanelRef(ENV_ID, convId);
    setSilanWideReviewMode(topicRef, false);

    const headSha = "2222222222222222222222222222222222222222";
    const baseSha = "1111111111111111111111111111111111111111";
    const workId = SilanWorkId.make("c".repeat(32));

    const makeWorkbenchWork = (status: "running" | "executed"): SilanWork => ({
      id: workId,
      conversationId: convId,
      environmentId: ENV_ID,
      principalId: SilanPrincipalId.make("u-1"),
      ownerScope: SCOPE_ID,
      title: "Harden auth connection pool",
      goal: "Prevent idle socket leak during shutdown",
      categories: ["read", "write"],
      budget: 2,
      inputs: [],
      executor: { kind: "t3Provider" },
      resource: {
        kind: "projectWorktree",
        projectId: ProjectId.make("proj-1"),
        directory: "/workspace/.t3/worktrees/auth-pool",
        branch: "silan/auth-pool",
        baseCommit: baseSha,
      },
      expiresAt: IsoDateTime.make("2026-12-08T00:00:00.000Z"),
      status: "approved",
      revision: SilanRevision.make(status === "running" ? 2 : 3),
      delegation:
        status === "executed"
          ? {
              attempt: 1,
              threadId: ThreadId.make("thread-wb-1"),
              sourceRunId: SilanRunId.make("run-wb-1"),
              instanceId: ProviderInstanceId.make("codex"),
              model: TrimmedNonEmptyString.make("gpt-5.4"),
              status: "executed",
              requestedAt: IsoDateTime.make("2026-12-07T10:00:00.000Z"),
              startedAt: IsoDateTime.make("2026-12-07T10:00:02.000Z"),
              finishedAt: IsoDateTime.make("2026-12-07T10:02:00.000Z"),
              result: {
                status: "executed",
                finalMessage: "Guarded socket teardown.",
                files: [
                  {
                    path: "apps/server/src/auth/pool.ts",
                    sizeBytes: NonNegativeInt.make(420),
                    sha256: "f".repeat(64),
                  },
                ],
                filesTruncated: false,
                checkpoint: null,
                experience: {
                  experienceId: SilanExperienceId.make("e".repeat(32)),
                  experienceRevision: SilanRevision.make(1),
                },
                gitHandoff: {
                  branch: TrimmedNonEmptyString.make("silan/auth-pool"),
                  baseCommit: TrimmedNonEmptyString.make(baseSha),
                  headCommit: TrimmedNonEmptyString.make(headSha),
                  collectionStatus: "complete",
                  dirtyWorktree: false,
                  uncommittedCount: NonNegativeInt.make(0),
                  aheadCount: NonNegativeInt.make(1),
                  diffStat: {
                    filesChanged: NonNegativeInt.make(1),
                    insertions: NonNegativeInt.make(18),
                    deletions: NonNegativeInt.make(4),
                  },
                  changedEntries: [{ path: "apps/server/src/auth/pool.ts", status: "modified" }],
                  highRiskPaths: [],
                },
              },
              events: [],
            }
          : {
              attempt: 1,
              threadId: ThreadId.make("thread-wb-1"),
              sourceRunId: SilanRunId.make("run-wb-1"),
              instanceId: ProviderInstanceId.make("codex"),
              model: TrimmedNonEmptyString.make("gpt-5.4"),
              status: "running",
              requestedAt: IsoDateTime.make("2026-12-07T10:00:00.000Z"),
              startedAt: IsoDateTime.make("2026-12-07T10:00:02.000Z"),
              events: [],
            },
    });

    const runningWork = makeWorkbenchWork("running");
    const settledWork = makeWorkbenchWork("executed");
    const worksAtom = Atom.make(AsyncResult.success({ works: [runningWork] }));
    const trueAtom = Atom.make(true);
    const falseAtom = Atom.make(false);

    commandMockState.nextOutcome = (label) => {
      if (label === "steerWork") {
        return AsyncResult.success({ work: settledWork });
      }
      if (label === "requestWorkRework") {
        return AsyncResult.success({ work: settledWork });
      }
      return undefined;
    };

    using _workSpy = vi.spyOn(silan, "workAtom").mockReturnValue(worksAtom as never);
    using _steerPerm = vi
      .spyOn(silan.steerWork, "permissionAtom")
      .mockReturnValue(trueAtom as never);
    using _reworkPerm = vi
      .spyOn(silan.requestWorkRework, "permissionAtom")
      .mockReturnValue(trueAtom as never);
    using _diffPerm = vi
      .spyOn(silan.readWorkDiff, "permissionAtom")
      .mockReturnValue(falseAtom as never);

    useRightPanelStore.getState().openSilanWork(topicRef, {
      workKey: workId,
      workId,
      conversationId: convId,
      title: runningWork.title,
    });

    await using screen = await render(
      <AppAtomRegistryProvider>
        <SidebarProvider>
          <div data-silan-nested-shell="" className="flex h-[840px] w-full">
            <main className="min-w-0 flex-1">Conversation</main>
            <SilanRightPanelHost
              hostRef={topicRef}
              environmentId={ENV_ID}
              project={{
                id: ProjectId.make("proj-1"),
                title: "Silan",
                workspaceRoot: "/workspace/silan",
              }}
            />
          </div>
        </SidebarProvider>
      </AppAtomRegistryProvider>,
      { router: "/silan" },
    );

    const detailsToggle = page.getByRole("button", { name: /Show detailed steps/i });
    await expect.element(detailsToggle).toBeVisible();
    await expect.element(page.getByTestId("silan-work-pipeline-stepper")).not.toBeInTheDocument();
    await userEvent.click(detailsToggle);
    await expect.element(page.getByTestId("silan-work-pipeline-stepper")).toBeVisible();
    expect(screen.container.querySelector('a[href*="thread-wb-1"]')).toBeNull();
    await expect
      .element(page.getByRole("button", { name: /Expand to thread|Open full page/i }))
      .not.toBeInTheDocument();

    const wideToggle = page.getByTestId("silan-wide-review-toggle");
    await expect.element(wideToggle).toBeVisible();
    await userEvent.click(wideToggle);
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector("[data-silan-right-paper][data-wide-review='true']"),
      ).not.toBeNull();
    });

    // Steer running work through the floating bottom capsule
    await userEvent.type(page.getByTestId("silan-work-composer-input"), "Cap idle sockets at 8");
    await userEvent.click(page.getByTestId("silan-work-composer-send"));
    await vi.waitFor(() => {
      const steerCall = commandMockState.calls.find((c) => c.label === "steerWork");
      expect(steerCall).toMatchObject({
        label: "steerWork",
        payload: {
          environmentId: ENV_ID,
          input: {
            workId,
            text: "Cap idle sockets at 8",
          },
        },
      });
    });

    // Once settled with gitHandoff, capsule submits requestWorkRework carrying expectedHeadCommit
    await userEvent.type(
      page.getByTestId("silan-work-composer-input"),
      "Add shutdown regression test",
    );
    await userEvent.click(page.getByTestId("silan-work-composer-send"));
    await vi.waitFor(() => {
      const reworkCall = commandMockState.calls.find((c) => c.label === "requestWorkRework");
      expect(reworkCall).toMatchObject({
        label: "requestWorkRework",
        payload: {
          environmentId: ENV_ID,
          input: {
            workId,
            expectedHeadCommit: headSha,
            instructions: "Add shutdown regression test",
          },
        },
      });
    });

    // Degrades below 1200px to SidePeek rounded drawer
    await page.viewport(1100, 900);
    await vi.waitFor(() => {
      expect(document.querySelector("[data-silan-side-peek]")).not.toBeNull();
    });
  });
});
