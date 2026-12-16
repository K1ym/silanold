import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { SecretProviderId, SecretReferencePath } from "../secretReference.ts";
import {
  SilanConversationId,
  SilanMessageId,
  SilanRunId,
  SilanSpaceId,
  isWellFormedUnicode,
} from "./domain.ts";
import {
  SILAN_MAX_CREDENTIAL_BINDINGS,
  SilanCredentialActorKind,
  SilanCredentialApprovalDisclosure,
  SilanCredentialAuditAction,
  SilanCredentialAuditEntry,
  SilanCredentialBinding,
  SilanCredentialBindings,
  SilanCredentialEnvVarName,
  SilanCredentialId,
  SilanCredentialLastUsedBy,
  SilanCredentialLaunchApproval,
  SilanCredentialPlaintextValue,
  SilanCredentialRequestId,
  SilanCredentialRequestOrigin,
  SilanCredentialRequestRecord,
  SilanCredentialRequestSaveMode,
  SilanCredentialRequestScope,
  SilanCredentialRequestStatus,
  SilanCredentialServiceKind,
  SilanCredentialSlug,
  SilanCredentialSource,
  SilanCredentialStorageKind,
  SilanCredentialSummary,
  SilanCredentialTarget,
  SilanCredentialUsagePolicy,
} from "./credentialSchemas.ts";
import { SilanAccessDeniedError, SilanCommandId } from "./protocol.ts";

export {
  SILAN_MAX_CREDENTIAL_BINDINGS,
  SilanCredentialActorKind,
  SilanCredentialApprovalDisclosure,
  SilanCredentialAuditAction,
  SilanCredentialAuditEntry,
  SilanCredentialBinding,
  SilanCredentialBindings,
  SilanCredentialEnvVarName,
  SilanCredentialId,
  SilanCredentialLastUsedBy,
  SilanCredentialLaunchApproval,
  SilanCredentialRequestId,
  SilanCredentialRequestOrigin,
  SilanCredentialRequestRecord,
  SilanCredentialRequestSaveMode,
  SilanCredentialRequestScope,
  SilanCredentialRequestStatus,
  SilanCredentialServiceKind,
  SilanCredentialSlug,
  SilanCredentialSource,
  SilanCredentialStorageKind,
  SilanCredentialSummary,
  SilanCredentialTarget,
  SilanCredentialUsagePolicy,
};

const wellFormed = Schema.makeFilter<string>(
  (value) => isWellFormedUnicode(value) || "Expected well-formed Unicode",
);

const boundedTrimmed = (max: number) =>
  TrimmedNonEmptyString.check(wellFormed, Schema.isMaxLength(max));

export const SilanListCredentialsInput = Schema.Struct({
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  scopeMode: Schema.optionalKey(Schema.Literals(["all", "global", "space", "eligible"])),
  serviceKind: Schema.optionalKey(SilanCredentialServiceKind),
  includeRevoked: Schema.optionalKey(Schema.Boolean),
});
export type SilanListCredentialsInput = typeof SilanListCredentialsInput.Type;

export const SilanListCredentialsResult = Schema.Struct({
  credentials: Schema.Array(SilanCredentialSummary),
});
export type SilanListCredentialsResult = typeof SilanListCredentialsResult.Type;

export const SilanCreateCredentialInput = Schema.Struct({
  name: boundedTrimmed(120),
  slug: Schema.optionalKey(SilanCredentialSlug),
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  serviceKind: Schema.optionalKey(SilanCredentialServiceKind),
  envVarName: Schema.optionalKey(Schema.NullOr(SilanCredentialEnvVarName)),
  source: SilanCredentialSource,
  allowedTargets: Schema.optionalKey(
    Schema.Array(SilanCredentialTarget).check(Schema.isMinLength(1), Schema.isMaxLength(3)),
  ),
  usagePolicy: Schema.optionalKey(SilanCredentialUsagePolicy),
});
export type SilanCreateCredentialInput = typeof SilanCreateCredentialInput.Type;

export const SilanCreateCredentialResult = Schema.Struct({
  credential: SilanCredentialSummary,
});
export type SilanCreateCredentialResult = typeof SilanCreateCredentialResult.Type;

export const SilanRotateCredentialInput = Schema.Struct({
  credentialId: SilanCredentialId,
  source: SilanCredentialSource,
});
export type SilanRotateCredentialInput = typeof SilanRotateCredentialInput.Type;

export const SilanRotateCredentialResult = Schema.Struct({
  credential: SilanCredentialSummary,
});
export type SilanRotateCredentialResult = typeof SilanRotateCredentialResult.Type;

export const SilanUpdateCredentialScopeInput = Schema.Struct({
  credentialId: SilanCredentialId,
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  usagePolicy: Schema.optionalKey(SilanCredentialUsagePolicy),
  allowedTargets: Schema.optionalKey(
    Schema.Array(SilanCredentialTarget).check(Schema.isMinLength(1), Schema.isMaxLength(3)),
  ),
  name: Schema.optionalKey(boundedTrimmed(120)),
  envVarName: Schema.optionalKey(Schema.NullOr(SilanCredentialEnvVarName)),
});
export type SilanUpdateCredentialScopeInput = typeof SilanUpdateCredentialScopeInput.Type;

export const SilanUpdateCredentialScopeResult = Schema.Struct({
  credential: SilanCredentialSummary,
});
export type SilanUpdateCredentialScopeResult = typeof SilanUpdateCredentialScopeResult.Type;

export const SilanRevokeCredentialInput = Schema.Struct({
  credentialId: SilanCredentialId,
  purge: Schema.optionalKey(Schema.Boolean),
});
export type SilanRevokeCredentialInput = typeof SilanRevokeCredentialInput.Type;

export const SilanRevokeCredentialResult = Schema.Struct({
  credentialId: SilanCredentialId,
  revokedAt: IsoDateTime,
  purged: Schema.Boolean,
});
export type SilanRevokeCredentialResult = typeof SilanRevokeCredentialResult.Type;

export const SilanListCredentialAuditInput = Schema.Struct({
  credentialId: Schema.optionalKey(SilanCredentialId),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
});
export type SilanListCredentialAuditInput = typeof SilanListCredentialAuditInput.Type;

export const SilanListCredentialAuditResult = Schema.Struct({
  entries: Schema.Array(SilanCredentialAuditEntry),
});
export type SilanListCredentialAuditResult = typeof SilanListCredentialAuditResult.Type;

export const SilanListCredentialRequestsInput = Schema.Struct({
  conversationId: Schema.optionalKey(SilanConversationId),
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  status: Schema.optionalKey(SilanCredentialRequestStatus),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
});
export type SilanListCredentialRequestsInput = typeof SilanListCredentialRequestsInput.Type;

export const SilanListCredentialRequestsResult = Schema.Struct({
  requests: Schema.Array(SilanCredentialRequestRecord),
});
export type SilanListCredentialRequestsResult = typeof SilanListCredentialRequestsResult.Type;

export const SilanAnswerCredentialRequestReply = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("saveNew"),
    secret: SilanCredentialPlaintextValue,
    name: boundedTrimmed(120),
    slug: Schema.optionalKey(SilanCredentialSlug),
    serviceKind: Schema.optionalKey(SilanCredentialServiceKind),
    envVarName: Schema.optionalKey(Schema.NullOr(SilanCredentialEnvVarName)),
    scope: SilanCredentialRequestScope,
    saveMode: Schema.optionalKey(SilanCredentialRequestSaveMode),
    allowedTargets: Schema.optionalKey(
      Schema.Array(SilanCredentialTarget).check(Schema.isMinLength(1), Schema.isMaxLength(3)),
    ),
    usagePolicy: Schema.optionalKey(SilanCredentialUsagePolicy),
  }),
  Schema.Struct({
    action: Schema.Literal("useExisting"),
    credentialId: SilanCredentialId,
  }),
  Schema.Struct({
    action: Schema.Literal("externalRef"),
    externalProviderId: SecretProviderId,
    externalReference: SecretReferencePath,
    name: boundedTrimmed(120),
    slug: Schema.optionalKey(SilanCredentialSlug),
    serviceKind: Schema.optionalKey(SilanCredentialServiceKind),
    envVarName: Schema.optionalKey(Schema.NullOr(SilanCredentialEnvVarName)),
    scope: SilanCredentialRequestScope,
    saveMode: Schema.optionalKey(SilanCredentialRequestSaveMode),
    allowedTargets: Schema.optionalKey(
      Schema.Array(SilanCredentialTarget).check(Schema.isMinLength(1), Schema.isMaxLength(3)),
    ),
    usagePolicy: Schema.optionalKey(SilanCredentialUsagePolicy),
  }),
  Schema.Struct({
    action: Schema.Literal("decline"),
  }),
]);
export type SilanAnswerCredentialRequestReply = typeof SilanAnswerCredentialRequestReply.Type;

export const SilanAnswerCredentialRequestInput = Schema.Struct({
  commandId: SilanCommandId,
  requestId: SilanCredentialRequestId,
  reply: SilanAnswerCredentialRequestReply,
});
export type SilanAnswerCredentialRequestInput = typeof SilanAnswerCredentialRequestInput.Type;

export const SilanAnswerCredentialRequestOutcome = Schema.Literals([
  "answered",
  "declined",
  "expired",
]);
export type SilanAnswerCredentialRequestOutcome = typeof SilanAnswerCredentialRequestOutcome.Type;

export const SilanAnswerCredentialRequestResult = Schema.Struct({
  request: SilanCredentialRequestRecord,
  outcome: SilanAnswerCredentialRequestOutcome,
  credential: Schema.optionalKey(SilanCredentialSummary),
  resumedRunId: Schema.optionalKey(SilanRunId),
});
export type SilanAnswerCredentialRequestResult = typeof SilanAnswerCredentialRequestResult.Type;

export const SilanReissueCredentialRequestInput = Schema.Struct({
  requestId: SilanCredentialRequestId,
});
export type SilanReissueCredentialRequestInput = typeof SilanReissueCredentialRequestInput.Type;

export const SilanReissueCredentialRequestResult = Schema.Struct({
  request: SilanCredentialRequestRecord,
  deduplicated: Schema.Boolean,
});
export type SilanReissueCredentialRequestResult = typeof SilanReissueCredentialRequestResult.Type;

export const SilanAbsorbAndScrubMessageInput = Schema.Struct({
  conversationId: SilanConversationId,
  messageId: SilanMessageId,
  /** Saves the first detected secret as a credential before scrubbing; omitted scrubs only. */
  saveToVault: Schema.optionalKey(
    Schema.Struct({
      name: boundedTrimmed(120),
      slug: Schema.optionalKey(SilanCredentialSlug),
      serviceKind: Schema.optionalKey(SilanCredentialServiceKind),
      envVarName: Schema.optionalKey(Schema.NullOr(SilanCredentialEnvVarName)),
      spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
    }),
  ),
});
export type SilanAbsorbAndScrubMessageInput = typeof SilanAbsorbAndScrubMessageInput.Type;

export const SilanAbsorbAndScrubMessageResult = Schema.Struct({
  /** Secrets detected in the message; `0` means it was already clean. */
  detectedCount: Schema.Int,
  /** Rows rewritten across every persisted copy, FTS indexes included. */
  scrubbedRowCount: Schema.Int,
  credential: Schema.optionalKey(SilanCredentialSummary),
});
export type SilanAbsorbAndScrubMessageResult = typeof SilanAbsorbAndScrubMessageResult.Type;

export class SilanCredentialError extends Schema.TaggedError<SilanCredentialError>()(
  "SilanCredentialError",
  {
    reason: Schema.Literals([
      "notFound",
      "revoked",
      "invalidScope",
      "targetDenied",
      "slugConflict",
      "invalidInput",
      "secretUnavailable",
      "storageFailed",
      "requestNotFound",
      "requestAlreadyResolved",
      "requestExpired",
      "requestRateLimited",
      "messageNotFound",
    ]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "notFound":
        return "The requested credential was not found.";
      case "revoked":
        return "The requested credential has been revoked.";
      case "invalidScope":
        return "The requested credential is not available in this space.";
      case "targetDenied":
        return "The requested credential is not permitted for this execution target.";
      case "slugConflict":
        return "An active credential with that slug already exists.";
      case "invalidInput":
        return "The credential configuration is invalid.";
      case "secretUnavailable":
        return "The credential secret value is unavailable.";
      case "storageFailed":
        return "Could not persist the credential.";
      case "requestNotFound":
        return "The credential request was not found.";
      case "requestAlreadyResolved":
        return "The credential request has already been answered.";
      case "requestExpired":
        return "The credential request has expired.";
      case "requestRateLimited":
        return "This credential request was recently declined too many times. Please wait before requesting it again.";
      case "messageNotFound":
        return "The message to scrub was not found in this conversation.";
    }
  }
}

export const SilanCredentialRpcError = Schema.Union([SilanAccessDeniedError, SilanCredentialError]);
export type SilanCredentialRpcError = typeof SilanCredentialRpcError.Type;
