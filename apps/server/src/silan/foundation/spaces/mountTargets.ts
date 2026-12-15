import { CommandId, ProjectId, type Project } from "@t3tools/contracts";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import {
  SilanSpaceError,
  type SilanListMountableProjectsInput,
  type SilanListMountableProjectsResult,
  type SilanMountableProject,
} from "@t3tools/contracts/silan/spaces";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as SqlClient from "effect/sql/SqlClient";

import type * as WorkspacePaths from "../../../workspace/WorkspacePaths.ts";
import type { SilanExecutionPort } from "../../execution/port/SilanExecutionPort.ts";
import type { SilanOwner } from "../SilanStore.ts";
import type { SilanSpaceMountStore } from "./mountStore.ts";
import {
  fallbackTitleFromWorkspaceRoot,
  isReservedSilanWorkProject,
  mapBootstrapProjectError,
  scopedOwner,
  type PreparedMountTarget,
} from "./shared.ts";

export function makeSpaceMountTargets(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly execution: SilanExecutionPort["Service"] | undefined;
  readonly workspacePaths: WorkspacePaths.WorkspacePaths["Service"] | undefined;
  readonly fs: FileSystem.FileSystem | undefined;
  readonly pathService: Path.Path | undefined;
  readonly mountStore: SilanSpaceMountStore;
}) {
  const { sql, random, execution, workspacePaths, fs, pathService, mountStore } = deps;

  const listMountableProjects = Effect.fn("SilanSpaces.listMountableProjects")(function* (
    owner: SilanOwner,
    _input: SilanListMountableProjectsInput = {},
  ) {
    if (!execution?.available.projects) {
      return { projects: [] } satisfies SilanListMountableProjectsResult;
    }
    const projectList = yield* execution
      .listProjects()
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Project>));
    const mountRows = yield* sql<{ projectId: ProjectId; spaceId: SilanSpaceId }>`
      SELECT project_id AS projectId, space_id AS spaceId FROM silan_space_mounts
      WHERE ${scopedOwner(sql, owner)} AND kind = 'project'
      ORDER BY created_at ASC, mount_id ASC
    `.pipe(Effect.orDie);
    const spacesByProject = new Map<ProjectId, Array<SilanSpaceId>>();
    for (const row of mountRows) {
      const existing = spacesByProject.get(row.projectId);
      if (existing) {
        if (!existing.includes(row.spaceId)) existing.push(row.spaceId);
      } else {
        spacesByProject.set(row.projectId, [row.spaceId]);
      }
    }
    const items: ReadonlyArray<SilanMountableProject> = projectList
      .filter(
        (project) =>
          project.deletedAt === null &&
          !isReservedSilanWorkProject(project.id, owner.environmentId),
      )
      .map((project) => ({
        projectId: project.id,
        title: project.title,
        workspaceRoot: project.workspaceRoot,
        mountedSpaceIds: spacesByProject.get(project.id) ?? [],
      }));
    const result: SilanListMountableProjectsResult = { projects: items };
    return result;
  });

  const probeGitMetadata = Effect.fn("SilanSpaces.probeGitMetadata")(function* (
    workspaceRoot: string,
  ) {
    if (!execution?.available.gitWorkflow && !execution?.available.gitWorktrees) {
      return { repoRoot: null, currentBranch: null, defaultBranch: null };
    }
    if (Object.hasOwn(execution, "inspectGitDirectory") && execution.inspectGitDirectory) {
      return yield* execution.inspectGitDirectory(workspaceRoot).pipe(
        Effect.orElseSucceed(() => ({
          repoRoot: null,
          currentBranch: null,
          defaultBranch: null,
        })),
      );
    }
    if (!execution.available.gitWorkflow) {
      return { repoRoot: null, currentBranch: null, defaultBranch: null };
    }
    const repoRoot = yield* execution
      .getRepositoryRoot(workspaceRoot)
      .pipe(Effect.orElseSucceed(() => null));
    if (repoRoot === null) {
      return { repoRoot: null, currentBranch: null, defaultBranch: null };
    }
    const currentBranch = yield* execution
      .getCurrentBranch(workspaceRoot)
      .pipe(Effect.orElseSucceed(() => null));
    return { repoRoot, currentBranch, defaultBranch: null };
  });

  const requireExistingProject = Effect.fn("SilanSpaces.requireExistingProject")(function* (
    owner: SilanOwner,
    projectId: ProjectId,
  ) {
    if (isReservedSilanWorkProject(projectId, owner.environmentId)) {
      return yield* new SilanSpaceError({ reason: "reservedProject" });
    }
    const existingMount = yield* mountStore.findMountByProjectId(owner, projectId);
    if (existingMount && !existingMount.missing && existingMount.workspaceRoot !== null) {
      const hasPersistedGit =
        existingMount.repoRoot != null ||
        existingMount.currentBranch != null ||
        existingMount.defaultBranch != null;
      const git = hasPersistedGit
        ? {
            repoRoot: existingMount.repoRoot ?? null,
            currentBranch: existingMount.currentBranch ?? null,
            defaultBranch: existingMount.defaultBranch ?? null,
          }
        : yield* probeGitMetadata(existingMount.workspaceRoot);
      return {
        projectId: existingMount.projectId,
        workspaceRoot: existingMount.workspaceRoot,
        repoTitle:
          existingMount.repoTitle ?? fallbackTitleFromWorkspaceRoot(existingMount.workspaceRoot),
        ...git,
      } satisfies PreparedMountTarget;
    }
    if (!execution?.available.projects) {
      return yield* new SilanSpaceError({ reason: "projectFailed" });
    }
    const projects = yield* execution
      .listProjects()
      .pipe(
        Effect.mapError(
          (err) => new SilanSpaceError({ reason: "projectFailed", detail: err.message }),
        ),
      );
    const found = projects.find(
      (project) => project.id === projectId && project.deletedAt === null,
    );
    if (!found) {
      return yield* new SilanSpaceError({ reason: "projectNotFound" });
    }
    const workspaceRoot = found.workspaceRoot.trim();
    if (workspaceRoot.length === 0) {
      return yield* new SilanSpaceError({
        reason: "invalidWorkspace",
        detail: "Project workspace root is empty.",
      });
    }
    const git = yield* probeGitMetadata(workspaceRoot);
    return {
      projectId: found.id,
      workspaceRoot,
      repoTitle: found.title,
      ...git,
    } satisfies PreparedMountTarget;
  });

  const prepareLocalWorkspaceTarget = Effect.fn("SilanSpaces.prepareLocalWorkspaceTarget")(
    function* (
      owner: SilanOwner,
      input: {
        readonly commandId: CommandId;
        readonly workspaceRoot: string;
        readonly title?: string | undefined;
        readonly createWorkspaceRootIfMissing?: boolean | undefined;
      },
    ) {
      if (input.workspaceRoot.includes("\0")) {
        return yield* new SilanSpaceError({
          reason: "invalidWorkspace",
          detail: "Workspace path contains an invalid character.",
        });
      }
      let normalizedRoot = input.workspaceRoot.trim();
      if (normalizedRoot.length === 0) {
        return yield* new SilanSpaceError({
          reason: "invalidWorkspace",
          detail: "Workspace path cannot be empty.",
        });
      }
      if (workspacePaths) {
        normalizedRoot = yield* workspacePaths
          .normalizeWorkspaceRoot(
            normalizedRoot,
            input.createWorkspaceRootIfMissing === undefined
              ? undefined
              : { createIfMissing: input.createWorkspaceRootIfMissing },
          )
          .pipe(
            Effect.mapError(
              (err) => new SilanSpaceError({ reason: "invalidWorkspace", detail: err.message }),
            ),
          );
      } else if (!execution?.available.projects && fs && pathService) {
        if (!pathService.isAbsolute(normalizedRoot)) {
          return yield* new SilanSpaceError({
            reason: "invalidWorkspace",
            detail: `Workspace root must be an absolute path: ${normalizedRoot}`,
          });
        }
        const resolved = pathService.resolve(normalizedRoot);
        const existing = yield* fs.stat(resolved).pipe(
          Effect.matchEffect({
            onFailure: (cause) =>
              cause.reason._tag === "NotFound"
                ? Effect.succeed(null)
                : Effect.fail(
                    new SilanSpaceError({
                      reason: "invalidWorkspace",
                      detail: `Failed to inspect workspace root: ${resolved}`,
                    }),
                  ),
            onSuccess: Effect.succeed,
          }),
        );
        if (existing === null) {
          if (input.createWorkspaceRootIfMissing === true) {
            yield* fs.makeDirectory(resolved, { recursive: true }).pipe(
              Effect.mapError(
                () =>
                  new SilanSpaceError({
                    reason: "invalidWorkspace",
                    detail: `Failed to create workspace root: ${resolved}`,
                  }),
              ),
            );
          } else {
            return yield* new SilanSpaceError({
              reason: "invalidWorkspace",
              detail: `Workspace root does not exist: ${resolved}`,
            });
          }
        } else if (existing.type !== "Directory") {
          return yield* new SilanSpaceError({
            reason: "invalidWorkspace",
            detail: `Workspace root is not a directory: ${resolved}`,
          });
        }
        normalizedRoot = resolved;
      }

      let projectId: ProjectId;
      let repoTitle = input.title ?? fallbackTitleFromWorkspaceRoot(normalizedRoot);
      let workspaceRoot = normalizedRoot;

      if (execution?.available.projects) {
        const newProjectId = ProjectId.make(yield* random.uuidV4());
        const bootstrapped = yield* execution
          .bootstrapProject({
            commandId: CommandId.make(`silan-space-mount:${input.commandId}`),
            projectId: newProjectId,
            title: repoTitle,
            workspaceRoot: normalizedRoot,
            ...(input.createWorkspaceRootIfMissing === undefined
              ? {}
              : { createWorkspaceRootIfMissing: input.createWorkspaceRootIfMissing }),
          })
          .pipe(
            Effect.map(({ project }) => ({
              projectId: project.id,
              workspaceRoot: project.workspaceRoot,
              repoTitle: project.title,
            })),
            Effect.catchTags({
              // Inline conflict handler shares prepareLocalWorkspaceTarget's enclosing span.
              SilanExecutionProjectConflictError: Effect.fnUntraced(function* (conflict) {
                const existingMount = yield* mountStore.findMountByProjectId(
                  owner,
                  conflict.conflictingProjectId,
                );
                if (
                  existingMount &&
                  !existingMount.missing &&
                  existingMount.workspaceRoot !== null
                ) {
                  return {
                    projectId: existingMount.projectId,
                    workspaceRoot: existingMount.workspaceRoot,
                    repoTitle: existingMount.repoTitle ?? repoTitle,
                  };
                }
                const projects = yield* execution
                  .listProjects()
                  .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Project>));
                const found = projects.find(
                  (project) =>
                    project.id === conflict.conflictingProjectId && project.deletedAt === null,
                );
                return found
                  ? {
                      projectId: found.id,
                      workspaceRoot: found.workspaceRoot,
                      repoTitle: found.title,
                    }
                  : {
                      projectId: conflict.conflictingProjectId,
                      workspaceRoot: normalizedRoot,
                      repoTitle,
                    };
              }),
              SilanExecutionError: (err) => Effect.fail(mapBootstrapProjectError(err)),
            }),
          );
        projectId = bootstrapped.projectId;
        workspaceRoot = bootstrapped.workspaceRoot;
        repoTitle = bootstrapped.repoTitle;
      } else if (workspacePaths || (fs && pathService)) {
        projectId = ProjectId.make(`silan-mount:${yield* random.uuidV4()}`);
      } else {
        return yield* new SilanSpaceError({ reason: "projectFailed" });
      }

      if (isReservedSilanWorkProject(projectId, owner.environmentId)) {
        return yield* new SilanSpaceError({ reason: "reservedProject" });
      }
      const git = yield* probeGitMetadata(workspaceRoot);
      return {
        projectId,
        workspaceRoot,
        repoTitle,
        ...git,
      } satisfies PreparedMountTarget;
    },
  );

  return {
    listMountableProjects,
    probeGitMetadata,
    requireExistingProject,
    prepareLocalWorkspaceTarget,
  };
}

export type SilanSpaceMountTargets = ReturnType<typeof makeSpaceMountTargets>;
