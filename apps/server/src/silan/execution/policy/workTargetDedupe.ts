import type { ProjectId } from "@t3tools/contracts";
import type {
  SilanConversationId,
  SilanSpaceId,
  SilanSpaceMountId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanWork,
  SilanWorkDelegation,
  type SilanWorkProposal,
} from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import type { SilanOwner } from "../../foundation/SilanStore.ts";
import { canonicalWorkPath } from "../SilanWorkFiles.ts";

const decodeWork = Schema.decodeSync(Schema.fromJsonString(SilanWork));
const decodeDelegation = Schema.decodeUnknownOption(Schema.fromJsonString(SilanWorkDelegation));
const FILE_MENTION_RE =
  /(?:^|[\s"'`(\[，,。；;：:])([a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*\.[a-zA-Z0-9]{1,8})(?=$|[\s"'`)\],，。；;：:])/gu;

function normalizeTextKey(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

function extractProposalTargetPaths(
  proposal: Pick<SilanWorkProposal, "title" | "goal" | "acceptance">,
): ReadonlySet<string> {
  const paths = new Set<string>();
  for (const criterion of proposal.acceptance ?? []) {
    if (criterion.check?.path) {
      const canonical = canonicalWorkPath(criterion.check.path);
      if (canonical) paths.add(canonical.toLowerCase());
    }
  }
  for (const text of [proposal.title, proposal.goal]) {
    for (const match of text.matchAll(FILE_MENTION_RE)) {
      const raw = match[1];
      if (!raw || raw.startsWith(".") || /^\d+\.\d+$/u.test(raw)) continue;
      const canonical = canonicalWorkPath(raw);
      if (canonical) paths.add(canonical.toLowerCase());
    }
  }
  return paths;
}

function sameWorkTargetRepo(
  work: SilanWork,
  target: {
    readonly spaceId?: SilanSpaceId | undefined;
    readonly mountId?: SilanSpaceMountId | undefined;
    readonly projectId?: ProjectId | undefined;
    readonly isSandbox: boolean;
  },
): boolean {
  if (target.isSandbox) return work.resource.kind === "sandboxDirectory";
  if (work.resource.kind === "sandboxDirectory") return false;
  if (target.mountId !== undefined && work.mountId !== undefined) {
    return work.mountId === target.mountId;
  }
  if (target.projectId !== undefined && work.projectId !== undefined) {
    return work.projectId === target.projectId;
  }
  return (work.spaceId ?? null) === (target.spaceId ?? null);
}

function setsOverlap(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const item of a) {
    if (b.has(item)) return true;
  }
  return false;
}

/**
 * Prevents `proposeWork` from spawning a duplicate overlapping work on the same
 * conversation/mount/target file while an existing active work or unmerged
 * worktree branch already covers that target file (SILAN-008 / NEW-03).
 */
export const findOverlappingTargetWork = Effect.fn("SilanWorkPolicy.findOverlappingTargetWork")(
  function* (
    sql: SqlClient.SqlClient,
    owner: SilanOwner,
    input: {
      readonly conversationId: SilanConversationId;
      readonly proposal: SilanWorkProposal;
      readonly spaceId?: SilanSpaceId | undefined;
      readonly mountId?: SilanSpaceMountId | undefined;
      readonly projectId?: ProjectId | undefined;
      readonly isSandbox: boolean;
      readonly nowMs: number;
    },
  ): Effect.fn.Return<SilanWork | undefined> {
    if (input.proposal.mcpOperation) return undefined;
    if (!input.proposal.categories.includes("write")) return undefined;
    const incomingPaths = extractProposalTargetPaths(input.proposal);
    if (input.isSandbox && incomingPaths.size === 0) return undefined;
    const incomingTitle = normalizeTextKey(input.proposal.title);
    const incomingGoal = normalizeTextKey(input.proposal.goal);

    const rows = yield* sql<{
      readonly json: string;
      readonly status: string;
      readonly expiresAtMs: number;
      readonly delegationJson: string | null;
    }>`
      SELECT w.work_json AS json, w.status, w.expires_at_ms AS expiresAtMs,
        d.delegation_json AS delegationJson
      FROM silan_work w
      LEFT JOIN silan_work_delegations d ON d.work_id = w.id
        AND d.attempt = (SELECT MAX(attempt) FROM silan_work_delegations WHERE work_id = w.id)
      WHERE w.environment_id = ${owner.environmentId}
        AND w.owner_scope = ${owner.ownerScope}
        AND w.principal_id = ${owner.principalId}
        AND w.conversation_id = ${input.conversationId}
        AND w.status IN ('proposed', 'approved', 'completed')
        AND json_extract(w.work_json, '$.executor.kind') = 't3Provider'
      ORDER BY w.rowid DESC
      LIMIT 24
    `.pipe(Effect.orDie);

    for (const row of rows) {
      if (
        (row.status === "proposed" || row.status === "approved") &&
        row.expiresAtMs <= input.nowMs
      ) {
        continue;
      }
      const work = decodeWork(row.json);
      if (!sameWorkTargetRepo(work, input)) continue;

      const delegation =
        row.delegationJson === null
          ? undefined
          : Option.getOrUndefined(decodeDelegation(row.delegationJson));
      const execStatus = delegation?.status;
      const resultStatus = delegation?.result?.status;
      if (
        execStatus === "failed" ||
        execStatus === "cancelled" ||
        resultStatus === "userRejected"
      ) {
        continue;
      }

      const existingPaths = extractProposalTargetPaths(work);
      const recordedFiles = new Set(
        (delegation?.result?.files ?? []).map((file) => file.path.toLowerCase()),
      );
      const allExistingPaths = new Set([...existingPaths, ...recordedFiles]);
      const pathOverlap =
        incomingPaths.size > 0 &&
        allExistingPaths.size > 0 &&
        setsOverlap(incomingPaths, allExistingPaths);
      const exactSameText =
        incomingTitle === normalizeTextKey(work.title) &&
        incomingGoal === normalizeTextKey(work.goal);

      const sameTarget = pathOverlap || (!input.isSandbox && exactSameText);

      if (row.status === "proposed" || row.status === "approved") {
        if (sameTarget) {
          return delegation ? { ...work, delegation } : work;
        }
        continue;
      }

      // Completed worktree branch that has NOT yet merged into the target branch:
      // reuse/redirect instead of spawning a second conflicting worktree on the same file.
      if (
        row.status === "completed" &&
        work.resource.kind === "projectWorktree" &&
        delegation?.result?.mergeReceipt === undefined &&
        sameTarget
      ) {
        return delegation ? { ...work, delegation } : work;
      }
    }
    return undefined;
  },
);
