import { ChatAttachment, type CommandId } from "@t3tools/contracts";
import type {
  SilanConversationId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import {
  MAX_SILAN_NOTE_FILE_BYTES,
  SilanInsertNoteMediaInput,
  type SilanMutateNotesResult,
  type SilanNoteActor,
  SilanNoteBlockData,
  SilanNoteBlockId,
  SilanNoteError,
  type SilanNoteFile,
  type SilanNoteMutation,
  type SilanNoteMutationError,
  type SilanNoteStoredFile,
} from "@t3tools/contracts/silan/notes";
import { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import {
  BLOCK_ORDER_STEP,
  blockOrderBetween,
  createBlock,
  isBlankBody,
  lastRootOrder,
  orderedBlocks,
} from "@t3tools/notes/core/block-tree";
import { isImageType, normalizeImageWidth, normalizeStoredFile } from "@t3tools/notes/core/files";
import { createId } from "@t3tools/notes/core/ids";
import { MENTION_CHAR } from "@t3tools/notes/core/inline-content";
import type { Block, InlineContent } from "@t3tools/notes/core/types";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { AttachmentStore } from "../../ports/HostPort.ts";
import type { ServerConfig } from "../../ports/HostPort.ts";
import type * as SilanStore from "../../foundation/SilanStore.ts";
import type * as SilanNoteFiles from "../SilanNoteFiles.ts";
import type * as SilanWorkObjects from "../SilanWorkObjects.ts";
import {
  checkRevision,
  maxPageBlocks,
  type SilanNoteBotAuthor,
  type StoredPage,
} from "./noteHistory.ts";
import { sanitizeNoteSvg } from "./noteSvgSanitizer.ts";

const strict = { onExcessProperty: "error" } as const;
const decodeInsertMedia = Schema.decodeUnknownResult(SilanInsertNoteMediaInput, strict);
const decodeAttachmentsJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(ChatAttachment)),
);
const validBlock = Schema.is(SilanNoteBlockData);
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

function safeNotesId(raw: string, fallback: string): string {
  if (SAFE_ID_RE.test(raw)) return raw;
  const cleaned = raw.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 80);
  return SAFE_ID_RE.test(cleaned) ? cleaned : fallback;
}

function buildNoteStoredFile(
  file: SilanNoteFile,
  principalId: string,
  spaceId: SilanSpaceId | null | undefined,
): SilanNoteStoredFile | undefined {
  return normalizeStoredFile({
    path: file.path,
    owner: safeNotesId(principalId, "silan"),
    ...(spaceId ? { space: safeNotesId(spaceId, "space") } : {}),
    name: file.fileName,
    size: file.byteLength,
    type: file.mimeType,
    ...(file.width !== undefined && file.height !== undefined
      ? { width: file.width, height: file.height }
      : {}),
  });
}

export interface VerifiedConversationAttachment {
  readonly conversationId: SilanConversationId;
  readonly attachment: ChatAttachment;
}

export const resolveConversationImageAttachment = Effect.fn(
  "SilanNotes.resolveConversationImageAttachment",
)(function* (
  sql: SqlClient.SqlClient,
  owner: SilanStore.SilanOwner,
  conversationId: SilanConversationId,
  attachmentId: string,
): Effect.fn.Return<VerifiedConversationAttachment, SilanAccessDeniedError> {
  const expectedSegment = AttachmentStore.toSafeThreadAttachmentSegment(`silan-${conversationId}`);
  if (
    !expectedSegment ||
    AttachmentStore.parseThreadSegmentFromAttachmentId(attachmentId) !== expectedSegment
  ) {
    return yield* new SilanAccessDeniedError({});
  }
  const rows = yield* sql<{ readonly attachmentsJson: string }>`
    SELECT attachments_json AS attachmentsJson
    FROM silan_conversation_messages
    WHERE environment_id = ${owner.environmentId}
      AND owner_scope = ${owner.ownerScope}
      AND conversation_id = ${conversationId}
      AND lifecycle = 'active'
      AND attachments_json IS NOT NULL
    ORDER BY ordinal DESC
  `.pipe(Effect.orDie);
  for (const row of rows) {
    const decoded = decodeAttachmentsJson(row.attachmentsJson);
    if (decoded._tag !== "Some") continue;
    for (const attachment of decoded.value) {
      if (attachment.id !== attachmentId) continue;
      const mime = attachment.mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
      if (attachment.type !== "image" || !isImageType(mime)) {
        return yield* new SilanAccessDeniedError({});
      }
      return { conversationId, attachment };
    }
  }
  return yield* new SilanAccessDeniedError({});
});

type Authorize = Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>;
type Change = SilanMutateNotesResult["changes"][number];

export interface NoteMediaOpsDeps {
  readonly store: SilanStore.SilanStore["Service"];
  readonly objects: SilanWorkObjects.SilanWorkObjects["Service"];
  readonly noteFiles: SilanNoteFiles.SilanNoteFiles["Service"];
  readonly fileSystem: FileSystem.FileSystem | undefined;
  readonly config: ServerConfig.ServerConfig["Service"] | undefined;
  readonly readPage: (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
  ) => Effect.Effect<StoredPage>;
  readonly readBlocks: (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
    blockIds?: ReadonlyArray<string>,
  ) => Effect.Effect<{ readonly by_id: Record<string, Block> }, SilanNoteError>;
  readonly mutateObject: (
    owner: SilanStore.SilanOwner,
    change: SilanNoteMutation,
    actor: SilanNoteActor,
    now: string,
    botAuthor?: SilanNoteBotAuthor,
  ) => Effect.Effect<Change, SilanNoteMutationError | SqlError.SqlError>;
  readonly commitNotes: (
    authorize: Authorize,
    command: {
      readonly commandId: CommandId;
      readonly objectId: SilanWorkObjectId;
      readonly fingerprint: ReadonlyArray<unknown>;
    },
    actor: SilanNoteActor,
    mutate: (
      owner: SilanStore.SilanOwner,
      now: string,
    ) => Effect.Effect<
      Omit<SilanMutateNotesResult, "receipt">,
      SilanNoteMutationError | SqlError.SqlError
    >,
  ) => Effect.Effect<SilanStore.Committed<SilanMutateNotesResult>, SilanNoteMutationError>;
}

export function makeNoteMediaOps(deps: NoteMediaOpsDeps) {
  const {
    store,
    objects,
    noteFiles,
    fileSystem,
    config,
    readPage,
    readBlocks,
    mutateObject,
    commitNotes,
  } = deps;

  const insertMedia = Effect.fn("SilanNotes.insertMedia")(function* (
    authorize: Authorize,
    input: SilanInsertNoteMediaInput,
    actor: SilanNoteActor,
    resolvedAttachment?: VerifiedConversationAttachment,
    botAuthor?: SilanNoteBotAuthor,
  ) {
    const decoded = decodeInsertMedia(input);
    const invalid = new SilanNoteError({ objectId: input.objectId, reason: "invalidChange" });
    if (Result.isFailure(decoded)) {
      yield* authorize;
      return yield* invalid;
    }
    const {
      commandId,
      objectId,
      expectedRevision,
      svg,
      placement = "block",
      fileName,
      caption,
      width,
      parentBlockId,
      afterBlockId,
    } = decoded.success;
    const hasSvg = svg !== undefined;
    const hasAttachment = resolvedAttachment !== undefined;
    if (hasSvg === hasAttachment) {
      yield* authorize;
      return yield* invalid;
    }

    let prepared: {
      readonly fileName: string;
      readonly mimeType: string;
      readonly bytes: Uint8Array;
      readonly width?: number | undefined;
      readonly height?: number | undefined;
    };
    if (hasSvg) {
      const sanitized = sanitizeNoteSvg(svg);
      if (!sanitized.ok) {
        yield* authorize;
        return yield* invalid;
      }
      const rawName = (fileName?.trim() || "illustration.svg").replace(/[/\\]/g, "_");
      const safeName = rawName.toLowerCase().endsWith(".svg") ? rawName : `${rawName}.svg`;
      prepared = {
        fileName: safeName,
        mimeType: "image/svg+xml",
        bytes: sanitized.bytes,
        ...(sanitized.width !== undefined && sanitized.height !== undefined
          ? { width: sanitized.width, height: sanitized.height }
          : {}),
      };
    } else if (resolvedAttachment !== undefined) {
      const { conversationId, attachment } = resolvedAttachment;
      const expectedSegment = AttachmentStore.toSafeThreadAttachmentSegment(
        `silan-${conversationId}`,
      );
      if (
        !expectedSegment ||
        AttachmentStore.parseThreadSegmentFromAttachmentId(attachment.id) !== expectedSegment ||
        !fileSystem ||
        !config
      ) {
        yield* authorize;
        return yield* invalid;
      }
      const mimeType = attachment.mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
      if (attachment.type !== "image" || !isImageType(mimeType)) {
        yield* authorize;
        return yield* invalid;
      }
      const diskPath = AttachmentStore.resolveAttachmentPath({
        attachmentsDir: config.attachmentsDir,
        attachment,
      });
      if (!diskPath) {
        yield* authorize;
        return yield* invalid;
      }
      const rawBytes = yield* fileSystem
        .readFile(diskPath)
        .pipe(Effect.mapError(() => new SilanNoteError({ objectId, reason: "notFound" })));
      if (rawBytes.byteLength === 0 || rawBytes.byteLength > MAX_SILAN_NOTE_FILE_BYTES) {
        yield* authorize;
        return yield* invalid;
      }
      if (mimeType === "image/svg+xml") {
        const sanitized = sanitizeNoteSvg(new TextDecoder("utf-8").decode(rawBytes));
        if (!sanitized.ok) {
          yield* authorize;
          return yield* invalid;
        }
        prepared = {
          fileName: (fileName?.trim() || attachment.name || "diagram.svg").replace(/[/\\]/g, "_"),
          mimeType,
          bytes: sanitized.bytes,
          ...(sanitized.width !== undefined && sanitized.height !== undefined
            ? { width: sanitized.width, height: sanitized.height }
            : {}),
        };
      } else {
        prepared = {
          fileName: (fileName?.trim() || attachment.name || "image").replace(/[/\\]/g, "_"),
          mimeType,
          bytes: rawBytes,
        };
      }
    } else {
      yield* authorize;
      return yield* invalid;
    }

    return yield* commitNotes(
      authorize,
      {
        commandId,
        objectId,
        fingerprint: [
          "insertMedia",
          objectId,
          expectedRevision,
          placement,
          prepared.fileName,
          prepared.mimeType,
          resolvedAttachment ? resolvedAttachment.attachment.id : svg,
          caption ?? null,
          width ?? null,
          parentBlockId ?? null,
          afterBlockId ?? null,
          botAuthor?.botId ?? null,
        ],
      },
      actor,
      (owner, now) =>
        Effect.gen(function* () {
          const current = yield* objects.read(owner, objectId);
          yield* checkRevision(objectId, expectedRevision, current.revision);
          if (current.readOnly) return yield* new SilanNoteError({ objectId, reason: "readOnly" });
          if (current.lifecycle !== "active") return yield* invalid;
          const storedPage = yield* readPage(owner, objectId);
          if (placement === "block" && storedPage.kind !== "document") return yield* invalid;

          let targetParentId: string | null = null;
          let targetOrder = BLOCK_ORDER_STEP;
          let replaceBlankId: SilanNoteBlockId | undefined;
          if (placement === "block") {
            const blockTree = yield* readBlocks(owner, objectId);
            if (Object.keys(blockTree.by_id).length + 1 > maxPageBlocks) {
              return yield* new SilanNoteError({ objectId, reason: "pageTooLarge" });
            }
            if (parentBlockId !== undefined) {
              if (!Object.hasOwn(blockTree.by_id, parentBlockId)) {
                return yield* new SilanNoteError({ objectId, reason: "blockNotFound" });
              }
              targetParentId = parentBlockId;
              targetOrder =
                (orderedBlocks(blockTree, parentBlockId).at(-1)?.order ?? 0) + BLOCK_ORDER_STEP;
            } else if (afterBlockId !== undefined) {
              const anchor = blockTree.by_id[afterBlockId];
              if (!anchor) {
                return yield* new SilanNoteError({ objectId, reason: "blockNotFound" });
              }
              targetParentId = anchor.parent_id;
              const siblings = orderedBlocks(blockTree, targetParentId);
              const nextSibling = siblings[siblings.findIndex((b) => b.id === afterBlockId) + 1];
              targetOrder = blockOrderBetween(
                blockTree,
                targetParentId,
                afterBlockId,
                nextSibling?.id,
              );
            } else if (isBlankBody(blockTree)) {
              const blank = Object.values(blockTree.by_id)[0]!;
              replaceBlankId = SilanNoteBlockId.make(blank.id);
              targetOrder = blank.order;
            } else {
              targetOrder = lastRootOrder(blockTree);
            }
          }

          const uploaded = yield* noteFiles
            .upload(Effect.succeed(owner), {
              objectId,
              fileName: prepared.fileName,
              mimeType: prepared.mimeType,
              body: prepared.bytes,
              ...(prepared.width !== undefined && prepared.height !== undefined
                ? { width: prepared.width, height: prepared.height }
                : {}),
            })
            .pipe(Effect.mapError(() => new SilanNoteError({ objectId, reason: "saveFailed" })));
          const storedFile = buildNoteStoredFile(
            uploaded.file,
            owner.principalId,
            current.spaceId ?? null,
          );
          if (!storedFile) return yield* invalid;

          if (placement === "cover") {
            const change = yield* mutateObject(
              owner,
              {
                action: "edit",
                objectId,
                expectedRevision,
                fields: { cover: null, cover_image: storedFile },
              },
              actor,
              now,
              botAuthor,
            );
            return { changes: [change], scopeContextEpoch: yield* store.readEpoch(owner) };
          }

          const newBlockId = SilanNoteBlockId.make(createId("block"));
          const drawnWidth = width !== undefined ? normalizeImageWidth(width) : undefined;
          const trimmedCaption = caption?.trim();
          const content: InlineContent = [
            {
              text: MENTION_CHAR,
              mention: {
                kind: "image",
                file: storedFile,
                ...(drawnWidth !== undefined ? { width: drawnWidth } : {}),
              },
            },
            ...(trimmedCaption ? [{ text: "\n" }, { text: trimmedCaption }] : []),
          ];
          const imageBlock = createBlock(newBlockId, "text", {
            parent_id: targetParentId,
            order: targetOrder,
            content,
          });
          if (!validBlock(imageBlock)) return yield* invalid;
          const change = yield* mutateObject(
            owner,
            {
              action: "edit",
              objectId,
              expectedRevision,
              blocks: [
                { action: "put", block: imageBlock },
                ...(replaceBlankId !== undefined
                  ? [{ action: "delete" as const, blockId: replaceBlankId }]
                  : []),
              ],
            },
            actor,
            now,
            botAuthor,
          );
          return {
            changes: [change],
            createdBlockIds: [newBlockId],
            scopeContextEpoch: yield* store.readEpoch(owner),
          };
        }),
    );
  });

  return { insertMedia };
}
