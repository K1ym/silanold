import * as Schema from "effect/Schema";
import { EnvironmentId, IsoDateTime, ProjectId, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { SilanWorkId } from "./delegation.ts";
import {
  SilanBotGroupId,
  SilanBotId,
  SilanConversationId,
  SilanLifecycle,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  isWellFormedUnicode,
} from "./domain.ts";

export const wellFormed = Schema.makeFilter<string>(
  (value) => isWellFormedUnicode(value) || "Expected well-formed Unicode",
);

export const boundedTrimmed = (max: number) =>
  TrimmedNonEmptyString.check(wellFormed, Schema.isMaxLength(max));

export const SilanProjectLead = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("silan") }),
  Schema.Struct({ kind: Schema.Literal("bot"), botId: SilanBotId }),
]);
export type SilanProjectLead = typeof SilanProjectLead.Type;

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
