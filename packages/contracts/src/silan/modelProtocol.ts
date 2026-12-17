import * as Schema from "effect/Schema";

import { NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { ProviderInstanceId } from "../providerInstance.ts";
import { SilanReasoningEffort } from "../settings.ts";

export * from "./modelCatalog.ts";

export const SilanModelSelection = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
});
export type SilanModelSelection = typeof SilanModelSelection.Type;

const modelToolIdentity = {
  toolCallId: TrimmedNonEmptyString,
  toolName: TrimmedNonEmptyString,
};

export const SilanModelToolCall = Schema.Struct({
  index: NonNegativeInt,
  ...modelToolIdentity,
  arguments: Schema.JsonObject,
  extraContent: Schema.optionalKey(Schema.JsonObject),
});
export type SilanModelToolCall = typeof SilanModelToolCall.Type;

export const SilanModelToolCallFragment = Schema.Struct({
  index: NonNegativeInt,
  ...modelToolIdentity,
  argumentsDelta: Schema.String,
});
export type SilanModelToolCallFragment = typeof SilanModelToolCallFragment.Type;

export const SilanModelReasoningItem = Schema.Struct({
  index: NonNegativeInt,
  item: Schema.Union([
    Schema.Struct({
      type: Schema.Literal("reasoning"),
      id: TrimmedNonEmptyString,
      encrypted_content: Schema.NonEmptyString,
      summary: Schema.Array(
        Schema.Struct({
          type: Schema.Literal("summary_text"),
          text: Schema.String,
        }),
      ),
    }),
    Schema.Struct({
      type: Schema.Literal("thinking"),
      thinking: Schema.String,
      signature: Schema.NonEmptyString,
    }),
    Schema.Struct({
      type: Schema.Literal("redacted_thinking"),
      data: Schema.NonEmptyString,
    }),
  ]),
});
export type SilanModelReasoningItem = typeof SilanModelReasoningItem.Type;

export const SilanModelImage = Schema.Struct({
  url: Schema.NonEmptyString,
  mimeType: Schema.NonEmptyString,
  name: Schema.optionalKey(Schema.String),
  sizeBytes: Schema.optionalKey(NonNegativeInt),
});
export type SilanModelImage = typeof SilanModelImage.Type;

export const SilanModelMessage = Schema.Union([
  Schema.Struct({
    role: Schema.Literal("system"),
    content: Schema.String,
  }),
  Schema.Struct({
    role: Schema.Literal("user"),
    content: Schema.String,
    images: Schema.optionalKey(Schema.Array(SilanModelImage)),
  }),
  Schema.Struct({
    role: Schema.Literal("assistant"),
    content: Schema.NullOr(Schema.String),
    toolCalls: Schema.optionalKey(Schema.Array(SilanModelToolCall)),
    reasoning: Schema.optionalKey(Schema.Array(SilanModelReasoningItem)),
  }),
  Schema.Struct({
    role: Schema.Literal("tool"),
    toolCallId: TrimmedNonEmptyString,
    content: Schema.String,
  }),
]);
export type SilanModelMessage = typeof SilanModelMessage.Type;

export const SilanModelToolDefinition = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  parameters: Schema.JsonObject,
});
export type SilanModelToolDefinition = typeof SilanModelToolDefinition.Type;

export const SilanModelRequest = Schema.Struct({
  selection: SilanModelSelection,
  messages: Schema.Array(SilanModelMessage).check(Schema.isMinLength(1)),
  tools: Schema.optionalKey(Schema.Array(SilanModelToolDefinition)),
  temperature: Schema.optionalKey(
    Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 2 })),
  ),
  maxTokens: Schema.optionalKey(PositiveInt),
  reasoningEffort: Schema.optionalKey(Schema.NullOr(SilanReasoningEffort)),
  /**
   * Per-request cap, in milliseconds, from issuing the request to the first text
   * or tool-call output. Unset falls back to the configured or default timeout.
   */
  firstOutputTimeoutMs: Schema.optionalKey(PositiveInt),
});
export type SilanModelRequest = typeof SilanModelRequest.Type;

export const SilanModelTokenUsage = Schema.Struct({
  inputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  totalTokens: NonNegativeInt,
  cachedInputTokens: Schema.optionalKey(NonNegativeInt),
  reasoningTokens: Schema.optionalKey(NonNegativeInt),
  costUsd: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
});
export type SilanModelTokenUsage = typeof SilanModelTokenUsage.Type;

export const SilanModelStreamEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("responseStarted"),
    model: TrimmedNonEmptyString,
    responseId: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    type: Schema.Literal("textDelta"),
    text: Schema.NonEmptyString,
  }),
  Schema.Struct({
    type: Schema.Literal("reasoningDelta"),
    text: Schema.NonEmptyString,
  }),
  Schema.Struct({
    type: Schema.Literal("toolCallDelta"),
    ...SilanModelToolCallFragment.fields,
  }),
  Schema.Struct({
    type: Schema.Literal("toolCallCompleted"),
    ...SilanModelToolCall.fields,
  }),
  Schema.Struct({
    type: Schema.Literal("completed"),
    finishReason: TrimmedNonEmptyString,
    usage: Schema.optionalKey(SilanModelTokenUsage),
    reasoning: Schema.optionalKey(Schema.Array(SilanModelReasoningItem)),
  }),
]);
export type SilanModelStreamEvent = typeof SilanModelStreamEvent.Type;

export class SilanModelError extends Schema.TaggedError<SilanModelError>()("SilanModelError", {
  reason: Schema.Literals([
    "unconfigured",
    "authenticationFailed",
    "modelNotFound",
    "rateLimited",
    "protocolError",
    "invalidToolCallArguments",
    "prematureEof",
    "aborted",
    "modelTimeout",
    "visionUnsupported",
    "network_unreachable",
    "transportError",
  ]),
  status: Schema.optionalKey(PositiveInt),
  toolIndex: Schema.optionalKey(NonNegativeInt),
  providerMessage: Schema.optionalKey(Schema.String),
}) {
  override get message(): string {
    switch (this.reason) {
      case "unconfigured":
        return "Silan has no available model configuration.";
      case "authenticationFailed":
        return "The model API rejected the credentials.";
      case "modelNotFound":
        return "The requested model or endpoint was not found.";
      case "rateLimited":
        return "The model API is rate-limiting requests.";
      case "protocolError":
        return "The model API returned an invalid streaming response.";
      case "invalidToolCallArguments":
        return "The model returned invalid or incomplete JSON object arguments for a tool call.";
      case "prematureEof":
        return "The model stream ended before reporting a finish reason.";
      case "aborted":
        return "The model request was aborted.";
      case "modelTimeout":
        return "The model took too long to start responding.";
      case "visionUnsupported":
        return "The configured model does not support image inputs.";
      case "network_unreachable":
        return "The model API is unreachable or the network is offline.";
      case "transportError":
        return "The model API request failed.";
    }
  }
}
