import { assert, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanMemoryId,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as SilanMemoryIndex from "./SilanMemoryIndex.ts";

const scope = {
  environmentId: EnvironmentId.make("local"),
  ownerScope: SilanScopeId.make("owner"),
  conversationId: SilanConversationId.make("conversation"),
};

it.effect("matches literal word segments and ranks only visible active spaces", () =>
  Effect.gen(function* () {
    const index = yield* SilanMemoryIndex.SilanMemoryIndex;
    const sql = yield* SqlClient.SqlClient;
    const now = "2026-01-01T00:00:00.000Z";
    const addSpace = (
      position: number,
      title: string,
      visibility = scope,
      status: "active" | "candidate" | "paused" = "active",
    ) =>
      Effect.gen(function* () {
        const { environmentId, ownerScope } = visibility;
        const spaceId = SilanSpaceId.make(`space-${position}`);
        yield* sql`
          INSERT OR IGNORE INTO silan_scope_states VALUES (${environmentId}, ${ownerScope}, 'owner', 0, 0, ${now}, ${now})
        `;
        yield* sql`
          INSERT INTO silan_spaces (
            position, environment_id, owner_scope, space_id, author_principal_id, revision,
            title, goal, origin, status, adopted, created_at, updated_at
          ) VALUES (
            ${position}, ${environmentId}, ${ownerScope}, ${spaceId}, 'owner', 1,
            ${title}, 'goal', 'userStated', ${status}, 1, ${now}, ${now}
          )
        `;
        yield* index.addSpace(position, {
          id: spaceId,
          environmentId,
          ownerScope,
          origin: "userStated",
          updatedAt: now,
          title,
          goal: "goal",
          progressSummary: null,
          blocker: null,
          nextStep: null,
        });
      });

    const positions = (query: string) => index.retrieveSpacePositions(scope, query);

    yield* addSpace(1, "记忆 v2.10 alpha");
    yield* addSpace(2, "v2 10 beta");
    yield* addSpace(3, "beta");
    yield* addSpace(4, "or");

    assert.deepEqual(yield* positions('"记忆"'), [1]);
    assert.deepEqual(yield* positions("v2.10"), [1]);
    assert.deepEqual(yield* positions("alpha OR beta"), [4, 1, 3, 2]);
    assert.deepEqual(yield* positions('."!?——'), []);

    yield* addSpace(5, "alpha", { ...scope, environmentId: EnvironmentId.make("remote") });
    yield* addSpace(6, "alpha", {
      ...scope,
      ownerScope: SilanScopeId.make("other-owner"),
      conversationId: SilanConversationId.make("other-owner-chat"),
    });
    yield* addSpace(7, "alpha");
    yield* index.removeSpace(7, {
      id: "space-7",
      environmentId: scope.environmentId,
      ownerScope: scope.ownerScope,
    });
    yield* addSpace(8, "alpha", scope, "paused");
    yield* addSpace(9, "alpha", scope, "candidate");
    assert.deepEqual(yield* positions("alpha OR beta"), [4, 1, 3, 2]);
  }).pipe(
    Effect.provide(SilanMemoryIndex.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))),
  ),
);

it.effect(
  "copies active conversation-scoped and transitive fork memories up to the fork ordinal",
  () =>
    Effect.gen(function* () {
      const index = yield* SilanMemoryIndex.SilanMemoryIndex;
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-01-01T00:00:00.000Z";
      const rootConv = SilanConversationId.make("conv-root");
      const forkConv = SilanConversationId.make("conv-fork");
      const grandForkConv = SilanConversationId.make("conv-grand-fork");

      yield* sql`
      INSERT INTO silan_scope_states VALUES (${scope.environmentId}, ${scope.ownerScope}, 'owner', 0, 0, ${now}, ${now})
    `;
      for (const convId of [rootConv, forkConv, grandForkConv]) {
        yield* sql`
        INSERT INTO silan_conversations (
          environment_id, conversation_id, owner_scope, created_by_principal_id, lifecycle,
          revision, message_count, created_sequence, created_at, updated_at
        ) VALUES (${scope.environmentId}, ${convId}, ${scope.ownerScope}, 'owner', 'active', 1, 2, 1, ${now}, ${now})
      `;
      }
      for (const [ordinal, msgId, expId] of [
        [1, "msg-1", "exp-1"],
        [2, "msg-2", "exp-2"],
      ] as const) {
        yield* sql`
        INSERT INTO silan_conversation_messages (
          environment_id, owner_scope, conversation_id, message_id, author_principal_id,
          kind, ordinal, sequence, lifecycle, revision, content, created_at, updated_at
        ) VALUES (${scope.environmentId}, ${scope.ownerScope}, ${rootConv}, ${msgId}, 'owner',
          'user', ${ordinal}, ${ordinal}, 'active', 1, ${`Turn ${ordinal}`}, ${now}, ${now})
      `;
        yield* sql`
        INSERT INTO silan_experiences (
          environment_id, owner_scope, experience_id, revision, conversation_id,
          message_id, message_revision, author_principal_id, occurred_at, created_at, content
        ) VALUES (${scope.environmentId}, ${scope.ownerScope}, ${expId}, 1, ${rootConv},
          ${msgId}, 1, 'owner', ${now}, ${now}, ${`Turn ${ordinal}`})
      `;
      }
      yield* sql`
      INSERT INTO silan_conversation_messages (
        environment_id, owner_scope, conversation_id, message_id, author_principal_id,
        kind, ordinal, sequence, lifecycle, revision, content, created_at, updated_at
      ) VALUES (${scope.environmentId}, ${scope.ownerScope}, ${forkConv}, 'fmsg-1', 'owner',
        'user', 1, 1, 'active', 1, 'Copied Turn 1', ${now}, ${now})
    `;

      const mem1 = SilanMemoryId.make("mem-turn-1");
      const mem2 = SilanMemoryId.make("mem-turn-2");
      for (const [memoryId, expId] of [
        [mem1, "exp-1"],
        [mem2, "exp-2"],
      ] as const) {
        yield* sql`
        INSERT INTO silan_memory_entries (
          environment_id, owner_scope, memory_id, lineage_id, revision,
          scope_kind, space_id, conversation_id, bot_id,
          kind, origin, author_kind, author_id, author_thread_id,
          status, tier, sensitivity, confirmed, pinned,
          summary, body, source_kind, source_id, source_revision,
          valid_from, hit_count, created_at, updated_at
        ) VALUES (
          ${scope.environmentId}, ${scope.ownerScope}, ${memoryId}, ${memoryId}, 1,
          'conversation', NULL, ${rootConv}, NULL,
          'preference', 'userStated', 'user', 'owner', NULL,
          'active', 'stated', 'standard', 1, 0,
          'Pref', 'Pref', 'userMessage', ${expId}, 1,
          ${now}, 0, ${now}, ${now}
        )
      `;
      }

      yield* index.copyForkMemories({ ...scope, conversationId: rootConv }, forkConv, 1);
      const forkRows = yield* sql<{ readonly memory_id: string; readonly source_ordinal: number }>`
      SELECT memory_id, source_ordinal FROM silan_fork_memories
      WHERE conversation_id = ${forkConv}
    `;
      assert.deepEqual(forkRows, [{ memory_id: mem1, source_ordinal: 1 }]);

      yield* index.copyForkMemories({ ...scope, conversationId: forkConv }, grandForkConv, 1);
      const grandForkRows = yield* sql<{ readonly memory_id: string }>`
      SELECT memory_id FROM silan_fork_memories
      WHERE conversation_id = ${grandForkConv}
    `;
      assert.deepEqual(grandForkRows, [{ memory_id: mem1 }]);
    }).pipe(
      Effect.provide(
        SilanMemoryIndex.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
      ),
    ),
);
