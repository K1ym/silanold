import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  AuthDiagnosticsReadScope,
  AuthEnvironmentMaintainScope,
  type AuthEnvironmentScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthProvidersManageScope,
  AuthRelayReadScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
} from "../auth.ts";
import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
} from "../baseSchemas.ts";
import { SilanCredentialId, SilanCredentialRequestRecord } from "./credentialSchemas.ts";
import { SilanWorkId, SilanWorkValidationKind, SilanWorkValidationProgress } from "./delegation.ts";
import {
  SilanBotDecision,
  SilanBotId,
  SilanBotLiveActivity,
  SilanConversation,
  SilanConversationId,
  SilanConversationMessage,
  SilanConversationTitle,
  SilanLifecycle,
  SilanMemoryId,
  SilanMessageId,
  SilanNoteChange,
  SilanQueuedMessage,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
  SilanSpaceMountId,
  SilanWorkObjectId,
} from "./domain.ts";
import { SilanWorkingRuleKey, SilanWorkingRuleValue } from "./inference.ts";
import {
  SilanMemoryEntryError,
  SilanMemoryRestorationRecord,
  SilanRunMemoryUse,
} from "./memory.ts";
import {
  SilanAccessDeniedError,
  SilanCommandConflictError,
  SilanCommandId,
  SilanConversationNotFoundError,
  SilanMutationError,
  SilanOperation,
  SilanReadError,
  SilanReceipt,
  SilanRevisionConflictError,
  SilanRunActivity,
  SilanRunEvent,
  SilanRunFailure,
  SilanRunPlan,
  SilanRunProjection,
  SilanRunRequest,
  SilanRunRequestError,
  SilanRunStatus,
  SilanRunSummary,
  SilanRunUsage,
  SilanSubscribeRunsInput,
  SilanValidationError,
  SILAN_MATERIAL_MAX_BYTES,
  SILAN_MATERIAL_MAX_COUNT,
  SILAN_PLAN_MAX_STEP_LENGTH,
  SILAN_PLAN_MAX_STEPS,
  SILAN_REASONING_MAX_BYTES_PER_ROUND,
  SILAN_REASONING_MAX_BYTES_PER_RUN,
  SILAN_RETRYABLE_FAILURES,
  SILAN_RETRY_SAFE_ACTIVITY_KINDS,
  SilanMaterialInput,
  hasUserMessageBody,
  isSilanRunRetryable,
  userMessageFields,
  type SilanMaterialReference,
  type SilanRunBudget,
  type SilanRunRecovery,
  type SilanWorkspaceFileGrant,
} from "./runProtocol.ts";
import {
  SilanMemoryReminderPayload,
  SilanMemoryReminderResolution,
  SilanMemoryTemporalError,
} from "./temporal.ts";

export * from "./consolidation.ts";
export * from "./dataPackage.ts";
export * from "./modelProtocol.ts";
export * from "./queue.ts";
export * from "./workspaceSearch.ts";
export {
  SILAN_MATERIAL_MAX_BYTES,
  SILAN_MATERIAL_MAX_COUNT,
  SILAN_PLAN_MAX_STEP_LENGTH,
  SILAN_PLAN_MAX_STEPS,
  SILAN_REASONING_MAX_BYTES_PER_ROUND,
  SILAN_REASONING_MAX_BYTES_PER_RUN,
  SILAN_RETRYABLE_FAILURES,
  SILAN_RETRY_SAFE_ACTIVITY_KINDS,
  SilanAccessDeniedError,
  SilanCommandConflictError,
  SilanCommandId,
  SilanConversationNotFoundError,
  SilanMaterialInput,
  SilanMemoryEntryError,
  SilanMemoryTemporalError,
  SilanMutationError,
  SilanOperation,
  SilanReadError,
  SilanReceipt,
  SilanRevisionConflictError,
  SilanRunActivity,
  SilanRunEvent,
  SilanRunFailure,
  SilanRunMemoryUse,
  SilanRunPlan,
  SilanRunProjection,
  SilanRunRequest,
  SilanRunRequestError,
  SilanRunStatus,
  SilanRunSummary,
  SilanRunUsage,
  SilanSubscribeRunsInput,
  SilanValidationError,
  isSilanRunRetryable,
  type SilanMaterialReference,
  type SilanRunBudget,
  type SilanRunRecovery,
  type SilanWorkspaceFileGrant,
};

export const SILAN_WS_METHODS = {
  silanCreateConversation: "silan.createConversation",
  silanForkConversation: "silan.forkConversation",
  silanConfigureMcp: "silan.configureMcp",
  silanListCredentials: "silan.listCredentials",
  silanListCredentialAudit: "silan.listCredentialAudit",
  silanCreateCredential: "silan.createCredential",
  silanRotateCredential: "silan.rotateCredential",
  silanUpdateCredentialScope: "silan.updateCredentialScope",
  silanRevokeCredential: "silan.revokeCredential",
  silanListCredentialRequests: "silan.listCredentialRequests",
  silanAnswerCredentialRequest: "silan.answerCredentialRequest",
  silanReissueCredentialRequest: "silan.reissueCredentialRequest",
  silanAbsorbAndScrubMessage: "silan.absorbAndScrubMessage",
  silanAppendUserMessage: "silan.appendUserMessage",
  silanEditAndResendLastMessage: "silan.editAndResendLastMessage",
  silanListQueue: "silan.listQueue",
  silanMutateQueue: "silan.mutateQueue",
  silanStopRun: "silan.stopRun",
  silanSetConversationTitle: "silan.setConversationTitle",
  silanSetConversationSpace: "silan.setConversationSpace",
  silanGetConversation: "silan.getConversation",
  silanListConversations: "silan.listConversations",
  silanListMessages: "silan.listMessages",
  silanSearchWorkspace: "silan.searchWorkspace",
  silanExportDataPackage: "silan.exportDataPackage",
  silanImportDataPackage: "silan.importDataPackage",
  silanListSpaces: "silan.listSpaces",
  silanGetSpace: "silan.getSpace",
  silanMutateSpace: "silan.mutateSpace",
  silanListMountableProjects: "silan.listMountableProjects",
  silanMutateSpaceMount: "silan.mutateSpaceMount",
  silanListNotes: "silan.listNotes",
  silanFindNotePages: "silan.findNotePages",
  silanGetNote: "silan.getNote",
  silanListNoteBacklinks: "silan.listNoteBacklinks",
  silanListNoteHistory: "silan.listNoteHistory",
  silanGetNoteHistory: "silan.getNoteHistory",
  silanMutateNotes: "silan.mutateNotes",
  silanRewriteNoteSelection: "silan.rewriteNoteSelection",
  silanRememberNoteSelection: "silan.rememberNoteSelection",
  silanApplyNoteRewrite: "silan.applyNoteRewrite",
  silanListMemoryEntries: "silan.listMemoryEntries",
  silanSearchMemoryEntries: "silan.searchMemoryEntries",
  silanMutateMemoryEntry: "silan.mutateMemoryEntry",
  silanListAgenda: "silan.listAgenda",
  silanSetMemoryTemporal: "silan.setMemoryTemporal",
  silanMutateMemoryTemporal: "silan.mutateMemoryTemporal",
  silanExportAgendaIcs: "silan.exportAgendaIcs",
  silanListMemoryAccessLog: "silan.listMemoryAccessLog",
  silanListMemoryTransitions: "silan.listMemoryTransitions",
  silanListMemoryGrants: "silan.listMemoryGrants",
  silanRevokeMemoryGrant: "silan.revokeMemoryGrant",
  silanListConsolidationRuns: "silan.listConsolidationRuns",
  silanRunMemoryConsolidation: "silan.runMemoryConsolidation",
  silanUndoConsolidationBatch: "silan.undoConsolidationBatch",
  silanAcknowledgeMemoryRestoration: "silan.acknowledgeMemoryRestoration",
  silanListWork: "silan.listWork",
  silanApproveWork: "silan.approveWork",
  silanRevokeWork: "silan.revokeWork",
  silanStartWork: "silan.startWork",
  silanCancelWork: "silan.cancelWork",
  silanAcceptWork: "silan.acceptWork",
  silanRejectWork: "silan.rejectWork",
  silanListWorkFileSnapshots: "silan.listWorkFileSnapshots",
  silanRestoreWorkFiles: "silan.restoreWorkFiles",
  silanReadWorkDiff: "silan.readWorkDiff",
  silanRebaseWork: "silan.rebaseWork",
  silanMergeWorkFastForward: "silan.mergeWorkFastForward",
  silanRunWorkGate: "silan.runWorkGate",
  silanSteerWork: "silan.steerWork",
  silanRequestWorkRework: "silan.requestWorkRework",
  silanReleaseWorktree: "silan.releaseWorktree",
  silanCleanupWorktree: "silan.cleanupWorktree",
  silanRunWorkEval: "silan.runWorkEval",
  silanGetWorkValidationStatus: "silan.getWorkValidationStatus",
  silanCancelWorkValidation: "silan.cancelWorkValidation",
  silanStartWorkBlindReview: "silan.startWorkBlindReview",
  silanDecideWorkBlindReview: "silan.decideWorkBlindReview",
  silanGetBotRoster: "silan.getBotRoster",
  silanListBotTemplates: "silan.listBotTemplates",
  silanCreateBotFromTemplate: "silan.createBotFromTemplate",
  silanMutateBot: "silan.mutateBot",
  silanMutateBotCategory: "silan.mutateBotCategory",
  silanSetProjectGovernance: "silan.setProjectGovernance",
  silanSetSpaceGovernance: "silan.setSpaceGovernance",
  silanMutateBotGroup: "silan.mutateBotGroup",
  silanLaunchBotThread: "silan.launchBotThread",
  silanSetBotRunnerOverride: "silan.setBotRunnerOverride",
  silanStopBot: "silan.stopBot",
  silanDecideBotRequest: "silan.decideBotRequest",
  silanAppendBotSkillNote: "silan.appendBotSkillNote",
  silanSubscribe: "silan.subscribe",
  silanSubscribeRuns: "silan.subscribeRuns",
} as const;

// Core owner client scopes present on both current and pre-19108aa7b4 standard pairing grants.
export const SILAN_OWNER_CLIENT_SCOPES = [
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  AuthEnvironmentMaintainScope,
  AuthPreviewOperateScope,
  AuthDiagnosticsReadScope,
  AuthTerminalReadScope,
  AuthTerminalOperateScope,
  AuthSourceControlWriteScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthRelayReadScope,
] as const satisfies ReadonlyArray<AuthEnvironmentScope>;

export const SilanCreateConversationInput = Schema.Struct({
  commandId: SilanCommandId,
  conversationId: Schema.optionalKey(SilanConversationId),
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  mountId: Schema.optionalKey(Schema.NullOr(SilanSpaceMountId)),
  title: Schema.optionalKey(SilanConversationTitle),
  initialMessage: Schema.optionalKey(Schema.Struct(userMessageFields).check(hasUserMessageBody)),
  allowPlaintextSecretSend: Schema.optionalKey(Schema.Boolean),
});
export type SilanCreateConversationInput = typeof SilanCreateConversationInput.Type;

export const SilanForkConversationInput = Schema.Struct({
  commandId: SilanCommandId,
  conversationId: SilanConversationId,
  messageId: SilanMessageId,
  includeReply: Schema.optionalKey(Schema.Boolean),
});
export type SilanForkConversationInput = typeof SilanForkConversationInput.Type;

const appendTargetFields = {
  commandId: SilanCommandId,
  conversationId: SilanConversationId,
  expectedRevision: SilanRevision,
};
/**
 * The server scrubs high-confidence secrets from inbound user text before it is stored or sent
 * to a model; `true` records that the user explicitly confirmed sending one in plaintext.
 */
const plaintextSecretOptIn = {
  allowPlaintextSecretSend: Schema.optionalKey(Schema.Boolean),
};
export const SilanAppendUserMessageInput = Schema.Union([
  Schema.Struct({ ...appendTargetFields, ...userMessageFields, ...plaintextSecretOptIn }).check(
    hasUserMessageBody,
  ),
  Schema.Struct({ ...appendTargetFields, continueFromRunId: SilanRunId }),
]);
export type SilanAppendUserMessageInput = typeof SilanAppendUserMessageInput.Type;

export const SilanEditAndResendLastMessageInput = Schema.Struct({
  ...appendTargetFields,
  messageId: SilanMessageId,
  ...userMessageFields,
  ...plaintextSecretOptIn,
}).check(hasUserMessageBody);
export type SilanEditAndResendLastMessageInput = typeof SilanEditAndResendLastMessageInput.Type;

export const SilanStopRunInput = Schema.Struct({
  commandId: SilanCommandId,
  conversationId: SilanConversationId,
  runId: SilanRunId,
});
export type SilanStopRunInput = typeof SilanStopRunInput.Type;

export const SilanSetConversationTitleInput = Schema.Struct({
  commandId: SilanCommandId,
  conversationId: SilanConversationId,
  expectedRevision: SilanRevision,
  title: SilanConversationTitle,
});
export type SilanSetConversationTitleInput = typeof SilanSetConversationTitleInput.Type;

export const SilanSetConversationSpaceInput = Schema.Struct({
  commandId: SilanCommandId,
  conversationId: SilanConversationId,
  expectedRevision: SilanRevision,
  spaceId: Schema.NullOr(SilanSpaceId),
  mountId: Schema.optionalKey(Schema.NullOr(SilanSpaceMountId)),
});
export type SilanSetConversationSpaceInput = typeof SilanSetConversationSpaceInput.Type;

export const SilanWorkingRuleProposal = Schema.Struct({
  ruleKey: SilanWorkingRuleKey,
  ruleValue: SilanWorkingRuleValue,
  sourceMessageId: SilanMessageId,
  quote: TrimmedNonEmptyString.check(Schema.isMaxLength(240)),
  origin: Schema.Literals(["silanInferred", "userStated"]),
});
export type SilanWorkingRuleProposal = typeof SilanWorkingRuleProposal.Type;

const mutationResultFields = {
  conversation: SilanConversation,
  receipt: SilanReceipt,
  runId: Schema.optionalKey(SilanRunId),
};

export const SilanCreateConversationResult = Schema.Struct({
  ...mutationResultFields,
  message: Schema.optionalKey(SilanConversationMessage),
});
export type SilanCreateConversationResult = typeof SilanCreateConversationResult.Type;

export const SilanAppendUserMessageResult = Schema.Struct({
  ...mutationResultFields,
  message: SilanConversationMessage,
});
export type SilanAppendUserMessageResult = typeof SilanAppendUserMessageResult.Type;

const SilanReplacedTurnSideEffects = Schema.Struct({
  retractedCandidateMemoryIds: Schema.Array(SilanMemoryId),
  confirmedMemories: Schema.Array(
    Schema.Struct({
      memoryId: SilanMemoryId,
      summary: Schema.String,
    }),
  ),
  notesWritten: Schema.Array(
    Schema.Struct({
      objectId: SilanWorkObjectId,
      title: Schema.optionalKey(Schema.String),
    }),
  ),
  worksStarted: Schema.Array(
    Schema.Struct({
      workId: SilanWorkId,
      title: Schema.String,
      status: Schema.String,
    }),
  ),
  approvalsGiven: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["work", "botDecision", "botProposal"]),
      id: Schema.String,
      summary: Schema.String,
    }),
  ),
});
export type SilanReplacedTurnSideEffects = typeof SilanReplacedTurnSideEffects.Type;

export const SilanEditAndResendLastMessageResult = Schema.Struct({
  conversation: SilanConversation,
  message: SilanConversationMessage,
  replacedMessageId: SilanMessageId,
  supersededRunId: Schema.optionalKey(SilanRunId),
  runId: SilanRunId,
  sideEffects: SilanReplacedTurnSideEffects,
  receipt: SilanReceipt,
});
export type SilanEditAndResendLastMessageResult = typeof SilanEditAndResendLastMessageResult.Type;

export const SilanStopRunResult = Schema.Struct({
  conversation: SilanConversation,
  receipt: SilanReceipt,
  run: SilanRunProjection,
});
export type SilanStopRunResult = typeof SilanStopRunResult.Type;

export const SilanSetConversationTitleResult = Schema.Struct({
  conversation: SilanConversation,
  receipt: SilanReceipt,
});
export type SilanSetConversationTitleResult = typeof SilanSetConversationTitleResult.Type;

export const SilanSetConversationSpaceResult = Schema.Struct({
  conversation: SilanConversation,
  receipt: SilanReceipt,
});
export type SilanSetConversationSpaceResult = typeof SilanSetConversationSpaceResult.Type;

export const SILAN_PAGE_MAX_LIMIT = 100;
const pageLimit = Schema.optionalKey(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: SILAN_PAGE_MAX_LIMIT })),
);

const cursorIsoDateTime = IsoDateTime.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/),
  Schema.makeFilter(
    (value) => Option.isSome(DateTime.make(value)) || "Expected an ISO UTC timestamp",
  ),
);

const SilanConversationCursor = Schema.Struct({
  updatedAt: cursorIsoDateTime,
  conversationId: SilanConversationId,
  sequence: Schema.optionalKey(NonNegativeInt),
});

const SilanMessageCursor = Schema.Struct({
  ordinal: PositiveInt,
  messageId: SilanMessageId,
});

export const SilanListConversationsInput = Schema.Struct({
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  lifecycle: Schema.optionalKey(SilanLifecycle),
  limit: pageLimit,
  cursor: Schema.optionalKey(SilanConversationCursor),
});
export type SilanListConversationsInput = typeof SilanListConversationsInput.Type;

export const SilanListConversationsResult = Schema.Struct({
  conversations: Schema.Array(SilanConversation),
  nextCursor: Schema.NullOr(SilanConversationCursor),
  sequence: NonNegativeInt,
});
export type SilanListConversationsResult = typeof SilanListConversationsResult.Type;

export const SilanListMessagesInput = Schema.Struct({
  conversationId: SilanConversationId,
  limit: pageLimit,
  cursor: Schema.optionalKey(SilanMessageCursor),
  includeRuns: Schema.optionalKey(Schema.Boolean),
  includeMaterialReferences: Schema.optionalKey(Schema.Boolean),
});
export type SilanListMessagesInput = typeof SilanListMessagesInput.Type;

export const SilanListMessagesResult = Schema.Struct({
  messages: Schema.Array(SilanConversationMessage),
  nextCursor: Schema.NullOr(SilanMessageCursor),
  runs: Schema.optionalKey(Schema.Array(SilanRunProjection)),
  runSequence: Schema.optionalKey(NonNegativeInt),
});
export type SilanListMessagesResult = typeof SilanListMessagesResult.Type;

export const SilanGetConversationInput = Schema.Struct({
  ...SilanListMessagesInput.fields,
  includeQueue: Schema.optionalKey(Schema.Boolean),
  aroundMessageId: Schema.optionalKey(SilanMessageId),
});
export type SilanGetConversationInput = typeof SilanGetConversationInput.Type;

export const SilanGetConversationResult = Schema.Struct({
  conversation: SilanConversation,
  ...SilanListMessagesResult.fields,
  queuedMessages: Schema.optionalKey(Schema.Array(SilanQueuedMessage)),
  sequence: NonNegativeInt,
});
export type SilanGetConversationResult = typeof SilanGetConversationResult.Type;

export const SilanSubscribeInput = Schema.Struct({
  afterSequence: Schema.optionalKey(NonNegativeInt),
  includeUnderstanding: Schema.optionalKey(Schema.Boolean),
  includeMemory: Schema.optionalKey(Schema.Boolean),
  includeSpaces: Schema.optionalKey(Schema.Boolean),
  includeWork: Schema.optionalKey(Schema.Boolean),
  includeNotes: Schema.optionalKey(Schema.Boolean),
  includeBots: Schema.optionalKey(Schema.Boolean),
  includeQueue: Schema.optionalKey(Schema.Boolean),
});
export type SilanSubscribeInput = typeof SilanSubscribeInput.Type;

const streamPosition = {
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  // Monotonic scope sequence persisted across restarts; `reset: true` calls for a fresh paged read.
  sequence: NonNegativeInt,
};

export const SilanStreamEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("spacesChanged"),
    ...streamPosition,
    spaceIds: Schema.optionalKey(Schema.Array(SilanSpaceId)),
  }),
  Schema.Struct({
    type: Schema.Literal("botsChanged"),
    ...streamPosition,
    botIds: Schema.optionalKey(Schema.Array(SilanBotId)),
  }),
  Schema.Struct({
    type: Schema.Literal("botActivityChanged"),
    ...streamPosition,
    botId: SilanBotId,
    activity: SilanBotLiveActivity,
    pendingDecision: Schema.optionalKey(Schema.NullOr(SilanBotDecision)),
  }),
  Schema.Struct({
    type: Schema.Literal("notesChanged"),
    ...streamPosition,
    changes: Schema.Array(SilanNoteChange),
  }),
  Schema.Struct({
    type: Schema.Literal("workChanged"),
    ...streamPosition,
    validation: Schema.optionalKey(
      Schema.Struct({ ...SilanWorkValidationProgress.fields, kind: SilanWorkValidationKind }),
    ),
    conversationId: SilanConversationId,
  }),
  Schema.Struct({
    type: Schema.Literal("memoryChanged"),
    ...streamPosition,
  }),
  Schema.Struct({
    type: Schema.Literal("memoryRestored"),
    ...streamPosition,
    restoration: SilanMemoryRestorationRecord,
  }),
  Schema.Struct({
    type: Schema.Literal("memoryReminderFired"),
    ...streamPosition,
    reminders: Schema.Array(SilanMemoryReminderPayload),
  }),
  Schema.Struct({
    type: Schema.Literal("memoryReminderResolved"),
    ...streamPosition,
    lineageId: SilanMemoryId,
    memoryId: Schema.optionalKey(SilanMemoryId),
    resolution: SilanMemoryReminderResolution,
  }),
  Schema.Struct({
    type: Schema.Literal("understandingChanged"),
    ...streamPosition,
  }),
  Schema.Struct({
    type: Schema.Literal("snapshot"),
    ...streamPosition,
    reset: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("conversationCreated"),
    ...streamPosition,
    conversation: SilanConversation,
    message: Schema.optionalKey(SilanConversationMessage),
  }),
  Schema.Struct({
    type: Schema.Literal("conversationUpdated"),
    ...streamPosition,
    conversation: SilanConversation,
  }),
  Schema.Struct({
    type: Schema.Literal("messageAppended"),
    ...streamPosition,
    conversation: SilanConversation,
    message: SilanConversationMessage,
  }),
  Schema.Struct({
    type: Schema.Literal("messageReplaced"),
    ...streamPosition,
    conversation: SilanConversation,
    replacedMessageId: SilanMessageId,
    message: SilanConversationMessage,
  }),
  Schema.Struct({
    type: Schema.Literal("queueUpdated"),
    ...streamPosition,
    conversationId: SilanConversationId,
    queuedMessages: Schema.Array(SilanQueuedMessage),
  }),
  Schema.Struct({
    type: Schema.Literal("credentialRequestUpdated"),
    ...streamPosition,
    request: SilanCredentialRequestRecord,
  }),
  Schema.Struct({
    type: Schema.Literal("credentialsChanged"),
    ...streamPosition,
    credentialId: Schema.optionalKey(SilanCredentialId),
    action: Schema.optionalKey(
      Schema.Literals(["created", "updated", "rotated", "revoked", "purged"]),
    ),
  }),
]);
export type SilanStreamEvent = typeof SilanStreamEvent.Type;

export const SilanMemoryEntryMutationError = Schema.Union([
  SilanAccessDeniedError,
  SilanMemoryEntryError,
]);
export type SilanMemoryEntryMutationError = typeof SilanMemoryEntryMutationError.Type;

export const SilanMemoryTemporalRpcError = Schema.Union([
  SilanAccessDeniedError,
  SilanMemoryTemporalError,
]);
export type SilanMemoryTemporalRpcError = typeof SilanMemoryTemporalRpcError.Type;

export class SilanEditMessageError extends Schema.TaggedError<SilanEditMessageError>()(
  "SilanEditMessageError",
  {
    reason: Schema.Literals(["notLatest", "runActive"]),
  },
) {
  override get message() {
    switch (this.reason) {
      case "notLatest":
        return "Only the latest user message in this conversation can be edited.";
      case "runActive":
        return "Wait for or stop the active reply before editing the last message.";
    }
  }
}

export const SilanEditAndResendLastMessageError = Schema.Union([
  ...SilanMutationError.members,
  SilanEditMessageError,
]);
export type SilanEditAndResendLastMessageError = typeof SilanEditAndResendLastMessageError.Type;
