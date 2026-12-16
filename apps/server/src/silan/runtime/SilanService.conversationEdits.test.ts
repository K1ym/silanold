import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import { CommandId, ProviderInstanceId } from "@t3tools/contracts";
import { SilanConversationId, SilanMessageId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import {
  type SilanModelRequest,
  type SilanModelToolCall,
  type SilanModelStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { SilanWorkId } from "@t3tools/contracts/silan/work";
import { ProviderAdapterRegistryV2 } from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import { SilanExperiences } from "../memory/SilanExperiences.ts";
import { SilanMemoryStore as UnifiedMemoryStore } from "../memory/SilanMemoryStore.ts";
import { SilanRuntime } from "./SilanRuntime.ts";
import * as SilanService from "./SilanService.ts";

import {
  appendInput,
  createInput,
  dynamicContextText,
  environmentId,
  generatingInput,
  makeSilanLayer,
  owner,
  registerOwner,
  reply,
  silanLayer,
  started,
} from "./SilanService.testkit.ts";

it.effect("forks visible dialogue into its own conversation and continues from the branch", () => {
  const requests: SilanModelRequest[] = [];
  const driver = makeSilanLayer((request) => {
    requests.push(request);
    return reply(requests.length === 1 ? "Original answer" : "Branch answer");
  });
  return Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const original = yield* service.createConversation(owner, {
      ...createInput,
      initialMessage: { content: "Shared question", runRequest: { materials: [] } },
    });
    assert.ok(original.message && original.runId);
    yield* runtime.drain("foreground");
    const source = yield* service.appendUserMessage(owner, {
      ...appendInput,
      expectedRevision: original.conversation.revision,
      content: "Only in the original",
    });
    const unified = yield* UnifiedMemoryStore;
    const experiences = yield* SilanExperiences;
    const memOwner = { environmentId, ownerScope: original.conversation.ownerScope };
    const origExp = yield* experiences.captureMessage(
      { ...memOwner, conversationId: original.conversation.id },
      original.message.id,
      DateTime.formatIso(yield* DateTime.now),
    );
    const origSource = {
      kind: "userMessage" as const,
      id: origExp.experienceId,
      revision: origExp.experienceRevision,
    };
    const sharedEntry = yield* unified.record(memOwner, {
      scope: { kind: "conversation", conversationId: original.conversation.id },
      conversationId: original.conversation.id,
      kind: "preference",
      origin: "userStated",
      author: { kind: "user", principalId: original.conversation.createdByPrincipalId },
      source: origSource,
      body: "Inventory is packed",
    });
    yield* unified.record(memOwner, {
      scope: { kind: "conversation", conversationId: original.conversation.id },
      conversationId: original.conversation.id,
      kind: "preference",
      origin: "silanInferred",
      author: { kind: "silan" },
      inferenceCategory: "emotion",
      source: origSource,
      body: "Inventory concern is upsetting",
    });
    const fork = {
      commandId: CommandId.make("fork after reply"),
      conversationId: source.conversation.id,
      messageId: original.message.id,
      includeReply: true,
    };
    const branch = yield* service.forkConversation(owner, fork);
    assert.notEqual(branch.conversation.id, original.conversation.id);
    assert.deepEqual(yield* service.forkConversation(owner, fork), branch);
    const copied = yield* service.getConversation(owner, {
      conversationId: branch.conversation.id,
      includeRuns: true,
    });
    assert.deepEqual(
      copied.messages.map(({ content }) => content),
      ["Shared question"],
    );
    assert.notEqual(copied.messages[0]?.id, original.message.id);
    assert.deepEqual(
      copied.runs?.map(({ text }) => text),
      ["Original answer"],
    );
    assert.deepEqual(
      (yield* unified.search(memOwner, {
        actor: { kind: "silan", conversationId: branch.conversation.id },
        query: "Inventory",
      })).map((entry) => entry.id),
      [sharedEntry.id],
    );
    yield* service.mutateMemoryEntry(owner, {
      commandId: CommandId.make("retract reference"),
      change: {
        action: "retract",
        memoryId: sharedEntry.id,
        expectedRevision: sharedEntry.revision,
      },
    });
    assert.deepEqual(
      yield* unified.search(memOwner, {
        actor: { kind: "silan", conversationId: branch.conversation.id },
        query: "Inventory",
      }),
      [],
    );
    yield* service.appendUserMessage(owner, {
      ...appendInput,
      conversationId: branch.conversation.id,
      commandId: CommandId.make("append to branch"),
      expectedRevision: branch.conversation.revision,
      content: "Only in the branch",
      runRequest: { materials: [] },
    });
    yield* runtime.drain("foreground");
    assert.deepEqual(
      requests[1]?.messages.filter(({ role }) => role !== "system").map(({ content }) => content),
      ["Shared question", "Original answer", "Only in the branch"],
    );
    const current = yield* service.getConversation(owner, {
      conversationId: original.conversation.id,
    });
    assert.deepEqual(
      current.messages.map(({ content }) => content),
      ["Only in the original", "Shared question"],
    );
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});

it.effect(
  "editAndResendLastMessage replaces the last user message, excludes the old turn from regenerated context, preserves audit logs, and replays idempotently",
  () =>
    Effect.gen(function* () {
      const seenRequests: SilanModelRequest[] = [];
      let callIndex = 0;
      const driver = makeSilanLayer((request) => {
        seenRequests.push(request);
        callIndex += 1;
        if (callIndex === 1) return reply("Reply one");
        if (callIndex === 2) return reply("Old wrong reply two");
        return reply("Regenerated reply two");
      });

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const unified = yield* UnifiedMemoryStore;
        yield* registerOwner();

        const created = yield* service.createConversation(owner, {
          commandId: CommandId.make("edit-happy-create"),
          conversationId: createInput.conversationId,
          title: "Edit resend topic",
          initialMessage: { content: "Keep turn one", runRequest: { materials: [] } },
        });
        yield* runtime.drain("foreground");

        const turn2 = yield* service.appendUserMessage(owner, {
          commandId: CommandId.make("edit-happy-turn2"),
          conversationId: created.conversation.id,
          expectedRevision: created.conversation.revision,
          content: "Typo in turn two",
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");
        assert.ok(turn2.runId);

        const resolvedOwner = {
          environmentId,
          ownerScope: created.conversation.ownerScope,
        };
        const mem = yield* unified.record(resolvedOwner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId: created.conversation.createdByPrincipalId },
          body: "Audit baseline memory",
        });
        yield* unified.recordAccesses(resolvedOwner, [
          {
            actorKind: "silan",
            conversationId: created.conversation.id,
            runId: turn2.runId,
            memoryId: mem.id,
            memoryRevision: mem.revision,
            layer: "L2",
            accessKind: "opened",
          },
        ]);

        const ready = yield* Deferred.make<void>();
        const subscription = yield* service.subscribe(owner, { includeMemory: true }).pipe(
          Stream.tap((event) =>
            event.type === "snapshot" ? Deferred.succeed(ready, undefined) : Effect.void,
          ),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* Deferred.await(ready);

        const editInput = {
          commandId: CommandId.make("edit-happy-resend"),
          conversationId: created.conversation.id,
          messageId: turn2.message.id,
          expectedRevision: turn2.conversation.revision,
          content: "Corrected turn two",
        };
        const edited = yield* service.editAndResendLastMessage(owner, editInput);
        assert.equal(edited.replacedMessageId, turn2.message.id);
        assert.equal(edited.supersededRunId, turn2.runId);
        assert.notEqual(edited.runId, turn2.runId);
        assert.equal(edited.message.content, "Corrected turn two");
        assert.deepEqual(edited.message.provenance, {
          sourceKind: "editedMessage",
          sourceId: turn2.message.id,
          sourceRevision: turn2.message.revision,
        });
        assert.equal(edited.conversation.revision, turn2.conversation.revision + 1);

        // Idempotent replay returns the same committed result without starting another run.
        const replayed = yield* service.editAndResendLastMessage(owner, editInput);
        assert.deepEqual(replayed, edited);

        const events = yield* Fiber.join(subscription);
        const liveEvent = events[1];
        assert.equal(liveEvent?.type, "messageReplaced");
        if (liveEvent?.type === "messageReplaced") {
          assert.equal(liveEvent.replacedMessageId, turn2.message.id);
          assert.equal(liveEvent.message.id, edited.message.id);
        }

        yield* runtime.drain("foreground");

        // Regenerated model context must include turn 1 and the corrected message, never the replaced turn.
        const regenerated = seenRequests[2];
        assert.ok(regenerated);
        const serialized = JSON.stringify(regenerated.messages);
        assert.include(serialized, "Keep turn one");
        assert.include(serialized, "Reply one");
        assert.include(serialized, "Corrected turn two");
        assert.notInclude(serialized, "Typo in turn two");
        assert.notInclude(serialized, "Old wrong reply two");

        // Active conversation read shows only active messages and their runs.
        const detail = yield* service.getConversation(owner, {
          conversationId: created.conversation.id,
          includeRuns: true,
        });
        assert.deepEqual(
          detail.messages.map((m) => m.content),
          ["Corrected turn two", "Keep turn one"],
        );
        assert.deepEqual(detail.runs?.map((r) => r.text).toSorted(), [
          "Regenerated reply two",
          "Reply one",
        ]);

        // Old message & superseded run stay durable in SQLite, and migration 127 audit log stays intact.
        const [archivedMsg] = yield* sql<{ readonly lifecycle: string; readonly content: string }>`
          SELECT lifecycle, content FROM silan_conversation_messages
          WHERE conversation_id = ${created.conversation.id} AND message_id = ${turn2.message.id}
        `;
        assert.deepEqual(archivedMsg, { lifecycle: "archived", content: "Typo in turn two" });
        const [oldRun] = yield* sql<{ readonly status: string; readonly text: string }>`
          SELECT status, text FROM silan_runs WHERE run_id = ${turn2.runId}
        `;
        assert.deepEqual(oldRun, { status: "completed", text: "Old wrong reply two" });
        const accessLogRows = yield* sql<{ readonly runId: string }>`
          SELECT run_id AS runId FROM silan_memory_access_log WHERE run_id = ${turn2.runId}
        `;
        assert.lengthOf(accessLogRows, 1);
      }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "editAndResendLastMessage rejects notLatest, runActive, and stale revision with typed errors",
  () =>
    Effect.gen(function* () {
      const driver = makeSilanLayer(() => reply("Done"));

      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();

        const created = yield* service.createConversation(owner, {
          commandId: CommandId.make("edit-err-create"),
          conversationId: createInput.conversationId,
          initialMessage: { content: "First message", runRequest: { materials: [] } },
        });
        assert.ok(created.message);

        // Run is currently queued (active) -> runActive.
        const activeError = yield* Effect.flip(
          service.editAndResendLastMessage(owner, {
            commandId: CommandId.make("edit-err-active"),
            conversationId: created.conversation.id,
            messageId: created.message.id,
            expectedRevision: created.conversation.revision,
            content: "Cannot edit while active",
          }),
        );
        assert.equal(activeError._tag, "SilanEditMessageError");
        if (activeError._tag === "SilanEditMessageError") {
          assert.equal(activeError.reason, "runActive");
        }

        yield* runtime.drain("foreground");

        const turn2 = yield* service.appendUserMessage(owner, {
          commandId: CommandId.make("edit-err-turn2"),
          conversationId: created.conversation.id,
          expectedRevision: created.conversation.revision,
          content: "Second message",
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");

        // Stale revision -> SilanRevisionConflictError.
        const staleError = yield* Effect.flip(
          service.editAndResendLastMessage(owner, {
            commandId: CommandId.make("edit-err-stale"),
            conversationId: created.conversation.id,
            messageId: turn2.message.id,
            expectedRevision: created.conversation.revision,
            content: "Stale edit",
          }),
        );
        assert.equal(staleError._tag, "SilanRevisionConflictError");

        // Editing an earlier message -> notLatest.
        const notLatestError = yield* Effect.flip(
          service.editAndResendLastMessage(owner, {
            commandId: CommandId.make("edit-err-older"),
            conversationId: created.conversation.id,
            messageId: created.message.id,
            expectedRevision: turn2.conversation.revision,
            content: "Edit first message",
          }),
        );
        assert.equal(notLatestError._tag, "SilanEditMessageError");
        if (notLatestError._tag === "SilanEditMessageError") {
          assert.equal(notLatestError.reason, "notLatest");
        }

        // Editing the latest succeeds, and then targeting the archived message returns notLatest.
        const edited = yield* service.editAndResendLastMessage(owner, {
          commandId: CommandId.make("edit-err-ok"),
          conversationId: created.conversation.id,
          messageId: turn2.message.id,
          expectedRevision: turn2.conversation.revision,
          content: "Second message v2",
        });
        yield* runtime.drain("foreground");

        const archivedTargetError = yield* Effect.flip(
          service.editAndResendLastMessage(owner, {
            commandId: CommandId.make("edit-err-archived-msg"),
            conversationId: created.conversation.id,
            messageId: turn2.message.id,
            expectedRevision: edited.conversation.revision,
            content: "Edit archived message",
          }),
        );
        assert.equal(archivedTargetError._tag, "SilanEditMessageError");
        if (archivedTargetError._tag === "SilanEditMessageError") {
          assert.equal(archivedTargetError.reason, "notLatest");
        }
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "editAndResendLastMessage retracts unconfirmed candidate memories from the replaced message while preserving confirmed memories and earlier-turn candidates",
  () =>
    Effect.gen(function* () {
      const driver = makeSilanLayer(() => reply("Noted."));

      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const unified = yield* UnifiedMemoryStore;
        const experiences = yield* SilanExperiences;
        yield* registerOwner();

        const created = yield* service.createConversation(owner, {
          commandId: CommandId.make("edit-mem-create"),
          conversationId: createInput.conversationId,
          initialMessage: { content: "Earlier preference", runRequest: { materials: [] } },
        });
        assert.ok(created.message);
        yield* runtime.drain("foreground");

        const resolvedOwner = {
          environmentId,
          ownerScope: created.conversation.ownerScope,
        };
        const exp1 = yield* experiences.captureMessage(
          { ...resolvedOwner, conversationId: created.conversation.id },
          created.message.id,
          DateTime.formatIso(yield* DateTime.now),
        );
        // Candidate memory tied to turn 1 must NOT be retracted when turn 2 is edited.
        const turn1Candidate = yield* unified.record(resolvedOwner, {
          scope: { kind: "conversation", conversationId: created.conversation.id },
          conversationId: created.conversation.id,
          kind: "fact",
          origin: "silanInferred",
          author: { kind: "silan" },
          source: { kind: "userMessage", id: exp1.experienceId, revision: exp1.experienceRevision },
          body: "Turn 1 candidate fact",
        });

        const turn2 = yield* service.appendUserMessage(owner, {
          commandId: CommandId.make("edit-mem-turn2"),
          conversationId: created.conversation.id,
          expectedRevision: created.conversation.revision,
          content: "I moved to Kyoto and prefer oolong tea",
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");

        const exp2 = yield* experiences.captureMessage(
          { ...resolvedOwner, conversationId: created.conversation.id },
          turn2.message.id,
          DateTime.formatIso(yield* DateTime.now),
        );
        const turn2Source = {
          kind: "userMessage" as const,
          id: exp2.experienceId,
          revision: exp2.experienceRevision,
        };

        // Unconfirmed candidate fact from turn 2.
        const turn2Candidate = yield* unified.record(resolvedOwner, {
          scope: { kind: "conversation", conversationId: created.conversation.id },
          conversationId: created.conversation.id,
          kind: "fact",
          origin: "silanInferred",
          author: { kind: "silan" },
          source: turn2Source,
          body: "Prefers oolong tea",
        });

        // Unconfirmed candidate preference from turn 2.
        const turn2Preference = yield* unified.record(resolvedOwner, {
          scope: { kind: "conversation", conversationId: created.conversation.id },
          conversationId: created.conversation.id,
          kind: "preference",
          origin: "silanInferred",
          author: { kind: "silan" },
          source: turn2Source,
          body: "Likes afternoon tea breaks",
        });

        // Candidate memory from turn 2 that the user explicitly confirmed -> must survive.
        const turn2ToConfirm = yield* unified.record(resolvedOwner, {
          scope: { kind: "conversation", conversationId: created.conversation.id },
          conversationId: created.conversation.id,
          kind: "fact",
          origin: "silanInferred",
          author: { kind: "silan" },
          source: turn2Source,
          body: "Moved to Kyoto",
        });
        yield* service.mutateMemoryEntry(owner, {
          commandId: CommandId.make("edit-mem-t2-confirm-act"),
          change: {
            action: "confirm",
            memoryId: turn2ToConfirm.id,
            expectedRevision: turn2ToConfirm.revision,
          },
        });

        const edited = yield* service.editAndResendLastMessage(owner, {
          commandId: CommandId.make("edit-mem-resend"),
          conversationId: created.conversation.id,
          messageId: turn2.message.id,
          expectedRevision: turn2.conversation.revision,
          content: "Actually I moved to Osaka",
        });

        assert.include(edited.sideEffects.retractedCandidateMemoryIds, turn2Candidate.id);
        assert.include(edited.sideEffects.retractedCandidateMemoryIds, turn2Preference.id);
        assert.notInclude(edited.sideEffects.retractedCandidateMemoryIds, turn1Candidate.id);
        assert.deepEqual(
          edited.sideEffects.confirmedMemories.map((item) => item.memoryId),
          [turn2ToConfirm.id],
        );

        const t2CandUnified = yield* unified.get(resolvedOwner, turn2Candidate.id);
        const t2PrefUnified = yield* unified.get(resolvedOwner, turn2Preference.id);
        const t2ConfUnified = yield* unified.get(resolvedOwner, turn2ToConfirm.id);
        const t1CandUnified = yield* unified.get(resolvedOwner, turn1Candidate.id);

        assert.equal(t2CandUnified?.status, "retracted");
        assert.equal(t2PrefUnified?.status, "retracted");
        assert.equal(t2ConfUnified?.status, "active");
        assert.equal(t1CandUnified?.status, "candidate");
      }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "editAndResendLastMessage preserves and reports surviving notes, started work, and approvals",
  () =>
    Effect.gen(function* () {
      let step = 0;
      const driver = makeSilanLayer(() => {
        step += 1;
        if (step === 1) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "create-note-1",
              toolName: "createNote",
              arguments: {
                title: "Launch Checklist",
              },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        return reply("Created the launch checklist.");
      });

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();

        const created = yield* service.createConversation(owner, {
          commandId: CommandId.make("edit-fx-create"),
          conversationId: createInput.conversationId,
          initialMessage: { content: "Create Launch Checklist", runRequest: { materials: [] } },
        });
        assert.ok(created.message);
        assert.ok(created.runId);
        yield* runtime.drain("foreground");

        // Record a surviving approved + started work and an approved bot decision linked to the replaced run.
        const workId = SilanWorkId.make("a".repeat(32));
        const botId = "bot-surviving-1";
        const now = "2026-12-01T18:00:00.000Z";
        yield* sql`
          INSERT INTO silan_work (
            id, environment_id, owner_scope, principal_id, conversation_id, source_run_id,
            expires_at_ms, status, work_json, budget_used
          ) VALUES (
            ${workId}, ${environmentId}, ${created.conversation.ownerScope},
            ${created.conversation.createdByPrincipalId}, ${created.conversation.id},
            ${created.runId}, ${1_900_000_000_000}, 'approved',
            ${JSON.stringify({ title: "Deploy staging build" })}, 1
          )
        `;
        yield* sql`
          INSERT INTO silan_bots (
            environment_id, owner_scope, bot_id, revision, lifecycle, tenancy, sort_order,
            bot_json, created_at, updated_at
          ) VALUES (
            ${environmentId}, ${created.conversation.ownerScope}, ${botId}, 1, 'active', 'permanent', 1,
            ${JSON.stringify({ id: botId, name: "Release Bot" })}, ${now}, ${now}
          )
        `;
        yield* sql`
          INSERT INTO silan_bot_decisions (
            environment_id, owner_scope, decision_id, bot_id, thread_id, work_id,
            verdict, decision_json, created_at, decided_at
          ) VALUES (
            ${environmentId}, ${created.conversation.ownerScope}, 'dec-surviving-1', ${botId},
            'thread-surviving-1', ${workId}, 'userApproved',
            ${JSON.stringify({ prompt: "Run staging migration" })}, ${now}, ${now}
          )
        `;

        const edited = yield* service.editAndResendLastMessage(owner, {
          commandId: CommandId.make("edit-fx-resend"),
          conversationId: created.conversation.id,
          messageId: created.message.id,
          expectedRevision: created.conversation.revision,
          content: "Actually just outline Launch Checklist without creating a note",
        });

        assert.equal(edited.sideEffects.notesWritten.length, 1);
        assert.equal(edited.sideEffects.notesWritten[0]?.title, "Launch Checklist");
        assert.deepEqual(edited.sideEffects.worksStarted, [
          { workId, title: "Deploy staging build", status: "approved" },
        ]);
        assert.deepEqual(edited.sideEffects.approvalsGiven, [
          { kind: "work", id: workId, summary: "Deploy staging build" },
          { kind: "botDecision", id: "dec-surviving-1", summary: "Run staging migration" },
        ]);

        // Surviving note and work remain intact in storage.
        const createdNoteId = edited.sideEffects.notesWritten[0]!.objectId;
        const notePage = yield* service.exportNoteMarkdown(owner, { objectId: createdNoteId });
        assert.equal(notePage.title, "Launch Checklist");
        const [workRow] = yield* sql<{ readonly status: string }>`
          SELECT status FROM silan_work WHERE id = ${workId}
        `;
        assert.equal(workRow?.status, "approved");
      }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "defaults inspectMaterial limit to a text page, hints on empty findConversations query, and surfaces availableExecutors on self-approved Work",
  () => {
    const toolResults: Array<{ readonly tool: string; readonly body: Record<string, unknown> }> =
      [];
    let step = 0;
    const callTool = (toolName: string, args: SilanModelToolCall["arguments"]) =>
      Stream.fromIterable<SilanModelStreamEvent>([
        started,
        {
          type: "toolCallCompleted",
          toolCallId: `call-${step}`,
          index: 0,
          toolName,
          arguments: args,
        },
        { type: "completed", finishReason: "tool_calls" },
      ]);
    const driver = makeSilanLayer((request) => {
      const last = request.messages.findLast(({ role }) => role === "tool");
      if (last?.role === "tool") {
        const prevCall = request.messages
          .flatMap((message) => (message.role === "assistant" ? (message.toolCalls ?? []) : []))
          .find((entry) => entry.toolCallId === last.toolCallId);
        if (prevCall) {
          toolResults.push({
            tool: prevCall.toolName,
            body: JSON.parse(last.content) as Record<string, unknown>,
          });
        }
      }
      const dynamic = dynamicContextText(request.messages);
      const materialId = /"materialId":"([^"]+)"/u.exec(dynamic)?.[1] ?? "";
      switch (step++) {
        case 0:
          return callTool("inspectMaterial", { materialId });
        case 1:
          return callTool("findConversations", { query: "数据清洗" });
        case 2:
          return callTool("proposeWork", {
            title: "Totals job",
            goal: "Produce totals.csv",
            target: "sandbox",
            askUser: false,
            approvalReason: "Contained in sandbox",
            categories: ["read", "write"],
            budget: 1,
            expiresInMinutes: 15,
            acceptance: [{ description: "totals.csv exists" }],
          });
        case 3:
          return callTool("checkWork", {});
        case 4: {
          const listed = toolResults.find((entry) => entry.tool === "checkWork")?.body as
            | { works?: ReadonlyArray<{ workId?: string }> }
            | undefined;
          return callTool("checkWork", { workId: listed?.works?.[0]?.workId ?? "" });
        }
        case 5:
          return callTool("proposeWork", {
            title: "Bad mount ids",
            goal: "Produce totals.csv",
            target: "mountedRepo",
            spaceId: "",
            mountId: "",
            projectId: "",
            askUser: false,
            approvalReason: "Testing empty optional ids",
            categories: ["read", "write"],
            budget: 1,
            expiresInMinutes: 15,
            acceptance: [{ description: "totals.csv exists" }],
          });
        default:
          return reply("All checked.");
      }
    });
    const adapters = Layer.mock(ProviderAdapterRegistryV2)({
      list: () => Effect.succeed([ProviderInstanceId.make("codex")]),
      get: () => Effect.succeed({ driver: "codex" } as never),
    });
    return Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* service.createConversation(owner, createInput);
      const sent = yield* service.appendUserMessage(owner, {
        ...generatingInput,
        runRequest: {
          materials: [{ name: "cedar.md", text: "Cedar seats 24." }],
        },
      });
      yield* runtime.drain("foreground");

      const inspect = toolResults.find((entry) => entry.tool === "inspectMaterial")?.body;
      assert.equal(inspect?.text, "Cedar seats 24.");
      assert.equal(inspect?.offset, 0);
      assert.equal(inspect?.nextOffset, null);

      const detail = yield* service.getConversation(owner, {
        conversationId: createInput.conversationId,
        includeRuns: true,
      });
      const run = detail.runs?.find(({ id }) => id === sent.runId);
      const inspection = run?.activity?.find((entry) => entry.kind === "inspection");
      assert.isDefined(inspection?.range);
      assert.isAbove(inspection!.range!.end, inspection!.range!.start);

      const found = toolResults.find((entry) => entry.tool === "findConversations")?.body;
      assert.deepEqual(found?.conversations, []);
      assert.isString(found?.hint);
      assert.include(String(found?.hint).toLowerCase(), "omit query");

      const proposed = toolResults.find((entry) => entry.tool === "proposeWork")?.body;
      expect(proposed).toMatchObject({
        status: "approved",
        revision: 1,
        availableExecutors: [
          expect.objectContaining({ instanceId: "codex", driver: "codex" }),
          expect.objectContaining({ instanceId: "silan-model", driver: "silanModel" }),
        ],
      });

      const checkResults = toolResults
        .filter((entry) => entry.tool === "checkWork")
        .map((entry) => entry.body);
      expect(checkResults[0]).toMatchObject({
        availableExecutors: [
          expect.objectContaining({ instanceId: "codex", driver: "codex" }),
          expect.objectContaining({ instanceId: "silan-model", driver: "silanModel" }),
        ],
        works: [
          expect.objectContaining({
            goal: "Produce totals.csv",
            target: "sandbox",
          }),
        ],
      });
      expect(checkResults[1]).toMatchObject({
        works: [
          expect.objectContaining({
            goal: "Produce totals.csv",
            target: "sandbox",
            categories: ["read", "write"],
          }),
        ],
      });
      const invalidProposal = toolResults
        .filter((entry) => entry.tool === "proposeWork")
        .at(1)?.body;
      expect(invalidProposal).toMatchObject({ error: "invalidArguments" });
      assert.include(String(invalidProposal?.message).toLowerCase(), "empty optional");
    }).pipe(
      Effect.provide(
        driver.pipe(
          Layer.provide(adapters),
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "silan-work-exec-" })),
          Layer.provide(NodeServices.layer),
          Layer.provide(SqlitePersistence.layerMemory),
        ),
      ),
    );
  },
);

it.effect(
  "attaches read-only forkOriginSummary across active, archived, deleted, and foreign-scope states",
  () =>
    Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const sql = yield* SqlClient.SqlClient;

      const source = yield* service.createConversation(owner, {
        commandId: CommandId.make("fork-summary-source"),
        title: "Q4 Pricing Review",
        initialMessage: { content: "First question" },
      });
      assert.equal(source.conversation.forkOriginSummary, undefined);

      const branch = yield* service.forkConversation(owner, {
        commandId: CommandId.make("fork-summary-branch"),
        conversationId: source.conversation.id,
        messageId: source.message!.id,
      });
      assert.deepStrictEqual(branch.conversation.forkOriginSummary, {
        status: "active",
        title: "Q4 Pricing Review",
        spaceId: null,
      });

      const detailActive = yield* service.getConversation(owner, {
        conversationId: branch.conversation.id,
      });
      assert.deepStrictEqual(detailActive.conversation.forkOriginSummary, {
        status: "active",
        title: "Q4 Pricing Review",
        spaceId: null,
      });
      const listedActive = yield* service.listConversations(owner, {});
      assert.deepStrictEqual(
        listedActive.conversations.find((c) => c.id === branch.conversation.id)?.forkOriginSummary,
        {
          status: "active",
          title: "Q4 Pricing Review",
          spaceId: null,
        },
      );

      // Renaming the source updates forkOriginSummary dynamically on subsequent reads.
      yield* service.setConversationTitle(owner, {
        commandId: CommandId.make("fork-summary-rename"),
        conversationId: source.conversation.id,
        expectedRevision: source.conversation.revision,
        title: "Q4 Pricing Review (Updated)",
      });
      const detailRenamed = yield* service.getConversation(owner, {
        conversationId: branch.conversation.id,
      });
      assert.deepStrictEqual(detailRenamed.conversation.forkOriginSummary, {
        status: "active",
        title: "Q4 Pricing Review (Updated)",
        spaceId: null,
      });

      // Archiving the source reports status "archived" while preserving title.
      yield* sql`
        UPDATE silan_conversations
        SET lifecycle = 'archived'
        WHERE environment_id = ${source.conversation.environmentId}
          AND conversation_id = ${source.conversation.id}
      `;
      const detailArchived = yield* service.getConversation(owner, {
        conversationId: branch.conversation.id,
      });
      assert.deepStrictEqual(detailArchived.conversation.forkOriginSummary, {
        status: "archived",
        title: "Q4 Pricing Review (Updated)",
        spaceId: null,
      });
      const listedArchived = yield* service.listConversations(owner, {});
      assert.deepStrictEqual(
        listedArchived.conversations.find((c) => c.id === branch.conversation.id)
          ?.forkOriginSummary,
        {
          status: "archived",
          title: "Q4 Pricing Review (Updated)",
          spaceId: null,
        },
      );

      // Physical deletion reports status "deleted" with null title and spaceId.
      yield* sql`
        DELETE FROM silan_conversation_messages
        WHERE environment_id = ${source.conversation.environmentId}
          AND conversation_id = ${source.conversation.id}
      `;
      yield* sql`
        DELETE FROM silan_conversations
        WHERE environment_id = ${source.conversation.environmentId}
          AND conversation_id = ${source.conversation.id}
      `;
      const detailDeleted = yield* service.getConversation(owner, {
        conversationId: branch.conversation.id,
      });
      assert.deepStrictEqual(detailDeleted.conversation.forkOriginSummary, {
        status: "deleted",
        title: null,
        spaceId: null,
      });
      const listedDeleted = yield* service.listConversations(owner, {});
      assert.deepStrictEqual(
        listedDeleted.conversations.find((c) => c.id === branch.conversation.id)?.forkOriginSummary,
        {
          status: "deleted",
          title: null,
          spaceId: null,
        },
      );

      // A source in a foreign owner_scope must be hidden as "inaccessible" with no title/space leak.
      const foreignConvId = SilanConversationId.make("foreign-scope-conv");
      const foreignSpaceId = SilanSpaceId.make("foreign-secret-space");
      const now = "2026-11-18T12:00:00.000Z";
      yield* sql`
        INSERT INTO silan_scope_states (
          environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
        ) VALUES (${branch.conversation.environmentId}, 'personal:other-owner', 'other-owner', 0, 1, ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO silan_conversations (
          environment_id, owner_scope, conversation_id, space_id,
          created_by_principal_id, title, lifecycle,
          revision, message_count, last_message_at, created_sequence, created_at, updated_at
        ) VALUES (
          ${branch.conversation.environmentId}, 'personal:other-owner', ${foreignConvId}, ${foreignSpaceId},
          'other-owner', 'Top Secret Foreign Title', 'active',
          1, 0, NULL, 1, ${now}, ${now}
        )
      `;
      yield* sql`
        UPDATE silan_conversations
        SET forked_from_conversation_id = ${foreignConvId}
        WHERE environment_id = ${branch.conversation.environmentId}
          AND conversation_id = ${branch.conversation.id}
      `;
      const detailForeign = yield* service.getConversation(owner, {
        conversationId: branch.conversation.id,
      });
      assert.deepStrictEqual(detailForeign.conversation.forkOriginSummary, {
        status: "inaccessible",
        title: null,
        spaceId: null,
      });
      const listedForeign = yield* service.listConversations(owner, {});
      assert.deepStrictEqual(
        listedForeign.conversations.find((c) => c.id === branch.conversation.id)?.forkOriginSummary,
        {
          status: "inaccessible",
          title: null,
          spaceId: null,
        },
      );

      // A source in the same scope but created by a different principal is also hidden.
      const foreignPrincipalConvId = SilanConversationId.make("foreign-principal-conv");
      yield* sql`
        INSERT INTO silan_conversations (
          environment_id, owner_scope, conversation_id, space_id,
          created_by_principal_id, title, lifecycle,
          revision, message_count, last_message_at, created_sequence, created_at, updated_at
        ) VALUES (
          ${branch.conversation.environmentId}, ${branch.conversation.ownerScope}, ${foreignPrincipalConvId}, ${foreignSpaceId},
          'another-principal', 'Another Principal Secret', 'active',
          1, 0, NULL, 1, ${now}, ${now}
        )
      `;
      yield* sql`
        UPDATE silan_conversations
        SET forked_from_conversation_id = ${foreignPrincipalConvId}
        WHERE environment_id = ${branch.conversation.environmentId}
          AND conversation_id = ${branch.conversation.id}
      `;
      const detailForeignPrincipal = yield* service.getConversation(owner, {
        conversationId: branch.conversation.id,
      });
      assert.deepStrictEqual(detailForeignPrincipal.conversation.forkOriginSummary, {
        status: "inaccessible",
        title: null,
        spaceId: null,
      });
    }).pipe(Effect.provide(silanLayer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)))),
);

it.effect("pages around aroundMessageId and validates message ownership on getConversation", () => {
  const driver = makeSilanLayer(() => reply("Reply text"));
  return Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const sql = yield* SqlClient.SqlClient;

    const created = yield* service.createConversation(owner, {
      commandId: CommandId.make("around-create"),
      title: "Deep History",
      initialMessage: { content: "Message 1" },
    });
    const conversationId = created.conversation.id;
    let revision = created.conversation.revision;
    const messageIds: SilanMessageId[] = [created.message!.id];
    for (let i = 2; i <= 12; i += 1) {
      const appended = yield* service.appendUserMessage(owner, {
        commandId: CommandId.make(`around-msg-${i}`),
        conversationId,
        expectedRevision: revision,
        content: `Message ${i}`,
        ...(i === 6 ? { runRequest: { materials: [] } } : {}),
      });
      revision = appended.conversation.revision;
      messageIds.push(appended.message.id);
      if (i === 6) {
        yield* runtime.drain("foreground");
        revision = (yield* service.getConversation(owner, { conversationId })).conversation
          .revision;
      }
    }

    const other = yield* service.createConversation(owner, {
      commandId: CommandId.make("around-other"),
      initialMessage: { content: "Other conversation message" },
    });

    // Middle anchor (ordinal 6, limit 5) -> [8, 7, 6, 5, 4] + cursor at 4.
    const middle = yield* service.getConversation(owner, {
      conversationId,
      aroundMessageId: messageIds[5]!,
      limit: 5,
      includeRuns: true,
    });
    assert.deepStrictEqual(
      middle.messages.map((m) => m.ordinal),
      [8, 7, 6, 5, 4],
    );
    assert.deepStrictEqual(middle.nextCursor, { ordinal: 4, messageId: messageIds[3]! });
    assert.deepStrictEqual(
      middle.runs?.map((r) => [r.inputMessageId, r.text]),
      [[messageIds[5]!, "Reply text"]],
    );

    const older = yield* service.listMessages(owner, {
      conversationId,
      cursor: middle.nextCursor!,
      limit: 5,
    });
    assert.deepStrictEqual(
      older.messages.map((m) => m.ordinal),
      [3, 2, 1],
    );
    assert.equal(older.nextCursor, null);

    // Near-start anchor (ordinal 1, limit 5) borrows budget from newer -> [5, 4, 3, 2, 1].
    const startPage = yield* service.getConversation(owner, {
      conversationId,
      aroundMessageId: messageIds[0]!,
      limit: 5,
    });
    assert.deepStrictEqual(
      startPage.messages.map((m) => m.ordinal),
      [5, 4, 3, 2, 1],
    );
    assert.equal(startPage.nextCursor, null);

    // Near-end anchor (ordinal 12, limit 5) borrows budget from older -> [12, 11, 10, 9, 8].
    const endPage = yield* service.getConversation(owner, {
      conversationId,
      aroundMessageId: messageIds[11]!,
      limit: 5,
    });
    assert.deepStrictEqual(
      endPage.messages.map((m) => m.ordinal),
      [12, 11, 10, 9, 8],
    );
    assert.deepStrictEqual(endPage.nextCursor, { ordinal: 8, messageId: messageIds[7]! });

    // Limit 1 returns just the anchor and still reports nextCursor when older messages exist.
    const single = yield* service.getConversation(owner, {
      conversationId,
      aroundMessageId: messageIds[5]!,
      limit: 1,
    });
    assert.deepStrictEqual(
      single.messages.map((m) => m.ordinal),
      [6],
    );
    assert.deepStrictEqual(single.nextCursor, { ordinal: 6, messageId: messageIds[5]! });

    // Message belonging to a different conversation is rejected.
    const foreignMessageError = yield* Effect.flip(
      service.getConversation(owner, {
        conversationId,
        aroundMessageId: other.message!.id,
      }),
    );
    assert.equal(foreignMessageError._tag, "SilanValidationError");
    if (foreignMessageError._tag === "SilanValidationError") {
      assert.equal(foreignMessageError.reason, "messageNotFound");
    }

    // Missing message is rejected.
    const missingMessageError = yield* Effect.flip(
      service.getConversation(owner, {
        conversationId,
        aroundMessageId: SilanMessageId.make("does-not-exist"),
      }),
    );
    assert.equal(missingMessageError._tag, "SilanValidationError");
    if (missingMessageError._tag === "SilanValidationError") {
      assert.equal(missingMessageError.reason, "messageNotFound");
    }

    // Archived message is rejected.
    yield* sql`
      UPDATE silan_conversation_messages
      SET lifecycle = 'archived'
      WHERE environment_id = ${created.conversation.environmentId}
        AND conversation_id = ${conversationId}
        AND message_id = ${messageIds[2]!}
    `;
    const archivedMessageError = yield* Effect.flip(
      service.getConversation(owner, {
        conversationId,
        aroundMessageId: messageIds[2]!,
      }),
    );
    assert.equal(archivedMessageError._tag, "SilanValidationError");
    if (archivedMessageError._tag === "SilanValidationError") {
      assert.equal(archivedMessageError.reason, "messageNotFound");
    }

    // Combining cursor and aroundMessageId is rejected.
    const combinedCursorError = yield* Effect.flip(
      service.getConversation(owner, {
        conversationId,
        aroundMessageId: messageIds[5]!,
        cursor: { ordinal: 8, messageId: messageIds[7]! },
      }),
    );
    assert.equal(combinedCursorError._tag, "SilanValidationError");
    if (combinedCursorError._tag === "SilanValidationError") {
      assert.equal(combinedCursorError.reason, "invalidCursor");
    }
  }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
});
