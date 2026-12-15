import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import {
  SilanPrincipalId,
  type SilanExperienceId,
  type SilanRevision,
  type SilanSpaceId,
  type SilanSpaceMountId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanMutateSpaceMountResult,
  SilanMutateSpaceResult,
  SilanSpace,
  SilanSpaceError,
  SilanSpaceMount,
} from "@t3tools/contracts/silan/spaces";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import type { SilanExecutionError } from "../../execution/port/SilanExecutionPort.ts";
import type { SilanOwner } from "../SilanStore.ts";

export const silanPrincipal = SilanPrincipalId.make("silan");
export const DEFAULT_SPACE_PAGE_SIZE = 20;
export const ACTIVE_SPACE_LIMIT = 3;

const decodeSpace = Schema.decodeUnknownSync(SilanSpace);
const decodeMount = Schema.decodeUnknownSync(SilanSpaceMount);
export const spaceReceiptCodec = Schema.fromJsonString(SilanMutateSpaceResult);
export const mountReceiptCodec = Schema.fromJsonString(SilanMutateSpaceMountResult);

export const normalizeSpaceTitle = (value: string): string =>
  value.trim().normalize("NFKC").toLowerCase().replace(/\s+/gu, " ");

export function isReservedSilanWorkProject(
  projectId: ProjectId,
  environmentId: EnvironmentId,
): boolean {
  return (
    projectId === `silan-work:${environmentId}` ||
    projectId.startsWith("silan-work:") ||
    projectId === `silan-group-discuss:${environmentId}` ||
    projectId.startsWith("silan-group-discuss:") ||
    projectId === "silan-work-sandbox"
  );
}

export type SpaceRow = Omit<SilanSpace, "adopted" | "source"> & {
  readonly position: number;
  readonly adopted: number;
  readonly originExperienceId: SilanExperienceId | null;
  readonly originExperienceRevision: SilanRevision | null;
};

export type MountRow = {
  readonly id: SilanSpaceMountId;
  readonly environmentId: EnvironmentId;
  readonly ownerScope: SilanOwner["ownerScope"];
  readonly spaceId: SilanSpaceId;
  readonly revision: SilanRevision;
  readonly kind: "project";
  readonly projectId: ProjectId;
  readonly label: string | null;
  readonly workspaceRoot: string | null;
  readonly repoTitle: string | null;
  readonly repoRoot: string | null;
  readonly currentBranch: string | null;
  readonly defaultBranch: string | null;
  readonly needsRelink: number;
  readonly isDefault: number;
  readonly sortOrder: number;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type PreparedMountTarget = {
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly repoTitle: string;
  readonly repoRoot: string | null;
  readonly currentBranch: string | null;
  readonly defaultBranch: string | null;
};

export const transitions = {
  pause: { from: ["active"], to: "paused" },
  complete: { from: ["active", "paused"], to: "completed" },
  abandon: { from: ["candidate", "active", "paused", "completed"], to: "abandoned" },
  reopen: { from: ["paused", "completed", "abandoned"], to: "active" },
} as const satisfies Record<string, { from: SilanSpace["status"][]; to: SilanSpace["status"] }>;

export function fromSpaceRow({
  position: _position,
  adopted,
  originExperienceId,
  originExperienceRevision,
  ...row
}: SpaceRow): SilanSpace {
  return decodeSpace({
    ...row,
    adopted: adopted === 1,
    source:
      originExperienceId !== null && originExperienceRevision !== null
        ? { experienceId: originExperienceId, experienceRevision: originExperienceRevision }
        : null,
  });
}

export function spaceSearchText(
  space: Pick<SilanSpace, "title" | "goal" | "progressSummary" | "blocker" | "nextStep">,
): string {
  return [space.title, space.goal, space.progressSummary, space.blocker, space.nextStep]
    .filter((part): part is string => part !== null && part.length > 0)
    .join(" ");
}

export function fallbackTitleFromWorkspaceRoot(workspaceRoot: string): string {
  const trimmed = workspaceRoot.replace(/[\\/]+$/u, "");
  const parts = trimmed.split(/[\\/]/u).filter((part) => part.length > 0);
  return (parts.at(-1) ?? "Repository").slice(0, 256);
}

export function mapBootstrapProjectError(err: SilanExecutionError): SilanSpaceError {
  const cause = err.cause;
  if (typeof cause === "object" && cause !== null && "_tag" in cause) {
    const tag = (cause as { readonly _tag?: unknown })._tag;
    const message =
      "message" in cause && typeof (cause as { readonly message?: unknown }).message === "string"
        ? (cause as { readonly message: string }).message
        : err.message;
    if (tag === "ProjectInvalidError") {
      return new SilanSpaceError({ reason: "invalidWorkspace", detail: message });
    }
    if (tag === "ProjectNotFoundError") {
      return new SilanSpaceError({ reason: "projectNotFound" });
    }
    if (tag === "ProjectOperationError") {
      const operation = (cause as { readonly operation?: unknown }).operation;
      return new SilanSpaceError({
        reason: operation === "normalize-workspace" ? "invalidWorkspace" : "projectFailed",
        detail: message,
      });
    }
    if (tag === "ProjectNotEmptyError") {
      return new SilanSpaceError({ reason: "projectFailed" });
    }
  }
  return new SilanSpaceError({ reason: "projectFailed", detail: err.message });
}

export const scopedOwner = (
  sql: SqlClient.SqlClient,
  owner: Pick<SilanOwner, "environmentId" | "ownerScope">,
) => sql`
  environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
`;

export function hydrateMountRows(rows: ReadonlyArray<MountRow>): ReadonlyArray<SilanSpaceMount> {
  return rows.map((row) => {
    const workspaceRoot =
      row.workspaceRoot !== null && row.workspaceRoot.trim().length > 0 ? row.workspaceRoot : null;
    const reserved = isReservedSilanWorkProject(row.projectId, row.environmentId);
    const needsRelink = row.needsRelink === 1 || workspaceRoot === null || reserved;
    const ready = !needsRelink;
    return decodeMount({
      id: row.id,
      environmentId: row.environmentId,
      ownerScope: row.ownerScope,
      spaceId: row.spaceId,
      revision: row.revision,
      kind: row.kind,
      projectId: row.projectId,
      label: row.label,
      isDefault: row.isDefault === 1,
      sortOrder: row.sortOrder,
      repoTitle: ready ? (row.repoTitle ?? fallbackTitleFromWorkspaceRoot(workspaceRoot!)) : null,
      workspaceRoot: ready ? workspaceRoot : null,
      repoRoot: ready ? row.repoRoot : null,
      currentBranch: ready ? row.currentBranch : null,
      defaultBranch: ready ? row.defaultBranch : null,
      needsRelink,
      status: ready ? "ready" : "missing",
      missing: !ready,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
  });
}
