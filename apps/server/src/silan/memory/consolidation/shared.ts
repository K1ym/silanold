import { EnvironmentId, IsoDateTime } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanMemoryId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
  silanInferenceCategories,
} from "@t3tools/contracts/silan/domain";
import {
  SilanMemoryConsolidationBatch,
  SilanMemoryConsolidationBatchId,
  SilanMemoryConsolidationDailyUsage,
  SilanMemoryConsolidationOperation,
  SilanMemoryRestorationId,
  SilanMemoryRestorationRecord,
  type SilanMemoryConsolidationMode,
  type SilanMemoryConsolidationStatus,
  type SilanMemoryConsolidationTrigger,
  type SilanMemoryRestorationAttemptedAction,
} from "@t3tools/contracts/silan/memory";
import * as Schema from "effect/Schema";

import type { EntryRow, SilanMemoryOwner } from "../store/types.ts";

const SerializedEntryRowSchema = Schema.Struct({
  environmentId: Schema.String,
  ownerScope: Schema.String,
  id: Schema.String,
  lineageId: Schema.String,
  revision: Schema.Number,
  scopeKind: Schema.Literals(["global", "space", "conversation", "bot", "botInSpace"]),
  spaceId: Schema.NullOr(Schema.String),
  conversationId: Schema.NullOr(Schema.String),
  botId: Schema.NullOr(Schema.String),
  kind: Schema.Literals(["fact", "preference", "workingRule", "commemorative", "witness", "skill"]),
  origin: Schema.Literals([
    "userStated",
    "silanInferred",
    "thirdPartyClaim",
    "botObserved",
    "consolidated",
  ]),
  authorKind: Schema.Literals(["user", "silan", "bot", "system"]),
  authorId: Schema.NullOr(Schema.String),
  authorThreadId: Schema.NullOr(Schema.String),
  status: Schema.Literals([
    "candidate",
    "active",
    "paused",
    "superseded",
    "retracted",
    "invalidated",
  ]),
  tier: Schema.optionalKey(Schema.Literals(["stated", "claimed", "inferred"])),
  sensitivity: Schema.Literals(["standard", "sensitive", "commemorative"]),
  confirmed: Schema.Number,
  pinned: Schema.Number,
  summary: Schema.String,
  body: Schema.String,
  tagsJson: Schema.NullOr(Schema.String),
  ruleKey: Schema.NullOr(Schema.String),
  ruleValue: Schema.NullOr(Schema.String),
  contextUse: Schema.NullOr(Schema.Literals(["onRequest", "privateDefault"])),
  inferenceCategory: Schema.NullOr(Schema.Literals(silanInferenceCategories)),
  sourceKind: Schema.NullOr(
    Schema.Literals(["userMessage", "workResult", "workVerification", "note"]),
  ),
  sourceId: Schema.NullOr(Schema.String),
  sourceRevision: Schema.NullOr(Schema.Number),
  sourceBlockId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  supportingSourceJson: Schema.NullOr(Schema.String),
  evidenceQuote: Schema.NullOr(Schema.String),
  referenceKind: Schema.NullOr(Schema.Literals(["space", "matter", "object", "note"])),
  referenceId: Schema.NullOr(Schema.String),
  referenceRevision: Schema.NullOr(Schema.Number),
  referenceBlockId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  validFrom: Schema.String,
  validUntil: Schema.NullOr(Schema.String),
  expiresAt: Schema.NullOr(Schema.String),
  supersededBy: Schema.NullOr(Schema.String),
  conflictWithId: Schema.NullOr(Schema.String),
  consolidationBatchId: Schema.NullOr(Schema.String),
  hitCount: Schema.Number,
  lastUsedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
type SerializedEntryRow = typeof SerializedEntryRowSchema.Type;

const ConsolidationSnapshotSchema = Schema.Struct({
  memoryId: Schema.String,
  before: Schema.NullOr(SerializedEntryRowSchema),
  after: Schema.NullOr(SerializedEntryRowSchema),
});
export type ConsolidationSnapshot = typeof ConsolidationSnapshotSchema.Type;

const operationsJsonSchema = Schema.fromJsonString(Schema.Array(SilanMemoryConsolidationOperation));
export const encodeOperations = Schema.encodeSync(operationsJsonSchema);
const decodeOperations = Schema.decodeUnknownSync(operationsJsonSchema);

const snapshotsJsonSchema = Schema.fromJsonString(Schema.Array(ConsolidationSnapshotSchema));
export const encodeSnapshots = Schema.encodeSync(snapshotsJsonSchema);
export const decodeSnapshots = Schema.decodeUnknownSync(snapshotsJsonSchema);

const decodeBatch = Schema.decodeUnknownSync(SilanMemoryConsolidationBatch);
export const decodeDailyUsage = Schema.decodeUnknownSync(SilanMemoryConsolidationDailyUsage);
const decodeRestoration = Schema.decodeUnknownSync(SilanMemoryRestorationRecord);

export interface BatchRow {
  readonly position: number;
  readonly batchId: string;
  readonly environmentId: string;
  readonly ownerScope: string;
  readonly trigger: SilanMemoryConsolidationTrigger;
  readonly mode: SilanMemoryConsolidationMode;
  readonly status: SilanMemoryConsolidationStatus;
  readonly scopeKind: "global" | "space" | null;
  readonly spaceId: string | null;
  readonly conversationId: string | null;
  readonly summary: string;
  readonly operationsJson: string;
  readonly snapshotsJson: string;
  readonly model: string | null;
  readonly usageDay: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
  readonly createdAt: string;
  readonly undoneAt: string | null;
}

export interface RestorationRow {
  readonly position: number;
  readonly restorationId: string;
  readonly environmentId: string;
  readonly ownerScope: string;
  readonly conversationId: string | null;
  readonly runId: string | null;
  readonly memoryId: string;
  readonly lineageId: string;
  readonly restoredRevision: number;
  readonly previousStatus: EntryRow["status"];
  readonly attemptedAction: SilanMemoryRestorationAttemptedAction;
  readonly reason: string;
  readonly memorySummary: string;
  readonly memoryBody: string;
  readonly acknowledgedAt: string | null;
  readonly createdAt: string;
}

export interface RunMemoryGuard {
  readonly runId?: SilanRunId | undefined;
  readonly startedAt: string;
  readonly capturedBeforeRows: Map<SilanMemoryId, EntryRow>;
  readonly capturedBlockSuppressions: Set<string>;
  readonly clientIntentionalRemovals: Set<string>;
  readonly authorizedRetractIds: Set<SilanMemoryId>;
  readonly authorizeRetraction: (memoryId: SilanMemoryId) => void;
  readonly release: () => void;
}

export type IdleConsolidationEligibility =
  | { readonly eligible: true; readonly latestOrdinal: number }
  | { readonly eligible: false; readonly retryAfterMs: number; readonly skip?: true };

export function serializeRow(row: EntryRow): SerializedEntryRow {
  const { position: _position, ...rest } = row;
  return { ...rest };
}

export function rowMatchesSnapshot(current: EntryRow, expected: SerializedEntryRow): boolean {
  return (
    current.lineageId === expected.lineageId &&
    current.revision === expected.revision &&
    current.scopeKind === expected.scopeKind &&
    current.spaceId === expected.spaceId &&
    current.conversationId === expected.conversationId &&
    current.botId === expected.botId &&
    current.kind === expected.kind &&
    current.origin === expected.origin &&
    current.status === expected.status &&
    (expected.tier === undefined || current.tier === expected.tier) &&
    current.sensitivity === expected.sensitivity &&
    current.confirmed === expected.confirmed &&
    current.pinned === expected.pinned &&
    current.summary === expected.summary &&
    current.body === expected.body &&
    current.supersededBy === expected.supersededBy &&
    current.conflictWithId === expected.conflictWithId &&
    current.consolidationBatchId === expected.consolidationBatchId &&
    current.validUntil === expected.validUntil &&
    current.expiresAt === expected.expiresAt &&
    current.updatedAt === expected.updatedAt
  );
}

export function batchFromRow(row: BatchRow): SilanMemoryConsolidationBatch {
  const operations = decodeOperations(row.operationsJson);
  const snapshots = decodeSnapshots(row.snapshotsJson);
  const touchedMemoryIds = [...new Set(snapshots.map((item) => SilanMemoryId.make(item.memoryId)))];
  return decodeBatch({
    position: row.position,
    batchId: SilanMemoryConsolidationBatchId.make(row.batchId),
    environmentId: EnvironmentId.make(row.environmentId),
    ownerScope: SilanScopeId.make(row.ownerScope),
    trigger: row.trigger,
    mode: row.mode,
    status: row.status,
    scope:
      row.scopeKind === "global"
        ? { kind: "global" }
        : row.scopeKind === "space" && row.spaceId !== null
          ? { kind: "space", spaceId: SilanSpaceId.make(row.spaceId) }
          : null,
    conversationId:
      row.conversationId === null ? null : SilanConversationId.make(row.conversationId),
    summary: row.summary,
    operations,
    touchedMemoryIds,
    model: row.model,
    usageDay: row.usageDay,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    costUsd: row.costUsd,
    createdAt: IsoDateTime.make(row.createdAt),
    undoneAt: row.undoneAt === null ? null : IsoDateTime.make(row.undoneAt),
  });
}

export function restorationFromRow(row: RestorationRow): SilanMemoryRestorationRecord {
  return decodeRestoration({
    position: row.position,
    restorationId: SilanMemoryRestorationId.make(row.restorationId),
    environmentId: EnvironmentId.make(row.environmentId),
    ownerScope: SilanScopeId.make(row.ownerScope),
    conversationId:
      row.conversationId === null ? null : SilanConversationId.make(row.conversationId),
    runId: row.runId === null ? null : SilanRunId.make(row.runId),
    memoryId: SilanMemoryId.make(row.memoryId),
    lineageId: SilanMemoryId.make(row.lineageId),
    restoredRevision: SilanRevision.make(row.restoredRevision),
    previousStatus: row.previousStatus,
    attemptedAction: row.attemptedAction,
    reason: row.reason,
    memorySummary: row.memorySummary,
    memoryBody: row.memoryBody,
    acknowledgedAt: row.acknowledgedAt === null ? null : IsoDateTime.make(row.acknowledgedAt),
    createdAt: IsoDateTime.make(row.createdAt),
  });
}

export function ownerBucketKey(owner: SilanMemoryOwner): string {
  return `${owner.environmentId}\0${owner.ownerScope}`;
}

export function suppressionKey(scopeKind: string, scopeId: string, ruleKey: string): string {
  return `${scopeKind}\0${scopeId}\0${ruleKey}`;
}

export function buildDeterministicSummary(
  operations: ReadonlyArray<SilanMemoryConsolidationOperation>,
): string {
  const counts = {
    dedupe: 0,
    flagConflict: 0,
    pauseExpired: 0,
    ftsRepaired: 0,
    ftsRemoved: 0,
  };
  for (const op of operations) {
    if (op.op === "dedupe") counts.dedupe += op.supersededIds.length;
    else if (op.op === "flagConflict") counts.flagConflict += 1;
    else if (op.op === "pauseExpired") counts.pauseExpired += 1;
    else if (op.op === "syncFts") {
      counts.ftsRepaired += op.repairedCount;
      counts.ftsRemoved += op.removedCount;
    }
  }
  const parts: string[] = [];
  if (counts.dedupe > 0) parts.push(`deduped ${counts.dedupe}`);
  if (counts.flagConflict > 0) parts.push(`flagged ${counts.flagConflict} conflict(s)`);
  if (counts.pauseExpired > 0) parts.push(`paused ${counts.pauseExpired} expired`);
  if (counts.ftsRepaired > 0 || counts.ftsRemoved > 0) {
    parts.push(`synced FTS (+${counts.ftsRepaired}/-${counts.ftsRemoved})`);
  }
  return parts.length > 0 ? parts.join(", ") : "No deterministic memory changes needed.";
}

export function buildLlmSummary(
  draftSummary: string,
  operations: ReadonlyArray<SilanMemoryConsolidationOperation>,
): string {
  if (draftSummary.length > 0) return draftSummary;
  if (operations.length === 0) return "No consolidation changes proposed.";
  const merges = operations.filter((op) => op.op === "merge").length;
  const rewrites = operations.filter((op) => op.op === "rewrite").length;
  const retires = operations.filter((op) => op.op === "proposeRetire").length;
  const conflicts = operations.filter((op) => op.op === "flagConflict").length;
  const parts: string[] = [];
  if (merges > 0) parts.push(`merged ${merges}`);
  if (rewrites > 0) parts.push(`rewrote ${rewrites}`);
  if (retires > 0) parts.push(`proposed retiring ${retires}`);
  if (conflicts > 0) parts.push(`flagged ${conflicts} conflict(s)`);
  return parts.join(", ");
}
