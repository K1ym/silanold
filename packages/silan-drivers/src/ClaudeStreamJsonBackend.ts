// @effect-diagnostics nodeBuiltinImport:off -- ClaudeStreamJsonBackend reads line-delimited JSON over Node child process stdio via node:readline.
import * as NodeReadline from "node:readline";

import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { prepareIsolatedHarnessHome, type HarnessCliKind } from "./IsolatedHarnessHome.ts";
import { NonNegativeInt, type DriverStreamEvent } from "./ModelTypes.ts";
import type { ProcessTreeSupervisor, SupervisedProcessHandle } from "./ProcessTreeSupervisor.ts";
import {
  WarmSessionError,
  formatOpeningPrefix,
  type WarmBackendTurnInput,
  type WarmSessionBackend,
} from "./SessionBackends.ts";

const ClaudeStreamLineSchema = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.String,
    subtype: Schema.optionalKey(Schema.String),
    is_error: Schema.optionalKey(Schema.Boolean),
    result: Schema.optionalKey(Schema.String),
    delta: Schema.optionalKey(
      Schema.Struct({
        type: Schema.optionalKey(Schema.String),
        text: Schema.optionalKey(Schema.String),
        thinking: Schema.optionalKey(Schema.String),
      }),
    ),
    tool_call: Schema.optionalKey(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        arguments: Schema.JsonObject,
      }),
    ),
    message: Schema.optionalKey(
      Schema.Struct({
        model: Schema.optionalKey(Schema.String),
        content: Schema.optionalKey(Schema.Array(Schema.Unknown)),
      }),
    ),
    usage: Schema.optionalKey(
      Schema.Struct({
        input_tokens: Schema.optionalKey(NonNegativeInt),
        output_tokens: Schema.optionalKey(NonNegativeInt),
        cache_read_input_tokens: Schema.optionalKey(NonNegativeInt),
      }),
    ),
  }),
);
const decodeClaudeStreamLine = Schema.decodeUnknownResult(ClaudeStreamLineSchema);
const isJsonObject = Schema.is(Schema.JsonObject);

function encodeClaudeStdinLine(text: string): string {
  return `${JSON.stringify({
    type: "user",
    message: {
      role: "user",
      content: [{ type: "text", text }],
    },
  })}\n`;
}

export interface ClaudeStreamJsonBackendOptions {
  readonly kind?: string | undefined;
  readonly supervisor: ProcessTreeSupervisor["Service"];
  readonly command?: string | undefined;
  readonly args?: ReadonlyArray<string> | undefined;
  readonly managedRootDir?: string | undefined;
  readonly hostHomeDir?: string | undefined;
  readonly baseEnv?: Readonly<Record<string, string | undefined>> | undefined;
  readonly graceMs?: number | undefined;
}

export function makeClaudeStreamJsonBackend(
  options: ClaudeStreamJsonBackendOptions,
): WarmSessionBackend {
  const backendKind = options.kind ?? "claude-stream-json";
  return {
    kind: backendKind,
    open: Effect.fn("SilanDrivers.ClaudeStreamJsonBackend.open")(function* (openInput) {
      const isolated =
        options.managedRootDir === undefined
          ? undefined
          : yield* prepareIsolatedHarnessHome({
              managedRootDir: options.managedRootDir,
              accountKey: openInput.accountKey,
              harnessKind: "claude" satisfies HarnessCliKind,
              admissionTier: openInput.admissionTier ?? "inference_only",
              hostHomeDir: options.hostHomeDir,
              baseEnv: options.baseEnv,
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new WarmSessionError({
                    reason: "spawnFailed",
                    accountKey: openInput.accountKey,
                    backendKind,
                    cause,
                  }),
              ),
            );

      const defaultArgs = [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
      ];
      const baseArgs = options.args ? [...options.args] : defaultArgs;
      const launchArgs =
        options.args !== undefined ? baseArgs : [...baseArgs, ...(isolated?.cliArgs ?? [])];

      const supervised: SupervisedProcessHandle = yield* options.supervisor
        .spawnUnmanaged({
          accountKey: openInput.accountKey,
          command: options.command ?? "claude",
          args: launchArgs,
          cwd: openInput.workspaceDir,
          env: isolated?.env ?? options.baseEnv,
          graceMs: options.graceMs,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new WarmSessionError({
                reason: "spawnFailed",
                accountKey: openInput.accountKey,
                backendKind,
                cause,
              }),
          ),
        );

      const lineQueue = yield* Queue.unbounded<string | null>();
      const reader = NodeReadline.createInterface({
        input: supervised.child.stdout,
        crlfDelay: Infinity,
      });
      reader.on("line", (line) => {
        Queue.offerUnsafe(lineQueue, line);
      });
      reader.once("close", () => {
        Queue.offerUnsafe(lineQueue, null);
      });
      supervised.child.once("exit", () => {
        Queue.offerUnsafe(lineQueue, null);
      });

      let firstTurn = true;
      const openingPrefix = formatOpeningPrefix(openInput.systemPrefix, openInput.synthesisHandoff);

      const writeLine = (payload: string) =>
        Effect.callback<void, WarmSessionError>((resume) => {
          if (supervised.child.stdin.destroyed) {
            return resume(
              Effect.fail(
                new WarmSessionError({
                  reason: "processExited",
                  accountKey: openInput.accountKey,
                  backendKind,
                }),
              ),
            );
          }
          supervised.child.stdin.write(payload, (err) => {
            if (err) {
              resume(
                Effect.fail(
                  new WarmSessionError({
                    reason: "processExited",
                    accountKey: openInput.accountKey,
                    backendKind,
                    cause: err,
                  }),
                ),
              );
            } else {
              resume(Effect.void);
            }
          });
        });

      const runTurn = (
        turnInput: WarmBackendTurnInput,
      ): Stream.Stream<DriverStreamEvent, WarmSessionError> =>
        Stream.unwrap(
          Effect.gen(function* () {
            const promptParts: string[] = [];
            if (firstTurn && openingPrefix !== undefined) {
              promptParts.push(openingPrefix);
            }
            firstTurn = false;
            if (turnInput.systemContext && turnInput.systemContext.trim().length > 0) {
              promptParts.push(
                `<system_context>\n${turnInput.systemContext.trim()}\n</system_context>`,
              );
            }
            promptParts.push(turnInput.prompt);

            yield* writeLine(encodeClaudeStdinLine(promptParts.join("\n\n")));

            const events: DriverStreamEvent[] = [];
            let emittedText = false;
            let toolIndex = 0;

            while (true) {
              const rawLine = yield* Queue.take(lineQueue);
              if (rawLine === null) {
                return yield* new WarmSessionError({
                  reason: "processExited",
                  accountKey: openInput.accountKey,
                  backendKind,
                });
              }
              const trimmed = rawLine.trim();
              if (trimmed.length === 0) continue;
              const decoded = decodeClaudeStreamLine(trimmed);
              if (Result.isFailure(decoded)) {
                return yield* new WarmSessionError({
                  reason: "protocolError",
                  accountKey: openInput.accountKey,
                  backendKind,
                });
              }
              const frame = decoded.success;

              if (frame.type === "content_block_delta" || frame.type === "stream_delta") {
                if (frame.delta?.thinking) {
                  events.push({ type: "reasoning-delta", text: frame.delta.thinking });
                }
                if (frame.delta?.text) {
                  emittedText = true;
                  events.push({ type: "text-delta", text: frame.delta.text });
                }
                continue;
              }

              if (frame.type === "tool_use" && frame.tool_call !== undefined) {
                const idx = toolIndex++;
                events.push({
                  type: "tool-call",
                  index: idx,
                  toolCallId: frame.tool_call.id,
                  toolName: frame.tool_call.name,
                  arguments: frame.tool_call.arguments,
                });
                if (frame.tool_call.name === "deepen" && turnInput.onDeepen !== undefined) {
                  const deepened = yield* turnInput.onDeepen({
                    accountKey: openInput.accountKey,
                    reason:
                      typeof frame.tool_call.arguments.reason === "string"
                        ? frame.tool_call.arguments.reason
                        : "claude_deepen",
                    isolation: openInput.isolation,
                    workspaceDir: openInput.workspaceDir,
                    synthesisHandoff: openInput.synthesisHandoff,
                    payload: frame.tool_call.arguments,
                  });
                  if (deepened.length > 0) {
                    emittedText = true;
                    events.push({ type: "text-delta", text: deepened });
                  }
                }
                continue;
              }

              if (frame.type === "assistant" && frame.message?.content) {
                for (const block of frame.message.content) {
                  if (!isJsonObject(block)) continue;
                  if (block.type === "text" && typeof block.text === "string" && !emittedText) {
                    emittedText = true;
                    events.push({ type: "text-delta", text: block.text });
                  } else if (block.type === "thinking" && typeof block.thinking === "string") {
                    events.push({ type: "reasoning-delta", text: block.thinking });
                  } else if (
                    block.type === "tool_use" &&
                    typeof block.id === "string" &&
                    typeof block.name === "string" &&
                    isJsonObject(block.input)
                  ) {
                    const idx = toolIndex++;
                    events.push({
                      type: "tool-call",
                      index: idx,
                      toolCallId: block.id,
                      toolName: block.name,
                      arguments: block.input,
                    });
                    if (block.name === "deepen" && turnInput.onDeepen !== undefined) {
                      const deepened = yield* turnInput.onDeepen({
                        accountKey: openInput.accountKey,
                        reason:
                          typeof block.input.reason === "string"
                            ? block.input.reason
                            : "claude_deepen",
                        isolation: openInput.isolation,
                        workspaceDir: openInput.workspaceDir,
                        synthesisHandoff: openInput.synthesisHandoff,
                        payload: block.input,
                      });
                      if (deepened.length > 0) {
                        emittedText = true;
                        events.push({ type: "text-delta", text: deepened });
                      }
                    }
                  }
                }
                continue;
              }

              if (frame.type === "result") {
                if (frame.is_error === true) {
                  return yield* new WarmSessionError({
                    reason: "protocolError",
                    accountKey: openInput.accountKey,
                    backendKind,
                    ...(frame.result === undefined ? {} : { detail: frame.result.slice(0, 200) }),
                  });
                }
                if (!emittedText && typeof frame.result === "string" && frame.result.length > 0) {
                  events.push({ type: "text-delta", text: frame.result });
                }
                const usage =
                  frame.usage === undefined
                    ? undefined
                    : {
                        inputTokens: frame.usage.input_tokens ?? 0,
                        outputTokens: frame.usage.output_tokens ?? 0,
                        totalTokens:
                          (frame.usage.input_tokens ?? 0) + (frame.usage.output_tokens ?? 0),
                        ...(frame.usage.cache_read_input_tokens === undefined
                          ? {}
                          : { cachedInputTokens: frame.usage.cache_read_input_tokens }),
                      };
                if (usage !== undefined) {
                  events.push({ type: "usage", usage });
                }
                events.push({
                  type: "finish",
                  finishReason: frame.subtype ?? "stop",
                  ...(usage === undefined ? {} : { usage }),
                });
                break;
              }
            }

            return Stream.fromIterable(events);
          }),
        );

      return {
        sessionId: openInput.sessionId,
        backendKind,
        pid: supervised.pid,
        runTurn,
        close: Effect.gen(function* () {
          reader.close();
          yield* supervised.terminateTree(options.graceMs);
        }),
      };
    }),
  };
}
