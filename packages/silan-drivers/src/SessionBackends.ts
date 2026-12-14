import * as AcpClient from "effect-acp/client";
import type * as AcpSchema from "effect-acp/compat";
import * as CodexClient from "effect-codex-app-server/client";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { MaterialAdmissionTier } from "./IsolatedHarnessHome.ts";
import type {
  DriverMessage,
  DriverStreamEvent,
  DriverStreamFn,
  DriverToolCall,
  DriverToolDefinition,
} from "./ModelTypes.ts";

export {
  makeClaudeStreamJsonBackend,
  type ClaudeStreamJsonBackendOptions,
} from "./ClaudeStreamJsonBackend.ts";

export type SessionIsolationMode = "folder" | "git-worktree";

export class WarmSessionError extends Schema.TaggedError<WarmSessionError>()("WarmSessionError", {
  reason: Schema.Literals([
    "backendNotRegistered",
    "spawnFailed",
    "protocolError",
    "processExited",
    "evicted",
    "deepenFailed",
  ]),
  accountKey: Schema.String,
  backendKind: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    const suffix = this.detail === undefined ? "" : `: ${this.detail}`;
    return `WarmSession failed (${this.reason}) on '${this.accountKey}'${suffix}.`;
  }
}

export const isWarmSessionError = Schema.is(WarmSessionError);

export interface DeepenRequest {
  readonly accountKey: string;
  readonly reason: string;
  readonly isolation?: SessionIsolationMode | undefined;
  readonly workspaceDir?: string | undefined;
  readonly synthesisHandoff?: string | undefined;
  readonly payload?: Readonly<Record<string, unknown>> | undefined;
}

export type DeepenHandler = (request: DeepenRequest) => Effect.Effect<string, WarmSessionError>;

export interface WarmBackendOpenInput {
  readonly accountKey: string;
  readonly sessionId: string;
  readonly windowIndex: number;
  readonly systemPrefix?: string | undefined;
  readonly synthesisHandoff?: string | undefined;
  readonly isolation?: SessionIsolationMode | undefined;
  readonly workspaceDir?: string | undefined;
  readonly admissionTier?: MaterialAdmissionTier | undefined;
}

export interface WarmBackendTurnInput {
  readonly prompt: string;
  readonly systemContext?: string | undefined;
  readonly tools?: ReadonlyArray<DriverToolDefinition> | undefined;
  readonly onDeepen?: DeepenHandler | undefined;
}

export interface WarmBackendSession {
  readonly sessionId: string;
  readonly backendKind: string;
  readonly pid?: number | undefined;
  readonly runTurn: (
    input: WarmBackendTurnInput,
  ) => Stream.Stream<DriverStreamEvent, WarmSessionError>;
  readonly close: Effect.Effect<void>;
}

export interface WarmSessionBackend {
  readonly kind: string;
  readonly open: (
    input: WarmBackendOpenInput,
  ) => Effect.Effect<WarmBackendSession, WarmSessionError>;
}

export function formatOpeningPrefix(
  systemPrefix: string | undefined,
  synthesisHandoff: string | undefined,
): string | undefined {
  const sections: string[] = [];
  if (systemPrefix && systemPrefix.trim().length > 0) {
    sections.push(systemPrefix.trim());
  }
  if (synthesisHandoff && synthesisHandoff.trim().length > 0) {
    sections.push(`<living_synthesis>\n${synthesisHandoff.trim()}\n</living_synthesis>`);
  }
  return sections.length > 0 ? sections.join("\n\n") : undefined;
}

export function makeModelDriverSessionBackend(options: {
  readonly kind?: string | undefined;
  readonly model: string;
  readonly stream: DriverStreamFn;
}): WarmSessionBackend {
  const backendKind = options.kind ?? "model-driver";
  return {
    kind: backendKind,
    open: Effect.fn("SilanDrivers.ModelDriverSessionBackend.open")(function (openInput) {
      return Effect.sync(() => {
        const history: DriverMessage[] = [];
        const opening = formatOpeningPrefix(openInput.systemPrefix, openInput.synthesisHandoff);
        if (opening !== undefined) {
          history.push({ role: "system", content: opening });
        }

        const runTurn = (
          turnInput: WarmBackendTurnInput,
        ): Stream.Stream<DriverStreamEvent, WarmSessionError> =>
          Stream.unwrap(
            Effect.gen(function* () {
              if (turnInput.systemContext && turnInput.systemContext.trim().length > 0) {
                history.push({ role: "system", content: turnInput.systemContext.trim() });
              }
              history.push({ role: "user", content: turnInput.prompt });

              const collectedText: string[] = [];
              const collectedCalls: DriverToolCall[] = [];
              const outputEvents: DriverStreamEvent[] = [];

              const upstreamEvents = yield* Stream.runCollect(
                options
                  .stream({
                    model: options.model,
                    messages: [...history],
                    tools: turnInput.tools,
                  })
                  .pipe(
                    Stream.mapError(
                      (cause) =>
                        new WarmSessionError({
                          reason: "protocolError",
                          accountKey: openInput.accountKey,
                          backendKind,
                          detail: cause.reason,
                          cause,
                        }),
                    ),
                  ),
              );

              for (const event of upstreamEvents) {
                if (event.type === "text-delta") {
                  collectedText.push(event.text);
                } else if (event.type === "tool-call") {
                  collectedCalls.push({
                    index: event.index,
                    toolCallId: event.toolCallId,
                    toolName: event.toolName,
                    arguments: event.arguments,
                    ...(event.extraContent === undefined
                      ? {}
                      : { extraContent: event.extraContent }),
                  });
                }
                if (event.type !== "finish") {
                  outputEvents.push(event);
                }
              }

              history.push({
                role: "assistant",
                content: collectedText.length > 0 ? collectedText.join("") : null,
                ...(collectedCalls.length > 0 ? { toolCalls: collectedCalls } : {}),
              });

              for (const call of collectedCalls) {
                if (call.toolName === "deepen" && turnInput.onDeepen !== undefined) {
                  const reason =
                    typeof call.arguments.reason === "string"
                      ? call.arguments.reason
                      : "escalate_heavy_track";
                  const deepenedText = yield* turnInput.onDeepen({
                    accountKey: openInput.accountKey,
                    reason,
                    isolation: openInput.isolation,
                    workspaceDir: openInput.workspaceDir,
                    synthesisHandoff: openInput.synthesisHandoff,
                    payload: call.arguments,
                  });
                  history.push({
                    role: "tool",
                    toolCallId: call.toolCallId,
                    content: deepenedText,
                  });
                  if (deepenedText.length > 0) {
                    outputEvents.push({ type: "text-delta", text: deepenedText });
                  }
                }
              }

              const finishEvent = [...upstreamEvents]
                .toReversed()
                .find((event) => event.type === "finish");
              outputEvents.push(
                finishEvent ?? {
                  type: "finish",
                  finishReason: "stop",
                  model: options.model,
                },
              );

              return Stream.fromIterable(outputEvents);
            }),
          );

        return {
          sessionId: openInput.sessionId,
          backendKind,
          runTurn,
          close: Effect.sync(() => {
            history.length = 0;
          }),
        };
      });
    }),
  };
}

const isJsonObject = Schema.is(Schema.JsonObject);

export interface CodexProtocolBridgeConnection {
  readonly client: CodexClient.CodexAppServerClient["Service"];
  readonly release?: Effect.Effect<void> | undefined;
}

export function makeCodexAppServerSessionBackend(options: {
  readonly kind?: string | undefined;
  readonly model?: string | undefined;
  readonly acquireConnection: (
    openInput: WarmBackendOpenInput,
  ) => Effect.Effect<CodexProtocolBridgeConnection, WarmSessionError>;
}): WarmSessionBackend {
  const backendKind = options.kind ?? "codex-app-server";
  return {
    kind: backendKind,
    open: Effect.fn("SilanDrivers.CodexAppServerSessionBackend.open")(function* (openInput) {
      const connection = yield* options.acquireConnection(openInput);
      const opening = formatOpeningPrefix(openInput.systemPrefix, openInput.synthesisHandoff);

      const started = yield* connection.client.raw
        .request("session/start", {
          ...(options.model === undefined ? {} : { model: options.model }),
          ...(openInput.workspaceDir === undefined ? {} : { cwd: openInput.workspaceDir }),
          ...(opening === undefined ? {} : { baseInstructions: opening }),
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new WarmSessionError({
                reason: "protocolError",
                accountKey: openInput.accountKey,
                backendKind,
                cause,
              }),
          ),
        );

      const remoteSessionId =
        isJsonObject(started) && typeof started.sessionId === "string"
          ? started.sessionId
          : openInput.sessionId;

      const runTurn = (
        turnInput: WarmBackendTurnInput,
      ): Stream.Stream<DriverStreamEvent, WarmSessionError> =>
        Stream.unwrap(
          Effect.gen(function* () {
            const turnDone = yield* Deferred.make<boolean>();
            const collected: DriverStreamEvent[] = [];

            const listenerFiber = yield* Stream.runForEach(
              connection.client.raw.notifications,
              (notification) => {
                const params = isJsonObject(notification.params) ? notification.params : {};
                if (
                  notification.method === "item/agentMessage/delta" &&
                  typeof params.delta === "string"
                ) {
                  collected.push({ type: "text-delta", text: params.delta });
                } else if (
                  notification.method === "item/reasoning/summaryTextDelta" &&
                  typeof params.delta === "string"
                ) {
                  collected.push({ type: "reasoning-delta", text: params.delta });
                } else if (notification.method === "turn/completed") {
                  collected.push({ type: "finish", finishReason: "stop" });
                  return Deferred.succeed(turnDone, true).pipe(Effect.asVoid);
                }
                return Effect.void;
              },
            ).pipe(Effect.forkDetach);

            yield* connection.client.raw
              .request("turn/start", {
                sessionId: remoteSessionId,
                input: [{ type: "text", text: turnInput.prompt }],
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new WarmSessionError({
                      reason: "protocolError",
                      accountKey: openInput.accountKey,
                      backendKind,
                      cause,
                    }),
                ),
              );

            yield* Deferred.await(turnDone);
            yield* Fiber.interrupt(listenerFiber);
            return Stream.fromIterable(collected);
          }),
        );

      return {
        sessionId: openInput.sessionId,
        backendKind,
        runTurn,
        close: connection.release ?? Effect.void,
      };
    }),
  };
}

export interface AcpProtocolBridgeConnection {
  readonly client: AcpClient.AcpClient["Service"];
  readonly release?: Effect.Effect<void> | undefined;
}

export function makeAcpSessionBackend(options: {
  readonly kind?: string | undefined;
  readonly acquireConnection: (
    openInput: WarmBackendOpenInput,
  ) => Effect.Effect<AcpProtocolBridgeConnection, WarmSessionError>;
}): WarmSessionBackend {
  const backendKind = options.kind ?? "acp";
  return {
    kind: backendKind,
    open: Effect.fn("SilanDrivers.AcpSessionBackend.open")(function* (openInput) {
      const connection = yield* options.acquireConnection(openInput);
      const activeBuffer: { events: DriverStreamEvent[] | undefined } = { events: undefined };

      yield* connection.client.handleSessionUpdate((notification: AcpSchema.SessionNotification) =>
        Effect.sync(() => {
          const target = activeBuffer.events;
          if (target === undefined) return;
          const update = notification.update;
          if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
            target.push({ type: "text-delta", text: update.content.text });
          } else if (
            update.sessionUpdate === "agent_thought_chunk" &&
            update.content.type === "text"
          ) {
            target.push({ type: "reasoning-delta", text: update.content.text });
          } else if (
            (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") &&
            typeof update.name === "string" &&
            isJsonObject(update.rawInput)
          ) {
            target.push({
              type: "tool-call",
              index: 0,
              toolCallId: update.toolCallId,
              toolName: update.name,
              arguments: update.rawInput,
            });
          }
        }),
      );

      yield* connection.client.agent
        .initialize({
          protocolVersion: 2,
          clientInfo: { name: "silan", version: "1.2.1" },
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new WarmSessionError({
                reason: "protocolError",
                accountKey: openInput.accountKey,
                backendKind,
                cause,
              }),
          ),
        );

      const created = yield* connection.client.agent
        .createSession({
          cwd: openInput.workspaceDir ?? "/",
          mcpServers: [],
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new WarmSessionError({
                reason: "protocolError",
                accountKey: openInput.accountKey,
                backendKind,
                cause,
              }),
          ),
        );

      let firstTurn = true;
      const opening = formatOpeningPrefix(openInput.systemPrefix, openInput.synthesisHandoff);

      const runTurn = (
        turnInput: WarmBackendTurnInput,
      ): Stream.Stream<DriverStreamEvent, WarmSessionError> =>
        Stream.unwrap(
          Effect.gen(function* () {
            const events: DriverStreamEvent[] = [];
            activeBuffer.events = events;
            const fullPrompt =
              firstTurn && opening !== undefined
                ? `${opening}\n\n${turnInput.prompt}`
                : turnInput.prompt;
            firstTurn = false;

            const response = yield* connection.client.agent
              .prompt({
                sessionId: created.sessionId,
                prompt: [{ type: "text", text: fullPrompt }],
              })
              .pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    activeBuffer.events = undefined;
                  }),
                ),
                Effect.mapError(
                  (cause) =>
                    new WarmSessionError({
                      reason: "protocolError",
                      accountKey: openInput.accountKey,
                      backendKind,
                      cause,
                    }),
                ),
              );

            events.push({
              type: "finish",
              finishReason: response.stopReason,
            });
            return Stream.fromIterable(events);
          }),
        );

      return {
        sessionId: openInput.sessionId,
        backendKind,
        runTurn,
        close: connection.client.agent
          .closeSession({ sessionId: created.sessionId })
          .pipe(Effect.ignore, Effect.andThen(connection.release ?? Effect.void)),
      };
    }),
  };
}

export const CODEX_BRIDGE_CLIENT_TAG = CodexClient.CodexAppServerClient;
export const ACP_BRIDGE_CLIENT_TAG = AcpClient.AcpClient;
