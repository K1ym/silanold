import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { IsoDateTime, NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "../baseSchemas.ts";

// Kept import-free of silan/* modules: `silan/work.ts` imports this file and a
// back-edge into `domain.ts` would re-enter `protocol.ts` mid-initialization.
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;
const isWellFormedUnicode = (value: string): boolean => !LONE_SURROGATE.test(value);

export const SILAN_WORK_MAX_BUDGET = 8;
export const SILAN_WORK_MAX_MINUTES = 60;
const SILAN_WORK_MAX_ACTIONS = 8;
export const SILAN_DELEGATION_MAX_EXECUTORS = 32;
export const SILAN_DELEGATION_MAX_ASK_RULES = 32;
export const SILAN_DELEGATION_MAX_CONCURRENT = 8;

/**
 * Action labels Silan declares on a Work proposal; shared by `proposeWork`
 * (model-visible vocabulary) and the `askBefore` `{ kind: "action" }` rule:
 * `send` = outward send/publish/push/upload, `pay` = payments/purchases,
 * `deleteOutsideWorkdir` = deleting data outside the Work directory.
 */
export const SilanWorkAction = Schema.Literals(["send", "pay", "deleteOutsideWorkdir"]);
export type SilanWorkAction = typeof SilanWorkAction.Type;

export const SilanWorkActions = Schema.Array(SilanWorkAction).check(
  Schema.isMaxLength(SILAN_WORK_MAX_ACTIONS),
  Schema.makeFilter((values) => new Set(values).size === values.length),
);

/**
 * A user-written rule that forces a Work to wait for the user's approval.
 * `action` hits a declared label, `executor` the chosen instance, `path` a
 * directory matching `glob`; `mcp` an MCP write to the server, narrowed to
 * `tool` when set. Unknown kinds always match — fail closed.
 */
export const SilanDelegationAskRule = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("action"), action: SilanWorkAction }),
  Schema.Struct({ kind: Schema.Literal("executor"), instanceId: TrimmedNonEmptyString }),
  Schema.Struct({
    kind: Schema.Literal("path"),
    glob: TrimmedNonEmptyString.check(
      Schema.isMaxLength(512),
      Schema.makeFilter(isWellFormedUnicode),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("mcp"),
    server: TrimmedNonEmptyString.check(
      Schema.isMaxLength(256),
      Schema.makeFilter(isWellFormedUnicode),
    ),
    tool: Schema.optionalKey(
      TrimmedNonEmptyString.check(Schema.isMaxLength(256), Schema.makeFilter(isWellFormedUnicode)),
    ),
  }),
  Schema.Struct({ kind: TrimmedNonEmptyString }).pipe(
    Schema.decodeTo(
      Schema.Struct({ kind: Schema.Literal("unknown"), rawKind: TrimmedNonEmptyString }),
      SchemaTransformation.transform({
        decode: ({ kind }) => ({ kind: "unknown" as const, rawKind: kind }),
        encode: ({ rawKind }) => ({ kind: rawKind }),
      }),
    ),
  ),
]);
export type SilanDelegationAskRule = typeof SilanDelegationAskRule.Type;

export const SilanWorkId = Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/u)).pipe(
  Schema.brand("SilanWorkId"),
);
export type SilanWorkId = typeof SilanWorkId.Type;

export const SILAN_WORK_PROGRESS_MAX_STEPS = 12;
export const SILAN_WORK_PROGRESS_MAX_STEP_LENGTH = 200;
export const SILAN_WORK_PROGRESS_MAX_FILES = 64;

const boundedText = (max: number) =>
  Schema.NonEmptyString.check(Schema.isMaxLength(max), Schema.makeFilter(isWellFormedUnicode));

export const SilanWorkProgressStep = Schema.Struct({
  text: boundedText(SILAN_WORK_PROGRESS_MAX_STEP_LENGTH),
  status: Schema.Literals(["pending", "running", "completed"]),
});
export type SilanWorkProgressStep = typeof SilanWorkProgressStep.Type;

export const SilanWorkTestCount = Schema.Struct({
  passed: NonNegativeInt,
  failed: NonNegativeInt,
  total: NonNegativeInt,
});
export type SilanWorkTestCount = typeof SilanWorkTestCount.Type;

const activityKind = Schema.Literals(["thinking", "tool", "command", "file"]);
const workActivity = Schema.Struct({
  id: boundedText(256),
  kind: Schema.Union([activityKind, Schema.Literal("error")]),
  title: boundedText(256),
  targetPath: Schema.optionalKey(boundedText(400)),
  command: Schema.optionalKey(boundedText(400)),
  exitCode: Schema.optionalKey(Schema.Int),
  outputTail: Schema.optionalKey(boundedText(512)),
  additions: Schema.optionalKey(NonNegativeInt),
  deletions: Schema.optionalKey(NonNegativeInt),
  status: Schema.Literals(["running", "completed", "failed"]),
  timestamp: IsoDateTime,
});

/**
 * Client-visible progress journaled with the delegation row: `steps` a window
 * over the todo list (`stepsBefore`/`stepsAfter` count omissions), `files` the
 * first-touch order of completed changes inside the Work directory, and
 * `filesOutside` completed changes pointing outside it.
 */
export const SilanWorkProgress = Schema.Struct({
  revision: PositiveInt,
  steps: Schema.optionalKey(
    Schema.Array(SilanWorkProgressStep).check(Schema.isMaxLength(SILAN_WORK_PROGRESS_MAX_STEPS)),
  ),
  stepsBefore: Schema.optionalKey(PositiveInt),
  stepsAfter: Schema.optionalKey(PositiveInt),
  tests: Schema.optionalKey(SilanWorkTestCount),
  files: Schema.Array(Schema.String).check(Schema.isMaxLength(SILAN_WORK_PROGRESS_MAX_FILES)),
  filesTruncated: Schema.optionalKey(Schema.Literal(true)),
  filesOutside: Schema.optionalKey(PositiveInt),
  setupStatus: Schema.optionalKey(
    Schema.Struct({
      phase: Schema.Literals(["preparing", "running", "ready", "failed"]),
      summary: Schema.optionalKey(boundedText(256)),
      tail: Schema.optionalKey(boundedText(1024)),
    }),
  ),
  activeActivity: Schema.optionalKey(
    Schema.Struct({
      kind: activityKind,
      label: boundedText(256),
      detail: Schema.optionalKey(boundedText(400)),
      startedAt: IsoDateTime,
    }),
  ),
  recentActivities: Schema.optionalKey(Schema.Array(workActivity).check(Schema.isMaxLength(16))),
  latestThoughtSummary: Schema.optionalKey(boundedText(400)),
  liveUsage: Schema.optionalKey(
    Schema.Struct({
      inputTokens: NonNegativeInt,
      outputTokens: NonNegativeInt,
      cachedInputTokens: Schema.optionalKey(NonNegativeInt),
    }),
  ),
});
export type SilanWorkProgress = typeof SilanWorkProgress.Type;

export const SilanWorkValidationProgress = Schema.Struct({
  workId: SilanWorkId,
  attempt: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  baseCommit: Schema.optionalKey(Schema.String),
  headCommit: Schema.optionalKey(Schema.String),
  phase: Schema.Literals([
    "preparing",
    "uploading",
    "typecheck",
    "lint",
    "knip",
    "i18n",
    "tests",
    "finished",
  ]),
  status: Schema.Literals(["running", "completed", "failed", "cancelled"]),
  logTail: Schema.String,
});

export const SilanWorkValidationKind = Schema.Literals(["gate", "eval", "blindReview"]);
