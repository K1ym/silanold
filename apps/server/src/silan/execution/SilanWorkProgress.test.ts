import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import type { SilanWorkProgress } from "@t3tools/contracts/silan/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import * as Schema from "effect/Schema";
import { SilanWorkProgress as SilanWorkProgressSchema } from "@t3tools/contracts/silan/work";

import { nextWorkProgress } from "./SilanWorkProgress.ts";

const decodeProgress = Schema.decodeUnknownSync(SilanWorkProgressSchema);

const item = (fields: Record<string, unknown>) => fields as unknown as OrchestrationV2TurnItem;
const directory = "/work/dir";

const step = (text: string, status: "pending" | "running" | "completed") => ({
  id: text,
  text,
  status,
});

const todo = (steps: ReadonlyArray<ReturnType<typeof step>>) => item({ type: "todo_list", steps });

const command = (output: string, status = "completed") =>
  item({ type: "command_execution", input: "run tests", output, status });

const file = (fileName: string, status = "completed") =>
  item({ type: "file_change", fileName, status });

const stepStatuses = (progress: SilanWorkProgress) =>
  progress.steps?.map(({ status }) => status) ?? [];

it.effect("counts tests for each supported framework", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const cases: ReadonlyArray<
      readonly [string, { passed: number; failed: number; total: number }]
    > = [
      [
        [
          " ✓ src/a.test.ts (3 tests) 12ms",
          " Test Files  1 passed (1)",
          "      Tests  31 passed | 11 failed | 2 skipped | 1 todo  (44)",
          "   Duration  1.2s",
        ].join("\n"),
        { passed: 31, failed: 11, total: 44 },
      ],
      [
        ["Tests:       2 failed, 1 skipped, 40 passed, 43 total", "Snapshots:   0 total"].join(
          "\n",
        ),
        { passed: 40, failed: 2, total: 43 },
      ],
      [
        "======= 2 failed, 40 passed, 1 skipped, 1 error, 1 xfailed, 1 xpassed, 3 warnings, 2 deselected in 4.21s =======",
        { passed: 40, failed: 3, total: 46 },
      ],
      [
        ["  41 passing (2s)", "  2 failing", "  1 pending"].join("\n"),
        { passed: 41, failed: 2, total: 44 },
      ],
    ];
    for (const [output, expected] of cases) {
      const next = nextWorkProgress(undefined, command(output), directory, path);
      expect(next?.progress.tests).toEqual(expected);
      expect(next?.delta.tests).toEqual(expected);
      expect(next?.progress.revision).toBe(1);
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("sums cargo test results across binaries", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const output = [
      "test result: ok. 12 passed; 0 failed; 3 ignored; 0 measured; 0 filtered out",
      "test result: FAILED. 5 passed; 2 failed; 1 ignored; 0 measured; 0 filtered out",
    ].join("\n");
    const next = nextWorkProgress(undefined, command(output), directory, path);
    expect(next?.progress.tests).toEqual({ passed: 17, failed: 2, total: 23 });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("ignores ambiguous or unrecognized test output and non-terminal commands", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const ambiguous = ["Tests  3 passed (3)", "Tests:       3 passed, 3 total"].join("\n");
    expect(nextWorkProgress(undefined, command(ambiguous), directory, path)).toBeUndefined();
    expect(
      nextWorkProgress(undefined, command("Test Files  3 passed (3)\n42 files"), directory, path),
    ).toBeUndefined();
    expect(
      nextWorkProgress(undefined, command("ok  \tgithub.com/x/y\t0.123s"), directory, path),
    ).toBeUndefined();
    const vitest = "Tests  3 passed (3)";
    expect(
      nextWorkProgress(undefined, command(vitest, "running"), directory, path),
    ).toBeUndefined();
    expect(
      nextWorkProgress(undefined, item({ type: "command_execution", input: "t" }), directory, path),
    ).toBeUndefined();
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("replaces a previous count only when a new one parses", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const first = nextWorkProgress(undefined, command("Tests  3 passed (3)"), directory, path);
    expect(first?.progress.tests).toEqual({ passed: 3, failed: 0, total: 3 });
    // An output without a recognizable summary leaves the count untouched.
    expect(
      nextWorkProgress(first?.progress, command("no summary here"), directory, path),
    ).toBeUndefined();
    const second = nextWorkProgress(
      first?.progress,
      command("Tests  1 failed | 4 passed (5)"),
      directory,
      path,
    );
    expect(second?.progress.tests).toEqual({ passed: 4, failed: 1, total: 5 });
    expect(second?.progress.revision).toBe(2);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("windows todo steps around the active step", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const short = nextWorkProgress(
      undefined,
      todo([step("a", "completed"), step("b", "running"), step("c", "pending")]),
      directory,
      path,
    );
    expect(stepStatuses(short!.progress)).toEqual(["completed", "running", "pending"]);
    expect(short?.progress.stepsBefore).toBeUndefined();
    expect(short?.progress.stepsAfter).toBeUndefined();

    // 20 steps, the running one at index 14: 14 - 5 clamps to the last full
    // window, which starts at 8.
    const running = nextWorkProgress(
      undefined,
      todo(
        Array.from({ length: 20 }, (_, i) =>
          step(`s${i}`, i === 14 ? "running" : i < 14 ? "completed" : "pending"),
        ),
      ),
      directory,
      path,
    );
    expect(running?.progress.steps?.[0]?.text).toBe("s8");
    expect(running?.progress.steps).toHaveLength(12);
    expect(running?.progress.stepsBefore).toBe(8);
    expect(running?.progress.stepsAfter).toBeUndefined();

    // No running step: anchor on the first pending one.
    const pending = nextWorkProgress(
      undefined,
      todo(Array.from({ length: 20 }, (_, i) => step(`s${i}`, i < 18 ? "completed" : "pending"))),
      directory,
      path,
    );
    expect(pending?.progress.steps?.[0]?.text).toBe("s8");
    expect(pending?.progress.stepsBefore).toBe(8);
    expect(pending?.progress.stepsAfter).toBeUndefined();

    // All completed: the anchor is the last step, so the window shows the tail.
    const done = nextWorkProgress(
      undefined,
      todo(Array.from({ length: 20 }, (_, i) => step(`s${i}`, "completed"))),
      directory,
      path,
    );
    expect(done?.progress.steps?.[0]?.text).toBe("s8");
    expect(done?.progress.steps?.at(-1)?.text).toBe("s19");
    expect(done?.progress.stepsAfter).toBeUndefined();
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("truncates step text and treats a repeated list as unchanged", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const long = "x".repeat(250);
    const first = nextWorkProgress(
      undefined,
      todo([step(`  ${long}  `, "running")]),
      directory,
      path,
    );
    expect(first?.progress.steps?.[0]?.text).toHaveLength(200);
    expect(
      nextWorkProgress(first?.progress, todo([step(long, "running")]), directory, path),
    ).toBeUndefined();
    // A status flip on the same list is a change.
    const moved = nextWorkProgress(
      first?.progress,
      todo([step(long, "completed")]),
      directory,
      path,
    );
    expect(moved?.progress.revision).toBe(2);
    expect(moved?.delta.steps?.[0]?.status).toBe("completed");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("tracks files relative to the Work directory, counting outside drops", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    let progress: SilanWorkProgress | undefined;
    const feed = (name: string) => {
      const next = nextWorkProgress(progress, file(name), directory, path);
      if (next) progress = next.progress;
      return next;
    };
    expect(feed("src/a.ts")?.progress.files).toEqual(["src/a.ts"]);
    // In-progress updates of the same item count nothing yet.
    expect(
      nextWorkProgress(progress, file("src/mid.ts", "running"), directory, path),
    ).toBeUndefined();
    expect(
      nextWorkProgress(progress, file("/etc/other", "running"), directory, path),
    ).toBeUndefined();
    expect(feed("./src/b.ts")?.progress.files).toEqual(["src/a.ts", "src/b.ts"]);
    // Duplicate and an absolute path inside the directory dedupe or relativize.
    expect(feed("src/a.ts")).toBeUndefined();
    expect(feed("/work/dir/src/b.ts")).toBeUndefined();
    // Outside paths are dropped and counted, never emitted.
    const outside = feed("/etc/hostname");
    expect(outside?.progress.filesOutside).toBe(1);
    expect(outside?.progress.files).toEqual(["src/a.ts", "src/b.ts"]);
    expect(JSON.stringify(outside?.progress)).not.toContain("/etc");
    expect(feed("../escape.ts")?.progress.filesOutside).toBe(2);
    expect(progress?.revision).toBe(4);

    // Once 64 files are held, new inside paths only flag truncation.
    for (let i = 0; i < 62; i++) feed(`gen/${i}.ts`);
    expect(progress?.files).toHaveLength(64);
    const capped = feed("gen/overflow.ts");
    expect(capped?.progress.filesTruncated).toBe(true);
    expect(capped?.progress.files).toHaveLength(64);
    expect(feed("gen/overflow2.ts")).toBeUndefined();
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("cuts step text at 200 UTF-16 units without a lone surrogate", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    // 300 emoji-heavy characters: astral pairs make UTF-16 length 2x code points.
    const text = `做 🚀${"🎉做".repeat(160)}`;
    const next = nextWorkProgress(undefined, todo([step(text, "running")]), directory, path);
    const stepText = next?.progress.steps?.[0]?.text ?? "";
    expect(stepText.length).toBeLessThanOrEqual(200);
    expect(
      stepText.charCodeAt(stepText.length - 1) >= 0xd800 &&
        stepText.charCodeAt(stepText.length - 1) <= 0xdbff,
    ).toBe(false);
    // The stored progress must still satisfy the wire schema.
    expect(() => decodeProgress(next?.progress)).not.toThrow();
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("reads test summaries through ANSI-colored output", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const output = [
      "\x1b[32m ✓\x1b[0m src/a.test.ts (3 tests)",
      "\x1b[1m\x1b[32m Tests \x1b[0m\x1b[32m 2 passed | 1 failed (3)\x1b[0m",
    ].join("\n");
    const next = nextWorkProgress(undefined, command(output), directory, path);
    expect(next?.progress.tests).toEqual({ passed: 2, failed: 1, total: 3 });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("ignores unrelated turn items", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    expect(
      nextWorkProgress(undefined, item({ type: "assistant_message", text: "hi" }), directory, path),
    ).toBeUndefined();
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("tracks commands, file activity and provider summaries in a bounded window", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const at = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
    const make = (fields: Record<string, unknown>) =>
      item({ updatedAt: at, startedAt: at, ...fields });
    const thought = nextWorkProgress(
      undefined,
      make({
        id: "thought",
        type: "reasoning",
        status: "running",
        text: "Review the relevant evidence",
      }),
      directory,
      path,
    )?.progress;
    expect(thought?.latestThoughtSummary).toBe("Review the relevant evidence");
    const running = nextWorkProgress(
      thought,
      make({
        id: "cmd",
        type: "command_execution",
        status: "running",
        title: "Run tests",
        input: "vp test run",
      }),
      directory,
      path,
    )?.progress;
    expect(running?.activeActivity).toMatchObject({ kind: "command", detail: "vp test run" });
    const failed = nextWorkProgress(
      running,
      make({
        id: "cmd",
        type: "command_execution",
        status: "failed",
        title: "Run tests",
        input: "vp test run",
        exitCode: 1,
        output: "API_TOKEN=private-fixture",
      }),
      directory,
      path,
    )?.progress;
    expect(failed?.recentActivities?.at(-1)).toMatchObject({
      exitCode: 1,
      status: "failed",
      outputTail: "API_TOKEN=[redacted]",
    });
    let progress = failed;
    for (let index = 0; index < 18; index++) {
      progress = nextWorkProgress(
        progress,
        make({
          id: `file-${index}`,
          type: "file_change",
          status: "completed",
          fileName: `src/file-${index}.ts`,
          additions: 2,
          deletions: 1,
        }),
        directory,
        path,
      )?.progress;
    }
    const decoded = decodeProgress(progress);
    expect(decoded.recentActivities).toHaveLength(16);
    expect(decoded.recentActivities?.[0]?.id).toBe("file-2");
    expect(decoded.recentActivities?.at(-1)).toMatchObject({
      kind: "file",
      targetPath: "src/file-17.ts",
      additions: 2,
      deletions: 1,
    });
    expect(decoded.activeActivity).toBeUndefined();
  }).pipe(Effect.provide(NodeServices.layer)),
);
