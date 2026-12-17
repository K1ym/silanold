// @effect-diagnostics nodeBuiltinImport:off - atomic tmp+rename writes, no-follow
// hashing, and bounded conflict drafts need Node file handles.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { SilanWorkError } from "@t3tools/contracts/silan/work";
import type {
  SilanFileSnapshotSummary,
  SilanWorkFileRestoreOutcome,
} from "@t3tools/contracts/silan/work";
import type { SilanSpaceId, SilanSpaceMountId } from "@t3tools/contracts/silan/domain";
import type { SilanWorkId } from "@t3tools/contracts/silan/delegation";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import type { SilanOwner } from "../foundation/SilanStore.ts";
import { canonicalWorkPath } from "./SilanWorkFiles.ts";

// `before_bytes` is stored only up to this cap; larger files still record
// `before_sha256` for conflict detection but are skipped on restore.
const SILAN_FILE_SNAPSHOT_MAX_BYTES = 1024 * 1024;
const DRAFT_SUFFIX_RE = /\.silan-(?:conflict|restored)-[a-z0-9]{8}(?:\.|$)/i;

const invalidScope = () => Effect.fail(new SilanWorkError({ reason: "invalidScope" }));

const safeRelPath = (relPath: string): string | undefined => {
  const canonical = canonicalWorkPath(relPath);
  return canonical === undefined || DRAFT_SUFFIX_RE.test(canonical) ? undefined : canonical;
};

interface DiskFile {
  readonly existed: boolean;
  readonly sha256: string | null;
  readonly sizeBytes: number;
  /** Captured only when `sizeBytes <= SILAN_FILE_SNAPSHOT_MAX_BYTES`. */
  readonly bytes?: Uint8Array | undefined;
}

// Hash the exact on-disk state without following a final-component symlink.
// Returns `{existed: false}` when the path is absent; treats anything that is
// not a regular file as absent-but-blocked via `sha256: null` + existed true.
const inspectDiskFile = async (candidate: string, captureBytes: boolean): Promise<DiskFile> => {
  let before: NodeFS.Stats;
  try {
    before = await NodeFSP.lstat(candidate);
  } catch {
    return { existed: false, sha256: null, sizeBytes: 0 };
  }
  if (!before.isFile()) return { existed: true, sha256: null, sizeBytes: 0 };
  if ((await NodeFSP.realpath(candidate)) !== candidate) {
    return { existed: true, sha256: null, sizeBytes: 0 };
  }
  const handle = await NodeFSP.open(
    candidate,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino) {
      return { existed: true, sha256: null, sizeBytes: 0 };
    }
    const capture = captureBytes && stat.size <= SILAN_FILE_SNAPSHOT_MAX_BYTES;
    const hash = NodeCrypto.createHash("sha256");
    let sizeBytes = 0;
    const chunks: Buffer[] = [];
    if (stat.size > 0) {
      for await (const chunk of handle.createReadStream({
        autoClose: false,
        end: stat.size - 1,
      })) {
        hash.update(chunk);
        if (capture) chunks.push(Buffer.from(chunk));
        sizeBytes += chunk.length;
      }
    }
    const after = await handle.stat();
    if (sizeBytes !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) {
      return { existed: true, sha256: null, sizeBytes: 0 };
    }
    return {
      existed: true,
      sha256: hash.digest("hex"),
      sizeBytes,
      ...(capture ? { bytes: Buffer.concat(chunks) } : {}),
    };
  } finally {
    await handle.close();
  }
};

const writeFileAtomic = async (absolutePath: string, bytes: Uint8Array) => {
  const directory = NodePath.dirname(absolutePath);
  await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
  const tmp = NodePath.join(directory, `.silan-tmp-${NodeCrypto.randomBytes(6).toString("hex")}`);
  await NodeFSP.writeFile(tmp, bytes, { flag: "wx", mode: 0o600 });
  try {
    await NodeFSP.rename(tmp, absolutePath);
  } catch (cause) {
    await NodeFSP.rm(tmp, { force: true }).catch(() => undefined);
    throw cause;
  }
};

const draftRelPathFor = (relPath: string, marker: "conflict" | "restored", shortId: string) => {
  const directory = NodePath.posix.dirname(relPath);
  const ext = NodePath.posix.extname(relPath);
  const stem = NodePath.posix.basename(relPath, ext);
  const name = `${stem}.silan-${marker}-${shortId}${ext}`;
  return directory === "." ? name : `${directory}/${name}`;
};

interface SnapshotRow {
  readonly snapshotId: string;
  readonly workId: string | null;
  readonly spaceId: string | null;
  readonly mountId: string | null;
  readonly rootLabel: string | null;
  readonly relPath: string;
  readonly revisionSeq: number;
  readonly beforeExisted: number;
  readonly beforeSha256: string | null;
  readonly beforeBytes: Uint8Array | null;
  readonly afterExisted: number;
  readonly afterSha256: string | null;
  readonly conflictDraftRelPath: string | null;
  readonly createdAt: string;
  readonly restoredAt: string | null;
  readonly rootDirectory: string | null;
}

// The snapshot row alone cannot relocate its file: the absolute root is kept
// per-work in `silan_work_delegations.directory` / `work_json.resource.directory`
// and passed in by callers, so the table stays machine-independent (D-11).
export interface SilanFileSnapshotRoot {
  readonly directory: string;
  readonly mountId?: SilanSpaceMountId | null | undefined;
  readonly spaceId?: SilanSpaceId | null | undefined;
  readonly rootLabel?: string | null | undefined;
}

export type SilanFileSnapshotWriteOutcome =
  | {
      readonly status: "written";
      readonly snapshotId: string;
      readonly relPath: string;
      readonly sha256: string;
      readonly revisionSeq: number;
    }
  | {
      readonly status: "conflictSavedToDraft";
      readonly conflictId: string;
      readonly relPath: string;
      readonly draftRelPath: string;
    };

export function makeSilanFileSnapshots({
  sql,
  random,
}: {
  readonly sql: SqlClient.SqlClient;
  readonly random: SecureRandom.SecureRandom["Service"];
}) {
  const withOwner = (owner: SilanOwner) => ({
    environmentId: owner.environmentId,
    ownerScope: owner.ownerScope,
  });

  const nextRevisionSeq = Effect.fn("SilanFileSnapshots.nextRevisionSeq")(function* (
    owner: SilanOwner,
    workId: SilanWorkId | null,
  ) {
    const [row] = yield* sql<{ readonly seq: number }>`
      SELECT COALESCE(MAX(revision_seq), 0) + 1 AS seq
      FROM silan_file_snapshots
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND work_id IS ${workId}
    `;
    return row?.seq ?? 1;
  });

  const latestActiveForPath = Effect.fn("SilanFileSnapshots.latestActiveForPath")(function* (
    owner: SilanOwner,
    root: SilanFileSnapshotRoot,
    relPath: string,
    workId: SilanWorkId | null = null,
  ) {
    const mountId = root.mountId ?? null;
    // Unmounted works (isolated worktrees / sandboxes) each own a separate
    // directory, so scope snapshot conflict checks to the same `work_id`.
    const rows = yield* sql<SnapshotRow>`
      SELECT snapshot_id AS snapshotId, work_id AS workId, space_id AS spaceId,
        mount_id AS mountId, root_label AS rootLabel, rel_path AS relPath,
        revision_seq AS revisionSeq, before_existed AS beforeExisted,
        before_sha256 AS beforeSha256, before_bytes AS beforeBytes,
        after_existed AS afterExisted, after_sha256 AS afterSha256,
        conflict_draft_rel_path AS conflictDraftRelPath,
        created_at AS createdAt, restored_at AS restoredAt
      FROM silan_file_snapshots
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND mount_id IS ${mountId}
        ${mountId === null ? sql`AND work_id IS ${workId}` : sql``}
        AND rel_path = ${relPath}
        AND restored_at IS NULL
      ORDER BY created_at DESC, revision_seq DESC, snapshot_id DESC
      LIMIT 1
    `;
    return rows[0];
  });

  const recordConflictDraft = Effect.fn("SilanFileSnapshots.recordConflictDraft")(function* (
    owner: SilanOwner,
    input: {
      readonly root: SilanFileSnapshotRoot;
      readonly workId: SilanWorkId | null;
      readonly relPath: string;
      readonly marker: "conflict" | "restored";
      readonly bytes: Uint8Array;
      readonly expectedSha256: string | null;
      readonly actualDiskSha256: string | null;
      readonly proposedSha256: string;
    },
  ) {
    const { environmentId, ownerScope } = withOwner(owner);
    const conflictId = (yield* random.uuidV4()).replaceAll("-", "");
    const draftRel = draftRelPathFor(input.relPath, input.marker, conflictId.slice(0, 8));
    const absolute = NodePath.join(input.root.directory, draftRel);
    yield* Effect.tryPromise({
      try: () => writeFileAtomic(absolute, input.bytes),
      catch: () => new SilanWorkError({ reason: "failed" }),
    });
    const at = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO silan_file_conflict_drafts (
        conflict_id, environment_id, owner_scope, work_id, mount_id, rel_path,
        conflict_rel_path, expected_sha256, actual_disk_sha256, proposed_sha256, created_at
      ) VALUES (
        ${conflictId}, ${environmentId}, ${ownerScope}, ${input.workId},
        ${input.root.mountId ?? null}, ${input.relPath}, ${draftRel},
        ${input.expectedSha256}, ${input.actualDiskSha256}, ${input.proposedSha256}, ${at}
      )
    `;
    return { conflictId, draftRelPath: draftRel, absolute };
  });

  // Snapshot-then-write: hash the current on-disk state, record it, then write
  // the proposed bytes atomically. A mismatch between the on-disk hash and the
  // expected (caller-pinned or latest-snapshot) state parks the proposed bytes
  // in a side draft instead of overwriting an external edit.
  const writeFile = Effect.fn("SilanFileSnapshots.writeFile")(function* (
    owner: SilanOwner,
    input: {
      readonly root: SilanFileSnapshotRoot;
      readonly workId?: SilanWorkId | undefined;
      readonly relPath: string;
      readonly bytes: Uint8Array;
      readonly expectedSha256?: string | undefined;
      readonly allowExternalOverwrite?: boolean | undefined;
    },
  ): Effect.fn.Return<SilanFileSnapshotWriteOutcome, SilanWorkError | SqlError.SqlError> {
    const relPath = safeRelPath(input.relPath);
    if (relPath === undefined || !NodePath.isAbsolute(input.root.directory))
      return yield* invalidScope();
    if (input.bytes.byteLength > SILAN_FILE_SNAPSHOT_MAX_BYTES)
      return yield* new SilanWorkError({ reason: "fileTooLarge" });

    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const { environmentId, ownerScope } = withOwner(owner);
        const absolute = NodePath.join(input.root.directory, relPath);
        if (
          NodePath.relative(input.root.directory, absolute).startsWith("..") ||
          NodePath.isAbsolute(NodePath.relative(input.root.directory, absolute))
        )
          return yield* invalidScope();
        const disk = yield* Effect.tryPromise({
          try: () => inspectDiskFile(absolute, true),
          catch: () => new SilanWorkError({ reason: "failed" }),
        });
        const proposedSha256 = NodeCrypto.createHash("sha256").update(input.bytes).digest("hex");
        const latestActive = yield* latestActiveForPath(
          owner,
          input.root,
          relPath,
          input.workId ?? null,
        );
        const expectedSha256 = input.expectedSha256 ?? latestActive?.afterSha256 ?? null;
        const allowExternalOverwrite = input.allowExternalOverwrite === true;
        if (!allowExternalOverwrite && expectedSha256 !== null && disk.sha256 !== expectedSha256) {
          const conflict = yield* recordConflictDraft(owner, {
            root: input.root,
            workId: input.workId ?? null,
            relPath,
            marker: "conflict",
            bytes: input.bytes,
            expectedSha256,
            actualDiskSha256: disk.sha256,
            proposedSha256,
          });
          return {
            status: "conflictSavedToDraft" as const,
            conflictId: conflict.conflictId,
            relPath,
            draftRelPath: conflict.draftRelPath,
          };
        }

        yield* Effect.tryPromise({
          try: () => writeFileAtomic(absolute, input.bytes),
          catch: () => new SilanWorkError({ reason: "failed" }),
        });
        const snapshotId = (yield* random.uuidV4()).replaceAll("-", "");
        const revisionSeq = yield* nextRevisionSeq(owner, input.workId ?? null);
        const at = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          INSERT INTO silan_file_snapshots (
            snapshot_id, environment_id, owner_scope, work_id, space_id, mount_id,
            root_label, rel_path, revision_seq, before_existed, before_sha256,
            before_bytes, after_existed, after_sha256, created_at
          ) VALUES (
            ${snapshotId}, ${environmentId}, ${ownerScope}, ${input.workId ?? null},
            ${input.root.spaceId ?? null}, ${input.root.mountId ?? null},
            ${input.root.rootLabel ?? null}, ${relPath}, ${revisionSeq},
            ${disk.existed ? 1 : 0}, ${disk.sha256},
            ${disk.bytes !== undefined ? disk.bytes : null},
            1, ${proposedSha256}, ${at}
          )
        `;
        return {
          status: "written" as const,
          snapshotId,
          relPath,
          sha256: proposedSha256,
          revisionSeq,
        };
      }),
    );
  });

  const restoreRows = Effect.fn("SilanFileSnapshots.restoreRows")(function* (
    owner: SilanOwner,
    rows: ReadonlyArray<SnapshotRow & { readonly rootDirectory: string }>,
  ): Effect.fn.Return<SilanWorkFileRestoreOutcome[], SilanWorkError | SqlError.SqlError> {
    const outcomes: SilanWorkFileRestoreOutcome[] = [];
    for (const row of rows) {
      const absolute = NodePath.join(row.rootDirectory, row.relPath);
      const disk = yield* Effect.tryPromise({
        try: () => inspectDiskFile(absolute, false),
        catch: () => new SilanWorkError({ reason: "failed" }),
      });
      const proposedSha256 =
        row.beforeSha256 ??
        (row.beforeBytes
          ? NodeCrypto.createHash("sha256").update(row.beforeBytes).digest("hex")
          : null);
      // Zero-overwrite protection: anything but the exact bytes this Work
      // wrote means an external actor changed the file — save the restored
      // snapshot as a side draft instead of clobbering their edit.
      if (disk.sha256 !== row.afterSha256) {
        const draft = yield* recordConflictDraft(owner, {
          root: {
            directory: row.rootDirectory,
            mountId: (row.mountId as SilanSpaceMountId | null) ?? null,
            spaceId: (row.spaceId as SilanSpaceId | null) ?? null,
            ...(row.rootLabel === null ? {} : { rootLabel: row.rootLabel }),
          },
          workId: (row.workId as SilanWorkId | null) ?? null,
          relPath: row.relPath,
          marker: "restored",
          bytes:
            row.beforeBytes ??
            new TextEncoder().encode(
              `Silan could not fully restore ${row.relPath}: the recorded snapshot has no stored bytes.\n`,
            ),
          expectedSha256: row.afterSha256,
          actualDiskSha256: disk.sha256,
          proposedSha256: proposedSha256 ?? "",
        });
        yield* sql`
          UPDATE silan_file_snapshots SET conflict_draft_rel_path = ${draft.draftRelPath}
          WHERE snapshot_id = ${row.snapshotId}
        `;
        outcomes.push({
          status: "conflictSavedToDraft",
          snapshotId: row.snapshotId,
          relPath: row.relPath,
          draftRelPath: draft.draftRelPath,
        });
        continue;
      }
      if (row.beforeExisted === 0) {
        yield* Effect.tryPromise({
          try: () => NodeFSP.rm(absolute, { force: true }),
          catch: () => new SilanWorkError({ reason: "failed" }),
        });
        outcomes.push({
          status: "restored",
          snapshotId: row.snapshotId,
          relPath: row.relPath,
          restoredSha256: null,
        });
      } else {
        if (row.beforeBytes === null) {
          outcomes.push({
            status: "skipped",
            relPath: row.relPath,
            reason: "snapshotTooLarge",
          });
          continue;
        }
        yield* Effect.tryPromise({
          try: () => writeFileAtomic(absolute, row.beforeBytes!),
          catch: () => new SilanWorkError({ reason: "failed" }),
        });
        outcomes.push({
          status: "restored",
          snapshotId: row.snapshotId,
          relPath: row.relPath,
          restoredSha256: row.beforeSha256,
        });
      }
      const at = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        UPDATE silan_file_snapshots SET restored_at = ${at}
        WHERE snapshot_id = ${row.snapshotId}
      `;
    }
    return outcomes;
  });

  // Sequential one-call undo for a Work: newest revision first, so repeated
  // writes to the same path roll back step-by-step with byte-exact fidelity.
  const undoWorkFiles = Effect.fn("SilanFileSnapshots.undoWorkFiles")(function* (
    owner: SilanOwner,
    input: {
      readonly workId: SilanWorkId;
      readonly rootDirectory: string;
      readonly snapshotId?: string | undefined;
    },
  ): Effect.fn.Return<SilanWorkFileRestoreOutcome[], SilanWorkError | SqlError.SqlError> {
    if (!NodePath.isAbsolute(input.rootDirectory)) return yield* invalidScope();
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const rows = yield* sql<SnapshotRow>`
          SELECT snapshot_id AS snapshotId, work_id AS workId, space_id AS spaceId,
            mount_id AS mountId, root_label AS rootLabel, rel_path AS relPath,
            revision_seq AS revisionSeq, before_existed AS beforeExisted,
            before_sha256 AS beforeSha256, before_bytes AS beforeBytes,
            after_existed AS afterExisted, after_sha256 AS afterSha256,
            conflict_draft_rel_path AS conflictDraftRelPath,
            created_at AS createdAt, restored_at AS restoredAt
          FROM silan_file_snapshots
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND work_id = ${input.workId}
            AND restored_at IS NULL
          ORDER BY revision_seq DESC, created_at DESC
        `;
        const targets =
          input.snapshotId === undefined
            ? rows
            : rows.filter((row) => row.snapshotId === input.snapshotId);
        if (input.snapshotId !== undefined && targets.length === 0) {
          const [known] = yield* sql<{ readonly relPath: string }>`
            SELECT rel_path AS relPath FROM silan_file_snapshots
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND work_id = ${input.workId} AND snapshot_id = ${input.snapshotId}
          `;
          return [
            {
              status: "skipped" as const,
              reason: known === undefined ? ("notFound" as const) : ("alreadyRestored" as const),
              ...(known === undefined ? {} : { relPath: known.relPath }),
            },
          ];
        }
        if (targets.length === 0) {
          return [{ status: "skipped" as const, reason: "noSnapshots" as const }];
        }
        return yield* restoreRows(
          owner,
          targets.map((row) => ({ ...row, rootDirectory: input.rootDirectory })),
        );
      }),
    );
  });

  const listWorkSnapshots = Effect.fn("SilanFileSnapshots.listWorkSnapshots")(function* (
    owner: SilanOwner,
    workId: SilanWorkId,
  ): Effect.fn.Return<SilanFileSnapshotSummary[], SqlError.SqlError> {
    const rows = yield* sql<SnapshotRow>`
      SELECT snapshot_id AS snapshotId, work_id AS workId, space_id AS spaceId,
        mount_id AS mountId, root_label AS rootLabel, rel_path AS relPath,
        revision_seq AS revisionSeq, before_existed AS beforeExisted,
        before_sha256 AS beforeSha256,
        after_existed AS afterExisted, after_sha256 AS afterSha256,
        conflict_draft_rel_path AS conflictDraftRelPath,
        created_at AS createdAt, restored_at AS restoredAt
      FROM silan_file_snapshots
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND work_id = ${workId}
      ORDER BY revision_seq DESC, created_at DESC
    `;
    return rows.map((row) => ({
      snapshotId: row.snapshotId,
      workId: (row.workId as SilanWorkId | null) ?? null,
      spaceId: (row.spaceId as SilanSpaceId | null) ?? null,
      mountId: (row.mountId as SilanSpaceMountId | null) ?? null,
      rootLabel: row.rootLabel,
      relPath: row.relPath,
      revisionSeq: row.revisionSeq,
      beforeExisted: row.beforeExisted === 1,
      beforeSha256: row.beforeSha256,
      afterSha256: row.afterSha256,
      conflictDraftRelPath: row.conflictDraftRelPath,
      createdAt: row.createdAt,
      restoredAt: row.restoredAt,
    }));
  });

  return { writeFile, undoWorkFiles, listWorkSnapshots };
}
