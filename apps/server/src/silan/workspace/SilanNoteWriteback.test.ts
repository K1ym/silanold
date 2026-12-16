import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, expect, it } from "@effect/vitest";
import { CommandId, EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import {
  SilanNoteBlockId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import type { SilanOwner } from "../foundation/SilanStore.ts";
import * as Silan from "../layer.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import { SilanNotes } from "./SilanNotes.ts";

const environmentId = EnvironmentId.make("silan-note-writeback-test");
const owner: SilanOwner = {
  environmentId,
  principalId: SilanPrincipalId.make("writeback-owner"),
  ownerScope: SilanScopeId.make("writeback-scope"),
};
const authorize = Effect.succeed(owner);
const objectId = SilanWorkObjectId.make("writeback-page");

const driver = Silan.layerServices.pipe(
  Layer.provide(
    Layer.succeed(SilanModelDriver, {
      binding: Effect.succeed({
        selection: { instanceId: ProviderInstanceId.make("writeback-test"), model: "test-model" },
        stream: () => Stream.empty,
      }),
    }),
  ),
  Layer.provide(
    Layer.merge(
      Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(environmentId),
      }),
      NodeCrypto.layer,
    ),
  ),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

const textBlock = (id: string, order: number, text: string) => ({
  action: "put" as const,
  block: {
    id: SilanNoteBlockId.make(id),
    parent_id: null,
    order,
    kind: "text" as const,
    content: [{ text }],
  },
});

// SILAN-023: the chat "write to this note" path is one `edit` mutation with
// `expectedRevision` (ws `silanApplyNoteRewrite`). This drives that exact
// shape end to end: in-place replace, replay, stale write, then append.
it.effect("writes a reply back into a note without duplicate blocks or stale overwrites", () =>
  Effect.gen(function* () {
    const notes = yield* SilanNotes;
    const sql = yield* SqlClient.SqlClient;
    const liveBlocks = sql<{ readonly blockId: string; readonly blockJson: string }>`
      SELECT block_id AS blockId, block_json AS blockJson FROM silan_note_blocks
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND object_id = ${objectId} AND block_json IS NOT NULL
      ORDER BY block_id ASC
    `;
    const ftsBlocks = sql<{ readonly blockId: string }>`
      SELECT block_id AS blockId FROM silan_note_block_fts
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND object_id = ${objectId}
      ORDER BY block_id ASC
    `.pipe(Effect.map((rows) => rows.map((row) => row.blockId)));
    const writeback = (
      commandId: string,
      expectedRevision: number,
      blocks: ReadonlyArray<
        ReturnType<typeof textBlock> | { action: "delete"; blockId: SilanNoteBlockId }
      >,
    ) =>
      notes.mutate(
        authorize,
        {
          commandId: CommandId.make(commandId),
          mutations: [
            {
              action: "edit",
              objectId,
              expectedRevision: SilanRevision.make(expectedRevision),
              blocks,
            },
          ],
        },
        "silan",
      );

    yield* notes.mutate(
      authorize,
      {
        commandId: CommandId.make("writeback-create"),
        mutations: [
          {
            action: "create",
            objectId,
            title: "周会纪要",
            blocks: [textBlock("b-summary", 1, "旧的摘要草稿"), textBlock("b-keep", 2, "保留段落")],
          },
        ],
      },
      "client",
    );

    // 1. In-place replace: the anchored block is deleted, the reply takes its seat.
    const replaced = yield* writeback("writeback-replace", 1, [
      { action: "delete", blockId: SilanNoteBlockId.make("b-summary") },
      textBlock("b-reply-1", 0.5, "新的摘要第一段"),
      textBlock("b-reply-2", 0.75, "新的摘要第二段"),
    ]);
    assert.isFalse(replaced.replayed);
    assert.equal(replaced.result.changes[0]?.revision, 2);
    const afterReplace = yield* liveBlocks;
    assert.deepEqual(
      afterReplace.map((row) => row.blockId),
      ["b-keep", "b-reply-1", "b-reply-2"],
    );
    assert.deepEqual(yield* ftsBlocks, ["b-keep", "b-reply-1", "b-reply-2"]);
    assert.equal((yield* notes.findPages(authorize, { query: "旧的" })).pages.length, 0);
    assert.equal(
      (yield* notes.findPages(authorize, { query: "第二段" })).pages[0]?.match?.blockId,
      "b-reply-2",
    );

    // 2. A retried click replays the same command: no second write, no duplicate blocks.
    const replayed = yield* writeback("writeback-replace", 1, [
      { action: "delete", blockId: SilanNoteBlockId.make("b-summary") },
      textBlock("b-reply-1", 0.5, "新的摘要第一段"),
      textBlock("b-reply-2", 0.75, "新的摘要第二段"),
    ]);
    assert.isTrue(replayed.replayed);
    assert.equal(replayed.result.changes[0]?.revision, 2);
    assert.deepEqual(yield* liveBlocks, afterReplace);

    // 3. A write computed against the old revision is refused and changes nothing.
    const stale = yield* Effect.exit(
      writeback("writeback-stale", 1, [textBlock("b-stale", 3, "过期的写回")]),
    );
    assert.isTrue(Exit.isFailure(stale));
    expect(stale).toMatchObject({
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
    assert.deepEqual(yield* liveBlocks, afterReplace);
    assert.deepEqual(yield* ftsBlocks, ["b-keep", "b-reply-1", "b-reply-2"]);

    // 4. Appending at the current revision adds exactly the new block.
    const appended = yield* writeback("writeback-append", 2, [
      textBlock("b-reply-3", 3, "追加的结论"),
    ]);
    assert.equal(appended.result.changes[0]?.revision, 3);
    assert.deepEqual(
      (yield* liveBlocks).map((row) => row.blockId),
      ["b-keep", "b-reply-1", "b-reply-2", "b-reply-3"],
    );
    assert.deepEqual(yield* ftsBlocks, ["b-keep", "b-reply-1", "b-reply-2", "b-reply-3"]);
    assert.match(
      (yield* liveBlocks).find((row) => row.blockId === "b-reply-1")?.blockJson ?? "",
      /新的摘要第一段/,
    );
  }).pipe(Effect.provide(driver)),
);
