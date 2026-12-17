import type {
  SilanCredentialApprovalDisclosure,
  SilanCredentialBinding,
} from "@t3tools/contracts/silan/credentials";
import { type SilanPinnedNoteReference, type SilanSpaceId } from "@t3tools/contracts/silan/domain";
import {
  SilanWork,
  SilanWorkError,
  SilanWorkId,
  SilanWorkParameters,
  type SilanListWorkInput,
} from "@t3tools/contracts/silan/work";
import { DEFAULT_SILAN_DELEGATION_SETTINGS } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { RuntimeCredentialLease, ServerSettings } from "../../ports/HostPort.ts";
import * as SilanExecutionPort from "../port/SilanExecutionPort.ts";
import { listAvailableWorkExecutors } from "../workModelOptions.ts";
import { SILAN_LIGHT_WORK_INSTANCE_ID } from "../delegation/workAttemptModel.ts";
import type { SilanModelDriver } from "../../model/SilanModelDriver.ts";
import { SilanCredentials } from "../../foundation/SilanCredentials.ts";
import { SilanStore, type SilanOwner } from "../../foundation/SilanStore.ts";
import { SilanNotes } from "../../workspace/SilanNotes.ts";
import {
  decodeWork,
  encodeParameters,
  encoder,
  listLimit,
  type Authorize,
  type ConversationWorkScope,
  type WorkRow,
  fail,
  sqlError,
  visibleWork,
} from "./workPolicyModel.ts";

export function makeWorkPolicyRecords({
  store,
  sql,
  credentials,
  notes,
  hash,
  settingsService,
  execution,
  modelDriver,
}: {
  store: SilanStore["Service"];
  sql: SqlClient.SqlClient;
  credentials: SilanCredentials["Service"] | undefined;
  notes: SilanNotes["Service"];
  hash: Digest.Digest["Service"];
  settingsService: ServerSettings.ServerSettingsService["Service"] | undefined;
  execution: SilanExecutionPort.SilanExecutionPort["Service"] | undefined;
  modelDriver?: SilanModelDriver["Service"] | undefined;
}) {
  const validateWorkCredentialBindings = Effect.fn("SilanWorkPolicy.validateCredentialBindings")(
    function* (
      owner: SilanOwner,
      input: {
        readonly spaceId: SilanSpaceId | null;
        readonly workId: SilanWorkId;
        readonly workTitle: string;
        readonly botId: SilanWork["botId"];
        readonly bindings: ReadonlyArray<SilanCredentialBinding> | undefined;
      },
    ): Effect.fn.Return<
      ReadonlyArray<SilanCredentialApprovalDisclosure> | undefined,
      SilanWorkError
    > {
      if (input.bindings === undefined || input.bindings.length === 0) return undefined;
      if (!credentials) return yield* fail("credentialDenied");
      let botName: string | undefined;
      if (input.botId !== undefined) {
        const [botRow] = yield* sql<{ readonly name: string }>`
          SELECT name FROM silan_bots
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND bot_id = ${input.botId}
          LIMIT 1
        `.pipe(Effect.orElseSucceed(() => []));
        botName = botRow?.name;
      }
      const targetKind = input.botId !== undefined ? ("bot" as const) : ("work" as const);
      const targetId = input.botId !== undefined ? input.botId : input.workId;
      const targetLabel =
        input.botId !== undefined
          ? (botName ? `${botName} · ${input.workTitle}` : input.workTitle).slice(0, 256)
          : input.workTitle.slice(0, 256);
      const disclosures: Array<SilanCredentialApprovalDisclosure> = [];
      for (const binding of input.bindings) {
        if (!RuntimeCredentialLease.isAllowedRuntimeCredentialEnvVar(binding.envVar)) {
          return yield* fail("invalidScope");
        }
        const summary = yield* credentials
          .validateBinding(owner, {
            credentialId: binding.credentialId,
            spaceId: input.spaceId,
            target: "work",
          })
          .pipe(
            Effect.mapError((err) =>
              err.reason === "revoked" ? fail("credentialRevoked") : fail("credentialDenied"),
            ),
          );
        disclosures.push({
          credentialId: binding.credentialId,
          credentialName: summary.name,
          envVar: binding.envVar,
          targetKind,
          targetId,
          targetLabel,
        });
      }
      return disclosures;
    },
  );
  const exportPinnedNote = Effect.fn("SilanWorkPolicy.exportPinnedNote")(function* (
    owner: SilanOwner,
    reference: SilanPinnedNoteReference,
  ) {
    const result = yield* notes
      .exportMarkdown(Effect.succeed(owner), {
        objectId: reference.objectId,
        ...(reference.blockIds ? { blockIds: reference.blockIds } : {}),
        expectedRevision: reference.revision,
        limitBytes: 8192,
      })
      .pipe(Effect.mapError(() => fail("invalidInputs")));
    if (result.nextCursor) return yield* fail("invalidInputs");
    return {
      name: result.title,
      text: result.markdown,
      digest: yield* hash.digestHex(Digest.sha256, encoder.encode(result.markdown)),
    };
  });

  const hashParameters = Effect.fn("SilanWorkPolicy.hashParameters")(function* (
    parameters: SilanWorkParameters,
  ) {
    const encoded = yield* encodeParameters(parameters).pipe(
      Effect.mapError(() => fail("parametersChanged")),
    );
    return yield* hash.digestHex(Digest.sha256, encoder.encode(encoded));
  });

  const delegationSettings = () =>
    settingsService
      ? settingsService.getSettings.pipe(
          Effect.map(({ silanDelegation }) => silanDelegation),
          Effect.mapError(() => fail("failed")),
        )
      : Effect.succeed(DEFAULT_SILAN_DELEGATION_SETTINGS);

  /** Enabled provider instances; `undefined` when the registry cannot answer. */
  const enabledExecutors = Effect.fn("enabledExecutors")(function* () {
    if (!execution) return undefined;
    const ids = yield* execution.listProviderAdapterIds();
    if (ids === undefined) return undefined;
    // A configured Silan model counts as an enabled executor: Work runs on
    // it through the light runner without any coding CLI installed.
    const binding =
      modelDriver === undefined
        ? Option.none<Effect.Success<SilanModelDriver["Service"]["binding"]>>()
        : yield* modelDriver.binding.pipe(Effect.option);
    return [
      ...ids,
      ...(Option.isSome(binding) ? [SILAN_LIGHT_WORK_INSTANCE_ID] : []),
    ] as ReadonlyArray<string>;
  });

  const listAvailableExecutors = Effect.fn("SilanWorkPolicy.listAvailableExecutors")(function* () {
    const settings = yield* delegationSettings().pipe(
      Effect.orElseSucceed(() => DEFAULT_SILAN_DELEGATION_SETTINGS),
    );
    return yield* listAvailableWorkExecutors(execution, settings);
  });

  const activeDelegations = Effect.fn("SilanWorkPolicy.activeDelegations")(function* (
    owner: SilanOwner,
    excludeWorkId?: SilanWorkId,
  ) {
    const [row] = yield* sql<{ readonly active: number }>`
      SELECT COUNT(DISTINCT w.id) AS active
      FROM silan_work_delegations d JOIN silan_work w ON w.id = d.work_id
      WHERE w.environment_id = ${owner.environmentId}
        AND d.status IN ('starting', 'running')
        ${excludeWorkId === undefined ? sql`` : sql`AND w.id != ${excludeWorkId}`}
    `;
    return row?.active ?? 0;
  });

  /** Create the approved work directory and pin inputs, exactly like a user approval. */
  const readOwned = Effect.fn("SilanWorkPolicy.readOwned")(function* (
    owner: SilanOwner,
    id: SilanWorkId,
  ) {
    const [row] = yield* sql<WorkRow>`
      SELECT work_json AS json, source_run_id AS sourceRunId,
        approved_parameter_hash AS approvedHash, sandbox_identity AS sandboxIdentity,
        budget_used AS budgetUsed
      FROM silan_work
      WHERE id = ${id} AND environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope} AND principal_id = ${owner.principalId}
    `;
    if (!row) return yield* fail("notFound");
    return { ...row, work: decodeWork(row.json) };
  });

  const list = Effect.fn("SilanWorkPolicy.list")(
    function* (
      authorize: Authorize,
      { conversationId, spaceId, statuses, limit }: SilanListWorkInput,
    ) {
      const owner = yield* authorize;
      if (conversationId !== undefined) {
        yield* store.readConversation(owner, conversationId);
      }
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      const effectiveStatus = sql`
        CASE
          WHEN status IN ('proposed', 'approved') AND expires_at_ms <= ${now} THEN 'expired'
          ELSE status
        END
      `;
      const spaceFilter =
        spaceId === undefined
          ? sql``
          : spaceId === null
            ? sql`AND space_id IS NULL`
            : sql`AND space_id = ${spaceId}`;
      const statusFilter =
        statuses === undefined || statuses.length === 0
          ? sql``
          : sql`AND (${effectiveStatus}) IN ${sql.in(statuses)}`;
      const [countRow] = yield* sql<{ readonly totalCount: number }>`
        SELECT COUNT(*) AS totalCount FROM silan_work
        WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
          AND principal_id = ${owner.principalId}
          ${conversationId === undefined ? sql`` : sql`AND conversation_id = ${conversationId}`}
          ${spaceFilter}
          ${statusFilter}
      `;
      const rows = yield* sql<{ readonly json: string }>`
        SELECT work_json AS json FROM silan_work
        WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
          AND principal_id = ${owner.principalId}
          ${conversationId === undefined ? sql`` : sql`AND conversation_id = ${conversationId}`}
          ${spaceFilter}
          ${statusFilter}
        ORDER BY (status IN ('proposed', 'approved') AND expires_at_ms > ${now}) DESC, rowid DESC
        LIMIT ${limit ?? listLimit}
      `;
      const totalCount = countRow?.totalCount ?? rows.length;
      return {
        works: rows.map(({ json }) => visibleWork(decodeWork(json), now)),
        hasMore: totalCount > rows.length,
        totalCount,
      };
    },
    Effect.catchTags({ SqlError: sqlError }),
  );

  const get = Effect.fn("SilanWorkPolicy.get")(
    function* (
      authorize: Authorize,
      input: ConversationWorkScope & { readonly workId: SilanWorkId },
    ) {
      const owner = yield* authorize;
      const row = yield* readOwned(owner, input.workId);
      if (row.work.conversationId !== input.conversationId) return yield* fail("notFound");
      return { ...row, work: visibleWork(row.work, DateTime.toEpochMillis(yield* DateTime.now)) };
    },
    Effect.catchTags({ SqlError: sqlError }),
  );

  const readApproval = Effect.fn("SilanWorkPolicy.readApproval")(function* (
    owner: SilanOwner,
    workId: SilanWorkId,
    options?: {
      readonly allowExpired?: boolean;
      readonly allowCompleted?: boolean;
    },
  ) {
    const row = yield* readOwned(owner, workId);
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const { work } = row;
    const status = options?.allowExpired ? work.status : visibleWork(work, now).status;
    if (status === "expired") return yield* fail("expired");
    if (
      (status !== "approved" && !(options?.allowCompleted && status === "completed")) ||
      !row.approvedHash ||
      !row.sandboxIdentity
    ) {
      return yield* fail("notApproved");
    }
    const conversation = yield* store.readConversation(owner, work.conversationId);
    if (conversation.lifecycle !== "active") return yield* fail("denied");
    return { ...row, approvedHash: row.approvedHash, now };
  });

  return {
    validateWorkCredentialBindings,
    exportPinnedNote,
    hashParameters,
    delegationSettings,
    enabledExecutors,
    listAvailableExecutors,
    activeDelegations,
    readOwned,
    readApproval,
    list,
    get,
  };
}
