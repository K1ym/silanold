import type { CommandId, ProjectId, ServerProvider } from "@t3tools/contracts";
import {
  SILAN_BOT_DEFAULT_MAX_FAILURES,
  SilanBotId,
  type SilanBot,
  type SilanBotError,
  type SilanBotProjectMembership,
  type SilanBotProjectRole,
  type SilanBotProposalDraft,
  type SilanBotRosterEntry,
  type SilanBotRpcError,
  type SilanBotRunner,
  type SilanBotSpaceMembership,
  type SilanBotSuggestedSpaceMembership,
  type SilanBotTemplateId,
  type SilanBotTenancy,
  type SilanCodingProviderInstallMethod,
  type SilanCodingProviderSetupCard,
  type SilanCodingProviderSetupOption,
  type SilanCreateBotFromTemplateInput,
  type SilanCreateBotFromTemplateResult,
  type SilanGetBotRosterInput,
  type SilanGetBotRosterResult,
  type SilanListBotTemplatesResult,
  type SilanProjectGovernanceSummary,
  type SilanSpaceGovernanceSummary,
} from "@t3tools/contracts/silan/bots";
import {
  SilanRevision,
  type SilanConversationId,
  type SilanRunId,
  type SilanSpaceId,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { SilanOwner } from "../../foundation/SilanStore.ts";
import { deriveBotLiveActivity, type TrackedBotThreadState } from "../SilanBotGovernance.ts";
import { SILAN_BOT_TEMPLATES, findSilanBotTemplate } from "../SilanBotTemplates.ts";
import type { SilanBotPrompts } from "./botPrompts.ts";
import type { SilanBotRegistry } from "./botRegistry.ts";
import type { SilanBotShared } from "./botRunners.ts";
import {
  decodeAssignment,
  decodeBot,
  decodeDecision,
  decodeGroup,
  decodeMembership,
  decodeSpaceMembership,
  fail,
  mutateBotReceiptCodec,
  sqlFailed,
  type Authorize,
  type PublishBotEvent,
  type SilanBotDeps,
  type SilanCreateFromTemplateRunResult,
  type SilanProposeFromRunResult,
  type ThreadStatus,
} from "./botShared.ts";

const PROVIDER_SETUP_PRIORITY = [
  "codex",
  "claudeAgent",
  "antigravity",
  "opencode",
  "kiro",
  "pi",
  "fx",
] as const;

function toCodingPlatformOs(platform: string): SilanCodingProviderSetupCard["platformOs"] {
  if (platform === "darwin") return "darwin";
  if (platform === "win32") return "windows";
  if (platform === "linux") return "linux";
  return "unknown";
}

function resolveCodingProviderCliInstallCommand(
  driver: string,
  platformOs: SilanCodingProviderSetupCard["platformOs"],
): string | undefined {
  const isWindows = platformOs === "windows";
  switch (driver) {
    case "claudeAgent":
      return isWindows
        ? "irm https://claude.ai/install.ps1 | iex"
        : "curl -fsSL https://claude.ai/install.sh | bash";
    case "codex":
      return isWindows
        ? "irm https://chatgpt.com/codex/install.ps1 | iex"
        : "curl -fsSL https://chatgpt.com/codex/install.sh | sh";
    case "opencode":
      return "npm install -g @opencode/cli";
    case "kiro":
      return isWindows
        ? "irm 'https://cli.kiro.dev/install.ps1' | iex"
        : "curl -fsSL https://cli.kiro.dev/install | bash";
    case "pi":
      return "npm install -g --ignore-scripts @earendil-works/pi-coding-agent";
    case "fx":
      return isWindows ? undefined : "curl -fsSL https://fx.sh/setup.sh | bash";
    default:
      return undefined;
  }
}

function formatCodingProviderDisplayName(provider: ServerProvider): string {
  if (provider.displayName && provider.displayName.trim().length > 0) {
    return provider.displayName.trim();
  }
  switch (provider.driver) {
    case "codex":
      return "Codex";
    case "claudeAgent":
      return "Claude Code";
    case "antigravity":
      return "Antigravity";
    case "opencode":
      return "OpenCode";
    case "kiro":
      return "Kiro";
    case "pi":
      return "Pi";
    case "fx":
      return "fx";
    default:
      return String(provider.instanceId);
  }
}

export function makeBotTemplates(
  deps: SilanBotDeps,
  shared: SilanBotShared,
  prompts: SilanBotPrompts,
  registry: SilanBotRegistry,
) {
  const { store, sql, random, execution, settingsService } = deps;

  const getRoster = Effect.fn("SilanBotService.getRoster")(function* (
    authorize: Authorize,
    input: SilanGetBotRosterInput = {},
  ): Effect.fn.Return<SilanGetBotRosterResult, SilanAccessDeniedError> {
    const owner = yield* authorize;
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql
      .withTransaction(shared.expireIdleTemporaryBots(owner, now))
      .pipe(Effect.catchTags({ SqlError: () => Effect.succeed(0) }));

    return yield* store
      .readSnapshot(
        Effect.gen(function* () {
          const nowMs = Date.parse(now);
          const [
            botRows,
            categories,
            groupRows,
            govRows,
            membershipRows,
            spaceGovRows,
            spaceMembershipRows,
            threadRows,
            runnerOverrides,
            decisionRows,
            works,
            projectTitles,
            seqRows,
            liveRunRows,
          ] = yield* Effect.all([
            sql<{ readonly json: string }>`
            SELECT bot_json AS json FROM silan_bots
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              ${input.includeArchived ? sql`` : sql`AND lifecycle != 'archived'`}
            ORDER BY sort_order ASC, created_at ASC, bot_id ASC
          `,
            shared.readCategories(owner),
            sql<{ readonly json: string }>`
            SELECT group_json AS json FROM silan_bot_groups
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              ${input.includeArchived ? sql`` : sql`AND lifecycle = 'active'`}
            ORDER BY updated_at DESC, group_id ASC
          `,
            sql<{
              readonly projectId: ProjectId;
              readonly revision: SilanRevision;
              readonly leadKind: "silan" | "bot";
              readonly leadBotId: SilanBotId | null;
              readonly rulesNoteId: SilanWorkObjectId | null;
              readonly updatedAt: string;
            }>`
            SELECT project_id AS projectId, revision, lead_kind AS leadKind,
              lead_bot_id AS leadBotId, rules_note_id AS rulesNoteId, updated_at AS updatedAt
            FROM silan_project_governance
            WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
            ORDER BY project_id ASC
          `,
            sql<{ readonly json: string }>`
            SELECT membership_json AS json FROM silan_bot_project_memberships
            WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
            ORDER BY project_id ASC, bot_id ASC
          `,
            sql<{
              readonly spaceId: SilanSpaceId;
              readonly revision: SilanRevision;
              readonly leadKind: "silan" | "bot";
              readonly leadBotId: SilanBotId | null;
              readonly rulesNoteId: SilanWorkObjectId | null;
              readonly updatedAt: string;
            }>`
            SELECT space_id AS spaceId, revision, lead_kind AS leadKind,
              lead_bot_id AS leadBotId, rules_note_id AS rulesNoteId, updated_at AS updatedAt
            FROM silan_space_governance
            WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
            ORDER BY space_id ASC
          `,
            sql<{ readonly json: string }>`
            SELECT membership_json AS json FROM silan_space_bot_memberships
            WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
            ORDER BY space_id ASC, bot_id ASC
          `,
            sql<{ readonly status: ThreadStatus; readonly json: string }>`
            SELECT status, assignment_json AS json FROM silan_bot_threads
            WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
            ORDER BY updated_at DESC LIMIT 128
          `,
            shared.readAllRunnerOverrides(owner),
            sql<{ readonly json: string }>`
            SELECT decision_json AS json FROM silan_bot_decisions
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND verdict = 'pendingUser'
            ORDER BY created_at DESC LIMIT 64
          `,
            shared.readActiveWorks(owner, nowMs),
            shared.readProjectTitles(),
            sql<{ readonly sequence: number }>`
            SELECT event_sequence AS sequence FROM silan_scope_states
            WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
          `,
            sql<{
              readonly botId: SilanBotId;
              readonly createdAt: string;
            }>`
            SELECT actor_bot_id AS botId, created_at AS createdAt
            FROM silan_runs
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND actor_bot_id IS NOT NULL
              AND status IN ('queued', 'running')
            ORDER BY created_at DESC
          `,
          ]);

          const bots = botRows
            .map(({ json }) => decodeBot(json))
            .toSorted((a, b) => {
              if (a.pinnedAt !== null && b.pinnedAt === null) return -1;
              if (a.pinnedAt === null && b.pinnedAt !== null) return 1;
              if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
              return a.createdAt.localeCompare(b.createdAt);
            });

          const memberships = membershipRows.map(({ json }) => decodeMembership(json));
          const membershipsByBot = new Map<SilanBotId, SilanBotProjectMembership[]>();
          const membershipsByProject = new Map<ProjectId, SilanBotProjectMembership[]>();
          for (const membership of memberships) {
            const botList = membershipsByBot.get(membership.botId) ?? [];
            botList.push(membership);
            membershipsByBot.set(membership.botId, botList);
            const projList = membershipsByProject.get(membership.projectId) ?? [];
            projList.push(membership);
            membershipsByProject.set(membership.projectId, projList);
          }

          const spaceMemberships = spaceMembershipRows.map(({ json }) =>
            decodeSpaceMembership(json),
          );
          const spaceMembershipsByBot = new Map<SilanBotId, SilanBotSpaceMembership[]>();
          const spaceMembershipsBySpace = new Map<SilanSpaceId, SilanBotSpaceMembership[]>();
          for (const membership of spaceMemberships) {
            const botList = spaceMembershipsByBot.get(membership.botId) ?? [];
            botList.push(membership);
            spaceMembershipsByBot.set(membership.botId, botList);
            const spaceList = spaceMembershipsBySpace.get(membership.spaceId) ?? [];
            spaceList.push(membership);
            spaceMembershipsBySpace.set(membership.spaceId, spaceList);
          }

          const trackedThreads: TrackedBotThreadState[] = threadRows.map((row) => ({
            status: row.status,
            assignment: decodeAssignment(row.json),
          }));
          const pendingDecisions = decisionRows.map(({ json }) => decodeDecision(json));

          const liveRunByBot = new Map<SilanBotId, string>();
          for (const row of liveRunRows) {
            if (!liveRunByBot.has(row.botId)) {
              liveRunByBot.set(row.botId, row.createdAt);
            }
          }

          const rosterEntries: SilanBotRosterEntry[] = bots.map((bot) => {
            const derived = deriveBotLiveActivity({
              bot,
              threads: trackedThreads,
              pendingDecisions,
              works,
              projectTitles,
            });
            const liveRunStartedAt = liveRunByBot.get(bot.id);
            const activity =
              derived.state === "idle" && liveRunStartedAt !== undefined
                ? { state: "working" as const, startedAt: liveRunStartedAt }
                : derived;
            return {
              ...bot,
              activity,
              memberships: membershipsByBot.get(bot.id) ?? [],
              spaceMemberships: spaceMembershipsByBot.get(bot.id) ?? [],
            };
          });

          const govProjectIds = new Set<ProjectId>([
            ...govRows.map(({ projectId }) => projectId),
            ...membershipsByProject.keys(),
          ]);
          const govByProject = new Map(govRows.map((row) => [row.projectId, row]));
          const projectGovernance: SilanProjectGovernanceSummary[] = Array.from(govProjectIds)
            .toSorted()
            .map((projectId) => {
              const row = govByProject.get(projectId);
              const lead =
                row?.leadKind === "bot" && row.leadBotId !== null
                  ? { kind: "bot" as const, botId: row.leadBotId }
                  : { kind: "silan" as const };
              return {
                environmentId: owner.environmentId,
                ownerScope: owner.ownerScope,
                projectId,
                revision: row?.revision ?? SilanRevision.make(1),
                lead,
                rulesNoteId: row?.rulesNoteId ?? null,
                updatedAt: row?.updatedAt ?? now,
                memberships: membershipsByProject.get(projectId) ?? [],
              };
            });

          const govSpaceIds = new Set<SilanSpaceId>([
            ...spaceGovRows.map(({ spaceId }) => spaceId),
            ...spaceMembershipsBySpace.keys(),
          ]);
          const govBySpace = new Map(spaceGovRows.map((row) => [row.spaceId, row]));
          const spaceGovernance: SilanSpaceGovernanceSummary[] = Array.from(govSpaceIds)
            .toSorted()
            .map((spaceId) => {
              const row = govBySpace.get(spaceId);
              const lead =
                row?.leadKind === "bot" && row.leadBotId !== null
                  ? { kind: "bot" as const, botId: row.leadBotId }
                  : { kind: "silan" as const };
              return {
                environmentId: owner.environmentId,
                ownerScope: owner.ownerScope,
                spaceId,
                revision: row?.revision ?? SilanRevision.make(1),
                lead,
                rulesNoteId: row?.rulesNoteId ?? null,
                updatedAt: row?.updatedAt ?? now,
                memberships: spaceMembershipsBySpace.get(spaceId) ?? [],
              };
            });

          return {
            bots: rosterEntries,
            categories,
            groups: groupRows.map(({ json }) => decodeGroup(json)),
            projectGovernance,
            spaceGovernance,
            threadAssignments: trackedThreads.map(({ assignment }) => assignment),
            runnerOverrides,
            pendingDecisions,
            sequence: seqRows[0]?.sequence ?? 0,
          };
        }),
      )
      .pipe(Effect.catchTags({ SqlError: Effect.die }));
  });

  const listTemplates = Effect.fn("SilanBotService.listTemplates")(function* (
    authorize: Authorize,
  ): Effect.fn.Return<SilanListBotTemplatesResult, SilanAccessDeniedError> {
    yield* authorize;
    return { templates: SILAN_BOT_TEMPLATES };
  });

  const buildCodingProviderSetupCard = Effect.fn("SilanBotService.buildCodingProviderSetupCard")(
    function* (
      owner: SilanOwner,
      options: {
        readonly requestedBotName?: string | undefined;
        readonly requestedTemplateId?: SilanBotTemplateId | undefined;
      } = {},
    ): Effect.fn.Return<SilanCodingProviderSetupCard> {
      const platformOs = toCodingPlatformOs(yield* HostProcess.Platform);
      const providers = execution?.available.providerRegistry
        ? ((yield* execution.listProviders()) ?? [])
        : [];
      const serverSettings = settingsService
        ? yield* settingsService.getSettings.pipe(Effect.option)
        : Option.none();
      const providerInstances = Option.isSome(serverSettings)
        ? serverSettings.value.providerInstances
        : undefined;

      const priorityRank = (driver: string): number => {
        const index = PROVIDER_SETUP_PRIORITY.indexOf(
          driver as (typeof PROVIDER_SETUP_PRIORITY)[number],
        );
        return index === -1 ? PROVIDER_SETUP_PRIORITY.length : index;
      };

      const rawOptions: Array<{
        readonly priority: number;
        readonly option: SilanCodingProviderSetupOption;
      }> = [];
      for (const provider of providers) {
        if (provider.instanceId === "devReplay" || provider.driver === "devReplay") continue;
        if (provider.availability === "unavailable") continue;
        const terminalCommand = resolveCodingProviderCliInstallCommand(provider.driver, platformOs);
        const instanceConfig = providerInstances?.[provider.instanceId]?.config as
          | { readonly setupMode?: unknown; readonly binaryPath?: unknown }
          | undefined;
        const binaryPath =
          typeof instanceConfig?.binaryPath === "string" ? instanceConfig.binaryPath.trim() : "";
        const supportsManagedInstall =
          provider.setup?.canInstall === true ||
          (provider.setup?.canInstall !== false &&
            ((provider.driver === "codex" &&
              instanceConfig?.setupMode !== "system" &&
              (binaryPath === "" || binaryPath === "codex")) ||
              (provider.driver === "antigravity" && binaryPath === "")));
        const installMethod: SilanCodingProviderInstallMethod = provider.installed
          ? "settingsOnly"
          : supportsManagedInstall
            ? "managed"
            : terminalCommand !== undefined
              ? "terminal"
              : "settingsOnly";
        const authenticated =
          provider.auth.status === "authenticated" ||
          (provider.auth.status === "unknown" && !provider.setup?.canAuthenticate);

        rawOptions.push({
          priority: priorityRank(provider.driver),
          option: {
            instanceId: provider.instanceId,
            driver: provider.driver,
            displayName: formatCodingProviderDisplayName(provider),
            installed: provider.installed,
            authenticated,
            installMethod,
            ...(installMethod === "terminal" && terminalCommand !== undefined
              ? { terminalCommand }
              : {}),
            settingsPath: "/settings/providers",
            settingsSearch: {
              environmentId: owner.environmentId,
              instanceId: provider.instanceId,
            },
          },
        });
      }

      const orderedOptions = rawOptions
        .toSorted((a, b) => a.priority - b.priority)
        .slice(0, 16)
        .map(({ option }) => option);

      return {
        reason: "needsCodingProvider",
        environmentId: owner.environmentId,
        platformOs,
        ...(options.requestedBotName ? { requestedBotName: options.requestedBotName } : {}),
        ...(options.requestedTemplateId
          ? { requestedTemplateId: options.requestedTemplateId }
          : {}),
        settingsPath: "/settings/providers",
        options: orderedOptions,
      };
    },
  );

  const proposeFromRun = Effect.fn("SilanBotService.proposeFromRun")(function* (
    authorize: Authorize,
    input: {
      readonly commandId: CommandId;
      readonly conversationId: SilanConversationId;
      readonly runId: SilanRunId;
      readonly spaceId?: SilanSpaceId | null | undefined;
      readonly templateId?: SilanBotTemplateId | undefined;
      readonly avatarPresetId?: string | undefined;
      readonly name: string;
      readonly summary: string;
      readonly instructions?: string | undefined;
      readonly rationale: string;
      readonly tenancy: SilanBotTenancy;
      readonly suggestedProjects?:
        | ReadonlyArray<{
            readonly projectId: ProjectId;
            readonly role: SilanBotProjectRole;
          }>
        | undefined;
      readonly suggestedSpaces?:
        | ReadonlyArray<{
            readonly spaceId: SilanSpaceId;
            readonly role: SilanBotProjectRole;
          }>
        | undefined;
    },
    notify: PublishBotEvent,
  ): Effect.fn.Return<SilanProposeFromRunResult, SilanBotRpcError> {
    const template =
      input.templateId === undefined ? undefined : findSilanBotTemplate(input.templateId);
    if (input.templateId !== undefined && !template) {
      return yield* fail("templateNotFound");
    }
    const owner = yield* authorize;
    if (input.suggestedProjects?.length && execution?.available.projects) {
      const snapshotProjects = yield* execution
        .listProjects()
        .pipe(Effect.mapError(() => fail("failed")));
      const validIds = new Set(snapshotProjects.map(({ id }) => id));
      for (const { projectId } of input.suggestedProjects) {
        if (!validIds.has(projectId)) return yield* fail("projectNotFound");
      }
    }
    const boundSpaceId =
      input.tenancy === "temporary" && input.spaceId !== undefined ? input.spaceId : null;
    if (input.suggestedSpaces?.length || boundSpaceId !== null) {
      if (boundSpaceId !== null) {
        yield* shared
          .requireSpaceExists(owner, boundSpaceId)
          .pipe(Effect.catchTags({ SqlError: sqlFailed }));
      }
      const seenSpaces = new Set<SilanSpaceId>();
      for (const { spaceId } of input.suggestedSpaces ?? []) {
        if (seenSpaces.has(spaceId)) return yield* fail("duplicateSpaceMembership");
        seenSpaces.add(spaceId);
        if (boundSpaceId !== null && spaceId !== boundSpaceId) {
          return yield* fail("crossSpaceForbidden");
        }
        yield* shared
          .requireSpaceExists(owner, spaceId)
          .pipe(Effect.catchTags({ SqlError: sqlFailed }));
      }
    }
    const defaultRunner = yield* shared.selectDefaultBotRunner(template?.runnerPreference.drivers, {
      allowSilanModelFallback: !(input.suggestedProjects && input.suggestedProjects.length > 0),
    });
    if (!defaultRunner) {
      const card = yield* buildCodingProviderSetupCard(owner, {
        requestedBotName: input.name,
        ...(input.templateId === undefined ? {} : { requestedTemplateId: input.templateId }),
      });
      return { kind: "needsCodingProvider" as const, card };
    }
    const suggestedMemberships = (input.suggestedProjects ?? []).map(({ projectId, role }) => ({
      projectId,
      role,
      access: role === "reviewer" ? ("readOnly" as const) : ("workspaceWrite" as const),
      maxHelpers: role === "lead" ? 2 : 0,
    }));
    const suggestedSpaceMemberships: Array<SilanBotSuggestedSpaceMembership> = (
      input.suggestedSpaces ?? []
    ).map(({ spaceId, role }) => ({
      spaceId,
      role,
      access: role === "reviewer" ? ("readOnly" as const) : ("workspaceWrite" as const),
      maxHelpers: role === "lead" ? 2 : 0,
    }));
    if (
      boundSpaceId !== null &&
      !suggestedSpaceMemberships.some((entry) => entry.spaceId === boundSpaceId)
    ) {
      suggestedSpaceMemberships.push({
        spaceId: boundSpaceId,
        role: template?.defaultRole ?? "member",
        access: template?.defaultAccess ?? "workspaceWrite",
        maxHelpers: 0,
      });
    }
    const avatarSeed = input.avatarPresetId?.trim() || template?.avatarPresetId;
    const result = yield* registry.mutateBot(
      authorize,
      {
        commandId: input.commandId,
        change: {
          action: "propose",
          name: input.name,
          ...(avatarSeed ? { avatar: { seed: avatarSeed } } : {}),
          summary: input.summary,
          ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
          ...(template ? { templateId: template.id } : {}),
          tenancy: input.tenancy,
          ...(boundSpaceId === null ? {} : { spaceId: boundSpaceId }),
          defaultRunner,
          proposal: {
            rationale: input.rationale,
            sourceConversationId: input.conversationId,
            sourceRunId: input.runId,
            ...(template ? { templateId: template.id } : {}),
            suggestedMemberships,
            ...(suggestedSpaceMemberships.length > 0 ? { suggestedSpaceMemberships } : {}),
          },
        },
      },
      notify,
    );
    const draft: SilanBotProposalDraft = {
      botId: result.bot.id,
      revision: result.bot.revision,
      name: result.bot.name,
      avatar: result.bot.avatar,
      summary: result.bot.summary,
      instructions: result.bot.instructions,
      tenancy: result.bot.tenancy,
      spaceId: result.bot.spaceId ?? null,
      ...(result.bot.templateId === undefined ? {} : { templateId: result.bot.templateId }),
      defaultRunner: result.bot.defaultRunner,
      rationale: input.rationale,
      suggestedMemberships,
      ...(suggestedSpaceMemberships.length > 0 ? { suggestedSpaceMemberships } : {}),
    };
    return { kind: "proposed" as const, result, draft };
  });

  const createFromTemplate = Effect.fn("SilanBotService.createFromTemplate")(function* (
    authorize: Authorize,
    input: SilanCreateBotFromTemplateInput,
    notify: PublishBotEvent,
  ): Effect.fn.Return<SilanCreateBotFromTemplateResult, SilanBotRpcError> {
    const template = findSilanBotTemplate(input.templateId);
    if (!template) return yield* fail("templateNotFound");
    const locale = input.locale ?? "zh";
    const name = input.name ?? template.name[locale];
    const summary = input.summary ?? template.summary[locale];
    const instructions = input.instructions ?? template.instructions[locale];
    const avatar = input.avatar ?? { seed: template.avatarPresetId };
    const tenancy = input.tenancy ?? template.defaultTenancy;
    const boundSpaceId = input.spaceId ?? null;

    const prepare = Effect.gen(function* (): Effect.fn.Return<
      SilanBotRunner,
      SilanBotError | SilanAccessDeniedError
    > {
      yield* authorize;
      if (input.defaultRunner !== undefined) {
        yield* shared.validateReadyRunner(input.defaultRunner);
        return input.defaultRunner;
      }
      const picked = yield* shared.selectDefaultBotRunner(template.runnerPreference.drivers, {
        allowSilanModelFallback:
          template.defaultAccess === "readOnly" &&
          !(input.memberships && input.memberships.length > 0),
      });
      if (!picked) return yield* fail("providerUnavailable");
      return picked;
    });

    const committed = yield* store
      .commitBotCommand({
        authorize,
        operation: "createBotFromTemplate",
        commandId: input.commandId,
        fingerprint: [stableStringify(input)],
        codec: mutateBotReceiptCodec,
        revisionOf: ({ bot }) => bot.revision,
        prepare,
        mutate: Effect.fn("SilanBotService.createFromTemplate.apply")(
          function* (owner, now, preparedEffect) {
            const resolvedRunner = yield* preparedEffect;
            if (!resolvedRunner) return yield* fail("providerUnavailable");
            yield* shared.ensureScopeState(owner, now);

            const id =
              input.botId ??
              SilanBotId.make(`bot_${(yield* random.uuidV4()).replaceAll("-", "").slice(0, 16)}`);
            const existing = yield* shared.readBotRow(owner, id);
            if (existing) return yield* fail("invalidTransition");
            if (tenancy === "permanent" && boundSpaceId !== null) {
              return yield* fail("invalidTransition");
            }
            if (boundSpaceId !== null) {
              yield* shared.requireSpaceExists(owner, boundSpaceId);
            }
            if (tenancy !== "temporary" && input.categoryId) {
              const cats = yield* shared.readCategories(owner);
              if (!cats.some((cat) => cat.id === input.categoryId)) {
                return yield* fail("categoryNotFound");
              }
            }

            let createdSkillNoteId: SilanWorkObjectId | undefined;
            let skillNoteId: SilanWorkObjectId | null = null;
            if (input.createSkillNote !== false) {
              createdSkillNoteId = yield* prompts.createLinkedNote(
                owner,
                `${input.commandId}:${id}:skill`,
                `${name} · 专长与笔记`,
                instructions || summary,
              );
              skillNoteId = createdSkillNoteId;
            }

            const baseBot: SilanBot = {
              id,
              environmentId: owner.environmentId,
              ownerScope: owner.ownerScope,
              revision: SilanRevision.make(1),
              name,
              avatar,
              summary,
              instructions,
              source: "ownerCreated",
              tenancy,
              spaceId: boundSpaceId,
              templateId: template.id,
              originText: null,
              leaveAt: null,
              lifecycle: "active",
              holds: [],
              reportsTo: { kind: "silan" as const },
              defaultRunner: resolvedRunner,
              budgetPolicy: {
                maxConsecutiveFailures: SILAN_BOT_DEFAULT_MAX_FAILURES,
              },
              skillNoteId,
              categoryId: tenancy === "temporary" ? null : (input.categoryId ?? null),
              pinnedAt: null,
              sortOrder: Date.parse(now),
              proposal: null,
              createdAt: now,
              updatedAt: now,
            };
            const directConversationId =
              resolvedRunner.kind === "silanModel"
                ? yield* shared.ensureDirectConversationInTx(owner, baseBot, now)
                : undefined;
            const bot: SilanBot =
              directConversationId === undefined ? baseBot : { ...baseBot, directConversationId };
            yield* shared.writeBotRow(bot, 0);

            const memberships: SilanBotProjectMembership[] = [];
            for (const patch of input.memberships ?? []) {
              memberships.push(
                yield* shared.upsertMembershipRow(
                  owner,
                  patch.projectId,
                  bot.id,
                  patch,
                  "user",
                  now,
                ),
              );
            }
            const spaceMemberships: SilanBotSpaceMembership[] = [];
            const grantedSpaces = new Set<SilanSpaceId>();
            for (const patch of input.spaceMemberships ?? []) {
              if (grantedSpaces.has(patch.spaceId)) {
                return yield* fail("duplicateSpaceMembership");
              }
              if (boundSpaceId !== null && patch.spaceId !== boundSpaceId) {
                return yield* fail("crossSpaceForbidden");
              }
              yield* shared.requireSpaceExists(owner, patch.spaceId);
              spaceMemberships.push(
                yield* shared.upsertSpaceMembershipRow(
                  owner,
                  patch.spaceId,
                  bot.id,
                  patch,
                  "user",
                  now,
                ),
              );
              grantedSpaces.add(patch.spaceId);
            }
            if (boundSpaceId !== null && !grantedSpaces.has(boundSpaceId)) {
              spaceMemberships.push(
                yield* shared.upsertSpaceMembershipRow(
                  owner,
                  boundSpaceId,
                  bot.id,
                  { role: template.defaultRole, access: template.defaultAccess },
                  "user",
                  now,
                ),
              );
            }

            return {
              bot,
              memberships,
              spaceMemberships,
              ...(createdSkillNoteId === undefined ? {} : { createdSkillNoteId }),
            };
          },
        ),
      })
      .pipe(Effect.catchTags({ SqlError: Effect.die }));

    if (!committed.replayed) {
      yield* notify({
        type: "botsChanged",
        environmentId: committed.result.receipt.environmentId,
        ownerScope: committed.result.receipt.targetScope,
        sequence: committed.sequence,
        botIds: [committed.result.bot.id],
      });
    }
    return committed.result;
  });

  const createFromTemplateRun = Effect.fn("SilanBotService.createFromTemplateRun")(function* (
    authorize: Authorize,
    input: SilanCreateBotFromTemplateInput,
    notify: PublishBotEvent,
  ): Effect.fn.Return<SilanCreateFromTemplateRunResult, SilanBotRpcError> {
    const template = findSilanBotTemplate(input.templateId);
    if (!template) return yield* fail("templateNotFound");
    const owner = yield* authorize;
    if (input.defaultRunner === undefined) {
      const picked = yield* shared.selectDefaultBotRunner(template.runnerPreference.drivers, {
        allowSilanModelFallback:
          template.defaultAccess === "readOnly" &&
          !(input.memberships && input.memberships.length > 0),
      });
      if (!picked) {
        const locale = input.locale ?? "zh";
        const card = yield* buildCodingProviderSetupCard(owner, {
          requestedBotName: input.name ?? template.name[locale],
          requestedTemplateId: template.id,
        });
        return { kind: "needsCodingProvider" as const, card };
      }
    }
    const result = yield* createFromTemplate(authorize, input, notify);
    return { kind: "created" as const, result };
  });

  return {
    getRoster,
    listTemplates,
    buildCodingProviderSetupCard,
    proposeFromRun,
    createFromTemplateRun,
    createFromTemplate,
  };
}
