import { McpSchema, McpServer } from "effect/ai";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import { McpInvocationContext } from "../../mcp/McpInvocationContext.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  AuthStandardClientScopes,
  CommandId,
} from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanRevision,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { SilanExportNoteMarkdownResult } from "@t3tools/contracts/silan/notes";
import {
  type SilanModelToolCall,
  type SilanModelStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as McpOAuth from "../../auth/McpOAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { SilanOutbox } from "../foundation/SilanOutbox.ts";
import { SilanRunStore } from "../foundation/SilanRunStore.ts";
import { SilanRuntime } from "./SilanRuntime.ts";
import * as SilanService from "./SilanService.ts";

import {
  createInput,
  dynamicContextText,
  environmentId,
  generatingInput,
  identity,
  makeSilanLayer,
  memoryLayer,
  owner,
  registerOwner,
  reply,
  silanLayer,
  started,
} from "./SilanService.testkit.ts";

const decodeMarkdownExport = Schema.decodeUnknownEffect(SilanExportNoteMarkdownResult);

it.effect("reads a pinned selection, re-reads after a conflict, and appends exactly once", () => {
  const objectId = SilanWorkObjectId.make("selected-note");
  const unrelated = SilanWorkObjectId.make("unrelated-note");
  const round = (toolName: string, index: number, args: SilanModelToolCall["arguments"]) =>
    Stream.fromIterable<SilanModelStreamEvent>([
      started,
      {
        type: "toolCallCompleted",
        toolCallId: `notes-${index}`,
        index: 0,
        toolName,
        arguments: args,
      },
      { type: "completed", finishReason: "tool_calls" },
    ]);
  return Effect.gen(function* () {
    const waiting = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    let step = 0;
    const driver = makeSilanLayer((request) => {
      const tool = request.messages.findLast(({ role }) => role === "tool");
      const result = tool?.role === "tool" ? JSON.parse(tool.content) : undefined;
      switch (step++) {
        case 0:
          assert.include(dynamicContextText(request.messages), '"noteReference"');
          assert.include(dynamicContextText(request.messages), "Opening");
          return round("readNote", 0, { objectId, expectedRevision: 1, blockIds: ["opening"] });
        case 1:
          assert.include(result, { revision: 1, markdown: "Opening" });
          return Stream.unwrap(
            Effect.gen(function* () {
              yield* Deferred.succeed(waiting, undefined);
              yield* Deferred.await(resume);
              return round("appendToNote", 1, {
                objectId,
                expectedRevision: 1,
                markdown: "A summary.",
              });
            }),
          );
        case 2:
          assert.include(result, { error: "SilanRevisionConflictError", actualRevision: 2 });
          return round("readNote", 2, { objectId, expectedRevision: 2 });
        case 3:
          assert.include(result.markdown, "Fresh user edit");
          return round("appendToNote", 3, {
            objectId: unrelated,
            expectedRevision: 1,
            markdown: "Wrong page.",
          });
        case 4:
          assert.include(result, { error: "SilanAccessDeniedError" });
          return round("appendToNote", 4, {
            objectId,
            expectedRevision: 2,
            markdown: "A summary.",
          });
        case 5:
          assert.include(result, { objectId, revision: 3 });
          return round("readNote", 5, { objectId, expectedRevision: 3 });
        default:
          assert.equal(result.markdown.match(/A summary\./g)?.length, 1);
          return reply("I saved the summary.");
      }
    });
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* registerOwner();
      yield* service.mutateNotes(owner, {
        commandId: CommandId.make("selected-note-seed"),
        mutations: [
          {
            action: "create",
            objectId,
            title: "Selected",
            blocks: [
              {
                action: "put",
                block: {
                  id: "opening",
                  kind: "text",
                  parent_id: null,
                  order: 1,
                  content: [{ text: "Opening" }],
                },
              },
            ],
          },
          { action: "create", objectId: unrelated, title: "Private" },
        ],
      });
      yield* service.createConversation(owner, createInput);
      const accepted = yield* service.appendUserMessage(owner, {
        ...generatingInput,
        content: "Read these blocks and append a summary.",
        noteReference: { kind: "note", objectId, blockIds: ["opening"] },
      });
      assert.deepInclude(accepted.message?.clientMetadata, {
        noteReference: {
          kind: "note",
          objectId,
          blockIds: ["opening"],
          revision: SilanRevision.make(1),
        },
      });
      const worker = yield* runtime.drain("foreground").pipe(Effect.forkScoped);
      yield* Effect.raceFirst(Deferred.await(waiting), Fiber.join(worker));
      yield* service.createNoteBlock(owner, {
        commandId: CommandId.make("mid-run-edit"),
        objectId,
        expectedRevision: SilanRevision.make(1),
        text: "Fresh user edit",
      });
      const subscribed = yield* Deferred.make<void>();
      const committed = yield* service.subscribe(owner, { includeNotes: true }).pipe(
        Stream.tap((event) =>
          event.type === "snapshot" ? Deferred.succeed(subscribed, undefined) : Effect.void,
        ),
        Stream.filter((event) => event.type === "notesChanged"),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* Deferred.await(subscribed);
      yield* Deferred.succeed(resume, undefined);
      yield* Fiber.join(worker);
      const [pushed] = yield* Fiber.join(committed);
      expect(pushed).toMatchObject({ type: "notesChanged", changes: [{ objectId, revision: 3 }] });
      assert.equal(step, 7);
      const detail = yield* service.getConversation(owner, {
        conversationId: accepted.conversation.id,
        includeRuns: true,
      });
      assert.include(detail.runs?.[0], { status: "completed", text: "I saved the summary." });
      expect(detail.runs?.[0]?.activity).toContainEqual({
        kind: "note",
        tool: "appendToNote",
        objectId,
        revision: 3,
      });
      const history = yield* service.listNoteHistory(owner, { objectId });
      assert.equal(history.entries[0]?.author.actor, "silan");
      assert.equal(history.entries.length, 3);
      assert.equal((yield* service.getNote(owner, { objectId: unrelated })).page.revision, 1);
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  });
});

it.effect("lets Silan create a page and append to a uniquely named current-turn page", () => {
  const objectId = SilanWorkObjectId.make("named-note");
  const duplicates = [
    SilanWorkObjectId.make("first-draft"),
    SilanWorkObjectId.make("second-draft"),
  ];
  let step = 0;
  const driver = makeSilanLayer((request) => {
    const last = request.messages.at(-1);
    const result = last?.role === "tool" ? JSON.parse(last.content) : undefined;
    const actions: [string, SilanModelToolCall["arguments"]][] = [
      ["findNotes", { query: "Field Plan" }],
      ["appendToNote", { objectId, expectedRevision: 1, text: "Reviewed." }],
      ["findNotes", { query: "Draft" }],
      ["appendToNote", { objectId: duplicates[0]!, expectedRevision: 1, text: "Ambiguous." }],
      ["createNote", { title: "Next steps" }],
    ];
    if (step === 1) expect(result.pages).toMatchObject([{ objectId, revision: 1 }]);
    if (step === 2) expect(result).toMatchObject({ objectId, revision: 2 });
    if (step === 4) expect(result).toMatchObject({ error: "SilanAccessDeniedError" });
    if (step === 5) {
      expect(result).toMatchObject({ revision: 1 });
      return reply("I added the review and created Next steps.");
    }
    const [toolName, args] = actions[step]!;
    return Stream.make<ReadonlyArray<SilanModelStreamEvent>>(
      started,
      {
        type: "toolCallCompleted",
        toolCallId: `named-${step++}`,
        index: 0,
        toolName,
        arguments: args,
      },
      { type: "completed", finishReason: "tool_calls" },
    );
  });
  return Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    yield* registerOwner();
    yield* service.mutateNotes(owner, {
      commandId: CommandId.make("named-note-seed"),
      mutations: [
        { action: "create", objectId, title: "Field Plan" },
        { action: "create", objectId: duplicates[0]!, title: "Draft" },
        { action: "create", objectId: duplicates[1]!, title: "Draft" },
      ],
    });
    yield* service.createConversation(owner, {
      ...createInput,
      initialMessage: {
        content:
          'Append "Reviewed." to Field Plan, update Draft and create a new note called Next steps.',
        runRequest: { materials: [] },
      },
    });
    yield* runtime.drain("foreground");
    const found = yield* service.findNotePages(owner, { query: "Next steps" });
    expect(found.pages).toMatchObject([{ title: "Next steps", revision: 1 }]);
    const updated = yield* service.exportNoteMarkdown(owner, { objectId });
    assert.include(updated.markdown, "Reviewed.");
    assert.equal((yield* service.getNote(owner, { objectId: duplicates[0]! })).page.revision, 1);
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});

it.effect("lets Silan append to pages she created in this conversation, nowhere else", () =>
  Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const outbox = yield* SilanOutbox;
    const runs = yield* SilanRunStore;
    yield* registerOwner();
    yield* service.createConversation(owner, createInput);
    const first = yield* service.appendUserMessage(owner, generatingInput);
    assert.ok(first.runId);
    const firstJob = yield* outbox.claim("foreground");
    assert.ok(firstJob);
    assert.isTrue(yield* runs.start(firstJob.runId, firstJob.lease));
    const firstRun = yield* runs.get(firstJob.runId);
    assert.ok(firstRun);
    const created = yield* service.createRunNote(firstJob, firstRun, {
      commandId: CommandId.make("create field notes"),
      title: "Field notes",
    });
    const objectId = created.changes[0]!.objectId;
    const appended = yield* service.appendRunNote(
      firstJob,
      firstRun,
      {
        commandId: CommandId.make("append field notes"),
        objectId,
        expectedRevision: SilanRevision.make(1),
        text: "Line one.",
      },
      false,
    );
    assert.equal(appended.changes[0]?.revision, 2);
    const exported = yield* service.exportNoteMarkdown(owner, { objectId });
    assert.include(exported.markdown, "Line one.");

    const userPage = SilanWorkObjectId.make("user-page");
    yield* service.mutateNotes(owner, {
      commandId: CommandId.make("user page"),
      mutations: [{ action: "create", objectId: userPage, title: "User page" }],
    });
    const deniedUserPage = yield* service
      .appendRunNote(
        firstJob,
        firstRun,
        {
          commandId: CommandId.make("append user page"),
          objectId: userPage,
          expectedRevision: SilanRevision.make(1),
          text: "Unrequested.",
        },
        false,
      )
      .pipe(Effect.flip);
    assert.equal(deniedUserPage._tag, "SilanAccessDeniedError");

    const secondConversation = SilanConversationId.make("second-conversation");
    yield* service.createConversation(owner, {
      commandId: CommandId.make("create second"),
      conversationId: secondConversation,
      initialMessage: { content: "Another conversation." },
    });
    const second = yield* service.appendUserMessage(owner, {
      commandId: CommandId.make("queue second run"),
      conversationId: secondConversation,
      expectedRevision: SilanRevision.make(1),
      content: "Keep working.",
      runRequest: { materials: [] },
    });
    assert.ok(second.runId);
    const secondJob = yield* outbox.claim("foreground");
    assert.ok(secondJob);
    assert.isTrue(yield* runs.start(secondJob.runId, secondJob.lease));
    const secondRun = yield* runs.get(secondJob.runId);
    assert.ok(secondRun);
    const deniedOther = yield* service
      .appendRunNote(
        secondJob,
        secondRun,
        {
          commandId: CommandId.make("append other conversation"),
          objectId,
          expectedRevision: SilanRevision.make(2),
          text: "Cross-talk.",
        },
        false,
      )
      .pipe(Effect.flip);
    assert.equal(deniedOther._tag, "SilanAccessDeniedError");
  }).pipe(Effect.provide(silanLayer.pipe(Layer.provide(SqlitePersistence.layerMemory)))),
);

it.effect("uses owner Notes tools without a Notes client or conversation", () =>
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const authenticator = yield* McpHttpServer.McpClientAuthenticator;
    const authenticate = (token: string) =>
      authenticator.authenticate(
        HttpServerRequest.fromWeb(
          new Request("http://localhost/mcp", {
            headers: { authorization: `Bearer ${token}` },
          }),
        ),
      );
    const bearer = yield* auth.issueSession({ scopes: [...AuthStandardClientScopes] });
    const ownerScope = yield* authenticate(bearer.token);
    assert.equal(ownerScope?.silanOwner?.sessionId, bearer.sessionId);
    assert.ok(ownerScope);
    const guest = yield* auth.issueSession({ scopes: [AuthOrchestrationReadScope] });
    assert.isUndefined(yield* authenticate(guest.token));
    const external = yield* auth.issueMcpClientSession({
      label: "Outside agent",
      access: "full-access",
      peerLink: false,
      client: { deviceType: "bot" },
    });
    const externalScope = yield* authenticate(external.token);
    assert.ok(externalScope?.client);
    assert.isUndefined(externalScope.silanOwner);
    const mcp = yield* McpServer.McpServer;
    assert.sameMembers(
      mcp.tools.map(({ tool }) => tool.name),
      [
        "t3_notes_find_pages",
        "t3_notes_export_markdown",
        "t3_notes_create_page",
        "t3_notes_create_block",
        "t3_notes_import_markdown",
        "t3_notes_replace_markdown",
        "t3_notes_update_page",
        "t3_notes_insert_media",
        "t3_notes_create_database",
        "t3_notes_upsert_database_rows",
        "t3_notes_move_page",
        "t3_notes_set_page_lifecycle",
        "t3_notes_update_blocks",
        "t3_notes_delete_blocks",
        "t3_notes_move_blocks",
      ],
    );
    const client = McpSchema.McpServerClient.of({
      clientId: 1,
      protocolVersion: "2025-06-18",
      clientCapabilities: {},
      clientInfo: { name: "test", version: "1" },
      initializePayload: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      },
      getClient: Effect.die("unused"),
    });
    const call = (name: string, args: Record<string, unknown>, scope = ownerScope) =>
      mcp
        .callTool({ name, arguments: args })
        .pipe(
          Effect.provideService(McpSchema.McpServerClient, client),
          Effect.provideService(McpInvocationContext, scope),
        );
    const objectId = "mcp-page";
    const created = yield* call("t3_notes_create_page", {
      commandId: "mcp-create",
      objectId,
      title: "MCP Notes",
    });
    assert.notEqual(created.isError, true);
    const denied = yield* call("t3_notes_find_pages", {}, externalScope);
    assert.isTrue(denied.isError);
    const peerDenied = yield* call(
      "t3_notes_export_markdown",
      { objectId },
      { ...ownerScope, silanOwner: { ...ownerScope.silanOwner!, peerLink: true } },
    );
    assert.isTrue(peerDenied.isError);
    const appended = yield* call("t3_notes_import_markdown", {
      objectId,
      commandId: "mcp-append",
      expectedRevision: 1,
      markdown: "# Headless",
    });
    assert.notEqual(appended.isError, true);
    const found = yield* call("t3_notes_find_pages", { query: "MCP" });
    expect(found.structuredContent).toMatchObject({ pages: [{ objectId, revision: 2 }] });
    const read = yield* call("t3_notes_export_markdown", { objectId });
    assert.include(read.structuredContent, { objectId, revision: 2 });
    const exported = yield* decodeMarkdownExport(read.structuredContent);
    assert.include(exported.markdown, "# Headless");
  }).pipe(
    Effect.provide(
      McpHttpServer.layerSilanNotesToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provideMerge(McpOAuth.layerMcpClientAuthenticator),
        Layer.provideMerge(
          EnvironmentAuth.layer.pipe(
            Layer.provide(ManagedPolicy.layerTest()),
            Layer.provide(ServerSecretStore.layer),
          ),
        ),
        Layer.provideMerge(silanLayer),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provide(
          Layer.mock(ServerEnvironment.ServerEnvironment)({
            getEnvironmentId: Effect.succeed(environmentId),
          }),
        ),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "silan-notes-mcp-" })),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, identity)),
      ),
    ),
  ),
);

it.effect("round trips structured Notes through committed append-only operations", () =>
  Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    yield* registerOwner();
    const objectId = SilanWorkObjectId.make("notes-round-trip");
    const create = { commandId: CommandId.make("round-trip-create"), objectId, title: "现场记录" };
    const first = yield* service.createNotePage(owner, create);
    assert.deepEqual(yield* service.createNotePage(owner, create), first);
    assert.deepEqual(
      (yield* service.findNotePages(owner, { query: "记录" })).pages.map(
        ({ objectId }) => objectId,
      ),
      [objectId],
    );
    assert.equal((yield* service.findNotePages(owner, { query: "%_" })).pages.length, 0);
    for (const caller of [
      undefined,
      { ...owner, scopes: [AuthOrchestrationReadScope] },
      { ...owner, peerLink: true as const },
      { ...owner, subject: "mcp-client" },
    ]) {
      assert.equal(
        (yield* service.findNotePages(caller, {}).pipe(Effect.flip))._tag,
        "SilanAccessDeniedError",
      );
      const deniedWrite = yield* service
        .createNoteBlock(caller, {
          objectId,
          expectedRevision: SilanRevision.make(1),
          commandId: CommandId.make("denied-note-write"),
          text: "Unauthorized update",
        })
        .pipe(Effect.flip);
      assert.equal(deniedWrite._tag, "SilanAccessDeniedError");
    }
    const original = yield* service.getNote(owner, { objectId });
    const markdown = [
      "# 中文标题",
      "- 父项",
      "  - [x] 子任务",
      "```ts",
      "const 測試 = true;",
      "```",
      "| 列 | 值 |",
      "| --- | --- |",
      "| 一 | 二 |",
      "[链接](https://example.com) [[page:notes-round-trip|现场记录]] [[date:2026-11-18]]",
      "![图](https://example.com/photo.png)",
    ].join("\n");
    const append = {
      commandId: CommandId.make("round-trip-import"),
      objectId,
      expectedRevision: SilanRevision.make(1),
      markdown,
    };
    const imported = yield* service.importNoteMarkdown(owner, append);
    assert.deepEqual(yield* service.importNoteMarkdown(owner, append), imported);
    const mismatched = yield* service
      .importNoteMarkdown(owner, {
        ...append,
        markdown: "Different text with the same command ID",
      })
      .pipe(Effect.flip);
    assert.equal(mismatched._tag, "SilanCommandConflictError");
    const stale = yield* service
      .importNoteMarkdown(owner, { ...append, commandId: CommandId.make("stale") })
      .pipe(Effect.flip);
    assert.include(stale, {
      _tag: "SilanRevisionConflictError",
      actualRevision: SilanRevision.make(2),
    });
    const current = yield* service.getNote(owner, { objectId });
    assert.isUndefined(current.blocks.find(({ id }) => id === original.blocks[0]?.id));
    const blocks = current.blocks.flatMap(({ data }) => (data ? [data] : []));
    assert.includeMembers(
      blocks.map(({ kind }) => kind),
      ["heading1", "bullet", "todo", "code", "table"],
    );
    assert.include(
      blocks.find(({ kind }) => kind === "todo"),
      {
        checked: true,
        parent_id: blocks.find(({ kind }) => kind === "bullet")!.id,
      },
    );
    const heading = blocks.find(({ kind }) => kind === "heading1")!;
    const added = yield* service.createNoteBlock(owner, {
      commandId: CommandId.make("round-trip-block"),
      objectId,
      expectedRevision: SilanRevision.make(2),
      afterBlockId: heading.id,
      kind: "text",
      text: "插入",
    });
    const selected = yield* service.exportNoteMarkdown(owner, {
      objectId,
      blockIds: [heading.id, added.createdBlockIds![0]!],
      expectedRevision: SilanRevision.make(3),
    });
    assert.equal(selected.markdown, "# 中文标题\n插入");
    assert.deepEqual(selected.blocks, [
      { id: heading.id, kind: "heading1", text: "中文标题" },
      { id: added.createdBlockIds![0]!, kind: "text", text: "插入" },
    ]);
    const exported = yield* service.exportNoteMarkdown(owner, { objectId, limitBytes: 64 });
    assert.isAtMost(new TextEncoder().encode(exported.markdown).length, 64);
    assert.isNotNull(exported.nextCursor);
    let cursor: SilanExportNoteMarkdownResult["nextCursor"] = exported.nextCursor;
    let full = exported.markdown;
    const pagedBlockIds = (exported.blocks ?? []).map(({ id }) => id);
    while (cursor) {
      const next: SilanExportNoteMarkdownResult = yield* service.exportNoteMarkdown(owner, {
        objectId,
        cursor,
        limitBytes: 64,
      });
      full += next.markdown;
      pagedBlockIds.push(...(next.blocks ?? []).map(({ id }) => id));
      cursor = next.nextCursor;
    }
    assert.includeMembers(pagedBlockIds, [heading.id, added.createdBlockIds![0]!]);
    for (const fragment of [
      "# 中文标题",
      "- [x] 子任务",
      "```ts",
      "| 列 | 值 |",
      "[链接](https://example.com)",
      "[[page:notes-round-trip",
      "[[date:2026-11-18]]",
      "![图](https://example.com/photo.png)",
    ]) {
      assert.include(full, fragment);
    }
    const invalid = yield* service
      .importNoteMarkdown(owner, {
        ...append,
        commandId: CommandId.make("round-trip-invalid"),
        expectedRevision: SilanRevision.make(3),
        markdown: "界".repeat(16_385),
      })
      .pipe(Effect.flip);
    assert.include(invalid, { _tag: "SilanNoteError", reason: "invalidChange" });
    assert.equal((yield* service.getNote(owner, { objectId })).page.revision, 3);
    const blockedId = yield* service
      .createNoteBlock(owner, {
        commandId: CommandId.make("round-trip-reserved-id"),
        objectId,
        expectedRevision: SilanRevision.make(3),
        afterBlockId: "__proto__",
        text: "Invalid anchor",
      })
      .pipe(Effect.flip);
    assert.include(blockedId, { _tag: "SilanNoteError", reason: "invalidChange" });
    const bullet = blocks.find(({ kind }) => kind === "bullet")!;
    const child = yield* service.createNoteBlock(owner, {
      commandId: CommandId.make("round-trip-child"),
      objectId,
      expectedRevision: SilanRevision.make(3),
      parentBlockId: bullet.id,
      kind: "bullet",
      text: "另一个子项",
    });
    const changed = yield* service.getNote(owner, {
      objectId,
      sinceRevision: SilanRevision.make(3),
    });
    expect(changed.blocks).toMatchObject([
      {
        id: child.createdBlockIds?.[0],
        data: { kind: "bullet", parent_id: bullet.id },
      },
    ]);
    const copyId = SilanWorkObjectId.make("round-trip-copy");
    yield* service.createNotePage(owner, {
      ...create,
      commandId: CommandId.make("round-trip-copy"),
      objectId: copyId,
    });
    yield* service.importNoteMarkdown(owner, {
      ...append,
      commandId: CommandId.make("round-trip-copy-import"),
      objectId: copyId,
      markdown: full,
    });
    const copy = yield* service.getNote(owner, { objectId: copyId });
    const copied = copy.blocks.flatMap(({ data }) => (data ? [data] : []));
    expect(copied.find(({ kind }) => kind === "todo")).toMatchObject({
      checked: true,
      parent_id: copied.find(({ kind }) => kind === "bullet")?.id,
    });
    assert.includeMembers(
      copied.map(({ kind }) => kind),
      ["heading1", "code", "table"],
    );
    expect(copied.flatMap(({ content }) => content)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ marks: { link: "https://example.com" }, text: "链接" }),
        expect.objectContaining({ mention: { kind: "page", page_id: objectId } }),
        expect.objectContaining({ mention: { kind: "date", date: "2026-11-18" } }),
      ]),
    );
  }).pipe(Effect.provide(memoryLayer)),
);

it.effect("reports Markdown losses and rolls back an import whose history cannot be saved", () =>
  Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const sql = yield* SqlClient.SqlClient;
    yield* registerOwner();
    const source = SilanWorkObjectId.make("lossy-source");
    const target = SilanWorkObjectId.make("lossy-target");
    yield* service.mutateNotes(owner, {
      commandId: CommandId.make("lossy-seed"),
      mutations: [
        {
          action: "create",
          objectId: source,
          title: "Database",
          fields: { kind: "database" },
          blocks: [
            {
              action: "put",
              block: { id: "media", kind: "file", parent_id: null, order: 10, content: [] },
            },
            {
              action: "put",
              block: {
                id: "group",
                kind: "group",
                parent_id: null,
                order: 20,
                content: [],
                name: "Grouped",
              },
            },
            {
              action: "put",
              block: {
                id: "nested",
                kind: "text",
                parent_id: "group",
                order: 10,
                content: [{ text: "Child" }],
              },
            },
            {
              action: "put",
              block: { id: "future", kind: "text", parent_id: null, order: 30, content: [] },
            },
          ],
        },
        { action: "create", objectId: target, title: "Import target" },
      ],
    });
    yield* sql`UPDATE silan_note_blocks SET block_json=json_set(block_json, '$.kind', 'future')
      WHERE object_id=${source} AND block_id='future'`;
    const exported = yield* service.exportNoteMarkdown(owner, { objectId: source });
    assert.sameMembers(
      exported.losses.map(({ reason }) => reason),
      ["database", "group", "file", "unsupported_block"],
    );
    const command = {
      commandId: CommandId.make("lossy-import"),
      objectId: target,
      expectedRevision: SilanRevision.make(1),
      markdown: exported.markdown,
    };
    yield* sql`CREATE TRIGGER fail_note_import BEFORE INSERT ON silan_note_history
      WHEN NEW.revision = 2 BEGIN SELECT RAISE(ABORT, 'history unavailable'); END`;
    const failed = yield* service.importNoteMarkdown(owner, command).pipe(Effect.flip);
    assert.include(failed, { _tag: "SilanNoteError", reason: "saveFailed" });
    assert.equal((yield* service.getNote(owner, { objectId: target })).page.revision, 1);
    yield* sql`DROP TRIGGER fail_note_import`;
    const imported = yield* service.importNoteMarkdown(owner, command);
    assert.equal(imported.changes[0]?.revision, 2);
    const restored = yield* service.exportNoteMarkdown(owner, { objectId: target });
    for (const reason of ["database", "group", "file", "unsupported_block"]) {
      assert.include(restored.markdown, `[Notes export loss: ${reason}`);
    }
    assert.include(restored.markdown, "Child");
  }).pipe(Effect.provide(silanLayer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)))),
);

it.effect(
  "allows long Chinese note writes above 2048 bytes while keeping 2048B cap on small tools",
  () =>
    Effect.gen(function* () {
      const longMarkdown =
        "# 季度深度工作手册\n" +
        "一、总体目标与每周时间块排期表：上午专注处理复杂任务，午后集中沟通并留出复盘与恢复缓冲。\n".repeat(
          45,
        );
      assert.isAbove(new TextEncoder().encode(longMarkdown).byteLength, 5_000);
      let createdNoteId = "";
      let appendToolResult: Record<string, unknown> | undefined;
      let step = 0;
      let oversizeSmallTool = false;
      const driver = makeSilanLayer((request) => {
        if (oversizeSmallTool) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "oversize-read",
              toolName: "readNote",
              arguments: { objectId: "x".repeat(2_100) },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        step += 1;
        if (step === 1) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "create-long-note",
              toolName: "createNote",
              arguments: { title: "季度深度工作手册" },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        if (step === 2) {
          const toolMsg = request.messages.findLast((m) => m.role === "tool");
          const created = JSON.parse(toolMsg!.content) as { objectId: string; revision: number };
          createdNoteId = created.objectId;
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "append-long-note",
              toolName: "appendToNote",
              arguments: {
                objectId: created.objectId,
                expectedRevision: created.revision,
                markdown: longMarkdown,
              },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        if (step === 3) {
          const toolMsg = request.messages.findLast((m) => m.role === "tool");
          appendToolResult = JSON.parse(toolMsg!.content) as Record<string, unknown>;
        }
        return reply("Saved the long note.");
      });
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        yield* service.createConversation(owner, createInput);
        const first = yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("long-note-msg"),
          content: "Write a long Chinese note.",
        });
        yield* runtime.drain("foreground");
        const detail = yield* service.getConversation(owner, {
          conversationId: first.conversation.id,
          includeRuns: true,
        });
        assert.equal(detail.runs?.[0]?.status, "completed");
        assert.equal(detail.runs?.[0]?.text, "Saved the long note.");
        assert.isUndefined(appendToolResult?.error);
        const exported = yield* service.exportNoteMarkdown(owner, {
          objectId: SilanWorkObjectId.make(createdNoteId),
          limitBytes: 8_192,
        });
        assert.include(exported.markdown, "# 季度深度工作手册");
        assert.isAbove(exported.markdown.length, 1_500);

        oversizeSmallTool = true;
        const second = yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("oversize-small-tool"),
          expectedRevision: detail.conversation.revision,
          content: "Read with oversized id.",
        });
        yield* runtime.drain("foreground");
        const afterOversize = yield* service.getConversation(owner, {
          conversationId: second.conversation.id,
          includeRuns: true,
        });
        const oversizeRun = afterOversize.runs?.find((r) => r.id === second.runId);
        assert.include(oversizeRun, { status: "failed", failure: "invalidResponse" });
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "returns block ids from readNote so updateNoteBlocks edits one block without touching siblings",
  () =>
    Effect.gen(function* () {
      const objectId = SilanWorkObjectId.make("note-edit-one-block");
      const lines = [
        "周一：上午架构设计、下午核心开发",
        "周二：上午接口联调、下午代码审查",
        "周三：上午文档整理、下午技术调研",
        "周四：上午性能优化、下午回归测试",
        "周五：上午整理周报、下午清理待办",
      ];
      let step = 0;
      const driver = makeSilanLayer((request) => {
        step += 1;
        if (step === 1) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "find-schedule",
              toolName: "findNotes",
              arguments: { query: "每周节奏" },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        if (step === 2) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "read-schedule",
              toolName: "readNote",
              arguments: { objectId },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        if (step === 3) {
          const toolMsg = request.messages.findLast((m) => m.role === "tool");
          const read = JSON.parse(toolMsg!.content) as {
            revision: number;
            blocks?: ReadonlyArray<{ id: string; kind: string; text: string }>;
          };
          const friday = read.blocks?.find((block) => block.text.startsWith("周五"));
          assert.ok(friday, "readNote must return block ids so updateNoteBlocks can target Friday");
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "edit-friday",
              toolName: "updateNoteBlocks",
              arguments: {
                objectId,
                expectedRevision: read.revision,
                blocks: [{ blockId: friday!.id, text: "周五：上午复盘、下午自由学习" }],
              },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        return reply("Updated Friday.");
      });
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        yield* service.mutateNotes(owner, {
          commandId: CommandId.make("seed-schedule"),
          mutations: [
            {
              action: "create",
              objectId,
              title: "每周节奏",
              blocks: lines.map((text, index) => ({
                action: "put" as const,
                block: {
                  id: `day-${index}`,
                  kind: "text" as const,
                  parent_id: null,
                  order: (index + 1) * 1024,
                  content: [{ text }],
                },
              })),
            },
          ],
        });
        yield* service.createConversation(owner, createInput);
        yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("edit-friday-msg"),
          content: "把「每周节奏」里周五那一行改成「上午复盘、下午自由学习」，其他行不要动。",
        });
        yield* runtime.drain("foreground");
        const exported = yield* service.exportNoteMarkdown(owner, { objectId });
        assert.deepEqual(
          exported.blocks?.map((b) => [b.id, b.text]),
          [
            ["day-0", lines[0]],
            ["day-1", lines[1]],
            ["day-2", lines[2]],
            ["day-3", lines[3]],
            ["day-4", "周五：上午复盘、下午自由学习"],
          ],
        );
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "returns focused schema error messages from note tools, creates styled callouts, and executes replaceNoteMarkdown",
  () =>
    Effect.gen(function* () {
      let round = 0;
      let createdNoteId = "";
      let invalidBody: Record<string, unknown> | undefined;
      let readAfterReplace: Record<string, unknown> | undefined;
      const driver = makeSilanLayer((request) => {
        round += 1;
        if (round === 1) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "n-create",
              toolName: "createNote",
              arguments: { title: "工具链验证" },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        const toolResults = request.messages.filter((m) => m.role === "tool");
        if (round === 2) {
          const created = JSON.parse(toolResults.at(-1)!.content) as {
            objectId: string;
            revision: number;
          };
          createdNoteId = created.objectId;
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "n-invalid-update",
              toolName: "updateNoteBlocks",
              arguments: {
                objectId: createdNoteId,
                expectedRevision: created.revision,
                blocks: [{ blockId: "blk-1", kind: "not-a-valid-kind" }],
              },
            },
            {
              type: "toolCallCompleted",
              index: 1,
              toolCallId: "n-callout",
              toolName: "appendToNote",
              arguments: {
                objectId: createdNoteId,
                expectedRevision: created.revision,
                kind: "callout",
                text: "提示卡片",
                icon: "💡",
                color: "yellow_background",
              },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        if (round === 3) {
          invalidBody = JSON.parse(
            toolResults.find((m) => m.toolCallId === "n-invalid-update")!.content,
          ) as Record<string, unknown>;
          const calloutResult = JSON.parse(
            toolResults.find((m) => m.toolCallId === "n-callout")!.content,
          ) as { revision: number };
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "n-replace",
              toolName: "replaceNoteMarkdown",
              arguments: {
                objectId: createdNoteId,
                expectedRevision: calloutResult.revision,
                markdown: "# 整页重写\n| 列 | 值 |\n| --- | --- |\n| A | 1 |",
              },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        if (round === 4) {
          return Stream.fromIterable<SilanModelStreamEvent>([
            started,
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: "n-read",
              toolName: "readNote",
              arguments: { objectId: createdNoteId },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        }
        readAfterReplace = JSON.parse(
          toolResults.find((m) => m.toolCallId === "n-read")!.content,
        ) as Record<string, unknown>;
        return reply("已完成笔记更新。");
      });
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        yield* service.createConversation(owner, createInput);
        yield* service.appendUserMessage(owner, {
          ...generatingInput,
          commandId: CommandId.make("note-tools-check"),
          content: "帮我新建一篇笔记并整理表格",
        });
        yield* runtime.drain("foreground");
        assert.equal(invalidBody?.error, "invalidArguments");
        assert.isString(invalidBody?.message);
        const invalidMessage = typeof invalidBody?.message === "string" ? invalidBody.message : "";
        assert.include(invalidMessage, "kind");
        assert.isAtMost(invalidMessage.length, 512);
        const blocks = (readAfterReplace?.blocks ?? []) as Array<Record<string, unknown>>;
        assert.deepEqual(
          blocks.map((b) => b.kind),
          ["heading1", "table"],
        );
        assert.include(blocks[1]?.text as string, "A");
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);
