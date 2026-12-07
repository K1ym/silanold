import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { SilanWorkProgress } from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { prepareWorkWorkspace } from "./workWorkspaceSetup.ts";

it.effect("uses the preferred setup, publishes redacted output and reuses readiness", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(
      path.join(directory, "silan.json"),
      JSON.stringify({
        scripts: [
          {
            name: "Setup",
            icon: "configure",
            command: "node scripts/setup-worktree.ts",
            runOnWorktreeCreate: true,
          },
        ],
      }),
    );
    yield* fs.writeFileString(path.join(directory, "t3.json"), "invalid fallback");
    const statuses: Array<NonNullable<SilanWorkProgress["setupStatus"]>> = [];
    let installs = 0;
    const input = {
      directory,
      install: (cwd: string, onChunk: (chunk: string) => Effect.Effect<void>) =>
        Effect.gen(function* () {
          installs += 1;
          expect(cwd).toBe(directory);
          const modules = path.join(cwd, "node_modules");
          yield* fs.makeDirectory(modules);
          yield* fs.writeFileString(path.join(modules, ".modules.yaml"), "");
          yield* onChunk("installed dependencies\nAPI_TOKEN=secret-value");
          return true;
        }).pipe(Effect.orDie),
      onStatus: (status: NonNullable<SilanWorkProgress["setupStatus"]>) =>
        Effect.sync(() => {
          statuses.push(status);
        }),
    };
    expect(yield* prepareWorkWorkspace(input)).toBe(true);
    expect(statuses.map(({ phase }) => phase)).toEqual(["preparing", "running", "ready"]);
    expect(statuses.at(-1)?.tail).toContain("API_TOKEN=[redacted]");
    expect(yield* fs.exists(path.join(directory, ".env"))).toBe(false);
    expect(yield* fs.exists(path.join(directory, ".t3", "setup-running"))).toBe(false);
    expect(yield* prepareWorkWorkspace(input)).toBe(true);
    expect(installs).toBe(1);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("refuses a checkout that links either environment file outside the Work", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped();
    const host = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(path.join(host, ".env"), "FAKE_TEST_CREDENTIAL=fixture");
    yield* fs.makeDirectory(path.join(directory, "infra", "relay"), { recursive: true });
    for (const candidate of [".env", path.join("infra", "relay", ".env")]) {
      const link = path.join(directory, candidate);
      yield* fs.symlink(path.join(host, ".env"), link);
      const result = yield* prepareWorkWorkspace({
        directory,
        install: () => Effect.die("setup reached a linked environment file"),
        onStatus: () => Effect.void,
      });
      expect(result).toBe(false);
      yield* fs.remove(link);
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
