import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

export const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const TrimmedNonEmptyString = Schema.Trim.check(Schema.isNonEmpty());

export type DriverReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh";

export interface DriverTokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly cachedInputTokens?: number | undefined;
  readonly reasoningTokens?: number | undefined;
  readonly costUsd?: number | undefined;
}

export interface DriverReasoningItem {
  readonly index: number;
  readonly item:
    | {
        readonly type: "thinking";
        readonly thinking: string;
        readonly signature: string;
      }
    | {
        readonly type: "redacted_thinking";
        readonly data: string;
      };
}

export interface DriverToolCall {
  readonly index: number;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly extraContent?: Readonly<Record<string, unknown>> | undefined;
}

export type DriverStreamEvent =
  | {
      readonly type: "text-delta";
      readonly text: string;
    }
  | {
      readonly type: "reasoning-delta";
      readonly text: string;
    }
  | {
      readonly type: "tool-call";
      readonly index: number;
      readonly toolCallId: string;
      readonly toolName: string;
      readonly arguments: Readonly<Record<string, unknown>>;
      readonly extraContent?: Readonly<Record<string, unknown>> | undefined;
    }
  | {
      readonly type: "usage";
      readonly usage: DriverTokenUsage;
    }
  | {
      readonly type: "finish";
      readonly finishReason: string;
      readonly model?: string | undefined;
      readonly responseId?: string | undefined;
      readonly usage?: DriverTokenUsage | undefined;
      readonly reasoning?: ReadonlyArray<DriverReasoningItem> | undefined;
    };

export interface DriverImageInput {
  readonly url: string;
}

export type DriverMessage =
  | {
      readonly role: "system";
      readonly content: string;
    }
  | {
      readonly role: "user";
      readonly content: string;
      readonly images?: ReadonlyArray<DriverImageInput> | undefined;
    }
  | {
      readonly role: "assistant";
      readonly content: string | null;
      readonly toolCalls?: ReadonlyArray<DriverToolCall> | undefined;
      readonly reasoning?: ReadonlyArray<DriverReasoningItem> | undefined;
    }
  | {
      readonly role: "tool";
      readonly toolCallId: string;
      readonly content: string;
    };

export interface DriverToolDefinition {
  readonly name: string;
  readonly description?: string | undefined;
  readonly parameters: Readonly<Record<string, unknown>>;
}

export interface DriverModelRequest {
  readonly model: string;
  readonly messages: ReadonlyArray<DriverMessage>;
  readonly tools?: ReadonlyArray<DriverToolDefinition> | undefined;
  readonly temperature?: number | undefined;
  readonly maxTokens?: number | undefined;
  readonly reasoningEffort?: DriverReasoningEffort | null | undefined;
  readonly firstOutputTimeoutMs?: number | undefined;
}

export interface DriverConnection {
  readonly baseUrl: string;
  readonly apiKey?: string | undefined;
  readonly reasoningEffort?: DriverReasoningEffort | undefined;
  readonly firstOutputTimeoutMs?: number | undefined;
}

export const DriverModelErrorReason = Schema.Literals([
  "unconfigured",
  "authenticationFailed",
  "modelNotFound",
  "rateLimited",
  "visionUnsupported",
  "transportError",
  "modelTimeout",
  "protocolError",
  "invalidToolCallArguments",
  "prematureEof",
  "aborted",
]);
export type DriverModelErrorReason = typeof DriverModelErrorReason.Type;

export class DriverModelError extends Schema.TaggedError<DriverModelError>()("DriverModelError", {
  reason: DriverModelErrorReason,
  status: Schema.optional(Schema.Number),
  toolIndex: Schema.optional(Schema.Number),
  providerMessage: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    const statusText = this.status === undefined ? "" : ` (HTTP ${this.status})`;
    const detail = this.providerMessage === undefined ? "" : `: ${this.providerMessage}`;
    return `Model driver failed with '${this.reason}'${statusText}${detail}.`;
  }
}

export const isDriverModelError = Schema.is(DriverModelError);

export type DriverStreamFn<R = never> = (
  request: DriverModelRequest,
  signal?: AbortSignal,
) => Stream.Stream<DriverStreamEvent, DriverModelError, R>;

export interface ModelDriverClient<R = never> {
  readonly stream: DriverStreamFn<R>;
  readonly completeText: (
    request: DriverModelRequest,
    signal?: AbortSignal,
  ) => Effect.Effect<string, DriverModelError, R>;
}
