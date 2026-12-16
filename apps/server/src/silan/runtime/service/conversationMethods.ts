import { CommandId } from "@t3tools/contracts";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import type { SilanEvacuateConversationMemoriesResult } from "../../memory/SilanMemoryStore.ts";
import {
  SilanAccessDeniedError,
  SilanConversationNotFoundError,
  type SilanAppendUserMessageInput,
  type SilanCreateConversationInput,
  type SilanEditAndResendLastMessageInput,
  type SilanForkConversationInput,
  type SilanGetConversationInput,
  type SilanListMessagesInput,
  type SilanListQueueInput,
  type SilanMutateQueueInput,
  type SilanSetConversationSpaceInput,
  type SilanSetConversationTitleInput,
} from "@t3tools/contracts/silan/protocol";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlError from "effect/sql/SqlError";

import type * as SilanActionGate from "../../execution/SilanActionGate.ts";
import type { SilanJob } from "../../foundation/SilanOutbox.ts";
import type { SilanRunScope } from "../../foundation/SilanRunStore.ts";
import type * as SilanStore from "../../foundation/SilanStore.ts";
import type { SilanServiceContext } from "./shared.ts";

export function makeConversationMethods(ctx: SilanServiceContext) {
  const {
    store,
    notes,
    runs,
    outbox,
    actions,
    control,
    memoryIndex,
    unifiedMemory,
    gate,
    prepareRun,
    publishLiveEvent,
  } = ctx;

  const forkConversation = Effect.fn("SilanService.forkConversation")(
    function* (caller: SilanStore.SilanCaller, input: SilanForkConversationInput) {
      const { result, replayed, sequence } = yield* store.forkConversation(
        caller,
        input,
        memoryIndex.copyForkMemories,
      );
      if (!replayed) {
        yield* publishLiveEvent({
          type: "conversationCreated",
          environmentId: result.conversation.environmentId,
          ownerScope: result.conversation.ownerScope,
          sequence,
          conversation: result.conversation,
        });
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const createConversation = Effect.fn("SilanService.createConversation")(
    function* (caller: SilanStore.SilanCaller, input: SilanCreateConversationInput) {
      const { result, replayed, sequence } = yield* store.createConversation(
        caller,
        input,
        prepareRun,
        notes.pinReference,
      );
      if (!replayed) {
        yield* publishLiveEvent({
          type: "conversationCreated",
          environmentId: result.conversation.environmentId,
          ownerScope: result.conversation.ownerScope,
          sequence,
          conversation: result.conversation,
          ...(result.message ? { message: result.message } : {}),
        });
      }
      if (!replayed && result.runId) {
        yield* runs.publish(result.conversation.id);
        yield* outbox.wake("foreground");
      }
      return result;
    },
    // Keep commit and publication ordered even if the originating socket disconnects.
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const appendUserMessage = Effect.fn("SilanService.appendUserMessage")(
    function* (caller: SilanStore.SilanCaller, input: SilanAppendUserMessageInput) {
      const { result, replayed, sequence } = yield* store.appendUserMessage(
        caller,
        input,
        prepareRun,
        notes.pinReference,
        (commit) => control.synchronizeAppend(input.conversationId, commit),
      );
      if (!replayed) {
        yield* publishLiveEvent({
          ...("continueFromRunId" in input
            ? { type: "conversationUpdated" as const }
            : { type: "messageAppended" as const, message: result.message }),
          environmentId: result.conversation.environmentId,
          ownerScope: result.conversation.ownerScope,
          sequence,
          conversation: result.conversation,
        });
      }
      if (!replayed && result.runId) {
        yield* runs.publish(result.conversation.id);
        yield* outbox.wake("foreground");
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const editAndResendLastMessage = Effect.fn("SilanService.editAndResendLastMessage")(
    function* (caller: SilanStore.SilanCaller, input: SilanEditAndResendLastMessageInput) {
      const { result, replayed, sequence, memorySequence } = yield* store.editAndResendLastMessage(
        caller,
        input,
        prepareRun,
        notes.pinReference,
        (commit) => control.synchronizeAppend(input.conversationId, commit),
      );
      if (!replayed) {
        yield* publishLiveEvent({
          type: "messageReplaced",
          environmentId: result.conversation.environmentId,
          ownerScope: result.conversation.ownerScope,
          sequence,
          conversation: result.conversation,
          replacedMessageId: result.replacedMessageId,
          message: result.message,
        });
        if (memorySequence > 0) {
          yield* publishLiveEvent({
            type: "memoryChanged",
            environmentId: result.conversation.environmentId,
            ownerScope: result.conversation.ownerScope,
            sequence: memorySequence,
          });
        }
        yield* runs.publish(result.conversation.id);
        yield* outbox.wake("foreground");
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const listQueue = Effect.fn("SilanService.listQueue")(
    (caller: SilanStore.SilanCaller, input: SilanListQueueInput) => store.listQueue(caller, input),
  );

  const mutateQueue = Effect.fn("SilanService.mutateQueue")(
    function* (caller: SilanStore.SilanCaller, input: SilanMutateQueueInput) {
      const { result, replayed, messageSequence, queueSequence } = yield* store.mutateQueue(
        caller,
        input,
        prepareRun,
        notes.pinReference,
        (runCommit, getStoppedRunIds) =>
          control.synchronizeQueueMutation(input.conversationId, runCommit, getStoppedRunIds),
      );
      if (!replayed) {
        if (messageSequence > 0 && result.conversation && result.message) {
          yield* publishLiveEvent({
            type: "messageAppended",
            environmentId: result.conversation.environmentId,
            ownerScope: result.conversation.ownerScope,
            sequence: messageSequence,
            conversation: result.conversation,
            message: result.message,
          });
        }
        if (queueSequence > 0) {
          yield* publishLiveEvent({
            type: "queueUpdated",
            environmentId: result.receipt.environmentId,
            ownerScope: result.receipt.targetScope,
            sequence: queueSequence,
            conversationId: input.conversationId,
            queuedMessages: result.queuedMessages,
          });
        }
        if (result.runId) {
          yield* runs.publish(input.conversationId);
          yield* outbox.wake("foreground");
        }
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const dispatchNextQueued = Effect.fn("SilanService.dispatchNextQueued")(
    function* (scope: SilanRunScope) {
      const dispatched = yield* store.dispatchNextQueued(scope);
      if (!dispatched) return false;
      yield* publishLiveEvent({
        type: "messageAppended",
        environmentId: dispatched.conversation.environmentId,
        ownerScope: dispatched.conversation.ownerScope,
        sequence: dispatched.messageSequence,
        conversation: dispatched.conversation,
        message: dispatched.message,
      });
      yield* publishLiveEvent({
        type: "queueUpdated",
        environmentId: dispatched.conversation.environmentId,
        ownerScope: dispatched.conversation.ownerScope,
        sequence: dispatched.queueSequence,
        conversationId: scope.conversationId,
        queuedMessages: dispatched.queuedMessages,
      });
      if (dispatched.runId) {
        yield* runs.publish(scope.conversationId);
        yield* outbox.wake("foreground");
      }
      return true;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const writeTitle = Effect.fn("SilanService.writeTitle")(
    function* (
      authorize: ReturnType<typeof control.fenceRunning>,
      input: SilanSetConversationTitleInput,
      job?: SilanJob,
    ) {
      const { result, replayed, sequence } = yield* outbox
        .transaction(
          Effect.gen(function* () {
            const owner = yield* authorize;
            const committed = yield* store.setConversationTitle(
              owner,
              input,
              job ? "silan" : "client",
            );
            const { title } = committed.result.conversation;
            if (job && !committed.replayed && title !== null) {
              if (!(yield* runs.recordActivity(job.runId, job.lease, { kind: "title", title }))) {
                return yield* new SilanAccessDeniedError({});
              }
            }
            return committed;
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      if (!replayed) {
        if (job) yield* runs.publish(input.conversationId);
        const { conversation } = result;
        yield* publishLiveEvent({
          type: "conversationUpdated",
          environmentId: conversation.environmentId,
          ownerScope: conversation.ownerScope,
          sequence,
          conversation,
        });
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const setConversationTitle = Effect.fn("SilanService.setConversationTitle")(
    (caller: SilanStore.SilanCaller, input: SilanSetConversationTitleInput) =>
      writeTitle(actions.authorizeClient(caller), input),
  );

  const setConversationSpace = Effect.fn("SilanService.setConversationSpace")(
    function* (caller: SilanStore.SilanCaller, input: SilanSetConversationSpaceInput) {
      const { result, replayed, sequence } = yield* outbox
        .transaction(
          Effect.gen(function* () {
            const owner = yield* actions.authorizeClient(caller);
            return yield* store.setConversationSpace(owner, input);
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      if (!replayed && sequence > 0) {
        yield* publishLiveEvent({
          type: "conversationUpdated",
          environmentId: result.conversation.environmentId,
          ownerScope: result.conversation.ownerScope,
          sequence,
          conversation: result.conversation,
        });
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const setRunConversationTitle = Effect.fn("SilanService.setRunConversationTitle")(function* (
    job: SilanJob,
    run: SilanActionGate.SilanRunAuthority & { readonly id: SilanJob["runId"] },
    input: Omit<SilanSetConversationTitleInput, "conversationId">,
  ) {
    return yield* writeTitle(
      control.fenceRunning(job, run),
      {
        ...input,
        conversationId: run.conversationId,
      },
      job,
    );
  });

  const setAutoConversationTitle = Effect.fn("SilanService.setAutoConversationTitle")(
    function* (
      run: SilanActionGate.SilanRunAuthority & { readonly id: SilanJob["runId"] },
      title: string,
    ) {
      const committed = yield* outbox
        .transaction(
          Effect.gen(function* () {
            const owner = yield* control.authorizeRun(run);
            const current = yield* store.readConversation(owner, run.conversationId);
            if (current.title !== null || current.lifecycle !== "active") {
              return undefined;
            }
            const written = yield* store.setConversationTitle(
              owner,
              {
                commandId: CommandId.make(`silan:auto-title:${run.id}`),
                conversationId: run.conversationId,
                expectedRevision: current.revision,
                title,
              },
              "silan",
            );
            const savedTitle = written.result.conversation.title;
            let recordedActivity = false;
            if (!written.replayed && savedTitle !== null) {
              recordedActivity = yield* runs.recordCompletedActivity(run.id, {
                kind: "title",
                title: savedTitle,
              });
            }
            return { ...written, recordedActivity };
          }),
        )
        .pipe(
          Effect.catchTags({
            SilanAccessDeniedError: () => Effect.undefined,
            SilanConversationNotFoundError: () => Effect.undefined,
            SilanRevisionConflictError: () => Effect.undefined,
            SilanCommandConflictError: () => Effect.undefined,
            SilanValidationError: () => Effect.undefined,
            SilanRunRequestError: () => Effect.undefined,
            SqlError: Effect.die,
          }),
        );
      if (!committed) return undefined;
      if (!committed.replayed) {
        if (committed.recordedActivity) yield* runs.publish(run.conversationId);
        const { conversation } = committed.result;
        yield* publishLiveEvent({
          type: "conversationUpdated",
          environmentId: conversation.environmentId,
          ownerScope: conversation.ownerScope,
          sequence: committed.sequence,
          conversation,
        });
      }
      return committed.result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const getConversation = Effect.fn("SilanService.getConversation")((
    caller: SilanStore.SilanCaller,
    input: SilanGetConversationInput,
  ) => {
    const page = store.getConversation(caller, input);
    return input.includeRuns
      ? control.synchronizeText(
          page.pipe(Effect.map((result) => control.overlayText(result, input.conversationId))),
        )
      : page;
  });

  const listMessages = Effect.fn("SilanService.listMessages")((
    caller: SilanStore.SilanCaller,
    input: SilanListMessagesInput,
  ) => {
    const page = store.listMessages(caller, input);
    return input.includeRuns
      ? control.synchronizeText(
          page.pipe(Effect.map((result) => control.overlayText(result, input.conversationId))),
        )
      : page;
  });

  // Archive evacuation (Wave 3C): called before a conversation's lifecycle
  // flips to `archived`. Re-homes confirmed/unfinished conversation-scoped
  // memories to the parent space (or the global candidate queue) so archiving
  // never buries them. Deterministic SQL — no model calls.
  const evacuateConversationMemoriesOnArchive = Effect.fn(
    "SilanService.evacuateConversationMemoriesOnArchive",
  )(
    function* (
      owner: SilanStore.SilanOwner,
      conversationId: SilanConversationId,
    ): Effect.fn.Return<
      SilanEvacuateConversationMemoriesResult,
      SilanConversationNotFoundError | SqlError.SqlError
    > {
      if (!unifiedMemory) return { entries: [], rehomedActive: 0, rehomedCandidates: 0 };
      const current = yield* store.readConversation(owner, conversationId);
      const result = yield* unifiedMemory.evacuateConversationMemories(owner, {
        conversationId,
        spaceId: current.spaceId ?? null,
      });
      if (result.entries.length > 0) {
        const now = DateTime.formatIso(yield* DateTime.now);
        yield* store.advanceEpoch(owner, now);
        const sequence = yield* store.nextScopeEventSequence(owner, now);
        if (sequence > 0) {
          yield* publishLiveEvent({
            type: "memoryChanged",
            environmentId: owner.environmentId,
            ownerScope: owner.ownerScope,
            sequence,
          });
        }
      }
      return result;
    },
    (effect) =>
      gate.withPermit(
        Effect.uninterruptible(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
      ),
  );

  const stopRun = Effect.fn("SilanService.stopRun")(control.stopRun, gate.withPermit);
  const listConversations = Effect.fn("SilanService.listConversations")(store.listConversations);

  return {
    forkConversation,
    createConversation,
    appendUserMessage,
    editAndResendLastMessage,
    listQueue,
    mutateQueue,
    dispatchNextQueued,
    setConversationTitle,
    setConversationSpace,
    setRunConversationTitle,
    setAutoConversationTitle,
    getConversation,
    listMessages,
    listConversations,
    evacuateConversationMemoriesOnArchive,
    stopRun,
  };
}
