/**
 * Silan-owned execution contract surface.
 *
 * Aliases over the orchestration V2 wire schemas: the same branded IDs and
 * domain records under Silan-facing names, so `apps/server/src/silan` modules
 * can speak Silan vocabulary without changing anything on the wire.
 */
export {
  ChatAttachment as SilanExecutionChatAttachment,
  isProviderSendTurnSupportedImageMimeType as isSilanExecutionSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS as SILAN_EXECUTION_MAX_TURN_ATTACHMENTS,
} from "../chatAttachment.ts";
export {
  OrchestrationGetTurnDiffInput as SilanGetTurnDiffInput,
  OrchestrationGetTurnDiffResult as SilanGetTurnDiffResult,
} from "../checkpointDiff.ts";
export { VcsStatusLocalResult as SilanVcsStatusLocalResult } from "../git.ts";
export { ModelSelection as SilanExecutionModelSelection } from "../modelSelection.ts";
export {
  Project as SilanExecutionProject,
  ProjectCreatePayload as SilanExecutionProjectCreatePayload,
  ProjectUpdatePayload as SilanExecutionProjectUpdatePayload,
} from "../project.ts";
export {
  ProviderDriverKind as SilanExecutionProviderDriverKind,
  ProviderInstanceId as SilanExecutionProviderInstanceId,
} from "../providerInstance.ts";
export {
  ProviderInteractionMode as SilanExecutionProviderInteractionMode,
  ProviderRequestKind as SilanExecutionProviderRequestKind,
  RuntimeMode as SilanExecutionRuntimeMode,
} from "../providerPolicy.ts";
export { SecretRequestAnswerInput as SilanSecretRequestAnswerInput } from "../secretRequest.ts";
export { ServerProvider as SilanExecutionServerProvider } from "../server.ts";
export {
  CheckpointId as SilanExecutionCheckpointId,
  CheckpointRef as SilanExecutionCheckpointRef,
  CommandId as SilanExecutionCommandId,
  EnvironmentId as SilanExecutionEnvironmentId,
  MessageId as SilanExecutionMessageId,
  ProjectId as SilanExecutionProjectId,
  ProjectId as SilanExecutionWorkspaceId,
  RunId as SilanExecutionRunId,
  RuntimeRequestId as SilanExecutionRuntimeRequestId,
  RunAttemptId as SilanExecutionRunAttemptId,
  ThreadId as SilanExecutionThreadId,
  TurnItemId as SilanExecutionTurnItemId,
} from "../baseSchemas.ts";
export {
  OrchestrationV2Actor as SilanExecutionActor,
  OrchestrationV2Checkpoint as SilanExecutionCheckpointSummary,
  OrchestrationV2CreationSource as SilanExecutionCreationSource,
  OrchestrationV2DomainEvent as SilanExecutionDomainEvent,
  OrchestrationV2ProjectedTurnItem as SilanExecutionProjectedTurnItem,
  OrchestrationV2ProviderCapabilities as SilanExecutionProviderCapabilities,
  OrchestrationV2ProviderTurn as SilanExecutionProviderTurn,
  OrchestrationV2Run as SilanExecutionRun,
  OrchestrationV2RunStatus as SilanExecutionRunStatus,
  OrchestrationV2StoredEvent as SilanExecutionStoredEvent,
  OrchestrationV2ThreadProjection as SilanExecutionThreadProjection,
  OrchestrationV2TurnItem as SilanExecutionTurnItem,
  OrchestrationV2TurnItemStatus as SilanExecutionTurnItemStatus,
  latestProviderTurnForAttempt as latestSilanExecutionProviderTurnForAttempt,
  providerSupportsRuntimeCredentialsEnv as silanExecutionProviderSupportsRuntimeCredentialsEnv,
} from "../orchestrationV2.ts";
export type { OrchestrationV2ServerCommand as SilanExecutionServerCommand } from "../orchestrationV2.ts";

/**
 * Secret material shape the Silan execution port hands to redaction helpers.
 * Mirrors `apps/server/src/secrets/credentialRedaction.ts` `RedactableSecret`
 * so `silan/execution/port` needs no `secrets/*` host import.
 */
export interface SilanExecutionRedactableSecret {
  readonly name: string;
  readonly value: string;
}

/**
 * One leased runtime credential injected into a provider process env at launch.
 * Mirrors `apps/server/src/secrets/RuntimeCredentialLease.ts`
 * `RuntimeCredentialLeaseEntry`.
 */
export interface SilanExecutionCredentialLeaseEntry {
  readonly credentialId: string;
  readonly credentialName: string;
  readonly envVar: string;
  readonly value: string;
}
