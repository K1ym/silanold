import { decodeSteerMessages } from "./workAttemptModel.ts";
import { publishWorkLifecycle } from "../policy/workLifecycle.ts";
import type * as KeyedLock from "@t3tools/shared/KeyedLock";
import type { SilanWorkId } from "@t3tools/contracts/silan/work";
import type * as Path from "effect/Path";
import type { SilanRunStore } from "../../foundation/SilanRunStore.ts";
import type { SilanExperiences } from "../../memory/SilanExperiences.ts";
import { IsoDateTime } from "@t3tools/contracts";
import type {
  SilanExecutionProviderRequestKind,
  SilanExecutionRunId,
  SilanExecutionStoredEvent,
  SilanExecutionTurnItem,
} from "@t3tools/contracts/silan/execution";
import {
  SilanCredentialRequestId,
  type SilanCredentialRequestStatus,
} from "@t3tools/contracts/silan/credentials";
import {
  SILAN_WORK_MAX_BOUNDARY_ITEMS,
  SILAN_WORK_MAX_BOUNDARY_SUMMARY_LENGTH,
  SilanWork,
  type SilanWorkResult,
} from "@t3tools/contracts/silan/work";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as SilanExecutionPort from "../port/SilanExecutionPort.ts";
import { SilanBotService, type PublishBotEvent } from "../SilanBotService.ts";
import { detectWorkBoundaryViolations } from "../SilanWorkBoundary.ts";
import { SilanCredentials, redactCredentialValues } from "../../foundation/SilanCredentials.ts";
import { SilanStore, type SilanOwner } from "../../foundation/SilanStore.ts";
import { isWorkProgressItem, nextWorkProgress } from "../SilanWorkProgress.ts";
import { SilanWorkPolicy } from "../SilanWorkPolicy.ts";
import { isLiveWorkRun } from "../SilanRecovery.ts";
import { SilanWorkerScheduler } from "../SilanWorkerScheduler.ts";
import { collectCompletionArtifacts } from "../workGitHandoff.ts";
import {
  autoCommitWorktreeBranch,
  hasWorkBranchCommitAhead,
  workRequestsGitCommit,
} from "../workGitAutoCommit.ts";
import { buildConfirmedWorkSelection } from "../workModelOptions.ts";
import {
  type Notify,
  isWorkError,
  fail,
  active,
  transition,
  noopBotNotify,
} from "./workAttemptModel.ts";
import { type makeWorkAttemptStore } from "./workAttemptStore.ts";
import { type makeWorkStop } from "./workStop.ts";

export function makeWorkObservation({
  store,
  runStore,
  experiences,
  path,
  policy,
  execution,
  sql,
  sha,
  bots,
  credentials,
  scope,
  scheduler,
  lock,
  publishSnapshot,
  latest,
  save,
  releaseThreadLease,
  loadRedactionSecrets,
  update,
  expire,
  markUncertain,
}: {
  store: SilanStore["Service"];
  runStore: SilanRunStore["Service"];
  experiences: SilanExperiences["Service"];
  path: Path.Path;
  policy: SilanWorkPolicy["Service"];
  execution: SilanExecutionPort.SilanExecutionPort["Service"];
  sql: SqlClient.SqlClient;
  sha: Digest.Digest["Service"];
  bots: SilanBotService["Service"] | undefined;
  credentials: SilanCredentials["Service"] | undefined;
  scope: Scope.Scope;
  scheduler: SilanWorkerScheduler["Service"];
  lock: KeyedLock.KeyedLock<SilanWorkId>;
  publishSnapshot: ReturnType<typeof makeWorkAttemptStore>["publishSnapshot"];
  latest: ReturnType<typeof makeWorkAttemptStore>["latest"];
  save: ReturnType<typeof makeWorkAttemptStore>["save"];
  releaseThreadLease: ReturnType<typeof makeWorkAttemptStore>["releaseThreadLease"];
  loadRedactionSecrets: ReturnType<typeof makeWorkAttemptStore>["loadRedactionSecrets"];
  update: ReturnType<typeof makeWorkAttemptStore>["update"];
  expire: ReturnType<typeof makeWorkStop>["expire"];
  markUncertain: ReturnType<typeof makeWorkStop>["markUncertain"];
}) {
  const following = new Set<string>();
  const textEncoder = new TextEncoder();
  const bridgedSecretStatus = (
    secretStatus: "pending" | "saved" | "declined" | "cancelled",
  ): SilanCredentialRequestStatus =>
    secretStatus === "pending" ? "pending" : secretStatus === "saved" ? "saved" : "cancelled";

  const progress = Effect.fn("SilanDelegationService.progress")(function* (
    owner: SilanOwner,
    work: SilanWork,
    attempt: NonNullable<Effect.Success<ReturnType<typeof latest>>>,
    item: SilanExecutionTurnItem,
    providerSequence: number,
    notify: Notify,
  ) {
    const redactionSecrets = yield* loadRedactionSecrets(owner, work, attempt.delegation.threadId);
    const safeItem =
      redactionSecrets.length > 0 ? redactCredentialValues(item, redactionSecrets) : item;
    const journaled = yield* policy.withClaim(
      Effect.succeed(owner),
      work.id,
      attempt.claimId,
      Effect.fn("SilanDelegationService.progressClaim")(function* () {
        const row = yield* latest(work.id);
        if (
          !row ||
          row.claimId !== attempt.claimId ||
          !active(row.delegation.status) ||
          (providerSequence > 0 && row.providerSequence >= providerSequence)
        )
          return;
        const next = nextWorkProgress(row.delegation.progress, safeItem, row.directory, path);
        if (next === undefined) return;
        const redactedProgress =
          redactionSecrets.length > 0
            ? redactCredentialValues(next.progress, redactionSecrets)
            : next.progress;
        const redactedDelta =
          redactionSecrets.length > 0
            ? redactCredentialValues(next.delta, redactionSecrets)
            : next.delta;
        yield* save(
          work.id,
          { ...row.delegation, progress: redactedProgress },
          Math.max(providerSequence, row.providerSequence),
        );
        const { telemetryChanged, ...delta } = redactedDelta;
        if (Object.keys(delta).length > 1)
          yield* runStore.recordWorkProgress(
            {
              environmentId: work.environmentId,
              ownerScope: work.ownerScope,
              conversationId: work.conversationId,
            },
            {
              type: "workProgress",
              workId: work.id,
              attempt: row.delegation.attempt,
              ...delta,
            },
          );
        return {
          publishDelta: Object.keys(delta).length > 1,
          ...(telemetryChanged
            ? {
                delegation: { ...row.delegation, progress: redactedProgress },
                sequence: yield* store.nextScopeEventSequence(
                  owner,
                  DateTime.formatIso(yield* DateTime.now),
                ),
              }
            : {}),
        };
      }),
    );
    if (journaled?.publishDelta) yield* runStore.publish(work.conversationId);
    if (journaled?.delegation && journaled.sequence !== undefined) {
      yield* notify({ ...work, delegation: journaled.delegation }, journaled.sequence);
    }
  });

  const complete = Effect.fn("SilanDelegationService.complete")(
    function* (
      owner: SilanOwner,
      work: SilanWork,
      attempt: NonNullable<Effect.Success<ReturnType<typeof latest>>>,
      runId: SilanExecutionRunId,
      at: string,
      providerSequence: number,
      notify: Notify,
      notifyBot: PublishBotEvent = noopBotNotify,
    ) {
      yield* policy.withClaim(Effect.succeed(owner), work.id, attempt.claimId, () => Effect.void);
      const { threadId } = attempt.delegation;
      const redactionSecrets = yield* loadRedactionSecrets(owner, work, threadId);
      const records = yield* execution.getThreadRecords(
        threadId,
        ["runs", "turnItems", "checkpoints", "providerTurns"],
        {
          runIds: [runId],
          turnItemRunIds: [runId],
          turnItemTypes: ["assistant_message", "file_change", "command_execution"],
        },
      );
      const run = records.runs.find(({ id }) => id === runId);
      const final = records.turnItems.findLast(
        (item) => item.type === "assistant_message" && !item.streaming,
      );
      const turn = records.providerTurns.findLast((turn) => turn.nodeId === run?.rootNodeId);
      const checkpoint = records.checkpoints.find(({ id }) => id === run?.checkpointId);
      const checkpointReady =
        checkpoint?.status === "ready" &&
        (yield* execution
          .hasCheckpointRef({ cwd: attempt.directory, checkpointRef: checkpoint.ref })
          .pipe(Effect.orElseSucceed(() => false)));
      // Pinned input copies are data the attempt reads, not files it produced.
      let artifacts = yield* collectCompletionArtifacts(execution, work, attempt.directory);
      const requiresGitCommit =
        work.resource.kind === "projectWorktree" && workRequestsGitCommit(work);
      if (
        requiresGitCommit &&
        artifacts.gitHandoff?.dirtyWorktree &&
        artifacts.gitHandoff.aheadCount === 0
      ) {
        const autoCommitted = yield* autoCommitWorktreeBranch({
          execution,
          work,
          directory: attempt.directory,
          gitHandoff: artifacts.gitHandoff,
        });
        if (autoCommitted.committed) {
          artifacts = {
            files: autoCommitted.files,
            filesTruncated: autoCommitted.filesTruncated,
            ...(autoCommitted.gitHandoff === undefined
              ? {}
              : { gitHandoff: autoCommitted.gitHandoff }),
          };
        }
      }
      const missingRequiredGitCommit =
        requiresGitCommit && !hasWorkBranchCommitAhead(artifacts.gitHandoff);
      // Provider-reported events only; a clean scan cannot prove no indirect
      // write happened, so detection is best-effort by contract.
      const violations = detectWorkBoundaryViolations({
        cwd: attempt.directory,
        turnItems: records.turnItems.filter(
          (item) => item.type === "file_change" || item.type === "command_execution",
        ),
      });
      const rawBoundary =
        violations.length === 0
          ? undefined
          : {
              at,
              summary: violations
                .slice(0, SILAN_WORK_MAX_BOUNDARY_ITEMS)
                .map(({ detail }) => detail)
                .join("; ")
                .slice(0, SILAN_WORK_MAX_BOUNDARY_SUMMARY_LENGTH),
              writes: violations
                .filter(({ kind }) => kind === "write")
                .slice(0, SILAN_WORK_MAX_BOUNDARY_ITEMS)
                .map(({ detail }) => detail.slice(0, 256)),
            };
      const boundary =
        rawBoundary !== undefined && redactionSecrets.length > 0
          ? redactCredentialValues(rawBoundary, redactionSecrets)
          : rawBoundary;
      const rawFinalMessage =
        final?.type === "assistant_message" ? final.text.slice(0, 16_384) : "";
      const finalMessage =
        redactionSecrets.length > 0
          ? redactCredentialValues(rawFinalMessage, redactionSecrets)
          : rawFinalMessage;
      const confirmedSelection = buildConfirmedWorkSelection({
        instanceId: attempt.delegation.instanceId,
        model: attempt.delegation.model,
        options: attempt.delegation.options,
        reportedSelection: records.thread?.modelSelection,
        actualModel: turn?.model,
      });
      const result: SilanWorkResult = {
        status:
          boundary !== undefined
            ? "boundaryViolation"
            : missingRequiredGitCommit
              ? "verificationFailed"
              : "executed",
        files: artifacts.files,
        filesTruncated: artifacts.filesTruncated,
        finalMessage,
        checkpoint: checkpointReady
          ? { id: checkpoint.id, ref: checkpoint.ref, parentId: checkpoint.parentCheckpointId }
          : null,
        confirmedSelection,
        ...(artifacts.gitHandoff === undefined ? {} : { gitHandoff: artifacts.gitHandoff }),
      };
      const holdOpen = boundary !== undefined || missingRequiredGitCommit;
      const committed = yield* sql.withTransaction(
        policy
          .commitResult(
            Effect.succeed(owner),
            work.id,
            attempt.claimId,
            Effect.gen(function* () {
              const row = yield* latest(work.id);
              if (!row || row.claimId !== attempt.claimId || !active(row.delegation.status)) {
                return yield* fail("notRunning");
              }
              const experience = yield* experiences.captureWorkResult(
                work,
                row.delegation.attempt,
                at,
                result,
              );
              const delegation = {
                ...transition(row.delegation, { type: "executed", at }),
                confirmedSelection,
                ...(turn?.model ? { actualModel: turn.model } : {}),
                ...(turn?.turnTokenUsage || turn?.tokenUsage
                  ? {
                      usage: {
                        ...(turn.turnTokenUsage ? { tokens: turn.turnTokenUsage } : {}),
                        ...(turn.tokenUsage ? { snapshot: turn.tokenUsage } : {}),
                      },
                    }
                  : {}),
                result: { ...result, experience },
              };
              yield* save(work.id, delegation, providerSequence);
              return delegation;
            }),
            !holdOpen
              ? undefined
              : {
                  status: "approved" as const,
                  ...(boundary === undefined
                    ? {}
                    : {
                        adjustWork: (current: SilanWork): SilanWork =>
                          current.approval === undefined
                            ? current
                            : { ...current, approval: { ...current.approval, boundary } },
                      }),
                },
          )
          .pipe(
            Effect.tap((committed) =>
              publishWorkLifecycle({
                kind: holdOpen ? "blocked" : "completed",
                work: { ...committed.work, delegation: committed.result },
                sequence: committed.sequence,
              }),
            ),
          ),
      );
      const completedWork = { ...committed.work, delegation: committed.result };
      yield* notify(completedWork, committed.sequence);
      if (work.botId !== undefined && bots) {
        yield* bots
          .updateWorkThreadStatus(owner, threadId, "completed", runId, providerSequence, at)
          .pipe(Effect.ignore);
        yield* bots
          .recordBotOutcome(
            owner,
            work.botId,
            boundary === undefined ? "completed" : "boundaryViolation",
            { workId: work.id, threadId },
            notifyBot,
          )
          .pipe(Effect.ignore);
        yield* bots.publishActivityForBot(owner, work.botId, notifyBot).pipe(Effect.ignore);
      }
    },
    (effect, _owner, _work, attempt) =>
      effect.pipe(Effect.ensuring(releaseThreadLease(attempt.delegation.threadId))),
  );

  const observe = Effect.fn("SilanDelegationService.observe")(function* (
    owner: SilanOwner,
    work: SilanWork,
    attempt: NonNullable<Effect.Success<ReturnType<typeof latest>>>,
    runId: SilanExecutionRunId,
    stored: SilanExecutionStoredEvent,
    notify: Notify,
    notifyBot: PublishBotEvent = noopBotNotify,
  ) {
    const { sequence, event } = stored;
    const eventRunId = event.type === "turn-item.updated" ? event.payload.runId : event.runId;
    if (eventRunId !== runId && !(event.type === "run.updated" && event.payload.id === runId))
      return false;
    const at = DateTime.formatIso(event.occurredAt);
    if (event.type === "run.updated") {
      if (!isLiveWorkRun(event.payload.status)) {
        const [stopped] = yield* sql`
          UPDATE silan_work_delegations SET stop_pending = 0
          WHERE work_id = ${work.id} AND attempt = ${attempt.delegation.attempt} AND status = 'cancelled' AND stop_pending = 1
          RETURNING attempt
        `;
        if (stopped) {
          yield* policy.releaseWorktree(owner, { workId: work.id }).pipe(Effect.ignore);
          return true;
        }
      }
      if (event.payload.status === "completed") {
        yield* complete(owner, work, attempt, runId, at, sequence, notify, notifyBot);
        return true;
      }
      if (
        event.payload.status === "failed" ||
        event.payload.status === "interrupted" ||
        event.payload.status === "cancelled" ||
        event.payload.status === "rolled_back"
      ) {
        const type = event.payload.status === "failed" ? "failed" : "cancelled";
        const rawText =
          type === "failed"
            ? (yield* execution.getThreadRecords(attempt.delegation.threadId, ["turnItems"], {
                turnItemRunIds: [runId],
                turnItemTypes: ["error"],
              })).turnItems
                .findLast((item) => item.type === "error")
                ?.failure.message.slice(0, 2_000)
            : undefined;
        const redactionSecrets =
          rawText !== undefined
            ? yield* loadRedactionSecrets(owner, work, attempt.delegation.threadId)
            : [];
        const text =
          rawText !== undefined && redactionSecrets.length > 0
            ? redactCredentialValues(rawText, redactionSecrets)
            : rawText;
        yield* update(
          owner,
          work.id,
          attempt,
          { type, at, ...(text ? { text } : {}) },
          sequence,
          notify,
        );
        yield* releaseThreadLease(attempt.delegation.threadId);
        if (work.botId !== undefined && bots) {
          yield* bots
            .updateWorkThreadStatus(owner, attempt.delegation.threadId, type, runId, sequence, at)
            .pipe(Effect.ignore);
          if (type === "failed") {
            yield* bots
              .recordBotOutcome(
                owner,
                work.botId,
                "failed",
                { workId: work.id, threadId: attempt.delegation.threadId },
                notifyBot,
              )
              .pipe(Effect.ignore);
          }
          yield* bots.publishActivityForBot(owner, work.botId, notifyBot).pipe(Effect.ignore);
        }
        return true;
      }
      if (event.payload.status === "running") {
        const row = yield* latest(work.id);
        if (row?.delegation.status === "starting") {
          yield* update(owner, work.id, attempt, { type: "running", at }, sequence, notify);
        }
        if (work.botId !== undefined && bots) {
          yield* bots
            .updateWorkThreadStatus(
              owner,
              attempt.delegation.threadId,
              "running",
              runId,
              sequence,
              at,
            )
            .pipe(Effect.ignore);
          yield* bots.publishActivityForBot(owner, work.botId, notifyBot).pipe(Effect.ignore);
        }
      }
    }
    if (event.type === "runtime-request.updated" && event.payload.kind !== "dynamic_tool_call") {
      const row = yield* latest(work.id);
      const requestId = event.payload.id;
      if (
        event.payload.status === "pending" &&
        !row?.delegation.events.some((item) => item.requestId === requestId)
      ) {
        const { turnItems } = yield* execution.getThreadRecords(
          attempt.delegation.threadId,
          ["turnItems"],
          {
            turnItemRequestIds: [event.payload.id],
          },
        );
        const request = turnItems.find(
          (item) => item.type === "user_input_request" || item.type === "approval_request",
        );
        const text =
          request?.type === "user_input_request"
            ? request.questions.map(({ question }) => question).join("\n")
            : request?.type === "approval_request"
              ? (request.prompt ?? request.reason ?? request.requestKind)
              : event.payload.kind;

        if (work.botId !== undefined && bots) {
          const requestKind: SilanExecutionProviderRequestKind | "user-input" =
            request?.type === "user_input_request"
              ? "user-input"
              : request?.type === "approval_request"
                ? request.requestKind
                : (event.payload.kind as SilanExecutionProviderRequestKind);
          const isReadOnlyWork = !work.categories.includes("write");
          const judged = yield* bots
            .evaluateAndRecordThreadRequest({
              owner,
              botId: work.botId,
              projectId: work.projectId ?? null,
              threadId: attempt.delegation.threadId,
              workId: work.id,
              roleInTask: isReadOnlyWork ? "reviewer" : "lead",
              effectiveAccess: isReadOnlyWork ? "readOnly" : "workspaceWrite",
              requestId,
              requestKind,
              prompt: text,
              instanceId: attempt.delegation.instanceId,
              directory: attempt.directory,
              at,
              persistStepUpDecision: false,
            })
            .pipe(
              Effect.orElseSucceed(() => ({ verdict: "stepUp" as const, decision: undefined })),
            );
          if (judged.verdict !== "stepUp") {
            return false;
          }
        }

        yield* update(
          owner,
          work.id,
          attempt,
          { type: "clarification", at, requestId, text: text.slice(0, 2_000) },
          sequence,
          notify,
        );
        if (work.botId !== undefined && bots) {
          yield* bots
            .updateWorkThreadStatus(
              owner,
              attempt.delegation.threadId,
              "needsYou",
              runId,
              sequence,
              at,
            )
            .pipe(Effect.ignore);
          yield* bots.publishActivityForBot(owner, work.botId, notifyBot).pipe(Effect.ignore);
        }
      } else if (
        event.payload.status !== "pending" &&
        row?.delegation.status === "clarification" &&
        row.delegation.events.at(-1)?.requestId === requestId
      ) {
        yield* update(owner, work.id, attempt, { type: "running", at }, sequence, notify);
        if (work.botId !== undefined && bots) {
          yield* bots
            .updateWorkThreadStatus(
              owner,
              attempt.delegation.threadId,
              "running",
              runId,
              sequence,
              at,
            )
            .pipe(Effect.ignore);
          yield* bots.publishActivityForBot(owner, work.botId, notifyBot).pipe(Effect.ignore);
        }
      }
    }
    if (event.type === "turn-item.updated" && event.payload.type === "secret_request") {
      const secretItem = event.payload;
      if (credentials !== undefined) {
        const digestHex = yield* sha.digestHex(
          Digest.sha256,
          textEncoder.encode(`bot-secret:${attempt.delegation.threadId}:${secretItem.id}`),
        );
        const requestId = SilanCredentialRequestId.make(`req_${digestHex.slice(0, 20)}`);
        const status = bridgedSecretStatus(secretItem.secretStatus);
        const record = yield* credentials
          .upsertBridgedSecretRequest(owner, {
            requestId,
            conversationId: work.conversationId,
            runId: attempt.delegation.sourceRunId,
            spaceId: work.spaceId ?? null,
            status,
            label: secretItem.label,
            reason: secretItem.reason,
            url: secretItem.url ?? null,
            origin: {
              kind: "botThread",
              threadId: attempt.delegation.threadId,
              turnItemId: secretItem.id,
              ...(work.botId === undefined ? {} : { botId: work.botId }),
              workId: work.id,
            },
            at: IsoDateTime.make(at),
          })
          .pipe(Effect.option);
        if (Option.isSome(record)) {
          const eventSeq = yield* store.nextScopeEventSequence(owner, at);
          yield* notifyBot({
            type: "credentialRequestUpdated",
            environmentId: owner.environmentId,
            ownerScope: owner.ownerScope,
            sequence: eventSeq,
            request: record.value,
          });
        }
        const row = yield* latest(work.id);
        if (status === "pending" && row && active(row.delegation.status)) {
          yield* update(
            owner,
            work.id,
            attempt,
            { type: "clarification", at, text: secretItem.label.slice(0, 2_000) },
            sequence,
            notify,
          );
          if (work.botId !== undefined && bots) {
            yield* bots
              .updateWorkThreadStatus(
                owner,
                attempt.delegation.threadId,
                "needsYou",
                runId,
                sequence,
                at,
              )
              .pipe(Effect.ignore);
            yield* bots.publishActivityForBot(owner, work.botId, notifyBot).pipe(Effect.ignore);
          }
        } else if (status !== "pending" && row?.delegation.status === "clarification") {
          yield* update(owner, work.id, attempt, { type: "running", at }, sequence, notify);
          if (work.botId !== undefined && bots) {
            yield* bots
              .updateWorkThreadStatus(
                owner,
                attempt.delegation.threadId,
                "running",
                runId,
                sequence,
                at,
              )
              .pipe(Effect.ignore);
            yield* bots.publishActivityForBot(owner, work.botId, notifyBot).pipe(Effect.ignore);
          }
        }
      }
      return false;
    }
    if (event.type === "provider-turn.updated") {
      const usage = event.payload.turnTokenUsage ?? event.payload.tokenUsage;
      const { inputTokens, outputTokens, cachedInputTokens } = usage ?? {};
      if (inputTokens !== undefined && outputTokens !== undefined) {
        yield* publishSnapshot(
          owner,
          work,
          attempt.claimId,
          (previous) => {
            const last = previous.liveUsage;
            if (
              last?.inputTokens === inputTokens &&
              last.outputTokens === outputTokens &&
              last.cachedInputTokens === cachedInputTokens
            )
              return undefined;
            return {
              ...previous,
              liveUsage: {
                inputTokens,
                outputTokens,
                ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
              },
            };
          },
          notify,
        );
      }
    }
    // Progress must never delay or break terminal handling: failures only log,
    // and the cheap gate keeps streaming updates away from the claim.
    if (event.type === "turn-item.updated" && isWorkProgressItem(event.payload)) {
      yield* progress(owner, work, attempt, event.payload, sequence, notify).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Unable to record Silan Work progress", {
            workId: work.id,
            cause,
          }),
        ),
      );
    }
    return false;
  });

  const linkSteerContinuation = Effect.fn("SilanDelegationService.linkSteerContinuation")(
    function* (
      workId: SilanWorkId,
      row: NonNullable<Effect.Success<ReturnType<typeof latest>>>,
      stored: SilanExecutionStoredEvent,
    ) {
      const { event } = stored;
      const messages: ReadonlyArray<string> = decodeSteerMessages(row.steerMessagesJson);
      if (messages.length === 0 || !active(row.delegation.status)) return { row, wait: false };
      if (event.type === "run.created" || event.type === "run.updated") {
        const run = event.payload;
        if (
          run.id !== row.delegation.runId &&
          (messages.includes(run.userMessageId) ||
            run.restartContinuationOfRunId === row.delegation.runId)
        ) {
          const delegation = { ...row.delegation, runId: run.id };
          yield* save(workId, delegation, row.providerSequence);
          return { row: { ...row, delegation }, wait: false };
        }
      }
      if (
        event.type === "run.updated" &&
        event.payload.id === row.delegation.runId &&
        !isLiveWorkRun(event.payload.status)
      ) {
        const { runs, turnItems } = yield* execution.getThreadRecords(
          row.delegation.threadId,
          ["runs", "turnItems"],
          {
            turnItemTypes: ["user_message"],
          },
        );
        const successor = runs.findLast(
          (run) =>
            run.ordinal > event.payload.ordinal &&
            (messages.includes(run.userMessageId) ||
              run.restartContinuationOfRunId === event.payload.id),
        );
        if (successor) {
          const delegation = { ...row.delegation, runId: successor.id };
          yield* save(workId, delegation, row.providerSequence);
          return { row: { ...row, delegation }, wait: false };
        }
        return {
          row,
          wait: turnItems.some(
            (item) =>
              item.type === "user_message" &&
              item.runId === event.payload.id &&
              messages.includes(item.messageId) &&
              item.status === "pending",
          ),
        };
      }
      return { row, wait: false };
    },
  );

  const follow = Effect.fn("SilanDelegationService.follow")(function* (
    owner: SilanOwner,
    work: SilanWork,
    row: NonNullable<Effect.Success<ReturnType<typeof latest>>>,
    runId: SilanExecutionRunId,
    notify: Notify,
    notifyBot: PublishBotEvent = noopBotNotify,
  ) {
    if (following.has(row.claimId)) return;
    const afterSequence = row.providerSequence;
    const remaining = Math.max(
      0,
      Date.parse(work.expiresAt) - DateTime.toEpochMillis(yield* DateTime.now),
    );
    following.add(row.claimId);
    yield* execution
      .streamStoredEventsFrom({ threadId: row.delegation.threadId, afterSequence })
      .pipe(
        Stream.filter(({ event }) => {
          if (event.type === "turn-item.updated") {
            return event.payload.type === "secret_request" || isWorkProgressItem(event.payload);
          }
          return (
            event.type === "run.created" ||
            event.type === "run.updated" ||
            event.type === "runtime-request.updated" ||
            (event.type === "provider-turn.updated" &&
              (event.payload.tokenUsage !== undefined ||
                event.payload.turnTokenUsage !== undefined))
          );
        }),
        Stream.mapEffect((event) =>
          lock.withLock(
            work.id,
            scheduler.withBackground(
              Effect.gen(function* () {
                const current = yield* latest(work.id);
                if (!current || current.claimId !== row.claimId) return true;
                const linked = yield* linkSteerContinuation(work.id, current, event);
                if (linked.wait) return false;
                return yield* observe(
                  owner,
                  work,
                  linked.row,
                  linked.row.delegation.runId ?? runId,
                  event,
                  notify,
                  notifyBot,
                );
              }),
            ),
          ),
        ),
        Stream.takeUntil((terminal) => terminal),
        Stream.runDrain,
        Effect.timeoutOrElse({
          duration: remaining,
          orElse: () => expire(owner, work, row, notify),
        }),
        Effect.catch((cause) =>
          isWorkError(cause) && cause.reason === "expired"
            ? expire(owner, work, row, notify).pipe(Effect.ignore)
            : isWorkError(cause) && (cause.reason === "denied" || cause.reason === "notApproved")
              ? Effect.void
              : Effect.logWarning("Unable to collect Silan Work events", {
                  cause,
                  workId: work.id,
                }).pipe(Effect.andThen(markUncertain(owner, work, row, notify)), Effect.ignore),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            following.delete(row.claimId);
          }),
        ),
        Effect.interruptible,
        Effect.forkIn(scope),
      );
  });

  return { complete, follow, isFollowing: (claimId: string) => following.has(claimId) };
}
