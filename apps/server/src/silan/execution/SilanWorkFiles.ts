// @effect-diagnostics nodeBuiltinImport:off - Bounded directory iteration and no-follow reads need Node file handles.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { SilanWorkError, type SilanWorkResult } from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";

const maxFiles = 64;
const maxEntries = 512;
const maxDepth = 8;
const maxHashBytes = 64 * 1024 * 1024;

export const collectWorkFiles = Effect.fn("SilanDelegationService.collectWorkFiles")(
  (root: string, pinnedInputs?: ReadonlySet<string>) =>
    Effect.tryPromise({
      try: async (signal) => {
        const files: Array<SilanWorkResult["files"][number]> = [];
        let entries = 0;
        let hashBytes = 0;
        let filesTruncated = false;

        async function visit(directory: string, relative: string, depth: number) {
          if ((await NodeFSP.realpath(directory)) !== directory) {
            filesTruncated = true;
            return;
          }
          const dir = await NodeFSP.opendir(directory);
          for await (const entry of dir) {
            signal.throwIfAborted();
            if (++entries > maxEntries || files.length >= maxFiles) {
              filesTruncated = true;
              return;
            }
            if (entry.name === ".git" || pinnedInputs?.has(relative + entry.name)) continue;
            const path = relative + entry.name;
            const fullPath = NodePath.join(directory, entry.name);
            if (entry.isDirectory()) {
              if (depth < maxDepth) await visit(fullPath, path + "/", depth + 1);
              else filesTruncated = true;
            } else if (entry.isFile()) {
              const handle = await NodeFSP.open(
                fullPath,
                NodeFS.constants.O_RDONLY |
                  NodeFS.constants.O_NOFOLLOW |
                  NodeFS.constants.O_NONBLOCK,
              );
              try {
                const stat = await handle.stat();
                if (!stat.isFile() || stat.size > maxHashBytes - hashBytes) {
                  filesTruncated = true;
                  continue;
                }
                const hash = NodeCrypto.createHash("sha256");
                let sizeBytes = 0;
                if (stat.size > 0) {
                  for await (const chunk of handle.createReadStream({
                    autoClose: false,
                    end: stat.size - 1,
                    signal,
                  })) {
                    hash.update(chunk);
                    sizeBytes += chunk.length;
                  }
                }
                hashBytes += sizeBytes;
                const after = await handle.stat();
                if (
                  sizeBytes !== stat.size ||
                  after.size !== stat.size ||
                  after.mtimeMs !== stat.mtimeMs
                ) {
                  filesTruncated = true;
                  continue;
                }
                files.push({ path, sizeBytes, sha256: hash.digest("hex") });
              } finally {
                await handle.close();
              }
            }
          }
        }

        await visit(root, "", 0);
        return { files: files.toSorted((a, b) => a.path.localeCompare(b.path)), filesTruncated };
      },
      catch: () => new SilanWorkError({ reason: "failed" }),
    }),
);

export const collectChangedWorkFiles = Effect.fn("SilanWorkFiles.collectChangedWorkFiles")(
  (root: string, candidatePaths: ReadonlyArray<string>, ignoredPrefixes?: ReadonlyArray<string>) =>
    Effect.tryPromise({
      try: async (signal) => {
        const canonicalRoot = await NodeFSP.realpath(root);
        if (canonicalRoot !== root) return { files: [], filesTruncated: true };
        const uniquePaths = Array.from(
          new Set(
            candidatePaths
              .map(canonicalWorkPath)
              .filter((entry): entry is string => entry !== undefined)
              .filter(
                (entry) =>
                  !(ignoredPrefixes ?? []).some(
                    (prefix) => entry === prefix || entry.startsWith(prefix + "/"),
                  ),
              ),
          ),
        ).toSorted((a, b) => a.localeCompare(b));

        const files: Array<SilanWorkResult["files"][number]> = [];
        let hashBytes = 0;
        let filesTruncated = uniquePaths.length > maxFiles;

        for (const relativePath of uniquePaths.slice(0, maxFiles)) {
          signal.throwIfAborted();
          const fullPath = NodePath.join(root, relativePath);
          let lstat: NodeFS.Stats;
          try {
            lstat = await NodeFSP.lstat(fullPath);
          } catch {
            // Deleted files are omitted from output file evidence.
            continue;
          }
          if (!lstat.isFile()) {
            if (lstat.isSymbolicLink()) filesTruncated = true;
            continue;
          }
          if ((await NodeFSP.realpath(fullPath)) !== fullPath) {
            filesTruncated = true;
            continue;
          }
          const handle = await NodeFSP.open(
            fullPath,
            NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
          );
          try {
            const stat = await handle.stat();
            if (!stat.isFile() || stat.size > maxHashBytes - hashBytes) {
              filesTruncated = true;
              continue;
            }
            const hash = NodeCrypto.createHash("sha256");
            let sizeBytes = 0;
            if (stat.size > 0) {
              for await (const chunk of handle.createReadStream({
                autoClose: false,
                end: stat.size - 1,
                signal,
              })) {
                hash.update(chunk);
                sizeBytes += chunk.length;
              }
            }
            hashBytes += sizeBytes;
            const after = await handle.stat();
            if (
              sizeBytes !== stat.size ||
              after.size !== stat.size ||
              after.mtimeMs !== stat.mtimeMs
            ) {
              filesTruncated = true;
              continue;
            }
            files.push({ path: relativePath, sizeBytes, sha256: hash.digest("hex") });
          } finally {
            await handle.close();
          }
        }
        return { files, filesTruncated };
      },
      catch: () => new SilanWorkError({ reason: "failed" }),
    }),
);

export function canonicalWorkPath(path: string) {
  const parts = path.split("/");
  if (
    path.startsWith("/") ||
    /[\\:\u0000-\u001f\u007f]/u.test(path) ||
    parts.some((part) => part === ".." || part.toLowerCase() === ".git")
  )
    return undefined;
  return parts.filter((part) => part !== "" && part !== ".").join("/") || undefined;
}

const verificationMaxBytes = 256 * 1024;

export const readBoundedWorkFile = Effect.fn("SilanWorkFiles.readBounded")(function* (
  root: string,
  path: string,
  maxBytes: number,
  expectedSize?: number,
) {
  return yield* Effect.tryPromise({
    try: async (signal) => {
      const candidate = NodePath.join(root, path);
      if ((await NodeFSP.realpath(candidate)) !== candidate) return;
      const before = await NodeFSP.lstat(candidate);
      if (
        !before.isFile() ||
        before.nlink !== 1 ||
        before.size > maxBytes ||
        (expectedSize !== undefined && before.size !== expectedSize)
      )
        return;
      const handle = await NodeFSP.open(
        candidate,
        NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
      );
      try {
        const stat = await handle.stat();
        if (
          !stat.isFile() ||
          stat.dev !== before.dev ||
          stat.ino !== before.ino ||
          stat.nlink !== 1 ||
          stat.size !== before.size
        )
          return;
        const content = Buffer.alloc(stat.size + 1);
        let offset = 0;
        while (offset < content.length) {
          signal.throwIfAborted();
          const { bytesRead } = await handle.read(content, offset, content.length - offset, offset);
          if (bytesRead === 0) break;
          offset += bytesRead;
        }
        if (offset !== stat.size || (await NodeFSP.realpath(candidate)) !== candidate) return;
        const after = await NodeFSP.lstat(candidate);
        if (
          after.dev !== stat.dev ||
          after.ino !== stat.ino ||
          after.nlink !== 1 ||
          after.size !== stat.size ||
          after.mtimeMs !== stat.mtimeMs ||
          after.ctimeMs !== stat.ctimeMs
        )
          return;
        return content.subarray(0, offset);
      } finally {
        await handle.close();
      }
    },
    catch: () => new SilanWorkError({ reason: "resultChanged" }),
  });
});

export const readRecordedWorkFile = Effect.fn("SilanWorkFiles.readRecordedWorkFile")(function* (
  root: string,
  files: SilanWorkResult["files"],
  requestedPath: string,
) {
  const path = canonicalWorkPath(requestedPath);
  if (!path) return yield* new SilanWorkError({ reason: "invalidScope" });
  const recorded = files.find((file) => file.path === path);
  if (!recorded) return yield* new SilanWorkError({ reason: "fileNotRecorded" });
  if (recorded.sizeBytes > verificationMaxBytes)
    return yield* new SilanWorkError({ reason: "fileTooLarge" });

  const bytes = yield* readBoundedWorkFile(root, path, verificationMaxBytes, recorded.sizeBytes);
  if (!bytes || NodeCrypto.createHash("sha256").update(bytes).digest("hex") !== recorded.sha256)
    return yield* new SilanWorkError({ reason: "resultChanged" });
  return { recorded, bytes };
});
