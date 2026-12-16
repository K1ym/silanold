import { publishWorkLifecycle } from "../policy/workLifecycle.ts";
import { CommandId, ProjectId } from "@t3tools/contracts";
import { silanExecutionProviderSupportsRuntimeCredentialsEnv } from "@t3tools/contracts/silan/execution";
import {
  SILAN_WORK_MAX_REPAIR_NOTE_LENGTH,
  SilanWork,
  SilanWorkDelegation,
  type SilanWorkVerificationRecord,
  type SilanWorkResult,
  type SilanRequestWorkReworkInput,
  type SilanStartWorkInput,
  type SilanWorkId,
} from "@t3tools/contracts/silan/work";
import { type ProviderInteractionMode, type RuntimeMode } from "@t3tools/contracts";
import type { SilanExecutionRun } from "@t3tools/contracts/silan/execution";
import type {
  SilanBotAccessLevel,
  SilanBotId,
  SilanBotThreadRole,
} from "@t3tools/contracts/silan/bots";
import { SilanRevision, type SilanRunId } from "@t3tools/contracts/silan/domain";
import { silanWorkThreadId } from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type { RuntimeCredentialLease } from "../../ports/HostPort.ts";
import * as SilanExecutionPort from "../port/SilanExecutionPort.ts";
import { askRuleMatches, executorAllowed } from "../SilanDelegationScope.ts";
import { SilanBotService, type PublishBotEvent } from "../SilanBotService.ts";
import { SilanCredentials } from "../../foundation/SilanCredentials.ts";
import { SilanStore } from "../../foundation/SilanStore.ts";
import { SilanSpaces } from "../../foundation/SilanSpaces.ts";
import { SilanWorkPolicy, scopeSnapshot, workParameters } from "../SilanWorkPolicy.ts";
import {
  buildConfirmedWorkSelection,
  validateWorkModelOptions,
  workModelOptionsEqual,
} from "../workModelOptions.ts";
import { isLiveWorkRun } from "../SilanRecovery.ts";
import { prepareWorkWorkspace } from "../workWorkspaceSetup.ts";
import { workPrompt, workRuntimeMode } from "../workPrompt.ts";
import type * as WorkLock from "@t3tools/shared/KeyedLock";
import {
  type Authorize,
  type Notify,
  encode,
  encodeWorkJson,
  isWorkError,
  fail,
  failed,
  active,
  noopBotNotify,
  workAttemptMessageId,
} from "./workAttemptModel.ts";
import { type makeWorkAttemptStore } from "./workAttemptStore.ts";
import { type makeWorkStop } from "./workStop.ts";
import { type makeWorkObservation } from "./workObservation.ts";

type Rework = SilanRequestWorkReworkInput;

export function makeWorkStart({
  store,
  policy,
  execution,
  sql,
  fs,
  path,
  random,
  bots,
  spaces,
  credentials,
  lock,
  latest,
  save,
  delegationSettings,
  verifyInputs,
  check,
  releaseThreadLease,
  update,
  expire,
  follow,
  publishSnapshot,
  installWorktree,
}: {
  store: SilanStore["Service"];
  policy: SilanWorkPolicy["Service"];
  execution: SilanExecutionPort.SilanExecutionPort["Service"];
  sql: SqlClient.SqlClient;
  fs: FileSystem.FileSystem;
  path: Path.Path;
  random: SecureRandom.SecureRandom["Service"];
  bots: SilanBotService["Service"] | undefined;
  spaces: SilanSpaces["Service"] | undefined;
  credentials: SilanCredentials["Service"] | undefined;
  lock: WorkLock.KeyedLock<SilanWorkId>;
  latest: ReturnType<typeof makeWorkAttemptStore>["latest"];
  save: ReturnType<typeof makeWorkAttemptStore>["save"];
  delegationSettings: ReturnType<typeof makeWorkAttemptStore>["delegationSettings"];
  verifyInputs: ReturnType<typeof makeWorkAttemptStore>["verifyInputs"];
  check: ReturnType<typeof makeWorkAttemptStore>["check"];
  releaseThreadLease: ReturnType<typeof makeWorkAttemptStore>["releaseThreadLease"];
  update: ReturnType<typeof makeWorkAttemptStore>["update"];
  expire: ReturnType<typeof makeWorkStop>["expire"];
  follow: ReturnType<typeof makeWorkObservation>["follow"];
  publishSnapshot: ReturnType<typeof makeWorkAttemptStore>["publishSnapshot"];
  installWorktree: Parameters<typeof prepareWorkWorkspace>[0]["install"];
}) {
  const start = Effect.fn("SilanDelegationService.start")(
    function* (
      authorize: Authorize,
      input: SilanStartWorkInput,
      notify: Notify,
      requestedByRunId?: SilanRunId,
      notifyBot: PublishBotEvent = noopBotNotify,
      rework?: Rework,
    ) {
      const owner = yield* authorize;
      let provisioned: string | undefined;
      let launchRuntimeMode: RuntimeMode = "auto-accept-edits";
      let launchInteractionMode: ProviderInteractionMode = "default";
      let botGuidanceHeader: string | undefined;
      let botRoleInTask: SilanBotThreadRole = "lead";
      let botEffectiveAccess: SilanBotAccessLevel = "workspaceWrite";
      let botDisclosure:
        | Effect.Success<
            ReturnType<SilanBotService["Service"]["prepareDelegatedWorkBot"]>
          >["disclosure"]
        | undefined;
      let repair: SilanWorkVerificationRecord["criteria"] | undefined;
      let repairNote: string | undefined;
      let priorHandoff: SilanWorkResult["gitHandoff"];
      let reuseThread = false;
      const committed = yield* store
        .commitWork(
          authorize,
          "startWork",
          input.commandId,
          [
            input.conversationId,
            input.workId,
            input.expectedRevision,
            input.instanceId,
            input.model,
            input.options ?? null,
            requestedByRunId ?? null,
            ...(input.repairNote === undefined ? [] : [input.repairNote]),
            ...(rework === undefined
              ? []
              : [
                  "rework",
                  rework.attempt,
                  rework.expectedHeadCommit,
                  rework.instructions,
                  rework.gateReceiptId ?? null,
                  rework.blindReviewId ?? null,
                ]),
          ],
          Effect.fn("SilanDelegationService.reserve")(function* (_owner, now) {
            const {
              work: currentWork,
              sourceRunId,
              budgetUsed,
            } = yield* policy.get(authorize, input);
            let work = currentWork;
            if (work.revision !== input.expectedRevision) return yield* fail("revisionConflict");
            if (work.executor.kind !== "t3Provider") return yield* fail("invalidScope");
            const requiredCategory = work.categories.includes("write") ? "write" : "read";
            if (work.inputs.length > 0 && !work.categories.includes("read"))
              return yield* fail("invalidScope");
            if (work.expiresAt <= now) return yield* fail("expired");
            if (budgetUsed >= work.budget) return yield* fail("budgetExhausted");
            const prior = yield* latest(work.id);
            if (prior && active(prior.delegation.status)) return yield* fail("alreadyRunning");
            if (prior?.delegation.status === "needsVerification" || prior?.stopPending === 1)
              return yield* fail("invalidResultState");
            const priorResult = prior?.delegation.result;
            if (prior?.pendingMerge || priorResult?.mergeReceipt)
              return yield* fail("invalidResultState");
            if (rework !== undefined) {
              if (
                !prior ||
                prior.delegation.attempt !== rework.attempt ||
                work.resource.kind !== "projectWorktree" ||
                prior.directory !== work.resource.directory ||
                !work.categories.includes("write")
              )
                return yield* fail("invalidResultState");
              if (
                !/^[a-f0-9]{40}$/u.test(rework.expectedHeadCommit) ||
                rework.instructions.trim().length === 0 ||
                rework.instructions.length > SILAN_WORK_MAX_REPAIR_NOTE_LENGTH
              )
                return yield* fail("invalidInputs");
              const head = yield* execution
                .readHeadCommit(prior.directory)
                .pipe(Effect.mapError(() => fail("gitHandoffUnavailable")));
              if (head !== rework.expectedHeadCommit) return yield* fail("headCommitMismatch");
              const previousThread = yield* execution
                .getThreadRecords(prior.delegation.threadId, ["runs"])
                .pipe(
                  Effect.catchTags({
                    SilanExecutionError: (error) =>
                      error.reason === "threadNotFound"
                        ? Effect.undefined
                        : Effect.fail(fail("providerUnavailable")),
                  }),
                );
              if (previousThread?.runs.some(({ status }) => isLiveWorkRun(status)))
                return yield* fail("alreadyRunning");
              reuseThread =
                previousThread !== undefined &&
                previousThread.thread.deletedAt === null &&
                previousThread.thread.archivedAt === null &&
                previousThread.thread.worktreePath === prior.directory;
              priorHandoff = priorResult?.gitHandoff;
              if (work.status === "completed") work = yield* policy.advanceResult(work, "approved");
            } else if (
              priorResult &&
              priorResult.status !== "verificationFailed" &&
              priorResult.status !== "boundaryViolation"
            ) {
              return yield* fail("invalidResultState");
            }
            const grant = yield* policy.grant(authorize, work.id, requiredCategory);
            repair = priorResult?.verification?.criteria;
            // A repairNote only exists on a repair start; on a first attempt
            // it would silently disappear, so the input is rejected instead.
            if (
              input.repairNote !== undefined &&
              (priorResult === undefined ||
                input.repairNote.length > SILAN_WORK_MAX_REPAIR_NOTE_LENGTH)
            )
              return yield* fail("invalidInputs");
            repairNote = rework?.instructions.trim() ?? input.repairNote;
            if (
              work.options !== undefined &&
              input.options !== undefined &&
              !workModelOptionsEqual(work.options, input.options)
            )
              return yield* fail("executorMismatch");
            const selected = work.approval;
            const requestedOptions = input.options ?? selected?.selectedOptions ?? work.options;
            if (
              (selected?.selectedInstanceId !== undefined &&
                selected.selectedInstanceId !== input.instanceId) ||
              (selected?.selectedModel !== undefined && selected.selectedModel !== input.model) ||
              (selected?.selectedOptions !== undefined &&
                !workModelOptionsEqual(selected.selectedOptions, requestedOptions))
            )
              return yield* fail("executorMismatch");
            const driver = yield* execution
              .getProviderDriver(input.instanceId)
              .pipe(Effect.mapError(() => fail("providerUnavailable")));
            if (work.credentialBindings !== undefined && work.credentialBindings.length > 0) {
              if (work.approval?.by !== "user") {
                return yield* fail("notApproved");
              }
              const capabilities = yield* execution
                .getProviderCapabilities(input.instanceId)
                .pipe(Effect.mapError(() => fail("providerUnavailable")));
              if (!silanExecutionProviderSupportsRuntimeCredentialsEnv(capabilities)) {
                return yield* fail("credentialUnsupported");
              }
              if (credentials === undefined) {
                return yield* fail("credentialDenied");
              }
              for (const binding of work.credentialBindings) {
                yield* credentials
                  .validateBinding(owner, {
                    credentialId: binding.credentialId,
                    spaceId: work.spaceId ?? null,
                    target: "work",
                  })
                  .pipe(
                    Effect.mapError((err) =>
                      err.reason === "revoked"
                        ? fail("credentialRevoked")
                        : fail("credentialDenied"),
                    ),
                  );
              }
            }
            const settings = yield* delegationSettings();
            if (work.approval?.autoStart?.status === "queued_to_start") {
              const [capacity] = yield* sql<{ readonly occupied: number }>`
                SELECT count(*) AS occupied FROM silan_work_delegations d
                JOIN silan_work w ON d.work_id = w.id
                WHERE w.environment_id = ${owner.environmentId} AND d.status IN ('starting', 'running')
              `;
              if ((capacity?.occupied ?? 0) >= settings.maxConcurrent)
                return yield* fail("concurrencyLimit");
            }
            const enabled = yield* execution.listProviderAdapterIds();
            if (enabled === undefined) {
              return yield* fail("providerUnavailable");
            }
            if (!executorAllowed(settings, input.instanceId, [...enabled])) {
              return yield* fail("outOfScope");
            }
            launchRuntimeMode = workRuntimeMode(driver);
            launchInteractionMode = requiredCategory === "read" ? "plan" : "default";
            if (requiredCategory === "read") {
              launchRuntimeMode = "approval-required";
            }
            let botOptions: SilanStartWorkInput["options"];
            if (work.botId !== undefined) {
              if (!bots) return yield* fail("invalidScope");
              const preparedBot = yield* bots
                .prepareDelegatedWorkBot(owner, {
                  botId: work.botId,
                  spaceId: work.spaceId,
                  projectId: work.projectId,
                  workId: work.id,
                  workGoal: work.goal,
                  instanceId: input.instanceId,
                  driver,
                  isGitRepository: work.resource.kind === "projectWorktree",
                  delegationSettings: settings,
                })
                .pipe(
                  Effect.mapError((err) =>
                    err.reason === "botPaused" || err.reason === "botNotActive"
                      ? fail("denied")
                      : err.reason === "crossSpaceForbidden" || err.reason === "notSpaceMember"
                        ? fail("crossSpaceForbidden")
                        : fail("outOfScope"),
                  ),
                );
              const botRunner = preparedBot.bot.defaultRunner;
              if (
                botRunner.kind === "codingCli" &&
                botRunner.instanceId === input.instanceId &&
                botRunner.model === input.model
              )
                botOptions = botRunner.options;
              launchRuntimeMode = preparedBot.plan.runtimeMode;
              launchInteractionMode =
                requiredCategory === "read" ? "plan" : preparedBot.plan.interactionMode;
              if (launchInteractionMode === "plan") {
                launchRuntimeMode = "approval-required";
              }
              botGuidanceHeader = preparedBot.guidanceHeader;
              botDisclosure = preparedBot.disclosure;
              botRoleInTask =
                requiredCategory === "read" ? "reviewer" : preparedBot.plan.roleInTask;
              botEffectiveAccess =
                requiredCategory === "read" ? "readOnly" : preparedBot.plan.effectiveAccess;
            }
            const validatedOptions = yield* validateWorkModelOptions(execution, {
              instanceId: input.instanceId,
              model: input.model,
              options: requestedOptions ?? botOptions,
            });
            yield* verifyInputs(work);
            const id = yield* random.uuidV4();
            const isProjectWorktree = work.resource.kind === "projectWorktree";
            const directory = isProjectWorktree
              ? work.resource.directory
              : path.join(work.resource.directory, "workspace-" + id);
            // Executor/path rules are decidable only here, once the instance
            // and directory are known. A user approval already satisfies them;
            // an Silan self-approval bounces back to proposed for the user.
            const matchedRule = settings.askBefore.find((rule) =>
              askRuleMatches(rule, {
                actions: work.actions ?? [],
                instanceId: input.instanceId,
                directory,
              }),
            );
            if (matchedRule !== undefined && work.approval?.by !== "user") {
              const next: SilanWork = {
                ...work,
                status: "proposed",
                revision: SilanRevision.make(work.revision + 1),
                approval: {
                  ...work.approval,
                  by: "silan",
                  decision: "asked",
                  at: now,
                  parameterHash: work.approval?.parameterHash ?? grant.approvedParameterHash,
                  scope: scopeSnapshot(settings),
                  pendingReasons: ["askBefore"],
                  matchedAskRule: matchedRule,
                  selectedInstanceId: input.instanceId,
                  selectedModel: input.model,
                  ...(validatedOptions === undefined ? {} : { selectedOptions: validatedOptions }),
                },
              };
              yield* sql`
                UPDATE silan_work SET status = ${next.status}, work_json = json_set(${encodeWorkJson(next)}, '$.mountSpecProvenance', json_extract(work_json, '$.mountSpecProvenance')),
                  approved_parameter_hash = ${null}
                WHERE id = ${work.id}
              `;
              yield* sql`DELETE FROM silan_work_claims WHERE work_id = ${work.id}`;
              return { work: next };
            }
            if (!isProjectWorktree) {
              yield* fs
                .makeDirectory(directory, { mode: 0o700 })
                .pipe(Effect.mapError(() => fail("sandboxUnavailable")));
              provisioned = directory;
              // Each attempt reads a read-only copy of the pinned inputs inside
              // its own directory; the digest-verified originals stay at the
              // Work root, so an outside read never has to happen.
              for (const input of work.inputs) {
                const copy = path.join(directory, input.file);
                yield* fs
                  .makeDirectory(path.dirname(copy), { recursive: true })
                  .pipe(Effect.mapError(() => fail("sandboxUnavailable")));
                yield* fs
                  .copyFile(path.join(work.resource.directory, input.file), copy)
                  .pipe(Effect.mapError(() => fail("sandboxUnavailable")));
                yield* fs
                  .chmod(copy, 0o400)
                  .pipe(Effect.mapError(() => fail("sandboxUnavailable")));
              }
            }
            const claim = yield* policy.claim(authorize, grant, {
              workId: work.id,
              directory,
              category: requiredCategory,
              budget: 1,
              parameters: workParameters(work),
            });
            const delegation: SilanWorkDelegation = {
              attempt: (prior?.delegation.attempt ?? 0) + 1,
              threadId: reuseThread && prior ? prior.delegation.threadId : silanWorkThreadId(id),
              sourceRunId,
              ...(requestedByRunId === undefined ? {} : { requestedByRunId }),
              instanceId: input.instanceId,
              model: input.model,
              ...(validatedOptions === undefined ? {} : { options: validatedOptions }),
              status: "starting",
              requestedAt: now,
              events: [{ type: "starting", at: now }],
              ...(repairNote === undefined ? {} : { repairNote }),
            };
            if (reuseThread && prior) {
              // The unique index tracks the latest binding. Historical attempts retain the actual ID in JSON.
              yield* sql`UPDATE silan_work_delegations SET thread_id = ${`history:${work.id}:${prior.delegation.attempt}`}
                WHERE work_id = ${work.id} AND attempt = ${prior.delegation.attempt}`;
            }
            yield* sql`
            INSERT INTO silan_work_delegations (work_id, attempt, thread_id, claim_id, directory, status, delegation_json, start_command_id)
            VALUES (${work.id}, ${delegation.attempt}, ${delegation.threadId}, ${claim.id}, ${directory},
              ${delegation.status}, ${encode(delegation)}, ${input.commandId})
          `;
            if (work.botId !== undefined && bots) {
              const assignedProjectId =
                work.projectId ?? ProjectId.make(`silan-work:${work.environmentId}`);
              yield* bots.registerWorkThreadAssignment(owner, {
                threadId: delegation.threadId,
                botId: work.botId,
                spaceId: work.spaceId ?? null,
                mountId: work.mountId ?? null,
                projectId: assignedProjectId,
                workId: work.id,
                conversationId: work.conversationId,
                roleInTask: botRoleInTask,
                effectiveAccess: botEffectiveAccess,
                headline: work.title,
                now,
                disclosure: botDisclosure,
              });
            }
            const approval = work.approval;
            const started = (() => {
              if (!approval || (approval.startedAt && !approval.autoStart)) return work;
              const { autoStart: _autoStart, ...selection } = approval;
              return { ...work, approval: { ...selection, startedAt: approval.startedAt ?? now } };
            })();
            if (started !== work) {
              yield* sql`UPDATE silan_work SET work_json = json_set(${encodeWorkJson(started)}, '$.mountSpecProvenance', json_extract(work_json, '$.mountSpecProvenance'))
                WHERE id = ${work.id}`;
            }
            return { work: { ...started, delegation } };
          }),
        )
        .pipe(
          Effect.onError(() =>
            provisioned
              ? fs.remove(provisioned, { recursive: true }).pipe(Effect.ignore)
              : Effect.void,
          ),
        );
      if (committed.replayed) return committed;
      const work = committed.result.work;
      // An askBefore match bounced the Work back to the user: nothing launched.
      if (work.status === "proposed") {
        yield* policy.releaseWorktree(owner, { workId: work.id }).pipe(Effect.ignore);
        yield* publishWorkLifecycle({ kind: "blocked", work, sequence: committed.sequence });
        yield* notify(work, committed.sequence);
        return committed;
      }
      const row = yield* latest(work.id);
      if (!row) return yield* fail("notFound");
      yield* notify(work, committed.sequence);
      if (work.botId !== undefined && bots) {
        yield* bots.publishActivityForBot(owner, work.botId, notifyBot).pipe(Effect.ignore);
      }
      const { delegation, directory } = row;
      const launched = yield* Effect.result(
        Effect.gen(function* () {
          let targetProjectId: ProjectId;
          if (work.resource.kind === "projectWorktree") {
            if (work.spaceId !== undefined && spaces) {
              const resolvedMount = yield* spaces.resolveSpaceMount(owner, {
                spaceId: work.spaceId,
                mountId: work.mountId,
                projectId: work.resource.projectId,
              });
              if (!resolvedMount.ok) {
                return yield* fail("invalidScope");
              }
              const mount = resolvedMount.mount;
              const mountWorkspaceRoot = mount.workspaceRoot;
              if (mountWorkspaceRoot === null) {
                return yield* fail("invalidScope");
              }
              targetProjectId =
                execution.available.projects &&
                Object.hasOwn(execution, "ensureExecutionProject") &&
                execution.ensureExecutionProject
                  ? yield* execution.ensureExecutionProject({
                      commandId: CommandId.make(`silan-work:mount-project:${delegation.threadId}`),
                      projectId: mount.projectId,
                      workspaceRoot: mountWorkspaceRoot,
                      title: mount.label ?? mount.repoTitle ?? path.basename(mountWorkspaceRoot),
                    })
                  : mount.projectId;
            } else {
              const workProjectId = work.resource.projectId;
              const mount = spaces
                ? yield* spaces.findMountByProjectId(owner, workProjectId)
                : undefined;
              if (mount && !mount.missing && mount.workspaceRoot !== null) {
                targetProjectId =
                  execution.available.projects &&
                  Object.hasOwn(execution, "ensureExecutionProject") &&
                  execution.ensureExecutionProject
                    ? yield* execution.ensureExecutionProject({
                        commandId: CommandId.make(
                          `silan-work:mount-project:${delegation.threadId}`,
                        ),
                        projectId: mount.projectId,
                        workspaceRoot: mount.workspaceRoot,
                        title: mount.label ?? mount.repoTitle ?? path.basename(mount.workspaceRoot),
                      })
                    : mount.projectId;
              } else {
                const projects = yield* execution.listProjects();
                const existingProject = projects.find(
                  (project) => project.id === workProjectId && project.deletedAt === null,
                );
                if (!existingProject) {
                  return yield* fail("invalidScope");
                }
                targetProjectId = existingProject.id;
              }
            }
          } else {
            yield* execution.initRepository(directory);
            // Retire auto-bootstrapping legacy "Silan Work" fake projects; use the deterministic
            // internal sandbox projectId directly (read-only compatible with legacy rows).
            targetProjectId = ProjectId.make(`silan-work:${work.environmentId}`);
          }
          yield* policy.withClaim(authorize, work.id, row.claimId, () => Effect.void);
          if (work.resource.kind === "projectWorktree") {
            const ready = yield* prepareWorkWorkspace({
              directory,
              install: installWorktree,
              onStatus: (setupStatus) =>
                publishSnapshot(
                  owner,
                  work,
                  row.claimId,
                  (previous) => ({ ...previous, setupStatus }),
                  notify,
                ).pipe(Effect.ignore),
            }).pipe(
              Effect.provideService(FileSystem.FileSystem, fs),
              Effect.provideService(Path.Path, path),
            );
            if (!ready) return yield* fail("sandboxUnavailable");
            yield* policy.withClaim(authorize, work.id, row.claimId, () => Effect.void);
          }
          let runtimeCredentials:
            | Array<RuntimeCredentialLease.RuntimeCredentialLeaseEntry>
            | undefined;
          if (work.credentialBindings !== undefined && work.credentialBindings.length > 0) {
            if (credentials === undefined) {
              return yield* fail("credentialDenied");
            }
            runtimeCredentials = [];
            for (const binding of work.credentialBindings) {
              const resolved = yield* credentials
                .resolveForExecution(owner, {
                  credentialId: binding.credentialId,
                  spaceId: work.spaceId ?? null,
                  target: "work",
                  actorKind: "work",
                  actorRef: `work:${work.id}:attempt:${delegation.attempt}`,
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
          }
          return yield* execution
            .launchThread({
              commandId: CommandId.make(
                reuseThread
                  ? `silan-work:launch:${delegation.threadId}:attempt:${delegation.attempt}`
                  : `silan-work:launch:${delegation.threadId}`,
              ),
              threadId: delegation.threadId,
              ...(reuseThread ? { reuseExistingThread: true, resumeSilanWork: true } : {}),
              ...(work.resource.kind === "projectWorktree"
                ? { controlledWorktreeSetup: true }
                : {}),
              projectId: targetProjectId,
              title: work.title,
              modelSelection: {
                instanceId: delegation.instanceId,
                model: delegation.model,
                ...(delegation.options === undefined ? {} : { options: delegation.options }),
              },
              runtimeMode: launchRuntimeMode,
              interactionMode: launchInteractionMode,
              workspaceStrategy: { type: "existing_worktree", worktreePath: directory },
              initialMessage: {
                ...(rework === undefined
                  ? {}
                  : { messageId: workAttemptMessageId(work.id, delegation.attempt) }),
                text: workPrompt(work, repair, repairNote, {
                  isProjectWorktree: work.resource.kind === "projectWorktree",
                  guidanceHeader: botGuidanceHeader,
                  readOnly: launchInteractionMode === "plan",
                  ...(rework === undefined
                    ? {}
                    : {
                        rework: {
                          ...(priorHandoff === undefined
                            ? {}
                            : {
                                previousBaseCommit: priorHandoff.baseCommit,
                                previousHeadCommit: priorHandoff.headCommit,
                                dirtyWorktree: priorHandoff.dirtyWorktree,
                              }),
                          expectedHeadCommit: rework.expectedHeadCommit,
                          gateReceiptId: rework.gateReceiptId,
                          blindReviewId: rework.blindReviewId,
                        },
                      }),
                }),
                attachments: [],
              },
              createdBy: "agent",
              creationSource: "server",
              ...(runtimeCredentials === undefined
                ? {}
                : { runtimeCredentials, workRuntimeCredentialLease: true }),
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
      const launchedRun = (runs: ReadonlyArray<SilanExecutionRun>) =>
        runs.find(
          ({ userMessageId }) =>
            userMessageId === workAttemptMessageId(work.id, delegation.attempt),
        ) ?? (reuseThread ? undefined : runs.find(({ ordinal }) => ordinal === 1));
      const runId = Result.isSuccess(launched)
        ? (launched.success.runId ?? launchedRun(launched.success.projection.runs)?.id)
        : Option.getOrUndefined(
            yield* execution.getThreadRecords(delegation.threadId, ["runs"]).pipe(
              Effect.map((records) => launchedRun(records.runs)?.id),
              Effect.option,
            ),
          );
      if (runId === undefined) {
        yield* releaseThreadLease(delegation.threadId);
        if (Result.isFailure(launched)) {
          yield* Effect.logWarning("Silan Work launch failed", {
            workId: work.id,
            cause: launched.failure,
          });
        }
        const at = DateTime.formatIso(yield* DateTime.now);
        yield* update(owner, work.id, row, { type: "failed", at }, 0, notify).pipe(
          Effect.catchIf(
            (error) => isWorkError(error) && error.reason === "expired",
            () => expire(owner, work, row, notify),
          ),
        );
        if (work.botId !== undefined && bots) {
          yield* bots
            .updateWorkThreadStatus(owner, delegation.threadId, "failed", undefined, 0, at)
            .pipe(Effect.ignore);
          yield* bots
            .recordBotOutcome(
              owner,
              work.botId,
              "failed",
              { workId: work.id, threadId: delegation.threadId },
              notifyBot,
            )
            .pipe(Effect.ignore);
          yield* bots.publishActivityForBot(owner, work.botId, notifyBot).pipe(Effect.ignore);
        }
        if (
          Result.isFailure(launched) &&
          isWorkError(launched.failure) &&
          (launched.failure.reason === "credentialRevoked" ||
            launched.failure.reason === "credentialDenied" ||
            launched.failure.reason === "credentialUnsupported")
        ) {
          return yield* launched.failure;
        }
      } else {
        const confirmedSelection = buildConfirmedWorkSelection({
          instanceId: delegation.instanceId,
          model: delegation.model,
          options: delegation.options,
          reportedSelection: Result.isSuccess(launched)
            ? launched.success.projection.thread?.modelSelection
            : undefined,
        });
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const current = yield* latest(work.id);
            if (current?.claimId === row.claimId) {
              yield* save(
                work.id,
                { ...current.delegation, runId, confirmedSelection },
                current.providerSequence,
              );
            }
          }),
        );
        yield* follow(owner, work, row, runId, notify, notifyBot);
      }
      const trimmedRepairNote = repairNote?.trim();
      if (bots && trimmedRepairNote && trimmedRepairNote.length > 0) {
        yield* Effect.gen(function* () {
          let targetBotId: SilanBotId | undefined = work.botId;
          if (targetBotId === undefined) {
            const threadIdentity = yield* bots.readBotThreadIdentity(
              owner.environmentId,
              delegation.threadId,
            );
            targetBotId = threadIdentity?.botId;
          }
          if (targetBotId === undefined && work.spaceId !== undefined) {
            const [spaceGov] = yield* sql<{ readonly leadBotId: SilanBotId | null }>`
              SELECT lead_bot_id AS leadBotId FROM silan_space_governance
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND space_id = ${work.spaceId}
                AND lead_kind = 'bot'
                AND lead_bot_id IS NOT NULL
              LIMIT 1
            `;
            if (spaceGov?.leadBotId) targetBotId = spaceGov.leadBotId;
          }
          if (targetBotId === undefined) {
            const projectId =
              work.projectId ??
              (work.resource.kind === "projectWorktree" ? work.resource.projectId : undefined);
            if (projectId !== undefined) {
              const [projGov] = yield* sql<{ readonly leadBotId: SilanBotId | null }>`
                SELECT lead_bot_id AS leadBotId FROM silan_project_governance
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND project_id = ${projectId}
                  AND lead_kind = 'bot'
                  AND lead_bot_id IS NOT NULL
                LIMIT 1
              `;
              if (projGov?.leadBotId) targetBotId = projGov.leadBotId;
            }
          }
          if (targetBotId === undefined) return;
          yield* bots.recordBotSkillLesson(
            Effect.succeed(owner),
            {
              commandId: CommandId.make(`silan-work:rework-lesson:${input.commandId}`),
              botId: targetBotId,
              lesson: trimmedRepairNote,
              sourceThreadId: delegation.threadId,
            },
            (event) =>
              notifyBot({
                type: "notesChanged",
                environmentId: event.environmentId,
                ownerScope: event.ownerScope,
                sequence: event.sequence,
                changes: [event.change],
              }),
          );
        }).pipe(Effect.ignore);
      }
      return {
        ...committed,
        result: { ...committed.result, work: yield* check(Effect.succeed(owner), input) },
      };
    },
    (effect, _authorize, input) =>
      lock.withLock(
        input.workId,
        Effect.uninterruptible(effect.pipe(Effect.catchTags({ SqlError: failed }))),
      ),
  );

  const requestWorkRework = Effect.fn("SilanDelegationService.requestWorkRework")(
    function* (
      authorize: Authorize,
      input: SilanRequestWorkReworkInput,
      notify: Notify,
      notifyBot?: PublishBotEvent,
    ) {
      yield* policy.get(authorize, input);
      const prior = yield* latest(input.workId);
      if (!prior) return yield* fail("invalidResultState");
      return yield* start(
        authorize,
        {
          commandId: input.commandId,
          conversationId: input.conversationId,
          workId: input.workId,
          expectedRevision: input.expectedRevision,
          instanceId: prior.delegation.instanceId,
          model: prior.delegation.model,
          ...(prior.delegation.options === undefined ? {} : { options: prior.delegation.options }),
        },
        notify,
        undefined,
        notifyBot,
        input,
      );
    },
    Effect.catchTags({ SqlError: failed }),
  );

  return { start, requestWorkRework };
}
