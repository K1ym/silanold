import {
  SilanReasoningEffort,
  TrimmedNonEmptyString,
  type AuthSessionId,
  type ChatAttachment,
} from "@t3tools/contracts";
import { SILAN_EXECUTION_MAX_TURN_ATTACHMENTS } from "@t3tools/contracts/silan/execution";
import {
  SilanMessageAttachments,
  SilanMessageClientMetadata,
  SilanQueuedMessage,
  SilanQueuedMessageId,
  SilanRevision,
  type SilanConversationId,
  type SilanPrincipalId,
  type SilanQueuedMessage as SilanQueuedMessageType,
  type SilanScopeId,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_MATERIAL_MAX_COUNT,
  SilanMaterialInput,
  SilanQueueError,
} from "@t3tools/contracts/silan/protocol";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { AttachmentStore } from "../ports/HostPort.ts";
import { extractAttachmentMaterials, type SilanAttachmentServices } from "./SilanAttachments.ts";
import type { SilanMaterial, SilanRunScope } from "./SilanRunStore.ts";

const SILAN_ATTACHMENT_MATERIALS_MAX_COUNT = 4;
type SilanMessageClientMetadataType = typeof SilanMessageClientMetadata.Type;

const StoredMaterial = Schema.Struct({
  ...SilanMaterialInput.fields,
  materialId: Schema.String,
  digest: Schema.String,
  revision: Schema.Literal(1),
});

export const StoredPreparedRun = Schema.Struct({
  materials: Schema.Array(StoredMaterial),
  attachmentMaterials: Schema.optionalKey(Schema.Array(StoredMaterial)),
  model: Schema.optionalKey(TrimmedNonEmptyString),
  reasoningEffort: Schema.optionalKey(Schema.NullOr(SilanReasoningEffort)),
});
export type StoredPreparedRun = typeof StoredPreparedRun.Type;

const encodePreparedRun = Schema.encodeSync(Schema.fromJsonString(StoredPreparedRun));
const decodePreparedRun = Schema.decodeSync(Schema.fromJsonString(StoredPreparedRun));
const encodeAttachments = Schema.encodeSync(Schema.fromJsonString(SilanMessageAttachments));
const decodeAttachments = Schema.decodeSync(Schema.fromJsonString(SilanMessageAttachments));
const encodeClientMetadata = Schema.encodeSync(Schema.fromJsonString(SilanMessageClientMetadata));
const decodeClientMetadata = Schema.decodeSync(Schema.fromJsonString(SilanMessageClientMetadata));
const queuedMessageFromRow = Schema.decodeUnknownSync(SilanQueuedMessage);

const utf8 = new TextEncoder();

export interface StoredQueuedRow {
  readonly id: SilanQueuedMessageId;
  readonly environmentId: SilanRunScope["environmentId"];
  readonly ownerScope: SilanScopeId;
  readonly conversationId: SilanConversationId;
  readonly authorPrincipalId: SilanPrincipalId;
  readonly sessionId: AuthSessionId;
  readonly position: number;
  readonly revision: SilanRevision;
  readonly content: string;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
  readonly clientMetadata?: SilanMessageClientMetadataType;
  readonly preparedRun?: StoredPreparedRun;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface RawQueuedRow {
  readonly id: SilanQueuedMessageId;
  readonly environmentId: SilanRunScope["environmentId"];
  readonly ownerScope: SilanScopeId;
  readonly conversationId: SilanConversationId;
  readonly authorPrincipalId: SilanPrincipalId;
  readonly sessionId: AuthSessionId;
  readonly position: number;
  readonly revision: number;
  readonly content: string;
  readonly attachmentsJson: string | null;
  readonly clientMetadataJson: string | null;
  readonly preparedRunJson: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export function allPreparedMaterials(
  preparedRun: StoredPreparedRun | undefined,
): ReadonlyArray<SilanMaterial> {
  if (!preparedRun) return [];
  return [...preparedRun.materials, ...(preparedRun.attachmentMaterials ?? [])];
}

export function toSilanQueuedMessage(row: StoredQueuedRow): SilanQueuedMessageType {
  const materialNames = allPreparedMaterials(row.preparedRun).map(({ name }) => name);
  return queuedMessageFromRow({
    id: row.id,
    environmentId: row.environmentId,
    ownerScope: row.ownerScope,
    conversationId: row.conversationId,
    authorPrincipalId: row.authorPrincipalId,
    position: row.position,
    revision: row.revision,
    content: row.content,
    ...(row.attachments && row.attachments.length > 0 ? { attachments: row.attachments } : {}),
    ...(row.clientMetadata ? { clientMetadata: row.clientMetadata } : {}),
    materialNames,
    ...(row.preparedRun?.model === undefined ? {} : { model: row.preparedRun.model }),
    ...(row.preparedRun?.reasoningEffort === undefined
      ? {}
      : { reasoningEffort: row.preparedRun.reasoningEffort }),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}

function decodeRawRow(row: RawQueuedRow): StoredQueuedRow {
  const attachments = row.attachmentsJson ? decodeAttachments(row.attachmentsJson) : undefined;
  const clientMetadata = row.clientMetadataJson
    ? decodeClientMetadata(row.clientMetadataJson)
    : undefined;
  const preparedRun = row.preparedRunJson ? decodePreparedRun(row.preparedRunJson) : undefined;
  return {
    id: row.id,
    environmentId: row.environmentId,
    ownerScope: row.ownerScope,
    conversationId: row.conversationId,
    authorPrincipalId: row.authorPrincipalId,
    sessionId: row.sessionId,
    position: row.position,
    revision: SilanRevision.make(row.revision),
    content: row.content,
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
    ...(clientMetadata ? { clientMetadata } : {}),
    ...(preparedRun ? { preparedRun } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export const snapshotAttachmentMaterials = Effect.fn("SilanQueue.snapshotAttachmentMaterials")(
  function* (
    services: SilanAttachmentServices,
    attachments: ReadonlyArray<ChatAttachment> | undefined,
    random: SecureRandom.SecureRandom["Service"],
    digest: Digest.Digest["Service"],
  ) {
    const extracted = yield* extractAttachmentMaterials(services, attachments);
    return yield* Effect.forEach(extracted, (material) =>
      Effect.gen(function* () {
        return {
          ...material,
          revision: 1 as const,
          materialId: yield* random.uuidV4(),
          digest: yield* digest.digestHex(Digest.sha256, utf8.encode(material.text)),
        } satisfies SilanMaterial;
      }),
    );
  },
);

export const listQueuedRows = Effect.fn("SilanQueue.listQueuedRows")(function* (
  sql: SqlClient.SqlClient,
  scope: SilanRunScope,
) {
  const rows = yield* sql<RawQueuedRow>`
    SELECT
      queued_message_id AS id,
      environment_id AS environmentId,
      owner_scope AS ownerScope,
      conversation_id AS conversationId,
      author_principal_id AS authorPrincipalId,
      session_id AS sessionId,
      position,
      revision,
      content,
      attachments_json AS attachmentsJson,
      client_metadata_json AS clientMetadataJson,
      prepared_run_json AS preparedRunJson,
      created_at AS createdAt,
      updated_at AS updatedAt
    FROM silan_queued_messages
    WHERE environment_id = ${scope.environmentId}
      AND owner_scope = ${scope.ownerScope}
      AND conversation_id = ${scope.conversationId}
    ORDER BY position ASC, queued_message_id ASC
  `;
  return rows.map(decodeRawRow);
});

export const insertQueuedRow = Effect.fn("SilanQueue.insertQueuedRow")(function* (
  sql: SqlClient.SqlClient,
  row: StoredQueuedRow,
) {
  yield* sql`
    INSERT INTO silan_queued_messages (
      environment_id, owner_scope, conversation_id, queued_message_id, author_principal_id,
      session_id, position, revision, content, attachments_json, client_metadata_json,
      prepared_run_json, created_at, updated_at
    ) VALUES (
      ${row.environmentId}, ${row.ownerScope}, ${row.conversationId}, ${row.id},
      ${row.authorPrincipalId}, ${row.sessionId}, ${row.position}, ${row.revision},
      ${row.content},
      ${row.attachments && row.attachments.length > 0 ? encodeAttachments(row.attachments) : null},
      ${row.clientMetadata ? encodeClientMetadata(row.clientMetadata) : null},
      ${row.preparedRun ? encodePreparedRun(row.preparedRun) : null},
      ${row.createdAt}, ${row.updatedAt}
    )
  `;
});

export const updateQueuedRow = Effect.fn("SilanQueue.updateQueuedRow")(function* (
  sql: SqlClient.SqlClient,
  row: StoredQueuedRow,
) {
  yield* sql`
    UPDATE silan_queued_messages
    SET
      position = ${row.position},
      revision = ${row.revision},
      content = ${row.content},
      attachments_json = ${row.attachments && row.attachments.length > 0 ? encodeAttachments(row.attachments) : null},
      client_metadata_json = ${row.clientMetadata ? encodeClientMetadata(row.clientMetadata) : null},
      prepared_run_json = ${row.preparedRun ? encodePreparedRun(row.preparedRun) : null},
      updated_at = ${row.updatedAt}
    WHERE environment_id = ${row.environmentId}
      AND owner_scope = ${row.ownerScope}
      AND conversation_id = ${row.conversationId}
      AND queued_message_id = ${row.id}
  `;
});

export const deleteQueuedRows = Effect.fn("SilanQueue.deleteQueuedRows")(function* (
  sql: SqlClient.SqlClient,
  scope: SilanRunScope,
  ids: ReadonlyArray<SilanQueuedMessageId>,
) {
  if (ids.length === 0) return;
  yield* sql`
    DELETE FROM silan_queued_messages
    WHERE environment_id = ${scope.environmentId}
      AND owner_scope = ${scope.ownerScope}
      AND conversation_id = ${scope.conversationId}
      AND ${sql.in("queued_message_id", ids)}
  `;
});

export const writePositions = Effect.fn("SilanQueue.writePositions")(function* (
  sql: SqlClient.SqlClient,
  scope: SilanRunScope,
  ordered: ReadonlyArray<StoredQueuedRow>,
) {
  const result: StoredQueuedRow[] = [];
  for (let index = 0; index < ordered.length; index += 1) {
    const row = ordered[index]!;
    const position = index + 1;
    if (row.position !== position) {
      yield* sql`
        UPDATE silan_queued_messages
        SET position = ${position}
        WHERE environment_id = ${scope.environmentId}
          AND owner_scope = ${scope.ownerScope}
          AND conversation_id = ${scope.conversationId}
          AND queued_message_id = ${row.id}
      `;
    }
    result.push(row.position === position ? row : { ...row, position });
  }
  return result;
});

export const reorderQueuedRows = Effect.fn("SilanQueue.reorderQueuedRows")(function* (
  rows: ReadonlyArray<StoredQueuedRow>,
  queuedMessageId: SilanQueuedMessageId,
  beforeQueuedMessageId: SilanQueuedMessageId | null,
) {
  const sourceIndex = rows.findIndex((row) => row.id === queuedMessageId);
  if (sourceIndex === -1) {
    return yield* new SilanQueueError({ reason: "itemNotFound" });
  }
  const moved = rows[sourceIndex]!;
  if (beforeQueuedMessageId === queuedMessageId) {
    return { ordered: rows, moved, changed: false };
  }
  if (beforeQueuedMessageId !== null && !rows.some((row) => row.id === beforeQueuedMessageId)) {
    return yield* new SilanQueueError({ reason: "itemNotFound" });
  }
  const withoutMoved = rows.filter((row) => row.id !== queuedMessageId);
  const targetIndex =
    beforeQueuedMessageId === null
      ? withoutMoved.length
      : withoutMoved.findIndex((row) => row.id === beforeQueuedMessageId);
  const reordered = [
    ...withoutMoved.slice(0, targetIndex),
    moved,
    ...withoutMoved.slice(targetIndex),
  ];
  const changed = reordered.some((row, index) => row.id !== rows[index]?.id);
  return {
    ordered: reordered,
    moved: { ...moved, position: targetIndex + 1 },
    changed,
  };
});

export const mergeQueuedRows = Effect.fn("SilanQueue.mergeQueuedRows")(function* (
  rows: ReadonlyArray<StoredQueuedRow>,
  requestedIds: ReadonlyArray<SilanQueuedMessageId> | undefined,
  customContent: string | undefined,
  now: string,
) {
  let selected: ReadonlyArray<StoredQueuedRow>;
  if (requestedIds === undefined) {
    if (rows.length < 2) {
      return yield* new SilanQueueError({ reason: "cannotMerge" });
    }
    selected = rows;
  } else {
    if (requestedIds.length < 2) {
      return yield* new SilanQueueError({ reason: "cannotMerge" });
    }
    const uniqueIds = new Set(requestedIds);
    if (uniqueIds.size !== requestedIds.length) {
      return yield* new SilanQueueError({ reason: "invalidChange" });
    }
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const id of requestedIds) {
      if (!byId.has(id)) {
        return yield* new SilanQueueError({ reason: "itemNotFound" });
      }
    }
    selected = rows.filter((row) => uniqueIds.has(row.id));
  }

  const anchor = selected[0]!;
  const removedSet = new Set(selected.slice(1).map((row) => row.id));

  const content =
    customContent !== undefined
      ? customContent
      : selected
          .map((row) => row.content)
          .filter((text) => /\S/u.test(text))
          .join("\n\n");

  const seenAttachmentIds = new Set<string>();
  const attachments: ChatAttachment[] = [];
  for (const row of selected) {
    for (const attachment of row.attachments ?? []) {
      if (seenAttachmentIds.has(attachment.id)) continue;
      seenAttachmentIds.add(attachment.id);
      attachments.push(attachment);
    }
  }
  if (attachments.length > SILAN_EXECUTION_MAX_TURN_ATTACHMENTS) {
    return yield* new SilanQueueError({ reason: "tooManyAttachments" });
  }
  if (!/\S/u.test(content) && attachments.length === 0) {
    return yield* new SilanQueueError({ reason: "invalidChange" });
  }

  const firstNoteReference = selected.find((row) => row.clientMetadata?.noteReference)
    ?.clientMetadata?.noteReference;
  const baseMetadata = anchor.clientMetadata;
  const clientMetadata: SilanMessageClientMetadataType | undefined =
    baseMetadata || firstNoteReference
      ? {
          ...(baseMetadata?.clientMessageId
            ? { clientMessageId: baseMetadata.clientMessageId }
            : {}),
          ...(baseMetadata?.surface ? { surface: baseMetadata.surface } : {}),
          ...(baseMetadata?.timeZone ? { timeZone: baseMetadata.timeZone } : {}),
          ...(baseMetadata?.uiLocale ? { uiLocale: baseMetadata.uiLocale } : {}),
          ...(firstNoteReference ? { noteReference: firstNoteReference } : {}),
        }
      : undefined;

  let preparedRun: StoredPreparedRun | undefined;
  if (selected.some((row) => row.preparedRun !== undefined)) {
    const seenMaterialIds = new Set<string>();
    const materials: SilanMaterial[] = [];
    const seenAttachmentDigests = new Set<string>();
    const attachmentMaterials: SilanMaterial[] = [];
    let model: string | undefined;
    let reasoningEffort: SilanReasoningEffort | null | undefined;
    for (const row of selected) {
      const run = row.preparedRun;
      if (!run) continue;
      for (const material of run.materials) {
        if (seenMaterialIds.has(material.materialId)) continue;
        seenMaterialIds.add(material.materialId);
        materials.push(material);
      }
      for (const material of run.attachmentMaterials ?? []) {
        const key = `${material.name}\0${material.digest}`;
        if (
          seenAttachmentDigests.has(key) ||
          attachmentMaterials.length >= SILAN_ATTACHMENT_MATERIALS_MAX_COUNT
        ) {
          continue;
        }
        seenAttachmentDigests.add(key);
        attachmentMaterials.push(material);
      }
      if (run.model !== undefined) model = run.model;
      if (run.reasoningEffort !== undefined) reasoningEffort = run.reasoningEffort;
    }
    if (materials.length > SILAN_MATERIAL_MAX_COUNT) {
      return yield* new SilanQueueError({ reason: "tooManyMaterials" });
    }
    preparedRun = {
      materials,
      ...(attachmentMaterials.length > 0 ? { attachmentMaterials } : {}),
      ...(model === undefined ? {} : { model }),
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    };
  }

  const mergedAnchor: StoredQueuedRow = {
    ...anchor,
    revision: SilanRevision.make(anchor.revision + 1),
    content,
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(clientMetadata ? { clientMetadata } : {}),
    ...(preparedRun ? { preparedRun } : {}),
    updatedAt: now < anchor.updatedAt ? anchor.updatedAt : now,
  };
  if (attachments.length === 0) {
    delete (mergedAnchor as { attachments?: ReadonlyArray<ChatAttachment> }).attachments;
  }

  const remaining = rows
    .filter((row) => !removedSet.has(row.id))
    .map((row) => (row.id === anchor.id ? mergedAnchor : row));

  return {
    anchor: mergedAnchor,
    removedIds: [...removedSet],
    remaining,
  };
});

export const findUnreferencedAttachmentPaths = Effect.fn(
  "SilanQueue.findUnreferencedAttachmentPaths",
)(function* (
  sql: SqlClient.SqlClient,
  services: SilanAttachmentServices,
  scope: SilanRunScope,
  candidates: ReadonlyArray<ChatAttachment> | undefined,
) {
  if (!candidates || candidates.length === 0 || !services.config) {
    return [] as ReadonlyArray<string>;
  }
  const referenced = new Set<string>();
  const messageRows = yield* sql<{ readonly attachmentsJson: string }>`
    SELECT attachments_json AS attachmentsJson
    FROM silan_conversation_messages
    WHERE environment_id = ${scope.environmentId}
      AND owner_scope = ${scope.ownerScope}
      AND conversation_id = ${scope.conversationId}
      AND attachments_json IS NOT NULL
  `;
  for (const row of messageRows) {
    for (const attachment of decodeAttachments(row.attachmentsJson)) {
      referenced.add(attachment.id);
    }
  }
  const queueRows = yield* sql<{ readonly attachmentsJson: string }>`
    SELECT attachments_json AS attachmentsJson
    FROM silan_queued_messages
    WHERE environment_id = ${scope.environmentId}
      AND owner_scope = ${scope.ownerScope}
      AND conversation_id = ${scope.conversationId}
      AND attachments_json IS NOT NULL
  `;
  for (const row of queueRows) {
    for (const attachment of decodeAttachments(row.attachmentsJson)) {
      referenced.add(attachment.id);
    }
  }
  const paths: string[] = [];
  for (const attachment of candidates) {
    if (referenced.has(attachment.id)) continue;
    const resolved = AttachmentStore.resolveAttachmentPath({
      attachmentsDir: services.config.attachmentsDir,
      attachment,
    });
    if (resolved) paths.push(resolved);
  }
  return paths;
});
