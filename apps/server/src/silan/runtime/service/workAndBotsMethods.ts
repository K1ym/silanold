import type { CommandId, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type {
  SilanAppendBotSkillNoteInput,
  SilanBotId,
  SilanBotProjectRole,
  SilanBotTemplateId,
  SilanBotTenancy,
  SilanCreateBotFromTemplateInput,
  SilanDecideBotRequestInput,
  SilanGetBotRosterInput,
  SilanLaunchBotThreadInput,
  SilanMutateBotCategoryInput,
  SilanMutateBotGroupInput,
  SilanMutateBotInput,
  SilanSetBotRunnerOverrideInput,
  SilanSetProjectGovernanceInput,
  SilanSetSpaceGovernanceInput,
  SilanStopBotInput,
} from "@t3tools/contracts/silan/bots";
import type { SilanWorkAction } from "@t3tools/contracts/silan/delegation";
import type {
  SilanConversationId,
  SilanMemoryId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { SilanMcpError, type SilanConfigureMcpInput } from "@t3tools/contracts/silan/mcp";
import { SilanAccessDeniedError, type SilanModelToolCall } from "@t3tools/contracts/silan/protocol";
import {
  SilanWorkError,
  type SilanCancelWorkInput,
  type SilanCleanupWorktreeInput,
  type SilanDecideWorkInput,
  type SilanDecideWorkResult,
  type SilanListWorkFileSnapshotsInput,
  type SilanListWorkInput,
  type SilanMergeWorkFastForwardInput,
  type SilanReadWorkDiffInput,
  type SilanReadWorkFile,
  type SilanRebaseWorkInput,
  type SilanRecordWorkJudgement,
  type SilanRestoreWorkFilesInput,
  type SilanRunWorkGateRequest,
  type SilanSteerWorkInput,
  type SilanRequestWorkReworkInput,
  type SilanReleaseWorktreeInput,
  type SilanRunWorkEvalInput,
  type SilanWorkValidationTarget,
  type SilanStartWorkBlindReviewInput,
  type SilanDecideWorkBlindReviewInput,
  type SilanStartWorkInput,
  type SilanWork,
  type SilanWorkAttemptInput,
  type SilanWorkId,
  type SilanWorkProposal,
  type SilanWorkResultTarget,
} from "@t3tools/contracts/silan/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { SILAN_LIGHT_WORK_INSTANCE_ID } from "../../execution/delegation/workAttemptModel.ts";
import type { SilanJob } from "../../foundation/SilanOutbox.ts";
import type * as SilanStore from "../../foundation/SilanStore.ts";
import { toBotMemoryTemporal } from "../../memory/SilanMemoryTemporal.ts";
import type { NoteRun, SilanServiceContext } from "./shared.ts";

import { makeForegroundWorkMethods } from "./workAndBotsMethods.foreground.ts";

export function makeWorkAndBotsMethods(ctx: SilanServiceContext, sql: SqlClient.SqlClient) {
  const {
    store,
    work,
    bots,
    mcp,
    delegation,
    actions,
    control,
    unifiedMemory,
    memoryTemporal,
    gate,
    publishLiveEvent,
    authorizeNoteRun,
  } = ctx;
  const mcpUnavailable = Effect.fail(new SilanMcpError({ reason: "unavailable" }));
  const unavailable = Effect.fail(new SilanWorkError({ reason: "providerUnavailable" }));

  const publishWorkChange = Effect.fn("SilanService.publishWorkChange")(function* (
    { environmentId, ownerScope, conversationId }: SilanWork,
    sequence: number,
  ) {
    yield* publishLiveEvent({
      type: "workChanged",
      environmentId,
      ownerScope,
      conversationId,
      sequence,
    });
  });

  const invokeRunMcp = Effect.fn("SilanService.invokeRunMcp")(
    function* (
      job: SilanJob,
      run: NoteRun,
      call: SilanModelToolCall,
      category: "read" | "write",
      beforeWrite: Effect.Effect<void, SqlError.SqlError | SilanAccessDeniedError>,
    ) {
      if (!mcp) return yield* mcpUnavailable;
      const authorize = control
        .fenceRunning(job, run)
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      const owner = yield* authorize;
      const conversation = yield* store.readConversation(owner, run.conversationId);
      const callSpaceId = conversation.spaceId ?? null;
      if (category === "read") {
        return yield* mcp.invoke(
          authorize,
          call.toolName,
          call.arguments,
          "read",
          undefined,
          callSpaceId,
        );
      }
      const { workId, claimId } = yield* Effect.acquireRelease(
        work.claimMcp(authorize, run, call),
        ({ workId, claimId }) => work.releaseClaim(workId, claimId).pipe(Effect.orDie),
      );
      const result = yield* mcp.invoke(
        authorize,
        call.toolName,
        call.arguments,
        "write",
        work
          .withClaim(authorize, workId, claimId, () => beforeWrite)
          .pipe(Effect.mapError(() => new SilanMcpError({ reason: "denied" }))),
        callSpaceId,
      );
      if (!result.isError) {
        const committed = yield* work.commitResult(authorize, workId, claimId, Effect.void);
        yield* publishWorkChange(committed.work, committed.sequence);
      }
      return result;
    },
    Effect.scoped,
    Effect.catchTags({
      SilanWorkError: () => Effect.fail(new SilanMcpError({ reason: "denied" })),
      SqlError: () => Effect.fail(new SilanMcpError({ reason: "failed" })),
      SilanConversationNotFoundError: () => Effect.fail(new SilanMcpError({ reason: "denied" })),
    }),
  );

  const publishWork = Effect.fn("SilanService.publishWork")(function* ({
    result,
    sequence,
    replayed,
  }: SilanStore.Committed<SilanDecideWorkResult>) {
    if (!replayed) yield* publishWorkChange(result.work, sequence);
    return result;
  });

  const decideWork = Effect.fn("SilanService.decideWork")((
    caller: SilanStore.SilanCaller,
    input: SilanDecideWorkInput,
    approve: boolean,
  ) => {
    const authorize = actions.authorizeClient(caller);
    if (!approve && delegation)
      return delegation.revoke(authorize, input).pipe(Effect.flatMap(publishWork));
    return gate.withPermit(
      work
        .decide(authorize, input, approve)
        .pipe(Effect.flatMap(publishWork), Effect.uninterruptible),
    );
  });

  const listWork = Effect.fn("SilanService.listWork")(
    (caller: SilanStore.SilanCaller, input: SilanListWorkInput) =>
      (delegation ?? work).list(actions.authorizeClient(caller), input),
  );
  const approveWork = Effect.fn("SilanService.approveWork")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanDecideWorkInput,
  ) {
    if (!delegation) return yield* decideWork(caller, input, true);
    const { approval, execution } = yield* delegation.approveAndPrepare(
      actions.authorizeClient(caller),
      input,
      publishWorkChange,
      publishLiveEvent,
    );
    return { ...approval.result, ...execution };
  });
  const drainQueuedWork = Effect.suspend(
    () => delegation?.drainQueuedWork(publishWorkChange, publishLiveEvent) ?? Effect.void,
  );
  const revokeWork = Effect.fn("SilanService.revokeWork")(
    (caller: SilanStore.SilanCaller, input: SilanDecideWorkInput) =>
      decideWork(caller, input, false),
  );
  const startWork = Effect.fn("SilanService.startWork")(
    (caller: SilanStore.SilanCaller, input: SilanStartWorkInput) =>
      delegation
        ?.start(
          actions.authorizeClient(caller),
          input,
          publishWorkChange,
          undefined,
          publishLiveEvent,
        )
        .pipe(Effect.map(({ result }) => result)) ?? unavailable,
  );
  const cancelWork = Effect.fn("SilanService.cancelWork")(
    (caller: SilanStore.SilanCaller, input: SilanCancelWorkInput) =>
      delegation
        ?.cancel(actions.authorizeClient(caller), input)
        .pipe(Effect.flatMap(publishWork)) ?? unavailable,
  );
  const acceptWork = Effect.fn("SilanService.acceptWork")(
    (caller: SilanStore.SilanCaller, input: SilanWorkAttemptInput) =>
      delegation
        ?.decideResult(actions.authorizeClient(caller), input, true)
        .pipe(Effect.flatMap(publishWork)) ?? unavailable,
  );
  const rejectWork = Effect.fn("SilanService.rejectWork")(
    (caller: SilanStore.SilanCaller, input: SilanWorkAttemptInput) =>
      delegation
        ?.decideResult(actions.authorizeClient(caller), input, false)
        .pipe(Effect.flatMap(publishWork)) ?? unavailable,
  );
  const publishRestoredWork = Effect.fn("SilanService.publishRestoredWork")(function* <
    R extends { readonly work: SilanWork },
  >({ result, sequence }: { readonly result: R; readonly sequence: number }) {
    yield* publishWorkChange(result.work, sequence);
    return result;
  });
  const listWorkFileSnapshots = Effect.fn("SilanService.listWorkFileSnapshots")(
    (caller: SilanStore.SilanCaller, input: SilanListWorkFileSnapshotsInput) =>
      delegation?.listWorkFileSnapshots(actions.authorizeClient(caller), input) ?? unavailable,
  );
  const restoreWorkFiles = Effect.fn("SilanService.restoreWorkFiles")(
    (caller: SilanStore.SilanCaller, input: SilanRestoreWorkFilesInput) =>
      delegation
        ?.restoreWorkFiles(actions.authorizeClient(caller), input)
        .pipe(Effect.flatMap(publishRestoredWork)) ?? unavailable,
  );
  const publishWorkMutationEvent = Effect.fn("SilanService.publishWorkMutationEvent")(function* (
    owner: SilanStore.SilanOwner,
    updatedWork: SilanWork,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const sequence = yield* store.nextScopeEventSequence(owner, now).pipe(Effect.orDie);
    if (sequence > 0) {
      yield* publishWorkChange(updatedWork, sequence);
    }
  });
  const readWorkDiff = Effect.fn("SilanService.readWorkDiff")(
    (caller: SilanStore.SilanCaller, input: SilanReadWorkDiffInput) =>
      delegation?.readWorkDiff(actions.authorizeClient(caller), input) ?? unavailable,
  );
  const rebaseWork = Effect.fn("SilanService.rebaseWork")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanRebaseWorkInput,
  ) {
    if (!delegation) return yield* unavailable;
    const owner = yield* actions.authorizeClient(caller);
    const result = yield* delegation.rebaseWork(owner, input);
    if (result.status === "rebased") {
      yield* publishWorkMutationEvent(owner, result.work);
    }
    return result;
  }, Effect.uninterruptible);
  const mergeWorkFastForward = Effect.fn("SilanService.mergeWorkFastForward")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanMergeWorkFastForwardInput,
  ) {
    if (!delegation) return yield* unavailable;
    const owner = yield* actions.authorizeClient(caller);
    const result = yield* delegation.mergeWorkFastForward(owner, input);
    yield* publishWorkMutationEvent(owner, result.work);
    return result;
  }, Effect.uninterruptible);
  const runWorkGate = Effect.fn("SilanService.runWorkGate")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanRunWorkGateRequest,
  ) {
    if (!delegation) return yield* unavailable;
    const owner = yield* actions.authorizeClient(caller);
    if ("profileId" in input)
      return yield* delegation.startWorkGate(owner, input, publishLiveEvent);
    const result = yield* delegation.runWorkGate(owner, input);
    yield* publishWorkMutationEvent(owner, result.work);
    return result;
  });
  const steerWork = Effect.fn("SilanService.steerWork")(
    (caller: SilanStore.SilanCaller, input: SilanSteerWorkInput) =>
      delegation?.steerWork(actions.authorizeClient(caller), input, publishWorkChange) ??
      unavailable,
  );
  const requestWorkRework = Effect.fn("SilanService.requestWorkRework")(
    (caller: SilanStore.SilanCaller, input: SilanRequestWorkReworkInput) =>
      delegation
        ?.requestWorkRework(
          actions.authorizeClient(caller),
          input,
          publishWorkChange,
          publishLiveEvent,
        )
        .pipe(Effect.map(({ result }) => result)) ?? unavailable,
  );
  const releaseWorktree = Effect.fn("SilanService.releaseWorktree")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanReleaseWorktreeInput,
  ) {
    if (!delegation) return yield* unavailable;
    const owner = yield* actions.authorizeClient(caller);
    return yield* delegation.releaseWorktree(owner, input);
  });
  const cleanupWorktree = Effect.fn("SilanService.cleanupWorktree")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanCleanupWorktreeInput,
  ) {
    if (!delegation) return yield* unavailable;
    const owner = yield* actions.authorizeClient(caller);
    return yield* delegation.cleanupWorktree(owner, input);
  });
  const runWorkEval = Effect.fn("SilanService.runWorkEval")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanRunWorkEvalInput,
  ) {
    if (!delegation) return yield* unavailable;
    return yield* delegation.runWorkEval(
      yield* actions.authorizeClient(caller),
      input,
      publishLiveEvent,
    );
  });
  const getWorkValidationStatus = Effect.fn("SilanService.getWorkValidationStatus")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanWorkValidationTarget,
  ) {
    if (!delegation) return yield* unavailable;
    return yield* delegation.getWorkValidationStatus(yield* actions.authorizeClient(caller), input);
  });
  const cancelWorkValidation = Effect.fn("SilanService.cancelWorkValidation")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanWorkValidationTarget,
  ) {
    if (!delegation) return yield* unavailable;
    return yield* delegation.cancelWorkValidation(yield* actions.authorizeClient(caller), input);
  });
  const startWorkBlindReview = Effect.fn("SilanService.startWorkBlindReview")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanStartWorkBlindReviewInput,
  ) {
    if (!delegation) return yield* unavailable;
    return yield* delegation.startWorkBlindReview(
      yield* actions.authorizeClient(caller),
      input,
      publishLiveEvent,
      caller?.sessionId,
    );
  });
  const decideWorkBlindReview = Effect.fn("SilanService.decideWorkBlindReview")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanDecideWorkBlindReviewInput,
  ) {
    if (!delegation) return yield* unavailable;
    const owner = yield* actions.authorizeClient(caller);
    const result = yield* delegation.decideWorkBlindReview(
      owner,
      input,
      publishWorkChange,
      publishLiveEvent,
    );
    yield* publishWorkMutationEvent(owner, result);
    return result;
  });
  const getBotRoster = Effect.fn("SilanService.getBotRoster")(
    (caller: SilanStore.SilanCaller, input?: SilanGetBotRosterInput) =>
      bots.getRoster(actions.authorizeClient(caller), input),
  );
  const listBotTemplates = Effect.fn("SilanService.listBotTemplates")(
    (caller: SilanStore.SilanCaller) => bots.listTemplates(actions.authorizeClient(caller)),
  );
  const createBotFromTemplate = Effect.fn("SilanService.createBotFromTemplate")(
    (caller: SilanStore.SilanCaller, input: SilanCreateBotFromTemplateInput) =>
      bots.createFromTemplate(actions.authorizeClient(caller), input, publishLiveEvent),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const mutateBot = Effect.fn("SilanService.mutateBot")(
    (caller: SilanStore.SilanCaller, input: SilanMutateBotInput) =>
      bots.mutateBot(actions.authorizeClient(caller), input, publishLiveEvent),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const mutateBotCategory = Effect.fn("SilanService.mutateBotCategory")(
    (caller: SilanStore.SilanCaller, input: SilanMutateBotCategoryInput) =>
      bots.mutateCategory(actions.authorizeClient(caller), input, publishLiveEvent),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const setProjectGovernance = Effect.fn("SilanService.setProjectGovernance")(
    (caller: SilanStore.SilanCaller, input: SilanSetProjectGovernanceInput) =>
      bots.setProjectGovernance(actions.authorizeClient(caller), input, publishLiveEvent),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const setSpaceGovernance = Effect.fn("SilanService.setSpaceGovernance")(
    (caller: SilanStore.SilanCaller, input: SilanSetSpaceGovernanceInput) =>
      bots.setSpaceGovernance(actions.authorizeClient(caller), input, publishLiveEvent),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const mutateBotGroup = Effect.fn("SilanService.mutateBotGroup")(
    (caller: SilanStore.SilanCaller, input: SilanMutateBotGroupInput) =>
      bots.mutateGroup(
        actions.authorizeClient(caller),
        input,
        publishLiveEvent,
        delegation?.readWorkDiff,
      ),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const launchBotThread = Effect.fn("SilanService.launchBotThread")(
    (caller: SilanStore.SilanCaller, input: SilanLaunchBotThreadInput) =>
      bots.launchBotThread(actions.authorizeClient(caller), input, publishLiveEvent),
  );
  const setBotRunnerOverride = Effect.fn("SilanService.setBotRunnerOverride")(
    (caller: SilanStore.SilanCaller, input: SilanSetBotRunnerOverrideInput) =>
      bots.setBotRunnerOverride(actions.authorizeClient(caller), input, publishLiveEvent),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const stopBot = Effect.fn("SilanService.stopBot")(
    (caller: SilanStore.SilanCaller, input: SilanStopBotInput) =>
      bots.stopBot(actions.authorizeClient(caller), input, publishLiveEvent),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const decideBotRequest = Effect.fn("SilanService.decideBotRequest")(
    (caller: SilanStore.SilanCaller, input: SilanDecideBotRequestInput) =>
      bots.decideBotRequest(actions.authorizeClient(caller), input, publishLiveEvent),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const appendBotSkillNote = Effect.fn("SilanService.appendBotSkillNote")(
    (caller: SilanStore.SilanCaller, input: SilanAppendBotSkillNoteInput) =>
      bots.appendBotSkillNote(actions.authorizeClient(caller), input, (event) =>
        publishLiveEvent({
          type: "notesChanged",
          environmentId: event.environmentId,
          ownerScope: event.ownerScope,
          sequence: event.sequence,
          changes: [event.change],
        }),
      ),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const verifyRunWork = Effect.fn("SilanService.verifyRunWork")(
    (job: SilanJob, run: NoteRun, commandId: CommandId, input: SilanWorkResultTarget) =>
      delegation
        ?.verify(authorizeNoteRun(job, run), {
          ...input,
          conversationId: run.conversationId,
          commandId,
        })
        .pipe(Effect.flatMap(publishWork)) ?? unavailable,
  );
  const readRunWorkFile = Effect.fn("SilanService.readRunWorkFile")(function* (
    job: SilanJob,
    run: NoteRun,
    input: SilanReadWorkFile,
  ) {
    if (!delegation) return yield* unavailable;
    const authorize = authorizeNoteRun(job, run);
    const file = yield* delegation.readFile(authorize, {
      ...input,
      conversationId: run.conversationId,
    });
    yield* delegation
      .markConsumed(
        authorize,
        { conversationId: run.conversationId, workIds: [input.workId] },
        publishWorkChange,
      )
      .pipe(Effect.ignore);
    return file;
  });
  const recordRunWorkJudgement = Effect.fn("SilanService.recordRunWorkJudgement")(
    (job: SilanJob, run: NoteRun, commandId: CommandId, input: SilanRecordWorkJudgement) =>
      delegation
        ?.recordJudgement(authorizeNoteRun(job, run), {
          ...input,
          conversationId: run.conversationId,
          commandId,
        })
        .pipe(Effect.flatMap(publishWork)) ?? unavailable,
  );
  const configureMcp = Effect.fn("SilanService.configureMcp")(
    (caller: SilanStore.SilanCaller, input: SilanConfigureMcpInput) =>
      mcp?.configure(actions.authorizeClient(caller), input) ?? mcpUnavailable,
  );
  const runMcpTools = Effect.fn("SilanService.runMcpTools")(function* (
    job: SilanJob,
    run: NoteRun,
  ) {
    if (!mcp) return { tools: [], proposableWrites: [], canProposeWrite: false };
    const authorize = control
      .fenceRunning(job, run)
      .pipe(Effect.catchTags({ SqlError: Effect.die }));
    const approved = yield* work
      .approvedMcp(authorize, run)
      .pipe(Effect.catchTags({ SilanWorkError: () => Effect.succeed([]) }));
    return yield* mcp.available(
      authorize,
      approved.map(({ operation }) => operation),
    );
  });
  const proposeRunMcpWrite = Effect.fn("SilanService.proposeRunMcpWrite")(function* (
    job: SilanJob,
    run: NoteRun,
    commandId: CommandId,
    input: {
      readonly server: string;
      readonly tool: string;
      readonly arguments: SilanModelToolCall["arguments"];
      readonly goal: string;
      readonly askUser: boolean;
      readonly approvalReason?: string;
      readonly actions?: ReadonlyArray<SilanWorkAction>;
    },
  ) {
    if (!mcp) return yield* mcpUnavailable;
    const authorize = control
      .fenceRunning(job, run)
      .pipe(Effect.catchTags({ SqlError: Effect.die }));
    const operation = yield* mcp.resolveWrite(authorize, input.server, input.tool, input.arguments);
    return yield* work
      .propose(
        authorize,
        run,
        commandId,
        {
          title: "MCP write",
          goal: input.goal,
          askUser: true,
          ...(input.approvalReason === undefined ? {} : { approvalReason: input.approvalReason }),
          ...(input.actions === undefined ? {} : { actions: input.actions }),
          categories: ["write"],
          budget: 1,
          expiresInMinutes: 30,
          mcpOperation: operation,
        },
        { server: input.server, tool: input.tool },
      )
      .pipe(Effect.flatMap(publishWork));
  });
  const startRunWork = Effect.fn("SilanService.startRunWork")(
    (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: Omit<SilanStartWorkInput, "commandId" | "conversationId">,
    ) =>
      delegation
        ?.start(
          authorizeNoteRun(job, run),
          { ...input, conversationId: run.conversationId, commandId },
          publishWorkChange,
          run.id,
          publishLiveEvent,
        )
        .pipe(Effect.map(({ result }) => result)) ?? unavailable,
  );
  const checkRunWork = Effect.fn("SilanService.checkRunWork")(function* (
    job: SilanJob,
    run: NoteRun,
    workId?: SilanWorkId,
  ) {
    const authorize = authorizeNoteRun(job, run);
    const works =
      workId === undefined
        ? yield* (delegation ?? work)
            .list(authorize, { conversationId: run.conversationId })
            .pipe(Effect.map(({ works }) => works.slice(0, 8)))
        : [
            yield* (
              delegation?.check(authorize, {
                conversationId: run.conversationId,
                workId,
              }) ??
                work
                  .get(authorize, { conversationId: run.conversationId, workId })
                  .pipe(Effect.map(({ work }) => work))
            ),
          ];
    if (!delegation) return works;
    const consumableIds = works
      .filter(
        (item) =>
          item.status === "completed" &&
          item.delegation?.status === "executed" &&
          item.delegation.consumedAt === undefined,
      )
      .map((item) => item.id);
    if (consumableIds.length === 0) return works;
    const stamped = yield* delegation
      .markConsumed(
        authorize,
        { conversationId: run.conversationId, workIds: consumableIds },
        publishWorkChange,
      )
      .pipe(Effect.orElseSucceed(() => new Map<SilanWork["id"], SilanWork>()));
    return works.map((item) => stamped.get(item.id) ?? item);
  });
  const listAvailableWorkExecutors = Effect.fn("SilanService.listAvailableWorkExecutors")(
    function* () {
      const executors = [...(yield* work.listAvailableExecutors())];
      // The configured Silan model is a valid Work executor: it runs the
      // light runner (no coding CLI) through SilanLightWorkRunner.
      const binding = yield* ctx.model.binding.pipe(Effect.option);
      if (Option.isSome(binding)) {
        executors.push({
          instanceId: SILAN_LIGHT_WORK_INSTANCE_ID,
          driver: "silanModel",
          model: binding.value.selection.model,
        });
      }
      return executors;
    },
  );
  const cancelRunWork = Effect.fn("SilanService.cancelRunWork")(
    (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: Omit<SilanCancelWorkInput, "commandId" | "conversationId">,
    ) =>
      delegation
        ?.cancel(authorizeNoteRun(job, run), {
          ...input,
          conversationId: run.conversationId,
          commandId,
        })
        .pipe(Effect.flatMap(publishWork)) ?? unavailable,
  );
  const proposeRunWork = Effect.fn("SilanService.proposeRunWork")(
    function* (job: SilanJob, run: NoteRun, commandId: CommandId, input: SilanWorkProposal) {
      const proposed = yield* work.propose(authorizeNoteRun(job, run), run, commandId, input);
      const published = yield* publishWork(proposed);
      return proposed.memoryGrants === undefined
        ? published
        : { ...published, memoryGrants: proposed.memoryGrants };
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const isBotThread = Effect.fn("SilanService.isBotThread")(function* (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) {
    if (!unifiedMemory) return false;
    const identity = yield* bots.readBotThreadIdentity(environmentId, threadId);
    return identity !== undefined;
  });
  const searchBotMemoryForThread = Effect.fn("SilanService.searchBotMemoryForThread")(function* (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    input: { readonly query: string; readonly limit?: number | undefined },
  ) {
    if (!unifiedMemory) return yield* new SilanAccessDeniedError({});
    const identity = yield* bots.readBotThreadIdentity(environmentId, threadId);
    if (!identity) return yield* new SilanAccessDeniedError({});
    return yield* unifiedMemory.searchBotMemories(
      { environmentId: identity.environmentId, ownerScope: identity.ownerScope },
      {
        botId: identity.botId,
        spaceId: identity.spaceId,
        workId: identity.workId,
        threadId,
        conversationId: identity.conversationId,
        query: input.query,
        limit: input.limit,
      },
    );
  });
  const openBotMemoryForThread = Effect.fn("SilanService.openBotMemoryForThread")(function* (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    input: {
      readonly memoryIds?: ReadonlyArray<SilanMemoryId> | undefined;
      readonly noteObjectId?: SilanWorkObjectId | undefined;
      readonly noteSectionId?: string | undefined;
    },
  ) {
    if (!unifiedMemory) return yield* new SilanAccessDeniedError({});
    const identity = yield* bots.readBotThreadIdentity(environmentId, threadId);
    if (!identity) return yield* new SilanAccessDeniedError({});
    const memOwner = { environmentId: identity.environmentId, ownerScope: identity.ownerScope };
    const opened = yield* unifiedMemory.openBotMemories(memOwner, {
      botId: identity.botId,
      spaceId: identity.spaceId,
      workId: identity.workId,
      threadId,
      conversationId: identity.conversationId,
      memoryIds: input.memoryIds,
      noteObjectId: input.noteObjectId,
      noteSectionId: input.noteSectionId,
    });
    if (!memoryTemporal || opened.entries.length === 0) return opened;
    const temporals = yield* memoryTemporal.getManyByLineages(
      memOwner,
      opened.entries.map(({ entry }) => entry.lineageId),
    );
    if (temporals.size === 0) return opened;
    return {
      ...opened,
      entries: opened.entries.map((item) => {
        const facet = temporals.get(item.entry.lineageId);
        return facet ? { ...item, temporal: toBotMemoryTemporal(facet) } : item;
      }),
    };
  });
  const listRunBots = Effect.fn("SilanService.listRunBots")(
    (
      job: SilanJob,
      run: NoteRun,
      spaceId?: SilanSpaceId | null,
      conversationId?: SilanConversationId,
    ) =>
      authorizeNoteRun(job, run).pipe(
        Effect.flatMap((owner) => bots.listActiveForContext(owner, spaceId, conversationId)),
      ),
  );
  const readRunNowSurface = Effect.fn("SilanService.readRunNowSurface")(
    (
      job: SilanJob,
      run: NoteRun,
      options: {
        readonly nowMs: number;
        readonly previousUserMessageAt?: string;
        readonly timeZone?: string;
        readonly uiLocale?: string;
      },
    ) =>
      authorizeNoteRun(job, run).pipe(
        Effect.flatMap((owner) => bots.readNowSurface(owner, options)),
      ),
  );
  const listRunBotTemplates = Effect.fn("SilanService.listRunBotTemplates")(
    (job: SilanJob, run: NoteRun) => bots.listTemplates(authorizeNoteRun(job, run)),
  );
  const createRunBotFromTemplate = Effect.fn("SilanService.createRunBotFromTemplate")(
    function* (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: {
        readonly templateId: SilanBotTemplateId;
        readonly locale?: "en" | "zh" | undefined;
        readonly name?: string | undefined;
        readonly avatarPresetId?: string | undefined;
        readonly summary?: string | undefined;
        readonly instructions?: string | undefined;
        readonly tenancy?: SilanBotTenancy | undefined;
        readonly suggestedSpaces?:
          | ReadonlyArray<{
              readonly spaceId: SilanSpaceId;
              readonly role: SilanBotProjectRole;
            }>
          | undefined;
      },
    ) {
      const authorize = authorizeNoteRun(job, run);
      const owner = yield* authorize;
      const conversation = yield* store
        .readConversation(owner, run.conversationId)
        .pipe(Effect.mapError(() => new SilanAccessDeniedError({})));
      const boundSpaceId = input.tenancy === "temporary" ? (conversation.spaceId ?? null) : null;
      return yield* bots.createFromTemplateRun(
        authorize,
        {
          commandId,
          templateId: input.templateId,
          ...(input.locale === undefined ? {} : { locale: input.locale }),
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.avatarPresetId === undefined ? {} : { avatar: { seed: input.avatarPresetId } }),
          ...(input.summary === undefined ? {} : { summary: input.summary }),
          ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
          ...(input.tenancy === undefined ? {} : { tenancy: input.tenancy }),
          ...(boundSpaceId === null ? {} : { spaceId: boundSpaceId }),
          ...(input.suggestedSpaces === undefined
            ? {}
            : {
                spaceMemberships: input.suggestedSpaces.map(({ spaceId, role }) => ({
                  spaceId,
                  role,
                  access: role === "reviewer" ? ("readOnly" as const) : ("workspaceWrite" as const),
                  maxHelpers: role === "lead" ? 2 : 0,
                })),
              }),
        },
        publishLiveEvent,
      );
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const proposeRunBot = Effect.fn("SilanService.proposeRunBot")(
    function* (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: {
        readonly templateId?: SilanBotTemplateId | undefined;
        readonly avatarPresetId?: string | undefined;
        readonly name: string;
        readonly summary: string;
        readonly instructions?: string | undefined;
        readonly rationale: string;
        readonly tenancy: SilanBotTenancy;
        readonly suggestedProjects?:
          | ReadonlyArray<{
              readonly projectId: ProjectId;
              readonly role: SilanBotProjectRole;
            }>
          | undefined;
        readonly suggestedSpaces?:
          | ReadonlyArray<{
              readonly spaceId: SilanSpaceId;
              readonly role: SilanBotProjectRole;
            }>
          | undefined;
      },
    ) {
      const authorize = authorizeNoteRun(job, run);
      const owner = yield* authorize;
      const conversation = yield* store
        .readConversation(owner, run.conversationId)
        .pipe(Effect.mapError(() => new SilanAccessDeniedError({})));
      return yield* bots.proposeFromRun(
        authorize,
        {
          ...input,
          commandId,
          conversationId: run.conversationId,
          runId: run.id,
          spaceId: conversation.spaceId ?? null,
        },
        publishLiveEvent,
      );
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const loadRunActorBot = Effect.fn("SilanService.loadRunActorBot")(function* (
    job: SilanJob,
    run: NoteRun,
    botId: SilanBotId,
    spaceId: SilanSpaceId | null,
    conversationKind?: "main" | "botDirect" | "group" | null,
  ) {
    if (!bots) return undefined;
    const owner = yield* control
      .fenceRunning(job, run)
      .pipe(Effect.catchTags({ SqlError: Effect.die }));
    return yield* bots.loadRunActorBot(owner, botId, spaceId, conversationKind);
  });

  const recordRunBotSkillLesson = Effect.fn("SilanService.recordRunBotSkillLesson")(
    (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: {
        readonly botId: SilanBotId;
        readonly lesson: string;
      },
    ) =>
      bots.recordBotSkillLesson(
        authorizeNoteRun(job, run),
        {
          commandId,
          botId: input.botId,
          lesson: input.lesson,
        },
        (event) =>
          publishLiveEvent({
            type: "notesChanged",
            environmentId: event.environmentId,
            ownerScope: event.ownerScope,
            sequence: event.sequence,
            changes: [event.change],
          }),
      ),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const foregroundWorkTools = makeForegroundWorkMethods(
    ctx,
    sql,
    publishWorkChange,
    publishWorkMutationEvent,
  );

  return {
    publishWorkChange,
    getRunWorkTools: () => Effect.succeed(foregroundWorkTools),
    listRunWorkFileSnapshots: foregroundWorkTools.listFileSnapshots,
    restoreRunWorkFiles: foregroundWorkTools.restoreFiles,
    loadRunActorBot,
    listWork,
    approveWork,
    revokeWork,
    startWork,
    cancelWork,
    acceptWork,
    rejectWork,
    listWorkFileSnapshots,
    restoreWorkFiles,
    readWorkDiff,
    rebaseWork,
    mergeWorkFastForward,
    runWorkGate,
    drainQueuedWork,
    steerWork,
    requestWorkRework,
    releaseWorktree,
    cleanupWorktree,
    runWorkEval,
    getWorkValidationStatus,
    cancelWorkValidation,
    startWorkBlindReview,
    decideWorkBlindReview,
    getBotRoster,
    listBotTemplates,
    createBotFromTemplate,
    mutateBot,
    mutateBotCategory,
    setProjectGovernance,
    setSpaceGovernance,
    mutateBotGroup,
    launchBotThread,
    setBotRunnerOverride,
    stopBot,
    decideBotRequest,
    appendBotSkillNote,
    verifyRunWork,
    readRunWorkFile,
    recordRunWorkJudgement,
    configureMcp,
    runMcpTools,
    proposeRunMcpWrite,
    invokeRunMcp,
    startRunWork,
    checkRunWork,
    listAvailableWorkExecutors,
    cancelRunWork,
    proposeRunWork,
    isBotThread,
    searchBotMemoryForThread,
    openBotMemoryForThread,
    listRunBots,
    readRunNowSurface,
    listRunBotTemplates,
    createRunBotFromTemplate,
    proposeRunBot,
    recordRunBotSkillLesson,
  };
}
