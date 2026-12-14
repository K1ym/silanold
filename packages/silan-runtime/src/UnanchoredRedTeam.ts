import type { ModelTypes } from "@silan/drivers";
import type { SourceRecord } from "@silan/mind";
import * as Effect from "effect/Effect";

import { SilanRuntimeError } from "./RuntimeTypes.ts";

export interface UnanchoredRedTeamInput {
  readonly model: string;
  readonly rawUserUtterances: ReadonlyArray<string>;
  readonly rawOriginalSources: ReadonlyArray<SourceRecord>;
}

export interface UnanchoredRedTeamOutcome {
  readonly triggered: true;
  readonly model: string;
  readonly request: ModelTypes.DriverModelRequest;
  readonly findings: string;
  readonly hasCounterevidence: boolean;
}

export function buildUnanchoredRedTeamRequest(
  input: UnanchoredRedTeamInput,
): ModelTypes.DriverModelRequest {
  const nonAiOriginals = input.rawOriginalSources.filter(
    (src) => src.author !== "ai" && src.retractedAt === null,
  );
  const sourcesBlock = nonAiOriginals
    .map(
      (src) =>
        `[source:${src.sourceId} kind=${src.kind} title=${JSON.stringify(src.title)}]\n${src.content}`,
    )
    .join("\n\n");
  const utterancesBlock = input.rawUserUtterances
    .map((line, idx) => `[utterance_${idx + 1}] ${line}`)
    .join("\n");

  return {
    model: input.model,
    temperature: 0.1,
    maxTokens: 512,
    messages: [
      {
        role: "system",
        content:
          "You are an independent, unanchored red-team auditor. You receive ONLY raw original materials and the user's raw words (zero prior model conclusions). Identify concrete counter-evidence, denominator omissions, or single-point fragile assumptions grounded in the originals. If no genuine counter-evidence exists, respond exactly with NO_COUNTEREVIDENCE.",
      },
      {
        role: "user",
        content: `<raw_sources>\n${sourcesBlock || "(none)"}\n</raw_sources>\n\n<raw_user_utterances>\n${utterancesBlock}\n</raw_user_utterances>`,
      },
    ],
  };
}

export const runUnanchoredRedTeam = Effect.fn("SilanRuntime.RedTeam.runUnanchored")(function* (
  client: ModelTypes.ModelDriverClient,
  input: UnanchoredRedTeamInput,
) {
  const request = buildUnanchoredRedTeamRequest(input);
  const raw = yield* client.completeText(request).pipe(
    Effect.mapError(
      (cause) =>
        new SilanRuntimeError({
          operation: "runUnanchoredRedTeam",
          reason: "driverFailure",
          detail: cause.message,
          cause,
        }),
    ),
  );
  const trimmed = raw.trim();
  const hasCounterevidence = trimmed.length > 0 && !/^NO_COUNTEREVIDENCE\b/iu.test(trimmed);
  return {
    triggered: true,
    model: input.model,
    request,
    findings: trimmed,
    hasCounterevidence,
  } satisfies UnanchoredRedTeamOutcome;
});
