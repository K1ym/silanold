import { EnvironmentId, IsoDateTime, ProjectId } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanSpaceMountId,
} from "@t3tools/contracts/silan/domain";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { SilanWorkId, type SilanWork } from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";

import {
  canOpenSilanSurfaceFullPage,
  resolveSilanRightPanelTerminalLocation,
  shouldCloseSilanRightPaperOnEscape,
} from "./SilanRightPanelHost.logic";

const baseEvent = {
  isOpen: true,
  isPortrait: false,
  key: "Escape",
  defaultPrevented: false,
  repeat: false,
  isComposing: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  editableFocus: false,
  terminalFocus: false,
  insideOverlay: false,
} as const;

describe("SilanRightPanelHost.logic", () => {
  it("closes the wide-screen right paper on plain Escape when focus is not in an editor, terminal, or overlay", () => {
    expect(shouldCloseSilanRightPaperOnEscape(baseEvent)).toBe(true);
  });

  it("ignores Escape when closed, in portrait SidePeek, modified, repeating, composing, or claimed by editor/terminal/overlay", () => {
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, isOpen: false })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, isPortrait: true })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, key: "Enter" })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, defaultPrevented: true })).toBe(
      false,
    );
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, repeat: true })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, isComposing: true })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, metaKey: true })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, ctrlKey: true })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, altKey: true })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, shiftKey: true })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, editableFocus: true })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, terminalFocus: true })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, insideOverlay: true })).toBe(false);
  });

  it("disables full-page raw thread navigation for silan-work and resolves built-in terminal directly to the isolated projectWorktree or fallback mount root", () => {
    expect(canOpenSilanSurfaceFullPage({ kind: "silan-work" })).toBe(false);
    expect(canOpenSilanSurfaceFullPage({ kind: "silan-note" })).toBe(true);
    expect(canOpenSilanSurfaceFullPage({ kind: "silan-chat" })).toBe(true);
    expect(canOpenSilanSurfaceFullPage({ kind: "terminal" })).toBe(false);

    const projectId = ProjectId.make("proj-repo");
    const spaceId = SilanSpaceId.make("a".repeat(32));
    const spaces: ReadonlyArray<SilanSpaceEntry> = [
      {
        id: spaceId,
        environmentId: EnvironmentId.make("env-local"),
        ownerScope: SilanScopeId.make("owner"),
        authorPrincipalId: SilanPrincipalId.make("u-1"),
        revision: SilanRevision.make(1),
        title: "Silan Core",
        goal: "",
        progressSummary: null,
        blocker: null,
        nextStep: null,
        origin: "userStated",
        status: "active",
        adopted: true,
        originConversationId: null,
        source: null,
        createdAt: IsoDateTime.make("2026-12-07T00:00:00.000Z"),
        updatedAt: IsoDateTime.make("2026-12-07T00:00:00.000Z"),
        mounts: [
          {
            id: SilanSpaceMountId.make("c".repeat(32)),
            spaceId,
            environmentId: EnvironmentId.make("env-local"),
            ownerScope: SilanScopeId.make("owner"),
            revision: SilanRevision.make(1),
            kind: "project",
            label: null,
            projectId,
            isDefault: true,
            sortOrder: 0,
            repoTitle: "silan",
            workspaceRoot: "/workspace/silan",
            status: "ready",
            missing: false,
            createdAt: IsoDateTime.make("2026-12-07T00:00:00.000Z"),
            updatedAt: IsoDateTime.make("2026-12-07T00:00:00.000Z"),
          },
        ],
      },
    ];

    const inspectedWork: SilanWork = {
      id: SilanWorkId.make("d".repeat(32)),
      conversationId: SilanConversationId.make("conv-1"),
      environmentId: EnvironmentId.make("env-local"),
      principalId: SilanPrincipalId.make("u-1"),
      ownerScope: SilanScopeId.make("owner"),
      spaceId,
      title: "Fix worktree terminal",
      goal: "Open terminal in worktree",
      categories: ["read", "write"],
      budget: 1,
      inputs: [],
      executor: { kind: "t3Provider" },
      resource: {
        kind: "projectWorktree",
        projectId,
        directory: "/workspace/.t3/worktrees/fix-terminal",
        branch: "silan/fix-terminal",
        baseCommit: "1111111",
      },
      expiresAt: IsoDateTime.make("2026-12-08T00:00:00.000Z"),
      status: "approved",
      revision: SilanRevision.make(1),
    };

    const liveLocation = resolveSilanRightPanelTerminalLocation({
      inspectedWork,
      worktreeReleased: false,
      spaces,
    });
    expect(liveLocation).toEqual({
      cwd: "/workspace/.t3/worktrees/fix-terminal",
      worktreePath: "/workspace/.t3/worktrees/fix-terminal",
      workspaceRoot: "/workspace/silan",
      branch: "silan/fix-terminal",
      workId: inspectedWork.id,
      isIsolatedWorktree: true,
    });

    const releasedLocation = resolveSilanRightPanelTerminalLocation({
      inspectedWork,
      worktreeReleased: true,
      spaces,
    });
    expect(releasedLocation).toEqual({
      cwd: "/workspace/silan",
      worktreePath: null,
      workspaceRoot: "/workspace/silan",
      branch: null,
      workId: inspectedWork.id,
      isIsolatedWorktree: false,
    });
  });
});
