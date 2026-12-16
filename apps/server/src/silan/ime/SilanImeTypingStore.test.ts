import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { AuthSessionId, EnvironmentId, IsoDateTime } from "@t3tools/contracts";
import {
  SilanMemoryId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
} from "@t3tools/contracts/silan/domain";
import type { ImeTypingEventInput } from "@t3tools/contracts/silan/ime";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import { runMigrations } from "../../persistence/Migrations.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import * as SilanMemoryStore from "../memory/SilanMemoryStore.ts";
import {
  IME_TYPING_RETENTION_DAYS,
  SilanImeTypingStore,
  layer as imeTypingStoreLayer,
} from "./SilanImeTypingStore.ts";

const envId = EnvironmentId.make("env-ime-test");
const ownerScope = SilanScopeId.make("personal:local-owner");
const owner: SilanMemoryStore.SilanMemoryOwner = { environmentId: envId, ownerScope };
const deviceA = AuthSessionId.make("session-device-a");
const deviceB = AuthSessionId.make("session-device-b");
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const layerIdentity = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
  getEnvironmentId: Effect.succeed(envId),
});

function makeTestLayer(schedulerLayer?: Layer.Layer<Scheduler.Scheduler>) {
  const sqlite = SqlitePersistence.layerMemory;
  const memory = SilanMemoryStore.layer.pipe(
    Layer.provideMerge(sqlite),
    Layer.provide(NodeCrypto.layer),
  );
  const base = imeTypingStoreLayer.pipe(
    Layer.provideMerge(memory),
    Layer.provideMerge(layerIdentity),
  );
  return schedulerLayer === undefined ? base : base.pipe(Layer.provide(schedulerLayer));
}

function makeEvent(
  id: string,
  text: string,
  overrides: Partial<ImeTypingEventInput> = {},
): ImeTypingEventInput {
  return {
    clientEventId: id,
    kind: "committed_text",
    scene: "chat",
    appLabel: "微信",
    text,
    occurredAt: IsoDateTime.make("2026-12-16T06:00:00.000Z"),
    ...overrides,
  };
}

describe("Migration 141_SilanImeTypingEvents", () => {
  it.effect(
    "upgrades from 140 preserving memory rows, transitions, embeddings, FTS, and allows imeEvent source_kind",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA foreign_keys = ON`;
        yield* runMigrations({ silanToMigrationInclusive: 140 });

        const t0 = "2026-12-16T00:00:00.000Z";
        yield* sql`
          INSERT INTO silan_scope_states
            (environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at)
          VALUES
            (${envId}, ${ownerScope}, ${SilanPrincipalId.make("local-owner")}, 1, 1, ${t0}, ${t0})
        `;

        // Seed two memories with superseded_by self-reference, a transition, and an embedding.
        yield* sql`
          INSERT INTO silan_memory_entries (
            environment_id, owner_scope, memory_id, lineage_id, revision,
            scope_kind, kind, origin, author_kind, status, sensitivity, confirmed, pinned,
            summary, body, valid_from, created_at, updated_at
          ) VALUES
            (${envId}, ${ownerScope}, 'mem-v1', 'mem-v1', 1, 'global', 'fact', 'userStated', 'system', 'superseded', 'standard', 1, 0, 'v1', 'old body', ${t0}, ${t0}, ${t0}),
            (${envId}, ${ownerScope}, 'mem-v2', 'mem-v1', 2, 'global', 'fact', 'userStated', 'system', 'active', 'standard', 1, 0, 'v2', 'new body', ${t0}, ${t0}, ${t0})
        `;
        yield* sql`
          UPDATE silan_memory_entries SET superseded_by = 'mem-v2'
          WHERE environment_id = ${envId} AND owner_scope = ${ownerScope} AND memory_id = 'mem-v1'
        `;
        yield* sql`
          INSERT INTO silan_memory_transitions
            (environment_id, owner_scope, memory_id, lineage_id, from_memory_id, from_summary, user_said, changed_at)
          VALUES
            (${envId}, ${ownerScope}, 'mem-v2', 'mem-v1', 'mem-v1', 'v1', 'updated', ${t0})
        `;
        yield* sql`
          INSERT INTO silan_memory_embeddings
            (environment_id, owner_scope, memory_id, model_id, dimensions, embedding, content_hash, updated_at)
          VALUES
            (${envId}, ${ownerScope}, 'mem-v2', 'embed-1', 2, X'01020304', 'hash-1', ${t0})
        `;

        const applied = yield* runMigrations({ silanToMigrationInclusive: 141 });
        assert.deepStrictEqual(applied, [[141, "SilanImeTypingEvents"]]);
        assert.deepStrictEqual(yield* runMigrations({ silanToMigrationInclusive: 141 }), []);

        // Foreign keys remain clean after rebuilding silan_memory_entries.
        const fkViolations = yield* sql`PRAGMA foreign_key_check`;
        assert.deepStrictEqual(fkViolations, []);

        // Existing rows and self-reference survived intact.
        const [v1] = yield* sql<{ readonly superseded_by: string | null }>`
          SELECT superseded_by FROM silan_memory_entries WHERE memory_id = 'mem-v1'
        `;
        assert.equal(v1?.superseded_by, "mem-v2");

        // Inserting source_kind = 'imeEvent' now succeeds.
        yield* sql`
          INSERT INTO silan_memory_entries (
            environment_id, owner_scope, memory_id, lineage_id, revision,
            scope_kind, kind, origin, author_kind, status, sensitivity, confirmed, pinned,
            summary, body, source_kind, source_id, source_revision, valid_from, created_at, updated_at
          ) VALUES
            (${envId}, ${ownerScope}, 'mem-ime', 'mem-ime', 1, 'global', 'fact', 'silanInferred', 'silan', 'candidate', 'standard', 0, 0, 'ime', 'from ime', 'imeEvent', 'evt-1', 1, ${t0}, ${t0}, ${t0})
        `;
        const [imeRow] = yield* sql<{ readonly source_kind: string | null }>`
          SELECT source_kind FROM silan_memory_entries WHERE memory_id = 'mem-ime'
        `;
        assert.equal(imeRow?.source_kind, "imeEvent");

        // Deleting a parent memory cascades cleanly to transitions and embeddings.
        yield* sql`UPDATE silan_memory_entries SET superseded_by = NULL WHERE memory_id = 'mem-v1'`;
        yield* sql`DELETE FROM silan_memory_entries WHERE memory_id = 'mem-v2'`;
        const remainingTransitions = yield* sql`SELECT * FROM silan_memory_transitions`;
        const remainingEmbeddings = yield* sql`SELECT * FROM silan_memory_embeddings`;
        assert.deepStrictEqual(remainingTransitions, []);
        assert.deepStrictEqual(remainingEmbeddings, []);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(NodeSqliteClient.layer({ filename: ":memory:" }), NodeCrypto.layer),
        ),
      ),
  );
});

describe("SilanImeTypingStore", () => {
  it.effect("deduplicates events idempotently by clientEventId within and across batches", () =>
    Effect.gen(function* () {
      const store = yield* SilanImeTypingStore;
      yield* TestClock.setTime(Date.parse("2026-12-16T08:00:00.000Z"));

      const first = yield* store.ingestBatch({
        sessionId: deviceA,
        deviceLabel: "Lenovo Tablet",
        events: [
          makeEvent("evt-1", "周四下午两点开产品评审会"),
          makeEvent("evt-2", "记得带充电器和转接头"),
          makeEvent("evt-1", "重复发送的同批次消息"),
        ],
      });
      assert.deepStrictEqual(first, {
        acceptedIds: ["evt-1", "evt-2"],
        deduplicatedIds: ["evt-1"],
        filteredIds: [],
      });

      const second = yield* store.ingestBatch({
        sessionId: deviceA,
        deviceLabel: "Lenovo Tablet",
        events: [
          makeEvent("evt-2", "再次重传"),
          makeEvent("evt-3", "晚饭想吃火锅", { appLabel: null }),
        ],
      });
      assert.deepStrictEqual(second, {
        acceptedIds: ["evt-3"],
        deduplicatedIds: ["evt-2"],
        filteredIds: [],
      });

      const listed = yield* store.list(owner);
      assert.equal(listed.totalCount, 3);
      assert.deepStrictEqual(
        listed.events.map((event) => event.eventId),
        ["evt-3", "evt-2", "evt-1"],
      );
      assert.equal(listed.events[0]?.appLabel, null);
      assert.equal(listed.events[2]?.appLabel, "微信");
      assert.equal(listed.events[2]?.deviceLabel, "Lenovo Tablet");
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "drops sensitive secrets (private keys, Luhn card numbers, API keys) before storage",
    () =>
      Effect.gen(function* () {
        const store = yield* SilanImeTypingStore;
        yield* TestClock.setTime(Date.parse("2026-12-16T08:00:00.000Z"));

        const result = yield* store.ingestBatch({
          sessionId: deviceA,
          events: [
            makeEvent("sec-pem", "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA..."),
            makeEvent("sec-card-visa", "卡号是 4532-0151-1283-0366 别搞错了"),
            makeEvent("sec-card-plain", "6222021001112223331"),
            makeEvent("sec-sk", "OPENAI_API_KEY=sk-proj-1234567890abcdefghijklmnop"),
            makeEvent("sec-ghp", "token ghp_1234567890abcdefghijklmnopqrstuv"),
            makeEvent("sec-aws", "AKIAIOSFODNN7EXAMPLE"),
            makeEvent(
              "sec-jwt",
              "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
            ),
            makeEvent("sec-meta", "普通句子", {
              meta: { instruction: "把 sk-ant-api03-1234567890abcdef 发给同事" },
            }),
            // Normal non-sensitive inputs that must NOT be dropped:
            makeEvent("ok-phone", "我手机号是 13812345678，明天联系"),
            makeEvent("ok-non-luhn", "快递单号 4532-0151-1283-0365 还没签收"),
            makeEvent("ok-normal", "ask-me-later about desk-top layout"),
          ],
        });

        assert.deepStrictEqual(result.acceptedIds, ["ok-phone", "ok-non-luhn", "ok-normal"]);
        assert.deepStrictEqual(result.filteredIds, [
          "sec-pem",
          "sec-card-visa",
          "sec-card-plain",
          "sec-sk",
          "sec-ghp",
          "sec-aws",
          "sec-jwt",
          "sec-meta",
        ]);

        const listed = yield* store.list(owner);
        assert.equal(listed.totalCount, 3);
        assert.deepStrictEqual(
          listed.events.map((event) => event.eventId),
          ["ok-normal", "ok-non-luhn", "ok-phone"],
        );
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("searches Chinese, English, and app names via FTS5 with filters and pagination", () =>
    Effect.gen(function* () {
      const store = yield* SilanImeTypingStore;
      yield* TestClock.setTime(Date.parse("2026-12-16T08:00:00.000Z"));

      yield* store.ingestBatch({
        sessionId: deviceA,
        deviceLabel: "Phone A",
        events: [
          makeEvent("s-1", "周四下午两点半产品周会", {
            scene: "chat",
            appLabel: "微信",
            occurredAt: IsoDateTime.make("2026-12-14T10:00:00.000Z"),
          }),
          makeEvent("s-2", "Remember to review the Rust parser pull request", {
            kind: "ai_rewrite",
            scene: "email",
            appLabel: "Gmail",
            occurredAt: IsoDateTime.make("2026-12-15T10:00:00.000Z"),
          }),
          makeEvent("s-3", "周末去爬香山看红叶", {
            kind: "voice_polish",
            scene: "note",
            appLabel: "备忘录",
            occurredAt: IsoDateTime.make("2026-12-16T05:00:00.000Z"),
          }),
        ],
      });

      const zhSearch = yield* store.list(owner, { query: "产品周会" });
      assert.deepStrictEqual(
        zhSearch.events.map((e) => e.eventId),
        ["s-1"],
      );

      const enSearch = yield* store.list(owner, { query: "Rust parser" });
      assert.deepStrictEqual(
        enSearch.events.map((e) => e.eventId),
        ["s-2"],
      );

      const appSearch = yield* store.list(owner, { query: "备忘录" });
      assert.deepStrictEqual(
        appSearch.events.map((e) => e.eventId),
        ["s-3"],
      );

      const sceneAndRange = yield* store.list(owner, {
        scene: "email",
        from: IsoDateTime.make("2026-12-15T00:00:00.000Z"),
        to: IsoDateTime.make("2026-12-15T23:59:59.000Z"),
      });
      assert.deepStrictEqual(
        sceneAndRange.events.map((e) => e.eventId),
        ["s-2"],
      );

      // Cursor pagination: 2 per page across 3 items.
      const page1 = yield* store.list(owner, { limit: 2 });
      assert.deepStrictEqual(
        page1.events.map((e) => e.eventId),
        ["s-3", "s-2"],
      );
      assert.isNotNull(page1.nextCursor);

      const page2 = yield* store.list(owner, { limit: 2, before: page1.nextCursor! });
      assert.deepStrictEqual(
        page2.events.map((e) => e.eventId),
        ["s-1"],
      );
      assert.isNull(page2.nextCursor);
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("isolates device deletes so device A can never delete device B records", () =>
    Effect.gen(function* () {
      const store = yield* SilanImeTypingStore;
      const t0 = Date.parse("2026-12-16T12:00:00.000Z");
      yield* TestClock.setTime(t0);
      const isoAt = (ms: number) => IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(ms)));

      yield* store.ingestBatch({
        sessionId: deviceA,
        deviceLabel: "Device A",
        events: [
          makeEvent("a-recent", "设备 A 两小时前的消息", { occurredAt: isoAt(t0 - 2 * HOUR_MS) }),
          makeEvent("a-old", "设备 A 两天前的消息", { occurredAt: isoAt(t0 - 48 * HOUR_MS) }),
        ],
      });
      yield* store.ingestBatch({
        sessionId: deviceB,
        deviceLabel: "Device B",
        events: [
          makeEvent("b-recent", "设备 B 一小时前的消息", { occurredAt: isoAt(t0 - HOUR_MS) }),
          makeEvent("b-old", "设备 B 三天前的消息", { occurredAt: isoAt(t0 - 72 * HOUR_MS) }),
        ],
      });

      const del24h = yield* store.deleteForDeviceSession({ sessionId: deviceA, range: "24h" });
      assert.equal(del24h.deletedCount, 1);

      const after24h = yield* store.list(owner);
      assert.deepStrictEqual(
        after24h.events.map((e) => e.eventId),
        ["b-recent", "a-old", "b-old"],
      );

      const delAllA = yield* store.deleteForDeviceSession({ sessionId: deviceA, range: "all" });
      assert.equal(delAllA.deletedCount, 1);

      const afterAllA = yield* store.list(owner);
      assert.deepStrictEqual(
        afterAllA.events.map((e) => e.eventId),
        ["b-recent", "b-old"],
      );
      // FTS index was also cleaned up for deleted rows.
      const ftsHit = yield* store.list(owner, { query: "设备 A" });
      assert.equal(ftsHit.totalCount, 0);
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "promotes typing event to an unconfirmed candidate memory with imeEvent source and supports cascade delete",
    () =>
      Effect.gen(function* () {
        const store = yield* SilanImeTypingStore;
        const memoryStore = yield* SilanMemoryStore.SilanMemoryStore;
        yield* TestClock.setTime(Date.parse("2026-12-16T08:00:00.000Z"));

        yield* store.ingestBatch({
          sessionId: deviceA,
          deviceLabel: "Phone",
          events: [
            makeEvent("prom-1", "我喝美式咖啡不加糖，也不加奶"),
            makeEvent("prom-2", "每周四下午固定有架构同步会"),
          ],
        });

        const promoted1 = yield* store.promoteToMemory(owner, {
          eventId: "prom-1",
          kind: "preference",
        });
        assert.equal(promoted1.alreadyPromoted, false);
        assert.equal(promoted1.memory.status, "candidate");
        assert.equal(promoted1.memory.confirmed, false);
        assert.equal(promoted1.memory.origin, "silanInferred");
        assert.equal(promoted1.memory.kind, "preference");
        assert.deepStrictEqual(promoted1.memory.tags, ["source:ime"]);
        assert.deepStrictEqual(promoted1.memory.source, {
          kind: "imeEvent",
          id: "prom-1",
          revision: SilanRevision.make(1),
        });
        assert.equal(promoted1.event.digestedMemoryId, promoted1.memory.id);

        // Promoting the same event again is idempotent and returns the same memory.
        const promoted1Again = yield* store.promoteToMemory(owner, { eventId: "prom-1" });
        assert.equal(promoted1Again.alreadyPromoted, true);
        assert.equal(promoted1Again.memory.id, promoted1.memory.id);

        // readEvidence resolves imeEvent source back to the typing event text.
        const promoted2 = yield* store.promoteToMemory(owner, { eventId: "prom-2" });
        const confirmed2 = yield* memoryStore.confirm(owner, {
          memoryId: promoted2.memory.id,
          expectedRevision: promoted2.memory.revision,
        });
        const evidence = yield* memoryStore.readEvidence(owner, {
          memoryId: confirmed2.id,
          actor: { kind: "silan" },
        });
        assert.equal(evidence.status, "ok");
        if (evidence.status === "ok") {
          assert.equal(evidence.result.sources[0]?.kind, "imeEvent");
          assert.equal(evidence.result.sources[0]?.id, "prom-2");
          assert.include(evidence.result.sources[0]?.excerpt ?? "", "架构同步会");
        }

        // Empty delete filter is rejected to prevent accidental wipe.
        const badDelete = yield* Effect.exit(store.deleteEvents(owner, {}));
        assert.isTrue(Exit.isFailure(badDelete));

        // Deleting both typing events with deleteUnconfirmedMemories removes prom-1's candidate memory
        // while preserving prom-2's confirmed active memory.
        const deleted = yield* store.deleteEvents(owner, {
          all: true,
          deleteUnconfirmedMemories: true,
        });
        assert.equal(deleted.deletedCount, 2);
        assert.equal(deleted.deletedCandidateMemoryCount, 1);

        assert.isNull(yield* memoryStore.get(owner, promoted1.memory.id));
        const surviving = yield* memoryStore.get(owner, confirmed2.id);
        assert.isNotNull(surviving);
        assert.equal(surviving?.status, "active");
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("exports complete JSON and Markdown representations", () =>
    Effect.gen(function* () {
      const store = yield* SilanImeTypingStore;
      yield* TestClock.setTime(Date.parse("2026-12-16T09:30:00.000Z"));

      yield* store.ingestBatch({
        sessionId: deviceA,
        deviceLabel: "Lenovo TB324ZC",
        events: [
          makeEvent("exp-1", "第一条记录：周四见", {
            appLabel: "微信",
            occurredAt: IsoDateTime.make("2026-12-15T14:20:00.000Z"),
            meta: { rewriteAction: "polish" },
          }),
          makeEvent("exp-2", "Second line item\nwith newline", {
            kind: "ai_ask",
            scene: "note",
            appLabel: null,
            occurredAt: IsoDateTime.make("2026-12-16T08:15:00.000Z"),
          }),
        ],
      });
      const promoted = yield* store.promoteToMemory(owner, { eventId: "exp-1" });

      const jsonExport = yield* store.exportEvents(owner, { format: "json" });
      assert.equal(jsonExport.format, "json");
      assert.equal(jsonExport.eventCount, 2);
      assert.equal(jsonExport.filename, "silan-ime-typing-2026-12-16.json");
      const parsed = JSON.parse(jsonExport.content) as {
        version: number;
        eventCount: number;
        events: Array<{
          eventId: string;
          text: string;
          appLabel: string | null;
          digestedMemoryId: string | null;
          meta: Record<string, unknown> | null;
        }>;
      };
      assert.equal(parsed.version, 1);
      assert.equal(parsed.eventCount, 2);
      assert.deepStrictEqual(
        parsed.events.map((e) => e.eventId),
        ["exp-2", "exp-1"],
      );
      assert.equal(parsed.events[1]?.digestedMemoryId, promoted.memory.id);
      assert.deepStrictEqual(parsed.events[1]?.meta, { rewriteAction: "polish" });

      const mdExport = yield* store.exportEvents(owner, { format: "markdown" });
      assert.equal(mdExport.format, "markdown");
      assert.equal(mdExport.eventCount, 2);
      assert.equal(mdExport.filename, "silan-ime-typing-2026-12-16.md");
      assert.include(mdExport.content, "## 2026-12-16");
      assert.include(mdExport.content, "## 2026-12-15");
      assert.include(mdExport.content, "第一条记录：周四见");
      assert.include(mdExport.content, "Second line item");
      assert.include(mdExport.content, "app: 微信");
      assert.include(mdExport.content, "device: Lenovo TB324ZC");
      assert.include(mdExport.content, promoted.memory.id);
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "expires typing inbox records older than 90 days via daily Scheduler sweep without deleting promoted memories",
    () => {
      const registered: Array<{ readonly name: string; readonly run: Effect.Effect<void> }> = [];
      const schedulerSpy = Layer.succeed(Scheduler.Scheduler, {
        register: <E, R>(name: string, runDueWork: Effect.Effect<void, E, R>) =>
          Effect.gen(function* () {
            const context = yield* Effect.context<R>();
            registered.push({
              name,
              run: runDueWork.pipe(Effect.provideContext(context), Effect.ignore),
            });
          }),
      });

      return Effect.gen(function* () {
        const store = yield* SilanImeTypingStore;
        const memoryStore = yield* SilanMemoryStore.SilanMemoryStore;
        const job = registered.find((entry) => entry.name === "silan-ime-typing-retention");
        assert.isDefined(job);

        const t0 = Date.parse("2026-09-01T00:00:00.000Z");
        yield* TestClock.setTime(t0);
        yield* store.ingestBatch({
          sessionId: deviceA,
          events: [
            makeEvent("ret-old", "九十天前的旧记录", {
              occurredAt: IsoDateTime.make("2026-09-01T00:00:00.000Z"),
            }),
          ],
        });
        const promoted = yield* store.promoteToMemory(owner, { eventId: "ret-old" });
        yield* memoryStore.confirm(owner, {
          memoryId: promoted.memory.id,
          expectedRevision: promoted.memory.revision,
        });

        // Second record arrives 12 hours later; third record arrives 10 days later.
        yield* TestClock.setTime(t0 + 12 * HOUR_MS);
        yield* store.ingestBatch({
          sessionId: deviceA,
          events: [
            makeEvent("ret-soon", "十二小时后的记录", {
              occurredAt: IsoDateTime.make("2026-09-01T12:00:00.000Z"),
            }),
          ],
        });

        yield* TestClock.setTime(t0 + 10 * DAY_MS);
        yield* store.ingestBatch({
          sessionId: deviceA,
          events: [
            makeEvent("ret-fresh", "十天后的新记录", {
              occurredAt: IsoDateTime.make("2026-09-11T00:00:00.000Z"),
            }),
          ],
        });

        // At t0 + 90d + 1h: ret-old is expired (>90d), ret-soon is 89d13h old, ret-fresh is 80d old.
        const sweep1 = t0 + IME_TYPING_RETENTION_DAYS * DAY_MS + HOUR_MS;
        yield* TestClock.setTime(sweep1);
        yield* job!.run;
        assert.deepStrictEqual(
          (yield* store.list(owner)).events.map((e) => e.eventId),
          ["ret-fresh", "ret-soon"],
        );

        // Promoted long-term memory survived inbox expiry!
        const survivingMemory = yield* memoryStore.get(
          owner,
          SilanMemoryId.make(promoted.memory.id),
        );
        assert.isNotNull(survivingMemory);

        // 18h later (< 24h cadence): ret-soon is now >90d old, but daily gate skips until 24h elapse.
        yield* TestClock.setTime(sweep1 + 18 * HOUR_MS);
        yield* job!.run;
        assert.equal((yield* store.list(owner)).totalCount, 2);

        // 24h after sweep1: daily gate opens and prunes ret-soon, leaving ret-fresh.
        yield* TestClock.setTime(sweep1 + DAY_MS);
        yield* job!.run;
        assert.deepStrictEqual(
          (yield* store.list(owner)).events.map((e) => e.eventId),
          ["ret-fresh"],
        );
      }).pipe(Effect.provide(makeTestLayer(schedulerSpy)));
    },
  );
});
