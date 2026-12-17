import type { SilanMountableProject, SilanSpaceMount } from "@t3tools/contracts/silan/spaces";

import { silanFolderDisplayName } from "../shell/silanMachineLabel.logic";
import type { ResolvedSpaceMount } from "./SilanSpaceSections";

/** Names each mount for display; never a raw mount id or the machine's full path. */
export function resolveSilanSpaceMounts(
  mounts: ReadonlyArray<SilanSpaceMount>,
  mountableProjects: ReadonlyArray<SilanMountableProject>,
  fallbackTitle: string,
): ReadonlyArray<ResolvedSpaceMount> {
  const mountableById = new Map(mountableProjects.map((project) => [project.projectId, project]));
  return mounts.map((mount) => {
    const fallbackProject = mountableById.get(mount.projectId);
    const workspaceRoot = mount.workspaceRoot ?? fallbackProject?.workspaceRoot ?? "";
    const title =
      mount.label ??
      mount.repoTitle ??
      fallbackProject?.title ??
      (silanFolderDisplayName(workspaceRoot) || fallbackTitle);
    return { mount, projectId: mount.projectId, title, workspaceRoot };
  });
}
