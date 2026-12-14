import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import {
  TrimmedNonEmptyString,
  type DriverModelError,
  type DriverModelRequest,
  type ModelDriverClient,
} from "./ModelTypes.ts";

export const SEED_TENSION_PREDICATES = [
  "SILENCE_AS_EVIDENCE",
  "SURVIVORSHIP_BIAS",
  "GOODHART_DRIFT",
  "ASYMMETRIC_REVERSIBILITY",
  "OBSERVER_SELECTION",
  "THRESHOLD_CLIFF",
  "DENOMINATOR_SHIFT",
  "DELAYED_FEEDBACK_TRAP",
  "LOCAL_OPTIMUM_LOCK",
  "BASE_RATE_NEGLECT",
  "MORAL_HAZARD_TRANSFER",
  "SIGNAL_DILUTION",
  "SINGLE_POINT_PREMISE",
  "COMPOSITION_FALLACY",
  "ANCHORING_INERTIA",
  "INCENTIVE_INVERSION",
  "PATH_DEPENDENCE",
  "REGIME_BOUNDARY_CROSSING",
  "HIDDEN_COVARIATE",
  "CAPACITY_BOTTLENECK_SHIFT",
  "OPTION_VALUE_EROSION",
  "TAIL_RISK_CONCEALMENT",
  "FALSE_EQUIVALENCE",
  "SELF_FULFILLING_BASELINE",
  "SECOND_ORDER_REBOUND",
  "INFORMATION_CASCADE",
  "TEMPORAL_DISCOUNT_MISMATCH",
  "BATCH_LATENCY_TRADEOFF",
  "AUTHORITY_LAUNDERING",
  "NEGATIVE_SPACE_CONSTRAINT",
] as const;

export type SeedTensionPredicate = (typeof SEED_TENSION_PREDICATES)[number];
const SEED_PREDICATE_SET: ReadonlySet<string> = new Set<string>(SEED_TENSION_PREDICATES);

const FragilityScore = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)).check(
  Schema.isLessThanOrEqualTo(1),
);

const RawTensionCardJsonSchema = Schema.fromJsonString(
  Schema.Struct({
    claim: TrimmedNonEmptyString,
    abstract: TrimmedNonEmptyString,
    predicates: Schema.Array(TrimmedNonEmptyString).check(Schema.isMinLength(1)),
    roles: Schema.Array(
      Schema.Struct({
        id: TrimmedNonEmptyString,
        role: TrimmedNonEmptyString,
      }),
    ),
    edges: Schema.Array(
      Schema.Struct({
        from: TrimmedNonEmptyString,
        to: TrimmedNonEmptyString,
        relation: TrimmedNonEmptyString,
      }),
    ),
    premises: Schema.Array(
      Schema.Struct({
        text: TrimmedNonEmptyString,
        fragility: FragilityScore,
      }),
    ),
    open_questions: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    openQuestions: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    domain_sig: Schema.optional(TrimmedNonEmptyString),
    domainSig: Schema.optional(TrimmedNonEmptyString),
    source_refs: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    sourceRefs: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  }),
);

const decodeRawTensionJson = Schema.decodeUnknownResult(RawTensionCardJsonSchema);

export interface TensionCardProposal {
  readonly tier: "inferred";
  readonly claim: string;
  readonly abstract: string;
  readonly predicates: ReadonlyArray<string>;
  readonly seedPredicates: ReadonlyArray<SeedTensionPredicate>;
  readonly candidatePredicates: ReadonlyArray<string>;
  readonly roles: ReadonlyArray<{ readonly id: string; readonly role: string }>;
  readonly edges: ReadonlyArray<{
    readonly from: string;
    readonly to: string;
    readonly relation: string;
  }>;
  readonly premises: ReadonlyArray<{ readonly text: string; readonly fragility: number }>;
  readonly openQuestions: ReadonlyArray<string>;
  readonly domainSig: string;
  readonly sourceRefs: ReadonlyArray<string>;
}

export class TensionPromptParseError extends Schema.TaggedError<TensionPromptParseError>()(
  "TensionPromptParseError",
  {
    reason: Schema.Literals([
      "invalidJson",
      "missingDomainSig",
      "leakedForbiddenNoun",
      "undenominalizedAbstract",
    ]),
    leakedNoun: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    if (this.reason === "leakedForbiddenNoun" && this.leakedNoun !== undefined) {
      return `TensionCard abstract leaked domain noun '${this.leakedNoun}'.`;
    }
    return `Failed to parse TensionCard proposal: ${this.reason}.`;
  }
}

export const isTensionPromptParseError = Schema.is(TensionPromptParseError);

export interface WarmTensionPromptOptions {
  readonly sourceRefs: ReadonlyArray<string>;
  readonly forbiddenNouns?: ReadonlyArray<string> | undefined;
  readonly focusHint?: string | undefined;
}

export function buildWarmTensionExtractionPrompt(options: WarmTensionPromptOptions): string {
  const forbiddenLine =
    options.forbiddenNouns && options.forbiddenNouns.length > 0
      ? `Forbidden domain nouns in "abstract" (replace with Role_A, System_X, Metric_M, etc.): ${options.forbiddenNouns.join(", ")}.`
      : 'Replace all domain-specific proper nouns and concrete entities in "abstract" with structural role variables (Role_A, System_X, Metric_M).';
  const focusLine = options.focusHint ? `Focus on tension: ${options.focusHint}` : "";

  return [
    "<hidden_post_turn_extraction>",
    "Using the active prefix context, extract ONE structural TensionCard as strict JSON only (no markdown prose).",
    `Seed predicates (pick >=1, or propose UPPER_SNAKE_CASE only when none fit): ${SEED_TENSION_PREDICATES.join(", ")}.`,
    forbiddenLine,
    focusLine,
    `Source refs to bind: ${JSON.stringify(options.sourceRefs)}.`,
    'Required JSON schema: {"claim":"...","abstract":"...","predicates":["..."],"roles":[{"id":"Role_A","role":"..."}],"edges":[{"from":"Role_A","to":"Metric_M","relation":"..."}],"premises":[{"text":"...","fragility":0.0}],"open_questions":["..."],"domain_sig":"domain.subdomain","source_refs":["..."]}',
    "</hidden_post_turn_extraction>",
  ]
    .filter((line) => line.length > 0)
    .join("\n");
}

export function buildColdFastTrackTensionRequest(input: {
  readonly model: string;
  readonly turnSummary: string;
  readonly sourceRefs: ReadonlyArray<string>;
  readonly forbiddenNouns?: ReadonlyArray<string> | undefined;
}): DriverModelRequest {
  return {
    model: input.model,
    temperature: 0,
    maxTokens: 768,
    messages: [
      {
        role: "system",
        content:
          "You are Silan's structural tension extractor. Emit ONLY a valid TensionCard JSON object with a de-nominalized abstract.",
      },
      {
        role: "user",
        content: `${input.turnSummary}\n\n${buildWarmTensionExtractionPrompt({
          sourceRefs: input.sourceRefs,
          forbiddenNouns: input.forbiddenNouns,
        })}`,
      },
    ],
  };
}

const THOUGHT_BLOCK_PATTERN =
  /<(?:think|thought|thinking)>[\s\S]*?<\/(?:think|thought|thinking)>/giu;

function stripJsonEnvelope(rawOutput: string): string {
  const withoutThoughts = rawOutput.replace(THOUGHT_BLOCK_PATTERN, "").trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(withoutThoughts);
  const candidate = fenced?.[1]?.trim() ?? withoutThoughts;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  return firstBrace >= 0 && lastBrace > firstBrace
    ? candidate.slice(firstBrace, lastBrace + 1)
    : candidate;
}

export function parseTensionCardJson(
  rawOutput: string,
  options?: {
    readonly defaultSourceRefs?: ReadonlyArray<string> | undefined;
    readonly forbiddenNouns?: ReadonlyArray<string> | undefined;
  },
): Result.Result<TensionCardProposal, TensionPromptParseError> {
  const decoded = decodeRawTensionJson(stripJsonEnvelope(rawOutput));
  if (Result.isFailure(decoded)) {
    return Result.fail(new TensionPromptParseError({ reason: "invalidJson" }));
  }
  const value = decoded.success;
  const domainSig = value.domainSig ?? value.domain_sig;
  if (domainSig === undefined) {
    return Result.fail(new TensionPromptParseError({ reason: "missingDomainSig" }));
  }
  if (value.abstract.toLowerCase() === value.claim.toLowerCase()) {
    return Result.fail(new TensionPromptParseError({ reason: "undenominalizedAbstract" }));
  }

  const lowerAbstract = value.abstract.toLowerCase();
  for (const noun of options?.forbiddenNouns ?? []) {
    const trimmed = noun.trim();
    if (trimmed.length > 0 && lowerAbstract.includes(trimmed.toLowerCase())) {
      return Result.fail(
        new TensionPromptParseError({ reason: "leakedForbiddenNoun", leakedNoun: trimmed }),
      );
    }
  }

  const normalizedPredicates = [
    ...new Set(value.predicates.map((predicate) => predicate.trim().toUpperCase())),
  ];
  const seedPredicates: SeedTensionPredicate[] = [];
  const candidatePredicates: string[] = [];
  for (const predicate of normalizedPredicates) {
    if (SEED_PREDICATE_SET.has(predicate)) {
      seedPredicates.push(predicate as SeedTensionPredicate);
    } else {
      candidatePredicates.push(predicate);
    }
  }

  const sourceRefs = value.sourceRefs ??
    value.source_refs ?? [...(options?.defaultSourceRefs ?? [])];
  const openQuestions = value.openQuestions ?? value.open_questions ?? [];

  return Result.succeed({
    tier: "inferred",
    claim: value.claim,
    abstract: value.abstract,
    predicates: normalizedPredicates,
    seedPredicates,
    candidatePredicates,
    roles: value.roles,
    edges: value.edges,
    premises: value.premises,
    openQuestions,
    domainSig,
    sourceRefs,
  });
}

export const extractTensionCard = Effect.fn("SilanDrivers.WarmTensionPrompt.extract")(function* <
  R = never,
>(input: {
  readonly sourceRefs: ReadonlyArray<string>;
  readonly turnSummary: string;
  readonly forbiddenNouns?: ReadonlyArray<string> | undefined;
  readonly warmSessionExtract?:
    | ((hiddenPrompt: string) => Effect.Effect<string, DriverModelError, R>)
    | undefined;
  readonly coldFastTrack?: {
    readonly client: ModelDriverClient<R>;
    readonly model: string;
  };
}): Effect.fn.Return<TensionCardProposal, TensionPromptParseError | DriverModelError, R> {
  const prompt = buildWarmTensionExtractionPrompt({
    sourceRefs: input.sourceRefs,
    forbiddenNouns: input.forbiddenNouns,
  });

  if (input.warmSessionExtract !== undefined) {
    const warmResult = yield* input.warmSessionExtract(prompt).pipe(Effect.result);
    if (Result.isSuccess(warmResult)) {
      const parsedWarm = parseTensionCardJson(warmResult.success, {
        defaultSourceRefs: input.sourceRefs,
        forbiddenNouns: input.forbiddenNouns,
      });
      if (Result.isSuccess(parsedWarm)) {
        return parsedWarm.success;
      }
      if (input.coldFastTrack === undefined) {
        return yield* parsedWarm.failure;
      }
    } else if (input.coldFastTrack === undefined) {
      return yield* warmResult.failure;
    }
  }

  if (input.coldFastTrack === undefined) {
    return yield* new TensionPromptParseError({ reason: "invalidJson" });
  }

  const coldRaw = yield* input.coldFastTrack.client.completeText(
    buildColdFastTrackTensionRequest({
      model: input.coldFastTrack.model,
      turnSummary: input.turnSummary,
      sourceRefs: input.sourceRefs,
      forbiddenNouns: input.forbiddenNouns,
    }),
  );
  const parsedCold = parseTensionCardJson(coldRaw, {
    defaultSourceRefs: input.sourceRefs,
    forbiddenNouns: input.forbiddenNouns,
  });
  return Result.isSuccess(parsedCold) ? parsedCold.success : yield* parsedCold.failure;
});
