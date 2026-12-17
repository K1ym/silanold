import { publishWorkLifecycle } from "./workLifecycle.ts";
import {
  encodePinnedWorkSpecs,
  type makeReadWorkMountSpec,
  type SilanWorkMountSpec,
} from "./workMountInputs.ts";
import { SILAN_WORK_MAX_INPUTS } from "@t3tools/contracts/silan/work";
import type * as SilanExecutionPort from "../port/SilanExecutionPort.ts";
import { type CommandId, type ProjectId } from "@t3tools/contracts";
import {
  SilanRevision,
  type SilanRunId,
  type SilanSpaceId,
  type SilanSpaceMountId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanWork,
  SilanWorkId,
  SilanWorkProposal,
  type SilanDecideWorkInput,
  type SilanWorkApproval,
} from "@t3tools/contracts/silan/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerConfig } from "../../ports/HostPort.ts";
import { SilanBotService } from "../SilanBotService.ts";
import { evaluateSelfApproval } from "../SilanDelegationScope.ts";
import { hasDuplicateWorkModelOptions } from "../workModelOptions.ts";
import { SilanRunStore } from "../../foundation/SilanRunStore.ts";
import { SilanSpaces } from "../../foundation/SilanSpaces.ts";
import { SilanStore } from "../../foundation/SilanStore.ts";
import {
  SilanMemoryStore,
  type SilanGrantMemoriesToBotResult,
} from "../../memory/SilanMemoryStore.ts";
import { canonicalWorkPath } from "../SilanWorkFiles.ts";
import {
  encodeWork,
  decodeProposal,
  listLimit,
  sandboxLocation,
  type Authorize,
  type ConversationWorkScope,
  scopeSnapshot,
  fail,
  sandboxError,
  scopeError,
  sqlError,
  nextRevision,
  workParameters,
  visibleWork,
  lookupInput,
} from "./workPolicyModel.ts";
import { type makeWorkPolicyRecords } from "./workPolicyRecords.ts";
import { type makeWorkPolicyWorkspace } from "./workPolicyWorkspace.ts";
import { findOverlappingTargetWork } from "./workTargetDedupe.ts";

export function makeWorkPolicyApproval({
  store,
  readMountSpec,
  execution,
  runs,
  sql,
  random,
  config,
  path,
  bots,
  spaces,
  unifiedMemory,
  validateWorkCredentialBindings,
  exportPinnedNote,
  hashParameters,
  delegationSettings,
  enabledExecutors,
  activeDelegations,
  readOwned,
  provisionWork,
  releaseWorktree,
}: {
  store: SilanStore["Service"];
  readMountSpec: ReturnType<typeof makeReadWorkMountSpec>;
  execution: SilanExecutionPort.SilanExecutionPort["Service"] | undefined;
  runs: SilanRunStore["Service"];
  sql: SqlClient.SqlClient;
  random: SecureRandom.SecureRandom["Service"];
  config: ServerConfig.ServerConfig["Service"] | undefined;
  path: Path.Path | undefined;
  bots: SilanBotService["Service"] | undefined;
  spaces: SilanSpaces["Service"] | undefined;
  unifiedMemory: SilanMemoryStore["Service"] | undefined;
  validateWorkCredentialBindings: ReturnType<
    typeof makeWorkPolicyRecords
  >["validateWorkCredentialBindings"];
  exportPinnedNote: ReturnType<typeof makeWorkPolicyRecords>["exportPinnedNote"];
  hashParameters: ReturnType<typeof makeWorkPolicyRecords>["hashParameters"];
  delegationSettings: ReturnType<typeof makeWorkPolicyRecords>["delegationSettings"];
  enabledExecutors: ReturnType<typeof makeWorkPolicyRecords>["enabledExecutors"];
  activeDelegations: ReturnType<typeof makeWorkPolicyRecords>["activeDelegations"];
  readOwned: ReturnType<typeof makeWorkPolicyRecords>["readOwned"];
  provisionWork: ReturnType<typeof makeWorkPolicyWorkspace>["provisionWork"];
  releaseWorktree: ReturnType<typeof makeWorkPolicyWorkspace>["releaseWorktree"];
}) {
  const propose = Effect.fn("SilanWorkPolicy.propose")(function* (
    authorize: Authorize,
    source: ConversationWorkScope & { readonly id: SilanRunId },
    commandId: CommandId,
    params: SilanWorkProposal,
    /** Configured server name and original tool name for `askBefore` mcp rules. */
    mcpTarget?: { readonly server: string; readonly tool: string },
    mountSpecs: ReadonlyArray<SilanWorkMountSpec> = params.specMaterials ?? [],
    options?: { readonly deduplicateTarget?: boolean | undefined },
  ) {
    const decoded = yield* decodeProposal(params).pipe(Effect.mapError(scopeError));
    if (
      decoded.mcpOperation &&
      (decoded.budget !== 1 ||
        decoded.categories.length !== 1 ||
        decoded.categories[0] !== "write" ||
        decoded.botId ||
        decoded.spaceId ||
        decoded.mountId ||
        decoded.target ||
        decoded.projectId ||
        decoded.acceptance ||
        decoded.materialIds?.length ||
        decoded.includePinnedNote ||
        decoded.matterId ||
        decoded.grantedMemoryIds?.length ||
        decoded.credentialBindings?.length ||
        decoded.baseRef !== undefined ||
        decoded.options?.length)
    )
      return yield* scopeError();
    if (hasDuplicateWorkModelOptions(decoded.options)) {
      return yield* fail("invalidModelOptions");
    }
    if (decoded.grantedMemoryIds && decoded.grantedMemoryIds.length > 0 && !decoded.botId) {
      return yield* scopeError();
    }
    const acceptance: Array<NonNullable<SilanWorkProposal["acceptance"]>[number]> = [];
    for (const criterion of decoded.acceptance ?? []) {
      if (!criterion.check) {
        acceptance.push(criterion);
        continue;
      }
      const path = canonicalWorkPath(criterion.check.path);
      if (!path) return yield* scopeError();
      acceptance.push({ ...criterion, check: { ...criterion.check, path } });
    }
    if (decoded.acceptance && !decoded.categories.includes("read")) return yield* scopeError();
    const proposal = decoded.acceptance ? { ...decoded, acceptance } : decoded;
    if (
      mountSpecs.length > 0 &&
      (!proposal.categories.includes("read") ||
        proposal.mcpOperation ||
        (proposal.materialIds?.length ?? 0) +
          (proposal.includePinnedNote ? 1 : 0) +
          mountSpecs.length >
          SILAN_WORK_MAX_INPUTS)
    )
      return yield* fail("invalidInputs");
    let memoryGrants: SilanGrantMemoriesToBotResult | undefined;
    let reusedExisting = false;
    const committed = yield* store.commitWork(
      authorize,
      "proposeWork",
      commandId,
      [source.id, source.conversationId, proposal, ...(mountSpecs.length > 0 ? [mountSpecs] : [])],
      Effect.fn("SilanWorkPolicy.insertProposal")(function* (owner, now) {
        const conversation = yield* store.readConversation(owner, source.conversationId);
        if (conversation.lifecycle !== "active") return yield* fail("denied");
        if (proposal.matterId) {
          return yield* fail("invalidScope");
        }
        const activeSpaceId = conversation.spaceId ?? null;
        if (
          proposal.spaceId !== undefined &&
          (activeSpaceId === null || proposal.spaceId !== activeSpaceId)
        ) {
          return yield* fail("crossSpaceForbidden");
        }
        if (
          proposal.target === "sandbox" &&
          (proposal.mountId !== undefined || proposal.projectId !== undefined)
        ) {
          return yield* fail("invalidScope");
        }

        let resolvedSpaceId: SilanSpaceId | undefined = activeSpaceId ?? undefined;
        let resolvedMountId: SilanSpaceMountId | undefined;
        let resolvedProjectId: ProjectId | undefined;
        let targetWorkspaceRoot: string | undefined;
        // A Git target keeps the isolated-worktree path; a probed non-Git
        // folder becomes mountedFolder and edits the live mount root.
        let resolvedIsGit = true;

        if (!proposal.mcpOperation) {
          if (activeSpaceId !== null) {
            if (proposal.target !== "sandbox") {
              if (!spaces) return yield* sandboxError();
              const conversationMountId =
                proposal.mountId === undefined && proposal.projectId === undefined
                  ? (conversation.mountId ?? undefined)
                  : undefined;
              let resolved = yield* spaces.resolveSpaceMount(owner, {
                spaceId: activeSpaceId,
                mountId: proposal.mountId ?? conversationMountId,
                projectId: proposal.projectId,
              });
              if (
                !resolved.ok &&
                resolved.reason === "mountNotFound" &&
                proposal.mountId === undefined &&
                conversationMountId !== undefined
              ) {
                resolved = yield* spaces.resolveSpaceMount(owner, {
                  spaceId: activeSpaceId,
                  projectId: proposal.projectId,
                });
              }
              if (!resolved.ok) {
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
                    return yield* fail("invalidScope");
                }
              }
              if (resolved.mount.workspaceRoot === null) {
                return yield* fail("mountMissing");
              }
              resolvedMountId = resolved.mount.id;
              resolvedProjectId = resolved.mount.projectId;
              targetWorkspaceRoot = resolved.mount.workspaceRoot;
              resolvedIsGit = resolved.mount.repoRoot !== null;
            }
          } else {
            if (proposal.mountId !== undefined) {
              return yield* fail("crossSpaceForbidden");
            }
            if (proposal.target === "mountedRepo" && proposal.projectId === undefined) {
              return yield* fail("mountRequired");
            }
            if (proposal.projectId !== undefined) {
              const mount = spaces
                ? yield* spaces.findMountByProjectId(owner, proposal.projectId)
                : undefined;
              if (mount) {
                if (mount.missing || mount.workspaceRoot === null) {
                  return yield* fail("mountMissing");
                }
                resolvedMountId = mount.id;
                resolvedProjectId = mount.projectId;
                targetWorkspaceRoot = mount.workspaceRoot;
                resolvedIsGit = mount.repoRoot !== null;
              } else {
                if (!execution?.available.projects) return yield* sandboxError();
                const projects = yield* execution
                  .listProjects()
                  .pipe(Effect.mapError(() => fail("invalidScope")));
                const project = projects.find(
                  (entry) => entry.id === proposal.projectId && entry.deletedAt === null,
                );
                if (!project) return yield* fail("invalidScope");
                resolvedProjectId = project.id;
                targetWorkspaceRoot = project.workspaceRoot;
                if (!execution.available.gitWorkflow && !execution.available.gitWorktrees) {
                  resolvedIsGit = false;
                } else {
                  if (
                    Object.hasOwn(execution, "inspectGitDirectory") &&
                    execution.inspectGitDirectory
                  ) {
                    const git = yield* execution
                      .inspectGitDirectory(project.workspaceRoot)
                      .pipe(Effect.orElseSucceed(() => null));
                    resolvedIsGit = git?.repoRoot != null;
                  } else if (execution.available.gitWorkflow) {
                    const repoRoot = yield* execution
                      .getRepositoryRoot(project.workspaceRoot)
                      .pipe(Effect.orElseSucceed(() => null));
                    resolvedIsGit = repoRoot !== null;
                  }
                }
              }
            }
          }
        }

        if (proposal.botId !== undefined) {
          if (!bots) return yield* fail("invalidScope");
          yield* bots
            .validateWorkBotScope(owner, {
              botId: proposal.botId,
              spaceId: resolvedSpaceId,
              projectId: resolvedProjectId,
              categories: proposal.categories,
            })
            .pipe(
              Effect.mapError((err) =>
                err.reason === "crossSpaceForbidden" || err.reason === "notSpaceMember"
                  ? fail("crossSpaceForbidden")
                  : err.reason === "notFound" ||
                      err.reason === "projectNotFound" ||
                      err.reason === "spaceNotFound"
                    ? fail("invalidScope")
                    : err.reason === "botPaused" || err.reason === "botNotActive"
                      ? fail("denied")
                      : fail("outOfScope"),
              ),
            );
        }
        const [count] = yield* sql<{ readonly active: number }>`
          SELECT COUNT(*) AS active FROM silan_work
          WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
            AND principal_id = ${owner.principalId} AND conversation_id = ${source.conversationId}
            AND status IN ('proposed', 'approved') AND expires_at_ms > ${Date.parse(now)}
        `;
        if (count && count.active >= listLimit) return yield* fail("proposalLimit");

        const sourceRun = yield* runs.get(source.id);
        if (
          !sourceRun ||
          sourceRun.environmentId !== owner.environmentId ||
          sourceRun.ownerScope !== owner.ownerScope ||
          sourceRun.conversationId !== source.conversationId
        )
          return yield* fail("denied");
        if (!proposal.mcpOperation) {
          const [stopped] = yield* sql`
            SELECT 1 FROM silan_work w
            LEFT JOIN silan_work_delegations d ON d.work_id = w.id
              AND d.attempt = (SELECT MAX(attempt) FROM silan_work_delegations WHERE work_id = w.id)
            WHERE w.environment_id = ${owner.environmentId} AND w.owner_scope = ${owner.ownerScope}
              AND w.principal_id = ${owner.principalId} AND w.conversation_id = ${source.conversationId}
              AND d.status = 'cancelled' AND d.stop_command_id IS NOT NULL
              AND (
                ((w.source_run_id = ${source.id} OR json_extract(d.delegation_json,'$.requestedByRunId') = ${source.id})
                  AND (lower(json_extract(w.work_json,'$.title')) = lower(${proposal.title})
                    OR lower(json_extract(w.work_json,'$.goal')) = lower(${proposal.goal})))
                OR EXISTS (SELECT 1 FROM silan_coordinator_events e
                  WHERE e.work_id = w.id AND e.kind = 'work_cancelled' AND e.claimed_by_run_id = ${source.id}))
            LIMIT 1
          `;
          if (stopped) return yield* fail("denied");

          // Deduplicate overlapping write proposals from LLM `proposeWork` targeting
          // the same file/repo in this conversation instead of spawning a second
          // conflicting worktree or zombie pending-approval card (SILAN-008 / NEW-03).
          if (options?.deduplicateTarget === true) {
            const overlapping = yield* findOverlappingTargetWork(sql, owner, {
              conversationId: source.conversationId,
              proposal,
              spaceId: resolvedSpaceId,
              mountId: resolvedMountId,
              projectId: resolvedProjectId,
              isSandbox: resolvedProjectId === undefined,
              nowMs: Date.parse(now),
            });
            if (overlapping !== undefined) {
              reusedExisting = true;
              return { work: overlapping };
            }
          }
        }
        const inputPrefix = resolvedProjectId !== undefined ? ".t3-silan-inputs/inputs" : "inputs";
        const materialIds = proposal.materialIds ?? [];
        const materials =
          materialIds.length === 0
            ? []
            : yield* runs
                .materials(source.id, true)
                .pipe(Effect.mapError(() => fail("invalidInputs")));
        const inputs: Array<SilanWork["inputs"][number]> = [];
        for (const materialId of materialIds) {
          const material = lookupInput(materials, materialId);
          if (!material) return yield* fail("invalidInputs");
          inputs.push({
            source: {
              kind: "material",
              materialId,
              revision: SilanRevision.make(material.revision),
            },
            name: material.name,
            digest: material.digest,
            file: `${inputPrefix}/${inputs.length + 1}.txt`,
          });
        }
        if (proposal.includePinnedNote) {
          const steering = yield* runs.steering(sourceRun.id, "completed");
          const messages = [
            ...steering.toReversed().map(({ inputMessageId }) => inputMessageId),
            sourceRun.inputMessageId,
          ];
          const references = yield* Effect.forEach(messages, (id) =>
            store.readRunInput(sourceRun, id),
          );
          const reference = references.find((turn) => turn?.noteReference)?.noteReference;
          if (!reference) return yield* fail("invalidInputs");
          const note = yield* exportPinnedNote(owner, reference);
          inputs.push({
            source: reference,
            name: note.name,
            digest: note.digest,
            file: `${inputPrefix}/${inputs.length + 1}.md`,
          });
        }
        const pinnedSpecs = yield* Effect.forEach(mountSpecs, (spec) =>
          readMountSpec(owner, resolvedSpaceId, resolvedMountId, spec),
        );
        for (const snapshot of pinnedSpecs) {
          inputs.push({
            source: {
              kind: "material",
              materialId: snapshot.id,
              revision: snapshot.source.revision,
            },
            name: snapshot.name,
            digest: snapshot.digest,
            file: `${inputPrefix}/${inputs.length + 1}.txt`,
          });
        }
        const settings = yield* delegationSettings();
        // Self-approval only ever narrows the ask: an over-scope budget or
        // window is clamped to the configured cap and recorded, not widened.
        const budget = proposal.askUser
          ? proposal.budget
          : Math.min(proposal.budget, settings.maxAttempts);
        const expiresInMinutes = proposal.askUser
          ? proposal.expiresInMinutes
          : Math.min(proposal.expiresInMinutes, settings.maxMinutes);
        const clamped = {
          ...(proposal.budget > budget
            ? { budget: [proposal.budget, budget] as [number, number] }
            : {}),
          ...(proposal.expiresInMinutes > expiresInMinutes
            ? {
                expiresInMinutes: [proposal.expiresInMinutes, expiresInMinutes] as [number, number],
              }
            : {}),
        };
        const id = SilanWorkId.make((yield* random.uuidV4()).replaceAll("-", ""));
        const credentialBindings =
          proposal.credentialBindings !== undefined && proposal.credentialBindings.length > 0
            ? proposal.credentialBindings
            : undefined;
        const credentialDisclosures = yield* validateWorkCredentialBindings(owner, {
          spaceId: resolvedSpaceId ?? null,
          workId: id,
          workTitle: proposal.title,
          botId: proposal.botId,
          bindings: credentialBindings,
        });
        const expiresAt = Date.parse(now) + expiresInMinutes * 60_000;
        const expiresAtIso = DateTime.formatIso(DateTime.makeUnsafe(expiresAt));
        if (
          unifiedMemory &&
          proposal.botId !== undefined &&
          proposal.grantedMemoryIds !== undefined &&
          proposal.grantedMemoryIds.length > 0
        ) {
          memoryGrants = yield* unifiedMemory.grantMemoriesToBot(owner, {
            botId: proposal.botId,
            memoryIds: proposal.grantedMemoryIds,
            grantScope: "work",
            workId: id,
            grantedBy: "silan",
            sourceRunId: source.id,
            reason: proposal.memoryGrantReason ?? proposal.title.slice(0, 160),
            expiresAt: expiresAtIso,
            now,
          });
        }
        const effectiveGrantedIds =
          memoryGrants && memoryGrants.granted.length > 0
            ? memoryGrants.granted.map((grant) => grant.memoryId)
            : undefined;
        const work: SilanWork = {
          ...owner,
          id,
          conversationId: conversation.id,
          ...(proposal.matterId === undefined ? {} : { matterId: proposal.matterId }),
          ...(proposal.correlationId === undefined
            ? {}
            : { correlationId: proposal.correlationId }),
          ...(proposal.baseRef === undefined ? {} : { baseRef: proposal.baseRef }),
          ...(proposal.options === undefined || proposal.options.length === 0
            ? {}
            : { options: proposal.options }),
          ...(proposal.botId === undefined ? {} : { botId: proposal.botId }),
          ...(resolvedSpaceId === undefined ? {} : { spaceId: resolvedSpaceId }),
          ...(resolvedMountId === undefined ? {} : { mountId: resolvedMountId }),
          ...(resolvedProjectId === undefined ? {} : { projectId: resolvedProjectId }),
          title: proposal.title,
          goal: proposal.goal,
          categories: proposal.categories,
          budget,
          ...(proposal.actions === undefined ? {} : { actions: proposal.actions }),
          ...(credentialBindings === undefined ? {} : { credentialBindings }),
          ...(effectiveGrantedIds === undefined ? {} : { grantedMemoryIds: effectiveGrantedIds }),
          ...(effectiveGrantedIds !== undefined && proposal.memoryGrantReason !== undefined
            ? { memoryGrantReason: proposal.memoryGrantReason }
            : {}),
          inputs,
          ...(proposal.acceptance === undefined ? {} : { acceptance: proposal.acceptance }),
          executor: { kind: proposal.mcpOperation ? "silanMcp" : "t3Provider" },
          ...(proposal.mcpOperation ? { mcpOperation: proposal.mcpOperation } : {}),
          resource:
            resolvedProjectId !== undefined
              ? resolvedIsGit
                ? {
                    kind: "projectWorktree",
                    projectId: resolvedProjectId,
                    ...(resolvedSpaceId === undefined ? {} : { spaceId: resolvedSpaceId }),
                    ...(resolvedMountId === undefined ? {} : { mountId: resolvedMountId }),
                    directory: targetWorkspaceRoot ?? sandboxLocation,
                    branch: null,
                    baseCommit: "HEAD",
                  }
                : {
                    kind: "mountedFolder",
                    projectId: resolvedProjectId,
                    ...(resolvedSpaceId === undefined ? {} : { spaceId: resolvedSpaceId }),
                    ...(resolvedMountId === undefined ? {} : { mountId: resolvedMountId }),
                    directory: targetWorkspaceRoot ?? sandboxLocation,
                  }
              : { kind: "sandboxDirectory", directory: sandboxLocation },
          expiresAt: expiresAtIso,
          status: "proposed",
          revision: SilanRevision.make(1),
        };
        const enabled = yield* enabledExecutors();
        const active = yield* activeDelegations(owner);
        const approvalCheckDirectory =
          targetWorkspaceRoot ??
          (config && path ? path.join(config.baseDir, "silan", "work") : undefined);
        const { pendingReasons, matchedAskRule } = evaluateSelfApproval({
          settings,
          askUser: proposal.askUser || mountSpecs.length > 0,
          executorKind: work.executor.kind,
          actions: proposal.actions ?? [],
          budget,
          expiresInMinutes,
          enabledExecutors: enabled,
          activeDelegations: active,
          ...(approvalCheckDirectory === undefined ? {} : { directory: approvalCheckDirectory }),
          ...(mcpTarget === undefined ? {} : { mcp: mcpTarget }),
          ...(credentialBindings === undefined ? {} : { credentialBindings }),
        });
        const parameterHash = yield* hashParameters(workParameters(work));
        const approvalBase = {
          at: now,
          ...(proposal.approvalReason === undefined ? {} : { reason: proposal.approvalReason }),
          parameterHash,
          scope: scopeSnapshot(settings),
          ...(credentialDisclosures === undefined ? {} : { credentialDisclosures }),
          ...(Object.keys(clamped).length > 0 ? { clamped } : {}),
        } satisfies Partial<SilanWorkApproval>;
        if (pendingReasons.length > 0) {
          const pending: SilanWork = {
            ...work,
            approval: {
              by: "silan",
              decision: "asked",
              ...approvalBase,
              pendingReasons: [...pendingReasons],
              ...(matchedAskRule === undefined ? {} : { matchedAskRule }),
            },
          };
          yield* sql`
            INSERT INTO silan_work
              (id, environment_id, owner_scope, principal_id, conversation_id, source_run_id,
              expires_at_ms, status, work_json, space_id, mount_id)
            VALUES (${pending.id}, ${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId},
              ${pending.conversationId}, ${source.id}, ${expiresAt}, ${pending.status},
              json_set(${encodeWork(pending)}, '$.pinnedMountSpecs', json(${encodePinnedWorkSpecs(pinnedSpecs)})),
              ${pending.spaceId ?? null}, ${pending.mountId ?? null})
          `;
          return { work: pending };
        }
        const provisioned = yield* provisionWork(owner, work, source.id);
        const approved: SilanWork = {
          ...work,
          status: "approved",
          resource: provisioned.resource,
          approval: {
            by: "silan",
            decision: "selfApproved",
            ...approvalBase,
            parameterHash: provisioned.approvedHash,
            directory: provisioned.directory,
          },
        };
        yield* sql`
          INSERT INTO silan_work
            (id, environment_id, owner_scope, principal_id, conversation_id, source_run_id,
            expires_at_ms, status, work_json, approved_parameter_hash, sandbox_identity, space_id, mount_id)
          VALUES (${approved.id}, ${owner.environmentId}, ${owner.ownerScope},
            ${owner.principalId}, ${approved.conversationId}, ${source.id}, ${expiresAt},
            ${approved.status}, ${encodeWork(approved)}, ${provisioned.approvedHash},
            ${provisioned.rootIdentity}, ${approved.spaceId ?? null}, ${approved.mountId ?? null})
        `;
        return { work: approved };
      }),
    );
    return {
      ...committed,
      memoryGrants,
      ...(reusedExisting ? { reusedExisting: true as const } : {}),
    };
  });

  const decide = Effect.fn("SilanWorkPolicy.decide")(function* (
    authorize: Authorize,
    input: SilanDecideWorkInput,
    approve: boolean,
    startImmediately = false,
  ) {
    let cleanup: Effect.Effect<void> | undefined;
    return yield* store
      .commitWork(
        authorize,
        approve ? "approveWork" : "revokeWork",
        input.commandId,
        [
          input.conversationId,
          input.workId,
          input.expectedRevision,
          ...(input.startImmediately === undefined &&
          input.instanceId === undefined &&
          input.model === undefined &&
          input.options === undefined
            ? []
            : [
                input.startImmediately ?? null,
                input.instanceId ?? null,
                input.model ?? null,
                input.options ?? null,
              ]),
        ],
        Effect.fn("SilanWorkPolicy.applyDecision")(function* (owner, now) {
          const { work, sourceRunId, sandboxIdentity } = yield* readOwned(owner, input.workId);
          if (work.conversationId !== input.conversationId) return yield* fail("notFound");
          if (work.revision !== input.expectedRevision) return yield* fail("revisionConflict");
          const conversation = yield* store.readConversation(owner, input.conversationId);
          const status = visibleWork(work, Date.parse(now)).status;
          if (status === "expired") return yield* fail("expired");

          let next: SilanWork = {
            ...work,
            status: "revoked",
            revision: nextRevision(work),
            ...(approve ? {} : { revokedAt: now }),
          };
          let approvedHash = null;
          let rootIdentity = sandboxIdentity;
          if (approve) {
            const selectedInstanceId = input.instanceId ?? work.approval?.selectedInstanceId;
            const selectedModel = input.model ?? work.approval?.selectedModel;
            const selectedOptions = input.options ?? work.approval?.selectedOptions;
            if (status !== "proposed" || conversation.lifecycle !== "active")
              return yield* fail("denied");
            if (sandboxIdentity !== null) yield* releaseWorktree(owner, { workId: work.id });
            const provision = yield* provisionWork(owner, work, sourceRunId);
            cleanup = provision.cleanup;
            approvedHash = provision.approvedHash;
            rootIdentity = provision.rootIdentity;
            const scope = yield* delegationSettings().pipe(Effect.map(scopeSnapshot));
            next = {
              ...next,
              status: "approved",
              resource: provision.resource,
              approval: {
                by: "user",
                at: now,
                parameterHash: provision.approvedHash,
                scope,
                directory: provision.directory,
                ...(provision.credentialDisclosures === undefined
                  ? {}
                  : { credentialDisclosures: provision.credentialDisclosures }),
                ...(selectedInstanceId === undefined ? {} : { selectedInstanceId }),
                ...(selectedModel === undefined ? {} : { selectedModel }),
                ...(selectedOptions === undefined ? {} : { selectedOptions }),
                ...(startImmediately && work.executor.kind === "t3Provider"
                  ? {
                      autoStart: { commandId: input.commandId, status: "queued_to_start" as const },
                    }
                  : {}),
              },
            };
          } else if (status !== "proposed" && status !== "approved") {
            return yield* fail("denied");
          }
          yield* sql`
          UPDATE silan_work SET status = ${next.status}, work_json = json_set(${encodeWork(next)}, '$.mountSpecProvenance',
            (SELECT json_group_array(json_remove(value, '$.text')) FROM json_each(work_json, '$.pinnedMountSpecs'))),
            approved_parameter_hash = ${approvedHash}, sandbox_identity = ${rootIdentity}
          WHERE id = ${next.id}
        `;
          if (!approve) {
            yield* sql`DELETE FROM silan_work_claims WHERE work_id = ${next.id}`;
            if (unifiedMemory) {
              yield* unifiedMemory.expireWorkGrants(owner, { workId: next.id, now });
            }
          }
          return { work: next };
        }),
      )
      .pipe(
        Effect.onError(() => cleanup ?? Effect.void),
        Effect.uninterruptible,
      );
  });

  const approveAndPrepare = Effect.fn("SilanWorkPolicy.approveAndPrepare")(function* <A, E, R>(
    authorize: Authorize,
    input: SilanDecideWorkInput,
    start: (
      approval: import("../../foundation/SilanStore.ts").Committed<{ readonly work: SilanWork }>,
    ) => Effect.Effect<A, E, R>,
  ) {
    const approval = yield* sql
      .withTransaction(
        decide(authorize, input, true, input.startImmediately !== false).pipe(
          Effect.tap((committed) =>
            committed.replayed || committed.result.work.approval?.autoStart !== undefined
              ? Effect.void
              : publishWorkLifecycle({
                  kind: "unblocked",
                  work: committed.result.work,
                  sequence: committed.sequence,
                }),
          ),
        ),
      )
      .pipe(Effect.catchTags({ SqlError: sqlError }));
    const execution = yield* start(approval);
    return { approval, execution };
  });

  return { propose, decide, approveAndPrepare };
}
