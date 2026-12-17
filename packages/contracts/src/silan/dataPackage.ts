import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import {
  SilanBotId,
  SilanConversationId,
  SilanConversationKind,
  SilanLifecycle,
  SilanMemoryId,
  SilanMessageId,
  SilanNoteBlockId,
  SilanRevision,
  SilanSpaceId,
  SilanWorkObjectId,
} from "./domain.ts";
import { SilanInferenceCategory, SilanWorkingRuleKey, SilanWorkingRuleValue } from "./inference.ts";
import {
  SilanMemoryAuthorKind,
  SilanMemoryContextUse,
  SilanMemoryEntryKind,
  SilanMemoryEntryOrigin,
  SilanMemoryOffLimitsCategory,
  SilanMemoryProvenanceTier,
  SilanMemoryScope,
  SilanMemorySensitivity,
  SilanMemoryStatus,
} from "./memory.ts";
import { SilanSpaceStatus } from "./spaces.ts";

export const SILAN_DATA_PACKAGE_SCHEMA_VERSION = 1 as const;

export const SilanDataPackageSecurityMetadata = Schema.Struct({
  secretsExcluded: Schema.Literal(true),
  secretsEncrypted: Schema.Boolean,
  mainDatabaseEncrypted: Schema.Literal(false),
});
export type SilanDataPackageSecurityMetadata = typeof SilanDataPackageSecurityMetadata.Type;

export const SilanDataPackageSpace = Schema.Struct({
  spaceId: SilanSpaceId,
  revision: SilanRevision,
  title: Schema.String,
  goal: Schema.String,
  progressSummary: Schema.NullOr(Schema.String),
  blocker: Schema.NullOr(Schema.String),
  nextStep: Schema.NullOr(Schema.String),
  origin: Schema.Literals(["userStated", "silanInferred"]),
  status: SilanSpaceStatus,
  adopted: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanDataPackageSpace = typeof SilanDataPackageSpace.Type;

export const SilanDataPackageNotePage = Schema.Struct({
  objectId: SilanWorkObjectId,
  spaceId: Schema.NullOr(SilanSpaceId),
  lifecycle: Schema.Literals(["active", "archived", "trashed", "deleted"]),
  revision: SilanRevision,
  readOnly: Schema.Boolean,
  createdActor: Schema.Literals(["client", "silan"]),
  updatedActor: Schema.Literals(["client", "silan"]),
  hasOtherActor: Schema.Boolean,
  pageJson: Schema.String,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanDataPackageNotePage = typeof SilanDataPackageNotePage.Type;

export const SilanDataPackageNoteBlock = Schema.Struct({
  objectId: SilanWorkObjectId,
  blockId: SilanNoteBlockId,
  parentId: Schema.NullOr(Schema.String),
  revision: SilanRevision,
  blockJson: Schema.NullOr(Schema.String),
  createdActor: Schema.Literals(["client", "silan"]),
  updatedActor: Schema.Literals(["client", "silan"]),
});
export type SilanDataPackageNoteBlock = typeof SilanDataPackageNoteBlock.Type;

export const SilanDataPackageNoteBacklink = Schema.Struct({
  sourceObjectId: SilanWorkObjectId,
  sourceBlockId: SilanNoteBlockId,
  targetObjectId: SilanWorkObjectId,
  excerpt: Schema.String,
});
export type SilanDataPackageNoteBacklink = typeof SilanDataPackageNoteBacklink.Type;

export const SilanDataPackageConversation = Schema.Struct({
  conversationId: SilanConversationId,
  spaceId: Schema.NullOr(SilanSpaceId),
  title: Schema.NullOr(Schema.String),
  customTitle: Schema.Boolean,
  lifecycle: SilanLifecycle,
  revision: SilanRevision,
  kind: SilanConversationKind,
  botId: Schema.NullOr(SilanBotId),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanDataPackageConversation = typeof SilanDataPackageConversation.Type;

export const SilanDataPackageMessage = Schema.Struct({
  conversationId: SilanConversationId,
  messageId: SilanMessageId,
  kind: Schema.Literal("user"),
  ordinal: PositiveInt,
  content: Schema.String,
  lifecycle: SilanLifecycle,
  revision: SilanRevision,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanDataPackageMessage = typeof SilanDataPackageMessage.Type;

export const SilanDataPackageMemory = Schema.Struct({
  memoryId: SilanMemoryId,
  lineageId: SilanMemoryId,
  revision: SilanRevision,
  scope: SilanMemoryScope,
  conversationId: Schema.NullOr(SilanConversationId),
  kind: SilanMemoryEntryKind,
  origin: SilanMemoryEntryOrigin,
  authorKind: SilanMemoryAuthorKind,
  authorBotId: Schema.optionalKey(Schema.NullOr(SilanBotId)),
  status: SilanMemoryStatus,
  tier: SilanMemoryProvenanceTier,
  sensitivity: SilanMemorySensitivity,
  confirmed: Schema.Boolean,
  pinned: Schema.Boolean,
  summary: Schema.String,
  body: Schema.String,
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  ruleKey: Schema.optionalKey(SilanWorkingRuleKey),
  ruleValue: Schema.optionalKey(SilanWorkingRuleValue),
  contextUse: Schema.optionalKey(SilanMemoryContextUse),
  inferenceCategory: Schema.optionalKey(SilanInferenceCategory),
  evidenceQuote: Schema.NullOr(Schema.String),
  validFrom: IsoDateTime,
  validUntil: Schema.NullOr(IsoDateTime),
  expiresAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanDataPackageMemory = typeof SilanDataPackageMemory.Type;

export const SilanDataPackageBot = Schema.Struct({
  botId: SilanBotId,
  revision: SilanRevision,
  lifecycle: Schema.Literals(["proposed", "active", "paused", "archived"]),
  tenancy: Schema.Literals(["permanent", "temporary"]),
  categoryId: Schema.NullOr(Schema.String),
  leaveAtMs: Schema.NullOr(Schema.Number),
  sortOrder: Schema.Number,
  directConversationId: Schema.NullOr(SilanConversationId),
  botJson: Schema.String,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanDataPackageBot = typeof SilanDataPackageBot.Type;

export const SilanDataPackageBotGroup = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  revision: SilanRevision,
  lifecycle: SilanLifecycle,
  projectId: Schema.NullOr(Schema.String),
  conversationId: Schema.NullOr(SilanConversationId),
  groupJson: Schema.String,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanDataPackageBotGroup = typeof SilanDataPackageBotGroup.Type;

export const SilanDataPackageWorkspaceSettings = Schema.Struct({
  offLimitsCategories: Schema.Array(SilanMemoryOffLimitsCategory),
  memoryConsolidation: Schema.optionalKey(
    Schema.Struct({
      llmEnabled: Schema.Boolean,
      dailyMaxCalls: PositiveInt,
      dailyMaxTokens: PositiveInt,
      dailyMaxCostUsd: Schema.Finite,
    }),
  ),
});
export type SilanDataPackageWorkspaceSettings = typeof SilanDataPackageWorkspaceSettings.Type;

export const SilanDataPackagePayload = Schema.Struct({
  schemaVersion: Schema.Literal(SILAN_DATA_PACKAGE_SCHEMA_VERSION),
  exportedAt: IsoDateTime,
  security: SilanDataPackageSecurityMetadata,
  spaces: Schema.Array(SilanDataPackageSpace),
  notes: Schema.Struct({
    pages: Schema.Array(SilanDataPackageNotePage),
    blocks: Schema.Array(SilanDataPackageNoteBlock),
    backlinks: Schema.Array(SilanDataPackageNoteBacklink),
  }),
  conversations: Schema.Array(SilanDataPackageConversation),
  messages: Schema.Array(SilanDataPackageMessage),
  memories: Schema.Array(SilanDataPackageMemory),
  bots: Schema.Array(SilanDataPackageBot),
  botGroups: Schema.Array(SilanDataPackageBotGroup),
  settings: SilanDataPackageWorkspaceSettings,
});
export type SilanDataPackagePayload = typeof SilanDataPackagePayload.Type;

export const SilanDataPackageCounts = Schema.Struct({
  spaces: NonNegativeInt,
  notePages: NonNegativeInt,
  noteBlocks: NonNegativeInt,
  noteBacklinks: NonNegativeInt,
  conversations: NonNegativeInt,
  messages: NonNegativeInt,
  memories: NonNegativeInt,
  bots: NonNegativeInt,
  botGroups: NonNegativeInt,
});
export type SilanDataPackageCounts = typeof SilanDataPackageCounts.Type;

export const SilanExportDataPackageInput = Schema.Struct({});
export type SilanExportDataPackageInput = typeof SilanExportDataPackageInput.Type;

export const SilanExportDataPackageResult = Schema.Struct({
  package: SilanDataPackagePayload,
  counts: SilanDataPackageCounts,
});
export type SilanExportDataPackageResult = typeof SilanExportDataPackageResult.Type;

export const SilanImportDataPackageInput = Schema.Struct({
  package: SilanDataPackagePayload,
  dryRun: Schema.optionalKey(Schema.Boolean),
});
export type SilanImportDataPackageInput = typeof SilanImportDataPackageInput.Type;

export const SilanDataPackageEntityImportSummary = Schema.Struct({
  imported: NonNegativeInt,
  skipped: NonNegativeInt,
});
export type SilanDataPackageEntityImportSummary = typeof SilanDataPackageEntityImportSummary.Type;

export const SilanImportDataPackageResult = Schema.Struct({
  dryRun: Schema.Boolean,
  applied: Schema.Boolean,
  security: SilanDataPackageSecurityMetadata,
  summary: Schema.Struct({
    spaces: SilanDataPackageEntityImportSummary,
    notePages: SilanDataPackageEntityImportSummary,
    noteBlocks: SilanDataPackageEntityImportSummary,
    noteBacklinks: SilanDataPackageEntityImportSummary,
    conversations: SilanDataPackageEntityImportSummary,
    messages: SilanDataPackageEntityImportSummary,
    memories: SilanDataPackageEntityImportSummary,
    bots: SilanDataPackageEntityImportSummary,
    botGroups: SilanDataPackageEntityImportSummary,
    settingsApplied: Schema.Boolean,
  }),
});
export type SilanImportDataPackageResult = typeof SilanImportDataPackageResult.Type;

export class SilanDataPackageError extends Schema.TaggedError<SilanDataPackageError>()(
  "SilanDataPackageError",
  {
    reason: Schema.Literals(["invalidPackage", "unsupportedVersion", "failed"]),
    detail: Schema.optionalKey(Schema.String),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "invalidPackage":
        return this.detail ?? "The backup package is invalid or incomplete.";
      case "unsupportedVersion":
        return this.detail ?? "This backup package schema version is not supported.";
      case "failed":
        return this.detail ?? "Failed to process the local data package.";
    }
  }
}
