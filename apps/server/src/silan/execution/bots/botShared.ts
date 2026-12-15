import {
  CommandId,
  type EnvironmentId,
  type Project,
  type ProjectId,
  type ProviderInstanceId,
  type RunId,
  type RuntimeRequestId,
  type ThreadId,
} from "@t3tools/contracts";
import {
  SilanBot,
  type SilanBotCategory,
  type SilanBotCategoryId,
  SilanBotDecision,
  SilanBotError,
  SilanBotGroup,
  type SilanBotId,
  type SilanBotMembershipPatch,
  SilanBotProjectMembership,
  type SilanBotProposalDraft,
  SilanBotSpaceMembership,
  type SilanBotSpaceMembershipPatch,
  SilanBotThreadAssignment,
  type SilanCodingProviderSetupCard,
  type SilanCreateBotFromTemplateResult,
  SilanMutateBotResult,
} from "@t3tools/contracts/silan/bots";
import {
  type SilanConversationId,
  SilanRevision,
  type SilanScopeId,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanAccessDeniedError, SilanStreamEvent } from "@t3tools/contracts/silan/protocol";
import { SilanWork, type SilanWorkId } from "@t3tools/contracts/silan/work";
import type * as KeyedLock from "@t3tools/shared/KeyedLock";
import type * as Digest from "effect/crypto/Digest";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type * as SqlClient from "effect/sql/SqlClient";

import type { ServerConfig } from "../../../config.ts";
import type { ServerSettingsService } from "../../../serverSettings.ts";
import type { SilanCredentials } from "../../foundation/SilanCredentials.ts";
import type { SilanSpaces } from "../../foundation/SilanSpaces.ts";
import type { SilanOwner, SilanStore } from "../../foundation/SilanStore.ts";
import type { SilanMemoryStore } from "../../memory/SilanMemoryStore.ts";
import type { SilanModelDriver } from "../../model/SilanModelDriver.ts";
import type { SilanNotes } from "../../workspace/SilanNotes.ts";
import {
  deriveBotLiveActivity,
  evaluateRunBrake,
  normalizeMembershipPatch,
  type TrackedBotThreadState,
} from "../SilanBotGovernance.ts";
import type { SilanWorkerScheduler } from "../SilanWorkerScheduler.ts";
import type * as SilanExecutionPort from "../port/SilanExecutionPort.ts";

export type Authorize = Effect.Effect<SilanOwner, SilanAccessDeniedError>;
export type SilanBotPublishEvent = Extract<
  SilanStreamEvent,
  {
    readonly type:
      | "botsChanged"
      | "botActivityChanged"
      | "conversationUpdated"
      | "credentialRequestUpdated"
      | "notesChanged";
  }
>;
export type PublishBotEvent = (event: SilanBotPublishEvent) => Effect.Effect<void>;

export type SilanProposeFromRunResult =
  | {
      readonly kind: "proposed";
      readonly result: SilanMutateBotResult;
      readonly draft: SilanBotProposalDraft;
    }
  | {
      readonly kind: "needsCodingProvider";
      readonly card: SilanCodingProviderSetupCard;
    };

export type SilanCreateFromTemplateRunResult =
  | {
      readonly kind: "created";
      readonly result: SilanCreateBotFromTemplateResult;
    }
  | {
      readonly kind: "needsCodingProvider";
      readonly card: SilanCodingProviderSetupCard;
    };

export type ThreadStatus = TrackedBotThreadState["status"];

export type StoredThreadRow = {
  readonly threadId: ThreadId;
  readonly botId: SilanBotId;
  readonly projectId: ProjectId;
  readonly workId: SilanWorkId | null;
  readonly status: ThreadStatus;
  readonly providerSequence: number;
  readonly runId: RunId | null;
  readonly json: string;
};

export type StoredRunnerOverrideRow = {
  readonly scopeKind: "conversation" | "group";
  readonly scopeId: string;
  readonly botId: SilanBotId;
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly updatedAt: string;
};

export interface SilanBotDeps {
  readonly store: SilanStore["Service"];
  readonly notes: SilanNotes["Service"];
  readonly sql: SqlClient.SqlClient;
  readonly scope: Scope.Scope;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly digest: Digest.Digest["Service"];
  readonly scheduler: SilanWorkerScheduler["Service"];
  readonly lock: KeyedLock.KeyedLock<string>;
  readonly execution: SilanExecutionPort.SilanExecutionPort["Service"] | undefined;
  readonly spaces: SilanSpaces["Service"] | undefined;
  readonly credentials: SilanCredentials["Service"] | undefined;
  readonly unifiedMemory: SilanMemoryStore["Service"] | undefined;
  readonly modelDriver: SilanModelDriver["Service"] | undefined;
  readonly settingsService: ServerSettingsService["Service"] | undefined;
  readonly config: ServerConfig["Service"] | undefined;
  readonly fs: FileSystem.FileSystem | undefined;
  readonly path: Path.Path | undefined;
  readonly followingThreads: Set<string>;
  readonly encoder: InstanceType<typeof TextEncoder>;
}

const TEMPORARY_BOT_RETENTION_MS = 24 * 60 * 60 * 1_000;
export const GROUP_DISCUSSION_PROJECT_TITLE = "Silan Group Discussions";

const botJson = Schema.fromJsonString(SilanBot);
const encodeBot = Schema.encodeSync(botJson);
export const decodeBot = Schema.decodeSync(botJson);

const membershipJson = Schema.fromJsonString(SilanBotProjectMembership);
const encodeMembership = Schema.encodeSync(membershipJson);
export const decodeMembership = Schema.decodeSync(membershipJson);

const spaceMembershipJson = Schema.fromJsonString(SilanBotSpaceMembership);
const encodeSpaceMembership = Schema.encodeSync(spaceMembershipJson);
export const decodeSpaceMembership = Schema.decodeSync(spaceMembershipJson);

const groupJson = Schema.fromJsonString(SilanBotGroup);
export const encodeGroup = Schema.encodeSync(groupJson);
export const decodeGroup = Schema.decodeSync(groupJson);

const assignmentJson = Schema.fromJsonString(SilanBotThreadAssignment);
export const encodeAssignment = Schema.encodeSync(assignmentJson);
export const decodeAssignment = Schema.decodeSync(assignmentJson);

const decisionJson = Schema.fromJsonString(SilanBotDecision);
const encodeDecision = Schema.encodeSync(decisionJson);
export const decodeDecision = Schema.decodeSync(decisionJson);

const workJson = Schema.fromJsonString(SilanWork);
export const decodeWork = Schema.decodeSync(workJson);

export const mutateBotReceiptCodec = Schema.fromJsonString(SilanMutateBotResult);

export const fail = (reason: SilanBotError["reason"]) => new SilanBotError({ reason });
export const sqlFailed = () => Effect.fail(fail("failed"));
export const nextRevision = (current: number) => SilanRevision.make(current + 1);

export const isLiveThreadStatus = (status: ThreadStatus): boolean =>
  status === "starting" || status === "running" || status === "needsYou";

export function makeBotSharedCore(deps: SilanBotDeps) {
  const { sql, store, execution } = deps;

  const ensureScopeState = Effect.fn("SilanBotService.ensureScopeState")(function* (
    owner: SilanOwner,
    now: string,
  ) {
    yield* sql`
      INSERT INTO silan_scope_states (
        environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
      ) VALUES (
        ${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId}, 0, 0, ${now}, ${now}
      )
      ON CONFLICT (environment_id, owner_scope) DO NOTHING
    `;
  });

  const readBotRow = Effect.fn("SilanBotService.readBotRow")(function* (
    owner: SilanOwner,
    botId: SilanBotId,
  ) {
    const [row] = yield* sql<{
      readonly json: string;
      readonly consecutiveFailures: number;
    }>`
      SELECT bot_json AS json, consecutive_failures AS consecutiveFailures
      FROM silan_bots
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND bot_id = ${botId}
    `;
    return row
      ? { bot: decodeBot(row.json), consecutiveFailures: row.consecutiveFailures }
      : undefined;
  });

  const writeBotRow = Effect.fn("SilanBotService.writeBotRow")(function* (
    bot: SilanBot,
    consecutiveFailures = 0,
  ) {
    const leaveAtMs = bot.leaveAt === null ? null : Date.parse(bot.leaveAt);
    yield* sql`
      INSERT INTO silan_bots (
        environment_id, owner_scope, bot_id, revision, lifecycle, tenancy, space_id, category_id,
        direct_conversation_id, leave_at_ms, sort_order, consecutive_failures, bot_json, created_at, updated_at
      ) VALUES (
        ${bot.environmentId}, ${bot.ownerScope}, ${bot.id}, ${bot.revision}, ${bot.lifecycle},
        ${bot.tenancy}, ${bot.spaceId ?? null}, ${bot.categoryId}, ${bot.directConversationId ?? null},
        ${leaveAtMs}, ${bot.sortOrder}, ${consecutiveFailures},
        ${encodeBot(bot)}, ${bot.createdAt}, ${bot.updatedAt}
      )
      ON CONFLICT (environment_id, owner_scope, bot_id) DO UPDATE SET
        revision = excluded.revision,
        lifecycle = excluded.lifecycle,
        tenancy = excluded.tenancy,
        space_id = excluded.space_id,
        category_id = excluded.category_id,
        direct_conversation_id = excluded.direct_conversation_id,
        leave_at_ms = excluded.leave_at_ms,
        sort_order = excluded.sort_order,
        consecutive_failures = excluded.consecutive_failures,
        bot_json = excluded.bot_json,
        updated_at = excluded.updated_at
    `;
  });

  const readBotsMap = Effect.fn("SilanBotService.readBotsMap")(function* (owner: SilanOwner) {
    const rows = yield* sql<{ readonly json: string }>`
      SELECT bot_json AS json FROM silan_bots
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
    `;
    const bots = rows.map(({ json }) => decodeBot(json));
    return new Map(bots.map((bot) => [bot.id, bot]));
  });

  const readMembershipsForBot = Effect.fn("SilanBotService.readMembershipsForBot")(function* (
    owner: SilanOwner,
    botId: SilanBotId,
  ) {
    const rows = yield* sql<{ readonly json: string }>`
      SELECT membership_json AS json FROM silan_bot_project_memberships
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND bot_id = ${botId}
      ORDER BY project_id ASC
    `;
    return rows.map(({ json }) => decodeMembership(json));
  });

  const readMembership = Effect.fn("SilanBotService.readMembership")(function* (
    owner: SilanOwner,
    projectId: ProjectId,
    botId: SilanBotId,
  ) {
    const [row] = yield* sql<{ readonly json: string }>`
      SELECT membership_json AS json FROM silan_bot_project_memberships
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND project_id = ${projectId}
        AND bot_id = ${botId}
    `;
    return row ? decodeMembership(row.json) : undefined;
  });

  const upsertMembershipRow = Effect.fn("SilanBotService.upsertMembershipRow")(function* (
    owner: SilanOwner,
    projectId: ProjectId,
    botId: SilanBotId,
    patch: Omit<SilanBotMembershipPatch, "projectId">,
    grantedBy: "user" | "silan",
    now: string,
  ) {
    const existing = yield* readMembership(owner, projectId, botId);
    const normalized = normalizeMembershipPatch(patch);
    const membership: SilanBotProjectMembership = {
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      projectId,
      botId,
      revision: existing ? nextRevision(existing.revision) : SilanRevision.make(1),
      ...normalized,
      grantedBy,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    yield* sql`
      INSERT INTO silan_bot_project_memberships (
        environment_id, owner_scope, project_id, bot_id, revision, role, access,
        who_can_assign, max_helpers, membership_json, created_at, updated_at
      ) VALUES (
        ${owner.environmentId}, ${owner.ownerScope}, ${projectId}, ${botId},
        ${membership.revision}, ${membership.role}, ${membership.access},
        ${membership.whoCanAssign}, ${membership.maxHelpers}, ${encodeMembership(membership)},
        ${membership.createdAt}, ${membership.updatedAt}
      )
      ON CONFLICT (environment_id, owner_scope, project_id, bot_id) DO UPDATE SET
        revision = excluded.revision,
        role = excluded.role,
        access = excluded.access,
        who_can_assign = excluded.who_can_assign,
        max_helpers = excluded.max_helpers,
        membership_json = excluded.membership_json,
        updated_at = excluded.updated_at
    `;
    return membership;
  });

  const requireSpaceExists = Effect.fn("SilanBotService.requireSpaceExists")(function* (
    owner: SilanOwner,
    spaceId: SilanSpaceId,
  ) {
    const [row] = yield* sql<{ readonly title: string }>`
      SELECT title FROM silan_spaces
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND space_id = ${spaceId}
        AND status <> 'candidate'
      LIMIT 1
    `;
    if (!row) return yield* fail("spaceNotFound");
    return row;
  });

  const readSpaceMembershipsForBot = Effect.fn("SilanBotService.readSpaceMembershipsForBot")(
    function* (owner: SilanOwner, botId: SilanBotId) {
      const rows = yield* sql<{ readonly json: string }>`
        SELECT membership_json AS json FROM silan_space_bot_memberships
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND bot_id = ${botId}
        ORDER BY space_id ASC
      `;
      return rows.map(({ json }) => decodeSpaceMembership(json));
    },
  );

  const readSpaceMembership = Effect.fn("SilanBotService.readSpaceMembership")(function* (
    owner: SilanOwner,
    spaceId: SilanSpaceId,
    botId: SilanBotId,
  ) {
    const [row] = yield* sql<{ readonly json: string }>`
      SELECT membership_json AS json FROM silan_space_bot_memberships
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND space_id = ${spaceId}
        AND bot_id = ${botId}
    `;
    return row ? decodeSpaceMembership(row.json) : undefined;
  });

  const upsertSpaceMembershipRow = Effect.fn("SilanBotService.upsertSpaceMembershipRow")(function* (
    owner: SilanOwner,
    spaceId: SilanSpaceId,
    botId: SilanBotId,
    patch: Omit<SilanBotSpaceMembershipPatch, "spaceId">,
    grantedBy: "user" | "silan",
    now: string,
  ) {
    const existing = yield* readSpaceMembership(owner, spaceId, botId);
    const normalized = normalizeMembershipPatch({
      ...patch,
      ...(patch.whoCanAssign === undefined && patch.role !== "lead"
        ? { whoCanAssign: "spaceLead" as const }
        : {}),
    });
    const membership: SilanBotSpaceMembership = {
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      spaceId,
      botId,
      revision: existing ? nextRevision(existing.revision) : SilanRevision.make(1),
      ...normalized,
      grantedBy,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    yield* sql`
      INSERT INTO silan_space_bot_memberships (
        environment_id, owner_scope, space_id, bot_id, revision, role,
        membership_json, created_at, updated_at
      ) VALUES (
        ${owner.environmentId}, ${owner.ownerScope}, ${spaceId}, ${botId},
        ${membership.revision}, ${membership.role}, ${encodeSpaceMembership(membership)},
        ${membership.createdAt}, ${membership.updatedAt}
      )
      ON CONFLICT (environment_id, owner_scope, space_id, bot_id) DO UPDATE SET
        revision = excluded.revision,
        role = excluded.role,
        membership_json = excluded.membership_json,
        updated_at = excluded.updated_at
    `;
    return membership;
  });

  const readCategories = Effect.fn("SilanBotService.readCategories")(function* (owner: SilanOwner) {
    const rows = yield* sql<{
      readonly id: SilanBotCategoryId;
      readonly revision: SilanRevision;
      readonly name: string;
      readonly sortOrder: number;
      readonly collapsed: number;
      readonly createdAt: string;
      readonly updatedAt: string;
    }>`
      SELECT category_id AS id, revision, name, sort_order AS sortOrder, collapsed,
        created_at AS createdAt, updated_at AS updatedAt
      FROM silan_bot_categories
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
      ORDER BY sort_order ASC, created_at ASC, category_id ASC
    `;
    return rows.map((row): SilanBotCategory => ({
      id: row.id,
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      revision: row.revision,
      name: row.name,
      sortOrder: row.sortOrder,
      collapsed: row.collapsed === 1,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }));
  });

  const readProjectTitles = Effect.fn("SilanBotService.readProjectTitles")(function* () {
    if (!execution?.available.projects) return new Map<ProjectId, string>();
    const list = yield* execution
      .listProjects()
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Project>));
    return new Map(list.map((project) => [project.id, project.title]));
  });

  const readActiveWorks = Effect.fn("SilanBotService.readActiveWorks")(function* (
    owner: SilanOwner,
    nowMs: number,
  ) {
    const rows = yield* sql<{ readonly id: SilanWorkId; readonly json: string }>`
      SELECT id, work_json AS json FROM silan_work
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND status IN ('proposed', 'approved')
        AND expires_at_ms > ${nowMs}
      ORDER BY rowid DESC LIMIT 64
    `;
    if (rows.length === 0) return [] as ReadonlyArray<SilanWork>;
    const delegations = yield* sql<{ readonly workId: SilanWorkId; readonly json: string }>`
      SELECT d.work_id AS workId, d.delegation_json AS json
      FROM silan_work_delegations d
      WHERE ${sql.in(
        "d.work_id",
        rows.map(({ id }) => id),
      )}
        AND d.attempt = (SELECT MAX(attempt) FROM silan_work_delegations WHERE work_id = d.work_id)
    `;
    const byWork = new Map(
      delegations.map(({ workId, json }) => [
        workId,
        JSON.parse(json) as NonNullable<SilanWork["delegation"]>,
      ]),
    );
    return rows.map(({ id, json }) => {
      const work = decodeWork(json);
      const delegation = byWork.get(id);
      return delegation ? { ...work, delegation } : work;
    });
  });

  const computeSingleBotActivity = Effect.fn("SilanBotService.computeSingleBotActivity")(function* (
    owner: SilanOwner,
    bot: SilanBot,
  ) {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const [threadRows, decisionRows, works, projectTitles] = yield* Effect.all([
      sql<{ readonly status: ThreadStatus; readonly json: string }>`
        SELECT status, assignment_json AS json FROM silan_bot_threads
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND bot_id = ${bot.id}
        ORDER BY updated_at DESC LIMIT 16
      `,
      sql<{ readonly json: string }>`
        SELECT decision_json AS json FROM silan_bot_decisions
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND bot_id = ${bot.id}
          AND verdict = 'pendingUser'
        ORDER BY created_at DESC LIMIT 8
      `,
      readActiveWorks(owner, nowMs),
      readProjectTitles(),
    ]);
    return deriveBotLiveActivity({
      bot,
      threads: threadRows.map((row) => ({
        status: row.status,
        assignment: decodeAssignment(row.json),
      })),
      pendingDecisions: decisionRows.map((row) => decodeDecision(row.json)),
      works,
      projectTitles,
    });
  });

  const expireIdleTemporaryBots = Effect.fn("SilanBotService.expireIdleTemporaryBots")(function* (
    owner: SilanOwner,
    now: string,
  ) {
    const nowMs = Date.parse(now);
    const dueRows = yield* sql<{
      readonly json: string;
      readonly consecutiveFailures: number;
    }>`
      SELECT bot_json AS json, consecutive_failures AS consecutiveFailures
      FROM silan_bots b
      WHERE b.environment_id = ${owner.environmentId}
        AND b.owner_scope = ${owner.ownerScope}
        AND b.lifecycle = 'active'
        AND b.tenancy = 'temporary'
        AND b.leave_at_ms IS NOT NULL
        AND b.leave_at_ms <= ${nowMs}
        AND NOT EXISTS (
          SELECT 1 FROM silan_bot_threads t
          WHERE t.environment_id = b.environment_id
            AND t.owner_scope = b.owner_scope
            AND t.bot_id = b.bot_id
            AND t.status IN ('starting', 'running', 'needsYou')
        )
    `;
    for (const row of dueRows) {
      const bot = decodeBot(row.json);
      yield* writeBotRow(
        {
          ...bot,
          lifecycle: "archived",
          revision: nextRevision(bot.revision),
          updatedAt: now,
        },
        row.consecutiveFailures,
      );
    }
    return dueRows.length;
  });

  const publishActivityForBot = Effect.fn("SilanBotService.publishActivityForBot")(function* (
    owner: SilanOwner,
    botId: SilanBotId,
    notify: PublishBotEvent,
    pendingDecision?: SilanBotDecision | null,
  ) {
    const row = yield* readBotRow(owner, botId);
    if (!row) return;
    const now = DateTime.formatIso(yield* DateTime.now);
    const activity = yield* computeSingleBotActivity(owner, row.bot);
    const sequence = yield* sql.withTransaction(store.nextScopeEventSequence(owner, now));
    yield* notify({
      type: "botActivityChanged",
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      sequence,
      botId,
      activity,
      ...(pendingDecision === undefined ? {} : { pendingDecision }),
    });
  });

  const recordBotOutcome = Effect.fn("SilanBotService.recordBotOutcome")(function* (
    owner: SilanOwner,
    botId: SilanBotId,
    outcome: "completed" | "failed" | "boundaryViolation",
    context: { readonly workId?: SilanWorkId; readonly threadId?: ThreadId },
    notify: PublishBotEvent,
  ) {
    const at = DateTime.formatIso(yield* DateTime.now);
    const brakeChanged = yield* sql.withTransaction(
      Effect.gen(function* () {
        const row = yield* readBotRow(owner, botId);
        if (!row) return undefined;
        const { bot, consecutiveFailures } = row;
        if (outcome === "completed") {
          let nextBot = bot;
          if (bot.tenancy === "temporary" && bot.leaveAt === null && bot.lifecycle === "active") {
            const [activeCount] = yield* sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM silan_bot_threads
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND bot_id = ${botId}
                AND status IN ('starting', 'running', 'needsYou')
                ${context.threadId === undefined ? sql`` : sql`AND thread_id != ${context.threadId}`}
            `;
            if ((activeCount?.count ?? 0) === 0) {
              const leaveIso = DateTime.formatIso(
                DateTime.makeUnsafe(Date.parse(at) + TEMPORARY_BOT_RETENTION_MS),
              );
              nextBot = {
                ...bot,
                revision: nextRevision(bot.revision),
                leaveAt: leaveIso,
                updatedAt: at,
              };
            }
          }
          if (nextBot !== bot || consecutiveFailures !== 0) {
            yield* writeBotRow(nextBot, 0);
          }
          if (nextBot !== bot) {
            return {
              botId,
              sequence: yield* store.nextScopeEventSequence(owner, at),
            };
          }
          return undefined;
        }

        const nextFailures = consecutiveFailures + 1;
        const hold = evaluateRunBrake({
          bot,
          consecutiveFailures: nextFailures,
          boundaryViolated: outcome === "boundaryViolation",
          at,
          ...context,
        });
        if (!hold) {
          yield* writeBotRow(bot, nextFailures);
          return undefined;
        }
        const pausedBot: SilanBot = {
          ...bot,
          revision: nextRevision(bot.revision),
          lifecycle: "paused",
          holds: [...bot.holds.filter((item) => item.reason !== hold.reason), hold].slice(-8),
          updatedAt: at,
        };
        yield* writeBotRow(pausedBot, nextFailures);
        return {
          botId,
          sequence: yield* store.nextScopeEventSequence(owner, at),
        };
      }),
    );
    if (brakeChanged) {
      yield* notify({
        type: "botsChanged",
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        sequence: brakeChanged.sequence,
        botIds: [botId],
      });
    }
  });

  const respondToRuntimeRequest = Effect.fn("SilanBotService.respondToRuntimeRequest")(function* (
    threadId: ThreadId,
    requestId: RuntimeRequestId,
    kind: SilanBotDecision["kind"],
    approve: boolean,
  ) {
    if (!execution?.available.orchestration) return;
    if (kind === "clarification" && !approve) {
      yield* execution
        .dispatch({
          type: "thread.user-input.dismiss",
          commandId: CommandId.make(`silan-bot:dismiss:${threadId}:${requestId}`),
          threadId,
          requestId,
        })
        .pipe(Effect.ignore);
      return;
    }
    yield* execution
      .dispatch({
        type: "runtime-request.respond",
        commandId: CommandId.make(
          `silan-bot:${approve ? "approve" : "deny"}:${threadId}:${requestId}`,
        ),
        threadId,
        requestId,
        decision: approve ? "accept" : "decline",
      })
      .pipe(Effect.ignore);
  });

  const recordDecisionRow = Effect.fn("SilanBotService.recordDecisionRow")(function* (
    decision: SilanBotDecision,
  ) {
    yield* sql`
      INSERT INTO silan_bot_decisions (
        environment_id, owner_scope, decision_id, bot_id, project_id, thread_id,
        work_id, runtime_request_id, verdict, decision_json, created_at, decided_at
      ) VALUES (
        ${decision.environmentId}, ${decision.ownerScope}, ${decision.id}, ${decision.botId},
        ${decision.projectId}, ${decision.threadId}, ${decision.workId},
        ${decision.runtimeRequestId}, ${decision.verdict}, ${encodeDecision(decision)},
        ${decision.createdAt}, ${decision.decidedAt}
      )
      ON CONFLICT (environment_id, owner_scope, decision_id) DO UPDATE SET
        verdict = excluded.verdict,
        decision_json = excluded.decision_json,
        decided_at = excluded.decided_at
    `;
  });

  const readBotThreadIdentity = Effect.fn("SilanBotService.readBotThreadIdentity")(function* (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) {
    const [row] = yield* sql<{
      readonly environmentId: EnvironmentId;
      readonly ownerScope: SilanScopeId;
      readonly botId: SilanBotId;
      readonly spaceId: SilanSpaceId | null;
      readonly workId: SilanWorkId | null;
      readonly conversationId: SilanConversationId | null;
      readonly status: ThreadStatus;
    }>`
      SELECT environment_id AS environmentId, owner_scope AS ownerScope,
        bot_id AS botId, space_id AS spaceId, work_id AS workId,
        conversation_id AS conversationId, status
      FROM silan_bot_threads
      WHERE environment_id = ${environmentId}
        AND thread_id = ${threadId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row;
  });

  return {
    ensureScopeState,
    readBotRow,
    writeBotRow,
    readBotsMap,
    readMembershipsForBot,
    readMembership,
    upsertMembershipRow,
    requireSpaceExists,
    readSpaceMembershipsForBot,
    readSpaceMembership,
    upsertSpaceMembershipRow,
    readCategories,
    readProjectTitles,
    readActiveWorks,
    computeSingleBotActivity,
    expireIdleTemporaryBots,
    publishActivityForBot,
    recordBotOutcome,
    respondToRuntimeRequest,
    recordDecisionRow,
    readBotThreadIdentity,
  };
}

export type SilanBotSharedCore = ReturnType<typeof makeBotSharedCore>;
