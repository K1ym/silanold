// @effect-diagnostics nodeBuiltinImport:off -- S2 native read_authorized_file reads files inside registered authorized roots.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { ModelTypes } from "@silan/drivers";
import {
  normalizeRelPath,
  type AccessTier,
  type CanvasPatchResult,
  type ScoredTensionNomination,
  type SilanMind,
  type SourceRecord,
} from "@silan/mind";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import type { EvolutionAndOutletGate, StagedOutletActionRecord } from "./EvolutionAndOutletGate.ts";
import { canonicalJson } from "./ReplayAndCalibration.ts";
import { SilanRuntimeError } from "./RuntimeTypes.ts";

export const S2_NATIVE_TOOL_NAMES = [
  "read_authorized_file",
  "apply_canvas_patch",
  "nominate_tensions",
  "stage_controlled_outlet",
] as const;

export type S2NativeToolName = (typeof S2_NATIVE_TOOL_NAMES)[number];

export const S2_NATIVE_TOOL_DEFINITIONS: ReadonlyArray<ModelTypes.DriverToolDefinition> = [
  {
    name: "read_authorized_file",
    description:
      "Read a UTF-8 file from an authorized local root and register it as a primary source.",
    parameters: {
      type: "object",
      properties: {
        rootId: { type: "string" },
        relPath: { type: "string" },
        accessTier: { type: "string", enum: ["local_only", "cloud_ok"] },
      },
      required: ["rootId", "relPath"],
    },
  },
  {
    name: "apply_canvas_patch",
    description: "Submit a base_revision-guarded paragraph patch to the active canvas document.",
    parameters: {
      type: "object",
      properties: {
        docId: { type: "string" },
        blockId: { type: "string" },
        baseRevision: { type: "number" },
        nextContent: { type: "string" },
        sourceRefs: { type: "array", items: { type: "string" } },
      },
      required: ["docId", "blockId", "baseRevision", "nextContent"],
    },
  },
  {
    name: "nominate_tensions",
    description:
      "Recall structural cross-domain TensionCards and local baseline citations from SilanMind.",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string" },
        predicates: { type: "array", items: { type: "string" } },
        domainSig: { type: "string" },
        limit: { type: "number" },
      },
      required: ["text"],
    },
  },
  {
    name: "stage_controlled_outlet",
    description:
      "Stage an outbound message or external action behind CD-12 Mark-to-Current-World and ControlledOutlet.",
    parameters: {
      type: "object",
      properties: {
        channel: { type: "string" },
        target: { type: "string" },
        draftTitle: { type: "string" },
        calmDraft: { type: "string" },
        softDraft: { type: "string" },
        recipient: { type: "string" },
        amount: { type: ["number", "string"] },
        currency: { type: "string" },
        payload: { type: "object" },
      },
      required: ["channel", "target", "calmDraft"],
    },
  },
];

export interface S2ToolExecutionContext {
  readonly mind: SilanMind["Service"];
  readonly evolutionGate: EvolutionAndOutletGate;
  readonly authorizedRoots: Readonly<Record<string, string>>;
  readonly matterId?: string | undefined;
  readonly defaultAccessTier?: AccessTier | undefined;
  readonly watchedSourceIds?: ReadonlyArray<string> | undefined;
  readonly onHeavyHarness?:
    | ((args: Readonly<Record<string, unknown>>) => Effect.Effect<string, SilanRuntimeError>)
    | undefined;
  readonly atMs: number;
}

export interface S2ToolSideEffects {
  readonly ingestedSources: SourceRecord[];
  readonly canvasPatches: Array<{
    readonly docTitle: string;
    readonly blockId: string;
    readonly result: CanvasPatchResult;
  }>;
  readonly nominatedTensions: ScoredTensionNomination[];
  readonly stagedOutlets: StagedOutletActionRecord[];
}

export function createEmptyS2SideEffects(): S2ToolSideEffects {
  return {
    ingestedSources: [],
    canvasPatches: [],
    nominatedTensions: [],
    stagedOutlets: [],
  };
}

function resolveAuthorizedPath(
  authorizedRoots: Readonly<Record<string, string>>,
  rootId: string,
  rawRelPath: string,
): Result.Result<{ readonly normalizedRel: string; readonly absPath: string }, SilanRuntimeError> {
  const baseDir = authorizedRoots[rootId];
  if (baseDir === undefined) {
    return Result.fail(
      new SilanRuntimeError({
        operation: "read_authorized_file",
        reason: "unauthorizedPath",
        detail: `Unregistered rootId '${rootId}'`,
      }),
    );
  }
  let normalizedRel: string;
  try {
    normalizedRel = normalizeRelPath(rawRelPath);
  } catch (cause) {
    return Result.fail(
      new SilanRuntimeError({
        operation: "read_authorized_file",
        reason: "unauthorizedPath",
        detail: rawRelPath,
        cause,
      }),
    );
  }
  const resolvedRoot = NodePath.resolve(baseDir);
  const absPath = NodePath.resolve(resolvedRoot, normalizedRel);
  const inside = absPath === resolvedRoot || absPath.startsWith(`${resolvedRoot}${NodePath.sep}`);
  if (!inside) {
    return Result.fail(
      new SilanRuntimeError({
        operation: "read_authorized_file",
        reason: "unauthorizedPath",
        detail: rawRelPath,
      }),
    );
  }
  return Result.succeed({ normalizedRel, absPath });
}

export const executeS2NativeToolCall = Effect.fn("SilanRuntime.S2NativeTool.execute")(function* (
  ctx: S2ToolExecutionContext,
  effects: S2ToolSideEffects,
  call: { readonly toolName: string; readonly arguments: Readonly<Record<string, unknown>> },
) {
  const args = call.arguments;
  if (call.toolName === "read_authorized_file") {
    const rootId = typeof args.rootId === "string" ? args.rootId : "";
    const relPath = typeof args.relPath === "string" ? args.relPath : "";
    const resolved = resolveAuthorizedPath(ctx.authorizedRoots, rootId, relPath);
    if (Result.isFailure(resolved)) {
      return canonicalJson({ ok: false, error: resolved.failure.message });
    }
    const readRes = yield* Effect.try({
      try: () => NodeFS.readFileSync(resolved.success.absPath, "utf8"),
      catch: (cause) =>
        new SilanRuntimeError({
          operation: "read_authorized_file",
          reason: "notFound",
          detail: resolved.success.normalizedRel,
          cause,
        }),
    }).pipe(Effect.result);
    if (Result.isFailure(readRes)) {
      return canonicalJson({ ok: false, error: readRes.failure.message });
    }
    const accessTier: AccessTier =
      args.accessTier === "cloud_ok" || args.accessTier === "local_only"
        ? args.accessTier
        : (ctx.defaultAccessTier ?? "local_only");
    const recorded = yield* ctx.mind
      .recordSource({
        kind: "file",
        title: resolved.success.normalizedRel,
        content: readRes.success,
        author: "external",
        accessTier,
        fileRef: { rootId, relPath: resolved.success.normalizedRel },
        matterId: ctx.matterId,
        atMs: ctx.atMs,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SilanRuntimeError({
              operation: "read_authorized_file",
              reason: "mindFailure",
              detail: cause.message,
              cause,
            }),
        ),
      );
    effects.ingestedSources.push(recorded);
    return canonicalJson({
      ok: true,
      sourceId: recorded.sourceId,
      rootId,
      relPath: resolved.success.normalizedRel,
      content: recorded.content,
    });
  }

  if (call.toolName === "apply_canvas_patch") {
    const docId = typeof args.docId === "string" ? args.docId : "";
    const blockId = typeof args.blockId === "string" ? args.blockId : "";
    const baseRevision = typeof args.baseRevision === "number" ? args.baseRevision : 0;
    const nextContent = typeof args.nextContent === "string" ? args.nextContent : "";
    const sourceRefs = Array.isArray(args.sourceRefs)
      ? args.sourceRefs.filter((x): x is string => typeof x === "string")
      : effects.ingestedSources.map((src) => src.sourceId);

    const docRes = yield* ctx.mind.getCanvasDoc(docId).pipe(Effect.result);
    const docTitle = Result.isSuccess(docRes) ? docRes.success.title : docId;
    const patchRes = yield* ctx.mind
      .applyCanvasPatch({
        docId,
        blockId,
        baseRevision,
        nextContent,
        actor: "model",
        sourceRefs,
        atMs: ctx.atMs,
      })
      .pipe(Effect.result);
    if (Result.isFailure(patchRes)) {
      return canonicalJson({ ok: false, error: patchRes.failure.message });
    }
    effects.canvasPatches.push({ docTitle, blockId, result: patchRes.success });
    return canonicalJson({
      ok: true,
      status: patchRes.success.status,
      patchId: patchRes.success.patchId,
      docRevision: patchRes.success.docRevision,
      blockRevision: patchRes.success.blockRevision,
      ...(patchRes.success.status === "margin_proposal"
        ? { proposalId: patchRes.success.proposal.proposalId }
        : {}),
    });
  }

  if (call.toolName === "nominate_tensions") {
    const text = typeof args.text === "string" ? args.text : "";
    const predicates = Array.isArray(args.predicates)
      ? args.predicates.filter((x): x is string => typeof x === "string")
      : undefined;
    const domainSig = typeof args.domainSig === "string" ? args.domainSig : undefined;
    const limit = typeof args.limit === "number" ? args.limit : 3;
    const nomRes = yield* ctx.mind
      .nominateCrossDomainTensions(
        {
          text,
          predicates,
          domainSig,
          excludeMatterId: ctx.matterId,
        },
        { limit },
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new SilanRuntimeError({
              operation: "nominate_tensions",
              reason: "mindFailure",
              detail: cause.message,
              cause,
            }),
        ),
      );
    for (const nom of nomRes.nominations) {
      effects.nominatedTensions.push(nom);
    }
    return canonicalJson({
      ok: true,
      nominations: nomRes.nominations.map((item) => ({
        cardId: item.card.cardId,
        predicates: item.card.predicates,
        abstract: item.card.abstract,
        openQuestions: item.card.openQuestions,
        score: item.score,
      })),
      baselineRecallCount: nomRes.baselineRecall.length,
    });
  }

  if (call.toolName === "stage_controlled_outlet") {
    const channel = typeof args.channel === "string" ? args.channel : "message";
    const target = typeof args.target === "string" ? args.target : "external";
    const calmDraft = typeof args.calmDraft === "string" ? args.calmDraft : "";
    const softDraft = typeof args.softDraft === "string" ? args.softDraft : calmDraft;
    const draftTitle = typeof args.draftTitle === "string" ? args.draftTitle : undefined;
    const recipient = typeof args.recipient === "string" ? args.recipient : target;
    const amount =
      typeof args.amount === "number" || typeof args.amount === "string" ? args.amount : undefined;
    const currency = typeof args.currency === "string" ? args.currency : undefined;
    const payload =
      typeof args.payload === "object" && args.payload !== null
        ? (args.payload as Readonly<Record<string, unknown>>)
        : { body: calmDraft };
    const watched = [
      ...(ctx.watchedSourceIds ?? []),
      ...effects.ingestedSources.map((src) => src.sourceId),
    ];
    const staged = yield* ctx.evolutionGate.stageOutletAction({
      matterId: ctx.matterId,
      channel,
      target,
      draftTitle,
      calmDraft,
      softDraft,
      payload,
      authorizedSnapshot: {
        recipient,
        amount,
        currency,
        externalTarget: target,
      },
      watchedSourceIds: [...new Set(watched)],
      atMs: ctx.atMs,
    });
    effects.stagedOutlets.push(staged);
    return canonicalJson({
      ok: true,
      stagedId: staged.stagedId,
      worldDigest: staged.baseline.worldDigest,
      status: staged.status,
    });
  }

  if (call.toolName === "heavy_harness" && ctx.onHeavyHarness !== undefined) {
    const output = yield* ctx.onHeavyHarness(args);
    return canonicalJson({ ok: true, output });
  }

  return canonicalJson({ ok: false, error: `Unsupported tool '${call.toolName}'` });
});

export interface RunS2NativeToolLoopInput {
  readonly driver: ModelTypes.ModelDriverClient;
  readonly model: string;
  readonly systemPrefix?: string | undefined;
  readonly systemContext?: string | undefined;
  readonly userPrompt: string;
  readonly toolContext: S2ToolExecutionContext;
  readonly maxIterations?: number | undefined;
}

export interface S2NativeToolLoopResult {
  readonly text: string;
  readonly iterations: number;
  readonly events: ReadonlyArray<ModelTypes.DriverStreamEvent>;
  readonly sideEffects: S2ToolSideEffects;
}

export const runS2NativeToolLoop = Effect.fn("SilanRuntime.S2NativeTool.loop")(function* (
  input: RunS2NativeToolLoopInput,
) {
  const maxIterations = Math.max(1, input.maxIterations ?? 6);
  const messages: ModelTypes.DriverMessage[] = [];
  if (input.systemPrefix && input.systemPrefix.trim().length > 0) {
    messages.push({ role: "system", content: input.systemPrefix.trim() });
  }
  if (input.systemContext && input.systemContext.trim().length > 0) {
    messages.push({ role: "system", content: input.systemContext.trim() });
  }
  messages.push({ role: "user", content: input.userPrompt });

  const tools: ModelTypes.DriverToolDefinition[] = [...S2_NATIVE_TOOL_DEFINITIONS];
  if (input.toolContext.onHeavyHarness !== undefined) {
    tools.push({
      name: "heavy_harness",
      description: "Optional heavy external CLI tool for cross-repo builds.",
      parameters: { type: "object", properties: { task: { type: "string" } }, required: ["task"] },
    });
  }

  const sideEffects = createEmptyS2SideEffects();
  const allEvents: ModelTypes.DriverStreamEvent[] = [];
  let finalText = "";
  let iterations = 0;

  for (let step = 0; step < maxIterations; step += 1) {
    iterations += 1;
    const stepEvents = yield* Stream.runCollect(
      input.driver.stream({
        model: input.model,
        messages: [...messages],
        tools,
      }),
    ).pipe(
      Effect.mapError(
        (cause) =>
          new SilanRuntimeError({
            operation: "runS2NativeToolLoop",
            reason: "driverFailure",
            detail: cause.message,
            cause,
          }),
      ),
    );

    const textChunks: string[] = [];
    const toolCalls: ModelTypes.DriverToolCall[] = [];
    for (const ev of stepEvents) {
      allEvents.push(ev);
      if (ev.type === "text-delta") {
        textChunks.push(ev.text);
      } else if (ev.type === "tool-call") {
        toolCalls.push({
          index: ev.index,
          toolCallId: ev.toolCallId,
          toolName: ev.toolName,
          arguments: ev.arguments,
          ...(ev.extraContent === undefined ? {} : { extraContent: ev.extraContent }),
        });
      }
    }

    const stepText = textChunks.join("");
    if (stepText.length > 0) {
      finalText = stepText;
    }

    messages.push({
      role: "assistant",
      content: stepText.length > 0 ? stepText : null,
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
    });

    if (toolCalls.length === 0) {
      break;
    }

    for (const call of toolCalls) {
      const observation = yield* executeS2NativeToolCall(input.toolContext, sideEffects, call);
      messages.push({
        role: "tool",
        toolCallId: call.toolCallId,
        content: observation,
      });
    }
  }

  return {
    text: finalText,
    iterations,
    events: allEvents,
    sideEffects,
  } satisfies S2NativeToolLoopResult;
});

export {
  buildUnanchoredRedTeamRequest,
  runUnanchoredRedTeam,
  type UnanchoredRedTeamInput,
  type UnanchoredRedTeamOutcome,
} from "./UnanchoredRedTeam.ts";
