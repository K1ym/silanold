import { CommandId } from "@t3tools/contracts";
import type { SilanMemoryId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type { SilanModelToolCall } from "@t3tools/contracts/silan/protocol";
import { SILAN_WORK_MAX_APPROVAL_REASON_LENGTH } from "@t3tools/contracts/silan/work";
import { SilanWorkActions } from "@t3tools/contracts/silan/delegation";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Semaphore from "effect/Semaphore";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import type { SilanExperiences } from "../memory/SilanExperiences.ts";
import type * as UnifiedMemoryStore from "../memory/SilanMemoryStore.ts";
import type { SilanMemoryTemporal } from "../memory/SilanMemoryTemporal.ts";
import { SilanJournalCommand, type SilanJob, type SilanOutbox } from "../foundation/SilanOutbox.ts";
import type { SilanRunStore } from "../foundation/SilanRunStore.ts";
import type { SilanOwner, SilanStore } from "../foundation/SilanStore.ts";
import type { YieldForWork } from "../execution/SilanWorkerScheduler.ts";
import type { SilanHooks } from "./SilanHooks.ts";
import type * as SilanRunControl from "./SilanRunControl.ts";
import type * as SilanService from "./SilanService.ts";
import type {
  BotMemoryActor,
  CurrentSpace,
  DisclosureContext,
  RunActorBotProfile,
  RuntimeRun,
  RuntimeRunText,
} from "./SilanForegroundContext.ts";
import type { TurnToolLimitReason } from "./SilanForegroundTurnBudget.ts";
import {
  buildForegroundToolActions,
  resolveToolStartTarget,
  type ToolStartMaterialRef,
} from "./SilanForegroundToolActions.ts";
import {
  attachActivityDuration,
  isPrivateToolCall,
  MAX_ROUND_CALLS,
  runtimeEncoder,
  summarizeCompactedToolCall,
  SUBTASK_TOOL_TIMEOUT,
  TOOL_TIMEOUT,
  type CompactedResult,
  type RunExchange,
  type SavedToolResult,
  type ToolResult,
} from "./SilanStreamRound.ts";
import {
  executeSilanTool,
  isToolAllowedForActor,
  isWriteSilanTool,
  silanRecoveredTool,
  silanToolTimeout,
  summarizeSilanToolTarget,
  toolResult,
  writeCallFingerprint,
  writeCallTarget,
  type SilanToolActorRole,
} from "./SilanTools.ts";
import {
  bindWorkGitAndValidationTools,
  workGitAndValidationWriteTarget,
} from "./tools/workGitAndValidationTools.ts";
import { noteVisualAndDbWriteCallTarget } from "./tools/noteVisualAndDbTools.ts";
import type { SelectedWebSearchCredential } from "./tools/webSearchTool.ts";

const decodeMcpProposal = Schema.decodeUnknownOption(
  Schema.Struct({
    server: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
    tool: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
    arguments: Schema.JsonObject,
    goal: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024)),
    // Default asks: an omitted askUser must never silently self-approve.
    askUser: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
    approvalReason: Schema.optionalKey(
      Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(SILAN_WORK_MAX_APPROVAL_REASON_LENGTH),
      ),
    ),
    actions: Schema.optionalKey(SilanWorkActions),
  }),
  { onExcessProperty: "error" },
);

type ExternalMcpTool = Effect.Success<
  ReturnType<SilanService.SilanService["Service"]["runMcpTools"]>
>["tools"][number];

export interface RoundToolExecutorDeps {
  readonly sql: SqlClient.SqlClient;
  readonly outbox: SilanOutbox["Service"];
  readonly experiences: SilanExperiences["Service"];
  readonly unifiedMemory: UnifiedMemoryStore.SilanMemoryStore["Service"];
  readonly memoryTemporal: SilanMemoryTemporal["Service"];
  readonly runs: SilanRunStore["Service"];
  readonly store: SilanStore["Service"];
  readonly control: SilanRunControl.SilanRunControl["Service"];
  readonly digest: Digest.Digest["Service"];
  readonly service: SilanService.SilanService["Service"];
  readonly hooks: SilanHooks["Service"];
  readonly fenceRunning: (
    job: SilanJob,
    run: RuntimeRun,
  ) => Effect.Effect<SilanOwner, "accessChanged" | SqlError.SqlError>;
  readonly job: SilanJob;
  readonly initial: RuntimeRun;
  readonly run: RuntimeRun;
  readonly text: RuntimeRunText;
  readonly iteration: number;
  readonly conversation: Effect.Success<ReturnType<SilanStore["Service"]["readConversation"]>>;
  readonly actorRole?: SilanToolActorRole | undefined;
  readonly actorBotProfile?: RunActorBotProfile | undefined;
  readonly botMemoryActor?: BotMemoryActor | undefined;
  readonly currentSpace: CurrentSpace | undefined;
  readonly webSearchCredential?: SelectedWebSearchCredential | undefined;
  readonly hasUsedWebSearch: boolean;
  readonly markHasUsedWebSearch: () => void;
  readonly getVisibleTextLength: () => number;
  readonly disclosure: DisclosureContext;
  readonly contextBasisInput: string;
  readonly contextBasisTimeZone: string | undefined;
  readonly contextMaterials: ReadonlyArray<ToolStartMaterialRef>;
  readonly steered: ReadonlyArray<{
    readonly inputMessageId: RuntimeRun["inputMessageId"];
    readonly input: string;
    readonly materials: ReadonlyArray<ToolStartMaterialRef>;
  }>;
  readonly externalByName: ReadonlyMap<string, ExternalMcpTool>;
  readonly canProposeWrite: boolean;
  readonly callCounts: Map<string, number>;
  readonly identicalCallCounts: Map<string, number>;
  readonly checkTurnLimit: (
    call: SilanModelToolCall,
    key: string,
    target: ReadonlyArray<unknown> | undefined,
    repeatedWrite: boolean,
    consecutiveReads: number,
  ) => TurnToolLimitReason | undefined;
  readonly recordToolOutcome?: (call: SilanModelToolCall, responseContent: string) => void;
  readonly exchange: ReadonlyArray<RunExchange>;
  readonly recallFinished: ReadonlySet<string>;
  readonly recalledResults: ReadonlyMap<string, string>;
  readonly namedNotes: Set<SilanWorkObjectId>;
  readonly workFileReads: Set<string>;
  readonly crossSpaceApprovedIds: Set<SilanMemoryId>;
  readonly workPermit: Semaphore.Semaphore;
  readonly yieldForWork: YieldForWork;
  readonly delegateSubtask: (
    call: SilanModelToolCall,
  ) => Effect.Effect<ReturnType<typeof toolResult>>;
  readonly trackMemoryAccess: (entry: UnifiedMemoryStore.SilanMemoryAccessLogInput) => void;
  readonly authorizeRetraction: (memoryId: SilanMemoryId) => void;
  readonly markHasRunProposedWork: () => void;
  readonly markHasCreatedNote: () => void;
  readonly markHasFoundMaterials: () => void;
}

export function createRoundToolExecutor(deps: RoundToolExecutorDeps) {
  const {
    sql,
    outbox,
    experiences,
    unifiedMemory,
    memoryTemporal,
    runs,
    store,
    control,
    digest,
    service,
    hooks,
    fenceRunning,
    job,
    initial,
    run,
    text,
    iteration,
    conversation,
    actorRole,
    actorBotProfile,
    botMemoryActor,
    currentSpace,
    webSearchCredential,
    hasUsedWebSearch,
    markHasUsedWebSearch,
    getVisibleTextLength,
    disclosure,
    contextBasisInput,
    contextBasisTimeZone,
    contextMaterials,
    steered,
    externalByName,
    canProposeWrite,
    callCounts,
    identicalCallCounts,
    exchange,
    recallFinished,
    recalledResults,
    namedNotes,
    workFileReads,
    crossSpaceApprovedIds,
    workPermit,
    yieldForWork,
    delegateSubtask,
    trackMemoryAccess,
    authorizeRetraction,
    markHasRunProposedWork,
    markHasCreatedNote,
    markHasFoundMaterials,
  } = deps;

  return Effect.fn("SilanRuntime.executeTool")(function* (call: SilanModelToolCall) {
    let nextEpoch = run.epoch;
    let preserveExchange = false;
    const target =
      writeCallTarget(call) ??
      workGitAndValidationWriteTarget(call) ??
      noteVisualAndDbWriteCallTarget(call);
    const fingerprint = writeCallFingerprint(call, target);
    const count = fingerprint === undefined ? 0 : (callCounts.get(fingerprint) ?? 0);
    const repeated = count >= 2;
    const key = fingerprint ?? stableStringify([call.toolName, call.arguments]);
    const trackReads = fingerprint === undefined && call.toolName !== "checkWork";
    const consecutiveReads = trackReads ? (identicalCallCounts.get(key) ?? 0) + 1 : 0;
    if (trackReads) identicalCallCounts.set(key, consecutiveReads);
    const limit = deps.checkTurnLimit(call, key, target, repeated, consecutiveReads);
    const commandId = CommandId.make(
      `silan:${run.id}:${initial.sequence}:${iteration}:${call.index}`,
    );
    yield* fenceRunning(job, run);
    if (
      actorRole &&
      (!isToolAllowedForActor(call.toolName, actorRole) || externalByName.has(call.toolName))
    ) {
      const outcome = toolResult(
        call,
        {
          error: "toolUnavailable",
          message: "This tool is not available for the active partner.",
        },
        undefined,
        isPrivateToolCall(call),
      );
      const echoedCall = outcome.redactCall ? { ...call, arguments: {} } : call;
      const argumentsDigest = yield* digest.digestHex(
        Digest.sha256,
        runtimeEncoder.encode(stableStringify(echoedCall.arguments)),
      );
      const compactedSummary = outcome.redactCall
        ? undefined
        : summarizeCompactedToolCall(echoedCall);
      const reference: CompactedResult = {
        id: `r${iteration}.${call.index}`,
        tool: call.toolName,
        argumentsDigest: argumentsDigest.slice(0, 16),
        resultTokens: outcome.resultTokens,
        ...(compactedSummary === undefined ? {} : { summary: compactedSummary }),
      };
      return { echoedCall, reference, nextEpoch, preserveExchange, ...outcome };
    }
    if (limit || consecutiveReads >= 3) {
      const limitMessage =
        limit === "memoryWriteLimit"
          ? "Memory write limit reached for this turn. Do not retry. Finish your reply using completed results."
          : limit === "discoveryLimit" || limit === "delegationStepLimit"
            ? "Discovery and delegation step limit reached for this turn. Do not retry. Finish your reply using completed results."
            : "Identical tool call repeated 3 times without state change. Do not retry. Finish your reply using existing evidence.";
      const outcome = toolResult(
        call,
        {
          error: limit ?? "repeatedIdenticalCall",
          retryable: false,
          message: limitMessage,
        },
        undefined,
        isPrivateToolCall(call),
      );
      const echoedCall = outcome.redactCall ? { ...call, arguments: {} } : call;
      const argumentsDigest = yield* digest.digestHex(
        Digest.sha256,
        runtimeEncoder.encode(stableStringify(echoedCall.arguments)),
      );
      const compactedSummary = outcome.redactCall
        ? undefined
        : summarizeCompactedToolCall(echoedCall);
      const reference: CompactedResult = {
        id: `r${iteration}.${call.index}`,
        tool: call.toolName,
        argumentsDigest: argumentsDigest.slice(0, 16),
        resultTokens: outcome.resultTokens,
        ...(compactedSummary === undefined ? {} : { summary: compactedSummary }),
      };
      return { echoedCall, reference, nextEpoch, preserveExchange, ...outcome };
    }
    const external = externalByName.get(call.toolName);
    const writeExternal = external?.category === "write";
    const needsApproval = writeExternal && !external.approvedArguments?.length;
    const journalled =
      !repeated &&
      (isWriteSilanTool(call) ||
        writeExternal ||
        (canProposeWrite && call.toolName === "proposeMcpWrite"));
    const expectedRevision = call.arguments.expectedRevision;
    const state = journalled
      ? yield* control
          .prepareAction(job, run, {
            commandId,
            tool: call.toolName,
            arguments: call.arguments,
            target: [run.conversationId, ...(target ?? [])],
            expectedRevision:
              typeof expectedRevision === "number" && Number.isSafeInteger(expectedRevision)
                ? expectedRevision
                : null,
          })
          .pipe(
            Effect.catchTags({
              SilanAccessDeniedError: () => Effect.fail("accessChanged" as const),
            }),
          )
      : undefined;
    if (state === "pending" && (!writeExternal || needsApproval)) {
      if (fingerprint !== undefined) callCounts.set(fingerprint, count + 1);
      yield* control.startAction(job, run, commandId).pipe(
        Effect.catchTags({
          SilanAccessDeniedError: () => Effect.fail("accessChanged" as const),
        }),
      );
    }
    yield* hooks.emit({ phase: "preTool", runId: run.id, tool: call.toolName });
    const toolStartedAt = yield* Clock.currentTimeMillis;
    const toolTextOffset = getVisibleTextLength();
    const externalTarget = summarizeSilanToolTarget(external?.label);
    const toolStartTarget = resolveToolStartTarget(
      call,
      contextMaterials,
      steered.flatMap(({ materials }) => materials),
      externalTarget,
    );
    const announceTool = !isPrivateToolCall(call);
    if (announceTool) {
      yield* control.emitToolStarted(text, {
        toolCallId: call.toolCallId,
        tool: call.toolName,
        ...(toolStartTarget === undefined ? {} : { target: toolStartTarget }),
        textOffset: toolTextOffset,
      });
    }
    let dispatched = false;
    let externalCommitted = false;
    const beforeWrite = control.startAction(job, run, commandId).pipe(
      Effect.andThen(
        Effect.sync(() => {
          dispatched = true;
        }),
      ),
    );
    const runExternal = service
      .invokeRunMcp(job, run, call, external?.category ?? "read", beforeWrite)
      .pipe(
        Effect.result,
        Effect.map((result) => {
          if (Result.isFailure(result) || result.success.isError) {
            return dispatched
              ? silanRecoveredTool(call, "unknown")
              : toolResult(call, { error: "mcpUnavailable" }, undefined, false, externalTarget);
          }
          externalCommitted = true;
          const { content, structuredContent } = result.success;
          return toolResult(
            call,
            { result: { content, structuredContent } },
            {
              kind: "tool",
              tool: call.toolName,
              ...(externalTarget === undefined ? {} : { target: externalTarget }),
              ...(writeExternal ? { mutating: true as const } : {}),
            },
          );
        }),
        Effect.onInterrupt(() =>
          writeExternal && state === "pending"
            ? outbox
                .settleExternalAction(job, commandId, dispatched ? "unknown" : "finished")
                .pipe(Effect.orDie)
            : Effect.void,
        ),
      );
    const proposeExternal = Effect.gen(function* () {
      const args = decodeMcpProposal(
        needsApproval
          ? {
              server: external.server,
              tool: external.original,
              arguments: call.arguments,
              goal: `Review the external write to ${external.label}`,
              askUser: true,
              approvalReason: "This action can change external data or send messages.",
            }
          : call.arguments,
      );
      if (args._tag === "None") return toolResult(call, { error: "invalidArguments" });
      const target = summarizeSilanToolTarget(`${args.value.server}/${args.value.tool}`);
      const result = yield* service
        .proposeRunMcpWrite(job, run, commandId, args.value)
        .pipe(Effect.result);
      if (Result.isSuccess(result)) {
        markHasRunProposedWork();
        const proposed = result.success;
        if (proposed.rejected) {
          return toolResult(
            call,
            {
              error: "userRejected",
              retryable: false,
              workId: proposed.work.id,
              status: proposed.work.status,
              message:
                "The user explicitly rejected this MCP write. Do not re-propose or execute it; acknowledge the rejection cleanly.",
            },
            undefined,
            false,
            target,
          );
        }
        if (proposed.alreadyCompleted) {
          const mcpResult = proposed.work.mcpResult;
          return toolResult(
            call,
            {
              workId: proposed.work.id,
              status: proposed.work.status,
              executed: true,
              alreadyCompleted: true,
              ...(mcpResult
                ? {
                    result: {
                      ok: mcpResult.ok,
                      ...(mcpResult.content !== undefined ? { content: mcpResult.content } : {}),
                      ...(mcpResult.structuredContent !== undefined
                        ? { structuredContent: mcpResult.structuredContent }
                        : {}),
                      ...(mcpResult.summary !== undefined ? { summary: mcpResult.summary } : {}),
                    },
                  }
                : {}),
              notice:
                "This approved MCP write already completed. Report the result directly to the user without proposing another approval.",
            },
            {
              kind: "tool",
              tool: "proposeMcpWrite",
              ...(target === undefined ? {} : { target }),
              mutating: true,
            },
          );
        }
        if (proposed.alreadyApproved) {
          const executed = yield* service.invokeApprovedMcpWork(job, run, proposed.work.id);
          if (executed && executed.work.status === "completed") {
            const mcpResult = executed.mcpResult;
            return toolResult(
              call,
              {
                workId: executed.work.id,
                status: executed.work.status,
                executed: true,
                ...(mcpResult
                  ? {
                      result: {
                        ok: mcpResult.ok,
                        ...(mcpResult.content !== undefined ? { content: mcpResult.content } : {}),
                        ...(mcpResult.structuredContent !== undefined
                          ? { structuredContent: mcpResult.structuredContent }
                          : {}),
                        ...(mcpResult.summary !== undefined ? { summary: mcpResult.summary } : {}),
                      },
                    }
                  : {}),
                notice:
                  "This approved MCP write has now executed. Report the exact result clearly to the user without proposing another approval.",
              },
              {
                kind: "tool",
                tool: proposed.work.mcpOperation?.tool ?? "proposeMcpWrite",
                ...(target === undefined ? {} : { target }),
                mutating: true,
              },
            );
          }
        }
        const pendingApproval = proposed.work.status === "proposed";
        return toolResult(
          call,
          {
            workId: proposed.work.id,
            status: proposed.work.status,
            ...(proposed.deduplicated ? { reusedExisting: true } : {}),
            ...(pendingApproval
              ? {
                  executed: false,
                  requiresApproval: true,
                  notice:
                    "This write tool has NOT executed yet and is waiting for explicit user approval. Ask the user to confirm or reject the approval card, and do NOT compute, assume, or state any result until approval succeeds.",
                }
              : {}),
          },
          {
            kind: "tool",
            tool: "proposeMcpWrite",
            ...(target === undefined ? {} : { target }),
            mutating: true,
          },
        );
      }
      return toolResult(call, { error: "mcpUnavailable" }, undefined, false, target);
    });
    const nativeExecution = executeSilanTool(call, {
      workGitAndValidation: bindWorkGitAndValidationTools(
        yield* service.getRunWorkTools(),
        job,
        run,
        commandId,
      ),
      ...buildForegroundToolActions({
        sql,
        outbox,
        experiences,
        unifiedMemory,
        memoryTemporal,
        runs,
        store,
        control,
        digest,
        service,
        fenceRunning,
        job,
        run,
        commandId,
        repeated,
        conversation,
        ...(actorBotProfile ? { actorBotProfile } : {}),
        ...(botMemoryActor ? { botMemoryActor } : {}),
        currentSpace,
        webSearchCredential,
        hasUsedWebSearch,
        markHasUsedWebSearch,
        disclosure,
        contextBasisInput,
        contextBasisTimeZone,
        steered,
        exchange,
        recallFinished,
        recalledResults,
        namedNotes,
        workFileReads,
        crossSpaceApprovedIds,
        workPermit,
        yieldForWork,
        trackMemoryAccess,
        authorizeRetraction,
        markHasRunProposedWork,
        markHasCreatedNote,
        markHasFoundMaterials,
        advanceNextEpoch: (next, preserve = false) => {
          preserveExchange = preserve;
          nextEpoch = next;
        },
      }),
    });
    const execution = Effect.suspend(() => {
      if (call.toolName === "delegateSubtask") return delegateSubtask(call);
      if (call.toolName === "proposeMcpWrite" && canProposeWrite) return proposeExternal;
      if (needsApproval) return proposeExternal;
      if (external) return runExternal;
      if (call.toolName.startsWith("mcp_")) {
        return Effect.succeed(toolResult(call, { error: "toolUnavailable" }));
      }
      return nativeExecution;
    }).pipe(
      Effect.provideService(
        SilanJournalCommand,
        state === "pending" ? { job, commandId } : undefined,
      ),
      Effect.timeoutOrElse({
        duration: call.toolName === "delegateSubtask" ? SUBTASK_TOOL_TIMEOUT : TOOL_TIMEOUT,
        orElse: () =>
          Effect.succeed(dispatched ? silanRecoveredTool(call, "unknown") : silanToolTimeout(call)),
      }),
    );
    const rawOutcome = yield* (
      state === "committed" || state === "unknown"
        ? Effect.succeed(silanRecoveredTool(call, state))
        : execution
    ).pipe(
      Effect.ensuring(announceTool ? control.clearToolStarted(text, call.toolCallId) : Effect.void),
    );
    const toolDurationMs = Math.max(0, (yield* Clock.currentTimeMillis) - toolStartedAt);
    const outcome = {
      ...rawOutcome,
      activity: attachActivityDuration(rawOutcome.activity, toolDurationMs, toolTextOffset),
    };
    deps.recordToolOutcome?.(call, outcome.response.content);
    const activityHasError =
      outcome.activity?.kind === "tool" && outcome.activity.error !== undefined;
    if (
      (isWriteSilanTool(call) || writeExternal) &&
      !activityHasError &&
      !outcome.response.content.includes('"error":')
    ) {
      identicalCallCounts.clear();
    }
    if (state === "pending") {
      if (writeExternal && !needsApproval) {
        yield* outbox.settleExternalAction(
          job,
          commandId,
          !dispatched ? "finished" : externalCommitted ? "committed" : "unknown",
        );
      } else {
        yield* outbox.finishAction(job, commandId);
      }
    }
    yield* hooks.emit({ phase: "postTool", runId: run.id, tool: call.toolName });
    const echoedCall = outcome.redactCall ? { ...call, arguments: {} } : call;
    const argumentsDigest = yield* digest.digestHex(
      Digest.sha256,
      runtimeEncoder.encode(stableStringify(echoedCall.arguments)),
    );
    const compactedSummary = outcome.redactCall
      ? undefined
      : summarizeCompactedToolCall(echoedCall);
    const reference: CompactedResult = {
      id: `r${iteration}.${call.index}`,
      tool: call.toolName,
      argumentsDigest: argumentsDigest.slice(0, 16),
      resultTokens: outcome.resultTokens,
      ...(compactedSummary === undefined ? {} : { summary: compactedSummary }),
    };
    return { echoedCall, reference, nextEpoch, preserveExchange, ...outcome };
  });
}

export const appendSurplusCallOutcomes = Effect.fnUntraced(function* (input: {
  readonly digest: Digest.Digest["Service"];
  readonly iteration: number;
  readonly surplusCalls: ReadonlyArray<SilanModelToolCall>;
  readonly echoedCalls: SilanModelToolCall[];
  readonly responses: ToolResult[];
  readonly saved: SavedToolResult[];
}) {
  const { digest, iteration, surplusCalls, echoedCalls, responses, saved } = input;
  let redactedAny = false;
  for (const call of surplusCalls) {
    const redactCall = isPrivateToolCall(call);
    const outcome = toolResult(
      call,
      {
        error: "roundCallLimit",
        limit: MAX_ROUND_CALLS,
        message: `At most ${MAX_ROUND_CALLS} tool calls run per round; re-issue this call in the next round.`,
      },
      undefined,
      redactCall,
    );
    if (redactCall) redactedAny = true;
    const echoedCall = redactCall ? { ...call, arguments: {} } : call;
    const argumentsDigest = yield* digest.digestHex(
      Digest.sha256,
      runtimeEncoder.encode(stableStringify(echoedCall.arguments)),
    );
    const compactedSummary = redactCall ? undefined : summarizeCompactedToolCall(echoedCall);
    const reference: CompactedResult = {
      id: `r${iteration}.${call.index}`,
      tool: call.toolName,
      argumentsDigest: argumentsDigest.slice(0, 16),
      resultTokens: outcome.resultTokens,
      ...(compactedSummary === undefined ? {} : { summary: compactedSummary }),
    };
    echoedCalls.push(echoedCall);
    responses.push(outcome.response);
    saved.push({
      reference,
      content: outcome.response.content,
      materialId: undefined,
      recalled: undefined,
      openedMemoryRound: undefined,
    });
  }
  return { redactedAny };
});
