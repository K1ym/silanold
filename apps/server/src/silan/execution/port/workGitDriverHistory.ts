// @effect-diagnostics nodeBuiltinImport:off - Git tree paths use POSIX separators on every host.
import * as NodePath from "node:path";
import { GitCommandError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";

const shaPattern = /^[a-f0-9]{40}$/u;
const protectedStorage = /(?:^|[^\w.-])\.(?:silan|t3)[/\\]userdata(?:$|[^\w.-])/iu;
const protectedInputPath = /(?:^|[/\\])(?:\.t3-silan-inputs|\.git)(?:$|[/\\])/iu;
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

export const scanWorkGitHistory = Effect.fn("SilanWorkGitDriver.scanHistory")(function* (
  driver: GitVcsDriver.GitVcsDriver["Service"],
  input: {
    readonly cwd: string;
    readonly baseCommit: string;
    readonly headCommit: string;
    readonly protectedMountNames: ReadonlyArray<string>;
  },
) {
  const { cwd, baseCommit, headCommit, protectedMountNames } = input;
  const incomplete = (operation: string) =>
    new GitCommandError({
      operation: "silan.merge.scanHistory",
      command: operation,
      cwd,
      detail: "Candidate history could not be inspected completely.",
    });
  if (!shaPattern.test(baseCommit) || !shaPattern.test(headCommit)) {
    return yield* incomplete("validate candidate SHA");
  }
  const mountNames = protectedMountNames.filter((name) => name.length > 0);
  const privateMount =
    mountNames.length === 0
      ? undefined
      : new RegExp(
          `(?:^|[^\\p{L}\\p{N}_-])(?:${mountNames.map(escapeRegex).join("|")})(?:$|[^\\p{L}\\p{N}_-])`,
          "iu",
        );
  const protectedText = (text: string) =>
    protectedStorage.test(text) ||
    protectedInputPath.test(text) ||
    privateMount?.test(text) === true;

  const read = Effect.fn("SilanWorkGitDriver.readHistory")(function* (args: ReadonlyArray<string>) {
    const result = yield* driver.execute({
      cwd,
      args: ["--no-replace-objects", ...args],
      operation: "silan.merge.inspectHistory",
      maxOutputBytes: 16 * 1024 * 1024,
    });
    if (result.stdoutTruncated) return yield* incomplete(args[0] ?? "git");
    return result.stdout;
  });
  yield* read(["merge-base", "--is-ancestor", baseCommit, headCommit]);
  const commits = (yield* read([
    "rev-list",
    "--parents",
    "--max-count=513",
    `${baseCommit}..${headCommit}`,
  ]))
    .trim()
    .split("\n");
  if (commits.length > 512) return yield* incomplete("rev-list");
  for (const entry of commits) {
    const [commit, ...parents] = entry.split(" ");
    if (
      !commit ||
      !shaPattern.test(commit) ||
      parents.length === 0 ||
      parents.some((parent) => !shaPattern.test(parent))
    )
      return yield* incomplete("rev-list");

    const message = yield* read(["show", "-s", "--encoding=UTF-8", "--format=%B", commit]);
    for (const [index, line] of message.split("\n").entries()) {
      if (protectedText(line)) return { violation: `${commit} commit message line ${index + 1}` };
    }

    for (const parent of parents) {
      // Disabling renames scans both paths before any presentation exclusions.
      const raw = yield* read([
        "diff-tree",
        "-r",
        "--raw",
        "-z",
        "--no-abbrev",
        "--no-renames",
        parent,
        commit,
        "--",
      ]);
      const fields = raw.split("\0");
      if (fields.pop() !== "" || fields.length % 2 !== 0) return yield* incomplete("diff-tree");
      for (let index = 0; index < fields.length; index += 2) {
        const meta = fields[index]?.match(/^:\d{6} (\d{6}) [a-f0-9]{40} ([a-f0-9]{40}) [AMDT]$/u);
        const file = fields[index + 1];
        if (!meta || !file) return yield* incomplete("diff-tree");
        if (protectedText(file)) return { violation: `${commit} protected path ${file}` };
        const [, mode, object] = meta;
        if (mode === "160000") return { violation: `${commit} gitlink ${file}` };
        if (mode === "120000" && object !== undefined) {
          const target = yield* read(["cat-file", "blob", object]);
          const resolved = NodePath.posix.normalize(
            NodePath.posix.join(NodePath.posix.dirname(file), target),
          );
          if (
            target.includes("\\") ||
            target.includes("\0") ||
            /^[a-z]:/iu.test(target) ||
            NodePath.posix.isAbsolute(target) ||
            resolved === ".." ||
            resolved.startsWith("../") ||
            protectedText(target) ||
            protectedText(resolved)
          ) {
            return { violation: `${commit} external symlink ${file}` };
          }
        }
      }
      const patch = yield* read([
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--no-renames",
        "--text",
        "--unified=0",
        "--output-indicator-new=+",
        parent,
        commit,
        "--",
      ]);
      let file = "";
      let lineNumber = 0;
      let remaining = 0;
      for (const line of patch.split("\n")) {
        if (remaining === 0 && line.startsWith("+++ ")) {
          file = line.slice(4);
          continue;
        }
        const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/u);
        if (hunk) {
          lineNumber = Number(hunk[1]);
          remaining = hunk[2] === undefined ? 1 : Number(hunk[2]);
        } else if (remaining > 0 && line.startsWith("+")) {
          if (protectedText(line.slice(1))) return { violation: `${commit} ${file}:${lineNumber}` };
          lineNumber += 1;
          remaining -= 1;
        }
      }
      if (remaining !== 0) return yield* incomplete("diff");
    }
  }
  return {};
});
