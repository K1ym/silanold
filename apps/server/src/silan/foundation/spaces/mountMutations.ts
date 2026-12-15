import { SilanRevision, SilanSpaceMountId } from "@t3tools/contracts/silan/domain";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import { SilanSpaceError, type SilanMutateSpaceMountInput } from "@t3tools/contracts/silan/spaces";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { SilanOwner, SilanStore } from "../SilanStore.ts";
import type { SilanSpaceMountStore } from "./mountStore.ts";
import type { SilanSpaceMountTargets } from "./mountTargets.ts";
import { mountReceiptCodec, scopedOwner, type MountRow } from "./shared.ts";

export function makeSpaceMountMutations(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly store: SilanStore["Service"];
  readonly mountStore: SilanSpaceMountStore;
  readonly mountTargets: SilanSpaceMountTargets;
}) {
  const { sql, random, store, mountStore, mountTargets } = deps;
  const { mountColumns, listSpaceMounts } = mountStore;
  const { prepareLocalWorkspaceTarget, requireExistingProject } = mountTargets;

  const mutateMount = Effect.fn("SilanSpaces.mutateMount")(function* (
    authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
    input: SilanMutateSpaceMountInput,
  ) {
    const { change, commandId } = input;

    const prepareMountTarget =
      change.action === "createAndAttachProject"
        ? Effect.gen(function* () {
            const owner = yield* authorize;
            const [spaceExists] = yield* sql`
              SELECT 1 FROM silan_spaces
              WHERE ${scopedOwner(sql, owner)} AND space_id = ${change.spaceId}
              LIMIT 1
            `.pipe(Effect.orDie);
            if (!spaceExists) return yield* new SilanSpaceError({ reason: "notFound" });
            return yield* prepareLocalWorkspaceTarget(owner, {
              commandId,
              workspaceRoot: change.workspaceRoot,
              title: change.title,
              createWorkspaceRootIfMissing: change.createWorkspaceRootIfMissing,
            });
          })
        : change.action === "attachProject"
          ? Effect.gen(function* () {
              const owner = yield* authorize;
              return yield* requireExistingProject(owner, change.projectId);
            })
          : change.action === "rebindMount"
            ? Effect.gen(function* () {
                const owner = yield* authorize;
                if (change.workspaceRoot !== undefined) {
                  return yield* prepareLocalWorkspaceTarget(owner, {
                    commandId,
                    workspaceRoot: change.workspaceRoot,
                    title: change.title,
                    createWorkspaceRootIfMissing: change.createWorkspaceRootIfMissing,
                  });
                }
                if (change.projectId !== undefined) {
                  return yield* requireExistingProject(owner, change.projectId);
                }
                return yield* new SilanSpaceError({ reason: "invalidChange" });
              })
            : undefined;

    return yield* store
      .commitBotCommand({
        authorize,
        operation: "mutateSpaceMount",
        commandId,
        fingerprint: [
          change.action,
          change.spaceId,
          "mountId" in change ? (change.mountId ?? null) : null,
          "expectedRevision" in change ? change.expectedRevision : null,
          "projectId" in change ? (change.projectId ?? null) : null,
          "workspaceRoot" in change ? (change.workspaceRoot ?? null) : null,
          "title" in change ? (change.title ?? null) : null,
          "createWorkspaceRootIfMissing" in change
            ? (change.createWorkspaceRootIfMissing ?? null)
            : null,
          "label" in change ? (change.label ?? null) : null,
          "isDefault" in change ? (change.isDefault ?? null) : null,
          "sortOrder" in change ? (change.sortOrder ?? null) : null,
        ],
        codec: mountReceiptCodec,
        revisionOf: (result) => result.mount?.revision ?? SilanRevision.make(1),
        ...(prepareMountTarget === undefined ? {} : { prepare: prepareMountTarget }),
        mutate: Effect.fn("SilanSpaces.applyMountMutation")(
          function* (owner, now, preparedMountTarget) {
            const [spaceExists] = yield* sql`
              SELECT 1 FROM silan_spaces
              WHERE ${scopedOwner(sql, owner)} AND space_id = ${change.spaceId}
              LIMIT 1
            `;
            if (!spaceExists) return yield* new SilanSpaceError({ reason: "notFound" });

            if (change.action === "attachProject" || change.action === "createAndAttachProject") {
              const target = yield* preparedMountTarget;
              if (!target) return yield* new SilanSpaceError({ reason: "projectFailed" });
              const [duplicate] = yield* sql`
                SELECT 1 FROM silan_space_mounts
                WHERE ${scopedOwner(sql, owner)} AND space_id = ${change.spaceId}
                  AND (
                    (kind = 'project' AND project_id = ${target.projectId})
                    OR workspace_root = ${target.workspaceRoot}
                  )
                LIMIT 1
              `;
              if (duplicate) return yield* new SilanSpaceError({ reason: "mountExists" });

              const existingRows = yield* sql<MountRow>`
                SELECT ${mountColumns} FROM silan_space_mounts
                WHERE ${scopedOwner(sql, owner)} AND space_id = ${change.spaceId}
                ORDER BY sort_order ASC, created_at ASC, mount_id ASC
              `;
              const makeDefault =
                change.isDefault === true ||
                (change.isDefault === undefined && existingRows.length === 0);
              if (makeDefault && existingRows.some((row) => row.isDefault === 1)) {
                yield* sql`
                  UPDATE silan_space_mounts
                  SET is_default = 0, revision = revision + 1, updated_at = ${now}
                  WHERE ${scopedOwner(sql, owner)} AND space_id = ${change.spaceId} AND is_default = 1
                `;
              }
              const maxSort = existingRows.reduce((max, row) => Math.max(max, row.sortOrder), 0);
              const mountId = change.mountId ?? SilanSpaceMountId.make(yield* random.uuidV4());
              const sortOrder = change.sortOrder ?? (existingRows.length === 0 ? 10 : maxSort + 10);
              const [inserted] = yield* sql`
                INSERT INTO silan_space_mounts (
                  environment_id, owner_scope, mount_id, space_id, revision, kind,
                  project_id, label, workspace_root, repo_title, repo_root,
                  current_branch, default_branch, needs_relink,
                  is_default, sort_order, created_at, updated_at
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, ${mountId}, ${change.spaceId},
                  1, 'project', ${target.projectId}, ${change.label ?? null},
                  ${target.workspaceRoot}, ${target.repoTitle}, ${target.repoRoot},
                  ${target.currentBranch}, ${target.defaultBranch}, 0,
                  ${Number(makeDefault)}, ${sortOrder}, ${now}, ${now}
                )
                ON CONFLICT (environment_id, owner_scope, mount_id) DO NOTHING
                RETURNING mount_id
              `;
              if (!inserted) return yield* new SilanSpaceError({ reason: "invalidChange" });
              const mounts = yield* listSpaceMounts(owner, change.spaceId);
              const mount = mounts.find((entry) => entry.id === mountId) ?? null;
              return { spaceId: change.spaceId, mount, mounts };
            }

            const [current] = yield* sql<MountRow>`
              SELECT ${mountColumns} FROM silan_space_mounts
              WHERE ${scopedOwner(sql, owner)} AND space_id = ${change.spaceId}
                AND mount_id = ${change.mountId}
            `;
            if (!current) return yield* new SilanSpaceError({ reason: "mountNotFound" });
            if (current.revision !== change.expectedRevision) {
              return yield* new SilanSpaceError({ reason: "revisionConflict" });
            }

            if (change.action === "detachMount") {
              yield* sql`
                DELETE FROM silan_space_mounts
                WHERE ${scopedOwner(sql, owner)} AND mount_id = ${change.mountId}
              `;
              if (current.isDefault === 1) {
                const [nextDefault] = yield* sql<{ id: SilanSpaceMountId }>`
                  SELECT mount_id AS id FROM silan_space_mounts
                  WHERE ${scopedOwner(sql, owner)} AND space_id = ${change.spaceId}
                  ORDER BY sort_order ASC, created_at ASC, mount_id ASC
                  LIMIT 1
                `;
                if (nextDefault) {
                  yield* sql`
                    UPDATE silan_space_mounts
                    SET is_default = 1, revision = revision + 1, updated_at = ${now}
                    WHERE ${scopedOwner(sql, owner)} AND mount_id = ${nextDefault.id}
                  `;
                }
              }
              const mounts = yield* listSpaceMounts(owner, change.spaceId);
              return { spaceId: change.spaceId, mount: null, mounts };
            }

            if (change.action === "rebindMount") {
              const target = yield* preparedMountTarget;
              if (!target) return yield* new SilanSpaceError({ reason: "projectFailed" });
              const [duplicate] = yield* sql`
                SELECT 1 FROM silan_space_mounts
                WHERE ${scopedOwner(sql, owner)} AND space_id = ${change.spaceId}
                  AND (
                    (kind = 'project' AND project_id = ${target.projectId})
                    OR workspace_root = ${target.workspaceRoot}
                  )
                  AND mount_id <> ${change.mountId}
                LIMIT 1
              `;
              if (duplicate) return yield* new SilanSpaceError({ reason: "mountExists" });
              const nextRevision = SilanRevision.make(current.revision + 1);
              yield* sql`
                UPDATE silan_space_mounts
                SET project_id = ${target.projectId},
                  workspace_root = ${target.workspaceRoot},
                  repo_title = ${target.repoTitle},
                  repo_root = ${target.repoRoot},
                  current_branch = ${target.currentBranch},
                  default_branch = ${target.defaultBranch},
                  needs_relink = 0,
                  revision = ${nextRevision},
                  updated_at = ${now}
                WHERE ${scopedOwner(sql, owner)} AND mount_id = ${change.mountId}
              `;
              const mounts = yield* listSpaceMounts(owner, change.spaceId);
              const mount = mounts.find((entry) => entry.id === change.mountId) ?? null;
              return { spaceId: change.spaceId, mount, mounts };
            }

            const nextRevision = SilanRevision.make(current.revision + 1);
            const nextLabel = change.label === undefined ? current.label : change.label;
            const nextSort = change.sortOrder ?? current.sortOrder;
            const nextDefault =
              change.isDefault === undefined ? current.isDefault === 1 : change.isDefault;
            if (nextDefault && current.isDefault === 0) {
              yield* sql`
                UPDATE silan_space_mounts
                SET is_default = 0, revision = revision + 1, updated_at = ${now}
                WHERE ${scopedOwner(sql, owner)} AND space_id = ${change.spaceId} AND is_default = 1
              `;
            }
            yield* sql`
              UPDATE silan_space_mounts
              SET label = ${nextLabel}, is_default = ${Number(nextDefault)},
                sort_order = ${nextSort}, revision = ${nextRevision}, updated_at = ${now}
              WHERE ${scopedOwner(sql, owner)} AND mount_id = ${change.mountId}
            `;
            const mounts = yield* listSpaceMounts(owner, change.spaceId);
            const mount = mounts.find((entry) => entry.id === change.mountId) ?? null;
            return { spaceId: change.spaceId, mount, mounts };
          },
        ),
      })
      .pipe(Effect.catchTags({ SqlError: Effect.die }));
  });

  return { mutateMount };
}
