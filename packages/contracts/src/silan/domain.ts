import { SilanInferenceCategory, SilanWorkingRuleKey, SilanWorkingRuleValue } from "./inference.ts";
import { SilanWorkId } from "./delegation.ts";
import { SilanReasoningEffort } from "../settings.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../baseSchemas.ts";
import { ChatAttachment, PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "../chatAttachment.ts";
import { ProviderOptionSelections } from "../model.ts";
import { ProviderInstanceId } from "../providerInstance.ts";

const LONE_SURROGATE_PATTERN = /[\uD800-\uDFFF]/u;

export function isWellFormedUnicode(value: string): boolean {
  return !LONE_SURROGATE_PATTERN.test(value);
}

const wellFormedUnicode = Schema.makeFilter<string>(
  (value) => isWellFormedUnicode(value) || "Expected well-formed Unicode",
);

const SilanId = TrimmedNonEmptyString.check(wellFormedUnicode, Schema.isMaxLength(128));

export const SilanPrincipalId = SilanId.pipe(Schema.brand("SilanPrincipalId"));
export type SilanPrincipalId = typeof SilanPrincipalId.Type;
export const SilanScopeId = SilanId.pipe(Schema.brand("SilanScopeId"));
export type SilanScopeId = typeof SilanScopeId.Type;
export const SilanConversationId = SilanId.pipe(Schema.brand("SilanConversationId"));
export type SilanConversationId = typeof SilanConversationId.Type;
export const SilanSpaceId = SilanId.pipe(Schema.brand("SilanSpaceId"));
export type SilanSpaceId = typeof SilanSpaceId.Type;
export const SilanSpaceMountId = SilanId.pipe(Schema.brand("SilanSpaceMountId"));
export type SilanSpaceMountId = typeof SilanSpaceMountId.Type;
export const SilanSpaceStatus = Schema.Literals([
  "candidate",
  "active",
  "paused",
  "completed",
  "abandoned",
]);
export type SilanSpaceStatus = typeof SilanSpaceStatus.Type;
export const SilanWorkObjectId = Schema.String.check(
  Schema.isPattern(/^(?!(?:__proto__|prototype|constructor)$)[A-Za-z0-9_-]{1,80}$/u),
).pipe(Schema.brand("SilanWorkObjectId"));
export type SilanWorkObjectId = typeof SilanWorkObjectId.Type;
export const SilanMessageId = SilanId.pipe(Schema.brand("SilanMessageId"));
export type SilanMessageId = typeof SilanMessageId.Type;
export const SilanQueuedMessageId = SilanId.pipe(Schema.brand("SilanQueuedMessageId"));
export type SilanQueuedMessageId = typeof SilanQueuedMessageId.Type;
export const SilanRunId = SilanId.pipe(Schema.brand("SilanRunId"));
export type SilanRunId = typeof SilanRunId.Type;
export const SilanRevision = PositiveInt.pipe(Schema.brand("SilanRevision"));
export type SilanRevision = typeof SilanRevision.Type;
export const SilanNoteLifecycle = Schema.Literals(["active", "archived", "trashed"]);
export const SilanNoteChange = Schema.Struct({
  objectId: SilanWorkObjectId,
  revision: SilanRevision,
  lifecycle: Schema.NullOr(SilanNoteLifecycle),
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
});
export type SilanNoteChange = typeof SilanNoteChange.Type;
export const SilanScopeContextEpoch = NonNegativeInt.pipe(Schema.brand("SilanScopeContextEpoch"));
export type SilanScopeContextEpoch = typeof SilanScopeContextEpoch.Type;

export const SilanLifecycle = Schema.Literals(["active", "archived"]);

const SilanProvenance = Schema.Struct({
  sourceKind: SilanId,
  sourceId: SilanId,
  sourceRevision: SilanRevision,
});

const silanRecordFields = {
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  revision: SilanRevision,
  lifecycle: SilanLifecycle,
  provenance: Schema.optionalKey(SilanProvenance),
};

export const SilanConversationTitle = TrimmedNonEmptyString.check(
  wellFormedUnicode,
  Schema.isMaxLength(256),
);

export const SilanConversationForkOrigin = Schema.Struct({
  conversationId: SilanConversationId,
  messageId: Schema.optionalKey(SilanMessageId),
  runId: Schema.optionalKey(SilanRunId),
});
export type SilanConversationForkOrigin = typeof SilanConversationForkOrigin.Type;

const SilanForkOriginStatus = Schema.Literals(["active", "archived", "deleted", "inaccessible"]);

const SilanConversationForkOriginSummary = Schema.Struct({
  status: SilanForkOriginStatus,
  title: Schema.NullOr(SilanConversationTitle),
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
});

export const SilanConversationKind = Schema.Literals(["main", "botDirect", "group"]);
export type SilanConversationKind = typeof SilanConversationKind.Type;

export const SilanBotId = SilanId.pipe(Schema.brand("SilanBotId"));
export type SilanBotId = typeof SilanBotId.Type;

const boundedBotText = (max: number) =>
  TrimmedNonEmptyString.check(wellFormedUnicode, Schema.isMaxLength(max));

export const SilanActorBot = Schema.Struct({
  botId: SilanBotId,
  name: boundedBotText(80),
});
export type SilanActorBot = typeof SilanActorBot.Type;

export const SilanConversation = Schema.Struct({
  ...silanRecordFields,
  id: SilanConversationId,
  kind: Schema.optionalKey(SilanConversationKind),
  botId: Schema.optionalKey(Schema.NullOr(SilanBotId)),
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  mountId: Schema.optionalKey(Schema.NullOr(SilanSpaceMountId)),
  forkedFrom: Schema.optionalKey(Schema.NullOr(SilanConversationForkOrigin)),
  forkOriginSummary: Schema.optionalKey(Schema.NullOr(SilanConversationForkOriginSummary)),
  createdByPrincipalId: SilanPrincipalId,
  title: Schema.NullOr(SilanConversationTitle),
  messageCount: NonNegativeInt,
  lastMessageAt: Schema.NullOr(IsoDateTime),
});
export type SilanConversation = typeof SilanConversation.Type;

export const SilanMessageContent = Schema.String.check(
  wellFormedUnicode,
  Schema.isPattern(/\S/u),
  Schema.isMaxLength(32_000),
);

export const SilanMessageContentOrEmpty = Schema.String.check(
  wellFormedUnicode,
  Schema.isMaxLength(32_000),
);

export const SilanMessageAttachments = Schema.Array(ChatAttachment).check(
  Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS),
);
export type SilanMessageAttachments = typeof SilanMessageAttachments.Type;

export const SilanNoteBlockId = Schema.String.check(
  Schema.isPattern(/^(?!(?:__proto__|prototype|constructor)$)[A-Za-z0-9_-]{1,96}$/u),
);
export type SilanNoteBlockId = typeof SilanNoteBlockId.Type;
export const SilanObjectRef = Schema.Struct({
  kind: Schema.Literal("note"),
  objectId: SilanWorkObjectId,
  blockIds: Schema.optionalKey(
    Schema.NonEmptyArray(SilanNoteBlockId).check(
      Schema.isMaxLength(32),
      Schema.makeFilter((ids) => new Set(ids).size === ids.length),
    ),
  ),
});
export type SilanObjectRef = typeof SilanObjectRef.Type;

export const SilanPinnedNoteReference = Schema.Struct({
  ...SilanObjectRef.fields,
  revision: SilanRevision,
});
export type SilanPinnedNoteReference = typeof SilanPinnedNoteReference.Type;

export const SilanMessageInputMetadata = Schema.Struct({
  clientMessageId: Schema.optionalKey(SilanId),
  surface: Schema.optionalKey(Schema.Literals(["web", "desktop", "mobile"])),
  timeZone: Schema.optionalKey(
    TrimmedNonEmptyString.check(wellFormedUnicode, Schema.isMaxLength(64)),
  ),
  uiLocale: Schema.optionalKey(
    TrimmedNonEmptyString.check(wellFormedUnicode, Schema.isMaxLength(32)),
  ),
});

export const SILAN_MAX_BOT_MENTIONS = 3;
export const SilanBotMentions = Schema.Array(SilanBotId).check(
  Schema.isMaxLength(SILAN_MAX_BOT_MENTIONS),
  Schema.makeFilter((ids) => new Set(ids).size === ids.length || "Duplicate bot mentions"),
);
export type SilanBotMentions = typeof SilanBotMentions.Type;

export const SilanMessageClientMetadata = Schema.Struct({
  ...SilanMessageInputMetadata.fields,
  noteReference: Schema.optionalKey(SilanPinnedNoteReference),
  botMentions: Schema.optionalKey(SilanBotMentions),
});

export const SilanMessageOrigin = Schema.Literals(["user", "coordinator_continuation"]);
export type SilanMessageOrigin = typeof SilanMessageOrigin.Type;

export const SilanConversationMessage = Schema.Struct({
  ...silanRecordFields,
  id: SilanMessageId,
  conversationId: SilanConversationId,
  authorPrincipalId: SilanPrincipalId,
  kind: Schema.Literal("user"),
  origin: Schema.optionalKey(SilanMessageOrigin),
  ordinal: PositiveInt,
  content: SilanMessageContentOrEmpty,
  attachments: Schema.optionalKey(SilanMessageAttachments),
  clientMetadata: Schema.optionalKey(SilanMessageClientMetadata),
  actorBot: Schema.optionalKey(SilanActorBot),
  steering: Schema.optionalKey(Schema.Literal(true)),
}).check(
  Schema.makeFilter(
    ({ content, attachments, origin }) =>
      origin === "coordinator_continuation" ||
      /\S/u.test(content) ||
      (attachments !== undefined && attachments.length > 0) ||
      "Message content or attachments are required",
  ),
);
export type SilanConversationMessage = typeof SilanConversationMessage.Type;

export const SilanQueuedMessage = Schema.Struct({
  id: SilanQueuedMessageId,
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  conversationId: SilanConversationId,
  authorPrincipalId: SilanPrincipalId,
  position: PositiveInt,
  revision: SilanRevision,
  content: SilanMessageContentOrEmpty,
  attachments: Schema.optionalKey(SilanMessageAttachments),
  clientMetadata: Schema.optionalKey(SilanMessageClientMetadata),
  materialNames: Schema.Array(Schema.String),
  model: Schema.optionalKey(TrimmedNonEmptyString),
  reasoningEffort: Schema.optionalKey(Schema.NullOr(SilanReasoningEffort)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
}).check(
  Schema.makeFilter(
    ({ content, attachments }) =>
      /\S/u.test(content) ||
      (attachments !== undefined && attachments.length > 0) ||
      "Queued message content or attachments are required",
  ),
);
export type SilanQueuedMessage = typeof SilanQueuedMessage.Type;

export const SilanExperienceId = SilanId.pipe(Schema.brand("SilanExperienceId"));
export type SilanExperienceId = typeof SilanExperienceId.Type;
export {
  silanInferenceCategories,
  silanWorkingRuleKeys,
  silanWorkingRuleValues,
  isWorkingRuleValue,
  workingRuleParts,
  type SilanWorkingDefault,
} from "./inference.ts";
export type {
  SilanWorkingRuleKey,
  SilanWorkingRuleValue,
  SilanInferenceCategory,
} from "./inference.ts";

export const SilanUnderstandingId = SilanId.pipe(Schema.brand("SilanUnderstandingId"));
export type SilanUnderstandingId = typeof SilanUnderstandingId.Type;

export const SilanUnderstandingScope = Schema.Literals(["conversation", "owner"]);
export type SilanUnderstandingScope = typeof SilanUnderstandingScope.Type;
export const SilanUnderstandingOrigin = Schema.Literals([
  "userStated",
  "silanInferred",
  "thirdPartyClaim",
]);
export const SilanUnderstandingText = TrimmedNonEmptyString.check(
  wellFormedUnicode,
  Schema.isMaxLength(400),
);

export const SilanExperienceRef = Schema.Struct({
  experienceId: SilanExperienceId,
  experienceRevision: SilanRevision,
});
export type SilanExperienceRef = typeof SilanExperienceRef.Type;

export const SilanExperience = Schema.Struct({
  ...silanRecordFields,
  id: SilanExperienceId,
  kind: Schema.Literal("userMessage"),
  conversationId: SilanConversationId,
  messageId: SilanMessageId,
  messageRevision: SilanRevision,
  authorPrincipalId: SilanPrincipalId,
  occurredAt: IsoDateTime,
  excerpt: Schema.String,
});
export type SilanExperience = typeof SilanExperience.Type;

export const SilanMatterId = SilanId.pipe(Schema.brand("SilanMatterId"));
export type SilanMatterId = typeof SilanMatterId.Type;

export const SilanUnderstanding = Schema.Struct({
  id: SilanUnderstandingId,
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  conversationId: SilanConversationId,
  authorPrincipalId: SilanPrincipalId,
  revision: SilanRevision,
  text: SilanUnderstandingText,
  scope: SilanUnderstandingScope,
  origin: SilanUnderstandingOrigin,
  status: Schema.Literals(["active", "candidate", "superseded", "retracted", "paused"]),
  confirmed: Schema.Boolean,
  ruleKey: Schema.optionalKey(SilanWorkingRuleKey),
  ruleValue: Schema.optionalKey(SilanWorkingRuleValue),
  inferenceCategory: Schema.optionalKey(SilanInferenceCategory),
  expiresAt: Schema.optionalKey(IsoDateTime),
  supportingSource: Schema.optionalKey(SilanExperienceRef),
  contextUse: Schema.optionalKey(Schema.Literals(["onRequest", "privateDefault"])),
  spaceId: Schema.optionalKey(SilanSpaceId),
  matterId: Schema.optionalKey(SilanMatterId),
  source: SilanExperienceRef,
  supersededBy: Schema.NullOr(SilanUnderstandingId),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanUnderstanding = typeof SilanUnderstanding.Type;

export const SilanMemoryId = SilanId.pipe(Schema.brand("SilanMemoryId"));
export type SilanMemoryId = typeof SilanMemoryId.Type;

export const SilanMemoryKind = Schema.Literals(["practical", "commemorative", "witness"]);
export type SilanMemoryKind = typeof SilanMemoryKind.Type;
export const SilanMemoryOrigin = Schema.Literals(["userStated", "silanInferred"]);
export const SilanMemoryText = TrimmedNonEmptyString.check(
  wellFormedUnicode,
  Schema.isMaxLength(400),
);

export const SilanMemoryReference = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("space"), id: SilanSpaceId, revision: SilanRevision }),
  Schema.Struct({ kind: Schema.Literal("matter"), id: SilanMatterId, revision: SilanRevision }),
  Schema.Struct({ kind: Schema.Literal("object"), id: SilanId, revision: SilanRevision }),
]);
export type SilanMemoryReference = typeof SilanMemoryReference.Type;

export const SilanMemory = Schema.Struct({
  id: SilanMemoryId,
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  conversationId: Schema.NullOr(SilanConversationId),
  authorPrincipalId: SilanPrincipalId,
  revision: SilanRevision,
  text: SilanMemoryText,
  kind: SilanMemoryKind,
  origin: SilanMemoryOrigin,
  status: Schema.Literals(["active", "candidate", "paused", "superseded"]),
  source: Schema.NullOr(SilanExperienceRef),
  reference: Schema.NullOr(SilanMemoryReference),
  supersededBy: Schema.NullOr(SilanMemoryId),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanMemory = typeof SilanMemory.Type;

const SilanMatterFields = {
  title: SilanConversationTitle,
  summary: SilanMemoryText,
  openQuestion: Schema.NullOr(SilanMemoryText),
};
export const SilanMatter = Schema.Struct({
  id: SilanMatterId,
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  authorPrincipalId: SilanPrincipalId,
  conversationId: Schema.NullOr(SilanConversationId),
  revision: SilanRevision,
  ...SilanMatterFields,
  origin: SilanMemoryOrigin,
  status: Schema.Literals(["candidate", "active", "paused", "completed", "abandoned"]),
  adopted: Schema.optionalKey(Schema.Boolean),
  source: SilanExperienceRef,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanMatter = typeof SilanMatter.Type;

export const SilanBotCategoryId = SilanId.pipe(Schema.brand("SilanBotCategoryId"));
export type SilanBotCategoryId = typeof SilanBotCategoryId.Type;
export const SilanBotGroupId = SilanId.pipe(Schema.brand("SilanBotGroupId"));
export type SilanBotGroupId = typeof SilanBotGroupId.Type;
export const SilanBotDecisionId = SilanId.pipe(Schema.brand("SilanBotDecisionId"));
export type SilanBotDecisionId = typeof SilanBotDecisionId.Type;

export const SilanBotActivityState = Schema.Literals([
  "idle",
  "thinking",
  "working",
  "needsYou",
  "failed",
]);
export type SilanBotActivityState = typeof SilanBotActivityState.Type;

export const SilanBotDecisionKind = Schema.Literals([
  "command",
  "fileChange",
  "clarification",
  "boundary",
  "delegation",
]);
export type SilanBotDecisionKind = typeof SilanBotDecisionKind.Type;

export const SilanBotDecisionVerdict = Schema.Literals([
  "pendingUser",
  "silanApproved",
  "silanDenied",
  "userApproved",
  "userDenied",
  "undone",
]);
export type SilanBotDecisionVerdict = typeof SilanBotDecisionVerdict.Type;

export const SilanBotDecision = Schema.Struct({
  id: SilanBotDecisionId,
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  botId: SilanBotId,
  projectId: Schema.NullOr(ProjectId),
  threadId: ThreadId,
  workId: Schema.NullOr(SilanWorkId),
  runtimeRequestId: Schema.NullOr(RuntimeRequestId),
  kind: SilanBotDecisionKind,
  prompt: TrimmedNonEmptyString.check(wellFormedUnicode, Schema.isMaxLength(1_000)),
  verdict: SilanBotDecisionVerdict,
  reason: Schema.NullOr(TrimmedNonEmptyString.check(wellFormedUnicode, Schema.isMaxLength(240))),
  canUndo: Schema.Boolean,
  createdAt: IsoDateTime,
  decidedAt: Schema.NullOr(IsoDateTime),
});
export type SilanBotDecision = typeof SilanBotDecision.Type;

export const SilanBotLiveActivity = Schema.Struct({
  state: SilanBotActivityState,
  projectId: Schema.optionalKey(ProjectId),
  projectTitle: Schema.optionalKey(
    TrimmedNonEmptyString.check(wellFormedUnicode, Schema.isMaxLength(256)),
  ),
  threadId: Schema.optionalKey(ThreadId),
  workId: Schema.optionalKey(SilanWorkId),
  headline: Schema.optionalKey(
    TrimmedNonEmptyString.check(wellFormedUnicode, Schema.isMaxLength(240)),
  ),
  startedAt: Schema.optionalKey(IsoDateTime),
  pendingDecisionId: Schema.optionalKey(SilanBotDecisionId),
});
export type SilanBotLiveActivity = typeof SilanBotLiveActivity.Type;

export const SilanBotTemplateId = boundedBotText(64).pipe(Schema.brand("SilanBotTemplateId"));
export type SilanBotTemplateId = typeof SilanBotTemplateId.Type;

export const SilanBotTenancy = Schema.Literals(["permanent", "temporary"]);
export type SilanBotTenancy = typeof SilanBotTenancy.Type;

export const SilanBotAvatar = Schema.Struct({
  seed: boundedBotText(64),
  variant: Schema.optionalKey(boundedBotText(32)),
});
export type SilanBotAvatar = typeof SilanBotAvatar.Type;

export const SilanModelBotRunner = Schema.Struct({
  kind: Schema.Literal("silanModel"),
  model: Schema.optionalKey(boundedBotText(256)),
  reasoningEffort: Schema.optionalKey(Schema.NullOr(SilanReasoningEffort)),
});
export type SilanModelBotRunner = typeof SilanModelBotRunner.Type;

export const SilanCodingCliBotRunner = Schema.Struct({
  options: Schema.optionalKey(
    ProviderOptionSelections.check(
      Schema.makeFilter((options) => new Set(options.map(({ id }) => id)).size === options.length),
    ),
  ),
  kind: Schema.Literal("codingCli").pipe(
    Schema.withDecodingDefault(Effect.succeed("codingCli" as const)),
  ),
  instanceId: ProviderInstanceId,
  model: boundedBotText(256),
});
export type SilanCodingCliBotRunner = typeof SilanCodingCliBotRunner.Type;

export const SilanBotRunner = Schema.Union([SilanModelBotRunner, SilanCodingCliBotRunner]);
export type SilanBotRunner = typeof SilanBotRunner.Type;

export function silanBotRunnerInstanceId(
  runner: SilanBotRunner | null | undefined,
): ProviderInstanceId | undefined {
  return runner?.kind === "codingCli" ? runner.instanceId : undefined;
}

export function silanBotRunnerEqual(
  left: SilanBotRunner | null | undefined,
  right: SilanBotRunner | null | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.kind !== right.kind) return false;
  if (left.kind === "silanModel" && right.kind === "silanModel") {
    return (
      (left.model ?? undefined) === (right.model ?? undefined) &&
      (left.reasoningEffort ?? undefined) === (right.reasoningEffort ?? undefined)
    );
  }
  if (left.kind === "codingCli" && right.kind === "codingCli") {
    return (
      left.instanceId === right.instanceId &&
      left.model === right.model &&
      (left.options?.length ?? 0) === (right.options?.length ?? 0) &&
      (left.options ?? []).every((option) =>
        right.options?.some((entry) => entry.id === option.id && entry.value === option.value),
      )
    );
  }
  return false;
}

export const SilanBotProjectRole = Schema.Literals(["lead", "member", "reviewer"]);
export type SilanBotProjectRole = typeof SilanBotProjectRole.Type;

export const SilanBotAccessLevel = Schema.Literals(["readOnly", "workspaceWrite", "full"]);
export type SilanBotAccessLevel = typeof SilanBotAccessLevel.Type;

export const SilanBotSuggestedMembership = Schema.Struct({
  projectId: ProjectId,
  role: SilanBotProjectRole,
  access: SilanBotAccessLevel,
  maxHelpers: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 8 })),
});
export type SilanBotSuggestedMembership = typeof SilanBotSuggestedMembership.Type;

export const SilanBotSuggestedSpaceMembership = Schema.Struct({
  spaceId: SilanSpaceId,
  role: SilanBotProjectRole,
  access: SilanBotAccessLevel,
  maxHelpers: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 8 })),
});
export type SilanBotSuggestedSpaceMembership = typeof SilanBotSuggestedSpaceMembership.Type;

export const SilanBotProposalDraft = Schema.Struct({
  botId: SilanBotId,
  revision: SilanRevision,
  name: boundedBotText(80),
  avatar: SilanBotAvatar,
  summary: boundedBotText(240),
  instructions: Schema.String.check(wellFormedUnicode, Schema.isMaxLength(8_000)),
  rationale: boundedBotText(400),
  tenancy: SilanBotTenancy,
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  templateId: Schema.optionalKey(Schema.NullOr(SilanBotTemplateId)),
  defaultRunner: SilanBotRunner,
  suggestedMemberships: Schema.Array(SilanBotSuggestedMembership).check(Schema.isMaxLength(16)),
  suggestedSpaceMemberships: Schema.optionalKey(
    Schema.Array(SilanBotSuggestedSpaceMembership).check(Schema.isMaxLength(16)),
  ),
});
export type SilanBotProposalDraft = typeof SilanBotProposalDraft.Type;

export const SilanCodingProviderInstallMethod = Schema.Literals([
  "managed",
  "terminal",
  "settingsOnly",
]);
export type SilanCodingProviderInstallMethod = typeof SilanCodingProviderInstallMethod.Type;

export const SilanCodingProviderSetupOption = Schema.Struct({
  instanceId: ProviderInstanceId,
  driver: boundedBotText(64),
  displayName: boundedBotText(80),
  installed: Schema.Boolean,
  authenticated: Schema.Boolean,
  installMethod: SilanCodingProviderInstallMethod,
  terminalCommand: Schema.optionalKey(Schema.NullOr(boundedBotText(512))),
  settingsPath: boundedBotText(256),
  settingsSearch: Schema.optionalKey(
    Schema.Struct({
      environmentId: Schema.optionalKey(EnvironmentId),
      instanceId: Schema.optionalKey(ProviderInstanceId),
    }),
  ),
});
export type SilanCodingProviderSetupOption = typeof SilanCodingProviderSetupOption.Type;

export const SilanCodingProviderSetupCard = Schema.Struct({
  reason: Schema.Literal("needsCodingProvider"),
  environmentId: EnvironmentId,
  platformOs: Schema.Literals(["darwin", "linux", "windows", "unknown"]),
  requestedBotName: Schema.optionalKey(boundedBotText(80)),
  requestedTemplateId: Schema.optionalKey(SilanBotTemplateId),
  settingsPath: boundedBotText(256),
  options: Schema.Array(SilanCodingProviderSetupOption).check(Schema.isMaxLength(16)),
});
export type SilanCodingProviderSetupCard = typeof SilanCodingProviderSetupCard.Type;
