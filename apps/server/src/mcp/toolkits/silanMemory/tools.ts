import { OrchestratorMcpFailure, TrimmedNonEmptyString } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanMemoryId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH,
  SILAN_MEMORY_SUMMARY_MAX_LENGTH,
  SilanMemoryAccessDenialReason,
  SilanMemoryBody,
  SilanMemoryEntry,
  SilanMemoryEntryKind,
  SilanMemoryGrantId,
  SilanMemoryScope,
  SilanMemoryStatus,
} from "@t3tools/contracts/silan/memory";
import { SilanWorkingRuleKey, SilanWorkingRuleValue } from "@t3tools/contracts/silan/inference";
import { SilanBotMemoryTemporal } from "@t3tools/contracts/silan/temporal";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";

import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import { SilanService } from "../../../silan/runtime/SilanService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const SilanBotMemoryVia = Schema.Literals([
  "owner",
  "silanDefault",
  "silanCrossSpace",
  "botOwn",
  "spaceMembership",
  "explicitGrant",
  "autoGrant",
  "userOverride",
]);

const SilanBotNoteRole = Schema.Literals(["spaceRules", "botSkill", "general"]);

export const SilanMemorySearchInput = Schema.Struct({
  query: TrimmedNonEmptyString,
  limit: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(25)),
  ),
});

export const SilanMemorySearchOutput = Schema.Struct({
  memories: Schema.Array(
    Schema.Struct({
      id: SilanMemoryId,
      revision: Schema.Int,
      scope: SilanMemoryScope,
      kind: SilanMemoryEntryKind,
      summary: Schema.String,
      updatedAt: Schema.String,
      via: SilanBotMemoryVia,
      grantId: Schema.optional(SilanMemoryGrantId),
    }),
  ),
  noteSections: Schema.Array(
    Schema.Struct({
      objectId: SilanWorkObjectId,
      noteRole: SilanBotNoteRole,
      sectionId: Schema.String,
      heading: Schema.String,
      preview: Schema.String,
      byteLength: Schema.Int,
    }),
  ),
});

export const SilanMemoryOpenInput = Schema.Struct({
  memoryIds: Schema.optional(Schema.Array(SilanMemoryId).check(Schema.isMaxLength(8))),
  noteObjectId: Schema.optional(SilanWorkObjectId),
  noteSectionId: Schema.optional(TrimmedNonEmptyString),
});

export const SilanMemoryOpenOutput = Schema.Struct({
  entries: Schema.Array(
    Schema.Struct({
      entry: SilanMemoryEntry,
      temporal: Schema.optional(SilanBotMemoryTemporal),
      via: SilanBotMemoryVia,
      grantId: Schema.optional(SilanMemoryGrantId),
    }),
  ),
  noteSection: Schema.optional(
    Schema.Struct({
      objectId: SilanWorkObjectId,
      noteRole: SilanBotNoteRole,
      noteRevision: Schema.Int,
      spaceId: Schema.NullOr(SilanSpaceId),
      botId: Schema.NullOr(SilanBotId),
      sectionId: Schema.String,
      heading: Schema.String,
      preview: Schema.String,
      blockIds: Schema.Array(Schema.String),
      byteLength: Schema.Int,
      markdown: Schema.String,
    }),
  ),
  notFound: Schema.Array(Schema.String),
  denied: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      reason: SilanMemoryAccessDenialReason,
    }),
  ),
});

export const SilanMemoryProposeInput = Schema.Struct({
  scope: Schema.Literals(["self", "selfInSpace", "space"]),
  kind: Schema.Literals(["fact", "preference", "workingRule", "skill"]),
  summary: TrimmedNonEmptyString.check(Schema.isMaxLength(SILAN_MEMORY_SUMMARY_MAX_LENGTH)),
  body: SilanMemoryBody,
  tags: Schema.optional(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(48))).check(Schema.isMaxLength(8)),
  ),
  evidenceQuote: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH)),
  ),
  ruleKey: Schema.optional(SilanWorkingRuleKey),
  ruleValue: Schema.optional(SilanWorkingRuleValue),
});

export const SilanMemoryProposeOutput = Schema.Struct({
  memoryId: SilanMemoryId,
  status: SilanMemoryStatus,
  scope: SilanMemoryScope,
  deduplicated: Schema.Boolean,
});

const dependencies = [McpInvocationContext.McpInvocationContext, SilanService];
const botRead = {
  dependencies,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
};
const botWrite = {
  dependencies: [McpInvocationContext.McpInvocationContext, SilanService, ThreadManagementService],
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
};

export const SilanMemoryToolkit = Toolkit.make(
  Tool.make("silan_memory_search", {
    ...botRead,
    description:
      "Search the calling Bot's accessible memories and linked note sections (own memories, current Space memories/rules, and active Silan grants). Returns L1 summaries only.",
    parameters: SilanMemorySearchInput,
    success: SilanMemorySearchOutput,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("silan_memory_open", {
    ...botRead,
    description:
      "Open full memory entries by memoryIds (up to 8) and/or a specific section of an accessible Bot skill note or Space rules note by noteObjectId and noteSectionId.",
    parameters: SilanMemoryOpenInput,
    success: SilanMemoryOpenOutput,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("silan_memory_propose", {
    ...botWrite,
    description:
      "Write a memory the calling Bot observed during its work. " +
      "scope 'self' remembers for this Bot only; 'selfInSpace' remembers for this Bot inside the current Space; " +
      "'space' proposes a shared Space memory that enters the user's candidate queue for confirmation " +
      "(bot-observed memories can never activate into shared or global scope on their own). " +
      "Identical proposals deduplicate; conflicting content and shared-space proposals stay candidates until a user confirms.",
    parameters: SilanMemoryProposeInput,
    success: SilanMemoryProposeOutput,
  })
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
);
