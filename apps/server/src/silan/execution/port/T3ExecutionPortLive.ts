import { scanWorkGitHistory } from "./workGitDriverHistory.ts";
import {
  ProjectId,
  providerSupportsRuntimeCredentialsEnv,
  type ThreadId,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as CheckpointDiffQuery from "../../../checkpointing/CheckpointDiffQuery.ts";
import * as CheckpointStore from "../../../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as GitWorkflowService from "../../../git/GitWorkflowService.ts";
import * as AttachmentClaims from "../../../orchestration-v2/AttachmentClaims.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as RuntimeCredentialLease from "../../../secrets/RuntimeCredentialLease.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as Execution from "./SilanExecutionPort.ts";
import {
  collectWorkGitHandoff,
  createNamedWorktree,
  inspectRepoTargetState,
  listChangedPathsStrict,
  mergeFastForwardLocal,
  readWorkDiffPage,
  reconcileFastForwardLocal,
  rebaseWorktreeOnCommit,
} from "./workGitDriver.ts";

const requireBackend = <Service>(
  service: Service | undefined,
  operation: string,
): Effect.Effect<Service, Execution.SilanExecutionError> =>
  service === undefined
    ? Effect.fail(new Execution.SilanExecutionError({ operation, reason: "unavailable" }))
    : Effect.succeed(service);

const withBackend = <Service, A, E>(
  service: Service | undefined,
  operation: string,
  run: (service: Service) => Effect.Effect<A, E>,
): Effect.Effect<A, Execution.SilanExecutionError> =>
  service === undefined
    ? Effect.fail(new Execution.SilanExecutionError({ operation, reason: "unavailable" }))
    : run(service).pipe(
        Effect.mapError(
          (cause) => new Execution.SilanExecutionError({ operation, reason: "failed", cause }),
        ),
      );

const make = Effect.gen(function* () {
  // Conversation-only Silan layers and test fixtures can provide a subset of the execution engine.
  const adapters = Option.getOrUndefined(
    yield* Effect.serviceOption(ProviderAdapterRegistry.ProviderAdapterRegistryV2),
  );
  const providers = Option.getOrUndefined(
    yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry),
  );
  const projects = Option.getOrUndefined(
    yield* Effect.serviceOption(ProjectService.ProjectService),
  );
  const git = Option.getOrUndefined(yield* Effect.serviceOption(GitVcsDriver.GitVcsDriver));
  const gitWorkflow = Option.getOrUndefined(
    yield* Effect.serviceOption(GitWorkflowService.GitWorkflowService),
  );
  const launcher = Option.getOrUndefined(
    yield* Effect.serviceOption(ThreadLaunchService.ThreadLaunchService),
  );
  const orchestrator = Option.getOrUndefined(
    yield* Effect.serviceOption(Orchestrator.OrchestratorV2),
  );
  const checkpoints = Option.getOrUndefined(
    yield* Effect.serviceOption(CheckpointStore.CheckpointStore),
  );
  const turnDiffs = Option.getOrUndefined(
    yield* Effect.serviceOption(CheckpointDiffQuery.CheckpointDiffQuery),
  );
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig.ServerConfig));
  const fileSystem = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
  const documents = Option.getOrUndefined(yield* Effect.serviceOption(DocumentText.DocumentText));
  const random = Option.getOrUndefined(yield* Effect.serviceOption(SecureRandom.SecureRandom));
  const runtimeLeases = Option.getOrUndefined(
    yield* Effect.serviceOption(RuntimeCredentialLease.RuntimeCredentialLease),
  );
  const secretRequests = Option.getOrUndefined(
    yield* Effect.serviceOption(SecretRequests.SecretRequests),
  );
  const attachments =
    config && fileSystem && documents ? { config, fileSystem, documents } : undefined;
  const isUnsupportedCredentialsError = Schema.is(
    ThreadLaunchService.ThreadLaunchRuntimeCredentialsUnsupportedError,
  );

  const openStoredEventStream = Effect.fn("SilanExecutionPort.streamStoredEventsFrom")(function* (
    input: Parameters<Execution.SilanExecutionPort["Service"]["streamStoredEventsFrom"]>[0],
  ) {
    const service = yield* requireBackend(orchestrator, "streamStoredEventsFrom");
    return service.streamStoredEventsFrom(input).pipe(
      Stream.mapError(
        (cause) =>
          new Execution.SilanExecutionError({
            operation: "streamStoredEventsFrom",
            reason: "failed",
            cause,
          }),
      ),
    );
  });

  return Execution.SilanExecutionPort.of({
    available: {
      providerAdapters: adapters !== undefined,
      providerRegistry: providers !== undefined,
      attachments: attachments !== undefined,
      projects: projects !== undefined,
      gitWorktrees: git !== undefined,
      gitWorkflow: gitWorkflow !== undefined,
      threadLaunch: launcher !== undefined,
      orchestration: orchestrator !== undefined,
    },
    getProviderDriver: Effect.fn("SilanExecutionPort.getProviderDriver")(function (instanceId) {
      return withBackend(adapters, "getProviderDriver", (registry) =>
        registry.get(instanceId).pipe(Effect.map(({ driver }) => driver)),
      );
    }),
    getProviderCapabilities: Effect.fn("SilanExecutionPort.getProviderCapabilities")(
      function (instanceId) {
        return withBackend(adapters, "getProviderCapabilities", (registry) =>
          registry.getMetadata
            ? registry.getMetadata(instanceId).pipe(Effect.map(({ capabilities }) => capabilities))
            : registry.get(instanceId).pipe(Effect.flatMap((adapter) => adapter.getCapabilities())),
        );
      },
    ),
    listProviderAdapterIds: Effect.fn("SilanExecutionPort.listProviderAdapterIds")(function* () {
      return adapters ? yield* adapters.list() : undefined;
    }),
    listProviders: Effect.fn("SilanExecutionPort.listProviders")(function* () {
      return providers ? yield* providers.getProviders : undefined;
    }),
    extractDocumentText: Effect.fn("SilanExecutionPort.extractDocumentText")(function* (path) {
      return documents ? yield* documents.ensure(path) : undefined;
    }),
    claimAttachments: Effect.fn("SilanExecutionPort.claimAttachments")(function (input) {
      return withBackend(attachments, "claimAttachments", ({ config, fileSystem, documents }) =>
        AttachmentClaims.claimPendingAttachments(input).pipe(
          Effect.provideService(ServerConfig.ServerConfig, config),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(DocumentText.DocumentText, documents),
        ),
      );
    }),
    releaseAttachments: Effect.fn("SilanExecutionPort.releaseAttachments")(function (claimedPaths) {
      return fileSystem
        ? AttachmentClaims.releaseClaimedAttachments(claimedPaths).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
          )
        : Effect.void;
    }),

    getProject: Effect.fn("SilanExecutionPort.getProject")(function (projectId, options) {
      return withBackend(projects, "getProject", (service) => service.getById(projectId, options));
    }),
    bootstrapProject: Effect.fn("SilanExecutionPort.bootstrapProject")(function* (input) {
      const service = yield* requireBackend(projects, "bootstrapProject");
      return yield* service.bootstrap(input).pipe(
        Effect.mapError((cause) =>
          cause._tag === "ProjectConflictError"
            ? new Execution.SilanExecutionProjectConflictError({
                conflictingProjectId: cause.conflictingProjectId,
                cause,
              })
            : new Execution.SilanExecutionError({
                operation: "bootstrapProject",
                reason: "failed",
                cause,
              }),
        ),
      );
    }),
    updateProject: Effect.fn("SilanExecutionPort.updateProject")(function (input) {
      return withBackend(projects, "updateProject", (service) => service.update(input));
    }),
    listProjects: Effect.fn("SilanExecutionPort.listProjects")(function () {
      return withBackend(projects, "listProjects", (service) =>
        service.snapshot.pipe(Effect.map(({ projects }) => projects)),
      );
    }),
    ensureExecutionProject: Effect.fn("SilanExecutionPort.ensureExecutionProject")(
      function* (input) {
        const service = yield* requireBackend(projects, "ensureExecutionProject");
        if (input.projectId !== undefined) {
          const existing = yield* service.getById(input.projectId).pipe(
            Effect.mapError(
              (cause) =>
                new Execution.SilanExecutionError({
                  operation: "ensureExecutionProject",
                  reason: "failed",
                  cause,
                }),
            ),
          );
          if (Option.isSome(existing) && existing.value.deletedAt === null) {
            return existing.value.id;
          }
        }
        const fallbackProjectId =
          input.projectId ??
          ProjectId.make(random ? yield* random.uuidV4() : `silan-exec:${input.commandId}`);
        return yield* service
          .bootstrap({
            commandId: input.commandId,
            projectId: fallbackProjectId,
            title: input.title,
            workspaceRoot: input.workspaceRoot,
          })
          .pipe(
            Effect.map(({ project }) => project.id),
            Effect.catchTags({
              ProjectConflictError: (conflict) => Effect.succeed(conflict.conflictingProjectId),
            }),
            Effect.mapError(
              (cause) =>
                new Execution.SilanExecutionError({
                  operation: "ensureExecutionProject",
                  reason: "failed",
                  cause,
                }),
            ),
          );
      },
    ),
    inspectGitDirectory: Effect.fn("SilanExecutionPort.inspectGitDirectory")(function* (cwd) {
      if (!gitWorkflow && !git) {
        return yield* new Execution.SilanExecutionError({
          operation: "inspectGitDirectory",
          reason: "unavailable",
        });
      }
      const repoRoot = gitWorkflow
        ? yield* gitWorkflow.repositoryRoot(cwd).pipe(Effect.orElseSucceed(() => null))
        : yield* git!
            .execute({
              operation: "silan.mount.repoRoot",
              cwd,
              args: ["rev-parse", "--show-toplevel"],
              allowNonZeroExit: true,
            })
            .pipe(
              Effect.map(({ exitCode, stdout }) => (exitCode === 0 ? stdout.trim() || null : null)),
              Effect.orElseSucceed(() => null),
            );
      if (repoRoot === null) {
        return { repoRoot: null, currentBranch: null, defaultBranch: null };
      }
      const currentBranch = gitWorkflow
        ? yield* gitWorkflow.currentBranch(cwd).pipe(Effect.orElseSucceed(() => null))
        : yield* git!
            .execute({
              operation: "silan.mount.currentBranch",
              cwd,
              args: ["symbolic-ref", "--quiet", "--short", "HEAD"],
              allowNonZeroExit: true,
            })
            .pipe(
              Effect.map(({ exitCode, stdout }) => (exitCode === 0 ? stdout.trim() || null : null)),
              Effect.orElseSucceed(() => null),
            );
      const defaultBranch = git
        ? yield* Effect.gen(function* () {
            const originHead = yield* git
              .execute({
                operation: "silan.mount.originHead",
                cwd: repoRoot,
                args: ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
                allowNonZeroExit: true,
              })
              .pipe(Effect.orElseSucceed(() => ({ exitCode: 1, stdout: "" })));
            if (originHead.exitCode === 0) {
              const ref = originHead.stdout.trim();
              const stripped = ref.startsWith("origin/") ? ref.slice("origin/".length) : ref;
              if (stripped.length > 0) return stripped;
            }
            for (const candidate of ["main", "master"] as const) {
              const verified = yield* git
                .execute({
                  operation: "silan.mount.defaultBranchCandidate",
                  cwd: repoRoot,
                  args: ["show-ref", "--verify", "--quiet", `refs/heads/${candidate}`],
                  allowNonZeroExit: true,
                })
                .pipe(Effect.orElseSucceed(() => ({ exitCode: 1, stdout: "" })));
              if (verified.exitCode === 0) return candidate;
            }
            return null;
          })
        : null;
      return { repoRoot, currentBranch, defaultBranch };
    }),
    getRepositoryRoot: Effect.fn("SilanExecutionPort.getRepositoryRoot")(function (cwd) {
      return gitWorkflow
        ? withBackend(gitWorkflow, "getRepositoryRoot", (workflow) => workflow.repositoryRoot(cwd))
        : withBackend(git, "getRepositoryRoot", (driver) =>
            driver
              .execute({
                operation: "silan.repo.root",
                cwd,
                args: ["rev-parse", "--show-toplevel"],
              })
              .pipe(Effect.map(({ stdout }) => stdout.trim() || null)),
          );
    }),
    getCurrentBranch: Effect.fn("SilanExecutionPort.getCurrentBranch")(function (cwd) {
      return withBackend(gitWorkflow, "getCurrentBranch", (workflow) =>
        workflow.currentBranch(cwd),
      );
    }),
    getGitStatus: Effect.fn("SilanExecutionPort.getGitStatus")(function (cwd) {
      return withBackend(gitWorkflow, "getGitStatus", (workflow) => workflow.localStatus({ cwd }));
    }),
    initRepository: Effect.fn("SilanExecutionPort.initRepository")(function (cwd) {
      return withBackend(git, "initRepository", (driver) => driver.initRepo({ cwd }));
    }),
    listChangedPaths: Effect.fn("SilanExecutionPort.listChangedPaths")(function (cwd, baseCommit) {
      return withBackend(git, "listChangedPaths", (driver) =>
        listChangedPathsStrict(driver, cwd, baseCommit),
      );
    }),
    createWorktree: Effect.fn("SilanExecutionPort.createWorktree")(function (input) {
      return withBackend(git, "createWorktree", (driver) => createNamedWorktree(driver, input));
    }),
    removeWorktree: Effect.fn("SilanExecutionPort.removeWorktree")(function (
      cwd,
      directory,
      force = false,
    ) {
      return withBackend(git, "removeWorktree", (driver) =>
        driver
          .execute({
            operation: "silan.worktree.cleanup",
            cwd,
            args: ["worktree", "remove", ...(force ? ["--force"] : []), "--", directory],
          })
          .pipe(Effect.asVoid),
      );
    }),
    readHeadCommit: Effect.fn("SilanExecutionPort.readHeadCommit")(function (cwd) {
      return withBackend(git, "readHeadCommit", (driver) =>
        driver
          .execute({ operation: "silan.worktree.head", cwd, args: ["rev-parse", "HEAD"] })
          .pipe(Effect.map(({ stdout }) => stdout.trim())),
      );
    }),
    getGitExcludePath: Effect.fn("SilanExecutionPort.getGitExcludePath")(function (cwd) {
      return withBackend(git, "getGitExcludePath", (driver) =>
        driver
          .execute({
            operation: "silan.worktree.exclude",
            cwd,
            args: ["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"],
          })
          .pipe(Effect.map(({ stdout }) => stdout.trim())),
      );
    }),
    collectWorkGitHandoff: Effect.fn("SilanExecutionPort.collectWorkGitHandoff")(function (input) {
      return withBackend(git, "collectWorkGitHandoff", (driver) =>
        collectWorkGitHandoff(driver, input),
      );
    }),
    readWorkDiff: Effect.fn("SilanExecutionPort.readWorkDiff")(function (input) {
      return withBackend(git, "readWorkDiff", (driver) => readWorkDiffPage(driver, input));
    }),
    inspectRepoTargetState: Effect.fn("SilanExecutionPort.inspectRepoTargetState")(
      function (input) {
        return withBackend(git, "inspectRepoTargetState", (driver) =>
          inspectRepoTargetState(driver, input),
        );
      },
    ),
    rebaseWorktree: Effect.fn("SilanExecutionPort.rebaseWorktree")(function (input) {
      return withBackend(git, "rebaseWorktree", (driver) => rebaseWorktreeOnCommit(driver, input));
    }),
    scanWorkGitHistory: Effect.fn("SilanExecutionPort.scanWorkGitHistory")(function (input) {
      return withBackend(git, "scanWorkGitHistory", (driver) => scanWorkGitHistory(driver, input));
    }),
    reconcileWorkFastForward: Effect.fn("SilanExecutionPort.reconcileWorkFastForward")(
      function (input) {
        return withBackend(git, "reconcileWorkFastForward", (driver) =>
          reconcileFastForwardLocal(driver, input),
        );
      },
    ),
    mergeWorkFastForward: Effect.fn("SilanExecutionPort.mergeWorkFastForward")(function (input) {
      return withBackend(git, "mergeWorkFastForward", (driver) =>
        mergeFastForwardLocal(driver, input),
      );
    }),

    launchThread: Effect.fn("SilanExecutionPort.launchThread")(function* (input) {
      const hasRuntimeCredentials =
        input.runtimeCredentials !== undefined && input.runtimeCredentials.length > 0;
      if (hasRuntimeCredentials) {
        if (adapters === undefined) {
          return yield* new Execution.SilanExecutionError({
            operation: "launchThread",
            reason: "runtimeCredentialsUnsupported",
          });
        }
        const capabilities = yield* (
          adapters.getMetadata
            ? adapters
                .getMetadata(input.modelSelection.instanceId)
                .pipe(Effect.map((m) => m.capabilities))
            : adapters
                .get(input.modelSelection.instanceId)
                .pipe(Effect.flatMap((adapter) => adapter.getCapabilities()))
        ).pipe(
          Effect.mapError(
            (cause) =>
              new Execution.SilanExecutionError({
                operation: "launchThread",
                reason: "failed",
                cause,
              }),
          ),
        );
        if (!providerSupportsRuntimeCredentialsEnv(capabilities)) {
          return yield* new Execution.SilanExecutionError({
            operation: "launchThread",
            reason: "runtimeCredentialsUnsupported",
          });
        }
      }
      const service = yield* requireBackend(launcher, "launchThread");
      return yield* service.launch(input).pipe(
        Effect.mapError((cause) => {
          const isUnsupported =
            cause._tag === "ThreadLaunchError" &&
            cause.operation === "runtime-credentials" &&
            isUnsupportedCredentialsError(cause.cause);
          return new Execution.SilanExecutionError({
            operation: "launchThread",
            reason: isUnsupported ? "runtimeCredentialsUnsupported" : "failed",
            cause,
          });
        }),
      );
    }),
    releaseRuntimeCredentials: Effect.fn("SilanExecutionPort.releaseRuntimeCredentials")(
      function* (threadId) {
        if (runtimeLeases !== undefined) {
          yield* runtimeLeases.releaseThread(threadId);
        }
      },
    ),
    getRuntimeCredentialSecrets: Effect.fn("SilanExecutionPort.getRuntimeCredentialSecrets")(
      function* (threadId) {
        return runtimeLeases === undefined
          ? []
          : yield* runtimeLeases.getSecretsForThread(threadId);
      },
    ),
    answerSecretRequest: Effect.fn("SilanExecutionPort.answerSecretRequest")(function (input) {
      return withBackend(secretRequests, "answerSecretRequest", (service) => service.answer(input));
    }),
    dispatch: Effect.fn("SilanExecutionPort.dispatch")(function (command) {
      return withBackend(orchestrator, "dispatch", (service) => service.dispatch(command));
    }),
    sendMessage: Effect.fn("SilanExecutionPort.sendMessage")(function (command) {
      return withBackend(orchestrator, "sendMessage", (service) =>
        service.dispatch({ ...command, type: "message.dispatch" }),
      );
    }),
    interruptRun: Effect.fn("SilanExecutionPort.interruptRun")(function (input) {
      return withBackend(orchestrator, "interruptRun", (service) =>
        service.dispatch({ ...input, type: "run.interrupt" }).pipe(Effect.asVoid),
      );
    }),
    getThreadRecords: Effect.fn("SilanExecutionPort.getThreadRecords")(function <
      K extends Execution.SilanThreadRecordField,
    >(threadId: ThreadId, fields: ReadonlyArray<K>, filter?: Execution.SilanThreadRecordFilter) {
      return withBackend(orchestrator, "getThreadRecords", (service) =>
        service.getThreadRecords(threadId, fields, filter),
      ).pipe(
        Effect.mapError((error) => {
          const projection = error.cause;
          const cause =
            typeof projection === "object" && projection !== null && "cause" in projection
              ? projection.cause
              : projection;
          return typeof cause === "object" &&
            cause !== null &&
            "_tag" in cause &&
            cause._tag === "ProjectionStoreThreadNotFoundError"
            ? new Execution.SilanExecutionError({
                operation: error.operation,
                reason: "threadNotFound",
                cause,
              })
            : error;
        }),
      );
    }),
    getThreadSnapshot: Effect.fn("SilanExecutionPort.getThreadSnapshot")(function (threadId) {
      return withBackend(orchestrator, "getThreadSnapshot", (service) =>
        service.getThreadSnapshot(threadId),
      );
    }),
    streamStoredEventsFrom(input) {
      return Stream.unwrap(openStoredEventStream(input));
    },
    hasCheckpointRef: Effect.fn("SilanExecutionPort.hasCheckpointRef")(function (input) {
      return withBackend(checkpoints, "hasCheckpointRef", (service) =>
        service.hasCheckpointRef(input),
      );
    }),
    diffCheckpoints: Effect.fn("SilanExecutionPort.diffCheckpoints")(function (input) {
      return withBackend(checkpoints, "diffCheckpoints", (service) =>
        service.diffCheckpoints(input),
      );
    }),
    getTurnDiff: Effect.fn("SilanExecutionPort.getTurnDiff")(function (input) {
      return withBackend(turnDiffs, "getTurnDiff", (service) => service.getTurnDiff(input));
    }),
  });
});

export const layer = Layer.effect(Execution.SilanExecutionPort, make);
