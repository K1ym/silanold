import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import * as SchemaTransformation from "effect/SchemaTransformation";

import {
  CommandId,
  EnvironmentId,
  ForwardCompatibleUnion,
  ForwardCompatibleUnionArray,
  hasUnknownUnionTag,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
} from "../baseSchemas.ts";
import { SilanReasoningEffort } from "../settings.ts";
import { SilanCredentialRequestId, SilanCredentialServiceKind } from "./credentialSchemas.ts";
import { SilanWorkId, SilanWorkProgressStep, SilanWorkTestCount } from "./delegation.ts";
import {
  SilanActorBot,
  SilanBotId,
  SilanBotMentions,
  SilanBotProposalDraft,
  SilanCodingProviderSetupCard,
  SilanConversationId,
  SilanMatter,
  SilanMemoryKind,
  SilanMessageAttachments,
  SilanMessageContentOrEmpty,
  SilanMessageId,
  SilanMessageOrigin,
  SilanMessageInputMetadata,
  SilanObjectRef,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceStatus,
  SilanWorkObjectId,
  isWellFormedUnicode,
} from "./domain.ts";
import { SilanRunMemoryUse } from "./memory.ts";

export const SILAN_MATERIAL_MAX_BYTES = 32_768;
export const SILAN_MATERIAL_MAX_COUNT = 2;
const utf8 = new TextEncoder();

export const SilanMaterialInput = Schema.Struct({
  name: Schema.NonEmptyString.check(Schema.isMaxLength(160)),
  text: Schema.String.check(Schema.isMaxLength(SILAN_MATERIAL_MAX_BYTES)),
}).check(
  Schema.makeFilter(
    ({ name, text }) =>
      (isWellFormedUnicode(name) &&
        isWellFormedUnicode(text) &&
        !text.includes("\0") &&
        utf8.encode(text).byteLength <= SILAN_MATERIAL_MAX_BYTES) ||
      "Expected a bounded UTF-8 text attachment",
  ),
);
export type SilanMaterialInput = typeof SilanMaterialInput.Type;

const SilanMaterialIdentity = Schema.Struct({
  materialId: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  revision: Schema.Int.check(Schema.isGreaterThan(0)),
});

const SilanMaterialReference = Schema.Struct({
  ...SilanMaterialIdentity.fields,
  runId: SilanRunId,
});
export type SilanMaterialReference = typeof SilanMaterialReference.Type;

const SilanWorkspaceFileGrant = Schema.Struct({
  directory: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
  relativePath: Schema.NonEmptyString.check(Schema.isMaxLength(1024)),
});
export type SilanWorkspaceFileGrant = typeof SilanWorkspaceFileGrant.Type;

const SilanRunModelName = TrimmedNonEmptyString.check(
  Schema.makeFilter((value) => isWellFormedUnicode(value) || "Expected well-formed Unicode"),
  Schema.isMaxLength(256),
);

export const SilanRunRequest = Schema.Struct({
  materials: Schema.Array(SilanMaterialInput).check(Schema.isMaxLength(SILAN_MATERIAL_MAX_COUNT)),
  materialReferences: Schema.optionalKey(
    Schema.Array(SilanMaterialReference).check(Schema.isMaxLength(SILAN_MATERIAL_MAX_COUNT)),
  ),
  workspaceFiles: Schema.optionalKey(
    Schema.Array(SilanWorkspaceFileGrant).check(Schema.isMaxLength(SILAN_MATERIAL_MAX_COUNT)),
  ),
  /** Optional per-turn model override; omitted inherits the configured default `silanModel.model`. */
  model: Schema.optionalKey(SilanRunModelName),
  /**
   * Optional per-turn reasoning effort override.
   * - omitted (`undefined`): inherit configured default `silanModel.reasoningEffort`
   * - `null`: omit reasoning effort from the upstream request (use upstream model default)
   * - literal level: send that level for this turn
   */
  reasoningEffort: Schema.optionalKey(Schema.NullOr(SilanReasoningEffort)),
}).check(
  Schema.makeFilter(
    ({ materials, materialReferences, workspaceFiles }) =>
      materials.length + (materialReferences?.length ?? 0) + (workspaceFiles?.length ?? 0) <=
        SILAN_MATERIAL_MAX_COUNT || "Too many inspection materials",
  ),
);
export type SilanRunRequest = typeof SilanRunRequest.Type;

export const SilanRunStatus = Schema.Literals([
  "queued",
  "running",
  "completed",
  "failed",
  "interrupted",
]);
export type SilanRunStatus = typeof SilanRunStatus.Type;

const SILAN_RUN_FAILURES = [
  "modelUnavailable",
  "modelFailed",
  "modelTimeout",
  "rateLimited",
  "budgetExceeded",
  "invalidResponse",
  "accessChanged",
  "visionUnsupported",
  /** Upstream 5xx / 529: the provider or its gateway is overloaded. */
  "modelOverloaded",
  /** 401 / 403: the API key is invalid, expired, or lacks access. */
  "modelAuthFailed",
  /** 404: the selected model id does not exist on this endpoint. */
  "modelNotFound",
  /** The connection dropped or never reached the provider. */
  "networkError",
] as const;
const runFailureSet: ReadonlySet<string> = new Set(SILAN_RUN_FAILURES);
// Writers only ever produce the literals above, so encoding stays strict.
// Older clients hitting a failure literal from a newer server degrade it to
// modelFailed instead of failing the whole run page or stream decode.
export const SilanRunFailure = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Literals(SILAN_RUN_FAILURES),
    SchemaTransformation.transform<(typeof SILAN_RUN_FAILURES)[number], string>({
      decode: (value) =>
        runFailureSet.has(value) ? (value as (typeof SILAN_RUN_FAILURES)[number]) : "modelFailed",
      encode: (value) => value,
    }),
  ),
);
export type SilanRunFailure = typeof SilanRunFailure.Type;

export const SILAN_PLAN_MAX_STEPS = 8;
export const SILAN_PLAN_MAX_STEP_LENGTH = 140;
export const SilanRunPlan = Schema.Array(
  Schema.Struct({
    step: TrimmedNonEmptyString.check(Schema.isMaxLength(SILAN_PLAN_MAX_STEP_LENGTH)),
    status: Schema.Literals(["pending", "in_progress", "done"]),
  }),
).check(Schema.isMinLength(1), Schema.isMaxLength(SILAN_PLAN_MAX_STEPS));
export type SilanRunPlan = typeof SilanRunPlan.Type;

const SilanRunBudget = Schema.Literals([
  "wallClock",
  "tokens",
  "cost",
  "toolRounds",
  "context",
  "output",
  "modelEvents",
]);
export type SilanRunBudget = typeof SilanRunBudget.Type;

const SilanRunRecovery = Schema.Struct({
  committed: NonNegativeInt,
  retried: NonNegativeInt,
  unknown: NonNegativeInt,
});
export type SilanRunRecovery = typeof SilanRunRecovery.Type;

export const SilanRunUsage = Schema.Struct({
  modelCalls: NonNegativeInt,
  inputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  cachedInputTokens: Schema.optionalKey(NonNegativeInt),
  reasoningTokens: Schema.optionalKey(NonNegativeInt),
  costUsd: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
  durationMs: NonNegativeInt,
  firstTokenMs: Schema.optionalKey(NonNegativeInt),
  /**
   * The derived wall-clock budget the run was executed under
   * (min(20min, max(5min, 2 x first-output timeout + reply reserve))).
   */
  wallClockBudgetMs: Schema.optionalKey(NonNegativeInt),
});
export type SilanRunUsage = typeof SilanRunUsage.Type;

export const SILAN_REASONING_MAX_BYTES_PER_ROUND = 16_384;
export const SILAN_REASONING_MAX_BYTES_PER_RUN = 49_152;

export const SilanRunActivity = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("subtask"),
    status: Schema.Literals(["completed", "failed"]),
    target: Schema.optionalKey(Schema.String),
    durationMs: Schema.optionalKey(NonNegativeInt),
    textOffset: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("plan"),
    steps: SilanRunPlan,
    textOffset: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("recovery"),
    recovered: SilanRunRecovery,
    textOffset: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("budget"),
    limit: SilanRunBudget,
    textOffset: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("title"),
    title: Schema.String,
    textOffset: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("understanding"),
    action: Schema.Literals(["record", "revise", "retract", "proposeRule", "block", "unblock"]),
    textOffset: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("memory"),
    action: Schema.Literals(["record", "revise"]),
    memoryKind: SilanMemoryKind,
    textOffset: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("space"),
    action: Schema.Literals([
      "create",
      "revise",
      "confirm",
      "pause",
      "complete",
      "abandon",
      "reopen",
    ]),
    title: Schema.String,
    status: SilanSpaceStatus,
    textOffset: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("matter"),
    action: Schema.Literals([
      "create",
      "revise",
      "confirm",
      "pause",
      "complete",
      "abandon",
      "reopen",
    ]),
    title: Schema.String,
    status: SilanMatter.fields.status,
    textOffset: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("inspection"),
    name: Schema.String,
    range: Schema.optionalKey(Schema.Struct({ start: NonNegativeInt, end: NonNegativeInt })),
    durationMs: Schema.optionalKey(NonNegativeInt),
    textOffset: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("note"),
    tool: Schema.Literals(["createNote", "appendToNote"]),
    objectId: SilanWorkObjectId,
    revision: SilanRevision,
    title: Schema.optionalKey(Schema.String),
    durationMs: Schema.optionalKey(NonNegativeInt),
    textOffset: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("bot"),
    action: Schema.Literal("propose"),
    botId: SilanBotId,
    name: Schema.String,
    draft: Schema.optionalKey(SilanBotProposalDraft),
    durationMs: Schema.optionalKey(NonNegativeInt),
    textOffset: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("providerSetup"),
    reason: Schema.Literal("needsCodingProvider"),
    card: SilanCodingProviderSetupCard,
    durationMs: Schema.optionalKey(NonNegativeInt),
    textOffset: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("credentialRequest"),
    requestId: SilanCredentialRequestId,
    label: Schema.String,
    serviceKind: Schema.optionalKey(SilanCredentialServiceKind),
    durationMs: Schema.optionalKey(NonNegativeInt),
    textOffset: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("reasoning"),
    round: PositiveInt,
    text: Schema.String,
    truncated: Schema.optionalKey(Schema.Literal(true)),
    durationMs: Schema.optionalKey(NonNegativeInt),
    textOffset: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("tool"),
    tool: Schema.String,
    target: Schema.optionalKey(Schema.String),
    durationMs: Schema.optionalKey(NonNegativeInt),
    mutating: Schema.optionalKey(Schema.Literal(true)),
    error: Schema.optionalKey(Schema.String),
    textOffset: Schema.optionalKey(NonNegativeInt),
  }),
]);
export type SilanRunActivity = typeof SilanRunActivity.Type;

export const SilanRunSummary = Schema.Struct({
  id: SilanRunId,
  inputMessageId: SilanMessageId,
  origin: Schema.optionalKey(SilanMessageOrigin),
  status: SilanRunStatus,
  failure: Schema.NullOr(SilanRunFailure),
  truncated: Schema.optionalKey(Schema.Literal(true)),
  budgetLimited: Schema.optionalKey(Schema.Literal(true)),
  steering: Schema.optionalKey(Schema.Literals(["pending", "consumed"])),
  materialNames: Schema.Array(Schema.String),
  recovered: Schema.optionalKey(SilanRunRecovery),
  // Entries of a kind a newer server added are dropped on decode; an entry of a
  // known kind that fails to decode still fails the whole summary.
  activity: Schema.optionalKey(ForwardCompatibleUnionArray(SilanRunActivity.members, "kind")),
  usage: Schema.optionalKey(SilanRunUsage),
  /** Effective model used for this run (requested per-turn override or resolved configured model). */
  model: Schema.optionalKey(TrimmedNonEmptyString),
  /** Effective reasoning effort used for this run (`null` when explicitly omitted for the turn). */
  reasoningEffort: Schema.optionalKey(Schema.NullOr(SilanReasoningEffort)),
  /** Responding partner snapshot when a light Bot answers instead of Silan. */
  actorBot: Schema.optionalKey(SilanActorBot),
  /** Server-recorded memory & note accesses for this run; omitted on legacy runs. */
  memoryUses: Schema.optionalKey(Schema.Array(SilanRunMemoryUse)),
});
export type SilanRunSummary = typeof SilanRunSummary.Type;

/** Run failures that are safe to retry without losing uncommitted work. */
export const SILAN_RETRYABLE_FAILURES = [
  "modelFailed",
  "modelUnavailable",
  "modelTimeout",
  "rateLimited",
  "invalidResponse",
  "modelOverloaded",
  "modelAuthFailed",
  "modelNotFound",
  "networkError",
] as const satisfies ReadonlyArray<SilanRunFailure>;

/**
 * Activity kinds a failed run may carry and still be safe to retry. The
 * server additionally stores internal kinds (e.g. `usage`) that clients never
 * see; it whitelists those in its own check.
 */
export const SILAN_RETRY_SAFE_ACTIVITY_KINDS = [
  "inspection",
  "tool",
  "plan",
  "budget",
  "subtask",
  "reasoning",
  "providerSetup",
] as const satisfies ReadonlyArray<SilanRunActivity["kind"]>;

/**
 * Whether the user may retry a run: it failed with a retryable failure and
 * recorded no activity outside the retry-safe kinds. `interrupted` runs are
 * continued through a different affordance, not this function.
 */
export function isSilanRunRetryable(run: SilanRunSummary): boolean {
  if (run.status !== "failed" || run.failure === null) return false;
  if (run.origin === "coordinator_continuation") return false;
  return (
    (SILAN_RETRYABLE_FAILURES as ReadonlyArray<string>).includes(run.failure) &&
    (run.activity ?? []).every(
      (entry) =>
        (SILAN_RETRY_SAFE_ACTIVITY_KINDS as ReadonlyArray<string>).includes(entry.kind) &&
        !(entry.kind === "tool" && entry.mutating === true),
    )
  );
}

export const SilanRunProjection = Schema.Struct({
  ...SilanRunSummary.fields,
  materials: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        ...SilanMaterialIdentity.fields,
        name: Schema.String,
      }),
    ),
  ),
  text: Schema.String,
  sequence: NonNegativeInt,
  contextOrdinal: Schema.optionalKey(PositiveInt),
});
export type SilanRunProjection = typeof SilanRunProjection.Type;

export const SilanSubscribeRunsInput = Schema.Struct({
  conversationId: SilanConversationId,
  afterSequence: Schema.optionalKey(NonNegativeInt),
});
export type SilanSubscribeRunsInput = typeof SilanSubscribeRunsInput.Type;

const runPosition = {
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  conversationId: SilanConversationId,
  sequence: NonNegativeInt,
};

const silanRunEventMembers = [
  Schema.Struct({ ...runPosition, type: Schema.Literal("snapshot"), reset: Schema.Boolean }),
  Schema.Struct({ ...runPosition, type: Schema.Literal("runUpdated"), run: SilanRunSummary }),
  Schema.Struct({
    ...runPosition,
    type: Schema.Literal("textDelta"),
    fromSequence: Schema.optionalKey(NonNegativeInt),
    runId: SilanRunId,
    text: Schema.String,
  }),
  Schema.Struct({
    ...runPosition,
    type: Schema.Literal("reasoningDelta"),
    runId: SilanRunId,
    round: PositiveInt,
    text: Schema.String,
    textOffset: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    ...runPosition,
    type: Schema.Literal("toolStarted"),
    runId: SilanRunId,
    toolCallId: Schema.String,
    tool: Schema.String,
    target: Schema.optionalKey(Schema.String),
    textOffset: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    ...runPosition,
    type: Schema.Literal("activityAppended"),
    runId: SilanRunId,
    /** Position of this entry in the run's client-visible activity list. */
    index: NonNegativeInt,
    // An entry of a kind a newer server added decodes to a droppable marker
    // instead of failing the event.
    activity: ForwardCompatibleUnion(SilanRunActivity.members, "kind"),
  }),
  Schema.Struct({
    ...runPosition,
    type: Schema.Literal("workProgress"),
    workId: SilanWorkId,
    attempt: PositiveInt,
    /** Progress revision after applying this event. */
    revision: PositiveInt,
    /** Present replaces the whole step window and its before/after counters. */
    steps: Schema.optionalKey(Schema.Array(SilanWorkProgressStep)),
    stepsBefore: Schema.optionalKey(PositiveInt),
    stepsAfter: Schema.optionalKey(PositiveInt),
    /** Present replaces the test count. */
    tests: Schema.optionalKey(SilanWorkTestCount),
    /** Append `paths` to the file list at index `from`. */
    filesAdded: Schema.optionalKey(
      Schema.Struct({ from: NonNegativeInt, paths: Schema.Array(Schema.String) }),
    ),
    filesTruncated: Schema.optionalKey(Schema.Literal(true)),
    /** Present sets the new total of dropped out-of-directory paths. */
    filesOutside: Schema.optionalKey(PositiveInt),
  }),
];
const isUnknownRunEvent = hasUnknownUnionTag(silanRunEventMembers, "type");
export const SilanRunEvent = Schema.Union([
  ...silanRunEventMembers,
  // Event types a newer server emits decode to `ignored`, keeping the position
  // so the client can drop the payload while its sequence still advances. An
  // event of a known type that fails to decode still fails the stream instead
  // of hiding the defect, and `ignored` is decode-only: the server never sends it.
  Schema.Struct({ ...runPosition, type: Schema.String })
    .check(
      Schema.makeFilter(
        (event) => isUnknownRunEvent(event) || "A known run event type must decode in full.",
      ),
    )
    .pipe(
      Schema.decodeTo(Schema.Struct({ ...runPosition, type: Schema.Literal("ignored") }), {
        decode: SchemaGetter.transform(({ type: _type, ...position }) => ({
          ...position,
          type: "ignored" as const,
        })),
        encode: SchemaGetter.forbidden(() => "Ignored run events are never sent."),
      }),
    ),
]);
export type SilanRunEvent = typeof SilanRunEvent.Type;

export class SilanRunRequestError extends Schema.TaggedError<SilanRunRequestError>()(
  "SilanRunRequestError",
  {
    reason: Schema.Literals([
      "busy",
      "unconfigured",
      "oversizedInput",
      "invalidMaterials",
      "invalidContinuation",
    ]),
  },
) {
  override get message() {
    return "Silan could not queue this response.";
  }
}

export const userMessageFields = {
  content: SilanMessageContentOrEmpty,
  attachments: Schema.optionalKey(SilanMessageAttachments),
  clientMetadata: Schema.optionalKey(SilanMessageInputMetadata),
  noteReference: Schema.optionalKey(SilanObjectRef),
  botMentions: Schema.optionalKey(SilanBotMentions),
  runRequest: Schema.optionalKey(SilanRunRequest),
};

export const hasUserMessageBody = Schema.makeFilter<{
  readonly content: string;
  readonly attachments?: ReadonlyArray<unknown> | undefined;
}>(
  ({ content, attachments }) =>
    /\S/u.test(content) ||
    (attachments !== undefined && attachments.length > 0) ||
    "Message content or attachments are required",
);

export const SilanCommandId = CommandId.check(Schema.isMaxLength(128));

export const SilanOperation = Schema.Literals([
  "createConversation",
  "forkConversation",
  "appendUserMessage",
  "editAndResendLastMessage",
  "mutateQueue",
  "stopRun",
  "setConversationTitle",
  "setConversationSpace",
  "runMemoryConsolidation",
  "undoConsolidationBatch",
  "mutateSpace",
  "mutateSpaceMount",
  "mutateMatter",
  "mutateNotes",
  "proposeWork",
  "approveWork",
  "revokeWork",
  "startWork",
  "cancelWork",
  "verifyWork",
  "recordJudgement",
  "acceptWork",
  "rejectWork",
  "mutateBot",
  "createBotFromTemplate",
  "mutateBotCategory",
  "setProjectGovernance",
  "setSpaceGovernance",
  "mutateBotGroup",
  "launchBotThread",
  "setBotRunnerOverride",
  "stopBot",
  "decideBotRequest",
  "appendBotSkillNote",
  "proposeBot",
]);
export type SilanOperation = typeof SilanOperation.Type;

export const SilanReceipt = Schema.Struct({
  commandId: SilanCommandId,
  environmentId: EnvironmentId,
  principalId: SilanPrincipalId,
  targetScope: SilanScopeId,
  operation: SilanOperation,
  committedAt: IsoDateTime,
  revision: SilanRevision,
});

export class SilanAccessDeniedError extends Schema.TaggedError<SilanAccessDeniedError>()(
  "SilanAccessDeniedError",
  {},
) {
  override get message() {
    return "Silan conversations require an owner client session.";
  }
}

export class SilanConversationNotFoundError extends Schema.TaggedError<SilanConversationNotFoundError>()(
  "SilanConversationNotFoundError",
  { conversationId: SilanConversationId },
) {
  override get message() {
    return "Silan conversation was not found.";
  }
}

export class SilanRevisionConflictError extends Schema.TaggedError<SilanRevisionConflictError>()(
  "SilanRevisionConflictError",
  {
    conversationId: Schema.optionalKey(SilanConversationId),
    objectId: Schema.optionalKey(SilanWorkObjectId),
    expectedRevision: SilanRevision,
    actualRevision: SilanRevision,
  },
) {
  override get message() {
    return this.objectId === undefined
      ? "Silan conversation changed since the expected revision."
      : "Silan work object changed since the expected revision.";
  }
}

export class SilanCommandConflictError extends Schema.TaggedError<SilanCommandConflictError>()(
  "SilanCommandConflictError",
  { commandId: SilanCommandId },
) {
  override get message() {
    return "This Silan command ID was already used for a different request.";
  }
}

export class SilanValidationError extends Schema.TaggedError<SilanValidationError>()(
  "SilanValidationError",
  {
    reason: Schema.Literals([
      "conversationExists",
      "conversationArchived",
      "spaceNotFound",
      "invalidMount",
      "runNotFound",
      "messageNotFound",
      "customTitle",
      "invalidPageLimit",
      "invalidUnicode",
      "invalidNoteReference",
      "invalidAttachments",
      "invalidCursor",
    ]),
  },
) {
  override get message() {
    switch (this.reason) {
      case "conversationExists":
        return "The Silan conversation ID already exists.";
      case "conversationArchived":
        return "The Silan conversation is archived.";
      case "spaceNotFound":
        return "The Silan space was not found.";
      case "invalidMount":
        return "The selected mount does not belong to this space.";
      case "messageNotFound":
        return "The Silan message was not found in this conversation.";
      case "runNotFound":
        return "The Silan run was not found in this conversation.";
      case "customTitle":
        return "The conversation has a custom title.";
      case "invalidPageLimit":
        return "The Silan page limit is outside the supported range.";
      case "invalidNoteReference":
        return "The selected note or blocks are unavailable.";
      case "invalidAttachments":
        return "One or more attachments are invalid or unavailable.";
      case "invalidUnicode":
        return "The Silan input contains malformed Unicode.";
      case "invalidCursor":
        return "The Silan pagination cursor is invalid.";
    }
  }
}

export const SilanReadError = Schema.Union([
  SilanAccessDeniedError,
  SilanConversationNotFoundError,
  SilanValidationError,
]);
export type SilanReadError = typeof SilanReadError.Type;

export const SilanMutationError = Schema.Union([
  ...SilanReadError.members,
  SilanRevisionConflictError,
  SilanCommandConflictError,
  SilanRunRequestError,
]);
export type SilanMutationError = typeof SilanMutationError.Type;
