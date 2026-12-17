import {
  ProjectId,
  ProviderOptionSelection,
  ProviderOptionSelectionValue,
} from "@t3tools/contracts";
import {
  SilanBotId,
  SilanBotProjectRole,
  SilanBotTemplateId,
  SilanBotTenancy,
  type SilanBotRpcError,
  type SilanListBotTemplatesResult,
} from "@t3tools/contracts/silan/bots";
import { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanModelToolCall, SilanReadError } from "@t3tools/contracts/silan/protocol";
import type { SilanListMountableProjectsResult } from "@t3tools/contracts/silan/spaces";
import {
  SilanCancelWorkInput,
  SilanReadWorkFile,
  SilanRecordWorkJudgement,
  SilanStartWorkInput,
  SilanWorkId,
  SilanWorkProposal,
  SilanWorkResultTarget,
  type SilanDecideWorkResult,
  type SilanReadWorkFileResult,
  type SilanWork,
  type SilanWorkRpcError,
  type SilanWorkExecutorOption,
} from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type { CurrentSpaceContext } from "../../context/SilanContext.ts";
import type {
  SilanCreateFromTemplateRunResult,
  SilanProposeFromRunResult,
  SilanRecordBotSkillLessonResult,
} from "../../execution/SilanBotService.ts";
import type { SilanGrantMemoriesToBotResult } from "../../memory/SilanMemoryStore.ts";
import type { WorkGitAndValidationToolActions } from "./workGitAndValidationTools.ts";
import {
  noteArgs,
  summarizeSilanToolTarget,
  type SilanToolRespond,
  type SilanToolResult,
} from "./shared.ts";

const CreateBotFromTemplateArguments = Schema.Struct({
  templateId: SilanBotTemplateId,
  locale: Schema.optionalKey(Schema.Literals(["en", "zh"])),
  name: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80))),
  avatarPresetId: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  ),
  summary: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(240))),
  instructions: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4_000))),
  tenancy: Schema.optionalKey(SilanBotTenancy),
  suggestedSpaces: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        spaceId: SilanSpaceId,
        role: SilanBotProjectRole,
      }),
    ).check(Schema.isMaxLength(8)),
  ),
});
const decodeCreateBotFromTemplate = Schema.decodeUnknownResult(CreateBotFromTemplateArguments, {
  onExcessProperty: "error",
});
const decodeListBotTemplates = Schema.decodeUnknownResult(Schema.Struct({}), {
  onExcessProperty: "error",
});
const ProposeBotArguments = Schema.Struct({
  templateId: Schema.optionalKey(SilanBotTemplateId),
  avatarPresetId: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  ),
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
  summary: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(240)),
  instructions: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4_000))),
  rationale: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(400)),
  tenancy: SilanBotTenancy,
  suggestedProjects: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        projectId: ProjectId,
        role: SilanBotProjectRole,
      }),
    ).check(Schema.isMaxLength(8)),
  ),
  suggestedSpaces: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        spaceId: SilanSpaceId,
        role: SilanBotProjectRole,
      }),
    ).check(Schema.isMaxLength(8)),
  ),
});
const decodeProposeBot = Schema.decodeUnknownResult(ProposeBotArguments, {
  onExcessProperty: "error",
});
const AppendBotSkillNoteArguments = Schema.Struct({
  botId: Schema.optionalKey(SilanBotId),
  lesson: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(400)),
});
const decodeAppendBotSkillNote = Schema.decodeUnknownResult(AppendBotSkillNoteArguments, {
  onExcessProperty: "error",
});
const isWorkOptions = Schema.is(
  Schema.Union([
    Schema.Array(ProviderOptionSelection),
    Schema.Record(Schema.String, ProviderOptionSelectionValue),
  ]),
);
const decodeWorkProposal = Schema.decodeUnknownResult(SilanWorkProposal, {
  onExcessProperty: "error",
});
const WorkStartArguments = Schema.Struct({
  workId: SilanStartWorkInput.fields.workId,
  expectedRevision: SilanStartWorkInput.fields.expectedRevision,
  instanceId: SilanStartWorkInput.fields.instanceId,
  model: SilanStartWorkInput.fields.model,
  options: SilanStartWorkInput.fields.options,
  repairNote: SilanStartWorkInput.fields.repairNote,
});
const WorkCancelArguments = Schema.Struct({
  workId: SilanCancelWorkInput.fields.workId,
  expectedRevision: SilanCancelWorkInput.fields.expectedRevision,
  attempt: SilanCancelWorkInput.fields.attempt,
});
const decodeWorkStart = Schema.decodeUnknownResult(WorkStartArguments, {
  onExcessProperty: "error",
});
const decodeWorkCancel = Schema.decodeUnknownResult(WorkCancelArguments, {
  onExcessProperty: "error",
});
const decodeWorkCheck = Schema.decodeUnknownResult(
  Schema.Struct({ workId: Schema.optionalKey(SilanWorkId) }),
  { onExcessProperty: "error" },
);
const decodeVerifyWork = Schema.decodeUnknownResult(SilanWorkResultTarget, noteArgs);
const decodeReadWorkFile = Schema.decodeUnknownResult(SilanReadWorkFile, noteArgs);
const decodeJudgement = Schema.decodeUnknownResult(SilanRecordWorkJudgement, noteArgs);

function workToolView(
  {
    id,
    status,
    title,
    goal,
    categories,
    resource,
    revision,
    botId,
    spaceId,
    mountId,
    projectId,
    delegation,
    acceptance,
    budget,
    approval,
  }: SilanWork,
  summary = false,
) {
  const result = delegation?.result;
  const target = resource.kind === "sandboxDirectory" ? "sandbox" : "mountedRepo";
  return {
    workId: id,
    status,
    title,
    goal: summary ? goal.slice(0, 300) : goal,
    target,
    ...(!summary ? { categories } : {}),
    revision,
    ...(botId ? { botId } : {}),
    ...(spaceId ? { spaceId } : {}),
    ...(mountId ? { mountId } : {}),
    ...(projectId ? { projectId } : {}),
    ...(approval
      ? {
          approval: {
            by: approval.by,
            decision: approval.decision,
            ...(approval.pendingReasons ? { pendingReasons: approval.pendingReasons } : {}),
            ...(approval.matchedAskRule ? { matchedRule: approval.matchedAskRule } : {}),
            ...(approval.clamped ? { clamped: approval.clamped } : {}),
            ...(approval.selectedInstanceId
              ? {
                  selectedInstanceId: approval.selectedInstanceId,
                  ...(approval.selectedModel ? { selectedModel: approval.selectedModel } : {}),
                }
              : {}),
            ...(approval.boundary ? { boundary: approval.boundary.summary } : {}),
          },
        }
      : {}),
    remainingAttempts: Math.max(0, budget - (delegation?.attempt ?? 0)),
    ...(approval?.boundary ? { boundary: { summary: approval.boundary.summary } } : {}),
    ...(!summary && acceptance ? { acceptance } : {}),
    ...(delegation
      ? {
          delegation: {
            status: delegation.status,
            attempt: delegation.attempt,
            instanceId: delegation.instanceId,
            model: delegation.actualModel ?? delegation.model,
            ...(delegation.runId ? { threadId: delegation.threadId } : {}),
            ...(!summary ? { events: delegation.events.slice(-4) } : {}),
            ...(result
              ? {
                  result: {
                    status: result.status === "awaitingVerification" ? "executed" : result.status,
                    ...(result.gitHandoff
                      ? {
                          gitHandoff: {
                            branch: result.gitHandoff.branch,
                            baseCommit: result.gitHandoff.baseCommit,
                            headCommit: result.gitHandoff.headCommit,
                            aheadCount: result.gitHandoff.aheadCount,
                            dirtyWorktree: result.gitHandoff.dirtyWorktree,
                          },
                          mergeStatus: result.mergeReceipt
                            ? ("merged" as const)
                            : result.gitHandoff.aheadCount > 0
                              ? ("pendingMerge" as const)
                              : ("noCommits" as const),
                        }
                      : {}),
                    ...(!summary
                      ? {
                          files: result.files,
                          filesTruncated: result.filesTruncated,
                          finalMessage: result.finalMessage.slice(0, 1_000),
                          ...(result.verification ? { verification: result.verification } : {}),
                        }
                      : {}),
                  },
                }
              : {}),
          },
        }
      : {}),
  };
}

export interface WorkAndBotToolActions {
  readonly proposeWork: (input: SilanWorkProposal) => Effect.Effect<
    SilanDecideWorkResult & {
      readonly memoryGrants?: SilanGrantMemoriesToBotResult | undefined;
      readonly reusedExisting?: true | undefined;
    },
    SilanWorkRpcError
  >;
  readonly currentSpace?: CurrentSpaceContext | undefined;
  readonly listMountableProjects?: () => Effect.Effect<
    SilanListMountableProjectsResult,
    SilanReadError
  >;
  readonly listBotTemplates?: () => Effect.Effect<SilanListBotTemplatesResult, SilanReadError>;
  readonly createBotFromTemplate?: (
    input: typeof CreateBotFromTemplateArguments.Type,
  ) => Effect.Effect<SilanCreateFromTemplateRunResult, SilanBotRpcError>;
  readonly proposeBot: (
    input: typeof ProposeBotArguments.Type,
  ) => Effect.Effect<SilanProposeFromRunResult, SilanBotRpcError>;
  readonly appendBotSkillNote?: (
    input: typeof AppendBotSkillNoteArguments.Type,
  ) => Effect.Effect<SilanRecordBotSkillLessonResult, SilanBotRpcError>;
  readonly startWork: (
    input: typeof WorkStartArguments.Type,
  ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
  readonly checkWork: (
    workId?: SilanWorkId,
  ) => Effect.Effect<ReadonlyArray<SilanWork>, SilanWorkRpcError>;
  readonly listAvailableExecutors?: () => Effect.Effect<ReadonlyArray<SilanWorkExecutorOption>>;
  readonly cancelWork: (
    input: typeof WorkCancelArguments.Type,
  ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
  readonly verifyWork: (
    input: SilanWorkResultTarget,
  ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
  readonly readWorkFile: (
    input: SilanReadWorkFile,
  ) => Effect.Effect<SilanReadWorkFileResult, SilanWorkRpcError>;
  readonly recordJudgement: (
    input: SilanRecordWorkJudgement,
  ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
}

export const executeWorkAndBotTool = Effect.fnUntraced(function* (
  call: SilanModelToolCall,
  actions: WorkAndBotToolActions & {
    readonly workGitAndValidation: WorkGitAndValidationToolActions;
  },
  respond: SilanToolRespond,
): Effect.fn.Return<SilanToolResult | undefined> {
  if (
    (call.toolName === "proposeWork" || call.toolName === "startWork") &&
    call.arguments.options !== undefined &&
    !isWorkOptions(call.arguments.options)
  ) {
    return respond({ error: "invalidArguments" });
  }
  if (call.toolName === "proposeWork") {
    const input = decodeWorkProposal(call.arguments);
    if (Result.isFailure(input) || !input.success.acceptance) {
      const hasAcceptance =
        Array.isArray(call.arguments.acceptance) && call.arguments.acceptance.length > 0;
      return respond({
        error: "invalidArguments",
        message: hasAcceptance
          ? "Invalid proposeWork arguments; omit empty optional IDs (spaceId, mountId, projectId, botId) and ensure acceptance items have a description and check object."
          : "acceptance is required; each item needs a description and a check object ({kind, path} plus columns, min/max or text).",
      });
    }
    const proposalTarget = summarizeSilanToolTarget(input.success.title);
    const result = yield* Effect.result(actions.proposeWork(input.success));
    if (Result.isFailure(result)) {
      const error = result.failure;
      if (error._tag === "SilanWorkError" && error.reason === "denied") {
        return respond({
          error: "denied",
          retryable: false,
          message: "Do not propose another work in this turn. Wait for a new user request.",
        });
      }
      if (error._tag === "SilanWorkError" && error.reason === "mountRequired") {
        const mountables = actions.listMountableProjects
          ? yield* actions.listMountableProjects().pipe(
              Effect.map(({ projects }) => projects),
              Effect.orElseSucceed(() => []),
            )
          : [];
        return respond(
          {
            error: error.reason,
            ...(actions.currentSpace ? { spaceId: actions.currentSpace.spaceId } : {}),
            mountableProjects: mountables.map(({ projectId, title, workspaceRoot }) => ({
              projectId,
              title,
              workspaceRoot,
            })),
            message:
              "This Space has no mount (挂载) yet. Ask the user which repository to mount before delegating code work, or pass target='sandbox' for an isolated scratch task.",
          },
          undefined,
          false,
          proposalTarget,
        );
      }
      if (error._tag === "SilanWorkError" && error.reason === "ambiguousMount") {
        return respond(
          {
            error: error.reason,
            ...(actions.currentSpace
              ? {
                  spaceId: actions.currentSpace.spaceId,
                  mounts: actions.currentSpace.mounts.filter((mount) => mount.status === "ready"),
                }
              : {}),
            message:
              "This Space has multiple mounted repositories. Specify mountId from the active Space's mounts (or ask the user which repository to target) and retry proposeWork.",
          },
          undefined,
          false,
          proposalTarget,
        );
      }
      if (error._tag === "SilanWorkError" && error.reason === "mountMissing") {
        return respond(
          {
            error: error.reason,
            message:
              "The selected mount (挂载) is missing or no longer available. Ask the user to rebind it or add another mount in this Space.",
          },
          undefined,
          false,
          proposalTarget,
        );
      }
      if (error._tag === "SilanWorkError" && error.reason === "crossSpaceForbidden") {
        return respond(
          {
            error: error.reason,
            message:
              "The requested Space, mount, repository, or Bot is outside the active Space. Only use mounts and Bots belonging to the active Space.",
          },
          undefined,
          false,
          proposalTarget,
        );
      }
      if (error._tag === "SilanWorkError" && error.reason === "credentialRevoked") {
        return respond(
          {
            error: error.reason,
            message: "A bound credential has been revoked and cannot be used for this Work.",
          },
          undefined,
          false,
          proposalTarget,
        );
      }
      if (error._tag === "SilanWorkError" && error.reason === "credentialDenied") {
        return respond(
          {
            error: error.reason,
            message:
              "One or more bound credentials are missing or not allowed in this Space for Work.",
          },
          undefined,
          false,
          proposalTarget,
        );
      }
      if (error._tag === "SilanWorkError" && error.reason === "providerUnavailable") {
        return respond(
          {
            error: error.reason,
            message:
              "No ready coding tool is configured right now. Tell the user plainly that coding and file execution requires setting up a coding tool in Settings → Coding Tools (设置 → 编码工具), and do not claim the work was created or started.",
          },
          undefined,
          false,
          proposalTarget,
        );
      }
      if (error._tag === "SilanWorkError" && error.reason === "invalidScope") {
        return respond(
          {
            error: error.reason,
            message:
              "Acceptance criteria need the read category alongside write. Fix the proposal and resend it.",
          },
          undefined,
          false,
          proposalTarget,
        );
      }
      return respond(
        { error: error._tag === "SilanWorkError" ? error.reason : error._tag },
        undefined,
        false,
        proposalTarget,
      );
    }
    const {
      id,
      status,
      revision,
      title,
      expiresAt,
      approval,
      botId,
      spaceId,
      mountId,
      projectId,
      delegation,
    } = result.success.work;
    const reusedExisting = result.success.reusedExisting === true;
    const memoryGrants = result.success.memoryGrants;
    const availableExecutors =
      !reusedExisting && status === "approved" && actions.listAvailableExecutors
        ? yield* actions.listAvailableExecutors()
        : [];
    const workTarget = summarizeSilanToolTarget(title);
    const gitHandoff = delegation?.result?.gitHandoff;
    return respond(
      {
        workId: id,
        status,
        revision,
        expiresAt,
        ...(reusedExisting ? { reusedExisting: true as const } : {}),
        ...(botId ? { botId } : {}),
        ...(spaceId ? { spaceId } : {}),
        ...(mountId ? { mountId } : {}),
        ...(projectId ? { projectId } : {}),
        ...(gitHandoff
          ? {
              gitHandoff: {
                branch: gitHandoff.branch,
                aheadCount: gitHandoff.aheadCount,
                dirtyWorktree: gitHandoff.dirtyWorktree,
                mergeStatus: delegation?.result?.mergeReceipt
                  ? ("merged" as const)
                  : gitHandoff.aheadCount > 0
                    ? ("pendingMerge" as const)
                    : ("noCommits" as const),
              },
            }
          : {}),
        ...(memoryGrants && memoryGrants.granted.length > 0
          ? { grantedMemoryIds: memoryGrants.granted.map((grant) => grant.memoryId) }
          : {}),
        ...(memoryGrants && memoryGrants.denied.length > 0
          ? { deniedMemoryGrants: memoryGrants.denied }
          : {}),
        ...(memoryGrants && memoryGrants.notFound.length > 0
          ? { notFoundMemoryIds: memoryGrants.notFound }
          : {}),
        ...(approval
          ? {
              approval: {
                by: approval.by,
                decision: approval.decision,
                ...(approval.pendingReasons ? { pendingReasons: approval.pendingReasons } : {}),
                ...(approval.matchedAskRule ? { matchedRule: approval.matchedAskRule } : {}),
                ...(approval.clamped ? { clamped: approval.clamped } : {}),
              },
            }
          : {}),
        ...(availableExecutors.length > 0 ? { availableExecutors } : {}),
        message: reusedExisting
          ? gitHandoff && !delegation?.result?.mergeReceipt
            ? `An existing Work (${id}) already covers this target on branch '${gitHandoff.branch}' (aheadCount=${gitHandoff.aheadCount}, status=${status}). Inspect, verify, rework, or merge that Work instead of proposing a duplicate.`
            : `An existing Work (${id}, status=${status}) already covers this target in this conversation. Inspect or continue that Work with checkWork/startWork instead of proposing a duplicate.`
          : status === "approved"
            ? availableExecutors.length > 0
              ? "Self-approved (shown as 「代为决定」 with Undo in chat). Call startWork with expectedRevision and an entry from availableExecutors (instanceId, model) to begin it."
              : "Self-approved (shown as 「代为决定」 with Undo in chat). Call startWork to begin it."
            : "Shown in chat and in Now (「此刻」) waiting for the user's Allow / No. Explain why in plain words (no raw rule or enum codes) and do not start it.",
      },
      {
        kind: "tool",
        tool: "proposeWork",
        ...(workTarget === undefined ? {} : { target: workTarget }),
        ...(reusedExisting ? {} : { mutating: true as const }),
      },
    );
  }
  if (call.toolName === "listBotTemplates") {
    const input = decodeListBotTemplates(call.arguments);
    if (Result.isFailure(input)) return respond({ error: "invalidArguments" });
    if (!actions.listBotTemplates) return respond({ error: "unavailable" });
    const result = yield* Effect.result(actions.listBotTemplates());
    if (Result.isFailure(result)) {
      return respond({ error: result.failure._tag });
    }
    return respond(
      {
        templates: result.success.templates.map((template) => ({
          id: template.id,
          name: template.name,
          summary: template.summary,
          avatarPresetId: template.avatarPresetId,
          defaultAccess: template.defaultAccess,
          defaultRole: template.defaultRole,
          defaultTenancy: template.defaultTenancy,
          category: template.category,
        })),
      },
      { kind: "tool", tool: "listBotTemplates" },
    );
  }
  if (call.toolName === "createBotFromTemplate") {
    const input = decodeCreateBotFromTemplate(call.arguments);
    if (Result.isFailure(input)) return respond({ error: "invalidArguments" });
    if (!actions.createBotFromTemplate) return respond({ error: "unavailable" });
    const result = yield* Effect.result(actions.createBotFromTemplate(input.success));
    if (Result.isFailure(result)) {
      const error = result.failure;
      if (error._tag === "SilanBotError" && error.reason === "providerUnavailable") {
        return respond({
          error: error.reason,
          message:
            "No ready coding tool is available right now. Tell the user plainly to install or sign in to one in Settings → Coding Tools (设置 → 编码工具), and do not claim a Bot was created.",
        });
      }
      return respond({ error: error._tag === "SilanBotError" ? error.reason : error._tag });
    }
    if (result.success.kind === "needsCodingProvider") {
      const { card } = result.success;
      return respond(
        {
          status: "needsCodingProvider",
          reason: "providerUnavailable",
          card,
          message:
            "No ready coding tool is available right now. A setup card has been shown inline in chat so the user can install or sign in to a coding tool (or open Settings → Coding Tools / 设置 → 编码工具). Do not claim a Bot was created, and never ask the user to paste credentials into chat.",
        },
        { kind: "providerSetup", reason: "needsCodingProvider", card },
      );
    }
    const { bot } = result.success.result;
    return respond(
      {
        botId: bot.id,
        name: bot.name,
        status: bot.lifecycle,
        ...(bot.templateId ? { templateId: bot.templateId } : {}),
        message:
          "Bot created and enabled from the selected template. Describe its role plainly without raw enum names.",
      },
      { kind: "tool", tool: "createBotFromTemplate", target: bot.name, mutating: true },
    );
  }
  if (call.toolName === "proposeBot") {
    const input = decodeProposeBot(call.arguments);
    if (Result.isFailure(input)) return respond({ error: "invalidArguments" });
    const result = yield* Effect.result(actions.proposeBot(input.success));
    if (Result.isFailure(result)) {
      const error = result.failure;
      if (error._tag === "SilanBotError" && error.reason === "providerUnavailable") {
        return respond({
          error: error.reason,
          message:
            "No ready coding tool is available right now. Tell the user plainly to install or sign in to one in Settings → Coding Tools (设置 → 编码工具), and do not claim a Bot was proposed.",
        });
      }
      return respond({ error: error._tag === "SilanBotError" ? error.reason : error._tag });
    }
    if (result.success.kind === "needsCodingProvider") {
      const { card } = result.success;
      return respond(
        {
          status: "needsCodingProvider",
          reason: "providerUnavailable",
          card,
          message:
            "No ready coding tool is available right now. A setup card has been shown inline in chat so the user can install or sign in to a coding tool (or open Settings → Coding Tools / 设置 → 编码工具). Do not claim a Bot was proposed, and never ask the user to paste credentials into chat.",
        },
        { kind: "providerSetup", reason: "needsCodingProvider", card },
      );
    }
    const {
      result: { bot },
      draft,
    } = result.success;
    return respond(
      {
        botId: bot.id,
        name: bot.name,
        status: bot.lifecycle,
        draft,
        message:
          "Editable Bot draft card shown inline in chat (and in Now / 「此刻」), waiting for the user to review, adjust, and enable it. Describe its role and whether it is permanent (常驻 Bot) or temporary (临时协作者) in plain words without raw enum names, and wait for acceptance before delegating Work to it.",
      },
      { kind: "bot", action: "propose", botId: bot.id, name: bot.name, draft },
    );
  }
  if (
    call.toolName === "startWork" ||
    call.toolName === "checkWork" ||
    call.toolName === "cancelWork"
  ) {
    const operation =
      call.toolName === "startWork"
        ? Result.map(decodeWorkStart(call.arguments), (input) =>
            actions.startWork(input).pipe(Effect.map(({ work }) => [work])),
          )
        : call.toolName === "cancelWork"
          ? Result.map(decodeWorkCancel(call.arguments), (input) =>
              actions.cancelWork(input).pipe(Effect.map(({ work }) => [work])),
            )
          : Result.map(decodeWorkCheck(call.arguments), ({ workId }) => actions.checkWork(workId));
    const recentWork = () =>
      Effect.map(Effect.result(actions.checkWork(undefined)), (listed) =>
        Result.isSuccess(listed)
          ? { works: listed.success.map((work) => workToolView(work, true)) }
          : {},
      );
    if (Result.isFailure(operation)) {
      return respond(
        call.toolName === "checkWork"
          ? {
              error: "invalidArguments",
              hint: "Omit workId to list recent Work; never guess an id.",
              ...(yield* recentWork()),
            }
          : { error: "invalidArguments" },
      );
    }
    const result = yield* Effect.result(operation.success);
    if (Result.isFailure(result)) {
      const error = result.failure;
      if (
        call.toolName === "checkWork" &&
        error._tag === "SilanWorkError" &&
        error.reason === "notFound"
      ) {
        return respond({
          error: "unknownWorkId",
          hint: "Omit workId to list recent Work; never guess an id.",
          ...(yield* recentWork()),
        });
      }
      if (error._tag === "SilanWorkError" && error.reason === "outOfScope") {
        return respond({
          error: error.reason,
          message:
            "The configured delegation scope no longer permits this Work. Leave it for the user and say so.",
        });
      }
      if (error._tag === "SilanWorkError" && error.reason === "executorMismatch") {
        return respond({
          error: error.reason,
          message:
            "This Work's approval is bound to the executor recorded on it. Call checkWork to read selectedInstanceId and start with that one.",
        });
      }
      if (error._tag === "SilanWorkError" && error.reason === "credentialUnsupported") {
        return respond({
          error: error.reason,
          message:
            "The selected executor does not support runtime credential injection. Use a Claude or Codex executor instead.",
        });
      }
      if (error._tag === "SilanWorkError" && error.reason === "providerUnavailable") {
        return respond({
          error: error.reason,
          message:
            "No ready coding tool is configured right now. Tell the user plainly to configure a coding tool in Settings → Coding Tools (设置 → 编码工具) before starting code or file execution work.",
        });
      }
      if (error._tag === "SilanWorkError" && error.reason === "credentialRevoked") {
        return respond({
          error: error.reason,
          message: "A bound credential has been revoked, so this Work cannot start.",
        });
      }
      return respond({ error: error._tag === "SilanWorkError" ? error.reason : error._tag });
    }
    const summary = call.toolName === "checkWork" && call.arguments.workId === undefined;
    const views = result.success.map((work) => workToolView(work, summary));
    const detailId = call.toolName === "checkWork" && !summary ? result.success[0]?.id : undefined;
    const detail =
      detailId === undefined
        ? undefined
        : yield* actions.workGitAndValidation.details(detailId).pipe(Effect.result);
    if (detail && Result.isFailure(detail)) {
      const error = detail.failure;
      return respond({ error: error._tag === "SilanWorkError" ? error.reason : error._tag });
    }
    const checked = detail?.success;
    const works = checked ? [{ ...workToolView(checked.work), ...checked.fields }] : views;
    const availableExecutors =
      call.toolName === "checkWork" &&
      actions.listAvailableExecutors &&
      result.success.some((work) => work.status === "approved" && work.delegation === undefined)
        ? yield* actions.listAvailableExecutors()
        : [];
    const workTarget =
      call.toolName === "checkWork"
        ? works.length === 1
          ? summarizeSilanToolTarget(works[0]?.title)
          : undefined
        : summarizeSilanToolTarget(works[0]?.title);
    return respond(
      {
        works,
        ...(availableExecutors.length > 0 ? { availableExecutors } : {}),
        ...(call.toolName === "startWork" && works[0]?.status === "proposed"
          ? {
              message:
                "A configured askBefore rule matched, so this Work is now waiting in chat and Now (「此刻」) for the user's approval. Explain which rule matched in plain words and do not retry startWork until it is approved.",
            }
          : {}),
      },
      {
        kind: "tool",
        tool: call.toolName,
        ...(workTarget === undefined ? {} : { target: workTarget }),
        ...(call.toolName === "checkWork" ? {} : { mutating: true as const }),
      },
    );
  }
  if (call.toolName === "verifyWork" || call.toolName === "recordJudgement") {
    const verification =
      call.toolName === "verifyWork" ? decodeVerifyWork(call.arguments) : undefined;
    const operation = verification
      ? Result.map(verification, actions.verifyWork)
      : Result.map(decodeJudgement(call.arguments), actions.recordJudgement);
    if (Result.isFailure(operation)) return respond({ error: "invalidArguments" });
    const result = yield* Effect.result(operation.success);
    if (Result.isFailure(result)) {
      const error = result.failure;
      if (
        verification &&
        Result.isSuccess(verification) &&
        error._tag === "SilanWorkError" &&
        (error.reason === "revisionConflict" || error.reason === "invalidResultState")
      ) {
        const current = yield* Effect.result(actions.checkWork(verification.success.workId));
        const work = Result.isSuccess(current) ? current.success[0] : undefined;
        if (work) {
          const { revision, delegation } = work;
          const resultStatus = delegation?.result?.status;
          const canVerify =
            work.status === "approved" &&
            delegation?.status === "executed" &&
            resultStatus &&
            resultStatus !== "userAccepted" &&
            resultStatus !== "userRejected";
          return respond({
            error: error.reason,
            actualRevision: revision,
            attempt: delegation?.attempt ?? null,
            status: delegation?.status ?? work.status,
            message: canVerify
              ? `Use expectedRevision ${revision} and attempt ${delegation.attempt} for the current executed result.`
              : `The current Work revision is ${revision}. Verify only an approved, executed attempt awaiting acceptance.`,
          });
        }
      }
      return respond({ error: error._tag === "SilanWorkError" ? error.reason : error._tag });
    }
    const workTarget = summarizeSilanToolTarget(result.success.work.title);
    const verifiedResult = result.success.work.delegation?.result;
    const verifiedStatus = verifiedResult?.status;
    const needsJudgement =
      verifiedStatus === "executed" &&
      verifiedResult?.verification?.criteria.some(({ status }) => status === "needsJudgement") ===
        true;
    const verifyMessage =
      verifiedStatus === "verified"
        ? "Machine checks passed (verified). The result still awaits the user's acceptance: tell them it is verified and ready for their acceptance, and do not claim the work is finished."
        : verifiedStatus === "verificationFailed"
          ? "Verification failed. Report the specific failed check evidence (including observed row counts or missing values) before starting any repair."
          : needsJudgement
            ? "Machine checks passed, and remaining criteria need judgement. Read the relevant output file with readWorkFile, then call recordJudgement with an exact quote to finish verification."
            : undefined;
    return respond(
      {
        ...workToolView(result.success.work),
        ...(verifyMessage === undefined ? {} : { message: verifyMessage }),
      },
      {
        kind: "tool",
        tool: call.toolName,
        ...(workTarget === undefined ? {} : { target: workTarget }),
        mutating: true,
      },
    );
  }
  if (call.toolName === "readWorkFile") {
    const input = decodeReadWorkFile(call.arguments);
    if (Result.isFailure(input)) return respond({ error: "invalidArguments" });
    const fileTarget = summarizeSilanToolTarget(input.success.path);
    const result = yield* Effect.result(actions.readWorkFile(input.success));
    if (Result.isFailure(result)) {
      const error = result.failure;
      return respond(
        { error: error._tag === "SilanWorkError" ? error.reason : error._tag },
        undefined,
        false,
        fileTarget,
      );
    }
    return respond(
      { ...result.success },
      {
        kind: "tool",
        tool: "readWorkFile",
        ...(fileTarget === undefined ? {} : { target: fileTarget }),
      },
    );
  }
  if (call.toolName === "appendBotSkillNote") {
    const input = decodeAppendBotSkillNote(call.arguments);
    if (Result.isFailure(input) || !/\S/u.test(input.success.lesson)) {
      return respond({ error: "invalidArguments" });
    }
    if (!actions.appendBotSkillNote) return respond({ error: "unavailable" });
    const lessonTarget = summarizeSilanToolTarget(input.success.lesson);
    const result = yield* Effect.result(actions.appendBotSkillNote(input.success));
    if (Result.isFailure(result)) {
      const error = result.failure;
      return respond(
        { error: error._tag === "SilanBotError" ? error.reason : error._tag },
        undefined,
        false,
        lessonTarget,
      );
    }
    const recorded = result.success;
    const resolvedTarget = summarizeSilanToolTarget(recorded.botName) ?? lessonTarget;
    return respond(
      {
        botId: recorded.botId,
        botName: recorded.botName,
        skillNoteId: recorded.skillNoteId,
        lesson: recorded.lesson,
        appended: recorded.appended,
        duplicate: recorded.duplicate,
        noteRevision: recorded.noteRevision,
      },
      {
        kind: "tool",
        tool: "appendBotSkillNote",
        ...(resolvedTarget !== undefined ? { target: resolvedTarget } : {}),
        ...(recorded.appended ? { mutating: true as const } : {}),
      },
    );
  }
  return undefined;
});
