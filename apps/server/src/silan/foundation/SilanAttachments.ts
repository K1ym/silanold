import { type ChatAttachment } from "@t3tools/contracts";
import { isSilanExecutionSupportedImageMimeType } from "@t3tools/contracts/silan/execution";
import { isWellFormedUnicode, type SilanConversationId } from "@t3tools/contracts/silan/domain";
import {
  SILAN_MATERIAL_MAX_BYTES,
  SilanValidationError,
  type SilanMaterialInput,
  type SilanModelImage,
} from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import { AttachmentStore, ServerConfig } from "../ports/HostPort.ts";
import * as SilanExecutionPort from "../execution/port/SilanExecutionPort.ts";

import type { SilanContextTurn } from "./SilanRunStore.ts";

/** Number of most recent uncompacted history turns eligible to inline image data URLs. */
const SILAN_IMAGE_RECENT_HISTORY_TURNS = 2;
/** Maximum raw byte size of a single image inlined as a data URL into model context. */
export const SILAN_IMAGE_MAX_SINGLE_BYTES = 5 * 1024 * 1024;
/** Maximum total raw bytes of all images inlined across one model request. */
const SILAN_IMAGE_MAX_TOTAL_BYTES = 12 * 1024 * 1024;
/** Maximum number of inline images sent across one model request. */
const SILAN_IMAGE_MAX_COUNT = 8;
/** Maximum number of document attachments automatically mounted as inspection materials per run. */
const SILAN_ATTACHMENT_MATERIALS_MAX_COUNT = 4;

const MAX_PLAIN_TEXT_FILE_BYTES = 256 * 1024;
const PLAIN_TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".tsv",
  ".json",
  ".jsonl",
  ".yaml",
  ".yml",
  ".xml",
  ".log",
]);
const PLAIN_TEXT_MIME_TYPES = new Set([
  "application/json",
  "application/xml",
  "application/x-yaml",
  "application/yaml",
  "application/csv",
]);
const LONE_SURROGATES = /[\uD800-\uDFFF]/gu;
const utf8 = new TextEncoder();

export const captureSilanAttachmentServices = Effect.gen(function* () {
  return {
    config: Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig.ServerConfig)),
    fileSystem: Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem)),
    execution: Option.getOrUndefined(
      yield* Effect.serviceOption(SilanExecutionPort.SilanExecutionPort),
    ),
  };
});

export type SilanAttachmentServices = Effect.Success<typeof captureSilanAttachmentServices>;

function silanAttachmentThreadId(conversationId: SilanConversationId): string {
  return `silan-${conversationId}`;
}

export function formatImagePlaceholder(name: string): string {
  return `[Attached image: ${name}]`;
}

function formatFilePlaceholder(name: string): string {
  return `[Attached file: ${name}]`;
}

export function appendAttachmentMarkers(text: string, markers: ReadonlyArray<string>): string {
  if (markers.length === 0) return text;
  const suffix = markers.join("\n");
  return text === "" ? suffix : `${text}\n\n${suffix}`;
}

export function formatAttachmentsAsMarkers(
  attachments: ReadonlyArray<ChatAttachment>,
): ReadonlyArray<string> {
  return attachments.map((attachment) =>
    attachment.type === "image"
      ? formatImagePlaceholder(attachment.name)
      : formatFilePlaceholder(attachment.name),
  );
}

function utf8Prefix(text: string, maxBytes: number): string {
  const buffer = utf8.encode(text);
  if (buffer.byteLength <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && ((buffer[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(buffer.subarray(0, end));
}

function sanitizeMaterialName(name: string): string {
  const cleaned = name.replace(LONE_SURROGATES, "\uFFFD").trim();
  const base = cleaned.length > 0 ? cleaned : "attachment.txt";
  return Array.from(base).slice(0, 160).join("");
}

function sanitizeMaterialText(raw: string): string | undefined {
  const cleaned = raw.replace(/\0/gu, "").replace(LONE_SURROGATES, "\uFFFD");
  if (!/\S/u.test(cleaned)) return undefined;
  return utf8Prefix(cleaned, SILAN_MATERIAL_MAX_BYTES);
}

function isPlainTextAttachment(attachment: ChatAttachment): boolean {
  if (attachment.type !== "file" || attachment.sizeBytes > MAX_PLAIN_TEXT_FILE_BYTES) return false;
  const mime = attachment.mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (mime.startsWith("text/") || PLAIN_TEXT_MIME_TYPES.has(mime)) return true;
  const dot = attachment.name.lastIndexOf(".");
  return dot >= 0 && PLAIN_TEXT_EXTENSIONS.has(attachment.name.slice(dot).toLowerCase());
}

export const claimConversationAttachments = Effect.fn(
  "SilanAttachments.claimConversationAttachments",
)(function* (
  services: SilanAttachmentServices,
  conversationId: SilanConversationId,
  attachments: ReadonlyArray<ChatAttachment> | undefined,
) {
  if (!attachments || attachments.length === 0) {
    return { attachments: undefined, claimedPaths: [] as ReadonlyArray<string> };
  }
  if (attachments.some((attachment) => !isWellFormedUnicode(attachment.name))) {
    return yield* new SilanValidationError({ reason: "invalidUnicode" });
  }
  if (!services.config || !services.fileSystem || !services.execution?.available.attachments) {
    return yield* new SilanValidationError({ reason: "invalidAttachments" });
  }
  const threadId = silanAttachmentThreadId(conversationId);
  const expectedSegment = AttachmentStore.toSafeThreadAttachmentSegment(threadId);
  if (!expectedSegment) {
    return yield* new SilanValidationError({ reason: "invalidAttachments" });
  }
  // Non-pending attachments may only reference files already claimed by this same conversation.
  for (const attachment of attachments) {
    if (
      AttachmentStore.parseThreadSegmentFromAttachmentId(attachment.id) ===
      AttachmentStore.PENDING_ATTACHMENT_THREAD_SEGMENT
    ) {
      continue;
    }
    if (AttachmentStore.parseThreadSegmentFromAttachmentId(attachment.id) !== expectedSegment) {
      return yield* new SilanValidationError({ reason: "invalidAttachments" });
    }
    const existingPath = AttachmentStore.resolveAttachmentPath({
      attachmentsDir: services.config.attachmentsDir,
      attachment,
    });
    if (!existingPath) {
      return yield* new SilanValidationError({ reason: "invalidAttachments" });
    }
    const stat = yield* services.fileSystem
      .stat(existingPath)
      .pipe(Effect.mapError(() => new SilanValidationError({ reason: "invalidAttachments" })));
    if (Number(stat.size) !== attachment.sizeBytes) {
      return yield* new SilanValidationError({ reason: "invalidAttachments" });
    }
  }
  const claimed = yield* services.execution
    .claimAttachments({
      threadId,
      attachments,
    })
    .pipe(Effect.mapError(() => new SilanValidationError({ reason: "invalidAttachments" })));
  return {
    attachments: claimed.attachments,
    claimedPaths: claimed.claimedPaths,
  };
});

export const releaseConversationAttachments = Effect.fn(
  "SilanAttachments.releaseConversationAttachments",
)(function* (services: SilanAttachmentServices, claimedPaths: ReadonlyArray<string>) {
  if (claimedPaths.length === 0 || !services.execution) return;
  yield* services.execution.releaseAttachments(claimedPaths);
});

export const extractAttachmentMaterials = Effect.fn("SilanAttachments.extractAttachmentMaterials")(
  function* (
    services: SilanAttachmentServices,
    attachments: ReadonlyArray<ChatAttachment> | undefined,
  ) {
    if (!attachments || attachments.length === 0 || !services.config || !services.fileSystem) {
      return [] as ReadonlyArray<SilanMaterialInput>;
    }
    const extracted: SilanMaterialInput[] = [];
    for (const attachment of attachments) {
      if (extracted.length >= SILAN_ATTACHMENT_MATERIALS_MAX_COUNT) break;
      if (attachment.type !== "file") continue;
      const attachmentPath = AttachmentStore.resolveAttachmentPath({
        attachmentsDir: services.config.attachmentsDir,
        attachment,
      });
      if (!attachmentPath) continue;
      const sidecarPath = `${attachmentPath}.txt`;
      const hasSidecar = yield* services.fileSystem
        .exists(sidecarPath)
        .pipe(Effect.orElseSucceed(() => false));
      let rawText: string | undefined;
      if (hasSidecar) {
        rawText = yield* services.fileSystem
          .readFileString(sidecarPath)
          .pipe(Effect.orElseSucceed(() => undefined));
      } else if (isPlainTextAttachment(attachment)) {
        const candidate = yield* services.fileSystem
          .readFileString(attachmentPath)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (candidate !== undefined && !candidate.includes("\0")) {
          rawText = candidate;
        }
      }
      if (rawText === undefined) continue;
      const text = sanitizeMaterialText(rawText);
      if (text === undefined) continue;
      extracted.push({
        name: sanitizeMaterialName(attachment.name),
        text,
      });
    }
    return extracted;
  },
);

export interface MaterializeContextImagesOptions {
  readonly maxTotalBytes?: number;
  readonly maxSingleBytes?: number;
  readonly maxRecentTurns?: number;
  readonly maxImages?: number;
}

export interface MaterializedMessageInput {
  readonly text: string;
  readonly images: ReadonlyArray<SilanModelImage>;
}

const loadMessageImages = Effect.fn("SilanAttachments.loadMessageImages")(function* (
  services: SilanAttachmentServices,
  text: string,
  attachments: ReadonlyArray<ChatAttachment> | undefined,
  allowInlineImages: boolean,
  mountedMaterialNames: ReadonlySet<string> | undefined,
  budget: {
    remainingBytes: number;
    remainingImages: number;
    readonly maxSingleBytes: number;
  },
) {
  if (!attachments || attachments.length === 0) {
    return {
      text,
      images: [] as ReadonlyArray<SilanModelImage>,
    } satisfies MaterializedMessageInput;
  }
  const images: SilanModelImage[] = [];
  const markers: string[] = [];
  for (const attachment of attachments) {
    if (attachment.type !== "image") {
      if (!mountedMaterialNames?.has(sanitizeMaterialName(attachment.name))) {
        markers.push(formatFilePlaceholder(attachment.name));
      }
      continue;
    }
    const mimeType = attachment.mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
    const eligible =
      allowInlineImages &&
      services.config !== undefined &&
      services.fileSystem !== undefined &&
      budget.remainingImages > 0 &&
      attachment.sizeBytes > 0 &&
      attachment.sizeBytes <= budget.maxSingleBytes &&
      attachment.sizeBytes <= budget.remainingBytes &&
      isSilanExecutionSupportedImageMimeType(mimeType);
    if (!eligible) {
      markers.push(formatImagePlaceholder(attachment.name));
      continue;
    }
    const filePath = AttachmentStore.resolveAttachmentPath({
      attachmentsDir: services.config!.attachmentsDir,
      attachment,
    });
    if (!filePath) {
      markers.push(formatImagePlaceholder(attachment.name));
      continue;
    }
    const bytes = yield* services
      .fileSystem!.readFile(filePath)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (
      bytes === undefined ||
      bytes.byteLength === 0 ||
      bytes.byteLength > budget.maxSingleBytes ||
      bytes.byteLength > budget.remainingBytes
    ) {
      markers.push(formatImagePlaceholder(attachment.name));
      continue;
    }
    budget.remainingBytes -= bytes.byteLength;
    budget.remainingImages -= 1;
    images.push({
      url: `data:${mimeType};base64,${Buffer.from(bytes).toString("base64")}`,
      mimeType,
      name: attachment.name,
      sizeBytes: bytes.byteLength,
    });
  }
  return {
    text: appendAttachmentMarkers(text, markers),
    images,
  };
});

export const materializeContextImages = Effect.fn("SilanAttachments.materializeContextImages")(
  function* (
    services: SilanAttachmentServices,
    input: {
      readonly currentText: string;
      readonly currentAttachments?: ReadonlyArray<ChatAttachment> | undefined;
      readonly currentMaterialNames?: ReadonlySet<string> | undefined;
      readonly recent: ReadonlyArray<SilanContextTurn>;
    },
    options: MaterializeContextImagesOptions = {},
  ) {
    const maxRecentTurns = options.maxRecentTurns ?? SILAN_IMAGE_RECENT_HISTORY_TURNS;
    const budget = {
      remainingBytes: options.maxTotalBytes ?? SILAN_IMAGE_MAX_TOTAL_BYTES,
      remainingImages: options.maxImages ?? SILAN_IMAGE_MAX_COUNT,
      maxSingleBytes: options.maxSingleBytes ?? SILAN_IMAGE_MAX_SINGLE_BYTES,
    };

    const current = yield* loadMessageImages(
      services,
      input.currentText,
      input.currentAttachments,
      true,
      input.currentMaterialNames,
      budget,
    );

    const recent: SilanContextTurn[] = [];
    for (const [index, turn] of input.recent.entries()) {
      if (!turn.attachments || turn.attachments.length === 0) {
        recent.push(turn);
        continue;
      }
      const loaded = yield* loadMessageImages(
        services,
        turn.input,
        turn.attachments,
        index < maxRecentTurns,
        undefined,
        budget,
      );
      recent.push({
        ...turn,
        input: loaded.text,
        ...(loaded.images.length > 0 ? { images: loaded.images } : {}),
      });
    }

    return {
      input: current.text,
      inputImages: current.images,
      recent,
      remainingBytes: budget.remainingBytes,
      remainingImages: budget.remainingImages,
    };
  },
);

export const materializeSteeringImages = Effect.fn("SilanAttachments.materializeSteeringImages")(
  function* (
    services: SilanAttachmentServices,
    text: string,
    attachments: ReadonlyArray<ChatAttachment> | undefined,
    materialNames: ReadonlySet<string> | undefined,
    budget: {
      remainingBytes: number;
      remainingImages: number;
      readonly maxSingleBytes: number;
    },
  ) {
    return yield* loadMessageImages(services, text, attachments, true, materialNames, budget);
  },
);
