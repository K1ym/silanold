import {
  publishWorkLifecycle,
  type SilanWorkCoordinatorTransition,
} from "../policy/workLifecycle.ts";
import { type ThreadId } from "@t3tools/contracts";
import { SILAN_MATERIAL_MAX_BYTES } from "@t3tools/contracts/silan/protocol";
import {
  SilanWork,
  SilanWorkDelegation,
  SilanWorkError,
  type SilanListWorkInput,
  type SilanWorkEvent,
  type SilanWorkId,
  type SilanWorkProgress,
} from "@t3tools/contracts/silan/work";
import {
  DEFAULT_SILAN_DELEGATION_SETTINGS,
  type SilanDelegationSettings,
} from "@t3tools/contracts/settings";
import { type SilanConversationId } from "@t3tools/contracts/silan/domain";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerSettings } from "../../ports/HostPort.ts";
import * as SilanExecutionPort from "../port/SilanExecutionPort.ts";
import { SilanCredentials, type RedactableSecret } from "../../foundation/SilanCredentials.ts";
import { SilanStore, type SilanOwner } from "../../foundation/SilanStore.ts";
import { SilanWorkPolicy } from "../SilanWorkPolicy.ts";
import {
  type Authorize,
  type Notify,
  type AttemptRow,
  encode,
  decode,
  fail,
  failed,
  active,
  transition,
} from "./workAttemptModel.ts";

export function makeWorkAttemptStore({
  store,
  policy,
  execution,
  sql,
  fs,
  path,
  sha,
  settingsService,
  credentials,
}: {
  store: SilanStore["Service"];
  policy: SilanWorkPolicy["Service"];
  execution: SilanExecutionPort.SilanExecutionPort["Service"];
  sql: SqlClient.SqlClient;
  fs: FileSystem.FileSystem;
  path: Path.Path;
  sha: Digest.Digest["Service"];
  settingsService: ServerSettings.ServerSettingsService["Service"] | undefined;
  credentials: SilanCredentials["Service"] | undefined;
}) {
  const releaseThreadLease = (threadId: ThreadId) =>
    execution.releaseRuntimeCredentials
      ? execution.releaseRuntimeCredentials(threadId).pipe(Effect.ignore)
      : Effect.void;

  const loadRedactionSecrets = Effect.fnUntraced(function* (
    owner: SilanOwner,
    work: SilanWork,
    threadId: ThreadId,
  ): Effect.fn.Return<ReadonlyArray<RedactableSecret>> {
    const activeSecrets = execution.getRuntimeCredentialSecrets
      ? yield* execution.getRuntimeCredentialSecrets(threadId).pipe(Effect.orElseSucceed(() => []))
      : [];
    const boundIds = work.credentialBindings?.map((binding) => binding.credentialId) ?? [];
    const storedSecrets =
      boundIds.length > 0 && credentials !== undefined
        ? yield* credentials
            .readSecretsForRedaction(owner, boundIds)
            .pipe(Effect.orElseSucceed(() => []))
        : [];
    if (activeSecrets.length === 0) return storedSecrets;
    if (storedSecrets.length === 0) return activeSecrets;
    const seen = new Set(activeSecrets.map((s) => s.value));
    return [...activeSecrets, ...storedSecrets.filter((s) => !seen.has(s.value))];
  });

  const delegationSettings = (): Effect.Effect<SilanDelegationSettings, SilanWorkError> =>
    settingsService
      ? settingsService.getSettings.pipe(
          Effect.map(({ silanDelegation }) => silanDelegation),
          Effect.mapError(() => fail("failed")),
        )
      : Effect.succeed(DEFAULT_SILAN_DELEGATION_SETTINGS);

  const latest = Effect.fn("SilanDelegationService.latest")(function* (workId: SilanWorkId) {
    const [row] = yield* sql<AttemptRow>`
      SELECT delegation_json AS json, claim_id AS claimId, directory,
        provider_sequence AS providerSequence, start_command_id AS startCommandId,
        stop_command_id AS stopCommandId, stop_pending AS stopPending,
        json_type(delegation_json, '$.pendingMergeIntent') = 'object' AS pendingMerge,
        COALESCE(json_extract(delegation_json, '$.steerMessages'), '[]') AS steerMessagesJson
      FROM silan_work_delegations WHERE work_id = ${workId} ORDER BY attempt DESC LIMIT 1
    `;
    return row && { ...row, delegation: decode(row.json) };
  });

  const save = Effect.fn("SilanDelegationService.save")(function* (
    workId: SilanWorkId,
    delegation: SilanWorkDelegation,
    sequence: number,
  ) {
    yield* sql`
      UPDATE silan_work_delegations
      SET delegation_json = json_set(
        ${encode(delegation)},
        '$.pendingMergeIntent', json_extract(delegation_json, '$.pendingMergeIntent'),
        '$.steerMessages', json_extract(delegation_json, '$.steerMessages'),
        '$.validationJobs', COALESCE(json_extract(delegation_json, '$.validationJobs'), json('{}'))
      ), provider_sequence = ${sequence}, status = ${delegation.status}
      WHERE work_id = ${workId} AND attempt = ${delegation.attempt}
    `;
  });

  const list = Effect.fn("SilanDelegationService.list")(
    function* (authorize: Authorize, input: SilanListWorkInput) {
      const { works, hasMore, totalCount } = yield* policy.list(authorize, input);
      const pagination = {
        ...(hasMore !== undefined ? { hasMore } : {}),
        ...(totalCount !== undefined ? { totalCount } : {}),
      };
      if (works.length === 0) return { works, ...pagination };
      const rows = yield* sql<{ readonly workId: SilanWorkId; readonly json: string }>`
        SELECT d.work_id AS workId, d.delegation_json AS json
        FROM silan_work_delegations d
        WHERE ${sql.in(
          "d.work_id",
          works.map(({ id }) => id),
        )}
          AND d.attempt = (SELECT MAX(attempt) FROM silan_work_delegations WHERE work_id = d.work_id)
      `;
      const byWork = new Map(rows.map(({ workId, json }) => [workId, decode(json)]));
      return {
        works: works.map((work) => {
          const delegation = byWork.get(work.id);
          return delegation ? { ...work, delegation } : work;
        }),
        ...pagination,
      };
    },
    Effect.catchTags({ SqlError: failed }),
  );

  const check = Effect.fn("SilanDelegationService.check")(
    function* (
      authorize: Authorize,
      input: { readonly conversationId: SilanConversationId; readonly workId: SilanWorkId },
    ) {
      const { work } = yield* policy.get(authorize, input);
      const row = yield* latest(work.id);
      return row ? { ...work, delegation: row.delegation } : work;
    },
    Effect.catchTags({ SqlError: failed }),
  );

  const verifyInputs = Effect.fn("SilanDelegationService.verifyInputs")(
    function* (work: SilanWork) {
      for (const input of work.inputs) {
        const file = path.join(work.resource.directory, input.file);
        const info = yield* fs.lstat(file);
        if (
          info.type !== "File" ||
          info.size > BigInt(SILAN_MATERIAL_MAX_BYTES) ||
          (yield* fs.realPath(file)) !== file ||
          (yield* sha.digestHex(Digest.sha256, yield* fs.readFile(file))) !== input.digest
        )
          return yield* fail("invalidInputs");
      }
    },
    Effect.catchTags({ PlatformError: () => Effect.fail(fail("invalidInputs")) }),
  );

  const update = Effect.fn("SilanDelegationService.update")(function* (
    owner: SilanOwner,
    workId: SilanWorkId,
    attempt: NonNullable<Effect.Success<ReturnType<typeof latest>>>,
    event: SilanWorkEvent,
    providerSequence: number,
    notify: Notify,
  ) {
    const changed = yield* policy.withClaim(
      Effect.succeed(owner),
      workId,
      attempt.claimId,
      Effect.fn("SilanDelegationService.updateClaim")(function* (work, now) {
        const row = yield* latest(workId);
        if (
          !row ||
          row.claimId !== attempt.claimId ||
          !active(row.delegation.status) ||
          (providerSequence > 0 && row.providerSequence >= providerSequence)
        )
          return;
        const delegation = transition(row.delegation, event);
        yield* save(work.id, delegation, Math.max(providerSequence, row.providerSequence));
        if (!active(delegation.status)) yield* policy.releaseClaim(work.id, row.claimId);
        const sequence = yield* store.nextScopeEventSequence(owner, DateTime.formatIso(now));
        const kind: SilanWorkCoordinatorTransition["kind"] | undefined =
          event.type === "failed"
            ? "failed"
            : event.type === "clarification"
              ? event.requestId === undefined
                ? "credentialBlocked"
                : "blocked"
              : event.type === "running" && row.delegation.status === "clarification"
                ? "unblocked"
                : event.type === "cancelled" || event.type === "needsVerification"
                  ? "terminal"
                  : undefined;
        const changed = { work: { ...work, delegation }, sequence };
        if (kind) yield* publishWorkLifecycle({ ...changed, kind });
        return changed;
      }),
    );
    if (changed) {
      yield* notify(changed.work, changed.sequence);
    }
  });

  // Progress rides the same claim + transaction as `update`, so a stale row can
  // never overwrite a status change: the re-read inside the transaction drops
  // the write once the delegation is no longer active.
  const publishSnapshot = Effect.fn("SilanDelegationService.publishSnapshot")(function* (
    owner: SilanOwner,
    work: SilanWork,
    claimId: string,
    change: (progress: SilanWorkProgress) => SilanWorkProgress | undefined,
    notify: Notify,
  ) {
    const updated = yield* sql.withTransaction(
      Effect.gen(function* () {
        const row = yield* latest(work.id);
        if (!row || row.claimId !== claimId || !active(row.delegation.status)) return;
        const previous = row.delegation.progress ?? { revision: 0, files: [] };
        const next = change(previous);
        if (next === undefined) return;
        const { delegation } = row;
        const progress = { ...next, revision: previous.revision + 1 };
        const at = DateTime.formatIso(yield* DateTime.now);
        const sequence = yield* store.nextScopeEventSequence(owner, at);
        const updatedDelegation = { ...delegation, progress };
        yield* save(work.id, updatedDelegation, row.providerSequence);
        return { work: { ...work, delegation: updatedDelegation }, sequence };
      }),
    );
    if (updated) yield* notify(updated.work, updated.sequence);
  });

  return {
    publishSnapshot,
    releaseThreadLease,
    loadRedactionSecrets,
    delegationSettings,
    latest,
    save,
    list,
    check,
    verifyInputs,
    update,
  };
}
