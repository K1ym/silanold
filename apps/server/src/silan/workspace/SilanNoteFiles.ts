// @effect-diagnostics nodeBuiltinImport:off -- path joins and streaming hashes are filesystem boundaries missing from Effect's API.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import { isWellFormedUnicode, type SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import {
  MAX_SILAN_NOTE_FILE_BYTES,
  type SilanNoteFile,
  SilanNoteFileError,
  SilanNoteFileId,
  type SilanNoteFileUploadResult,
  silanNoteFileIdFromPath,
  silanNoteFilePath,
} from "@t3tools/contracts/silan/notes";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import type { Block, NotePage } from "@t3tools/notes/core/types";
import {
  IMAGE_DIMENSIONS_HEADER_BYTES,
  readImageDimensions,
} from "@t3tools/shared/imageDimensions";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as Stream from "effect/Stream";

import { AttachmentPaths, ServerConfig } from "../ports/HostPort.ts";
import * as SilanStore from "../foundation/SilanStore.ts";
import * as SilanWorkObjects from "./SilanWorkObjects.ts";

export interface SilanOpenedNoteFile {
  readonly fileId: SilanNoteFileId;
  readonly path: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly byteLength: number;
  readonly sha256: string;
}

export interface SilanNoteFileUploadInput {
  readonly objectId: SilanWorkObjectId;
  readonly fileName: string;
  readonly mimeType: string;
  readonly body: Uint8Array | Stream.Stream<Uint8Array, unknown>;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
}

/** A freshly uploaded file may sit unreferenced until its first block or page write commits. */
const STAGED_GRACE_MINUTES = 15;
const FILE_NAME_MAX_LENGTH = 255;
const MIME_TYPE_PATTERN = /^[\w.+-]{1,60}\/[\w.+-]{1,60}$/;
const STORAGE_EXTENSION_PATTERN = /\.([a-z0-9]{1,8})$/i;
const CONTROL_CHARACTERS = /\p{Cc}/u;
const isNoteFileError = Schema.is(SilanNoteFileError);

const MIME_TYPE_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/svg+xml": "svg",
  "application/pdf": "pdf",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "text/plain": "txt",
  "application/json": "json",
  "application/zip": "zip",
};

const PAGE_COVER_FILE_KEYS = new Set(["cover", "cover_image"]);

/** Any string field recording a stored file path counts as a reference, at any depth. */
function collectNoteFileIds(value: unknown, into: Set<SilanNoteFileId>): void {
  if (typeof value === "string") {
    const fileId = silanNoteFileIdFromPath(value);
    if (fileId) into.add(fileId);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectNoteFileIds(item, into);
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) collectNoteFileIds(item, into);
  }
}

function storageExtension(fileName: string, mimeType: string): string {
  const fromName = STORAGE_EXTENSION_PATTERN.exec(fileName);
  if (fromName) return fromName[1]!.toLowerCase();
  return MIME_TYPE_EXTENSIONS[mimeType.toLowerCase()] ?? "bin";
}

function storageRelativePath(fileId: SilanNoteFileId, extension: string): string {
  // Shard by the random segment so the constant "nf" prefix does not collapse the first level.
  return `${fileId.slice(2, 4)}/${fileId}.${extension}`;
}

function validDimension(value: number | undefined): number | undefined {
  return value !== undefined && Number.isInteger(value) && value > 0 && value <= 100_000
    ? value
    : undefined;
}

export class SilanNoteFiles extends Context.Service<
  SilanNoteFiles,
  {
    readonly upload: (
      authorize: Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>,
      input: SilanNoteFileUploadInput,
    ) => Effect.Effect<SilanNoteFileUploadResult, SilanNoteFileError | SilanAccessDeniedError>;
    readonly open: (
      authorize: Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>,
      fileId: SilanNoteFileId,
    ) => Effect.Effect<SilanOpenedNoteFile, SilanNoteFileError | SilanAccessDeniedError>;
    /**
     * Recomputes this page's file references inside the running write transaction. The page
     * header supplies `cover`, `cover_image` and property-level references; `changedBlocks`
     * are the committed block rows, `removedBlockIds` the deleted ones.
     */
    readonly syncPageReferences: (
      owner: SilanStore.SilanOwner,
      objectId: SilanWorkObjectId,
      header: Omit<NotePage, "block_tree">,
      changedBlocks: ReadonlyArray<Block>,
      removedBlockIds: ReadonlyArray<string>,
      now: string,
    ) => Effect.Effect<void, SqlError.SqlError>;
    readonly dropPageReferences: (
      owner: SilanStore.SilanOwner,
      objectId: SilanWorkObjectId,
    ) => Effect.Effect<void, SqlError.SqlError>;
    /**
     * Deletes files whose reference count reached zero outside the staged grace window,
     * then removes their bytes from disk. Runs after the write commit; best-effort.
     */
    readonly collectGarbage: (
      owner: SilanStore.SilanOwner,
    ) => Effect.Effect<number, SqlError.SqlError>;
  }
>()("t3/silan/workspace/SilanNoteFiles") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const objects = yield* SilanWorkObjects.SilanWorkObjects;
  const random = yield* SecureRandom.SecureRandom;
  // Optional like the rest of the silan layer: persistence-only contexts still compose.
  const fileSystem = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
  const stateDir = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerConfig.ServerConfig),
  )?.stateDir;
  const filesDir = stateDir === undefined ? undefined : NodePath.join(stateDir, "silan-note-files");
  const resolveStoragePath = (relativePath: string) =>
    filesDir === undefined
      ? null
      : AttachmentPaths.resolveAttachmentRelativePath({ attachmentsDir: filesDir, relativePath });
  const scoped = (owner: SilanStore.SilanOwner) =>
    sql`environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}`;

  const probeImageDimensions = (
    filePath: string,
    mimeType: string,
  ): Effect.Effect<{ width?: number; height?: number }> =>
    fileSystem === undefined || !mimeType.startsWith("image/")
      ? Effect.succeed({})
      : fileSystem.stream(filePath, { bytesToRead: IMAGE_DIMENSIONS_HEADER_BYTES }).pipe(
          Stream.runCollect,
          Effect.map((chunks) => {
            const bytes = new Uint8Array(chunks.reduce((n, chunk) => n + chunk.byteLength, 0));
            let offset = 0;
            for (const chunk of chunks) {
              bytes.set(chunk, offset);
              offset += chunk.byteLength;
            }
            const dimensions = readImageDimensions(bytes);
            return dimensions ? { width: dimensions.width, height: dimensions.height } : {};
          }),
          Effect.orElseSucceed(() => ({})),
        );

  const upload = Effect.fn("SilanNoteFiles.upload")(function* (
    authorize: Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>,
    input: SilanNoteFileUploadInput,
  ) {
    const owner = yield* authorize;
    const { objectId } = input;
    const fail = (reason: SilanNoteFileError["reason"]) =>
      Effect.fail(new SilanNoteFileError({ objectId, reason }));

    const fileName = input.fileName.trim();
    if (
      fileName.length === 0 ||
      fileName.length > FILE_NAME_MAX_LENGTH ||
      !isWellFormedUnicode(fileName) ||
      CONTROL_CHARACTERS.test(fileName)
    ) {
      return yield* fail("invalid");
    }
    const mimeType = MIME_TYPE_PATTERN.test(input.mimeType)
      ? input.mimeType
      : "application/octet-stream";
    const object = yield* objects
      .read(owner, objectId)
      .pipe(Effect.mapError(() => new SilanNoteFileError({ objectId, reason: "notFound" })));
    if (object.lifecycle !== "active" || object.readOnly) {
      return yield* fail("forbidden");
    }

    const fileId = SilanNoteFileId.make(`nf${(yield* random.uuidV4()).replaceAll("-", "")}`);
    const partPath = resolveStoragePath(`.parts/${fileId}-${yield* random.uuidV4()}.part`);
    const relPath = storageRelativePath(fileId, storageExtension(fileName, mimeType));
    const finalPath = resolveStoragePath(relPath);
    if (fileSystem === undefined || partPath === null || finalPath === null) {
      return yield* fail("uploadFailed");
    }

    const body = input.body instanceof Uint8Array ? Stream.make(input.body) : input.body;
    let receivedBytes = 0;
    const hash = NodeCrypto.createHash("sha256");
    return yield* Effect.gen(function* () {
      yield* fileSystem.makeDirectory(NodePath.dirname(partPath), { recursive: true });
      yield* Stream.run(
        body.pipe(
          Stream.mapError(() => new SilanNoteFileError({ objectId, reason: "uploadFailed" })),
          Stream.tap((chunk) =>
            Effect.sync(() => {
              receivedBytes += chunk.byteLength;
            }),
          ),
          Stream.takeWhile(() => receivedBytes <= MAX_SILAN_NOTE_FILE_BYTES),
          Stream.tap((chunk) => Effect.sync(() => hash.update(chunk))),
        ),
        fileSystem.sink(partPath),
      );
      if (receivedBytes > MAX_SILAN_NOTE_FILE_BYTES) {
        return yield* fail("tooLarge");
      }
      yield* fileSystem.makeDirectory(NodePath.dirname(finalPath), { recursive: true });
      yield* fileSystem.rename(partPath, finalPath);
      const declaredWidth = validDimension(input.width);
      const declaredHeight = validDimension(input.height);
      const dimensions =
        declaredWidth !== undefined && declaredHeight !== undefined
          ? { width: declaredWidth, height: declaredHeight }
          : yield* probeImageDimensions(finalPath, mimeType);
      const now = DateTime.formatIso(yield* DateTime.now);
      const sha256 = hash.digest("hex");
      yield* sql`
        INSERT INTO silan_note_files (
          environment_id, owner_scope, file_id, sha256, file_name, mime_type, byte_length,
          width, height, storage_rel_path, status, created_at, updated_at
        ) VALUES (
          ${owner.environmentId}, ${owner.ownerScope}, ${fileId}, ${sha256},
          ${fileName}, ${mimeType}, ${receivedBytes}, ${dimensions.width ?? null},
          ${dimensions.height ?? null}, ${relPath},
          'staged', ${now}, ${now}
        )
      `.pipe(
        Effect.onError(() =>
          fileSystem.remove(finalPath, { force: true }).pipe(Effect.orElseSucceed(() => undefined)),
        ),
      );
      return {
        file: {
          fileId,
          path: silanNoteFilePath(fileId),
          fileName,
          mimeType,
          byteLength: receivedBytes,
          sha256,
          ...(dimensions.width !== undefined ? { width: dimensions.width } : {}),
          ...(dimensions.height !== undefined ? { height: dimensions.height } : {}),
          status: "staged",
          createdAt: now,
        } satisfies SilanNoteFile,
      } satisfies SilanNoteFileUploadResult;
    }).pipe(
      Effect.catchIf(
        (error) => !isNoteFileError(error),
        () => new SilanNoteFileError({ objectId, reason: "uploadFailed" }),
      ),
      Effect.ensuring(
        fileSystem.remove(partPath, { force: true }).pipe(Effect.orElseSucceed(() => undefined)),
      ),
    );
  });

  const open = Effect.fn("SilanNoteFiles.open")(function* (
    authorize: Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>,
    fileId: SilanNoteFileId,
  ) {
    const owner = yield* authorize;
    const fail = (reason: SilanNoteFileError["reason"]) =>
      Effect.fail(new SilanNoteFileError({ fileId, reason }));
    const [row] = yield* sql<{
      readonly fileName: string;
      readonly mimeType: string;
      readonly byteLength: number;
      readonly sha256: string;
      readonly relPath: string;
    }>`
      SELECT file_name AS fileName, mime_type AS mimeType, byte_length AS byteLength,
        sha256 AS sha256, storage_rel_path AS relPath
      FROM silan_note_files WHERE ${scoped(owner)} AND file_id = ${fileId}
    `.pipe(Effect.orDie);
    if (!row || fileSystem === undefined) return yield* fail("notFound");
    const filePath = resolveStoragePath(row.relPath);
    const info =
      filePath === null
        ? null
        : yield* fileSystem.stat(filePath).pipe(Effect.orElseSucceed(() => null));
    if (filePath === null || info === null || info.type !== "File") {
      return yield* fail("notFound");
    }
    return {
      fileId,
      path: filePath,
      fileName: row.fileName,
      mimeType: row.mimeType,
      byteLength: row.byteLength,
      sha256: row.sha256,
    } satisfies SilanOpenedNoteFile;
  });

  const insertReferences = (
    owner: SilanStore.SilanOwner,
    objectId: SilanWorkObjectId,
    sourceKind: string,
    sourceId: string,
    fileIds: ReadonlySet<SilanNoteFileId>,
    now: string,
  ) =>
    fileIds.size === 0
      ? Effect.void
      : sql`
          INSERT OR IGNORE INTO silan_note_file_refs (
            environment_id, owner_scope, object_id, source_kind, source_id, file_id, created_at
          )
          SELECT ${owner.environmentId}, ${owner.ownerScope}, ${objectId}, ${sourceKind},
            ${sourceId}, f.file_id, ${now}
          FROM silan_note_files f
          WHERE f.environment_id = ${owner.environmentId} AND f.owner_scope = ${owner.ownerScope}
            AND f.file_id IN ${sql.in([...fileIds])}
        `;

  const syncPageReferences = Effect.fn("SilanNoteFiles.syncPageReferences")(function* (
    owner: SilanStore.SilanOwner,
    objectId: SilanWorkObjectId,
    header: Omit<NotePage, "block_tree">,
    changedBlocks: ReadonlyArray<Block>,
    removedBlockIds: ReadonlyArray<string>,
    now: string,
  ) {
    const referenced = new Set<SilanNoteFileId>();
    yield* sql`
      DELETE FROM silan_note_file_refs
      WHERE ${scoped(owner)} AND object_id = ${objectId} AND source_kind IN ('cover', 'property')
    `;
    for (const [key, value] of Object.entries(header)) {
      const ids = new Set<SilanNoteFileId>();
      collectNoteFileIds(value, ids);
      if (ids.size === 0) continue;
      const sourceKind = PAGE_COVER_FILE_KEYS.has(key) ? "cover" : "property";
      yield* insertReferences(owner, objectId, sourceKind, key, ids, now);
      for (const id of ids) referenced.add(id);
    }

    if (removedBlockIds.length > 0) {
      yield* sql`
        DELETE FROM silan_note_file_refs
        WHERE ${scoped(owner)} AND object_id = ${objectId} AND source_kind = 'block'
          AND source_id IN ${sql.in(removedBlockIds)}
      `;
    }
    for (const block of changedBlocks) {
      yield* sql`
        DELETE FROM silan_note_file_refs
        WHERE ${scoped(owner)} AND object_id = ${objectId} AND source_kind = 'block'
          AND source_id = ${block.id}
      `;
      const ids = new Set<SilanNoteFileId>();
      collectNoteFileIds(block, ids);
      yield* insertReferences(owner, objectId, "block", block.id, ids, now);
      for (const id of ids) referenced.add(id);
    }
    if (referenced.size > 0) {
      yield* sql`
        UPDATE silan_note_files SET status = 'ready', updated_at = ${now}
        WHERE ${scoped(owner)} AND file_id IN ${sql.in([...referenced])} AND status = 'staged'
      `;
    }
  });

  const dropPageReferences = Effect.fn("SilanNoteFiles.dropPageReferences")(function* (
    owner: SilanStore.SilanOwner,
    objectId: SilanWorkObjectId,
  ) {
    yield* sql`
      DELETE FROM silan_note_file_refs WHERE ${scoped(owner)} AND object_id = ${objectId}
    `;
  });

  const collectGarbage = Effect.fn("SilanNoteFiles.collectGarbage")(function* (
    owner: SilanStore.SilanOwner,
  ) {
    const cutoff = DateTime.formatIso(
      DateTime.subtract(yield* DateTime.now, { minutes: STAGED_GRACE_MINUTES }),
    );
    const orphans = yield* sql<{
      readonly fileId: string;
      readonly relPath: string;
    }>`
      SELECT file_id AS fileId, storage_rel_path AS relPath FROM silan_note_files f
      WHERE ${scoped(owner)} AND (f.status = 'ready' OR f.created_at < ${cutoff})
        AND NOT EXISTS (
          SELECT 1 FROM silan_note_file_refs r
          WHERE r.environment_id = f.environment_id AND r.owner_scope = f.owner_scope
            AND r.file_id = f.file_id
        )
    `;
    let removed = 0;
    for (const orphan of orphans) {
      yield* sql`
        DELETE FROM silan_note_files WHERE ${scoped(owner)} AND file_id = ${orphan.fileId}
      `;
      const filePath = resolveStoragePath(orphan.relPath);
      if (fileSystem !== undefined && filePath !== null) {
        yield* fileSystem
          .remove(filePath, { force: true })
          .pipe(Effect.orElseSucceed(() => undefined));
      }
      removed += 1;
    }
    return removed;
  });

  return SilanNoteFiles.of({
    upload,
    open,
    syncPageReferences,
    dropPageReferences,
    collectGarbage,
  });
});

export const layer = Layer.effect(SilanNoteFiles, make);
