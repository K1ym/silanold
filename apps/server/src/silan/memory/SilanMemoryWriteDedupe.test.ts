import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanPrincipalId,
  SilanScopeId,
} from "@t3tools/contracts/silan/domain";
import { SILAN_MEMORY_RECORDING_KEYS } from "@t3tools/contracts/silan/memory";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { detectThirdPartyMemoryClaim, isSemanticMemoryDuplicate } from "./SilanMemoryGuard.ts";
import { layer, SilanMemoryStore } from "./SilanMemoryStore.ts";

const owner = {
  environmentId: EnvironmentId.make("local"),
  ownerScope: SilanScopeId.make("trust"),
};
const principalId = SilanPrincipalId.make("owner");
const conversationId = SilanConversationId.make("travel");
const fact = {
  scope: { kind: "global" },
  conversationId,
  kind: "fact",
  origin: "userStated",
  author: { kind: "silan" },
  body: "Travel budget: 500",
} as const;
const testLayer = layer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(NodeCrypto.layer),
);
const setup = Effect.fn("MemoryWriteTest.setup")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const now = "2026-12-12T00:00:00.000Z";
  yield* sql`
    INSERT INTO silan_scope_states
      (environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at)
    VALUES (${owner.environmentId}, ${owner.ownerScope}, ${principalId}, 1, 1, ${now}, ${now})
  `;
  return yield* SilanMemoryStore;
});

it.effect(
  "dedupes normalized writes across calls and conversations, but keeps different scopes and subjects",
  () =>
    Effect.gen(function* () {
      const memory = yield* setup();
      const entries = yield* Effect.forEach(
        ["Travel budget: 500", "  TRAVEL   budget： ５００。", "My travel budget is 500!"],
        (body) => memory.record(owner, { ...fact, body }),
        { concurrency: "unbounded" },
      );
      assert.equal(new Set(entries.map((entry) => entry.id)).size, 1);
      const replay = yield* memory.record(owner, {
        ...fact,
        conversationId: SilanConversationId.make("other"),
      });
      assert.equal(replay.id, entries[0]!.id);
      yield* memory.record(owner, { ...fact, scope: { kind: "conversation", conversationId } });
      yield* memory.record(owner, { ...fact, body: "Food budget: 200" });
      assert.equal((yield* memory.getStats(owner)).activeCount, 3);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "records one audited lineage for a changed key and a revision, including FTS and downstream invalidation",
  () =>
    Effect.gen(function* () {
      const memory = yield* setup();
      const first = yield* memory.record(owner, fact);
      const child = yield* memory.record(owner, {
        ...fact,
        body: "Book the cheap fare",
        parentMemoryIds: [first.id],
      });
      const second = yield* memory.record(owner, {
        ...fact,
        body: "My TRAVEL budget changed from 500 to 700",
      });
      assert.equal(second.lineageId, first.id);
      assert.equal((yield* memory.get(owner, child.id))?.status, "invalidated");
      assert.include(yield* memory.get(owner, first.id), {
        status: "superseded",
        supersededBy: second.id,
      });
      const third = yield* memory.revise(owner, {
        memoryId: second.id,
        expectedRevision: second.revision,
        body: "Travel budget is 900",
      });
      assert.include(yield* memory.get(owner, second.id), {
        status: "superseded",
        supersededBy: third.id,
      });
      const transitions = yield* memory.listTransitions(owner, { lineageId: first.id });
      assert.deepEqual(
        transitions.map((t) => [t.fromMemoryId, t.memoryId, t.userSaid]),
        [
          [first.id, second.id, null],
          [second.id, third.id, null],
        ],
      );
      assert.deepEqual(
        (yield* memory.searchDetailed(owner, { query: "budget" })).map((hit) => hit.entry.body),
        [third.body],
      );
      assert.equal((yield* memory.getStats(owner)).activeCount, 1);
    }).pipe(Effect.provide(testLayer)),
);

it.effect.each(["stated", "claimed"] as const)(
  "prevents automatic replacements and revisions from overwriting %s facts",
  (tier) =>
    Effect.gen(function* () {
      const memory = yield* setup();
      const original = yield* memory.record(
        owner,
        tier === "stated"
          ? { ...fact, author: { kind: "user", principalId } }
          : { ...fact, origin: "silanInferred" },
      );
      const protectedEntry =
        tier === "claimed"
          ? yield* memory.confirm(owner, {
              memoryId: original.id,
              expectedRevision: original.revision,
            })
          : original;
      assert.equal(protectedEntry.tier, tier);
      const conflict = yield* memory
        .record(owner, { ...fact, body: "Travel budget: 800" })
        .pipe(Effect.flip);
      assert.equal(conflict.reason, "conflict");
      const error = yield* memory
        .revise(owner, {
          memoryId: protectedEntry.id,
          expectedRevision: protectedEntry.revision,
          author: { kind: "silan" },
          body: "Travel budget: 1",
        })
        .pipe(Effect.flip);
      assert.equal(error.reason, "conflict");
      assert.equal((yield* memory.get(owner, protectedEntry.id))?.status, "active");
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "keeps fictional facts and candidates conversation-local even through archive and blocks global revision",
  () =>
    Effect.gen(function* () {
      const memory = yield* setup();
      const original = yield* memory.record(owner, fact);
      const local = yield* memory.record(owner, {
        ...fact,
        turnText: "For a roleplay, my travel budget is 200.",
        body: "Travel budget: 200",
      });
      assert.deepEqual(local.scope, { kind: "conversation", conversationId });
      const candidate = yield* memory.record(owner, {
        ...fact,
        origin: "silanInferred",
        turnText: "虚构世界观设定",
        body: "The user lives in Atlantis",
      });
      assert.equal(candidate.scope.kind, "conversation");
      const error = yield* memory
        .revise(owner, {
          memoryId: original.id,
          expectedRevision: original.revision,
          turnText: "假设我是船长",
          body: "Travel budget: 1",
        })
        .pipe(Effect.flip);
      assert.equal(error.reason, "invalidChange");
      const evacuated = yield* memory.evacuateConversationMemories(owner, {
        conversationId,
        spaceId: null,
      });
      assert.lengthOf(evacuated.entries, 0);
      assert.deepEqual(
        (yield* memory.list(owner, { scopeKind: "global" })).entries.map((e) => e.id),
        [original.id],
      );
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "enforces conversation and category recording blocks for candidates, records and revisions",
  () =>
    Effect.gen(function* () {
      const memory = yield* setup();
      const entry = yield* memory.record(owner, fact);
      for (const [key, body] of [
        ["conversation", "Some unrelated personal fact"],
        ["health", "我的病史"],
        ["finance", "My salary"],
        ["credentials", "My API key"],
        ["intimate", "My romantic relationship"],
      ] as const) {
        const suppression = {
          scopeKind: key === "conversation" ? ("conversation" as const) : ("global" as const),
          scopeId: key === "conversation" ? conversationId : "",
          ruleKey: SILAN_MEMORY_RECORDING_KEYS[key],
          evidenceCutoffSequence: 1,
        };
        yield* memory.upsertSuppression(owner, { ...suppression, mode: "block" });
        for (const origin of ["userStated", "silanInferred"] as const) {
          const error = yield* memory.record(owner, { ...fact, origin, body }).pipe(Effect.flip);
          assert.equal(error.reason, "recordingBlocked");
        }
        const error = yield* memory
          .revise(owner, { memoryId: entry.id, expectedRevision: entry.revision, body })
          .pipe(Effect.flip);
        assert.equal(error.reason, "recordingBlocked");
        if (key === "health") {
          const classified = yield* memory
            .record(owner, {
              ...fact,
              origin: "silanInferred",
              inferenceCategory: "health",
              body: "Unlabelled detail",
            })
            .pipe(Effect.flip);
          assert.equal(classified.reason, "recordingBlocked");
        }
        yield* memory.unblockSuppression(owner, suppression);
      }
      assert.equal((yield* memory.getStats(owner)).activeCount, 1);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("converges legacy duplicates on the next write without creating an extra version", () =>
  Effect.gen(function* () {
    const memory = yield* setup();
    const sql = yield* SqlClient.SqlClient;
    const first = yield* memory.record(owner, fact);
    const second = yield* memory.record(owner, { ...fact, status: "paused" });
    yield* sql`UPDATE silan_memory_entries SET status = 'active' WHERE memory_id = ${second.id}`;
    const retained = yield* memory.record(owner, { ...fact, body: "Travel budget is 500." });
    assert.equal(retained.id, second.id);
    assert.deepEqual(
      (yield* memory.search(owner, { query: "budget" })).map((entry) => entry.id),
      [retained.id],
    );
    assert.equal((yield* memory.getStats(owner)).activeCount, 1);
    assert.include(yield* memory.get(owner, first.id), {
      status: "superseded",
      supersededBy: retained.id,
    });
    assert.include((yield* memory.listTransitions(owner))[0], {
      memoryId: first.id,
      fromMemoryId: retained.id,
      userSaid: null,
    });
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "deduplicates CJK sub-clause paraphrases against active compound memories without collapsing revised facts",
  () =>
    Effect.gen(function* () {
      assert.isTrue(isSemanticMemoryDuplicate("我每周三打羽毛球", "每周三羽毛球，周五常加班"));
      assert.isTrue(isSemanticMemoryDuplicate("每周三打羽毛球", "每周三羽毛球，周五常加班"));
      assert.isFalse(isSemanticMemoryDuplicate("我每周三不打羽毛球", "每周三羽毛球，周五常加班"));
      assert.isFalse(isSemanticMemoryDuplicate("我每周四打羽毛球", "每周三羽毛球，周五常加班"));
      assert.isTrue(detectThirdPartyMemoryClaim("小雨爱吃辣"));
      assert.isFalse(detectThirdPartyMemoryClaim("我每周三打羽毛球"));

      const memory = yield* setup();
      const compound = yield* memory.record(owner, {
        ...fact,
        body: "每周三羽毛球，周五常加班",
      });
      const subFact = yield* memory.record(owner, {
        ...fact,
        body: "我每周三打羽毛球",
      });
      assert.equal(subFact.id, compound.id);
      assert.equal(subFact.body, "每周三羽毛球，周五常加班");
      assert.equal((yield* memory.getStats(owner)).activeCount, 1);

      // Different weekday is NOT a duplicate and creates a distinct active fact.
      const thursday = yield* memory.record(owner, {
        ...fact,
        body: "每周四游泳",
      });
      assert.notEqual(thursday.id, compound.id);
      assert.equal((yield* memory.getStats(owner)).activeCount, 2);
    }).pipe(Effect.provide(testLayer)),
);
