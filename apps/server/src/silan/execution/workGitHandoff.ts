import { runHostGit } from "./workHostGateRunner.ts";
import type { makeWorkAttemptStore } from "./delegation/workAttemptStore.ts";
import { publishWorkLifecycle } from "./policy/workLifecycle.ts";
import type * as Path from "effect/Path";
import type { ThreadId } from "@t3tools/contracts";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import {
  collectHighRiskWorkPaths,
  isHighRiskWorkPath,
  SILAN_WORK_DIFF_DEFAULT_MAX_BYTES,
  SilanMergeWorkFastForwardInput,
  SilanReadWorkDiffInput,
  SilanRebaseWorkInput,
  SilanRecordWorkGateReceiptInput,
  SilanWork,
  SilanWorkError,
  type SilanMergeWorkFastForwardResult,
  type SilanRebaseWorkResult,
  type SilanWorkDelegation,
  type SilanWorkGateReceipt,
  type SilanWorkGitHandoff,
  type SilanWorkId,
  type SilanWorkMergeReceipt,
  type SilanWorkResult,
} from "@t3tools/contracts/silan/work";
import type * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { redactCredentialValues, type RedactableSecret } from "../foundation/SilanCredentials.ts";
import type { SilanSpaces } from "../foundation/SilanSpaces.ts";
import type { SilanOwner } from "../foundation/SilanStore.ts";
import type * as SilanExecutionPort from "./port/SilanExecutionPort.ts";
import { canonicalWorkPath, collectChangedWorkFiles, collectWorkFiles } from "./SilanWorkFiles.ts";

export { collectHighRiskWorkPaths, isHighRiskWorkPath };

const FULL_SHA_RE = /^[a-f0-9]{40}$/u;
const MAX_GATE_RECEIPTS = 32;

const decodeWork = Schema.decodeSync(Schema.fromJsonString(SilanWork));
const decodeReadDiffInput = Schema.decodeEffect(SilanReadWorkDiffInput, {
  onExcessProperty: "error",
});
const decodeGateReceiptInput = Schema.decodeEffect(SilanRecordWorkGateReceiptInput, {
  onExcessProperty: "error",
});
const decodeRebaseInput = Schema.decodeEffect(SilanRebaseWorkInput, {
  onExcessProperty: "error",
});
const decodeMergeInput = Schema.decodeEffect(SilanMergeWorkFastForwardInput, {
  onExcessProperty: "error",
});

type Authorize = Effect.Effect<SilanOwner, SilanAccessDeniedError>;
type WorkOwnerOrAuthorize = SilanOwner | Authorize;
type GateReceiptCandidate = { readonly attempt: number; readonly baseCommit: string };

const resolveOwner = (
  ownerOrAuthorize: WorkOwnerOrAuthorize,
): Effect.Effect<SilanOwner, SilanAccessDeniedError> =>
  Effect.isEffect(ownerOrAuthorize) ? ownerOrAuthorize : Effect.succeed(ownerOrAuthorize);

const fail = (reason: SilanWorkError["reason"], detail?: string) =>
  new SilanWorkError(detail === undefined ? { reason } : { reason, detail });

const failed = () => Effect.fail(fail("failed"));

function hasPassingGateReceipt(
  result: Pick<SilanWorkResult, "verification"> | undefined,
  { baseCommit, headCommit }: Pick<SilanWorkGitHandoff, "baseCommit" | "headCommit">,
): boolean {
  const receipt = result?.verification?.gateReceipts?.findLast(
    (item) =>
      item.headCommit === headCommit &&
      (item.baseCommit === undefined || item.baseCommit === baseCommit),
  );
  return receipt?.allPassed === true && receipt.exitCode === 0;
}

export const collectCompletionArtifacts = Effect.fn(
  "SilanWorkGitHandoff.collectCompletionArtifacts",
)(function* (
  execution: SilanExecutionPort.SilanExecutionPort["Service"],
  work: SilanWork,
  directory: string,
): Effect.fn.Return<
  {
    readonly files: SilanWorkResult["files"];
    readonly filesTruncated: boolean;
    readonly gitHandoff?: SilanWorkGitHandoff;
  },
  SilanWorkError | SilanExecutionPort.SilanExecutionError
> {
  if (work.resource.kind !== "projectWorktree") {
    return yield* collectWorkFiles(directory, new Set(work.inputs.map(({ file }) => file)));
  }
  const baseCommit = work.resource.baseCommit;
  if (typeof execution.collectWorkGitHandoff === "function") {
    const gitHandoff = yield* execution.collectWorkGitHandoff({
      cwd: directory,
      baseCommit,
      ignoredPrefixes: [".t3-silan-inputs"],
    });
    if (gitHandoff.collectionStatus === "failed") {
      return { files: [], filesTruncated: true, gitHandoff };
    }
    const candidatePaths = gitHandoff.changedEntries
      .filter((entry) => entry.status !== "deleted")
      .map((entry) => entry.path);
    const listing = yield* collectChangedWorkFiles(directory, candidatePaths, [".t3-silan-inputs"]);
    return {
      files: listing.files,
      filesTruncated: listing.filesTruncated || gitHandoff.collectionStatus === "truncated",
      gitHandoff,
    };
  }
  const candidatePaths = yield* execution.listChangedPaths(directory, baseCommit);
  return yield* collectChangedWorkFiles(directory, candidatePaths, [".t3-silan-inputs"]);
});

interface WorkGitHandoffDeps {
  readonly sql: SqlClient.SqlClient;
  readonly path: Path.Path;
  readonly execution: SilanExecutionPort.SilanExecutionPort["Service"];
  readonly spaces: SilanSpaces["Service"] | undefined;
  readonly lock: KeyedLock.KeyedLock<SilanWorkId>;
  readonly targetLock: KeyedLock.KeyedLock<string>;
  readonly latest: ReturnType<typeof makeWorkAttemptStore>["latest"];
  readonly save: (
    workId: SilanWorkId,
    delegation: SilanWorkDelegation,
    sequence: number,
  ) => Effect.Effect<void, SqlError>;
  readonly advanceResult: (
    work: SilanWork,
    status: "approved" | "completed",
    adjustWork?: (work: SilanWork) => SilanWork,
  ) => Effect.Effect<SilanWork, SqlError>;
  readonly loadRedactionSecrets: (
    owner: SilanOwner,
    work: SilanWork,
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<RedactableSecret>>;
}

export function makeWorkGitHandoffOperations(deps: WorkGitHandoffDeps) {
  const readOwnedWork = Effect.fn("SilanWorkGitHandoff.readOwnedWork")(function* (
    owner: SilanOwner,
    workId: SilanWorkId,
  ) {
    const [row] = yield* deps.sql<{ readonly json: string }>`
      SELECT work_json AS json FROM silan_work
      WHERE id = ${workId} AND environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope} AND principal_id = ${owner.principalId}
    `;
    if (!row) return yield* fail("notFound");
    return decodeWork(row.json);
  });

  const resolveMountRepoRoot = Effect.fn("SilanWorkGitHandoff.resolveMountRepoRoot")(function* (
    owner: SilanOwner,
    work: SilanWork,
  ) {
    if (work.resource.kind !== "projectWorktree") {
      return yield* fail("gitHandoffUnavailable");
    }
    const targetProjectId = work.resource.projectId;
    if (work.spaceId !== undefined && deps.spaces) {
      const resolved = yield* deps.spaces.resolveSpaceMount(owner, {
        spaceId: work.spaceId,
        mountId: work.mountId,
        projectId: targetProjectId,
      });
      if (!resolved.ok || resolved.mount.workspaceRoot === null) {
        return yield* fail("mountMissing");
      }
      return resolved.mount.workspaceRoot;
    }
    if (deps.spaces) {
      const mount = yield* deps.spaces.findMountByProjectId(owner, targetProjectId);
      if (mount) {
        if (mount.missing || mount.workspaceRoot === null) return yield* fail("mountMissing");
        return mount.workspaceRoot;
      }
    }
    if (!deps.execution.available.projects) return yield* fail("mountMissing");
    const projects = yield* deps.execution
      .listProjects()
      .pipe(Effect.mapError(() => fail("mountMissing")));
    const project = projects.find(
      (entry) => entry.id === targetProjectId && entry.deletedAt === null,
    );
    if (!project) return yield* fail("mountMissing");
    return project.workspaceRoot;
  });

  const syncExternalMerge = Effect.fn("SilanWorkGitHandoff.syncExternalMerge")(
    function* (owner: SilanOwner, work: SilanWork) {
      const result = work.delegation?.result;
      const git = result?.gitHandoff;
      if (
        work.status === "revoked" ||
        !git ||
        result?.mergeReceipt ||
        !FULL_SHA_RE.test(git.headCommit) ||
        git.aheadCount <= 0 ||
        git.baseCommit === git.headCommit ||
        result?.status === "boundaryViolation" ||
        result?.status === "userRejected"
      )
        return work;
      const repoRoot = yield* resolveMountRepoRoot(owner, work);
      const target = yield* deps.execution.inspectRepoTargetState({
        repoRoot,
        targetBranch: result?.mergeProposed?.targetBranch,
      });
      if (
        target.targetBranch === git.branch ||
        target.targetCommit === git.baseCommit ||
        !FULL_SHA_RE.test(target.targetCommit)
      )
        return work;
      // Recovery of an interrupted app merge can modify the checkout. External detection is read-only.
      yield* runHostGit(repoRoot, [
        "merge-base",
        "--is-ancestor",
        git.headCommit,
        target.targetCommit,
      ]);
      return yield* deps.lock.withLock(
        work.id,
        deps.sql.withTransaction(
          Effect.gen(function* () {
            const fresh = yield* readOwnedWork(owner, work.id);
            const row = yield* deps.latest(work.id);
            const latest = row?.delegation.result;
            if (
              !row ||
              row.pendingMerge ||
              fresh.revision !== work.revision ||
              row.delegation.attempt !== work.delegation?.attempt ||
              latest?.gitHandoff?.headCommit !== git.headCommit ||
              latest.mergeReceipt
            )
              return work;
            const mergeReceipt = {
              mergedCommit: git.headCommit,
              targetBranch: target.targetBranch,
              mergedAt: DateTime.formatIso(yield* DateTime.now),
            };
            const delegation = { ...row.delegation, result: { ...latest, mergeReceipt } };
            yield* deps.save(work.id, delegation, row.providerSequence);
            const completed =
              fresh.status === "completed" ? fresh : yield* deps.advanceResult(fresh, "completed");
            return { ...completed, delegation };
          }),
        ),
      );
    },
    (effect, _owner, work) => effect.pipe(Effect.orElseSucceed(() => work)),
  );

  const readWorkDiff = Effect.fn("SilanDelegationService.readWorkDiff")(
    function* (ownerOrAuthorize: WorkOwnerOrAuthorize, rawInput: SilanReadWorkDiffInput) {
      const owner = yield* resolveOwner(ownerOrAuthorize);
      const input = yield* decodeReadDiffInput(rawInput).pipe(
        Effect.mapError(() => fail("invalidInputs")),
      );
      let byteOffset = 0;
      if (input.cursor !== undefined) {
        if (!/^\d+$/u.test(input.cursor)) return yield* fail("invalidInputs");
        const parsed = Number.parseInt(input.cursor, 10);
        if (!Number.isSafeInteger(parsed) || parsed < 0) return yield* fail("invalidInputs");
        byteOffset = parsed;
      }
      const pathPrefix =
        input.pathPrefix === undefined ? undefined : canonicalWorkPath(input.pathPrefix);
      if (input.pathPrefix !== undefined && pathPrefix === undefined) {
        return yield* fail("invalidScope");
      }

      const work = yield* readOwnedWork(owner, input.workId);
      if (work.resource.kind !== "projectWorktree" || !work.categories.includes("read")) {
        return yield* fail("gitHandoffUnavailable");
      }
      const row = yield* deps.latest(work.id);
      const recordedHandoff = row?.delegation.result?.gitHandoff;
      const baseCommit = recordedHandoff?.baseCommit;
      const headCommit = recordedHandoff?.headCommit;
      if (
        !baseCommit ||
        !FULL_SHA_RE.test(baseCommit) ||
        !headCommit ||
        !FULL_SHA_RE.test(headCommit) ||
        (input.headCommit !== undefined && input.headCommit !== headCommit) ||
        (input.baseCommit !== undefined && input.baseCommit !== baseCommit)
      ) {
        return yield* fail("gitHandoffUnavailable");
      }
      const cwd = row?.directory ?? work.resource.directory;
      const repoRoot = yield* resolveMountRepoRoot(owner, work);
      const target = yield* deps.execution
        .inspectRepoTargetState({ repoRoot })
        .pipe(Effect.mapError(() => fail("gitHandoffUnavailable")));
      const secrets =
        row && work.credentialBindings && work.credentialBindings.length > 0
          ? yield* deps.loadRedactionSecrets(owner, work, row.delegation.threadId)
          : [];
      const page = yield* deps.execution
        .readWorkDiff({
          cwd,
          baseCommit,
          headCommit,
          ...(pathPrefix === undefined ? {} : { pathPrefix }),
          byteOffset,
          maxBytes: input.maxBytes ?? SILAN_WORK_DIFF_DEFAULT_MAX_BYTES,
          ...(secrets.length > 0
            ? { redact: (diff: string) => redactCredentialValues(diff, secrets) }
            : {}),
          ignoredPrefixes: [".t3-silan-inputs"],
        })
        .pipe(Effect.mapError(() => fail("gitHandoffUnavailable")));

      return {
        ...page,
        targetHeadCommit: target.targetCommit,
        behindTarget:
          baseCommit !== target.targetCommit &&
          row?.delegation.result?.mergeReceipt?.mergedCommit !== headCommit &&
          headCommit !== target.targetCommit,
      };
    },
    (effect, _owner, input) =>
      deps.lock.withLock(input.workId, effect.pipe(Effect.catchTags({ SqlError: failed }))),
  );

  const recordWorkGateReceipt = Effect.fn("SilanDelegationService.recordWorkGateReceipt")(
    function* (
      ownerOrAuthorize: WorkOwnerOrAuthorize,
      rawInput: SilanRecordWorkGateReceiptInput,
      expected?: GateReceiptCandidate,
    ) {
      const owner = yield* resolveOwner(ownerOrAuthorize);
      const input = yield* decodeGateReceiptInput(rawInput).pipe(
        Effect.mapError(() => fail("invalidInputs")),
      );
      return yield* deps.sql.withTransaction(
        Effect.gen(function* () {
          const work = yield* readOwnedWork(owner, input.workId);
          if (work.resource.kind !== "projectWorktree") {
            return yield* fail("gitHandoffUnavailable");
          }
          const row = yield* deps.latest(work.id);
          const result = row?.delegation.result;
          if (
            !row ||
            !result ||
            row.pendingMerge ||
            result.mergeReceipt ||
            work.status === "revoked"
          )
            return yield* fail("invalidResultState");
          const handoff = result.gitHandoff;
          const baseCommit = handoff?.baseCommit ?? work.resource.baseCommit;
          if (
            (handoff && handoff.headCommit !== input.headCommit) ||
            (expected &&
              (row.delegation.attempt !== expected.attempt || baseCommit !== expected.baseCommit))
          )
            return yield* fail("headCommitMismatch");
          const at = DateTime.formatIso(yield* DateTime.now);
          const receipt: SilanWorkGateReceipt = {
            headCommit: input.headCommit,
            ...(FULL_SHA_RE.test(baseCommit) ? { baseCommit } : {}),
            kind: input.kind,
            targetPaths: [...input.targetPaths],
            exitCode: input.exitCode,
            allPassed: input.allPassed,
            summary: input.summary,
            at,
          };
          const existingVerification = result.verification;
          const previousReceipts = existingVerification?.gateReceipts ?? [];
          const gateReceipts = [...previousReceipts.slice(-(MAX_GATE_RECEIPTS - 1)), receipt];
          const nextVerification = existingVerification
            ? { ...existingVerification, gateReceipts }
            : {
                status:
                  result.status === "awaitingVerification" ? ("executed" as const) : result.status,
                criteria: [],
                at,
                experience: result.experience,
                gateReceipts,
              };
          const nextDelegation: SilanWorkDelegation = {
            ...row.delegation,
            result: { ...result, verification: nextVerification },
          };
          yield* deps.save(work.id, nextDelegation, row.providerSequence);
          return { work: { ...work, delegation: nextDelegation }, receipt };
        }),
      );
    },
    (effect, _owner, input, _expected?: GateReceiptCandidate) =>
      deps.lock.withLock(input.workId, effect.pipe(Effect.catchTags({ SqlError: failed }))),
  );

  const rebaseWork = Effect.fn("SilanDelegationService.rebaseWork")(
    function* (ownerOrAuthorize: WorkOwnerOrAuthorize, rawInput: SilanRebaseWorkInput) {
      const owner = yield* resolveOwner(ownerOrAuthorize);
      const input = yield* decodeRebaseInput(rawInput).pipe(
        Effect.mapError(() => fail("invalidInputs")),
      );
      const work = yield* readOwnedWork(owner, input.workId);
      if (work.status === "revoked") return yield* fail("notApproved");
      if (work.resource.kind !== "projectWorktree") return yield* fail("gitHandoffUnavailable");
      const row = yield* deps.latest(work.id);
      if (row && (yield* readPendingMerge(work.id, row.delegation.attempt)))
        return yield* fail("invalidResultState");
      const result = row?.delegation.result;
      if (!row || !result || result.mergeReceipt !== undefined) {
        return yield* fail("invalidResultState");
      }

      const targetRepoRoot = yield* resolveMountRepoRoot(owner, work);
      const liveBefore = yield* deps.execution
        .collectWorkGitHandoff({
          cwd: row.directory,
          baseCommit: result.gitHandoff?.baseCommit ?? work.resource.baseCommit,
          ignoredPrefixes: [".t3-silan-inputs"],
        })
        .pipe(Effect.mapError(() => fail("gitHandoffUnavailable")));
      if (liveBefore.collectionStatus === "failed") return yield* fail("gitHandoffUnavailable");
      if (liveBefore.branch === null) return yield* fail("detachedHead");
      if (liveBefore.dirtyWorktree) return yield* fail("dirtyWorktree");

      const repoState = yield* deps.execution
        .inspectRepoTargetState({
          repoRoot: targetRepoRoot,
          ...(input.targetBranch === undefined ? {} : { targetBranch: input.targetBranch }),
        })
        .pipe(Effect.mapError(() => fail("gitHandoffUnavailable")));

      const rebased = yield* deps.execution
        .rebaseWorktree({ cwd: row.directory, targetCommit: repoState.targetCommit })
        .pipe(Effect.mapError((err) => fail("failed", err.message)));

      if (rebased.status === "conflict") {
        return {
          status: "conflict" as const,
          targetBranch: repoState.targetBranch,
          targetCommit: repoState.targetCommit,
          conflictFiles: [...rebased.conflictFiles],
          abortedCleanly: rebased.abortedCleanly,
          work: { ...work, delegation: row.delegation },
        } satisfies SilanRebaseWorkResult;
      }

      const freshHandoff = yield* deps.execution
        .collectWorkGitHandoff({
          cwd: row.directory,
          baseCommit: repoState.targetCommit,
          ignoredPrefixes: [".t3-silan-inputs"],
        })
        .pipe(Effect.mapError(() => fail("gitHandoffUnavailable")));
      const candidatePaths = freshHandoff.changedEntries
        .filter((entry) => entry.status !== "deleted")
        .map((entry) => entry.path);
      const listing = yield* collectChangedWorkFiles(row.directory, candidatePaths, [
        ".t3-silan-inputs",
      ]);

      const persisted = yield* deps.sql.withTransaction(
        Effect.gen(function* () {
          const verification = result.verification;
          const gateReceipts = verification?.gateReceipts;
          const nextDelegation: SilanWorkDelegation = {
            ...row.delegation,
            result: {
              ...result,
              ...(verification && gateReceipts && FULL_SHA_RE.test(liveBefore.baseCommit)
                ? {
                    verification: {
                      ...verification,
                      gateReceipts: gateReceipts.map((receipt) => ({
                        ...receipt,
                        baseCommit: receipt.baseCommit ?? liveBefore.baseCommit,
                      })),
                    },
                  }
                : {}),
              files: listing.files,
              filesTruncated:
                listing.filesTruncated || freshHandoff.collectionStatus === "truncated",
              gitHandoff: freshHandoff,
            },
          };
          yield* deps.save(work.id, nextDelegation, row.providerSequence);
          const nextWork = yield* deps.advanceResult(
            work,
            work.status === "completed" ? "completed" : "approved",
            (current): SilanWork =>
              current.resource.kind !== "projectWorktree"
                ? current
                : {
                    ...current,
                    resource: {
                      ...current.resource,
                      branch: freshHandoff.branch,
                      baseCommit: repoState.targetCommit,
                    },
                  },
          );
          return { ...nextWork, delegation: nextDelegation };
        }),
      );

      return {
        status: "rebased" as const,
        targetBranch: repoState.targetBranch,
        targetCommit: repoState.targetCommit,
        previousHeadCommit: liveBefore.headCommit,
        headCommit: freshHandoff.headCommit,
        gitHandoff: freshHandoff,
        work: persisted,
      } satisfies SilanRebaseWorkResult;
    },
    (effect, _owner, input) =>
      deps.lock.withLock(
        input.workId,
        Effect.uninterruptible(effect.pipe(Effect.catchTags({ SqlError: failed }))),
      ),
  );

  const intentSchema = Schema.Struct({
    targetBranch: Schema.String,
    repoRoot: Schema.String,
    expectedBaseCommit: Schema.String,
    candidateHeadCommit: Schema.String,
    acknowledgedHighRiskPaths: Schema.Array(Schema.String),
  });
  const intentJson = Schema.fromJsonString(intentSchema);
  const decodeIntent = Schema.decodeUnknownSync(intentJson);
  const encodeIntent = Schema.encodeSync(intentJson);

  const readPendingMerge = Effect.fn("SilanDelegationService.readPendingMerge")(function* (
    workId: SilanWorkId,
    attempt: number,
  ) {
    const [row] = yield* deps.sql<{ json: string | null }>`
      SELECT json_extract(delegation_json, '$.pendingMergeIntent') AS json
      FROM silan_work_delegations WHERE work_id = ${workId} AND attempt = ${attempt}
    `;
    return row?.json ? decodeIntent(row.json) : undefined;
  });

  const closeIntent = (workId: SilanWorkId, attempt: number) => deps.sql`
    UPDATE silan_work_delegations SET delegation_json = json_remove(delegation_json, '$.pendingMergeIntent')
    WHERE work_id = ${workId} AND attempt = ${attempt}
  `;

  const mergeCandidate = Effect.fn("SilanDelegationService.mergeCandidate")(
    function* (
      ownerOrAuthorize: WorkOwnerOrAuthorize,
      rawInput: SilanMergeWorkFastForwardInput,
      proposeOnly: boolean,
    ) {
      const owner = yield* resolveOwner(ownerOrAuthorize);
      const input = yield* decodeMergeInput(rawInput).pipe(
        Effect.mapError(() => fail("invalidInputs")),
      );
      const work = yield* readOwnedWork(owner, input.workId);
      if (work.status === "revoked") return yield* fail("notApproved");
      if (work.resource.kind !== "projectWorktree") return yield* fail("gitHandoffUnavailable");

      const row = yield* deps.latest(work.id);
      const result = row?.delegation.result;
      if (
        !row ||
        !result ||
        result.status === "userRejected" ||
        result.status === "boundaryViolation" ||
        (work.approval?.boundary && work.approval.boundaryReviewed !== true)
      ) {
        return yield* fail("invalidResultState");
      }
      const existing = result.mergeReceipt;
      if (existing !== undefined) {
        if (proposeOnly) return yield* fail("invalidResultState");
        if (
          existing.mergedCommit !== input.expectedHeadCommit ||
          (input.targetBranch !== undefined && existing.targetBranch !== input.targetBranch)
        ) {
          return yield* fail("invalidResultState");
        }
        return {
          mergedCommit: existing.mergedCommit,
          targetBranch: existing.targetBranch,
          mergedAt: existing.mergedAt,
          work: { ...work, delegation: row.delegation },
        } satisfies SilanMergeWorkFastForwardResult;
      }
      const recordedHandoff = result.gitHandoff;
      if (!recordedHandoff) return yield* fail("gitHandoffUnavailable");
      if (recordedHandoff.branch === null) return yield* fail("detachedHead");
      if (recordedHandoff.collectionStatus !== "complete" || recordedHandoff.aheadCount <= 0) {
        return yield* fail("gitHandoffUnavailable");
      }
      if (recordedHandoff.headCommit !== input.expectedHeadCommit) {
        return yield* fail("headCommitMismatch");
      }
      const { execution } = deps;
      const mountRoot = yield* resolveMountRepoRoot(owner, work);
      const repoRoot = yield* execution
        .getRepositoryRoot(mountRoot)
        .pipe(Effect.mapError(() => fail("gitHandoffUnavailable")));
      if (!repoRoot) return yield* fail("gitHandoffUnavailable");
      const intent = yield* readPendingMerge(work.id, row.delegation.attempt);
      const targetBranch =
        intent?.targetBranch ??
        (yield* execution
          .inspectRepoTargetState({
            repoRoot,
            targetBranch: input.targetBranch,
          })
          .pipe(Effect.mapError(() => fail("gitHandoffUnavailable")))).targetBranch;
      const operation = {
        repoRoot,
        targetBranch,
        expectedBaseCommit: recordedHandoff.baseCommit,
        commitSha: input.expectedHeadCommit,
      };

      return yield* deps.targetLock.withLock(
        `${repoRoot}\0${targetBranch}`,
        Effect.gen(function* () {
          let applied = false;
          if (intent) {
            if (proposeOnly) return yield* fail("invalidResultState");
            if (
              intent.repoRoot !== repoRoot ||
              intent.expectedBaseCommit !== operation.expectedBaseCommit ||
              intent.candidateHeadCommit !== operation.commitSha ||
              (input.targetBranch !== undefined && input.targetBranch !== targetBranch) ||
              !execution.reconcileWorkFastForward
            )
              return yield* fail("invalidResultState");
            const status = yield* execution
              .reconcileWorkFastForward(operation)
              .pipe(Effect.mapError((error) => fail("mergeFailed", error.message)));
            if (status === "stale") {
              yield* closeIntent(work.id, row.delegation.attempt);
              return yield* fail("needsRebase");
            }
            applied = status === "applied";
          }

          let liveHandoff = recordedHandoff;
          let highRiskPaths = intent?.acknowledgedHighRiskPaths ?? [];
          if (!applied) {
            liveHandoff = yield* execution
              .collectWorkGitHandoff({
                cwd: row.directory,
                baseCommit: recordedHandoff.baseCommit,
                ignoredPrefixes: [".t3-silan-inputs"],
              })
              .pipe(Effect.mapError(() => fail("gitHandoffUnavailable")));
            if (liveHandoff.branch === null) return yield* fail("detachedHead");
            if (liveHandoff.dirtyWorktree) return yield* fail("dirtyWorktree");
            if (liveHandoff.collectionStatus !== "complete" || liveHandoff.aheadCount <= 0) {
              return yield* fail("gitHandoffUnavailable");
            }
            if (liveHandoff.headCommit !== input.expectedHeadCommit)
              return yield* fail("headCommitMismatch");

            const repoState = yield* execution
              .inspectRepoTargetState({ repoRoot, targetBranch })
              .pipe(Effect.mapError(() => fail("gitHandoffUnavailable")));
            if (repoState.dirtyWorktree) return yield* fail("dirtyWorktree");
            if (repoState.targetCommit !== operation.expectedBaseCommit)
              return yield* fail("needsRebase");
            if (!hasPassingGateReceipt(result, liveHandoff))
              return yield* fail("gateReceiptRequired");

            highRiskPaths = [
              ...new Set([...recordedHandoff.highRiskPaths, ...liveHandoff.highRiskPaths]),
            ].sort();
            if (
              !proposeOnly &&
              !intent &&
              highRiskPaths.length > 0 &&
              input.acknowledgeHighRiskPaths !== true
            ) {
              return yield* fail(
                "highRiskPathConfirmationRequired",
                `Protected high-risk paths require explicit confirmation before merging: ${highRiskPaths.join(", ")}`,
              );
            }
            const mounts =
              deps.spaces && work.spaceId !== undefined
                ? yield* deps.spaces.listSpaceMounts(owner, work.spaceId)
                : [];
            const protectedMountNames = mounts.flatMap((mount) =>
              mount.projectId === work.projectId || mount.id === work.mountId
                ? []
                : [mount.repoRoot, mount.workspaceRoot].flatMap((root) =>
                    root ? [deps.path.basename(root)] : [],
                  ),
            );
            if (!execution.scanWorkGitHistory) return yield* fail("gitHandoffUnavailable");
            const scan = yield* execution
              .scanWorkGitHistory({
                cwd: row.directory,
                baseCommit: operation.expectedBaseCommit,
                headCommit: operation.commitSha,
                protectedMountNames: [...new Set(protectedMountNames)],
              })
              .pipe(
                Effect.mapError(() =>
                  fail("mergeFailed", "Candidate history could not be inspected completely."),
                ),
              );
            if (scan.violation) return yield* fail("mergeFailed", scan.violation.slice(0, 1000));

            if (proposeOnly) {
              const mergeProposed = {
                headCommit: operation.commitSha,
                targetBranch,
                targetHeadCommit: repoState.targetCommit,
                highRiskPaths,
              };
              const delegation = {
                ...row.delegation,
                result: { ...result, gitHandoff: liveHandoff, mergeProposed },
              };
              yield* deps.save(work.id, delegation, row.providerSequence);
              return { work: { ...work, delegation }, mergeProposed };
            }

            const pending = {
              repoRoot,
              targetBranch,
              expectedBaseCommit: operation.expectedBaseCommit,
              candidateHeadCommit: operation.commitSha,
              acknowledgedHighRiskPaths: highRiskPaths,
            } satisfies typeof intentSchema.Type;
            yield* deps.sql`
            UPDATE silan_work_delegations
            SET delegation_json = json_set(delegation_json, '$.pendingMergeIntent', json(${encodeIntent(pending)}))
            WHERE work_id = ${work.id} AND attempt = ${row.delegation.attempt}
          `;
            yield* execution
              .mergeWorkFastForward(operation)
              .pipe(Effect.mapError((error) => fail("mergeFailed", error.message)));
          }

          const mergedAt = DateTime.formatIso(yield* DateTime.now);
          const mergeReceipt: SilanWorkMergeReceipt = {
            mergedCommit: operation.commitSha,
            targetBranch,
            mergedAt,
            ...(highRiskPaths.length > 0 ? { acknowledgedHighRiskPaths: highRiskPaths } : {}),
          };
          const persisted = yield* deps.sql.withTransaction(
            Effect.gen(function* () {
              const nextVerification = {
                ...result.verification,
                status: "userAccepted" as const,
                criteria: result.verification?.criteria ?? [],
                at: mergedAt,
                experience: result.experience,
              };
              const nextDelegation: SilanWorkDelegation = {
                ...row.delegation,
                result: {
                  ...result,
                  status: "userAccepted",
                  gitHandoff: liveHandoff,
                  verification: nextVerification,
                  mergeReceipt,
                },
              };
              yield* deps.save(work.id, nextDelegation, row.providerSequence);
              yield* closeIntent(work.id, row.delegation.attempt);
              const nextWork = yield* deps.advanceResult(work, "completed");
              const updated = { ...nextWork, delegation: nextDelegation };
              yield* publishWorkLifecycle({ kind: "terminal", work: updated });
              return updated;
            }),
          );
          return {
            mergedCommit: operation.commitSha,
            targetBranch,
            mergedAt,
            work: persisted,
          } satisfies SilanMergeWorkFastForwardResult;
        }),
      );
    },
    (effect, _owner, input) =>
      deps.lock.withLock(
        input.workId,
        Effect.uninterruptible(effect.pipe(Effect.catchTags({ SqlError: failed }))),
      ),
  );

  const mergeWorkFastForward = Effect.fn("SilanDelegationService.mergeWorkFastForward")(function* (
    owner: WorkOwnerOrAuthorize,
    input: SilanMergeWorkFastForwardInput,
  ) {
    const { mergedCommit, mergedAt, targetBranch, work } = yield* mergeCandidate(
      owner,
      input,
      false,
    );
    if (mergedAt === undefined) return yield* fail("invalidResultState");
    return { mergedCommit, mergedAt, targetBranch, work } satisfies SilanMergeWorkFastForwardResult;
  });

  const proposeWorkMerge = Effect.fn("SilanDelegationService.proposeWorkMerge")(function* (
    owner: WorkOwnerOrAuthorize,
    input: Omit<SilanMergeWorkFastForwardInput, "acknowledgeHighRiskPaths">,
  ) {
    const { work, mergeProposed } = yield* mergeCandidate(owner, input, true);
    if (mergeProposed === undefined) return yield* fail("invalidResultState");
    return { work, mergeProposed };
  });

  const recoverPendingMerges = Effect.fn("SilanDelegationService.recoverPendingMerges")(
    function* () {
      const rows = yield* deps.sql<SilanOwner & { workId: SilanWorkId; attempt: number }>`
      SELECT w.id AS workId, w.environment_id AS environmentId, w.owner_scope AS ownerScope,
        w.principal_id AS principalId, d.attempt
      FROM silan_work_delegations d JOIN silan_work w ON w.id = d.work_id
      WHERE json_type(d.delegation_json, '$.pendingMergeIntent') = 'object'
        AND d.attempt = (SELECT MAX(attempt) FROM silan_work_delegations WHERE work_id = w.id)
    `;
      for (const { workId, attempt, ...owner } of rows) {
        const pending = yield* readPendingMerge(workId, attempt);
        if (pending) {
          yield* mergeWorkFastForward(owner, {
            workId,
            expectedHeadCommit: pending.candidateHeadCommit,
            targetBranch: pending.targetBranch,
          }).pipe(
            Effect.catch((error) =>
              Effect.logWarning("Unable to reconcile Work merge", { workId, error }),
            ),
          );
        }
      }
    },
  );

  return {
    resolveMountRepoRoot,
    readWorkDiff,
    syncExternalMerge,
    recordWorkGateReceipt,
    rebaseWork,
    mergeWorkFastForward,
    proposeWorkMerge,
    recoverPendingMerges,
  };
}
