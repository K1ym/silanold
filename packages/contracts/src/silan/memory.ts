import * as Schema from "effect/Schema";

import {
  CommandId,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "../baseSchemas.ts";
import {
  SilanBotId,
  SilanConversationId,
  SilanMemoryId,
  SilanNoteBlockId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
  isWellFormedUnicode,
} from "./domain.ts";
import { SilanWorkId } from "./delegation.ts";
import {
  SilanInferenceCategory,
  SilanWorkingRuleKey,
  SilanWorkingRuleValue,
  isWorkingRuleValue,
} from "./inference.ts";

export { SilanMemoryId };

const wellFormedUnicode = Schema.makeFilter<string>(
  (value) => isWellFormedUnicode(value) || "Expected well-formed Unicode",
);

const SilanMemoryRefId = TrimmedNonEmptyString.check(wellFormedUnicode, Schema.isMaxLength(128));

export const SILAN_MEMORY_SUMMARY_MAX_LENGTH = 80;
export const SILAN_MEMORY_BODY_MAX_LENGTH = 2_000;
export const SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH = 1_000;
export const SILAN_MEMORY_TRANSITION_USER_SAID_MAX_LENGTH = 240;
export const SILAN_MEMORY_PINNED_LIMIT = 8;
export const SILAN_MEMORY_GRANT_REASON_MAX_LENGTH = 160;
export const SILAN_WORK_MAX_GRANTED_MEMORIES = 8;

export const SILAN_MEMORY_TAGS_MAX = 6;
const SILAN_MEMORY_TAG_MAX_LENGTH = 48;

export const SilanMemoryScopeKind = Schema.Literals([
  "global",
  "space",
  "conversation",
  "bot",
  "botInSpace",
]);
export type SilanMemoryScopeKind = typeof SilanMemoryScopeKind.Type;

export const SilanMemoryScope = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("global"),
  }),
  Schema.Struct({
    kind: Schema.Literal("space"),
    spaceId: SilanSpaceId,
  }),
  Schema.Struct({
    kind: Schema.Literal("conversation"),
    conversationId: SilanConversationId,
    spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  }),
  Schema.Struct({
    kind: Schema.Literal("bot"),
    botId: SilanBotId,
  }),
  Schema.Struct({
    kind: Schema.Literal("botInSpace"),
    botId: SilanBotId,
    spaceId: SilanSpaceId,
  }),
]);
export type SilanMemoryScope = typeof SilanMemoryScope.Type;

export const SilanMemoryEntryKind = Schema.Literals([
  "fact",
  "preference",
  "workingRule",
  "commemorative",
  "witness",
  "skill",
]);
export type SilanMemoryEntryKind = typeof SilanMemoryEntryKind.Type;

export const SilanMemoryEntryOrigin = Schema.Literals([
  "userStated",
  "silanInferred",
  "thirdPartyClaim",
  "botObserved",
  "consolidated",
]);
export type SilanMemoryEntryOrigin = typeof SilanMemoryEntryOrigin.Type;

export const SilanMemorySensitivity = Schema.Literals(["standard", "sensitive", "commemorative"]);
export type SilanMemorySensitivity = typeof SilanMemorySensitivity.Type;

export const SilanMemoryStatus = Schema.Literals([
  "candidate",
  "active",
  "paused",
  "superseded",
  "retracted",
  "invalidated",
]);
export type SilanMemoryStatus = typeof SilanMemoryStatus.Type;

export const SilanMemoryProvenanceTier = Schema.Literals(["stated", "claimed", "inferred"]);
export type SilanMemoryProvenanceTier = typeof SilanMemoryProvenanceTier.Type;

export const SilanMemoryDependencyRelation = Schema.Literals([
  "derivedFrom",
  "supports",
  "consolidatedFrom",
]);
export type SilanMemoryDependencyRelation = typeof SilanMemoryDependencyRelation.Type;

export const SilanMemoryDependencyEdge = Schema.Struct({
  childId: SilanMemoryId,
  parentId: SilanMemoryId,
  relation: SilanMemoryDependencyRelation,
  createdAt: IsoDateTime,
});
export type SilanMemoryDependencyEdge = typeof SilanMemoryDependencyEdge.Type;

/**
 * The single authority for a memory's provenance tier: derived purely from
 * (origin, authorKind, confirmed) so `tier` can never drift from its sources.
 */
export function deriveSilanMemoryTier(input: {
  readonly origin: SilanMemoryEntryOrigin;
  readonly authorKind: SilanMemoryAuthorKind;
  readonly confirmed: boolean;
}): SilanMemoryProvenanceTier {
  if (input.origin === "userStated" && input.authorKind === "user") return "stated";
  if (input.confirmed) return "claimed";
  return "inferred";
}

export const SilanMemoryContextUse = Schema.Literals(["onRequest", "privateDefault"]);
export type SilanMemoryContextUse = typeof SilanMemoryContextUse.Type;

export const SilanMemoryAuthorKind = Schema.Literals(["user", "silan", "bot", "system"]);
export type SilanMemoryAuthorKind = typeof SilanMemoryAuthorKind.Type;

export const SilanMemoryAuthor = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("user"),
    principalId: SilanPrincipalId,
  }),
  Schema.Struct({
    kind: Schema.Literal("silan"),
  }),
  Schema.Struct({
    kind: Schema.Literal("bot"),
    botId: SilanBotId,
    sourceThreadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  }),
  Schema.Struct({
    kind: Schema.Literal("system"),
  }),
]);
export type SilanMemoryAuthor = typeof SilanMemoryAuthor.Type;

export const SilanMemorySourceKind = Schema.Literals([
  "userMessage",
  "workResult",
  "workVerification",
  "note",
]);
export type SilanMemorySourceKind = typeof SilanMemorySourceKind.Type;

export const SilanMemorySource = Schema.Struct({
  kind: SilanMemorySourceKind,
  id: SilanMemoryRefId,
  revision: SilanRevision,
  blockId: Schema.optionalKey(SilanNoteBlockId),
});
export type SilanMemorySource = typeof SilanMemorySource.Type;

export const SilanMemoryEntryReferenceKind = Schema.Literals(["space", "matter", "object", "note"]);
export type SilanMemoryEntryReferenceKind = typeof SilanMemoryEntryReferenceKind.Type;

export const SilanMemoryEntryReference = Schema.Struct({
  kind: SilanMemoryEntryReferenceKind,
  id: SilanMemoryRefId,
  revision: SilanRevision,
  blockId: Schema.optionalKey(SilanNoteBlockId),
});
export type SilanMemoryEntryReference = typeof SilanMemoryEntryReference.Type;

export const SilanMemorySummary = TrimmedNonEmptyString.check(
  wellFormedUnicode,
  Schema.isMaxLength(SILAN_MEMORY_SUMMARY_MAX_LENGTH),
);
export type SilanMemorySummary = typeof SilanMemorySummary.Type;

export const SilanMemoryBody = TrimmedNonEmptyString.check(
  wellFormedUnicode,
  Schema.isMaxLength(SILAN_MEMORY_BODY_MAX_LENGTH),
);
export type SilanMemoryBody = typeof SilanMemoryBody.Type;

export const SilanMemoryTag = TrimmedNonEmptyString.check(
  wellFormedUnicode,
  Schema.isMaxLength(SILAN_MEMORY_TAG_MAX_LENGTH),
);
export type SilanMemoryTag = typeof SilanMemoryTag.Type;

export const SilanMemoryTags = Schema.Array(SilanMemoryTag).check(
  Schema.isMaxLength(SILAN_MEMORY_TAGS_MAX),
);
export type SilanMemoryTags = typeof SilanMemoryTags.Type;

export const SilanMemoryEvidenceQuote = TrimmedNonEmptyString.check(
  wellFormedUnicode,
  Schema.isMaxLength(SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH),
);
export type SilanMemoryEvidenceQuote = typeof SilanMemoryEvidenceQuote.Type;

export const SilanMemoryTransitionUserSaid = TrimmedNonEmptyString.check(
  wellFormedUnicode,
  Schema.isMaxLength(SILAN_MEMORY_TRANSITION_USER_SAID_MAX_LENGTH),
);
export type SilanMemoryTransitionUserSaid = typeof SilanMemoryTransitionUserSaid.Type;

export const SilanMemoryTransition = Schema.Struct({
  memoryId: SilanMemoryId,
  lineageId: SilanMemoryId,
  fromMemoryId: Schema.NullOr(SilanMemoryId),
  fromSummary: SilanMemorySummary,
  userSaid: Schema.NullOr(SilanMemoryTransitionUserSaid),
  changedAt: IsoDateTime,
});
export type SilanMemoryTransition = typeof SilanMemoryTransition.Type;

export const SilanMemoryEntry = Schema.Struct({
  id: SilanMemoryId,
  lineageId: SilanMemoryId,
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  revision: SilanRevision,
  scope: SilanMemoryScope,
  conversationId: Schema.NullOr(SilanConversationId),
  kind: SilanMemoryEntryKind,
  origin: SilanMemoryEntryOrigin,
  author: SilanMemoryAuthor,
  status: SilanMemoryStatus,
  // Optional for legacy payloads; the store always derives and persists it.
  tier: Schema.optionalKey(SilanMemoryProvenanceTier),
  sensitivity: SilanMemorySensitivity,
  confirmed: Schema.Boolean,
  pinned: Schema.Boolean,
  summary: SilanMemorySummary,
  body: SilanMemoryBody,
  tags: Schema.optionalKey(SilanMemoryTags),
  ruleKey: Schema.optionalKey(SilanWorkingRuleKey),
  ruleValue: Schema.optionalKey(SilanWorkingRuleValue),
  contextUse: Schema.optionalKey(SilanMemoryContextUse),
  inferenceCategory: Schema.optionalKey(SilanInferenceCategory),
  source: Schema.NullOr(SilanMemorySource),
  supportingSources: Schema.optionalKey(Schema.Array(SilanMemorySource)),
  evidenceQuote: Schema.NullOr(SilanMemoryEvidenceQuote),
  reference: Schema.NullOr(SilanMemoryEntryReference),
  validFrom: IsoDateTime,
  validUntil: Schema.NullOr(IsoDateTime),
  expiresAt: Schema.NullOr(IsoDateTime),
  scopeReason: Schema.optionalKey(Schema.String),
  supersededBy: Schema.NullOr(SilanMemoryId),
  conflictWithId: Schema.NullOr(SilanMemoryId),
  consolidationBatchId: Schema.NullOr(SilanMemoryRefId),
  hitCount: NonNegativeInt,
  lastUsedAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
}).check(
  Schema.makeFilter((entry) => {
    if (entry.kind === "workingRule") {
      if (entry.ruleKey === undefined || entry.ruleValue === undefined) {
        return "Working rules require both ruleKey and ruleValue";
      }
      if (!isWorkingRuleValue(entry.ruleKey, entry.ruleValue)) {
        return "Working rule value does not match ruleKey";
      }
    }
    return true;
  }),
);
export type SilanMemoryEntry = typeof SilanMemoryEntry.Type;

export const SilanMemorySuppressionScopeKind = Schema.Literals(["global", "space", "conversation"]);
export type SilanMemorySuppressionScopeKind = typeof SilanMemorySuppressionScopeKind.Type;

export const SilanMemorySuppressionMode = Schema.Literals(["ignoreEarlier", "block"]);
export type SilanMemorySuppressionMode = typeof SilanMemorySuppressionMode.Type;

export const SilanMemorySuppression = Schema.Struct({
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  scopeKind: SilanMemorySuppressionScopeKind,
  scopeId: Schema.String.check(wellFormedUnicode, Schema.isMaxLength(128)),
  ruleKey: SilanMemoryRefId,
  mode: SilanMemorySuppressionMode,
  evidenceCutoffSequence: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanMemorySuppression = typeof SilanMemorySuppression.Type;

export const SilanMemoryNoteRole = Schema.Literals(["botSkill", "spaceRules"]);
export type SilanMemoryNoteRole = typeof SilanMemoryNoteRole.Type;

export const SilanMemoryNoteIndexSection = Schema.Struct({
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  objectId: SilanWorkObjectId,
  noteRole: SilanMemoryNoteRole,
  botId: Schema.NullOr(SilanBotId),
  spaceId: Schema.NullOr(SilanSpaceId),
  noteRevision: SilanRevision,
  sectionId: SilanMemoryRefId,
  heading: SilanMemorySummary,
  preview: Schema.String.check(wellFormedUnicode, Schema.isMaxLength(120)),
  blockIds: Schema.Array(SilanMemoryRefId),
  byteLength: NonNegativeInt,
  updatedAt: IsoDateTime,
});
export type SilanMemoryNoteIndexSection = typeof SilanMemoryNoteIndexSection.Type;

export const SilanMemoryCatalogItem = Schema.Union([
  Schema.Struct({
    itemKind: Schema.Literal("memory"),
    memoryId: SilanMemoryId,
    scope: SilanMemoryScope,
    kind: SilanMemoryEntryKind,
    sensitivity: SilanMemorySensitivity,
    summary: SilanMemorySummary,
    updatedAt: IsoDateTime,
  }),
  Schema.Struct({
    itemKind: Schema.Literal("noteSection"),
    objectId: SilanWorkObjectId,
    noteRole: SilanMemoryNoteRole,
    sectionId: SilanMemoryRefId,
    heading: SilanMemorySummary,
    byteLength: NonNegativeInt,
    updatedAt: IsoDateTime,
  }),
]);
export type SilanMemoryCatalogItem = typeof SilanMemoryCatalogItem.Type;

export const SilanMemoryAccessDenialReason = Schema.Literals([
  "inactiveStatus",
  "expired",
  "sensitiveCategoryRestricted",
  "commemorativeRestricted",
  "scopeRestricted",
  "notSpaceMember",
  "crossSpaceRestricted",
  "grantRequired",
  "temporaryBotCrossSpaceRestricted",
]);
export type SilanMemoryAccessDenialReason = typeof SilanMemoryAccessDenialReason.Type;

export const SilanMemoryGrantId = SilanMemoryRefId.pipe(Schema.brand("SilanMemoryGrantId"));
export type SilanMemoryGrantId = typeof SilanMemoryGrantId.Type;

export const SilanMemoryGrantScope = Schema.Literals(["work", "standing"]);
export type SilanMemoryGrantScope = typeof SilanMemoryGrantScope.Type;

export const SilanMemoryGrantedBy = Schema.Literals(["silan", "user"]);
export type SilanMemoryGrantedBy = typeof SilanMemoryGrantedBy.Type;

export const SilanMemoryRevokedBy = Schema.Literals(["user", "silan", "system"]);
export type SilanMemoryRevokedBy = typeof SilanMemoryRevokedBy.Type;

export const SilanMemoryGrantReason = TrimmedNonEmptyString.check(
  wellFormedUnicode,
  Schema.isMaxLength(SILAN_MEMORY_GRANT_REASON_MAX_LENGTH),
);
export type SilanMemoryGrantReason = typeof SilanMemoryGrantReason.Type;

export const SilanMemoryGrant = Schema.Struct({
  grantId: SilanMemoryGrantId,
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  memoryId: SilanMemoryId,
  lineageId: SilanMemoryId,
  botId: SilanBotId,
  grantScope: SilanMemoryGrantScope,
  workId: Schema.NullOr(SilanWorkId),
  threadId: Schema.NullOr(ThreadId),
  grantedBy: SilanMemoryGrantedBy,
  sourceRunId: Schema.NullOr(SilanRunId),
  reason: SilanMemoryGrantReason,
  expiresAt: Schema.NullOr(IsoDateTime),
  revokedAt: Schema.NullOr(IsoDateTime),
  revokedBy: Schema.NullOr(SilanMemoryRevokedBy),
  createdAt: IsoDateTime,
});
export type SilanMemoryGrant = typeof SilanMemoryGrant.Type;

export const SilanMemoryAccessActorKind = Schema.Literals(["silan", "bot"]);
export type SilanMemoryAccessActorKind = typeof SilanMemoryAccessActorKind.Type;

export const SilanMemoryAccessLayer = Schema.Literals(["L0", "L1", "L2"]);
export type SilanMemoryAccessLayer = typeof SilanMemoryAccessLayer.Type;

export const SilanMemoryAccessKind = Schema.Literals([
  "injected",
  "opened",
  "searched",
  "grantedToBot",
  "written",
]);
export type SilanMemoryAccessKind = typeof SilanMemoryAccessKind.Type;

export const SilanMemoryAccessLogEntry = Schema.Struct({
  id: NonNegativeInt,
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  actorKind: SilanMemoryAccessActorKind,
  botId: Schema.NullOr(SilanBotId),
  conversationId: Schema.NullOr(SilanConversationId),
  runId: Schema.NullOr(SilanRunId),
  workId: Schema.NullOr(SilanWorkId),
  threadId: Schema.NullOr(ThreadId),
  memoryId: Schema.NullOr(SilanMemoryId),
  memoryRevision: Schema.NullOr(SilanRevision),
  noteObjectId: Schema.NullOr(SilanWorkObjectId),
  noteSectionId: Schema.NullOr(SilanMemoryRefId),
  layer: SilanMemoryAccessLayer,
  accessKind: SilanMemoryAccessKind,
  grantId: Schema.NullOr(SilanMemoryGrantId),
  crossSpace: Schema.Boolean,
  sourceSpaceId: Schema.NullOr(SilanSpaceId),
  targetSpaceId: Schema.NullOr(SilanSpaceId),
  createdAt: IsoDateTime,
});
export type SilanMemoryAccessLogEntry = typeof SilanMemoryAccessLogEntry.Type;

/** Lightweight per-run memory citation summary streamed on `SilanRunSummary.memoryUses`. */
export const SilanRunMemoryUse = Schema.Struct({
  memoryId: Schema.optionalKey(SilanMemoryId),
  memoryRevision: Schema.optionalKey(SilanRevision),
  noteObjectId: Schema.optionalKey(SilanWorkObjectId),
  noteSectionId: Schema.optionalKey(SilanMemoryRefId),
  layer: SilanMemoryAccessLayer,
  accessKind: SilanMemoryAccessKind,
  summary: Schema.optionalKey(SilanMemorySummary),
  quote: Schema.optionalKey(SilanMemoryEvidenceQuote),
  scopeKind: Schema.optionalKey(SilanMemoryScopeKind),
  origin: Schema.optionalKey(SilanMemoryEntryOrigin),
  kind: Schema.optionalKey(SilanMemoryEntryKind),
  crossSpace: Schema.optionalKey(Schema.Literal(true)),
  sourceSpaceId: Schema.optionalKey(SilanSpaceId),
  sourceSpaceTitle: Schema.optionalKey(SilanMemorySummary),
  sourceConversationId: Schema.optionalKey(SilanConversationId),
  botId: Schema.optionalKey(SilanBotId),
  grantId: Schema.optionalKey(SilanMemoryGrantId),
  createdAt: Schema.optionalKey(IsoDateTime),
});
export type SilanRunMemoryUse = typeof SilanRunMemoryUse.Type;

export function deriveSilanMemorySensitivity(input: {
  readonly kind: SilanMemoryEntryKind;
  readonly origin?: SilanMemoryEntryOrigin | undefined;
  readonly inferenceCategory?: SilanInferenceCategory | null | undefined;
  readonly sensitivity?: SilanMemorySensitivity | undefined;
}): SilanMemorySensitivity {
  if (input.kind === "commemorative" || input.kind === "witness") {
    return "commemorative";
  }
  if (input.sensitivity === "commemorative" || input.sensitivity === "sensitive") {
    return input.sensitivity;
  }
  if (
    (input.inferenceCategory !== undefined && input.inferenceCategory !== null) ||
    input.origin === "thirdPartyClaim"
  ) {
    return "sensitive";
  }
  return "standard";
}

// Truncate along Unicode code points while capping UTF-16 code units so lone surrogates cannot form.
export function summarizeSilanMemoryBody(
  text: string,
  maxLength = SILAN_MEMORY_SUMMARY_MAX_LENGTH,
): string {
  const singleLine = text.replace(/\s+/gu, " ").trim();
  if (singleLine.length <= maxLength) {
    return singleLine;
  }
  if (maxLength <= 1) {
    return "…".slice(0, Math.max(0, maxLength));
  }
  const budget = maxLength - 1;
  let result = "";
  for (const char of singleLine) {
    if (result.length + char.length > budget) {
      break;
    }
    result += char;
  }
  return `${result.trimEnd()}…`;
}

export class SilanMemoryEntryError extends Schema.TaggedError<SilanMemoryEntryError>()(
  "SilanMemoryEntryError",
  {
    reason: Schema.Literals([
      "notFound",
      "revisionConflict",
      "invalidChange",
      "conflict",
      "pinnedLimitReached",
      "botProposalLimitReached",
      "recordingBlocked",
    ]),
  },
) {
  override get message() {
    switch (this.reason) {
      case "notFound":
        return "Memory entry was not found.";
      case "revisionConflict":
        return "Memory entry revision does not match the current version.";
      case "invalidChange":
        return "Memory entry change is not valid for its current state.";
      case "conflict":
        return "Memory entry already exists with different content.";
      case "pinnedLimitReached":
        return "Pinned memory limit reached for this scope.";
      case "recordingBlocked":
        return "Automatic memory recording is disabled for this conversation or category.";
      case "botProposalLimitReached":
        return "Bot memory proposal limit reached for this thread.";
    }
  }
}

export const SilanMemoryEntryStats = Schema.Struct({
  activeCount: NonNegativeInt,
  pinnedCount: NonNegativeInt,
  waitingCount: NonNegativeInt,
});
export type SilanMemoryEntryStats = typeof SilanMemoryEntryStats.Type;

export const SilanListMemoryEntriesInput = Schema.Struct({
  scopeKind: Schema.optionalKey(SilanMemoryScopeKind),
  scopeKinds: Schema.optionalKey(Schema.Array(SilanMemoryScopeKind).check(Schema.isMinLength(1))),
  spaceId: Schema.optionalKey(SilanSpaceId),
  conversationId: Schema.optionalKey(SilanConversationId),
  botId: Schema.optionalKey(SilanBotId),
  kinds: Schema.optionalKey(Schema.Array(SilanMemoryEntryKind).check(Schema.isMinLength(1))),
  sensitivities: Schema.optionalKey(
    Schema.Array(SilanMemorySensitivity).check(Schema.isMinLength(1)),
  ),
  statuses: Schema.optionalKey(Schema.Array(SilanMemoryStatus).check(Schema.isMinLength(1))),
  pinned: Schema.optionalKey(Schema.Boolean),
  includeSuppressed: Schema.optionalKey(Schema.Boolean),
  before: Schema.optionalKey(PositiveInt),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
export type SilanListMemoryEntriesInput = typeof SilanListMemoryEntriesInput.Type;

export const SilanMemoryOffLimitsCategory = Schema.Literals([
  "health",
  "finance",
  "credentials",
  "intimate",
]);
export type SilanMemoryOffLimitsCategory = typeof SilanMemoryOffLimitsCategory.Type;

export const SILAN_MEMORY_OFF_LIMITS_CATEGORIES = SilanMemoryOffLimitsCategory.literals;

/**
 * Deterministic explanation for why a memory has its current scope/status.
 * Used by both server read models and UI drawers without persisting redundant text.
 */
export function deriveSilanMemoryScopeReason(entry: {
  readonly scope: SilanMemoryScope;
  readonly status: SilanMemoryStatus;
  readonly origin: SilanMemoryEntryOrigin;
  readonly kind: SilanMemoryEntryKind;
  readonly sensitivity: SilanMemorySensitivity;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly inferenceCategory?: SilanInferenceCategory | undefined;
}): string {
  if (entry.tags?.includes("fictional")) {
    return "fictional_conversation_only";
  }
  if (entry.status === "candidate") {
    if (entry.origin === "thirdPartyClaim") return "candidate_third_party_claim";
    if (entry.sensitivity === "sensitive" || entry.inferenceCategory !== undefined) {
      return "candidate_sensitive_inference";
    }
    if (entry.origin === "botObserved") return "candidate_bot_proposal";
    return "candidate_inferred";
  }
  switch (entry.scope.kind) {
    case "global":
      return entry.kind === "workingRule"
        ? "global_working_rule"
        : entry.origin === "userStated"
          ? "global_user_stated"
          : "global_cross_space";
    case "space":
      return "space_scoped";
    case "conversation":
      return "conversation_local";
    case "bot":
      return "bot_private";
    case "botInSpace":
      return "bot_space_scoped";
  }
}

export const SilanListMemoryEntriesResult = Schema.Struct({
  entries: Schema.Array(SilanMemoryEntry),
  nextCursor: Schema.NullOr(PositiveInt),
  suppressions: Schema.optionalKey(Schema.Array(SilanMemorySuppression)),
  offLimitsCategories: Schema.optionalKey(Schema.Array(SilanMemoryOffLimitsCategory)),
  stats: Schema.optionalKey(SilanMemoryEntryStats),
});
export type SilanListMemoryEntriesResult = typeof SilanListMemoryEntriesResult.Type;

export const SilanSearchMemoryEntriesInput = Schema.Struct({
  query: TrimmedNonEmptyString.check(wellFormedUnicode, Schema.isMaxLength(200)),
  scopeKind: Schema.optionalKey(SilanMemoryScopeKind),
  scopeKinds: Schema.optionalKey(Schema.Array(SilanMemoryScopeKind).check(Schema.isMinLength(1))),
  spaceId: Schema.optionalKey(SilanSpaceId),
  botId: Schema.optionalKey(SilanBotId),
  kinds: Schema.optionalKey(Schema.Array(SilanMemoryEntryKind).check(Schema.isMinLength(1))),
  sensitivities: Schema.optionalKey(
    Schema.Array(SilanMemorySensitivity).check(Schema.isMinLength(1)),
  ),
  statuses: Schema.optionalKey(Schema.Array(SilanMemoryStatus).check(Schema.isMinLength(1))),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
});
export type SilanSearchMemoryEntriesInput = typeof SilanSearchMemoryEntriesInput.Type;

export const SilanSearchMemoryEntriesResult = Schema.Struct({
  entries: Schema.Array(SilanMemoryEntry),
});
export type SilanSearchMemoryEntriesResult = typeof SilanSearchMemoryEntriesResult.Type;

const memoryEntryTarget = {
  memoryId: SilanMemoryId,
  expectedRevision: SilanRevision,
};

export const SILAN_MEMORY_RECORDING_KEYS = {
  conversation: "no-memory",
  health: "no-memory:health",
  finance: "no-memory:finance",
  credentials: "no-memory:credentials",
  intimate: "no-memory:intimate",
} as const;

export const SilanMemoryEntryChange = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("setRecordingBlocked"),
    target: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("conversation"), conversationId: SilanConversationId }),
      Schema.Struct({ kind: SilanMemoryOffLimitsCategory }),
    ]),
    blocked: Schema.Boolean,
  }),
  Schema.Struct({
    action: Schema.Literal("setOffLimitsCategories"),
    categories: Schema.Array(SilanMemoryOffLimitsCategory),
  }),
  Schema.Struct({
    action: Schema.Literal("record"),
    scope: SilanMemoryScope,
    kind: SilanMemoryEntryKind,
    body: SilanMemoryBody,
    sensitivity: Schema.optionalKey(SilanMemorySensitivity),
    pinned: Schema.optionalKey(Schema.Boolean),
    replacesMemoryId: Schema.optionalKey(SilanMemoryId),
  }),
  Schema.Struct({
    action: Schema.Literal("revise"),
    ...memoryEntryTarget,
    body: SilanMemoryBody,
  }),
  Schema.Struct({
    action: Schema.Literals(["confirm", "pause", "resume", "retract", "forget"]),
    ...memoryEntryTarget,
  }),
  Schema.Struct({
    action: Schema.Literal("setPinned"),
    ...memoryEntryTarget,
    pinned: Schema.Boolean,
  }),
  Schema.Struct({
    action: Schema.Literal("setScope"),
    ...memoryEntryTarget,
    scope: SilanMemoryScope,
  }),
  Schema.Struct({
    action: Schema.Literal("block"),
    ...memoryEntryTarget,
  }),
  Schema.Struct({
    action: Schema.Literal("unblock"),
    scopeKind: SilanMemorySuppressionScopeKind,
    scopeId: Schema.String.check(wellFormedUnicode, Schema.isMaxLength(128)),
    ruleKey: SilanMemoryRefId,
  }),
  Schema.Struct({
    action: Schema.Literal("blockSuppression"),
    scopeKind: SilanMemorySuppressionScopeKind,
    scopeId: Schema.String.check(wellFormedUnicode, Schema.isMaxLength(128)),
    ruleKey: SilanMemoryRefId,
  }),
  Schema.Struct({
    action: Schema.Literal("resolveConflict"),
    ...memoryEntryTarget,
    resolution: Schema.Literals(["keepExisting", "replaceWithCandidate", "keepBoth"]),
  }),
]);
export type SilanMemoryEntryChange = typeof SilanMemoryEntryChange.Type;

export const SilanMutateMemoryEntryInput = Schema.Struct({
  commandId: CommandId.check(Schema.isMaxLength(128)),
  change: SilanMemoryEntryChange,
});
export type SilanMutateMemoryEntryInput = typeof SilanMutateMemoryEntryInput.Type;

export const SilanMutateMemoryEntryResult = Schema.Struct({
  entry: Schema.optionalKey(SilanMemoryEntry),
  deleted: Schema.Boolean,
});
export type SilanMutateMemoryEntryResult = typeof SilanMutateMemoryEntryResult.Type;

export const SilanListMemoryAccessLogInput = Schema.Struct({
  memoryId: Schema.optionalKey(SilanMemoryId),
  botId: Schema.optionalKey(SilanBotId),
  conversationId: Schema.optionalKey(SilanConversationId),
  runId: Schema.optionalKey(SilanRunId),
  workId: Schema.optionalKey(SilanWorkId),
  threadId: Schema.optionalKey(ThreadId),
  excludeL0: Schema.optionalKey(Schema.Boolean),
  before: Schema.optionalKey(PositiveInt),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
export type SilanListMemoryAccessLogInput = typeof SilanListMemoryAccessLogInput.Type;

export const SilanMemoryAccessLogItem = Schema.Struct({
  ...SilanMemoryAccessLogEntry.fields,
  conversationTitle: Schema.optionalKey(Schema.NullOr(Schema.String)),
  sourceSpaceTitle: Schema.optionalKey(Schema.NullOr(Schema.String)),
  targetSpaceTitle: Schema.optionalKey(Schema.NullOr(Schema.String)),
  botName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  memorySummary: Schema.optionalKey(Schema.NullOr(Schema.String)),
  memoryScopeKind: Schema.optionalKey(Schema.NullOr(SilanMemoryScopeKind)),
});
export type SilanMemoryAccessLogItem = typeof SilanMemoryAccessLogItem.Type;

export const SilanListMemoryAccessLogResult = Schema.Struct({
  entries: Schema.Array(SilanMemoryAccessLogItem),
  nextCursor: Schema.NullOr(PositiveInt),
});
export type SilanListMemoryAccessLogResult = typeof SilanListMemoryAccessLogResult.Type;

export const SilanListMemoryTransitionsInput = Schema.Struct({
  lineageId: Schema.optionalKey(SilanMemoryId),
});
export type SilanListMemoryTransitionsInput = typeof SilanListMemoryTransitionsInput.Type;

export const SilanListMemoryTransitionsResult = Schema.Struct({
  transitions: Schema.Array(SilanMemoryTransition),
});
export type SilanListMemoryTransitionsResult = typeof SilanListMemoryTransitionsResult.Type;

export const SilanListMemoryGrantsInput = Schema.Struct({
  memoryId: Schema.optionalKey(SilanMemoryId),
  botId: Schema.optionalKey(SilanBotId),
  workId: Schema.optionalKey(SilanWorkId),
  threadId: Schema.optionalKey(ThreadId),
  includeRevoked: Schema.optionalKey(Schema.Boolean),
});
export type SilanListMemoryGrantsInput = typeof SilanListMemoryGrantsInput.Type;

export const SilanMemoryGrantItem = Schema.Struct({
  ...SilanMemoryGrant.fields,
  botName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  workTitle: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type SilanMemoryGrantItem = typeof SilanMemoryGrantItem.Type;

export const SilanListMemoryGrantsResult = Schema.Struct({
  grants: Schema.Array(SilanMemoryGrantItem),
});
export type SilanListMemoryGrantsResult = typeof SilanListMemoryGrantsResult.Type;

export const SilanRevokeMemoryGrantInput = Schema.Struct({
  grantId: SilanMemoryGrantId,
});
export type SilanRevokeMemoryGrantInput = typeof SilanRevokeMemoryGrantInput.Type;

export const SilanRevokeMemoryGrantResult = Schema.Struct({
  revoked: Schema.Boolean,
});
export type SilanRevokeMemoryGrantResult = typeof SilanRevokeMemoryGrantResult.Type;

export const SilanMemoryConsolidationBatchId = SilanMemoryRefId.pipe(
  Schema.brand("SilanMemoryConsolidationBatchId"),
);
export type SilanMemoryConsolidationBatchId = typeof SilanMemoryConsolidationBatchId.Type;

export const SilanMemoryRestorationId = SilanMemoryRefId.pipe(
  Schema.brand("SilanMemoryRestorationId"),
);
export type SilanMemoryRestorationId = typeof SilanMemoryRestorationId.Type;

export const SilanMemoryConsolidationTrigger = Schema.Literals(["idle", "manual"]);
export type SilanMemoryConsolidationTrigger = typeof SilanMemoryConsolidationTrigger.Type;

export const SilanMemoryConsolidationMode = Schema.Literals(["deterministic", "llm"]);
export type SilanMemoryConsolidationMode = typeof SilanMemoryConsolidationMode.Type;

export const SilanMemoryConsolidationStatus = Schema.Literals([
  "applied",
  "undone",
  "noop",
  "budgetExceeded",
  "failed",
]);
export type SilanMemoryConsolidationStatus = typeof SilanMemoryConsolidationStatus.Type;

export const SilanMemoryConsolidationScope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("global") }),
  Schema.Struct({ kind: Schema.Literal("space"), spaceId: SilanSpaceId }),
]);
export type SilanMemoryConsolidationScope = typeof SilanMemoryConsolidationScope.Type;

const ConsolidationReason = TrimmedNonEmptyString.check(wellFormedUnicode, Schema.isMaxLength(240));

export const SilanMemoryConsolidationOperation = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("dedupe"),
    keepId: SilanMemoryId,
    supersededIds: Schema.Array(SilanMemoryId).check(Schema.isMinLength(1)),
    body: SilanMemoryBody,
  }),
  Schema.Struct({
    op: Schema.Literal("merge"),
    sourceIds: Schema.Array(SilanMemoryId).check(Schema.isMinLength(2)),
    keepId: SilanMemoryId,
    createdMemoryId: SilanMemoryId,
    mergedBody: SilanMemoryBody,
    mergedSummary: SilanMemorySummary,
  }),
  Schema.Struct({
    op: Schema.Literal("rewrite"),
    memoryId: SilanMemoryId,
    createdMemoryId: SilanMemoryId,
    previousBody: SilanMemoryBody,
    body: SilanMemoryBody,
    summary: SilanMemorySummary,
  }),
  Schema.Struct({
    op: Schema.Literal("proposeRetire"),
    memoryId: SilanMemoryId,
    reason: ConsolidationReason,
  }),
  Schema.Struct({
    op: Schema.Literal("flagConflict"),
    memoryId: SilanMemoryId,
    conflictWithId: SilanMemoryId,
    reason: ConsolidationReason,
  }),
  Schema.Struct({
    op: Schema.Literal("pauseExpired"),
    memoryId: SilanMemoryId,
  }),
  Schema.Struct({
    op: Schema.Literal("syncFts"),
    repairedCount: NonNegativeInt,
    removedCount: NonNegativeInt,
  }),
]);
export type SilanMemoryConsolidationOperation = typeof SilanMemoryConsolidationOperation.Type;

export const SilanMemoryConsolidationBatch = Schema.Struct({
  position: PositiveInt,
  batchId: SilanMemoryConsolidationBatchId,
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  trigger: SilanMemoryConsolidationTrigger,
  mode: SilanMemoryConsolidationMode,
  status: SilanMemoryConsolidationStatus,
  scope: Schema.NullOr(SilanMemoryConsolidationScope),
  conversationId: Schema.NullOr(SilanConversationId),
  summary: Schema.String.check(wellFormedUnicode, Schema.isMaxLength(400)),
  operations: Schema.Array(SilanMemoryConsolidationOperation),
  touchedMemoryIds: Schema.Array(SilanMemoryId),
  model: Schema.NullOr(TrimmedNonEmptyString),
  usageDay: TrimmedNonEmptyString.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)),
  inputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  costUsd: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  createdAt: IsoDateTime,
  undoneAt: Schema.NullOr(IsoDateTime),
});
export type SilanMemoryConsolidationBatch = typeof SilanMemoryConsolidationBatch.Type;

export const SilanMemoryConsolidationDailyUsage = Schema.Struct({
  usageDay: TrimmedNonEmptyString.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)),
  calls: NonNegativeInt,
  tokens: NonNegativeInt,
  costUsd: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  maxCalls: PositiveInt,
  maxTokens: PositiveInt,
  maxCostUsd: Schema.Finite.check(Schema.isGreaterThan(0)),
  budgetExceeded: Schema.Boolean,
});
export type SilanMemoryConsolidationDailyUsage = typeof SilanMemoryConsolidationDailyUsage.Type;

export const SilanMemoryRestorationAttemptedAction = Schema.Literals([
  "retract",
  "delete",
  "block",
]);
export type SilanMemoryRestorationAttemptedAction =
  typeof SilanMemoryRestorationAttemptedAction.Type;

export const SilanMemoryRestorationRecord = Schema.Struct({
  position: PositiveInt,
  restorationId: SilanMemoryRestorationId,
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  conversationId: Schema.NullOr(SilanConversationId),
  runId: Schema.NullOr(SilanRunId),
  memoryId: SilanMemoryId,
  lineageId: SilanMemoryId,
  restoredRevision: SilanRevision,
  previousStatus: SilanMemoryStatus,
  attemptedAction: SilanMemoryRestorationAttemptedAction,
  reason: ConsolidationReason,
  memorySummary: SilanMemorySummary,
  memoryBody: SilanMemoryBody,
  acknowledgedAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
});
export type SilanMemoryRestorationRecord = typeof SilanMemoryRestorationRecord.Type;
