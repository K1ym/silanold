import { assert, it } from "@effect/vitest";
import { CommandId } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanPrincipalId,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import {
  type SilanModelRequest,
  type SilanModelToolCall,
  type SilanModelStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { SilanRunStore } from "../foundation/SilanRunStore.ts";
import { SilanExperiences } from "../memory/SilanExperiences.ts";
import { SilanMemoryStore as UnifiedMemoryStore } from "../memory/SilanMemoryStore.ts";
import { SilanRuntime } from "./SilanRuntime.ts";
import * as SilanStore from "../foundation/SilanStore.ts";
import * as SilanService from "./SilanService.ts";

import {
  appendInput,
  createInput,
  dynamicContextText,
  environmentId,
  generatingInput,
  makeSilanLayer,
  memoryLayer,
  otherOwner,
  owner,
  registerOwner,
  reply,
  silanLayer,
  started,
  toolReply,
} from "./SilanService.testkit.ts";

it.effect(
  "records scoped memory entries, supersedes revisions, and retracts recall atomically",
  () =>
    Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const unified = yield* UnifiedMemoryStore;
      const store = yield* SilanStore.SilanStore;
      yield* registerOwner();
      const first = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: {
          content: "Lavender tea for this conversation. I prefer the window seat.",
        },
      });
      const second = yield* service.createConversation(owner, {
        commandId: CommandId.make("second conversation"),
        initialMessage: { content: "I changed my mind. I prefer the aisle seat." },
      });
      assert.ok(first.message);
      assert.ok(second.message);
      const memOwner = { environmentId, ownerScope: first.conversation.ownerScope };
      const searchIds = (conversationId: SilanConversationId, query: string) =>
        unified
          .search(memOwner, { actor: { kind: "silan", conversationId }, query })
          .pipe(Effect.map((entries) => entries.map((entry) => entry.id)));

      const initial = yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("record preference"),
        change: {
          action: "record",
          scope: { kind: "global" },
          kind: "preference",
          body: "Prefers the window seat",
        },
      });
      assert.ok(initial.entry);
      for (const includeMemory of [true, false]) {
        const events = yield* service
          .subscribe(owner, { afterSequence: 2, includeMemory })
          .pipe(Stream.take(2), Stream.runCollect);
        const change = events[1];
        assert.equal(change?.sequence, 3);
        assert.equal(change?.type, includeMemory ? "memoryChanged" : "snapshot");
        if (change?.type === "snapshot") assert.isTrue(change.reset);
      }
      assert.equal((yield* searchIds(second.conversation.id, "window"))[0], initial.entry.id);

      const local = yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("local preference"),
        change: {
          action: "record",
          scope: { kind: "conversation", conversationId: first.conversation.id },
          kind: "preference",
          body: "Lavender tea",
        },
      });
      assert.ok(local.entry);
      assert.equal((yield* searchIds(first.conversation.id, "lavender"))[0], local.entry.id);
      assert.deepEqual(yield* searchIds(second.conversation.id, "lavender"), []);

      const candidate = yield* unified.record(memOwner, {
        scope: { kind: "global" },
        conversationId: first.conversation.id,
        kind: "preference",
        origin: "silanInferred",
        author: { kind: "silan" },
        status: "candidate",
        body: "Prefers silence",
      });
      assert.equal(candidate.status, "candidate");
      assert.deepEqual(yield* searchIds(first.conversation.id, "silence"), []);

      const epochBeforeRevise = yield* store.readScopeContextEpoch(owner);
      const revised = yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("revise preference"),
        change: {
          action: "revise",
          memoryId: initial.entry.id,
          expectedRevision: initial.entry.revision,
          body: "Prefers the aisle seat",
        },
      });
      assert.ok(revised.entry);
      assert.equal(yield* store.readScopeContextEpoch(owner), epochBeforeRevise + 1);
      const lineage = yield* unified.listLineage(memOwner, initial.entry.id);
      const old = lineage.find(({ id }) => id === initial.entry!.id);
      assert.equal(old?.status, "superseded");
      assert.equal(old?.supersededBy, revised.entry.id);
      assert.deepEqual(yield* searchIds(first.conversation.id, "window"), []);
      assert.equal((yield* searchIds(first.conversation.id, "aisle"))[0], revised.entry.id);

      const conflict = yield* service
        .mutateMemoryEntry(owner, {
          commandId: CommandId.make("retract preference"),
          change: {
            action: "retract",
            memoryId: revised.entry.id,
            expectedRevision: initial.entry.revision,
          },
        })
        .pipe(Effect.flip);
      assert.equal(conflict._tag, "SilanMemoryEntryError");
      if (conflict._tag === "SilanMemoryEntryError")
        assert.equal(conflict.reason, "revisionConflict");
      const epochBeforeRetract = yield* store.readScopeContextEpoch(owner);
      const retracted = yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("retract preference ok"),
        change: {
          action: "retract",
          memoryId: revised.entry.id,
          expectedRevision: revised.entry.revision,
        },
      });
      assert.equal(yield* store.readScopeContextEpoch(owner), epochBeforeRetract + 1);
      assert.equal(retracted.entry?.status, "retracted");
      assert.deepEqual(yield* searchIds(second.conversation.id, "aisle"), []);

      const confirmed = yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("confirm inference"),
        change: {
          action: "confirm",
          memoryId: candidate.id,
          expectedRevision: candidate.revision,
        },
      });
      assert.equal(confirmed.entry?.status, "active");
      assert.equal(confirmed.entry?.origin, "silanInferred");
      assert.isTrue(confirmed.entry?.confirmed);
    }).pipe(Effect.provide(memoryLayer)),
);

it.effect("keeps an independent remembrance and forgets its full revision chain", () => {
  const source = "I sat by the harbor at dusk. I'd like to remember it.";
  const original = "Harbor lanterns glowed in the fog.";
  const corrected = "Harbor lanterns glowed beneath an indigo sky.";
  const requests: SilanModelRequest[] = [];
  const driver = makeSilanLayer((request) => {
    requests.push(request);
    if (requests.length !== 1) return reply("I hear you.");
    return Stream.fromIterable<SilanModelStreamEvent>([
      started,
      {
        type: "toolCallCompleted",
        index: 0,
        toolCallId: "record-memory",
        toolName: "saveMemory",
        arguments: {
          action: "record",
          scope: "global",
          origin: "silanInferred",
          kind: "commemorative",
          quote: source,
          text: original,
        },
      },
      { type: "completed", finishReason: "tool_calls" },
    ]);
  });

  return Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const store = yield* SilanStore.SilanStore;
    const runs = yield* SilanRunStore;
    const memory = yield* UnifiedMemoryStore;
    const sql = yield* SqlClient.SqlClient;
    yield* registerOwner();
    yield* registerOwner(otherOwner);
    const first = yield* service.createConversation(owner, {
      ...createInput,
      initialMessage: { content: source, runRequest: { materials: [] } },
    });
    const scope = { ...first.conversation, conversationId: first.conversation.id };
    const memOwner = { environmentId, ownerScope: scope.ownerScope };
    yield* runtime.drain("foreground");

    const [candidate] = (yield* service.listMemoryEntries(otherOwner, {})).entries;
    assert.ok(candidate);
    assert.include(candidate, {
      status: "candidate",
      origin: "silanInferred",
      kind: "commemorative",
      body: original,
    });
    assert.deepEqual(
      yield* memory.search(memOwner, {
        actor: { kind: "silan", conversationId: scope.conversationId },
        query: "Harbor lanterns",
      }),
      [],
    );
    assert.notInclude(JSON.stringify(requests[1]?.messages), candidate.id);
    assert.notInclude(JSON.stringify(requests[1]?.messages), original);
    const [marker, event] = yield* service
      .subscribe(otherOwner, {
        afterSequence: 1,
        includeMemory: true,
      })
      .pipe(Stream.take(2), Stream.runCollect);
    assert.equal(marker?.type, "snapshot");
    assert.equal(event?.type, "memoryChanged");

    const mutate = (
      command: string,
      change: Parameters<typeof service.mutateMemoryEntry>[1]["change"],
    ) =>
      service.mutateMemoryEntry(owner, {
        commandId: CommandId.make(command),
        change,
      });
    const unconfirmedPause = yield* mutate("pause unconfirmed memory", {
      action: "pause",
      memoryId: candidate.id,
      expectedRevision: candidate.revision,
    }).pipe(Effect.flip);
    assert.include(unconfirmedPause, { _tag: "SilanMemoryEntryError", reason: "invalidChange" });
    const confirmed = yield* mutate("confirm memory", {
      action: "confirm",
      memoryId: candidate.id,
      expectedRevision: candidate.revision,
    });
    assert.ok(confirmed.entry);
    const [recalled] = yield* memory.search(memOwner, {
      actor: { kind: "silan", conversationId: scope.conversationId },
      query: "Harbor lanterns",
    });
    assert.include(recalled, { id: candidate.id, origin: "silanInferred", body: original });

    const revised = yield* mutate("revise memory", {
      action: "revise",
      memoryId: confirmed.entry.id,
      expectedRevision: confirmed.entry.revision,
      body: corrected,
    });
    assert.ok(revised.entry);
    const lineage = yield* memory.listLineage(memOwner, candidate.id);
    const [prior, current] = lineage;
    assert.ok(current);
    assert.ok(prior);
    assert.include(current, {
      id: revised.entry.id,
      status: "active",
      body: corrected,
    });
    assert.include(prior, { id: candidate.id, status: "superseded", supersededBy: current.id });
    assert.equal(current.revision, prior.revision + 1);
    assert.deepEqual(current.source, candidate.source);
    assert.deepEqual(
      yield* memory.search(memOwner, {
        actor: { kind: "silan", conversationId: scope.conversationId },
        query: "fog",
      }),
      [],
    );

    const generate = (command: string) =>
      service.createConversation(owner, {
        commandId: CommandId.make(command),
        initialMessage: {
          content: "What do you remember about the harbor lanterns?",
          runRequest: { materials: [] },
        },
      });
    yield* generate("recall before forget");
    yield* runtime.drain("foreground");
    const beforeForget = requests.at(-1);
    assert.include(dynamicContextText(beforeForget?.messages), corrected);

    const epoch = yield* store.readScopeContextEpoch(owner);
    yield* sql`
      INSERT INTO silan_context_checkpoints (
        environment_id, owner_scope, conversation_id, scope_context_epoch, through_ordinal,
        anchors_json
      ) VALUES (
        ${scope.environmentId}, ${scope.ownerScope}, ${scope.conversationId}, ${epoch}, 1,
        ${JSON.stringify({ version: 2, anchors: [{ kind: "decision", text: corrected }] })}
      )
    `;

    const deleted = yield* mutate("forget memory", {
      action: "forget",
      memoryId: current.id,
      expectedRevision: current.revision,
    });
    assert.isTrue(deleted.deleted);
    assert.equal(yield* store.readScopeContextEpoch(owner), epoch + 1);
    assert.deepEqual((yield* service.listMemoryEntries(owner, {})).entries, []);
    assert.deepEqual(yield* sql`SELECT * FROM silan_memory_entry_fts_content`, []);
    assert.deepEqual(yield* sql`SELECT * FROM silan_context_checkpoints`, []);
    assert.deepEqual(yield* sql`SELECT content FROM silan_experiences`, [{ content: source }]);
    assert.isFalse(
      yield* store.saveContextCheckpoint(scope, epoch, 0, [], { through: 1, anchors: [] }),
    );
    const receipts = JSON.stringify(yield* sql`SELECT result_json FROM silan_command_receipts`);
    assert.notInclude(receipts, original);
    assert.notInclude(receipts, corrected);

    const next = yield* generate("recall after forget");
    yield* runtime.drain("foreground");
    assert.ok(next.runId);
    assert.equal((yield* runs.get(next.runId))?.status, "completed");
    assert.notInclude(JSON.stringify(requests.at(-1)?.messages), corrected);
    assert.deepEqual(requests.at(-1)?.messages[0], beforeForget?.messages[0]);
    assert.deepEqual(requests.at(-1)?.tools, beforeForget?.tools);
  }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
});

it.effect("ranks active in-scope memories and restores paused memory recall", () =>
  Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const memory = yield* UnifiedMemoryStore;
    const sql = yield* SqlClient.SqlClient;
    yield* registerOwner();
    const created = yield* service.createConversation(owner, createInput);
    assert.ok(created.message);
    const scope = { ...created.conversation, conversationId: created.conversation.id };
    const memOwner = { environmentId, ownerScope: scope.ownerScope };
    const otherSpace = (yield* service.mutateSpace(owner, {
      commandId: CommandId.make("keep harbor space"),
      change: { action: "create", title: "Harbor", goal: "Keep comparing lanterns." },
    })).space;

    const record = (body: string, spaceId?: SilanSpaceId) =>
      service
        .mutateMemoryEntry(owner, {
          commandId: CommandId.make(body),
          change: {
            action: "record",
            scope: spaceId ? { kind: "space", spaceId } : { kind: "global" },
            kind: "fact",
            body,
          },
        })
        .pipe(Effect.map((r) => r.entry!));

    const rare = yield* record('Stones, v2.10, and "记忆".');
    yield* record("Lantern one", otherSpace.id);
    yield* TestClock.adjust("1 second");
    const newer = yield* record("Lantern two");
    const pauseTarget = yield* record("Stones three");
    const changeRecall = (action: "pause" | "resume", target: SilanMemoryEntry) =>
      service
        .mutateMemoryEntry(owner, {
          commandId: CommandId.make(action),
          change: { action, memoryId: target.id, expectedRevision: target.revision },
        })
        .pipe(Effect.map((r) => r.entry!));
    const paused = yield* changeRecall("pause", pauseTarget);

    const retrieveIds = (query: string) =>
      memory
        .search(memOwner, { actor: { kind: "silan", conversationId: scope.conversationId }, query })
        .pipe(Effect.map((entries) => entries.map((entry) => entry.id)));
    // The space-scoped memory is invisible to a space-less conversation, so
    // only global hits rank.
    assert.deepEqual(new Set(yield* retrieveIds("stones lantern")), new Set([newer.id, rare.id]));
    assert.deepEqual(yield* retrieveIds('"记忆" OR v2.10 NOT'), [rare.id]);
    assert.deepEqual(yield* retrieveIds("?!"), []);

    const entries = (yield* service.listMemoryEntries(owner, {})).entries;
    const pausedEntry = entries.find(({ id }) => id === paused.id);
    assert.include(pausedEntry, { status: "paused", body: "Stones three" });

    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO silan_scope_states VALUES (${environmentId}, 'personal:other', 'other', 0, 0, ${now}, ${now})
    `;
    yield* memory.record(
      { environmentId, ownerScope: SilanScopeId.make("personal:other") },
      {
        scope: { kind: "global" },
        kind: "fact",
        origin: "userStated",
        author: { kind: "user", principalId: SilanPrincipalId.make("other") },
        body: "stones",
        now,
      },
    );
    assert.deepEqual(new Set(yield* retrieveIds("stones lantern")), new Set([newer.id, rare.id]));
    const revised = (yield* service.mutateMemoryEntry(owner, {
      commandId: CommandId.make("revise paused stones"),
      change: {
        action: "revise",
        memoryId: paused.id,
        expectedRevision: paused.revision,
        body: "Stones revised",
      },
    })).entry!;
    const revisedEntries = (yield* service.listMemoryEntries(owner, {})).entries;
    assert.equal(revisedEntries.find(({ id }) => id === revised.id)?.status, "paused");
    assert.deepEqual(yield* retrieveIds("revised"), []);
    yield* changeRecall("resume", revised);
    assert.deepEqual(new Set(yield* retrieveIds("stones")), new Set([revised.id, rare.id]));
  }).pipe(Effect.provide(silanLayer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)))),
);

it.effect.each(["before enqueue", "while queued"] as const)(
  "preserves both sides of the conversation after a correction elsewhere %s",
  (timing) => {
    const requests: SilanModelRequest[] = [];
    const driver = makeSilanLayer((request) => {
      requests.push(request);
      return reply(`Acknowledged ${requests.length}.`);
    });
    return Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const runs = yield* SilanRunStore;
      yield* registerOwner();
      const first = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: {
          content: "Our talk is about Project Alpha.",
          runRequest: { materials: [] },
        },
      });
      yield* runtime.drain("foreground");
      const second = yield* service.appendUserMessage(owner, {
        ...generatingInput,
        content: "The report is due Friday.",
      });
      yield* runtime.drain("foreground");
      const other = yield* service.createConversation(owner, {
        commandId: CommandId.make("preferences conversation"),
        initialMessage: { content: "I like tea." },
      });
      assert.ok(other.message);
      const recordedTea = (yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("record tea"),
        change: {
          action: "record",
          scope: { kind: "global" },
          kind: "preference",
          body: "Likes tea",
        },
      })).entry!;
      const retract = service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("correct tea"),
        change: {
          action: "retract",
          memoryId: recordedTea.id,
          expectedRevision: recordedTea.revision,
        },
      });
      if (timing === "before enqueue") yield* retract;
      const next = yield* service.appendUserMessage(owner, {
        ...generatingInput,
        conversationId: first.conversation.id,
        commandId: CommandId.make("follow up on Alpha"),
        expectedRevision: second.conversation.revision,
        content: "Continue please.",
      });
      if (timing === "while queued") yield* retract;
      assert.ok(next.runId);
      yield* runtime.drain("foreground");
      assert.include(yield* runs.get(next.runId), { status: "completed", failure: null });
      assert.lengthOf(requests, 3);
      assert.deepEqual(
        requests[2]?.messages
          .filter(({ role }) => role !== "system")
          .slice(-5)
          .map(({ content }) => content),
        [
          "Our talk is about Project Alpha.",
          "Acknowledged 1.",
          "The report is due Friday.",
          "Acknowledged 2.",
          "Continue please.",
        ],
      );
      assert.notInclude(dynamicContextText(requests[2]?.messages), "Likes tea");
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  },
);

it.effect(
  "rebuilds model context after an in-turn retraction without losing the visible reply",
  () => {
    const preference = "window seat";
    const quote = "Forget my window seat preference.";
    let recorded: SilanMemoryEntry | undefined;
    const driver = makeSilanLayer((request) => {
      const tool = request.messages.find(({ role }) => role === "tool");
      if (tool) {
        assert.include(tool.content, '"status":"retracted"');
        assert.notInclude(dynamicContextText(request.messages), preference);
        assert.isTrue(request.messages.some(({ content }) => content?.includes("Outdated draft")));
        return reply("I removed that preference.");
      }
      assert.ok(recorded);
      assert.include(dynamicContextText(request.messages), preference);
      return Stream.fromIterable<SilanModelStreamEvent>([
        started,
        { type: "textDelta", text: "Outdated draft 🪟. " },
        {
          type: "toolCallCompleted",
          index: 0,
          toolCallId: "retract",
          toolName: "saveMemory",
          arguments: {
            action: "retract",
            quote,
            memoryId: recorded.id,
            expectedRevision: recorded.revision,
          },
        },
        { type: "completed", finishReason: "tool_calls" },
      ]);
    });
    return Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const store = yield* SilanStore.SilanStore;
      const runs = yield* SilanRunStore;
      yield* registerOwner();
      const first = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: { content: "I prefer a window seat." },
      });
      assert.ok(first.message);
      recorded = (yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("record seat"),
        change: {
          action: "record",
          scope: { kind: "global" },
          kind: "preference",
          body: preference,
        },
      })).entry;
      assert.ok(recorded);
      const epochBeforeRun = yield* store.readScopeContextEpoch(owner);
      const next = yield* service.createConversation(owner, {
        commandId: CommandId.make("forget seat"),
        initialMessage: { content: quote, runRequest: { materials: [] } },
      });
      assert.ok(next.runId);
      assert.ok(next.message);
      yield* runtime.drain("foreground");
      const run = yield* runs.get(next.runId);
      assert.equal(run?.status, "completed");
      assert.equal(run?.text, "Outdated draft 🪟. I removed that preference.");
      assert.equal(run?.epoch, epochBeforeRun + 1);
      const scope = { ...next.conversation, conversationId: next.conversation.id };
      assert.equal(
        (yield* runs.contextOutputs(scope, [next.message.id])).get(next.message.id)?.text,
        run?.text,
      );
      assert.equal(
        (yield* runs.contextOutputs(scope, [next.message.id], true)).get(next.message.id)?.text,
        "I removed that preference.",
      );
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  },
);

it.effect("saves one private emotion candidate when Silan retries with paraphrases", () => {
  const quote = "I had a terrible rehearsal today.";
  const paraphrases = [
    "The rehearsal left the user discouraged.",
    "The user feels low after a rough rehearsal.",
    "The rehearsal was upsetting for the user.",
    "The user is frustrated with how rehearsal went.",
  ] as const;
  const requests: SilanModelRequest[] = [];
  const answer = "That sounds like a rough day. I'm here if you want to vent.";
  const driver = makeSilanLayer((request) => {
    requests.push(request);
    const round = requests.length;
    if (round === 1 || round === 3) return toolReply("searchMemory", { query: "rehearsal" });
    const text = paraphrases[round < 3 ? round - 2 : round - 3];
    if (!text) return reply(answer);
    return toolReply("saveMemory", {
      action: "record",
      quote,
      origin: "silanInferred",
      scope: "conversation",
      kind: "preference",
      inferenceCategory: "emotion",
      text,
    });
  });
  return Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const { conversation } = yield* service.createConversation(owner, {
      ...createInput,
      initialMessage: {
        content: `${quote} Mostly I just needed to vent.`,
        runRequest: { materials: [] },
      },
    });
    yield* runtime.drain("foreground");
    const { entries } = yield* service.listMemoryEntries(owner, {
      conversationId: conversation.id,
    });
    assert.lengthOf(entries, 1);
    const candidate = entries[0]!;
    assert.include(candidate, { status: "candidate", body: paraphrases[0] });
    const { runs } = yield* service.getConversation(owner, {
      conversationId: conversation.id,
      includeRuns: true,
    });
    assert.include(runs?.[0], { status: "completed", text: answer });
    const modelRequests = JSON.stringify(requests);
    assert.notInclude(modelRequests, candidate.id);
    for (const text of paraphrases) assert.notInclude(modelRequests, text);
    const tools = requests.slice(1).map(({ messages }) => {
      const last = messages.at(-1);
      assert.equal(last?.role, "tool");
      return JSON.parse(last!.content!);
    });
    const privateSave = {
      saved: true,
      message: "Saved privately for the user's review. Do not save it again in this conversation.",
    };
    assert.deepEqual(tools[0]?.entries, []);
    assert.deepEqual(tools[1], privateSave);
    assert.deepEqual(tools[2]?.entries, []);
    assert.deepEqual(tools[3], privateSave);
    assert.deepEqual(tools[4], privateSave);
    assert.include(tools[5], { error: "memoryWriteLimit", retryable: false });
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});

it.effect("deduplicates sensitive candidates by conversation, category and source message", () =>
  Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const unified = yield* UnifiedMemoryStore;
    const experiences = yield* SilanExperiences;
    const { conversation, message } = yield* service.createConversation(owner, createInput);
    assert.ok(message);
    const memOwner = { environmentId, ownerScope: conversation.ownerScope };
    const exp1 = yield* experiences.captureMessage(
      { ...memOwner, conversationId: conversation.id },
      message.id,
      DateTime.formatIso(yield* DateTime.now),
    );
    const source1 = {
      kind: "userMessage" as const,
      id: exp1.experienceId,
      revision: exp1.experienceRevision,
    };
    const first = yield* unified.record(memOwner, {
      scope: { kind: "conversation", conversationId: conversation.id },
      conversationId: conversation.id,
      kind: "preference",
      origin: "silanInferred",
      author: { kind: "silan" },
      inferenceCategory: "emotion",
      source: source1,
      body: "Feels discouraged.",
    });
    const duplicate = yield* unified.record(memOwner, {
      scope: { kind: "conversation", conversationId: conversation.id },
      conversationId: conversation.id,
      kind: "preference",
      origin: "silanInferred",
      author: { kind: "silan" },
      inferenceCategory: "emotion",
      source: source1,
      body: "Feels low.",
    });
    assert.deepEqual(duplicate, first);
    const ownerScopedRetry = yield* unified.record(memOwner, {
      scope: { kind: "global" },
      conversationId: conversation.id,
      kind: "preference",
      origin: "silanInferred",
      author: { kind: "silan" },
      inferenceCategory: "emotion",
      source: source1,
      body: "Feels low.",
    });
    assert.deepEqual(ownerScopedRetry, first);
    const otherCategory = yield* unified.record(memOwner, {
      scope: { kind: "conversation", conversationId: conversation.id },
      conversationId: conversation.id,
      kind: "preference",
      origin: "thirdPartyClaim",
      author: { kind: "silan" },
      source: source1,
      body: "A friend had a rough day.",
    });
    assert.equal(otherCategory.inferenceCategory, "thirdParty");
    assert.notEqual(otherCategory.id, first.id);
    const { message: nextMessage } = yield* service.appendUserMessage(owner, appendInput);
    const exp2 = yield* experiences.captureMessage(
      { ...memOwner, conversationId: conversation.id },
      nextMessage.id,
      DateTime.formatIso(yield* DateTime.now),
    );
    const next = yield* unified.record(memOwner, {
      scope: { kind: "conversation", conversationId: conversation.id },
      conversationId: conversation.id,
      kind: "preference",
      origin: "silanInferred",
      author: { kind: "silan" },
      inferenceCategory: "emotion",
      source: { kind: "userMessage", id: exp2.experienceId, revision: exp2.experienceRevision },
      body: "Feels discouraged.",
    });
    assert.notEqual(next.id, first.id);
    assert.lengthOf(
      (yield* service.listMemoryEntries(owner, { conversationId: conversation.id })).entries,
      3,
    );
  }).pipe(Effect.provide(memoryLayer)),
);

it.effect("guides a rejected memory revision before applying a grounded replacement", () => {
  const quote = "The rehearsal moved to Friday.";
  const content = `${quote} Revise the saved understanding so Thursday is superseded.`;
  let recorded: SilanMemoryEntry | undefined;
  let requests = 0;
  const driver = makeSilanLayer((request) => {
    assert.ok(recorded);
    requests += 1;
    const last = request.messages.at(-1);
    const target = {
      action: "revise",
      quote,
      memoryId: recorded.id,
      expectedRevision: recorded.revision,
    };
    if (requests === 1)
      return toolReply("saveMemory", {
        ...target,
        quote: "Not in the user message",
        text: "The rehearsal is on Friday.",
      });
    if (requests === 2) {
      assert.match(last?.content ?? "", /quote must be an exact excerpt/);
      return toolReply("saveMemory", {
        ...target,
        scope: "conversation",
        origin: "userStated",
        text: quote,
      });
    }
    assert.include(last?.content, '"status":"active"');
    return reply("I updated the saved rehearsal date to Friday.");
  });
  return Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const unified = yield* UnifiedMemoryStore;
    const runtime = yield* SilanRuntime;
    const { conversation, message } = yield* service.createConversation(owner, createInput);
    assert.ok(message);
    recorded = yield* unified.record(
      { environmentId, ownerScope: conversation.ownerScope },
      {
        scope: { kind: "conversation", conversationId: conversation.id },
        kind: "preference",
        origin: "userStated",
        author: { kind: "silan" },
        body: "The rehearsal is on Thursday.",
      },
    );
    assert.ok(recorded);
    yield* service.appendUserMessage(owner, { ...generatingInput, content });
    yield* runtime.drain("foreground");
    const lineage = yield* unified.listLineage(
      { environmentId, ownerScope: conversation.ownerScope },
      recorded.id,
    );
    const active = lineage.find((entry) => entry.status === "active");
    assert.ok(active);
    assert.equal(active.body, quote);
    assert.include(
      lineage.find((entry) => entry.id === recorded?.id),
      {
        status: "superseded",
        supersededBy: active.id,
      },
    );
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});

it.effect.each(["searchMemory", "listAgenda"] as const)(
  "keeps unadopted suggestions private through %s",
  (operation) => {
    const requests: SilanModelRequest[] = [];
    const driver = makeSilanLayer((request) => {
      requests.push(request);
      if (request.messages.some(({ role }) => role === "tool")) return reply("Done.");
      if (operation === "searchMemory") return toolReply("searchMemory", { query: "cedar" });
      return toolReply("listAgenda", {});
    });
    return Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const unified = yield* UnifiedMemoryStore;
      const runtime = yield* SilanRuntime;
      yield* registerOwner();
      const { conversation, message } = yield* service.createConversation(owner, createInput);
      assert.ok(message);
      const privateCandidate = yield* unified.record(
        { environmentId, ownerScope: conversation.ownerScope },
        {
          scope: { kind: "global" },
          conversationId: conversation.id,
          kind: "preference",
          origin: "silanInferred",
          author: { kind: "silan" },
          status: "candidate",
          body: "Private cedar inference",
        },
      );
      const quote = "Handle the private cedar suggestion.";
      yield* service.appendUserMessage(owner, {
        ...appendInput,
        conversationId: conversation.id,
        content: quote,
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      const result = requests[1]?.messages.find(({ role }) => role === "tool")?.content;
      assert.isString(result);
      assert.notInclude(result, privateCandidate.id);
      assert.notInclude(result, "Private cedar");
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  },
);

it.effect(
  "learns working defaults across conversations, expires them and suppresses older evidence",
  () => {
    const requests: SilanModelRequest[] = [];
    let proposal: SilanModelToolCall["arguments"] | undefined;
    const driver = makeSilanLayer((request) => {
      requests.push(request);
      if (proposal && !request.messages.some(({ role }) => role === "tool")) {
        return toolReply("proposeWorkingRule", proposal);
      }
      return reply("Here is the draft.");
    });
    return Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const unified = yield* UnifiedMemoryStore;
      const store = yield* SilanStore.SilanStore;
      const runtime = yield* SilanRuntime;
      yield* registerOwner(owner, 24 * 100);
      const key = "statusDraft.format";
      let next = 0;
      const work = Effect.fn("SilanTest.work")(function* (
        quote: string,
        value?: string,
        origin: "silanInferred" | "userStated" = "silanInferred",
      ) {
        const id = ++next;
        const { conversation, message } = yield* service.createConversation(owner, {
          commandId: CommandId.make(`rule-conversation-${id}`),
          initialMessage: { content: quote },
        });
        assert.ok(message);
        proposal = value
          ? {
              ruleKey: key,
              ruleValue: value,
              sourceMessageId: message.id,
              quote,
              origin,
            }
          : undefined;
        const first = requests.length;
        const appended = yield* service.appendUserMessage(owner, {
          commandId: CommandId.make(`rule-generation-${id}`),
          conversationId: conversation.id,
          expectedRevision: conversation.revision,
          content: origin === "userStated" ? quote : "Draft a status update.",
          runRequest: { materials: [] },
        });
        if (proposal && origin === "userStated")
          proposal = { ...proposal, sourceMessageId: appended.message.id };
        yield* runtime.drain("foreground");
        yield* runtime.drain("summary");
        return { conversation, context: dynamicContextText(requests[first]?.messages) };
      });
      const a = yield* work("Use bullets for the deployment update.", "bullets");
      const memOwner = { environmentId, ownerScope: a.conversation.ownerScope };
      const panel = () =>
        service.listMemoryEntries(owner, {
          kinds: ["workingRule"],
          includeSuppressed: true,
        });
      assert.equal(
        (yield* panel()).entries.find(
          (entry) =>
            entry.scope.kind === "conversation" && entry.scope.conversationId === a.conversation.id,
        )?.status,
        "active",
      );
      assert.notInclude((yield* work("Write a new status draft.")).context, "workingDefaults");
      yield* work("Use bullets for the deployment update.", "bullets");
      assert.notInclude((yield* work("Draft another update.")).context, "workingDefaults");
      yield* work("The migration update should be a bulleted list.", "bullets");
      yield* work("Only this time, use paragraphs for the update.", "paragraphs");
      assert.include(
        (yield* work("Write a fresh progress update.")).context,
        '"workingDefaults":[{"artifact":"statusDraft","dimension":"format","value":"bullets","basis":"inferred"}]',
      );
      yield* TestClock.adjust("30 days");
      assert.notInclude((yield* work("Write another progress update.")).context, "workingDefaults");
      yield* work("Give the launch update in bullets.", "bullets");
      yield* work("Make bullets for the rollout update.", "bullets");
      const promoted = (yield* panel()).entries.find(
        (entry) => entry.scope.kind === "global" && entry.status === "active",
      );
      assert.ok(promoted);
      yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("retract-policy"),
        change: {
          action: "retract",
          memoryId: promoted.id,
          expectedRevision: promoted.revision,
        },
      });
      yield* work("Bullets suit this infrastructure update.", "bullets");
      assert.notInclude(
        (yield* work("Prepare an unrelated progress update.")).context,
        "workingDefaults",
      );
      yield* work("The incident report should use bullets.", "bullets");
      const replacement = (yield* panel()).entries.find(
        (entry) => entry.scope.kind === "global" && entry.status === "active",
      );
      assert.ok(replacement);
      yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("block-policy"),
        change: {
          action: "block",
          memoryId: replacement.id,
          expectedRevision: replacement.revision,
        },
      });
      assert.isAbove(yield* store.readScopeContextEpoch(owner), 0);
      yield* work("Organize the next update as bullet points.", "bullets");
      yield* work("Use a list for the upgrade report.", "bullets");
      assert.notInclude(
        (yield* work("Use bullets for this status update.")).context,
        "workingDefaults",
      );
      assert.isTrue(
        (yield* panel()).suppressions?.some(
          (s) => s.scopeKind === "global" && s.ruleKey === key && s.mode === "block",
        ),
      );
      yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("unblock-policy"),
        change: {
          action: "unblock",
          scopeKind: "global",
          scopeId: "",
          ruleKey: key,
        },
      });
      yield* work("Use bullet points for the report on the outage.", "bullets");
      assert.notInclude((yield* work("Draft today's update.")).context, "workingDefaults");
      yield* work("Use a bulleted list in the final release report.", "bullets");
      const previous = (yield* panel()).entries.find(
        (entry) => entry.scope.kind === "global" && entry.status === "active",
      );
      assert.ok(previous);
      yield* work("From now on, write status updates in paragraphs.", "paragraphs", "userStated");
      const written = (yield* panel()).entries;
      const stated = written.find(
        (entry) => entry.scope.kind === "global" && entry.status === "active",
      );
      assert.equal(stated?.origin, "userStated");
      assert.isNull(stated?.expiresAt);
      const prevAfter = yield* unified.get(memOwner, previous.id);
      assert.equal(prevAfter?.supersededBy, stated?.id);
      yield* TestClock.adjust("31 days");
      assert.include(
        (yield* work("Write a status update for the release.")).context,
        '"workingDefaults":[{"artifact":"statusDraft","dimension":"format","value":"paragraphs","basis":"stated"}]',
      );
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  },
);

it.effect(
  "blocking a workingRule retracts all active entries for the same ruleKey across covered scopes and clears L0 workingDefaults",
  () =>
    Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const unified = yield* UnifiedMemoryStore;
      yield* registerOwner();

      const conv1 = yield* service.createConversation(owner, {
        commandId: CommandId.make("block-multi-conv-1"),
      });
      const conv2 = yield* service.createConversation(owner, {
        commandId: CommandId.make("block-multi-conv-2"),
      });
      const memOwner = {
        environmentId,
        ownerScope: conv1.conversation.ownerScope,
      };
      const now = "2026-12-04T00:00:00.000Z";

      const globalRule = yield* unified.record(memOwner, {
        scope: { kind: "global" },
        conversationId: conv1.conversation.id,
        kind: "workingRule",
        origin: "userStated",
        author: { kind: "silan" },
        status: "active",
        confirmed: false,
        body: "statusDraft.format = paragraphs",
        ruleKey: "statusDraft.format",
        ruleValue: "paragraphs",
        contextUse: "privateDefault",
        now,
      });
      const conv1Rule = yield* unified.record(memOwner, {
        scope: { kind: "conversation", conversationId: conv1.conversation.id },
        kind: "workingRule",
        origin: "silanInferred",
        author: { kind: "silan" },
        status: "active",
        confirmed: false,
        body: "statusDraft.format = paragraphs",
        ruleKey: "statusDraft.format",
        ruleValue: "paragraphs",
        contextUse: "onRequest",
        now,
      });
      const conv2Rule = yield* unified.record(memOwner, {
        scope: { kind: "conversation", conversationId: conv2.conversation.id },
        kind: "workingRule",
        origin: "silanInferred",
        author: { kind: "silan" },
        status: "active",
        confirmed: false,
        body: "statusDraft.format = bullets",
        ruleKey: "statusDraft.format",
        ruleValue: "bullets",
        contextUse: "onRequest",
        now,
      });
      const unrelatedRule = yield* unified.record(memOwner, {
        scope: { kind: "global" },
        conversationId: conv1.conversation.id,
        kind: "workingRule",
        origin: "userStated",
        author: { kind: "silan" },
        status: "active",
        confirmed: false,
        body: "reply.format = bullets",
        ruleKey: "reply.format",
        ruleValue: "bullets",
        contextUse: "privateDefault",
        now,
      });

      yield* service.mutateMemoryEntry(owner, {
        commandId: CommandId.make("block-multi-rule"),
        change: {
          action: "block",
          memoryId: globalRule.id,
          expectedRevision: globalRule.revision,
        },
      });

      const activeRules = (yield* unified.list(memOwner, {
        kinds: ["workingRule"],
        statuses: ["active"],
        limit: 50,
      })).entries;
      assert.deepStrictEqual(
        activeRules.filter((entry) => entry.ruleKey === "statusDraft.format"),
        [],
      );
      assert.deepStrictEqual(
        activeRules.map((entry) => entry.id),
        [unrelatedRule.id],
      );
      assert.equal((yield* unified.get(memOwner, conv1Rule.id))?.status, "retracted");
      assert.equal((yield* unified.get(memOwner, conv2Rule.id))?.status, "retracted");

      for (const conversationId of [conv1.conversation.id, conv2.conversation.id]) {
        const disclosure = yield* unified.loadDisclosureContext(memOwner, {
          conversationId,
          now,
        });
        assert.isFalse(
          disclosure.workingDefaults.some(
            (item) => item.artifact === "statusDraft" && item.dimension === "format",
          ),
        );
        assert.isTrue(
          disclosure.workingDefaults.some(
            (item) => item.artifact === "reply" && item.dimension === "format",
          ),
        );
      }
    }).pipe(Effect.provide(memoryLayer.pipe(Layer.provide(SqlitePersistence.layerMemory)))),
);
