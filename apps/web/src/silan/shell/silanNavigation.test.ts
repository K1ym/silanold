import { EnvironmentId } from "@t3tools/contracts";
import { SilanConversationId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import { describe, expect, it, vi } from "vite-plus/test";

import { resolveAppModalLeaveAction } from "../../components/sidebar/mainAppLocation";
import { useRightPanelStore } from "../../rightPanelStore";
import {
  isSilanNowSilentKind,
  openSilanNote,
  resolveSilanCollapsedHomeAction,
  resolveSilanRailSettingsAction,
  resolveSilanReturnToChatTarget,
  shouldRedirectAfterCompanionArchive,
} from "./silanNavigation";
import { silanEnvironmentSearch, silanHomeSearch, silanSettingsSearch } from "./silanSearch";

const REMOTE_ENV = EnvironmentId.make("env-remote");
const CONV_A = SilanConversationId.make("conv-a");
const CONV_FALLBACK = SilanConversationId.make("conv-fallback");
const NOTE_A = SilanWorkObjectId.make("note-a");

describe("silanNavigation", () => {
  it("preserves explicit environment in Silan and Settings search helpers while keeping local implicit", () => {
    expect(silanEnvironmentSearch(undefined)).toEqual({});
    expect(silanEnvironmentSearch(REMOTE_ENV)).toEqual({ environmentId: REMOTE_ENV });

    expect(silanSettingsSearch(undefined)).toEqual({});
    expect(silanSettingsSearch(REMOTE_ENV)).toEqual({ machine: REMOTE_ENV });

    expect(silanHomeSearch({ explicitEnvironmentId: REMOTE_ENV, conversationId: CONV_A })).toEqual({
      environmentId: REMOTE_ENV,
      conversationId: CONV_A,
    });
  });

  it("resolves return-to-chat target: focuses composer on chat route, else navigates to / with remembered machine and conversation", () => {
    expect(
      resolveSilanReturnToChatTarget({
        onSilanRoute: true,
        explicitEnvironmentId: REMOTE_ENV,
        activeConversationId: CONV_A,
      }),
    ).toEqual({ kind: "focus" });

    expect(
      resolveSilanReturnToChatTarget({
        onSilanRoute: false,
        explicitEnvironmentId: REMOTE_ENV,
        activeConversationId: CONV_A,
        fallbackConversationId: CONV_FALLBACK,
      }),
    ).toEqual({
      kind: "navigate",
      to: "/",
      search: { environmentId: REMOTE_ENV, conversationId: CONV_A },
    });

    expect(
      resolveSilanReturnToChatTarget({
        onSilanRoute: false,
        explicitEnvironmentId: undefined,
        activeConversationId: undefined,
        fallbackConversationId: CONV_FALLBACK,
      }),
    ).toEqual({
      kind: "navigate",
      to: "/",
      search: { conversationId: CONV_FALLBACK },
    });

    expect(
      resolveSilanReturnToChatTarget({
        onSilanRoute: false,
        explicitEnvironmentId: undefined,
        activeConversationId: undefined,
      }),
    ).toEqual({
      kind: "navigate",
      to: "/",
      search: {},
    });
  });

  it("treats idle, routine work, and completed items as silent Now states and only surfaces blockers/offline/reminders", () => {
    expect(isSilanNowSilentKind("idle")).toBe(true);
    expect(isSilanNowSilentKind("work")).toBe(true);
    expect(isSilanNowSilentKind("done")).toBe(true);
    expect(isSilanNowSilentKind("wait")).toBe(false);
    expect(isSilanNowSilentKind("err")).toBe(false);
    expect(isSilanNowSilentKind("off")).toBe(false);
    expect(isSilanNowSilentKind("reminder")).toBe(false);
  });

  it("opens Now popover on collapsed rail when an alert is active on chat route, expands sidebar when silent, else returns to chat", () => {
    expect(resolveSilanCollapsedHomeAction(true)).toBe("popover");
    expect(resolveSilanCollapsedHomeAction(true, true)).toBe("popover");
    expect(resolveSilanCollapsedHomeAction(true, false)).toBe("expandSidebar");
    expect(resolveSilanCollapsedHomeAction(false, true)).toBe("returnToChat");
    expect(resolveSilanCollapsedHomeAction(false, false)).toBe("returnToChat");
  });

  it("closes Settings instead of resetting when clicking the already-active Settings rail icon", () => {
    expect(resolveSilanRailSettingsAction(true)).toBe("close");
    expect(resolveSilanRailSettingsAction(false)).toBe("open");
  });

  it("leaves app modal pages without leaving Settings entries in Back history", () => {
    expect(
      resolveAppModalLeaveAction({
        currentIndex: 2,
        returnIndex: 1,
        initialIndex: 0,
        sameAsReturnTarget: true,
      }),
    ).toEqual({ kind: "goBackThenNavigate", delta: -2 });

    expect(
      resolveAppModalLeaveAction({
        currentIndex: 1,
        returnIndex: 0,
        initialIndex: 0,
        sameAsReturnTarget: true,
      }),
    ).toEqual({ kind: "navigate", replace: true });

    expect(
      resolveAppModalLeaveAction({
        currentIndex: 2,
        returnIndex: 1,
        initialIndex: 0,
        sameAsReturnTarget: false,
      }),
    ).toEqual({ kind: "navigate", replace: true });

    expect(
      resolveAppModalLeaveAction({
        currentIndex: 4,
        returnIndex: 1,
        initialIndex: 0,
        sameAsReturnTarget: false,
      }),
    ).toEqual({ kind: "goBackThenNavigate", delta: -3 });

    expect(
      resolveAppModalLeaveAction({
        currentIndex: 2,
        returnIndex: 0,
        initialIndex: 0,
        sameAsReturnTarget: false,
      }),
    ).toEqual({ kind: "goBackThenNavigate", delta: -2 });

    expect(
      resolveAppModalLeaveAction({
        currentIndex: 0,
        returnIndex: null,
        initialIndex: 0,
        sameAsReturnTarget: false,
      }),
    ).toEqual({ kind: "navigate", replace: true });
  });

  it("opens the notes index on pageId:null by clearing the stored selection, and opens a note otherwise", async () => {
    const navigate = vi.fn().mockResolvedValue(undefined);
    const store = useRightPanelStore.getState();
    store.updateSilanNotesPanel(REMOTE_ENV, { pageId: NOTE_A });

    await openSilanNote(navigate, {
      environmentId: REMOTE_ENV,
      explicitEnvironmentId: REMOTE_ENV,
      pageId: NOTE_A,
    });
    expect(navigate).toHaveBeenCalledWith({
      to: "/notes",
      search: { environmentId: REMOTE_ENV, pageId: NOTE_A },
    });
    expect(useRightPanelStore.getState().silanNotesByEnvironment[REMOTE_ENV]?.pageId).toBe(NOTE_A);

    await openSilanNote(navigate, {
      environmentId: REMOTE_ENV,
      explicitEnvironmentId: undefined,
      pageId: null,
    });
    expect(navigate).toHaveBeenLastCalledWith({ to: "/notes", search: {} });
    expect(useRightPanelStore.getState().silanNotesByEnvironment[REMOTE_ENV]?.pageId).toBeNull();
  });

  it("redirects to /bots only when archiving the currently open bot or group", () => {
    expect(
      shouldRedirectAfterCompanionArchive({
        pathname: "/bots/bot-1",
        archived: { kind: "bot", botId: "bot-1" },
      }),
    ).toBe(true);
    expect(
      shouldRedirectAfterCompanionArchive({
        pathname: "/bots/bot-2",
        archived: { kind: "bot", botId: "bot-1" },
      }),
    ).toBe(false);
    expect(
      shouldRedirectAfterCompanionArchive({
        pathname: "/groups/grp-1",
        archived: { kind: "group", groupId: "grp-1" },
      }),
    ).toBe(true);
    expect(
      shouldRedirectAfterCompanionArchive({
        pathname: "/groups/grp-1",
        archived: { kind: "bot", botId: "grp-1" },
      }),
    ).toBe(false);
    expect(
      shouldRedirectAfterCompanionArchive({
        pathname: "/",
        archived: { kind: "bot", botId: "bot-1" },
      }),
    ).toBe(false);
  });
});
