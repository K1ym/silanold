import {
  CommandId,
  ProjectId,
  type ProviderInstanceId,
  type RunId,
  type RuntimeRequestId,
  type ThreadId,
} from "@t3tools/contracts";
import type { SilanExecutionProviderRequestKind } from "@t3tools/contracts/silan/execution";
import { type SilanDelegationSettings } from "@t3tools/contracts/settings";
import {
  SilanBotDecisionId,
  SilanDecideBotRequestResult,
  SilanSetProjectGovernanceResult,
  SilanSetSpaceGovernanceResult,
  type SilanBotAccessLevel,
  type SilanBotDecision,
  type SilanBotGroupId,
  type SilanBotId,
  type SilanBotProjectMembership,
  type SilanBotThreadAssignment,
  type SilanBotThreadRole,
  type SilanDecideBotRequestInput,
  type SilanProjectGovernanceSummary,
  type SilanSetProjectGovernanceInput,
  type SilanSetSpaceGovernanceInput,
  type SilanSpaceGovernanceSummary,
} from "@t3tools/contracts/silan/bots";
import {
  SilanRevision,
  type SilanSpaceId,
  type SilanSpaceMountId,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { SilanOwner } from "../../foundation/SilanStore.ts";
import {
  evaluateBotLaunch,
  evaluateOrgChain,
  evaluateRuntimeRequest,
  intersectBotAccess,
} from "../SilanBotGovernance.ts";
import {
  formatBotGuidancePrompt,
  type BotPromptDisclosureSlice,
  type SilanBotPrompts,
} from "./botPrompts.ts";
import type { SilanBotShared } from "./botRunners.ts";
import {
  GROUP_DISCUSSION_PROJECT_TITLE,
  decodeDecision,
  decodeMembership,
  decodeSpaceMembership,
  encodeAssignment,
  fail,
  nextRevision,
  sqlFailed,
  type Authorize,
  type PublishBotEvent,
  type SilanBotDeps,
  type ThreadStatus,
} from "./botShared.ts";

const GROUP_DISCUSSION_DIR_SEGMENTS = ["silan", "group-discussions"] as const;

const setProjectGovReceiptCodec = Schema.fromJsonString(SilanSetProjectGovernanceResult);
const setSpaceGovReceiptCodec = Schema.fromJsonString(SilanSetSpaceGovernanceResult);
const decideRequestReceiptCodec = Schema.fromJsonString(SilanDecideBotRequestResult);

export function makeBotGovernance(
  deps: SilanBotDeps,
  shared: SilanBotShared,
  prompts: SilanBotPrompts,
) {
  const { store, notes, sql, random, digest, execution, config, fs, path, encoder } = deps;

  const setProjectGovernance = Effect.fn("SilanBotService.setProjectGovernance")(
    function* (
      authorize: Authorize,
      input: SilanSetProjectGovernanceInput,
      notify: PublishBotEvent,
    ) {
      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "setProjectGovernance",
        commandId: input.commandId,
        fingerprint: [
          input.projectId,
          input.expectedRevision ?? null,
          stableStringify(input.lead ?? null),
          input.rulesNoteId ?? null,
          input.ensureRulesNote ?? false,
          stableStringify(input.memberships ?? []),
        ],
        codec: setProjectGovReceiptCodec,
        revisionOf: ({ governance }) => governance.revision,
        mutate: Effect.fn("SilanBotService.setProjectGovernance.apply")(function* (owner, now) {
          yield* shared.ensureScopeState(owner, now);
          const [existing] = yield* sql<{
            readonly revision: SilanRevision;
            readonly leadKind: "silan" | "bot";
            readonly leadBotId: SilanBotId | null;
            readonly rulesNoteId: SilanWorkObjectId | null;
          }>`
              SELECT revision, lead_kind AS leadKind, lead_bot_id AS leadBotId,
                rules_note_id AS rulesNoteId
              FROM silan_project_governance
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND project_id = ${input.projectId}
            `;
          if (
            input.expectedRevision !== undefined &&
            existing !== undefined &&
            existing.revision !== input.expectedRevision
          ) {
            return yield* fail("revisionConflict");
          }
          const nextLead =
            input.lead ??
            (existing?.leadKind === "bot" && existing.leadBotId !== null
              ? { kind: "bot" as const, botId: existing.leadBotId }
              : { kind: "silan" as const });

          if (nextLead.kind === "bot") {
            const leadRow = yield* shared.readBotRow(owner, nextLead.botId);
            if (!leadRow) return yield* fail("notFound");
            if (leadRow.bot.lifecycle === "archived" || leadRow.bot.tenancy === "temporary") {
              return yield* fail("roleForbidden");
            }
          }

          let createdRulesNoteId: SilanWorkObjectId | undefined;
          let rulesNoteId =
            input.rulesNoteId !== undefined ? input.rulesNoteId : (existing?.rulesNoteId ?? null);
          if (rulesNoteId !== null && input.rulesNoteId !== undefined) {
            const pinned = yield* notes.pinReference(owner, {
              kind: "note",
              objectId: rulesNoteId,
            });
            if (pinned === undefined) return yield* fail("noteNotFound");
          }
          if (input.ensureRulesNote && rulesNoteId === null) {
            const titles = yield* shared.readProjectTitles();
            const projectTitle = titles.get(input.projectId) ?? input.projectId;
            createdRulesNoteId = yield* prompts.createLinkedNote(
              owner,
              `${input.commandId}:${input.projectId}:rules`,
              `${projectTitle} · 规则和记录`,
            );
            rulesNoteId = createdRulesNoteId;
          }

          const revision = existing ? nextRevision(existing.revision) : SilanRevision.make(1);
          yield* sql`
              INSERT INTO silan_project_governance (
                environment_id, owner_scope, project_id, revision, lead_kind, lead_bot_id,
                rules_note_id, updated_at
              ) VALUES (
                ${owner.environmentId}, ${owner.ownerScope}, ${input.projectId}, ${revision},
                ${nextLead.kind}, ${nextLead.kind === "bot" ? nextLead.botId : null},
                ${rulesNoteId}, ${now}
              )
              ON CONFLICT (environment_id, owner_scope, project_id) DO UPDATE SET
                revision = excluded.revision,
                lead_kind = excluded.lead_kind,
                lead_bot_id = excluded.lead_bot_id,
                rules_note_id = excluded.rules_note_id,
                updated_at = excluded.updated_at
            `;

          for (const mutation of input.memberships ?? []) {
            if (mutation.operation === "remove") {
              yield* sql`
                  DELETE FROM silan_bot_project_memberships
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND project_id = ${input.projectId}
                    AND bot_id = ${mutation.botId}
                `;
            } else {
              const botRow = yield* shared.readBotRow(owner, mutation.botId);
              if (!botRow) return yield* fail("notFound");
              yield* shared.upsertMembershipRow(
                owner,
                input.projectId,
                mutation.botId,
                mutation,
                "user",
                now,
              );
            }
          }

          // A Bot designated as project lead automatically holds lead membership in the project.
          if (nextLead.kind === "bot") {
            const currentLeadMembership = yield* shared.readMembership(
              owner,
              input.projectId,
              nextLead.botId,
            );
            if (!currentLeadMembership || currentLeadMembership.role !== "lead") {
              yield* shared.upsertMembershipRow(
                owner,
                input.projectId,
                nextLead.botId,
                {
                  role: "lead",
                  ...(currentLeadMembership
                    ? {
                        access:
                          currentLeadMembership.access === "readOnly"
                            ? "workspaceWrite"
                            : currentLeadMembership.access,
                        maxHelpers: Math.max(currentLeadMembership.maxHelpers, 4),
                        allowedActions: currentLeadMembership.allowedActions,
                      }
                    : {}),
                },
                "user",
                now,
              );
            }
          }

          const memberRows = yield* sql<{ readonly json: string }>`
              SELECT membership_json AS json FROM silan_bot_project_memberships
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND project_id = ${input.projectId}
              ORDER BY bot_id ASC
            `;
          const governance: SilanProjectGovernanceSummary = {
            environmentId: owner.environmentId,
            ownerScope: owner.ownerScope,
            projectId: input.projectId,
            revision,
            lead: nextLead,
            rulesNoteId,
            updatedAt: now,
            memberships: memberRows.map(({ json }) => decodeMembership(json)),
          };
          return {
            governance,
            ...(createdRulesNoteId === undefined ? {} : { createdRulesNoteId }),
          };
        }),
      });
      if (!committed.replayed) {
        yield* notify({
          type: "botsChanged",
          environmentId: committed.result.receipt.environmentId,
          ownerScope: committed.result.receipt.targetScope,
          sequence: committed.sequence,
        });
      }
      return committed.result;
    },
    Effect.catchTags({ SqlError: sqlFailed }),
  );

  const setSpaceGovernance = Effect.fn("SilanBotService.setSpaceGovernance")(
    function* (authorize: Authorize, input: SilanSetSpaceGovernanceInput, notify: PublishBotEvent) {
      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "setSpaceGovernance",
        commandId: input.commandId,
        fingerprint: [
          input.spaceId,
          input.expectedRevision ?? null,
          stableStringify(input.lead ?? null),
          input.rulesNoteId ?? null,
          input.ensureRulesNote ?? false,
          stableStringify(input.memberships ?? []),
        ],
        codec: setSpaceGovReceiptCodec,
        revisionOf: ({ governance }) => governance.revision,
        mutate: Effect.fn("SilanBotService.setSpaceGovernance.apply")(function* (owner, now) {
          yield* shared.ensureScopeState(owner, now);
          const space = yield* shared.requireSpaceExists(owner, input.spaceId);
          const [existing] = yield* sql<{
            readonly revision: SilanRevision;
            readonly leadKind: "silan" | "bot";
            readonly leadBotId: SilanBotId | null;
            readonly rulesNoteId: SilanWorkObjectId | null;
          }>`
              SELECT revision, lead_kind AS leadKind, lead_bot_id AS leadBotId,
                rules_note_id AS rulesNoteId
              FROM silan_space_governance
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND space_id = ${input.spaceId}
            `;
          if (
            input.expectedRevision !== undefined &&
            existing !== undefined &&
            existing.revision !== input.expectedRevision
          ) {
            return yield* fail("revisionConflict");
          }
          const nextLead =
            input.lead ??
            (existing?.leadKind === "bot" && existing.leadBotId !== null
              ? { kind: "bot" as const, botId: existing.leadBotId }
              : { kind: "silan" as const });

          if (nextLead.kind === "bot") {
            const leadRow = yield* shared.readBotRow(owner, nextLead.botId);
            if (!leadRow) return yield* fail("notFound");
            if (leadRow.bot.lifecycle === "archived" || leadRow.bot.tenancy === "temporary") {
              return yield* fail("roleForbidden");
            }
          }

          let createdRulesNoteId: SilanWorkObjectId | undefined;
          let rulesNoteId =
            input.rulesNoteId !== undefined ? input.rulesNoteId : (existing?.rulesNoteId ?? null);
          if (rulesNoteId !== null && input.rulesNoteId !== undefined) {
            const pinned = yield* notes.pinReference(owner, {
              kind: "note",
              objectId: rulesNoteId,
            });
            if (pinned === undefined) return yield* fail("noteNotFound");
          }
          if (input.ensureRulesNote && rulesNoteId === null) {
            createdRulesNoteId = yield* prompts.createLinkedNote(
              owner,
              `${input.commandId}:${input.spaceId}:rules`,
              `${space.title} · 规则和记录`,
              undefined,
              input.spaceId,
            );
            rulesNoteId = createdRulesNoteId;
          }

          const revision = existing ? nextRevision(existing.revision) : SilanRevision.make(1);
          yield* sql`
              INSERT INTO silan_space_governance (
                environment_id, owner_scope, space_id, revision, lead_kind, lead_bot_id,
                rules_note_id, updated_at
              ) VALUES (
                ${owner.environmentId}, ${owner.ownerScope}, ${input.spaceId}, ${revision},
                ${nextLead.kind}, ${nextLead.kind === "bot" ? nextLead.botId : null},
                ${rulesNoteId}, ${now}
              )
              ON CONFLICT (environment_id, owner_scope, space_id) DO UPDATE SET
                revision = excluded.revision,
                lead_kind = excluded.lead_kind,
                lead_bot_id = excluded.lead_bot_id,
                rules_note_id = excluded.rules_note_id,
                updated_at = excluded.updated_at
            `;

          for (const mutation of input.memberships ?? []) {
            if (mutation.operation === "remove") {
              yield* sql`
                  DELETE FROM silan_space_bot_memberships
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND space_id = ${input.spaceId}
                    AND bot_id = ${mutation.botId}
                `;
            } else {
              const botRow = yield* shared.readBotRow(owner, mutation.botId);
              if (!botRow) return yield* fail("notFound");
              if (
                botRow.bot.tenancy === "temporary" &&
                botRow.bot.spaceId !== undefined &&
                botRow.bot.spaceId !== null &&
                botRow.bot.spaceId !== input.spaceId
              ) {
                return yield* fail("crossSpaceForbidden");
              }
              yield* shared.upsertSpaceMembershipRow(
                owner,
                input.spaceId,
                mutation.botId,
                mutation,
                "user",
                now,
              );
            }
          }

          if (nextLead.kind === "bot") {
            const currentLeadMembership = yield* shared.readSpaceMembership(
              owner,
              input.spaceId,
              nextLead.botId,
            );
            if (!currentLeadMembership || currentLeadMembership.role !== "lead") {
              yield* shared.upsertSpaceMembershipRow(
                owner,
                input.spaceId,
                nextLead.botId,
                {
                  role: "lead",
                  ...(currentLeadMembership
                    ? {
                        access:
                          currentLeadMembership.access === "readOnly"
                            ? "workspaceWrite"
                            : currentLeadMembership.access,
                        maxHelpers: Math.max(currentLeadMembership.maxHelpers, 4),
                        allowedActions: currentLeadMembership.allowedActions,
                      }
                    : {}),
                },
                "user",
                now,
              );
            }
          }

          const memberRows = yield* sql<{ readonly json: string }>`
              SELECT membership_json AS json FROM silan_space_bot_memberships
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND space_id = ${input.spaceId}
              ORDER BY bot_id ASC
            `;
          const governance: SilanSpaceGovernanceSummary = {
            environmentId: owner.environmentId,
            ownerScope: owner.ownerScope,
            spaceId: input.spaceId,
            revision,
            lead: nextLead,
            rulesNoteId,
            updatedAt: now,
            memberships: memberRows.map(({ json }) => decodeSpaceMembership(json)),
          };
          return {
            governance,
            ...(createdRulesNoteId === undefined ? {} : { createdRulesNoteId }),
          };
        }),
      });
      if (!committed.replayed) {
        yield* notify({
          type: "botsChanged",
          environmentId: committed.result.receipt.environmentId,
          ownerScope: committed.result.receipt.targetScope,
          sequence: committed.sequence,
        });
      }
      return committed.result;
    },
    Effect.catchTags({ SqlError: sqlFailed }),
  );

  const ensureGroupDiscussionWorkspace = Effect.fn(
    "SilanBotService.ensureGroupDiscussionWorkspace",
  )(function* (owner: SilanOwner, groupId: SilanBotGroupId) {
    if (!config || !fs || !path || !execution?.available.projects) {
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

    const internalProjectId = ProjectId.make(`silan-group-discuss:${owner.environmentId}`);
    const bootstrapped = yield* execution
      .bootstrapProject({
        commandId: CommandId.make(`silan-group-discuss:project:${owner.environmentId}`),
        projectId: internalProjectId,
        title: GROUP_DISCUSSION_PROJECT_TITLE,
        workspaceRoot: discussionsRoot,
      })
      .pipe(
        Effect.catchTags({
          SilanExecutionProjectConflictError: (conflict) =>
            Effect.succeed({
              project: { id: conflict.conflictingProjectId, archivedAt: null as string | null },
              created: false,
            }),
        }),
        Effect.mapError(() => fail("launchFailed")),
      );

    if (
      bootstrapped.created ||
      ("archivedAt" in bootstrapped.project && bootstrapped.project.archivedAt === null)
    ) {
      yield* execution
        .updateProject({
          commandId: CommandId.make(`silan-group-discuss:archive:${bootstrapped.project.id}`),
          projectId: bootstrapped.project.id,
          archived: true,
        })
        .pipe(Effect.ignore);
    }

    return {
      projectId: bootstrapped.project.id,
      directory: groupDirectory,
    };
  });

  const evaluateAndRecordThreadRequest = Effect.fn(
    "SilanBotService.evaluateAndRecordThreadRequest",
  )(function* (input: {
    readonly owner: SilanOwner;
    readonly botId: SilanBotId;
    readonly projectId: ProjectId | null;
    readonly threadId: ThreadId;
    readonly workId: SilanWorkId | null;
    readonly roleInTask: SilanBotThreadRole;
    readonly effectiveAccess: SilanBotAccessLevel;
    readonly requestId: RuntimeRequestId;
    readonly requestKind: SilanExecutionProviderRequestKind | "user-input";
    readonly prompt: string;
    readonly instanceId?: string | undefined;
    readonly directory?: string | undefined;
    readonly at: string;
    /** Path A sets false so pendingUser stays solely on SilanWork without double-counting. */
    readonly persistStepUpDecision: boolean;
  }) {
    const [existing] = yield* sql<{ readonly json: string }>`
      SELECT decision_json AS json FROM silan_bot_decisions
      WHERE environment_id = ${input.owner.environmentId}
        AND owner_scope = ${input.owner.ownerScope}
        AND thread_id = ${input.threadId}
        AND runtime_request_id = ${input.requestId}
      LIMIT 1
    `;
    if (existing) {
      const prior = decodeDecision(existing.json);
      return {
        verdict:
          prior.verdict === "silanApproved" || prior.verdict === "userApproved"
            ? ("allow" as const)
            : prior.verdict === "silanDenied" || prior.verdict === "userDenied"
              ? ("deny" as const)
              : ("stepUp" as const),
        decision: prior,
      };
    }

    const fallbackKind =
      input.requestKind === "user-input"
        ? ("clarification" as const)
        : input.requestKind === "file-change"
          ? ("fileChange" as const)
          : input.requestKind === "command"
            ? ("command" as const)
            : ("delegation" as const);

    const botRow = yield* shared.readBotRow(input.owner, input.botId).pipe(Effect.option);
    if (Option.isNone(botRow) || !botRow.value) {
      yield* shared.respondToRuntimeRequest(input.threadId, input.requestId, fallbackKind, false);
      return { verdict: "deny" as const, decision: undefined };
    }
    const membershipOption =
      input.projectId === null
        ? Option.some(undefined)
        : yield* shared
            .readMembership(input.owner, input.projectId, input.botId)
            .pipe(Effect.option);
    if (Option.isNone(membershipOption)) {
      yield* shared.respondToRuntimeRequest(input.threadId, input.requestId, fallbackKind, false);
      return { verdict: "deny" as const, decision: undefined };
    }
    const membership = membershipOption.value;
    const settingsOption = yield* shared.delegationSettings().pipe(Effect.option);
    if (Option.isNone(settingsOption)) {
      yield* shared.respondToRuntimeRequest(input.threadId, input.requestId, fallbackKind, false);
      return { verdict: "deny" as const, decision: undefined };
    }
    const settings = settingsOption.value;

    const effectiveRoleInTask: SilanBotThreadRole =
      membership?.role === "reviewer" ? "reviewer" : input.roleInTask;
    const effectiveAccess: SilanBotAccessLevel =
      membership === undefined
        ? input.effectiveAccess
        : intersectBotAccess(input.effectiveAccess, membership.access);

    const judged = evaluateRuntimeRequest({
      bot: botRow.value.bot,
      roleInTask: effectiveRoleInTask,
      effectiveAccess,
      allowedActions: membership?.allowedActions,
      requestKind: input.requestKind,
      prompt: input.prompt,
      instanceId: input.instanceId,
      directory: input.directory,
      delegationSettings: settings,
    });

    if (judged.verdict === "stepUp" && !input.persistStepUpDecision) {
      return { verdict: "stepUp" as const, decision: undefined };
    }

    const decisionId = SilanBotDecisionId.make(
      `bdec_${(yield* random.uuidV4()).replaceAll("-", "").slice(0, 20)}`,
    );
    const verdict =
      judged.verdict === "allow"
        ? ("silanApproved" as const)
        : judged.verdict === "deny"
          ? ("silanDenied" as const)
          : ("pendingUser" as const);
    const decision: SilanBotDecision = {
      id: decisionId,
      environmentId: input.owner.environmentId,
      ownerScope: input.owner.ownerScope,
      botId: input.botId,
      projectId: input.projectId,
      threadId: input.threadId,
      workId: input.workId,
      runtimeRequestId: input.requestId,
      kind: judged.kind,
      prompt: input.prompt.slice(0, 1_000) || judged.kind,
      verdict,
      reason: judged.reason.slice(0, 240),
      canUndo: false,
      createdAt: input.at,
      decidedAt: verdict === "pendingUser" ? null : input.at,
    };
    yield* sql.withTransaction(shared.recordDecisionRow(decision));

    if (judged.verdict === "allow") {
      yield* shared.respondToRuntimeRequest(input.threadId, input.requestId, judged.kind, true);
    } else if (judged.verdict === "deny") {
      yield* shared.respondToRuntimeRequest(input.threadId, input.requestId, judged.kind, false);
    }
    return { verdict: judged.verdict, decision };
  });

  const decideBotRequest = Effect.fn("SilanBotService.decideBotRequest")(
    function* (authorize: Authorize, input: SilanDecideBotRequestInput, notify: PublishBotEvent) {
      let runtimeAction:
        | {
            readonly threadId: ThreadId;
            readonly requestId: RuntimeRequestId;
            readonly kind: SilanBotDecision["kind"];
            readonly approve: boolean;
          }
        | undefined;

      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "decideBotRequest",
        commandId: input.commandId,
        fingerprint: [input.decisionId, input.decision, input.reason ?? null],
        codec: decideRequestReceiptCodec,
        revisionOf: () => SilanRevision.make(1),
        mutate: Effect.fn("SilanBotService.decideBotRequest.apply")(function* (owner, now) {
          const [existingRow] = yield* sql<{ readonly json: string }>`
              SELECT decision_json AS json FROM silan_bot_decisions
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND decision_id = ${input.decisionId}
            `;
          if (!existingRow) return yield* fail("decisionNotFound");
          const current = decodeDecision(existingRow.json);

          if (input.decision === "undo") {
            if (!current.canUndo || current.verdict === "undone") {
              return yield* fail("cannotUndo");
            }
            const undone: SilanBotDecision = {
              ...current,
              verdict: "undone",
              reason: input.reason ?? current.reason,
              canUndo: false,
              decidedAt: now,
            };
            yield* shared.recordDecisionRow(undone);
            return { decision: undone };
          }

          if (current.verdict !== "pendingUser") return yield* fail("invalidTransition");
          const approve = input.decision === "approve";
          const updated: SilanBotDecision = {
            ...current,
            verdict: approve ? "userApproved" : "userDenied",
            reason: input.reason ?? current.reason,
            decidedAt: now,
          };
          yield* shared.recordDecisionRow(updated);
          yield* sql`
              UPDATE silan_bot_threads
              SET status = CASE WHEN status = 'needsYou' THEN 'running' ELSE status END,
                updated_at = ${now}
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND thread_id = ${current.threadId}
            `;
          if (current.runtimeRequestId !== null) {
            runtimeAction = {
              threadId: current.threadId,
              requestId: current.runtimeRequestId,
              kind: current.kind,
              approve,
            };
          }
          return { decision: updated };
        }),
      });

      if (!committed.replayed) {
        if (runtimeAction) {
          yield* shared.respondToRuntimeRequest(
            runtimeAction.threadId,
            runtimeAction.requestId,
            runtimeAction.kind,
            runtimeAction.approve,
          );
        }
        const owner = yield* authorize;
        yield* shared.publishActivityForBot(owner, committed.result.decision.botId, notify, null);
        if (
          input.decision !== "approve" &&
          input.reason !== undefined &&
          input.reason.trim().length > 0
        ) {
          yield* prompts
            .recordBotSkillLesson(
              Effect.succeed(owner),
              {
                commandId: CommandId.make(`silan-bot:decision-lesson:${input.commandId}`),
                botId: committed.result.decision.botId,
                lesson: input.reason,
                sourceThreadId: committed.result.decision.threadId,
              },
              (event) =>
                notify({
                  type: "notesChanged",
                  environmentId: event.environmentId,
                  ownerScope: event.ownerScope,
                  sequence: event.sequence,
                  changes: [event.change],
                }),
            )
            .pipe(Effect.ignore);
        }
      }
      return committed.result;
    },
    Effect.catchTags({ SqlError: sqlFailed }),
  );

  const validateWorkBotScope = Effect.fn("SilanBotService.validateWorkBotScope")(function* (
    owner: SilanOwner,
    input: {
      readonly botId?: SilanBotId | undefined;
      readonly spaceId?: SilanSpaceId | undefined;
      readonly projectId?: ProjectId | undefined;
      readonly categories: ReadonlyArray<"read" | "write">;
    },
  ) {
    if (input.botId === undefined) return undefined;
    const botRow = yield* shared.readBotRow(owner, input.botId);
    if (!botRow) return yield* fail("notFound");
    const { bot } = botRow;
    if (bot.lifecycle === "paused" || bot.holds.length > 0) return yield* fail("botPaused");
    if (bot.lifecycle !== "active") return yield* fail("botNotActive");
    const botsMap = yield* shared.readBotsMap(owner);
    if (!evaluateOrgChain(bot, botsMap).healthy) return yield* fail("invalidOrgChain");

    if (
      bot.tenancy === "temporary" &&
      bot.spaceId !== undefined &&
      bot.spaceId !== null &&
      bot.spaceId !== input.spaceId
    ) {
      return yield* fail("crossSpaceForbidden");
    }

    if (input.spaceId !== undefined) {
      const spaceMembership = yield* shared.readSpaceMembership(owner, input.spaceId, bot.id);
      if (!spaceMembership) return yield* fail("notSpaceMember");
      if (
        (spaceMembership.role === "reviewer" || spaceMembership.access === "readOnly") &&
        input.categories.includes("write")
      ) {
        return yield* fail("roleForbidden");
      }
      return { bot, membership: undefined, spaceMembership };
    }

    if (input.projectId !== undefined) {
      const membership = yield* shared.readMembership(owner, input.projectId, bot.id);
      if (!membership) return yield* fail("notProjectMember");
      if (
        (membership.role === "reviewer" || membership.access === "readOnly") &&
        input.categories.includes("write")
      ) {
        return yield* fail("roleForbidden");
      }
      return { bot, membership, spaceMembership: undefined };
    }
    return { bot, membership: undefined, spaceMembership: undefined };
  });

  const prepareDelegatedWorkBot = Effect.fn("SilanBotService.prepareDelegatedWorkBot")(function* (
    owner: SilanOwner,
    input: {
      readonly botId: SilanBotId;
      readonly spaceId?: SilanSpaceId | undefined;
      readonly projectId?: ProjectId | undefined;
      readonly workId?: SilanWorkId | undefined;
      readonly workGoal?: string | undefined;
      readonly instanceId?: ProviderInstanceId | undefined;
      readonly supportsMcpTools?: boolean | undefined;
      readonly driver: string;
      readonly isGitRepository: boolean;
      readonly delegationSettings: SilanDelegationSettings;
    },
  ) {
    const botRow = yield* shared.readBotRow(owner, input.botId);
    if (!botRow) return yield* fail("notFound");
    const { bot } = botRow;
    const botsMap = yield* shared.readBotsMap(owner);

    if (
      bot.tenancy === "temporary" &&
      bot.spaceId !== undefined &&
      bot.spaceId !== null &&
      bot.spaceId !== input.spaceId
    ) {
      return yield* fail("crossSpaceForbidden");
    }

    let membership:
      | Pick<
          SilanBotProjectMembership,
          "role" | "access" | "whoCanAssign" | "maxHelpers" | "allowedActions"
        >
      | undefined;
    if (input.spaceId !== undefined) {
      membership = yield* shared.readSpaceMembership(owner, input.spaceId, bot.id);
    } else if (input.projectId !== undefined) {
      membership = yield* shared.readMembership(owner, input.projectId, bot.id);
    } else {
      // Sandbox-only Work without a repository runs with bounded workspace-write inside its temp dir.
      membership = {
        role: "member",
        access: "workspaceWrite",
        whoCanAssign: "silanOnly",
        maxHelpers: 0,
        allowedActions: [],
      };
    }

    const verdict = evaluateBotLaunch({
      bot,
      botsById: botsMap,
      membership,
      missingMembershipReason: input.spaceId !== undefined ? "notSpaceMember" : "notProjectMember",
      caller: { kind: "silan" },
      driver: input.driver,
      isGitRepository: input.isGitRepository,
      delegationSettings: input.delegationSettings,
    });
    if (!verdict.ok) return yield* verdict.error;

    const [govRow] =
      input.spaceId !== undefined
        ? yield* sql<{ readonly rulesNoteId: SilanWorkObjectId | null }>`
            SELECT rules_note_id AS rulesNoteId FROM silan_space_governance
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND space_id = ${input.spaceId}
          `
        : input.projectId === undefined
          ? [undefined]
          : yield* sql<{ readonly rulesNoteId: SilanWorkObjectId | null }>`
              SELECT rules_note_id AS rulesNoteId FROM silan_project_governance
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND project_id = ${input.projectId}
            `;

    const supportsMcpTools =
      input.supportsMcpTools ?? (yield* prompts.resolveExecutorSupportsMcp(input.instanceId));
    const disclosure = yield* prompts.loadBotPromptDisclosure(owner, {
      bot,
      spaceId: input.spaceId ?? null,
      workId: input.workId ?? null,
      query: input.workGoal,
      projectRulesNoteId: govRow?.rulesNoteId ?? null,
    });

    return {
      bot,
      plan: verdict.plan,
      disclosure,
      supportsMcpTools,
      guidanceHeader: formatBotGuidancePrompt({
        bot,
        roleInTask: verdict.plan.roleInTask,
        disclosure,
        supportsMcpTools,
        taskQuery: input.workGoal,
      }),
    };
  });

  const registerWorkThreadAssignment = Effect.fn("SilanBotService.registerWorkThreadAssignment")(
    function* (
      owner: SilanOwner,
      input: {
        readonly threadId: ThreadId;
        readonly botId: SilanBotId;
        readonly spaceId?: SilanSpaceId | null | undefined;
        readonly mountId?: SilanSpaceMountId | null | undefined;
        readonly projectId: ProjectId | null;
        readonly workId: SilanWorkId;
        readonly conversationId: SilanWork["conversationId"];
        readonly roleInTask: SilanBotThreadRole;
        readonly effectiveAccess: SilanBotAccessLevel;
        readonly headline: string;
        readonly now: string;
        readonly disclosure?: BotPromptDisclosureSlice | undefined;
      },
    ) {
      const assignment: SilanBotThreadAssignment = {
        threadId: input.threadId,
        botId: input.botId,
        spaceId: input.spaceId ?? null,
        mountId: input.mountId ?? null,
        projectId: input.projectId,
        roleInTask: input.roleInTask,
        parentThreadId: null,
        delegationDepth: 0,
        effectiveAccess: input.effectiveAccess,
        workId: input.workId,
        groupId: null,
        conversationId: input.conversationId,
        headline: input.headline.slice(0, 240),
        createdAt: input.now,
        updatedAt: input.now,
      };
      yield* sql`
        INSERT INTO silan_bot_threads (
          environment_id, owner_scope, thread_id, bot_id, space_id, mount_id, project_id, role_in_task,
          parent_thread_id, delegation_depth, effective_access, work_id, group_id,
          conversation_id, status, provider_sequence, run_id, headline, assignment_json,
          created_at, updated_at
        ) VALUES (
          ${owner.environmentId}, ${owner.ownerScope}, ${input.threadId}, ${input.botId},
          ${input.spaceId ?? null}, ${input.mountId ?? null},
          ${input.projectId}, ${input.roleInTask}, NULL, 0, ${input.effectiveAccess},
          ${input.workId}, NULL, ${input.conversationId}, 'starting', 0, NULL,
          ${assignment.headline}, ${encodeAssignment(assignment)}, ${input.now}, ${input.now}
        )
        ON CONFLICT (environment_id, owner_scope, thread_id) DO UPDATE SET
          status = 'starting',
          space_id = excluded.space_id,
          mount_id = excluded.mount_id,
          headline = excluded.headline,
          assignment_json = excluded.assignment_json,
          updated_at = excluded.updated_at
      `;
      if (input.disclosure) {
        yield* prompts.recordPromptDisclosureAccesses(owner, input.disclosure, {
          botId: input.botId,
          spaceId: input.spaceId ?? null,
          workId: input.workId,
          threadId: input.threadId,
          conversationId: input.conversationId,
        });
      }
      return assignment;
    },
  );

  const updateWorkThreadStatus = Effect.fn("SilanBotService.updateWorkThreadStatus")(function* (
    owner: SilanOwner,
    threadId: ThreadId,
    status: ThreadStatus,
    runId: RunId | undefined,
    providerSequence: number,
    at: string,
  ) {
    yield* sql`
      UPDATE silan_bot_threads
      SET status = ${status},
        provider_sequence = MAX(provider_sequence, ${providerSequence}),
        run_id = COALESCE(${runId ?? null}, run_id),
        updated_at = ${at}
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND thread_id = ${threadId}
    `;
  });

  return {
    ensureGroupDiscussionWorkspace,
    public: {
      setProjectGovernance,
      setSpaceGovernance,
      evaluateAndRecordThreadRequest,
      decideBotRequest,
      validateWorkBotScope,
      prepareDelegatedWorkBot,
      registerWorkThreadAssignment,
      updateWorkThreadStatus,
    },
  };
}

export type SilanBotGovernance = ReturnType<typeof makeBotGovernance>;
