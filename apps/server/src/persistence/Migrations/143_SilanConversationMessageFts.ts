import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Full-text index over active Silan conversation messages using FTS5 trigram
 * tokenization so both Latin words and CJK substrings (3+ chars) match without
 * scanning, backed by triggers on insert/update/delete. Shorter CJK queries
 * fall back to indexed-scope substring matching at query time.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE VIRTUAL TABLE silan_conversation_message_fts USING fts5(
      content,
      environment_id UNINDEXED,
      owner_scope UNINDEXED,
      conversation_id UNINDEXED,
      message_id UNINDEXED,
      tokenize = 'trigram'
    )
  `.pipe(
    Effect.catchIf(
      (cause) =>
        Predicate.hasProperty(cause.reason.cause, "errcode") && cause.reason.cause.errcode === 1,
      () =>
        sql`
          CREATE VIRTUAL TABLE silan_conversation_message_fts USING fts5(
            content,
            environment_id UNINDEXED,
            owner_scope UNINDEXED,
            conversation_id UNINDEXED,
            message_id UNINDEXED,
            tokenize = 'unicode61 tokenchars ''_-./:#@'''
          )
        `,
    ),
  );

  yield* sql`
    INSERT INTO silan_conversation_message_fts(silan_conversation_message_fts, rank)
    VALUES ('secure-delete', 1)
  `;

  yield* sql`
    INSERT INTO silan_conversation_message_fts (
      rowid,
      content,
      environment_id,
      owner_scope,
      conversation_id,
      message_id
    )
    SELECT
      m.rowid,
      m.content,
      m.environment_id,
      m.owner_scope,
      m.conversation_id,
      m.message_id
    FROM silan_conversation_messages m
    WHERE m.lifecycle = 'active'
      AND length(trim(m.content)) > 0
  `;

  yield* sql`
    CREATE TRIGGER silan_conversation_messages_fts_ai
    AFTER INSERT ON silan_conversation_messages
    WHEN NEW.lifecycle = 'active' AND length(trim(NEW.content)) > 0
    BEGIN
      INSERT INTO silan_conversation_message_fts (
        rowid, content, environment_id, owner_scope, conversation_id, message_id
      ) VALUES (
        NEW.rowid,
        NEW.content,
        NEW.environment_id,
        NEW.owner_scope,
        NEW.conversation_id,
        NEW.message_id
      );
    END
  `;

  yield* sql`
    CREATE TRIGGER silan_conversation_messages_fts_au
    AFTER UPDATE OF content, lifecycle ON silan_conversation_messages
    BEGIN
      DELETE FROM silan_conversation_message_fts WHERE rowid = OLD.rowid;
      INSERT INTO silan_conversation_message_fts (
        rowid, content, environment_id, owner_scope, conversation_id, message_id
      )
      SELECT
        NEW.rowid,
        NEW.content,
        NEW.environment_id,
        NEW.owner_scope,
        NEW.conversation_id,
        NEW.message_id
      WHERE NEW.lifecycle = 'active' AND length(trim(NEW.content)) > 0;
    END
  `;

  yield* sql`
    CREATE TRIGGER silan_conversation_messages_fts_ad
    AFTER DELETE ON silan_conversation_messages
    BEGIN
      DELETE FROM silan_conversation_message_fts WHERE rowid = OLD.rowid;
    END
  `;
});
