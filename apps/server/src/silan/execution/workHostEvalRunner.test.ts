import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanCredentialId,
  type SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import { SilanPrincipalId, SilanScopeId } from "@t3tools/contracts/silan/domain";
import { SilanWorkId } from "@t3tools/contracts/silan/work";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { describe, expect } from "vite-plus/test";

import {
  makeWorkHostEvalRunner,
  sweepOrphanEvalTempDirs,
  type EvalProfile,
  type WorkEvalReceipt,
} from "./workHostEvalRunner.ts";
import { runHostGit } from "./workHostGateRunner.ts";
import type { WorkHostGateProgress } from "./workValidationJob.ts";

const owner = {
  environmentId: EnvironmentId.make("eval-env"),
  ownerScope: SilanScopeId.make("personal:eval-owner"),
  principalId: SilanPrincipalId.make("eval-owner"),
};
const credentialId = SilanCredentialId.make("eval-key");
const secret = "eval_fixture_do_not_expose_1234";
const testLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const verification = [
  "set -euo pipefail",
  '[[ "$(stat -c %a "$4")" == 600 ]]',
  '[[ "$(stat -c %a "$(dirname "$4")")" == 700 ]]',
  '[[ "$(stat -c %a "$3")" == 600 ]]',
  '[[ "$(cat "$3")" == fee ]]',
  '[[ "$2" == 2 && "$EVAL_AB" == 1 ]]',
  '[[ "$(git rev-parse HEAD)" == "$SILAN_WORK_HEAD_COMMIT" ]]',
  '[[ "$(git rev-parse HEAD^)" == "$EVAL_BASE_REF" ]]',
  'key=$(cat "$4")',
  '[[ "$(env)" != *"$key"* ]]',
  'printf "%s" "${key:0:12}"',
  'printf "%s\\n" "${key:12}"',
  'echo "host ready"',
];

const setup = Effect.fn("WorkHostEvalRunnerTest.setup")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "work-eval-test-" });
  const tempRoot = path.join(root, "runtime");
  const mountRoot = path.join(root, "tools");
  const workspaceRoot = path.join(root, "candidate");
  for (const dir of [tempRoot, mountRoot, workspaceRoot]) yield* fs.makeDirectory(dir);
  const git = (...args: string[]) => runHostGit(workspaceRoot, args);
  const commit = (message: string) =>
    git(
      "-c",
      "user.name=Eval Test",
      "-c",
      "user.email=eval@example.test",
      "commit",
      "-qm",
      message,
    );
  yield* git("init", "-q");
  yield* git(
    "-c",
    "user.name=Eval Test",
    "-c",
    "user.email=eval@example.test",
    "commit",
    "--allow-empty",
    "-qm",
    "base",
  );
  const baseCommit = (yield* git("rev-parse", "HEAD")).trim();
  yield* fs.writeFileString(path.join(workspaceRoot, "candidate.txt"), "candidate");
  yield* git("add", ".");
  yield* commit("candidate");
  const headCommit = (yield* git("rev-parse", "HEAD")).trim();
  const candidate = {
    workId: SilanWorkId.make("e".repeat(32)),
    attempt: 1,
    baseCommit,
    headCommit,
    workspaceRoot,
    spaceId: null,
  };
  const scriptPath = path.join(mountRoot, "eval.sh");
  const profile: EvalProfile = {
    id: "continuity",
    scriptPath,
    caseIds: ["fee"],
    shards: 2,
    credentialId,
  };
  const runner = makeWorkHostEvalRunner({
    fs,
    path,
    random,
    tempRoot,
    credentials: {
      resolveForExecution: (_owner, input) => {
        expect(input).toMatchObject({ credentialId, actorRef: candidate.workId, target: "work" });
        return Effect.succeed({
          credential: { id: credentialId } as SilanCredentialSummary,
          value: secret,
        });
      },
    },
    resolveProfile: () => Effect.succeed({ profile, authorizedMountRoots: [mountRoot] }),
  });
  const writeScript = (body: string[]) =>
    fs.writeFileString(scriptPath, [...verification, ...body].join("\n") + "\n");
  return { fs, path, tempRoot, candidate, runner, profile, writeScript };
});

const baseline =
  'printf \'EVALSUM {"prefix":"%s:A-main","side":"A-main","cases":{"fee":{"pass":[true,true,false],"safety":true,"modelErrors":0}}}\\n\' "$1"';
const branch = (samples: string, safety: boolean) =>
  `printf 'EVALSUM {"prefix":"%s:B-branch","side":"B-branch","cases":{"fee":{"pass":[${samples}],"safety":${safety},"modelErrors":0,"failures":["%s"]}}}\\n' "$1" "$key"`;

describe("Work host eval", () => {
  it.live(
    "runs a pinned A/B batch and cleans the secret after success, regression, and script failure",
    () =>
      Effect.gen(function* () {
        const { fs, tempRoot, candidate, runner, profile, writeScript } = yield* setup();
        const scope = yield* Effect.scope;
        const progress: WorkHostGateProgress[] = [];
        const run = (script: string[]) =>
          writeScript(script).pipe(
            Effect.andThen(
              runner.start(scope, owner, candidate, profile.id, (snapshot) =>
                progress.push(snapshot),
              ),
            ),
            Effect.flatMap((job) => job.awaitResult),
          );
        const pass: WorkEvalReceipt = yield* run([baseline, branch("true,true,true", true)]);
        expect(pass).toMatchObject({
          headCommit: candidate.headCommit,
          allPassed: true,
          baselinePassRate: 2 / 3,
          candidatePassRate: 1,
          safetyFailures: [],
          cases: [{ caseId: "fee", regression: false, candidate: { failures: ["[REDACTED]"] } }],
        });
        expect(progress.map((item) => item.phase)).toEqual(
          expect.arrayContaining(["preparing", "uploading", "tests", "finished"]),
        );
        expect(JSON.stringify({ pass, progress })).not.toContain(secret);
        expect(yield* fs.readDirectory(tempRoot)).toEqual([]);

        const regression = yield* run([baseline, branch("true,false,false", false)]);
        expect(regression).toMatchObject({
          allPassed: false,
          candidatePassRate: 1 / 3,
          safetyFailures: ["fee"],
          cases: [{ regression: true }],
        });
        expect(yield* fs.readDirectory(tempRoot)).toEqual([]);

        const failure = yield* run(['echo "$4"', "exit 7"]);
        expect(failure).toMatchObject({
          allPassed: false,
          exitCode: 7,
          baselinePassRate: null,
          candidatePassRate: null,
        });
        expect(failure.summary).toContain("[REDACTED_EVAL_TEMP]");
        expect(failure.summary).not.toContain(secret);
        expect(yield* fs.readDirectory(tempRoot)).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("cancels an active child group before wiping its staged key and sweeps an orphan", () =>
    Effect.gen(function* () {
      const { fs, path, tempRoot, candidate, runner, profile, writeScript } = yield* setup();
      const started = yield* Deferred.make<void>();
      const scope = yield* Effect.scope;
      const progress: WorkHostGateProgress[] = [];
      const fallback = path.join(tempRoot, "timeout-fallback");
      const child = path.join(path.dirname(tempRoot), "wait-for-cancel.sh");
      yield* fs.writeFileString(
        child,
        [
          `trap 'touch "$2"; exit 1' USR1`,
          'echo "eval child waiting"',
          'read -r ignored <"$1"',
        ].join("\n"),
      );
      yield* writeScript([
        'mkfifo "$(dirname "$4")/hold"',
        `timeout -s USR1 -k 1 15 bash '${child}' "$(dirname "$4")/hold" '${fallback}' &`,
        "wait",
      ]);
      const job = yield* runner.start(scope, owner, candidate, profile.id, (snapshot) => {
        progress.push(snapshot);
        if (snapshot.phase === "tests") Deferred.doneUnsafe(started, Effect.void);
      });
      yield* Deferred.await(started);
      const [active] = yield* fs.readDirectory(tempRoot);
      expect(active).toBeDefined();
      expect(runner.current(candidate.workId)).toMatchObject({ phase: "tests", status: "running" });
      expect(yield* runner.cancel(candidate.workId)).toBe(true);
      expect(yield* job.awaitResult.pipe(Effect.exit)).toMatchObject({ _tag: "Failure" });
      expect(progress.at(-1)?.status).toBe("cancelled");
      expect(yield* fs.exists(fallback)).toBe(false);
      expect(yield* fs.readDirectory(tempRoot)).toEqual([]);

      const orphan = path.join(tempRoot, "silan-eval-abc123");
      yield* fs.makeDirectory(orphan, { mode: 0o700 });
      yield* fs.writeFileString(path.join(orphan, `key-${"a".repeat(32)}.secret`), secret, {
        mode: 0o600,
      });
      expect(yield* sweepOrphanEvalTempDirs({ tempRoot, maxAgeMs: -1000 })).toBe(1);
      expect(yield* fs.readDirectory(tempRoot)).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});
