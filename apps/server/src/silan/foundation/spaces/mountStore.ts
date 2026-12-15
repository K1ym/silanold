import type { ProjectId } from "@t3tools/contracts";
import type { SilanSpaceId, SilanSpaceMountId } from "@t3tools/contracts/silan/domain";
import type { SilanSpaceMount } from "@t3tools/contracts/silan/spaces";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { SilanOwner } from "../SilanStore.ts";
import { hydrateMountRows, scopedOwner, type MountRow } from "./shared.ts";

export function makeSpaceMountStore(deps: { readonly sql: SqlClient.SqlClient }) {
  const { sql } = deps;

  const mountColumns = sql`
    mount_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
    space_id AS spaceId, revision, kind, project_id AS projectId, label,
    workspace_root AS workspaceRoot, repo_title AS repoTitle,
    repo_root AS repoRoot, current_branch AS currentBranch, default_branch AS defaultBranch,
    needs_relink AS needsRelink,
    is_default AS isDefault, sort_order AS sortOrder,
    created_at AS createdAt, updated_at AS updatedAt
  `;

  const readMountsForSpaces = Effect.fn("SilanSpaces.readMountsForSpaces")(function* (
    owner: Pick<SilanOwner, "environmentId" | "ownerScope">,
    spaceIds: ReadonlyArray<SilanSpaceId>,
  ) {
    const grouped = new Map<SilanSpaceId, Array<SilanSpaceMount>>();
    if (spaceIds.length === 0) return grouped;
    const rows = yield* sql<MountRow>`
      SELECT ${mountColumns} FROM silan_space_mounts
      WHERE ${scopedOwner(sql, owner)} AND space_id IN ${sql.in(spaceIds)}
      ORDER BY sort_order ASC, created_at ASC, mount_id ASC
    `.pipe(Effect.orDie);
    for (const mount of hydrateMountRows(rows)) {
      const bucket = grouped.get(mount.spaceId);
      if (bucket) bucket.push(mount);
      else grouped.set(mount.spaceId, [mount]);
    }
    return grouped;
  });

  const listSpaceMounts = Effect.fn("SilanSpaces.listSpaceMounts")(function* (
    owner: Pick<SilanOwner, "environmentId" | "ownerScope">,
    spaceId: SilanSpaceId,
  ) {
    const grouped = yield* readMountsForSpaces(owner, [spaceId]);
    return grouped.get(spaceId) ?? [];
  });

  const getMountById = Effect.fn("SilanSpaces.getMountById")(function* (
    owner: Pick<SilanOwner, "environmentId" | "ownerScope">,
    mountId: SilanSpaceMountId,
  ) {
    const rows = yield* sql<MountRow>`
      SELECT ${mountColumns} FROM silan_space_mounts
      WHERE ${scopedOwner(sql, owner)} AND mount_id = ${mountId}
      LIMIT 1
    `.pipe(Effect.orDie);
    if (rows.length === 0) return undefined;
    return hydrateMountRows(rows)[0];
  });

  const findMountByProjectId = Effect.fn("SilanSpaces.findMountByProjectId")(function* (
    owner: Pick<SilanOwner, "environmentId" | "ownerScope">,
    projectId: ProjectId,
  ) {
    const rows = yield* sql<MountRow>`
      SELECT ${mountColumns} FROM silan_space_mounts
      WHERE ${scopedOwner(sql, owner)} AND kind = 'project' AND project_id = ${projectId}
      ORDER BY (needs_relink = 0 AND workspace_root IS NOT NULL AND length(trim(workspace_root)) > 0) DESC,
        is_default DESC, sort_order ASC, created_at ASC, mount_id ASC
      LIMIT 1
    `.pipe(Effect.orDie);
    if (rows.length === 0) return undefined;
    return hydrateMountRows(rows)[0];
  });

  const resolveSpaceMount = Effect.fn("SilanSpaces.resolveSpaceMount")(function* (
    owner: Pick<SilanOwner, "environmentId" | "ownerScope">,
    input: {
      readonly spaceId: SilanSpaceId;
      readonly mountId?: SilanSpaceMountId | undefined;
      readonly projectId?: ProjectId | undefined;
    },
  ) {
    if (input.mountId !== undefined) {
      const mount = yield* getMountById(owner, input.mountId);
      if (!mount) return { ok: false as const, reason: "mountNotFound" as const };
      if (mount.spaceId !== input.spaceId) {
        return { ok: false as const, reason: "crossSpaceForbidden" as const };
      }
      if (mount.missing) {
        return { ok: false as const, reason: "mountMissing" as const };
      }
      if (input.projectId !== undefined && input.projectId !== mount.projectId) {
        return { ok: false as const, reason: "invalidScope" as const };
      }
      return { ok: true as const, mount };
    }

    const mounts = yield* listSpaceMounts(owner, input.spaceId);
    if (input.projectId !== undefined) {
      const match = mounts.find((mount) => mount.projectId === input.projectId);
      if (!match) return { ok: false as const, reason: "crossSpaceForbidden" as const };
      if (match.missing) return { ok: false as const, reason: "mountMissing" as const };
      return { ok: true as const, mount: match };
    }

    const readyMounts = mounts.filter((mount) => !mount.missing);
    if (readyMounts.length === 0) {
      return { ok: false as const, reason: "mountRequired" as const, mounts };
    }
    if (readyMounts.length === 1) {
      return { ok: true as const, mount: readyMounts[0]! };
    }
    return { ok: false as const, reason: "ambiguousMount" as const, mounts: readyMounts };
  });

  return {
    mountColumns,
    readMountsForSpaces,
    listSpaceMounts,
    getMountById,
    findMountByProjectId,
    resolveSpaceMount,
  };
}

export type SilanSpaceMountStore = ReturnType<typeof makeSpaceMountStore>;
