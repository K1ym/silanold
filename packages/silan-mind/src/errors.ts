import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

export const AuthorityViolationCode = Schema.Literals([
  "MODEL_FORBIDDEN_TIER",
  "INFERRED_CANNOT_OVERRIDE_AUTHORITATIVE",
  "MATTER_GOAL_FORBIDDEN_ACTOR",
]);
export type AuthorityViolationCode = typeof AuthorityViolationCode.Type;

export class SilanMindForbiddenTierError extends Schema.TaggedError<SilanMindForbiddenTierError>()(
  "SilanMindForbiddenTierError",
  {
    operation: Schema.String,
    violation: AuthorityViolationCode,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Authority guard '${this.violation}' blocked '${this.operation}'.`;
  }
}

export class SilanMindSqlError extends Schema.TaggedError<SilanMindSqlError>()(
  "SilanMindSqlError",
  {
    operation: Schema.String,
    sqliteCode: Schema.optional(Schema.Number),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    const suffix = this.sqliteCode === undefined ? "" : ` (errcode=${this.sqliteCode})`;
    return `SQLite operation '${this.operation}' failed${suffix}.`;
  }
}

export class SilanMindNotFoundError extends Schema.TaggedError<SilanMindNotFoundError>()(
  "SilanMindNotFoundError",
  {
    entityKind: Schema.String,
    entityId: Schema.String,
  },
) {
  override get message(): string {
    return `Entity '${this.entityKind}' with id '${this.entityId}' was not found.`;
  }
}

export class SilanMindValidationError extends Schema.TaggedError<SilanMindValidationError>()(
  "SilanMindValidationError",
  {
    operation: Schema.String,
    field: Schema.String,
  },
) {
  override get message(): string {
    return `Invalid '${this.field}' provided to '${this.operation}'.`;
  }
}

export class SilanMindConflictError extends Schema.TaggedError<SilanMindConflictError>()(
  "SilanMindConflictError",
  {
    operation: Schema.String,
    entityId: Schema.String,
    conflictKind: Schema.Literals([
      "version_mismatch",
      "step_frozen_or_refuted",
      "cyclic_belief_edge",
    ]),
  },
) {
  override get message(): string {
    return `Conflict (${this.conflictKind}) on '${this.entityId}' during '${this.operation}'.`;
  }
}

export class SilanMindPathError extends Schema.TaggedError<SilanMindPathError>()(
  "SilanMindPathError",
  {
    rootId: Schema.String,
    relPath: Schema.String,
    reason: Schema.Literals(["unknown_root", "outside_root", "io_failed"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `File path error (${this.reason}) for root '${this.rootId}' and path '${this.relPath}'.`;
  }
}

export const SilanMindError = Schema.Union([
  SilanMindForbiddenTierError,
  SilanMindSqlError,
  SilanMindNotFoundError,
  SilanMindValidationError,
  SilanMindConflictError,
  SilanMindPathError,
]);
export type SilanMindError = typeof SilanMindError.Type;

export const isSilanMindError = Schema.is(SilanMindError);
export const isSilanMindForbiddenTierError = Schema.is(SilanMindForbiddenTierError);
export const isSilanMindConflictError = Schema.is(SilanMindConflictError);
export const isSilanMindNotFoundError = Schema.is(SilanMindNotFoundError);

const extractViolation = (cause: unknown): AuthorityViolationCode | undefined => {
  const text = cause instanceof Error ? cause.message : String(cause);
  if (text.includes("MODEL_FORBIDDEN_TIER")) return "MODEL_FORBIDDEN_TIER";
  if (text.includes("INFERRED_CANNOT_OVERRIDE_AUTHORITATIVE")) {
    return "INFERRED_CANNOT_OVERRIDE_AUTHORITATIVE";
  }
  if (text.includes("MATTER_GOAL_FORBIDDEN_ACTOR")) return "MATTER_GOAL_FORBIDDEN_ACTOR";
  return undefined;
};

const extractErrCode = (cause: unknown): number | undefined => {
  if (Predicate.isObject(cause) && "errcode" in cause && typeof cause.errcode === "number") {
    return cause.errcode;
  }
  return undefined;
};

export const mapSqliteFailure = (operation: string, cause: unknown): SilanMindError => {
  if (isSilanMindError(cause)) return cause;
  const violation = extractViolation(cause);
  if (violation !== undefined) {
    return new SilanMindForbiddenTierError({ operation, violation, cause });
  }
  const sqliteCode = extractErrCode(cause);
  return new SilanMindSqlError({
    operation,
    ...(sqliteCode === undefined ? {} : { sqliteCode }),
    cause,
  });
};
