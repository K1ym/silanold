import * as Schema from "effect/Schema";

import { AuthEnvironmentScope } from "../auth.ts";
import { EnvironmentId, NonNegativeInt, TrimmedNonEmptyString } from "../baseSchemas.ts";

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
