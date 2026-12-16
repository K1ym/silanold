import { decodePinnedWorkSpecs, isWorkMountSpec } from "./workMountInputs.ts";
import { isLiveWorkRun } from "../SilanRecovery.ts";
import type * as SqlClient from "effect/sql/SqlClient";
import { SilanWorkDelegation } from "@t3tools/contracts/silan/work";
import * as Schema from "effect/Schema";
import { type SilanRunId } from "@t3tools/contracts/silan/domain";
import { type SilanMaterial } from "../../foundation/SilanRunStore.ts";
import { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { ServerConfig } from "../../ports/HostPort.ts";
import * as SilanExecutionPort from "../port/SilanExecutionPort.ts";
import { SilanBotService } from "../SilanBotService.ts";
import { SilanRunStore } from "../../foundation/SilanRunStore.ts";
import { SilanSpaces } from "../../foundation/SilanSpaces.ts";
import { type SilanOwner } from "../../foundation/SilanStore.ts";
import {
  sandboxLocation,
  fail,
  sandboxError,
  scopeError,
  sqlError,
  workParameters,
  lookupInput,
} from "./workPolicyModel.ts";
import { type makeWorkPolicyRecords } from "./workPolicyRecords.ts";

export function makeWorkPolicyWorkspace({
  runs,
  sql,
  readOwned,
  random,
  config,
  fs,
  path,
  execution,
  bots,
  spaces,
  validateWorkCredentialBindings,
  exportPinnedNote,
  hashParameters,
  readApproval,
}: {
  runs: SilanRunStore["Service"];
  sql: SqlClient.SqlClient;
  readOwned: ReturnType<typeof makeWorkPolicyRecords>["readOwned"];
  random: SecureRandom.SecureRandom["Service"];
  config: ServerConfig.ServerConfig["Service"] | undefined;
  fs: FileSystem.FileSystem | undefined;
  path: Path.Path | undefined;
  execution: SilanExecutionPort.SilanExecutionPort["Service"] | undefined;
  bots: SilanBotService["Service"] | undefined;
  spaces: SilanSpaces["Service"] | undefined;
  validateWorkCredentialBindings: ReturnType<
    typeof makeWorkPolicyRecords
  >["validateWorkCredentialBindings"];
  exportPinnedNote: ReturnType<typeof makeWorkPolicyRecords>["exportPinnedNote"];
  hashParameters: ReturnType<typeof makeWorkPolicyRecords>["hashParameters"];
  readApproval: ReturnType<typeof makeWorkPolicyRecords>["readApproval"];
}) {
  const sandboxBase = Effect.fn("SilanWorkPolicy.sandboxBase")(function* (create: boolean) {
    if (!config || !fs || !path) return yield* sandboxError();
    let directory = yield* fs.realPath(config.baseDir);
    for (const segment of sandboxLocation.split("/")) {
      directory = path.join(directory, segment);
      if (create) yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
      const stat = yield* fs.lstat(directory);
      if (stat.type !== "Directory" || (yield* fs.realPath(directory)) !== directory) {
        return yield* sandboxError();
      }
    }
    return { fs, path, directory };
  }, Effect.mapError(sandboxError));

  const identity = (info: FileSystem.File.Info) =>
    Option.map(info.ino, (ino) => `${info.dev}:${ino}`);

  const canonicalDirectory = Effect.fn("SilanWorkPolicy.canonicalDirectory")(function* (
    directory: string,
    parent: string,
  ) {
    if (!fs || !path || !path.isAbsolute(directory) || directory.split(/[/\\]/u).includes(".."))
      return yield* scopeError();
    const relative = path.relative(parent, directory);
    if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
      return yield* scopeError();
    }
    const canonical = yield* fs.realPath(directory).pipe(Effect.mapError(scopeError));
    if (canonical !== path.normalize(directory)) return yield* scopeError();
    const stat = yield* fs.lstat(canonical).pipe(Effect.mapError(scopeError));
    if (stat.type !== "Directory") return yield* scopeError();
    return { directory: canonical, identity: Option.getOrUndefined(identity(stat)) };
  });

  const loadPinnedSpecs = Effect.fn("SilanWorkPolicy.loadPinnedSpecs")(function* (work: SilanWork) {
    if (
      !work.inputs.some(
        ({ source }) => source.kind === "material" && isWorkMountSpec(source.materialId),
      )
    )
      return [] as Effect.Success<ReturnType<typeof decodePinnedWorkSpecs>>;
    const [pinnedRow] = yield* sql<{ json: string | null }>`
      SELECT json_extract(work_json, '$.pinnedMountSpecs') AS json FROM silan_work WHERE id = ${work.id}
    `.pipe(Effect.catchTags({ SqlError: sqlError }));
    return pinnedRow?.json
      ? yield* decodePinnedWorkSpecs(pinnedRow.json).pipe(
          Effect.mapError(() => fail("invalidInputs")),
        )
      : [];
  });

  const resolveInputSnapshot = Effect.fn("SilanWorkPolicy.resolveInputSnapshot")(function* (
    owner: SilanOwner,
    work: SilanWork,
    input: SilanWork["inputs"][number],
    materials: ReadonlyArray<SilanMaterial>,
    pinnedSpecs: Effect.Success<ReturnType<typeof decodePinnedWorkSpecs>>,
  ) {
    const { source } = input;
    const snapshot =
      source.kind === "note"
        ? yield* exportPinnedNote(owner, source)
        : isWorkMountSpec(source.materialId)
          ? pinnedSpecs.find(({ id }) => id === source.materialId)
          : lookupInput(materials, source.materialId);
    if (
      !snapshot ||
      input.digest !== snapshot.digest ||
      ("revision" in snapshot && source.revision !== snapshot.revision)
    )
      return yield* fail("invalidInputs");
    if ("source" in snapshot) {
      if (
        !spaces ||
        work.spaceId === undefined ||
        source.kind !== "material" ||
        source.revision !== snapshot.source.revision
      )
        return yield* fail("invalidInputs");
      const mounted = yield* spaces.resolveSpaceMount(owner, {
        spaceId: work.spaceId,
        mountId: snapshot.source.mountId,
      });
      if (!mounted.ok || mounted.mount.revision !== snapshot.source.revision)
        return yield* fail("invalidInputs");
    }
    return snapshot;
  });

  const provisionWork = Effect.fn("SilanWorkPolicy.provisionWork")(function* (
    owner: SilanOwner,
    work: SilanWork,
    sourceRunId: SilanRunId,
  ) {
    if (work.botId !== undefined && bots) {
      yield* bots
        .validateWorkBotScope(owner, {
          botId: work.botId,
          spaceId: work.spaceId,
          projectId: work.projectId,
          categories: work.categories,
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
    }
    const credentialDisclosures = yield* validateWorkCredentialBindings(owner, {
      spaceId: work.spaceId ?? null,
      workId: work.id,
      workTitle: work.title,
      botId: work.botId,
      bindings: work.credentialBindings,
    });
    const materials = !work.inputs.some(({ source }) => source.kind === "material")
      ? []
      : yield* runs.materials(sourceRunId, true).pipe(Effect.mapError(() => fail("invalidInputs")));
    const root = yield* sandboxBase(true);

    if (work.resource.kind === "projectWorktree") {
      const targetProjectId = work.resource.projectId;
      let targetWorkspaceRoot: string | undefined;
      if (work.spaceId !== undefined && spaces) {
        const resolvedMount = yield* spaces.resolveSpaceMount(owner, {
          spaceId: work.spaceId,
          mountId: work.mountId,
          projectId: targetProjectId,
        });
        if (!resolvedMount.ok) {
          return yield* fail(
            resolvedMount.reason === "mountMissing"
              ? "mountMissing"
              : resolvedMount.reason === "crossSpaceForbidden"
                ? "crossSpaceForbidden"
                : "invalidScope",
          );
        }
        if (resolvedMount.mount.workspaceRoot === null) {
          return yield* fail("mountMissing");
        }
        targetWorkspaceRoot = resolvedMount.mount.workspaceRoot;
        if (!execution?.available.gitWorktrees) {
          return yield* sandboxError();
        }
      } else {
        const mount = spaces
          ? yield* spaces.findMountByProjectId(owner, targetProjectId)
          : undefined;
        if (mount) {
          if (mount.missing || mount.workspaceRoot === null) {
            return yield* fail("mountMissing");
          }
          targetWorkspaceRoot = mount.workspaceRoot;
          if (!execution?.available.gitWorktrees) {
            return yield* sandboxError();
          }
        } else {
          if (!execution?.available.projects || !execution.available.gitWorktrees) {
            return yield* sandboxError();
          }
          const projects = yield* execution.listProjects().pipe(Effect.mapError(sandboxError));
          const project = projects.find(
            (entry) => entry.id === targetProjectId && entry.deletedAt === null,
          );
          if (!project) return yield* fail("invalidScope");
          targetWorkspaceRoot = project.workspaceRoot;
        }
      }

      const suffix = (yield* random.uuidV4()).replaceAll("-", "").slice(0, 12);
      const rawWorktreeDir = root.path.join(root.directory, `wt-${work.id}-${suffix}`);
      const candidateBranch = `silan/work/${work.id.slice(0, 12)}-${suffix.slice(0, 6)}`;
      const createdWorktree = yield* execution
        .createWorktree({
          cwd: targetWorkspaceRoot,
          directory: rawWorktreeDir,
          branch: candidateBranch,
          ...(work.baseRef === undefined ? {} : { baseRef: work.baseRef }),
        })
        .pipe(Effect.mapError(sandboxError));
      const { branch } = createdWorktree;

      const cleanupWorktree = execution
        .removeWorktree(targetWorkspaceRoot, rawWorktreeDir, true)
        .pipe(Effect.ignore);

      return yield* Effect.gen(function* () {
        if (branch === null) return yield* fail("detachedHead");
        const directory = yield* root.fs
          .realPath(rawWorktreeDir)
          .pipe(Effect.mapError(sandboxError));
        const rootIdentity = Option.getOrUndefined(
          identity(yield* root.fs.lstat(directory).pipe(Effect.mapError(sandboxError))),
        );
        if (!rootIdentity) return yield* sandboxError();
        const baseCommit =
          createdWorktree.baseCommit ??
          (yield* execution.readHeadCommit(directory).pipe(Effect.mapError(sandboxError)));
        if (!baseCommit) return yield* sandboxError();

        if (work.inputs.length > 0) {
          const pinnedSpecs = yield* loadPinnedSpecs(work);
          const inputRoot = root.path.join(directory, ".t3-silan-inputs");
          yield* root.fs.makeDirectory(inputRoot, { mode: 0o700 });
          const excludePath = yield* execution
            .getGitExcludePath(directory)
            .pipe(Effect.mapError(sandboxError));
          if (excludePath) {
            const excludeStat = yield* root.fs.lstat(excludePath).pipe(Effect.option);
            if (excludeStat._tag === "Some" && excludeStat.value.type !== "File")
              return yield* sandboxError();
            yield* root.fs.makeDirectory(root.path.dirname(excludePath), { recursive: true });
            const existingExclude = yield* root.fs
              .readFileString(excludePath)
              .pipe(Effect.orElseSucceed(() => ""));
            if (!existingExclude.includes(".t3-silan-inputs/")) {
              yield* root.fs.writeFileString(
                excludePath,
                `${existingExclude.endsWith("\n") || existingExclude.length === 0 ? existingExclude : `${existingExclude}\n`}.t3-silan-inputs/\n`,
              );
            }
          }
          for (const input of work.inputs) {
            const snapshot = yield* resolveInputSnapshot(
              owner,
              work,
              input,
              materials,
              pinnedSpecs,
            );
            const destFile = root.path.join(directory, input.file);
            yield* root.fs.makeDirectory(root.path.dirname(destFile), {
              recursive: true,
              mode: 0o700,
            });
            yield* root.fs.writeFileString(destFile, snapshot.text, {
              flag: "wx",
              mode: 0o400,
            });
          }
        }
        const approvedHash = yield* hashParameters(workParameters(work));
        if (Date.parse(work.expiresAt) <= DateTime.toEpochMillis(yield* DateTime.now)) {
          return yield* fail("expired");
        }
        return {
          directory,
          rootIdentity,
          approvedHash,
          credentialDisclosures,
          cleanup: cleanupWorktree,
          resource: {
            kind: "projectWorktree" as const,
            projectId: targetProjectId,
            ...(work.spaceId === undefined ? {} : { spaceId: work.spaceId }),
            ...(work.mountId === undefined ? {} : { mountId: work.mountId }),
            directory,
            branch,
            baseCommit,
          },
        };
      }).pipe(
        Effect.catchTags({ PlatformError: () => Effect.fail(sandboxError()) }),
        Effect.onError(() => cleanupWorktree),
      );
    }

    if (work.resource.kind === "mountedFolder") {
      const targetProjectId = work.resource.projectId;
      let targetWorkspaceRoot: string | undefined;
      if (work.spaceId !== undefined && spaces) {
        const resolved = yield* spaces.resolveSpaceMount(owner, {
          spaceId: work.spaceId,
          mountId: work.mountId,
          projectId: targetProjectId,
        });
        if (!resolved.ok)
          return yield* fail(
            resolved.reason === "mountMissing"
              ? "mountMissing"
              : resolved.reason === "crossSpaceForbidden"
                ? "crossSpaceForbidden"
                : "invalidScope",
          );
        if (resolved.mount.workspaceRoot === null) return yield* fail("mountMissing");
        targetWorkspaceRoot = resolved.mount.workspaceRoot;
      } else {
        const mount = spaces
          ? yield* spaces.findMountByProjectId(owner, targetProjectId)
          : undefined;
        if (mount) {
          if (mount.missing || mount.workspaceRoot === null) return yield* fail("mountMissing");
          targetWorkspaceRoot = mount.workspaceRoot;
        } else {
          if (!execution?.available.projects) return yield* fail("invalidScope");
          const projects = yield* execution.listProjects().pipe(Effect.mapError(sandboxError));
          const project = projects.find(
            (entry) => entry.id === targetProjectId && entry.deletedAt === null,
          );
          if (!project) return yield* fail("invalidScope");
          targetWorkspaceRoot = project.workspaceRoot;
        }
      }
      const directory = yield* root.fs
        .realPath(targetWorkspaceRoot)
        .pipe(Effect.mapError(() => fail("mountMissing")));
      const rootIdentity = Option.getOrUndefined(
        identity(yield* root.fs.lstat(directory).pipe(Effect.mapError(() => fail("mountMissing")))),
      );
      if (!rootIdentity) return yield* fail("mountMissing");
      const inputRoot = root.path.join(directory, ".t3-silan-inputs");
      const created: string[] = [];
      const cleanupInputs = Effect.forEach(created, (file) =>
        root.fs.remove(file, { force: true }),
      ).pipe(
        Effect.andThen(
          Effect.forEach([root.path.join(inputRoot, "inputs"), inputRoot], (dir) =>
            root.fs.remove(dir, { force: true }),
          ),
        ),
        Effect.ignore,
      );
      return yield* Effect.gen(function* () {
        if (work.inputs.length > 0) {
          const pinnedSpecs = yield* loadPinnedSpecs(work);
          yield* root.fs.makeDirectory(inputRoot, { recursive: true, mode: 0o700 });
          for (const input of work.inputs) {
            const snapshot = yield* resolveInputSnapshot(
              owner,
              work,
              input,
              materials,
              pinnedSpecs,
            );
            const destFile = root.path.join(directory, input.file);
            if (!destFile.startsWith(`${inputRoot}/`)) return yield* fail("invalidInputs");
            yield* root.fs.makeDirectory(root.path.dirname(destFile), {
              recursive: true,
              mode: 0o700,
            });
            yield* root.fs.writeFileString(destFile, snapshot.text, {
              flag: "wx",
              mode: 0o400,
            });
            created.push(destFile);
          }
        }
        const approvedHash = yield* hashParameters(workParameters(work));
        if (Date.parse(work.expiresAt) <= DateTime.toEpochMillis(yield* DateTime.now)) {
          return yield* fail("expired");
        }
        return {
          directory,
          rootIdentity,
          approvedHash,
          credentialDisclosures,
          cleanup: cleanupInputs,
          resource: {
            kind: "mountedFolder" as const,
            projectId: targetProjectId,
            ...(work.spaceId === undefined ? {} : { spaceId: work.spaceId }),
            ...(work.mountId === undefined ? {} : { mountId: work.mountId }),
            directory,
          },
        };
      }).pipe(
        Effect.catchTags({ PlatformError: () => Effect.fail(sandboxError()) }),
        Effect.onError(() => cleanupInputs),
      );
    }

    const directory = yield* root.fs
      .makeTempDirectory({
        directory: root.directory,
        prefix: work.id + "-",
      })
      .pipe(Effect.mapError(sandboxError));
    const rootIdentity = Option.getOrUndefined(
      identity(yield* root.fs.lstat(directory).pipe(Effect.mapError(sandboxError))),
    );
    if (!rootIdentity) return yield* sandboxError();
    return yield* Effect.gen(function* () {
      if (work.inputs.length > 0) {
        const inputsDir = root.path.join(directory, "inputs");
        yield* root.fs.makeDirectory(inputsDir, { mode: 0o700 });
        for (const input of work.inputs) {
          const { source } = input;
          const snapshot =
            source.kind === "note"
              ? yield* exportPinnedNote(owner, source)
              : lookupInput(materials, source.materialId);
          if (
            !snapshot ||
            input.digest !== snapshot.digest ||
            ("revision" in snapshot && source.revision !== snapshot.revision)
          )
            return yield* fail("invalidInputs");
          yield* root.fs.writeFileString(root.path.join(directory, input.file), snapshot.text, {
            flag: "wx",
            mode: 0o400,
          });
        }
      }
      const approvedHash = yield* hashParameters(workParameters(work));
      if (Date.parse(work.expiresAt) <= DateTime.toEpochMillis(yield* DateTime.now)) {
        return yield* fail("expired");
      }
      return {
        directory,
        rootIdentity,
        approvedHash,
        credentialDisclosures,
        resource: { kind: "sandboxDirectory" as const, directory },
        cleanup: root.fs.remove(directory, { recursive: true, force: true }).pipe(Effect.ignore),
      };
    }).pipe(
      Effect.catchTags({ PlatformError: () => Effect.fail(sandboxError()) }),
      Effect.onError(() =>
        fs
          ? fs.remove(directory, { recursive: true, force: true }).pipe(Effect.ignore)
          : Effect.void,
      ),
    );
  });

  const assertLive = Effect.fn("SilanWorkPolicy.assertLive")(function* (
    owner: SilanOwner,
    workId: SilanWorkId,
    options?: {
      readonly allowExpired?: boolean;
      readonly allowCompleted?: boolean;
    },
  ) {
    const row = yield* readApproval(owner, workId, options);
    if (row.work.resource.kind === "mountedFolder") {
      if (!fs || !path) return yield* scopeError();
      // A mounted folder is a live user directory, so gate on the recorded
      // directory identity rather than a sandbox base we own.
      const mountRoot = yield* canonicalDirectory(
        row.work.resource.directory,
        path.dirname(row.work.resource.directory),
      );
      if (row.sandboxIdentity !== null && mountRoot.identity !== row.sandboxIdentity)
        return yield* scopeError();
      return row;
    }
    const base = yield* sandboxBase(false);
    const root = yield* canonicalDirectory(row.work.resource.directory, base.directory);
    if (
      base.path.dirname(root.directory) !== base.directory ||
      root.identity !== row.sandboxIdentity
    )
      return yield* scopeError();
    return row;
  });

  const decodeDelegation = Schema.decodeUnknownSync(Schema.fromJsonString(SilanWorkDelegation));
  const releaseWorktree = Effect.fn("SilanWorkPolicy.releaseWorktree")(
    function* (
      owner: SilanOwner,
      input: { readonly workId: SilanWorkId; readonly force?: boolean },
    ) {
      const { work, sandboxIdentity } = yield* readOwned(owner, input.workId);
      const { resource } = work;
      if (resource.kind !== "projectWorktree" || !resource.branch || sandboxIdentity === null) {
        return { released: false };
      }
      const [row] = yield* sql<{ json: string; stopPending: number; pendingMerge: number }>`
        SELECT delegation_json AS json, stop_pending AS stopPending,
          json_type(delegation_json, '$.pendingMergeIntent') = 'object' AS pendingMerge
        FROM silan_work_delegations WHERE work_id = ${work.id} ORDER BY attempt DESC LIMIT 1
      `;
      const delegation = row && decodeDelegation(row.json);
      if (
        row?.stopPending ||
        row?.pendingMerge ||
        (delegation &&
          ["starting", "running", "clarification", "needsVerification"].includes(delegation.status))
      ) {
        return yield* fail("alreadyRunning");
      }
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      if (
        work.status !== "revoked" &&
        work.status !== "proposed" &&
        work.status !== "completed" &&
        Date.parse(work.expiresAt) > now
      )
        return yield* fail("invalidResultState");
      if (!execution) return yield* sandboxError();
      if (delegation?.runId) {
        const state = yield* execution.getThreadRecords(delegation.threadId, ["runs"]).pipe(
          Effect.catchTags({
            SilanExecutionError: (error) =>
              error.reason === "threadNotFound" ? Effect.undefined : Effect.fail(sandboxError()),
          }),
        );
        if (state?.runs.some(({ status }) => isLiveWorkRun(status)))
          return yield* fail("alreadyRunning");
      }
      const base = yield* sandboxBase(false);
      if (
        base.path.dirname(resource.directory) !== base.directory ||
        !base.path.basename(resource.directory).startsWith(`wt-${work.id}-`)
      ) {
        return yield* scopeError();
      }
      if (yield* base.fs.exists(resource.directory).pipe(Effect.mapError(sandboxError))) {
        const canonical = yield* canonicalDirectory(resource.directory, base.directory);
        if (canonical.identity !== sandboxIdentity) return yield* scopeError();
        const handoff = yield* execution
          .collectWorkGitHandoff({
            cwd: canonical.directory,
            baseCommit: resource.baseCommit,
          })
          .pipe(Effect.mapError(sandboxError));
        if (handoff.branch !== resource.branch || handoff.collectionStatus !== "complete")
          return yield* sandboxError();
        if (handoff.dirtyWorktree && input.force !== true) return yield* fail("dirtyWorktree");
        let root: string | null | undefined;
        if (work.spaceId !== undefined && spaces) {
          const mount = yield* spaces.resolveSpaceMount(owner, {
            spaceId: work.spaceId,
            mountId: work.mountId,
            projectId: resource.projectId,
          });
          if (mount.ok) root = mount.mount.workspaceRoot;
        } else {
          const mount = spaces
            ? yield* spaces.findMountByProjectId(owner, resource.projectId)
            : undefined;
          root =
            mount?.workspaceRoot ??
            (yield* execution.listProjects().pipe(Effect.mapError(sandboxError))).find(
              (project) => project.id === resource.projectId && project.deletedAt === null,
            )?.workspaceRoot;
        }
        if (!root) return yield* fail("mountMissing");
        yield* execution
          .removeWorktree(root, canonical.directory, input.force === true)
          .pipe(Effect.mapError(sandboxError));
      }
      yield* sql`UPDATE silan_work SET sandbox_identity = NULL
        WHERE id = ${work.id} AND sandbox_identity = ${sandboxIdentity}`;
      return { released: true };
    },
    Effect.catchTags({ SqlError: sqlError }),
  );

  return { provisionWork, assertLive, sandboxBase, canonicalDirectory, releaseWorktree };
}
