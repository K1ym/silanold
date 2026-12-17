import { CommandId } from "@t3tools/contracts";
import { publishWorkLifecycle } from "../policy/workLifecycle.ts";
import type { SilanWorkerScheduler } from "../SilanWorkerScheduler.ts";
import {
  SilanWork,
  SilanWorkDelegation,
  type SilanReadWorkFile,
  type SilanRecordWorkJudgement,
  type SilanWorkAttemptInput,
  type SilanWorkVerificationRecord,
  type SilanWorkId,
} from "@t3tools/contracts/silan/work";
import { type SilanConversationId } from "@t3tools/contracts/silan/domain";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { redactCredentialValues } from "../../foundation/SilanCredentials.ts";
import { SilanStore } from "../../foundation/SilanStore.ts";
import { SilanExperiences } from "../../memory/SilanExperiences.ts";
import { SilanBotService } from "../SilanBotService.ts";
import { SilanWorkPolicy } from "../SilanWorkPolicy.ts";
import * as SilanResultVerifier from "../SilanResultVerifier.ts";
import type * as SilanExecutionPort from "../port/SilanExecutionPort.ts";
import {
  autoCommitWorktreeBranch,
  hasWorkBranchCommitAhead,
  workRequestsGitCommit,
} from "../workGitAutoCommit.ts";
import type * as WorkLock from "@t3tools/shared/KeyedLock";
import { type Authorize, type Notify, fail, failed } from "./workAttemptModel.ts";
import { type makeWorkAttemptStore } from "./workAttemptStore.ts";

export function makeWorkResults({
  store,
  policy,
  execution,
  experiences,
  sql,
  scheduler,
  loadRedactionSecrets,
  lock,
  bots,
  latest,
  save,
}: {
  store: SilanStore["Service"];
  policy: SilanWorkPolicy["Service"];
  execution: SilanExecutionPort.SilanExecutionPort["Service"];
  experiences: SilanExperiences["Service"];
  sql: SqlClient.SqlClient;
  scheduler: SilanWorkerScheduler["Service"];
  bots: SilanBotService["Service"] | undefined;
  loadRedactionSecrets: ReturnType<typeof makeWorkAttemptStore>["loadRedactionSecrets"];
  lock: WorkLock.KeyedLock<SilanWorkId>;
  latest: ReturnType<typeof makeWorkAttemptStore>["latest"];
  save: ReturnType<typeof makeWorkAttemptStore>["save"];
}) {
  const loadResult = Effect.fn("SilanDelegationService.loadResult")(function* (
    authorize: Authorize,
    input: Omit<SilanWorkAttemptInput, "commandId">,
  ) {
    const { work } = yield* policy.get(authorize, input);
    if (work.revision !== input.expectedRevision) return yield* fail("revisionConflict");
    const row = yield* latest(work.id);
    const result = row?.delegation.result;
    if (!row || row.delegation.attempt !== input.attempt || !result)
      return yield* fail("invalidResultState");
    return { work, row, result };
  });

  const readFile = Effect.fn("SilanDelegationService.readFile")(
    function* (
      authorize: Authorize,
      input: SilanReadWorkFile & { readonly conversationId: SilanConversationId },
    ) {
      const { work, row, result } = yield* loadResult(authorize, input);
      const owner = yield* authorize;
      const directory = yield* policy.resultDirectory(owner, work.id, row.directory, {
        allowCompleted: true,
      });
      const file = yield* SilanResultVerifier.readWorkFile(directory, result.files, input.path);
      yield* loadResult(authorize, input);
      yield* policy.readApproval(owner, work.id, { allowCompleted: true });
      if (work.credentialBindings !== undefined && work.credentialBindings.length > 0) {
        const redactionSecrets = yield* loadRedactionSecrets(owner, work, row.delegation.threadId);
        if (redactionSecrets.length > 0) {
          return { ...file, text: redactCredentialValues(file.text, redactionSecrets) };
        }
      }
      return file;
    },
    (effect, _authorize, input) =>
      lock
        .withLock(input.workId, scheduler.withBackground(effect))
        .pipe(Effect.catchTags({ SqlError: failed })),
  );

  const updateResult = Effect.fn("SilanDelegationService.updateResult")(
    function* (
      authorize: Authorize,
      input: SilanWorkAttemptInput,
      change:
        | { readonly operation: "verifyWork" }
        | { readonly operation: "recordJudgement"; readonly judgement: SilanRecordWorkJudgement }
        | { readonly operation: "acceptWork" | "rejectWork" },
    ) {
      const accepting = change.operation === "acceptWork";
      const rejecting = change.operation === "rejectWork";
      const prepare = Effect.gen(function* () {
        const { work, row, result } = yield* loadResult(authorize, input);
        if (row.pendingMerge) return yield* fail("invalidResultState");
        if (
          !work.acceptance ||
          result.status === "userAccepted" ||
          result.status === "userRejected"
        )
          return yield* fail("invalidResultState");
        const judgement = change.operation === "recordJudgement" ? change.judgement : undefined;
        if (judgement) {
          const criterion = work.acceptance[judgement.criterion];
          if (!criterion || criterion.check) return yield* fail("invalidResultState");
        }
        // The user decides a flagged result the same way as any other: reject
        // directly, or verify it before accepting. Verification and repair
        // stay open so the flag is disclosed, not a dead end.
        if (
          (accepting || rejecting) &&
          result.status !== "verified" &&
          result.status !== "verificationFailed" &&
          !(rejecting && result.status === "boundaryViolation")
        )
          return yield* fail("invalidResultState");

        const criteria = result.verification?.criteria ?? [];
        if (rejecting) {
          if (work.status === "revoked") return yield* fail("notApproved");
          return { criteria, autoCommitted: undefined };
        }
        const owner = yield* authorize;
        const directory = yield* policy.resultDirectory(owner, work.id, row.directory, {
          allowExpired: accepting,
        });
        const verifiedCriteria = yield* SilanResultVerifier.verifyCriteria(
          directory,
          result.files,
          work.acceptance,
          criteria,
          judgement,
        );
        // When all acceptance checks pass on an isolated worktree branch that
        // still has dirty/untracked files with 0 commits ahead of baseCommit,
        // auto-commit them onto `silan/work/*` so mergeWorkFastForward has a real commit.
        let autoCommitted:
          | {
              readonly files: typeof result.files;
              readonly filesTruncated: boolean;
              readonly gitHandoff?: typeof result.gitHandoff;
            }
          | undefined;
        if (
          work.resource.kind === "projectWorktree" &&
          verifiedCriteria.every((item) => item.status === "pass") &&
          result.gitHandoff?.dirtyWorktree &&
          result.gitHandoff.aheadCount === 0
        ) {
          const outcome = yield* autoCommitWorktreeBranch({
            execution,
            work,
            directory,
            gitHandoff: result.gitHandoff,
          });
          if (outcome.committed) {
            autoCommitted = {
              files: outcome.files,
              filesTruncated: outcome.filesTruncated,
              ...(outcome.gitHandoff === undefined ? {} : { gitHandoff: outcome.gitHandoff }),
            };
          }
        }
        return { criteria: verifiedCriteria, autoCommitted };
      });
      const committed = yield* store.commitWork(
        authorize,
        change.operation,
        input.commandId,
        [input.conversationId, input.workId, input.expectedRevision, input.attempt, change],
        Effect.fn("SilanDelegationService.updateResult.apply")(function* (owner, now, prepared) {
          const { work, row, result } = yield* loadResult(authorize, input);
          const preparedResult = yield* prepared;
          if (!preparedResult) return yield* Effect.die("Missing Silan Work verification");
          const { criteria: rawCriteria, autoCommitted } = preparedResult;
          if (!rejecting) yield* policy.readApproval(owner, work.id, { allowExpired: accepting });
          const redactionSecrets =
            (work.credentialBindings?.length ?? 0) > 0
              ? yield* loadRedactionSecrets(owner, work, row.delegation.threadId)
              : [];
          const criteria =
            redactionSecrets.length > 0
              ? redactCredentialValues(rawCriteria, redactionSecrets)
              : rawCriteria;
          const effectiveGitHandoff = autoCommitted?.gitHandoff ?? result.gitHandoff;
          const missingRequiredGitCommit =
            !rejecting &&
            work.resource.kind === "projectWorktree" &&
            workRequestsGitCommit(work) &&
            !hasWorkBranchCommitAhead(effectiveGitHandoff);
          const checked =
            missingRequiredGitCommit || criteria.some(({ status }) => status === "fail")
              ? "verificationFailed"
              : criteria.every(({ status }) => status === "pass")
                ? "verified"
                : "executed";
          const resultChanged = criteria.some(
            (criterion) => criterion.status === "fail" && criterion.reason === "resultChanged",
          );
          const accepted =
            accepting && checked !== "executed" && !resultChanged && !missingRequiredGitCommit;
          const status: SilanWorkVerificationRecord["status"] = accepted
            ? "userAccepted"
            : rejecting
              ? "userRejected"
              : checked;
          const record = { status, criteria, at: now };
          const experience = yield* experiences.captureWorkVerification(
            work,
            input.attempt,
            record,
          );
          const delegation = {
            ...row.delegation,
            result: {
              ...result,
              ...(autoCommitted === undefined
                ? {}
                : {
                    files: autoCommitted.files,
                    filesTruncated: autoCommitted.filesTruncated,
                    ...(autoCommitted.gitHandoff === undefined
                      ? {}
                      : { gitHandoff: autoCommitted.gitHandoff }),
                  }),
              status,
              verification: { ...result.verification, ...record, experience },
            },
          };
          yield* save(work.id, delegation, row.providerSequence);
          const next = yield* policy.advanceResult(
            work,
            accepted || rejecting ? "completed" : "approved",
            accepted && work.approval?.boundary !== undefined
              ? (current): SilanWork =>
                  current.approval === undefined
                    ? current
                    : { ...current, approval: { ...current.approval, boundaryReviewed: true } }
              : undefined,
          );
          return { work: { ...next, delegation } };
        }),
        prepare,
      );
      if (!committed.replayed && (accepting || rejecting)) {
        yield* publishWorkLifecycle({
          kind: "terminal",
          work: committed.result.work,
          sequence: committed.sequence,
        });
      }
      // Accepted work compounds into the bot's live skill note: one deduped,
      // verified lesson line appended to its skillNoteId (best-effort, the
      // service itself skips bots without a skill note).
      if (!committed.replayed && accepting && bots !== undefined) {
        const acceptedWork = committed.result.work;
        const acceptedResult = acceptedWork.delegation?.result;
        if (acceptedWork.botId !== undefined && acceptedResult?.status === "userAccepted") {
          const files = acceptedResult.files.slice(0, 3).map((file) => file.path);
          const extra =
            acceptedResult.files.length > files.length
              ? ` (+${acceptedResult.files.length - files.length} more)`
              : "";
          const lesson = `SilanWork "${acceptedWork.title}" accepted${
            files.length > 0 ? `: ${files.join(", ")}${extra}` : ""
          }`;
          yield* bots
            .recordBotSkillLesson(authorize, {
              commandId: CommandId.make(`${input.commandId}:skill-lesson`),
              botId: acceptedWork.botId,
              lesson,
              sourceThreadId: acceptedWork.delegation?.threadId,
            })
            .pipe(Effect.ignore);
        }
      }
      return committed;
    },
    (effect, _authorize, input) => lock.withLock(input.workId, scheduler.withBackground(effect)),
  );

  const verify = Effect.fn("SilanDelegationService.verify")(
    (authorize: Authorize, input: SilanWorkAttemptInput) =>
      updateResult(authorize, input, { operation: "verifyWork" }),
  );
  const recordJudgement = Effect.fn("SilanDelegationService.recordJudgement")(
    (authorize: Authorize, input: SilanRecordWorkJudgement & SilanWorkAttemptInput) =>
      updateResult(authorize, input, { operation: "recordJudgement", judgement: input }),
  );
  const decideResult = Effect.fn("SilanDelegationService.decideResult")(
    (authorize: Authorize, input: SilanWorkAttemptInput, accept: boolean) =>
      updateResult(authorize, input, { operation: accept ? "acceptWork" : "rejectWork" }),
  );

  const markConsumed = Effect.fn("SilanDelegationService.markConsumed")(function* (
    authorize: Authorize,
    input: {
      readonly conversationId: SilanConversationId;
      readonly workIds: ReadonlyArray<SilanWorkId>;
    },
    notify: Notify,
  ) {
    const uniqueIds = [...new Set(input.workIds)];
    if (uniqueIds.length === 0) return new Map<SilanWorkId, SilanWork>();
    const owner = yield* authorize;
    const updated = new Map<SilanWorkId, SilanWork>();
    for (const workId of uniqueIds) {
      const committed = yield* lock.withLock(
        workId,
        Effect.uninterruptible(
          Effect.gen(function* () {
            const { work } = yield* policy.get(Effect.succeed(owner), {
              conversationId: input.conversationId,
              workId,
            });
            if (work.status !== "completed") return null;
            const row = yield* latest(workId);
            if (!row || row.delegation.status !== "executed") return null;
            if (row.delegation.consumedAt !== undefined) return null;
            const resultStatus = row.delegation.result?.status;
            if (
              resultStatus !== undefined &&
              resultStatus !== "executed" &&
              resultStatus !== "awaitingVerification"
            ) {
              return null;
            }
            const consumedAt = DateTime.formatIso(yield* DateTime.now);
            const nextDelegation: SilanWorkDelegation = { ...row.delegation, consumedAt };
            const sequence = yield* sql.withTransaction(
              Effect.gen(function* () {
                yield* save(workId, nextDelegation, row.providerSequence);
                return yield* store.nextScopeEventSequence(owner, consumedAt);
              }),
            );
            return { work: { ...work, delegation: nextDelegation }, sequence };
          }).pipe(
            Effect.catchTags({ SqlError: failed, SilanWorkError: () => Effect.succeed(null) }),
          ),
        ),
      );
      if (committed !== null) {
        updated.set(workId, committed.work);
        yield* notify(committed.work, committed.sequence);
      }
    }
    return updated;
  });

  return { verify, recordJudgement, decideResult, readFile, markConsumed };
}
