import * as Schema from "effect/Schema";

import type {
  SilanCanvasDocument,
  SilanHalfStepMarginNote,
  SilanLinkBookmarkInput,
  SilanMemoryEntry,
  SilanReversibleRevision,
  SilanStreamTurnItem,
  SilanTopicItem,
} from "./silanStreamBridge.ts";

export interface SilanDeskOfflineReturnSummary {
  readonly awayDays: number;
  readonly owedLine: string;
  readonly newConditionLine: string;
  readonly waitingDecisionLine: string;
}

export interface SilanDeskBootstrapPayload {
  readonly version: "1.2.1";
  readonly activeTopicId: string;
  readonly selectedModel: string;
  readonly models: readonly string[];
  readonly topics: readonly SilanTopicItem[];
  readonly turns: readonly SilanStreamTurnItem[];
  readonly canvasDocument: SilanCanvasDocument;
  readonly memories: readonly SilanMemoryEntry[];
  readonly offlineReturnSummary: SilanDeskOfflineReturnSummary | null;
}

const SilanDeskTurnRequestSchema = Schema.Struct({
  topicId: Schema.optionalKey(Schema.String),
  text: Schema.String,
  model: Schema.optionalKey(Schema.String),
  files: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type SilanDeskTurnRequest = typeof SilanDeskTurnRequestSchema.Type;
export const decodeDeskTurnRequest = Schema.decodeUnknownResult(SilanDeskTurnRequestSchema);

const SilanReversibleRevisionSchema = Schema.Struct({
  id: Schema.String,
  folioId: Schema.optionalKey(Schema.String),
  leadText: Schema.String,
  deletedText: Schema.String,
  insertedText: Schema.String,
  tailText: Schema.String,
  provenanceLabel: Schema.String,
  sourceExcerpt: Schema.String,
  status: Schema.Literals(["applied", "reverted", "retained"]),
  showSource: Schema.Boolean,
  rejectedCount: Schema.Number,
});

const SilanHalfStepMarginNoteSchema = Schema.Struct({
  id: Schema.String,
  summary: Schema.String,
  detail: Schema.String,
  status: Schema.Literals(["pending", "kept", "reverted", "archived"]),
  glancePassCount: Schema.Number,
});

const SilanDeskCanvasRequestSchema = Schema.Struct({
  topicId: Schema.optionalKey(Schema.String),
  revision: Schema.optionalKey(SilanReversibleRevisionSchema),
  halfStepNote: Schema.optionalKey(SilanHalfStepMarginNoteSchema),
});
export interface SilanDeskCanvasRequest {
  readonly topicId?: string | undefined;
  readonly revision?: SilanReversibleRevision | undefined;
  readonly halfStepNote?: SilanHalfStepMarginNote | undefined;
}
export const decodeDeskCanvasRequest = Schema.decodeUnknownResult(SilanDeskCanvasRequestSchema);

const SilanDeskMemoryRequestSchema = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("delete"),
    memoryId: Schema.String,
  }),
  Schema.Struct({
    action: Schema.Literal("amend"),
    sentence: Schema.String,
  }),
]);
export type SilanDeskMemoryRequest = typeof SilanDeskMemoryRequestSchema.Type;
export const decodeDeskMemoryRequest = Schema.decodeUnknownResult(SilanDeskMemoryRequestSchema);

const SilanDeskImportLegacyRequestSchema = Schema.Struct({
  sqlitePath: Schema.String,
});
export type SilanDeskImportLegacyRequest = typeof SilanDeskImportLegacyRequestSchema.Type;
export const decodeDeskImportLegacyRequest = Schema.decodeUnknownResult(
  SilanDeskImportLegacyRequestSchema,
);

export type SilanDeskTurnSseEvent =
  | {
      readonly event: "turn-start";
      readonly data: {
        readonly turnId: string;
        readonly userText?: string | undefined;
        readonly userBookmark?: SilanLinkBookmarkInput | undefined;
        readonly userFiles?: readonly string[] | undefined;
      };
    }
  | {
      readonly event: "openui-line";
      readonly data: {
        readonly turnId: string;
        readonly line: string;
        readonly openuiLang: string;
      };
    }
  | {
      readonly event: "canvas-update";
      readonly data: {
        readonly canvasDocument: SilanCanvasDocument;
      };
    }
  | {
      readonly event: "memory-update";
      readonly data: {
        readonly memories: readonly SilanMemoryEntry[];
      };
    }
  | {
      readonly event: "turn-done";
      readonly data: {
        readonly turnId: string;
        readonly turn: SilanStreamTurnItem;
      };
    };

export interface SilanDeskLegacyImportResult {
  readonly ok: true;
  readonly importedSources: number;
  readonly importedStated: number;
  readonly importedInferred: number;
  readonly filteredRetracted: number;
}

export class SilanDeskValidationError extends Schema.TaggedError<SilanDeskValidationError>()(
  "SilanDeskValidationError",
  {
    field: Schema.String,
  },
) {
  override get message(): string {
    return `Invalid desk request field '${this.field}'.`;
  }
}

export class SilanDeskLegacyImportError extends Schema.TaggedError<SilanDeskLegacyImportError>()(
  "SilanDeskLegacyImportError",
  {
    reason: Schema.Literals(["invalid_path", "file_not_found", "sqlite_read_failed"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Legacy state import failed (${this.reason}).`;
  }
}

export class SilanDeskPersistenceError extends Schema.TaggedError<SilanDeskPersistenceError>()(
  "SilanDeskPersistenceError",
  {
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desk mind persistence failed during '${this.operation}'.`;
  }
}

export type SilanDeskError =
  | SilanDeskValidationError
  | SilanDeskLegacyImportError
  | SilanDeskPersistenceError;
