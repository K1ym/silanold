import * as NodeProcess from "node:process";
import { PROJECT_FILE_NAMES } from "@t3tools/contracts";
import type { SilanWorkProgress } from "@t3tools/contracts/silan/work";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { safeProgressText } from "./SilanWorkProgress.ts";

type SetupStatus = NonNullable<SilanWorkProgress["setupStatus"]>;
type Install = (
  cwd: string,
  onChunk: (chunk: string) => Effect.Effect<void>,
) => Effect.Effect<boolean>;

export const worktreeSetupInstaller = (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
): Install =>
  Effect.fn("SilanWorkWorkspaceSetup.install")(
    function* (cwd, onChunk) {
      const env = Object.fromEntries(
        ["PATH", "HOME", "USERPROFILE", "SystemRoot", "TEMP", "TMPDIR", "TMP", "PNPM_HOME"].map(
          (key) => [key, NodeProcess.env[key]],
        ),
      );
      const child = yield* spawner.spawn(
        ChildProcess.make("vp", ["i", "--frozen-lockfile", "--", "--yes"], {
          cwd,
          env,
          stdin: "ignore",
          shell: NodeProcess.platform === "win32",
        }),
      );
      yield* child.all.pipe(Stream.decodeText(), Stream.runForEach(onChunk));
      return (yield* child.exitCode) === 0;
    },
    Effect.scoped,
    Effect.orElseSucceed(() => false),
  );

export const prepareWorkWorkspace = Effect.fn("SilanWorkWorkspaceSetup.prepare")(function* (input: {
  readonly directory: string;
  readonly install?: Install | undefined;
  readonly onStatus: (status: SetupStatus) => Effect.Effect<void>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { directory, onStatus } = input;

  const verifyEnvironmentPaths = Effect.fn("SilanWorkWorkspaceSetup.verifyEnvironmentPaths")(
    function* () {
      for (const relative of [".env", "infra", "infra/relay", "infra/relay/.env"]) {
        const candidate = path.join(directory, relative);
        const info = yield* fs.lstat(candidate).pipe(Effect.option);
        if (info._tag === "Some" && (yield* fs.realPath(candidate)) !== candidate) return false;
      }
      return true;
    },
  );

  yield* onStatus({ phase: "preparing", summary: "Checking worktree setup" });
  const report = (phase: "ready" | "failed", summary: string, tail?: string) =>
    onStatus({ phase, summary, ...(tail ? { tail } : {}) }).pipe(Effect.as(phase === "ready"));

  return yield* Effect.gen(function* () {
    if ((yield* fs.realPath(directory)) !== directory || !(yield* verifyEnvironmentPaths())) {
      return yield* report("failed", "The worktree contains an external environment path");
    }
    let command: string | undefined;
    for (const name of PROJECT_FILE_NAMES) {
      const config = path.join(directory, name);
      if (!(yield* fs.exists(config))) continue;
      const stat = yield* fs.lstat(config);
      if (stat.type !== "File" || stat.size > 65_536n) {
        return yield* report("failed", "Invalid worktree setup configuration");
      }
      const parsed = parseT3ProjectFile(yield* fs.readFileString(config));
      if (!parsed) return yield* report("failed", "Invalid worktree setup configuration");
      command = parsed.scripts?.find((script) => script.runOnWorktreeCreate)?.command;
      break;
    }
    if (command === undefined) return yield* report("ready", "No setup configured");
    if (command.trim() !== "node scripts/setup-worktree.ts" || input.install === undefined) {
      return yield* report("failed", "The repository setup has no supported Work installer");
    }

    const markers = path.join(directory, ".t3");
    yield* fs.makeDirectory(markers, { recursive: true, mode: 0o700 });
    if ((yield* fs.realPath(markers)) !== markers) {
      return yield* report("failed", "Invalid setup marker directory");
    }
    const running = path.join(markers, "setup-running");
    const ready = path.join(markers, "setup-done");
    const failed = path.join(markers, "setup-failed");
    for (const file of [ready, failed, running]) {
      const stat = yield* fs.lstat(file).pipe(Effect.option);
      if (stat._tag === "Some" && stat.value.type !== "File") {
        return yield* report("failed", "Invalid setup marker");
      }
    }
    if (yield* fs.exists(running)) {
      const pid = Number((yield* fs.readFileString(running)).trim());
      const stillRunning =
        Number.isSafeInteger(pid) &&
        pid > 0 &&
        (yield* Effect.sync(() => {
          try {
            NodeProcess.kill(pid, 0);
            return true;
          } catch (error) {
            return !(error instanceof Error && "code" in error && error.code === "ESRCH");
          }
        }));
      if (stillRunning) {
        yield* onStatus({ phase: "running", summary: "Waiting for the existing worktree setup" });
        const finished = yield* Effect.gen(function* () {
          while (yield* fs.exists(running)) yield* Effect.sleep("1 second");
          return true;
        }).pipe(
          Effect.interruptible,
          Effect.timeoutOrElse({ duration: "5 minutes", orElse: () => Effect.succeed(false) }),
        );
        if (!finished || !(yield* verifyEnvironmentPaths())) {
          return yield* report("failed", "Existing setup did not leave a safe worktree");
        }
      } else {
        yield* fs.remove(running, { force: true });
      }
    }
    if (
      (yield* fs.exists(ready)) &&
      (yield* fs.exists(path.join(directory, "node_modules", ".modules.yaml")))
    ) {
      return yield* report("ready", "Worktree setup is ready");
    }
    yield* fs.writeFileString(running, String(NodeProcess.pid), { flag: "wx", mode: 0o600 });
    return yield* Effect.gen(function* () {
      yield* fs.remove(ready, { force: true });
      yield* fs.remove(failed, { force: true });
      const nativeInstall = input.install!;
      let output = "";
      let publishedAt = yield* Clock.currentTimeMillis;
      yield* onStatus({ phase: "running", summary: "Installing worktree dependencies" });
      // Setup chunks share the enclosing install span.
      const onChunk = Effect.fnUntraced(function* (chunk: string) {
        output = (output + chunk).slice(-4096);
        const now = yield* Clock.currentTimeMillis;
        if (now - publishedAt < 1000) return;
        publishedAt = now;
        const tail = safeProgressText(output, 1024, true);
        yield* onStatus({ phase: "running", ...(tail ? { tail } : {}) });
      });
      const success =
        (yield* nativeInstall(directory, onChunk).pipe(
          Effect.interruptible,
          Effect.timeoutOrElse({ duration: "10 minutes", orElse: () => Effect.succeed(false) }),
        )) && (yield* verifyEnvironmentPaths());
      const tail = safeProgressText(output, 1024, true);
      yield* fs.writeFileString(success ? ready : failed, success ? "" : (tail ?? ""), {
        flag: "wx",
        mode: 0o600,
      });
      return yield* success
        ? report("ready", "Worktree dependencies installed", tail)
        : report("failed", "Worktree dependency setup failed", tail);
    }).pipe(Effect.ensuring(fs.remove(running, { force: true }).pipe(Effect.ignore)));
  }).pipe(
    Effect.catchTags({
      PlatformError: () => report("failed", "Worktree setup filesystem check failed"),
    }),
  );
});
