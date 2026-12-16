import * as Schema from "effect/Schema";

import { AuthEnvironmentScope } from "../auth.ts";
import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
} from "../baseSchemas.ts";
import { SilanMemoryId } from "./domain.ts";
import { SilanMemoryBody, SilanMemoryEntry, SilanMemorySummary } from "./memory.ts";

export const ImeAppScene = Schema.Literals(["chat", "email", "note", "code", "browser", "general"]);
export type ImeAppScene = typeof ImeAppScene.Type;

export const ImeRewriteAction = Schema.Literals(["polish", "translate", "shorten", "tone"]);
export type ImeRewriteAction = typeof ImeRewriteAction.Type;

export const ImeTonePreset = Schema.Literals(["formal", "casual", "polite", "direct"]);
export type ImeTonePreset = typeof ImeTonePreset.Type;

export const ImeEditorContext = Schema.Struct({
  scene: ImeAppScene,
  textBeforeCursor: Schema.optionalKey(Schema.String),
  textAfterCursor: Schema.optionalKey(Schema.String),
  localeHint: Schema.optionalKey(Schema.String),
  appLabel: Schema.optionalKey(Schema.NullOr(Schema.String)),
  appName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  packageHint: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type ImeEditorContext = typeof ImeEditorContext.Type;

const ImeAssistBaseFields = {
  clientRequestId: TrimmedNonEmptyString,
  context: ImeEditorContext,
};

const ImeRewriteAssistRequest = Schema.Struct({
  ...ImeAssistBaseFields,
  task: Schema.Literal("rewrite"),
  payload: Schema.Struct({
    selectedText: TrimmedNonEmptyString,
    action: ImeRewriteAction,
    tonePreset: Schema.optionalKey(Schema.NullOr(ImeTonePreset)),
    previousDraft: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
});

const ImeCompleteAssistRequest = Schema.Struct({
  ...ImeAssistBaseFields,
  task: Schema.Literal("complete"),
  payload: Schema.optionalKey(
    Schema.Struct({
      prefixBeforeCursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
});

const ImeAskSilanAssistRequest = Schema.Struct({
  ...ImeAssistBaseFields,
  task: Schema.Literal("ask_silan"),
  payload: Schema.Struct({
    instruction: TrimmedNonEmptyString,
    selectedText: Schema.optionalKey(Schema.NullOr(Schema.String)),
    quotedClipboard: Schema.optionalKey(Schema.NullOr(Schema.String)),
    previousDraft: Schema.optionalKey(Schema.NullOr(Schema.String)),
    makeShorter: Schema.optionalKey(Schema.Boolean),
  }),
});

const ImeVoicePolishAssistRequest = Schema.Struct({
  ...ImeAssistBaseFields,
  task: Schema.Literal("voice_polish"),
  payload: Schema.Struct({
    rawTranscript: TrimmedNonEmptyString,
  }),
});

export const ImeAssistRequest = Schema.Union([
  ImeRewriteAssistRequest,
  ImeCompleteAssistRequest,
  ImeAskSilanAssistRequest,
  ImeVoicePolishAssistRequest,
]);
export type ImeAssistRequest = typeof ImeAssistRequest.Type;

export const ImeAssistTokenUsage = Schema.Struct({
  promptTokens: NonNegativeInt,
  completionTokens: NonNegativeInt,
  cachedPromptTokens: Schema.optionalKey(NonNegativeInt),
});
export type ImeAssistTokenUsage = typeof ImeAssistTokenUsage.Type;

export const ImeAssistErrorCode = Schema.Literals([
  "model_unconfigured",
  "rate_limited",
  "upstream_timeout",
  "upstream_error",
]);
export type ImeAssistErrorCode = typeof ImeAssistErrorCode.Type;

export const ImeAssistSseEvent = Schema.Union([
  Schema.Struct({
    event: Schema.Literal("delta"),
    data: Schema.Struct({
      text: Schema.String,
    }),
  }),
  Schema.Struct({
    event: Schema.Literal("done"),
    data: Schema.Struct({
      citations: Schema.Array(Schema.String),
      usage: Schema.optionalKey(ImeAssistTokenUsage),
    }),
  }),
  Schema.Struct({
    event: Schema.Literal("error"),
    data: Schema.Struct({
      code: ImeAssistErrorCode,
      retryable: Schema.Boolean,
      message: Schema.String,
    }),
  }),
]);
export type ImeAssistSseEvent = typeof ImeAssistSseEvent.Type;

export const ImeHealthResponse = Schema.Struct({
  environmentId: EnvironmentId,
  environmentName: Schema.String,
  serverVersion: Schema.String,
  modelConfigured: Schema.Boolean,
  memoryAvailable: Schema.Boolean,
  serverAsrAvailable: Schema.Boolean,
  grantedScopes: Schema.Array(AuthEnvironmentScope),
});
export type ImeHealthResponse = typeof ImeHealthResponse.Type;

export const ImeDisconnectResponse = Schema.Struct({
  revoked: Schema.Boolean,
});
export type ImeDisconnectResponse = typeof ImeDisconnectResponse.Type;

export const IME_TYPING_EVENT_BATCH_MAX = 50;
const IME_TYPING_EVENT_TEXT_MAX_LENGTH = 4_000;
const IME_TYPING_EVENT_APP_LABEL_MAX_LENGTH = 128;
const IME_TYPING_EVENT_ID_MAX_LENGTH = 128;
export const IME_TYPING_EVENTS_MAX_BODY_BYTES = 256 * 1024;
export const IME_TYPING_EVENT_META_MAX_BYTES = 2_048;

export const ImeTypingEventKind = Schema.Literals([
  "committed_text",
  "ai_ask",
  "ai_rewrite",
  "voice_polish",
  "ai_completion",
]);
export type ImeTypingEventKind = typeof ImeTypingEventKind.Type;

export const ImeTypingEventMeta = Schema.Record(Schema.String, Schema.Json);
export type ImeTypingEventMeta = typeof ImeTypingEventMeta.Type;

export const ImeTypingEventInput = Schema.Struct({
  clientEventId: TrimmedNonEmptyString.check(Schema.isMaxLength(IME_TYPING_EVENT_ID_MAX_LENGTH)),
  kind: ImeTypingEventKind,
  scene: ImeAppScene,
  appLabel: Schema.optionalKey(
    Schema.NullOr(Schema.String.check(Schema.isMaxLength(IME_TYPING_EVENT_APP_LABEL_MAX_LENGTH))),
  ),
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(IME_TYPING_EVENT_TEXT_MAX_LENGTH)),
  occurredAt: IsoDateTime,
  meta: Schema.optionalKey(Schema.NullOr(ImeTypingEventMeta)),
});
export type ImeTypingEventInput = typeof ImeTypingEventInput.Type;

export const ImeIngestEventsRequest = Schema.Struct({
  events: Schema.Array(ImeTypingEventInput).check(Schema.isMaxLength(IME_TYPING_EVENT_BATCH_MAX)),
});
export type ImeIngestEventsRequest = typeof ImeIngestEventsRequest.Type;

export const ImeIngestEventsResponse = Schema.Struct({
  acceptedIds: Schema.Array(Schema.String),
  deduplicatedIds: Schema.Array(Schema.String),
  filteredIds: Schema.Array(Schema.String),
});
export type ImeIngestEventsResponse = typeof ImeIngestEventsResponse.Type;

export const ImeDeleteDeviceEventsRange = Schema.Literals(["24h", "all"]);
export type ImeDeleteDeviceEventsRange = typeof ImeDeleteDeviceEventsRange.Type;

export const ImeDeleteDeviceEventsQuery = Schema.Struct({
  range: ImeDeleteDeviceEventsRange,
});
export type ImeDeleteDeviceEventsQuery = typeof ImeDeleteDeviceEventsQuery.Type;

export const ImeDeleteDeviceEventsResponse = Schema.Struct({
  deletedCount: NonNegativeInt,
});
export type ImeDeleteDeviceEventsResponse = typeof ImeDeleteDeviceEventsResponse.Type;

export const ImeTypingEvent = Schema.Struct({
  position: PositiveInt,
  eventId: TrimmedNonEmptyString,
  deviceSessionId: TrimmedNonEmptyString,
  deviceLabel: Schema.NullOr(Schema.String),
  kind: ImeTypingEventKind,
  scene: ImeAppScene,
  appLabel: Schema.NullOr(Schema.String),
  text: Schema.String,
  meta: Schema.NullOr(ImeTypingEventMeta),
  occurredAt: IsoDateTime,
  receivedAt: IsoDateTime,
  digestedMemoryId: Schema.NullOr(SilanMemoryId),
});
export type ImeTypingEvent = typeof ImeTypingEvent.Type;

export const ImeTypingDeviceSummary = Schema.Struct({
  deviceSessionId: TrimmedNonEmptyString,
  deviceLabel: Schema.NullOr(Schema.String),
  eventCount: NonNegativeInt,
  lastOccurredAt: IsoDateTime,
});
export type ImeTypingDeviceSummary = typeof ImeTypingDeviceSummary.Type;

export const ImeTypingExportFormat = Schema.Literals(["json", "markdown"]);
export type ImeTypingExportFormat = typeof ImeTypingExportFormat.Type;

export class SilanImeTypingError extends Schema.TaggedError<SilanImeTypingError>()(
  "SilanImeTypingError",
  {
    reason: Schema.Literals(["notFound", "invalidFilter", "memoryUnavailable"]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "notFound":
        return "IME typing event was not found.";
      case "invalidFilter":
        return "Delete requires an explicit scope: all, eventIds, or at least one filter.";
      case "memoryUnavailable":
        return "Memory store is not available for promoting IME typing events.";
    }
  }
}

const ImeTypingEventsFilterFields = {
  query: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  deviceSessionId: Schema.optionalKey(TrimmedNonEmptyString),
  scene: Schema.optionalKey(ImeAppScene),
  kind: Schema.optionalKey(ImeTypingEventKind),
  from: Schema.optionalKey(IsoDateTime),
  to: Schema.optionalKey(IsoDateTime),
};

export const SilanImeListEventsInput = Schema.Struct({
  ...ImeTypingEventsFilterFields,
  before: Schema.optionalKey(PositiveInt),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
export type SilanImeListEventsInput = typeof SilanImeListEventsInput.Type;

export const SilanImeListEventsResult = Schema.Struct({
  events: Schema.Array(ImeTypingEvent),
  nextCursor: Schema.NullOr(PositiveInt),
  totalCount: NonNegativeInt,
  devices: Schema.Array(ImeTypingDeviceSummary),
});
export type SilanImeListEventsResult = typeof SilanImeListEventsResult.Type;

export const SilanImeExportEventsInput = Schema.Struct({
  format: ImeTypingExportFormat,
  ...ImeTypingEventsFilterFields,
});
export type SilanImeExportEventsInput = typeof SilanImeExportEventsInput.Type;

export const SilanImeExportEventsResult = Schema.Struct({
  format: ImeTypingExportFormat,
  filename: TrimmedNonEmptyString,
  mimeType: TrimmedNonEmptyString,
  content: Schema.String,
  eventCount: NonNegativeInt,
  exportedAt: IsoDateTime,
});
export type SilanImeExportEventsResult = typeof SilanImeExportEventsResult.Type;

export const SilanImeDeleteEventsInput = Schema.Struct({
  all: Schema.optionalKey(Schema.Boolean),
  eventIds: Schema.optionalKey(
    Schema.Array(TrimmedNonEmptyString).check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  ),
  ...ImeTypingEventsFilterFields,
  deleteUnconfirmedMemories: Schema.optionalKey(Schema.Boolean),
});
export type SilanImeDeleteEventsInput = typeof SilanImeDeleteEventsInput.Type;

export const SilanImeDeleteEventsResult = Schema.Struct({
  deletedCount: NonNegativeInt,
  deletedCandidateMemoryCount: NonNegativeInt,
});
export type SilanImeDeleteEventsResult = typeof SilanImeDeleteEventsResult.Type;

export const SilanImePromoteEventToMemoryInput = Schema.Struct({
  eventId: TrimmedNonEmptyString,
  kind: Schema.optionalKey(Schema.Literals(["fact", "preference"])),
  summary: Schema.optionalKey(SilanMemorySummary),
  body: Schema.optionalKey(SilanMemoryBody),
});
export type SilanImePromoteEventToMemoryInput = typeof SilanImePromoteEventToMemoryInput.Type;

export const SilanImePromoteEventToMemoryResult = Schema.Struct({
  event: ImeTypingEvent,
  memory: SilanMemoryEntry,
  alreadyPromoted: Schema.Boolean,
});
export type SilanImePromoteEventToMemoryResult = typeof SilanImePromoteEventToMemoryResult.Type;
