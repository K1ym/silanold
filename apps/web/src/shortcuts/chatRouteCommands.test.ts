import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";

import * as commandPalette from "../commandPaletteBus";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import * as previewActions from "../components/preview/previewActionBus";
import * as mainAppLocation from "../components/sidebar/mainAppLocation";
import * as threadActions from "../lib/chatThreadActions";
import * as entities from "../state/entities";
import * as session from "../state/session";
import type { Project } from "../types";
import { installChatRouteCommands } from "./chatRouteCommands";
import * as dispatcher from "./dispatcher";

function project(id: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("local"),
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

describe("new thread commands", () => {
  it("never opens T3 draft threads or new-thread-in on Silan routes and routes legacy Mod+N to a new Silan topic", () => {
    using _projects = vi
      .spyOn(entities, "readProjects")
      .mockReturnValue([project("active"), project("idle")]);
    using openPicker = vi.spyOn(commandPalette, "openCommandPalette").mockImplementation(() => {});
    using startLocal = vi.spyOn(threadActions, "startNewThreadFromContext").mockResolvedValue(true);
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    const navigate = vi.fn(async () => {});
    const router = {
      navigate,
      state: {
        matches: [{ routeId: "/_chat/", pathname: "/", params: {} }],
        location: {
          pathname: "/",
          search: { environmentId: "remote-1", conversationId: "conv-1" },
        },
      },
    } as unknown as AnyRouter;
    using stack = new DisposableStack();
    stack.defer(installChatRouteCommands(router));
    const commands = register.mock.calls[0]![0];
    const scopeOptions = register.mock.calls[0]![1];
    expect(scopeOptions?.context?.()).toMatchObject({ silanSurface: true });

    const shiftO = {
      key: "o",
      shiftKey: true,
      altKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent;
    expect(commands["chat.new"]!(shiftO)).toBe(false);
    expect(commands["chat.newLocal"]).toBeUndefined();
    expect(commands["chat.newWithoutProject"]).toBeUndefined();
    expect(openPicker).not.toHaveBeenCalled();
    expect(startLocal).not.toHaveBeenCalled();

    const modN = {
      key: "n",
      shiftKey: false,
      altKey: false,
      repeat: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent;
    commands["chat.new"]!(modN);
    expect(openPicker).not.toHaveBeenCalled();
    expect(startLocal).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith({
      to: "/",
      search: { environmentId: "remote-1" },
    });
  });

  it.each([
    "/",
    "/silan",
    "/notes",
    "/her",
    "/inbox",
    "/spaces/space-1",
    "/bots/bot-1",
    "/groups/group-1",
    "/settings/appearance",
  ])("classifies Silan route %s as silanSurface", (pathname) => {
    using _returnThread = vi
      .spyOn(mainAppLocation, "getAppModalReturnThreadTarget")
      .mockReturnValue(null);
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    const router = {
      navigate: vi.fn(async () => {}),
      state: {
        matches: [{ routeId: "/_chat", pathname, params: {} }],
        location: { pathname, search: {} },
      },
    } as unknown as AnyRouter;
    using stack = new DisposableStack();
    stack.defer(installChatRouteCommands(router));
    expect(register.mock.calls[0]![1]?.context?.()).toMatchObject({ silanSurface: true });
  });
});

describe("preview commands", () => {
  it.each([
    { command: "preview.find", action: "find" },
    { command: "preview.refresh", action: "refresh" },
    { command: "preview.focusUrl", action: "focus-url" },
  ] as const)("$command reaches the right panel on a draft thread", ({ command, action }) => {
    const draftId = DraftId.make("draft-1");
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(
        { environmentId: EnvironmentId.make("local"), projectId: ProjectId.make("active") },
        draftId,
      );
    using stack = new DisposableStack();
    stack.defer(() => useComposerDraftStore.getState().clearDraftThread(draftId));
    using _scope = vi.spyOn(session, "readEnvironmentScope").mockReturnValue(true);
    using dispatch = vi.spyOn(previewActions, "dispatchPreviewAction").mockImplementation(() => {});
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    const router = {
      state: { matches: [{ routeId: "/_chat/draft/$draftId", params: { draftId } }] },
    } as unknown as AnyRouter;
    stack.defer(installChatRouteCommands(router));
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as KeyboardEvent;

    register.mock.calls[0]![0][command]!(event);

    expect(dispatch).toHaveBeenCalledWith(action);
  });
});
