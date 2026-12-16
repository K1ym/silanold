// @effect-diagnostics nodeBuiltinImport:off - no-follow reads and bounded
// directory listing for mounted-folder inspection need Node file handles.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { SILAN_MATERIAL_MAX_BYTES } from "@t3tools/contracts/silan/protocol";
import { isNetworkPath } from "@t3tools/shared/path";

import type { ServerConfig } from "../../ports/HostPort.ts";
import { canonicalWorkPath } from "../../execution/SilanWorkFiles.ts";

const protectedSegment =
  /^(?:\.env(?:\.|$)|\.t3code$|\.git$|\.ssh$|\.gnupg$|\.aws$|\.azure$|\.kube$|\.codex$|\.claude$|\.config$|\.docker$|\.npmrc$|\.netrc$|_netrc$|\.git-credentials$)|\.(?:pem|key|p12|pfx)$/i;

export function withinRoot(path: string, root: string) {
  const relative = NodePath.relative(root, path);
  return (
    relative !== ".." && !relative.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(relative)
  );
}

type ProtectedFsConfig =
  | Pick<ServerConfig.ServerConfig["Service"], "stateDir" | "secretsDir" | "providerStatusCacheDir">
  | undefined;

const deniedFsRoots = (config: ProtectedFsConfig) => [
  config?.stateDir,
  config?.secretsDir,
  config?.providerStatusCacheDir,
  "/dev",
  "/proc",
  "/sys",
  "/etc",
  "/run",
  "/var/run",
  "/private/etc",
  "/private/var/run",
];

export const isProtectedFsPath = (path: string, config: ProtectedFsConfig) =>
  path.split(/[/\\]/u).some((segment) => protectedSegment.test(segment)) ||
  /(?:^|[/\\])\.t3[/\\](?!(?:projects|worktrees)[/\\])/i.test(path) ||
  deniedFsRoots(config).some((root) => root !== undefined && withinRoot(path, root));

export type MountedInspection =
  | { readonly status: "denied" | "notFound" | "tooLarge" }
  | {
      readonly status: "directory";
      readonly entries: ReadonlyArray<{
        name: string;
        kind: "file" | "directory" | "other";
        sizeBytes: number;
      }>;
      readonly truncated: boolean;
    }
  | {
      readonly status: "file";
      readonly sizeBytes: number;
      readonly text: string;
      readonly nextOffset?: number | undefined;
    };

const MOUNT_LIST_MAX_ENTRIES = 128;

// Read-only peek inside a mounted folder: same no-follow + protected-path +
// mount-root confinement as snapshotWorkspaceFile, paged like inspectMaterial.
export const inspectMountedPath = (
  mountRoot: string,
  relPath: string | undefined,
  offset: number,
  limit: number,
  config: ProtectedFsConfig,
): Promise<MountedInspection> =>
  (async (): Promise<MountedInspection> => {
    const denied: MountedInspection = { status: "denied" };
    const root = await NodeFSP.realpath(mountRoot);
    const rel = relPath === undefined || relPath.trim() === "" ? "" : canonicalWorkPath(relPath);
    if (rel === undefined || isProtectedFsPath(root, config)) return denied;
    const candidate = rel === "" ? root : NodePath.join(root, rel);
    if (isProtectedFsPath(candidate, config)) return denied;
    let before: NodeFS.Stats;
    try {
      before = await NodeFSP.lstat(candidate);
    } catch {
      return { status: "notFound" };
    }
    const resolved = await NodeFSP.realpath(candidate);
    if (
      !withinRoot(resolved, root) ||
      resolved !== candidate ||
      isProtectedFsPath(resolved, config) ||
      isNetworkPath(resolved)
    )
      return denied;
    if (before.isDirectory()) {
      const dir = await NodeFSP.opendir(candidate);
      const entries: Array<{
        name: string;
        kind: "file" | "directory" | "other";
        sizeBytes: number;
      }> = [];
      let truncated = false;
      try {
        for await (const entry of dir) {
          if (entry.name.startsWith(".") || protectedSegment.test(entry.name)) continue;
          if (entries.length >= MOUNT_LIST_MAX_ENTRIES) {
            truncated = true;
            break;
          }
          const stat = await NodeFSP.lstat(NodePath.join(candidate, entry.name)).catch(
            () => undefined,
          );
          entries.push({
            name: entry.name,
            kind: entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other",
            sizeBytes: stat?.isFile() ? stat.size : 0,
          });
        }
      } finally {
        await dir.close().catch(() => undefined);
      }
      entries.sort((a, b) =>
        a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "directory" ? -1 : 1,
      );
      return { status: "directory", entries, truncated };
    }
    if (!before.isFile() || before.size > SILAN_MATERIAL_MAX_BYTES) return { status: "tooLarge" };
    const handle = await NodeFSP.open(
      candidate,
      NodeFS.constants.O_RDONLY |
        (NodeFS.constants.O_NONBLOCK ?? 0) |
        (NodeFS.constants.O_NOFOLLOW ?? 0),
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino) return denied;
      if (offset >= stat.size) return { status: "file", sizeBytes: stat.size, text: "" };
      const length = Math.min(limit + 1, stat.size - offset);
      const buffer = Buffer.alloc(length);
      let read = 0;
      while (read < length) {
        const { bytesRead } = await handle.read(buffer, read, length - read, offset + read);
        if (bytesRead === 0) break;
        read += bytesRead;
      }
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        buffer.subarray(0, Math.min(read, limit)),
      );
      const nextOffset = read > limit ? offset + limit : undefined;
      return {
        status: "file",
        sizeBytes: stat.size,
        text,
        ...(nextOffset === undefined ? {} : { nextOffset }),
      };
    } finally {
      await handle.close();
    }
  })().catch((): MountedInspection => ({ status: "denied" }));
