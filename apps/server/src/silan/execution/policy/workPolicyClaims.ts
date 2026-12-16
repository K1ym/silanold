import type { SilanMcpOperation } from "@t3tools/contracts/silan/mcp";
import type { SilanModelToolCall } from "@t3tools/contracts/silan/protocol";
import { stableStringify } from "@t3tools/shared/relaySigning";
import {
  SilanWork,
  SilanWorkGrant,
  SilanWorkId,
  type SilanWorkCategory,
} from "@t3tools/contracts/silan/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import { evaluateSelfApproval } from "../SilanDelegationScope.ts";
import { SilanStore, type SilanOwner } from "../../foundation/SilanStore.ts";
import { SilanMemoryStore } from "../../memory/SilanMemoryStore.ts";
import {
  encodeWork,
  decodeWork,
  decodeGrant,
  type Authorize,
  type ConversationWorkScope,
  type WorkAction,
  fail,
  scopeError,
  sqlError,
  nextRevision,
  workParameters,
} from "./workPolicyModel.ts";
import { type makeWorkPolicyRecords } from "./workPolicyRecords.ts";
import { type makeWorkPolicyWorkspace } from "./workPolicyWorkspace.ts";

export function makeWorkPolicyClaims({
  store,
  activeDelegations,
  enabledExecutors,
  delegationSettings,
  sql,
  random,
  path,
  unifiedMemory,
  hashParameters,
  readApproval,
  assertLive,
  canonicalDirectory,
}: {
  store: SilanStore["Service"];
  activeDelegations: ReturnType<typeof makeWorkPolicyRecords>["activeDelegations"];
  enabledExecutors: ReturnType<typeof makeWorkPolicyRecords>["enabledExecutors"];
  delegationSettings: ReturnType<typeof makeWorkPolicyRecords>["delegationSettings"];
  sql: SqlClient.SqlClient;
  random: SecureRandom.SecureRandom["Service"];
  path: Path.Path | undefined;
  unifiedMemory: SilanMemoryStore["Service"] | undefined;
  hashParameters: ReturnType<typeof makeWorkPolicyRecords>["hashParameters"];
  readApproval: ReturnType<typeof makeWorkPolicyRecords>["readApproval"];
  assertLive: ReturnType<typeof makeWorkPolicyWorkspace>["assertLive"];
  canonicalDirectory: ReturnType<typeof makeWorkPolicyWorkspace>["canonicalDirectory"];
}) {
  const issuedGrants = new WeakSet<SilanWorkGrant>();
  const issue = (grant: SilanWorkGrant) => {
    Object.freeze(grant.resource);
    Object.freeze(grant);
    issuedGrants.add(grant);
    return grant;
  };

  const grant = Effect.fn("SilanWorkPolicy.grant")(
    function* (authorize: Authorize, workId: SilanWorkId, category: SilanWorkCategory) {
      const owner = yield* authorize;
      const { work, approvedHash } = yield* assertLive(owner, workId);
      if (!work.categories.includes(category)) return yield* scopeError();
      return issue({
        environmentId: owner.environmentId,
        principalId: owner.principalId,
        workId,
        category,
        resource: work.resource,
        budget: work.budget,
        expiresAt: work.expiresAt,
        approvedParameterHash: approvedHash,
        revision: work.revision,
      });
    },
    Effect.catchTags({ SqlError: sqlError }),
  );

  const checkNarrowing = Effect.fn("SilanWorkPolicy.checkNarrowing")(function* (
    parent: SilanWorkGrant,
    child: Pick<SilanWorkGrant, "category" | "resource" | "budget" | "expiresAt">,
  ) {
    const next = yield* decodeGrant({
      ...parent,
      category: child.category,
      resource: child.resource,
      budget: child.budget,
      expiresAt: child.expiresAt,
    }).pipe(Effect.mapError(scopeError));
    if (
      next.category !== parent.category ||
      next.budget > parent.budget ||
      Date.parse(next.expiresAt) > Date.parse(parent.expiresAt)
    )
      return yield* scopeError();
    const resource = yield* canonicalDirectory(next.resource.directory, parent.resource.directory);
    return { ...next, resource: { ...next.resource, directory: resource.directory } };
  });

  const narrow = Effect.fn("SilanWorkPolicy.narrow")(function* (
    parent: SilanWorkGrant,
    child: Pick<SilanWorkGrant, "category" | "resource" | "budget" | "expiresAt">,
  ) {
    if (!issuedGrants.has(parent)) return yield* fail("denied");
    return issue(yield* checkNarrowing(parent, child));
  });

  const check = Effect.fn("SilanWorkPolicy.check")(
    function* (authorize: Authorize, approval: SilanWorkGrant, action: WorkAction) {
      const owner = yield* authorize;
      const { work, approvedHash, budgetUsed } = yield* assertLive(owner, action.workId);
      if (
        !issuedGrants.has(approval) ||
        approval.environmentId !== owner.environmentId ||
        approval.principalId !== owner.principalId ||
        approval.workId !== action.workId ||
        approval.category !== action.category ||
        !work.categories.includes(action.category)
      )
        return yield* fail("denied");
      if (approval.revision !== work.revision) return yield* fail("revisionConflict");
      if (
        approval.approvedParameterHash !== approvedHash ||
        (yield* hashParameters(action.parameters)) !== approvedHash
      )
        return yield* fail("parametersChanged");
      if (
        work.credentialBindings !== undefined &&
        work.credentialBindings.length > 0 &&
        work.approval?.by !== "user"
      )
        return yield* fail("notApproved");

      const bounded = yield* checkNarrowing(
        {
          ...approval,
          resource: work.resource,
          budget: work.budget,
          expiresAt: work.expiresAt,
        },
        approval,
      );
      const { directory } = yield* canonicalDirectory(action.directory, bounded.resource.directory);
      const expiresAt = Date.parse(bounded.expiresAt);
      if (expiresAt <= DateTime.toEpochMillis(yield* DateTime.now)) return yield* fail("expired");
      if (
        !Number.isSafeInteger(action.budget) ||
        action.budget <= 0 ||
        budgetUsed + action.budget > bounded.budget
      )
        return yield* fail("budgetExhausted");
      // Self-approved Work re-evaluates the delegation scope at execution time:
      // settings narrowed since approval, or an askBefore rule that now matches
      // the allocated directory, stops the action.
      if (work.approval?.by === "silan" && work.executor.kind === "t3Provider") {
        const settings = yield* delegationSettings();
        const enabled = yield* enabledExecutors();
        const active = yield* activeDelegations(owner, action.workId);
        const { pendingReasons } = evaluateSelfApproval({
          settings,
          askUser: false,
          executorKind: work.executor.kind,
          actions: work.actions ?? [],
          budget: work.budget,
          expiresInMinutes: Math.ceil(
            (Date.parse(work.expiresAt) - Date.parse(work.approval.at)) / 60_000,
          ),
          enabledExecutors: enabled,
          activeDelegations: active,
          directory,
          ...(work.credentialBindings === undefined
            ? {}
            : { credentialBindings: work.credentialBindings }),
        });
        if (pendingReasons.length > 0) return yield* fail("outOfScope");
      }
      return { work, directory, expiresAt };
    },
    Effect.catchTags({ SqlError: sqlError }),
  );

  const claim = Effect.fn("SilanWorkPolicy.claim")(
    (authorize: Authorize, approval: SilanWorkGrant, action: WorkAction) =>
      sql.withTransaction(
        Effect.gen(function* () {
          const checked = yield* check(authorize, approval, action);
          const id = yield* random.uuidV4();
          yield* sql`
      UPDATE silan_work SET budget_used = budget_used + ${action.budget} WHERE id = ${action.workId}
    `;
          yield* sql`
      INSERT INTO silan_work_claims (id, work_id, revision, expires_at_ms, directory)
      VALUES (${id}, ${action.workId}, ${checked.work.revision}, ${checked.expiresAt}, ${checked.directory})
    `;
          return {
            id,
            directory: checked.directory,
            expiresAt: checked.expiresAt,
            parameters: workParameters(checked.work),
          };
        }),
      ),
    Effect.catchTags({ SqlError: sqlError }),
  );

  const readClaim = Effect.fn("SilanWorkPolicy.readClaim")(function* (
    work: SilanWork,
    claimId: string,
  ) {
    const [claim] = yield* sql<{
      readonly directory: string;
      readonly expiresAt: number;
      readonly revision: number;
    }>`
      SELECT directory, expires_at_ms AS expiresAt, revision FROM silan_work_claims
      WHERE id = ${claimId} AND work_id = ${work.id}
    `;
    if (!claim || claim.revision !== work.revision) return yield* fail("denied");
    const now = yield* DateTime.now;
    if (claim.expiresAt <= DateTime.toEpochMillis(now)) return yield* fail("expired");
    return { ...claim, now };
  });

  const withClaim = Effect.fn("SilanWorkPolicy.withClaim")(function* <A, E, R>(
    authorize: Authorize,
    workId: SilanWorkId,
    claimId: string,
    persist: (work: SilanWork, now: DateTime.Utc, owner: SilanOwner) => Effect.Effect<A, E, R>,
  ) {
    const owner = yield* authorize;
    const approved = yield* assertLive(owner, workId);
    const claim = yield* readClaim(approved.work, claimId);
    yield* canonicalDirectory(claim.directory, approved.work.resource.directory);

    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const owner = yield* authorize;
        const current = yield* readApproval(owner, workId);
        const live = yield* readClaim(current.work, claimId);
        if (
          current.work.revision !== approved.work.revision ||
          current.sandboxIdentity !== approved.sandboxIdentity ||
          live.directory !== claim.directory
        ) {
          return yield* fail("denied");
        }
        return yield* persist(current.work, live.now, owner);
      }),
    );
  });

  const releaseClaim = Effect.fn("SilanWorkPolicy.releaseClaim")(
    (workId: SilanWorkId, claimId: string) =>
      sql`DELETE FROM silan_work_claims WHERE work_id = ${workId} AND id = ${claimId}`,
  );

  const resultDirectory = Effect.fn("SilanWorkPolicy.resultDirectory")(function* (
    owner: SilanOwner,
    workId: SilanWorkId,
    directory: string,
    options?: {
      readonly allowExpired?: boolean;
      readonly allowCompleted?: boolean;
    },
  ) {
    const { work, approvedHash } = yield* assertLive(owner, workId, options);
    if (!work.categories.includes("read")) return yield* scopeError();
    if ((yield* hashParameters(workParameters(work))) !== approvedHash)
      return yield* fail("parametersChanged");
    const canonical = yield* canonicalDirectory(directory, work.resource.directory);
    if (
      work.resource.kind === "projectWorktree" || work.resource.kind === "mountedFolder"
        ? canonical.directory !== work.resource.directory
        : path?.dirname(canonical.directory) !== work.resource.directory
    ) {
      return yield* scopeError();
    }
    return canonical.directory;
  });

  const advanceResult = Effect.fn("SilanWorkPolicy.advanceResult")(function* (
    work: SilanWork,
    status: "approved" | "completed",
    adjustWork: (work: SilanWork) => SilanWork = (work) => work,
  ) {
    const next = { ...adjustWork(work), status, revision: nextRevision(work) };
    yield* sql`
      UPDATE silan_work SET status = ${next.status}, work_json = json_set(${encodeWork(next)}, '$.mountSpecProvenance', json_extract(work_json, '$.mountSpecProvenance'))
      WHERE id = ${work.id}
    `;
    if (status === "completed" && unifiedMemory) {
      yield* unifiedMemory.expireWorkGrants(
        { environmentId: work.environmentId, ownerScope: work.ownerScope },
        { workId: work.id },
      );
    }
    return next;
  });

  const commitResult = Effect.fn("SilanWorkPolicy.commitResult")(
    <A, E, R>(
      authorize: Authorize,
      workId: SilanWorkId,
      claimId: string,
      persist: Effect.Effect<A, E, R>,
      options?: {
        readonly status?: "approved" | "completed";
        readonly adjustWork?: (work: SilanWork) => SilanWork;
      },
    ) =>
      withClaim(
        authorize,
        workId,
        claimId,
        Effect.fn("SilanWorkPolicy.finishClaim")(function* (work, now, owner) {
          const result = yield* persist;
          const completed = yield* advanceResult(
            work,
            options?.status ?? (work.acceptance ? "approved" : "completed"),
            options?.adjustWork,
          );
          yield* sql`DELETE FROM silan_work_claims WHERE work_id = ${workId}`;
          const sequence = yield* store.nextScopeEventSequence(owner, DateTime.formatIso(now));
          return { result, work: completed, sequence };
        }),
      ),
  );

  const approvedMcp = Effect.fn("SilanWorkPolicy.approvedMcp")(function* (
    authorize: Authorize,
    input: ConversationWorkScope,
  ) {
    const owner = yield* authorize;
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const rows = yield* sql<{ json: string }>`
      SELECT work_json AS json FROM silan_work
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND principal_id = ${owner.principalId} AND conversation_id = ${input.conversationId}
        AND status = 'approved' AND expires_at_ms > ${now} AND budget_used = 0
        AND json_extract(work_json, '$.executor.kind') = 'silanMcp'
      ORDER BY rowid
    `.pipe(Effect.catchTags({ SqlError: sqlError }));
    return rows.flatMap(({ json }) => {
      const work = decodeWork(json);
      return work.mcpOperation ? [{ work, operation: work.mcpOperation }] : [];
    });
  });

  const claimMcp = Effect.fn("SilanWorkPolicy.claimMcp")(function* (
    authorize: Authorize,
    input: ConversationWorkScope,
    call: Pick<SilanModelToolCall, "toolName" | "arguments">,
  ) {
    const matches = ({ operation }: { operation: SilanMcpOperation }) =>
      operation.tool === call.toolName &&
      stableStringify(operation.arguments) === stableStringify(call.arguments);
    const approval = (yield* approvedMcp(authorize, input)).find(matches);
    if (!approval) return yield* fail("notApproved");
    const { work } = approval;
    const grantForWrite = yield* grant(authorize, work.id, "write");
    const claimed = yield* claim(authorize, grantForWrite, {
      workId: work.id,
      category: "write",
      directory: work.resource.directory,
      parameters: workParameters(work),
      budget: 1,
    });
    return { workId: work.id, claimId: claimed.id };
  });

  return {
    approvedMcp,
    claimMcp,
    grant,
    narrow,
    check,
    claim,
    withClaim,
    releaseClaim,
    commitResult,
    resultDirectory,
    advanceResult,
  };
}
