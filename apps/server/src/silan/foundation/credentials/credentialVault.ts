import { IsoDateTime, type SecretReference } from "@t3tools/contracts";
import {
  SilanCredentialAuditEntry,
  SilanCredentialError,
  SilanCredentialId,
  SilanCredentialSlug,
  type SilanCredentialActorKind,
  type SilanCredentialAuditAction,
  type SilanCredentialStorageKind,
  type SilanCredentialUsagePolicy,
  type SilanCreateCredentialInput,
  type SilanCreateCredentialResult,
  type SilanListCredentialsInput,
  type SilanListCredentialsResult,
  type SilanRevokeCredentialInput,
  type SilanRevokeCredentialResult,
  type SilanRotateCredentialInput,
  type SilanRotateCredentialResult,
  type SilanUpdateCredentialScopeInput,
  type SilanUpdateCredentialScopeResult,
} from "@t3tools/contracts/silan/credentials";
import { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { SilanOwner } from "../SilanStore.ts";

import {
  utf8Encoder,
  DEFAULT_ALLOWED_TARGETS,
  encodeAllowedTargets,
  decodeAllowedTargets,
  decodeAuditEntry,
  decodeCredentialSlug,
  credentialSecretKey,
  buildCredentialPreviewHint,
  deriveSlugBase,
  dedupeTargets,
  sanitizeActorRef,
  type CredentialRow,
  type AuditRow,
  rowToSummary,
  externalRefForRow,
  type SilanListCredentialAuditInput,
  fail,
  nowIso,
  type CredentialDependencies,
} from "./shared.ts";

export function makeCredentialVault(
  deps: Pick<
    CredentialDependencies,
    "sql" | "random" | "secrets" | "resolver" | "runtimeLeases" | "gate"
  >,
) {
  const { sql, random, secrets, resolver, runtimeLeases, gate } = deps;
  const isSlugConflictSqlError = (error: unknown): boolean => {
    const text = String(error);
    return (
      text.includes("silan_credentials_active_slug_idx") ||
      text.includes("UNIQUE constraint failed: silan_credentials")
    );
  };
  const credentialColumns = sql`
    silan_credentials.credential_id AS credentialId,
    silan_credentials.environment_id AS environmentId,
    silan_credentials.owner_scope AS ownerScope,
    silan_credentials.principal_id AS principalId,
    silan_credentials.space_id AS spaceId,
    silan_credentials.name,
    silan_credentials.slug,
    silan_credentials.service_kind AS serviceKind,
    silan_credentials.env_var_name AS envVarName,
    silan_credentials.storage_kind AS storageKind,
    silan_credentials.external_provider_id AS externalProviderId,
    silan_credentials.external_reference AS externalReference,
    silan_credentials.preview_hint AS previewHint,
    silan_credentials.allowed_targets_json AS allowedTargetsJson,
    silan_credentials.usage_policy AS usagePolicy,
    silan_credentials.last_used_at AS lastUsedAt,
    last_used.actor_kind AS lastUsedActorKind,
    last_used.actor_ref AS lastUsedActorRef,
    silan_credentials.rotated_at AS rotatedAt,
    silan_credentials.revoked_at AS revokedAt,
    (
      SELECT MAX(r.expires_at)
      FROM silan_credential_requests r
      WHERE r.environment_id = silan_credentials.environment_id
        AND r.owner_scope = silan_credentials.owner_scope
        AND r.credential_id = silan_credentials.credential_id
        AND r.save_mode = 'oneTime'
        AND r.expires_at IS NOT NULL
    ) AS expiresAt,
    silan_credentials.created_at AS createdAt,
    silan_credentials.updated_at AS updatedAt
  `;

  const selectCredentialsFrom = (owner: Pick<SilanOwner, "environmentId" | "ownerScope">) => sql`
    SELECT ${credentialColumns}
    FROM silan_credentials
    LEFT JOIN silan_credential_audit last_used
      ON last_used.environment_id = ${owner.environmentId}
     AND last_used.owner_scope = ${owner.ownerScope}
     AND last_used.audit_id = (
       SELECT a.audit_id
       FROM silan_credential_audit a
       WHERE a.environment_id = ${owner.environmentId}
         AND a.owner_scope = ${owner.ownerScope}
         AND a.credential_id = silan_credentials.credential_id
         AND a.action = 'used'
       ORDER BY a.at DESC, a.audit_id DESC
       LIMIT 1
     )
  `;

  const nextId = Effect.fnUntraced(function* (prefix: string) {
    return `${prefix}_${(yield* random.uuidV4()).replaceAll("-", "").slice(0, 20)}`;
  });

  const ensureScopeStateInTx = Effect.fnUntraced(function* (owner: SilanOwner, now: string) {
    yield* sql`
      INSERT INTO silan_scope_states (
        environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
      ) VALUES (
        ${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId}, 0, 0, ${now}, ${now}
      )
      ON CONFLICT (environment_id, owner_scope) DO NOTHING
    `;
  });

  const ensureSpaceAssignable = Effect.fnUntraced(function* (
    owner: SilanOwner,
    spaceId: SilanSpaceId | null,
  ) {
    if (spaceId === null) return;
    const [row] = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present FROM silan_spaces
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND space_id = ${spaceId}
        AND status <> 'candidate'
      LIMIT 1
    `.pipe(Effect.orDie);
    if (!row) return yield* fail("invalidScope");
  });

  const ensureSpaceActiveForExecution = Effect.fnUntraced(function* (
    owner: SilanOwner,
    spaceId: SilanSpaceId,
  ) {
    const [row] = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present FROM silan_spaces
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND space_id = ${spaceId}
        AND adopted = 1
        AND status = 'active'
      LIMIT 1
    `.pipe(Effect.orDie);
    if (!row) return yield* fail("invalidScope");
  });

  const readRow = Effect.fnUntraced(function* (
    owner: Pick<SilanOwner, "environmentId" | "ownerScope">,
    credentialId: SilanCredentialId,
  ) {
    const [row] = yield* sql<CredentialRow>`
      ${selectCredentialsFrom(owner)}
      WHERE silan_credentials.environment_id = ${owner.environmentId}
        AND silan_credentials.owner_scope = ${owner.ownerScope}
        AND silan_credentials.credential_id = ${credentialId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row;
  });

  const insertAuditInTx = Effect.fnUntraced(function* (
    owner: SilanOwner,
    credentialId: SilanCredentialId,
    action: SilanCredentialAuditAction,
    actorKind: SilanCredentialActorKind,
    actorRef: string | null,
    at: IsoDateTime,
  ) {
    const auditId = yield* nextId("aud");
    yield* sql`
      INSERT INTO silan_credential_audit (
        audit_id, environment_id, owner_scope, credential_id, action, actor_kind, actor_ref, at
      ) VALUES (
        ${auditId}, ${owner.environmentId}, ${owner.ownerScope}, ${credentialId},
        ${action}, ${actorKind}, ${actorRef === null ? null : sanitizeActorRef(actorRef)}, ${at}
      )
    `;
  });

  const allocateSlug = Effect.fnUntraced(function* (
    owner: SilanOwner,
    name: string,
    explicitSlug: SilanCredentialSlug | undefined,
  ) {
    if (explicitSlug !== undefined) {
      const [existing] = yield* sql<{ readonly present: number }>`
        SELECT 1 AS present FROM silan_credentials
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND slug = ${explicitSlug}
          AND revoked_at IS NULL
        LIMIT 1
      `.pipe(Effect.orDie);
      if (existing) return yield* fail("slugConflict");
      return explicitSlug;
    }
    const base = deriveSlugBase(name);
    const [existing] = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present FROM silan_credentials
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND slug = ${base}
        AND revoked_at IS NULL
      LIMIT 1
    `.pipe(Effect.orDie);
    if (!existing) {
      return yield* decodeCredentialSlug(base).pipe(Effect.mapError(() => fail("invalidInput")));
    }
    const suffix = (yield* random.uuidV4()).replaceAll("-", "").slice(0, 6);
    return yield* decodeCredentialSlug(`${base}-${suffix}`).pipe(
      Effect.mapError(() => fail("invalidInput")),
    );
  });

  const list = Effect.fn("SilanCredentials.list")(function* (
    owner: SilanOwner,
    input: SilanListCredentialsInput = {},
  ): Effect.fn.Return<SilanListCredentialsResult, SilanCredentialError> {
    const scopeMode =
      input.scopeMode ??
      (input.spaceId === undefined ? "all" : input.spaceId === null ? "global" : "eligible");
    if (scopeMode === "space" && (input.spaceId === undefined || input.spaceId === null)) {
      return yield* fail("invalidInput");
    }
    const includeRevoked = input.includeRevoked === true;
    const scopeClause =
      scopeMode === "all"
        ? sql`1 = 1`
        : scopeMode === "global"
          ? sql`silan_credentials.space_id IS NULL`
          : scopeMode === "space"
            ? sql`silan_credentials.space_id = ${input.spaceId!}`
            : input.spaceId === undefined || input.spaceId === null
              ? sql`silan_credentials.space_id IS NULL`
              : sql`(silan_credentials.space_id IS NULL OR silan_credentials.space_id = ${input.spaceId})`;
    const serviceClause =
      input.serviceKind === undefined
        ? sql`1 = 1`
        : sql`silan_credentials.service_kind = ${input.serviceKind}`;
    const now = yield* nowIso();
    const revokedClause = includeRevoked
      ? sql`1 = 1`
      : sql`silan_credentials.revoked_at IS NULL AND NOT EXISTS (
          SELECT 1 FROM silan_credential_requests req
          WHERE req.environment_id = silan_credentials.environment_id
            AND req.owner_scope = silan_credentials.owner_scope
            AND req.credential_id = silan_credentials.credential_id
            AND req.save_mode = 'oneTime'
            AND req.expires_at IS NOT NULL
            AND req.expires_at <= ${now}
        )`;

    const rows = yield* sql<CredentialRow>`
      ${selectCredentialsFrom(owner)}
      WHERE silan_credentials.environment_id = ${owner.environmentId}
        AND silan_credentials.owner_scope = ${owner.ownerScope}
        AND ${scopeClause}
        AND ${serviceClause}
        AND ${revokedClause}
      ORDER BY silan_credentials.updated_at DESC, silan_credentials.credential_id ASC
    `.pipe(Effect.orDie);
    return { credentials: rows.map(rowToSummary) };
  });

  const createUnlocked = Effect.fn("SilanCredentials.createUnlocked")(function* (
    owner: SilanOwner,
    input: SilanCreateCredentialInput,
  ): Effect.fn.Return<SilanCreateCredentialResult, SilanCredentialError> {
    const spaceId = input.spaceId ?? null;
    yield* ensureSpaceAssignable(owner, spaceId);
    const slug = yield* allocateSlug(owner, input.name, input.slug);
    const serviceKind = input.serviceKind ?? "generic";
    const envVarName = input.envVarName ?? null;
    const allowedTargets = dedupeTargets(input.allowedTargets ?? DEFAULT_ALLOWED_TARGETS);
    if (allowedTargets.length === 0) return yield* fail("invalidInput");
    const usagePolicy = input.usagePolicy ?? "askBeforeUse";
    const credentialId = SilanCredentialId.make(yield* nextId("cred"));
    const now = yield* nowIso();

    if (input.source.kind === "local") {
      if (secrets._tag === "None") return yield* fail("secretUnavailable");
      yield* secrets.value
        .set(credentialSecretKey(credentialId), utf8Encoder.encode(input.source.value))
        .pipe(Effect.mapError(() => fail("storageFailed")));
    }

    const previewHint = buildCredentialPreviewHint(input.source);
    const storageKind: SilanCredentialStorageKind = input.source.kind;
    const externalProviderId =
      input.source.kind === "external_ref" ? input.source.externalProviderId : null;
    const externalReference =
      input.source.kind === "external_ref" ? input.source.externalReference : null;

    const persist = sql.withTransaction(
      Effect.gen(function* () {
        yield* ensureScopeStateInTx(owner, now);
        yield* sql`
          INSERT INTO silan_credentials (
            credential_id, environment_id, owner_scope, principal_id, space_id,
            name, slug, service_kind, env_var_name, storage_kind,
            external_provider_id, external_reference, preview_hint,
            allowed_targets_json, usage_policy, last_used_at, rotated_at, revoked_at,
            created_at, updated_at
          ) VALUES (
            ${credentialId}, ${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId},
            ${spaceId}, ${input.name}, ${slug}, ${serviceKind}, ${envVarName}, ${storageKind},
            ${externalProviderId}, ${externalReference}, ${previewHint},
            ${encodeAllowedTargets(allowedTargets)}, ${usagePolicy}, NULL, NULL, NULL,
            ${now}, ${now}
          )
        `;
        yield* insertAuditInTx(owner, credentialId, "created", "user", owner.principalId, now);
      }),
    );

    yield* persist.pipe(
      Effect.mapError((cause) =>
        isSlugConflictSqlError(cause) ? fail("slugConflict") : fail("storageFailed"),
      ),
      Effect.onError(() =>
        input.source.kind === "local" && secrets._tag === "Some"
          ? secrets.value.remove(credentialSecretKey(credentialId)).pipe(Effect.ignore)
          : Effect.void,
      ),
    );

    const row = yield* readRow(owner, credentialId);
    if (!row) return yield* fail("storageFailed");
    return { credential: rowToSummary(row) };
  });

  const create = Effect.fn("SilanCredentials.create")(function* (
    owner: SilanOwner,
    input: SilanCreateCredentialInput,
  ): Effect.fn.Return<SilanCreateCredentialResult, SilanCredentialError> {
    return yield* createUnlocked(owner, input);
  }, gate.withPermit);

  const rotate = Effect.fn("SilanCredentials.rotate")(function* (
    owner: SilanOwner,
    input: SilanRotateCredentialInput,
  ): Effect.fn.Return<SilanRotateCredentialResult, SilanCredentialError> {
    const existing = yield* readRow(owner, input.credentialId);
    if (!existing) return yield* fail("notFound");
    if (existing.revokedAt !== null) return yield* fail("revoked");

    const now = yield* nowIso();
    const secretKey = credentialSecretKey(input.credentialId);
    let previousLocalBytes: Option.Option<Uint8Array> = Option.none();

    if (input.source.kind === "local") {
      if (secrets._tag === "None") return yield* fail("secretUnavailable");
      if (existing.storageKind === "local") {
        previousLocalBytes = yield* secrets.value
          .get(secretKey)
          .pipe(Effect.mapError(() => fail("storageFailed")));
      }
      yield* secrets.value
        .set(secretKey, utf8Encoder.encode(input.source.value))
        .pipe(Effect.mapError(() => fail("storageFailed")));
    }

    const previewHint = buildCredentialPreviewHint(input.source);
    const storageKind: SilanCredentialStorageKind = input.source.kind;
    const externalProviderId =
      input.source.kind === "external_ref" ? input.source.externalProviderId : null;
    const externalReference =
      input.source.kind === "external_ref" ? input.source.externalReference : null;

    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            UPDATE silan_credentials
            SET storage_kind = ${storageKind},
                external_provider_id = ${externalProviderId},
                external_reference = ${externalReference},
                preview_hint = ${previewHint},
                rotated_at = ${now},
                updated_at = ${now}
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND credential_id = ${input.credentialId}
              AND revoked_at IS NULL
          `;
          yield* insertAuditInTx(
            owner,
            input.credentialId,
            "rotated",
            "user",
            owner.principalId,
            now,
          );
        }),
      )
      .pipe(
        Effect.mapError(() => fail("storageFailed")),
        Effect.onError(() => {
          if (input.source.kind !== "local" || secrets._tag === "None") return Effect.void;
          return Option.isSome(previousLocalBytes)
            ? secrets.value.set(secretKey, previousLocalBytes.value).pipe(Effect.ignore)
            : secrets.value.remove(secretKey).pipe(Effect.ignore);
        }),
      );

    if (
      existing.storageKind === "local" &&
      input.source.kind === "external_ref" &&
      secrets._tag === "Some"
    ) {
      yield* secrets.value.remove(secretKey).pipe(Effect.ignore);
    }

    const refsToInvalidate: Array<SecretReference> = [];
    const oldRef = externalRefForRow(existing);
    if (oldRef) refsToInvalidate.push(oldRef);
    if (input.source.kind === "external_ref") {
      refsToInvalidate.push({
        provider: input.source.externalProviderId,
        reference: input.source.externalReference,
      });
    }
    if (refsToInvalidate.length > 0 && resolver._tag === "Some") {
      yield* resolver.value.invalidate(refsToInvalidate);
    }

    const updated = yield* readRow(owner, input.credentialId);
    if (!updated) return yield* fail("storageFailed");
    return { credential: rowToSummary(updated) };
  }, gate.withPermit);

  const updateScope = Effect.fn("SilanCredentials.updateScope")(function* (
    owner: SilanOwner,
    input: SilanUpdateCredentialScopeInput,
  ): Effect.fn.Return<SilanUpdateCredentialScopeResult, SilanCredentialError> {
    const existing = yield* readRow(owner, input.credentialId);
    if (!existing) return yield* fail("notFound");
    if (existing.revokedAt !== null) return yield* fail("revoked");

    const nextSpaceId =
      input.spaceId === undefined
        ? existing.spaceId === null
          ? null
          : SilanSpaceId.make(existing.spaceId)
        : input.spaceId;
    yield* ensureSpaceAssignable(owner, nextSpaceId);

    const nextUsagePolicy =
      input.usagePolicy ?? (existing.usagePolicy as SilanCredentialUsagePolicy);
    const nextAllowedTargets =
      input.allowedTargets === undefined
        ? decodeAllowedTargets(existing.allowedTargetsJson)
        : dedupeTargets(input.allowedTargets);
    if (nextAllowedTargets.length === 0) return yield* fail("invalidInput");

    const nextName = input.name ?? existing.name;
    const nextEnvVarName = input.envVarName === undefined ? existing.envVarName : input.envVarName;
    const now = yield* nowIso();

    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            UPDATE silan_credentials
            SET space_id = ${nextSpaceId},
                usage_policy = ${nextUsagePolicy},
                allowed_targets_json = ${encodeAllowedTargets(nextAllowedTargets)},
                name = ${nextName},
                env_var_name = ${nextEnvVarName},
                updated_at = ${now}
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND credential_id = ${input.credentialId}
              AND revoked_at IS NULL
          `;
          yield* insertAuditInTx(
            owner,
            input.credentialId,
            "scope_changed",
            "user",
            owner.principalId,
            now,
          );
        }),
      )
      .pipe(Effect.mapError(() => fail("storageFailed")));

    const updated = yield* readRow(owner, input.credentialId);
    if (!updated) return yield* fail("storageFailed");
    return { credential: rowToSummary(updated) };
  }, gate.withPermit);

  const wipeSecretStorage = Effect.fnUntraced(function* (row: CredentialRow) {
    if (runtimeLeases._tag === "Some") {
      yield* runtimeLeases.value.revokeCredential(row.credentialId);
    }
    if (row.storageKind === "local" && secrets._tag === "Some") {
      yield* secrets.value
        .remove(credentialSecretKey(SilanCredentialId.make(row.credentialId)))
        .pipe(Effect.mapError(() => fail("storageFailed")));
    }
    const extRef = externalRefForRow(row);
    if (extRef && resolver._tag === "Some") {
      yield* resolver.value.invalidate([extRef]);
    }
  });

  const revoke = Effect.fn("SilanCredentials.revoke")(function* (
    owner: SilanOwner,
    input: SilanRevokeCredentialInput,
  ): Effect.fn.Return<SilanRevokeCredentialResult, SilanCredentialError> {
    const existing = yield* readRow(owner, input.credentialId);
    if (!existing) return yield* fail("notFound");

    yield* wipeSecretStorage(existing);

    const now = yield* nowIso();
    const purge = input.purge === true;
    const revokedAt = existing.revokedAt === null ? now : IsoDateTime.make(existing.revokedAt);

    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          if (purge) {
            yield* sql`
              DELETE FROM silan_credential_audit
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND credential_id = ${input.credentialId}
            `;
            yield* sql`
              DELETE FROM silan_credential_requests
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND credential_id = ${input.credentialId}
            `;
            yield* sql`
              DELETE FROM silan_credentials
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND credential_id = ${input.credentialId}
            `;
          } else if (existing.revokedAt === null) {
            yield* sql`
              UPDATE silan_credentials
              SET revoked_at = ${now}, updated_at = ${now}
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND credential_id = ${input.credentialId}
            `;
            yield* sql`
              UPDATE silan_credential_requests
              SET status = 'cancelled', resolved_at = ${now}
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND credential_id = ${input.credentialId}
                AND status = 'pending'
            `;
            yield* insertAuditInTx(
              owner,
              input.credentialId,
              "revoked",
              "user",
              owner.principalId,
              now,
            );
          }
        }),
      )
      .pipe(Effect.mapError(() => fail("storageFailed")));

    return { credentialId: input.credentialId, revokedAt, purged: purge };
  }, gate.withPermit);

  const listAudit = Effect.fn("SilanCredentials.listAudit")(function* (
    owner: SilanOwner,
    input: SilanListCredentialAuditInput = {},
  ): Effect.fn.Return<ReadonlyArray<SilanCredentialAuditEntry>, SilanCredentialError> {
    const limit = Math.max(1, Math.min(input.limit ?? 100, 500));
    const credClause =
      input.credentialId === undefined ? sql`1 = 1` : sql`credential_id = ${input.credentialId}`;
    const rows = yield* sql<AuditRow>`
      SELECT audit_id AS id, credential_id AS credentialId, action,
             actor_kind AS actorKind, actor_ref AS actorRef, at
      FROM silan_credential_audit
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND ${credClause}
      ORDER BY at DESC, audit_id DESC
      LIMIT ${limit}
    `.pipe(Effect.orDie);
    return rows.map((row) =>
      decodeAuditEntry({
        id: row.id,
        credentialId: SilanCredentialId.make(row.credentialId),
        action: row.action,
        actorKind: row.actorKind,
        actorRef: row.actorRef,
        at: row.at,
      }),
    );
  });

  return {
    list,
    create,
    createUnlocked,
    ensureScopeStateInTx,
    rotate,
    updateScope,
    revoke,
    listAudit,
    readRow,
    selectCredentialsFrom,
    nextId,
    ensureSpaceAssignable,
    ensureSpaceActiveForExecution,
    insertAuditInTx,
    wipeSecretStorage,
  };
}
