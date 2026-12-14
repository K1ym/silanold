import {
  AnthropicMessagesDriver,
  MetacogPreflight,
  OpenAICompatibleDriver,
  type ModelTypes,
} from "@silan/drivers";
import type { SilanMind } from "@silan/mind";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";

import { SilanDeskPersistenceError } from "./SilanDeskTypes.ts";
import {
  compileTurnToOpenUILang,
  resolveInStreamControlReply,
  type SilanCanvasDocument,
  type SilanLinkBookmarkInput,
  type SilanTurnCompileInput,
} from "./silanStreamBridge.ts";

export interface SilanDeskDriverConfig {
  readonly provider: "openai" | "anthropic";
  readonly baseUrl: string;
  readonly apiKey?: string | undefined;
  readonly model?: string | undefined;
}

export interface GenerateDeskTurnInput {
  readonly mind: SilanMind["Service"];
  readonly turnId: string;
  readonly topicId: string;
  readonly topicTitle: string;
  readonly rawText: string;
  readonly selectedModel: string;
  readonly userBookmark: SilanLinkBookmarkInput | null;
  readonly currentCanvas: SilanCanvasDocument;
  readonly commandSourceId: string;
  readonly trackedSourceIds: ReadonlyArray<string>;
  readonly nowMs: number;
  readonly driverConfig?: SilanDeskDriverConfig | undefined;
  readonly interruptPreviousTurn: Effect.Effect<void>;
  readonly trackDriverFiber: (fiber: Fiber.Fiber<unknown, unknown>) => void;
}

export interface GeneratedDeskTurnOutcome {
  readonly turnInput: SilanTurnCompileInput;
  readonly openuiLang: string;
  readonly updatedCanvas: SilanCanvasDocument | null;
  readonly memoriesChanged: boolean;
  readonly addedSourceIds: ReadonlyArray<string>;
}

const COLLOQUIAL_TRAIL_RE = /(?:那条|这条|那个|这个|那份|这份|记忆|材料|口径|来源|记录|吧|了)+$/u;

export type FourWordKind = "stop" | "drop" | "avoid" | "delete";

export function parseFourWordControl(
  rawText: string,
): { readonly kind: FourWordKind; readonly target: string } | null {
  const trimmed = rawText.trim();
  if (trimmed === "停") return { kind: "stop", target: "" };
  if (trimmed === "算了" || /^算了(?:吧|先)?[。！!]?$/u.test(trimmed)) {
    return { kind: "drop", target: "" };
  }
  if (trimmed === "别用" || trimmed.startsWith("别用")) {
    const rawTarget = trimmed
      .slice("别用".length)
      .replace(/^[\s:：,，"'“”《》]+|[\s"'“”》.。！!]+$/gu, "")
      .trim();
    return { kind: "avoid", target: rawTarget };
  }
  if (trimmed === "删掉" || trimmed.startsWith("删掉")) {
    const rawTarget = trimmed
      .slice("删掉".length)
      .replace(/^[\s:：,，"'“”《》]+|[\s"'“”》.。！!]+$/gu, "")
      .trim();
    return { kind: "delete", target: rawTarget };
  }
  return null;
}

function matchesControlTarget(haystack: string, rawTarget: string): boolean {
  const cleanHaystack = haystack.toLowerCase();
  const full = rawTarget.toLowerCase().trim();
  if (full.length === 0) return false;
  if (cleanHaystack.includes(full)) return true;
  const stripped = full.replace(COLLOQUIAL_TRAIL_RE, "").trim();
  return stripped.length >= 2 && cleanHaystack.includes(stripped);
}

export const handleFourWordControl = Effect.fn("SilanDeskControls.handleFourWordControl")(
  function* (
    control: { readonly kind: FourWordKind; readonly target: string },
    input: GenerateDeskTurnInput,
  ): Effect.fn.Return<GeneratedDeskTurnOutcome, SilanDeskPersistenceError> {
    const { mind, rawText, topicId, commandSourceId, trackedSourceIds, nowMs } = input;
    const affectedPills: Array<string> = [];
    const affectedExcerpts: Array<string> = [];
    let memoriesChanged = false;

    if (control.kind === "stop" || control.kind === "drop") {
      yield* input.interruptPreviousTurn;
      yield* mind
        .recordAmbientEvent({
          kind: "stated_override",
          matterId: topicId,
          detailText: control.kind === "stop" ? "停" : "算了",
          atMs: nowMs,
        })
        .pipe(
          Effect.mapError(
            (cause) => new SilanDeskPersistenceError({ operation: "control.stopOrDrop", cause }),
          ),
        );
    } else {
      const activeMemories = yield* mind
        .listPlainMemories({ includeInferred: true })
        .pipe(
          Effect.mapError(
            (cause) => new SilanDeskPersistenceError({ operation: "control.listMemories", cause }),
          ),
        );

      const activeSources: Array<{
        readonly sourceId: string;
        readonly title: string;
        readonly content: string;
        readonly uri: string | null;
      }> = [];
      for (const sourceId of trackedSourceIds) {
        if (sourceId === commandSourceId) continue;
        const found = yield* mind.getSource(sourceId).pipe(Effect.option);
        if (Option.isSome(found) && found.value.retractedAt === null) {
          activeSources.push(found.value);
        }
      }

      if (control.target.length > 0) {
        for (const src of activeSources) {
          const haystack = `${src.sourceId} ${src.title} ${src.content} ${src.uri ?? ""}`;
          if (matchesControlTarget(haystack, control.target)) {
            const impact = yield* mind
              .retractSource(src.sourceId, nowMs)
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SilanDeskPersistenceError({ operation: "control.retractSource", cause }),
                ),
              );
            affectedPills.push(`已撤权原件 · ${src.title || src.sourceId}`);
            affectedExcerpts.push(`级联失效 ${impact.invalidatedBeliefIds.length} 条下游记录`);
            if (impact.invalidatedBeliefIds.length > 0) memoriesChanged = true;
          }
        }
        for (const mem of activeMemories) {
          if (matchesControlTarget(`${mem.id} ${mem.text}`, control.target)) {
            yield* mind
              .invalidateBelief(mem.id, nowMs)
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SilanDeskPersistenceError({ operation: "control.invalidateBelief", cause }),
                ),
              );
            affectedPills.push("已移除记忆条目");
            affectedExcerpts.push(mem.text);
            memoriesChanged = true;
          }
        }
      } else if (control.kind === "delete" && activeMemories[0] !== undefined) {
        const latestMem = activeMemories[0];
        yield* mind
          .invalidateBelief(latestMem.id, nowMs)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SilanDeskPersistenceError({ operation: "control.invalidateLatest", cause }),
            ),
          );
        affectedPills.push("已移除最近记忆");
        affectedExcerpts.push(latestMem.text);
        memoriesChanged = true;
      } else if (control.kind === "avoid" && activeSources.at(-1) !== undefined) {
        const latestSrc = activeSources.at(-1)!;
        const impact = yield* mind
          .retractSource(latestSrc.sourceId, nowMs)
          .pipe(
            Effect.mapError(
              (cause) =>
                new SilanDeskPersistenceError({ operation: "control.retractLatest", cause }),
            ),
          );
        affectedPills.push(`已停用材料 · ${latestSrc.title || latestSrc.sourceId}`);
        affectedExcerpts.push(`级联失效 ${impact.invalidatedBeliefIds.length} 条下游记录`);
        if (impact.invalidatedBeliefIds.length > 0) memoriesChanged = true;
      }
    }

    const turnInput: SilanTurnCompileInput = {
      prose: resolveInStreamControlReply(rawText),
      ...(affectedPills.length > 0
        ? {
            sources: {
              sourceGroupId: `ctrl_${input.turnId}`,
              pills: affectedPills,
              excerpts: affectedExcerpts,
            },
          }
        : {}),
    };

    return {
      turnInput,
      openuiLang: compileTurnToOpenUILang(turnInput),
      updatedCanvas: null,
      memoriesChanged,
      addedSourceIds: [],
    };
  },
);

export const tryConfiguredModelDriver = Effect.fn("SilanDeskControls.tryConfiguredModelDriver")(
  function* (input: GenerateDeskTurnInput) {
    const cfg = input.driverConfig;
    if (!cfg || cfg.baseUrl.trim().length === 0) return Option.none<SilanTurnCompileInput>();

    const maybeHttp = yield* Effect.serviceOption(HttpClient.HttpClient);
    if (Option.isNone(maybeHttp)) return Option.none<SilanTurnCompileInput>();

    const frame = yield* input.mind
      .reduceSituationFrame(input.nowMs)
      .pipe(Effect.orElseSucceed(() => null));
    const memories = yield* input.mind
      .listPlainMemories({ limit: 6, includeInferred: true })
      .pipe(Effect.orElseSucceed(() => []));
    const recall = yield* input.mind
      .nominateCrossDomainTensions({ text: input.rawText }, { limit: 2, recallLimit: 3 })
      .pipe(Effect.orElseSucceed(() => ({ nominations: [], baselineRecall: [] })));

    const citedSources: Array<MetacogPreflight.CitedSourceSnippet> = [
      ...recall.baselineRecall.map((hit) => ({ sourceId: hit.entityId, excerpt: hit.snippet })),
      ...memories.slice(0, 3).map((mem) => ({ sourceId: mem.id, excerpt: mem.text })),
    ];

    const connection: ModelTypes.DriverConnection = {
      baseUrl: cfg.baseUrl,
      ...(cfg.apiKey !== undefined ? { apiKey: cfg.apiKey } : {}),
      firstOutputTimeoutMs: 12_000,
    };
    const client =
      cfg.provider === "anthropic"
        ? AnthropicMessagesDriver.makeClient(connection)
        : OpenAICompatibleDriver.makeClient(connection);

    const systemLines = [
      "你是 Silan，温润克制、直接说人话的随身幕僚。严禁输出机器耗时头或闪烁星标。",
      frame ? `当前处境：${frame.narrative3Lines.join(" / ")}` : "",
      memories.length > 0 ? `已记住的分寸：${memories.map((m) => m.text).join("；")}` : "",
    ].filter((line) => line.length > 0);

    const completed = yield* Effect.scoped(
      Effect.gen(function* () {
        const fiber = yield* client
          .completeText({
            model: cfg.model ?? input.selectedModel,
            maxTokens: 512,
            messages: [
              { role: "system", content: systemLines.join("\n") },
              { role: "user", content: input.rawText },
            ],
          })
          .pipe(
            Effect.provideService(HttpClient.HttpClient, maybeHttp.value),
            Effect.option,
            Effect.forkScoped,
          );
        input.trackDriverFiber(fiber);
        return yield* Fiber.join(fiber);
      }),
    );

    if (Option.isNone(completed) || completed.value.trim().length === 0) {
      return Option.none<SilanTurnCompileInput>();
    }

    const preflight = yield* MetacogPreflight.runMetacogPreflight({
      candidateDraft: completed.value,
      citedSources,
    });
    const pills = citedSources.slice(0, 2).map((s) => s.excerpt.slice(0, 22));
    const excerpts = citedSources.slice(0, 2).map((s) => s.excerpt);

    return Option.some<SilanTurnCompileInput>({
      prose: preflight.passed ? completed.value.trim() : completed.value.trim(),
      ...(pills.length > 0
        ? { sources: { sourceGroupId: `drv_${input.turnId}`, pills, excerpts } }
        : {}),
    });
  },
);
