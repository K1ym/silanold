import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import {
  CredentialRedaction,
  RuntimeCredentialLease,
  ServerSecretStore,
} from "../ports/HostPort.ts";

import { makeCredentialVault } from "./credentials/credentialVault.ts";
import { makeCredentialExecution } from "./credentials/credentialExecution.ts";
import { makeCredentialRequests } from "./credentials/credentialRequests.ts";
import { makeCredentialMaintenance } from "./credentials/credentialMaintenance.ts";
import { makeCredentialScrub } from "./credentials/credentialScrub.ts";

export { buildCredentialPreviewHint, credentialSecretKey } from "./credentials/shared.ts";
export type {
  SilanResolvedCredential,
  SilanResolveCredentialInput,
  SilanValidateCredentialBindingInput,
  SilanListCredentialAuditInput,
  SilanUpsertBridgedSecretRequestInput,
  SilanListCredentialRequestsInput,
  SilanCreateCredentialRequestInput,
  SilanCreateCredentialRequestResult,
  SilanResolveCredentialRequestResult,
  SilanPendingCredentialContinuation,
} from "./credentials/shared.ts";

export const { redactCredentialValues } = CredentialRedaction;
export type RedactableSecret = CredentialRedaction.RedactableSecret;
const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const secrets = yield* Effect.serviceOption(ServerSecretStore.ServerSecretStore);
  const resolver = yield* Effect.serviceOption(SecretResolver.SecretResolver);
  const runtimeLeases = yield* Effect.serviceOption(RuntimeCredentialLease.RuntimeCredentialLease);
  const gate = yield* Semaphore.make(1);
  const purgeWakeup = yield* Effect.acquireRelease(Queue.sliding<void>(1), Queue.shutdown);
  const signalPurgeSweep = () => Queue.offer(purgeWakeup, undefined).pipe(Effect.asVoid);
  const deps = {
    sql,
    random,
    secrets,
    resolver,
    runtimeLeases,
    gate,
    purgeWakeup,
    signalPurgeSweep,
  };
  const {
    readRow,
    selectCredentialsFrom,
    nextId,
    ensureScopeStateInTx,
    ensureSpaceAssignable,
    ensureSpaceActiveForExecution,
    insertAuditInTx,
    wipeSecretStorage,
    createUnlocked,
    ...vault
  } = makeCredentialVault(deps);
  const internals = {
    readRow,
    selectCredentialsFrom,
    nextId,
    ensureScopeStateInTx,
    ensureSpaceAssignable,
    ensureSpaceActiveForExecution,
    insertAuditInTx,
    wipeSecretStorage,
    createUnlocked,
  };
  const { ensureNotExpiredOneTime, ...execution } = makeCredentialExecution(deps, internals);
  const { requestColumns, toRequestRecord, ...requests } = makeCredentialRequests(deps, internals, {
    ensureNotExpiredOneTime,
    resolveForExecution: execution.resolveForExecution,
  });
  const maintenance = yield* makeCredentialMaintenance(deps, internals, {
    requestColumns,
    toRequestRecord,
  });
  const scrub = makeCredentialScrub(deps, { createUnlocked });
  return { ...vault, ...execution, ...requests, ...maintenance, ...scrub };
});

export class SilanCredentials extends Context.Service<
  SilanCredentials,
  Effect.Success<typeof make>
>()("t3/silan/foundation/SilanCredentials") {}

export const layer = Layer.effect(SilanCredentials, make);
