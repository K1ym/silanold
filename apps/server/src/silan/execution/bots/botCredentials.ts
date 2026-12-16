import { CommandId, type ProjectId, type ThreadId } from "@t3tools/contracts";
import { silanExecutionProviderSupportsRuntimeCredentialsEnv } from "@t3tools/contracts/silan/execution";
import type {
  SilanBot,
  SilanBotRunner,
  SilanLaunchBotThreadInput,
} from "@t3tools/contracts/silan/bots";
import type {
  SilanCredentialApprovalDisclosure,
  SilanCredentialBinding,
} from "@t3tools/contracts/silan/credentials";
import type { SilanSpaceId, SilanSpaceMountId } from "@t3tools/contracts/silan/domain";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import { RuntimeCredentialLease } from "../../ports/HostPort.ts";
import type { SilanOwner } from "../../foundation/SilanStore.ts";
import type { ApprovedBotLaunchPlan } from "../SilanBotGovernance.ts";
import { evaluateBotCredentialApproval } from "../SilanDelegationScope.ts";
import type * as SilanExecutionPort from "../port/SilanExecutionPort.ts";
import {
  fail,
  type PublishBotEvent,
  type SilanBotDeps,
  type SilanBotSharedCore,
} from "./botShared.ts";

export function releaseBotThreadLease(
  execution: SilanBotDeps["execution"],
  threadId: ThreadId,
): Effect.Effect<void> {
  return execution?.releaseRuntimeCredentials
    ? execution.releaseRuntimeCredentials(threadId).pipe(Effect.ignore)
    : Effect.void;
}

export const validateBotLaunchCredentials = Effect.fn(
  "SilanBotService.validateBotLaunchCredentials",
)(function* (
  deps: Pick<SilanBotDeps, "digest" | "execution" | "credentials">,
  input: {
    readonly owner: SilanOwner;
    readonly bot: SilanBot;
    readonly spaceId: SilanSpaceId | null;
    readonly projectId: ProjectId | null;
    readonly runner: SilanBotRunner;
    readonly callerKind: "owner" | "parentBot";
    readonly credentialBindings: SilanLaunchBotThreadInput["credentialBindings"];
    readonly credentialApproval: SilanLaunchBotThreadInput["credentialApproval"];
  },
) {
  const credentialBindings =
    input.credentialBindings !== undefined && input.credentialBindings.length > 0
      ? input.credentialBindings
      : undefined;
  if (credentialBindings === undefined) {
    return {
      credentialBindings: undefined,
      credentialDisclosures: undefined,
    };
  }
  const approvalCheck = yield* evaluateBotCredentialApproval(deps.digest, {
    botId: input.bot.id,
    spaceId: input.spaceId,
    projectId: input.projectId,
    credentialBindings,
    callerKind: input.callerKind,
    ...(input.credentialApproval === undefined ? {} : { approval: input.credentialApproval }),
  });
  if (!approvalCheck.ok) {
    return yield* fail("credentialNotApproved");
  }
  if (!deps.execution) {
    return yield* fail("providerUnavailable");
  }
  if (input.runner.kind !== "codingCli") {
    return yield* fail("credentialUnsupported");
  }
  const capabilities = yield* deps.execution
    .getProviderCapabilities(input.runner.instanceId)
    .pipe(Effect.mapError(() => fail("providerUnavailable")));
  if (!silanExecutionProviderSupportsRuntimeCredentialsEnv(capabilities)) {
    return yield* fail("credentialUnsupported");
  }
  if (deps.credentials === undefined) {
    return yield* fail("credentialDenied");
  }
  const credentialDisclosures: Array<SilanCredentialApprovalDisclosure> = [];
  for (const binding of credentialBindings) {
    if (!RuntimeCredentialLease.isAllowedRuntimeCredentialEnvVar(binding.envVar)) {
      return yield* fail("credentialDenied");
    }
    const summary = yield* deps.credentials
      .validateBinding(input.owner, {
        credentialId: binding.credentialId,
        spaceId: input.spaceId,
        target: "bot",
      })
      .pipe(
        Effect.mapError((err) =>
          err.reason === "revoked" ? fail("credentialRevoked") : fail("credentialDenied"),
        ),
      );
    credentialDisclosures.push({
      credentialId: binding.credentialId,
      credentialName: summary.name,
      envVar: binding.envVar,
      targetKind: "bot",
      targetId: input.bot.id,
      targetLabel: input.bot.name,
    });
  }
  return {
    credentialBindings,
    credentialDisclosures,
  };
});

const resolveBotLaunchCredentials = Effect.fn("SilanBotService.resolveBotLaunchCredentials")(
  function* (
    credentials: SilanBotDeps["credentials"],
    input: {
      readonly owner: SilanOwner;
      readonly botId: SilanBot["id"];
      readonly threadId: ThreadId;
      readonly spaceId: SilanSpaceId | null;
      readonly credentialBindings: ReadonlyArray<SilanCredentialBinding> | undefined;
    },
  ) {
    if (input.credentialBindings === undefined || input.credentialBindings.length === 0) {
      return undefined;
    }
    if (credentials === undefined) {
      return yield* fail("credentialDenied");
    }
    const runtimeCredentials: Array<RuntimeCredentialLease.RuntimeCredentialLeaseEntry> = [];
    for (const binding of input.credentialBindings) {
      const resolved = yield* credentials
        .resolveForExecution(input.owner, {
          credentialId: binding.credentialId,
          spaceId: input.spaceId,
          target: "bot",
          actorKind: "bot",
          actorRef: `bot:${input.botId}:thread:${input.threadId}`,
        })
        .pipe(
          Effect.mapError((err) =>
            err.reason === "revoked" ? fail("credentialRevoked") : fail("credentialDenied"),
          ),
        );
      runtimeCredentials.push({
        credentialId: binding.credentialId,
        credentialName: resolved.credential.name,
        envVar: binding.envVar,
        value: resolved.value,
      });
    }
    return runtimeCredentials;
  },
);

export const resolveUnspacedBotProjectTarget = Effect.fn(
  "SilanBotService.resolveUnspacedBotProjectTarget",
)(function* (
  deps: Pick<SilanBotDeps, "spaces" | "execution">,
  owner: SilanOwner,
  projectId: ProjectId | undefined,
) {
  if (projectId === undefined) return yield* fail("projectNotFound");
  const mount = deps.spaces ? yield* deps.spaces.findMountByProjectId(owner, projectId) : undefined;
  if (mount) {
    if (mount.missing || mount.workspaceRoot === null) {
      return yield* fail("mountMissing");
    }
    return {
      projectId: mount.projectId,
      mountId: mount.id,
      projectTitle: mount.label ?? mount.repoTitle ?? mount.workspaceRoot,
      workspaceRoot: mount.workspaceRoot,
      repoRoot: mount.repoRoot,
      baseRef: mount.currentBranch ?? mount.defaultBranch,
    };
  }
  const execution = deps.execution;
  if (!execution?.available.projects) return yield* fail("providerUnavailable");
  const projects = yield* execution
    .listProjects()
    .pipe(Effect.mapError(() => fail("projectNotFound")));
  const project = projects.find((entry) => entry.id === projectId && entry.deletedAt === null);
  if (!project) return yield* fail("projectNotFound");
  return {
    projectId: project.id,
    mountId: null,
    projectTitle: project.title,
    workspaceRoot: project.workspaceRoot,
    repoRoot: undefined,
    baseRef: undefined,
  };
});

export const executeBotThreadLaunch = Effect.fn("SilanBotService.executeBotThreadLaunch")(
  function* (
    deps: Pick<SilanBotDeps, "sql" | "execution" | "credentials">,
    shared: Pick<SilanBotSharedCore, "recordBotOutcome">,
    input: {
      readonly owner: SilanOwner;
      readonly threadId: ThreadId;
      readonly bot: SilanBot;
      readonly effectiveRunner: Extract<SilanBotRunner, { readonly kind: "codingCli" }>;
      readonly resolvedProjectId: ProjectId;
      readonly resolvedSpaceId: SilanSpaceId | null;
      readonly resolvedMountId: SilanSpaceMountId | null;
      readonly resolvedWorkspaceRoot: string | undefined;
      readonly resolvedProjectTitle: string;
      readonly discussionOnly: boolean;
      readonly plan: ApprovedBotLaunchPlan;
      readonly workspaceStrategy: SilanExecutionPort.SilanThreadWorkspaceStrategy;
      readonly threadTitle: string;
      readonly guidanceText: string | undefined;
      readonly credentialBindings: ReadonlyArray<SilanCredentialBinding> | undefined;
      readonly notify: PublishBotEvent;
    },
  ) {
    const execution = deps.execution;
    if (!execution) return yield* fail("providerUnavailable");
    const launched = yield* Effect.result(
      Effect.gen(function* () {
        const targetProjectId =
          !input.discussionOnly &&
          (input.resolvedSpaceId !== null || input.resolvedMountId !== null) &&
          input.resolvedWorkspaceRoot !== undefined &&
          execution.available.projects &&
          Object.hasOwn(execution, "ensureExecutionProject") &&
          execution.ensureExecutionProject
            ? yield* execution.ensureExecutionProject({
                commandId: CommandId.make(`silan-bot:mount-project:${input.threadId}`),
                projectId: input.resolvedProjectId,
                workspaceRoot: input.resolvedWorkspaceRoot,
                title: input.resolvedProjectTitle,
              })
            : input.resolvedProjectId;
        const runtimeCredentials = yield* resolveBotLaunchCredentials(deps.credentials, {
          owner: input.owner,
          botId: input.bot.id,
          threadId: input.threadId,
          spaceId: input.resolvedSpaceId,
          credentialBindings: input.credentialBindings,
        });
        return yield* execution
          .launchThread({
            commandId: CommandId.make(`silan-bot:launch:${input.threadId}`),
            threadId: input.threadId,
            projectId: targetProjectId,
            title: input.threadTitle,
            modelSelection: {
              instanceId: input.effectiveRunner.instanceId,
              model: input.effectiveRunner.model,
              ...(input.effectiveRunner.options === undefined
                ? {}
                : { options: input.effectiveRunner.options }),
            },
            runtimeMode: input.plan.runtimeMode,
            interactionMode: input.plan.interactionMode,
            workspaceStrategy: input.workspaceStrategy,
            ...(input.guidanceText === undefined
              ? {}
              : { initialMessage: { text: input.guidanceText, attachments: [] } }),
            createdBy: "user",
            creationSource: "server",
            ...(runtimeCredentials === undefined ? {} : { runtimeCredentials }),
          })
          .pipe(
            Effect.mapError((err) =>
              err._tag === "SilanExecutionError" && err.reason === "runtimeCredentialsUnsupported"
                ? fail("credentialUnsupported")
                : err,
            ),
          );
      }),
    );

    if (Result.isFailure(launched)) {
      yield* releaseBotThreadLease(execution, input.threadId);
      const at = DateTime.formatIso(yield* DateTime.now);
      yield* deps.sql`
        UPDATE silan_bot_threads SET status = 'failed', updated_at = ${at}
        WHERE environment_id = ${input.owner.environmentId}
          AND owner_scope = ${input.owner.ownerScope}
          AND thread_id = ${input.threadId}
      `;
      yield* shared.recordBotOutcome(
        input.owner,
        input.bot.id,
        "failed",
        { threadId: input.threadId },
        input.notify,
      );
      if (launched.failure._tag === "SilanBotError") {
        return yield* launched.failure;
      }
      return yield* fail("launchFailed");
    }
  },
);
