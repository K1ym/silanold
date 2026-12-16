import {
  SilanRevision,
  type SilanConversationId,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { FICTION_TAG } from "./recordingPolicy.ts";
import type { SilanMemoryStoreShared } from "./shared.ts";
import {
  decomposeScope,
  entryFromRow,
  type EntryRow,
  type SilanMemoryOwner,
  type SilanMemoryStoreDeps,
} from "./types.ts";

export interface SilanEvacuateConversationMemoriesInput {
  readonly conversationId: SilanConversationId;
  readonly spaceId: SilanSpaceId | null;
  readonly now?: string | undefined;
}

export interface SilanEvacuateConversationMemoriesResult {
  readonly entries: ReadonlyArray<SilanMemoryEntry>;
  readonly rehomedActive: number;
  readonly rehomedCandidates: number;
}

// Deterministic archive evacuation (no model calls): before a conversation is
// archived, its candidates plus active rows that are stated/claimed, confirmed,
// or still time-valid are re-homed to the parent space — or global — so
// archiving never buries them. Re-homed rows drop `pinned`.
export function makeMemoryStoreArchiveEvacuation(
  { sql }: SilanMemoryStoreDeps,
  shared: SilanMemoryStoreShared,
) {
  const { columns, scoped } = shared;

  const evacuateConversationMemories = Effect.fn("SilanMemoryStore.evacuateConversationMemories")(
    function* (
      owner: SilanMemoryOwner,
      input: SilanEvacuateConversationMemoriesInput,
    ): Effect.fn.Return<SilanEvacuateConversationMemoriesResult> {
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const rows = yield* sql<EntryRow>`
      SELECT ${columns}
      FROM silan_memory_entries e
      WHERE ${scoped(owner)}
        AND e.scope_kind = 'conversation'
        AND e.conversation_id = ${input.conversationId}
        AND NOT EXISTS (SELECT 1 FROM json_each(e.tags_json) WHERE value = ${FICTION_TAG})
        AND (
          e.status = 'candidate'
          OR (
            e.status = 'active'
            AND (
              e.tier IN ('stated', 'claimed')
              OR e.confirmed = 1
              OR (e.valid_until IS NOT NULL AND e.valid_until > ${now})
              OR (e.expires_at IS NOT NULL AND e.expires_at > ${now})
            )
          )
        )
      ORDER BY e.position ASC
    `.pipe(Effect.orDie);
      if (rows.length === 0) {
        return { entries: [], rehomedActive: 0, rehomedCandidates: 0 };
      }

      const scopeCols = decomposeScope(
        input.spaceId === null ? { kind: "global" } : { kind: "space", spaceId: input.spaceId },
        null,
      );
      const entries: SilanMemoryEntry[] = [];
      let rehomedActive = 0;
      let rehomedCandidates = 0;
      for (const row of rows) {
        const nextRevision = SilanRevision.make(row.revision + 1);
        yield* sql`
        UPDATE silan_memory_entries
        SET
          scope_kind = ${scopeCols.scopeKind},
          space_id = ${scopeCols.spaceId},
          conversation_id = ${scopeCols.conversationId},
          bot_id = ${scopeCols.botId},
          pinned = 0,
          revision = ${nextRevision},
          updated_at = ${now}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
        const entry = entryFromRow({
          ...row,
          scopeKind: scopeCols.scopeKind,
          spaceId: scopeCols.spaceId,
          conversationId: scopeCols.conversationId,
          botId: scopeCols.botId,
          pinned: 0,
          revision: nextRevision,
          updatedAt: now,
        });
        yield* shared.upsertFts(row.position, entry);
        yield* sql`
        INSERT OR IGNORE INTO silan_memory_transitions (
          environment_id, owner_scope, memory_id, lineage_id,
          from_memory_id, from_summary, user_said, changed_at
        ) VALUES (
          ${owner.environmentId}, ${owner.ownerScope}, ${row.id}, ${row.lineageId},
          ${row.id}, ${row.summary}, NULL, ${now}
        )
      `.pipe(Effect.orDie);
        entries.push(entry);
        if (row.status === "candidate") {
          rehomedCandidates += 1;
        } else {
          rehomedActive += 1;
        }
      }
      return { entries, rehomedActive, rehomedCandidates };
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  return { evacuateConversationMemories };
}
