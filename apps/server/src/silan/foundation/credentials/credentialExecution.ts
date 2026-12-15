import type { SilanOwner } from "../SilanStore.ts";
import { IsoDateTime } from "@t3tools/contracts";
import {
  SilanCredentialError,
  SilanCredentialId,
  SilanCredentialSummary,
  SilanCredentialTarget,
} from "@t3tools/contracts/silan/credentials";
import { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { CredentialRedaction } from "../../ports/HostPort.ts";

import {
  utf8Decoder,
  decodeAllowedTargets,
  credentialSecretKey,
  type CredentialRow,
  rowToSummary,
  externalRefForRow,
  type SilanResolvedCredential,
  type SilanResolveCredentialInput,
  type SilanValidateCredentialBindingInput,
  fail,
  nowIso,
  type CredentialDependencies,
} from "./shared.ts";
import type { makeCredentialVault } from "./credentialVault.ts";

export function makeCredentialExecution(
  deps: Pick<CredentialDependencies, "sql" | "secrets" | "resolver">,
  vault: Pick<
    ReturnType<typeof makeCredentialVault>,
    "readRow" | "ensureSpaceActiveForExecution" | "insertAuditInTx"
  >,
) {
  const { sql, secrets, resolver } = deps;
  const { readRow, ensureSpaceActiveForExecution, insertAuditInTx } = vault;
  const ensureNotExpiredOneTime = Effect.fnUntraced(function* (
    owner: SilanOwner,
    credentialId: string,
    now: IsoDateTime,
  ) {
    const [expired] = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present
      FROM silan_credential_requests
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND credential_id = ${credentialId}
        AND save_mode = 'oneTime'
        AND expires_at IS NOT NULL
        AND expires_at <= ${now}
      LIMIT 1
    `.pipe(Effect.orDie);
    if (expired) return yield* fail("revoked");
  });

  const checkExecutionAccess = Effect.fnUntraced(function* (
    owner: SilanOwner,
    row: CredentialRow,
    spaceId: SilanSpaceId | null,
    target: SilanCredentialTarget,
  ) {
    if (row.revokedAt !== null) return yield* fail("revoked");
    yield* ensureNotExpiredOneTime(owner, row.credentialId, yield* nowIso());
    if (row.spaceId !== null) {
      if (spaceId === null || row.spaceId !== spaceId) {
        return yield* fail("invalidScope");
      }
      yield* ensureSpaceActiveForExecution(owner, SilanSpaceId.make(row.spaceId));
    }
    const allowedTargets = decodeAllowedTargets(row.allowedTargetsJson);
    if (!allowedTargets.includes(target)) {
      return yield* fail("targetDenied");
    }
  });

  const validateBinding = Effect.fn("SilanCredentials.validateBinding")(function* (
    owner: SilanOwner,
    input: SilanValidateCredentialBindingInput,
  ): Effect.fn.Return<SilanCredentialSummary, SilanCredentialError> {
    const row = yield* readRow(owner, input.credentialId);
    if (!row) return yield* fail("notFound");
    yield* checkExecutionAccess(owner, row, input.spaceId, input.target);
    return rowToSummary(row);
  });

  const resolveForExecution = Effect.fn("SilanCredentials.resolveForExecution")(function* (
    owner: SilanOwner,
    input: SilanResolveCredentialInput,
  ): Effect.fn.Return<SilanResolvedCredential, SilanCredentialError> {
    const row = yield* readRow(owner, input.credentialId);
    if (!row) return yield* fail("notFound");
    yield* checkExecutionAccess(owner, row, input.spaceId, input.target);

    let value: string;
    if (row.storageKind === "local") {
      if (secrets._tag === "None") return yield* fail("secretUnavailable");
      const raw = yield* secrets.value
        .get(credentialSecretKey(input.credentialId))
        .pipe(Effect.mapError(() => fail("secretUnavailable")));
      if (Option.isNone(raw)) return yield* fail("secretUnavailable");
      value = utf8Decoder.decode(raw.value);
    } else {
      const extRef = externalRefForRow(row);
      if (!extRef || resolver._tag === "None") return yield* fail("secretUnavailable");
      const [resolved] = yield* resolver.value.read([extRef]);
      if (resolved === undefined) return yield* fail("secretUnavailable");
      value = resolved;
    }

    if (value.length === 0 || value.includes("\0")) {
      return yield* fail("secretUnavailable");
    }

    const now = yield* nowIso();
    const recorded = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const updated = yield* sql<{ readonly credentialId: string }>`
            UPDATE silan_credentials
            SET last_used_at = ${now}, updated_at = max(updated_at, ${now})
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND credential_id = ${input.credentialId}
              AND revoked_at IS NULL
            RETURNING credential_id AS credentialId
          `;
          if (updated.length === 0) return false;
          yield* insertAuditInTx(
            owner,
            input.credentialId,
            "used",
            input.actorKind,
            input.actorRef,
            now,
          );
          return true;
        }),
      )
      .pipe(Effect.mapError(() => fail("storageFailed")));

    if (!recorded) return yield* fail("revoked");

    const freshRow = yield* readRow(owner, input.credentialId);
    if (!freshRow || freshRow.revokedAt !== null) return yield* fail("revoked");
    return { credential: rowToSummary(freshRow), value };
  });

  // Read-only secret lookup used strictly for output/file redaction after a run ends;
  // never records a usage audit or mutates last_used_at, and silently skips missing/revoked values.
  const readSecretsForRedaction = Effect.fn("SilanCredentials.readSecretsForRedaction")(function* (
    owner: SilanOwner,
    credentialIds: ReadonlyArray<SilanCredentialId>,
  ): Effect.fn.Return<ReadonlyArray<CredentialRedaction.RedactableSecret>> {
    const uniqueIds = [...new Set(credentialIds)];
    if (uniqueIds.length === 0) return [];
    const results: Array<CredentialRedaction.RedactableSecret> = [];
    for (const credentialId of uniqueIds) {
      const row = yield* readRow(owner, credentialId);
      if (!row || row.revokedAt !== null) continue;
      if (row.storageKind === "local") {
        if (secrets._tag === "None") continue;
        const raw = yield* secrets.value
          .get(credentialSecretKey(credentialId))
          .pipe(Effect.orElseSucceed(() => Option.none()));
        if (Option.isNone(raw)) continue;
        const value = utf8Decoder.decode(raw.value);
        if (value.length > 0) results.push({ name: row.name, value });
      } else {
        const extRef = externalRefForRow(row);
        if (!extRef || resolver._tag === "None") continue;
        const resolved = yield* resolver.value.read([extRef]).pipe(
          Effect.map(([first]) => first),
          Effect.orElseSucceed(() => undefined),
        );
        if (resolved && resolved.length > 0) results.push({ name: row.name, value: resolved });
      }
    }
    return results;
  });

  return { validateBinding, resolveForExecution, readSecretsForRedaction, ensureNotExpiredOneTime };
}
