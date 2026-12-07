import { type AuthSessionId, CommandId } from "@t3tools/contracts";
import {
  SilanWorkValidationKind,
  SilanWorkValidationProgress as ProgressSchema,
} from "@t3tools/contracts/silan/delegation";
import { SilanCredentialId } from "@t3tools/contracts/silan/credentials";
import {
  SILAN_WORK_MAX_REPAIR_NOTE_LENGTH,
  SilanStartWorkBlindReviewInput,
  SilanWork,
  SilanWorkBlindReviewCheckpoint,
  SilanWorkBlindReviewReceipt,
  SilanWorkEvalReceipt,
  type SilanDecideWorkBlindReviewInput,
  type SilanRunWorkEvalInput,
  type SilanRunWorkGateProfileInput,
  type SilanWorkId,
  type SilanWorkValidationStatus,
  type SilanWorkValidationTarget,
} from "@t3tools/contracts/silan/work";
import * as Config from "effect/Config";
import * as Option from "effect/Option";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import type * as KeyedLock from "@t3tools/shared/KeyedLock";

import { redactCredentialValues, type SilanCredentials } from "../foundation/SilanCredentials.ts";
import type { SilanOwner } from "../foundation/SilanStore.ts";
import type { SilanModelDriver } from "../model/SilanModelDriver.ts";
import type { SilanLiveEvent } from "../runtime/service/shared.ts";
import {
  formatFindingsAsReworkPrompt,
  makeWorkBlindReview,
  type ReviewSeatExecutor,
} from "./bots/workBlindReview.ts";
import { fail, failed, type Notify } from "./delegation/workAttemptModel.ts";
import type { makeWorkAttemptStore } from "./delegation/workAttemptStore.ts";
import type { makeWorkStart } from "./delegation/workStart.ts";
import type { makeWorkCoordinatorEvents } from "./policy/workCoordinatorEvents.ts";
import { parseJsonRecord, runHostGit, type makeWorkHostGateRunner } from "./workHostGateRunner.ts";
import { makeWorkHostGateJobManager, type WorkHostGateProgress } from "./workValidationJob.ts";
import { makeWorkHostEvalRunner } from "./workHostEvalRunner.ts";

type Publish = (event: SilanLiveEvent) => Effect.Effect<void>;
type Kind = SilanWorkValidationTarget["kind"];
type Progress = typeof ProgressSchema.Type;
type Report = (phase: Progress["phase"], logTail?: string) => void;
const workJson = Schema.fromJsonString(SilanWork);
const decodeWork = Schema.decodeSync(workJson);
const decodeReviewInput = Schema.decodeUnknownEffect(SilanStartWorkBlindReviewInput);
const decodeCheckpoint = Schema.decodeUnknownOption(SilanWorkBlindReviewCheckpoint);
const decodeProgress = Schema.decodeUnknownOption(ProgressSchema);
const decodeEvalReceipt = Schema.decodeEffect(SilanWorkEvalReceipt);
const decodeReviewReceipt = Schema.decodeUnknownEffect(SilanWorkBlindReviewReceipt);
const encodeJobJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const evalProfilesConfig = Config.String("SILAN_WORK_EVAL_PROFILES").pipe(Config.option);
const decodeCredentialId = Schema.decodeUnknownOption(SilanCredentialId);
const receiptLimit = 8;

export function makeWorkValidation(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly scope: Scope.Scope;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly lock: KeyedLock.KeyedLock<SilanWorkId>;
  readonly credentials: SilanCredentials["Service"] | undefined;
  readonly model: SilanModelDriver["Service"] | undefined;
  readonly hostGate: ReturnType<typeof makeWorkHostGateRunner>;
  readonly coordinator: ReturnType<typeof makeWorkCoordinatorEvents>;
  readonly attempts: Pick<
    ReturnType<typeof makeWorkAttemptStore>,
    "latest" | "save" | "loadRedactionSecrets"
  >;
  readonly requestWorkRework: ReturnType<typeof makeWorkStart>["requestWorkRework"];
  readonly nextSequence: (
    owner: SilanOwner,
    now: string,
  ) => Effect.Effect<number, import("effect/sql/SqlError").SqlError>;
  readonly resolveSession: (
    sessionId: AuthSessionId,
  ) => Effect.Effect<
    SilanOwner,
    import("@t3tools/contracts/silan/protocol").SilanAccessDeniedError
  >;
}) {
  const { sql, path, scope, attempts, lock } = deps;
  const jobs = {
    gate: makeWorkHostGateJobManager(),
    eval: makeWorkHostGateJobManager(),
    blindReview: makeWorkHostGateJobManager(),
  };
  const blindReview = makeWorkBlindReview();

  const readOwned = Effect.fn("SilanWorkValidation.readOwned")(function* (
    owner: SilanOwner,
    id: SilanWorkId,
  ) {
    const [row] = yield* sql<{ readonly json: string }>`
      SELECT work_json AS json FROM silan_work WHERE id = ${id}
        AND environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND principal_id = ${owner.principalId}
    `;
    if (!row) return yield* fail("notFound");
    const work = decodeWork(row.json);
    const attempt = yield* attempts.latest(work.id);
    return { work, attempt };
  });

  const readCandidate = Effect.fn("SilanWorkValidation.readCandidate")(function* (
    owner: SilanOwner,
    id: SilanWorkId,
    expectedHead?: string,
  ) {
    const { work, attempt } = yield* readOwned(owner, id);
    const result = attempt?.delegation.result;
    const git = result?.gitHandoff;
    if (!attempt || !result || !git || work.resource.kind !== "projectWorktree")
      return yield* fail("gitHandoffUnavailable");
    if (work.status === "revoked" || result.mergeReceipt || attempt.pendingMerge)
      return yield* fail("invalidResultState");
    if (expectedHead !== undefined && git.headCommit !== expectedHead)
      return yield* fail("headCommitMismatch");
    if (git.dirtyWorktree || git.branch === null || git.baseCommit === git.headCommit)
      return yield* fail("invalidResultState");
    return {
      work: { ...work, delegation: attempt.delegation },
      attempt,
      candidate: {
        workId: work.id,
        attempt: attempt.delegation.attempt,
        workspaceRoot: attempt.directory,
        mountId: work.mountId ?? work.resource.projectId,
        spaceId: work.spaceId ?? null,
        baseCommit: git.baseCommit,
        headCommit: git.headCommit,
        targetBranch: work.baseRef ?? git.branch,
        goal: work.goal,
        acceptanceCriteria: work.acceptance?.map((criterion) => criterion.description) ?? [],
      },
    };
  });

  type Candidate = Effect.Success<ReturnType<typeof readCandidate>>;
  type JobState = {
    readonly id: string;
    readonly progress: Progress;
    readonly input?: SilanStartWorkBlindReviewInput;
    readonly sessionId?: AuthSessionId;
    readonly checkpoint?: unknown;
    readonly headCommit: string;
    readonly baseCommit?: string;
  };
  const jobPath = (kind: Kind) => `$.validationJobs.${kind}`;
  const writeState = (source: Candidate, kind: Kind, state: JobState) => sql`
    UPDATE silan_work_delegations SET delegation_json =
      json_set(json_set(delegation_json, '$.validationJobs', COALESCE(json_extract(delegation_json, '$.validationJobs'), json('{}'))), ${jobPath(kind)}, json(${encodeJobJson(state)}))
    WHERE work_id = ${source.work.id} AND attempt = ${source.candidate.attempt}
  `;

  const status = Effect.fn("SilanWorkValidation.status")(
    function* (owner: SilanOwner, { kind, workId }: SilanWorkValidationTarget) {
      const { work, attempt } = yield* readOwned(owner, workId);
      const stored =
        attempt === undefined
          ? undefined
          : parseJsonRecord(parseJsonRecord(attempt.json)?.validationJobs)?.[kind];
      const storedState = parseJsonRecord(stored);
      const decoded = decodeProgress(storedState?.progress);
      const handoff = attempt?.delegation.result?.gitHandoff;
      const storedProgress =
        handoff &&
        storedState?.headCommit === handoff.headCommit &&
        (storedState.baseCommit === undefined || storedState.baseCommit === handoff.baseCommit)
          ? Option.getOrNull(decoded)
          : null;
      const progress =
        storedProgress?.status === "running"
          ? { ...storedProgress, ...jobs[kind].current(workId) }
          : storedProgress;
      return {
        kind,
        progress,
        work: attempt ? { ...work, delegation: attempt.delegation } : work,
      } satisfies SilanWorkValidationStatus;
    },
    Effect.catchTags({ SqlError: failed }),
  );

  const cancel = Effect.fn("SilanWorkValidation.cancel")(function* (
    owner: SilanOwner,
    target: SilanWorkValidationTarget,
  ) {
    const interrupt = yield* lock.withLock(
      target.workId,
      status(owner, target).pipe(
        Effect.map(() => jobs[target.kind].interruptCurrent(target.workId)),
      ),
    );
    yield* interrupt;
    return yield* status(owner, target);
  });

  const recordReceipt = Effect.fn("SilanWorkValidation.recordReceipt")(function* (
    owner: SilanOwner,
    source: Candidate,
    change:
      | { readonly eval: SilanWorkEvalReceipt }
      | { readonly blindReview: SilanWorkBlindReviewReceipt },
  ) {
    const { work, attempt, candidate } = yield* readCandidate(
      owner,
      source.work.id,
      source.candidate.headCommit,
    );
    if (
      candidate.attempt !== source.candidate.attempt ||
      candidate.baseCommit !== source.candidate.baseCommit
    )
      return yield* fail("headCommitMismatch");
    const result = attempt.delegation.result;
    if (!result) return yield* fail("invalidResultState");
    const verification = result.verification ?? {
      criteria: [],
      status: result.status === "awaitingVerification" ? ("executed" as const) : result.status,
      at: DateTime.formatIso(yield* DateTime.now),
      experience: result.experience,
    };
    const updated =
      "eval" in change
        ? {
            ...verification,
            evalReceipts: [
              ...(verification.evalReceipts ?? []).slice(1 - receiptLimit),
              change.eval,
            ],
          }
        : {
            ...verification,
            blindReviewReceipts: [
              ...(verification.blindReviewReceipts ?? [])
                .filter((entry) => entry.reviewId !== change.blindReview.reviewId)
                .slice(1 - receiptLimit),
              change.blindReview,
            ],
          };
    const delegation = { ...attempt.delegation, result: { ...result, verification: updated } };
    yield* attempts.save(work.id, delegation, attempt.providerSequence);
    return { ...work, delegation };
  });

  const publishProgress = Effect.fn("SilanWorkValidation.publishProgress")(function* (
    owner: SilanOwner,
    work: SilanWork,
    progress: Progress,
    kind: Kind,
    publish: Publish,
  ) {
    const sequence = yield* deps
      .nextSequence(owner, DateTime.formatIso(yield* DateTime.now))
      .pipe(Effect.orDie);
    yield* publish({
      type: "workChanged",
      conversationId: work.conversationId,
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      sequence,
      validation: { ...progress, kind },
    });
  });

  type Receipt =
    | { readonly eval: SilanWorkEvalReceipt }
    | { readonly blindReview: SilanWorkBlindReviewReceipt }
    | { readonly gatePassed: boolean };

  const startJob = Effect.fn("SilanWorkValidation.startJob")(
    function* (
      owner: SilanOwner,
      source: Candidate,
      kind: Kind,
      publish: Publish,
      run: (
        state: JobState,
        report: Report,
      ) => Effect.Effect<
        Receipt,
        | import("@t3tools/contracts/silan/work").SilanWorkError
        | import("@t3tools/contracts/silan/protocol").SilanAccessDeniedError
        | import("@t3tools/contracts/silan/protocol").SilanModelError
      >,
      persisted?: Pick<JobState, "input" | "sessionId" | "checkpoint" | "id">,
    ) {
      const { work, candidate } = source;
      return yield* lock.withLock(
        work.id,
        Effect.gen(function* () {
          if (jobs[kind].current(work.id)) return yield* fail("alreadyRunning");
          const current = yield* readCandidate(owner, work.id, candidate.headCommit);
          if (
            current.candidate.attempt !== candidate.attempt ||
            current.candidate.baseCommit !== candidate.baseCommit
          )
            return yield* fail("headCommitMismatch");
          const identity = {
            attempt: candidate.attempt,
            baseCommit: candidate.baseCommit,
            headCommit: candidate.headCommit,
          };
          const progress: Progress = {
            workId: work.id,
            ...identity,
            phase: "preparing",
            status: "running",
            logTail: "",
          };
          const id = persisted?.id ?? (yield* deps.random.uuidV4());
          const state: JobState = { ...persisted, id, progress, ...identity };
          yield* writeState(source, kind, state);
          yield* publishProgress(owner, work, progress, kind, publish);
          const progressQueue = yield* Queue.sliding<WorkHostGateProgress>(8);
          yield* jobs[kind].start(
            scope,
            work.id,
            (report) =>
              Effect.scoped(
                Effect.gen(function* () {
                  yield* Effect.forever(
                    Queue.take(progressQueue).pipe(
                      Effect.flatMap((entry) =>
                        publishProgress(owner, work, { ...entry, ...identity }, kind, publish),
                      ),
                    ),
                  ).pipe(Effect.forkScoped);
                  return yield* run(state, report);
                }),
              ).pipe(
                Effect.onExit((exit) =>
                  lock
                    .withLock(
                      work.id,
                      Effect.gen(function* () {
                        const finalProgress = yield* sql
                          .withTransaction(
                            Effect.gen(function* () {
                              const current = yield* readOwned(owner, work.id);
                              const currentResult = current.attempt?.delegation.result;
                              const currentGit = currentResult?.gitHandoff;
                              const fresh =
                                current.attempt?.delegation.attempt === candidate.attempt &&
                                !current.attempt.pendingMerge &&
                                current.work.status !== "revoked" &&
                                !currentResult?.mergeReceipt &&
                                currentGit?.headCommit === candidate.headCommit &&
                                currentGit.baseCommit === candidate.baseCommit;
                              const finished: Progress = {
                                ...(jobs[kind].current(work.id) ?? progress),
                                ...identity,
                                phase: "finished",
                                status:
                                  !fresh || Exit.hasInterrupts(exit)
                                    ? "cancelled"
                                    : Exit.isSuccess(exit)
                                      ? "completed"
                                      : "failed",
                              };
                              let updated =
                                fresh && current.attempt
                                  ? { ...current.work, delegation: current.attempt.delegation }
                                  : work;
                              let outcome: "passed" | "failed" | "completed" | "cancelled" =
                                finished.status === "cancelled" ? "cancelled" : "failed";
                              if (Exit.isSuccess(exit) && fresh) {
                                const receipt = exit.value;
                                if ("gatePassed" in receipt)
                                  outcome = receipt.gatePassed ? "passed" : "failed";
                                else {
                                  updated = yield* recordReceipt(owner, source, receipt);
                                  outcome =
                                    "eval" in receipt
                                      ? receipt.eval.allPassed
                                        ? "passed"
                                        : "failed"
                                      : "completed";
                                }
                              }
                              yield* writeState(source, kind, {
                                id,
                                ...identity,
                                progress: finished,
                              });
                              yield* deps.coordinator.finishValidation(updated, kind, id, outcome);
                              return finished;
                            }),
                          )
                          .pipe(Effect.orDie);
                        yield* publishProgress(owner, work, finalProgress, kind, publish);
                        yield* deps.coordinator.notifyCoordinatorEvents;
                      }),
                    )
                    .pipe(Effect.ensuring(Queue.shutdown(progressQueue))),
                ),
              ),
            (entry) => {
              if (entry.status === "running" && (entry.phase !== "preparing" || entry.logTail)) {
                Queue.offerUnsafe(progressQueue, entry);
              }
            },
          );
          return { kind, work, progress } satisfies SilanWorkValidationStatus;
        }).pipe(Effect.uninterruptible),
      );
    },
    Effect.catchTags({ SqlError: failed }),
  );

  const startGate = Effect.fn("SilanWorkValidation.startGate")(
    function* (owner: SilanOwner, input: SilanRunWorkGateProfileInput, publish: Publish) {
      const source = yield* readCandidate(owner, input.workId, input.headCommit);
      return yield* startJob(owner, source, "gate", publish, (_state, report) =>
        Effect.scoped(
          Effect.gen(function* () {
            const job = yield* deps.hostGate.start(yield* Effect.scope, owner, input, (entry) => {
              if (entry.phase !== "finished") report(entry.phase, entry.logTail);
            });
            const { receipt } = yield* job.awaitResult;
            return { gatePassed: receipt.allPassed };
          }),
        ),
      );
    },
    Effect.catchTags({ SqlError: failed }),
  );

  const startEval = Effect.fn("SilanWorkValidation.startEval")(
    function* (owner: SilanOwner, input: SilanRunWorkEvalInput, publish: Publish) {
      if (!deps.credentials) return yield* fail("credentialDenied");
      const source = yield* readCandidate(owner, input.workId, input.headCommit);
      const roots = yield* sql<{ readonly workspaceRoot: string }>`
      SELECT workspace_root AS workspaceRoot FROM silan_space_mounts
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND space_id = ${source.candidate.spaceId} AND needs_relink = 0 AND workspace_root IS NOT NULL
    `;
      const profiles = parseJsonRecord(
        Option.getOrUndefined(
          yield* evalProfilesConfig.pipe(Effect.orElseSucceed(() => Option.none())),
        ),
      );
      const profile = parseJsonRecord(
        Object.hasOwn(profiles ?? {}, input.profileId) ? profiles?.[input.profileId] : undefined,
      );
      const configuredCredential = decodeCredentialId(profile?.credentialId);
      if (
        !profile ||
        typeof profile.scriptPath !== "string" ||
        !path.isAbsolute(profile.scriptPath) ||
        !Array.isArray(profile.caseIds) ||
        !input.caseIds.every((entry) => (profile.caseIds as unknown[]).includes(entry))
      )
        return yield* fail("invalidInputs", "Unknown eval profile or case.");
      if (configuredCredential._tag !== "Some" || configuredCredential.value !== input.credentialId)
        return yield* fail("credentialDenied");
      const { scriptPath, shards } = profile;
      if (typeof shards !== "number")
        return yield* fail("invalidInputs", "Invalid eval shard count.");
      yield* deps.credentials
        .validateBinding(owner, {
          credentialId: input.credentialId,
          target: "work",
          spaceId: source.candidate.spaceId,
        })
        .pipe(Effect.mapError(() => fail("credentialDenied")));
      const runner = makeWorkHostEvalRunner({
        fs: deps.fs,
        path,
        random: deps.random,
        credentials: deps.credentials,
        resolveProfile: () =>
          Effect.succeed({
            profile: {
              id: input.profileId,
              scriptPath,
              caseIds: input.caseIds,
              credentialId: input.credentialId,
              shards,
            },
            authorizedMountRoots: roots.map((row) => row.workspaceRoot),
          }),
      });
      return yield* startJob(owner, source, "eval", publish, (_state, report) =>
        Effect.scoped(
          Effect.gen(function* () {
            const job = yield* runner.start(
              yield* Effect.scope,
              owner,
              source.candidate,
              input.profileId,
              (entry) => {
                if (entry.phase !== "finished") report(entry.phase, entry.logTail);
              },
            );
            const receipt = yield* job.awaitResult;
            return {
              eval: yield* decodeEvalReceipt(receipt).pipe(
                Effect.mapError(() => fail("invalidEvidence")),
              ),
            };
          }),
        ),
      );
    },
    Effect.catchTags({ SqlError: failed }),
  );

  const startReview = Effect.fn("SilanWorkValidation.startReview")(
    function* (
      owner: SilanOwner,
      input: SilanStartWorkBlindReviewInput,
      publish: Publish,
      sessionId?: AuthSessionId,
      resume?: JobState,
    ) {
      if (!deps.model) return yield* fail("providerUnavailable");
      const model = deps.model;
      const source = yield* readCandidate(
        owner,
        input.workId,
        resume?.headCommit ?? input.headCommit,
      );
      if (!source.work.categories.includes("read")) return yield* fail("invalidScope");
      if (resume?.baseCommit !== undefined && resume.baseCommit !== source.candidate.baseCommit)
        return yield* fail("headCommitMismatch");
      if (
        new Set(input.seats.map(({ seatId }) => seatId)).size !== input.seats.length ||
        new Set(input.seats.map(({ instanceId, model }) => JSON.stringify([instanceId, model])))
          .size !== input.seats.length
      )
        return yield* fail("invalidInputs", "Reviewer seats must have different model selections.");
      const seats = yield* Effect.forEach(input.seats, (seat) =>
        Effect.gen(function* () {
          const binding = yield* (model.bindConnection?.(seat.instanceId) ?? model.binding).pipe(
            Effect.mapError(() => fail("providerUnavailable")),
          );
          if (binding.selection.instanceId !== seat.instanceId)
            return yield* fail("providerUnavailable");
          return { ...seat, binding } satisfies ReviewSeatExecutor;
        }),
      );
      const secrets = yield* attempts.loadRedactionSecrets(
        owner,
        source.work,
        source.attempt.delegation.threadId,
      );
      const checkpoint = decodeCheckpoint(resume?.checkpoint);
      const targetBranch =
        source.work.baseRef ??
        (yield* runHostGit(source.candidate.workspaceRoot, [
          "for-each-ref",
          "--format=%(refname:short)",
          "--points-at",
          source.candidate.baseCommit,
          "refs/heads",
        ]).pipe(Effect.orElseSucceed(() => "")))
          .trim()
          .split("\n")[0] ??
        source.candidate.targetBranch;
      return yield* startJob(
        owner,
        source,
        "blindReview",
        publish,
        (state, report) =>
          blindReview
            .review({
              candidate: {
                ...source.candidate,
                targetBranch: targetBranch || source.candidate.targetBranch,
              },
              seats,
              redactText: (text) => redactCredentialValues(text, secrets),
              ...(checkpoint._tag === "Some" ? { resume: checkpoint.value } : {}),
              saveCheckpoint: (value) =>
                writeState(source, "blindReview", { ...state, checkpoint: value }).pipe(
                  Effect.asVoid,
                  Effect.catchTags({ SqlError: failed }),
                ),
            })
            .pipe(
              Effect.tap(() => Effect.sync(() => report("tests"))),
              Effect.flatMap((receipt) =>
                decodeReviewReceipt({
                  ...receipt,
                  reviewId: state.id,
                }).pipe(
                  Effect.map((blindReview) => ({ blindReview })),
                  Effect.mapError(() => fail("invalidEvidence")),
                ),
              ),
            ),
        {
          id: resume?.id ?? (yield* deps.random.uuidV4()),
          input,
          ...(sessionId === undefined ? {} : { sessionId }),
          ...(resume?.checkpoint === undefined ? {} : { checkpoint: resume.checkpoint }),
        },
      );
    },
    Effect.catchTags({ SqlError: failed }),
  );

  const decideReview = Effect.fn("SilanWorkValidation.decideReview")(
    function* (
      owner: SilanOwner,
      input: SilanDecideWorkBlindReviewInput,
      notify: Notify,
      publish: Publish,
    ) {
      const source = yield* readCandidate(owner, input.workId, input.headCommit);
      if (source.work.conversationId !== input.conversationId) return yield* fail("notFound");
      if (
        source.work.revision !== input.expectedRevision ||
        source.candidate.attempt !== input.attempt
      )
        return yield* fail("revisionConflict");
      const receipt = source.work.delegation.result?.verification?.blindReviewReceipts?.at(-1);
      if (
        !receipt ||
        receipt.reviewId !== input.reviewId ||
        receipt.headCommit !== input.headCommit
      )
        return yield* fail("invalidResultState");
      const { decision } = input;
      if (decision.kind === "rework") {
        if (!receipt.blockingFindings.length) return yield* fail("invalidResultState");
        const { result } = yield* deps.requestWorkRework(
          Effect.succeed(owner),
          {
            workId: input.workId,
            conversationId: input.conversationId,
            attempt: input.attempt,
            expectedRevision: input.expectedRevision,
            commandId: CommandId.make(`${input.commandId}:rework`),
            expectedHeadCommit: input.headCommit,
            instructions: formatFindingsAsReworkPrompt(receipt)
              .slice(0, SILAN_WORK_MAX_REPAIR_NOTE_LENGTH)
              .replace(/[\uD800-\uDBFF]$/u, ""),
            blindReviewId: receipt.reviewId,
          },
          notify,
          publish,
        );
        return result.work;
      }
      if (
        receipt.verdict !== "needs_owner_decision" ||
        !receipt.ownerDecisionOptions.some((option) => option.id === decision.optionId)
      )
        return yield* fail("invalidInputs");
      const updated = yield* lock.withLock(
        input.workId,
        sql.withTransaction(
          Effect.gen(function* () {
            const current = yield* readCandidate(owner, input.workId, input.headCommit);
            const currentReceipt =
              current.work.delegation.result?.verification?.blindReviewReceipts?.at(-1);
            if (
              current.work.revision !== input.expectedRevision ||
              current.candidate.attempt !== input.attempt ||
              currentReceipt?.reviewId !== input.reviewId
            )
              return yield* fail("revisionConflict");
            if (currentReceipt.ownerDecision === decision.optionId) return current.work;
            if (currentReceipt.ownerDecision !== undefined)
              return yield* fail("invalidResultState");
            const work = yield* recordReceipt(owner, current, {
              blindReview: { ...currentReceipt, ownerDecision: decision.optionId },
            });
            yield* deps.coordinator.finishValidation(
              work,
              "blindReview",
              `${receipt.reviewId}:${decision.optionId}`,
              "completed",
            );
            return work;
          }),
        ),
      );
      yield* deps.coordinator.notifyCoordinatorEvents;
      return updated;
    },
    Effect.catchTags({ SqlError: failed }),
  );

  const recover = Effect.fn("SilanWorkValidation.recover")(function* (publish: Publish) {
    const rows = yield* sql<{
      readonly owner: string;
      readonly json: string;
      readonly attempt: number;
      readonly environmentId: SilanOwner["environmentId"];
      readonly ownerScope: SilanOwner["ownerScope"];
      readonly principalId: SilanOwner["principalId"];
    }>`
      SELECT w.work_json AS owner, d.delegation_json AS json, d.attempt, w.environment_id AS environmentId,
        w.owner_scope AS ownerScope, w.principal_id AS principalId
      FROM silan_work_delegations d JOIN silan_work w ON w.id = d.work_id
      WHERE json_type(d.delegation_json, '$.validationJobs') = 'object'
        AND EXISTS (SELECT 1 FROM json_each(d.delegation_json, '$.validationJobs')
          WHERE json_extract(value, '$.progress.status') = 'running')
    `;
    for (const row of rows) {
      const work = decodeWork(row.owner);
      const states = parseJsonRecord(parseJsonRecord(row.json)?.validationJobs);
      for (const kind of SilanWorkValidationKind.literals) {
        const stored = parseJsonRecord(states?.[kind]);
        if (parseJsonRecord(stored?.progress)?.status !== "running" || jobs[kind].current(work.id))
          continue;
        const id = typeof stored?.id === "string" ? stored.id : `interrupted:${row.attempt}`;
        if (
          kind === "blindReview" &&
          typeof stored?.sessionId === "string" &&
          typeof stored.headCommit === "string" &&
          (yield* attempts.latest(work.id))?.delegation.attempt === row.attempt
        ) {
          const restored = yield* Effect.gen(function* () {
            const sessionId = stored.sessionId as AuthSessionId;
            const owner = yield* deps.resolveSession(sessionId);
            if (
              owner.environmentId !== row.environmentId ||
              owner.ownerScope !== row.ownerScope ||
              owner.principalId !== row.principalId
            )
              return false;
            const input = yield* decodeReviewInput(stored.input);
            if (input.workId !== work.id) return false;
            yield* startReview(owner, input, publish, sessionId, {
              id,
              input,
              sessionId,
              headCommit: String(stored.headCommit),
              ...(typeof stored.baseCommit === "string" ? { baseCommit: stored.baseCommit } : {}),
              checkpoint: stored.checkpoint,
              progress: { workId: work.id, phase: "preparing", status: "running", logTail: "" },
            });
            return true;
          }).pipe(Effect.orElseSucceed(() => false));
          if (restored) continue;
        }
        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`
            UPDATE silan_work_delegations SET delegation_json = json_set(delegation_json,
              ${jobPath(kind)}, json(${encodeJobJson({
                id,
                headCommit: stored?.headCommit,
                baseCommit: stored?.baseCommit,
                progress: {
                  workId: work.id,
                  attempt: row.attempt,
                  baseCommit: stored?.baseCommit,
                  headCommit: stored?.headCommit,
                  phase: "finished",
                  status: "failed",
                  logTail: "Interrupted by server restart.",
                },
              })}))
            WHERE work_id = ${work.id} AND attempt = ${row.attempt}
          `;
            const current = yield* attempts.latest(work.id);
            yield* deps.coordinator.finishValidation(
              current?.delegation.attempt === row.attempt
                ? { ...work, delegation: current.delegation }
                : work,
              kind,
              id,
              "failed",
            );
          }),
        );
      }
    }
    yield* deps.coordinator.notifyCoordinatorEvents;
  });

  return { status, cancel, startGate, startEval, startReview, decideReview, recover };
}
