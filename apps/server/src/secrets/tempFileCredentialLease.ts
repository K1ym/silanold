import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

/** Lives inside the 0700 secrets dir, which Silan tools already refuse to read. */
const LEASES_DIR = "runtime-leases";
const ENV_FILE = "credentials.env";
const ENV_VAR_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u;

export class TempFileLeaseError extends Schema.TaggedError<TempFileLeaseError>()(
  "TempFileLeaseError",
  {
    reason: Schema.Literals(["invalidEntry", "writeFailed"]),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason === "invalidEntry"
      ? "A credential lease entry has an invalid environment variable name or value."
      : "Could not write the temporary credential lease.";
  }
}

export interface TempFileLeaseEntry {
  readonly envVar: string;
  readonly value: string;
}

export interface TempFileLease {
  readonly directory: string;
  /** `KEY=value` lines for adapters that load an env file. */
  readonly envFile: string;
  /** One file per variable, holding only the value, for `*_FILE` style consumers. */
  readonly files: Readonly<Record<string, string>>;
}

const isProcessAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const ownerPid = (name: string) => {
  const pid = Number.parseInt(name.split("-", 1)[0] ?? "", 10);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
};

/**
 * Deletes lease directories left by processes that died before their scope closed. Directories
 * of live processes stay: a CLI command sharing the home must not pull files from a running run.
 */
export const sweepStaleTempFileLeases = Effect.fn("TempFileCredentialLease.sweepStale")(function* (
  secretsDir: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.join(secretsDir, LEASES_DIR);
  if (!(yield* fileSystem.exists(root))) return 0;
  let removed = 0;
  for (const name of yield* fileSystem.readDirectory(root)) {
    const pid = ownerPid(name);
    if (pid === process.pid || (pid !== undefined && isProcessAlive(pid))) continue;
    yield* fileSystem.remove(path.join(root, name), { recursive: true, force: true });
    removed += 1;
  }
  return removed;
});

/**
 * Writes credentials to `0600` files (`wx`, never overwriting) in a fresh `0700` directory for
 * executors that cannot take values through process env. Scope finalization always deletes it.
 */
export const materializeTempFileLease = Effect.fn("TempFileCredentialLease.materialize")(function* (
  secretsDir: string,
  entries: ReadonlyArray<TempFileLeaseEntry>,
): Effect.fn.Return<
  TempFileLease,
  TempFileLeaseError,
  FileSystem.FileSystem | Path.Path | Scope.Scope
> {
  const seen = new Set<string>();
  for (const entry of entries) {
    if (
      !ENV_VAR_NAME_PATTERN.test(entry.envVar) ||
      seen.has(entry.envVar) ||
      entry.value.length === 0 ||
      /[\0\r\n]/u.test(entry.value)
    ) {
      return yield* new TempFileLeaseError({ reason: "invalidEntry" });
    }
    seen.add(entry.envVar);
  }
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.join(secretsDir, LEASES_DIR);
  const writeFailed = (cause: unknown) => new TempFileLeaseError({ reason: "writeFailed", cause });

  const directory = yield* Effect.acquireRelease(
    Effect.gen(function* () {
      yield* fileSystem.makeDirectory(root, { recursive: true, mode: 0o700 });
      yield* fileSystem.chmod(root, 0o700);
      const created = yield* fileSystem.makeTempDirectory({
        directory: root,
        prefix: `${process.pid}-`,
      });
      yield* fileSystem.chmod(created, 0o700);
      return created;
    }).pipe(Effect.mapError(writeFailed)),
    (created) => fileSystem.remove(created, { recursive: true, force: true }).pipe(Effect.ignore),
  );

  const writeExclusive = (file: string, text: string) =>
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* fileSystem.open(file, { flag: "wx", mode: 0o600 });
        yield* handle.writeAll(new TextEncoder().encode(text));
        yield* handle.sync;
      }),
    ).pipe(Effect.mapError(writeFailed));

  const files: Record<string, string> = {};
  for (const entry of entries) {
    const file = path.join(directory, entry.envVar);
    yield* writeExclusive(file, entry.value);
    files[entry.envVar] = file;
  }
  const envFile = path.join(directory, ENV_FILE);
  yield* writeExclusive(
    envFile,
    entries.map((entry) => `${entry.envVar}=${entry.value}\n`).join(""),
  );
  return { directory, envFile, files };
});
