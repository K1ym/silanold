import "../../index.css";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { SilanBotGroupId } from "@t3tools/contracts/silan/bots";
import {
  type SilanConversation as Conversation,
  SilanConversationId,
  SilanConversationTitle,
  SilanMessageId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  type SilanConversationMessage,
} from "@t3tools/contracts/silan/domain";
import { SilanWorkId, type SilanWork } from "@t3tools/contracts/silan/work";
import { useState } from "react";
import { Link, useLocation } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

vi.mock(import("~/hooks/useThreadActionMenu"), () => ({
  useThreadActionMenu: () => ({ openMenu: () => {}, closeMenu: () => {} }),
}));

import { render } from "../../../test/render";
import { silanTopicPanelRef } from "../../rightPanelStore";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import {
  recordSilanExpandToThread,
  rememberSilanThreadReturnOrigin,
  resetSilanThreadReturnStateForTests,
} from "../../silan/shell/silanThreadReturn";
import { ChatHeader } from "../chat/ChatHeader";
import { SidebarProvider } from "../ui/sidebar";
import { SilanBackToChatButton } from "./SilanBackToChatButton";
import { SilanTimeline } from "./SilanConversation";
import { WorkAskBlock } from "../../silan/chat/thinking/WorkApproval";

const ENV_ID = EnvironmentId.make("env-s10");
const PROJECT_ID = ProjectId.make("proj-s10");
const THREAD_ID = ThreadId.make("thread-s10");
const CONV_ID = SilanConversationId.make("conv-s10");
const GROUP_ID = SilanBotGroupId.make("grp-s10");
const SCOPE_ID = SilanScopeId.make("scope-s10");
const PRINCIPAL_ID = SilanPrincipalId.make("owner-s10");

const sampleConversation: Conversation = {
  id: CONV_ID,
  environmentId: ENV_ID,
  ownerScope: SCOPE_ID,
  createdByPrincipalId: PRINCIPAL_ID,
  lifecycle: "active",
  revision: SilanRevision.make(1),
  title: SilanConversationTitle.make("Release preflight check"),
  messageCount: NonNegativeInt.make(14),
  lastMessageAt: IsoDateTime.make("2026-11-24T12:14:00.000Z"),
  createdAt: IsoDateTime.make("2026-11-24T12:00:00.000Z"),
  updatedAt: IsoDateTime.make("2026-11-24T12:14:00.000Z"),
};

const sampleMessages: ReadonlyArray<SilanConversationMessage> = Array.from(
  { length: 14 },
  (_, index) => {
    const timestamp = IsoDateTime.make(`2026-11-24T12:${String(index).padStart(2, "0")}:00.000Z`);
    return {
      id: SilanMessageId.make(`msg-${index + 1}`),
      environmentId: ENV_ID,
      ownerScope: SCOPE_ID,
      conversationId: CONV_ID,
      authorPrincipalId: PRINCIPAL_ID,
      kind: "user",
      ordinal: PositiveInt.make(index + 1),
      lifecycle: "active",
      revision: SilanRevision.make(1),
      content: `Message ${index + 1}: Check migration step ${index + 1} and verify rollback safety across every connected workspace before promoting the release build.`,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
  },
);

const sampleWork: SilanWork = {
  id: SilanWorkId.make("a".repeat(32)),
  conversationId: CONV_ID,
  environmentId: ENV_ID,
  principalId: PRINCIPAL_ID,
  ownerScope: SCOPE_ID,
  title: "Verify release migration",
  goal: "Run migration checks in an isolated worktree",
  categories: ["read", "write"],
  budget: 2,
  inputs: [],
  executor: { kind: "t3Provider" },
  resource: {
    kind: "projectWorktree",
    projectId: PROJECT_ID,
    directory: "/tmp/silan-release-check",
    branch: "silan/release-check",
    baseCommit: "0e664098ee",
  },
  expiresAt: IsoDateTime.make("2026-11-25T00:00:00.000Z"),
  status: "approved",
  revision: SilanRevision.make(2),
  approval: {
    by: "silan",
    decision: "selfApproved",
    at: IsoDateTime.make("2026-11-24T12:15:00.000Z"),
    parameterHash: "b".repeat(64),
    scope: {
      approval: "silan",
      askBefore: [],
      maxAttempts: 4,
      maxMinutes: 30,
      maxConcurrent: 2,
    },
  },
  delegation: {
    attempt: 1,
    threadId: THREAD_ID,
    sourceRunId: SilanRunId.make("run-s10"),
    instanceId: ProviderInstanceId.make("codex-default"),
    model: TrimmedNonEmptyString.make("gpt-5.4"),
    status: "executed",
    requestedAt: IsoDateTime.make("2026-11-24T12:15:00.000Z"),
    finishedAt: IsoDateTime.make("2026-11-24T12:16:00.000Z"),
    events: [],
  },
};

function setup() {
  resetSilanThreadReturnStateForTests();
}

function ExpandAndReturnHarness({
  delayedAsyncHeight = false,
}: {
  readonly delayedAsyncHeight?: boolean;
}) {
  const location = useLocation();
  const hostRef = silanTopicPanelRef(ENV_ID, CONV_ID);
  const [hydratedFullList, setHydratedFullList] = useState(!delayedAsyncHeight);

  if (location.pathname === `/${ENV_ID}/${THREAD_ID}`) {
    return (
      <header className="flex h-11 w-[760px] items-center border-b px-4">
        <ChatHeader
          activeThreadEnvironmentId={ENV_ID}
          activeThreadId={THREAD_ID}
          activeThreadTitle="Verify release migration"
          isServerThread
          activeProject={null}
          parentThreadLink={null}
          onOpenThread={() => {}}
          rightPanelOpen={false}
          onNewThreadInProject={() => {}}
          leadingAction={<SilanBackToChatButton environmentId={ENV_ID} threadId={THREAD_ID} />}
        />
      </header>
    );
  }

  if (location.pathname.startsWith("/groups/")) {
    return <div data-testid="group-destination">Group view: {location.pathname}</div>;
  }

  const visibleMessages = hydratedFullList ? sampleMessages : sampleMessages.slice(0, 1);

  return (
    <div className="flex h-[340px] w-[760px] flex-col overflow-hidden">
      {delayedAsyncHeight && !hydratedFullList ? (
        <button
          type="button"
          data-testid="hydrate-async-works"
          onClick={() => setHydratedFullList(true)}
        >
          Hydrate async content
        </button>
      ) : null}
      <div className="flex h-[220px] min-h-0 flex-col overflow-hidden">
        <SilanTimeline
          environmentId={ENV_ID}
          explicitEnvironmentId={ENV_ID}
          conversationId={CONV_ID}
          hostRef={hostRef}
          detailsCardMode="popover"
          conversation={sampleConversation}
          conversations={[sampleConversation]}
          messages={visibleMessages}
          notes={[]}
          memories={[]}
          understandingSupported={false}
          noteReference={null}
          onOpenNotes={() => {}}
          onOpenWorkInPanel={() => {}}
          modelConfigured
          canSave={false}
          detailFailure={null}
          detailError={false}
          retry={() => {}}
          onConflict={() => {}}
          onDenied={() => {}}
          pending={false}
          more={null}
        />
      </div>
      <div className="shrink-0 border-t p-2">
        <WorkAskBlock
          environmentId={ENV_ID}
          work={sampleWork}
          askKind="review"
          resultLabel="verified"
          pending={false}
          failure={false}
          onPrimary={() => {}}
          onSecondary={() => {}}
        />
        <Link
          to="/$environmentId/$threadId"
          params={{ environmentId: ENV_ID, threadId: THREAD_ID }}
          onClick={() => {
            recordSilanExpandToThread({
              threadRef: scopeThreadRef(ENV_ID, THREAD_ID),
              origin: {
                kind: "topic",
                explicitEnvironmentId: ENV_ID,
                conversationId: CONV_ID,
              },
              scrollEnvironmentId: ENV_ID,
            });
          }}
        >
          Expand to thread
        </Link>
      </div>
    </div>
  );
}

describe("Silan S10 expand to thread and Back to chat scroll restoration", () => {
  it("expands a Silan task into the T3 thread header and restores conversation scrollTop on Back to chat", async () => {
    setup();
    await page.viewport(1200, 800);
    await using screen = await render(
      <AppAtomRegistryProvider>
        <SidebarProvider>
          <ExpandAndReturnHarness />
        </SidebarProvider>
      </AppAtomRegistryProvider>,
      { router: `/silan?environmentId=${ENV_ID}&conversationId=${CONV_ID}` },
    );

    const getViewport = () =>
      screen.container.querySelector<HTMLElement>(
        `[data-silan-conversation-viewport='${CONV_ID}']`,
      );

    await vi.waitFor(() => {
      const vp = getViewport();
      expect(vp).not.toBeNull();
      expect(vp!.scrollHeight).toBeGreaterThan(vp!.clientHeight + 250);
      expect(vp!.scrollTop).toBeGreaterThan(200);
    });

    const initialViewport = getViewport()!;
    initialViewport.scrollTop = 180;
    initialViewport.dispatchEvent(new Event("scroll", { bubbles: true }));
    expect(initialViewport.scrollTop).toBe(180);

    await userEvent.click(screen.getByText("Expand to thread"));

    await expect.element(screen.getByTestId("silan-back-to-chat")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Thread actions for Verify release migration" }))
      .toBeVisible();
    expect(screen.router?.state.location.pathname).toBe(`/${ENV_ID}/${THREAD_ID}`);
    expect(getViewport()).toBeNull();

    await userEvent.click(screen.getByTestId("silan-back-to-chat"));

    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe("/silan");
      const restored = getViewport();
      expect(restored).not.toBeNull();
      expect(restored!.scrollTop).toBe(180);
    });
    expect(screen.router?.state.location.searchStr).toContain(`conversationId=${CONV_ID}`);
    await expect.element(screen.getByText("Jump to latest")).not.toBeInTheDocument();
  });

  it("preserves saved scrollTop across async content growth on return instead of clamping to bottom", async () => {
    setup();
    await page.viewport(1200, 800);
    await using screen = await render(
      <AppAtomRegistryProvider>
        <SidebarProvider>
          <ExpandAndReturnHarness />
        </SidebarProvider>
      </AppAtomRegistryProvider>,
      { router: `/silan?environmentId=${ENV_ID}&conversationId=${CONV_ID}` },
    );

    const getViewport = () =>
      screen.container.querySelector<HTMLElement>(
        `[data-silan-conversation-viewport='${CONV_ID}']`,
      );

    await vi.waitFor(() => {
      const vp = getViewport();
      expect(vp).not.toBeNull();
      expect(vp!.scrollTop).toBeGreaterThan(200);
    });

    const vp = getViewport()!;
    vp.scrollTop = 210;
    vp.dispatchEvent(new Event("scroll", { bubbles: true }));
    await userEvent.click(screen.getByText("Expand to thread"));
    await expect.element(screen.getByTestId("silan-back-to-chat")).toBeVisible();

    // Re-render with delayedAsyncHeight so returning initially mounts a short non-scrollable viewport
    // (clamping scrollTop to 0), then expands when async content arrives.
    await screen.rerender(
      <AppAtomRegistryProvider>
        <SidebarProvider>
          <ExpandAndReturnHarness key="delayed" delayedAsyncHeight />
        </SidebarProvider>
      </AppAtomRegistryProvider>,
    );

    await userEvent.click(screen.getByTestId("silan-back-to-chat"));
    await expect.element(screen.getByTestId("hydrate-async-works")).toBeVisible();
    await userEvent.click(screen.getByTestId("hydrate-async-works"));

    await vi.waitFor(() => {
      const restored = getViewport();
      expect(restored).not.toBeNull();
      expect(restored!.scrollTop).toBe(210);
    });
  });

  it("returns to a Bot Group route when Back to chat is clicked from a Group-opened thread", async () => {
    setup();
    rememberSilanThreadReturnOrigin(scopeThreadRef(ENV_ID, THREAD_ID), {
      kind: "group",
      explicitEnvironmentId: ENV_ID,
      groupId: GROUP_ID,
    });

    await using screen = await render(
      <AppAtomRegistryProvider>
        <SidebarProvider>
          <ExpandAndReturnHarness />
        </SidebarProvider>
      </AppAtomRegistryProvider>,
      { router: `/${ENV_ID}/${THREAD_ID}` },
    );

    await expect.element(screen.getByTestId("silan-back-to-chat")).toBeVisible();
    await userEvent.click(screen.getByTestId("silan-back-to-chat"));

    await expect.element(screen.getByTestId("group-destination")).toBeVisible();
    expect(screen.router?.state.location.pathname).toBe(`/groups/${GROUP_ID}`);
    expect(screen.router?.state.location.searchStr).toContain(`environmentId=${ENV_ID}`);
  });
});
