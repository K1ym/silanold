import { IsoDateTime } from "@t3tools/contracts";
import { SilanMemoryId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import {
  SILAN_TEMPORAL_UNDO_WINDOW_MS,
  SilanMemoryRecurrence,
  SilanMemoryReminderPayload,
  SilanMemoryTemporalFacet,
  type SilanBotMemoryTemporal,
  type SilanMemoryReminderState,
  type SilanMemoryTimeStatus,
} from "@t3tools/contracts/silan/temporal";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import type { EntryRow } from "./store/types.ts";
import { isTemporalOverdue } from "./temporalRecurrence.ts";

export interface TemporalRow {
  readonly environmentId: string;
  readonly ownerScope: string;
  readonly lineageId: string;
  readonly timeStatus: SilanMemoryTimeStatus;
  readonly startAt: string | null;
  readonly endAt: string | null;
  readonly dueAt: string | null;
  readonly allDay: number;
  readonly timezone: string;
  readonly fuzzyWhen: string | null;
  readonly recurrenceJson: string | null;
  readonly nextStep: string | null;
  readonly remindAt: string | null;
  readonly snoozedUntil: string | null;
  readonly nextRemindAt: string | null;
  readonly reminderState: SilanMemoryReminderState;
  readonly lastFiredAt: string | null;
  readonly completedAt: string | null;
  readonly occurrenceIndex: number;
  readonly prevSnapshotJson: string | null;
  readonly migratedFromSpaceId: string | null;
  readonly sortAt: string | null;
  readonly updatedAt: string;
}

export interface JoinedAgendaRow extends EntryRow {
  readonly temporalLineageId: string;
  readonly temporalTimeStatus: SilanMemoryTimeStatus;
  readonly temporalStartAt: string | null;
  readonly temporalEndAt: string | null;
  readonly temporalDueAt: string | null;
  readonly temporalAllDay: number;
  readonly temporalTimezone: string;
  readonly temporalFuzzyWhen: string | null;
  readonly temporalRecurrenceJson: string | null;
  readonly temporalNextStep: string | null;
  readonly temporalRemindAt: string | null;
  readonly temporalSnoozedUntil: string | null;
  readonly temporalNextRemindAt: string | null;
  readonly temporalReminderState: SilanMemoryReminderState;
  readonly temporalLastFiredAt: string | null;
  readonly temporalCompletedAt: string | null;
  readonly temporalOccurrenceIndex: number;
  readonly temporalPrevSnapshotJson: string | null;
  readonly temporalMigratedFromSpaceId: string | null;
  readonly temporalSortAt: string | null;
  readonly temporalUpdatedAt: string;
  readonly spaceTitle: string | null;
}

const UndoStateSchema = Schema.Struct({
  timeStatus: Schema.Literals(["todo", "in_progress", "done", "cancelled"]),
  startAt: Schema.NullOr(Schema.String),
  endAt: Schema.NullOr(Schema.String),
  dueAt: Schema.NullOr(Schema.String),
  allDay: Schema.Number,
  timezone: Schema.String,
  fuzzyWhen: Schema.NullOr(Schema.String),
  recurrenceJson: Schema.NullOr(Schema.String),
  nextStep: Schema.NullOr(Schema.String),
  remindAt: Schema.NullOr(Schema.String),
  snoozedUntil: Schema.NullOr(Schema.String),
  nextRemindAt: Schema.NullOr(Schema.String),
  reminderState: Schema.Literals(["none", "armed", "fired", "snoozed", "dismissed"]),
  lastFiredAt: Schema.NullOr(Schema.String),
  completedAt: Schema.NullOr(Schema.String),
  occurrenceIndex: Schema.Number,
  sortAt: Schema.NullOr(Schema.String),
});

const UndoSnapshotSchema = Schema.Struct({
  undoId: Schema.String,
  expiresAt: Schema.String,
  previous: UndoStateSchema,
});
export type UndoSnapshot = typeof UndoSnapshotSchema.Type;

const recurrenceJsonSchema = Schema.fromJsonString(SilanMemoryRecurrence);
const decodeRecurrenceJson = Schema.decodeUnknownSync(recurrenceJsonSchema);
export const encodeRecurrenceJson = Schema.encodeSync(recurrenceJsonSchema);
const undoSnapshotJsonSchema = Schema.fromJsonString(UndoSnapshotSchema);
export const decodeUndoSnapshotOption = Schema.decodeUnknownOption(undoSnapshotJsonSchema);
export const encodeUndoSnapshot = Schema.encodeSync(undoSnapshotJsonSchema);
const decodeFacet = Schema.decodeUnknownSync(SilanMemoryTemporalFacet);
export const decodeReminderPayload = Schema.decodeUnknownSync(SilanMemoryReminderPayload);

export function facetFromRow(row: TemporalRow, nowIso: string): SilanMemoryTemporalFacet {
  const recurrence = row.recurrenceJson !== null ? decodeRecurrenceJson(row.recurrenceJson) : null;
  return decodeFacet({
    lineageId: SilanMemoryId.make(row.lineageId),
    timeStatus: row.timeStatus,
    startAt: row.startAt !== null ? IsoDateTime.make(row.startAt) : null,
    endAt: row.endAt !== null ? IsoDateTime.make(row.endAt) : null,
    dueAt: row.dueAt !== null ? IsoDateTime.make(row.dueAt) : null,
    allDay: row.allDay === 1,
    timezone: row.timezone,
    fuzzyWhen: row.fuzzyWhen,
    recurrence,
    nextStep: row.nextStep,
    remindAt: row.remindAt !== null ? IsoDateTime.make(row.remindAt) : null,
    snoozedUntil: row.snoozedUntil !== null ? IsoDateTime.make(row.snoozedUntil) : null,
    nextRemindAt: row.nextRemindAt !== null ? IsoDateTime.make(row.nextRemindAt) : null,
    reminderState: row.reminderState,
    lastFiredAt: row.lastFiredAt !== null ? IsoDateTime.make(row.lastFiredAt) : null,
    completedAt: row.completedAt !== null ? IsoDateTime.make(row.completedAt) : null,
    occurrenceIndex: row.occurrenceIndex,
    migratedFromSpaceId:
      row.migratedFromSpaceId !== null ? SilanSpaceId.make(row.migratedFromSpaceId) : null,
    sortAt: row.sortAt !== null ? IsoDateTime.make(row.sortAt) : null,
    updatedAt: IsoDateTime.make(row.updatedAt),
    overdue: isTemporalOverdue(
      {
        timeStatus: row.timeStatus,
        startAt: row.startAt,
        endAt: row.endAt,
        dueAt: row.dueAt,
      },
      nowIso,
    ),
  });
}

export function temporalRowFromJoined(row: JoinedAgendaRow): TemporalRow {
  return {
    environmentId: row.environmentId,
    ownerScope: row.ownerScope,
    lineageId: row.temporalLineageId,
    timeStatus: row.temporalTimeStatus,
    startAt: row.temporalStartAt,
    endAt: row.temporalEndAt,
    dueAt: row.temporalDueAt,
    allDay: row.temporalAllDay,
    timezone: row.temporalTimezone,
    fuzzyWhen: row.temporalFuzzyWhen,
    recurrenceJson: row.temporalRecurrenceJson,
    nextStep: row.temporalNextStep,
    remindAt: row.temporalRemindAt,
    snoozedUntil: row.temporalSnoozedUntil,
    nextRemindAt: row.temporalNextRemindAt,
    reminderState: row.temporalReminderState,
    lastFiredAt: row.temporalLastFiredAt,
    completedAt: row.temporalCompletedAt,
    occurrenceIndex: row.temporalOccurrenceIndex,
    prevSnapshotJson: row.temporalPrevSnapshotJson,
    migratedFromSpaceId: row.temporalMigratedFromSpaceId,
    sortAt: row.temporalSortAt,
    updatedAt: row.temporalUpdatedAt,
  };
}

export function toBotMemoryTemporal(facet: SilanMemoryTemporalFacet): SilanBotMemoryTemporal {
  return {
    timeStatus: facet.timeStatus,
    startAt: facet.startAt,
    endAt: facet.endAt,
    dueAt: facet.dueAt,
    allDay: facet.allDay,
    timezone: facet.timezone,
    fuzzyWhen: facet.fuzzyWhen,
    recurrence: facet.recurrence,
    nextStep: facet.nextStep,
    completedAt: facet.completedAt,
    overdue: facet.overdue,
  };
}

export function normalizeOptionalTemporalText(
  value: string | null | undefined,
  maxLength: number,
): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return trimmed.length <= maxLength ? trimmed : trimmed.slice(0, maxLength).trimEnd();
}

export function normalizeIsoToUtc(value: string): string | null {
  const parsed = DateTime.make(value);
  return Option.isSome(parsed) ? DateTime.formatIso(parsed.value) : null;
}

export function captureUndoSnapshot(
  row: TemporalRow,
  undoId: string,
  nowIso: string,
): UndoSnapshot {
  const expiresAt = DateTime.formatIso(
    DateTime.makeUnsafe(Date.parse(nowIso) + SILAN_TEMPORAL_UNDO_WINDOW_MS),
  );
  return {
    undoId,
    expiresAt,
    previous: {
      timeStatus: row.timeStatus,
      startAt: row.startAt,
      endAt: row.endAt,
      dueAt: row.dueAt,
      allDay: row.allDay,
      timezone: row.timezone,
      fuzzyWhen: row.fuzzyWhen,
      recurrenceJson: row.recurrenceJson,
      nextStep: row.nextStep,
      remindAt: row.remindAt,
      snoozedUntil: row.snoozedUntil,
      nextRemindAt: row.nextRemindAt,
      reminderState: row.reminderState,
      lastFiredAt: row.lastFiredAt,
      completedAt: row.completedAt,
      occurrenceIndex: row.occurrenceIndex,
      sortAt: row.sortAt,
    },
  };
}

export function makeTemporalSqlColumns(sql: SqlClient.SqlClient) {
  const entryColumns = sql`
    e.position,
    e.environment_id AS environmentId,
    e.owner_scope AS ownerScope,
    e.memory_id AS id,
    e.lineage_id AS lineageId,
    e.revision,
    e.scope_kind AS scopeKind,
    e.space_id AS spaceId,
    e.conversation_id AS conversationId,
    e.bot_id AS botId,
    e.kind,
    e.origin,
    e.author_kind AS authorKind,
    e.author_id AS authorId,
    e.author_thread_id AS authorThreadId,
    e.status,
    e.tier,
    e.sensitivity,
    e.confirmed,
    e.pinned,
    e.summary,
    e.body,
    e.tags_json AS tagsJson,
    e.rule_key AS ruleKey,
    e.rule_value AS ruleValue,
    e.context_use AS contextUse,
    e.inference_category AS inferenceCategory,
    e.source_kind AS sourceKind,
    e.source_id AS sourceId,
    e.source_revision AS sourceRevision,
    e.source_block_id AS sourceBlockId,
    e.supporting_source_json AS supportingSourceJson,
    e.evidence_quote AS evidenceQuote,
    e.reference_kind AS referenceKind,
    e.reference_id AS referenceId,
    e.reference_revision AS referenceRevision,
    e.reference_block_id AS referenceBlockId,
    e.valid_from AS validFrom,
    e.valid_until AS validUntil,
    e.expires_at AS expiresAt,
    e.superseded_by AS supersededBy,
    e.conflict_with_id AS conflictWithId,
    e.consolidation_batch_id AS consolidationBatchId,
    e.hit_count AS hitCount,
    e.last_used_at AS lastUsedAt,
    e.created_at AS createdAt,
    e.updated_at AS updatedAt
  `;
  const temporalColumns = sql`
    t.environment_id AS environmentId,
    t.owner_scope AS ownerScope,
    t.lineage_id AS lineageId,
    t.time_status AS timeStatus,
    t.start_at AS startAt,
    t.end_at AS endAt,
    t.due_at AS dueAt,
    t.all_day AS allDay,
    t.timezone,
    t.fuzzy_when AS fuzzyWhen,
    t.recurrence_json AS recurrenceJson,
    t.next_step AS nextStep,
    t.remind_at AS remindAt,
    t.snoozed_until AS snoozedUntil,
    t.next_remind_at AS nextRemindAt,
    t.reminder_state AS reminderState,
    t.last_fired_at AS lastFiredAt,
    t.completed_at AS completedAt,
    t.occurrence_index AS occurrenceIndex,
    t.prev_snapshot_json AS prevSnapshotJson,
    t.migrated_from_space_id AS migratedFromSpaceId,
    t.sort_at AS sortAt,
    t.updated_at AS updatedAt
  `;
  const joinedTemporalColumns = sql`
    t.lineage_id AS temporalLineageId,
    t.time_status AS temporalTimeStatus,
    t.start_at AS temporalStartAt,
    t.end_at AS temporalEndAt,
    t.due_at AS temporalDueAt,
    t.all_day AS temporalAllDay,
    t.timezone AS temporalTimezone,
    t.fuzzy_when AS temporalFuzzyWhen,
    t.recurrence_json AS temporalRecurrenceJson,
    t.next_step AS temporalNextStep,
    t.remind_at AS temporalRemindAt,
    t.snoozed_until AS temporalSnoozedUntil,
    t.next_remind_at AS temporalNextRemindAt,
    t.reminder_state AS temporalReminderState,
    t.last_fired_at AS temporalLastFiredAt,
    t.completed_at AS temporalCompletedAt,
    t.occurrence_index AS temporalOccurrenceIndex,
    t.prev_snapshot_json AS temporalPrevSnapshotJson,
    t.migrated_from_space_id AS temporalMigratedFromSpaceId,
    t.sort_at AS temporalSortAt,
    t.updated_at AS temporalUpdatedAt,
    sp.title AS spaceTitle
  `;
  return { entryColumns, temporalColumns, joinedTemporalColumns };
}
