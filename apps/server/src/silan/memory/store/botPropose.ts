import { ThreadId } from "@t3tools/contracts";
import { SilanWorkId } from "@t3tools/contracts/silan/delegation";
import {
  SilanBotId,
  SilanConversationId,
  SilanMemoryId,
  SilanScopeContextEpoch,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type {
  SilanWorkingRuleKey,
  SilanWorkingRuleValue,
} from "@t3tools/contracts/silan/inference";
import {
  summarizeSilanMemoryBody,
  type SilanMemoryEntry,
  type SilanMemoryScope,
  type SilanMemoryStatus,
} from "@t3tools/contracts/silan/memory";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { SilanOwner } from "../../foundation/SilanStore.ts";
import type { makeMemoryStoreAudit } from "./audit.ts";
import type { makeMemoryStoreGrants } from "./grants.ts";
import type { makeMemoryStoreMutations } from "./mutations.ts";
import type { SilanMemoryStoreShared } from "./shared.ts";
import {
  SilanMemoryStoreError,
  decomposeScope,
  entryFromRow,
  entrySpaceId,
  type EntryRow,
  type SilanMemoryOwner,
  type SilanMemoryStoreDeps,
} from "./types.ts";

export const SILAN_BOT_MEMORY_PROPOSALS_PER_THREAD_LIMIT = 8;

export interface SilanProposeBotMemoryInput {
  readonly scope: "self" | "selfInSpace" | "space";
  readonly kind: "fact" | "preference" | "workingRule" | "skill";
  readonly summary: string;
  readonly body: string;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly evidenceQuote?: string | undefined;
  readonly ruleKey?: SilanWorkingRuleKey | undefined;
  readonly ruleValue?: SilanWorkingRuleValue | undefined;
}

export interface SilanMemoryProposeBotInput extends SilanProposeBotMemoryInput {
  readonly botId: SilanBotId;
  readonly spaceId: SilanSpaceId | null;
  readonly workId: SilanWorkId | null;
  readonly threadId: ThreadId;
  readonly conversationId: SilanConversationId | null;
  readonly now?: string | undefined;
}

export interface SilanProposeBotMemoryResult {
  readonly entry: SilanMemoryEntry;
  readonly scopeContextEpoch: SilanScopeContextEpoch;
  readonly deduplicated: boolean;
}

export function makeMemoryStoreBotPropose(
  { sql }: SilanMemoryStoreDeps,
  shared: SilanMemoryStoreShared,
  deps: {
    readonly resolveBotMemoryAccess: ReturnType<
      typeof makeMemoryStoreGrants
    >["resolveBotMemoryAccess"];
    readonly record: ReturnType<typeof makeMemoryStoreMutations>["record"];
    readonly recordAccesses: ReturnType<typeof makeMemoryStoreAudit>["recordAccesses"];
  },
) {
  const { columns, scoped } = shared;

  const readEpoch = Effect.fnUntraced(function* (owner: SilanMemoryOwner) {
    const [row] = yield* sql<{ readonly epoch: number }>`
      SELECT scope_context_epoch AS epoch
      FROM silan_scope_states
      WHERE ${scoped(owner)}
    `.pipe(Effect.orDie);
    return SilanScopeContextEpoch.make(row?.epoch ?? 0);
  });

  const advanceEpoch = Effect.fnUntraced(function* (owner: SilanOwner, now: string) {
    const [row] = yield* sql<{ readonly epoch: number }>`
      INSERT INTO silan_scope_states (
        environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
      ) VALUES (${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId}, 1, 0, ${now}, ${now})
      ON CONFLICT (environment_id, owner_scope) DO UPDATE
      SET scope_context_epoch = scope_context_epoch + 1, updated_at = max(updated_at, excluded.updated_at)
      RETURNING scope_context_epoch AS epoch
    `.pipe(Effect.orDie);
    if (!row) return yield* Effect.die(new Error("Silan scope epoch update returned no row."));
    return SilanScopeContextEpoch.make(row.epoch);
  });

  const proposeBotMemory = Effect.fn("SilanMemoryStore.proposeBotMemory")(function* (
    owner: SilanOwner,
    input: SilanMemoryProposeBotInput,
  ): Effect.fn.Return<SilanProposeBotMemoryResult, SilanMemoryStoreError> {
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    const access = yield* deps.resolveBotMemoryAccess(owner, {
      botId: input.botId,
      spaceId: input.spaceId,
      workId: input.workId,
      threadId: input.threadId,
      now,
    });
    if (!access.active) {
      return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
    }

    let scope: SilanMemoryScope;
    let status: Exclude<SilanMemoryStatus, "superseded">;
    switch (input.scope) {
      case "self": {
        scope = { kind: "bot", botId: input.botId };
        status = "active";
        break;
      }
      case "selfInSpace": {
        if (input.spaceId === null || !access.isCurrentSpaceMember) {
          return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
        }
        scope = { kind: "botInSpace", botId: input.botId, spaceId: input.spaceId };
        status = "active";
        break;
      }
      case "space": {
        if (input.spaceId === null || !access.isCurrentSpaceMember) {
          return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
        }
        // botObserved writes can never bypass user confirmation in a shared
        // space scope: they always land in the candidate queue.
        scope = { kind: "space", spaceId: input.spaceId };
        status = "candidate";
        break;
      }
    }
    const scopeCols = decomposeScope(scope, null);
    const spaceCondition =
      scopeCols.spaceId === null ? sql`e.space_id IS NULL` : sql`e.space_id = ${scopeCols.spaceId}`;
    const botCondition =
      scopeCols.botId === null ? sql`e.bot_id IS NULL` : sql`e.bot_id = ${scopeCols.botId}`;

    const summary = summarizeSilanMemoryBody(input.summary);
    const body = input.body.trim();
    const summaryKey = summary.toLowerCase();

    const [countRow] = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count
      FROM silan_memory_entries e
      WHERE ${scoped(owner)}
        AND e.origin = 'botObserved'
        AND e.author_kind = 'bot'
        AND e.author_thread_id = ${input.threadId}
    `.pipe(Effect.orDie);
    if ((countRow?.count ?? 0) >= SILAN_BOT_MEMORY_PROPOSALS_PER_THREAD_LIMIT) {
      return yield* new SilanMemoryStoreError({ reason: "botProposalLimitReached" });
    }

    const [duplicate] = yield* sql<EntryRow>`
      SELECT ${columns}
      FROM silan_memory_entries e
      WHERE ${scoped(owner)}
        AND e.scope_kind = ${scopeCols.scopeKind}
        AND ${spaceCondition}
        AND ${botCondition}
        AND e.origin = 'botObserved'
        AND e.kind = ${input.kind}
        AND e.status <> 'superseded'
        AND lower(trim(e.summary)) = ${summaryKey}
        AND e.body = ${body}
      LIMIT 1
    `.pipe(Effect.orDie);
    if (duplicate) {
      return {
        entry: entryFromRow(duplicate),
        scopeContextEpoch: yield* readEpoch(owner),
        deduplicated: true,
      };
    }

    const [conflict] = yield* sql<EntryRow>`
      SELECT ${columns}
      FROM silan_memory_entries e
      WHERE ${scoped(owner)}
        AND e.scope_kind = ${scopeCols.scopeKind}
        AND ${spaceCondition}
        AND ${botCondition}
        AND e.kind = ${input.kind}
        AND e.status IN ('active', 'paused', 'candidate')
        AND lower(trim(e.summary)) = ${summaryKey}
        AND e.body <> ${body}
      ORDER BY e.updated_at DESC
      LIMIT 1
    `.pipe(Effect.orDie);
    const conflictWithId = conflict ? SilanMemoryId.make(conflict.id) : null;
    if (conflictWithId !== null) status = "candidate";

    const entry = yield* deps.record(owner, {
      scope,
      conversationId: input.conversationId,
      kind: input.kind,
      origin: "botObserved",
      author: { kind: "bot", botId: input.botId, sourceThreadId: input.threadId },
      status,
      sensitivity: "standard",
      confirmed: false,
      pinned: false,
      summary: input.summary,
      body: input.body,
      ...(input.tags !== undefined ? { tags: input.tags } : {}),
      ...(input.ruleKey !== undefined ? { ruleKey: input.ruleKey } : {}),
      ...(input.ruleValue !== undefined ? { ruleValue: input.ruleValue } : {}),
      evidenceQuote: input.evidenceQuote ?? null,
      source: null,
      conflictWithId,
      now,
    });

    yield* deps.recordAccesses(owner, [
      {
        actorKind: "bot",
        botId: input.botId,
        conversationId: input.conversationId,
        workId: input.workId,
        threadId: input.threadId,
        memoryId: entry.id,
        memoryRevision: entry.revision,
        layer: "L2",
        accessKind: "written",
        sourceSpaceId: entrySpaceId(entry.scope),
        targetSpaceId: input.spaceId,
        createdAt: now,
      },
    ]);

    return {
      entry,
      scopeContextEpoch: yield* advanceEpoch(owner, now),
      deduplicated: false,
    };
  });

  return { proposeBotMemory };
}
