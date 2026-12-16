import type { AuthEnvironmentScope, AuthSessionId, SpeechCustomWords } from "@t3tools/contracts";
import { SilanScopeId } from "@t3tools/contracts/silan/domain";
import type {
  ImeAssistErrorCode,
  ImeAssistRequest,
  ImeAssistSseEvent,
  ImeAssistTokenUsage,
  ImeHealthResponse,
} from "@t3tools/contracts/silan/ime";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type {
  SilanModelError,
  SilanModelRequest,
  SilanModelTokenUsage,
} from "@t3tools/contracts/silan/modelProtocol";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { SilanMemoryStore, type SilanMemoryOwner } from "../memory/SilanMemoryStore.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import { ServerEnvironment, ServerSettings } from "../ports/HostPort.ts";
import {
  buildImeAssistPrompt,
  formatImeMemoryCitation,
  isImeSafeMemory,
  type ImePromptAugmentation,
} from "./prompt.ts";

const LOCAL_OWNER_SCOPE = SilanScopeId.make("personal:local-owner");

const ASK_MEMORY_TIMEOUT = Duration.millis(30);
const FAST_MEMORY_TIMEOUT = Duration.millis(20);
const MAX_ASK_MEMORIES = 8;
const MAX_ASK_CITATIONS = 5;
const MIN_COMPLETE_QUERY_CHARS = 4;
const MAX_MEMORY_QUERY_CHARS = 400;

const ASSIST_RATE_LIMIT_MAX_REQUESTS = 60;
const ASSIST_RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_TRACKED_SESSIONS = 512;

export class SilanImeModelUnconfiguredError extends Schema.TaggedError<SilanImeModelUnconfiguredError>()(
  "SilanImeModelUnconfiguredError",
  {},
) {
  override get message(): string {
    return "Silan has no model configured.";
  }
}

export class SilanImeRateLimitedError extends Schema.TaggedError<SilanImeRateLimitedError>()(
  "SilanImeRateLimitedError",
  {
    retryAfterSeconds: Schema.Int,
  },
) {
  override get message(): string {
    return "IME assist rate limit exceeded for this session.";
  }
}

export type SilanImeAssistError = SilanImeModelUnconfiguredError | SilanImeRateLimitedError;

export interface SilanImeAssistInput {
  readonly sessionId?: AuthSessionId | undefined;
  readonly request: ImeAssistRequest;
  readonly signal?: AbortSignal | undefined;
}

export interface SilanImeHealthInput {
  readonly grantedScopes: ReadonlyArray<AuthEnvironmentScope>;
}

export class SilanImeAssistService extends Context.Service<
  SilanImeAssistService,
  {
    readonly health: (input: SilanImeHealthInput) => Effect.Effect<ImeHealthResponse>;
    readonly assist: (
      input: SilanImeAssistInput,
    ) => Effect.Effect<Stream.Stream<ImeAssistSseEvent>, SilanImeAssistError>;
  }
>()("t3/silan/ime/SilanImeAssistService") {}

function mapUsage(usage: SilanModelTokenUsage | undefined): ImeAssistTokenUsage | undefined {
  if (usage === undefined) return undefined;
  return {
    promptTokens: usage.inputTokens,
    completionTokens: usage.outputTokens,
    ...(usage.cachedInputTokens !== undefined
      ? { cachedPromptTokens: usage.cachedInputTokens }
      : {}),
  };
}

function mapModelErrorToEvent(error: SilanModelError): ImeAssistSseEvent {
  let code: ImeAssistErrorCode;
  let retryable: boolean;
  let message: string;
  switch (error.reason) {
    case "unconfigured":
      code = "model_unconfigured";
      retryable = false;
      message = "Silan has no model configured.";
      break;
    case "rateLimited":
      code = "rate_limited";
      retryable = true;
      message = "The configured model is rate-limiting requests.";
      break;
    case "modelTimeout":
      code = "upstream_timeout";
      retryable = true;
      message = "The configured model timed out before responding.";
      break;
    case "authenticationFailed":
      code = "upstream_error";
      retryable = false;
      message = "The configured model rejected credentials.";
      break;
    case "modelNotFound":
      code = "upstream_error";
      retryable = false;
      message = "The configured model was not found.";
      break;
    case "visionUnsupported":
      code = "upstream_error";
      retryable = false;
      message = "The configured model rejected the request.";
      break;
    case "aborted":
    case "protocolError":
    case "invalidToolCallArguments":
    case "prematureEof":
    case "transportError":
      code = "upstream_error";
      retryable = true;
      message = "The configured model failed to complete the response.";
      break;
  }
  return {
    event: "error",
    data: { code, retryable, message },
  };
}

function buildAskMemoryQuery(request: Extract<ImeAssistRequest, { task: "ask_silan" }>): string {
  return [
    request.payload.instruction.trim(),
    request.payload.quotedClipboard?.trim() ?? "",
    (request.context.textBeforeCursor ?? "").trim(),
  ]
    .filter((part) => part.length > 0)
    .join(" ")
    .slice(0, MAX_MEMORY_QUERY_CHARS);
}

function makeSlidingWindowLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, number[]>();

  const pruneOld = (now: number) => {
    const cutoff = now - windowMs;
    for (const [key, timestamps] of buckets) {
      const kept = timestamps.filter((ts) => ts > cutoff);
      if (kept.length === 0) {
        buckets.delete(key);
      } else {
        buckets.set(key, kept);
      }
    }
    while (buckets.size > RATE_LIMIT_MAX_TRACKED_SESSIONS) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  };

  // Untraced: called inside SilanImeAssistService.assist which owns the span.
  return Effect.fnUntraced(function* (sessionId: AuthSessionId) {
    const now = yield* Clock.currentTimeMillis;
    const cutoff = now - windowMs;
    const existing = buckets.get(sessionId);
    const active = existing ? existing.filter((ts) => ts > cutoff) : [];
    if (active.length >= maxRequests) {
      buckets.set(sessionId, active);
      const oldest = active[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      return yield* new SilanImeRateLimitedError({ retryAfterSeconds });
    }
    active.push(now);
    buckets.set(sessionId, active);
    if (buckets.size > RATE_LIMIT_MAX_TRACKED_SESSIONS) {
      pruneOld(now);
    }
  });
}

const make = Effect.gen(function* () {
  const driver = yield* SilanModelDriver;
  const memoryStore = yield* SilanMemoryStore;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const checkRateLimit = makeSlidingWindowLimiter(
    ASSIST_RATE_LIMIT_MAX_REQUESTS,
    ASSIST_RATE_LIMIT_WINDOW_MS,
  );

  // Untraced: helper inside assist, which owns the tracing span.
  const runBounded = <A, E>(
    effect: Effect.Effect<A, E>,
    timeout: Duration.Duration,
    fallback: A,
  ): Effect.Effect<A> =>
    effect.pipe(
      Effect.timeoutOption(timeout),
      Effect.map(Option.getOrElse(() => fallback)),
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause) ? Effect.interrupt : Effect.succeed(fallback),
      ),
    );

  // Untraced: helper inside assist, which owns the tracing span.
  const loadSpeechCustomWords = (): Effect.Effect<SpeechCustomWords> =>
    serverSettings.getSettings.pipe(
      Effect.map((settings) => settings.speechProjectCustomWords),
      Effect.orElseSucceed((): SpeechCustomWords => []),
    );

  // Untraced: helper inside assist, which owns the tracing span.
  const retrieveContext = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    request: ImeAssistRequest,
  ): Effect.fn.Return<{
    readonly augmentation: ImePromptAugmentation;
    readonly citations: ReadonlyArray<string>;
  }> {
    const nowIso = DateTime.formatIso(yield* DateTime.now);

    switch (request.task) {
      case "ask_silan": {
        const query = buildAskMemoryQuery(request);
        const [searchHits, pinnedPage] = yield* runBounded(
          Effect.all(
            [
              query.length > 0
                ? memoryStore.searchDetailed(owner, {
                    query,
                    actor: { kind: "silan" },
                    sensitivities: ["standard"],
                    limit: 5,
                    now: nowIso,
                  })
                : Effect.succeed([]),
              memoryStore.list(owner, {
                scopeKind: "global",
                statuses: ["active"],
                sensitivities: ["standard"],
                pinned: true,
                limit: 5,
              }),
            ],
            { concurrency: 2 },
          ),
          ASK_MEMORY_TIMEOUT,
          [[], { entries: [], nextCursor: null }],
        );

        const seen = new Set<string>();
        const safeMemories: SilanMemoryEntry[] = [];
        for (const candidate of [...searchHits.map((hit) => hit.entry), ...pinnedPage.entries]) {
          if (seen.has(candidate.id)) continue;
          if (!isImeSafeMemory(candidate, nowIso)) continue;
          seen.add(candidate.id);
          safeMemories.push(candidate);
          if (safeMemories.length >= MAX_ASK_MEMORIES) break;
        }

        const citationSet = new Set<string>();
        const citations: string[] = [];
        for (const entry of safeMemories) {
          const label = formatImeMemoryCitation(entry);
          if (label.length === 0 || citationSet.has(label)) continue;
          citationSet.add(label);
          citations.push(label);
          if (citations.length >= MAX_ASK_CITATIONS) break;
        }

        return {
          augmentation: { memories: safeMemories },
          citations,
        };
      }

      case "complete": {
        const source =
          request.payload?.prefixBeforeCursor && request.payload.prefixBeforeCursor.length > 0
            ? request.payload.prefixBeforeCursor
            : (request.context.textBeforeCursor ?? "");
        const query = source.trim().slice(-MAX_MEMORY_QUERY_CHARS);
        if (query.length < MIN_COMPLETE_QUERY_CHARS) {
          return { augmentation: {}, citations: [] };
        }
        const searchHits = yield* runBounded(
          memoryStore.searchDetailed(owner, {
            query,
            actor: { kind: "silan" },
            sensitivities: ["standard"],
            limit: 3,
            now: nowIso,
          }),
          FAST_MEMORY_TIMEOUT,
          [],
        );
        const safeMemories = searchHits
          .map((hit) => hit.entry)
          .filter((entry) => isImeSafeMemory(entry, nowIso));
        return {
          augmentation: { memories: safeMemories },
          citations: [],
        };
      }

      case "rewrite":
      case "voice_polish": {
        const [speechCustomWords, rulesPage] = yield* Effect.all(
          [
            loadSpeechCustomWords(),
            runBounded(
              memoryStore.list(owner, {
                scopeKind: "global",
                statuses: ["active"],
                kinds: ["workingRule"],
                sensitivities: ["standard"],
                limit: 5,
              }),
              FAST_MEMORY_TIMEOUT,
              { entries: [], nextCursor: null },
            ),
          ],
          { concurrency: 2 },
        );
        const safeRules = rulesPage.entries.filter((entry) => isImeSafeMemory(entry, nowIso));
        return {
          augmentation: {
            speechCustomWords,
            workingRules: safeRules,
          },
          citations: [],
        };
      }
    }
  });

  const health: SilanImeAssistService["Service"]["health"] = Effect.fn(
    "SilanImeAssistService.health",
  )(function* (input) {
    const [descriptor, modelConfigured] = yield* Effect.all(
      [
        serverEnvironment.getDescriptor,
        driver.binding.pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ),
      ],
      { concurrency: 2 },
    );
    return {
      environmentId: descriptor.environmentId,
      environmentName: descriptor.label,
      serverVersion: descriptor.serverVersion,
      modelConfigured,
      memoryAvailable: true,
      serverAsrAvailable: false,
      grantedScopes: [...input.grantedScopes],
    } satisfies ImeHealthResponse;
  });

  const assist: SilanImeAssistService["Service"]["assist"] = Effect.fn(
    "SilanImeAssistService.assist",
  )(function* (input) {
    if (input.sessionId !== undefined) {
      yield* checkRateLimit(input.sessionId);
    }

    yield* Effect.annotateCurrentSpan({
      "ime.task": input.request.task,
      "ime.scene": input.request.context.scene,
    });

    const bindingResult = yield* driver.binding.pipe(
      Effect.map((binding) => ({ ok: true as const, binding })),
      Effect.catch((error) =>
        error.reason === "unconfigured"
          ? Effect.fail(new SilanImeModelUnconfiguredError({}))
          : Effect.succeed({ ok: false as const, error }),
      ),
    );

    if (!bindingResult.ok) {
      return Stream.succeed(mapModelErrorToEvent(bindingResult.error));
    }

    if (input.request.task === "complete") {
      const effectivePrefix =
        input.request.payload?.prefixBeforeCursor &&
        input.request.payload.prefixBeforeCursor.length > 0
          ? input.request.payload.prefixBeforeCursor
          : (input.request.context.textBeforeCursor ?? "");
      if (effectivePrefix.trim().length === 0) {
        return Stream.succeed<ImeAssistSseEvent>({
          event: "done",
          data: { citations: [] },
        });
      }
    }

    const environmentId = yield* serverEnvironment.getEnvironmentId;
    const owner: SilanMemoryOwner = { environmentId, ownerScope: LOCAL_OWNER_SCOPE };
    const { augmentation, citations } = yield* retrieveContext(owner, input.request);
    const built = buildImeAssistPrompt(input.request, augmentation);

    const maxTokens =
      bindingResult.binding.maxOutputTokens !== undefined
        ? Math.min(built.maxTokens, Math.max(1, bindingResult.binding.maxOutputTokens))
        : built.maxTokens;

    const modelRequest: SilanModelRequest = {
      selection: bindingResult.binding.selection,
      messages: [...built.messages],
      temperature: built.temperature,
      maxTokens,
      reasoningEffort: "none",
      firstOutputTimeoutMs: built.firstOutputTimeoutMs,
    };

    const callerSignal = input.signal;
    return Stream.unwrap(
      Effect.gen(function* () {
        const controller = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const abortController = new AbortController();
            const onCallerAbort = () => abortController.abort();
            if (callerSignal !== undefined) {
              if (callerSignal.aborted) {
                abortController.abort();
              } else {
                callerSignal.addEventListener("abort", onCallerAbort, { once: true });
              }
            }
            return { abortController, onCallerAbort };
          }),
          ({ abortController, onCallerAbort }) =>
            Effect.sync(() => {
              if (callerSignal !== undefined) {
                callerSignal.removeEventListener("abort", onCallerAbort);
              }
              abortController.abort();
            }),
        );

        let emittedTerminal = false;
        const upstream = bindingResult.binding
          .stream(modelRequest, controller.abortController.signal)
          .pipe(
            Stream.filterMap((event): Result.Result<ImeAssistSseEvent, void> => {
              if (event.type === "textDelta") {
                return Result.succeed({ event: "delta", data: { text: event.text } });
              }
              if (event.type === "completed") {
                emittedTerminal = true;
                const usage = mapUsage(event.usage);
                return Result.succeed({
                  event: "done",
                  data: {
                    citations,
                    ...(usage !== undefined ? { usage } : {}),
                  },
                });
              }
              return Result.failVoid;
            }),
            Stream.catch((error) => {
              emittedTerminal = true;
              if (controller.abortController.signal.aborted && error.reason === "aborted") {
                return Stream.empty;
              }
              return Stream.succeed(mapModelErrorToEvent(error));
            }),
          );

        const trailingDone = Stream.suspend(() =>
          emittedTerminal || controller.abortController.signal.aborted
            ? Stream.empty
            : Stream.succeed<ImeAssistSseEvent>({
                event: "done",
                data: { citations },
              }),
        );

        return Stream.concat(upstream, trailingDone);
      }),
    );
  });

  return SilanImeAssistService.of({
    health,
    assist,
  });
});

export const layer = Layer.effect(SilanImeAssistService, make);
