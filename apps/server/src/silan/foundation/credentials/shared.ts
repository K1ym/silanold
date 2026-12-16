import {
  EnvironmentId,
  IsoDateTime,
  SecretProviderId,
  SecretReferencePath,
  ThreadId,
  type SecretReference,
} from "@t3tools/contracts";
import { SilanExecutionTurnItemId } from "@t3tools/contracts/silan/execution";
import {
  type SilanAnswerCredentialRequestOutcome,
  SilanCredentialAuditEntry,
  SilanCredentialError,
  type SilanCredentialEnvVarName,
  SilanCredentialId,
  SilanCredentialRequestId,
  SilanCredentialRequestRecord,
  type SilanCredentialRequestOrigin,
  type SilanCredentialRequestSaveMode,
  type SilanCredentialRequestScope,
  type SilanCredentialRequestStatus,
  type SilanCredentialServiceKind,
  SilanCredentialSlug,
  type SilanCredentialActorKind,
  SilanCredentialSummary,
  SilanCredentialTarget,
} from "@t3tools/contracts/silan/credentials";
import { SilanWorkId } from "@t3tools/contracts/silan/delegation";
import {
  SilanBotId,
  SilanConversationId,
  SilanPrincipalId,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import { RuntimeCredentialLease, ServerSecretStore } from "../../ports/HostPort.ts";

export const utf8Encoder = new TextEncoder();
export const utf8Decoder = new TextDecoder();
const CREDENTIAL_REQUEST_TTL_HOURS = 24;
export const DEFAULT_ALLOWED_TARGETS: ReadonlyArray<SilanCredentialTarget> = [
  "silanMcp",
  "work",
  "bot",
];
const KNOWN_TOKEN_PREFIXES = [
  "github_pat_",
  "sk-proj-",
  "sk-ant-",
  "sk-live-",
  "rk_live-",
  "cfut_",
  "AKIA",
  "ghp_",
  "gho_",
  "ghu_",
  "ghs_",
  "ghr_",
  "xoxb-",
  "xoxp-",
  "xoxa-",
  "xoxr-",
  "xoxs-",
  "npm_",
  "pypi-",
] as const;

const allowedTargetsCodec = Schema.fromJsonString(Schema.Array(SilanCredentialTarget));
export const encodeAllowedTargets = Schema.encodeSync(allowedTargetsCodec);
export const decodeAllowedTargets = Schema.decodeSync(allowedTargetsCodec);
const decodeSummary = Schema.decodeUnknownSync(SilanCredentialSummary);
export const decodeAuditEntry = Schema.decodeUnknownSync(SilanCredentialAuditEntry);
const decodeRequestRecord = Schema.decodeUnknownSync(SilanCredentialRequestRecord);
const decodeSecretReferencePath = Schema.decodeSync(SecretReferencePath);
export const decodeCredentialSlug = Schema.decodeEffect(SilanCredentialSlug);

export const credentialSecretKey = (credentialId: SilanCredentialId) =>
  `silan-cred-${credentialId}`;

export function buildCredentialPreviewHint(
  source: { readonly kind: "local"; readonly value: string } | { readonly kind: "external_ref" },
): string {
  if (source.kind === "external_ref") return "external";
  const value = source.value;
  if (value.length < 16 || /\s/u.test(value)) return "••••";
  const suffix = value.slice(-4);
  for (const prefix of KNOWN_TOKEN_PREFIXES) {
    if (value.startsWith(prefix) && value.length >= prefix.length + 8) {
      return `${prefix}••••${suffix}`;
    }
  }
  return `••••${suffix}`;
}

export function deriveSlugBase(name: string): string {
  const normalized = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, "-")
    .replace(/-+/gu, "-")
    .replace(/^[-_]+|[-_]+$/gu, "")
    .slice(0, 50)
    .replace(/[-_]+$/gu, "");
  return normalized.length > 0 ? normalized : "cred";
}

export function dedupeTargets(
  targets: ReadonlyArray<SilanCredentialTarget>,
): ReadonlyArray<SilanCredentialTarget> {
  return [...new Set(targets)];
}

export function sanitizeActorRef(actorRef: string): string {
  return actorRef.replace(/[\r\n\0]/gu, "").slice(0, 160);
}

export interface CredentialRow {
  readonly credentialId: string;
  readonly environmentId: string;
  readonly ownerScope: string;
  readonly principalId: string;
  readonly spaceId: string | null;
  readonly name: string;
  readonly slug: string;
  readonly serviceKind: string;
  readonly envVarName: string | null;
  readonly storageKind: string;
  readonly externalProviderId: string | null;
  readonly externalReference: string | null;
  readonly previewHint: string;
  readonly allowedTargetsJson: string;
  readonly usagePolicy: string;
  readonly lastUsedAt: string | null;
  readonly lastUsedActorKind: string | null;
  readonly lastUsedActorRef: string | null;
  readonly rotatedAt: string | null;
  readonly revokedAt: string | null;
  readonly expiresAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AuditRow {
  readonly id: string;
  readonly credentialId: string;
  readonly action: string;
  readonly actorKind: string;
  readonly actorRef: string | null;
  readonly at: string;
}

export function rowToSummary(row: CredentialRow): SilanCredentialSummary {
  return decodeSummary({
    id: SilanCredentialId.make(row.credentialId),
    environmentId: EnvironmentId.make(row.environmentId),
    ownerScope: SilanScopeId.make(row.ownerScope),
    principalId: SilanPrincipalId.make(row.principalId),
    spaceId: row.spaceId === null ? null : SilanSpaceId.make(row.spaceId),
    name: row.name,
    slug: row.slug,
    serviceKind: row.serviceKind,
    envVarName: row.envVarName,
    storageKind: row.storageKind,
    externalProviderId:
      row.externalProviderId === null ? null : SecretProviderId.make(row.externalProviderId),
    externalReference: row.externalReference,
    previewHint: row.previewHint,
    allowedTargets: decodeAllowedTargets(row.allowedTargetsJson),
    usagePolicy: row.usagePolicy,
    lastUsedAt: row.lastUsedAt,
    ...(row.lastUsedActorKind === null
      ? {}
      : {
          lastUsedBy: {
            kind: row.lastUsedActorKind,
            label: row.lastUsedActorRef?.trim() || null,
          },
        }),
    rotatedAt: row.rotatedAt,
    revokedAt: row.revokedAt,
    ...(row.expiresAt === null ? {} : { expiresAt: row.expiresAt }),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}

export function externalRefForRow(row: CredentialRow): SecretReference | undefined {
  if (
    row.storageKind !== "external_ref" ||
    row.externalProviderId === null ||
    row.externalReference === null
  ) {
    return undefined;
  }
  return {
    provider: SecretProviderId.make(row.externalProviderId),
    reference: decodeSecretReferencePath(row.externalReference),
  };
}

export interface SilanResolvedCredential {
  readonly credential: SilanCredentialSummary;
  readonly value: string;
}

export interface SilanResolveCredentialInput {
  readonly credentialId: SilanCredentialId;
  readonly spaceId: SilanSpaceId | null;
  readonly target: SilanCredentialTarget;
  readonly actorKind: Exclude<SilanCredentialActorKind, "user">;
  readonly actorRef: string;
}

export interface SilanValidateCredentialBindingInput {
  readonly credentialId: SilanCredentialId;
  readonly spaceId: SilanSpaceId | null;
  readonly target: SilanCredentialTarget;
}

export interface SilanListCredentialAuditInput {
  readonly credentialId?: SilanCredentialId;
  readonly limit?: number;
}

export interface SilanUpsertBridgedSecretRequestInput {
  readonly requestId: SilanCredentialRequestId;
  readonly conversationId: SilanConversationId | null;
  readonly runId?: SilanRunId | null;
  readonly spaceId: SilanSpaceId | null;
  readonly status: SilanCredentialRequestStatus;
  readonly label: string;
  readonly reason: string;
  readonly serviceKind?: SilanCredentialServiceKind | null;
  readonly suggestedName?: string | null;
  readonly suggestedEnvVar?: string | null;
  readonly suggestedScope?: SilanCredentialRequestScope;
  readonly saveMode?: SilanCredentialRequestSaveMode;
  readonly url?: string | null;
  readonly origin?: SilanCredentialRequestOrigin;
  readonly at?: IsoDateTime;
  readonly expiresAt?: IsoDateTime | null;
}

export interface SilanListCredentialRequestsInput {
  readonly conversationId?: SilanConversationId;
  readonly spaceId?: SilanSpaceId | null;
  readonly status?: SilanCredentialRequestStatus;
  readonly limit?: number;
}

export interface SilanCreateCredentialRequestInput {
  readonly requestId?: SilanCredentialRequestId;
  readonly conversationId: SilanConversationId;
  readonly runId: SilanRunId | null;
  readonly spaceId: SilanSpaceId | null;
  readonly label: string;
  readonly reason: string;
  readonly serviceKind?: SilanCredentialServiceKind | null;
  readonly suggestedName?: string | null;
  readonly suggestedEnvVar?: SilanCredentialEnvVarName | null;
  readonly suggestedScope: SilanCredentialRequestScope;
  readonly saveMode?: SilanCredentialRequestSaveMode;
  readonly url?: string | null;
  readonly autoContinue?: boolean;
  readonly expiresAt?: IsoDateTime | null;
}

export interface SilanCreateCredentialRequestResult {
  readonly request: SilanCredentialRequestRecord;
  readonly deduplicated: boolean;
}

export interface SilanResolveCredentialRequestResult {
  readonly request: SilanCredentialRequestRecord;
  readonly outcome: SilanAnswerCredentialRequestOutcome;
  readonly credential?: SilanCredentialSummary;
  readonly transitioned: boolean;
}

export interface SilanPendingCredentialContinuation {
  readonly request: SilanCredentialRequestRecord;
  readonly outcome: SilanAnswerCredentialRequestOutcome;
  readonly credential?: SilanCredentialSummary;
}

export interface CredentialRequestRow {
  readonly requestId: string;
  readonly environmentId: string;
  readonly ownerScope: string;
  readonly conversationId: string;
  readonly runId: string | null;
  readonly spaceId: string | null;
  readonly status: string;
  readonly label: string;
  readonly reason: string;
  readonly serviceKind: string | null;
  readonly suggestedName: string | null;
  readonly suggestedEnvVar: string | null;
  readonly suggestedScope: string;
  readonly saveMode: string;
  readonly url: string | null;
  readonly credentialId: string | null;
  readonly autoContinue: number;
  readonly originKind: string | null;
  readonly originThreadId: string | null;
  readonly originTurnItemId: string | null;
  readonly originBotId: string | null;
  readonly originWorkId: string | null;
  readonly expiresAt: string | null;
  readonly createdAt: string;
  readonly resolvedAt: string | null;
}

export function decodeRowOrigin(
  row: CredentialRequestRow,
): SilanCredentialRequestOrigin | undefined {
  if (row.originKind === "silan") {
    return { kind: "silan" };
  }
  if (
    row.originKind === "botThread" &&
    row.originThreadId !== null &&
    row.originTurnItemId !== null
  ) {
    return {
      kind: "botThread",
      threadId: ThreadId.make(row.originThreadId),
      turnItemId: SilanExecutionTurnItemId.make(row.originTurnItemId),
      ...(row.originBotId === null ? {} : { botId: SilanBotId.make(row.originBotId) }),
      ...(row.originWorkId === null ? {} : { workId: SilanWorkId.make(row.originWorkId) }),
    };
  }
  return undefined;
}

export function serializeOriginColumns(origin: SilanCredentialRequestOrigin | undefined) {
  if (origin === undefined) {
    return {
      originKind: null,
      originThreadId: null,
      originTurnItemId: null,
      originBotId: null,
      originWorkId: null,
    };
  }
  if (origin.kind === "silan") {
    return {
      originKind: "silan",
      originThreadId: null,
      originTurnItemId: null,
      originBotId: null,
      originWorkId: null,
    };
  }
  return {
    originKind: "botThread",
    originThreadId: origin.threadId,
    originTurnItemId: origin.turnItemId,
    originBotId: origin.botId ?? null,
    originWorkId: origin.workId ?? null,
  };
}

export function rowToRequestRecord(
  row: CredentialRequestRow,
  explicitOrigin?: SilanCredentialRequestOrigin,
): SilanCredentialRequestRecord {
  const origin = explicitOrigin ?? decodeRowOrigin(row);
  return decodeRequestRecord({
    id: SilanCredentialRequestId.make(row.requestId),
    environmentId: EnvironmentId.make(row.environmentId),
    ownerScope: SilanScopeId.make(row.ownerScope),
    conversationId: row.conversationId === "" ? null : SilanConversationId.make(row.conversationId),
    runId: row.runId === null ? null : SilanRunId.make(row.runId),
    spaceId: row.spaceId === null ? null : SilanSpaceId.make(row.spaceId),
    status: row.status,
    label: row.label,
    reason: row.reason,
    serviceKind: row.serviceKind,
    suggestedName: row.suggestedName,
    suggestedEnvVar: row.suggestedEnvVar,
    suggestedScope: row.suggestedScope,
    saveMode: row.saveMode,
    url: row.url,
    credentialId: row.credentialId === null ? null : SilanCredentialId.make(row.credentialId),
    autoContinue: row.autoContinue === 1,
    ...(origin === undefined ? {} : { origin }),
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt,
  });
}

export const fail = (reason: SilanCredentialError["reason"]) =>
  new SilanCredentialError({ reason });
export const plusTtlIso = (
  baseIso: IsoDateTime,
  ttlHours = CREDENTIAL_REQUEST_TTL_HOURS,
): IsoDateTime =>
  IsoDateTime.make(
    DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(baseIso), { hours: ttlHours })),
  );

export const nowIso = Effect.fn("SilanCredentials.nowIso")(function* () {
  return IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
});

export interface CredentialDependencies {
  readonly sql: SqlClient.SqlClient;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly secrets: Option.Option<ServerSecretStore.ServerSecretStore["Service"]>;
  readonly resolver: Option.Option<SecretResolver.SecretResolver["Service"]>;
  readonly runtimeLeases: Option.Option<RuntimeCredentialLease.RuntimeCredentialLease["Service"]>;
  readonly gate: Semaphore.Semaphore;
  readonly purgeWakeup: Queue.Queue<void>;
  readonly signalPurgeSweep: () => Effect.Effect<void>;
}
