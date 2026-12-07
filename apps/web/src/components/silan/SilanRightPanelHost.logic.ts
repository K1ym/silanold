import type { ProjectId } from "@t3tools/contracts";
import type { SilanSpaceId, SilanSpaceMountId } from "@t3tools/contracts/silan/domain";
import type { SilanMountableProject, SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import type { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";
import { projectScriptCwd } from "@t3tools/shared/projectScripts";

export function shouldCloseSilanRightPaperOnEscape(input: {
  readonly isOpen: boolean;
  readonly isPortrait: boolean;
  readonly key: string;
  readonly defaultPrevented: boolean;
  readonly repeat: boolean;
  readonly isComposing: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly editableFocus: boolean;
  readonly terminalFocus: boolean;
  readonly insideOverlay: boolean;
}): boolean {
  if (!input.isOpen || input.isPortrait) return false;
  if (input.key !== "Escape") return false;
  if (
    input.defaultPrevented ||
    input.repeat ||
    input.isComposing ||
    input.metaKey ||
    input.ctrlKey ||
    input.altKey ||
    input.shiftKey
  ) {
    return false;
  }
  if (input.editableFocus || input.terminalFocus || input.insideOverlay) {
    return false;
  }
  return true;
}

export function canOpenSilanSurfaceFullPage(
  surface: { readonly kind: string } | null | undefined,
): boolean {
  return surface?.kind === "silan-note" || surface?.kind === "silan-chat";
}

export function isWorktreeAutomaticallyReleased(
  work: Pick<SilanWork, "status" | "delegation"> | null | undefined,
): boolean {
  if (!work) return false;
  return work.status === "revoked" || work.delegation?.status === "cancelled";
}

export interface SilanPanelTerminalLocation {
  readonly workspaceRoot: string;
  readonly cwd: string;
  readonly worktreePath: string | null;
  readonly branch: string | null;
  readonly workId: SilanWorkId | null;
  readonly isIsolatedWorktree: boolean;
}

function resolveMountedWorkspaceRootForWork(input: {
  readonly work:
    | Pick<SilanWork, "spaceId" | "mountId" | "projectId" | "resource">
    | null
    | undefined;
  readonly hostProject?: { readonly id: ProjectId; readonly workspaceRoot: string } | null;
  readonly spaces?: ReadonlyArray<Pick<SilanSpaceEntry, "id" | "mounts">> | undefined;
  readonly mountableProjects?:
    | ReadonlyArray<Pick<SilanMountableProject, "projectId" | "workspaceRoot">>
    | undefined;
}): string | null {
  const { work, hostProject, spaces = [], mountableProjects = [] } = input;
  const targetMountId: SilanSpaceMountId | null =
    work?.mountId ??
    (work?.resource.kind === "projectWorktree" ? (work.resource.mountId ?? null) : null);
  const targetSpaceId: SilanSpaceId | null =
    work?.spaceId ??
    (work?.resource.kind === "projectWorktree" ? (work.resource.spaceId ?? null) : null);
  const targetProjectId: ProjectId | null =
    (work?.resource.kind === "projectWorktree" ? work.resource.projectId : null) ??
    work?.projectId ??
    null;

  if (targetMountId !== null) {
    for (const space of spaces) {
      const matched = space.mounts.find(
        (mount) => mount.id === targetMountId && !mount.missing && mount.workspaceRoot !== null,
      );
      if (matched?.workspaceRoot) return matched.workspaceRoot;
    }
  }

  if (targetProjectId !== null) {
    if (hostProject && hostProject.id === targetProjectId) {
      return hostProject.workspaceRoot;
    }
    for (const space of spaces) {
      if (targetSpaceId !== null && space.id !== targetSpaceId) continue;
      const matched = space.mounts.find(
        (mount) =>
          mount.projectId === targetProjectId && !mount.missing && mount.workspaceRoot !== null,
      );
      if (matched?.workspaceRoot) return matched.workspaceRoot;
    }
    const mountable = mountableProjects.find((proj) => proj.projectId === targetProjectId);
    if (mountable?.workspaceRoot) return mountable.workspaceRoot;
  }

  if (targetSpaceId !== null) {
    const space = spaces.find((entry) => entry.id === targetSpaceId);
    const defaultMount =
      space?.mounts.find(
        (mount) => mount.isDefault && !mount.missing && mount.workspaceRoot !== null,
      ) ?? space?.mounts.find((mount) => !mount.missing && mount.workspaceRoot !== null);
    if (defaultMount?.workspaceRoot) return defaultMount.workspaceRoot;
  }

  return hostProject?.workspaceRoot ?? null;
}

export function resolveSilanRightPanelTerminalLocation(input: {
  readonly inspectedWork: SilanWork | null | undefined;
  readonly worktreeReleased?: boolean | undefined;
  readonly hostProject?: { readonly id: ProjectId; readonly workspaceRoot: string } | null;
  readonly spaces?: ReadonlyArray<Pick<SilanSpaceEntry, "id" | "mounts">> | undefined;
  readonly mountableProjects?:
    | ReadonlyArray<Pick<SilanMountableProject, "projectId" | "workspaceRoot">>
    | undefined;
}): SilanPanelTerminalLocation | null {
  const work = input.inspectedWork ?? null;
  const mountRoot = resolveMountedWorkspaceRootForWork({
    work,
    hostProject: input.hostProject ?? null,
    spaces: input.spaces,
    mountableProjects: input.mountableProjects,
  });
  const released = Boolean(input.worktreeReleased) || isWorktreeAutomaticallyReleased(work);

  if (
    work &&
    work.resource.kind === "projectWorktree" &&
    !released &&
    work.resource.directory.trim().length > 0
  ) {
    const worktreePath = work.resource.directory;
    const workspaceRoot = mountRoot ?? worktreePath;
    const cwd = projectScriptCwd({
      project: { cwd: workspaceRoot },
      worktreePath,
    });
    const branch = work.delegation?.result?.gitHandoff?.branch ?? work.resource.branch ?? null;
    return {
      workspaceRoot,
      cwd,
      worktreePath,
      branch,
      workId: work.id,
      isIsolatedWorktree: true,
    };
  }

  if (mountRoot) {
    return {
      workspaceRoot: mountRoot,
      cwd: mountRoot,
      worktreePath: null,
      branch: null,
      workId: work?.id ?? null,
      isIsolatedWorktree: false,
    };
  }

  if (work && work.resource.kind === "sandboxDirectory" && !released) {
    return {
      workspaceRoot: work.resource.directory,
      cwd: work.resource.directory,
      worktreePath: null,
      branch: null,
      workId: work.id,
      isIsolatedWorktree: false,
    };
  }

  return null;
}
