import type { CommandId } from "@t3tools/contracts";
import type { SilanModelToolCall } from "@t3tools/contracts/silan/protocol";
import {
  SILAN_WORK_DIFF_DEFAULT_MAX_BYTES,
  SilanMergeWorkFastForwardInput,
  SilanReadWorkDiffInput,
  SilanRequestWorkReworkInput,
  SilanRunWorkEvalInput,
  SilanRunWorkGateProfileInput,
  SilanStartWorkBlindReviewInput,
  SilanSteerWorkInput,
  SilanWorkId,
  type SilanWork,
  type SilanWorkRpcError,
} from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type { SilanJob } from "../../foundation/SilanOutbox.ts";
import type { SilanService } from "../SilanService.ts";
import type { NoteRun } from "../service/shared.ts";
import { noteArgs, type SilanToolRespond, type SilanToolResult } from "./shared.ts";
import { workGitAndValidationToolEntries } from "./workGitAndValidationToolDefs.ts";

const decodeDiff = Schema.decodeUnknownResult(
  Schema.Struct({
    workId: SilanWorkId,
    attempt: Schema.optionalKey(SilanSteerWorkInput.fields.attempt),
    pathPrefix: SilanReadWorkDiffInput.fields.pathPrefix,
    cursor: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^(?:[a-f0-9]{32}:)?[0-9]{1,16}$/u)),
    ),
    maxBytes: Schema.optionalKey(
      Schema.Int.check(
        Schema.isBetween({ minimum: 1, maximum: SILAN_WORK_DIFF_DEFAULT_MAX_BYTES }),
      ),
    ),
  }),
  noteArgs,
);
const decodeSteer = Schema.decodeUnknownResult(
  Schema.Struct({
    workId: SilanWorkId,
    text: SilanSteerWorkInput.fields.text,
  }),
  noteArgs,
);
const decodeRework = Schema.decodeUnknownResult(
  Schema.Struct({
    workId: SilanWorkId,
    instructions: SilanRequestWorkReworkInput.fields.instructions,
    expectedHeadCommit: Schema.optionalKey(SilanRequestWorkReworkInput.fields.expectedHeadCommit),
  }),
  noteArgs,
);
const decodeGate = Schema.decodeUnknownResult(
  Schema.Struct({
    workId: SilanWorkId,
    profileId: Schema.optionalKey(SilanRunWorkGateProfileInput.fields.profileId),
    targetPaths: Schema.optionalKey(SilanRunWorkGateProfileInput.fields.targetPaths),
  }),
  noteArgs,
);
const decodeEval = Schema.decodeUnknownResult(
  Schema.Struct({
    workId: SilanWorkId,
    profileId: SilanRunWorkEvalInput.fields.profileId,
    caseIds: SilanRunWorkEvalInput.fields.caseIds,
    credentialId: SilanRunWorkEvalInput.fields.credentialId,
  }),
  noteArgs,
);
const decodeReview = Schema.decodeUnknownResult(
  Schema.Struct({
    workId: SilanWorkId,
    seats: SilanStartWorkBlindReviewInput.fields.seats,
  }),
  noteArgs,
);
const decodeRebase = Schema.decodeUnknownResult(Schema.Struct({ workId: SilanWorkId }), noteArgs);
const decodeMerge = Schema.decodeUnknownResult(
  Schema.Struct({
    workId: SilanWorkId,
    expectedHeadCommit: SilanMergeWorkFastForwardInput.fields.expectedHeadCommit,
    summary: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(1_000))),
  }),
  noteArgs,
);

const writeTools = new Set<string>(
  workGitAndValidationToolEntries
    .filter(({ access }) => access === "write")
    .map(({ name }) => name),
);

export function workGitAndValidationWriteTarget(call: SilanModelToolCall) {
  return writeTools.has(call.toolName) ? [call.arguments.workId] : undefined;
}

export function bindWorkGitAndValidationTools(
  service: Effect.Success<ReturnType<SilanService["Service"]["getRunWorkTools"]>>,
  job: SilanJob,
  run: NoteRun,
  commandId: CommandId,
) {
  return {
    details: (workId: SilanWorkId) => service.details(job, run, workId),
    readDiff: (input: Parameters<typeof service.readDiff>[2]) => service.readDiff(job, run, input),
    steer: (input: Parameters<typeof service.steer>[3]) =>
      service.steer(job, run, commandId, input),
    rework: (input: Parameters<typeof service.rework>[3]) =>
      service.rework(job, run, commandId, input),
    gate: (input: Parameters<typeof service.gate>[2]) => service.gate(job, run, input),
    runEval: (input: Parameters<typeof service.runEval>[2]) => service.runEval(job, run, input),
    review: (input: Parameters<typeof service.review>[2]) => service.review(job, run, input),
    rebase: (input: Parameters<typeof service.rebase>[2]) => service.rebase(job, run, input),
    proposeMerge: (input: Parameters<typeof service.proposeMerge>[2]) =>
      service.proposeMerge(job, run, input),
  };
}

export type WorkGitAndValidationToolActions = ReturnType<typeof bindWorkGitAndValidationTools>;

function attemptView(work: SilanWork) {
  return {
    workId: work.id,
    revision: work.revision,
    status: work.delegation?.status ?? work.status,
    attempt: work.delegation?.attempt,
    threadId: work.delegation?.threadId,
    branch: work.resource.kind === "projectWorktree" ? work.resource.branch : undefined,
  };
}

// These adapters share the SilanTools.execute span.
export const executeWorkGitAndValidationTool = Effect.fnUntraced(function* (
  call: SilanModelToolCall,
  actions: WorkGitAndValidationToolActions,
  respond: SilanToolRespond,
): Effect.fn.Return<SilanToolResult | undefined> {
  const { toolName, arguments: args } = call;
  const invoke = Effect.fnUntraced(function* <A, B>(
    input: Result.Result<A, Schema.SchemaError>,
    action: (value: A) => Effect.Effect<B, SilanWorkRpcError>,
    present: (result: B, value: A) => Record<string, unknown>,
  ) {
    if (Result.isFailure(input)) return respond({ error: "invalidArguments" });
    const result = yield* Effect.result(action(input.success));
    if (Result.isFailure(result)) {
      const error = result.failure;
      return respond({ error: error._tag === "SilanWorkError" ? error.reason : error._tag });
    }
    return respond(present(result.success, input.success), {
      kind: "tool",
      tool: toolName,
      ...(writeTools.has(toolName) ? { mutating: true as const } : {}),
    });
  });
  const validation = (result: { readonly work: SilanWork; readonly progress: unknown }) => ({
    ...attemptView(result.work),
    progress: result.progress,
  });
  switch (toolName) {
    case "readWorkDiff":
      return yield* invoke(decodeDiff(args), actions.readDiff, (page) => page);
    case "steerWork":
      return yield* invoke(
        decodeSteer(args),
        actions.steer,
        ({ work, threadId, runId, disposition }) => ({
          ...attemptView(work),
          threadId,
          runId,
          disposition,
        }),
      );
    case "requestWorkRework":
      return yield* invoke(decodeRework(args), actions.rework, ({ work }) => attemptView(work));
    case "runWorkGate":
      return yield* invoke(decodeGate(args), actions.gate, validation);
    case "runWorkEval":
      return yield* invoke(decodeEval(args), actions.runEval, validation);
    case "startWorkBlindReview":
      return yield* invoke(decodeReview(args), actions.review, validation);
    case "rebaseWork":
      return yield* invoke(decodeRebase(args), actions.rebase, (result) =>
        result.status === "conflict"
          ? {
              workId: result.work.id,
              status: result.status,
              targetBranch: result.targetBranch,
              targetCommit: result.targetCommit,
              conflictFiles: result.conflictFiles,
              abortedCleanly: result.abortedCleanly,
            }
          : {
              ...attemptView(result.work),
              status: result.status,
              targetBranch: result.targetBranch,
              targetCommit: result.targetCommit,
              previousHeadCommit: result.previousHeadCommit,
              headCommit: result.headCommit,
            },
      );
    case "proposeWorkMerge":
      return yield* invoke(
        decodeMerge(args),
        actions.proposeMerge,
        ({ work, mergeProposed }, { summary }) => ({
          workId: work.id,
          status: "awaitingClientConfirmation",
          ...mergeProposed,
          ...(summary === undefined ? {} : { summary }),
        }),
      );
  }
});
