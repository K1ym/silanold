import {
  SilanCredentialEnvVarName,
  type SilanAbsorbAndScrubMessageInput,
  type SilanAbsorbAndScrubMessageResult,
  type SilanCreateCredentialInput,
  type SilanCreateCredentialResult,
  type SilanCredentialError,
} from "@t3tools/contracts/silan/credentials";
import { detectHighConfidenceSecrets } from "@t3tools/shared/secretDetector";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { CredentialRedaction } from "../../ports/HostPort.ts";
import { silanFtsTerms } from "../SilanFtsTerms.ts";
import type { SilanOwner } from "../SilanStore.ts";
import { fail, type CredentialDependencies } from "./shared.ts";

const FTS_SCRUBBED_TERM = "scrubbed";
const MIN_FTS_TERM_LENGTH = 12;
const decodeEnvVarName = Schema.decodeUnknownOption(SilanCredentialEnvVarName);

interface ScrubReplacement {
  readonly needle: string;
  readonly label: string;
}

/**
 * Every spelling to erase for one secret. FTS5 rows hold lowercased word-segmented terms, so
 * the joined term run and each long (high-entropy) term are needles too.
 */
function buildScrubReplacements(
  secrets: ReadonlyArray<{ readonly value: string; readonly label: string }>,
): ReadonlyArray<ScrubReplacement> {
  const byNeedle = new Map<string, string>();
  for (const { value, label } of secrets) {
    for (const needle of CredentialRedaction.secretValueVariants(value)) {
      if (!byNeedle.has(needle)) byNeedle.set(needle, label);
    }
    const terms = silanFtsTerms(value);
    const joined = terms.join(" ");
    if (joined.length >= MIN_FTS_TERM_LENGTH && !byNeedle.has(joined)) {
      byNeedle.set(joined, FTS_SCRUBBED_TERM);
    }
    for (const term of terms) {
      if (term.length >= MIN_FTS_TERM_LENGTH && !byNeedle.has(term)) {
        byNeedle.set(term, FTS_SCRUBBED_TERM);
      }
    }
  }
  return [...byNeedle.entries()]
    .map(([needle, label]) => ({ needle, label }))
    .toSorted((left, right) => right.needle.length - left.needle.length);
}

interface ColumnRow {
  readonly tableName: string;
  readonly ddl: string | null;
  readonly columnName: string;
  readonly columnType: string | null;
  readonly pk: number;
}

const quoteIdent = (name: string) => `"${name.replaceAll('"', '""')}"`;
const isTextColumn = (type: string | null) => {
  const upper = (type ?? "").toUpperCase();
  return upper === "" || upper.includes("TEXT") || upper.includes("CHAR") || upper.includes("CLOB");
};

/**
 * Lists every text column in every `silan_*` table, FTS5 virtual tables included. FTS5 shadow
 * tables are skipped: rewriting the virtual table keeps its index (and secure-delete) in step.
 */
const listScrubTargets = Effect.fnUntraced(function* (sql: SqlClient.SqlClient) {
  const rows = yield* sql<ColumnRow>`
    SELECT m.name AS tableName, m.sql AS ddl, p.name AS columnName, p.type AS columnType, p.pk AS pk
    FROM sqlite_master m JOIN pragma_table_info(m.name) p
    WHERE m.type = 'table' AND m.name LIKE 'silan\\_%' ESCAPE '\\'
    ORDER BY m.name, p.cid
  `;
  const virtualTables = new Set(
    rows
      .filter((row) => /^\s*CREATE\s+VIRTUAL\s+TABLE/iu.test(row.ddl ?? ""))
      .map((row) => row.tableName),
  );
  const isShadow = (table: string) =>
    [...virtualTables].some((virtual) => table.startsWith(`${virtual}_`));
  const targets = new Map<string, Array<string>>();
  for (const row of rows) {
    if (row.pk !== 0 || !isTextColumn(row.columnType) || isShadow(row.tableName)) continue;
    const columns = targets.get(row.tableName);
    if (columns) columns.push(row.columnName);
    else targets.set(row.tableName, [row.columnName]);
  }
  return targets;
});

/** Rewrites every matching row in one statement per table; the caller owns the transaction. */
const scrubAllTables = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  replacements: ReadonlyArray<ScrubReplacement>,
) {
  if (replacements.length === 0) return 0;
  const targets = yield* listScrubTargets(sql);
  let changed = 0;
  for (const [table, columns] of targets) {
    const params: Array<string> = [];
    const sets = columns.map((column) => {
      const ident = quoteIdent(column);
      let expression = ident;
      for (const { needle, label } of replacements) {
        expression = `REPLACE(${expression}, ?, ?)`;
        params.push(needle, label);
      }
      return `${ident} = CASE WHEN typeof(${ident}) = 'text' THEN ${expression} ELSE ${ident} END`;
    });
    const matches = columns.flatMap((column) =>
      replacements.map(({ needle }) => {
        params.push(needle);
        return `instr(${quoteIdent(column)}, ?) > 0`;
      }),
    );
    yield* sql.unsafe(
      `UPDATE ${quoteIdent(table)} SET ${sets.join(", ")} WHERE ${matches.join(" OR ")}`,
      params,
    );
    const [count] = yield* sql<{ readonly n: number }>`SELECT changes() AS n`;
    changed += count?.n ?? 0;
  }
  return changed;
});

export function makeCredentialScrub(
  deps: Pick<CredentialDependencies, "sql" | "gate">,
  internals: {
    readonly createUnlocked: (
      owner: SilanOwner,
      input: SilanCreateCredentialInput,
    ) => Effect.Effect<SilanCreateCredentialResult, SilanCredentialError>;
  },
) {
  const { sql, gate } = deps;

  const absorbAndScrubMessage = Effect.fn("SilanCredentials.absorbAndScrubMessage")(function* (
    owner: SilanOwner,
    input: SilanAbsorbAndScrubMessageInput,
  ): Effect.fn.Return<SilanAbsorbAndScrubMessageResult, SilanCredentialError> {
    const [message] = yield* sql<{ readonly content: string }>`
      SELECT content FROM silan_conversation_messages
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND conversation_id = ${input.conversationId}
        AND message_id = ${input.messageId}
      LIMIT 1
    `.pipe(Effect.orDie);
    if (!message) return yield* fail("messageNotFound");

    const matches = detectHighConfidenceSecrets(message.content);
    const primary = matches[0];
    if (!primary) return { detectedCount: 0, scrubbedRowCount: 0 };

    let credential: SilanCreateCredentialResult["credential"] | undefined;
    if (input.saveToVault !== undefined) {
      const save = input.saveToVault;
      const suggestedEnvVar = Option.getOrNull(decodeEnvVarName(primary.suggestedEnvVar));
      credential = (yield* internals.createUnlocked(owner, {
        name: save.name,
        ...(save.slug === undefined ? {} : { slug: save.slug }),
        spaceId: save.spaceId ?? null,
        serviceKind: save.serviceKind ?? primary.serviceKind,
        envVarName: save.envVarName === undefined ? suggestedEnvVar : save.envVarName,
        source: { kind: "local", value: message.content.slice(primary.start, primary.end) },
      })).credential;
    }

    const replacements = buildScrubReplacements(
      matches.map((match, index) => ({
        value: message.content.slice(match.start, match.end),
        label:
          index === 0 && credential !== undefined
            ? `[cred:${credential.slug}]`
            : `[SCRUBBED:${match.previewHint}]`,
      })),
    );
    const scrubbedRowCount = yield* sql
      .withTransaction(scrubAllTables(sql, replacements))
      .pipe(Effect.mapError(() => fail("storageFailed")));

    return {
      detectedCount: matches.length,
      scrubbedRowCount,
      ...(credential === undefined ? {} : { credential }),
    };
  }, gate.withPermit);

  return { absorbAndScrubMessage };
}
