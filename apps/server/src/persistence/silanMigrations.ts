import * as Migrator from "effect/sql/Migrator";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { DATABASE_MIGRATION_PROGRESS_MESSAGE } from "@t3tools/shared/databaseMigrationLog";

import Migration0099 from "./Migrations/099_SilanFoundation.ts";
import Migration0100 from "./Migrations/100_SilanRuns.ts";
import Migration0101 from "./Migrations/101_SilanRunSequences.ts";
import Migration0102 from "./Migrations/102_SilanExperiencesAndUnderstanding.ts";
import Migration0103 from "./Migrations/103_SilanMemory.ts";
import Migration0104 from "./Migrations/104_SilanMatters.ts";
import Migration0105 from "./Migrations/105_SilanRunActivity.ts";
import Migration0106 from "./Migrations/106_SilanNotesWorkspace.ts";
import Migration0107 from "./Migrations/107_SilanRunTruncation.ts";
import Migration0108 from "./Migrations/108_SilanLiveText.ts";
import Migration0109 from "./Migrations/109_SilanRunModelBinding.ts";
import Migration0110 from "./Migrations/110_SilanInferencePolicy.ts";
import Migration0111 from "./Migrations/111_SilanWork.ts";
import Migration0112 from "./Migrations/112_SilanDelegation.ts";
import Migration0113 from "./Migrations/113_SilanWorkVerification.ts";
import Migration0114 from "./Migrations/114_SilanRunBudgetLimit.ts";
import Migration0115 from "./Migrations/115_SilanSteering.ts";
import Migration0116 from "./Migrations/116_SilanRecovery.ts";
import Migration0117 from "./Migrations/117_SilanExtensions.ts";
import Migration0118 from "./Migrations/118_SilanBots.ts";
import Migration0119 from "./Migrations/119_SilanSpaces.ts";
import Migration0120 from "./Migrations/120_SilanSpaceBots.ts";
import Migration0121 from "./Migrations/121_SilanMessageAttachments.ts";
import Migration0122 from "./Migrations/122_SilanHerMemoryAndUnderstanding.ts";
import Migration0123 from "./Migrations/123_SilanConversationQueue.ts";
import Migration0124 from "./Migrations/124_SilanBotRunnerOverrides.ts";
import Migration0125 from "./Migrations/125_SilanUnifiedMemory.ts";
import Migration0126 from "./Migrations/126_SilanNoteFiles.ts";
import Migration0127 from "./Migrations/127_SilanMemoryGrantsAndAudit.ts";
import Migration0128 from "./Migrations/128_SilanSpaceMountPathsAndConversations.ts";
import Migration0129 from "./Migrations/129_SilanCredentials.ts";
import Migration0130 from "./Migrations/130_SilanMemoryConsolidation.ts";
import Migration0131 from "./Migrations/131_SilanDropLegacyMemoryTables.ts";
import Migration0132 from "./Migrations/132_SilanMemoryTemporal.ts";
import Migration0133 from "./Migrations/133_SilanMigrateMattersToTemporalMemory.ts";
import Migration0134 from "./Migrations/134_SilanMemoryTransitions.ts";
import Migration0135 from "./Migrations/135_SilanNotesFullText.ts";
import Migration0136 from "./Migrations/136_SilanMemorySourceBlockId.ts";
import Migration0137 from "./Migrations/137_SilanNoteBacklinks.ts";
import Migration0138 from "./Migrations/138_SilanLightBotsAndConversationActors.ts";
import Migration0139 from "./Migrations/139_SilanCredentialRequestPersistence.ts";
import Migration0140 from "./Migrations/140_SilanCoordinatorEvents.ts";
import Migration0141 from "./Migrations/141_SilanMemoryProvenanceTiers.ts";
import Migration0142 from "./Migrations/142_SilanFileSnapshots.ts";
import Migration0143 from "./Migrations/143_SilanConversationMessageFts.ts";

export const SILAN_MIGRATIONS_TABLE = "silan_migrations";

// Silan migrations live on their own high-watermark track: upstream T3 keeps assigning the same ids
// (its 099_BackgroundRecoveryIndexes already collides with 099_SilanFoundation), so sharing
// effect_sql_migrations would let either track's watermark permanently skip the other's work.
const silanMigrationEntries = [
  [99, "SilanFoundation", Migration0099],
  [100, "SilanRuns", Migration0100],
  [101, "SilanRunSequences", Migration0101],
  [102, "SilanExperiencesAndUnderstanding", Migration0102],
  [103, "SilanMemory", Migration0103],
  [104, "SilanMatters", Migration0104],
  [105, "SilanRunActivity", Migration0105],
  [106, "SilanNotesWorkspace", Migration0106],
  [107, "SilanRunTruncation", Migration0107],
  [108, "SilanLiveText", Migration0108],
  [109, "SilanRunModelBinding", Migration0109],
  [110, "SilanInferencePolicy", Migration0110],
  [111, "SilanWork", Migration0111],
  [112, "SilanDelegation", Migration0112],
  [113, "SilanWorkVerification", Migration0113],
  [114, "SilanRunBudgetLimit", Migration0114],
  [115, "SilanSteering", Migration0115],
  [116, "SilanRecovery", Migration0116],
  [117, "SilanExtensions", Migration0117],
  [118, "SilanBots", Migration0118],
  [119, "SilanSpaces", Migration0119],
  [120, "SilanSpaceBots", Migration0120],
  [121, "SilanMessageAttachments", Migration0121],
  [122, "SilanHerMemoryAndUnderstanding", Migration0122],
  [123, "SilanConversationQueue", Migration0123],
  [124, "SilanBotRunnerOverrides", Migration0124],
  [125, "SilanUnifiedMemory", Migration0125],
  [126, "SilanNoteFiles", Migration0126],
  [127, "SilanMemoryGrantsAndAudit", Migration0127],
  [128, "SilanSpaceMountPathsAndConversations", Migration0128],
  [129, "SilanCredentials", Migration0129],
  [130, "SilanMemoryConsolidation", Migration0130],
  [131, "SilanDropLegacyMemoryTables", Migration0131],
  [132, "SilanMemoryTemporal", Migration0132],
  [133, "SilanMigrateMattersToTemporalMemory", Migration0133],
  [134, "SilanMemoryTransitions", Migration0134],
  [135, "SilanNotesFullText", Migration0135],
  [136, "SilanMemorySourceBlockId", Migration0136],
  [137, "SilanNoteBacklinks", Migration0137],
  [138, "SilanLightBotsAndConversationActors", Migration0138],
  [139, "SilanCredentialRequestPersistence", Migration0139],
  [140, "SilanCoordinatorEvents", Migration0140],
  [141, "SilanMemoryProvenanceTiers", Migration0141],
  [142, "SilanFileSnapshots", Migration0142],
  [143, "SilanConversationMessageFts", Migration0143],
] as const;

export const silanMigrationManifest = silanMigrationEntries.map(
  ([id, name]) => [id, name] as const,
);

// Every recorded Silan migration name starts with "Silan"; no other name is Silan-owned.
export const isSilanMigrationName = (name: string): boolean => name.startsWith("Silan");

const latestSilanMigrationId = Math.max(...silanMigrationEntries.map(([id]) => id));

const makeSilanMigrationLoader = (throughId?: number) =>
  Migrator.fromRecord(
    Object.fromEntries(
      silanMigrationEntries
        .filter(([id]) => throughId === undefined || id <= throughId)
        .map(([id, name, migration]) => [`${id}_${name}`, migration]),
    ),
  );

export function skippedSilanMigrations(
  recorded: ReadonlyArray<{ readonly id: number; readonly name: string }>,
  throughId?: number,
): string[] {
  const latestRecordedId = Math.max(0, ...recorded.map((row) => row.id));
  const recordedNames = new Map(recorded.map((row) => [row.id, row.name]));
  return silanMigrationManifest.flatMap(([id, name]) => {
    if (id > latestRecordedId || (throughId !== undefined && id > throughId)) return [];
    const recordedName = recordedNames.get(id);
    return recordedName === name ? [] : [`${id}_${name} (recorded: ${recordedName ?? "nothing"})`];
  });
}

// The Silan migrator skips ids up to its ledger's highest; reject rows that would hide skipped work.
const assertSilanMigrationsCanRun = Effect.fn("assertSilanMigrationsCanRun")(function* (
  throughId?: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${SILAN_MIGRATIONS_TABLE}
  `;
  if (tables.length === 0) return;
  const recorded = yield* sql<{
    readonly migration_id: number;
    readonly name: string;
  }>`SELECT migration_id, name FROM ${sql(SILAN_MIGRATIONS_TABLE)}`;
  const skipped = skippedSilanMigrations(
    recorded.map((row) => ({ id: row.migration_id, name: row.name })),
    throughId,
  );
  if (skipped.length === 0) return;
  return yield* new Migrator.MigrationError({
    kind: "BadState",
    message: `This database's Silan migration history would skip required schema migrations: ${skipped.join(", ")}. The migrator skips every id up to the highest recorded id, regardless of name. It was probably written by a different build. Start the build that wrote it, or report this migration history so an upgrade path can be added.`,
  });
});

export const hasPendingSilanMigrations = Effect.fn("hasPendingSilanMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${SILAN_MIGRATIONS_TABLE}
  `;
  if (tables.length === 0) return true;
  const rows = yield* sql<{ readonly latestId: number | null }>`
    SELECT MAX(migration_id) AS latestId FROM ${sql(SILAN_MIGRATIONS_TABLE)}
  `;
  return (rows[0]?.latestId ?? 0) < latestSilanMigrationId;
});

const run = Migrator.make({});

export const runSilanMigrations = Effect.fn("runSilanMigrations")(function* ({
  toMigrationInclusive,
}: {
  readonly toMigrationInclusive?: number | undefined;
} = {}) {
  yield* assertSilanMigrationsCanRun(toMigrationInclusive);
  const sql = yield* SqlClient.SqlClient;
  const ledger = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${SILAN_MIGRATIONS_TABLE}
  `;
  const [latest] =
    ledger.length === 0
      ? []
      : yield* sql<{
          readonly id: number | null;
        }>`SELECT MAX(migration_id) AS id FROM ${sql(SILAN_MIGRATIONS_TABLE)}`;
  const latestRecordedId = latest?.id ?? 0;
  const pending = silanMigrationEntries.filter(
    ([id]) =>
      id > latestRecordedId && (toMigrationInclusive === undefined || id <= toMigrationInclusive),
  );
  // One transaction per migration, like the T3 track: a restart resumes after the last finished one.
  const executedMigrations: Array<readonly [id: number, name: string]> = [];
  for (const [index, [id, name]] of pending.entries()) {
    if (latestRecordedId > 0) {
      yield* Effect.log(DATABASE_MIGRATION_PROGRESS_MESSAGE).pipe(
        Effect.annotateLogs({
          migration: `${id}_${name}`,
          progress: `${index + 1} of ${pending.length}`,
        }),
      );
    }
    executedMigrations.push(
      ...(yield* run({ loader: makeSilanMigrationLoader(id), table: SILAN_MIGRATIONS_TABLE })),
    );
  }

  const recordedTable = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${SILAN_MIGRATIONS_TABLE}
  `;
  if (recordedTable.length > 0) {
    const recorded = yield* sql<{
      readonly migration_id: number;
      readonly name: string;
    }>`SELECT migration_id, name FROM ${sql(SILAN_MIGRATIONS_TABLE)}`;
    const manifestNames = new Map<number, string>(
      silanMigrationEntries.map(([id, name]) => [id, name]),
    );
    const divergent = recorded.flatMap((row) => {
      const expected = manifestNames.get(row.migration_id);
      if (expected === undefined) {
        return [`${row.migration_id}:${row.name} (unknown to this build)`];
      }
      return expected === row.name
        ? []
        : [`${row.migration_id}:${row.name} (this build: ${expected})`];
    });
    if (divergent.length > 0) {
      yield* Effect.logWarning(
        "Database Silan migration history diverges from this build; recorded migration ids are skipped, not reconciled by name.",
      ).pipe(Effect.annotateLogs({ divergent }));
    }
  }
  return executedMigrations;
});
