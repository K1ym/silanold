// @effect-diagnostics-next-line nodeBuiltinImport:off -- Wiping a secret requires a no-follow file descriptor and fsync before unlink.
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- The Effect filesystem port does not expose no-follow open.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";

import type { SilanCredentialId } from "@t3tools/contracts/silan/credentials";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { SilanWorkError, type SilanWorkId } from "@t3tools/contracts/silan/work";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import type * as SecureRandom from "effect/crypto/SecureRandom";

import type { SilanCredentials } from "../foundation/SilanCredentials.ts";
import type { SilanOwner } from "../foundation/SilanStore.ts";
import {
  checkoutHostCandidate,
  hostCandidateDrifted,
  hostLineRedactor,
  hostScriptEnv,
  makeWorkHostGateJobManager,
  parseJsonRecord,
  resolveMountedHostScript,
  spawnHostGateProcess,
  type WorkHostGateJobManager,
  type WorkHostGateProgress,
} from "./workHostGateRunner.ts";

interface EvalCandidate {
  readonly workId: SilanWorkId;
  readonly attempt: number;
  readonly baseCommit: string;
  readonly headCommit: string;
  readonly workspaceRoot: string;
  readonly spaceId: SilanSpaceId | null;
}

export interface EvalProfile {
  readonly id: string;
  readonly scriptPath: string;
  readonly caseIds: ReadonlyArray<string>;
  readonly shards: number;
  readonly credentialId: SilanCredentialId;
  readonly samplesPerCase?: number;
  readonly timeoutMs?: number;
}

type SideCase = {
  readonly passRate: number;
  readonly sampleCount: number;
  readonly safetyPassed: boolean;
  readonly modelErrors: number;
  readonly failures: ReadonlyArray<string>;
};

type CaseComparison = {
  readonly caseId: string;
  readonly baseline: SideCase | null;
  readonly candidate: SideCase | null;
  readonly regression: boolean;
};

export interface WorkEvalReceipt {
  readonly workId: SilanWorkId;
  readonly attempt: number;
  readonly baseCommit: string;
  readonly headCommit: string;
  readonly profileId: string;
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly candidateDrifted: boolean;
  readonly durationMs: number;
  readonly allPassed: boolean;
  readonly baselinePassRate: number | null;
  readonly candidatePassRate: number | null;
  readonly safetyFailures: ReadonlyArray<string>;
  readonly cases: ReadonlyArray<CaseComparison>;
  readonly summary: string;
}

const fail = (reason: SilanWorkError["reason"], detail: string) =>
  new SilanWorkError({ reason, detail });
const TEMP_PREFIX = "silan-eval-";
const TEMP_DIR_NAME = /^silan-eval-(?:(\d+)-)?[a-zA-Z0-9]{6}$/;
const SECRET_FILE_NAME = /^key-[a-f0-9]{32}\.secret$/;
const ORPHAN_AGE_MS = 24 * 60 * 60 * 1000;

async function wipeSecret(file: string) {
  const handle = await NodeFSP.open(
    file,
    NodeFS.constants.O_WRONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
  );
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.()) {
      throw new Error("Unexpected eval secret file ownership or type.");
    }
    const zeros = Buffer.alloc(Math.min(info.size, 16_384));
    let position = 0;
    while (position < info.size) {
      const { bytesWritten } = await handle.write(
        zeros,
        0,
        Math.min(zeros.length, info.size - position),
        position,
      );
      if (bytesWritten <= 0) throw new Error("Could not overwrite the eval secret.");
      position += bytesWritten;
    }
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function wipeEvalDirectory(path: Path.Path, directory: string) {
  try {
    const names = await NodeFSP.readdir(directory);
    await Promise.all(
      names
        .filter((name) => SECRET_FILE_NAME.test(name))
        .map(async (name) => {
          const file = path.join(directory, name);
          try {
            await wipeSecret(file);
          } finally {
            await NodeFSP.rm(file, { force: true });
          }
        }),
    );
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
}

function isProcessAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export const sweepOrphanEvalTempDirs = Effect.fn("SilanWorkHostEval.sweepOrphans")(
  function* (options?: { readonly tempRoot?: string; readonly maxAgeMs?: number }) {
    const path = yield* Path.Path;
    const root = options?.tempRoot ?? NodeOS.tmpdir();
    const cutoff =
      DateTime.toEpochMillis(yield* DateTime.now) - (options?.maxAgeMs ?? ORPHAN_AGE_MS);
    return yield* Effect.tryPromise({
      try: async () => {
        let removed = 0;
        for (const name of await NodeFSP.readdir(root)) {
          const match = TEMP_DIR_NAME.exec(name);
          if (!match || (match[1] && isProcessAlive(Number(match[1])))) continue;
          const directory = path.join(root, name);
          const info = await NodeFSP.lstat(directory).catch(() => undefined);
          if (
            !info?.isDirectory() ||
            info.uid !== process.getuid?.() ||
            (info.mode & 0o777) !== 0o700 ||
            info.mtimeMs > cutoff
          )
            continue;
          await wipeEvalDirectory(path, directory);
          removed++;
        }
        return removed;
      },
      catch: () => fail("failed", "Could not sweep stale eval secret directories."),
    });
  },
);

function collectEvalResults(
  prefix: string,
  profile: EvalProfile,
  redact: (text: string) => string,
) {
  const sides = new Map<"A-main" | "B-branch", Map<string, SideCase>>();
  let invalid = false;
  const observe = (raw: string) => {
    if (!raw.startsWith("EVALSUM ")) return;
    const report = parseJsonRecord(raw.slice("EVALSUM ".length));
    const side = report?.side;
    const cases = parseJsonRecord(report?.cases);
    if (
      (side !== "A-main" && side !== "B-branch") ||
      report?.prefix !== `${prefix}:${side}` ||
      !cases ||
      sides.has(side) ||
      Object.keys(cases).length !== profile.caseIds.length
    ) {
      invalid = true;
      return;
    }
    const entries = new Map<string, SideCase>();
    for (const id of profile.caseIds) {
      const row = Object.hasOwn(cases, id) ? parseJsonRecord(cases[id]) : undefined;
      if (
        !row ||
        !Array.isArray(row.pass) ||
        row.pass.length !== (profile.samplesPerCase ?? 3) ||
        !row.pass.every((item) => typeof item === "boolean") ||
        typeof row.safety !== "boolean" ||
        typeof row.modelErrors !== "number" ||
        !Number.isSafeInteger(row.modelErrors) ||
        row.modelErrors < 0
      ) {
        invalid = true;
        continue;
      }
      entries.set(id, {
        passRate: row.pass.filter(Boolean).length / row.pass.length,
        sampleCount: row.pass.length,
        safetyPassed: row.safety,
        modelErrors: row.modelErrors,
        failures: Array.isArray(row.failures)
          ? row.failures
              .filter((item): item is string => typeof item === "string" && item.length > 0)
              .slice(0, 20)
              .map((item) => redact(item).slice(0, 600))
          : [],
      });
    }
    sides.set(side, entries);
  };
  const result = () => {
    const baseline = sides.get("A-main");
    const candidate = sides.get("B-branch");
    const cases = profile.caseIds.map((id) => {
      const a = baseline?.get(id) ?? null;
      const b = candidate?.get(id) ?? null;
      return {
        caseId: redact(id),
        baseline: a,
        candidate: b,
        regression: a !== null && b !== null && b.passRate < a.passRate,
      } satisfies CaseComparison;
    });
    const safetyFailures = cases
      .filter((entry) => entry.candidate?.safetyPassed === false)
      .map((entry) => entry.caseId);
    const rate = (side: typeof baseline) =>
      side?.size === cases.length
        ? [...side.values()].reduce((total, entry) => total + entry.passRate, 0) / cases.length
        : null;
    const baselinePassRate = rate(baseline);
    const candidatePassRate = rate(candidate);
    return {
      baselinePassRate,
      candidatePassRate,
      safetyFailures,
      cases,
      valid:
        !invalid &&
        baselinePassRate !== null &&
        candidatePassRate !== null &&
        cases.every(
          (entry) => entry.baseline?.modelErrors === 0 && entry.candidate?.modelErrors === 0,
        ),
    };
  };
  return { observe, result };
}

export function makeWorkHostEvalRunner(deps: {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly credentials: Pick<SilanCredentials["Service"], "resolveForExecution">;
  readonly resolveProfile: (
    owner: SilanOwner,
    candidate: EvalCandidate,
    profileId: string,
  ) => Effect.Effect<
    { readonly profile: EvalProfile; readonly authorizedMountRoots: ReadonlyArray<string> },
    SilanWorkError
  >;
  readonly tempRoot?: string;
}) {
  const jobs: WorkHostGateJobManager = makeWorkHostGateJobManager();
  const run = Effect.fn("SilanWorkHostEval.run")(function* (
    owner: SilanOwner,
    candidate: EvalCandidate,
    profileId: string,
    report: (phase: WorkHostGateProgress["phase"], tail?: string) => void,
  ) {
    const { profile, authorizedMountRoots } = yield* deps.resolveProfile(
      owner,
      candidate,
      profileId,
    );
    if (
      profile.id !== profileId ||
      profile.caseIds.length === 0 ||
      profile.caseIds.length > 100 ||
      profile.caseIds.some((id) => !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(id)) ||
      new Set(profile.caseIds).size !== profile.caseIds.length ||
      !Number.isSafeInteger(profile.shards) ||
      profile.shards < 1 ||
      profile.shards > 32 ||
      !Number.isSafeInteger(profile.samplesPerCase ?? 3) ||
      (profile.samplesPerCase ?? 3) < 1 ||
      candidate.baseCommit === candidate.headCommit ||
      !Number.isSafeInteger(candidate.attempt) ||
      candidate.attempt < 1
    ) {
      return yield* fail("invalidInputs", "Invalid A/B eval candidate or profile.");
    }

    const source = yield* deps.fs
      .realPath(candidate.workspaceRoot)
      .pipe(
        Effect.mapError(() => fail("gitHandoffUnavailable", "Candidate directory is unavailable.")),
      );
    const script = yield* resolveMountedHostScript(
      deps.fs,
      deps.path,
      authorizedMountRoots,
      deps.path.resolve(source, profile.scriptPath),
    );
    const relative = deps.path.relative(source, script.realScriptPath);
    if (
      !deps.path.isAbsolute(relative) &&
      relative !== ".." &&
      !relative.startsWith(`..${deps.path.sep}`)
    ) {
      return yield* fail(
        "invalidScope",
        "The eval driver must be provided by an authorized host mount outside the candidate checkout.",
      );
    }
    const checkout = yield* checkoutHostCandidate(
      deps.fs,
      deps.path,
      source,
      candidate.baseCommit,
      candidate.headCommit,
    );
    if (yield* hostCandidateDrifted(source, checkout, candidate.headCommit)) {
      return yield* fail(
        "dirtyWorktree",
        "The candidate checkout changed during eval preparation.",
      );
    }
    const credential = yield* deps.credentials
      .resolveForExecution(owner, {
        credentialId: profile.credentialId,
        spaceId: candidate.spaceId,
        target: "work",
        actorKind: "work",
        actorRef: candidate.workId,
      })
      .pipe(
        Effect.mapError((error) =>
          fail(
            error.reason === "revoked" ? "credentialRevoked" : "credentialDenied",
            "The eval credential is unavailable.",
          ),
        ),
      );
    const started = DateTime.toEpochMillis(yield* DateTime.now);
    let temp: string | undefined;
    const cleanup = Effect.suspend(() => {
      const directory = temp;
      return directory === undefined
        ? Effect.void
        : Effect.tryPromise({
            try: () => wipeEvalDirectory(deps.path, directory),
            catch: () => fail("failed", "Could not wipe the staged eval secret."),
          }).pipe(Effect.orDie);
    });

    return yield* Effect.gen(function* () {
      const directory = yield* Effect.uninterruptible(
        Effect.gen(function* () {
          temp = yield* deps.fs
            .makeTempDirectory({
              directory: deps.tempRoot ?? NodeOS.tmpdir(),
              prefix: `${TEMP_PREFIX}${process.pid}-`,
            })
            .pipe(Effect.mapError(() => fail("failed", "Could not stage the eval.")));
          return temp;
        }),
      );
      const nonce = Buffer.from(yield* deps.random.randomBytes(16)).toString("hex");
      const prefix = `work-eval-${nonce}`;
      const keyFile = deps.path.join(directory, `key-${nonce}.secret`);
      const caseFile = deps.path.join(directory, "case-ids");
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          yield* deps.fs.chmod(directory, 0o700);
          yield* deps.fs.writeFileString(keyFile, credential.value, { mode: 0o600, flag: "wx" });
          yield* deps.fs.writeFileString(caseFile, profile.caseIds.join("\n") + "\n", {
            mode: 0o600,
            flag: "wx",
          });
        }),
      ).pipe(Effect.mapError(() => fail("failed", "Could not stage eval inputs.")));

      const redact = hostLineRedactor([credential.value], (line) =>
        line.replaceAll(directory, "[REDACTED_EVAL_TEMP]"),
      );
      const results = collectEvalResults(prefix, profile, redact);
      let tail = "";
      report("uploading");
      const direct = script.executable && !script.realScriptPath.endsWith(".sh");
      const args = [prefix, String(profile.shards), caseFile, keyFile];
      const outcome = yield* spawnHostGateProcess({
        command: direct ? script.realScriptPath : "bash",
        args: direct ? args : [script.realScriptPath, ...args],
        cwd: checkout,
        env: {
          ...hostScriptEnv(yield* HostProcess.Environment, [credential.value]),
          EVAL_BASE_REF: candidate.baseCommit,
          EVAL_AB: "1",
          EVAL_SAVE_DIR: deps.path.join(directory, "results"),
          GIT_NO_REPLACE_OBJECTS: "1",
          SILAN_WORK_HEAD_COMMIT: candidate.headCommit,
        },
        timeoutMs: profile.timeoutMs ?? 3_600_000,
        redactLine: redact,
        onLine: (line, raw) => {
          results.observe(raw);
          tail = `${tail}${line}\n`.slice(-4_000);
          report(
            raw.startsWith("EVALSUM ") || /\beval(?:uating)?\b/i.test(line) ? "tests" : "uploading",
            tail,
          );
        },
      });
      const comparison = results.result();
      const candidateDrifted = yield* hostCandidateDrifted(
        source,
        checkout,
        candidate.headCommit,
      ).pipe(Effect.orElseSucceed(() => true));
      const { headCommit, baseCommit, workId, attempt } = candidate;
      const { valid, ...data } = comparison;
      const allPassed =
        valid &&
        !outcome.timedOut &&
        !outcome.colabFailed &&
        outcome.exitCode === 0 &&
        !candidateDrifted &&
        data.safetyFailures.length === 0 &&
        !data.cases.some((entry) => entry.regression);
      return {
        workId,
        attempt,
        headCommit,
        baseCommit,
        profileId,
        allPassed,
        candidateDrifted,
        durationMs: Math.max(0, DateTime.toEpochMillis(yield* DateTime.now) - started),
        ...data,
        exitCode: outcome.exitCode,
        timedOut: outcome.timedOut,
        summary: [
          valid
            ? "Both eval sides reported the requested samples."
            : "Eval evidence is incomplete or a model request failed.",
          tail,
        ]
          .filter(Boolean)
          .join("\n"),
      } satisfies WorkEvalReceipt;
    }).pipe(Effect.ensuring(cleanup));
  }, Effect.scoped);

  const start = Effect.fn("SilanWorkHostEval.start")(function* (
    scope: Scope.Scope,
    owner: SilanOwner,
    candidate: EvalCandidate,
    profileId: string,
    onProgress?: (progress: WorkHostGateProgress) => void,
  ) {
    return yield* jobs.start(
      scope,
      candidate.workId,
      (report) => run(owner, candidate, profileId, report),
      onProgress,
    );
  });
  return { start, current: jobs.current, cancel: jobs.cancel };
}
