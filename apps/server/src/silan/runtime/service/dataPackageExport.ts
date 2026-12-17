import { IsoDateTime } from "@t3tools/contracts";
import {
  SILAN_DATA_PACKAGE_SCHEMA_VERSION,
  type SilanDataPackageBot,
  type SilanDataPackageBotGroup,
  type SilanDataPackageConversation,
  type SilanDataPackageError,
  type SilanDataPackageMemory,
  type SilanDataPackageMessage,
  type SilanDataPackageNoteBacklink,
  type SilanDataPackageNoteBlock,
  type SilanDataPackageNotePage,
  type SilanDataPackageSecurityMetadata,
  type SilanDataPackageSpace,
  type SilanExportDataPackageResult,
} from "@t3tools/contracts/silan/dataPackage";
import {
  SilanBotId,
  SilanConversationId,
  type SilanConversationKind,
  SilanLifecycle,
  SilanMemoryId,
  SilanMessageId,
  SilanNoteBlockId,
  SilanRevision,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type {
  SilanInferenceCategory,
  SilanWorkingRuleKey,
  SilanWorkingRuleValue,
} from "@t3tools/contracts/silan/inference";
import {
  SILAN_MEMORY_OFF_LIMITS_CATEGORIES,
  SILAN_MEMORY_RECORDING_KEYS,
  type SilanMemoryAuthorKind,
  type SilanMemoryContextUse,
  type SilanMemoryEntryKind,
  type SilanMemoryEntryOrigin,
  type SilanMemoryOffLimitsCategory,
  type SilanMemoryProvenanceTier,
  type SilanMemoryScope,
  type SilanMemoryScopeKind,
  type SilanMemorySensitivity,
  type SilanMemoryStatus,
} from "@t3tools/contracts/silan/memory";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import type { SilanSpaceStatus } from "@t3tools/contracts/silan/spaces";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import type * as SilanStore from "../../foundation/SilanStore.ts";
import type { ServerSettings } from "../../ports/HostPort.ts";

const decodeStringArrayJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);

export const DATA_PACKAGE_SECURITY_METADATA: SilanDataPackageSecurityMetadata = {
  secretsExcluded: true,
  secretsEncrypted: true,
  mainDatabaseEncrypted: false,
};

const REVERSE_OFF_LIMITS_KEY = new Map<string, SilanMemoryOffLimitsCategory>(
  SILAN_MEMORY_OFF_LIMITS_CATEGORIES.map((category) => [
    SILAN_MEMORY_RECORDING_KEYS[category],
    category,
  ]),
);

function scopeFromColumns(row: {
  readonly scopeKind: SilanMemoryScopeKind;
  readonly spaceId: string | null;
  readonly conversationId: string | null;
  readonly botId: string | null;
}): SilanMemoryScope {
  switch (row.scopeKind) {
    case "global":
      return { kind: "global" };
    case "space":
      return { kind: "space", spaceId: SilanSpaceId.make(row.spaceId!) };
    case "conversation":
      return {
        kind: "conversation",
        conversationId: SilanConversationId.make(row.conversationId!),
        ...(row.spaceId !== null ? { spaceId: SilanSpaceId.make(row.spaceId) } : {}),
      };
    case "bot":
      return { kind: "bot", botId: SilanBotId.make(row.botId!) };
    case "botInSpace":
      return {
        kind: "botInSpace",
        botId: SilanBotId.make(row.botId!),
        spaceId: SilanSpaceId.make(row.spaceId!),
      };
  }
}

export function makeExportDataPackage(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly settingsService: ServerSettings.ServerSettingsService["Service"] | undefined;
  readonly authorizeClient: (
    caller: SilanStore.SilanCaller,
  ) => Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>;
}) {
  const { sql, settingsService, authorizeClient } = deps;

  const readOffLimitsCategories = Effect.fn("SilanDataPackage.readOffLimitsCategories")(function* (
    owner: SilanStore.SilanOwner,
  ) {
    const suppressionRows = yield* sql<{ readonly ruleKey: string }>`
        SELECT rule_key AS ruleKey
        FROM silan_memory_suppressions
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND scope_kind = 'global'
          AND mode = 'block'
      `.pipe(Effect.orDie);
    const set = new Set<SilanMemoryOffLimitsCategory>();
    for (const row of suppressionRows) {
      const category = REVERSE_OFF_LIMITS_KEY.get(row.ruleKey);
      if (category) set.add(category);
    }
    if (settingsService) {
      const settings = yield* settingsService.getSettings.pipe(
        Effect.orElseSucceed(() => undefined),
      );
      for (const category of settings?.silanMemoryOffLimitsCategories ?? []) {
        set.add(category);
      }
    }
    return SILAN_MEMORY_OFF_LIMITS_CATEGORIES.filter((cat) => set.has(cat));
  });

  return Effect.fn("SilanService.exportDataPackage")(function* (
    caller: SilanStore.SilanCaller,
  ): Effect.fn.Return<
    SilanExportDataPackageResult,
    SilanAccessDeniedError | SilanDataPackageError
  > {
    const owner = yield* authorizeClient(caller);
    const exportedAt = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));

    const spaceRows = yield* sql<{
      readonly spaceId: string;
      readonly revision: number;
      readonly title: string;
      readonly goal: string;
      readonly progressSummary: string | null;
      readonly blocker: string | null;
      readonly nextStep: string | null;
      readonly origin: "userStated" | "silanInferred";
      readonly status: SilanSpaceStatus;
      readonly adopted: number;
      readonly createdAt: string;
      readonly updatedAt: string;
    }>`
      SELECT
        space_id AS spaceId, revision, title, goal,
        progress_summary AS progressSummary, blocker, next_step AS nextStep,
        origin, status, adopted, created_at AS createdAt, updated_at AS updatedAt
      FROM silan_spaces
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
      ORDER BY position ASC
    `.pipe(Effect.orDie);

    const spaces: SilanDataPackageSpace[] = spaceRows.map((row) => ({
      spaceId: SilanSpaceId.make(row.spaceId),
      revision: SilanRevision.make(row.revision),
      title: row.title,
      goal: row.goal,
      progressSummary: row.progressSummary,
      blocker: row.blocker,
      nextStep: row.nextStep,
      origin: row.origin,
      status: row.status,
      adopted: row.adopted === 1,
      createdAt: IsoDateTime.make(row.createdAt),
      updatedAt: IsoDateTime.make(row.updatedAt),
    }));

    const notePageRows = yield* sql<{
      readonly objectId: string;
      readonly spaceId: string | null;
      readonly lifecycle: "active" | "archived" | "trashed" | "deleted";
      readonly revision: number;
      readonly readOnly: number;
      readonly createdActor: "client" | "silan";
      readonly updatedActor: "client" | "silan";
      readonly hasOtherActor: number;
      readonly pageJson: string;
      readonly createdAt: string;
      readonly updatedAt: string;
    }>`
      SELECT
        o.object_id AS objectId,
        o.space_id AS spaceId,
        o.lifecycle AS lifecycle,
        o.revision AS revision,
        o.read_only AS readOnly,
        o.created_actor AS createdActor,
        o.updated_actor AS updatedActor,
        o.has_other_actor AS hasOtherActor,
        p.page_json AS pageJson,
        o.created_at AS createdAt,
        o.updated_at AS updatedAt
      FROM silan_note_pages p
      JOIN silan_work_objects o USING (environment_id, owner_scope, object_id)
      WHERE p.environment_id = ${owner.environmentId}
        AND p.owner_scope = ${owner.ownerScope}
        AND o.lifecycle <> 'deleted'
      ORDER BY o.created_at ASC, o.object_id ASC
    `.pipe(Effect.orDie);

    const pages: SilanDataPackageNotePage[] = notePageRows.map((row) => ({
      objectId: SilanWorkObjectId.make(row.objectId),
      spaceId: row.spaceId === null ? null : SilanSpaceId.make(row.spaceId),
      lifecycle: row.lifecycle,
      revision: SilanRevision.make(row.revision),
      readOnly: row.readOnly === 1,
      createdActor: row.createdActor,
      updatedActor: row.updatedActor,
      hasOtherActor: row.hasOtherActor === 1,
      pageJson: row.pageJson,
      createdAt: IsoDateTime.make(row.createdAt),
      updatedAt: IsoDateTime.make(row.updatedAt),
    }));

    const exportedNoteIds = new Set(pages.map((p) => p.objectId));
    const noteBlockRows =
      exportedNoteIds.size > 0
        ? yield* sql<{
            readonly objectId: string;
            readonly blockId: string;
            readonly parentId: string | null;
            readonly revision: number;
            readonly blockJson: string | null;
            readonly createdActor: "client" | "silan";
            readonly updatedActor: "client" | "silan";
          }>`
            SELECT
              object_id AS objectId,
              block_id AS blockId,
              parent_id AS parentId,
              revision,
              block_json AS blockJson,
              created_actor AS createdActor,
              updated_actor AS updatedActor
            FROM silan_note_blocks
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND block_json IS NOT NULL
              AND object_id IN ${sql.in([...exportedNoteIds])}
            ORDER BY object_id ASC, block_id ASC
          `.pipe(Effect.orDie)
        : [];

    const blocks: SilanDataPackageNoteBlock[] = noteBlockRows.map((row) => ({
      objectId: SilanWorkObjectId.make(row.objectId),
      blockId: SilanNoteBlockId.make(row.blockId),
      parentId: row.parentId,
      revision: SilanRevision.make(row.revision),
      blockJson: row.blockJson,
      createdActor: row.createdActor,
      updatedActor: row.updatedActor,
    }));

    const backlinkRows =
      exportedNoteIds.size > 0
        ? yield* sql<{
            readonly sourceObjectId: string;
            readonly sourceBlockId: string;
            readonly targetObjectId: string;
            readonly excerpt: string;
          }>`
            SELECT
              source_object_id AS sourceObjectId,
              source_block_id AS sourceBlockId,
              target_object_id AS targetObjectId,
              excerpt
            FROM silan_note_links
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND source_object_id IN ${sql.in([...exportedNoteIds])}
            ORDER BY source_object_id ASC, source_block_id ASC, target_object_id ASC
          `.pipe(Effect.orDie)
        : [];

    const backlinks: SilanDataPackageNoteBacklink[] = backlinkRows.map((row) => ({
      sourceObjectId: SilanWorkObjectId.make(row.sourceObjectId),
      sourceBlockId: SilanNoteBlockId.make(row.sourceBlockId),
      targetObjectId: SilanWorkObjectId.make(row.targetObjectId),
      excerpt: row.excerpt,
    }));

    const convRows = yield* sql<{
      readonly conversationId: string;
      readonly spaceId: string | null;
      readonly title: string | null;
      readonly customTitle: number;
      readonly lifecycle: typeof SilanLifecycle.Type;
      readonly revision: number;
      readonly kind: SilanConversationKind;
      readonly botId: string | null;
      readonly createdAt: string;
      readonly updatedAt: string;
    }>`
      SELECT
        conversation_id AS conversationId,
        space_id AS spaceId,
        title,
        custom_title AS customTitle,
        lifecycle,
        revision,
        kind,
        bot_id AS botId,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM silan_conversations
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
      ORDER BY created_at ASC, conversation_id ASC
    `.pipe(Effect.orDie);

    const conversations: SilanDataPackageConversation[] = convRows.map((row) => ({
      conversationId: SilanConversationId.make(row.conversationId),
      spaceId: row.spaceId === null ? null : SilanSpaceId.make(row.spaceId),
      title: row.title,
      customTitle: row.customTitle === 1,
      lifecycle: row.lifecycle,
      revision: SilanRevision.make(row.revision),
      kind: row.kind,
      botId: row.botId === null ? null : SilanBotId.make(row.botId),
      createdAt: IsoDateTime.make(row.createdAt),
      updatedAt: IsoDateTime.make(row.updatedAt),
    }));

    const messageRows = yield* sql<{
      readonly conversationId: string;
      readonly messageId: string;
      readonly kind: "user";
      readonly ordinal: number;
      readonly content: string;
      readonly lifecycle: typeof SilanLifecycle.Type;
      readonly revision: number;
      readonly createdAt: string;
      readonly updatedAt: string;
    }>`
      SELECT
        conversation_id AS conversationId,
        message_id AS messageId,
        kind,
        ordinal,
        content,
        lifecycle,
        revision,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM silan_conversation_messages
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
      ORDER BY conversation_id ASC, ordinal ASC
    `.pipe(Effect.orDie);

    const messages: SilanDataPackageMessage[] = messageRows.map((row) => ({
      conversationId: SilanConversationId.make(row.conversationId),
      messageId: SilanMessageId.make(row.messageId),
      kind: row.kind,
      ordinal: row.ordinal,
      content: row.content,
      lifecycle: row.lifecycle,
      revision: SilanRevision.make(row.revision),
      createdAt: IsoDateTime.make(row.createdAt),
      updatedAt: IsoDateTime.make(row.updatedAt),
    }));

    const memoryRows = yield* sql<{
      readonly memoryId: string;
      readonly lineageId: string;
      readonly revision: number;
      readonly scopeKind: SilanMemoryScopeKind;
      readonly spaceId: string | null;
      readonly conversationId: string | null;
      readonly botId: string | null;
      readonly kind: SilanMemoryEntryKind;
      readonly origin: SilanMemoryEntryOrigin;
      readonly authorKind: SilanMemoryAuthorKind;
      readonly authorId: string | null;
      readonly status: SilanMemoryStatus;
      readonly tier: SilanMemoryProvenanceTier;
      readonly sensitivity: SilanMemorySensitivity;
      readonly confirmed: number;
      readonly pinned: number;
      readonly summary: string;
      readonly body: string;
      readonly tagsJson: string | null;
      readonly ruleKey: SilanWorkingRuleKey | null;
      readonly ruleValue: SilanWorkingRuleValue | null;
      readonly contextUse: SilanMemoryContextUse | null;
      readonly inferenceCategory: SilanInferenceCategory | null;
      readonly evidenceQuote: string | null;
      readonly validFrom: string;
      readonly validUntil: string | null;
      readonly expiresAt: string | null;
      readonly createdAt: string;
      readonly updatedAt: string;
    }>`
      SELECT
        memory_id AS memoryId, lineage_id AS lineageId, revision,
        scope_kind AS scopeKind, space_id AS spaceId, conversation_id AS conversationId, bot_id AS botId,
        kind, origin, author_kind AS authorKind, author_id AS authorId, status, tier, sensitivity,
        confirmed, pinned, summary, body, tags_json AS tagsJson,
        rule_key AS ruleKey, rule_value AS ruleValue, context_use AS contextUse,
        inference_category AS inferenceCategory, evidence_quote AS evidenceQuote,
        valid_from AS validFrom, valid_until AS validUntil, expires_at AS expiresAt,
        created_at AS createdAt, updated_at AS updatedAt
      FROM silan_memory_entries
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND status = 'active'
      ORDER BY position ASC
    `.pipe(Effect.orDie);

    const memories: SilanDataPackageMemory[] = memoryRows.map((row) => {
      const parsedTags = row.tagsJson ? decodeStringArrayJson(row.tagsJson) : Option.none();
      const tags =
        Option.isSome(parsedTags) && parsedTags.value.length > 0 ? parsedTags.value : undefined;
      return {
        memoryId: SilanMemoryId.make(row.memoryId),
        lineageId: SilanMemoryId.make(row.lineageId),
        revision: SilanRevision.make(row.revision),
        scope: scopeFromColumns(row),
        conversationId:
          row.conversationId === null ? null : SilanConversationId.make(row.conversationId),
        kind: row.kind,
        origin: row.origin,
        authorKind: row.authorKind,
        ...(row.authorKind === "bot" && row.authorId !== null
          ? { authorBotId: SilanBotId.make(row.authorId) }
          : {}),
        status: row.status,
        tier: row.tier,
        sensitivity: row.sensitivity,
        confirmed: row.confirmed === 1,
        pinned: row.pinned === 1,
        summary: row.summary,
        body: row.body,
        ...(tags ? { tags } : {}),
        ...(row.ruleKey !== null ? { ruleKey: row.ruleKey } : {}),
        ...(row.ruleValue !== null ? { ruleValue: row.ruleValue } : {}),
        ...(row.contextUse !== null ? { contextUse: row.contextUse } : {}),
        ...(row.inferenceCategory !== null ? { inferenceCategory: row.inferenceCategory } : {}),
        evidenceQuote: row.evidenceQuote,
        validFrom: IsoDateTime.make(row.validFrom),
        validUntil: row.validUntil === null ? null : IsoDateTime.make(row.validUntil),
        expiresAt: row.expiresAt === null ? null : IsoDateTime.make(row.expiresAt),
        createdAt: IsoDateTime.make(row.createdAt),
        updatedAt: IsoDateTime.make(row.updatedAt),
      };
    });

    const botRows = yield* sql<{
      readonly botId: string;
      readonly revision: number;
      readonly lifecycle: "proposed" | "active" | "paused" | "archived";
      readonly tenancy: "permanent" | "temporary";
      readonly categoryId: string | null;
      readonly leaveAtMs: number | null;
      readonly sortOrder: number;
      readonly directConversationId: string | null;
      readonly botJson: string;
      readonly createdAt: string;
      readonly updatedAt: string;
    }>`
      SELECT
        bot_id AS botId, revision, lifecycle, tenancy, category_id AS categoryId,
        leave_at_ms AS leaveAtMs, sort_order AS sortOrder,
        direct_conversation_id AS directConversationId, bot_json AS botJson,
        created_at AS createdAt, updated_at AS updatedAt
      FROM silan_bots
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
      ORDER BY sort_order ASC, bot_id ASC
    `.pipe(Effect.orDie);

    const bots: SilanDataPackageBot[] = botRows.map((row) => ({
      botId: SilanBotId.make(row.botId),
      revision: SilanRevision.make(row.revision),
      lifecycle: row.lifecycle,
      tenancy: row.tenancy,
      categoryId: row.categoryId,
      leaveAtMs: row.leaveAtMs,
      sortOrder: row.sortOrder,
      directConversationId:
        row.directConversationId === null
          ? null
          : SilanConversationId.make(row.directConversationId),
      botJson: row.botJson,
      createdAt: IsoDateTime.make(row.createdAt),
      updatedAt: IsoDateTime.make(row.updatedAt),
    }));

    const botGroupRows = yield* sql<{
      readonly groupId: string;
      readonly revision: number;
      readonly lifecycle: typeof SilanLifecycle.Type;
      readonly projectId: string | null;
      readonly conversationId: string | null;
      readonly groupJson: string;
      readonly createdAt: string;
      readonly updatedAt: string;
    }>`
      SELECT
        group_id AS groupId, revision, lifecycle, project_id AS projectId,
        conversation_id AS conversationId, group_json AS groupJson,
        created_at AS createdAt, updated_at AS updatedAt
      FROM silan_bot_groups
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
      ORDER BY created_at ASC, group_id ASC
    `.pipe(Effect.orDie);

    const botGroups: SilanDataPackageBotGroup[] = botGroupRows.map((row) => ({
      groupId: row.groupId,
      revision: SilanRevision.make(row.revision),
      lifecycle: row.lifecycle,
      projectId: row.projectId,
      conversationId:
        row.conversationId === null ? null : SilanConversationId.make(row.conversationId),
      groupJson: row.groupJson,
      createdAt: IsoDateTime.make(row.createdAt),
      updatedAt: IsoDateTime.make(row.updatedAt),
    }));

    const offLimitsCategories = yield* readOffLimitsCategories(owner);
    const serverSettings = settingsService
      ? yield* settingsService.getSettings.pipe(Effect.orElseSucceed(() => undefined))
      : undefined;

    return {
      package: {
        schemaVersion: SILAN_DATA_PACKAGE_SCHEMA_VERSION,
        exportedAt,
        security: DATA_PACKAGE_SECURITY_METADATA,
        spaces,
        notes: { pages, blocks, backlinks },
        conversations,
        messages,
        memories,
        bots,
        botGroups,
        settings: {
          offLimitsCategories,
          ...(serverSettings
            ? {
                memoryConsolidation: {
                  llmEnabled: serverSettings.silanMemoryConsolidation.llmEnabled,
                  dailyMaxCalls: serverSettings.silanMemoryConsolidation.dailyMaxCalls,
                  dailyMaxTokens: serverSettings.silanMemoryConsolidation.dailyMaxTokens,
                  dailyMaxCostUsd: serverSettings.silanMemoryConsolidation.dailyMaxCostUsd,
                },
              }
            : {}),
        },
      },
      counts: {
        spaces: spaces.length,
        notePages: pages.length,
        noteBlocks: blocks.length,
        noteBacklinks: backlinks.length,
        conversations: conversations.length,
        messages: messages.length,
        memories: memories.length,
        bots: bots.length,
        botGroups: botGroups.length,
      },
    };
  });
}
