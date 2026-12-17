import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import { silanMigrationManifest } from "./silanMigrations.ts";
import { migrationManifest, runMigrations } from "./Migrations.ts";
import PullRequestFilesViewed from "./Migrations/053_PullRequestFilesViewed.ts";
import RemoveRedundantProjectionIndexes from "./Migrations/056_RemoveRedundantProjectionIndexes.ts";
import OrchestrationV2 from "./Migrations/055_OrchestrationV2.ts";

// Preview databases predate the Silan track, so its ledger stays out of these seeds.
const noSilanTrack = { silanToMigrationInclusive: 0 } as const;

const seedPreview = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations({ toMigrationInclusive: 52, ...noSilanTrack });
  yield* Migrator.make({})({
    loader: Migrator.fromRecord({ "53_OrchestrationV2": OrchestrationV2 }),
  });
  yield* sql`
    INSERT INTO orchestration_v2_legacy_imports
      (thread_id, source_updated_at, shell_imported_at, transcript_imported_at, imported_message_count)
    VALUES ('preview-thread', '2026-09-15', '2026-09-15', '2026-09-16', 42)
  `;
  yield* sql`
    UPDATE effect_sql_migrations SET created_at = '2026-09-15 00:00:00' WHERE migration_id = 53
  `;
});

describe("V2 preview upgrade", () => {
  it.effect("upgrades a published preview without replaying V2 or losing import progress", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedPreview;
      const imports = yield* sql`SELECT * FROM orchestration_v2_legacy_imports`;
      assert.deepStrictEqual(yield* runMigrations(), [
        [53, "PullRequestFilesViewed"],
        [54, "ProjectionThreadsAutoSettleDisabledAt"],
        [56, "RemoveRedundantProjectionIndexes"],
        [57, "ScheduledTaskWebhooks"],
        [58, "WebhookRelayDeliveries"],
        [59, "McpAppModelContext"],
        [60, "ThreadSnapshotWindowIndexes"],
        [61, "PullRequestReviewGuides"],
        [62, "ThreadFailureLookupIndex"],
        [63, "DropUnusedV1Projections"],
        [64, "CanonicalizeThreadPullRequestLinks"],
        [65, "CodexUsageNativeTurnIndex"],
        [66, "RepairClientSettlementTimestamps"],
        [67, "WebhookDedupe"],
        [68, "ShellStopRequestIndex"],
        [69, "ThreadMessageSearch"],
        [70, "PeerLinks"],
        [71, "PeerLinkFence"],
        [72, "WaitingLinkRequestIndex"],
        [73, "ActiveTurnItemIndexes"],
        [74, "ExcludeAttachmentPlaceholdersFromSearch"],
        [75, "SubagentDeliveryState"],
        [76, "ProjectionProjectsPinArchive"],
        [77, "RepairBooleanSettledOverride"],
        [78, "DropOrchestrationEventCorrelationIndex"],
        [79, "DelegatedRecoveryIndexes"],
        [80, "ScheduledTaskThreadMode"],
        [81, "ProjectionMessageSearchText"],
        [82, "TurnItemConversationIndex"],
        [83, "CommandReadIndexes"],
        [84, "LastExecutedRunIndex"],
        [85, "TurnItemCounts"],
        [86, "QueuedTurnInputIndex"],
        [87, "ProjectionProjectsCustomTitle"],
        [88, "TurnItemTypeStatusIndex"],
        [89, "ShellThreadReadIndexes"],
        [90, "AuthConnectDevices"],
        [91, "AuthConnectDeniedRequests"],
        [92, "QueuedTurnInputIndexJsonValid"],
        [93, "ProviderTurnAttemptIndex"],
        [94, "TurnItemMessageOrdinalIndex"],
        [95, "TurnItemInlineWorkOutput"],
        [96, "RepairStaleTitleRegeneration"],
        [97, "IssueTrackerBindings"],
        [98, "ActiveShellIndexIndexes"],
        [99, "BackgroundRecoveryIndexes"],
        [100, "TurnStartReadIndexes"],
        [99, "SilanFoundation"],
        [100, "SilanRuns"],
        [101, "SilanRunSequences"],
        [102, "SilanExperiencesAndUnderstanding"],
        [103, "SilanMemory"],
        [104, "SilanMatters"],
        [105, "SilanRunActivity"],
        [106, "SilanNotesWorkspace"],
        [107, "SilanRunTruncation"],
        [108, "SilanLiveText"],
        [109, "SilanRunModelBinding"],
        [110, "SilanInferencePolicy"],
        [111, "SilanWork"],
        [112, "SilanDelegation"],
        [113, "SilanWorkVerification"],
        [114, "SilanRunBudgetLimit"],
        [115, "SilanSteering"],
        [116, "SilanRecovery"],
        [117, "SilanExtensions"],
        [118, "SilanBots"],
        [119, "SilanSpaces"],
        [120, "SilanSpaceBots"],
        [121, "SilanMessageAttachments"],
        [122, "SilanHerMemoryAndUnderstanding"],
        [123, "SilanConversationQueue"],
        [124, "SilanBotRunnerOverrides"],
        [125, "SilanUnifiedMemory"],
        [126, "SilanNoteFiles"],
        [127, "SilanMemoryGrantsAndAudit"],
        [128, "SilanSpaceMountPathsAndConversations"],
        [129, "SilanCredentials"],
        [130, "SilanMemoryConsolidation"],
        [131, "SilanDropLegacyMemoryTables"],
        [132, "SilanMemoryTemporal"],
        [133, "SilanMigrateMattersToTemporalMemory"],
        [134, "SilanMemoryTransitions"],
        [135, "SilanNotesFullText"],
        [136, "SilanMemorySourceBlockId"],
        [137, "SilanNoteBacklinks"],
        [138, "SilanLightBotsAndConversationActors"],
        [139, "SilanCredentialRequestPersistence"],
        [140, "SilanCoordinatorEvents"],
        [141, "SilanMemoryProvenanceTiers"],
        [142, "SilanFileSnapshots"],
        [143, "SilanConversationMessageFts"],
      ]);
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* sql`SELECT * FROM orchestration_v2_legacy_imports`, imports);
      const history = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
      `;
      assert.deepStrictEqual(
        history.map((row) => [row.migration_id, row.name] as const),
        migrationManifest,
      );
      const silanHistory = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM silan_migrations ORDER BY migration_id
      `;
      assert.deepStrictEqual(
        silanHistory.map((row) => [row.migration_id, row.name] as const),
        silanMigrationManifest,
      );
      assert.deepStrictEqual(
        yield* sql`SELECT created_at FROM effect_sql_migrations WHERE migration_id = 55`,
        [{ created_at: "2026-09-15 00:00:00" }],
      );
      yield* sql`
        INSERT INTO pull_request_files_viewed
          (provider, host, repository, number, viewer, path, revision, viewed_at)
        VALUES ('github', 'github.com', 'owner/repo', 1, 'viewer', 'file.ts', 'revision', '2026-09-17')
      `;
      assert.strictEqual((yield* sql`SELECT * FROM pull_request_files_viewed`).length, 1);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([false, true])(
    "upgrades preview migration 54 with index cleanup %s",
    (withIndexes) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 52, ...noSilanTrack });
        yield* Migrator.make({})({
          loader: Migrator.fromRecord({
            "53_PullRequestFilesViewed": PullRequestFilesViewed,
            "54_OrchestrationV2": OrchestrationV2,
            ...(withIndexes
              ? { "55_RemoveRedundantProjectionIndexes": RemoveRedundantProjectionIndexes }
              : {}),
          }),
        });
        yield* runMigrations();
        assert.deepStrictEqual(yield* runMigrations(), []);
        const history = yield* sql<{
          readonly migration_id: number;
          readonly name: string;
        }>`SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id`;
        assert.deepStrictEqual(
          history.map((row) => [row.migration_id, row.name] as const),
          migrationManifest,
        );
        const silanHistory = yield* sql<{
          readonly migration_id: number;
          readonly name: string;
        }>`SELECT migration_id, name FROM silan_migrations ORDER BY migration_id`;
        assert.deepStrictEqual(
          silanHistory.map((row) => [row.migration_id, row.name] as const),
          silanMigrationManifest,
        );
        const columns = yield* sql<{
          readonly name: string;
        }>`PRAGMA table_info(projection_threads)`;
        assert.ok(columns.some((column) => column.name === "auto_settle_disabled_at"));
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("rolls back schema and ledger together on failure and can retry", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedPreview;
      yield* sql`
        CREATE TRIGGER fail_preview_upgrade BEFORE INSERT ON effect_sql_migrations
        WHEN NEW.name = 'PullRequestFilesViewed'
        BEGIN SELECT RAISE(ABORT, 'injected failure'); END
      `;
      assert.ok(Exit.isFailure(yield* Effect.exit(runMigrations())));
      assert.deepStrictEqual(
        yield* sql`SELECT migration_id, name FROM effect_sql_migrations WHERE migration_id >= 53`,
        [{ migration_id: 53, name: "OrchestrationV2" }],
      );
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name = 'pull_request_files_viewed'`,
        [],
      );
      assert.strictEqual((yield* sql`SELECT * FROM orchestration_v2_legacy_imports`).length, 1);
      yield* sql`DROP TRIGGER fail_preview_upgrade`;
      assert.deepStrictEqual(yield* runMigrations(), [
        [53, "PullRequestFilesViewed"],
        [54, "ProjectionThreadsAutoSettleDisabledAt"],
        [56, "RemoveRedundantProjectionIndexes"],
        [57, "ScheduledTaskWebhooks"],
        [58, "WebhookRelayDeliveries"],
        [59, "McpAppModelContext"],
        [60, "ThreadSnapshotWindowIndexes"],
        [61, "PullRequestReviewGuides"],
        [62, "ThreadFailureLookupIndex"],
        [63, "DropUnusedV1Projections"],
        [64, "CanonicalizeThreadPullRequestLinks"],
        [65, "CodexUsageNativeTurnIndex"],
        [66, "RepairClientSettlementTimestamps"],
        [67, "WebhookDedupe"],
        [68, "ShellStopRequestIndex"],
        [69, "ThreadMessageSearch"],
        [70, "PeerLinks"],
        [71, "PeerLinkFence"],
        [72, "WaitingLinkRequestIndex"],
        [73, "ActiveTurnItemIndexes"],
        [74, "ExcludeAttachmentPlaceholdersFromSearch"],
        [75, "SubagentDeliveryState"],
        [76, "ProjectionProjectsPinArchive"],
        [77, "RepairBooleanSettledOverride"],
        [78, "DropOrchestrationEventCorrelationIndex"],
        [79, "DelegatedRecoveryIndexes"],
        [80, "ScheduledTaskThreadMode"],
        [81, "ProjectionMessageSearchText"],
        [82, "TurnItemConversationIndex"],
        [83, "CommandReadIndexes"],
        [84, "LastExecutedRunIndex"],
        [85, "TurnItemCounts"],
        [86, "QueuedTurnInputIndex"],
        [87, "ProjectionProjectsCustomTitle"],
        [88, "TurnItemTypeStatusIndex"],
        [89, "ShellThreadReadIndexes"],
        [90, "AuthConnectDevices"],
        [91, "AuthConnectDeniedRequests"],
        [92, "QueuedTurnInputIndexJsonValid"],
        [93, "ProviderTurnAttemptIndex"],
        [94, "TurnItemMessageOrdinalIndex"],
        [95, "TurnItemInlineWorkOutput"],
        [96, "RepairStaleTitleRegeneration"],
        [97, "IssueTrackerBindings"],
        [98, "ActiveShellIndexIndexes"],
        [99, "BackgroundRecoveryIndexes"],
        [100, "TurnStartReadIndexes"],
        [99, "SilanFoundation"],
        [100, "SilanRuns"],
        [101, "SilanRunSequences"],
        [102, "SilanExperiencesAndUnderstanding"],
        [103, "SilanMemory"],
        [104, "SilanMatters"],
        [105, "SilanRunActivity"],
        [106, "SilanNotesWorkspace"],
        [107, "SilanRunTruncation"],
        [108, "SilanLiveText"],
        [109, "SilanRunModelBinding"],
        [110, "SilanInferencePolicy"],
        [111, "SilanWork"],
        [112, "SilanDelegation"],
        [113, "SilanWorkVerification"],
        [114, "SilanRunBudgetLimit"],
        [115, "SilanSteering"],
        [116, "SilanRecovery"],
        [117, "SilanExtensions"],
        [118, "SilanBots"],
        [119, "SilanSpaces"],
        [120, "SilanSpaceBots"],
        [121, "SilanMessageAttachments"],
        [122, "SilanHerMemoryAndUnderstanding"],
        [123, "SilanConversationQueue"],
        [124, "SilanBotRunnerOverrides"],
        [125, "SilanUnifiedMemory"],
        [126, "SilanNoteFiles"],
        [127, "SilanMemoryGrantsAndAudit"],
        [128, "SilanSpaceMountPathsAndConversations"],
        [129, "SilanCredentials"],
        [130, "SilanMemoryConsolidation"],
        [131, "SilanDropLegacyMemoryTables"],
        [132, "SilanMemoryTemporal"],
        [133, "SilanMigrateMattersToTemporalMemory"],
        [134, "SilanMemoryTransitions"],
        [135, "SilanNotesFullText"],
        [136, "SilanMemorySourceBlockId"],
        [137, "SilanNoteBacklinks"],
        [138, "SilanLightBotsAndConversationActors"],
        [139, "SilanCredentialRequestPersistence"],
        [140, "SilanCoordinatorEvents"],
        [141, "SilanMemoryProvenanceTiers"],
        [142, "SilanFileSnapshots"],
        [143, "SilanConversationMessageFts"],
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses unexpected later migrations without modifying their history", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedPreview;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (54, 'UnknownFork')`;
      const history = yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`;
      assert.ok(Exit.isFailure(yield* Effect.exit(runMigrations())));
      assert.deepStrictEqual(
        yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`,
        history,
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});

it.effect(
  "preserves client matter adoptions while removing legacy model activations from recall",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ silanToMigrationInclusive: 109 });
      yield* sql`INSERT INTO silan_scope_states VALUES ('env', 'owner', 'owner', 3, 0, 'now', 'now')`;
      yield* sql`
      INSERT INTO silan_conversations (
        environment_id, conversation_id, owner_scope, created_by_principal_id, lifecycle,
        revision, message_count, created_sequence, created_at, updated_at
      ) VALUES ('env', 'chat', 'owner', 'owner', 'active', 1, 0, 1, 'now', 'now')
    `;
      yield* sql`
      INSERT INTO silan_experiences VALUES ('env', 'owner', 'experience', 1, 'chat', 'message', 1, 'owner', 'now', 'now', 'Source')
    `;
      yield* sql`
      INSERT INTO silan_matters (
        position, environment_id, owner_scope, matter_id, author_principal_id, revision,
        title, summary, origin, status, experience_id, experience_revision, created_at, updated_at
      ) VALUES
        (1, 'env', 'owner', 'client', 'silan', 2, 'Client', 'Client adoption', 'silanInferred', 'active', 'experience', 1, 'now', 'now'),
        (2, 'env', 'owner', 'model', 'silan', 2, 'Model', 'Model activation', 'silanInferred', 'active', 'experience', 1, 'now', 'now'),
        (3, 'env', 'owner', 'reopened', 'silan', 3, 'Reopened', 'Skipped adoption', 'silanInferred', 'active', 'experience', 1, 'now', 'now')
    `;
      for (const [matter, actions] of [
        [
          "client",
          [
            ["new-client", "candidate"],
            ["client-confirm", "active"],
          ],
        ],
        [
          "model",
          [
            ["new-model", "candidate"],
            ["silan:old-run:1:0:0", "active"],
          ],
        ],
        [
          "reopened",
          [
            ["new-lead", "candidate"],
            ["abandon", "abandoned"],
            ["reopen", "active"],
          ],
        ],
      ] as const) {
        for (const [index, [command, status]] of actions.entries()) {
          const receipt = JSON.stringify({ matter: { id: matter, revision: index + 1, status } });
          yield* sql`
          INSERT INTO silan_command_receipts VALUES ('env', 'owner', 'owner', ${command}, 'mutateMatter', 'digest', ${receipt})
        `;
        }
      }
      yield* sql`
      INSERT INTO silan_matter_fts (rowid, tokens)
      SELECT position, title FROM silan_matters
    `;
      yield* sql`
      INSERT INTO silan_matter_recall_links SELECT environment_id, owner_scope, matter_id FROM silan_matters
    `;
      assert.deepEqual(yield* runMigrations({ silanToMigrationInclusive: 118 }), [
        [110, "SilanInferencePolicy"],
        [111, "SilanWork"],
        [112, "SilanDelegation"],
        [113, "SilanWorkVerification"],
        [114, "SilanRunBudgetLimit"],
        [115, "SilanSteering"],
        [116, "SilanRecovery"],
        [117, "SilanExtensions"],
        [118, "SilanBots"],
      ]);
      assert.deepEqual(
        yield* sql`SELECT matter_id, adopted, revision, status FROM silan_matters ORDER BY position`,
        [
          { matter_id: "client", adopted: 1, revision: 2, status: "active" },
          { matter_id: "model", adopted: 0, revision: 3, status: "candidate" },
          { matter_id: "reopened", adopted: 0, revision: 4, status: "candidate" },
        ],
      );
      assert.deepEqual(yield* sql`SELECT rowid FROM silan_matter_fts`, [{ rowid: 1 }]);
      assert.deepEqual(yield* sql`SELECT matter_id FROM silan_matter_recall_links`, [
        { matter_id: "client" },
      ]);
      assert.deepEqual(yield* sql`SELECT scope_context_epoch FROM silan_scope_states`, [
        { scope_context_epoch: 4 },
      ]);
      assert.deepEqual(yield* runMigrations(), [
        [119, "SilanSpaces"],
        [120, "SilanSpaceBots"],
        [121, "SilanMessageAttachments"],
        [122, "SilanHerMemoryAndUnderstanding"],
        [123, "SilanConversationQueue"],
        [124, "SilanBotRunnerOverrides"],
        [125, "SilanUnifiedMemory"],
        [126, "SilanNoteFiles"],
        [127, "SilanMemoryGrantsAndAudit"],
        [128, "SilanSpaceMountPathsAndConversations"],
        [129, "SilanCredentials"],
        [130, "SilanMemoryConsolidation"],
        [131, "SilanDropLegacyMemoryTables"],
        [132, "SilanMemoryTemporal"],
        [133, "SilanMigrateMattersToTemporalMemory"],
        [134, "SilanMemoryTransitions"],
        [135, "SilanNotesFullText"],
        [136, "SilanMemorySourceBlockId"],
        [137, "SilanNoteBacklinks"],
        [138, "SilanLightBotsAndConversationActors"],
        [139, "SilanCredentialRequestPersistence"],
        [140, "SilanCoordinatorEvents"],
        [141, "SilanMemoryProvenanceTiers"],
        [142, "SilanFileSnapshots"],
        [143, "SilanConversationMessageFts"],
      ]);
      assert.deepEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name IN ('silan_matters', 'silan_matter_fts')`,
        [],
      );
      assert.deepEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('silan_spaces', 'silan_space_mounts') ORDER BY name`,
        [{ name: "silan_space_mounts" }, { name: "silan_spaces" }],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "backfills SpaceMount paths from projection_projects in migration 128 and marks missing projects for relink",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ silanToMigrationInclusive: 127 });
      yield* sql`
        INSERT INTO silan_scope_states VALUES ('env', 'owner', 'owner', 1, 0, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')
      `;
      yield* sql`
        INSERT INTO silan_spaces (
          environment_id, owner_scope, space_id, author_principal_id, revision,
          title, goal, origin, status, adopted, created_at, updated_at
        ) VALUES (
          'env', 'owner', 'space-1', 'owner', 1,
          'Work Space', 'Backfill mounts', 'userStated', 'active', 1,
          '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'
        )
      `;
      yield* sql`
        INSERT INTO projection_projects (
          project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at
        ) VALUES
          ('proj-alive', 'Alive Repo', '/repos/alive', '[]', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', NULL),
          ('proj-deleted', 'Deleted Repo', '/repos/deleted', '[]', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z')
      `;
      yield* sql`
        INSERT INTO silan_space_mounts (
          environment_id, owner_scope, mount_id, space_id, revision, kind, project_id,
          label, is_default, sort_order, created_at, updated_at
        ) VALUES
          ('env', 'owner', 'mount-alive', 'space-1', 1, 'project', 'proj-alive', 'Main', 1, 10, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'),
          ('env', 'owner', 'mount-deleted', 'space-1', 1, 'project', 'proj-deleted', NULL, 0, 20, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'),
          ('env', 'owner', 'mount-gone', 'space-1', 1, 'project', 'proj-missing', NULL, 0, 30, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')
      `;

      assert.deepEqual(yield* runMigrations(), [
        [128, "SilanSpaceMountPathsAndConversations"],
        [129, "SilanCredentials"],
        [130, "SilanMemoryConsolidation"],
        [131, "SilanDropLegacyMemoryTables"],
        [132, "SilanMemoryTemporal"],
        [133, "SilanMigrateMattersToTemporalMemory"],
        [134, "SilanMemoryTransitions"],
        [135, "SilanNotesFullText"],
        [136, "SilanMemorySourceBlockId"],
        [137, "SilanNoteBacklinks"],
        [138, "SilanLightBotsAndConversationActors"],
        [139, "SilanCredentialRequestPersistence"],
        [140, "SilanCoordinatorEvents"],
        [141, "SilanMemoryProvenanceTiers"],
        [142, "SilanFileSnapshots"],
        [143, "SilanConversationMessageFts"],
      ]);

      assert.deepEqual(
        yield* sql`
          SELECT mount_id, workspace_root, repo_title, repo_root, current_branch, default_branch, needs_relink
          FROM silan_space_mounts
          ORDER BY sort_order ASC
        `,
        [
          {
            mount_id: "mount-alive",
            workspace_root: "/repos/alive",
            repo_title: "Alive Repo",
            repo_root: null,
            current_branch: null,
            default_branch: null,
            needs_relink: 0,
          },
          {
            mount_id: "mount-deleted",
            workspace_root: null,
            repo_title: null,
            repo_root: null,
            current_branch: null,
            default_branch: null,
            needs_relink: 1,
          },
          {
            mount_id: "mount-gone",
            workspace_root: null,
            repo_title: null,
            repo_root: null,
            current_branch: null,
            default_branch: null,
            needs_relink: 1,
          },
        ],
      );

      const convCols = yield* sql<{ readonly name: string }>`
        SELECT name FROM pragma_table_info('silan_conversations')
        WHERE name IN ('mount_id', 'forked_from_conversation_id', 'forked_from_message_id', 'forked_from_run_id')
        ORDER BY name
      `;
      assert.deepEqual(
        convCols.map((c) => c.name),
        ["forked_from_conversation_id", "forked_from_message_id", "forked_from_run_id", "mount_id"],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "upgrades from migration 128 to 129 creating Silan credentials tables and constraints",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ silanToMigrationInclusive: 128 });
      yield* sql`
      INSERT INTO silan_scope_states VALUES ('env', 'owner', 'owner', 1, 0, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')
    `;

      assert.deepEqual(yield* runMigrations(), [
        [129, "SilanCredentials"],
        [130, "SilanMemoryConsolidation"],
        [131, "SilanDropLegacyMemoryTables"],
        [132, "SilanMemoryTemporal"],
        [133, "SilanMigrateMattersToTemporalMemory"],
        [134, "SilanMemoryTransitions"],
        [135, "SilanNotesFullText"],
        [136, "SilanMemorySourceBlockId"],
        [137, "SilanNoteBacklinks"],
        [138, "SilanLightBotsAndConversationActors"],
        [139, "SilanCredentialRequestPersistence"],
        [140, "SilanCoordinatorEvents"],
        [141, "SilanMemoryProvenanceTiers"],
        [142, "SilanFileSnapshots"],
        [143, "SilanConversationMessageFts"],
      ]);
      assert.deepEqual(yield* runMigrations(), []);

      const tables = yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND name IN ('silan_credentials', 'silan_credential_requests', 'silan_credential_audit')
      ORDER BY name
    `;
      assert.deepEqual(
        tables.map((t) => t.name),
        ["silan_credential_audit", "silan_credential_requests", "silan_credentials"],
      );

      const credCols = yield* sql<{ readonly name: string }>`
      SELECT name FROM pragma_table_info('silan_credentials')
    `;
      assert.isFalse(
        credCols.some((c) => c.name === "value" || c.name === "secret" || c.name === "plaintext"),
      );

      // Reject external_ref without provider/reference pointer.
      const invalidExternal = yield* Effect.exit(
        sql`
        INSERT INTO silan_credentials (
          credential_id, environment_id, owner_scope, principal_id, space_id,
          name, slug, service_kind, env_var_name, storage_kind,
          external_provider_id, external_reference, preview_hint,
          allowed_targets_json, usage_policy, created_at, updated_at
        ) VALUES (
          'cred-bad', 'env', 'owner', 'owner', NULL,
          'Bad External', 'bad-external', 'github', 'GITHUB_TOKEN', 'external_ref',
          NULL, NULL, '••••', '["silanMcp"]', 'askBeforeUse',
          '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'
        )
      `,
      );
      assert.isTrue(Exit.isFailure(invalidExternal));

      // Active slug uniqueness allows reusing a slug once the prior row is revoked.
      yield* sql`
      INSERT INTO silan_credentials (
        credential_id, environment_id, owner_scope, principal_id, space_id,
        name, slug, service_kind, env_var_name, storage_kind,
        external_provider_id, external_reference, preview_hint,
        allowed_targets_json, usage_policy, revoked_at, created_at, updated_at
      ) VALUES (
        'cred-1', 'env', 'owner', 'owner', NULL,
        'GitHub', 'github-main', 'github', 'GITHUB_TOKEN', 'local',
        NULL, NULL, 'ghp_••••9f2a', '["silanMcp"]', 'askBeforeUse',
        '2026-12-01T00:01:00.000Z', '2026-12-01T00:00:00.000Z', '2026-12-01T00:01:00.000Z'
      )
    `;
      yield* sql`
      INSERT INTO silan_credentials (
        credential_id, environment_id, owner_scope, principal_id, space_id,
        name, slug, service_kind, env_var_name, storage_kind,
        external_provider_id, external_reference, preview_hint,
        allowed_targets_json, usage_policy, revoked_at, created_at, updated_at
      ) VALUES (
        'cred-2', 'env', 'owner', 'owner', NULL,
        'GitHub', 'github-main', 'github', 'GITHUB_TOKEN', 'local',
        NULL, NULL, 'ghp_••••4b1c', '["silanMcp"]', 'askBeforeUse',
        NULL, '2026-12-01T00:02:00.000Z', '2026-12-01T00:02:00.000Z'
      )
    `;
      const dupActiveSlug = yield* Effect.exit(
        sql`
        INSERT INTO silan_credentials (
          credential_id, environment_id, owner_scope, principal_id, space_id,
          name, slug, service_kind, env_var_name, storage_kind,
          external_provider_id, external_reference, preview_hint,
          allowed_targets_json, usage_policy, revoked_at, created_at, updated_at
        ) VALUES (
          'cred-3', 'env', 'owner', 'owner', NULL,
          'GitHub', 'github-main', 'github', 'GITHUB_TOKEN', 'local',
          NULL, NULL, 'ghp_••••0000', '["silanMcp"]', 'askBeforeUse',
          NULL, '2026-12-01T00:03:00.000Z', '2026-12-01T00:03:00.000Z'
        )
      `,
      );
      assert.isTrue(Exit.isFailure(dupActiveSlug));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "upgrades from migration 129 to 130 creating memory consolidation and restoration tables",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ silanToMigrationInclusive: 129 });
      yield* sql`
        INSERT INTO silan_scope_states VALUES ('env', 'owner', 'owner', 1, 0, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')
      `;

      assert.deepEqual(yield* runMigrations(), [
        [130, "SilanMemoryConsolidation"],
        [131, "SilanDropLegacyMemoryTables"],
        [132, "SilanMemoryTemporal"],
        [133, "SilanMigrateMattersToTemporalMemory"],
        [134, "SilanMemoryTransitions"],
        [135, "SilanNotesFullText"],
        [136, "SilanMemorySourceBlockId"],
        [137, "SilanNoteBacklinks"],
        [138, "SilanLightBotsAndConversationActors"],
        [139, "SilanCredentialRequestPersistence"],
        [140, "SilanCoordinatorEvents"],
        [141, "SilanMemoryProvenanceTiers"],
        [142, "SilanFileSnapshots"],
        [143, "SilanConversationMessageFts"],
      ]);
      assert.deepEqual(yield* runMigrations(), []);

      const tables = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'table' AND name IN (
          'silan_memory_consolidation_watermarks',
          'silan_memory_consolidation_batches',
          'silan_memory_restorations'
        )
        ORDER BY name
      `;
      assert.deepEqual(
        tables.map((t) => t.name),
        [
          "silan_memory_consolidation_batches",
          "silan_memory_consolidation_watermarks",
          "silan_memory_restorations",
        ],
      );

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index' AND name IN (
          'silan_memory_entries_retracted_updated_idx',
          'silan_memory_suppressions_block_updated_idx'
        )
        ORDER BY name
      `;
      assert.deepEqual(
        indexes.map((idx) => idx.name),
        [
          "silan_memory_entries_retracted_updated_idx",
          "silan_memory_suppressions_block_updated_idx",
        ],
      );

      // Reject a space-scoped consolidation batch missing space_id.
      const invalidBatchScope = yield* Effect.exit(
        sql`
          INSERT INTO silan_memory_consolidation_batches (
            batch_id, environment_id, owner_scope, trigger, mode, status,
            scope_kind, space_id, conversation_id, summary, operations_json, snapshots_json,
            model, usage_day, input_tokens, output_tokens, cost_usd, created_at
          ) VALUES (
            'batch-bad', 'env', 'owner', 'manual', 'llm', 'applied',
            'space', NULL, NULL, 'bad', '[]', '[]',
            NULL, '2026-12-02', 0, 0, 0, '2026-12-02T00:00:00.000Z'
          )
        `,
      );
      assert.isTrue(Exit.isFailure(invalidBatchScope));

      // Valid watermark, batch, and restoration rows persist cleanly.
      yield* sql`
        INSERT INTO silan_memory_consolidation_watermarks VALUES (
          'env', 'owner', '', 3, '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z'
        )
      `;
      yield* sql`
        INSERT INTO silan_memory_consolidation_batches (
          batch_id, environment_id, owner_scope, trigger, mode, status,
          scope_kind, space_id, conversation_id, summary, operations_json, snapshots_json,
          model, usage_day, input_tokens, output_tokens, cost_usd, created_at
        ) VALUES (
          'batch-ok', 'env', 'owner', 'idle', 'deterministic', 'applied',
          'global', NULL, NULL, 'Merged 1 duplicate', '[]', '[]',
          NULL, '2026-12-02', 0, 0, 0, '2026-12-02T00:00:00.000Z'
        )
      `;
      yield* sql`
        INSERT INTO silan_memory_restorations (
          restoration_id, environment_id, owner_scope, conversation_id, run_id,
          memory_id, lineage_id, restored_revision, previous_status, attempted_action,
          reason, memory_summary, memory_body, acknowledged_at, created_at
        ) VALUES (
          'rest-1', 'env', 'owner', 'conv-1', 'run-1',
          'mem-1', 'mem-1', 2, 'active', 'retract',
          'Retracted without explicit user forget intent', 'Prefers dark mode', 'Prefers dark mode',
          NULL, '2026-12-02T00:00:00.000Z'
        )
      `;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "upgrades from migration 130 to 131 backfilling any unmigrated legacy rows before dropping legacy memory tables while preserving matters",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ silanToMigrationInclusive: 130 });
      const ts = "2026-12-02T00:00:00.000Z";
      yield* sql`
        INSERT INTO silan_scope_states VALUES ('env', 'owner', 'owner', 1, 0, ${ts}, ${ts})
      `;
      yield* sql`
        INSERT INTO silan_conversations (
          environment_id, conversation_id, owner_scope, created_by_principal_id,
          title, lifecycle, revision, message_count, last_message_at, created_sequence,
          created_at, updated_at, provenance_json
        ) VALUES (
          'env', 'conv-1', 'owner', 'owner', 'Legacy conv', 'active', 1, 1, ${ts}, 1, ${ts}, ${ts}, NULL
        )
      `;
      yield* sql`
        INSERT INTO silan_experiences (
          environment_id, owner_scope, experience_id, revision, conversation_id,
          message_id, message_revision, author_principal_id, occurred_at, created_at, content
        ) VALUES (
          'env', 'owner', 'exp-1', 1, 'conv-1', 'msg-1', 1, 'owner', ${ts}, ${ts}, 'Remember our space deploy rule'
        )
      `;
      yield* sql`
        INSERT INTO silan_spaces (
          environment_id, owner_scope, space_id, author_principal_id, revision,
          title, goal, progress_summary, blocker, next_step, origin, status, adopted,
          origin_conversation_id, origin_experience_id, origin_experience_revision,
          created_at, updated_at
        ) VALUES (
          'env', 'owner', 'space-1', 'owner', 1, 'Release', 'Ship v1.1', NULL, NULL, NULL,
          'userStated', 'active', 1, 'conv-1', 'exp-1', 1, ${ts}, ${ts}
        )
      `;

      // 1) Already-migrated memory row (exists in both silan_memories and silan_memory_entries).
      yield* sql`
        INSERT INTO silan_memories (
          environment_id, owner_scope, memory_id, lineage_id, conversation_id,
          author_principal_id, revision, text, kind, origin, status,
          experience_id, experience_revision, reference_kind, reference_id, reference_revision,
          superseded_by, created_at, updated_at
        ) VALUES (
          'env', 'owner', 'mem-already', 'mem-already', 'conv-1',
          'owner', 1, 'Already backfilled fact', 'practical', 'userStated', 'active',
          'exp-1', 1, NULL, NULL, NULL, NULL, ${ts}, ${ts}
        )
      `;
      yield* sql`
        INSERT INTO silan_memory_entries (
          environment_id, owner_scope, memory_id, lineage_id, revision,
          scope_kind, space_id, conversation_id, bot_id,
          kind, origin, author_kind, author_id, author_thread_id,
          status, sensitivity, confirmed, pinned,
          summary, body, tags_json, rule_key, rule_value, context_use, inference_category,
          source_kind, source_id, source_revision, supporting_source_json, evidence_quote,
          reference_kind, reference_id, reference_revision,
          valid_from, valid_until, expires_at, superseded_by,
          conflict_with_id, consolidation_batch_id, hit_count, last_used_at,
          created_at, updated_at
        ) VALUES (
          'env', 'owner', 'mem-already', 'mem-already', 1,
          'global', NULL, 'conv-1', NULL,
          'fact', 'userStated', 'user', 'owner', NULL,
          'active', 'standard', 1, 0,
          'Already backfilled fact', 'Already backfilled fact', NULL, NULL, NULL, NULL, NULL,
          'userMessage', 'exp-1', 1, NULL, NULL,
          NULL, NULL, NULL,
          ${ts}, NULL, NULL, NULL,
          NULL, NULL, 0, NULL,
          ${ts}, ${ts}
        )
      `;

      // 2) Unmigrated space-linked memory row in silan_memories.
      yield* sql`
        INSERT INTO silan_memories (
          environment_id, owner_scope, memory_id, lineage_id, conversation_id,
          author_principal_id, revision, text, kind, origin, status,
          experience_id, experience_revision, reference_kind, reference_id, reference_revision,
          superseded_by, created_at, updated_at
        ) VALUES (
          'env', 'owner', 'mem-missed', 'mem-missed', 'conv-1',
          'owner', 1, 'Canary deploy before prod traffic', 'practical', 'userStated', 'active',
          'exp-1', 1, 'space', 'space-1', 1, NULL, ${ts}, ${ts}
        )
      `;

      // 3) Unmigrated understanding superseded chain + workingRule in silan_understandings.
      yield* sql`
        INSERT INTO silan_understandings (
          environment_id, owner_scope, understanding_id, conversation_id, author_principal_id,
          revision, text, scope, origin, status, confirmed, experience_id, experience_revision,
          superseded_by, created_at, updated_at, space_id, matter_id, rule_key, rule_value,
          inference_category, expires_at, supporting_experience_id, supporting_experience_revision,
          evidence_quote, context_use
        ) VALUES (
          'env', 'owner', 'und-v2', 'conv-1', 'owner',
          2, 'Prefer terse release notes', 'owner', 'userStated', 'active', 1, 'exp-1', 1,
          NULL, ${ts}, ${ts}, NULL, NULL, NULL, NULL,
          NULL, NULL, NULL, NULL, 'Keep release notes terse', 'privateDefault'
        )
      `;
      yield* sql`
        INSERT INTO silan_understandings (
          environment_id, owner_scope, understanding_id, conversation_id, author_principal_id,
          revision, text, scope, origin, status, confirmed, experience_id, experience_revision,
          superseded_by, created_at, updated_at, space_id, matter_id, rule_key, rule_value,
          inference_category, expires_at, supporting_experience_id, supporting_experience_revision,
          evidence_quote, context_use
        ) VALUES (
          'env', 'owner', 'und-v1', 'conv-1', 'owner',
          1, 'Prefer short release notes', 'owner', 'userStated', 'superseded', 1, 'exp-1', 1,
          'und-v2', ${ts}, ${ts}, NULL, NULL, NULL, NULL,
          NULL, NULL, NULL, NULL, NULL, 'privateDefault'
        )
      `;
      yield* sql`
        INSERT INTO silan_understandings (
          environment_id, owner_scope, understanding_id, conversation_id, author_principal_id,
          revision, text, scope, origin, status, confirmed, experience_id, experience_revision,
          superseded_by, created_at, updated_at, space_id, matter_id, rule_key, rule_value,
          inference_category, expires_at, supporting_experience_id, supporting_experience_revision,
          evidence_quote, context_use
        ) VALUES (
          'env', 'owner', 'und-rule', 'conv-1', 'silan',
          1, 'Reply in bullets', 'owner', 'silanInferred', 'active', 1, 'exp-1', 1,
          NULL, ${ts}, ${ts}, NULL, NULL, 'reply.format', 'bullets',
          NULL, NULL, NULL, NULL, NULL, 'privateDefault'
        )
      `;
      yield* sql`
        INSERT INTO silan_understanding_suppressions (
          environment_id, owner_scope, scope_kind, scope_id, rule_key, mode, evidence_cutoff_sequence
        ) VALUES (
          'env', 'owner', 'owner', '', 'reply.length', 'block', 7
        )
      `;
      yield* sql`
        INSERT INTO silan_fork_understandings (
          environment_id, owner_scope, conversation_id, understanding_id, source_ordinal
        ) VALUES (
          'env', 'owner', 'conv-1', 'und-v2', 1
        )
      `;

      assert.deepEqual(yield* runMigrations({ silanToMigrationInclusive: 131 }), [
        [131, "SilanDropLegacyMemoryTables"],
      ]);
      assert.deepEqual(yield* runMigrations({ silanToMigrationInclusive: 131 }), []);

      // All 8 legacy memory/understanding tables are dropped.
      const legacyTables = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'table' AND name IN (
          'silan_memories',
          'silan_memory_fts',
          'silan_understandings',
          'silan_understanding_fts',
          'silan_understanding_space_links',
          'silan_understanding_recall_links',
          'silan_understanding_suppressions',
          'silan_fork_understandings'
        )
      `;
      assert.deepEqual(legacyTables, []);

      // Spaces (bridged matters) and experiences remain intact.
      const spaces = yield* sql<{ readonly space_id: string }>`
        SELECT space_id FROM silan_spaces
      `;
      assert.deepEqual(spaces, [{ space_id: "space-1" }]);
      const experiences = yield* sql<{ readonly experience_id: string }>`
        SELECT experience_id FROM silan_experiences
      `;
      assert.deepEqual(experiences, [{ experience_id: "exp-1" }]);

      // Unmigrated rows were copied without duplicating already-migrated rows.
      const entries = yield* sql<{
        readonly memory_id: string;
        readonly lineage_id: string;
        readonly scope_kind: string;
        readonly space_id: string | null;
        readonly kind: string;
        readonly status: string;
        readonly superseded_by: string | null;
        readonly rule_key: string | null;
      }>`
        SELECT memory_id, lineage_id, scope_kind, space_id, kind, status, superseded_by, rule_key
        FROM silan_memory_entries
        ORDER BY memory_id ASC
      `;
      assert.deepEqual(entries, [
        {
          memory_id: "mem-already",
          lineage_id: "mem-already",
          scope_kind: "global",
          space_id: null,
          kind: "fact",
          status: "active",
          superseded_by: null,
          rule_key: null,
        },
        {
          memory_id: "mem-missed",
          lineage_id: "mem-missed",
          scope_kind: "space",
          space_id: "space-1",
          kind: "fact",
          status: "active",
          superseded_by: null,
          rule_key: null,
        },
        {
          memory_id: "u:und-rule",
          lineage_id: "u:und-rule",
          scope_kind: "global",
          space_id: null,
          kind: "workingRule",
          status: "active",
          superseded_by: null,
          rule_key: "reply.format",
        },
        {
          memory_id: "u:und-v1",
          lineage_id: "u:und-v1",
          scope_kind: "global",
          space_id: null,
          kind: "preference",
          status: "superseded",
          superseded_by: "u:und-v2",
          rule_key: null,
        },
        {
          memory_id: "u:und-v2",
          lineage_id: "u:und-v1",
          scope_kind: "global",
          space_id: null,
          kind: "preference",
          status: "active",
          superseded_by: null,
          rule_key: null,
        },
      ]);

      // FTS indexed active non-workingRule newly backfilled entries.
      const ftsIds = yield* sql<{ readonly memory_id: string }>`
        SELECT memory_id FROM silan_memory_entry_fts ORDER BY memory_id ASC
      `;
      assert.deepEqual(ftsIds, [{ memory_id: "mem-missed" }, { memory_id: "u:und-v2" }]);

      // Suppressions & fork memories copied cleanly.
      const suppressions = yield* sql<{
        readonly scope_kind: string;
        readonly rule_key: string;
        readonly mode: string;
      }>`SELECT scope_kind, rule_key, mode FROM silan_memory_suppressions`;
      assert.deepEqual(suppressions, [
        { scope_kind: "global", rule_key: "reply.length", mode: "block" },
      ]);
      const forks = yield* sql<{
        readonly conversation_id: string;
        readonly memory_id: string;
      }>`SELECT conversation_id, memory_id FROM silan_fork_memories`;
      assert.deepEqual(forks, [{ conversation_id: "conv-1", memory_id: "u:und-v2" }]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "upgrades from migration 132 to 133 migrating all 5 SilanMatters categories idempotently with fail-closed guard",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ silanToMigrationInclusive: 132 });
      const ts = "2026-12-03T00:00:00.000Z";

      yield* sql`
        INSERT INTO silan_scope_states VALUES ('env', 'owner', 'owner', 1, 0, ${ts}, ${ts})
      `;
      // Conversations: conv-s2 belongs to substantive space S2; conv-type3 belongs to Type 3 shell; conv-free has no space.
      yield* sql`
        INSERT INTO silan_conversations (
          environment_id, conversation_id, owner_scope, created_by_principal_id,
          title, lifecycle, revision, message_count, last_message_at, created_sequence,
          created_at, updated_at, provenance_json, space_id
        ) VALUES
          ('env', 'conv-s2', 'owner', 'owner', 'S2 conv', 'active', 1, 1, ${ts}, 1, ${ts}, ${ts}, NULL, 'space-s1'),
          ('env', 'conv-t3', 'owner', 'owner', 'Move conv', 'active', 1, 1, ${ts}, 2, ${ts}, ${ts}, NULL, 'matter-t3'),
          ('env', 'conv-free', 'owner', 'owner', 'Free conv', 'active', 1, 1, ${ts}, 3, ${ts}, ${ts}, NULL, NULL)
      `;
      yield* sql`
        INSERT INTO silan_experiences (
          environment_id, owner_scope, experience_id, revision, conversation_id,
          message_id, message_revision, author_principal_id, occurred_at, created_at, content
        ) VALUES
          ('env', 'owner', 'exp-t1', 1, 'conv-s2', 'msg-1', 1, 'owner', ${ts}, ${ts}, 'Substantive project space'),
          ('env', 'owner', 'exp-t2', 1, 'conv-s2', 'msg-2', 1, 'owner', ${ts}, ${ts}, 'Finish API migration in S1'),
          ('env', 'owner', 'exp-t3', 1, 'conv-t3', 'msg-3', 1, 'owner', ${ts}, ${ts}, '月底前搬家，下一步联系搬家公司'),
          ('env', 'owner', 'exp-t4a', 1, 'conv-s2', 'msg-4', 1, 'owner', ${ts}, ${ts}, 'Maybe upgrade DB driver in S1'),
          ('env', 'owner', 'exp-t4b', 1, 'conv-free', 'msg-5', 1, 'owner', ${ts}, ${ts}, 'Maybe renew passport soon'),
          ('env', 'owner', 'exp-t5', 1, 'conv-free', 'msg-6', 1, 'owner', ${ts}, ${ts}, 'Old abandoned idea')
      `;

      // Seed all 5 categories: Type 1 (substantive space), Type 2 (lightweight in S1),
      // Type 3 (standalone lightweight), Type 4a/4b (candidates), Type 5 (abandoned).
      yield* sql`
        INSERT INTO silan_spaces (
          environment_id, owner_scope, space_id, author_principal_id, revision,
          title, goal, progress_summary, blocker, next_step, origin, status, adopted,
          origin_conversation_id, origin_experience_id, origin_experience_revision,
          created_at, updated_at
        ) VALUES
          ('env', 'owner', 'space-s1', 'owner', 1, 'Product Core', 'Ship v1.2', 'In beta', NULL, 'Finalize launch',
           'userStated', 'active', 1, 'conv-s2', 'exp-t1', 1, ${ts}, ${ts}),
          ('env', 'owner', 'matter-t2', 'owner', 1, 'API 迁移', '切到新契约', NULL, NULL, '补齐测试',
           'userStated', 'active', 1, 'conv-s2', 'exp-t2', 1, ${ts}, ${ts}),
          ('env', 'owner', 'matter-t3', 'owner', 1, '搬家', '月底前搬完', NULL, NULL, '联系搬家公司',
           'userStated', 'active', 1, 'conv-t3', 'exp-t3', 1, ${ts}, ${ts}),
          ('env', 'owner', 'matter-t4a', 'silan', 1, '升级驱动', '考虑升级 SQLite 驱动', NULL, NULL, '评估兼容性',
           'silanInferred', 'candidate', 0, 'conv-s2', 'exp-t4a', 1, ${ts}, ${ts}),
          ('env', 'owner', 'matter-t4b', 'silan', 1, '换护照', '确认护照到期日', NULL, NULL, '查护照页',
           'silanInferred', 'candidate', 0, 'conv-free', 'exp-t4b', 1, ${ts}, ${ts}),
          ('env', 'owner', 'matter-t5', 'owner', 1, '旧想法', '已放弃的事项', NULL, NULL, NULL,
           'userStated', 'abandoned', 1, 'conv-free', 'exp-t5', 1, ${ts}, ${ts})
      `;
      yield* sql`
        INSERT INTO silan_space_mounts (
          environment_id, owner_scope, mount_id, space_id, revision,
          kind, project_id, label, is_default, sort_order, created_at, updated_at
        ) VALUES (
          'env', 'owner', 'mnt-1', 'space-s1', 1, 'project', 'proj-1', 'core', 1, 0, ${ts}, ${ts}
        )
      `;
      // Subsidiary memory under matter-t3 and residual reference_kind = 'matter' memory pointing to matter-t2.
      yield* sql`
        INSERT INTO silan_memory_entries (
          environment_id, owner_scope, memory_id, lineage_id, revision,
          scope_kind, space_id, conversation_id, bot_id,
          kind, origin, author_kind, author_id, author_thread_id,
          status, sensitivity, confirmed, pinned,
          summary, body, tags_json, rule_key, rule_value, context_use, inference_category,
          source_kind, source_id, source_revision, supporting_source_json, evidence_quote,
          reference_kind, reference_id, reference_revision,
          valid_from, valid_until, expires_at, superseded_by,
          conflict_with_id, consolidation_batch_id, hit_count, last_used_at,
          created_at, updated_at
        ) VALUES
          ('env', 'owner', 'mem-sub-t3', 'mem-sub-t3', 1,
           'space', 'matter-t3', 'conv-t3', NULL,
           'fact', 'userStated', 'user', 'owner', NULL,
           'active', 'standard', 1, 0,
           '纸箱数量', '大概需要二十个纸箱', NULL, NULL, NULL, NULL, NULL,
           'userMessage', 'exp-t3', 1, NULL, NULL,
           NULL, NULL, NULL,
           ${ts}, NULL, NULL, NULL, NULL, NULL, 0, NULL, ${ts}, ${ts}),
          ('env', 'owner', 'mem-ref-t2', 'mem-ref-t2', 1,
           'global', NULL, 'conv-s2', NULL,
           'fact', 'userStated', 'user', 'owner', NULL,
           'active', 'standard', 1, 0,
           '迁移备注', '先跑集成测试', NULL, NULL, NULL, NULL, NULL,
           'userMessage', 'exp-t2', 1, NULL, NULL,
           'matter', 'matter-t2', 1,
           ${ts}, NULL, NULL, NULL, NULL, NULL, 0, NULL, ${ts}, ${ts})
      `;

      // Run migrations 133–134 and verify idempotency on re-run.
      assert.deepEqual(yield* runMigrations(), [
        [133, "SilanMigrateMattersToTemporalMemory"],
        [134, "SilanMemoryTransitions"],
        [135, "SilanNotesFullText"],
        [136, "SilanMemorySourceBlockId"],
        [137, "SilanNoteBacklinks"],
        [138, "SilanLightBotsAndConversationActors"],
        [139, "SilanCredentialRequestPersistence"],
        [140, "SilanCoordinatorEvents"],
        [141, "SilanMemoryProvenanceTiers"],
        [142, "SilanFileSnapshots"],
        [143, "SilanConversationMessageFts"],
      ]);
      assert.deepEqual(yield* runMigrations(), []);

      // Type 1 stays active & unmigrated; Type 2/3/4a/4b marked abandoned with migrated_to_memory_id; Type 5 stays abandoned with NULL.
      const spaces = yield* sql<{
        readonly space_id: string;
        readonly status: string;
        readonly migrated_to_memory_id: string | null;
      }>`SELECT space_id, status, migrated_to_memory_id FROM silan_spaces ORDER BY space_id ASC`;
      assert.deepEqual(spaces, [
        { space_id: "matter-t2", status: "abandoned", migrated_to_memory_id: "m:matter-t2" },
        { space_id: "matter-t3", status: "abandoned", migrated_to_memory_id: "m:matter-t3" },
        { space_id: "matter-t4a", status: "abandoned", migrated_to_memory_id: "m:matter-t4a" },
        { space_id: "matter-t4b", status: "abandoned", migrated_to_memory_id: "m:matter-t4b" },
        { space_id: "matter-t5", status: "abandoned", migrated_to_memory_id: null },
        { space_id: "space-s1", status: "active", migrated_to_memory_id: null },
      ]);

      // Migrated entries land in the exact expected scopes and statuses; Type 5 has no entry.
      const entries = yield* sql<{
        readonly memory_id: string;
        readonly scope_kind: string;
        readonly space_id: string | null;
        readonly status: string;
        readonly confirmed: number;
        readonly reference_kind: string | null;
      }>`
        SELECT memory_id, scope_kind, space_id, status, confirmed, reference_kind
        FROM silan_memory_entries
        ORDER BY memory_id ASC
      `;
      assert.deepEqual(entries, [
        {
          memory_id: "m:matter-t2",
          scope_kind: "space",
          space_id: "space-s1",
          status: "active",
          confirmed: 1,
          reference_kind: null,
        },
        {
          memory_id: "m:matter-t3",
          scope_kind: "global",
          space_id: null,
          status: "active",
          confirmed: 1,
          reference_kind: null,
        },
        {
          memory_id: "m:matter-t4a",
          scope_kind: "space",
          space_id: "space-s1",
          status: "candidate",
          confirmed: 0,
          reference_kind: null,
        },
        {
          memory_id: "m:matter-t4b",
          scope_kind: "global",
          space_id: null,
          status: "candidate",
          confirmed: 0,
          reference_kind: null,
        },
        {
          memory_id: "mem-ref-t2",
          scope_kind: "space",
          space_id: "space-s1",
          status: "active",
          confirmed: 1,
          reference_kind: null,
        },
        {
          memory_id: "mem-sub-t3",
          scope_kind: "global",
          space_id: null,
          status: "active",
          confirmed: 1,
          reference_kind: null,
        },
      ]);

      // Temporal rows carry next_step, time_status, reminder_state = 'none', and migrated_from_space_id.
      const temporals = yield* sql<{
        readonly lineage_id: string;
        readonly time_status: string;
        readonly next_step: string | null;
        readonly reminder_state: string;
        readonly migrated_from_space_id: string | null;
      }>`
        SELECT lineage_id, time_status, next_step, reminder_state, migrated_from_space_id
        FROM silan_memory_temporal
        ORDER BY lineage_id ASC
      `;
      assert.deepEqual(temporals, [
        {
          lineage_id: "m:matter-t2",
          time_status: "in_progress",
          next_step: "补齐测试",
          reminder_state: "none",
          migrated_from_space_id: "matter-t2",
        },
        {
          lineage_id: "m:matter-t3",
          time_status: "in_progress",
          next_step: "联系搬家公司",
          reminder_state: "none",
          migrated_from_space_id: "matter-t3",
        },
        {
          lineage_id: "m:matter-t4a",
          time_status: "todo",
          next_step: "评估兼容性",
          reminder_state: "none",
          migrated_from_space_id: "matter-t4a",
        },
        {
          lineage_id: "m:matter-t4b",
          time_status: "todo",
          next_step: "查护照页",
          reminder_state: "none",
          migrated_from_space_id: "matter-t4b",
        },
      ]);

      // Conversation bound to retired Type 3 shell was gently unbound back to NULL.
      const convT3 = yield* sql<{ readonly space_id: string | null }>`
        SELECT space_id FROM silan_conversations WHERE conversation_id = 'conv-t3'
      `;
      assert.deepEqual(convT3, [{ space_id: null }]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "upgrades from migration 133 to 134 creating silan_memory_transitions with cascade delete",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ silanToMigrationInclusive: 133 });
      const ts = "2026-12-04T00:00:00.000Z";
      yield* sql`
        INSERT INTO silan_scope_states VALUES ('env', 'owner', 'owner', 1, 0, ${ts}, ${ts})
      `;

      assert.deepEqual(yield* runMigrations(), [
        [134, "SilanMemoryTransitions"],
        [135, "SilanNotesFullText"],
        [136, "SilanMemorySourceBlockId"],
        [137, "SilanNoteBacklinks"],
        [138, "SilanLightBotsAndConversationActors"],
        [139, "SilanCredentialRequestPersistence"],
        [140, "SilanCoordinatorEvents"],
        [141, "SilanMemoryProvenanceTiers"],
        [142, "SilanFileSnapshots"],
        [143, "SilanConversationMessageFts"],
      ]);
      assert.deepEqual(yield* runMigrations(), []);

      const tables = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'table' AND name = 'silan_memory_transitions'
      `;
      assert.deepEqual(tables, [{ name: "silan_memory_transitions" }]);

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index' AND name = 'silan_memory_transitions_lineage_idx'
      `;
      assert.deepEqual(indexes, [{ name: "silan_memory_transitions_lineage_idx" }]);

      yield* sql`
        INSERT INTO silan_memory_entries (
          environment_id, owner_scope, memory_id, lineage_id, revision,
          scope_kind, space_id, conversation_id, bot_id,
          kind, origin, author_kind, author_id, author_thread_id,
          status, tier, sensitivity, confirmed, pinned,
          summary, body, tags_json, rule_key, rule_value, context_use, inference_category,
          source_kind, source_id, source_revision, supporting_source_json, evidence_quote,
          reference_kind, reference_id, reference_revision,
          valid_from, valid_until, expires_at, superseded_by,
          conflict_with_id, consolidation_batch_id, hit_count, last_used_at,
          created_at, updated_at
        ) VALUES (
          'env', 'owner', 'mem-v2', 'mem-v1', 2,
          'global', NULL, NULL, NULL,
          'preference', 'userStated', 'user', 'owner', NULL,
          'active', 'stated', 'standard', 1, 0,
          '最近开始能吃点辣了', '最近开始能吃点辣了', NULL, NULL, NULL, NULL, NULL,
          NULL, NULL, NULL, NULL, '最近开始能吃点辣了，在四川待了半年',
          NULL, NULL, NULL,
          ${ts}, NULL, NULL, NULL, NULL, NULL, 0, NULL, ${ts}, ${ts}
        )
      `;
      yield* sql`
        INSERT INTO silan_memory_transitions (
          environment_id, owner_scope, memory_id, lineage_id,
          from_memory_id, from_summary, user_said, changed_at
        ) VALUES (
          'env', 'owner', 'mem-v2', 'mem-v1',
          'mem-v1', '不吃辣', '最近开始能吃点辣了，在四川待了半年。', ${ts}
        )
      `;
      yield* sql`
        DELETE FROM silan_memory_entries
        WHERE environment_id = 'env' AND owner_scope = 'owner' AND memory_id = 'mem-v2'
      `;
      assert.deepEqual(yield* sql`SELECT memory_id FROM silan_memory_transitions`, []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "upgrades from migration 134 to 135 creating note full-text tables and backfilling active blocks",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ silanToMigrationInclusive: 134 });
      const ts = "2026-12-04T00:00:00.000Z";
      yield* sql`
        INSERT INTO silan_scope_states VALUES ('env', 'owner', 'owner', 1, 0, ${ts}, ${ts})
      `;
      yield* sql`
        INSERT INTO silan_work_objects (
          environment_id, owner_scope, object_id, kind, revision, lifecycle, read_only,
          created_at, updated_at, created_actor, updated_actor, has_other_actor, space_id
        ) VALUES
          ('env', 'owner', 'note-active', 'note', 1, 'active', 0, ${ts}, ${ts}, 'client', 'client', 0, NULL),
          ('env', 'owner', 'note-archived', 'note', 1, 'archived', 0, ${ts}, ${ts}, 'client', 'client', 0, NULL)
      `;
      yield* sql`
        INSERT INTO silan_note_pages (environment_id, owner_scope, object_id, page_json) VALUES
          ('env', 'owner', 'note-active', '{"id":"note-active","title":"十月沟通纪要"}'),
          ('env', 'owner', 'note-archived', '{"id":"note-archived","title":"旧报价归档"}')
      `;
      yield* sql`
        INSERT INTO silan_note_blocks (
          environment_id, owner_scope, object_id, block_id, revision, parent_id, block_json,
          created_actor, updated_actor
        ) VALUES
          ('env', 'owner', 'note-active', 'b-quote', 1, NULL, '{"id":"b-quote","kind":"text","content":[{"text":"华东印刷厂包装盒报价每套 18.5 元"}]}', 'client', 'client'),
          ('env', 'owner', 'note-active', 'b-table', 1, NULL, '{"id":"b-table","kind":"table","content":[],"table":{"columns":[{"id":"c1"},{"id":"c2"}],"rows":{"r1":{"order":1,"cells":{"c1":[{"text":"供应商"}],"c2":[{"text":"起订量 500 套"}]}}}}}', 'client', 'client'),
          ('env', 'owner', 'note-active', 'b-empty', 1, NULL, '{"id":"b-empty","kind":"divider","content":[]}', 'client', 'client'),
          ('env', 'owner', 'note-active', 'b-deleted', 2, NULL, NULL, 'client', 'client'),
          ('env', 'owner', 'note-archived', 'b-arch', 1, NULL, '{"id":"b-arch","kind":"text","content":[{"text":"已归档的报价信息"}]}', 'client', 'client')
      `;

      assert.deepEqual(yield* runMigrations({ silanToMigrationInclusive: 135 }), [
        [135, "SilanNotesFullText"],
      ]);
      assert.deepEqual(yield* runMigrations({ silanToMigrationInclusive: 135 }), []);

      const indexed = yield* sql<{
        readonly object_id: string;
        readonly block_id: string;
        readonly plain_text: string;
      }>`
        SELECT object_id, block_id, plain_text
        FROM silan_note_block_search
        ORDER BY object_id, block_id
      `;
      assert.deepEqual(indexed, [
        {
          object_id: "note-active",
          block_id: "b-quote",
          plain_text: "华东印刷厂包装盒报价每套 18.5 元",
        },
        {
          object_id: "note-active",
          block_id: "b-table",
          plain_text: "供应商 | 起订量 500 套",
        },
      ]);

      const quoteHits = yield* sql<{ readonly object_id: string; readonly block_id: string }>`
        SELECT object_id, block_id
        FROM silan_note_block_fts
        WHERE silan_note_block_fts MATCH '"报价"'
      `;
      assert.deepEqual(quoteHits, [{ object_id: "note-active", block_id: "b-quote" }]);

      const tableHits = yield* sql<{ readonly object_id: string; readonly block_id: string }>`
        SELECT object_id, block_id
        FROM silan_note_block_fts
        WHERE silan_note_block_fts MATCH '"500"'
      `;
      assert.deepEqual(tableHits, [{ object_id: "note-active", block_id: "b-table" }]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "upgrades from migration 138 through 140 and preserves existing credential requests",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ silanToMigrationInclusive: 138 });
      const ts = "2026-12-06T00:00:00.000Z";
      yield* sql`
        INSERT INTO silan_scope_states VALUES ('env', 'owner', 'owner', 1, 0, ${ts}, ${ts})
      `;
      yield* sql`
        INSERT INTO silan_credential_requests (
          request_id, environment_id, owner_scope, conversation_id, run_id, space_id,
          status, label, reason, service_kind, suggested_name, suggested_env_var,
          suggested_scope, save_mode, url, credential_id, auto_continue,
          expires_at, created_at, resolved_at
        ) VALUES
          ('req-legacy-conv', 'env', 'owner', 'conv-1', 'run-1', 'space-1',
           'pending', 'GitHub Token', 'Need access', 'github', 'GitHub Token', 'GITHUB_TOKEN',
           'space', 'vault', NULL, NULL, 1, '2026-12-07T00:00:00.000Z', ${ts}, NULL),
          ('req-legacy-bridged', 'env', 'owner', '', NULL, NULL,
           'pending', 'API Key', 'Bot needs key', NULL, 'API Key', NULL,
           'global', 'vault', NULL, NULL, 0, NULL, ${ts}, NULL)
      `;

      assert.deepEqual(yield* runMigrations(), [
        [139, "SilanCredentialRequestPersistence"],
        [140, "SilanCoordinatorEvents"],
        [141, "SilanMemoryProvenanceTiers"],
        [142, "SilanFileSnapshots"],
        [143, "SilanConversationMessageFts"],
      ]);
      assert.deepEqual(yield* runMigrations(), []);

      const rows = yield* sql<{
        readonly request_id: string;
        readonly label: string;
        readonly origin_kind: string | null;
        readonly origin_thread_id: string | null;
        readonly origin_turn_item_id: string | null;
        readonly origin_bot_id: string | null;
        readonly origin_work_id: string | null;
      }>`
        SELECT request_id, label, origin_kind, origin_thread_id, origin_turn_item_id, origin_bot_id, origin_work_id
        FROM silan_credential_requests
        ORDER BY request_id ASC
      `;
      assert.deepEqual(rows, [
        {
          request_id: "req-legacy-bridged",
          label: "API Key",
          origin_kind: null,
          origin_thread_id: null,
          origin_turn_item_id: null,
          origin_bot_id: null,
          origin_work_id: null,
        },
        {
          request_id: "req-legacy-conv",
          label: "GitHub Token",
          origin_kind: "silan",
          origin_thread_id: null,
          origin_turn_item_id: null,
          origin_bot_id: null,
          origin_work_id: null,
        },
      ]);

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index' AND name IN (
          'silan_credential_requests_origin_work_idx',
          'silan_credential_requests_origin_thread_idx',
          'silan_credential_requests_space_status_idx'
        )
        ORDER BY name ASC
      `;
      assert.deepEqual(
        indexes.map((idx) => idx.name),
        [
          "silan_credential_requests_origin_thread_idx",
          "silan_credential_requests_origin_work_idx",
          "silan_credential_requests_space_status_idx",
        ],
      );

      const invalidOrigin = yield* Effect.exit(
        sql`
          INSERT INTO silan_credential_requests (
            request_id, environment_id, owner_scope, conversation_id, run_id, space_id,
            status, label, reason, suggested_scope, save_mode, auto_continue, created_at,
            origin_kind
          ) VALUES (
            'req-bad-origin', 'env', 'owner', '', NULL, NULL,
            'pending', 'Bad', 'Bad', 'global', 'vault', 0, ${ts},
            'unknownOrigin'
          )
        `,
      );
      assert.isTrue(Exit.isFailure(invalidOrigin));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "upgrades from migration 142 to 143 backfilling conversation message FTS5 and maintaining triggers for CJK queries",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ silanToMigrationInclusive: 142 });
      const ts = "2026-12-16T00:00:00.000Z";
      yield* sql`
        INSERT INTO silan_scope_states VALUES ('env', 'owner', 'owner', 1, 0, ${ts}, ${ts})
      `;
      yield* sql`
        INSERT INTO silan_conversations (
          environment_id, conversation_id, owner_scope, created_by_principal_id,
          title, lifecycle, revision, message_count, last_message_at, created_sequence,
          created_at, updated_at
        ) VALUES (
          'env', 'conv-fts', 'owner', 'owner', '日常', 'active', 1, 2, ${ts}, 1, ${ts}, ${ts}
        )
      `;
      yield* sql`
        INSERT INTO silan_conversation_messages (
          environment_id, owner_scope, conversation_id, message_id, author_principal_id,
          kind, ordinal, sequence, content, lifecycle, revision, created_at, updated_at
        ) VALUES
          ('env', 'owner', 'conv-fts', 'msg-1', 'owner', 'user', 1, 1, '今天要整理周末待办清单和买一副羽毛球拍', 'active', 1, ${ts}, ${ts}),
          ('env', 'owner', 'conv-fts', 'msg-archived', 'owner', 'user', 2, 2, '已归档待办清单', 'archived', 1, ${ts}, ${ts})
      `;

      assert.deepEqual(yield* runMigrations(), [[143, "SilanConversationMessageFts"]]);
      assert.deepEqual(yield* runMigrations(), []);

      const backfilled = yield* sql<{ readonly messageId: string }>`
        SELECT message_id AS messageId
        FROM silan_conversation_message_fts
        WHERE silan_conversation_message_fts MATCH '"待办清单"'
      `;
      assert.deepEqual(backfilled, [{ messageId: "msg-1" }]);

      const cjkRacket = yield* sql<{ readonly messageId: string }>`
        SELECT message_id AS messageId
        FROM silan_conversation_message_fts
        WHERE silan_conversation_message_fts MATCH '"羽毛球拍"'
      `;
      assert.deepEqual(cjkRacket, [{ messageId: "msg-1" }]);

      // Insert trigger indexes new active messages.
      yield* sql`
        INSERT INTO silan_conversation_messages (
          environment_id, owner_scope, conversation_id, message_id, author_principal_id,
          kind, ordinal, sequence, content, lifecycle, revision, created_at, updated_at
        ) VALUES
          ('env', 'owner', 'conv-fts', 'msg-2', 'owner', 'user', 3, 3, '顺便查看新的待办清单进度', 'active', 1, ${ts}, ${ts})
      `;
      const afterInsert = yield* sql<{ readonly messageId: string }>`
        SELECT message_id AS messageId
        FROM silan_conversation_message_fts
        WHERE silan_conversation_message_fts MATCH '"待办清单"'
        ORDER BY message_id ASC
      `;
      assert.deepEqual(afterInsert, [{ messageId: "msg-1" }, { messageId: "msg-2" }]);

      // Update trigger updates content and removes archived messages.
      yield* sql`
        UPDATE silan_conversation_messages
        SET lifecycle = 'archived'
        WHERE environment_id = 'env' AND conversation_id = 'conv-fts' AND message_id = 'msg-2'
      `;
      const afterArchive = yield* sql<{ readonly messageId: string }>`
        SELECT message_id AS messageId
        FROM silan_conversation_message_fts
        WHERE silan_conversation_message_fts MATCH '"待办清单"'
      `;
      assert.deepEqual(afterArchive, [{ messageId: "msg-1" }]);

      // Delete trigger removes deleted messages.
      yield* sql`
        DELETE FROM silan_conversation_messages
        WHERE environment_id = 'env' AND conversation_id = 'conv-fts' AND message_id = 'msg-1'
      `;
      const afterDelete = yield* sql<{ readonly messageId: string }>`
        SELECT message_id AS messageId
        FROM silan_conversation_message_fts
        WHERE silan_conversation_message_fts MATCH '"待办清单"'
      `;
      assert.deepEqual(afterDelete, []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
