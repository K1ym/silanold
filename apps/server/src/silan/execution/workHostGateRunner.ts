// @effect-diagnostics-next-line nodeBuiltinImport:off -- Host gate spawns user-approved scripts directly with bounded streaming capture.
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";

import type { ThreadId } from "@t3tools/contracts";
import type { SilanCredentialId } from "@t3tools/contracts/silan/credentials";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import {
  SilanRunWorkGateInput,
  SilanWork,
  SilanWorkError,
  type SilanRecordWorkGateReceiptInput,
  type SilanRunWorkGateResult,
  type SilanWorkDelegation,
  type SilanWorkGateReceipt,
  type SilanWorkId,
} from "@t3tools/contracts/silan/work";
import {
  makePosixProcessTreeController,
  terminatePosixOwnedProcessTree,
} from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { type RedactableSecret, type SilanCredentials } from "../foundation/SilanCredentials.ts";
import type { SilanOwner } from "../foundation/SilanStore.ts";
import type * as SilanExecutionPort from "./port/SilanExecutionPort.ts";
import { canonicalWorkPath } from "./SilanWorkFiles.ts";

import {
  makeWorkHostGateJobManager,
  type GateStage,
  type ReportGateProgress,
  type WorkHostGateProgress,
} from "./workValidationJob.ts";

const DEFAULT_GATE_TIMEOUT_MS = 600_000;
const MAX_CAPTURE_CHARS = 65_536;
const GATE_ALL_PASSED_MARKER = "[gate] ALL PASSED";

const decodeWork = Schema.decodeSync(Schema.fromJsonString(SilanWork));
const decodeRunGateInput = Schema.decodeEffect(SilanRunWorkGateInput, {
  onExcessProperty: "error",
});

type Authorize = Effect.Effect<SilanOwner, SilanAccessDeniedError>;
type WorkOwnerOrAuthorize = SilanOwner | Authorize;

const resolveOwner = (
  ownerOrAuthorize: WorkOwnerOrAuthorize,
): Effect.Effect<SilanOwner, SilanAccessDeniedError> =>
  Effect.isEffect(ownerOrAuthorize) ? ownerOrAuthorize : Effect.succeed(ownerOrAuthorize);

const fail = (reason: SilanWorkError["reason"], detail?: string) =>
  new SilanWorkError(detail === undefined ? { reason } : { reason, detail });

function isStrictSubpath(path: Path.Path, root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function appendTail(current: string, chunk: string, maxChars: number): string {
  return (current + chunk).slice(-maxChars);
}

const HOST_DIAGNOSTIC_LIMIT = 8_000;
const CHECK_PHASES = ["typecheck", "lint", "knip", "i18n", "tests"] as const;
export interface HostGateProcessRequest {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs: number;
  readonly redactLine?: (line: string) => string;
  readonly onLine?: (line: string, raw: string) => void;
}

export interface HostGateProcessOutcome {
  readonly exitCode: number;
  readonly outputTail: string;
  readonly sawAllPassedMarker: boolean;
  readonly timedOut: boolean;
  readonly colabFailed?: boolean;
}

export const spawnHostGateProcess = Effect.fn("SilanWorkHost.runProcess")(function* (
  request: HostGateProcessRequest,
) {
  let outputTail = "";
  let sawAllPassedMarker = false;
  let colabFailed = false;

  const platform = yield* HostProcess.Platform;
  const runChild = Effect.callback<HostGateProcessOutcome, SilanWorkError>((resume) => {
    const grouped = platform !== "win32";
    const child = NodeChildProcess.spawn(request.command, [...request.args], {
      cwd: request.cwd,
      env: request.env,
      detached: grouped,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const observeLine = (raw: string) => {
      raw = raw.replace(/\r$/, "");
      sawAllPassedMarker ||= raw.trim() === GATE_ALL_PASSED_MARKER;
      for (const marker of raw.matchAll(/\bCOLAB_RC=([^\s]*)/g)) {
        colabFailed ||= marker[1] !== "0";
      }
      const line = request.redactLine?.(raw) ?? raw;
      outputTail = appendTail(outputTail, line + "\n", MAX_CAPTURE_CHARS);
      request.onLine?.(line, raw);
    };

    for (const stream of [child.stdout, child.stderr]) {
      if (!stream) continue;
      stream.setEncoding("utf8");
      let pending = "";
      let oversized = false;
      stream.on("data", (chunk: string) => {
        const parts = chunk.split("\n");
        for (const [index, part] of parts.entries()) {
          if (!oversized && pending.length + part.length <= MAX_CAPTURE_CHARS) {
            pending += part;
          } else {
            pending = "";
            oversized = true;
          }
          if (index === parts.length - 1) break;
          observeLine(oversized ? "[oversized output line omitted]" : pending);
          pending = "";
          oversized = false;
        }
      });
      stream.on("end", () => {
        if (pending || oversized)
          observeLine(oversized ? "[oversized output line omitted]" : pending);
      });
    }

    let closed = false;
    child.once("error", () => resume(Effect.fail(fail("failed", "Could not launch host script."))));
    child.once("close", (code, signal) => {
      closed = true;
      resume(
        Effect.succeed({
          exitCode: code ?? (signal ? 128 : 1),
          outputTail,
          sawAllPassedMarker,
          timedOut: false,
          colabFailed,
        }),
      );
    });

    return Effect.suspend(() => {
      const pid = child.pid;
      if (closed || pid === undefined) return Effect.void;
      const killGroup = Effect.callback<void>((done) => {
        if (closed) return done(Effect.void);
        child.once("close", () => done(Effect.void));
        try {
          if (grouped) process.kill(-pid, "SIGKILL");
          else
            NodeChildProcess.execFile("taskkill", ["/pid", String(pid), "/T", "/F"], (error) => {
              if (error && !closed) child.kill("SIGKILL");
            });
        } catch {
          child.kill("SIGKILL");
        }
      });
      if (platform !== "linux") return killGroup;
      const controller = makePosixProcessTreeController(platform);
      const identity = controller.identity(pid);
      const parent = controller.identity(process.pid);
      if (!identity || !parent || identity.ppid !== parent.pid) return killGroup;
      const root = {
        ...identity,
        parentExecutable: parent.executable,
        parentStartTime: parent.startTime,
      };
      return terminatePosixOwnedProcessTree({
        controller,
        rootPid: pid,
        ledger: new Map([[`${pid}:${root.startTime}`, root]]),
        discoveryPasses: 2,
        grace: "250 millis",
      }).pipe(Effect.ignore, Effect.andThen(killGroup));
    });
  });

  const result = yield* Effect.timeoutOption(runChild, request.timeoutMs);
  return Option.getOrElse(result, () => ({
    exitCode: 124,
    outputTail,
    sawAllPassedMarker,
    timedOut: true,
    colabFailed,
  }));
});

export function hostLineRedactor(
  values: ReadonlyArray<string>,
  redactText = (line: string) => line,
) {
  const variants = values
    .flatMap((value) => [...value.split(/\r?\n/), JSON.stringify(value).slice(1, -1)])
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  return (line: string) =>
    redactText(variants.reduce((text, value) => text.replaceAll(value, "[REDACTED]"), line));
}

export const runHostGit = Effect.fn("SilanWorkHost.git")(function* (
  cwd: string,
  args: ReadonlyArray<string>,
  options?: { readonly maxBuffer?: number; readonly allowNoMatches?: boolean },
) {
  const env = hostScriptEnv(yield* HostProcess.Environment);
  return yield* Effect.tryPromise({
    try: (signal) =>
      new Promise<string>((resolve, reject) => {
        NodeChildProcess.execFile(
          "git",
          [
            "--no-replace-objects",
            "--literal-pathspecs",
            "-c",
            "core.hooksPath=/dev/null",
            ...args,
          ],
          {
            cwd,
            signal,
            env: { ...env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" },
            maxBuffer: options?.maxBuffer ?? 4 * 1024 * 1024,
            timeout: 30_000,
          },
          (error, stdout) => {
            if (!error || (options?.allowNoMatches && error.code === 1)) resolve(stdout);
            else reject(error);
          },
        );
      }),
    catch: () => fail("gitHandoffUnavailable", "Could not read the candidate Git objects."),
  });
});

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const verifyHostHead = Effect.fn("SilanWorkHost.verifyHead")(function* (
  cwd: string,
  headCommit: string,
) {
  const live = yield* runHostGit(cwd, ["rev-parse", "--verify", "HEAD^{commit}"]);
  return live.trim() === headCommit;
});

export const checkoutHostCandidate = Effect.fn("SilanWorkHost.checkoutCandidate")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  cwd: string,
  baseCommit: string,
  headCommit: string,
) {
  if (!COMMIT.test(baseCommit) || !COMMIT.test(headCommit)) return yield* fail("invalidInputs");
  yield* runHostGit(cwd, ["merge-base", "--is-ancestor", baseCommit, headCommit]);
  if (!(yield* verifyHostHead(cwd, headCommit))) return yield* fail("headCommitMismatch");

  const temp = yield* fs
    .makeTempDirectoryScoped({ prefix: "silan-candidate-" })
    .pipe(Effect.mapError(() => fail("failed", "Could not create the candidate checkout.")));
  const checkout = path.join(temp, "checkout");
  const common = (yield* runHostGit(cwd, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ])).trimEnd();
  yield* Effect.addFinalizer(() =>
    runHostGit(common, ["--git-dir=.", "worktree", "remove", "--force", checkout]).pipe(
      Effect.ignore,
    ),
  );
  yield* runHostGit(cwd, ["worktree", "add", "--detach", checkout, headCommit]);
  return checkout;
});

export const hostCandidateDrifted = Effect.fn("SilanWorkHost.candidateDrifted")(function* (
  source: string,
  checkout: string,
  headCommit: string,
) {
  return (
    !(yield* verifyHostHead(source, headCommit)) ||
    !(yield* verifyHostHead(checkout, headCommit)) ||
    (yield* runHostGit(checkout, ["status", "--porcelain", "--untracked-files=normal"])).length > 0
  );
});

export function hostScriptEnv(
  env: NodeJS.ProcessEnv,
  secrets: ReadonlyArray<string> = [],
): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key, value]) =>
        /^(?:PATH|PATHEXT|HOME|USERPROFILE|TEMP|TMP|TMPDIR|SYSTEMROOT|WINDIR|LANG|LC_.*|TZ|XDG_.*|SSH_AUTH_SOCK|(?:HTTPS?|ALL|NO)_PROXY|SSL_CERT_(?:FILE|DIR)|REQUESTS_CA_BUNDLE|CURL_CA_BUNDLE)$/i.test(
          key,
        ) && !secrets.some((secret) => secret && value?.includes(secret)),
    ),
  );
}

export const resolveMountedHostScript = Effect.fn("SilanWorkHost.resolveMountedScript")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  roots: ReadonlyArray<string>,
  candidate: string,
) {
  const realScriptPath = yield* fs
    .realPath(candidate)
    .pipe(Effect.mapError(() => fail("invalidScope", "Host script does not exist.")));
  for (const root of roots) {
    const realRoot = yield* fs.realPath(root).pipe(Effect.orElseSucceed(() => null));
    if (realRoot === null || !isStrictSubpath(path, realRoot, realScriptPath)) continue;
    const stat = yield* fs.stat(realScriptPath).pipe(Effect.mapError(() => fail("invalidScope")));
    if (stat.type === "File") return { realScriptPath, executable: (stat.mode & 0o111) !== 0 };
  }
  return yield* fail(
    "invalidScope",
    "Host script must be a regular file inside an authorized mount.",
  );
});

function gateDiagnostics(report: ReportGateProgress) {
  let phase: GateStage = "preparing";
  let firstFailure: GateStage | undefined;
  let errorBlock = "";
  let logTail = "";
  return {
    observe(line: string) {
      const next = /^\[gate\] (\w+)/.exec(line)?.[1];
      const stage = CHECK_PHASES.find((candidate) => candidate === next);
      if (stage) phase = stage;
      else if (phase === "preparing" && /upload|Colab slots|pool-\d/.test(line))
        phase = "uploading";
      if (firstFailure === undefined && /\berror\b|\bFAIL(?:ED)?\b|COLAB_RC=(?!0\b)/i.test(line)) {
        firstFailure = phase;
      }
      if (
        firstFailure !== undefined &&
        phase === firstFailure &&
        errorBlock.length < HOST_DIAGNOSTIC_LIMIT
      ) {
        errorBlock = (errorBlock + line + "\n").slice(0, HOST_DIAGNOSTIC_LIMIT);
      }
      logTail = appendTail(logTail, line + "\n", 4_000);
      report(phase, logTail);
    },
    result(outcome: HostGateProcessOutcome, durationMs: number, candidateDrifted: boolean) {
      const allPassed =
        !candidateDrifted &&
        !outcome.timedOut &&
        outcome.exitCode === 0 &&
        outcome.sawAllPassedMarker &&
        !outcome.colabFailed &&
        ![...outcome.outputTail.matchAll(/\bCOLAB_RC=([^\s]*)/g)].some(
          (marker) => marker[1] !== "0",
        );
      const failureStage = allPassed
        ? undefined
        : candidateDrifted
          ? "finished"
          : (firstFailure ?? phase);
      const header =
        `exit=${outcome.exitCode} durationMs=${durationMs}` +
        (outcome.timedOut ? " timedOut=true" : "") +
        (candidateDrifted ? " candidateDrifted=true" : "") +
        (failureStage === undefined ? "" : ` failureStage=${failureStage}`);
      return {
        allPassed,
        candidateDrifted,
        failureStage,
        diagnostics:
          `${header}\n${(!allPassed && errorBlock ? errorBlock : outcome.outputTail).trim()}`
            .trimEnd()
            .slice(0, HOST_DIAGNOSTIC_LIMIT),
      };
    },
  };
}

const DEFAULT_GATE_PACKAGES =
  "@t3tools/contracts @t3tools/client-runtime t3 @t3tools/web @t3tools/desktop @t3tools/evals";

const deriveGatePackages = Effect.fn("SilanWorkHostGate.derivePackages")(function* (
  cwd: string,
  baseCommit: string,
  headCommit: string,
  packages: string,
) {
  const changed = yield* runHostGit(cwd, [
    "diff-tree",
    "-r",
    "--name-only",
    "--no-renames",
    "-z",
    baseCommit,
    headCommit,
    "--",
  ]);
  const filters = new Set(packages.trim().split(/\s+/));
  const roots = new Set(
    changed.split("\0").flatMap((file) => {
      const match = /^(packages|apps)\/[^/]+(?=\/)/.exec(file);
      return match ? [match[0]] : [];
    }),
  );
  for (const root of roots) {
    const manifest = yield* runHostGit(cwd, ["show", `${headCommit}:${root}/package.json`]).pipe(
      Effect.orElseSucceed(() => ""),
    );
    const pkg = parseJsonRecord(manifest);
    if (
      typeof pkg?.name === "string" &&
      /^@t3tools\/[a-z0-9-]+$/.test(pkg.name) &&
      typeof parseJsonRecord(pkg.scripts)?.typecheck === "string"
    )
      filters.add(pkg.name);
  }
  return [...filters].join(" ");
});

export function parseJsonRecord(raw: unknown): Record<string, unknown> | undefined {
  try {
    const value: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export interface GateProfile {
  readonly scriptPath: string;
  readonly packages?: string;
  readonly credentialIds?: ReadonlyArray<SilanCredentialId>;
}

export interface WorkHostGateRunnerDeps {
  readonly resolveMountRepoRoot?: (
    owner: SilanOwner,
    work: SilanWork,
  ) => Effect.Effect<string, SilanWorkError | SqlError>;
  readonly resolveProfile?: (
    owner: SilanOwner,
    work: SilanWork,
    profileId: string,
  ) => Effect.Effect<GateProfile | undefined, SilanWorkError>;
  readonly sql: SqlClient.SqlClient;
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly execution: SilanExecutionPort.SilanExecutionPort["Service"];
  readonly credentials: SilanCredentials["Service"] | undefined;
  readonly lock: KeyedLock.KeyedLock<SilanWorkId>;
  readonly latest: (workId: SilanWorkId) => Effect.Effect<
    | {
        readonly directory: string;
        readonly providerSequence: number;
        readonly delegation: SilanWorkDelegation;
      }
    | undefined,
    SqlError
  >;
  readonly loadRedactionSecrets: (
    owner: SilanOwner,
    work: SilanWork,
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<RedactableSecret>>;
  readonly recordWorkGateReceipt: (
    ownerOrAuthorize: WorkOwnerOrAuthorize,
    input: SilanRecordWorkGateReceiptInput,
    expected?: { readonly attempt: number; readonly baseCommit: string },
  ) => Effect.Effect<
    { readonly work: SilanWork; readonly receipt: SilanWorkGateReceipt },
    SilanAccessDeniedError | SilanWorkError
  >;
  readonly runProcess?: (
    request: HostGateProcessRequest,
  ) => Effect.Effect<HostGateProcessOutcome, SilanWorkError>;
}

export function makeWorkHostGateRunner(deps: WorkHostGateRunnerDeps) {
  const runProcess = deps.runProcess ?? spawnHostGateProcess;

  const readOwnedWork = Effect.fn("SilanWorkHostGateRunner.readOwnedWork")(function* (
    owner: SilanOwner,
    workId: SilanWorkId,
  ) {
    const [row] = yield* deps.sql<{ readonly json: string }>`
      SELECT work_json AS json FROM silan_work
      WHERE id = ${workId} AND environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope} AND principal_id = ${owner.principalId}
    `;
    if (!row) return yield* fail("notFound");
    return decodeWork(row.json);
  });

  const rootsForOwner = Effect.fn("SilanWorkHostGate.mountRoots")(function* (owner: SilanOwner) {
    const rows = yield* deps.sql<{ readonly workspaceRoot: string }>`
      SELECT DISTINCT workspace_root AS workspaceRoot FROM silan_space_mounts
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND needs_relink = 0 AND workspace_root IS NOT NULL
    `;
    return rows.map((row) => row.workspaceRoot);
  });

  const runGate = Effect.fn("SilanDelegationService.runWorkGate")(
    function* (
      owner: SilanOwner,
      rawInput: SilanRunWorkGateInput,
      options: {
        readonly packages?: string;
        readonly report: ReportGateProgress;
        readonly attempt?: number;
        readonly baseCommit?: string;
        readonly trustedScriptCommit?: string;
      },
    ) {
      const input = yield* decodeRunGateInput(rawInput).pipe(
        Effect.mapError(() => fail("invalidInputs")),
      );

      const sanitizedTargetPaths: string[] = [];
      for (const rawTarget of input.targetPaths) {
        const canonical = canonicalWorkPath(rawTarget);
        if (canonical === undefined || !/^[a-zA-Z0-9_.][a-zA-Z0-9_./-]*$/.test(canonical)) {
          return yield* fail("invalidScope", "Invalid gate target path.");
        }
        sanitizedTargetPaths.push(canonical);
      }

      const work = yield* readOwnedWork(owner, input.workId);
      if (work.status === "revoked") return yield* fail("notApproved");
      if (work.resource.kind !== "projectWorktree") return yield* fail("gitHandoffUnavailable");
      const row = yield* deps.latest(work.id);
      if (!row?.delegation.result) return yield* fail("invalidResultState");
      const recordedHandoff = row.delegation.result.gitHandoff;
      if (recordedHandoff && recordedHandoff.headCommit !== input.headCommit) {
        return yield* fail("headCommitMismatch");
      }

      const baseCommit = recordedHandoff?.baseCommit ?? work.resource.baseCommit;
      if (
        options.attempt !== undefined &&
        (row.delegation.attempt !== options.attempt || baseCommit !== options.baseCommit)
      ) {
        return yield* fail("headCommitMismatch");
      }
      if (!input.scriptPath) {
        if (
          !deps.resolveMountRepoRoot ||
          !recordedHandoff ||
          !COMMIT.test(input.headCommit) ||
          !COMMIT.test(baseCommit) ||
          input.credentialBindings?.length ||
          input.credentialIds?.length ||
          sanitizedTargetPaths.length > 0
        )
          return yield* fail("invalidInputs");
        const started = DateTime.toEpochMillis(yield* DateTime.now);
        const repoRoot = yield* deps.resolveMountRepoRoot(owner, work);
        const target = yield* deps.execution
          .inspectRepoTargetState({ repoRoot })
          .pipe(Effect.mapError(() => fail("gitHandoffUnavailable")));
        const live = yield* deps.execution
          .collectWorkGitHandoff({
            cwd: row.directory,
            baseCommit,
            ignoredPrefixes: [".t3-silan-inputs"],
          })
          .pipe(Effect.mapError(() => fail("gitHandoffUnavailable")));
        if (live.headCommit !== input.headCommit) return yield* fail("headCommitMismatch");
        if (live.dirtyWorktree || target.dirtyWorktree) return yield* fail("dirtyWorktree");
        if (
          target.targetCommit !== baseCommit ||
          target.targetCommit !== options.trustedScriptCommit
        )
          return yield* fail("needsRebase");
        if (
          !live.branch ||
          live.collectionStatus !== "complete" ||
          live.aheadCount <= 0 ||
          live.diffStat.filesChanged <= 0
        )
          return yield* fail("gitHandoffUnavailable");
        yield* runHostGit(repoRoot, ["merge-base", "--is-ancestor", baseCommit, input.headCommit]);
        const diagnostics =
          "Git only. Both checkouts are clean and the non-empty change can fast-forward. No test script ran.";
        const recorded = yield* deps.recordWorkGateReceipt(
          owner,
          {
            workId: work.id,
            headCommit: input.headCommit,
            kind: "git-cleanliness",
            targetPaths: [],
            exitCode: 0,
            allPassed: true,
            summary: diagnostics,
          },
          { attempt: row.delegation.attempt, baseCommit },
        );
        return {
          ...recorded,
          durationMs: Math.max(0, DateTime.toEpochMillis(yield* DateTime.now) - started),
          attempt: row.delegation.attempt,
          baseCommit,
          allPassed: true,
          candidateDrifted: false,
          failureStage: undefined,
          diagnostics,
        };
      }
      const scriptPath = deps.path.resolve(row.directory, input.scriptPath);
      const { realScriptPath, executable } = yield* resolveMountedHostScript(
        deps.fs,
        deps.path,
        [...(yield* rootsForOwner(owner)), row.directory],
        scriptPath,
      );
      const source = yield* deps.fs
        .realPath(row.directory)
        .pipe(Effect.mapError(() => fail("gitHandoffUnavailable")));
      const checkout = yield* checkoutHostCandidate(
        deps.fs,
        deps.path,
        source,
        baseCommit,
        input.headCommit,
      );
      const relativeScript = deps.path.relative(source, realScriptPath);
      if (
        isStrictSubpath(deps.path, row.directory, scriptPath) &&
        !isStrictSubpath(deps.path, source, realScriptPath)
      ) {
        return yield* fail(
          "invalidScope",
          "A gate script cannot resolve outside its candidate checkout.",
        );
      }
      if (
        options.trustedScriptCommit &&
        realScriptPath !== deps.path.join(source, input.scriptPath)
      )
        return yield* fail("invalidScope", "The configured gate must use its tracked script path.");
      let script = realScriptPath;
      if (isStrictSubpath(deps.path, source, realScriptPath)) {
        const trusted = yield* runHostGit(source, [
          "rev-parse",
          `${options.trustedScriptCommit ?? baseCommit}:${relativeScript}`,
        ]);
        const head = yield* runHostGit(source, [
          "rev-parse",
          `${input.headCommit}:${relativeScript}`,
        ]);
        if (trusted !== head)
          return yield* fail(
            "invalidScope",
            "The candidate gate script differs from the approved script.",
          );
        script = (yield* resolveMountedHostScript(
          deps.fs,
          deps.path,
          [checkout],
          deps.path.join(checkout, relativeScript),
        )).realScriptPath;
      }
      if (yield* hostCandidateDrifted(source, checkout, input.headCommit))
        return yield* fail("dirtyWorktree");
      const packages = options.packages ?? DEFAULT_GATE_PACKAGES;
      if (!/^[a-zA-Z0-9@/_-]+(?: +[a-zA-Z0-9@/_-]+)*$/.test(packages)) {
        return yield* fail("invalidInputs", "Invalid gate package filters.");
      }
      const gatePackages = yield* deriveGatePackages(
        source,
        baseCommit,
        input.headCommit,
        packages,
      );

      const requested = new Map<SilanCredentialId, string | undefined>(
        input.credentialIds?.map((id) => [id, undefined]),
      );
      for (const { credentialId, envVar } of input.credentialBindings ?? [])
        requested.set(credentialId, envVar);
      const resolvedCredentials = new Map<string, string>();
      for (const [credentialId, override] of requested) {
        if (!deps.credentials)
          return yield* fail("credentialDenied", "Credential store is unavailable.");
        const resolved = yield* deps.credentials
          .resolveForExecution(owner, {
            credentialId,
            spaceId: work.spaceId ?? null,
            target: "work",
            actorKind: "work",
            actorRef: work.id,
          })
          .pipe(
            Effect.mapError((error) =>
              fail(error.reason === "revoked" ? "credentialRevoked" : "credentialDenied"),
            ),
          );
        const envVar = override ?? resolved.credential.envVarName;
        if (
          !envVar ||
          !/^[A-Z_][A-Z0-9_]*$/.test(envVar) ||
          /^(?:GIT_|COLAB_|EVAL_|SILAN_|LD_|DYLD_|PATH$|HOME$|BASH_ENV$|ENV$|NODE_OPTIONS$)/.test(
            envVar,
          ) ||
          resolvedCredentials.has(envVar)
        )
          return yield* fail("invalidInputs", "Invalid or duplicate gate credential binding.");
        resolvedCredentials.set(envVar, resolved.value);
      }

      const workSecrets =
        (work.credentialBindings?.length ?? 0) > 0
          ? yield* deps.loadRedactionSecrets(owner, work, row.delegation.threadId)
          : [];
      const secrets = [...workSecrets.map((item) => item.value), ...resolvedCredentials.values()];
      const redact = hostLineRedactor(secrets);
      const diagnostics = gateDiagnostics(options.report);
      const startedAtMs = DateTime.toEpochMillis(yield* DateTime.now);
      const outcome = yield* Effect.gen(function* () {
        const extraEnv: Record<string, string> = {};
        let tempDir: string | undefined;
        if (resolvedCredentials.size > 0) {
          tempDir = yield* deps.fs
            .makeTempDirectoryScoped({ prefix: "silan-gate-", directory: NodeOS.tmpdir() })
            .pipe(Effect.mapError(() => fail("failed", "Failed to create gate secret directory.")));
          for (const [envVar, value] of resolvedCredentials) {
            const suffix = Buffer.from(yield* deps.random.randomBytes(8)).toString("hex");
            const filePath = deps.path.join(tempDir, `cred-${suffix}.secret`);
            yield* deps.fs
              .writeFileString(filePath, value, { mode: 0o600 })
              .pipe(Effect.mapError(() => fail("failed", "Failed to stage gate secret file.")));
            extraEnv[envVar] = filePath;
          }
        }
        const redactLine = (line: string) =>
          redact(tempDir ? line.replaceAll(tempDir, "[REDACTED_GATE_TEMP]") : line);
        const directExecutable = !realScriptPath.endsWith(".sh") && executable;
        const result = yield* runProcess({
          command: directExecutable ? script : "bash",
          args: directExecutable ? sanitizedTargetPaths : [script, ...sanitizedTargetPaths],
          cwd: checkout,
          env: {
            ...hostScriptEnv(yield* HostProcess.Environment, secrets),
            ...extraEnv,
            GATE_BASE: baseCommit,
            GATE_PKGS: gatePackages,
            GIT_NO_REPLACE_OBJECTS: "1",
            SILAN_WORK_ID: work.id,
            SILAN_WORK_HEAD_COMMIT: input.headCommit,
            SILAN_WORK_BASE_COMMIT: baseCommit,
          },
          redactLine,
          onLine: (line) => diagnostics.observe(redactLine(line)),
          timeoutMs: input.timeoutMs ?? (options.attempt ? 3_600_000 : DEFAULT_GATE_TIMEOUT_MS),
        });
        return { ...result, outputTail: redactLine(result.outputTail) };
      }).pipe(Effect.scoped);

      const latest = yield* deps.latest(work.id);
      const drifted =
        latest?.delegation.attempt !== row.delegation.attempt ||
        latest.directory !== row.directory ||
        latest.delegation.result?.gitHandoff?.headCommit !== recordedHandoff?.headCommit ||
        latest.delegation.result?.gitHandoff?.baseCommit !== recordedHandoff?.baseCommit ||
        (yield* hostCandidateDrifted(source, checkout, input.headCommit).pipe(
          Effect.orElseSucceed(() => true),
        ));
      const durationMs = Math.max(0, DateTime.toEpochMillis(yield* DateTime.now) - startedAtMs);
      const result = diagnostics.result(outcome, durationMs, drifted);
      const recorded = yield* deps.recordWorkGateReceipt(
        owner,
        {
          workId: work.id,
          headCommit: input.headCommit,
          kind: input.kind,
          targetPaths: sanitizedTargetPaths,
          exitCode: outcome.exitCode,
          allPassed: result.allPassed,
          summary: result.diagnostics.slice(0, 2_000),
        },
        { attempt: row.delegation.attempt, baseCommit },
      );

      return {
        receipt: recorded.receipt,
        durationMs,
        work: recorded.work,
        attempt: row.delegation.attempt,
        baseCommit,
        ...result,
      };
    },
    (effect) =>
      effect.pipe(Effect.scoped, Effect.catchTags({ SqlError: () => Effect.fail(fail("failed")) })),
  );

  const jobs = makeWorkHostGateJobManager();
  const runWorkGate = Effect.fn("SilanWorkHostGate.runLegacy")(
    function* (ownerOrAuthorize: WorkOwnerOrAuthorize, input: SilanRunWorkGateInput) {
      const owner = yield* resolveOwner(ownerOrAuthorize);
      yield* readOwnedWork(owner, input.workId);
      const scope = yield* Effect.scope;
      if (!input.scriptPath && (input.credentialIds?.length || input.credentialBindings?.length))
        return yield* fail("invalidInputs");
      const job = input.scriptPath
        ? yield* jobs.start(scope, input.workId, (report) => runGate(owner, input, { report }))
        : yield* start(scope, owner, {
            workId: input.workId,
            headCommit: input.headCommit,
            profileId: "explicit-gate",
            targetPaths: input.targetPaths,
          });
      const { receipt, work, durationMs } = yield* job.awaitResult;
      return { receipt, work, durationMs } satisfies SilanRunWorkGateResult;
    },
    (effect) =>
      effect.pipe(Effect.scoped, Effect.catchTags({ SqlError: () => Effect.fail(fail("failed")) })),
  );

  const start = Effect.fn("SilanWorkHostGate.startProfile")(
    function* (
      scope: Scope.Scope,
      ownerOrAuthorize: WorkOwnerOrAuthorize,
      input: Omit<
        SilanRunWorkGateInput,
        "kind" | "scriptPath" | "credentialIds" | "credentialBindings"
      > & {
        readonly profileId: string;
      },
      onProgress?: (progress: WorkHostGateProgress) => void,
    ) {
      const owner = yield* resolveOwner(ownerOrAuthorize);
      const work = yield* readOwnedWork(owner, input.workId);
      const row = yield* deps.latest(input.workId);
      const base = row?.delegation.result?.gitHandoff?.baseCommit;
      if (!row || !base || !COMMIT.test(base)) return yield* fail("gitHandoffUnavailable");
      let profile = yield* deps.resolveProfile?.(owner, work, input.profileId) ?? Effect.undefined;
      let trustedScriptCommit: string | undefined;
      let hasProfiles = false;
      if (!profile && deps.resolveMountRepoRoot) {
        const repoRoot = yield* deps.resolveMountRepoRoot(owner, work);
        const target = yield* deps.execution
          .inspectRepoTargetState({ repoRoot })
          .pipe(Effect.mapError(() => fail("gitHandoffUnavailable")));
        trustedScriptCommit = target.targetCommit;
        for (const file of ["silan.json", "t3.json"]) {
          const tracked = yield* runHostGit(repoRoot, [
            "ls-tree",
            "--name-only",
            target.targetCommit,
            "--",
            file,
          ]);
          if (!tracked.trim()) continue;
          const raw = yield* runHostGit(repoRoot, ["show", `${target.targetCommit}:${file}`]);
          const manifest = parseJsonRecord(raw);
          if (!manifest) return yield* fail("invalidInputs", "The gate configuration is invalid.");
          const profiles = parseJsonRecord(manifest.workGateProfiles);
          hasProfiles ||=
            manifest.workGateProfiles !== undefined &&
            (!profiles || Object.keys(profiles).length > 0);
          const config = parseJsonRecord(
            Object.hasOwn(profiles ?? {}, input.profileId)
              ? profiles?.[input.profileId]
              : undefined,
          );
          const scriptPath =
            typeof config?.scriptPath === "string"
              ? canonicalWorkPath(config.scriptPath)
              : undefined;
          if (scriptPath) {
            profile = {
              scriptPath,
              ...(typeof config?.packages === "string" ? { packages: config.packages } : {}),
            };
            break;
          }
        }
      }
      if (
        !profile &&
        (hasProfiles ||
          !["default", "explicit-gate"].includes(input.profileId) ||
          !trustedScriptCommit)
      )
        return yield* fail("invalidInputs", "Unknown gate profile.");
      const { profileId, ...request } = input;
      const { scriptPath, packages, credentialIds } = profile ?? {};
      return yield* jobs.start(
        scope,
        input.workId,
        (report) =>
          runGate(
            owner,
            {
              ...request,
              kind: profileId,
              ...(scriptPath ? { scriptPath } : {}),
              ...(credentialIds ? { credentialIds } : {}),
            },
            {
              report,
              attempt: row.delegation.attempt,
              baseCommit: base,
              ...(trustedScriptCommit === undefined ? {} : { trustedScriptCommit }),
              ...(packages ? { packages } : {}),
            },
          ),
        onProgress,
      );
    },
    Effect.catchTags({ SqlError: () => Effect.fail(fail("failed")) }),
  );

  return { runWorkGate, start, current: jobs.current, cancel: jobs.cancel };
}
