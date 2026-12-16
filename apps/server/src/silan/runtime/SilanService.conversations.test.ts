import { assert, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  CommandId,
  EnvironmentId,
} from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanMemoryId,
  SilanScopeId,
  SilanRevision,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntryError } from "@t3tools/contracts/silan/memory";
import {
  SILAN_PAGE_MAX_LIMIT,
  SilanAppendUserMessageInput,
  type SilanModelRequest,
  SilanListConversationsInput,
  SilanListMessagesInput,
  type SilanMutationError,
  type SilanQueueMutationError,
} from "@t3tools/contracts/silan/protocol";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import {
  MCP_APPROVAL_SUBJECT_PREFIX,
  PEER_LINK_PAIRING_SUBJECT_PREFIX,
} from "../../persistence/AuthPairingLinks.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { SilanRunStore } from "../foundation/SilanRunStore.ts";
import { SilanMemoryStore as UnifiedMemoryStore } from "../memory/SilanMemoryStore.ts";
import { SilanRuntime } from "./SilanRuntime.ts";
import * as SilanStore from "../foundation/SilanStore.ts";
import * as SilanService from "./SilanService.ts";

import {
  appendInput,
  createInput,
  environmentId,
  makeSilanLayer,
  memoryLayer,
  otherOwner,
  owner,
  registerOwner,
  reply,
  toolReply,
} from "./SilanService.testkit.ts";

const isConversationsInput = Schema.is(SilanListConversationsInput);
const isMessagesInput = Schema.is(SilanListMessagesInput);
const isAppendInput = Schema.is(SilanAppendUserMessageInput);

it.effect("shares committed updates between owner devices and replays exact receipts once", () =>
  Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    yield* registerOwner();
    yield* registerOwner(otherOwner);
    const ready = yield* Deferred.make<void>();
    const subscription = yield* service.subscribe(otherOwner).pipe(
      Stream.tap((event) =>
        event.type === "snapshot" ? Deferred.succeed(ready, undefined) : Effect.void,
      ),
      Stream.take(3),
      Stream.runCollect,
      Effect.forkScoped,
    );
    yield* Deferred.await(ready);
    const created = yield* service.createConversation(owner, createInput);
    assert.equal(created.conversation.createdByPrincipalId, "local-owner");
    assert.equal(created.conversation.ownerScope, "personal:local-owner");
    assert.ok(created.message);
    assert.equal(created.message.ordinal, 1);
    assert.deepStrictEqual(
      yield* service.getConversation(otherOwner, { conversationId: created.conversation.id }),
      {
        conversation: created.conversation,
        messages: [created.message],
        nextCursor: null,
        sequence: 1,
      },
    );

    const [appended, replay] = yield* Effect.all(
      [
        service.appendUserMessage(otherOwner, appendInput),
        service.appendUserMessage(owner, appendInput),
      ],
      { concurrency: 2 },
    );
    assert.deepStrictEqual(replay, appended);
    assert.deepStrictEqual(yield* service.createConversation(otherOwner, createInput), created);
    assert.equal(appended.conversation.revision, 2);
    assert.equal(appended.message.ordinal, 2);
    assert.equal(appended.message.authorPrincipalId, "local-owner");
    assert.equal(appended.message.content, appendInput.content);
    assert.deepStrictEqual(appended.message.clientMetadata, appendInput.clientMetadata);
    const events = yield* Fiber.join(subscription);
    assert.deepStrictEqual(
      events.map((event) => [
        event.type,
        event.sequence,
        event.type === "snapshot" ? event.reset : null,
      ]),
      [
        ["snapshot", 0, true],
        ["conversationCreated", 1, null],
        ["messageAppended", 2, null],
      ],
    );
    assert.deepStrictEqual(
      events[2]?.type === "messageAppended" && events[2].message,
      appended.message,
    );
    assert.deepStrictEqual(
      yield* service.subscribe(owner, { afterSequence: 1 }).pipe(
        Stream.take(2),
        Stream.runCollect,
        Effect.map((resumed) =>
          resumed.map((event) => [
            event.type,
            event.sequence,
            event.type === "snapshot" ? event.reset : null,
          ]),
        ),
      ),
      [
        ["snapshot", 2, false],
        ["messageAppended", 2, null],
      ],
    );

    const crossOperation = yield* service
      .appendUserMessage(owner, {
        ...appendInput,
        commandId: createInput.commandId,
      })
      .pipe(Effect.flip);
    assert.strictEqual(crossOperation._tag, "SilanCommandConflictError");

    for (const changed of [
      { ...appendInput, content: "different" },
      { ...appendInput, expectedRevision: SilanRevision.make(2) },
      {
        ...appendInput,
        clientMetadata: { ...appendInput.clientMetadata, surface: "web" as const },
      },
    ]) {
      assert.strictEqual(
        (yield* service.appendUserMessage(owner, changed).pipe(Effect.flip))._tag,
        "SilanCommandConflictError",
      );
    }

    const stale = yield* service
      .appendUserMessage(owner, {
        ...appendInput,
        commandId: CommandId.make("competing append"),
      })
      .pipe(Effect.flip);
    expect(stale).toMatchObject({
      _tag: "SilanRevisionConflictError",
      conversationId: createInput.conversationId,
      expectedRevision: 1,
      actualRevision: 2,
    });
    assert.deepStrictEqual(
      yield* service.getConversation(owner, { conversationId: created.conversation.id }),
      {
        conversation: appended.conversation,
        messages: [appended.message, created.message],
        nextCursor: null,
        sequence: 2,
      },
    );
  }).pipe(Effect.provide(memoryLayer)),
);

it.effect(
  "denies Silan access and receipt replay to restricted or externally revoked sessions",
  () =>
    Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      yield* registerOwner();
      yield* registerOwner(otherOwner);
      const authSessions = yield* AuthSessions.AuthSessionRepository;
      yield* service.createConversation(owner, createInput);
      yield* service.appendUserMessage(owner, appendInput);

      const issuedAt = yield* DateTime.now;
      const expiresAt = DateTime.add(issuedAt, { hours: 1 });
      const revocableOwner: AuthenticatedSession = {
        ...owner,
        sessionId: AuthSessionId.make("owner-revocable"),
      };
      yield* authSessions.create({
        sessionId: revocableOwner.sessionId,
        subject: revocableOwner.subject,
        method: revocableOwner.method,
        scopes: [...revocableOwner.scopes],
        client: {
          label: null,
          ipAddress: null,
          userAgent: null,
          deviceType: "desktop",
          os: null,
          browser: null,
        },
        issuedAt,
        expiresAt,
      });

      const liveReady = yield* Deferred.make<void>();
      const liveStream = yield* service.subscribe(revocableOwner, { afterSequence: 2 }).pipe(
        Stream.tap((event) =>
          event.type === "snapshot" ? Deferred.succeed(liveReady, undefined) : Effect.void,
        ),
        Stream.take(2),
        Stream.runCollect,
        Effect.flip,
        Effect.forkScoped,
      );
      yield* Deferred.await(liveReady);
      yield* authSessions.revoke({
        sessionId: revocableOwner.sessionId,
        revokedAt: issuedAt,
      });
      yield* service.createConversation(owner, {
        commandId: CommandId.make("post-revoke"),
        conversationId: SilanConversationId.make("post-revoke"),
      });
      assert.strictEqual((yield* Fiber.join(liveStream))._tag, "SilanAccessDeniedError");

      const restrictedCallers: ReadonlyArray<AuthenticatedSession | undefined> = [
        undefined,
        revocableOwner,
        { ...owner, sessionId: AuthSessionId.make("guest"), subject: "guest", scopes: [] },
        { ...otherOwner, scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope] },
        { ...otherOwner, peerLink: true },
        { ...otherOwner, subject: `${PEER_LINK_PAIRING_SUBJECT_PREFIX}auto` },
        { ...otherOwner, subject: "mcp-client" },
        { ...otherOwner, subject: `${MCP_APPROVAL_SUBJECT_PREFIX}auto` },
      ];
      for (const caller of restrictedCallers) {
        const requests: ReadonlyArray<
          Effect.Effect<
            unknown,
            SilanMutationError | SilanQueueMutationError | SilanMemoryEntryError
          >
        > = [
          service.getConversation(caller, { conversationId: createInput.conversationId }),
          service.listConversations(caller, {}),
          service.listMessages(caller, { conversationId: createInput.conversationId }),
          service.listQueue(caller, { conversationId: createInput.conversationId }),
          service.mutateQueue(caller, {
            conversationId: createInput.conversationId,
            commandId: CommandId.make("restricted queue write"),
            change: { action: "enqueue", content: "Restricted queue item" },
          }),
          service.listMemoryEntries(caller, {}),
          service.searchMemoryEntries(caller, { query: "private" }),
          service.mutateMemoryEntry(caller, {
            commandId: CommandId.make("restricted memory write"),
            change: {
              action: "forget",
              memoryId: SilanMemoryId.make("private"),
              expectedRevision: SilanRevision.make(1),
            },
          }),
          service.subscribe(caller).pipe(Stream.take(1), Stream.runCollect),
          service
            .subscribeRuns(caller, { conversationId: createInput.conversationId })
            .pipe(Stream.take(1), Stream.runCollect),
          service.createConversation(caller, createInput),
          service.createConversation(caller, { commandId: CommandId.make("new") }),
          service.appendUserMessage(caller, appendInput),
          service.appendUserMessage(caller, {
            ...appendInput,
            commandId: CommandId.make("new append"),
            expectedRevision: SilanRevision.make(2),
          }),
        ];
        const results = yield* Effect.forEach(requests, (request) =>
          request.pipe(Effect.asVoid, Effect.flip),
        );
        assert.ok(results.every((error) => error._tag === "SilanAccessDeniedError"));
      }
    }).pipe(Effect.provide(memoryLayer)),
);

it.effect(
  "pages conversations across concurrent appends and rejects malformed cursors or lone surrogates",
  () =>
    Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      yield* registerOwner();
      yield* registerOwner(otherOwner);
      for (const id of ["a", "b", "c"]) {
        yield* service.createConversation(owner, {
          commandId: CommandId.make(id),
          conversationId: SilanConversationId.make(id),
        });
      }
      const first = yield* service.listConversations(owner, { limit: 2 });
      assert.deepStrictEqual(
        first.conversations.map(({ id }) => id),
        ["c", "b"],
      );
      assert.equal(first.conversations[0]?.updatedAt, first.conversations[1]?.updatedAt);
      assert.ok(first.nextCursor);

      yield* TestClock.adjust("1 second");
      yield* service.appendUserMessage(owner, {
        commandId: CommandId.make("append-a"),
        conversationId: SilanConversationId.make("a"),
        expectedRevision: SilanRevision.make(1),
        content: "Moves a to the top of live list without dropping it from the open cursor",
      });

      const last = yield* service.listConversations(owner, {
        cursor: first.nextCursor,
        limit: 2,
      });
      assert.deepStrictEqual(
        last.conversations.map(({ id }) => id),
        ["a"],
      );
      assert.equal(last.conversations[0]?.revision, 2);
      assert.equal(last.nextCursor, null);

      const { conversation } = yield* service.createConversation(owner, createInput);
      const second = yield* service.appendUserMessage(owner, appendInput);
      yield* service.appendUserMessage(owner, {
        ...appendInput,
        expectedRevision: second.conversation.revision,
        commandId: CommandId.make("third"),
      });
      const firstMessages = yield* service.getConversation(owner, {
        conversationId: conversation.id,
        limit: 2,
      });
      assert.deepStrictEqual(
        firstMessages.messages.map(({ ordinal }) => ordinal),
        [3, 2],
      );
      assert.ok(firstMessages.nextCursor);
      const lastMessages = yield* service.listMessages(owner, {
        conversationId: conversation.id,
        limit: 2,
        cursor: firstMessages.nextCursor,
      });
      assert.deepStrictEqual(
        lastMessages.messages.map(({ ordinal }) => ordinal),
        [1],
      );
      assert.equal(lastMessages.nextCursor, null);

      const loneSurrogate = "a\uD800b";
      assert.isFalse(isAppendInput({ ...appendInput, content: loneSurrogate }));
      assert.strictEqual(
        (yield* service
          .appendUserMessage(owner, {
            ...appendInput,
            commandId: CommandId.make("surrogate"),
            content: loneSurrogate,
          })
          .pipe(Effect.flip))._tag,
        "SilanValidationError",
      );

      const invalidCursor = {
        updatedAt: "",
        conversationId: SilanConversationId.make("a"),
      };
      assert.isFalse(isConversationsInput({ cursor: invalidCursor }));
      assert.strictEqual(
        (yield* service.listConversations(owner, { cursor: invalidCursor }).pipe(Effect.flip))._tag,
        "SilanValidationError",
      );

      const tooLarge = SILAN_PAGE_MAX_LIMIT + 1;
      for (const limit of [0, 1.5, tooLarge]) {
        assert.strictEqual(
          (yield* service.listConversations(owner, { limit }).pipe(Effect.flip))._tag,
          "SilanValidationError",
        );
        assert.strictEqual(
          (yield* service
            .listMessages(owner, { conversationId: conversation.id, limit })
            .pipe(Effect.flip))._tag,
          "SilanValidationError",
        );
        assert.isFalse(isConversationsInput({ limit }));
        assert.isFalse(isMessagesInput({ conversationId: conversation.id, limit }));
      }
    }).pipe(Effect.provide(memoryLayer)),
);

it.effect("finds the interrupted earlier conversation when the user asks to continue", () =>
  Effect.gen(function* () {
    const requests: SilanModelRequest[] = [];
    const driver = makeSilanLayer((request) => {
      requests.push(request);
      if (request.messages.some((message) => message.role === "tool")) {
        return reply("Continuing the registrations.csv cleanup from the interrupted run.");
      }
      return toolReply("findConversations", {});
    });
    yield* Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const first = yield* service.createConversation(owner, {
        commandId: CommandId.make("cleanup"),
        title: "Data cleanup",
        initialMessage: {
          content: "Clean up registrations.csv: dedupe rows and normalize dates.",
          runRequest: {
            materials: [{ name: "registrations.csv", text: "id,name\n1,Amy\n1,Amy\n" }],
          },
        },
      });
      assert.ok(first.runId);
      yield* service.stopRun(owner, {
        commandId: CommandId.make("stop cleanup"),
        conversationId: first.conversation.id,
        runId: first.runId,
      });
      const second = yield* service.createConversation(owner, {
        commandId: CommandId.make("continue"),
        initialMessage: {
          content: "Continue last time's data cleanup.",
          runRequest: { materials: [] },
        },
      });
      assert.ok(second.runId);
      yield* runtime.drain("foreground");
      const lookup = requests
        .at(-1)
        ?.messages.find(
          (message) => message.role === "tool" && message.toolCallId === "findConversations",
        );
      const result = JSON.parse(lookup?.content ?? "{}") as {
        conversations?: {
          id: string;
          turns?: { user: string; reply?: { status: string } }[];
          materials?: { name: string }[];
        }[];
      };
      const [found] = result.conversations ?? [];
      assert.equal(found?.id, first.conversation.id);
      assert.equal(found?.turns?.at(-1)?.reply?.status, "interrupted");
      assert.include(found?.turns?.at(-1)?.user, "registrations.csv");
      assert.isTrue(found?.materials?.some(({ name }) => name === "registrations.csv"));
      const { runs } = yield* service.getConversation(owner, {
        conversationId: second.conversation.id,
        includeRuns: true,
      });
      assert.include(runs?.[0], { status: "completed" });
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect("scopes earlier-conversation lookups to the owner, filters candidates, and pages", () =>
  Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    yield* registerOwner();
    const store = yield* SilanStore.SilanStore;
    const resolved = yield* store.resolveOwnerPrincipal(owner);
    const first = yield* service.createConversation(owner, {
      commandId: CommandId.make("first"),
      title: "Cleanup",
      initialMessage: {
        content: "Clean registrations.csv.",
        runRequest: { materials: [{ name: "registrations.csv", text: "a,b\n1,2\n" }] },
      },
    });
    const second = yield* service.createConversation(owner, {
      commandId: CommandId.make("second"),
      initialMessage: {
        content: "Draft the release note.",
        runRequest: { materials: [] },
      },
    });
    const third = yield* service.createConversation(owner, {
      commandId: CommandId.make("third"),
      initialMessage: {
        content: "Sketch the roadmap.",
        runRequest: { materials: [] },
      },
    });
    assert.ok(first.message);
    const unified = yield* UnifiedMemoryStore;
    const memOwner = { environmentId, ownerScope: first.conversation.ownerScope };
    yield* unified.record(memOwner, {
      scope: { kind: "conversation", conversationId: first.conversation.id },
      conversationId: first.conversation.id,
      kind: "preference",
      origin: "silanInferred",
      author: { kind: "silan" },
      status: "candidate",
      body: "Candidate rule text",
    });
    const blockedEntry = yield* unified.record(memOwner, {
      scope: { kind: "conversation", conversationId: first.conversation.id },
      conversationId: first.conversation.id,
      kind: "preference",
      origin: "silanInferred",
      author: { kind: "silan" },
      status: "candidate",
      body: "Blocked rule text",
    });
    yield* service.mutateMemoryEntry(owner, {
      commandId: CommandId.make("block rule"),
      change: {
        action: "block",
        memoryId: blockedEntry.id,
        expectedRevision: blockedEntry.revision,
      },
    });
    const all = yield* store.findConversations(resolved, {});
    const ids = all.conversations.map(({ id }) => id);
    assert.include(ids, first.conversation.id);
    assert.include(ids, second.conversation.id);
    assert.include(ids, third.conversation.id);
    const otherEnv = yield* store.findConversations(
      { ...resolved, environmentId: EnvironmentId.make("other-env") },
      {},
    );
    assert.deepStrictEqual(otherEnv.conversations, []);
    const otherScope = yield* store.findConversations(
      { ...resolved, ownerScope: SilanScopeId.make("personal:other-scope") },
      {},
    );
    assert.deepStrictEqual(otherScope.conversations, []);
    const serialized = JSON.stringify(all);
    assert.notInclude(serialized, "Candidate rule text");
    assert.notInclude(serialized, "Blocked rule text");
    const matched = yield* store.findConversations(resolved, { query: "registrations" });
    assert.deepStrictEqual(
      matched.conversations.map(({ id }) => id),
      [first.conversation.id],
    );
    const withoutFirst = yield* store.findConversations(resolved, {
      exclude: first.conversation.id,
    });
    assert.notInclude(
      withoutFirst.conversations.map(({ id }) => id),
      first.conversation.id,
    );
    const seen: string[] = [];
    let cursor: SilanStore.SilanConversationSearchCursor | undefined;
    do {
      const page = yield* store.findConversations(resolved, {
        limit: 1,
        ...(cursor === undefined ? {} : { cursor }),
      });
      seen.push(...page.conversations.map(({ id }) => id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    assert.equal(seen.length, 3);
    assert.equal(new Set(seen).size, 3);
  }).pipe(Effect.provide(memoryLayer)),
);

it.effect(
  "inspects an earlier conversation's material only after findConversations returned it this run",
  () =>
    Effect.gen(function* () {
      let staleId = "";
      const requests: SilanModelRequest[] = [];
      const driver = makeSilanLayer((request) => {
        requests.push(request);
        const toolResults = new Map(
          request.messages.flatMap((message) =>
            message.role === "tool" ? [[message.toolCallId, message.content]] : [],
          ),
        );
        if (
          request.messages.some(
            (message) => message.role === "user" && message.content.includes("registrations.csv"),
          )
        ) {
          return reply("Cleaned.");
        }
        const user = request.messages.findLast((message) => message.role === "user")?.content;
        if (user?.includes("again") === true) {
          return toolResults.has("inspectMaterial")
            ? reply("Could not read it this run.")
            : toolReply("inspectMaterial", { materialId: staleId, limit: 64 });
        }
        if (!toolResults.has("findConversations")) return toolReply("findConversations", {});
        if (!toolResults.has("inspectMaterial")) {
          const materialId =
            /"materialId":"([^"]+)"/u.exec(toolResults.get("findConversations") ?? "")?.[1] ?? "";
          assert.notEqual(materialId, "");
          staleId = materialId;
          return toolReply("inspectMaterial", { materialId, limit: 64 });
        }
        return reply("Read the earlier attachment.");
      });
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        const earlier = yield* service.createConversation(owner, {
          commandId: CommandId.make("earlier"),
          title: "Cleanup",
          initialMessage: {
            content: "Clean registrations.csv.",
            runRequest: {
              materials: [
                {
                  name: "registrations.csv",
                  text: "id,name\n1,Amy Wu\n1,Amy Wu\n",
                },
              ],
            },
          },
        });
        yield* runtime.drain("foreground");
        const continuation = yield* service.createConversation(owner, {
          commandId: CommandId.make("continuation"),
          initialMessage: {
            content: "Continue last time's data cleanup.",
            runRequest: { materials: [] },
          },
        });
        yield* runtime.drain("foreground");
        const inspections = requests.flatMap(({ messages }) =>
          messages.filter(
            (message) =>
              message.role === "tool" &&
              message.toolCallId === "inspectMaterial" &&
              message.content.includes('"text"'),
          ),
        );
        assert.lengthOf(inspections, 1);
        const found = JSON.parse(inspections[0]!.content ?? "") as {
          readonly fromConversationId?: string;
          readonly text?: string;
        };
        assert.equal(found.fromConversationId, earlier.conversation.id);
        assert.include(found.text, "Amy Wu");
        const { runs } = yield* service.getConversation(owner, {
          conversationId: continuation.conversation.id,
          includeRuns: true,
        });
        assert.include(runs?.[0], { status: "completed" });
        assert.deepInclude(runs?.[0]?.activity ?? [], {
          kind: "inspection",
          name: "registrations.csv",
          range: { start: 0, end: 26 },
          durationMs: 0,
        });

        // An id findConversations returned on an earlier run is not a grant for this run.
        const retry = yield* service.appendUserMessage(owner, {
          commandId: CommandId.make("retry stale id"),
          conversationId: continuation.conversation.id,
          expectedRevision: continuation.conversation.revision,
          content: "Read that file again.",
          runRequest: { materials: [] },
        });
        assert.ok(retry.runId);
        yield* runtime.drain("foreground");
        const stale = requests.flatMap(({ messages }) =>
          messages.filter(
            (message) =>
              message.role === "tool" &&
              message.toolCallId === "inspectMaterial" &&
              message.content.includes('"error"'),
          ),
        );
        assert.deepEqual(JSON.parse(stale.at(-1)?.content ?? ""), {
          error: "materialNotFound",
        });

        // A run that never looked it up cannot read it either.
        const blind = yield* service.createConversation(owner, {
          commandId: CommandId.make("blind read"),
          initialMessage: {
            content: "Read that file again please.",
            runRequest: { materials: [] },
          },
        });
        assert.ok(blind.runId);
        yield* runtime.drain("foreground");
        const denied = requests.flatMap(({ messages }) =>
          messages.filter(
            (message) =>
              message.role === "tool" &&
              message.toolCallId === "inspectMaterial" &&
              message.content.includes('"error"'),
          ),
        );
        assert.deepEqual(JSON.parse(denied.at(-1)?.content ?? ""), {
          error: "materialNotFound",
        });
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect("gates earlier-conversation materials on scope, lifecycle and this run's lookup", () =>
  Effect.gen(function* () {
    const driver = makeSilanLayer((request) => {
      const browsed = request.messages.some(
        (message) => message.role === "user" && message.content === "Look up earlier work.",
      );
      const looked = request.messages.some(
        (message) => message.role === "tool" && message.toolCallId === "findConversations",
      );
      return browsed && !looked ? toolReply("findConversations", {}) : reply("Done.");
    });
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      yield* registerOwner();
      const store = yield* SilanStore.SilanStore;
      const runStore = yield* SilanRunStore;
      const sql = yield* SqlClient.SqlClient;
      const resolved = yield* store.resolveOwnerPrincipal(owner);
      const attach = (name: string, text: string) => ({
        content: `Summarize ${name}.`,
        runRequest: { materials: [{ name, text }] },
      });
      const first = yield* service.createConversation(owner, {
        commandId: CommandId.make("first attach"),
        initialMessage: attach("first.md", "first attachment body"),
      });
      const second = yield* service.createConversation(owner, {
        commandId: CommandId.make("second attach"),
        initialMessage: attach("second.md", "second attachment body"),
      });
      const browsing = yield* service.createConversation(owner, {
        commandId: CommandId.make("browse"),
        initialMessage: { content: "Look up earlier work.", runRequest: { materials: [] } },
      });
      const idle = yield* service.createConversation(owner, {
        commandId: CommandId.make("idle"),
        initialMessage: { content: "Say hi.", runRequest: { materials: [] } },
      });
      const runtime = yield* SilanRuntime;
      yield* runtime.drain("foreground");
      assert.ok(first.runId);
      assert.ok(second.runId);
      assert.ok(browsing.runId);
      assert.ok(idle.runId);
      const firstId = (yield* runStore.materials(first.runId))[0]?.materialId ?? "";
      const secondId = (yield* runStore.materials(second.runId))[0]?.materialId ?? "";
      assert.notEqual(firstId, "");
      assert.notEqual(secondId, "");

      const found = yield* store.inspectFoundMaterial(resolved, browsing.runId, firstId);
      assert.equal(found?.material.name, "first.md");
      assert.equal(found?.material.text, "first attachment body");
      assert.equal(found?.fromConversationId, first.conversation.id);
      assert.isUndefined(
        yield* store.inspectFoundMaterial(
          { ...resolved, environmentId: EnvironmentId.make("other-env") },
          browsing.runId,
          firstId,
        ),
      );
      assert.isUndefined(
        yield* store.inspectFoundMaterial(
          { ...resolved, ownerScope: SilanScopeId.make("personal:other") },
          browsing.runId,
          firstId,
        ),
      );
      // A run that never called findConversations has no grant for the same id.
      assert.isUndefined(yield* store.inspectFoundMaterial(resolved, idle.runId, firstId));

      // The material is denied once the message that carried it leaves the active
      // set, while another found material stays readable.
      yield* sql`UPDATE silan_conversation_messages SET lifecycle = 'archived'
        WHERE message_id = ${first.message?.id ?? ""}`;
      assert.isUndefined(yield* store.inspectFoundMaterial(resolved, browsing.runId, firstId));
      assert.equal(
        (yield* store.inspectFoundMaterial(resolved, browsing.runId, secondId))?.fromConversationId,
        second.conversation.id,
      );
      // An archived conversation closes its materials too.
      yield* sql`UPDATE silan_conversations SET lifecycle = 'archived'
        WHERE conversation_id = ${second.conversation.id}`;
      assert.isUndefined(yield* store.inspectFoundMaterial(resolved, browsing.runId, secondId));
    }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
  }),
);
