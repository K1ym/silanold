import { ProjectId, ThreadId } from "@t3tools/contracts";
import type {
  SilanCredentialApprovalDisclosure,
  SilanCredentialBinding,
} from "@t3tools/contracts/silan/credentials";
import {
  SILAN_BOT_MAX_DELEGATION_DEPTH,
  SilanLaunchBotThreadResult,
  type SilanBot,
  type SilanBotGroup,
  type SilanBotGroupId,
  type SilanBotProjectMembership,
  type SilanBotRunner,
  type SilanBotThreadAssignment,
  type SilanLaunchBotThreadInput,
  type SilanMutateBotGroupInput,
} from "@t3tools/contracts/silan/bots";
import {
  SilanRevision,
  type SilanSpaceId,
  type SilanSpaceMountId,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type {
  SilanReadWorkDiffInput,
  SilanReadWorkDiffResult,
  SilanWorkRpcError,
} from "@t3tools/contracts/silan/work";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { SilanOwner } from "../../foundation/SilanStore.ts";
import {
  evaluateBotLaunch,
  intersectBotAccess,
  normalizeMembershipPatch,
  type ApprovedBotLaunchPlan,
  type BotLaunchCaller,
} from "../SilanBotGovernance.ts";
import type * as SilanExecutionPort from "../port/SilanExecutionPort.ts";
import {
  isBlindReviewGroupChange,
  makeBlindReviewEngine,
  type PrepareGroupWorkReview,
} from "./blindReview.ts";
import {
  executeBotThreadLaunch,
  resolveUnspacedBotProjectTarget,
  validateBotLaunchCredentials,
} from "./botCredentials.ts";
import type { SilanBotGovernance } from "./botGovernance.ts";
import {
  formatBotGuidancePrompt,
  type BotPromptDisclosureSlice,
  type SilanBotPrompts,
} from "./botPrompts.ts";
import type { SilanBotShared } from "./botRunners.ts";
import {
  decodeAssignment,
  encodeAssignment,
  fail,
  sqlFailed,
  type Authorize,
  type PublishBotEvent,
  type SilanBotDeps,
  type ThreadStatus,
} from "./botShared.ts";
import type { SilanBotThreadSupervisor } from "./botThreadSupervisor.ts";
import { startLightGroupReply } from "./lightGroupReply.ts";
import { makeGroupCrud } from "./groupCrud.ts";

type ReadWorkDiff = (
  owner: SilanOwner,
  input: SilanReadWorkDiffInput,
) => Effect.Effect<SilanReadWorkDiffResult, SilanWorkRpcError>;

const launchThreadReceiptCodec = Schema.fromJsonString(SilanLaunchBotThreadResult);
const GROUP_DISCUSSION_DIR_SEGMENTS = ["silan", "group-discussions"] as const;

export function makeBotGroups(
  deps: SilanBotDeps,
  shared: SilanBotShared,
  prompts: SilanBotPrompts,
  _governance: SilanBotGovernance,
  supervisor: SilanBotThreadSupervisor,
) {
  const { store, sql, digest, lock, execution, spaces, config, fs, path, encoder } = deps;
  const { readActiveGroup, mutateGroup: mutateGroupCrud, stopBot } = makeGroupCrud(deps, shared);
  const { mutateBlindReview } = makeBlindReviewEngine(deps, shared, prompts);

  const mutateGroup = Effect.fn("SilanBotService.mutateGroup.dispatch")(function* (
    authorize: Authorize,
    input: SilanMutateBotGroupInput,
    notify: PublishBotEvent,
    readWorkDiff?: ReadWorkDiff,
  ) {
    if (!isBlindReviewGroupChange(input.change)) {
      return yield* mutateGroupCrud(authorize, { ...input, change: input.change }, notify);
    }
    const prepare: PrepareGroupWorkReview = Effect.fn("SilanBotService.prepareGroupWorkReview")(
      function* (authorize, change) {
        const { workId, headCommit } = change.subject;
        if (!readWorkDiff || !workId) return yield* fail("invalidTransition");
        const owner = yield* authorize;
        const group = yield* readActiveGroup(owner, change.groupId);
        if (!group) return yield* fail("groupNotFound");
        if (group.revision !== change.expectedRevision) return yield* fail("revisionConflict");
        const [work] = yield* sql`
          SELECT 1 FROM silan_work
          WHERE id = ${workId} AND environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope} AND principal_id = ${owner.principalId}
            AND status != 'revoked'
            AND (conversation_id = ${group.conversationId} OR space_id = ${group.spaceId ?? null})
        `;
        if (!work) return yield* fail("notFound");
        const page = yield* readWorkDiff(owner, {
          workId,
          maxBytes: 32_768,
          ...(headCommit === undefined ? {} : { headCommit }),
        }).pipe(Effect.mapError(() => fail("invalidTransition")));
        if (!page.diff) return yield* fail("invalidTransition");
        const label = page.truncated ? "Candidate patch (first page)" : "Candidate patch";
        return {
          headCommit: page.headCommit,
          patch: `${label}:
${page.diff}`,
        };
      },
      Effect.catchTags({ SqlError: sqlFailed }),
    );
    return yield* mutateBlindReview(authorize, { ...input, change: input.change }, notify, prepare);
  });

  const prepareGroupDiscussionDirectory = Effect.fn("SilanBotService.prepareGroupDiscussionDir")(
    function* (owner: SilanOwner, groupId: SilanBotGroupId) {
      if (!config || !fs || !path) {
        return yield* fail("launchFailed");
      }
      const discussionsRoot = yield* Effect.gen(function* () {
        let directory = yield* fs.realPath(config.baseDir);
        for (const segment of GROUP_DISCUSSION_DIR_SEGMENTS) {
          directory = path.join(directory, segment);
          yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
          const stat = yield* fs.lstat(directory);
          if (stat.type !== "Directory" || (yield* fs.realPath(directory)) !== directory) {
            return yield* fail("launchFailed");
          }
        }
        return directory;
      }).pipe(Effect.mapError(() => fail("launchFailed")));

      const groupHash = yield* digest.digestHex(
        Digest.sha256,
        encoder.encode(`${owner.environmentId}:${owner.ownerScope}:${groupId}`),
      );
      const groupDirectory = yield* Effect.gen(function* () {
        const candidate = path.join(discussionsRoot, `group-${groupHash.slice(0, 24)}`);
        yield* fs.makeDirectory(candidate, { recursive: true, mode: 0o700 });
        const stat = yield* fs.lstat(candidate);
        if (stat.type !== "Directory" || (yield* fs.realPath(candidate)) !== candidate) {
          return yield* fail("launchFailed");
        }
        return candidate;
      }).pipe(Effect.mapError(() => fail("launchFailed")));

      return {
        projectId: ProjectId.make(`silan-group-discuss:${owner.environmentId}`),
        directory: groupDirectory,
      };
    },
  );

  const launchBotThread = Effect.fn("SilanBotService.launchBotThread")(
    function* (authorize: Authorize, input: SilanLaunchBotThreadInput, notify: PublishBotEvent) {
      type PreparedLaunch = {
        readonly bot: SilanBot;
        readonly effectiveRunner: SilanBotRunner;
        readonly resolvedProjectId: ProjectId | null;
        readonly resolvedSpaceId: SilanSpaceId | null;
        readonly resolvedMountId: SilanSpaceMountId | null;
        readonly resolvedWorkspaceRoot: string | undefined;
        readonly resolvedProjectTitle: string;
        readonly discussionOnly: boolean;
        readonly discussionGroup: SilanBotGroup | undefined;
        readonly plan: ApprovedBotLaunchPlan;
        readonly workspaceStrategy: SilanExecutionPort.SilanThreadWorkspaceStrategy;
        readonly rulesNoteId: SilanWorkObjectId | null;
        readonly supportsMcpTools: boolean;
        readonly threadTitle: string;
        readonly credentialBindings: ReadonlyArray<SilanCredentialBinding> | undefined;
        readonly credentialDisclosures:
          | ReadonlyArray<SilanCredentialApprovalDisclosure>
          | undefined;
      };

      const prepare = Effect.gen(function* (): Effect.fn.Return<
        PreparedLaunch,
        ReturnType<typeof fail> | SilanAccessDeniedError
      > {
        const owner = yield* authorize;
        const botRow = yield* shared
          .readBotRow(owner, input.botId)
          .pipe(Effect.catchTags({ SqlError: sqlFailed }));
        if (!botRow) return yield* fail("notFound");
        const { bot } = botRow;

        const effectiveRunner = yield* shared
          .resolveScopedBotRunner(owner, bot, {
            explicitRunner: input.runner,
            groupId: input.groupId,
            conversationId: input.conversationId,
          })
          .pipe(Effect.catchTags({ SqlError: sqlFailed }));
        const light = effectiveRunner.kind === "silanModel";
        if (light) {
          if (
            !input.groupId ||
            !input.initialMessage?.trim() ||
            input.parentThreadId ||
            input.credentialBindings?.length ||
            !deps.modelDriver
          )
            return yield* fail("providerUnavailable");
        } else if (!execution?.available.threadLaunch) {
          return yield* fail("providerUnavailable");
        }
        const targetSpaceId = input.spaceId ?? null;
        let resolvedProjectId: ProjectId | undefined;
        let resolvedMountId: SilanSpaceMountId | null = null;
        let resolvedMountWorkspaceRoot: string | undefined;
        let resolvedMountTitle: string | undefined;
        let resolvedMountRepoRoot: string | null | undefined;
        let resolvedMountBaseRef: string | null | undefined;
        let discussionOnly = light;

        if (light) {
          if (bot.tenancy === "temporary" && bot.spaceId && bot.spaceId !== targetSpaceId)
            return yield* fail("crossSpaceForbidden");
        } else if (targetSpaceId !== null) {
          yield* shared
            .requireSpaceExists(owner, targetSpaceId)
            .pipe(Effect.catchTags({ SqlError: sqlFailed }));
          if (
            bot.tenancy === "temporary" &&
            bot.spaceId !== undefined &&
            bot.spaceId !== null &&
            bot.spaceId !== targetSpaceId
          ) {
            return yield* fail("crossSpaceForbidden");
          }
          if (!spaces) return yield* fail("failed");
          const resolved = yield* spaces.resolveSpaceMount(owner, {
            spaceId: targetSpaceId,
            mountId: input.mountId,
            projectId: input.projectId,
          });
          if (!resolved.ok) {
            if (
              resolved.reason === "mountRequired" &&
              input.groupId !== undefined &&
              input.mountId === undefined &&
              input.projectId === undefined
            ) {
              discussionOnly = true;
            } else {
              switch (resolved.reason) {
                case "mountRequired":
                  return yield* fail("mountRequired");
                case "ambiguousMount":
                  return yield* fail("ambiguousMount");
                case "mountMissing":
                  return yield* fail("mountMissing");
                case "crossSpaceForbidden":
                  return yield* fail("crossSpaceForbidden");
                default:
                  return yield* fail("projectNotFound");
              }
            }
          } else {
            if (resolved.mount.workspaceRoot === null) {
              return yield* fail("mountMissing");
            }
            resolvedProjectId = resolved.mount.projectId;
            resolvedMountId = resolved.mount.id;
            resolvedMountWorkspaceRoot = resolved.mount.workspaceRoot;
            resolvedMountTitle =
              resolved.mount.label ?? resolved.mount.repoTitle ?? resolved.mount.workspaceRoot;
            resolvedMountRepoRoot = resolved.mount.repoRoot;
            resolvedMountBaseRef = resolved.mount.currentBranch ?? resolved.mount.defaultBranch;
          }
        } else {
          if (input.mountId !== undefined) return yield* fail("crossSpaceForbidden");
          if (bot.tenancy === "temporary" && bot.spaceId !== undefined && bot.spaceId !== null) {
            return yield* fail("crossSpaceForbidden");
          }
          if (input.projectId === undefined) {
            if (input.groupId !== undefined) {
              discussionOnly = true;
            } else {
              return yield* fail("projectNotFound");
            }
          } else {
            resolvedProjectId = input.projectId;
          }
        }

        let discussionGroup: SilanBotGroup | undefined;
        let discussionGroupMemberRole: "lead" | "member" | "reviewer" | undefined;
        if (discussionOnly) {
          if (input.groupId === undefined) return yield* fail("groupNotFound");
          discussionGroup = yield* readActiveGroup(owner, input.groupId).pipe(
            Effect.catchTags({ SqlError: sqlFailed }),
          );
          if (!discussionGroup) return yield* fail("groupNotFound");
          if ((discussionGroup.spaceId ?? null) !== targetSpaceId) {
            return yield* fail("crossSpaceForbidden");
          }
          if (input.conversationId && input.conversationId !== discussionGroup.conversationId)
            return yield* fail("crossSpaceForbidden");
          const isGroupLead =
            discussionGroup.lead.kind === "bot" && discussionGroup.lead.botId === bot.id;
          const groupMember = discussionGroup.members.find((m) => m.botId === bot.id);
          if (!isGroupLead && !groupMember) {
            return yield* fail(targetSpaceId !== null ? "notSpaceMember" : "notProjectMember");
          }
          discussionGroupMemberRole = isGroupLead
            ? "lead"
            : groupMember?.role === "reviewer"
              ? "reviewer"
              : "member";
        }

        let projectTitle = discussionGroup?.title ?? "Group Discussion";
        let projectWorkspaceRoot: string | undefined;
        if (!discussionOnly) {
          if (targetSpaceId !== null) {
            if (resolvedProjectId === undefined || resolvedMountWorkspaceRoot === undefined) {
              return yield* fail("mountMissing");
            }
            projectTitle = resolvedMountTitle ?? projectTitle;
            projectWorkspaceRoot = resolvedMountWorkspaceRoot;
          } else {
            const target = yield* resolveUnspacedBotProjectTarget(deps, owner, resolvedProjectId);
            resolvedProjectId = target.projectId;
            resolvedMountId = target.mountId;
            projectTitle = target.projectTitle;
            projectWorkspaceRoot = target.workspaceRoot;
            resolvedMountRepoRoot = target.repoRoot;
            resolvedMountBaseRef = target.baseRef;
          }
        }

        const driver = yield* shared.validateReadyRunner(effectiveRunner, {
          requireRegistry: true,
        });

        const repoRoot =
          !discussionOnly && projectWorkspaceRoot !== undefined
            ? (resolvedMountRepoRoot ??
              (execution?.available.gitWorkflow
                ? yield* execution
                    .getRepositoryRoot(projectWorkspaceRoot)
                    .pipe(Effect.orElseSucceed(() => null))
                : null))
            : null;
        const isGitRepository = !discussionOnly && repoRoot !== null;

        const botsMap = yield* shared
          .readBotsMap(owner)
          .pipe(Effect.catchTags({ SqlError: sqlFailed }));
        let membership:
          | Pick<
              SilanBotProjectMembership,
              "role" | "access" | "whoCanAssign" | "maxHelpers" | "allowedActions"
            >
          | undefined = light
          ? normalizeMembershipPatch({
              role: discussionGroupMemberRole ?? "member",
              access: "readOnly",
            })
          : targetSpaceId !== null
            ? yield* shared
                .readSpaceMembership(owner, targetSpaceId, bot.id)
                .pipe(Effect.catchTags({ SqlError: sqlFailed }))
            : discussionOnly
              ? normalizeMembershipPatch({
                  role: discussionGroupMemberRole ?? "member",
                  access: "readOnly",
                })
              : yield* shared
                  .readMembership(owner, resolvedProjectId!, bot.id)
                  .pipe(Effect.catchTags({ SqlError: sqlFailed }));
        if (!membership && input.autoJoinRole && input.parentThreadId === undefined) {
          membership = normalizeMembershipPatch({
            role: input.autoJoinRole,
            ...(targetSpaceId !== null && input.autoJoinRole !== "lead"
              ? { whoCanAssign: "spaceLead" as const }
              : {}),
          });
        }

        let caller: BotLaunchCaller = { kind: "owner" };
        if (input.parentThreadId !== undefined) {
          const [parentRow] = yield* sql<{
            readonly parentThreadId: ThreadId | null;
            readonly delegationDepth: number;
            readonly json: string;
          }>`
            SELECT parent_thread_id AS parentThreadId, delegation_depth AS delegationDepth,
              assignment_json AS json
            FROM silan_bot_threads
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND thread_id = ${input.parentThreadId}
          `.pipe(Effect.catchTags({ SqlError: sqlFailed }));
          if (!parentRow) return yield* fail("notFound");
          const parent = yield* Effect.try({
            try: () => decodeAssignment(parentRow.json),
            catch: () => fail("failed"),
          });
          const parentBot = botsMap.get(parent.botId);
          if (!parentBot) return yield* fail("notFound");
          if (parentBot.lifecycle === "paused" || parentBot.holds.length > 0) {
            return yield* fail("botPaused");
          }
          if (parentBot.lifecycle !== "active") return yield* fail("botNotActive");
          if (targetSpaceId !== null && (parent.spaceId ?? null) !== targetSpaceId) {
            return yield* fail("crossSpaceForbidden");
          }
          if (targetSpaceId === null && !discussionOnly && parent.projectId !== resolvedProjectId) {
            return yield* fail("crossSpaceForbidden");
          }
          if (discussionOnly && parent.groupId !== input.groupId) {
            return yield* fail("crossSpaceForbidden");
          }
          if (
            parentRow.parentThreadId !== parent.parentThreadId ||
            !Number.isInteger(parentRow.delegationDepth) ||
            parentRow.delegationDepth < 0 ||
            !Number.isInteger(parent.delegationDepth) ||
            parent.delegationDepth < 0
          ) {
            return yield* fail("delegationDepthExceeded");
          }
          // Walk the host ancestor chain so tampered/stale delegation_depth values cannot bypass the fence.
          let walkedDepth = 0;
          const visitedAncestors = new Set<ThreadId>([input.parentThreadId]);
          let ancestorId: ThreadId | null = parentRow.parentThreadId;
          while (ancestorId !== null) {
            if (visitedAncestors.has(ancestorId)) {
              return yield* fail("delegationDepthExceeded");
            }
            visitedAncestors.add(ancestorId);
            walkedDepth += 1;
            if (walkedDepth >= SILAN_BOT_MAX_DELEGATION_DEPTH) {
              return yield* fail("delegationDepthExceeded");
            }
            const [ancestorRow] = yield* sql<{ readonly parentThreadId: ThreadId | null }>`
              SELECT parent_thread_id AS parentThreadId FROM silan_bot_threads
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND thread_id = ${ancestorId}
            `.pipe(Effect.catchTags({ SqlError: sqlFailed }));
            if (!ancestorRow) {
              return yield* fail("delegationDepthExceeded");
            }
            ancestorId = ancestorRow.parentThreadId;
          }
          const hostParentDepth = Math.max(
            parentRow.delegationDepth,
            parent.delegationDepth,
            walkedDepth,
          );
          const parentMembership =
            targetSpaceId !== null
              ? yield* shared
                  .readSpaceMembership(owner, targetSpaceId, parent.botId)
                  .pipe(Effect.catchTags({ SqlError: sqlFailed }))
              : discussionOnly
                ? discussionGroup &&
                  ((discussionGroup.lead.kind === "bot" &&
                    discussionGroup.lead.botId === parent.botId) ||
                    discussionGroup.members.some((m) => m.botId === parent.botId))
                  ? normalizeMembershipPatch({
                      role:
                        discussionGroup.lead.kind === "bot" &&
                        discussionGroup.lead.botId === parent.botId
                          ? "lead"
                          : "member",
                      access: "readOnly",
                    })
                  : undefined
                : yield* shared
                    .readMembership(owner, resolvedProjectId!, parent.botId)
                    .pipe(Effect.catchTags({ SqlError: sqlFailed }));
          if (!parentMembership) {
            return yield* fail(targetSpaceId !== null ? "notSpaceMember" : "notProjectMember");
          }
          const [helperCountRow] = yield* sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM silan_bot_threads
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND parent_thread_id = ${input.parentThreadId}
              AND status IN ('starting', 'running', 'needsYou')
          `.pipe(Effect.catchTags({ SqlError: sqlFailed }));
          if (
            !helperCountRow ||
            !Number.isInteger(helperCountRow.count) ||
            helperCountRow.count < 0
          ) {
            return yield* fail("failed");
          }
          caller = {
            kind: "parentBot",
            parentBotId: parent.botId,
            parentRoleInProject: parentMembership.role,
            parentDepth: hostParentDepth,
            parentEffectiveAccess: intersectBotAccess(
              parent.effectiveAccess,
              parentMembership.access,
            ),
            parentAllowedActions: parentMembership.allowedActions,
            activeHelpersCount: helperCountRow.count,
            parentMaxHelpers: parentMembership.maxHelpers,
          };
        }

        const settings = yield* shared.delegationSettings();
        const verdict = evaluateBotLaunch({
          bot,
          botsById: botsMap,
          membership,
          missingMembershipReason: targetSpaceId !== null ? "notSpaceMember" : "notProjectMember",
          requestedRole: input.roleInTask,
          caller,
          driver,
          isGitRepository,
          discussionOnly,
          delegationSettings: settings,
        });
        if (!verdict.ok) return yield* verdict.error;

        const { credentialBindings, credentialDisclosures } = light
          ? { credentialBindings: undefined, credentialDisclosures: undefined }
          : yield* validateBotLaunchCredentials(deps, {
              owner,
              bot,
              spaceId: targetSpaceId,
              projectId: resolvedProjectId ?? null,
              runner: effectiveRunner,
              callerKind: caller.kind,
              credentialBindings: input.credentialBindings,
              credentialApproval: input.credentialApproval,
            });

        let workspaceStrategy: SilanExecutionPort.SilanThreadWorkspaceStrategy = { type: "root" };
        if (discussionOnly && !light) {
          const workspace = yield* prepareGroupDiscussionDirectory(owner, input.groupId!);
          resolvedProjectId = workspace.projectId;
          workspaceStrategy = { type: "existing_worktree", worktreePath: workspace.directory };
        } else if (
          verdict.plan.requiresIsolatedWorktree &&
          projectWorkspaceRoot &&
          (execution?.available.gitWorkflow || resolvedMountBaseRef != null)
        ) {
          const currentBranch = execution?.available.gitWorkflow
            ? yield* execution
                .getCurrentBranch(projectWorkspaceRoot)
                .pipe(Effect.orElseSucceed(() => null))
            : null;
          const baseRef = input.baseRef ?? currentBranch ?? resolvedMountBaseRef ?? "HEAD";
          workspaceStrategy = {
            type: "worktree",
            baseRef,
            ...(input.branch === undefined ? {} : { branch: input.branch }),
            startFromOrigin: false,
          };
        }

        const [govRow] =
          targetSpaceId !== null
            ? yield* sql<{ readonly rulesNoteId: SilanWorkObjectId | null }>`
                SELECT rules_note_id AS rulesNoteId FROM silan_space_governance
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND space_id = ${targetSpaceId}
              `.pipe(Effect.catchTags({ SqlError: sqlFailed }))
            : discussionOnly
              ? [undefined]
              : yield* sql<{ readonly rulesNoteId: SilanWorkObjectId | null }>`
                  SELECT rules_note_id AS rulesNoteId FROM silan_project_governance
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND project_id = ${resolvedProjectId!}
                `.pipe(Effect.catchTags({ SqlError: sqlFailed }));

        const supportsMcpTools =
          effectiveRunner.kind === "codingCli" &&
          (yield* prompts.resolveExecutorSupportsMcp(effectiveRunner.instanceId));
        const threadTitle = input.title ?? `${bot.name} · ${projectTitle}`;
        return {
          bot,
          effectiveRunner,
          resolvedProjectId: resolvedProjectId ?? null,
          resolvedSpaceId: targetSpaceId,
          resolvedMountId,
          resolvedWorkspaceRoot: projectWorkspaceRoot,
          resolvedProjectTitle: projectTitle,
          discussionOnly,
          discussionGroup,
          plan: verdict.plan,
          workspaceStrategy,
          rulesNoteId: govRow?.rulesNoteId ?? null,
          supportsMcpTools,
          threadTitle,
          credentialBindings,
          credentialDisclosures,
        };
      });

      let launchInput: PreparedLaunch | undefined;
      let guidanceText: string | undefined;
      let allocatedThreadId: ThreadId | undefined;
      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "launchBotThread",
        commandId: input.commandId,
        fingerprint: [
          input.botId,
          input.spaceId ?? null,
          input.mountId ?? null,
          input.projectId ?? null,
          input.runner ?? null,
          input.title ?? null,
          input.initialMessage ?? null,
          input.roleInTask ?? null,
          input.parentThreadId ?? null,
          input.groupId ?? null,
          input.conversationId ?? null,
          input.autoJoinRole ?? null,
          input.baseRef ?? null,
          input.branch ?? null,
          input.credentialBindings ?? null,
          input.credentialApproval ?? null,
        ],
        codec: launchThreadReceiptCodec,
        revisionOf: () => SilanRevision.make(1),
        prepare,
        mutate: Effect.fn("SilanBotService.launchBotThread.apply")(
          function* (owner, now, preparedEffect) {
            const prepared = yield* preparedEffect;
            if (!prepared) return yield* fail("failed");
            launchInput = prepared;
            yield* shared.ensureScopeState(owner, now);

            if (
              prepared.resolvedSpaceId !== null &&
              prepared.effectiveRunner.kind === "codingCli"
            ) {
              const existingMembership = yield* shared.readSpaceMembership(
                owner,
                prepared.resolvedSpaceId,
                input.botId,
              );
              if (!existingMembership) {
                if (!input.autoJoinRole || input.parentThreadId !== undefined) {
                  return yield* fail("notSpaceMember");
                }
                yield* shared.upsertSpaceMembershipRow(
                  owner,
                  prepared.resolvedSpaceId,
                  input.botId,
                  { role: input.autoJoinRole },
                  "user",
                  now,
                );
              }
            } else if (!prepared.discussionOnly && prepared.resolvedProjectId) {
              const existingMembership = yield* shared.readMembership(
                owner,
                prepared.resolvedProjectId,
                input.botId,
              );
              if (!existingMembership) {
                if (!input.autoJoinRole || input.parentThreadId !== undefined) {
                  return yield* fail("notProjectMember");
                }
                yield* shared.upsertMembershipRow(
                  owner,
                  prepared.resolvedProjectId,
                  input.botId,
                  { role: input.autoJoinRole },
                  "user",
                  now,
                );
              }
            }

            const threadHash = yield* digest.digestHex(
              Digest.sha256,
              encoder.encode(`silan-bot-thread:${owner.environmentId}:${input.commandId}`),
            );
            const threadId = ThreadId.make(`silan-bot:${threadHash.slice(0, 24)}`);
            allocatedThreadId = threadId;
            const headline = (input.title ?? input.initialMessage ?? prepared.threadTitle)
              .trim()
              .slice(0, 240);
            const assignment: SilanBotThreadAssignment = {
              threadId,
              botId: input.botId,
              spaceId: prepared.resolvedSpaceId,
              mountId: prepared.resolvedMountId,
              projectId: prepared.resolvedProjectId,
              ...(prepared.effectiveRunner.kind === "silanModel" && input.initialMessage
                ? { groupPrompt: input.initialMessage }
                : {}),
              runner: prepared.effectiveRunner,
              roleInTask: prepared.plan.roleInTask,
              parentThreadId: input.parentThreadId ?? null,
              delegationDepth: prepared.plan.delegationDepth,
              effectiveAccess: prepared.plan.effectiveAccess,
              workId: null,
              groupId: input.groupId ?? null,
              conversationId: input.conversationId ?? null,
              headline: headline.length > 0 ? headline : null,
              ...(prepared.credentialBindings === undefined
                ? {}
                : { credentialBindings: prepared.credentialBindings }),
              ...(prepared.credentialDisclosures === undefined
                ? {}
                : { credentialDisclosures: prepared.credentialDisclosures }),
              createdAt: now,
              updatedAt: now,
            };
            const disclosure: BotPromptDisclosureSlice | undefined =
              input.initialMessage === undefined
                ? undefined
                : yield* prompts.loadBotPromptDisclosure(owner, {
                    bot: prepared.bot,
                    spaceId: prepared.resolvedSpaceId,
                    threadId,
                    query: input.initialMessage,
                    projectRulesNoteId: prepared.rulesNoteId,
                  });
            guidanceText =
              input.initialMessage === undefined
                ? undefined
                : formatBotGuidancePrompt({
                    bot: prepared.bot,
                    roleInTask: prepared.plan.roleInTask,
                    discussionOnly: prepared.discussionOnly,
                    groupTitle: prepared.discussionGroup?.title,
                    groupGoal: prepared.discussionGroup?.goal,
                    disclosure,
                    supportsMcpTools: prepared.supportsMcpTools,
                    taskQuery: input.initialMessage,
                    userText: input.initialMessage,
                  });
            const initialStatus: ThreadStatus =
              guidanceText !== undefined ? "starting" : "completed";
            yield* sql`
              INSERT INTO silan_bot_threads (
                environment_id, owner_scope, thread_id, bot_id, space_id, mount_id, project_id, role_in_task,
                parent_thread_id, delegation_depth, effective_access, work_id, group_id,
                conversation_id, status, provider_sequence, run_id, headline, assignment_json,
                created_at, updated_at
              ) VALUES (
                ${owner.environmentId}, ${owner.ownerScope}, ${threadId}, ${assignment.botId},
                ${prepared.resolvedSpaceId}, ${prepared.resolvedMountId},
                ${assignment.projectId}, ${assignment.roleInTask}, ${assignment.parentThreadId},
                ${assignment.delegationDepth}, ${assignment.effectiveAccess}, NULL,
                ${assignment.groupId}, ${assignment.conversationId}, ${initialStatus}, 0, NULL,
                ${assignment.headline}, ${encodeAssignment(assignment)}, ${now}, ${now}
              )
            `;
            if (disclosure) {
              yield* prompts.recordPromptDisclosureAccesses(owner, disclosure, {
                botId: assignment.botId,
                spaceId: prepared.resolvedSpaceId,
                threadId,
                conversationId: assignment.conversationId,
              });
            }
            return {
              threadId,
              assignment,
              escalationTarget: prepared.plan.escalationTarget,
              escalationWarning: prepared.plan.escalationWarning,
            };
          },
        ),
      });

      if (committed.replayed) return committed.result;
      const owner = yield* authorize;

      if (launchInput?.effectiveRunner.kind === "silanModel" && guidanceText && deps.modelDriver) {
        yield* startLightGroupReply(
          deps,
          shared,
          owner,
          committed.result.assignment,
          deps.modelDriver,
          guidanceText,
          notify,
        );
      } else if (
        launchInput?.effectiveRunner.kind === "codingCli" &&
        launchInput.resolvedProjectId &&
        allocatedThreadId
      ) {
        yield* executeBotThreadLaunch(deps, shared, {
          owner,
          threadId: allocatedThreadId,
          bot: launchInput.bot,
          effectiveRunner: launchInput.effectiveRunner,
          resolvedProjectId: launchInput.resolvedProjectId,
          resolvedSpaceId: launchInput.resolvedSpaceId,
          resolvedMountId: launchInput.resolvedMountId,
          resolvedWorkspaceRoot: launchInput.resolvedWorkspaceRoot,
          resolvedProjectTitle: launchInput.resolvedProjectTitle,
          discussionOnly: launchInput.discussionOnly,
          plan: launchInput.plan,
          workspaceStrategy: launchInput.workspaceStrategy,
          threadTitle: launchInput.threadTitle,
          guidanceText,
          credentialBindings: launchInput.credentialBindings,
          notify,
        });

        if (guidanceText !== undefined) {
          yield* supervisor.followPathBThread(owner, allocatedThreadId, 0, notify);
        }
      }

      yield* shared.publishActivityForBot(owner, input.botId, notify);
      return committed.result;
    },
    (effect, _authorize, input) =>
      lock.withLock(
        `launch:${input.botId}`,
        Effect.uninterruptible(effect.pipe(Effect.catchTags({ SqlError: sqlFailed }))),
      ),
  );

  return {
    mutateGroup,
    launchBotThread,
    stopBot,
  };
}
