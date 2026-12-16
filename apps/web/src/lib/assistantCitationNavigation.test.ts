import { EnvironmentId, MessageId, ThreadId, type AssistantCitation } from "@t3tools/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { describe, expect, it } from "vite-plus/test";

import { selectActiveRightPanelSurface, useRightPanelStore } from "../rightPanelStore";
import {
  assistantCitationFromLocation,
  assistantCitationNavigation,
  revealSideChatCitation,
} from "./assistantCitationNavigation";

const citation: AssistantCitation = {
  version: 1,
  environmentId: EnvironmentId.make("environment-one"),
  threadId: ThreadId.make("thread-one"),
  messageId: MessageId.make("assistant-one"),
  text: "first line\n\tsecond line (with a #hash & spaces) 🚀",
  start: 12,
  end: 59,
  prefix: "Before:\n",
  suffix: "\nAfter.",
};

function createCitationRouter(initialEntry = "/silan") {
  const root = createRootRoute();
  const silan = createRoute({ getParentRoute: () => root, path: "/silan" });
  return createRouter({
    routeTree: root.addChildren([silan]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
}

describe("assistant citation navigation", () => {
  it("preserves encoded quote whitespace through router navigation and reload", async () => {
    const router = createCitationRouter();
    await router.navigate(assistantCitationNavigation(citation, null));

    expect(assistantCitationFromLocation(router.state.location.href)).toEqual(citation);
    let href = router.history.location.href;
    for (let reload = 0; reload < 3; reload++) {
      const reloaded = createCitationRouter(href);
      await reloaded.load();
      await reloaded.navigate({ to: "/silan", hash: true, replace: true });
      href = reloaded.history.location.href;
      expect(assistantCitationFromLocation(href)).toEqual(citation);
    }
  });

  it("reactivates an identical citation instead of deduplicating its navigation", async () => {
    const router = createCitationRouter();
    await router.navigate(assistantCitationNavigation(citation, null));
    const previous = router.state.location;
    await router.navigate(assistantCitationNavigation(citation, null));

    expect(router.state.location.href).toBe(previous.href);
    expect(router.state.location.state.assistantCitationActivation).not.toBe(
      previous.state.assistantCitationActivation,
    );
    expect(router.history.length).toBe(3);
    expect(assistantCitationFromLocation(router.state.location.href)).toEqual(citation);
  });

  it("opens a side chat citation as a tab of its parent thread", async () => {
    resetRightPanels();
    const router = createCitationRouter();
    await router.navigate(assistantCitationNavigation(sideChatCitation, sideChatShell));
    await revealOnParent(router);

    expect(assistantCitationFromLocation(router.state.location.href)).toEqual(sideChatCitation);
    expect(
      selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        scopeThreadRef(citation.environmentId, parentThreadId),
      ),
    ).toMatchObject({ kind: "side-chat", threadId: sideChatCitation.threadId });
  });

  it("ignores a reveal for a side chat the location no longer quotes", async () => {
    resetRightPanels();
    const router = createCitationRouter();
    await router.navigate(assistantCitationNavigation(sideChatCitation, sideChatShell));
    await revealOnParent(router, ThreadId.make("side-chat-two"));

    expect(useRightPanelStore.getState().byThreadKey).toEqual({});
  });
});

const parentThreadId = ThreadId.make("thread-parent");
const sideChatCitation = { ...citation, threadId: ThreadId.make("side-chat-one") };
const sideChatShell = {
  lineage: {
    parentThreadId,
    relationshipToParent: "fork" as const,
    rootThreadId: parentThreadId,
    sideChat: true,
  },
};

function resetRightPanels() {
  useRightPanelStore.setState({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} });
}

/** What ChatView does on the parent thread once the side chat shell is known. */
function revealOnParent(
  router: ReturnType<typeof createCitationRouter>,
  sideChatThreadId = sideChatCitation.threadId,
) {
  const { state } = router.state.location;
  return revealSideChatCitation(
    router,
    scopeThreadRef(citation.environmentId, parentThreadId),
    sideChatThreadId,
    parentThreadId,
    state.assistantCitationActivation ?? state.__TSR_key ?? "",
  );
}
