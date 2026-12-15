import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import {
  SilanMemoryConsolidationError,
  type SilanModelRequest,
  type SilanModelTokenUsage,
} from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { SilanPrompts } from "../../context/SilanPrompts.ts";
import { resolveLightweightReasoningEffort } from "../../model/OpenAIResponsesDriver.ts";
import type { SilanModelDriver } from "../../model/SilanModelDriver.ts";
import { formatMemoryScopeLabel } from "../store/types.ts";

const SILAN_CONSOLIDATION_MAX_OUTPUT_TOKENS = 1_024;
const SILAN_CONSOLIDATION_MAX_INPUT_CHARS = 36_000;
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export function makeConsolidationModelCall(deps: {
  readonly model: SilanModelDriver["Service"];
  readonly prompts: SilanPrompts["Service"];
}) {
  const { model, prompts } = deps;

  const callConsolidationModel = Effect.fn("SilanMemoryConsolidator.callModel")(
    function* (entries: ReadonlyArray<SilanMemoryEntry>) {
      const binding = yield* model.binding;
      const items: Array<Record<string, unknown>> = [];
      let chars = 0;
      for (const entry of entries) {
        const item = {
          id: entry.id,
          scope: formatMemoryScopeLabel(entry.scope),
          ...(entry.scope.kind === "space" || entry.scope.kind === "botInSpace"
            ? { spaceId: entry.scope.spaceId }
            : {}),
          kind: entry.kind,
          summary: entry.summary,
          body: entry.body,
          updatedAt: entry.updatedAt,
        };
        const serialized = encodeUnknownJson(item);
        if (chars + serialized.length > SILAN_CONSOLIDATION_MAX_INPUT_CHARS && items.length > 0) {
          break;
        }
        chars += serialized.length;
        items.push(item);
      }
      const reasoningEffort = resolveLightweightReasoningEffort(
        binding.selection.model,
        binding.reasoningEffort,
      );
      const request: SilanModelRequest = {
        selection: binding.selection,
        messages: [
          prompts.consolidation,
          { role: "user", content: encodeUnknownJson({ memories: items }) },
        ],
        // Reply-only: no tools are exposed during consolidation.
        maxTokens: SILAN_CONSOLIDATION_MAX_OUTPUT_TOKENS,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      };

      let rawText = "";
      let usage: SilanModelTokenUsage | undefined;
      let sawToolCall = false;
      yield* binding.stream(request).pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            if (event.type === "textDelta") rawText += event.text;
            else if (event.type === "toolCallCompleted" || event.type === "toolCallDelta") {
              sawToolCall = true;
            } else if (event.type === "completed") usage = event.usage;
          }),
        ),
      );

      return {
        model: binding.selection.model,
        rawText,
        sawToolCall,
        inputTokens: usage?.inputTokens ?? 0,
        outputTokens: usage?.outputTokens ?? 0,
        costUsd: usage?.costUsd ?? 0,
      };
    },
    Effect.mapError(() => new SilanMemoryConsolidationError({ reason: "modelUnavailable" })),
  );

  return { callConsolidationModel };
}

export type SilanConsolidationModelCall = ReturnType<typeof makeConsolidationModelCall>;
