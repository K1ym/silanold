import * as Schema from "effect/Schema";
import { SILAN_OWNER_CLIENT_SCOPES } from "./silan/protocol.ts";
import { GitPreparePullRequestThreadInput, GitRunStackedActionInput } from "./git.ts";
import {
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
} from "./auth.ts";
import { ORCHESTRATION_V2_WS_METHODS } from "./orchestrationV2.ts";
import { WS_METHODS } from "./rpc.ts";

/** Incremental client enforcement; the server still authorizes every request. */
export const CLIENT_GUARDED_RPC_SCOPES = {
  [WS_METHODS.silanConfigureMcp]: AuthSettingsWriteScope,
  [WS_METHODS.silanListCredentials]: AuthSettingsWriteScope,
  [WS_METHODS.silanListCredentialAudit]: AuthSettingsWriteScope,
  [WS_METHODS.silanCreateCredential]: AuthSettingsWriteScope,
  [WS_METHODS.silanRotateCredential]: AuthSettingsWriteScope,
  [WS_METHODS.silanUpdateCredentialScope]: AuthSettingsWriteScope,
  [WS_METHODS.silanRevokeCredential]: AuthSettingsWriteScope,
  [WS_METHODS.silanListCredentialRequests]: AuthOrchestrationReadScope,
  [WS_METHODS.silanAnswerCredentialRequest]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanReissueCredentialRequest]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanAbsorbAndScrubMessage]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanForkConversation]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanCreateConversation]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanAppendUserMessage]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanEditAndResendLastMessage]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanListQueue]: AuthOrchestrationReadScope,
  [WS_METHODS.silanMutateQueue]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanStopRun]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanSetConversationTitle]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanSetConversationSpace]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanListSpaces]: AuthOrchestrationReadScope,
  [WS_METHODS.silanGetSpace]: AuthOrchestrationReadScope,
  [WS_METHODS.silanMutateSpace]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanListMountableProjects]: AuthOrchestrationReadScope,
  [WS_METHODS.silanMutateSpaceMount]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanListWork]: AuthOrchestrationReadScope,
  [WS_METHODS.silanApproveWork]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanRevokeWork]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanStartWork]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanCancelWork]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanAcceptWork]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanRejectWork]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanListWorkFileSnapshots]: AuthOrchestrationReadScope,
  [WS_METHODS.silanRestoreWorkFiles]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanReadWorkDiff]: AuthOrchestrationReadScope,
  [WS_METHODS.silanRebaseWork]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanMergeWorkFastForward]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanRunWorkGate]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanSteerWork]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanRequestWorkRework]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanReleaseWorktree]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanCleanupWorktree]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanRunWorkEval]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanGetWorkValidationStatus]: AuthOrchestrationReadScope,
  [WS_METHODS.silanCancelWorkValidation]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanStartWorkBlindReview]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanDecideWorkBlindReview]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanGetBotRoster]: AuthOrchestrationReadScope,
  [WS_METHODS.silanListBotTemplates]: AuthOrchestrationReadScope,
  [WS_METHODS.silanCreateBotFromTemplate]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanMutateBot]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanMutateBotCategory]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanSetProjectGovernance]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanSetSpaceGovernance]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanMutateBotGroup]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanLaunchBotThread]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanSetBotRunnerOverride]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanStopBot]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanDecideBotRequest]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanAppendBotSkillNote]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanFindNotePages]: AuthOrchestrationReadScope,
  [WS_METHODS.silanSearchWorkspace]: AuthOrchestrationReadScope,
  [WS_METHODS.silanExportDataPackage]: AuthSettingsWriteScope,
  [WS_METHODS.silanImportDataPackage]: AuthSettingsWriteScope,
  [WS_METHODS.silanListNoteBacklinks]: AuthOrchestrationReadScope,
  [WS_METHODS.silanMutateNotes]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanRewriteNoteSelection]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanRememberNoteSelection]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanApplyNoteRewrite]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanListMemoryEntries]: AuthOrchestrationReadScope,
  [WS_METHODS.silanSearchMemoryEntries]: AuthOrchestrationReadScope,
  [WS_METHODS.silanMutateMemoryEntry]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanListAgenda]: AuthOrchestrationReadScope,
  [WS_METHODS.silanSetMemoryTemporal]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanMutateMemoryTemporal]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanExportAgendaIcs]: AuthOrchestrationReadScope,
  [WS_METHODS.silanListMemoryAccessLog]: AuthOrchestrationReadScope,
  [WS_METHODS.silanListMemoryTransitions]: AuthOrchestrationReadScope,
  [WS_METHODS.silanListMemoryGrants]: AuthOrchestrationReadScope,
  [WS_METHODS.silanRevokeMemoryGrant]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanListConsolidationRuns]: AuthOrchestrationReadScope,
  [WS_METHODS.silanRunMemoryConsolidation]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanUndoConsolidationBatch]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanAcknowledgeMemoryRestoration]: AuthOrchestrationOperateScope,
  [WS_METHODS.silanSubscribeRuns]: AuthOrchestrationReadScope,
  [WS_METHODS.providerAuthRemoveMethod]: AuthProvidersManageScope,
  [WS_METHODS.previewClose]: AuthPreviewOperateScope,
  // Stopping a server signals its processes, as closing a terminal does.
  [WS_METHODS.previewStopLocalServer]: AuthTerminalOperateScope,
  [WS_METHODS.serverUpdateSilanModelSettings]: AuthSettingsWriteScope,
  [WS_METHODS.serverRunStorageCleanup]: AuthSettingsWriteScope,
  // Restarts the server, as an update does.
  [WS_METHODS.serverReclaimDatabaseSpace]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverCheckOtlpEndpoint]: AuthSettingsWriteScope,
  [WS_METHODS.serverCheckSecretSource]: AuthSettingsWriteScope,
  // Listing models spends the stored API key, so only those who can choose a model may.
  [WS_METHODS.serverListTextGeneratorModels]: AuthSettingsWriteScope,
  [WS_METHODS.serverListSilanModels]: AuthSettingsWriteScope,
  [WS_METHODS.serverRefreshProviders]: AuthOrchestrationReadScope,
  [WS_METHODS.serverDiscoverProviders]: AuthProvidersManageScope,
  [WS_METHODS.serverAcknowledgeProviderDiscoveries]: AuthProvidersManageScope,
  [WS_METHODS.serverGetFeedbackDiagnostics]: AuthOrchestrationReadScope,
  [WS_METHODS.serverSubmitFeedback]: AuthOrchestrationOperateScope,
  [WS_METHODS.pullRequestsRunAction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdateComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSubmitReview]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsReplyToThread]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetThreadResolution]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetReaction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetFilesViewed]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsRequestReviewers]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetLabels]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesCreate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesComment]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesSetState]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesReact]: AuthSourceControlWriteScope,
  // A tracker credential and a project's binding are settings, saved under the same grant.
  [WS_METHODS.issueTrackersConnect]: AuthSettingsWriteScope,
  [WS_METHODS.issueTrackersBindProject]: AuthSettingsWriteScope,
  // Writing a guide runs a model on this environment's providers, which reading one does not.
  [WS_METHODS.pullRequestsGenerateReviewGuide]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectsCreateFromThread]: AuthOrchestrationOperateScope,
  [WS_METHODS.sourceControlCloneRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlPublishRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlStar]: AuthSourceControlWriteScope,
  // Signing in replaces the server's GitHub credential, as saving a token in Settings does.
  [WS_METHODS.sourceControlSignInStart]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInWait]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInCancel]: AuthSettingsWriteScope,
  [WS_METHODS.projectCloneStart]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneCancel]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneRetry]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsPull]: AuthSourceControlWriteScope,
  [WS_METHODS.gitRunStackedAction]: AuthSourceControlWriteScope,
  [WS_METHODS.gitPreparePullRequestThread]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsCreateWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsRemoveWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsCreateRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsSwitchRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsInit]: AuthSourceControlWriteScope,

  // Starts an agent session on this environment that can read its logs and database.
  [WS_METHODS.serverPrepareTriage]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksUpsert]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksSetEnabled]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRunNow]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRotateWebhookToken]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: AuthOrchestrationOperateScope,
  // Force stop kills agent processes, as Stop on a terminal does.
  [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: AuthOrchestrationOperateScope,
  // A guest link hands thread access to someone outside, like a pairing link.
  [WS_METHODS.guestShareCreate]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksLink]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksUnlink]: AuthAccessWriteScope,
  // A link lets every agent here reach the other environment: Settings' bar.
  [WS_METHODS.peerLinksAnswerRequest]: AuthAccessWriteScope,
} as const;
export type ClientGuardedRpcTag = keyof typeof CLIENT_GUARDED_RPC_SCOPES;

const decodePrepareThread = Schema.decodeUnknownSync(GitPreparePullRequestThreadInput);
const decodeStackedAction = Schema.decodeUnknownSync(GitRunStackedActionInput);

export function clientRpcRequiredScopes(
  method: string,
  input: unknown,
): readonly AuthEnvironmentScope[] {
  if (
    method === WS_METHODS.silanCreateConversation ||
    method === WS_METHODS.silanForkConversation ||
    method === WS_METHODS.silanConfigureMcp ||
    method === WS_METHODS.silanListCredentials ||
    method === WS_METHODS.silanListCredentialAudit ||
    method === WS_METHODS.silanCreateCredential ||
    method === WS_METHODS.silanRotateCredential ||
    method === WS_METHODS.silanUpdateCredentialScope ||
    method === WS_METHODS.silanRevokeCredential ||
    method === WS_METHODS.silanListCredentialRequests ||
    method === WS_METHODS.silanAnswerCredentialRequest ||
    method === WS_METHODS.silanReissueCredentialRequest ||
    method === WS_METHODS.silanAbsorbAndScrubMessage ||
    method === WS_METHODS.silanAppendUserMessage ||
    method === WS_METHODS.silanEditAndResendLastMessage ||
    method === WS_METHODS.silanListQueue ||
    method === WS_METHODS.silanMutateQueue ||
    method === WS_METHODS.silanStopRun ||
    method === WS_METHODS.silanSetConversationTitle ||
    method === WS_METHODS.silanSetConversationSpace ||
    method === WS_METHODS.silanListSpaces ||
    method === WS_METHODS.silanGetSpace ||
    method === WS_METHODS.silanMutateSpace ||
    method === WS_METHODS.silanListMountableProjects ||
    method === WS_METHODS.silanMutateSpaceMount ||
    method === WS_METHODS.silanListWork ||
    method === WS_METHODS.silanApproveWork ||
    method === WS_METHODS.silanRevokeWork ||
    method === WS_METHODS.silanStartWork ||
    method === WS_METHODS.silanCancelWork ||
    method === WS_METHODS.silanAcceptWork ||
    method === WS_METHODS.silanRejectWork ||
    method === WS_METHODS.silanListWorkFileSnapshots ||
    method === WS_METHODS.silanRestoreWorkFiles ||
    method === WS_METHODS.silanReadWorkDiff ||
    method === WS_METHODS.silanRebaseWork ||
    method === WS_METHODS.silanMergeWorkFastForward ||
    method === WS_METHODS.silanRunWorkGate ||
    method === WS_METHODS.silanSteerWork ||
    method === WS_METHODS.silanRequestWorkRework ||
    method === WS_METHODS.silanReleaseWorktree ||
    method === WS_METHODS.silanCleanupWorktree ||
    method === WS_METHODS.silanRunWorkEval ||
    method === WS_METHODS.silanGetWorkValidationStatus ||
    method === WS_METHODS.silanCancelWorkValidation ||
    method === WS_METHODS.silanStartWorkBlindReview ||
    method === WS_METHODS.silanDecideWorkBlindReview ||
    method === WS_METHODS.silanFindNotePages ||
    method === WS_METHODS.silanSearchWorkspace ||
    method === WS_METHODS.silanExportDataPackage ||
    method === WS_METHODS.silanImportDataPackage ||
    method === WS_METHODS.silanListNoteBacklinks ||
    method === WS_METHODS.silanMutateNotes ||
    method === WS_METHODS.silanRewriteNoteSelection ||
    method === WS_METHODS.silanRememberNoteSelection ||
    method === WS_METHODS.silanApplyNoteRewrite ||
    method === WS_METHODS.silanListMemoryEntries ||
    method === WS_METHODS.silanSearchMemoryEntries ||
    method === WS_METHODS.silanMutateMemoryEntry ||
    method === WS_METHODS.silanListAgenda ||
    method === WS_METHODS.silanSetMemoryTemporal ||
    method === WS_METHODS.silanMutateMemoryTemporal ||
    method === WS_METHODS.silanExportAgendaIcs ||
    method === WS_METHODS.silanListMemoryAccessLog ||
    method === WS_METHODS.silanListMemoryTransitions ||
    method === WS_METHODS.silanListMemoryGrants ||
    method === WS_METHODS.silanRevokeMemoryGrant ||
    method === WS_METHODS.silanListConsolidationRuns ||
    method === WS_METHODS.silanRunMemoryConsolidation ||
    method === WS_METHODS.silanUndoConsolidationBatch ||
    method === WS_METHODS.silanAcknowledgeMemoryRestoration ||
    method === WS_METHODS.silanGetBotRoster ||
    method === WS_METHODS.silanListBotTemplates ||
    method === WS_METHODS.silanCreateBotFromTemplate ||
    method === WS_METHODS.silanMutateBot ||
    method === WS_METHODS.silanMutateBotCategory ||
    method === WS_METHODS.silanSetProjectGovernance ||
    method === WS_METHODS.silanSetSpaceGovernance ||
    method === WS_METHODS.silanMutateBotGroup ||
    method === WS_METHODS.silanLaunchBotThread ||
    method === WS_METHODS.silanSetBotRunnerOverride ||
    method === WS_METHODS.silanStopBot ||
    method === WS_METHODS.silanDecideBotRequest ||
    method === WS_METHODS.silanAppendBotSkillNote ||
    method === WS_METHODS.silanSubscribeRuns
  ) {
    return SILAN_OWNER_CLIENT_SCOPES;
  }
  if (method === WS_METHODS.gitPreparePullRequestThread && input !== undefined) {
    const payload = decodePrepareThread(input);
    if (payload.mode === "worktree" && payload.threadId !== undefined)
      return [AuthSourceControlWriteScope, AuthOrchestrationOperateScope];
  }
  if (method === WS_METHODS.gitRunStackedAction && input !== undefined) {
    const payload = decodeStackedAction(input);
    if (
      payload.threadId !== undefined &&
      (payload.action === "create_pr" || payload.action === "commit_push_pr")
    )
      return [AuthSourceControlWriteScope, AuthOrchestrationReadScope];
  }
  return Object.hasOwn(CLIENT_GUARDED_RPC_SCOPES, method)
    ? [CLIENT_GUARDED_RPC_SCOPES[method as ClientGuardedRpcTag]]
    : [];
}
