import type { CommandId } from "@t3tools/contracts";
import {
  SilanWorkError,
  SilanWorkResult,
  type SilanReadWorkDiffInput,
  type SilanRequestWorkReworkInput,
  type SilanRestoreWorkFilesInput,
  type SilanRunWorkEvalInput,
  type SilanRunWorkGateProfileInput,
  type SilanStartWorkBlindReviewInput,
  type SilanSteerWorkInput,
  type SilanWork,
  type SilanWorkId,
} from "@t3tools/contracts/silan/work";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { canonicalWorkPath } from "../../execution/SilanWorkFiles.ts";
import { redactCredentialValues } from "../../foundation/SilanCredentials.ts";
import type { SilanJob } from "../../foundation/SilanOutbox.ts";
import type { SilanOwner } from "../../foundation/SilanStore.ts";
import type { NoteRun, SilanServiceContext } from "./shared.ts";

type RunDiffInput = Omit<SilanReadWorkDiffInput, "baseCommit" | "headCommit"> & {
  readonly attempt?: number;
};
type RunGateInput = Partial<Pick<SilanRunWorkGateProfileInput, "profileId" | "targetPaths">> & {
  readonly workId: SilanWorkId;
};
type RunEvalInput = Omit<SilanRunWorkEvalInput, "headCommit">;
type RunReviewInput = Omit<SilanStartWorkBlindReviewInput, "headCommit">;
type RunReworkInput = Pick<SilanRequestWorkReworkInput, "workId" | "instructions"> &
  Partial<Pick<SilanRequestWorkReworkInput, "expectedHeadCommit">>;
type RunMergeInput = {
  readonly workId: SilanWorkId;
  readonly expectedHeadCommit: string;
};

const decodeResult = Schema.decodeUnknownOption(Schema.fromJsonString(SilanWorkResult));
const unavailable = new SilanWorkError({ reason: "providerUnavailable" });
const noHandoff = new SilanWorkError({ reason: "gitHandoffUnavailable" });

export function makeForegroundWorkMethods(
  {
    authorizeNoteRun,
    delegation,
    credentials,
    digest,
    encoder,
    execution,
    spaces,
    publishLiveEvent,
  }: SilanServiceContext,
  sql: SqlClient.SqlClient,
  publishWork: (work: SilanWork, sequence: number) => Effect.Effect<void>,
  publishMutation: (owner: SilanOwner, work: SilanWork) => Effect.Effect<void>,
) {
  const load = Effect.fn("SilanService.loadRunWork")(function* (
    job: SilanJob,
    run: NoteRun,
    workId: SilanWorkId,
  ) {
    if (!delegation) return yield* unavailable;
    const authorize = authorizeNoteRun(job, run);
    const owner = yield* authorize;
    const work = yield* delegation.check(Effect.succeed(owner), {
      conversationId: run.conversationId,
      workId,
    });
    return { delegation, authorize, owner, work };
  });

  const candidate = Effect.fn("SilanService.loadRunWorkCandidate")(function* (
    job: SilanJob,
    run: NoteRun,
    workId: SilanWorkId,
  ) {
    const loaded = yield* load(job, run, workId);
    const attempt = loaded.work.delegation;
    const git = attempt?.result?.gitHandoff;
    if (!attempt || !git) return yield* noHandoff;
    return { ...loaded, attempt, git };
  });

  const inspectTarget = Effect.fn("SilanService.inspectRunWorkTarget")(function* (
    owner: SilanOwner,
    work: SilanWork,
  ) {
    if (!execution || work.resource.kind !== "projectWorktree") return undefined;
    const projectId = work.projectId ?? work.resource.projectId;
    const mounted =
      work.spaceId === undefined
        ? yield* spaces.findMountByProjectId(owner, projectId)
        : yield* spaces
            .resolveSpaceMount(owner, { spaceId: work.spaceId, mountId: work.mountId, projectId })
            .pipe(Effect.map((resolved) => (resolved.ok ? resolved.mount : undefined)));
    const repoRoot = mounted?.workspaceRoot
      ? mounted.workspaceRoot
      : work.spaceId === undefined && execution.available.projects
        ? yield* execution
            .listProjects()
            .pipe(
              Effect.map(
                (projects) =>
                  projects.find((entry) => entry.id === projectId && entry.deletedAt === null)
                    ?.workspaceRoot,
              ),
            )
        : undefined;
    if (!repoRoot) return undefined;
    return yield* execution.inspectRepoTargetState({ repoRoot });
  });

  const details = Effect.fn("SilanService.readRunWorkDetails")(function* (
    job: SilanJob,
    run: NoteRun,
    workId: SilanWorkId,
  ) {
    if (!delegation) return undefined;
    const { owner, work } = yield* load(job, run, workId);
    const attempt = work.delegation;
    if (!attempt) return { work, fields: {} };
    const git = attempt.result?.gitHandoff;
    const verification = attempt.result?.verification;
    const currentGate = verification?.gateReceipts?.at(-1);
    const currentEval = verification?.evalReceipts?.at(-1);
    const currentReview = verification?.blindReviewReceipts?.at(-1);
    const priorEffect: Effect.Effect<
      ReadonlyArray<{ readonly attempt: number; readonly result: SilanWorkResult }>,
      SilanWorkError
    > = attempt.attempt > 1 && (!currentGate || !currentEval || !currentReview)
      ? sql<{ readonly attempt: number; readonly result: string }>`
            SELECT attempt, json_extract(delegation_json, '$.result') AS result
            FROM silan_work_delegations
            WHERE work_id = ${work.id} AND attempt < ${attempt.attempt}
              AND json_type(delegation_json, '$.result') = 'object'
            ORDER BY attempt DESC
          `.pipe(
          Effect.map((rows) =>
            rows.flatMap((row) => {
              const result = decodeResult(row.result);
              return Option.isSome(result) ? [{ attempt: row.attempt, result: result.value }] : [];
            }),
          ),
          Effect.mapError(() => new SilanWorkError({ reason: "failed" })),
        )
      : Effect.succeed([]);
    const [target, prior] = yield* Effect.all(
      [
        git
          ? inspectTarget(owner, work).pipe(Effect.orElseSucceed(() => undefined))
          : Effect.undefined,
        priorEffect,
      ],
      { concurrency: 2 },
    );
    const gate = currentGate
      ? {
          receipt: currentGate,
          stale:
            currentGate.headCommit !== git?.headCommit ||
            (currentGate.baseCommit !== undefined && currentGate.baseCommit !== git?.baseCommit),
        }
      : prior
          .flatMap(({ result }) => result.verification?.gateReceipts?.slice(-1) ?? [])
          .map((receipt) => ({ receipt, stale: true }))[0];
    const evaluation =
      currentEval ??
      prior.flatMap(({ result }) => result.verification?.evalReceipts?.slice(-1) ?? [])[0];
    const review =
      currentReview ??
      prior.flatMap(({ result }) => result.verification?.blindReviewReceipts?.slice(-1) ?? [])[0];
    const mergeReceipt = attempt.result?.mergeReceipt;
    const proposal = attempt.result?.mergeProposed;
    const staleProposal = prior.flatMap(({ result }) =>
      result.mergeProposed ? [result.mergeProposed] : [],
    )[0];
    const fields = {
      activeActivity: attempt.progress?.activeActivity ?? null,
      gitHandoff: git
        ? {
            branch: git.branch,
            baseCommit: git.baseCommit,
            headCommit: git.headCommit,
            targetHeadCommit: target?.targetCommit ?? null,
            behindTarget: target
              ? git.baseCommit !== target.targetCommit &&
                mergeReceipt?.mergedCommit !== git.headCommit &&
                target.targetCommit !== git.headCommit
              : null,
            diffStat: git.diffStat,
            dirty: git.dirtyWorktree,
            collectionStatus: git.collectionStatus,
          }
        : null,
      gate: gate ?? null,
      eval: evaluation
        ? {
            receipt: {
              attempt: evaluation.attempt,
              baseCommit: evaluation.baseCommit,
              headCommit: evaluation.headCommit,
              profileId: evaluation.profileId,
              allPassed: evaluation.allPassed,
              exitCode: evaluation.exitCode,
              baselinePassRate: evaluation.baselinePassRate,
              candidatePassRate: evaluation.candidatePassRate,
              summary: evaluation.summary.slice(0, 2_000),
            },
            stale:
              evaluation.attempt !== attempt.attempt ||
              evaluation.headCommit !== git?.headCommit ||
              evaluation.baseCommit !== git?.baseCommit,
          }
        : null,
      blindReview: review
        ? {
            receipt: {
              attempt: review.attempt,
              baseCommit: review.baseCommit,
              headCommit: review.headCommit,
              reviewId: review.reviewId,
              verdict: review.verdict,
              consensusSummary: review.consensusSummary,
              blockingFindings: review.blockingFindings,
              ownerDecisionOptions: review.ownerDecisionOptions,
              ownerDecision: review.ownerDecision,
            },
            stale:
              review.attempt !== attempt.attempt ||
              review.headCommit !== git?.headCommit ||
              review.baseCommit !== git?.baseCommit,
          }
        : null,
      merge: mergeReceipt
        ? {
            status: "merged",
            receipt: mergeReceipt,
            stale: mergeReceipt.mergedCommit !== git?.headCommit,
          }
        : proposal
          ? {
              status: "awaitingClientConfirmation",
              receipt: proposal,
              stale:
                proposal.headCommit !== git?.headCommit ||
                (target !== undefined && proposal.targetHeadCommit !== target.targetCommit),
            }
          : staleProposal
            ? { status: "awaitingClientConfirmation", receipt: staleProposal, stale: true }
            : null,
    };
    return { work, fields };
  });

  const readDiff = Effect.fn("SilanService.readRunWorkDiff")(function* (
    job: SilanJob,
    run: NoteRun,
    { attempt: expectedAttempt, cursor, ...input }: RunDiffInput,
  ) {
    const { delegation, authorize, owner, work, attempt, git } = yield* candidate(
      job,
      run,
      input.workId,
    );
    if (expectedAttempt !== undefined && expectedAttempt !== attempt.attempt)
      return yield* new SilanWorkError({ reason: "invalidResultState" });
    const prefix = input.pathPrefix === undefined ? undefined : canonicalWorkPath(input.pathPrefix);
    const identity = encoder.encode(
      [work.id, attempt.attempt, git.baseCommit, git.headCommit, prefix ?? ""].join("\0"),
    );
    const key = (yield* digest.digestHex(Digest.sha256, identity)).slice(0, 32);
    const cursorParts = cursor?.split(":") ?? [];
    if (cursorParts.length === 2 && cursorParts[0] !== key)
      return yield* new SilanWorkError({ reason: "headCommitMismatch" });
    const offset = cursorParts.at(-1);
    const diff = yield* delegation.readWorkDiff(authorize, {
      ...input,
      ...(offset === undefined ? {} : { cursor: offset }),
      baseCommit: git.baseCommit,
      headCommit: git.headCommit,
    });
    const page = {
      ...diff,
      nextCursor: diff.nextCursor === null ? null : `${key}:${diff.nextCursor}`,
    };
    if (page.byteOffset !== 0) return { ...page, attempt: attempt.attempt };
    const matches = (path: string) =>
      prefix === undefined || path === prefix || path.startsWith(prefix + "/");
    const ids = work.credentialBindings?.map(({ credentialId }) => credentialId) ?? [];
    const secrets =
      ids.length > 0
        ? yield* credentials
            .readSecretsForRedaction(owner, ids)
            .pipe(Effect.orElseSucceed(() => []))
        : [];
    const paths = git.changedEntries.filter(
      ({ path, oldPath }) => matches(path) || (oldPath !== undefined && matches(oldPath)),
    );
    return {
      ...page,
      attempt: attempt.attempt,
      changedFiles: paths.slice(0, 128).map(({ path, oldPath, status }) => ({
        status,
        path: redactCredentialValues(path, secrets),
        ...(oldPath === undefined ? {} : { oldPath: redactCredentialValues(oldPath, secrets) }),
      })),
      changedFilesTruncated: paths.length > 128 || git.collectionStatus !== "complete",
    };
  });

  const steer = Effect.fn("SilanService.steerRunWork")(function* (
    job: SilanJob,
    run: NoteRun,
    commandId: CommandId,
    input: Pick<SilanSteerWorkInput, "workId" | "text">,
  ) {
    const { delegation, authorize, work } = yield* load(job, run, input.workId);
    if (!work.delegation) return yield* new SilanWorkError({ reason: "notRunning" });
    return yield* delegation.steerWork(
      authorize,
      {
        ...input,
        commandId,
        conversationId: run.conversationId,
        expectedRevision: work.revision,
        attempt: work.delegation.attempt,
      },
      publishWork,
    );
  });

  const rework = Effect.fn("SilanService.requestRunWorkRework")(function* (
    job: SilanJob,
    run: NoteRun,
    commandId: CommandId,
    input: RunReworkInput,
  ) {
    const { delegation, authorize, work, attempt, git } = yield* candidate(job, run, input.workId);
    const result = yield* delegation.requestWorkRework(
      authorize,
      {
        ...input,
        commandId,
        conversationId: run.conversationId,
        expectedRevision: work.revision,
        attempt: attempt.attempt,
        expectedHeadCommit: input.expectedHeadCommit ?? git.headCommit,
      },
      publishWork,
      publishLiveEvent,
    );
    return result.result;
  });

  const gate = Effect.fn("SilanService.runRunWorkGate")(function* (
    job: SilanJob,
    run: NoteRun,
    input: RunGateInput,
  ) {
    const { delegation, authorize, git } = yield* candidate(job, run, input.workId);
    return yield* delegation.startWorkGate(
      yield* authorize,
      {
        workId: input.workId,
        headCommit: git.headCommit,
        profileId: input.profileId ?? "default",
        targetPaths: input.targetPaths ?? [],
      },
      publishLiveEvent,
    );
  });

  const runEval = Effect.fn("SilanService.runRunWorkEval")(function* (
    job: SilanJob,
    run: NoteRun,
    input: RunEvalInput,
  ) {
    const { delegation, authorize, git } = yield* candidate(job, run, input.workId);
    return yield* delegation.runWorkEval(
      yield* authorize,
      { ...input, headCommit: git.headCommit },
      publishLiveEvent,
    );
  });

  const review = Effect.fn("SilanService.startRunWorkBlindReview")(function* (
    job: SilanJob,
    run: NoteRun,
    input: RunReviewInput,
  ) {
    const { delegation, authorize, git } = yield* candidate(job, run, input.workId);
    return yield* delegation.startWorkBlindReview(
      yield* authorize,
      { ...input, headCommit: git.headCommit },
      publishLiveEvent,
      run.sessionId,
    );
  });

  const listFileSnapshots = Effect.fn("SilanService.listRunWorkFileSnapshots")(function* (
    job: SilanJob,
    run: NoteRun,
    input: { readonly workId: SilanWorkId },
  ) {
    const { delegation, authorize } = yield* load(job, run, input.workId);
    return yield* delegation.listWorkFileSnapshots(authorize, input);
  });

  const restoreFiles = Effect.fn("SilanService.restoreRunWorkFiles")(function* (
    job: SilanJob,
    run: NoteRun,
    commandId: CommandId,
    input: SilanRestoreWorkFilesInput,
  ) {
    const { delegation, authorize } = yield* load(job, run, input.workId);
    const { result, sequence } = yield* delegation.restoreWorkFiles(authorize, input);
    yield* publishWork(result.work, sequence);
    return result;
  });

  const rebase = Effect.fn("SilanService.rebaseRunWork")(function* (
    job: SilanJob,
    run: NoteRun,
    input: { readonly workId: SilanWorkId },
  ) {
    const { delegation, authorize, owner } = yield* load(job, run, input.workId);
    const result = yield* delegation.rebaseWork(authorize, input);
    if (result.status === "rebased") yield* publishMutation(owner, result.work);
    return result;
  }, Effect.uninterruptible);

  const proposeMerge = Effect.fn("SilanService.proposeRunWorkMerge")(function* (
    job: SilanJob,
    run: NoteRun,
    { workId, expectedHeadCommit }: RunMergeInput,
  ) {
    const { delegation, authorize, owner } = yield* load(job, run, workId);
    const result = yield* delegation.proposeWorkMerge(authorize, { workId, expectedHeadCommit });
    yield* publishMutation(owner, result.work);
    return result;
  }, Effect.uninterruptible);

  return {
    details,
    readDiff,
    steer,
    rework,
    gate,
    runEval,
    review,
    listFileSnapshots,
    restoreFiles,
    rebase,
    proposeMerge,
  };
}
