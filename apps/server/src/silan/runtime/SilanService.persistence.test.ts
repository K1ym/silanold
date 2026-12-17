import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import { CommandId } from "@t3tools/contracts";
import { SilanMessageId, SilanRevision, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import {
  SilanGetNoteResult,
  SilanMutateNotesInput,
  type SilanNoteMutation,
} from "@t3tools/contracts/silan/notes";
import { type SilanAppendUserMessageResult } from "@t3tools/contracts/silan/protocol";
import { versionOfParts } from "@t3tools/notes/platform/history-record";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Exit from "effect/Exit";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import {
  SILAN_BUILD_MIGRATION_HEAD,
  recordedSilanMigrations,
} from "../../persistence/databaseMigrationHead.ts";
import { runMigrations } from "../../persistence/Migrations.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { SilanMemoryStore as UnifiedMemoryStore } from "../memory/SilanMemoryStore.ts";
import * as SilanStore from "../foundation/SilanStore.ts";
import * as SilanService from "./SilanService.ts";

import {
  appendInput,
  createInput,
  environmentId,
  notesRpc,
  otherOwner,
  owner,
  registerOwner,
  silanLayer,
} from "./SilanService.testkit.ts";

it.effect(
  "persists results, receipts, stream sequence and the scope epoch across SQLite reopen",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "silan-reopen-" });
      const db = path.join(directory, "silan.sqlite");
      const fromDisk = () => silanLayer.pipe(Layer.provide(SqlitePersistence.layerFromPath(db)));

      assert.equal(SILAN_BUILD_MIGRATION_HEAD, 143);
      const at99 = silanLayer.pipe(
        Layer.provideMerge(
          Layer.effectDiscard(runMigrations({ silanToMigrationInclusive: 99 })).pipe(
            Layer.provideMerge(NodeSqliteClient.layer({ filename: db })),
          ),
        ),
      );
      const { created, oldAppend } = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const store = yield* SilanStore.SilanStore;
        const service = yield* SilanService.SilanService;
        yield* registerOwner();
        yield* registerOwner(otherOwner);
        assert.equal(yield* store.readScopeContextEpoch(owner), 0);
        const created = yield* service.createConversation(owner, createInput);
        assert.equal(yield* store.bumpScopeContextEpoch(owner), 1);
        assert.equal(yield* store.bumpScopeContextEpoch(otherOwner), 2);
        assert.ok(created.message);
        const { id, ownerScope, createdByPrincipalId, createdAt } = created.conversation;
        const oldAppend: SilanAppendUserMessageResult = {
          conversation: {
            ...created.conversation,
            revision: SilanRevision.make(2),
            messageCount: 2,
          },
          message: {
            ...created.message,
            id: SilanMessageId.make("legacy-append-message"),
            ordinal: 2,
            content: appendInput.content,
            clientMetadata: appendInput.clientMetadata,
          },
          receipt: {
            ...created.receipt,
            commandId: appendInput.commandId,
            operation: "appendUserMessage",
            revision: SilanRevision.make(2),
          },
        };
        // Migration 99's writer hashed [conversationId, expectedRevision, [content, metadataTuple]].
        const oldDigest = "48b091eec1eea1d47f65b1ab48d8e19e7f8e5888e5096d70f532d1cfbc5f5d54";
        yield* sql`UPDATE silan_conversations SET revision = 2, message_count = 2`;
        yield* sql`UPDATE silan_scope_states SET event_sequence = 2`;
        yield* sql`
          INSERT INTO silan_conversation_messages (
            environment_id, owner_scope, conversation_id, message_id, author_principal_id,
            kind, ordinal, sequence, content, client_metadata_json, lifecycle, revision, created_at, updated_at
          ) VALUES (
            ${environmentId}, ${ownerScope}, ${id}, ${oldAppend.message.id}, ${createdByPrincipalId}, 'user',
            2, 2, ${appendInput.content}, ${JSON.stringify(appendInput.clientMetadata)}, 'active',
            1, ${createdAt}, ${createdAt}
          )
        `;
        yield* sql`
          INSERT INTO silan_command_receipts (
            environment_id, principal_id, target_scope, command_id, operation, payload_digest, result_json
          ) VALUES (
            ${environmentId}, ${createdByPrincipalId}, ${ownerScope}, ${appendInput.commandId},
            'appendUserMessage', ${oldDigest}, ${JSON.stringify(oldAppend)}
          )
        `;
        return { created, oldAppend };
      }).pipe(Effect.provide(at99));

      assert.deepStrictEqual(recordedSilanMigrations(db)?.at(-1), {
        id: 99,
        name: "SilanFoundation",
      });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ silanToMigrationInclusive: 100 });
        yield* sql`UPDATE silan_conversations SET run_sequence = 7`;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: db })));
      const remembered = yield* Effect.gen(function* () {
        const store = yield* SilanStore.SilanStore;
        const service = yield* SilanService.SilanService;
        assert.equal(yield* store.readScopeContextEpoch(otherOwner), 2);
        assert.deepStrictEqual(yield* service.createConversation(otherOwner, createInput), created);
        const appended = yield* service.appendUserMessage(owner, appendInput);
        assert.deepStrictEqual(appended, oldAppend);
        assert.deepStrictEqual(yield* service.appendUserMessage(otherOwner, appendInput), appended);
        const detail = yield* service.getConversation(otherOwner, {
          conversationId: createInput.conversationId,
          includeRuns: true,
        });
        assert.equal(detail.sequence, 2);
        assert.equal(detail.runSequence, 7);
        assert.deepStrictEqual(detail.conversation, appended.conversation);
        assert.deepStrictEqual(
          detail.messages.map(({ content }) => content),
          [appendInput.content, createInput.initialMessage.content],
        );
        const resumedAfterRestart = yield* service
          .subscribe(otherOwner, { afterSequence: 0 })
          .pipe(Stream.take(1), Stream.runCollect);
        assert.deepStrictEqual(resumedAfterRestart[0], {
          type: "snapshot",
          environmentId,
          ownerScope: appended.conversation.ownerScope,
          sequence: 2,
          reset: true,
        });
        return yield* service.mutateMemoryEntry(owner, {
          commandId: CommandId.make("remember after upgrade"),
          change: {
            action: "record",
            scope: { kind: "conversation", conversationId: appended.conversation.id },
            kind: "commemorative",
            body: "The first conversation together",
          },
        });
      }).pipe(Effect.provide(fromDisk()));
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const memory = yield* UnifiedMemoryStore;
        const [entry] = (yield* service.listMemoryEntries(owner, {})).entries;
        assert.ok(entry?.conversationId);
        assert.equal(entry.id, remembered.entry!.id);
        const recalled = yield* memory.search(
          {
            environmentId: entry.environmentId,
            ownerScope: entry.ownerScope,
          },
          {
            query: "first conversation",
            actor: { kind: "silan", conversationId: entry.conversationId },
          },
        );
        assert.equal(recalled[0]?.id, remembered.entry!.id);
      }).pipe(Effect.provide(fromDisk()));
      assert.deepStrictEqual(recordedSilanMigrations(db)?.at(-1), {
        id: 143,
        name: "SilanConversationMessageFts",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
);

const isNoteMutation = Schema.is(SilanMutateNotesInput);
const decodeNoteMutation = Schema.decodeUnknownSync(SilanMutateNotesInput);
const encodeNotePage = Schema.encodeSync(SilanGetNoteResult);

it.effect("commits bounded note edits and history across database reopen", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "silan-notes-reopen-" });
    const db = path.join(directory, "silan.sqlite");
    const fromDisk = () => silanLayer.pipe(Layer.provideMerge(SqlitePersistence.layerFromPath(db)));
    const objectId = SilanWorkObjectId.make("field-notes");
    const secondId = SilanWorkObjectId.make("second-note");
    const block = (id: string, text: string, parent_id: string | null = null) =>
      ({
        action: "put",
        block: { id, kind: "text", parent_id, order: 1, content: [{ text }] },
      }) as const;
    const command = (id: string, ...mutations: SilanMutateNotesInput["mutations"]) => ({
      commandId: CommandId.make(id),
      mutations,
    });
    const target = (revision: number) => ({
      objectId,
      expectedRevision: SilanRevision.make(revision),
    });
    const create = command(
      "notes-create",
      {
        action: "create",
        objectId,
        title: "现场记录",
        fields: { icon: "🗒️", font: "serif" },
        blocks: [block("root", "original"), block("child", "child", "root")],
      },
      { action: "create", objectId: secondId, title: "Second" },
    );
    const clientWrite = command("notes-edit-client", {
      action: "edit",
      ...target(1),
      title: "Written by client",
    });
    const otherWrite = command("notes-edit-other", {
      action: "edit",
      ...target(1),
      title: "Written on the other device",
    });
    const largeText = "中文🌿".repeat(500) + "x".repeat(11_000);
    const editBlock = command("notes-edit-block", {
      action: "edit",
      ...target(2),
      fields: { font: null, full_width: true },
      blocks: [block("root", largeText), { action: "delete", blockId: "child" }],
    });

    const { created, edited, firstPage } = yield* Effect.gen(function* () {
      const client = yield* notesRpc(owner);
      const service = yield* SilanService.SilanService;
      yield* registerOwner();
      yield* registerOwner(otherOwner);
      const otherClient = yield* notesRpc(otherOwner);
      assert.isFalse(
        isNoteMutation(
          command("oversized", {
            action: "create",
            objectId,
            title: "",
            blocks: [block("too-large", "字".repeat(6_000))],
          }),
        ),
      );
      const created = yield* client.mutate(decodeNoteMutation(create));
      assert.deepEqual(yield* otherClient.mutate(create), created);
      const firstPage = yield* client.get({ objectId, limit: 1 });
      encodeNotePage(firstPage);
      assert.lengthOf(firstPage.blocks, 1);
      assert.include(firstPage.page.fields, { icon: "🗒️", font: "serif" });
      assert.ok(firstPage.nextCursor);
      const secondPage = yield* client.get({
        objectId,
        limit: 1,
        cursor: firstPage.nextCursor,
      });
      assert.lengthOf(secondPage.blocks, 1);
      assert.notEqual(secondPage.blocks[0]?.id, firstPage.blocks[0]?.id);
      assert.isNull(secondPage.nextCursor);

      const first = yield* client.list({ limit: 1 });
      assert.deepEqual(
        first.pages.map(({ id }) => id),
        [objectId],
      );
      assert.ok(first.nextCursor);
      const second = yield* client.list({
        limit: 1,
        after: first.nextCursor,
      });
      assert.deepEqual(
        second.pages.map(({ id }) => id),
        [secondId],
      );
      assert.isNull(second.nextCursor);

      const rolledBack = yield* client
        .mutate(
          command(
            "notes-rollback",
            {
              action: "edit",
              objectId: secondId,
              expectedRevision: SilanRevision.make(1),
              title: "do not commit",
            },
            { action: "edit", ...target(1), blocks: [block("root", "cycle", "child")] },
          ),
        )
        .pipe(Effect.flip);
      expect(rolledBack).toMatchObject({ _tag: "SilanNoteError", reason: "invalidChange" });
      assert.equal((yield* client.get({ objectId: secondId })).page.title, "Second");

      const outcomes = yield* Effect.all(
        [
          client.mutate(clientWrite).pipe(Effect.exit),
          otherClient.mutate(otherWrite).pipe(Effect.exit),
        ],
        { concurrency: 2 },
      );
      assert.lengthOf(outcomes.filter(Exit.isSuccess), 1);
      const [failure] = outcomes.filter(Exit.isFailure);
      expect(failure).toMatchObject({
        cause: {
          reasons: [
            {
              error: {
                _tag: "SilanRevisionConflictError",
                objectId,
                expectedRevision: 1,
                actualRevision: 2,
              },
            },
          ],
        },
      });
      const stalePage = yield* client
        .get({
          objectId,
          cursor: firstPage.nextCursor,
        })
        .pipe(Effect.flip);
      expect(stalePage).toMatchObject({ _tag: "SilanRevisionConflictError", actualRevision: 2 });

      const edited = yield* service.mutateNotes(otherOwner, editBlock, "silan");
      assert.equal(edited.changes[0]?.revision, 3);
      assert.equal(edited.receipt.commandId, editBlock.commandId);
      return { created, edited, firstPage };
    }).pipe(Effect.provide(fromDisk()));

    const deleted = yield* Effect.gen(function* () {
      const client = yield* notesRpc(owner);
      const service = yield* SilanService.SilanService;
      const reopened = yield* client.get({ objectId });
      encodeNotePage(reopened);
      assert.equal(reopened.page.revision, 3);
      assert.include(reopened.page.fields, { icon: "🗒️", full_width: true });
      assert.isUndefined(reopened.page.fields?.font);
      assert.deepEqual(
        reopened.page.participants.map(({ actor }) => actor),
        ["client", "silan"],
      );
      assert.deepEqual(reopened.blocks[0]?.data?.content, [{ text: largeText }]);
      assert.deepStrictEqual(yield* service.mutateNotes(owner, editBlock, "silan"), edited);
      expect(yield* client.mutate(editBlock).pipe(Effect.flip)).toMatchObject({
        _tag: "SilanCommandConflictError",
      });

      const delta = yield* client.get({
        objectId,
        sinceRevision: firstPage.page.revision,
      });
      assert.deepEqual(
        delta.blocks.map(({ id, data }) => [id, data === null]),
        [
          ["child", true],
          ["root", false],
        ],
      );
      const history = yield* client.history({ objectId, limit: 1 });
      expect(history.entries).toMatchObject([
        {
          revision: 3,
          author: { principalId: "local-owner", actor: "silan" },
          removedBlockIds: ["child"],
        },
      ]);
      assert.ok(history.nextCursor);
      const older = yield* client.history({
        objectId,
        limit: 1,
        before: history.nextCursor,
      });
      assert.equal(older.entries[0]?.revision, 2);
      const head = yield* client.version({
        objectId,
        revision: reopened.page.revision,
        limit: 1,
      });
      assert.lengthOf(head.parts, 1);
      assert.equal(head.nextCursor, 0);
      const tail = yield* client.version({
        objectId,
        revision: reopened.page.revision,
        afterPart: head.nextCursor ?? 0,
      });
      const version = versionOfParts(
        [...head.parts, ...tail.parts].map((part) => [String(part.part), part]),
      );
      assert.deepEqual(version?.snapshot.block_tree.by_id.root?.content, [{ text: largeText }]);

      const lock = (id: string, revision: number, readOnly: boolean) =>
        client.mutate(command(id, { action: "setReadOnly", ...target(revision), readOnly }));
      yield* lock("notes-lock", 3, true);
      const blocked = yield* client
        .mutate(
          command("notes-blocked", {
            action: "edit",
            ...target(4),
            title: "read only",
          }),
        )
        .pipe(Effect.flip);
      expect(blocked).toMatchObject({ _tag: "SilanNoteError", reason: "readOnly" });
      yield* lock("notes-unlock", 4, false);

      const lifecycle = (
        action: Extract<
          SilanNoteMutation["action"],
          "archive" | "trash" | "restore" | "permanentlyDelete"
        >,
        revision: number,
      ) => client.mutate(command(`notes-${action}`, { action, ...target(revision) }));
      yield* lifecycle("archive", 5);
      assert.lengthOf((yield* client.list({ lifecycle: "archived" })).pages, 1);
      yield* lifecycle("trash", 6);
      assert.equal((yield* client.get({ objectId })).page.lifecycle, "trashed");
      yield* lifecycle("restore", 7);
      assert.equal((yield* client.get({ objectId })).page.lifecycle, "active");
      return yield* lifecycle("permanentlyDelete", 8);
    }).pipe(Effect.provide(fromDisk()));

    yield* Effect.gen(function* () {
      const client = yield* notesRpc(owner);
      const sql = yield* SqlClient.SqlClient;
      assert.deepStrictEqual(
        yield* client.mutate(
          command("notes-permanentlyDelete", {
            action: "permanentlyDelete",
            ...target(8),
          }),
        ),
        deleted,
      );
      const store = yield* SilanStore.SilanStore;
      assert.equal(yield* store.readScopeContextEpoch(owner), 1);
      expect(yield* client.get({ objectId }).pipe(Effect.flip)).toMatchObject({
        _tag: "SilanNoteError",
        reason: "notFound",
        deletedRevision: 9,
      });
      const [remaining] = yield* sql`
        SELECT
          (SELECT count(*) FROM silan_note_pages WHERE object_id = ${objectId}) AS pages,
          (SELECT count(*) FROM silan_note_blocks WHERE object_id = ${objectId}) AS blocks,
          (SELECT count(*) FROM silan_note_history WHERE object_id = ${objectId}) AS history,
          (SELECT count(*) FROM silan_note_history_parts WHERE object_id = ${objectId}) AS parts
      `;
      assert.deepEqual(remaining, { pages: 0, blocks: 0, history: 0, parts: 0 });
      assert.deepStrictEqual(yield* client.mutate(create), created);
    }).pipe(Effect.provide(fromDisk()));
  }).pipe(Effect.provide(NodeServices.layer)),
);
