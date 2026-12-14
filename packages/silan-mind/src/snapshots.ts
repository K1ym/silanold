// @effect-diagnostics nodeBuiltinImport:off -- Synchronous local snapshot file operations.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { sha256Hex, type MindSqliteHandle } from "./database.ts";
import { SilanMindNotFoundError, SilanMindPathError } from "./errors.ts";
import type {
  FileSnapshotUndoResult,
  FileSnapshotWriteResult,
  SnapshotAndWriteFileInput,
  UndoFileSnapshotInput,
} from "./schema.ts";

interface FileSnapshotRow {
  readonly snapshot_id: string;
  readonly root_id: string;
  readonly rel_path: string;
  readonly seq: number;
  readonly existed_before: number;
  readonly prev_bytes: Uint8Array | null;
  readonly prev_sha256: string | null;
  readonly written_bytes: Uint8Array;
  readonly written_sha256: string;
  readonly restored_at: number | null;
  readonly created_at: number;
}

const buildConflictRelPath = (relPath: string, conflictId: string): string => {
  const ext = NodePath.posix.extname(relPath);
  const stem = ext.length > 0 ? relPath.slice(0, -ext.length) : relPath;
  const tag = conflictId.replace(/[^a-zA-Z0-9]/gu, "").slice(-8);
  return `${stem}.silan-conflict-${tag}${ext}`;
};

const writeBytesAtomically = (
  handle: MindSqliteHandle,
  rootId: string,
  relPath: string,
  absPath: string,
  bytes: Uint8Array,
): void => {
  try {
    NodeFS.mkdirSync(NodePath.dirname(absPath), { recursive: true });
    const tmpPath = `${absPath}.${handle.nextId("tmp")}`;
    NodeFS.writeFileSync(tmpPath, bytes);
    NodeFS.renameSync(tmpPath, absPath);
  } catch (cause) {
    throw new SilanMindPathError({ rootId, relPath, reason: "io_failed", cause });
  }
};

const readDiskState = (
  rootId: string,
  relPath: string,
  absPath: string,
): { readonly existed: boolean; readonly bytes: Buffer | null; readonly sha256: string | null } => {
  try {
    if (!NodeFS.existsSync(absPath)) {
      return { existed: false, bytes: null, sha256: null };
    }
    const bytes = NodeFS.readFileSync(absPath);
    return { existed: true, bytes, sha256: sha256Hex(bytes) };
  } catch (cause) {
    throw new SilanMindPathError({ rootId, relPath, reason: "io_failed", cause });
  }
};

export const snapshotAndWriteFile = (
  handle: MindSqliteHandle,
  input: SnapshotAndWriteFileInput,
): FileSnapshotWriteResult => {
  const resolved = handle.resolveFilePath(input.rootId, input.relPath);
  const nextBytes =
    typeof input.content === "string"
      ? Buffer.from(input.content, "utf8")
      : Buffer.from(input.content);
  const proposedSha256 = sha256Hex(nextBytes);
  const disk = readDiskState(input.rootId, resolved.relPath, resolved.absPath);

  return handle.inTransaction("snapshotAndWriteFile", () => {
    const latestActive = handle.queryGet<{ readonly written_sha256: string }>(
      `SELECT written_sha256 FROM file_snapshots
       WHERE root_id = ? AND rel_path = ? AND restored_at IS NULL
       ORDER BY seq DESC LIMIT 1`,
      input.rootId,
      resolved.relPath,
    );

    const checkExternal =
      input.expectedSha256 !== undefined ||
      (input.allowExternalOverwrite !== true && latestActive !== undefined);
    const expectedSha =
      input.expectedSha256 !== undefined
        ? input.expectedSha256
        : (latestActive?.written_sha256 ?? null);

    if (checkExternal && disk.sha256 !== expectedSha) {
      const conflictId = handle.nextId("cfl");
      const conflictRelPath = buildConflictRelPath(resolved.relPath, conflictId);
      const conflictTarget = handle.resolveFilePath(input.rootId, conflictRelPath);
      writeBytesAtomically(
        handle,
        input.rootId,
        conflictRelPath,
        conflictTarget.absPath,
        nextBytes,
      );

      handle.execute(
        `INSERT INTO file_conflict_drafts
          (conflict_id, root_id, rel_path, conflict_rel_path, expected_sha256, actual_disk_sha256, proposed_sha256, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        conflictId,
        input.rootId,
        resolved.relPath,
        conflictRelPath,
        expectedSha,
        disk.sha256,
        proposedSha256,
        input.atMs,
      );

      const payload = {
        status: "conflict_draft" as const,
        conflictId,
        rootId: input.rootId,
        relPath: resolved.relPath,
        conflictRelPath,
        expectedSha256: expectedSha,
        actualDiskSha256: disk.sha256,
        proposedSha256,
      };
      handle.appendOpLog("file_conflict_draft", conflictId, payload, input.atMs);
      return payload;
    }

    const seqRow = handle.queryGet<{ readonly maxSeq: number }>(
      "SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM file_snapshots WHERE root_id = ? AND rel_path = ?",
      input.rootId,
      resolved.relPath,
    );
    const nextSeq = (seqRow?.maxSeq ?? 0) + 1;
    const snapshotId = input.snapshotId ?? handle.nextId("snap");

    writeBytesAtomically(handle, input.rootId, resolved.relPath, resolved.absPath, nextBytes);

    handle.execute(
      `INSERT INTO file_snapshots (
        snapshot_id, root_id, rel_path, seq, existed_before,
        prev_bytes, prev_sha256, written_bytes, written_sha256, restored_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      snapshotId,
      input.rootId,
      resolved.relPath,
      nextSeq,
      disk.existed ? 1 : 0,
      disk.bytes,
      disk.sha256,
      nextBytes,
      proposedSha256,
      input.atMs,
    );

    const result = {
      status: "written" as const,
      snapshotId,
      seq: nextSeq,
      rootId: input.rootId,
      relPath: resolved.relPath,
      existedBefore: disk.existed,
      prevSha256: disk.sha256,
      writtenSha256: proposedSha256,
    };
    handle.appendOpLog("file_snapshot", snapshotId, result, input.atMs);
    return result;
  });
};

export const undoFileSnapshot = (
  handle: MindSqliteHandle,
  input: UndoFileSnapshotInput,
): FileSnapshotUndoResult => {
  const resolved = handle.resolveFilePath(input.rootId, input.relPath);
  const disk = readDiskState(input.rootId, resolved.relPath, resolved.absPath);

  return handle.inTransaction("undoFileSnapshot", () => {
    const snap = handle.queryGet<FileSnapshotRow>(
      `SELECT * FROM file_snapshots
       WHERE root_id = ? AND rel_path = ? AND restored_at IS NULL
       ORDER BY seq DESC LIMIT 1`,
      input.rootId,
      resolved.relPath,
    );

    if (snap === undefined) {
      throw new SilanMindNotFoundError({
        entityKind: "file_snapshot",
        entityId: `${input.rootId}:${resolved.relPath}`,
      });
    }

    if (disk.sha256 !== snap.written_sha256) {
      const conflictId = handle.nextId("cfl");
      const conflictRelPath = buildConflictRelPath(resolved.relPath, conflictId);
      const conflictTarget = handle.resolveFilePath(input.rootId, conflictRelPath);
      const fallbackBytes = snap.prev_bytes ?? new Uint8Array(0);
      const proposedSha256 = sha256Hex(fallbackBytes);
      writeBytesAtomically(
        handle,
        input.rootId,
        conflictRelPath,
        conflictTarget.absPath,
        fallbackBytes,
      );

      handle.execute(
        `INSERT INTO file_conflict_drafts
          (conflict_id, root_id, rel_path, conflict_rel_path, expected_sha256, actual_disk_sha256, proposed_sha256, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        conflictId,
        input.rootId,
        resolved.relPath,
        conflictRelPath,
        snap.written_sha256,
        disk.sha256,
        proposedSha256,
        input.atMs,
      );

      const conflict = {
        status: "conflict_draft" as const,
        conflictId,
        rootId: input.rootId,
        relPath: resolved.relPath,
        conflictRelPath,
        expectedSha256: snap.written_sha256,
        actualDiskSha256: disk.sha256,
        proposedSha256,
      };
      handle.appendOpLog("file_undo_conflict_draft", conflictId, conflict, input.atMs);
      return conflict;
    }

    if (snap.existed_before === 1 && snap.prev_bytes !== null) {
      writeBytesAtomically(
        handle,
        input.rootId,
        resolved.relPath,
        resolved.absPath,
        Buffer.from(snap.prev_bytes),
      );
    } else {
      try {
        NodeFS.rmSync(resolved.absPath, { force: true });
      } catch (cause) {
        throw new SilanMindPathError({
          rootId: input.rootId,
          relPath: resolved.relPath,
          reason: "io_failed",
          cause,
        });
      }
    }

    handle.execute(
      "UPDATE file_snapshots SET restored_at = ? WHERE snapshot_id = ?",
      input.atMs,
      snap.snapshot_id,
    );

    const remainingRow = handle.queryGet<{ readonly cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM file_snapshots
       WHERE root_id = ? AND rel_path = ? AND restored_at IS NULL`,
      input.rootId,
      resolved.relPath,
    );

    const restored = {
      status: "restored" as const,
      snapshotId: snap.snapshot_id,
      seq: snap.seq,
      rootId: input.rootId,
      relPath: resolved.relPath,
      existedBefore: snap.existed_before === 1,
      restoredSha256: snap.prev_sha256,
      remainingSnapshots: remainingRow?.cnt ?? 0,
    };
    handle.appendOpLog("file_snapshot_restored", snap.snapshot_id, restored, input.atMs);
    return restored;
  });
};
