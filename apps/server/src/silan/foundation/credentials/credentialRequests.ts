import type { SilanOwner } from "../SilanStore.ts";
import { IsoDateTime } from "@t3tools/contracts";
import type { SilanSecretRequestAnswerInput } from "@t3tools/contracts/silan/execution";
import {
  type SilanAnswerCredentialRequestInput,
  SilanCredentialError,
  type SilanCredentialEnvVarName,
  SilanCredentialRequestId,
  SilanCredentialRequestRecord,
  type SilanCredentialRequestOrigin,
  type SilanCredentialRequestSaveMode,
  type SilanCredentialRequestScope,
  type SilanCredentialServiceKind,
  SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import { SilanConversationId, SilanRunId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  rowToSummary,
  type SilanUpsertBridgedSecretRequestInput,
  type SilanListCredentialRequestsInput,
  type SilanCreateCredentialRequestInput,
  type SilanCreateCredentialRequestResult,
  type SilanResolveCredentialRequestResult,
  type CredentialRequestRow,
  decodeRowOrigin,
  serializeOriginColumns,
  rowToRequestRecord,
  fail,
  plusTtlIso,
  nowIso,
  type CredentialDependencies,
} from "./shared.ts";
import type { makeCredentialExecution } from "./credentialExecution.ts";
import type { makeCredentialVault } from "./credentialVault.ts";

export function makeCredentialRequests(
  deps: Pick<CredentialDependencies, "sql" | "gate" | "signalPurgeSweep">,
  vault: Pick<
    ReturnType<typeof makeCredentialVault>,
    | "createUnlocked"
    | "readRow"
    | "nextId"
    | "ensureSpaceAssignable"
    | "ensureSpaceActiveForExecution"
    | "ensureScopeStateInTx"
  >,
  execution: Pick<
    ReturnType<typeof makeCredentialExecution>,
    "ensureNotExpiredOneTime" | "resolveForExecution"
  >,
) {
  const { sql, gate, signalPurgeSweep } = deps;
  const {
    createUnlocked,
    readRow,
    nextId,
    ensureSpaceAssignable,
    ensureSpaceActiveForExecution,
    ensureScopeStateInTx,
  } = vault;
  const { ensureNotExpiredOneTime, resolveForExecution } = execution;
  const toRequestRecord = (
    row: CredentialRequestRow,
    explicitOrigin?: SilanCredentialRequestOrigin,
  ) => rowToRequestRecord(row, explicitOrigin);
  const requestColumns = sql`
    request_id AS requestId,
    environment_id AS environmentId,
    owner_scope AS ownerScope,
    conversation_id AS conversationId,
    run_id AS runId,
    space_id AS spaceId,
    status,
    label,
    reason,
    service_kind AS serviceKind,
    suggested_name AS suggestedName,
    suggested_env_var AS suggestedEnvVar,
    suggested_scope AS suggestedScope,
    save_mode AS saveMode,
    url,
    credential_id AS credentialId,
    auto_continue AS autoContinue,
    origin_kind AS originKind,
    origin_thread_id AS originThreadId,
    origin_turn_item_id AS originTurnItemId,
    origin_bot_id AS originBotId,
    origin_work_id AS originWorkId,
    expires_at AS expiresAt,
    created_at AS createdAt,
    resolved_at AS resolvedAt
  `;

  const upsertBridgedSecretRequest = Effect.fn("SilanCredentials.upsertBridgedSecretRequest")(
    function* (
      owner: SilanOwner,
      input: SilanUpsertBridgedSecretRequestInput,
    ): Effect.fn.Return<SilanCredentialRequestRecord, SilanCredentialError> {
      const now = input.at ?? (yield* nowIso());
      const conversationId = input.conversationId ?? "";
      const runId = input.runId ?? null;
      const spaceId = input.spaceId ?? null;
      const label = input.label.trim().slice(0, 240) || "Secret";
      const reason = input.reason.slice(0, 1_000);
      const serviceKind = input.serviceKind ?? null;
      const suggestedName = (input.suggestedName ?? label).trim().slice(0, 120) || null;
      const suggestedEnvVar = input.suggestedEnvVar ?? null;
      const suggestedScope: SilanCredentialRequestScope =
        input.suggestedScope ?? (spaceId !== null ? "space" : "global");
      const saveMode: SilanCredentialRequestSaveMode = input.saveMode ?? "vault";
      const url = input.url?.slice(0, 2_048) ?? null;
      const originCols = serializeOriginColumns(input.origin);
      const expiresAt = input.expiresAt ?? null;
      const resolvedAt = input.status === "pending" ? null : now;

      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* ensureScopeStateInTx(owner, now);
            yield* sql`
              INSERT INTO silan_credential_requests (
                request_id, environment_id, owner_scope, conversation_id, run_id, space_id,
                status, label, reason, service_kind, suggested_name, suggested_env_var,
                suggested_scope, save_mode, url, credential_id, auto_continue,
                origin_kind, origin_thread_id, origin_turn_item_id, origin_bot_id, origin_work_id,
                expires_at, created_at, resolved_at
              ) VALUES (
                ${input.requestId}, ${owner.environmentId}, ${owner.ownerScope},
                ${conversationId}, ${runId}, ${spaceId},
                ${input.status}, ${label}, ${reason}, ${serviceKind}, ${suggestedName},
                ${suggestedEnvVar}, ${suggestedScope}, ${saveMode}, ${url}, NULL, 0,
                ${originCols.originKind}, ${originCols.originThreadId}, ${originCols.originTurnItemId},
                ${originCols.originBotId}, ${originCols.originWorkId},
                ${expiresAt}, ${now}, ${resolvedAt}
              )
              ON CONFLICT (environment_id, owner_scope, request_id) DO UPDATE SET
                conversation_id = CASE
                  WHEN excluded.conversation_id <> '' THEN excluded.conversation_id
                  ELSE silan_credential_requests.conversation_id
                END,
                run_id = COALESCE(excluded.run_id, silan_credential_requests.run_id),
                space_id = COALESCE(excluded.space_id, silan_credential_requests.space_id),
                status = excluded.status,
                label = excluded.label,
                reason = excluded.reason,
                url = excluded.url,
                origin_kind = COALESCE(excluded.origin_kind, silan_credential_requests.origin_kind),
                origin_thread_id = COALESCE(excluded.origin_thread_id, silan_credential_requests.origin_thread_id),
                origin_turn_item_id = COALESCE(excluded.origin_turn_item_id, silan_credential_requests.origin_turn_item_id),
                origin_bot_id = COALESCE(excluded.origin_bot_id, silan_credential_requests.origin_bot_id),
                origin_work_id = COALESCE(excluded.origin_work_id, silan_credential_requests.origin_work_id),
                resolved_at = CASE
                  WHEN excluded.status = 'pending' THEN NULL
                  ELSE COALESCE(silan_credential_requests.resolved_at, excluded.resolved_at)
                END
            `;
          }),
        )
        .pipe(Effect.mapError(() => fail("storageFailed")));

      const [row] = yield* sql<CredentialRequestRow>`
        SELECT ${requestColumns}
        FROM silan_credential_requests
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND request_id = ${input.requestId}
        LIMIT 1
      `.pipe(Effect.orDie);
      if (!row) return yield* fail("storageFailed");
      return toRequestRecord(row, input.origin);
    },
    gate.withPermit,
  );

  const readRequestRow = Effect.fnUntraced(function* (
    owner: SilanOwner,
    requestId: SilanCredentialRequestId,
  ) {
    const [row] = yield* sql<CredentialRequestRow>`
      SELECT ${requestColumns}
      FROM silan_credential_requests
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND request_id = ${requestId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row;
  });

  const CREDENTIAL_REQUEST_DECLINE_WINDOW_MS = 10 * 60 * 1000;
  const CREDENTIAL_REQUEST_MAX_DECLINES_IN_WINDOW = 2;

  const countRecentDeclines = Effect.fnUntraced(function* (
    owner: SilanOwner,
    input: {
      readonly conversationId: SilanConversationId;
      readonly label: string;
      readonly serviceKind: SilanCredentialServiceKind | null;
    },
    now: IsoDateTime,
  ) {
    const windowStartIso = IsoDateTime.make(
      DateTime.formatIso(
        DateTime.makeUnsafe(
          DateTime.toEpochMillis(DateTime.makeUnsafe(now)) - CREDENTIAL_REQUEST_DECLINE_WINDOW_MS,
        ),
      ),
    );
    const [row] = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count
      FROM silan_credential_requests
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND conversation_id = ${input.conversationId}
        AND status = 'cancelled'
        AND lower(trim(label)) = ${input.label.toLowerCase()}
        AND coalesce(service_kind, '') = ${input.serviceKind ?? ""}
        AND COALESCE(resolved_at, created_at) > ${windowStartIso}
    `.pipe(Effect.orDie);
    return row?.count ?? 0;
  });

  const createCredentialRequestUnlocked = Effect.fnUntraced(function* (
    owner: SilanOwner,
    input: SilanCreateCredentialRequestInput,
  ): Effect.fn.Return<SilanCreateCredentialRequestResult, SilanCredentialError> {
    const spaceId = input.spaceId;
    if (input.suggestedScope === "space" && spaceId === null) {
      return yield* fail("invalidScope");
    }
    yield* ensureSpaceAssignable(owner, spaceId);

    const now = yield* nowIso();
    const label = input.label.trim().slice(0, 240);
    const reason = input.reason.trim().slice(0, 1_000);
    if (label.length === 0 || reason.length === 0) return yield* fail("invalidInput");
    const serviceKind = input.serviceKind ?? null;
    const suggestedName = (input.suggestedName ?? label).trim().slice(0, 120) || null;
    const suggestedEnvVar = input.suggestedEnvVar ?? null;
    const saveMode: SilanCredentialRequestSaveMode = input.saveMode ?? "vault";
    const url = input.url?.trim().slice(0, 2_048) ?? null;
    const autoContinue = input.autoContinue === false ? 0 : 1;
    const expiresAt = input.expiresAt === undefined ? plusTtlIso(now) : input.expiresAt;

    // Deduplicate against an active non-expired pending request with the same label + serviceKind.
    const existingPending = yield* sql<CredentialRequestRow>`
      SELECT ${requestColumns}
      FROM silan_credential_requests
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND conversation_id = ${input.conversationId}
        AND status = 'pending'
        AND lower(trim(label)) = ${label.toLowerCase()}
        AND coalesce(service_kind, '') = ${serviceKind ?? ""}
        AND (expires_at IS NULL OR expires_at > ${now})
      ORDER BY created_at DESC
      LIMIT 1
    `.pipe(Effect.orDie);
    if (existingPending[0] !== undefined) {
      return {
        request: toRequestRecord(existingPending[0]),
        deduplicated: true,
      };
    }

    const recentDeclines = yield* countRecentDeclines(
      owner,
      { conversationId: input.conversationId, label, serviceKind },
      now,
    );
    if (recentDeclines >= CREDENTIAL_REQUEST_MAX_DECLINES_IN_WINDOW) {
      return yield* fail("requestRateLimited");
    }

    let requestId: SilanCredentialRequestId;
    if (input.requestId !== undefined) {
      const existingById = yield* readRequestRow(owner, input.requestId);
      requestId =
        existingById?.status === "cancelled"
          ? SilanCredentialRequestId.make(yield* nextId("req"))
          : input.requestId;
    } else {
      requestId = SilanCredentialRequestId.make(yield* nextId("req"));
    }

    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* ensureScopeStateInTx(owner, now);
          yield* sql`
            INSERT INTO silan_credential_requests (
              request_id, environment_id, owner_scope, conversation_id, run_id, space_id,
              status, label, reason, service_kind, suggested_name, suggested_env_var,
              suggested_scope, save_mode, url, credential_id, auto_continue,
              origin_kind, origin_thread_id, origin_turn_item_id, origin_bot_id, origin_work_id,
              expires_at, created_at, resolved_at
            ) VALUES (
              ${requestId}, ${owner.environmentId}, ${owner.ownerScope},
              ${input.conversationId}, ${input.runId}, ${spaceId},
              'pending', ${label}, ${reason}, ${serviceKind}, ${suggestedName},
              ${suggestedEnvVar}, ${input.suggestedScope}, ${saveMode}, ${url}, NULL, ${autoContinue},
              'silan', NULL, NULL, NULL, NULL,
              ${expiresAt}, ${now}, NULL
            )
            ON CONFLICT (environment_id, owner_scope, request_id) DO NOTHING
          `;
        }),
      )
      .pipe(Effect.mapError(() => fail("storageFailed")));

    const row = yield* readRequestRow(owner, requestId);
    if (!row) return yield* fail("storageFailed");
    return {
      request: toRequestRecord(row),
      deduplicated: false,
    };
  });

  const createCredentialRequest = Effect.fn("SilanCredentials.createCredentialRequest")(
    (owner: SilanOwner, input: SilanCreateCredentialRequestInput) =>
      createCredentialRequestUnlocked(owner, input),
    gate.withPermit,
  );

  const reissueDeclinedRequest = Effect.fn("SilanCredentials.reissueDeclinedRequest")(function* (
    owner: SilanOwner,
    requestId: SilanCredentialRequestId,
    options: { readonly autoContinue?: boolean | undefined } = {},
  ): Effect.fn.Return<SilanCreateCredentialRequestResult, SilanCredentialError> {
    const existing = yield* readRequestRow(owner, requestId);
    if (!existing) return yield* fail("requestNotFound");
    if (existing.status !== "cancelled") return yield* fail("requestAlreadyResolved");
    if (existing.conversationId.length === 0 || existing.runId === null) {
      return yield* fail("invalidInput");
    }
    return yield* createCredentialRequestUnlocked(owner, {
      conversationId: SilanConversationId.make(existing.conversationId),
      runId: SilanRunId.make(existing.runId),
      spaceId: existing.spaceId === null ? null : SilanSpaceId.make(existing.spaceId),
      label: existing.label,
      reason: existing.reason,
      ...(existing.serviceKind === null
        ? {}
        : { serviceKind: existing.serviceKind as SilanCredentialServiceKind }),
      ...(existing.suggestedName === null ? {} : { suggestedName: existing.suggestedName }),
      ...(existing.suggestedEnvVar === null
        ? {}
        : { suggestedEnvVar: existing.suggestedEnvVar as SilanCredentialEnvVarName }),
      suggestedScope: existing.suggestedScope as SilanCredentialRequestScope,
      saveMode: existing.saveMode as SilanCredentialRequestSaveMode,
      ...(existing.url === null ? {} : { url: existing.url }),
      autoContinue: options.autoContinue ?? true,
    });
  }, gate.withPermit);

  const getCredentialRequest = Effect.fn("SilanCredentials.getCredentialRequest")(function* (
    owner: SilanOwner,
    requestId: SilanCredentialRequestId,
  ): Effect.fn.Return<SilanCredentialRequestRecord | undefined, SilanCredentialError> {
    const row = yield* readRequestRow(owner, requestId);
    return row ? toRequestRecord(row) : undefined;
  });

  const resolveCredentialRequest = Effect.fn("SilanCredentials.resolveCredentialRequest")(
    function* (
      owner: SilanOwner,
      input: SilanAnswerCredentialRequestInput,
      options: {
        readonly answerBotSecret?: (
          input: SilanSecretRequestAnswerInput,
        ) => Effect.Effect<void, SilanCredentialError>;
      } = {},
    ): Effect.fn.Return<SilanResolveCredentialRequestResult, SilanCredentialError> {
      const existing = yield* readRequestRow(owner, input.requestId);
      if (!existing) return yield* fail("requestNotFound");
      const origin = decodeRowOrigin(existing);
      const now = yield* nowIso();

      if (existing.status === "expired") {
        return {
          request: toRequestRecord(existing, origin),
          outcome: "expired",
          transitioned: false,
        };
      }
      if (existing.status !== "pending") {
        return yield* fail("requestAlreadyResolved");
      }
      if (existing.expiresAt !== null && existing.expiresAt <= now) {
        yield* sql`
        UPDATE silan_credential_requests
        SET status = 'expired', resolved_at = ${now}
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND request_id = ${existing.requestId}
          AND status = 'pending'
      `.pipe(Effect.mapError(() => fail("storageFailed")));
        const expiredRow = yield* readRequestRow(owner, input.requestId);
        if (!expiredRow) return yield* fail("storageFailed");
        yield* signalPurgeSweep();
        return {
          request: toRequestRecord(expiredRow, origin),
          outcome: "expired",
          transitioned: true,
        };
      }

      const requestSpaceId = existing.spaceId === null ? null : SilanSpaceId.make(existing.spaceId);
      const reply = input.reply;

      if (reply.action === "decline") {
        if (origin?.kind === "botThread") {
          if (!options.answerBotSecret) return yield* fail("secretUnavailable");
          yield* options.answerBotSecret({
            threadId: origin.threadId,
            turnItemId: origin.turnItemId,
            answer: { type: "decline" },
          });
        }
        yield* sql`
        UPDATE silan_credential_requests
        SET status = 'cancelled', resolved_at = ${now}
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND request_id = ${existing.requestId}
          AND status = 'pending'
      `.pipe(Effect.mapError(() => fail("storageFailed")));
        const updated = yield* readRequestRow(owner, input.requestId);
        if (!updated) return yield* fail("storageFailed");
        yield* signalPurgeSweep();
        return {
          request: toRequestRecord(updated, origin),
          outcome: "declined",
          transitioned: true,
        };
      }

      if (reply.action === "useExisting") {
        const credRow = yield* readRow(owner, reply.credentialId);
        if (!credRow) return yield* fail("notFound");
        if (credRow.revokedAt !== null) return yield* fail("revoked");
        yield* ensureNotExpiredOneTime(owner, credRow.credentialId, now);
        if (credRow.spaceId !== null) {
          if (requestSpaceId === null || credRow.spaceId !== requestSpaceId) {
            return yield* fail("invalidScope");
          }
          yield* ensureSpaceActiveForExecution(owner, SilanSpaceId.make(credRow.spaceId));
        }
        if (origin?.kind === "botThread") {
          if (!options.answerBotSecret) return yield* fail("secretUnavailable");
          const resolved = yield* resolveForExecution(owner, {
            credentialId: reply.credentialId,
            spaceId: requestSpaceId,
            target: "bot",
            actorKind: "bot",
            actorRef: origin.botId ? `bot:${origin.botId}` : `thread:${origin.threadId}`,
          });
          yield* options.answerBotSecret({
            threadId: origin.threadId,
            turnItemId: origin.turnItemId,
            answer: { type: "save", secret: resolved.value },
          });
        }
        yield* sql`
        UPDATE silan_credential_requests
        SET status = 'saved',
            credential_id = ${credRow.credentialId},
            resolved_at = ${now}
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND request_id = ${existing.requestId}
          AND status = 'pending'
      `.pipe(Effect.mapError(() => fail("storageFailed")));
        const updated = yield* readRequestRow(owner, input.requestId);
        if (!updated) return yield* fail("storageFailed");
        return {
          request: toRequestRecord(updated, origin),
          outcome: "answered",
          credential: rowToSummary(credRow),
          transitioned: true,
        };
      }

      // saveNew or externalRef
      const targetSpaceId = reply.scope === "space" ? requestSpaceId : null;
      if (reply.scope === "space" && targetSpaceId === null) {
        return yield* fail("invalidScope");
      }
      const saveMode: SilanCredentialRequestSaveMode =
        reply.saveMode ?? (existing.saveMode as SilanCredentialRequestSaveMode);
      const serviceKind: SilanCredentialServiceKind =
        reply.serviceKind ??
        (existing.serviceKind === null
          ? "generic"
          : (existing.serviceKind as SilanCredentialServiceKind));
      const envVarName =
        reply.envVarName !== undefined
          ? reply.envVarName
          : existing.suggestedEnvVar === null
            ? null
            : (existing.suggestedEnvVar as SilanCredentialEnvVarName);
      const source =
        reply.action === "saveNew"
          ? ({ kind: "local", value: reply.secret } as const)
          : ({
              kind: "external_ref",
              externalProviderId: reply.externalProviderId,
              externalReference: reply.externalReference,
            } as const);

      let createdCredential: SilanCredentialSummary | undefined;
      if (origin?.kind === "botThread") {
        if (!options.answerBotSecret) return yield* fail("secretUnavailable");
        if (saveMode === "vault") {
          yield* ensureSpaceAssignable(owner, targetSpaceId);
        }
        yield* options.answerBotSecret({
          threadId: origin.threadId,
          turnItemId: origin.turnItemId,
          answer:
            reply.action === "saveNew"
              ? { type: "save", secret: reply.secret }
              : {
                  type: "reference",
                  reference: {
                    provider: reply.externalProviderId,
                    reference: reply.externalReference,
                  },
                },
        });
        if (saveMode === "vault") {
          const created = yield* createUnlocked(owner, {
            name: reply.name,
            ...(reply.slug === undefined ? {} : { slug: reply.slug }),
            spaceId: targetSpaceId,
            serviceKind,
            envVarName,
            source,
            ...(reply.allowedTargets === undefined ? {} : { allowedTargets: reply.allowedTargets }),
            ...(reply.usagePolicy === undefined ? {} : { usagePolicy: reply.usagePolicy }),
          });
          createdCredential = created.credential;
        }
        yield* sql`
        UPDATE silan_credential_requests
        SET status = 'saved',
            credential_id = ${createdCredential?.id ?? null},
            save_mode = ${saveMode},
            resolved_at = ${now}
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND request_id = ${existing.requestId}
          AND status = 'pending'
      `.pipe(Effect.mapError(() => fail("storageFailed")));
      } else {
        const created = yield* createUnlocked(owner, {
          name: reply.name,
          ...(reply.slug === undefined ? {} : { slug: reply.slug }),
          spaceId: targetSpaceId,
          serviceKind,
          envVarName,
          source,
          ...(reply.allowedTargets === undefined ? {} : { allowedTargets: reply.allowedTargets }),
          ...(reply.usagePolicy === undefined ? {} : { usagePolicy: reply.usagePolicy }),
        });
        createdCredential = created.credential;
        const nextExpiresAt = saveMode === "oneTime" ? plusTtlIso(now) : null;
        yield* sql`
        UPDATE silan_credential_requests
        SET status = 'saved',
            credential_id = ${created.credential.id},
            save_mode = ${saveMode},
            expires_at = ${nextExpiresAt},
            resolved_at = ${now}
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND request_id = ${existing.requestId}
          AND status = 'pending'
      `.pipe(Effect.mapError(() => fail("storageFailed")));
      }

      const updated = yield* readRequestRow(owner, input.requestId);
      if (!updated) return yield* fail("storageFailed");
      if (updated.expiresAt !== null) {
        yield* signalPurgeSweep();
      }
      return {
        request: toRequestRecord(updated, origin),
        outcome: "answered",
        ...(createdCredential === undefined ? {} : { credential: createdCredential }),
        transitioned: true,
      };
    },
    gate.withPermit,
  );

  const listCredentialRequests = Effect.fn("SilanCredentials.listCredentialRequests")(function* (
    owner: SilanOwner,
    input: SilanListCredentialRequestsInput = {},
  ): Effect.fn.Return<ReadonlyArray<SilanCredentialRequestRecord>, SilanCredentialError> {
    const limit = Math.max(1, Math.min(input.limit ?? 100, 500));
    const convClause =
      input.conversationId === undefined
        ? sql`1 = 1`
        : sql`conversation_id = ${input.conversationId}`;
    const spaceClause =
      input.spaceId === undefined
        ? sql`1 = 1`
        : input.spaceId === null
          ? sql`space_id IS NULL`
          : sql`space_id = ${input.spaceId}`;
    const statusClause = input.status === undefined ? sql`1 = 1` : sql`status = ${input.status}`;
    const rows = yield* sql<CredentialRequestRow>`
      SELECT ${requestColumns}
      FROM silan_credential_requests
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND ${convClause}
        AND ${spaceClause}
        AND ${statusClause}
      ORDER BY created_at DESC, request_id DESC
      LIMIT ${limit}
    `.pipe(Effect.orDie);
    return rows.map((row) => toRequestRecord(row));
  });

  return {
    upsertBridgedSecretRequest,
    createCredentialRequest,
    reissueDeclinedRequest,
    getCredentialRequest,
    resolveCredentialRequest,
    listCredentialRequests,
    requestColumns,
    toRequestRecord,
  };
}
