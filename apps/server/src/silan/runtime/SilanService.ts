import type {
  AuthSessionId,
  CommandId,
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import type {
  SilanAppendBotSkillNoteInput,
  SilanAppendBotSkillNoteResult,
  SilanBotProjectRole,
  SilanBotRpcError,
  SilanBotTemplateId,
  SilanBotTenancy,
  SilanCreateBotFromTemplateInput,
  SilanCreateBotFromTemplateResult,
  SilanDecideBotRequestInput,
  SilanDecideBotRequestResult,
  SilanGetBotRosterInput,
  SilanGetBotRosterResult,
  SilanLaunchBotThreadInput,
  SilanLaunchBotThreadResult,
  SilanListBotTemplatesResult,
  SilanBotId,
  SilanMutateBotCategoryInput,
  SilanMutateBotCategoryResult,
  SilanMutateBotGroupInput,
  SilanMutateBotGroupResult,
  SilanMutateBotInput,
  SilanMutateBotResult,
  SilanSetBotRunnerOverrideInput,
  SilanSetBotRunnerOverrideResult,
  SilanSetProjectGovernanceInput,
  SilanSetProjectGovernanceResult,
  SilanSetSpaceGovernanceInput,
  SilanSetSpaceGovernanceResult,
  SilanStopBotInput,
  SilanStopBotResult,
} from "@t3tools/contracts/silan/bots";
import type {
  SilanAbsorbAndScrubMessageInput,
  SilanAbsorbAndScrubMessageResult,
  SilanAnswerCredentialRequestInput,
  SilanAnswerCredentialRequestResult,
  SilanCreateCredentialInput,
  SilanCreateCredentialResult,
  SilanCredentialEnvVarName,
  SilanCredentialError,
  SilanCredentialRequestId,
  SilanCredentialRequestRecord,
  SilanCredentialRequestSaveMode,
  SilanCredentialRequestScope,
  SilanCredentialRpcError,
  SilanCredentialServiceKind,
  SilanCredentialSummary,
  SilanListCredentialAuditInput,
  SilanListCredentialAuditResult,
  SilanListCredentialRequestsInput,
  SilanListCredentialRequestsResult,
  SilanListCredentialsInput,
  SilanListCredentialsResult,
  SilanRevokeCredentialInput,
  SilanRevokeCredentialResult,
  SilanRotateCredentialInput,
  SilanRotateCredentialResult,
  SilanUpdateCredentialScopeInput,
  SilanUpdateCredentialScopeResult,
} from "@t3tools/contracts/silan/credentials";
import type { SilanWorkAction } from "@t3tools/contracts/silan/delegation";
import type {
  SilanConversationId,
  SilanMemoryId,
  SilanRunId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type {
  SilanConfigureMcpError,
  SilanConfigureMcpInput,
  SilanConfigureMcpResult,
  SilanMcpError,
} from "@t3tools/contracts/silan/mcp";
import type {
  SilanListMemoryAccessLogInput,
  SilanListMemoryAccessLogResult,
  SilanListMemoryEntriesInput,
  SilanListMemoryEntriesResult,
  SilanListMemoryGrantsInput,
  SilanListMemoryGrantsResult,
  SilanListMemoryTransitionsInput,
  SilanListMemoryTransitionsResult,
  SilanMemoryRestorationRecord,
  SilanMutateMemoryEntryInput,
  SilanMutateMemoryEntryResult,
  SilanRevokeMemoryGrantInput,
  SilanRevokeMemoryGrantResult,
  SilanSearchMemoryEntriesInput,
  SilanSearchMemoryEntriesResult,
} from "@t3tools/contracts/silan/memory";
import type {
  SilanCreateNoteBlockInput,
  SilanCreateNoteDatabaseInput,
  SilanCreateNotePageInput,
  SilanDeleteNoteBlocksInput,
  SilanExportNoteMarkdownInput,
  SilanExportNoteMarkdownResult,
  SilanFindNotePagesInput,
  SilanFindNotePagesResult,
  SilanImportNoteMarkdownInput,
  SilanInsertNoteMediaInput,
  SilanMoveNoteBlocksInput,
  SilanMoveNotePageInput,
  SilanMutateNotesInput,
  SilanMutateNotesResult,
  SilanNoteActor,
  SilanNoteMutationError,
  SilanNoteReadError,
  SilanNoteWriteInput,
  SilanRememberNoteSelectionError,
  SilanRememberNoteSelectionInput,
  SilanRememberNoteSelectionResult,
  SilanReplaceNoteMarkdownInput,
  SilanSetNotePageLifecycleInput,
  SilanUpdateNoteBlocksInput,
  SilanUpdateNotePageInput,
  SilanUpsertNoteDatabaseRowsInput,
} from "@t3tools/contracts/silan/notes";
import type {
  SilanAccessDeniedError,
  SilanAcknowledgeMemoryRestorationInput,
  SilanAcknowledgeMemoryRestorationResult,
  SilanAppendUserMessageInput,
  SilanAppendUserMessageResult,
  SilanCommandConflictError,
  SilanConsolidationMutationError,
  SilanConversationNotFoundError,
  SilanCreateConversationInput,
  SilanCreateConversationResult,
  SilanEditAndResendLastMessageError,
  SilanEditAndResendLastMessageInput,
  SilanEditAndResendLastMessageResult,
  SilanForkConversationInput,
  SilanListConsolidationRunsInput,
  SilanListConsolidationRunsResult,
  SilanListQueueInput,
  SilanListQueueResult,
  SilanMemoryEntryMutationError,
  SilanMemoryTemporalRpcError,
  SilanModelToolCall,
  SilanMutationError,
  SilanMutateQueueInput,
  SilanMutateQueueResult,
  SilanQueueMutationError,
  SilanReadError,
  SilanRunEvent,
  SilanRunMemoryConsolidationInput,
  SilanRunMemoryConsolidationResult,
  SilanRunProjection,
  SilanSetConversationSpaceInput,
  SilanSetConversationSpaceResult,
  SilanSetConversationTitleInput,
  SilanSetConversationTitleResult,
  SilanStopRunInput,
  SilanStopRunResult,
  SilanStreamEvent,
  SilanSubscribeInput,
  SilanSubscribeRunsInput,
  SilanUndoConsolidationBatchInput,
  SilanUndoConsolidationBatchResult,
  SilanValidationError,
  SilanWorkingRuleProposal,
} from "@t3tools/contracts/silan/protocol";
import type {
  SilanGetSpaceInput,
  SilanGetSpaceResult,
  SilanListMountableProjectsInput,
  SilanListMountableProjectsResult,
  SilanListSpacesInput,
  SilanListSpacesResult,
  SilanMutateSpaceInput,
  SilanMutateSpaceMountInput,
  SilanMutateSpaceMountResult,
  SilanMutateSpaceResult,
  SilanSpaceMutationError,
  SilanSpaceReadError,
} from "@t3tools/contracts/silan/spaces";
import type {
  SilanExportAgendaIcsInput,
  SilanExportAgendaIcsResult,
  SilanListAgendaInput,
  SilanListAgendaResult,
  SilanMemoryReminderPayload,
  SilanMemoryReminderResolution,
  SilanMutateMemoryTemporalInput,
  SilanMutateMemoryTemporalResult,
  SilanSetMemoryTemporalInput,
  SilanSetMemoryTemporalResult,
} from "@t3tools/contracts/silan/temporal";
import type {
  SilanCancelWorkInput,
  SilanDecideWorkResult,
  SilanReadWorkFile,
  SilanReadWorkFileResult,
  SilanRecordWorkJudgement,
  SilanStartWorkInput,
  SilanWork,
  SilanWorkId,
  SilanWorkProposal,
  SilanWorkResultTarget,
  SilanWorkRpcError,
} from "@t3tools/contracts/silan/work";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Stream from "effect/Stream";
import type * as SqlError from "effect/sql/SqlError";

import type {
  AvailableBotContext,
  CurrentGroupContext,
  CurrentSpaceContext,
  SilanNowSurfaceContext,
} from "../context/SilanContext.ts";
import type * as SilanActionGate from "../execution/SilanActionGate.ts";
import type {
  SilanCreateFromTemplateRunResult,
  SilanProposeFromRunResult,
  SilanRecordBotSkillLessonResult,
  SilanRunActorBotProfile,
} from "../execution/SilanBotService.ts";
import type { SilanMcp } from "../execution/SilanMcp.ts";
import * as InboundSecretGuard from "../foundation/credentials/inboundSecretGuard.ts";
import type { SilanJob } from "../foundation/SilanOutbox.ts";
import type { SilanRunScope } from "../foundation/SilanRunStore.ts";
import type * as SilanStore from "../foundation/SilanStore.ts";
import type {
  SilanBotMemoryOpenResult,
  SilanBotMemorySearchResult,
  SilanGrantMemoriesToBotResult,
  SilanProposeWorkingRuleResult,
} from "../memory/SilanMemoryStore.ts";
import type * as SilanNotes from "../workspace/SilanNotes.ts";
import { createSpokenControls, type SilanSpokenControlResolution } from "./SilanSpokenControls.ts";
import { makeConversationMethods } from "./service/conversationMethods.ts";
import { makeCredentialMethods } from "./service/credentialMethods.ts";
import { makeMemoryAndConsolidationMethods } from "./service/memoryAndConsolidationMethods.ts";
import { buildSilanServiceContext } from "./service/shared.ts";
import { makeSpacesAndNotesMethods } from "./service/spacesAndNotesMethods.ts";
import { makeDataPackageMethods } from "./service/dataPackage.ts";
import { makeSubscriptions } from "./service/subscriptions.ts";
import * as SqlClient from "effect/sql/SqlClient";
import { makeWorkAndBotsMethods } from "./service/workAndBotsMethods.ts";
import { makeWorkspaceSearch } from "./service/workspaceSearch.ts";

type NoteRun = SilanActionGate.SilanRunAuthority & { readonly id: SilanJob["runId"] };
type NoteRunRead<Input, A> = (
  job: SilanJob,
  run: NoteRun,
  input: Input,
) => Effect.Effect<A, SilanNoteReadError>;

type NoteOperation<Input> = (
  caller: SilanStore.SilanCaller,
  input: Input,
) => Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>;

type SilanWorkMethods = Pick<
  ReturnType<typeof makeWorkAndBotsMethods>,
  | "listWork"
  | "approveWork"
  | "revokeWork"
  | "startWork"
  | "cancelWork"
  | "acceptWork"
  | "rejectWork"
  | "listWorkFileSnapshots"
  | "restoreWorkFiles"
  | "readWorkDiff"
  | "rebaseWork"
  | "mergeWorkFastForward"
  | "drainQueuedWork"
  | "steerWork"
  | "requestWorkRework"
  | "releaseWorktree"
  | "cleanupWorktree"
  | "runWorkEval"
  | "getWorkValidationStatus"
  | "cancelWorkValidation"
  | "startWorkBlindReview"
  | "decideWorkBlindReview"
  | "runWorkGate"
>;

type StoreMethods = Pick<
  SilanStore.SilanStore["Service"],
  "getConversation" | "listConversations" | "listMessages"
> &
  SilanWorkMethods &
  ReturnType<typeof makeWorkspaceSearch> &
  ReturnType<typeof makeDataPackageMethods>;

export class SilanService extends Context.Service<
  SilanService,
  StoreMethods & {
    readonly recoverWork: Effect.Effect<void, SqlError.SqlError>;
    readonly getBotRoster: (
      caller: SilanStore.SilanCaller,
      input?: SilanGetBotRosterInput,
    ) => Effect.Effect<SilanGetBotRosterResult, SilanAccessDeniedError>;
    readonly listBotTemplates: (
      caller: SilanStore.SilanCaller,
    ) => Effect.Effect<SilanListBotTemplatesResult, SilanAccessDeniedError>;
    readonly createBotFromTemplate: (
      caller: SilanStore.SilanCaller,
      input: SilanCreateBotFromTemplateInput,
    ) => Effect.Effect<SilanCreateBotFromTemplateResult, SilanBotRpcError>;
    readonly mutateBot: (
      caller: SilanStore.SilanCaller,
      input: SilanMutateBotInput,
    ) => Effect.Effect<SilanMutateBotResult, SilanBotRpcError>;
    readonly mutateBotCategory: (
      caller: SilanStore.SilanCaller,
      input: SilanMutateBotCategoryInput,
    ) => Effect.Effect<SilanMutateBotCategoryResult, SilanBotRpcError>;
    readonly setProjectGovernance: (
      caller: SilanStore.SilanCaller,
      input: SilanSetProjectGovernanceInput,
    ) => Effect.Effect<SilanSetProjectGovernanceResult, SilanBotRpcError>;
    readonly setSpaceGovernance: (
      caller: SilanStore.SilanCaller,
      input: SilanSetSpaceGovernanceInput,
    ) => Effect.Effect<SilanSetSpaceGovernanceResult, SilanBotRpcError>;
    readonly mutateBotGroup: (
      caller: SilanStore.SilanCaller,
      input: SilanMutateBotGroupInput,
    ) => Effect.Effect<SilanMutateBotGroupResult, SilanBotRpcError>;
    readonly launchBotThread: (
      caller: SilanStore.SilanCaller,
      input: SilanLaunchBotThreadInput,
    ) => Effect.Effect<SilanLaunchBotThreadResult, SilanBotRpcError>;
    readonly setBotRunnerOverride: (
      caller: SilanStore.SilanCaller,
      input: SilanSetBotRunnerOverrideInput,
    ) => Effect.Effect<SilanSetBotRunnerOverrideResult, SilanBotRpcError>;
    readonly stopBot: (
      caller: SilanStore.SilanCaller,
      input: SilanStopBotInput,
    ) => Effect.Effect<SilanStopBotResult, SilanBotRpcError>;
    readonly decideBotRequest: (
      caller: SilanStore.SilanCaller,
      input: SilanDecideBotRequestInput,
    ) => Effect.Effect<SilanDecideBotRequestResult, SilanBotRpcError>;
    readonly appendBotSkillNote: (
      caller: SilanStore.SilanCaller,
      input: SilanAppendBotSkillNoteInput,
    ) => Effect.Effect<SilanAppendBotSkillNoteResult, SilanBotRpcError>;
    readonly verifyRunWork: (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: SilanWorkResultTarget,
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
    readonly readRunWorkFile: (
      job: SilanJob,
      run: NoteRun,
      input: SilanReadWorkFile,
    ) => Effect.Effect<SilanReadWorkFileResult, SilanWorkRpcError>;
    readonly recordRunWorkJudgement: (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: SilanRecordWorkJudgement,
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
    readonly startRunWork: (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: Omit<SilanStartWorkInput, "conversationId" | "commandId">,
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
    readonly getRunWorkTools: ReturnType<typeof makeWorkAndBotsMethods>["getRunWorkTools"];
    readonly checkRunWork: (
      job: SilanJob,
      run: NoteRun,
      workId?: SilanWorkId,
    ) => Effect.Effect<ReadonlyArray<SilanWork>, SilanWorkRpcError>;
    readonly listAvailableWorkExecutors: ReturnType<
      typeof makeWorkAndBotsMethods
    >["listAvailableWorkExecutors"];
    readonly listRunWorkFileSnapshots: ReturnType<
      typeof makeWorkAndBotsMethods
    >["listRunWorkFileSnapshots"];
    readonly restoreRunWorkFiles: ReturnType<typeof makeWorkAndBotsMethods>["restoreRunWorkFiles"];
    readonly cancelRunWork: (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: Pick<SilanCancelWorkInput, "workId" | "expectedRevision" | "attempt">,
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
    readonly proposeRunWork: (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: SilanWorkProposal,
    ) => Effect.Effect<
      SilanDecideWorkResult & {
        readonly memoryGrants?: SilanGrantMemoriesToBotResult | undefined;
      },
      SilanWorkRpcError
    >;
    readonly isBotThread: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
    ) => Effect.Effect<boolean>;
    readonly searchBotMemoryForThread: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
      input: { readonly query: string; readonly limit?: number | undefined },
    ) => Effect.Effect<SilanBotMemorySearchResult, SilanAccessDeniedError>;
    readonly openBotMemoryForThread: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
      input: {
        readonly memoryIds?: ReadonlyArray<SilanMemoryId> | undefined;
        readonly noteObjectId?: SilanWorkObjectId | undefined;
        readonly noteSectionId?: string | undefined;
      },
    ) => Effect.Effect<SilanBotMemoryOpenResult, SilanAccessDeniedError>;
    readonly proposeBotMemoryForThread: ReturnType<
      typeof makeMemoryAndConsolidationMethods
    >["proposeBotMemoryForThread"];
    readonly evacuateConversationMemoriesOnArchive: ReturnType<
      typeof makeConversationMethods
    >["evacuateConversationMemoriesOnArchive"];
    readonly loadRunActorBot: (
      job: SilanJob,
      run: NoteRun,
      botId: SilanBotId,
      spaceId: SilanSpaceId | null,
      conversationKind?: "main" | "botDirect" | "group" | null,
    ) => Effect.Effect<SilanRunActorBotProfile | undefined, SilanAccessDeniedError>;
    readonly recordRunBotSkillLesson: (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: {
        readonly botId: SilanBotId;
        readonly lesson: string;
      },
    ) => Effect.Effect<SilanRecordBotSkillLessonResult, SilanBotRpcError>;
    readonly listRunBots: (
      job: SilanJob,
      run: NoteRun,
      spaceId?: SilanSpaceId | null,
      conversationId?: SilanConversationId,
    ) => Effect.Effect<
      {
        readonly availableBots: ReadonlyArray<AvailableBotContext>;
        readonly currentGroup: CurrentGroupContext | undefined;
      },
      SilanAccessDeniedError
    >;
    readonly readRunNowSurface: (
      job: SilanJob,
      run: NoteRun,
      options: {
        readonly nowMs: number;
        readonly previousUserMessageAt?: string;
        readonly timeZone?: string;
        readonly uiLocale?: string;
      },
    ) => Effect.Effect<SilanNowSurfaceContext | undefined, SilanAccessDeniedError>;
    readonly getRunSpace: (
      job: SilanJob,
      run: NoteRun,
      spaceId: SilanSpaceId,
    ) => Effect.Effect<CurrentSpaceContext | undefined, SilanAccessDeniedError>;
    readonly listRunMountableProjects: (
      job: SilanJob,
      run: NoteRun,
    ) => Effect.Effect<SilanListMountableProjectsResult, SilanAccessDeniedError>;
    readonly listRunBotTemplates: (
      job: SilanJob,
      run: NoteRun,
    ) => Effect.Effect<SilanListBotTemplatesResult, SilanAccessDeniedError>;
    readonly createRunBotFromTemplate: (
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
    ) => Effect.Effect<SilanCreateFromTemplateRunResult, SilanBotRpcError>;
    readonly proposeRunBot: (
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
    ) => Effect.Effect<SilanProposeFromRunResult, SilanBotRpcError>;
    readonly listNotes: SilanNotes.SilanNotes["Service"]["list"];
    readonly getNote: SilanNotes.SilanNotes["Service"]["get"];
    readonly listNoteBacklinks: SilanNotes.SilanNotes["Service"]["listBacklinks"];
    readonly listNoteHistory: SilanNotes.SilanNotes["Service"]["listHistory"];
    readonly getNoteHistory: SilanNotes.SilanNotes["Service"]["getHistory"];
    readonly findNotePages: (
      caller: SilanStore.SilanCaller,
      input: SilanFindNotePagesInput,
    ) => ReturnType<SilanNotes.SilanNotes["Service"]["findPages"]>;
    readonly exportNoteMarkdown: (
      caller: SilanStore.SilanCaller,
      input: SilanExportNoteMarkdownInput,
    ) => ReturnType<SilanNotes.SilanNotes["Service"]["exportMarkdown"]>;
    readonly createNotePage: NoteOperation<SilanCreateNotePageInput>;
    readonly createNoteBlock: NoteOperation<SilanCreateNoteBlockInput>;
    readonly importNoteMarkdown: NoteOperation<SilanImportNoteMarkdownInput>;
    readonly replaceNoteMarkdown: NoteOperation<SilanReplaceNoteMarkdownInput>;
    readonly updateNotePage: NoteOperation<SilanUpdateNotePageInput>;
    readonly insertNoteMedia: NoteOperation<SilanInsertNoteMediaInput>;
    readonly createNoteDatabase: NoteOperation<SilanCreateNoteDatabaseInput>;
    readonly upsertNoteDatabaseRows: NoteOperation<SilanUpsertNoteDatabaseRowsInput>;
    readonly moveNotePage: NoteOperation<SilanMoveNotePageInput>;
    readonly setNotePageLifecycle: NoteOperation<SilanSetNotePageLifecycleInput>;
    readonly updateNoteBlocks: NoteOperation<SilanUpdateNoteBlocksInput>;
    readonly deleteNoteBlocks: NoteOperation<SilanDeleteNoteBlocksInput>;
    readonly moveNoteBlocks: NoteOperation<SilanMoveNoteBlocksInput>;
    readonly findRunNotePages: NoteRunRead<SilanFindNotePagesInput, SilanFindNotePagesResult>;
    readonly exportRunNoteMarkdown: NoteRunRead<
      SilanExportNoteMarkdownInput,
      SilanExportNoteMarkdownResult
    >;
    readonly createRunNote: (
      job: SilanJob,
      run: NoteRun,
      input: Omit<SilanCreateNotePageInput, "objectId">,
    ) => Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>;
    readonly appendRunNote: (
      job: SilanJob,
      run: NoteRun,
      input: Exclude<SilanNoteWriteInput, SilanReplaceNoteMarkdownInput>,
      namedPage: boolean,
    ) => Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>;
    readonly replaceRunNote: (
      job: SilanJob,
      run: NoteRun,
      input: SilanReplaceNoteMarkdownInput,
      namedPage: boolean,
    ) => Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>;
    readonly insertRunNoteMedia: (
      job: SilanJob,
      run: NoteRun,
      input: SilanInsertNoteMediaInput,
      namedPage: boolean,
      resolvedAttachment?: SilanNotes.VerifiedConversationAttachment,
    ) => Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>;
    readonly createRunNoteDatabase: (
      job: SilanJob,
      run: NoteRun,
      input: Omit<SilanCreateNoteDatabaseInput, "objectId">,
      namedHostPage: boolean,
    ) => Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>;
    readonly upsertRunNoteDatabaseRows: (
      job: SilanJob,
      run: NoteRun,
      input: SilanUpsertNoteDatabaseRowsInput,
      namedPage: boolean,
    ) => Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>;
    readonly mutateNotes: (
      caller: SilanStore.SilanCaller,
      input: SilanMutateNotesInput,
      actor?: SilanNoteActor,
    ) => Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>;
    readonly mcpAvailable?: true;
    readonly configureMcp: (
      caller: SilanStore.SilanCaller,
      input: SilanConfigureMcpInput,
    ) => Effect.Effect<SilanConfigureMcpResult, SilanConfigureMcpError>;
    readonly listCredentials: (
      caller: SilanStore.SilanCaller,
      input: SilanListCredentialsInput,
    ) => Effect.Effect<SilanListCredentialsResult, SilanCredentialRpcError>;
    readonly listCredentialAudit: (
      caller: SilanStore.SilanCaller,
      input: SilanListCredentialAuditInput,
    ) => Effect.Effect<SilanListCredentialAuditResult, SilanCredentialRpcError>;
    readonly createCredential: (
      caller: SilanStore.SilanCaller,
      input: SilanCreateCredentialInput,
    ) => Effect.Effect<SilanCreateCredentialResult, SilanCredentialRpcError>;
    readonly rotateCredential: (
      caller: SilanStore.SilanCaller,
      input: SilanRotateCredentialInput,
    ) => Effect.Effect<SilanRotateCredentialResult, SilanCredentialRpcError>;
    readonly updateCredentialScope: (
      caller: SilanStore.SilanCaller,
      input: SilanUpdateCredentialScopeInput,
    ) => Effect.Effect<SilanUpdateCredentialScopeResult, SilanCredentialRpcError>;
    readonly revokeCredential: (
      caller: SilanStore.SilanCaller,
      input: SilanRevokeCredentialInput,
    ) => Effect.Effect<SilanRevokeCredentialResult, SilanCredentialRpcError>;
    readonly listCredentialRequests: (
      caller: SilanStore.SilanCaller,
      input: SilanListCredentialRequestsInput,
    ) => Effect.Effect<SilanListCredentialRequestsResult, SilanCredentialRpcError>;
    readonly answerCredentialRequest: (
      caller: SilanStore.SilanCaller,
      input: SilanAnswerCredentialRequestInput,
    ) => Effect.Effect<SilanAnswerCredentialRequestResult, SilanCredentialRpcError>;
    readonly absorbAndScrubMessage: (
      caller: SilanStore.SilanCaller,
      input: SilanAbsorbAndScrubMessageInput,
    ) => Effect.Effect<SilanAbsorbAndScrubMessageResult, SilanCredentialRpcError>;
    readonly reissueCredentialRequest: (
      caller: SilanStore.SilanCaller,
      requestId: SilanCredentialRequestId,
    ) => Effect.Effect<
      {
        readonly request: SilanCredentialRequestRecord;
        readonly deduplicated: boolean;
      },
      SilanCredentialRpcError
    >;
    readonly expirePendingCredentialRequests: (
      caller: SilanStore.SilanCaller,
      cutoff?: IsoDateTime,
    ) => Effect.Effect<
      {
        readonly expired: ReadonlyArray<SilanCredentialRequestRecord>;
        readonly resumedRunIds: ReadonlyArray<SilanRunId>;
      },
      SilanCredentialRpcError
    >;
    readonly listRunCredentials: (
      job: SilanJob,
      run: NoteRun,
      spaceId: SilanSpaceId | null,
      filter?: {
        readonly scope?: "eligible" | "space" | "global" | undefined;
        readonly serviceKind?: SilanCredentialServiceKind | undefined;
      },
    ) => Effect.Effect<
      ReadonlyArray<SilanCredentialSummary>,
      SilanAccessDeniedError | SilanCredentialError
    >;
    readonly requestRunCredential: (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: {
        readonly label: string;
        readonly reason: string;
        readonly serviceKind?: SilanCredentialServiceKind | undefined;
        readonly suggestedName?: string | undefined;
        readonly suggestedEnvVar?: SilanCredentialEnvVarName | undefined;
        readonly scope: SilanCredentialRequestScope;
        readonly saveMode?: SilanCredentialRequestSaveMode | undefined;
        readonly url?: string | undefined;
      },
    ) => Effect.Effect<
      {
        readonly request: SilanCredentialRequestRecord;
        readonly deduplicated: boolean;
      },
      SilanCredentialRpcError
    >;
    readonly dispatchPendingCredentialContinuation: (
      run: SilanRunScope & { readonly id: SilanRunId; readonly sessionId: AuthSessionId },
    ) => Effect.Effect<boolean>;
    readonly runMcpTools: (
      job: SilanJob,
      run: NoteRun,
    ) => ReturnType<SilanMcp["Service"]["available"]>;
    readonly proposeRunMcpWrite: (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: {
        readonly server: string;
        readonly tool: string;
        readonly goal: string;
        readonly arguments: SilanModelToolCall["arguments"];
        readonly askUser: boolean;
        readonly approvalReason?: string;
        readonly actions?: ReadonlyArray<SilanWorkAction>;
      },
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError | SilanMcpError>;
    readonly invokeRunMcp: (
      job: SilanJob,
      run: NoteRun,
      call: SilanModelToolCall,
      category: "read" | "write",
      beforeWrite: Effect.Effect<void, SqlError.SqlError | SilanAccessDeniedError>,
    ) => ReturnType<SilanMcp["Service"]["invoke"]>;
    readonly forkConversation: (
      caller: SilanStore.SilanCaller,
      input: SilanForkConversationInput,
    ) => Effect.Effect<SilanCreateConversationResult, SilanMutationError>;
    readonly createConversation: (
      caller: SilanStore.SilanCaller,
      input: SilanCreateConversationInput,
    ) => Effect.Effect<SilanCreateConversationResult, SilanMutationError>;
    readonly appendUserMessage: (
      caller: SilanStore.SilanCaller,
      input: SilanAppendUserMessageInput,
    ) => Effect.Effect<SilanAppendUserMessageResult, SilanMutationError>;
    readonly editAndResendLastMessage: (
      caller: SilanStore.SilanCaller,
      input: SilanEditAndResendLastMessageInput,
    ) => Effect.Effect<SilanEditAndResendLastMessageResult, SilanEditAndResendLastMessageError>;
    readonly listQueue: (
      caller: SilanStore.SilanCaller,
      input: SilanListQueueInput,
    ) => Effect.Effect<SilanListQueueResult, SilanReadError>;
    readonly mutateQueue: (
      caller: SilanStore.SilanCaller,
      input: SilanMutateQueueInput,
    ) => Effect.Effect<SilanMutateQueueResult, SilanQueueMutationError>;
    readonly dispatchNextQueued: (scope: SilanRunScope) => Effect.Effect<boolean>;
    readonly stopRun: (
      caller: SilanStore.SilanCaller,
      input: SilanStopRunInput,
    ) => Effect.Effect<SilanStopRunResult, SilanMutationError>;
    readonly setConversationTitle: (
      caller: SilanStore.SilanCaller,
      input: SilanSetConversationTitleInput,
    ) => Effect.Effect<SilanSetConversationTitleResult, SilanMutationError>;
    readonly setConversationSpace: (
      caller: SilanStore.SilanCaller,
      input: SilanSetConversationSpaceInput,
    ) => Effect.Effect<SilanSetConversationSpaceResult, SilanMutationError>;
    readonly setRunConversationTitle: (
      job: SilanJob,
      run: SilanActionGate.SilanRunAuthority & { readonly id: SilanJob["runId"] },
      input: Omit<SilanSetConversationTitleInput, "conversationId">,
    ) => Effect.Effect<SilanSetConversationTitleResult, SilanMutationError>;
    readonly setAutoConversationTitle: (
      run: SilanActionGate.SilanRunAuthority & { readonly id: SilanJob["runId"] },
      title: string,
    ) => Effect.Effect<SilanSetConversationTitleResult | undefined>;
    readonly listSpaces: (
      caller: SilanStore.SilanCaller,
      input: SilanListSpacesInput,
    ) => Effect.Effect<SilanListSpacesResult, SilanAccessDeniedError>;
    readonly getSpace: (
      caller: SilanStore.SilanCaller,
      input: SilanGetSpaceInput,
    ) => Effect.Effect<SilanGetSpaceResult, SilanSpaceReadError>;
    readonly mutateSpace: (
      caller: SilanStore.SilanCaller,
      input: SilanMutateSpaceInput,
    ) => Effect.Effect<SilanMutateSpaceResult, SilanSpaceMutationError>;
    readonly mutateRunSpace: (
      job: SilanJob,
      run: SilanActionGate.SilanRunAuthority & { readonly id: SilanJob["runId"] },
      input: Omit<SilanMutateSpaceInput, "conversationId">,
    ) => Effect.Effect<SilanMutateSpaceResult, SilanSpaceMutationError>;
    readonly listMountableProjects: (
      caller: SilanStore.SilanCaller,
      input: SilanListMountableProjectsInput,
    ) => Effect.Effect<SilanListMountableProjectsResult, SilanAccessDeniedError>;
    readonly mutateSpaceMount: (
      caller: SilanStore.SilanCaller,
      input: SilanMutateSpaceMountInput,
    ) => Effect.Effect<SilanMutateSpaceMountResult, SilanSpaceMutationError>;
    readonly listMemoryEntries: (
      caller: SilanStore.SilanCaller,
      input: SilanListMemoryEntriesInput,
    ) => Effect.Effect<SilanListMemoryEntriesResult, SilanAccessDeniedError>;
    readonly searchMemoryEntries: (
      caller: SilanStore.SilanCaller,
      input: SilanSearchMemoryEntriesInput,
    ) => Effect.Effect<SilanSearchMemoryEntriesResult, SilanAccessDeniedError>;
    readonly mutateMemoryEntry: (
      caller: SilanStore.SilanCaller,
      input: SilanMutateMemoryEntryInput,
    ) => Effect.Effect<SilanMutateMemoryEntryResult, SilanMemoryEntryMutationError>;
    readonly rememberNoteSelection: (
      caller: SilanStore.SilanCaller,
      input: SilanRememberNoteSelectionInput,
    ) => Effect.Effect<SilanRememberNoteSelectionResult, SilanRememberNoteSelectionError>;
    readonly listAgenda: (
      caller: SilanStore.SilanCaller,
      input: SilanListAgendaInput,
    ) => Effect.Effect<SilanListAgendaResult, SilanMemoryTemporalRpcError>;
    readonly setMemoryTemporal: (
      caller: SilanStore.SilanCaller,
      input: SilanSetMemoryTemporalInput,
    ) => Effect.Effect<SilanSetMemoryTemporalResult, SilanMemoryTemporalRpcError>;
    readonly mutateMemoryTemporal: (
      caller: SilanStore.SilanCaller,
      input: SilanMutateMemoryTemporalInput,
    ) => Effect.Effect<SilanMutateMemoryTemporalResult, SilanMemoryTemporalRpcError>;
    readonly exportAgendaIcs: (
      caller: SilanStore.SilanCaller,
      input: SilanExportAgendaIcsInput,
    ) => Effect.Effect<SilanExportAgendaIcsResult, SilanMemoryTemporalRpcError>;
    readonly publishMemoryRemindersFired: (
      owner: SilanStore.SilanOwner,
      reminders: ReadonlyArray<SilanMemoryReminderPayload>,
    ) => Effect.Effect<void>;
    readonly publishMemoryReminderResolved: (
      owner: SilanStore.SilanOwner,
      lineageId: SilanMemoryId,
      resolution: SilanMemoryReminderResolution,
      memoryId?: SilanMemoryId,
    ) => Effect.Effect<void>;
    readonly listMemoryAccessLog: (
      caller: SilanStore.SilanCaller,
      input: SilanListMemoryAccessLogInput,
    ) => Effect.Effect<SilanListMemoryAccessLogResult, SilanAccessDeniedError>;
    readonly listMemoryTransitions: (
      caller: SilanStore.SilanCaller,
      input: SilanListMemoryTransitionsInput,
    ) => Effect.Effect<SilanListMemoryTransitionsResult, SilanAccessDeniedError>;
    readonly listMemoryGrants: (
      caller: SilanStore.SilanCaller,
      input: SilanListMemoryGrantsInput,
    ) => Effect.Effect<SilanListMemoryGrantsResult, SilanAccessDeniedError>;
    readonly revokeMemoryGrant: (
      caller: SilanStore.SilanCaller,
      input: SilanRevokeMemoryGrantInput,
    ) => Effect.Effect<SilanRevokeMemoryGrantResult, SilanAccessDeniedError>;
    readonly listConsolidationRuns: (
      caller: SilanStore.SilanCaller,
      input: SilanListConsolidationRunsInput,
    ) => Effect.Effect<SilanListConsolidationRunsResult, SilanReadError>;
    readonly runMemoryConsolidation: (
      caller: SilanStore.SilanCaller,
      input: SilanRunMemoryConsolidationInput,
    ) => Effect.Effect<SilanRunMemoryConsolidationResult, SilanConsolidationMutationError>;
    readonly undoConsolidationBatch: (
      caller: SilanStore.SilanCaller,
      input: SilanUndoConsolidationBatchInput,
    ) => Effect.Effect<SilanUndoConsolidationBatchResult, SilanConsolidationMutationError>;
    readonly acknowledgeMemoryRestoration: (
      caller: SilanStore.SilanCaller,
      input: SilanAcknowledgeMemoryRestorationInput,
    ) => Effect.Effect<SilanAcknowledgeMemoryRestorationResult, SilanReadError>;
    readonly publishMemoryChanged: (owner: SilanStore.SilanOwner) => Effect.Effect<void>;
    readonly publishMemoryRestorations: (
      owner: SilanStore.SilanOwner,
      restorations: ReadonlyArray<SilanMemoryRestorationRecord>,
    ) => Effect.Effect<void>;
    readonly proposeRunWorkingRule: (
      job: SilanJob,
      run: SilanActionGate.SilanRunAuthority & Pick<SilanRunProjection, "id" | "inputMessageId">,
      input: { readonly proposal: SilanWorkingRuleProposal },
    ) => Effect.Effect<SilanProposeWorkingRuleResult, SilanMemoryEntryMutationError>;
    readonly mergeRunWorkingRule: (
      job: SilanJob,
      run: SilanActionGate.SilanRunAuthority & Pick<SilanRunProjection, "id">,
    ) => Effect.Effect<void>;
    readonly resolveSpokenControl: (
      caller: SilanStore.SilanCaller,
      input: { readonly conversationId: SilanConversationId; readonly text: string },
    ) => Effect.Effect<
      SilanSpokenControlResolution | undefined,
      | SilanAccessDeniedError
      | SilanCommandConflictError
      | SilanConversationNotFoundError
      | SilanValidationError
      | SqlError.SqlError
    >;
    readonly resolveRunSpokenControl: (
      job: SilanJob,
      run: NoteRun,
      input: { readonly text: string },
    ) => Effect.Effect<
      SilanSpokenControlResolution | undefined,
      | SilanAccessDeniedError
      | SilanCommandConflictError
      | SilanConversationNotFoundError
      | SilanValidationError
      | SqlError.SqlError
    >;
    readonly modelConfigured: Effect.Effect<boolean>;
    readonly subscribeRuns: (
      caller: SilanStore.SilanCaller,
      input: SilanSubscribeRunsInput,
    ) => Stream.Stream<SilanRunEvent, SilanReadError>;
    readonly subscribe: (
      caller: SilanStore.SilanCaller,
      input?: SilanSubscribeInput,
    ) => Stream.Stream<SilanStreamEvent, SilanAccessDeniedError>;
  }
>()("t3/silan/runtime/SilanService") {}

const make = Effect.gen(function* () {
  const ctx = yield* buildSilanServiceContext;
  const sql = yield* SqlClient.SqlClient;
  const conversationMethods = makeConversationMethods(ctx);
  const memoryMethods = makeMemoryAndConsolidationMethods(ctx);
  const spacesAndNotesMethods = makeSpacesAndNotesMethods(ctx);
  const workspaceSearch = makeWorkspaceSearch(ctx, sql);
  const dataPackage = makeDataPackageMethods(ctx, sql);
  const { publishWorkChange, ...workAndBotsMethods } = makeWorkAndBotsMethods(ctx, sql);
  const credentialMethods = makeCredentialMethods(ctx, publishWorkChange);
  const subscriptions = makeSubscriptions(ctx);
  const spokenControls = createSpokenControls({
    sql,
    outbox: ctx.outbox,
    runs: ctx.runs,
    store: ctx.store,
    control: ctx.control,
    actions: ctx.actions,
    work: ctx.work,
    delegation: ctx.delegation,
    unifiedMemory: ctx.unifiedMemory,
    memoryTemporal: ctx.memoryTemporal,
    consolidator: ctx.consolidator,
    random: ctx.random,
    publishWorkChange,
    publishLiveEvent: ctx.publishLiveEvent,
  });

  const methods = {
    ...conversationMethods,
    ...spokenControls,
    ...memoryMethods,
    ...spacesAndNotesMethods,
    ...workspaceSearch,
    ...dataPackage,
    ...workAndBotsMethods,
    ...credentialMethods,
    ...subscriptions,
  };
  return SilanService.of({
    ...methods,
    createConversation: Effect.fn("SilanService.createConversation")(function* (
      ...[caller, input]: Parameters<SilanService["Service"]["createConversation"]>
    ) {
      return yield* methods.createConversation(
        caller,
        InboundSecretGuard.guardCreateConversationInput(input),
      );
    }),
    appendUserMessage: Effect.fn("SilanService.appendUserMessage")(function* (
      ...[caller, input]: Parameters<SilanService["Service"]["appendUserMessage"]>
    ) {
      return yield* methods.appendUserMessage(
        caller,
        InboundSecretGuard.guardAppendUserMessageInput(input),
      );
    }),
    editAndResendLastMessage: Effect.fn("SilanService.editAndResendLastMessage")(function* (
      ...[caller, input]: Parameters<SilanService["Service"]["editAndResendLastMessage"]>
    ) {
      return yield* methods.editAndResendLastMessage(
        caller,
        InboundSecretGuard.guardEditAndResendInput(input),
      );
    }),
    mutateQueue: Effect.fn("SilanService.mutateQueue")(function* (
      ...[caller, input]: Parameters<SilanService["Service"]["mutateQueue"]>
    ) {
      return yield* methods.mutateQueue(caller, InboundSecretGuard.guardMutateQueueInput(input));
    }),
    ...(ctx.mcp ? { mcpAvailable: true as const } : {}),
    modelConfigured: Effect.isSuccess(ctx.model.binding),
  });
});

export const layer = Layer.effect(SilanService, make);
