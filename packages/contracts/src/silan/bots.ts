import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../baseSchemas.ts";
import {
  SILAN_MAX_CREDENTIAL_BINDINGS,
  SilanCredentialApprovalDisclosure,
  SilanCredentialBindings,
  SilanCredentialLaunchApproval,
} from "./credentialSchemas.ts";
import { SilanWorkActions, SilanWorkId } from "./delegation.ts";
import {
  SilanActorBot,
  SilanBotAccessLevel,
  SilanBotActivityState,
  SilanBotAvatar,
  SilanBotCategoryId,
  SilanBotDecision,
  SilanBotDecisionId,
  SilanBotDecisionKind,
  SilanBotDecisionVerdict,
  SilanBotGroupId,
  SilanBotId,
  SilanBotLiveActivity,
  SilanBotProjectRole,
  SilanBotProposalDraft,
  SilanBotRunner,
  SilanBotSuggestedMembership,
  SilanBotSuggestedSpaceMembership,
  SilanBotTemplateId,
  SilanBotTenancy,
  SilanCodingCliBotRunner,
  SilanCodingProviderInstallMethod,
  SilanCodingProviderSetupCard,
  SilanCodingProviderSetupOption,
  SilanConversationId,
  SilanLifecycle,
  SilanModelBotRunner,
  SilanNoteChange,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
  SilanSpaceMountId,
  SilanWorkObjectId,
  isWellFormedUnicode,
  silanBotRunnerEqual,
  silanBotRunnerInstanceId,
} from "./domain.ts";
import {
  SilanAccessDeniedError,
  SilanCommandConflictError,
  SilanCommandId,
  SilanReceipt,
  SilanRevisionConflictError,
} from "./protocol.ts";

export {
  SilanActorBot,
  SilanBotAccessLevel,
  SilanBotActivityState,
  SilanBotAvatar,
  SilanBotCategoryId,
  SilanBotDecision,
  SilanBotDecisionId,
  SilanBotDecisionKind,
  SilanBotDecisionVerdict,
  SilanBotGroupId,
  SilanBotId,
  SilanBotLiveActivity,
  SilanBotProjectRole,
  SilanBotProposalDraft,
  SilanBotRunner,
  SilanBotSuggestedMembership,
  SilanBotSuggestedSpaceMembership,
  SilanBotTemplateId,
  SilanBotTenancy,
  SilanCodingCliBotRunner,
  SilanCodingProviderInstallMethod,
  SilanCodingProviderSetupCard,
  SilanCodingProviderSetupOption,
  SilanModelBotRunner,
  silanBotRunnerEqual,
  silanBotRunnerInstanceId,
};

const wellFormed = Schema.makeFilter<string>(
  (value) => isWellFormedUnicode(value) || "Expected well-formed Unicode",
);

const boundedTrimmed = (max: number) =>
  TrimmedNonEmptyString.check(wellFormed, Schema.isMaxLength(max));

const SILAN_BOT_MAX_HELPERS = 8;
export const SILAN_BOT_MAX_DELEGATION_DEPTH = 2;
export const SILAN_BOT_DEFAULT_MAX_FAILURES = 3;

export const SilanBotLifecycle = Schema.Literals(["proposed", "active", "paused", "archived"]);
export type SilanBotLifecycle = typeof SilanBotLifecycle.Type;

export const SilanBotSource = Schema.Literals(["ownerCreated", "silanRecruited", "external"]);
export type SilanBotSource = typeof SilanBotSource.Type;

export const SilanBotHoldReason = Schema.Literals([
  "manual",
  "consecutiveFailures",
  "budgetExceeded",
  "boundaryViolation",
]);
export type SilanBotHoldReason = typeof SilanBotHoldReason.Type;

export const SilanBotHold = Schema.Struct({
  reason: SilanBotHoldReason,
  at: IsoDateTime,
  detail: Schema.optionalKey(boundedTrimmed(240)),
  workId: Schema.optionalKey(SilanWorkId),
  threadId: Schema.optionalKey(ThreadId),
});
export type SilanBotHold = typeof SilanBotHold.Type;

const SILAN_BOT_ROLE_AVATAR_IDS = ["eng", "qa", "res", "sec", "des", "doc", "ops", "tr"] as const;
export type SilanBotRoleAvatarId = (typeof SILAN_BOT_ROLE_AVATAR_IDS)[number];

export const SILAN_BOT_POOL_AVATAR_IDS = [
  "pool-01",
  "pool-02",
  "pool-03",
  "pool-04",
  "pool-05",
  "pool-06",
  "pool-07",
  "pool-08",
  "pool-09",
  "pool-10",
  "pool-11",
  "pool-12",
  "pool-13",
  "pool-14",
  "pool-15",
  "pool-16",
] as const;

export const SILAN_BOT_AVATAR_IDS = [
  ...SILAN_BOT_ROLE_AVATAR_IDS,
  ...SILAN_BOT_POOL_AVATAR_IDS,
] as const;
export type SilanBotAvatarId = (typeof SILAN_BOT_AVATAR_IDS)[number];

export const SilanBotTemplateCategory = Schema.Literals([
  "engineeringAndProduct",
  "contentAndDesign",
  "dailyCollaboration",
]);
export type SilanBotTemplateCategory = typeof SilanBotTemplateCategory.Type;

export const SilanBotLocalizedText = Schema.Struct({
  en: boundedTrimmed(240),
  zh: boundedTrimmed(240),
});
export type SilanBotLocalizedText = typeof SilanBotLocalizedText.Type;

export const SilanBotLocalizedInstructions = Schema.Struct({
  en: Schema.String.check(wellFormed, Schema.isMaxLength(8_000)),
  zh: Schema.String.check(wellFormed, Schema.isMaxLength(8_000)),
});
export type SilanBotLocalizedInstructions = typeof SilanBotLocalizedInstructions.Type;

export const SilanBotRunnerPreference = Schema.Struct({
  drivers: Schema.Array(boundedTrimmed(64)).check(Schema.isMaxLength(8)),
});
export type SilanBotRunnerPreference = typeof SilanBotRunnerPreference.Type;

export const SilanBotTemplate = Schema.Struct({
  id: SilanBotTemplateId,
  name: SilanBotLocalizedText,
  summary: SilanBotLocalizedText,
  instructions: SilanBotLocalizedInstructions,
  avatarPresetId: boundedTrimmed(64),
  defaultAccess: SilanBotAccessLevel,
  defaultRole: SilanBotProjectRole,
  defaultTenancy: SilanBotTenancy,
  runnerPreference: SilanBotRunnerPreference,
  category: SilanBotTemplateCategory,
});
export type SilanBotTemplate = typeof SilanBotTemplate.Type;

export const SilanListBotTemplatesInput = Schema.Struct({});
export type SilanListBotTemplatesInput = typeof SilanListBotTemplatesInput.Type;

export const SilanListBotTemplatesResult = Schema.Struct({
  templates: Schema.Array(SilanBotTemplate),
});
export type SilanListBotTemplatesResult = typeof SilanListBotTemplatesResult.Type;

export const SilanBotBudgetPolicy = Schema.Struct({
  maxConsecutiveFailures: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 })),
  dailyRunLimit: Schema.optionalKey(PositiveInt),
  dailyCostUsdLimit: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThan(0))),
});
export type SilanBotBudgetPolicy = typeof SilanBotBudgetPolicy.Type;

export const SilanProjectLead = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("silan") }),
  Schema.Struct({ kind: Schema.Literal("bot"), botId: SilanBotId }),
]);
export type SilanProjectLead = typeof SilanProjectLead.Type;

export const SilanBotAssignAuthority = Schema.Literals(["silanOnly", "projectLead", "spaceLead"]);
export type SilanBotAssignAuthority = typeof SilanBotAssignAuthority.Type;

export const SilanBotProposalMeta = Schema.Struct({
  rationale: boundedTrimmed(400),
  sourceConversationId: Schema.optionalKey(SilanConversationId),
  sourceRunId: Schema.optionalKey(SilanRunId),
  templateId: Schema.optionalKey(Schema.NullOr(SilanBotTemplateId)),
  trialDays: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 }))),
  suggestedMemberships: Schema.Array(SilanBotSuggestedMembership).check(Schema.isMaxLength(16)),
  suggestedSpaceMemberships: Schema.optionalKey(
    Schema.Array(SilanBotSuggestedSpaceMembership).check(Schema.isMaxLength(16)),
  ),
  decidedAt: Schema.optionalKey(IsoDateTime),
  decision: Schema.optionalKey(Schema.Literals(["accepted", "rejected"])),
});
export type SilanBotProposalMeta = typeof SilanBotProposalMeta.Type;

export const SilanBot = Schema.Struct({
  id: SilanBotId,
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  revision: SilanRevision,
  name: boundedTrimmed(80),
  avatar: SilanBotAvatar,
  summary: boundedTrimmed(240),
  instructions: Schema.String.check(wellFormed, Schema.isMaxLength(8_000)),
  source: SilanBotSource,
  tenancy: SilanBotTenancy,
  /** Bound Space for a Space-scoped temporary Bot; null for global permanent Bots. */
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  templateId: Schema.optionalKey(Schema.NullOr(SilanBotTemplateId)),
  originText: Schema.NullOr(boundedTrimmed(160)),
  leaveAt: Schema.NullOr(IsoDateTime),
  lifecycle: SilanBotLifecycle,
  holds: Schema.Array(SilanBotHold).check(Schema.isMaxLength(8)),
  reportsTo: SilanProjectLead,
  defaultRunner: SilanBotRunner,
  /** Bound Silan direct conversation for 1:1 pure-model chat (`kind = 'botDirect'`). */
  directConversationId: Schema.optionalKey(Schema.NullOr(SilanConversationId)),
  budgetPolicy: SilanBotBudgetPolicy,
  skillNoteId: Schema.NullOr(SilanWorkObjectId),
  categoryId: Schema.NullOr(SilanBotCategoryId),
  pinnedAt: Schema.NullOr(IsoDateTime),
  sortOrder: Schema.Finite,
  proposal: Schema.NullOr(SilanBotProposalMeta),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanBot = typeof SilanBot.Type;

export const SilanBotProjectMembership = Schema.Struct({
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  projectId: ProjectId,
  botId: SilanBotId,
  revision: SilanRevision,
  role: SilanBotProjectRole,
  access: SilanBotAccessLevel,
  whoCanAssign: SilanBotAssignAuthority,
  maxHelpers: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: SILAN_BOT_MAX_HELPERS })),
  allowedActions: SilanWorkActions,
  grantedBy: Schema.Literals(["user", "silan"]),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanBotProjectMembership = typeof SilanBotProjectMembership.Type;

export const SilanProjectGovernance = Schema.Struct({
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  projectId: ProjectId,
  revision: SilanRevision,
  lead: SilanProjectLead,
  rulesNoteId: Schema.NullOr(SilanWorkObjectId),
  updatedAt: IsoDateTime,
});
export type SilanProjectGovernance = typeof SilanProjectGovernance.Type;

export const SilanProjectGovernanceSummary = Schema.Struct({
  ...SilanProjectGovernance.fields,
  memberships: Schema.Array(SilanBotProjectMembership),
});
export type SilanProjectGovernanceSummary = typeof SilanProjectGovernanceSummary.Type;

export const SilanBotSpaceMembership = Schema.Struct({
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  spaceId: SilanSpaceId,
  botId: SilanBotId,
  revision: SilanRevision,
  role: SilanBotProjectRole,
  access: SilanBotAccessLevel,
  whoCanAssign: SilanBotAssignAuthority,
  maxHelpers: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: SILAN_BOT_MAX_HELPERS })),
  allowedActions: SilanWorkActions,
  grantedBy: Schema.Literals(["user", "silan"]),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanBotSpaceMembership = typeof SilanBotSpaceMembership.Type;

export const SilanSpaceGovernance = Schema.Struct({
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  spaceId: SilanSpaceId,
  revision: SilanRevision,
  lead: SilanProjectLead,
  rulesNoteId: Schema.NullOr(SilanWorkObjectId),
  updatedAt: IsoDateTime,
});
export type SilanSpaceGovernance = typeof SilanSpaceGovernance.Type;

export const SilanSpaceGovernanceSummary = Schema.Struct({
  ...SilanSpaceGovernance.fields,
  memberships: Schema.Array(SilanBotSpaceMembership),
});
export type SilanSpaceGovernanceSummary = typeof SilanSpaceGovernanceSummary.Type;

export const SilanBotCategory = Schema.Struct({
  id: SilanBotCategoryId,
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  revision: SilanRevision,
  name: boundedTrimmed(64),
  sortOrder: Schema.Finite,
  collapsed: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanBotCategory = typeof SilanBotCategory.Type;

export const SilanBotGroupMember = Schema.Struct({
  botId: SilanBotId,
  role: Schema.Literals(["helper", "reviewer"]),
});
export type SilanBotGroupMember = typeof SilanBotGroupMember.Type;

export const SilanBlindReviewId = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
).pipe(Schema.brand("SilanBlindReviewId"));
export type SilanBlindReviewId = typeof SilanBlindReviewId.Type;

export const SilanBlindReviewStatus = Schema.Literals([
  "round1_sealed",
  "round2_critique",
  "synthesizing",
  "concluded",
  "cancelled",
]);
export type SilanBlindReviewStatus = typeof SilanBlindReviewStatus.Type;

export const SilanBlindReviewSubject = Schema.Struct({
  summary: boundedTrimmed(4_000),
  workId: Schema.optionalKey(SilanWorkId),
  headCommit: Schema.optionalKey(boundedTrimmed(128)),
});
export type SilanBlindReviewSubject = typeof SilanBlindReviewSubject.Type;

export const SilanBlindReviewSeatStatus = Schema.Literals([
  "pending",
  "running",
  "submitted",
  "abstained",
]);
export type SilanBlindReviewSeatStatus = typeof SilanBlindReviewSeatStatus.Type;

export const SilanBlindReviewRound1Entry = Schema.Struct({
  botId: SilanBotId,
  status: SilanBlindReviewSeatStatus,
  sealed: Schema.Boolean,
  content: Schema.optionalKey(Schema.String.check(wellFormed, Schema.isMaxLength(16_000))),
  submittedAt: Schema.optionalKey(IsoDateTime),
  abstainReason: Schema.optionalKey(boundedTrimmed(240)),
});
export type SilanBlindReviewRound1Entry = typeof SilanBlindReviewRound1Entry.Type;

export const SilanBlindReviewRound2Entry = Schema.Struct({
  botId: SilanBotId,
  status: SilanBlindReviewSeatStatus,
  critique: Schema.optionalKey(Schema.String.check(wellFormed, Schema.isMaxLength(16_000))),
  submittedAt: Schema.optionalKey(IsoDateTime),
  abstainReason: Schema.optionalKey(boundedTrimmed(240)),
});
export type SilanBlindReviewRound2Entry = typeof SilanBlindReviewRound2Entry.Type;

export const SilanBlindReviewOwnerDecisionOption = Schema.Struct({
  id: boundedTrimmed(64),
  label: boundedTrimmed(160),
  rationale: Schema.optionalKey(boundedTrimmed(600)),
});
export type SilanBlindReviewOwnerDecisionOption = typeof SilanBlindReviewOwnerDecisionOption.Type;

export const SilanBlindReviewOwnerDecision = Schema.Struct({
  summary: boundedTrimmed(1_000),
  options: Schema.Array(SilanBlindReviewOwnerDecisionOption).check(
    Schema.isMinLength(2),
    Schema.isMaxLength(6),
  ),
  chosenOptionId: Schema.optionalKey(boundedTrimmed(64)),
  decidedAt: Schema.optionalKey(IsoDateTime),
});
export type SilanBlindReviewOwnerDecision = typeof SilanBlindReviewOwnerDecision.Type;

export const SilanBlindReviewSynthesis = Schema.Struct({
  summary: boundedTrimmed(4_000),
  consensusItems: Schema.Array(boundedTrimmed(600)).check(Schema.isMaxLength(20)),
  resolvedItems: Schema.Array(boundedTrimmed(600)).check(Schema.isMaxLength(20)),
  needsOwnerDecision: Schema.optionalKey(SilanBlindReviewOwnerDecision),
  synthesizedAt: IsoDateTime,
});
export type SilanBlindReviewSynthesis = typeof SilanBlindReviewSynthesis.Type;

export const SilanBlindReview = Schema.Struct({
  id: SilanBlindReviewId,
  status: SilanBlindReviewStatus,
  subject: SilanBlindReviewSubject,
  moderator: SilanProjectLead,
  seatBotIds: Schema.Array(SilanBotId).check(Schema.isMinLength(2), Schema.isMaxLength(5)),
  round1: Schema.Array(SilanBlindReviewRound1Entry).check(Schema.isMaxLength(5)),
  unsealedAt: Schema.optionalKey(IsoDateTime),
  round2: Schema.Array(SilanBlindReviewRound2Entry).check(Schema.isMaxLength(5)),
  synthesis: Schema.optionalKey(SilanBlindReviewSynthesis),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  concludedAt: Schema.optionalKey(IsoDateTime),
});
export type SilanBlindReview = typeof SilanBlindReview.Type;

export const SilanBotGroup = Schema.Struct({
  id: SilanBotGroupId,
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  revision: SilanRevision,
  title: boundedTrimmed(160),
  goal: Schema.NullOr(boundedTrimmed(1_000)),
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  projectId: Schema.NullOr(ProjectId),
  conversationId: Schema.NullOr(SilanConversationId),
  lead: SilanProjectLead,
  members: Schema.Array(SilanBotGroupMember).check(Schema.isMinLength(1), Schema.isMaxLength(12)),
  lifecycle: SilanLifecycle,
  activeBlindReview: Schema.optionalKey(Schema.NullOr(SilanBlindReview)),
  blindReviews: Schema.optionalKey(Schema.Array(SilanBlindReview).check(Schema.isMaxLength(16))),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanBotGroup = typeof SilanBotGroup.Type;

export const SilanBotThreadRole = Schema.Literals(["lead", "helper", "reviewer"]);
export type SilanBotThreadRole = typeof SilanBotThreadRole.Type;

export const SilanBotThreadAssignment = Schema.Struct({
  threadId: ThreadId,
  botId: SilanBotId,
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  mountId: Schema.optionalKey(Schema.NullOr(SilanSpaceMountId)),
  projectId: Schema.NullOr(ProjectId),
  runner: Schema.optionalKey(SilanBotRunner),
  roleInTask: SilanBotThreadRole,
  parentThreadId: Schema.NullOr(ThreadId),
  delegationDepth: NonNegativeInt,
  effectiveAccess: SilanBotAccessLevel,
  workId: Schema.NullOr(SilanWorkId),
  groupId: Schema.NullOr(SilanBotGroupId),
  conversationId: Schema.NullOr(SilanConversationId),
  headline: Schema.NullOr(boundedTrimmed(240)),
  credentialBindings: Schema.optionalKey(SilanCredentialBindings),
  credentialDisclosures: Schema.optionalKey(
    Schema.Array(SilanCredentialApprovalDisclosure).check(
      Schema.isMaxLength(SILAN_MAX_CREDENTIAL_BINDINGS),
    ),
  ),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanBotThreadAssignment = typeof SilanBotThreadAssignment.Type;

export const SilanBotRunnerScope = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("conversation"),
    conversationId: SilanConversationId,
  }),
  Schema.Struct({
    kind: Schema.Literal("group"),
    groupId: SilanBotGroupId,
  }),
]);
export type SilanBotRunnerScope = typeof SilanBotRunnerScope.Type;

export const SilanBotRunnerOverride = Schema.Struct({
  scope: SilanBotRunnerScope,
  botId: SilanBotId,
  runner: SilanBotRunner,
  updatedAt: IsoDateTime,
});
export type SilanBotRunnerOverride = typeof SilanBotRunnerOverride.Type;

export const SilanBotRosterEntry = Schema.Struct({
  ...SilanBot.fields,
  activity: SilanBotLiveActivity,
  memberships: Schema.Array(SilanBotProjectMembership),
  spaceMemberships: Schema.optionalKey(Schema.Array(SilanBotSpaceMembership)),
});
export type SilanBotRosterEntry = typeof SilanBotRosterEntry.Type;

export const SilanGetBotRosterInput = Schema.Struct({
  includeArchived: Schema.optionalKey(Schema.Boolean),
});
export type SilanGetBotRosterInput = typeof SilanGetBotRosterInput.Type;

export const SilanGetBotRosterResult = Schema.Struct({
  bots: Schema.Array(SilanBotRosterEntry),
  categories: Schema.Array(SilanBotCategory),
  groups: Schema.Array(SilanBotGroup),
  projectGovernance: Schema.Array(SilanProjectGovernanceSummary),
  spaceGovernance: Schema.optionalKey(Schema.Array(SilanSpaceGovernanceSummary)),
  threadAssignments: Schema.Array(SilanBotThreadAssignment),
  runnerOverrides: Schema.optionalKey(Schema.Array(SilanBotRunnerOverride)),
  pendingDecisions: Schema.Array(SilanBotDecision),
  sequence: NonNegativeInt,
});
export type SilanGetBotRosterResult = typeof SilanGetBotRosterResult.Type;

const botProfileInputFields = {
  name: boundedTrimmed(80),
  avatar: Schema.optionalKey(SilanBotAvatar),
  summary: boundedTrimmed(240),
  instructions: Schema.optionalKey(Schema.String.check(wellFormed, Schema.isMaxLength(8_000))),
  defaultRunner: SilanBotRunner,
  budgetPolicy: Schema.optionalKey(SilanBotBudgetPolicy),
  reportsTo: Schema.optionalKey(SilanProjectLead),
  categoryId: Schema.optionalKey(Schema.NullOr(SilanBotCategoryId)),
  createSkillNote: Schema.optionalKey(Schema.Boolean),
  skillNoteId: Schema.optionalKey(Schema.NullOr(SilanWorkObjectId)),
};

export const SilanBotMembershipPatch = Schema.Struct({
  projectId: ProjectId,
  role: SilanBotProjectRole,
  access: Schema.optionalKey(SilanBotAccessLevel),
  whoCanAssign: Schema.optionalKey(SilanBotAssignAuthority),
  maxHelpers: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: SILAN_BOT_MAX_HELPERS })),
  ),
  allowedActions: Schema.optionalKey(SilanWorkActions),
});
export type SilanBotMembershipPatch = typeof SilanBotMembershipPatch.Type;

export const SilanBotSpaceMembershipPatch = Schema.Struct({
  spaceId: SilanSpaceId,
  role: SilanBotProjectRole,
  access: Schema.optionalKey(SilanBotAccessLevel),
  whoCanAssign: Schema.optionalKey(SilanBotAssignAuthority),
  maxHelpers: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: SILAN_BOT_MAX_HELPERS })),
  ),
  allowedActions: Schema.optionalKey(SilanWorkActions),
});
export type SilanBotSpaceMembershipPatch = typeof SilanBotSpaceMembershipPatch.Type;

const botTarget = {
  botId: SilanBotId,
  expectedRevision: SilanRevision,
};

export const SilanBotChange = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("create"),
    botId: Schema.optionalKey(SilanBotId),
    ...botProfileInputFields,
    defaultRunner: Schema.optionalKey(SilanBotRunner),
    templateId: Schema.optionalKey(Schema.NullOr(SilanBotTemplateId)),
    tenancy: Schema.optionalKey(SilanBotTenancy),
    spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
    originText: Schema.optionalKey(Schema.NullOr(boundedTrimmed(160))),
    memberships: Schema.optionalKey(
      Schema.Array(SilanBotMembershipPatch).check(Schema.isMaxLength(16)),
    ),
    spaceMemberships: Schema.optionalKey(
      Schema.Array(SilanBotSpaceMembershipPatch).check(Schema.isMaxLength(16)),
    ),
  }),
  Schema.Struct({
    action: Schema.Literal("propose"),
    botId: Schema.optionalKey(SilanBotId),
    ...botProfileInputFields,
    templateId: Schema.optionalKey(Schema.NullOr(SilanBotTemplateId)),
    tenancy: Schema.optionalKey(SilanBotTenancy),
    spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
    originText: Schema.optionalKey(Schema.NullOr(boundedTrimmed(160))),
    proposal: SilanBotProposalMeta,
  }),
  Schema.Struct({
    action: Schema.Literal("acceptProposal"),
    ...botTarget,
    name: Schema.optionalKey(boundedTrimmed(80)),
    avatar: Schema.optionalKey(SilanBotAvatar),
    summary: Schema.optionalKey(boundedTrimmed(240)),
    instructions: Schema.optionalKey(Schema.String.check(wellFormed, Schema.isMaxLength(8_000))),
    defaultRunner: Schema.optionalKey(SilanBotRunner),
    tenancy: Schema.optionalKey(SilanBotTenancy),
    spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
    categoryId: Schema.optionalKey(Schema.NullOr(SilanBotCategoryId)),
    memberships: Schema.optionalKey(
      Schema.Array(SilanBotMembershipPatch).check(Schema.isMaxLength(16)),
    ),
    spaceMemberships: Schema.optionalKey(
      Schema.Array(SilanBotSpaceMembershipPatch).check(Schema.isMaxLength(16)),
    ),
  }),
  Schema.Struct({
    action: Schema.Literal("rejectProposal"),
    ...botTarget,
  }),
  Schema.Struct({
    action: Schema.Literal("update"),
    ...botTarget,
    name: Schema.optionalKey(boundedTrimmed(80)),
    avatar: Schema.optionalKey(SilanBotAvatar),
    summary: Schema.optionalKey(boundedTrimmed(240)),
    instructions: Schema.optionalKey(Schema.String.check(wellFormed, Schema.isMaxLength(8_000))),
    defaultRunner: Schema.optionalKey(SilanBotRunner),
    budgetPolicy: Schema.optionalKey(SilanBotBudgetPolicy),
    reportsTo: Schema.optionalKey(SilanProjectLead),
    skillNoteId: Schema.optionalKey(Schema.NullOr(SilanWorkObjectId)),
    ensureSkillNote: Schema.optionalKey(Schema.Boolean),
    pinned: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    action: Schema.Literal("keepTemporary"),
    ...botTarget,
    name: Schema.optionalKey(boundedTrimmed(80)),
    summary: Schema.optionalKey(boundedTrimmed(240)),
    categoryId: Schema.optionalKey(Schema.NullOr(SilanBotCategoryId)),
  }),
  Schema.Struct({
    action: Schema.Literal("pause"),
    ...botTarget,
    detail: Schema.optionalKey(boundedTrimmed(240)),
  }),
  Schema.Struct({
    action: Schema.Literal("resume"),
    ...botTarget,
  }),
  Schema.Struct({
    action: Schema.Literal("archive"),
    ...botTarget,
  }),
  Schema.Struct({
    action: Schema.Literal("unarchive"),
    ...botTarget,
  }),
  Schema.Struct({
    action: Schema.Literal("reorder"),
    ...botTarget,
    categoryId: Schema.NullOr(SilanBotCategoryId),
    sortOrder: Schema.Finite,
    pinned: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    action: Schema.Literal("ensureDirectConversation"),
    ...botTarget,
  }),
]);
export type SilanBotChange = typeof SilanBotChange.Type;

export const SilanMutateBotInput = Schema.Struct({
  commandId: SilanCommandId,
  change: SilanBotChange,
});
export type SilanMutateBotInput = typeof SilanMutateBotInput.Type;

export const SilanMutateBotResult = Schema.Struct({
  bot: SilanBot,
  memberships: Schema.Array(SilanBotProjectMembership),
  spaceMemberships: Schema.optionalKey(Schema.Array(SilanBotSpaceMembership)),
  createdSkillNoteId: Schema.optionalKey(SilanWorkObjectId),
  receipt: SilanReceipt,
});
export type SilanMutateBotResult = typeof SilanMutateBotResult.Type;

export const SilanCreateBotFromTemplateInput = Schema.Struct({
  commandId: SilanCommandId,
  templateId: SilanBotTemplateId,
  botId: Schema.optionalKey(SilanBotId),
  locale: Schema.optionalKey(Schema.Literals(["en", "zh"])),
  name: Schema.optionalKey(boundedTrimmed(80)),
  avatar: Schema.optionalKey(SilanBotAvatar),
  summary: Schema.optionalKey(boundedTrimmed(240)),
  instructions: Schema.optionalKey(Schema.String.check(wellFormed, Schema.isMaxLength(8_000))),
  defaultRunner: Schema.optionalKey(SilanBotRunner),
  tenancy: Schema.optionalKey(SilanBotTenancy),
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  categoryId: Schema.optionalKey(Schema.NullOr(SilanBotCategoryId)),
  createSkillNote: Schema.optionalKey(Schema.Boolean),
  memberships: Schema.optionalKey(
    Schema.Array(SilanBotMembershipPatch).check(Schema.isMaxLength(16)),
  ),
  spaceMemberships: Schema.optionalKey(
    Schema.Array(SilanBotSpaceMembershipPatch).check(Schema.isMaxLength(16)),
  ),
});
export type SilanCreateBotFromTemplateInput = typeof SilanCreateBotFromTemplateInput.Type;

export const SilanCreateBotFromTemplateResult = SilanMutateBotResult;
export type SilanCreateBotFromTemplateResult = SilanMutateBotResult;

export const SilanBotCategoryChange = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("create"),
    categoryId: Schema.optionalKey(SilanBotCategoryId),
    name: boundedTrimmed(64),
    sortOrder: Schema.optionalKey(Schema.Finite),
  }),
  Schema.Struct({
    action: Schema.Literal("rename"),
    categoryId: SilanBotCategoryId,
    expectedRevision: SilanRevision,
    name: boundedTrimmed(64),
  }),
  Schema.Struct({
    action: Schema.Literal("reorder"),
    categoryId: SilanBotCategoryId,
    expectedRevision: SilanRevision,
    sortOrder: Schema.Finite,
  }),
  Schema.Struct({
    action: Schema.Literal("setCollapsed"),
    categoryId: SilanBotCategoryId,
    expectedRevision: SilanRevision,
    collapsed: Schema.Boolean,
  }),
  Schema.Struct({
    action: Schema.Literal("delete"),
    categoryId: SilanBotCategoryId,
    expectedRevision: SilanRevision,
  }),
]);
export type SilanBotCategoryChange = typeof SilanBotCategoryChange.Type;

export const SilanMutateBotCategoryInput = Schema.Struct({
  commandId: SilanCommandId,
  change: SilanBotCategoryChange,
});
export type SilanMutateBotCategoryInput = typeof SilanMutateBotCategoryInput.Type;

export const SilanMutateBotCategoryResult = Schema.Struct({
  categories: Schema.Array(SilanBotCategory),
  receipt: SilanReceipt,
});
export type SilanMutateBotCategoryResult = typeof SilanMutateBotCategoryResult.Type;

export const SilanProjectMembershipMutation = Schema.Union([
  Schema.Struct({
    operation: Schema.Literal("upsert"),
    botId: SilanBotId,
    role: SilanBotProjectRole,
    access: Schema.optionalKey(SilanBotAccessLevel),
    whoCanAssign: Schema.optionalKey(SilanBotAssignAuthority),
    maxHelpers: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: SILAN_BOT_MAX_HELPERS })),
    ),
    allowedActions: Schema.optionalKey(SilanWorkActions),
  }),
  Schema.Struct({
    operation: Schema.Literal("remove"),
    botId: SilanBotId,
  }),
]);
export type SilanProjectMembershipMutation = typeof SilanProjectMembershipMutation.Type;

export const SilanSetProjectGovernanceInput = Schema.Struct({
  commandId: SilanCommandId,
  projectId: ProjectId,
  expectedRevision: Schema.optionalKey(SilanRevision),
  lead: Schema.optionalKey(SilanProjectLead),
  rulesNoteId: Schema.optionalKey(Schema.NullOr(SilanWorkObjectId)),
  ensureRulesNote: Schema.optionalKey(Schema.Boolean),
  memberships: Schema.optionalKey(
    Schema.Array(SilanProjectMembershipMutation).check(Schema.isMaxLength(32)),
  ),
});
export type SilanSetProjectGovernanceInput = typeof SilanSetProjectGovernanceInput.Type;

export const SilanSetProjectGovernanceResult = Schema.Struct({
  governance: SilanProjectGovernanceSummary,
  createdRulesNoteId: Schema.optionalKey(SilanWorkObjectId),
  receipt: SilanReceipt,
});
export type SilanSetProjectGovernanceResult = typeof SilanSetProjectGovernanceResult.Type;

export const SilanSetSpaceGovernanceInput = Schema.Struct({
  commandId: SilanCommandId,
  spaceId: SilanSpaceId,
  expectedRevision: Schema.optionalKey(SilanRevision),
  lead: Schema.optionalKey(SilanProjectLead),
  rulesNoteId: Schema.optionalKey(Schema.NullOr(SilanWorkObjectId)),
  ensureRulesNote: Schema.optionalKey(Schema.Boolean),
  memberships: Schema.optionalKey(
    Schema.Array(SilanProjectMembershipMutation).check(Schema.isMaxLength(32)),
  ),
});
export type SilanSetSpaceGovernanceInput = typeof SilanSetSpaceGovernanceInput.Type;

export const SilanSetSpaceGovernanceResult = Schema.Struct({
  governance: SilanSpaceGovernanceSummary,
  createdRulesNoteId: Schema.optionalKey(SilanWorkObjectId),
  receipt: SilanReceipt,
});
export type SilanSetSpaceGovernanceResult = typeof SilanSetSpaceGovernanceResult.Type;

export const SilanBotGroupChange = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("create"),
    groupId: Schema.optionalKey(SilanBotGroupId),
    title: boundedTrimmed(160),
    goal: Schema.optionalKey(Schema.NullOr(boundedTrimmed(1_000))),
    spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
    projectId: Schema.optionalKey(Schema.NullOr(ProjectId)),
    conversationId: Schema.optionalKey(Schema.NullOr(SilanConversationId)),
    lead: Schema.optionalKey(SilanProjectLead),
    members: Schema.Array(SilanBotGroupMember).check(Schema.isMinLength(1), Schema.isMaxLength(12)),
  }),
  Schema.Struct({
    action: Schema.Literal("update"),
    groupId: SilanBotGroupId,
    expectedRevision: SilanRevision,
    title: Schema.optionalKey(boundedTrimmed(160)),
    goal: Schema.optionalKey(Schema.NullOr(boundedTrimmed(1_000))),
    spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
    conversationId: Schema.optionalKey(SilanConversationId),
    lead: Schema.optionalKey(SilanProjectLead),
    members: Schema.optionalKey(
      Schema.Array(SilanBotGroupMember).check(Schema.isMinLength(1), Schema.isMaxLength(12)),
    ),
  }),
  Schema.Struct({
    action: Schema.Literal("archive"),
    groupId: SilanBotGroupId,
    expectedRevision: SilanRevision,
  }),
  Schema.Struct({
    action: Schema.Literal("unarchive"),
    groupId: SilanBotGroupId,
    expectedRevision: SilanRevision,
  }),
  Schema.Struct({
    action: Schema.Literal("startBlindReview"),
    groupId: SilanBotGroupId,
    expectedRevision: SilanRevision,
    reviewId: Schema.optionalKey(SilanBlindReviewId),
    subject: SilanBlindReviewSubject,
    seatBotIds: Schema.optionalKey(
      Schema.Array(SilanBotId).check(Schema.isMinLength(2), Schema.isMaxLength(5)),
    ),
    moderator: Schema.optionalKey(SilanProjectLead),
    autoRun: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    action: Schema.Literal("submitBlindReviewSeat"),
    groupId: SilanBotGroupId,
    expectedRevision: SilanRevision,
    reviewId: SilanBlindReviewId,
    round: Schema.Literals([1, 2]),
    botId: SilanBotId,
    content: Schema.optionalKey(Schema.String.check(wellFormed, Schema.isMaxLength(16_000))),
    abstained: Schema.optionalKey(Schema.Boolean),
    abstainReason: Schema.optionalKey(boundedTrimmed(240)),
  }),
  Schema.Struct({
    action: Schema.Literal("decideBlindReviewOwnerChoice"),
    groupId: SilanBotGroupId,
    expectedRevision: SilanRevision,
    reviewId: SilanBlindReviewId,
    optionId: boundedTrimmed(64),
  }),
  Schema.Struct({
    action: Schema.Literal("cancelBlindReview"),
    groupId: SilanBotGroupId,
    expectedRevision: SilanRevision,
    reviewId: SilanBlindReviewId,
  }),
]);
export type SilanBotGroupChange = typeof SilanBotGroupChange.Type;

export const SilanMutateBotGroupInput = Schema.Struct({
  commandId: SilanCommandId,
  change: SilanBotGroupChange,
});
export type SilanMutateBotGroupInput = typeof SilanMutateBotGroupInput.Type;

export const SilanMutateBotGroupResult = Schema.Struct({
  group: SilanBotGroup,
  receipt: SilanReceipt,
});
export type SilanMutateBotGroupResult = typeof SilanMutateBotGroupResult.Type;

export const SilanLaunchBotThreadInput = Schema.Struct({
  commandId: SilanCommandId,
  botId: SilanBotId,
  spaceId: Schema.optionalKey(SilanSpaceId),
  mountId: Schema.optionalKey(SilanSpaceMountId),
  projectId: Schema.optionalKey(ProjectId),
  runner: Schema.optionalKey(SilanBotRunner),
  title: Schema.optionalKey(boundedTrimmed(256)),
  initialMessage: Schema.optionalKey(Schema.String.check(wellFormed, Schema.isMaxLength(32_000))),
  roleInTask: Schema.optionalKey(SilanBotThreadRole),
  parentThreadId: Schema.optionalKey(ThreadId),
  groupId: Schema.optionalKey(SilanBotGroupId),
  conversationId: Schema.optionalKey(SilanConversationId),
  autoJoinRole: Schema.optionalKey(SilanBotProjectRole),
  baseRef: Schema.optionalKey(boundedTrimmed(256)),
  branch: Schema.optionalKey(boundedTrimmed(256)),
  credentialBindings: Schema.optionalKey(SilanCredentialBindings),
  credentialApproval: Schema.optionalKey(SilanCredentialLaunchApproval),
});
export type SilanLaunchBotThreadInput = typeof SilanLaunchBotThreadInput.Type;

export const SilanSetBotRunnerOverrideInput = Schema.Struct({
  commandId: SilanCommandId,
  scope: SilanBotRunnerScope,
  botId: SilanBotId,
  runner: Schema.NullOr(SilanBotRunner),
});
export type SilanSetBotRunnerOverrideInput = typeof SilanSetBotRunnerOverrideInput.Type;

export const SilanSetBotRunnerOverrideResult = Schema.Struct({
  override: Schema.NullOr(SilanBotRunnerOverride),
  effectiveRunner: SilanBotRunner,
  affectedThreadIds: Schema.Array(ThreadId),
  receipt: SilanReceipt,
});
export type SilanSetBotRunnerOverrideResult = typeof SilanSetBotRunnerOverrideResult.Type;

export const SilanLaunchBotThreadResult = Schema.Struct({
  threadId: ThreadId,
  assignment: SilanBotThreadAssignment,
  escalationTarget: SilanProjectLead,
  escalationWarning: Schema.NullOr(boundedTrimmed(240)),
  receipt: SilanReceipt,
});
export type SilanLaunchBotThreadResult = typeof SilanLaunchBotThreadResult.Type;

export const SilanStopBotInput = Schema.Struct({
  commandId: SilanCommandId,
  botId: SilanBotId,
  hold: Schema.optionalKey(Schema.Boolean),
  detail: Schema.optionalKey(boundedTrimmed(240)),
});
export type SilanStopBotInput = typeof SilanStopBotInput.Type;

export const SilanStopBotResult = Schema.Struct({
  bot: SilanBot,
  interruptedThreadIds: Schema.Array(ThreadId),
  receipt: SilanReceipt,
});
export type SilanStopBotResult = typeof SilanStopBotResult.Type;

export const SilanDecideBotRequestInput = Schema.Struct({
  commandId: SilanCommandId,
  decisionId: SilanBotDecisionId,
  decision: Schema.Literals(["approve", "deny", "undo"]),
  reason: Schema.optionalKey(boundedTrimmed(240)),
});
export type SilanDecideBotRequestInput = typeof SilanDecideBotRequestInput.Type;

export const SilanDecideBotRequestResult = Schema.Struct({
  decision: SilanBotDecision,
  receipt: SilanReceipt,
});
export type SilanDecideBotRequestResult = typeof SilanDecideBotRequestResult.Type;

export const SilanAppendBotSkillNoteInput = Schema.Struct({
  commandId: SilanCommandId,
  botId: SilanBotId,
  expectedNoteRevision: SilanRevision,
  markdown: Schema.String.check(wellFormed, Schema.isPattern(/\S/u), Schema.isMaxLength(16_384)),
  sourceThreadId: Schema.optionalKey(ThreadId),
});
export type SilanAppendBotSkillNoteInput = typeof SilanAppendBotSkillNoteInput.Type;

export const SilanAppendBotSkillNoteResult = Schema.Struct({
  noteChange: SilanNoteChange,
  createdBlockIds: Schema.Array(Schema.String),
  receipt: SilanReceipt,
});
export type SilanAppendBotSkillNoteResult = typeof SilanAppendBotSkillNoteResult.Type;

export class SilanBotError extends Schema.TaggedError<SilanBotError>()("SilanBotError", {
  reason: Schema.Literals([
    "notFound",
    "templateNotFound",
    "categoryNotFound",
    "groupNotFound",
    "projectNotFound",
    "spaceNotFound",
    "duplicateSpaceMembership",
    "decisionNotFound",
    "noteNotFound",
    "revisionConflict",
    "botNotActive",
    "botPaused",
    "notProjectMember",
    "notSpaceMember",
    "crossSpaceForbidden",
    "mountRequired",
    "ambiguousMount",
    "mountMissing",
    "roleForbidden",
    "delegationDepthExceeded",
    "helperLimitExceeded",
    "invalidOrgChain",
    "invalidTransition",
    "providerUnavailable",
    "credentialNotApproved",
    "credentialDenied",
    "credentialRevoked",
    "credentialUnsupported",
    "launchFailed",
    "cannotUndo",
    "failed",
  ]),
}) {
  override get message(): string {
    switch (this.reason) {
      case "templateNotFound":
        return "The selected Bot template could not be found.";
      case "duplicateSpaceMembership":
        return "A Bot cannot hold duplicate memberships in the same Space.";
      case "botNotActive":
        return "This Bot is not active and cannot accept work.";
      case "botPaused":
        return "This Bot is paused by a governance hold.";
      case "notProjectMember":
        return "This Bot does not hold membership in the target project.";
      case "notSpaceMember":
        return "This Bot does not hold membership in the target Space.";
      case "crossSpaceForbidden":
        return "This Bot or mount cannot be accessed across Spaces.";
      case "mountRequired":
        return "This Space has no mounted repository yet.";
      case "ambiguousMount":
        return "This Space has multiple mounted repositories; specify mountId.";
      case "mountMissing":
        return "The selected repository mount is missing.";
      case "roleForbidden":
        return "This Bot's role does not permit the requested action.";
      case "delegationDepthExceeded":
        return "The delegation chain reached the maximum helper depth.";
      case "helperLimitExceeded":
        return "This Bot reached its configured helper limit in the project.";
      case "invalidOrgChain":
        return "The reporting hierarchy contains a cycle or invalid target.";
      case "credentialNotApproved":
        return "Binding credentials to a Bot launch requires explicit user approval matching the exact bindings.";
      case "credentialDenied":
        return "One or more bound credentials are not permitted for this Bot launch.";
      case "credentialRevoked":
        return "A bound credential has been revoked and cannot be injected.";
      case "credentialUnsupported":
        return "The selected provider adapter does not support runtime credential injection.";
      default:
        return `Silan Bot operation failed (${this.reason}).`;
    }
  }
}
export const isSilanBotError = Schema.is(SilanBotError);

export const SilanBotRpcError = Schema.Union([
  SilanAccessDeniedError,
  SilanCommandConflictError,
  SilanRevisionConflictError,
  SilanBotError,
]);
export type SilanBotRpcError = typeof SilanBotRpcError.Type;
