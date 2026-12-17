import { EnvironmentId, IsoDateTime, ThreadId } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanConversationId,
  SilanMemoryId,
  SilanNoteBlockId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
  isWorkingRuleValue,
  type SilanInferenceCategory,
  type SilanWorkingDefault,
  type SilanWorkingRuleKey,
  type SilanWorkingRuleValue,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH,
  SILAN_MEMORY_TRANSITION_USER_SAID_MAX_LENGTH,
  SilanMemoryEntry,
  SilanMemorySuppression,
  SilanMemoryTransition,
  deriveSilanMemoryScopeReason,
  summarizeSilanMemoryBody,
  type SilanMemoryAuthor,
  type SilanMemoryContextUse,
  type SilanMemoryDependencyRelation,
  type SilanMemoryEntryKind,
  type SilanMemoryEntryOrigin,
  type SilanMemoryEntryReference,
  type SilanMemoryNoteRole,
  type SilanMemoryOffLimitsCategory,
  type SilanMemoryProvenanceTier,
  type SilanMemoryScope,
  type SilanMemoryScopeKind,
  type SilanMemorySensitivity,
  type SilanMemorySource,
  type SilanMemoryStatus,
  type SilanMemorySuppressionMode,
  type SilanMemorySuppressionScopeKind,
} from "@t3tools/contracts/silan/memory";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import type { SilanOwner } from "../../foundation/SilanStore.ts";
import type { SilanMemoryAccessActor } from "./access.ts";

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;
export const MAX_SEARCH_LIMIT = 50;

export const decodeEntry = Schema.decodeUnknownSync(SilanMemoryEntry);
export const decodeSuppression = Schema.decodeUnknownSync(SilanMemorySuppression);
export const decodeTransition = Schema.decodeUnknownSync(SilanMemoryTransition);
const tagsJsonSchema = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeTags = Schema.decodeUnknownSync(tagsJsonSchema);
export const encodeTags = Schema.encodeSync(tagsJsonSchema);
const sourcesJsonSchema = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["userMessage", "workResult", "workVerification", "note"]),
      id: Schema.String,
      revision: SilanRevision,
      blockId: Schema.optionalKey(SilanNoteBlockId),
    }),
  ),
);
export const decodeSources = Schema.decodeUnknownSync(sourcesJsonSchema);
export const encodeSources = Schema.encodeSync(sourcesJsonSchema);
const blockIdsJsonSchema = Schema.fromJsonString(Schema.Array(Schema.String));
export const decodeBlockIds = Schema.decodeUnknownSync(blockIdsJsonSchema);

export class SilanMemoryStoreError extends Schema.TaggedError<SilanMemoryStoreError>()(
  "SilanMemoryStoreError",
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
  override get message(): string {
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

export type SilanMemoryOwner = Pick<SilanOwner, "environmentId" | "ownerScope">;

export interface SilanRecordMemoryEntryInput {
  readonly turnText?: string | undefined;
  readonly id?: SilanMemoryId | undefined;
  readonly scope: SilanMemoryScope;
  readonly conversationId?: SilanConversationId | null | undefined;
  readonly kind: SilanMemoryEntryKind;
  readonly origin: SilanMemoryEntryOrigin;
  readonly author: SilanMemoryAuthor;
  readonly status?: Exclude<SilanMemoryStatus, "superseded"> | undefined;
  readonly sensitivity?: SilanMemorySensitivity | undefined;
  readonly confirmed?: boolean | undefined;
  readonly pinned?: boolean | undefined;
  readonly summary?: string | undefined;
  readonly body: string;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly ruleKey?: SilanWorkingRuleKey | undefined;
  readonly ruleValue?: SilanWorkingRuleValue | undefined;
  readonly contextUse?: SilanMemoryContextUse | undefined;
  readonly inferenceCategory?: SilanInferenceCategory | undefined;
  readonly source?: SilanMemorySource | null | undefined;
  readonly supportingSources?: ReadonlyArray<SilanMemorySource> | undefined;
  readonly evidenceQuote?: string | null | undefined;
  readonly reference?: SilanMemoryEntryReference | null | undefined;
  readonly expiresAt?: string | null | undefined;
  readonly conflictWithId?: SilanMemoryId | null | undefined;
  readonly consolidationBatchId?: string | null | undefined;
  readonly replacesMemoryId?: SilanMemoryId | undefined;
  readonly transitionUserSaid?: string | null | undefined;
  /** Provenance parents this entry is derived from or supported by. */
  readonly parentMemoryIds?: ReadonlyArray<SilanMemoryId> | undefined;
  readonly parentRelation?: SilanMemoryDependencyRelation | undefined;
  readonly now?: string | undefined;
}

export interface SilanReviseMemoryEntryInput {
  readonly turnText?: string | undefined;
  readonly conversationId?: SilanConversationId | undefined;
  readonly memoryId: SilanMemoryId;
  readonly expectedRevision: SilanRevision;
  readonly nextId?: SilanMemoryId | undefined;
  readonly scope?: SilanMemoryScope | undefined;
  readonly kind?: SilanMemoryEntryKind | undefined;
  readonly origin?: SilanMemoryEntryOrigin | undefined;
  readonly author?: SilanMemoryAuthor | undefined;
  readonly status?:
    | Exclude<SilanMemoryStatus, "superseded" | "retracted" | "invalidated">
    | undefined;
  readonly sensitivity?: SilanMemorySensitivity | undefined;
  readonly confirmed?: boolean | undefined;
  readonly pinned?: boolean | undefined;
  readonly summary?: string | undefined;
  readonly body: string;
  readonly tags?: ReadonlyArray<string> | null | undefined;
  readonly ruleKey?: SilanWorkingRuleKey | null | undefined;
  readonly ruleValue?: SilanWorkingRuleValue | null | undefined;
  readonly contextUse?: SilanMemoryContextUse | null | undefined;
  readonly inferenceCategory?: SilanInferenceCategory | null | undefined;
  readonly source?: SilanMemorySource | null | undefined;
  readonly supportingSources?: ReadonlyArray<SilanMemorySource> | null | undefined;
  readonly evidenceQuote?: string | null | undefined;
  readonly transitionUserSaid?: string | null | undefined;
  readonly reference?: SilanMemoryEntryReference | null | undefined;
  readonly expiresAt?: string | null | undefined;
  readonly now?: string | undefined;
}

export interface SilanListMemoryEntriesInput {
  readonly scopeKind?: SilanMemoryScopeKind | undefined;
  readonly scopeKinds?: ReadonlyArray<SilanMemoryScopeKind> | undefined;
  readonly spaceId?: SilanSpaceId | undefined;
  readonly conversationId?: SilanConversationId | undefined;
  readonly botId?: SilanBotId | undefined;
  readonly statuses?: ReadonlyArray<SilanMemoryStatus> | undefined;
  readonly kinds?: ReadonlyArray<SilanMemoryEntryKind> | undefined;
  readonly sensitivities?: ReadonlyArray<SilanMemorySensitivity> | undefined;
  readonly pinned?: boolean | undefined;
  readonly includeSuperseded?: boolean | undefined;
  readonly before?: number | undefined;
  readonly limit?: number | undefined;
}

export type SilanMemorySearchScopeFilter =
  | "default"
  | "global"
  | "space"
  | "conversation"
  | "bot"
  | "otherSpaces"
  | "allSpaces";

export interface SilanSearchMemoryEntriesInput {
  readonly query: string;
  readonly actor?: SilanMemoryAccessActor | undefined;
  readonly scopeKind?: SilanMemoryScopeKind | undefined;
  readonly scopeKinds?: ReadonlyArray<SilanMemoryScopeKind> | undefined;
  readonly scopeFilter?: SilanMemorySearchScopeFilter | undefined;
  readonly crossSpace?: boolean | undefined;
  readonly spaceId?: SilanSpaceId | undefined;
  readonly spaceIds?: ReadonlyArray<SilanSpaceId> | undefined;
  readonly includeInactiveSpaces?: boolean | undefined;
  readonly botId?: SilanBotId | undefined;
  readonly kinds?: ReadonlyArray<SilanMemoryEntryKind> | undefined;
  readonly sensitivities?: ReadonlyArray<SilanMemorySensitivity> | undefined;
  readonly statuses?: ReadonlyArray<SilanMemoryStatus> | undefined;
  readonly limit?: number | undefined;
  readonly now?: string | undefined;
}

export interface SilanMemorySearchHit {
  readonly entry: SilanMemoryEntry;
  readonly score: number;
  readonly crossSpace: boolean;
  readonly spaceId: SilanSpaceId | null;
  readonly spaceTitle: string | null;
  readonly changedAt?: string | undefined;
}

export interface SilanMemoryEvidenceRecord {
  readonly kind: SilanMemorySource["kind"];
  readonly id: string;
  readonly revision: SilanRevision;
  readonly blockId?: SilanNoteBlockId | undefined;
  readonly conversationId?: SilanConversationId | null | undefined;
  readonly messageId?: string | undefined;
  readonly workId?: string | undefined;
  readonly attempt?: number | undefined;
  readonly occurredAt?: string | undefined;
  readonly excerpt: string;
}

export interface SilanMemoryEvidenceResult {
  readonly memoryId: SilanMemoryId;
  readonly revision: SilanRevision;
  readonly scope: SilanMemoryScope;
  readonly crossSpace: boolean;
  readonly spaceTitle: string | null;
  readonly evidenceQuote: string | null;
  readonly sources: ReadonlyArray<SilanMemoryEvidenceRecord>;
}

export interface SilanMemoryDisclosureNoteSection {
  readonly role: SilanMemoryNoteRole;
  readonly objectId: SilanWorkObjectId;
  readonly botId: SilanBotId | null;
  readonly spaceId: SilanSpaceId | null;
  readonly noteRevision: number;
  readonly sectionId: string;
  readonly heading: string;
  readonly preview: string;
  readonly blockIds: ReadonlyArray<string>;
  readonly byteLength: number;
}

export interface SilanMemoryDisclosureSnapshot {
  readonly pinned: ReadonlyArray<SilanMemoryEntry>;
  readonly workingDefaults: ReadonlyArray<SilanWorkingDefault>;
  readonly workingRuleEntries: ReadonlyArray<SilanMemoryEntry>;
  readonly catalog: ReadonlyArray<SilanMemoryEntry>;
  readonly catalogChangedAt: ReadonlyMap<SilanMemoryId, string>;
  readonly totalCatalogCount: number;
  readonly noteSections: ReadonlyArray<SilanMemoryDisclosureNoteSection>;
  readonly botMemoryCounts: ReadonlyArray<{ readonly botId: SilanBotId; readonly count: number }>;
}

export interface SilanUpsertSuppressionInput {
  readonly scopeKind: SilanMemorySuppressionScopeKind;
  readonly scopeId: string;
  readonly ruleKey: string;
  readonly mode: SilanMemorySuppressionMode;
  readonly evidenceCutoffSequence: number;
  readonly now?: string | undefined;
}

export interface EntryRow {
  readonly position: number;
  readonly environmentId: string;
  readonly ownerScope: string;
  readonly id: string;
  readonly lineageId: string;
  readonly revision: number;
  readonly scopeKind: SilanMemoryScopeKind;
  readonly spaceId: string | null;
  readonly conversationId: string | null;
  readonly botId: string | null;
  readonly kind: SilanMemoryEntryKind;
  readonly origin: SilanMemoryEntryOrigin;
  readonly authorKind: SilanMemoryAuthor["kind"];
  readonly authorId: string | null;
  readonly authorThreadId: string | null;
  readonly status: SilanMemoryStatus;
  readonly tier: SilanMemoryProvenanceTier;
  readonly sensitivity: SilanMemorySensitivity;
  readonly confirmed: number;
  readonly pinned: number;
  readonly summary: string;
  readonly body: string;
  readonly tagsJson: string | null;
  readonly ruleKey: string | null;
  readonly ruleValue: string | null;
  readonly contextUse: SilanMemoryContextUse | null;
  readonly inferenceCategory: SilanInferenceCategory | null;
  readonly sourceKind: SilanMemorySource["kind"] | null;
  readonly sourceId: string | null;
  readonly sourceRevision: number | null;
  readonly sourceBlockId: string | null;
  readonly supportingSourceJson: string | null;
  readonly evidenceQuote: string | null;
  readonly referenceKind: SilanMemoryEntryReference["kind"] | null;
  readonly referenceId: string | null;
  readonly referenceRevision: number | null;
  readonly referenceBlockId: string | null;
  readonly validFrom: string;
  readonly validUntil: string | null;
  readonly expiresAt: string | null;
  readonly supersededBy: string | null;
  readonly conflictWithId: string | null;
  readonly consolidationBatchId: string | null;
  readonly hitCount: number;
  readonly lastUsedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SuppressionRow {
  readonly environmentId: string;
  readonly ownerScope: string;
  readonly scopeKind: SilanMemorySuppressionScopeKind;
  readonly scopeId: string;
  readonly ruleKey: string;
  readonly mode: SilanMemorySuppressionMode;
  readonly evidenceCutoffSequence: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TransitionRow {
  readonly memoryId: string;
  readonly lineageId: string;
  readonly fromMemoryId: string | null;
  readonly fromSummary: string;
  readonly userSaid: string | null;
  readonly changedAt: string;
}

export interface NoteIndexRow {
  readonly objectId: string;
  readonly noteRole: SilanMemoryNoteRole;
  readonly botId: string | null;
  readonly spaceId: string | null;
  readonly noteRevision: number;
  readonly sectionId: string;
  readonly heading: string;
  readonly preview: string;
  readonly blockIdsJson: string;
  readonly byteLength: number;
}

export type SilanMemoryPreRemovalEvent =
  | {
      readonly kind: "entry";
      readonly owner: SilanMemoryOwner;
      readonly action: "retract" | "delete" | "supersede";
      readonly row: EntryRow;
    }
  | {
      readonly kind: "blockSuppression";
      readonly owner: SilanMemoryOwner;
      readonly scopeKind: SilanMemorySuppressionScopeKind;
      readonly scopeId: string;
      readonly ruleKey: string;
    };

export type SilanMemoryPreRemovalListener = (event: SilanMemoryPreRemovalEvent) => void;

export interface SilanMemoryStoreDeps {
  readonly sql: SqlClient.SqlClient;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly readOffLimitsCategories?:
    | (() => Effect.Effect<ReadonlyArray<SilanMemoryOffLimitsCategory>>)
    | undefined;
}

export function scopeFromRow(row: EntryRow): SilanMemoryScope {
  switch (row.scopeKind) {
    case "global":
      return { kind: "global" };
    case "space":
      return { kind: "space", spaceId: SilanSpaceId.make(row.spaceId!) };
    case "conversation":
      return {
        kind: "conversation",
        conversationId: SilanConversationId.make(row.conversationId!),
        ...(row.spaceId === null ? {} : { spaceId: SilanSpaceId.make(row.spaceId) }),
      };
    case "bot":
      return { kind: "bot", botId: SilanBotId.make(row.botId!) };
    case "botInSpace":
      return {
        kind: "botInSpace",
        botId: SilanBotId.make(row.botId!),
        spaceId: SilanSpaceId.make(row.spaceId!),
      };
  }
}

export function formatMemoryScopeLabel(scope: SilanMemoryScope): string {
  switch (scope.kind) {
    case "global":
      return "global";
    case "space":
      return "space";
    case "conversation":
      return "conversation";
    case "bot":
      return `bot:${scope.botId}`;
    case "botInSpace":
      return `botInSpace:${scope.botId}`;
  }
}

export function entrySpaceId(scope: SilanMemoryScope): SilanSpaceId | null {
  switch (scope.kind) {
    case "space":
    case "botInSpace":
      return scope.spaceId;
    case "conversation":
      return scope.spaceId ?? null;
    case "global":
    case "bot":
      return null;
  }
}

export function isEntryCrossSpace(
  entry: SilanMemoryEntry,
  currentSpaceId: SilanSpaceId | null,
): boolean {
  if (entry.scope.kind !== "space" && entry.scope.kind !== "botInSpace") return false;
  return currentSpaceId === null || entry.scope.spaceId !== currentSpaceId;
}

function authorFromRow(row: EntryRow): SilanMemoryAuthor {
  switch (row.authorKind) {
    case "user":
      return { kind: "user", principalId: SilanPrincipalId.make(row.authorId!) };
    case "silan":
      return { kind: "silan" };
    case "bot":
      return {
        kind: "bot",
        botId: SilanBotId.make(row.authorId!),
        ...(row.authorThreadId === null
          ? {}
          : { sourceThreadId: ThreadId.make(row.authorThreadId) }),
      };
    case "system":
      return { kind: "system" };
  }
}

export function entryFromRow(row: EntryRow): SilanMemoryEntry {
  const tags = row.tagsJson === null ? undefined : decodeTags(row.tagsJson);
  const supportingSources =
    row.supportingSourceJson === null ? undefined : decodeSources(row.supportingSourceJson);
  const scope = scopeFromRow(row);
  const scopeReason = deriveSilanMemoryScopeReason({
    scope,
    status: row.status,
    origin: row.origin,
    kind: row.kind,
    sensitivity: row.sensitivity,
    ...(tags && tags.length > 0 ? { tags } : {}),
    ...(row.inferenceCategory !== null ? { inferenceCategory: row.inferenceCategory } : {}),
  });
  return decodeEntry({
    id: SilanMemoryId.make(row.id),
    lineageId: SilanMemoryId.make(row.lineageId),
    environmentId: EnvironmentId.make(row.environmentId),
    ownerScope: SilanScopeId.make(row.ownerScope),
    revision: SilanRevision.make(row.revision),
    scope,
    conversationId:
      row.conversationId === null ? null : SilanConversationId.make(row.conversationId),
    kind: row.kind,
    origin: row.origin,
    author: authorFromRow(row),
    status: row.status,
    tier: row.tier,
    sensitivity: row.sensitivity,
    confirmed: row.confirmed === 1,
    pinned: row.pinned === 1,
    summary: row.summary,
    body: row.body,
    ...(tags && tags.length > 0 ? { tags } : {}),
    ...(row.ruleKey !== null ? { ruleKey: row.ruleKey } : {}),
    ...(row.ruleValue !== null ? { ruleValue: row.ruleValue } : {}),
    ...(row.contextUse !== null ? { contextUse: row.contextUse } : {}),
    ...(row.inferenceCategory !== null ? { inferenceCategory: row.inferenceCategory } : {}),
    source:
      row.sourceKind !== null && row.sourceId !== null && row.sourceRevision !== null
        ? {
            kind: row.sourceKind,
            id: row.sourceId,
            revision: SilanRevision.make(row.sourceRevision),
            ...(row.sourceBlockId !== null
              ? { blockId: SilanNoteBlockId.make(row.sourceBlockId) }
              : {}),
          }
        : null,
    ...(supportingSources && supportingSources.length > 0 ? { supportingSources } : {}),
    evidenceQuote: row.evidenceQuote,
    reference:
      row.referenceKind !== null && row.referenceId !== null && row.referenceRevision !== null
        ? {
            kind: row.referenceKind,
            id: row.referenceId,
            revision: SilanRevision.make(row.referenceRevision),
            ...(row.referenceBlockId !== null
              ? { blockId: SilanNoteBlockId.make(row.referenceBlockId) }
              : {}),
          }
        : null,
    validFrom: IsoDateTime.make(row.validFrom),
    validUntil: row.validUntil === null ? null : IsoDateTime.make(row.validUntil),
    expiresAt: row.expiresAt === null ? null : IsoDateTime.make(row.expiresAt),
    scopeReason,
    supersededBy: row.supersededBy === null ? null : SilanMemoryId.make(row.supersededBy),
    conflictWithId: row.conflictWithId === null ? null : SilanMemoryId.make(row.conflictWithId),
    consolidationBatchId: row.consolidationBatchId,
    hitCount: row.hitCount,
    lastUsedAt: row.lastUsedAt === null ? null : IsoDateTime.make(row.lastUsedAt),
    createdAt: IsoDateTime.make(row.createdAt),
    updatedAt: IsoDateTime.make(row.updatedAt),
  });
}

export function decomposeScope(
  scope: SilanMemoryScope,
  fallbackConversationId: SilanConversationId | null,
): {
  readonly scopeKind: SilanMemoryScopeKind;
  readonly spaceId: SilanSpaceId | null;
  readonly conversationId: SilanConversationId | null;
  readonly botId: SilanBotId | null;
} {
  switch (scope.kind) {
    case "global":
      return {
        scopeKind: "global",
        spaceId: null,
        conversationId: fallbackConversationId,
        botId: null,
      };
    case "space":
      return {
        scopeKind: "space",
        spaceId: scope.spaceId,
        conversationId: fallbackConversationId,
        botId: null,
      };
    case "conversation":
      return {
        scopeKind: "conversation",
        spaceId: scope.spaceId ?? null,
        conversationId: scope.conversationId,
        botId: null,
      };
    case "bot":
      return {
        scopeKind: "bot",
        spaceId: null,
        conversationId: fallbackConversationId,
        botId: scope.botId,
      };
    case "botInSpace":
      return {
        scopeKind: "botInSpace",
        spaceId: scope.spaceId,
        conversationId: fallbackConversationId,
        botId: scope.botId,
      };
  }
}

export function decomposeAuthor(author: SilanMemoryAuthor): {
  readonly authorKind: SilanMemoryAuthor["kind"];
  readonly authorId: string | null;
  readonly authorThreadId: string | null;
} {
  switch (author.kind) {
    case "user":
      return { authorKind: "user", authorId: author.principalId, authorThreadId: null };
    case "silan":
      return { authorKind: "silan", authorId: null, authorThreadId: null };
    case "bot":
      return {
        authorKind: "bot",
        authorId: author.botId,
        authorThreadId: author.sourceThreadId ?? null,
      };
    case "system":
      return { authorKind: "system", authorId: null, authorThreadId: null };
  }
}

export function transitionFromRow(row: TransitionRow): SilanMemoryTransition {
  return decodeTransition({
    memoryId: SilanMemoryId.make(row.memoryId),
    lineageId: SilanMemoryId.make(row.lineageId),
    fromMemoryId: row.fromMemoryId === null ? null : SilanMemoryId.make(row.fromMemoryId),
    fromSummary: row.fromSummary,
    userSaid: row.userSaid,
    changedAt: IsoDateTime.make(row.changedAt),
  });
}

export function normalizeEvidenceQuote(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length <= SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH) return trimmed;
  return summarizeSilanMemoryBody(trimmed, SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH);
}

export function normalizeTransitionUserSaid(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length <= SILAN_MEMORY_TRANSITION_USER_SAID_MAX_LENGTH) return trimmed;
  return summarizeSilanMemoryBody(trimmed, SILAN_MEMORY_TRANSITION_USER_SAID_MAX_LENGTH);
}

export function sameScope(a: SilanMemoryScope, b: SilanMemoryScope): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "global":
      return true;
    case "space":
      return b.kind === "space" && a.spaceId === b.spaceId;
    case "conversation":
      return (
        b.kind === "conversation" &&
        a.conversationId === b.conversationId &&
        (a.spaceId ?? null) === (b.spaceId ?? null)
      );
    case "bot":
      return b.kind === "bot" && a.botId === b.botId;
    case "botInSpace":
      return b.kind === "botInSpace" && a.botId === b.botId && a.spaceId === b.spaceId;
  }
}

export function validateKindAndRule(
  kind: SilanMemoryEntryKind,
  ruleKey: SilanWorkingRuleKey | undefined,
  ruleValue: SilanWorkingRuleValue | undefined,
): boolean {
  if (kind === "workingRule") {
    return (
      ruleKey !== undefined && ruleValue !== undefined && isWorkingRuleValue(ruleKey, ruleValue)
    );
  }
  return ruleKey === undefined && ruleValue === undefined;
}
