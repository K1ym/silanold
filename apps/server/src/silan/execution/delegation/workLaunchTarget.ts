import { CommandId, type ProjectId } from "@t3tools/contracts";
import type { ThreadId } from "@t3tools/contracts";
import type { SilanWork, SilanWorkError } from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";
import type * as Path from "effect/Path";

import type { SilanOwner } from "../../foundation/SilanStore.ts";
import type { SilanSpaces } from "../../foundation/SilanSpaces.ts";
import type * as SilanExecutionPort from "../port/SilanExecutionPort.ts";
import type { SilanExecutionError } from "../port/SilanExecutionPort.ts";
import { fail } from "./workAttemptModel.ts";

/**
 * Which project the Work thread launches into. A `projectWorktree` runs on a
 * worktree of the mount's project. `mountedFolder` and sandbox resources are
 * not launchable: non-Git Work runs through the light runner so every write is
 * snapshot-backed, never a coding CLI editing a live folder off the record.
 */
export const resolveWorkTargetProject = Effect.fn("SilanWorkStart.resolveTargetProject")(
  function* ({
    owner,
    work,
    threadId,
    execution,
    spaces,
    path,
  }: {
    readonly owner: SilanOwner;
    readonly work: SilanWork;
    readonly threadId: ThreadId;
    readonly execution: SilanExecutionPort.SilanExecutionPort["Service"];
    readonly spaces: SilanSpaces["Service"] | undefined;
    readonly path: Path.Path;
  }): Effect.fn.Return<ProjectId, SilanWorkError | SilanExecutionError> {
    const ensureProject =
      execution.available.projects &&
      Object.hasOwn(execution, "ensureExecutionProject") &&
      execution.ensureExecutionProject
        ? execution.ensureExecutionProject
        : undefined;
    const mountCommandId = CommandId.make(`silan-work:mount-project:${threadId}`);

    const resource = work.resource;
    if (resource.kind === "projectWorktree") {
      if (work.spaceId !== undefined && spaces) {
        const resolvedMount = yield* spaces.resolveSpaceMount(owner, {
          spaceId: work.spaceId,
          mountId: work.mountId,
          projectId: resource.projectId,
        });
        if (!resolvedMount.ok) return yield* fail("invalidScope");
        const mount = resolvedMount.mount;
        const mountWorkspaceRoot = mount.workspaceRoot;
        if (mountWorkspaceRoot === null) return yield* fail("invalidScope");
        return ensureProject
          ? yield* ensureProject({
              commandId: mountCommandId,
              projectId: mount.projectId,
              workspaceRoot: mountWorkspaceRoot,
              title: mount.label ?? mount.repoTitle ?? path.basename(mountWorkspaceRoot),
            })
          : mount.projectId;
      }
      const mount = spaces
        ? yield* spaces.findMountByProjectId(owner, resource.projectId)
        : undefined;
      if (mount && !mount.missing && mount.workspaceRoot !== null) {
        return ensureProject
          ? yield* ensureProject({
              commandId: mountCommandId,
              projectId: mount.projectId,
              workspaceRoot: mount.workspaceRoot,
              title: mount.label ?? mount.repoTitle ?? path.basename(mount.workspaceRoot),
            })
          : mount.projectId;
      }
      const projects = yield* execution.listProjects();
      const existingProject = projects.find(
        (project) => project.id === resource.projectId && project.deletedAt === null,
      );
      if (!existingProject) return yield* fail("invalidScope");
      return existingProject.id;
    }
    // No synthetic `silan-work:` project id and no initRepository:
    // plain-directory Work runs through the light runner or is rejected.
    return yield* fail("providerUnavailable");
  },
);
