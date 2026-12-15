import { validateWorkModelOptions } from "../workModelOptions.ts";
import {
  CommandId,
  DEFAULT_MODEL_BY_PROVIDER,
  isBotExecutionProviderReady,
  ProviderInstanceId,
  type ServerProvider,
  type SilanReasoningEffort,
  type ThreadId,
} from "@t3tools/contracts";
import {
  DEFAULT_SILAN_DELEGATION_SETTINGS,
  type SilanDelegationSettings,
} from "@t3tools/contracts/settings";
import {
  SilanBotError,
  SilanBotGroupId,
  SilanSetBotRunnerOverrideResult,
  type SilanBot,
  type SilanBotId,
  type SilanBotRunner,
  type SilanBotRunnerOverride,
  type SilanBotSpaceMembership,
  type SilanBotThreadAssignment,
  type SilanSetBotRunnerOverrideInput,
} from "@t3tools/contracts/silan/bots";
import {
  SilanConversationId,
  SilanRevision,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { SilanOwner } from "../../foundation/SilanStore.ts";
import { executorAllowed } from "../SilanDelegationScope.ts";
import {
  decodeAssignment,
  decodeBot,
  decodeGroup,
  decodeSpaceMembership,
  encodeAssignment,
  fail,
  makeBotSharedCore,
  sqlFailed,
  type Authorize,
  type PublishBotEvent,
  type SilanBotDeps,
  type StoredRunnerOverrideRow,
} from "./botShared.ts";

const SILAN_MODEL_OVERRIDE_INSTANCE_ID = "__silanModel__";

const VALID_REASONING_EFFORTS = new Set<string>(["low", "medium", "high", "xhigh"]);

function encodeRunnerOverrideColumns(runner: SilanBotRunner): {
  readonly instanceId: string;
  readonly model: string;
} {
  if (runner.kind === "codingCli") {
    return { instanceId: String(runner.instanceId), model: runner.model };
  }
  return {
    instanceId: SILAN_MODEL_OVERRIDE_INSTANCE_ID,
    model: JSON.stringify({
      ...(runner.model === undefined ? {} : { model: runner.model }),
      ...(runner.reasoningEffort === undefined ? {} : { reasoningEffort: runner.reasoningEffort }),
    }),
  };
}

export function decodeRunnerOverrideColumns(instanceId: string, model: string): SilanBotRunner {
  if (instanceId === SILAN_MODEL_OVERRIDE_INSTANCE_ID) {
    try {
      const parsed = JSON.parse(model) as {
        readonly model?: unknown;
        readonly reasoningEffort?: unknown;
      };
      const nextModel =
        typeof parsed.model === "string" && parsed.model.trim().length > 0
          ? parsed.model.trim()
          : undefined;
      const nextEffort =
        typeof parsed.reasoningEffort === "string" &&
        VALID_REASONING_EFFORTS.has(parsed.reasoningEffort)
          ? (parsed.reasoningEffort as SilanReasoningEffort)
          : undefined;
      return {
        kind: "silanModel",
        ...(nextModel === undefined ? {} : { model: nextModel }),
        ...(nextEffort === undefined ? {} : { reasoningEffort: nextEffort }),
      };
    } catch {
      return { kind: "silanModel" };
    }
  }
  return {
    kind: "codingCli",
    instanceId: ProviderInstanceId.make(instanceId),
    model,
  };
}

const decodeRunnerOverrideRow = (row: StoredRunnerOverrideRow): SilanBotRunnerOverride => ({
  scope:
    row.scopeKind === "group"
      ? { kind: "group", groupId: SilanBotGroupId.make(row.scopeId) }
      : { kind: "conversation", conversationId: SilanConversationId.make(row.scopeId) },
  botId: row.botId,
  runner: decodeRunnerOverrideColumns(String(row.instanceId), row.model),
  updatedAt: row.updatedAt,
});

function resolveDefaultProviderModel(provider: ServerProvider): string | undefined {
  const model =
    provider.models.find((candidate) => candidate.isDefault && !candidate.isCustom)?.slug ??
    provider.models.find((candidate) => candidate.isDefault)?.slug ??
    provider.models.find((candidate) => !candidate.isCustom)?.slug ??
    provider.models[0]?.slug ??
    DEFAULT_MODEL_BY_PROVIDER[provider.driver];
  const trimmed = model?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function isModelAdvertised(provider: ServerProvider, model: string): boolean {
  return (
    provider.models.length === 0 ||
    provider.models.some(
      (candidate) =>
        candidate.slug === model ||
        candidate.aliases?.some((alias) => alias.toLowerCase() === model.toLowerCase()),
    )
  );
}

export interface SilanRunActorBotProfile {
  readonly bot: SilanBot;
  readonly spaceRole: SilanBotSpaceMembership["role"] | null;
  readonly canWriteNotes: boolean;
}

function makeBotRunnerHelpers(deps: SilanBotDeps) {
  const { sql, store, random, execution, settingsService, modelDriver } = deps;

  const delegationSettings = (): Effect.Effect<SilanDelegationSettings, SilanBotError> =>
    settingsService
      ? settingsService.getSettings.pipe(
          Effect.map(({ silanDelegation }) => silanDelegation),
          Effect.mapError(() => fail("failed")),
        )
      : Effect.succeed(DEFAULT_SILAN_DELEGATION_SETTINGS);

  const isSilanModelReady = Effect.fn("SilanBotService.isSilanModelReady")(function* (options?: {
    readonly requireExplicitSettings?: boolean;
  }) {
    const hasExplicitSettings = settingsService
      ? yield* settingsService.getSettings.pipe(
          Effect.map((settings) => Boolean(settings.silanModel?.model?.trim())),
          Effect.orElseSucceed(() => false),
        )
      : false;
    if (options?.requireExplicitSettings) {
      return hasExplicitSettings;
    }
    if (modelDriver) {
      const bound = yield* modelDriver.binding.pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (bound) return true;
    }
    return hasExplicitSettings;
  });

  const validateReadyRunner = Effect.fn("SilanBotService.validateReadyRunner")(function* (
    runner: SilanBotRunner,
    options?: { readonly requireRegistry?: boolean },
  ) {
    if (runner.kind === "silanModel") {
      if (runner.model !== undefined && runner.model.trim().length === 0) {
        return yield* fail("providerUnavailable");
      }
      if (options?.requireRegistry || modelDriver || settingsService) {
        const ready = yield* isSilanModelReady();
        if (!ready) {
          return yield* fail("providerUnavailable");
        }
      }
      return "silanModel";
    }
    const hasAdapters = execution?.available.providerAdapters === true;
    const hasProviderRegistry = execution?.available.providerRegistry === true;
    if (options?.requireRegistry && !hasAdapters && !hasProviderRegistry) {
      return yield* fail("providerUnavailable");
    }
    let driver = String(runner.instanceId);
    if (execution && hasAdapters) {
      driver = yield* execution
        .getProviderDriver(runner.instanceId)
        .pipe(Effect.mapError(() => fail("providerUnavailable")));
    }
    if (execution && hasProviderRegistry) {
      const providers = (yield* execution.listProviders()) ?? [];
      const providerSnapshot = providers.find(
        (candidate) => candidate.instanceId === runner.instanceId,
      );
      if (
        !providerSnapshot ||
        !isBotExecutionProviderReady(providerSnapshot) ||
        !isModelAdvertised(providerSnapshot, runner.model)
      ) {
        return yield* fail("providerUnavailable");
      }
      if (!hasAdapters) {
        driver = providerSnapshot.driver;
      }
    }
    if (runner.options?.length) {
      if (!execution) return yield* fail("providerUnavailable");
      yield* validateWorkModelOptions(execution, { ...runner, options: runner.options }).pipe(
        Effect.mapError(() => fail("providerUnavailable")),
      );
    }
    return driver;
  });

  const selectDefaultBotRunner = Effect.fn("SilanBotService.selectDefaultBotRunner")(function* (
    preferredDrivers?: ReadonlyArray<string>,
    options?: { readonly allowSilanModelFallback?: boolean },
  ): Effect.fn.Return<SilanBotRunner | undefined, SilanBotError> {
    if (preferredDrivers?.[0] === "silanModel" && (yield* isSilanModelReady())) {
      return { kind: "silanModel" };
    }
    const hasAdapters = execution?.available.providerAdapters === true;
    const hasProviderRegistry = execution?.available.providerRegistry === true;
    if (execution && (hasAdapters || hasProviderRegistry)) {
      const delSettings = yield* delegationSettings();
      const registeredIds = hasAdapters
        ? yield* execution
            .listProviderAdapterIds()
            .pipe(Effect.map((ids) => (ids ? [...ids] : undefined)))
        : undefined;
      const registeredSet = registeredIds ? new Set<string>(registeredIds) : undefined;
      const driverRank = (driver: string): number => {
        if (!preferredDrivers || preferredDrivers.length === 0) return 0;
        const idx = preferredDrivers.indexOf(driver);
        return idx === -1 ? preferredDrivers.length : idx;
      };

      if (hasProviderRegistry) {
        const providers = (yield* execution.listProviders()) ?? [];
        const readyProviders = providers.filter(
          (provider) =>
            isBotExecutionProviderReady(provider) &&
            (!registeredSet || registeredSet.has(provider.instanceId)) &&
            executorAllowed(
              delSettings,
              provider.instanceId,
              registeredIds ?? providers.map((item) => item.instanceId),
            ),
        );
        const baseOrdered =
          delSettings.executors && delSettings.executors.length > 0
            ? delSettings.executors.flatMap((executorId) =>
                readyProviders.filter((provider) => provider.instanceId === executorId),
              )
            : readyProviders;
        const orderedProviders =
          preferredDrivers && preferredDrivers.length > 0
            ? baseOrdered.toSorted((a, b) => driverRank(a.driver) - driverRank(b.driver))
            : baseOrdered;
        for (const provider of orderedProviders) {
          const model = resolveDefaultProviderModel(provider);
          if (model !== undefined) {
            return { kind: "codingCli", instanceId: provider.instanceId, model };
          }
        }
      } else if (hasAdapters && registeredIds) {
        const candidateIds =
          delSettings.executors && delSettings.executors.length > 0
            ? delSettings.executors.filter((id) => registeredSet?.has(id))
            : registeredIds;
        const candidates: Array<{
          readonly instanceId: ProviderInstanceId;
          readonly driver: string;
          readonly model: string;
        }> = [];
        for (const id of candidateIds) {
          const driver = yield* execution.getProviderDriver(id).pipe(Effect.option);
          if (Option.isNone(driver)) continue;
          const model = DEFAULT_MODEL_BY_PROVIDER[driver.value]?.trim();
          if (model) {
            candidates.push({ instanceId: id, driver: driver.value, model });
          }
        }
        const ordered =
          preferredDrivers && preferredDrivers.length > 0
            ? candidates.toSorted((a, b) => driverRank(a.driver) - driverRank(b.driver))
            : candidates;
        const picked = ordered[0];
        if (picked) {
          return { kind: "codingCli", instanceId: picked.instanceId, model: picked.model };
        }
      }
    }

    if (preferredDrivers?.includes("silanModel") && (yield* isSilanModelReady())) {
      return { kind: "silanModel" };
    }
    if (
      options?.allowSilanModelFallback &&
      (yield* isSilanModelReady({ requireExplicitSettings: true }))
    ) {
      return { kind: "silanModel" };
    }
    return undefined;
  });

  const ensureDirectConversationInTx = Effect.fn("SilanBotService.ensureDirectConversationInTx")(
    function* (owner: SilanOwner, bot: SilanBot, now: string) {
      if (bot.directConversationId) {
        const [existing] = yield* sql<{ readonly id: SilanConversationId }>`
          SELECT conversation_id AS id FROM silan_conversations
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND conversation_id = ${bot.directConversationId}
          LIMIT 1
        `;
        if (existing) {
          return existing.id;
        }
      }
      const conversationId = SilanConversationId.make(yield* random.uuidV4());
      const sequence = yield* store.nextScopeEventSequence(owner, now);
      yield* sql`
        INSERT INTO silan_conversations (
          environment_id, owner_scope, conversation_id, space_id, kind, bot_id,
          created_by_principal_id, title, custom_title, lifecycle,
          revision, message_count, last_message_at, created_sequence, created_at, updated_at
        ) VALUES (
          ${owner.environmentId}, ${owner.ownerScope}, ${conversationId}, ${bot.spaceId ?? null},
          'botDirect', ${bot.id},
          ${owner.principalId}, ${bot.name}, 1, 'active',
          1, 0, NULL, ${sequence}, ${now}, ${now}
        )
      `;
      return conversationId;
    },
  );

  const loadRunActorBot = Effect.fn("SilanBotService.loadRunActorBot")(function* (
    owner: SilanOwner,
    botId: SilanBotId,
    spaceId: SilanSpaceId | null,
    conversationKind?: "main" | "botDirect" | "group" | null,
  ) {
    const [row] = yield* sql<{ readonly json: string }>`
      SELECT bot_json AS json FROM silan_bots
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND bot_id = ${botId}
      LIMIT 1
    `;
    if (!row) return undefined;
    const bot = decodeBot(row.json);
    if (bot.lifecycle !== "active" || bot.holds.length > 0) return undefined;
    if (conversationKind === "botDirect" && bot.defaultRunner.kind !== "silanModel") {
      return undefined;
    }
    if (bot.tenancy === "temporary" && bot.spaceId && spaceId !== bot.spaceId) {
      return undefined;
    }

    let spaceRole: SilanBotSpaceMembership["role"] | null = null;
    if (spaceId) {
      const [membershipRow] = yield* sql<{ readonly json: string }>`
        SELECT membership_json AS json FROM silan_space_bot_memberships
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND space_id = ${spaceId}
          AND bot_id = ${botId}
        LIMIT 1
      `;
      if (membershipRow) {
        spaceRole = decodeSpaceMembership(membershipRow.json).role;
      }
    }

    // Only explicit member/lead roles in the current space (or a temporary bot scoped to its home space) can write notes.
    const canWriteNotes =
      spaceRole === "member" ||
      spaceRole === "lead" ||
      (spaceId !== null && bot.tenancy === "temporary" && bot.spaceId === spaceId);

    return {
      bot,
      spaceRole,
      canWriteNotes,
    };
  }, Effect.orDie);

  const readAllRunnerOverrides = Effect.fn("SilanBotService.readAllRunnerOverrides")(function* (
    owner: SilanOwner,
  ) {
    const rows = yield* sql<StoredRunnerOverrideRow>`
      SELECT scope_kind AS scopeKind, scope_id AS scopeId, bot_id AS botId,
        instance_id AS instanceId, model, updated_at AS updatedAt
      FROM silan_bot_runner_overrides
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
      ORDER BY updated_at DESC, scope_kind ASC, scope_id ASC, bot_id ASC
    `;
    return rows.map(decodeRunnerOverrideRow);
  });

  const resolveScopedBotRunner = Effect.fn("SilanBotService.resolveScopedBotRunner")(function* (
    owner: SilanOwner,
    bot: Pick<SilanBot, "id" | "defaultRunner">,
    options: {
      readonly explicitRunner?: SilanBotRunner | undefined;
      readonly groupId?: SilanBotGroupId | null | undefined;
      readonly conversationId?: SilanConversationId | null | undefined;
    },
  ) {
    if (options.explicitRunner !== undefined) return options.explicitRunner;
    if (options.groupId) {
      const [groupRow] = yield* sql<{
        readonly instanceId: ProviderInstanceId;
        readonly model: string;
      }>`
        SELECT instance_id AS instanceId, model FROM silan_bot_runner_overrides
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND scope_kind = 'group'
          AND scope_id = ${options.groupId}
          AND bot_id = ${bot.id}
        LIMIT 1
      `;
      if (groupRow) {
        return decodeRunnerOverrideColumns(String(groupRow.instanceId), groupRow.model);
      }
    }
    if (options.conversationId) {
      const [convRow] = yield* sql<{
        readonly instanceId: ProviderInstanceId;
        readonly model: string;
      }>`
        SELECT instance_id AS instanceId, model FROM silan_bot_runner_overrides
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND scope_kind = 'conversation'
          AND scope_id = ${options.conversationId}
          AND bot_id = ${bot.id}
        LIMIT 1
      `;
      if (convRow) {
        return decodeRunnerOverrideColumns(String(convRow.instanceId), convRow.model);
      }
    }
    return bot.defaultRunner;
  });

  return {
    delegationSettings,
    isSilanModelReady,
    validateReadyRunner,
    selectDefaultBotRunner,
    ensureDirectConversationInTx,
    loadRunActorBot,
    readAllRunnerOverrides,
    resolveScopedBotRunner,
  };
}

export function makeBotShared(deps: SilanBotDeps) {
  return {
    ...makeBotSharedCore(deps),
    ...makeBotRunnerHelpers(deps),
  };
}

export type SilanBotShared = ReturnType<typeof makeBotShared>;

const setRunnerOverrideReceiptCodec = Schema.fromJsonString(SilanSetBotRunnerOverrideResult);

export function makeSetBotRunnerOverride(deps: SilanBotDeps, shared: SilanBotShared) {
  const { store, sql, lock, execution } = deps;

  return Effect.fn("SilanBotService.setBotRunnerOverride")(
    function* (
      authorize: Authorize,
      input: SilanSetBotRunnerOverrideInput,
      notify: PublishBotEvent,
    ) {
      type PreparedOverride = {
        readonly groupConversationId: SilanConversationId | null;
      };
      const prepare = Effect.gen(function* (): Effect.fn.Return<
        PreparedOverride,
        SilanBotError | SilanAccessDeniedError
      > {
        const owner = yield* authorize;
        const botRow = yield* shared
          .readBotRow(owner, input.botId)
          .pipe(Effect.catchTags({ SqlError: sqlFailed }));
        if (!botRow) return yield* fail("notFound");

        let groupConversationId: SilanConversationId | null = null;
        if (input.scope.kind === "group") {
          const [groupRow] = yield* sql<{ readonly json: string }>`
            SELECT group_json AS json FROM silan_bot_groups
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND group_id = ${input.scope.groupId}
              AND lifecycle = 'active'
            LIMIT 1
          `.pipe(Effect.catchTags({ SqlError: sqlFailed }));
          if (!groupRow) return yield* fail("groupNotFound");
          groupConversationId = decodeGroup(groupRow.json).conversationId;
        } else {
          const [convRow] = yield* sql<{ readonly conversationId: string }>`
            SELECT conversation_id AS conversationId FROM silan_conversations
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND conversation_id = ${input.scope.conversationId}
              AND lifecycle = 'active'
            LIMIT 1
          `.pipe(Effect.catchTags({ SqlError: sqlFailed }));
          if (!convRow) return yield* fail("notFound");
        }

        if (input.runner !== null) {
          yield* shared.validateReadyRunner(input.runner);
        }
        return { groupConversationId };
      });

      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "setBotRunnerOverride",
        commandId: input.commandId,
        fingerprint: [input.scope, input.botId, input.runner ?? null],
        codec: setRunnerOverrideReceiptCodec,
        revisionOf: () => SilanRevision.make(1),
        prepare,
        mutate: Effect.fn("SilanBotService.setBotRunnerOverride.apply")(
          function* (owner, now, preparedEffect) {
            const prepared = yield* preparedEffect;
            if (!prepared) return yield* fail("failed");
            yield* shared.ensureScopeState(owner, now);

            const botRow = yield* shared.readBotRow(owner, input.botId);
            if (!botRow) return yield* fail("notFound");
            const { bot } = botRow;

            const scopeKind = input.scope.kind;
            const scopeId =
              input.scope.kind === "group" ? input.scope.groupId : input.scope.conversationId;

            let override: SilanBotRunnerOverride | null = null;
            if (input.runner !== null) {
              const encoded = encodeRunnerOverrideColumns(input.runner);
              yield* sql`
                INSERT INTO silan_bot_runner_overrides (
                  environment_id, owner_scope, scope_kind, scope_id, bot_id, instance_id, model, updated_at
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, ${scopeKind}, ${scopeId},
                  ${input.botId}, ${encoded.instanceId}, ${encoded.model}, ${now}
                )
                ON CONFLICT (environment_id, owner_scope, scope_kind, scope_id, bot_id) DO UPDATE SET
                  instance_id = excluded.instance_id,
                  model = excluded.model,
                  updated_at = excluded.updated_at
              `;
              override = {
                scope: input.scope,
                botId: input.botId,
                runner: input.runner,
                updatedAt: now,
              };
            } else {
              yield* sql`
                DELETE FROM silan_bot_runner_overrides
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND scope_kind = ${scopeKind}
                  AND scope_id = ${scopeId}
                  AND bot_id = ${input.botId}
              `;
            }

            const effectiveRunner = yield* shared.resolveScopedBotRunner(owner, bot, {
              groupId: input.scope.kind === "group" ? input.scope.groupId : null,
              conversationId:
                input.scope.kind === "conversation"
                  ? input.scope.conversationId
                  : prepared.groupConversationId,
            });

            const idleRows =
              input.scope.kind === "group"
                ? yield* sql<{ readonly threadId: ThreadId; readonly json: string }>`
                    SELECT thread_id AS threadId, assignment_json AS json FROM silan_bot_threads
                    WHERE environment_id = ${owner.environmentId}
                      AND owner_scope = ${owner.ownerScope}
                      AND bot_id = ${input.botId}
                      AND group_id = ${input.scope.groupId}
                      AND work_id IS NULL
                      AND status NOT IN ('starting', 'running', 'needsYou')
                  `
                : yield* sql<{ readonly threadId: ThreadId; readonly json: string }>`
                    SELECT thread_id AS threadId, assignment_json AS json FROM silan_bot_threads
                    WHERE environment_id = ${owner.environmentId}
                      AND owner_scope = ${owner.ownerScope}
                      AND bot_id = ${input.botId}
                      AND conversation_id = ${input.scope.conversationId}
                      AND group_id IS NULL
                      AND work_id IS NULL
                      AND status NOT IN ('starting', 'running', 'needsYou')
                  `;

            const affectedThreadIds: ThreadId[] = [];
            for (const row of idleRows) {
              const updatedAssignment: SilanBotThreadAssignment = {
                ...decodeAssignment(row.json),
                runner: effectiveRunner,
                updatedAt: now,
              };
              yield* sql`
                UPDATE silan_bot_threads
                SET assignment_json = ${encodeAssignment(updatedAssignment)}, updated_at = ${now}
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND thread_id = ${row.threadId}
              `;
              affectedThreadIds.push(row.threadId);
            }

            return {
              override,
              effectiveRunner,
              affectedThreadIds,
            };
          },
        ),
      });

      if (!committed.replayed) {
        if (
          execution?.available.orchestration &&
          committed.result.affectedThreadIds.length > 0 &&
          committed.result.effectiveRunner.kind === "codingCli"
        ) {
          for (const threadId of committed.result.affectedThreadIds) {
            yield* execution
              .dispatch({
                type: "thread.model-selection.set",
                commandId: CommandId.make(`silan-bot:runner:${input.commandId}:${threadId}`),
                threadId,
                modelSelection: {
                  instanceId: committed.result.effectiveRunner.instanceId,
                  model: committed.result.effectiveRunner.model,
                },
              })
              .pipe(Effect.ignore);
          }
        }
        yield* notify({
          type: "botsChanged",
          environmentId: committed.result.receipt.environmentId,
          ownerScope: committed.result.receipt.targetScope,
          sequence: committed.sequence,
          botIds: [input.botId],
        });
      }
      return committed.result;
    },
    (effect, _authorize, input) =>
      lock.withLock(
        `runner:${input.botId}`,
        Effect.uninterruptible(effect.pipe(Effect.catchTags({ SqlError: sqlFailed }))),
      ),
  );
}
