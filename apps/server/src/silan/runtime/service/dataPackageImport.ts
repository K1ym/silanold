import {
  SILAN_DATA_PACKAGE_SCHEMA_VERSION,
  SilanDataPackageError,
  type SilanImportDataPackageInput,
  type SilanImportDataPackageResult,
} from "@t3tools/contracts/silan/dataPackage";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import {
  SILAN_MEMORY_OFF_LIMITS_CATEGORIES,
  SILAN_MEMORY_RECORDING_KEYS,
  deriveSilanMemoryTier,
  type SilanMemoryScope,
} from "@t3tools/contracts/silan/memory";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { silanFtsTerms } from "../../foundation/SilanFtsTerms.ts";
import type * as SilanStore from "../../foundation/SilanStore.ts";
import type { ServerSettings } from "../../ports/HostPort.ts";
import { extractNoteBlockPlainText } from "../../workspace/noteSearchText.ts";
import { DATA_PACKAGE_SECURITY_METADATA } from "./dataPackageExport.ts";

const decodeUnknownJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeStringArrayJson = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

function decomposeImportScope(
  scope: SilanMemoryScope,
  fallbackConversationId: SilanConversationId | null,
) {
  switch (scope.kind) {
    case "global":
      return {
        scopeKind: "global" as const,
        spaceId: null,
        conversationId: fallbackConversationId,
        botId: null,
      };
    case "space":
      return {
        scopeKind: "space" as const,
        spaceId: scope.spaceId,
        conversationId: fallbackConversationId,
        botId: null,
      };
    case "conversation":
      return {
        scopeKind: "conversation" as const,
        spaceId: scope.spaceId ?? null,
        conversationId: scope.conversationId,
        botId: null,
      };
    case "bot":
      return {
        scopeKind: "bot" as const,
        spaceId: null,
        conversationId: fallbackConversationId,
        botId: scope.botId,
      };
    case "botInSpace":
      return {
        scopeKind: "botInSpace" as const,
        spaceId: scope.spaceId,
        conversationId: fallbackConversationId,
        botId: scope.botId,
      };
  }
}

export function makeImportDataPackage(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly store: SilanStore.SilanStore["Service"];
  readonly settingsService: ServerSettings.ServerSettingsService["Service"] | undefined;
  readonly authorizeClient: (
    caller: SilanStore.SilanCaller,
  ) => Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>;
}) {
  const { sql, store, settingsService, authorizeClient } = deps;

  return Effect.fn("SilanService.importDataPackage")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanImportDataPackageInput,
  ): Effect.fn.Return<
    SilanImportDataPackageResult,
    SilanAccessDeniedError | SilanDataPackageError
  > {
    const owner = yield* authorizeClient(caller);
    const pkg = input.package;
    if (pkg.schemaVersion !== SILAN_DATA_PACKAGE_SCHEMA_VERSION) {
      return yield* new SilanDataPackageError({ reason: "unsupportedVersion" });
    }
    const dryRun = input.dryRun === true;
    const now = DateTime.formatIso(yield* DateTime.now);

    const summary = {
      spaces: { imported: 0, skipped: 0 },
      notePages: { imported: 0, skipped: 0 },
      noteBlocks: { imported: 0, skipped: 0 },
      noteBacklinks: { imported: 0, skipped: 0 },
      conversations: { imported: 0, skipped: 0 },
      messages: { imported: 0, skipped: 0 },
      memories: { imported: 0, skipped: 0 },
      bots: { imported: 0, skipped: 0 },
      botGroups: { imported: 0, skipped: 0 },
      settingsApplied: false,
    };

    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          if (!dryRun) {
            yield* store.ensureScopeState(owner, now);
          }

          // 1. Spaces
          const existingSpaceIds = new Set(
            (yield* sql<{ readonly id: string }>`
                SELECT space_id AS id FROM silan_spaces
                WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
              `).map((r) => r.id),
          );
          for (const space of pkg.spaces) {
            if (existingSpaceIds.has(space.spaceId)) {
              summary.spaces.skipped += 1;
              continue;
            }
            existingSpaceIds.add(space.spaceId);
            summary.spaces.imported += 1;
            if (!dryRun) {
              yield* sql`
                INSERT INTO silan_spaces (
                  environment_id, owner_scope, space_id, author_principal_id, revision,
                  title, goal, progress_summary, blocker, next_step,
                  origin, status, adopted, created_at, updated_at
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, ${space.spaceId},
                  ${owner.principalId}, ${space.revision}, ${space.title}, ${space.goal},
                  ${space.progressSummary}, ${space.blocker}, ${space.nextStep},
                  ${space.origin}, ${space.status}, ${Number(space.adopted)},
                  ${space.createdAt}, ${space.updatedAt}
                )
              `;
            }
          }

          // 2. Conversations
          const existingConvIds = new Set(
            (yield* sql<{ readonly id: string }>`
                SELECT conversation_id AS id FROM silan_conversations
                WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
              `).map((r) => r.id),
          );
          const touchedConvIds = new Set<string>();
          for (const conv of pkg.conversations) {
            if (existingConvIds.has(conv.conversationId)) {
              summary.conversations.skipped += 1;
              continue;
            }
            existingConvIds.add(conv.conversationId);
            summary.conversations.imported += 1;
            if (!dryRun) {
              const seq = yield* store.nextScopeEventSequence(owner, now);
              const createdSeq = Math.max(1, seq);
              yield* sql`
                INSERT INTO silan_conversations (
                  environment_id, conversation_id, owner_scope, created_by_principal_id,
                  title, custom_title, lifecycle, revision, message_count,
                  last_message_at, created_sequence, created_at, updated_at,
                  space_id, kind, bot_id
                ) VALUES (
                  ${owner.environmentId}, ${conv.conversationId}, ${owner.ownerScope},
                  ${owner.principalId}, ${conv.title}, ${Number(conv.customTitle)},
                  ${conv.lifecycle}, ${conv.revision}, 0,
                  NULL, ${createdSeq}, ${conv.createdAt}, ${conv.updatedAt},
                  ${conv.spaceId}, ${conv.kind}, ${conv.botId}
                )
              `;
            }
          }

          // 3. Messages (M143 triggers keep silan_conversation_message_fts in sync)
          const existingMessageKeys = new Set(
            (yield* sql<{ readonly convId: string; readonly msgId: string }>`
                SELECT conversation_id AS convId, message_id AS msgId
                FROM silan_conversation_messages
                WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
              `).map((r) => `${r.convId}\0${r.msgId}`),
          );
          const maxOrdinalByConv = new Map<string, number>();
          for (const row of yield* sql<{ readonly convId: string; readonly maxOrd: number }>`
            SELECT conversation_id AS convId, MAX(ordinal) AS maxOrd
            FROM silan_conversation_messages
            WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
            GROUP BY conversation_id
          `) {
            maxOrdinalByConv.set(row.convId, row.maxOrd);
          }
          for (const msg of pkg.messages) {
            const key = `${msg.conversationId}\0${msg.messageId}`;
            if (existingMessageKeys.has(key) || !existingConvIds.has(msg.conversationId)) {
              summary.messages.skipped += 1;
              continue;
            }
            existingMessageKeys.add(key);
            summary.messages.imported += 1;
            touchedConvIds.add(msg.conversationId);
            if (!dryRun) {
              const seq = Math.max(1, yield* store.nextScopeEventSequence(owner, now));
              const nextOrd = Math.max(
                msg.ordinal,
                (maxOrdinalByConv.get(msg.conversationId) ?? 0) + 1,
              );
              maxOrdinalByConv.set(msg.conversationId, nextOrd);
              yield* sql`
                INSERT INTO silan_conversation_messages (
                  environment_id, owner_scope, conversation_id, message_id,
                  author_principal_id, kind, ordinal, sequence, content,
                  lifecycle, revision, created_at, updated_at
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, ${msg.conversationId},
                  ${msg.messageId}, ${owner.principalId}, 'user', ${nextOrd}, ${seq},
                  ${msg.content}, ${msg.lifecycle}, ${msg.revision},
                  ${msg.createdAt}, ${msg.updatedAt}
                )
              `;
            }
          }
          if (!dryRun && touchedConvIds.size > 0) {
            for (const convId of touchedConvIds) {
              yield* sql`
                UPDATE silan_conversations
                SET
                  message_count = (
                    SELECT COUNT(*) FROM silan_conversation_messages
                    WHERE environment_id = ${owner.environmentId}
                      AND owner_scope = ${owner.ownerScope}
                      AND conversation_id = ${convId}
                      AND lifecycle = 'active'
                  ),
                  last_message_at = (
                    SELECT MAX(created_at) FROM silan_conversation_messages
                    WHERE environment_id = ${owner.environmentId}
                      AND owner_scope = ${owner.ownerScope}
                      AND conversation_id = ${convId}
                      AND lifecycle = 'active'
                  )
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND conversation_id = ${convId}
              `;
            }
          }

          // 4. Notes (pages + blocks + backlinks + FTS sync)
          const existingPageIds = new Set(
            (yield* sql<{ readonly id: string }>`
                SELECT object_id AS id FROM silan_note_pages
                WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
              `).map((r) => r.id),
          );
          const activePageIds = new Set<string>(
            (yield* sql<{ readonly id: string }>`
                SELECT object_id AS id FROM silan_work_objects
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND lifecycle = 'active'
              `).map((r) => r.id),
          );
          for (const page of pkg.notes.pages) {
            if (existingPageIds.has(page.objectId)) {
              summary.notePages.skipped += 1;
              continue;
            }
            existingPageIds.add(page.objectId);
            if (page.lifecycle === "active") activePageIds.add(page.objectId);
            summary.notePages.imported += 1;
            if (!dryRun) {
              yield* sql`
                INSERT INTO silan_work_objects (
                  environment_id, owner_scope, object_id, kind, revision, lifecycle,
                  read_only, created_at, updated_at, created_actor, updated_actor,
                  has_other_actor, space_id
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, ${page.objectId}, 'note',
                  ${page.revision}, ${page.lifecycle}, ${Number(page.readOnly)},
                  ${page.createdAt}, ${page.updatedAt}, ${page.createdActor},
                  ${page.updatedActor}, ${Number(page.hasOtherActor)}, ${page.spaceId}
                )
              `;
              yield* sql`
                INSERT INTO silan_note_pages (
                  environment_id, owner_scope, object_id, page_json
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, ${page.objectId}, ${page.pageJson}
                )
              `;
            }
          }

          const existingBlockKeys = new Set(
            (yield* sql<{ readonly objId: string; readonly blkId: string }>`
                SELECT object_id AS objId, block_id AS blkId FROM silan_note_blocks
                WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
              `).map((r) => `${r.objId}\0${r.blkId}`),
          );
          for (const block of pkg.notes.blocks) {
            const key = `${block.objectId}\0${block.blockId}`;
            if (existingBlockKeys.has(key) || !existingPageIds.has(block.objectId)) {
              summary.noteBlocks.skipped += 1;
              continue;
            }
            existingBlockKeys.add(key);
            summary.noteBlocks.imported += 1;
            if (!dryRun) {
              yield* sql`
                INSERT INTO silan_note_blocks (
                  environment_id, owner_scope, object_id, block_id, revision,
                  parent_id, block_json, created_actor, updated_actor
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, ${block.objectId},
                  ${block.blockId}, ${block.revision}, ${block.parentId},
                  ${block.blockJson}, ${block.createdActor}, ${block.updatedActor}
                )
              `;
              if (block.blockJson !== null && activePageIds.has(block.objectId)) {
                const parsed = decodeUnknownJson(block.blockJson);
                if (Option.isSome(parsed)) {
                  const plainText = extractNoteBlockPlainText(parsed.value);
                  const tokens = plainText.length > 0 ? silanFtsTerms(plainText).join(" ") : "";
                  if (tokens.length > 0) {
                    const [inserted] = yield* sql<{ readonly position: number }>`
                      INSERT INTO silan_note_block_search (
                        environment_id, owner_scope, object_id, block_id, plain_text
                      ) VALUES (
                        ${owner.environmentId}, ${owner.ownerScope}, ${block.objectId},
                        ${block.blockId}, ${plainText}
                      ) RETURNING position
                    `;
                    if (inserted) {
                      yield* sql`
                        INSERT INTO silan_note_block_fts (
                          rowid, tokens, environment_id, owner_scope, object_id, block_id
                        ) VALUES (
                          ${inserted.position}, ${tokens}, ${owner.environmentId},
                          ${owner.ownerScope}, ${block.objectId}, ${block.blockId}
                        )
                      `;
                    }
                  }
                }
              }
            }
          }

          const existingBacklinkKeys = new Set(
            (yield* sql<{ readonly s: string; readonly b: string; readonly t: string }>`
                SELECT source_object_id AS s, source_block_id AS b, target_object_id AS t
                FROM silan_note_links
                WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
              `).map((r) => `${r.s}\0${r.b}\0${r.t}`),
          );
          for (const link of pkg.notes.backlinks) {
            const key = `${link.sourceObjectId}\0${link.sourceBlockId}\0${link.targetObjectId}`;
            if (existingBacklinkKeys.has(key) || !existingPageIds.has(link.sourceObjectId)) {
              summary.noteBacklinks.skipped += 1;
              continue;
            }
            existingBacklinkKeys.add(key);
            summary.noteBacklinks.imported += 1;
            if (!dryRun) {
              yield* sql`
                INSERT INTO silan_note_links (
                  environment_id, owner_scope, source_object_id, source_block_id,
                  target_object_id, excerpt
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, ${link.sourceObjectId},
                  ${link.sourceBlockId}, ${link.targetObjectId}, ${link.excerpt}
                )
              `;
            }
          }

          // 5. Memories (with M141 provenance tier consistency + FTS sync)
          const existingMemoryIds = new Set(
            (yield* sql<{ readonly id: string }>`
                SELECT memory_id AS id FROM silan_memory_entries
                WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
              `).map((r) => r.id),
          );
          for (const mem of pkg.memories) {
            if (existingMemoryIds.has(mem.memoryId)) {
              summary.memories.skipped += 1;
              continue;
            }
            const scopeCols = decomposeImportScope(mem.scope, mem.conversationId);
            const authorId =
              mem.authorKind === "user"
                ? owner.principalId
                : mem.authorKind === "bot"
                  ? (mem.authorBotId ?? null)
                  : null;
            if (mem.authorKind === "bot" && authorId === null) {
              summary.memories.skipped += 1;
              continue;
            }
            const tier = deriveSilanMemoryTier({
              origin: mem.origin,
              authorKind: mem.authorKind,
              confirmed: mem.confirmed,
            });
            existingMemoryIds.add(mem.memoryId);
            summary.memories.imported += 1;
            if (!dryRun) {
              const tagsJson =
                mem.tags && mem.tags.length > 0 ? encodeStringArrayJson(mem.tags) : null;
              const [inserted] = yield* sql<{ readonly position: number }>`
                INSERT INTO silan_memory_entries (
                  environment_id, owner_scope, memory_id, lineage_id, revision,
                  scope_kind, space_id, conversation_id, bot_id,
                  kind, origin, author_kind, author_id, author_thread_id,
                  status, tier, sensitivity, confirmed, pinned,
                  summary, body, tags_json, rule_key, rule_value, context_use,
                  inference_category, evidence_quote,
                  valid_from, valid_until, expires_at,
                  created_at, updated_at
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, ${mem.memoryId}, ${mem.lineageId},
                  ${mem.revision}, ${scopeCols.scopeKind}, ${scopeCols.spaceId},
                  ${scopeCols.conversationId}, ${scopeCols.botId},
                  ${mem.kind}, ${mem.origin}, ${mem.authorKind}, ${authorId}, NULL,
                  ${mem.status}, ${tier}, ${mem.sensitivity}, ${Number(mem.confirmed)},
                  ${Number(mem.pinned)}, ${mem.summary}, ${mem.body}, ${tagsJson},
                  ${mem.ruleKey ?? null}, ${mem.ruleValue ?? null}, ${mem.contextUse ?? null},
                  ${mem.inferenceCategory ?? null}, ${mem.evidenceQuote},
                  ${mem.validFrom}, ${mem.validUntil}, ${mem.expiresAt},
                  ${mem.createdAt}, ${mem.updatedAt}
                ) RETURNING position
              `;
              if (inserted && mem.status === "active" && mem.kind !== "workingRule") {
                const bodyText =
                  mem.tags && mem.tags.length > 0 ? `${mem.body} ${mem.tags.join(" ")}` : mem.body;
                yield* sql`
                  INSERT INTO silan_memory_entry_fts (
                    rowid, tokens, summary_tokens, environment_id, owner_scope, memory_id,
                    scope_kind, space_id, conversation_id, bot_id, kind, origin, sensitivity, updated_at
                  ) VALUES (
                    ${inserted.position},
                    ${silanFtsTerms(bodyText).join(" ")},
                    ${silanFtsTerms(mem.summary).join(" ")},
                    ${owner.environmentId},
                    ${owner.ownerScope},
                    ${mem.memoryId},
                    ${scopeCols.scopeKind},
                    ${scopeCols.spaceId},
                    ${scopeCols.conversationId},
                    ${scopeCols.botId},
                    ${mem.kind},
                    ${mem.origin},
                    ${mem.sensitivity},
                    ${mem.updatedAt}
                  )
                `;
              }
            }
          }

          // 6. Bots & Bot Groups
          const existingBotIds = new Set(
            (yield* sql<{ readonly id: string }>`
                SELECT bot_id AS id FROM silan_bots
                WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
              `).map((r) => r.id),
          );
          for (const bot of pkg.bots) {
            if (existingBotIds.has(bot.botId)) {
              summary.bots.skipped += 1;
              continue;
            }
            existingBotIds.add(bot.botId);
            summary.bots.imported += 1;
            if (!dryRun) {
              yield* sql`
                INSERT INTO silan_bots (
                  environment_id, owner_scope, bot_id, revision, lifecycle, tenancy,
                  category_id, leave_at_ms, sort_order, consecutive_failures,
                  bot_json, direct_conversation_id, created_at, updated_at
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, ${bot.botId}, ${bot.revision},
                  ${bot.lifecycle}, ${bot.tenancy}, ${bot.categoryId}, ${bot.leaveAtMs},
                  ${bot.sortOrder}, 0, ${bot.botJson}, ${bot.directConversationId},
                  ${bot.createdAt}, ${bot.updatedAt}
                )
              `;
            }
          }

          const existingGroupIds = new Set(
            (yield* sql<{ readonly id: string }>`
                SELECT group_id AS id FROM silan_bot_groups
                WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
              `).map((r) => r.id),
          );
          for (const group of pkg.botGroups) {
            if (existingGroupIds.has(group.groupId)) {
              summary.botGroups.skipped += 1;
              continue;
            }
            existingGroupIds.add(group.groupId);
            summary.botGroups.imported += 1;
            if (!dryRun) {
              yield* sql`
                INSERT INTO silan_bot_groups (
                  environment_id, owner_scope, group_id, revision, lifecycle,
                  project_id, conversation_id, group_json, created_at, updated_at
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, ${group.groupId}, ${group.revision},
                  ${group.lifecycle}, ${group.projectId}, ${group.conversationId},
                  ${group.groupJson}, ${group.createdAt}, ${group.updatedAt}
                )
              `;
            }
          }

          // 7. Non-secret workspace settings (off-limits categories)
          if (!dryRun && pkg.settings.offLimitsCategories.length > 0) {
            for (const category of pkg.settings.offLimitsCategories) {
              const ruleKey = SILAN_MEMORY_RECORDING_KEYS[category];
              yield* sql`
                INSERT INTO silan_memory_suppressions (
                  environment_id, owner_scope, scope_kind, scope_id, rule_key,
                  mode, evidence_cutoff_sequence, created_at, updated_at
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, 'global', '', ${ruleKey},
                  'block', 0, ${now}, ${now}
                )
                ON CONFLICT (environment_id, owner_scope, scope_kind, scope_id, rule_key)
                DO UPDATE SET mode = 'block', updated_at = ${now}
              `;
            }
            summary.settingsApplied = true;
          }
        }),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new SilanDataPackageError({
              reason: "failed",
              detail: cause instanceof Error ? cause.message : String(cause),
            }),
        ),
      );

    if (!dryRun && settingsService) {
      const currentSettings = yield* settingsService.getSettings.pipe(
        Effect.orElseSucceed(() => undefined),
      );
      if (currentSettings) {
        const mergedOffLimits = SILAN_MEMORY_OFF_LIMITS_CATEGORIES.filter(
          (cat) =>
            currentSettings.silanMemoryOffLimitsCategories.includes(cat) ||
            pkg.settings.offLimitsCategories.includes(cat),
        );
        yield* settingsService
          .updateSettings({
            silanMemoryOffLimitsCategories: mergedOffLimits,
            ...(pkg.settings.memoryConsolidation
              ? { silanMemoryConsolidation: pkg.settings.memoryConsolidation }
              : {}),
          })
          .pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                summary.settingsApplied = true;
              }),
            ),
            Effect.ignore,
          );
      }
    }

    return {
      dryRun,
      applied: !dryRun,
      security: DATA_PACKAGE_SECURITY_METADATA,
      summary,
    };
  });
}
