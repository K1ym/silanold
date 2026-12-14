// @effect-diagnostics nodeBuiltinImport:off -- ProcessTreeSupervisor manages OS process groups and child stdio handles directly.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { HostPlatform } from "./HostRuntime.ts";

export class ProcessSupervisorError extends Schema.TaggedError<ProcessSupervisorError>()(
  "ProcessSupervisorError",
  {
    operation: Schema.Literals(["spawn", "terminate"]),
    accountKey: Schema.String,
    command: Schema.optional(Schema.String),
    pid: Schema.optional(Schema.Number),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    const pidPart = this.pid === undefined ? "" : ` (pid=${this.pid})`;
    return `ProcessTreeSupervisor '${this.operation}' failed for account '${this.accountKey}'${pidPart}.`;
  }
}

export const isProcessSupervisorError = Schema.is(ProcessSupervisorError);

export interface ProcessExitOutcome {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

export interface SupervisedProcessHandle {
  readonly pid: number;
  readonly accountKey: string;
  readonly child: NodeChildProcess.ChildProcessWithoutNullStreams;
  readonly awaitExit: Effect.Effect<ProcessExitOutcome>;
  readonly terminateTree: (graceMs?: number) => Effect.Effect<ProcessExitOutcome>;
  readonly isAlive: () => boolean;
}

export interface SpawnSupervisedProcessInput {
  readonly accountKey: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly graceMs?: number | undefined;
}

export type WindowsTreeKiller = (pid: number) => Effect.Effect<void>;

export const WindowsTreeKillerRef = Context.Reference<WindowsTreeKiller>(
  "@silan/drivers/ProcessTreeSupervisor/WindowsTreeKillerRef",
  {
    defaultValue: () => defaultWindowsTaskkill,
  },
);

function defaultWindowsTaskkill(pid: number): Effect.Effect<void> {
  return Effect.callback<void>((resume) => {
    const killer = NodeChildProcess.spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    const done = () => resume(Effect.void);
    killer.once("error", done);
    killer.once("close", done);
  });
}

function signalPosixProcessGroup(pgid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pgid, signal);
    return true;
  } catch (error) {
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "EPERM"
    );
  }
}

function signalSingleProcess(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(pid, signal);
    return true;
  } catch (error) {
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "EPERM"
    );
  }
}

// Linux /proc stat lets us ignore a zombie leader while checking if real descendants still live in pgid.
function isPosixZombie(pid: number): boolean {
  try {
    const stat = NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8");
    const closeParen = stat.lastIndexOf(")");
    if (closeParen === -1) return false;
    const state = stat.slice(closeParen + 2).trimStart()[0];
    return state === "Z";
  } catch {
    return false;
  }
}

export function isPosixGroupAlive(pgid: number): boolean {
  if (!signalPosixProcessGroup(pgid, 0)) return false;
  if (!signalSingleProcess(pgid, 0)) return true;
  if (!isPosixZombie(pgid)) return true;
  try {
    for (const entry of NodeFS.readdirSync("/proc")) {
      if (!/^\d+$/u.test(entry)) continue;
      const pid = Number(entry);
      if (pid === pgid) continue;
      const stat = NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8");
      const closeParen = stat.lastIndexOf(")");
      if (closeParen === -1) continue;
      const fields = stat
        .slice(closeParen + 2)
        .trim()
        .split(/\s+/u);
      const state = fields[0];
      const entryPgid = Number(fields[2]);
      if (entryPgid === pgid && state !== "Z") return true;
    }
    return false;
  } catch {
    return false;
  }
}

function endChildStreams(child: NodeChildProcess.ChildProcessWithoutNullStreams): void {
  try {
    child.stdin.destroy();
  } catch {
    // Ignore already-closed stdin during teardown.
  }
}

export interface AccountSerialLockRegistry {
  readonly semaphoreFor: (accountKey: string) => Semaphore.Semaphore;
  readonly withAccountLock: <A, E, R>(
    accountKey: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
}

export function makeAccountSerialLockRegistry(): AccountSerialLockRegistry {
  const semaphores = new Map<string, Semaphore.Semaphore>();
  const semaphoreFor = (accountKey: string): Semaphore.Semaphore => {
    let existing = semaphores.get(accountKey);
    if (existing === undefined) {
      existing = Semaphore.makeUnsafe(1);
      semaphores.set(accountKey, existing);
    }
    return existing;
  };
  return {
    semaphoreFor,
    withAccountLock: (accountKey, effect) => semaphoreFor(accountKey).withPermits(1)(effect),
  };
}

export class ProcessTreeSupervisor extends Context.Service<
  ProcessTreeSupervisor,
  {
    readonly locks: AccountSerialLockRegistry;
    readonly spawnUnmanaged: (
      input: SpawnSupervisedProcessInput,
    ) => Effect.Effect<SupervisedProcessHandle, ProcessSupervisorError>;
    readonly withSupervisedProcess: <A, E, R>(
      input: SpawnSupervisedProcessInput,
      use: (handle: SupervisedProcessHandle) => Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | ProcessSupervisorError, R>;
  }
>()("@silan/drivers/ProcessTreeSupervisor") {}

export function createProcessTreeSupervisor(
  locks: AccountSerialLockRegistry = makeAccountSerialLockRegistry(),
): ProcessTreeSupervisor["Service"] {
  const spawnUnmanaged = Effect.fn("SilanDrivers.ProcessTreeSupervisor.spawnUnmanaged")(function* (
    input: SpawnSupervisedProcessInput,
  ) {
    const platform = yield* HostPlatform;
    const windowsKiller = yield* WindowsTreeKillerRef;
    const exitDeferred = yield* Deferred.make<ProcessExitOutcome>();
    const terminateLock = Semaphore.makeUnsafe(1);
    let exited = false;

    const child = yield* Effect.try({
      try: () =>
        NodeChildProcess.spawn(input.command, [...input.args], {
          ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
          ...(input.env === undefined ? {} : { env: input.env as NodeJS.ProcessEnv }),
          stdio: ["pipe", "pipe", "pipe"],
          detached: platform !== "win32",
          windowsHide: true,
        }),
      catch: (cause) =>
        new ProcessSupervisorError({
          operation: "spawn",
          accountKey: input.accountKey,
          command: input.command,
          cause,
        }),
    });

    const pid = child.pid;
    if (pid === undefined) {
      return yield* new ProcessSupervisorError({
        operation: "spawn",
        accountKey: input.accountKey,
        command: input.command,
      });
    }

    yield* Effect.callback<void, ProcessSupervisorError>((resume) => {
      const onSpawn = () => {
        child.off("error", onError);
        resume(Effect.void);
      };
      const onError = (cause: Error) => {
        child.off("spawn", onSpawn);
        exited = true;
        Deferred.doneUnsafe(exitDeferred, Effect.succeed({ code: null, signal: null }));
        resume(
          Effect.fail(
            new ProcessSupervisorError({
              operation: "spawn",
              accountKey: input.accountKey,
              command: input.command,
              pid,
              cause,
            }),
          ),
        );
      };
      child.once("spawn", onSpawn);
      child.once("error", onError);
    });

    child.once("exit", (code, signal) => {
      exited = true;
      Deferred.doneUnsafe(exitDeferred, Effect.succeed({ code, signal }));
    });

    const waitPosixGroupDead = Effect.fnUntraced(function* (maxAttempts: number) {
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        if (!isPosixGroupAlive(pid)) return true;
        yield* Effect.sleep("10 millis");
      }
      return !isPosixGroupAlive(pid);
    });

    const terminateTree = Effect.fn("SilanDrivers.ProcessTreeSupervisor.terminateTree")(function* (
      graceMs = input.graceMs ?? 150,
    ) {
      return yield* terminateLock.withPermits(1)(
        Effect.gen(function* () {
          if (platform === "win32") {
            if (!exited) {
              yield* windowsKiller(pid);
              endChildStreams(child);
            }
            return yield* Deferred.await(exitDeferred);
          }

          if (!exited || isPosixGroupAlive(pid)) {
            signalPosixProcessGroup(pid, "SIGTERM");
            const graceful = yield* Deferred.await(exitDeferred).pipe(
              Effect.timeoutOption(Math.max(1, graceMs)),
            );
            if (Option.isNone(graceful) || isPosixGroupAlive(pid)) {
              signalPosixProcessGroup(pid, "SIGKILL");
              endChildStreams(child);
              yield* waitPosixGroupDead(200);
            } else {
              endChildStreams(child);
            }
          }
          const outcome = yield* Deferred.await(exitDeferred);
          if (isPosixGroupAlive(pid)) {
            signalPosixProcessGroup(pid, "SIGKILL");
            yield* waitPosixGroupDead(200);
          }
          return outcome;
        }),
      );
    });

    return {
      pid,
      accountKey: input.accountKey,
      child,
      awaitExit: Deferred.await(exitDeferred),
      terminateTree,
      isAlive: () => (platform === "win32" ? !exited : !exited || isPosixGroupAlive(pid)),
    } satisfies SupervisedProcessHandle;
  });

  const withSupervisedProcess = <A, E, R>(
    input: SpawnSupervisedProcessInput,
    use: (handle: SupervisedProcessHandle) => Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | ProcessSupervisorError, R> =>
    // Account lock wraps acquireUseRelease so the permit is never released before the process tree exits.
    locks.withAccountLock(
      input.accountKey,
      Effect.acquireUseRelease(spawnUnmanaged(input), use, (handle) =>
        handle.terminateTree(input.graceMs).pipe(Effect.asVoid),
      ),
    );

  return ProcessTreeSupervisor.of({
    locks,
    spawnUnmanaged,
    withSupervisedProcess,
  });
}

export const layer = Layer.sync(ProcessTreeSupervisor, () => createProcessTreeSupervisor());
