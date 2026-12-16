import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanConversationId,
  SilanPrincipalId,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import {
  SILAN_BOT_MEMORY_PROPOSALS_PER_THREAD_LIMIT,
  SilanMemoryStore,
  SilanMemoryStoreError,
  layer as unifiedMemoryStoreLayer,
  type SilanMemoryOwner,
} from "../memory/SilanMemoryStore.ts";
import {
  SILAN_DEFAULT_WINDOW,
  silanBaseBudget,
  silanExchangeBudget,
  silanMemoryL0Budget,
  silanMemoryL1Budget,
} from "../context/silanEstimates.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";

const envId = EnvironmentId.make("local");
const ownerScope = SilanScopeId.make("owner-w3c");
const principalId = SilanPrincipalId.make("principal-w3c");
const owner: SilanMemoryOwner = { environmentId: envId, ownerScope };
const fullOwner = { ...owner, principalId };
const now = "2026-12-01T04:00:00.000Z";

const storeTestLayer = unifiedMemoryStoreLayer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(NodeCrypto.layer),
);

const seedScope = (sql: SqlClient.SqlClient) =>
  sql`
    INSERT OR IGNORE INTO silan_scope_states
      (environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at)
    VALUES
      (${envId}, ${ownerScope}, ${principalId}, 1, 10, ${now}, ${now})
  `;

// Tail item A (dynamic model window): every budget function takes the resolved
// model window and scales, so SILAN_DEFAULT_WINDOW is only a fallback. Small
// local windows shrink memory budgets; huge windows hit safe caps.
it("scales memory and exchange budgets with the resolved model window, capped at extremes", () => {
  const local32k = 32_000;
  const big200k = 200_000;
  const huge1m = 1_000_000;

  expect(silanMemoryL0Budget(local32k)).toBeLessThan(silanMemoryL0Budget(SILAN_DEFAULT_WINDOW));
  expect(silanMemoryL1Budget(local32k)).toBeLessThan(silanMemoryL1Budget(SILAN_DEFAULT_WINDOW));
  expect(silanExchangeBudget(local32k)).toBeLessThan(silanExchangeBudget(SILAN_DEFAULT_WINDOW));
  expect(silanBaseBudget(local32k)).toBeLessThan(silanBaseBudget(big200k));
  expect(silanBaseBudget(SILAN_DEFAULT_WINDOW)).toBeLessThan(silanBaseBudget(big200k));

  // Huge windows are capped so memory never floods a 1M-token prompt.
  expect(silanMemoryL0Budget(huge1m)).toBe(1_200);
  expect(silanMemoryL1Budget(huge1m)).toBe(2_400);
  expect(silanExchangeBudget(huge1m)).toBe(24_000);

  // Tiny windows still floor to usable budgets.
  expect(silanMemoryL0Budget(8_000)).toBe(300);
  expect(silanMemoryL1Budget(8_000)).toBe(400);
  expect(silanExchangeBudget(local32k)).toBeGreaterThanOrEqual(4_096);
});

// Tail item C (targeted checkpoint invalidation): forgetting a space-scoped
// memory must drop checkpoints for conversations inside that space while
// leaving other spaces' and unaffiliated conversations' checkpoints intact.
it.effect(
  "forget invalidates checkpoints only for conversations affected by the forgotten memory's space",
  () =>
    Effect.gen(function* () {
      const store = yield* SilanMemoryStore;
      const sql = yield* SqlClient.SqlClient;
      yield* seedScope(sql);

      const spaceA = SilanSpaceId.make("space-w3c-a");
      const spaceB = SilanSpaceId.make("space-w3c-b");
      const convA1 = SilanConversationId.make("conv-w3c-a1");
      const convA2 = SilanConversationId.make("conv-w3c-a2");
      const convB = SilanConversationId.make("conv-w3c-b");
      const convFree = SilanConversationId.make("conv-w3c-free");

      yield* sql`
        INSERT INTO silan_spaces (
          environment_id, owner_scope, space_id, author_principal_id, revision,
          title, goal, origin, status, adopted, created_at, updated_at
        ) VALUES
          (${envId}, ${ownerScope}, ${spaceA}, ${principalId}, 1, 'Space A', 'A', 'userStated', 'active', 1, ${now}, ${now}),
          (${envId}, ${ownerScope}, ${spaceB}, ${principalId}, 1, 'Space B', 'B', 'userStated', 'active', 1, ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO silan_conversations (
          environment_id, conversation_id, owner_scope, created_by_principal_id, lifecycle,
          revision, message_count, created_sequence, created_at, updated_at, space_id
        ) VALUES
          (${envId}, ${convA1}, ${ownerScope}, ${principalId}, 'active', 1, 0, 1, ${now}, ${now}, ${spaceA}),
          (${envId}, ${convA2}, ${ownerScope}, ${principalId}, 'active', 1, 0, 2, ${now}, ${now}, ${spaceA}),
          (${envId}, ${convB}, ${ownerScope}, ${principalId}, 'active', 1, 0, 3, ${now}, ${now}, ${spaceB}),
          (${envId}, ${convFree}, ${ownerScope}, ${principalId}, 'active', 1, 0, 4, ${now}, ${now}, NULL)
      `;
      yield* sql`
        INSERT INTO silan_context_checkpoints (
          environment_id, owner_scope, conversation_id, scope_context_epoch, through_ordinal, anchors_json
        ) VALUES
          (${envId}, ${ownerScope}, ${convA1}, 1, 2, '{"version":2,"anchors":[]}'),
          (${envId}, ${ownerScope}, ${convA2}, 1, 2, '{"version":2,"anchors":[]}'),
          (${envId}, ${ownerScope}, ${convB}, 1, 2, '{"version":2,"anchors":[]}'),
          (${envId}, ${ownerScope}, ${convFree}, 1, 2, '{"version":2,"anchors":[]}')
      `;

      const spaceAMem = yield* store.record(owner, {
        scope: { kind: "space", spaceId: spaceA },
        kind: "fact",
        origin: "userStated",
        author: { kind: "user", principalId },
        body: "Space A architecture decision",
        now,
      });
      yield* store.forget(owner, { memoryId: spaceAMem.id });

      const remaining = yield* sql<{ readonly conversationId: string }>`
        SELECT conversation_id AS conversationId FROM silan_context_checkpoints
        WHERE environment_id = ${envId} AND owner_scope = ${ownerScope}
        ORDER BY conversation_id
      `;
      assert.deepStrictEqual(
        remaining.map((row) => row.conversationId),
        [convB, convFree],
      );
    }).pipe(Effect.provide(storeTestLayer)),
);

// silan_memory_propose governance (D-05/D-07): every bot write carries
// botObserved taint, self/selfInSpace activate while space stays a candidate,
// identical proposals deduplicate, and a per-thread cap bounds write floods.
it.effect(
  "proposeBotMemory enforces botObserved taint, scope status rules, membership, dedupe, and rate limits",
  () =>
    Effect.gen(function* () {
      const store = yield* SilanMemoryStore;
      const sql = yield* SqlClient.SqlClient;
      yield* seedScope(sql);

      const spaceA = SilanSpaceId.make("space-w3c-prop-a");
      const spaceB = SilanSpaceId.make("space-w3c-prop-b");
      const botA = SilanBotId.make("bot-w3c-a");
      const threadA = ThreadId.make("thread-w3c-a");
      const floodThread = ThreadId.make("thread-w3c-flood");

      yield* sql`
        INSERT INTO silan_spaces (
          environment_id, owner_scope, space_id, author_principal_id, revision,
          title, goal, origin, status, adopted, created_at, updated_at
        ) VALUES
          (${envId}, ${ownerScope}, ${spaceA}, ${principalId}, 1, 'Space A', 'A', 'userStated', 'active', 1, ${now}, ${now}),
          (${envId}, ${ownerScope}, ${spaceB}, ${principalId}, 1, 'Space B', 'B', 'userStated', 'active', 1, ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO silan_bots (
          environment_id, owner_scope, bot_id, revision, lifecycle, tenancy, category_id,
          leave_at_ms, sort_order, consecutive_failures, bot_json, created_at, updated_at, space_id
        ) VALUES (
          ${envId}, ${ownerScope}, ${botA}, 1, 'active', 'permanent', NULL, NULL, 1, 0,
          '{"name":"Propose Bot"}', ${now}, ${now}, NULL
        )
      `;
      yield* sql`
        INSERT INTO silan_space_bot_memberships (
          environment_id, owner_scope, space_id, bot_id, revision, role, membership_json, created_at, updated_at
        ) VALUES (${envId}, ${ownerScope}, ${spaceA}, ${botA}, 1, 'member', '{}', ${now}, ${now})
      `;

      const propose = (input: {
        readonly scope: "self" | "selfInSpace" | "space";
        readonly kind: "fact" | "preference" | "workingRule" | "skill";
        readonly summary: string;
        readonly body: string;
        readonly spaceId?: SilanSpaceId | null;
        readonly threadId?: ThreadId;
      }) =>
        store.proposeBotMemory(fullOwner, {
          botId: botA,
          spaceId: input.spaceId ?? spaceA,
          workId: null,
          threadId: input.threadId ?? threadA,
          conversationId: null,
          scope: input.scope,
          kind: input.kind,
          summary: input.summary,
          body: input.body,
          now,
        });

      // "self" lands active with botObserved provenance and inferred tier.
      const selfProposal = yield* propose({
        scope: "self",
        kind: "fact",
        summary: "Alpha cache TTL",
        body: "The alpha cache TTL is 90 seconds.",
      });
      expect(selfProposal.deduplicated).toBe(false);
      expect(selfProposal.entry).toMatchObject({
        status: "active",
        scope: { kind: "bot", botId: botA },
        origin: "botObserved",
        tier: "inferred",
        confirmed: false,
        pinned: false,
        sensitivity: "standard",
        author: { kind: "bot", botId: botA, sourceThreadId: threadA },
      });

      // "selfInSpace" activates when the bot is a space member.
      const inSpaceProposal = yield* propose({
        scope: "selfInSpace",
        kind: "preference",
        summary: "Alpha review checklist",
        body: "Check migration order before merging.",
      });
      expect(inSpaceProposal.entry.status).toBe("active");
      expect(inSpaceProposal.entry.scope).toEqual({
        kind: "botInSpace",
        botId: botA,
        spaceId: spaceA,
      });

      // "space" proposals can never self-activate.
      const spaceProposal = yield* propose({
        scope: "space",
        kind: "fact",
        summary: "Alpha deploy window",
        body: "Alpha deploys happen on Tuesdays.",
      });
      expect(spaceProposal.entry.status).toBe("candidate");
      expect(spaceProposal.entry.scope).toEqual({ kind: "space", spaceId: spaceA });

      // Proposals into a space the bot does not belong to are refused.
      const foreign = yield* propose({
        scope: "space",
        kind: "fact",
        summary: "Beta deploy window",
        body: "Beta deploys happen on Fridays.",
        spaceId: spaceB,
      }).pipe(Effect.flip);
      expect(foreign).toBeInstanceOf(SilanMemoryStoreError);
      expect(foreign.reason).toBe("invalidChange");

      // Identical proposals deduplicate rather than writing another row.
      const dedupe = yield* propose({
        scope: "self",
        kind: "fact",
        summary: "Alpha cache TTL",
        body: "The alpha cache TTL is 90 seconds.",
      });
      expect(dedupe.deduplicated).toBe(true);
      expect(dedupe.entry.id).toBe(selfProposal.entry.id);

      // The per-thread cap refuses writes past the limit.
      for (let i = 0; i < SILAN_BOT_MEMORY_PROPOSALS_PER_THREAD_LIMIT; i += 1) {
        yield* propose({
          scope: "self",
          kind: "fact",
          summary: `Flood note ${i}`,
          body: `Flood body ${i}.`,
          threadId: floodThread,
        });
      }
      const limited = yield* propose({
        scope: "self",
        kind: "fact",
        summary: "Flood note overflow",
        body: "One proposal too many.",
        threadId: floodThread,
      }).pipe(Effect.flip);
      expect(limited).toBeInstanceOf(SilanMemoryStoreError);
      expect(limited.reason).toBe("botProposalLimitReached");

      // Every write leaves a "written" audit row attributed to the proposing bot thread.
      const written = yield* store.listAccessLog(owner, { botId: botA, threadId: threadA });
      expect(
        written.some(
          (row) =>
            row.memoryId === selfProposal.entry.id &&
            row.accessKind === "written" &&
            row.layer === "L2",
        ),
      ).toBe(true);

      // Suppression reverse door: block then unblock restores the rule channel.
      yield* store.upsertSuppression(owner, {
        scopeKind: "conversation",
        scopeId: "conv-w3c-suppress",
        ruleKey: "inference:personal",
        mode: "block",
        evidenceCutoffSequence: 1,
      });
      const blocked = yield* store.listSuppressions(owner, { mode: "block" });
      expect(blocked.some((row) => row.ruleKey === "inference:personal")).toBe(true);
      yield* store.unblockSuppression(owner, {
        scopeKind: "conversation",
        scopeId: "conv-w3c-suppress",
        ruleKey: "inference:personal",
        evidenceCutoffSequence: 2,
      });
      const unblocked = yield* store.listSuppressions(owner, { mode: "block" });
      expect(unblocked.some((row) => row.ruleKey === "inference:personal")).toBe(false);
    }).pipe(Effect.provide(storeTestLayer)),
);

// Topic archive evacuation: archiving a conversation re-homes its confirmed
// rules and unfinished candidates to the parent space (or the global queue
// when the topic has no space) instead of burying them. Uncommitted inferred
// entries die with the topic; re-homed rows drop their pin.
it.effect("evacuateConversationMemories re-homes confirmed rules and candidates on archive", () =>
  Effect.gen(function* () {
    const store = yield* SilanMemoryStore;
    const sql = yield* SqlClient.SqlClient;
    yield* seedScope(sql);

    const spaceA = SilanSpaceId.make("space-w3c-evac");
    const convA = SilanConversationId.make("conv-w3c-evac-a");
    const convFree = SilanConversationId.make("conv-w3c-evac-free");

    yield* sql`
      INSERT INTO silan_spaces (
        environment_id, owner_scope, space_id, author_principal_id, revision,
        title, goal, origin, status, adopted, created_at, updated_at
      ) VALUES
        (${envId}, ${ownerScope}, ${spaceA}, ${principalId}, 1, 'Space A', 'A', 'userStated', 'active', 1, ${now}, ${now})
    `;
    yield* sql`
      INSERT INTO silan_conversations (
        environment_id, conversation_id, owner_scope, created_by_principal_id, lifecycle,
        revision, message_count, created_sequence, created_at, updated_at, space_id
      ) VALUES
        (${envId}, ${convA}, ${ownerScope}, ${principalId}, 'active', 1, 0, 1, ${now}, ${now}, ${spaceA}),
        (${envId}, ${convFree}, ${ownerScope}, ${principalId}, 'active', 1, 0, 2, ${now}, ${now}, NULL)
    `;

    const author = { kind: "user" as const, principalId };
    const statedActive = yield* store.record(owner, {
      scope: { kind: "conversation", conversationId: convA },
      kind: "fact",
      origin: "userStated",
      author,
      pinned: true,
      body: "Deploys freeze on Fridays.",
      now,
    });
    const inferredActive = yield* store.record(owner, {
      scope: { kind: "conversation", conversationId: convA },
      kind: "fact",
      origin: "silanInferred",
      author: { kind: "silan" },
      status: "active",
      body: "Probably uses Postgres.",
      now,
    });
    const unfinished = yield* store.record(owner, {
      scope: { kind: "conversation", conversationId: convA },
      kind: "preference",
      origin: "silanInferred",
      author: { kind: "silan" },
      status: "candidate",
      body: "Prefers pnpm over npm.",
      now,
    });
    const freeCandidate = yield* store.record(owner, {
      scope: { kind: "conversation", conversationId: convFree },
      kind: "fact",
      origin: "silanInferred",
      author: { kind: "silan" },
      status: "candidate",
      body: "Runs on NixOS.",
      now,
    });

    const spaced = yield* store.evacuateConversationMemories(owner, {
      conversationId: convA,
      spaceId: spaceA,
      now,
    });
    assert.deepStrictEqual(
      { rehomedActive: spaced.rehomedActive, rehomedCandidates: spaced.rehomedCandidates },
      { rehomedActive: 1, rehomedCandidates: 1 },
    );
    const rehomedStated = spaced.entries.find((entry) => entry.id === statedActive.id);
    expect(rehomedStated).toMatchObject({
      scope: { kind: "space", spaceId: spaceA },
      status: "active",
      pinned: false,
      revision: statedActive.revision + 1,
    });
    const rehomedCandidate = spaced.entries.find((entry) => entry.id === unfinished.id);
    expect(rehomedCandidate).toMatchObject({
      scope: { kind: "space", spaceId: spaceA },
      status: "candidate",
    });

    // The uncommitted inferred active stays buried with the topic.
    const buried = yield* store.list(owner, {
      scopeKind: "conversation",
      conversationId: convA,
      statuses: ["active", "candidate"],
      limit: 20,
    });
    expect(buried.entries.map((entry) => entry.id)).toEqual([inferredActive.id]);

    // A topic with no parent space re-homes to the global queue.
    const globalized = yield* store.evacuateConversationMemories(owner, {
      conversationId: convFree,
      spaceId: null,
      now,
    });
    expect(globalized.rehomedCandidates).toBe(1);
    expect(globalized.entries[0]).toMatchObject({
      id: freeCandidate.id,
      scope: { kind: "global" },
      status: "candidate",
    });
  }).pipe(Effect.provide(storeTestLayer)),
);
